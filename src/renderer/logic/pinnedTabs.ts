/**
 * 快捷文件夹标签页的**纯逻辑与类型**（TODO-15 T01 · docs/67 **v1.1** §3.3）。
 *
 * ## 纪律（源码守卫钉着）
 * 本文件**不许 import `react` / `../store` / `electron`** —— 它是状态层纯函数，
 * 要在 `environment:'node'` 的 vitest 里直接跑，也要能在 T02/T03 的 App 状态机、
 * T04 的右键菜单、T05 的拖放闸门里复用同一份口径。
 *
 * 唯一允许的类型依赖是 `PinnedHistory`（`logic/pinnedBrowser.ts` 的既有结构，type-only
 * import 会被编译擦掉，不引入运行时依赖）—— 历史栈的 `stack`/`index` 口径必须与浏览器
 * 里那一份逐字相同，自己重建一个类型只会漂移。
 *
 * ## 状态模型（v1.1 · 用户 2026-12-03 拍板「回首页保留标签」）
 * - `PinnedTabsState` **永不为对象以外的形态**：它永远是一个对象，不做可空联合；
 * - `activeId` 可空：**`null` = 首页视图**，与 `tabs` 解耦 —— 回首页**只切视图、不删标签**；
 * - `tabs` 顺序 = 创建顺序；标签栏在 `tabs.length > 0` 时常驻（首页视图下也看得见）；
 * - 关掉最后一个标签才得到 `{ tabs: [], activeId: null }`（标签栏不渲染）；
 * - 每个标签自带 `history` / `selected` / `scrollTop` 快照：切走时由子组件回写，
 *   切回时作为 `initialSnapshot` 一次性投影（docs/67 §1.2「受控的准确含义」）。
 *
 * ## 四条不变式（v1.1 收口新增，任何新函数都必须满足）
 * 1. **`activeId === null ⟺ 首页视图`**（与 `tabs.length` 无关：首页视图下依然有标签）；
 * 2. **`activeId !== null ⇒ activeId ∈ tabs`**（关标签后必须换激活者，不能悬空）；
 * 3. **`tabs.length === 0 ⇒ activeId === null`**（唯一表示就是 `EMPTY_TABS`）；
 * 4. **除 `closeTab` 外，任何动作都不得改变 `tabs.length`** —— `enterHomeView` /
 *    `activateTab` / `cycleTab` / `patchTab` 都只动 `activeId` 或标签内容，绝不增删标签。
 *
 * ⚠️ 卸载提交**与卸载原因无关**（回首页的卸载不是关标签）：`patchTab` 对已删 id 必须
 * 幂等返回 —— 关标签 → 子组件卸载 → 快照提交打到已删 id 是**正常竞态**，不是错误。
 *
 * ## 两条守护条款（写在这里，免得 T03/T04 忘记）
 * - **禁止用 keep-alive / `display:none` 换状态保真**：`PinnedThumb` 是渲染即请求
 *   （无 IntersectionObserver、无虚拟滚动），10 个常驻标签 = 最多 10×2000 次 IPC。
 *   唯一策略是"单实例 + `key={tabId}` 重挂载 + 快照恢复"（docs/67 §0.2 #2）。
 * - **T03 的 `prevRelPathRef` 首帧豁免**：`PinnedFolderBrowser.tsx:545-547` 那个"换层清选中"
 *   effect 必须在首帧跳过，否则切回标签时快照刚恢复就被当场抹掉。
 * - **首页视图下 `Ctrl+W` 什么都不做**：没有激活标签可关；也绝不能落到 Electron 默认菜单的
 *   Close Window（T01 已拆菜单，T04 接快捷键时按这条边界写，不在本文件处理按键）。
 */
import type { PinnedHistory } from './pinnedBrowser'

/** pin 的最小展示身份（与 `HomePinnedFolder` 结构化兼容，不依赖 settings 模块） */
export interface PinRef {
  readonly id: string
  readonly name: string
}

