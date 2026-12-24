import { contextBridge, ipcRenderer, webUtils } from 'electron'
import {
  IPC,
  type FsCancelCopyBatchInput,
  type ClipboardReadResult,
  type ClipboardWriteInput,
  type ClipboardWriteResult,
  type FsCancelCopyBatchResult,
  type FsCompressEntriesInput,
  type FsCompressEntriesResult,
  type FsCopyIntoPinInput,
  type FsCopyIntoPinResult,
  type FsCopyProgressEvent,
  type DragStartPinInput,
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
  type HomeBackgroundSaveInput,
  type HomeBackgroundSaveResult,
  type LicenseStateResult,
  type PackageExportInput,
  type PackageExportProgressEvent,
  type PackageExportResult,
  type PackageImportApplyInput,
  type PackageImportProgressEvent,
  type PackageImportResult,
  type PackageInspectResult,
  type PickDirectoryInput,
  type PinnedEntryThumbResult,
  type ReclassifyApplyInput,
  type ReclassifyPlanInput,
  type PluginLinkStatus,
  type ProjectCreateInput,
  type ProjectCreateResult,
  type TemplateScanInput,
  type TemplateScanResult,
  type ColorExtractReferencePayload,
  type ColorExtractReferenceResult,
  type ColorGetCacheResult,
  type ColorIndexPausePayload,
  type ColorIndexProgressPayload,
  type ProjectUsedCollectPayload,
  type ProjectUsedCollectResult,
  type ProjectUsedExportPayload,
  type ProjectUsedExportPickPayload,
  type ProjectUsedExportResult,
  type SelectionListExportPayload,
  type SelectionListExportResult
} from '../shared/ipc'
import type { ProbedImageSize } from '../shared/imageSize'
import type {
  AssignCategoryPayload,
  AssignCategoryResult,
  Asset,
  CloseAnswer,
  CloseAskExpired,
  CloseAskPayload,
  FetchZhimoCoverPayload,
  FetchZhimoCoverResult,
  FetchZhimoMetaPayload,
  FetchZhimoMetaResult,
  HdrPrepareResult,
  HdrProgressEvent,
  ImportBatchDoneEvent,
  ImportConflictAnswer,
  ImportConflictAsk,
  ImportConflictContext,
  ImportConflictExpired,
  ImportEvent,
  KindMigrateDetectResult,
  KindMoveResult,
  LayoutApplyResult,
  LogExportResult,
  LogStats,
  MergeMaterialDetectResult,
  MergeMaterialPayload,
  MergeMaterialResult,
  MergeMaterialRollbackResult,
  // 2026-12-02 拖放路由：重新归类的返回值（plan / outcome）
  ReclassifyOutcomeItem,
  ReclassifyPlan,
  RendererLogPayload,
  RenameFolderPlanItem,
  RenameFoldersResult,
  RescanResult,
  SaveBallThumbPayload,
  SetCoverImagePayload,
  SetCoverImageResult,
  Settings,
  ThumbFileEntry,
  TrashPurgeItem,
  TrashPurgeResult,
  TrashRestoreItem,
  TrashRestoreResult,
  TrashSoftDeleteItem,
  TrashSoftDeleteResult,
  TrashSweepResult,
  UpdateInfo
} from '../shared/types'
import type { PluginRbzExportResult, PluginSnapshotPayload } from '../shared/pluginSnapshot'
import type {
  InboxAckPayload,
  InboxAckResult,
  InboxApplyUpdatePayload,
  InboxApplyUpdateResult,
  InboxJob
} from '../shared/inbox'
import type {
  InboxUsageAckPayload,
  InboxUsageAckResult,
  InboxUsageEvent
} from '../shared/inboxUsage'

/**
 * 渲染进程可用的全部 API（T05 照此签名写渲染层）。
 * 约定：新增通道必须同时改 `shared/ipc.ts` + `preload/index.ts` + `main/index.ts`，三处缺一不可。
 *
 * `window.modvault` 的接口声明**不需要另外维护**：文件末尾 `export type ModVaultApi =
 * typeof api`，而 `renderer/env.d.ts` 就是 `interface Window { modvault: ModVaultApi }`。
 * 在这里加的方法自动进类型，少写一处就少一处漂移。
 */
