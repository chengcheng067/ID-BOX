/**
 * V1.5 F01 ↔ F09 入口仲裁壳（`VisualDropZone.tsx`）。
 *
 * 契约源：`docs/76 §3.4:160`、`§4.4:225-235`、`docs/75 §0.4:54`、`§2 F01:100-103`。
 *
 * ## 仲裁规则（写死，不许第二套）
 *
 * - 投放区声明 `data-drop-claim="local"`（与 `data-drop-zone` 互斥），走 `dropRoute.ts`
 *   的「局部认领」层；**不新增第 11 个 DropZone**，`decideDrop` 矩阵零改动；
 * - 同一张参考图加载后，用户**显式二选一**：
 *   ① 主动作「找相似」（F01，POC 通过后 T03 接入 `visual:findSimilar`，本轮留壳禁用）；
 *   ② 次级动作「按主色筛材质」（F09，L0 无扩展包即可用，调 `color:extractFromReference`）；
 * - **绝不自动双跑**；不新增第二个以图搜图按钮；
 * - 只处理本地文件 / 剪贴板图像，绝不外发任何素材字节（唯一联网动作是 T03 的可选扩展包下载）。
 */
import { useCallback, useEffect, useRef, useState } from 'react'
import type { DragEvent as ReactDragEvent } from 'react'
import { useVault } from '../store'
import { neutralReferenceHint } from '../logic/colorFilter'
import type { ColorExtractReferenceResult } from '../../shared/ipc'

export interface VisualDropZoneProps {
  onClose?: () => void
}

export function VisualDropZone({ onClose }: VisualDropZoneProps): JSX.Element {
  const setFilter = useVault((s) => s.setFilter)
  const setNotice = useVault((s) => s.setNotice)
  const setDominantColors = useVault((s) => s.setDominantColors)
  const dominantColors = useVault((s) => s.dominantColors)
  const fileRef = useRef<HTMLInputElement | null>(null)
  const [previewUrl, setPreviewUrl] = useState<string | null>(null)
  const [fileName, setFileName] = useState('')
  const [busy, setBusy] = useState(false)

  const setImageFile = useCallback((file: File | null): void => {
    setPreviewUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev)
      return file ? URL.createObjectURL(file) : null
    })
    setFileName(file?.name ?? '')
  }, [])

  useEffect(() => () => {
    setPreviewUrl((prev) => {
      if (prev) URL.revokeObjectURL(prev)
      return null
    })
  }, [])

  useEffect(() => {
    // 主色缓存尚未加载时拉一次（L0 可用，零模型）
    if (Object.keys(dominantColors).length === 0) {
      void window.modvault.colorGetCache?.().then((r) => {
        if (r?.ok) setDominantColors(r.entries)
      }).catch(() => {})
    }
  }, [dominantColors, setDominantColors])

  const onDrop = (e: ReactDragEvent<HTMLDivElement>): void => {
    e.preventDefault()
    e.stopPropagation()
    const file = e.dataTransfer.files?.[0]
    if (file && file.type.startsWith('image/')) setImageFile(file)
    else setNotice('请拖入一张本地图片', 'error')
  }

  const extractByColor = async (): Promise<void> => {
    const input = fileRef.current?.files?.[0]
    if (!input || busy) return
    setBusy(true)
    try {
      const buf = new Uint8Array(await input.arrayBuffer())
      const r: ColorExtractReferenceResult | undefined = await window.modvault.colorExtractFromReference?.({
        source: 'buffer',
        buffer: buf
      })
      if (!r?.ok) {
        setNotice(`主色提取失败：${r?.error ?? '不支持的图片格式'}`, 'error')
        return
      }
      const family = r.families?.[0]?.family ?? null
      setFilter({ kind: 'material', dominantColorFamily: family })
      const hint = neutralReferenceHint(r.neutral)
      setNotice(hint ?? `已按主色「${r.palette?.[0] ?? ''}」筛选材质`)
    } catch (err) {
      setNotice(`主色提取失败：${err instanceof Error ? err.message : String(err)}`, 'error')
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="vdz-root" data-drop-claim="local" onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
      <div className="vdz-head">
        <span>以图找相似</span>
        {onClose && <button type="button" className="vdz-close" onClick={onClose} aria-label="关闭">✕</button>}
      </div>
      <div className="vdz-body" onClick={() => fileRef.current?.click()}>
        {previewUrl ? (
          <img className="vdz-preview" src={previewUrl} alt="参考图" />
        ) : (
          <div className="vdz-placeholder">拖入图片 / Ctrl+V 粘贴 / 点击选择本地参考图</div>
        )}
        <input
          ref={fileRef}
          type="file"
          accept="image/*"
          hidden
          onChange={(e) => setImageFile(e.target.files?.[0] ?? null)}
        />
      </div>
      {fileName && <div className="vdz-filename">{fileName}</div>}
      <div className="vdz-actions">
        <button type="button" className="btn-solid" disabled title="视觉搜图扩展 POC 通过后开放（T03）">
          找相似
        </button>
        <button type="button" className="btn-ghost" disabled={!previewUrl || busy} onClick={() => void extractByColor()}>
          按主色筛材质
        </button>
      </div>
      <div className="vdz-note">素材永不上传；「找相似」需一次下载可选视觉扩展包，装完永久离线。</div>
    </div>
  )
}
