/**
 * 右键菜单的**纯逻辑**（菜单项构成 / 可用性判定 / 出屏夹取）。
 *
 * 为什么抽出来：三层菜单（资产卡片 / 文件行 / 空白处）里真正需要推敲的是
 * 「某项该不该出现、该不该灰、点了做什么」，组件只该负责"画出来 + 调回调"。
 * 放到这里还有一个硬收益：**能在 node 环境单测**（`tests/contextMenu.test.ts`），
 * 组件本身测不了（vitest 跑 node，没有 DOM）。
 *
 * ⚠️ 纪律：本模块**不 import store / React / DOM / electron**。
 * 所有副作用一律以回调参数（`AssetMenuActions` 等）注入 ——
 * 这样同一份菜单逻辑可以被单测、也可以被将来的其它入口复用。
 */
import type { Asset } from '../../shared/types'
import { isModelKind } from '../../shared/modelFormat'
import { duplicatesOf } from './duplicates'
import { activeFilterDimensions, type Filters } from './filters'
import { effectiveMaterialSlots } from './materialBall'
import { isDeletedAsset } from './trashView'
// 「重新归类为…」的禁用判据（回收站条目不能改大类）与外层同一份纯逻辑
import { reclassifyBlockedReason } from './reclassify'

/* ────────────────────────────────────────────────────────────────────────────
 * 菜单项的数据结构
 * ──────────────────────────────────────────────────────────────────────────── */

/**
 * 菜单项：
 * - 对象 = 一个可点的条目；
 * - `'separator'` = 分隔线（分组用）。
 *
 * `icon` 是 **SVG path 的 d 属性**（单个或多个），不是组件：
 * 纯逻辑里不能出现 JSX。渲染时由 `ContextMenu` 统一套 14×14 / 1.8 描边那一层
 * （与侧栏、卡片星标同一套线性风格），所以这里只给几何、不给颜色。
 */
export type ContextMenuItem =
  | {
      label: string
      icon?: string | readonly string[]
      danger?: boolean
      disabled?: boolean
      /**
       * 禁用原因（渲染成 `title`）。2026-12-02 起支持：新版菜单里有几项
       * "不能用但必须说清为什么"（回收站里的资产不能改大类、请先还原），
       * 只置灰不给原因 = 用户以为软件坏了。
       */
      title?: string
      onClick: () => void
    }
  | 'separator'

/** 语义别名：菜单就是一组 item（含分隔线） */
export type ContextMenuEntry = ContextMenuItem

/** 判定"是不是条目"（不是分隔线） */
export function isMenuItem(entry: ContextMenuItem): entry is Exclude<ContextMenuItem, 'separator'> {
  return entry !== 'separator'
}

/* ────────────────────────────────────────────────────────────────────────────
 * 图标几何（24×24 网格；MenuIcon 负责 14px / 1.8 描边 / text-tertiary）
 * ──────────────────────────────────────────────────────────────────────────── */

