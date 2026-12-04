/**
 * 「重新归类为…」引擎（2026-12-02 拖放路由 · 纠错通道，docs/64 §5.3 / docs/65 §1.4）。
 *
 * ## 为什么需要它
 *
 * 类型判定是**猜**不是事实：HDR 以 `.jpg` / `.png` 流通是常态，数据层与普通贴图
 * 完全没区别，任何"再聪明一点的判定"都解决不了。唯一正解是给用户一个能把结论改掉的
 * 出口 —— 改完还必须**压过重扫**（靠 `Asset.kindLocked`），否则功能当天有效、明天失效。
 *
 * ## 与「指派分类」的区别（别混）
 *
 * - 指派分类（`asset:assignCategory`）改的是**大类内部的位置**（一级 / 二级）；
 * - 本模块改的是**大类本身**（`模型` → `HDRI`），因此必须搬目录 + 重算分类。
 *   两者共用同一个磁盘动作 `layout.ts#moveAssetCategory`，但判据与字段清单完全不同。
 *
 * ## 五条硬约束（照抄 `kindMigrate.ts`，不是"感觉一下"）
 *
 * 1. **只搬、不删**：复用 `moveAssetCategory`（自带 self-target 守卫 + `uniqueName`
 *    重名保护 + 同盘 `fs.rename`），**不自己写 `fs.rename` / 更不退化成 `cp + rm`**
 *    —— 删源不可逆，跨盘报错意味着路径算错了，应当暴露。
 * 2. **永不覆盖**：目标已有同名资产 → `uniqueName` 追加 `-2/-3`，结果 `renamed:true`；
 *    确认层事先用 `willRename` 预告。
 * 3. **单条失败不中断整批**：per-item `try/catch`，失败项带 `error` 继续下一条。
 *    源目录不存在时**在动盘之前**报错（`moveAssetCategory` 会先 `mkdir` 父目录，
 *    不预检的话失败一次就留下一个空的 `HDRI/一级/二级/` 壳）。
 * 4. **先搬盘、后写库**：本模块只回磁盘真相（`folder` / `relFolder` / `name`），
 *    Dexie 由渲染层写；搬成功但写库失败时渲染层负责补偿搬回（docs/65 §1.4 失败语义）。
 * 5. **快照先落盘**：动手前把计划写成 `kind-reclassify-<ISO>.json`（失败不阻断，只告警），
 *    只保留最近 `SNAPSHOT_KEEP` 份。
 *
 * ## 三处**刻意不照抄** `kindMigrate`
 *
 * | 不照抄 | 原因 |
 * |---|---|
 * | `targetRelFolderOf` 的"一级/二级原样保留" | CAD 迁移是"模型↔CAD 有共享工程语义"的历史权衡。跨大类保留会造出 `HDRI/木纹/橡木` —— 而 `level1OptionsFor('hdri')` 根本不列「木纹」，该条目从此**任何筛选都找不到**（比"变未分类"更糟）。本模块**重跑词表**，未命中 → `未分类/未分类` |
 * | `kindFolder('cad')` 硬编码目标 | 目标由用户选定，`kindFolder(用户解析出的目标 kind)` |
 * | `shouldMigrateKind` | 那是"存量探测"；本功能是"用户指定"，判据 = `kind !== 目标` + 库内 + 未删除 |
 */
import fs from 'node:fs/promises'
import path from 'node:path'
import { classifyAssetName } from '../shared/classifyAsset'
import { kindFolder } from '../shared/classify'
import { UNCLASSIFIED } from '../shared/taxonomy'
import { baseNameOf, composeRelFolder, dedupeKeyOf } from '../shared/naming'
import { isWithinRoot } from '../shared/vault'
import { moveAssetCategory } from './layout'
import type {
  Asset,
  AssetKind,
  ReclassifyItem,
  ReclassifyOutcomeItem,
  ReclassifyPlan
} from '../shared/types'

/** 快照保留份数（与 `kindMigrate.ts` 的 `SNAPSHOT_KEEP` 同口径） */
export const SNAPSHOT_KEEP = 5

/** 快照文件名前缀（prune 只认自己的文件） */
export const SNAPSHOT_PREFIX = 'kind-reclassify-'

/** 用户能选的四个目标（与 `ReclassifyChoice` 同集合；这里是运行时白名单） */
const CHOICES: ReadonlySet<string> = new Set(['model', 'cad', 'texture', 'hdri'])

