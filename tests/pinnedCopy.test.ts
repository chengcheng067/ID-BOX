/**
 * 钉选落点复制通道（T02）—— 守卫链 G3-G12 与复制 / 移动 / 取消 / 半成品清理的回归锁。
 *
 * 用**真实临时目录**跑（与 `tests/importerImageCopyFailure.test.ts` 同一套路），
 * 只有两条单机上造不出来的场景走依赖注入：
 * - 跨盘移动（`EXDEV`）→ 注入 `rename` 让它必然失败，验证"回退复制且**源文件仍在**"；
 * - 复制中途失败 → 注入 `copyFile` 抛错，验证"不留半成品、不产生空文件"。
 *
 * ⚠️ 为什么这些必须测：这条通道的每一条守卫失效都不会让程序报错，只会让用户
 * "文件放错地方 / 源文件不见了 / 目标目录里多出一个 0 字节文件"。静默失败是最贵的一类。
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  FS_BATCH_MAX_ENTRIES,
  cancelCopyBatch,
  copyIntoPin,
  isPartFileName,
  isValidCopyBatchId,
  runningCopyBatchCount,
  type CopyIntoPinRequest,
  type PinnedCopyDeps
} from '../src/main/pinnedCopy'

/** 渲染层生成的真实形状（主进程按它校验，挡注入） */
const UUID = '8d1a0f60-3f0f-4a1a-9d4b-2b6f5c1a7e33'

const tmpRoots: string[] = []

async function tmpDir(): Promise<string> {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), 'idbox-pincopy-'))
  tmpRoots.push(d)
  return d
}

afterEach(async () => {
  for (const d of tmpRoots.splice(0)) {
    await fs.rm(d, { recursive: true, force: true }).catch(() => undefined)
  }
})

interface Fixture {
  srcDir: string
  dstDir: string
}

/** 每个用例一个干净的 src / dst 两兄弟目录（同盘 → 移动可直接 rename） */
async function setup(): Promise<Fixture> {
  const base = await tmpDir()
  const srcDir = path.join(base, 'src')
  const dstDir = path.join(base, 'dst')
  await fs.mkdir(srcDir)
  await fs.mkdir(dstDir)
  return { srcDir, dstDir }
}

function reqOf(
  f: Fixture,
  sources: string[],
  mode: 'copy' | 'move' = 'copy',
  libraryDir = ''
): CopyIntoPinRequest {
  return {
    batchId: UUID,
    targetDirAbs: f.dstDir,
    sources,
    mode,
    libraryDir
  }
}

/** 目录里的条目名（排序后，断言用） */
async function namesOf(dir: string): Promise<string[]> {
  return (await fs.readdir(dir)).sort()
}

const read = async (p: string): Promise<string> => await fs.readFile(p, 'utf8')

