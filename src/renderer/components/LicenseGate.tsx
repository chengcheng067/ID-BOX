/**
 * 授权门禁（v1.4）：启动时查授权状态，未激活/锁定/离线超期时显示激活界面。
 *
 * 2026-12-16 重设计（用户："这个激活界面我希望你重新设计一下，需要有合理的动效以及位置"）：
 *
 * **改了什么**（原版三个问题）：
 * 1. 位置错了 —— 原版 `h-screen items-center justify-center` 渲染出来卡片在右下角，
 *    因为 `#root` 没撑满视口、`h-screen` 在 flex 父级里被压。改成 `fixed inset-0`：
 *    无视祖先布局，永远铺满视口、永远居中。
 * 2. 没有品牌、没有层次 —— 原版是一坨白底灰框。改成品牌区 + 表单区两段式：
 *    品牌（logo + 标题 + 副标题）先入场，表单晚 80ms 错峰入场。
 * 3. 失败没有反馈 —— 改成错误时整卡 shake + 错误条同步出现。
 *
 * **设计纪律**（沿用项目铁律）：
 * - 颜色只走 token（`--accent` 系统蓝 / `--surface-card` / `--text-*`），零硬编码色值；
 * - 深色主题自动适配（token 两套档），不写 `dark:` 变体；
 * - 动效 240–420ms，`prefers-reduced-motion` 下降级为瞬时（见 styles.css）。
 *
 * 其余原则不变：已激活直接放行（渲染层零开销）；所有失败原因都是中文一句话。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { LicenseStateResult } from '../../shared/ipc'
import { onLicenseChanged } from '../logic/licenseEvents'
import { Modal } from './Modal'
import brandMark from '../assets/brand/mark.png'
import contactQr from '../assets/brand/contact-qr.png'

/** 获取激活码的联系微信（与设置页「关于」的 contact-qr 是同一个微信） */
const WECHAT_ID = 'Grinch0607'

type GateState = 'loading' | 'activated' | 'need_activate' | 'locked' | 'offline_expired'

/** 激活成功后卡片淡出多久再放行 children（与 styles.css 的 license-card-out 对齐） */
const EXIT_ANIM_MS = 240

