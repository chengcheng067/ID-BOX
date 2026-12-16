/**
 * 钉选目录浏览器 · **手动顺序表的写入桥**（docs/69 §2.4）。
 *
 * 与 `logic/pinnedViewPrefs.ts` 同款三条纪律（唯一写入口 / 乐观更新 / patch 语义），
 * 但**不做防抖**：拖拽结束才写一次，频率极低（用户一次拖拽 = 一次 `saveSettings`），
 * 加防抖反而会让「拖完立刻按 Esc 关浏览器」丢顺序。
 *
 * ⚠️ 与偏好表的**关键差异**：这里存的是**整组覆盖**（一个 pin + 一个 dirRel 的完整
 * 顺序数组），不是逐字段 patch —— 顺序是一个整体，半个顺序没有意义。
 *
 * 写入时机（取舍 D6）：只在**用户拖拽改序 / 拖入子夹后摘走条目**时写；
 * **加载目录时绝不写回**（避免每次进目录都写盘的写放大）。
 *
 * 幽灵条目规则（用户拍板 1c，实现在 `applyCustomOrder`）：
 * - 删除的条目 → `applyCustomOrder` 自然过滤（顺序表里有名字但磁盘上没有 → 跳过）；
 * - 新增的条目 → 顺序表里没有 → 追加到末尾（目录组末尾 / 文件组末尾各自）；
 * - **重命名** → 视为"删一个 + 增一个"，新名字追加到末尾（与 Eagle 一致的代价）。
 *
 * ⚠️ 纪律：唯一写入口 = `useVault.getState().saveSettings`；失败静默（顺序不是关键数据，
 * 与偏好同口径）；乐观更新用**函数式** `setState`（拿到最新 settings，不用起手快照）。
 */
import { useVault } from '../store'
import {
  dropEntryOrderOfPin,
  normalizePinnedEntryOrderMap,
  readEntryOrder,
  removeEntryNames,
  setEntryOrder,
  type EntryOrder,
  type PinnedEntryOrderMap
} from '../../shared/pinnedEntryOrder'

/**
 * 把某个「pin + 目录」的渲染顺序整组写进 settings（拖拽落位后调）。
 *
 * @param pinId  钉选 id（空 → 直接返回，不写）
 * @param dirRel 目录相对路径（`''` = 钉选根）
 * @param order  当前渲染顺序（条目名数组）；归一化后为空 = 删掉这一格（不留空壳）
 */
export function patchPinnedEntryOrder(
  pinId: string,
  dirRel: string,
  order: readonly string[]
): void {
  if (!pinId) return
  useVault.setState((state) => {
    if (state.settings === null) return {}
    const nextMap = setEntryOrder(
      state.settings.pinnedEntryOrder ?? {},
      pinId,
      dirRel,
      order
    )
    return { settings: { ...state.settings, pinnedEntryOrder: nextMap } }
  })
  void writeOrder((current) => setEntryOrder(current, pinId, dirRel, order))
}

/**
 * 从某个「pin + 目录」的顺序里摘掉若干条目名（「拖进子夹」成功后源条目消失时调）。
 *
 * 顺序里本来就没有这些名字 → 不写盘（避免无意义的 settings 写）。
 */
export function dropEntriesFromOrder(
  pinId: string,
  dirRel: string,
  names: readonly string[]
): void {
  if (!pinId || names.length === 0) return
  const state = useVault.getState()
  const current = state.settings?.pinnedEntryOrder ?? {}
  const before = readEntryOrder(current, pinId, dirRel)
  if (!before || before.length === 0) return
  // 没有任何名字真的在顺序里 → 跳过写盘
  const gone = new Set(names)
  if (!before.some((name) => gone.has(name))) return
  useVault.setState((s) => {
    if (s.settings === null) return {}
    return {
      settings: {
        ...s.settings,
        pinnedEntryOrder: removeEntryNames(s.settings.pinnedEntryOrder ?? {}, pinId, dirRel, names)
      }
    }
  })
  void writeOrder((c) => removeEntryNames(c, pinId, dirRel, names))
}

/**
 * 移除钉选时清掉它的全部顺序（docs/69 §2.5；由 store 的移除动作调用）。
 *
 * pinId 不在表里 → 不写盘（避免无意义写）。
 */
export function dropPinnedEntryOrder(pinId: string): void {
  if (!pinId) return
  const state = useVault.getState()
  const current = state.settings?.pinnedEntryOrder ?? {}
  if (!Object.prototype.hasOwnProperty.call(current, pinId)) return
  useVault.setState((s) => {
    if (s.settings === null) return {}
    return {
      settings: { ...s.settings, pinnedEntryOrder: dropEntryOrderOfPin(s.settings.pinnedEntryOrder ?? {}, pinId) }
    }
  })
  void writeOrder((c) => dropEntryOrderOfPin(c, pinId))
}

/**
 * 读某个「pin + 目录」的手动顺序（组件消费入口）。
 * 缺键 → `undefined`（组件 `?? []` 兜住，与 `sortPinnedEntries` 的可选参数语义一致）。
 */
export function getPinnedEntryOrder(
  map: PinnedEntryOrderMap | null | undefined,
  pinId: string,
  dirRel: string
): EntryOrder | undefined {
  return readEntryOrder(map, pinId, dirRel)
}

/**
 * 真正的落盘（乐观更新已在上面做完，这里只走 `saveSettings`）。
 * 主进程 `normalizeSettings` 会再洗一遍（`normalizePinnedEntryOrderMap`），
 * 所以这里的归一化只是"让写进去的东西干净"，不是唯一防线。
 * 失败静默：与偏好 / 列宽等设置写入同口径（不是关键数据，不弹错）。
 */
async function writeOrder(build: (current: PinnedEntryOrderMap) => PinnedEntryOrderMap): Promise<void> {
  const state = useVault.getState()
  if (state.settings === null) return
  const nextMap = normalizePinnedEntryOrderMap(build(state.settings.pinnedEntryOrder ?? {}))
  await state.saveSettings({ pinnedEntryOrder: nextMap }).catch(() => undefined)
}