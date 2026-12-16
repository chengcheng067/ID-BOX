/**
 * 钉选目录浏览器 · **手动顺序表**（排序「自定义」档的数据落点）的共享类型 + 唯一归一化入口。
 *
 * 背景（docs/69 §2.1，取舍 D4/D5/D6/D7）：用户在钉选目录里拖条目改顺序，需要一个
 * 「按 pin + 按目录」记住的条目名数组。这份数据要跨重启保留，于是必须与
 * `shared/pinnedViewPrefs.ts` 同款分工：**类型 + 清洗规则放 shared**，
 * 主进程 `SettingsSchema` / `migrateSettings` / `normalizeSettings` 与渲染层写入桥
 * （`renderer/logic/pinnedEntryOrder.ts`）读的是同一份规则，否则手改档或脏值会让
 * 「写进去的顺序」与「读出来的顺序」分叉。
 *
 * 为什么是**顶层键**而不是塞进 `pinnedViewPrefs[].customOrder`（取舍 D4）：
 * - `pinnedViewPrefs` 的归一化是逐字段白名单，塞数组进去要改它的形状 + 主进程 schema
 *   语义 + 广播守卫的比较逻辑（`renderer/logic/pinnedViewPrefs.ts` 的 `samePrefsMap`）
 *   —— 三处连锁；
 * - 顺序表体积 O(条目数 × 目录数)，偏好表体积 O(32)，两个量级混一张表会让
 *   `MAX_PINNED_VIEW_PREFS` 的封顶语义失效；
 * - `Settings.pinnedListNameWidth` / `Settings.homeFolderOrder` 已是「顶层键 +
 *   `z.unknown()` + 读档写档各收口一次」的先例，本键照抄，升级零迁移。
 *
 * 数据口径（已与产品对齐，不要再扩）：
 * - `Settings.pinnedEntryOrder: Record<pinId, Record<dirRel, string[]>>`，默认 `{}`；
 * - `dirRel` 是**相对钉选根**的 posix 相对路径（`''` = 钉选根本身），**绝不存绝对路径**
 *   （取舍 D5：盘符会变、钉选根会被换掉，绝对路径进 settings 等于埋雷；与
 *   `pinnedViewPrefs` 同款纪律）；
 * - **数组顺序即显示顺序**；顺序表里没有的条目（新增文件）**追加到末尾**，
 *   顺序表里有但磁盘上已删的条目**自然过滤**（取舍 D6 / §2.4 的幽灵条目规则，
 *   实现在 `renderer/logic/pinnedBrowser.ts` 的 `applyCustomOrder`）；
 * - 只在**用户拖拽改序时**写盘，加载时**不写回**（取舍 D6：避免每次进目录都写盘的写放大）；
 * - 目录组与文件组各自内部按这份顺序排，目录恒在文件前（取舍 D12，
 *   由 `applyCustomOrder` 保证，本文件不管分组）。
 *
 * ⚠️ 纪律：本模块不 import React / DOM / electron / node:fs / store，纯数据运算，
 * 永不抛错（脏值单项降级：只丢那一组 / 那一目录 / 那一项，绝不让整份 settings.json
 * 回落默认 —— `pinnedViewPrefs` 与 `gridDensity` 都踩过这个坑）。
 */

/** 一个目录的手动顺序：条目名数组（渲染顺序 = 数组顺序） */
export type EntryOrder = readonly string[]

/**
 * 顺序表：`pinId → dirRel → 条目名顺序`。
 * `dirRel` 用 `''` 表示钉选根本身（与主进程 `resolveWithinPinRoot(rootAbs, '')` 同口径）。
 */
export type PinnedEntryOrderMap = Record<string, Record<string, EntryOrder>>

/**
 * 一个 pin 最多记多少个目录的顺序。
 * 用户一次只在一个目录里拖拽，64 已远超合理用量；封顶是防御手改档 / 恶意大对象把
 * settings.json 撑爆（与 `MAX_PINNED_VIEW_PREFS`(32) 同族的防排爆上限）。
 */
export const MAX_ORDER_DIRS_PER_PIN = 64

/**
 * 一个目录最多记多少个条目名。
 * 与主进程 `LIST_DIR_MAX_ENTRIES`（`main/pinnedDirGuard.ts`）同口径 —— 超过 2000 的
 * 条目本来就不显示，记下也是死数据（取舍：设计 §1.5 风险⑧）。
 */
