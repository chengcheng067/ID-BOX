/**
 * F09 主色索引：`<userData>/color-index.json` 缓存（按 `thumbSalt` 标脏）+ 后台增量 + 暂停/续跑。
 *
 * 契约源：`docs/76 §4.3:220-223`、`§5.4:354-356`、`§7 T02:565`。
 *
 * - 输入统一 480px 缩略图 `<userData>/thumbs/<thumbFile>`，封面 salt 变化自动重算；
 * - 读不出来的封面计入 `skippedCount` 并跳过，绝不报错中断；
 * - 纯 JS 提取，零模型 / 零 ORT → L0 无扩展包时完整可用；
 * - 所有外部 IO 可注入，单测不依赖 Electron 与真用户目录。
 */

import fs from 'node:fs/promises'
import path from 'node:path'
import {
  extractDominantColorFromBuffer,
  extractDominantColorFromPath,
  REFERENCE_MAX_BYTES,
  type NativeImageFactory
} from './dominantColor'
import type { ColorExtractResult, DominantColorFeature } from '../../shared/visual'

export const COLOR_INDEX_FILE = 'color-index.json'

export interface ColorIndexFile {
  apiVersion: 1
  updatedAt: string
  entries: Record<string, DominantColorFeature>
  skippedCount: number
}

export interface ColorCoverInput {
  assetId: string
  thumbFile: string
  thumbSalt: string
}

export interface ColorIndexProgress {
  done: number
  total: number
  paused: boolean
}

export interface ColorIndexDeps {
  userDataDir: string
  thumbsDir?: string
  nativeImageFactory?: NativeImageFactory
  extractFromFile?: (absPath: string) => Promise<Omit<DominantColorFeature, 'thumbSalt' | 'updatedAt'>>
  onProgress?: (ev: ColorIndexProgress) => void
}

export function emptyColorIndex(): ColorIndexFile {
  return { apiVersion: 1, updatedAt: new Date().toISOString(), entries: {}, skippedCount: 0 }
}

export function colorIndexPath(userDataDir: string): string {
  return path.join(userDataDir, COLOR_INDEX_FILE)
}

/** 读取主色缓存；文件缺失/损坏一律返回空缓存（不污染启动） */
export async function loadColorIndex(userDataDir: string): Promise<ColorIndexFile> {
  try {
    const raw = JSON.parse(await fs.readFile(colorIndexPath(userDataDir), 'utf8')) as ColorIndexFile
    if (raw.apiVersion !== 1 || !raw.entries || typeof raw.entries !== 'object' || Array.isArray(raw.entries)) {
      return emptyColorIndex()
    }
    return {
      apiVersion: 1,
      updatedAt: typeof raw.updatedAt === 'string' ? raw.updatedAt : new Date().toISOString(),
      entries: raw.entries,
      skippedCount: Number.isFinite(raw.skippedCount) ? raw.skippedCount : 0
    }
  } catch {
    return emptyColorIndex()
  }
}

/** 原子写主色缓存（`.tmp` → `rename`） */
export async function saveColorIndex(userDataDir: string, cache: ColorIndexFile): Promise<void> {
  const dest = colorIndexPath(userDataDir)
  const tmp = `${dest}.tmp`
  await fs.writeFile(tmp, JSON.stringify(cache), 'utf8')
  await fs.rename(tmp, dest)
}

/** 参考图主色提取（file / buffer 两入口，坏图明确报错但不崩 UI） */
export async function extractReferenceColor(
  input: { source: 'file' | 'buffer'; path?: string; buffer?: Uint8Array },
  deps: Pick<ColorIndexDeps, 'nativeImageFactory'>
): Promise<ColorExtractResult> {
  try {
    const extraction =
      input?.source === 'buffer'
        ? extractDominantColorFromBuffer(input.buffer ?? new Uint8Array(), deps.nativeImageFactory)
        : input?.source === 'file'
          ? extractDominantColorFromPath(String(input.path ?? ''), deps.nativeImageFactory)
          : null
    if (!extraction) return { ok: false, error: '参考图入参无效' }
    return { ok: true, ...extraction }
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
}

/** 后台增量索引器（可按封面 salt 标脏、暂停/续跑、发进度） */
export class DominantColorIndex {
  private paused = false
  private cache: ColorIndexFile
  private readonly deps: ColorIndexDeps
  private readonly thumbsDir: string

  constructor(deps: ColorIndexDeps, initial?: ColorIndexFile) {
    this.deps = deps
    this.thumbsDir = deps.thumbsDir ?? path.join(deps.userDataDir, 'thumbs')
    this.cache = initial ?? emptyColorIndex()
  }

  getPaused(): boolean {
    return this.paused
  }

  setPaused(paused: boolean): void {
    this.paused = paused
    this.deps.onProgress?.({ done: 0, total: 0, paused: this.paused })
  }

  getCache(): { ok: true; entries: Record<string, DominantColorFeature>; indexedCount: number; skippedCount: number } {
    return {
      ok: true,
      entries: this.cache.entries,
      indexedCount: Object.keys(this.cache.entries).length,
      skippedCount: this.cache.skippedCount
    }
  }

  /** 增量补齐 / 标脏重算；返回更新后的条目数 */
  async ensureCache(covers: readonly ColorCoverInput[]): Promise<{ done: number; skipped: number; paused: boolean }> {
    let done = 0
    let skipped = 0
    const extract = this.deps.extractFromFile ?? ((abs: string) => {
      const ex = extractDominantColorFromPath(abs, this.deps.nativeImageFactory)
      return Promise.resolve(ex)
    })

    for (const cover of covers) {
      if (this.paused) break
      const existing = this.cache.entries[cover.assetId]
      if (existing && existing.thumbSalt === cover.thumbSalt) {
        done += 1
        continue
      }
      const abs = path.join(this.thumbsDir, cover.thumbFile)
      try {
        if (path.basename(cover.thumbFile) !== cover.thumbFile) throw new Error('非法缩略图名')
        const ex = await extract(abs)
        if (!ex.palette.length) throw new Error('未提取到主色')
        this.cache.entries[cover.assetId] = {
          thumbSalt: cover.thumbSalt,
          palette: ex.palette,
          families: ex.families,
          neutral: ex.neutral,
          updatedAt: new Date().toISOString()
        }
        done += 1
      } catch {
        skipped += 1
        this.cache.skippedCount += 1
      }
      this.deps.onProgress?.({ done, total: covers.length, paused: this.paused })
    }

    this.cache.updatedAt = new Date().toISOString()
    await saveColorIndex(this.deps.userDataDir, this.cache).catch(() => {})
    return { done, skipped, paused: this.paused }
  }
}

/** 从 `<userData>/color-index.json` 构造索引器的便捷入口 */
export async function createDominantColorIndex(
  deps: ColorIndexDeps
): Promise<DominantColorIndex> {
  const cache = await loadColorIndex(deps.userDataDir)
  return new DominantColorIndex(deps, cache)
}

export { REFERENCE_MAX_BYTES }