/** 一个标签：pin 身份 + 私有路径/选中/滚动快照 */
export interface PinnedTab {
  readonly id: string
  readonly pinId: string
  /** 打开时的 pin 名缓存；pin 被移除时回落用（`livePinNameOf`） */
  readonly pinName: string
  readonly history: PinnedHistory
  readonly selected: readonly string[]
  readonly scrollTop: number
}

/**
 * App 持有的标签状态：**永不为 null**（首页只是 `activeId === null` 的视图态）。
 *
 * v1.0 曾把"首页"表达成整个状态的可空值，那会让回首页把标签一起丢掉 —— 用户已否决。
 */
export interface PinnedTabsState {
  readonly tabs: readonly PinnedTab[]
  readonly activeId: string | null
}

/** 初始状态：没有标签、首页视图 */
export const EMPTY_TABS: PinnedTabsState = { tabs: [], activeId: null }

/**
 * 标签持久快照（docs/67 §3.2）：父（App）持有，子（`PinnedFolderBrowser`）只在
 * **挂载时读一次**并按频率分两路回写 —— `history` 每次导航上行（低频），
 * `selected` / `scrollTop` 只在卸载时一次提交（高频，ref 快照）。
 *
 * `PinnedTab` 与它结构兼容（多出 id/pinId/pinName），App 直接把标签对象传下去即可。
 */
export interface PinnedBrowserSnapshot {
  readonly history: PinnedHistory
  readonly selected: readonly string[]
  readonly scrollTop: number
}

/** 标签栏展示模型（组件只吃这三个字符串，不碰 PinnedTab 内部结构） */
export interface PinnedTabItem {
  readonly id: string
  /** 末段目录名；根层 = pin 名 */
  readonly title: string
  /** `pin 名 › a › b`，只用相对段，不含盘符/绝对路径 */
  readonly pathText: string
}

/** 硬上限（PRD 验收 22）：第 11 个新建返回 `max` */
export const MAX_PINNED_TABS = 10

/** 标题层级分隔符（`›` 两侧各一个空格，docs/67 §6.1） */
export const TITLE_SEPARATOR = ' › '

let idCounter = 0

/**
 * 会话内唯一 id。用模块计数器而不是 `crypto.randomUUID()`：不依赖浏览器全局，
 * jsdom / node 测试都能确定性地断言；会话重启后从 1 开始是可以接受的（标签不持久化）。
 */
export function newPinnedTabId(): string {
  idCounter += 1
  return `tab-${idCounter}`
}

/** 仅供单测复位计数器（生产代码不许调；否则可能与存活标签 id 撞车） */
export function resetPinnedTabIdForTests(): void {
  idCounter = 0
}

/**
 * segments → 历史栈：按前缀补齐整条链，游标停在末段（docs/67 §0.2 #8）。
 *
 * 深目录右键「在新标签页打开」后，新标签的 `← 上一级` 必须立刻可用 —— 预填
 * `[[], [a], [a, b]]` 而不是只塞 `[a, b]`，否则那颗按钮第一次点没反应。
 */
export function historyForSegments(segments: readonly string[]): PinnedHistory {
  const stack: Array<readonly string[]> = []
  for (let i = 0; i <= segments.length; i += 1) stack.push(segments.slice(0, i))
  return { stack, index: stack.length - 1 }
}

/** 当前激活的标签；首页视图（`activeId === null`）返回 null */
export function activeTabOf(state: PinnedTabsState): PinnedTab | null {
  if (state.activeId === null) return null
  return state.tabs.find((t) => t.id === state.activeId) ?? null
}

/** 当前层（`segments` 语义）：游标越界时回落根层，绝不返回 undefined */
export function segmentsOf(tab: PinnedTab): readonly string[] {
  return tab.history.stack[tab.history.index] ?? []
}

/** 标签文字 = 末级目录名；根层 = pin 名（不做"pin 名 + 末级"两段） */
export function tabTitleOf(pinName: string, segments: readonly string[]): string {
  return segments.length > 0 ? segments[segments.length - 1] ?? pinName : pinName
}

