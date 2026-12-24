/**
 * F01 POC 图像预处理骨架：RGBA 位图 → SigLIP2-B/16-256 CHW Float32 张量。
 *
 * 契约源：`docs/76 §3.2:134`、`§5.2:341`；`docs/73 §3:63`。
 *
 * ## 为什么 256 而不是 224
 *
 * `docs/76 §3.2` 的 `resize(224)` 沿用了 `docs/73 §3:63` 的通用示例；本任务钉死的
 * `siglip2-base-patch16-256` 视觉塔原生输入是 **256×256**（16×16 patch）。
 * 本模块统一以 `src/shared/visual.ts:VISUAL_INPUT_SIZE` 为准，避免推理时形状不匹配。
 *
 * ## 分层
 *
 * - 纯像素函数（{@link cropRgba} / {@link resizeRgba} / {@link rgbaToChwFloat32} /
 *   {@link preprocessRgba}）不 import `electron`，可在 `environment:'node'` 单测中真值校验；
 * - 只有 {@link preprocessFromPath} 通过 `createRequire` 懒加载 `electron` 的 `nativeImage`
 *   （与 `src/main/packageExport.ts:loadArchiverFactory` 同款，兼容 CJS 打包与 vitest）。
 */

import { createRequire } from 'node:module'
import path from 'node:path'
import {
  VISUAL_INPUT_SIZE,
  VISUAL_NORMALIZE_MEAN,
  VISUAL_NORMALIZE_STD,
  type VisualBox
} from '../../shared/visual'

/** 解码后的 8-bit RGBA 像素（每行 width*4 字节） */
export interface RgbaBitmap {
  width: number
  height: number
  data: Uint8Array
}

/** Electron `nativeImage` 的最小结构签名（便于注入假实现做单测） */
export interface NativeImageLike {
  getSize(): { width: number; height: number }
  /** 缩放后的实例可能只提供 getSize + toBitmap（POC 缓存桩），故这里可选 */
  resize?(options: { width: number; height: number; quality?: string }): NativeImageLike
  /** Electron 33 返回裸 RGBA Uint8Array/Buffer（w*h*4）；兼容旧对象形态 {width,height,data} */
  toBitmap(): Uint8Array | { width: number; height: number; data: Uint8Array }
}

export interface NativeImageFactory {
  createFromPath(filePath: string): NativeImageLike
}

/** 归一化 0..1 框选矩形映射到的整数像素区域（左闭右开） */
export interface PixelRect {
  x: number
  y: number
  w: number
  h: number
}

export interface PreprocessOptions {
  /** 目标边长，默认 {@link VISUAL_INPUT_SIZE} */
  size?: number
  /** 归一化 0..1 的框选局部；提供时先裁剪再缩放 */
  box?: VisualBox
  /** 逐通道均值，默认 SigLIP2 的 [0.5, 0.5, 0.5] */
  mean?: readonly [number, number, number]
  /** 逐通道标准差，默认 SigLIP2 的 [0.5, 0.5, 0.5] */
  std?: readonly [number, number, number]
}

/**
 * 懒加载 Electron `nativeImage`（不 import 'electron'，避免 node 侧单测加载失败）。
 * 使用变量模块名而非字面量 `require('electron')`，保持与现有主进程打包一致。
 */
export function loadNativeImageFactory(): NativeImageFactory {
  const base = typeof __filename === 'string' ? __filename : path.join(process.cwd(), 'index.cjs')
  const electronModule = 'electron'
  const electron = createRequire(base)(electronModule) as { nativeImage?: NativeImageFactory }
  if (!electron || !electron.nativeImage) {
    throw new Error('当前运行时未提供 electron.nativeImage，无法解码封面')
  }
  return electron.nativeImage
}

