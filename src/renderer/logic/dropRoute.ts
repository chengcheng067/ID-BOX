/**
 * 拖放路由决策器 —— **PRD §2.2 主矩阵的唯一实现**（docs/64 §2 / docs/65 §1.1、§3.2）。
 *
 * ## 为什么是一个纯函数，而不是散在组件里的 if
 *
 * 这张矩阵是**产品契约**（"拖到哪个文件夹就进哪个文件夹"），不是 UI 细节。做成纯函数后，
 * `tests/dropRoute.test.ts` 的表驱动用例与 PRD §2.2 的表格**逐格同构**：产品验收与单测
 * 变成同一份东西，矩阵少一格、行为代号被悄悄合并，测试都会红。
 *
 * 因此本文件**禁** import：`react` / `electron` / `node:fs` / `../store`（设置 store）。
 * 唯一碰 DOM 的是 `describeDropTarget`（只读属性，且入参可注入），并有单测守卫这条禁令。
 *
 * ## 三层判定（PRD §3.1，顺序不可交换）
 *
 * ```
 * 第 0 层 局部认领：封面区 / 模板编辑器 / 归类抓手 → 谁认领谁处理（本文件只负责"认出被认领"）
 * 第 1 层 落点层：  库目录 / 回收站 → 拒；钉选目录三落点 → 位置 = 落点；
 *                  其余（首页 / 库内视图 / 顶栏 / 侧栏）→ 位置 = 类型
 * 第 2 层 类型层：  落点分支里类型**只用于文案**；导入分支里类型决定位置（既有链路）
 * ```
 *
 * ## fail-closed
 *
 * 识别不出落点（DOM 声明了 `data-drop-zone` 但属性缺失 / 自相矛盾）→ **拒**，
 * 不是"猜一个最像的"。猜错的代价是把文件放进用户的目录（难回收），拒的代价只是没反应。
 */

import type { AssetKind } from '../../shared/types'
import { EXT_KIND, type KindFilter, type KindGroup } from '../../shared/classify'

/* ────────────────────────────────────────────────────────────────────────────
 * DOM 契约（docs/65 §6.3）
 *
 * 属性名的唯一事实来源：组件只准引用这些常量，不许自己写字符串
 * （拼错一个属性名不会有任何报错，只会让某块区域静默失效 —— 这类 bug 最难查）。
 * ──────────────────────────────────────────────────────────────────────────── */

/** 落点声明：`data-drop-zone="pin-browser"` 等 10 种取值 */
export const DROP_ZONE_ATTR = 'data-drop-zone'
/** 已认领声明：`data-drop-claim="local"`（与 `data-drop-zone` **互斥**） */
export const DROP_CLAIM_ATTR = 'data-drop-claim'
/** 认领者标识（只进日志：`cover` / `cover-picker` / `template-editor` / `asset-grip`） */
export const DROP_CLAIM_ID_ATTR = 'data-drop-claim-id'
/** 钉选 id（`pin-card` / `pin-browser` / `pin-entry` 必填） */
export const DROP_PIN_ATTR = 'data-drop-pin'
/** 相对钉选根的目录（posix，空串 = 根；`pin-browser` / `pin-entry` 必填） */
export const DROP_DIRREL_ATTR = 'data-drop-dirrel'
/** 单个条目名（`pin-entry` 必填，必须是被悬停的那个**子文件夹**） */
export const DROP_ENTRY_ATTR = 'data-drop-entry'
/**
 * 以下四个是**纯展示**属性（决策不看它们，文案要用）：
 * - `data-drop-pin-name`：R3 的落点名（"松手放入「3.千山茶屋」"）；
 * - `data-drop-dirname`：R4/R5 的目录显示名（`dirRel` 是路径，不能拿来当文案）；
 * - `data-drop-board`：R2 的板块（"这一项会进「模型」"）；
 * - `data-drop-filter`：R6 当前筛选（留作日志 / 将来的"类型不符"提示）。
 *
 * ⚠️ docs/65 §6.3 的属性表只列了 6 个（zone/claim/claim-id/pin/dirrel/entry），
 * 漏了这四个 —— 而 `DROP_TEXT` 里的占位符 `{dirName}` / `{board}` 必须有人提供。
 * 同样走常量，理由与其它属性一致：拼错的属性名不会报错，只会让文案静默缺值。
 */