export const MENU_ICON = {
  folder:
    'M3 7.5A1.5 1.5 0 0 1 4.5 6h4l2 2.5h7A1.5 1.5 0 0 1 19 10v7.5A1.5 1.5 0 0 1 17.5 19h-13A1.5 1.5 0 0 1 3 17.5z',
  eye: [
    'M2.6 12S6 5.8 12 5.8 21.4 12 21.4 12 18 18.2 12 18.2 2.6 12 2.6 12z',
    'M12 9.4a2.6 2.6 0 100 5.2 2.6 2.6 0 000-5.2z'
  ],
  image: [
    'M4.5 5.2h15a1.3 1.3 0 011.3 1.3v11a1.3 1.3 0 01-1.3 1.3h-15a1.3 1.3 0 01-1.3-1.3v-11A1.3 1.3 0 014.5 5.2z',
    'M8.4 10.2h.01',
    'M20.4 16.2l-4.4-4.4-7.4 7.4'
  ],
  sliders: ['M3.6 8h9.2M17.4 8h3M3.6 16h3.4M11.6 16h8.8', 'M15.6 5.6v4.8M9.8 13.6v4.8'],
  tag: 'M20.6 13.4 12.4 5.2a1.6 1.6 0 0 0-1.1-.5H5.8A1.6 1.6 0 0 0 4.2 6.3v5.5c0 .4.2.8.5 1.1l8.2 8.2a1.6 1.6 0 0 0 2.3 0l5.4-5.4a1.6 1.6 0 0 0 0-2.3zM7.6 8.6h.01',
  star: 'M12 3.4l2.7 5.5 6 .88-4.35 4.24 1.03 5.98L12 17.2l-5.38 2.82 1.03-5.98L3.3 9.78l6-.88z',
  copy: 'M9 9h9.5v9.5a1.5 1.5 0 0 1-1.5 1.5H9a1.5 1.5 0 0 1-1.5-1.5V10.5A1.5 1.5 0 0 1 9 9zM6.5 15H5a1.5 1.5 0 0 1-1.5-1.5V4.5A1.5 1.5 0 0 1 5 3h9a1.5 1.5 0 0 1 1.5 1.5V6',
  /**
   * 铅笔（「重命名…」，2026-11-09 用户：「本体目前是没有右键重命名的选择的」）。
   * 与 `MENU_ICON.copy` / `MENU_ICON.file` 同一套 24×24 网格 + 线性描边：
   * 笔身一个闭合路径（笔尖到笔尾），再加一笔笔尖折线，14px 下也认得出来。
   */
  pencil: [
    'M4.2 19.8h3.5l10-10a2.5 2.5 0 0 0-3.5-3.5l-10 10z',
    'M14.2 7.6l2.4 2.4'
  ],
  file: [
    'M14 3.5H7A1.5 1.5 0 005.5 5v14A1.5 1.5 0 007 20.5h10a1.5 1.5 0 001.5-1.5V8z',
    'M13.8 3.5V8h4.5'
  ],
  /** 「重新归类为…」：两个互相调换的箭头 = "换到另一个大类" */
  swap: [
    'M4.5 8.5h11.5M12.5 5l3.5 3.5-3.5 3.5',
    'M19.5 15.5H8M11.5 12L8 15.5l3.5 3.5'
  ],
  stack: ['M12 3.6l8 4.2-8 4.2-8-4.2z', 'M4 12.4l8 4.2 8-4.2', 'M4 16.6l8 4.2 8-4.2'],
  trash:
    'M4 7h16M9.5 7V5.5A1.5 1.5 0 0 1 11 4h2a1.5 1.5 0 0 1 1.5 1.5V7M6.5 7l.8 12.1A1.6 1.6 0 0 0 8.9 20.6h6.2a1.6 1.6 0 0 0 1.6-1.5L17.5 7',
  refresh: [
    'M20.6 4.6v5h-5',
    'M3.4 19.4v-5h5',
    'M4.2 9.6a8 8 0 0 1 13.2-3l3.2 3M19.8 14.4a8 8 0 0 1-13.2 3l-3.2-3'
  ],
  filterOff: ['M4 5.5h16l-6.4 7.6v5.4l-3.2 2v-7.4z', 'M3.4 3.4l17.2 17.2'],
  external: ['M14 4.5h5.5V10', 'M19.5 4.5L11 13', 'M18 14v4.5a1.5 1.5 0 01-1.5 1.5h-11A1.5 1.5 0 014 18.5v-11A1.5 1.5 0 015.5 6H10'],
  /** 左移 / 右移（钉选排序，docs/60 §6.1）：14px 下认得出的细 chevron，与整体同风格 */
  chevronLeft: 'M14.5 5.5L8 12l6.5 6.5',
  chevronRight: 'M9.5 5.5L16 12l-6.5 6.5',
  /** 加号（「新建项目…」，docs/60 §4.3 W0）：24×24 网格细十字，与整体同风格 */
  plus: ['M12 5.5v13', 'M5.5 12h13'],
  /**
   * 圆圈 + 「i」（「属性」，2026-12-03 docs/69 §4.5）。
   *
   * 与 `pinnedBrowser.ts` 的 `MENU_ICON_INFO` 是**同一份几何**（两个模块的图标表
   * 各自独立，改动必须同步）：外圈闭合圆 + 一点一竖，资源管理器同款 info 字形。
   */
  info: ['M12 3.6a8.4 8.4 0 1 0 0 16.8 8.4 8.4 0 0 0 0-16.8z', 'M12 7.4h.01', 'M12 11v5.6']
} as const

/* ────────────────────────────────────────────────────────────────────────────
 * 通用工具
 * ──────────────────────────────────────────────────────────────────────────── */

/**
 * 去掉**首 / 尾 / 连续**的分隔线。
 *
 * 为什么必须有：菜单是"按条件往数组里 push"拼出来的（比如「自定义渲染…」只在
 * 材质族出现、「保留这份…」只在真有副本时出现），条件不成立时很容易留下
 * 连续两条或挂在末尾的分隔线 —— 视觉上就是一条莫名其妙的空行。
 * 所有三个 `*MenuItems` 的返回值都过一遍这里，调用方不必自己防。
 */
export function normalizeMenuItems(items: readonly ContextMenuItem[]): ContextMenuItem[] {
  const out: ContextMenuItem[] = []
  for (const entry of items) {
    if (entry === 'separator') {
      if (out.length === 0) continue // 开头不画
      if (out[out.length - 1] === 'separator') continue // 连续只留一条
      out.push(entry)
      continue
    }
    out.push(entry)
  }
  while (out.length > 0 && out[out.length - 1] === 'separator') out.pop()
  return out
}

