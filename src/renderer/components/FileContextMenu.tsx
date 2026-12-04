import { useVault } from '../store'
import { fileMenuItems } from '../logic/contextMenu'
import { reclassifyBlockedReason } from '../logic/reclassify'
import { ContextMenu } from './ContextMenu'
import type { FileRow } from '../logic/fileView'

/**
 * 文件行右键菜单（中栏「软件内文件夹视图」里的一行 / 一张文件卡）。
 *
 * 用户口径（本轮）：「卡片允许右键，那每一个界面的右键菜单有哪些功能你来设置」。
 * 文件夹视图在此之前**完全没有右键**——想「用别的程序打开某个贴图」只能先双击
 * （而双击用的是系统默认程序），想复制路径得回资产卡片右键拿文件夹路径。
 *
 * 各项的分工（刻意很窄，文件不是资产，不能在这里删）：
 * - 打开 / 定位：交给系统（`openPath` / `reveal`），与双击同一条 IPC；
 * - 设为封面：把这张图升级成**该资产**的封面（`setCover`，与详情面板同一个入口）；
 * - **重新归类为…**（2026-12-03 补齐 P1）：改的是**所属资产**的大类，会跨板块搬整个目录。
 *   只调 `store.openReclassify([assetId])` —— 弹窗 / 预演 / 补偿 / 插件快照都在 store 那条链上，
 *   这里不复制任何编排。禁用原因用共用的 `reclassifyBlockedReason`（回收站 = 请先还原）；
 * - 复制：文件名 / 完整路径。
 */
export function FileContextMenu({
  x,
  y,
  assetId,
  row,
  onClose
}: {
  x: number
  y: number
  /** 该文件所属的资产（设封面要用） */
  assetId: string
  row: FileRow
  onClose: () => void
}) {
  const setCover = useVault((s) => s.setCover)
  const setNotice = useVault((s) => s.setNotice)
  const openReclassify = useVault((s) => s.openReclassify)
  /**
   * 「重新归类」作用的是**这一行所属的资产**（不是这一行文件）——文件视图里每行都挂着
   * 同一个 `assetId`，所以 ids 就是 `[assetId]`，与「指派分类」在详情面板的取法同源。
   * 判据用共用的 `reclassifyBlockedReason`：回收站里的条目在两个入口都是"请先还原"。
   */
  const asset = useVault((s) => s.assets.find((a) => a.id === assetId))
  const reclassifyBlocked = reclassifyBlockedReason(asset ? [asset] : [])

  const items = fileMenuItems(row, {
    /**
     * 与 `AssetGrid.openFileRow` 逐字同口径：main 返回错误文案（空串已归一成 null）
     * 就落一条 notice —— 否则「点了没反应」会被当成 bug。
     */
    onOpen: () => {
      window.modvault
        .openPath(row.absPath)
        .then((err) => {
          if (err) setNotice(`打开失败：${err}`, 'error')
        })
        .catch(() => setNotice('打开失败：找不到可打开该文件的程序', 'error'))
    },
    onReveal: () => {
      void window.modvault.reveal(row.absPath)
    },
    onSetCover: () => {
      void setCover(assetId, row.rel)
        .then(() => setNotice('已设为封面'))
        .catch(() => setNotice('设置封面失败：请换一张图片再试', 'error'))
    },
    // 2026-12-03 P1：文件视图也能改大类。直接复用 `openReclassify` ——
    // 弹窗、预演、补偿、插件快照全在 store 那条链上，这里**只传 ids**。
    onReclassify: () => openReclassify([assetId]),
    reclassifyBlocked,
    onCopyName: () => {
      void navigator.clipboard
        .writeText(row.name)
        .then(() => setNotice('已复制文件名'))
        .catch(() => setNotice('复制失败：系统剪贴板不可用', 'error'))
    },
    onCopyPath: () => {
      void navigator.clipboard
        .writeText(row.absPath)
        .then(() => setNotice('已复制完整路径'))
        .catch(() => setNotice('复制失败：系统剪贴板不可用', 'error'))
    }
  })

  return <ContextMenu x={x} y={y} items={items} onClose={onClose} minWidth={190} />
}
