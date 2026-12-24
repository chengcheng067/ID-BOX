/**
 * F03 选款清单导出主进程实现：保存对话框 + HTML/CSV 写盘 + PDF（`webContents.printToPDF`）。
 *
 * 契约源：`docs/76 §4.1:204`、`§7 T02:564`；`docs/75 §2 F03:155-171`。
 *
 * ## 纪律
 *
 * - HTML / CSV / PDF 共用 `shared/selectionList.ts` 同一渲染器；
 * - 封面由主进程从 `<userData>/thumbs/<coverThumb>` 读字节内嵌为 base64 data URL ⇒
 *   HTML 断网可看、PDF 封面不丢，且**不上传任何素材字节**；
 * - 取消不留任何临时文件（对话框返回 null 前不建 `.tmp` / 临时 HTML）；
 * - 写盘失败 `logError` 带 `destPath` 与真实 `reason`，文案直传不硬翻译；
 * - 全部外部依赖可注入，单测无需 Electron / 真对话框。
 */

import fs from 'node:fs/promises'
import { createWriteStream } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { createRequire } from 'node:module'
import { logError } from './logger'
import { buildSelectionListXlsxEntries } from './selectionListXlsx'
import {
  DEFAULT_SELECTION_LIST_FIELDS,
  renderSelectionListCsv,
  renderSelectionListHtml,
  selectionListFileName,
  type SelectionListExportInput,
  type SelectionListFieldKey,
  type SelectionListItem,
  type SelectionListFormat
} from '../shared/selectionList'

/** 与 `shared/ipc.ts` 的 SelectionListExportResult 逐字一致 */
export type SelectionListExportResult =
  | { ok: true; destPath: string }
  | { ok: false; canceled: true }
  | { ok: false; error: string }

export interface SelectionListExportDeps {
  /** 默认保存路径（含完整文件名），由调用方给 `path.join(downloads, selectionListFileName(...))` */
  defaultPath: string
  /** 弹保存对话框；返回 null = 取消 */
  pickSavePath?: (defaultPath: string, format: SelectionListFormat) => Promise<string | null>
  /** 从 thumb 文件名生成 data URL；读不到返回 null（占位图） */
  coverDataUrlOf?: (thumbName: string) => Promise<string | null>
  /** PDF 渲染器：把自包含 HTML 写进临时文件后打印为 PDF 字节 */
  renderPdf?: (html: string, tmpHtmlPath: string) => Promise<Buffer>
  /** 临时 HTML 目录（默认 os.tmpdir()） */
  tmpDir?: string
  logError?: (message: string, err?: unknown, context?: Record<string, unknown>) => void
}

/** 懒加载 Electron（不 import 'electron'，让本模块可在 node 环境单测） */
function loadElectron(): typeof import('electron') {
  const base = typeof __filename === 'string' ? __filename : path.join(process.cwd(), 'index.cjs')
  const electronModule = 'electron'
  return createRequire(base)(electronModule) as typeof import('electron')
}

/** 默认保存对话框：按格式过滤扩展名 */
async function defaultPickSavePath(defaultPath: string, format: SelectionListFormat): Promise<string | null> {
  const ext = format === 'html' ? 'html' : format === 'csv' ? 'csv' : format === 'xlsx' ? 'xlsx' : 'pdf'
  const label = format === 'html' ? 'HTML 网页' : format === 'csv' ? 'CSV 表格' : format === 'xlsx' ? 'Excel 工作簿' : 'PDF 文档'
  const r = await loadElectron().dialog.showSaveDialog({
    title: '导出选款清单',
    defaultPath,
    filters: [{ name: label, extensions: [ext] }]
  })
  if (r.canceled || !r.filePath) return null
  const want = `.${ext}`
  return r.filePath.toLowerCase().endsWith(want) ? r.filePath : `${r.filePath}${want}`
}

/** 默认 PDF 渲染：隐藏 BrowserWindow 加载临时 HTML 后 printToPDF */
async function defaultRenderPdf(html: string, tmpHtmlPath: string): Promise<Buffer> {
  await fs.writeFile(tmpHtmlPath, html, 'utf8')
  const { BrowserWindow } = loadElectron()
  const win = new BrowserWindow({
    show: false,
    width: 1280,
    height: 800,
    webPreferences: {
      sandbox: true,
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: true
    }
  })
  try {
    await win.loadFile(tmpHtmlPath)
    return await win.webContents.printToPDF({
      printBackground: true,
      preferCSSPageSize: true
    })
  } finally {
    win.destroy()
  }
}

/** 把 xlsx 部件写成 zip（archiver，store；内容已是压缩格式，无需再 deflate） */
async function writeXlsx(tmpPath: string, entries: { name: string; data: Buffer }[]): Promise<void> {
  type ArchiverLite = {
    pipe(dest: NodeJS.WritableStream): unknown
    on(event: string, listener: (...args: unknown[]) => void): unknown
    append(source: Buffer, options: { name: string; store?: boolean }): void
    finalize(): unknown
  }
  const base = typeof __filename === 'string' ? __filename : path.join(process.cwd(), 'index.cjs')
  const mod = createRequire(base)('archiver') as
    | ((format: 'zip', opts?: Record<string, unknown>) => ArchiverLite)
    | { create?: (format: 'zip', opts?: Record<string, unknown>) => ArchiverLite }
  const factory = typeof mod === 'function' ? mod : mod.create
  if (!factory) throw new Error('archiver 模块不可用')
  const archive = factory('zip', { store: true, zlib: { level: 0 } })
  await new Promise<void>((resolve, reject) => {
    const out = createWriteStream(tmpPath)
    let settled = false
    const finish = (fn: () => void): void => {
      if (settled) return
      settled = true
      fn()
    }
    out.on('close', () => finish(resolve))
    out.on('error', (e) => finish(() => reject(e instanceof Error ? e : new Error(String(e)))))
    archive.on('error', (e) => finish(() => reject(e instanceof Error ? e : new Error(String(e)))))
    archive.on('warning', () => {})
    archive.pipe(out)
    for (const e of entries) archive.append(e.data, { name: e.name, store: true })
    void archive.finalize()
  })
}

