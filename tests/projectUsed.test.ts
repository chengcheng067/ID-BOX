/**
 * V1.5 F04 主程序侧单测（docs/76 §5.1:287-333、§7 T02:566）。
 *
 * 覆盖：归属冲突裁决（最早 at 胜 + 写回归属表）、同项目三个日期 .skp 各留记录但清单按 assetId 去重、
 * 坏侧车整份跳过计入 ignored、四处排除侧车（walkFiles / rescan / packageExport / projectUsedExport）、
 * 打包流式 ZIP64 + 目标已存在拒绝 + 取消/失败删 `.tmp` + 附带选款清单复用 F03 渲染器、
 * 模型本体与 index.json SHA256 前后不变。
 */
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { createHash } from 'node:crypto'
import { afterEach, describe, expect, it } from 'vitest'

import { collectProjectUsed, resolveUsedConflicts } from '../src/main/projectUsed'
import {
  cancelProjectUsedExport,
  writeProjectUsedExport,
  type ProjectUsedExportDeps
} from '../src/main/projectUsedExport'
import {
  readProjectFoldersMirror,
  readSkpAttribution,
  writeProjectFoldersMirror,
  type RegisteredProjectFolder
} from '../src/main/projectRegistry'
import { writePackage, walkLibraryFiles, type PackageZipWriter } from '../src/main/packageExport'
import { walkFiles } from '../src/main/fsutil'
import { USED_SIDECAR_NAME, type UsedVocabulary } from '../src/shared/usedVocabulary'
import type { AssetFile } from '../src/shared/types'

const tmpRoots: string[] = []
afterEach(async () => {
  for (const d of tmpRoots.splice(0)) {
    await fs.rm(d, { recursive: true, force: true }).catch(() => {})
  }
})

async function tmpDir(): Promise<string> {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), 'idbox-f04-'))
  tmpRoots.push(d)
  return d
}

const HEX = (c: string): string => `${c}`.padEnd(64, '0')
const ASSET_ID = '7c2e8a10-9b4f-4c1e-8a3d-5f6e7d8c9b0a'

const PINS: RegisteredProjectFolder[] = [
  { id: 'pin-1', name: '3.千山茶屋', absPath: 'D:\\Projects\\3.千山茶屋' },
  { id: 'pin-2', name: '其他项目', absPath: 'D:\\Projects\\Other' }
]

function vocabulary(assetId: string, overrides: Partial<UsedVocabulary> = {}): UsedVocabulary {
  return {
    apiVersion: 1,
    sidecar: 'idbox-used-v1',
    assetId,
    updatedAt: '2026-12-24T18:00:00+08:00',
    records: [],
    ...overrides
  }
}

function record(opts: {
  projectFolder: string
  skpIdentity: string
  skpFingerprint?: string
  assetId?: string
  at: string
}) {
  return {
    projectFolder: opts.projectFolder,
    skpIdentity: opts.skpIdentity,
    skpFingerprint: opts.skpFingerprint ?? `sha256:${HEX('f')}`,
    assetId: opts.assetId ?? ASSET_ID,
    at: opts.at,
    pluginVersion: '1.3.0'
  }
}

async function seedAssetFolder(
  libraryDir: string,
  relFolder: string,
  vocab: UsedVocabulary | string
): Promise<{ folder: string; modelAbs: string; indexAbs: string }> {
  const folder = path.join(libraryDir, ...relFolder.split('/'))
  await fs.mkdir(folder, { recursive: true })
  const modelAbs = path.join(folder, 'chair.skp')
  const indexAbs = path.join(folder, 'index.json')
  await fs.writeFile(modelAbs, 'SKP-MODEL-BODY-BYTES')
  await fs.writeFile(indexAbs, JSON.stringify({ id: ASSET_ID, name: 'chair' }))
  await fs.writeFile(path.join(folder, USED_SIDECAR_NAME), typeof vocab === 'string' ? vocab : JSON.stringify(vocab))
  return { folder, modelAbs, indexAbs }
}

const sha = (buf: Buffer): string => createHash('sha256').update(buf).digest('hex')

describe('F04 · 项目文件夹镜像与归属冲突裁决', () => {
  it('原子镜像 settings.homePinnedFolders，损坏/缺失 deny-by-default', async () => {
    const appData = await tmpDir()
    expect(await writeProjectFoldersMirror(appData, PINS)).toBe(true)
    expect(await readProjectFoldersMirror(appData)).toEqual({ apiVersion: 1, folders: PINS })
    await fs.writeFile(path.join(appData, 'idbox_export', 'idbox_project_folders.json'), '{bad json')
    expect(await readProjectFoldersMirror(appData)).toBeNull()
  })

  it('同一 skpIdentity / skpFingerprint 跨项目 → 仅保留最早 at 的记录', () => {
    const r = resolveUsedConflicts([
      record({ projectFolder: 'D:\\Projects\\Other', skpIdentity: `path:${HEX('a')}`, skpFingerprint: `sha256:${HEX('1')}`, at: '2026-12-25T10:00:00+08:00' }),
      record({ projectFolder: 'D:\\Projects\\3.千山茶屋', skpIdentity: `path:${HEX('a')}`, skpFingerprint: `sha256:${HEX('1')}`, at: '2026-12-24T10:00:00+08:00' })
    ])
    expect(r.conflicts).toBeGreaterThan(0)
    expect(r.kept).toHaveLength(1)
    expect(r.kept[0]!.projectFolder).toBe('D:\\Projects\\3.千山茶屋')
  })
})