/** 悬停 title = `pin 名 › a › b`，只用相对段（绝不出现盘符/绝对路径） */
export function tabTitlePathOf(pinName: string, segments: readonly string[]): string {
  return [pinName, ...segments].join(TITLE_SEPARATOR)
}

/** pin 现值优先（改名即生效）；pin 被移除时回落标签缓存值 */
export function livePinNameOf(tab: PinnedTab, pins: readonly PinRef[]): string {
  return pins.find((p) => p.id === tab.pinId)?.name ?? tab.pinName
}

/** 标签栏展示模型（纯计算，不改 state） */
export function toTabItems(state: PinnedTabsState, pins: readonly PinRef[]): PinnedTabItem[] {
  return state.tabs.map((tab) => {
    const name = livePinNameOf(tab, pins)
    const segments = segmentsOf(tab)
    return {
      id: tab.id,
      title: tabTitleOf(name, segments),
      pathText: tabTitlePathOf(name, segments)
    }
  })
}

/**
 * 首页视图下「+」/ `Ctrl+T` 默认用哪个 pin：取 `tabs` 末个标签的 pinId；
 * 没有任何标签时返回 `null`（入口置灰，因为无从判断 target pin）。
 */
export function newTabPinIdOf(state: PinnedTabsState): string | null {
  return state.tabs[state.tabs.length - 1]?.pinId ?? null
}

/** 错误卡按钮文案用：`tabs.length === 1` */
export function isOnlyTabOf(state: PinnedTabsState): boolean {
  return state.tabs.length === 1
}

export type OpenTabResult =
  | { readonly ok: true; readonly state: PinnedTabsState; readonly tabId: string }
  | { readonly ok: false; readonly reason: 'max' | 'no-pin' }

/**
 * 新建标签并激活：无论当前在首页视图还是浏览视图，都 **append 到末尾并激活**。
 * 不复用已有同 pin 标签（同一路径多开已拍板）。`pins` 只用于校验 + 取显示名，
 * settings 不进纯逻辑。
 *
 * `no-pin` 先于 `max` 判定：pin 都没了的时候报"最多 10 个"是误导。
 */
export function openTab(
  state: PinnedTabsState,
  input: { pinId: string; segments: readonly string[]; pins: readonly PinRef[] }
): OpenTabResult {
  const pin = input.pins.find((p) => p.id === input.pinId)
  if (pin === undefined) return { ok: false, reason: 'no-pin' }
  if (state.tabs.length >= MAX_PINNED_TABS) return { ok: false, reason: 'max' }

  const tabId = newPinnedTabId()
  const tab: PinnedTab = {
    id: tabId,
    pinId: input.pinId,
    pinName: pin.name,
    history: historyForSegments(input.segments),
    selected: [],
    scrollTop: 0
  }
  return {
    ok: true,
    tabId,
    state: { tabs: [...state.tabs, tab], activeId: tabId }
  }
}

/**
 * 关掉某个标签后该激活谁（docs/67 §3.4 七行真值表）。
 *
 * - 关的是**非激活**标签（含首页视图下 `activeId === null`）→ 显式返回原 `activeId`，
 *   **视图不变**（验收 19 + 首页视图下关标签那一行）；
 * - 关的是激活标签 → **右邻优先**，没有右邻才取左邻（验收 17/18）；
 * - 关掉最后一个 → `null`；
 * - `closingId` 非法（已被别人关掉）→ 原 `activeId`，不崩。
 */
export function nextActiveIdAfterClose(
  tabs: readonly PinnedTab[],
  activeId: string | null,
  closingId: string
): string | null {
  const closingIndex = tabs.findIndex((t) => t.id === closingId)
  if (closingIndex < 0 || closingId !== activeId) return activeId
  const next = tabs[closingIndex + 1] ?? tabs[closingIndex - 1]
  return next?.id ?? null
}

