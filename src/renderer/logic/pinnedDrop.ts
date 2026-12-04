/**
 * 钉选落点（R3/R4/R5）的**纯辅助**：批量上限、批次 id、重名预告、结果文案。
 *
 * 为什么不塞进 `dropRoute.ts`：那个文件的职责只有一件事 —— "该走哪条路"（矩阵决策）。
 * 这个文件负责"走完之后对用户说什么"，两者的变更频率与测试形态都不同
 * （矩阵是逐格断言，文案是逐个分支断言），混在一起会让矩阵表被文案噪声埋掉。
 *
 * 与 `dropRoute.ts` 同样的纪律：**禁** import react / electron / node:fs / store，
 * 只依赖 `shared/` 与同目录的常量。所有函数都是纯的（时间、随机、IO 全部由调用方注入）。
 */

import type { FsCopyFailedItem, FsPlacedItem } from '../../shared/ipc'
import { previewExplorerName } from '../../shared/explorerName'
import { DROP_TEXT, fillDropText, PAYLOAD_ARCHIVE_EXTS, type DropTextKey } from './dropRoute'

/**
 * 单次 drop 的条目上限（500）—— 与 `fs:trashEntries` / `fs:compressEntries` 同口径。
 *
 * 为什么不放到 1000+：这条链路上每个条目都要一次 stat + 一次复制 + 可能一次改名，
 * 500 条已经够用户"整夹拖一批"，再往上单批耗时以分钟计，失败率与取消率都会上升；
 * 上限只是防御，超过时提示分批，不是产品能力边界。
 */
export const PINNED_DROP_MAX_ENTRIES = 500

/** 条目数是否超上限（超了由调用方提示分批，不发起 IPC） */
export function isOverPinnedDropLimit(count: number): boolean {
  return count > PINNED_DROP_MAX_ENTRIES
}

/** 批次 id 的合法形状（主进程侧也按它校验，挡注入；两处同正则） */
const BATCH_ID_RE = /^[0-9a-f-]{36}$/i

export function isValidPinnedDropBatchId(id: unknown): id is string {
  return typeof id === 'string' && BATCH_ID_RE.test(id)
}

/**
 * 生成批次 id（取消句柄 + 进度关联）。`uuid` 可注入 —— 单测不依赖全局 `crypto`。
 *
 * 为什么不在这里兜底生成"随机串"：形状必须能被主进程的正则接受，
 * 自己拼一个 `Math.random()` 出来的串会被 G 守卫拒掉，表现为"进度永远不动"。
 */
export function newPinnedDropBatchId(uuid: () => string = () => crypto.randomUUID()): string {
  return uuid()
}

/** 压缩包？只认扩展名（与 `PAYLOAD_ARCHIVE_EXTS` 同口径，不重复维护第二张表） */
export function isPinnedDropArchiveName(name: string): boolean {
  const at = name.lastIndexOf('.')
  if (at <= 0) return false
  return PAYLOAD_ARCHIVE_EXTS.includes(name.slice(at + 1).toLowerCase())
}

/**
 * 可解压清单（「已放入 xxx.zip。解压到当前文件夹？」的按钮数据）。
 *
 * 只挑**落位成功的文件**（目录不行、失败项不行）；顺序保持落位顺序，
 * 这样多条压缩包时先解压用户最先拖的那个。
 */
export function extractableArchives(placed: readonly FsPlacedItem[]): string[] {
  return placed.filter((p) => !p.isDir && isPinnedDropArchiveName(p.name)).map((p) => p.name)
}

/**
 * 重名预告：拖拽经过时就把"将存为 xxx (2).jpg"算出来（PRD §3.3 的确认文案）。
 *
 * ⚠️ 这只是**预告**，真实命名由主进程按当时的目录现状决定（拖拽过程中目录可能变化）。
 * 两者用的是同一个纯函数（`shared/explorerName.ts`），所以口径不会漂。
 */
export function suggestPinnedDropName(
  sourceName: string,
  taken: readonly string[]
): string {
  return previewExplorerName(sourceName, taken)
}

export interface PinnedDropSummaryInput {
  /** 目标目录显示名（R3 = pin 名，R4/R5 = 该层目录名） */
  dirName: string
  /**
   * 本次批次请求的模式。**必须显式传**：`placed[].modeFallback=false` 只表示
   * "没回退"，不能反推"是移动" —— 复制批次里它同样是 false。
   */
  mode: 'copy' | 'move'
  placed: readonly FsPlacedItem[]
  failed: readonly FsCopyFailedItem[]
  cancelled: boolean
  /** 源就在目标目录里、因此没做任何动作的条目数（PRD §3.5「同目录自投放」） */
  sameDir?: number
  /** 落位了但当前视图不展示（隐藏文件）的条目数（PRD §6.2 `result.hiddenPlaced`） */
  hidden?: number
}

/**
 * 结果文案（一条主文案 + 若干附加说明 + 可展开的逐项失败原因）。
 *
 * 文案本身**全部来自 `DROP_TEXT`**（`fillDropText` 填充占位符）：组件只负责摆位置，
 * 不许自己拼"已放入 N 项"这类句子 —— 否则下次改口径就要全仓库搜中文。
 *
 * 优先级（决定"主文案是哪一条"）：
 * 1. 什么都没落位但确实"无需动作"（同目录自投放）→ `result.sameDir`；
 * 2. 有落位 → 按 **移动/复制 × 有无改名** 选主文案；
 * 3. 结果条永远会把 `result.partial`（有失败）与 `result.movedFallback`（移动回退）
 *    作为**附加行**，不覆盖主文案 —— 用户最需要先看到的是"东西进来了多少"。
 */