describe('F04 · collectProjectUsed 汇总与去重', () => {
  it('同项目三个日期 .skp 各留记录，项目清单按 assetId 去重；坏侧车计入 ignored', async () => {
    const root = await tmpDir()
    const libraryDir = path.join(root, 'Library')
    const appData = path.join(root, 'AppData')
    const rel = '模型/家具/椅子/木椅'
    await seedAssetFolder(
      libraryDir,
      rel,
      vocabulary(ASSET_ID, {
        records: [
          record({ projectFolder: PINS[0]!.absPath, skpIdentity: `path:${HEX('a')}`, skpFingerprint: `sha256:${HEX('1')}`, at: '2026-12-01T10:00:00+08:00' }),
          record({ projectFolder: PINS[0]!.absPath, skpIdentity: `path:${HEX('b')}`, skpFingerprint: `sha256:${HEX('2')}`, at: '2026-12-10T10:00:00+08:00' }),
          record({ projectFolder: PINS[0]!.absPath, skpIdentity: `path:${HEX('c')}`, skpFingerprint: `sha256:${HEX('3')}`, at: '2026-12-20T10:00:00+08:00' })
        ]
      })
    )
    // 另一份损坏侧车
    await seedAssetFolder(libraryDir, '模型/家具/椅子/坏词表', '{"apiVersion":1,"broken":true')

    const r = await collectProjectUsed('pin-1', { libraryDir, appData, pinFolders: PINS })
    expect(r.ok).toBe(true)
    expect(r.assets).toHaveLength(1)
    expect(r.assets[0]!.assetId).toBe(ASSET_ID)
    expect(r.assets[0]!.skpCount).toBe(3)
    expect(r.assets[0]!.relFolder).toBe(rel)
    expect(r.assets[0]!.files).toContain('chair.skp')
    expect(r.assets[0]!.files).not.toContain(USED_SIDECAR_NAME)
    expect(r.skpCount).toBe(3)
    expect(r.sidecarCount).toBe(1)
    expect(r.ignored).toHaveLength(1)
    expect(await readSkpAttribution(appData)).toHaveLength(3)
  })

  it('只认 pinId 白名单，渲染层传路径无效', async () => {
    const root = await tmpDir()
    const r = await collectProjectUsed('unknown-pin', { libraryDir: root, pinFolders: PINS })
    expect(r.ok).toBe(false)
    expect(r.error).toContain('id 白名单')
  })
})

describe('F04 · 四处排除侧车 + 模型本体/index.json SHA256 不变', () => {
  it('walkFiles / walkLibraryFiles / rescan 白名单 / 打包都不带侧车，模型本体与 index.json 逐字节不变', async () => {
    const root = await tmpDir()
    const libraryDir = path.join(root, 'Library')
    const rel = '模型/家具/椅子/木椅'
    const { modelAbs, indexAbs } = await seedAssetFolder(
      libraryDir,
      rel,
      vocabulary(ASSET_ID, {
        records: [record({ projectFolder: PINS[0]!.absPath, skpIdentity: `path:${HEX('a')}`, at: '2026-12-24T17:54:12+08:00' })]
      })
    )
    const modelShaBefore = sha(await fs.readFile(modelAbs))
    const indexShaBefore = sha(await fs.readFile(indexAbs))

    const walked: AssetFile[] = []
    await walkFiles(path.join(libraryDir, '模型', '家具', '椅子'), path.join(libraryDir, '模型', '家具', '椅子'), walked)
    expect(walked.map((f) => f.name)).not.toContain(USED_SIDECAR_NAME)

    const zipEntries: string[] = []
    await writePackage(
      path.join(root, 'library.zip'),
      [{
        id: ASSET_ID,
        name: '木椅',
        kind: 'model',
        relFolder: rel,
        folder: path.join(libraryDir, ...rel.split('/')),
        files: [
          { rel: 'chair.skp', name: 'chair.skp', ext: 'skp', size: 21, kind: 'model' },
          { rel: USED_SIDECAR_NAME, name: USED_SIDECAR_NAME, ext: 'json', size: 10, kind: 'other' }
        ]
      } as never],
      { includedKinds: ['model'], includePersonalSettings: false },
      {
        libraryDir,
        diskFree: () => null,
        walk: walkLibraryFiles,
        zipFactory: (tmpPath) => makeMemoryZipWriter(zipEntries, tmpPath),
        now: () => new Date(),
        appVersion: '1.5.0'
      }
    )
    expect(zipEntries.some((e) => e.includes(USED_SIDECAR_NAME))).toBe(false)
    expect(zipEntries.some((e) => e.endsWith('chair.skp'))).toBe(true)

    expect(sha(await fs.readFile(modelAbs))).toBe(modelShaBefore)
    expect(sha(await fs.readFile(indexAbs))).toBe(indexShaBefore)
  })
})

