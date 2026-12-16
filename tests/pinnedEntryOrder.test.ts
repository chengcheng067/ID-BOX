/**
 * 钉选条目**手动顺序表**（`Settings.pinnedEntryOrder`，docs/69 §2.1 / §2.3 / §2.4）
 * 的回归锁：归一化真值表 + `applyCustomOrder` 的幽灵条目规则 + `applyReorder` 的多选整体移动。
 *
 * ⚠️ 为什么这些必须测：归一化的每一条降级失效都不会报错，只会让用户
 * "手改档之后整个设置页打不开"或"顺序莫名其妙乱了"。而 settings 脏数据拖垮整份
 * settings.json 是本仓库踩过的坑（gridDensity / trashRetention），必须有测试钉住。
 */
import { describe, expect, it } from 'vitest'
import {
  MAX_ORDER_DIRS_PER_PIN,
  MAX_ORDER_ENTRIES_PER_DIR,
  dropEntryOrderOfPin,
  normalizeEntryOrder,
  normalizePinnedEntryOrderMap,
  readEntryOrder,
  removeEntryNames,
  setEntryOrder
} from '../src/shared/pinnedEntryOrder'
import { applyCustomOrder, sortPinnedEntries, PINNED_SORT_KEY_LABEL } from '../src/renderer/logic/pinnedBrowser'
import { DEFAULT_PINNED_VIEW_PREFS } from '../src/shared/pinnedViewPrefs'
import type { FsEntry } from '../src/shared/ipc'

/* ────────────────────────────────────────────────────────────────────────────
 * 1. normalizeEntryOrder —— 叶子清洗
 * ──────────────────────────────────────────────────────────────────────────── */

describe('normalizeEntryOrder —— 顺序数组的叶子清洗', () => {
  it('非数组 → 空数组（= 该目录走默认顺序，与没有本功能时一致）', () => {
    expect(normalizeEntryOrder(null)).toEqual([])
    expect(normalizeEntryOrder(undefined)).toEqual([])
    expect(normalizeEntryOrder('a,b')).toEqual([])
    expect(normalizeEntryOrder({ 0: 'a' })).toEqual([])
  })

  it('非字符串项 / 空白串丢弃，其余原样保留', () => {
    expect(normalizeEntryOrder([null, 3, {}, '  ', 'a.txt', '', 'b.txt'])).toEqual(['a.txt', 'b.txt'])
  })

  it('**不 trim 值**：中间空格合法，只有"trim 后为空"才丢', () => {
    // `validateEntryName` 只拒首尾空格，中间空格是合法文件名
    expect(normalizeEntryOrder(['my texture.png', 'a  b.jpg'])).toEqual(['my texture.png', 'a  b.jpg'])
  })

  it('重复名去重（保先出现的那条）', () => {
    expect(normalizeEntryOrder(['a.txt', 'b.txt', 'a.txt'])).toEqual(['a.txt', 'b.txt'])
  })

  it(`超过 ${MAX_ORDER_ENTRIES_PER_DIR} 条 → 截断（保序）`, () => {
    const big = Array.from({ length: MAX_ORDER_ENTRIES_PER_DIR + 500 }, (_, i) => `f${i}.txt`)
    const out = normalizeEntryOrder(big)
    expect(out).toHaveLength(MAX_ORDER_ENTRIES_PER_DIR)
    expect(out[0]).toBe('f0.txt')
    expect(out[MAX_ORDER_ENTRIES_PER_DIR - 1]).toBe(`f${MAX_ORDER_ENTRIES_PER_DIR - 1}.txt`)
  })
})

/* ────────────────────────────────────────────────────────────────────────────
 * 2. normalizePinnedEntryOrderMap —— 整表清洗（单项降级纪律）
 * ──────────────────────────────────────────────────────────────────────────── */