export interface PinnedDropSummary {
  /** 主文案 key（组件如需埋点/测试用；展示直接用 `text`） */
  key: DropTextKey
  /** 已填充的中文单行 */
  text: string
  /** 附加说明行（每行一条，已填充） */
  extra: string[]
  /** 全部失败（阻断态）：组件应把它当错误条而不是成功条 */
  blocking: boolean
  /** 可解压的压缩包名（非空时结果条带「解压」按钮） */
  extractable: string[]
  /** 逐项失败原因（结果条"可展开"里的内容） */
  failedMessages: string[]
}

export function summarizePinnedDrop(input: PinnedDropSummaryInput): PinnedDropSummary {
  const { dirName, mode, placed, failed, cancelled } = input
  const sameDir = input.sameDir ?? 0
  const hidden = input.hidden ?? 0
  const ok = placed.length
  const fail = failed.length
  // 真的移走的（同盘 rename 成功）与"请求移动但回退成复制"的两拨要分开说：
  // 前者的源文件已经没了，后者还在 —— 一句话里混着说会让用户不敢删任何一边。
  const movedItems = mode === 'move' ? placed.filter((p) => !p.modeFallback) : []
  const copiedItems = mode === 'move' ? placed.filter((p) => p.modeFallback) : [...placed]
  const renamedMoved = movedItems.filter((p) => p.renamed).length
  const renamedCopied = copiedItems.filter((p) => p.renamed).length
  const fallbacks = mode === 'move' ? copiedItems.length : 0
  const extractable = extractableArchives(placed)
  const failedMessages = failed.map((f) => `${f.sourceName}：${f.message}`)

  // ① 一条都没落位、但也不是失败：用户拖的就是"目标目录里的文件"；或者"拖到一半取消了"
  if (ok === 0 && fail === 0) {
    const sameDirText =
      sameDir > 1 ? fillDropText('result.sameDirN', { n: sameDir }) : DROP_TEXT['result.sameDir']
    // 取消必须说出来：否则「什么都没发生」会被读成「文件已在该文件夹中」（结论完全不同）
    if (cancelled) {
      return {
        key: 'result.cancelledEmpty',
        text: DROP_TEXT['result.cancelledEmpty'],
        extra: sameDir > 0 ? [sameDirText] : [],
        blocking: false,
        extractable: [],
        failedMessages: []
      }
    }
    return {
      key: 'result.sameDir',
      // 多份同目录时带上条数（"文件已在该文件夹中"对 3 个文件说不清到底放没放）
      text: sameDirText,
      extra: [],
      blocking: false,
      extractable: [],
      failedMessages: []
    }
  }

  // ② 主文案：先看"有没有真的移走"，再看"有没有改名"
  let key: DropTextKey
  let text: string
  if (ok === 0) {
    // 全部失败：**不许出现「已放入 0 项」**（0 是结果、不是动作）。主文案直接说失败条数，
    // 下方也不再追加 `result.partial`（那句以"已放入 {ok} 项"开头，ok=0 时同样别扭）。
    key = 'result.failedOnly'
    text = fillDropText(key, { dirName, fail })
  } else if (movedItems.length > 0 && renamedMoved > 0) {
    key = 'result.movedRenamed'
    text = fillDropText(key, {
      n: movedItems.length,
      r: renamedMoved,
      finalName: lastName(movedItems, true)
    })
  } else if (movedItems.length > 0) {
    key = 'result.moved'
    text = fillDropText(key, { dirName, n: movedItems.length })
  } else if (copiedItems.length > 0 && renamedCopied > 0) {
    key = 'result.placedRenamed'
    text = fillDropText(key, {
      n: copiedItems.length,
      r: renamedCopied,
      finalName: lastName(copiedItems, true)
    })
  } else {
    key = 'result.placed'
    text = fillDropText(key, { dirName, n: copiedItems.length })
  }

  const extra: string[] = []
  if (fallbacks > 0) extra.push(fillDropText('result.movedFallback', { n: fallbacks }))
  // ok === 0 时主文案已是「N 项未能放入…」，再追加"已放入 0 项，N 项失败"就是同一句话说两遍
  if (fail > 0 && ok > 0) extra.push(fillDropText('result.partial', { ok, fail }))
  if (hidden > 0) extra.push(fillDropText('result.hiddenPlaced', { n: hidden }))
  if (cancelled) extra.push(ok > 0 ? fillDropText('result.cancelled', { n: ok }) : DROP_TEXT['result.cancelledEmpty'])
  if (sameDir > 0) {
    extra.push(sameDir > 1 ? fillDropText('result.sameDirN', { n: sameDir }) : DROP_TEXT['result.sameDir'])
  }

  return {
    key,
    text,
    extra,
    // 全失败 = 阻断态（PRD §3.3）：界面应给单行原因，而不是"已放入 0 项"这种成功语气
    blocking: ok === 0 && fail > 0,
    extractable,
    failedMessages
  }
}

/** 取"最后一条改名项"的落盘名（文案里只举一个例子，与 PRD §3.3 的措辞一致） */
function lastName(placed: readonly FsPlacedItem[], renamedOnly: boolean): string {
  for (let i = placed.length - 1; i >= 0; i -= 1) {
    const item = placed[i]!
    if (!renamedOnly || item.renamed) return item.name
  }
  return ''
}
