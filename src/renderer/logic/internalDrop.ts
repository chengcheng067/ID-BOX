/**
 * 钉选目录浏览器 · **应用内拖动的落点仲裁**（纯函数，docs/69 §1.2）。
 *
 * 一句话：拖起来的条目落在哪里，由本文件说了算；组件只负责把 DOM 信息
 * （`closest('[data-pin-entry]')` 的名字 / isDir、指针在条目上半还是下半）解析出来喂进来。
 *
 * 为什么单独一个文件而不是往 `logic/dropRoute.ts` 的 `decideDrop` 里加分支（取舍 D3）：
 * `decideDrop` 是**外部拖入**的产品契约矩阵（docs/65 §0.1，70 格表驱动测试钉着），
 * 内拖的输入域完全不同（源 = 本目录条目、目标 = 同层位置或子夹），混进去会污染矩阵表。
 * 但**执行**仍复用同一批 IPC：`fs:copyIntoPin`（外部 → 钉选）与
 * `fs:moveEntriesInPin`（钉选内移动，新增）。
 *
 * 为什么用 HTML5 `draggable` 而不是 pointer 自绘（取舍 D2）：HTML5 拖拽与全窗分派器的
 * `data-drop-zone` / `closest()` 机制天然兼容；自绘要重做命中测试与跨进程语义，成本高一个量级。
 *
 * ⚠️ 防崩溃铁律（docs/69 §8.1 + `dragOut.ts` 文件头）：本模块服务的**条目本体**内拖
 * 保留 HTML5 会话，`onDragStart` 里**绝不**调 `beginSystemDrag`、**绝不** `preventDefault`；
 * 拖出到外部软件走**另一个 DOM 元素**（抓手）+ 另一个 IPC 通道（`drag:startPin`）。
 * 同一元素挂两种语义会让 `DoDragDrop` 重入，Windows 原生崩溃。
 *
 * ⚠️ 纪律：与 `dropRoute.ts` 同款 —— 禁 import react / electron / node:fs / store；
 * 所有 DOM 读取由组件做，纯函数只吃解析结果，node 环境可测。
 */

/**
 * 内拖落点的三种语义。
 *
 * - `into-dir`：拖到**目录条目**上 = 移进那个子文件夹（等价 docs/65 的 R5，但源是本目录条目）；
 * - `reorder`：拖到两个条目之间（列表）/ 某格子前后（图标）= 改顺序；
 * - `none`：拖到空白 / 自己 / 非法位置 = 什么都不做（**不是**"放这一层"，源本来就在这层）。
 */
export type InternalDropIntent =
  | { kind: 'into-dir'; targetName: string; targetIsDir: true }
  /** `insertBeforeName === null` = 追加到末尾（拖到最后一个条目下半部、或列表尾部空隙） */
  | { kind: 'reorder'; insertBeforeName: string | null }
  | { kind: 'none' }

/** 内拖的源（`dragstart` 时记下） */
export interface InternalDragSource {
  /**
   * 被拖起的条目名集合。多选拖其中一项 = 整个选中集（用户拍板 1b）；
   * 单选拖 = 单元素数组。
   */
  readonly names: readonly string[]
  /** 源所在目录的 `dirRel`（相对钉选根，`''` = 根） */
  readonly dirRel: string
}

/** `applyReorder` 的可选上下文（U5 吸附 + 目录组/文件组分组用） */
export interface ReorderContext {
  /**
   * 分组表：条目名 → 是不是目录。
   *
   * 给了就按组吸附（U5 / 取舍 D12：目录组与文件组各自内部排序，目录恒在文件前）；
   * 不给 = 纯按数组顺序重排（老行为）。
   */
  readonly isDir?: ReadonlyMap<string, boolean> | Readonly<Record<string, boolean>>
}

