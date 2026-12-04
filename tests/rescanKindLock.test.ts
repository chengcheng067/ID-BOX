/**
 * `rescan` 读用户定案的大类锁（T03，docs/65 §1.3）—— **这条需求里最容易做假的地方**。
 *
 * 三种情形必须同时成立：
 * 1. 无锁 → 完全维持现状（内容判定说了算，一个字都不许变）；
 * 2. 锁命中 → 听锁（用户把 jpg 型伪 HDR 改归 HDRI 之后，重扫不许把它改回 texture）；
 * 3. **锁与磁盘目录矛盾** → 听磁盘 + 上报 `droppedLocks`。
 *    第 3 条是精髓：锁说 hdri 而目录已被用户搬到 `材质/` 下时，无条件听锁会造出
 *    `kind=hdri` + `relFolder=材质/…` 的僵尸记录 —— 那比"丢锁"糟得多。
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { rescanLibrary } from '../src/main/rescan'
import type { AssetKind } from '../src/shared/types'

const tmpRoots: string[] = []

async function tmpDir(): Promise<string> {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), 'idbox-lock-'))
  tmpRoots.push(d)
  return d
}

afterEach(async () => {
  for (const d of tmpRoots.splice(0)) {
    await fs.rm(d, { recursive: true, force: true }).catch(() => undefined)
  }
})

const JPG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4])

/** 造 `<大类>/未分类/未分类/<名字>/a.jpg`（jpg 内容 → 内容判定是 texture） */
async function makePhoto(lib: string, kindDir: string, name: string): Promise<string> {
  const dir = path.join(lib, kindDir, '未分类', '未分类', name)
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, 'a.jpg'), JPG)
  return dir
}

describe('rescan 大类锁', () => {
  it('无锁：内容判定说了算（jpg → texture），行为与改造前一致', async () => {
    const lib = await tmpDir()
    await makePhoto(lib, 'HDRI', '伪全景')
    const res = await rescanLibrary(lib)
    expect(res.assets).toHaveLength(1)
    expect(res.assets[0]!.kind).toBe('texture')
    expect(res.droppedLocks).toBeUndefined()
  })

  it('锁命中：听用户的（hdri），即使内容判定是 texture', async () => {
    const lib = await tmpDir()
    const dir = await makePhoto(lib, 'HDRI', '伪全景')
    const locks = new Map<string, AssetKind>([[dir.toLowerCase(), 'hdri']])
    const res = await rescanLibrary(lib, { kindLocks: locks })
    expect(res.assets[0]!.kind).toBe('hdri')
    expect(res.assets[0]!.relFolder).toBe('HDRI/未分类/未分类/伪全景')
    expect(res.droppedLocks).toBeUndefined()
  })

  it('锁与磁盘目录矛盾（锁 hdri、目录在 材质/）→ 听磁盘 + 上报 droppedLocks', async () => {
    const lib = await tmpDir()
    const dir = await makePhoto(lib, '材质', '其实在材质里')
    // 用户后来在资源管理器里把这个目录从 HDRI/ 拖到了 材质/，锁没跟着变
    const locks = new Map<string, AssetKind>([[dir.toLowerCase(), 'hdri']])
    const res = await rescanLibrary(lib, { kindLocks: locks })
    expect(res.assets[0]!.kind).toBe('texture') // 磁盘目录才是位置权威
    expect(res.assets[0]!.relFolder).toBe('材质/未分类/未分类/其实在材质里')
    expect(res.droppedLocks).toEqual(['材质/未分类/未分类/其实在材质里'])
  })

  it('锁在「材质」目录下对 texture / material 都兼容（两个 kind 共用一个目录）', async () => {
    const lib = await tmpDir()
    const dir = await makePhoto(lib, '材质', '贴图包')
    const locks = new Map<string, AssetKind>([[dir.toLowerCase(), 'material']])
    const res = await rescanLibrary(lib, { kindLocks: locks })
    expect(res.assets[0]!.kind).toBe('material')
    expect(res.droppedLocks).toBeUndefined()
  })

  it('锁在「模型」目录下对 hdri 不兼容 → 丢锁（不会造出 kind=hdri 但目录在 模型/ 的僵尸）', async () => {
    const lib = await tmpDir()
    const dir = await makePhoto(lib, '模型', '放错地方的图')
    const locks = new Map<string, AssetKind>([[dir.toLowerCase(), 'hdri']])
    const res = await rescanLibrary(lib, { kindLocks: locks })
    expect(res.assets[0]!.kind).toBe('texture')
    expect(res.droppedLocks).toEqual(['模型/未分类/未分类/放错地方的图'])
  })
})
