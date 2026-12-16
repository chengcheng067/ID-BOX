/**
 * 素材库 · 「属性」弹窗（docs/69 §4.4，T04）。
 *
 * 用户原话：「现在看不到属性也很奇怪」。这里显示的是**库元数据**（Dexie 里的
 * `Asset` 记录），不是文件系统属性 —— 与钉选浏览器的 `PinnedEntryPropsDialog`
 * 是**两个内容不同的弹窗**（docs/69 D9）：那边的字段来自 `statSync`，这边的来自
 * 索引库，语义完全两回事，强行套一个通用组件只会做出一个到处是「—」的界面。
 *
 * **零新 IPC**：所有字段都从已加载进 store 的 `Asset` 记录里读。
 *
 * 两种模式（同一个组件，props 切模式，不新造第二套界面）：
 * - `mode='asset'`：整条资产的元数据（大类 / 分类 / 风格 / 标签 / 备注 / 大小 /
 *   文件数 / 分辨率 / 来源 / 知末 ID / 导入时间 / 最近使用 / 收藏 / 评分 / 位置）；
 * - `mode='file'`：`AssetFile` 子集（名称 / 类型 / 大小 / 分辨率 / 所属资产名）。
 *
 * 纪律：套既有 `<Modal>`（Esc / 层级 / 遮罩一律继承）；颜色 / 圆角 / 字号全走 token
 * （零硬编码色值、零 `dark:` 变体）；零系统默认控件；缺失数据一律「—」，不报错。
 */
import { type ReactElement } from 'react'
import { KIND_LABEL } from '../../shared/classify'
import { formatBytes } from '../../shared/format'
import { formatTime } from '../logic/pinnedBrowser'
import { revealTargetFor } from '../logic/assetPath'
import type { Asset } from '../../shared/types'
import { Modal } from './Modal'

/**
 * 文件行视图的投影（`logic/fileView.ts#buildFileRows` 已经算好的一行）。
 *
 * ⚠️ 这里**故意只声明用得到的字段**而不是直接吃 `FileRow`：调用方传整个 `FileRow`
 * 也能结构化匹配，而单测 / 其它入口只要凑齐这几个字段就能开弹窗
 * （与 `logic/contextMenu.ts#fileMenuItems` 只吃 `ext` 是同一套松耦合口径）。
 */
export interface PropsFileRowLike {
  /** 文件名（含扩展名） */
  readonly name: string
  /** 小写扩展名，不含点；无扩展名时空串 */
  readonly ext: string
  /** 字节数 */
  readonly size: number
  /** 绝对路径（仅用于展示与「复制路径」） */
  readonly absPath: string
  /** 中文分类文案（`FILE_ROW_KIND_LABEL` 的结果）；缺省时按扩展名兜底 */
  readonly kindLabel?: string
  /**
   * 像素宽 / 高（来自 `AssetFile.w/h`，主进程导入时读文件头写入）。
   *
   * ⚠️ 为什么不在弹窗里自己解析：`FileRow` 是**展示投影**，压根没带 w/h；
   * 而重新解析一次既慢又会和索引里的值打架（旧记录本来就可能缺这两个字段）。
   * 调用方从 `asset.files` 里按 `rel` 找到那一条传进来即可，找不到就不传 → 显示「—」。
   */
  readonly width?: number
  readonly height?: number
}

export interface AssetPropsDialogProps {
  /**
   * 模式：`'asset'` = 整条资产（需要 `asset`）；`'file'` = 单个文件
   * （需要 `file` + `ownerName`）。两种模式**互斥**，各自只读自己那一半 props。
   */
  mode: 'asset' | 'file'
  /** 模式 `'asset'`：要看的那条资产 */
  asset?: Asset
  /** 模式 `'file'`：要看的那一行文件 */
  file?: PropsFileRowLike
  /** 模式 `'file'`：该文件所属资产的显示名（"所属资产"一行） */
  ownerName?: string
  /** 关弹窗（Esc / 点遮罩 / ✕ 统一走这里） */
  onClose: () => void
  /** 复制路径（未注入时不渲染「复制路径」按钮 —— 见下方 `canCopyPath`） */
  onCopyPath?: (text: string) => void
  /** 打开文件位置（未注入时不渲染该按钮） */
  onReveal?: (target: string) => void
}

/** 缺失值占位（docs/69 T04 验收：缺失显示「—」，不报错、不留白） */
const EM_DASH = '—'

/** 一行「标签：值」；长值（路径 / 备注）可换行不撑破弹窗 */
function PropsRow({ label, value }: { label: string; value: string }): ReactElement {
  return (
    <div className="flex items-start gap-3 border-b border-line/60 py-2 last:border-b-0">
      <div className="w-24 shrink-0 text-[12px] text-tertiary">{label}</div>
      <div className="min-w-0 flex-1 break-all text-[13px] text-secondary">{value}</div>
    </div>
  )
}

