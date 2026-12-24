/**
 * T01 · 批次 0 F01 POC 统计脚本、硬闸门断言与诚实条件审计。
 *
 * 契约源：`docs/76 §7 T01:550-556`（五条硬闸门）、`§5.2:335-346`；
 * `docs/75 §2 F01 POC 硬门槛:114`；`docs/73 §1:15-28`、`§6:118-137`。
 *
 * ## 本文件的诚实边界（重要）
 *
 * - 本文件的**合成数单测只验证统计公式与闸门判定逻辑**，绝不是 POC 实测结果；
 * - 真正的 POC 实测需要三样本机尚未具备的条件：
 *   1. 通过 SHA256 + Apache-2.0 校验的 SigLIP2-B/16-256 int8 `model.onnx`（94,737,653 B）
 *      与 `onnxruntime-node` 原生 DLL（只进可选扩展包，不进主包）；
 *   2. ≥2000 张真实库内封面（`IDBOX_POC_COVERS`）；
 *   3. 100 查询 × 20 组人工正例标注集（`IDBOX_POC_GROUND_TRUTH`）。
 * - 缺任一条件时 `runVisualPoc()` 返回 `status: 'not-measured'`，五条闸门逐条标 `not-measured`，
 *   并给出可复现的采样/运行命令与门槛；**绝不把占位数据当通过，绝不编造实测数字**。
 * - 本机硬件为 i7-14700KF（20 物理核 / 28 逻辑线程）+ RTX 4080 SUPER 16GB + 64GB RAM，
 *   **不是**「4 核无独显 Win10/11 8GB 真机」；POC 强制 `executionProviders: ['cpu']`
 *   且默认 4 线程来贴近低配口径，但仍需在真正 4 核 8GB 无独显机器上复核才可宣称闸门通过。
 *
 * 复现命令（具备条件后）：
 * ```
 * IDBOX_POC_COVERS="E:/ModVault/Library" \
 * IDBOX_POC_MODEL="<userData>/visual-ext/<revision>/model.onnx" \
 * IDBOX_POC_GROUND_TRUTH="<path>/poc-ground-truth.json" \
 * IDBOX_POC_ORT_MODULE="<path>/onnxruntime-node" \
 *   npx vitest run tests/visualPoc.test.ts --reporter=verbose
 * ```
 */
import { spawnSync } from 'node:child_process'
import fs from 'node:fs'
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'

import {
  POC_GATES,
  VISUAL_ALLOWED_LICENSE,
  VISUAL_DIM,
  VISUAL_EXTENSION_REVISION,
  VISUAL_INPUT_SIZE,
  VISUAL_MODEL_BYTES,
  VISUAL_MODEL_ID,
  VISUAL_PROVIDER_CPU,
  isForbiddenModelName,
  type PocGateVerdict,
  type PocMachineInfo,
  type PocReport,
  type VisualBox
} from '../src/shared/visual'
import { preprocessFromPath, type NativeImageFactory } from '../src/main/visual/preprocess'
import { loadVisualSession, type OrtModuleLike } from '../src/main/visual/ortSession'

const ROOT = path.resolve(__dirname, '..')
const IMAGE_EXTS = new Set(['.jpg', '.jpeg', '.png', '.webp', '.bmp'])

// ── POC 输入契约 ─────────────────────────────────────────────────────────

export interface PocGroundTruthGroup {
  id: string
  /** 该组人工标注的正例封面绝对路径（同组素材的不同视图 / 同风格正例） */
  positives: string[]
}

export interface PocGroundTruthQuery {
  /** 查询封面绝对路径 */
  queryPath: string
  /** 对应正例组 id */
  groupId: string
  /** 框选局部查询的归一化 0..1 矩形；不填为整图查询 */
  box?: VisualBox
  /** 弱标注集可逐查询指定正例（排除查询自身） */
  positivesOverride?: string[]
}

export interface PocGroundTruth {
  apiVersion: 1
  groups: PocGroundTruthGroup[]
  queries: PocGroundTruthQuery[]
  weakLabel?: boolean
  disclaimer?: string
}

export interface PocRunResult extends PocReport {
  weakLabel?: boolean
  disclaimer?: string
  /** 弱标注正例集时记录：这些召回数字仅作量级参考，不得判为人工正例闸门通过 */
  weakLabelRefOnly?: boolean
}

export interface RunVisualPocOptions {
  coverDirs?: string[]
  modelPath?: string
  groundTruthPath?: string
  /** CPU 推理线程数，默认 4（贴近 4 核无独显低配口径） */
  threads?: number
  /** 单测可注入假 ORT（仅用于验证统计管线，不得冒充 POC 实测） */
  ortLoader?: (moduleName: string) => OrtModuleLike
  /** 注入与生产同源（electron.nativeImage）的预解码缓存工厂；仅 POC 实测使用 */
  nativeImageFactory?: NativeImageFactory
  /** 指定则把报告 JSON 落盘 */
  outputPath?: string
}

/** 真实封面默认候选目录（本机现状，可经 `IDBOX_POC_COVERS` 覆盖，分号分隔） */
export function defaultCoverDirs(): string[] {
  const fromEnv = process.env['IDBOX_POC_COVERS']
  if (fromEnv && fromEnv.trim()) {
    return fromEnv.split(';').map((s) => s.trim()).filter(Boolean)
  }
  const appData = process.env['APPDATA'] || path.join(os.homedir(), 'AppData', 'Roaming')
  return [
    path.join(appData, 'idbox', 'thumbs'),
    path.join(appData, 'idbox', 'pinned-thumbs'),
    path.join('E:', 'ModVault', 'Library')
  ]
}

