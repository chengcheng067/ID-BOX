/**
 * 钉选浏览器**列表视图「名称列」宽度**的共享常量 + 唯一 clamp 入口。
 *
 * 2026-12-01 用户口径：「列表里类型 / 大小 / 修改时间离文件名太远」，并且点名要
 * 「逻辑同文件资源管理器」—— 即列宽可以拖、可以记住。列宽跟"哪个 pin"无关
 * （用户是对**表格**的视觉习惯，不是对某个文件夹），所以它**不进** `pinnedViewPrefs`
 * 那张按 pin 存的表，而是独立的顶层设置 `Settings.pinnedListNameWidth`。
 *
 * 纪律与 `shared/pinnedViewPrefs.ts` 同款：类型与清洗规则放 shared，
 * 主进程 `SettingsSchema` / `migrateSettings` / `normalizeSettings` 与渲染层共用这一份，
 * **单项降级**（脏值只回落这一个数字，绝不抛错、绝不让整份 settings 回默认）。
 */

/**
 * 默认列宽 360px。
 *
 * 为什么是 360：老实现里名称列是 `flex-1`（吃掉全部剩余空间，于是另外三列被顶到最右），
 * 固定成 360 后 1080 窗口（中栏可用 ≈ 1000px：容器左右各 20 + 行左右各 12）里，
 * 四列合计 360+80+96+144+间距 ≈ 760，右侧仍留白约 240 ——
 * 长文件名有地方显示、右侧三列又不会被推到贴边。窗口更宽时留白变多（这是刻意的：
 * 资源管理器也不会把列拉满），更窄时靠 `min-w-0` + truncate 兜底。
 */
export const DEFAULT_PINNED_LIST_NAME_WIDTH = 360

/** 下限 220：再窄「修改时间」那种两行都放不下的名字会只剩省略号，失去了拖窄的意义 */
export const MIN_PINNED_LIST_NAME_WIDTH = 220

/** 上限 900：超过这个数在 2K 屏上也会把右侧三列推出视口，反而只能横向滚动 */
export const MAX_PINNED_LIST_NAME_WIDTH = 900

/**
 * 防御式解析列宽：只认有限数字，clamp 到 220–900 并取整。
 *
 * - `undefined` / `null`（老版本 settings 没有这个键）→ 360；
 * - 字符串 `'400'` / `NaN` / `Infinity` / 对象 → 360（**不做隐式转换**：
 *   手改档写成字符串说明这份数据已经不可信，猜一个值不如老实回默认）；
 * - 超界数字 → 夹到边界（这是用户能通过拖拽产生的最接近意图的值）。
 */
export function clampPinnedListNameWidth(raw: unknown): number {
  if (typeof raw !== 'number' || !Number.isFinite(raw)) return DEFAULT_PINNED_LIST_NAME_WIDTH
  const rounded = Math.round(raw)
  return Math.min(MAX_PINNED_LIST_NAME_WIDTH, Math.max(MIN_PINNED_LIST_NAME_WIDTH, rounded))
}
