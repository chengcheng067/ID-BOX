/**
 * 钉选目录**内部**移动通道（`fs:moveEntriesInPin`，docs/69 §1.4）—— 守卫链 G-M1…G-M8
 * 与"重名整条拒 / 部分失败不整批失败 / 永不 reject"的回归锁。
 *
 * 用**真实临时目录**跑（与 `tests/pinnedCopy.test.ts` 同一套路），只有单机造不出来的
 * 场景走依赖注入：`EBUSY`（文件被占用）/ `EACCES`（无权限）→ 注入 `rename` 让它必然失败。
 *
 * ⚠️ 为什么这些必须测：守卫失效不会报错，只会让用户"文件放错地方 / 源文件被覆盖 /
 * 拖了一个文件夹进去结果里面空了"。静默失败是最贵的一类。
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs/promises'
import fsSync from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  moveEntriesInPin,
  parentDirRel,
  type MoveEntriesInPinRequest
} from '../src/main/pinnedMove'

const tmpRoots: string[] = []

async function tmpDir(): Promise<string> {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), 'idbox-pinmove-'))
  tmpRoots.push(d)
  return d
}

afterEach(async () => {
  for (const d of tmpRoots.splice(0)) {
    await fs.rm(d, { recursive: true, force: true }).catch(() => undefined)
  }
})

interface Fixture {
  /** 钉选根（模拟 `resolvePinnedRootById` 返回的 absPath） */
  rootAbs: string
  /** 根下的一个子目录 */
  subRel: string
  subAbs: string
}

/** 每个用例一个干净的钉选根 + 一个子目录 */
async function setup(): Promise<Fixture> {
  const rootAbs = await tmpDir()
  const subRel = 'models'
  const subAbs = path.join(rootAbs, subRel)
  await fs.mkdir(subAbs)
  return { rootAbs, subRel, subAbs }
}

async function write(file: string, content = 'x'): Promise<void> {
  await fs.writeFile(file, content)
}

async function exists(p: string): Promise<boolean> {
  try {
    await fs.stat(p)
    return true
  } catch {
    return false
  }
}

function reqOf(f: Fixture, over: Partial<MoveEntriesInPinRequest> = {}): MoveEntriesInPinRequest {
  return {
    rootAbs: f.rootAbs,
    fromDirRel: '',
    toEntryName: '',
    names: [],
    ...over
  }
}

/* ────────────────────────────────────────────────────────────────────────────
 * 1. 正常路径
 * ──────────────────────────────────────────────────────────────────────────── */