describe('normalizePinnedEntryOrderMap —— 整表清洗', () => {
  it('非对象 / 数组 → 空表', () => {
    expect(normalizePinnedEntryOrderMap(null)).toEqual({})
    expect(normalizePinnedEntryOrderMap([])).toEqual({})
    expect(normalizePinnedEntryOrderMap('x')).toEqual({})
  })

  it('空 pinId / 值非对象 → 丢那一条，**不拖垮其它条**（单项降级）', () => {
    const out = normalizePinnedEntryOrderMap({
      '': { '': ['a.txt'] },
      '   ': { '': ['b.txt'] },
      'pin-1': ['a.txt'],
      'pin-2': { '': ['c.txt'] },
      'pin-3': 42
    })
    expect(Object.keys(out)).toEqual(['pin-2'])
    expect(out['pin-2']).toEqual({ '': ['c.txt'] })
  })

  it('`dirRel === ""`（钉选根）是**合法键**；纯空白 dirRel 丢弃', () => {
    const out = normalizePinnedEntryOrderMap({ 'pin-1': { '': ['a.txt'], '   ': ['b.txt'], 'sub': ['c.txt'] } })
    expect(out['pin-1']).toEqual({ '': ['a.txt'], sub: ['c.txt'] })
  })

  it('归一化后为空的 pin → 整组丢弃（不留空壳）', () => {
    const out = normalizePinnedEntryOrderMap({ 'pin-1': { '': [null, 3] }, 'pin-2': { '': ['a.txt'] } })
    expect(Object.keys(out)).toEqual(['pin-2'])
  })

  it(`超过 ${MAX_ORDER_DIRS_PER_PIN} 个 pin → 丢弃多余项（保序）`, () => {
    const raw: Record<string, unknown> = {}
    for (let i = 0; i < MAX_ORDER_DIRS_PER_PIN + 20; i += 1) raw[`pin-${i}`] = { '': [`f${i}.txt`] }
    const out = normalizePinnedEntryOrderMap(raw)
    expect(Object.keys(out)).toHaveLength(MAX_ORDER_DIRS_PER_PIN)
    expect(out[`pin-0`]).toEqual({ '': ['f0.txt'] })
  })

  it('手改档写出天脏形状（嵌套数组 / 循环引用外形的对象）也不抛错', () => {
    expect(() =>
      normalizePinnedEntryOrderMap({ 'pin-1': [['a'], { b: 'c' }], 'pin-2': { '': [[]] } })
    ).not.toThrow()
    expect(normalizePinnedEntryOrderMap({ 'pin-1': [['a']] })).toEqual({})
  })
})

/* ────────────────────────────────────────────────────────────────────────────
 * 3. setEntryOrder / dropEntryOrderOfPin / removeEntryNames / readEntryOrder
 *    —— 不可变写入语义（渲染层写入桥的地基）
 * ──────────────────────────────────────────────────────────────────────────── */

describe('顺序表的不可变写入', () => {
  it('setEntryOrder：只替换目标那一格，其它 pin / dirRel 原样保留', () => {
    const base = { 'pin-1': { '': ['a'], sub: ['b'] }, 'pin-2': { '': ['c'] } }
    const next = setEntryOrder(base, 'pin-1', 'sub', ['x', 'y'])
    expect(next).toEqual({ 'pin-1': { '': ['a'], sub: ['x', 'y'] }, 'pin-2': { '': ['c'] } })
    // 入参不被修改
    expect(base['pin-1']!.sub).toEqual(['b'])
  })

  it('setEntryOrder：空数组 → 删掉那一格；该 pin 空了 → 整组删掉', () => {
    expect(setEntryOrder({ 'pin-1': { '': ['a'], sub: ['b'] } }, 'pin-1', '', [])).toEqual({
      'pin-1': { sub: ['b'] }
    })
    expect(setEntryOrder({ 'pin-1': { '': ['a'] } }, 'pin-1', '', [])).toEqual({})
  })

  it('setEntryOrder：空 pinId → 原样返回（不写脏键）', () => {
    const base = { 'pin-1': { '': ['a'] } }
    expect(setEntryOrder(base, '', '', ['x'])).toEqual(base)
  })

  it('dropEntryOrderOfPin：pin 不存在 → 同值返回（避免无意义写盘）', () => {
    const base = { 'pin-1': { '': ['a'] } }
    expect(dropEntryOrderOfPin(base, 'pin-9')).toEqual(base)
    expect(dropEntryOrderOfPin(base, 'pin-1')).toEqual({})
  })

  it('removeEntryNames：只摘掉指定名字；一个都没摘到 → 同值返回', () => {
    const base = { 'pin-1': { '': ['a', 'b', 'c'] } }
    expect(removeEntryNames(base, 'pin-1', '', ['b'])).toEqual({ 'pin-1': { '': ['a', 'c'] } })
    expect(removeEntryNames(base, 'pin-1', '', ['zzz'])).toEqual(base)
    // 摘空 → 整组删
    expect(removeEntryNames({ 'pin-1': { '': ['a'] } }, 'pin-1', '', ['a'])).toEqual({})
  })

  it('readEntryOrder：缺 pin / 缺 dirRel / 脏表 → undefined（调用方 ?? [] 兜住）', () => {
    const map = { 'pin-1': { '': ['a'], sub: ['b'] } }
    expect(readEntryOrder(map, 'pin-1', '')).toEqual(['a'])
    expect(readEntryOrder(map, 'pin-1', 'sub')).toEqual(['b'])
    expect(readEntryOrder(map, 'pin-9', '')).toBeUndefined()
    expect(readEntryOrder(map, 'pin-1', 'nope')).toBeUndefined()
    expect(readEntryOrder(null, 'pin-1', '')).toBeUndefined()
    expect(readEntryOrder('脏' as never, 'pin-1', '')).toBeUndefined()
  })
})