export function LicenseGate({ children }: { children: React.ReactNode }) {
  const [gate, setGate] = useState<GateState>('loading')
  const [licenseInfo, setLicenseInfo] = useState<LicenseStateResult | null>(null)
  const [codeInput, setCodeInput] = useState('')
  const [submitting, setSubmitting] = useState(false)
  const [error, setError] = useState('')
  /** 激活成功 → 先播淡出，播完再真正放行（避免硬切） */
  const [leaving, setLeaving] = useState(false)
  /** 错误计数：每次失败 +1，用作整卡 key（否则连续同样错误不重播 shake） */
  const [errorTick, setErrorTick] = useState(0)
  /** 「微信获取」弹窗（未激活用户点这里看激活码怎么拿） */
  const [contactOpen, setContactOpen] = useState(false)
  const [copied, setCopied] = useState(false)
  const leavingTimer = useRef<ReturnType<typeof setTimeout> | null>(null)

  /** 复制微信号（不依赖 store notice —— 门禁态下 App 还没挂载） */
  const handleCopyWechat = useCallback(async () => {
    try {
      await navigator.clipboard.writeText(WECHAT_ID)
      setCopied(true)
      window.setTimeout(() => setCopied(false), 1800)
    } catch {
      // 剪贴板被拒时不报错，用户可以照着弹窗里的号手敲
    }
  }, [])

  useEffect(
    () => () => {
      if (leavingTimer.current) clearTimeout(leavingTimer.current)
    },
    []
  )

  /** 把后端状态映射到门禁档位（启动 / 激活 / 重试 / 解绑通知 共用，避免重复三元） */
  const applyState = useCallback((state: LicenseStateResult) => {
    setLicenseInfo(state)
    if (state.state === 'activated') {
      // 先播淡出动画，再切到 activated（让 children 挂载时界面已经稳定）
      setLeaving(true)
      leavingTimer.current = setTimeout(() => setGate('activated'), EXIT_ANIM_MS)
      return
    }
    // 非激活态：可能从「已放行」退回门禁（解绑本机）。必须摘掉 leaving ——
    // leaving=true 时卡片带 license-card-leaving（淡出动画 both 保持 opacity:0），
    // 不重置的话退回后的激活卡片永远看不见。
    setLeaving(false)
    setCodeInput('')
    setError('')
    if (state.state === 'offline_expired') setGate('offline_expired')
    else if (state.state === 'locked') setGate('locked')
    else setGate('need_activate')
  }, [])

  // 启动时查一次状态
  useEffect(() => {
    let cancelled = false
    void (async () => {
      try {
        const state = await window.modvault.licenseState()
        if (cancelled) return
        applyState(state)
      } catch {
        // preload 缺失 / IPC 失败：当作未激活（安全默认）
        if (!cancelled) setGate('need_activate')
      }
    })()
    return () => {
      cancelled = true
    }
  }, [applyState])

  // 授权变化（如设置页「解绑本机」成功）→ 重新评估，退回激活界面。
  // 用 licenseState 读运行时快照即可：main 的 licenseUnbind handler 已把快照同步为 not_activated。
  useEffect(() => {
    return onLicenseChanged(() => {
      void (async () => {
        try {
          const state = await window.modvault.licenseState()
          applyState(state)
        } catch {
          // 通信失败保持现状，下次启动校验兜底
        }
      })()
    })
  }, [applyState])

  const handleActivate = useCallback(async () => {
    const trimmed = codeInput.trim()
    if (!trimmed || submitting) return
    setSubmitting(true)
    setError('')
    try {
      const result = await window.modvault.licenseActivate(trimmed)
      if (result.state === 'activated') {
        applyState(result)
      } else {
        setError(result.message)
        setErrorTick((t) => t + 1)
      }
    } catch {
      setError('网络异常，请检查网络连接后重试')
      setErrorTick((t) => t + 1)
    } finally {
      setSubmitting(false)
    }
  }, [codeInput, submitting, applyState])

  const handleRetry = useCallback(async () => {
    setSubmitting(true)
    setError('')
    try {
      // ⚠️ 必须走 licenseRetry（重跑启动校验 + 心跳），不能用 licenseState：
      // licenseState 只读运行时快照（离线超期时它就是 offline_expired），
      // 拿它重试等于原地打转 —— 永远出不来（2026-12-23 演示时发现）。
      const state = await window.modvault.licenseRetry()
      applyState(state)
    } catch {
      setError('无法连接验证服务器，请检查网络')
      setErrorTick((t) => t + 1)
    } finally {
      setSubmitting(false)
    }
  }, [applyState])

  // 已激活：直接放行（leaving 阶段动画已播完）
  if (gate === 'activated') return <>{children}</>

  // ── 加载态：同样的品牌骨架 + 一行提示（避免白屏闪烁 + 避免布局跳动） ──
  if (gate === 'loading') {
    return (
      <div className="fixed inset-0 z-50 flex items-center justify-center bg-canvas">
        <div className="flex flex-col items-center gap-3">
          <img
            src={brandMark}
            alt=""
            aria-hidden="true"
            draggable={false}
            className="h-14 w-14 animate-pulse rounded-[14px] object-contain"
          />
          <div className="text-[13px] text-tertiary">正在验证授权…</div>
        </div>
      </div>
    )
  }

  // ── 未激活 / 锁定 / 离线超期：激活界面 ──
  const isOffline = gate === 'offline_expired'
  const isLocked = gate === 'locked'
  const title = isOffline ? '需要联网验证' : isLocked ? '授权异常' : '激活 ID BOX'
  const desc = isOffline
    ? '离线已超过 7 天，需要联网验证后才能继续使用。'
    : isLocked
      ? licenseInfo?.message ?? '授权验证失败，请重新输入激活码。'
      : '输入激活码即可继续使用。激活码通过购买获得。'

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-canvas px-6">
      <div
        key={errorTick}
        className={`license-card w-full max-w-[380px] rounded-2xl border border-panel-line bg-card ${
          error ? 'license-card-error' : ''
        } ${leaving ? 'license-card-leaving' : ''}`}
        style={{ boxShadow: 'var(--shadow-modal)' }}
      >
        {/* 品牌区（先入场） */}
        <div className="license-card-brand flex flex-col items-center px-8 pt-8 text-center">
          <img
            src={brandMark}
            alt=""
            aria-hidden="true"
            draggable={false}
            className="h-14 w-14 rounded-[14px] object-contain"
            style={{ boxShadow: 'var(--shadow-card)' }}
          />
          <h1 className="mt-4 text-[17px] font-semibold tracking-tight text-primary">{title}</h1>
          <p className="mt-[6px] text-[12.5px] leading-[1.7] text-tertiary">{desc}</p>
        </div>

        {/* 表单区（比品牌区晚 80ms 入场） */}
        <div className="license-card-form px-8 pb-7 pt-6">
          <input
            type="text"
            value={codeInput}
            onChange={(e) => setCodeInput(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter') void handleActivate()
            }}
            placeholder="IDB-XXXX-XXXX-XXXX"
            autoComplete="off"
            spellCheck={false}
            disabled={submitting || leaving}
            autoFocus
            className="license-input mb-3 w-full rounded-[10px] border border-panel bg-sidebar px-3.5 py-2.5 text-center font-mono text-[14px] tracking-[0.12em] text-primary placeholder:tracking-[0.08em] placeholder:text-muted disabled:opacity-60"
          />

          {/* 错误提示（shake 由整卡承担，这里只是内容） */}
          {error && (
            <div
              className="mb-3 rounded-[10px] px-3 py-2 text-center text-[12px] leading-[1.6]"
              style={{ background: 'var(--danger-tint)', color: 'var(--danger)' }}
              role="alert"
            >
              {error}
            </div>
          )}

          {isOffline ? (
            <button
              onClick={() => void handleRetry()}
              disabled={submitting || leaving}
              className="btn btn-primary w-full justify-center !py-2.5 text-[13.5px] font-medium disabled:opacity-50"
            >
              {submitting ? '验证中…' : '联网重试'}
            </button>
          ) : (
            <button
              onClick={() => void handleActivate()}
              disabled={submitting || leaving || !codeInput.trim()}
              className="btn btn-primary w-full justify-center !py-2.5 text-[13.5px] font-medium disabled:opacity-50"
            >
              {submitting ? '激活中…' : '激活'}
            </button>
          )}

          {/* 脱敏激活码：锁定/离线态显示，让用户知道是哪一码出的问题 */}
          {licenseInfo?.maskedCode && (isLocked || isOffline) && (
            <div className="mt-3.5 text-center text-[11.5px] text-muted">
              当前激活码 {licenseInfo.maskedCode}
            </div>
          )}

          {/* 分隔 + 获取指引 */}
          <div className="mt-5 border-t border-soft-line pt-4 text-center">
            <p className="text-[11.5px] leading-[1.7] text-tertiary">
              还没有激活码？
              <button
                type="button"
                onClick={() => setContactOpen(true)}
                className="ml-1 cursor-pointer text-accent-text underline-offset-2 transition hover:underline"
              >
                微信获取
              </button>
            </p>
          </div>
        </div>
      </div>

      {/* 「微信获取激活码」弹窗：只放微信二维码 + 微信号复制。
          二维码展示沿用设置页 SupportCard 的三层可扫性保护（白底 / 13px 内边距 / object-contain）。 */}
      {contactOpen && (
        <Modal title="获取激活码" onClose={() => setContactOpen(false)} width="max-w-[320px]">
          <div className="flex flex-col items-center text-center">
            <div className="flex items-center justify-center rounded-xl border border-soft-line bg-white p-[13px]">
              <img
                src={contactQr}
                alt="微信加好友二维码"
                draggable={false}
                className="h-[168px] w-[168px] object-contain"
              />
            </div>
            <p className="mt-3 text-[13px] leading-[1.7] text-primary">微信扫码加我，备注「ID BOX」</p>
            <p className="mt-1 text-[11.5px] leading-[1.7] text-tertiary">
              验证通过后发你激活码，一个激活码最多可绑定 2 台电脑。
            </p>
            <button
              type="button"
              className="btn mt-4 w-full justify-center"
              onClick={() => void handleCopyWechat()}
            >
              {copied ? '已复制微信号' : `复制微信号 ${WECHAT_ID}`}
            </button>
          </div>
        </Modal>
      )}
    </div>
  )
}