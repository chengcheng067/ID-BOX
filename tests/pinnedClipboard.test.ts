/**
 * 复制 / 剪切 / 粘贴（2026-12-02，docs/25 TODO-16）。
 *
 * 三层：
 * 1. 主进程剪贴板桥（`main/clipboardFiles.ts`）：参数、超时降级、路径清洗。
 *    子进程用注入的假 `run`，**不真的起 PowerShell**（单测要能离线跑）。
 * 2. 渲染层纯逻辑（`logic/pinnedClipboard.ts`）：置灰原因、结果文案。
 * 3. 源码/行为守卫：菜单位置、`isTypingTarget` 让路、**禁止 `writeBuffer('CF_HDROP')`**、
 *    剪切跨盘 = 复制 + 源进回收站（而拖拽默认保留源）。
 */
import { describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import {
  CLIPBOARD_MAX_PATHS,
  CLIPBOARD_TIMEOUT_MS,
  clipboardScriptPath,
  effectFromFlags,
  powershellExePath,
  readClipboardFiles,
  sanitizeClipboardPaths,
  writeClipboardFiles
} from '../src/main/clipboardFiles'
import {
  clipboardWriteNotice,
  pasteBlockedReasonOf,
  pasteSummaryText
} from '../src/renderer/logic/pinnedClipboard'
import {
  pinnedBlankMenuItems,
  pinnedEntryMenuItems,
  type PinnedMenuItem
} from '../src/renderer/logic/pinnedBrowser'
import { DEFAULT_PINNED_VIEW_PREFS } from '../src/shared/pinnedViewPrefs'
import type { FsEntry } from '../src/shared/ipc'

const read = (rel: string): string =>
  fs.readFileSync(path.join(process.cwd(), rel), 'utf8').replace(/\r\n/g, '\n')

const SCRIPT = 'C:\\app\\resources\\ps\\clipboard-files.ps1'

/* ── 1. 主进程桥 ──────────────────────────────────────────────────────── */

describe('clipboardFiles：路径与参数', () => {
  it('PowerShell 用**绝对路径**（裸名在精简 PATH 的机器上会 ENOENT）', () => {
    const p = powershellExePath({ SystemRoot: 'C:\\Windows' })
    expect(p.toLowerCase()).toContain('system32')
    expect(p.toLowerCase()).toContain('windowspowershell')
    expect(path.isAbsolute(p)).toBe(true)
  })

  it('脚本路径：打包态走 resourcesPath，开发态回落到仓库 resources/', () => {
    const packed = clipboardScriptPath({ isPackaged: true, resourcesPath: 'R', appPath: 'A' })
    expect(packed).toBe(path.join('R', 'ps', 'clipboard-files.ps1'))
    const dev = clipboardScriptPath({ isPackaged: false, resourcesPath: 'R', appPath: 'A' })
    expect(dev).toBe(path.join('A', 'resources', 'ps', 'clipboard-files.ps1'))
  })

  it('路径清洗：去空 / 去 NUL / 大小写不敏感去重 / 上限', () => {
    expect(sanitizeClipboardPaths(['a.txt', '', '  ', 'A.TXT', 'b\0c', 3, null])).toEqual(['a.txt'])
    const many = Array.from({ length: CLIPBOARD_MAX_PATHS + 20 }, (_, i) => `f${i}.txt`)
    expect(sanitizeClipboardPaths(many)).toHaveLength(CLIPBOARD_MAX_PATHS)
  })

  it('effect 位解析：1=复制、2=剪切、0/缺省=按复制', () => {
    expect(effectFromFlags(1)).toBe('copy')
    expect(effectFromFlags(2)).toBe('cut')
    expect(effectFromFlags(0)).toBe('copy')
    expect(effectFromFlags(undefined)).toBeNull()
  })
})

describe('clipboardFiles：写入与失败降级', () => {
  it('正常写入：临时 cfg 收路径 + effect，返回条数，并清理临时文件', async () => {
    const tempDir = fs.mkdtempSync(path.join(process.cwd(), '.tmp-clip-'))
    try {
      const run = vi.fn(async (args: string[]) => {
        // 断言调用形状：-Mode write + -JsonPath 指向一个真实存在的 cfg
        expect(args[0]).toBe('-Mode')
        expect(args[1]).toBe('write')
        const cfg = JSON.parse(fs.readFileSync(args[3]!, 'utf8')) as {
          paths: string[]
          effect: number
        }
        expect(cfg.paths).toEqual(['C:\\a\\中文 名.txt'])
        expect(cfg.effect).toBe(2)
        return '{"ok":true,"count":1,"effect":2}'
      })
      const res = await writeClipboardFiles(
        { paths: ['C:\\a\\中文 名.txt'], effect: 'cut' },
        SCRIPT,
        { run, tempDir, scriptExists: async () => true }
      )
      expect(res).toEqual({ ok: true, count: 1, effect: 'cut' })
      expect(fs.readdirSync(tempDir)).toEqual([]) // 临时 cfg 已清理
    } finally {
      fs.rmSync(tempDir, { recursive: true, force: true })
    }
  })

  it('脚本缺失 → 不调子进程，直接给可行动的中文单行', async () => {
    const run = vi.fn()
    const res = await writeClipboardFiles({ paths: ['a'], effect: 'copy' }, SCRIPT, {
      run,
      scriptExists: async () => false
    })
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error).toContain('重新安装')
    expect(run).not.toHaveBeenCalled()
  })

  it('超时 → 降级成"超时"而不是把异常抛给调用方', async () => {
    const res = await writeClipboardFiles({ paths: ['a'], effect: 'copy' }, SCRIPT, {
      run: async () => {
        throw new Error('Command failed: kill ENOBUFS timeout')
      },
      tempDir: process.cwd(),
      scriptExists: async () => true
    })
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.error).toContain('超时')
  })

  it('超时预算 10s（td: 写死，别让菜单挂在一个没回来的子进程上）', () => {
    expect(CLIPBOARD_TIMEOUT_MS).toBe(10_000)
  })

  it('没有路径 → 不发子进程', async () => {
    const run = vi.fn()
    const res = await writeClipboardFiles({ paths: [], effect: 'copy' }, SCRIPT, {
      run,
      scriptExists: async () => true
    })
    expect(res.ok).toBe(false)
    expect(run).not.toHaveBeenCalled()
  })

  it('读回：有文件时带 effect；没有文件时 effect=null', async () => {
    const withFiles = await readClipboardFiles(SCRIPT, {
      run: async () => '{"ok":true,"hasFiles":true,"files":["C:\\\\a.txt"],"effect":2}',
      scriptExists: async () => true
    })
    expect(withFiles.available).toBe(true)
    expect(withFiles.files).toEqual(['C:\\a.txt'])
    expect(withFiles.effect).toBe('cut')

    const empty = await readClipboardFiles(SCRIPT, {
      run: async () => '{"ok":true,"hasFiles":false,"files":[],"effect":0}',
      scriptExists: async () => true
    })
    expect(empty.available).toBe(true)
    expect(empty.files).toEqual([])
    expect(empty.effect).toBeNull()
  })

  it('读取失败 → available:false（菜单据此置灰并说明，不当成"空剪贴板"）', async () => {
    const res = await readClipboardFiles(SCRIPT, {
      run: async () => {
        throw new Error('boom')
      },
      scriptExists: async () => true
    })
    expect(res.available).toBe(false)
    expect(res.error).not.toBeNull()
  })

  it('ps1 里读的是 ContainsFileDropList（不能用 availableFormats 判空）', () => {
    const ps1 = read('resources/ps/clipboard-files.ps1')
    expect(ps1).toContain('ContainsFileDropList')
    expect(ps1).toContain('Preferred DropEffect')
    expect(ps1).toContain('SetDataObject')
    // 两个格式必须在同一次 SetDataObject 里写（这正是 Electron 做不到的那一步）。
    // 比的是**代码行**而不是注释：注释里也提到了这个格式名。
    expect(ps1.indexOf(".SetData('Preferred DropEffect'")).toBeLessThan(
      ps1.indexOf('Clipboard]::SetDataObject')
    )
  })
})