/**
 * 菜单在视口内的落点（**按真实宽高夹取**）。
 *
 * 之前的实现把高度写死成 224（"5 项 + 分隔线约 210px"），菜单项变多之后
 * 底部几项会被窗口下沿切掉 —— 用户点不到「删除」。现在由调用方传入**量到的**
 * 实际高度，这里只做夹取，且四周留 `margin`（默认 8），保证贴边时也有呼吸。
 */
export function menuPlacement(
  x: number,
  y: number,
  width: number,
  height: number,
  viewportW: number,
  viewportH: number,
  margin = 8
): { left: number; top: number } {
  const maxLeft = Math.max(margin, viewportW - width - margin)
  const maxTop = Math.max(margin, viewportH - height - margin)
  return {
    left: Math.max(margin, Math.min(x, maxLeft)),
    top: Math.max(margin, Math.min(y, maxTop))
  }
}

/**
 * 空白处右键的**命中豁免**选择器：落在卡片 / 文件行内 → 不算空白。
 *
 * 放在这里而不是组件里：属性名（`data-asset-card` / `data-file-row`）与选择器
 * 是同一条约定的两半，分散到两个文件必然漂移（改了一边另一边静默失效）。
 */
export const ASSET_CARD_SELECTOR = '[data-asset-card="1"]'
export const FILE_ROW_SELECTOR = '[data-file-row="1"]'
export const MENU_TARGET_SELECTOR = `${ASSET_CARD_SELECTOR},${FILE_ROW_SELECTOR}`

/* ────────────────────────────────────────────────────────────────────────────
 * 1. 资产卡片右键
 * ──────────────────────────────────────────────────────────────────────────── */

export interface AssetMenuActions {
  /** 「进入文件夹」：model / texture / material（应绑 openFolderView） */
  onEnterFolder: () => void
  /** 「预览 HDR」：hdri（应绑 openHdrPreview） */
  onPreviewHdr: () => void
  /**
   * 「重命名…」：复用**既有**批量重命名链路（`store.openRenameDialog(ids)` →
   * `RenameDialog` → `store.applyRenames` → `main/rename.ts`），不在这里另写一套。
   * 单选 / 多选都交给那个弹窗（它本来就支持 N 条 + 预览表 + 冲突禁用）。
   */
  onRename: () => void
  /** F03「导出选款清单…」：复用多选浮动条同款弹窗（可选，旧测试构造 actions 时不强制） */
  onExportList?: () => void
  /** 「打开文件位置」：other 的第一项 **与**「复制 / 定位」簇里那一项共用（应绑 reveal） */
  onReveal: () => void
  /** 「更换封面…」（应打开既有 CoverPicker） */
  onChangeCover: () => void
  /** 「自定义渲染…」（应打开既有 CustomRenderDialog） */
  onCustomRender: () => void
  onAssignCategory: () => void
  /**
   * 「重新归类为…」（2026-12-02）：改的是**大类本身**（会跨板块搬目录），
   * 与上面的「指派分类…」（只改大类内部的一级/二级）是两个入口，
   * 菜单里必须**紧邻**摆放，用户才看得出它们是兄弟。
   */
  onReclassify: () => void
  /** 传 `true` = 收藏，`false` = 取消收藏（多选时按"还有没收藏的就全收藏"） */
  onToggleFavorite: (next: boolean) => void
  onCopyName: () => void
  onCopyFolderPath: () => void
  /**
   * 「属性」（2026-12-03，docs/69 §4.4）：打开只读的资产元数据弹窗。
   *
   * 数据全部来自 Dexie 里的 `Asset` 记录（**零新 IPC**）。多选时置灰 +
   * `title="属性仅支持单个条目"`（与「更换封面…」同款纪律）。
   */
  onProps: () => void
  /** 「保留这份，其余移入回收站」 */
  onKeepThis: () => void
  onDelete: () => void
}

/** 第一项「打开」的形态（按 kind 变标签与动作） */
export type AssetOpenMode = 'folder' | 'hdr' | 'reveal' | 'multi'

/**
 * 第一项该做什么。
 *
 * - `model`（含 `.d5a`）/ `texture` / `material` / `cad` → 进入软件内文件夹视图；
 * - `hdri` → 直接进 HDR 预览（与双击一致：HDR 没有"文件夹里翻文件"的诉求）；
 * - `other` / 未知 → 只能落到系统资源管理器；
 * - 多选 → 没法定"进哪个文件夹"，退回"打开第一个所在文件夹"。
 *
 * ⚠️ `'cad'` 必须在这里（2026-10-29）：CAD 资产同样是**独占一个文件夹**的资产
 * （`.dwg` + 配套预览图），"在文件夹中显示"只是兜底入口。漏掉它会让右键第一项
 * 从「进入文件夹」退化成「打开文件位置」，与双击行为不一致。
 *
 * ⚠️ `d5a` 也要走「进入文件夹」（2026-11-09）：它现在是**模型的一种格式**（`isModelKind`
 * 覆盖 model + d5a），双击就是进文件夹视图（`.d5a` 是整包存档，文件夹里就那一个文件）。
 * 用 `isModelKind` 而不是手写 `kind === 'model' || kind === 'd5a'` —— 模型域只认那一张表。
 */
