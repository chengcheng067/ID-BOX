/**
 * F09 主色提取纯算法：RGBA → Lab → k-means(k=5) → 3–5 主色 + 8 档色系权重 + 中性判定。
 *
 * 契约源：`docs/76 §4.5:273-280`、`§5.4:354-356`、`§7 T02:565`；`docs/75 §2 F09:269-294`。
 *
 * ## 零模型 / 零原生依赖
 *
 * 全部是纯 JS 像素运算；输入统一 `nativeImage.resize(224).toBitmap()` 的 RGBA，
 * 不加载 SigLIP2 / ORT / 任何权重，L0 无视觉扩展包时照样可用。
 * 参考图与资产封面共用同一套提取函数，保证色距离可比。
 */

import path from 'node:path'
import { createRequire } from 'node:module'
import {
  ALL_COLOR_FAMILIES,
  COLOR_FAMILY_PROTOTYPE_HEX,
  FAMILY_PROTOTYPE_LAB,
  classifyRgbToFamily,
  familyPrototypeLab,
  labDistance,
  rgbToLab,
  type Lab
} from '../../shared/color'
import type { ColorFamily } from '../../shared/visual'

export {
  ALL_COLOR_FAMILIES,
  COLOR_FAMILY_PROTOTYPE_HEX,
  FAMILY_PROTOTYPE_LAB,
  classifyRgbToFamily,
  familyPrototypeLab,
  labDistance,
  rgbToLab
}
export type { Lab }

/** 统一输入边长（docs/76 §5.4:356） */
export const DOMINANT_COLOR_INPUT_SIZE = 224

/** 参考图 buffer 上限 20 MB（docs/76 §4.3:220） */
export const REFERENCE_MAX_BYTES = 20 * 1024 * 1024

export interface RgbaPixels {
  width: number
  height: number
  data: Uint8Array
}

export interface DominantColorExtraction {
  palette: string[]
  families: { family: ColorFamily; weight: number }[]
  neutral: boolean
}

export interface NativeImageLike {
  isEmpty(): boolean
  resize(options: { width: number; height: number; quality?: string }): NativeImageLike
  toBitmap(): { width: number; height: number; data: Uint8Array }
}

export interface NativeImageFactory {
  createFromPath(filePath: string): NativeImageLike
  createFromBuffer(buffer: Uint8Array): NativeImageLike
}

function rgbToHex(r: number, g: number, b: number): string {
  const h = (v: number): string => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')
  return `#${h(r)}${h(g)}${h(b)}`.toUpperCase()
}

interface Cluster {
  r: number
  g: number
  b: number
  weight: number
}

/**
 * 轻量 k-means(k=5)：先用 4bit 量化桶确定性选种子，再迭代 8 轮。
 * 采样步长控制每图最多约 5000 像素 → 1000 张 480px 封面远低于 10 s。
 */
function kMeans(pixels: RgbaPixels, k = 5): Cluster[] {
  const total = pixels.width * pixels.height
  const stride = Math.max(1, Math.floor(total / 5000))
  const buckets = new Map<number, { r: number; g: number; b: number; count: number }>()

  for (let i = 0; i < total; i += stride) {
    const p = i * 4
    const alpha = pixels.data[p + 3] ?? 255
    if (alpha < 128) continue
    const r = pixels.data[p] ?? 0
    const g = pixels.data[p + 1] ?? 0
    const b = pixels.data[p + 2] ?? 0
    const key = ((r >> 4) << 8) | ((g >> 4) << 4) | (b >> 4)
    const prev = buckets.get(key)
    if (prev) {
      prev.r += r
      prev.g += g
      prev.b += b
      prev.count += 1
    } else {
      buckets.set(key, { r, g, b, count: 1 })
    }
  }

  const seeds = [...buckets.values()]
    .sort((a, b) => b.count - a.count || a.r - b.r || a.g - b.g || a.b - b.b)
    .slice(0, k)
    .map((v) => ({ r: v.r / v.count, g: v.g / v.count, b: v.b / v.count }))
  if (seeds.length === 0) return [{ r: 200, g: 200, b: 200, weight: 1 }]

  let centroids = seeds
  for (let iter = 0; iter < 8; iter++) {
    const sums = centroids.map(() => ({ r: 0, g: 0, b: 0, n: 0 }))
    let count = 0
    for (let i = 0; i < total; i += stride) {
      const p = i * 4
      if ((pixels.data[p + 3] ?? 255) < 128) continue
      const r = pixels.data[p] ?? 0
      const g = pixels.data[p + 1] ?? 0
      const b = pixels.data[p + 2] ?? 0
      let best = 0
      let bestD = Number.POSITIVE_INFINITY
      for (let c = 0; c < centroids.length; c++) {
        const d = (r - centroids[c]!.r) ** 2 + (g - centroids[c]!.g) ** 2 + (b - centroids[c]!.b) ** 2
        if (d < bestD) {
          bestD = d
          best = c
        }
      }
      const s = sums[best]!
      s.r += r
      s.g += g
      s.b += b
      s.n += 1
      count += 1
    }
    if (count === 0) break
    centroids = sums.map((s, idx) =>
      s.n > 0 ? { r: s.r / s.n, g: s.g / s.n, b: s.b / s.n } : centroids[idx]!
    )
  }

  // 再统计一次最终簇权重 + 合并视觉近重复簇 → 3–5 个主色
  const weights = new Array<number>(centroids.length).fill(0)
  let counted = 0
  for (let i = 0; i < total; i += stride) {
    const p = i * 4
    if ((pixels.data[p + 3] ?? 255) < 128) continue
    const r = pixels.data[p] ?? 0
    const g = pixels.data[p + 1] ?? 0
    const b = pixels.data[p + 2] ?? 0
    let best = 0
    let bestD = Number.POSITIVE_INFINITY
    for (let c = 0; c < centroids.length; c++) {
      const d = (r - centroids[c]!.r) ** 2 + (g - centroids[c]!.g) ** 2 + (b - centroids[c]!.b) ** 2
      if (d < bestD) {
        bestD = d
        best = c
      }
    }
    weights[best]! += 1
    counted += 1
  }
  if (counted === 0) return [{ r: 200, g: 200, b: 200, weight: 1 }]

  const merged: Cluster[] = []
  for (let c = 0; c < centroids.length; c++) {
    const w = weights[c]! / counted
    if (w <= 0) continue
    const rgb = centroids[c]!
    const dup = merged.find(
      (m) => Math.hypot(m.r - rgb.r, m.g - rgb.g, m.b - rgb.b) < 12
    )
    if (dup) {
      const sum = dup.weight + w
      dup.r = (dup.r * dup.weight + rgb.r * w) / sum
      dup.g = (dup.g * dup.weight + rgb.g * w) / sum
      dup.b = (dup.b * dup.weight + rgb.b * w) / sum
      dup.weight = sum
    } else {
      merged.push({ ...rgb, weight: w })
    }
  }
  merged.sort((a, b) => b.weight - a.weight)
  return merged.slice(0, 5)
}