/** 探测本机硬件事实（GPU 存在与否如实注明，推理强制 CPU） */
export function detectPocMachine(): PocMachineInfo {
  const cpus = os.cpus()
  const totalMemoryGB = Math.round((os.totalmem() / (1024 ** 3)) * 100) / 100
  return {
    platform: os.platform(),
    osRelease: os.release(),
    cpuModel: cpus[0]?.model ?? 'unknown',
    // Node `os.cpus()` 在 Windows 返回逻辑处理器条目数；物理核数需 WMI/PowerShell 另读，
    // 这里两字段统一取逻辑核数，不虚报物理核（QA 2026-12-24 报告口径）
    cpuCores: cpus.length,
    cpuLogicalProcessors: cpus.length,
    totalMemoryGB,
    gpuNote: '本机若存在独显（如 RTX 4080 SUPER 16GB）也不参与 POC；强制 ORT executionProviders=["cpu"]，默认 4 线程；仍需 4 核 8GB 无独显真机复核',
    provider: VISUAL_PROVIDER_CPU
  }
}

/** 扫描真实封面文件（去重、只认图片扩展名、跳过侧车与临时文件） */
export function discoverCoverSamples(dirs: string[]): string[] {
  const found = new Set<string>()
  const walk = (dir: string, depth: number): void => {
    if (depth > 5) return
    let entries: fs.Dirent[]
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true })
    } catch {
      return
    }
    for (const e of entries) {
      const abs = path.join(dir, e.name)
      if (e.isDirectory()) {
        if (!e.name.startsWith('.') && e.name !== 'node_modules') walk(abs, depth + 1)
        continue
      }
      if (!e.isFile()) continue
      if (e.name.endsWith('.tmp')) continue
      if (IMAGE_EXTS.has(path.extname(e.name).toLowerCase())) found.add(abs)
    }
  }
  for (const d of dirs) walk(d, 0)
  return [...found].sort()
}

function loadGroundTruth(filePath: string): { ok: true; data: PocGroundTruth } | { ok: false; reason: string } {
  try {
    const parsed = JSON.parse(fs.readFileSync(filePath, 'utf8')) as PocGroundTruth
    if (parsed.apiVersion !== 1 || !Array.isArray(parsed.groups) || !Array.isArray(parsed.queries)) {
      return { ok: false, reason: '人工正例集 JSON 形态不对（需 apiVersion:1 + groups + queries）' }
    }
    return { ok: true, data: parsed }
  } catch (err) {
    return { ok: false, reason: `人工正例集读取失败：${err instanceof Error ? err.message : String(err)}` }
  }
}

// ── 统计函数（纯函数，合成数单测覆盖公式口径）────────────────────────────

/** 线性插值百分位（入参无须预先排序） */
export function percentile(values: number[], p: number): number {
  if (values.length === 0) return Number.NaN
  const sorted = [...values].sort((a, b) => a - b)
  const idx = (sorted.length - 1) * Math.min(1, Math.max(0, p))
  const lo = Math.floor(idx)
  const hi = Math.ceil(idx)
  return sorted[lo]! + (sorted[hi]! - sorted[lo]!) * (idx - lo)
}

export function mean(values: number[]): number {
  return values.length ? values.reduce((a, b) => a + b, 0) / values.length : Number.NaN
}

/** L2 归一化向量的精确点积 Top-K（与 T03 主进程暴力点积同口径） */
export function dotTopK(
  query: Float32Array,
  corpus: Float32Array,
  dim: number,
  k: number
): Array<{ index: number; score: number }> {
  const count = Math.floor(corpus.length / dim)
  const scored: Array<{ index: number; score: number }> = []
  for (let i = 0; i < count; i++) {
    let dot = 0
    const base = i * dim
    for (let d = 0; d < dim; d++) dot += query[d]! * corpus[base + d]!
    scored.push({ index: i, score: dot })
  }
  scored.sort((a, b) => b.score - a.score || a.index - b.index)
  return scored.slice(0, k)
}

/** Top-K 召回：每个查询的正例命中数 / 正例总数，再对全部查询取均值 */
export function computeRecallAtK(
  hitsPerQuery: Array<{ retrieved: Set<string>; positives: string[] }>,
  k: number
): number {
  const perQuery: number[] = []
  for (const q of hitsPerQuery) {
    if (q.positives.length === 0) continue
    const top = [...q.retrieved].slice(0, k)
    let hit = 0
    for (const p of q.positives) if (top.includes(p)) hit++
    perQuery.push(hit / q.positives.length)
  }
  return mean(perQuery)
}

/** Top-K 至少命中 1 张正例的查询占比 */
export function computeHitAtK(
  hitsPerQuery: Array<{ retrieved: string[]; positives: string[] }>,
  k: number
): number {
  if (hitsPerQuery.length === 0) return Number.NaN
  let hit = 0
  for (const q of hitsPerQuery) {
    const top = new Set(q.retrieved.slice(0, k))
    if (q.positives.some((p) => top.has(p))) hit++
  }
  return hit / hitsPerQuery.length
}

/** 按单图平均编码耗时外推 1 万资产后台建索引分钟数 */
export function extrapolateIndex10kMinutes(avgEncodeMsPerImage: number, target: number = POC_GATES.indexTargetAssets): number {
  if (!Number.isFinite(avgEncodeMsPerImage) || avgEncodeMsPerImage <= 0) return Number.NaN
  return (avgEncodeMsPerImage * target) / 60000
}

