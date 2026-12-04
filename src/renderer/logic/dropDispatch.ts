/**
 * 拖放落点的**执行计划**（T04）：把决策器的输出翻译成"调用方该做什么"。
 *
 * 为什么多这一层而不是直接在组件里 `switch (decision.action)`：
 * ① 三个入口（全窗兜底 / 钉选卡 / 钉选浏览器）必须走**同一套**分派 —— 复制一份
 *    switch 就必然出现"卡片上按 Shift 是移动、浏览器里是复制"这种分裂；
 * ② 这一层是纯函数，`tests/dropRouteClaim.test.ts` 能直接断言映射，
 *    不必起 DOM / 起应用（`decideDrop` 已测过矩阵，这里只测"矩阵 → 动作"的接线）。
 *
 * 纪律：本文件不 import react / electron / store（执行动作由调用方注入）。
 */
import {
  DROP_TEXT,
  fillDropText,
  type DropDecision,
  type DropTextKey,
  type DropZone,
  type DroppedItemFeature
} from './dropRoute'

/** 执行计划：调用方拿它去做真正的 IO（导入 / 复制 / 拒绝） */
export type DropRunPlan =
  | { kind: 'import'; paths: string[] }
  | {
      kind: 'pin'
      pinId: string
      dirRel: string
      dirName: string
      mode: 'copy' | 'move'
      sources: string[]
    }
  | { kind: 'reject'; text: string | null }
  | { kind: 'none' }

/**
 * 决策 → 执行计划。
 *
 * - `import` 分支只能拿**已经过 A 层过滤**的路径（库内回灌必须在这之前剔掉，
 *   见 App.tsx 的 `pathsOutsideLibrary`）——本函数不做过滤，它不是路径守卫；
 * - `pin` 分支的 `sources` 是**全部**拖入项（含文件夹），逐条守卫在主进程；
 * - `reject` 的 `text` 为 `null` = 只显示禁止光标（回收站）。
 */
export function planDropRun(
  decision: DropDecision,
  items: readonly DroppedItemFeature[]
): DropRunPlan {
  switch (decision.action) {
    case 'import':
      return { kind: 'import', paths: items.map((i) => i.path) }
    case 'pin-copy':
    case 'pin-move': {
      const target = decision.pinTarget
      // 决策器保证这两个 action 一定带 pinTarget；没有就是调用方拼错了决策，
      // 宁可"什么都不做"，也不要猜一个目录把文件放进去
      if (target === undefined) return { kind: 'none' }
      return {
        kind: 'pin',
        pinId: target.pinId,
        dirRel: target.dirRel,
        dirName: target.dirName,
        mode: decision.action === 'pin-move' ? 'move' : 'copy',
        sources: items.map((i) => i.path)
      }
    }
    case 'reject':
      return { kind: 'reject', text: decision.rejectReason }
    case 'ignore':
      return { kind: 'none' }
  }
}

/* ────────────────────────────────────────────────────────────────────────────
 * 遮罩文案（拖拽经过时显示）
 * ──────────────────────────────────────────────────────────────────────────── */

export interface DropOverlayText {
  title: string
  /** 第二行（钉选落点常驻「按住 Shift 移动」；导入落点可能是"这是导入"的明示） */
  hint: string | null
  tone: 'import' | 'pin' | 'reject'
}

/** 文案模板里有没有未填的占位符（有 = 这一条现在说不完整，别硬展示） */
function hasPlaceholder(template: string): boolean {
  return /\{\w+\}/.test(template)
}

/**
 * 决策 → 遮罩两行文案。
 *
 * `decision === null`（DOM 里没有任何落点声明 / 拖到窗口空白）= **R8**，语义是导入，
 * 所以按导入文案显示：这是改造前的既有行为，不能因为"没认出落点"就变成什么都不显示
 * （用户会以为拖拽失效）。
 *
 * 钉选落点的第二行**常驻**「按住 Shift 移动」：Shift 是隐藏手势，只在按住时才提示
 * 等于没有这个功能（PRD §2.3 / §6 决策 2 的发现性硬要求）。
 */
