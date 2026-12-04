/**
 * 钉选浏览器图标视图 **4 档尺寸**（2026-12-01 用户需求②：
 * 「希望提供超大、大、中、小 4 个选项，让用户选择视图」）。
 *
 * 两层都要钉：
 * 1. **写入链路**：`patchPinnedViewPrefs` 必须能把 `gridSize` 带进
 *    `Settings.pinnedViewPrefs`（复用既有防抖桥，不新开 settings 键）；
 * 2. **渲染接线**：4 档几何是四段**完整字面量** class（Tailwind 扫描不到拼接串）、
 *    `md` 必须逐像素等于改造前的 112px 一档、控件只在图标视图出现、
 *    且不许顺手改全库网格的 `gridDensity`。
 */
import { beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { DEFAULT_SETTINGS, type Settings } from '../src/shared/types'
import { useVault } from '../src/renderer/store'
import {
  flushPinnedViewPrefs,
  patchPinnedViewPrefs
} from '../src/renderer/logic/pinnedViewPrefs'

const read = (rel: string): string =>
  fs.readFileSync(path.join(process.cwd(), rel), 'utf8').replace(/\r\n/g, '\n')

/** 记录真正"落盘"的内容（node 环境没有 IPC，只验写入意图） */
let written: Array<Partial<Settings>> = []

function seed(settings: Partial<Settings> = {}): void {
  useVault.setState({
    settings: { ...DEFAULT_SETTINGS, pinnedViewPrefs: {}, ...settings } as Settings,
    saveSettings: async (patch: Partial<Settings>): Promise<void> => {
      written.push(patch)
    }
  })
}

const prefsOf = (pinId: string) => useVault.getState().settings?.pinnedViewPrefs?.[pinId]

describe('patchPinnedViewPrefs 能写入 gridSize（复用既有防抖桥）', () => {
  beforeEach(() => {
    written = []
    seed()
  })

  it('选「超大」→ 乐观更新立即生效，flush 后进 settings.pinnedViewPrefs', () => {
    patchPinnedViewPrefs('pin-1', { view: 'grid', gridSize: 'xl' })
    // 乐观更新：不等 300ms 防抖，store 里立刻就是新档（界面不能等 IPC 往返）
    expect(prefsOf('pin-1')).toEqual({
      view: 'grid',
      sortKey: 'name',
      sortDir: 'asc',
      gridSize: 'xl'
    })
    flushPinnedViewPrefs()
    expect(written).toHaveLength(1)
    expect(written[0]?.pinnedViewPrefs?.['pin-1']?.gridSize).toBe('xl')
    expect(written[0]?.pinnedViewPrefs?.['pin-1']?.view).toBe('grid')
  })

  it('4 档逐个写入都留得住（不被归一化误判成 md）', () => {
    for (const size of ['xl', 'lg', 'md', 'sm'] as const) {
      written = []
      seed()
      patchPinnedViewPrefs('pin-1', { gridSize: size })
      flushPinnedViewPrefs()
      expect(prefsOf('pin-1')?.gridSize).toBe(size)
      expect(written[0]?.pinnedViewPrefs?.['pin-1']?.gridSize).toBe(size)
    }
  })

  it('切视图不会把已选的尺寸冲掉（patch 合并，不是整条覆盖）', () => {
    patchPinnedViewPrefs('pin-1', { view: 'grid', gridSize: 'lg' })
    flushPinnedViewPrefs()
    patchPinnedViewPrefs('pin-1', { view: 'list' })
    flushPinnedViewPrefs()
    expect(prefsOf('pin-1')).toEqual({
      view: 'list',
      sortKey: 'name',
      sortDir: 'asc',
      gridSize: 'lg'
    })
  })

  it('两个 pin 各自记各自的档位（按 pin 记忆，不串味）', () => {
    patchPinnedViewPrefs('pin-a', { gridSize: 'xl' })
    patchPinnedViewPrefs('pin-b', { gridSize: 'sm' })
    flushPinnedViewPrefs()
    expect(prefsOf('pin-a')?.gridSize).toBe('xl')
    expect(prefsOf('pin-b')?.gridSize).toBe('sm')
  })
})

describe('组件接线守卫：4 档几何 / md 逐像素不变 / 只在图标视图出现', () => {
  const browserSrc = read('src/renderer/components/home/PinnedFolderBrowser.tsx')

  it('md 档 = 改造前的 112px 一档（列宽 / 间距 / 磁贴 / 图标尺寸全对齐）', () => {
    // 这四条任何一条变了，老用户升级后的界面就会位移（默认档就是 md）
    expect(browserSrc).toContain(
      "cols: 'grid-cols-[repeat(auto-fill,minmax(112px,1fr))] gap-x-4 gap-y-3'"
    )
    expect(browserSrc).toContain("tile: 'h-14 w-14'")
    expect(browserSrc).toContain('icon: 24')
    // 改造前的整段硬编码容器串必须彻底消失（否则档位等于没接上）
    expect(browserSrc).not.toContain(
      'grid min-h-full grid-cols-[repeat(auto-fill,minmax(112px,1fr))] content-start gap-x-4 gap-y-3 p-4'
    )
  })

  it('4 档齐备且都是完整字面量（Tailwind 扫得到）', () => {
    for (const literal of [
      'grid-cols-[repeat(auto-fill,minmax(160px,1fr))]',
      'grid-cols-[repeat(auto-fill,minmax(136px,1fr))]',
      'grid-cols-[repeat(auto-fill,minmax(112px,1fr))]',
      'grid-cols-[repeat(auto-fill,minmax(88px,1fr))]'
    ]) {
      expect(browserSrc).toContain(literal)
    }
    // 档位表必须是四个键齐全的记录，不能漏一档（漏了 = 该档渲染 undefined）
    expect(browserSrc).toMatch(/PINNED_GRID_METRICS[\s\S]{0,900}?xl:/)
    expect(browserSrc).toMatch(/PINNED_GRID_METRICS[\s\S]{0,900}?sm:/)
  })

  it('尺寸控件只在 view === \'grid\' 时出现（列表视图没有密度语义）', () => {
    expect(browserSrc).toContain('{prefs.view === \'grid\' ? (')
    expect(browserSrc).toContain("title=\"图标大小\"")
  })

  it('不碰全库网格密度（两个设置各管各的）', () => {
    expect(browserSrc).not.toContain('gridDensity')
    expect(browserSrc).not.toContain('saveSettings({ gridDensity')
  })

  it('持久化仍走 patchPinnedViewPrefs（不新开 settings 键）', () => {
    expect(browserSrc).toContain('patchPinnedViewPrefs')
    expect(browserSrc).toContain("gridSize: size")
  })
})
