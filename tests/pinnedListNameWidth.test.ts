/**
 * 钉选浏览器 **列表名称列宽**（2026-12-01 用户需求：列宽可拖、双击复位、跨重启记住）。
 *
 * 四层都要钉：
 * 1. `clampPinnedListNameWidth` 的取值真值表（220–900 / 非数字回落 360）；
 * 2. 主进程 `SettingsSchema` + `normalizeSettings` 的**单项降级**——一个脏列宽
 *    绝不能让整份 settings.json 回默认（否则 `libraryDir` 一起丢、库会"消失"，
 *    本项目在 gridDensity / trashRetention 上踩过这个坑）；
 * 3. 渲染层写入桥真的把值写进 `Settings.pinnedListNameWidth`；
 * 4. 接线守卫：表头与数据行**共用同一个 CSS 变量**（这类改动最容易表头动了行没动）。
 */
import { beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import {
  clampPinnedListNameWidth,
  DEFAULT_PINNED_LIST_NAME_WIDTH,
  MAX_PINNED_LIST_NAME_WIDTH,
  MIN_PINNED_LIST_NAME_WIDTH
} from '../src/shared/listNameWidth'
import { DEFAULT_SETTINGS, type Settings } from '../src/shared/types'
import { migrateSettings, normalizeSettings, SettingsSchema } from '../src/main/settings'
import { useVault } from '../src/renderer/store'
import {
  flushPinnedListNameWidth,
  patchPinnedListNameWidth
} from '../src/renderer/logic/listNameWidth'

const LIB = 'E:\\ModVault\\Library'

const read = (rel: string): string =>
  fs.readFileSync(path.join(process.cwd(), rel), 'utf8').replace(/\r\n/g, '\n')

describe('clampPinnedListNameWidth（唯一 clamp 入口）', () => {
  it('默认值就是 360，且落在 320–420 的开工口径里', () => {
    expect(DEFAULT_PINNED_LIST_NAME_WIDTH).toBe(360)
    expect(DEFAULT_PINNED_LIST_NAME_WIDTH).toBeGreaterThanOrEqual(320)
    expect(DEFAULT_PINNED_LIST_NAME_WIDTH).toBeLessThanOrEqual(420)
  })

  it('合法数字原样保留（取整）', () => {
    expect(clampPinnedListNameWidth(360)).toBe(360)
    expect(clampPinnedListNameWidth(220)).toBe(220)
    expect(clampPinnedListNameWidth(900)).toBe(900)
    expect(clampPinnedListNameWidth(437.4)).toBe(437)
  })

  it('超界夹到边界（用户拖出来的最接近意图值）', () => {
    expect(clampPinnedListNameWidth(10)).toBe(MIN_PINNED_LIST_NAME_WIDTH)
    expect(clampPinnedListNameWidth(0)).toBe(MIN_PINNED_LIST_NAME_WIDTH)
    expect(clampPinnedListNameWidth(-500)).toBe(MIN_PINNED_LIST_NAME_WIDTH)
    expect(clampPinnedListNameWidth(5000)).toBe(MAX_PINNED_LIST_NAME_WIDTH)
  })

  it('非数字 / 缺失 → 360（不猜、不隐式转换）', () => {
    for (const dirty of [
      undefined,
      null,
      '400',
      '',
      '  360  ',
      Number.NaN,
      Number.POSITIVE_INFINITY,
      Number.NEGATIVE_INFINITY,
      {},
      [],
      true,
      () => 400
    ]) {
      expect(clampPinnedListNameWidth(dirty)).toBe(DEFAULT_PINNED_LIST_NAME_WIDTH)
    }
  })
})

describe('Settings 单项降级：脏列宽不拖垮整份设置', () => {
  it('字符串列宽 → 360，libraryDir 与其它字段保持', () => {
    const parsed = SettingsSchema.safeParse({ libraryDir: LIB, pinnedListNameWidth: '460' })
    expect(parsed.success).toBe(true)
    if (!parsed.success) return
    const s = migrateSettings(parsed.data)
    expect(s.libraryDir).toBe(LIB)
    expect(s.pinnedListNameWidth).toBe(360)
  })

  it('超界列宽在写档路径被夹回 220–900', () => {
    const low = normalizeSettings({
      libraryDir: LIB,
      pinnedListNameWidth: 40
    } as unknown as Parameters<typeof normalizeSettings>[0])
    expect(low.pinnedListNameWidth).toBe(220)
    const high = normalizeSettings({
      libraryDir: LIB,
      pinnedListNameWidth: 4000
    } as unknown as Parameters<typeof normalizeSettings>[0])
    expect(high.pinnedListNameWidth).toBe(900)
  })

  it('缺键（老版本 settings）→ 360，升级零迁移', () => {
    expect(normalizeSettings({ libraryDir: LIB }).pinnedListNameWidth).toBe(360)
    expect(DEFAULT_SETTINGS.pinnedListNameWidth).toBe(360)
  })

  it('合法值在这两条路径上都不被改写', () => {
    const parsed = SettingsSchema.safeParse({ libraryDir: LIB, pinnedListNameWidth: 512 })
    expect(parsed.success).toBe(true)
    if (!parsed.success) return
    expect(migrateSettings(parsed.data).pinnedListNameWidth).toBe(512)
  })
})

describe('patchPinnedListNameWidth（乐观更新 + 防抖落盘）', () => {
  let written: Array<Partial<Settings>> = []

  beforeEach(() => {
    written = []
    useVault.setState({
      settings: { ...DEFAULT_SETTINGS } as Settings,
      saveSettings: async (patch: Partial<Settings>): Promise<void> => {
        written.push(patch)
      }
    })
  })

  it('写入立即反映到 store，flush 后进 saveSettings', () => {
    patchPinnedListNameWidth(480)
    expect(useVault.getState().settings?.pinnedListNameWidth).toBe(480)
    flushPinnedListNameWidth()
    expect(written).toHaveLength(1)
    expect(written[0]?.pinnedListNameWidth).toBe(480)
  })

  it('脏值进来也先被 clamp（守住"主进程之外还有一层"）', () => {
    patchPinnedListNameWidth(99999)
    expect(useVault.getState().settings?.pinnedListNameWidth).toBe(900)
    flushPinnedListNameWidth()
    expect(written[0]?.pinnedListNameWidth).toBe(900)
  })

  it('连续拖动只落盘最后一次（300ms 防抖）', () => {
    patchPinnedListNameWidth(300)
    patchPinnedListNameWidth(340)
    patchPinnedListNameWidth(420)
    flushPinnedListNameWidth()
    expect(written).toHaveLength(1)
    expect(written[0]?.pinnedListNameWidth).toBe(420)
  })
})

describe('组件接线守卫：表头 / 行共用同一个列宽变量', () => {
  const browserSrc = read('src/renderer/components/home/PinnedFolderBrowser.tsx')

  it('宽度只由一个 CSS 变量提供，且表头与数据行都读它', () => {
    // 变量定义（容器 style）——唯一一处
    expect(browserSrc).toContain("'--pl-name-w': `${nameWidth}px`")
    // 表头名称列 + 数据行名称列 + 新建文件夹行，都必须用 var(--pl-name-w)
    const uses = browserSrc.match(/width: 'var\(--pl-name-w\)', flex: 'none'/g) ?? []
    expect(uses).toHaveLength(3)
    // 名称列不许再回到 flex-1（那就是"右三列被顶到最右"的老 bug）
    expect(browserSrc).not.toContain('className="min-w-0 flex-1 justify-start"')
  })

  it('拖动把手：不占布局宽度（绝对定位）、带 col-resize、双击复位', () => {
    expect(browserSrc).toContain('cursor-col-resize')
    expect(browserSrc).toContain('absolute -right-[3px]')
    expect(browserSrc).toContain('onDoubleClick={resetNameWidth}')
    // 拖动不能顺手触发列头排序点击
    expect(browserSrc).toContain('onClick={(e) => e.stopPropagation()}')
  })

  it('滚动条出现时不抖列宽（列表视图用 scrollbar-gutter: stable）', () => {
    expect(browserSrc).toContain("scrollbarGutter: 'stable'")
    expect(browserSrc).toContain("prefs.view === 'list' ? { scrollbarGutter: 'stable' }")
  })

  it('列宽是顶层独立键，不混进按 pin 存的 pinnedViewPrefs', () => {
    expect(browserSrc).toContain('patchPinnedListNameWidth')
    expect(browserSrc).toContain('settings?.pinnedListNameWidth')
    expect(browserSrc).not.toContain('gridDensity')
  })
})