export const DROP_PIN_NAME_ATTR = 'data-drop-pin-name'
export const DROP_DIRNAME_ATTR = 'data-drop-dirname'
export const DROP_BOARD_ATTR = 'data-drop-board'
export const DROP_FILTER_ATTR = 'data-drop-filter'

/* ────────────────────────────────────────────────────────────────────────────
 * 文案（docs/65 §6.2：唯一来源；组件不得写散文案）
 *
 * key 全部带命名空间前缀（`overlay.` / `result.` / `reject.` / `explain.` / `import.`），
 * 便于测试按前缀整体扫"禁语"。
 * ──────────────────────────────────────────────────────────────────────────── */

export type DropTextKey =
  | 'overlay.import'
  | 'overlay.pin'
  | 'overlay.reject'
  | 'overlay.shiftHint'
  | 'result.placed'
  | 'result.placedRenamed'
  | 'result.moved'
  | 'result.movedRenamed'
  | 'result.placedArchive'
  | 'result.partial'
  | 'result.failedOnly'
  | 'result.movedFallback'
  | 'result.hiddenPlaced'
  | 'result.sameDir'
  | 'result.sameDirN'
  | 'result.cancelled'
  | 'result.cancelledEmpty'
  | 'reject.libraryDir'
  | 'reject.recycle'
  | 'reject.noSpace'
  | 'reject.inLibrarySource'
  | 'reject.unknownTarget'
  | 'explain.kindCard'
  | 'explain.sidebar'
  | 'import.done'
  | 'word.image'

/**
 * 全部可见文案（中文单行）。占位符统一 `{name}` 形式，由 `fillDropText` 填充。
 *
 * ⛔ **绝对禁令（有测试钉着）**：不得出现「已识别为材质」「原包进回收站」。
 * 前者是用户这次投诉的原话（一张现场照片被描述成"材质"），后者是危险动作，
 * 不该在拖拽瞬间当卖点展示（PRD §2.3 R1 / §4 第 7 条）。
 */
export const DROP_TEXT: Readonly<Record<DropTextKey, string>> = {
  'overlay.import': '松手即导入素材库 · 自动归档',
  // 必须带目录名：用户要能确认"放进的是这一层"，而不是"某个地方"
  'overlay.pin': '松手放入「{dirName}」',
  'overlay.reject': '不能放在这里',
  // Shift 是隐藏手势（PRD §6 决策 2）：不提示等于没有这个功能，所以遮罩常驻第二行
  'overlay.shiftHint': '按住 Shift 移动',
  'result.placed': '已放入「{dirName}」{n} 项',
  'result.placedRenamed': '已放入 {n} 项，其中 {r} 项重名，已存为「{finalName}」',
  // "源文件已移走" 必须说：否则用户回下载目录找不到会以为文件丢了
  'result.moved': '已移入「{dirName}」{n} 项（源文件已移走）',
  'result.movedRenamed': '已移入 {n} 项；{r} 项重名，已重命名为「{finalName}」',
  'result.placedArchive': '已放入「{name}」。解压到当前文件夹？',
  'result.partial': '已放入 {ok} 项，{fail} 项失败',
  // 一项都没落位时**不提"已放入 0 项"**（2026-12-03 用户：「已粘贴 0 项」很别扭）。
  // 0 是结果、不是动作：主文案直接说失败，`result.partial` 也不再追加。
  'result.failedOnly': '{fail} 项未能放入「{dirName}」',
  'result.movedFallback': '{n} 项无法移动（跨盘或被占用），已改为复制',
  'result.hiddenPlaced': '{n} 项已放入，但当前视图不显示隐藏文件',
  'result.sameDir': '文件已在该文件夹中',
  'result.sameDirN': '{n} 项已在该文件夹中',
  'result.cancelled': '已放入 {n} 项，已取消',
  // 取消时一项都没落位：同上，"已放入 0 项，已取消"自相矛盾
  'result.cancelledEmpty': '已取消',
  'reject.libraryDir':
    '这是素材库自己的目录，不能直接放文件。素材请拖到窗口里或用导入，项目文件请放进项目文件夹',
  // 空串 = 只显示禁止光标，不弹文案（PRD §3.3：拖拽删除是高危不可逆动作，别用文案诱导）
  'reject.recycle': '',
  'reject.noSpace': '空间不足：还可放 {free}，这次需要 {req}',
  'reject.inLibrarySource': '库内素材请拖到建模软件（不能放进项目文件夹）',
  // DOM 声明了落点但属性缺失/自相矛盾时的兜底：宁可不动，也不要猜一个落点
  'reject.unknownTarget': '这里不能放文件',
  'explain.kindCard': '库的目录由类型决定，这一项会进「{board}」',
  'explain.sidebar': '外部文件拖到这里是导入，不会改分类',
  'import.done': '已导入「{name}」到 {kind} / {level1} / {level2}',
  'word.image': '图片 / 贴图'
}