/** `targetKindOf` 可能给出的最终 kind（材质会分流到 texture / material） */
const TARGET_KINDS: ReadonlySet<string> = new Set([
  'model',
  'cad',
  'texture',
  'material',
  'hdri',
  'd5a',
  'other'
])

/**
 * 执行上下文（**只在 main 内部用，永不过 IPC**）。
 *
 * `ReclassifyPlan` 是 IPC 返回值，必须能过 structured clone → 只能含纯数据；
 * 库根 / 快照目录 / 告警回调拆到这里，与 `KindMigrateContext` 同一分工。
 */
export interface ReclassifyContext {
  /** 库根绝对路径（apply 用它算目标父目录 `<库根>/<大类>/<一级>/<二级>`） */
  libraryDir: string
  /** 快照目录（main 传 `app.getPath('userData')`）；`null` / 缺省 = 不写快照（单测） */
  snapshotDir?: string | null
  /** 告警回调（快照写失败 / 清理失败）。模块不 import electron / logger */
  onWarn?: (message: string, context?: unknown) => void
}

/**
 * 入参清洗：**只校验形状，不按库根过滤**。
 *
 * 为什么不复用 `main/index.ts#trustedAssetsOf`：那个函数会把"不在库内"的资产**静默丢掉**，
 * 而本功能的确认层必须能说出「M 项跳过：不在素材库内」。丢在入口 = 用户看到
 * "扫了 5 条，可迁移 4 条，跳过 0 条"，剩下那条凭空消失。
 *
 * 安全性不受影响：计划里 `out-of-library` 的条目 `skip=true`，`applyReclassify` 对
 * skip 项**不碰磁盘**；真正搬盘的分支还会再过一次 `isWithinRoot`。
 */
export function sanitizeReclassifyAssets(raw: unknown): Asset[] {
  if (!Array.isArray(raw)) return []
  const out: Asset[] = []
  for (const r of raw) {
    if (r === null || typeof r !== 'object') continue
    const a = r as Partial<Asset>
    if (typeof a.id !== 'string' || a.id.length === 0) continue
    if (typeof a.name !== 'string' || a.name.length === 0) continue
    if (typeof a.folder !== 'string' || a.folder.length === 0) continue
    if (typeof a.kind !== 'string') continue
    out.push({
      ...(a as Asset),
      // `files` 只保证是数组：分类重跑要用 `ext` / `name`，多余字段不参与决策
      files: Array.isArray(a.files) ? a.files : []
    })
  }
  return out
}

/** 入参里的 `toKind` 是否合法（挡"渲染层被注入后传任意字符串"） */
export function isValidTargetKind(value: unknown): value is AssetKind {
  return typeof value === 'string' && TARGET_KINDS.has(value)
}

/** 用户选项 → 白名单校验（P1 的弹窗若直接传 choice，main 侧也收得住） */
export function isValidReclassifyChoice(value: unknown): boolean {
  return typeof value === 'string' && CHOICES.has(value)
}

/** 目录存在性（失败即"磁盘已变动"，不猜） */
async function isDirectory(p: string): Promise<boolean> {
  try {
    return (await fs.stat(p)).isDirectory()
  } catch {
    return false
  }
}

/** 目标父目录下是否已有同名条目（决定 `willRename`，让确认层能预告"将改名为 名字-2"） */
async function hasSameName(parentDir: string, name: string): Promise<boolean> {
  try {
    const names = await fs.readdir(parentDir)
    return names.some((n) => n === name)
  } catch {
    return false
  }
}

/**
 * 目标路径（`<大类>/<一级>/<二级>/<资产名>`）。
 *
 * ⚠️ 一级 / 二级**必须重跑词表**（见文件头"不照抄"第一条）：跨大类保留旧分类会造出
 * `HDRI/木纹/橡木` 这种筛选器黑洞。未命中 → `未分类/未分类`。
 *
 * 文件名用 `asset.name`（**不含** `uniqueName` 追加的 `-2`）：搬盘时 `moveAssetCategory`
 * 会按目标目录现状重新算唯一名，这里算的只是"意图名"。
 */
function targetOf(
  asset: Asset,
  toKind: AssetKind
): { category1: string; category2: string; relFolder: string; parentRel: string } {
  const out = classifyAssetName(
    baseNameOf(asset.name),
    asset.files.map((f) => f.name),
    toKind
  )
  const category1 = out.category1 || UNCLASSIFIED
  const category2 = out.category2 || UNCLASSIFIED
  const kindDir = kindFolder(toKind)
  return {
    category1,
    category2,
    parentRel: `${kindDir}/${category1}/${category2}`,
    relFolder: composeRelFolder(kindDir, category1, category2, baseNameOf(asset.name))
  }
}

