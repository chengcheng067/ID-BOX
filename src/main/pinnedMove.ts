/**
 * 钉选目录**内部**的条目移动通道（`fs:moveEntriesInPin`，2026-12 docs/69 §1.4）。
 *
 * 服务的是应用内拖拽的「拖进子文件夹」：把钉选目录里的若干条目移到同 pin 的另一个子目录。
 *
 * ## 为什么不复用 `fs:copyIntoPin`（docs/69 §1.4 的三条理由）
 *
 * 1. **语义**：内移的源和目标都在钉选根内，是目录树内的移动；`copyIntoPin` 的 G3-G12
 *    守卫是为「外部 → 钉选」设计的（库内目标拒 / 库内源拒 / 自嵌套 / 空间预检），
 *    套在内移上要么误拒要么白跑；
 * 2. **性能**：同盘 `rename` 是 O(1) 元数据操作；`copyIntoPin` 走复制 + 删源（或
 *    rename + 回退），对"拖一个文件夹进子夹"这种可能很大的目录浪费 IO；
 * 3. **失败语义**：内移失败的唯一合理原因是"目标已存在同名"或"权限"，
 *    不需要"空间不足回退复制"那一套。
 *
 * ## 守卫链（G-M1 … G-M8，全部收口在 {@link moveEntriesInPin}）
 *
 * - G-M1 `pinId` 白名单（`resolvePinnedRootById` 在 handler 里做，本文件只收**已解析的根**）；
 * - G-M2 `fromDirRel` 过 `resolveWithinPinRoot`（挡 `..` 穿越 / 绝对路径注入 / 盘符切换）；
 * - G-M3 目标目录由本模块**自己拼**（docs/69 §1.4 G3 原文：
 *   `toDirRel = fromDirRel === '' ? name : fromDirRel + '/' + name`），
 *   **绝不接受渲染层拼好的路径**（防注入）；
 *   ⚠️ 这个拼法让目标恒为源的**后代或父目录**（`toEntryName === ''` 时），
 *   因此 docs/69 §1.2 裁定的"当前层列表里的目录都是兄弟、天然无环"在**构造层面**成立：
 *   渲染层传进来的 `toEntryName` 是单段名，拼出来的目标要么是源的直接子夹、
 *   要么是源的父目录，**永远不可能**是源的自身或深层子孙（深层需要多段名，
 *   而 G-M4 的 `validateEntryName` 会拒掉含分隔符的名字）。所以本通道**不需要**
 *   额外的祖先环守卫 —— 加了反而会误伤（曾踩过：把"源 → 自己的直接子夹"这条
 *   最正常的路径全拒了）。
 * - G-M4 `toEntryName` 过 `validateEntryName`（单段、无分隔符）；
 * - G-M5 目标必须**存在且是目录**（不是目录 → 整批拒 `{ok:false, reason:'guard'}`）；
 * - G-M6 `names` 逐条过 `validateEntryName`（非法名进 `failed[]`，不整批失败）；
 * - G-M7 **重名整条拒**（U4 用户拍板：不自动改名，与资源管理器的"替换/跳过"确认相比，
 *   v1.4 先给最保守行为；自动改名登记 v1.5）；
 * - G-M8 逐条 `samePath` 兜底：源与目标解析到同一位置（结构上不可能，但守一道）
 *   → 该条给"条目已经在目标文件夹里"的中文原因，不进成功也不进失败。
 *
 * ## 纪律
 *
 * - **永不 reject**：任何异常都收口成 `{ok:false, reason, error:中文单行}`；
 * - **部分失败不整批失败**：单个条目失败进 `failed[]`（name + 中文单行），其余照常成功；
 * - 错误串**绝不泄露系统英文原文**（`messageOf` 把 code 压成中文，与 `pinnedCopy.ts` 同款）；
 * - 不做半成品清理（`rename` 是原子的，没有"复制了一半"这种中间态）。
 *
 * 单测见 `tests/pinnedMove.test.ts`（真实临时目录 + 注入的 IO 打桩）。
 */
import { existsSync, renameSync, statSync } from 'node:fs'
import path from 'node:path'
import type {
  FsMoveEntriesInPinResult,
  FsMoveFailedItem,
  FsMovedItem
} from '../shared/ipc'
import { resolveWithinPinRoot } from './pinnedDirGuard'
import { validateEntryName } from './archiveOps'
// 批量上限的**唯一定义处**在 pinnedCopy（与 fs:trashEntries / fs:compressEntries 同口径）。
// import 它而不是自己写 500：一个常量两处各写一遍，迟早出现"界面说 500、主进程拒 400"。
import { FS_BATCH_MAX_ENTRIES } from './pinnedCopy'

