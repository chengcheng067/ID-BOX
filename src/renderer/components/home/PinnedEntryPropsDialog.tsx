/**
 * 钉选浏览器 · 条目「属性」弹窗（docs/69 §4.2 / §4.3，T04）。
 *
 * 用户原话：「现在看不到属性也很奇怪」。这个弹窗照 Windows 资源管理器的属性页排字段，
 * 但**砍掉了 v1.4 不做的**（U2 裁定：访问时间不做，NTFS 默认禁用访问时间更新、
 * 值不可靠；只读 / 隐藏 / 归档标记不做，需 winattr/PowerShell，收益低而风险高）。
 *
 * 数据来源两条腿（`logic/pinnedBrowser.ts#pinnedEntryPropsApi` 探针）：
 * - 通道就绪 → `window.modvault.entryProps({pinId, dirRel, name})`，拿到
 *   absPath / isDir / size / birthtimeMs / mtimeMs / 图片 w·h；
 * - 通道未就绪（主进程 T02 还没落地）**或** 调用失败 → 降级用 `FsEntry` 自带的
 *   4 个字段（name / isDir / size / mtimeMs），拿不到的行显示「—」，**不报错不弹提示**。
 *
 * ⚠️ 纪律（docs/69 §4.2 的"位置"一栏原话）：**绝对路径不进渲染层状态**。
 * `absPath` 只活在 `useEffect` 里的一次性 `useState` 里（弹窗关闭即随组件卸载销毁），
 * 绝不写进 store、绝不进标签页快照、绝不用它做后续 IPC 的入参
 * （所有写通道仍只收 `{pinId, dirRel, name}` 的 id 白名单口径）。
 *
 * 其它纪律：套既有 `<Modal>`（Esc / 层级 / 遮罩 / 焦点一律继承，不自绘遮罩）；
 * 颜色 / 圆角 / 字号全走 token（零硬编码色值、零 `dark:` 变体）；零系统默认控件。
 */
import { useEffect, useState, type ReactElement } from 'react'
import type { FsEntry } from '../../../shared/ipc'
import {
  formatSize,
  formatTime,
  isImageName,
  kindLabelOf,
  pinnedEntryPropsApi
} from '../../logic/pinnedBrowser'
import { Modal } from '../Modal'

export interface PinnedEntryPropsDialogProps {
  /** 钉选 id（决定属性查的是哪个钉选根；写通道同款 id 白名单口径） */
  pinId: string
  /** 条目所在目录，相对钉选根（根目录为空串） */
  dirRel: string
  /** 要看的那个条目（单选才有 —— 多选时菜单项已置灰） */
  entry: FsEntry
  /** 关弹窗（Esc / 点遮罩 / ✕ 统一走这里） */
  onClose: () => void
  /** 「打开文件位置」（复用浏览器既有的 `revealEntry`，不在这里重写定位逻辑） */
  onReveal: (entry: FsEntry) => void
  /** 「复制路径」（复用浏览器既有的 `copyEntryPath`） */
  onCopyPath: (entry: FsEntry) => void
}

/**
 * 弹窗里真正被渲染出来的那几行。
 *
 * ⚠️ 这个对象**只在组件内部存在**：`absPath` 来自通道返回值，弹窗卸载即消失。
 * 之所以不用 ref 存，是因为"复制路径"按钮走的是父级 `onCopyPath(entry)`
 * （它按 `segments + name` 拼相对路径，与菜单里那一项逐字同源），
 * 根本不需要把绝对路径留在任何状态里。
 */
interface PropsView {
  /** 绝对路径（仅用于「位置」这一行的展示） */
  absPath: string | null
  /** 目录大小标志（通道优先；未就绪时用 `FsEntry.isDir`） */
  isDir: boolean
  size: number | null
  birthtimeMs: number | null
  mtimeMs: number | null
  width: number | null
  height: number | null
}

/** 一行「标签：值」；值统一走等宽次要色，长值可换行不撑破弹窗 */
function PropsRow({ label, value }: { label: string; value: string }): ReactElement {
  return (
    <div className="flex items-start gap-3 border-b border-line/60 py-2 last:border-b-0">
      <div className="w-24 shrink-0 text-[12px] text-tertiary">{label}</div>
      <div className="min-w-0 flex-1 break-all text-[13px] text-secondary">{value}</div>
    </div>
  )
}

/**
 * 空值占位（docs/69 T04 验收 ①：缺失一律显示「—」）。
 *
 * 为什么不用空白：一整片空白会被读成"这一行没渲染出来"，用户会以为软件坏了；
 * 「—」明确表达"我知道有这一项，只是拿不到值"。
 */
const EM_DASH = '—'

/** 正整数且有限才算有效尺寸（0 / 负数 / NaN 一律视为未知） */
function positiveOf(v: number | undefined): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null
}

/** 时间戳有效才算有值（0 是 epoch，对用户没有意义，同样归为未知） */
function timeOf(v: number | undefined): number | null {
  return typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : null
}

