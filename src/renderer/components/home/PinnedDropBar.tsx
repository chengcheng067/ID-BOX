/**
 * 钉选落点的结果条（2026-12-02 拖放路由 T04，docs/65 §6.2）。
 *
 * 一条 5 秒自消的浮条，承担四件事：
 * ① 进行中：`N/M` 进度 + 「取消」（取消只停还没开始的条目，已放入的不回滚）；
 * ② 结果：主文案 + 附加行（移动回退 / 部分失败 / 已取消 / 在目标目录里）；
 * ③ 失败可展开（逐项中文原因）；
 * ④ 压缩包：`解压` / `不用`（解压走既有 `fs:extractArchive`，原包保留）。
 *
 * 为什么挂在 App 根部而不是钉选浏览器里：落点可能是**首页的钉选卡**（浏览器没挂载），
 * 但用户同样需要知道"放进去几项、叫什么名字"。状态在 store，组件只管摆位置。
 *
 * ⚠️ **不做模态、不阻断**（PRD §2.3 R3-R5「不弹窗、不阻断」）：这是个角落里的回执。
 */
import { useEffect, useState, type ReactElement } from 'react'
import { useVault } from '../../store'
import { BottomStackItem } from '../BottomStack'

/** 结果条停留时长（ms，PRD §3.3：5 秒自动消失） */
export const PINNED_DROP_BAR_MS = 5000

export function PinnedDropBar(): ReactElement | null {
  const drop = useVault((s) => s.pinnedDrop)
  const cancel = useVault((s) => s.cancelPinnedDrop)
  const dismiss = useVault((s) => s.dismissPinnedDrop)
  const extractOffer = useVault((s) => s.extractPinnedOffer)
  const [expanded, setExpanded] = useState(false)

  const summary = drop?.summary ?? null
  const running = drop !== null && summary === null
  const hasOffer = summary !== null && summary.extractable.length > 0

  // 自动消失：只在"已出结果 且 没有待用户确认的动作"时计时。
  // 有待解压的压缩包时**不自动消失** —— 否则用户刚看到「要解压吗」它就没了。
  useEffect(() => {
    if (summary === null || hasOffer) return
    const id = window.setTimeout(dismiss, PINNED_DROP_BAR_MS)
    return () => window.clearTimeout(id)
  }, [summary, hasOffer, dismiss])

  // 换了批次 / 关掉时收起"展开失败明细"
  useEffect(() => {
    setExpanded(false)
  }, [drop?.batchId])

  if (drop === null) return null

  const tone = summary?.blocking === true ? 'danger' : 'normal'

  return (
    // 2026-12-03：并入底部堆叠列（`order=4`，"刚放完的结果"排在提示与操作浮条之上）。
    // 原来这里是 `fixed inset-x-0 bottom-6`（通栏居中）—— 气泡抬到 48px 之后两者必然打架。
    // 通栏语义靠"容器 items-center + 卡片自带宽度上限"保留：宽度写成
    // `min(560px, 100vw-48px)`，与旧的 `inset-x-0` + `max-w-[560px]` 等价，但不会在
    // `items-center` 的列里塌成内容宽度。
    <BottomStackItem order={4}>
      <div
        className={`pointer-events-auto flex w-[min(560px,calc(100vw_-_48px))] flex-col gap-1.5 rounded-modal border bg-card px-4 py-2.5 shadow-modal ${
          tone === 'danger' ? 'border-danger/50' : 'border-line'
        }`}
        role="status"
        aria-live="polite"
      >
        <div className="flex items-center gap-3">
          <span
            className={`min-w-0 flex-1 truncate text-[13px] ${
              tone === 'danger' ? 'text-danger' : 'text-primary'
            }`}
            title={running ? `正在放入「${drop.dirName}」` : summary?.text}
          >
            {running ? `正在放入「${drop.dirName}」 ${drop.done}/${drop.total}` : summary?.text}
          </span>

          {running ? (
            <button type="button" className="btn !py-0.5 text-[12px]" onClick={cancel}>
              取消
            </button>
          ) : hasOffer ? (
            <>
              <button
                type="button"
                className="btn btn-primary !py-0.5 text-[12px]"
                onClick={() => {
                  const name = summary!.extractable[0]
                  if (name !== undefined) extractOffer(name)
                }}
              >
                解压
              </button>
              <button type="button" className="btn btn-ghost !py-0.5 text-[12px]" onClick={dismiss}>
                不用
              </button>
            </>
          ) : (
            <button
              type="button"
              className="btn btn-ghost !px-2 !py-0.5 text-[12px]"
              onClick={dismiss}
              title="关闭"
            >
              ✕
            </button>
          )}
        </div>

        {/* 进度：细条不抢视线（只在跑的时候出现） */}
        {running ? (
          <div className="h-0.5 w-full overflow-hidden rounded-full bg-line">
            <div
              className="h-full bg-accent transition-[width] duration-150"
              style={{
                width: `${drop.total === 0 ? 0 : Math.round((drop.done / drop.total) * 100)}%`
              }}
            />
          </div>
        ) : null}

        {/* 附加行（移动回退 / 部分失败 / 已取消 / 文件已在该文件夹中） */}
        {summary !== null && summary.extra.length > 0 ? (
          <div className="flex flex-col gap-0.5">
            {summary.extra.map((line) => (
              <span key={line} className="text-[11px] text-muted">
                {line}
              </span>
            ))}
          </div>
        ) : null}

        {/* 逐项失败原因（可展开） */}
        {summary !== null && summary.failedMessages.length > 0 ? (
          <div className="flex flex-col gap-0.5">
            <button
              type="button"
              className="self-start text-[11px] text-accent transition-colors hover:underline"
              onClick={() => setExpanded((v) => !v)}
            >
              {expanded ? '收起失败明细' : `查看 ${summary.failedMessages.length} 项失败原因`}
            </button>
            {expanded ? (
              <div className="max-h-32 overflow-auto rounded-btn bg-elevated/40 px-2 py-1">
                {summary.failedMessages.map((line) => (
                  <div key={line} className="text-[11px] leading-5 text-secondary">
                    {line}
                  </div>
                ))}
              </div>
            ) : null}
          </div>
        ) : null}
      </div>
    </BottomStackItem>
  )
}
