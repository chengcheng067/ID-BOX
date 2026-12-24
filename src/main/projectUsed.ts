/**
 * F04 项目已用素材汇总：遍历四层资产文件夹读 `.idbox-used.json`、全局归属冲突裁决、
 * 按 `projectFolder` 汇总并按 `assetId` 去重，生成预览清单。
 *
 * 契约源：`docs/76 §4.2:210`、`§5.1:287-333`、`§6.1:395-400`、`§7 T02:566`。
 *
 * ## 纪律
 *
 * - 只传 `pinId`：主程序从 `settings.homePinnedFolders` 按 id 白名单解析 `projectFolder`，
 *   **不放宽 0.9.2 的 id 白名单守卫**；
 * - 读侧整份跳过损坏 / 字段缺失 / 超 1 MiB 的侧车并计入 `ignored`（`parseUsedVocabularyText`）；
 * - 全局冲突裁决：同一 `skpIdentity` 或 `skpFingerprint` 出现在多个 `projectFolder` 时
 *   仅保留 `at` 最早的一条并写回 `idbox_skp_attribution.json`；
 * - 预览清单按 `assetId` 去重（同一素材在一个项目的三个日期 `.skp` 里只出现一次）；
 * - 侧车自身通过 `isUsedSidecar` 排除，绝不出现在导出文件列表里。
 */

import fs from 'node:fs/promises'
import type { Dirent } from 'node:fs'
import path from 'node:path'
import { isUsedSidecar, parseUsedVocabularyText, USED_SIDECAR_NAME, type UsedVocabularyRecord } from '../shared/usedVocabulary'
import { kindOfExt } from '../shared/classify'
import { writeSkpAttribution } from './projectRegistry'
import type { RegisteredProjectFolder } from './projectRegistry'

export interface ProjectUsedAsset {
  assetId: string
  name: string
  /** 相对库根的 posix 四段路径 */
  relFolder: string
  /** 大类（由主文件扩展名派生，仅用于展示） */
  kind: string
  /** 主文件扩展名 */
  format: string
  /** 资产文件夹内文件字节总和 */
  size: number
  /** 资产文件夹内要落盘的文件名（已排除侧车 / .tmp / 隐藏文件） */
  files: string[]
  /** 本项目里用过该素材的独立 .skp 数 */
  skpCount: number
  /** 最早使用时间 */
  usedAt: string
}

export interface IgnoredSidecar {
  file: string
  reason: string
}

export interface ProjectUsedCollectResult {
  ok: boolean
  projectFolder?: string
  assets: ProjectUsedAsset[]
  skpCount: number
  sidecarCount: number
  ignored: IgnoredSidecar[]
  conflicts: number
  error?: string
}

export interface ProjectUsedDeps {
  libraryDir: string
  /** `%APPDATA%` 路径；提供时写回只读 skp 归属表 */
  appData?: string
  /** 主程序按 pinId 白名单解析出的钉选文件夹（调用方传入，绝不信渲染层路径） */
  pinFolders?: readonly RegisteredProjectFolder[]
  logWarn?: (message: string, context?: unknown) => void
}

const SKIP_DIRS = new Set(['.trash', '.idbox', '.staging'])

/** 归一化项目路径用于归属比对（大小写/斜杠） */
export function normalizeProjectPath(p: string): string {
  const s = String(p ?? '').trim().replace(/\\/g, '/').replace(/\/+$/, '')
  return process.platform === 'win32' ? s.toLowerCase() : s
}

/**
 * 全局归属冲突裁决：同一 `skpIdentity` 或 `skpFingerprint` 出现在多个 `projectFolder`
 * ⇒ 仅保留 `at` 最早的一条。返回保留记录与冲突次数。
 */
export function resolveUsedConflicts(
  records: readonly UsedVocabularyRecord[]
): { kept: UsedVocabularyRecord[]; conflicts: number } {
  const byId = new Map<string, UsedVocabularyRecord[]>()
  const byFingerprint = new Map<string, UsedVocabularyRecord[]>()
  for (const r of records) {
    const a = byId.get(r.skpIdentity) ?? []
    a.push(r)
    byId.set(r.skpIdentity, a)
    const fp = byFingerprint.get(r.skpFingerprint) ?? []
    fp.push(r)
    byFingerprint.set(r.skpFingerprint, fp)
  }

  const losers = new Set<UsedVocabularyRecord>()
  let conflicts = 0
  const groups = [...byId.values(), ...byFingerprint.values()]
  for (const group of groups) {
    const folders = new Set(group.map((r) => normalizeProjectPath(r.projectFolder)))
    if (folders.size <= 1) continue
    conflicts += 1
    const winner = [...group].sort((a, b) => a.at.localeCompare(b.at) || a.assetId.localeCompare(b.assetId))[0]!
    for (const r of group) if (r !== winner) losers.add(r)
  }
  return { kept: records.filter((r) => !losers.has(r)), conflicts }
}

/** 递归找全库侧车（跳过 `.trash` / `.idbox` / `.staging` 与点开头目录） */
async function findSidecars(root: string, relBase = ''): Promise<string[]> {
  const out: string[] = []
  let entries: Dirent[]
  try {
    entries = await fs.readdir(root, { withFileTypes: true })
  } catch {
    return out
  }
  for (const e of entries) {
    const abs = path.join(root, e.name)
    const rel = relBase ? `${relBase}/${e.name}` : e.name
    if (e.isDirectory()) {
      if (e.name.startsWith('.') || SKIP_DIRS.has(e.name)) continue
      out.push(...(await findSidecars(abs, rel)))
    } else if (e.isFile() && isUsedSidecar(e.name)) {
      out.push(abs)
    }
  }
  return out
}

