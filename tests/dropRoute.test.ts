/**
 * 拖放路由决策器（T01）—— **PRD §2.2 主矩阵的表驱动回归锁**。
 *
 * 设计意图（docs/65 §1.1）：这张表就是 PRD §2.2 的 TS 副本。13 行 × 7 列逐格断言，
 * 矩阵少一格、行为代号被合并、Shift 语义漂了，都会红。**改矩阵必须先改这张表**，
 * 改不动就会漏 —— 这是刻意的摩擦。
 *
 * 另外三条独立用例（不能只靠矩阵）：
 * - `claimed`（第 0 层局部认领）优先级；
 * - Shift 只对钉选三落点生效（其余落点按不按处理）；
 * - 可见文案的**禁语**（"已识别为材质" / "原包进回收站"）。
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import {
  behaviorOf,
  decideDrop,
  DROP_CLAIM_ATTR,
  DROP_DIRREL_ATTR,
  DROP_ENTRY_ATTR,
  DROP_PIN_ATTR,
  DROP_TEXT,
  DROP_ZONE_ATTR,
  fillDropText,
  payloadKindOf,
  readDroppedItems,
  describeDropTarget,
  PAYLOAD_ARCHIVE_EXTS,
  type DropBehavior,
  type DroppedItemFeature,
  type DropPayloadKind,
  type DropZone
} from '../src/renderer/logic/dropRoute'
import {
  extractableArchives,
  isOverPinnedDropLimit,
  isValidPinnedDropBatchId,
  newPinnedDropBatchId,
  PINNED_DROP_MAX_ENTRIES,
  suggestPinnedDropName,
  summarizePinnedDrop
} from '../src/renderer/logic/pinnedDrop'
import { EXT_KIND, kindsUnderKindFolder, targetKindOf } from '../src/shared/classify'
import type { AssetFile } from '../src/shared/types'
import {
  isSameExplorerName,
  splitExplorerName,
  uniqueExplorerName
} from '../src/shared/explorerName'
import type { FsPlacedItem } from '../src/shared/ipc'

const read = (rel: string): string =>
  fs.readFileSync(path.join(process.cwd(), rel), 'utf8').replace(/\r\n/g, '\n')

/* ── 拖入物样本（PRD §2.2 的 7 列 + 第 8 档 H-other）───────────────────── */

const file = (ext: string): DroppedItemFeature => ({ path: `E:\\tmp\\a.${ext}`, ext, isDir: false })
const folder = (): DroppedItemFeature => ({ path: 'E:\\tmp\\素材夹', ext: '', isDir: true })

const SAMPLE: Readonly<Record<'A' | 'B' | 'C' | 'D' | 'E' | 'F' | 'G' | 'H', DroppedItemFeature[]>> = {
  A: [file('skp')],
  B: [file('jpg')],
  C: [file('hdr')],
  D: [file('dwg')],
  E: [file('zip')],
  F: [file('skp'), file('jpg'), folder()],
  G: [folder()],
  H: [file('vismat')]
}

const COL_EXPECT: Readonly<Record<keyof typeof SAMPLE, DropPayloadKind>> = {
  A: 'A-model',
  B: 'B-image',
  C: 'C-hdr',
  D: 'D-cad',
  E: 'E-archive',
  F: 'F-mixed',
  G: 'G-folder',
  H: 'H-other'
}

/* ── 矩阵：13 行（PRD §2.2 原表逐行）────────────────────────────────────── */

const PIN_CARD: DropZone = { kind: 'pin-card', pinId: 'pin-1', pinName: '3.千山茶屋' }
const PIN_BROWSER: DropZone = {
  kind: 'pin-browser',
  pinId: 'pin-1',
  dirRel: '1.工作资料/1.4 现场过程照片',
  dirName: '1.4 现场过程照片'
}
const PIN_ENTRY: DropZone = {
  kind: 'pin-entry',
  pinId: 'pin-1',
  dirRel: '1.工作资料',
  entryName: '1.4 现场过程照片'
}

interface MatrixRow {
  id: string
  zone: DropZone
  /** 不按 Shift 时的行为代号 */
  base: DropBehavior
  shift: boolean
}