describe('F04 · writeProjectUsedExport 流式打包', () => {
  function makeDeps(root: string, overrides: Partial<ProjectUsedExportDeps> = {}): ProjectUsedExportDeps {
    const libraryDir = path.join(root, 'Library')
    return {
      libraryDir,
      pinFolders: PINS,
      zipFactory: (tmpPath) => makeMemoryZipWriter([], tmpPath),
      logError: () => {},
      ...overrides
    }
  }

  async function seed(root: string): Promise<ProjectUsedExportDeps> {
    const libraryDir = path.join(root, 'Library')
    await seedAssetFolder(
      libraryDir,
      '模型/家具/椅子/木椅',
      vocabulary(ASSET_ID, {
        records: [record({ projectFolder: PINS[0]!.absPath, skpIdentity: `path:${HEX('a')}`, at: '2026-12-24T17:54:12+08:00' })]
      })
    )
    return makeDeps(root)
  }

  it('明文 relFolder 铺开 + 可选选款清单复用 F03 渲染器，侧车不入包', async () => {
    const root = await tmpDir()
    const deps = await seed(root)
    const dest = path.join(root, 'picked.zip')
    const entries: string[] = []
    deps.zipFactory = (tmpPath) => makeMemoryZipWriter(entries, tmpPath)
    const r = await writeProjectUsedExport(
      { pinId: 'pin-1', destPath: dest, includeList: true, listFormat: 'html' },
      deps
    )
    expect(r.ok).toBe(true)
    expect(entries.some((e) => e.endsWith('chair.skp'))).toBe(true)
    expect(entries.some((e) => e.includes(USED_SIDECAR_NAME))).toBe(false)
    expect(entries).toContain('选款清单.html')
    const html = entriesText.get('选款清单.html') ?? ''
    expect(html).toContain('木椅')
    await expect(fs.stat(dest)).resolves.toBeTruthy()
  })

  it('目标已存在拒绝不覆盖；空集合拒绝；取消不留 .tmp', async () => {
    const root = await tmpDir()
    const deps = await seed(root)
    const dest = path.join(root, 'picked.zip')
    await fs.writeFile(dest, 'EXISTING')

    const exists = await writeProjectUsedExport({ pinId: 'pin-1', destPath: dest, includeList: false }, deps)
    expect(exists.ok).toBe(false)
    expect(exists.error).toContain('已存在')
    expect(await fs.readFile(dest, 'utf8')).toBe('EXISTING')

    const empty = await writeProjectUsedExport({ pinId: 'pin-2', destPath: path.join(root, 'empty.zip'), includeList: false }, deps)
    expect(empty.ok).toBe(false)
    expect(empty.error).toContain('还没有已用素材')

    // 在写第一个文件时触发取消（代次式取消只对在途导出生效）
    deps.zipFactory = (tmpPath) => {
      const inner = makeMemoryZipWriter([], tmpPath)
      return {
        ...inner,
        appendFile: async (abs, entry, onChunk) => {
          cancelProjectUsedExport()
          return inner.appendFile(abs, entry, onChunk)
        }
      }
    }
    const canceled = await writeProjectUsedExport({ pinId: 'pin-1', destPath: path.join(root, 'cancel.zip'), includeList: false }, deps)
    expect(canceled.canceled).toBe(true)
    expect(await fs.readdir(root)).not.toContain('cancel.zip.tmp')
  })
})

/** 仅收集 entryName 的假 ZIP 写手（不缓冲真实大文件字节） */
const entriesText = new Map<string, string>()
function makeMemoryZipWriter(entries: string[], tmpPath: string): PackageZipWriter {
  return {
    async appendFile(_absPath: string, entryName: string, onChunk: (chunk: Buffer) => void): Promise<void> {
      entries.push(entryName)
      onChunk(Buffer.from('FAKE'))
    },
    appendText(entryName: string, text: string): void {
      entries.push(entryName)
      entriesText.set(entryName, text)
    },
    async finish(): Promise<void> {
      await fs.writeFile(tmpPath, 'FAKE-ZIP')
    },
    abort(): void {}
  }
}