/** 五条硬闸门逐条裁决（未具备条件 → not-measured，绝不填 0 冒充实测） */
export function buildGateVerdicts(metrics: PocReport['metrics'], gapReasons: string[]): PocGateVerdict[] {
  if (!metrics || gapReasons.length > 0) {
    const defs: Array<Pick<PocGateVerdict, 'id' | 'threshold' | 'detail'>> = [
      { id: 'covers', threshold: `≥${POC_GATES.minCovers} 张真实封面`, detail: '本地真实封面样本未达到门槛' },
      { id: 'latencyMemory', threshold: `P95 ≤${POC_GATES.maxP95EncodeMs} ms / 冷加载 ≤${POC_GATES.maxColdLoadMs} ms / 峰值增量 ≤${POC_GATES.maxPeakMemoryDeltaMB} MB`, detail: 'ORT CPU 推理未实测' },
      { id: 'recall', threshold: `Top-20 召回 ≥${POC_GATES.minRecallAt20 * 100}% / Top-5 命中 ≥${POC_GATES.minHitAt5 * 100}%`, detail: `${POC_GATES.queryCount} 查询 × ${POC_GATES.groupCount} 组人工正例集未就位` },
      { id: 'boxLocal', threshold: `框选局部 Top-10 命中 ≥${POC_GATES.minBoxTop10HitRate * 100}%`, detail: '框选局部标注集未就位' },
      { id: 'index10k', threshold: `1 万资产建索引 ≤${POC_GATES.maxIndex10kMinutes} 分钟`, detail: '需先完成单图编码实测后外推' }
    ]
    return defs.map((d) => ({ ...d, status: 'not-measured' }))
  }

  const m = metrics
  const latencyOk = m.p95EncodeMs <= POC_GATES.maxP95EncodeMs &&
    m.coldLoadMs <= POC_GATES.maxColdLoadMs &&
    m.peakMemoryDeltaMB <= POC_GATES.maxPeakMemoryDeltaMB
  return [
    {
      id: 'covers',
      status: m.coverCount >= POC_GATES.minCovers ? 'pass' : 'fail',
      measured: m.coverCount,
      threshold: `≥${POC_GATES.minCovers} 张真实封面`,
      detail: `实测 ${m.coverCount} 张`
    },
    {
      id: 'latencyMemory',
      status: latencyOk ? 'pass' : 'fail',
      measured: `P95=${m.p95EncodeMs.toFixed(1)}ms, 冷加载=${m.coldLoadMs.toFixed(1)}ms, 峰值增量=${m.peakMemoryDeltaMB.toFixed(1)}MB`,
      threshold: `P95 ≤${POC_GATES.maxP95EncodeMs}ms / 冷加载 ≤${POC_GATES.maxColdLoadMs}ms / 峰值增量 ≤${POC_GATES.maxPeakMemoryDeltaMB}MB`,
      detail: 'ORT CPU provider 实测'
    },
    {
      id: 'recall',
      status: m.recallAt20 >= POC_GATES.minRecallAt20 && m.hitAt5 >= POC_GATES.minHitAt5 ? 'pass' : 'fail',
      measured: `Top-20=${(m.recallAt20 * 100).toFixed(1)}%, Top-5=${(m.hitAt5 * 100).toFixed(1)}%`,
      threshold: `Top-20 ≥${POC_GATES.minRecallAt20 * 100}% / Top-5 ≥${POC_GATES.minHitAt5 * 100}%`,
      detail: `${POC_GATES.queryCount} 查询 × ${POC_GATES.groupCount} 组人工正例集`
    },
    {
      id: 'boxLocal',
      status: m.boxTop10HitRate >= POC_GATES.minBoxTop10HitRate ? 'pass' : 'fail',
      measured: (m.boxTop10HitRate * 100).toFixed(1) + '%',
      threshold: `Top-10 ≥${POC_GATES.minBoxTop10HitRate * 100}%`,
      detail: '框选局部组实测'
    },
    {
      id: 'index10k',
      status: m.extrapolatedIndex10kMinutes <= POC_GATES.maxIndex10kMinutes ? 'pass' : 'fail',
      measured: m.extrapolatedIndex10kMinutes.toFixed(1) + ' 分钟',
      threshold: `≤${POC_GATES.maxIndex10kMinutes} 分钟`,
      detail: '按单图平均编码耗时外推'
    }
  ]
}

/** 可复现的命令清单（缺条件时打印给主理人 / 真机验收人） */
export function reproduciblePocCommands(): string[] {
  return [
    '① 采样真实封面：设置 IDBOX_POC_COVERS 指向真实素材库 thumbs 目录（分号分隔多目录），要求 ≥2000 张实图；',
    '② 准备扩展包：按 docs/76 §5.2:346 下载 Apache-2.0 的 vision_quantized.onnx（94,737,653 B），',
    '   用 node scripts/verify-visual-ext.cjs <扩展包目录> 校验 SHA256 与 LICENSE；',
    '③ 构建人工正例集：IDBOX_POC_GROUND_TRUTH 指向 {apiVersion:1,groups:[{id,positives:[]}],queries:[{queryPath,groupId,box?}]}，',
    '   覆盖 20 组 × 100 查询（含框选局部查询）；',
    '④ 运行：IDBOX_POC_COVERS=... IDBOX_POC_MODEL=... IDBOX_POC_GROUND_TRUTH=... IDBOX_POC_ORT_MODULE=...',
    '   npx vitest run tests/visualPoc.test.ts --reporter=verbose；',
    '⑤ 在真正 4 核无独显 Win10/11 8GB 机器重复上述步骤并回填实测（本机若有 RTX 4080 SUPER 仅可作为 CPU 参考，不可冒充低配真机）。'
  ]
}