const ROWS: readonly MatrixRow[] = [
  { id: 'R1 首页空白', zone: { kind: 'home-blank' }, base: 'library-kind', shift: false },
  { id: 'R2 大类卡', zone: { kind: 'kind-card', board: 'model' }, base: 'library-kind', shift: false },
  { id: 'R3 钉选卡', zone: PIN_CARD, base: 'pin', shift: false },
  { id: 'R4 浏览器当前目录', zone: PIN_BROWSER, base: 'pin', shift: false },
  { id: 'R5 子文件夹条目', zone: PIN_ENTRY, base: 'pin', shift: false },
  { id: 'R3s 钉选卡+Shift', zone: PIN_CARD, base: 'pin-move', shift: true },
  { id: 'R4s 当前目录+Shift', zone: PIN_BROWSER, base: 'pin-move', shift: true },
  { id: 'R5s 子文件夹+Shift', zone: PIN_ENTRY, base: 'pin-move', shift: true },
  { id: 'R6 库内分类视图', zone: { kind: 'library-grid', filter: 'all' }, base: 'library-kind', shift: false },
  { id: 'R7 左侧栏分类项', zone: { kind: 'sidebar' }, base: 'library-kind', shift: false },
  { id: 'R8 顶栏/标题栏', zone: { kind: 'chrome' }, base: 'library-kind', shift: false },
  { id: 'R9 回收站', zone: { kind: 'recycle' }, base: 'reject', shift: false },
  { id: 'R10 库目录本体', zone: { kind: 'library-dir' }, base: 'reject', shift: false }
]

const COLS = ['A', 'B', 'C', 'D', 'E', 'F', 'G'] as const

/** 把 PRD 表摊平成 13 × 7 = 91 个用例；E 列在钉选落点上多一个 `+` */
const MATRIX_CASES = ROWS.flatMap((row) =>
  COLS.map((col) => {
    const pin = row.base === 'pin' || row.base === 'pin-move'
    const expected: DropBehavior =
      col === 'E' && pin ? (row.base === 'pin' ? 'pin-plus' : 'pin-plus-move') : row.base
    return {
      label: `${row.id} × ${col}`,
      zone: row.zone,
      payload: SAMPLE[col],
      shift: row.shift,
      expected,
      payloadKind: COL_EXPECT[col]
    }
  })
)

describe('主矩阵：13 行 × 7 列逐格（PRD §2.2 的唯一实现）', () => {
  it.each(MATRIX_CASES)('$label → $expected', ({ zone, payload, shift, expected, payloadKind }) => {
    const decision = decideDrop({ target: zone, payload, modifiers: { shift } })
    expect(behaviorOf(decision)).toBe(expected)
    // 行为代号与 payload 归类必须同时对：只对一边说明矩阵有一半没接上
    expect(decision.payloadKind).toBe(payloadKind)
  })

  it('矩阵覆盖 91 格（13 行 × 7 列），少一格会让本条先红', () => {
    expect(MATRIX_CASES.length).toBe(13 * 7)
  })

  it('PRD §2.1 的 7 个代号全部可达（含"落点(移)"与"落点"可区分）', () => {
    const seen = new Set<DropBehavior>()
    for (const c of MATRIX_CASES) {
      seen.add(behaviorOf(decideDrop({ target: c.zone, payload: c.payload, modifiers: { shift: c.shift } })))
    }
    // `claimed` 不来自矩阵（它来自"已认领 / 空拖入"），单独断言见下一组
    expect([...seen].sort()).toEqual(
      ['library-kind', 'pin', 'pin-move', 'pin-plus', 'pin-plus-move', 'reject'].sort()
    )
  })
})

