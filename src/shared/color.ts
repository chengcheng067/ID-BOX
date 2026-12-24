/**
 * F09 主色纯数学（零 Node / electron 依赖）：sRGB → CIE L*a*b*、Lab 距离、8 档色系原型。
 *
 * 放在 `shared/` 使 `main/color/dominantColor.ts` 与 `renderer/logic/colorFilter.ts`
 * 共用同一套色系定义，又不会把 `node:path` / `node:module` 带进渲染进程打包。
 */
import type { ColorFamily } from './visual'

export const COLOR_FAMILY_PROTOTYPE_HEX: Record<ColorFamily, string> = {
  'warm-wood': '#A9764B',
  cream: '#EFE6D5',
  'morandi-gray': '#A8A6A0',
  'deep-brown': '#4A3224',
  black: '#1E1E20',
  red: '#B24C42',
  blue: '#4E6E99',
  green: '#5E7A59'
}

export const ALL_COLOR_FAMILIES: readonly ColorFamily[] = [
  'warm-wood',
  'cream',
  'morandi-gray',
  'deep-brown',
  'black',
  'red',
  'blue',
  'green'
]

export interface Lab {
  L: number
  a: number
  b: number
}

function srgbToLinear(c: number): number {
  const v = c / 255
  return v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4
}

/** sRGB (0..255) → CIE L*a*b*（D65） */
export function rgbToLab(r: number, g: number, b: number): Lab {
  const rl = srgbToLinear(r)
  const gl = srgbToLinear(g)
  const bl = srgbToLinear(b)
  const x = (rl * 0.4124564 + gl * 0.3575761 + bl * 0.1804375) / 0.95047
  const y = rl * 0.2126729 + gl * 0.7151522 + bl * 0.0721750
  const z = (rl * 0.0193339 + gl * 0.1191920 + bl * 0.9503041) / 1.08883
  const f = (t: number): number => (t > 0.008856 ? Math.cbrt(t) : 7.787 * t + 16 / 116)
  const fx = f(x)
  const fy = f(y)
  const fz = f(z)
  return { L: 116 * fy - 16, a: 500 * (fx - fy), b: 200 * (fy - fz) }
}

/** CIE76 Lab 距离 */
export function labDistance(p: Lab, q: Lab): number {
  return Math.hypot(p.L - q.L, p.a - q.a, p.b - q.b)
}

function hexToRgb(hex: string): [number, number, number] {
  const n = Number.parseInt(hex.slice(1), 16)
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255]
}

export const FAMILY_PROTOTYPE_LAB: Record<ColorFamily, Lab> = Object.fromEntries(
  ALL_COLOR_FAMILIES.map((k) => [k, rgbToLab(...hexToRgb(COLOR_FAMILY_PROTOTYPE_HEX[k]))])
) as Record<ColorFamily, Lab>

export function familyPrototypeLab(family: ColorFamily): Lab {
  return FAMILY_PROTOTYPE_LAB[family]
}

/** 单个 RGB → 最近色系（Lab 距离 + 黑色/中性灰保守判定） */
export function classifyRgbToFamily(r: number, g: number, b: number): ColorFamily {
  const lab = rgbToLab(r, g, b)
  if (lab.L < 18) return 'black'
  let best: ColorFamily = 'morandi-gray'
  let bestD = Number.POSITIVE_INFINITY
  for (const family of ALL_COLOR_FAMILIES) {
    const d = labDistance(lab, FAMILY_PROTOTYPE_LAB[family])
    if (d < bestD) {
      bestD = d
      best = family
    }
  }
  return best
}