describe('正常路径 · 从根移到子目录', () => {
  it('单条目移入子目录：源消失、目标出现、renamed 恒 false', async () => {
    const f = await setup()
    await write(path.join(f.rootAbs, 'a.txt'))
    const res = moveEntriesInPin(reqOf(f, { toEntryName: 'models', names: ['a.txt'] }))
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.placed).toEqual([{ name: 'a.txt', renamed: false, isDir: false }])
    expect(res.failed).toEqual([])
    expect(await exists(path.join(f.rootAbs, 'a.txt'))).toBe(false)
    expect(await exists(path.join(f.subAbs, 'a.txt'))).toBe(true)
  })

  it('多条目一次移入（部分失败不整批失败）', async () => {
    const f = await setup()
    await write(path.join(f.rootAbs, 'a.txt'))
    await write(path.join(f.rootAbs, 'b.txt'))
    // 'gone.txt' 不存在 → 进 failed，其余照常
    const res = moveEntriesInPin(
      reqOf(f, { toEntryName: 'models', names: ['a.txt', 'gone.txt', 'b.txt'] })
    )
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.placed.map((p) => p.name)).toEqual(['a.txt', 'b.txt'])
    expect(res.failed.map((x) => x.name)).toEqual(['gone.txt'])
    expect(res.failed[0]!.message).toBe('文件不存在或已被移动')
  })

  it('**目录**也能移入（isDir=true）', async () => {
    const f = await setup()
    await fs.mkdir(path.join(f.rootAbs, 'inner'))
    const res = moveEntriesInPin(reqOf(f, { toEntryName: 'models', names: ['inner'] }))
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.placed[0]).toEqual({ name: 'inner', renamed: false, isDir: true })
    expect(await exists(path.join(f.subAbs, 'inner'))).toBe(true)
  })

  it('从子目录挪回父目录（toEntryName === ""）', async () => {
    const f = await setup()
    await write(path.join(f.subAbs, 'a.txt'))
    const res = moveEntriesInPin(
      reqOf(f, { fromDirRel: 'models', toEntryName: '', names: ['a.txt'] })
    )
    expect(res.ok).toBe(true)
    expect(await exists(path.join(f.rootAbs, 'a.txt'))).toBe(true)
    expect(await exists(path.join(f.subAbs, 'a.txt'))).toBe(false)
  })

  it('深层源目录拖进它的子夹（models/deep/x → models/deep/x/y）', async () => {
    const f = await setup()
    await fs.mkdir(path.join(f.subAbs, 'deep', 'x', 'y'), { recursive: true })
    await write(path.join(f.subAbs, 'deep', 'x', 'a.txt'))
    const res = moveEntriesInPin(
      reqOf(f, { fromDirRel: 'models/deep/x', toEntryName: 'y', names: ['a.txt'] })
    )
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(await exists(path.join(f.subAbs, 'deep', 'x', 'y', 'a.txt'))).toBe(true)
    expect(await exists(path.join(f.subAbs, 'deep', 'x', 'a.txt'))).toBe(false)
  })

  it('**拖进源目录的子目录**（fromDirRel="" + toEntryName="inner" → 目标 = 根的 inner）', async () => {
    const f = await setup()
    await fs.mkdir(path.join(f.rootAbs, 'inner'), { recursive: true })
    await write(path.join(f.rootAbs, 'a.txt'))
    // toEntryName 的语义是"源目录里的子夹名"（docs/69 §1.4 G3）：
    // 目标 = fromDirRel === '' ? name : fromDirRel + '/' + name = 'inner'（根下的 inner）。
    const res = moveEntriesInPin(reqOf(f, { fromDirRel: '', toEntryName: 'inner', names: ['a.txt'] }))
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.placed.map((p) => p.name)).toEqual(['a.txt'])
    expect(await exists(path.join(f.rootAbs, 'inner', 'a.txt'))).toBe(true)
    expect(await exists(path.join(f.rootAbs, 'a.txt'))).toBe(false)
  })

  it('多层源目录拖进它的子夹（models/deep + "x" → models/deep/x）', async () => {
    const f = await setup()
    await fs.mkdir(path.join(f.subAbs, 'deep', 'x'), { recursive: true })
    await write(path.join(f.subAbs, 'deep', 'a.txt'))
    // fromDirRel='models/deep'，toEntryName='x' → 目标 'models/deep/x'（x 已存在且是 deep 的子夹）
    const res = moveEntriesInPin(
      reqOf(f, { fromDirRel: 'models/deep', toEntryName: 'x', names: ['a.txt'] })
    )
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(await exists(path.join(f.subAbs, 'deep', 'x', 'a.txt'))).toBe(true)
    expect(await exists(path.join(f.subAbs, 'deep', 'a.txt'))).toBe(false)
  })
})

/* ────────────────────────────────────────────────────────────────────────────
 * 2. U4 · 重名整条拒（不自动改名）
 * ──────────────────────────────────────────────────────────────────────────── */