describe('fail-closed 与已认领（第 0 层）', () => {
  it('空拖入 → ignore / claimed（不猜落点，什么也不做）', () => {
    const d = decideDrop({ target: PIN_CARD, payload: [], modifiers: { shift: false } })
    expect(d.action).toBe('ignore')
    expect(behaviorOf(d)).toBe('claimed')
  })

  it('落点声明残缺（pin-card 缺 pinId）→ 拒，而不是退回"导入"', () => {
    const d = decideDrop({
      target: { kind: 'pin-card', pinId: '', pinName: '坏卡片' },
      payload: SAMPLE.A,
      modifiers: { shift: false }
    })
    expect(d.action).toBe('reject')
    expect(d.pinTarget).toBeUndefined()
    expect(d.rejectReason).toBe(DROP_TEXT['reject.unknownTarget'])
  })

  it('pin-entry 缺条目名 → 拒（不许猜成"当前目录"，那是 R4 的语义）', () => {
    const d = decideDrop({
      target: { kind: 'pin-entry', pinId: 'p', dirRel: 'a', entryName: '' },
      payload: SAMPLE.B,
      modifiers: { shift: false }
    })
    expect(d.action).toBe('reject')
  })

  it('invalid 档 → 拒', () => {
    const d = decideDrop({ target: { kind: 'invalid' }, payload: SAMPLE.G, modifiers: { shift: false } })
    expect(behaviorOf(d)).toBe('reject')
  })

  it('回收站：拒但不弹文案（只显示禁止光标）', () => {
    const d = decideDrop({ target: { kind: 'recycle' }, payload: SAMPLE.E, modifiers: { shift: false } })
    expect(d.action).toBe('reject')
    expect(d.rejectReason).toBeNull()
    expect(DROP_TEXT['reject.recycle']).toBe('')
  })

  it('库目录本体：拒 + 可行动文案', () => {
    const d = decideDrop({ target: { kind: 'library-dir' }, payload: SAMPLE.A, modifiers: { shift: false } })
    expect(d.rejectReason).toBe(DROP_TEXT['reject.libraryDir'])
    expect(d.rejectReason).toContain('素材库自己的目录')
  })
})

describe('Shift 只对钉选三落点生效（PRD §2.1 ⚠️）', () => {
  const others: DropZone[] = [
    { kind: 'home-blank' },
    { kind: 'kind-card', board: 'texture' },
    { kind: 'library-grid', filter: 'materialGroup' },
    { kind: 'sidebar' },
    { kind: 'chrome' },
    { kind: 'recycle' },
    { kind: 'library-dir' }
  ]

  for (const zone of others) {
    it(`${zone.kind} 上按 Shift 与不按完全一致（导入必复制，拒还是拒）`, () => {
      for (const col of COLS) {
        const plain = decideDrop({ target: zone, payload: SAMPLE[col], modifiers: { shift: false } })
        const shifted = decideDrop({ target: zone, payload: SAMPLE[col], modifiers: { shift: true } })
        expect(shifted.action).toBe(plain.action)
        expect(shifted.behavior).toBe(plain.behavior)
      }
    })
  }

  it('钉选落点上 Shift → pin-move（且 pinTarget 必填）', () => {
    for (const zone of [PIN_CARD, PIN_BROWSER, PIN_ENTRY]) {
      const d = decideDrop({ target: zone, payload: SAMPLE.A, modifiers: { shift: true } })
      expect(d.action).toBe('pin-move')
      expect(d.pinTarget).toBeDefined()
    }
  })

  it('设置开关 pinDropMoveSwitch=false → Shift 不再移动（预留位的语义）', () => {
    const d = decideDrop({
      target: PIN_CARD,
      payload: SAMPLE.A,
      modifiers: { shift: true },
      settings: { pinDropMoveSwitch: false }
    })
    expect(d.action).toBe('pin-copy')
    expect(behaviorOf(d)).toBe('pin')
  })

  it('遮罩第二行「按住 Shift 移动」只在未按 Shift 时给（按了就已经在移动）', () => {
    const plain = decideDrop({ target: PIN_CARD, payload: SAMPLE.A, modifiers: { shift: false } })
    const shifted = decideDrop({ target: PIN_CARD, payload: SAMPLE.A, modifiers: { shift: true } })
    expect(plain.hintKeys).toContain('overlay.shiftHint')
    expect(shifted.hintKeys).not.toContain('overlay.shiftHint')
  })
})

describe('落点目标解析（R3 根 / R4 当前层 / R5 被悬停的子夹）', () => {
  it('R3 → dirRel 为空串（钉选根）', () => {
    const d = decideDrop({ target: PIN_CARD, payload: SAMPLE.A, modifiers: { shift: false } })
    expect(d.pinTarget).toEqual({ pinId: 'pin-1', dirRel: '', dirName: '3.千山茶屋' })
  })

  it('R4 → dirRel 就是当前层', () => {
    const d = decideDrop({ target: PIN_BROWSER, payload: SAMPLE.A, modifiers: { shift: false } })
    expect(d.pinTarget).toEqual({
      pinId: 'pin-1',
      dirRel: '1.工作资料/1.4 现场过程照片',
      dirName: '1.4 现场过程照片'
    })
  })

  it('R5 → dirRel 追加被悬停的条目名（进那个子夹，不是当前目录）', () => {
    const d = decideDrop({ target: PIN_ENTRY, payload: SAMPLE.A, modifiers: { shift: false } })
    expect(d.pinTarget).toEqual({
      pinId: 'pin-1',
      dirRel: '1.工作资料/1.4 现场过程照片',
      dirName: '1.4 现场过程照片'
    })
  })
})

