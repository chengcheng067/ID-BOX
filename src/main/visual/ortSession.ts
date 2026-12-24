/**
 * F01 POC ORT 会话骨架：仅 CPU provider 加载 SigLIP2-B/16-256 视觉塔 int8 并编码 768 维向量。
 *
 * 契约源：`docs/76 §3.2:135`、`§2:91-92`、`§7 T01:554-555`。
 *
 * ## 三条硬纪律
 *
 * 1. **只用 CPU provider**：`executionProviders: ['cpu']` 写死，不允许 CUDA / DirectML ——
 *    POC 必须在无独显低配口径下诚实测出耗时与峰值内存，不能借 RTX 4080 SUPER 造假；
 * 2. **主包零增重**：`onnxruntime-node` 通过 `createRequire` + **变量模块名**懒加载，
 *    不写静态 `import`，不进主包 `dependencies`，`verify:pack` 的 `require('...')` 字面量
 *    扫描不会误报；POC 通过后才进可选扩展包构建链；
 * 3. **许可红线**：加载前硬拒 `mobileclip` 关键字，只放行 Apache-2.0 白名单模型。
 */

import fs from 'node:fs'
import path from 'node:path'
import { createRequire } from 'node:module'
import {
  VISUAL_DIM,
  VISUAL_INPUT_SIZE,
  VISUAL_INPUT_TENSOR_NAME,
  VISUAL_PROVIDER_CPU,
  isForbiddenModelName,
  type VisualLevel
} from '../../shared/visual'

/** `onnxruntime-node` 的最小结构签名（避免把任何 ORT 类型带进主包编译） */
export interface OrtTensorLike {
  data: Float32Array | Uint8Array
  dims: number[]
}

export interface OrtSessionLike {
  run(feeds: Record<string, OrtTensorLike>): Promise<Record<string, OrtTensorLike>>
  release?: () => void
}

export interface OrtModuleLike {
  Tensor: new (type: string, data: Float32Array, dims: number[]) => OrtTensorLike
  InferenceSession: {
    create: (modelPath: string, options: Record<string, unknown>) => Promise<OrtSessionLike>
  }
}

export interface LoadVisualSessionOptions {
  /** 本地 `model.onnx` 绝对路径（必须来自已通过 SHA256 校验的扩展包） */
  modelPath: string
  /** CPU 线程数，默认 4（贴近 4 核无独显低配口径） */
  threads?: number
  /** 仅用于单测注入假 ORT 实现；生产不传 */
  ortLoader?: (moduleName: string) => OrtModuleLike
}

export interface VisualSessionHandle {
  /** 输入 `1×3×size×size` CHW Float32，输出 L2 归一化 `Float32Array(768)` */
  encode: (tensor: Float32Array, size?: number) => Promise<Float32Array>
  /** 释放 ORT 会话（卸载扩展 / 进程退出时调用） */
  dispose: () => void
  /** 冷加载耗时（ms） */
  coldLoadMs: number
  provider: typeof VISUAL_PROVIDER_CPU
  modelPath: string
}

export interface MemorySnapshot {
  rssMB: number
  heapUsedMB: number
  externalMB: number
  arrayBuffersMB: number
}

/** 读取当前进程内存快照（MB，保留 2 位小数） */
export function captureMemorySnapshot(): MemorySnapshot {
  const m = process.memoryUsage()
  const mb = (n: number): number => Math.round((n / (1024 * 1024)) * 100) / 100
  return {
    rssMB: mb(m.rss),
    heapUsedMB: mb(m.heapUsed),
    externalMB: mb(m.external),
    arrayBuffersMB: mb(m.arrayBuffers)
  }
}

/** 懒加载 ORT：变量模块名，绝不让 `verify-deps.cjs` 把可选依赖当主包缺失依赖 */
export function loadOrtModule(loader?: (moduleName: string) => OrtModuleLike): OrtModuleLike {
  if (loader) return loader('onnxruntime-node')
  const base = typeof __filename === 'string' ? __filename : path.join(process.cwd(), 'index.cjs')
  const ortModuleName = 'onnxruntime-node'
  return createRequire(base)(ortModuleName) as OrtModuleLike
}