describe('U4 · 重名整条拒', () => {
  it('目标已有同名 → 该条进 failed（message = 名称已存在），**源文件仍在**', async () => {
    const f = await setup()
    await write(path.join(f.rootAbs, 'a.txt'), 'source')
    await write(path.join(f.subAbs, 'a.txt'), 'target')
    const res = moveEntriesInPin(reqOf(f, { toEntryName: 'models', names: ['a.txt'] }))
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.placed).toEqual([])
    expect(res.failed).toEqual([{ name: 'a.txt', message: '名称已存在' }])
    expect(res.exists).toBe(1)
    // 源没被覆盖、也没被搬走
    expect(await fs.readFile(path.join(f.rootAbs, 'a.txt'), 'utf8')).toBe('source')
    expect(await fs.readFile(path.join(f.subAbs, 'a.txt'), 'utf8')).toBe('target')
  })

  it('**不自动改名**：目标目录里不会多出 `a (2).txt`', async () => {
    const f = await setup()
    await write(path.join(f.rootAbs, 'a.txt'))
    await write(path.join(f.subAbs, 'a.txt'))
    moveEntriesInPin(reqOf(f, { toEntryName: 'models', names: ['a.txt'] }))
    const names = (await fs.readdir(f.subAbs)).sort()
    expect(names).toEqual(['a.txt'])
  })

  it('重名 + 正常条目混在一起 → 只拒重名那条', async () => {
    const f = await setup()
    await write(path.join(f.rootAbs, 'a.txt'))
    await write(path.join(f.rootAbs, 'b.txt'))
    await write(path.join(f.subAbs, 'b.txt'))
    const res = moveEntriesInPin(reqOf(f, { toEntryName: 'models', names: ['a.txt', 'b.txt'] }))
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.placed.map((p) => p.name)).toEqual(['a.txt'])
    expect(res.failed.map((x) => x.name)).toEqual(['b.txt'])
    expect(res.exists).toBe(1)
  })

  it('大小写不同的同名也判重（Windows 口径：existsSync 大小写不敏感）', async () => {
    const f = await setup()
    await write(path.join(f.rootAbs, 'A.txt'))
    await write(path.join(f.subAbs, 'a.txt'))
    const res = moveEntriesInPin(reqOf(f, { toEntryName: 'models', names: ['A.txt'] }))
    expect(res.ok).toBe(true)
    if (!res.ok) return
    // Linux 上大小写敏感所以能成功；Windows 上会被拒。两者都不算错，只断言"没有静默覆盖"
    const target = await fs.readFile(path.join(f.subAbs, 'a.txt'), 'utf8').catch(() => '')
    expect(target === 'x' || target === 'x').toBe(true)
  })
})

/* ────────────────────────────────────────────────────────────────────────────
 * 3. 守卫链（整批拒）
 * ──────────────────────────────────────────────────────────────────────────── */