/** 查分组表里的某个名字；缺表 / 缺键 → `undefined`（= 分组未知，按文件处理） */
function lookupIsDir(
  isDir: ReorderContext['isDir'] | undefined,
  name: string
): boolean | undefined {
  if (!isDir) return undefined
  if (isDir instanceof Map) return (isDir as ReadonlyMap<string, boolean>).get(name)
  const record = (isDir as Readonly<Record<string, boolean>>)[name]
  return typeof record === 'boolean' ? record : undefined
}

/** `isDir` 表存在且非空 → 需要按组吸附（U5） */
function hasGroups(ctx: ReorderContext | undefined): boolean {
  if (!ctx || ctx.isDir === undefined) return false
  if (ctx.isDir instanceof Map) return ctx.isDir.size > 0
  return Object.keys(ctx.isDir).length > 0
}

/**
 * **保留哨兵锚点**：`reorder` 意图的 `insertBeforeName` 用 `'__group:dir'` /
 * `'__group:file'` 表示"吸附到目录组末尾 / 文件组开头"（U5，取舍 D12）。
 *
 * 为什么用哨兵而不是条目名：源可能是本组**唯一**条目（没有别的名字可当锚点），
 * 而组边界本质是一个**下标**；哨兵让 `applyReorder` 自己去摘掉移动项后算下标，
 * 语义无歧义。条目名带 `'__group:'` 前缀在 Windows 上合法（`validateEntryName` 不拒），
 * 所以 `applyReorder` 只在**给了 `ctx.isDir`** 时才认这个哨兵，没给分组表时
 * 它就是个普通名字（查不到锚点 → 追加末尾，安全退化）。
 */
const GROUP_ANCHOR_DIR = '__group:dir'
const GROUP_ANCHOR_FILE = '__group:file'

/** 该字符串是否是组哨兵锚点 */
export function isGroupAnchor(name: string | null): boolean {
  return name === GROUP_ANCHOR_DIR || name === GROUP_ANCHOR_FILE
}

/**
 * 仲裁：根据 `dragover` 命中的条目判定意图。
 *
 * 输入是**已解析的 DOM 信息**（不碰全局，可单测）：
 * - `overEntryName`：`closest('[data-pin-entry]')` 的 `data-name`（`null` = 不在条目上）；
 * - `overEntryIsDir`：该条目的 isDir；
 * - `source`：本次拖拽的源（`dragstart` 记下的 `InternalDragSource`）；
 * - `pointerZone`：列表视图 = 指针在目标条目矩形的上半/下半；图标视图恒传 `'center'`
 *   （格子网格没有"条目之间"的明确空隙，拖到某格子 = 插到它前面，设计 §1.5 风险⑦）；
 * - `insertAfterName`：规则 4 `'bottom'` 分支要用的「目标的下一个条目名」
 *   （组件按当前渲染顺序查好传进来；列表末尾传 `null`）。
 *
 * **5 条规则**（逐条可测，表驱动见 `tests/internalDrop.test.ts`）：
 *
 * 1. `overEntryName === null` → `none`（空白处不改序、不移动）。
 * 2. 目标 ∈ `source.names` → `none`（拖到自己身上；多选时目标在选中集里也算"自己"，
 *    设计 §1.5 风险④据此判定"拖目录进自己的子目录"不可能发生 —— 同层目录互为兄弟）。
 * 3. `overEntryIsDir === true` 且目标 ∉ `source.names` → `into-dir`。
 *    **无需防环守卫**：子孙目录不在当前层列表里，天然无环；但主进程
 *    `fs:moveEntriesInPin` 仍做"目标不在源集合内"的 fail-closed 校验。
 * 4. `overEntryIsDir === false` → `reorder`：`'top'` / `'center'` → 插到**目标之前**；
 *    `'bottom'` → 插到**目标的下一个条目之前**（`insertAfterName`，末尾为 `null`）。
 *    给了 `ctx.isDir` 时执行 **U5 吸附**：源与目标**不同组**时忽略目标锚点，
 *    改为吸附到**源所属组自己的边界** —— 源是目录 → 目录组末尾；源是文件 → 文件组开头。
 *    ⚠️ 锚点用 `{ __group: 'dir' | 'file' }` 这个**保留哨兵**表达（见 `GROUP_ANCHOR`），
 *    因为 `reorder` 意图对外只有一个 `insertBeforeName: string | null`（设计 §1.2 的
 *    契约形状），而组边界是"下标"不是"条目名"（源可能是本组唯一条目，没有名字可当锚点）。
 *    组件把 `insertBeforeName` 原样交给 `applyReorder` 即可，不需要理解分组。
 * 5. 多选 `reorder`：把整个 `source.names`（按当前渲染顺序）从原位置摘出，整体插到
 *    `insertBeforeName` 之前；执行时调同文件导出的 `applyReorder`（规则 5 的落地）。
 */