/**
 * 只读预演：算出"每条会怎样"，不产生任何磁盘动作（除了 `stat` / `readdir`）。
 *
 * 判据（顺序即优先级）：
 * 1. 回收站里的资产 → `in-trash`（还原后才能改；`.trash/` 里的 relFolder 是还原凭据，动不得）
 * 2. 目录不在库根内 → `out-of-library`（库外的东西程序无权搬）
 * 3. `kind` 已等于目标 → `same-kind`（无变更可做）
 * 4. 源目录不存在 → `missing`（磁盘已变动，请重扫）
 */
export async function planReclassify(
  assets: readonly Asset[],
  toKind: AssetKind,
  libraryDir: string
): Promise<ReclassifyPlan> {
  const lib = libraryDir ? path.resolve(libraryDir) : ''
  const items: ReclassifyItem[] = []
  let migratable = 0
  let skipped = 0
  let willRename = 0
  let categoryReset = 0

  for (const asset of assets) {
    const target = targetOf(asset, toKind)
    const base: ReclassifyItem = {
      assetId: asset.id,
      name: asset.name,
      fromKind: asset.kind,
      toKind,
      fromRelFolder: asset.relFolder,
      toRelFolder: target.relFolder,
      category1: target.category1,
      category2: target.category2,
      willRename: false,
      skip: false,
      folder: asset.folder
    }

    if (asset.deletedAt !== undefined) {
      items.push({ ...base, skip: true, skipReason: 'in-trash' })
      skipped += 1
      continue
    }
    if (!lib || !isWithinRoot(lib, path.resolve(asset.folder), path.sep)) {
      items.push({ ...base, skip: true, skipReason: 'out-of-library' })
      skipped += 1
      continue
    }
    if (asset.kind === toKind) {
      items.push({ ...base, skip: true, skipReason: 'same-kind' })
      skipped += 1
      continue
    }
    if (!(await isDirectory(asset.folder))) {
      items.push({ ...base, skip: true, skipReason: 'missing' })
      skipped += 1
      continue
    }

    // 目标父目录已存在同名 → 预告改名（确认层据此写"将自动改名为 名字-2"）
    const parentDir = path.join(lib, ...target.parentRel.split('/'))
    const rename =
      path.resolve(path.dirname(asset.folder)) !== path.resolve(parentDir) &&
      (await hasSameName(parentDir, baseNameOf(asset.name)))

    if (rename) willRename += 1
    if (
      asset.category1 !== target.category1 ||
      asset.category2 !== target.category2
    ) {
      categoryReset += 1
    }
    migratable += 1
    items.push({ ...base, willRename: rename })
  }

  return { items, scanned: assets.length, toKind, migratable, skipped, willRename, categoryReset }
}

/** 快照文件名（ISO 时间去冒号 / 点，便于按字典序定新旧） */
export function kindReclassifySnapshotName(now: Date = new Date()): string {
  return `${SNAPSHOT_PREFIX}${now.toISOString().replace(/[:.]/g, '-')}.json`
}

async function writeSnapshot(plan: ReclassifyPlan, ctx: ReclassifyContext): Promise<void> {
  if (!ctx.snapshotDir) return
  const dir = path.resolve(ctx.snapshotDir)
  const file = path.join(dir, kindReclassifySnapshotName())
  try {
    await fs.mkdir(dir, { recursive: true })
    const payload = {
      version: 1,
      at: new Date().toISOString(),
      libraryDir: path.resolve(ctx.libraryDir),
      toKind: plan.toKind,
      scanned: plan.scanned,
      count: plan.items.length,
      items: plan.items
    }
    await fs.writeFile(file, JSON.stringify(payload, null, 2), 'utf-8')
  } catch (err) {
    ctx.onWarn?.('kind-reclassify:snapshot-failed', {
      file,
      reason: err instanceof Error ? err.message : String(err)
    })
  }
}

