/**
 * 首页钉选目录 · **应用内文件浏览器 v2**（docs/61 §批注结果 施工口径）。
 *
 * v1（列表 + 面包屑 + 双击）方向已确认，本版按设计稿 fm-shots（F1–F9）补齐
 * 资源管理器交互骨架：
 * - **导航**：面包屑链（末级不可点）+「← 上一级」（根时置灰）+「→ 前进」历史栈
 *   （Backspace / Alt+←→）；「回首页」独立入口，与「上一级」彻底分离（A1 批注）；
 *   2026-11-25 用户要求：回首页移到导航行**最左**（排在「上一级」前），右侧不再有入口；
 * - **视图**：列表（默认）/ 图标两档 + 排序（名称 / 修改时间 / 大小 / 类型 × 方向），
 *   **按 pin 记忆并持久化**（`Settings.pinnedViewPrefs`，跨重启保留；写入桥见
 *   `logic/pinnedViewPrefs.ts`，300ms 防抖 + 卸载强制 flush）；
 * - **选择**：单击选中、Ctrl 切换、Shift 范围、Ctrl+A 全选、点空白清除、
 *   空白处拖拽**框选**（accent 虚线 + 8% tint，照 F6b）；
 * - **右键**：条目 / 空白处两套自绘菜单（`PinnedBrowserMenu`，escLayer 接管 Esc）；
 * - **写操作**：新建文件夹（行内输入态）、行内重命名（冲突红框不弹窗）、
 *   删除（确认层 → `trashPinnedEntries` → 屏幕中下方 5 秒撤销条）、压缩 / 解压、
 *   「打开方式」。本地盘文件进系统回收站（撤销只刷新），网络盘文件由主进程在同盘
 *   隐藏回收区保留 token —— 撤销条可以真实还原到原位置。工具行「回收站」入口打开
 *   回收区面板，逐个还原；全程不做永久删除。写通道未就绪时按钮置灰（`pinnedWriteApi`）；
 * - **边界**：>2000 条截断明示行（F8-1）、读取失败错误卡（F8-2）、空目录空态（F8-3）、
 *   站方推广文件（词表：微信扫码 / 知末）打开前确认层。
 *
 * 纪律：零系统默认控件；颜色全走 token；绝对路径不进渲染层状态（下钻只存相对段数组）；
 * Esc 层栈语义 = 关菜单 / 关确认层 / 关回收站面板 / 关快速查看 → 清多选 → 关当前标签。
 * T03（docs/67 v1.1 §1.2）：history/selected/scrollTop 从 `initialSnapshot` 一次性
 * 初始化；history 每次导航上行（低频），selected/scrollTop 只在卸载时一次提交
 * （ref 快照，与卸载原因无关，`patchTab` 幂等）—— 单实例 + key 重挂载 + 快照恢复。
 */
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type MouseEvent as ReactMouseEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactElement
} from 'react'
import { useEscLayer, getEscLayerDepth } from '../../logic/escLayer'
import { zClassForDepth } from '../../logic/zStack'
import { useVault } from '../../store'
import { boxOf, type BoxRect } from '../../logic/fileView'
import { selectRangeIds } from '../../logic/selection'
import type {
  FsEntry,
  FsRevealEntryInput,
  FsRevealEntryResult,
  FsTrashedItem
} from '../../../shared/ipc'
import {
  formatSize,
  formatTime,
  hitNames,
  historyBack,
  historyForward,
  isAdFileName,
  isArchiveName,
  kindLabelOf,
  nameExists,
  PINNED_SORT_KEY_LABEL,
  pinnedBlankMenuItems,
  pinnedEntryMenuItems,
  pinnedWriteApi,
  pushHistory,
  sortPinnedEntries,
  toggleSelected,
  WRITE_NOT_READY_NOTICE,
  type PinnedHistory,
  type PinnedMenuItem
} from '../../logic/pinnedBrowser'
import type { PinnedBrowserSnapshot } from '../../logic/pinnedTabs'
import { flushPinnedViewPrefs, patchPinnedViewPrefs } from '../../logic/pinnedViewPrefs'
import {
  DROP_DIRNAME_ATTR,
  DROP_DIRREL_ATTR,
  DROP_ENTRY_ATTR,
  DROP_PIN_ATTR,
  DROP_ZONE_ATTR
} from '../../logic/dropRoute'
import { onDropHoverEnter, onDropHoverLeave } from '../../logic/dropHover'
import { beginSystemDragPin } from '../../logic/dragOut'
import { decideInternalDrop, applyReorder, type InternalDragSource } from '../../logic/internalDrop'
import { patchPinnedEntryOrder, getPinnedEntryOrder, dropEntriesFromOrder } from '../../logic/pinnedEntryOrder'
// 系统剪贴板（2026-12-02，docs/25 TODO-16）：读缓存 + 结果文案 + 批次 id
import {
  clipboardSnapshotSync,
  clipboardWriteNotice,
  ensureClipboardSnapshot,
  pasteBlockedReasonOf,
  pasteFollowUpText,
  type ClipboardSnapshot
} from '../../logic/pinnedClipboard'
import { newPinnedDropBatchId } from '../../logic/pinnedDrop'
import {
  flushPinnedListNameWidth,
  patchPinnedListNameWidth
} from '../../logic/listNameWidth'
import {
  clampPinnedListNameWidth,
  DEFAULT_PINNED_LIST_NAME_WIDTH
} from '../../../shared/listNameWidth'
import {
  DEFAULT_PINNED_VIEW_PREFS,
  type PinnedGridSize
} from '../../../shared/pinnedViewPrefs'
import { IconFolder, IconList, IconGrid, IconRefresh, IconPlus, IconTrash } from '../../icons'
import { IconGripDots } from '../../icons'
import { PinnedBrowserMenu } from './PinnedBrowserMenu'
import { BottomStackItem } from '../BottomStack'
import { PinnedQuickLook } from './PinnedQuickLook'
import { PinnedEntryPropsDialog } from './PinnedEntryPropsDialog'
import { PinnedTrashPanel } from './PinnedTrashPanel'
import { PinnedThumbVisual } from './PinnedThumb'
import './pinned-browser.css'
import './pinned-enter.css'

/**
 * T03 受控化完成（docs/67 §3.2 / §1.2 S1–S8）：**父持有持久快照，子拥有运行期真值**。
 *
 * "受控"在这里的准确含义不是 React 受控组件（值由父驱动），而是：
 * - 挂载时从 `initialSnapshot` **一次性**初始化（父永不回灌）；
 * - `history` 每次导航后经 `onSnapshotChange` 上行（低频，标签标题要实时跟着变）；
 * - `selected` / `scrollTop` 只在**卸载时**一次提交（高频，框选/滚动每帧变）。
 * 卸载提交与卸载原因无关（切标签 / 关标签 / 回首页都一样）——它只是"把这个标签
 * 自己的最新视图态记下来"，`patchTab` 对已删 id 幂等，不会复活标签。
 */
export interface PinnedFolderBrowserProps {
  /** 仅供调试/日志；重挂载由父的 `key={tabId}` 保证，组件内部**不读它** */
  tabId: string
  /** 钉选 id（`HomePinnedFolder.id`，主进程按它从自己的 settings 解析路径） */
  pinId: string
  /** 钉选显示名（面包屑根节点；来自 settings，App 打开时一并给出） */
  pinName: string
  /**
   * 标签持久快照，**只在挂载时读一次**：`history` / `selected` / `scrollTop` 的初值。
   * 首次打开（无快照）时 App 传 `{ history: emptyHistory(), selected: [], scrollTop: 0 }`。
   */
  initialSnapshot: PinnedBrowserSnapshot
  /**
   * 快照上行：`history` 变化后（每次导航一次，跳过挂载首跑）与卸载时各调一次。
   * App 侧实现必须是稳定引用（`useCallback`），内部函数式 `patchTabSnapshot`。
   */
  onSnapshotChange: (patch: Partial<PinnedBrowserSnapshot>) => void
  /**
   * 退场 150ms 后的唯一出口。⚠️ 必须携带**发起退场的本标签**身份：App 收到的是
   * `(tabId, intent)`，150ms 后再读 `activeId` 可能已经变了（用户在退场期间点了
   * 另一个标签），按旧 activeId 关就会关错标签 —— 这是转场身份的铁律。
   * 浏览器自己发起的退出传 'close'，App 请求回首页传 'home'。
   */
  onExitReady: (tabId: string, intent: 'close' | 'home') => void
  /** 只有"新建标签并首次进入"才播 180ms 入场；切标签 / 从首页点回旧标签都不播 */
  animateEnter: boolean
  /** App 请求回首页：true → 播退场 → `onExitReady('home')`（幂等） */
  exitRequest: boolean
  /** 仅用于错误卡按钮文案：`tabs.length === 1` →「回首页」，否则「关闭此标签」 */
  isOnlyTab: boolean
  /**
   * 「在新标签页打开」（T04 · docs/67 §3.1）：传目标目录链（子文件夹 = 当前层 + 名、
   * 面包屑 = 该段前缀、根 = `[]`）。App 内部调 openTab 纯函数（追加末尾并激活）。
   */
  onOpenInNewTab: (segments: readonly string[]) => void
  /** 已达 `MAX_PINNED_TABS`：三处菜单项置灰 + title（上限 notice 只由 App 发） */
  newTabBlocked: boolean
}

/** 删除撤销条时长（秒；docs/61 批注：与库内一致 5 秒） */
const UNDO_BAR_SECONDS = 5

/**
 * 图标视图的 4 档几何（2026-12-01 用户需求②：超大 / 大 / 中 / 小）。
 *
 * 三条硬口径，改之前先读：
 * 1. **类名必须是完整字面量**。Tailwind 是扫描源码生成 CSS 的，`minmax(${px}px,1fr)`
 *    这种运行期拼接一个都扫不到 → 规则根本不生成 → 4 档全塌成一列
 *    （`AssetGrid.GRID_COLS` 当年就是靠三个字面量才成立的，同款约束）。
 * 2. **`md` 逐像素等于改造前的硬编码值**：112px 列 / `gap-x-4`(16) / `gap-y-3`(12) /
 *    `h-14 w-14`(56) 磁贴 / 24px 图标。老档里没有 `gridSize` 字段 → 归一化回落 `md`，
 *    升级后界面一个像素都不许挪（否则等于把所有人的界面悄悄改了一遍）。
 * 3. 另外三档按「磁贴始终约占列宽一半」的手感推：列宽 160 / 136 / 88，磁贴 88 / 72 / 44。
 *    相邻档列宽差 ≥ 24px，一屏行数肉眼可辨，用户切了才看得出效果。
 *
 * 名字区（12px / 15px 行高 / 预留两行 30px）四档统一不动：字号跟着档位变，等于
 * 「切大图」一下改两件事，而且主库卡片标题是固定字号，两处对不上会显得脏。
 */
const PINNED_GRID_METRICS: Record<
  PinnedGridSize,
  { cols: string; tile: string; icon: number }
> = {
  /** 超大：160px 列 / gap 20×16 / 磁贴 88 / 图标 36 */
  xl: {
    cols: 'grid-cols-[repeat(auto-fill,minmax(160px,1fr))] gap-x-5 gap-y-4',
    tile: 'h-[88px] w-[88px]',
    icon: 36
  },
  /** 大：136px 列 / gap 18×14 / 磁贴 72 / 图标 30 */
  lg: {
    cols: 'grid-cols-[repeat(auto-fill,minmax(136px,1fr))] gap-x-[18px] gap-y-[14px]',
    tile: 'h-[72px] w-[72px]',
    icon: 30
  },
  /** 中 = 改造前唯一一档（112px 列 / gap 16×12 / 磁贴 56 / 图标 24），逐像素不许动 */
  md: {
    cols: 'grid-cols-[repeat(auto-fill,minmax(112px,1fr))] gap-x-4 gap-y-3',
    tile: 'h-14 w-14',
    icon: 24
  },
  /** 小：88px 列 / gap 12×10 / 磁贴 44 / 图标 20 */
  sm: {
    cols: 'grid-cols-[repeat(auto-fill,minmax(88px,1fr))] gap-x-3 gap-y-[10px]',
    tile: 'h-11 w-11',
    icon: 20
  }
}

/** 档位中文名：工具行按钮与弹出菜单共用一份，避免两处文案漂移（仓库反复踩过两张表） */
const PINNED_GRID_SIZE_LABEL: Record<PinnedGridSize, string> = {
  xl: '超大',
  lg: '大',
  md: '中',
  sm: '小'
}

/** 菜单/按钮里的档位顺序：从大到小，与用户话术「超大、大、中、小」一致 */
const PINNED_GRID_SIZE_ORDER: ReadonlyArray<PinnedGridSize> = ['xl', 'lg', 'md', 'sm']

/**
 * 退场动画时长（ms）。⚠️ 唯一时间来源：`pinned-enter.css` 的
 * `.pinned-browser-out` 时长必须与它一致（reduce 兜底那条除外），否则
 * JS 按这里计时卸载，动画会被掐断或白等。
 */
const EXIT_ANIM_MS = 150

const MENU_ICON_PLUS_BROWSER = ['M12 5.5v13', 'M5.5 12h13'] as const

/** 框选起手阈值（px，与资产网格同口径） */
const MARQUEE_MIN_PX = 4

/** 框选起手豁免：条目本体 / 任何控件上的按下不算空白（条目点击是选择手势） */
const PIN_MARQUEE_IGNORE_SELECTOR = [
  '[data-pin-entry]',
  '[role="button"]',
  'button',
  'a',
  'input',
  'select',
  'textarea'
].join(',')

/** 框选运行期状态（全放 ref：拖动过程零 React 重渲染，同资产网格） */
interface PinMarqueeDrag {
  container: HTMLElement
  anchor: { x: number; y: number }
  startClient: { x: number; y: number }
  lastClient: { x: number; y: number }
  armed: boolean
  additive: boolean
  snapshot: string[]
  rects: Map<string, BoxRect>
  applied: string
  detach: () => void
}

/** 视口坐标 → 滚动容器内容坐标 */
function toContentPoint(
  container: HTMLElement,
  clientX: number,
  clientY: number
): { x: number; y: number } {
  const r = container.getBoundingClientRect()
  return { x: clientX - r.left + container.scrollLeft, y: clientY - r.top + container.scrollTop }
}

/** 采集已渲染条目的矩形快照（内容坐标；条目 id = 条目名，同层唯一） */
function snapshotEntryBoxes(container: HTMLElement): Map<string, BoxRect> {
  const boxes = new Map<string, BoxRect>()
  const base = container.getBoundingClientRect()
  const sl = container.scrollLeft
  const st = container.scrollTop
  container.querySelectorAll<HTMLElement>('[data-pin-entry][data-name]').forEach((el) => {
    const name = el.dataset.name
    if (!name) return
    const r = el.getBoundingClientRect()
    boxes.set(name, {
      left: r.left - base.left + sl,
      top: r.top - base.top + st,
      right: r.right - base.left + sl,
      bottom: r.bottom - base.top + st
    })
  })
  return boxes
}

/** 判断按键目标是否在输入控件里（Backspace / F2 等全局键必须让路） */
function isTypingTarget(target: EventTarget | null): boolean {
  const el = target as HTMLElement | null
  if (!el || typeof el.tagName !== 'string') return false
  return (
    el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.isContentEditable === true
  )
}

