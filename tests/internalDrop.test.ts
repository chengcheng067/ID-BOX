/**
 * 应用内拖动的落点仲裁（`decideInternalDrop` + `applyReorder`，docs/69 §1.2）的回归锁。
 *
 * ⚠️ 为什么必须表驱动测满：这两个纯函数是"拖拽到底做了什么"的**唯一**判据。
 * 判错不会报错，只会让用户"拖了半天文件没动 / 拖进了错误的子夹 / 顺序乱了"。
 * 特别是 **U5 吸附**（跨组不许越界）与 **多选整体移动**，是最容易在重构中被改坏的语义。
 */
import { describe, expect, it } from 'vitest'
import {
  applyReorder,
  decideInternalDrop,
  isGroupAnchor,
  type InternalDragSource
} from '../src/renderer/logic/internalDrop'

/** 常用源：单选一个文件 */
const srcOne: InternalDragSource = { names: ['a.txt'], dirRel: '' }
/** 常用源：多选两个（顺序即渲染顺序） */
const srcMulti: InternalDragSource = { names: ['a.txt', 'c.txt'], dirRel: '' }

/* ────────────────────────────────────────────────────────────────────────────
 * 规则 1：不在任何条目上 = 什么都不做
 * ──────────────────────────────────────────────────────────────────────────── */

describe('规则 1 · 空白处', () => {
  it('overEntryName === null → none（不改序、不移动）', () => {
    expect(decideInternalDrop({ overEntryName: null, overEntryIsDir: false, source: srcOne })).toEqual({
      kind: 'none'
    })
  })

  it('源为空选中集 → none（fail-closed，不把"没有源"当成拖到空白）', () => {
    expect(
      decideInternalDrop({ overEntryName: 'b.txt', overEntryIsDir: false, source: { names: [], dirRel: '' } })
    ).toEqual({ kind: 'none' })
  })
})

/* ────────────────────────────────────────────────────────────────────────────
 * 规则 2：拖到自己身上 = 什么都不做
 * ──────────────────────────────────────────────────────────────────────────── */

describe('规则 2 · 拖到自己身上', () => {
  it('单选拖到自己 → none', () => {
    expect(
      decideInternalDrop({ overEntryName: 'a.txt', overEntryIsDir: false, source: srcOne })
    ).toEqual({ kind: 'none' })
  })

  it('多选拖到**选中集里的任一项** → none（哪怕它是目录）', () => {
    // 风险④：同层目录互为兄弟，"拖目录进自己的子目录"不可能发生
    expect(
      decideInternalDrop({
        overEntryName: 'c.txt',
        overEntryIsDir: false,
        source: { names: ['a.txt', 'c.txt'], dirRel: '' }
      })
    ).toEqual({ kind: 'none' })
    expect(
      decideInternalDrop({
        overEntryName: 'sub',
        overEntryIsDir: true,
        source: { names: ['a.txt', 'sub'], dirRel: '' }
      })
    ).toEqual({ kind: 'none' })
  })
})

/* ────────────────────────────────────────────────────────────────────────────
 * 规则 3：拖到目录条目上 = 移进那个子文件夹
 * ──────────────────────────────────────────────────────────────────────────── */

describe('规则 3 · 拖到目录 = into-dir', () => {
  it('文件拖到目录 → into-dir（带目标名）', () => {
    expect(
      decideInternalDrop({ overEntryName: 'textures', overEntryIsDir: true, source: srcOne })
    ).toEqual({ kind: 'into-dir', targetName: 'textures', targetIsDir: true })
  })

  it('目录拖到**另一个**目录 → into-dir（兄弟目录，天然无环）', () => {
    expect(
      decideInternalDrop({
        overEntryName: 'models',
        overEntryIsDir: true,
        source: { names: ['textures'], dirRel: '' }
      })
    ).toEqual({ kind: 'into-dir', targetName: 'models', targetIsDir: true })
  })

  it('**多选**拖到目录 → 也是 into-dir（整个选中集一起移进去）', () => {
    expect(
      decideInternalDrop({ overEntryName: 'textures', overEntryIsDir: true, source: srcMulti })
    ).toEqual({ kind: 'into-dir', targetName: 'textures', targetIsDir: true })
  })

  it('源在子目录里（dirRel 非空）也照常判 into-dir（目标相对**当前层**）', () => {
    expect(
      decideInternalDrop({
        overEntryName: 'textures',
        overEntryIsDir: true,
        source: { names: ['a.txt'], dirRel: 'models' }
      })
    ).toEqual({ kind: 'into-dir', targetName: 'textures', targetIsDir: true })
  })
})