describe('正常复制（G5/G12 基本盘）', () => {
  it('源文件仍在、目标出现、内容一致（绝不进回收站、绝不解压）', async () => {
    const f = await setup()
    const src = path.join(f.srcDir, 'a.zip')
    await fs.writeFile(src, 'ZIP-CONTENT')

    const res = await copyIntoPin(reqOf(f, [src]))
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.placed).toEqual([
      { sourceName: 'a.zip', name: 'a.zip', renamed: false, isDir: false, modeFallback: false, size: 11 }
    ])
    expect(res.copied).toBe(1)
    expect(res.moved).toBe(0)
    // 源文件必须原地不动（这条是 PRD §3.4 路径 2 的核心）
    expect(await read(src)).toBe('ZIP-CONTENT')
    expect(await read(path.join(f.dstDir, 'a.zip'))).toBe('ZIP-CONTENT')
    // 目录里只有成果，没有半成品残留
    expect((await namesOf(f.dstDir)).filter(isPartFileName)).toEqual([])
  })

  it('同名再放一次 → `a (2).zip`，原文件内容**未被覆盖**', async () => {
    const f = await setup()
    const src = path.join(f.srcDir, 'a.zip')
    await fs.writeFile(src, 'NEW')
    await fs.writeFile(path.join(f.dstDir, 'a.zip'), 'OLD')

    const res = await copyIntoPin(reqOf(f, [src]))
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.placed[0]!.name).toBe('a (2).zip')
    expect(res.placed[0]!.renamed).toBe(true)
    expect(await read(path.join(f.dstDir, 'a.zip'))).toBe('OLD')
    expect(await read(path.join(f.dstDir, 'a (2).zip'))).toBe('NEW')
  })

  it('同一批次里两条同名源不会互相撞车（第二批也递增到 (3)）', async () => {
    const f = await setup()
    const one = path.join(f.srcDir, 'one')
    const two = path.join(f.srcDir, 'two')
    await fs.mkdir(one)
    await fs.mkdir(two)
    const a1 = path.join(one, 'same.txt')
    const a2 = path.join(two, 'same.txt')
    await fs.writeFile(a1, '1')
    await fs.writeFile(a2, '2')

    const res = await copyIntoPin(reqOf(f, [a1, a2]))
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.placed.map((p) => p.name)).toEqual(['same.txt', 'same (2).txt'])
  })

  it('目录整体递归复制（结构保留）', async () => {
    const f = await setup()
    const dir = path.join(f.srcDir, '素材夹')
    await fs.mkdir(path.join(dir, 'sub'), { recursive: true })
    await fs.writeFile(path.join(dir, 'a.jpg'), 'A')
    await fs.writeFile(path.join(dir, 'sub', 'b.jpg'), 'B')

    const res = await copyIntoPin(reqOf(f, [dir]))
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.placed[0]).toMatchObject({ name: '素材夹', isDir: true, renamed: false })
    expect(await read(path.join(f.dstDir, '素材夹', 'sub', 'b.jpg'))).toBe('B')
  })

  it('目录里残留的 `.idbox-part` 不算"已占用"，也不影响取名', async () => {
    const f = await setup()
    const src = path.join(f.srcDir, 'a.zip')
    await fs.writeFile(src, 'X')
    await fs.writeFile(path.join(f.dstDir, 'a.zip.idbox-part'), 'garbage')

    const res = await copyIntoPin(reqOf(f, [src]))
    expect(res.ok).toBe(true)
    if (!res.ok) return
    // 名字不该被半成品挤成 (2)；半成品被清理
    expect(res.placed[0]!.name).toBe('a.zip')
    expect(await namesOf(f.dstDir)).toEqual(['a.zip'])
  })
})

describe('移动模式（PRD §6 决策 2：同盘 rename，失败回退复制）', () => {
  it('同盘移动 → 源消失、目标出现、moved=1', async () => {
    const f = await setup()
    const src = path.join(f.srcDir, 'm.txt')
    await fs.writeFile(src, 'MOVE')

    const res = await copyIntoPin(reqOf(f, [src], 'move'))
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.moved).toBe(1)
    expect(res.copied).toBe(0)
    expect(res.placed[0]!.modeFallback).toBe(false)
    await expect(fs.stat(src)).rejects.toThrow()
    expect(await read(path.join(f.dstDir, 'm.txt'))).toBe('MOVE')
  })

  it('跨盘（EXDEV）→ 回退复制、modeFallback=true、**源文件仍在**', async () => {
    const f = await setup()
    const src = path.join(f.srcDir, 'm.zip')
    await fs.writeFile(src, 'CROSS')
    const failingRename = async (): Promise<void> => {
      const err = new Error('EXDEV: cross-device link not permitted') as NodeJS.ErrnoException
      err.code = 'EXDEV'
      throw err
    }

    const res = await copyIntoPin(reqOf(f, [src], 'move'), { rename: failingRename })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.moved).toBe(0)
    expect(res.copied).toBe(1)
    expect(res.placed[0]!.modeFallback).toBe(true)
    // 绝不"复制后删源"：源必须还在（删源不可逆）
    expect(await read(src)).toBe('CROSS')
    expect(await read(path.join(f.dstDir, 'm.zip'))).toBe('CROSS')
  })

  it('移动模式不做空间预检（`rename` 不占新空间，不该被"磁盘满"假拒绝）', async () => {
    const f = await setup()
    const src = path.join(f.srcDir, 'tiny.txt')
    await fs.writeFile(src, 'x')
    let freeAsked = 0
    const res = await copyIntoPin(reqOf(f, [src], 'move'), {
      freeBytes: async () => {
        freeAsked += 1
        return 0 // 假装磁盘已经满了
      }
    })
    expect(res.ok).toBe(true)
    expect(freeAsked).toBe(0)
  })
})

