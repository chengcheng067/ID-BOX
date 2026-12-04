import { useEffect, useRef, type ReactElement } from 'react'
import type { PinnedTabsState, PinRef } from '../../logic/pinnedTabs'
import { livePinNameOf, toTabItems } from '../../logic/pinnedTabs'
import { DROP_CLAIM_ATTR, DROP_CLAIM_ID_ATTR } from '../../logic/dropRoute'
import { IconPlus, IconClose } from '../../icons'
import './pinned-tabs.css'

/**
 * 快捷文件夹标签栏（TODO-15 T02 · docs/67 §1.5）。
 *
 * ## 只画、不认业务
 * 组件只拿 `state` + `pins` 出展示模型（`toTabItems`），四个动作全由 App 传入：
 * 打开首页视图 / 激活某个标签 / 关某个标签 / 新建标签。**这里不碰 store、不算焦点转移**
 * （那些口径全在 `logic/pinnedTabs.ts`，组件里重算一份必然漂移）。
 *
 * ## 两个正交的渲染条件（v1.1 核心）
 * - 标签栏：`tabs.length > 0` 就渲染 —— 即使 `activeId === null`（回首页保留标签）也照常显示；
 * - 内容区：由 App 按 `activeId !== null` 决定挂浏览器还是 HomeCover，与本组件无关。
 *
 * ## 首页视图的"无激活态"是硬要求
 * `active` 只有在 `activeId !== null` 时才可能为 true：首页视图下**所有**标签统一
 * `text-secondary`、无 accent 条、无 `bg-card`；根节点 `data-view="home"` 还会换底色 +
 * 标签区 `opacity-80`，让"没有激活项"读成"这是另一层"，而不是"某个标签被选中了"。
 *
 * ⚠️ 关按钮**恒定占位**（`opacity` 切换而非 `display`）：否则激活切换时整排标签横跳；
 * 首页视图下也照常可关（回首页不是把标签冻住）。中键在 Windows 会触发自动滚动，
 * `onMouseDown` 与 `onAuxClick` 两处都要接。
 *
 * ## 拖拽（TODO-15 T05 · docs/67 §4.2/§4.4）
 * - 标签栏是**禁落点**：根节点声明 `data-drop-claim="tabs"`（全局分派器对已认领区
 *   给禁止光标 / 不显示遮罩 / 松手无动作 —— 防的是"拖到标签栏 → chrome 兜底 →
 *   静默导入素材库"的数据污染，docs/67 §6.5 失败模式 #3）。**首页视图下同样认领**
 *   （标签栏那时也在场）。本组件不自带任何拖拽反馈，全靠分派器的 claimed 早退。
 * - `dragActive`（App 传入）：拖拽进行中给交互元素加 `disabled` —— 鼠标物理上点不到
 *   （OS 捕获指针），这是防御 + 视觉一致；键盘的 Ctrl+W/T/Tab 在 App 闸门里禁。
 */
export interface PinnedTabsProps {
  state: PinnedTabsState
  pins: readonly PinRef[]
  onActivate: (id: string) => void
  onClose: (id: string) => void
  onHome: () => void
  onNew: () => void
  /** `tabs.length >= MAX_PINNED_TABS`：置灰 + 说明 */
  newTabBlocked: boolean
  /** 外部拖拽进行中（App 记录）：按钮 disabled，防误触（T05 §4.4） */
  dragActive: boolean
}