/* ── 2. 渲染层纯逻辑 ──────────────────────────────────────────────────── */

describe('粘贴可用性 / 结果文案', () => {
  it('三种置灰原因各不相同（都置灰但不解释 = 用户以为坏了）', () => {
    expect(pasteBlockedReasonOf(null)).toContain('正在读取')
    expect(pasteBlockedReasonOf({ available: false, files: [], effect: null, error: '超时', at: 0 })).toBe('超时')
    expect(pasteBlockedReasonOf({ available: true, files: [], effect: null, error: null, at: 0 })).toContain('没有文件')
    expect(pasteBlockedReasonOf({ available: true, files: ['a'], effect: 'copy', error: null, at: 0 })).toBeNull()
  })

  it('剪切成功必须说清源文件去哪了（跨盘 → 回收站；同盘 → 移走）', () => {
    expect(
      pasteSummaryText({ placed: 3, failed: 0, sameDir: 0, cut: true, moved: 0, trashed: 3 })
    ).toContain('源文件已进回收站')
    expect(
      pasteSummaryText({ placed: 2, failed: 0, sameDir: 0, cut: true, moved: 2, trashed: 0 })
    ).toContain('源文件已移走')
  })

  it('源文件已不存在单独说（与真正的粘贴失败区分，docs/25 P11）', () => {
    const text = pasteSummaryText({
      placed: 2,
      failed: 1,
      sameDir: 0,
      cut: true,
      moved: 0,
      trashed: 0,
      missing: 1
    })
    expect(text).toContain('1 项源文件已不存在')
    expect(text).not.toContain('1 项失败')
  })

  it('复制粘贴不说"移走"；同目录项与失败项单独计数', () => {
    const copyText = pasteSummaryText({ placed: 1, failed: 0, sameDir: 0, cut: false, moved: 0, trashed: 0 })
    expect(copyText).toBe('已粘贴 1 项')
    const mixed = pasteSummaryText({ placed: 2, failed: 1, sameDir: 1, cut: false, moved: 0, trashed: 0 })
    expect(mixed).toContain('1 项已在该文件夹中')
    expect(mixed).toContain('1 项失败')
  })

  it('复制/剪切的提示不同（剪切要让用户知道"还没移走"）', () => {
    expect(clipboardWriteNotice(3, 'copy')).toBe('已复制 3 项')
    expect(clipboardWriteNotice(3, 'cut')).toContain('粘贴后源文件将移走')
  })
})

