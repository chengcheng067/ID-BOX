/**
 * F09 主色筛选 / 排序纯函数（与手工 `colorTags` 完全隔离）。
 *
 * 契约源：`docs/76 §3.4:153`、`§4.3:220-223`、`§5.4:356`、`§7 T02:565`；
 * `docs/75 §2 F09:269-294`。
 *
 * - `dominantColorFamily` 是 `Filters` 的独立字段，绝不写进 `colorTags` 六档；
 * - 主色权重来自封面自动提取（`DominantColorFeature`），按 `assetId` + `thumbSalt` 索引；
 * - 低饱和参考图给一句「这张图色彩偏中性，按主色筛选区分度有限」提示，不硬凑；
 * - 未建主色缓存的资产在启用筛选时不显示，并计入 `skipped` 供 UI 提示补建。
 */

import { familyPrototypeLab, labDistance, rgbToLab } from '../../shared/color'
import type { ColorFamily, DominantColorFeature } from '../../shared/visual'
import type { Asset } from '../../shared/types'

export type DominantColorCache = Record<string, DominantColorFeature>

export const COLOR_FAMILY_LABEL: Record<ColorFamily, string> = {
  'warm-wood': '暖木色',
  cream: '奶油白',
  'morandi-gray': '莫兰迪灰',
  'deep-brown': '深棕',
  black: '黑色系',
  red: '红色系',
  blue: '蓝色系',
  green: '绿色系'
}

export const COLOR_FAMILY_ORDER: readonly ColorFamily[] = [
  'warm-wood',
  'cream',
  'morandi-gray',
  'deep-brown',
  'black',
  'red',
  'blue',
  'green'
]

export function isColorFamily(value: unknown): value is ColorFamily {
  return typeof value === 'string' && COLOR_FAMILY_ORDER.includes(value as ColorFamily)
}

/** 主色是否命中指定色系（权重 ≥0.15 或为第一主色） */
export function matchesDominantColor(
  assetId: string,
  family: ColorFamily | null,
  cache: DominantColorCache
): boolean {
  if (family === null) return true
  const feat = cache[assetId]
  if (!feat) return false
  return feat.families.some((f, idx) => f.family === family && (idx === 0 || f.weight >= 0.15))
}

/** 按主色系筛选；`skipped` = 已启用筛选但尚无主色缓存的资产数 */
export function filterByDominantColor(
  assets: readonly Asset[],
  family: ColorFamily | null,
  cache: DominantColorCache
): { visible: Asset[]; skipped: number } {
  if (family === null) return { visible: [...assets], skipped: 0 }
  const visible: Asset[] = []
  let skipped = 0
  for (const a of assets) {
    if (!cache[a.id]) {
      skipped += 1
      continue
    }
    if (matchesDominantColor(a.id, family, cache)) visible.push(a)
  }
  return { visible, skipped }
}

/** 按与参考图主色的 Lab 距离排序（仅对有主色缓存的资产计算，无缓存排末尾） */
export function sortByDominantColorDistance(
  assets: readonly Asset[],
  referenceFamilies: readonly { family: ColorFamily; weight: number }[],
  cache: DominantColorCache
): Asset[] {
  if (referenceFamilies.length === 0) return [...assets]
  const refLab = referenceFamilies[0]!
  const ref = familyPrototypeLab(refLab.family)
  return [...assets].sort((a, b) => {
    const fa = cache[a.id]
    const fb = cache[b.id]
    if (!fa && !fb) return 0
    if (!fa) return 1
    if (!fb) return -1
    const da = familyDistance(fa, ref)
    const db = familyDistance(fb, ref)
    return da - db || a.name.localeCompare(b.name, 'zh-CN')
  })
}

function familyDistance(
  feat: DominantColorFeature,
  ref: ReturnType<typeof familyPrototypeLab>
): number {
  const primary = feat.families[0]
  if (primary) return labDistance(familyPrototypeLab(primary.family), ref)
  const hex = feat.palette[0] ?? '#808080'
  const n = Number.parseInt(hex.slice(1), 16)
  return labDistance(rgbToLab((n >> 16) & 255, (n >> 8) & 255, n & 255), ref)
}

/** 低饱和参考图的提示文案（不硬凑色系） */
export function neutralReferenceHint(neutral: boolean | undefined): string | null {
  return neutral === true ? '这张图色彩偏中性，按主色筛选区分度有限' : null
}
