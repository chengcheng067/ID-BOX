/**
 * 钉选浏览器的**系统剪贴板**状态（2026-12-02，docs/25 TODO-16）。
 *
 * ## 为什么需要缓存（这条决定了"菜单会不会卡"）
 *
 * 判断"剪贴板里有没有文件"必须起一次 PowerShell（200–500ms）。如果在**菜单渲染时**
 * 同步去读，右键会明显卡一下 —— 然后被当成"菜单卡顿"报上来（那是上一版用户投诉过的
 * 症状）。所以这里的做法是：
 * - 菜单打开时**同步读缓存**（`clipboardSnapshotSync`），有值就按它决定置灰；
 * - 缓存超过 `CLIPBOARD_CACHE_TTL_MS` 就在后台**异步刷新**，下次打开即新值；
 * - 我们**自己写**完剪贴板（复制/剪切）时立刻 `rememberClipboard`，不需要再读一次。
 *
 * ## 纪律
 *
 * - 判空**只认** `fs:clipboardRead`（ps1 的 `ContainsFileDropList()`）：Electron 的
 *   `clipboard.availableFormats()` 看不到从资源管理器复制来的文件列表。
 * - 读不到 ≠ 剪贴板为空：`available:false` 时「粘贴」置灰并说明原因（组件缺失 / 超时），
 *   不能既置灰又不解释。
 */
import type { ClipboardReadResult } from '../../shared/ipc'

/** 缓存有效期：5s。比"每次菜单都起子进程"省 200–500ms，又不会长期停留在旧状态 */
export const CLIPBOARD_CACHE_TTL_MS = 5_000

export interface ClipboardSnapshot {
  available: boolean
  files: string[]
  effect: 'copy' | 'cut' | null
  error: string | null
  /** 读取时刻（`Date.now()`）；用于 TTL 判定 */
  at: number
}

let cached: ClipboardSnapshot | null = null
let inflight: Promise<ClipboardSnapshot> | null = null

/** 同步读缓存（菜单渲染用；`null` = 还没读过） */
export function clipboardSnapshotSync(): ClipboardSnapshot | null {
  return cached
}

/** 缓存是否还在有效期内 */
export function clipboardCacheFresh(now: number = Date.now()): boolean {
  return cached !== null && now - cached.at < CLIPBOARD_CACHE_TTL_MS
}

/** 我们自己写完剪贴板后直接更新缓存（省一次 200–500ms 的子进程） */
export function rememberClipboard(files: readonly string[], effect: 'copy' | 'cut'): void {
  cached = {
    available: true,
    files: [...files],
    effect: files.length > 0 ? effect : null,
    error: null,
    at: Date.now()
  }
}

/** 测试用：清空模块级缓存（生产代码不该调） */
export function resetClipboardCache(): void {
  cached = null
  inflight = null
}

function toSnapshot(res: ClipboardReadResult): ClipboardSnapshot {
  return {
    available: res.available,
    files: res.files,
    effect: res.effect,
    error: res.error,
    at: Date.now()
  }
}

/**
 * 取一份快照：缓存新鲜就直接用，否则真读一次（并发调用共享同一个 in-flight promise）。
 *
 * `force` = 强制重读（用户点了「粘贴」前我们要确认剪贴板没变）。
 */
export async function ensureClipboardSnapshot(force = false): Promise<ClipboardSnapshot> {
  if (!force && clipboardCacheFresh() && cached !== null) return cached
  if (inflight !== null) return inflight
  const api = window.modvault as { readClipboardFiles?: () => Promise<ClipboardReadResult> }
  if (typeof api.readClipboardFiles !== 'function') {
    cached = {
      available: false,
      files: [],
      effect: null,
      error: '剪贴板组件不可用',
      at: Date.now()
    }
    return cached
  }
  inflight = api
    .readClipboardFiles()
    .then((res) => {
      cached = toSnapshot(res)
      return cached
    })
    .catch(() => {
      cached = { available: false, files: [], effect: null, error: '读取系统剪贴板失败', at: Date.now() }
      return cached
    })
    .finally(() => {
      inflight = null
    })
  return inflight
}

/**
 * 「粘贴」为什么不能用（`null` = 可用）。
 *
 * 三种不可用要说清不同的话：组件缺失 / 超时（`available:false`）vs 剪贴板里真没文件。
 * 都置灰但不解释，用户会以为功能坏了。
 */
export function pasteBlockedReasonOf(snap: ClipboardSnapshot | null): string | null {
  if (snap === null) return '正在读取剪贴板…'
  if (!snap.available) return snap.error ?? '剪贴板不可用'
  if (snap.files.length === 0) return '剪贴板里没有文件'
  return null
}

/** 复制 / 剪切成功后的提示（剪切要额外说明"源会在粘贴时才移走"） */
export function clipboardWriteNotice(count: number, effect: 'copy' | 'cut'): string {
  if (effect === 'cut') return `已剪切 ${count} 项，粘贴后源文件将移走`
  return `已复制 ${count} 项`
}