/** 空数组 / 空串 → 「—」，其余用 `、` 连接（与详情面板的标签展示同口径） */
function listOrDash(values: readonly string[] | undefined): string {
  const list = Array.isArray(values) ? values.filter((v) => typeof v === 'string' && v.trim() !== '') : []
  return list.length === 0 ? EM_DASH : list.join('、')
}

/** 有限且为正的数字才显示（0 体积 / 负数 / NaN 一律「—」） */
function positiveOf(v: number | undefined): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null
}

/** 时间戳有效才格式化（undefined / 0 归为未知 → 「—」） */
function timeText(v: number | undefined): string {
  const ms = positiveOf(v)
  return ms === null ? EM_DASH : formatTime(ms)
}

/** 评分：0 = 未评分（→「—」），否则五星里点亮前 n 颗（纯字符，不引图标依赖） */
function ratingText(rating: number | undefined): string {
  const n = typeof rating === 'number' && Number.isFinite(rating) ? Math.round(rating) : 0
  if (n <= 0) return EM_DASH
  return '★'.repeat(Math.min(5, n))
}

/**
 * 资产模式下的「分辨率」：取**主封面文件**的 `w` / `h`。
 *
 * 口径（docs/69 §4.4「分辨率 = 主封面文件的 w/h」）：
 * ① 优先 `asset.cover` 指向的那个 `AssetFile`（卡片上看到的就是它）；
 * ② 没有封面时退回 `files` 里第一个**带 w/h** 的图片文件（旧记录里 cover 可能为空）；
 * ③ 两者都没有 → 「—」。
 *
 * ⚠️ 不自己解析文件头 —— `AssetFile.w/h` 是主进程导入 / 重扫时写进索引的
 * （`shared/imageSize.ts`），弹窗再解一次既慢又会和索引值打架。
 */
function coverResolutionOf(asset: Asset): { w: number; h: number } | null {
  const files = Array.isArray(asset.files) ? asset.files : []
  const cover = typeof asset.cover === 'string' ? asset.cover : ''
  const coverFile = cover.length > 0 ? files.find((f) => f.rel === cover) : undefined
  const candidates = [coverFile, ...files.filter((f) => f !== coverFile)]
  for (const f of candidates) {
    if (f === undefined) continue
    const w = positiveOf(f.w)
    const h = positiveOf(f.h)
    // w/h 必须**同时**有值：只有宽没有高 = 半个尺寸，摆出来比不摆更让人困惑
    if (w !== null && h !== null) return { w, h }
  }
  return null
}

/** 文件行模式的类型文案：优先用调用方给的 `kindLabel`，否则按扩展名兜底 */
function fileKindText(row: PropsFileRowLike): string {
  const label = typeof row.kindLabel === 'string' ? row.kindLabel.trim() : ''
  if (label.length > 0) return label
  const ext = (row.ext ?? '').trim()
  return ext.length === 0 ? '文件' : ext.toUpperCase()
}

/**
 * 素材库属性弹窗（只读 + 两个跳转按钮）。
 *
 * 纯展示组件：没有任何 effect（数据全在 store 里，同步可读），因此也不会出现
 * 「卸载后 setState」这类竞态 —— 这是它与 `PinnedEntryPropsDialog` 的实现差别。
 */
