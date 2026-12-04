/**
 * 「重新归类为…」弹窗（2026-12-02 拖放路由 T05，docs/64 §5.3.1/§5.3.5）。
 *
 * 为什么是弹窗而不是二级子菜单：`ContextMenu` 是**扁平列表**（`ContextMenuItem` 没有
 * `children`），加子菜单要动共用外壳 + 定位夹取 + 源码守卫；而「指派分类…」已经是
 * 弹窗，用户已经建立"归类 = 弹窗"的心智。两个入口同构，成本最低。
 *
 * ## 确认层四条硬要求（PRD §5.3.5，一条都不许省）
 *
 * 1. 迁移数量 N + 目标板块名；
 * 2. 会改名的数量 M；
 * 3. **分类会重置的数量 K**（唯一"有损"的部分，不说 = 用沉默承担代价）；
 * 4. **「此操作不可撤销。」** —— 与上面三项**同屏**、在按钮**上方**。
 *
 * 这四条由 `logic/reclassify.ts#confirmLinesOf` 生成（**唯一实现**）：本组件只负责
 * 排版，不拼文案 —— 换别处再拼一遍，就会出现"确认层说不可撤销、另一处忘了说"的分裂。
 */
import { useCallback, useEffect, useState, type ReactElement } from 'react'
import { Modal } from './Modal'
import { useVault } from '../store'
import {
  RECLASSIFY_CHOICES,
  confirmLinesOf,
  isCurrentChoice,
  reclassifyBlockedReason
} from '../logic/reclassify'
import { KIND_LABEL } from '../../shared/classify'
import type { ReclassifyChoice, ReclassifyPlan } from '../../shared/types'

/** 空计划（弹窗打开的那一帧还没有 IPC 结果，先渲染骨架而不是 null —— 否则会闪） */
const EMPTY_PLAN: ReclassifyPlan = {
  items: [],
  scanned: 0,
  toKind: 'texture',
  migratable: 0,
  skipped: 0,
  willRename: 0,
  categoryReset: 0
}

