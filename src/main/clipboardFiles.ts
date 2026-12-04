/**
 * 系统剪贴板里的**文件列表**（CF_HDROP）读写桥（2026-12-02，docs/25 TODO-16）。
 *
 * ## 为什么必须起一个 PowerShell 子进程（这段别"优化"掉）
 *
 * ① `clipboard.writeBuffer('CF_HDROP', buf)` 写进去的是**名为 CF_HDROP 的自定义格式**
 *    （ID ≥ 0xC000），不是 Windows 预定义的 15 号格式。系统 API 与资源管理器都读不到 ——
 *    而它**全程不报错**（写入返回成功、`readBuffer` 也读得回）。这个坑已经实测确认过，
 *    不要再按网上教程试。
 * ② Electron 的 `writeBuffer` **每次调用清空整个剪贴板**：写完 FileDrop 再写
 *    `Preferred DropEffect`，前者立刻消失 ⇒ "复制/剪切标记"两个格式无法用原生一次写入。
 * ③ 唯一可行路径：.NET `DataObject` + 一次 `SetDataObject`（两个格式同时写），
 *    用 `resources/ps/clipboard-files.ps1` 执行。实测 270–570ms。
 *
 * ## 三条运行时纪律
 *
 * - **10 秒超时**：powershell 卡住（杀软扫描 / 系统卡顿）时必须能返回，绝不能让右键菜单
 *   或 Ctrl+V 挂在一次没回来的子进程上；
 * - **失败即降级**：所有失败收口成 `{ok:false}` / `{available:false}`，调用方据此把菜单
 *   置灰并给一句可行动说明，**不抛错、不 reject**；
 * - **用户看人话、日志留真相**（2026-12-03 补）：`error` 字段永远是能直接展示的一句中文，
 *   原始 PowerShell stderr（最多 200 字符）写进 `logWarn`。上一轮一次 ParserError 因为被
 *   吞成「写入系统剪贴板失败」，只能靠手动跑脚本来定位；这条以后所有"外部进程失败"都适用。
 * - **路径走临时 JSON 文件**，不走命令行参数：文件名的中文 / 空格 / 引号在 cmd 参数里
 *   有多层转义，写文件是最稳的（参考实现 `clip-spike/spike2` 用的也是这一招）。
 */
import { execFile } from 'node:child_process'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { logWarn } from './logger'

/** 子进程超时（ms）。选 10s：实测单次 270–570ms，10s 足够容纳 20 倍抖动 */
export const CLIPBOARD_TIMEOUT_MS = 10_000

/** 一次写入的路径上限（与 `FS_BATCH_MAX_ENTRIES` 同口径；剪贴板也不该塞几百个以上） */
export const CLIPBOARD_MAX_PATHS = 500

export type ClipboardEffect = 'copy' | 'cut'

export interface ClipboardFilesSnapshot {
  /** false = 本机拿不到文件剪贴板（没有 PowerShell / 脚本缺失 / 超时）→ 菜单应置灰 */
  available: boolean
  files: string[]
  /** `null` = 没有 `Preferred DropEffect` 标记（按复制处理） */
  effect: ClipboardEffect | null
  /** 失败原因（中文单行，可直接展示）。`available:true` 时为 null */
  error: string | null
}

export type ClipboardWriteResult =
  | { ok: true; count: number; effect: ClipboardEffect }
  | { ok: false; error: string }

/**
 * PowerShell 的**绝对路径**。
 *
 * 不能用裸名 `powershell.exe`：PATH 被精简 / 被第三方改过的机器上会 ENOENT，
 * 而失败表现是"复制没反应"，很难查到根因。
 */
export function powershellExePath(env: NodeJS.ProcessEnv = process.env): string {
  const root = env.SystemRoot ?? env.windir ?? 'C:\\Windows'
  return path.join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')
}

/**
 * 脚本路径：打包态在 `<resources>/ps/`（electron-builder 的 `extraResources`），
 * 开发态回落到仓库里的 `resources/ps/`。
 *
 * 为什么不内联成 `-EncodedCommand`：脚本里有多段注释解释"为什么不能用 writeBuffer"，
 * 内联会让那部分彻底不可读；而 extraResources 只多一行配置。
 */
