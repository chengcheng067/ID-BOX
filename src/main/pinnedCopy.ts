/**
 * 钉选目录落点的**独立复制 / 移动通道**（`fs:copyIntoPin`，docs/64 §2.2 R3-R5、
 * docs/65 §1.2 / §6.1）。
 *
 * ## 为什么必须是独立通道，不能复用导入
 *
 * `import:paths` 那条链路会做三件这里绝对不能做的事：
 * ① 解压（用户拖进来的 zip 会被摊开）；② 按类型归档进素材库目录；③ 按
 * `archiveDisposal`（默认 `recycle`）把**用户的源文件送进回收站**。
 * 三者都不会报错，只会在用户回下载目录时发现"我拖进去的包不见了"——
 * 是这个需求里最贵的一类失败。所以本文件**只做"原样搬文件"**，一行都不碰导入管线。
 *
 * ## 纪律
 *
 * - 守卫链 G3-G12 全部收口在 {@link copyIntoPin}（G1 钉选 id 白名单 / G2 `dirRel`
 *   前缀校验在 handler，与既有 `fs:*` 写通道同一段代码）；
 * - 失败收口 `{ok:false, reason, error:中文单行}`，**永不 reject**；单个条目的失败
 *   进 `failed[]`（部分失败不整批失败，与 `fs:trashEntries` 同口径）；
 * - 半成品必须清理：先写 `<名字>.idbox-part`（目录用同款后缀的临时目录），成功才
 *   `rename` 成正名；失败 / 取消时删掉临时产物，**绝不允许"复制了一半"留在用户目录**；
 * - 取消**不回滚**已完成的条目（PRD §3.5：回滚要删用户刚放进来的文件、或把已移走的
 *   再搬回去，反而是第二次风险）。
 *
 * 单测见 `tests/pinnedCopy.test.ts`（真实临时目录 + 注入的 IO 打桩）。
 */
import { access, copyFile, cp, readdir, rename as fsRename, rm, stat } from 'node:fs/promises'
import { constants as fsConstants } from 'node:fs'
import path from 'node:path'
import type {
  FsCopyFailedItem,
  FsCopyIntoPinResult,
  FsCopyProgressEvent,
  FsPlacedItem
} from '../shared/ipc'
import { isWithinRoot } from '../shared/vault'
import { freeBytesOf } from './disk'
import { validateEntryName } from './archiveOps'
import { uniqueExplorerName } from '../shared/explorerName'
import { humanGB } from '../shared/space'

/**
 * 批量写通道的**唯一定义处**（本文件导出；`main/index.ts` 只 import）。
 *
 * 值仍是 500，与 `fs:trashEntries` / `fs:compressEntries` 同口径。迁到这里而不是留在
 * `index.ts`，是因为这条通道的守卫 G10 也要用它 —— 一个常量两处各写一遍，
 * 迟早出现"界面说 500、主进程拒 400"。
 */
export const FS_BATCH_MAX_ENTRIES = 500

/** 半成品后缀（文件与目录共用）。用户目录里出现它 = 上一次异常退出，可安全删除 */
export const PART_SUFFIX = '.idbox-part'

/** 目标路径长度上限（Windows 未开长路径时 260 含结尾 NUL → 可用 259） */
const MAX_TARGET_PATH_LEN = 259

/** 目录体积递归统计的条目上限（超过就放弃预检，交给真实写入去失败） */
const SIZE_SCAN_MAX_ENTRIES = 20_000

/** 批次 id 白名单（与渲染层 `isValidPinnedDropBatchId` 同正则；挡注入 + 防串批次） */
const BATCH_ID_RE = /^[0-9a-f-]{36}$/i

export function isValidCopyBatchId(id: unknown): id is string {
  return typeof id === 'string' && BATCH_ID_RE.test(id)
}

/**
 * 进行中的批次（取消句柄表）。
 *
 * 为什么要表而不是把 cancel 塞进闭包：取消请求从**另一条 IPC** 进来（`fs:cancelCopyBatch`），
 * 它只能拿到 `batchId`。批次结束时必须 `delete`，否则这张表会随会话无限增长。
 */
const running = new Map<string, { cancelled: boolean }>()

