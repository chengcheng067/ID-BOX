/**
 * 更新检查接线层 —— 从 WorkBuddy 后端 `releases` 表拉取版本信息，
 * 复用 `updateCheck.ts` 的版本比较与文本清洗，输出同样的 `UpdateInfo`。
 *
 * 设计：
 * 1. **数据源切换**：原走 GitHub Releases API → 改走 WorkBuddy 云数据库 RPC。
 *    好处：不依赖 GitHub、不受 60 次/小时限流、发布流程统一在后端管理。
 * 2. **永不抛异常**（同 updateCheck.ts 契约）：任何失败折进 `UpdateInfo.error`。
 * 3. **跨版本合并**：与 `fetchMergedRelease` 同逻辑 —— 用户跳版本时把中间版本的
 *    说明合并成一份 Markdown，写回 `UpdateInfo.notes`。
 * 4. **依赖可注入**：测试传桩 RPC client，不碰真实后端。
 */
import type { UpdateInfo } from '../shared/types'
import {
  compareVersions,
  normalizeVersion,
  normalizeReleaseNotes,
  MAX_NOTES_CHARS
} from './updateCheck'

// ── 后端 releases 表行结构 ─────────────────────────────────────

interface ReleaseRow {
  version: string
  notes: string | null
  exe_url: string | null
  zip_url: string | null
  published: boolean
  created_at: string
}

// ── RPC client 接口（可注入） ──────────────────────────────────

export interface ReleaseRpcClient {
  database: {
    rpc(
      fn: string,
      args: Record<string, unknown>
    ): Promise<{ data: unknown; error: { message: string } | null }>
  }
}

// ── 版本解析（复用 updateCheck 的纯函数） ──────────────────────

/** 解析版本号：复用 updateCheck 的 parseVersion 逻辑（通过 compareVersions 间接使用） */
function isValidVersion(input: string): boolean {
  // compareVersions 对不可解析的版本退化为字符串比较；
  // 这里需要"是不是可比较的语义化版本"的判定。
  // 用一个技巧：合法版本和自身比较返回 0，非法版本也会返回 0（字符串相等），
  // 所以不能直接靠 compareVersions。改用正则预检。
  if (typeof input !== 'string') return false
  let s = input.trim()
  if (!s) return false
  if (s[0] === 'v' || s[0] === 'V') s = s.slice(1)
  const plus = s.indexOf('+')
  if (plus >= 0) s = s.slice(0, plus)
  const dash = s.indexOf('-')
  if (dash >= 0) s = s.slice(0, dash)
  if (!s) return false
  return /^\d+(\.\d+)*$/.test(s)
}

// ── 文本清洗（复用 updateCheck 的 sanitize 思路） ──────────────

/** 单版说明字符上限（合并后还要过 MAX_NOTES_CHARS 总预算） */
const MAX_SINGLE_NOTES = 6_000
const SINGLE_NOTES_SUFFIX = '\n\n（本版本说明过长，已截断）'
const OLDER_OMITTED_HINT = '\n\n（更早的更新说明已省略，完整内容见 Release 页面）'
const MORE_VERSIONS_HINT = '\n\n还有更早的更新未展示'
const EMPTY_BODY_PLACEHOLDER = '（这个版本没有写更新说明）'
const MAX_MERGED_VERSIONS = 10

/** 截断文本（不切代理对） */
function cutText(value: string, limit: number, suffix: string): string {
  if (value.length <= limit) return value
  const room = Math.max(0, limit - suffix.length)
  let cut = value.slice(0, room)
  const tail = cut.charCodeAt(cut.length - 1)
  if (tail >= 0xd800 && tail <= 0xdbff) cut = cut.slice(0, -1)
  return `${cut}${suffix}`
}

/**
 * 单版 notes → 清洗后的 Markdown。
 * 复用 normalizeReleaseNotes 做类型收敛 + \r 归一化 + 限长，
 * 再做引用块/表格/图片/HTML 行的清洗（同 updateCheck.sanitizeReleaseBody）。
 */