export interface PasteOutcomeSummaryInput {
  /** 已落位条数（含跨盘回退复制的） */
  placed: number
  failed: number
  /** 源本来就在目标目录里、因此没做任何动作的条数 */
  sameDir: number
  cut: boolean
  /** 真正 move 成功的条数（同盘 rename） */
  moved: number
  /** 跨盘回退复制、且源已进回收站的条数 */
  trashed: number
  /**
   * 源文件已不存在（剪切后被外部删/改名/移走）的条数，从  里摘出来单说。
   * docs/25 P11 要求的措辞是「N 项源文件已不存在」，与粘贴失败（无权限/占用）不同因：
   * 前者是**剪切态的正常过期**，不该和真正的失败混成一句。
   */
  missing?: number
}

/**
 * 附加项（**撤销条里没有的那些信息**）：源去哪了 / 有几项本来就在目标目录 / 源不存在 / 真失败。
 *
 * 抽出来是因为「结果条」与「提示气泡」两处都要用，而它们**该说的部分不一样**：
 * 撤销条已经写了"已粘贴 N 项"，气泡就只该补这些附加项。
 */
function pasteDetailParts(i: PasteOutcomeSummaryInput): string[] {
  const parts: string[] = []
  if (i.cut && i.trashed > 0) parts.push('源文件已进回收站')
  else if (i.cut && i.moved > 0) parts.push('源文件已移走')
  if (i.sameDir > 0) parts.push(`${i.sameDir} 项已在该文件夹中`)
  const missing = i.missing ?? 0
  if (missing > 0) parts.push(`${missing} 项源文件已不存在`)
  const realFailed = i.failed - missing
  if (realFailed > 0) parts.push(`${realFailed} 项失败`)
  return parts
}

/**
 * 粘贴结果一句话（决定用户知不知道"源到底还在不在"）。
 *
 * 这是整个功能里最容易说谎的一句：剪切跨盘时源是**进了回收站**（可恢复），
 * 而同盘是**移走**，两种都不能笼统说成"已粘贴"。
 *
 * 2026-12-03 用户实测：「已粘贴 0 项（1 项已在该文件夹中）」很别扭 ——
 * **成功的项为 0 时不再提"已粘贴"**：0 是结果，不是动作。此时只报发生了什么：
 * - 全部同目录 → 「1 项已在该文件夹中」
 * - 全部失败   → 「1 项失败」
 * - 什么都没有 → 「没有可粘贴的内容」（兜底，正常路径不会走到）
 * 成功项 > 0 时主句保留（剪切仍说"已移入"），附加项用「；」平铺，不再塞进括号里。
 *
 * ⚠️ 只有在**没有撤销条**时才用它（`placed === 0`，或调用方自己决定不出撤销条）。
 * 出了撤销条就用 {@link pasteFollowUpText}，否则屏幕上会有两句话讲同一件事。
 */
export function pasteSummaryText(i: PasteOutcomeSummaryInput): string {
  const parts = pasteDetailParts(i)
  // 一项都没落位：**不提"已粘贴 0 项"**，直接说结果
  if (i.placed === 0) return parts.length === 0 ? '没有可粘贴的内容' : parts.join('，')

  const lead = i.cut ? `已移入 ${i.placed} 项` : `已粘贴 ${i.placed} 项`
  return parts.length === 0 ? lead : `${lead}；${parts.join('；')}`
}

/**
 * **出了撤销条时**气泡还该说什么；`null` = 一句都不用说（2026-12-03 用户实测「两个气泡说同一件事」）。
 *
 * 原则：**一个操作只给一个反馈**。粘贴成功后底部撤销条自己就写着
 * 「已粘贴 N 项，撤销将把它们移入回收站」——它同时承载了"结果"与"撤销入口"，
 * 再发一条「已粘贴 N 项」的普通提示就是纯重复（截图上就是两条一模一样的话）。
 *
 * 但撤销条**装不下**这些信息，必须留在气泡里：
 * - 源去向（剪切跨盘：源进了回收站 / 同盘：源已移走）—— 不说用户会以为文件丢了；
 * - 「N 项已在该文件夹中」（这部分根本没粘贴）；
 * - 「N 项源文件已不存在」「N 项失败」。
 * 所以不是"出了撤销条就闭麦"，而是"**撤销条说过的不再说**"。
 */
export function pasteFollowUpText(i: PasteOutcomeSummaryInput): string | null {
  // 一项都没落位 → 不会有撤销条，照旧给完整结果（含"没有可粘贴的内容"兜底）
  if (i.placed === 0) return pasteSummaryText(i)
  const parts = pasteDetailParts(i)
  return parts.length === 0 ? null : parts.join('；')
}

/** 撤销条的文案（5 秒，走回收站） */
export function pasteUndoText(count: number): string {
  return `已粘贴 ${count} 项`
}