/** `fs:cancelCopyBatch` 的实现体：置位即可（条目边界生效；正在写的那条写完再停） */
export function cancelCopyBatch(batchId: unknown): { ok: true } | { ok: false; error: string } {
  if (!isValidCopyBatchId(batchId)) return { ok: false, error: '批次标识不合法' }
  const token = running.get(batchId)
  // 批次已结束 / 已经跑完：幂等成功（用户点了取消但结果条还没消失，不该报错）
  if (token !== undefined) token.cancelled = true
  return { ok: true }
}

/** 测试用：当前进行中的批次数（断言"结束后没有泄漏"） */
export function runningCopyBatchCount(): number {
  return running.size
}

/**
 * IO 依赖（**只用于测试打桩**，生产恒为真实 fs）。
 *
 * 为什么留这个口子：跨盘移动回退（EXDEV）在单机上没法真造一个跨盘场景，
 * 只能把 `rename` 换成"必然失败"的桩 —— 否则这条最重要的降级路径永远测不到。
 */
export interface PinnedCopyDeps {
  rename?: (from: string, to: string) => Promise<void>
  /** 覆盖 `copyFile`：用来制造"复制中途失败"，验证半成品清理 */
  copyFile?: (from: string, to: string, mode?: number) => Promise<void>
  freeBytes?: (dir: string) => Promise<number | null>
  /**
   * 把源文件送进**回收站**（只有剪贴板「剪切」跨盘时才用到）。返回 true = 已进回收站。
   *
   * 为什么做成注入而不是本模块直接 import trash：主进程的回收站策略是
   * `{preferred: shell.trashItem, fallback: trash 包}`（见 `main/trash.ts`），
   * 由 handler 注入 —— 本模块保持"只依赖 node:fs"的可测性。
   */
  trashSource?: (src: string) => Promise<boolean>
}

export interface CopyIntoPinRequest {
  batchId: string
  /** 目标目录绝对路径（**已过** G1 钉选白名单 + G2 `dirRel` 前缀校验） */
  targetDirAbs: string
  /** 源文件 / 目录绝对路径（渲染层给，不可信：逐条过 G5-G9） */
  sources: readonly string[]
  mode: 'copy' | 'move'
  /**
   * 只在 `mode === 'move'` 且 `rename` 失败（跨盘 / 占用 / 只读）时生效：
   *
   * - `'copy'`（默认）= 回退复制、**源文件保留** —— 这是拖拽 Shift 的语义（docs/64 决策 2）；
   * - `'trash'` = 复制 + 把源文件送进**系统回收站** —— 这是剪贴板「剪切」的语义
   *   （docs/25 TODO-16 定案 A：「剪切必须搬走源，但走回收站而不是让它消失」）。
   *
   * ⚠️ 两者**不能互相套用**：拖拽手势本身没说"我要搬走"，保守保留源是对的；
   * 用户按了「剪切」已经是显式的移动意图，不搬走 = 没执行指令。
   */
  moveFallback?: 'copy' | 'trash'
  /** 库根（G3 目标在库内 / G6 源在库内 的判据；空串 = 没有库，等于不设这道限制） */
  libraryDir: string
  onProgress?: (ev: FsCopyProgressEvent) => void
}

/** 该名字是否是本模块产生的半成品（清理 / 排查用；也供列表过滤隐藏它们） */
export function isPartFileName(name: string): boolean {
  return name.endsWith(PART_SUFFIX)
}

/** 单条源的大小（文件 = st.size；目录 = 递归求和，超上限返回 null = 未知） */
async function sourceSizeOf(abs: string, budget = { left: SIZE_SCAN_MAX_ENTRIES }): Promise<number | null> {
  let st
  try {
    st = await stat(abs)
  } catch {
    return null
  }
  if (st.isFile()) return st.size
  if (!st.isDirectory()) return 0
  let total = 0
  let names: string[]
  try {
    names = await readdir(abs)
  } catch {
    return null
  }
  for (const name of names) {
    budget.left -= 1
    // 超预算就放弃：宁可漏做空间预检（真写满了会逐条失败并清理半成品），
    // 也不要把一次 drop 卡在遍历几十万文件上
    if (budget.left <= 0) return null
    const sub = await sourceSizeOf(path.join(abs, name), budget)
    if (sub === null) return null
    total += sub
  }
  return total
}