describe('守卫链', () => {
  it('G3 目标在库内 → 整批拒（R10：素材库自己的目录）', async () => {
    const f = await setup()
    const inner = path.join(f.srcDir, 'sub')
    await fs.mkdir(inner)
    const res = await copyIntoPin({
      ...reqOf(f, [path.join(f.srcDir, 'x.txt')]),
      targetDirAbs: inner,
      libraryDir: f.srcDir // 假装 src 是库根
    })
    expect(res.ok).toBe(false)
    if (res.ok) return
    expect(res.reason).toBe('guard')
    expect(res.error).toContain('素材库自己的目录')
  })

  it('G4 目标不存在 / 不是目录 → io', async () => {
    const f = await setup()
    const src = path.join(f.srcDir, 's.txt')
    await fs.writeFile(src, 's')

    // 目标目录不存在
    const missing = await copyIntoPin({
      ...reqOf(f, [src]),
      targetDirAbs: path.join(f.srcDir, 'nope')
    })
    expect(missing.ok).toBe(false)
    if (!missing.ok) {
      expect(missing.reason).toBe('io')
      expect(missing.error).toContain('目标文件夹不存在')
    }

    // 目标是一个文件
    const res = await copyIntoPin({ ...reqOf(f, [src]), targetDirAbs: src })
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.reason).toBe('io')
      expect(res.error).toContain('目标不是文件夹')
    }
  })

  it('G5 源不存在 → 该条失败（不中断整批）', async () => {
    const f = await setup()
    const good = path.join(f.srcDir, 'good.txt')
    await fs.writeFile(good, 'ok')
    const res = await copyIntoPin(reqOf(f, [path.join(f.srcDir, 'ghost.txt'), good]))
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.failed).toEqual([{ sourceName: 'ghost.txt', message: '文件不存在或已被移动' }])
    expect(res.placed.map((p) => p.name)).toEqual(['good.txt'])
  })

  it('G6 源在库内 → 拒该条（文案：库内素材请拖到建模软件），不产生任何文件', async () => {
    const f = await setup()
    const inside = path.join(f.srcDir, 'inside.skp')
    await fs.writeFile(inside, 'SKP')
    const res = await copyIntoPin(reqOf(f, [inside], 'copy', f.srcDir))
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.failed).toEqual([
      { sourceName: 'inside.skp', message: '库内素材请拖到建模软件（不能放进项目文件夹）' }
    ])
    expect(await namesOf(f.dstDir)).toEqual([])
  })

  it('G7 源是目标的祖先（自嵌套）→ 拒该条', async () => {
    const f = await setup()
    // 源 = dst 的父目录（base）→ 放进去等于无限嵌套
    const ancestor = path.dirname(f.dstDir)
    const res = await copyIntoPin({ ...reqOf(f, [ancestor]), targetDirAbs: f.dstDir })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.failed[0]?.message).toBe('不能把文件夹放进它自己里面')
    expect(await namesOf(f.dstDir)).toEqual([])
  })

  it('G8 源名单段非法（`..`）→ 拒该条', async () => {
    const f = await setup()
    // Windows 上造不出带 `|` 之类字符的真实文件，但 `..` 是"真实存在 + 名字非法"的组合：
    // `stat('...\\src\\..')` 能成功（那就是父目录），而 basename 恰好是 `..` ——
    // 正好验到 G8 这一道（不能让一个"名字是 .."的条目被当成普通目录复制走）
    const dotdot = `${f.srcDir}\\..`
    const res = await copyIntoPin(reqOf(f, [dotdot]))
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.failed).toEqual([{ sourceName: '..', message: '名称不能是 . 或 ..' }])
    expect(await namesOf(f.dstDir)).toEqual([])
  })

  it('G10 超过 500 条 → 整批 too-many', async () => {
    const f = await setup()
    const many = Array.from({ length: FS_BATCH_MAX_ENTRIES + 1 }, (_, i) => `E:\\x\\f${i}.txt`)
    const res = await copyIntoPin(reqOf(f, many))
    expect(res.ok).toBe(false)
    if (res.ok) return
    expect(res.reason).toBe('too-many')
    expect(res.error).toContain(String(FS_BATCH_MAX_ENTRIES))
  })

  it('G11 复制模式空间不足 → no-space（文案给可用 / 需要）', async () => {
    const f = await setup()
    const src = path.join(f.srcDir, 'big.bin')
    await fs.writeFile(src, Buffer.alloc(64))
    const res = await copyIntoPin(reqOf(f, [src]), { freeBytes: async () => 8 })
    expect(res.ok).toBe(false)
    if (res.ok) return
    expect(res.reason).toBe('no-space')
    expect(res.error).toContain('空间不足')
  })

  it('空 sources / 非法 batchId → invalid', async () => {
    const f = await setup()
    const empty = await copyIntoPin(reqOf(f, []))
    expect(empty.ok).toBe(false)
    if (!empty.ok) expect(empty.reason).toBe('invalid')

    const badId = await copyIntoPin({ ...reqOf(f, []), batchId: 'not-a-uuid' })
    expect(badId.ok).toBe(false)
    if (!badId.ok) expect(badId.reason).toBe('invalid')
  })
})