/* ────────────────────────────────────────────────────────────────────────────
 * 规则 4：拖到文件上 = 改顺序（列表按上/下半，图标恒 center）
 * ──────────────────────────────────────────────────────────────────────────── */

describe('规则 4 · 拖到文件 = reorder', () => {
  it('pointerZone 缺省 = top → 插到目标之前', () => {
    expect(
      decideInternalDrop({ overEntryName: 'b.txt', overEntryIsDir: false, source: srcOne })
    ).toEqual({ kind: 'reorder', insertBeforeName: 'b.txt' })
  })

  it("pointerZone === 'top' → 插到目标之前", () => {
    expect(
      decideInternalDrop({
        overEntryName: 'b.txt',
        overEntryIsDir: false,
        source: srcOne,
        pointerZone: 'top'
      })
    ).toEqual({ kind: 'reorder', insertBeforeName: 'b.txt' })
  })

  it("pointerZone === 'center'（图标视图）→ 同 top，插到目标之前", () => {
    expect(
      decideInternalDrop({
        overEntryName: 'b.txt',
        overEntryIsDir: false,
        source: srcOne,
        pointerZone: 'center'
      })
    ).toEqual({ kind: 'reorder', insertBeforeName: 'b.txt' })
  })

  it("pointerZone === 'bottom' → 插到**目标的下一个**条目之前", () => {
    expect(
      decideInternalDrop({
        overEntryName: 'b.txt',
        overEntryIsDir: false,
        source: srcOne,
        pointerZone: 'bottom',
        insertAfterName: 'c.txt'
      })
    ).toEqual({ kind: 'reorder', insertBeforeName: 'c.txt' })
  })

  it("pointerZone === 'bottom' 且在列表末尾（insertAfterName 缺省）→ 追加末尾（null）", () => {
    expect(
      decideInternalDrop({
        overEntryName: 'z.txt',
        overEntryIsDir: false,
        source: srcOne,
        pointerZone: 'bottom'
      })
    ).toEqual({ kind: 'reorder', insertBeforeName: null })
  })
})

/* ────────────────────────────────────────────────────────────────────────────
 * 规则 5（U5 吸附）：跨组时吸附到本组边界，不越界
 * ──────────────────────────────────────────────────────────────────────────── */