export function assetOpenModeOf(targets: readonly Asset[]): AssetOpenMode {
  if (targets.length !== 1) return 'multi'
  const kind = targets[0]?.kind
  if (kind === 'hdri') return 'hdr'
  if (isModelKind(kind) || kind === 'texture' || kind === 'material' || kind === 'cad') {
    return 'folder'
  }
  return 'reveal'
}

/**
 * 「自定义渲染…」的可见性：**且** 三个条件
 * ① 单选（弹窗一次只服务一个资产）；
 * ② 材质族（texture / material）—— 模型 / HDRI 没有 PBR 槽位，渲球无意义；
 * ③ 有 baseColor 槽位 —— 与详情面板 `canCustomRender` 同一判据
 *    （`effectiveMaterialSlots(...).albedo`）。没有 albedo 时渲出来是白球，
 *    详情面板也是**不显示**这个按钮的，菜单不能比面板更宽松。
 */
export function canCustomRender(asset: Asset | null | undefined): boolean {
  if (!asset) return false
  if (asset.kind !== 'material' && asset.kind !== 'texture') return false
  return Boolean(effectiveMaterialSlots(asset.files ?? []).albedo)
}

/** 菜单里的「N 项」后缀（多选才带） */
function countSuffix(count: number): string {
  return count > 1 ? `（${count} 项）` : ''
}

/**
 * 资产卡片右键菜单（顺序即产品口径，改顺序前先看清每一段的分隔线归属）。
 *
 * `assets` 是**全库**（判重需要组内其它成员），`ids` 是本次作用集合
 * （命中项已多选 → 整个多选集；否则只有该项，与 `AssetGrid.contextMenuIds` 一致）。
 */
