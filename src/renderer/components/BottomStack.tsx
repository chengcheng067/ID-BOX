import { createContext, useContext, useState, type ReactElement, type ReactNode } from 'react'
import { createPortal } from 'react-dom'

/**
 * **底部浮层的统一堆叠容器**（2026-12-03 用户实测「两个气泡叠在一起」）。
 *
 * ## 要修的问题（不是"再调大一点 bottom"）
 * 底部原来有四个各自定位的浮层，它们的锚点互相不知道对方存在：
 * - `NoticeToast`：`fixed bottom-4`（16px）+ z-48，本体约 44px、带撤销条约 76px → 占 16–92px；
 * - 多选浮条：`fixed bottom-16`（64px）+ z-40；
 * - 删除 / 粘贴撤销条：**也是** `bottom-16 z-40`；
 * - （裁剪前的归类撤销条同在 NoticeToast 里。）
 * 64px 落在 16–92px 区间里 → 必现重叠。截图里「已选 1 项…」那条压在「已粘贴 0 项…」上，
 * 就是它。
 *
 * ## 为什么选"同一个容器"而不是算一个更大的 bottom
 * 气泡文案会换行、带撤销条时会变高、窄窗口下更高 —— 任何写死的像素值都只是把 bug
 * 推迟到"下一条更长的提示"。这里改成**一个 `flex-col-reverse` 的列**：谁在场谁占位，
 * 高度由内容决定，天然不重叠，也没有"动态 bottom"（`NoticeToast` 注释里明确禁止过它 ——
 * 动态 bottom 会让两个浮层互相抖）。堆叠容器正是那条禁令的正解。
 *
 * ## 用法
 * - App 根渲染一次 `<BottomStackProvider>`（把整棵树包住，两个组件才共享同一个 host）；
 * - 谁要贴在底部，就用 `<BottomStackItem order={n}>` 包住自己的卡片：
 *   `n` 越小越靠屏幕边缘（`flex-col-reverse` 的第一个就是最下面那条）。
 *
 * ## 顺序（从贴底往上）与优先级（2026-12-03 拍板）
 *
 * | order | 谁 | 为什么在这一层 |
 * |---|---|---|
 * | 1 | 提示气泡 `NoticeToast`（含删除 / 归类撤销行） | 「刚刚发生的事」最贴用户视线，且它最矮 |
 * | 2 | 钉选浏览器的删除 / 粘贴撤销条 | 同为「刚刚发生的事」，带倒计时，必须在最易点的位置 |
 * | 3 | 多选浮条 | 「正要做的事」：对选中项的批量操作入口 |
 * | 4 | 拖放结果条 `PinnedDropBar` | 「刚放完」的结果，但常在拖拽过程就已经出现，次于提示 |
 * | 5 | 导入队列 `ImportQueue` | 「正在/排队进行」：它的更新频率最低，被压住也不影响判断 |
 *
 * 优先级口径（team-lead 2026-12-03）：**提示与撤销 > 操作浮条 > 队列** ——
 * 前两者是"刚刚发生的事"（说完就走），后两者是"正在发生/待处理"（会一直在场）。
 * 所以偶发元素永远贴底、常驻元素永远在上，避免常驻条把一次性反馈挤到看不出来的位置。
 *
 * ## 约束
 * - 容器 `pointer-events-none`，每张卡片自己开 `pointer-events-auto`（沿用旧写法）；
 * - 容器 z-48 = `Z_NOTICE_BUBBLE`，仍低于最底层弹窗 50 —— 弹窗永远在上面；
 * - 容器**不设宽度**（`items-center` + 卡片自带宽高），多选浮条与气泡可以各自不同宽；
 * - **锚点由 CSS 变量算出来**（`--bottom-stack-offset` = 状态胶囊 + 间距 = 52px，见
 *   `styles.css` 那段实测注释）。不要改回 `bottom-4` 之类的手写值 —— 那正是气泡压在
 *   底部状态栏上的原因。
 */
const BottomStackContext = createContext<HTMLElement | null>(null)

/** 底部堆叠容器（全应用只挂一次）。`host` 就绪前，Item 渲染为 null。 */
export function BottomStackProvider({ children }: { children: ReactNode }): ReactElement {
  const [host, setHost] = useState<HTMLElement | null>(null)
  return (
    <BottomStackContext.Provider value={host}>
      {children}
      {/* 锚点 = `--bottom-stack-offset`（胶囊 26 + 下边距 10 + 间距 16 = 52px）。
          2026-12-03 用户：「这个弹出的气泡，我觉得还是要上移吧，因为这个底边和下面的排版
          不够美观」—— 原来 `bottom-4`(16px) 时气泡直接压在那行操作提示上（实测重叠 20px）。 */}
      <div
        ref={setHost}
        data-bottom-stack=""
        className="pointer-events-none fixed bottom-[var(--bottom-stack-offset)] left-1/2 z-48 flex -translate-x-1/2 flex-col-reverse items-center gap-2"
      />
    </BottomStackContext.Provider>
  )
}

/**
 * 把一张底部卡片投进堆叠容器。`order` 见上方分配表（1 = 最贴底）。
 *
 * 读不到 host 时渲染 null：这种情况只会出现在"忘了包 Provider"，
 * 与其让浮层错位在文档流里，不如什么都不画（配合下方 dev 告警）。
 */
export function BottomStackItem({
  order,
  children
}: {
  order: number
  children: ReactNode
}): ReactElement | null {
  const host = useContext(BottomStackContext)
  if (host === null) return null
  return createPortal(
    <div className="pointer-events-none flex justify-center" style={{ order }}>
      {children}
    </div>,
    host
  )
}