export function PinnedFolderBrowser(props: PinnedFolderBrowserProps): ReactElement {
  const { pinId, pinName, initialSnapshot, onSnapshotChange, onExitReady, animateEnter, exitRequest, isOnlyTab, onOpenInNewTab, newTabBlocked } = props
  // `tabId` 只给 App 做 key / 日志与 onExitReady 身份绑定（§3.2 契约），
  // 本体不进任何渲染分支 —— 故不在 destructure 里，直接闭包引用。
  const tabIdRef = useRef(props.tabId)
  tabIdRef.current = props.tabId
  /* ── 导航：历史栈是唯一状态源，segments = 当前游标快照 ─────────────────── */
  // S2：初值来自父持有的快照（挂载时读一次，父永不回灌）。切标签重挂载时，
  // 这里恢复的就是上个标签离开时的路径链（游标位置原样保留）。
  const [history, setHistory] = useState<PinnedHistory>(() => initialSnapshot.history)
  const segments = useMemo(() => [...(history.stack[history.index] ?? [])], [history])
  const relPath = segments.join('/')

  /* ── 目录内容 ─────────────────────────────────────────────────────────── */
  const [entries, setEntries] = useState<FsEntry[]>([])
  const [truncated, setTruncated] = useState(false)
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState<string | null>(null)
  const [refreshTick, setRefreshTick] = useState(0)

  /* ── 拖放落点（2026-12-02，docs/64 §2.2 R4/R5）──────────────────────────
   *
   * 落点声明直接挂在 DOM 上（`data-drop-*`），由 App 的全窗分派器识别 ——
   * 本组件**不自己实现 onDrop**：三个入口（全窗 / 钉选卡 / 这里）共用 store 的
   * `runDropPlan`，各写一份 `switch` 必然出现"卡片上按 Shift 是移动、这里却是复制"。
   *
   * 落地后刷新列表：订阅 `pinnedDropVersion`（落位成功 / 就地解压后 +1）。
   * 只看**本 pin** 的变更 —— 别的钉选目录放了东西不该让这一层白刷一次 readdir。
   */
  const dropVersion = useVault((s) => s.pinnedDropVersion)
  const dropPinId = useVault((s) => s.pinnedDrop?.pinId ?? null)
  useEffect(() => {
    if (dropPinId !== pinId) return
    setRefreshTick((t) => t + 1)
  }, [dropVersion, dropPinId, pinId])
  /** 当前层的显示名（R4 落点文案「放入：xxx」用；根层 = 钉选名） */
  const currentDirName = segments.length > 0 ? segments[segments.length - 1]! : pinName

  /* ── S3：history 上行（每次导航一次；标签标题要实时跟着路径变）────────────
   * 挂载首跑跳过（firstRef）：快照初值 App 已经知道，再发一遍只是噪音。
   * 上行不是"让父控制"—— history 的运行期真值仍在本组件（docs/67 §0.2 #3），
   * 父只把它当持久化副本（标签标题 + 卸载兜底）。 */
  const firstHistoryRunRef = useRef(true)
  useEffect(() => {
    if (firstHistoryRunRef.current) {
      firstHistoryRunRef.current = false
      return
    }
    onSnapshotChange({ history })
  }, [history, onSnapshotChange])

  /* ── S4：卸载提交（selected / scrollTop / history 幂等兜底）───────────────
   * 与卸载原因**完全无关**：切标签（写回自己）、关标签（patchTab 对已删 id
   * 幂等返回，不复活）、回首页（正是"保留标签"想要的还原数据）三条路共用。
   * refs 在渲染期赋值：historyRef 在此；selectedRef 复用下方框选那个（同样
   * 渲染期同步）；scrollTopRef 只由滚动监听写（S5），零重渲染。 */
  const historyRef = useRef<PinnedHistory>(history)
  historyRef.current = history
  const scrollTopRef = useRef<number>(initialSnapshot.scrollTop)
  useEffect(
    () => () => {
      onSnapshotChange({
        history: historyRef.current,
        selected: [...selectedRef.current],
        scrollTop: scrollTopRef.current
      })
    },
    // 仅卸载时执行一次；onSnapshotChange 契约要求稳定引用，不进依赖；
    // selectedRef 声明在下方（框选段），cleanup 在卸载期执行时必然已初始化
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  )

  /**
   * R5：**子文件夹**行 / 格子 = "放进这个子夹"。
   *
   * 只给目录：文件不是落点（往一张图里放东西没有意义），也不该让文件行抢走
   * 父层 R4 的落点语义 —— 空白处是"放这一层"，行上是"放这个子夹"，两者必须分清。
   */
  const entryDropAttrs = (entry: FsEntry): Record<string, string> =>
    entry.isDir
      ? {
          [DROP_ZONE_ATTR]: 'pin-entry',
          [DROP_PIN_ATTR]: pinId,
          [DROP_DIRREL_ATTR]: relPath,
          [DROP_ENTRY_ATTR]: entry.name
        }
      : {}

  /* ── 偏好（按 pin 记忆，持久化到 Settings.pinnedViewPrefs）──────────── */
  const pinnedPrefsMap = useVault((s) => s.settings?.pinnedViewPrefs)
  const prefs = useMemo(
    () => pinnedPrefsMap?.[pinId] ?? DEFAULT_PINNED_VIEW_PREFS,
    [pinnedPrefsMap, pinId]
  )
  const patchPrefs = patchPinnedViewPrefs

  /* ── customOrder 接线（docs/69 §2.4）：只在 sortKey === 'custom' 时读 ────
   *
   * ⚠️ 硬约束③：`customOrder` 依赖不能无条件放进 useMemo 依赖数组，否则每次拖拽
   * （patchPinnedEntryOrder 乐观更新 → settings 变）都重排所有条目。只有 sortKey 是
   * 'custom' 时才把 customOrder 作为第三参传入。
   */
  const orderMap = useVault((s) => s.settings?.pinnedEntryOrder)
  const customOrder = useMemo(
    () => (prefs.sortKey === 'custom' ? getPinnedEntryOrder(orderMap, pinId, relPath) : undefined),
    // 只在 sortKey 为 custom 时读 orderMap，否则依赖 orderMap 会造成不必要的重算
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [prefs.sortKey, orderMap, pinId, relPath]
  )
  const sortedEntries = useMemo(
    () => sortPinnedEntries(entries, prefs, customOrder),
    [entries, prefs, customOrder]
  )
  const sortedNames = useMemo(() => sortedEntries.map((e) => e.name), [sortedEntries])

  /* ── 列表视图 · 名称列宽（2026-12-01 用户需求：列宽可拖 + 记住 + 双击复位）─────
   *
   * 为什么宽度走 CSS 变量而不是直接给表头/行写死内联宽度：表头与几百条数据行是
   * **两处**独立的 JSX，只有一个变量能保证它们永远同步（这类改动最经典的 bug 就是
   * 表头动了行没动、或行动了表头没动，列从此错位）。变量挂在包住表头 + 全部行的
   * 那个 flex 容器上，一次赋值两边同时生效。
   *
   * 为什么拖动过程中不 `setState`：几百行的目录每帧重渲染整张表会掉帧；
   * 拖动时直接改根节点上的变量（纯样式，不触 React），松手才提交到 state + 落盘。
   */
  const nameWidthSetting = useVault((s) => s.settings?.pinnedListNameWidth)
  const [nameWidth, setNameWidth] = useState(() => clampPinnedListNameWidth(nameWidthSetting))
  const [resizing, setResizing] = useState(false)
  /** 列表根节点（承载 `--pl-name-w`）：拖动时直接改它的 style，不经过 React */
  const listRootRef = useRef<HTMLDivElement>(null)
  /** 拖动运行期状态（全放 ref：pointermove 里不能有会触发渲染的写入） */
  const resizeRef = useRef<{ startX: number; startWidth: number; pointerId: number } | null>(null)
  /** 最新目标宽度（clamp 后）：松手时用它提交，不必再算一遍 */
  const resizeWidthRef = useRef(0)
  const resizeRafRef = useRef<number | null>(null)

  /** 外部设置变化（读档回包 / 别处写入）→ 同步本地宽度；拖动中不抢手柄 */
  useEffect(() => {
    if (resizeRef.current !== null) return
    setNameWidth(clampPinnedListNameWidth(nameWidthSetting))
  }, [nameWidthSetting])

  /** 卸载前把待落盘的列宽立刻写掉（拖完马上按 Esc 回首页也不丢） */
  useEffect(() => () => flushPinnedListNameWidth(), [])

  const startNameResize = (e: ReactPointerEvent<HTMLDivElement>): void => {
    // 拖动不是「点表头排序」：按下就掐掉冒泡，否则一次拖动会顺手把排序改掉
    e.preventDefault()
    e.stopPropagation()
    resizeRef.current = { startX: e.clientX, startWidth: nameWidth, pointerId: e.pointerId }
    resizeWidthRef.current = nameWidth
    // 捕获指针：手滑出这 6px 的窄条也不中断（资源管理器同感）
    e.currentTarget.setPointerCapture?.(e.pointerId)
    setResizing(true)
  }

  const moveNameResize = (e: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = resizeRef.current
    if (drag === null) return
    resizeWidthRef.current = clampPinnedListNameWidth(
      drag.startWidth + (e.clientX - drag.startX)
    )
    // rAF 节流：一帧最多写一次样式（pointermove 一帧可能来 3–5 次）
    if (resizeRafRef.current !== null) return
    resizeRafRef.current = window.requestAnimationFrame(() => {
      resizeRafRef.current = null
      listRootRef.current?.style.setProperty('--pl-name-w', `${resizeWidthRef.current}px`)
    })
  }

  /** 松手：提交到 state（React 接管变量）+ 落盘（防抖桥，拖动过程一次都没写） */
  const endNameResize = (e: ReactPointerEvent<HTMLDivElement>): void => {
    const drag = resizeRef.current
    if (drag === null) return
    resizeRef.current = null
    if (resizeRafRef.current !== null) {
      window.cancelAnimationFrame(resizeRafRef.current)
      resizeRafRef.current = null
    }
    if (e.currentTarget.hasPointerCapture?.(drag.pointerId)) {
      e.currentTarget.releasePointerCapture(drag.pointerId)
    }
    const final = clampPinnedListNameWidth(resizeWidthRef.current)
    setNameWidth(final)
    // 只是点了一下把手（没挪）= 宽度没变：不要为了一次误触多写一次 settings.json
    if (final !== nameWidth) patchPinnedListNameWidth(final)
    setResizing(false)
  }

  /** 双击复位（资源管理器同款）：回到默认 360 */
  const resetNameWidth = (e: ReactMouseEvent<HTMLDivElement>): void => {
    e.preventDefault()
    e.stopPropagation()
    setNameWidth(DEFAULT_PINNED_LIST_NAME_WIDTH)
    if (nameWidth !== DEFAULT_PINNED_LIST_NAME_WIDTH) {
      patchPinnedListNameWidth(DEFAULT_PINNED_LIST_NAME_WIDTH)
    }
  }

  /* ── 选择 ─────────────────────────────────────────────────────────────── */
  // S2：初值来自快照（`selected` 在 App 侧是名字数组，本地真值仍是 Set）。
  // 名字是否仍存在由 S8 的"加载完裁剪"兜底（目录被外部改过时防幽灵计数）。
  const [selected, setSelected] = useState<Set<string>>(
    () => new Set(initialSnapshot.selected)
  )
  const anchorRef = useRef<string | null>(null)
  const clearSelection = useCallback((): void => {
    setSelected(new Set())
    anchorRef.current = null
  }, [])

  /* ── 浮层 / 编辑 / 反馈 ───────────────────────────────────────────────── */
  const [menu, setMenu] = useState<
    { kind: 'entry'; x: number; y: number; targets: FsEntry[] } | {
      kind: 'blank'
      x: number
      y: number
    } | null
  >(null)
  const [sortMenuAt, setSortMenuAt] = useState<{ x: number; y: number } | null>(null)
  /**
   * 「属性」弹窗要看的那个条目（2026-12-03，docs/69 §4.2 / §4.5）。
   *
   * 只存 `FsEntry`（name / isDir / size / mtimeMs）—— **绝对路径不进这里**：
   * 弹窗自己经 `entryProps` 通道拿 absPath，且只活在弹窗的局部 state 里
   * （关掉即随组件卸载销毁），不进 store、不进标签页快照。
   */
  const [propsEntry, setPropsEntry] = useState<FsEntry | null>(null)
  /** 图标大小浮层（2026-12-01）：与排序浮层同一个外壳、同一条 Esc 层语义 */
  const [sizeMenuAt, setSizeMenuAt] = useState<{ x: number; y: number } | null>(null)
  const [dialog, setDialog] = useState<
    { kind: 'delete'; targets: FsEntry[] } | {
      kind: 'ad'
      entry: FsEntry
    } | null
  >(null)
  const [renaming, setRenaming] = useState<string | null>(null)
  const [renameDraft, setRenameDraft] = useState('')
  const [renameConflict, setRenameConflict] = useState(false)
  const [creating, setCreating] = useState(false)
  const [createDraft, setCreateDraft] = useState('')
  const [createConflict, setCreateConflict] = useState<null | 'exists' | 'invalid'>(null)
  /** 删除撤销条：`tokens` = 本批进软件内隐藏回收区、可真实还原的条目 token */
  const [undoBar, setUndoBar] = useState<{
    count: number
    first: string
    startedAt: number
    tokens: string[]
    /**
     * 粘贴的逆操作（2026-12-02）：这批条目的**名字**。有值 = 这条撤销条是"粘贴"的，
     * 点撤销 = 把它们移入回收站（纯新增的逆操作，确定且幂等 —— 与"重新归类不做撤销"
     * 不冲突，判据见 `logic/pinnedClipboard.ts` / docs/25 P6 那张对照表）。
     */
    pasteNames?: string[]
  } | null>(null)
  /** 系统剪贴板快照（菜单渲染时**同步**读缓存，不在渲染里起子进程） */
  const [clipSnap, setClipSnap] = useState<ClipboardSnapshot | null>(() => clipboardSnapshotSync())

  /**
   * 预取剪贴板快照。
   *
   * 为什么不在菜单渲染里读：读一次要起 PowerShell（200–500ms），同步等会让右键明显
   * 卡一下 —— 那会被当"菜单卡顿"报上来。这里在**挂载时**与**窗口重新获得焦点时**
   * （= 用户刚从资源管理器复制完切回来）各取一次，菜单只用缓存。
   */
  const refreshClipboard = useCallback((): void => {
    void ensureClipboardSnapshot().then(setClipSnap)
  }, [])
  useEffect(() => {
    refreshClipboard()
    window.addEventListener('focus', refreshClipboard)
    return () => window.removeEventListener('focus', refreshClipboard)
  }, [refreshClipboard])
  const [undoSecondsLeft, setUndoSecondsLeft] = useState(UNDO_BAR_SECONDS)
  const [scrollTarget, setScrollTarget] = useState<string | null>(null)
  /** 工具行「回收站」入口：打开钉选目录回收区面板（面板自己占一层 Esc 栈） */
  const [trashOpen, setTrashOpen] = useState(false)

  /* ── 空格 Quick Look：浮层目标 = 当前层文件名（null = 关闭）──────────── */
  const [quickLookName, setQuickLookName] = useState<string | null>(null)

  const setNotice = useVault((s) => s.setNotice)
  /** 写通道探针（未就绪 → 写操作按钮置灰；主进程落地后自动接通） */
  const writeApi = pinnedWriteApi()

  /* ── 转场（pinned-enter.css）：入场挂载即播；退场先播再卸载 ─────────────── */
  const [exiting, setExiting] = useState(false)
  const exitingRef = useRef(false)
  const closeTimerRef = useRef<number | null>(null)
  useEffect(
    () => () => {
      // 卸载兜底：退场计时器还挂着就清掉（正常路径 onClose 后组件整体卸载，无害）
      if (closeTimerRef.current !== null) window.clearTimeout(closeTimerRef.current)
    },
    []
  )
  /**
   * 卸载前把待写的视图 / 排序偏好立刻落盘：用户点完「图标视图」就按 Esc 回首页
   * （甚至直接关窗）时，300ms 防抖窗口里的最后一次点击不能丢。
   */
  useEffect(() => () => flushPinnedViewPrefs(), [])
  /**
   * 统一退出函数（转场批 → T03 收口）：Esc 层栈 / 错误卡 / 标签栏「回首页」的
   * 150ms 退场都走这里，动画结束后把 **(tabId, intent)** 交给 App：
   * - 'close' = 浏览器自己发起（Esc 最外层 / 错误卡）→ App `closePinnedTab`；
   * - 'home'  = App 请求回首页（标签栏按钮，只切视图）→ App `enterHomeView`。
   * 幂等：退场进行中再触发任何一条都忽略，不重复计时。
   *
   * ⚠️ 转场身份铁律：150ms 后回调时**必须带上发起退场时的本标签 tabId**，绝不
   * 让 App 事后读 `activeId` —— 退场期间用户可能已经点了另一个标签（或首页），
   * 按新的 activeId 关就会关错标签。
   */
  const requestExit = useCallback(
    (intent: 'close' | 'home'): void => {
      if (exitingRef.current) return
      exitingRef.current = true
      setExiting(true)
      const exitingTabId = tabIdRef.current
      closeTimerRef.current = window.setTimeout(() => onExitReady(exitingTabId, intent), EXIT_ANIM_MS)
    },
    [onExitReady]
  )

  /** 兼容旧调用点名字（Esc / 错误卡仍写 requestClose），语义 = 浏览器自己请求关闭 */
  const requestClose = useCallback((): void => requestExit('close'), [requestExit])

  /** App 通过 `exitRequest` 请求回首页（标签栏按钮）：只切视图，不删标签 */
  useEffect(() => {
    if (exitRequest) requestExit('home')
  }, [exitRequest, requestExit])

  /** Esc 层栈：本视图占一层。有选中先清选中，其次才关浏览器回首页（A13 批注） */
  const escDepth = useEscLayer(
    useCallback(() => {
      if (selected.size > 0) {
        clearSelection()
        return
      }
      requestClose()
    }, [selected.size, clearSelection, requestClose]),
    true
  )

  /* ── 列目录（下钻 / 回跳 / 刷新共用；cancelled 挡快速连点竞态）────────── */
  useEffect(() => {
    let cancelled = false
    setLoading(true)
    setError(null)
    void window.modvault
      .listPinnedDir({ pinId, relPath })
      .then((result) => {
        if (cancelled) return
        if (result.ok) {
          setEntries(result.entries)
          setTruncated(result.truncated === true)
          setLoading(false)
        } else {
          setEntries([])
          setTruncated(false)
          setError(result.error)
          setLoading(false)
        }
      })
      .catch(() => {
        if (cancelled) return
        setEntries([])
        setTruncated(false)
        setError('读取文件夹失败，请重试')
        setLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [pinId, relPath, refreshTick])

  /* ── S8 ①：加载完成后裁剪失效选中（防"已选 2 项"但列表里没有这 2 项）──────
   * 目录可能被外部（资源管理器 / 另一个标签）改过 —— 快照恢复的选中名若在当前
   * 层已不存在，UI 上的"已选 N 项"就是幽灵计数。只在首次加载后跑一次：
   * 之后用户自己的选择动作（全选/框选）不该被它干扰。 */
  const selectionPrunedRef = useRef(false)
  useEffect(() => {
    if (selectionPrunedRef.current) return
    if (loading || error !== null) return
    selectionPrunedRef.current = true
    if (selected.size === 0) return
    const valid = new Set(entries.map((e) => e.name))
    const next = [...selected].filter((n) => valid.has(n))
    if (next.length !== selected.size) {
      setSelected(new Set(next))
      if (anchorRef.current !== null && !valid.has(anchorRef.current)) anchorRef.current = null
    }
    // 依赖刻意收窄：只在"从 loading → 完成"的那一次跑（快照裁剪，非实时校验）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, error])

  /**
   * 换层清选择（不同层之间选择语义不延续，资源管理器同行为）。
   *
   * ⚠️ S6 首帧豁免（docs/67 §8.1 坑 #1）：effect 在挂载时也会跑一次 —— 若不加
   * `prevRelPathRef` 判断，切回标签时快照刚恢复的选中**当场被抹掉**。两处代码
   * 单看都对，只有连起来错。判据是"relPath 真的变了"而不是"跑了一次"。
   */
  const prevRelPathRef = useRef<string | null>(null)
  useEffect(() => {
    if (prevRelPathRef.current === null) {
      // 首帧（挂载）：快照刚恢复的选中不能清 —— 豁免这一次
      prevRelPathRef.current = relPath
      return
    }
    if (prevRelPathRef.current !== relPath) {
      prevRelPathRef.current = relPath
      clearSelection()
    }
  }, [relPath, clearSelection])

  /** 换层 / 刷新时兜底关掉 Quick Look（浮层开着时正常操作不到这里，防竞态） */
  useEffect(() => {
    setQuickLookName(null)
  }, [relPath, refreshTick])

  /** 新建/重命名成功后滚动到新项（block:'nearest' 不打扰当前视野） */
  const listRef = useRef<HTMLDivElement>(null)
  useEffect(() => {
    if (scrollTarget === null) return
    const container = listRef.current
    if (!container) return
    const el = [...container.querySelectorAll<HTMLElement>('[data-pin-entry][data-name]')].find(
      (n) => n.dataset.name === scrollTarget
    )
    if (el) el.scrollIntoView({ block: 'nearest' })
    setScrollTarget(null)
  }, [scrollTarget, entries])

  /* ── S5 ①：滚动采集（只写 ref，零重渲染；快照在卸载时一次提交）────────── */
  const scrollTopRestoredRef = useRef(false)
  useEffect(() => {
    const container = listRef.current
    if (container === null) return
    const onScroll = (): void => {
      scrollTopRef.current = container.scrollTop
    }
    container.addEventListener('scroll', onScroll, { passive: true })
    return () => container.removeEventListener('scroll', onScroll)
  }, [])

  /* ── S5 ②：滚动恢复（一次性，刷新 / 换层不再跳）───────────────────────────
   * 必须是 useLayoutEffect + `loading === false`：早于这个时机 DOM 里只有
   * "正在读取…"一行，scrollHeight 撑不满，写 scrollTop 会被浏览器夹到 0
   * （静默失败）；用 useEffect（paint 之后）列表会先在顶部画一帧再跳，闪一下。
   * 条件里带 `error === null`：错误态没有滚动容器（listRef 为 null）。
   * 刷新（refreshTick）不重置 restoredRef —— 一次性恢复，之后的滚动都是用户自己的。 */
  useLayoutEffect(() => {
    if (scrollTopRestoredRef.current) return
    if (loading || error !== null) return
    const container = listRef.current
    if (container === null) return
    scrollTopRestoredRef.current = true
    container.scrollTop = initialSnapshot.scrollTop
    // 依赖刻意收窄到 loading/error：initialSnapshot 是挂载期只读一次的快照（§3.2）
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loading, error])

  /* ── 导航动作（pushHistory 对同层跳转去重；回跳清前进记录）────────────── */
  const navigate = useCallback((segs: readonly string[]): void => {
    setHistory((h) => pushHistory(h, segs))
  }, [])
  const goUp = useCallback((): void => {
    setHistory((h) => {
      const cur = h.stack[h.index] ?? []
      if (cur.length === 0) return h
      return pushHistory(h, cur.slice(0, -1))
    })
  }, [])
  const goBack = useCallback((): void => {
    setHistory((h) => historyBack(h) ?? h)
  }, [])
  const goForward = useCallback((): void => {
    setHistory((h) => historyForward(h) ?? h)
  }, [])
  const refresh = useCallback((): void => {
    setRefreshTick((t) => t + 1)
  }, [])

  /* ── 打开条目（站方推广文件先弹确认层）───────────────────────────────── */
  const openFileDirect = useCallback(
    (name: string): void => {
      const childRel = [...segments, name].join('/')
      void window.modvault
        .openPinnedEntry({ pinId, relPath: childRel })
        .then((result) => {
          if (!result.ok) setNotice(result.error, 'error')
        })
        .catch(() => setNotice('打开文件失败，请重试', 'error'))
    },
    [pinId, segments, setNotice]
  )
  const openEntry = useCallback(
    (entry: FsEntry): void => {
      if (entry.isDir) {
        navigate([...segments, entry.name])
        return
      }
      if (isAdFileName(entry.name)) {
        setDialog({ kind: 'ad', entry })
        return
      }
      openFileDirect(entry.name)
    },
    [navigate, segments, openFileDirect]
  )

  /* ── 写操作（全部过 pinnedWriteApi 探针；未就绪置灰 + toast）──────────── */
  const guardWrite = useCallback((): boolean => {
    if (pinnedWriteApi() === null) {
      setNotice(WRITE_NOT_READY_NOTICE)
      return false
    }
    return true
  }, [setNotice])

  const copyEntryPath = useCallback(
    (entry: FsEntry): void => {
      const text = [...segments, entry.name].join('/')
      void navigator.clipboard
        .writeText(text)
        .then(() => setNotice('已复制路径'))
        .catch(() => setNotice('复制失败', 'error'))
    },
    [segments, setNotice]
  )

  const startRename = useCallback(
    (name: string): void => {
      if (!guardWrite()) return
      setRenaming(name)
      setRenameDraft(name)
      setRenameConflict(false)
    },
    [guardWrite]
  )

  const startCreate = useCallback((): void => {
    if (!guardWrite()) return
    setCreating(true)
    setCreateDraft('')
    setCreateConflict(null)
  }, [guardWrite])

  /** 新建文件夹确认（Enter；空名取消 / 重名行内红框，不弹窗） */
  const commitCreate = useCallback((): void => {
    const name = createDraft.trim()
    if (name === '') {
      setCreating(false)
      return
    }
    if (nameExists(sortedNames, name)) {
      setCreateConflict('exists')
      return
    }
    const api = pinnedWriteApi()
    if (api === null) return
    void api
      .makePinnedDir({ pinId, dirRel: relPath, name })
      .then((result) => {
        if (result.ok) {
          setCreating(false)
          setCreateConflict(null)
          setNotice(`已新建文件夹「${name}」`)
          setScrollTarget(result.entry.name)
          refresh()
        } else if (result.reason === 'exists') {
          setCreateConflict('exists')
        } else {
          setCreateConflict(result.reason === 'invalid' ? 'invalid' : null)
          setNotice(result.error, 'error')
        }
      })
      .catch(() => setNotice('新建文件夹失败，请重试', 'error'))
  }, [pinId, createDraft, sortedNames, relPath, refresh, setNotice])

  /** 行内重命名确认（Enter；未改动 / 空名取消；冲突行内红框） */
  const commitRename = useCallback((): void => {
    if (renaming === null) return
    const newName = renameDraft.trim()
    const old = renaming
    setRenaming(null)
    if (newName === '' || newName === old) return
    if (nameExists(sortedNames, newName, old)) {
      setNotice('名称已存在', 'error')
      return
    }
    const api = pinnedWriteApi()
    if (api === null) return
    void api
      .renamePinnedEntry({ pinId, dirRel: relPath, oldName: old, newName })
      .then((result) => {
        if (result.ok) {
          setNotice(`已重命名为「${newName}」`)
          setScrollTarget(result.entry.name)
          refresh()
        } else {
          setNotice(result.error, 'error')
        }
      })
      .catch(() => setNotice('重命名失败，请重试', 'error'))
  }, [pinId, renaming, renameDraft, sortedNames, relPath, refresh, setNotice])

  /** 删除（确认层 → trashPinnedEntries → 撤销条；失败项汇总进 notice） */
  const commitDelete = useCallback(
    (targets: readonly FsEntry[]): void => {
      const api = pinnedWriteApi()
      if (api === null) return
      const names = targets.map((t) => t.name)
      void api
        .trashPinnedEntries({ pinId, dirRel: relPath, names })
        .then((result) => {
          refresh()
          if (result.ok) {
            if (result.failed.length === 0) {
              // `trashed` 逐项标明去向：token = 进软件内隐藏回收区（可撤销还原），
              // token:null = 进系统回收站（本版本只能刷新，不假装修复）。
              // 可选读法兜住「旧包主进程未回传 trashed」的场景，避免 undefined.filter 崩溃。
              const trashed: readonly FsTrashedItem[] =
                (result as Extract<typeof result, { ok: true }> & { trashed?: readonly FsTrashedItem[] })
                  .trashed ?? []
              const tokens = trashed
                .filter((item) => typeof item.token === 'string' && (item.token as string).length > 0)
                .map((item) => item.token as string)
              setUndoBar({
                count: names.length,
                first: names[0] ?? '',
                startedAt: Date.now(),
                tokens
              })
              clearSelection()
            } else {
              const summary = result.failed
                .slice(0, 3)
                .map((f) => `${f.name}：${f.message}`)
                .join('；')
              setNotice(
                result.failed.length === names.length
                  ? `删除失败：${summary}`
                  : `已删除 ${names.length - result.failed.length} 项，${result.failed.length} 项失败：${summary}`,
                'error'
              )
            }
          } else {
            setNotice(result.error, 'error')
          }
        })
        .catch(() => setNotice('删除失败，请重试', 'error'))
    },
    [pinId, relPath, refresh, setNotice, clearSelection]
  )

  /** 撤销条「撤销」：有 token 则逐个真实还原；否则只刷新（系统回收站不可程序化反悔） */
  const performUndo = useCallback((): void => {
    const bar = undoBar
    setUndoBar(null)
    if (bar === null) return
    // 粘贴的撤销（2026-12-02）：逆操作 = 把刚粘出来的这几项移入回收站。
    // 为什么它可以有撤销条、而「重新归类」没有 —— 判据是**逆操作是否确定且幂等**：
    // 粘贴是纯新增，删掉新增物就真的回到原状；重新归类做不到（分类/材质参数已丢）。
    // 完整对照见 docs/25 P6 那张表，别拿 docs/64 决策 4 来砍这一条。
    if (bar.pasteNames !== undefined) {
      const api = pinnedWriteApi()
      if (api === null) {
        setNotice(WRITE_NOT_READY_NOTICE)
        return
      }
      void api
        .trashPinnedEntries({ pinId, dirRel: relPath, names: bar.pasteNames })
        .then((res) => {
          refresh()
          if (!res.ok) setNotice(res.error, 'error')
          else if (res.failed.length > 0) setNotice(`${res.failed.length} 项未能撤销`, 'error')
        })
        .catch(() => setNotice('撤销失败，请重试', 'error'))
      return
    }
    if (bar.tokens.length === 0) {
      refresh()
      return
    }
    const api = pinnedWriteApi()
    if (api === null) {
      setNotice(WRITE_NOT_READY_NOTICE)
      refresh()
      return
    }
    // 逐个还原（不并行：主进程同名冲突处理有顺序语义），失败项汇总但不阻断其余
    void (async (): Promise<void> => {
      const failures: string[] = []
      for (const token of bar.tokens) {
        try {
          const res = await api.restorePinnedTrash({ pinId, token })
          if (!res.ok) failures.push(res.error)
        } catch {
          failures.push('还原请求失败')
        }
      }
      refresh()
      if (failures.length > 0) {
        setNotice(`部分项目恢复失败：${failures.slice(0, 3).join('；')}`, 'error')
      }
    })()
  }, [undoBar, pinId, relPath, refresh, setNotice])

  const compressTargets = useCallback(
    (targets: readonly FsEntry[]): void => {
      const api = pinnedWriteApi()
      if (api === null) return
      void api
        .compressPinnedEntries({ pinId, dirRel: relPath, names: targets.map((t) => t.name) })
        .then((result) => {
          if (result.ok) {
            setNotice(`已压缩为「${result.zipName}」`)
            refresh()
          } else {
            setNotice(result.error, 'error')
          }
        })
        .catch(() => setNotice('压缩失败，请重试', 'error'))
    },
    [pinId, relPath, refresh, setNotice]
  )

  const extractEntry = useCallback(
    (entry: FsEntry): void => {
      const api = pinnedWriteApi()
      if (api === null) return
      void api
        .extractPinnedArchive({ pinId, dirRel: relPath, name: entry.name })
        .then((result) => {
          if (result.ok) {
            setNotice(`已解压到文件夹「${result.dirName}」`)
            refresh()
          } else {
            setNotice(result.error, 'error')
          }
        })
        .catch(() => setNotice('解压失败，请重试', 'error'))
    },
    [pinId, relPath, refresh, setNotice]
  )

  const openWith = useCallback(
    (entry: FsEntry): void => {
      const api = pinnedWriteApi()
      if (api === null) return
      void api
        .openPinnedEntryWith({ pinId, dirRel: relPath, name: entry.name })
        .then((result) => {
          if (!result.ok) setNotice(result.error, 'error')
        })
        .catch(() => setNotice('打开失败，请重试', 'error'))
    },
    [pinId, relPath, setNotice]
  )

  /**
   * 「在资源管理器中显示」。
   *
   * ★ 2026-11-25 修（用户实测：「右键选择"在资源管理器显示"时，弹开的并不是现在我
   *   右键点击的这个文件所在的文件夹」）：原来这里复用 `home:pinnedOpen`，那个通道
   *   只收 pinId、揭示**钉选根**，所以深层子目录里点它永远弹到根目录。
   *   现在走专用通道 `fs:revealEntry`（主进程按 pinId + relPath 解析真实路径、
   *   复用钉选路径守卫夹取越界，再 showItemInFolder 精确选中条目）。
   *
   * 运行期探针：老版本 preload 没这个方法是可能的（dev 态主进程已重启，但预加载
   * 契约可能滞后），缺方法就退回旧的「打开钉选根」，至少不会点了没反应。
   * relPath 用 `/` 拼接（主进程按 `/` 切段解析）；空串 = 钉选根自己。
   */
  const revealEntry = useCallback(
    (entry: FsEntry): void => {
      const api = window.modvault as unknown as {
        revealPinnedEntry?: (input: FsRevealEntryInput) => Promise<FsRevealEntryResult>
        homePinnedOpen?: (id: string) => Promise<string | null>
      }
      const rel = relPath.length > 0 ? `${relPath}/${entry.name}` : entry.name
      if (typeof api.revealPinnedEntry === 'function') {
        void api
          .revealPinnedEntry({ pinId, relPath: rel })
          .then((result) => {
            if (!result.ok) setNotice(result.error, 'error')
          })
          .catch(() => setNotice('无法在资源管理器中显示，请重试', 'error'))
        return
      }
      // 兜底：旧契约只能揭示钉选根
      void Promise.resolve(api.homePinnedOpen?.(pinId) ?? null)
        .then((err) => {
          if (err) setNotice(err, 'error')
        })
        .catch(() => setNotice('打开文件夹失败，请重试', 'error'))
    },
    [pinId, relPath, setNotice]
  )

  /* ── 选择动作 ─────────────────────────────────────────────────────────── */
  const clickEntry = useCallback(
    (
      entry: FsEntry,
      event: ReactMouseEvent<HTMLDivElement>
    ): void => {
      if (event.ctrlKey || event.metaKey) {
        anchorRef.current = entry.name
        setSelected((cur) => toggleSelected(cur, entry.name))
        return
      }
      if (event.shiftKey) {
        const range = selectRangeIds(anchorRef.current, entry.name, sortedNames)
        if (range.length > 0) setSelected(new Set(range))
        return
      }
      anchorRef.current = entry.name
      setSelected(new Set([entry.name]))
    },
    [sortedNames]
  )

  /** 全选（Ctrl+A；只选当前层可见条目） */
  const selectAll = useCallback((): void => {
    setSelected(new Set(sortedNames))
  }, [sortedNames])

  /** 空格开 Quick Look：仅文件可快览（目录跳过；调不到时静默不动） */
  const openQuickLookFor = useCallback(
    (name: string): void => {
      const entry = sortedEntries.find((en) => !en.isDir && en.name === name)
      if (entry !== undefined) setQuickLookName(entry.name)
    },
    [sortedEntries]
  )

  /* ── 内拖状态（docs/69 §1.2，T03）───────────────────────────────────────── */
  /** 内拖源（dragstart 时记下；dragend 清 null） */
  const internalDragRef = useRef<InternalDragSource | null>(null)
  /** 当前 reorder 插入线指示（条目名 → 位置）；null = 无插入线 */
  const [reorderIndicator, setReorderIndicator] = useState<{ name: string; pos: 'before' | 'after' } | null>(null)

  /** isDirMap：条目名 → 是否目录（decideInternalDrop / applyReorder 的分组表） */
  const isDirMap = useMemo(() => {
    const m = new Map<string, boolean>()
    for (const e of entries) m.set(e.name, e.isDir)
    return m
  }, [entries])

  /** 获取当前条目在渲染顺序中的下一个名字（decideInternalDrop 的 insertAfterName） */
  const nextNameOf = useCallback((name: string): string | null => {
    const idx = sortedNames.indexOf(name)
    if (idx < 0 || idx >= sortedNames.length - 1) return null
    return sortedNames[idx + 1]!
  }, [sortedNames])

  /** 清除 reorder 插入线指示 */
  const clearReorderIndicator = useCallback((): void => {
    setReorderIndicator(null)
  }, [])

  /** 显示 reorder 插入线指示 */
  const showReorderIndicator = useCallback((e: React.DragEvent, entryName: string): void => {
    const src = internalDragRef.current
    if (!src) return
    // 只在 reorder 意图时显示
    const el = e.currentTarget as HTMLElement
    const rect = el.getBoundingClientRect()
    const zone = e.clientY < rect.top + rect.height / 2 ? 'top' : 'bottom'
    const intent = decideInternalDrop({
      overEntryName: entryName,
      overEntryIsDir: isDirMap.get(entryName) === true,
      source: src,
      pointerZone: zone,
      insertAfterName: nextNameOf(entryName),
      ctx: { isDir: isDirMap }
    })
    if (intent.kind === 'reorder') {
      setReorderIndicator({ name: entryName, pos: zone === 'top' ? 'before' : 'after' })
    } else {
      setReorderIndicator(null)
    }
  }, [isDirMap, nextNameOf])

  /** 移入子文件夹（拖到目录条目上） */
  const moveIntoDir = useCallback(async (targetName: string, names: readonly string[]): Promise<void> => {
    const res = await window.modvault.moveEntriesInPin({
      pinId,
      fromDirRel: relPath,
      toEntryName: targetName,
      names: [...names]
    })
    if (!res.ok) {
      setNotice(res.error)
      return
    }
    const placedNames = res.placed.map((item) => item.name)
    // 三态文案（QA-REPORT：`ok:true` 也可能一条都没动成 —— 重名整条拒 U4 时
    // `placed:[]` + `failed:[{name,message:'名称已存在'}]`，此时绝不能说"已移入 0 项"）
    if (placedNames.length === 0) {
      // 全失败：直接报第一条失败原因（pinnedMove.ts 的 message 已是中文单行）
      setNotice(res.failed[0]?.message ?? '移入失败，请重试', 'error')
      return
    }
    refresh()
    // 顺序表里**只**摘掉真的移走了的条目（失败项还留在本层，摘了会让它们丢位置）
    dropEntriesFromOrder(pinId, relPath, placedNames)
    if (res.failed.length === 0) {
      setNotice(`已移入「${targetName}」${placedNames.length} 项`)
    } else {
      // 部分成功：与删除撤销条同款的汇总口径（最多列 3 条）
      const summary = res.failed
        .slice(0, 3)
        .map((f) => `${f.name}：${f.message}`)
        .join('；')
      setNotice(
        res.failed.length + res.placed.length === names.length
          ? `已移入 ${placedNames.length} 项，${res.failed.length} 项未移入：${summary}`
          : `已移入「${targetName}」${placedNames.length} 项，${res.failed.length} 项未移入：${summary}`,
          'error'
        )
    }
  }, [pinId, relPath, refresh, setNotice])

  /** 应用 reorder 意图（拖到条目间） */
  const applyReorderIntent = useCallback((insertBeforeName: string | null, names: readonly string[]): void => {
    const next = applyReorder(sortedNames, names, insertBeforeName, { isDir: isDirMap })
    // 硬约束④：顺序与当前相同时跳过写盘
    const current = sortedNames
    const unchanged = next.length === current.length && next.every((n, i) => n === current[i])
    if (unchanged) return
    patchPinnedEntryOrder(pinId, relPath, next)
    // 乐观更新：立即切到 custom 排序以显示新顺序
    if (prefs.sortKey !== 'custom') {
      patchPrefs(pinId, { sortKey: 'custom' })
    }
  }, [sortedNames, isDirMap, pinId, relPath, prefs.sortKey, patchPrefs])

  /** 条目本体内拖的 drag props（列表行 + 图标格子两处都要挂） */
  const entryDragProps = useCallback((entry: FsEntry) => ({
    draggable: true,
    onDragStart: (e: React.DragEvent): void => {
      // 多选语义（用户拍板 1b）：拖选中项 → 整个选中集；拖未选中项 → 先重选为单项
      const names = selected.has(entry.name)
        ? sortedEntries.filter((x) => selected.has(x.name)).map((x) => x.name)
        : [entry.name]
      if (!selected.has(entry.name)) setSelected(new Set([entry.name]))
      internalDragRef.current = { names, dirRel: relPath }
      // ⚠️ 绝不调 beginSystemDrag、绝不 preventDefault —— 这里要的就是保留 HTML5 会话
      e.dataTransfer.setData('application/x-idbox-internal', JSON.stringify({ pinId, names }))
      e.dataTransfer.effectAllowed = 'move'
    },
    onDragEnd: (): void => {
      internalDragRef.current = null
      clearReorderIndicator()
    }
  }), [selected, sortedEntries, relPath, pinId, clearReorderIndicator])

  /** 内拖落点属性（与 entryDropAttrs 并存，职责不同） */
  const entryDropInternalAttrs = useCallback((entry: FsEntry): Record<string, string> => ({
    'data-internal-drop': '1',
    'data-internal-name': entry.name,
    'data-internal-isdir': entry.isDir ? '1' : '0'
  }), [])

  /* ── 全局键盘（空格 Quick Look / Backspace / Alt+←→ / Ctrl+A / F2）────── */
  /**
   * 剪贴板动作的稳定引用（2026-12-02）。
   *
   * 为什么用 ref 而不是把函数放进 keydown effect 的依赖：那个 effect 是  依赖
   * （window 级监听只挂一次），放函数进去会导致每次选中变化都重挂监听。
   * 渲染期赋值 + effect 读最新值，是这个文件里已有的做法（keyStateRef 同款）。
   */
  const clipActionsRef = useRef<{ copy: () => void; cut: () => void; paste: () => void }>({
    copy: () => undefined,
    cut: () => undefined,
    paste: () => undefined
  })
  /**
   * `Delete` 键的稳定引用（2026-12-03）。
   *
   * 为什么需要：删掉"单选时的多选浮条"后，用户少了唯一的"快速删除"入口，
   * 所以补 `Delete` 键 —— 但语义必须是**弹现有确认层**，不能直接删
   * （docs/25 的删除安全：二次确认 + 宽限期撤销，一条都不能绕）。
   * 与 `clip` 同款做法：渲染期赋值，`[]` 依赖的 keydown 每次拿到最新回调。
   */
  const deleteSelectedRef = useRef<() => void>(() => undefined)
  const keyStateRef = useRef({
    goUp,
    goBack,
    goForward,
    selectAll,
    selected,
    startRename,
    openQuickLookFor,
    /** 层栈深度：菜单 / 确认层在栈上时全局键一律让路（一次按键只归一层） */
    escDepth,
    /** Quick Look 浮层开着时，空格归浮层（它的监听负责关闭） */
    quickLookName,
    /** 复制 / 剪切 / 粘贴（2026-12-02）：渲染期更新的稳定引用 */
    clip: clipActionsRef,
    /** `Delete` 键 → 现有删除确认层（2026-12-03：单选不再有浮条，键盘是主入口） */
    deleteSelected: deleteSelectedRef
  })
  keyStateRef.current = {
    goUp,
    goBack,
    goForward,
    selectAll,
    selected,
    startRename,
    openQuickLookFor,
    escDepth,
    quickLookName,
    clip: clipActionsRef,
    deleteSelected: deleteSelectedRef
  }
  useEffect(() => {
    const onKey = (e: KeyboardEvent): void => {
      if (isTypingTarget(e.target)) return
      const st = keyStateRef.current
      if (st.escDepth > 1) return // 右键菜单 / 确认层在场 → 按键归那层
      if (e.key === ' ' || e.key === 'Spacebar') {
        // Quick Look 开着 → 空格归浮层（浮层监听负责关闭，那里已 preventDefault）
        if (st.quickLookName !== null) return
        // 菜单 / 确认层在场 → 本层不是栈顶，让路（escDepth 是本层排名，等于总深度才是顶）
        if (st.escDepth !== getEscLayerDepth()) return
        if (e.ctrlKey || e.metaKey || e.altKey) return // 修饰键组合不归空格键
        e.preventDefault() // 空格不触发页面滚动
        if (st.selected.size !== 1) return // 仅单选文件触发（多选 / 目录不响应）
        const name = [...st.selected][0]
        if (name !== undefined) st.openQuickLookFor(name)
        return
      }
      if (e.key === 'Backspace') {
        e.preventDefault()
        st.goUp()
        return
      }
      /*
       * `Delete` = 删除选中项（2026-12-03）。
       *
       * ⚠️ 不要并进上面的 `Backspace` 分支：那是"上一级"，两件事。这里也**不直接删**，
       * 只打开与浮条 / 右键菜单同一个确认层（`dialog.kind === 'delete'`），确认后照旧
       * 走 `trashPinnedEntries` + 5 秒撤销条。写通道未就绪时给一句提示、什么都不做。
       * 单选时它是唯一的快捷删除入口 —— 多选浮条现在 `selected.size > 1` 才出现。
       */
      if (e.key === 'Delete') {
        if (st.selected.size === 0) return
        e.preventDefault()
        st.deleteSelected.current()
        return
      }
      if (e.altKey && e.key === 'ArrowLeft') {
        e.preventDefault()
        st.goBack()
        return
      }
      if (e.altKey && e.key === 'ArrowRight') {
        e.preventDefault()
        st.goForward()
        return
      }
      if ((e.ctrlKey || e.metaKey) && (e.key === 'a' || e.key === 'A')) {
        e.preventDefault()
        st.selectAll()
        return
      }
      /*
       * 复制 / 剪切 / 粘贴（2026-12-02，docs/25 P5）。
       *
       * - `isTypingTarget` 已在函数开头统一让路（行内重命名输入框里的 Ctrl+C/V 属于文本框）；
       * - 只在**还有选中项**时拦 Ctrl+C/X（没选中就让浏览器/输入框自己处理）；
       * - Ctrl+V 不要求选中：粘贴作用于"当前目录"，与选中无关。
       */
      if ((e.ctrlKey || e.metaKey) && (e.key === 'c' || e.key === 'C')) {
        if (st.selected.size === 0) return
        e.preventDefault()
        st.clip.current.copy()
        return
      }
      if ((e.ctrlKey || e.metaKey) && (e.key === 'x' || e.key === 'X')) {
        if (st.selected.size === 0) return
        e.preventDefault()
        st.clip.current.cut()
        return
      }
      if ((e.ctrlKey || e.metaKey) && (e.key === 'v' || e.key === 'V')) {
        e.preventDefault()
        st.clip.current.paste()
        return
      }
      if (e.key === 'F2' && st.selected.size === 1) {
        const name = [...st.selected][0]
        if (name !== undefined) st.startRename(name)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])

  /* ── 撤销条倒计时（归零自动收尾；有 token 的条目点击后真实还原到原位置）── */
  useEffect(() => {
    if (undoBar === null) return
    const tick = (): void => {
      const left = Math.max(0, UNDO_BAR_SECONDS - Math.floor((Date.now() - undoBar.startedAt) / 1000))
      setUndoSecondsLeft(left)
      if (left <= 0) setUndoBar(null)
    }
    tick()
    const timer = window.setInterval(tick, 200)
    return () => window.clearInterval(timer)
  }, [undoBar])

  const selectedRef = useRef<Set<string>>(selected)
  selectedRef.current = selected
  /** 框选的渲染顺序快照（命中结果按视觉顺序返回） */
  const sortedNamesRef = useRef<string[]>(sortedNames)
  sortedNamesRef.current = sortedNames

  /* ── 框选（状态机与资产网格同构；选择写本组件本地 state）────────────── */
  const marqueeBoxRef = useRef<HTMLDivElement>(null)
  const marqueeRef = useRef<PinMarqueeDrag | null>(null)
  /** 刚结束框选的时间戳：mouseup 后跟发的 click 不得当成"点空白"清掉选择 */
  const marqueeEndedAtRef = useRef(0)

  const endMarquee = useCallback((cancel: boolean): void => {
    const drag = marqueeRef.current
    if (!drag) return
    marqueeRef.current = null
    drag.detach()
    delete drag.container.dataset.marquee
    const box = marqueeBoxRef.current
    if (box) box.style.display = 'none'
    marqueeEndedAtRef.current = Date.now()
    if (!cancel || !drag.armed) return
    // Esc 取消：恢复起手快照
    setSelected(new Set(drag.snapshot))
  }, [])

  const paintMarquee = useCallback((drag: PinMarqueeDrag): void => {
    if (!drag.armed) {
      const moved = Math.hypot(
        drag.lastClient.x - drag.startClient.x,
        drag.lastClient.y - drag.startClient.y
      )
      if (moved < MARQUEE_MIN_PX) return
      drag.armed = true
      drag.container.dataset.marquee = '1' // 条目交出指针事件：禁 hover、禁误触
    }
    const cur = toContentPoint(drag.container, drag.lastClient.x, drag.lastClient.y)
    const box = boxOf(drag.anchor.x, drag.anchor.y, cur.x, cur.y)
    const el = marqueeBoxRef.current
    if (el) {
      el.style.display = 'block'
      el.style.transform = `translate3d(${box.left}px, ${box.top}px, 0)`
      el.style.width = `${box.right - box.left}px`
      el.style.height = `${box.bottom - box.top}px`
    }
    const order = sortedNamesRef.current
    const hits = hitNames(drag.rects, order, box)
    const next = drag.additive
      ? [...new Set([...drag.snapshot, ...hits])]
      : hits
    const key = next.join('\u0000')
    if (key === drag.applied) return
    drag.applied = key
    setSelected(new Set(next))
  }, [])

  const startMarquee = useCallback(
    (e: ReactMouseEvent<HTMLDivElement>): void => {
      if (e.button !== 0) return
      if (marqueeRef.current) return
      const container = e.currentTarget
      const target = e.target as Element | null
      if (target?.closest(PIN_MARQUEE_IGNORE_SELECTOR)) return
      const base = container.getBoundingClientRect()
      if (
        e.clientX - base.left >= container.clientWidth ||
        e.clientY - base.top >= container.clientHeight
      ) {
        return
      }
      const drag: PinMarqueeDrag = {
        container,
        anchor: toContentPoint(container, e.clientX, e.clientY),
        startClient: { x: e.clientX, y: e.clientY },
        lastClient: { x: e.clientX, y: e.clientY },
        armed: false,
        additive: e.ctrlKey || e.metaKey,
        // 与资源管理器一致：非追加框选 = 起手先清（plain click 空白也是清选择的实现路径）
        snapshot: [...selectedRef.current],
        rects: snapshotEntryBoxes(container),
        applied: '\u0000init',
        detach: () => undefined
      }
      // 与资源管理器一致：非追加框选 = 起手先清（点空白清除选择的实现路径；
      // 未越过阈值的 plain click 也走这里 → 空白点击即清空）
      if (!drag.additive) setSelected(new Set())
      const onMove = (ev: globalThis.MouseEvent): void => {
        const cur = marqueeRef.current
        if (!cur) return
        if (ev.buttons === 0) {
          endMarquee(false)
          return
        }
        cur.lastClient = { x: ev.clientX, y: ev.clientY }
        paintMarquee(cur)
      }
      const onUp = (): void => endMarquee(false)
      const onBlur = (): void => endMarquee(false)
      const onKey = (ev: KeyboardEvent): void => {
        if (ev.key !== 'Escape') return
        ev.preventDefault()
        ev.stopPropagation()
        endMarquee(true)
      }
      const onScroll = (): void => {
        const cur = marqueeRef.current
        if (!cur) return
        snapshotEntryBoxes(container).forEach((box, name) => cur.rects.set(name, box))
        paintMarquee(cur)
      }
      window.addEventListener('mousemove', onMove, true)
      window.addEventListener('mouseup', onUp, true)
      window.addEventListener('blur', onBlur)
      window.addEventListener('keydown', onKey, true)
      container.addEventListener('scroll', onScroll, { passive: true })
      drag.detach = (): void => {
        window.removeEventListener('mousemove', onMove, true)
        window.removeEventListener('mouseup', onUp, true)
        window.removeEventListener('blur', onBlur)
        window.removeEventListener('keydown', onKey, true)
        container.removeEventListener('scroll', onScroll)
      }
      marqueeRef.current = drag
    },
    [endMarquee, paintMarquee]
  )

  useEffect(
    () => () => {
      const drag = marqueeRef.current
      if (!drag) return
      marqueeRef.current = null
      drag.detach()
      delete drag.container.dataset.marquee
    },
    []
  )

  /** 滚动容器点击（非追加框选的"点空白清选择"已在 startMarquee 起手清掉，
      这里兜住没有起手清的场景：追加框选后松手在空白处 → 保持选择） */
  const onContainerClick = useCallback((e: ReactMouseEvent<HTMLDivElement>): void => {
    if (Date.now() - marqueeEndedAtRef.current < 250) return
    const target = e.target as Element | null
    if (target?.closest('[data-pin-entry],button,input,a')) return
    clearSelection()
  }, [clearSelection])

  /* ── 右键菜单 ─────────────────────────────────────────────────────────── */
  const openEntryMenu = useCallback(
    (entry: FsEntry, e: ReactMouseEvent): void => {
      e.preventDefault()
      e.stopPropagation()
      const targets = selectedRef.current.has(entry.name)
        ? sortedEntries.filter((en) => selectedRef.current.has(en.name))
        : [entry]
      if (!selectedRef.current.has(entry.name)) {
        anchorRef.current = entry.name
        setSelected(new Set([entry.name]))
      }
      setSortMenuAt(null)
      setSizeMenuAt(null)
      setMenu({ kind: 'entry', x: e.clientX, y: e.clientY, targets })
    },
    [sortedEntries]
  )
  const openBlankMenu = useCallback((e: ReactMouseEvent): void => {
    e.preventDefault()
    setSortMenuAt(null)
    setSizeMenuAt(null)
    // 打开前顺手刷新一次剪贴板缓存（菜单本身只读缓存，不等它）
    refreshClipboard()
    setMenu({ kind: 'blank', x: e.clientX, y: e.clientY })
  }, [refreshClipboard])

  /* ── 面包屑右键（T04 · docs/67 §3.1 第③处入口）──────────────────────────
   * 每一段（含根 / 当前层）右键 → 单项菜单「在新标签页打开」，目标是**该段前缀**
   * （根 = `[]`，`a` = `[a]`，`a›b` = `[a, b]`）。当前层也可用：开一个从这层出发的
   * 新标签（历史栈由 historyForSegments 前缀补齐，`← 上一级` 立即可用）。
   * 复用 `PinnedBrowserMenu` 外壳（点外关闭 / Esc 层栈 / 视口夹取都是现成的）。 */
  const [crumbMenuAt, setCrumbMenuAt] = useState<{ x: number; y: number; index: number } | null>(
    null
  )
  const openCrumbMenu = useCallback((index: number, e: ReactMouseEvent): void => {
    e.preventDefault()
    e.stopPropagation()
    setSortMenuAt(null)
    setSizeMenuAt(null)
    setCrumbMenuAt({ x: e.clientX, y: e.clientY, index })
  }, [])
  const crumbMenuItems: PinnedMenuItem[] = useMemo(() => {
    if (crumbMenuAt === null) return []
    // index = 段在 segments 里的下标（-1 = 根）；前缀 = slice(0, index + 1)
    const target = crumbMenuAt.index < 0 ? [] : segments.slice(0, crumbMenuAt.index + 1)
    return [
      {
        label: '在新标签页打开',
        icon: MENU_ICON_PLUS_BROWSER,
        disabled: newTabBlocked,
        title: newTabBlocked ? '最多 10 个标签，请先关掉一些' : undefined,
        onClick: () => {
          setCrumbMenuAt(null)
          onOpenInNewTab(target)
        }
      }
    ]
  }, [crumbMenuAt, segments, newTabBlocked, onOpenInNewTab])

  /* ── 系统剪贴板：预取 + 复制 / 剪切 / 粘贴（2026-12-02，docs/25 TODO-16）────── */


  /**
   * 复制 / 剪切：把选中项写进**系统**剪贴板。
   *
   * ⚠️ 剪切只写 `Preferred DropEffect = 2` 这个**标记**，**一个文件都不删** ——
   * 源在"粘贴那一刻"才由接收方处理（Windows 语义）。我们作为发出方也绝不加删除逻辑：
   * 那是资源管理器的事，双删会删到不存在的文件、甚至删到别的东西（docs/25 P1）。
   */
  const writeClipboardTargets = useCallback(
    (targets: readonly FsEntry[], effect: 'copy' | 'cut'): void => {
      const api = window.modvault as { writeClipboardFiles?: unknown }
      if (typeof api.writeClipboardFiles !== 'function') {
        setNotice('功能就绪中，请稍候再试')
        return
      }
      const names = targets.map((t) => t.name)
      if (names.length === 0) return
      void window.modvault
        .writeClipboardFiles({ pinId, dirRel: relPath, names, effect })
        .then((res) => {
          if (!res.ok) {
            // 用户原话：「如果这个是失败了的话，是不是前面应该是叉叉呀？」
            // 写剪贴板失败 = 复制/剪切没生效 → error（红叉 + 红字）。
            setNotice(res.error, 'error')
            return
          }
          setNotice(clipboardWriteNotice(res.count, effect))
          // 剪贴板内容变了 → 立即重读一次（粘贴项的置灰状态跟着更新）
          void ensureClipboardSnapshot(true).then(setClipSnap)
        })
        .catch(() => setNotice('写入系统剪贴板失败', 'error'))
    },
    [pinId, relPath, setNotice]
  )

  /**
   * 粘贴到**当前目录**。
   *
   * 语义分两种：
   * - 剪贴板是复制 → `mode:'copy'`；
   * - 剪贴板是剪切 → `mode:'move'` + `moveFallback:'trash'`：同盘 `rename`（源消失）；
   *   跨盘回退复制后**把源送进系统回收站**（docs/25 定案 A：「剪切必须搬走源，
   *   但走回收站而不是让它消失」）。与拖拽 Shift（源保留）是两套语义，不能互相套用。
   */
  const pasteIntoCurrent = useCallback((): void => {
    void (async (): Promise<void> => {
      const snap = await ensureClipboardSnapshot(true)
      setClipSnap(snap)
      if (!snap.available) {
        setNotice(snap.error ?? '剪贴板不可用', 'error')
        return
      }
      if (snap.files.length === 0) {
        setNotice('剪贴板里没有文件', 'error')
        return
      }
      if (typeof window.modvault.copyIntoPinnedDir !== 'function') {
        setNotice('功能就绪中，请稍候再试')
        return
      }
      const cut = snap.effect === 'cut'
      const res = await window.modvault
        .copyIntoPinnedDir({
          pinId,
          dirRel: relPath,
          // 源路径**来自剪贴板**（绝对路径），不是 dataTransfer —— 这是与落点复制唯一的差别
          sources: snap.files,
          mode: cut ? 'move' : 'copy',
          ...(cut ? { moveFallback: 'trash' as const } : {}),
          batchId: newPinnedDropBatchId()
        })
        .catch(() => null)
      if (res === null) {
        setNotice('粘贴失败，请重试', 'error')
        return
      }
      if (!res.ok) {
        setNotice(res.error, 'error')
        return
      }
      const moved = res.placed.filter((p) => !p.modeFallback).length
      // 源文件已不存在（剪切后被外部删/改名）单独计数：它不是粘贴失败，是剪切态过期
      const missing = res.failed.filter((f) => f.message.includes('不存在')).length
      const trashed = res.placed.filter((p) => p.sourceTrashed === true).length
      const summaryInput = {
        placed: res.placed.length,
        failed: res.failed.length,
        sameDir: res.sameDir?.length ?? 0,
        cut,
        moved,
        trashed,
        missing
      }
      /*
       * 一个操作只给一个反馈（2026-12-03 用户实测「两个气泡说同一件事」）。
       *
       * 有落位项 → 下面会出撤销条，它自己就写着「已粘贴 N 项，撤销将把它们移入回收站」。
       * 这时气泡只说**撤销条装不下**的部分（源去向 / 同目录 / 源不存在 / 失败），
       * 一句附加都没有就**不发 notice**（这就是那两条重复气泡的来源）。
       */
      const followUp = pasteFollowUpText(summaryInput)
      if (followUp !== null) {
        setNotice(followUp, res.failed.length > missing ? 'error' : 'info')
      } else {
        // 不用说话 → 顺手收掉上一条（否则「已复制 2 项」之类的旧气泡会挂在新撤销条旁边，
        // 又变成同屏两条）。notice 是单槽位，下一次提示本来也会覆盖它。
        setNotice(null)
      }
      if (res.placed.length > 0) {
        refresh()
        // 撤销条：逆操作 = 把刚粘出来的这几项移入回收站（确定且幂等）
        setUndoBar({
          count: res.placed.length,
          first: res.placed[0]?.name ?? '',
          startedAt: Date.now(),
          tokens: [],
          pasteNames: res.placed.map((p) => p.name)
        })
      }
    })()
  }, [pinId, relPath, refresh, setNotice])

  /*
   * 把三个剪贴板动作挂到稳定 ref 上（供 `[]` 依赖的 keydown effect 用）。
   * 在渲染期赋值是刻意的：effect 只挂一次，但每次渲染都能拿到最新的 `selected` / 回调。
   */
  clipActionsRef.current = {
    copy: () => writeClipboardTargets(sortedEntries.filter((e) => selected.has(e.name)), 'copy'),
    cut: () => writeClipboardTargets(sortedEntries.filter((e) => selected.has(e.name)), 'cut'),
    paste: pasteIntoCurrent
  }

  /** 条目菜单项（按 targets 单/多选展开；写项受 writeApi 就绪度控制） */
  const menuItems: PinnedMenuItem[] = useMemo(() => {
    if (menu === null) return []
    if (menu.kind === 'blank') {
      return pinnedBlankMenuItems(prefs, writeApi !== null, {
        onNewFolder: startCreate,
        onRefresh: refresh,
        onPaste: pasteIntoCurrent,
        pasteBlockedReason: pasteBlockedReasonOf(clipSnap),
        onSortKey: (key) => patchPrefs(pinId, { sortKey: key }),
        onSortDir: (dir) => patchPrefs(pinId, { sortDir: dir })
      })
    }
    const targets = menu.targets
    const single = targets.length === 1 ? targets[0] : null
    return pinnedEntryMenuItems(
      targets,
      writeApi !== null,
      {
        onOpen: () => {
          if (single !== null) openEntry(single)
        },
        // T04：单选目录 → 新标签打开（目标 = 当前层 + 目录名）；文件/多选不出现（菜单函数内判定）
        onOpenInNewTab: () => {
          if (single !== null && single.isDir) onOpenInNewTab([...segments, single.name])
        },
        onOpenWith: () => {
        if (single !== null) openWith(single)
      },
      onReveal: () => {
        if (single !== null) revealEntry(single)
      },
      onRename: () => {
        if (single !== null) startRename(single.name)
      },
      onCopyPath: () => {
        if (single !== null) copyEntryPath(single)
      },
      // 「属性」（2026-12-03，docs/69 §4.5）：只存条目本身，绝对路径由弹窗自己取
      onProps: () => {
        if (single !== null) setPropsEntry(single)
      },
      onCopyFiles: () => writeClipboardTargets(targets, 'copy'),
      onCutFiles: () => writeClipboardTargets(targets, 'cut'),
      onCompress: () => compressTargets(targets),
      onExtract: () => {
        if (single !== null) extractEntry(single)
      },
      onDelete: () => setDialog({ kind: 'delete', targets })
      },
      // T04 上限口径（docs/67 §6.4）：已满 10 个 → 菜单项置灰 + title，点击不动作；
      // notice 只由 App 的唯一新建入口发（菜单项 disabled 时 onClick 根本不触发）
      { blocked: newTabBlocked }
    )
  }, [menu, prefs, writeApi, startCreate, refresh, patchPrefs, pinId, openEntry, openWith, revealEntry, startRename, copyEntryPath, compressTargets, extractEntry, pasteIntoCurrent, clipSnap, writeClipboardTargets, onOpenInNewTab, segments, newTabBlocked])

  /** 工具行排序浮层的菜单项（键 × 方向，对勾标当前值；与排序子菜单同源） */
  const sortMenuItems: PinnedMenuItem[] = useMemo(() => {
    const items: PinnedMenuItem[] = (['name', 'mtime', 'size', 'kind'] as const).map((key) => ({
      label: PINNED_SORT_KEY_LABEL[key],
      checked: prefs.sortKey === key,
      onClick: () => patchPrefs(pinId, { sortKey: key })
    }))
    // docs/69 §4.1：「自定义」档（在「类型」之后、升降序之前）
    items.push(
      {
        label: '自定义',
        checked: prefs.sortKey === 'custom',
        onClick: () => patchPrefs(pinId, { sortKey: 'custom' })
      }
    )
    items.push(
      'separator',
      {
        label: '升序',
        checked: prefs.sortDir === 'asc',
        // docs/69 §4.2：「自定义」档下升降序置灰
        disabled: prefs.sortKey === 'custom',
        title: prefs.sortKey === 'custom' ? '自定义顺序无升降序' : undefined,
        onClick: () => patchPrefs(pinId, { sortDir: 'asc' })
      },
      {
        label: '降序',
        checked: prefs.sortDir === 'desc',
        disabled: prefs.sortKey === 'custom',
        title: prefs.sortKey === 'custom' ? '自定义顺序无升降序' : undefined,
        onClick: () => patchPrefs(pinId, { sortDir: 'desc' })
      }
    )
    return items
  }, [prefs, patchPrefs, pinId])

  /* ── 工具行排序按钮的锚点 ─────────────────────────────────────────────── */
  const sortBtnRef = useRef<HTMLButtonElement>(null)
  const openSortMenu = useCallback((): void => {
    const rect = sortBtnRef.current?.getBoundingClientRect()
    if (!rect) return
    setMenu(null)
    setSizeMenuAt(null)
    setSortMenuAt({ x: rect.left, y: rect.bottom + 4 })
  }, [])

  /* ── 图标大小（2026-12-01 用户需求②）──────────────────────────────────── */
  const sizeBtnRef = useRef<HTMLButtonElement>(null)
  const openSizeMenu = useCallback((): void => {
    const rect = sizeBtnRef.current?.getBoundingClientRect()
    if (!rect) return
    setMenu(null)
    setSortMenuAt(null)
    setSizeMenuAt({ x: rect.left, y: rect.bottom + 4 })
  }, [])

  /**
   * 尺寸浮层的菜单项（4 档，对勾标当前档）。
   * 为什么是弹出菜单而不是 4 个并排按钮：工具行这一排已经有视图切换 / 排序 / 回收站 /
   * 刷新 / 新建文件夹 6 个控件，再塞 4 个「超大 / 大 / 中 / 小」在窄窗口下必然把
   * 「新建文件夹」挤出去；菜单还能顺手复用 `PinnedBrowserMenu` 的对勾、点外关闭与
   * Esc 层栈（不必再手写一套 popover）。
   */
  const sizeMenuItems: PinnedMenuItem[] = useMemo(
    () =>
      PINNED_GRID_SIZE_ORDER.map((size) => ({
        label: PINNED_GRID_SIZE_LABEL[size],
        checked: prefs.gridSize === size,
        onClick: () => patchPrefs(pinId, { gridSize: size })
      })),
    [prefs.gridSize, patchPrefs, pinId]
  )

  /* ── 列头点击排序（点同键切方向，点新键回升序）────────────────────────── */
  const sortByColumn = useCallback(
    (key: import('../../logic/pinnedBrowser').PinnedSortKey): void => {
      if (prefs.sortKey === key) {
        patchPrefs(pinId, { sortDir: prefs.sortDir === 'asc' ? 'desc' : 'asc' })
      } else {
        patchPrefs(pinId, { sortKey: key, sortDir: 'asc' })
      }
    },
    [prefs.sortKey, prefs.sortDir, patchPrefs, pinId]
  )

  /* ── 渲染 ─────────────────────────────────────────────────────────────── */
  /** 当前图标档位对应的几何（4 段字面量 class，理由见 `PINNED_GRID_METRICS`） */
  const gridMetrics = PINNED_GRID_METRICS[prefs.gridSize]
  const crumbs = useMemo(
    () => [{ label: pinName, index: -1 }, ...segments.map((label, index) => ({ label, index }))],
    [pinName, segments]
  )
  const canGoUp = segments.length > 0
  const canForward = historyForward(history) !== null

  /** 单选压缩包 → 顶部出现「解压」按钮（用户口径：选中压缩文件后顶部出现解压） */
  const selectedEntries = useMemo(
    () => sortedEntries.filter((e) => selected.has(e.name)),
    [sortedEntries, selected]
  )
  const canExtractSelection = selectedEntries.length === 1 && selectedEntries[0] !== undefined && isArchiveName(selectedEntries[0])

  // `Delete` 键的真实实现（渲染期挂到稳定 ref 上，见 `deleteSelectedRef` 的注释）。
  deleteSelectedRef.current = () => {
    if (selectedEntries.length === 0) return
    if (pinnedWriteApi() === null) {
      setNotice(WRITE_NOT_READY_NOTICE)
      return
    }
    setDialog({ kind: 'delete', targets: selectedEntries })
  }

  const footerHint = creating
    ? 'Enter 确认创建 · Esc 取消 · 重名时行内提示「名称已存在」'
    : renaming !== null
      ? 'Enter 确认重命名 · Esc 取消'
      : '双击文件夹进入 · 双击文件用系统默认程序打开 · Esc 关闭标签 · Backspace 上一级'

  return (
    <div
      // 2026-12-03 T02：入场动画只在"新建标签并首次进入"时播；切标签 / 从首页点回
      // 旧标签都不播（那是"回到已有面板"）。退场动画仍由 exiting 单一控制。
      className={`relative flex min-h-0 flex-1 flex-col ${
        exiting ? 'pinned-browser-exit' : animateEnter ? 'pinned-browser-enter' : ''
      }`}
      data-esc-depth={escDepth}
    >
      {/* ── 头部浮岛卡（可读性批 → 浮岛化返工 → 2026-12-04 合并标签栏）：
          导航行 + 工具行装进一块圆角半透明卡片。与上方标签栏合并成**一张卡**：
          标签栏出上半（mt-4 只上圆角），这里出下半（mt-0 只下圆角，圆角/描边/
          底色 token 同语言），头卡自己的上边框成为两区的分隔线；
          与下方列表卡（mx-5 rounded-modal border bg-surface）仍是「上卡 / 下卡」，
          mt-2.5 呼吸隙不动。 */}
      <div className="pinned-browser-head mx-5 shrink-0">
        {/* ── 导航行：← 上一级 · → 前进 · 面包屑 ───────────────────────────
            2026-12-03 T02：唯一的「回首页」入口已迁到**标签栏最左**（固定按钮）。
            本行不再有第二颗 —— 否则"关掉标签"和"切回首页视图"两个语义会挤在一处。
            删除动作仍走 requestClose（Esc / 错误卡），150ms 退场动画不变。 */}
        <div className="flex items-center gap-2 px-4 pt-3">
        <button
          type="button"
          className={`btn btn-ghost shrink-0 !px-2 !py-1 ${canGoUp ? '' : 'cursor-not-allowed opacity-40'}`}
          onClick={goUp}
          disabled={!canGoUp}
          title="返回上一级（Backspace）"
        >
          <IconChevronLeft />
          上一级
        </button>
        <button
          type="button"
          className={`btn btn-ghost shrink-0 !px-1.5 !py-1 ${canForward ? '' : 'cursor-not-allowed opacity-40'}`}
          onClick={goForward}
          disabled={!canForward}
          title="前进（Alt+→）"
        >
          <IconChevronRight />
        </button>
        <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-hidden">
          {crumbs.map((crumb, crumbIndex) => {
            const isLast = crumbIndex === crumbs.length - 1
            return (
              <span
                key={crumb.index < 0 ? 'root' : `${crumb.index}-${crumb.label}`}
                className="flex shrink-0 items-center gap-1.5"
              >
                {crumbIndex > 0 ? (
                  <span aria-hidden className="text-[12px] text-tertiary">›</span>
                ) : null}
                <button
                  type="button"
                  onClick={() => {
                    if (isLast) return // 面包屑末级不可点（F1）
                    navigate(crumb.index < 0 ? [] : segments.slice(0, crumb.index + 1))
                  }}
                  // T04：每段右键 = 「在新标签页打开」该段前缀（含根 / 当前层）
                  onContextMenu={(e) => openCrumbMenu(crumb.index, e)}
                  className={
                    isLast
                      ? 'min-w-0 max-w-[280px] truncate text-[15px] font-semibold text-primary'
                      : 'min-w-0 max-w-[200px] truncate text-[13px] text-muted transition-colors hover:text-primary'
                  }
                  title={crumb.label}
                >
                  {crumb.label}
                </button>
              </span>
            )
          })}
        </div>
        </div>

        {/* ── 工具行：视图切换 · 排序 · 刷新 · 新建文件夹 ‖ 解压 · 计数 ──────── */}
        <div className="flex items-center gap-2 px-4 pb-2.5 pt-2">
        <div className="flex shrink-0 items-center gap-0.5 rounded-btn bg-pill p-0.5" role="group" aria-label="视图切换">
          <button
            type="button"
            onClick={() => patchPrefs(pinId, { view: 'list' })}
            className={`flex h-6 w-8 items-center justify-center rounded-md transition ${
              prefs.view === 'list'
                ? 'bg-surface text-primary shadow-sm'
                : 'text-muted hover:text-primary'
            }`}
            title="列表视图"
            aria-pressed={prefs.view === 'list'}
          >
            <IconList width={14} height={14} />
          </button>
          <button
            type="button"
            onClick={() => patchPrefs(pinId, { view: 'grid' })}
            className={`flex h-6 w-8 items-center justify-center rounded-md transition ${
              prefs.view === 'grid'
                ? 'bg-surface text-primary shadow-sm'
                : 'text-muted hover:text-primary'
            }`}
            title="图标视图"
            aria-pressed={prefs.view === 'grid'}
          >
            <IconGrid width={14} height={14} />
          </button>
        </div>
        {/* 图标大小（2026-12-01 用户需求②）：只在图标视图出现 —— 列表视图没有密度语义，
            挂在那儿只会让人点了没反应。形态照这一排已有的「排序」按钮（btn + 图标 + 当前值），
            当前值永远 1–2 个字（超大 / 大 / 中 / 小），切档不会让这排控件跳宽。 */}
        {prefs.view === 'grid' ? (
          <button
            ref={sizeBtnRef}
            type="button"
            className="btn !py-1"
            onClick={openSizeMenu}
            title="图标大小"
            aria-haspopup="menu"
            aria-label={`图标大小：${PINNED_GRID_SIZE_LABEL[prefs.gridSize]}`}
          >
            <IconGridSize />
            {PINNED_GRID_SIZE_LABEL[prefs.gridSize]}
          </button>
        ) : null}
        <button
          ref={sortBtnRef}
          type="button"
          className="btn !py-1"
          onClick={openSortMenu}
          title="排序"
        >
          <IconSortArrows />
          {PINNED_SORT_KEY_LABEL[prefs.sortKey]}
          <span aria-hidden className="text-tertiary">{prefs.sortDir === 'asc' ? '↑' : '↓'}</span>
        </button>
        <button
          type="button"
          className={`btn btn-ghost !px-2 !py-1 ${writeApi === null ? 'cursor-not-allowed opacity-40' : ''}`}
          onClick={() => {
            if (writeApi === null) {
              setNotice(WRITE_NOT_READY_NOTICE)
              return
            }
            setTrashOpen(true)
          }}
          title={writeApi === null ? '功能就绪中' : '回收站'}
        >
          <IconTrash width={14} height={14} />
        </button>
        <button type="button" className="btn btn-ghost !px-2 !py-1" onClick={refresh} title="刷新">
          <IconRefresh width={14} height={14} />
        </button>
        <button
          type="button"
          className={`btn !py-1 ${writeApi === null ? 'cursor-not-allowed opacity-40' : ''}`}
          onClick={startCreate}
          disabled={writeApi === null}
          title={writeApi === null ? '功能就绪中' : '新建文件夹'}
        >
          <IconPlus width={14} height={14} />
          新建文件夹
        </button>
        <div className="min-w-0 flex-1" />
        {canExtractSelection && selectedEntries[0] !== undefined ? (
          <button
            type="button"
            className="btn !py-1 text-accent"
            onClick={() => extractEntry(selectedEntries[0])}
            disabled={writeApi === null}
            title={writeApi === null ? '功能就绪中' : `解压「${selectedEntries[0].name}」`}
          >
            <IconExtract width={14} height={14} />
            解压
          </button>
        ) : null}
        {!loading && error === null ? (
          <span className="header-count shrink-0">
            {selected.size > 0 ? (
              <>
                <span className="text-accent">已选 {selected.size} 项</span>
                {` / ${entries.length} 项`}
              </>
            ) : (
              `${entries.length} 项`
            )}
          </span>
        ) : null}
        </div>
      </div>

      {/* ── 内容区 ─────────────────────────────────────────────────────────── */}
      {error !== null ? (
        /* 错误态（F8-2）：目录被删 / 无权限 → 居中错误卡 + 返回上一级 / 回首页 */
        <div className="flex flex-1 flex-col items-center justify-center gap-2.5 px-6 text-center">
          <IconFolder className="text-tertiary" width={40} height={40} />
          <p className="text-sm font-medium text-primary">无法打开该目录</p>
          <p className="text-[12px] leading-5 text-muted">
            {error}
            <br />
            目录可能已被移动、重命名或无访问权限
            <br />
            可用「← 上一级」退回到上一个有效层级
          </p>
          <button type="button" className="btn mt-1.5" onClick={goUp} disabled={!canGoUp}>
            返回上一级
          </button>
          <button
            type="button"
            className="text-[12px] text-accent transition-colors hover:underline"
            onClick={requestClose}
          >
            {isOnlyTab ? '回首页' : '关闭此标签'}
          </button>
        </div>
      ) : loading ? (
        <div className="flex flex-1 items-center justify-center text-sm text-muted">正在读取…</div>
      ) : (
        <div
          ref={listRef}
          className="relative mx-5 mb-3 mt-2.5 flex-1 overflow-auto rounded-modal border border-line bg-surface"
          /* R4：当前目录本身也是落点（放进这一层） */
          {...{
            [DROP_ZONE_ATTR]: 'pin-browser',
            [DROP_PIN_ATTR]: pinId,
            [DROP_DIRREL_ATTR]: relPath,
            [DROP_DIRNAME_ATTR]: currentDirName
          }}
          onDragEnter={onDropHoverEnter}
          onDragOver={onDropHoverEnter}
          onDragLeave={onDropHoverLeave}
          onDrop={onDropHoverLeave}
          /* 列宽抖动（2026-12-01）：列表滚动条一出现就吃掉 ~10px 宽，右侧三列的可见位置
             会整列左跳一下 —— 而列宽是用户刚亲手拖出来的，跳一下会让人以为没记住。
             选 `scrollbar-gutter: stable`（引擎自己预留、永远在位）而不是写死一个右侧
             padding 补偿：补偿值取决于平台滚动条宽度（Windows 缩放 100%/150% 不同、
             深浅主题也不同），写常量必然在别的机器上差几像素。
             只在列表视图开（图标视图是 auto-fill 网格，少 10px 只会多一列，不需要这份稳定）。 */
          style={prefs.view === 'list' ? { scrollbarGutter: 'stable' } : undefined}
          onMouseDown={startMarquee}
          onClick={onContainerClick}
          onContextMenu={openBlankMenu}
        >
          {entries.length === 0 && !creating ? (
            /* 空目录（F8-3） */
            <div className="flex h-full flex-col items-center justify-center gap-3 text-muted">
              <IconFolder className="text-tertiary" width={44} height={44} />
              <p className="text-sm font-medium text-primary">此文件夹为空</p>
              <p className="text-[12px]">右键空白处可新建文件夹，或用「← 上一级」返回上层目录</p>
              <button
                type="button"
                className="btn mt-1"
                onClick={startCreate}
                disabled={writeApi === null}
                title={writeApi === null ? '功能就绪中' : '新建文件夹'}
              >
                <IconPlus width={14} height={14} />
                新建文件夹
              </button>
            </div>
          ) : prefs.view === 'list' ? (
            /* `--pl-name-w` 是名称列宽的唯一来源：表头与所有行共用它，所以只会一起变。
               `resizing` 时整块禁选 + 全局改光标，拖到文字上也不会把行文字选中。 */
            <div
              ref={listRootRef}
              className={`flex min-h-full flex-col ${resizing ? 'select-none cursor-col-resize' : ''}`}
              style={{ '--pl-name-w': `${nameWidth}px` } as CSSProperties}
            >
              {/* 列头（F1）：四列可点排序；当前键 accent + 方向箭头。
                  「名称」右侧那 6px 是列宽拖动把手（绝对定位，不占布局宽度）。 */}
              <div className="sticky top-0 z-[1] flex items-center gap-2.5 border-b border-line bg-surface px-3 py-2 text-xs">
                <span className="w-7 shrink-0" />
                <span
                  className="relative min-w-0"
                  style={{ width: 'var(--pl-name-w)', flex: 'none' }}
                >
                  <ColumnSortButton label="名称" active={prefs.sortKey === 'name'} dir={prefs.sortDir} onClick={() => sortByColumn('name')} className="w-full justify-start" />
                  {/* 拖动把手：**必须绝对定位**。若作为 flex 子项插在名称与「类型」之间，
                      它会把后面三列整体推右 6px + 一个 gap，而数据行没有这个元素 →
                      表头与行必然错位。straddle 到 gap 里（-right-[3px]）既能压住列边界，
                      又不动任何布局。 */}
                  <div
                    role="separator"
                    aria-orientation="vertical"
                    aria-label="拖动调整名称列宽度，双击复位"
                    title="拖动调整列宽（双击复位）"
                    data-pin-col-resizer="1"
                    className="group absolute -right-[3px] top-0 z-[2] flex h-full w-[6px] cursor-col-resize select-none items-center justify-center"
                    onPointerDown={startNameResize}
                    onPointerMove={moveNameResize}
                    onPointerUp={endNameResize}
                    onPointerCancel={endNameResize}
                    onDoubleClick={resetNameWidth}
                    onMouseDown={(e) => e.stopPropagation()}
                    onClick={(e) => e.stopPropagation()}
                  >
                    {/* 静息时不可见、hover / 拖动时一条 accent 细线：不抢列头的视觉重量 */}
                    <span
                      className={`h-full w-px transition-colors ${
                        resizing ? 'bg-accent' : 'bg-transparent group-hover:bg-accent'
                      }`}
                    />
                  </div>
                </span>
                <ColumnSortButton label="类型" active={prefs.sortKey === 'kind'} dir={prefs.sortDir} onClick={() => sortByColumn('kind')} className="w-20 shrink-0 justify-start" />
                <ColumnSortButton label="大小" active={prefs.sortKey === 'size'} dir={prefs.sortDir} onClick={() => sortByColumn('size')} className="w-24 shrink-0 justify-end" />
                <ColumnSortButton label="修改时间" active={prefs.sortKey === 'mtime'} dir={prefs.sortDir} onClick={() => sortByColumn('mtime')} className="w-36 shrink-0 justify-end" />
              </div>
              {sortedEntries.map((entry) => {
                const isSelected = selected.has(entry.name)
                const showBefore = reorderIndicator?.name === entry.name && reorderIndicator.pos === 'before'
                const showAfter = reorderIndicator?.name === entry.name && reorderIndicator.pos === 'after'
                return (
                  <div
                    key={`${entry.isDir ? 'd' : 'f'}-${entry.name}`}
                    data-pin-entry="1"
                    data-name={entry.name}
                    {...entryDropAttrs(entry)}
                    {...entryDropInternalAttrs(entry)}
                    {...entryDragProps(entry)}
                    onDragEnter={(e) => { onDropHoverEnter(e); showReorderIndicator(e, entry.name) }}
                    onDragOver={(e) => { onDropHoverEnter(e); showReorderIndicator(e, entry.name) }}
                    onDragLeave={onDropHoverLeave}
                    onDrop={(e) => {
                      onDropHoverLeave(e)
                      const src = internalDragRef.current
                      if (!src) return
                      e.stopPropagation()
                      const el = e.currentTarget as HTMLElement
                      const rect = el.getBoundingClientRect()
                      const zone = e.clientY < rect.top + rect.height / 2 ? 'top' : 'bottom'
                      const intent = decideInternalDrop({
                        overEntryName: entry.name,
                        overEntryIsDir: entry.isDir,
                        source: src,
                        pointerZone: zone,
                        insertAfterName: nextNameOf(entry.name),
                        ctx: { isDir: isDirMap }
                      })
                      if (intent.kind === 'into-dir') {
                        void moveIntoDir(intent.targetName, src.names)
                      } else if (intent.kind === 'reorder') {
                        applyReorderIntent(intent.insertBeforeName, src.names)
                      }
                      clearReorderIndicator()
                    }}
                    role="button"
                    tabIndex={0}
                    onClick={(e) => clickEntry(entry, e)}
                    onDoubleClick={() => openEntry(entry)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        openEntry(entry)
                      }
                    }}
                    onContextMenu={(e) => openEntryMenu(entry, e)}
                    title={
                      entry.isDir
                        ? `${entry.name}\n双击进入文件夹`
                        : `${entry.name}\n双击用系统默认程序打开`
                    }
                    data-reorder-before={showBefore ? '1' : undefined}
                    data-reorder-after={showAfter ? '1' : undefined}
                    className={`flex cursor-pointer items-center gap-2.5 border-b border-line/60 px-3 py-2 transition last:border-0 ${
                      isSelected ? 'bg-accent-tint' : 'hover:bg-elevated/40'
                    }`}
                  >
                    {/* 首列：拖出抓手（28px 方块，hover 显形六点 grip）+ 内拖本体 */}
                    <span
                      className="group/grip relative flex h-7 w-7 shrink-0 cursor-grab items-center justify-center"
                      draggable
                      onDragStart={(e) => beginSystemDragPin(
                        e, entry.name, { pinId, dirRel: relPath, name: entry.name },
                        (payload, cardPng) => window.modvault.dragStartPin(payload, cardPng)
                      )}
                      title="拖到 SketchUp / 资源管理器等外部程序"
                    >
                      {entry.isDir ? (
                        <IconFolder width={16} height={16} />
                      ) : (
                        <PinnedThumbVisual pinId={pinId} dirRel={relPath} entry={entry} iconSize={16} />
                      )}
                      {/* hover 才显形的六点 grip（U1 裁定） */}
                      <span className="pointer-events-none absolute -left-1 top-1/2 -translate-y-1/2 text-tertiary opacity-0 transition-opacity duration-[180ms] group-hover/grip:opacity-100">
                        <IconGripDots width={8} height={14} />
                      </span>
                    </span>
                    <span
                      className="min-w-0"
                      style={{ width: 'var(--pl-name-w)', flex: 'none' }}
                    >
                      {renaming === entry.name ? (
                        <RenameInput
                          value={renameDraft}
                          conflict={renameConflict}
                          onChange={(v) => {
                            setRenameDraft(v)
                            setRenameConflict(false)
                          }}
                          onCancel={() => setRenaming(null)}
                          onCommit={commitRename}
                        />
                      ) : (
                        <span className="block truncate text-[13px] text-primary">{entry.name}</span>
                      )}
                    </span>
                    <span className="w-20 shrink-0 text-[12px] text-muted">{kindLabelOf(entry)}</span>
                    <span className="w-24 shrink-0 text-right text-[12px] text-muted">
                      {entry.isDir ? '—' : formatSize(entry.size)}
                    </span>
                    <span className="w-36 shrink-0 text-right text-[12px] text-muted">
                      {formatTime(entry.mtimeMs)}
                    </span>
                  </div>
                )
              })}
              {/* 新建文件夹行内输入态（F7-2，列表尾） */}
              {creating ? (
                <div className="flex items-center gap-2.5 border-b border-line/60 px-3 py-2 last:border-0">
                  {/* 首列宽度与正常行一致（`h-7 w-7`）：名称列改成固定宽度后，这一格若是
                      老的 `w-4`，新建行的名字会比其他行整体左移 12px，一眼就不齐。 */}
                  <span className="flex h-7 w-7 shrink-0 items-center justify-center text-accent">
                    <IconFolder width={16} height={16} />
                  </span>
                  <span
                    className="flex min-w-0 items-center gap-2"
                    style={{ width: 'var(--pl-name-w)', flex: 'none' }}
                  >
                    <input
                      autoFocus
                      data-esc-own="1"
                      className="pinned-name-input"
                      data-conflict={createConflict === null ? undefined : '1'}
                      value={createDraft}
                      placeholder="新建文件夹"
                      onChange={(e) => {
                        setCreateDraft(e.target.value)
                        setCreateConflict(null)
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          commitCreate()
                        } else if (e.key === 'Escape') {
                          e.preventDefault()
                          e.stopPropagation()
                          setCreating(false)
                        }
                      }}
                      onBlur={() => {
                        if (createConflict === null) setCreating(false)
                      }}
                    />
                    {createConflict !== null ? (
                      <span className="shrink-0 text-[12px] text-danger">
                        {createConflict === 'exists' ? '名称已存在' : '名称含有不允许的字符'}
                      </span>
                    ) : null}
                  </span>
                </div>
              ) : null}
              {/* 截断明示行（F8-1） */}
              {truncated ? (
                <div className="flex items-center justify-center gap-1.5 bg-elevated/40 px-3 py-2.5 text-[12px] text-muted">
                  <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-tertiary" />
                  已显示前 2000 项，请进入子文件夹查看更多
                </div>
              ) : null}
            </div>
          ) : (
            /* 图标视图（F2）：类型图标磁贴网格；列宽 / 间距 / 磁贴尺寸按 pin 的
               `gridSize` 取（4 档，默认 md = 改造前的 112px 一档，见 PINNED_GRID_METRICS） */
            <div className={`grid min-h-full ${gridMetrics.cols} content-start p-4`}>
              {sortedEntries.map((entry) => {
                const isSelected = selected.has(entry.name)
                const showBefore = reorderIndicator?.name === entry.name && reorderIndicator.pos === 'before'
                const showAfter = reorderIndicator?.name === entry.name && reorderIndicator.pos === 'after'
                return (
                  <div
                    key={`${entry.isDir ? 'd' : 'f'}-${entry.name}`}
                    data-pin-entry="1"
                    data-name={entry.name}
                    {...entryDropAttrs(entry)}
                    {...entryDropInternalAttrs(entry)}
                    {...entryDragProps(entry)}
                    onDragEnter={(e) => { onDropHoverEnter(e); showReorderIndicator(e, entry.name) }}
                    onDragOver={(e) => { onDropHoverEnter(e); showReorderIndicator(e, entry.name) }}
                    onDragLeave={onDropHoverLeave}
                    onDrop={(e) => {
                      onDropHoverLeave(e)
                      const src = internalDragRef.current
                      if (!src) return
                      e.stopPropagation()
                      // 图标视图恒传 'center'（设计 §1.5 风险⑦：格子网格没有条目之间的明确空隙）
                      const intent = decideInternalDrop({
                        overEntryName: entry.name,
                        overEntryIsDir: entry.isDir,
                        source: src,
                        pointerZone: 'center',
                        insertAfterName: nextNameOf(entry.name),
                        ctx: { isDir: isDirMap }
                      })
                      if (intent.kind === 'into-dir') {
                        void moveIntoDir(intent.targetName, src.names)
                      } else if (intent.kind === 'reorder') {
                        applyReorderIntent(intent.insertBeforeName, src.names)
                      }
                      clearReorderIndicator()
                    }}
                    role="button"
                    tabIndex={0}
                    onClick={(e) => clickEntry(entry, e)}
                    onDoubleClick={() => openEntry(entry)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault()
                        openEntry(entry)
                      }
                    }}
                    onContextMenu={(e) => openEntryMenu(entry, e)}
                    title={entry.name}
                    data-reorder-before={showBefore ? '1' : undefined}
                    data-reorder-after={showAfter ? '1' : undefined}
                    className={`flex cursor-pointer flex-col items-center gap-2 rounded-lg px-2 py-3 transition ${
                      isSelected ? 'bg-accent-tint' : 'hover:bg-elevated/40'
                    }`}
                  >
                    {/* 拖出抓手（图标视图磁贴）：与本体是不同 DOM 元素，各自 draggable */}
                    <span
                      className={`group/grip relative flex ${gridMetrics.tile} cursor-grab items-center justify-center overflow-hidden rounded-lg ${
                        entry.isDir ? 'bg-accent-tint text-accent' : 'border border-line bg-surface text-secondary'
                      }`}
                      draggable
                      onDragStart={(e) => beginSystemDragPin(
                        e, entry.name, { pinId, dirRel: relPath, name: entry.name },
                        (payload, cardPng) => window.modvault.dragStartPin(payload, cardPng)
                      )}
                      title="拖到 SketchUp / 资源管理器等外部程序"
                    >
                      {/* 文件 = 缩略图撑满磁贴（object-contain，圆角由容器裁切）；
                          请求中/失败/不支持 → 类型图标或品牌大字卡兜底 */}
                      {entry.isDir ? (
                        <IconFolder width={gridMetrics.icon} height={gridMetrics.icon} />
                      ) : (
                        <PinnedThumbVisual
                          pinId={pinId}
                          dirRel={relPath}
                          entry={entry}
                          iconSize={gridMetrics.icon}
                        />
                      )}
                      {/* hover 才显形的六点 grip（U1 裁定） */}
                      <span className="pointer-events-none absolute -left-1 top-1/2 -translate-y-1/2 text-tertiary opacity-0 transition-opacity duration-[180ms] group-hover/grip:opacity-100">
                        <IconGripDots width={8} height={14} />
                      </span>
                    </span>
                    {/* 名字区：**固定预留两行高度**（`min-h-[30px]` = 2 × 15px 行高），
                        一行名字时下方留白 → 整排卡片底边对齐；最多两行，超出才省略
                        （2026-11-25 用户需求②：允许文件及图标显示为两排文字）。
                        字号 / 行高与主库卡片标题同一套（12px / leading-[15px]）。 */}
                    {renaming === entry.name ? (
                      <span className="flex min-h-[30px] w-full items-center">
                        <RenameInput
                          value={renameDraft}
                          conflict={renameConflict}
                          onChange={(v) => {
                            setRenameDraft(v)
                            setRenameConflict(false)
                          }}
                          onCancel={() => setRenaming(null)}
                          onCommit={commitRename}
                        />
                      </span>
                    ) : (
                      <div
                        className="line-clamp-2 min-h-[30px] w-full text-center text-[12px] leading-[15px] text-primary"
                        title={entry.name}
                      >
                        {entry.name}
                      </div>
                    )}
                  </div>
                )
              })}
              {creating ? (
                <div className="flex flex-col items-center gap-2 rounded-lg px-2 py-3">
                  <span className={`flex ${gridMetrics.tile} items-center justify-center rounded-lg bg-accent-tint text-accent`}>
                    <IconFolder width={gridMetrics.icon} height={gridMetrics.icon} />
                  </span>
                  {/* 与正常卡片同高：名字区同样预留两行（输入框 26px 在这 30px 里居中） */}
                  <span className="flex min-h-[30px] w-full items-center">
                    <input
                      autoFocus
                      data-esc-own="1"
                      className="pinned-name-input"
                      data-conflict={createConflict === null ? undefined : '1'}
                      value={createDraft}
                      placeholder="新建文件夹"
                      onChange={(e) => {
                        setCreateDraft(e.target.value)
                        setCreateConflict(null)
                      }}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter') {
                          e.preventDefault()
                          commitCreate()
                        } else if (e.key === 'Escape') {
                          e.preventDefault()
                          e.stopPropagation()
                          setCreating(false)
                        }
                      }}
                      onBlur={() => {
                        if (createConflict === null) setCreating(false)
                      }}
                    />
                  </span>
                  {createConflict !== null ? (
                    <span className="text-[12px] text-danger">
                      {createConflict === 'exists' ? '名称已存在' : '名称含有不允许的字符'}
                    </span>
                  ) : null}
                </div>
              ) : null}
              {truncated ? (
                <div className="col-span-full flex items-center justify-center gap-1.5 rounded-lg bg-elevated/40 px-3 py-2.5 text-[12px] text-muted">
                  <span aria-hidden className="h-1.5 w-1.5 rounded-full bg-tertiary" />
                  已显示前 2000 项，请进入子文件夹查看更多
                </div>
              ) : null}
            </div>
          )}
          {/* 框选矩形（F6b：accent 1px 虚线 + 8% tint；几何由 marquee 状态机直改样式） */}
          <div ref={marqueeBoxRef} className="pinned-marquee-box" aria-hidden="true" />
        </div>
      )}

      {/* 操作提示行（编辑态换成对应提示）：低调胶囊小浮岛（.pinned-browser-foot），
          左缘对齐上下两块卡（ml-5），文字从 muted 提到 secondary——深色主题下
          #636368 压半透明底会被浅壁纸吃掉，#98989e 实测 ≈4:1。
          2026-12-03：高度钉死成 `--status-pill-h`（实测 25.83px，钉 26px）+ `--status-pill-mb`，
          让 `BottomStack` 的锚点可以精确算出来（11px 字的 line-height 会随字体漂，
          墙纸/字号一变就重新变成"气泡压在这行字上"）。改 h / mb 要同步 styles.css。 */}
      <div className="pinned-browser-foot mb-[var(--status-pill-mb)] ml-5 mr-auto mt-0 flex h-[var(--status-pill-h)] w-fit max-w-full shrink-0 items-center truncate px-3 text-[11px] text-secondary">
        {footerHint}
      </div>

      {/* ── 右键菜单 / 排序浮层 ───────────────────────────────────────────── */}
      {menu !== null ? (
        <PinnedBrowserMenu
          x={menu.x}
          y={menu.y}
          items={menuItems}
          onClose={() => setMenu(null)}
        />
      ) : null}
      {sortMenuAt !== null ? (
        <PinnedBrowserMenu
          x={sortMenuAt.x}
          y={sortMenuAt.y}
          items={sortMenuItems}
          onClose={() => setSortMenuAt(null)}
        />
      ) : null}
      {sizeMenuAt !== null ? (
        <PinnedBrowserMenu
          x={sizeMenuAt.x}
          y={sizeMenuAt.y}
          items={sizeMenuItems}
          onClose={() => setSizeMenuAt(null)}
        />
      ) : null}
      {crumbMenuAt !== null ? (
        <PinnedBrowserMenu
          x={crumbMenuAt.x}
          y={crumbMenuAt.y}
          items={crumbMenuItems}
          onClose={() => setCrumbMenuAt(null)}
        />
      ) : null}

      {/* ── 多选浮条（F6）：计数 + 压缩 / 删除 / 清除选择 ───────────────────
          2026-12-03：只选 1 个文件时**不出现**（用户原话：「我单纯选择了一个文件的
          情况下，下方的那一个气泡是不是可以不出现呀？」）。浮条本就是批量语义 ——
          单选要的删除 / 压缩在右键菜单里都有，另外补了 `Delete` 键（见 keydown）。
          定位改为 `BottomStack` 的 order=3：与提示气泡、撤销条同一列，不再互相压。 */}
      {selected.size > 1 && error === null && !loading ? (
        <BottomStackItem order={3}>
          <div className="pointer-events-auto flex items-center gap-2 rounded-modal border border-line bg-surface px-3 py-2 shadow-modal">
            <span className="px-1 text-[13px] text-primary">已选 {selected.size} 项</span>
            <span aria-hidden className="h-4 w-px bg-line" />
            <button
              type="button"
              className="btn !py-1"
              onClick={() => compressTargets(selectedEntries)}
              disabled={writeApi === null}
              title={writeApi === null ? '功能就绪中' : '压缩所选'}
            >
              <IconStack width={14} height={14} />
              压缩
            </button>
            <button
              type="button"
              className={`btn !py-1 text-danger ${writeApi === null ? 'cursor-not-allowed opacity-40' : ''}`}
              onClick={() => setDialog({ kind: 'delete', targets: selectedEntries })}
              disabled={writeApi === null}
              title={writeApi === null ? '功能就绪中' : '移入回收站'}
            >
              删除
            </button>
            <button type="button" className="btn btn-ghost !py-1" onClick={clearSelection}>
              清除选择
            </button>
          </div>
        </BottomStackItem>
      ) : null}

      {/* ── 删除 / 粘贴撤销条：5 秒自动收尾。定位在 BottomStack 的 order=2
          （在提示气泡之上、多选浮条之下），与气泡同列，天然不重叠。 ──────────── */}
      {undoBar !== null ? (
        <BottomStackItem order={2}>
          <div className="pointer-events-auto flex items-center gap-2.5 rounded-modal border border-line bg-surface px-4 py-2.5 shadow-modal">
            <span className="flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-success text-white">
              <svg width="10" height="10" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="3.2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M20 6L9 17l-5-5" />
              </svg>
            </span>
            <span className="text-[13px] text-secondary">
              {undoBar.pasteNames !== undefined
                ? `已粘贴 ${undoBar.count} 项`
                : `已把 ${undoBar.count === 1 ? `「${undoBar.first}」` : `${undoBar.count} 项`}移入回收站`}
              {undoBar.pasteNames !== undefined
                ? '，撤销将把它们移入回收站'
                : undoBar.tokens.length > 0
                  ? '，可在原位置还原'
                  : ''}
            </span>
            {/* 有 token（软件内隐藏回收区）→ 逐个真实还原；全为系统回收站项 → 只刷新列表。 */}
            <button
              type="button"
              className="shrink-0 rounded-md bg-accent px-2.5 py-1 text-[12px] font-semibold text-white transition active:scale-[.98]"
              onClick={performUndo}
              title={
                undoBar.pasteNames !== undefined
                  ? '把刚粘贴的条目移入回收站'
                  : undoBar.tokens.length > 0
                    ? '还原到原位置'
                    : '刷新列表'
              }
            >
              撤销 {undoSecondsLeft}s
            </button>
          </div>
        </BottomStackItem>
      ) : null}

      {/* ── 确认层：删除（F7-3）/ 站方推广文件（共用一个状态位，一次一层）─── */}
      {dialog !== null ? <ConfirmDialogLayer dialog={dialog} onClose={() => setDialog(null)} onDelete={commitDelete} onAdOpen={(entry) => openFileDirect(entry.name)} /> : null}

      {/* ── 回收站面板：列出本钉选目录隐藏回收区条目，逐个还原（无永久删除）── */}
      {trashOpen ? (
        <PinnedTrashPanel pinId={pinId} onClose={() => setTrashOpen(false)} onRestored={refresh} />
      ) : null}

      {/* ── 空格 Quick Look：大图快览浮层（Esc 关且保留选中；←/→ 序列内移动）── */}
      {quickLookName !== null ? (
        <PinnedQuickLook
          pinId={pinId}
          dirRel={relPath}
          entries={sortedEntries}
          currentName={quickLookName}
          onNavigate={(name) => {
            setQuickLookName(name)
            setSelected(new Set([name]))
            anchorRef.current = name
          }}
          onClose={() => setQuickLookName(null)}
        />
      ) : null}

      {/* ── 条目「属性」弹窗（2026-12-03，docs/69 §4.2）：只读字段表 + 两个跳转按钮 ──
          Esc / 层级 / 遮罩全部由 Modal 接管（层栈里它在菜单之上）；
          「复制路径」「打开文件位置」直接复用浏览器既有的两个回调，不另写定位逻辑。 */}
      {propsEntry !== null ? (
        <PinnedEntryPropsDialog
          pinId={pinId}
          dirRel={relPath}
          entry={propsEntry}
          onClose={() => setPropsEntry(null)}
          onReveal={(entry) => revealEntry(entry)}
          onCopyPath={(entry) => copyEntryPath(entry)}
        />
      ) : null}
    </div>
  )
}