export function overlayTextOf(decision: DropDecision | null): DropOverlayText {
  if (decision === null) {
    return { title: DROP_TEXT['overlay.import'], hint: null, tone: 'import' }
  }
  if (decision.action === 'reject') {
    return { title: DROP_TEXT['overlay.reject'], hint: null, tone: 'reject' }
  }
  if (decision.action === 'pin-copy' || decision.action === 'pin-move') {
    const dirName = decision.pinTarget?.dirName ?? ''
    return {
      title: fillDropText('overlay.pin', { dirName }),
      hint: DROP_TEXT['overlay.shiftHint'],
      tone: 'pin'
    }
  }
  // 导入分支：附带说明里挑一条"此刻能完整说出口"的（带占位符的留给结果条）
  const extra = decision.hintKeys.find((key) => !hasPlaceholder(DROP_TEXT[key as DropTextKey]))
  return {
    title: DROP_TEXT['overlay.import'],
    hint: extra === undefined ? null : DROP_TEXT[extra as DropTextKey],
    tone: 'import'
  }
}

/**
 * 落点 → 遮罩文案（拖拽**经过**时用；那时还没有 payload 信息，也不需要）。
 *
 * 分档与 `overlayTextOf(decision)` 一致，只是信息源是 DOM 落点本身：
 * dragover 每秒会来几十次，为了它去 `getPathForFile` 遍历几百个文件不值得。
 */
export function overlayTextOfZone(zone: DropZone | null): DropOverlayText {
  if (zone === null) {
    // 没有落点声明 = R8（顶栏 / 空白 / 标题栏）：语义仍是导入，与改造前一致
    return { title: DROP_TEXT['overlay.import'], hint: null, tone: 'import' }
  }
  switch (zone.kind) {
    case 'recycle':
      // 只显示禁止光标语义：文案说"不能放在这里"但不解释，避免暗示"可以拖进来删"
      return { title: DROP_TEXT['overlay.reject'], hint: null, tone: 'reject' }
    case 'library-dir':
      // 库目录要给出可行动的解释（"素材请拖到窗口里或用导入"），否则用户不知道为什么拒
      return {
        title: DROP_TEXT['overlay.reject'],
        hint: DROP_TEXT['reject.libraryDir'],
        tone: 'reject'
      }
    case 'invalid':
      return { title: DROP_TEXT['overlay.reject'], hint: null, tone: 'reject' }
    case 'pin-card':
      return {
        title: fillDropText('overlay.pin', { dirName: zone.pinName }),
        hint: DROP_TEXT['overlay.shiftHint'],
        tone: 'pin'
      }
    case 'pin-browser':
      return {
        title: fillDropText('overlay.pin', { dirName: zone.dirName }),
        hint: DROP_TEXT['overlay.shiftHint'],
        tone: 'pin'
      }
    case 'pin-entry':
      return {
        title: fillDropText('overlay.pin', { dirName: zone.entryName }),
        hint: DROP_TEXT['overlay.shiftHint'],
        tone: 'pin'
      }
    case 'kind-card':
      return {
        title: DROP_TEXT['overlay.import'],
        hint: DROP_TEXT['explain.kindCard'].replace('{board}', String(zone.board)),
        tone: 'import'
      }
    case 'sidebar':
      return {
        title: DROP_TEXT['overlay.import'],
        hint: DROP_TEXT['explain.sidebar'],
        tone: 'import'
      }
    default:
      return { title: DROP_TEXT['overlay.import'], hint: null, tone: 'import' }
  }
}

/**
 * 落点签名（dragover 去重用）。
 *
 * 为什么需要：dragover 每秒能来几十次，每次都 `setState` 会让整个 App 重渲染；
 * 只有"落点换了"才需要更新遮罩。`null` = 没有落点（按 chrome / 导入处理）。
 */
export function zoneKeyOf(zone: DropZone | null): string {
  if (zone === null) return 'none'
  switch (zone.kind) {
    case 'pin-card':
      return `pin-card|${zone.pinId}`
    case 'pin-browser':
      return `pin-browser|${zone.pinId}|${zone.dirRel}`
    case 'pin-entry':
      return `pin-entry|${zone.pinId}|${zone.dirRel}|${zone.entryName}`
    case 'kind-card':
      return `kind-card|${String(zone.board)}`
    case 'library-grid':
      return `library-grid|${String(zone.filter)}`
    default:
      return zone.kind
  }
}
