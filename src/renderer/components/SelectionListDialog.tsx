/**
 * V1.5 F03 选款清单导出弹窗 + F04「本项目已用素材」预览/打包弹窗。
 *
 * 契约源：`docs/76 §3.4:162`、`§4.1:204`、`§4.2:210-214`、`§7 T02:564,566`。
 *
 * - F03：格式三选一（HTML / CSV / PDF）+ 字段勾选（默认全选）+ 标题 + 首 3 行预览；
 *   0 条禁用入口；取消不留临时文件；失败真实 reason 直传 notice。
 * - F04：首页钉选卡右键「查看本项目已用素材」打开，预览表 = 实际落盘集合，
 *   勾选「附带选款清单」直接复用 F03 渲染器（主进程侧），不新增侧栏导航节点。
 * - 两弹窗均由 `Modal` 承载，自动接入 Esc 层栈与 z-index 栈。
 */
import { useEffect, useMemo, useState } from 'react'
import { Modal } from './Modal'
import { useVault } from '../store'
import {
  DEFAULT_SELECTION_LIST_FIELDS,
  SELECTION_LIST_FIELDS,
  selectionListFileName,
  type SelectionListFieldKey,
  type SelectionListFormat,
  type SelectionListItem
} from '../../shared/selectionList'
import type {
  PackageExportProgressEvent,
  ProjectUsedCollectResult,
  ProjectUsedExportResult
} from '../../shared/ipc'

/** 自绘复选框（禁系统默认控件，与 CloseAskDialog 同款；role=checkbox 保留读屏语义） */
function CustomCheck({
  checked,
  disabled,
  label,
  onChange
}: {
  checked: boolean
  disabled?: boolean
  label: string
  onChange: () => void
}): JSX.Element {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      disabled={disabled}
      className="sl-check"
      onClick={onChange}
    >
      <span
        aria-hidden="true"
        className={`sl-check-box ${checked ? 'is-checked' : ''}`}
      >
        {checked ? '✓' : ''}
      </span>
      {label}
    </button>
  )
}

function todayTitle(): string {
  const d = new Date()
  const p = (n: number): string => String(n).padStart(2, '0')
  return `IDBOX-选款清单-${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}`
}

function dimensionOf(asset: { files?: Array<{ w?: number; h?: number }> }): string {
  const img = (asset.files ?? []).find((f) => f.w && f.h)
  return img?.w && img?.h ? `${img.w}×${img.h}` : ''
}

