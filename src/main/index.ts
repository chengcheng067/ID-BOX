import {
  app,
  BrowserWindow,
  ipcMain,
  dialog,
  shell,
  nativeImage,
  Menu,
  Tray,
  type NativeImage
} from 'electron'
import fs from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, statSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import path from 'node:path'
import {
  IPC,
  type ClipboardReadResult,
  type ClipboardWriteInput,
  type ClipboardWriteResult,
  type FsCancelCopyBatchInput,
  type FsCancelCopyBatchResult,
  type FsCompressEntriesInput,
  type FsCompressEntriesResult,
  type FsCopyIntoPinInput,
  type FsCopyIntoPinResult,
  type FsEntry,
  type FsEntryPropsInput,
  type FsEntryPropsResult,
  type FsEntryThumbInput,
  type FsExtractArchiveInput,
  type FsExtractArchiveResult,
  type FsListDirInput,
  type FsListDirResult,
  type FsListPinnedTrashInput,
  type FsListPinnedTrashResult,
  type FsMkdirInput,
  type FsMkdirResult,
  type FsMoveEntriesInPinInput,
  type FsMoveEntriesInPinResult,
  type FsOpenEntryInput,
  type FsOpenEntryResult,
  type FsOpenWithInput,
  type FsOpenWithResult,
  type FsRenameEntryInput,
  type FsRenameEntryResult,
  type FsRestorePinnedTrashInput,
  type FsRestorePinnedTrashResult,
  type FsRevealEntryInput,
  type FsRevealEntryResult,
  type FsTrashEntriesInput,
  type FsTrashEntriesResult,
  type FsTrashFailedItem,
  type FsTrashedItem,
  type HomeBackgroundSaveInput,
  type PackageExportInput,
  type PackageExportProgressEvent,
  type PackageExportResult,
  type PackageImportApplyInput,
  type PackageImportProgressEvent,
  type PackageImportResult,
  type PackageInspectResult,
  type PickDirectoryInput,
  type PinnedEntryThumbResult,
  type ProjectCreateInput,
  type ProjectCreateResult,
  type ReclassifyApplyInput,
  type ReclassifyPlanInput,
  type TemplateScanInput,
  type TemplateScanResult,
  type DragStartPinInput
} from '../shared/ipc'
import { resolveExternalUrl, truncateUrlForLog } from '../shared/urlPolicy'
import {
  DEFAULT_SETTINGS,
  type AssignCategoryPayload,
  type AssignCategoryResult,
  type Asset,
  type AssetKind,
  type CloseAnswer,
  type CloseAskPayload,
  type CloseBehavior,
  type FetchZhimoCoverPayload,
  type FetchZhimoCoverResult,
  type FetchZhimoMetaPayload,
  type FetchZhimoMetaResult,
  type ImportConflictAnswer,
  type ImportConflictAsk,
  type ImportConflictContext,
  type ImportEvent,
  type LogExportResult,
  type MergeMaterialAssetRef,
  type MergeMaterialPayload,
  type RendererLogPayload,
  type ReclassifyOutcomeItem,
  type ReclassifyPlan,
  type RenameFolderPlanItem,
  type SaveBallThumbPayload,
  type SetCoverImagePayload,
  type Settings,
  type TrashPurgeItem,
  type TrashRestoreItem,
  type TrashSoftDeleteItem,
  TRASH_RETENTION_DAYS,
  type UpdateInfo
} from '../shared/types'
import { loadSettings, normalizeSettings, saveSettings } from './settings'
// 2026-12 授权系统（v1.4，机器码激活）：纯逻辑在 license.ts，接线在 licenseService.ts
import { activate as licenseActivate, getSdkClient, localState, startupVerify, storedLicenseCode, unbind as licenseUnbind, type LicenseState } from './licenseService'
import type { LicenseStateResult } from '../shared/ipc'

/** 授权服务（避免与全局 activate/unbind 混淆，统一走这个对象）。 */
const licenseService = { activate: licenseActivate, unbind: licenseUnbind, localState, startupVerify }
// TODO-15 T01：拆默认应用菜单（Windows Ctrl+W = Close Window），见 docs/67 §1.3
import { installAppMenu } from './appMenu'
import {
  exportLogsTo,
  flushLogsSync,
  initLogger,
  logDebug,
  logDir,
  logError,
  logExportFileName,
  logFromRenderer,
  logInfo,
  logStats,
  logWarn,
  setVerboseLogging
} from './logger'
import { applyLibraryChoice, broadcastSettingsToWindows } from './settingsBroadcast'
import { findSevenZip, thumbsDir } from './paths'
import { guardDragIconPath } from './dragIconGuard'
import { guardOpenPaths, guardTrashPaths } from './ipcGuard'
import { fetchCloudRelease } from './releaseService'
import { freeBytesOf } from './disk'
import { deleteThumb, deleteOneThumb, ensureThumb, ensurePreview, clearThumbs, listThumbFiles, pruneThumbs, thumbStats } from './thumb'
import { MAX_COVER_IMAGE_BYTES, writeCoverImageInto } from './coverImage'
import {
  fetchZhimoMeta,
  refreshZhimoCoverInto,
  zhimoCoverFailLogContext,
  type ZhimoAttemptFailure
} from './zhimoCover'
import {
  MAX_BALL_IMAGE_BYTES,
  saveBallThumbBytes,
  validateBallImageBase64
} from './ballThumb'
import { applyLayoutMigration, moveAssetCategory, planLayoutMigration } from './layout'
import { buildProjectPlan, createProjectDirs } from './projectCreate'
import { scanTemplateFromDir } from './templateScan'
import { readDirEntries, resolveWithinPinRoot } from './pinnedDirGuard'
import {
  clipboardScriptPath,
  readClipboardFiles,
  writeClipboardFiles
} from './clipboardFiles'
import {
  FS_BATCH_MAX_ENTRIES,
  cancelCopyBatch,
  copyIntoPin,
  isValidCopyBatchId
} from './pinnedCopy'
// 钉选目录**内部**移动的守卫链 + 实现体（2026-12 docs/69 §1.4，`fs:moveEntriesInPin`）
import { moveEntriesInPin } from './pinnedMove'
// 图片尺寸读头探测（`fs:entryProps` 给图片条目补 w/h，零像素解码）
import { readHeadForSize } from './probeSizes'
import { isImageFileExt } from '../shared/imageExts'
import {
  listPinnedTrash,
  moveToPinnedTrash,
  restorePinnedTrash
} from './pinnedTrash'
import { revealEntryInExplorer } from './pinnedReveal'
import { pinnedThumbsDir, resolveThumbForEntry } from './pinnedThumb'
import {
  OPS_TIMEOUT_MS,
  compressWithPowerShell,
  compressWith7z,
  deriveExtractDirName,
  deriveZipName,
  extractWith7z,
  findPathEscape,
  isArchiveName,
  resolveEntryPath,
  validateEntryName
} from './archiveOps'
import { SEVEN_ZIP_DOWNLOAD_URL } from '../shared/types'
import { applyKindMigration, detectKindMigration, planKindMigration } from './kindMigrate'
import {
  applyReclassify,
  isValidTargetKind,
  planReclassify,
  sanitizeReclassifyAssets
} from './kindReclassify'
import {
  detectMaterialMerge,
  manifestDirOf,
  mergeMaterial,
  rollbackMaterialMerge
} from './materialMerge'
import { isWithinRoot } from '../shared/vault'
import { createPluginWriter, getPluginWriter, pluginManifestPath, pluginRootDir } from './pluginExport'
import { parsePluginLinkStatus } from './pluginLink'
import { scanInstalledPlugins } from './pluginScan'
import { summarizeInstallStatus } from '../shared/pluginInstall'
import { buildRbz, defaultRbzFileName, resolvePluginSrcDir } from './pluginPackage'
import { pickPersonalSettings } from '../shared/packageFormat'
import {
  cancelPackageExport,
  createArchiverZipWriter,
  currentPackageExportGen,
  defaultPackageFileName,
  walkLibraryFiles,
  writePackage
} from './packageExport'
import { applyPackage, inspectPackage } from './packageImport'
import {
  isPluginTrigger,
  type PluginRbzExportResult,
  type PluginSnapshotPayload
} from '../shared/pluginSnapshot'
import type { PluginLinkStatus } from '../shared/ipc'
import { probeSizes } from './probeSizes'
import { isKindFolderName } from '../shared/classify'
import { composeRelFolder, normalizeCategoryPair } from '../shared/naming'
import {
  cleanupStaging,
  DEFAULT_CONCURRENCY,
  importPaths,
  renameAssetFolder
} from './importer'
import { createConflictGate } from './conflictGate'
// ── V1.5 T02：F03 / F09 / F04 ────────────────────────────────────────────
import {
  defaultSelectionListPath,
  exportSelectionList,
  makeThumbDataUrlReader
} from './selectionListExport'
import { createDominantColorIndex, extractReferenceColor, type DominantColorIndex } from './color/colorIndex'
import { loadNativeImageFactory } from './color/dominantColor'
import { writeProjectFoldersMirror } from './projectRegistry'
import { collectProjectUsed } from './projectUsed'
import {
  cancelProjectUsedExport,
  currentProjectUsedExportGen,
  writeProjectUsedExport
} from './projectUsedExport'
import { parseThumbFileName } from '../shared/thumb'
import type {
  ColorExtractReferencePayload,
  ColorGetCacheResult,
  ColorIndexPausePayload,
  ColorIndexProgressPayload,
  ProjectUsedCollectPayload,
  ProjectUsedCollectResult,
  ProjectUsedExportPayload,
  ProjectUsedExportPickPayload,
  ProjectUsedExportResult,
  SelectionListExportPayload,
  SelectionListExportResult
} from '../shared/ipc'

/**
 * HDR 预览缓存目录（0.6.5）：`<userData>/hdr-cache`。
 *
 * **绝不放进用户库目录**：库是用户自己的资产，混进按 `sha1` 命名的中间产物
 * 既污染目录树，也会被 rescan 当成"结构不符"报警。缓存可随时整体删掉（会重算）。
 */
function hdrCacheDir(): string {
  return path.join(app.getPath('userData'), 'hdr-cache')
}
import {
  emptyLibraryTrash,
  moveToLibraryTrash,
  purgeToRecycleBin,
  restoreFromLibraryTrash,
  sweepExpired,
  TRASH_MAX_BYTES,
  TRASH_SWEEP_INTERVAL_MS,
  trashOne,
  trashPaths,
  type TrashStrategy
} from './trash'
import { rescanLibrary } from './rescan'
import { renameAssetFolders } from './rename'
import { ArchiveWatcher } from './watcher'
import { inboxIncomingDir, ackInboxJob, startInboxWatcher, stopInboxWatcher } from './inbox'
import { applyInboxSkpUpdate } from './inboxUpdate'
import type { InboxAckPayload, InboxApplyUpdatePayload } from '../shared/inbox'
import {
  dispatchStoredInboxUsage,
  removeUsageFile,
  resolveInboxUsageDir,
  startInboxUsageWatcher,
  stopInboxUsageWatcher,
  type InboxUsageDeps,
  type InboxUsageWatchHandle
} from './inboxUsage'
import {
  isInboxUsageFileName,
  type InboxUsageAckPayload,
  type InboxUsageAckResult,
  type InboxUsageEvent
} from '../shared/inboxUsage'
import { registerVaultScheme, serveVault } from './protocol'
import {
  backgroundCacheDir,
  clearHomeBackground,
  saveHomeBackground
} from './homeBackground'
import { normalizeTargetWidth, prepareHdrFile } from './hdrDecode'
import { isHdrExt } from '../shared/hdrExts'
import { sanitizeName } from '../shared/naming'
import {
  CRASH_WINDOW_MS,
  MAX_RELOADS_PER_WINDOW,
  STABLE_ALIVE_MS,
  decideCrashRecovery,
  isStableAlive
} from './crashGuard'

let win: BrowserWindow | null = null
/**
 * 托盘图标句柄（`settings.closeBehavior === 'tray'` 时用户从托盘唤回窗口 / 退出）。
 *
 * ⚠️ **必须持有模块级引用**：`Tray` 实例一旦被 GC 回收，Windows 托盘上的图标会直接消失，
 * 而应用看起来"正常在后台跑却唤不回来"。所以这里绝不写成 `new Tray(...)` 用完就丢。
 */
let tray: Tray | null = null
/**
 * 「用户刚明确选了『退至后台』」的临时标记（2026-11 关窗询问）。
 *
 * 只可能为 true 的情况：`closeBehavior === 'ask'` + 用户在弹窗里点了「退至后台」+
 * **没有**勾「记住我的选择」。此时 `closeBehavior` 仍是 `'ask'`，但窗口是隐藏的、
 * 托盘图标是我们按需建的 —— 这是一个自洽的状态，{@link syncTrayWithSettings} 必须
 * 尊重它（否则用户改个主题就会把窗口弹出来 + 销毁托盘）。
 *
 * 生命周期：由 {@link hideToBackground} 置真；由 {@link showMainWindow} 置假
 * （窗口重新可见 = 这段临时态结束）。进程内单例，不落盘。
 */
let backgroundHold = false
let settings: Settings = { ...DEFAULT_SETTINGS }
const watcher = new ArchiveWatcher()
/** F09 后台主色索引器（L0 无扩展包即可运行；见 `color/colorIndex.ts`） */
let colorIndex: DominantColorIndex | null = null

// ── 2026-12 授权系统（v1.4）运行时状态 ─────────────────────────────────
//
// `licenseState` 由 `startupVerify()` 在 whenReady 里填充；渲染层通过
// `license:state` 通道读取（设置页 / 启动门禁）。初始值 = 未激活（安全默认）。
let licenseState: LicenseState = {
  state: 'not_activated',
  reason: 'not_activated',
  message: '未激活',
  maskedCode: null,
  deviceCount: null
}

/**
 * 启动校验（startupVerify，含联网心跳）的在途 promise。
 * `license:state` 首次调用要等它跑完 —— 否则 startupVerify 还没结束时门禁会读到
 * 默认的 not_activated，已激活用户先闪一下激活页。
 * 启动校验结束后置回 null；`license:retry` 重试时也会挂上它（防并发重入）。
 */
let licenseVerifyInFlight: Promise<LicenseState> | null = null

/** 构造一个锁定态的 LicenseStateResult（IPC handler 入参校验用）。 */
function lockedStateResult(reason: string, message: string): LicenseStateResult {
  return { state: 'locked', reason, message, maskedCode: licenseState.maskedCode, deviceCount: null }
}

// ── 渲染进程崩溃自动恢复（DEF-19-5）────────────────────────────────────
//
// 决策逻辑全在 `crashGuard.ts`（纯函数，可单测）；这里只持有**运行时状态**：
// - `crashHistory`：真的触发过自动 reload 的崩溃时间戳（ms）。用时间戳而不是计数器，
//   是因为"5 分钟窗口"必须能自然过期 —— 用户白天崩一次、晚上再崩一次不算连续；
// - `crashReloadTimer`：退避中的 reload 定时器，窗口销毁 / 退出前必须清掉，
//   否则定时器在 `win` 已销毁后触发会碰 `webContents` 而抛异常；
// - `stableTimer`：reload 成功后观察"是否稳住 60s"的定时器，满了就清零历史；
// - `appQuitting`：`before-quit` 之后为 true。退出过程中的崩溃一律不救
//   （这是 `killed` 也能安全 reload 的前提，见 crashGuard 注释）；
// - `recoveryDialogOpen`：放弃恢复的原生弹窗只弹一个，别让后续崩溃叠窗。
let crashHistory: number[] = []
let crashReloadTimer: ReturnType<typeof setTimeout> | null = null
let stableTimer: ReturnType<typeof setTimeout> | null = null
let appQuitting = false
let recoveryDialogOpen = false

/** 清掉崩溃恢复相关定时器（窗口关闭 / 退出 / 已排队的 reload 执行前都会调用） */
function clearCrashTimers(): void {
  if (crashReloadTimer !== null) {
    clearTimeout(crashReloadTimer)
    crashReloadTimer = null
  }
  if (stableTimer !== null) {
    clearTimeout(stableTimer)
    stableTimer = null
  }
}

/**
 * reload 成功后的"稳定性观察"：页面 `did-finish-load` 起存活满 {@link STABLE_ALIVE_MS}
 * 就把崩溃历史清零。
 *
 * 注意**每次 load 都要重置这个定时器**：reload 后立刻再崩，`did-finish-load` 可能已经
 * 触发过一次，旧定时器如果继续跑，会在新一轮崩溃后把历史清空 → 退避上限被绕过 → 循环崩溃。
 */
function armStableTimer(): void {
  if (stableTimer !== null) {
    clearTimeout(stableTimer)
    stableTimer = null
  }
  if (crashHistory.length === 0) return
  stableTimer = setTimeout(() => {
    stableTimer = null
    if (!isStableAlive(STABLE_ALIVE_MS)) return
    const cleared = crashHistory.length
    crashHistory = []
    logInfo('crash:recovery-stable', {
      cleared,
      stableMs: STABLE_ALIVE_MS,
      reason: '页面持续存活，崩溃计数已重置'
    })
  }, STABLE_ALIVE_MS)
  // 短命场景（单测 / 无窗口）不该被这个定时器吊住
  stableTimer.unref?.()
}

/**
 * 连续崩溃超过上限后的兜底：原生弹窗告知 + 「打开日志目录」/「重启应用」。
 *
 * 重启的安全性说明：本应用所有用户数据都在 **IndexedDB（渲染进程）与磁盘库目录**里，
 * 主进程没有"未保存缓冲区"这类易失状态；导入批次是落盘后台任务，`app.exit` 前会
 * `clearPendingAsks` 把挂起的重复询问按「跳过」收尾、`flushLogsSync` 把日志冲刷完。
 * 已写入磁盘的文件不会因为重启丢失，最坏情况是某个正在解压的批次留下 `.staging`
 * （启动时的 `cleanupStaging` 会清掉）。因此这里可以直接 relaunch。
 */
function showCrashGiveUpDialog(context: {
  reason: string
  crashesInWindow: number
  attempt: number
}): void {
  if (recoveryDialogOpen) return
  recoveryDialogOpen = true
  const logs = logDir()
  const options = {
    type: 'error' as const,
    title: 'ID BOX 界面组件连续崩溃',
    message: '界面组件连续崩溃，已停止自动恢复',
    detail:
      `最近 ${CRASH_WINDOW_MS / 60_000} 分钟内界面组件崩溃 ${context.crashesInWindow} 次` +
      `（最后一次原因：${context.reason}），自动恢复已停止。\n\n` +
      `请先点「重启应用」；若重启后仍然崩溃，请把日志目录里的文件发给我们：\n${logs}`,
    buttons: ['重启应用', '打开日志目录', '稍后'],
    defaultId: 0,
    cancelId: 2,
    noLink: true
  }
  const show = win && !win.isDestroyed() ? dialog.showMessageBox(win, options) : dialog.showMessageBox(options)
  void show
    .then((result) => {
      recoveryDialogOpen = false
      logInfo('crash:give-up:choice', {
        response: result.response,
        reason: context.reason,
        crashesInWindow: context.crashesInWindow
      })
      if (result.response === 1) {
        void shell.openPath(logs)
        return
      }
      if (result.response !== 0) return
      // 重启：先置退出标记并停掉所有恢复定时器，避免渲染进程退出时又被 reload 一次
      appQuitting = true
      clearCrashTimers()
      clearPendingAsks('app-relaunch')
      // 挂着的关窗询问一并兑现（不兑现 → close 拦截的 await 永久停住，relaunch 卡死）
      clearPendingCloseAsks('app-relaunch')
      flushLogsSync()
      app.relaunch()
      app.exit(0)
    })
    .catch((err: unknown) => {
      recoveryDialogOpen = false
      logWarn('crash:give-up:dialog-failed', {
        error: err instanceof Error ? err.message : String(err)
      })
    })
}

/**
 * 排一次自动 reload。
 *
 * 执行前重新校验窗口与退出状态：退避期间用户可能已经关窗 / 退出应用，
 * 这时 `win.webContents` 已销毁，`reload()` 会抛 `Object has been destroyed`。
 */
function scheduleCrashReload(delayMs: number): void {
  if (crashReloadTimer !== null) {
    clearTimeout(crashReloadTimer)
    crashReloadTimer = null
  }
  const run = (): void => {
    crashReloadTimer = null
    if (appQuitting) {
      logWarn('crash:reload:skipped', { why: '应用正在退出' })
      return
    }
    if (!win || win.isDestroyed() || win.webContents.isDestroyed()) {
      logWarn('crash:reload:skipped', { why: '窗口已销毁' })
      return
    }
    try {
      logInfo('crash:reload:do', { delayMs })
      win.webContents.reload()
    } catch (err) {
      // reload 本身失败（极少数：webContents 在检查与调用之间被销毁）：
      // 不再重试，留给下一次 render-process-gone 或用户手动重开
      logError('crash:reload:failed', err)
    }
  }
  if (delayMs <= 0) {
    run()
    return
  }
  crashReloadTimer = setTimeout(run, delayMs)
}

/**
 * 回收站策略（P0-16 删除链路 / P0-5 原包处置共用）。
 *
 * 首选 `shell.trashItem`：Electron 内置，无外部可执行文件，**打包态（asar）唯一可靠**；
 * `trash` npm 包仅作兜底（shell.trashItem 不可用的平台 / 开发态）。
 * 历史缺陷：曾直接调 trash 包，其 Windows 实现从 asar 内 spawn exe 报 ENOENT，
 * 导致「删除模型」静默失效——详见 `main/trash.ts` 顶部说明。
 */
const trashStrategy: TrashStrategy = {
  trashItem: (p) => shell.trashItem(p),
  packageTrash: async (p) => {
    const { default: trash } = await import('trash')
    await trash(p)
  }
}

/** 原包处置（P0-5 三档）：keep 保留 / delete 彻底删 / recycle 走回收站策略 */
async function disposeArchiveWithStrategy(src: string, mode: Settings['archiveDisposal']): Promise<void> {
  if (mode === 'keep') return
  if (mode === 'delete') {
    await fs.rm(src, { force: true }).catch(() => {})
    return
  }
  try {
    await trashOne(src, trashStrategy)
  } catch (err) {
    // 与 importer 语义一致：失败不阻断导入（原包保留在下载目录），但必须留日志
    console.error('[idbox] 原包入回收站失败，已保留原包：', src, err)
    logWarn('import:archive-recycle-failed', { src })
  }
}

function emitImportEvent(ev: ImportEvent): void {
  win?.webContents.send(IPC.importEvent, ev)
  // `skipped` 也算「该源文件已有结论」：watcher 不能把它的 inflight 占位一直挂着。
  // `cancelled` 同理（2026-10 导入取消）：这一批放弃了这个文件，但**本批次对它已有结论**。
  // 不释放的话，`ArchiveWatcher.inflight` 会随着被取消的条目只增不减 —— 那是个
  // 永远不会被清空的 Set（虽然 'add' 只对新增文件触发、不会立刻造成漏导，
  // 但拖 200 个包点取消就会留下 200 个僵尸路径，下同名的重新下载会被误挡）。
  if (
    ev.status === 'done' ||
    ev.status === 'error' ||
    ev.status === 'skipped' ||
    ev.status === 'cancelled'
  ) {
    watcher.markDone(ev.item)
  }
}

/**
 * 把（已写盘的）settings 推给**所有**窗口（DEF-22-1）。
 *
 * 遍历 + 逐窗口容错的实现在 `main/settingsBroadcast.ts`（纯逻辑、零 electron 依赖，
 * 单测直接喂假窗口数组）。这里只负责把三个真实依赖注进去。
 *
 * @param next 要广播的 settings。**显式传参而不是读模块级 `settings`**：
 *   所有写盘路径共用这一个出口，将来加第三条写入路径时漏发只有一处可见；
 *   而且传参能保证"发出去的正是刚写盘的那一份"，不依赖调用时序。
 *
 * 调用方**必须**在 `saveSettings` 成功之后调（写盘失败要抛在广播之前，
 * 否则界面说改了、重启又变回去）。当前两个调用点：`settings:set` 与 `chooseLibrary`。
 */
function broadcastSettingsChanged(next: Settings): void {
  broadcastSettingsToWindows(next, {
    allWindows: () => BrowserWindow.getAllWindows(),
    channel: IPC.settingsChanged,
    onError: (message) => logWarn('settings:broadcast-failed', { error: message })
  })
}

// ── 导入重复处置（docs/27 T-05）────────────────────────────────────────
//
// 两个模块级状态：
// - `batchChain`：**批次串行锁**（D18）。两个批次并发写同一个 cat2 目录时，
//   `uniqueName` + 批内台账 + 覆盖的「挪旧/落新」会互相踩（尤其覆盖把旧目录改名，
//   另一批正好在读到这个名字）。第二个批次排队等第一个跑完，UI 里它以 pending 挂着。
// - `pendingAsks`：`requestId → 兑现函数`。渲染进程答复 / 超时 / 关窗 / 渲染进程崩溃
//   都从这里收口，保证**任何情况下都不会有 Promise 永久悬挂**（D08）。

/** 重复询问的超时（§4.4：20 行明细 + 逐条判断，60s 会掐断正在认真读的用户） */
const CONFLICT_ASK_TIMEOUT_MS = 120_000

let batchChain: Promise<unknown> = Promise.resolve()
const pendingAsks = new Map<string, (answer: ImportConflictAnswer | null) => void>()

/**
 * 发一次重复询问给渲染层，等用户裁决（§4.3）。
 *
 * - **窗口不可用 → 立刻返回 null**（= 全部跳过），绝不等 120s；
 * - 120s 无人应答 → 兑现 null（= 全部跳过，D08）；
 * - 答复经 `IPC.importConflictAnswer` handler 兑现；过期 requestId 的答复被丢弃（幂等）。
 */
function sendConflictAsk(ask: ImportConflictAsk): Promise<ImportConflictAnswer | null> {
  if (!win || win.isDestroyed() || win.webContents.isDestroyed()) {
    logInfo('import:conflict', {
      requestId: ask.requestId,
      items: ask.items.length,
      batchDefault: ask.batchDefault,
      timedOut: false,
      phase: 'no-window'
    })
    return Promise.resolve(null)
  }
  const target = win
  return new Promise<ImportConflictAnswer | null>((resolve) => {
    const timer = setTimeout(() => {
      pendingAsks.delete(ask.requestId)
      // ── 作废事件（真机 P1 补丁）────────────────────────────────────
      // 超时是主进程**单方面**结束：不通知的话，渲染层的 conflictAsk 仍非 null → 弹窗一直
      // 挂在屏幕上；用户之后点「确定」/「全部取消」只会命中答复 handler 的 stale 分支
      // （幂等丢弃，语义正确），表现却是「点了没反应、弹窗不关」。
      // ⚠️ 只在这里发（超时路径）。`clearPendingAsks()` 走的是渲染进程已崩 / 窗口正在销毁 /
      //    退出中，那三条路要么没有接收方、要么窗口正在销毁 —— 发过去只会在日志里造噪音。
      let notified = false
      if (!target.isDestroyed() && !target.webContents.isDestroyed()) {
        try {
          target.webContents.send(IPC.importConflictExpired, { requestId: ask.requestId })
          notified = true
        } catch (err) {
          // 发送失败只记日志：Promise 必须照常兑现（绝不能让窗口状态影响导入批次收尾）
          logWarn('import:conflict', {
            requestId: ask.requestId,
            phase: 'expire-send-failed',
            error: err instanceof Error ? err.message : String(err)
          })
        }
      }
      logInfo('import:conflict', {
        requestId: ask.requestId,
        items: ask.items.length,
        batchDefault: ask.batchDefault,
        timedOut: true,
        // 是否成功推送了「询问已作废」事件（排障用：false = 弹窗可能仍挂在屏幕上）
        notified,
        phase: 'timeout'
      })
      resolve(null)
    }, CONFLICT_ASK_TIMEOUT_MS)

    pendingAsks.set(ask.requestId, (answer) => {
      clearTimeout(timer)
      resolve(answer)
    })
    logInfo('import:conflict', {
      requestId: ask.requestId,
      items: ask.items.length,
      batchDefault: ask.batchDefault,
      remainingItems: ask.remainingItems,
      timedOut: false,
      phase: 'ask'
    })
    try {
      target.webContents.send(IPC.importConflictAsk, ask)
    } catch (err) {
      // 发送瞬间窗口没了：按超时兜底（绝不把异常漏给整批导入）
      pendingAsks.delete(ask.requestId)
      clearTimeout(timer)
      logWarn('import:conflict', {
        requestId: ask.requestId,
        phase: 'send-failed',
        error: err instanceof Error ? err.message : String(err)
      })
      resolve(null)
    }
  })
}

/**
 * 清场：兑现所有挂起的询问为 `null`（= 全部跳过）并清空表。
 *
 * 三个调用点：`render-process-gone` / `win.on('closed')` / `before-quit`。
 * 渲染进程崩了不能干等 120s（§4.3 / 端到端验收 6）。
 */
function clearPendingAsks(reason: string): void {
  if (pendingAsks.size === 0) return
  const count = pendingAsks.size
  for (const resolve of pendingAsks.values()) resolve(null)
  pendingAsks.clear()
  logWarn('import:conflict:cancelled', { pending: count, reason })
}

// ── 「关闭窗口」询问（2026-11 用户需求）────────────────────────────────
//
// 结构**照抄**上面的 `pendingAsks` / `sendConflictAsk` / `clearPendingAsks` 三段式：
// 主进程问、渲染层答、主进程单方面结束时（超时）显式作废。
//
// 单独一张表（而不是复用 `pendingAsks`）的理由：两者的超时与兜底动作完全不同
// —— 重复询问超时 = 「全部跳过」（数据侧），关窗询问超时 = 「退至后台」（进程侧）。
// 混在一张表里就得在兑现函数里分辨"这条是哪一种询问"，那是两套语义共用一份状态，
// 迟早出错。

