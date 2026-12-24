/**
 * V1.5 F01 / F06 / F08 / F09 视觉系共享契约与模型常量（零 Node / electron 依赖）。
 *
 * ## 许可红线（不可协商）
 *
 * `docs/73 §1:15-28`、`docs/76 §2:91`：
 * - 唯一允许的模型：`SigLIP2-B/16-256` 视觉塔 int8（Apache-2.0，768 维，94,737,653 B）；
 * - **Apple MobileCLIP / MobileCLIP2（`apple-amlr`）禁商用，一票否决**；
 *   下载与安装链路硬编码拒绝 `mobileclip` 关键字（见 {@link isForbiddenModelName}）。
 *
 * ## 体积红线
 *
 * 主安装包保持 88.6 MB；ORT 原生 DLL 与模型只进可选扩展包构建链，
 * 不进主包 `package.json` dependencies、不改 `extraResources`（`docs/76 §2:92`）。
 *
 * ## 与 docs/76 §3.2 的一处精度说明
 *
 * `docs/76 §3.2` 写 `nativeImage...resize(224)`（引自 `docs/73 §3:63` 的通用示例），
 * 但本任务钉死的模型是 `siglip2-base-patch16-256`：**原生输入为 256×256**（16×16 patch）。
 * 本文件以 {@link VISUAL_INPUT_SIZE} = 256 为准，224 会导致形状不匹配；
 * `preprocess.ts` 按此常量生成 CHW 张量。
 */

// ── 模型与扩展包常量 ─────────────────────────────────────────────────────

/** 唯一白名单模型 ID（与 `docs/76 §5.2:341` meta.json 一致） */
export const VISUAL_MODEL_ID = 'siglip2-base-patch16-256-vision-int8' as const

/** 扩展包修订号（模型权重 + 预处理参数 + 维度的联合标识） */
export const VISUAL_EXTENSION_REVISION = 'v1-siglip2-b16-256-int8' as const

/** 唯一许可白名单（Apache-2.0，商业可用） */
export const VISUAL_ALLOWED_LICENSE = 'apache-2.0' as const

/** 视觉塔 ONNX 字节数（HF `onnx-community/siglip2-base-patch16-256-ONNX` vision_quantized，docs/73 S17） */
export const VISUAL_MODEL_BYTES = 94737653

/** 视觉向量维度（L2 归一化 float32） */
export const VISUAL_DIM = 768

/** SigLIP2-B/16-256 原生输入边长（正方形 RGB） */
export const VISUAL_INPUT_SIZE = 256

/** SigLIP2 归一化参数（与 Transformers.js SigLIP2Processor 一致，逐通道） */
export const VISUAL_NORMALIZE_MEAN: readonly [number, number, number] = [0.5, 0.5, 0.5]
export const VISUAL_NORMALIZE_STD: readonly [number, number, number] = [0.5, 0.5, 0.5]

/** ORT 输入张量名（onnx-community 导出的 vision_quantized.onnx） */
export const VISUAL_INPUT_TENSOR_NAME = 'pixel_values' as const

/** POC 与正式运行**唯一允许的推理 provider**：CPU（不借 GPU 掩盖低配机性能） */
export const VISUAL_PROVIDER_CPU = 'cpu' as const

/** 扩展包在 `<userData>` 下的目录名 */
export const VISUAL_EXT_DIR_NAME = 'visual-ext' as const

/** 向量索引在 `<userData>` 下的目录名 */
export const VISUAL_INDEX_DIR_NAME = 'visual-index' as const

/** 向量索引布局常量（docs/76 §5.2:335-345） */
export const VISUAL_VECTOR_FILE_NAME = 'vectors.f32' as const
export const VISUAL_IDS_FILE_NAME = 'ids.json' as const
export const VISUAL_META_FILE_NAME = 'meta.json' as const
export const VISUAL_DHASH_FILE_NAME = 'dhash.bin' as const
export const VISUAL_VECTOR_BYTES = 4
export const VISUAL_DHASH_BYTES = 8

/** 扩展包必需文件清单（docs/76 §5.2:346） */
export const VISUAL_EXT_REQUIRED_FILES = [
  'model.onnx',
  'preprocessor.json',
  'LICENSE',
  'THIRD_PARTY_NOTICES',
  'manifest.json'
] as const