describe('压缩包（E 列）与「要解压吗」', () => {
  it('钉选落点 + 压缩包 → offerExtract（复制与移动都一样，Shift 不改变压缩包语义）', () => {
    for (const shift of [false, true]) {
      const d = decideDrop({ target: PIN_BROWSER, payload: SAMPLE.E, modifiers: { shift } })
      expect(d.offerExtract).toBe(true)
    }
  })

  it('导入分派（无落点）不解压提示 —— 那是导入链路的既定行为', () => {
    const d = decideDrop({ target: { kind: 'home-blank' }, payload: SAMPLE.E, modifiers: { shift: false } })
    expect(d.offerExtract).toBe(false)
  })

  it('多选混类型里带压缩包不算 E 列（按 F 列逐个处理，不给解压按钮）', () => {
    const d = decideDrop({ target: PIN_CARD, payload: SAMPLE.F, modifiers: { shift: false } })
    expect(d.payloadKind).toBe('F-mixed')
    expect(d.offerExtract).toBe(false)
  })
})

describe('措辞改口（R2-B / R6-B：图片不再被说成"材质"）', () => {
  it('图片落大类卡 / 库内视图 → 附带「图片 / 贴图」说明', () => {
    for (const zone of [
      { kind: 'kind-card', board: 'texture' },
      { kind: 'library-grid', filter: 'all' }
    ] as DropZone[]) {
      const d = decideDrop({ target: zone, payload: SAMPLE.B, modifiers: { shift: false } })
      expect(d.hintKeys).toContain('word.image')
    }
  })

  it('R2 附带"目录由类型决定"的明示，R7 附带"这是导入"的明示', () => {
    const card = decideDrop({
      target: { kind: 'kind-card', board: 'model' },
      payload: SAMPLE.A,
      modifiers: { shift: false }
    })
    expect(card.hintKeys).toContain('explain.kindCard')
    const sidebar = decideDrop({ target: { kind: 'sidebar' }, payload: SAMPLE.A, modifiers: { shift: false } })
    expect(sidebar.hintKeys).toContain('explain.sidebar')
  })

  it('全部文案里没有禁语（用户投诉原话 / 危险卖点）', () => {
    const all = Object.values(DROP_TEXT).join('\n')
    expect(all).not.toContain('已识别为材质')
    expect(all).not.toContain('原包进回收站')
    expect(all).not.toContain('材质识别')
  })

  it('文案占位符填充：缺值保留占位符（便于发现漏填），有值替换干净', () => {
    expect(fillDropText('overlay.pin', { dirName: '照片' })).toBe('松手放入「照片」')
    expect(fillDropText('result.placed', { dirName: '照片', n: 3 })).toBe('已放入「照片」3 项')
    expect(fillDropText('result.placed')).toContain('{n}')
  })
})

describe('payloadKindOf（A-G + H 第 8 档）', () => {
  it.each(Object.keys(SAMPLE) as Array<keyof typeof SAMPLE>)('%s 归类正确', (key) => {
    expect(payloadKindOf(SAMPLE[key])).toBe(COL_EXPECT[key])
  })

  it('单个目录 → G；两个文件（哪怕同类型）→ F（批量要走汇总文案）', () => {
    expect(payloadKindOf([folder()])).toBe('G-folder')
    expect(payloadKindOf([file('jpg'), file('png')])).toBe('F-mixed')
  })

  it('空数组 → F-mixed（不会进决策：decideDrop 直接 ignore）', () => {
    expect(payloadKindOf([])).toBe('F-mixed')
  })

  it('未知扩展名 / 无扩展名 / 材质预设 → H-other（不许硬塞进 A 列）', () => {
    // `.abc` **不能**用：它是 Alembic（`EXT_KIND.abc = 'model'`），是合法模型格式
    expect(payloadKindOf([file('xyz')])).toBe('H-other')
    expect(payloadKindOf([{ path: 'E:\\tmp\\LICENSE', ext: '', isDir: false }])).toBe('H-other')
    expect(payloadKindOf([file('mat')])).toBe('H-other')
  })

  it('H-other 在每一行上的行为与 A 列一致（第 8 档不改变矩阵语义）', () => {
    for (const row of ROWS) {
      const a = decideDrop({ target: row.zone, payload: SAMPLE.A, modifiers: { shift: row.shift } })
      const h = decideDrop({ target: row.zone, payload: SAMPLE.H, modifiers: { shift: row.shift } })
      expect(h.behavior).toBe(a.behavior)
    }
  })
})

