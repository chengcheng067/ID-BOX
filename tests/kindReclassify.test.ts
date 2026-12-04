/**
 * 重新归类引擎（T03）：`planReclassify` 判据真值表 + `applyReclassify` 真实临时目录。
 *
 * 这份测试守的是**"用户点了重新归类之后，磁盘和索引都真的变了，而且变对了"**。
 * 最容易做假的三处各有专门用例：
 * 1. 分类**必须重跑**（照抄旧分类会造出 `HDRI/木纹/橡木` 这种筛选器黑洞）；
 * 2. 目标路径 / 名字**必须用 main 的回传值**（重名改名后自己拼就错位）；
 * 3. 失败**不许留空壳**（`mkdir` 出了父目录、`rename` 才失败 = `HDRI/x/y/` 空夹）。
 */
import { afterEach, describe, expect, it } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import {
  applyReclassify,
  isValidTargetKind,
  planReclassify,
  reclassifyDedupeKey,
  reclassifyFileKinds,
  sanitizeReclassifyAssets,
  type ReclassifyContext
} from '../src/main/kindReclassify'
import { kindOfExt } from '../src/shared/classify'
import type { Asset } from '../src/shared/types'

const tmpRoots: string[] = []

async function tmpDir(): Promise<string> {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), 'idbox-reclass-'))
  tmpRoots.push(d)
  return d
}

afterEach(async () => {
  for (const d of tmpRoots.splice(0)) {
    await fs.rm(d, { recursive: true, force: true }).catch(() => undefined)
  }
})

/** 造一个四层资产目录 + 一条内存记录（记录只带判据用得到的字段） */
async function makeAsset(
  lib: string,
  folderSegs: [string, string, string, string],
  files: Array<{ name: string; ext: string; bytes?: string }>,
  over: Partial<Asset> = {}
): Promise<Asset> {
  const folder = path.join(lib, ...folderSegs)
  await fs.mkdir(folder, { recursive: true })
  for (const f of files) {
    await fs.writeFile(path.join(folder, f.name), f.bytes ?? 'x')
  }
  const [kindDir, cat1, cat2, name] = folderSegs
  return {
    id: `id-${name}`,
    name,
    kind: kindOfExt(files[0]?.ext ?? ''),
    source: '知末网',
    folder,
    relFolder: [kindDir, cat1, cat2, name].join('/'),
    files: files.map((f) => ({ rel: f.name, name: f.name, ext: f.ext, size: 1, kind: kindOfExt(f.ext) })),
    size: 1,
    category1: cat1,
    category2: cat2,
    dedupeKey: `x:${name}`,
    importedAt: 1,
    updatedAt: 1,
    tags: [],
    note: '',
    favorite: false,
    rating: 0,
    colorTag: null,
    ...over
  } as Asset
}

const ctxOf = (lib: string): ReclassifyContext => ({ libraryDir: lib, snapshotDir: null })