/* ── 3. 菜单守卫 ─────────────────────────────────────────────────────── */

const entry = (name: string, isDir = false): FsEntry => ({ name, isDir })

/** 取一个可点条目（排除分隔线与子菜单项），便于断言 disabled / title */
function clickable(items: readonly PinnedMenuItem[], label: string): Extract<PinnedMenuItem, { onClick: () => void }> | undefined {
  return items.find(
    (i): i is Extract<PinnedMenuItem, { onClick: () => void }> =>
      i !== 'separator' && 'onClick' in i && i.label === label
  )
}

function labelsOf(items: readonly PinnedMenuItem[]): string[] {
  return items.map((i) => (i === 'separator' ? '─' : i.label))
}

describe('菜单位置（与资源管理器一致）', () => {
  const entryActions = {
    onOpen: () => undefined,
    onOpenInNewTab: () => undefined,
    onOpenWith: () => undefined,
    onReveal: () => undefined,
    onRename: () => undefined,
    onCopyPath: () => undefined,
    // 2026-12-03（docs/69 §4.5）：条目「属性」弹窗
    onProps: () => undefined,
    onCopyFiles: () => undefined,
    onCutFiles: () => undefined,
    onCompress: () => undefined,
    onExtract: () => undefined,
    onDelete: () => undefined
  }

  it('条目菜单：复制 / 剪切 紧跟「打开」那一组，自成一组', () => {
    const labels = labelsOf(pinnedEntryMenuItems([entry('a.txt')], true, entryActions))
    const at = labels.indexOf('复制')
    expect(at).toBeGreaterThan(0)
    expect(labels[at + 1]).toBe('剪切')
    // 它们前面是分隔线（与「在资源管理器中显示」分开），后面也是分隔线
    expect(labels[at - 1]).toBe('─')
    expect(labels[at + 2]).toBe('─')
    // 打开组在前
    expect(labels.indexOf('打开')).toBeLessThan(at)
  })

  it('条目菜单**没有**「粘贴」（否则语义会变成"粘到这个条目里面"）', () => {
    const labels = labelsOf(pinnedEntryMenuItems([entry('a.txt')], true, entryActions))
    expect(labels).not.toContain('粘贴')
  })

  it('空白菜单有「粘贴」；剪贴板为空时置灰 + title 说明', () => {
    const blocked = pinnedBlankMenuItems(DEFAULT_PINNED_VIEW_PREFS, true, {
      onNewFolder: () => undefined,
      onRefresh: () => undefined,
      onPaste: () => undefined,
      pasteBlockedReason: '剪贴板里没有文件',
      onSortKey: () => undefined,
      onSortDir: () => undefined
    })
    const paste = clickable(blocked, '粘贴')
    expect(paste).toBeDefined()
    expect(paste?.disabled).toBe(true)
    expect(paste?.title).toBe('剪贴板里没有文件')

    const ready = pinnedBlankMenuItems(DEFAULT_PINNED_VIEW_PREFS, true, {
      onNewFolder: () => undefined,
      onRefresh: () => undefined,
      onPaste: () => undefined,
      pasteBlockedReason: null,
      onSortKey: () => undefined,
      onSortDir: () => undefined
    })
    expect(clickable(ready, '粘贴')?.disabled).toBeFalsy()
  })
})