/**
 * 关窗询问的超时。
 *
 * 取值 15s：比重复询问的 120s 短得多 —— 这里只有一句文案 + 两个按钮，用户看一眼就能选；
 * 卡住时进程侧每多等一秒，"窗口没反应"的观感就多留一秒，而兜底动作（退至后台）本身
 * 是无损的，早兜底比晚兜底好。
 */
const CLOSE_ASK_TIMEOUT_MS = 15_000

/** `requestId → 兑现函数`（渲染进程答复 / 超时 / 关窗 / 渲染崩溃都从这里收口） */
const pendingCloseAsks = new Map<string, (answer: CloseAnswer | null) => void>()

/**
 * 「弹窗已经开着」闩锁：用户连点 ✕ 时不叠加第二个询问。
 *
 * 关窗拦截是 `preventDefault` + 异步询问，`close` 可能被连点触发多次；没有这个闩锁
 * 会同时挂起多个 Promise、多个 requestId，渲染层弹窗被反复重置。
 */
let closeAskInFlight = false

/**
 * 发一次「关闭窗口」询问给渲染层，等用户裁决（照抄 {@link sendConflictAsk} 的结构）。
 *
 * - **窗口不可用 → 立刻返回 null**（= 按兜底动作 `'tray'` 处理），绝不等 15s；
 * - 15s 无人应答 → 兑现 null 并推 `closeAskExpired`（D08 同纪律：绝不永久悬挂）；
 * - 答复经 `IPC.closeAnswer` handler 兑现；过期 requestId 的答复被丢弃（幂等）。
 */
function sendCloseAsk(): Promise<CloseAnswer | null> {
  if (!win || win.isDestroyed() || win.webContents.isDestroyed()) {
    // 窗口都快没了：没有接收方，直接按兜底动作收场（调用方按 'tray' → hide，安全）
    logWarn('close:ask', { phase: 'no-window' })
    return Promise.resolve(null)
  }
  const target = win
  const requestId = randomUUID()
  // 上一次被记住的选择：只作为文案 / 排序参考传给渲染层（'ask' 档下必然没有，
  // 因为用户一记住就切走了；但设置页手动切回「每次询问」时可能残留旧值 → 一律给 null）
  const payload: CloseAskPayload = { requestId, remembered: null }
  return new Promise<CloseAnswer | null>((resolve) => {
    const timer = setTimeout(() => {
      pendingCloseAsks.delete(requestId)
      // ── 作废事件（同 importConflictExpired 的理由）─────────────────
      // 超时是主进程**单方面**结束：不通知的话渲染层的 closeAsk 仍非 null → 弹窗一直
      // 挂在屏幕上；用户之后点按钮只会命中答复 handler 的 stale 分支（幂等丢弃），
      // 表现却是「点了没反应、弹窗不关」。
      // ⚠️ 只在这里发（超时路径）。`clearPendingCloseAsks()` 走的是渲染进程已崩 /
      //    窗口正在销毁 / 退出中，那三条路要么没有接收方、要么窗口正在销毁 ——
      //    发过去只会在日志里造噪音。
      let notified = false
      if (!target.isDestroyed() && !target.webContents.isDestroyed()) {
        try {
          target.webContents.send(IPC.closeAskExpired, { requestId })
          notified = true
        } catch (err) {
          logWarn('close:ask', {
            requestId,
            phase: 'expire-send-failed',
            error: err instanceof Error ? err.message : String(err)
          })
        }
      }
      // 超时兜底 = 'tray'（安全侧：不退出、只 hide，用户的数据与正在跑的导入都不受影响）
      logWarn('close:ask:timeout', { requestId, notified })
      resolve(null)
    }, CLOSE_ASK_TIMEOUT_MS)

    pendingCloseAsks.set(requestId, (answer) => {
      clearTimeout(timer)
      resolve(answer)
    })
    logInfo('close:ask', { requestId, phase: 'ask' })
    try {
      target.webContents.send(IPC.closeAsk, payload)
    } catch (err) {
      // 发送瞬间窗口没了：按超时兜底（绝不把异常漏给 close 流程）
      pendingCloseAsks.delete(requestId)
      clearTimeout(timer)
      logWarn('close:ask', {
        requestId,
        phase: 'send-failed',
        error: err instanceof Error ? err.message : String(err)
      })
      resolve(null)
    }
  })
}

/**
 * 清场：兑现所有挂起的关窗询问为 `null`（= 按兜底动作 `'tray'` 处理）并清空表。
 *
 * ⚠️ 必须与 {@link clearPendingAsks} **同点调用**：挂着的 Promise 不兑现，`close`
 * 拦截里的 `await sendCloseAsk()` 会永久停住 —— 窗口关不掉、退出流程也卡死。
 * 三个调用点：`win.on('closed')` / `render-process-gone` / `before-quit`。
 */
function clearPendingCloseAsks(reason: string): void {
  if (pendingCloseAsks.size === 0) return
  const count = pendingCloseAsks.size
  for (const resolve of pendingCloseAsks.values()) resolve(null)
  pendingCloseAsks.clear()
  logWarn('close:ask:cancelled', { pending: count, reason })
}

/**
 * 导入取消的「代次」计数器。
 *
 * 每次用户请求取消 +1；批次在开始时快照自己的代次，`shouldStop` 判「代次变了没」。
 * 这样：① 取消能命中所有**当时在跑**的批次（含 watcher 并发批次）；
 *       ② 取消之后才开始的批次快照到新代次 → 天然不受影响，不需要任何"复位"。
 *
 * ## 为什么必须是计数器，不能是一个"批次开始时复位"的布尔开关
 *
 * 监控目录的自动导入走 `runImport([p], { index: [] })`（见 `restartWatcher`），
 * **不经过 `batchChain`**，会和 UI 批次**并发**跑。若用布尔量并在批次开始时复位：
 * 用户在 UI 上点了取消 → 布尔变 true，UI 批次停下；紧接着监控目录来了个新文件，
 * 它一进 `runImport` 就把布尔复位成 false —— 于是**还在收尾的 UI 批次被"复活"**，
 * 继续往下导，用户以为已经停住了。
 *
 * 代次计数器没有这个缺口：取消是"把水位抬高"，每个批次只认自己出生时的水位。
 * 复位这件事根本不存在，也就不可能有人误复位别人。
 *
 * ⚠️ 也不要在任何地方**把计数器赋回 0**（那等于复位）：那会把当前及之前所有批次的
 * 取消状态一次性抹掉，与上面那个 bug 是同一件事的另一种写法。
 * `tests/importCancel.test.ts` ⑱ 用正则钉住了这一点。
 */
let importCancelGen = 0

/**
 * 执行一个导入批次。
 *
 * `ctx` = 渲染层算好的判重快照（docs/27）：不传 → 完全不判重、不询问，
 * 行为与 0.6.9 逐字节等价（D21）。主进程**不自己扫盘**（D22）。
 */
async function runImport(paths: string[], ctx?: ImportConflictContext): Promise<Asset[]> {
  // 出生时快照取消代次：只有**本批次开始之后**发生的取消才会命中它。
  // 必须在任何 await / 任何磁盘动作之前取，否则"取快照"和"用户点取消"会打架。
  const myGen = importCancelGen
  // 一批一个询问门：聚合窗口、逐键复用、超时锁定都只在本批次内生效
  const gate = createConflictGate({ sendAsk: sendConflictAsk })
  try {
    const assets = await importPaths(paths, {
      libraryDir: settings.libraryDir,
      sevenZipPath: settings.sevenZipPath ?? findSevenZip(),
      archiveDisposal: settings.archiveDisposal,
      defaultSource: settings.defaultSource,
      codepage: settings.codepage,
      timeoutMs: settings.extractTimeoutMs,
      maxBytesForJsFallback: settings.maxBytesForJsFallback,
      spaceSafetyFactor: settings.spaceSafetyFactor,
      // §3.6 导入 tab「同时解压任务数」stepper（默认 2，旧档无此键时回退 importer 内置值）
      concurrency: settings.extractConcurrency ?? DEFAULT_CONCURRENCY,
      // T04 核心接线点：真实缩略图服务注入（原来是 placeholderEnsureThumb）
      ensureThumb: (id, coverAbs) => ensureThumb(id, coverAbs, { maxPx: settings.thumbMaxPx }),
      // P0-16/P0-5：原包处置走回收站策略（shell.trashItem 优先，打包态可靠）
      disposeArchive: disposeArchiveWithStrategy,
      // docs/27：判重快照 + 询问门 + 覆盖时旧目录进**系统回收站**（D11，不进库内 .trash）
      conflictContext: ctx,
      askConflict: (query) => gate.ask(query),
      trashFolder: (abs) => trashOne(abs, trashStrategy),
      warn: (event, context) => logWarn(event, context),
      // 取消探针（代次比较）：返回 true = 不要再开始新条目。
      // ⚠️ 只影响"还没领到手上的"条目；`importOne` 一旦开始就会跑完并正常落库。
      shouldStop: () => importCancelGen !== myGen,
      emit: emitImportEvent
    })
    // ── 导入批次结束通知（import:batchDone，共享通道）──────────────────────
    // 批次结束后**通知渲染层**驱动各类后台后置任务（知末封面流水线 / 三源交叉验证 /
    // 插件索引快照等）：这里只 `send`（fire-and-forget），**不 await 任何网络请求**，
    // 导入耗时与后置任务无关。覆盖两条导入入口：UI 的 import:paths 与监控目录
    // （watcher 直接调 runImport）。
    try {
      win?.webContents.send(IPC.importBatchDone, { count: assets.length })
    } catch {
      /* 窗口已销毁：忽略（导入本身已成功） */
    }
    return assets
  } finally {
    // 批次结束（含异常）：兑现所有还挂着的询问，绝不留 pending
    gate.cancelAll()
  }
}

function restartWatcher(): void {
  watcher.stop()
  if (settings.watchEnabled && settings.watchDir) {
    watcher.start(settings.watchDir, (p) => {
      // docs/27 D19：监控目录的自动导入**不弹窗**（后台任务弹窗会在用户不在电脑前时
      // 长期挂起），固定按现状「同时存在并重命名」。显式传空快照 = 不判重、不询问，
      // 与不传 ctx 完全等价（D21），写出来是为了让后来者一眼看到这是刻意的。
      void runImport([p], { index: [] })
    })
  }
}

/**
 * SketchUp 插件收件箱（`docs/probe/su-export-to-idbox.md` 方案 A）的启动入口。
 *
 * 三件事：① 起 chokidar 监听 `%APPDATA%\idbox_export\incoming`；② 启动扫描存量
 * （插件在 ID BOX 没开时写下的任务）；③ 每发现一个完整任务就 `send` 给渲染层。
 *
 * 派发是 **at-least-once**：渲染层还没订阅时 `webContents.send` 会静默丢弃，所以
 * `inbox.ts` 里的派发器会每 3 秒重发直到收到 `inbox:ack`（渲染层按 jobId 去重）。
 * 这里只负责把"发到哪个窗口"接上 —— 窗口重建 / 尚未创建时返回即可，重发会兜住。
 *
 * 与库目录无关：`incoming` 在 `%APPDATA%` 下，库目录没设置也照常监听（任务先攒着，
 * 等用户选完库再点更新/导入）。所以这里**不加任何 `if (settings.libraryDir)` 分支**。
 */
function startInbox(): void {
  void startInboxWatcher((job) => {
    const target = win
    if (!target || target.isDestroyed()) return
    try {
      target.webContents.send(IPC.inboxJob, job)
    } catch {
      /* 渲染进程正在重启：下一次重发会补上 */
    }
  }).catch((err: unknown) => {
    // 监听起不来不致命：下次启动的存量扫描仍会把任务收下
    logWarn('inbox:start-failed', { err: err instanceof Error ? err.message : String(err) })
  })
}

// ── SketchUp 插件「使用记录」回传（插入一次 = 用过一次，累加计数）──────────────

/**
 * `%APPDATA%\idbox_export\usage` 的绝对路径（`appData` 在**主进程**解析后注入）。
 *
 * ⚠️ 用 `app.getPath('appData')` 而**不是** `userData`：契约要求 `idbox_export\` 与
 * `idbox\` **同级**，而 `userData` 恰好就是 `%APPDATA%\idbox`（与 `inbox.ts:inboxRootDir` 同款）。
 */
function inboxUsageDir(): string {
  return resolveInboxUsageDir(app.getPath('appData'))
}

/** 日志注入（`main/inboxUsage.ts` 刻意不 import electron，见该文件头注） */
const inboxUsageDeps: InboxUsageDeps = {
  warn: (message, context) => logWarn(message, context),
  info: (message, context) => logInfo(message, context)
}

/** 使用记录 watcher 句柄（`will-quit` 里关掉） */
let inboxUsageWatcher: InboxUsageWatchHandle | null = null

/** 派发到主窗口（窗口重建 / 尚未创建时直接返回：文件没被 ack 就不会删，下次启动会重发） */
function sendInboxUsage(ev: InboxUsageEvent): void {
  const target = win
  if (!target || target.isDestroyed()) return
  target.webContents.send(IPC.inboxUsage, ev)
}

/**
 * 使用记录通道的启动入口：① 起**独立的** watcher 只盯 `usage\`；② 扫一遍存量并逐条 send。
 *
 * 顺序是**先起 watcher 再扫存量**（与 `startInbox` → `startInboxWatcher` 内部同款）：
 * 反过来的话，两步之间插件写下的那一条会漏（扫描已走完、watcher 还没听）。
 * 两步之间重复发同一条由 `main/inboxUsage.ts` 的 `dispatched` 集合挡住
 * —— 重复 send 会让用户的使用次数被多算一次，这是本功能**唯一**不可接受的错误。
 *
 * 与库目录无关（`usage\` 在 `%APPDATA%` 下）：库目录没设置也照常收，攒着等渲染层消费。
 *
 * ⚠️ **绝不与 `incoming\` 的 watcher 共用**：`startInboxWatcher` 一行未改，
 * 本函数只是**新增**的一条并行链路（零回归风险是硬要求）。
 */
function startInboxUsage(): void {
  const dir = inboxUsageDir()
  void startInboxUsageWatcher(dir, sendInboxUsage, inboxUsageDeps)
    .then((handle) => {
      inboxUsageWatcher = handle
      // 起不来（active:false）时**仍然扫描**：存量记录不该因为监听失败而丢。
      return dispatchStoredInboxUsage(dir, sendInboxUsage, inboxUsageDeps)
    })
    .then((r) => {
      if (r.sent > 0 || r.bad > 0) {
        logInfo('inbox:usage:started', { dir, ...r, watchActive: inboxUsageWatcher?.active === true })
      }
    })
    .catch((err: unknown) => {
      // 使用统计是附属行为：任何异常都只 warn，绝不影响启动与导出通道
      logWarn('inbox:usage:start-failed', { err: err instanceof Error ? err.message : String(err) })
    })
}

/**
 * 拖出图标的**最后兜底**：把 `resources/drag-icon.png`（64×64 RGBA）以 base64 内嵌，
 * 保证即使打包漏带资源 / 用户删了文件，拖出也不会因为缺 icon 而失败。
 */
const EMBEDDED_DRAG_ICON_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAEAAAABACAYAAACqaXHeAAAAWElEQVR4nO3QQREAIAwEsepDGgKxAxb66vFIZtbAVgEAAAA03c8YYIAB2QFnr9EMMMAAAwwwwAADDDDAAAMMMMAAAwwwwAADDDDAgNyANAMMMAAAAACg5QGtM3TztR4UtwAAAABJRU5ErkJggg=='

/** 拖出图标的解析结果（埋点要记录用的是哪一档、文件是否真的存在） */
export interface DragIconResolution {
  icon: string | NativeImage
  /** 缩略图 / resources 兜底 / 内嵌 base64 / 渲染层预热的卡片位图 */
  kind: 'thumb' | 'fallback' | 'embedded' | 'card'
  /**
   * 图标来源文件路径；embedded 档为 null（图标来自内存）。
   * card 档是主进程刚落盘的 Temp 文件路径（Windows 只认「icon 为路径」那条分支），
   * 交给 startDrag 前必须先过 `guardDragIconPath` 自验（见 dragStart 处理器内注释）。
   */
  path: string | null
  /** 来源文件是否真的存在于磁盘（embedded 档恒为 false） */
  exists: boolean
}

/**
 * 拖出时的拖拽图标：优先用该资产自己的缩略图 → 回退 `resources/drag-icon.png`（T01 已建）
 * → 再回退内嵌 base64。Electron 的 `Item.icon` 是**必填**且 macOS 上不允许空图，
 * 所以这里必须永远返回一个非空图标。
 *
 * 返回解析细节（而不只是图标）是为了 `drag:start` 埋点：闪退现场需要知道
 * 当时用的是哪一档图标、文件在不在（缺图标也是 startDrag 崩溃的嫌疑之一）。
 */
function resolveDragIcon(thumbName: string | null | undefined): DragIconResolution {
  if (thumbName) {
    const p = path.join(thumbsDir(), thumbName)
    if (existsSync(p)) return { icon: p, kind: 'thumb', path: p, exists: true }
  }
  const fallback = path.join(app.getAppPath(), 'resources', 'drag-icon.png')
  if (existsSync(fallback)) return { icon: fallback, kind: 'fallback', path: fallback, exists: true }
  return {
    icon: nativeImage.createFromBuffer(Buffer.from(EMBEDDED_DRAG_ICON_BASE64, 'base64')),
    kind: 'embedded',
    path: null,
    exists: false
  }
}

/** 拖出物件的字节数（stat 失败/不是文件 → null，埋点绝不因此抛错） */
function sizeBytesOrNull(file: string): number | null {
  try {
    const st = statSync(file)
    return st.isFile() ? st.size : null
  } catch {
    return null
  }
}

/**
 * 预渲染「拖拽卡片」PNG 的体积上限。
 *
 * 168×210 @2x 的 RGBA PNG 实际 < 300KB；8MB 只是防御被注入的超大 payload
 * （解码一张超大图会卡住主线程，而 `startDrag` 必须在同步段里返回）。
 */
const MAX_DRAG_CARD_BYTES = 8 * 1024 * 1024

/**
 * 渲染层 hover 预热好的卡片 PNG → 拖拽图标（v0.5.4）。
 *
 * ## 为什么必须落成临时文件再传路径（2026-10-21 用户第三次反馈后定位）
 *
 * 原来直接把 `nativeImage.createFromBuffer()` 的 NativeImage 交给
 * `webContents.startDrag({ icon })`。日志显示 `iconKind: "card"`、图片也解码成功，
 * 但用户实测拖起来的仍是 **Windows 默认那张「文件图标 + 文件名」占位图**
 * （固定约 100×145 的深色框，中间一张缩略图，底下文件名）—— 说明 Windows 侧
 * **没有采用这个 NativeImage**。改成先把 PNG 写进临时文件、把**路径**传给 icon，
 * 走的是 Electron 支持的「icon 为文件路径」那条分支，Windows 才会拿它当拖拽影像。
 *
 * 临时文件固定一个名字、每次拖拽覆盖（拖拽是同步段，必须 `writeFileSync`）；
 * 内容只是一张 176×176 的卡片，几 MB 上限已在调用前校验。
 *
 * 任何一步失败都返回 `null`，交给调用方回退 `resolveDragIcon(thumbName)`。
 */
function resolveDragCard(cardPng: unknown): DragIconResolution | null {
  if (!(cardPng instanceof Uint8Array) || cardPng.byteLength === 0) return null
  if (cardPng.byteLength > MAX_DRAG_CARD_BYTES) {
    logWarn('drag:start:card-too-large', { bytes: cardPng.byteLength })
    return null
  }
  const buf = Buffer.from(cardPng)
  try {
    const image = nativeImage.createFromBuffer(buf)
    if (image.isEmpty()) {
      logWarn('drag:start:card-decode-empty', { bytes: cardPng.byteLength })
      return null
    }
  } catch (err) {
    logWarn('drag:start:card-decode-failed', {
      bytes: cardPng.byteLength,
      error: err instanceof Error ? err.message : String(err)
    })
    return null
  }
  try {
    const file = path.join(app.getPath('temp'), 'idbox-drag-card.png')
    writeFileSync(file, buf)
    return { icon: file, kind: 'card', path: file, exists: true }
  } catch (err) {
    logWarn('drag:start:card-write-failed', {
      bytes: cardPng.byteLength,
      error: err instanceof Error ? err.message : String(err)
    })
    // 写盘失败也不要让拖拽失效：退回 NativeImage 那条老路（至少不是裸缩略图）
    try {
      return { icon: nativeImage.createFromBuffer(buf), kind: 'card', path: null, exists: false }
    } catch {
      return null
    }
  }
}


/**
 * 崩溃现场捕获 + staging 三重清理（K2）。
 *
 * 2026-10 变更（拖出闪退取证）：**不再在 `uncaughtException` 里 `process.exit(1)`**。
 * 桌面应用直接死掉会让用户丢掉未保存的工作，也丢掉了"日志能不能冲刷完"的机会；
 * 现在只记 `error` + `fatal` 标记、同步冲刷日志、清 staging，然后**继续运行**。
 *
 * `gpu-process-crashed` 在 Electron 33 已移除（Electron 10 起由 `child-process-gone` 取代），
 * 因此这里**不挂**该事件，GPU 崩溃由 `child-process-gone` 覆盖（type = 'GPU'）。
 */
function installCrashHandlers(): void {
  const cleanup = (): void => {
    // 退出流程开始：崩溃自动恢复必须立刻停手（否则关窗时 render-process-gone
    // 会把正在销毁的窗口又 reload 回来，用户看到"关不掉"）
    appQuitting = true
    clearCrashTimers()
    // 退出前必须把挂起的重复询问兑现掉，否则正在等答复的批次会卡在 await 上，
    // `cleanupStaging` 会把它的 staging 删掉而 Promise 永远不返回（docs/27 §4.3）
    clearPendingAsks('before-quit')
    // 退出流程里挂着的关窗询问同样必须兑现：不兑现 → `close` handler 的 await 停住，
    // 窗口既不销毁也不 hide，`window-all-closed` 永远不来，进程退不掉。
    clearPendingCloseAsks('before-quit')
    void cleanupStaging(settings.libraryDir)
  }
  app.on('before-quit', cleanup)

  process.on('uncaughtException', (err) => {
    console.error('[idbox] uncaughtException', err)
    logError('fatal:uncaughtException', err, {
      fatal: true,
      libraryDir: settings.libraryDir,
      stack: err?.stack ?? null
    })
    // 进程随时可能被系统收走：同步冲刷队列，保证这条 error 一定落盘
    flushLogsSync()
    cleanup()
    // 故意不终止进程：吞掉异常、保留窗口，让用户还能导出日志 / 保存工作
    // （退出码只能由用户主动关闭窗口产生，日志里已用 fatal:true 标记这条现场）
  })

  process.on('unhandledRejection', (err) => {
    console.error('[idbox] unhandledRejection', err)
    logError('unhandledRejection', err, { fatal: false })
    flushLogsSync()
    cleanup()
  })

  // 渲染进程崩溃（含 OOM / 被系统 kill）：reason + exitCode 是唯一线索
  app.on('render-process-gone', (_event, webContents, details) => {
    const reason = details?.reason ?? null
    logError('process:render-gone', undefined, {
      reason,
      exitCode: details?.exitCode ?? null,
      webContentsId: webContents?.id ?? null,
      url: (() => {
        try {
          return webContents?.getURL?.() ?? null
        } catch {
          return null
        }
      })()
    })
    // 渲染进程没了 = 没人能回答重复询问：**立刻**全按「跳过」收尾，绝不干等 120s
    // （docs/27 §4.3 / 端到端验收 6：kill 渲染进程后主进程要立即收尾）
    clearPendingAsks('render-gone')
    // 渲染进程没了 = 没人能答关窗询问：同样立刻按兜底动作收场，绝不干等 15s
    clearPendingCloseAsks('render-gone')
    // 新一轮崩溃开始：旧"稳定观察"定时器必须停掉，否则它会在本轮崩溃后把历史清零，
    // 把退避上限绕过去（= 循环崩溃）
    if (stableTimer !== null) {
      clearTimeout(stableTimer)
      stableTimer = null
    }

    // 只处理主窗口的崩溃；其他 webContents（极少数隐藏窗口）只留日志
    if (!win || win.isDestroyed() || webContents !== win.webContents) {
      logWarn('crash:recovery:skipped', {
        reason,
        why: '不是主窗口的渲染进程，无法自动恢复'
      })
      flushLogsSync()
      return
    }

    const now = Date.now()
    const decision = decideCrashRecovery({
      reason,
      now,
      history: crashHistory,
      quitting: appQuitting
    })

    if (decision.action === 'ignore') {
      logWarn('crash:recovery', {
        action: 'ignore',
        reason: decision.reason,
        why: decision.why,
        crashesInWindow: crashHistory.length
      })
      flushLogsSync()
      return
    }

    // 进入历史：这一条代表"本次已经消耗了一次自动恢复额度"。
    // 先记账再排定时器，保证退避期间若窗口被关/再崩，计数不会漏。
    crashHistory.push(now)

    logWarn('crash:recovery', {
      action: decision.action,
      reason: decision.reason,
      why: decision.why,
      attempt: decision.attempt,
      delayMs: decision.action === 'reload' ? decision.delayMs : 0,
      crashesInWindow: decision.crashesInWindow,
      windowMs: CRASH_WINDOW_MS,
      maxPerWindow: MAX_RELOADS_PER_WINDOW
    })
    // 先冲刷：reload 会销毁当前渲染进程，这条现场必须已经落盘
    flushLogsSync()

    if (decision.action === 'reload') {
      scheduleCrashReload(decision.delayMs)
      return
    }

    showCrashGiveUpDialog({
      reason: decision.reason,
      crashesInWindow: decision.crashesInWindow,
      attempt: decision.attempt
    })
  })

  // 子进程（GPU / utility / plugin）崩溃
  app.on('child-process-gone', (_event, details) => {
    logError('process:child-gone', undefined, {
      type: details?.type ?? null,
      reason: details?.reason ?? null,
      exitCode: details?.exitCode ?? null,
      serviceName: details?.serviceName ?? null,
      name: details?.name ?? null
    })
    flushLogsSync()
  })
}

/**
 * 把主窗口唤回前台（托盘单击 / 托盘菜单「显示主窗口」/ 第二个实例启动都走这里）。
 *
 * `win` 已销毁（用户选了「彻底退出」后关窗，但进程还没退完）时直接返回 —— 绝不 `new` 一个
 * 新窗口，否则托盘单击会凭空造出第二份界面。
 */
function showMainWindow(): void {
  if (!win || win.isDestroyed()) return
  // 窗口被重新显示 = 「退至后台」这段临时状态结束：清掉标记，
  // 之后 `syncTrayWithSettings` 恢复按 `closeBehavior` 正常收口（'ask' 档会按需销毁托盘）。
  backgroundHold = false
  if (win.isMinimized()) win.restore()
  win.show()
  win.focus()
}

/**
 * 创建系统托盘图标（「关闭窗口时退至后台」的常驻入口）。
 *
 * 四个决定，改动前必读：
 * 1. **只在 `settings.closeBehavior === 'tray'` 时创建**（由 {@link syncTrayWithSettings}
 *    统一判定）：选了「彻底退出」的用户不该在任务栏托盘区多出一个 ID BOX 图标 ——
 *    那会让人以为"软件没关掉"。切换是即时生效的：`settings:set` 里先同步托盘再广播，
 *    所以用户在设置页点「退至后台」的那一刻图标就出现了，不会出现"窗口已 hide、图标还没建"
 *    的空档。**第一次点 ✕ 之前图标一定已经存在**，这是这条链路的安全前提。
 * 2. **图标从 `resources/tray.png` 读**（`build/icon.png` 不在打包 files 白名单里、
 *    `renderer/assets` 的资源构建后被 hash 改名，两者路径都不稳定）。`resources`
 *    整个目录都在 `package.json` 的 files 里，dev（`app.getAppPath()` = 项目根）与打包后
 *    （asar 根）同一条相对路径都成立 —— 与 `drag-icon.png` 同一先例。
 * 3. **读不到图就不建托盘**：`new Tray(空 nativeImage)` 会抛异常，宁可没有托盘图标
 *    （此时 `closeBehavior='tray'` 只表现为关窗后进程还在：再启动一次走 `second-instance`
 *    会把藏起来的窗口 `show()` 回来，任务管理器也能结束），也绝不让启动流程崩掉。
 * 4. **幂等**：已有 `tray` 直接返回，`syncTrayWithSettings` 可以放心地被反复调用。
 */
function createTray(): void {
  if (tray) return
  const iconPath = path.join(app.getAppPath(), 'resources', 'tray.png')
  let img = nativeImage.createFromPath(iconPath)
  if (img.isEmpty()) {
    logWarn('tray:icon:missing', { iconPath })
    return
  }
  // 托盘图标按 16/24/32 物理像素显示（100% / 150% / 200% 缩放）；先按 32 收一遍，
  // 让 Electron 拿一张尺寸稳定的图去缩放，避免直接缩 256 时的模糊与内存浪费。
  img = img.resize({ width: 32, height: 32 })
  tray = new Tray(img)
  tray.setToolTip('ID BOX')
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: '显示主窗口', click: () => showMainWindow() },
      { type: 'separator' },
      {
        label: '退出',
        click: () => {
          // 置真之后 `close` 拦截不再 preventDefault，窗口真的销毁 → `window-all-closed`
          // → 进程退出（`before-quit` 里还会再置一次，这里先置是为了让 close 事件本身放行）
          appQuitting = true
          app.quit()
        }
      }
    ])
  )
  // 单击唤回（Windows 惯例；双击与单击等价，不用另挂）
  tray.on('click', () => showMainWindow())
  logInfo('tray:created', { iconPath })
}