/** 目录是否可写（G4）。用 `W_OK` 探测比 try 一次写入便宜，也不会留下痕迹 */
async function ensureWritableDir(dir: string): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    const st = await stat(dir)
    if (!st.isDirectory()) return { ok: false, error: '目标不是文件夹' }
  } catch {
    return { ok: false, error: '目标文件夹不存在或已被移动' }
  }
  try {
    await access(dir, fsConstants.W_OK)
    return { ok: true }
  } catch {
    return { ok: false, error: '目标文件夹没有写入权限' }
  }
}

/** 把错误压成中文单行（系统英文串只进日志，不给用户看） */
function messageOf(err: unknown, fallback: string): string {
  const code = (err as { code?: string } | null)?.code
  switch (code) {
    case 'EACCES':
    case 'EPERM':
      return '没有权限访问该文件'
    case 'EBUSY':
      return '文件正被其他程序占用'
    case 'ENOSPC':
      return '磁盘空间不足'
    case 'ENOENT':
      return '文件不存在或已被移动'
    case 'EEXIST':
      return '目标位置已存在同名文件'
    case 'ENAMETOOLONG':
      return '路径太长，系统无法处理'
    default:
      return fallback
  }
}

/** 递归删除半成品（失败静默：清理失败不该盖掉真正的错误原因） */
async function cleanupPart(abs: string): Promise<void> {
  try {
    await rm(abs, { recursive: true, force: true })
  } catch {
    /* 半成品残留：下次同名复制会被 `(2)` 规避，不至于污染；不覆盖真实错误 */
  }
}

/** 复制一个条目到 `finalAbs`（先写 `.idbox-part` 再改名，失败清理） */
async function copyOne(
  src: string,
  finalAbs: string,
  isDir: boolean,
  deps: PinnedCopyDeps
): Promise<{ ok: true } | { ok: false; error: string }> {
  const partAbs = `${finalAbs}${PART_SUFFIX}`
  try {
    // 上一个异常退出的残留：先清掉，否则 cp/rename 会撞名
    await cleanupPart(partAbs)
    if (isDir) {
      // `cp` 保留目录结构与属性；不展开符号链接（`dereference:false` 是默认值）
      await cp(src, partAbs, { recursive: true, force: true, errorOnExist: false })
    } else {
      await (deps.copyFile ?? copyFile)(src, partAbs, fsConstants.COPYFILE_EXCL)
    }
    await fsRename(partAbs, finalAbs)
    return { ok: true }
  } catch (err) {
    await cleanupPart(partAbs)
    return { ok: false, error: messageOf(err, '复制失败') }
  }
}

/** 移动一个条目：只做同盘 `rename`；失败由调用方决定是否回退复制 */
async function moveOne(
  src: string,
  finalAbs: string,
  deps: PinnedCopyDeps
): Promise<{ ok: true } | { ok: false; retryable: boolean; error: string }> {
  const rename = deps.rename ?? fsRename
  try {
    await rename(src, finalAbs)
    return { ok: true }
  } catch (err) {
    const code = (err as { code?: string } | null)?.code
    // EXDEV = 跨盘；EPERM/EBUSY/EACCES = 占用 / 只读 / 无权限；ENOTEMPTY = 目标已存在目录
    const retryable =
      code === 'EXDEV' || code === 'EPERM' || code === 'EBUSY' || code === 'EACCES' || code === 'ENOTEMPTY'
    return { ok: false, retryable, error: messageOf(err, '移动失败') }
  }
}

/**
 * `fs:copyIntoPin` 的实现体：守卫链 G3-G12 + 逐条目复制 / 移动 + 进度 + 取消。
 *
 * 条目级顺序（每一条都独立，互不影响）：
 * 1. G5 源存在且是常规文件 / 目录；G8 源名单段合法；G6 源不在库内；G7 源不是目标自己
 *    或目标的祖先（防自嵌套无限复制）；
 * 2. 同目录自投放 → 记进 `sameDir`，不做任何动作（PRD §3.5）；
 * 3. 取一个不冲突的名字（G12 `uniqueExplorerName`，` (2)` 语义，**永不覆盖**）；
 * 4. 复制：`.idbox-part` → rename；移动：先 `rename`，失败且可回退 → 降级复制
 *    （`modeFallback:true`），**源文件保留**（跨盘绝不 `cp + rm`）。
 */
