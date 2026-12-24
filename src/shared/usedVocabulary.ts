/**
 * F04「插件词表侧车」磁盘契约 + 纯校验（零 Node / electron 依赖）。
 *
 * ## 契约来源
 *
 * `docs/76-V1.5增量架构与任务分解.md §4.5:240-256`、`§5.1:287-333`；
 * `docs/75-V1.5增量PRD-已拍板.md §2 F04:175-213`、`§4:320-328`。
 *
 * ## 落点与通道边界
 *
 * 词表是**第二条独立通道**，与既有全局计数通道逐字并行、互不替代：
 * - 全局计数（不改）：`%APPDATA%\idbox_export\usage\<jobId>.json` → `src/shared/inboxUsage.ts:42`；
 * - 词表侧车（本文件）：`<libraryDir>/<大类>/<一级>/<二级>/<资产名>/.idbox-used.json`，
 *   写在**被用过的那个模型文件夹内**，由 SketchUp 插件在双击插入模型时原子追加。
 *
 * 主程序扫描 / 导入 / 整库打包 / 本项目打包四处必须用 {@link isUsedSidecar} 排除它，
 * 绝不当成新资产、绝不写进任何交付包。
 *
 * ## 设计约束
 *
 * - 只读纯函数，不 import `node:*` / `electron`，所以 `environment:'node'` 单测可直接跑；
 * - 读侧**整份判废**（不做缺字段补默认）：损坏 / 字段缺失 / 超过 1 MB / 非法字符的侧车
 *   整份跳过并计入 `ignored`，绝不崩主程序，也绝不把半截统计混进汇总；
 * - 写侧（插件 `project_usage.rb`）与本文件逐字共用常量与字段形态，避免两侧漂移。
 */

/** 固定名侧车文件（唯一授权写盘点例外，大小写不敏感匹配） */
export const USED_SIDECAR_NAME = '.idbox-used.json' as const

/** 插件原子写中间态后缀：`.idbox-used.json.tmp` */
export const USED_SIDECAR_TMP_SUFFIX = '.tmp' as const

/** 词表协议版本（只认 1） */
export const USED_VOCABULARY_API_VERSION = 1 as const

/** `sidecar` 判别字段（与协议版本配套，防止把别的 JSON 误认成词表） */
export const USED_SIDECAR_MARKER = 'idbox-used-v1' as const

/** 单份词表最大字节数：1 MiB（按 UTF-8 字节计，不是字符数） */
export const USED_VOCABULARY_MAX_BYTES = 1024 * 1024

/** `assetId` 长度上限（UUID 36 字符，留一倍余量，与 `shared/inboxUsage.ts:67` 同口径） */
export const USED_VOCABULARY_ASSET_ID_MAX_LEN = 64

/** `pluginVersion` 长度上限（防止外部进程塞超长字符串） */
export const USED_VOCABULARY_PLUGIN_VERSION_MAX_LEN = 32

/** 单份词表最多记录条数（1 MiB 上限之外的第二道纵深防线） */
export const USED_VOCABULARY_MAX_RECORDS = 20000

// ── 类型（严格对齐 docs/76 §4.5）────────────────────────────────────────

/**
 * 一条「某个 .skp 在某项目里用过这个资产」的事实记录。
 *
 * 必填统计字段 5 项：`projectFolder / skpIdentity / assetId / at / pluginVersion`；
 * 附加防伪字段 `skpFingerprint`（docs/76 §5.1:312），用于防止另存/复制造成双重归属。
 */
export interface UsedVocabularyRecord {
  /** 归一化后的归属项目文件夹绝对路径（Windows 盘符或 UNC） */
  projectFolder: string
  /** `'path:' + sha256(归一化 .skp 绝对路径)`，同一 .skp 的唯一身份 */
  skpIdentity: string
  /** `'sha256:' + .skp 文件字节指纹`，识别另存/复制出的同一份建模文件 */
  skpFingerprint: string
  /** `index.json` 记录的资产 UUID（与顶层 `assetId` 一致） */
  assetId: string
  /** ISO 8601 带时区偏移，首次使用时间（归属冲突裁决按最早 `at` 胜） */
  at: string
  /** `core.rb` 的 `PLUGIN_VERSION` */
  pluginVersion: string
}