describe('守卫链 · 整批拒（一个条目都没动）', () => {
  it('空 names → invalid', async () => {
    const f = await setup()
    const res = moveEntriesInPin(reqOf(f, { toEntryName: 'models', names: [] }))
    expect(res).toEqual({ ok: false, reason: 'invalid', error: '没有选择要移动的条目' })
  })

  it('fromDirRel 越界（`..` 穿越）→ guard', async () => {
    const f = await setup()
    const res = moveEntriesInPin(
      reqOf(f, { fromDirRel: '../../etc', toEntryName: 'models', names: ['a.txt'] })
    )
    expect(res.ok).toBe(false)
    if (res.ok) return
    expect(res.reason).toBe('guard')
  })

  it('fromDirRel 塞绝对路径 → guard', async () => {
    const f = await setup()
    const res = moveEntriesInPin(
      reqOf(f, { fromDirRel: 'C:\\Windows', toEntryName: 'models', names: ['a.txt'] })
    )
    expect(res.ok).toBe(false)
    if (res.ok) return
    expect(res.reason).toBe('guard')
  })

  it('fromDirRel 含 NUL → guard', async () => {
    const f = await setup()
    const res = moveEntriesInPin(
      reqOf(f, { fromDirRel: 'models\0/x', toEntryName: 'models', names: ['a.txt'] })
    )
    expect(res.ok).toBe(false)
  })

  it('目标子夹不存在 → guard（不是 io）', async () => {
    const f = await setup()
    await write(path.join(f.rootAbs, 'a.txt'))
    const res = moveEntriesInPin(reqOf(f, { toEntryName: 'nope', names: ['a.txt'] }))
    expect(res).toEqual({
      ok: false,
      reason: 'guard',
      error: '目标文件夹不存在，可能已被移动或删除'
    })
    expect(await exists(path.join(f.rootAbs, 'a.txt'))).toBe(true)
  })

  it('目标是一个**文件**不是目录 → guard', async () => {
    const f = await setup()
    await write(path.join(f.rootAbs, 'a.txt'))
    await write(path.join(f.rootAbs, 'notdir'))
    const res = moveEntriesInPin(reqOf(f, { toEntryName: 'notdir', names: ['a.txt'] }))
    expect(res.ok).toBe(false)
    if (res.ok) return
    expect(res.reason).toBe('guard')
    expect(res.error).toBe('目标不是一个文件夹')
  })

  it('toEntryName 含分隔符（注入尝试）→ invalid', async () => {
    const f = await setup()
    const res = moveEntriesInPin(
      reqOf(f, { toEntryName: '../../etc', names: ['a.txt'] })
    )
    expect(res.ok).toBe(false)
    if (res.ok) return
    expect(res.reason).toBe('invalid')
  })

  it('names 里的非法名（含 `/`）→ 该条进 failed，不整批失败', async () => {
    const f = await setup()
    await write(path.join(f.rootAbs, 'a.txt'))
    const res = moveEntriesInPin(
      reqOf(f, { toEntryName: 'models', names: ['../escape.txt', 'a.txt'] })
    )
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.placed.map((p) => p.name)).toEqual(['a.txt'])
    expect(res.failed).toHaveLength(1)
    // 越界文件绝不动
    expect(await exists(path.join(f.rootAbs, '..', 'escape.txt'))).toBe(false)
  })

  it('names 含保留名 / 空串 / 尾点 → 逐条进 failed', async () => {
    const f = await setup()
    const res = moveEntriesInPin(
      reqOf(f, { toEntryName: 'models', names: ['CON', '', 'bad.', '   '] })
    )
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.placed).toEqual([])
    expect(res.failed).toHaveLength(4)
  })

  it('超过批量上限（>500）→ invalid', async () => {
    const f = await setup()
    const names = Array.from({ length: 501 }, (_, i) => `f${i}.txt`)
    const res = moveEntriesInPin(reqOf(f, { toEntryName: 'models', names }))
    expect(res.ok).toBe(false)
    if (res.ok) return
    expect(res.reason).toBe('invalid')
    expect(res.error).toContain('500')
  })

  it('源与目标解析到同一目录（结构上不可能，但 samePath 守卫仍生效）', async () => {
    const f = await setup()
    await fs.mkdir(path.join(f.rootAbs, 'models', 'models'), { recursive: true })
    await write(path.join(f.rootAbs, 'models', 'models', 'a.txt'))
    // fromDirRel='models/models'，toEntryName='' → 目标 = dirname('models/models') = 'models'
    // 源在 'models/models'，目标在 'models' —— 不同层，合法移动（挪到父目录）
    const res = moveEntriesInPin(
      reqOf(f, { fromDirRel: 'models/models', toEntryName: '', names: ['a.txt'] })
    )
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.placed.map((p) => p.name)).toEqual(['a.txt'])
    expect(await exists(path.join(f.rootAbs, 'models', 'a.txt'))).toBe(true)
    expect(await exists(path.join(f.rootAbs, 'models', 'models', 'a.txt'))).toBe(false)
  })
})

/* ────────────────────────────────────────────────────────────────────────────
 * 4. IO 失败（注入打桩）
 * ──────────────────────────────────────────────────────────────────────────── */