export function assetMenuItems(
  assets: readonly Asset[],
  ids: readonly string[],
  actions: AssetMenuActions
): ContextMenuItem[] {
  const idSet = new Set(ids)
  const targets = assets.filter((a) => idSet.has(a.id))
  if (targets.length === 0) return []

  const count = targets.length
  const single = count === 1 ? targets[0] : null
  const allFavorite = targets.every((a) => a.favorite === true)
  // 单选专属动作：多选时「更换封面 / 自定义渲染 / 保留这份 / 复制资产名」都要收窄
  const mode = assetOpenModeOf(targets)
  // 单份资产在重复组里还有别的副本 → 才提供"保留这份"
  const dupCopies = single ? duplicatesOf([...assets], single.id) : []

  const items: ContextMenuItem[] = []

  /* ① 打开（按 kind 变形态） */
  if (mode === 'folder') {
    items.push({ label: '进入文件夹', icon: MENU_ICON.folder, onClick: actions.onEnterFolder })
  } else if (mode === 'hdr') {
    items.push({ label: '预览 HDR', icon: MENU_ICON.eye, onClick: actions.onPreviewHdr })
  } else {
    // `other` 与多选都只能走资源管理器（多选时是"第一个所在文件夹"，沿用旧文案）
    items.push({
      label: mode === 'multi' ? '打开第一个所在文件夹' : '打开文件位置',
      icon: MENU_ICON.folder,
      onClick: actions.onReveal
    })
  }
  /**
   * 第一项已经是「打开文件位置」时，「复制 / 定位」那一簇里不再重复出现。
   * （`other` 单选的 mode 就是 `reveal`、多选也是 reveal —— 同一个动作摆两遍
   * 只会让菜单变长并让人以为有什么不同。）
   */
  const firstIsReveal = mode === 'reveal' || mode === 'multi'

  /**
   * ② 重命名（2026-11-09 用户原话：「idbox 本体目前是没有右键重命名的选择的，
   * 只有在右侧边栏区，那很显然不符合大家使用的逻辑嘛」）。
   *
   * 为什么放在**这里**（第一项「打开」之后、更换封面之前）：改名是"对这张卡做的第一件事"
   * 级别的高频动作，压在「复制文件夹路径 / 打开文件位置」那一簇下面等于没加。
   *
   * 条件与既有菜单项**同一套口径**（不新造规则）：
   * - 回收站视图（`deletedAt` 是有限数字）不出现 —— 那里目录已经在 `.trash/<id>/`，
   *   改名会让"还原"找不到原路径；删除 / 指派分类等项在回收站里本来也走专门的链路，
   *   这里不给一个会破坏数据一致性的入口。
   * - 多选**不禁用**：`RenameDialog` 本来就是批量改名弹窗（模板 + 预览表 + 冲突禁用），
   *   网格底部的「重命名…」对多选用的就是这条链路，菜单里保持同一行为。
   */
  const allDeleted = targets.every((a) => isDeletedAsset(a))
  if (!allDeleted) {
    items.push({
      label: `重命名${countSuffix(count)}…`,
      icon: MENU_ICON.pencil,
      onClick: actions.onRename
    })
    if (actions.onExportList) {
      items.push({
        label: '导出选款清单…',
        icon: MENU_ICON.image,
        onClick: actions.onExportList
      })
    }
  }

  /* ③ 更换封面（单选；多选时灰掉 —— CoverPicker 一次只服务一个资产） */
  items.push({
    label: '更换封面…',
    icon: MENU_ICON.image,
    disabled: single === null,
    onClick: actions.onChangeCover
  })

  /* ④ 自定义渲染（仅材质族且有 baseColor；单选专属） */
  if (canCustomRender(single)) {
    items.push({ label: '自定义渲染…', icon: MENU_ICON.sliders, onClick: actions.onCustomRender })
  }

  items.push('separator')

  /* ⑤⑥ 分类 / 收藏 */
  items.push({ label: '指派分类…', icon: MENU_ICON.tag, onClick: actions.onAssignCategory })
  /*
   * ⑦ 「重新归类为…」（2026-12-02）：紧贴「指派分类…」下方、同一分组。
   *
   * 两者是兄弟、不是替代：`指派分类` 改大类**内部**的位置（一级/二级），
   * `重新归类` 改**大类本身**（文件夹会搬到另一个板块）。分开放/隔一行，
   * 用户就分不出这两个"归类"有什么区别了（PRD §5.3.6 的实现禁令）。
   *
   * 禁用只判"全部都不可用"：批量里混了回收站条目时仍要能点开 —— 确认层会把
   * 不可用的那条计入"跳过"，剩下那些照样能改（PRD §5.3.8）。
   */
  const reclassifyBlocked = reclassifyBlockedReason(targets)
  items.push({
    label: '重新归类为…',
    icon: MENU_ICON.swap,
    disabled: reclassifyBlocked !== null,
    ...(reclassifyBlocked !== null ? { title: reclassifyBlocked } : {}),
    onClick: actions.onReclassify
  })
  items.push({
    label: `${allFavorite ? '取消收藏' : '收藏'}${countSuffix(count)}`,
    icon: MENU_ICON.star,
    onClick: () => actions.onToggleFavorite(!allFavorite)
  })

  items.push('separator')

  /* ⑦⑧⑨ 复制 / 定位 */
  items.push({
    label: '复制资产名',
    icon: MENU_ICON.file,
    // 多选时"复制哪个名字"没有唯一答案 —— 灰掉而不是显示一个会拷错东西的按钮
    disabled: single === null,
    onClick: actions.onCopyName
  })
  items.push({
    label: '复制文件夹路径',
    icon: MENU_ICON.copy,
    onClick: actions.onCopyFolderPath
  })
  /**
   * 「属性」（2026-12-03，docs/69 §4.4 / D9）。
   *
   * 紧跟「复制文件夹路径」：两者都是"我想知道这东西到底在哪 / 是什么"，
   * 放在同一簇里用户不必上下找。
   *
   * 多选**置灰 + 给原因**（docs/61 纪律）：弹窗一次只服务一个资产，
   * 选 N 个时"显示哪一条"没有唯一答案 —— 灰掉而不是随便显示第一条。
   */
  items.push({
    label: '属性',
    icon: MENU_ICON.info,
    disabled: single === null,
    ...(single === null ? { title: '属性仅支持单个条目' } : {}),
    onClick: actions.onProps
  })
  if (!firstIsReveal) {
    items.push({ label: '打开文件位置', icon: MENU_ICON.folder, onClick: actions.onReveal })
  }

  /* ⑩ 保留这份（单选 + 真有副本） */
  if (single !== null && dupCopies.length > 0) {
    items.push('separator')
    items.push({
      label: '保留这份，其余移入回收站',
      icon: MENU_ICON.stack,
      onClick: actions.onKeepThis
    })
  }

  /* ⑪ 删除（危险项永远最后，且前面一定有分隔线） */
  items.push('separator')
  items.push({
    label: `删除${countSuffix(count)}…`,
    icon: MENU_ICON.trash,
    danger: true,
    onClick: actions.onDelete
  })

  return normalizeMenuItems(items)
}