/**
 * 销毁托盘图标（只是移除常驻入口，**不影响窗口与进程**）。
 *
 * 三处调用：切回 `'quit'` 时（{@link syncTrayWithSettings}）、退出流程（`will-quit`）、
 * 未来的热重载场景。幂等：没有 `tray` 时什么都不做。
 */
function destroyTray(): void {
  if (!tray) return
  tray.destroy()
  tray = null
  logInfo('tray:destroyed')
}

/**
 * 让托盘图标的存在与 `settings.closeBehavior` 保持一致（设置页切换后即时生效）。
 *
 * `'tray'`  → 建图标（幂等）；
 * `'quit'` / `'ask'` → 销毁图标，**并且如果窗口此刻正隐藏在后台，必须先把它显示出来**：
 *             否则用户刚把开关切回「彻底退出」/「每次询问」，图标已消失、窗口又不可见 ——
 *             两份入口同时没了，用户只能去任务管理器结束进程。
 *             `closeBehavior` 的语义只是"点 ✕ 时怎么处理"，不是"把窗口藏起来"，
 *             所以这里 `show()` 是唯一正确的收尾（窗口本来就可见时 `wasHidden=false`，不做多余动作）。
 *
 * ⚠️ 唯一的例外是 `'ask'` 档下"用户刚在弹窗里选了「退至后台」、但没勾记住"——
 * 那种情况下 `closeBehavior` 仍是 `'ask'`，而窗口**必须**保持隐藏、托盘图标**必须**留着
 * （用户明确表达了"退至后台"）。这条由 {@link backgroundHold} 标记，本函数看到它就直接
 * 放行，什么都不销毁、什么都不唤回。标记在下一次「窗口被重新显示」时自动清除。
 *
 * 调用点：启动（`whenReady`）、每次 `settings:set`（在广播之前 —— 渲染层收到广播时
 * 主进程侧副作用必须已经就位）、关窗弹窗记住选择之后。
 */
function syncTrayWithSettings(): void {
  if (settings.closeBehavior === 'tray') {
    createTray()
    return
  }
  // 'ask' 档 + 用户明确选了「退至后台」：托盘与隐藏都是用户要的状态，不许推翻
  if (backgroundHold) return
  // 先记下可见性再销毁：销毁与"窗口还藏着"是两件独立的事，顺序不能反
  const wasHidden = win !== null && !win.isDestroyed() && !win.isVisible()
  destroyTray()
  if (wasHidden) showMainWindow()
}

/**
 * 把窗口收进后台（= 用户理解的「退至后台」）：**先保证有托盘图标，再 hide**。
 *
 * ⚠️ 顺序与 `createTray()` 头注第 1 条的安全前提直接相关：`closeBehavior === 'tray'`
 * 时图标在启动 / 切档时就建好了，hide 之前一定存在；但 **`'ask'` 档下托盘图标根本不会
 * 被创建**（{@link syncTrayWithSettings} 只认 `'tray'`）—— 用户在弹窗里选「退至后台」、
 * 又没勾「记住我的选择」时，`closeBehavior` 仍是 `'ask'`，若这里直接 `hide()`，
 * 窗口不可见 + 托盘无图标 = **两份入口同时消失**，用户只能去任务管理器结束进程
 * （正是 `syncTrayWithSettings` 里那段注释要防的事故）。
 *
 * 所以「收进后台」这个动作自己负责补齐入口：`createTray()` 幂等，已有图标时什么都不做。
 * 图标读不到时它自己放弃（`tray:icon:missing`），此时 `second-instance`（再启动一次）
 * 仍能把窗口唤回 —— 与既有的兜底入口一致。
 *
 * 同时置 {@link backgroundHold}：让这条**临时**的后台态在后续 `settings:set` 触发的
 * `syncTrayWithSettings()` 里不被推翻（否则用户改个主题就会把窗口从后台弹出来、
 * 托盘图标也被销毁 —— 而他刚刚才明确选了"退至后台"）。
 *
 * 两个"什么都不做"的前置条件：
 * - **退出中**（`appQuitting`）：`before-quit` 会把挂起的询问兑现成 null → 走到这里。
 *   退出链路上不该凭空造一个托盘图标（`will-quit` 紧接着又会销毁它，只剩日志噪音）；
 * - **窗口已销毁**（`window-closed` / `render-gone` 把询问兑现成 null 之后的续跑）：
 *   没有可唤回的窗口，hide 与托盘都没有意义，直接返回（close 事件本身已经收场）。
 */
function hideToBackground(): void {
  if (appQuitting) return
  if (!win || win.isDestroyed()) return
  createTray()
  // 只在 `'ask'`（或 `'quit'`）档下标记：`'tray'` 档下 `syncTrayWithSettings` 本来
  // 就会保留托盘，不需要这个标记，留个 true 只会让人以为"这里有额外语义"。
  if (settings.closeBehavior !== 'tray') backgroundHold = true
  win.hide()
}

function createWindow(): void {
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1080,
    minHeight: 680,
    // UI 规范 v0.2 §3.1/§4-2：无边框窗口，软件内自绘窗口控制（WindowControls.tsx），
    // 顶栏 -webkit-app-region: drag 负责拖动，交互元素 no-drag。
    frame: false,
    backgroundColor: '#f8fafc',
    // DEV 假数据截图会话（IDBOX_DEV_DATA=1 + --user-data-dir）给标题加标记，
    // 方便 desktopCapturer 按标题精确区分假 dev 窗口与真实实例（两者标题都是 ID BOX）。
    title: process.env['IDBOX_DEV_DATA'] === '1' ? 'ID BOX Preview' : 'ID BOX',
    webPreferences: {
      preload: path.join(app.getAppPath(), 'out/preload/index.cjs'),
      sandbox: false,
      contextIsolation: true
    }
  })

  // ── 关闭窗口行为（设置·外观「窗口与后台」）────────────────────────────
  //
  // 三档（`settings.closeBehavior`）：
  // - `'ask'`（**默认**）→ 拦下 close、弹窗问用户「退至后台 / 彻底退出」，选了才执行；
  // - `'quit'`          → 放行，窗口真的销毁（= 新增本设置之前的行为）；
  // - `'tray'`          → 拦截 close、**只 hide 不 destroy**。
  //
  // ⚠️ 为什么 tray 档必须是 hide 而不是 `win.destroy()`：下面的 `closed` 处理器会把
  // `appQuitting` 永久置真（那是「窗口真的没了 ⇒ 别再自动恢复崩溃」的判据），一旦
  // destroy，崩溃自动恢复（DEF-19-5）与 `before-quit` 的清理判断都会永久失效。
  // hide 不触发 `closed`，窗口对象与 webContents 都活着 —— 从托盘唤回是"同一份界面"，
  // 渲染层状态（滚动位置 / 选中项 / 未保存草稿）全部保留，也不需要重新 load。
  //
  // `appQuitting` 是唯一放行条件：托盘菜单「退出」、`before-quit`、崩溃重启等所有
  // **真实退出路径**都会先置真，因此"常驻后台的用户点托盘『退出』"仍然能正常退出，
  // 不会被这些拦截挡回去。
  win.on('close', (e) => {
    if (appQuitting) return
    const behavior = settings.closeBehavior
    if (behavior !== 'ask') {
      if (behavior !== 'tray') return // 'quit' → 放行
      e.preventDefault()
      win?.hide()
      return
    }
    // 'ask' 档：一律先拦下（异步询问期间窗口不能真的关掉）
    e.preventDefault()
    // 弹窗已经开着：再点 ✕ 什么都不做（不叠加第二个询问、不重置已开的那一个）
    if (closeAskInFlight) return
    closeAskInFlight = true
    void (async () => {
      try {
        const answer = await sendCloseAsk()
        // 超时 / 无窗口 / 渲染层没答 → 安全侧「退至后台」：不退出，用户的数据与
        // 正在跑的导入 / 分类都不受影响，随时可以从托盘或再启动一次唤回
        const action: Exclude<CloseBehavior, 'ask'> =
          answer?.action === 'quit' ? 'quit' : 'tray'
        if (answer?.remember) {
          // 「以后不再询问」：把本次动作落进设置，并让主进程侧副作用（托盘图标）
          // 与渲染层广播就位 —— 与 `settings:set` handler 同一条链路，顺序也一样：
          // 先写盘、再同步托盘、最后广播（广播之后渲染层读到的必须是最终状态）。
          settings = normalizeSettings({ ...settings, closeBehavior: action })
          await saveSettings(settings)
          syncTrayWithSettings()
          broadcastSettingsChanged(settings)
          logInfo('close:ask:remember', { action })
        }
        if (action === 'quit') {
          // 先置真让**这一次** close 放行（`app.quit()` 会再触发一次 close 事件，
          // 不置真会被本拦截重新问一遍 —— 那就成了"选彻底退出又弹窗"的死循环）
          appQuitting = true
          app.quit()
        } else {
          // ⚠️ 不能裸 `win?.hide()`：'ask' 档下托盘图标还没建，
          // 裸 hide 会让"窗口没了、托盘也没有"，用户找不回来（见 hideToBackground 注释）
          hideToBackground()
        }
      } catch (err) {
        // 询问 / 写盘链路上的任何异常都不许把窗口卡在"关不掉也退不掉"的状态：
        // 兜底走「退至后台」（安全侧，进程与数据都还在，且同样补齐托盘入口）
        logWarn('close:ask:failed', {
          error: err instanceof Error ? err.message : String(err)
        })
        hideToBackground()
      } finally {
        closeAskInFlight = false
      }
    })()
  })

  // 最大化状态广播：WindowControls 切 □ / ❐ 图标（§3.1 加分项）
  const sendMaximized = (): void => {
    win?.webContents.send(IPC.winMaximizedEvent, win?.isMaximized() ?? false)
  }
  win.on('maximize', sendMaximized)
  win.on('unmaximize', sendMaximized)

  // 窗口关掉 = 没人能回答重复询问（docs/27 §4.3）：立即按「跳过」收尾
  win.on('closed', () => {
    // 窗口没了：崩溃恢复的定时器必须清掉。否则退避中的 reload 会在 `win` 已销毁后
    // 触发（碰 webContents 抛异常），"稳定观察"也会在进程退出前继续跑。
    appQuitting = true
    clearCrashTimers()
    clearPendingAsks('window-closed')
    clearPendingCloseAsks('window-closed')
  })

  // 每次页面加载完成都重新起"稳定观察"：只有 reload 之后才需要观察，
  // 历史为空时 `armStableTimer` 直接返回，不会平白多一个定时器。
  win.webContents.on('did-finish-load', () => {
    armStableTimer()
  })

  const devUrl = process.env['ELECTRON_RENDERER_URL']
  if (devUrl) {
    win.loadURL(devUrl)
  } else {
    win.loadFile(path.join(app.getAppPath(), 'out/renderer/index.html'))
  }

  // ── 材质大类合并：启动**只读探测**（docs/14 §2.3.6） ──────────────────
  // 只 stat/readdir 两个历史目录，有货才发 notice 给渲染层；**绝不在启动时搬**
  // （≤50 由渲染层自动触发、>50 提示用户去设置页；搬移必须由 IPC 显式调用）。
  win.webContents.once('did-finish-load', () => {
    void (async () => {
      // 库目录为空时不要探测：path.resolve('') 会变成 cwd，等于去扫启动目录
      if (!settings.libraryDir) return
      try {
        const info = await detectMaterialMerge(settings.libraryDir)
        if (info.needMerge) win?.webContents.send(IPC.materialMergeNotice, info)
      } catch {
        /* 只读探测失败静默：迁移失败不得阻塞启动，下轮启动再试 */
      }
    })()
  })
}

/**
 * 首个实例的完整启动流程（纯搬运：原逻辑一行未改）。
 *
 * 只在拿到单实例锁后调用 —— 第二个实例连 scheme 注册、staging 清理、窗口创建都不做，
 * 绝不碰 userData（两个进程共用同一份 IndexedDB 会导致 `init()` reject、界面永久卡在
 * 「正在加载…」）。
 */
/**
 * 初始化插件写盘排期器（docs/39 §2.2）。
 *
 * 两个关键决定，都不许后人改动：
 * 1. **拿不到 APPDATA 就放弃**（返回 null）——绝不回落到猜测路径。插件是纯读方，它自己读
 *    `ENV['APPDATA']`；两侧读同一来源才不会漂移。非 Windows 上这里直接返回，插件目录不存在
 *    是预期行为，只记一条 warn。
 * 2. **开关关也要建器**：`pluginIndexEnabled` 在同一会话里会被打开（设置页勾上 → `settings:set`），
 *    上下文按次读取（见 `createPluginWriter`），所以勾上后下一次触发就生效、不需要重启。
 *    若"关了就不建器"，用户必须重启才能用上 —— 那是不可接受的。
 *
 * 启动写一次（A1）由渲染层的 `init()` 上报 `startup` 触发：记录在 Dexie 里，主进程读不到，
 * 所以主进程只负责"把排期器备好"，不自己造内容（§2.1 定案）。
 */
function initPluginWriter(): void {
  const dir = pluginRootDir()
  if (!dir) {
    logWarn('plugin:writer:no-root', { reason: 'APPDATA 不可用（非 Windows 或未注入环境变量）' })
    return
  }
  createPluginWriter(() => ({
    dir,
    appVersion: app.getVersion(),
    libraryRoot: settings.libraryDir,
    pluginIndexEnabled: settings.pluginIndexEnabled,
    thumbsRoot: thumbsDir()
  }))
  logInfo('plugin:writer:ready', { dir, pluginIndexEnabled: settings.pluginIndexEnabled })
}

function bootstrap(): void {
  // 诊断日志**尽早**初始化（在 loadSettings 之前）：启动阶段的崩溃同样需要现场。
  // 此时还不知道 verboseLogging，先按默认 info 记，读到设置后再校正级别。
  initLogger()

  // 第二个实例启动时：把已有窗口唤到前台，然后自己退出（由 Electron 自动触发 quit）
  app.on('second-instance', () => {
    // `isDestroyed()` 必须挡在最前面：对已销毁的 BrowserWindow 调 `isVisible()` /
    // `restore()` 会抛 "Object has been destroyed"（第一个实例正在退出时用户又双击了图标）
    if (!win || win.isDestroyed()) return
    // ⚠️ 走 `showMainWindow()` 而**不是**裸 `restore/show/focus`：那个函数还会清掉
    // `backgroundHold`（"退至后台"的临时态）—— 窗口重新可见 = 这段临时态结束。
    // 不清的话，之后任何一次 `settings:set` 都会被 `syncTrayWithSettings` 的 early-return
    // 挡住，托盘图标在本该收掉时反而留着。
    // `showMainWindow` 的内部实现与此处原先的三行逐一等价（restore 最小化 + show + focus），
    // 且同样以 `isDestroyed()` 收口 —— 行为只多不少。
    // 这一步也是**托盘图标缺失时的兜底入口**（`resources/tray.png` 读不到 → 没有托盘，
    // 用户只能靠再启动一次把藏起来的窗口唤回）
    showMainWindow()
  })

  registerVaultScheme()
  installCrashHandlers()
  logInfo('app:bootstrap', {
    pid: process.pid,
    electron: process.versions.electron,
    node: process.versions.node,
    chrome: process.versions.chrome,
    platform: process.platform,
    arch: process.arch,
    logDir: logDir()
  })

  app.whenReady().then(async () => {
    settings = await loadSettings()
    // F04：启动即原子刷新插件只读项目文件夹镜像（deny-by-default；不影响主流程）
    void writeProjectFoldersMirror(app.getPath('appData'), settings.homePinnedFolders)
    // 设置到手后校正日志级别（「记录详细日志」开关）
    setVerboseLogging(settings.verboseLogging)
    // TODO-15 T01 · docs/67 §1.3：拆掉默认应用菜单（Windows 的 Ctrl+W = 关窗口）。
    // ⚠️ 顺序铁律：settings 读完**之后**、createWindow() **之前**，并且必须早于渲染层绑
    // Ctrl+W=关标签 —— 先绑键后拆菜单会让两个 Ctrl+W 竞争，调试期变成"有时关窗口"的怪 bug。
    installAppMenu()
    serveVault(() => ({
      libraryDir: settings.libraryDir,
      thumbsDir: thumbsDir(),
      hdrDir: hdrCacheDir(),
      // 首页自定义背景图缓存（bg://<sha256>.<ext>，V1.0 docs/55 §2.1.4）
      bgDir: backgroundCacheDir(),
      // 钉选目录文件缩略图缓存（pinned-thumb://<缓存文件名>，图标视图预览）
      pinnedThumbsDir: pinnedThumbsDir()
    }))
    await fs.mkdir(settings.libraryDir, { recursive: true }).catch(() => {})
    // 启动时先清掉上次崩溃可能留下的 .staging 垃圾
    await cleanupStaging(settings.libraryDir).catch(() => {})
    // C 线：回收区清理（到期项 + 超 5GB 从最旧开始清）——启动一次 + 每 6 小时一次。
    // 不阻塞建窗：`void` 掉；`unref` 让定时器不阻止进程退出。
    void runTrashSweep()
    const trashSweepTimer = setInterval(() => void runTrashSweep(), TRASH_SWEEP_INTERVAL_MS)
    trashSweepTimer.unref?.()
    createWindow()
    // 托盘按设置决定有无：`closeBehavior === 'tray'` 才建图标（默认 'quit' 的用户
    // 不该在任务栏托盘区看到 ID BOX）；切换由 `settings:set` 里的同一次同步兜住
    syncTrayWithSettings()
    restartWatcher()

    // DEV 假数据注入（小红书宣传截图专用，2026-12-07）：只在启动环境带
    // `IDBOX_DEV_DATA=1` 时生效（见文件尾部 `installDevDataHooks` 的说明）。
    // ⚠️ 必须在 `createWindow()` **之后**：`installDevDataHooks` 里要往 `win.webContents`
    // 注册 `did-finish-load`，而 win 只有 createWindow() 执行完才非 null。
    // 放在 `restartWatcher()` 之后是为了不插入 createWindow → syncTray → restartWatcher
    // 的紧挨序列（inboxWiring 测试钉死了这个顺序）。
    installDevDataHooks()

    // ── 2026-12 授权系统（v1.4）：启动验证 ─────────────────────────────
    // 读凭证 → 采指纹 → 联网心跳 → 判定。结果存进 licenseState 供渲染层门禁用。
    // 放在 `restartWatcher()` 之后：不插入 createWindow → syncTray → restartWatcher
    // 的紧挨序列（inboxWiring 测试钉死了这个顺序）；渲染层窗口加载完后才会查
    // `license:state`，验证不阻塞建窗。验证本身永不抛错（licenseService 内部全 catch）。
    licenseVerifyInFlight = startupVerify()
    try {
      licenseState = await licenseVerifyInFlight
    } finally {
      licenseVerifyInFlight = null
    }
    logInfo('license:startup', { state: licenseState.state, reason: licenseState.reason })

    // SketchUp 插件收件箱（docs/48 §7 / 勘察方案 A）：监听 + 启动存量扫描。
    // 放在 createWindow() 之后：`startInboxWatcher` 的派发是 at-least-once（每 3s 重发
    // 直到 ack），窗口晚一点就绪也不会丢任务。
    startInbox()

    // SketchUp 插件「使用记录」回传（插入一次 = 用过一次）：独立 watcher + 存量扫描。
    // 同样放在 `createWindow()` 之后；与导出通道互不影响（见 `startInboxUsage` 头注）。
    startInboxUsage()

    // F09：后台增量提取已缓存封面主色（零模型、L0 可用；失败静默不阻塞建窗）
    void startColorIndexBackground()

    // ── 插件写盘排期器（docs/39 §2.2 / §6 A1）──────────────────────────────
    // 必须在 `createWindow()` 之后：渲染层的 `init()` 会在窗口加载后跑，它的启动上报
    // 必须能看到已初始化的排期器（否则那一次上报被静默丢掉，插件只能等下一次触发）。
    // 这段整体受单实例锁保护（`bootstrap()` 只在拿到锁的那个进程里跑）⇒ 全机只有一个写者，
    // 所以不需要跨进程文件锁（§2.1 已把文件锁这条建议取消，修法是串行写队列）。
    initPluginWriter()

    // 启动快照：崩溃报告里的第一段上下文（**不含 apiKey / 密钥**）
    logInfo('app:ready', {
      appVersion: app.getVersion(),
      electron: process.versions.electron,
      chrome: process.versions.chrome,
      node: process.versions.node,
      platform: process.platform,
      arch: process.arch,
      libraryDir: settings.libraryDir,
      userData: app.getPath('userData'),
      logDir: logDir(),
      verboseLogging: settings.verboseLogging,
      theme: settings.theme,
      watchEnabled: settings.watchEnabled
    })
    logDebug('app:ready:settings', {
      archiveDisposal: settings.archiveDisposal,
      sevenZipPath: settings.sevenZipPath,
      thumbMaxPx: settings.thumbMaxPx,
      extractConcurrency: settings.extractConcurrency
    })

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow()
    })
  })
}

// ── dev 测试便利：远程调试端口 ──────────────────────────────────────────────
// 带 `IDBOX_DEV_CDP=1`（或指定端口）启动 dev 时开 Chromium CDP，供自动化脚本
// （CDP Runtime.evaluate / 点击）做验证（如 dev 的 IndexedDB 是空库时触发「重新扫描」）。
// 安装版忽略该环境变量。
if (!app.isPackaged && process.env.IDBOX_DEV_CDP) {
  const devCdpPort = process.env.IDBOX_DEV_CDP === '1' ? '9222' : process.env.IDBOX_DEV_CDP
  app.commandLine.appendSwitch('remote-debugging-port', devCdpPort)
  app.commandLine.appendSwitch('remote-allow-origins', '*')
}

// ── 单实例锁（C3，架构盘点第二塌点） ────────────────────────────────
//
// 旧实现丢弃了 `requestSingleInstanceLock()` 的返回值：第二个进程照常启动，
// 两个进程共用同一份 userData → IndexedDB 可能打不开 → `init()` reject →
// 界面永久停在「正在加载…」。
//
// ⚠️ **必须有 else 分支**：`app.quit()` 只是"请求退出"，不会中断当前 tick；
// 若写成 `app.quit()` 后面继续执行 `bootstrap()`，whenReady 仍会跑，等于没修。
// 后人若想简化成"一行 quit"，请先看 goto：这条注释就是防止那种简化。
const gotSingleInstanceLock = app.requestSingleInstanceLock()
if (!gotSingleInstanceLock) {
  // 第二个实例：直接退出。不注册任何 handler、不建窗口、不读写 userData。
  app.quit()
} else {
  bootstrap()
}

app.on('window-all-closed', () => {
  void cleanupStaging(settings.libraryDir).catch(() => {})
  if (process.platform !== 'darwin') app.quit()
})

// ── DEV 假数据注入（小红书宣传截图专用，2026-12-07）──────────────────────────
//
// 用途：给 `xhs-shots` 的假 dev 截图会话提供「内存资产清单 → 退出落盘 → 下次
// 启动回传注入」的通道。真实用户库（`E:\ModVault\Library`）与真实 userData
// （`%APPDATA%\idbox` 的 IndexedDB）**一个字节都不碰** —— 截图会话必须用
// `--user-data-dir=<独立目录>` 启动，假索引只落在该目录的 `dev-assets.json`。
//
// 生效条件（三重，缺一不可）：
// ① `process.env.IDBOX_DEV_DATA === '1'`（启动脚本注入；生产包构建与日常 dev 都不会有）；
// ② 只有带 `--user-data-dir` 启动时才读写文件（避免与真实 userData 混用）；
// ③ 渲染层 `window.__injectDevAssets` 只在 `import.meta.env.DEV` 下挂载
//    （生产构建 tree-shake，executeJavaScript 调用会静默失败，无副作用）。
function installDevDataHooks(): void {
  if (process.env['IDBOX_DEV_DATA'] !== '1') return
  const hasUserDataDirOverride = process.argv.some((a) => a.startsWith('--user-data-dir'))
  if (!hasUserDataDirOverride) return

  // 截图会话开远程调试端口（CDP）：Playwright / CDP 客户端可按「页面 URL 含
  // ELECTRON_RENDERER_URL」精确连上假 dev 渲染进程，不受同名窗口干扰，
  // 还能直接 evaluate / 截图，比 desktopCapturer 按窗口名抓可靠。
  if (!process.env['REMOTE_DEBUGGING_PORT']) {
    process.env['REMOTE_DEBUGGING_PORT'] = '9222'
  }

  ipcMain.handle(IPC.devAssetsSave, async (_e, assets: unknown) => {
    try {
      const dir = app.getPath('userData')
      await fs.mkdir(dir, { recursive: true })
      const file = path.join(dir, 'dev-assets.json')
      await fs.writeFile(file, JSON.stringify({ version: 1, assets }, null, 2), 'utf8')
    } catch {
      /* 截图会话的暂存失败不影响主流程 */
    }
  })

  // 页面加载完成后延时注入：等渲染层 `store.init()` 跑完（假清单要盖进内存态，
  // 太早注入会被 init 的 `set({assets})` 覆盖）。2 秒对截图会话足够，
  // 且只在假 dev 环境生效，不影响正常启动体验。
  win?.webContents.once('did-finish-load', () => {
    // 截图会话：把窗口顶到前台（后台窗口的 desktopCapturer 截图可能是空白/旧帧）。
    try {
      win?.show()
      win?.focus()
    } catch {
      /* 窗口已销毁等：静默 */
    }
    setTimeout(() => {
      const file = path.join(app.getPath('userData'), 'dev-assets.json')
      void (async () => {
        try {
          const raw = await fs.readFile(file, 'utf8')
          const parsed = JSON.parse(raw) as { version?: number; assets?: Asset[] }
          if (parsed.version === 1 && Array.isArray(parsed.assets)) {
            await win?.webContents.executeJavaScript(
              `window.__injectDevAssets && window.__injectDevAssets(${JSON.stringify(parsed.assets)})`
            )
          }
        } catch {
          /* 没有假清单 = 普通会话，静默 */
        }
      })()
    }, 2000)
  })
}

// 退出前停掉收件箱监听与派发重发：不能留着定时器在 exit 流程里继续 `webContents.send`
app.on('will-quit', () => {
  stopInboxWatcher()
  // 使用记录 watcher 一并停（独立实例；`stopInboxWatcher` 不会碰它）
  void stopInboxUsageWatcher()
  // 托盘图标随进程退出一起消失，但显式销毁更稳妥：Windows 上残留的托盘图标
  // 会让用户以为进程还在（"幽灵图标"），置空也顺手断掉我们对它的引用。
  destroyTray()
})

// ── IPC ──────────────────────────────────────────────────────────

/**
 * 导入入口（docs/27 T-05）。
 *
 * **批次串行**（D18）：`batchChain` 让第二个批次排队等第一个跑完 —— 两个批次并发写
 * 同一个 cat2 目录时，`uniqueName` + 台账 + 覆盖的「挪旧/落新」会互相踩。
 * `batchChain` 用「then(空, 空)」吸收失败，失败的批次不会卡死后续所有导入。
 *
 * `ctx` 缺省 = 不判重（D21，与 0.6.9 等价）；老渲染层不传第二个参数也不会报错。
 */
ipcMain.handle(IPC.importPaths, (_e, paths: string[], ctx?: ImportConflictContext) => {
  const list = Array.isArray(paths) ? paths : []
  const run = batchChain.then(() => runImport(list, ctx))
  batchChain = run.then(
    () => undefined,
    () => undefined
  )
  return run
})

/**
 * 重复询问的答复（docs/27 §4.3）。
 *
 * 按 `requestId` 兑现挂起的 Promise；**过期 requestId 幂等丢弃**（超时后才到的答复
 * 不能影响后续批次）。渲染层被注入也不会造成越权：这里只认主进程自己发出去的 id。
 */
ipcMain.handle(IPC.importConflictAnswer, (_e, answer: ImportConflictAnswer | undefined) => {
  const requestId = typeof answer?.requestId === 'string' ? answer.requestId : ''
  if (!requestId) return
  const resolve = pendingAsks.get(requestId)
  if (!resolve) {
    logWarn('import:conflict:answer', { requestId, phase: 'stale' })
    return
  }
  pendingAsks.delete(requestId)
  logInfo('import:conflict', {
    requestId,
    items: Array.isArray(answer?.overrides) ? answer!.overrides!.length : 0,
    batchDefault: answer?.batchDefault ?? null,
    cancelled: answer?.cancelled === true,
    timedOut: false,
    phase: 'answer'
  })
  resolve(answer ?? null)
})

/**
 * 「关闭窗口」询问的答复（2026-11 用户需求）。
 *
 * 按 `requestId` 兑现挂起的 Promise；**过期 requestId 幂等丢弃**（15s 超时之后才到的
 * 答复不能反过来把已经 hide 的窗口再关一次）。渲染层被注入也不会造成越权：
 * 这里只认主进程自己发出去的 id。
 */
ipcMain.handle(IPC.closeAnswer, (_e, answer: CloseAnswer | undefined) => {
  const requestId = typeof answer?.requestId === 'string' ? answer.requestId : ''
  if (!requestId) return
  const resolve = pendingCloseAsks.get(requestId)
  if (!resolve) {
    logWarn('close:ask:answer', { requestId, phase: 'stale' })
    return
  }
  pendingCloseAsks.delete(requestId)
  logInfo('close:ask', {
    requestId,
    action: answer?.action ?? null,
    remember: answer?.remember === true,
    phase: 'answer'
  })
  resolve(answer ?? null)
})

ipcMain.handle(IPC.getSettings, () => settings)