/** 文案占位符填充（`{dirName}` 这类）。缺值时保留原样占位符 —— 便于一眼看出漏填 */
export function fillDropText(
  key: DropTextKey,
  vars: Readonly<Record<string, string | number>> = {}
): string {
  const template = DROP_TEXT[key]
  return template.replace(/\{(\w+)\}/g, (whole, name: string) => {
    const value = vars[name]
    return value === undefined ? whole : String(value)
  })
}

/* ────────────────────────────────────────────────────────────────────────────
 * 落点身份（PRD §2.2 的 10 行，一个不少）
 * ──────────────────────────────────────────────────────────────────────────── */

/**
 * 落点身份。
 *
 * `invalid` 是内部安全档，**不在 PRD 矩阵里**：DOM 声明了 `data-drop-zone`
 * 但拿不到必要属性（例如 `pin-card` 缺 `data-drop-pin`）时用它 —— 决策一律是"拒"。
 * 没有这一档就只能二选一：猜一个落点（危险）或当成没声明（会被 chrome 兜底成"导入"，
 * 把本该拒的拖入塞进素材库）。
 */
export type DropZone =
  | { kind: 'home-blank' }
  /** R2：意图过滤器，**不是位置**（库的目录由类型决定，见 PRD §1.3） */
  | { kind: 'kind-card'; board: AssetKind | KindGroup }
  | { kind: 'pin-card'; pinId: string; pinName: string }
  | { kind: 'pin-browser'; pinId: string; dirRel: string; dirName: string }
  | { kind: 'pin-entry'; pinId: string; dirRel: string; entryName: string }
  | { kind: 'library-grid'; filter: KindFilter }
  | { kind: 'sidebar' }
  | { kind: 'chrome' }
  | { kind: 'recycle' }
  | { kind: 'library-dir' }
  /** 内部档：落点声明残缺 → 拒 */
  | { kind: 'invalid' }

/**
 * 拖入物分类（PRD §2.2 的 7 列 A-G）。
 *
 * `H-other` 是**矩阵之外**的第 8 档：未知扩展名 / 无扩展名 / 材质预设（`.vismat` 等）
 * 都不属于 A-G 任何一列，而 PRD §3.2 裁决 5 明确它们有独立文案（「未知类型」）。
 * 加这一档而不是把未知硬塞进 A：塞进 A 会让结果条把 `.txt` 说成"模型"。
 * 行为上它与 A 列**完全一致**（测试逐落点断言这一点），所以不改变矩阵语义。
 */
export type DropPayloadKind =
  | 'A-model'
  | 'B-image'
  | 'C-hdr'
  | 'D-cad'
  | 'E-archive'
  | 'F-mixed'
  | 'G-folder'
  | 'H-other'