/**
 * POC 主执行器：条件齐全则真跑 CPU 推理 + 统计；缺条件则诚实返回 not-measured。
 */
export async function runVisualPoc(options: RunVisualPocOptions): Promise<PocRunResult> {
  const machine = detectPocMachine()
  const coverDirs = options.coverDirs ?? defaultCoverDirs()
  const covers = discoverCoverSamples(coverDirs)
  const modelPath = options.modelPath ?? process.env['IDBOX_POC_MODEL']
  const groundTruthPath = options.groundTruthPath ?? process.env['IDBOX_POC_GROUND_TRUTH']
  const gaps: string[] = []

  if (covers.length < POC_GATES.minCovers) {
    gaps.push(`真实封面只有 ${covers.length} 张，缺 ${POC_GATES.minCovers - covers.length} 张（需 ≥${POC_GATES.minCovers}）；扫描目录=${coverDirs.join(' | ')}`)
  }
  if (!modelPath || !fs.existsSync(modelPath)) {
    gaps.push(`缺少 SigLIP2-B/16-256 int8 model.onnx（需 94,737,653 B 且通过 SHA256/Apache-2.0 校验）：IDBOX_POC_MODEL 未指向有效文件`)
  }
  if (!groundTruthPath || !fs.existsSync(groundTruthPath)) {
    gaps.push(`缺少人工正例标注集（20 组 × 100 查询 + 框选局部）：IDBOX_POC_GROUND_TRUTH 未指向有效 JSON`)
  }

  // 只有模型或正例集缺失才无法实测；封面不足仍可跑真实推理并如实标注 ① 未过
  if (!modelPath || !fs.existsSync(modelPath) || !groundTruthPath || !fs.existsSync(groundTruthPath)) {
    const report: PocRunResult = {
      status: 'not-measured',
      machine,
      gates: buildGateVerdicts(undefined, gaps),
      gaps: [...gaps, ...reproduciblePocCommands()]
    }
    if (options.outputPath) await fsp.writeFile(options.outputPath, JSON.stringify(report, null, 2), 'utf8')
    return report
  }

  // 条件齐全：真跑 ORT CPU provider，禁止任何 GPU provider
  const ground = loadGroundTruth(groundTruthPath)
  if (!ground.ok) throw new Error(ground.reason)
  const gt = ground.data

  const before = process.memoryUsage()
  const session = await loadVisualSession({
    modelPath,
    threads: options.threads ?? 4,
    ortLoader: options.ortLoader
  })
  const coldLoadMs = session.coldLoadMs
  let peakRss = before.rss
  let peakBuffers = before.arrayBuffers

  const coverSet = new Set(covers)
  const corpus = new Float32Array(covers.length * VISUAL_DIM)
  const encodeMs: number[] = []
  for (let i = 0; i < covers.length; i++) {
    const t0 = performance.now()
    const tensor = preprocessFromPath(covers[i]!, { nativeImageFactory: options.nativeImageFactory })
    const vec = await session.encode(tensor, VISUAL_INPUT_SIZE)
    encodeMs.push(performance.now() - t0)
    corpus.set(vec, i * VISUAL_DIM)
    const mem = process.memoryUsage()
    peakRss = Math.max(peakRss, mem.rss)
    peakBuffers = Math.max(peakBuffers, mem.arrayBuffers)
  }
  const peakMemoryDeltaMB = Math.round(((Math.max(peakRss - before.rss, peakBuffers - before.arrayBuffers)) / (1024 * 1024)) * 100) / 100

  const recallPerQuery: Array<{ retrieved: Set<string>; positives: string[] }> = []
  const hit5PerQuery: Array<{ retrieved: string[]; positives: string[] }> = []
  const boxHits: boolean[] = []
  const groupMap = new Map(gt.groups.map((g) => [g.id, g]))

  for (const q of gt.queries) {
    const group = groupMap.get(q.groupId)
    if (!group) continue
    const positives = (q.positivesOverride ?? group.positives)
      .filter((p) => coverSet.has(p) && p !== q.queryPath)
    const tensor = preprocessFromPath(q.queryPath, {
      ...(q.box ? { box: q.box } : {}),
      nativeImageFactory: options.nativeImageFactory
    })
    const qVec = await session.encode(tensor, VISUAL_INPUT_SIZE)
    const top = dotTopK(qVec, corpus, VISUAL_DIM, 20)
    const retrieved = top.map((t) => covers[t.index]!)
    recallPerQuery.push({ retrieved: new Set(retrieved), positives })
    hit5PerQuery.push({ retrieved, positives })
    if (q.box) boxHits.push(retrieved.slice(0, 10).some((p) => positives.includes(p)))
  }
  session.dispose()

  const metrics: NonNullable<PocReport['metrics']> = {
    coverCount: covers.length,
    coldLoadMs,
    p50EncodeMs: percentile(encodeMs, 0.5),
    p95EncodeMs: percentile(encodeMs, 0.95),
    peakMemoryDeltaMB,
    recallAt20: computeRecallAtK(recallPerQuery, 20),
    hitAt5: computeHitAtK(hit5PerQuery, 5),
    boxTop10HitRate: boxHits.length ? boxHits.filter(Boolean).length / boxHits.length : Number.NaN,
    extrapolatedIndex10kMinutes: extrapolateIndex10kMinutes(mean(encodeMs))
  }
  const gates = buildGateVerdicts(metrics, [])
  const weakLabelRefOnly = gt.weakLabel === true
  if (weakLabelRefOnly) {
    for (const g of gates) {
      if (g.id === 'recall' || g.id === 'boxLocal') {
        g.detail = `弱标注参考（非人工正例集，不得判闸门通过）：${g.detail}`
      }
    }
  }
  const report: PocRunResult = {
    status: gates.every((g) => g.status === 'pass') ? 'pass' : 'fail',
    machine,
    gates,
    gaps,
    metrics,
    weakLabel: gt.weakLabel,
    disclaimer: gt.disclaimer,
    weakLabelRefOnly
  }
  if (options.outputPath) await fsp.writeFile(options.outputPath, JSON.stringify(report, null, 2), 'utf8')
  return report
}

