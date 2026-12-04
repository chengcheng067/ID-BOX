/**
 * T04 接线守卫：落点分派的**纯逻辑** + 组件/源码一致性。
 *
 * 这里不做 DOM 渲染（jsdom 环境在本仓库没开），而是钉三件最容易悄悄坏掉的事：
 * 1. `decideDrop` 的 5 个 action → 执行计划的映射（映射错了 = 文件放错地方）；
 * 2. 遮罩文案分档（尤其"钉选落点常驻 Shift 提示"这条发现性硬要求）；
 * 3. **源码层**：落点属性必须走 T01 的常量（手写字符串拼错不会报错）、
 *    5 处已占用区既保留局部 stopPropagation 又声明了 claim（双保险）、
 *    App 的 drop 顺序（MIME → preventDefault → A 层 → 分派）不许被调换。
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { decideDrop, DROP_TEXT, type DropZone } from '../src/renderer/logic/dropRoute'
import { overlayTextOfZone, planDropRun, zoneKeyOf } from '../src/renderer/logic/dropDispatch'

const read = (rel: string): string =>
  fs.readFileSync(path.join(process.cwd(), rel), 'utf8').replace(/\r\n/g, '\n')

const item = (name: string, ext: string, isDir = false) => ({
  path: `E:\\tmp\\${name}`,
  ext,
  isDir
})

const PIN_CARD: DropZone = { kind: 'pin-card', pinId: 'pin-1', pinName: '3.千山茶屋' }

function decide(zone: DropZone, payload = [item('a.jpg', 'jpg')], shift = false) {
  return decideDrop({ target: zone, payload, modifiers: { shift } })
}

describe('planDropRun：决策 → 执行计划（唯一映射）', () => {
  it('import → 交给既有导入链路（路径原样）', () => {
    const plan = planDropRun(decide({ kind: 'home-blank' }, [item('a.skp', 'skp')]), [
      item('a.skp', 'skp')
    ])
    expect(plan).toEqual({ kind: 'import', paths: ['E:\\tmp\\a.skp'] })
  })

  it('pin-copy → 独立复制通道（mode=copy，目标取决策里的 pinTarget）', () => {
    const items = [item('a.jpg', 'jpg')]
    const plan = planDropRun(decide(PIN_CARD, items), items)
    expect(plan).toEqual({
      kind: 'pin',
      pinId: 'pin-1',
      dirRel: '',
      dirName: '3.千山茶屋',
      mode: 'copy',
      sources: ['E:\\tmp\\a.jpg']
    })
  })

  it('pin-move（Shift）→ mode=move，其余字段相同', () => {
    const items = [item('a.jpg', 'jpg')]
    const plan = planDropRun(decide(PIN_CARD, items, true), items)
    expect(plan).toMatchObject({ kind: 'pin', mode: 'move' })
  })

  it('reject → 带文案（库目录）或 null（回收站只显示禁止光标）', () => {
    expect(planDropRun(decide({ kind: 'library-dir' }), [])).toEqual({
      kind: 'reject',
      text: DROP_TEXT['reject.libraryDir']
    })
    expect(planDropRun(decide({ kind: 'recycle' }), [])).toEqual({ kind: 'reject', text: null })
  })

  it('ignore（空拖入）→ none', () => {
    expect(planDropRun(decide({ kind: 'home-blank' }, []), [])).toEqual({ kind: 'none' })
  })

  it('pinTarget 缺失时 fail-closed 成 none（宁可不动，也不猜目录）', () => {
    const decision = decide(PIN_CARD)
    const broken = { ...decision, pinTarget: undefined }
    expect(planDropRun(broken, [item('a.jpg', 'jpg')])).toEqual({ kind: 'none' })
  })
})

describe('overlayTextOfZone：三档文案 + Shift 常驻提示', () => {
  it('钉选三落点 → 放入「目录名」+ **常驻** 第二行「按住 Shift 移动」', () => {
    const cases: Array<[DropZone, string]> = [
      [PIN_CARD, '3.千山茶屋'],
      [
        { kind: 'pin-browser', pinId: 'p', dirRel: 'a', dirName: '1.4 现场过程照片' },
        '1.4 现场过程照片'
      ],
      [
        { kind: 'pin-entry', pinId: 'p', dirRel: 'a', entryName: '1.4 现场过程照片' },
        '1.4 现场过程照片'
      ]
    ]
    for (const [zone, dirName] of cases) {
      const text = overlayTextOfZone(zone)
      expect(text.tone).toBe('pin')
      expect(text.title).toBe(`松手放入「${dirName}」`)
      // 发现性硬要求：不按 Shift 也要显示这一行
      expect(text.hint).toBe(DROP_TEXT['overlay.shiftHint'])
    }
  })

  it('R5 的目录名取**被悬停的子夹**，不是当前目录', () => {
    const text = overlayTextOfZone({
      kind: 'pin-entry',
      pinId: 'p',
      dirRel: '当前目录',
      entryName: '目标子夹'
    })
    expect(text.title).toContain('目标子夹')
    expect(text.title).not.toContain('当前目录')
  })

  it('导入落点 → 导入文案；库目录 → 拒 + 可行动解释；回收站 → 拒且不解释', () => {
    expect(overlayTextOfZone(null).tone).toBe('import')
    expect(overlayTextOfZone({ kind: 'home-blank' }).tone).toBe('import')
    const lib = overlayTextOfZone({ kind: 'library-dir' })
    expect(lib.tone).toBe('reject')
    expect(lib.hint).toContain('素材库自己的目录')
    const rec = overlayTextOfZone({ kind: 'recycle' })
    expect(rec.tone).toBe('reject')
    expect(rec.hint).toBeNull()
  })

  it('大类卡 / 侧栏的"这是导入"说明不许丢（R2/R7 的明示）', () => {
    expect(overlayTextOfZone({ kind: 'kind-card', board: 'model' }).hint).toContain('库的目录由类型决定')
    expect(overlayTextOfZone({ kind: 'sidebar' }).hint).toContain('导入')
  })

  it('遮罩文案里没有禁语（旧文案那句危险卖点）', () => {
    const all = [
      overlayTextOfZone(null),
      overlayTextOfZone(PIN_CARD),
      overlayTextOfZone({ kind: 'library-dir' }),
      overlayTextOfZone({ kind: 'kind-card', board: 'model' })
    ]
      .map((t) => `${t.title}${t.hint ?? ''}`)
      .join('\n')
    expect(all).not.toContain('原包进回收站')
    expect(all).not.toContain('已识别为材质')
  })
})

describe('zoneKeyOf：dragover 去重签名', () => {
  it('同一落点稳定、不同落点不同（否则遮罩会一直重渲染或一直不更新）', () => {
    expect(zoneKeyOf(PIN_CARD)).toBe(zoneKeyOf({ ...PIN_CARD }))
    expect(zoneKeyOf(PIN_CARD)).not.toBe(
      zoneKeyOf({ kind: 'pin-card', pinId: 'pin-2', pinName: '另一个' })
    )
    expect(zoneKeyOf({ kind: 'pin-entry', pinId: 'p', dirRel: 'a', entryName: 'b' })).not.toBe(
      zoneKeyOf({ kind: 'pin-browser', pinId: 'p', dirRel: 'a', dirName: 'a' })
    )
    expect(zoneKeyOf(null)).toBe('none')
  })
})

/* ── 源码守卫 ──────────────────────────────────────────────────────────── */

