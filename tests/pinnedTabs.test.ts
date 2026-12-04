/**
 * TODO-15 T01 · 标签页纯逻辑单测（docs/67 **v1.1** §3.3 / §3.4 / §4.3）。
 *
 * vitest 是 `environment:'node'`（没有 jsdom）→ 这里只测**纯函数**：
 * ① 焦点转移 **7 行真值表**（含"首页视图下关标签"，验收 17-20 的纯函数版）；
 * ② 上限 10 / no-pin；③ `cycleTab` 双向回绕 + 首页视图起手；
 * ④ 标题与整链文案；⑤ 历史前缀链；
 * ⑥ **回首页保留标签**（activeId → null，tabs 一个不动，标签栏仍常驻）；
 * ⑦ `patchTab` 对未知 id 幂等（关标签 → 卸载提交打到已删 id）；
 * ⑧ 拖拽期间切视图的丢弃判定（**只留 view 锚点版**）；
 * ⑨ 源码守卫：纯逻辑不许 import react / store / electron，且旧口径字符串已清干净。
 */
import fs from 'node:fs'
import { beforeEach, describe, expect, it } from 'vitest'
import {
  EMPTY_TABS,
  MAX_PINNED_TABS,
  activateTab,
  activeTabOf,
  closeTab,
  cycleTab,
  enterHomeView,
  historyForSegments,
  isOnlyTabOf,
  livePinNameOf,
  newPinnedTabId,
  newTabPinIdOf,
  nextActiveIdAfterClose,
  openTab,
  patchTab,
  resetPinnedTabIdForTests,
  segmentsOf,
  shouldDiscardDropForViewChange,
  tabTitleOf,
  tabTitlePathOf,
  toTabItems,
  viewAnchorOf,
  type PinnedTab,
  type PinnedTabsState,
  type PinRef
} from '../src/renderer/logic/pinnedTabs'
import type { PinnedBrowserSnapshot } from '../src/renderer/logic/pinnedTabs'
import { isTypingTarget } from '../src/renderer/logic/keyGuard'

// ── 测试夹具 ────────────────────────────────────────────────────────────────
const PINS: PinRef[] = [
  { id: 'p1', name: '3.千山茶屋' },
  { id: 'p2', name: '1.工作资料' }
]

function tab(id: string, over: Partial<PinnedTab> = {}): PinnedTab {
  return {
    id,
    pinId: 'p1',
    pinName: '3.千山茶屋',
    history: historyForSegments([]),
    selected: [],
    scrollTop: 0,
    ...over
  }
}

function state(ids: readonly string[], activeId: string | null): PinnedTabsState {
  return { tabs: ids.map((id) => tab(id)), activeId }
}

beforeEach(() => resetPinnedTabIdForTests())

// ── ① 焦点转移真值表（docs/67 §3.4 七行逐字）──────────────────────────────