function sanitizeNotes(value: string | null): string | null {
  const normalized = normalizeReleaseNotes(value)
  if (!normalized) return null

  const lines: string[] = []
  for (const rawLine of normalized.split('\n')) {
    let line = rawLine.trim()
    if (!line) { lines.push(''); continue }
    // 引用块
    if (line.startsWith('>')) continue
    // 表格
    if (line.startsWith('|')) continue
    // HTML 整行
    if (/^<\/?[A-Za-z][^>]*>/.test(line)) continue
    // 整行图片
    if (/^!\[[^\]]*\]\([^)]*\)$/.test(line)) { lines.push('[图片已省略]'); continue }
    // 行内图片
    if (/!\[[^\]]*\]\([^)]*\)/.test(line)) {
      line = line.replace(/!\[[^\]]*\]\([^)]*\)/g, '[图片已省略]')
    }
    // 小标题降一级
    const heading = /^(#{1,6})\s/.exec(line)
    if (heading && heading[1].length < 6) line = `#${line}`
    lines.push(line)
  }

  const cleaned = lines.join('\n').replace(/\n{3,}/g, '\n\n').trim()
  if (!cleaned) return null
  return cutText(cleaned, MAX_SINGLE_NOTES, SINGLE_NOTES_SUFFIX)
}

/** 日期提取（ISO → YYYY-MM-DD） */
function releaseDate(iso: string | null): string | null {
  if (!iso) return null
  const m = /^(\d{4}-\d{2}-\d{2})/.exec(iso)
  return m ? m[1] : null
}

/** 构建单版 Markdown 块 */
function buildBlock(row: ReleaseRow): string {
  const ver = normalizeVersion(row.version)
  const date = releaseDate(row.created_at)
  const header = date ? `## v${ver} · ${date}` : `## v${ver}`
  const body = sanitizeNotes(row.notes) ?? EMPTY_BODY_PLACEHOLDER
  return `${header}\n\n${body}`
}

/** 多块拼接 + 总预算守护 */
function joinBlocks(blocks: string[], limit: number): string {
  const text = blocks.join('\n\n---\n\n')
  if (text.length <= limit) return text
  let kept = blocks.slice()
  while (kept.length > 1) {
    kept = kept.slice(0, -1)
    const candidate = `${kept.join('\n\n---\n\n')}${OLDER_OMITTED_HINT}`
    if (candidate.length <= limit) return candidate
  }
  return cutText(`${blocks.join('\n\n---\n\n')}${OLDER_OMITTED_HINT}`, limit, '')
}

// ── 空结果辅助 ──────────────────────────────────────────────────

function emptyInfo(current: string, checkedAt: number, error: UpdateInfo['error']): UpdateInfo {
  return {
    current,
    latest: null,
    hasUpdate: false,
    url: null,
    assetUrl: null,
    publishedAt: null,
    notes: null,
    checkedAt,
    error
  }
}

// ── 核心函数 ──────────────────────────────────────────────────

export interface FetchCloudReleaseOptions {
  /** 当前版本（无 v 前缀） */
  current?: string
  /** 注入的 RPC client（生产不传 → 用 licenseService 的 SDK 单例） */
  rpcClient?: ReleaseRpcClient | null
  /** 结果里的 checkedAt（缺省 Date.now()；测试注入固定值） */
  now?: number
  /**
   * 本机激活码（可选，只读本地凭证）。后端的 `idbox_latest_releases(p_code)` 用它做
   * 灰度白名单：带白名单的版本（`releases.target_codes`）只回给命中的码；
   * 不传 / 未激活 → 只返回公开版，与旧客户端行为一致。
   */
  code?: string | null
}