describe('planReclassify：判据真值表', () => {
  it('跨大类**重跑词表**，绝不保留旧一级/二级（HDRI/木纹/橡木 是禁止产物）', async () => {
    const lib = await tmpDir()
    // 一张 jpg 落在 材质/木纹/橡木/xxx（词表判 texture），用户改归 HDRI
    const asset = await makeAsset(lib, ['材质', '木纹', '橡木', '橡木地板'], [
      { name: 'floor.jpg', ext: 'jpg' }
    ])
    const plan = await planReclassify([asset], 'hdri', lib)
    const item = plan.items[0]!
    expect(item.toRelFolder).toBe('HDRI/未分类/未分类/橡木地板')
    expect(item.toRelFolder).not.toContain('木纹')
    expect(item.category1).toBe('未分类')
    expect(item.category2).toBe('未分类')
    expect(plan.categoryReset).toBe(1)
    expect(plan.migratable).toBe(1)
    expect(item.skip).toBe(false)
  })

  it('同 kind → skip=same-kind（不做无意义搬家）', async () => {
    const lib = await tmpDir()
    const asset = await makeAsset(lib, ['模型', '家具', '椅子', '现代椅'], [
      { name: 'a.skp', ext: 'skp' }
    ])
    const plan = await planReclassify([asset], 'model', lib)
    expect(plan.items[0]!.skip).toBe(true)
    expect(plan.items[0]!.skipReason).toBe('same-kind')
    expect(plan.migratable).toBe(0)
    expect(plan.skipped).toBe(1)
  })

  it('回收站里的资产 → skip=in-trash（relFolder 是还原凭据，动不得）', async () => {
    const lib = await tmpDir()
    const asset = await makeAsset(lib, ['材质', '木纹', '橡木', 'x'], [{ name: 'a.jpg', ext: 'jpg' }], {
      deletedAt: Date.now(),
      relFolder: '.trash/id-x'
    })
    const plan = await planReclassify([asset], 'hdri', lib)
    expect(plan.items[0]!.skipReason).toBe('in-trash')
  })

  it('目录不在库根内 → skip=out-of-library（程序无权搬库外的东西）', async () => {
    const lib = await tmpDir()
    const outside = await makeAsset(await tmpDir(), ['材质', 'a', 'b', 'c'], [{ name: 'x.jpg', ext: 'jpg' }])
    const plan = await planReclassify([outside], 'hdri', lib)
    expect(plan.items[0]!.skipReason).toBe('out-of-library')
  })

  it('源目录已不存在 → skip=missing（磁盘已变动，请重扫）', async () => {
    const lib = await tmpDir()
    const asset = await makeAsset(lib, ['材质', 'a', 'b', 'gone'], [{ name: 'x.jpg', ext: 'jpg' }])
    await fs.rm(asset.folder, { recursive: true })
    const plan = await planReclassify([asset], 'hdri', lib)
    expect(plan.items[0]!.skipReason).toBe('missing')
  })

  it('目标已有同名 → willRename=true（确认层据此预告"将改名为 名字-2"）', async () => {
    const lib = await tmpDir()
    const asset = await makeAsset(lib, ['材质', 'a', 'b', '同名'], [{ name: 'x.jpg', ext: 'jpg' }])
    await fs.mkdir(path.join(lib, 'HDRI', '未分类', '未分类', '同名'), { recursive: true })
    const plan = await planReclassify([asset], 'hdri', lib)
    expect(plan.items[0]!.willRename).toBe(true)
    expect(plan.willRename).toBe(1)
  })

  it('plan 是纯数据：JSON 往返后逐字相同（IPC 会做 structured clone）', async () => {
    const lib = await tmpDir()
    const asset = await makeAsset(lib, ['材质', '木纹', '橡木', 'x'], [{ name: 'a.jpg', ext: 'jpg' }])
    const plan = await planReclassify([asset], 'hdri', lib)
    expect(JSON.parse(JSON.stringify(plan))).toEqual(plan)
  })
})