/**
 * 把归一化框选 `box`（0..1）映射到原图像素矩形。
 *
 * - 越界自动 clamp 到 [0, width] / [0, height]；
 * - 宽高至少 1 像素，防止极小框产出 0 尺寸位图；
 * - 拒绝非有限数 / 非正宽高（调用方应视为坏输入而不是崩溃）。
 */
export function cropRectFromBox(width: number, height: number, box: VisualBox): PixelRect {
  if (
    !Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0 ||
    !Number.isFinite(box.x) || !Number.isFinite(box.y) ||
    !Number.isFinite(box.w) || !Number.isFinite(box.h) ||
    box.w <= 0 || box.h <= 0
  ) {
    throw new Error('框选坐标或图像尺寸非法')
  }
  const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v))
  const x0 = Math.floor(clamp(box.x, 0, 1) * width)
  const y0 = Math.floor(clamp(box.y, 0, 1) * height)
  const x1 = Math.ceil(clamp(box.x + box.w, 0, 1) * width)
  const y1 = Math.ceil(clamp(box.y + box.h, 0, 1) * height)
  return {
    x: clamp(x0, 0, width - 1),
    y: clamp(y0, 0, height - 1),
    w: Math.max(1, Math.min(width - clamp(x0, 0, width - 1), x1 - x0)),
    h: Math.max(1, Math.min(height - clamp(y0, 0, height - 1), y1 - y0))
  }
}

/** 按像素矩形裁出子位图（不修改入参） */
export function cropRgba(bitmap: RgbaBitmap, box: VisualBox): RgbaBitmap {
  const rect = cropRectFromBox(bitmap.width, bitmap.height, box)
  if (bitmap.data.length < bitmap.width * bitmap.height * 4) {
    throw new Error('RGBA 数据长度与尺寸不符')
  }
  const out = new Uint8Array(rect.w * rect.h * 4)
  for (let row = 0; row < rect.h; row++) {
    const src = ((rect.y + row) * bitmap.width + rect.x) * 4
    out.set(bitmap.data.subarray(src, src + rect.w * 4), row * rect.w * 4)
  }
  return { width: rect.w, height: rect.h, data: out }
}

/** 双线性缩放到 `size × size`（纯 JS，零原生依赖） */
export function resizeRgba(bitmap: RgbaBitmap, size: number): RgbaBitmap {
  if (!Number.isInteger(size) || size <= 0) throw new Error('缩放目标尺寸非法')
  if (bitmap.data.length < bitmap.width * bitmap.height * 4) {
    throw new Error('RGBA 数据长度与尺寸不符')
  }
  const out = new Uint8Array(size * size * 4)
  const sx = bitmap.width / size
  const sy = bitmap.height / size
  for (let y = 0; y < size; y++) {
    const fy = (y + 0.5) * sy - 0.5
    const y0 = Math.max(0, Math.min(bitmap.height - 1, Math.floor(fy)))
    const y1 = Math.max(0, Math.min(bitmap.height - 1, y0 + 1))
    const wy = Math.max(0, Math.min(1, fy - y0))
    for (let x = 0; x < size; x++) {
      const fx = (x + 0.5) * sx - 0.5
      const x0 = Math.max(0, Math.min(bitmap.width - 1, Math.floor(fx)))
      const x1 = Math.max(0, Math.min(bitmap.width - 1, x0 + 1))
      const wx = Math.max(0, Math.min(1, fx - x0))
      const dst = (y * size + x) * 4
      for (let c = 0; c < 4; c++) {
        const a = bitmap.data[(y0 * bitmap.width + x0) * 4 + c]!
        const b = bitmap.data[(y0 * bitmap.width + x1) * 4 + c]!
        const d = bitmap.data[(y1 * bitmap.width + x0) * 4 + c]!
        const e = bitmap.data[(y1 * bitmap.width + x1) * 4 + c]!
        const top = a + (b - a) * wx
        const bottom = d + (e - d) * wx
        out[dst + c] = Math.round(top + (bottom - top) * wy)
      }
    }
  }
  return { width: size, height: size, data: out }
}

