/**
 * T05 接线守卫：重新归类的**编排**与**确认层四要素**。
 *
 * 分三层：
 * 1. 纯逻辑（`logic/reclassify.ts`）：分组 / 合并 / 四要素文案 / 禁用判据；
 * 2. store 编排（打桩 IPC + 假 Dexie）：**先搬盘、后写库**的顺序、失败不写库、
 *    `buildReclassifiedAsset` 真的被用上、`droppedLocks` 触发清锁；
 * 3. 源码守卫：菜单两项相邻、弹窗不吃子菜单、store 不用 delete+put。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ModVaultApi } from '../src/preload/index'
import type { Asset, ReclassifyPlan } from '../src/shared/types'
import type { IndexBackup } from '../src/renderer/db'
import {
  RECLASSIFY_CHOICES,
  confirmLinesOf,
  mergePlans,
  reclassifyBlockedReason,
  reclassifyChoiceLabel,
  splitByTargetKind
} from '../src/renderer/logic/reclassify'

/* ── 打桩：window.modvault + 内存版 Dexie（必须在 import store 之前） ────── */

const planReclassify = vi.fn()
const applyReclassify = vi.fn()
const rescanStub = vi.fn()

const modvault = {
  planReclassify,
  applyReclassify,
  rescan: rescanStub,
  setSettings: vi.fn(),
  pruneThumbs: vi.fn(async () => 0),
  reportPluginSnapshot: vi.fn(async () => true),
  // 必须是 resolved promise：rescan 末尾的 ensureMissingThumbs 是 floating promise，
  // 返回 undefined 会在 .catch 上抛 TypeError（vitest 记为 unhandled error）
  ensureThumb: vi.fn(async () => ({ thumbPath: undefined, thumbStatus: 'none' as const })),
  deleteThumb: vi.fn(async () => undefined),
  migrateLayout: vi.fn(async () => ({ ok: true })),
  chooseLibrary: vi.fn()
}
;(globalThis as unknown as { window: { modvault: ModVaultApi } }).window = {
  modvault: modvault as unknown as ModVaultApi
}

const { db } = await import('../src/renderer/db')

const bulkPutCalls: Asset[][] = []
const bulkDeleteCalls: string[][] = []
const fakeAssets = {
  put: vi.fn(async (a: Asset) => a.id),
  bulkPut: vi.fn(async (list: Asset[]) => {
    bulkPutCalls.push(list.map((a) => ({ ...a })))
    return list.length
  }),
  bulkDelete: vi.fn(async (ids: string[]) => {
    bulkDeleteCalls.push([...ids])
    return ids.length
  }),
  toArray: vi.fn(async () => []),
  where: vi.fn()
}
const fakeBackups = {
  put: vi.fn(async (b: IndexBackup) => b.id),
  toArray: vi.fn(async () => []),
  bulkDelete: vi.fn(async (ids: string[]) => ids.length)
}
Object.defineProperty(db, 'assets', { value: fakeAssets, configurable: true })
Object.defineProperty(db, 'backups', { value: fakeBackups, configurable: true })

const { useVault } = await import('../src/renderer/store')

/* ── 夹具 ─────────────────────────────────────────────────────────────── */

function assetOf(over: Partial<Asset> = {}): Asset {
  return {
    id: 'a1',
    name: '橡木地板',
    kind: 'texture',
    source: '知末网',
    folder: 'E:\\Lib\\材质\\木纹\\橡木\\橡木地板',
    relFolder: '材质/木纹/橡木/橡木地板',
    files: [{ rel: 'a.jpg', name: 'a.jpg', ext: 'jpg', size: 1, kind: 'texture' }],
    size: 1,
    category1: '木纹',
    category2: '橡木',
    dedupeKey: 'texture:橡木地板',
    importedAt: 1,
    updatedAt: 1,
    tags: [],
    note: '',
    favorite: false,
    rating: 0,
    colorTag: null,
    ...over
  } as Asset
}

function planOf(items: ReclassifyPlan['items'], over: Partial<ReclassifyPlan> = {}): ReclassifyPlan {
  return {
    items,
    scanned: items.length,
    toKind: 'hdri',
    migratable: items.filter((i) => !i.skip).length,
    skipped: items.filter((i) => i.skip).length,
    willRename: 0,
    categoryReset: items.filter((i) => !i.skip).length,
    ...over
  }
}

