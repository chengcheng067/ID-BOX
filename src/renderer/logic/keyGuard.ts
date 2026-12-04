/**
 * 全局快捷键的**输入态让路**判据（TODO-15 T01 抽出，T04 的 Ctrl+W / Ctrl+T /
 * Ctrl+Tab 全部走这里）。
 *
 * 为什么单独一个文件：现在 `PinnedFolderBrowser` / `AssetGrid` / `QuickLookOverlay` /
 * `PinnedQuickLook` / `TriageOverlay` 各有一份同款小函数（T01 **不合并**，避免改动
 * 既有键位语义 —— 详见 docs/67 §6.4 的"与改动前逐字一致"）。App 层新加的四个键必须
 * 有一份可单测、零依赖的公共判据，否则"输入框里按 Ctrl+A 会不会全选标签"只能靠手测。
 *
 * ## 口径
 * - `INPUT` / `TEXTAREA` / `SELECT` / `isContentEditable` → true（一律不拦全局键）。
 * - 判据基于**结构**而非 `instanceof HTMLElement`：本仓 vitest 是 `environment:'node'`，
 *   没有 DOM 全局，`instanceof HTMLElement` 会在 import 阶段就炸（现有几份副本都是
 *   结构判定的写法，照抄这个纪律）。
 *
 * 注：既有 `PinnedFolderBrowser` 那份**没有** `SELECT`（行内重命名只涉及 input），
 * 这里按多数派补上 SELECT —— 对 App 层新键更保守。T01 不改浏览器那份，所以
 * `Backspace` / `Alt+←→` / `Esc` / `Ctrl+A` 的既有行为逐字不变。
 */

/** 输入控件 / 可编辑区判定：`true` = 全局键必须让路 */
export function isTypingTarget(target: EventTarget | null): boolean {
  const node = target as HTMLElement | null
  if (!node || typeof node.tagName !== 'string') return false
  const tag = node.tagName
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || node.isContentEditable === true
}