describe('同目录自投放（PRD §3.5：不做任何动作）', () => {
  it('源就在目标目录里 → sameDir，不产生 ` (2)`', async () => {
    const f = await setup()
    const inside = path.join(f.dstDir, 'already.jpg')
    await fs.writeFile(inside, 'A')
    const res = await copyIntoPin(reqOf(f, [inside]))
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.sameDir).toEqual(['already.jpg'])
    expect(res.placed).toEqual([])
    expect(await namesOf(f.dstDir)).toEqual(['already.jpg'])
  })
})

describe('取消（条目边界生效，已完成不回滚）', () => {
  it('取消后 cancelled=true、已放入保留、无 `.idbox-part` 残留', async () => {
    const f = await setup()
    const one = path.join(f.srcDir, '1.txt')
    const two = path.join(f.srcDir, '2.txt')
    const three = path.join(f.srcDir, '3.txt')
    for (const p of [one, two, three]) await fs.writeFile(p, path.basename(p))

    let first = true
    const deps: PinnedCopyDeps = {
      copyFile: async (from, to, mode) => {
        await fs.copyFile(from, to, mode)
        if (first) {
          first = false
          // 复制完第一条立刻取消：第二条起在条目边界被拦住
          cancelCopyBatch(UUID)
        }
      }
    }
    const res = await copyIntoPin(reqOf(f, [one, two, three]), deps)
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.cancelled).toBe(true)
    expect(res.placed).toHaveLength(1)
    const names = await namesOf(f.dstDir)
    expect(names).toEqual(['1.txt'])
    expect(names.filter(isPartFileName)).toEqual([])
    // 表里也不该残留这个批次
    expect(runningCopyBatchCount()).toBe(0)
  })

  it('cancelCopyBatch 幂等：未知批次 / 非法 id 都不抛', () => {
    expect(cancelCopyBatch(UUID)).toEqual({ ok: true })
    expect(isValidCopyBatchId(UUID)).toBe(true)
    expect(cancelCopyBatch('nope').ok).toBe(false)
  })
})