const ITEM = {
  assetId: 'a1',
  name: '橡木地板',
  fromKind: 'texture' as const,
  toKind: 'hdri' as const,
  fromRelFolder: '材质/木纹/橡木/橡木地板',
  toRelFolder: 'HDRI/未分类/未分类/橡木地板',
  category1: '未分类',
  category2: '未分类',
  willRename: false,
  skip: false,
  folder: 'E:\\Lib\\材质\\木纹\\橡木\\橡木地板'
}

/* ── 1. 纯逻辑 ────────────────────────────────────────────────────────── */

describe('确认层四要素（PRD §5.3.5：一条都不许省）', () => {
  it('迁移数量 + 改名数量 + 分类重置数量 + 「此操作不可撤销」', () => {
    const lines = confirmLinesOf(
      planOf([ITEM, { ...ITEM, assetId: 'a2' }], { willRename: 1, categoryReset: 2 }),
      'hdri'
    )
    expect(lines.moveLine).toBe('将把 2 个资产的文件夹搬到「HDRI」')
    expect(lines.renameLine).toContain('1 个会因目标重名自动改名')
    expect(lines.categoryLine).toContain('2 个的分类会重置为「未分类」')
    // 第四条恒在（哪怕前两条都是 0），且文案不许被改软
    expect(lines.irreversibleLine).toBe('此操作不可撤销。')
  })

  it('没有改名 / 没有分类重置时不显示空行（但"不可撤销"仍在）', () => {
    const lines = confirmLinesOf(planOf([ITEM], { willRename: 0, categoryReset: 0 }), 'hdri')
    expect(lines.renameLine).toBeNull()
    expect(lines.categoryLine).toBeNull()
    expect(lines.irreversibleLine).toBe('此操作不可撤销。')
  })

  it('有跳过项时单独一行（让"选 4 个只搬 3 个"可解释）', () => {
    const lines = confirmLinesOf(
      planOf([ITEM, { ...ITEM, assetId: 'a2', skip: true, skipReason: 'same-kind' }]),
      'hdri'
    )
    expect(lines.skipLine).toContain('1 项会跳过')
  })

  it('四个选项齐备且**没有「其他」**（兜底桶不该成为主动入口）', () => {
    expect(RECLASSIFY_CHOICES.map((c) => c.choice)).toEqual(['model', 'cad', 'texture', 'hdri'])
    expect(reclassifyChoiceLabel('texture')).toBe('材质')
  })
})

describe('按目标 kind 分组（一次 IPC 只收一个 toKind）', () => {
  it('贴图包与材质预设包分别解析成 texture / material，不会被一把梭', () => {
    const texture = assetOf({ id: 't1', files: [{ rel: 'a.jpg', name: 'a.jpg', ext: 'jpg', size: 1, kind: 'texture' }] })
    const material = assetOf({
      id: 'm1',
      kind: 'material',
      files: [{ rel: 'a.vismat', name: 'a.vismat', ext: 'vismat', size: 1, kind: 'material' }]
    })
    const groups = splitByTargetKind([texture, material], 'texture')
    expect(groups.map((g) => g.toKind).sort()).toEqual(['material', 'texture'])
    expect(groups.flatMap((g) => g.assets.map((a) => a.id)).sort()).toEqual(['m1', 't1'])
  })

  it('同一组内保持输入顺序（确认层的示例路径才稳定）', () => {
    const a = assetOf({ id: 'a' })
    const b = assetOf({ id: 'b' })
    const groups = splitByTargetKind([a, b], 'hdri')
    expect(groups).toHaveLength(1)
    expect(groups[0]!.assets.map((x) => x.id)).toEqual(['a', 'b'])
  })

  it('mergePlans 逐项求和（确认层只显示一份汇总）', () => {
    const merged = mergePlans([
      planOf([ITEM], { migratable: 1, skipped: 0, willRename: 1, categoryReset: 1, scanned: 1 }),
      planOf([], { migratable: 0, skipped: 3, willRename: 0, categoryReset: 0, scanned: 3 })
    ])
    expect(merged.scanned).toBe(4)
    expect(merged.migratable).toBe(1)
    expect(merged.skipped).toBe(3)
    expect(merged.willRename).toBe(1)
    expect(merged.categoryReset).toBe(1)
  })
})

