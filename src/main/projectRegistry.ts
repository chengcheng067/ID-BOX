/**
 * F04 主程序 → SketchUp 插件的**只读镜像**：已登记项目文件夹 + `.skp` 归属表。
 *
 * 契约源：`docs/76 §4.2:210-214`、`§5.1:317-327`、`§6.1:374-376`、`§7 T02:566`。
 *
 * ## 落点（与 `%APPDATA%\idbox\` 同级，不碰用户项目文件夹）
 *
 * ```
 * %APPDATA%\idbox_export\
 *   usage\<jobId>.json                  ← 全局计数通道（既有，零改）
 *   idbox_project_folders.json          ← 本文件原子写：{apiVersion:1, folders:[{id,name,absPath}]}
 *   idbox_skp_attribution.json          ← 本文件汇总后写回：{apiVersion:1, entries:[...]}
 * ```
 *
 * 插件侧 `project_usage.rb` 只读这两个文件：缺失 / 损坏 / 空数组 ⇒ **deny-by-default**，
 * 宁可少记一次，绝不把桌面临时 `.skp` 记进词表。
 *
 * 触发时机：主程序启动读完 `settings` 后一次，之后每次 `settings:set` 一次（原子 `.tmp`→rename）。
 * 零 electron 依赖，路径由调用方注入，可在 node 环境单测。
 */

import fs from 'node:fs/promises'
import path from 'node:path'
import { INBOX_ROOT_DIR_NAME } from '../shared/inbox'

export const PROJECT_FOLDERS_FILE = 'idbox_project_folders.json'
export const SKP_ATTRIBUTION_FILE = 'idbox_skp_attribution.json'
export const PROJECT_REGISTRY_API_VERSION = 1

export interface RegisteredProjectFolder {
  id: string
  name: string
  absPath: string
}

export interface ProjectFoldersMirror {
  apiVersion: 1
  folders: RegisteredProjectFolder[]
}

export interface SkpAttributionEntry {
  skpIdentity: string
  skpFingerprint?: string
  projectFolder: string
  at: string
}

export interface SkpAttributionFile {
  apiVersion: 1
  entries: SkpAttributionEntry[]
}

/** `<appData>\idbox_export`；appData 为空返回空串（不猜路径） */
export function resolveIdboxExportRoot(appData: string): string {
  if (typeof appData !== 'string' || appData.trim().length === 0) return ''
  return path.join(appData.trim(), INBOX_ROOT_DIR_NAME)
}

/** 归一化路径用于归属比对（Windows 大小写不敏感、斜杠统一、去尾斜杠） */
export function normalizeFolderPath(p: string): string {
  const s = String(p ?? '').trim().replace(/\\/g, '/').replace(/\/+$/, '')
  return process.platform === 'win32' ? s.toLowerCase() : s
}

/** 严格归一化 JSON 写盘（`.tmp` → `rename`），失败静默返回 false */
async function atomicWriteJson(dest: string, payload: unknown): Promise<boolean> {
  try {
    const tmp = `${dest}.tmp`
    await fs.writeFile(tmp, JSON.stringify(payload, null, 2), 'utf8')
    await fs.rename(tmp, dest)
    return true
  } catch {
    await fs.rm(`${dest}.tmp`, { force: true }).catch(() => {})
    return false
  }
}

/**
 * 把 `settings.homePinnedFolders` 原子镜像为 `idbox_project_folders.json`。
 * 只保留 id / name / absPath 三个字段；`absPath` 必须是绝对路径（deny-by-default）。
 */
export async function writeProjectFoldersMirror(
  appData: string,
  folders: readonly RegisteredProjectFolder[]
): Promise<boolean> {
  const root = resolveIdboxExportRoot(appData)
  if (!root) return false
  const safe: RegisteredProjectFolder[] = []
  for (const f of Array.isArray(folders) ? folders : []) {
    if (!f || typeof f.id !== 'string' || !f.id.trim()) continue
    const absPath = typeof f.absPath === 'string' ? f.absPath.trim() : ''
    if (!/^(?:[A-Za-z]:[\\/]|\\\\[^\\/]+\\[^\\/]+|\/)/.test(absPath)) continue
    safe.push({
      id: f.id,
      name: typeof f.name === 'string' ? f.name : '',
      absPath
    })
  }
  await fs.mkdir(root, { recursive: true }).catch(() => false)
  return atomicWriteJson(path.join(root, PROJECT_FOLDERS_FILE), {
    apiVersion: PROJECT_REGISTRY_API_VERSION,
    folders: safe
  } satisfies ProjectFoldersMirror)
}

/** 读取项目文件夹镜像；任何损坏/缺失/空数组一律 deny-by-default */
export async function readProjectFoldersMirror(appData: string): Promise<ProjectFoldersMirror | null> {
  const root = resolveIdboxExportRoot(appData)
  if (!root) return null
  try {
    const raw = JSON.parse(await fs.readFile(path.join(root, PROJECT_FOLDERS_FILE), 'utf8')) as ProjectFoldersMirror
    if (raw?.apiVersion !== PROJECT_REGISTRY_API_VERSION || !Array.isArray(raw.folders) || raw.folders.length === 0) {
      return null
    }
    return {
      apiVersion: PROJECT_REGISTRY_API_VERSION,
      folders: raw.folders.filter(
        (f) => f && typeof f.id === 'string' && typeof f.absPath === 'string' && f.absPath.trim().length > 0
      )
    }
  } catch {
    return null
  }
}

/** 主程序汇总后写回只读 `idbox_skp_attribution.json`（插件据此拒绝双重归属） */
export async function writeSkpAttribution(
  appData: string,
  entries: readonly SkpAttributionEntry[]
): Promise<boolean> {
  const root = resolveIdboxExportRoot(appData)
  if (!root) return false
  await fs.mkdir(root, { recursive: true }).catch(() => false)
  return atomicWriteJson(path.join(root, SKP_ATTRIBUTION_FILE), {
    apiVersion: PROJECT_REGISTRY_API_VERSION,
    entries: Array.isArray(entries) ? entries : []
  } satisfies SkpAttributionFile)
}

/** 读取归属表（文件缺失视为空表） */
export async function readSkpAttribution(appData: string): Promise<SkpAttributionEntry[]> {
  const root = resolveIdboxExportRoot(appData)
  if (!root) return []
  try {
    const raw = JSON.parse(await fs.readFile(path.join(root, SKP_ATTRIBUTION_FILE), 'utf8')) as SkpAttributionFile
    if (raw?.apiVersion !== PROJECT_REGISTRY_API_VERSION || !Array.isArray(raw.entries)) return []
    return raw.entries
  } catch {
    return []
  }
}

/**
 * 嵌套项目归属裁决：多个已登记文件夹同时匹配 `.skp` 时取**最长匹配根**（最具体者胜）。
 * 仅作主程序侧辅助校验（插件侧 `project_usage.rb` 用 `Paths.within_root?` 同口径实现）。
 */
export function longestMatchingProjectRoot(
  skpPath: string,
  folders: readonly RegisteredProjectFolder[]
): RegisteredProjectFolder | null {
  const skp = normalizeFolderPath(skpPath)
  let best: RegisteredProjectFolder | null = null
  for (const f of folders) {
    const root = normalizeFolderPath(f.absPath)
    if (!root || skp === root || !skp.startsWith(`${root}/`)) continue
    if (!best || root.length > normalizeFolderPath(best.absPath).length) best = f
  }
  return best
}