export const MAX_ORDER_ENTRIES_PER_DIR = 2000

/**
 * 单个顺序数组的防御式解析（`Settings.pinnedEntryOrder` 的叶子清洗）。
 *
 * - 非数组 → 空数组（= 该目录走默认顺序，行为与没有本功能时逐字一致）；
 * - 非字符串项 / trim 后为空串 → 丢弃（手改档写出 `[null, 3, "  "]` 不会污染渲染）；
 * - 重复名 → 保留先出现的那条（同一目录同一个名字出现两次没有意义，
 *   且重复名会让 `applyCustomOrder` 的 rank 查表产生歧义）；
 * - 首尾空格 → 保留原样**不 trim 值**：条目名本身可能合法带空格
 *   （`validateEntryName` 只拒首尾空格，中间空格合法），所以只在「trim 后为空」时丢，
 *   存进去的仍是原始字符串；
 * - 超过 `MAX_ORDER_ENTRIES_PER_DIR`(2000) → 截断（保序：先出现的更可信）。
 *
 * 永不抛错 —— 供读档 / 写档 / 渲染层写入桥三处共用。
 */
export function normalizeEntryOrder(raw: unknown): string[] {
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  const seen = new Set<string>()
  for (const item of raw) {
    if (typeof item !== 'string') continue
    if (!item.trim()) continue
    if (seen.has(item)) continue
    seen.add(item)
    out.push(item)
    if (out.length >= MAX_ORDER_ENTRIES_PER_DIR) break
  }
  return out
}

/**
 * 一个 pin 下「dirRel → 顺序」表的防御式解析。
 *
 * - 非对象 / 数组 → 空表（该 pin 全走默认顺序）；
 * - 空 dirRel **是合法键**（`''` = 钉选根），所以不校验它非空 —— 但**空白串**
 *   （`'   '`）按脏数据丢弃（它永远匹配不到 `resolveWithinPinRoot` 的结果）；
 * - 值非数组 → 该目录整条丢弃（交给 `normalizeEntryOrder` 返回 `[]` 再过滤掉空数组，
 *   避免存一堆 `[]` 白占键位）；
 * - 超过 `MAX_ORDER_DIRS_PER_PIN`(64) 个目录 → 丢弃多余项（保序）。
 */
export function normalizePinnedEntryOrderByPin(raw: unknown): Record<string, EntryOrder> {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {}
  const out: Record<string, EntryOrder> = {}
  for (const [dirRel, value] of Object.entries(raw as Record<string, unknown>)) {
    if (Object.keys(out).length >= MAX_ORDER_DIRS_PER_PIN) break
    // `''` 合法（钉选根）；非空但纯空白 = 脏键，丢
    if (dirRel !== '' && !dirRel.trim()) continue
    const order = normalizeEntryOrder(value)
    // 空数组不占键位：没有记忆 = 没有键，语义更干净（渲染层 `?? []` 兜住）
    if (order.length === 0) continue
    out[dirRel] = order
  }
  return out
}

/**
 * 整张顺序表的防御式解析（`Settings.pinnedEntryOrder` 的**唯一**归一化入口）。
 *
 * - 非对象 / 数组 → 空表（= 全部走默认顺序，与没有本功能时行为一致）；
 * - 空 pinId（trim 后为空）→ 丢弃（永远匹配不到真实钉选）；
 * - 值非对象 → 丢弃该 pin（手改档写出 `{"id":["a","b"]}` 这种脏形状）；
 * - 归一化后为空的 pin（底下没有任何有效目录顺序）→ 丢弃，不留空壳；
 * - 超过 `MAX_ORDER_DIRS_PER_PIN` 个 pin → 丢弃多余项（保序；钉选本身上限 32，
 *   64 留了已删 pin 的残键余量）。
 */
export function normalizePinnedEntryOrderMap(raw: unknown): PinnedEntryOrderMap {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {}
  const out: PinnedEntryOrderMap = {}
  for (const [pinId, value] of Object.entries(raw as Record<string, unknown>)) {
    if (Object.keys(out).length >= MAX_ORDER_DIRS_PER_PIN) break
    if (!pinId.trim()) continue
    const byPin = normalizePinnedEntryOrderByPin(value)
    if (Object.keys(byPin).length === 0) continue
    out[pinId] = byPin
  }
  return out
}