/** 单个被拖入条目（渲染层从 `DataTransfer` 读出后传进来） */
export interface DroppedItemFeature {
  /** 绝对路径（仅用于展示与后续 IPC，**不参与决策**） */
  path: string
  /** 小写、不含点；`''` = 无扩展名 */
  ext: string
  isDir: boolean
}

export interface DropDecisionInput {
  target: DropZone
  payload: readonly DroppedItemFeature[]
  /** drop 那一刻的修饰键（PRD 拍板：不事后询问"要复制还是移动"） */
  modifiers: { shift: boolean }
  /**
   * 预留设置位：`pinDropMoveSwitch === false` 时 **Shift 也不再移动**（P2 的可关闭开关）。
   * 本批不暴露 UI，恒按 `true` 处理 —— 决策器先把语义留好，将来加开关不需要改矩阵。
   */
  settings?: { pinDropMoveSwitch?: boolean }
}

/** 执行动作（调用方按它分派真正的 IO） */
export type DropAction =
  /** 走既有 `importPaths`（位置由类型决定，零改动） */
  | 'import'
  /** 复制到钉选目录（源文件保留） */
  | 'pin-copy'
  /** 移动到钉选目录（同盘 rename；失败由主进程回退为复制） */
  | 'pin-move'
  /** 拒（禁止光标 + 可选单行文案） */
  | 'reject'
  /** 什么也不做（已认领 / 空拖入） */
  | 'ignore'

/**
 * PRD §2.1 的行为代号。
 *
 * ⚠️ 比 docs/65 §3.2 草稿的 5 个多两个（`pin-move` / `pin-plus-move`）：草稿把"移动"
 * 折进了 action，但 PRD §2.1 把 `落点(移)` 与 `落点` 列为**两个代号**，且两者的
 * 文案与失败路径都不同（"已移入…源文件已移走" vs "已放入…"）。这里一个不少地保留，
 * 让矩阵测试能逐格对齐 PRD 原文。
 */
export type DropBehavior =
  /** 库·类型 */
  | 'library-kind'
  /** 落点 */
  | 'pin'
  /** 落点+ */
  | 'pin-plus'
  /** 落点(移) */
  | 'pin-move'
  /** 落点+(移) */
  | 'pin-plus-move'
  /** 拒 */
  | 'reject'
  /** 占用（已认领 / 无可做的事） */
  | 'claimed'

export interface DropDecision {
  action: DropAction
  behavior: DropBehavior
  payloadKind: DropPayloadKind
  /** 遮罩 / 结果文案的 key（组件不许写散文案） */
  reasonKey: DropTextKey
  /** 附加说明（R2 的"改口"、R7 的"这是导入不是改分类"、图片称"图片/贴图"） */
  hintKeys: readonly DropTextKey[]
  /** 落点分支的目标（`action ∈ {pin-copy,pin-move}` 时必有） */
  pinTarget?: { pinId: string; dirRel: string; dirName: string }
  /** 压缩包 → true：放完给「要解压吗」（PRD §3.4：**移动也不改变**这条） */
  offerExtract: boolean
  /** `action === 'reject'` 时的中文单行；`recycle` 恒为 `null`（只显示禁止光标） */
  rejectReason: string | null
}

/** DOM 侧解析结果：`claimed === true` 时调用方必须直接放弃（谁认领谁处理） */
export interface DropTargetDescriptor {
  claimed: boolean
  /** 已认领时 = 认领者标识，仅供日志 */
  claimId: string | null
  /** `null` = DOM 里没有任何落点声明（调用方按 chrome 兜底，即 R8） */
  target: DropZone | null
}

/* ────────────────────────────────────────────────────────────────────────────
 * 拖入物分类
 * ──────────────────────────────────────────────────────────────────────────── */