describe('applyReclassify：真实搬盘', () => {
  it('先搬盘后写库：新位置存在、旧位置消失、回传最终落盘值', async () => {
    const lib = await tmpDir()
    const asset = await makeAsset(lib, ['材质', '木纹', '橡木', '橡木地板'], [
      { name: 'floor.jpg', ext: 'jpg' }
    ])
    const plan = await planReclassify([asset], 'hdri', lib)
    const outcomes = await applyReclassify(plan, ctxOf(lib))

    expect(outcomes).toHaveLength(1)
    const out = outcomes[0]!
    expect(out.error).toBeUndefined()
    expect(out.moved).toBe(true)
    expect(out.renamed).toBe(false)
    expect(out.relFolder).toBe('HDRI/未分类/未分类/橡木地板')
    expect(out.folder).toBe(path.join(lib, 'HDRI', '未分类', '未分类', '橡木地板'))
    // 磁盘真相
    await expect(fs.stat(asset.folder)).rejects.toThrow()
    await expect(fs.stat(out.folder)).resolves.toBeTruthy()
    expect(await fs.readFile(path.join(out.folder, 'floor.jpg'), 'utf8')).toBe('x')
  })

  it('目标重名 → 名字-2，旧同名目录内容不被覆盖', async () => {
    const lib = await tmpDir()
    const asset = await makeAsset(lib, ['材质', 'a', 'b', '同名'], [{ name: 'a.jpg', ext: 'jpg' }])
    const occupied = path.join(lib, 'HDRI', '未分类', '未分类', '同名')
    await fs.mkdir(occupied, { recursive: true })
    await fs.writeFile(path.join(occupied, 'old.jpg'), 'OLD')

    const plan = await planReclassify([asset], 'hdri', lib)
    const out = (await applyReclassify(plan, ctxOf(lib)))[0]!
    expect(out.renamed).toBe(true)
    expect(out.name).toBe('同名-2')
    expect(out.relFolder).toBe('HDRI/未分类/未分类/同名-2')
    // 旧目录一字未动
    expect(await fs.readFile(path.join(occupied, 'old.jpg'), 'utf8')).toBe('OLD')
  })

  it('源目录被外部删掉 → 该条失败、磁盘无空壳目录（不留 HDRI/x/y/）', async () => {
    const lib = await tmpDir()
    const asset = await makeAsset(lib, ['材质', 'a', 'b', 'ghost'], [{ name: 'x.jpg', ext: 'jpg' }])
    const plan = await planReclassify([asset], 'hdri', lib)
    await fs.rm(asset.folder, { recursive: true })

    const out = (await applyReclassify(plan, ctxOf(lib)))[0]!
    expect(out.moved).toBe(false)
    expect(out.error).toContain('源目录不存在')
    // 关键：父目录**不许**被 mkdir 出来（moveAssetCategory 会先 mkdir）
    await expect(fs.stat(path.join(lib, 'HDRI', '未分类', '未分类'))).rejects.toThrow()
  })

  it('跳过项完全不碰磁盘', async () => {
    const lib = await tmpDir()
    const asset = await makeAsset(lib, ['模型', '家具', '椅子', '椅子'], [{ name: 'a.skp', ext: 'skp' }])
    const plan = await planReclassify([asset], 'model', lib)
    const out = (await applyReclassify(plan, ctxOf(lib)))[0]!
    expect(out.skipped).toBe(true)
    expect(out.moved).toBe(false)
    await expect(fs.stat(asset.folder)).resolves.toBeTruthy()
  })

  it('单条失败不中断整批（第二条照常搬）', async () => {
    const lib = await tmpDir()
    const bad = await makeAsset(lib, ['材质', 'a', 'b', 'bad'], [{ name: 'b.jpg', ext: 'jpg' }])
    const good = await makeAsset(lib, ['材质', 'a', 'b', 'good'], [{ name: 'g.jpg', ext: 'jpg' }])
    const plan = await planReclassify([bad, good], 'hdri', lib)
    await fs.rm(bad.folder, { recursive: true })

    const outs = await applyReclassify(plan, ctxOf(lib))
    expect(outs[0]!.error).toBeDefined()
    expect(outs[1]!.error).toBeUndefined()
    expect(outs[1]!.moved).toBe(true)
  })
})

describe('入参清洗与字段工具', () => {
  it('sanitize：只校验形状，**不**按库根丢弃（"库外"要能在确认层说出来）', () => {
    const out = sanitizeReclassifyAssets([
      { id: 'a', name: 'n', folder: 'E:\\outside\\x', kind: 'texture', files: [] },
      { id: '', name: 'n', folder: 'x', kind: 'texture' },
      { id: 'b', name: 'n', folder: 'x' },
      'garbage'
    ])
    expect(out.map((a) => a.id)).toEqual(['a'])
  })

  it('toKind 白名单（挡渲染层被注入后传任意字符串）', () => {
    expect(isValidTargetKind('hdri')).toBe(true)
    expect(isValidTargetKind('texture')).toBe(true)
    expect(isValidTargetKind('huge')).toBe(false)
    expect(isValidTargetKind(null)).toBe(false)
  })

  it('files[].kind 整体重算（第 6 项）：jpg 型伪 HDR 改归 hdri 后，文件 kind 仍是 texture', () => {
    // 文件按扩展名判，与资产 kind 解耦 —— 这一点必须保持（`primaryKind` 读的就是它）
    expect(reclassifyFileKinds([{ ext: 'jpg' }, { ext: 'skp' }], kindOfExt)).toEqual([
      'texture',
      'model'
    ])
  })

  it('dedupeKey 按新 kind + 基础名重算（第 7 项）', () => {
    // 带自动后缀的名字先剥回原名（baseNameOf），再换前缀
    const key = reclassifyDedupeKey('橡木地板-2', 'hdri')
    expect(key.startsWith('hdri:')).toBe(true)
    expect(key).not.toContain('-2')
  })
})
