/**
 * F04 项目已用素材打包：流式 ZIP64 单文件「明文 relFolder 目录 + 可选选款清单」。
 *
 * 契约源：`docs/76 §4.2:212-214`、`§6.1:401-405`、`§7 T02:566`；`docs/75 §2 F04:192,210`。
 *
 * ## 硬约束
 *
 * - 复用 `createArchiverZipWriter`（`store:true` + `forceZip64`），逐文件流式追加，不整包进内存；
 * - 目标已存在**拒绝不覆盖**；中途失败 / 取消删 `.tmp`，绝不留半包；
 * - 附带选款清单直接调 F03 的 `shared/selectionList.ts` 渲染器，不写第二套模板；
 * - 侧车 `.idbox-used.json` 绝不入包（白名单只取 `asset.files`，且再次过 `isUsedSidecar`）；
 * - 失败日志含 `destPath` 与真实 `reason`（§1 红线 5）。
 */

import fs from 'node:fs/promises'
import path from 'node:path'
import { createArchiverZipWriter, type PackageZipWriter } from './packageExport'
import { logError } from './logger'
import { collectProjectUsed, type ProjectUsedCollectResult, type ProjectUsedDeps } from './projectUsed'
import { isUsedSidecar } from '../shared/usedVocabulary'
import {
  renderSelectionListCsv,
  renderSelectionListHtml,
  type SelectionListItem,
  type SelectionListFieldKey
} from '../shared/selectionList'
import type { PackageExportProgressEvent } from '../shared/ipc'

export interface ProjectUsedExportInput {
  pinId: string
  destPath: string
  includeList: boolean
  listFormat?: 'html' | 'csv'
  listTitle?: string
}

export interface ProjectUsedExportResult {
  ok: boolean
  canceled?: boolean
  writtenFiles?: number
  bytes?: number
  error?: string
}

export interface ProjectUsedExportDeps {
  libraryDir: string
  appData?: string
  pinFolders?: ProjectUsedDeps['pinFolders']
  collect?: (pinId: string) => Promise<ProjectUsedCollectResult>
  zipFactory?: (tmpPath: string) => PackageZipWriter
  onProgress?: (ev: PackageExportProgressEvent) => void
  logError?: (message: string, err?: unknown, context?: Record<string, unknown>) => void
}

/** 代次式取消（与 `packageExport.ts` 同款：只置计数，正在写的那一个收尾后删 .tmp） */
let projectUsedExportCancelGen = 0

export function cancelProjectUsedExport(): void {
  projectUsedExportCancelGen += 1
}

export function currentProjectUsedExportGen(): number {
  return projectUsedExportCancelGen
}

class ProjectUsedCanceledError extends Error {
  constructor() {
    super('已取消导出')
    this.name = 'ProjectUsedCanceledError'
  }
}

/** 构建 F03 选款清单条目（供打包附带清单复用同一渲染器） */
export function buildProjectUsedListItems(collected: ProjectUsedCollectResult): SelectionListItem[] {
  return collected.assets.map((a) => ({
    assetId: a.assetId,
    name: a.name,
    category1: a.relFolder.split('/')[1] ?? '',
    category2: a.relFolder.split('/')[2] ?? '',
    format: a.format,
    dimensions: '',
    relFolder: a.relFolder,
    note: ''
  }))
}

/** 流式写包；永不 reject，失败收口 `{ok:false, error}`。 */
export async function writeProjectUsedExport(
  input: ProjectUsedExportInput,
  deps: ProjectUsedExportDeps
): Promise<ProjectUsedExportResult> {
  const myGen = projectUsedExportCancelGen
  const destPath = typeof input?.destPath === 'string' ? input.destPath : ''
  const tmpPath = `${destPath}.tmp`
  let writer: PackageZipWriter | null = null
  const fail = (message: string, err?: unknown): ProjectUsedExportResult => {
    ;(deps.logError ?? logError)('projectUsed:export-failed', err ?? new Error(message), { destPath })
    return { ok: false, error: message }
  }

  try {
    if (!destPath) return fail('导出路径无效')
    // 目标已存在拒绝不覆盖（先于建 .tmp）
    if (await fs.stat(destPath).then(() => true).catch(() => false)) {
      return fail('目标文件已存在，拒绝覆盖')
    }

    const collected = await (deps.collect ?? ((pinId: string) =>
      collectProjectUsed(pinId, {
        libraryDir: deps.libraryDir,
        appData: deps.appData,
        pinFolders: deps.pinFolders
      })
    ))(input.pinId)
    if (!collected.ok) return fail(collected.error ?? '汇总项目已用素材失败')
    if (collected.assets.length === 0) return fail('该项目还没有已用素材，入口已禁用')

    writer = (deps.zipFactory ?? createArchiverZipWriter)(tmpPath)
    const files: Array<{ abs: string; entry: string }> = []
    for (const a of collected.assets) {
      const folderAbs = path.resolve(deps.libraryDir, a.relFolder)
      for (const name of a.files) {
        if (isUsedSidecar(name) || name.endsWith('.tmp') || name.startsWith('.')) continue
        const abs = path.resolve(folderAbs, name)
        if (!abs.startsWith(folderAbs + path.sep)) continue
        files.push({ abs, entry: `${a.relFolder}/${name}` })
      }
    }
    if (input.includeList) {
      const ext = input.listFormat === 'csv' ? 'csv' : 'html'
      const title = input.listTitle || '本项目已用素材清单'
      const items = buildProjectUsedListItems(collected)
      const fields: SelectionListFieldKey[] = ['cover', 'name', 'category1', 'category2', 'format', 'dimensions', 'relFolder', 'note']
      const text = ext === 'csv'
        ? renderSelectionListCsv(title, fields, items)
        : renderSelectionListHtml(title, fields, items)
      writer.appendText(`选款清单.${ext}`, text)
    }

    let writtenFiles = 0
    let bytes = 0
    for (const f of files) {
      if (projectUsedExportCancelGen !== myGen) throw new ProjectUsedCanceledError()
      await writer.appendFile(f.abs, f.entry, (chunk) => {
        bytes += chunk.length
      })
      writtenFiles += 1
      deps.onProgress?.({
        phase: 'assets',
        done: writtenFiles,
        total: files.length
      })
    }
    if (projectUsedExportCancelGen !== myGen) throw new ProjectUsedCanceledError()
    deps.onProgress?.({ phase: 'finalize', done: writtenFiles, total: files.length })
    await writer.finish()
    writer = null
    await fs.rename(tmpPath, destPath)
    return { ok: true, writtenFiles, bytes }
  } catch (err) {
    writer?.abort()
    await fs.rm(tmpPath, { force: true }).catch(() => {})
    if (err instanceof ProjectUsedCanceledError) return { ok: false, canceled: true }
    return fail(err instanceof Error ? err.message : String(err), err)
  }
}