describe('规则 5 · U5 吸附（跨组不越界，取舍 D12）', () => {
  // 渲染顺序（目录恒在前）：dir1 dir2 | a.txt b.txt c.txt
  const ctx = {
    isDir: new Map<string, boolean>([
      ['dir1', true],
      ['dir2', true],
      ['a.txt', false],
      ['b.txt', false],
      ['c.txt', false]
    ])
  }

  it('同组（文件 → 文件）→ 不吸附，照旧按目标锚点', () => {
    expect(
      decideInternalDrop({
        overEntryName: 'b.txt',
        overEntryIsDir: false,
        source: { names: ['a.txt'], dirRel: '' },
        ctx
      })
    ).toEqual({ kind: 'reorder', insertBeforeName: 'b.txt' })
  })

  it('同组（目录 → 目录）→ 不吸附', () => {
    expect(
      decideInternalDrop({
        overEntryName: 'dir2',
        overEntryIsDir: true,
        source: { names: ['dir1'], dirRel: '' },
        ctx
      })
    ).toEqual({ kind: 'into-dir', targetName: 'dir2', targetIsDir: true })
  })

  it('文件拖到**目录**上 → 仍是 into-dir（规则 3 优先于吸附）', () => {
    expect(
      decideInternalDrop({
        overEntryName: 'dir1',
        overEntryIsDir: true,
        source: { names: ['a.txt'], dirRel: '' },
        ctx
      })
    ).toEqual({ kind: 'into-dir', targetName: 'dir1', targetIsDir: true })
  })

  it('文件拖到目录组位置（bottom + insertAfter 指向目录组）→ 吸附到**文件组开头**哨兵', () => {
    // 目标虽判为文件，但用户意图是"放到目录那一片" → 用哨兵让 applyReorder 按组吸附
    expect(
      decideInternalDrop({
        overEntryName: 'dir2',
        overEntryIsDir: false,
        source: { names: ['a.txt'], dirRel: '' },
        pointerZone: 'bottom',
        insertAfterName: 'dir1',
        ctx
      })
    ).toEqual({ kind: 'reorder', insertBeforeName: '__group:file' })
  })

  it('目录拖到文件组位置 → 吸附到**目录组末尾**哨兵', () => {
    expect(
      decideInternalDrop({
        overEntryName: 'a.txt',
        overEntryIsDir: false,
        source: { names: ['dir1'], dirRel: '' },
        pointerZone: 'top',
        ctx
      })
    ).toEqual({ kind: 'reorder', insertBeforeName: '__group:dir' })
  })

  it('没给 ctx（老行为）→ 不吸附，照旧按目标锚点', () => {
    expect(
      decideInternalDrop({
        overEntryName: 'a.txt',
        overEntryIsDir: false,
        source: { names: ['dir1'], dirRel: '' },
        pointerZone: 'top'
      })
    ).toEqual({ kind: 'reorder', insertBeforeName: 'a.txt' })
  })

  it('isGroupAnchor 只认两个哨兵值', () => {
    expect(isGroupAnchor('__group:dir')).toBe(true)
    expect(isGroupAnchor('__group:file')).toBe(true)
    expect(isGroupAnchor('a.txt')).toBe(false)
    expect(isGroupAnchor(null)).toBe(false)
  })
})

/* ────────────────────────────────────────────────────────────────────────────
 * applyReorder —— 规则 5 的执行（纯函数，不修改入参）
 * ──────────────────────────────────────────────────────────────────────────── */

describe('applyReorder · 单选 / 多选整体移动', () => {
  const order = ['a.txt', 'b.txt', 'c.txt', 'd.txt']

  it('插到某条之前', () => {
    expect(applyReorder(order, ['d.txt'], 'b.txt')).toEqual(['a.txt', 'd.txt', 'b.txt', 'c.txt'])
  })

  it('insertBeforeName === null → 追加末尾', () => {
    expect(applyReorder(order, ['a.txt'], null)).toEqual(['b.txt', 'c.txt', 'd.txt', 'a.txt'])
  })

  it('锚点就是被移动项自己 → 追加末尾（不抛错）', () => {
    expect(applyReorder(order, ['a.txt'], 'a.txt')).toEqual(['b.txt', 'c.txt', 'd.txt', 'a.txt'])
  })

  it('**多选**：整体摘出、按原相对顺序插到锚点之前', () => {
    // 摘出 b + d，剩下 a, c；插到 c 之前 → a, [b, d], c
    expect(applyReorder(order, ['b.txt', 'd.txt'], 'c.txt')).toEqual([
      'a.txt',
      'b.txt',
      'd.txt',
      'c.txt'
    ])
  })

  it('多选顺序与 currentOrder 相反时也按 currentOrder 排（不跟随入参顺序）', () => {
    expect(applyReorder(order, ['d.txt', 'b.txt'], null)).toEqual(['a.txt', 'c.txt', 'b.txt', 'd.txt'])
  })

  it('movedNames 为空 → 原样副本（无副作用）', () => {
    expect(applyReorder(order, [], 'b.txt')).toEqual(order)
  })

  it('movedNames 全不在 currentOrder 里 → 原样副本', () => {
    expect(applyReorder(order, ['zzz.txt'], 'b.txt')).toEqual(order)
  })

  it('部分在 / 部分不在 → 只移动在的那些', () => {
    expect(applyReorder(order, ['a.txt', 'zzz.txt'], 'c.txt')).toEqual(['b.txt', 'a.txt', 'c.txt', 'd.txt'])
  })

  it('currentOrder 为空 → 空数组（不抛错）', () => {
    expect(applyReorder([], ['a.txt'], null)).toEqual([])
  })

  it('不修改入参（可安全用于乐观更新）', () => {
    const snapshot = [...order]
    applyReorder(order, ['d.txt'], 'b.txt')
    expect(order).toEqual(snapshot)
  })
})