/** 从 RGBA 位图提取 3–5 主色 + 8 档色系权重 + 中性判定 */
export function extractDominantColorFromBitmap(pixels: RgbaPixels): DominantColorExtraction {
  const clusters = kMeans(pixels)
  const palette = clusters.map((c) => rgbToHex(c.r, c.g, c.b))
  const familyWeights = new Map<ColorFamily, number>()
  for (const c of clusters) {
    const fam = classifyRgbToFamily(c.r, c.g, c.b)
    familyWeights.set(fam, (familyWeights.get(fam) ?? 0) + c.weight)
  }
  const totalWeight = [...familyWeights.values()].reduce((a, b) => a + b, 0) || 1
  const families = [...familyWeights.entries()]
    .map(([family, weight]) => ({ family, weight: Math.round((weight / totalWeight) * 1000) / 1000 }))
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 3)

  // 低饱和 / 低彩度 → 中性提示，不硬凑某种色系
  let chroma = 0
  let count = 0
  const stride = Math.max(1, Math.floor(pixels.width * pixels.height / 1000))
  for (let i = 0; i < pixels.width * pixels.height; i += stride) {
    const p = i * 4
    if ((pixels.data[p + 3] ?? 255) < 128) continue
    const lab = rgbToLab(pixels.data[p] ?? 0, pixels.data[p + 1] ?? 0, pixels.data[p + 2] ?? 0)
    chroma += Math.hypot(lab.a, lab.b)
    count += 1
  }
  const meanChroma = count > 0 ? chroma / count : 0
  const neutral = meanChroma < 8
  return { palette, families, neutral }
}

/** 懒加载 electron.nativeImage（不 import 'electron'，node 侧单测可注入假实现） */
export function loadNativeImageFactory(): NativeImageFactory {
  const base = typeof __filename === 'string' ? __filename : path.join(process.cwd(), 'index.cjs')
  const electronModule = 'electron'
  const electron = createRequire(base)(electronModule) as { nativeImage?: NativeImageFactory }
  if (!electron || !electron.nativeImage) throw new Error('当前运行时未提供 electron.nativeImage')
  return electron.nativeImage
}

/** 从本地图片路径提取主色（224×224 统一口径） */
export function extractDominantColorFromPath(
  filePath: string,
  factory?: NativeImageFactory
): DominantColorExtraction {
  const img = (factory ?? loadNativeImageFactory()).createFromPath(filePath)
  if (!img || img.isEmpty()) throw new Error(`无法解码图片：${filePath}`)
  const scaled = img.resize({ width: DOMINANT_COLOR_INPUT_SIZE, height: DOMINANT_COLOR_INPUT_SIZE, quality: 'good' })
  return extractDominantColorFromBitmap(scaled.toBitmap())
}

/** 从参考图内存字节提取主色（buffer 上限由调用方校验） */
export function extractDominantColorFromBuffer(
  buffer: Uint8Array,
  factory?: NativeImageFactory
): DominantColorExtraction {
  if (buffer.length === 0) throw new Error('参考图为空')
  if (buffer.length > REFERENCE_MAX_BYTES) throw new Error(`参考图超过 ${REFERENCE_MAX_BYTES} B 上限`)
  const img = (factory ?? loadNativeImageFactory()).createFromBuffer(buffer)
  if (!img || img.isEmpty()) throw new Error('无法解码参考图')
  const scaled = img.resize({ width: DOMINANT_COLOR_INPUT_SIZE, height: DOMINANT_COLOR_INPUT_SIZE, quality: 'good' })
  return extractDominantColorFromBitmap(scaled.toBitmap())
}
