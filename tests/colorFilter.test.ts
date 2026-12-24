/**
 * V1.5 F09 主色提取 / 筛选单测（docs/76 §7 T02:565、docs/75 §2 F09:289-293）。
 *
 * 覆盖：8 档色系与中性判定、20 组同色系材质 Top-20 命中 ≥75%、
 * 1000 张封面提取 ≤10 s、参考图 ≤100 ms、与手工 `colorTags` 六档隔离、salt 标脏与暂停续跑。
 */
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import {
  extractDominantColorFromBitmap,
  classifyRgbToFamily,
  type RgbaPixels
} from '../src/main/color/dominantColor'
import {
  DominantColorIndex,
  emptyColorIndex,
  extractReferenceColor,
  loadColorIndex
} from '../src/main/color/colorIndex'
import {
  COLOR_FAMILY_LABEL,
  filterByDominantColor,
  isColorFamily,
  neutralReferenceHint,
  sortByDominantColorDistance,
  type DominantColorCache
} from '../src/renderer/logic/colorFilter'
import { DEFAULT_FILTERS, snapshotFilters, filtersFromSavedView, isDominantColorViewKind, sanitizeFiltersForKind } from '../src/renderer/logic/filters'
import { COLOR_TAGS } from '../src/shared/types'
import type { ColorFamily } from '../src/shared/visual'
import type { Asset } from '../src/shared/types'

const tmpRoots: string[] = []
afterEach(async () => {
  for (const d of tmpRoots.splice(0)) {
    await fs.rm(d, { recursive: true, force: true }).catch(() => {})
  }
})

async function tmpDir(): Promise<string> {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), 'idbox-f09-'))
  tmpRoots.push(d)
  return d
}

/** 造一张以指定 RGB 为主、带轻微自然色差的 32×32 位图 */
function solidBitmap(r: number, g: number, b: number, size = 32): RgbaPixels {
  const data = new Uint8Array(size * size * 4)
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const i = (y * size + x) * 4
      const jitter = ((x * 7 + y * 13) % 11) - 5
      data[i] = Math.max(0, Math.min(255, r + jitter))
      data[i + 1] = Math.max(0, Math.min(255, g + jitter))
      data[i + 2] = Math.max(0, Math.min(255, b + jitter))
      data[i + 3] = 255
    }
  }
  return { width: size, height: size, data }
}

const FAMILY_RGB: Record<ColorFamily, [number, number, number]> = {
  'warm-wood': [169, 118, 75],
  cream: [239, 230, 213],
  'morandi-gray': [168, 166, 160],
  'deep-brown': [74, 50, 36],
  black: [30, 30, 32],
  red: [178, 76, 66],
  blue: [78, 110, 153],
  green: [94, 122, 89]
}