/** 扩展包下载地址配置文件（自有渠道，`resources/visual-extension.json`） */
export const VISUAL_EXTENSION_CONFIG_PATH = 'resources/visual-extension.json' as const

/** 许可硬拒关键字：Apple MobileCLIP 系一票否决，大小写不敏感 */
export const FORBIDDEN_MODEL_KEYWORDS = ['mobileclip', 'mobileclip2', 'apple-amlr'] as const

/** 备选降级模型（POC 不过时低切换成本试跑，仍须 Apache-2.0） */
export const VISUAL_FALLBACK_MODEL = {
  modelId: 'dinov2-small-int8',
  dim: 384,
  bytes: 24446700,
  license: VISUAL_ALLOWED_LICENSE
} as const

/** 判断模型名 / URL / 文件名是否踩了许可红线 */
export function isForbiddenModelName(name: string): boolean {
  if (typeof name !== 'string') return false
  const lower = name.toLowerCase()
  return FORBIDDEN_MODEL_KEYWORDS.some((kw) => lower.includes(kw))
}

/** 严格白名单校验模型 ID 与许可（用于安装链路硬断言） */
export function isAllowedVisualModel(modelId: string, license: string): boolean {
  if (isForbiddenModelName(modelId) || isForbiddenModelName(license)) return false
  return modelId === VISUAL_MODEL_ID && license.trim().toLowerCase() === VISUAL_ALLOWED_LICENSE
}

// ── 扩展包 manifest（docs/76 §5.2:346）──────────────────────────────────

export interface VisualExtensionManifest {
  /** 扩展包下载地址（自有渠道；下载动作只取模型包，不上传任何素材字节） */
  url: string
  /** 扩展包或 model.onnx 的 SHA-256（见 `verify-visual-ext.cjs` 口径） */
  sha256: string
  /** 包字节数 */
  size: number
  modelId: string
  revision: string
  dim: number
  license: string
}

/** 安装结果（IPC `visual:downloadExtension` / `visual:installExtension` 返回） */
export interface VisualExtensionInstallResult {
  ok: boolean
  revision?: string
  error?: string
}

// ── 核心共享类型（docs/76 §4.5:258-281、§4.4:225-236）───────────────────

/** 归一化 0..1 的框选局部矩形 */
export interface VisualBox {
  x: number
  y: number
  w: number
  h: number
}

/** 智能集合视觉种子：只存本地参数，绝不存图片字节 */
export interface VisualSeed {
  kind: 'visual-query'
  assetId?: string
  /** 外部参考图哈希，绝不存图片字节 */
  thumbSha256?: string
  box?: VisualBox
  modelId: string
  revision: string
}

/** 单条相似结果 */
export interface VisualHit {
  assetId: string
  /** 余弦相似度 [-1, 1] */
  score: number
  reason: 'near-duplicate' | 'visual-similar'
  dHashDistance?: number
}

/** 降级等级：L0 无扩展 / L1 校验失败回退 / L2 索引未完成 / L3 就绪 */
export type VisualLevel = 'L0' | 'L1' | 'L2' | 'L3'

/** `visual:getStatus` / `visual:controlIndex` 返回 */
export interface VisualIndexStatus {
  level: VisualLevel
  extensionInstalled: boolean
  extensionVersion?: string
  modelId: string
  revision: string
  modelSha256?: string
  indexedCount: number
  totalCount: number
  paused: boolean
  reason?: string
}

/** `visual:findSimilar` 入参 */
export interface VisualQueryInput {
  source: 'asset' | 'file' | 'buffer'
  assetId?: string
  filePath?: string
  buffer?: Uint8Array
  box?: VisualBox
  limit?: number
}

/** `visual:findSimilar` 返回（永不 reject，失败在 error 字段） */
export interface VisualQueryResult {
  ok: boolean
  level: VisualLevel
  hits: VisualHit[]
  indexedCount: number
  totalCount: number
  degradedMessage?: string
  reason?: string
}

/** `visual:indexProgress` 事件载荷 */
export interface VisualIndexProgressEvent {
  indexedCount: number
  totalCount: number
  paused: boolean
  phase: 'idle' | 'encoding' | 'writing' | 'rebuilding'
}