/** 从 `<userData>/thumbs/<name>` 读封面生成内嵌 data URL（只读，零外发） */
export function makeThumbDataUrlReader(thumbsDir: string): (thumbName: string) => Promise<string | null> {
  return async (thumbName: string): Promise<string | null> => {
    try {
      if (typeof thumbName !== 'string' || !thumbName || path.basename(thumbName) !== thumbName) return null
      const abs = path.join(thumbsDir, thumbName)
      const buf = await fs.readFile(abs)
      if (buf.length === 0 || buf.length > 20 * 1024 * 1024) return null
      const ext = path.extname(thumbName).toLowerCase()
      const mime = ext === '.png' ? 'image/png' : ext === '.webp' ? 'image/webp' : 'image/jpeg'
      return `data:${mime};base64,${buf.toString('base64')}`
    } catch {
      return null
    }
  }
}

/** 给 item 补内嵌封面（已有 coverDataUrl 时尊重它） */
async function withEmbeddedCovers(
  items: readonly SelectionListItem[],
  coverDataUrlOf?: (thumbName: string) => Promise<string | null>
): Promise<SelectionListItem[]> {
  const out: SelectionListItem[] = []
  for (const item of items) {
    if (item.coverDataUrl || !item.coverThumb || !coverDataUrlOf) {
      out.push(item)
      continue
    }
    const dataUrl = await coverDataUrlOf(item.coverThumb).catch(() => null)
    out.push(dataUrl ? { ...item, coverDataUrl: dataUrl } : item)
  }
  return out
}

/**
 * 导出选款清单；**永不 reject**，失败收口 `{ok:false, error}`。
 *
 * 0 条直接拒绝（入口也应禁用）；取消返回 `{ok:false, canceled:true}` 且不留临时文件。
 */
export async function exportSelectionList(
  input: SelectionListExportInput,
  deps: SelectionListExportDeps
): Promise<SelectionListExportResult> {
  const format = input?.format
  const items = Array.isArray(input?.items) ? input.items : []
  const fields: SelectionListFieldKey[] = Array.isArray(input?.fields)
    ? input.fields
    : [...DEFAULT_SELECTION_LIST_FIELDS]
  const title = typeof input?.title === 'string' && input.title.trim() ? input.title.trim() : 'ID BOX 选款清单'
  const fail = (message: string, err?: unknown, destPath?: string): SelectionListExportResult => {
    ;(deps.logError ?? logError)('selection:export-failed', err ?? new Error(message), {
      destPath: destPath ?? deps.defaultPath
    })
    return { ok: false, error: message }
  }

  if (format !== 'html' && format !== 'csv' && format !== 'pdf' && format !== 'xlsx') {
    return fail('不支持的清单格式')
  }
  if (items.length === 0) return fail('请先选择至少一条素材')

  let destPath = ''
  try {
    const picked = await (deps.pickSavePath ?? defaultPickSavePath)(deps.defaultPath, format)
    if (!picked) return { ok: false, canceled: true }
    destPath = picked

    const embedded = await withEmbeddedCovers(items, deps.coverDataUrlOf)
    const content =
      format === 'csv'
        ? Buffer.from(renderSelectionListCsv(title, fields, embedded), 'utf8')
        : format === 'html'
          ? Buffer.from(renderSelectionListHtml(title, fields, embedded), 'utf8')
          : null
    const html = format === 'pdf' ? renderSelectionListHtml(title, fields, embedded) : ''

    const tmpHtml = format === 'pdf'
      ? path.join(deps.tmpDir ?? os.tmpdir(), `idbox-selection-${randomUUID()}.html`)
      : ''
    const tmpDest = `${destPath}.tmp`
    try {
      if (format === 'pdf') {
        const pdf = await (deps.renderPdf ?? defaultRenderPdf)(html, tmpHtml)
        await fs.writeFile(tmpDest, pdf)
      } else if (format === 'xlsx') {
        await writeXlsx(tmpDest, buildSelectionListXlsxEntries(title, fields, embedded))
      } else {
        await fs.writeFile(tmpDest, content!)
      }
      await fs.rename(tmpDest, destPath)
      return { ok: true, destPath }
    } catch (err) {
      await fs.rm(tmpDest, { force: true }).catch(() => {})
      return fail(err instanceof Error ? err.message : String(err), err, destPath)
    } finally {
      if (tmpHtml) await fs.rm(tmpHtml, { force: true }).catch(() => {})
    }
  } catch (err) {
    return fail(err instanceof Error ? err.message : String(err), err, destPath)
  }
}

/** 便捷默认名（供主进程 IPC 构造 defaultPath） */
export function defaultSelectionListPath(downloadsDir: string, format: SelectionListFormat, title = 'IDBOX-选款清单'): string {
  const ext = format === 'html' ? 'html' : format === 'csv' ? 'csv' : format === 'xlsx' ? 'xlsx' : 'pdf'
  return path.join(downloadsDir, selectionListFileName(title, ext))
}