/**
 * 压缩包扩展名（E 列 + 「要解压吗」的唯一判据）。
 *
 * 与 `renderer/logic/pinnedBrowser.ts#ARCHIVE_EXTS` **刻意同口径**：用户在钉选目录里
 * 点得动「解压」的格式，就是拖进来值得提示"要解压吗"的格式。两处清单必须一致，
 * `tests/dropRoute.test.ts` 有一条逐扩展名比对的守卫（改一处漏另一处会红）。
 *
 * 为什么不直接 import 那份：那是浏览器的 UI 逻辑模块（导出菜单项工厂等），
 * 决策器要保持"只依赖 shared"的最小面，避免为了一个数组把 UI 依赖拖进纯函数。
 */
export const PAYLOAD_ARCHIVE_EXTS: readonly string[] = [
  'zip',
  'rar',
  '7z',
  'tar',
  'tgz',
  'gz',
  'bz2',
  'xz',
  'cab',
  'iso'
]

const ARCHIVE_SET: ReadonlySet<string> = new Set(PAYLOAD_ARCHIVE_EXTS)

/** 单个文件扩展名 → 矩阵列（不含"数量/目录"这两个维度，那两条在 `payloadKindOf` 里先判） */
function fileKindOfExt(ext: string): DropPayloadKind {
  if (ext === '') return 'H-other'
  if (ARCHIVE_SET.has(ext)) return 'E-archive'
  if (EXT_KIND[ext] === 'cad') return 'D-cad'
  if (EXT_KIND[ext] === 'hdri') return 'C-hdr'
  if (EXT_KIND[ext] === 'texture') return 'B-image'
  if (EXT_KIND[ext] === 'model') return 'A-model'
  // 材质预设（.vismat/.mat/.ies…）、D5A 整包、以及一切未知扩展名
  return 'H-other'
}

/**
 * 把一批拖入物归到 A-G（+ H）七类。
 *
 * 判定顺序（不可换）：
 * 1. 空 → `F-mixed`（不会进决策：空拖入在 `decideDrop` 里直接 ignore）；
 * 2. 单个目录 → `G-folder`；
 * 3. 多个条目 → `F-mixed`（**哪怕全是图片**：PRD 的 F 列语义是"逐个处理"，
 *    与单选的文案不同，且批量一定要走汇总文案）；
 * 4. 单个文件 → 按扩展名。
 */
export function payloadKindOf(items: readonly DroppedItemFeature[]): DropPayloadKind {
  if (items.length === 0) return 'F-mixed'
  if (items.length === 1) {
    const only = items[0]!
    return only.isDir ? 'G-folder' : fileKindOfExt(only.ext.toLowerCase())
  }
  return 'F-mixed'
}

/* ────────────────────────────────────────────────────────────────────────────
 * 决策
 * ──────────────────────────────────────────────────────────────────────────── */

/** PRD §2.1 的代号派生（唯一实现：`decideDrop` 构造时与 `behaviorOf` 都走它） */
function behaviorFor(action: DropAction, offerExtract: boolean): DropBehavior {
  switch (action) {
    case 'import':
      return 'library-kind'
    case 'pin-copy':
      return offerExtract ? 'pin-plus' : 'pin'
    case 'pin-move':
      return offerExtract ? 'pin-plus-move' : 'pin-move'
    case 'reject':
      return 'reject'
    case 'ignore':
      return 'claimed'
  }
}

/** 从决策里取 PRD 行为代号（测试逐格用它对齐表格，而不是自己去读 action） */
export function behaviorOf(decision: DropDecision): DropBehavior {
  return behaviorFor(decision.action, decision.offerExtract)
}