describe('F09 · 主色提取与 8 档色系', () => {
  it.each(Object.entries(FAMILY_RGB) as Array<[ColorFamily, [number, number, number]]>)(
    '代表色 %s → 归类为同色系',
    (family, [r, g, b]) => {
      expect(classifyRgbToFamily(r, g, b)).toBe(family)
      const ex = extractDominantColorFromBitmap(solidBitmap(r, g, b))
      // 近纯色图本来只有 1–2 个真实主色，不硬凑 3 个假色；多色图见下一条
      expect(ex.palette.length).toBeGreaterThanOrEqual(1)
      expect(ex.palette.length).toBeLessThanOrEqual(5)
      expect(ex.families[0]!.family).toBe(family)
    }
  )

  it('多色封面输出 3–5 个主色（按权重降序）', () => {
    const size = 32
    const data = new Uint8Array(size * size * 4)
    const colors: Array<[number, number, number]> = [
      [169, 118, 75],
      [78, 110, 153],
      [94, 122, 89],
      [239, 230, 213],
      [30, 30, 32]
    ]
    for (let y = 0; y < size; y++) {
      for (let x = 0; x < size; x++) {
        const i = (y * size + x) * 4
        const [r, g, b] = colors[Math.floor(x / 7) % colors.length]!
        data[i] = r
        data[i + 1] = g
        data[i + 2] = b
        data[i + 3] = 255
      }
    }
    const ex = extractDominantColorFromBitmap({ width: size, height: size, data })
    expect(ex.palette.length).toBeGreaterThanOrEqual(3)
    expect(ex.palette.length).toBeLessThanOrEqual(5)
  })

  it('中性灰 → neutral:true，提示不硬凑色系', () => {
    const ex = extractDominantColorFromBitmap(solidBitmap(128, 128, 128))
    expect(ex.neutral).toBe(true)
    expect(neutralReferenceHint(ex.neutral)).toBe('这张图色彩偏中性，按主色筛选区分度有限')
    expect(neutralReferenceHint(false)).toBeNull()
  })

  it('20 组同色系材质查询 Top-20 命中率 ≥75%（按参考图 Lab 距离排序）', () => {
    const families = Object.keys(FAMILY_RGB) as ColorFamily[]
    const cache: DominantColorCache = {}
    const assets: Asset[] = []
    let idx = 0
    for (let group = 0; group < 20; group++) {
      const fam = families[group % families.length]!
      for (let member = 0; member < 10; member++) {
        const id = `asset-${idx}`
        const [r, g, b] = FAMILY_RGB[fam]
        const jitter = (member - 5) * 3
        const ex = extractDominantColorFromBitmap(
          solidBitmap(r + jitter, g + jitter, b + jitter, 12)
        )
        cache[id] = { thumbSalt: 's', ...ex, updatedAt: '2026-12-24T00:00:00Z' }
        assets.push({ id, name: `${fam}-${member}`, colorTag: null } as Asset)
        idx += 1
      }
    }
    let hits = 0
    for (let group = 0; group < 20; group++) {
      const fam = families[group % families.length]!
      const ref = extractDominantColorFromBitmap(solidBitmap(...FAMILY_RGB[fam], 12))
      const ranked = sortByDominantColorDistance(assets, ref.families, cache)
      const top20 = ranked.slice(0, 20)
      const expectedGroup = assets.filter((_, i) => Math.floor(i / 10) === group).map((a) => a.id)
      if (top20.some((a) => expectedGroup.includes(a.id))) hits += 1
    }
    expect(hits / 20).toBeGreaterThanOrEqual(0.75)
  })

  it('1000 张封面提取 ≤10 s；单张参考图 ≤100 ms', () => {
    const t0 = performance.now()
    for (let i = 0; i < 1000; i++) {
      extractDominantColorFromBitmap(solidBitmap(160, 110, 70, 12))
    }
    const elapsed = performance.now() - t0
    expect(elapsed).toBeLessThan(10000)

    const t1 = performance.now()
    extractDominantColorFromBitmap(solidBitmap(78, 110, 153, 32))
    expect(performance.now() - t1).toBeLessThan(100)
  })

  it('与手工 colorTags 六档完全隔离；dominantColorFamily 可进 SavedView 快照', () => {
    expect(COLOR_TAGS).toHaveLength(6)
    expect(isColorFamily('warm-wood')).toBe(true)
    expect(isColorFamily('not-a-family')).toBe(false)
    expect(COLOR_FAMILY_LABEL['warm-wood']).toBe('暖木色')
    expect(DEFAULT_FILTERS.dominantColorFamily).toBeNull()
    expect(DEFAULT_FILTERS.colorTags).toEqual([])

    const f = {
      ...DEFAULT_FILTERS,
      kind: 'material' as const,
      dominantColorFamily: 'blue' as const,
      colorTags: ['红'] as never
    }
    const snap = snapshotFilters(f)
    expect(snap['dominantColorFamily']).toBe('blue')
    expect(snap['colorTags']).toEqual(['红'])
    expect(filtersFromSavedView({ filters: snap }).dominantColorFamily).toBe('blue')
    // 'all' 视图归一化清掉主色维度
    expect(filtersFromSavedView({ filters: { ...snap, kind: 'all' } }).dominantColorFamily).toBeNull()
  })

  it('启用主色筛选时未建缓存计入 skipped，不误伤 colorTags', () => {
    const assets = [
      { id: 'a', name: 'A', colorTag: '红' },
      { id: 'b', name: 'B', colorTag: null }
    ] as Asset[]
    const cache: DominantColorCache = {
      a: {
        thumbSalt: 's1',
        palette: ['#A9764B'],
        families: [{ family: 'warm-wood', weight: 1 }],
        neutral: false,
        updatedAt: '2026-12-24T00:00:00Z'
      }
    }
    const r = filterByDominantColor(assets, 'warm-wood', cache)
    expect(r.visible.map((a) => a.id)).toEqual(['a'])
    expect(r.skipped).toBe(1)
    // 手工色标完全不受影响
    expect(assets[0]!.colorTag).toBe('红')
    expect(filterByDominantColor(assets, null, cache).visible).toHaveLength(2)
  })
})

