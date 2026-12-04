/**
 * 钉选浏览器**列表名称列宽**的读写桥（2026-12-01 用户需求：列宽可拖、要记住）。
 *
 * 为什么不并进 `logic/pinnedViewPrefs.ts`：那套是 `pinnedViewPrefs` 这张**按 pin 存的
 * map**（key = pinId），而列宽是顶层独立键 `Settings.pinnedListNameWidth` ——
 * 用户是对表格的视觉习惯，跟进了哪个文件夹无关。混进 map 会得到
 * 「每个文件夹列宽都不一样」的怪现象，也正是主进程无法用同一个 close 口清洗的原因。
 *
 * 三条纪律照抄 `logic/pinnedViewPrefs.ts`（同一套问题同一套解法）：
 * 1. **唯一写入口** = `useVault.getState().saveSettings`（主进程 `normalizeSettings`
 *    会再 clamp 一遍），不另走 IPC、不直接写文件；
 * 2. **乐观更新**：松手立刻改 store 里的 `settings.pinnedListNameWidth`，界面不等 IPC 往返；
 * 3. **防抖落盘**：拖动结束后可能连点几下（拖 → 双击复位 → 再拖），300ms 内只写最后一次，
 *    拖动**过程中**一次都不写（每次 pointermove 写盘会把磁盘刷爆）。
 */
import { useVault } from '../store'
import {
  clampPinnedListNameWidth,
  DEFAULT_PINNED_LIST_NAME_WIDTH
} from '../../shared/listNameWidth'

/** 落盘防抖（ms）：与视图偏好的写入桥同口径，避免两套节奏 */
export const LIST_NAME_WIDTH_WRITE_DEBOUNCE_MS = 300

/** 待落盘的列宽（null = 没有待写值） */
let pendingWidth: number | null = null
let flushTimer: ReturnType<typeof setTimeout> | null = null
let broadcastGuardInstalled = false

/** 把待写值落盘（也用于组件卸载 flush，保证「拖完立刻 Esc 回首页」不丢） */
export function flushPinnedListNameWidth(): void {
  if (flushTimer !== null) {
    clearTimeout(flushTimer)
    flushTimer = null
  }
  if (pendingWidth === null) return
  const next = pendingWidth
  pendingWidth = null
  const state = useVault.getState()
  // 失败静默：与其它设置写入同口径（列宽不是关键数据，不弹错）
  void state.saveSettings({ pinnedListNameWidth: next }).catch(() => undefined)
}

/**
 * 广播守卫：防抖窗口里若有**别的设置**落盘（`settings:changed` 广播把整份 settings
 * 换掉，其中列宽还是旧值），把待写的乐观值贴回去 —— 否则用户会看到
 * 「刚拖宽的列又跳回窄的」。只在有待写值时装，且只在真的不同才 setState（防自激）。
 */
function ensureBroadcastGuard(): void {
  if (broadcastGuardInstalled) return
  broadcastGuardInstalled = true
  useVault.subscribe((state, prev) => {
    if (pendingWidth === null) return
    if (state.settings === null || state.settings === prev.settings) return
    if (state.settings.pinnedListNameWidth === pendingWidth) return
    useVault.setState({
      settings: { ...state.settings, pinnedListNameWidth: pendingWidth }
    })
  })
}

/**
 * 记住一个列表列宽（拖动结束 / 双击复位时调用，参数已由调用方 clamp 过，
 * 这里再 clamp 一次兜住「将来有人直接传原始值」）。
 */
export function patchPinnedListNameWidth(width: number): void {
  const next = clampPinnedListNameWidth(width)
  ensureBroadcastGuard()
  pendingWidth = next
  useVault.setState((state) => {
    if (state.settings === null) return {}
    return { settings: { ...state.settings, pinnedListNameWidth: next } }
  })
  if (flushTimer !== null) clearTimeout(flushTimer)
  flushTimer = setTimeout(flushPinnedListNameWidth, LIST_NAME_WIDTH_WRITE_DEBOUNCE_MS)
}

/** 暴露默认值给组件做初值（避免组件再从 shared 里引一遍常量） */
export { DEFAULT_PINNED_LIST_NAME_WIDTH }