// ── 0. 统计公式真值表（合成数仅验证公式，不是 POC 实测）──────────────────

describe('POC 统计口径真值表（合成数仅校验公式，非 POC 实测）', () => {
  it('percentile：P50 / P95 插值正确', () => {
    expect(percentile([10, 20, 30, 40, 50], 0.5)).toBe(30)
    expect(percentile([10, 20, 30, 40, 50], 0.95)).toBeCloseTo(48, 6)
    expect(percentile([], 0.95)).toBeNaN()
  })

  it('dotTopK：单位向量精确点积排序', () => {
    const corpus = new Float32Array([
      1, 0, 0,
      0, 1, 0,
      0.8, 0.6, 0
    ])
    const q = new Float32Array([0, 1, 0])
    expect(dotTopK(q, corpus, 3, 3).map((x) => x.index)).toEqual([1, 2, 0])
    expect(dotTopK(q, corpus, 3, 1)[0]!.score).toBeCloseTo(1, 5)
  })

  it('computeRecallAtK / computeHitAtK：Top-20 召回与 Top-5 至少命中 1 张', () => {
    const hits = [
      { retrieved: ['a', 'b', 'c'], positives: ['a', 'c'] },
      { retrieved: ['x', 'y', 'z'], positives: ['b'] }
    ]
    // 查询1：Top-2 命中 a（1/2）；查询2：Top-2 未命中 b（0/1）→ 均值 0.25
    expect(computeRecallAtK(hits.map((h) => ({ retrieved: new Set(h.retrieved), positives: h.positives })), 2)).toBeCloseTo(0.25)
    expect(computeHitAtK(hits, 1)).toBeCloseTo(0.5)
    expect(computeHitAtK(hits, 3)).toBeCloseTo(0.5)
  })

  it('extrapolateIndex10kMinutes：0.3 s/张 → 50 分钟（超出 30 分钟门槛）', () => {
    expect(extrapolateIndex10kMinutes(300)).toBeCloseTo(50, 6)
  })

  it('buildGateVerdicts：全达标 → pass；任一项不足 → fail；缺条件 → not-measured', () => {
    const good = buildGateVerdicts({
      coverCount: 2000, coldLoadMs: 2000, p50EncodeMs: 100, p95EncodeMs: 400,
      peakMemoryDeltaMB: 500, recallAt20: 0.75, hitAt5: 0.85,
      boxTop10HitRate: 0.65, extrapolatedIndex10kMinutes: 20
    }, [])
    expect(good.every((g) => g.status === 'pass')).toBe(true)
    expect(good).toHaveLength(5)

    const bad = buildGateVerdicts({
      ...{ coverCount: 2000, coldLoadMs: 2000, p50EncodeMs: 100, p95EncodeMs: 400,
        peakMemoryDeltaMB: 500, recallAt20: 0.75, hitAt5: 0.85,
        boxTop10HitRate: 0.65, extrapolatedIndex10kMinutes: 20 },
      p95EncodeMs: 700
    }, [])
    expect(bad.find((g) => g.id === 'latencyMemory')?.status).toBe('fail')

    const unmeasured = buildGateVerdicts(undefined, ['缺模型'])
    expect(unmeasured.every((g) => g.status === 'not-measured')).toBe(true)
  })
})

// ── 1. 本机条件审计（诚实报告缺口，绝不编造实测数字）──────────────────────