describe('describeDropTarget（DOM 属性契约，fail-closed）', () => {
  type FakeEl = {
    attrs: Record<string, string>
    parent: FakeEl | null
  }
  /** 极简 DOM：只实现 closest(属性选择器)——足够覆盖"向上找最近声明"这一条逻辑 */
  function el(attrs: Record<string, string>, parentEl: Element | null = null): Element {
    const parent = parentEl as unknown as FakeEl | null
    const node = {
      attrs,
      parent,
      getAttribute: (name: string) => attrs[name] ?? null,
      closest: (selector: string) => {
        const names = [...selector.matchAll(/\[([^\]]+)\]/g)].map((m) => m[1]!)
        let cur: FakeEl | null = node
        while (cur !== null) {
          if (names.some((n) => n in cur!.attrs)) return cur
          cur = cur.parent
        }
        return null
      }
    }
    return node as unknown as Element
  }

  it('pin-browser：读 pinId / dirRel / dirName', () => {
    const desc = describeDropTarget(
      el({
        [DROP_ZONE_ATTR]: 'pin-browser',
        [DROP_PIN_ATTR]: 'pin-1',
        [DROP_DIRREL_ATTR]: '1.工作资料',
        'data-drop-dirname': '1.工作资料'
      })
    )
    expect(desc.claimed).toBe(false)
    expect(desc.target).toEqual({
      kind: 'pin-browser',
      pinId: 'pin-1',
      dirRel: '1.工作资料',
      dirName: '1.工作资料'
    })
  })

  it('pin-entry：读条目名', () => {
    const desc = describeDropTarget(
      el({
        [DROP_ZONE_ATTR]: 'pin-entry',
        [DROP_PIN_ATTR]: 'pin-1',
        [DROP_DIRREL_ATTR]: 'a',
        [DROP_ENTRY_ATTR]: 'b'
      })
    )
    expect(desc.target).toEqual({ kind: 'pin-entry', pinId: 'pin-1', dirRel: 'a', entryName: 'b' })
  })

  it('向上找最近的声明（子元素上没有属性）', () => {
    const container = el({ [DROP_ZONE_ATTR]: 'home-blank' })
    const child = el({ class: 'icon' }, container)
    expect(describeDropTarget(child).target).toEqual({ kind: 'home-blank' })
  })

  it('data-drop-claim 命中 → claimed（哪怕 zone 也在祖先上）', () => {
    const claimed = el({ [DROP_CLAIM_ATTR]: 'local', 'data-drop-claim-id': 'cover' })
    const desc = describeDropTarget(el({ class: 'thumb' }, claimed))
    expect(desc.claimed).toBe(true)
    expect(desc.claimId).toBe('cover')
    expect(desc.target).toBeNull()
  })

  it('认领属性值拼错也算认领（宁可不做事，也不要把文件导进库）', () => {
    const desc = describeDropTarget(el({ [DROP_CLAIM_ATTR]: 'LOCAL ' }))
    expect(desc.claimed).toBe(true)
  })

  it('声明了 zone 但属性残缺 → invalid（fail-closed，不退回"导入"）', () => {
    const desc = describeDropTarget(el({ [DROP_ZONE_ATTR]: 'pin-card' }))
    expect(desc.claimed).toBe(false)
    expect(desc.target).toEqual({ kind: 'invalid' })
  })

  it('完全没有声明 → target null（调用方按 chrome / R8 兜底）', () => {
    expect(describeDropTarget(el({ class: 'x' })).target).toBeNull()
    expect(describeDropTarget(null).target).toBeNull()
  })
})