ipcMain.handle(IPC.setSettings, async (_e, patch: Partial<Settings>) => {
  const safePatch: Partial<Settings> = patch ?? {}
  settings = normalizeSettings({
    ...settings,
    ...safePatch
  })
  await saveSettings(settings)
  // F04：每次 settings:set 原子刷新插件只读项目文件夹镜像（启动刷新之外的唯一触发点）
  void writeProjectFoldersMirror(app.getPath('appData'), settings.homePinnedFolders)
  // 「记录详细日志」开关立即生效（无需重启）
  setVerboseLogging(settings.verboseLogging)
  logInfo('settings:updated', {
    keys: Object.keys(safePatch),
    verboseLogging: settings.verboseLogging
  })
  restartWatcher()
  // 「关闭窗口时」两档即时生效：切到 tray 建图标、切回 quit 销毁图标（并把可能藏在
  // 托盘里的窗口显式唤回，见 `syncTrayWithSettings` 头注）。必须在**广播之前**做 ——
  // 渲染层收到 `settings:changed` 时主进程侧副作用必须已经就位（与 restartWatcher 同一纪律）。
  syncTrayWithSettings()
  // ── 广播回路（DEF-22-1）──────────────────────────────────────────────
  // 必须在 `saveSettings` **之后**：写盘失败会抛到这里之前，渲染层保持旧值
  // （否则界面说改了、重启又变回去）。放在 `restartWatcher` 之后是刻意的：
  // 渲染层收到广播时主进程侧副作用已经全部就位（watcher 已按新 watchDir 重启、
  // verboseLogging 已生效），不会出现"UI 说改了、后台还是旧配置"的窗口期。
  broadcastSettingsChanged(settings)
  return settings
})

// ── 首页自定义背景图（docs/55 §2.1.4，Q-5/Q-6） ──────────────────────────
// 两条通道都**不写 settings**：save 只落字节到 <userData>/home-bg/ 并返回文件名，
// 由渲染层拿到成功结果后再 saveSettings({ homeBackground })。失败原因写 error 字段，
// 界面保留旧图 —— 绝不让一次坏下载把 fileName 写坏（R-11）。
ipcMain.handle(IPC.homeBackgroundSave, async (_e, input: HomeBackgroundSaveInput) => {
  return saveHomeBackground(input)
})

ipcMain.handle(IPC.homeBackgroundClear, async (_e, fileName: string | null) => {
  await clearHomeBackground(fileName)
})

ipcMain.handle(IPC.chooseLibrary, async () => {
  const r = await dialog.showOpenDialog(win!, {
    properties: ['openDirectory', 'createDirectory'],
    title: '选择模型库目录',
    buttonLabel: '设为库目录'
  })
  // 决策部分在 `applyLibraryChoice`（纯逻辑、可单测）：取消 / 没选目录 → 返回 null
  // 且**不写盘、不广播**；选了 → 落盘成功后才广播（写盘 reject 原样冒泡）。
  // `libraryDir` 是全库路径这种最重的设置，不一致的后果比主题不切换严重得多
  // （卡片读的是旧库、扫描写的是新库），所以它和 `settings:set` 共用同一条广播出口。
  const next = await applyLibraryChoice(
    settings,
    r.canceled ? undefined : r.filePaths[0],
    {
      saveSettings: (s) => saveSettings(s as Settings),
      broadcast: (s) => broadcastSettingsChanged(s as Settings)
    }
  )
  if (!next) return null
  settings = next as Settings
  return settings
})

ipcMain.handle(IPC.pickArchives, async () => {
  const r = await dialog.showOpenDialog(win!, {
    properties: ['openFile', 'multiSelections'],
    title: '选择要导入的压缩包 / 图片',
    // 2026-10 任务 2：单张图片（jpg/png/webp…）直导为独立贴图资产，与压缩包同一入口
    filters: [
      {
        name: '压缩包 / 图片',
        extensions: ['zip', 'rar', '7z', 'jpg', 'jpeg', 'png', 'webp', 'bmp', 'tif', 'tiff', 'gif']
      }
    ]
  })
  return r.canceled ? [] : r.filePaths
})

ipcMain.handle(IPC.pickWatchDir, async () => {
  const r = await dialog.showOpenDialog(win!, {
    properties: ['openDirectory', 'createDirectory'],
    title: '选择要监控的下载目录',
    buttonLabel: '监控此目录'
  })
  return r.canceled || !r.filePaths[0] ? null : r.filePaths[0]
})

/**
 * 通用选目录（docs/60 §5.2 通道 1）：标题参数化，新建项目向导（T-03）与
 * 首页「添加快速访问」（T-05）共用。返回目录绝对路径 / null（取消）。
 * `createDirectory` 与 `pickWatchDir` 同款（允许在对话框里直接新建文件夹）。
 */
ipcMain.handle(IPC.pickDirectory, async (_e, input: PickDirectoryInput) => {
  const title = typeof input?.title === 'string' && input.title.length > 0 ? input.title : '选择文件夹'
  const buttonLabel =
    typeof input?.buttonLabel === 'string' && input.buttonLabel.length > 0
      ? input.buttonLabel
      : '选择'
  const r = await dialog.showOpenDialog(win!, {
    properties: ['openDirectory', 'createDirectory'],
    title,
    buttonLabel
  })
  return r.canceled || !r.filePaths[0] ? null : r.filePaths[0]
})

/**
 * 打开首页快速访问（钉选）文件夹（docs/60 §5.2 通道 3）。
 *
 * 安全边界（与 0.9.2 守卫同一防御思想，零放宽 `allowedOpenRoots`）：
 * - 渲染层只传 `HomePinnedFolder.id`；主进程**按 id 从自己的 settings**
 *   解析 `absPath`（不信渲染层传来的路径 —— 渲染层被注入也不能打开任意目录）；
 * - `existsSync` 不通过（磁盘目录被改名 / 删除）→ 返回中文错误，不调 shell；
 * - 成功走 `shell.showItemInFolder`（先例 `plugin:exportRbz`，本文件 :2229），
 *   **不经** `shell:openPath` / `shell:reveal` 通道 —— 那两条的守卫只放行库根 ∪ 日志目录。
 *
 * 返回 `null` = 成功；字符串 = 中文错误（渲染层可直接展示）。永不 reject。
 */
ipcMain.handle(IPC.homePinnedOpen, (_e, id: unknown) => {
  if (typeof id !== 'string' || id.length === 0) return '未找到对应的快速访问文件夹'
  const pinned = settings?.homePinnedFolders ?? []
  const target = pinned.find((p) => p.id === id)
  if (!target) {
    logWarn('ipc:guard', { channel: 'homePinnedOpen', reason: 'unknown-id' })
    return '未找到对应的快速访问文件夹，请重新添加'
  }
  if (!existsSync(target.absPath)) {
    return '文件夹不存在或已被移动，可从快速访问移除后重新添加'
  }
  shell.showItemInFolder(target.absPath)
  return null
})

/**
 * 新建项目（docs/60 §5.2 通道 2，T-03）。两阶段：全量预检 → 逐个 mkdir。
 *
 * 安全边界（docs/60 §4.3 安全拒绝分支表，W6-W9）：
 * - **W6 加固**：渲染层传来的 `template` 不可信 —— `buildProjectPlan` 重跑
 *   `normalizeProjectTemplate`（清洗 / 4 级剪枝 / 256 节点截断），根名走
 *   `resolveRootName` 两分支（编号可选）。渲染层被注入也写不出超深 / 超多目录；
 * - **W7 预检**：任一目标路径已存在 → 整体拒绝、零创建，错误串指明冲突目录；
 * - **W8 落盘**：半程 IO 失败不回滚不删除，`dirsCreated` 如实回传；
 * - **W9 收尾**：成功后主进程 `shell.showItemInFolder(rootPath)`（不经渲染层
 *   `shell:reveal` / `shell:openPath` —— 0.9.2 守卫只放行库根 ∪ 日志目录，
 *   先例 `plugin:exportRbz`）；自动钉选由渲染层做（`addHomePinnedFolder`）。
 *
 * 失败日志记 `project:create-failed`（docs/57 §6 F-3/F-4：失败必须留日志）。
 * 全程 try/catch 收口 `{ok:false, error:中文单行}`，**永不 reject**。
 */
ipcMain.handle(IPC.projectCreate, (_e, input: ProjectCreateInput): ProjectCreateResult => {
  try {
    const plan = buildProjectPlan(input)
    if (!plan.ok) return plan
    const result = createProjectDirs(plan)
    if (!result.ok) {
      logWarn('project:create-failed', {
        parentDir: plan.parentDir,
        rootName: plan.rootName,
        error: result.error,
        dirsCreated: result.dirsCreated ?? 0
      })
      return result
    }
    logInfo('project:create', { rootPath: result.rootPath, dirsCreated: result.dirsCreated })
    shell.showItemInFolder(result.rootPath)
    return result
  } catch (err) {
    logError('project:create-failed', { err: err instanceof Error ? err.message : String(err) })
    return { ok: false, error: '创建项目文件夹失败，请重试' }
  }
})

/**
 * 拖入文件夹扫描 → 项目模板草稿（v1.2 反馈批 C，设置页「项目文件夹模板」卡）。
 *
 * **纯只读**：实现全部在 `templateScan.ts`（扫描 / 清洗 / 限额 / 丢弃统计），
 * handler 只做日志与永不 reject 收口。写入侧由渲染层走既有
 * `saveSettings({ projectTemplates })` 链路，且**必须经预览确认层**（用户点
 * 「生成模板」才落草稿）—— 本通道绝不写盘、绝不静默入档。
 *
 * 失败日志记 `template:scan-failed`（docs/57 §6 F-3/F-4：失败必须留日志）。
 */
ipcMain.handle(IPC.templateScanFromDir, (_e, input: TemplateScanInput): TemplateScanResult => {
  try {
    const result = scanTemplateFromDir(input)
    if (!result.ok) {
      logWarn('template:scan-failed', { error: result.error })
      return result
    }
    logInfo('template:scan', {
      scannedDirs: result.scannedDirs,
      truncatedDepth: result.truncated.depth,
      truncatedNodes: result.truncated.nodes
    })
    return result
  } catch (err) {
    logError('template:scan-failed', { err: err instanceof Error ? err.message : String(err) })
    return { ok: false, error: '扫描文件夹失败，请重试' }
  }
})

/**
 * 按 `pinId` 从**主进程自己的 settings** 解析钉选根（`fs:listDir` / `fs:openEntry`
 * 共用的第一步）。渲染层传来的任何路径都不信 —— 只收 id，路径由这里给出。
 * 找不到 id 记一条 `ipc:guard` warn（钉选可能已被移除 / 渲染层状态过期）。
 *
 * @returns `{ok:true, absPath}` = 已登记且仍存在的钉选根；否则 `{ok:false, error:中文单行}`
 */
function resolvePinnedRootById(pinId: unknown): { ok: true; absPath: string } | { ok: false; error: string } {
  if (typeof pinId !== 'string' || pinId.length === 0) {
    return { ok: false, error: '未找到对应的快速访问文件夹' }
  }
  const pinned = settings?.homePinnedFolders ?? []
  const pin = pinned.find((p) => p.id === pinId)
  if (!pin) {
    logWarn('ipc:guard', { channel: 'pinnedFs', reason: 'unknown-id' })
    return { ok: false, error: '未找到对应的快速访问文件夹，请重新添加' }
  }
  if (!existsSync(pin.absPath)) {
    return { ok: false, error: '文件夹不存在或已被移动，可从快速访问移除后重新添加' }
  }
  return { ok: true, absPath: pin.absPath }
}

/**
 * 只读列出钉选（快速访问）目录的一层条目（v1.2 反馈批 B，`fs:listDir`）。
 *
 * 应用内浏览（`PinnedFolderBrowser`）的数据面：双击钉选卡不再弹资源管理器，
 * 渲染层每下钻一层调一次本通道。**守卫零放宽**：
 * - 钉选根按 id 白名单解析（`resolvePinnedRootById`，不信渲染层路径）；
 * - `relPath` 经 `resolveWithinPinRoot` 逐段 resolve + 前缀校验
 *   （`..` 穿越 / 绝对路径注入 / 盘符切换全被拒，越界记 `ipc:guard` warn）；
 * - 0.9.2 的 `allowedOpenRoots` **不为钉选目录开口** —— 钉选目录走自己的 id 白名单；
 * - 只读：列目录实现在 `main/pinnedDirGuard.ts#readDirEntries`（跳隐藏 / 跳软链 /
 *   目录在前 / 2000 条硬上限），本 handler 不写任何盘。
 *
 * 全程 try/catch 收口 `FsListDirResult`，**永不 reject**。
 */
ipcMain.handle(IPC.fsListDir, (_e, input: FsListDirInput): FsListDirResult => {
  try {
    const pinId = typeof input?.pinId === 'string' ? input.pinId : ''
    const relPath = typeof input?.relPath === 'string' ? input.relPath : ''
    const root = resolvePinnedRootById(pinId)
    if (!root.ok) return { ok: false, error: root.error }
    const guard = resolveWithinPinRoot(root.absPath, relPath)
    if (!guard.ok) {
      logWarn('ipc:guard', { channel: 'fsListDir', reason: 'out-of-root' })
      return { ok: false, error: guard.error }
    }
    // 列的是目录不是文件：根下面的子段可能已被移走 / 换成了文件（竞态）
    let st
    try {
      st = statSync(guard.absPath)
    } catch {
      return { ok: false, error: '文件夹不存在或已被移动，可从快速访问移除后重新添加' }
    }
    if (!st.isDirectory()) {
      return { ok: false, error: '这不是一个文件夹' }
    }
    return readDirEntries(guard.absPath)
  } catch (err) {
    logError('fs:listDir-failed', { err: err instanceof Error ? err.message : String(err) })
    return { ok: false, error: '读取文件夹失败，请重试' }
  }
})

/**
 * 用系统默认程序打开钉选目录内的一个条目（v1.2 反馈批 B，`fs:openEntry`）。
 *
 * 文件双击的「直达」：目录浏览留在软件内，文件仍按系统关联程序打开 ——
 * 这是用户需求的原意（「软件代替资源管理器的**功能**」，不是替掉系统打开文件）。
 * 守卫与 `fs:listDir` 完全同一套（id 白名单 + `resolveWithinPinRoot` 前缀校验，
 * 两条通道**没有**任何一条共用 0.9.2 的 `allowedOpenRoots`，也没有放宽它）；
 * `shell.openPath` 是 Electron 官方给「系统默认程序打开」的唯一入口，错误串
 * （可能多行的系统消息）压成中文单行返回。全程**永不 reject**。
 */
ipcMain.handle(IPC.fsOpenEntry, async (_e, input: FsOpenEntryInput): Promise<FsOpenEntryResult> => {
  try {
    const pinId = typeof input?.pinId === 'string' ? input.pinId : ''
    const relPath = typeof input?.relPath === 'string' ? input.relPath : ''
    const root = resolvePinnedRootById(pinId)
    if (!root.ok) return { ok: false, error: root.error }
    const guard = resolveWithinPinRoot(root.absPath, relPath)
    if (!guard.ok) {
      logWarn('ipc:guard', { channel: 'fsOpenEntry', reason: 'out-of-root' })
      return { ok: false, error: guard.error }
    }
    if (!existsSync(guard.absPath)) {
      return { ok: false, error: '文件不存在或已被移动' }
    }
    const err = await shell.openPath(guard.absPath)
    if (err) {
      // 系统错误串可能是多行（如「文件被另一个进程占用\n...」），压成单行再给渲染层
      const message = err.replace(/\s*[\r\n]+\s*/g, ' ').trim()
      return { ok: false, error: message.length > 0 ? `打开失败：${message}` : '打开失败，请重试' }
    }
    return { ok: true }
  } catch (err) {
    logError('fs:openEntry-failed', { err: err instanceof Error ? err.message : String(err) })
    return { ok: false, error: '打开文件失败，请重试' }
  }
})

// ── 钉选目录浏览器 v2 · 写操作 + 归档（docs/61 §批注结果 · 方案二）────────────
//
// 共同纪律（与上面两条只读通道同一套守卫思想，只读边界之外另开的写边界）：
// - 钉选根只认 id（resolvePinnedRootById —— 渲染层传来的任何路径都不信）；
// - `dirRel` 过 `resolveWithinPinRoot` 前缀校验；条目名是**单段**，过
//   `validateEntryName`（`..` / 路径分隔符 / Windows 非法字符全拒）——
//   两条都收口在 `archiveOps.resolveEntryPath`，这是写通道的唯一新增注入面；
// - 0.9.2 的 `allowedOpenRoots` **不为写通道开口**：写边界 = 该钉选根之内；
// - 失败一律收口 `{ok:false, reason, error:中文单行}`，**永不 reject**；
//   守卫拒绝记 `ipc:guard` warn（与只读通道同一取证口径）。

/**
 * 批量写通道（`fs:trashEntries` / `fs:compressEntries` / `fs:copyIntoPin`）的单次条目数上限。
 *
 * ⚠️ 定义点已迁到 `main/pinnedCopy.ts`（那条通道的守卫 G10 也要用它 —— 一个常量两处
 * 各写一遍，迟早出现"界面说 500、主进程拒 400"）。这里只 import，**不要**再写一份 500。
 */

/** 把一次 stat 结果转成 `FsEntry`（条目形状与 `fs:listDir` 完全一致） */
function fsEntryOf(abs: string, name: string): FsEntry | null {
  try {
    const st = statSync(abs)
    const isDir = st.isDirectory()
    const entry: FsEntry = isDir ? { name, isDir: true } : { name, isDir: false }
    entry.mtimeMs = st.mtimeMs
    if (!isDir) entry.size = st.size
    return entry
  } catch {
    return null
  }
}

/**
 * `fs:mkdir`（浏览器 v2）：在 `dirRel` 下新建文件夹。
 *
 * - 名字过单段校验（含分隔符即拒，防借 `name` 逃出 `dirRel`）；中文名放行；
 * - 重名（文件系统口径 `existsSync`）→ `{ok:false, reason:'exists'}`；
 * - 成功返回新目录的 `FsEntry`（渲染层直接插入列表，不必再 list 一次）。
 */
ipcMain.handle(IPC.fsMkdir, (_e, input: FsMkdirInput): FsMkdirResult => {
  try {
    const pinId = typeof input?.pinId === 'string' ? input.pinId : ''
    const dirRel = typeof input?.dirRel === 'string' ? input.dirRel : ''
    const name = typeof input?.name === 'string' ? input.name : ''
    const root = resolvePinnedRootById(pinId)
    if (!root.ok) return { ok: false, reason: 'guard', error: root.error }
    const guard = resolveEntryPath(root.absPath, dirRel, name)
    if (!guard.ok) {
      logWarn('ipc:guard', { channel: 'fsMkdir', reason: 'guard' })
      const reason = validateEntryName(name) !== null ? 'invalid' : 'guard'
      return { ok: false, reason, error: guard.error }
    }
    if (existsSync(guard.absPath)) {
      return { ok: false, reason: 'exists', error: '同名文件夹已存在' }
    }
    mkdirSync(guard.absPath)
    logInfo('fs:mkdir', { dirRel })
    return { ok: true, entry: fsEntryOf(guard.absPath, name) ?? { name, isDir: true } }
  } catch (err) {
    logError('fs:mkdir-failed', { err: err instanceof Error ? err.message : String(err) })
    return { ok: false, reason: 'io', error: '新建文件夹失败，请重试' }
  }
})

/**
 * `fs:renameEntry`（浏览器 v2）：重命名 `dirRel` 下的一条目。
 *
 * - 新旧同名 → 直接 ok（幂等）；**仅大小写变化**跳过 exists 检查
 *   （Windows 的 existsSync 会被源自身命中，而原地大小写改名是合法操作）；
 * - 目标已存在 → `{ok:false, reason:'exists'}`（重命名竞态的第一道防线）；
 * - 成功返回改名后的 `FsEntry`。
 */
ipcMain.handle(IPC.fsRenameEntry, (_e, input: FsRenameEntryInput): FsRenameEntryResult => {
  try {
    const pinId = typeof input?.pinId === 'string' ? input.pinId : ''
    const dirRel = typeof input?.dirRel === 'string' ? input.dirRel : ''
    const oldName = typeof input?.oldName === 'string' ? input.oldName : ''
    const newName = typeof input?.newName === 'string' ? input.newName : ''
    const root = resolvePinnedRootById(pinId)
    if (!root.ok) return { ok: false, reason: 'guard', error: root.error }
    const bad = validateEntryName(oldName) ?? validateEntryName(newName)
    if (bad !== null) return { ok: false, reason: 'invalid', error: bad }
    const dir = resolveWithinPinRoot(root.absPath, dirRel)
    if (!dir.ok) {
      logWarn('ipc:guard', { channel: 'fsRenameEntry', reason: 'out-of-root' })
      return { ok: false, reason: 'guard', error: dir.error }
    }
    const oldAbs = path.join(dir.absPath, oldName)
    const newAbs = path.join(dir.absPath, newName)
    let st = fsEntryOf(oldAbs, oldName)
    if (st === null) return { ok: false, reason: 'io', error: '原文件或文件夹不存在，可能已被移动' }
    if (oldName === newName) return { ok: true, entry: st }
    const caseOnly = oldName.toLowerCase() === newName.toLowerCase()
    if (!caseOnly && existsSync(newAbs)) {
      return { ok: false, reason: 'exists', error: '目标名称已存在' }
    }
    renameSync(oldAbs, newAbs)
    logInfo('fs:renameEntry', { dirRel })
    return { ok: true, entry: fsEntryOf(newAbs, newName) ?? { ...st, name: newName } }
  } catch (err) {
    logError('fs:renameEntry-failed', { err: err instanceof Error ? err.message : String(err) })
    return { ok: false, reason: 'io', error: '重命名失败，请重试' }
  }
})

/**
 * `fs:moveEntriesInPin`（2026-12 docs/69 §1.4）：把钉选目录里的若干条目移到同 pin 的
 * 另一个子目录 —— 应用内拖拽「拖进子文件夹」的写通道。
 *
 * **为什么不复用 `fs:copyIntoPin`**：那条通道的 G3-G12 守卫是为「外部 → 钉选」设计的
 * （库内目标拒 / 库内源拒 / 空间预检 / 失败回退复制），套在"钉选内移动"上要么误拒要么白跑；
 * 同盘 `rename` 是 O(1) 元数据操作，对"拖一个文件夹进子夹"这种大目录复制语义浪费 IO。
 * 完整守卫链 G-M1…G-M8 见 `main/pinnedMove.ts` 文件头。
 *
 * - 渲染层只传 `pinId` + `fromDirRel` + `toEntryName`（**源目录里的子夹名**）+ `names`（单段名）——
 *   目标绝对路径由主进程自己拼（`fromDirRel + '/' + toEntryName`），
 *   **不接受渲染层拼好的路径**（防注入）；`toEntryName` 只收单段名（G-M4），
 *   所以目标恒为源的直接子夹或父目录，「拖进自己的子孙目录」在构造层面不可达；
 * - 重名**整条拒**（U4 用户拍板：不自动改名，给最保守行为；自动改名登记 v1.5）；
 * - **部分失败不整批失败**：逐条执行，失败项进 `failed[]`（中文单行，绝不泄露系统英文串）；
 * - 守卫拒绝记 `ipc:guard` warn；全程 try/catch，**永不 reject**。
 */
ipcMain.handle(
  IPC.fsMoveEntriesInPin,
  (_e, input: FsMoveEntriesInPinInput): FsMoveEntriesInPinResult => {
    try {
      const pinId = typeof input?.pinId === 'string' ? input.pinId : ''
      const root = resolvePinnedRootById(pinId)
      if (!root.ok) return { ok: false, reason: 'guard', error: root.error }
      const result = moveEntriesInPin({
        rootAbs: root.absPath,
        fromDirRel: typeof input?.fromDirRel === 'string' ? input.fromDirRel : '',
        toEntryName: typeof input?.toEntryName === 'string' ? input.toEntryName : '',
        names: Array.isArray(input?.names) ? input.names : []
      })
      if (result.ok) {
        logInfo('fs:moveEntriesInPin', {
          pinId,
          placed: result.placed.length,
          failed: result.failed.length,
          exists: result.exists
        })
      } else {
        logWarn('fs:moveEntriesInPin-failed', { pinId, reason: result.reason, error: result.error })
      }
      return result
    } catch (err) {
      logError('fs:moveEntriesInPin-failed', {
        err: err instanceof Error ? err.message : String(err)
      })
      return { ok: false, reason: 'io', error: '移动失败，请重试' }
    }
  }
)

/**
 * `fs:entryProps`（2026-12 docs/69 §4.3，取舍 D9）：取钉选目录里**一个条目**的
 * 文件系统属性（属性弹窗的数据源）。
 *
 * 为什么不给 `FsEntry` 加字段：列目录 IPC 的负载会变重（2000 条 × 每层），
 * 而属性是"点开弹窗才要"的低频数据。守卫与 `fs:entryThumb` 同款：
 * id 白名单（`resolvePinnedRootById`）+ `resolveWithinPinRoot` 逐段校验 + `validateEntryName`。
 *
 * - 一次 `statSync` 拿 `birthtimeMs` / `mtimeMs` / `size` / `isDir` + `absPath`；
 * - **图片类**（`IMAGE_FILE_EXTS`）额外读文件头探测像素宽高（`readHeadForSize`：
 *   64KB 起步、JPEG 才升级到 1MB 重试一次），**零像素解码**；读不出**静默省略** w/h
 *   （弹窗那一行显示"—"，不为它打断用户）；
 * - **目录不探测尺寸**（目录没有"像素尺寸"这个概念）；
 * - ⚠️ `absPath` 纪律：只给弹窗展示与「复制路径」用，**不进 store / 不进渲染层持久化状态**；
 * - 全程 try/catch，**永不 reject**（`{ok:false, error:中文单行}`）。
 */
ipcMain.handle(
  IPC.fsEntryProps,
  async (_e, input: FsEntryPropsInput): Promise<FsEntryPropsResult> => {
    try {
      const pinId = typeof input?.pinId === 'string' ? input.pinId : ''
      const dirRel = typeof input?.dirRel === 'string' ? input.dirRel : ''
      const name = typeof input?.name === 'string' ? input.name : ''
      const root = resolvePinnedRootById(pinId)
      if (!root.ok) return { ok: false, error: root.error }
      const guard = resolveEntryPath(root.absPath, dirRel, name)
      if (!guard.ok) {
        logWarn('ipc:guard', { channel: 'fsEntryProps', reason: 'guard' })
        return { ok: false, error: guard.error }
      }
      let st
      try {
        st = statSync(guard.absPath)
      } catch {
        return { ok: false, error: '条目不存在或已被移动' }
      }
      const isDir = st.isDirectory()
      const result: FsEntryPropsResult = {
        ok: true,
        absPath: guard.absPath,
        isDir,
        mtimeMs: st.mtimeMs
      }
      // birthtime 在非 NTFS（网络盘 / FAT32）可能是 0 或等于 mtime —— 原样给，
      // 由弹窗决定要不要显示（"缺失显示—"是弹窗的活，主进程不猜）。
      if (typeof st.birthtimeMs === 'number' && Number.isFinite(st.birthtimeMs) && st.birthtimeMs > 0) {
        result.birthtimeMs = st.birthtimeMs
      }
      if (!isDir) {
        result.size = st.size
        // 图片类才读头探测（.skp / .zip 等连 IO 都不做，避免白读几百 MB）
        const ext = path.extname(name).slice(1).toLowerCase()
        if (isImageFileExt(ext)) {
          try {
            const size = await readHeadForSize(guard.absPath, ext)
            if (size) {
              result.width = size.w
              result.height = size.h
            }
          } catch {
            /* 静默：读不到尺寸就不显示这一行，不为它打断用户 */
          }
        }
      }
      return result
    } catch (err) {
      logError('fs:entryProps-failed', { err: err instanceof Error ? err.message : String(err) })
      return { ok: false, error: '读取属性失败，请重试' }
    }
  }
)

/**
 * `fs:trashEntries`（浏览器 v2，docs/61 A9 批注：删除 = 回收站化）：
 * 把 `dirRel` 下的多条目移走 —— **绝不做永久删除**，用户总能找回。
 *
 * - 本地盘：`trashOne`（`shell.trashItem` + trash 包兜底）进**系统回收站**，
 *   返回 `token:null`（系统级，本应用不可撤销）；
 * - 网络映射盘：系统回收站无效，改由 `pinnedTrash.moveToPinnedTrash` 在钉选根内
 *   建 `.idbox-trash/<uuid>/`，同盘原子 rename，返回 token（可用 `fs:restorePinnedTrash` 撤销）；
 * - 单次上限 `FS_BATCH_MAX_ENTRIES`（500）；
 * - **部分失败不整批失败**：每个条目独立执行，失败项（非法名 / 不存在 / 被占用）进
 *   `failed` 数组（name + 中文单行 message，**绝不泄露系统英文错误串**），其余照常成功；
 * - `dirRel` 越界 / pinId 未登记 → 整批拒绝（reason:'guard'，记 ipc:guard）。
 */