/* ────────────────────────────────────────────────────────────────────────────
 * 2. 文件行右键（软件内文件夹视图）
 * ──────────────────────────────────────────────────────────────────────────── */

export interface FileMenuActions {
  /** 用系统默认程序打开该文件 */
  onOpen: () => void
  /** 在资源管理器中显示（选中该文件） */
  onReveal: () => void
  /** 设为资产封面 */
  onSetCover: () => void
  /**
   * 「重新归类为…」（2026-12-03 P1 补齐）：文件视图里右键的是**文件**，
   * 但这个动作改的是**它所属的资产**（档位 = 大类，会跨板块搬整个目录）。
   * 编排与弹窗都不在这里 —— 组件只调 `store.openReclassify([assetId])`。
   */
  onReclassify: () => void
  /**
   * 「重新归类」的禁用原因（`null` = 可用）。
   *
   * 由调用方用 `reclassifyBlockedReason([asset])` 算好传进来 —— **判据只有一份**，
   * 回收站里的条目在两个入口都得是"请先还原"，不能在这里重写一遍条件。
   */
  reclassifyBlocked?: string | null
  onCopyName: () => void
  onCopyPath: () => void
  /**
   * 「属性」（2026-12-03，docs/69 §4.4）：文件视图里右键的是**文件**，
   * 弹窗显示 `AssetFile` 子集（名称 / 类型 / 大小 / 分辨率 / 所属资产名）——
   * 与资产弹窗是**同一个组件**（`AssetPropsDialog`），靠 props 切模式。
   *
   * 这里**不置灰**：文件行右键天然只有单个目标，没有多选语义。
   */
  onProps: () => void
}

/**
 * 「设为封面」允许的扩展名（**白名单，不用 `row.isImage`**）。
 *
 * `IMAGE_EXTS` 里有 gif / svg / heic / avif / ico —— 它们都能"看"，但缩略图管线
 * 只吃 PNG/JPEG 一类的位图（`setCoverImage` 也只认 PNG/JPEG 的 magic bytes）。
 * 让用户在 gif 上点「设为封面」然后拿到一张失败提示，不如一开始就不给这个入口。
 */
export const COVER_SOURCE_EXTS: readonly string[] = [
  'jpg',
  'jpeg',
  'png',
  'webp',
  'bmp',
  'tif',
  'tiff'
]

/** 这个扩展名能不能当封面来源（大小写不敏感） */
export function isCoverSourceExt(ext: string): boolean {
  return COVER_SOURCE_EXTS.includes((ext ?? '').toLowerCase())
}

/**
 * 文件行右键菜单。
 *
 * `row` 只取 `ext` 一个字段 —— 这样测试不用造完整的 `FileRow`，调用方传整个
 * `FileRow` 也能结构化匹配（`fileMenuItems(row, actions)`）。
 */
export function fileMenuItems(row: { readonly ext: string }, actions: FileMenuActions): ContextMenuItem[] {
  const items: ContextMenuItem[] = [
    { label: '用默认程序打开', icon: MENU_ICON.external, onClick: actions.onOpen },
    { label: '在资源管理器中显示', icon: MENU_ICON.folder, onClick: actions.onReveal },
    'separator'
  ]
  if (isCoverSourceExt(row.ext)) {
    items.push({ label: '设为封面', icon: MENU_ICON.image, onClick: actions.onSetCover })
    items.push('separator')
  }
  // 「重新归类为…」（2026-12-03 P1）：改的是**所属资产**的大类，与上面那些"对文件的操作"
  // 分组摆放 —— 用户才看得出它动的是资产（会跨板块搬整个文件夹），不是这一个文件。
  // 禁用原因由调用方按同一份 `reclassifyBlockedReason` 传入（回收站条目 = 请先还原）。
  const blocked = actions.reclassifyBlocked ?? null
  items.push({
    label: '重新归类为…',
    icon: MENU_ICON.swap,
    disabled: blocked !== null,
    // docs/65 §入口 的风险提示：行级入口容易被读成"只改这一个文件"，所以可用态也给
    // 一句 title 说明它动的是**整个资产**（会跨板块搬目录）。
    title: blocked ?? '改的是整个资产的大类（会跨板块搬目录）',
    onClick: actions.onReclassify
  })
  items.push('separator')
  items.push({ label: '复制文件名', icon: MENU_ICON.file, onClick: actions.onCopyName })
  items.push({ label: '复制完整路径', icon: MENU_ICON.copy, onClick: actions.onCopyPath })
  /**
   * 「属性」（2026-12-03，docs/69 §4.4）：紧跟复制簇 —— 文件行天然单选，不置灰。
   * 显示的是 `AssetFile` 子集（名称 / 类型 / 大小 / 分辨率 / 所属资产名），
   * 与资产弹窗共用 `AssetPropsDialog`（props 切模式），不是第二套界面。
   */
  items.push({ label: '属性', icon: MENU_ICON.info, onClick: actions.onProps })
  return normalizeMenuItems(items)
}