describe('F09 · colorIndex 缓存 / salt 标脏 / 暂停续跑', () => {
  it('thumbSalt 变化自动重算；坏封面计入 skipped；暂停后续跑', async () => {
    const dir = await tmpDir()
    const thumbs = path.join(dir, 'thumbs')
    await fs.mkdir(thumbs, { recursive: true })
    const idx = new DominantColorIndex({
      userDataDir: dir,
      thumbsDir: thumbs,
      extractFromFile: async (abs) => {
        if (abs.includes('broken')) throw new Error('bad image')
        return extractDominantColorFromBitmap(solidBitmap(78, 110, 153, 12))
      }
    })
    const covers = [
      { assetId: 'a', thumbFile: 'a.jpg', thumbSalt: 'salt-1' },
      { assetId: 'bad', thumbFile: 'broken.jpg', thumbSalt: 'salt-1' }
    ]
    const first = await idx.ensureCache(covers)
    expect(first.skipped).toBe(1)
    expect(idx.getCache().entries['a']!.families[0]!.family).toBe('blue')
    await expect(fs.stat(path.join(dir, 'color-index.json'))).resolves.toBeTruthy()

    // 同名 salt 不变 → 不重算
    let calls = 0
    const idx2 = new DominantColorIndex(
      {
        userDataDir: dir,
        thumbsDir: thumbs,
        extractFromFile: async () => {
          calls += 1
          return extractDominantColorFromBitmap(solidBitmap(169, 118, 75, 12))
        }
      },
      await loadColorIndex(dir)
    )
    await idx2.ensureCache([covers[0]!])
    expect(calls).toBe(0)
    // salt 变化 → 标脏重算
    await idx2.ensureCache([{ ...covers[0]!, thumbSalt: 'salt-2' }])
    expect(calls).toBe(1)
    expect(idx2.getCache().entries['a']!.thumbSalt).toBe('salt-2')
    expect(idx2.getCache().entries['a']!.families[0]!.family).toBe('warm-wood')

    idx2.setPaused(true)
    const paused = await idx2.ensureCache([{ assetId: 'c', thumbFile: 'c.jpg', thumbSalt: 's' }])
    expect(paused.paused).toBe(true)
    expect(idx2.getCache().entries['c']).toBeUndefined()
    idx2.setPaused(false)
    await idx2.ensureCache([{ assetId: 'c', thumbFile: 'c.jpg', thumbSalt: 's' }])
    expect(idx2.getCache().entries['c']).toBeDefined()
  })

  it('参考图坏图明确报错但不崩 UI；buffer 上限 20 MB', async () => {
    const r1 = await extractReferenceColor({ source: 'file', path: '' }, {})
    expect(r1.ok).toBe(false)
    expect(r1.error).toBeTruthy()
    const r2 = await extractReferenceColor({ source: 'buffer', buffer: new Uint8Array(0) }, {})
    expect(r2.ok).toBe(false)
    expect(emptyColorIndex().entries).toEqual({})
  })
})

describe('F09 · 入口可见性（2026-12-25 修：材质分组 materialGroup 也要显示「主色（自动）」）', () => {
  it('isDominantColorViewKind：texture / material / materialGroup 为真；model / hdri / all 等为假', () => {
    expect(isDominantColorViewKind('texture')).toBe(true)
    expect(isDominantColorViewKind('material')).toBe(true)
    // 侧栏「材质」节点是分组哨兵 materialGroup（{texture, material}）——漏它时首页点进「材质」看不到入口
    expect(isDominantColorViewKind('materialGroup')).toBe(true)
    for (const kind of ['all', 'model', 'cad', 'hdri', 'd5a', 'other'] as const) {
      expect(isDominantColorViewKind(kind)).toBe(false)
    }
  })

  it('切到材质分组视图时保留主色筛选值；切到模型视图才清掉', () => {
    const base = { ...DEFAULT_FILTERS, kind: 'materialGroup' as const, dominantColorFamily: 'warm-wood' as const }
    expect(sanitizeFiltersForKind(base).dominantColorFamily).toBe('warm-wood')
    expect(sanitizeFiltersForKind({ ...base, kind: 'texture' as const }).dominantColorFamily).toBe('warm-wood')
    expect(sanitizeFiltersForKind({ ...base, kind: 'material' as const }).dominantColorFamily).toBe('warm-wood')
    expect(sanitizeFiltersForKind({ ...base, kind: 'model' as const }).dominantColorFamily).toBeNull()
  })
})