export function clipboardScriptPath(opts: {
  isPackaged: boolean
  resourcesPath: string
  appPath: string
}): string {
  return opts.isPackaged
    ? path.join(opts.resourcesPath, 'ps', 'clipboard-files.ps1')
    : path.join(opts.appPath, 'resources', 'ps', 'clipboard-files.ps1')
}

/** 依赖注入口（单测替代真实子进程；生产恒用默认实现） */
export interface ClipboardDeps {
  /** 执行 ps1，返回 stdout（失败时抛错） */
  run?: (args: string[], timeoutMs: number) => Promise<string>
  /** 临时目录（写 cfg.json 用）；默认系统临时目录 */
  tempDir?: string
  /** 脚本是否存在（默认真实 stat） */
  scriptExists?: (p: string) => Promise<boolean>
}

/** 默认执行器：execFile + 超时 + windowsHide（不闪黑框） */
function defaultRun(ps1: string): (args: string[], timeoutMs: number) => Promise<string> {
  return (args, timeoutMs) =>
    new Promise<string>((resolve, reject) => {
      execFile(
        powershellExePath(),
        ['-NoProfile', '-NonInteractive', '-STA', '-ExecutionPolicy', 'Bypass', '-File', ps1, ...args],
        { encoding: 'utf8', windowsHide: true, timeout: timeoutMs, maxBuffer: 4 * 1024 * 1024 },
        (err, stdout, stderr) => {
          if (err) {
            // 把 PowerShell 的 stderr 拼进 message：调用方的 catch 会把它写进日志。
            // 没有这一句，一次 ParserError（例如脚本被存成无 BOM 的 UTF-8）就只剩
            // "Command failed" 一行，用户侧只看到「写入系统剪贴板失败」，无从查起。
            const detail = String(stderr ?? '').trim()
            reject(detail.length > 0 ? new Error(`${err.message}\n${detail}`) : err)
          } else resolve(String(stdout ?? ''))
        }
      )
    })
}

/** 把 ps1 的单行 JSON 解析成对象；解析失败返回 null（不抛） */
function parseJsonLine(stdout: string): Record<string, unknown> | null {
  const line = stdout
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.startsWith('{'))
    .pop()
  if (line === undefined) return null
  try {
    return JSON.parse(line) as Record<string, unknown>
  } catch {
    return null
  }
}

/** 路径列表清洗：去空 / 去 NUL / 去重（保序）+ 上限截断 */
export function sanitizeClipboardPaths(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (typeof item !== 'string') continue
    const p = item.trim()
    if (p.length === 0 || p.includes('\0')) continue
    const key = p.toLowerCase() // Windows 大小写不敏感：同一文件不重复写两次
    if (seen.has(key)) continue
    seen.add(key)
    out.push(p)
    if (out.length >= CLIPBOARD_MAX_PATHS) break
  }
  return out
}

/** effect 数值 → 语义（低 2 位；0 / 其它一律按复制） */
export function effectFromFlags(flags: unknown): ClipboardEffect | null {
  if (typeof flags !== 'number' || !Number.isFinite(flags)) return null
  return (Math.trunc(flags) & 2) === 2 ? 'cut' : 'copy'
}

async function fileExists(p: string): Promise<boolean> {
  try {
    await fs.stat(p)
    return true
  } catch {
    return false
  }
}

/**
 * 把一组文件路径写进**系统**剪贴板（资源管理器 / 桌面都能粘出来）。
 *
 * `effect`：`copy` → 1；`cut` → 2（`Preferred DropEffect` = DROPEFFECT_MOVE）。
 *
 * ⚠️ 剪切**只写标记、不删文件**：源文件在"粘贴的那一刻"才由接收方处理（Windows 语义）。
 * 我们作为**发出方**时绝不加任何删除逻辑 —— 那是资源管理器的事（docs/25 P1）。
 */