/* ────────────────────────────────────────────────────────────────────────────
 * 3. 空白处右键
 * ──────────────────────────────────────────────────────────────────────────── */

export interface EmptyMenuActions {
  /** 重新扫描本地库（`forceRescan`） */
  onRefresh: () => void
  /** 复位全部筛选维度（保留排序与当前大类视图） */
  onClearFilters: () => void
}

/**
 * 「有没有可清除的筛选」。
 *
 * **`kind`（大类）不算**：它就是当前视图本身，清了等于把用户从「模型」踢回「全部」，
 * 与「清除筛选不应该动视图」直接冲突。其余维度（分类 / 风格 / 标签 / 来源 / SU 版本 /
 * 收藏 / 色标 / 体积 / 时间 / 分辨率 / 搜索词）任一命中即算。
 *
 * 复用 `activeFilterDimensions` 而不是自己再列一遍条件 —— 那边已经把
 * "非法区间视为不启用"（`activeSizeRange` 等）这类边界想清楚了，重写必然漂移。
 */
export function hasClearableFilters(f: Filters): boolean {
  return activeFilterDimensions(f).some((d) => d.key !== 'kind')
}

/**
 * 「清除筛选」要写的 patch（只重置筛选维度）。
 *
 * - **不动 `sort`**：排序不是筛选，清了会被用户当成"我排的顺序丢了"；
 * - **不动 `kind`**：那是视图（见 `hasClearableFilters`）。
 * 其余键逐项列全（而不是 `{...DEFAULT_FILTERS}`），这样将来给 `Filters` 加字段时
 * 这里会立刻编译报错，不会静默漏清一个维度。
 */
export function clearFilterPatch(f: Filters): Partial<Filters> {
  return {
    kind: f.kind,
    tag: null,
    source: null,
    suVersion: null,
    category1: null,
    category2: null,
    styles: [],
    favoriteOnly: false,
    colorTags: [],
    minBytes: null,
    maxBytes: null,
    importedAfter: null,
    importedBefore: null,
    minResolution: null,
    modelFormat: null,
    query: ''
  }
}

/**
 * 空白处菜单：**所有视图**都有「刷新」（用户原话："在所有的界面的空界面右键都增加刷新按钮"）；
 * 「清除筛选」只在真有筛选时出现（否则是一个点了什么都不发生的按钮）。
 */
export function emptyMenuItems(f: Filters, actions: EmptyMenuActions): ContextMenuItem[] {
  const items: ContextMenuItem[] = [
    { label: '刷新', icon: MENU_ICON.refresh, onClick: actions.onRefresh }
  ]
  if (hasClearableFilters(f)) {
    items.push({ label: '清除筛选', icon: MENU_ICON.filterOff, onClick: actions.onClearFilters })
  }
  return normalizeMenuItems(items)
}

/**
 * 刷新完成的 notice 文案（成功 / 被拒分开）。
 *
 * 三种结果都必须**如实**告诉用户：`aborted` 不是"刷新成功但没变"，而是
 * 安全守卫主动中止（库目录选错 / 索引骤减），静默会让用户以为库空了是 bug。
 */
export function rescanNoticeOf(outcome: { aborted: string | null; scanned: number }): string {
  if (outcome.aborted === 'empty-scan') {
    return '已取消刷新：库目录里没有扫描到任何资产（索引未改动，请检查设置里的库目录）'
  }
  if (outcome.aborted === 'mass-delete') {
    return '已取消刷新：本次扫描到的资产数量骤减，可能库目录选错了（索引未改动）'
  }
  return `已刷新：${outcome.scanned} 个资产`
}

/* ────────────────────────────────────────────────────────────────────────────
 * 4. 首页文件夹排右键（docs/60 §6.1-§6.3，T-05）
 * ──────────────────────────────────────────────────────────────────────────── */

export interface HomeKindMenuActions {
  /** 「设置底纹…」：pickArchives 拾图 → homeBackground:save → 写 homeFolderWallpaper（App 接线） */
  onSetWallpaper: () => void
  /** 「恢复默认底纹」：删映射键（不删缓存文件，docs/60 §6.3） */
  onClearWallpaper: () => void
}

/**
 * 素材大类卡右键：底纹两件。没有更多项 —— 大类卡不参与排序 / 移除（产品口径候选序）。
 */
export function homeKindMenuItems(
  hasWallpaper: boolean,
  actions: HomeKindMenuActions
): ContextMenuItem[] {
  const items: ContextMenuItem[] = [
    { label: '设置底纹…', icon: MENU_ICON.image, onClick: actions.onSetWallpaper }
  ]
  if (hasWallpaper) {
    items.push({
      label: '恢复默认底纹',
      icon: MENU_ICON.filterOff,
      onClick: actions.onClearWallpaper
    })
  }
  return normalizeMenuItems(items)
}