export function ReclassifyDialog(): ReactElement | null {
  const ids = useVault((s) => s.reclassifyIds)
  const assets = useVault((s) => s.assets)
  const close = useVault((s) => s.closeReclassify)
  const preview = useVault((s) => s.previewReclassify)
  const run = useVault((s) => s.reclassifyKind)
  const busy = useVault((s) => s.reclassifyKindBusy)

  const targets = ids === null ? [] : assets.filter((a) => ids.includes(a.id))
  const [choice, setChoice] = useState<ReclassifyChoice>('texture')
  const [plan, setPlan] = useState<ReclassifyPlan>(EMPTY_PLAN)
  const [sample, setSample] = useState<string | null>(null)
  const [loading, setLoading] = useState(false)

  /* 打开时把当前大类设为默认选项（用户多半是"这张被分错了"才来改的） */
  useEffect(() => {
    if (ids === null || targets.length === 0) return
    const kind = targets[0]!.kind
    const current =
      RECLASSIFY_CHOICES.find((c) => c.choice === kind)?.choice ??
      // texture / material 都归到「材质」这个选项
      (kind === 'material' ? 'texture' : 'model')
    setChoice(current)
    // 只在"换了目标集合"时重置：`targets` 每次 render 都是新数组，取长度与首项 id
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ids, targets.length, targets[0]?.id])

  /* 选项变了就重新预演（plan 是只读的，反复调没有副作用） */
  const refresh = useCallback(
    async (next: ReclassifyChoice) => {
      if (ids === null || ids.length === 0) return
      setLoading(true)
      try {
        const res = await preview(ids, next)
        setPlan(res.plan)
        setSample(res.sampleTarget)
      } finally {
        setLoading(false)
      }
    },
    [ids, preview]
  )

  useEffect(() => {
    if (ids === null) return
    void refresh(choice)
  }, [ids, choice, refresh])

  if (ids === null || targets.length === 0) return null

  const blocked = reclassifyBlockedReason(targets)
  const lines = confirmLinesOf(plan, choice)
  const multi = targets.length > 1
  const canRun = !busy && !loading && blocked === null && plan.migratable > 0

  return (
    <Modal
      title={multi ? `重新归类（${targets.length} 个资产）` : '重新归类'}
      onClose={close}
      width="max-w-lg"
    >
      {/* 现状：让用户确认"我要改的是哪一批" */}
      <div className="mb-3 text-[12px] text-muted">
        当前大类：
        <span className="font-medium text-primary">
          {multi
            ? [...new Set(targets.map((t) => KIND_LABEL[t.kind]))].join(' / ')
            : `${KIND_LABEL[targets[0]!.kind]}`}
        </span>
        {multi && '（跨大类的多选是允许的：不可迁移的那几条会自动跳过）'}
      </div>

      {blocked !== null ? (
        <div className="mb-3 rounded-lg border border-danger/40 bg-danger-tint px-3 py-2 text-[12px] text-danger">
          {blocked}
        </div>
      ) : null}

      {/* 4 个选项（**没有「其他」**：兜底桶不该成为主动入口） */}
      <div className="mb-1 text-[12px] font-medium">改为</div>
      <div className="mb-3 grid grid-cols-2 gap-2">
        {RECLASSIFY_CHOICES.map((opt) => {
          const current = targets.length === 1 && isCurrentChoice(targets[0]!, opt.choice)
          const active = choice === opt.choice
          return (
            <button
              key={opt.choice}
              type="button"
              disabled={current || busy}
              onClick={() => setChoice(opt.choice)}
              className={`flex items-center justify-between rounded-lg border px-3 py-2 text-[13px] transition ${
                active
                  ? 'border-accent bg-accent-tint text-accent'
                  : 'border-line bg-card text-primary hover:border-line/80 hover:bg-elevated/40'
              } ${current ? 'cursor-not-allowed opacity-40' : ''}`}
              title={current ? '已经是这个大类' : undefined}
            >
              <span>{opt.label}</span>
              {current ? <span className="text-[11px] text-tertiary">当前</span> : null}
            </button>
          )
        })}
      </div>

      {/* 目标路径预览：给一个具体印象（"将搬到 HDRI/未分类/未分类/xxx/"） */}
      <div className="mb-3 rounded-lg border border-line bg-elevated/30 px-3 py-2">
        <div className="text-[11px] text-muted">将搬到</div>
        <div className="mt-0.5 break-all text-[12px] text-primary">
          {loading ? '正在计算…' : (sample ?? '（没有可迁移的资产）')}
        </div>
      </div>

      {/* ── 确认层四要素（同屏、在按钮上方）──────────────────────────── */}
      <div className="mb-4 flex flex-col gap-1 rounded-lg border border-line px-3 py-2.5 text-[12px]">
        <span className="font-medium text-primary">{lines.moveLine}</span>
        {lines.renameLine !== null ? <span className="text-secondary">{lines.renameLine}</span> : null}
        {lines.categoryLine !== null ? (
          <span className="text-secondary">{lines.categoryLine}</span>
        ) : null}
        {lines.skipLine !== null ? (
          <span className="text-tertiary">{lines.skipLine}</span>
        ) : null}
        {/* 这一行必须显眼且**不可省略**：没有撤销条这件事要事前说（PRD §5.3.5 第 4 条） */}
        <span className="mt-0.5 font-medium text-danger">{lines.irreversibleLine}</span>
      </div>

      <div className="mb-4 text-[11px] leading-5 text-muted">
        「指派分类」改的是大类里的位置；「重新归类」改的是大类本身（文件夹会搬到另一个板块）。
      </div>

      <div className="flex items-center justify-end gap-2">
        <button type="button" className="btn" onClick={close} disabled={busy}>
          取消
        </button>
        <button
          type="button"
          className="btn btn-primary"
          disabled={!canRun}
          onClick={() => void run(ids, choice)}
        >
          {busy ? '正在搬移…' : '重新归类'}
        </button>
      </div>
    </Modal>
  )
}