/** 目标路径长度上限（Windows 未开长路径时 260 含结尾 NUL → 可用 259） */
const MAX_TARGET_PATH_LEN = 259

/**
 * IO 依赖（**只用于测试打桩**，生产恒为真实 fs）。
 *
 * 为什么留这个口子（与 `PinnedCopyDeps` 同款理由）：`EBUSY`（文件被 SketchUp 占用）
 * 与 `EACCES`（只读目录）在单机上没法稳定复现，只能把 `rename` 换成"必然失败"的桩 ——
 * 否则这两条最重要的失败路径永远测不到。
 */
export interface PinnedMoveDeps {
  /** 覆盖 `fs.renameSync`：用来制造占用 / 无权限 / 跨卷失败 */
  rename?: (from: string, to: string) => void
  /** 覆盖 `fs.existsSync`（理论上不需要，留口子与 copy 对齐） */
  exists?: (abs: string) => boolean
}

/** 已经把 `pinId` 解析成绝对根之后、交给实现体的请求（G-M1 已在 handler 完成） */
export interface MoveEntriesInPinRequest {
  /** 钉选根绝对路径（**已过** `resolvePinnedRootById` 白名单） */
  rootAbs: string
  /** 源所在目录（相对钉选根，`''` = 根） */
  fromDirRel: string
  /** 目标子夹名（单段；`''` = 目标就是钉选根） */
  toEntryName: string
  /** 要移动的条目名（单段） */
  names: readonly string[]
}

/**
 * 把错误压成中文单行（与 `pinnedCopy.ts#messageOf` 同款口径，错误串绝不泄露系统原文）。
 */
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
      return '名称已存在'
    case 'ENAMETOOLONG':
      return '路径太长，系统无法处理'
    case 'EXDEV':
      return '不能跨磁盘移动，请先复制到目标位置'
    default:
      return fallback
  }
}

/**
 * `fs:moveEntriesInPin` 的实现体。**永不 reject、永不抛错**（顶层 try/catch 收口）。
 *
 * @param req 已过 G-M1（pin 白名单）的请求
 * @param deps IO 注入（生产不传）
 */