/** RGBA → CHW Float32（HWC→CHW + `(v/255 - mean) / std` 归一化） */
export function rgbaToChwFloat32(
  bitmap: RgbaBitmap,
  mean: readonly [number, number, number] = VISUAL_NORMALIZE_MEAN,
  std: readonly [number, number, number] = VISUAL_NORMALIZE_STD
): Float32Array {
  const { width, height, data } = bitmap
  const plane = width * height
  const out = new Float32Array(3 * plane)
  for (let i = 0; i < plane; i++) {
    for (let c = 0; c < 3; c++) {
      const v = data[i * 4 + c]! / 255
      out[c * plane + i] = (v - mean[c]!) / std[c]!
    }
  }
  return out
}

/** 完整预处理：可选框选裁剪 → 缩放 → 归一化 → 1×3×size×size 张量 */
export function preprocessRgba(bitmap: RgbaBitmap, opts?: PreprocessOptions): Float32Array {
  const size = opts?.size ?? VISUAL_INPUT_SIZE
  const cropped = opts?.box ? cropRgba(bitmap, opts.box) : bitmap
  const scaled = cropped.width === size && cropped.height === size
    ? cropped
    : resizeRgba(cropped, size)
  return rgbaToChwFloat32(scaled, opts?.mean ?? VISUAL_NORMALIZE_MEAN, opts?.std ?? VISUAL_NORMALIZE_STD)
}

/**
 * 从本地封面路径生成 SigLIP2 输入张量。
 *
 * - 无 `box`：用 `nativeImage.createFromPath().resize({width:256,height:256}).toBitmap()`；
 * - 有 `box`：先按原图尺寸 `toBitmap()`，再纯 JS 裁剪 + 缩放（保留局部细节）。
 *
 * 零网络；仅读本地图片路径。
 */
export function preprocessFromPath(
  filePath: string,
  opts?: PreprocessOptions & { nativeImageFactory?: NativeImageFactory }
): Float32Array {
  const size = opts?.size ?? VISUAL_INPUT_SIZE
  const factory = opts?.nativeImageFactory ?? loadNativeImageFactory()
  const original = factory.createFromPath(filePath)
  const source = opts?.box || !original.resize
    ? original
    : original.resize({ width: size, height: size, quality: 'good' })
  const dims = source.getSize()
  return preprocessRgba(toRgbaBitmap(source.toBitmap(), dims.width, dims.height), { ...opts, size })
}

/** Electron 33 `toBitmap()` 返回裸 RGBA 视图；宽高由 `img.getSize()` 提供，兼容旧对象形态 */
export function toRgbaBitmap(
  raw: Uint8Array | { width: number; height: number; data: Uint8Array },
  width: number,
  height: number
): RgbaBitmap {
  if (ArrayBuffer.isView(raw)) {
    return { width, height, data: new Uint8Array(raw.buffer, raw.byteOffset, raw.byteLength) }
  }
  return { width: raw.width, height: raw.height, data: raw.data }
}

/**
 * 预处理参数指纹（写入 `meta.json:preprocessorHash`，用于封面/模型升级后提示重建）。
 *
 * 纯 FNV-1a 32-bit，零 Node 依赖；常量变化 ⇒ 指纹变化 ⇒ 旧 `vectors.f32` 绝不静默复用。
 */
export function siglipPreprocessorHash(
  size: number = VISUAL_INPUT_SIZE,
  mean: readonly [number, number, number] = VISUAL_NORMALIZE_MEAN,
  std: readonly [number, number, number] = VISUAL_NORMALIZE_STD
): string {
  const source = `siglip2-rgba-chw|size=${size}|mean=${mean.join(',')}|std=${std.join(',')}`
  let hash = 0x811c9dc5
  for (let i = 0; i < source.length; i++) {
    hash ^= source.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193) >>> 0
  }
  return `fnv1a-${hash.toString(16).padStart(8, '0')}`
}