export async function copyIntoPin(
  req: CopyIntoPinRequest,
  deps: PinnedCopyDeps = {}
): Promise<FsCopyIntoPinResult> {
  const { batchId, targetDirAbs, sources, mode, libraryDir, onProgress, moveFallback = 'copy' } = req

  if (!isValidCopyBatchId(batchId)) {
    return { ok: false, reason: 'invalid', error: '批次标识不合法' }
  }
  if (!Array.isArray(sources)) {
    return { ok: false, reason: 'invalid', error: '没有要放入的文件' }
  }

  // ── G3 目标不在库内（R10 的第二道；handler 的 pin 白名单挡不住"用户把库目录钉选"）──
  if (libraryDir && isWithinRoot(libraryDir, targetDirAbs, path.sep)) {
    return {
      ok: false,
      reason: 'guard',
      error: '这是素材库自己的目录，不能直接放文件。素材请拖到窗口里或用导入，项目文件请放进项目文件夹'
    }
  }
  // ── G10 批量上限（整批拒，不是逐条）──
  if (sources.length === 0) {
    return { ok: false, reason: 'invalid', error: '没有要放入的文件' }
  }
  if (sources.length > FS_BATCH_MAX_ENTRIES) {
    return {
      ok: false,
      reason: 'too-many',
      error: `一次最多处理 ${FS_BATCH_MAX_ENTRIES} 项，请分批放入`
    }
  }
  // ── G4 目标存在、是目录、可写 ──
  const writable = await ensureWritableDir(targetDirAbs)
  if (!writable.ok) return { ok: false, reason: 'io', error: writable.error }

  // 一次 readdir 拿全部已占用名字：每个文件都 readdir 一遍会把 500 条变成 500 次系统调用
  let taken: string[] = []
  try {
    taken = await readdir(targetDirAbs)
  } catch {
    taken = []
  }
  // 半成品不算"占用"：它们是上次残留，`cp` 前会先清掉，不该把用户的名字挤成 (2)
  const takenNames = new Set(taken.filter((n) => !isPartFileName(n)))

  // ── G11 空间预检（**仅复制模式**）──
  // 移动是 `rename`，不占新空间；照抄复制的预检会让"磁盘满了"时连一次纯改名都做不成
  // —— 那是个很容易写出来的假拒绝（docs/65 §3.5 明写）。
  if (mode === 'copy') {
    const free = await (deps.freeBytes ?? freeBytesOf)(targetDirAbs)
    if (free !== null) {
      let need = 0
      let unknown = false
      for (const src of sources) {
        const size = await sourceSizeOf(src)
        if (size === null) {
          unknown = true
          break
        }
        need += size
      }
      if (!unknown && need > free) {
        return {
          ok: false,
          reason: 'no-space',
          error: `空间不足：还可放 ${humanGB(free)}，这次需要 ${humanGB(need)}`
        }
      }
    }
  }

  const token = { cancelled: false }
  running.set(batchId, token)

  const placed: FsPlacedItem[] = []
  const failed: FsCopyFailedItem[] = []
  const sameDir: string[] = []
  let copied = 0
  let moved = 0

  try {
    for (let i = 0; i < sources.length; i += 1) {
      // 取消只在**条目边界**生效：正在写的这一条写完再停（写完就 rename 成正名，
      // 不会留下半个文件）。已完成的条目一律保留（PRD §3.5）。
      if (token.cancelled) break
      const src = sources[i]!
      const sourceName = path.basename(src)
      onProgress?.({ batchId, done: i, total: sources.length, currentName: sourceName })

      // ── G5 源必须存在且是常规文件 / 目录 ──
      let st
      try {
        st = await stat(src)
      } catch {
        failed.push({ sourceName, message: '文件不存在或已被移动' })
        continue
      }
      const isDir = st.isDirectory()
      if (!isDir && !st.isFile()) {
        failed.push({ sourceName, message: '不支持这种类型的条目' })
        continue
      }
      // ── G8 单段名合法（源名会成为目标名；非法字符 / 保留设备名一律拒）──
      const badName = validateEntryName(sourceName)
      if (badName !== null) {
        failed.push({ sourceName, message: badName })
        continue
      }
      // ── G6 源不在库内：库内卡片拖出到钉选目录 = 用户想拖去建模软件，拖错了地方 ──
      if (libraryDir && isWithinRoot(libraryDir, src, path.sep)) {
        failed.push({ sourceName, message: '库内素材请拖到建模软件（不能放进项目文件夹）' })
        continue
      }
      // ── G7 源不是目标目录本身 / 它的祖先（否则会无限嵌套复制自己）──
      if (isWithinRoot(src, targetDirAbs, path.sep)) {
        failed.push({ sourceName, message: '不能把文件夹放进它自己里面' })
        continue
      }
      // ── 同目录自投放：复制会造出无意义的 `名字 (2)`，移动是空操作 ──
      // 大小写规则跟 `isWithinRoot` 一致：只有 Windows（sep = `\`）才按大小写不敏感比较，
      // 否则 `E:\A` 与 `E:\a` 会被当成"已在目标目录里"，用户拖了却没反应。
      const srcParent = path.resolve(path.dirname(src))
      const targetAbs = path.resolve(targetDirAbs)
      const keyboardicallySame =
        srcParent === targetAbs ||
        (path.sep === '\\' && srcParent.toLowerCase() === targetAbs.toLowerCase())
      if (keyboardicallySame) {
        sameDir.push(sourceName)
        continue
      }

      // ── G12 命名（` (2)` 递增，永不覆盖；同一个批次内也要累计，否则两条同名源会撞车）──
      const finalName = uniqueExplorerName(
        ...splitForUnique(sourceName),
        takenNames
      )
      const finalAbs = path.join(targetDirAbs, finalName)
      // ── G9 目标路径长度（未开长路径时 260 含 NUL）──
      if (finalAbs.length > MAX_TARGET_PATH_LEN) {
        failed.push({ sourceName, message: '路径太长，系统无法处理' })
        continue
      }

      let fellBack = false
      /** 剪切跨盘时源是否真的进了回收站（false = 回收站失败，源仍在，文案必须说清） */
      let sourceTrashed = false
      if (mode === 'move') {
        const res = await moveOne(src, finalAbs, deps)
        if (res.ok) {
          moved += 1
        } else if (res.retryable) {
          // 跨盘 / 占用 / 只读 → 回退复制。**源文件怎么处理由调用方语义决定**：
          // - 拖拽 Shift（默认 'copy'）：源**保留** —— 绝不 `cp + rm`，删源不可逆
          //   （`layout.ts:230` 同一裁定）；
          // - 剪贴板剪切（'trash'）：复制成功后把源**送进回收站**（docs/25 定案 A：
          //   「剪切必须搬走源，但走回收站而不是让它消失」）。这里绝不 `unlink`。
          const copyRes = await copyOne(src, finalAbs, isDir, deps)
          if (!copyRes.ok) {
            failed.push({ sourceName, message: copyRes.error })
            continue
          }
          fellBack = true
          copied += 1
          if (moveFallback === 'trash' && deps.trashSource !== undefined) {
            sourceTrashed = await deps.trashSource(src)
          }
        } else {
          failed.push({ sourceName, message: res.error })
          continue
        }
      } else {
        const copyRes = await copyOne(src, finalAbs, isDir, deps)
        if (!copyRes.ok) {
          failed.push({ sourceName, message: copyRes.error })
          continue
        }
        copied += 1
      }

      takenNames.add(finalName)
      placed.push({
        sourceName,
        name: finalName,
        renamed: finalName !== sourceName,
        isDir,
        modeFallback: fellBack,
        ...(sourceTrashed ? { sourceTrashed: true } : {}),
        ...(isDir ? {} : { size: st.size })
      })
    }
    // 收尾事件：`done` 必须是**真正处理过**的条目数，不能硬写 total ——
    // 取消 / 中途 break 之后还报 N/N，界面上的进度条会"假装跑完了"。
    onProgress?.({
      batchId,
      done: placed.length + failed.length + sameDir.length,
      total: sources.length,
      currentName: ''
    })
  } finally {
    // 无论怎么结束都要摘掉：这张表连着内存与"下一批次是否被误取消"
    running.delete(batchId)
  }

  return {
    ok: true,
    batchId,
    placed,
    failed,
    sameDir,
    cancelled: token.cancelled,
    copied,
    moved
  }
}

/** `效果图.jpg` → ['效果图', '.jpg']（`uniqueExplorerName` 的形状） */
function splitForUnique(name: string): [string, string] {
  const at = name.lastIndexOf('.')
  if (at <= 0) return [name, '']
  return [name.slice(0, at), name.slice(at)]
}