export function moveEntriesInPin(
  req: MoveEntriesInPinRequest,
  deps: PinnedMoveDeps = {}
): FsMoveEntriesInPinResult {
  const rename = deps.rename ?? renameSync
  const exists = deps.exists ?? ((abs: string): boolean => existsSync(abs))

  try {
    const rootAbs = typeof req.rootAbs === 'string' ? req.rootAbs : ''
    const fromDirRel = typeof req.fromDirRel === 'string' ? req.fromDirRel : ''
    const toEntryName = typeof req.toEntryName === 'string' ? req.toEntryName : ''
    const names = Array.isArray(req.names) ? req.names : []

    // 空批次 → invalid（与 fs:trashEntries 的"没有选择要删除的条目"同口径）
    if (names.length === 0) {
      return { ok: false, reason: 'invalid', error: '没有选择要移动的条目' }
    }
    if (names.length > FS_BATCH_MAX_ENTRIES) {
      return {
        ok: false,
        reason: 'invalid',
        error: `一次最多移动 ${FS_BATCH_MAX_ENTRIES} 项，请分批操作`
      }
    }

    // G-M2：源目录必须在钉选根内（逐段 resolve + 大小写不敏感整段前缀校验）
    const fromDir = resolveWithinPinRoot(rootAbs, fromDirRel)
    if (!fromDir.ok) return { ok: false, reason: 'guard', error: fromDir.error }

    // G-M3 + G-M4：目标目录**由本模块自己拼**（不接受渲染层拼好的路径）
    //
    // `toEntryName` 的语义 = 「源目录里的某个**子夹**名」（docs/69 §1.4 G3 原文：
    // `toDirRel = fromDirRel === '' ? name : fromDirRel + '/' + name`）。
    // 渲染层 `decideInternalDrop` 规则 3 的 `into-dir` 目标就是"当前层列表里的某个目录条目"，
    // 它只给名字，路径一律由这里拼 —— 渲染层永远拿不到、也不需要拿到绝对路径。
    let toDirAbs: string
    if (toEntryName === '') {
      // 目标是源目录的父目录 = "从子目录挪回上一层"（合法且常见）
      const parentRel = parentDirRel(fromDirRel)
      const parentDir = resolveWithinPinRoot(rootAbs, parentRel)
      if (!parentDir.ok) return { ok: false, reason: 'guard', error: parentDir.error }
      toDirAbs = parentDir.absPath
    } else {
      const badTarget = validateEntryName(toEntryName)
      if (badTarget !== null) return { ok: false, reason: 'invalid', error: badTarget }
      const toDirRel = joinDirRel(fromDirRel, toEntryName)
      const toDir = resolveWithinPinRoot(rootAbs, toDirRel)
      if (!toDir.ok) return { ok: false, reason: 'guard', error: toDir.error }
      toDirAbs = toDir.absPath
    }

    // G-M5：目标必须存在且是目录（拖到"文件"上时渲染层已判成 reorder，走到这里说明是脏请求）
    if (!exists(toDirAbs)) {
      return { ok: false, reason: 'guard', error: '目标文件夹不存在，可能已被移动或删除' }
    }
    let toStat: ReturnType<typeof statSync>
    try {
      toStat = statSync(toDirAbs)
    } catch {
      return { ok: false, reason: 'guard', error: '无法读取目标文件夹（可能没有权限）' }
    }
    if (!toStat.isDirectory()) {
      return { ok: false, reason: 'guard', error: '目标不是一个文件夹' }
    }

    const placed: FsMovedItem[] = []
    const failed: FsMoveFailedItem[] = []
    let existsCount = 0

    for (const raw of names) {
      const name = typeof raw === 'string' ? raw : ''
      // G-M6：单段名合法（含"不含分隔符"—— 否则可借 `/` 或 `\` 穿越到目标之外）
      const bad = validateEntryName(name)
      if (bad !== null) {
        failed.push({ name, message: bad })
        continue
      }
      const srcAbs = path.join(fromDir.absPath, name)
      const dstAbs = path.join(toDirAbs, name)

      // G-M8：源与目标是同一个位置（从某目录挪到它自己 = 空操作，不进失败也不进成功）
      if (samePath(srcAbs, dstAbs)) {
        failed.push({ name, message: '条目已经在目标文件夹里' })
        continue
      }

      if (!exists(srcAbs)) {
        failed.push({ name, message: '文件不存在或已被移动' })
        continue
      }

      // G-M7：重名**整条拒**（U4）。Windows 的 existsSync 大小写不敏感，
      // 所以 `A.txt` 与 `a.txt` 也判重 —— 这正是资源管理器的行为，符合预期。
      if (exists(dstAbs)) {
        existsCount += 1
        failed.push({ name, message: '名称已存在' })
        continue
      }

      // 路径长度预检（Windows 未开长路径时超 259 会 ENAMETOOLONG；提前给中文原因）
      if (dstAbs.length > MAX_TARGET_PATH_LEN) {
        failed.push({ name, message: '路径太长，系统无法处理' })
        continue
      }

      try {
        rename(srcAbs, dstAbs)
        let isDir = false
        try {
          isDir = statSync(dstAbs).isDirectory()
        } catch {
          isDir = false
        }
        placed.push({ name, renamed: false, isDir })
      } catch (err) {
        failed.push({ name, message: messageOf(err, '移动失败，请重试') })
      }
    }

    return { ok: true, placed, failed, exists: existsCount }
  } catch (err) {
    // 兜底收口：本函数**永不抛**（守卫失败也是返回值，不是异常）
    return { ok: false, reason: 'io', error: messageOf(err, '移动失败，请重试') }
  }
}

/**
 * 两个绝对路径是否指向同一个位置（大小写不敏感 + 规范化后比较）。
 *
 * 用于 G-M8：`fromDirRel` 与 `toEntryName` 拼出来的目标如果正好等于源，
 * 那就是"挪到自己那里"，不是失败也不是成功 —— 单独给一句中文原因。
 */
function samePath(a: string, b: string): boolean {
  try {
    return path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase()
  } catch {
    return false
  }
}

/**
 * `dirRel` 的父目录 `dirRel`（posix 风格，与 `resolveWithinPinRoot` 的入参同口径）。
 *
 * - `''`（根）→ `''`（根的父还是根：钉选根没有"上一层"的概念，
 *   往上挪等于原地不动，由 G-M8 给出"已经在目标文件夹里"的中文原因）；
 * - `'models'` → `''`；`'models/deep'` → `'models'`。
 */
export function parentDirRel(dirRel: string): string {
  const rel = typeof dirRel === 'string' ? dirRel.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '') : ''
  if (rel === '') return ''
  const at = rel.lastIndexOf('/')
  return at <= 0 ? '' : rel.slice(0, at)
}

/**
 * 拼 `dirRel + '/' + name`（`dirRel` 为空串时就是 `name` 本身）。
 * 统一用 `/` 分隔 —— `resolveWithinPinRoot` 内部走 `path.resolve`，Windows 上也认。
 */
function joinDirRel(dirRel: string, name: string): string {
  return dirRel === '' ? name : `${dirRel}/${name}`
}