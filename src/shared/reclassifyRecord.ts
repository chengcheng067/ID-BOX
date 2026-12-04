/**
 * 「重新归类为…」的**字段级迁移**（docs/65 §1.4 的 12 项清单，唯一实现）。
 *
 * 为什么放在 shared 而不是渲染层 store 里：主进程只回磁盘真相（`folder` / `name` /
 * `relFolder` / 分类），**写库在渲染层**（main 拿不到 Dexie）；但"一条记录改成什么样"
 * 这份清单必须能被单测逐项钉住，而且只能有**一份**。放在 store 的方法体里就只能靠
 * 集成测试间接验证，而这里任何一个字段漏掉都是**数据事故**（用户调了 5 次的材质球参数、
 * 攒了半年的使用次数、手动选的封面）。
 *
 * ⛔ 纪律：这是**纯函数**，零 IO。缩略图重生（第 9 项的后半段：`regenThumbSweep`
 * 先生成新、再通配删旧）与磁盘无关的部分留在这里，真正的重生成由渲染层在写库后调用。
 */
import type { Asset, AssetKind } from './types'
import { kindOfExt } from './classify'
import { baseNameOf, dedupeKeyOf } from './naming'

/** 主进程 `applyReclassify` 回传的**最终落盘值**（唯一可信来源，渲染层不许自己拼） */
export interface ReclassifyTarget {
  folder: string
  name: string
  relFolder: string
  category1: string
  category2: string
  toKind: AssetKind
}

/**
 * 按 12 项清单生成新记录（**不改入参**，返回新对象）。
 *
 * 逐项对照 docs/65 §1.4：
 * | # | 字段 | 这里怎么处置 |
 * |---|---|---|
 * | 1 | `kind` | ← `toKind` |
 * | 2 | `folder` | ← 主进程回传值（重名改名后自己拼必错） |
 * | 3 | `relFolder` | ← 同上 |
 * | 4 | `category1` | ← 新词表重跑结果（未命中 `未分类`） |
 * | 5 | `category2` | ← 同上 |
 * | 6 | `files[].kind` | 按扩展名**整体重算**（不重算 = 图标/`primaryKind` 仍走旧大类） |
 * | 7 | `dedupeKey` | `dedupeKeyOf(baseNameOf(新名), 新 kind)`（前缀变了必须重算） |
 * | 8 | `cover` / `coverSource` | **原样保留**（换板块与"哪张图当封面"无关） |
 * | 9 | `thumbPath` / `thumbStatus` | 有封面 → 保留（交给 `regenThumbSweep` 重生成）；无封面 → `'none'` + 清路径；**离开材质域 → 一律清掉**（见下方长注释） |
 * | 10 | `materialMeta` / `renderParams` / `renderShape` | 新 kind ∉ {texture, material} → 清空；反向不生成 |
 * | 11 | `classifyReview` | 整体替换为 `{ decidedAt: now }`（**定案**：用户刚改完不该立刻又被问一遍） |
 * | 12 | `kindLocked` | `true`（否则下次重扫就把这次纠正冲掉，功能当天失效） |
 * | 13 | 用户数据 15 项 | 靠 `...asset` 兜住，**逐项点名**见下方断言 |
 * | 14 | `updatedAt` | `now` |
 */
export function buildReclassifiedAsset(
  asset: Asset,
  target: ReclassifyTarget,
  now: number
): Asset {
  const keepsMaterialExtras = target.toKind === 'texture' || target.toKind === 'material'
  const hasCover = typeof asset.cover === 'string' && asset.cover.length > 0
  const name = target.name || asset.name
  /*
   * 第 9 项补丁（2026-12-03，P1「`ballThumb*` 缓存清理」）。
   *
   * **球图缓存的键里没有 kind**：`ballThumbName(id, slots, params, shape)` 只由
   * "槽位集合 + 非默认参数 + 非球面形态"构成（见 `shared/ballParams.ts`）。也就是说
   * `texture → hdri` 之后那个文件名**依然算得出来、依然在磁盘上**，不会被任何判据自动作废。
   * 若这里继续保留 `thumbPath`（它此时指向一张透明材质球 PNG），网格就会在 HDRI 资产上
   * 显示一颗材质球 —— 正是用户报的那条。而且 `ensureMissingThumbs` 只补
   * `thumbStatus !== 'ready'` 的资产，一旦库里落成"ready + 旧球图"，**重启也自愈不了**。
   *
   * 所以离开材质域时**在写库之前**就把 thumbPath / thumbStatus 作废：
   * 之后由 `reclassifyKind` ⑤ 重新生成封面缩略图（生成失败也只会是 'none'，不会挂错图）。
   * 进材质的反向由 `reclassifyKind` 主动入队球图重渲（`enqueueBallThumb`），不在这里做
   * IO —— 本文件是纯函数（文件头纪律）。
   */
  const leavesBallDomain = !keepsMaterialExtras

  return {
    // 第 13 项：用户数据 / 使用统计 / 知末 ID / 版权字段全部原样（显式展开，便于 review 时逐项核对）：
    // favorite / rating / colorTag / tags / styles / note / useCount / lastUsedAt /
    // zhimoId / suVersion / suMajor / mojibake / source / importedAt / aliasOverride
    ...asset,
    // 第 1-5 项
    kind: target.toKind,
    folder: target.folder,
    name,
    relFolder: target.relFolder,
    category1: target.category1,
    category2: target.category2,
    // 第 6 项
    files: asset.files.map((f) => ({ ...f, kind: kindOfExt(f.ext) })),
    // 第 7 项
    dedupeKey: dedupeKeyOf(baseNameOf(name), target.toKind),
    // 第 8 项：cover / coverSource 走 `...asset` 原样保留（此处不赋值 = 不覆盖）
    // 第 9 项
    thumbPath: hasCover && !leavesBallDomain ? asset.thumbPath : undefined,
    thumbStatus: hasCover && !leavesBallDomain ? asset.thumbStatus : 'none',
    // 第 10 项
    materialMeta: keepsMaterialExtras ? asset.materialMeta : undefined,
    renderParams: keepsMaterialExtras ? asset.renderParams : undefined,
    renderShape: keepsMaterialExtras ? asset.renderShape : undefined,
    // 第 11 项：只留"刚定过案"，confidence / reason / sources 一律不写
    classifyReview: { decidedAt: now },
    // 第 12 项
    kindLocked: true,
    // 第 14 项
    updatedAt: now
  }
}