describe('App.tsx：drop 分派顺序不可换（PRD §3.1 / docs/65 §4.1）', () => {
  const app = read('src/renderer/App.tsx')
  // 只取 onDrop 函数体：后面的代码（快捷键等）不属于分派顺序
  const dropStart = app.indexOf('const onDrop = (e: DragEvent)')
  const dropEnd = app.indexOf("window.addEventListener('dragenter', onEnter)")
  const dropBody = app.slice(dropStart, dropEnd)

  it('① MIME 判定 → ② preventDefault → ④ A 层过滤 → ⑤ claimed → ⑥ 决策', () => {
    const idxMime = dropBody.indexOf('isAssignDrag(e)')
    const idxPrevent = dropBody.indexOf('e.preventDefault()')
    const idxLayer = dropBody.indexOf('pathsOutsideLibrary')
    const idxClaim = dropBody.indexOf('desc.claimed')
    const idxDecide = dropBody.indexOf('decideDrop(')
    for (const [name, idx] of [
      ['MIME', idxMime],
      ['preventDefault', idxPrevent],
      ['A 层', idxLayer],
      ['claimed', idxClaim],
      ['decideDrop', idxDecide]
    ] as const) {
      expect(`${name}:${idx > 0}`).toBe(`${name}:true`)
    }
    expect(idxMime).toBeLessThan(idxPrevent)
    expect(idxPrevent).toBeLessThan(idxLayer)
    expect(idxLayer).toBeLessThan(idxClaim)
    expect(idxClaim).toBeLessThan(idxDecide)
  })

  it('Shift 只在 drop 那一刻读（event.shiftKey），不读全局键盘状态', () => {
    expect(dropBody).toContain('shift: e.shiftKey')
    // 不许出现"全窗 keydown 记 shift"这类写法
    expect(app).not.toContain('shiftDown')
    expect(app).not.toContain('shiftPressed')
  })

  it('已认领区 fail-closed：claimed 时直接 return，不落到导入', () => {
    expect(dropBody).toContain('if (desc.claimed) return')
  })

  it('执行只有一个入口（store.runDropPlan），App 里不再直接调 importPaths 处理落点', () => {
    expect(dropBody).toContain('runDropPlan(planDropRun(')
    expect(dropBody).not.toContain('void importPaths(')
  })
})