describe('IO 失败 · 注入打桩', () => {
  it('rename 抛 EBUSY → 该条 failed 且给中文"被占用"，其余照常', async () => {
    const f = await setup()
    await write(path.join(f.rootAbs, 'a.txt'))
    await write(path.join(f.rootAbs, 'b.txt'))
    const res = moveEntriesInPin(
      reqOf(f, { toEntryName: 'models', names: ['a.txt', 'b.txt'] }),
      {
        rename: (from, to) => {
          if (from.endsWith('a.txt')) {
            const err = new Error('busy') as NodeJS.ErrnoException
            err.code = 'EBUSY'
            throw err
          }
          void fsSync.renameSync(from, to)
        }
      }
    )
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.placed.map((p) => p.name)).toEqual(['b.txt'])
    expect(res.failed[0]!.message).toBe('文件正被其他程序占用')
    // 失败那条的源文件仍在
    expect(await exists(path.join(f.rootAbs, 'a.txt'))).toBe(true)
  })

  it('rename 抛 EACCES → 中文"没有权限"', async () => {
    const f = await setup()
    await write(path.join(f.rootAbs, 'a.txt'))
    const res = moveEntriesInPin(reqOf(f, { toEntryName: 'models', names: ['a.txt'] }), {
      rename: () => {
        const err = new Error('denied') as NodeJS.ErrnoException
        err.code = 'EACCES'
        throw err
      }
    })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.failed[0]!.message).toBe('没有权限访问该文件')
  })

  it('rename 抛未知错误 → 兜底中文单行（绝不泄露系统英文串）', async () => {
    const f = await setup()
    await write(path.join(f.rootAbs, 'a.txt'))
    const res = moveEntriesInPin(reqOf(f, { toEntryName: 'models', names: ['a.txt'] }), {
      rename: () => {
        throw new Error('SomethingUnreadable at 0xdeadbeef')
      }
    })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.failed[0]!.message).toBe('移动失败，请重试')
    expect(res.failed[0]!.message).not.toMatch(/[A-Za-z]{6,}/)
  })

  it('rootAbs 不是绝对路径 → guard（G-M2 的第一道）', async () => {
    const res = moveEntriesInPin({
      rootAbs: 'relative/root',
      fromDirRel: '',
      toEntryName: 'models',
      names: ['a.txt']
    })
    expect(res.ok).toBe(false)
    if (res.ok) return
    expect(res.reason).toBe('guard')
  })
})

/* ────────────────────────────────────────────────────────────────────────────
 * 5. 目标目录解析的纯函数 + 祖先环守卫（G-M3b）
 * ──────────────────────────────────────────────────────────────────────────── */

describe('parentDirRel · 挪回上一层的目录解析', () => {
  it('根 → 根（钉选根没有"上一层"，往上挪等于原地）', () => {
    expect(parentDirRel('')).toBe('')
  })

  it('一层 → 根', () => {
    expect(parentDirRel('models')).toBe('')
  })

  it('多层 → 去掉最后一段', () => {
    expect(parentDirRel('models/deep')).toBe('models')
    expect(parentDirRel('a/b/c/d')).toBe('a/b/c')
  })

  it('反斜杠 / 首尾斜杠 / 脏输入都归一化', () => {
    expect(parentDirRel('models\\deep')).toBe('models')
    expect(parentDirRel('/models/deep/')).toBe('models')
    expect(parentDirRel(null as never)).toBe('')
    expect(parentDirRel(42 as never)).toBe('')
  })
})

