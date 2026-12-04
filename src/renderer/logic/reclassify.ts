/**
 * 「重新归类为…」的**渲染层纯逻辑**（2026-12-02 拖放路由 T05）。
 *
 * 三件事，全部纯函数（不 import store / React / DOM，单测直测）：
 * 1. 把「4 个选项」拆成**按目标 kind 分组**的批次（`splitByTargetKind`）；
 * 2. 合并多组 `ReclassifyPlan` 成一个给确认层看的汇总（`mergePlans`）；
 * 3. 菜单项的可用性判据 + 禁用原因（`reclassifyBlockedReason`）。
 *
 * ## 为什么要分组（一个容易被忽略的坑）
 *
 * 弹窗只给 4 个选项，但主进程的 `asset:planReclassify` 一次只收**一个** `toKind`。
 * 而「材质」这个选项对每个资产解析出的 kind 可能不同：贴图包 → `texture`、
 * 材质预设包 → `material`（`targetKindOf` 按主文件扩展名分流）。
 * 批量里两类混选时，如果拿"第一个资产的 kind"一把梭，另一半的 `kind` 会被写错 ——
 * 而它们本来就在同一个「材质」板块里（目录不动），错误完全不可见，只在下一次
 * 筛选/图标/primaryKind 上爆发。
 *
 * 所以：先按解析出的 `toKind` 分组，每组单独 plan / apply，最后把结果合并展示。
 */
import type { Asset, AssetKind, ReclassifyChoice, ReclassifyPlan } from '../../shared/types'
import { targetKindOf } from '../../shared/classify'
import { isDeletedAsset } from './trashView'

/** 四个可选项（**没有「其他」**：兜底桶不该成为主动入口） */
export const RECLASSIFY_CHOICES: ReadonlyArray<{ choice: ReclassifyChoice; label: string }> = [
  { choice: 'model', label: '模型' },
  { choice: 'cad', label: 'CAD 图纸' },
  { choice: 'texture', label: '材质' },
  { choice: 'hdri', label: 'HDRI' }
]

/** 选项 → 中文名（弹窗正文与 notice 共用一份，避免两处文案漂移） */
export function reclassifyChoiceLabel(choice: ReclassifyChoice): string {
  return RECLASSIFY_CHOICES.find((c) => c.choice === choice)?.label ?? '材质'
}

export interface ReclassifyGroup {
  toKind: AssetKind
  assets: Asset[]
}

/**
 * 按「解析出的目标 kind」分组（保持首次出现顺序，便于确认层的示例路径稳定）。
 *
 * `Array.prototype.group` 是 ES2024，这里手写一遍（项目 target 是 ES2022）。
 */
export function splitByTargetKind(
  assets: readonly Asset[],
  choice: ReclassifyChoice
): ReclassifyGroup[] {
  const order: AssetKind[] = []
  const byKind = new Map<AssetKind, Asset[]>()
  for (const asset of assets) {
    const toKind = targetKindOf(choice, asset.files)
    const bucket = byKind.get(toKind)
    if (bucket === undefined) {
      byKind.set(toKind, [asset])
      order.push(toKind)
    } else {
      bucket.push(asset)
    }
  }
  return order.map((toKind) => ({ toKind, assets: byKind.get(toKind) ?? [] }))
}

/**
 * 合并多组计划（确认层只显示一份汇总）。
 *
 * `toKind` 取**第一组**的（多数情况只有一组）；`items` 全量拼接 —— 确认层要靠它
 * 算"哪些会跳过"，而跳过数已经在 `skipped` 里了。
 */
export function mergePlans(plans: readonly ReclassifyPlan[]): ReclassifyPlan {
  const first = plans[0]
  const toKind: AssetKind = first?.toKind ?? 'texture'
  return {
    items: plans.flatMap((p) => p.items),
    scanned: plans.reduce((sum, p) => sum + p.scanned, 0),
    toKind,
    migratable: plans.reduce((sum, p) => sum + p.migratable, 0),
    skipped: plans.reduce((sum, p) => sum + p.skipped, 0),
    willRename: plans.reduce((sum, p) => sum + p.willRename, 0),
    categoryReset: plans.reduce((sum, p) => sum + p.categoryReset, 0)
  }
}

/**
 * 菜单项禁用原因（`null` = 可用）。
 *
 * **只判"全部都不可用"**：批量里混了回收站条目时菜单仍要能点开 —— 确认层会
 * 把不可用的那条计入"跳过"，用户仍然能改剩下那些（PRD §5.3.8 最后一行）。
 *
 * 为什么"请先还原"必须给出来：`.trash/` 里的 `relFolder` 是**还原回原位**的凭据，
 * 改了大类，还原时会把资产搬进错的板块（还不能撤销）。所以这不是"暂不支持"，
 * 是"现在做会坏掉"。
 */
export function reclassifyBlockedReason(targets: readonly Asset[]): string | null {
  if (targets.length === 0) return '没有可操作的素材'
  if (targets.every((a) => isDeletedAsset(a))) return '回收站里的素材不能改大类，请先还原'
  return null
}

/** 该选项是不是"当前大类"（弹窗里置灰并标「当前」） */
export function isCurrentChoice(asset: Asset, choice: ReclassifyChoice): boolean {
  return targetKindOf(choice, asset.files) === asset.kind
}

/**
 * 确认层四要素的文案（PRD §5.3.5 硬要求，**一条都不许省**）。
 *
 * 这里生成的是**结构化数据**而不是拼好的字符串：四要素要在 UI 上分行、粗体、
 * 与按钮同屏，拼成一段文字就没法排了。但它只有这一处实现 —— 换个地方再拼一遍
 * 就会出现"确认层说不可撤销、另一处忘了说"的分裂。
 */
export interface ReclassifyConfirmLines {
  /** 「将把 N 个资产的文件夹搬到「HDRI」」 */
  moveLine: string
  /** 「其中 M 个会因目标重名自动改名」（M=0 时为 null，不显示噪音） */
  renameLine: string | null
  /** 「K 个的分类会重置为「未分类」」（K=0 时为 null） */
  categoryLine: string | null
  /** 「此操作不可撤销。」—— **恒在**，且必须显示在按钮上方 */
  irreversibleLine: string
  /** 「另有 S 项会跳过（在回收站 / 不在素材库内 / 已在该大类）」 */
  skipLine: string | null
}

export function confirmLinesOf(
  plan: ReclassifyPlan,
  choice: ReclassifyChoice
): ReclassifyConfirmLines {
  const board = reclassifyChoiceLabel(choice)
  return {
    moveLine: `将把 ${plan.migratable} 个资产的文件夹搬到「${board}」`,
    renameLine: plan.willRename > 0 ? `其中 ${plan.willRename} 个会因目标重名自动改名` : null,
    categoryLine:
      plan.categoryReset > 0 ? `${plan.categoryReset} 个的分类会重置为「未分类」` : null,
    irreversibleLine: '此操作不可撤销。',
    skipLine: plan.skipped > 0 ? `另有 ${plan.skipped} 项会跳过（已在目标大类或不可操作）` : null
  }
}