/* ────────────────────────────────────────────────────────────────────────────
 * 4. applyCustomOrder —— 幽灵条目规则（用户拍板 1c / 取舍 D6 + D12）
 * ──────────────────────────────────────────────────────────────────────────── */

const f = (name: string): FsEntry => ({ name, isDir: false })
const d = (name: string): FsEntry => ({ name, isDir: true })

describe('applyCustomOrder —— 幽灵条目规则', () => {
  it('按 customOrder 排（存在的条目）', () => {
    const entries = [f('a.txt'), f('b.txt'), f('c.txt')]
    expect(applyCustomOrder(entries, ['c.txt', 'a.txt', 'b.txt']).map((e) => e.name)).toEqual([
      'c.txt',
      'a.txt',
      'b.txt'
    ])
  })

  it('顺序表里**没有**的条目（新增文件）→ 追加到末尾，且保持原相对顺序', () => {
    const entries = [f('a.txt'), f('new1.txt'), f('b.txt'), f('new2.txt')]
    expect(applyCustomOrder(entries, ['b.txt', 'a.txt']).map((e) => e.name)).toEqual([
      'b.txt',
      'a.txt',
      'new1.txt',
      'new2.txt'
    ])
  })

  it('顺序表里**有**但磁盘上已删的条目 → 自然过滤（不报错）', () => {
    const entries = [f('a.txt'), f('b.txt')]
    expect(applyCustomOrder(entries, ['gone.txt', 'b.txt', 'also-gone.txt', 'a.txt']).map((e) => e.name)).toEqual([
      'b.txt',
      'a.txt'
    ])
  })

  it('**重命名** = 删一个 + 增一个：新名字追加到末尾', () => {
    const entries = [f('old.txt'), f('new.txt')]
    expect(applyCustomOrder(entries, ['old.txt']).map((e) => e.name)).toEqual(['old.txt', 'new.txt'])
  })

  it('**目录恒在文件前**（取舍 D12）：自定义顺序只在组内生效', () => {
    // 用户把目录排到了顺序表的后面，但目录仍然要在文件前面
    const entries = [f('a.txt'), d('dir1'), f('b.txt'), d('dir2')]
    const out = applyCustomOrder(entries, ['dir2', 'b.txt', 'dir1', 'a.txt'])
    expect(out.map((e) => e.name)).toEqual(['dir2', 'dir1', 'b.txt', 'a.txt'])
    expect(out.every((e, i) => i < 2 || !e.isDir)).toBe(true)
  })

  it('目录组 / 文件组**各自**追加新增条目（不是混在一条尾巴上）', () => {
    const entries = [d('dirOld'), d('dirNew'), f('fOld'), f('fNew')]
    // 顺序表只记了旧的两条 → 新的目录追加到目录组末尾，新的文件追加到文件组末尾
    const out = applyCustomOrder(entries, ['fOld', 'dirOld'])
    expect(out.map((e) => e.name)).toEqual(['dirOld', 'dirNew', 'fOld', 'fNew'])
  })

  it('空顺序表 = 全部按 entries 原序（稳定排序），目录仍在前', () => {
    const entries = [f('b.txt'), d('dir'), f('a.txt')]
    expect(applyCustomOrder(entries, []).map((e) => e.name)).toEqual(['dir', 'b.txt', 'a.txt'])
  })

  it('顺序表里的重复名 → 只认第一次出现的位置（不产生歧义）', () => {
    const entries = [f('a.txt'), f('b.txt'), f('c.txt')]
    expect(applyCustomOrder(entries, ['c.txt', 'a.txt', 'c.txt']).map((e) => e.name)).toEqual([
      'c.txt',
      'a.txt',
      'b.txt'
    ])
  })

  it('顺序表含非字符串项 → 跳过，不抛错', () => {
    const entries = [f('a.txt'), f('b.txt')]
    expect(() => applyCustomOrder(entries, [null, 'b.txt', 3, 'a.txt'] as never)).not.toThrow()
    expect(applyCustomOrder(entries, [null, 'b.txt', 3, 'a.txt'] as never).map((e) => e.name)).toEqual([
      'b.txt',
      'a.txt'
    ])
  })

  it('不修改入参数组（可安全放进 useMemo）', () => {
    const entries = [f('b.txt'), f('a.txt')]
    const snapshot = entries.map((e) => e.name)
    applyCustomOrder(entries, ['a.txt', 'b.txt'])
    expect(entries.map((e) => e.name)).toEqual(snapshot)
  })
})