describe('nextActiveIdAfterClose：七行真值表', () => {
  const rows: Array<{
    label: string
    tabs: string[]
    activeId: string | null
    closingId: string
    want: string | null
  }> = [
    { label: '关激活，有右邻 → 右邻', tabs: ['A', 'B', 'C', 'D'], activeId: 'B', closingId: 'B', want: 'C' },
    { label: '关激活，是最后一个 → 左邻', tabs: ['A', 'B', 'C'], activeId: 'C', closingId: 'C', want: 'B' },
    { label: '关非激活 → 原 activeId 不变', tabs: ['A', 'B', 'C', 'D'], activeId: 'B', closingId: 'D', want: 'B' },
    { label: '关唯一 → null', tabs: ['A'], activeId: 'A', closingId: 'A', want: null },
    { label: '关左侧的非激活 → 原 activeId', tabs: ['A', 'B'], activeId: 'B', closingId: 'A', want: 'B' },
    { label: '首页视图下关标签 → 仍是首页视图', tabs: ['A', 'B', 'C'], activeId: null, closingId: 'B', want: null },
    { label: '非法 closingId → 原 activeId（幂等）', tabs: ['A', 'B'], activeId: 'B', closingId: 'Z', want: 'B' }
  ]

  for (const row of rows) {
    it(row.label, () => {
      expect(
        nextActiveIdAfterClose(row.tabs.map((id) => tab(id)), row.activeId, row.closingId)
      ).toBe(row.want)
    })
  }

  it('closeTab 永不返回 null；关最后一个 → 空 tabs + null', () => {
    const s = state(['A', 'B', 'C'], 'B')
    expect(closeTab(s, 'B')).toEqual({
      tabs: [tab('A'), tab('C')],
      activeId: 'C'
    })
    expect(closeTab(state(['A'], 'A'), 'A')).toEqual({ tabs: [], activeId: null })
    // 首页视图下关标签：tabs 少一项，activeId 仍是 null（视图没变）
    expect(closeTab(state(['A', 'B'], null), 'A')).toEqual({ tabs: [tab('B')], activeId: null })
    // 重复关同一个 id → 原引用，不刷新 UI
    const only = state(['A', 'B'], 'A')
    expect(closeTab(only, 'Z')).toBe(only)
  })
})

// ── ② 上限 + no-pin ───────────────────────────────────────────────────────

describe('openTab：上限 10 / pin 校验', () => {
  it('MAX_PINNED_TABS === 10，第 11 个返回 max', () => {
    expect(MAX_PINNED_TABS).toBe(10)
    let s: PinnedTabsState = EMPTY_TABS
    for (let i = 0; i < 10; i += 1) {
      const res = openTab(s, { pinId: 'p1', segments: [], pins: PINS })
      expect(res.ok).toBe(true)
      if (!res.ok) return
      s = res.state
      expect(s.tabs).toHaveLength(i + 1)
    }
    const overflow = openTab(s, { pinId: 'p1', segments: [], pins: PINS })
    expect(overflow).toEqual({ ok: false, reason: 'max' })
    expect(s.tabs).toHaveLength(10)
  })

  it('pin 不存在 → no-pin（且优先于 max 判定）', () => {
    expect(openTab(EMPTY_TABS, { pinId: 'gone', segments: [], pins: PINS })).toEqual({
      ok: false,
      reason: 'no-pin'
    })
    const ten = state(Array.from({ length: 10 }, (_, i) => `T${i}`), 'T0')
    expect(openTab(ten, { pinId: 'gone', segments: [], pins: PINS })).toEqual({
      ok: false,
      reason: 'no-pin'
    })
  })

  it('新标签追加在末尾并激活；pinName 取 pins 现值', () => {
    const res = openTab(state(['A'], 'A'), { pinId: 'p2', segments: ['a'], pins: PINS })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.state.tabs.map((t) => t.id)).toEqual(['A', res.tabId])
    expect(res.state.activeId).toBe(res.tabId)
    expect(res.state.tabs[1]?.pinName).toBe('1.工作资料')
  })

  it('首页视图下新建：老标签**不丢**，追加在末尾并激活', () => {
    const home = enterHomeView(state(['A', 'B'], 'B'))
    expect(home.activeId).toBeNull()
    expect(home.tabs).toHaveLength(2)

    const res = openTab(home, { pinId: 'p1', segments: [], pins: PINS })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.state.tabs.map((t) => t.id)).toEqual(['A', 'B', res.tabId])
    expect(res.state.activeId).toBe(res.tabId)
  })

  it('idCounter 生成会话内唯一 id（复位后可重复）', () => {
    expect(newPinnedTabId()).toBe('tab-1')
    expect(newPinnedTabId()).toBe('tab-2')
    resetPinnedTabIdForTests()
    expect(newPinnedTabId()).toBe('tab-1')
  })
})

// ── ③ cycleTab ────────────────────────────────────────────────────────────