export async function writeClipboardFiles(
  input: { paths: unknown; effect: ClipboardEffect },
  scriptPath: string,
  deps: ClipboardDeps = {}
): Promise<ClipboardWriteResult> {
  const paths = sanitizeClipboardPaths(input.paths)
  if (paths.length === 0) return { ok: false, error: '没有可复制的文件' }

  const exists = deps.scriptExists ?? fileExists
  if (!(await exists(scriptPath))) {
    return { ok: false, error: '剪贴板组件缺失，请重新安装软件' }
  }

  const tempDir = deps.tempDir ?? os.tmpdir()
  const cfgPath = path.join(tempDir, `idbox-clip-${process.pid}-${Date.now()}.json`)
  const run = deps.run ?? defaultRun(scriptPath)
  try {
    await fs.writeFile(
      cfgPath,
      JSON.stringify({ paths, effect: input.effect === 'cut' ? 2 : 1 }),
      'utf8'
    )
    const stdout = await run(['-Mode', 'write', '-JsonPath', cfgPath], CLIPBOARD_TIMEOUT_MS)
    const parsed = parseJsonLine(stdout)
    if (parsed === null || parsed.ok !== true) {
      // 脚本跑完了但没给出 `{ok:true}`：把它的原话留下来（可能自带 error 字段）
      logWarn('clipboard:write-degraded', {
        detail: (parsed === null ? stdout : JSON.stringify(parsed)).trim().slice(0, 200)
      })
      return { ok: false, error: '写入系统剪贴板失败' }
    }
    return { ok: true, count: paths.length, effect: input.effect }
  } catch (err) {
    // 超时 / 没有 PowerShell / 杀软拦截 / 脚本语法错（PS 5.1 把无 BOM 的 UTF-8 当 ANSI 读）
    // 都走这里：对外仍是那句人话，**日志留真相**（PowerShell stderr 前 200 字符）。
    const message = err instanceof Error ? err.message : String(err)
    logWarn('clipboard:write-failed', { detail: message.trim().slice(0, 200) })
    return {
      ok: false,
      error: /timed? ?out/i.test(message) ? '写入系统剪贴板超时' : '写入系统剪贴板失败'
    }
  } finally {
    await fs.rm(cfgPath, { force: true }).catch(() => undefined)
  }
}

/**
 * 读回系统剪贴板里的文件列表。
 *
 * ⚠️ **不要用 `clipboard.availableFormats()` 判空**：那是 Electron 的视角，
 * 从资源管理器复制的文件列表在它眼里可能根本不存在（自定义格式的老问题）。
 * 唯一可信的判据是 ps1 里的 `ContainsFileDropList()`。
 */
export async function readClipboardFiles(
  scriptPath: string,
  deps: ClipboardDeps = {}
): Promise<ClipboardFilesSnapshot> {
  const exists = deps.scriptExists ?? fileExists
  if (!(await exists(scriptPath))) {
    return { available: false, files: [], effect: null, error: '剪贴板组件缺失，请重新安装软件' }
  }
  const run = deps.run ?? defaultRun(scriptPath)
  try {
    const stdout = await run(['-Mode', 'read'], CLIPBOARD_TIMEOUT_MS)
    const parsed = parseJsonLine(stdout)
    if (parsed === null || parsed.ok !== true) {
      logWarn('clipboard:read-degraded', {
        detail: (parsed === null ? stdout : JSON.stringify(parsed)).trim().slice(0, 200)
      })
      return { available: false, files: [], effect: null, error: '读取系统剪贴板失败' }
    }
    const files = sanitizeClipboardPaths(parsed.files)
    return {
      available: true,
      files,
      effect: files.length === 0 ? null : effectFromFlags(parsed.effect),
      error: null
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err)
    logWarn('clipboard:read-failed', { detail: message.trim().slice(0, 200) })
    return {
      available: false,
      files: [],
      effect: null,
      error: /timed? ?out/i.test(message) ? '读取系统剪贴板超时' : '读取系统剪贴板失败'
    }
  }
}