/** 钉选落点 → 目标（`null` 表示属性残缺，调用方必须按 fail-closed 处理） */
function pinTargetOf(zone: DropZone): { pinId: string; dirRel: string; dirName: string } | null {
  switch (zone.kind) {
    case 'pin-card':
      return zone.pinId ? { pinId: zone.pinId, dirRel: '', dirName: zone.pinName } : null
    case 'pin-browser':
      return zone.pinId ? { pinId: zone.pinId, dirRel: zone.dirRel, dirName: zone.dirName } : null
    case 'pin-entry': {
      // R5 = 进**被悬停的那个子文件夹**，不是当前目录：`dirRel` 往后追加一段。
      // 条目名为空 = 声明残缺 → fail-closed（不能"猜当前目录"，那是 R4 的语义）。
      if (!zone.pinId || !zone.entryName) return null
      const dirRel = zone.dirRel ? `${zone.dirRel}/${zone.entryName}` : zone.entryName
      return { pinId: zone.pinId, dirRel, dirName: zone.entryName }
    }
    default:
      return null
  }
}

/** 导入分支的附加说明（R2 的"改口"、R7 的"这是导入"、图片统一称"图片/贴图"） */
function importHints(zone: DropZone, payloadKind: DropPayloadKind): DropTextKey[] {
  const hints: DropTextKey[] = []
  if (zone.kind === 'kind-card') hints.push('explain.kindCard')
  if (zone.kind === 'sidebar') hints.push('explain.sidebar')
  // PRD §3.2 裁决 6：一张图在可见面一律称「图片 / 贴图」，不许再出现"已识别为材质"
  if (payloadKind === 'B-image') hints.push('word.image')
  return hints
}

/**
 * **矩阵决策**（PRD §2.2 的唯一实现）。零 IO、零副作用、可反复调用。
 *
 * 读法：先按落点分三类（拒 / 钉选 / 导入），再看 Shift 与压缩包两个修饰。
 * 每一行对应的 PRD 编号写在分支注释里，改动时请同时改 `tests/dropRoute.test.ts` 的
 * 表 —— 那张表就是 PRD §2.2 的 TS 副本。
 */
export function decideDrop(input: DropDecisionInput): DropDecision {
  const payloadKind = payloadKindOf(input.payload)
  const archive = payloadKind === 'E-archive'
  const shift = input.modifiers.shift
  // Shift 只在钉选三落点有意义（PRD §2.1 ⚠️）；设置开关关掉时 Shift 也不移动
  const moveAllowed = input.settings?.pinDropMoveSwitch !== false

  /** 构造决策：`behavior` 一律由 `behaviorFor` 派生，禁止各处手填（手填就会和 action 打架） */
  const make = (partial: Omit<DropDecision, 'behavior' | 'payloadKind'>): DropDecision => ({
    payloadKind,
    ...partial,
    behavior: behaviorFor(partial.action, partial.offerExtract)
  })

  // 空拖入：没有条目可处理（例如只有内部 MIME 的拖拽被过滤光了）→ 什么都不做
  if (input.payload.length === 0) {
    return make({
      action: 'ignore',
      reasonKey: 'overlay.reject',
      hintKeys: [],
      offerExtract: false,
      rejectReason: null
    })
  }

  switch (input.target.kind) {
    // ── R9 · 回收站：一律拒，且**不弹文案**（只显示禁止光标）────────────────
    // 理由：拖拽删除是高危不可逆动作，与 docs/61 A9「删除必须二次确认 + 撤销条」
    // 的既有纪律冲突；用文案劝一句反而像在诱导。
    case 'recycle':
      return make({
        action: 'reject',
        reasonKey: 'reject.recycle',
        hintKeys: [],
        offerExtract: false,
        rejectReason: null
      })

    // ── R10 · 库目录本体：一律拒（附可行动文案）──────────────────────────────
    // 用户可以把任意目录钉选（包括库根或其子目录）。往那里面放散文件会污染四层结构，
    // `rescan` 判 not-dir 直接忽略 → 用户会觉得"放进去了但库里没有"。
    case 'library-dir':
      return make({
        action: 'reject',
        reasonKey: 'reject.libraryDir',
        hintKeys: [],
        offerExtract: false,
        rejectReason: DROP_TEXT['reject.libraryDir']
      })

    // ── 内部档：声明残缺 → fail-closed ──────────────────────────────────────
    case 'invalid':
      return make({
        action: 'reject',
        reasonKey: 'reject.unknownTarget',
        hintKeys: [],
        offerExtract: false,
        rejectReason: DROP_TEXT['reject.unknownTarget']
      })

    // ── R3 / R4 / R5（+ Shift 变体 R3s/R4s/R5s）· 本次核心 ──────────────────
    // 类型**彻底退出决策**：不嗅探、不改名、不进库、不解压。压缩包只多给一条
    // 非阻断提示（`offerExtract`），而且**移动来的压缩包语义完全相同**（PRD §3.4 ⚠️）。
    case 'pin-card':
    case 'pin-browser':
    case 'pin-entry': {
      const pinTarget = pinTargetOf(input.target)
      if (pinTarget === null) {
        return make({
          action: 'reject',
          reasonKey: 'reject.unknownTarget',
          hintKeys: [],
          offerExtract: false,
          rejectReason: DROP_TEXT['reject.unknownTarget']
        })
      }
      const move = shift && moveAllowed
      return make({
        action: move ? 'pin-move' : 'pin-copy',
        reasonKey: 'overlay.pin',
        // 遮罩第二行「按住 Shift 移动」：只在**还没按**时提示（按了就已经在移动了）
        hintKeys: shift || !moveAllowed ? [] : ['overlay.shiftHint'],
        pinTarget,
        offerExtract: archive,
        rejectReason: null
      })
    }

    // ── R1 / R2 / R6 / R7 / R8 · 位置由类型决定（既有导入链路，零改动）────────
    // 这里 **Shift 一律按"没按"处理**（PRD §2.1 ⚠️：导入必复制，不提供"移走源文件后入库"）。
    case 'home-blank':
    case 'kind-card':
    case 'library-grid':
    case 'sidebar':
    case 'chrome':
      return make({
        action: 'import',
        reasonKey: 'overlay.import',
        hintKeys: importHints(input.target, payloadKind),
        // 导入链路的 zip 解压是既定行为，不需要（也不该）给「要解压吗」按钮
        offerExtract: false,
        rejectReason: null
      })
  }
}