/* ────────────────────────────────────────────────────────────────────────────
 * 内部小组件（不导出）
 * ──────────────────────────────────────────────────────────────────────────── */

/** 列头排序按钮（当前键 accent + 方向箭头；其余 muted） */
function ColumnSortButton({
  label,
  active,
  dir,
  onClick,
  className
}: {
  label: string
  active: boolean
  dir: 'asc' | 'desc'
  onClick: () => void
  className: string
}): ReactElement {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`flex shrink-0 items-center gap-1 text-xs transition ${
        active ? 'text-accent' : 'text-muted hover:text-primary'
      } ${className}`}
    >
      {label}
      <span aria-hidden className="text-[10px] leading-none">
        {active ? (dir === 'asc' ? '↑' : '↓') : '⇅'}
      </span>
    </button>
  )
}

/** 行内重命名输入框（F7-1）：全选文字、Enter 确认、Esc 取消（data-esc-own 让路层栈） */
function RenameInput({
  value,
  conflict,
  onChange,
  onCancel,
  onCommit
}: {
  value: string
  conflict: boolean
  onChange: (v: string) => void
  onCancel: () => void
  onCommit: () => void
}): ReactElement {
  return (
    <span className="flex min-w-0 flex-1 items-center gap-2">
      <input
        autoFocus
        data-esc-own="1"
        className="pinned-name-input"
        data-conflict={conflict ? '1' : undefined}
        value={value}
        onFocus={(e) => e.currentTarget.select()}
        onChange={(e) => onChange(e.target.value)}
        onClick={(e) => e.stopPropagation()}
        onDoubleClick={(e) => e.stopPropagation()}
        onKeyDown={(e: ReactKeyboardEvent<HTMLInputElement>) => {
          if (e.key === 'Enter') {
            e.preventDefault()
            onCommit()
          } else if (e.key === 'Escape') {
            e.preventDefault()
            e.stopPropagation()
            onCancel()
          }
        }}
        onBlur={() => onCommit()}
      />
      {conflict ? <span className="shrink-0 text-[12px] text-danger">名称已存在</span> : null}
    </span>
  )
}