describe('落点组件都走 T01 常量（不手写 data-drop-* 字符串）', () => {
  const files = {
    'src/renderer/components/home/GlassFolder.tsx': ['DROP_ZONE_ATTR', 'DROP_PIN_ATTR'],
    'src/renderer/components/home/PinnedFolderBrowser.tsx': ['DROP_ZONE_ATTR', 'DROP_DIRREL_ATTR'],
    'src/renderer/components/home/PinnedTrashPanel.tsx': ['DROP_ZONE_ATTR'],
    'src/renderer/components/AssetGrid.tsx': ['DROP_ZONE_ATTR'],
    'src/renderer/components/Sidebar.tsx': ['DROP_ZONE_ATTR']
  }

  for (const [file, constants] of Object.entries(files)) {
    it(`${path.basename(file)}：用常量声明落点，且不出现手写属性名`, () => {
      const src = read(file)
      for (const c of constants) expect(src).toContain(c)
      expect(src).not.toMatch(/data-drop-zone=/)
      expect(src).not.toMatch(/['"`]data-drop-(zone|pin|dirrel|entry)['"`]/)
    })
  }

  it('5 类落点身份齐备：pin-card / pin-browser / pin-entry / recycle / library-grid / sidebar', () => {
    const all = Object.keys(files)
      .map((f) => read(f))
      .join('\n')
    for (const zone of ['pin-card', 'pin-browser', 'pin-entry', 'recycle', 'library-grid', 'sidebar']) {
      expect(all).toContain(`'${zone}'`)
    }
  })
})

describe('已占用区双保险：stopPropagation + data-drop-claim', () => {
  const claimed = [
    ['src/renderer/components/DetailPanel.tsx', 'cover'],
    ['src/renderer/components/CoverPicker.tsx', 'cover-picker'],
    ['src/renderer/components/ProjectTemplatesEditor.tsx', 'template-editor']
  ] as const

  for (const [file, id] of claimed) {
    it(`${path.basename(file)}：claim=${id}，且局部 onDragOver 仍 stopPropagation`, () => {
      const src = read(file)
      expect(src).toContain('DROP_CLAIM_ATTR')
      expect(src).toContain(`"${id}"`)
      expect(src).toContain('stopPropagation()')
    })
  }

  it('应用内归类拖拽仍靠 MIME 分流（不靠 DOM 属性）', () => {
    const app = read('src/renderer/App.tsx')
    expect(app).toContain('hasAssetDragPayload')
    // 卡片拖出到建模软件的 OLE 回放仍靠时间窗
    expect(app).toContain('isInternalDragOut')
  })
})

describe('DropOverlay / PinnedDropBar 接线', () => {
  it('DropOverlay 吃 overlayTextOfZone 的结果，且不再有旧文案', () => {
    const overlay = read('src/renderer/components/DropOverlay.tsx')
    expect(overlay).toContain('DropOverlayText')
    // 注释里解释"为什么删掉这句"是允许的；渲染出来的文案里不许再有它
    expect(overlay).not.toContain('原包进回收站（支持')
    expect(overlay).not.toContain('自动解压 → 分类归档')
  })

  it('PinnedDropBar 覆盖四件事：进度取消 / 失败展开 / 解压与不用 / 5 秒自消', () => {
    const bar = read('src/renderer/components/home/PinnedDropBar.tsx')
    expect(bar).toContain('cancelPinnedDrop')
    expect(bar).toContain('dismissPinnedDrop')
    expect(bar).toContain('extractPinnedOffer')
    expect(bar).toContain('failedMessages')
    expect(bar).toContain('PINNED_DROP_BAR_MS')
    expect(bar).toContain('extractable')
  })

  it('App 挂载了结果条与遮罩（缺一个用户就看不到任何反馈）', () => {
    const app = read('src/renderer/App.tsx')
    expect(app).toContain('<PinnedDropBar />')
    expect(app).toContain('<DropOverlay text=')
  })

  it('store 的进度订阅按 batchId 过滤（并行批次不许串台）', () => {
    const store = read('src/renderer/store.ts')
    expect(store).toContain('cur.batchId !== ev.batchId')
  })
})

describe('T05 · 标签栏 claim：禁落点不新增档位（docs/67 §4.2）', () => {
  it('PinnedTabs 根节点声明 claim=tabs，走既有 claimed 早退（dropRoute 零改动）', () => {
    const tabs = read('src/renderer/components/home/PinnedTabs.tsx')
    expect(tabs).toContain('DROP_CLAIM_ATTR')
    expect(tabs).toContain('DROP_CLAIM_ID_ATTR')
    expect(tabs).toContain("'tabs'")
    expect(tabs).toContain("'pinned-tabs'")
    // 标签栏自己不实现任何落点逻辑 —— 全靠分派器的 claimed 处理
    expect(tabs).not.toContain('DROP_ZONE_ATTR')
    expect(tabs).not.toMatch(/onDrop|onDragOver/)
  })

  it('dropRoute.ts 的已认领处理没被 T05 动过（行为 = 禁止光标 + 无遮罩 + 松手无动作）', () => {
    const route = read('src/renderer/logic/dropRoute.ts')
    // describeDropTarget 的 claim 解析原样：claim 优先 / 任何非 null claim 都算数
    expect(route).toContain('DROP_CLAIM_ATTR')
    expect(route).toContain('DROP_CLAIM_ID_ATTR')
    // 不新增 'tabs' 档位：矩阵/zone 解析里没有 tabs 分支
    expect(route).not.toContain("kind: 'tabs'")
  })

  it('App 的 claimed 早退仍在锚点判定之后的分派链上（fail-closed 不变）', () => {
    const app = read('src/renderer/App.tsx')
    const dropStart = app.indexOf('const onDrop = (e: DragEvent)')
    const dropEnd = app.indexOf("window.addEventListener('dragenter', onEnter)")
    const dropBody = app.slice(dropStart, dropEnd)
    expect(dropBody).toContain('if (desc.claimed) return')
    expect(dropBody).toContain('decideDrop(')
  })
})

describe('T05 · 锚点 vs batchId：丢弃发生在分派之前，不产生任何进度条', () => {
  it('丢弃分支只有 setNotice + return，绝不触碰 runDropPlan / PinnedDropBar 通道', () => {
    const app = read('src/renderer/App.tsx')
    const dropStart = app.indexOf('const onDrop = (e: DragEvent)')
    const dropEnd = app.indexOf("window.addEventListener('dragenter', onEnter)")
    const dropFn = app.slice(dropStart, dropEnd)
    // 丢弃判定到 readDroppedItems 之间：只有 notice + return
    const discardAt = dropFn.indexOf('shouldDiscardDropForViewChange(anchor')
    const readAt = dropFn.indexOf('readDroppedItems(')
    const discardBlock = dropFn.slice(discardAt, readAt)
    expect(discardBlock).toContain('setNotice')
    expect(discardBlock).toContain('return')
    expect(discardBlock).not.toContain('runDropPlan')
    expect(discardBlock).not.toContain('batchId')
    // runDropPlan 只出现在锚点判定**之后**的既有段
    const planAt = dropFn.indexOf('runDropPlan(planDropRun(')
    expect(planAt).toBeGreaterThan(readAt)
  })
})