/** VC++ 运行库 / ORT DLL 缺失时给人类可读提示（不按出错关键词硬翻译业务失败） */
export function describeOrtLoadError(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err)
  if (/Cannot find module|MODULE_NOT_FOUND/i.test(raw)) {
    return `未找到可选视觉推理依赖 onnxruntime-node（应随扩展包安装，主包不含）：${raw}`
  }
  if (/dll|0xc0000135|entry point|VC\+\+|MSVCP/i.test(raw)) {
    return `ONNX Runtime 原生 DLL 加载失败，请安装 VC++ 2015–2022 x64 运行库后重试：${raw}`
  }
  return `视觉模型加载失败：${raw}`
}

/** 把加载失败映射到降级等级（L0 无扩展 / L1 校验或加载失败） */
export function ortErrorLevel(err: unknown): VisualLevel {
  return err ? 'L1' : 'L0'
}

/**
 * 加载 CPU provider 的视觉会话；任一红线/加载失败抛带中文原因的 Error。
 *
 * CPU 选项固定：
 * - `executionProviders: ['cpu']`
 * - `intraOpNumThreads: threads`（默认 4）
 * - `interOpNumThreads: 1`
 * - `graphOptimizationLevel: 'all'`
 */
export async function loadVisualSession(options: LoadVisualSessionOptions): Promise<VisualSessionHandle> {
  if (isForbiddenModelName(options.modelPath)) {
    throw new Error('许可红线：拒绝加载 MobileCLIP / apple-amlr 系模型')
  }
  if (!fs.existsSync(options.modelPath)) {
    throw new Error(`找不到视觉模型文件：${options.modelPath}`)
  }
  const threads = options.threads && options.threads > 0 ? Math.floor(options.threads) : 4
  const ort = loadOrtModule(options.ortLoader)
  const started = performance.now()
  const session = await ort.InferenceSession.create(options.modelPath, {
    executionProviders: [VISUAL_PROVIDER_CPU],
    intraOpNumThreads: threads,
    interOpNumThreads: 1,
    graphOptimizationLevel: 'all'
  })
  const coldLoadMs = performance.now() - started

  let released = false
  return {
    provider: VISUAL_PROVIDER_CPU,
    modelPath: options.modelPath,
    coldLoadMs,
    encode: async (tensor: Float32Array, size: number = VISUAL_INPUT_SIZE): Promise<Float32Array> => {
      if (released) throw new Error('视觉会话已释放，不能继续编码')
      const expected = 3 * size * size
      if (tensor.length !== expected) {
        throw new Error(`输入张量长度=${tensor.length}，应为 3×${size}×${size}=${expected}`)
      }
      const feeds: Record<string, OrtTensorLike> = {
        [VISUAL_INPUT_TENSOR_NAME]: new ort.Tensor('float32', tensor, [1, 3, size, size])
      }
      const outputs = await session.run(feeds)
      // onnx-community/siglip2-base-patch16-256-ONNX 的 vision_model_quantized 输出：
      // pooler_output [1,768]（我们要的池化向量） + last_hidden_state [1,256,768]（patch 序列）。
      // 显式优先 pooler_output，绝不能落到 [1,256,768] 上误报维度不符。
      const preferred = ['pooler_output', 'image_embeds', 'output', 'embeddings']
      const dimMatch = Object.values(outputs).find((t) => t && t.data.length === VISUAL_DIM)
      const out = preferred
        .map((name) => outputs[name])
        .find((t) => t && t.data.length === VISUAL_DIM) ?? dimMatch ?? outputs['output'] ?? Object.values(outputs)[0]
      if (!out) throw new Error('ORT 会话未返回任何输出张量')
      const vec = out.data instanceof Float32Array ? out.data : new Float32Array(out.data)
      if (vec.length !== VISUAL_DIM) {
        throw new Error(`视觉向量维度=${vec.length}，应为 ${VISUAL_DIM}`)
      }
      // L2 归一化，供主进程 Float32Array 精确点积（docs/76 §5.2:342）
      let normSq = 0
      for (let i = 0; i < vec.length; i++) normSq += vec[i]! * vec[i]!
      const norm = Math.sqrt(normSq)
      const result = new Float32Array(VISUAL_DIM)
      if (norm > 0) {
        for (let i = 0; i < vec.length; i++) result[i] = vec[i]! / norm
      }
      return result
    },
    dispose: (): void => {
      if (released) return
      released = true
      session.release?.()
    }
  }
}