/** 确认层（删除 F7-3 / 站方推广文件共用外壳；escLayer 接管 Esc，遮罩点击关闭） */
function ConfirmDialogLayer({
  dialog,
  onClose,
  onDelete,
  onAdOpen
}: {
  dialog: { kind: 'delete'; targets: FsEntry[] } | { kind: 'ad'; entry: FsEntry }
  onClose: () => void
  onDelete: (targets: readonly FsEntry[]) => void
  onAdOpen: (entry: FsEntry) => void
}): ReactElement {
  const depth = useEscLayer(onClose, true)
  const isDelete = dialog.kind === 'delete'
  const targets = isDelete ? dialog.targets : []
  return (
    <div
      className={`dialog-scrim fixed inset-0 ${zClassForDepth(depth)} flex items-center justify-center p-6`}
      onClick={onClose}
    >
      <div
        className="w-full max-w-[400px] rounded-modal border border-line bg-surface p-5 shadow-modal"
        onClick={(e) => e.stopPropagation()}
      >
        {isDelete ? (
          <>
            <span className="mb-3 flex h-10 w-10 items-center justify-center rounded-lg bg-danger-tint text-danger">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M3 6h18" />
                <path d="M19 6v14a2 2 0 01-2 2H7a2 2 0 01-2-2V6" />
                <path d="M8 6V4a2 2 0 012-2h4a2 2 0 012 2v2" />
              </svg>
            </span>
            <h2 className="text-base font-semibold text-primary">移入回收站</h2>
            <p className="mt-1.5 text-[13px] leading-5 text-secondary">
              {targets.length === 1
                ? `将把「${targets[0]?.name ?? ''}」移入回收站。`
                : `将把以下 ${targets.length} 项移入回收站：`}
            </p>
            {targets.length > 1 ? (
              <ul className="mt-2 max-h-40 overflow-auto rounded-md border border-line px-3 py-2 text-[12px] leading-5 text-muted">
                {targets.slice(0, 8).map((t) => (
                  <li key={t.name} className="truncate">
                    {t.name}
                  </li>
                ))}
                {targets.length > 8 ? <li className="text-tertiary">… 共 {targets.length} 项</li> : null}
              </ul>
            ) : null}
            <p className="mt-2 text-[12px] text-muted">
              本地文件进系统回收站；网络位置的文件进软件内回收区，都可在撤销条或回收站中还原，软件不做永久删除。
            </p>
            <div className="mt-4 flex items-center justify-end gap-2">
              <button type="button" className="btn" onClick={onClose}>
                取消
              </button>
              <button
                type="button"
                className="inline-flex items-center gap-1.5 rounded-btn bg-danger px-3 py-1.5 text-sm font-medium text-white transition hover:opacity-90 active:scale-[.98]"
                onClick={() => {
                  onDelete(targets)
                  onClose()
                }}
              >
                移入回收站
              </button>
            </div>
          </>
        ) : (
          <>
            <span className="mb-3 flex h-10 w-10 items-center justify-center rounded-lg bg-accent-tint text-accent">
              <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <circle cx="12" cy="12" r="10" />
                <path d="M12 8v4M12 16h.01" />
              </svg>
            </span>
            <h2 className="text-base font-semibold text-primary">该文件疑似站方推广文件</h2>
            <p className="mt-1.5 break-all text-[13px] leading-5 text-secondary">
              「{dialog.entry.name}」仍要打开吗？
            </p>
            <p className="mt-2 text-[12px] text-muted">这类文件通常是平台说明或推广页，不是素材本体。</p>
            <div className="mt-4 flex items-center justify-end gap-2">
              <button type="button" className="btn" onClick={onClose}>
                取消
              </button>
              <button
                type="button"
                className="btn btn-primary"
                onClick={() => {
                  onAdOpen(dialog.entry)
                  onClose()
                }}
              >
                仍要打开
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  )
}

/* ── 小图标（本组件专用，24 网格线性，与 icons.tsx 同口径）────────────────── */

type IconProps = { width?: number; height?: number }

const IconChevronLeft = (_p?: IconProps): ReactElement => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M14.5 5.5L8 12l6.5 6.5" />
  </svg>
)
const IconChevronRight = (_p?: IconProps): ReactElement => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.25" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M9.5 5.5L16 12l-6.5 6.5" />
  </svg>
)
const IconSortArrows = (_p?: IconProps): ReactElement => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M7.6 4.5v15M4.5 16.5l3.1 3 3.1-3" />
    <path d="M16.4 19.5v-15M13.3 7.5l3.1-3 3.1 3" />
  </svg>
)
/**
 * 图标大小（2026-12-01 用户第三版口径）：**大框套小框 + 下方滑轨**。
 *
 * 前两版都被否了：① 一大一小两个方块 → 读成"画中画 / 复制"；② 三根递增竖条 →
 * 读成"信号强度 / 音量"。用户给的正解是「图形 + 轨道」：图形只负责"这是尺寸"，
 * 轨道（横线 + 竖柄）才是"可以调"的那层语义 —— 这是滑块控件的通用长相，一眼可认。
 * 框用「外框套内框」而不是单框：单框读成"选中 / 边框样式"，套框才读得出"大小"。
 *
 * 尺寸 16 / 描边 1.9（而不是其它小图标的 14 / 2.25）：24 网格里塞"框 + 轨道"两层，
 * 14px 下轨道与框会糊成一坨；16px 显示时若仍用 2，视觉重量会比旁边的列表 / 网格图标重
 * （它们 14px × 2.25 ≈ 视觉 1.3），1.9 × 16/24 ≈ 1.27，才同一权重。
 * 按钮高度不受影响：`.btn` 是 `inline-flex items-center` + `text-sm`（20px 行盒），
 * 行盒本来就比 16px 图标高，所以与右侧「排序」按钮仍然同高、同一基线。
 */
const IconGridSize = (_p?: IconProps): ReactElement => (
  <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    {/* 上方：外框 + 内框（套框 = 大小） */}
    <rect x="6.5" y="2.5" width="11" height="11" rx="1.6" />
    <rect x="10" y="6" width="4" height="4" rx="1" />
    {/* 下方：轨道两段 + 竖向滑柄（滑轨 = 可调） */}
    <path d="M4 19.5h5.4M14.6 19.5H20" />
    <path d="M12 16.4v6.2" />
  </svg>
)
const IconStack = (_p?: IconProps): ReactElement => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M12 3.6l8 4.2-8 4.2-8-4.2z" />
    <path d="M4 12.4l8 4.2 8-4.2" />
    <path d="M4 16.6l8 4.2 8-4.2" />
  </svg>
)
const IconExtract = (_p?: IconProps): ReactElement => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
    <path d="M3 12v7a1.5 1.5 0 001.5 1.5h15A1.5 1.5 0 0021 19v-7" />
    <path d="M3 12h4.5M16.5 12H21" />
    <path d="M12 11V2" />
    <path d="M8.5 5.5L12 2l3.5 3.5" />
  </svg>
)

export default PinnedFolderBrowser
