/// <reference lib="dom" />
// ↑ 经 tsconfig.node 编译，renderer 源码依赖 DOM 全局（window）
/**
 * 「一个操作只给一个反馈」回归测试（2026-12-03 用户实测两张气泡说同一件事）。
 *
 * ## 用户看到的现象
 * 粘贴成功后屏幕上并排两句「已粘贴 1 项」：一条普通提示气泡，一条撤销条
 * （后者还带「撤销 3s」按钮）。根因是**同一个操作走了两条反馈通道**。
 *
 * ## 本文件钉的三件事
 * 1. **粘贴**：有落位项（= 会出撤销条）时，气泡只补撤销条装不下的信息；一句都没有就**不发 notice**
 *    —— 判据函数 `pasteFollowUpText()`，配一条源码守卫（组件里不许再无条件 `setNotice(pasteSummaryText(...))`）。
 * 2. **拖拽归类**：`assignCategoryWithUndo` 走 `assignCategory(..., { silent: true })`，
 *    没有附加项时 `notice === null`，`pendingAssign`（撤销条）照样登记 —— 这条是**行为断言**，真跑 store。
 * 3. **不误伤**：非 silent 的 `assignCategory`（详情面板 / 待确认浮层等入口）必须照旧发提示。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import type { ModVaultApi } from '../src/preload/index'
import type { Asset } from '../src/shared/types'
import type { IndexBackup } from '../src/renderer/db'
import {
  pasteFollowUpText,
  pasteSummaryText
} from '../src/renderer/logic/pinnedClipboard'

// ── 边界桩（必须在 import store 之前就位） ──────────────────────────────────
const assignCategoryIpc = vi.fn<
  (p: { folder: string; category1: string; category2: string }) => Promise<{
    name: string
    folder: string
    relFolder: string
    category1: string
    category2: string
    renamed?: boolean
  }>
>()

;(globalThis as unknown as { window: { modvault: ModVaultApi } }).window = {
  modvault: {
    assignCategory: assignCategoryIpc,
    reportPluginSnapshot: vi.fn(),
    pruneThumbs: vi.fn(async () => 0),
    deleteThumb: vi.fn(),
    setSettings: vi.fn(),
    chooseLibrary: vi.fn(),
    migrateLayout: vi.fn()
  } as unknown as ModVaultApi
}

const { db } = await import('../src/renderer/db')
Object.defineProperty(db, 'assets', {
  value: {
    put: vi.fn(async (a: Asset) => a.id),
    bulkPut: vi.fn(async () => 0),
    bulkDelete: vi.fn(async () => 0),
    toArray: vi.fn(async () => []),
    where: vi.fn()
  },
  configurable: true
})
Object.defineProperty(db, 'backups', {
  value: {
    put: vi.fn(async (b: IndexBackup) => b.id),
    toArray: vi.fn(async () => []),
    bulkDelete: vi.fn(async () => 0)
  },
  configurable: true
})

const { useVault } = await import('../src/renderer/store')

const readSrc = (rel: string): string =>
  fs.readFileSync(new URL(`../${rel}`, import.meta.url), 'utf-8').replace(/\r\n/g, '\n')

function assetOf(over: Partial<Asset> = {}): Asset {
  return {
    id: 'a1',
    name: 'x',
    kind: 'model',
    folder: 'E:\\Lib\\模型\\A\\B\\x',
    relFolder: '模型/A/B/x',
    category1: 'A',
    category2: 'B',
    files: [],
    size: 1,
    tags: [],
    note: '',
    favorite: false,
    rating: 0,
    colorTag: null,
    dedupeKey: 'model:x',
    importedAt: 1,
    updatedAt: 1,
    thumbStatus: 'none',
    ...over
  } as unknown as Asset
}

beforeEach(() => {
  assignCategoryIpc.mockReset()
  useVault.setState({ assets: [], pendingAssign: null, notice: null, noticeLevel: 'info' })
})

// ── ② 拖拽归类：出撤销条时不再重复发 notice ────────────────────────────────

describe('拖拽归类：撤销条在场时 notice 不重复', () => {
  it('干净归类（无重名 / 无跳过 / 无失败）→ notice === null，撤销条照登记', async () => {
    useVault.setState({ assets: [assetOf()] })
    assignCategoryIpc.mockResolvedValue({
      name: 'x',
      folder: 'E:\\Lib\\模型\\C\\D\\x',
      relFolder: '模型/C/D/x',
      category1: 'C',
      category2: 'D'
    })

    const summary = await useVault.getState().assignCategoryWithUndo(['a1'], 'C', 'D')

    expect(summary.moved).toBe(1)
    // 撤销条自己写着「已归类 1 个到「C / D」」—— 气泡不能再写一遍
    expect(useVault.getState().pendingAssign?.moved).toBe(1)
    expect(useVault.getState().notice).toBeNull()
  })

  it('有重名改名 → 气泡只说这条（撤销条里没有），不重复"已归类"', async () => {
    useVault.setState({ assets: [assetOf()] })
    assignCategoryIpc.mockResolvedValue({
      name: 'x-2',
      folder: 'E:\\Lib\\模型\\C\\D\\x-2',
      relFolder: '模型/C/D/x-2',
      category1: 'C',
      category2: 'D',
      renamed: true
    })

    await useVault.getState().assignCategoryWithUndo(['a1'], 'C', 'D')

    const notice = useVault.getState().notice ?? ''
    expect(notice).toBe('1 个因目标重名自动改名')
    expect(notice).not.toContain('已归类')
    expect(notice).not.toContain('已移动')
  })

  it('不误伤：非 silent 的 assignCategory（其他入口）仍然发完整提示', async () => {
    useVault.setState({ assets: [assetOf()] })
    assignCategoryIpc.mockResolvedValue({
      name: 'x',
      folder: 'E:\\Lib\\模型\\C\\D\\x',
      relFolder: '模型/C/D/x',
      category1: 'C',
      category2: 'D'
    })

    await useVault.getState().assignCategory(['a1'], 'C', 'D')

    expect(useVault.getState().notice).toContain('已移动 1 个资产到「C / D」')
    // 这条路径没有撤销条，所以它必须说
    expect(useVault.getState().pendingAssign).toBeNull()
  })
})

// ── ① 粘贴：判据函数 + 接线守卫 ────────────────────────────────────────────

describe('粘贴：有撤销条时气泡只说撤销条装不下的部分', () => {
  const base = { placed: 1, failed: 0, sameDir: 0, cut: false, moved: 0, trashed: 0 }

  it('干净粘贴 → null（这句话撤销条已经说了）', () => {
    expect(pasteFollowUpText(base)).toBeNull()
  })

  it('判据函数永远不以「已粘贴 / 已移入」开头（那两句属于撤销条）', () => {
    const cases = [
      base,
      { ...base, placed: 2, sameDir: 1 },
      { ...base, placed: 2, failed: 1 },
      { ...base, placed: 1, cut: true, moved: 1 },
      { ...base, placed: 1, cut: true, trashed: 1 },
      { ...base, placed: 1, failed: 1, missing: 1 }
    ]
    for (const c of cases) {
      const t = pasteFollowUpText(c)
      if (t === null) continue
      expect(t.startsWith('已粘贴'), t).toBe(false)
      expect(t.startsWith('已移入'), t).toBe(false)
    }
  })

  it('撤销条里没有的信息必须留下：同目录 / 失败 / 源去向', () => {
    expect(pasteFollowUpText({ ...base, placed: 2, sameDir: 1 })).toBe('1 项已在该文件夹中')
    expect(pasteFollowUpText({ ...base, placed: 2, failed: 1 })).toBe('1 项失败')
    expect(pasteFollowUpText({ ...base, placed: 1, cut: true, moved: 1 })).toBe('源文件已移走')
    expect(pasteFollowUpText({ ...base, placed: 1, cut: true, trashed: 1 })).toBe('源文件已进回收站')
    expect(pasteFollowUpText({ ...base, placed: 1, failed: 1, missing: 1 })).toBe('1 项源文件已不存在')
  })

  it('一项都没落位（不会有撤销条）→ 照旧给完整结果', () => {
    expect(pasteFollowUpText({ ...base, placed: 0, sameDir: 1 })).toBe('1 项已在该文件夹中')
    expect(pasteFollowUpText({ ...base, placed: 0, failed: 1 })).toBe('1 项失败')
    // 与"完整版"一致（没有撤销条时才用完整版）
    expect(pasteFollowUpText({ ...base, placed: 0, failed: 1 })).toBe(
      pasteSummaryText({ ...base, placed: 0, failed: 1 })
    )
  })

  it('接线守卫：组件里不再无条件 setNotice(pasteSummaryText(...))', () => {
    const code = readSrc('src/renderer/components/home/PinnedFolderBrowser.tsx')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '')
    expect(code).toContain('pasteFollowUpText(summaryInput)')
    expect(code).toContain('if (followUp !== null)')
    // 老写法（不管有没有撤销条都发一句）必须消失
    expect(code).not.toContain('setNotice(\n        pasteSummaryText(')
    expect(code).not.toContain('pasteSummaryText,')
  })

  it('接线守卫：归类撤销条路径用 silent，且只在有附加项时补一句', () => {
    const code = readSrc('src/renderer/store.ts')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '')
    expect(code).toContain("assignCategory(ids, pair.category1, pair.category2, { silent: true })")
    expect(code).toContain('const followUp = assignFollowUpText(summary, pair.changed)')
    expect(code).toContain('if (opts?.silent !== true) set({ notice })')
  })
})