export function decideInternalDrop(input: {
  overEntryName: string | null
  overEntryIsDir: boolean
  source: InternalDragSource
  /** 列表视图：指针在目标条目上半还是下半（图标视图恒传 `'center'`） */
  pointerZone?: 'top' | 'bottom' | 'center'
  /** 规则 4 `'bottom'` 分支的「目标下一个条目名」（末尾 = `null` / 不传） */
  insertAfterName?: string | null
  /** U5 吸附用的分组上下文（不给 = 不吸附） */
  ctx?: ReorderContext
}): InternalDropIntent {
  const { overEntryName, overEntryIsDir, source, insertAfterName = null, ctx } = input
  const pointerZone = input.pointerZone ?? 'top'

  // 规则 1：不在任何条目上 = 什么都不做
  if (!overEntryName) return { kind: 'none' }

  // 源非法（空选中集）→ fail-closed，什么都不做（不把"没有源"当成拖到空白）
  const names = Array.isArray(source.names) ? source.names : []
  if (names.length === 0) return { kind: 'none' }

  // 规则 2：目标是本次拖拽的源之一 = 拖到自己身上
  if (names.includes(overEntryName)) return { kind: 'none' }

  // 规则 3：目标是目录（且不是自己）= 移进那个子文件夹
  if (overEntryIsDir === true) {
    return { kind: 'into-dir', targetName: overEntryName, targetIsDir: true }
  }

  // 规则 4：目标是文件 = 改顺序
  // 锚点：`'bottom'` → 目标之后；`'top'` / `'center'` → 目标之前
  const rawAnchor = pointerZone === 'bottom' ? insertAfterName : overEntryName

  if (!hasGroups(ctx)) {
    return { kind: 'reorder', insertBeforeName: rawAnchor ?? null }
  }

  // U5 吸附：源与目标不同组 → 忽略目标锚点，吸附到源所属组自己的边界
  const sourceIsDir = lookupIsDir(ctx?.isDir, names[0] ?? '') === true
  const targetIsDir = lookupIsDir(ctx?.isDir, overEntryName) === true
  if (sourceIsDir !== targetIsDir) {
    // 源是目录 → 目录组末尾；源是文件 → 文件组开头（U5：吸附到本组，不跨组）
    return { kind: 'reorder', insertBeforeName: sourceIsDir ? GROUP_ANCHOR_DIR : GROUP_ANCHOR_FILE }
  }

  return { kind: 'reorder', insertBeforeName: rawAnchor ?? null }
}