describe('菜单可用性判据', () => {
  it('全部在回收站 → 置灰并说清"请先还原"', () => {
    const trashed = assetOf({ deletedAt: 1, relFolder: '.trash/a1' })
    expect(reclassifyBlockedReason([trashed])).toContain('请先还原')
  })

  it('混合批次仍可点开（只对可用项生效，不可用项在确认层计为跳过）', () => {
    const trashed = assetOf({ id: 't', deletedAt: 1, relFolder: '.trash/t' })
    const live = assetOf({ id: 'l' })
    expect(reclassifyBlockedReason([trashed, live])).toBeNull()
  })

  it('空集合不弹窗', () => {
    expect(reclassifyBlockedReason([])).not.toBeNull()
  })
})

/* ── 2. store 编排（打桩） ─────────────────────────────────────────────── */

describe('store.reclassifyKind：五步编排', () => {
  beforeEach(() => {
    bulkPutCalls.length = 0
    bulkDeleteCalls.length = 0
    planReclassify.mockReset()
    applyReclassify.mockReset()
    useVault.setState({ assets: [assetOf()], reclassifyIds: null, notice: null })
  })

  it('先搬盘、后写库，且写库走 buildReclassifiedAsset（kind/kindLocked/classifyReview 一起变）', async () => {
    planReclassify.mockResolvedValue(planOf([ITEM]))
    applyReclassify.mockResolvedValue([
      {
        assetId: 'a1',
        toKind: 'hdri',
        folder: 'E:\\Lib\\HDRI\\未分类\\未分类\\橡木地板',
        name: '橡木地板',
        relFolder: 'HDRI/未分类/未分类/橡木地板',
        category1: '未分类',
        category2: '未分类',
        moved: true,
        renamed: false,
        skipped: false
      }
    ])

    await useVault.getState().reclassifyKind(['a1'], 'hdri')

    // 顺序：apply 必须在 bulkPut 之前（先搬盘、后写库）
    const applyOrder = applyReclassify.mock.invocationCallOrder[0]!
    const putOrder = fakeAssets.bulkPut.mock.invocationCallOrder.at(-1)!
    expect(applyOrder).toBeLessThan(putOrder)

    const written = bulkPutCalls.at(-1)!
    expect(written).toHaveLength(1)
    const rec = written[0]!
    expect(rec.kind).toBe('hdri')
    expect(rec.folder).toBe('E:\\Lib\\HDRI\\未分类\\未分类\\橡木地板')
    expect(rec.relFolder).toBe('HDRI/未分类/未分类/橡木地板')
    expect(rec.kindLocked).toBe(true)
    expect(rec.classifyReview?.decidedAt).toBeGreaterThan(0)
    expect(rec.dedupeKey.startsWith('hdri:')).toBe(true)
    // 用户数据一点没丢
    expect(rec.favorite).toBe(false)
    expect(rec.importedAt).toBe(1)
    // 收尾：弹窗关闭 + 一条结果提示
    expect(useVault.getState().reclassifyIds).toBeNull()
    expect(useVault.getState().notice).toContain('HDRI')
  })

  it('失败中断点①：全部已在目标大类（migratable=0）→ 不搬盘、不写库', async () => {
    planReclassify.mockResolvedValue(
      planOf([{ ...ITEM, skip: true, skipReason: 'same-kind' }], { migratable: 0, skipped: 1 })
    )
    await useVault.getState().reclassifyKind(['a1'], 'hdri')
    expect(applyReclassify).not.toHaveBeenCalled()
    expect(bulkPutCalls).toHaveLength(0)
    expect(useVault.getState().notice).toContain('无需改动')
  })

  it('失败中断点②：单条搬盘失败 → 那条不写库，其余照常', async () => {
    const second = assetOf({ id: 'a2', name: '第二张', folder: 'E:\\Lib\\材质\\x\\y\\第二张' })
    useVault.setState({ assets: [assetOf(), second] })
    planReclassify.mockResolvedValue(planOf([ITEM, { ...ITEM, assetId: 'a2' }]))
    applyReclassify.mockResolvedValue([
      { ...ITEM, folder: ITEM.folder, relFolder: ITEM.fromRelFolder, moved: false, renamed: false, skipped: false, error: '源目录不存在' },
      {
        assetId: 'a2',
        toKind: 'hdri',
        folder: 'E:\\Lib\\HDRI\\未分类\\未分类\\第二张',
        name: '第二张',
        relFolder: 'HDRI/未分类/未分类/第二张',
        category1: '未分类',
        category2: '未分类',
        moved: true,
        renamed: false,
        skipped: false
      }
    ])

    await useVault.getState().reclassifyKind(['a1', 'a2'], 'hdri')
    const written = bulkPutCalls.at(-1)!
    // 失败那条（a1）不写；成功那条（a2）写
    expect(written.map((a) => a.id)).toEqual(['a2'])
    expect(useVault.getState().notice).toContain('1 项失败')
  })

  it('失败中断点③：写库抛错 → 补偿搬回（按原 kind 再 apply 一次）', async () => {
    planReclassify.mockResolvedValue(planOf([ITEM]))
    applyReclassify
      .mockResolvedValueOnce([
        {
          assetId: 'a1',
          toKind: 'hdri',
          folder: 'E:\\Lib\\HDRI\\未分类\\未分类\\橡木地板',
          name: '橡木地板',
          relFolder: 'HDRI/未分类/未分类/橡木地板',
          category1: '未分类',
          category2: '未分类',
          moved: true,
          renamed: false,
          skipped: false
        }
      ])
      // 补偿那次（toKind = 原 kind）
      .mockResolvedValueOnce([
        {
          assetId: 'a1',
          toKind: 'texture',
          folder: 'E:\\Lib\\材质\\未分类\\未分类\\橡木地板',
          name: '橡木地板',
          relFolder: '材质/未分类/未分类/橡木地板',
          category1: '未分类',
          category2: '未分类',
          moved: true,
          renamed: false,
          skipped: false
        }
      ])
    fakeAssets.bulkPut.mockRejectedValueOnce(new Error('quota'))

    await useVault.getState().reclassifyKind(['a1'], 'hdri')

    // 补偿：第二次 apply 的 toKind 必须是**原 kind**
    expect(applyReclassify).toHaveBeenCalledTimes(2)
    expect(applyReclassify.mock.calls[1]![0]).toMatchObject({ toKind: 'texture' })
    expect(useVault.getState().notice).toContain('搬回原位')
  })
})

