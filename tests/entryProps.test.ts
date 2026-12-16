/**
 * `fs:entryProps`（2026-12 docs/69 §4.3，取舍 D9）的契约守卫。
 *
 * ## 为什么这个文件主要是**源码守卫**而不是行为单测
 *
 * handler 住在 `src/main/index.ts` 里，那个文件 import 了 electron / 一堆主进程模块，
 * 在 vitest 的 node 环境里跑不起来（与 `mainRobustness.test.ts` / `pluginExport.test.ts`
 * 同样的处境）。所以这里用仓库既有的套路：`readFileSync` + 正则钉死**接线形状**，
 * 再把其中**可纯函数化**的部分（扩展名分流 / 守卫链 / 读头探测）单独测。
 *
 * ## 钉死的四件事（docs/69 T02 验收口径）
 *
 * 1. **接线**：`ipcMain.handle(IPC.fsEntryProps, …)` 存在，且走 `resolvePinnedRootById`
 *    + `resolveEntryPath` 双守卫（与 `fs:entryThumb` 同款）；
 * 2. **preload 暴露**：`entryProps` 在 `src/preload/index.ts` 的白名单里；
 * 3. **图片才读头**：只有 `IMAGE_FILE_EXTS` 才调 `readHeadForSize`（`.skp` / `.zip`
 *    连 IO 都不做，避免白读几百 MB）；目录**永不**探测尺寸；
 * 4. **静默降级**：读不出尺寸就省略 `width`/`height`，绝不因此让整次调用失败。
 *
 * ⚠️ `absPath` 纪律（docs/69 §8.2）也在这里钉一道：主进程给绝对路径是**必须的**
 * （弹窗要展示 + 「复制路径」按钮），但渲染层不得把它存进 store —— 那属于
 * 渲染层工程师的地盘，本文件只保证主进程这一侧没有提前泄漏。
 */
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { isImageFileExt, IMAGE_FILE_EXTS } from '../src/shared/imageExts'
import { imageSizeOfExt } from '../src/shared/imageSize'
import { resolveEntryPath } from '../src/main/archiveOps'
import { readHeadForSize, type HeadReader } from '../src/main/probeSizes'

/**
 * 去掉注释后的源码（注释里提到 `ipcMain.handle` 不算接线）。
 *
 * ⚠️ 还要把换行压掉：本仓库的 handler 都是 `ipcMain.handle(\n  IPC.xxx,\n  …)`
 * 的多行写法。压缩后形态**不统一**（`ipcMain.handle( IPC.x` 带空格 /
 * `ipcMain.on(IPC.x` 不带 / preload 的 `entryProps: (input…` 也不带），
 * 所以下面的断言一律只钉**通道常量名 / 方法名**，不写完整调用串 ——
 * 钉完整串等于在钉格式，改个换行就红。
 */
function stripComments(src: string): string {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/\s+/g, ' ')
}

const MAIN = stripComments(
  readFileSync(new URL('../src/main/index.ts', import.meta.url), 'utf-8')
)
const PRELOAD = stripComments(
  readFileSync(new URL('../src/preload/index.ts', import.meta.url), 'utf-8')
)

/** 从主进程源码里切出某个 handler 的回调体（按通道常量名定位，往后 N 字符） */
function handlerBody(src: string, channelConst: string, span = 2500): string {
  const at = src.indexOf(`IPC.${channelConst}`)
  expect(at, `IPC.${channelConst} 不在源码里`).toBeGreaterThan(0)
  return src.slice(at, at + span)
}

/* ────────────────────────────────────────────────────────────────────────────
 * 1. 接线守卫（源码正则）
 * ──────────────────────────────────────────────────────────────────────────── */