/** 列出资产文件夹里要打包的文件名（排除侧车 / .tmp / 隐藏文件） */
export async function listAssetFolderFiles(folderAbs: string): Promise<string[]> {
  try {
    const entries = await fs.readdir(folderAbs, { withFileTypes: true })
    return entries
      .filter((e) => e.isFile() && !isUsedSidecar(e.name) && !e.name.endsWith('.tmp') && !e.name.startsWith('.'))
      .map((e) => e.name)
      .sort()
  } catch {
    return []
  }
}

/**
 * 汇总某个钉选项目的已用素材（按 `assetId` 去重）。
 * 永不抛：任何 IO / 解析异常都收口为 `{ok:false, error}`。
 */
export async function collectProjectUsed(
  pinId: string,
  deps: ProjectUsedDeps
): Promise<ProjectUsedCollectResult> {
  const base: ProjectUsedCollectResult = {
    ok: false,
    assets: [],
    skpCount: 0,
    sidecarCount: 0,
    ignored: [],
    conflicts: 0
  }
  try {
    const pin = (deps.pinFolders ?? []).find((f) => f && f.id === pinId)
    if (!pin || !pin.absPath) return { ...base, error: '未找到该钉选项目（id 白名单拒绝）' }
    const target = normalizeProjectPath(pin.absPath)
    const sidecars = await findSidecars(deps.libraryDir)
    const allRecords: UsedVocabularyRecord[] = []
    const sidecarByRecord = new Map<UsedVocabularyRecord, string>()

    for (const sidecarAbs of sidecars) {
      const relSidecar = path.relative(deps.libraryDir, sidecarAbs).split(path.sep).join('/')
      let text: string
      try {
        text = await fs.readFile(sidecarAbs, 'utf8')
      } catch (err) {
        base.ignored.push({ file: relSidecar, reason: err instanceof Error ? err.message : String(err) })
        continue
      }
      const parsed = parseUsedVocabularyText(text)
      if (!parsed.ok) {
        base.ignored.push({ file: relSidecar, reason: parsed.reason })
        continue
      }
      base.sidecarCount += 1
      for (const r of parsed.vocabulary.records) {
        allRecords.push(r)
        sidecarByRecord.set(r, path.dirname(sidecarAbs))
      }
    }

    const { kept, conflicts } = resolveUsedConflicts(allRecords)
    base.conflicts = conflicts
    // 每次汇总后写回只读归属表（docs/76 §6.1:376），供插件侧拒绝另存/复制双重归属
    if (deps.appData && kept.length > 0) {
      const entries = kept.map((r) => ({
        skpIdentity: r.skpIdentity,
        skpFingerprint: r.skpFingerprint,
        projectFolder: r.projectFolder,
        at: r.at
      }))
      await writeSkpAttribution(deps.appData, entries).catch(() => {})
    }
    if (conflicts > 0) {
      deps.logWarn?.('projectUsed:conflict-resolved', { conflicts, kept: kept.length })
    }

    // 按目标项目筛选 + 按 assetId 去重（同素材多个日期 .skp 各留记录但清单只出现一次）
    const perAsset = new Map<string, { records: UsedVocabularyRecord[]; folderAbs: string }>()
    const skpIds = new Set<string>()
    for (const r of kept) {
      if (normalizeProjectPath(r.projectFolder) !== target) continue
      skpIds.add(r.skpIdentity)
      const folderAbs = sidecarByRecord.get(r)
      if (!folderAbs) continue
      const prev = perAsset.get(r.assetId)
      if (prev) prev.records.push(r)
      else perAsset.set(r.assetId, { records: [r], folderAbs })
    }

    const assets: ProjectUsedAsset[] = []
    for (const [assetId, { records, folderAbs }] of perAsset) {
      const relFolder = path.relative(deps.libraryDir, folderAbs).split(path.sep).join('/')
      const files = await listAssetFolderFiles(folderAbs)
      const primary = files.find((f) => kindOfExt(path.extname(f).slice(1)) !== 'other') ?? files[0] ?? ''
      let size = 0
      for (const f of files) {
        const st = await fs.stat(path.join(folderAbs, f)).catch(() => null)
        if (st?.isFile()) size += st.size
      }
      assets.push({
        assetId,
        name: path.basename(folderAbs),
        relFolder,
        kind: kindOfExt(path.extname(primary).slice(1)),
        format: path.extname(primary).slice(1).toLowerCase(),
        size,
        files,
        skpCount: new Set(records.map((r) => r.skpIdentity)).size,
        usedAt: records.map((r) => r.at).sort()[0] ?? ''
      })
    }
    assets.sort((a, b) => a.usedAt.localeCompare(b.usedAt) || a.name.localeCompare(b.name, 'zh-CN'))
    return {
      ...base,
      ok: true,
      projectFolder: pin.absPath,
      assets,
      skpCount: skpIds.size
    }
  } catch (err) {
    return { ...base, error: err instanceof Error ? err.message : String(err) }
  }
}

export { USED_SIDECAR_NAME }