/* ── 3. rescan 读锁 / 清失锁 ───────────────────────────────────────────── */

describe('store.rescan：传锁 + 消费 droppedLocks', () => {
  beforeEach(() => {
    rescanStub.mockReset()
    useVault.setState({
      assets: [assetOf({ kindLocked: true, kind: 'hdri', relFolder: 'HDRI/未分类/未分类/橡木地板' })],
      notice: null
    })
  })

  it('把 kindLocked 记录作为 [folder, kind] 传给主进程', async () => {
    const locked = assetOf({
      kindLocked: true,
      kind: 'hdri',
      folder: 'E:\\Lib\\HDRI\\未分类\\未分类\\橡木地板',
      relFolder: 'HDRI/未分类/未分类/橡木地板'
    })
    useVault.setState({ assets: [locked] })
    rescanStub.mockResolvedValue({ assets: [], ignored: [] })

    await useVault.getState().rescan().catch(() => undefined)

    expect(rescanStub).toHaveBeenCalledWith([['E:\\Lib\\HDRI\\未分类\\未分类\\橡木地板', 'hdri']])
  })

  it('droppedLocks 里的记录 → 清掉 kindLocked + 一条"锁定已失效"提示', async () => {
    const locked = assetOf({
      kindLocked: true,
      kind: 'hdri',
      folder: 'E:\\Lib\\材质\\未分类\\未分类\\橡木地板',
      relFolder: '材质/未分类/未分类/橡木地板'
    })
    useVault.setState({ assets: [locked] })
    // 主进程按磁盘重新判成 texture，并回传失锁的 relFolder
    rescanStub.mockResolvedValue({
      assets: [{ ...locked, id: 'new-uuid', kind: 'texture', kindLocked: undefined }],
      ignored: [],
      droppedLocks: ['材质/未分类/未分类/橡木地板']
    })

    await useVault.getState().rescan().catch(() => undefined)

    const after = useVault.getState().assets.find((a) => a.folder === locked.folder)
    expect(after?.kindLocked).toBeUndefined()
    expect(after?.kind).toBe('texture')
    expect(useVault.getState().notice).toContain('锁定已失效')
  })
})

/* ── 4. 源码守卫 ──────────────────────────────────────────────────────── */