describe('fs:entryProps · 主进程接线', () => {
  it('handler 存在，且走 resolvePinnedRootById（id 白名单）', () => {
    expect(MAIN).toContain('IPC.fsEntryProps')
    const body = handlerBody(MAIN, 'fsEntryProps')
    expect(body).toContain('resolvePinnedRootById')
  })

  it('走双守卫：resolvePinnedRootById + resolveEntryPath（逐段 + 单段名）', () => {
    const body = handlerBody(MAIN, 'fsEntryProps')
    expect(body).toContain('resolvePinnedRootById')
    expect(body).toContain('resolveEntryPath')
  })

  it('守卫失败返回 { ok:false, error }（中文单行），**不抛**', () => {
    const body = handlerBody(MAIN, 'fsEntryProps')
    // 失败形状：ok:false + error（不是 reject、不是 throw）
    expect(body).toMatch(/ok: false/)
    expect(body).toContain('error:')
    // 全程 try/catch 兜底（docs/69 §8.1 纪律 3：IPC 永不 reject）
    expect(body).toContain('try {')
    expect(body).toContain('} catch')
  })

  it('statSync 拿属性；birthtime 只在 > 0 时给（非 NTFS 可能是 0）', () => {
    const body = handlerBody(MAIN, 'fsEntryProps')
    expect(body).toContain('statSync')
    expect(body).toContain('birthtimeMs')
    // 必须有 `> 0` 的判定，否则网络盘 / FAT32 上会显示 1970 年
    expect(body).toMatch(/birthtimeMs > 0/)
  })

  it('目录不探测尺寸（目录没有"像素尺寸"这个概念）', () => {
    const body = handlerBody(MAIN, 'fsEntryProps')
    // readHeadForSize 必须在 `if (!isDir)` 分支内
    const sizeProbe = body.indexOf('readHeadForSize')
    const notDir = body.indexOf('if (!isDir)')
    expect(sizeProbe, 'readHeadForSize 不在 handler 里').toBeGreaterThan(0)
    expect(notDir, 'if (!isDir) 不在 handler 里').toBeGreaterThan(0)
    expect(sizeProbe).toBeGreaterThan(notDir)
  })

  it('图片类才读头（isImageFileExt 分流，.skp/.zip 连 IO 都不做）', () => {
    const body = handlerBody(MAIN, 'fsEntryProps')
    expect(body).toContain('isImageFileExt')
    expect(body).toContain('readHeadForSize')
  })
})

describe('fs:entryProps · preload 暴露', () => {
  it('白名单里有 entryProps，且走 ipcRenderer.invoke', () => {
    expect(PRELOAD).toContain('entryProps:')
    expect(PRELOAD).toContain('ipcRenderer.invoke(IPC.fsEntryProps')
  })
})

describe('drag:startPin · 接线守卫（同批新增的第三条通道）', () => {
  it('是 ipcMain.on（同步手势），不是 handle', () => {
    expect(MAIN).toContain('ipcMain.on(IPC.dragStartPin')
    expect(MAIN).not.toContain('handle(IPC.dragStartPin')
  })

  it('崩溃取证埋点前后各一条 + 同步冲刷（docs/69 §3.2）', () => {
    const body = handlerBody(MAIN, 'dragStartPin', 3500)
    expect(body).toContain("logInfo('drag:startPin'")
    expect(body).toContain("logInfo('drag:startPin:returned'")
    // 只有 ① 没有 ② = 崩在 native 内部；同步冲刷是取证的前提
    expect(body).toContain('flushLogsSync()')
  })

  it('图标三级降级（guardDragIconPath），且 native 层 throw 也被吞掉', () => {
    const body = handlerBody(MAIN, 'dragStartPin', 3500)
    expect(body).toContain('guardDragIconPath')
    expect(body).toContain('event.sender.startDrag')
    expect(body).toContain('} catch')
  })

  it('preload 暴露 dragStartPin（send，不是 invoke）', () => {
    expect(PRELOAD).toContain('dragStartPin:')
    expect(PRELOAD).toContain('ipcRenderer.send(IPC.dragStartPin')
  })
})

describe('fs:moveEntriesInPin · 接线守卫', () => {
  it('handle 存在 + 走 resolvePinnedRootById + 委托给 main/pinnedMove', () => {
    expect(MAIN).toContain('IPC.fsMoveEntriesInPin')
    const body = handlerBody(MAIN, 'fsMoveEntriesInPin', 1800)
    expect(body).toContain('resolvePinnedRootById')
    expect(body).toContain('moveEntriesInPin')
  })

  it('preload 暴露 moveEntriesInPin（invoke）', () => {
    expect(PRELOAD).toContain('moveEntriesInPin:')
    expect(PRELOAD).toContain('ipcRenderer.invoke(IPC.fsMoveEntriesInPin')
  })
})