/** 只保留最近 `SNAPSHOT_KEEP` 份（用户"点了没反应"时会反复点，不清理就是无限增长） */
async function pruneSnapshots(ctx: ReclassifyContext): Promise<void> {
  if (!ctx.snapshotDir) return
  const dir = path.resolve(ctx.snapshotDir)
  let names: string[] = []
  try {
    const entries = await fs.readdir(dir)
    names = entries.filter((n) => n.startsWith(SNAPSHOT_PREFIX) && n.endsWith('.json')).sort()
  } catch {
    return
  }
  const stale = names.slice(0, Math.max(0, names.length - SNAPSHOT_KEEP))
  for (const n of stale) {
    try {
      await fs.unlink(path.join(dir, n))
    } catch (err) {
      ctx.onWarn?.('kind-reclassify:prune-failed', {
        file: n,
        reason: err instanceof Error ? err.message : String(err)
      })
    }
  }
}

/**
 * 执行迁移：逐条 `moveAssetCategory`，**单条失败不中断整批**。
 *
 * 顺序（不可调换）：① 写快照 → ② 清理旧快照 → ③ 逐条预检 + 搬 → ④ 回传最终落盘值。
 *
 * 每条都要**重新核源目录存在性**：批量搬 GB 级目录时用户可能同时在资源管理器里动文件，
 * 预检一次能避免「父目录被 `mkdir` 出来、`rename` 才失败」留下空壳目录。
 *
 * 返回的 `folder` / `name` / `relFolder` 是**磁盘真相**（重名改名后与计划值不同），
 * 渲染层必须照抄写库 —— 自己拼路径会在改名那一条上错位（`folder` 与索引不一致）。
 */
export async function applyReclassify(
  plan: ReclassifyPlan,
  ctx: ReclassifyContext
): Promise<ReclassifyOutcomeItem[]> {
  const outcomes: ReclassifyOutcomeItem[] = []
  const items = plan.items ?? []
  if (items.length === 0) return outcomes

  const lib = path.resolve(ctx.libraryDir)
  await writeSnapshot(plan, ctx)
  await pruneSnapshots(ctx)

  for (const item of items) {
    const base: ReclassifyOutcomeItem = {
      assetId: item.assetId,
      toKind: item.toKind,
      folder: item.folder,
      name: item.name,
      relFolder: item.fromRelFolder,
      category1: item.category1,
      category2: item.category2,
      moved: false,
      renamed: false,
      skipped: item.skip
    }
    // 跳过项**完全不碰磁盘**（回收站 / 库外 / 同 kind / 源已消失）
    if (item.skip) {
      outcomes.push(base)
      continue
    }

    const segs = item.toRelFolder.split('/').filter((s) => s.length > 0)
    try {
      if (segs.length !== 4) throw new Error(`目标路径不是四层布局：${item.toRelFolder}`)
      // ① 源目录预检（**早于** moveAssetCategory 的 mkdir，见函数头）
      if (!(await isDirectory(item.folder))) {
        throw new Error('源目录不存在（磁盘已变动，请重新扫描）')
      }
      // ② 第二道库内校验：计划是 IPC 回来的纯数据，不能当作可信输入
      if (!isWithinRoot(lib, path.resolve(item.folder), path.sep)) {
        throw new Error('资产不在素材库内，无法重新归类')
      }
      // ③ 目标父目录 = <库根>/<大类>/<一级>/<二级>（只取前 3 段）
      const parentDir = path.join(lib, segs[0]!, segs[1]!, segs[2]!)
      // ④ 唯一搬盘入口：self-target 守卫 + uniqueName 防重名都在它里面
      const moved = await moveAssetCategory(item.folder, parentDir)
      outcomes.push({
        ...base,
        // ⑤ 回传**最终落盘值**（重名时末段被追加 `-2`，relFolder 必须同步）
        folder: moved.folder,
        name: moved.name,
        relFolder: [...segs.slice(0, 3), moved.name].join('/'),
        moved: moved.moved,
        renamed: moved.renamed
      })
    } catch (err) {
      outcomes.push({
        ...base,
        error: err instanceof Error ? err.message : String(err)
      })
    }
  }
  return outcomes
}

/**
 * 重算后的 `files[].kind`（字段清单第 6 项）。
 *
 * 渲染层写库时直接用它替换，避免"目录搬了、文件图标还是旧大类"的错位
 * （`kindMigrate` 也在注释里专门提醒过这一点）。
 */
export function reclassifyFileKinds(
  files: readonly { ext: string }[],
  kindOfExt: (ext: string) => AssetKind
): AssetKind[] {
  return files.map((f) => kindOfExt(f.ext))
}

/** 重算后的 `dedupeKey`（字段清单第 7 项：前缀是 kind，换大类必须重算） */
export function reclassifyDedupeKey(name: string, toKind: AssetKind): string {
  return dedupeKeyOf(baseNameOf(name), toKind)
}