ipcMain.handle(
  IPC.fsTrashEntries,
  async (_e, input: FsTrashEntriesInput): Promise<FsTrashEntriesResult> => {
    try {
      const pinId = typeof input?.pinId === 'string' ? input.pinId : ''
      const dirRel = typeof input?.dirRel === 'string' ? input.dirRel : ''
      const names = Array.isArray(input?.names) ? input.names : []
      const root = resolvePinnedRootById(pinId)
      if (!root.ok) return { ok: false, reason: 'guard', error: root.error }
      if (names.length === 0) {
        return { ok: false, reason: 'invalid', error: '没有选择要删除的条目' }
      }
      if (names.length > FS_BATCH_MAX_ENTRIES) {
        return {
          ok: false,
          reason: 'too-many',
          error: `一次最多删除 ${FS_BATCH_MAX_ENTRIES} 项，请分批操作`
        }
      }
      const dir = resolveWithinPinRoot(root.absPath, dirRel)
      if (!dir.ok) {
        logWarn('ipc:guard', { channel: 'fsTrashEntries', reason: 'out-of-root' })
        return { ok: false, reason: 'guard', error: dir.error }
      }
      const failed: FsTrashFailedItem[] = []
      const trashed: FsTrashedItem[] = []
      for (const raw of names) {
        const name = typeof raw === 'string' ? raw : ''
        const bad = validateEntryName(name)
        if (bad !== null) {
          failed.push({ name: typeof raw === 'string' ? raw : '', message: bad })
          continue
        }
        const abs = path.join(dir.absPath, name)
        if (!existsSync(abs)) {
          failed.push({ name, message: '文件不存在或已被移动' })
          continue
        }
        // ① 本地盘首选：复用全局回收站策略（shell.trashItem + trash 包兜底）。
        let systemError = ''
        try {
          await trashOne(abs, trashStrategy)
          trashed.push({ name, token: null }) // 系统回收站：不可在本应用内撤销
          continue
        } catch (err) {
          systemError = (err instanceof Error ? err.message : String(err))
            .replace(/\s*[\r\n]+\s*/g, ' ')
            .trim()
        }
        // ② 网络盘兜底：系统回收站对网络映射盘无效（SHFileOperation 直接失败），
        //    改在同盘钉选根内部建隐藏回收区，一次原子 rename 完成，可真实撤销。
        try {
          const entry = await moveToPinnedTrash(root.absPath, dirRel, name)
          trashed.push({ name, token: entry.token })
        } catch (err) {
          // 两条路都失败：英文原文只落日志，用户看到的是单行中文（不泄露系统错误串）
          logWarn('fs:trashEntries-item-failed', {
            name,
            message: systemError || '移入系统回收站失败',
            pinnedTrashError: (err instanceof Error ? err.message : String(err))
              .replace(/\s*[\r\n]+\s*/g, ' ')
              .trim()
          })
          failed.push({ name, message: '文件被占用或没有删除权限，请关闭相关程序后重试' })
        }
      }
      if (failed.length > 0) {
        logWarn('fs:trashEntries-partial', {
          failed: failed.length,
          trashed: trashed.length,
          total: names.length
        })
      } else {
        logInfo('fs:trashEntries', { trashed: trashed.length, total: names.length })
      }
      return { ok: true, failed, trashed }
    } catch (err) {
      logError('fs:trashEntries-failed', { err: err instanceof Error ? err.message : String(err) })
      return { ok: false, reason: 'io', error: '删除失败，请重试' }
    }
  }
)

/**
 * `fs:listPinnedTrash`：列出钉选根内部隐藏回收区 `.idbox-trash` 的可恢复条目。
 *
 * 这是网络盘删除的**长期可访问入口**：系统回收站对网络盘无效，那些条目只能在这里
 * 看到并还原。只收 `pinId`（主进程从自己的 settings 解析钉选根，不信渲染层路径），
 * 与 `fs:trashEntries` 完全同源守卫。**永不 reject**，失败收口中文单行。
 */
ipcMain.handle(
  IPC.fsListPinnedTrash,
  async (_e, input: FsListPinnedTrashInput): Promise<FsListPinnedTrashResult> => {
    try {
      const pinId = typeof input?.pinId === 'string' ? input.pinId : ''
      const root = resolvePinnedRootById(pinId)
      if (!root.ok) return { ok: false, reason: 'guard', error: root.error }
      return { ok: true, entries: await listPinnedTrash(root.absPath) }
    } catch (err) {
      logError('fs:listPinnedTrash-failed', {
        err: err instanceof Error ? err.message : String(err)
      })
      return { ok: false, reason: 'io', error: '读取回收记录失败，请重试' }
    }
  }
)

/**
 * `fs:restorePinnedTrash`：按 token 把隐藏回收区条目**真实还原**回原目录。
 *
 * token 在 `pinnedTrash.restorePinnedTrash` 内过 UUID 白名单，原始 relFolder 也
 * 再过一次 `resolveWithinPinRoot` 同款根校验（`isWithinRoot`），绝不接收渲染层路径。
 * 原位置被占用时自动追加 `-2/-3`，`renamed:true` 必须提示用户。**永不 reject**。
 */
ipcMain.handle(
  IPC.fsRestorePinnedTrash,
  async (_e, input: FsRestorePinnedTrashInput): Promise<FsRestorePinnedTrashResult> => {
    try {
      const pinId = typeof input?.pinId === 'string' ? input.pinId : ''
      const token = typeof input?.token === 'string' ? input.token : ''
      const root = resolvePinnedRootById(pinId)
      if (!root.ok) return { ok: false, reason: 'guard', error: root.error }
      const restored = await restorePinnedTrash(root.absPath, token)
      logInfo('fs:restorePinnedTrash', { renamed: restored.renamed })
      return {
        ok: true,
        name: restored.name,
        relFolder: restored.relFolder,
        renamed: restored.renamed
      }
    } catch (err) {
      logError('fs:restorePinnedTrash-failed', {
        err: err instanceof Error ? err.message : String(err)
      })
      return { ok: false, reason: 'io', error: '还原失败，请稍后重试' }
    }
  }
)

/**
 * `fs:extractArchive`（浏览器 v2）：7z 解压 `dirRel` 下的压缩包到**同目录**的
 * 「压缩包主名」文件夹（`foo.tar.gz` → `foo/`）。
 *
 * - 压缩包按扩展名识别（`isArchiveName`，比 importer 的导入管线宽：tar/gz/bz2/xz 也认 ——
 *   导入要建资产目录所以收窄，浏览器内是「打开」语义）；
 * - 7z 探测复用 importer 同一条路（`main/paths.ts#findSevenZip`，含 `IDBOX_7Z` /
 *   `MODVAULT_7Z` 环境变量），缺失 → `reason:'no-7z'`（错误文案带下载地址）；
 * - **防穿越**：解压后 `findPathEscape` 递归校验整棵产物树都在目标目录内
 *   （符号链接同样算违规）—— 命中即整目录删除并拒绝，恶意压缩包的 `../` 逃逸走不出去；
 * - 半成品纪律：解压中途失败 → 目标目录整个删除，不留半个包。
 */
ipcMain.handle(
  IPC.fsExtractArchive,
  async (_e, input: FsExtractArchiveInput): Promise<FsExtractArchiveResult> => {
    try {
      const pinId = typeof input?.pinId === 'string' ? input.pinId : ''
      const dirRel = typeof input?.dirRel === 'string' ? input.dirRel : ''
      const name = typeof input?.name === 'string' ? input.name : ''
      const root = resolvePinnedRootById(pinId)
      if (!root.ok) return { ok: false, reason: 'guard', error: root.error }
      if (!isArchiveName(name)) {
        return {
          ok: false,
          reason: 'not-archive',
          error: '这不是支持的压缩包格式（zip / rar / 7z / tar / gz / bz2 / xz）'
        }
      }
      const guard = resolveEntryPath(root.absPath, dirRel, name)
      if (!guard.ok) {
        logWarn('ipc:guard', { channel: 'fsExtractArchive', reason: 'guard' })
        return { ok: false, reason: 'guard', error: guard.error }
      }
      const st = await fs.stat(guard.absPath).catch(() => null)
      if (st === null) return { ok: false, reason: 'io', error: '文件不存在或已被移动' }
      if (!st.isFile()) return { ok: false, reason: 'invalid', error: '这不是一个文件' }
      const sevenZip = findSevenZip()
      if (!sevenZip) {
        return {
          ok: false,
          reason: 'no-7z',
          error: `需要 7-Zip 才能解压：请安装（${SEVEN_ZIP_DOWNLOAD_URL}）或在设置中指定 7z.exe 路径`
        }
      }
      const dirName = deriveExtractDirName(name)
      const dest = path.join(path.dirname(guard.absPath), dirName)
      if (existsSync(dest)) {
        return { ok: false, reason: 'exists', error: '同名文件夹已存在' }
      }
      mkdirSync(dest)
      try {
        await extractWith7z(sevenZip, guard.absPath, dest, OPS_TIMEOUT_MS)
        const escape = await findPathEscape(dest)
        if (escape !== null) {
          await fs.rm(dest, { recursive: true, force: true }).catch(() => undefined)
          logWarn('ipc:guard', { channel: 'fsExtractArchive', reason: 'path-escape' })
          return { ok: false, reason: 'io', error: '压缩包内包含不安全的路径，已停止解压' }
        }
        logInfo('fs:extractArchive', { dirRel, dirName })
        return { ok: true, dirName }
      } catch (err) {
        await fs.rm(dest, { recursive: true, force: true }).catch(() => undefined)
        const message = err instanceof Error ? err.message : '解压失败'
        logError('fs:extractArchive-failed', { error: message.slice(0, 200) })
        return { ok: false, reason: 'io', error: message }
      }
    } catch (err) {
      logError('fs:extractArchive-failed', { err: err instanceof Error ? err.message : String(err) })
      return { ok: false, reason: 'io', error: '解压失败，请重试' }
    }
  }
)

/**
 * `fs:compressEntries`（浏览器 v2）：把 `dirRel` 下的多个条目压缩成**同目录**一个 zip。
 *
 * - 输出名（规则钉在 `archiveOps.deriveZipName`）：单条目 → 该条目主名（文件去扩展名）；
 *   多条目 → `归档 YYYY-MM-DD HHmm`（本地时间）。重名 → `reason:'exists'`；
 * - 引擎：优先 7z（`7z a -tzip`，资源管理器原生可开）；**7z 缺失降级** PowerShell
 *   `Compress-Archive`（`engine:'system'`）；降级也失败 → `reason:'system-fallback-failed'`
 *   （半成品 0 字节 zip 一并清理）；
 * - 名字非法 / 源不存在是**整批拒绝**（压缩是单次原子动作，没有部分成功可言）。
 */
ipcMain.handle(
  IPC.fsCompressEntries,
  async (_e, input: FsCompressEntriesInput): Promise<FsCompressEntriesResult> => {
    try {
      const pinId = typeof input?.pinId === 'string' ? input.pinId : ''
      const dirRel = typeof input?.dirRel === 'string' ? input.dirRel : ''
      const names = Array.isArray(input?.names) ? input.names : []
      const root = resolvePinnedRootById(pinId)
      if (!root.ok) return { ok: false, reason: 'guard', error: root.error }
      if (names.length === 0) {
        return { ok: false, reason: 'invalid', error: '没有选择要压缩的条目' }
      }
      if (names.length > FS_BATCH_MAX_ENTRIES) {
        return {
          ok: false,
          reason: 'too-many',
          error: `一次最多压缩 ${FS_BATCH_MAX_ENTRIES} 项，请分批操作`
        }
      }
      const dir = resolveWithinPinRoot(root.absPath, dirRel)
      if (!dir.ok) {
        logWarn('ipc:guard', { channel: 'fsCompressEntries', reason: 'out-of-root' })
        return { ok: false, reason: 'guard', error: dir.error }
      }
      const srcs: string[] = []
      for (const raw of names) {
        const name = typeof raw === 'string' ? raw : ''
        const bad = validateEntryName(name)
        if (bad !== null) return { ok: false, reason: 'invalid', error: bad }
        const abs = path.join(dir.absPath, name)
        if (!existsSync(abs)) {
          return { ok: false, reason: 'io', error: `「${name}」不存在或已被移动` }
        }
        srcs.push(abs)
      }
      const zipName = deriveZipName(srcs.map((_, i) => String(names[i])), new Date())
      const destZip = path.join(dir.absPath, zipName)
      if (existsSync(destZip)) {
        return { ok: false, reason: 'exists', error: '同名压缩包已存在' }
      }
      const sevenZip = findSevenZip()
      if (sevenZip) {
        try {
          await compressWith7z(sevenZip, srcs, destZip, OPS_TIMEOUT_MS)
          logInfo('fs:compressEntries', { zipName, engine: '7z', count: srcs.length })
          return { ok: true, zipName, engine: '7z' }
        } catch (err) {
          const message = err instanceof Error ? err.message : '压缩失败'
          logError('fs:compressEntries-failed', { error: message.slice(0, 200) })
          return { ok: false, reason: 'io', error: message }
        }
      }
      try {
        await compressWithPowerShell(srcs, destZip, OPS_TIMEOUT_MS)
        logInfo('fs:compressEntries', { zipName, engine: 'system', count: srcs.length })
        return { ok: true, zipName, engine: 'system' }
      } catch (err) {
        await fs.rm(destZip, { force: true }).catch(() => undefined)
        const message = err instanceof Error ? err.message : '压缩失败'
        logWarn('fs:compressEntries-fallback-failed', { error: message.slice(0, 200) })
        return { ok: false, reason: 'system-fallback-failed', error: message }
      }
    } catch (err) {
      logError('fs:compressEntries-failed', { err: err instanceof Error ? err.message : String(err) })
      return { ok: false, reason: 'io', error: '压缩失败，请重试' }
    }
  }
)

/**
 * `fs:openWith`（浏览器 v2）：对 `dirRel` 下的文件弹 **Windows「打开方式」对话框**
 * （标准做法 `rundll32 shell32.dll,OpenAs_RunDLL <文件>`）。
 *
 * - 对话框是 fire-and-forget：spawn 受理即 `{ok:true}`，rundll32 之后的失败只落日志
 *   （对话框本身没有可回收的错误通道，渲染层无需提示）；
 * - `{ok:false}` 仅在守卫拒绝 / 源不存在 / spawn 本身发不出去时出现；
 * - 守卫与其它通道同一套（id 白名单 + dirRel 前缀 + 单段名）。
 */
ipcMain.handle(IPC.fsOpenWith, (_e, input: FsOpenWithInput): FsOpenWithResult => {
  try {
    const pinId = typeof input?.pinId === 'string' ? input.pinId : ''
    const dirRel = typeof input?.dirRel === 'string' ? input.dirRel : ''
    const name = typeof input?.name === 'string' ? input.name : ''
    const root = resolvePinnedRootById(pinId)
    if (!root.ok) return { ok: false, error: root.error }
    const guard = resolveEntryPath(root.absPath, dirRel, name)
    if (!guard.ok) {
      logWarn('ipc:guard', { channel: 'fsOpenWith', reason: 'guard' })
      return { ok: false, error: guard.error }
    }
    const st = statSync(guard.absPath)
    if (!st.isFile()) return { ok: false, error: '只能对文件使用「打开方式」' }
    const child = spawn('rundll32', ['shell32.dll,OpenAs_RunDLL', guard.absPath], {
      windowsHide: true,
      stdio: 'ignore'
    })
    child.on('error', (err) => {
      logWarn('fs:openWith-spawn', { error: err.message })
    })
    child.unref()
    logInfo('fs:openWith', { dirRel })
    return { ok: true }
  } catch (err) {
    logError('fs:openWith-failed', { err: err instanceof Error ? err.message : String(err) })
    return { ok: false, error: '无法打开「打开方式」对话框' }
  }
})

/**
 * `fs:copyIntoPin`（2026-12-02 拖放路由）：把**外部**文件 / 文件夹原样放入钉选目录。
 *
 * 为什么这条通道与 `import:paths` 并存而不合并：导入会解压、会按类型归档、还会按
 * `archiveDisposal` 把用户的源文件送进回收站 —— 三者都不报错。钉选落点的语义是
 * "和资源管理器一样，拖到哪个文件夹就放哪个文件夹"，必须是一条**完全独立**的通道
 * （docs/64 §3.4、docs/65 §1.2）。
 *
 * 守卫分工（同既有 `fs:*` 写通道的取证口径）：
 * - G1 钉选 id 白名单 → `resolvePinnedRootById`（不信渲染层路径）；
 * - G2 `dirRel` 逐段 resolve + 前缀校验 → `resolveWithinPinRoot`；
 * - G3-G12（库内目标 / 库内源 / 自嵌套 / 单段名 / 路径长度 / 批量上限 / 空间 / 重名）
 *   全部收在 `main/pinnedCopy.ts#copyIntoPin`；
 * - `batchId` 过 UUID 白名单（挡注入，也防两个批次互相取消错对象）。
 *
 * **永不 reject**：整批失败收口 `{ok:false, reason, error}`，条目级失败在 `failed[]`。
 */
ipcMain.handle(
  IPC.fsCopyIntoPin,
  async (e, input: FsCopyIntoPinInput): Promise<FsCopyIntoPinResult> => {
    try {
      const pinId = typeof input?.pinId === 'string' ? input.pinId : ''
      const dirRel = typeof input?.dirRel === 'string' ? input.dirRel : ''
      const mode = input?.mode === 'move' ? 'move' : 'copy'
      const rawSources = Array.isArray(input?.sources) ? input.sources : []
      const sources = rawSources.filter(
        (s): s is string => typeof s === 'string' && s.length > 0 && !s.includes('\0')
      )
      // 有条目被判非法就**整批拒**，不要"默默少放几个" —— 用户拖了 3 个进来、
      // 结果只进了 2 个且没有任何提示，是比报错更难查的失败。
      if (sources.length !== rawSources.length) {
        logWarn('ipc:guard', { channel: 'fs:copyIntoPin', reason: 'bad-source-path' })
        return { ok: false, reason: 'invalid', error: '文件路径不合法，请重新拖动' }
      }
      // G1
      const root = resolvePinnedRootById(pinId)
      if (!root.ok) return { ok: false, reason: 'guard', error: root.error }
      // G2
      const dir = resolveWithinPinRoot(root.absPath, dirRel)
      if (!dir.ok) {
        logWarn('ipc:guard', { channel: 'fs:copyIntoPin', reason: 'out-of-root' })
        return { ok: false, reason: 'guard', error: dir.error }
      }
      if (!isValidCopyBatchId(input?.batchId)) {
        logWarn('ipc:guard', { channel: 'fs:copyIntoPin', reason: 'bad-batch-id' })
        return { ok: false, reason: 'invalid', error: '批次标识不合法' }
      }
      if (sources.length === 0) {
        return { ok: false, reason: 'invalid', error: '没有要放入的文件' }
      }
      const result = await copyIntoPin({
        batchId: input.batchId,
        targetDirAbs: dir.absPath,
        sources,
        mode,
        // 剪贴板「剪切」跨盘时 = 复制 + 源进回收站（docs/25 定案 A）；拖拽恒为 copy
        moveFallback: input?.moveFallback === 'trash' ? 'trash' : 'copy',
        // 库根只从主进程自己的 settings 取：G3/G6 是"最后一类危险落点"的最终防线
        libraryDir: typeof settings?.libraryDir === 'string' ? settings.libraryDir : '',
        // 进度按条目推给**发起方窗口**（e.sender 而不是 win：多窗口/重载时更准）
        onProgress: (ev) => {
          try {
            if (!e.sender.isDestroyed()) e.sender.send(IPC.fsCopyProgress, ev)
          } catch {
            /* 窗口在复制过程中关掉了：进度没人收，但复制本身要继续跑完 */
          }
        }
      }, {
        /*
         * 剪贴板「剪切」跨盘时把源送进**回收站**（不是永久删）——docs/25 定案 A。
         * 策略与其它删除链路同一份（`shell.trashItem` 优先，`trash` 包兜底）：
         * 网络盘上 shell.trashItem 会失败，兜底能托住。
         * ⚠️ 只有 `moveFallback === 'trash'` 时 `copyIntoPin` 才会调它 ——
         * 拖拽 Shift 那条路（默认 'copy'）永远不会进来，源文件必须保留。
         */
        trashSource: async (src: string): Promise<boolean> => {
          const failed = await trashPaths([src], trashStrategy)
          return failed.length === 0
        }
      })
      if (result.ok) {
        logInfo('fs:copyIntoPin', {
          dirRel,
          mode,
          placed: result.placed.length,
          failed: result.failed.length,
          sameDir: result.sameDir?.length ?? 0,
          cancelled: result.cancelled
        })
      } else {
        logWarn('fs:copyIntoPin-rejected', { reason: result.reason })
      }
      return result
    } catch (err) {
      logError('fs:copyIntoPin-failed', { err: err instanceof Error ? err.message : String(err) })
      return { ok: false, reason: 'io', error: '放入失败，请重试' }
    }
  }
)

/**
 * `fs:cancelCopyBatch`：取消一个进行中的复制 / 移动批次（条目边界生效）。
 *
 * 幂等：批次已经跑完 / 从未存在都返回 `{ok:true}` —— 用户在结果条消失前点取消
 * 不该看到一个"找不到批次"的错误。
 */
ipcMain.handle(
  IPC.fsCancelCopyBatch,
  (_e, input: FsCancelCopyBatchInput): FsCancelCopyBatchResult => {
    const res = cancelCopyBatch(input?.batchId)
    if (!res.ok) return { ok: false, reason: 'invalid', error: res.error }
    logInfo('fs:cancelCopyBatch', { batchId: typeof input?.batchId === 'string' ? input.batchId : '' })
    return { ok: true }
  }
)

// ── 2026-12-02 系统剪贴板（钉选目录的复制 / 剪切 / 粘贴，docs/25 TODO-16）────────
//
// ⛔ 不用 Electron 的 `clipboard.writeBuffer('CF_HDROP')`：那写的是**自定义格式**，
// 系统与资源管理器都读不到，而且**全程不报错**（写入成功、readBuffer 也读得回）。
// 判据只有一条：`Get-Clipboard -Format FileDropList` 读得到 / 资源管理器能粘出来。
// ⇒ 走 PowerShell 子进程（见 `main/clipboardFiles.ts` 头注释）。

/** 剪贴板脚本路径（打包态在 `<resources>/ps/`，开发态回落到仓库 `resources/ps/`） */
function clipboardPs1(): string {
  return clipboardScriptPath({
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    appPath: app.getAppPath()
  })
}

/**
 * `fs:clipboardWrite`：把文件路径写进系统剪贴板（复制=1 / 剪切=2）。
 *
 * - 剪切**只写标记、不删文件**：源在"粘贴那一刻"才由接收方处理（Windows 语义）。
 *   我们作为**发出方**时绝不加删除逻辑 —— 那是资源管理器的事（docs/25 P1 / 该节禁令）；
 * - 超时 10s、失败降级 `{ok:false, reason:'io'}`，**永不 reject**（菜单不能挂在子进程上）。
 */
ipcMain.handle(
  IPC.fsClipboardWrite,
  async (_e, input: ClipboardWriteInput): Promise<ClipboardWriteResult> => {
    const effect = input?.effect === 'cut' ? 'cut' : 'copy'
    // 路径由 main 自己拼（渲染层只给 pinId + dirRel + 单段名）——与其它 fs:* 写通道同口径
    const pinId = typeof input?.pinId === 'string' ? input.pinId : ''
    const dirRel = typeof input?.dirRel === 'string' ? input.dirRel : ''
    const names = Array.isArray(input?.names) ? input.names.filter((n) => typeof n === 'string') : []
    const root = resolvePinnedRootById(pinId)
    if (!root.ok) return { ok: false, reason: 'guard', error: root.error }
    const dir = resolveWithinPinRoot(root.absPath, dirRel)
    if (!dir.ok) {
      logWarn('ipc:guard', { channel: 'fs:clipboardWrite', reason: 'out-of-root' })
      return { ok: false, reason: 'guard', error: dir.error }
    }
    const paths: string[] = []
    for (const name of names) {
      const guard = resolveEntryPath(root.absPath, dirRel, name)
      if (!guard.ok) return { ok: false, reason: 'invalid', error: guard.error }
      paths.push(guard.absPath)
    }
    const res = await writeClipboardFiles({ paths, effect }, clipboardPs1())
    if (!res.ok) {
      logWarn('fs:clipboardWrite-failed', { error: res.error })
      return { ok: false, reason: 'io', error: res.error }
    }
    logInfo('fs:clipboardWrite', { count: res.count, effect: res.effect })
    return { ok: true, count: res.count }
  }
)

/**
 * `fs:clipboardRead`：读回文件列表 + 剪切标记（判空**必须**走这条，
 * `clipboard.availableFormats()` 看不到从资源管理器复制来的文件列表）。
 * 失败时 `available:false`，渲染层据此把「粘贴」置灰并说明原因。
 */
ipcMain.handle(IPC.fsClipboardRead, (): Promise<ClipboardReadResult> =>
  readClipboardFiles(clipboardPs1())
)

/**
 * `fs:entryThumb`（图标视图缩略图）：取钉选目录里一个文件的预览图。
 *
 * 分派与缓存全部收在 `main/pinnedThumb.ts#resolveThumbForEntry`（本 handler 只做
 * pinId 解析与日志收口）：图片解码降采样 ≤512、SKP 复用 `skpPreview.ts` 提取内嵌
 * 预览、其他扩展名 `not-available`（渲染层自绘类型图标兜底，**不做**系统级缩略图）。
 * 缓存 `<userData>/pinned-thumbs/`，URL 走专用协议 `pinned-thumb://`（禁止 file://）；
 * 并发由模块内 promise 池限到 4，大文件夹批量请求不会卡死主进程。
 * 守卫与其它 fs:* 通道同一套（id 白名单 → resolveThumbForEntry 内做 dirRel/name 校验），
 * 越界记 `ipc:guard` warn（与只读通道同一取证口径）。全程**永不 reject**。
 */
ipcMain.handle(IPC.fsEntryThumb, (_e, input: FsEntryThumbInput): Promise<PinnedEntryThumbResult> => {
  try {
    const pinId = typeof input?.pinId === 'string' ? input.pinId : ''
    const dirRel = typeof input?.dirRel === 'string' ? input.dirRel : ''
    const name = typeof input?.name === 'string' ? input.name : ''
    const root = resolvePinnedRootById(pinId)
    if (!root.ok) {
      return Promise.resolve({ ok: false, reason: 'guard', error: root.error })
    }
    return resolveThumbForEntry(root.absPath, dirRel, name).then((result) => {
      if (!result.ok && result.reason === 'guard') {
        logWarn('ipc:guard', { channel: 'fsEntryThumb', reason: 'guard' })
      } else if (!result.ok && result.reason === 'io') {
        logError('fs:entryThumb-io', { dirRel, name })
      }
      return result
    })
  } catch (err) {
    logError('fs:entryThumb-failed', { err: err instanceof Error ? err.message : String(err) })
    return Promise.resolve({ ok: false, reason: 'io' })
  }
})

/**
 * 在资源管理器中按**条目**揭示钉选目录里的一个文件 / 子目录（`fs:revealEntry`，
 * 2026-11-25 缺陷修复）。
 *
 * 缺陷：渲染层右键「在资源管理器中显示」复用 `home:pinnedOpen`，那条通道的语义是
 * 「打开钉选根」——**不带子路径**，所以在子目录里右键任何文件都弹到钉选根。
 * 既有的 `shell:reveal` 又有 0.9.2 守卫（只放行库根 ∪ 日志目录），钉选路径会被拒，
 * 不能把钉选根塞进它的白名单（等于给整条 reveal 通道开口子），故单开本条通道。
 *
 * 守卫与其它 `fs:*` 同源、零放宽：
 * - 只收 `pinId`（`resolvePinnedRootById` 从主进程自己的 settings 解析钉选根）；
 * - `relPath` 过 `resolveWithinPinRoot` 逐段 resolve + 前缀校验（`..` 穿越 /
 *   绝对路径注入 / 盘符切换全拒），越界记 `ipc:guard` warn；
 * - 路径交给 `revealEntryInExplorer`（`main/pinnedReveal.ts`）做 stat + shell 调用，
 *   文件与目录都走 `shell.showItemInFolder`（目录 = 在父目录里选中它）。
 *
 * 全程 try/catch 收口 `FsRevealEntryResult`，**永不 reject**。
 */
ipcMain.handle(IPC.fsRevealEntry, (_e, input: FsRevealEntryInput): FsRevealEntryResult => {
  try {
    const pinId = typeof input?.pinId === 'string' ? input.pinId : ''
    const relPath = typeof input?.relPath === 'string' ? input.relPath : ''
    const root = resolvePinnedRootById(pinId)
    if (!root.ok) {
      logWarn('ipc:guard', { channel: 'fsRevealEntry', reason: 'unknown-id' })
      return { ok: false, reason: 'guard', error: root.error }
    }
    const guard = resolveWithinPinRoot(root.absPath, relPath)
    if (!guard.ok) {
      logWarn('ipc:guard', { channel: 'fsRevealEntry', reason: 'out-of-root' })
      return { ok: false, reason: 'guard', error: guard.error }
    }
    const result = revealEntryInExplorer(guard.absPath)
    if (!result.ok) {
      logWarn('fs:revealEntry-miss', { relPath, error: result.error })
    }
    return result
  } catch (err) {
    logError('fs:revealEntry-failed', { err: err instanceof Error ? err.message : String(err) })
    return { ok: false, reason: 'io', error: '无法在资源管理器中显示这个条目，请重试' }
  }
})

/**
 * 打开 / 显示 / 删除三条**破坏性**通道的允许根（0.9.2 守卫）。
 *
 * ⚠️ 必须包含日志目录：`SettingsDialog` 的「打开日志文件夹」调 `openPath(logStat.dir)`，
 * 该目录在 `<userData>/logs`、**在库根之外**。只放库根会把这个功能直接打断。
 *
 * `logDir()` 依赖 `app.getPath('userData')`，理论上在 ready 前会抛；IPC 处理器
 * 只会在 ready 之后被调用，这里仍然兜一层，避免守卫本身成为新的崩溃点。
 */