describe('本机 POC 条件审计（硬闸门逐条状态，不编造数字）', () => {
  it('强制 CPU provider + 本机硬件事实被如实识别', () => {
    const m = detectPocMachine()
    expect(m.provider).toBe('cpu')
    expect(m.cpuCores).toBeGreaterThan(0)
    expect(m.totalMemoryGB).toBeGreaterThan(0)
    expect(m.gpuNote).toContain('cpu')
  })

  it('缺少模型/正例集/2000 封面时返回 not-measured，并打印可复现命令', async () => {
    // 真实实测运行时环境变量会指向有效模型/正例集；本用例刻意清空以验证「缺条件绝不把占位数据当通过」
    const savedModel = process.env['IDBOX_POC_MODEL']
    const savedGround = process.env['IDBOX_POC_GROUND_TRUTH']
    delete process.env['IDBOX_POC_MODEL']
    delete process.env['IDBOX_POC_GROUND_TRUTH']
    let report: PocRunResult
    try {
      report = await runVisualPoc({
        coverDirs: defaultCoverDirs(),
        modelPath: undefined,
        groundTruthPath: undefined
      })
    } finally {
      if (savedModel !== undefined) process.env['IDBOX_POC_MODEL'] = savedModel
      if (savedGround !== undefined) process.env['IDBOX_POC_GROUND_TRUTH'] = savedGround
    }
    expect(report.status).toBe('not-measured')
    expect(report.gates).toHaveLength(5)
    expect(report.gates.every((g) => g.status === 'not-measured')).toBe(true)
    expect(report.metrics).toBeUndefined()
    expect(report.gaps.join('\n')).toContain('IDBOX_POC_COVERS')
    expect(report.gaps.join('\n')).toContain('IDBOX_POC_GROUND_TRUTH')

    const localCovers = discoverCoverSamples(defaultCoverDirs()).length
    console.log('\n[T01 POC 条件审计]')
    console.log(`  机器: ${report.machine.cpuModel} / ${report.machine.cpuCores} 物理核 / ${report.machine.totalMemoryGB} GB RAM / ${report.machine.platform} ${report.machine.osRelease}`)
    console.log(`  GPU: ${report.machine.gpuNote}`)
    console.log(`  provider: ${report.machine.provider}（仅 CPU，默认 4 线程）`)
    console.log(`  本机已发现真实封面: ${localCovers} 张（门槛 ≥ ${POC_GATES.minCovers}）`)
    for (const g of report.gates) console.log(`  闸门 ${g.id}: ${g.status} | 门槛 ${g.threshold} | ${g.detail}`)
    for (const gap of report.gaps) console.log(`  ${gap}`)
  })

  it('ORT CPU 会话骨架：硬拒 mobileclip 路径，并只以 cpu provider 创建会话', async () => {
    const calls: Array<{ modelPath: string; opts: Record<string, unknown> }> = []
    const fakeOrt: OrtModuleLike = {
      Tensor: class {
        constructor(public type: string, public data: Float32Array, public dims: number[]) {}
      },
      InferenceSession: {
        create: async (modelPath: string, opts: Record<string, unknown>) => {
          calls.push({ modelPath, opts })
          return {
            run: async () => ({ output: { data: new Float32Array(VISUAL_DIM).fill(1), dims: [1, VISUAL_DIM] } }),
            release: () => {}
          }
        }
      }
    }
    const tmp = await fsp.mkdtemp(path.join(os.tmpdir(), 'idbox-visual-ort-'))
    try {
      const model = path.join(tmp, 'model.onnx')
      await fsp.writeFile(model, 'fixture-not-a-real-onnx-model')
      const handle = await loadVisualSession({ modelPath: model, ortLoader: () => fakeOrt, threads: 4 })
      expect(calls[0]!.opts['executionProviders']).toEqual(['cpu'])
      expect(calls[0]!.opts['intraOpNumThreads']).toBe(4)
      const out = await handle.encode(new Float32Array(3 * VISUAL_INPUT_SIZE * VISUAL_INPUT_SIZE))
      expect(out).toHaveLength(VISUAL_DIM)
      expect(out[0]!).toBeCloseTo(1 / Math.sqrt(VISUAL_DIM), 6)
      handle.dispose()
    } finally {
      await fsp.rm(tmp, { recursive: true, force: true })
    }
    await expect(loadVisualSession({ modelPath: path.join(tmp, 'mobileclip_vision.onnx'), ortLoader: () => fakeOrt }))
      .rejects.toThrow('许可红线')
  })
})

// ── 2. 许可红线与主包零增重守卫 ───────────────────────────────────────────

const readRoot = (rel: string): string => fs.readFileSync(path.join(ROOT, rel), 'utf8')