describe('readDroppedItems（DataTransfer 适配）', () => {
  const fakeFile = (name: string): File => ({ name }) as unknown as File

  it('目录靠 webkitGetAsEntry 判定；拿不到路径的条目丢弃', () => {
    const dt = {
      files: [fakeFile('a.skp'), fakeFile('b'), fakeFile('c.JPG')],
      items: [
        { webkitGetAsEntry: () => ({ isDirectory: false }) },
        { webkitGetAsEntry: () => ({ isDirectory: true }) },
        { webkitGetAsEntry: () => ({ isDirectory: false }) }
      ]
    }
    const paths = ['E:\\tmp\\a.skp', '', 'E:\\tmp\\c.JPG']
    const items = readDroppedItems(dt as never, (f) => paths[dt.files.indexOf(f)] ?? '')
    expect(items).toHaveLength(2)
    expect(items[0]).toEqual({ path: 'E:\\tmp\\a.skp', ext: 'skp', isDir: false })
    // 扩展名统一小写（`kindOfExt` 的入参约定）
    expect(items[1]).toEqual({ path: 'E:\\tmp\\c.JPG', ext: 'jpg', isDir: false })
  })
})

/* ── pinnedDrop：结果文案 / 上限 / 重名预告 ─────────────────────────────── */

const placed = (over: Partial<FsPlacedItem> = {}): FsPlacedItem => ({
  sourceName: 'a.jpg',
  name: 'a.jpg',
  renamed: false,
  isDir: false,
  modeFallback: false,
  ...over
})

describe('pinnedDrop · 结果文案', () => {
  it('复制成功：已放入「目录」N 项', () => {
    const s = summarizePinnedDrop({
      dirName: '现场照片',
      mode: 'copy',
      placed: [placed(), placed({ name: 'b.jpg' })],
      failed: [],
      cancelled: false
    })
    expect(s.key).toBe('result.placed')
    expect(s.text).toBe('已放入「现场照片」2 项')
    expect(s.blocking).toBe(false)
  })

  it('移动成功：必须说"源文件已移走"（否则用户以为丢了）', () => {
    const s = summarizePinnedDrop({
      dirName: '现场照片',
      mode: 'move',
      placed: [placed()],
      failed: [],
      cancelled: false
    })
    expect(s.text).toContain('已移入')
    expect(s.text).toContain('源文件已移走')
  })

  it('移动 + 重名：文案同时说清"已移入"与"已重命名"', () => {
    const s = summarizePinnedDrop({
      dirName: 'x',
      mode: 'move',
      placed: [placed({ renamed: true, name: '效果图 (2).jpg' })],
      failed: [],
      cancelled: false
    })
    expect(s.key).toBe('result.movedRenamed')
    expect(s.text).toContain('已移入')
    expect(s.text).toContain('效果图 (2).jpg')
  })

  it('移动回退 → 附加行「已改为复制」；主文案按复制口径', () => {
    const s = summarizePinnedDrop({
      dirName: 'x',
      mode: 'move',
      placed: [placed({ modeFallback: true })],
      failed: [],
      cancelled: false
    })
    expect(s.key).toBe('result.placed')
    expect(s.extra.join('')).toContain('已改为复制')
  })

  it('部分失败 → 附加行；全失败 → 阻断态', () => {
    const partial = summarizePinnedDrop({
      dirName: 'x',
      mode: 'copy',
      placed: [placed()],
      failed: [{ sourceName: 'b.zip', message: '目标文件夹没有写入权限' }],
      cancelled: false
    })
    expect(partial.blocking).toBe(false)
    expect(partial.extra.join('')).toContain('1 项失败')
    expect(partial.failedMessages).toEqual(['b.zip：目标文件夹没有写入权限'])

    const allFailed = summarizePinnedDrop({
      dirName: 'x',
      mode: 'copy',
      placed: [],
      failed: [{ sourceName: 'b.zip', message: '目标文件夹没有写入权限' }],
      cancelled: false
    })
    expect(allFailed.blocking).toBe(true)
  })

  it('同目录自投放（什么都没做）→ 「文件已在该文件夹中」', () => {
    const s = summarizePinnedDrop({
      dirName: 'x',
      mode: 'copy',
      placed: [],
      failed: [],
      cancelled: false
    })
    expect(s.key).toBe('result.sameDir')
    expect(s.text).toBe(DROP_TEXT['result.sameDir'])
  })

  it('取消 → 附加"已取消"且已完成项照旧计数（不回滚）', () => {
    const s = summarizePinnedDrop({
      dirName: 'x',
      mode: 'copy',
      placed: [placed()],
      failed: [],
      cancelled: true
    })
    expect(s.text).toContain('1 项')
    expect(s.extra.join('')).toContain('已取消')
  })

  it('混合批次（同盘移动成功 + 跨盘回退）：主文案说已移入，回退项进附加行', () => {
    const s = summarizePinnedDrop({
      dirName: 'x',
      mode: 'move',
      placed: [placed({ name: 'a.jpg' }), placed({ name: 'b.jpg', modeFallback: true })],
      failed: [],
      cancelled: false
    })
    expect(s.key).toBe('result.moved')
    expect(s.text).toContain('1 项')
    expect(s.extra.join('')).toContain('已改为复制')
  })
})