/**
 * 取某个「pin + 目录」的顺序（渲染层消费入口；缺键 / 脏 pinId 一律返回 `undefined`，
 * 由调用方 `?? []` 兜住 —— 这样 `sortPinnedEntries` 的可选参数语义不被破坏）。
 */
export function readEntryOrder(
  map: PinnedEntryOrderMap | undefined | null,
  pinId: string,
  dirRel: string
): EntryOrder | undefined {
  if (!map || typeof map !== 'object') return undefined
  const byPin = map[pinId]
  if (!byPin || typeof byPin !== 'object') return undefined
  return byPin[dirRel]
}

/**
 * 算出「写入下一个目录顺序」的新表（**不可变**：绝不改入参，返回新对象）。
 *
 * - `order` 归一化后为空 → 删除该 pin 下这个 `dirRel` 的键（用户把顺序拖回原样 /
 *   目录被清空时，不留空壳）；若该 pin 因此没有任何目录顺序了 → 整组删掉这个 pin；
 * - 其余情况只替换 `dirRel` 这一格，其他 pin / 其他 dirRel 原样保留（引用共享，
 *   不深拷贝 —— settings 是不可变语义，浅拷贝足够）。
 */
export function setEntryOrder(
  map: PinnedEntryOrderMap | undefined | null,
  pinId: string,
  dirRel: string,
  order: EntryOrder
): PinnedEntryOrderMap {
  const base = map && typeof map === 'object' && !Array.isArray(map) ? map : {}
  if (!pinId.trim()) return { ...(base as PinnedEntryOrderMap) }
  const clean = normalizeEntryOrder(order)
  const next: PinnedEntryOrderMap = { ...(base as PinnedEntryOrderMap) }
  const byPin: Record<string, EntryOrder> = { ...((next[pinId] as Record<string, EntryOrder>) ?? {}) }
  if (clean.length === 0) {
    delete byPin[dirRel]
  } else {
    byPin[dirRel] = clean
  }
  if (Object.keys(byPin).length === 0) {
    delete next[pinId]
  } else {
    next[pinId] = byPin
  }
  return next
}

/**
 * 摘掉某个 pin 的全部顺序（钉选被移除时的清理入口，取舍 §2.5）。
 *
 * 与 store 里 `removeHomePinnedFolder` 顺手清 `pinnedViewPrefs[id]` 的同款做法 ——
 * 不可变返回新表；pinId 不存在时原样返回同值（避免无意义的 settings 写盘）。
 */
export function dropEntryOrderOfPin(
  map: PinnedEntryOrderMap | undefined | null,
  pinId: string
): PinnedEntryOrderMap {
  const base = map && typeof map === 'object' && !Array.isArray(map) ? map : {}
  if (!Object.prototype.hasOwnProperty.call(base, pinId)) return { ...(base as PinnedEntryOrderMap) }
  const next: PinnedEntryOrderMap = { ...(base as PinnedEntryOrderMap) }
  delete next[pinId]
  return next
}

/**
 * 把若干条目名从某个目录的顺序里摘掉（「拖进子夹」后源条目消失时的同步入口）。
 *
 * 不可变：返回新表；顺序里本来就没有这些名字 → 原样返回同值（避免无意义写盘）。
 * 摘空后整组删除的逻辑与 `setEntryOrder` 一致（不留空壳）。
 */
export function removeEntryNames(
  map: PinnedEntryOrderMap | undefined | null,
  pinId: string,
  dirRel: string,
  names: readonly string[]
): PinnedEntryOrderMap {
  const base = map && typeof map === 'object' && !Array.isArray(map) ? map : {}
  const byPin = base[pinId]
  if (!byPin || typeof byPin !== 'object') return { ...(base as PinnedEntryOrderMap) }
  const current = byPin[dirRel]
  if (!Array.isArray(current) || current.length === 0) return { ...(base as PinnedEntryOrderMap) }
  const gone = new Set(names)
  const kept = current.filter((name) => !gone.has(name))
  if (kept.length === current.length) return { ...(base as PinnedEntryOrderMap) }
  return setEntryOrder(base, pinId, dirRel, kept)
}