const api = {
  // ── 导入 ────────────────────────────────────────────────────
  /**
   * 导入一批路径（压缩包 / 单图）。
   *
   * `ctx`（docs/27）：判重快照。渲染层在调用前用当前库算出 `ImportDedupeEntry[]`
   * 一次传进来（主进程拿不到 Dexie）；**不传 = 不做重复检测**，行为与 0.6.9 完全一致
   * （静默保留两者）。主进程仍会对每条 `folder` 做库内校验，不能靠它绕过安全边界。
   */
  importPaths: (paths: string[], ctx?: ImportConflictContext): Promise<Asset[]> =>
    ipcRenderer.invoke(IPC.importPaths, paths, ctx),
  /**
   * 订阅「导入发现重复，请裁决」（docs/27）。
   *
   * 返回退订函数（与 `onImportEvent` 同款）：组件卸载必须调用，否则重复注册会让
   * 同一次询问被处理多次。
   */
  onImportConflictAsk: (cb: (ask: ImportConflictAsk) => void): (() => void) => {
    const handler = (_: unknown, ask: ImportConflictAsk) => cb(ask)
    ipcRenderer.on(IPC.importConflictAsk, handler)
    return () => {
      ipcRenderer.off(IPC.importConflictAsk, handler)
    }
  },
  /**
   * 答复一次重复询问。主进程按 `requestId` 兑现挂起的 Promise；
   * **过期 requestId 会被静默丢弃**（超时后迟到的答复不能影响后续批次）。
   */
  answerImportConflict: (answer: ImportConflictAnswer): Promise<void> =>
    ipcRenderer.invoke(IPC.importConflictAnswer, answer),
  /**
   * 订阅「这次询问已作废」（主进程 120s 超时后单方面结束）。
   * 收到后必须立刻关掉弹窗——否则它会挂在屏幕上，而用户之后的点击都会被当成过期答复丢弃。
   * 返回退订函数（与其它 `on*` 同款）。
   */
  onImportConflictExpired: (cb: (ev: ImportConflictExpired) => void): (() => void) => {
    const handler = (_: unknown, ev: ImportConflictExpired) => cb(ev)
    ipcRenderer.on(IPC.importConflictExpired, handler)
    return () => {
      ipcRenderer.off(IPC.importConflictExpired, handler)
    }
  },
  // ── 「关闭窗口」询问（2026-11 用户需求：点 ✕ 弹窗问「退至后台 / 彻底退出」）──
  /**
   * 订阅「用户点了窗口 ✕，请裁决」（主进程 `settings.closeBehavior === 'ask'` 时发）。
   *
   * 返回退订函数（与 `onImportConflictAsk` 同款）：`CloseAskDialog` 的宿主组件卸载
   * 必须调用，否则重复注册会让同一次询问被处理多次。
   */
  onCloseAsk: (cb: (ask: CloseAskPayload) => void): (() => void) => {
    const handler = (_: unknown, ask: CloseAskPayload) => cb(ask)
    ipcRenderer.on(IPC.closeAsk, handler)
    return () => {
      ipcRenderer.off(IPC.closeAsk, handler)
    }
  },
  /**
   * 答复一次关窗询问。主进程按 `requestId` 兑现挂起的 Promise；
   * **过期 requestId 会被静默丢弃**（15s 超时后迟到的答复不能把窗口再关一次）。
   */
  answerClose: (answer: CloseAnswer): Promise<void> =>
    ipcRenderer.invoke(IPC.closeAnswer, answer),
  /**
   * 订阅「这次关窗询问已作废」（主进程 15s 超时后单方面结束）。
   * 收到后必须立刻关掉弹窗 —— 否则它会挂在屏幕上，而用户之后的点击都会被当成过期答复丢弃。
   * 返回退订函数（与其它 `on*` 同款）。
   */
  onCloseAskExpired: (cb: (ev: CloseAskExpired) => void): (() => void) => {
    const handler = (_: unknown, ev: CloseAskExpired) => cb(ev)
    ipcRenderer.on(IPC.closeAskExpired, handler)
    return () => {
      ipcRenderer.off(IPC.closeAskExpired, handler)
    }
  },
  onImportEvent: (cb: (ev: ImportEvent) => void): (() => void) => {
    const handler = (_: unknown, ev: ImportEvent) => cb(ev)
    ipcRenderer.on(IPC.importEvent, handler)
    return () => {
      ipcRenderer.off(IPC.importEvent, handler)
    }
  },
  getPathForFile: (file: File): string => webUtils.getPathForFile(file),

  // ── 设置 ────────────────────────────────────────────────────
  getSettings: (): Promise<Settings> => ipcRenderer.invoke(IPC.getSettings),
  setSettings: (patch: Partial<Settings>): Promise<Settings> =>
    ipcRenderer.invoke(IPC.setSettings, patch),
  /**
   * 订阅「设置已被改写」（DEF-22-1）。
   *
   * Payload 是**归一化后的完整 `Settings`**：调用方直接 `set({settings})` 即可，
   * 不要再发 `getSettings`（广播里已经带了对象，再读一次只是多一次 IPC，
   * 且可能读到更晚的第三次写入，反而让界面跳一下）。
   *
   * 返回退订函数（与 `onImportEvent` 同款）—— `store.init()` 里由模块级守卫保证
   * 只订阅一次；React StrictMode 会把它跑两遍，组件级订阅必须能退订。
   */
  onSettingsChanged: (cb: (s: Settings) => void): (() => void) => {
    const handler = (_: unknown, s: Settings) => cb(s)
    ipcRenderer.on(IPC.settingsChanged, handler)
    return () => {
      ipcRenderer.off(IPC.settingsChanged, handler)
    }
  },
  chooseLibrary: (): Promise<Settings | null> => ipcRenderer.invoke(IPC.chooseLibrary),
  pickArchives: (): Promise<string[]> => ipcRenderer.invoke(IPC.pickArchives),
  pickWatchDir: (): Promise<string | null> => ipcRenderer.invoke(IPC.pickWatchDir),
  /**
   * 通用选目录（docs/60 §5.2 通道 1）：标题 / 确认按钮文案由调用方给。
   * 返回目录绝对路径；取消 → null。与 `pickWatchDir` 并存（老通道零改动）。
   */
  pickDirectory: (input: PickDirectoryInput): Promise<string | null> =>
    ipcRenderer.invoke(IPC.pickDirectory, input),
  /**
   * 打开首页快速访问（钉选）文件夹（docs/60 §5.2 通道 3）：只传 id，
   * 主进程按 id 从自己的 settings 解析路径（id 白名单）。null = 成功；字符串 = 中文错误。
   */
  homePinnedOpen: (id: string): Promise<string | null> =>
    ipcRenderer.invoke(IPC.homePinnedOpen, id),
  /**
   * 新建项目（docs/60 §5.2 通道 2）：两阶段落盘（全量预检 → 逐个 mkdir）。
   * **永不 reject**：失败是 `{ok:false, error:中文单行}`（冲突指明冲突目录名；
   * 半程失败带 `dirsCreated`，已建目录保留）。成功返回根路径 + 创建数量。
   */
  projectCreate: (input: ProjectCreateInput): Promise<ProjectCreateResult> =>
    ipcRenderer.invoke(IPC.projectCreate, input),
  /**
   * 拖入文件夹扫描 → 项目模板草稿（v1.2 反馈批 C）：**纯只读**，主进程递归读目录树
   * （跳过文件 / 符号链接 / 隐藏目录）+ 清洗 + 深度 4 / 节点 256 限额。
   * **永不 reject**：失败是 `{ok:false, error:中文单行}`（不存在 / 是文件 /
   * 无权限 / 没有子文件夹）。⚠️ 结果只是预览草稿，渲染层必须弹预览确认层、
   * 用户点「生成模板」才写入模板列表 —— 绝不静默写入。
   */
  templateScanFromDir: (input: TemplateScanInput): Promise<TemplateScanResult> =>
    ipcRenderer.invoke(IPC.templateScanFromDir, input),
  /**
   * **只读**列出钉选（快速访问）目录的一层条目（v1.2 反馈批 B，应用内浏览的数据面）。
   * 入参 `{pinId, relPath}`（relPath 相对钉选根，空串 = 根）；主进程按 id 白名单
   * 解析钉选根 + 前缀校验（越界返回 `{ok:false}`）。**永不 reject**。
   */
  listPinnedDir: (input: FsListDirInput): Promise<FsListDirResult> =>
    ipcRenderer.invoke(IPC.fsListDir, input),
  /**
   * 用系统默认程序打开钉选目录内的一个条目（v1.2 反馈批 B：文件双击的「直达」）。
   * 主进程同样做 pin 根前缀校验；`shell.openPath` 的错误串压成中文单行。**永不 reject**。
   */
  openPinnedEntry: (input: FsOpenEntryInput): Promise<FsOpenEntryResult> =>
    ipcRenderer.invoke(IPC.fsOpenEntry, input),
  /**
   * 在**资源管理器**里按条目揭示钉选目录内的一个文件 / 子目录（2026-11-25 缺陷修复）。
   * 入参 `{pinId, relPath}`（relPath 相对钉选根、`/` 分隔，空串 = 根）；主进程按 id
   * 白名单解析钉选根 + `resolveWithinPinRoot` 前缀校验，再 `shell.showItemInFolder`。
   * 文件与目录都定位到该条目（目录在父目录里被选中）。**永不 reject**。
   */
  revealPinnedEntry: (input: FsRevealEntryInput): Promise<FsRevealEntryResult> =>
    ipcRenderer.invoke(IPC.fsRevealEntry, input),

  // ── 钉选目录浏览器 v2 · 写操作 + 归档（docs/61 §批注结果 · 方案二）─────────
  //
  // 全部入参带 `pinId` + 相对钉选根的 `dirRel` + **单段**条目名；主进程按 id 白名单
  // 解析钉选根并做前缀校验。**永不 reject**：失败是 `{ok:false, reason, error:中文单行}`，
  // `reason` 稳定枚举（exists / guard / invalid / io / no-7z / not-archive / too-many /
  // system-fallback-failed），渲染层按 reason 分支、error 直接展示。
  /** 在 `dirRel` 下新建文件夹；重名 `reason:'exists'`；成功带新目录的条目形状。 */
  makePinnedDir: (input: FsMkdirInput): Promise<FsMkdirResult> =>
    ipcRenderer.invoke(IPC.fsMkdir, input),
  /** 重命名条目；重名拒绝；新旧同名直接 ok；成功带改名后的条目形状。 */
  renamePinnedEntry: (input: FsRenameEntryInput): Promise<FsRenameEntryResult> =>
    ipcRenderer.invoke(IPC.fsRenameEntry, input),
  /**
   * 把多条目移入**系统回收站**（shell.trashItem，绝不做永久删除）。
   * 单次 ≤500；部分失败不整批失败 —— 失败项在 `failed` 数组（name + 中文 message）。
   */
  trashPinnedEntries: (input: FsTrashEntriesInput): Promise<FsTrashEntriesResult> =>
    ipcRenderer.invoke(IPC.fsTrashEntries, input),
  /**
   * 列出钉选根**内部隐藏回收区** `.idbox-trash` 的可恢复条目（网络盘删除兜底）。
   * 本地盘进的是系统回收站，不在这里；这里只列有 token、可真实还原的那些。
   * **永不 reject**：失败是 `{ok:false, reason, error:中文单行}`。
   */
  listPinnedTrash: (input: FsListPinnedTrashInput): Promise<FsListPinnedTrashResult> =>
    ipcRenderer.invoke(IPC.fsListPinnedTrash, input),
  /**
   * 按 token 把隐藏回收区里的条目**真实还原**回原目录（同盘 rename，O(1)）。
   * 原位置被占用时自动追加 `-2/-3`，成功结果带 `renamed`。**永不 reject**。
   */
  restorePinnedTrash: (input: FsRestorePinnedTrashInput): Promise<FsRestorePinnedTrashResult> =>
    ipcRenderer.invoke(IPC.fsRestorePinnedTrash, input),
  /**
   * 7z 解压压缩包到同目录「主名」文件夹（防穿越校验；7z 缺失 `reason:'no-7z'`）。
   * 顶部菜单的批量解压 = 渲染层对选中压缩包逐个调用本通道。
   */
  extractPinnedArchive: (input: FsExtractArchiveInput): Promise<FsExtractArchiveResult> =>
    ipcRenderer.invoke(IPC.fsExtractArchive, input),
  /** 压缩成同目录一个 zip；7z 缺失自动降级 PowerShell（`engine:'system'`）。 */
  compressPinnedEntries: (input: FsCompressEntriesInput): Promise<FsCompressEntriesResult> =>
    ipcRenderer.invoke(IPC.fsCompressEntries, input),
  /** 弹 Windows「打开方式」对话框；fire-and-forget，`{ok:false}` 仅守卫/不存在/spawn 失败。 */
  openPinnedEntryWith: (input: FsOpenWithInput): Promise<FsOpenWithResult> =>
    ipcRenderer.invoke(IPC.fsOpenWith, input),
  /**
   * 把外部文件 / 文件夹**原样**复制（或移动）进钉选目录（2026-12-02 拖放路由，docs/64 §2.2）。
   *
   * ⛔ 与 `import:paths` 是两条互斥通道：这里不解压、不按类型归档、**绝不动源文件**
   * （`mode:'copy'` 时），也不走 `archiveDisposal`。渲染层只把落点决策器的结果转成
   * 这一条调用，不自己拼路径（`pinId` + `dirRel` 由主进程解析成绝对路径）。
   *
   * **永不 reject**：部分失败在 `failed[]`（`sourceName` + 中文单行），整批失败才是
   * `{ok:false, reason, error}`。⚠️ 本通道的 main handler 由 T02 落地：在那之前调用会
   * 被 Electron 以 "No handler registered" 拒掉 —— T04 接线时必须等 T02 合并。
   */
  copyIntoPinnedDir: (input: FsCopyIntoPinInput): Promise<FsCopyIntoPinResult> =>
    ipcRenderer.invoke(IPC.fsCopyIntoPin, input),
  /**
   * 把一组文件路径写进**系统**剪贴板（复制 / 剪切），资源管理器与桌面都能粘出来。
   *
   * ⚠️ 剪切只写标记、**不删文件**：源在粘贴那一刻才由接收方处理（Windows 语义）。
   * 我们作为**发出方**时绝不加删除逻辑 —— 那是资源管理器的事。
   * **永不 reject**；失败（含 10s 超时）降级成 `{ok:false, reason:'io'}`。
   */
  writeClipboardFiles: (input: ClipboardWriteInput): Promise<ClipboardWriteResult> =>
    ipcRenderer.invoke(IPC.fsClipboardWrite, input),
  /**
   * 读回剪贴板里的文件列表 + 剪切标记。
   * ⚠️ 判空**必须**走这条：`clipboard.availableFormats()` 看不到从资源管理器复制来的
   * 文件列表（Electron 视角里可能压根没有这个格式）。
   */
  readClipboardFiles: (): Promise<ClipboardReadResult> =>
    ipcRenderer.invoke(IPC.fsClipboardRead),
  /** 取消一个进行中的复制 / 移动批次（条目边界生效；已完成的不回滚）。 */
  cancelPinnedCopy: (input: FsCancelCopyBatchInput): Promise<FsCancelCopyBatchResult> =>
    ipcRenderer.invoke(IPC.fsCancelCopyBatch, input),
  /**
   * 订阅复制 / 移动进度（按条目）。返回退订函数（与 `onImportEvent` 同款）——
   * 浏览器面板每次打开都会订阅，不退订就会随开关次数累积泄漏。
   */
  onPinnedCopyProgress: (cb: (ev: FsCopyProgressEvent) => void): (() => void) => {
    const handler = (_: unknown, ev: FsCopyProgressEvent) => cb(ev)
    ipcRenderer.on(IPC.fsCopyProgress, handler)
    return () => {
      ipcRenderer.off(IPC.fsCopyProgress, handler)
    }
  },
  /**
   * 取钉选目录里一个文件的缩略图（图标视图预览）：图片降采样 ≤512、SKP 提取内嵌
   * 预览、其他扩展名 `not-available`。`url` 走专用协议 `pinned-thumb://<缓存文件名>`，
   * `<img src>` 可直接用。**永不 reject**（失败在 `reason` 里，渲染层回退自绘图标）。
   */
  pinnedFileThumb: (input: FsEntryThumbInput): Promise<PinnedEntryThumbResult> =>
    ipcRenderer.invoke(IPC.fsEntryThumb, input),
  /**
   * 把钉选目录里的若干条目移到同 pin 的另一个子目录（2026-12 docs/69 §1.4，
   * 应用内拖拽「拖进子文件夹」的写通道）。
   *
   * ⛔ **不复用** `copyIntoPinnedDir`：那条的守卫链是为「外部 → 钉选」设计的
   * （库内源/目标拒 + 空间预检 + 失败回退复制），套在钉选内移动上要么误拒要么白跑；
   * 同盘 `rename` 是 O(1) 元数据操作，对大目录复制语义浪费 IO。
   *
   * ⚠️ 目标只传**子夹名**（`toEntryName`）：主进程自己拼
   * `fromDirRel + '/' + name`，渲染层不拼路径（防注入）。
   * `toEntryName` 传空串 = 挪到源目录的**父目录**（"挪回上一层"）。
   * ⚠️ 目标**只收单段名**（不得含分隔符，主进程 G-M4 整批拒）—— 拼法让目标恒为源的
   * 直接子夹或父目录，所以「拖进自己的子孙目录」在构造层面不可达。
   * ⚠️ 重名**整条拒**（U4，不自动改名），失败项进 `failed[]`（中文单行）。
   * **永不 reject**；部分失败不整批失败。
   */
  moveEntriesInPin: (input: FsMoveEntriesInPinInput): Promise<FsMoveEntriesInPinResult> =>
    ipcRenderer.invoke(IPC.fsMoveEntriesInPin, input),
  /**
   * 取钉选目录里一个条目的文件系统属性（2026-12 docs/69 §4.3，属性弹窗数据源）。
   *
   * 一次 `statSync` + （图片类）读文件头 64KB 探测宽高，**零像素解码**；
   * 图片读不出尺寸就省略 `width`/`height`（弹窗那一行显示"—"）。
   * ⚠️ 返回的 `absPath` **只允许进弹窗局部 state**（展示 + 复制路径按钮），
   * 不进 store、不进组件持久化 state、不进 settings（绝对路径纪律，docs/69 §8.2）。
   * **永不 reject**。
   */
  entryProps: (input: FsEntryPropsInput): Promise<FsEntryPropsResult> =>
    ipcRenderer.invoke(IPC.fsEntryProps, input),

  // ── Shell ───────────────────────────────────────────────────
  openPath: (p: string): Promise<string | null> => ipcRenderer.invoke(IPC.openPath, p),
  reveal: (p: string): Promise<void> => ipcRenderer.invoke(IPC.reveal, p),
  trashPaths: (paths: string[]): Promise<string[]> => ipcRenderer.invoke(IPC.trashPaths, paths),
  openLibrary: (): Promise<string | null> => ipcRenderer.invoke(IPC.openLibrary),

  // ── 资产 ────────────────────────────────────────────────────
  renameAsset: (folder: string, newName: string): Promise<string> =>
    ipcRenderer.invoke(IPC.renameAsset, folder, newName),
  /**
   * 批量重命名资产**文件夹**（0.6.0，docs/22 §3.4）。
   *
   * 只改文件夹名，**不改包里的文件**。主进程先整体预检（越界 / 目标已存在 / 非法名）
   * 再逐条 rename，任何一条失败会把已成功的**反向改回**（`rolledBack:true` = 磁盘零改动）。
   * 返回的 `renamed` 携带**最终落盘值**，渲染层照抄写 Dexie（不要自己拼路径）。
   */
  renameFolders: (plan: RenameFolderPlanItem[]): Promise<RenameFoldersResult> =>
    ipcRenderer.invoke(IPC.renameFolders, plan),
  /**
   * 重扫库目录：返回资产 + 结构不符被跳过的清单（RA6，UI 提示数量用）。
   *
   * `locks`（2026-12-02 拖放路由）：用户定案的大类锁，形如 `[资产目录绝对路径, kind][]`。
   * 扫描侧按**小写路径**建表（Windows 大小写不敏感），与调用方传进来的大小写无关；
   * 被锁但磁盘目录已搬走的条目会在返回值 `droppedLocks` 里回传（渲染层负责清锁 + 提示）。
   */
  rescan: (locks?: Array<[string, string]>): Promise<RescanResult> =>
    ipcRenderer.invoke(IPC.rescan, locks),
  sevenZipPath: (): Promise<string | null> => ipcRenderer.invoke(IPC.sevenZipPath),

  // ── T04 新增：拖出 / 缩略图 / 磁盘 / 索引备份 ──────────────────
  /**
   * 拖出到 DCC。**必须 send 不是 invoke**（同步发起拖拽手势）。
   * @param absPath 要拖出的文件绝对路径（必须是库目录内的文件）
   * @param thumbName 该资产的缩略图缓存文件名，用于拖拽图标；缺省回退 resources/drag-icon.png
   * @param cardPng 可选：hover 预热好的 168×210 卡片 PNG。main 优先用它做拖拽图标
   *                （`nativeImage` 解码失败/为空时自动回退 `thumbName`），不传即保持旧行为
   */
  startDrag: (absPath: string, thumbName?: string | null, cardPng?: Uint8Array | null): void => {
    ipcRenderer.send(IPC.dragStart, absPath, thumbName ?? null, cardPng ?? null)
  },
  /**
   * **钉选条目**拖出到外部软件（2026-12 docs/69 §3.2，取舍 D1）。
   *
   * ⛔ 不能复用上面的 `startDrag`：那条的 `isWithinRoot(libraryDir)` 守卫只认素材库根，
   * 钉选目录是用户自己的文件夹、不在库内，会被直接拒掉。
   *
   * ⚠️ **渲染层绝不传绝对路径**：只给 `{pinId, dirRel, name}`，主进程按 id 白名单
   * 自己解析（`resolvePinnedRootById` + `resolveWithinPinRoot` + `validateEntryName`）。
   *
   * ⚠️ 调用方（渲染层的**拖出抓手**，不是条目本体）的 `ev.preventDefault()` 必须是
   * dragstart **第一步** —— 掐死 HTML5 会话，否则与 `startDrag` 的 OLE 拖拽重入
   * `DoDragDrop`，Windows 原生崩溃（docs/69 §8.1）。
   *
   * v1.4 只支持**单选**（`webContents.startDrag({file})` 只接受单个文件，取舍 D8 / U3）。
   * 无返回值（`ipcMain.on`）：失败只落主进程日志，渲染层不需要知道。
   */
  dragStartPin: (input: DragStartPinInput, cardPng?: Uint8Array | null): void => {
    ipcRenderer.send(IPC.dragStartPin, input, cardPng ?? null)
  },
  /** 生成缩略图；返回缓存文件名，无封面/失败返回 null */
  ensureThumb: (id: string, coverAbs: string | null): Promise<string | null> =>
    ipcRenderer.invoke(IPC.thumbEnsure, id, coverAbs),
  /**
   * 生成 / 复用 **≤1024 预览图**（拖拽卡片专用，docs/26 方案 C+H），返回缓存文件名。
   *
   * - 幂等：文件已存在时主进程直接返回文件名（只 stat，**不解码原图**）；
   * - `null` = 源文件不存在 / 解码不了（TGA、EXR 等）/ 写盘失败 → 调用方回退缩略图；
   * - 拿到文件名后用 `thumbVaultUrl(name)` 拼 `vault://thumb/<name>` 即可。
   * `absPath` 必须在库目录内（主进程会做越界校验，越界返回 null）。
   */
  ensurePreview: (id: string, absPath: string | null): Promise<string | null> =>
    ipcRenderer.invoke(IPC.thumbPreview, id, absPath),
  /** 删除某资产的全部缩略图，返回删掉的数量 */
  deleteThumb: (id: string): Promise<number> => ipcRenderer.invoke(IPC.thumbDelete, id),
  /**
   * 删除某资产的**单个**缓存文件（材质球调参持久化：先建新、再删旧，见 12 §4.2）。
   * main 侧三道校验：文件名可解析、id 匹配、路径在 thumbs 根内。
   * 校验不过返回 false，**不会**删除任何文件。
   */
  deleteOneThumb: (id: string, name: string): Promise<boolean> =>
    ipcRenderer.invoke(IPC.thumbDeleteOne, id, name),
  /** 清理孤儿缓存，返回删掉的数量 */
  pruneThumbs: (liveIds: string[]): Promise<number> => ipcRenderer.invoke(IPC.thumbPrune, liveIds),
  /**
   * **只读**列出缩略图缓存目录里的文件（`name` / `size` / `mtimeMs`）。
   *
   * 只给"盘上有什么"，**没有任何删除能力**；用于把被 rescan 抹掉的 `thumbPath`
   * 按 `<id>-<8hex>` 精确挂回。⚠️ 不要用 `pruneThumbs` 做探测（它会删文件）。
   */
  listThumbs: (): Promise<ThumbFileEntry[]> => ipcRenderer.invoke(IPC.thumbList),
  /** 清空缩略图缓存，返回清掉的数量 */
  clearThumbs: (): Promise<number> => ipcRenderer.invoke(IPC.thumbClear),
  /** 缓存统计：设置面板显示「当前缓存数量 / 占用」 */
  thumbStats: (): Promise<{ count: number; bytes: number }> => ipcRenderer.invoke(IPC.thumbStats),
  /** 查询某目录所在盘可用字节数；不传目录则查库目录所在盘 */
  diskFree: (dir?: string | null): Promise<number | null> =>
    ipcRenderer.invoke(IPC.diskFree, dir ?? null),
  /** 导出索引快照：弹出保存对话框并写入，返回保存路径；用户取消返回 null */
  exportIndexBackup: (json: string): Promise<string | null> =>
    ipcRenderer.invoke(IPC.indexBackup, json),

  // ── T06 新增：分类指派 / 遗留布局迁移 ──────────────────────
  /**
   * 指派分类：把资产目录移动到 <大类>/<一级>/<二级>/。
   * 只移动目录；**缩略图重生（先生成新、再通配删旧）与 Dexie 更新由渲染层负责**。
   * 返回 null = 入参不合法或源目录不存在。
   */
  assignCategory: (payload: AssignCategoryPayload): Promise<AssignCategoryResult | null> =>
    ipcRenderer.invoke(IPC.assignCategory, payload),
  /** 遗留布局迁移（2/3 段 → 4 段双哨兵）；计划 >50 条建议改为手动触发（03 §4.4） */
  migrateLayout: (assets: Asset[]): Promise<LayoutApplyResult> =>
    ipcRenderer.invoke(IPC.migrateLayout, assets),

  // ── 2026-10-30 存量大类迁移（升级前被判成 model 的 CAD 图纸 → CAD/）────
  //
  // ⚠️ 为什么仍然要传 `assets`：判据读 `asset.files`（历史 `files[].kind`）与
  // `asset.relFolder`，这些只有索引里有（main 拿不到 Dexie）。但**路径不由渲染层说了算**：
  // main 侧会逐条校验 `folder` 在库根内，然后自己用 `settings.libraryDir` 重算目标路径
  // （渲染层传不了 plan、也传不了任何目标目录）。
  /**
   * 只读探测：有多少资产「当前 model、包内只有 CAD 图纸」待搬进 `CAD/`。
   * **零写入**（不建目录、不写快照）。返回**精简**结构（`count` / `scanned` / `names`），
   * 不含任何绝对路径 —— `count === 0` = 无需迁移（渲染层静默跳过）。
   */
  detectKindMigration: (assets: Asset[]): Promise<KindMigrateDetectResult> =>
    ipcRenderer.invoke(IPC.detectKindMigration, assets),
  /**
   * 执行迁移。main 按传入的资产清单**自己重算 plan**（不接受 plan / 目标路径；
   * 执行上下文与快照目录只存在于 main 进程内）。
   * 返回每项的**最终落盘值**；`kind` / `folder` / `relFolder` / `name` / `dedupeKey`
   * 与 `files[].kind` 的写库由渲染层 `store.migrateLegacyKind` 完成。
   */
  applyKindMigration: (assets: Asset[]): Promise<KindMoveResult[]> =>
    ipcRenderer.invoke(IPC.applyKindMigration, assets),

  // ── 2026-12-02 拖放路由 · 「重新归类为…」（docs/64 §5.3 / docs/65 §1.4）──────
  //
  // ⚠️ 同样要传 `assets`：分类要在**新大类**下重跑词表（判据读 `files[].name`），
  // 而那只有索引里有。路径仍不由渲染层说了算：main 用 `settings.libraryDir` 自己算目标。
  /**
   * 只读预演：这批资产改归到 `toKind` 会怎样（N 迁移 / M 跳过 / K 改名 / J 分类重置）。
   * **零写入**（不建目录、不写快照、不搬盘），可以反复调用。
   */
  planReclassify: (input: ReclassifyPlanInput): Promise<ReclassifyPlan> =>
    ipcRenderer.invoke(IPC.planReclassify, input),
  /**
   * 执行。main 按同一套判据**重新 plan** 后搬盘（不接受渲染层回传的计划）。
   * 返回每项的**最终落盘值**；`kind` / `kindLocked` / `classifyReview` / `files[].kind` /
   * `dedupeKey` 等字段的写库由渲染层 `store.reclassifyKind` 完成（顺序：先搬盘、后写库）。
   */
  applyReclassify: (input: ReclassifyApplyInput): Promise<ReclassifyOutcomeItem[]> =>
    ipcRenderer.invoke(IPC.applyReclassify, input),

  // ── 2026-10-19 材质大类合并（docs/14 §2.3） ────────────────────
  /**
   * 只读探测：库里是否还有 `贴图/` / `材质预设/` 资产待合并。**零写入**（不建目录）。
   * 启动时主进程也会主动 probe 一次，经 `onMaterialMergeNotice` 推给渲染层。
   */
  detectMaterialMerge: (): Promise<MergeMaterialDetectResult> =>
    ipcRenderer.invoke(IPC.detectMaterialMerge),
  /**
   * 执行材质大类合并（逐资产搬进 `材质/`，重名加 -2，先写 manifest 再动盘）。
   * - 只搬磁盘；**DB 的 folder/relFolder 更新由渲染层在单个事务里做**（本函数返回最终落盘值）
   * - `payload.force=false` 且待迁移数 > 50 → 返回 `needsManual:true`，磁盘零改动
   * - `payload.assets` 传全部资产引用，main 会把 `assetId`/旧 `relFolder` 写进 manifest（回滚凭据）
   */
  mergeMaterial: (payload?: MergeMaterialPayload): Promise<MergeMaterialResult> =>
    ipcRenderer.invoke(IPC.mergeMaterial, payload ?? {}),
  /** 回滚某份 manifest（P2 UI 未做，函数已可用）；只处理已搬移项，绝不覆盖已占用的源路径 */
  rollbackMaterialMerge: (manifestPath: string): Promise<MergeMaterialRollbackResult> =>
    ipcRenderer.invoke(IPC.rollbackMaterialMerge, manifestPath),
  /** 订阅启动探测通知（发现旧大类目录待合并）；返回退订函数 */
  onMaterialMergeNotice: (cb: (info: MergeMaterialDetectResult) => void): (() => void) => {
    const handler = (_: unknown, info: MergeMaterialDetectResult) => cb(info)
    ipcRenderer.on(IPC.materialMergeNotice, handler)
    return () => {
      ipcRenderer.off(IPC.materialMergeNotice, handler)
    }
  },

  // ── 2026-10 装机反馈：截图/本地图片设为封面（任务 3） ─────────────
  /**
   * 把剪贴板/本地图片写进资产文件夹并设为封面的**前半程**：main 侧校验
   * （PNG/JPEG magic bytes + ≤20MB + 资产目录在库内）后落盘
   * `<资产名>.cover.<ext>`，返回 rel 与字节数；失败返回 null。
   * 后半程（coverSource='manual' + 缩略图重生）由渲染层 setCover 完成。
   */
  setCoverImage: (payload: SetCoverImagePayload): Promise<SetCoverImageResult | null> =>
    ipcRenderer.invoke(IPC.setCoverImage, payload),

  // ── 知末封面抓取（docs/24，T-03） ────────────────────────────────
  /**
   * 从知末详情页抓模型主图当封面（**前半程**：主进程抓取 + 落盘
   * `<资产名>.cover.<ext>`，PNG 源保留 PNG）。返回扁平结果：
   * `{ ok:true, rel, size, width, height, sourceHost, watermarked, title }`
   * 或 `{ ok:false, reason }`。
   *
   * 后半程（`cover` / `coverSource='zhimo'` / `files` 合并 / 缩略图重生）由渲染层
   * store 的 `commitCover` 完成 —— 主进程拿不到 IndexedDB。
   * 失败**不抛错**（IPC 表面只有一种形状，渲染层 `if (!r.ok)` 即可）。
   */
  fetchZhimoCover: (payload: FetchZhimoCoverPayload): Promise<FetchZhimoCoverResult> =>
    ipcRenderer.invoke(IPC.fetchZhimoCover, payload),

  /**
   * **只取详情页**拿站方元信息（分类 / 风格 / 版本 / 标题），**绝不下图片、不写盘**。
   *
   * 返回 `{ ok:true, classifyBaseName, style, version, title }`
   * 或 `{ ok:false, reason }`；四个字段为 `null` 是**正常结果**（站方没给），不是失败。
   *
   * 用途：只需要站方分类时**不要**调 `fetchZhimoCover` —— 后者要下到图且 ≥200px
   * 才算成功，图挂了会让已经拿到的分类一起丢。
   * 分类落库前必须查 `shared/zhimoTaxonomyMap.ts` 的 `mapZhimoCategory()`。
   */
  fetchZhimoMeta: (payload: FetchZhimoMetaPayload): Promise<FetchZhimoMetaResult> =>
    ipcRenderer.invoke(IPC.fetchZhimoMeta, payload),

  // ── HDR 预览（0.6.5） ─────────────────────────────────────────────
  /**
   * 准备 HDR 预览（主进程流式解码 + 降采样 + 缓存）。
   *
   * 源图可能有 300MB+、16384×8192 —— 解码**必须在主进程**做，渲染进程只拿
   * ≤4096 宽的产物（否则 `MAX_TEXTURE_SIZE` 爆 + 1.6GB 内存直接崩渲染进程）。
   *
   * @param filePath 源 `.hdr` 绝对路径（`assetFileAbs(asset.folder, file.rel)`）
   * @param targetWidth 目标宽度，只接受 `512 | 2048 | 4096`（其他值主进程夹到最近的，缺省 2048）
   * @returns `{ ok:true, cachedPath, width, height, fromCache }` 或 `{ ok:false, reason }`；
   *          **不抛错**（失败原因写在 `reason` 里，可直接展示给用户）
   */
  prepareHdr: (filePath: string, targetWidth?: number): Promise<HdrPrepareResult> =>
    ipcRenderer.invoke(IPC.hdrPrepare, { path: filePath, targetWidth }),

  /**
   * 订阅 HDR 解码进度。**必须用返回的函数退订**（组件卸载 / 弹窗关闭），
   * 否则 `ipcRenderer.on` 的监听器会随每次打开预览累积泄漏。
   *
   * `ev.path` 用于过滤：多个资产并发准备时只认自己那条，否则进度条串台。
   */
  onHdrProgress: (cb: (ev: HdrProgressEvent) => void): (() => void) => {
    const handler = (_: unknown, ev: HdrProgressEvent) => cb(ev)
    ipcRenderer.on(IPC.hdrProgress, handler)
    return () => {
      ipcRenderer.off(IPC.hdrProgress, handler)
    }
  },

  // ── 2026-10：材质球离屏渲染图落盘（任务 6） ────────────────────
  /**
   * 把渲染出的材质球**透明 PNG**（base64）写进 thumbs 目录，返回缓存文件名
   * （`<assetId>-<槽位hash>.png`，与既有缩略图同格式，故 delete/prune/stats 自动生效）。
   * 透明背景 → 卡片 `bg-canvas` 透出来，深浅主题共用同一个缓存文件。
   * 网格因此只读 `vault://thumb/<name>`，**永不开 WebGL**。失败返回 null。
   *
   * 载荷里的 `params` / `shape` 都参与文件 hash（`shape` 只在非球面时），
   * 由渲染层传**实际渲染的那一份**——主进程复用 shared 的 `ballThumbName`，不另算一套。
   */
  saveBallThumb: (payload: SaveBallThumbPayload): Promise<string | null> =>
    ipcRenderer.invoke(IPC.saveBallThumb, payload),

  // ── 2026-10：尺寸回填（分辨率筛选） ─────────────────────────────
  /**
   * 只读探测一批文件的宽高（主进程读文件头，64KB，不解码整图）。
   *
   * 用途：老库的资产从来没采过 `w/h`（0.6.0 起才在导入时采集），筛选因此"失效"。
   * 渲染层按自己的节奏分批调用，把结果写回 Dexie。
   *
   * @param folder 资产文件夹**绝对路径**（必须在库根内，main 侧越界校验不过返回空数组）
   * @param rels   相对该文件夹的 posix 路径（如 `pbugp_2K_Albedo.jpg`）
   * @returns 读得出尺寸的条目（`rel` 原样回传，调用方按它落位）；
   *          单次最多 200 条，读不出 / 越界的条目**静默省略**（永不 reject）
   */
  probeSizes: (folder: string, rels: string[]): Promise<ProbedImageSize[]> =>
    ipcRenderer.invoke(IPC.probeSizes, folder, rels),

  // ── 2026-10 UI 规范 v0.2：无边框窗口控制（§3.1/§4-2）+ 应用版本 ──
  /** 最小化窗口（send） */
  winMinimize: (): void => {
    ipcRenderer.send(IPC.winMinimize)
  },
  /** 最大化 / 还原切换（send；状态变化经 onMaximizeChange 回推） */
  winMaximizeToggle: (): void => {
    ipcRenderer.send(IPC.winMaximizeToggle)
  },
  /** 关闭窗口（send） */
  winClose: (): void => {
    ipcRenderer.send(IPC.winClose)
  },
  /**
   * 取消**当前进行中的导入批次**（send；fire-and-forget）。
   *
   * 语义（务必别按直觉理解）：**只停止还没开始处理的条目**，正在复制的那几条会
   * 正常做完并照常落库。绝不中途 abort 复制 —— 那会在库里留下「mkdir 占位目录 +
   * 拷了一半的文件」的半成品，比"用户多点一次导入"糟糕得多。
   *
   * 取消后，被叫停的条目会以 `status='cancelled'` 的 `importEvent` 推回来
   * （终态、中性色，与 `skipped` 同档：不是失败，素材没坏）。
   *
   * 返回 `void` 不是疏忽：`send` 没有回执。真实进度看 `onImportEvent`。
   */
  cancelImport: (): void => {
    ipcRenderer.send(IPC.cancelImport)
  },
  /** 订阅最大化状态变化（□ / ❐ 图标切换）；返回退订函数 */
  onMaximizeChange: (cb: (maximized: boolean) => void): (() => void) => {
    const handler = (_: unknown, maximized: boolean) => cb(maximized)
    ipcRenderer.on(IPC.winMaximizedEvent, handler)
    return () => {
      ipcRenderer.off(IPC.winMaximizedEvent, handler)
    }
  },
  // ── 首页自定义背景图（docs/55 §2.1.4，Q-5/Q-6） ──────────────────────
  /**
   * 保存背景图：本地文件复制 / URL 下载到 `<userData>/home-bg/`。
   *
   * **永不 reject**：失败是 `{ ok:false, error }`（中文原因，可直接展示），界面据此
   * 保留旧图、不写坏 `homeBackground.fileName`。运行期零网络 —— 渲染层只读 `bg://`。
   */
  saveHomeBackground: (input: HomeBackgroundSaveInput): Promise<HomeBackgroundSaveResult> =>
    ipcRenderer.invoke(IPC.homeBackgroundSave, input),
  /**
   * 清理一张缓存背景图（替换 / 移除时删旧文件；幂等、永不抛错）。
   * 入参只接受主进程产出的 `<sha256>.<ext>` 文件名，带路径会被主进程守卫拒绝。
   */
  clearHomeBackground: (fileName: string | null): Promise<void> =>
    ipcRenderer.invoke(IPC.homeBackgroundClear, fileName),
  /** 应用版本号（读 package.json version，主进程 app.getVersion()） */
  getAppVersion: (): Promise<string> => ipcRenderer.invoke(IPC.getAppVersion),
  /**
   * 检查 GitHub 最新正式版。
   *
   * @param force true = 绕过主进程 10 分钟缓存（「立即检查」按钮传 true；
   *              启动自动检查传 false，同一会话内重复调用直接拿缓存）
   * @returns `UpdateInfo`；**永远 resolve**（网络 / HTTP / 解析失败写在 `error` 字段）
   */
  checkUpdate: (force?: boolean): Promise<UpdateInfo> =>
    ipcRenderer.invoke(IPC.checkUpdate, force === true),
  /** 用系统默认浏览器打开 http(s) 外链；非法协议 / 打开失败返回 false */
  openExternal: (url: string): Promise<boolean> =>
    ipcRenderer.invoke(IPC.openExternal, url),

  // ── 2026-12 授权系统（v1.4，机器码激活） ─────────────────────────
  /**
   * 授权状态（**运行时快照** = 启动校验结果，含启动心跳的放行/拒绝判定）。
   * 渲染层启动门禁 / 设置页用；返回 `LicenseStateResult`。**永不 reject**。
   * ⚠️ 首次调用会等启动校验跑完（含心跳）；不是每次都现查本地凭证。
   */
  licenseState: (): Promise<LicenseStateResult> => ipcRenderer.invoke(IPC.licenseState),
  /**
   * 激活（**联网**）：输码 → 采指纹 → 后端绑定设备 → 落盘凭证。
   * 入参 `code: string`；返回 `LicenseStateResult`。**永不 reject**（失败在 message 里）。
   */
  licenseActivate: (code: string): Promise<LicenseStateResult> =>
    ipcRenderer.invoke(IPC.licenseActivate, code),
  /**
   * 解绑本机（**联网**）：调后端删设备记录 → 删本地凭证 → 回到未激活。
   * 无入参；返回 `LicenseStateResult`。**永不 reject**。
   */
  licenseUnbind: (): Promise<LicenseStateResult> => ipcRenderer.invoke(IPC.licenseUnbind),
  /**
   * 重新联网验证（重跑启动校验 + 心跳），门禁「联网重试」用。
   * 返回新的 `LicenseStateResult`。**永不 reject**。
   */
  licenseRetry: (): Promise<LicenseStateResult> => ipcRenderer.invoke(IPC.licenseRetry),

  /**
   * 订阅「一个导入批次已结束」（共享通道：知末封面流水线 / 三源交叉验证 /
   * 插件索引快照等后置任务都挂在这里）。fire-and-forget，不阻塞导入。
   * 覆盖 UI 导入与监控目录两条入口。返回退订函数。
   */
  onImportBatchDone: (cb: (ev: ImportBatchDoneEvent) => void): (() => void) => {
    const handler = (_: unknown, ev: ImportBatchDoneEvent) => cb(ev)
    ipcRenderer.on(IPC.importBatchDone, handler)
    return () => {
      ipcRenderer.off(IPC.importBatchDone, handler)
    }
  },

  // ── 2026-10 诊断日志（崩溃取证 + 用户自助导出） ───────────────────
  /**
   * 日志目录 / 文件数 / 总大小（设置·数据与备份 的「诊断日志」区块）。
   * 只统计 `app-YYYY-MM-DD.log`，与清理/导出口径一致。
   */
  logStats: (): Promise<LogStats> => ipcRenderer.invoke(IPC.logStats),
  /**
   * 导出诊断日志：主进程弹保存对话框并把 logs 目录打成 zip。
   * `canceled: true` = 用户取消（UI 不提示失败）；`path: null` 且未取消 = 打包失败。
   */
  exportLogs: (): Promise<LogExportResult> => ipcRenderer.invoke(IPC.logExport),
  /**
   * 转发一条渲染侧日志（**send**，fire-and-forget：日志不该拖慢渲染）。
   * 调用方（渲染入口）负责去重 / 限流：同一消息 10 秒内只记一次、总量 20 条/10 秒。
   */
  reportLog: (payload: RendererLogPayload): void => {
    ipcRenderer.send(IPC.logWrite, payload)
  },

  // ── C 线：库内「最近删除」（docs/20 §4） ─────────────────────────
  //
  // 保留期非 recycle 档才用这几个通道；`recycle` 档继续走上面的 `trashPaths`（旧行为）。
  // 磁盘动作全在主进程；**Dexie 更新由渲染层按返回值照抄写库**（含最终 folder/relFolder）。
  /** 软删：批量移到 `<库根>/.trash/`；返回每项 trashRel / deletedAt / size 与失败清单 */
  softDeleteAssets: (items: TrashSoftDeleteItem[]): Promise<TrashSoftDeleteResult> =>
    ipcRenderer.invoke(IPC.trashSoftDelete, items),
  /** 还原：搬回原路径；`renamed=true` 表示原位置被占、追加了序号（UI 必须提示） */
  restoreAssets: (items: TrashRestoreItem[]): Promise<TrashRestoreResult> =>
    ipcRenderer.invoke(IPC.trashRestore, items),
  /** 彻底删除：指定项 → **系统回收站** */
  purgeAssets: (items: TrashPurgeItem[]): Promise<TrashPurgeResult> =>
    ipcRenderer.invoke(IPC.trashPurge, items),
  /** 清空回收区：全部 → 系统回收站 */
  emptyTrash: (): Promise<TrashPurgeResult> => ipcRenderer.invoke(IPC.trashEmptyAll),
  /** 到期 / 超容量清理（设置页手动触发；启动与 6 小时定时由主进程自己跑） */
  sweepTrash: (opts?: { retentionDays?: number; maxBytes?: number }): Promise<TrashSweepResult> =>
    ipcRenderer.invoke(IPC.trashSweep, opts),

  // ── 插件导出（docs/39 §2.1，写盘侧）──────────────────────────────
  /**
   * 把一份快照记录交给主进程落盘（渲染层无 Node 能力，只能走这条白名单）。
   *
   * 与 `exportIndexBackup` 同形态：内容来自渲染层、落盘由主进程执行。这里**不**弹保存
   * 对话框、不写任意路径 —— 目标只有 `%APPDATA%\idbox\plugin\` 下两个固定文件名。
   *
   * 返回 `false` = 被拒（开关关 / 触发点不在触发集内）。调用方一律 `.catch`：写盘失败
   * 不阻断主流程（§2.3），渲染层不能因为一条快照没落盘而报错给用户。
   */
  reportPluginSnapshot: (payload: PluginSnapshotPayload): Promise<boolean> =>
    ipcRenderer.invoke(IPC.pluginSnapshot, payload),

  /**
   * 导出 SketchUp 插件包（`.rbz`）—— 用户 2026-11-04 拍板：**ID BOX 只导出文件**。
   *
   * 主进程负责：弹保存对话框（默认 `下载/idbox_panel-<版本>.rbz`）→ 打包 → 原子写 →
   * `shell.showItemInFolder` 打开所在文件夹。渲染层只显示结果（路径 / 错误文案）。
   *
   * 前置校验在主进程：`pluginIndexEnabled` 关着时**直接返回错误**，不产出一个"装了也只会
   * 显示『未开导出』"的包。用户取消 → `canceled:true`（界面不应说"失败"）。
   */
  exportPluginRbz: (): Promise<PluginRbzExportResult> => ipcRenderer.invoke(IPC.pluginExportRbz),

  /**
   * 查询 SketchUp 插件联通状态（2026-11-22 用户需求「联通绿点」）。
   *
   * 主进程只读本地 `%APPDATA%\idbox\plugin\manifest.json`（零网络），
   * 返回 `PluginLinkStatus`：`connected:true` 时 SketchUp 卡亮绿点；
   * 任何失败形态都收敛为 `{ connected: false, generatedAt: null }`，**永不 reject**。
   */
  getPluginLinkStatus: (): Promise<PluginLinkStatus> => ipcRenderer.invoke(IPC.pluginLinkStatus),

  // ── SketchUp 插件收件箱（docs/probe/su-export-to-idbox.md · 方案 A）──────
  /**
   * 订阅「收件箱来了一个完整任务」。
   *
   * ⚠️ 派发是 **at-least-once**：主进程在渲染层还没就绪时会每 3 秒重发一次，
   * 直到收到 `ackInboxJob`。消费方**必须按 `job.jobId` 去重**，并在重复到达时
   * 补一次 ack（否则主进程会一直重发到上限）。
   *
   * 返回退订函数（与其它 `on*` 同款）；`store.init()` 里有模块级守卫保证只订阅一次。
   */
  onInboxJob: (cb: (job: InboxJob) => void): (() => void) => {
    const handler = (_: unknown, job: InboxJob) => cb(job)
    ipcRenderer.on(IPC.inboxJob, handler)
    return () => {
      ipcRenderer.off(IPC.inboxJob, handler)
    }
  },
  /**
   * 报告任务已处理完（成功 / 失败都要调）：主进程把任务目录从 `incoming\` 搬到
   * `done\` / `failed\`。幂等 —— 目录已经不在 incoming 时返回 `archivedTo: null`。
   *
   * 失败时请带上**可指导用户动作**的中文 `reason`：它会写进 `failed\<jobId>\error.txt`。
   */
  ackInboxJob: (payload: InboxAckPayload): Promise<InboxAckResult> =>
    ipcRenderer.invoke(IPC.inboxAck, payload),
  /**
   * 「更新」通道：把任务里的 `.skp` 就地覆盖库内同名 `.skp`（原子替换，只碰这一个文件）。
   *
   * 分类 / 渲染参数 / 自定义封面一律不动（用户口径 `docs/48 §7`）——覆盖完成后
   * 渲染层只需 `rescan()` 让 `files` / `size` 跟上磁盘。
   * **不抛错**：失败原因在 `reason` 里，可直接拼进 notice。
   */
  applyInboxUpdate: (payload: InboxApplyUpdatePayload): Promise<InboxApplyUpdateResult> =>
    ipcRenderer.invoke(IPC.inboxApplyUpdate, payload),

  // ── SketchUp 插件「使用记录」回传（插入一次 = 用过一次）─────────────────
  /**
   * 订阅「插件用过一次某个模型」。
   *
   * 语义与 `onInboxJob` **刻意不同**：主进程**没有**重发定时器，文件本身就是队列
   * （不 ack 就不删文件，下次启动会重放）。所以这里是
   * - 进程内至多一次（主进程按 `fileName` 去重）；
   * - 跨启动至少一次（没消费的会被重放）⇒ 消费方仍需按 `fileName` 去重，
   *   并在处理完（成功或失败）后调 `ackInboxUsage`。
   *
   * 返回退订函数（与其它 `on*` 同款）。渲染层必须做能力探测（`typeof !== 'function'`
   * 就跳过），否则旧版 preload 会让 `init()` 直接炸在订阅这一行
   * —— 与 `ensureInboxSubscribed` 同一口径（`store.ts:454-465`）。
   */
  onInboxUsage: (cb: (ev: InboxUsageEvent) => void): (() => void) => {
    const handler = (_: unknown, ev: InboxUsageEvent) => cb(ev)
    ipcRenderer.on(IPC.inboxUsage, handler)
    return () => {
      ipcRenderer.off(IPC.inboxUsage, handler)
    }
  },
  /**
   * 报告一条使用记录已处理。
   *
   * `ok:true` → 主进程删掉 `usage\<fileName>`（幂等）；`ok:false` → 保留文件下次重试。
   * **永不因它抛错而影响主流程**（调用方请自行 `.catch`）：使用统计是附属行为。
   */
  ackInboxUsage: (payload: InboxUsageAckPayload): Promise<InboxUsageAckResult> =>
    ipcRenderer.invoke(IPC.inboxUsageAck, payload),

  // ── 一键打包与素材同步（docs/58 §2.5 · T1 骨架；T2/T3 填实主进程侧）──────
  /** 弹保存对话框定库包落点；返回绝对路径 / null（取消）。 */
  packageExportPick: (): Promise<string | null> => ipcRenderer.invoke(IPC.packageExportPick),
  /** 流式写单文件 zip；**永不 reject**，失败在 `error` 字段。 */
  packageExport: (input: PackageExportInput): Promise<PackageExportResult> =>
    ipcRenderer.invoke(IPC.packageExport, input),
  /**
   * 订阅导出进度（main → renderer）；返回退订函数，组件卸载必须调用。
   * T1 阶段主进程尚无发送方，订阅本身安全（收不到事件而已）。
   */
  onPackageExportProgress: (cb: (ev: PackageExportProgressEvent) => void): (() => void) => {
    const channel = IPC.packageExportProgress
    const handler = (_: unknown, ev: PackageExportProgressEvent) => cb(ev)
    ipcRenderer.on(channel, handler)
    return () => {
      ipcRenderer.off(channel, handler)
    }
  },
  /** 请求取消当前导出（send，fire-and-forget；只置代次计数，在写的那一个正常收尾）。 */
  packageExportCancel: (): void => {
    ipcRenderer.send(IPC.packageExportCancel)
  },
  /** 弹打开对话框选库包；返回绝对路径 / null（取消）。 */
  packageImportPick: (): Promise<string | null> => ipcRenderer.invoke(IPC.packageImportPick),
  /** **只读**验包（不改库、不落盘）；坏包原因在 `reason` 字段。 */
  packageImportInspect: (packagePath: string): Promise<PackageInspectResult> =>
    ipcRenderer.invoke(IPC.packageImportInspect, packagePath),
  /** 白名单提取 + 还原（记录级冲突由 resolutions 裁决）；**永不 reject**。 */
  packageImportApply: (input: PackageImportApplyInput): Promise<PackageImportResult> =>
    ipcRenderer.invoke(IPC.packageImportApply, input),
  /** 订阅导入进度（main → renderer）；返回退订函数。 */
  onPackageImportProgress: (cb: (ev: PackageImportProgressEvent) => void): (() => void) => {
    const channel = IPC.packageImportProgress
    const handler = (_: unknown, ev: PackageImportProgressEvent) => cb(ev)
    ipcRenderer.on(channel, handler)
    return () => {
      ipcRenderer.off(channel, handler)
    }
  },

  // ── DEV 假数据注入（小红书宣传截图专用）──────────────────────────────────
  /**
   * 暂存假资产清单，主进程在退出时落盘到 `<userData>/dev-assets.json`。
   * **能力探测**：生产包不注册该 handler（main 侧按 `IDBOX_DEV_DATA` 守卫），
   * 渲染层调用前必须 `typeof !== 'function'` 判空跳过 —— 与 `ensureThumb`
   * 的守卫（store.ts `ensureMissingThumbs` 头部）同一口径。
   */
  devAssetsSave: (assets: unknown[]): Promise<void> =>
    ipcRenderer.invoke(IPC.devAssetsSave, assets),

  // ── V1.5 T02：F03 / F09 / F04 通道（全部永不 reject，失败在 error 字段）──────
  /** F03：导出选款清单（HTML / CSV / PDF） */
  selectionExportList: (payload: SelectionListExportPayload): Promise<SelectionListExportResult> =>
    ipcRenderer.invoke(IPC.selectionExportList, payload),
  /** F04：按 pinId 汇总本项目已用素材 */
  projectUsedCollect: (payload: ProjectUsedCollectPayload): Promise<ProjectUsedCollectResult> =>
    ipcRenderer.invoke(IPC.projectUsedCollect, payload),
  /** F04：弹保存对话框定本项目包落点 */
  projectUsedExportPick: (payload: ProjectUsedExportPickPayload): Promise<string | null> =>
    ipcRenderer.invoke(IPC.projectUsedExportPick, payload),
  /** F04：流式 ZIP64 打包本项目已用素材 */
  projectUsedExport: (payload: ProjectUsedExportPayload): Promise<ProjectUsedExportResult> =>
    ipcRenderer.invoke(IPC.projectUsedExport, payload),
  /** F04：订阅打包进度；返回退订函数 */
  onProjectUsedExportProgress: (cb: (ev: PackageExportProgressEvent) => void): (() => void) => {
    const handler = (_: unknown, ev: PackageExportProgressEvent) => cb(ev)
    ipcRenderer.on(IPC.projectUsedExportProgress, handler)
    return () => {
      ipcRenderer.off(IPC.projectUsedExportProgress, handler)
    }
  },
  /** F04：取消在途打包 */
  projectUsedExportCancel: (): void => {
    ipcRenderer.send(IPC.projectUsedExportCancel)
  },
  /** F09：从参考图提取主色系 */
  colorExtractFromReference: (payload: ColorExtractReferencePayload): Promise<ColorExtractReferenceResult> =>
    ipcRenderer.invoke(IPC.colorExtractFromReference, payload),
  /** F09：读取主色缓存 */
  colorGetCache: (): Promise<ColorGetCacheResult> => ipcRenderer.invoke(IPC.colorGetCache),
  /** F09：暂停 / 续跑后台主色索引 */
  colorIndexPause: (payload: ColorIndexPausePayload): Promise<{ ok: true; paused: boolean }> =>
    ipcRenderer.invoke(IPC.colorIndexPause, payload),
  /** F09：订阅主色索引进度；返回退订函数 */
  onColorIndexProgress: (cb: (ev: ColorIndexProgressPayload) => void): (() => void) => {
    const handler = (_: unknown, ev: ColorIndexProgressPayload) => cb(ev)
    ipcRenderer.on(IPC.colorIndexProgress, handler)
    return () => {
      ipcRenderer.off(IPC.colorIndexProgress, handler)
    }
  }
}

contextBridge.exposeInMainWorld('modvault', api)

export type ModVaultApi = typeof api
