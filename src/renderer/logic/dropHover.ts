/**
 * 拖放落点的**悬停高亮**（`data-drop-hover`，docs/65 §6.3）。
 *
 * 为什么直接写 DOM 属性而不是 `useState`：`dragover` 每秒能来几十次（鼠标抖一下就
 * 两三次），每次 `setState` 都会让宿主组件（首页整排卡 / 几百行的浏览器）重渲染。
 * 高亮是纯装饰，没有 React 需要知道的东西 —— 直接改 dataset 最省。
 *
 * ⚠️ **不许在这里 `preventDefault` 或 `stopPropagation`**：`preventDefault` 是
 * App 的全窗监听统一做的（否则 drop 不会来）；`stopPropagation` 会让全窗分派器
 * 拿不到事件路径，落点判定直接失效。
 */
import type { DragEvent as ReactDragEvent } from 'react'

/** 悬停高亮的属性名（CSS 钩子，不参与逻辑） */
export const DROP_HOVER_ATTR = 'data-drop-hover'

/** 这次拖拽是否带外部文件（应用内归类拖拽不该点亮文件落点） */
function carriesFiles(e: ReactDragEvent<Element>): boolean {
  const types = e.dataTransfer?.types
  if (!types) return false
  // `DataTransferItemList` / `DOMStringList` 都有 `includes`，但 Node 环境的类型里没有
  return Array.prototype.includes.call(types, 'Files') as boolean
}

/** 拖拽经过：点亮（同一元素重复进入幂等） */
export function onDropHoverEnter(e: ReactDragEvent<Element>): void {
  if (!carriesFiles(e)) return
  e.currentTarget.setAttribute(DROP_HOVER_ATTR, '1')
}

/** 拖拽离开 / 松手：熄灭 */
export function onDropHoverLeave(e: ReactDragEvent<Element>): void {
  e.currentTarget.removeAttribute(DROP_HOVER_ATTR)
}