describe('pinnedDrop · 可解压清单 / 上限 / 批次 id / 重名预告', () => {
  it('只挑落位成功的压缩包文件（目录与失败项不算）', () => {
    const list = extractableArchives([
      placed({ name: '素材.zip' }),
      placed({ name: 'folder.zip', isDir: true }),
      placed({ name: 'a.jpg' }),
      placed({ name: 'b.7z' })
    ])
    expect(list).toEqual(['素材.zip', 'b.7z'])
  })

  it('压缩包清单与浏览器侧同口径（两处清单漂了会在这里红）', () => {
    for (const ext of PAYLOAD_ARCHIVE_EXTS) {
      expect(extractableArchives([placed({ name: `x.${ext}` })])).toEqual([`x.${ext}`])
    }
    expect(extractableArchives([placed({ name: 'x.skp' })])).toEqual([])
    // 数量锚：改动任一侧的清单都会让这条先红（另一侧不会自己变）
    expect(PAYLOAD_ARCHIVE_EXTS).toHaveLength(10)
  })

  it('批量上限 500（超出由调用方提示分批，不发起 IPC）', () => {
    expect(PINNED_DROP_MAX_ENTRIES).toBe(500)
    expect(isOverPinnedDropLimit(500)).toBe(false)
    expect(isOverPinnedDropLimit(501)).toBe(true)
  })

  it('批次 id 必须过 UUID 白名单（主进程同正则，拼错会表现为"进度永远不动"）', () => {
    expect(isValidPinnedDropBatchId('8d1a0f60-3f0f-4a1a-9d4b-2b6f5c1a7e33')).toBe(true)
    expect(isValidPinnedDropBatchId('not-a-uuid')).toBe(false)
    expect(isValidPinnedDropBatchId('')).toBe(false)
    expect(newPinnedDropBatchId(() => '8d1a0f60-3f0f-4a1a-9d4b-2b6f5c1a7e33')).toBe(
      '8d1a0f60-3f0f-4a1a-9d4b-2b6f5c1a7e33'
    )
  })

  it('重名预告：重名追加 ` (2)`，与资源管理器一致', () => {
    expect(suggestPinnedDropName('效果图.jpg', [])).toBe('效果图.jpg')
    expect(suggestPinnedDropName('效果图.jpg', ['效果图.jpg'])).toBe('效果图 (2).jpg')
    expect(suggestPinnedDropName('效果图.jpg', ['效果图.jpg', '效果图 (2).jpg'])).toBe(
      '效果图 (3).jpg'
    )
  })
})

describe('shared/explorerName（Explorer 命名，与库内 `-2` 刻意不同）', () => {
  it('拆名：普通 / 无扩展名 / 点开头', () => {
    expect(splitExplorerName('a.b.jpg')).toEqual({ base: 'a.b', ext: '.jpg' })
    expect(splitExplorerName('LICENSE')).toEqual({ base: 'LICENSE', ext: '' })
    expect(splitExplorerName('.gitignore')).toEqual({ base: '.gitignore', ext: '' })
  })

  it('永不覆盖 + 序号从 2 起 + 大小写不敏感（Windows 语义）', () => {
    expect(uniqueExplorerName('a', '.jpg', [])).toBe('a.jpg')
    expect(uniqueExplorerName('a', '.jpg', ['A.JPG'])).toBe('a (2).jpg')
    expect(uniqueExplorerName('a', '.jpg', ['A.JPG', 'a (2).jpg'])).toBe('a (3).jpg')
    expect(uniqueExplorerName('a', 'jpg', ['a.jpg'])).toBe('a (2).jpg')
    expect(uniqueExplorerName('无扩展名', '', ['无扩展名'])).toBe('无扩展名 (2)')
  })

  it('同名校验大小写不敏感', () => {
    expect(isSameExplorerName('A.JPG', 'a.jpg')).toBe(true)
    expect(isSameExplorerName('a.jpg', 'a.png')).toBe(false)
  })
})

