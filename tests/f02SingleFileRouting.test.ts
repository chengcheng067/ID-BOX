/**
 * V1.5 F02（TODO-14）：单文件分流由 `kindOfExt` 驱动（docs/75 §2 F02:125-145、docs/76 §7 T02:563）。
 *
 * 硬约束：
 * - 11 个问题扩展名逐个拖入成功、分类正确、零「不是压缩包」；
 * - `Object.keys(EXT_KIND)` 一致性遍历全绿；
 * - `IMAGE_FILE_EXTS`（材质球兜底取图白名单）逐字零改；
 * - `dropRoute.ts` 与 `tests/dropRoute.test.ts` 零改。
 */
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { DEFAULT_CONCURRENCY, IMAGE_IMPORT_EXTS, importPaths, type ImportDeps } from '../src/main/importer'
import { EXT_KIND, kindOfExt } from '../src/shared/classify'
import { IMAGE_FILE_EXTS } from '../src/shared/imageExts'
import type { Asset, ImportEvent } from '../src/shared/types'

const tmpRoots: string[] = []
afterEach(async () => {
  for (const d of tmpRoots.splice(0)) {
    await fs.rm(d, { recursive: true, force: true }).catch(() => {})
  }
})

async function tmpDir(): Promise<string> {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), 'idbox-f02-'))
  tmpRoots.push(d)
  return d
}

function makeDeps(libraryDir: string, events: ImportEvent[]): ImportDeps {
  return {
    libraryDir,
    sevenZipPath: null,
    archiveDisposal: 'keep',
    defaultSource: '本机',
    codepage: 'auto',
    timeoutMs: 60_000,
    maxBytesForJsFallback: 200 * 1024 * 1024,
    spaceSafetyFactor: 1.2,
    concurrency: DEFAULT_CONCURRENCY,
    ensureThumb: async (id, coverAbs) => (coverAbs ? `${id}-stub.jpg` : null),
    emit: (ev) => events.push(ev)
  }
}

const NOT_ARCHIVE = '不是压缩包'

/** 11 个问题扩展名：5 个贴图 + 6 个材质预设 */
const PROBLEM_TEXTURE_EXTS = ['psd', 'tga', 'svg', 'dds', 'jfif']
const PROBLEM_MATERIAL_EXTS = ['vismat', 'mat', 'mi', 'sbsar', 'ies', 'matlib']

describe('F02 · 11 个问题扩展名逐个单文件直导', () => {
  it('5 个贴图格式 → kind=texture、四段路径、cover 指向单文件、零「不是压缩包」', async () => {
    for (const ext of PROBLEM_TEXTURE_EXTS) {
      const root = await tmpDir()
      const lib = path.join(root, 'Library')
      await fs.mkdir(lib, { recursive: true })
      const name = `SampleTexture.${ext}`
      const src = path.join(root, name)
      await fs.writeFile(src, Buffer.from(`fake-${ext}-bytes`))

      const events: ImportEvent[] = []
      const assets = await importPaths([src], makeDeps(lib, events))
      expect(assets, ext).toHaveLength(1)
      const a: Asset = assets[0]!
      expect(a.kind, ext).toBe('texture')
      expect(a.name, ext).toBe('SampleTexture')
      expect(a.relFolder.split('/'), ext).toHaveLength(4)
      expect(a.relFolder.startsWith('材质/'), ext).toBe(true)
      expect(a.cover, ext).toBe(name)
      expect(a.coverSource, ext).toBe('named')
      expect(a.files[0]!.kind, ext).toBe('texture')
      expect(events.some((e) => e.status === 'error' && (e.message ?? '').includes(NOT_ARCHIVE)), ext).toBe(false)
      expect(IMAGE_IMPORT_EXTS.has(ext), ext).toBe(true)
    }
  })

  it('6 个材质预设格式 → kind=material、四段路径、中性占位封面、文案「已导入材质预设」', async () => {
    for (const ext of PROBLEM_MATERIAL_EXTS) {
      const root = await tmpDir()
      const lib = path.join(root, 'Library')
      await fs.mkdir(lib, { recursive: true })
      const name = `SampleMaterial.${ext}`
      const src = path.join(root, name)
      await fs.writeFile(src, Buffer.from(`fake-${ext}-bytes`))

      const events: ImportEvent[] = []
      const assets = await importPaths([src], makeDeps(lib, events))
      expect(assets, ext).toHaveLength(1)
      const a: Asset = assets[0]!
      expect(a.kind, ext).toBe('material')
      expect(a.name, ext).toBe('SampleMaterial')
      expect(a.relFolder.split('/'), ext).toHaveLength(4)
      expect(a.relFolder.startsWith('材质/'), ext).toBe(true)
      // 无通用预览 → 中性占位，不进 F01 视觉索引 / F06 聚类
      expect(a.cover, ext).toBeUndefined()
      expect(a.coverSource, ext).toBe('placeholder')
      expect(a.thumbStatus, ext).toBe('none')
      expect(a.files[0]!.kind, ext).toBe('material')
      const done = events.find((e) => e.status === 'done')
      expect(done?.message, ext).toBe('已导入材质预设')
      expect(events.some((e) => e.status === 'error' && (e.message ?? '').includes(NOT_ARCHIVE)), ext).toBe(false)
    }
  })
})

describe('F02 · 一致性、白名单与路由守卫', () => {
  it('遍历 Object.keys(EXT_KIND) 构造单文件最小用例，无一个落入「不是压缩包」兜底', async () => {
    for (const ext of Object.keys(EXT_KIND)) {
      const root = await tmpDir()
      const lib = path.join(root, 'Library')
      await fs.mkdir(lib, { recursive: true })
      const src = path.join(root, `kind-probe.${ext}`)
      await fs.writeFile(src, Buffer.from(`probe-${ext}`))

      const events: ImportEvent[] = []
      const assets = await importPaths([src], makeDeps(lib, events))
      expect(assets, ext).toHaveLength(1)
      expect(assets[0]!.kind, ext).toBe(kindOfExt(ext))
      expect(events.some((e) => e.status === 'error' && (e.message ?? '').includes(NOT_ARCHIVE)), ext).toBe(false)
    }
  })

  it('`IMAGE_FILE_EXTS` 逐字零改（材质球兜底取图白名单不能混进 psd/tga/dds）', () => {
    expect([...IMAGE_FILE_EXTS].sort()).toEqual(
      ['bmp', 'gif', 'jpeg', 'jpg', 'png', 'tif', 'tiff', 'webp'].sort()
    )
    for (const bad of ['psd', 'tga', 'svg', 'dds', 'jfif']) {
      expect(IMAGE_FILE_EXTS.has(bad)).toBe(false)
    }
  })

  it('未知扩展名才走压缩包判定并给出「不支持的单个文件格式」语义，不误报「不是压缩包」', async () => {
    const root = await tmpDir()
    const lib = path.join(root, 'Library')
    await fs.mkdir(lib, { recursive: true })
    const src = path.join(root, 'weird.zzzzunknown')
    await fs.writeFile(src, Buffer.from('not an archive'))

    const events: ImportEvent[] = []
    const assets = await importPaths([src], makeDeps(lib, events))
    expect(assets).toHaveLength(0)
    const err = events.find((e) => e.status === 'error')
    expect(err?.message ?? '').not.toContain(NOT_ARCHIVE)
  })
})