function allowedOpenRoots(): string[] {
  const roots: string[] = []
  if (typeof settings?.libraryDir === 'string' && settings.libraryDir.length > 0) {
    roots.push(settings.libraryDir)
  }
  try {
    const dir = logDir()
    if (typeof dir === 'string' && dir.length > 0) roots.push(dir)
  } catch {
    // userData 还没就绪 → 只放行库根，日志功能这次不可用但不崩
  }
  return roots
}

/** `openPath` 被守卫拒绝时返回的错误消息（契约：null=成功，字符串=错误） */
const OPEN_PATH_DENIED = '拒绝访问：该路径不在素材库或日志目录内'

/**
 * 打开文件 / 文件夹（可执行外部关联程序）。
 *
 * **守卫（0.9.2）**：入参必须是「库根 ∪ 日志目录」内的绝对路径，否则不调
 * `shell.openPath`（防渲染层被注入后借系统关联程序执行任意本机文件），
 * 记一条 `ipc:guard` warn 并返回错误消息（渲染层据此提示用户）。
 */
ipcMain.handle(IPC.openPath, async (_e, p: unknown) => {
  const guard = guardOpenPaths(p, allowedOpenRoots())
  const target = guard.ok[0]
  if (!target) {
    logWarn('ipc:guard', { channel: 'openPath', rejected: guard.rejected })
    return OPEN_PATH_DENIED
  }
  const err = await shell.openPath(target)
  return err || null
})

/**
 * 在资源管理器中显示某一项。
 *
 * **守卫（0.9.2）**：与 `openPath` 同一口径（同一套允许根）；被拒时**静默返回**，
 * 保持 `void` 契约不变（渲染层不读返回值，也不需要弹窗）。
 */
ipcMain.handle(IPC.reveal, (_e, p: unknown) => {
  const guard = guardOpenPaths(p, allowedOpenRoots())
  const target = guard.ok[0]
  if (!target) {
    logWarn('ipc:guard', { channel: 'reveal', rejected: guard.rejected })
    return
  }
  shell.showItemInFolder(target)
})

/**
 * 删除链路（P0-16）：把资产目录移入回收站。
 *
 * 2026-10 装机缺陷修复：原实现直接调 `trash` 包，打包态从 asar 内 spawn
 * `windows-trash.exe` 报 ENOENT → 静默失败 →「删除模型功能失效」。
 * 现走 `main/trash.ts` 策略（shell.trashItem 优先），**失败不再静默**：
 * 记日志 + 返回失败清单，渲染层据此保留索引并提示用户。
 *
 * **守卫（0.9.2）**：只接受库内、且不是结构节点（库根本身 / 大类目录 /
 * `.trash` / `.staging`）的路径 —— 这一通道是唯一**不可逆**的入口。
 * 被拒的路径**并入 `failed`**：`store.commitDelete` 按该数组决定"哪些资产
 * 保留索引并提示失败"，契约（返回 `string[]`）保持不变。
 */
ipcMain.handle(IPC.trashPaths, async (_e, paths: unknown) => {
  const requested = Array.isArray(paths) ? paths.length : 0
  const guard = guardTrashPaths(paths, settings?.libraryDir ?? '')
  if (guard.rejected.length > 0) {
    logError('ipc:guard', undefined, {
      channel: 'trashPaths',
      libraryDir: settings?.libraryDir ?? '',
      rejected: guard.rejected
    })
  }
  const failed = await trashPaths(guard.ok, trashStrategy)
  // 被守卫拒绝的路径与"移动失败"同等对待：都不进回收站、都保留索引
  const allFailed = [...failed, ...guard.rejected]
  if (allFailed.length > 0) {
    console.error('[idbox] trashPaths 失败（文件可能被占用、不存在或被守卫拒绝）：', allFailed)
    logError('trash:failed', undefined, {
      failed: allFailed,
      requested,
      rejected: guard.rejected.length
    })
  }
  return allFailed
})

// ── C 线：库内「最近删除」（docs/20 §4） ─────────────────────────────
//
// 保留期四档（Settings.trashRetention）：
//   '5d' | '10d' | '30d' → 软删进 `.trash/`（本组 IPC）
//   'recycle'            → 渲染层继续用上面的 `trashPaths`（旧行为，5 秒撤销条）
// 到期/超容量/手动清空才 `trashOne` 进**系统回收站**（双保险）。

/** 错误 → 可读原因（失败项上报用） */
function reasonOf(err: unknown): string {
  return err instanceof Error ? err.message : String(err)
}

/** 软删：批量把资产目录移到 `<库根>/.trash/`（单个失败不阻断其余） */
ipcMain.handle(IPC.trashSoftDelete, async (_e, items: TrashSoftDeleteItem[]) => {
  const ok: Array<{ id: string; trashRel: string; deletedAt: number; size: number }> = []
  const failed: Array<{ id: string; reason: string }> = []
  for (const it of Array.isArray(items) ? items : []) {
    const id = typeof it?.id === 'string' ? it.id : ''
    const folder = typeof it?.folder === 'string' ? it.folder : ''
    try {
      const r = await moveToLibraryTrash(settings.libraryDir, id, folder)
      ok.push({ id, trashRel: r.trashRel, deletedAt: r.deletedAt, size: r.size })
    } catch (err) {
      failed.push({ id, reason: reasonOf(err) })
    }
  }
  if (failed.length > 0) logWarn('trash:softDelete', { ok: ok.length, failed })
  else if (ok.length > 0) logInfo('trash:softDelete', { ok: ok.length })
  return { ok, failed }
})

/** 还原：从 `.trash/` 搬回原路径（重名 → 追加序号，`renamed` 必须由 UI 提示） */
ipcMain.handle(IPC.trashRestore, async (_e, items: TrashRestoreItem[]) => {
  const ok: Array<{ id: string; folder: string; relFolder: string; renamed: boolean }> = []
  const failed: Array<{ id: string; reason: string }> = []
  for (const it of Array.isArray(items) ? items : []) {
    const id = typeof it?.id === 'string' ? it.id : ''
    try {
      const r = await restoreFromLibraryTrash(settings.libraryDir, {
        trashRel: String(it?.trashRel ?? ''),
        relFolder: String(it?.relFolder ?? ''),
        name: String(it?.name ?? '')
      })
      ok.push({ id, folder: r.folder, relFolder: r.relFolder, renamed: r.renamed })
    } catch (err) {
      failed.push({ id, reason: reasonOf(err) })
    }
  }
  if (failed.length > 0) logWarn('trash:restore', { ok: ok.length, failed })
  return { ok, failed }
})

/** 彻底删除：指定软删项 → 系统回收站 */
ipcMain.handle(IPC.trashPurge, async (_e, items: TrashPurgeItem[]) => {
  const failures: Array<{ id: string; reason: string }> = []
  let purged = 0
  for (const it of Array.isArray(items) ? items : []) {
    const id = typeof it?.id === 'string' ? it.id : ''
    try {
      await purgeToRecycleBin(settings.libraryDir, String(it?.trashRel ?? ''), trashStrategy)
      purged += 1
    } catch (err) {
      failures.push({ id, reason: reasonOf(err) })
    }
  }
  return { purged, failed: failures.length, failures }
})

/** 清空回收区：全部 → 系统回收站（单个失败不阻断其余） */
ipcMain.handle(IPC.trashEmptyAll, async () => {
  const r = await emptyLibraryTrash(settings.libraryDir, trashStrategy)
  if (r.purged > 0 || r.failed > 0) logInfo('trash:emptyAll', r)
  return { purged: r.purged, failed: r.failed, failures: r.failures }
})

/** 到期 / 超容量清理（设置页手动触发 / 启动 / 定时共用） */
ipcMain.handle(
  IPC.trashSweep,
  async (_e, opts?: { retentionDays?: number; maxBytes?: number }) => {
    return runTrashSweep(opts)
  }
)

/**
 * 执行一次回收区清理。
 *
 * `recycle` 档（天数 0）**仍做容量兜底**：用户从 30 天档切到 recycle 时，
 * 历史 `.trash` 残留不会被永久遗忘。失败只记日志，不影响启动/UI。
 */
async function runTrashSweep(opts?: {
  retentionDays?: number
  maxBytes?: number
}): Promise<{ purged: number; failed: number; bytes: number }> {
  const configured = TRASH_RETENTION_DAYS[settings.trashRetention] ?? 30
  // recycle 档（0 天）按 30 天清理历史残留，避免旧档遗留永远占盘
  const days = Number.isFinite(opts?.retentionDays)
    ? Math.max(0, Math.floor(opts!.retentionDays!))
    : configured > 0
      ? configured
      : 30
  const maxBytes =
    typeof opts?.maxBytes === 'number' && opts.maxBytes > 0 ? opts.maxBytes : TRASH_MAX_BYTES
  try {
    const r = await sweepExpired(settings.libraryDir, days, maxBytes, trashStrategy)
    if (r.purged > 0 || r.failed > 0) logInfo('trash:sweep', { ...r, days, maxBytes })
    return r
  } catch (err) {
    logError('trash:sweep:error', err)
    return { purged: 0, failed: 0, bytes: 0 }
  }
}

ipcMain.handle(IPC.openLibrary, async () => {
  const err = await shell.openPath(settings.libraryDir)
  return err || null
})

ipcMain.handle(IPC.renameAsset, async (_e, folder: string, newName: string) => {
  return renameAssetFolder(folder, sanitizeName(newName))
})

/**
 * 批量重命名资产**文件夹**（0.6.0，docs/22 §3.4）。
 *
 * 安全边界全部在 `main/rename.ts` 里（预检 + 同父目录约束 + 失败回滚）；
 * 这里只做两件事：① 用**主进程的** libraryDir 做根目录校验（不信任渲染层）；
 * ② 落一条 info 日志（批量磁盘动作必须可追溯）。
 * 渲染层的 Dexie 更新不在这里做（main 拿不到 Dexie），见 `store.applyRenames`。
 */
ipcMain.handle(IPC.renameFolders, async (_e, plan: RenameFolderPlanItem[]) => {
  const list = Array.isArray(plan) ? plan : []
  if (list.length === 0) return { renamed: [], failed: [], rolledBack: false }
  try {
    const result = await renameAssetFolders(list, { libraryDir: settings.libraryDir })
    logInfo('asset:renameFolders', {
      total: list.length,
      renamed: result.renamed.length,
      failed: result.failed.length,
      rolledBack: result.rolledBack,
      reasons: result.failed.slice(0, 5).map((f) => f.reason)
    })
    return result
  } catch (err) {
    // renameAssetFolders 内部已把可预期错误转成 failed 列表；走到这里说明是意外异常
    logError('asset:renameFolders:threw', err, { total: list.length })
    return {
      renamed: [],
      failed: list.map((it) => ({
        id: String(it?.id ?? ''),
        reason: `重命名异常：${err instanceof Error ? err.message : String(err)}`
      })),
      rolledBack: false
    }
  }
})

/**
 * 截图/本地图片设为封面（2026-10 装机反馈，任务 3）。
 *
 * 安全三查（与 drag:start 同口径）：
 *   ① 资产 folder 必须 resolve 后位于库目录内（isWithinRoot）——防渲染层被注入时
 *      把封面写进任意目录；
 *   ② 图片必须过 magic bytes 校验（JPEG/PNG）且 ≤20MB（coverImage.ts 纯函数）；
 *   ③ **源文件允许在库外**（用户的截图常在桌面/下载目录）——只有落点被约束。
 * 返回 rel（相对资产文件夹）供渲染层 `setCover(id, rel)` 收尾；任何一步失败返回 null。
 */
ipcMain.handle(IPC.setCoverImage, async (_e, payload: SetCoverImagePayload) => {
  if (!payload?.folder || (payload.source !== 'clipboard' && payload.source !== 'file')) return null
  const lib = path.resolve(settings.libraryDir)
  const folder = path.resolve(payload.folder)
  if (!isWithinRoot(lib, folder, path.sep)) {
    console.warn('[idbox] setCoverImage 拒绝越界资产目录：', payload.folder)
    logWarn('cover:rejected-outside-library', { folder: payload.folder })
    return null
  }

  let buf: Buffer
  try {
    if (payload.source === 'file') {
      if (!payload.path) return null
      // 先 stat 预检体积：超大文件直接拒，不读进内存
      const st = await fs.stat(payload.path)
      if (!st.isFile() || st.size > MAX_COVER_IMAGE_BYTES) return null
      buf = await fs.readFile(payload.path)
    } else {
      if (!payload.data) return null
      // base64 长度 ≈ 字节数 × 4/3；超限先按字符串长度拒，避免无谓 decode
      if (payload.data.length > Math.ceil((MAX_COVER_IMAGE_BYTES * 4) / 3)) return null
      buf = Buffer.from(payload.data, 'base64')
    }
  } catch {
    return null
  }

  try {
    return await writeCoverImageInto(folder, buf)
  } catch (err) {
    console.error('[idbox] setCoverImage 写盘失败：', payload.folder, err)
    logError('cover:write-failed', err, { folder: payload.folder })
    return null
  }
})

/**
 * 知末**只取详情页**的轻量通道（站方分类 / 风格 / 版本 / 标题）。
 *
 * 为什么单独开一条通道，而不是复用封面通道：
 * 封面通道必须走完「详情页 → 下图片 → 校验 ≥200px」十步才算成功，
 * **图片 404 / 太小会让"详情页其实已经拿到分类"一起丢**。
 * 本通道只发一次详情页 GET，解析 `classifyBaseName` 等元信息，
 * **零图片请求、零写盘**，因此也**不需要 `folder` / 库内越界校验**。
 *
 * 只做三件事：
 *   ① 参数校验：`id` 非字符串 / 空 → `no-id`（核心模块会再校验一次格式，不发请求）；
 *   ② 调 `fetchZhimoMeta({ id })`（它**绝不抛错**，失败返回 reason）；
 *   ③ 失败记一条 warn（**不是 error**：站方没有这个 ID / 网络抖动都是正常业务结果），
 *      成功原样把四个字段回给渲染层（`null` = 站方没给，**不是失败**）。
 *
 * ⚠️ 本通道**不做分类映射**：渲染层落库前必须查
 * `shared/zhimoTaxonomyMap.ts` 的 `mapZhimoCategory(name, kind)`。
 */
ipcMain.handle(
  IPC.fetchZhimoMeta,
  async (_e, payload: FetchZhimoMetaPayload): Promise<FetchZhimoMetaResult> => {
    const id = typeof payload?.id === 'string' ? payload.id : ''
    if (!id) return { ok: false, reason: 'no-id' }

    const res = await fetchZhimoMeta({ id })
    if (!res.ok) {
      logWarn('zhimo:meta-failed', { id, reason: res.reason })
      return { ok: false, reason: res.reason }
    }

    // 显式摊平五个字段（不透传内部对象，避免将来加字段时无意改 IPC 契约）
    return {
      ok: true,
      classifyBaseName: res.classifyBaseName,
      style: res.style,
      version: res.version,
      title: res.title,
      // 【docs/35 T-01】面包屑（S2 源）；没有就不带该字段（`undefined` ≠ 空数组）
      ...(res.breadcrumb ? { breadcrumb: res.breadcrumb } : {})
    }
  }
)

/**
 * 知末封面抓取（docs/24 §3.4，T-03）。
 *
 * 只做四件事（抓取/解析/校验/落盘全在 `zhimoCover.ts`，那里刻意不 import electron，
 * 好处是能被 vitest 直接单测）：
 *   ① `folder` 必须 resolve 后位于库目录内（`isWithinRoot`）——核心模块**故意不做**
 *      越界校验，安全边界必须落在 IPC 这一层（防渲染层被注入时往任意目录写文件）；
 *      越界一律返回 `{ok:false, reason:'write-failed'}`（IPC 表面只有一种形状）；
 *   ② 调 `refreshZhimoCoverInto(folder, id)`（它**绝不抛错**，失败也返回 reason）；
 *   ③ 走 `mainImageUrl` 兜底（`watermarked === true`）时记**一条** warn ——
 *      这是"静默产出带水印封面"的唯一可观测信号，不记就再也没人知道；
 *   ④ 失败记 warn（**不是 error**：知末上没有这个 ID / 网络抖动都是正常业务结果，
 *      记 error 会把日志噪音顶满，真异常反而被淹），并带上**能定位**的字段：
 *      `step`（page|image）/ `attempt`（1|2）/ `elapsedMs`（本次尝试）/
 *      `totalMs`（入口起累计）。2026-10 那次事故只有 `reason` 可用，
 *      只能靠"两条日志间隔 15s"反推卡在详情页 —— 这种猜法不该再来一次；
 *   ⑤ 每次"还会重试"的尝试失败各记一条 `zhimo:cover-retry`：让"重试过"这件事
 *      在日志里是**显式**的，而不是靠 attempt 字段去推。
 *
 * 写库（cover / coverSource / files / 缩略图）由渲染层 `commitCover` 完成。
 */
ipcMain.handle(
  IPC.fetchZhimoCover,
  async (_e, payload: FetchZhimoCoverPayload): Promise<FetchZhimoCoverResult> => {
    const id = typeof payload?.id === 'string' ? payload.id : ''
    // 语义分开：ID 不合法 → no-id（核心模块会再校验一次）；folder 缺失 → write-failed
    if (!id) return { ok: false, reason: 'no-id' }
    if (!payload?.folder) return { ok: false, reason: 'write-failed' }

    const lib = path.resolve(settings.libraryDir)
    const folder = path.resolve(payload.folder)
    if (!isWithinRoot(lib, folder, path.sep)) {
      console.warn('[idbox] zhimo:fetchCover 拒绝越界资产目录：', payload.folder)
      logWarn('zhimo:cover-rejected-outside-library', { id, folder: payload.folder })
      return { ok: false, reason: 'write-failed' }
    }

    // 最后一次尝试的失败现场：`onAttemptFailed` 每发失败都回调，这里只留最后一发，
    // 它就是 `cover-failed` 日志里 step / attempt / elapsedMs 的来源。
    const diagnostics: { last: ZhimoAttemptFailure | null } = { last: null }
    const res = await refreshZhimoCoverInto(folder, id, {
      onAttemptFailed: (failure) => {
        diagnostics.last = failure
        // 只有"还会再试"才单独记一条：日志能直接看出"抖了一下 → 重试"，
        // 不必从两条 `cover-failed` 的时间差去反推。
        if (failure.willRetry) {
          logWarn('zhimo:cover-retry', {
            id,
            reason: failure.reason,
            step: failure.step,
            attempt: failure.attempt,
            elapsedMs: failure.elapsedMs,
            totalMs: failure.totalMs
          })
        }
      }
    })
    if (!res.ok) {
      // `FetchZhimoCoverResult.reason` 在类型上是可选的（IPC 表面只有一种形状），
      // 但走到这里 `refreshZhimoCoverInto` 一定给了 reason；兜底只为收窄类型。
      const reason = res.reason ?? 'network'
      logWarn('zhimo:cover-failed', zhimoCoverFailLogContext(id, reason, diagnostics.last))
      return { ok: false, reason }
    }
    if (res.watermarked) {
      // 主路径（image6 无水印 400×300）成功时不会走到这里；走到说明站点把
      // `listImageUrl` 字段去掉了、只能用 image2 的带水印大图兜底。
      logWarn('zhimo:cover-watermarked', { id, host: res.sourceHost })
    }
    return res
  }
)

ipcMain.handle(IPC.rescan, (_e, locks?: unknown) => {
  // 用户定案的大类锁（2026-12-02 拖放路由）：渲染层传 `[folderLower, kind][]`，
  // 这里还原成 Map 交给扫描器。**key 统一小写**（Windows 路径大小写不敏感），
  // 与 `rescan.ts` 里的 `folder.toLowerCase()` 对齐 —— 两边算法不一致就等于没锁。
  const kindLocks = new Map<string, AssetKind>()
  if (Array.isArray(locks)) {
    for (const pair of locks) {
      if (!Array.isArray(pair) || pair.length !== 2) continue
      const [folder, kind] = pair
      if (typeof folder !== 'string' || folder.length === 0) continue
      if (typeof kind !== 'string') continue
      kindLocks.set(folder.toLowerCase(), kind as AssetKind)
    }
  }
  return rescanLibrary(settings.libraryDir, kindLocks.size > 0 ? { kindLocks } : undefined)
})
ipcMain.handle(IPC.sevenZipPath, () => settings.sevenZipPath ?? findSevenZip())

// ── SketchUp 插件收件箱（docs/probe/su-export-to-idbox.md · 方案 A）─────────
//
// 两条通道的分工（**不要合并**）：
//   `inbox:ack`         → 只搬目录（处理完了 / 失败了，任务从 incoming 归档走）
//   `inbox:applyUpdate` → 只覆盖库内那一个 `.skp`（更新通道的真实落盘）
// 搬运与覆盖分开是刻意的：覆盖失败时任务目录必须留在 incoming 供排查，而 ack 才是
// "可以搬走了"的唯一信号 —— 两者由渲染层按处理结果分别调用。

/**
 * 任务处理完 → 把 `incoming\<jobId>\` 整目录搬到 `done\` / `failed\`。
 *
 * 幂等（重复 ack 返回 `archivedTo: null`）、**绝不删除**（归档目录留给用户排查）。
 * 失败原因写进 `failed\<jobId>\error.txt`，一律记 info 便于对账。
 */
ipcMain.handle(IPC.inboxAck, async (_e, payload: InboxAckPayload) => {
  const result = await ackInboxJob(payload)
  logInfo('inbox:ack', {
    jobId: typeof payload?.jobId === 'string' ? payload.jobId : null,
    ok: payload?.ok === true,
    archivedTo: result.archivedTo,
    archiveOk: result.ok
  })
  return result
})

/**
 * 「更新 ID BOX 中的这个模型」：把任务里的 `.skp` **就地覆盖**库内同名 `.skp`。
 *
 * 安全边界全在 `main/inboxUpdate.ts`：① jobId 必须合法且源文件必须直接躺在
 * `incoming\<jobId>\` 里（渲染层传的路径不可信）；② `targetRelFolder` 逐段校验后用
 * **主进程的** `settings.libraryDir` 重算目标路径；③ 落点再过一遍 `isWithinRoot`；
 * ④ 只覆盖一个文件（`.tmp` → rename），失败删 tmp、旧文件原样保留。
 *
 * ⛔ 绝不复用 `import:paths` 的覆盖档 —— 那会把旧目录整个送进回收站并丢掉
 * `renderParams` / `renderShape` / 自定义封面（勘察 §Q4-3 / §风险 R5）。
 */
ipcMain.handle(IPC.inboxApplyUpdate, async (_e, payload: InboxApplyUpdatePayload) => {
  const result = await applyInboxSkpUpdate(payload, {
    libraryDir: settings.libraryDir,
    incomingDir: inboxIncomingDir()
  })
  if (result.ok) {
    logInfo('inbox:applyUpdate', {
      targetAbs: result.targetAbs,
      targetName: result.targetName,
      bytes: result.bytes,
      selection: result.selection
    })
  } else {
    logWarn('inbox:applyUpdate:rejected', {
      jobId: typeof payload?.jobId === 'string' ? payload.jobId : null,
      targetRelFolder: typeof payload?.targetRelFolder === 'string' ? payload.targetRelFolder : null,
      reason: result.reason
    })
  }
  return result
})

// ── SketchUp 插件「使用记录」ack（插入一次 = 用过一次）─────────────────────────

/**
 * 渲染层报告一条使用记录已处理。
 *
 * 安全边界（**只有这一条**，不要放松）：
 * - 渲染层只能传**文件名**，路径由主进程用 `inboxUsageDir()` 自己拼；
 * - 文件名必须过 `isInboxUsageFileName()`（单段、`YYYYMMDD-HHmmss-<4位随机>.json`，
 *   天然不含 `\` / `/` / `..`）⇒ 渲染层被注入后也**无法**借这个通道删任意文件；
 * - `ok !== true`（渲染层没落库）时**保留文件**，下次启动重放 —— 宁可重试，
 *   也不能把一条"用户真的用过"的记录吞掉。
 *
 * 永不 reject：`removeUsageFile` 自己吞掉所有 IO 错误，失败只体现在返回值里。
 */
ipcMain.handle(
  IPC.inboxUsageAck,
  async (_e, payload: InboxUsageAckPayload): Promise<InboxUsageAckResult> => {
    const raw = typeof payload === 'object' && payload !== null ? payload : ({} as InboxUsageAckPayload)
    const fileName = typeof raw.fileName === 'string' ? raw.fileName.trim() : ''
    if (!isInboxUsageFileName(fileName)) {
      logWarn('inbox:usageAck:rejected', {
        fileName: fileName.length > 0 ? fileName : null,
        hint: '文件名不是 YYYYMMDD-HHmmss-<4位随机>.json，拒删'
      })
      return { ok: false, removed: false, reason: '文件名不合法' }
    }
    if (raw.ok !== true) {
      logInfo('inbox:usageAck:kept', { fileName, hint: '渲染层未落库，文件保留待下次启动重试' })
      return { ok: true, removed: false, reason: '未落库，文件保留' }
    }
    const removed = await removeUsageFile(inboxUsageDir(), fileName, inboxUsageDeps)
    if (!removed) {
      return { ok: false, removed: false, reason: '删除 usage 文件失败（可能被占用）' }
    }
    return { ok: true, removed: true }
  }
)

// ── T04 新增：拖出 / 缩略图 / 磁盘 / 索引备份 ─────────────────────

/**
 * 拖出到 DCC（P0-14）。**必须是 `ipcMain.on` 不是 handle**：
 * `startDrag` 需要同步发起拖拽手势，invoke 的 Promise 往返会丢失手势上下文。
 *
 * ⚠️ 2026-10 闪退取证埋点（改动前请先读这段）：
 * 用户反馈「拖出的瞬间整个应用闪退」。进程级崩溃没有日志就无法定位，所以这里在
 * `startDrag` **前后各记一条 info**：
 *   - `drag:start`         → 进入 native drag 之前的现场（路径 / 图标档位 / 图标是否存在）
 *   - `drag:start:returned` → native 调用**返回之后**（同步调用，只是下一行代码）
 * 只有 before 没有 returned = 进程死在 `event.sender.startDrag()` 内部（native/Chromium 层），
 * 不是 JS 异常（JS 异常会被 uncaughtException 记下来且进程继续活着）。
 *
 * ⚠️ 0.8.3（P0 崩溃修复）：`startDrag` 收到字符串 icon 路径时，native 内部读成空图会
 * **直接 throw**（"Failed to load image from path"，杀软对 Temp 新落盘 PNG 的瞬时
 * 独占扫描锁所致，间歇性发作）。所以 icon 路径交给 startDrag 前必须先过
 * `guardDragIconPath` 自验降级（card → thumb → 内嵌），startDrag 本身也要 try/catch
 * 兜底 —— 本处理器任何分支都不允许把异常抛成 uncaughtException。
 */
ipcMain.on(IPC.dragStart, (event, filePath: string, thumbName?: string | null, cardPng?: Uint8Array | null) => {
  if (!filePath) {
    logWarn('drag:start:empty-path')
    return
  }
  const startedAt = Date.now()
  const lib = path.resolve(settings.libraryDir)
  const abs = path.resolve(filePath)
  // 只允许拖出库目录内的文件（防渲染层被注入时拖出任意路径）
  if (!isWithinRoot(lib, abs, path.sep)) {
    console.warn('[idbox] drag:start 拒绝越界路径', filePath)
    logWarn('drag:start:rejected-outside-library', { filePath, libraryDir: lib })
    return
  }

  // 埋点 ①：native drag 之前的现场。这里必须把可能影响 startDrag 的东西都记下来。
  // v0.5.4：优先用渲染层 hover 预热好的卡片位图；没有/解码失败才回退缩略图 → resources → 内嵌。
  const card = resolveDragCard(cardPng)
  let icon = card ?? resolveDragIcon(thumbName)
  logInfo('drag:start', {
    abs,
    fileName: path.basename(abs),
    ext: path.extname(abs).toLowerCase(),
    sizeBytes: sizeBytesOrNull(abs),
    thumbName: thumbName ?? null,
    cardBytes: cardPng instanceof Uint8Array ? cardPng.byteLength : 0,
    iconKind: icon.kind,
    iconExists: icon.exists,
    iconPath: icon.path,
    senderId: event.sender?.id ?? null
  })
  // ⚠️ 必须**同步冲刷**：普通写入走 setTimeout(0) 队列，而 `startDrag` 是同步进入
  // native 拖拽循环的——若进程崩在 native 内部，事件循环再也不会转，排队的这一行
  // 就永远写不进磁盘，取证直接失效。这里多花不到 1ms，换"崩溃前现场一定在"。
  flushLogsSync()

  // ── 0.8.3 P0 兜底：图标路径先自验，绝不让 startDrag 替我们 throw ─────────
  //
  // 外部用户崩溃实锤（v0.8.2，2026-10-28 07:27:40 UTC）：
  //   Error: Failed to load image from path 'C:\...\Temp\idbox-drag-card.png'
  //     at IpcMainImpl.<anonymous>
  //
  // `startDrag` 收到**字符串路径**时会在 native 内部自己 `createFromPath`，
  // 读成空图直接 throw → 从本处理器冒出去就成了 uncaughtException。而刚写进
  // 系统 Temp 的 PNG 可能被杀软（Defender 等）以独占锁瞬时扫描，间歇性读成空图
  // （同一用户 6 秒后重拖即成功 = 典型的瞬时锁竞态，不是确定性 bug）。
  //
  // 所以在同步段**自己先读一遍**（决策逻辑抽在 `dragIconGuard.ts`，可单测）：
  // 读得出来才把路径交给 startDrag；读不出来按档位降级（card → thumb → 内嵌），
  // 文件本体照拖 —— 任何时序下都不许崩。
  const dragIconDeps = {
    loadFromPath: (p: string) => nativeImage.createFromPath(p),
    isEmpty: (img: NativeImage) => img.isEmpty(),
    makeEmbedded: (): NativeImage =>
      nativeImage.createFromBuffer(Buffer.from(EMBEDDED_DRAG_ICON_BASE64, 'base64'))
  }
  let guard = guardDragIconPath(icon.icon, dragIconDeps)
  if (guard.degraded) {
    logWarn('drag:icon-missing', { kind: icon.kind, path: icon.path, reason: guard.reason })
    if (icon.kind === 'card') {
      // 卡片档挂了先降一档试缩略图（对用户更有用）；缩略图档自身再挂才走内嵌图。
      // 降级后的路径同样要过一遍守卫 —— 杀软的瞬时锁也可能正好锁着 thumbs 文件。
      icon = resolveDragIcon(thumbName)
      guard = guardDragIconPath(icon.icon, dragIconDeps)
      if (guard.degraded) {
        logWarn('drag:icon-missing', { kind: icon.kind, path: icon.path, reason: guard.reason })
      }
    }
    if (guard.degraded) {
      // 最后一级：内嵌 NativeImage（内存图，startDrag 不存在路径加载失败这条失败模式）
      icon = { ...icon, icon: guard.icon, kind: 'embedded', path: null, exists: false }
    }
  }

  // 最后防线：即便如此 native 层仍拒绝发起，也只记日志返回，绝不把异常抛成 uncaughtException
  try {
    // 同步发起拖拽：若进程崩在 native 内部，下面这行之后的日志永远不会出现
    event.sender.startDrag({ file: abs, icon: icon.icon })
  } catch (err) {
    logWarn('drag:start:throw', {
      abs,
      iconKind: icon.kind,
      error: err instanceof Error ? err.message : String(err)
    })
    flushLogsSync()
    return
  }

  // 埋点 ②：native 调用已返回（同步调用，能走到这里说明 JS 侧没有抛错）
  logInfo('drag:start:returned', {
    abs,
    iconKind: icon.kind,
    elapsedMs: Date.now() - startedAt
  })
  // 同理同步冲刷：保证 returned 也落盘，"只有 before 没有 returned" 才是可靠结论
  flushLogsSync()
})