describe('cycleTab：Ctrl+Tab / Ctrl+Shift+Tab 循环', () => {
  it('末尾 → 开头，开头 → 末尾', () => {
    const s = state(['A', 'B', 'C'], 'C')
    expect(cycleTab(s, 1).activeId).toBe('A')
    expect(cycleTab(s, -1).activeId).toBe('B')
    expect(cycleTab(state(['A', 'B', 'C'], 'A'), -1).activeId).toBe('C')
  })

  it('首页视图 → 第 1 个标签（两个方向都一样）', () => {
    const home = enterHomeView(state(['A', 'B', 'C'], 'B'))
    expect(cycleTab(home, 1).activeId).toBe('A')
    expect(cycleTab(home, -1).activeId).toBe('A')
  })

  it('没有标签 / 单个标签时原样返回', () => {
    expect(cycleTab(EMPTY_TABS, 1)).toBe(EMPTY_TABS)
    const only = state(['A'], 'A')
    expect(cycleTab(only, 1)).toBe(only)
    expect(cycleTab(only, -1)).toBe(only)
  })
})

// ── ④ 标题 / 整链文案 ─────────────────────────────────────────────────────

describe('标题口径（docs/67 §6.1）', () => {
  it('标签文字 = 末段；根层 = pin 名（不拼两段）', () => {
    expect(tabTitleOf('3.千山茶屋', [])).toBe('3.千山茶屋')
    expect(tabTitleOf('3.千山茶屋', ['a', 'b'])).toBe('b')
  })

  it('悬停 title = pin › a › b（相对段，不含盘符）', () => {
    expect(tabTitlePathOf('3.千山茶屋', ['1.工作资料', '1.4 现场过程照片'])).toBe(
      '3.千山茶屋 › 1.工作资料 › 1.4 现场过程照片'
    )
    expect(tabTitlePathOf('3.千山茶屋', [])).toBe('3.千山茶屋')
  })

  it('toTabItems：pin 改名即生效；pin 被移除回落缓存名', () => {
    const s = {
      tabs: [tab('A', { pinId: 'p1', history: historyForSegments(['a', 'b']) })],
      activeId: 'A' as const
    }
    expect(toTabItems(s, PINS)).toEqual([
      { id: 'A', title: 'b', pathText: '3.千山茶屋 › a › b' }
    ])
    expect(toTabItems(s, [{ id: 'p1', name: '新名字' }])[0]?.pathText).toBe('新名字 › a › b')
    expect(toTabItems(s, [])[0]?.pathText).toBe('3.千山茶屋 › a › b')
    expect(livePinNameOf(s.tabs[0]!, [])).toBe('3.千山茶屋')
  })

  it('首页视图下 toTabItems 仍返回全部标签（标签栏常驻）', () => {
    const home = enterHomeView(state(['A', 'B'], 'B'))
    expect(toTabItems(home, PINS).map((t) => t.id)).toEqual(['A', 'B'])
    expect(activeTabOf(home)).toBeNull()
  })
})

// ── ⑤ 历史前缀链 / 小工具 ─────────────────────────────────────────────────

describe('historyForSegments：按前缀补齐整条链', () => {
  it('[[], [a], [a,b]]，游标在末', () => {
    expect(historyForSegments(['a', 'b'])).toEqual({
      stack: [[], ['a'], ['a', 'b']],
      index: 2
    })
  })

  it('根层 = [[]]，游标 0', () => {
    expect(historyForSegments([])).toEqual({ stack: [[]], index: 0 })
  })

  it('segmentsOf 取游标快照；越界回落根层', () => {
    const t = tab('A', { history: historyForSegments(['a', 'b']) })
    expect(segmentsOf(t)).toEqual(['a', 'b'])
    expect(segmentsOf(tab('B', { history: { stack: [['a']], index: 9 } }))).toEqual([])
  })

  it('newTabPinIdOf / isOnlyTabOf / activateTab', () => {
    expect(newTabPinIdOf(EMPTY_TABS)).toBeNull()
    expect(isOnlyTabOf(EMPTY_TABS)).toBe(false)
    expect(isOnlyTabOf(state(['A'], 'A'))).toBe(true)
    expect(newTabPinIdOf(state(['A', 'B'], 'A'))).toBe('p1')
    expect(newTabPinIdOf({ tabs: [tab('A', { pinId: 'p2' })], activeId: 'A' })).toBe('p2')
    const s = state(['A', 'B'], 'A')
    expect(activateTab(s, 'B').activeId).toBe('B')
    expect(activateTab(s, 'Z')).toBe(s)
  })
})

