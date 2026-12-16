/**
 * 钉选目录浏览器 · 视图 / 排序偏好的**共享类型 + 唯一归一化入口**。
 *
 * 2026-11-25 用户需求①：「一旦选择了图标视图，下一次进入这个文件夹时要保持图标视图」
 * —— 这些偏好从内存级（`logic/pinnedViewPrefs.ts`）升级为 `Settings.pinnedViewPrefs`，
 * 跨重启保留。因此类型与清洗规则必须放 shared：主进程 `SettingsSchema` /
 * `migrateSettings` / `normalizeSettings` 与渲染层读的是同一份数据。
 *
 * 2026-12-01 用户需求②：「增加用户打开快捷访问文件夹后图标视图的选择选项，希望提供
 * 超大、大、中、小 4 个选项」—— 于是多了 `gridSize`（图标视图的列宽档位）。
 * 它同样是**按 pin 记忆**的偏好，与 `view` 同一张表、同一条写入路径，因此放在这里而不是
 * 复用全库网格的 `Settings.gridDensity`：后者是**全库唯一**的全局密度，两套语义
 * （"这个文件夹我看惯了大图" vs "整个库的卡片都小一点"）必须能各自独立变化。
 *
 * 纪律（与 `shared/undoGrace.ts` / `shared/customTaxonomy.ts` 同款）：
 * - **单一键名**：`view` / `sortKey` / `sortDir` / `gridSize`，与 `logic/pinnedBrowser`
 *   的既有形状一致，不另造第二套（`logic/pinnedBrowser.ts` 只负责再导出，勿在此重复定义）；
 * - **单项降级**：未知视图字符串 / 脏排序键 / 非对象值只丢**这一条**，
 *   绝不抛错、绝不让整份 settings.json 回落默认；
 * - 键数封顶 `MAX_PINNED_VIEW_PREFS`(32) —— 与 `normalizeHomePinnedFolders` 的
 *   32 条上限同一口径（pin 的上限本身就是 32，偏好表不可能合理地更大）。
 */

export type PinnedViewMode = 'list' | 'grid'
/**
 * 排序键。`'custom'`（2026-12 docs/69 §2.2）= 用户拖拽出来的手动顺序，
 * 顺序数据本身存在顶层键 `Settings.pinnedEntryOrder`（取舍 D4），**不在**这张偏好表里；
 * 这里只多一个合法取值。`DEFAULT_PINNED_VIEW_PREFS` 不变（仍是 `name`），
 * 老用户升级后界面零位移。
 */
export type PinnedSortKey = 'name' | 'mtime' | 'size' | 'kind' | 'custom'
export type PinnedSortDir = 'asc' | 'desc'
/**
 * 图标视图列宽档位（2026-12-01 用户需求②）：超大 / 大 / 中 / 小。
 * 具体像素映射不在这里 —— 那是**渲染层**的事（`PinnedFolderBrowser.tsx` 的
 * `PINNED_GRID_METRICS`），存盘只存语义档位，改像素不动存档。
 */
export type PinnedGridSize = 'xl' | 'lg' | 'md' | 'sm'

/** 一个钉选目录的记忆（视图 + 排序 + 图标大小），键 = `HomePinnedFolder.id` */
export interface PinnedViewPrefs {
  view: PinnedViewMode
  sortKey: PinnedSortKey
  sortDir: PinnedSortDir
  gridSize: PinnedGridSize
}

/** pinId → 偏好（`Settings.pinnedViewPrefs` 的形状） */
export type PinnedViewPrefsMap = Record<string, PinnedViewPrefs>

/** PRD 批注：默认视图 = 列表，默认排序 = 名称升序（= 没有记忆时的行为） */
export const DEFAULT_PINNED_VIEW_PREFS: Readonly<PinnedViewPrefs> = {
  view: 'list',
  sortKey: 'name',
  sortDir: 'asc',
  /**
   * `md` = 改造前的唯一一档（112px 列 / gap-x-4 / gap-y-3）。
   * 定成默认而不是"最大档"，就是为了让**升级上来的老用户界面零位移**：
   * 他们的 settings.json 里没有 `gridSize`，归一化后拿到 `md`，与升级前逐像素一致。
   */
  gridSize: 'md'
}

/** 偏好表键数上限（= 钉选 32 条上限，见 `MAX_HOME_PINNED_FOLDERS`） */
export const MAX_PINNED_VIEW_PREFS = 32

/**
 * 单条偏好的防御式解析：脏字段逐个回落默认值（缺视图 = 列表、缺排序 = 名称升序、
 * 缺图标大小 = 中）。
 * 永不抛错 —— 供读档 / 写档 / 渲染层 patch 三处共用。
 *
 * `gridSize` 的回落只吃自己那一条：手改档写出 `{"gridSize":"huge","view":"grid"}`
 * 时，视图仍是 grid、排序仍照旧，只把尺寸收回 `md`（单项降级的纪律，见文件头）。
 */
export function normalizePinnedViewPrefs(raw: unknown): PinnedViewPrefs {
  const r = (typeof raw === 'object' && raw !== null ? raw : {}) as Partial<PinnedViewPrefs>
  return {
    view: r.view === 'grid' ? 'grid' : 'list',
    sortKey:
      r.sortKey === 'mtime' || r.sortKey === 'size' || r.sortKey === 'kind' || r.sortKey === 'custom'
        ? r.sortKey
        : 'name',
    sortDir: r.sortDir === 'desc' ? 'desc' : 'asc',
    gridSize:
      r.gridSize === 'xl' || r.gridSize === 'lg' || r.gridSize === 'sm' ? r.gridSize : 'md'
  }
}

/**
 * 整张偏好表的防御式解析（`Settings.pinnedViewPrefs` 的唯一归一化入口）。
 *
 * - 非对象 / 数组 → 空表（= 全部走默认视图，行为与没有本功能时一致）；
 * - 空 pinId（trim 后为空）→ 丢弃（永远匹配不到真实钉选）；
 * - 值非对象 → 丢弃（手改档写出 `{"id":"grid"}` 这种脏形状）；
 * - 值对象里字段脏 → 只回落该字段（交给 `normalizePinnedViewPrefs`）；
 * - 超过 `MAX_PINNED_VIEW_PREFS`(32) 条 → 丢弃多余项（保留先出现的，键序稳定）。
 */
export function normalizePinnedViewPrefsMap(value: unknown): PinnedViewPrefsMap {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return {}
  const out: PinnedViewPrefsMap = {}
  for (const [pinId, raw] of Object.entries(value as Record<string, unknown>)) {
    if (Object.keys(out).length >= MAX_PINNED_VIEW_PREFS) break
    if (!pinId.trim()) continue
    if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) continue
    out[pinId] = normalizePinnedViewPrefs(raw)
  }
  return out
}