/**
 * `drag:startPin`（2026-12 docs/69 §3.2，取舍 D1）：**钉选条目**拖出到外部软件。
 *
 * ## 为什么必须新开一条通道，不能复用 `drag:start`
 *
 * 上面那条 `drag:start` 的第一步守卫是 `isWithinRoot(settings.libraryDir, abs)` ——
 * 它只认**素材库根**内的路径，而钉选目录是用户自己的文件夹，不在库内，会被直接拒掉。
 * 所以钉选拖出必须另开一条，且**守卫口径与钉选写通道完全同源**（docs/61 铁律）：
 * 渲染层只传 `{pinId, dirRel, name}`，主进程按 id 白名单自己解析绝对路径 ——
 * **绝不接受渲染层传来的绝对路径**（否则被注入的渲染层可以让主进程拖出任意文件）。
 *
 * ## 为什么是 `ipcMain.on` 不是 `handle`
 *
 * `webContents.startDrag` 要在 dragstart 的**同步段**发起（同 `drag:start` 的理由）：
 * 异步发起时拖拽手势早已结束，`startDrag` 无效。所以这条通道没有返回值，
 * 失败只记日志。
 *
 * ## 防崩溃时序（docs/69 §8.1 + `dragOut.ts` 文件头的 2026-10 事故）
 *
 * 渲染层调用方的 `ev.preventDefault()` 必须是 dragstart **第一步**（掐死 HTML5 会话，
 * 场上只剩主进程这一次 OLE 拖拽）；若保留 HTML5 会话再调 `startDrag`，两者会重入
 * `DoDragDrop` → Windows 原生崩溃。崩溃症状很隐蔽：**日志只有 `drag:startPin`
 * 没有 `drag:startPin:returned`** —— 所以这两条埋点 + `flushLogsSync` 是取证关键，
 * 一条都不能省。
 *
 * 图标：v1.4 **不为钉选条目预热拖拽卡片位图**（`cardPng` 恒 `null`），主进程走
 * `resolveDragIcon(null)` 内嵌兜底 → `guardDragIconPath` 三级自验降级，
 * **绝不因没预热就拖不动**（与 `dragCard.ts` 的失败语义同款）。
 */
ipcMain.on(IPC.dragStartPin, (event, input: DragStartPinInput | null, cardPng?: Uint8Array | null) => {
  try {
    const pinId = typeof input?.pinId === 'string' ? input.pinId : ''
    const dirRel = typeof input?.dirRel === 'string' ? input.dirRel : ''
    const name = typeof input?.name === 'string' ? input.name : ''
    if (!name) {
      logWarn('drag:startPin:empty-name')
      return
    }
    // G-P1：pin 白名单（渲染层只给 id，绝对路径由主进程解析）
    const root = resolvePinnedRootById(pinId)
    if (!root.ok) {
      logWarn('drag:startPin:rejected-unknown-pin', { pinId })
      return
    }
    // G-P2：目录 + 单段名逐段校验（`..` 穿越 / 绝对路径注入 / 盘符切换全拒）
    const guard = resolveEntryPath(root.absPath, dirRel, name)
    if (!guard.ok) {
      logWarn('ipc:guard', { channel: 'dragStartPin', reason: 'guard' })
      return
    }
    const abs = guard.absPath
    // G-P3：条目必须真的存在（拖拽手势发起时文件可能已被移走）
    if (!existsSync(abs)) {
      logWarn('drag:startPin:rejected-missing', { abs })
      return
    }

    const startedAt = Date.now()
    // 埋点 ①：native drag 之前的现场（图标三级降级的输入全记下来，崩溃取证靠它）
    const card = resolveDragCard(cardPng)
    let icon = card ?? resolveDragIcon(null)
    logInfo('drag:startPin', {
      abs,
      fileName: path.basename(abs),
      ext: path.extname(abs).toLowerCase(),
      sizeBytes: sizeBytesOrNull(abs),
      pinId,
      dirRel,
      cardBytes: cardPng instanceof Uint8Array ? cardPng.byteLength : 0,
      iconKind: icon.kind,
      iconExists: icon.exists,
      iconPath: icon.path,
      senderId: event.sender?.id ?? null
    })
    // ⚠️ 必须**同步冲刷**（同 `drag:start` 的理由）：`startDrag` 同步进入 native 拖拽
    // 循环，若进程崩在 native 内部，事件循环再也不转，排队中的日志永远写不进磁盘。
    flushLogsSync()

    // 图标自验降级（照抄 `drag:start` 的 0.8.3 三级兜底：card → thumb → 内嵌）。
    // 杀软瞬时锁读空 PNG 会让 `startDrag` 在 native 内部 throw，所以先自己读一遍。
    //
    // ⚠️ 局部名故意叫 `pinDragIconDeps` 而**不是** `dragIconDeps`：
    // `tests/dragStartCrashGuard.test.ts` 用正则 `guardDragIconPath\(icon\.icon, dragIconDeps\)`
    // 数「0.8.3 那道 P0 崩溃防线被改回 throw」——它钉死了 `drag:start` 里的**两处**调用。
    // 钉选拖出复用同一套降级逻辑但属于新通道，同名会让那个计数从 2 变 3 而误报红。
    // 改这里之前请先读那条测试（它不在本次变更文件集里，是既有防线）。
    const pinDragIconDeps = {
      loadFromPath: (p: string) => nativeImage.createFromPath(p),
      isEmpty: (img: NativeImage) => img.isEmpty(),
      makeEmbedded: (): NativeImage =>
        nativeImage.createFromBuffer(Buffer.from(EMBEDDED_DRAG_ICON_BASE64, 'base64'))
    }
    let guard2 = guardDragIconPath(icon.icon, pinDragIconDeps)
    if (guard2.degraded) {
      logWarn('drag:icon-missing', { kind: icon.kind, path: icon.path, reason: guard2.reason })
      // 钉选条目没有预热卡片，也没有缩略图文件名可用 → 直接降内嵌图
      icon = { ...icon, icon: guard2.icon, kind: 'embedded', path: null, exists: false }
    }

    // 最后防线：即便如此 native 层仍拒绝发起，也只记日志返回，绝不抛成 uncaughtException
    try {
      event.sender.startDrag({ file: abs, icon: icon.icon })
    } catch (err) {
      logWarn('drag:startPin:throw', {
        abs,
        iconKind: icon.kind,
        error: err instanceof Error ? err.message : String(err)
      })
      flushLogsSync()
      return
    }

    // 埋点 ②：native 调用已返回。**只有 ① 没有 ② = 崩在 native 内部**（重入 DoDragDrop
    // 或图标加载失败），这是 docs/69 §3.3 那条裁定的取证依据，不能省。
    logInfo('drag:startPin:returned', {
      abs,
      iconKind: icon.kind,
      elapsedMs: Date.now() - startedAt
    })
    flushLogsSync()
  } catch (err) {
    // 兜底：本 handler **永不抛**（抛出去就是 uncaughtException）
    logWarn('drag:startPin:unexpected', {
      error: err instanceof Error ? err.message : String(err)
    })
    flushLogsSync()
  }
})

ipcMain.handle(IPC.thumbEnsure, (_e, id: string, coverAbs: string | null) =>
  ensureThumb(id, coverAbs, { maxPx: settings.thumbMaxPx })
)

/**
 * ≤1024 预览图（docs/26 方案 C + H：拖拽卡片不再解码原图）。
 *
 * 越界校验与 `drag:start` 同一口径：**只接受库目录内**的源文件。
 * `ensureThumb` 的 coverAbs 是主进程自己算出来的，而这里路径来自渲染层，
 * 所以必须自己再挡一道（否则被注入的渲染层可以让主进程去解码任意路径的图片）。
 * 校验不过返回 null（渲染层回退缩略图，不弹错、不阻断拖拽）。
 */
ipcMain.handle(IPC.thumbPreview, (_e, id: string, absPath: string | null) => {
  if (!id || !absPath) return null
  try {
    const lib = path.resolve(settings.libraryDir)
    const abs = path.resolve(absPath)
    if (!isWithinRoot(lib, abs, path.sep)) {
      logWarn('thumb:preview:rejected-outside-library', { absPath })
      return null
    }
    return ensurePreview(id, abs)
  } catch (err) {
    logWarn('thumb:preview:failed', { id, absPath, error: String(err) })
    return null
  }
})

ipcMain.handle(IPC.thumbDelete, (_e, id: string) => deleteThumb(id))

/**
 * 单删一个缓存文件（材质球调参持久化，docs/12 §4.2「先建新再删旧」）。
 * `deleteThumb(id)` 是按 id 通配全删——若直接用它，会把该资产的封面缩略图一起删掉，
 * 且旧球图在新图落盘前被删会破坏「先建新」的顺序保证。故新开此通道，
 * 三道校验（文件名可解析 / id 匹配 / 落点在 thumbs 根内）在 `main/thumb.ts` 内完成。
 */
ipcMain.handle(IPC.thumbDeleteOne, (_e, id: string, name: string) =>
  deleteOneThumb(id, name)
)

ipcMain.handle(IPC.thumbPrune, (_e, liveIds: string[]) => pruneThumbs(liveIds ?? []))

ipcMain.handle(IPC.thumbClear, () => clearThumbs())

ipcMain.handle(IPC.thumbStats, () => thumbStats())

/**
 * **只读**列出缩略图缓存文件（2026-10 数据救援）。
 *
 * 用途：rescan 曾把 `thumbPath` 抹空而图片还在盘上——渲染层需要"盘上有什么"
 * 才能按 `<id>-<8hex>` 精确挂回（通用修复，取代硬编码对照表）。
 *
 * 安全边界：只读 `thumbsDir`，只回 `name/size/mtimeMs`，**不提供删除能力**；
 * 越界/解析失败/stat 失败的条目在 `listThumbFiles` 内静默跳过。
 */
ipcMain.handle(IPC.thumbList, () => listThumbFiles())

/**
 * HDR 预览准备（0.6.5）：流式解码 + 盒式降采样 + 落缓存。
 *
 * 为什么必须在主进程：用户样本 16384×8192 / 367MB。three 的 `HDRLoader` 在渲染进程
 * 会把它解成 Float32 ≈1.6GB，且 16384 正好是很多显卡的 `MAX_TEXTURE_SIZE` 上限 ——
 * 一律崩。这里只交出 ≤4096 宽的产物，渲染进程拿 `hdr://<key>.hdr` 读。
 *
 * 契约：
 * - **不抛错**：任何失败都返回 `{ ok:false, reason }`（reason 可直接给用户看）；
 * - 进度经 `hdr:progress` 单向推送，payload **必须带 path**（多资产并发时防串台），
 *   节流在解码器内部做（<0.1% 的变化不推）；
 * - `targetWidth` 只认 512/2048/4096，其他值夹到最近的（防渲染层传 16384 打爆主进程）。
 */
ipcMain.handle(
  IPC.hdrPrepare,
  async (_e, payload: { path?: unknown; targetWidth?: unknown } | undefined) => {
    const src = typeof payload?.path === 'string' ? payload.path : ''
    if (!src) return { ok: false, reason: '缺少 HDR 文件路径' }
    // ⚠️ 必须取 `extname` 再判：`isHdrExt` 接受的是**扩展名**（可带点），
    // 直接把整条路径传进去会永远 false（真机联调时踩过：弹窗只能显示"不是 HDR 文件"）。
    if (!isHdrExt(path.extname(src))) return { ok: false, reason: '不是 HDR / EXR 文件' }
    if (/\.exr$/i.test(src)) {
      return { ok: false, reason: '暂时只支持 RADIANCE .hdr 预览（OpenEXR 解码器尚未实现）' }
    }
    const targetWidth = normalizeTargetWidth(payload?.targetWidth)
    try {
      const st = await fs.stat(src)
      if (!st.isFile()) return { ok: false, reason: '不是一个文件' }
      const res = await prepareHdrFile({
        filePath: src,
        cacheDir: hdrCacheDir(),
        targetWidth,
        onProgress: (ratio) => {
          win?.webContents.send(IPC.hdrProgress, { path: src, ratio })
        }
      })
      logInfo('hdr:prepare', {
        path: src,
        targetWidth,
        width: res.width,
        height: res.height,
        fromCache: res.fromCache
      })
      return { ok: true, ...res }
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      logWarn('hdr:prepare-failed', { path: src, targetWidth, message })
      return { ok: false, reason: message }
    }
  }
)

/**
 * 材质球离屏渲染图落盘（2026-10，任务 6）。
 *
 * 渲染进程 `renderBallToPng`（three.js 离屏渲一帧，**透明背景 PNG**）产出 Blob →
 * base64 → 这里写进 thumbs 目录，文件名 `ballThumbName(assetId, slots, params, shape)`
 * （与既有缩略图同格式，delete/prune/stats 自动覆盖）。网格只读 `vault://thumb/<name>`，
 * **永不开 WebGL**。
 *
 * 为什么是 PNG：透明背景让卡片 `bg-canvas` 透出来，深浅两个主题共用同一个缓存文件
 * 都正确（JPEG 无 alpha 通道，只能把纸色烤进像素 → 深色主题下是亮白方块）。
 *
 * 安全：① assetId 合法（单段、无路径分隔符）；② base64 先按字符串长度预检再 decode，
 * 且 decode 后仍校验 ≤5MB；③ 落点在 thumbs 目录内（isWithinRoot）。失败一律 null。
 */
ipcMain.handle(IPC.saveBallThumb, async (_e, payload: SaveBallThumbPayload) => {
  if (!payload?.assetId || !payload.base64) return null
  if (!validateBallImageBase64(payload.base64)) return null
  try {
    const buf = Buffer.from(payload.base64, 'base64')
    if (buf.length > MAX_BALL_IMAGE_BYTES) return null
    // params 是第 5 参、shape 是第 6 参（第 4 参 thumbsRoot 保持默认值）——
    // `saveBallThumbBytes` 内部会 `normalizeParams` 后再进 hash，与渲染进程同一口径
    // （docs/12 §3.4）。shape 只影响非球面的名字，存量球面缓存名不受影响。
    return await saveBallThumbBytes(
      payload.assetId,
      payload.slots ?? {},
      buf,
      thumbsDir(),
      payload.params,
      payload.shape
    )
  } catch (err) {
    console.error('[idbox] thumb:saveBall 写盘失败：', payload.assetId, err)
    logError('thumb:saveBall-failed', err, { assetId: payload.assetId })
    return null
  }
})

/**
 * 尺寸**回填**（2026-10「分辨率筛选在材质与 HDR 都失效」）。
 *
 * 老库的资产从没采过 `w/h`（0.6.0 起才在导入时采集），所以这里给渲染层一条
 * **只读探测**通道：它只读文件头（64KB）、不解码整图，也不做任何回填调度 ——
 * 什么时候探、怎么落库全由调用方决定。
 *
 * 安全边界（与 `drag:start` / `setCoverImage` 同口径）：`folder` 必须 resolve 后
 * 位于库目录内。核心模块 `probeSizes` **故意不做**这条校验（它只认 folder 字符串），
 * 所以 IPC 这层是唯一的防线，越界一律返回空数组（IPC 表面只有一种形状）。
 */
ipcMain.handle(IPC.probeSizes, async (_e, folder: string, rels: string[]) => {
  if (typeof folder !== 'string' || folder.length === 0) return []
  if (!Array.isArray(rels)) return []

  const lib = path.resolve(settings.libraryDir)
  const target = path.resolve(folder)
  if (!isWithinRoot(lib, target, path.sep)) {
    console.warn('[idbox] [probeSizes] 拒绝越界资产目录：', folder)
    logWarn('probe-sizes:rejected-outside-library', { folder })
    return []
  }

  try {
    return await probeSizes(target, rels.filter((r): r is string => typeof r === 'string'))
  } catch (err) {
    // probeSizes 内部已逐条静默容错，走到这里只可能是意料之外（如 settings 未就绪）
    console.error('[idbox] [probeSizes] 探测失败：', target, err)
    logWarn('probe-sizes:failed', { folder: target })
    return []
  }
})

ipcMain.handle(IPC.diskFree, (_e, dir: string | null) => freeBytesOf(dir ?? settings.libraryDir))

/**
 * 索引快照导出（P0-6）：渲染进程把 Dexie 里的资产 JSON 传过来，
 * 主进程弹保存对话框并落盘（渲染进程无权写任意路径）。
 */
ipcMain.handle(IPC.indexBackup, async (_e, json: string) => {
  const stamp = new Date().toISOString().slice(0, 19).replace(/[:T]/g, '-')
  const r = await dialog.showSaveDialog(win!, {
    title: '导出素材库索引快照',
    defaultPath: `idbox-index-${stamp}.json`,
    filters: [{ name: 'JSON', extensions: ['json'] }]
  })
  if (r.canceled || !r.filePath) return null
  try {
    await fs.writeFile(r.filePath, json ?? '', 'utf-8')
    return r.filePath
  } catch {
    return null
  }
})

/**
 * 插件快照落盘（docs/39 §2.1 定案：渲染层生成内容 + 主进程执行落盘）。
 *
 * 与 `IPC.indexBackup` 同一分层理由：渲染层没有 Node 能力（`README.md:285`、preload 全文
 * 无 `node:fs`），它只能把记录交过来，落盘动作必须由主进程执行。
 *
 * 三条纪律：
 * 1. **deny by default**：`trigger` 必须落在 `PLUGIN_TRIGGER_SET` 内（缩略图涓流不在集里），
 *    不在白名单直接拒，不写盘；渲染层传什么都不认。
 * 2. **不阻断主流程**（§2.3）：这里不抛错给渲染层 —— 写盘失败只记 `manifest.lastError`，
 *    IPC 返回 `false` 就够，渲染层不该因为一条快照没落盘给用户报错。
 * 3. **排期器未初始化时静默跳过**：开关关 / APPDATA 拿不到 → 排期器不存在（见 `bootstrap()`），
 *    返回 false，不回落到某个猜测路径（「插件不能猜路径」）。
 *
 * fire-and-forget 语义由排期器承担：`schedule()` 返回 true 表示本次立即落盘、false 表示
 * 已排进 quiet 窗口；调用方不等待落盘完成。
 */
ipcMain.handle(IPC.pluginSnapshot, async (_e, payload: PluginSnapshotPayload) => {
  if (!payload || !isPluginTrigger(payload.trigger)) {
    logWarn('plugin:ipc:rejected-trigger', { trigger: payload?.trigger ?? null })
    return false
  }
  const writer = getPluginWriter()
  if (!writer) return false
  if (!Array.isArray(payload.records)) {
    // 取不到内容：保留上一份有效快照，绝不写空内容掩盖失败（§2.3）
    return false
  }
  // 面板「手动刷新」绕过节流立刻落盘（§6 A1：启动写一次 + 手动刷新）。
  // 用户点刷新意味着"我要现在就看"，把它排进 quiet 窗口等于把用户动作降级成一次普通变更；
  // 这里等它落完再返回 boolean（渲染层是 fire-and-forget，不依赖返回值，等它只为让状态真实）。
  if (payload.trigger === 'manualRefresh') {
    const result = await writer.flushNow(payload.trigger, payload.records)
    return result.ok
  }
  return writer.schedule(payload.trigger, payload.records)
})

/**
 * 导出 SketchUp 插件包（`.rbz`）—— `docs/39` §4.3 形态①（用户 2026-11-04 拍板）。
 *
 * 三条纪律：
 * 1. **只导出文件**：不联网、不下载、不执行任何代码、**不往 SU Plugins 目录复制**。
 *    形态②（自动复制到 Plugins）V1.0 明确不采用——它可能不被扩展管理器登记、且要求 ID BOX
 *    侧具备解压能力。这里不是它的入口，别"顺手"加上。
 * 2. **前置校验写侧索引已就绪**：`pluginIndexEnabled` 关着就直接报错。否则用户拿到的是一个
 *    "装完只能显示『未开导出』"的包，问题现场被推到 SketchUp 里，是排查成本最高的一种失败。
 * 3. **失败一律收敛成文案**：`buildRbz` 不抛异常，这里也不抛；用户取消单独用 `canceled`
 *    表达（"取消"和"失败"是两种界面语言，别混）。
 *
 * 成功时顺手 `shell.showItemInFolder`：用户下一步在资源管理器里（把文件拖进扩展管理器），
 * 省掉"文件到底存哪了"这一轮问答。
 */
ipcMain.handle(IPC.pluginExportRbz, async (): Promise<PluginRbzExportResult> => {
  if (settings.pluginIndexEnabled !== true) {
    logWarn('plugin:rbz:rejected', { reason: 'pluginIndexEnabled=false' })
    return { ok: false, error: '请先在设置里开启「SketchUp 插件」索引导出' }
  }

  const version = app.getVersion()
  const srcDir = resolvePluginSrcDir({
    isPackaged: app.isPackaged,
    appPath: app.getAppPath(),
    resourcesPath: process.resourcesPath
  })

  // 默认落点 = 下载目录（用户下一步就是把文件拖进 SU 扩展管理器，下载目录最好找）
  const saveOptions = {
    title: '导出 SketchUp 插件包（.rbz）',
    defaultPath: path.join(app.getPath('downloads'), defaultRbzFileName(version)),
    filters: [{ name: 'SketchUp 插件包', extensions: ['rbz'] }]
  }
  const picked = win
    ? await dialog.showSaveDialog(win, saveOptions)
    : await dialog.showSaveDialog(saveOptions)
  if (picked.canceled || !picked.filePath) return { ok: false, canceled: true }
  // 扩展名兜底：用户把后缀删了，SketchUp 就认不出这是扩展包（保存对话框不会强制后缀）
  const outPath = picked.filePath.toLowerCase().endsWith('.rbz')
    ? picked.filePath
    : `${picked.filePath}.rbz`

  const built = await buildRbz(srcDir, outPath)
  if (!built.ok) {
    logWarn('plugin:rbz:failed', { srcDir, outPath, error: built.error })
    return { ok: false, error: built.error }
  }

  logInfo('plugin:rbz:ok', { outPath, bytes: built.bytes, entries: built.entries })
  shell.showItemInFolder(outPath)
  return { ok: true, path: outPath, bytes: built.bytes, entries: built.entries }
})

/**
 * 查询 SketchUp 插件联通 / 安装状态（2026-11-22 绿点需求 + 2026-11-23 安装判定修复）。
 *
 * 两段**互相独立**、都要永不抛：
 * 1. `connected` / `generatedAt`：读 `%APPDATA%\idbox\plugin\manifest.json`（本体写索引的快照）。
 *    ⚠️ 它只是"本体写过索引"，**不能**当"插件已安装"用（1.0.x 的 bug 就在这）；
 * 2. `install`：真扫 SketchUp 的 Plugins 目录，拿真机版本与 `app.getVersion()` 比。
 *    这一段整体 try/catch —— 扫描失败就不带 `install` 字段，**绝不**因此把 connected 也变 false。
 *
 * **零网络**：整条链路只碰本地盘，不 fetch、不探端口。
 */
ipcMain.handle(IPC.pluginLinkStatus, async (): Promise<PluginLinkStatus> => {
  let status: PluginLinkStatus = { connected: false, generatedAt: null }
  try {
    const root = pluginRootDir()
    if (root) {
      // readFileSync 而非 promises 版：这是一次 <2KB 的小文件读，不值得切微任务
      const raw = existsSync(pluginManifestPath(root))
        ? readFileSync(pluginManifestPath(root), 'utf-8')
        : null
      status = parsePluginLinkStatus(raw)
    }
  } catch {
    // 读不到 / 权限 / 任何意外：一律"没连上"，绝不把状态查询变成报错源
    status = { connected: false, generatedAt: null }
  }

  try {
    const hits = await scanInstalledPlugins({
      appData: app.getPath('appData'),
      programData: process.env.ProgramData
    })
    status.install = summarizeInstallStatus(app.getVersion(), hits)
  } catch (err) {
    // 扫描失败：保持 connected 原样、不附带 install（渲染层回退成「安装插件」按钮）
    logWarn('plugin:scan:failed', { error: err instanceof Error ? err.message : String(err) })
  }
  return status
})

// ── T06 新增：分类指派 / 遗留布局迁移 ─────────────────────────────

/**
 * 校验大类目录名是否合法（防渲染层传任意路径当父目录）。
 *
 * ⚠️ 必须用 `isKindFolderName`（= `Object.values(KIND_FOLDER)` + 历史别名），
 * **不能**再用 `KIND_LABEL` 的值集合做白名单：材质大类合并后目录名是「材质」，而
 * `KIND_LABEL.texture` 仍是「贴图」（显示名）——用显示名做白名单会把「材质」
 * 判成非法，导致**指派分类整条链路静默失效**（返回 null，UI 只表现为"没反应"）。
 * 见 docs/14 §2.1 #13 / §9 RM1。
 */
function kindFolderNameOf(name: string): string | null {
  return isKindFolderName(name) ? name : null
}

/**
 * 指派分类（06 §12.1 `asset:assignCategory`，03 §5.1 顺序：先磁盘后索引）。
 *
 * 只负责**移动目录**；缩略图重生（RA3：先生成新、再通配删旧）与 Dexie 更新由渲染层做。
 * 返回 null = 入参不合法或源目录不存在（渲染层跳过该资产并汇总提示）。
 */
ipcMain.handle(IPC.assignCategory, async (_e, payload: AssignCategoryPayload) => {
  if (!payload?.folder || !payload.kindFolderName) return null
  // 大类目录名必须是合法大类目录（`KIND_FOLDER` 的值 + 历史别名），防渲染层传任意路径
  const kindName = kindFolderNameOf(payload.kindFolderName)
  if (!kindName) return null


  const pair = normalizeCategoryPair(payload.category1, payload.category2)
  const parent = path.join(settings.libraryDir, kindName, pair.category1, pair.category2)

  let moved
  try {
    moved = await moveAssetCategory(payload.folder, parent)
  } catch {
    return null
  }

  return {
    folder: moved.folder,
    name: moved.name,
    relFolder: composeRelFolder(kindName, pair.category1, pair.category2, moved.name),
    category1: pair.category1,
    category2: pair.category2,
    // T08 self-target 守卫：资产已在目标分类下时 moved=false（no-op，渲染层可据此计入 skipped）
    moved: moved.moved,
    renamed: moved.renamed,
    changed: pair.changed
  } satisfies AssignCategoryResult
})

ipcMain.handle(IPC.migrateLayout, async (_e, assets: Asset[]) => {
  const plan = planLayoutMigration(assets ?? [], settings.libraryDir)
  return applyLayoutMigration(plan.moves)
})

// ── 2026-10-30 存量大类迁移（P0：升级前被判成 model 的 CAD 图纸 → CAD/）──────
//
// 根因与判据见 `main/kindMigrate.ts` 文件头。这里只做两件事：拿到**可信的**资产清单
// （main 侧 rescan 出来的，或渲染层传但逐条校验过在库内）+ 注入 userData 快照目录。

/**
 * 迁移执行时的资产清单来源。
 *
 * 两条路都要过同一道校验：`folder` resolve 后必须在库根内、`id`/`name` 非空。
 * ⚠️ 为什么**不能**只信渲染层：`planKindMigration` 只读 `folder` / `relFolder` /
 * `kind` / `files`，其中 `folder` 会被 `fs.rename` 直接使用 —— 一条伪造
 * `folder: 'C:\\Windows\\System32'` 的记录就等于任意目录移动。所以逐条 `isWithinRoot`。
 */