/** F06 只读聚类建议组（零删除接口） */
export interface VisualGroup {
  id: string
  assetIds: string[]
  avgScore: number
  reason: 'near-duplicate' | 'style-similar'
}

/** `visual:cluster` 返回 */
export interface VisualClusterResult {
  ok: boolean
  nearDuplicates: VisualGroup[]
  styleClusters: VisualGroup[]
  generatedAt: number
  reason?: string
}

/** 向量索引 meta.json（docs/76 §5.2:341） */
export interface VisualIndexMeta {
  apiVersion: 1
  modelId: string
  revision: string
  preprocessorHash: string
  dim: number
  vectorBytes: number
  count: number
  thumbSaltAlgorithm: string
  extensionSha256: string
  createdAt: string
  updatedAt: string
}

/** ids.json 单条槽位（docs/76 §5.2:343） */
export interface VisualIndexSlot {
  slot: number
  assetId: string
  thumbFile: string
  thumbSalt: string
  status: 'ready' | 'tombstone'
}

// ── F09 主色共享类型（docs/76 §4.5:273-280）─────────────────────────────

export type ColorFamily =
  | 'warm-wood'
  | 'cream'
  | 'morandi-gray'
  | 'deep-brown'
  | 'black'
  | 'red'
  | 'blue'
  | 'green'

export interface DominantColorFeature {
  thumbSalt: string
  /** 3–5 个 #RRGGBB */
  palette: string[]
  families: { family: ColorFamily; weight: number }[]
  /** 低饱和 → 区分度有限提示 */
  neutral: boolean
  updatedAt: string
}

export interface ColorExtractResult {
  ok: boolean
  palette?: string[]
  families?: { family: ColorFamily; weight: number }[]
  neutral?: boolean
  error?: string
}

// ── POC 统计契约（批次 0 五条硬闸门，docs/76 §7 T01:555）─────────────────

/** 五条硬闸门阈值（任何统计脚本 / 断言共用这一份常量） */
export const POC_GATES = {
  /** ① ≥2000 张真实封面本地加载 */
  minCovers: 2000,
  /** ② 单图编码 P95 ≤0.5 s（500 ms） */
  maxP95EncodeMs: 500,
  /** ② 冷加载 ≤3 s（3000 ms） */
  maxColdLoadMs: 3000,
  /** ② 峰值内存增量 ≤600 MB（含 ORT DLL） */
  maxPeakMemoryDeltaMB: 600,
  /** ③ 100 查询 × 20 组人工正例集 Top-20 召回 ≥70% */
  minRecallAt20: 0.70,
  /** ③ Top-5 至少命中 1 张正例 ≥80% */
  minHitAt5: 0.80,
  /** ③ 人工正例集规模：100 查询 × 20 组 */
  queryCount: 100,
  groupCount: 20,
  /** ④ 框选局部组 Top-10 命中 ≥60% */
  minBoxTop10HitRate: 0.60,
  /** ⑤ 1 万资产后台建索引目标 ≤30 分钟 */
  maxIndex10kMinutes: 30,
  indexTargetAssets: 10000
} as const

export type PocGateId = 'covers' | 'latencyMemory' | 'recall' | 'boxLocal' | 'index10k'
export type PocGateStatus = 'pass' | 'fail' | 'not-measured'

export interface PocGateVerdict {
  id: PocGateId
  status: PocGateStatus
  measured?: number | string
  threshold: string
  detail: string
}

export interface PocMachineInfo {
  platform: string
  osRelease: string
  cpuModel: string
  cpuCores: number
  cpuLogicalProcessors: number
  totalMemoryGB: number
  /** 仅记录事实，POC 不使用 GPU */
  gpuNote: string
  /** 硬约束：只能为 'cpu' */
  provider: typeof VISUAL_PROVIDER_CPU
}

export interface PocReport {
  status: 'pass' | 'fail' | 'not-measured'
  machine: PocMachineInfo
  gates: PocGateVerdict[]
  /** 未具备的条件与可复现命令（未测时必填，绝不编数字） */
  gaps: string[]
  metrics?: {
    coverCount: number
    coldLoadMs: number
    p50EncodeMs: number
    p95EncodeMs: number
    peakMemoryDeltaMB: number
    recallAt20: number
    hitAt5: number
    boxTop10HitRate: number
    extrapolatedIndex10kMinutes: number
  }
}