/** 一份模型文件夹内的词表侧车（唯一事实源，P1/P2 统计不改格式） */
export interface UsedVocabulary {
  apiVersion: 1
  sidecar: 'idbox-used-v1'
  /** 与每条 `record.assetId` 一致，供完整性校验 */
  assetId: string
  /** ISO 8601 带时区偏移，最近一次成功追加时间 */
  updatedAt: string
  records: UsedVocabularyRecord[]
}

/** 解析结果（失败必带人类可读中文 reason，直接进 `ignored` 日志） */
export type UsedVocabularyParseResult =
  | { ok: true; vocabulary: UsedVocabulary }
  | { ok: false; reason: string }

// ── 纯校验正则 ───────────────────────────────────────────────────────────

/** 字段值非法字符（Windows 保留字符 + 路径分隔符 + 控制字符；与 `shared/inboxUsage.ts:88` 同口径） */
const ILLEGAL_CHARS_RE = /[\\/:*?"<>|\u0000-\u001f\u007f]/

/** 绝对路径中允许分隔符，但仍拒绝 Windows 保留字符与控制字符 */
const PATH_ILLEGAL_CHARS_RE = /[<>:"|?*\u0000-\u001f\u007f]/

/** ISO 8601 且必须带时区偏移（`+08:00` / `-05:00` / `Z`），不接受无时区的本地时间串 */
const ISO_WITH_TZ_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/

/** `sha256` 十六进制摘要正文（64 位，大小写均可） */
const SHA256_HEX_BODY = '[0-9a-fA-F]{64}'

/** Windows 绝对路径：盘符 `D:\` / `D:/` 或 UNC `\\server\share` */
const WIN_ABS_PATH_RE = /^(?:[A-Za-z]:[\\/]|\\\\[^\\/]+[\\/][^\\/]+)/

/** `pluginVersion`：`1.3.0` 形态，禁止空白与控制字符 */
const PLUGIN_VERSION_RE = /^[0-9A-Za-z._-]+$/

function isPlainObject(raw: unknown): raw is Record<string, unknown> {
  return typeof raw === 'object' && raw !== null && !Array.isArray(raw)
}

function isIsoWithZone(raw: unknown): raw is string {
  if (typeof raw !== 'string') return false
  const s = raw.trim()
  if (!ISO_WITH_TZ_RE.test(s)) return false
  return Number.isFinite(Date.parse(s))
}

function validateAssetId(raw: unknown, fieldPath: string): { ok: true; value: string } | { ok: false; reason: string } {
  if (typeof raw !== 'string') return { ok: false, reason: `${fieldPath} 缺失或不是字符串` }
  const value = raw.trim()
  if (value.length === 0) return { ok: false, reason: `${fieldPath} 为空` }
  if (value.length > USED_VOCABULARY_ASSET_ID_MAX_LEN) {
    return { ok: false, reason: `${fieldPath} 过长（${value.length} > ${USED_VOCABULARY_ASSET_ID_MAX_LEN}）` }
  }
  if (ILLEGAL_CHARS_RE.test(value)) {
    return { ok: false, reason: `${fieldPath} 含非法字符（路径分隔符 / Windows 保留字符 / 控制字符）` }
  }
  return { ok: true, value }
}

function validateProjectFolder(raw: unknown): { ok: true; value: string } | { ok: false; reason: string } {
  if (typeof raw !== 'string') return { ok: false, reason: 'record.projectFolder 缺失或不是字符串' }
  const value = raw.trim()
  if (value.length === 0) return { ok: false, reason: 'record.projectFolder 为空' }
  if (!WIN_ABS_PATH_RE.test(value)) {
    return { ok: false, reason: `record.projectFolder 不是 Windows 绝对路径（收到「${value}」）` }
  }
  // 盘符冒号只允许出现在索引 1（如 `D:\...`），其余部分不得含 Windows 保留字符
  const body = /^[A-Za-z]:/.test(value) ? value.slice(2) : value
  if (PATH_ILLEGAL_CHARS_RE.test(body)) {
    return { ok: false, reason: 'record.projectFolder 含非法字符（Windows 保留字符 / 控制字符）' }
  }
  return { ok: true, value }
}

/**
 * 判断一个**单段文件名**是不是 F04 词表侧车。
 *
 * - 只认精确名 `.idbox-used.json`（Windows NTFS 大小写不敏感，故大小写不敏感比对）；
 * - 拒绝带路径分隔符的字符串，防止把 `foo/.idbox-used.json` 误判为单段文件名；
 * - `.idbox-used.json.tmp` 是插件原子写中间态，**不算**侧车（读侧不认半截文件）。
 *
 * 用法：`src/main/fsutil.ts:isSkippedFile`、`src/main/packageExport.ts:walkLibraryFiles`
 * 直接 `isUsedSidecar(e.name)`，一处覆盖 rescan / importer / extractor / 打包。
 */
export function isUsedSidecar(name: string): boolean {
  if (typeof name !== 'string' || name.length !== USED_SIDECAR_NAME.length) return false
  if (name.includes('/') || name.includes('\\')) return false
  return name.toLowerCase() === USED_SIDECAR_NAME
}

/**
 * 严格校验一份已 `JSON.parse` 的词表对象（不做任何容错补全）。
 *
 * 判废项：
 * 1. 顶层必须是对象，`apiVersion === 1`、`sidecar === 'idbox-used-v1'`；
 * 2. `assetId` 合法、`updatedAt` 为 ISO 8601 带时区；
 * 3. `records` 是数组且不超过 {@link USED_VOCABULARY_MAX_RECORDS}；
 * 4. 每条记录 6 字段齐备且形态合法（`skpIdentity` 必须 `path:<64hex>`、
 *    `skpFingerprint` 必须 `sha256:<64hex>`、`projectFolder` 必须 Windows 绝对路径、
 *    `at` 带时区、`pluginVersion` 合法）；
 * 5. 每条 `record.assetId === vocabulary.assetId`（完整性）；
 * 6. `(skpIdentity, assetId)` 不得重复（写侧幂等约束，重复即视为损坏）。
 */
export function parseUsedVocabulary(raw: unknown): UsedVocabularyParseResult {
  if (!isPlainObject(raw)) return { ok: false, reason: '词表不是一个 JSON 对象' }

  if (raw['apiVersion'] !== USED_VOCABULARY_API_VERSION) {
    return {
      ok: false,
      reason: `apiVersion 不是 ${USED_VOCABULARY_API_VERSION}（收到「${String(raw['apiVersion'])}」）`
    }
  }
  if (raw['sidecar'] !== USED_SIDECAR_MARKER) {
    return {
      ok: false,
      reason: `sidecar 不是 ${USED_SIDECAR_MARKER}（收到「${String(raw['sidecar'])}」）`
    }
  }

  const topAsset = validateAssetId(raw['assetId'], 'assetId')
  if (!topAsset.ok) return topAsset

  if (!isIsoWithZone(raw['updatedAt'])) {
    return { ok: false, reason: 'updatedAt 缺失或不是带时区的 ISO 8601 时间' }
  }
  const updatedAt = (raw['updatedAt'] as string).trim()

  const rawRecords = raw['records']
  if (!Array.isArray(rawRecords)) return { ok: false, reason: 'records 缺失或不是数组' }
  if (rawRecords.length > USED_VOCABULARY_MAX_RECORDS) {
    return { ok: false, reason: `records 条数超过上限 ${USED_VOCABULARY_MAX_RECORDS}` }
  }

  const records: UsedVocabularyRecord[] = []
  const seen = new Set<string>()
  for (let i = 0; i < rawRecords.length; i++) {
    const item: unknown = rawRecords[i]
    const tag = `records[${i}]`
    if (!isPlainObject(item)) return { ok: false, reason: `${tag} 不是对象` }

    const projectFolder = validateProjectFolder(item['projectFolder'])
    if (!projectFolder.ok) return { ok: false, reason: `${tag}.${projectFolder.reason}` }

    const skpIdentityRaw = typeof item['skpIdentity'] === 'string' ? item['skpIdentity'].trim() : ''
    if (!new RegExp(`^path:${SHA256_HEX_BODY}$`).test(skpIdentityRaw)) {
      return { ok: false, reason: `${tag}.skpIdentity 不是 path:<sha256hex>` }
    }

    const skpFingerprintRaw = typeof item['skpFingerprint'] === 'string' ? item['skpFingerprint'].trim() : ''
    if (!new RegExp(`^sha256:${SHA256_HEX_BODY}$`).test(skpFingerprintRaw)) {
      return { ok: false, reason: `${tag}.skpFingerprint 不是 sha256:<sha256hex>` }
    }

    const recordAsset = validateAssetId(item['assetId'], `${tag}.assetId`)
    if (!recordAsset.ok) return recordAsset
    if (recordAsset.value !== topAsset.value) {
      return { ok: false, reason: `${tag}.assetId 与顶层 assetId 不一致（词表损坏或串档）` }
    }

    if (!isIsoWithZone(item['at'])) {
      return { ok: false, reason: `${tag}.at 缺失或不是带时区的 ISO 8601 时间` }
    }
    const at = (item['at'] as string).trim()

    const rawVersion = item['pluginVersion']
    if (typeof rawVersion !== 'string') {
      return { ok: false, reason: `${tag}.pluginVersion 缺失或不是字符串` }
    }
    const pluginVersion = rawVersion.trim()
    if (pluginVersion.length === 0 || pluginVersion.length > USED_VOCABULARY_PLUGIN_VERSION_MAX_LEN ||
        !PLUGIN_VERSION_RE.test(pluginVersion)) {
      return { ok: false, reason: `${tag}.pluginVersion 格式不合法` }
    }

    const key = `${skpIdentityRaw}\u0000${recordAsset.value}`
    if (seen.has(key)) {
      return { ok: false, reason: `${tag} 与已有记录的 (skpIdentity, assetId) 重复` }
    }
    seen.add(key)

    records.push({
      projectFolder: projectFolder.value,
      skpIdentity: skpIdentityRaw,
      skpFingerprint: skpFingerprintRaw,
      assetId: recordAsset.value,
      at,
      pluginVersion
    })
  }

  return {
    ok: true,
    vocabulary: {
      apiVersion: USED_VOCABULARY_API_VERSION,
      sidecar: USED_SIDECAR_MARKER,
      assetId: topAsset.value,
      updatedAt,
      records
    }
  }
}

/**
 * 从磁盘文本解析一份词表：先卡 UTF-8 字节上限，再 `JSON.parse`，最后走严格 schema。
 *
 * 读侧调用范式（T02 `main/projectUsed.ts`）：
 * ```
 * const parsed = parseUsedVocabularyText(await fs.readFile(sidecarAbs, 'utf8'))
 * if (!parsed.ok) { ignored.push({ file: sidecarAbs, reason: parsed.reason }); continue }
 * ```
 * 超过 1 MB 时**不解析 JSON**，避免巨型坏文件拖慢主进程或打爆堆内存。
 */
export function parseUsedVocabularyText(text: string): UsedVocabularyParseResult {
  if (typeof text !== 'string') return { ok: false, reason: '词表内容不是字符串' }
  const bytes = new TextEncoder().encode(text).length
  if (bytes > USED_VOCABULARY_MAX_BYTES) {
    return {
      ok: false,
      reason: `词表超过 ${USED_VOCABULARY_MAX_BYTES} 字节上限（实测 ${bytes} B），整份跳过`
    }
  }
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (err) {
    return { ok: false, reason: `词表 JSON 损坏：${err instanceof Error ? err.message : String(err)}` }
  }
  return parseUsedVocabulary(raw)
}