/**
 * 从 WorkBuddy 后端 `releases` 表拉取更新信息。
 *
 * 后端需要一个 RPC 函数 `idbox_latest_releases()` 返回已发布版本的列表
 * （按 version 降序，最多 100 条）。如果该函数不存在或返回空，
 * 视为"没有更新"（error: null）。
 *
 * **永不抛错**。
 */
export async function fetchCloudRelease(
  opts: FetchCloudReleaseOptions = {}
): Promise<UpdateInfo> {
  const current = normalizeVersion(opts.current ?? '0.0.0') || '0.0.0'
  const checkedAt = typeof opts.now === 'number' && Number.isFinite(opts.now) ? opts.now : Date.now()

  const client = opts.rpcClient
  if (!client) return emptyInfo(current, checkedAt, 'network')

  // 调后端 RPC 拿已发布版本列表；带上激活码（有就带）供后端做灰度白名单过滤
  const licenseCode = typeof opts.code === 'string' ? opts.code.trim().toUpperCase() : ''
  let rows: unknown
  try {
    const { data, error } = await client.database.rpc(
      'idbox_latest_releases',
      licenseCode ? { p_code: licenseCode } : {}
    )
    if (error) return emptyInfo(current, checkedAt, 'network')
    rows = data
  } catch {
    return emptyInfo(current, checkedAt, 'network')
  }

  if (!Array.isArray(rows)) return emptyInfo(current, checkedAt, 'parse')

  // 解析 + 过滤
  const entries: ReleaseRow[] = []
  const seen = new Set<string>()
  for (const item of rows) {
    if (item === null || typeof item !== 'object') continue
    const row = item as Record<string, unknown>
    if (row.published === false) continue
    const rawVer = typeof row.version === 'string' ? row.version : ''
    if (!isValidVersion(rawVer)) continue
    const ver = normalizeVersion(rawVer)
    if (!ver || seen.has(ver)) continue
    seen.add(ver)
    entries.push({
      version: ver,
      notes: typeof row.notes === 'string' ? row.notes : null,
      exe_url: typeof row.exe_url === 'string' ? row.exe_url : null,
      zip_url: typeof row.zip_url === 'string' ? row.zip_url : null,
      published: true,
      created_at: typeof row.created_at === 'string' ? row.created_at : ''
    })
  }

  if (entries.length === 0) return emptyInfo(current, checkedAt, null)

  // 定 latest：按 compareVersions 取最大
  let newest = entries[0]
  for (const entry of entries) {
    if (compareVersions(entry.version, newest.version) > 0) newest = entry
  }

  const latestVer = normalizeVersion(newest.version)
  // 下载链接：优先 zip，退 exe
  const assetUrl = newest.zip_url || newest.exe_url || null
  // url 字段：用 exe_url 的下载页作为兜底（后端存的应该是 GitHub Release 页或下载页）
  const url = newest.exe_url || null

  const base: UpdateInfo = {
    current,
    latest: latestVer,
    hasUpdate: false,
    url,
    assetUrl,
    publishedAt: newest.created_at || null,
    notes: null,
    checkedAt,
    error: null
  }

  // 已是最新 → 没有可合并的区间
  if (compareVersions(latestVer, current) <= 0) return base

  // 跨版本合并
  const inRange = entries
    .filter(
      (e) =>
        compareVersions(e.version, current) > 0 &&
        compareVersions(e.version, latestVer) <= 0
    )
    .sort((a, b) => compareVersions(b.version, a.version))

  if (inRange.length === 0) return base

  const capped = inRange.length > MAX_MERGED_VERSIONS
  const chosen = capped ? inRange.slice(0, MAX_MERGED_VERSIONS) : inRange
  const budget = capped ? MAX_NOTES_CHARS - MORE_VERSIONS_HINT.length : MAX_NOTES_CHARS
  const merged = joinBlocks(chosen.map(buildBlock), budget)

  return {
    ...base,
    hasUpdate: true,
    notes: capped ? `${merged}${MORE_VERSIONS_HINT}` : merged
  }
}