/**
 * 条目属性弹窗（只读 + 两个跳转按钮）。
 *
 * 挂载即拉一次 `entryProps`；**不轮询、不重试** —— 属性是"看一眼"的功能，
 * 失败就落回降级值，不值得为它占用用户的注意力。
 */
export function PinnedEntryPropsDialog({
  pinId,
  dirRel,
  entry,
  onClose,
  onReveal,
  onCopyPath
}: PinnedEntryPropsDialogProps): ReactElement {
  /**
   * 降级视图：**先用 `FsEntry` 自带的 4 个字段渲染**，通道回来后整体替换。
   *
   * 为什么首帧就用降级值而不是先显示空白骨架：弹窗打开的下一帧就该有内容可读，
   * 空白 + 随后跳字会闪一下（statSync 是主进程同步调用，但 IPC 往返仍有一帧以上）。
   */
  const [view, setView] = useState<PropsView>({
    absPath: null,
    isDir: entry.isDir,
    size: entry.isDir ? null : positiveOf(entry.size),
    birthtimeMs: null,
    mtimeMs: timeOf(entry.mtimeMs),
    width: null,
    height: null
  })

  /**
   * 拉一次绝对属性。
   *
   * 三个失败出口全部落回降级值，**不 setNotice**：
   * ① 通道未就绪（探针返回 null）；② 返回 `{ok:false}`；③ promise reject
   * （preload 未暴露时理论上是 undefined，不该发生，但绝不让它变成 unhandled rejection）。
   */
  useEffect(() => {
    const api = pinnedEntryPropsApi()
    if (api === null) return
    let alive = true
    api
      .entryProps({ pinId, dirRel, name: entry.name })
      .then((result) => {
        // 卸载后才回来（用户已经按了 Esc / 切了目录）→ 丢掉，别 setState on unmounted
        if (!alive || !result.ok) return
        setView({
          absPath: result.absPath,
          isDir: result.isDir,
          // 目录不做递归统计（v1.4）：即使通道回了 size 也不显示大小（size 恒为 null → 「—」）
          size: result.isDir ? null : positiveOf(result.size),
          birthtimeMs: timeOf(result.birthtimeMs),
          mtimeMs: timeOf(result.mtimeMs),
          width: positiveOf(result.width),
          height: positiveOf(result.height)
        })
      })
      .catch(() => {
        // 静默降级：弹窗照常用 FsEntry 的 4 个字段渲染
      })
    return () => {
      alive = false
    }
  }, [pinId, dirRel, entry.name])

  /**
   * 「分辨率」这一行：只有**图片类条目且真读到了宽高**才出现。
   *
   * docs/69 §4.2 原话是"读不出 → 不显示该行"（不是显示「—」）——
   * 非图片文件根本不该有这一行，硬摆一个「—」只会让人以为它是图片。
   */
  const showResolution = !view.isDir && isImageName(entry) && view.width !== null && view.height !== null

  return (
    <Modal title="属性" onClose={onClose} width="max-w-md">
      <div className="flex flex-col">
        <PropsRow label="名称" value={entry.name} />
        <PropsRow label="类型" value={kindLabelOf(entry)} />
        <PropsRow label="位置" value={view.absPath ?? EM_DASH} />
        {/* 目录不做递归统计（docs/69 §4.2）：显示「—」而不是 0，0 会被读成"空文件夹"；
            文件的 stat 失败（size 未知）同样落「—」—— `formatSize(undefined)` 返回空串，
            直接用会渲染出一个空白单元格，看着像"这一行没画出来"。 */}
        <PropsRow
          label="大小"
          value={view.size === null ? EM_DASH : formatSize(view.size)}
        />
        {/* 创建时间：NTFS 才有 birthtime；缺失显示「—」（U2 裁定不做访问时间） */}
        <PropsRow
          label="创建时间"
          value={view.birthtimeMs === null ? EM_DASH : formatTime(view.birthtimeMs)}
        />
        <PropsRow
          label="修改时间"
          value={view.mtimeMs === null ? EM_DASH : formatTime(view.mtimeMs)}
        />
        {showResolution && view.width !== null && view.height !== null && (
          <PropsRow label="分辨率" value={`${view.width} × ${view.height}`} />
        )}
      </div>

      {/* 动作区：只有这两个（属性弹窗是只读的，不提供任何改磁盘的入口） */}
      <div className="mt-4 flex items-center justify-end gap-2">
        <button
          type="button"
          className="btn"
          onClick={() => onCopyPath(entry)}
          title="复制该条目的路径"
        >
          复制路径
        </button>
        <button
          type="button"
          className="btn btn-primary"
          onClick={() => onReveal(entry)}
          title="在资源管理器中显示该条目"
        >
          打开文件位置
        </button>
        <button type="button" className="btn btn-ghost" onClick={onClose}>
          关闭
        </button>
      </div>
    </Modal>
  )
}