/* ────────────────────────────────────────────────────────────────────────────
 * DOM 适配（本文件唯一碰 DOM 的地方，只读属性）
 * ──────────────────────────────────────────────────────────────────────────── */

const NO_TARGET: DropTargetDescriptor = { claimed: false, claimId: null, target: null }

/** `data-drop-zone` 的合法取值 → 解析（需要额外属性的那几种在这里补齐） */
function parseZone(attr: string | null, el: Element): DropZone | null {
  switch (attr) {
    case 'home-blank':
      return { kind: 'home-blank' }
    case 'kind-card': {
      // 卡片上的 `board` 只用于文案（"这一项会进「模型」"），缺失也不影响"进库"这个决策，
      // 因此这里不 fail-closed，用 `'all'` 兜底成一句中性说明
      const board = el.getAttribute(DROP_BOARD_ATTR)
      return { kind: 'kind-card', board: (board ?? 'all') as AssetKind | KindGroup }
    }
    case 'pin-card': {
      const pinId = el.getAttribute(DROP_PIN_ATTR)
      if (!pinId) return null
      const pinName = el.getAttribute(DROP_PIN_NAME_ATTR) ?? ''
      return { kind: 'pin-card', pinId, pinName }
    }
    case 'pin-browser': {
      const pinId = el.getAttribute(DROP_PIN_ATTR)
      const dirRel = el.getAttribute(DROP_DIRREL_ATTR)
      // `dirRel` 允许空串（= 钉选根），但**必须存在属性**：拿不到"放哪一层"就不能猜
      if (!pinId || dirRel === null) return null
      const dirName = el.getAttribute(DROP_DIRNAME_ATTR) ?? ''
      return { kind: 'pin-browser', pinId, dirRel, dirName }
    }
    case 'pin-entry': {
      const pinId = el.getAttribute(DROP_PIN_ATTR)
      const entryName = el.getAttribute(DROP_ENTRY_ATTR)
      const dirRel = el.getAttribute(DROP_DIRREL_ATTR)
      if (!pinId || !entryName || dirRel === null) return null
      return { kind: 'pin-entry', pinId, dirRel, entryName }
    }
    case 'library-grid': {
      const filter = el.getAttribute(DROP_FILTER_ATTR) ?? 'all'
      return { kind: 'library-grid', filter: filter as KindFilter }
    }
    case 'sidebar':
      return { kind: 'sidebar' }
    case 'chrome':
      return { kind: 'chrome' }
    case 'recycle':
      return { kind: 'recycle' }
    case 'library-dir':
      return { kind: 'library-dir' }
    default:
      return null
  }
}