// ── ⑥ 回首页：纯视图切换，保留标签 ────────────────────────────────────────

describe('enterHomeView：回首页不清标签', () => {
  it('activeId → null，tabs 引用与内容原样（标签栏常驻）', () => {
    const s = state(['A', 'B', 'C'], 'B')
    const home = enterHomeView(s)
    expect(home.activeId).toBeNull()
    expect(home.tabs).toBe(s.tabs) // 引用都不变：一个标签都没动
    expect(toTabItems(home, PINS)).toHaveLength(3)
    // 点回标签仍能恢复激活
    expect(activateTab(home, 'C').activeId).toBe('C')
  })

  it('重复回首页幂等（已经是首页视图 → 原引用）', () => {
    const s = state(['A'], 'A')
    const home = enterHomeView(s)
    expect(enterHomeView(home)).toBe(home)
  })

  it('与"关掉最后一个标签"殊途同归但 tabs 数不同', () => {
    const home = enterHomeView(state(['A'], 'A'))
    const closed = closeTab(state(['A'], 'A'), 'A')
    expect(home.activeId).toBeNull()
    expect(closed.activeId).toBeNull()
    expect(home.tabs).toHaveLength(1) // 标签栏还在
    expect(closed.tabs).toHaveLength(0) // 标签栏不渲染
  })
})

// ── ⑥b v1.1 四条不变式 ───────────────────────────────────────────────────

describe('v1.1 四条不变式（收口新增）', () => {
  it('activeId === null ⟺ 首页视图，与 tabs.length 无关', () => {
    expect(EMPTY_TABS.activeId).toBeNull()
    expect(viewAnchorOf(EMPTY_TABS)).toEqual({ kind: 'home' })
    // 有 3 个标签仍可以是首页视图；标签栏常驻
    const home = enterHomeView(state(['A', 'B', 'C'], 'B'))
    expect(home.activeId).toBeNull()
    expect(home.tabs).toHaveLength(3)
    expect(viewAnchorOf(home)).toEqual({ kind: 'home' })
    expect(toTabItems(home, PINS)).toHaveLength(3)
  })

  it('activeId 非空 ⇒ 一定在 tabs 内（open / activate / cycle / close 后都成立）', () => {
    const opened = openTab(EMPTY_TABS, { pinId: 'p1', segments: [], pins: PINS })
    expect(opened.ok).toBe(true)
    if (!opened.ok) return
    let s = opened.state
    expect(s.tabs.some((t) => t.id === s.activeId)).toBe(true)

    const second = openTab(s, { pinId: 'p1', segments: [], pins: PINS })
    expect(second.ok).toBe(true)
    if (!second.ok) return
    s = second.state
    for (const next of [
      s,
      activateTab(s, s.tabs[0]!.id),
      cycleTab(s, 1),
      cycleTab(s, -1),
      closeTab(s, s.tabs[0]!.id)
    ]) {
      if (next.activeId !== null) {
        expect(next.tabs.some((t) => t.id === next.activeId)).toBe(true)
      }
    }
  })

  it('tabs.length === 0 ⇒ activeId === null', () => {
    expect(EMPTY_TABS.activeId).toBeNull()
    expect(closeTab(state(['A'], 'A'), 'A')).toEqual({ tabs: [], activeId: null })
    // 首页视图下把最后一个标签也关掉，仍是同一条
    expect(closeTab(state(['A'], null), 'A')).toEqual({ tabs: [], activeId: null })
  })

  it('除 closeTab 外的动作都不改变 tabs.length', () => {
    const s = state(['A', 'B', 'C'], 'B')
    const n = s.tabs.length
    expect(enterHomeView(s).tabs).toHaveLength(n)
    expect(cycleTab(s, 1).tabs).toHaveLength(n)
    expect(cycleTab(enterHomeView(s), 1).tabs).toHaveLength(n)
    expect(activateTab(s, 'C').tabs).toHaveLength(n)
    expect(patchTab(s, 'A', { scrollTop: 99 }).tabs).toHaveLength(n)
    // openTab 也会改变 length，但它是"新增标签"的显式入口，与关闭成对
    const opened = openTab(s, { pinId: 'p1', segments: [], pins: PINS })
    expect(opened.ok && opened.state.tabs.length).toBe(n + 1)
  })
})