/** F03：多选资产 → 选款清单（HTML / CSV / PDF） */
export function SelectionListDialog({ ids, onClose }: { ids: string[]; onClose: () => void }): JSX.Element | null {
  const assets = useVault((s) => s.assets)
  const setNotice = useVault((s) => s.setNotice)
  const [format, setFormat] = useState<SelectionListFormat>('html')
  const [title, setTitle] = useState(todayTitle)
  const [fields, setFields] = useState<SelectionListFieldKey[]>([...DEFAULT_SELECTION_LIST_FIELDS])
  const [busy, setBusy] = useState(false)

  const items: SelectionListItem[] = useMemo(() => {
    const idSet = new Set(ids)
    return assets
      .filter((a) => idSet.has(a.id))
      .map((a) => ({
        assetId: a.id,
        name: a.name,
        category1: a.category1 ?? '',
        category2: a.category2 ?? '',
        format: a.files?.[0]?.ext ?? '',
        dimensions: dimensionOf(a),
        relFolder: a.relFolder,
        note: a.note ?? '',
        coverThumb: a.thumbPath ?? undefined
      }))
  }, [assets, ids])

  if (ids.length === 0) return null

  const toggleField = (key: SelectionListFieldKey): void => {
    setFields((prev) => (prev.includes(key) ? prev.filter((k) => k !== key) : [...prev, key]))
  }

  const submit = async (): Promise<void> => {
    if (busy || items.length === 0) return
    setBusy(true)
    try {
      const api = window.modvault
      const r = await api.selectionExportList?.({ format, title, fields, items })
      if (!r) return
      if ('canceled' in r) {
        setNotice('已取消导出，未留下临时文件')
      } else if (!r.ok) {
        setNotice(`导出失败：${r.error}`, 'error')
      } else {
        setNotice(`选款清单已导出：${r.destPath}`)
        onClose()
      }
    } catch (err) {
      setNotice(`导出失败：${err instanceof Error ? err.message : String(err)}`, 'error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <Modal title="导出选款清单" onClose={onClose} width="640px">
      <div className="sl-dialog">
        <div className="sl-row">
          <label className="sl-label">清单标题</label>
          <input className="sl-input" value={title} onChange={(e) => setTitle(e.target.value)} maxLength={80} />
        </div>
        <div className="sl-row">
          <span className="sl-label">格式</span>
          <div className="sl-chips">
            {(['html', 'csv', 'pdf', 'xlsx'] as const).map((f) => (
              <button
                key={f}
                type="button"
                className={`sl-chip ${format === f ? 'is-active' : ''}`}
                onClick={() => setFormat(f)}
              >
                {f === 'html'
                  ? 'HTML 单文件（断网可看）'
                  : f === 'csv'
                    ? 'CSV 表格（UTF-8 BOM）'
                    : f === 'pdf'
                      ? 'PDF（打印同一模板）'
                      : 'Excel 工作簿（.xlsx，内嵌封面图）'}
              </button>
            ))}
          </div>
        </div>
        <div className="sl-row">
          <span className="sl-label">字段</span>
          <div className="sl-chips">
            {SELECTION_LIST_FIELDS.map((f) => (
              <CustomCheck
                key={f.key}
                checked={fields.includes(f.key)}
                label={f.label}
                onChange={() => toggleField(f.key)}
              />
            ))}
          </div>
        </div>
        <div className="sl-preview">
          <div className="sl-preview-head">预览（前 3 行，共 {items.length} 条）</div>
          <table className="sl-table">
            <thead>
              <tr><th>名称</th><th>一级分类</th><th>二级分类</th><th>格式</th><th>相对路径</th></tr>
            </thead>
            <tbody>
              {items.slice(0, 3).map((it) => (
                <tr key={it.assetId}>
                  <td>{it.name}</td><td>{it.category1}</td><td>{it.category2}</td>
                  <td>{it.format}</td><td>{it.relFolder}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="sl-actions">
          <button type="button" className="btn-ghost" onClick={onClose} disabled={busy}>取消</button>
          <button type="button" className="btn-solid" onClick={() => void submit()} disabled={busy || items.length === 0 || fields.length === 0}>
            {busy ? '导出中…' : `导出 ${selectionListFileName(title, format === 'pdf' ? 'pdf' : format)}`}
          </button>
        </div>
      </div>
    </Modal>
  )
}

/** F04：首页钉选卡右键「查看本项目已用素材」+ 打包本项目 */
export function ProjectUsedDialog({ pinId, onClose }: { pinId: string; onClose: () => void }): JSX.Element {
  const setNotice = useVault((s) => s.setNotice)
  const [data, setData] = useState<ProjectUsedCollectResult | null>(null)
  const [loading, setLoading] = useState(true)
  const [includeList, setIncludeList] = useState(false)
  const [listFormat, setListFormat] = useState<'html' | 'csv'>('html')
  const [busy, setBusy] = useState(false)
  const [progress, setProgress] = useState<PackageExportProgressEvent | null>(null)

  useEffect(() => {
    let alive = true
    setLoading(true)
    void window.modvault.projectUsedCollect?.({ pinId })
      .then((r) => {
        if (alive) setData(r ?? null)
      })
      .catch((err) => {
        if (alive) setNotice(`汇总失败：${err instanceof Error ? err.message : String(err)}`, 'error')
      })
      .finally(() => {
        if (alive) setLoading(false)
      })
    return () => { alive = false }
  }, [pinId, setNotice])

  const assets = data?.assets ?? []
  const empty = !loading && assets.length === 0

  const submit = async (): Promise<void> => {
    if (busy || empty) return
    setBusy(true)
    const off = window.modvault.onProjectUsedExportProgress?.((ev) => setProgress(ev))
    try {
      const defaultName = `IDBOX-本项目已用-${data?.projectFolder?.split(/[\\/]/).pop() ?? '素材'}.zip`
      const destPath = await window.modvault.projectUsedExportPick?.({ defaultName })
      if (!destPath) {
        setNotice('已取消打包，未留下临时文件')
        return
      }
      const r: ProjectUsedExportResult | undefined = await window.modvault.projectUsedExport?.({
        pinId,
        destPath,
        includeList,
        listFormat
      })
      if (!r) return
      if (r.canceled) {
        setNotice('已取消打包，临时文件已清理')
      } else if (!r.ok) {
        setNotice(`打包失败：${r.error}`, 'error')
      } else {
        setNotice(`本项目已用素材已打包：${destPath}（${r.writtenFiles ?? 0} 个文件）`)
        onClose()
      }
    } catch (err) {
      setNotice(`打包失败：${err instanceof Error ? err.message : String(err)}`, 'error')
    } finally {
      off?.()
      setProgress(null)
      setBusy(false)
    }
  }

  return (
    <Modal title="本项目已用素材" onClose={onClose} width="720px">
      <div className="sl-dialog">
        <div className="sl-preview-head">
          {loading ? '正在汇总词表…' : `项目：${data?.projectFolder ?? ''} · 素材 ${assets.length} 项 · 建模文件 ${data?.skpCount ?? 0} 个 · 跳过坏词表 ${data?.ignored.length ?? 0} 份`}
        </div>
        {empty && <div className="sl-empty">该项目还没有已用素材（插件在已登记项目文件夹内插入模型后自动记录）。</div>}
        <div className="sl-preview sl-preview-scroll">
          <table className="sl-table">
            <thead>
              <tr><th>素材名</th><th>相对路径</th><th>格式</th><th>建模文件数</th><th>首次使用</th></tr>
            </thead>
            <tbody>
              {assets.map((a) => (
                <tr key={a.assetId}>
                  <td>{a.name}</td><td>{a.relFolder}</td><td>{a.format}</td>
                  <td>{a.skpCount}</td><td>{a.usedAt}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="sl-row">
          <CustomCheck
            checked={includeList}
            disabled={empty}
            label="附带选款清单（复用 F03 渲染器）"
            onChange={() => setIncludeList((v) => !v)}
          />
          {includeList && (
            <div className="sl-chips">
              {(['html', 'csv'] as const).map((f) => (
                <button key={f} type="button" className={`sl-chip ${listFormat === f ? 'is-active' : ''}`} onClick={() => setListFormat(f)}>
                  {f.toUpperCase()}
                </button>
              ))}
            </div>
          )}
        </div>
        {progress && <div className="sl-preview-head">打包进度：{progress.done} / {progress.total}</div>}
        <div className="sl-actions">
          <button type="button" className="btn-ghost" onClick={onClose} disabled={busy}>关闭</button>
          <button
            type="button"
            className="btn-solid"
            onClick={() => void submit()}
            disabled={busy || empty}
            title={empty ? '空已用集合，入口禁用' : '流式 ZIP64 打包本项目已用素材'}
          >
            {busy ? '打包中…' : '打包本项目已用素材'}
          </button>
          {busy && (
            <button type="button" className="btn-ghost" onClick={() => window.modvault.projectUsedExportCancel?.()}>
              取消
            </button>
          )}
        </div>
      </div>
    </Modal>
  )
}
