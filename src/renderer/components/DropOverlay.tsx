/**
 * 全窗拖拽提示（2026-12-02 拖放路由 T04 改版）。
 *
 * 三档文案由落点决定（docs/64 §2.2、docs/65 §6.2）：
 * - 钉选落点 → 「松手放入「目录名」」+ **常驻第二行「按住 Shift 移动」**
 *   （Shift 是隐藏手势，只在按住时才提示等于没有这个功能）；
 * - 其余落点 → 「松手即导入素材库 · 自动归档」；
 * - 拒（库目录 / 回收站 / 声明残缺）→ 「不能放在这里」。
 *
 * ⚠️ 删掉了旧文案里的「原包进回收站」：它在**落点模式下是假的**（钉选落点绝不动源
 * 文件），而在导入模式下它也是危险动作，不该在拖拽瞬间当卖点展示（PRD §2.3 R1）。
 */
import { IconDownload } from '../icons'
import type { DropOverlayText } from '../logic/dropDispatch'

export function DropOverlay({ text }: { text: DropOverlayText | null }) {
  if (text === null) return null
  const reject = text.tone === 'reject'
  const pin = text.tone === 'pin'
  return (
    <div
      className={`pointer-events-none fixed inset-0 z-40 flex items-center justify-center ${
        reject ? 'bg-danger/10' : 'bg-accent/10'
      }`}
    >
      <div
        className={`flex max-w-[520px] flex-col items-center gap-3 rounded-modal border-2 border-dashed bg-card px-16 py-12 shadow-modal ${
          reject ? 'border-danger/60' : 'border-accent/60'
        }`}
      >
        <div className={reject ? 'text-danger' : 'text-accent'}>
          <div className="scale-[2.5]">
            <IconDownload />
          </div>
        </div>
        <div className="text-center text-base font-semibold">{text.title}</div>
        {text.hint !== null ? (
          <div className={`text-center text-xs ${pin ? 'text-accent' : 'text-muted'}`}>
            {text.hint}
          </div>
        ) : null}
        {pin ? null : reject ? null : (
          <div className="text-center text-xs text-muted">
            支持 zip / rar / 7z，也可拖入已解压的文件夹
          </div>
        )}
      </div>
    </div>
  )
}