describe('许可红线与主包零增重守卫', () => {
  it('共享常量与 verify-visual-ext.cjs 逐字一致', () => {
    const script = readRoot('scripts/verify-visual-ext.cjs')
    expect(script).toContain(`const MODEL_ID = '${VISUAL_MODEL_ID}'`)
    expect(script).toContain(`const ALLOWED_LICENSE = '${VISUAL_ALLOWED_LICENSE}'`)
    expect(script).toContain(`const MODEL_BYTES = ${VISUAL_MODEL_BYTES}`)
    expect(script).toContain(`const DIM = ${VISUAL_DIM}`)
    expect(script).toContain(`const INPUT_SIZE = ${VISUAL_INPUT_SIZE}`)
    expect(VISUAL_EXTENSION_REVISION).toContain('siglip2')
  })

  it('硬拒 Apple MobileCLIP / apple-amlr 关键字', () => {
    expect(isForbiddenModelName('Xenova/mobileclip_s0')).toBe(true)
    expect(isForbiddenModelName('plhery/MobileCLIP2-S0')).toBe(true)
    expect(isForbiddenModelName('license: apple-amlr')).toBe(true)
    expect(isForbiddenModelName(VISUAL_MODEL_ID)).toBe(false)
  })

  it('主包 package.json 零视觉/ORT 依赖，extraResources 未增', () => {
    const pkg = JSON.parse(readRoot('package.json')) as {
      dependencies: Record<string, string>
      devDependencies: Record<string, string>
      build: { extraResources: unknown[] }
    }
    for (const name of ['onnxruntime-node', '@huggingface/transformers', 'sharp', 'better-sqlite3']) {
      expect(pkg.dependencies[name]).toBeUndefined()
      expect(pkg.devDependencies[name]).toBeUndefined()
    }
    expect(JSON.stringify(pkg.build.extraResources)).not.toMatch(/visual|onnx|siglip/i)
    // ORT 只能经变量模块名懒加载，避免 verify-deps.cjs 字面量扫描把它当主包缺失依赖
    for (const rel of ['src/main/visual/ortSession.ts', 'src/main/visual/extension.ts']) {
      expect(readRoot(rel)).not.toMatch(/require\(['"]onnxruntime-node['"]\)/)
    }
    const verifyDeps = readRoot('scripts/verify-deps.cjs')
    expect(verifyDeps).toContain('createRequire')
  })
})

// ── 3. verify-visual-ext.cjs 合成夹具自测（明确标注 FIXTURE）──────────────

const tempDirs: string[] = []
afterEach(async () => {
  while (tempDirs.length) {
    const d = tempDirs.pop()!
    await fsp.rm(d, { recursive: true, force: true }).catch(() => {})
  }
})

function runVerify(args: string[]): { status: number | null; out: string } {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', 'verify-visual-ext.cjs'), ...args], {
    cwd: ROOT,
    encoding: 'utf8',
    timeout: 30000
  })
  return { status: r.status, out: `${r.stdout || ''}${r.stderr || ''}` }
}

async function makeFixture(patch?: {
  license?: string
  manifestUrl?: string
  manifestSha256?: string
  manifestModelId?: string
  sha256Mismatch?: boolean
}): Promise<string> {
  const dir = await fsp.mkdtemp(path.join(os.tmpdir(), 'idbox-ext-fixture-'))
  tempDirs.push(dir)
  const model = Buffer.from('SYNTHETIC-FIXTURE-NOT-A-REAL-ONNX-MODEL')
  await fsp.writeFile(path.join(dir, 'model.onnx'), model)
  const sha = createHash('sha256').update(model).digest('hex')
  await fsp.writeFile(path.join(dir, 'LICENSE'), patch?.license ?? 'Apache License\nVersion 2.0, January 2004\n')
  await fsp.writeFile(path.join(dir, 'THIRD_PARTY_NOTICES'), 'onnxruntime-node — MIT License\n')
  await fsp.writeFile(path.join(dir, 'preprocessor.json'), JSON.stringify({ input_size: VISUAL_INPUT_SIZE }))
  await fsp.writeFile(path.join(dir, 'manifest.json'), JSON.stringify({
    url: patch?.manifestUrl ?? 'https://idbox.example/visual-extension.zip',
    sha256: patch?.sha256Mismatch ? '0'.repeat(64) : (patch?.manifestSha256 ?? sha),
    size: model.length,
    modelId: patch?.manifestModelId ?? VISUAL_MODEL_ID,
    revision: VISUAL_EXTENSION_REVISION,
    dim: VISUAL_DIM,
    license: VISUAL_ALLOWED_LICENSE
  }))
  return dir
}

describe('verify-visual-ext.cjs 契约校验（合成夹具，非真实模型包）', () => {
  it('无参静态契约自检通过，并明确声明未校验模型 SHA256', () => {
    const r = runVerify([])
    expect(r.status).toBe(0)
    expect(r.out).toContain('静态契约校验通过')
    expect(r.out).toContain('未校验 model.onnx SHA256')
  })

  it('合法合成夹具通过（FIXTURE MODE，跳过真实 94,737,653 B 校验）', async () => {
    const dir = await makeFixture()
    const r = runVerify([dir, '--fixture'])
    expect(r.status).toBe(0)
    expect(r.out).toContain('FIXTURE MODE')
    expect(r.out).toContain('扩展包校验通过')
  })

  it('许可不是 Apache-2.0 → 失败', async () => {
    const dir = await makeFixture({ license: 'Apple ML Research Model License Agreement' })
    expect(runVerify([dir, '--fixture']).status).toBe(1)
  })

  it('manifest 含 mobileclip 关键字 → 硬拒', async () => {
    const dir = await makeFixture({ manifestUrl: 'https://example.com/mobileclip_s0.onnx' })
    const r = runVerify([dir, '--fixture'])
    expect(r.status).toBe(1)
    expect(r.out).toContain('mobileclip')
  })

  it('model.onnx SHA256 不匹配 → 失败', async () => {
    const dir = await makeFixture({ sha256Mismatch: true })
    const r = runVerify([dir, '--fixture'])
    expect(r.status).toBe(1)
    expect(r.out).toContain('SHA256 不匹配')
  })

  it('真实模式（非 fixture）下 94,737,653 B 字节数不符 → 失败', async () => {
    const dir = await makeFixture()
    const r = runVerify([dir])
    expect(r.status).toBe(1)
    expect(r.out).toContain('字节数')
  })
})

// ── 4. 真实 POC 实测（仅 IDBOX_POC_REAL_RUN=1 时执行）──────────────────

describe('F01 POC 真实 CPU 实测（需完整条件，绝不编造）', () => {
  it('ORT CPU provider 4 线程 + 真实模型 + 真实封面 + 弱标注正例集', async () => {
    if (process.env['IDBOX_POC_REAL_RUN'] !== '1') {
      console.log('[POC 真实实测] 未设置 IDBOX_POC_REAL_RUN=1，跳过真实推理')
      return
    }
    const { createRequire } = await import('node:module')
    const ortModulePath = process.env['IDBOX_POC_ORT_MODULE']
    const cacheDir = process.env['IDBOX_POC_DECODE_CACHE']
    const outputPath = process.env['IDBOX_POC_OUTPUT']
    if (!ortModulePath || !cacheDir) throw new Error('真实实测需要 IDBOX_POC_ORT_MODULE 与 IDBOX_POC_DECODE_CACHE')

    // 工程师已修复 src/main/visual/ortSession.ts 的输出张量选择（优先 pooler_output），
    // 且 poc-native-image-cache.cjs 已按 Electron 33 裸 RGBA Buffer 形态提供 toBitmap()；
    // 因此这里直传真实 ORT 模块，全程跑未做任何适配的生产 src/main/visual/* 代码。
    const ort = createRequire(__filename)(ortModulePath) as OrtModuleLike
    const ortLoader = (): OrtModuleLike => ort
    const { createCachedNativeImageFactory } = createRequire(__filename)(
      path.join(ROOT, 'scripts', 'poc-native-image-cache.cjs')
    ) as {
      createCachedNativeImageFactory: (dir: string) => { nativeImage: NativeImageFactory; decodeStats: { count: number; totalMs: number; avgMs: number } }
    }
    const cached = createCachedNativeImageFactory(cacheDir)
    const report = await runVisualPoc({
      coverDirs: defaultCoverDirs(),
      modelPath: process.env['IDBOX_POC_MODEL'],
      groundTruthPath: process.env['IDBOX_POC_GROUND_TRUTH'],
      threads: Number(process.env['IDBOX_POC_THREADS'] || 4),
      ortLoader,
      nativeImageFactory: cached.nativeImage,
      outputPath
    })

    console.log('\n[POC 真实 CPU 实测]')
    console.log(`  机器: ${report.machine.cpuModel} / ${report.machine.cpuLogicalProcessors} 逻辑核 / ${report.machine.totalMemoryGB} GB RAM / ${report.machine.platform} ${report.machine.osRelease}`)
    console.log(`  provider=${report.machine.provider} / threads=${process.env['IDBOX_POC_THREADS'] || 4}`)
    console.log(`  Electron nativeImage 预解码缓存: ${cached.decodeStats.count} 张，合计 ${cached.decodeStats.totalMs.toFixed(1)} ms，均值 ${cached.decodeStats.avgMs.toFixed(2)} ms/张`)
    if (report.metrics) {
      for (const [k, v] of Object.entries(report.metrics)) console.log(`  ${k}=${typeof v === 'number' ? v.toFixed(4) : v}`)
    }
    for (const g of report.gates) console.log(`  闸门 ${g.id}: status=${g.status} measured=${g.measured} threshold=${g.threshold} | ${g.detail}`)
    for (const gap of report.gaps) console.log(`  [缺口] ${gap}`)
    expect(report.metrics).toBeDefined()
    expect(report.gates).toHaveLength(5)
  }, 600000)

  it('回归验证：Electron 33 裸 Buffer toBitmap + 真实 ORT pooler_output 输出（无夹具适配）', async () => {
    if (process.env['IDBOX_POC_REAL_RUN'] !== '1') return
    const { createRequire } = await import('node:module')
    const { createHash } = await import('node:crypto')
    const ortModulePath = process.env['IDBOX_POC_ORT_MODULE']
    const cacheDir = process.env['IDBOX_POC_DECODE_CACHE']
    const modelPath = process.env['IDBOX_POC_MODEL']
    const groundTruthPath = process.env['IDBOX_POC_GROUND_TRUTH']
    if (!ortModulePath || !cacheDir || !modelPath || !groundTruthPath) {
      throw new Error('回归验证需要 IDBOX_POC_ORT_MODULE / IDBOX_POC_DECODE_CACHE / IDBOX_POC_MODEL / IDBOX_POC_GROUND_TRUTH')
    }
    const gt = loadGroundTruth(groundTruthPath)
    if (!gt.ok) throw new Error(gt.reason)
    const sample = gt.data.queries[0]!.queryPath
    const key = createHash('sha1').update(sample).digest('hex')
    const cacheIndex = JSON.parse(fs.readFileSync(path.join(cacheDir, 'index.json'), 'utf8')) as {
      items: Record<string, { w: number; h: number }>
    }
    const dims = cacheIndex.items[key]
    if (!dims) throw new Error(`解码缓存缺失：${sample}`)

    // 模拟 Electron 33：toBitmap() 返回裸 RGBA Buffer，getSize() 提供宽高
    const electron33Factory: NativeImageFactory = {
      createFromPath: (p) => {
        const k = createHash('sha1').update(p).digest('hex')
        const raw256 = fs.readFileSync(path.join(cacheDir, `${k}.r256`))
        const rawFull = fs.readFileSync(path.join(cacheDir, `${k}.raw`))
        return {
          getSize: () => ({ width: dims.w, height: dims.h }),
          resize: (o) => {
            const bm = {
              getSize: () => ({ width: o.width, height: o.height }),
              toBitmap: () => new Uint8Array(raw256.buffer, raw256.byteOffset, raw256.byteLength)
            }
            return bm
          },
          toBitmap: () => new Uint8Array(rawFull.buffer, rawFull.byteOffset, rawFull.byteLength)
        }
      }
    }
    const tensor = preprocessFromPath(sample, { nativeImageFactory: electron33Factory })
    expect(tensor).toHaveLength(3 * VISUAL_INPUT_SIZE * VISUAL_INPUT_SIZE)
    const boxTensor = preprocessFromPath(sample, {
      box: { x: 0.2, y: 0.2, w: 0.6, h: 0.6 },
      nativeImageFactory: electron33Factory
    })
    expect(boxTensor).toHaveLength(3 * VISUAL_INPUT_SIZE * VISUAL_INPUT_SIZE)

    // 真实 ORT 模块直传（不做 pooler_output → output 映射）
    const realOrt = createRequire(__filename)(ortModulePath) as OrtModuleLike
    const session = await loadVisualSession({ modelPath, threads: 4, ortLoader: () => realOrt })
    try {
      const vec = await session.encode(tensor, VISUAL_INPUT_SIZE)
      expect(vec).toHaveLength(VISUAL_DIM)
      let normSq = 0
      for (const v of vec) normSq += v * v
      expect(Math.sqrt(normSq)).toBeCloseTo(1, 4)
    } finally {
      session.dispose()
    }
    console.log('\n[POC 修复回归] Electron 33 裸 Buffer toBitmap + 真实 ORT pooler_output → 768 维 L2 归一化向量，通过')
  }, 120000)
})