export interface HomePinnedMenuActions {
  /**
   * 「在资源管理器中打开」：home:pinnedOpen（主进程按 id 解析路径，shell.showItemInFolder）。
   * v1.2 反馈批 B 起这是**兜底出口** —— 双击钉选卡已改为应用内浏览
   * （`PinnedFolderBrowser`，不再弹资源管理器），菜单保留系统出口给"要在资源
   * 管理器里操作"的用户。
   */
  onOpen: () => void
  /**
   * 「在新标签页打开」（TODO-15 T04 · docs/67 §3.1）：应用内新开一个浏览此 pin 根层
   * 的标签并激活（openTab 纯函数；10 上限由 `newTabBlocked` 置灰，不硬拦）。
   */
  onOpenInNewTab: () => void
  /** 已达 `MAX_PINNED_TABS`：菜单项置灰 + title 说明（点击不动作） */
  newTabBlocked: boolean
  onMoveLeft: () => void
  onMoveRight: () => void
  onSetWallpaper: () => void
  onClearWallpaper: () => void
  /** F04「查看本项目已用素材」：打开预览/打包弹窗，不新增侧栏导航节点 */
  onViewUsed?: () => void
  /** 「从快速访问移除」：只删 Settings 键，绝不删磁盘目录 */
  onRemove: () => void
  /** 端点禁用态（`pinnedMoveBounds` 的真值表） */
  canLeft: boolean
  canRight: boolean
  hasWallpaper: boolean
}

/** 钉选卡右键：在新标签页打开（应用内）/ 在资源管理器中打开（兜底出口）/ 排序 / 底纹 / 移除。 */
export function homePinnedMenuItems(actions: HomePinnedMenuActions): ContextMenuItem[] {
  const items: ContextMenuItem[] = [
    {
      label: '在新标签页打开',
      icon: MENU_ICON.plus,
      disabled: actions.newTabBlocked,
      // 置灰必须说清为什么（同「回收站里不能改大类」那条口径）：不解释 = 用户以为软件坏了
      title: actions.newTabBlocked ? '最多 10 个标签，请先关掉一些' : undefined,
      onClick: actions.onOpenInNewTab
    },
    { label: '在资源管理器中打开', icon: MENU_ICON.external, onClick: actions.onOpen },
    ...(actions.onViewUsed
      ? [{ label: '查看本项目已用素材', icon: MENU_ICON.folder, onClick: actions.onViewUsed }]
      : []),
    'separator',
    {
      label: '左移',
      icon: MENU_ICON.chevronLeft,
      disabled: !actions.canLeft,
      onClick: actions.onMoveLeft
    },
    {
      label: '右移',
      icon: MENU_ICON.chevronRight,
      disabled: !actions.canRight,
      onClick: actions.onMoveRight
    },
    'separator',
    { label: '设置底纹…', icon: MENU_ICON.image, onClick: actions.onSetWallpaper }
  ]
  if (actions.hasWallpaper) {
    items.push({
      label: '恢复默认底纹',
      icon: MENU_ICON.filterOff,
      onClick: actions.onClearWallpaper
    })
  }
  items.push('separator')
  items.push({
    label: '从快速访问移除',
    icon: MENU_ICON.trash,
    danger: true,
    onClick: actions.onRemove
  })
  return normalizeMenuItems(items)
}

export interface HomeRowMenuActions {
  /** 「新建项目…」（docs/60 §4.3 W0，T-03）：打开新建项目向导。不传 = 不渲染本项 */
  onNewProject?: () => void
  /** 「添加快速访问…」：pickDirectory 拾目录 → 追加钉选（查重 / 封顶在 store） */
  onAddPinned: () => void
}

/**
 * 首页文件夹排空白处右键：「新建项目…」在首位（docs/60 §4.3 W0：文件夹区右键菜单
 * 是向导的第二入口），随后一条分隔线 + T-05 既有的「添加快速访问…」。
 * `onNewProject` 不传时（旧宿主 / 未来拆用）整项连同分隔线一起不渲染。
 * 不掺刷新 / 清筛选 —— 那些是网格空白处的口径。
 */
export function homeRowMenuItems(actions: HomeRowMenuActions): ContextMenuItem[] {
  const items: ContextMenuItem[] = []
  if (typeof actions.onNewProject === 'function') {
    items.push({ label: '新建项目…', icon: MENU_ICON.plus, onClick: actions.onNewProject })
    items.push('separator')
  }
  items.push({ label: '添加快速访问…', icon: MENU_ICON.folder, onClick: actions.onAddPinned })
  return normalizeMenuItems(items)
}