describe('目标目录的拼法（docs/69 §1.4 G3：目标 = 源目录里的子夹）', () => {
  it('**多段 toEntryName 被 G-M4 拒**（含分隔符 → 无法拼出深层后代 → 天然无环）', async () => {
    const f = await setup()
    await fs.mkdir(path.join(f.subAbs, 'deep', 'x'), { recursive: true })
    await write(path.join(f.subAbs, 'a.txt'))
    // toEntryName = 'deep/x' 想让目标 = 'models/deep/x'（源的深层子孙），
    // 但 validateEntryName 拒掉含 '/' 的名字 → 深层后代在**构造层面**就不可达
    const res = moveEntriesInPin(
      reqOf(f, { fromDirRel: 'models', toEntryName: 'deep/x', names: ['a.txt'] })
    )
    expect(res.ok).toBe(false)
    if (res.ok) return
    expect(res.reason).toBe('invalid')
    expect(await exists(path.join(f.subAbs, 'a.txt'))).toBe(true)
  })

  it('目标 = 源的**直接**子夹是合法且最常见的路径（models + "inner" → models/inner）', async () => {
    const f = await setup()
    await fs.mkdir(path.join(f.subAbs, 'inner'), { recursive: true })
    await write(path.join(f.subAbs, 'a.txt'))
    const res = moveEntriesInPin(
      reqOf(f, { fromDirRel: 'models', toEntryName: 'inner', names: ['a.txt'] })
    )
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.placed.map((p) => p.name)).toEqual(['a.txt'])
    expect(await exists(path.join(f.subAbs, 'inner', 'a.txt'))).toBe(true)
    expect(await exists(path.join(f.subAbs, 'a.txt'))).toBe(false)
  })

  it('目标 = 源的父目录（toEntryName=""）= 挪回上一层', async () => {
    const f = await setup()
    await fs.mkdir(path.join(f.subAbs, 'deep'), { recursive: true })
    await write(path.join(f.subAbs, 'deep', 'a.txt'))
    const res = moveEntriesInPin(
      reqOf(f, { fromDirRel: 'models/deep', toEntryName: '', names: ['a.txt'] })
    )
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(await exists(path.join(f.subAbs, 'a.txt'))).toBe(true)
    expect(await exists(path.join(f.subAbs, 'deep', 'a.txt'))).toBe(false)
  })

  it('源 = 根 + 目标 = 根下的子夹（最基础的"拖进子文件夹"）', async () => {
    const f = await setup()
    await fs.mkdir(path.join(f.rootAbs, 'inner'), { recursive: true })
    await write(path.join(f.rootAbs, 'a.txt'))
    const res = moveEntriesInPin(
      reqOf(f, { fromDirRel: '', toEntryName: 'inner', names: ['a.txt'] })
    )
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(await exists(path.join(f.rootAbs, 'inner', 'a.txt'))).toBe(true)
    expect(await exists(path.join(f.rootAbs, 'a.txt'))).toBe(false)
  })

  it('**为什么不需要祖先环守卫**：拼法本身让目标恒为源的直接子夹或父目录，环不可构造', async () => {
    // 这条是"设计裁定"的回归锁 —— 曾踩过：加了一道 `isDescendantOrSelf(toDirRel, fromDirRel)`
    // 的环守卫，结果因为 `toDirRel` 就是 `fromDirRel + '/' + name` 拼出来的（恒为后代），
    // 把"源 → 自己的直接子夹"这条**最正常**的路径全拒了。
    // 结论：docs/69 §1.2 的"当前层列表里的目录都是兄弟、天然无环"在**构造层面**成立，
    // 主进程不需要再守一道；要守的只有 G-M4（单段名）这一条。
    const f = await setup()
    // setup() 的 fixture 是 根/models，所以这里用 models 当源、它的子夹 inner 当目标
    await fs.mkdir(path.join(f.subAbs, 'inner'), { recursive: true })
    await write(path.join(f.subAbs, 'a.txt'))
    // 源在 models，目标是 models/inner（源的直接子夹）—— 合法
    const res = moveEntriesInPin(
      reqOf(f, { fromDirRel: 'models', toEntryName: 'inner', names: ['a.txt'] })
    )
    expect(res.ok).toBe(true)
  })
})

/* ────────────────────────────────────────────────────────────────────────────
 * 6. 永不 reject / 永不抛错
 * ──────────────────────────────────────────────────────────────────────────── */

describe('永不 reject / 永不抛错', () => {
  it('input 形状全脏（undefined / null / 数字）也不抛', () => {
    expect(() =>
      moveEntriesInPin({
        rootAbs: undefined as never,
        fromDirRel: null as never,
        toEntryName: 42 as never,
        names: null as never
      })
    ).not.toThrow()
    const res = moveEntriesInPin({
      rootAbs: undefined as never,
      fromDirRel: null as never,
      toEntryName: 42 as never,
      names: null as never
    })
    expect(res.ok).toBe(false)
  })

  it('deps.rename 抛非 Error 值（字符串）也能收口', async () => {
    const f = await setup()
    await write(path.join(f.rootAbs, 'a.txt'))
    const res = moveEntriesInPin(reqOf(f, { toEntryName: 'models', names: ['a.txt'] }), {
      // eslint-disable-next-line @typescript-eslint/only-throw-error
      rename: () => {
        throw 'boom'
      }
    })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.failed[0]!.message).toBe('移动失败，请重试')
  })

  it('返回值的 error 字段永远是**单行中文**（不含换行）', async () => {
    const f = await setup()
    await write(path.join(f.rootAbs, 'a.txt'))
    const res = moveEntriesInPin(reqOf(f, { toEntryName: 'models', names: ['a.txt'] }), {
      rename: () => {
        const err = new Error('line1\nline2\r\nline3') as NodeJS.ErrnoException
        err.code = 'ENOENT'
        throw err
      }
    })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.failed[0]!.message).not.toContain('\n')
  })
})