describe('applyReorder · U5 组内吸附', () => {
  const order = ['dir1', 'dir2', 'a.txt', 'b.txt', 'c.txt']
  const ctx = {
    isDir: new Map<string, boolean>([
      ['dir1', true],
      ['dir2', true],
      ['a.txt', false],
      ['b.txt', false],
      ['c.txt', false]
    ])
  }

  it('目录用 dir 哨兵 → 插到目录组末尾（= 第一个文件之前）', () => {
    expect(applyReorder(order, ['dir2'], '__group:dir', ctx)).toEqual([
      'dir1',
      'dir2',
      'a.txt',
      'b.txt',
      'c.txt'
    ])
    expect(applyReorder(order, ['dir1'], '__group:dir', ctx)).toEqual([
      'dir2',
      'dir1',
      'a.txt',
      'b.txt',
      'c.txt'
    ])
  })

  it('文件用 file 哨兵 → 插到文件组开头（= 目录组之后）', () => {
    expect(applyReorder(order, ['c.txt'], '__group:file', ctx)).toEqual([
      'dir1',
      'dir2',
      'c.txt',
      'a.txt',
      'b.txt'
    ])
  })

  it('锚点跨组（目录用 file 哨兵）→ 收回目录组边界', () => {
    // 意图冲突时以**源所属组**为准（fail-safe：目录永远不落到文件后面）
    expect(applyReorder(order, ['dir1'], 'a.txt', ctx)).toEqual([
      'dir2',
      'dir1',
      'a.txt',
      'b.txt',
      'c.txt'
    ])
  })

  it('锚点同组 → 不吸附，照旧', () => {
    expect(applyReorder(order, ['c.txt'], 'a.txt', ctx)).toEqual([
      'dir1',
      'dir2',
      'c.txt',
      'a.txt',
      'b.txt'
    ])
  })

  it('Record 形状的 isDir 表与 Map 等价', () => {
    const recordCtx = {
      isDir: { dir1: true, dir2: true, 'a.txt': false, 'b.txt': false, 'c.txt': false }
    }
    expect(applyReorder(order, ['c.txt'], '__group:file', recordCtx)).toEqual([
      'dir1',
      'dir2',
      'c.txt',
      'a.txt',
      'b.txt'
    ])
  })

  it('没给 ctx 时哨兵当普通名字 → 查不到锚点 → 追加末尾（安全退化）', () => {
    expect(applyReorder(order, ['c.txt'], '__group:file')).toEqual([
      'dir1',
      'dir2',
      'a.txt',
      'b.txt',
      'c.txt'
    ])
  })

  it('多选跨组：整体吸附到源所属组边界，组内相对顺序保持', () => {
    expect(applyReorder(order, ['dir1', 'dir2'], 'a.txt', ctx)).toEqual([
      'dir1',
      'dir2',
      'a.txt',
      'b.txt',
      'c.txt'
    ])
  })
})