describe('源码守卫', () => {
  const read = (rel: string): string =>
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    require('node:fs').readFileSync(require('node:path').join(process.cwd(), rel), 'utf8')

  it('菜单里「重新归类为…」紧邻「指派分类…」下方（兄弟语义不能拆开）', () => {
    const src = read('src/renderer/logic/contextMenu.ts')
    const assign = src.indexOf("label: '指派分类…'")
    const reclass = src.indexOf("label: '重新归类为…'")
    const favorite = src.indexOf("label: `${allFavorite ? '取消收藏' : '收藏'}")
    expect(assign).toBeGreaterThan(0)
    expect(reclass).toBeGreaterThan(assign)
    // 依次是 指派分类 → 重新归类 → 收藏：中间不许夹别的条目
    expect(favorite).toBeGreaterThan(reclass)
    // 这一段里只允许出现这两个条目（收藏用模板串拼标签，所以这里按引号统计 = 2）
    const between = src.slice(assign, favorite)
    expect(between.match(/label: '/g)?.length).toBe(2)
  })

  it('弹窗不加二级子菜单（ContextMenuItem 仍是扁平项）', () => {
    const src = read('src/renderer/logic/contextMenu.ts')
    expect(src).not.toContain('children?:')
    expect(src).not.toContain('submenu')
  })

  it('store 编排用 buildReclassifiedAsset，且不用 delete+put 改库', () => {
    const src = read('src/renderer/store.ts')
    const start = src.indexOf('async reclassifyKind(ids, choice)')
    const body = src.slice(start, start + 6000)
    expect(body).toContain('buildReclassifiedAsset(')
    expect(body).toContain('db.assets.bulkPut(')
    expect(body).not.toContain('db.assets.delete')
    // 先搬盘后写库：applyReclassify 出现在 bulkPut 之前
    expect(body.indexOf('applyReclassify(')).toBeLessThan(body.indexOf('db.assets.bulkPut('))
  })

  it('rescan 传锁与清锁都在 store 里（缺一处锁就等于没接上）', () => {
    const src = read('src/renderer/store.ts')
    expect(src).toContain('kindLocks')
    expect(src).toContain('droppedLocks')
    expect(src).toContain('kindLocked: undefined')
  })

  /* ── 2026-12-03 P1：三个入口齐了（网格 / 文件视图 / 详情面板）────────── */

  it('文件视图行右键：有「重新归类为…」，只调 openReclassify([assetId])', () => {
    const menu = read('src/renderer/logic/contextMenu.ts')
    expect(menu).toContain("label: '重新归类为…'")
    expect(menu).toContain('reclassifyBlocked')
    const comp = read('src/renderer/components/FileContextMenu.tsx')
    // ids 取法：这一行所属的资产（文件视图里整列都是同一个 assetId）
    expect(comp).toContain('openReclassify([assetId])')
    // 禁用判据必须共用，不能在第二个入口重写条件
    expect(comp).toContain('reclassifyBlockedReason(asset ? [asset] : [])')
    // 不许自己拼编排（弹窗 / 预演 / 补偿都在 store）
    expect(comp).not.toContain('applyReclassify')
    expect(comp).not.toContain('planReclassify')
  })

  it('详情面板：入口贴在分类块内，按选中集给 ids（多选也能改）', () => {
    const src = read('src/renderer/components/DetailPanel.tsx')
    expect(src).toContain('openReclassify(reclassifyIds)')
    // 多选规则：当前资产在选中集且 >1 → 整批，否则只改这一条
    expect(src).toContain('selectedIds.length > 1 && selectedIds.includes(asset.id) ? selectedIds : [asset.id]')
    // 同一句禁用原因（回收站 = 请先还原）
    expect(src).toContain('reclassifyBlockedReason(')
    // 位置：在「分类」区块内部（跟在上面那两行 CategoryRow 之后、风格块之前）
    // ⚠️ 用 lastIndexOf：文件里更早的注释提到过这两个词，indexOf 会锚到注释上。
    const cat = src.indexOf('label="一级分类"')
    const reclass = src.lastIndexOf('重新归类为…')
    const style = src.lastIndexOf('风格（可多选）')
    expect(cat).toBeGreaterThan(0)
    expect(reclass).toBeGreaterThan(cat)
    expect(reclass).toBeLessThan(style)
  })

  it('store 里那句「文件视图 / 详情面板尚未接入（P1）」已经删掉', () => {
    const src = read('src/renderer/store.ts')
    expect(src).not.toContain('尚未接入（P1）')
    expect(src).not.toContain('目前**只从资产网格右键')
  })

  it('离开材质域要精确删旧球图（不通配），且清理失败只记日志', () => {
    const src = read('src/renderer/store.ts')
    expect(src).toContain('deleteOneThumb')
    expect(src).toContain('reclassify:ball-thumb-cleanup-failed')
    // 迁移路径里不许出现按 id 通配删（会连新图一起删）
    const start = src.indexOf('async reclassifyKind(ids, choice)')
    const body = src.slice(start, start + 9000)
    expect(body).not.toContain('deleteThumb(')
  })
})
