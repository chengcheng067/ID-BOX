/**
 * 「重新归类为…」的字段级迁移（docs/65 §1.4 的 12 项清单）—— **逐项钉住**。
 *
 * 这份清单里任何一项漏掉都是数据事故：用户调了 5 次的材质球参数、攒了半年的使用次数、
 * 手动选的封面、以及"下次重扫会不会把纠正冲掉"的那个 `kindLocked`。
 * 所以一条断言对一个字段，不做"整体 toEqual"（那种断言漏字段也看不出来）。
 */
import { describe, expect, it } from 'vitest'
import { buildReclassifiedAsset } from '../src/shared/reclassifyRecord'
import type { Asset } from '../src/shared/types'

function baseAsset(over: Partial<Asset> = {}): Asset {
  return {
    id: 'id-1',
    name: '橡木地板',
    kind: 'texture',
    source: '知末网',
    folder: 'E:\\lib\\材质\\木纹\\橡木\\橡木地板',
    relFolder: '材质/木纹/橡木/橡木地板',
    cover: 'preview.jpg',
    coverSource: 'manual',
    thumbPath: 'thumb-1.jpg',
    thumbStatus: 'ready',
    files: [
      { rel: 'a.jpg', name: 'a.jpg', ext: 'jpg', size: 1, kind: 'texture' },
      { rel: 'a.skp', name: 'a.skp', ext: 'skp', size: 1, kind: 'model' }
    ],
    size: 2,
    suVersion: 'SU 2024',
    suMajor: 2024,
    category1: '木纹',
    category2: '橡木',
    materialMeta: { name: 'oak' },
    renderParams: { roughness: 1, bump: 1, uv: 1 } as Asset['renderParams'],
    renderShape: 'plane',
    useCount: 7,
    lastUsedAt: 111,
    zhimoId: '123',
    classifyReview: { confidence: 'low', sources: { s3: 'x' } },
    tags: ['t'],
    note: 'n',
    favorite: true,
    rating: 4,
    colorTag: 'red',
    styles: ['现代'],
    dedupeKey: 'texture:橡木地板',
    importedAt: 5,
    updatedAt: 6,
    ...over
  } as Asset
}

const TARGET = {
  folder: 'E:\\lib\\HDRI\\未分类\\未分类\\橡木地板',
  name: '橡木地板',
  relFolder: 'HDRI/未分类/未分类/橡木地板',
  category1: '未分类',
  category2: '未分类',
  toKind: 'hdri' as const
}

describe('buildReclassifiedAsset：12 项清单', () => {
  it('1-5：kind / folder / name / relFolder / 分类全取主进程回传值', () => {
    const next = buildReclassifiedAsset(baseAsset(), TARGET, 1000)
    expect(next.kind).toBe('hdri')
    expect(next.folder).toBe(TARGET.folder)
    expect(next.relFolder).toBe(TARGET.relFolder)
    expect(next.category1).toBe('未分类')
    expect(next.category2).toBe('未分类')
  })

  it('6：files[].kind 按扩展名整体重算（jpg 型伪 HDR 的文件仍是 texture）', () => {
    const next = buildReclassifiedAsset(baseAsset(), TARGET, 1000)
    expect(next.files.map((f) => f.kind)).toEqual(['texture', 'model'])
  })

  it('7：dedupeKey 换成新 kind 前缀（否则判重永久失效）', () => {
    expect(buildReclassifiedAsset(baseAsset(), TARGET, 1000).dedupeKey.startsWith('hdri:')).toBe(
      true
    )
  })

  it('8：cover / coverSource 原样保留（手动选的封面不能丢）', () => {
    const next = buildReclassifiedAsset(baseAsset(), TARGET, 1000)
    expect(next.cover).toBe('preview.jpg')
    expect(next.coverSource).toBe('manual')
  })

  it('9：材质域内 → 保留缩略图状态；**离开材质域 → 清路径 + none**', () => {
    // 材质域内（texture → material）：原样保留，交给 `regenThumbSweep` 重生成
    const inDomain = buildReclassifiedAsset(baseAsset(), { ...TARGET, toKind: 'material' }, 1000)
    expect(inDomain.thumbPath).toBe('thumb-1.jpg')
    expect(inDomain.thumbStatus).toBe('ready')

    // 进入材质域（hdri → texture）：保留（那是封面缩略图，球图由 store 主动入队重渲）
    const entering = buildReclassifiedAsset(
      baseAsset({ kind: 'hdri' }),
      { ...TARGET, toKind: 'texture' },
      1000
    )
    expect(entering.thumbPath).toBe('thumb-1.jpg')

    // 离开材质域（texture → hdri，TARGET 就是这个方向）：**必须清掉**
    // 球图缓存名 `<id>-<hash(槽位,参数,形态)>` 里**没有 kind**，留着 thumbPath 就是
    // 在 HDRI 资产上挂一颗材质球；且 thumbStatus='ready' 会让补图队列永远跳过它。
    const leaving = buildReclassifiedAsset(baseAsset(), TARGET, 1000)
    expect(leaving.thumbPath).toBeUndefined()
    expect(leaving.thumbStatus).toBe('none')

    const noCover = buildReclassifiedAsset(baseAsset({ cover: undefined }), TARGET, 1000)
    expect(noCover.thumbPath).toBeUndefined()
    expect(noCover.thumbStatus).toBe('none')
  })

  it('10：新 kind 不是材质 → 清 materialMeta / renderParams / renderShape', () => {
    const next = buildReclassifiedAsset(baseAsset(), TARGET, 1000)
    expect(next.materialMeta).toBeUndefined()
    expect(next.renderParams).toBeUndefined()
    expect(next.renderShape).toBeUndefined()
  })

  it('10b：材质板块内迁移（→ material）保留这三个字段', () => {
    const next = buildReclassifiedAsset(baseAsset(), { ...TARGET, toKind: 'material' }, 1000)
    expect(next.materialMeta).toEqual({ name: 'oak' })
    expect(next.renderShape).toBe('plane')
  })

  it('11：classifyReview 整体替换为 { decidedAt }（不留 confidence / sources）', () => {
    const next = buildReclassifiedAsset(baseAsset(), TARGET, 1000)
    expect(next.classifyReview).toEqual({ decidedAt: 1000 })
  })

  it('12：kindLocked = true（否则下次 rescan 把纠正冲掉）', () => {
    expect(buildReclassifiedAsset(baseAsset(), TARGET, 1000).kindLocked).toBe(true)
  })

  it('13：用户数据逐项保留', () => {
    const next = buildReclassifiedAsset(baseAsset(), TARGET, 1000)
    expect(next.favorite).toBe(true)
    expect(next.rating).toBe(4)
    expect(next.colorTag).toBe('red')
    expect(next.tags).toEqual(['t'])
    expect(next.styles).toEqual(['现代'])
    expect(next.note).toBe('n')
    expect(next.useCount).toBe(7)
    expect(next.lastUsedAt).toBe(111)
    expect(next.zhimoId).toBe('123')
    expect(next.suVersion).toBe('SU 2024')
    expect(next.suMajor).toBe(2024)
    expect(next.source).toBe('知末网')
    expect(next.importedAt).toBe(5)
    expect(next.id).toBe('id-1')
  })

  it('14：updatedAt = now，且不修改入参', () => {
    const asset = baseAsset()
    const next = buildReclassifiedAsset(asset, TARGET, 1000)
    expect(next.updatedAt).toBe(1000)
    expect(asset.kind).toBe('texture')
    expect(asset.updatedAt).toBe(6)
  })
})