// ── ⑦ patchTab 未知 id 幂等 ───────────────────────────────────────────────

describe('patchTab：关闭后卸载提交打到已删 id 不炸', () => {
  it('未知 id 原样返回（同一引用）', () => {
    const s = state(['A', 'B'], 'A')
    expect(patchTab(s, 'Z', { scrollTop: 999 })).toBe(s)
  })

  it('真实竞态：关标签 → 子组件卸载 → 提交快照到已删 id', () => {
    const before = state(['A', 'B'], 'A')
    const afterClose = closeTab(before, 'B') // tabs = [A], B 已不存在
    // 卸载提交不关心"为什么卸载"，照旧调 patchTab；必须幂等、不复活 B
    const afterPatch = patchTab(afterClose, 'B', {
      selected: ['ghost'],
      scrollTop: 123,
      history: historyForSegments(['gone'])
    })
    expect(afterPatch).toBe(afterClose)
    expect(afterPatch.tabs.map((t) => t.id)).toEqual(['A'])
    expect(afterPatch.tabs.find((t) => t.id === 'B')).toBeUndefined()
  })

  it('合法 id 只更新允许的三个键', () => {
    const s = state(['A', 'B'], 'A')
    const next = patchTab(s, 'B', { selected: ['x'], scrollTop: 123 })
    expect(next.tabs[1]?.selected).toEqual(['x'])
    expect(next.tabs[1]?.scrollTop).toBe(123)
    expect(next.tabs[1]?.history).toEqual(s.tabs[1]?.history)
  })

  it('T03：PinnedTab 结构兼容 PinnedBrowserSnapshot（App 直接把标签当快照投影）', () => {
    // 编译期已验证结构兼容；这里钉住语义：标签的 history/selected/scrollTop
    // 三键就是快照的全部内容，不缺键（缺了挂载初始化会拿到 undefined）。
    const s = state(['A'], 'A')
    const tab = s.tabs[0]!
    const snapshot: PinnedBrowserSnapshot = tab
    expect(snapshot.history).toBe(tab.history)
    expect(snapshot.selected).toBe(tab.selected)
    expect(snapshot.scrollTop).toBe(tab.scrollTop)
  })
})

// ── ⑧ 拖拽切视图丢弃（只留 view 版）───────────────────────────────────────

