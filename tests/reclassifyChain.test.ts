/**
 * T05 收尾 · **打桩端到端**：拉动整条链，验证调用顺序与两处"只在几天后才暴露"的口径。
 *
 * 为什么单独一个文件：它要改 `settings`（打开插件导出开关），而 `reclassifyWiring.ts`
 * 里其它用例假设的是纯净状态；混在一起会让"为什么这条要先 setSettings"变得难读。
 *
 * 两条交叉验证（team-lead 点名）：
 * 1. `classifyReview` 必须是 **`{ decidedAt: now }` 整体替换**（不是清空、也不留旧
 *    confidence / sources）—— 只在"改完又被待确认队列捞出来"时才暴露；
 * 2. `kindLocked` 全链路：改完 → 重扫时**必须把锁传上去** → 主进程按锁保住 kind。
 *    这是整条需求里最容易"当天有效、过几天失效"的地方。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ModVaultApi } from '../src/preload/index'
import type { ClassifyConfidence } from '../src/shared/classifyCrossCheck'
import type { Asset, Settings } from '../src/shared/types'
import type { IndexBackup } from '../src/renderer/db'

const planReclassify = vi.fn()
const applyReclassify = vi.fn()
const rescanStub = vi.fn()
const reportPluginSnapshot = vi.fn(async (_payload?: unknown) => true)

const modvault = {
  planReclassify,
  applyReclassify,
  rescan: rescanStub,
  reportPluginSnapshot,
  pruneThumbs: vi.fn(async () => 0),
  // 必须是 resolved promise：rescan 末尾的 ensureMissingThumbs 是 floating promise，
  // 返回 undefined 会在 .catch 上抛 TypeError（vitest 记为 unhandled error）
  ensureThumb: vi.fn(async () => ({ thumbPath: undefined, thumbStatus: 'none' as const })),
  deleteThumb: vi.fn(async () => undefined),
  // 2026-12-03：离开材质域时精确删旧球图（`reclassifyKind` ⑤'）
  deleteOneThumb: vi.fn(async (_id: string, _name: string) => true),
  migrateLayout: vi.fn(async () => ({ ok: true })),
  setSettings: vi.fn(),
  chooseLibrary: vi.fn()
}
;(globalThis as unknown as { window: { modvault: ModVaultApi } }).window = {
  modvault: modvault as unknown as ModVaultApi
}

const { db } = await import('../src/renderer/db')

const bulkPutCalls: Asset[][] = []
const fakeAssets = {
  put: vi.fn(async (a: Asset) => a.id),
  bulkPut: vi.fn(async (list: Asset[]) => {
    bulkPutCalls.push(list.map((a) => ({ ...a })))
    return list.length
  }),
  bulkDelete: vi.fn(async (ids: string[]) => ids.length),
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

const OLD_FOLDER = 'E:\\Lib\\材质\\木纹\\橡木\\橡木地板'
const NEW_FOLDER = 'E:\\Lib\\HDRI\\未分类\\未分类\\橡木地板'

function asset(): Asset {
  return {
    id: 'a1',
    name: '橡木地板',
    kind: 'texture',
    source: '知末网',
    folder: OLD_FOLDER,
    relFolder: '材质/木纹/橡木/橡木地板',
    cover: 'preview.jpg',
    coverSource: 'manual',
    files: [
      { rel: 'a.jpg', name: 'a.jpg', ext: 'jpg', size: 1, kind: 'texture' },
      { rel: 'a.skp', name: 'a.skp', ext: 'skp', size: 1, kind: 'model' }
    ],
    size: 2,
    category1: '木纹',
    category2: '橡木',
    classifyReview: { confidence: 'low' as ClassifyConfidence, sources: { s3: 'x' } },
    dedupeKey: 'texture:橡木地板',
    useCount: 7,
    favorite: true,
    rating: 4,
    colorTag: 'red',
    tags: ['t'],
    note: 'n',
    styles: [],
    importedAt: 5,
    updatedAt: 6
  } as Asset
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
  folder: OLD_FOLDER
}

const OUTCOME = {
  assetId: 'a1',
  toKind: 'hdri' as const,
  folder: NEW_FOLDER,
  name: '橡木地板',
  relFolder: 'HDRI/未分类/未分类/橡木地板',
  category1: '未分类',
  category2: '未分类',
  moved: true,
  renamed: false,
  skipped: false
}

beforeEach(() => {
  bulkPutCalls.length = 0
  planReclassify.mockReset()
  applyReclassify.mockReset()
  rescanStub.mockReset()
  reportPluginSnapshot.mockClear()
  // 球图清理是 fire-and-forget，调用记录必须逐例清空（否则上一条用例的调用会串过来）
  ;(modvault.deleteOneThumb as unknown as { mockClear: () => void }).mockClear()
  useVault.setState({
    assets: [asset()],
    settings: { pluginIndexEnabled: true, libraryDir: 'E:\\Lib' } as Settings,
    reclassifyIds: null,
    notice: null
  })
})

describe('端到端（打桩）：搬盘 → 写库 → 插件快照 → 传锁重扫', () => {
  it('调用顺序 = applyReclassify → bulkPut → reportPluginSnapshot，且 classifyReview 整体替换', async () => {
    planReclassify.mockResolvedValue({
      items: [ITEM],
      scanned: 1,
      toKind: 'hdri',
      migratable: 1,
      skipped: 0,
      willRename: 0,
      categoryReset: 1
    })
    applyReclassify.mockResolvedValue([OUTCOME])

    await useVault.getState().reclassifyKind(['a1'], 'hdri')

    // ① 顺序：先搬盘、再写库、最后才报插件快照
    const applyOrder = applyReclassify.mock.invocationCallOrder[0]!
    const putOrder = fakeAssets.bulkPut.mock.invocationCallOrder.at(-1)!
    const pluginOrder = reportPluginSnapshot.mock.invocationCallOrder[0]!
    expect(applyOrder).toBeLessThan(putOrder)
    expect(putOrder).toBeLessThan(pluginOrder)

    // ② 写进去的那条记录
    const rec = bulkPutCalls.at(-1)![0]!
    expect(rec.kind).toBe('hdri')
    expect(rec.kindLocked).toBe(true)
    // classifyReview 必须是 `{ decidedAt }` **整体替换**：旧 confidence / sources 不许留
    expect(rec.classifyReview).toBeDefined()
    expect(Object.keys(rec.classifyReview!)).toEqual(['decidedAt'])
    expect(rec.classifyReview!.confidence).toBeUndefined()
    expect(rec.classifyReview!.sources).toBeUndefined()
    // files[].kind 重算过（jpg 型伪 HDR 的文件仍是 texture）
    expect(rec.files.map((f) => f.kind)).toEqual(['texture', 'model'])
    // 用户数据没丢
    expect(rec.favorite).toBe(true)
    expect(rec.useCount).toBe(7)
    expect(rec.cover).toBe('preview.jpg')

    // ③ 插件快照：载荷里的记录已经是新路径（旧快照的死路径问题当场解决）
    expect(reportPluginSnapshot).toHaveBeenCalledTimes(1)
    const payload = reportPluginSnapshot.mock.calls[0]![0] as {
      trigger: string
      records: Array<{ folder?: string }>
    }
    expect(payload.trigger).toBe('manualRefresh')
    expect(JSON.stringify(payload.records)).toContain('HDRI')

    // ④ 重扫时锁必须传上去（kindLocked → [folder, kind]）
    rescanStub.mockResolvedValue({ assets: [], ignored: [] })
    await useVault.getState().rescan().catch(() => undefined)
    expect(rescanStub).toHaveBeenCalledWith([[NEW_FOLDER, 'hdri']])
  })

  it('重扫回包仍按锁保持 hdri → 记录不会被冲回 texture（"重启后不变"的渲染层一侧）', async () => {
    planReclassify.mockResolvedValue({
      items: [ITEM],
      scanned: 1,
      toKind: 'hdri',
      migratable: 1,
      skipped: 0,
      willRename: 0,
      categoryReset: 1
    })
    applyReclassify.mockResolvedValue([OUTCOME])
    await useVault.getState().reclassifyKind(['a1'], 'hdri')

    // 主进程按锁扫出来的记录（同 folder / kind=hdri / kindLocked 保留）
    const scanned = { ...(bulkPutCalls.at(-1)![0]!), id: 'new-uuid' }
    rescanStub.mockResolvedValue({ assets: [scanned], ignored: [] })
    await useVault.getState().rescan().catch(() => undefined)

    const after = useVault.getState().assets.find((a) => a.folder === NEW_FOLDER)
    expect(after?.kind).toBe('hdri')
    expect(after?.kindLocked).toBe(true)
    expect(after?.relFolder).toBe('HDRI/未分类/未分类/橡木地板')
  })

  /**
   * 2026-12-03 P1：`ballThumb*` 缓存清理（"HDRI 资产上挂着一颗材质球"）。
   *
   * 缓存键 `<id>-<hash(槽位,非默认参数,非球面形态)>` **不含 kind** —— 所以 texture→hdri
   * 之后那张球图文件名依然成立、文件依然在盘上，没有任何判据会把它判过期。
   * 因此必须显式处理：① 写库记录里 `thumbPath/thumbStatus` 作废；
   * ② 磁盘上那一张精确删掉（`deleteOneThumb`，不通配）。
   */
  it('离开材质域：写库记录不再指向旧球图，且精确删掉那张缓存文件', async () => {
    const BALL = 'a1-9c3f2b1a.png'
    useVault.setState({
      assets: [{ ...asset(), thumbPath: BALL, thumbStatus: 'ready' }]
    })
    planReclassify.mockResolvedValue({
      items: [ITEM],
      scanned: 1,
      toKind: 'hdri',
      migratable: 1,
      skipped: 0,
      willRename: 0,
      categoryReset: 1
    })
    applyReclassify.mockResolvedValue([OUTCOME])

    await useVault.getState().reclassifyKind(['a1'], 'hdri')

    const rec = bulkPutCalls.at(-1)![0]!
    expect(rec.kind).toBe('hdri')
    // ① 记录不再指向球图（否则网格会读 vault://thumb/<球图>）
    expect(rec.thumbPath).toBeUndefined()
    expect(rec.thumbStatus).toBe('none')

    // ② 磁盘清理只碰这一张，且带的是**旧名字**
    const del = modvault.deleteOneThumb as unknown as { mock: { calls: unknown[][] } }
    expect(del.mock.calls).toContainEqual(['a1', BALL])
  })

  it('材质域内迁移（texture → material）不删球图、也不清 thumbPath', async () => {
    const BALL = 'a1-9c3f2b1a.png'
    useVault.setState({
      assets: [{ ...asset(), thumbPath: BALL, thumbStatus: 'ready' }]
    })
    planReclassify.mockResolvedValue({
      items: [{ ...ITEM, toKind: 'material' as const }],
      scanned: 1,
      toKind: 'material',
      migratable: 1,
      skipped: 0,
      willRename: 0,
      categoryReset: 0
    })
    applyReclassify.mockResolvedValue([{ ...OUTCOME, toKind: 'material' as const }])

    await useVault.getState().reclassifyKind(['a1'], 'texture')

    const rec = bulkPutCalls.at(-1)![0]!
    expect(rec.kind).toBe('material')
    expect(rec.thumbPath).toBe(BALL)
    const del = modvault.deleteOneThumb as unknown as { mock: { calls: unknown[][] } }
    expect(del.mock.calls).not.toContainEqual(['a1', BALL])
  })
})