/**
 * **唯一**的关闭实现（docs/67 §6.2：× / 中键 / Ctrl+W / Esc / 错误卡都走它）。
 * 永远返回新的 `PinnedTabsState`；关掉最后一个得到 `{ tabs: [], activeId: null }`。
 * 非法 `closingId` → 原 state 引用不变（幂等，调用方不该因为重复关而刷新 UI）。
 */
export function closeTab(state: PinnedTabsState, closingId: string): PinnedTabsState {
  if (!state.tabs.some((t) => t.id === closingId)) return state
  return {
    tabs: state.tabs.filter((t) => t.id !== closingId),
    activeId: nextActiveIdAfterClose(state.tabs, state.activeId, closingId)
  }
}

/** 激活指定标签；id 不在场（已关掉）→ 原 state（防竞态） */
export function activateTab(state: PinnedTabsState, id: string): PinnedTabsState {
  if (!state.tabs.some((t) => t.id === id)) return state
  return state.activeId === id ? state : { ...state, activeId: id }
}

/**
 * `Ctrl+Tab` / `Ctrl+Shift+Tab`：按 tabs 序循环回绕（末尾 → 开头，开头 → 末尾）。
 * 首页视图（`activeId === null`）→ 激活**第 1 个**标签；没有标签则原样返回。
 */
export function cycleTab(state: PinnedTabsState, delta: 1 | -1): PinnedTabsState {
  if (state.tabs.length === 0) return state
  if (state.activeId === null) return activateTab(state, state.tabs[0]!.id)
  const index = state.tabs.findIndex((t) => t.id === state.activeId)
  const base = index < 0 ? 0 : index
  const next = (base + delta + state.tabs.length) % state.tabs.length
  return activateTab(state, state.tabs[next]!.id)
}

/**
 * 「回首页」= **纯视图切换**：只把 `activeId` 置 null，**tabs 一个不动**（用户拍板）。
 *
 * 标签栏仍由 `tabs.length > 0` 常驻，所以那几个标签还看得见、点得回去。
 * 这个文件里没有任何"清空 tabs 来表示首页"的写法 —— 那正是 v1.0 被否决的口径。
 */
export function enterHomeView(state: PinnedTabsState): PinnedTabsState {
  return state.activeId === null ? state : { ...state, activeId: null }
}

/**
 * 子组件上报的快照 patch（**只允许** history / selected / scrollTop 三个键）。
 *
 * **对未知 id 原样返回**：关闭标签后子组件卸载、卸载时再提交快照，必然打到已删 id ——
 * 这是正常竞态而非错误（docs/67 v1.1 §3.3）。调用方不需要先判断标签是否还在。
 */
export function patchTab(
  state: PinnedTabsState,
  id: string,
  patch: Partial<Pick<PinnedTab, 'history' | 'selected' | 'scrollTop'>>
): PinnedTabsState {
  const at = state.tabs.findIndex((t) => t.id === id)
  if (at < 0) return state
  const tabs = state.tabs.slice()
  tabs[at] = { ...tabs[at]!, ...patch }
  return { ...state, tabs }
}

/**
 * §4.3 丢弃判定：拖拽锚点身份变了就丢（含首页 ↔ 标签之间切换）。
 *
 * `snapshot === null` = 拖拽开始时没认出视图 → 不猜、不丢弃。
 */
export type DropViewAnchor =
  | { readonly kind: 'home' }
  | { readonly kind: 'tab'; readonly tabId: string }

/** 当前视图：首页视图 → home，否则 → 激活标签 */
export function viewAnchorOf(state: PinnedTabsState): DropViewAnchor {
  return state.activeId === null ? { kind: 'home' } : { kind: 'tab', tabId: state.activeId }
}

/** 锚点不存在时不猜；kind 不同 / tabId 不同 → 视图变了，丢弃这次 drop */
export function shouldDiscardDropForViewChange(
  snapshot: DropViewAnchor | null,
  current: DropViewAnchor
): boolean {
  if (snapshot === null) return false
  if (snapshot.kind !== current.kind) return true
  return snapshot.kind === 'tab' && current.kind === 'tab' && snapshot.tabId !== current.tabId
}