describe('半成品清理（复制中途失败）', () => {
  it('copyFile 抛错 → 该条 failed，目录里既没有空文件也没有 `.idbox-part`', async () => {
    const f = await setup()
    const src = path.join(f.srcDir, 'broken.zip')
    await fs.writeFile(src, 'DATA')

    const res = await copyIntoPin(reqOf(f, [src]), {
      copyFile: async () => {
        const err = new Error('EIO: i/o error') as NodeJS.ErrnoException
        err.code = 'EIO'
        throw err
      }
    })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.failed).toHaveLength(1)
    expect(res.failed[0]!.message).toBe('复制失败')
    expect(await namesOf(f.dstDir)).toEqual([])
  })

  it('第一批失败不影响第二批（逐条独立）', async () => {
    const f = await setup()
    const bad = path.join(f.srcDir, 'bad-BOOM.txt')
    const good = path.join(f.srcDir, 'fine.txt')
    await fs.writeFile(bad, 'B')
    await fs.writeFile(good, 'G')

    const res = await copyIntoPin(reqOf(f, [bad, good]), {
      copyFile: async (from, to, mode) => {
        if (String(from).includes('BOOM')) {
          const err = new Error('EACCES') as NodeJS.ErrnoException
          err.code = 'EACCES'
          throw err
        }
        await fs.copyFile(from, to, mode)
      }
    })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.failed).toEqual([{ sourceName: 'bad-BOOM.txt', message: '没有权限访问该文件' }])
    expect(res.placed.map((p) => p.name)).toEqual(['fine.txt'])
  })
})

describe('进度上报', () => {
  it('按条目推 N/M，结束时 done=total', async () => {
    const f = await setup()
    const a = path.join(f.srcDir, 'a.txt')
    const b = path.join(f.srcDir, 'b.txt')
    await fs.writeFile(a, 'a')
    await fs.writeFile(b, 'b')
    const seen: Array<{ done: number; total: number; currentName: string }> = []
    const res = await copyIntoPin({ ...reqOf(f, [a, b]), onProgress: (ev) => seen.push(ev) })
    expect(res.ok).toBe(true)
    expect(seen.map((s) => `${s.done}/${s.total}`)).toEqual(['0/2', '1/2', '2/2'])
    expect(seen.map((s) => s.currentName)).toEqual(['a.txt', 'b.txt', ''])
  })
})

describe('IPC 三处同改（shared / preload / main）', () => {
  const root = process.cwd()

  it('fs:copyIntoPin / fs:cancelCopyBatch / fs:copyProgress 三处都存在', async () => {
    const shared = await fs.readFile(path.join(root, 'src/shared/ipc.ts'), 'utf8')
    const preload = await fs.readFile(path.join(root, 'src/preload/index.ts'), 'utf8')
    const main = await fs.readFile(path.join(root, 'src/main/index.ts'), 'utf8')

    // ① 契约：通道名 + 载荷类型
    for (const constName of ['fsCopyIntoPin', 'fsCancelCopyBatch', 'fsCopyProgress']) {
      expect(shared).toContain(constName)
    }
    expect(shared).toContain('FsCopyIntoPinInput')
    expect(shared).toContain('FsCopyIntoPinResult')

    // ② preload：三个方法都暴露给渲染层（进度要返回退订函数）
    expect(preload).toContain('copyIntoPinnedDir')
    expect(preload).toContain('cancelPinnedCopy')
    expect(preload).toContain('onPinnedCopyProgress')
    expect(preload).toContain('ipcRenderer.on(IPC.fsCopyProgress')

    // ③ main：两个 invoke handler（进度是 send，不需要 handler）
    expect(main).toContain('ipcMain.handle(\n  IPC.fsCopyIntoPin')
    expect(main).toContain('IPC.fsCancelCopyBatch')
    expect(main).toContain('e.sender.send(IPC.fsCopyProgress')
  })
})