describe('shouldDiscardDropForViewChange', () => {
  it('快照 null → 不猜；kind 不同 / tabId 不同 → 丢', () => {
    const home = { kind: 'home' as const }
    const a = { kind: 'tab' as const, tabId: 'A' }
    const b = { kind: 'tab' as const, tabId: 'B' }
    expect(shouldDiscardDropForViewChange(null, home)).toBe(false)
    expect(shouldDiscardDropForViewChange(home, a)).toBe(true)
    expect(shouldDiscardDropForViewChange(a, home)).toBe(true)
    expect(shouldDiscardDropForViewChange(a, b)).toBe(true)
    expect(shouldDiscardDropForViewChange(a, a)).toBe(false)
    expect(shouldDiscardDropForViewChange(home, home)).toBe(false)
  })

  it('viewAnchorOf：首页视图 → home；浏览视图 → 激活 tabId', () => {
    expect(viewAnchorOf(EMPTY_TABS)).toEqual({ kind: 'home' })
    expect(viewAnchorOf(enterHomeView(state(['A', 'B'], 'B')))).toEqual({ kind: 'home' })
    expect(viewAnchorOf(state(['A', 'B'], 'B'))).toEqual({ kind: 'tab', tabId: 'B' })
  })
})

// ── ⑨ 输入态判据 + 源码守卫 ────────────────────────────────────────────────

describe('isTypingTarget：全局键让路', () => {
  const el = (tag: string, contentEditable = false): EventTarget =>
    ({ tagName: tag, isContentEditable: contentEditable }) as unknown as EventTarget

  it('INPUT / TEXTAREA / SELECT / contentEditable → true', () => {
    expect(isTypingTarget(el('INPUT'))).toBe(true)
    expect(isTypingTarget(el('TEXTAREA'))).toBe(true)
    expect(isTypingTarget(el('SELECT'))).toBe(true)
    expect(isTypingTarget(el('DIV', true))).toBe(true)
  })

  it('普通元素 / null / 非 DOM 对象 → false（node 环境不炸）', () => {
    expect(isTypingTarget(el('DIV'))).toBe(false)
    expect(isTypingTarget(null)).toBe(false)
    expect(isTypingTarget({} as EventTarget)).toBe(false)
  })
})

describe('源码守卫：纯逻辑 / v1.1 口径', () => {
  const read = (rel: string): string => fs.readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8')

  it('pinnedTabs.ts 只准 type-only import pinnedBrowser', () => {
    const src = read('src/renderer/logic/pinnedTabs.ts')
    expect(src).not.toMatch(/from ['"](react|react-dom|\.\.\/store|\.\.\/\.\.\/store|electron)['"]/)
    expect(src).toContain("import type { PinnedHistory } from './pinnedBrowser'")
  })

  it('keyGuard.ts 零依赖', () => {
    const src = read('src/renderer/logic/keyGuard.ts')
    expect(src).not.toMatch(/^import /m)
    expect(src).toContain('isContentEditable === true')
  })

  it('v1.0 旧口径字符串已从两个文件里清干净', () => {
    // 这些 token 用拼接构造：断言本身若把旧字面量写进测试文件，就会把自己扫红。
    const oldTokens: ReadonlyArray<readonly [string, string]> = [
      ['可空 state 签名', 'state' + ' | null'],
      ['旧措辞 1', 'null ' + '表示'],
      ['旧措辞 2', 'null ' + '= 首页'],
      ['旧判定函数', 'shouldDiscardDropFor' + 'TabSwitch']
    ]
    for (const [label, token] of oldTokens) {
      for (const [name, text] of [
        ['pinnedTabs.ts', read('src/renderer/logic/pinnedTabs.ts')],
        ['pinnedTabs.test.ts', read('tests/pinnedTabs.test.ts')]
      ] as const) {
        expect(text, `${name} 不应再有${label}`).not.toContain(token)
      }
    }
  })

  it('v1.1 关键 API 都在（少一个 T02 就会自己造一套）', () => {
    const src = read('src/renderer/logic/pinnedTabs.ts')
    for (const api of [
      'export const EMPTY_TABS',
      'readonly activeId: string | null',
      'export function activeTabOf',
      'export function newTabPinIdOf',
      'export function isOnlyTabOf',
      'export function enterHomeView',
      'export function shouldDiscardDropForViewChange'
    ]) {
      expect(src, `缺少 ${api}`).toContain(api)
    }
  })
})