/**
 * 从事件目标往**上**找最近的有语义的祖先，解析成结构化落点。
 *
 * - `data-drop-claim` 与 `data-drop-zone` **互斥**，先命中的那个决定结果 —— 这就是
 *   "局部认领优先"的结构保证（封面区 / 模板编辑器 / 归类抓手不必写任何特判）；
 * - 任何非 `null` 的 `data-drop-claim` 都算认领（哪怕值拼错）：认领区里多一次"没反应"
 *   远好过把文件导入素材库；
 * - 返回 `target: null` = DOM 里**没有任何声明**，调用方按 `chrome`（R8）兜底；
 * - 声明了 `zone` 但解析失败 → 返回 `{kind:'invalid'}`，决策层会拒（fail-closed）。
 */
export function describeDropTarget(target: EventTarget | null): DropTargetDescriptor {
  const el = target as (Element & { closest?: (s: string) => Element | null }) | null
  if (el === null || typeof el.closest !== 'function') return NO_TARGET
  const hit = el.closest(`[${DROP_ZONE_ATTR}], [${DROP_CLAIM_ATTR}]`)
  if (hit === null) return NO_TARGET

  const claim = hit.getAttribute(DROP_CLAIM_ATTR)
  if (claim !== null) {
    return {
      claimed: true,
      claimId: hit.getAttribute(DROP_CLAIM_ID_ATTR) ?? claim ?? null,
      target: null
    }
  }

  const zone = parseZone(hit.getAttribute(DROP_ZONE_ATTR), hit)
  return { claimed: false, claimId: null, target: zone ?? { kind: 'invalid' } }
}

/**
 * `DataTransfer` → `DroppedItemFeature[]`（DOM 适配，`getPathForFile` 注入以便测试）。
 *
 * 为什么目录要单独判：Electron 里 `File` 对文件夹**不给路径可用的大小/类型**，
 * 只有 `webkitGetAsEntry().isDirectory` 能区分"拖了一个文件夹"与"拖了一个空文件"，
 * 而这两者的落点行为不同（G 列 vs A 列，且文件夹要整夹复制）。
 *
 * 拿不到路径的条目**直接丢弃**（不能拿文件名去猜一个路径：那会把文件放进错误的目录）。
 */
export function readDroppedItems(
  dt: {
    files: ArrayLike<File>
    items?: ArrayLike<{ webkitGetAsEntry?: () => { isDirectory: boolean } | null }>
  } | null,
  getPathForFile: (file: File) => string
): DroppedItemFeature[] {
  if (dt === null) return []
  const out: DroppedItemFeature[] = []
  const items = dt.items
  for (let i = 0; i < dt.files.length; i += 1) {
    const file = dt.files[i]
    if (file === undefined) continue
    const path = getPathForFile(file)
    if (!path) continue
    const entry = items?.[i]?.webkitGetAsEntry?.() ?? null
    const isDir = entry?.isDirectory === true
    const dot = path.lastIndexOf('.')
    const slash = Math.max(path.lastIndexOf('/'), path.lastIndexOf('\\'))
    const ext = isDir || dot <= slash + 1 ? '' : path.slice(dot + 1).toLowerCase()
    out.push({ path, ext, isDir })
  }
  return out
}