export function PinnedTabs({
  state,
  pins,
  onActivate,
  onClose,
  onHome,
  onNew,
  newTabBlocked,
  dragActive
}: PinnedTabsProps): ReactElement {
  const items = toTabItems(state, pins)
  /** `activeId === null`（首页视图）时没有一个标签激活 */
  const activeId = state.activeId
  const refs = useRef(new Map<string, HTMLDivElement>())

  // 激活项变化时滚进可视区；`nearest` + 不平滑（连续 Ctrl+Tab 时平滑滚动会打架）。
  // 首页视图下什么都不做 —— 没有激活项可滚。
  useEffect(() => {
    if (activeId === null) return
    refs.current.get(activeId)?.scrollIntoView({ inline: 'nearest', block: 'nearest' })
  }, [activeId])

  const noTabs = state.tabs.length === 0
  const lastTab = state.tabs[state.tabs.length - 1]
  const newTitle = noTabs
    ? '先从首页打开一个快速访问文件夹'
    : newTabBlocked
      ? '最多 10 个标签'
      : activeId === null && lastTab !== undefined
        ? `在「${livePinNameOf(lastTab, pins)}」新建标签`
        : '新建标签'

  return (
    <div
      /* 2026-12-04 视觉返工：与下方浏览器头卡合并成一张卡 —— 边距/底色/描边/圆角
         全按 data-view 在 pinned-tabs.css 里出（browse=卡顶只上圆角 / home=独立浮岛），
         Tailwind 这边只留行高与内边距。下边框让位给头卡的上边框当分隔线。 */
      className="ptabs flex h-9 shrink-0 items-center gap-1 px-2"
      data-view={activeId === null ? 'home' : 'browse'}
      // T05 §4.2：标签栏 = 禁落点。用 T01 常量声明（手写字符串不会报错，只会静默失效）
      {...{ [DROP_CLAIM_ATTR]: 'tabs', [DROP_CLAIM_ID_ATTR]: 'pinned-tabs' }}
    >
      {/* 回首页固定按钮：只切视图（activeId → null），标签原样保留。
          2026-12-04：材质 = 液态玻璃气泡（.ptabs-homebtn，比激活标签更透），
          形状/尺寸不变；豁免口径同 .ptab-active（同批用户点名）。 */}
      <button
        type="button"
        className="ptabs-homebtn btn btn-ghost shrink-0 !px-2 !py-0.5 text-[12px] rounded-full"
        onClick={onHome}
        disabled={dragActive}
        title="返回首页（Esc）"
      >
        <IconHome />
      </button>

      {/* 2026-12-04 液态玻璃返工：条目改**悬浮胶囊**（h-7 max = 28px 在 36px 行内
          垂直居中，上下各留 4px 空隙 = 泡泡的"脱离感"）。激活态材质在 CSS
          .ptab-active（backdrop-filter 第三处豁免，头注有依据）。 */}
      <div className="ptabs-scroll flex min-w-0 flex-1 items-center gap-1 overflow-x-auto">
        {items.map((item) => {
          const active = activeId !== null && item.id === activeId
          return (
            <div
              key={item.id}
              ref={(el) => {
                if (el !== null) refs.current.set(item.id, el)
                else refs.current.delete(item.id)
              }}
              role="tab"
              aria-selected={active}
              tabIndex={0}
              title={item.pathText}
              className={`ptab group relative flex h-7 w-[180px] min-w-[120px] max-w-[200px] shrink-0 items-center gap-1 rounded-full px-2 text-[12px] ${
                active ? 'ptab-active text-accent' : 'text-secondary'
              }`}
              onClick={() => onActivate(item.id)}
              aria-disabled={dragActive || undefined}
              onKeyDown={(e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault()
                  onActivate(item.id)
                }
              }}
              // 中键：Windows 会先触发自动滚动，必须在 mousedown 就拦下来
              onMouseDown={(e) => {
                if (e.button === 1) e.preventDefault()
              }}
              onAuxClick={(e) => {
                if (e.button !== 1) return
                e.preventDefault()
                onClose(item.id)
              }}
            >
              {/* 2026-12-04 液态玻璃返工：激活指示从 2px accent 顶条改为**左侧 4px 圆点**
                  —— 顶条在胶囊形态下贴不到卡顶，圆点挂在文字左侧一眼可辨。
                  恒定占位（不激活时 visibility 隐藏），与关闭按钮同一套纪律。 */}
              <span
                className="ptab-dot h-1.5 w-1.5 shrink-0 rounded-full bg-accent"
                aria-hidden="true"
              />
              <span className="min-w-0 flex-1 truncate">{item.title}</span>
              <button
                type="button"
                className="ptab-close flex h-5 w-5 shrink-0 items-center justify-center rounded text-muted transition-colors hover:text-primary focus-visible:text-primary"
                title="关闭标签"
                aria-label={`关闭标签：${item.pathText}`}
                disabled={dragActive}
                onClick={(e) => {
                  e.stopPropagation()
                  onClose(item.id)
                }}
              >
                <IconClose width={12} height={12} />
              </button>
            </div>
          )
        })}
      </div>

      {/* `+` 在滚动区**外面**：横向滚动时它固定不动 */}
      <button
        type="button"
        className="btn btn-ghost shrink-0 !px-1.5 !py-0.5"
        onClick={onNew}
        disabled={noTabs || newTabBlocked || dragActive}
        title={newTitle}
        aria-label="新建标签"
      >
        <IconPlus width={14} height={14} />
      </button>
    </div>
  )
}

/** 本地小图标（与浏览器里的 IconHome 同形，保持"回首页"入口视觉一致） */
function IconHome(): ReactElement {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 10.5 12 3l9 7.5" />
      <path d="M5 9.5V21h14V9.5" />
    </svg>
  )
}