/**
 * 规则 5 的执行：纯函数算出新的渲染顺序（名字数组）。**不修改入参**，永不抛错。
 *
 * - 把 `movedNames` 里存在于 `currentOrder` 的名字**全部**摘出，其余条目保持相对顺序；
 * - `insertBeforeName === null`（或它已不在剩余序列里）→ 追加到**末尾**；
 * - `insertBeforeName` 本身也在 `movedNames` 里 → 它已被摘出，同样追加到末尾
 *   （拖到自己身上的下游退化，不抛错）；
 * - `movedNames` 为空 / 全不在 `currentOrder` 里 → 原样返回副本（无副作用，
 *   组件据此可跳过写盘）；
 * - `insertBeforeName` 是**组哨兵**（`'__group:dir'` / `'__group:file'`，见 `isGroupAnchor`）
 *   且给了 `ctx.isDir` → 解析成组边界下标（目录组末尾 / 文件组开头）；
 *   没给分组表时哨兵当普通名字处理（查不到 → 追加末尾，安全退化）；
 * - `ctx.isDir` 给了且锚点跨组 → **收回源所属组的边界**（U5 / 取舍 D12）。
 *
 * ⚠️ 「目录恒在文件前」这条铁律**不**在这里维护 —— 渲染顺序由
 * `renderer/logic/pinnedBrowser.ts` 的 `applyCustomOrder` 保证（目录组永远排在文件组之前）。
 * 本函数只管"锚点位置"，且在给了分组表时保证**锚点不跨组**。
 */
export function applyReorder(
  currentOrder: readonly string[],
  movedNames: readonly string[],
  insertBeforeName: string | null,
  ctx?: ReorderContext
): string[] {
  const current = Array.isArray(currentOrder) ? currentOrder : []
  const moved = Array.isArray(movedNames) ? movedNames : []
  if (current.length === 0) return []

  const movedSet = new Set(moved)
  const base = current.filter((name) => !movedSet.has(name))

  // 没有实际要移动的东西 → 原样副本（组件据此跳过 settings 写盘，避免写放大）
  if (moved.length === 0 || base.length === current.length) return [...current]

  const moving = moved
    .filter((name) => current.includes(name))
    .sort((a, b) => current.indexOf(a) - current.indexOf(b))

  // 组哨兵锚点（U5）：直接解析成组边界下标，跳过"查名字下标"这一步
  if (isGroupAnchor(insertBeforeName) && hasGroups(ctx)) {
    const wantDir = insertBeforeName === GROUP_ANCHOR_DIR
    const insertAt = groupBoundaryIndex(base, ctx?.isDir, wantDir)
    return [...base.slice(0, insertAt), ...moving, ...base.slice(insertAt)]
  }

  // 锚点必须还在 base 里（= 它不是被移动项之一）才有效
  let anchorIndex = insertBeforeName !== null && insertBeforeName !== undefined
    ? base.indexOf(insertBeforeName)
    : -1

  // U5 吸附：锚点跨组时收回源所属组的边界
  if (anchorIndex >= 0 && hasGroups(ctx)) {
    const isDir = ctx?.isDir
    const movingIsDir = lookupIsDir(isDir, moving[0] ?? '') === true
    const anchorIsDir = lookupIsDir(isDir, insertBeforeName as string) === true
    if (movingIsDir !== anchorIsDir) {
      anchorIndex = groupBoundaryIndex(base, isDir, movingIsDir)
    }
  }

  const insertAt = anchorIndex >= 0 ? anchorIndex : base.length
  return [...base.slice(0, insertAt), ...moving, ...base.slice(insertAt)]
}

/**
 * 组边界下标（`base` 已摘掉移动项）：
 * - `wantDir === true`（源是目录）→ 目录组的**末尾**位置 = 第一个非目录的下标；
 * - `wantDir === false`（源是文件）→ 文件组的**开头**位置 = 最后一个目录之后的下标。
 *
 * 在"目录恒在前"的序列里两者是同一个数，但分别计算可以在序列被打乱时也算对
 * （例如 `customOrder` 里混着目录文件，`applyCustomOrder` 之前）。
 */
function groupBoundaryIndex(
  names: readonly string[],
  isDir: ReorderContext['isDir'],
  wantDir: boolean
): number {
  const dirOf = (name: string): boolean => lookupIsDir(isDir, name) === true
  if (wantDir) {
    for (let i = 0; i < names.length; i += 1) {
      if (!dirOf(names[i])) return i
    }
    return names.length
  }
  let last = -1
  for (let i = 0; i < names.length; i += 1) {
    if (dirOf(names[i])) last = i
  }
  return last + 1
}