/* ── shared/classify 的两个新纯函数（kindLocked 与重归类的判据）──────────── */

describe('kindsUnderKindFolder（锁的兼容性判据）', () => {
  it('「材质」下 texture 与 material 都合法（共用目录，docs/14 §2.1）', () => {
    const set = kindsUnderKindFolder('材质')
    expect(set.has('texture')).toBe(true)
    expect(set.has('material')).toBe(true)
    expect(set.has('model')).toBe(false)
  })

  it('单义目录只放自己的 kind', () => {
    expect([...kindsUnderKindFolder('模型')]).toEqual(['model'])
    expect([...kindsUnderKindFolder('CAD')]).toEqual(['cad'])
    expect([...kindsUnderKindFolder('HDRI')]).toEqual(['hdri'])
    expect([...kindsUnderKindFolder('D5A')]).toEqual(['d5a'])
    expect([...kindsUnderKindFolder('其他')]).toEqual(['other'])
  })

  it('历史别名仍生效（老库没改名时锁不许失效）', () => {
    expect([...kindsUnderKindFolder('贴图')]).toEqual(['texture'])
    expect([...kindsUnderKindFolder('材质预设')]).toEqual(['material'])
  })

  it('空串 / 未知目录 → 其他（与 kindFromFolderName 兜底一致）', () => {
    expect([...kindsUnderKindFolder('')]).toEqual(['other'])
    expect([...kindsUnderKindFolder('随便一个目录')]).toEqual(['other'])
  })
})

describe('targetKindOf（四个选项 → AssetKind）', () => {
  const f = (ext: string): AssetFile => ({ rel: `a.${ext}`, name: `a.${ext}`, ext, size: 1, kind: 'texture' })

  it('model / cad / hdri 直通', () => {
    expect(targetKindOf('model', [f('skp')])).toBe('model')
    expect(targetKindOf('cad', [f('dwg')])).toBe('cad')
    expect(targetKindOf('hdri', [f('hdr')])).toBe('hdri')
  })

  it('「材质」按主文件扩展名分流：预设 → material，其余 → texture', () => {
    expect(targetKindOf('texture', [f('vismat')])).toBe('material')
    expect(targetKindOf('texture', [f('sbsar')])).toBe('material')
    expect(targetKindOf('texture', [f('jpg'), f('vismat')])).toBe('texture')
    expect(targetKindOf('texture', [f('png')])).toBe('texture')
  })

  it('判不出（无文件）→ texture 兜底', () => {
    expect(targetKindOf('texture', [])).toBe('texture')
  })

  it('EXT_KIND 里 material 类的扩展名都能识别为预设', () => {
    const materialExts = Object.entries(EXT_KIND)
      .filter(([, kind]) => kind === 'material')
      .map(([ext]) => ext)
    expect(materialExts.length).toBeGreaterThan(0)
    for (const ext of materialExts) expect(targetKindOf('texture', [f(ext)])).toBe('material')
  })
})

describe('源码守卫：决策器与辅助都是纯的', () => {
  for (const rel of ['src/renderer/logic/dropRoute.ts', 'src/renderer/logic/pinnedDrop.ts']) {
    it(`${rel} 不 import react / electron / node:fs / store`, () => {
      const src = read(rel)
      expect(src).not.toMatch(/from ['"]react['"]/)
      expect(src).not.toMatch(/from ['"]electron['"]/)
      expect(src).not.toMatch(/from ['"]node:fs['"]/)
      expect(src).not.toMatch(/from ['"]\.\.\/store['"]/)
      // 也不许 require 形式绕过（本仓库是 ESM，但防患于未然）
      expect(src).not.toMatch(/require\(['"]node:fs['"]\)/)
    })
  }

  it('落点属性名的唯一来源是常量（组件不许自己写字符串）', () => {
    const src = read('src/renderer/logic/dropRoute.ts')
    for (const attr of ['data-drop-zone', 'data-drop-claim', 'data-drop-pin', 'data-drop-dirrel']) {
      expect(src).toContain(attr)
    }
  })
})