/* ────────────────────────────────────────────────────────────────────────────
 * 5. sortPinnedEntries 的 custom 分支 + 标签
 * ──────────────────────────────────────────────────────────────────────────── */

describe('sortPinnedEntries —— custom 档接线', () => {
  it('sortKey !== custom 时**完全不读** customOrder（老调用零改动）', () => {
    const entries = [f('b.txt'), f('a.txt')]
    const prefs = { ...DEFAULT_PINNED_VIEW_PREFS, sortKey: 'name' as const, sortDir: 'asc' as const }
    expect(sortPinnedEntries(entries, prefs, ['a.txt', 'b.txt']).map((e) => e.name)).toEqual([
      'a.txt',
      'b.txt'
    ])
  })

  it('sortKey === custom 时走 applyCustomOrder；缺 customOrder → 全按原序（目录仍在前）', () => {
    const entries = [f('b.txt'), d('dir'), f('a.txt')]
    const prefs = { ...DEFAULT_PINNED_VIEW_PREFS, sortKey: 'custom' as const }
    // 不传 customOrder → 谁都不在顺序表里 → 稳定保持 entries 原序（目录提到最前）
    expect(sortPinnedEntries(entries, prefs).map((e) => e.name)).toEqual(['dir', 'b.txt', 'a.txt'])
    // 传了 customOrder → 表里的排前面，表外的追加到本组末尾
    expect(sortPinnedEntries(entries, prefs, ['a.txt']).map((e) => e.name)).toEqual([
      'dir',
      'a.txt',
      'b.txt'
    ])
  })

  it('custom 档下 sortDir **无意义**（asc / desc 结果一致）', () => {
    const entries = [f('a.txt'), f('b.txt')]
    const order = ['b.txt', 'a.txt']
    const asc = { ...DEFAULT_PINNED_VIEW_PREFS, sortKey: 'custom' as const, sortDir: 'asc' as const }
    const desc = { ...DEFAULT_PINNED_VIEW_PREFS, sortKey: 'custom' as const, sortDir: 'desc' as const }
    expect(sortPinnedEntries(entries, asc, order).map((e) => e.name)).toEqual(['b.txt', 'a.txt'])
    expect(sortPinnedEntries(entries, desc, order).map((e) => e.name)).toEqual(['b.txt', 'a.txt'])
  })

  it("PINNED_SORT_KEY_LABEL 有 custom 档（菜单文案只改这一处）", () => {
    expect(PINNED_SORT_KEY_LABEL.custom).toBe('自定义')
    expect(PINNED_SORT_KEY_LABEL.name).toBe('名称')
  })
})