export function AssetPropsDialog({
  mode,
  asset,
  file,
  ownerName,
  onClose,
  onCopyPath,
  onReveal
}: AssetPropsDialogProps): ReactElement {
  /* ── 模式判定：props 缺失时**不抛错**，渲染成空表（父级传错也不崩） ────────── */
  if (mode === 'file') {
    if (file === undefined) {
      return (
        <Modal title="属性" onClose={onClose} width="max-w-md">
          <p className="py-2 text-[13px] text-tertiary">没有可查看的文件信息</p>
        </Modal>
      )
    }
    // 文件行的分辨率：`FileRow` 只投影了展示字段（没有 w/h），所以由调用方把
    // 索引里的 `AssetFile.w/h` 直接传进来（缺省 = 未知 → 「—」，不猜、不解析文件头）
    const w = positiveOf(file.width)
    const h = positiveOf(file.height)
    const size = positiveOf(file.size)
    return (
      <Modal title="属性" onClose={onClose} width="max-w-md">
        <div className="flex flex-col">
          <PropsRow label="名称" value={file.name} />
          <PropsRow label="类型" value={fileKindText(file)} />
          <PropsRow label="大小" value={size === null ? EM_DASH : formatBytes(size)} />
          <PropsRow
            label="分辨率"
            value={w === null || h === null ? EM_DASH : `${w} × ${h}`}
          />
          <PropsRow label="所属资产" value={ownerName ?? EM_DASH} />
          <PropsRow label="位置" value={file.absPath} />
        </div>
        <DialogActions
          copyText={file.absPath}
          revealText={file.absPath}
          onCopyPath={onCopyPath}
          onReveal={onReveal}
          onClose={onClose}
        />
      </Modal>
    )
  }

  if (asset === undefined) {
    return (
      <Modal title="属性" onClose={onClose} width="max-w-md">
        <p className="py-2 text-[13px] text-tertiary">没有可查看的资产信息</p>
      </Modal>
    )
  }

  const res = coverResolutionOf(asset)
  const size = positiveOf(asset.size)
  const fileCount = Array.isArray(asset.files) ? asset.files.length : 0
  const kindText = KIND_LABEL[asset.kind] ?? EM_DASH
  // 分类：未定级时按原样显示（默认就是「未分类」，不做特殊处理 —— docs/69 §4.4）
  const category =
    asset.category1 === undefined || asset.category1.trim() === ''
      ? EM_DASH
      : asset.category2 === undefined || asset.category2.trim() === ''
        ? asset.category1
        : `${asset.category1} / ${asset.category2}`

  return (
    <Modal title="属性" onClose={onClose} width="max-w-lg">
      <div className="flex flex-col">
        <PropsRow label="名称" value={asset.name} />
        <PropsRow label="大类" value={kindText} />
        <PropsRow label="分类" value={category} />
        <PropsRow label="风格" value={listOrDash(asset.styles)} />
        <PropsRow label="标签" value={listOrDash(asset.tags)} />
        <PropsRow label="备注" value={asset.note.trim() === '' ? EM_DASH : asset.note} />
        <PropsRow label="大小" value={size === null ? EM_DASH : formatBytes(size)} />
        {/* 文件数：0 也照实显示（"这个文件夹是空的"本身就是信息，不能显示成「—」） */}
        <PropsRow label="文件数" value={String(fileCount)} />
        <PropsRow label="分辨率" value={res === null ? EM_DASH : `${res.w} × ${res.h}`} />
        <PropsRow label="来源" value={asset.source.trim() === '' ? EM_DASH : asset.source} />
        {/* 知末 ID：null / 缺省 = 未识别（老索引记录），一律「—」 */}
        <PropsRow
          label="知末 ID"
          value={asset.zhimoId === null || asset.zhimoId === undefined ? EM_DASH : asset.zhimoId}
        />
        <PropsRow label="导入时间" value={timeText(asset.importedAt)} />
        {/* 最近使用：undefined = 从未使用（不是 0，见 types.ts 的 useCount 注释） */}
        <PropsRow label="最近使用" value={timeText(asset.lastUsedAt)} />
        <PropsRow label="收藏" value={asset.favorite === true ? '已收藏' : '未收藏'} />
        <PropsRow label="评分" value={ratingText(asset.rating)} />
        <PropsRow label="位置" value={asset.folder} />
      </div>
      <DialogActions
        copyText={asset.folder}
        // 「打开文件位置」与网格右键那一项**同一个口径**（主文件优先，无主文件退文件夹）
        revealText={revealTargetFor(asset)}
        onCopyPath={onCopyPath}
        onReveal={onReveal}
        onClose={onClose}
      />
    </Modal>
  )
}

/**
 * 动作区（只读弹窗的唯一可点部分）。
 *
 * 按钮**按注入情况渲染**：没给回调就不画那个按钮 —— 画一个点了没反应的按钮
 * 比不画更糟（用户会以为软件坏了）。
 */
function DialogActions({
  copyText,
  revealText,
  onCopyPath,
  onReveal,
  onClose
}: {
  copyText: string
  revealText: string
  onCopyPath?: (text: string) => void
  onReveal?: (target: string) => void
  onClose: () => void
}): ReactElement {
  const canCopy = onCopyPath !== undefined && copyText.trim() !== ''
  const canReveal = onReveal !== undefined && revealText.trim() !== ''
  return (
    <div className="mt-4 flex items-center justify-end gap-2">
      {canCopy && (
        <button
          type="button"
          className="btn"
          onClick={() => onCopyPath?.(copyText)}
          title="复制该条目的路径"
        >
          复制路径
        </button>
      )}
      {canReveal && (
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => onReveal?.(revealText)}
          title="在资源管理器中显示该条目"
        >
          打开文件位置
        </button>
      )}
      <button type="button" className="btn btn-ghost" onClick={onClose}>
        关闭
      </button>
    </div>
  )
}