/* ────────────────────────────────────────────────────────────────────────────
 * 2. 可扩展的纯函数部分：扩展名分流（决定"要不要读头"）
 * ──────────────────────────────────────────────────────────────────────────── */

describe('isImageFileExt · 属性弹窗的读头分流', () => {
  it('IMAGE_FILE_EXTS 覆盖 docs/69 §4.2 列出的图片类型', () => {
    for (const ext of ['jpg', 'jpeg', 'png', 'webp', 'bmp', 'tif', 'tiff', 'gif']) {
      expect(IMAGE_FILE_EXTS.has(ext), ext).toBe(true)
    }
  })

  it('**非图片**一律 false（.skp / .zip / .hdr 不读头，避免白读几百 MB）', () => {
    for (const ext of ['skp', 'zip', 'rar', '7z', 'hdr', 'exr', 'pngtxt', '']) {
      expect(isImageFileExt(ext), ext).toBe(false)
    }
  })

  it('大小写 / 前导点都归一化（`path.extname` 给的是 `.PNG`）', () => {
    expect(isImageFileExt('.PNG')).toBe(true)
    expect(isImageFileExt('JpEg')).toBe(true)
    expect(isImageFileExt('.SkP')).toBe(false)
  })
})

/* ────────────────────────────────────────────────────────────────────────────
 * 3. 读头探测（注入打桩：精确断言"读了几次、读了多少字节"）
 * ──────────────────────────────────────────────────────────────────────────── */

/**
 * 最小合法 PNG 头（IHDR 在固定偏移：width @16、height @20，大端）。
 *
 * ⚠️ `Uint8Array` 没有 `.write()`（那是 Node `Buffer` 的方法），所以逐字节写 ASCII。
 */
function pngHead(w: number, h: number): Uint8Array {
  const buf = new Uint8Array(64)
  // PNG signature
  const sig = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
  sig.forEach((b, i) => {
    buf[i] = b
  })
  // IHDR 的类型码（块长度字段 0..4 对解析无关，`pngSize` 只看 12..16 的 'IHDR'）
  for (let i = 0; i < 4; i += 1) buf[12 + i] = 'IHDR'.charCodeAt(i)
  // width / height（大端 u32）
  buf[16] = (w >>> 24) & 0xff
  buf[17] = (w >>> 16) & 0xff
  buf[18] = (w >>> 8) & 0xff
  buf[19] = w & 0xff
  buf[20] = (h >>> 24) & 0xff
  buf[21] = (h >>> 16) & 0xff
  buf[22] = (h >>> 8) & 0xff
  buf[23] = h & 0xff
  return buf
}

describe('readHeadForSize · 属性弹窗的宽高来源', () => {
  it('PNG：读一次 64KB 就出尺寸（不升级）', async () => {
    const reads: number[] = []
    const reader: HeadReader = async (_abs, bytes) => {
      reads.push(bytes)
      return pngHead(1920, 1080)
    }
    const size = await readHeadForSize('C:\\x\\a.png', 'png', reader)
    expect(size).toEqual({ w: 1920, h: 1080 })
    expect(reads).toHaveLength(1)
  })

  it('JPEG：64KB 读不出尺寸时升级到 1MB **重试一次**（就一次，不循环）', async () => {
    const reads: number[] = []
    const reader: HeadReader = async (_abs, bytes) => {
      reads.push(bytes)
      // 第一次给垃圾（模拟 SOF0 在 678KB 处），第二次给合法头
      // ⚠️ `HeadReader` 的第二个参数是**字节数**（`number`），不是 Buffer 长度 ——
      // 造定长垃圾数组直接用 `bytes` 本身。
      if (reads.length === 1) return new Uint8Array(bytes).fill(0)
      return jpegHead(600, 800)
    }
    const size = await readHeadForSize('C:\\x\\a.jpg', 'jpg', reader)
    expect(size).toEqual({ w: 800, h: 600 })
    expect(reads).toHaveLength(2)
    expect(reads[1]).toBeGreaterThan(reads[0])
  })

  it('非 JPEG 读不出 → 直接 null（**不升级**，png/hdr/exr 的尺寸在固定偏移）', async () => {
    const reads: number[] = []
    const reader: HeadReader = async (_abs, bytes) => {
      reads.push(bytes)
      return new Uint8Array(bytes).fill(0)
    }
    const size = await readHeadForSize('C:\\x\\a.png', 'png', reader)
    expect(size).toBe(null)
    expect(reads).toHaveLength(1)
  })

  it('读头抛错 → 向上抛，由 handler 的 try/catch 静默吞掉（省略 w/h）', async () => {
    const reader: HeadReader = async () => {
      throw new Error('EBUSY: file locked')
    }
    await expect(readHeadForSize('C:\\x\\a.png', 'png', reader)).rejects.toThrow('EBUSY')
  })
})