describe('源码守卫：FS_BATCH_MAX_ENTRIES 只有一处定义', () => {
  const srcRoot = path.join(process.cwd(), 'src')

  async function walk(dir: string): Promise<string[]> {
    const out: string[] = []
    for (const ent of await fs.readdir(dir, { withFileTypes: true })) {
      const abs = path.join(dir, ent.name)
      if (ent.isDirectory()) out.push(...(await walk(abs)))
      else if (ent.name.endsWith('.ts')) out.push(abs)
    }
    return out
  }

  it('全仓只有一个定义点（pinnedCopy.ts），index.ts 只有 import', async () => {
    const files = await walk(srcRoot)
    const definers: string[] = []
    for (const file of files) {
      const text = await fs.readFile(file, 'utf8')
      if (/(export\s+)?const\s+FS_BATCH_MAX_ENTRIES\s*=/.test(text)) definers.push(path.basename(file))
    }
    expect(definers).toEqual(['pinnedCopy.ts'])

    const indexSrc = await fs.readFile(path.join(srcRoot, 'main', 'index.ts'), 'utf8')
    // index.ts 只允许 import，不允许再定义（也不允许出现第二份字面量 500 赋值）
    expect(indexSrc).not.toMatch(/(export\s+)?const\s+FS_BATCH_MAX_ENTRIES\s*=/)
    expect(indexSrc).toContain('FS_BATCH_MAX_ENTRIES')
    expect(FS_BATCH_MAX_ENTRIES).toBe(500)
  })

  it('pinnedCopy 不碰导入管线（否则会解压 + 把源文件送回收站）', async () => {
    const text = await fs.readFile(path.join(srcRoot, 'main', 'pinnedCopy.ts'), 'utf8')
    expect(text).not.toMatch(/from '\.\/importer'/)
    expect(text).not.toMatch(/importPaths\s*\(/)
    // 注释里提到 `archiveDisposal` 是刻意的（说明为什么不复用导入管线）；
    // 这里只禁"真的读它 / 写它"
    expect(text).not.toMatch(/archiveDisposal\s*[:=]/)
    expect(text).not.toMatch(/trashItem\s*\(|moveToLibraryTrash\s*\(|purgeToRecycleBin\s*\(/)
  })
})

describe('剪贴板「剪切」跨盘：复制 + 源进回收站（docs/25 定案 A）', () => {
  const exdev = async (): Promise<void> => {
    const err = new Error('EXDEV') as NodeJS.ErrnoException
    err.code = 'EXDEV'
    throw err
  }

  it('moveFallback=trash → 复制成功、源被送进回收站、sourceTrashed=true', async () => {
    const f = await setup()
    const src = path.join(f.srcDir, 'cutme.zip')
    await fs.writeFile(src, 'CUT')
    const trashed: string[] = []

    const res = await copyIntoPin(
      { ...reqOf(f, [src], 'move'), moveFallback: 'trash' },
      {
        rename: exdev,
        trashSource: async (p) => {
          trashed.push(p)
          await fs.rm(p, { recursive: true, force: true }) // 模拟进回收站（源从原位置消失）
          return true
        }
      }
    )
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(trashed).toEqual([src])
    expect(res.placed[0]!.modeFallback).toBe(true)
    expect(res.placed[0]!.sourceTrashed).toBe(true)
    // 目标有文件、源已不在原处（但走的是回收站，不是 unlink）
    expect(await read(path.join(f.dstDir, 'cutme.zip'))).toBe('CUT')
    await expect(fs.stat(src)).rejects.toThrow()
  })

  it('默认（拖拽语义）不碰 trashSource，源必须保留', async () => {
    const f = await setup()
    const src = path.join(f.srcDir, 'drag.zip')
    await fs.writeFile(src, 'KEEP')
    const trashSource = async (): Promise<boolean> => {
      throw new Error('不该被调用')
    }

    const res = await copyIntoPin({ ...reqOf(f, [src], 'move') }, { rename: exdev, trashSource })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.placed[0]!.modeFallback).toBe(true)
    expect(res.placed[0]!.sourceTrashed).toBeUndefined()
    expect(await read(src)).toBe('KEEP') // 拖拽：源一定还在（docs/64 决策 2）
  })
})