function trustedAssetsOf(raw: unknown): Asset[] {
  if (!Array.isArray(raw)) return []
  const lib = path.resolve(settings.libraryDir)
  const out: Asset[] = []
  for (const r of raw) {
    if (!r || typeof r !== 'object') continue
    const a = r as Partial<Asset>
    if (typeof a.id !== 'string' || !a.id) continue
    if (typeof a.name !== 'string' || !a.name) continue
    if (typeof a.folder !== 'string' || !a.folder) continue
    if (!isWithinRoot(lib, path.resolve(a.folder), path.sep)) continue
    if (typeof a.kind !== 'string') continue
    out.push({
      ...(a as Asset),
      // `files` 只保留判据要用的两个字段形状（`ext` / `kind`）——多余字段不参与决策，
      // 但保留原样更省事且不会误判；这里只保证它是数组。
      files: Array.isArray(a.files) ? a.files : []
    })
  }
  return out
}

/**
 * 只读探测：待迁移的大类项。零写入（不写快照、不建目录）。
 *
 * 返回**精简结构** `KindMigrateDetectResult`（`count` / `scanned` / `names`），
 * 不回 `items` —— 绝对路径没必要发到渲染进程（详见 `shared/types.ts` 该类型注释）。
 */
ipcMain.handle(IPC.detectKindMigration, async (_e, raw?: unknown) => {
  return detectKindMigration(trustedAssetsOf(raw), settings.libraryDir)
})

/**
 * 执行迁移。**渲染层只传资产清单触发**：main 自己按当前的 `settings.libraryDir`
 * 重算 plan，**不接受 plan 或任何目标路径**。
 *
 * 执行上下文（库根 / 快照目录 / logger）在这里构造、只留在 main 进程内
 * —— `KindMovePlan` 本身是纯数据，`onWarn` 这类函数永不过 IPC。
 *
 * 快照落在 `<userData>/kind-migrate-<ISO>.json`（写失败不阻断，只 `logWarn`；
 * 只保留最近 5 份）。
 */
ipcMain.handle(IPC.applyKindMigration, async (_e, raw?: unknown) => {
  const assets = trustedAssetsOf(raw)
  const plan = planKindMigration(assets, settings.libraryDir)
  if (plan.items.length === 0) return []
  logInfo('kind-migrate:start', { count: plan.items.length, scanned: plan.scanned })
  const results = await applyKindMigration(plan, {
    libraryDir: settings.libraryDir,
    snapshotDir: app.getPath('userData'),
    onWarn: (m, ctx) => logWarn(m, ctx)
  })
  const failed = results.filter((r) => r.error !== undefined).length
  logInfo('kind-migrate:done', {
    moved: results.length - failed,
    failed,
    scanned: plan.scanned
  })
  return results
})

// ── 2026-12-02 拖放路由 · 「重新归类为…」（docs/64 §5.3 / docs/65 §1.4）────────
//
// 两条通道的分工（与 `library:detectKindMigration` / `applyKindMigration` 同构）：
//   plan  → **只读预演**（stat / readdir），给确认层出"N 迁移 / M 跳过 / K 改名"
//   apply → 先写快照、再逐条搬盘，回传**最终落盘值**（Dexie 由渲染层写）
//
// 入参都带 `assets` 而不是 id：主进程没有 Dexie，光有 id 无从判断"这条资产有哪些文件"。
// 形状由 `sanitizeReclassifyAssets` 校验（**不按库根过滤** —— 否则"库外"这一档跳过原因
// 会凭空消失，用户看到的总数对不上）；真正的库内校验在 `planReclassify`（标记 skip）
// 与 `applyReclassify`（第二道 `isWithinRoot`，因为计划是 IPC 回来的纯数据）里各做一次。

/**
 * 只读预演。**零写入**（不建目录、不写快照、不搬盘），可以安全地被 UI 反复调用。
 * 非法入参返回空计划（IPC 口径：永不 reject），并记一条 `ipc:guard` warn。
 */
ipcMain.handle(IPC.planReclassify, async (_e, input: ReclassifyPlanInput): Promise<ReclassifyPlan> => {
  const assets = sanitizeReclassifyAssets(input?.assets)
  if (!isValidTargetKind(input?.toKind)) {
    logWarn('ipc:guard', { channel: 'planReclassify', reason: 'bad-target-kind' })
    return { items: [], scanned: assets.length, toKind: 'other', migratable: 0, skipped: 0, willRename: 0, categoryReset: 0 }
  }
  return planReclassify(assets, input.toKind, settings.libraryDir)
})

/**
 * 执行。**不接受渲染层回传的计划**：按同一套判据重新 plan 一次再执行
 * （期间磁盘可能已被改动；且计划里的绝对路径过 IPC 回来不该被当作可信输入）。
 */
ipcMain.handle(IPC.applyReclassify, async (_e, input: ReclassifyApplyInput): Promise<ReclassifyOutcomeItem[]> => {
  const assets = sanitizeReclassifyAssets(input?.assets)
  if (!isValidTargetKind(input?.toKind)) {
    logWarn('ipc:guard', { channel: 'applyReclassify', reason: 'bad-target-kind' })
    return []
  }
  const plan = await planReclassify(assets, input.toKind, settings.libraryDir)
  if (plan.migratable === 0) return plan.items.map((item) => ({
    assetId: item.assetId,
    toKind: item.toKind,
    folder: item.folder,
    name: item.name,
    relFolder: item.fromRelFolder,
    category1: item.category1,
    category2: item.category2,
    moved: false,
    renamed: false,
    skipped: true
  }))
  logInfo('kind-reclassify:start', {
    toKind: plan.toKind,
    migratable: plan.migratable,
    skipped: plan.skipped,
    willRename: plan.willRename
  })
  const outcomes = await applyReclassify(plan, {
    libraryDir: settings.libraryDir,
    snapshotDir: app.getPath('userData'),
    onWarn: (m, ctx) => logWarn(m, ctx)
  })
  const failed = outcomes.filter((o) => o.error !== undefined).length
  const renamed = outcomes.filter((o) => o.renamed).length
  logInfo('kind-reclassify:done', {
    moved: outcomes.filter((o) => o.moved).length,
    renamed,
    failed,
    skipped: outcomes.filter((o) => o.skipped).length
  })
  return outcomes
})

// ── 2026-10-19 材质大类合并（docs/14 §2.3，T-03） ──────────────────────
//
// 主进程只负责**磁盘**：plan/apply/manifest/rollback。Dexie 在渲染层，
// 所以返回值必须携带最终落盘值（`to` / `relFolderTo` / `assetId`），由渲染层在
// 单个事务里 put 局部字段。main 绝不 delete+put（拿不到 DB，也不该拿）。

/** 只读探测：库里是否还有 `贴图/` / `材质预设/` 待合并（零写入，不建 `.idbox`） */
ipcMain.handle(IPC.detectMaterialMerge, async () => {
  return detectMaterialMerge(settings.libraryDir)
})

/**
 * 执行迁移。入参两道校验（防渲染层被注入后传任意路径）：
 * ① 库根只取 `settings.libraryDir`，**不接受渲染层传入**；
 * ② `assets` 白名单里的 `folder` 必须 resolve 后仍在库内（否则丢弃该项，只是少一条回滚凭据，
 *    不影响磁盘路径决策——路径全部由 plan 从库根重新推导）。
 */
ipcMain.handle(IPC.mergeMaterial, async (_e, raw?: MergeMaterialPayload) => {
  const lib = path.resolve(settings.libraryDir)
  const refs: MergeMaterialAssetRef[] = []
  if (Array.isArray(raw?.assets)) {
    for (const r of raw.assets) {
      if (!r || typeof r !== 'object') continue
      const item = r as Partial<MergeMaterialAssetRef>
      if (typeof item.id !== 'string' || !item.id) continue
      if (typeof item.folder !== 'string' || !item.folder) continue
      if (!isWithinRoot(lib, path.resolve(item.folder), path.sep)) continue
      refs.push({
        id: item.id,
        folder: item.folder,
        relFolder: typeof item.relFolder === 'string' ? item.relFolder : ''
      })
    }
  }
  return mergeMaterial(lib, { force: raw?.force === true, assets: refs })
})

/**
 * 回滚（P2 UI，函数已可用）。manifestPath 必须落在本库的
 * `<库根>/.idbox/merge-material/` 内且是 `.json` —— 防任意文件读写。
 */
ipcMain.handle(IPC.rollbackMaterialMerge, async (_e, manifestPath: unknown) => {
  const dir = manifestDirOf(settings.libraryDir)
  if (typeof manifestPath !== 'string' || !manifestPath) {
    return { restored: [], restoredCount: 0, failures: [{ from: '', reason: 'manifest 路径为空' }], manifestPath: '' }
  }
  const abs = path.resolve(manifestPath)
  if (!isWithinRoot(path.resolve(dir), abs, path.sep) || !abs.toLowerCase().endsWith('.json')) {
    return {
      restored: [],
      restoredCount: 0,
      failures: [{ from: '', reason: 'manifest 路径不在本库迁移记录目录内' }],
      manifestPath
    }
  }
  return rollbackMaterialMerge(abs, settings.libraryDir)
})

// ── 2026-10 UI 规范 v0.2：无边框窗口控制（§3.1/§4-2）+ 应用版本 ──────────
//
// 窗口控制走 `ipcMain.on`（send，fire-and-forget）：无返回值需求，
// invoke 的 Promise 往返纯属浪费；最大化切换后经 `win:maximizedChanged` 广播，
// 渲染层 WindowControls 据此切 □ / ❐ 图标。

ipcMain.on(IPC.winMinimize, () => {
  win?.minimize()
})

ipcMain.on(IPC.winMaximizeToggle, () => {
  if (!win) return
  if (win.isMaximized()) win.unmaximize()
  else win.maximize()
})

ipcMain.on(IPC.winClose, () => {
  win?.close()
})

/**
 * 取消当前进行中的导入批次（渲染层 `winClose` 那一组里的 fire-and-forget send）。
 *
 * 只做一件事：把代次计数器 +1。所有**当时在跑**的批次（UI 批次 + watcher 并发批次）
 * 的 `shouldStop` 会立刻看到"我的代次过时了"，于是不再领取新条目。
 *
 * ⚠️ 这里**绝不能**去 abort 正在复制的那几条：
 * 一次 `importOne` 内部是「staging 解压 → mkdir 分类目录 → 逐个 copyFile」，
 * 中途打断会留下半成品目录（占位目录 + 拷了一半的文件），比让用户多点一次导入
 * 糟糕得多。所以这个处理器是同步的、零 I/O 的，真正的停止点在下一次
 * `mapWithConcurrency` 领活之前。
 *
 * 不做任何「有没有批次在跑」的判断：没有批次时 +1 也无害（下次批次出生即快照新代次，
 * 天然不受影响）。这样省掉一个易漂移的布尔状态。
 */
ipcMain.on(IPC.cancelImport, () => {
  importCancelGen += 1
  logInfo('import:cancel', { gen: importCancelGen })
})

/** 设置·关于 tab 的版本胶囊 / tab 栏左下角小字（§3.6） */
ipcMain.handle(IPC.getAppVersion, () => app.getVersion())

// ── 2026-12 授权系统（v1.4，机器码激活）──────────────────────────────────
//
// 三条通道全部 invoke、永不 reject；失败原因写在返回值的 message 字段。
// 实现见 src/main/licenseService.ts（纯逻辑在 license.ts + licenseFingerprint.ts）。

/**
 * 授权状态（运行时快照 = 启动校验 / 心跳判定的结果）。
 *
 * ⚠️ 必须返回 `licenseState`，**不能**每次现调 `localState()`：
 * `localState()` 只读本地凭证、不算心跳 → 后端吊销 / 被踢（心跳拒绝）的结论到不了门禁，
 * 被吊销的机器仍能按 7 天宽限进主界面（2026-12-23 演示时实测发现）。
 * 启动校验还没跑完时先等它（避免已激活用户在窗口刚加载的几十毫秒里看到激活页）。
 */
ipcMain.handle(IPC.licenseState, async () => {
  if (licenseVerifyInFlight) await licenseVerifyInFlight.catch(() => undefined)
  return licenseState
})

/** 激活（联网）：输码 → 采指纹 → 后端绑定 → 落盘凭证。成功时同步运行时快照。 */
ipcMain.handle(IPC.licenseActivate, async (_e, code: unknown) => {
  if (typeof code !== 'string') return lockedStateResult('invalid_code', '请输入激活码')
  const result = await licenseService.activate(code)
  if (result.state === 'activated') licenseState = result
  return result
})

/**
 * 解绑本机（联网）：删后端设备记录 → 删本地凭证。
 * ⚠️ 只在解绑成功（not_activated）时刷新快照 —— 网络失败会返回 locked，
 * 若无条件覆盖会把运行中的已激活会话错标成 locked。
 */
ipcMain.handle(IPC.licenseUnbind, async () => {
  const result = await licenseService.unbind()
  if (result.state === 'not_activated') licenseState = result
  return result
})

/**
 * 重新联网验证（门禁「联网重试」）：重跑一遍启动校验（读凭证 → 采指纹 → 心跳 → 判定），
 * 刷新运行时快照并返回。以前门禁重试调的是 `licenseState`（localState 只读本地凭证），
 * 永远返回 offline_expired → 这个按钮点多少次都出不来（2026-12-23 演示时发现）。
 */
ipcMain.handle(IPC.licenseRetry, async () => {
  const inFlight = startupVerify()
  licenseVerifyInFlight = inFlight
  try {
    const state = await inFlight
    licenseState = state
    logInfo('license:retry', { state: state.state, reason: state.reason })
    return state
  } finally {
    licenseVerifyInFlight = null
  }
})

// ── 一键打包与素材同步（docs/58 §2.5 · T1 骨架占位）─────────────────────────
//
// 两条 progress 是 **main → renderer** 方向，主进程是发送方而非接收方，
// 故这里放 `webContents.send` 发射桩（不是 ipcMain.on）；其余 6 条按方向 handle/on。
// 所有结果走「不抛错 + ok:false / null」形状，接线的渲染层可安全调用。
// T2 已接：packageExportPick / packageExport / packageExportProgress / packageExportCancel。
// T3 已接：packageImportPick / packageImportInspect / packageImportApply / packageImportProgress
//          → src/main/packageImport.ts（yauzl lazyEntries 白名单提取 + 验包）

/** 弹保存对话框（zip filter + C-7 默认名），取消返回 null。 */
ipcMain.handle(IPC.packageExportPick, async (): Promise<string | null> => {
  const options: Electron.SaveDialogOptions = {
    title: '导出素材库',
    defaultPath: path.join(app.getPath('downloads'), defaultPackageFileName()),
    filters: [{ name: 'ID BOX 素材包', extensions: ['zip'] }]
  }
  const r = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
  if (r.canceled || !r.filePath) return null
  return r.filePath.toLowerCase().endsWith('.zip') ? r.filePath : `${r.filePath}.zip`
})

/** 导出器每完成一批文件调用一次，发进度给渲染层。 */
function emitPackageExportProgress(ev: PackageExportProgressEvent): void {
  win?.webContents.send(IPC.packageExportProgress, ev)
}

/** 真正流式写包：库根用当前 settings.libraryDir，个人设置经白名单裁剪后传入。 */
ipcMain.handle(
  IPC.packageExport,
  async (_e, input: PackageExportInput): Promise<PackageExportResult> => {
    if (
      !input ||
      typeof input.destPath !== 'string' ||
      !Array.isArray(input.records) ||
      !Array.isArray(input.includedKinds)
    ) {
      return { ok: false, error: '导出参数无效' }
    }
    try {
      const result = await writePackage(
        input.destPath,
        input.records,
        {
          includedKinds: input.includedKinds,
          includePersonalSettings: input.includePersonalSettings === true
        },
        {
          libraryDir: settings.libraryDir,
          diskFree: freeBytesOf,
          walk: walkLibraryFiles,
          zipFactory: createArchiverZipWriter,
          now: () => new Date(),
          appVersion: app.getVersion(),
          personalSettings: input.includePersonalSettings ? pickPersonalSettings(settings) : undefined,
          onProgress: (ev) => emitPackageExportProgress(ev)
        }
      )
      // F-3：writePackage 永不抛错（失败都在 result.error 里），所以只靠 catch 取证会漏掉
      // 全部真实失败 —— V1.1.0 用户日志里没有任何 package:export 记录就是这个原因。
      // 这里补一条带 destPath 的日志；result.error 已含「目标盘 X：需要 Y / 可用 Z」等真实数字。
      if (!result.ok && !result.canceled) {
        logError('package:export-failed', new Error(result.error), { destPath: input.destPath })
      }
      return result
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      logError('package:export-failed', err, { destPath: input.destPath })
      return { ok: false, error: message }
    }
  }
)

/** 只置代次计数 +1；在写的那一个正常收尾后删 .tmp，不留半包。 */
ipcMain.on(IPC.packageExportCancel, () => {
  cancelPackageExport()
  logInfo('package:export-cancel', { gen: currentPackageExportGen() })
})

/** 弹 openFile 对话框（zip filter），取消返回 null。 */
ipcMain.handle(IPC.packageImportPick, async (): Promise<string | null> => {
  const options: Electron.OpenDialogOptions = {
    title: '选择素材包',
    properties: ['openFile'],
    filters: [{ name: 'ID BOX 素材包', extensions: ['zip'] }]
  }
  const r = win ? await dialog.showOpenDialog(win, options) : await dialog.showOpenDialog(options)
  if (r.canceled || !r.filePaths[0]) return null
  return r.filePaths[0]
})

/** 只读验包：inspectPackage 不改库、不解压素材；坏包原因随 reason 返回，不抛错。 */
ipcMain.handle(
  IPC.packageImportInspect,
  async (_e, packagePath: string): Promise<PackageInspectResult> => {
    return inspectPackage(packagePath)
  }
)

/** 验包 + 按 collectExpectedEntries 白名单提取；库根用当前 settings.libraryDir。 */
ipcMain.handle(
  IPC.packageImportApply,
  async (_e, input: PackageImportApplyInput): Promise<PackageImportResult> => {
    if (!input || typeof input.path !== 'string' || input.path.length === 0) {
      return { ok: false, error: '素材包路径无效' }
    }
    try {
      return await applyPackage(input.path, input.resolutions ?? {}, {
        libraryDir: settings.libraryDir,
        onProgress: (ev) => emitPackageImportProgress(ev)
      })
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err)
      logError('package:import-apply-failed', err, { path: input.path })
      return { ok: false, error: message }
    }
  }
)

/** 导入器每提取一个白名单条目调用一次。 */
function emitPackageImportProgress(ev: PackageImportProgressEvent): void {
  win?.webContents.send(IPC.packageImportProgress, ev)
}

// ── 2026-10 自动检查更新（GitHub Releases，关于页） ────────────────────
//
// 为什么缓存放主进程而不是渲染层：
// ① 渲染层有两个入口（启动自动检查 + 设置页「立即检查」），天然会重复请求；
// ② 主进程是单例，缓存天然全局；GitHub 未认证限流 60 次/小时/IP，必须省着用；
// ③ **失败不写缓存** —— 断网时用户点「立即检查」应当真的重试一次，
//    而不是拿到 10 分钟前的失败结论（否则用户会以为"永远修不好了"）。
// 同一时刻的并发请求合并到一个 in-flight Promise（启动检查 + 用户立刻点按钮只发一次）。
const UPDATE_CACHE_TTL_MS = 10 * 60 * 1000
let updateCache: UpdateInfo | null = null
let updateInFlight: Promise<UpdateInfo> | null = null

function checkUpdateWithCache(force: boolean): Promise<UpdateInfo> {
  const now = Date.now()
  if (!force && updateCache && now - updateCache.checkedAt < UPDATE_CACHE_TTL_MS) {
    return Promise.resolve(updateCache)
  }
  if (updateInFlight) return updateInFlight
  const current = app.getVersion()
  // 2026-12 起切到 WorkBuddy 后端 releases 表（不再依赖 GitHub API）
  // 带本机激活码：后端 releases.target_codes 非空的灰度/内测版本只回给命中的码
  updateInFlight = fetchCloudRelease({ current, rpcClient: getSdkClient(), code: storedLicenseCode() })
    .then((info) => {
      // 只缓存成功结论；失败留空 → 下次调用真的重试
      updateCache = info.error === null ? info : null
      logDebug('update:checked', {
        current: info.current,
        latest: info.latest,
        hasUpdate: info.hasUpdate,
        error: info.error
      })
      return info
    })
    .catch((err: unknown) => {
      // fetchMergedRelease 契约上**从不抛错**；这里是最后一道保险：
      // 无论如何都要给渲染层一个结构完整的 UpdateInfo，绝不把异常穿过 IPC。
      logWarn('update:check 意外异常', err)
      updateCache = null
      const fallback: UpdateInfo = {
        current,
        latest: null,
        hasUpdate: false,
        url: null,
        assetUrl: null,
        publishedAt: null,
        notes: null,
        checkedAt: Date.now(),
        error: 'network'
      }
      return fallback
    })
    .finally(() => {
      updateInFlight = null
    })
  return updateInFlight
}

ipcMain.handle(IPC.checkUpdate, (_e, force: unknown) => checkUpdateWithCache(force === true))

/**
 * 用系统默认浏览器打开外链（设置页「在 GitHub 提 Issue」/「去下载」）。
 * 与 `openPath` 分开：`shell.openPath` 面向本地路径，喂 URL 在 Windows 上会返回错误串。
 *
 * **协议白名单只有 http / https**，判定逻辑抽在 `shared/urlPolicy.ts`
 * （纯函数，可单测；本文件一 import 就拉进 electron，测不了）。
 * 存在意义：渲染层被注入后，这个通道等于"能拉起本机程序"的钥匙 ——
 * `file:` 能跑本地 exe、`ms-settings:` 类能拉起系统面板、`javascript:` / `data:`
 * 能在浏览器上下文执行脚本，一律必须挡在 `shell.openExternal` 之前。
 *
 * **永不向渲染层抛错**：拒绝与打开失败都返回 `false`（渲染层只做静默忽略）。
 */
ipcMain.handle(IPC.openExternal, async (_e, url: unknown) => {
  const verdict = resolveExternalUrl(url)
  if (!verdict.ok) {
    // 拒绝路径也要留痕：线上出现成批拒绝 = 要么有注入尝试，要么调用方传错了
    logWarn('app:open-external-failed', {
      url: typeof url === 'string' ? truncateUrlForLog(url) : null,
      type: typeof url,
      reason: verdict.reason
    })
    return false
  }
  try {
    await shell.openExternal(verdict.url)
    return true
  } catch (err) {
    // 系统没有默认浏览器 / 被策略拦截 / 协议处理程序缺失 —— 都归到这里
    logWarn('app:open-external-failed', {
      url: truncateUrlForLog(verdict.url),
      reason: 'open-failed',
      error: String(err)
    })
    return false
  }
})

// ── 2026-10 诊断日志（崩溃取证 + 用户自助导出） ────────────────────────
//
// 三条通道：
//   logWrite  ← 渲染进程 send（fire-and-forget，渲染层已做去重/限流）
//   logStats  → 设置页展示目录 / 文件数 / 总大小
//   logExport → 弹保存对话框，把 logs 目录打成 zip
//
// 主进程对渲染层传入的内容**只做类型收紧**（不信任 message 长度/level 取值），
// 落盘前统一走 logger 的脱敏（apiKey / Authorization / token → ***）。

ipcMain.on(IPC.logWrite, (_e, payload: RendererLogPayload) => {
  logFromRenderer(payload)
})

ipcMain.handle(IPC.logStats, () => logStats())

ipcMain.handle(IPC.logExport, async (): Promise<LogExportResult> => {
  const r = await dialog.showSaveDialog(win!, {
    title: '导出诊断日志',
    defaultPath: logExportFileName(),
    filters: [{ name: 'ZIP 压缩包', extensions: ['zip'] }]
  })
  // 用户取消不是错误：返回 canceled，渲染层不提示失败
  if (r.canceled || !r.filePath) return { canceled: true, path: null, files: 0 }
  try {
    const files = await exportLogsTo(r.filePath)
    logInfo('log:export', { path: r.filePath, files })
    return { canceled: false, path: r.filePath, files }
  } catch (err) {
    logError('log:export 失败', err, { path: r.filePath })
    return { canceled: false, path: null, files: 0 }
  }
})

// ── V1.5 T02（批次 1：F03 / F09 / F04）IPC 接线 ───────────────────────────
// 铁律 `shared/ipc.ts:3`：每条通道在 shared/ipc.ts + preload/index.ts + main/index.ts 三处同改。
// 全部 invoke **永不 reject**，失败统一 `{ ok:false, error }` 并 logError 带真实 reason。

/** F09：后台增量提取已缓存封面主色（L0 无扩展包即可跑；可暂停/续跑，进度事件不弹模态框） */
async function startColorIndexBackground(): Promise<void> {
  try {
    const idx = await createDominantColorIndex({
      userDataDir: app.getPath('userData'),
      thumbsDir: thumbsDir(),
      nativeImageFactory: loadNativeImageFactory(),
      onProgress: (ev: ColorIndexProgressPayload) => {
        win?.webContents.send(IPC.colorIndexProgress, ev)
      }
    })
    colorIndex = idx
    const files = await listThumbFiles()
    const covers = files
      .map((f) => {
        const parsed = parseThumbFileName(f.name)
        return parsed ? { assetId: parsed.id, thumbFile: f.name, thumbSalt: parsed.salt } : null
      })
      .filter((c): c is { assetId: string; thumbFile: string; thumbSalt: string } => c !== null)
    // 推出当前调用栈，不阻塞建窗
    setTimeout(() => {
      void idx.ensureCache(covers).then((r) => {
        logInfo('color:index-background', { done: r.done, skipped: r.skipped, paused: r.paused })
      }).catch((err) => logWarn('color:index-background-failed', err))
    }, 0)
  } catch (err) {
    logWarn('color:index-init-failed', err)
  }
}

/** F03：选款清单导出（HTML / CSV / PDF 同一渲染器） */
ipcMain.handle(IPC.selectionExportList, async (_e, payload: SelectionListExportPayload): Promise<SelectionListExportResult> => {
  try {
    const format = payload?.format ?? 'html'
    return await exportSelectionList(payload, {
      defaultPath: defaultSelectionListPath(app.getPath('downloads'), format, payload?.title),
      coverDataUrlOf: makeThumbDataUrlReader(thumbsDir())
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logError('selection:export-failed', err)
    return { ok: false, error: message }
  }
})

/** F04：按 pinId 白名单汇总本项目已用素材 */
ipcMain.handle(IPC.projectUsedCollect, async (_e, payload: ProjectUsedCollectPayload): Promise<ProjectUsedCollectResult> => {
  return collectProjectUsed(String(payload?.pinId ?? ''), {
    libraryDir: settings.libraryDir,
    appData: app.getPath('appData'),
    pinFolders: settings.homePinnedFolders,
    logWarn: (msg, ctx) => logWarn(msg, ctx)
  })
})

/** F04：弹保存对话框定本项目包落点；默认名 */
ipcMain.handle(IPC.projectUsedExportPick, async (_e, payload: ProjectUsedExportPickPayload): Promise<string | null> => {
  const options: Electron.SaveDialogOptions = {
    title: '打包本项目已用素材',
    defaultPath: path.join(app.getPath('downloads'), String(payload?.defaultName ?? 'IDBOX-ProjectUsed.zip')),
    filters: [{ name: 'ID BOX 项目素材包', extensions: ['zip'] }]
  }
  const r = win ? await dialog.showSaveDialog(win, options) : await dialog.showSaveDialog(options)
  if (r.canceled || !r.filePath) return null
  return r.filePath.toLowerCase().endsWith('.zip') ? r.filePath : `${r.filePath}.zip`
})

/** F04：流式 ZIP64 打包本项目已用素材 */
ipcMain.handle(IPC.projectUsedExport, async (_e, payload: ProjectUsedExportPayload): Promise<ProjectUsedExportResult> => {
  try {
    return await writeProjectUsedExport(payload, {
      libraryDir: settings.libraryDir,
      appData: app.getPath('appData'),
      pinFolders: settings.homePinnedFolders,
      onProgress: (ev) => win?.webContents.send(IPC.projectUsedExportProgress, ev)
    })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logError('projectUsed:export-failed', err, { destPath: payload?.destPath })
    return { ok: false, error: message }
  }
})

ipcMain.on(IPC.projectUsedExportCancel, () => {
  cancelProjectUsedExport()
  logInfo('projectUsed:export-cancel', { gen: currentProjectUsedExportGen() })
})

/** F09：参考图主色提取 */
ipcMain.handle(IPC.colorExtractFromReference, async (_e, payload: ColorExtractReferencePayload) => {
  try {
    return await extractReferenceColor(payload, { nativeImageFactory: loadNativeImageFactory() })
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logError('color:extract-failed', err)
    return { ok: false, error: message }
  }
})

/** F09：读取主色缓存与统计 */
ipcMain.handle(IPC.colorGetCache, async (): Promise<ColorGetCacheResult> => {
  try {
    if (!colorIndex) {
      colorIndex = await createDominantColorIndex({
        userDataDir: app.getPath('userData'),
        thumbsDir: thumbsDir(),
        nativeImageFactory: loadNativeImageFactory(),
        onProgress: (ev: ColorIndexProgressPayload) => win?.webContents.send(IPC.colorIndexProgress, ev)
      })
    }
    return colorIndex.getCache()
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) }
  }
})

/** F09：暂停 / 续跑后台索引 */
ipcMain.handle(IPC.colorIndexPause, async (_e, payload: ColorIndexPausePayload) => {
  const paused = payload?.pause === true
  if (!colorIndex) {
    colorIndex = await createDominantColorIndex({
      userDataDir: app.getPath('userData'),
      thumbsDir: thumbsDir(),
      nativeImageFactory: loadNativeImageFactory(),
      onProgress: (ev: ColorIndexProgressPayload) => win?.webContents.send(IPC.colorIndexProgress, ev)
    })
  }
  colorIndex.setPaused(paused)
  return { ok: true as const, paused }
})