/**
 * 最小 JPEG SOF0 头。
 *
 * `jpegSize` 的段遍历：`i=2` 见到 `FF` → 跳过连续 `FF` 找到 marker `p` →
 * 读 `len = u16be(p+1)` → `isSof` 时 `h = u16be(p+4)`、`w = u16be(p+6)`。
 * 所以 marker 在 3、length 在 4..5、precision 在 6、**height 在 7..8、width 在 9..10**。
 */
function jpegHead(h: number, w: number): Uint8Array {
  const buf = new Uint8Array(64)
  buf[0] = 0xff
  buf[1] = 0xd8
  buf[2] = 0xff
  buf[3] = 0xc0 // SOF0
  buf[4] = 0x00
  buf[5] = 0x11 // len = 17（含自身）
  buf[6] = 0x08 // precision
  buf[7] = (h >>> 8) & 0xff
  buf[8] = h & 0xff
  buf[9] = (w >>> 8) & 0xff
  buf[10] = w & 0xff
  return buf
}

describe('imageSizeOfExt · 与导入采集同一口径（属性弹窗显示的数必须和库里一致）', () => {
  it('认得出的给 {w,h}，认不出的给 null（静默，不抛）', () => {
    expect(imageSizeOfExt('png', pngHead(640, 480))).toEqual({ w: 640, h: 480 })
    expect(imageSizeOfExt('jpg', jpegHead(480, 640))).toEqual({ w: 640, h: 480 })
    expect(imageSizeOfExt('skp', new Uint8Array(64))).toBe(null)
    expect(imageSizeOfExt('', new Uint8Array(64))).toBe(null)
  })

  it('脏输入（空 / 短 buffer）不抛', () => {
    expect(() => imageSizeOfExt('png', new Uint8Array(0))).not.toThrow()
    expect(() => imageSizeOfExt('png', new Uint8Array(4))).not.toThrow()
  })
})

/* ────────────────────────────────────────────────────────────────────────────
 * 4. 守卫链的可纯函数化部分（resolveEntryPath）
 * ──────────────────────────────────────────────────────────────────────────── */

describe('resolveEntryPath · fs:entryProps 的守卫（与 fs:entryThumb 同款）', () => {
  const ROOT = 'C:\\pinned'

  it('合法：根内相对路径 + 单段名', () => {
    const r = resolveEntryPath(ROOT, 'models', 'a.png')
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.absPath.toLowerCase()).toContain('models')
  })

  it('dirRel 越界（`..` 穿越）→ 拒', () => {
    expect(resolveEntryPath(ROOT, '../../etc', 'a.png').ok).toBe(false)
  })

  it('dirRel 塞绝对路径 → 拒', () => {
    expect(resolveEntryPath(ROOT, 'C:\\Windows', 'a.png').ok).toBe(false)
  })

  it('name 含分隔符（注入尝试）→ 拒', () => {
    expect(resolveEntryPath(ROOT, 'models', '../evil.png').ok).toBe(false)
    expect(resolveEntryPath(ROOT, 'models', 'a\\b.png').ok).toBe(false)
  })

  it('name 是 Windows 保留名 → 拒', () => {
    expect(resolveEntryPath(ROOT, '', 'CON').ok).toBe(false)
    expect(resolveEntryPath(ROOT, '', 'nul.txt').ok).toBe(false)
  })

  it('rootAbs 不是绝对路径 → 拒（没有可信的根就不给任何路径）', () => {
    expect(resolveEntryPath('relative/root', '', 'a.png').ok).toBe(false)
  })

  it('空 dirRel = 钉选根（合法）', () => {
    expect(resolveEntryPath(ROOT, '', 'a.png').ok).toBe(true)
  })
})