/* ── 4. 源码守卫 ─────────────────────────────────────────────────────── */

describe('源码守卫', () => {
  it('**禁止** clipboard.writeBuffer("CF_HDROP")（写成功、读得回、系统读不到）', () => {
    for (const rel of ['src/main/clipboardFiles.ts', 'src/main/index.ts', 'src/preload/index.ts']) {
      // 注释里写"不要用"是允许的（那是给后来人的警告），只禁**真正调用**
      const code = read(rel)
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '')
      expect(code).not.toMatch(/writeBuffer\(\s*['"]CF_HDROP/)
    }
  })

  it('ps1 纳入了 extraResources（否则打包后取不到脚本）', () => {
    const pkg = JSON.parse(read('package.json')) as {
      build: { extraResources: Array<{ from: string; to: string }> }
    }
    expect(pkg.build.extraResources).toContainEqual({ from: 'resources/ps', to: 'ps' })
    expect(fs.existsSync(path.join(process.cwd(), 'resources/ps/clipboard-files.ps1'))).toBe(true)
  })

  it('Ctrl+C / X / V 在 isTypingTarget 之后处理（输入框里不能被抢）', () => {
    const src = read('src/renderer/components/home/PinnedFolderBrowser.tsx')
    const key = src.slice(src.indexOf('const onKey = (e: KeyboardEvent)'), src.indexOf("window.addEventListener('keydown', onKey)"))
    const typing = key.indexOf('isTypingTarget(e.target)')
    const copy = key.indexOf("e.key === 'c'")
    const cut = key.indexOf("e.key === 'x'")
    const paste = key.indexOf("e.key === 'v'")
    expect(typing).toBeGreaterThan(-1)
    expect(copy).toBeGreaterThan(typing)
    expect(cut).toBeGreaterThan(typing)
    expect(paste).toBeGreaterThan(typing)
    // 没选中时 Ctrl+C 不拦（让浏览器/输入框自己处理）
    expect(key.slice(copy, cut)).toContain('st.selected.size === 0')
  })

  it('粘贴走 T02 的复制通道（不新写一套），剪切跨盘用 moveFallback=trash', () => {
    const src = read('src/renderer/components/home/PinnedFolderBrowser.tsx')
    expect(src).toContain('copyIntoPinnedDir(')
    expect(src).toContain("moveFallback: 'trash'")
    // 撤销条：粘贴的逆操作走回收站
    expect(src).toContain('trashPinnedEntries({ pinId, dirRel: relPath')
  })
})

/* ── 5. T04 · 条目菜单「在新标签页打开」（docs/67 §3.1 / §5 T04 ②）────── */

describe('pinnedEntryMenuItems —— 「在新标签页打开」只对单选目录出现', () => {
  const entryActions = {
    onOpen: () => undefined,
    onOpenInNewTab: () => undefined,
    onOpenWith: () => undefined,
    onReveal: () => undefined,
    onRename: () => undefined,
    onCopyPath: () => undefined,
    // 2026-12-03（docs/69 §4.5）：条目「属性」弹窗
    onProps: () => undefined,
    onCopyFiles: () => undefined,
    onCutFiles: () => undefined,
    onCompress: () => undefined,
    onExtract: () => undefined,
    onDelete: () => undefined
  }

  it('单选目录：紧跟「打开」之后（第 2 位）；未到上限可点', () => {
    const items = pinnedEntryMenuItems([entry('子夹', true)], true, {
      ...entryActions,
      onOpenInNewTab: () => undefined
    })
    const labels = labelsOf(items)
    expect(labels[0]).toBe('打开')
    expect(labels[1]).toBe('在新标签页打开')
    const item = clickable(items, '在新标签页打开')
    expect(item).toBeDefined()
    expect(item?.disabled).toBeFalsy()
    expect(item?.title).toBeUndefined()
  })

  it('单选文件 / 多选：不出现（不置灰 —— 出现即意味着"可以点"）', () => {
    const fileMenu = labelsOf(
      pinnedEntryMenuItems([entry('a.txt')], true, {
        ...entryActions,
        onOpenInNewTab: () => undefined
      })
    )
    expect(fileMenu).not.toContain('在新标签页打开')
    const multiMenu = labelsOf(
      pinnedEntryMenuItems([entry('a', true), entry('b', true), entry('c.txt')], true, {
        ...entryActions,
        onOpenInNewTab: () => undefined
      })
    )
    expect(multiMenu).not.toContain('在新标签页打开')
  })

  it('上限置灰 + title；其余项不受影响', () => {
    const items = pinnedEntryMenuItems(
      [entry('子夹', true)],
      true,
      { ...entryActions, onOpenInNewTab: () => undefined },
      { blocked: true }
    )
    const item = clickable(items, '在新标签页打开')
    expect(item).toBeDefined()
    expect(item?.disabled).toBe(true)
    expect(item?.title).toBe('最多 10 个标签，请先关掉一些')
    const open = clickable(items, '打开')
    expect(open?.disabled).toBe(false)
  })
})

/* ── 6. T04 · 条目菜单「属性」（docs/69 §4.5）────────────────────────── */

/**
 * 用户原话：「现在看不到属性也很奇怪」。
 *
 * 素材库那一半的断言在 `tests/contextMenu.test.ts`；这里只管钉选浏览器的条目菜单。
 */
describe('pinnedEntryMenuItems —— 「属性」（docs/69 §4.5）', () => {
  const baseActions = {
    onOpen: () => undefined,
    onOpenInNewTab: () => undefined,
    onOpenWith: () => undefined,
    onReveal: () => undefined,
    onRename: () => undefined,
    onCopyPath: () => undefined,
    // 2026-12-03（docs/69 §4.5）：条目「属性」弹窗
    onProps: () => undefined,
    onCopyFiles: () => undefined,
    onCutFiles: () => undefined,
    onCompress: () => undefined,
    onExtract: () => undefined,
    onDelete: () => undefined
  }

  it('单选：可用、无 title，且紧跟「复制路径」之后（在「压缩」之前）', () => {
    const labels = labelsOf(pinnedEntryMenuItems([entry('a.txt')], true, baseActions))
    expect(labels).toContain('属性')
    expect(labels.indexOf('属性')).toBe(labels.indexOf('复制路径') + 1)
    expect(labels.indexOf('属性')).toBeLessThan(labels.indexOf('压缩'))
    const item = clickable(pinnedEntryMenuItems([entry('a.txt')], true, baseActions), '属性')
    expect(item?.disabled).toBeFalsy()
    expect(item?.title).toBeUndefined()
  })

  it('多选：**置灰 + 给原因**（弹窗一次只服务一个条目，不解释 = 用户以为坏了）', () => {
    const items = pinnedEntryMenuItems(
      [entry('a.txt'), entry('b.txt'), entry('子夹', true)],
      true,
      baseActions
    )
    const item = clickable(items, '属性')
    expect(item).toBeDefined()
    expect(item?.disabled).toBe(true)
    expect(item?.title).toBe('属性仅支持单个条目')
  })

  it('点了走 onProps（不借用 onCopyPath / onReveal —— 三条路互不借用）', () => {
    let props = false
    let copied = false
    const items = pinnedEntryMenuItems([entry('a.txt')], true, {
      ...baseActions,
      onProps: () => {
        props = true
      },
      onCopyPath: () => {
        copied = true
      }
    })
    const item = clickable(items, '属性')
    expect(item).toBeDefined()
    item?.onClick()
    expect(props).toBe(true)
    expect(copied).toBe(false)
  })
})
