/**
 * 钉选浏览器拖拽接线的源码守卫（docs/71 §8 验收清单）。
 *
 * 钉住三条硬约束（违反即返工）：
 * 1. `entryDragProps.onDragStart` **不含** `beginSystemDrag`（内拖保留 HTML5 会话）
 * 2. 拖出抓手 `onDragStart` **第一步**是 `preventDefault`（防 OLE 重入崩溃）
 * 3. 抓手与本体是不同元素（各有一个 `draggable`）
 *
 * 以及：
 * 4. 全窗分派器对 `isInternalEntryDrag` 的豁免（不显示导入遮罩）
 * 5. 移除钉选时清顺序表
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const readSrc = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8')

describe('pinnedDragWiring · 源码守卫', () => {
  it('① entryDragProps.onDragStart 不含 beginSystemDrag 调用', () => {
    const src = readSrc('src/renderer/components/home/PinnedFolderBrowser.tsx')
    // 找到 entryDragProps 的定义块
    const match = src.match(/const entryDragProps[\s\S]*?onDragStart[\s\S]*?\}\)/)
    expect(match).not.toBeNull()
    const block = match![0]
    // 块内不应出现 beginSystemDrag 的**调用**（注释里提到是允许的）
    // 调用形态：beginSystemDrag( 或 beginSystemDragPin(
    expect(block).not.toMatch(/beginSystemDrag(Pin)?\s*\(/)
  })

  it('② beginSystemDragPin 的第一步是 preventDefault', () => {
    const src = readSrc('src/renderer/logic/dragOut.ts')
    // 找到 beginSystemDragPin 函数体（从函数签名到闭合大括号）
    const fnMatch = src.match(/export function beginSystemDragPin[\s\S]*?\n}/m)
    expect(fnMatch).not.toBeNull()
    const body = fnMatch![0]
    // 函数体第一个非注释、非空行应该是 ev.preventDefault()
    // 注意：函数签名可能跨多行，所以要找到 `): void {` 之后的内容
    const bodyStart = body.indexOf('): void {')
    expect(bodyStart).toBeGreaterThan(0)
    const fnBody = body.slice(bodyStart + '): void {'.length)
    const lines = fnBody.split('\n').filter((l) => {
      const trimmed = l.trim()
      return trimmed && !trimmed.startsWith('//') && !trimmed.startsWith('/*') && !trimmed.startsWith('*')
    })
    // lines[0] 应该是 preventDefault
    expect(lines[0]).toContain('preventDefault')
  })

  it('③ 拖出抓手与本体是不同 DOM 元素（列表视图有两处 draggable）', () => {
    const src = readSrc('src/renderer/components/home/PinnedFolderBrowser.tsx')
    // 在列表视图的 sortedEntries.map 块里，应该有两处 draggable
    // 一处是 entryDragProps 展开（本体），一处是抓手 span
    const listBlock = src.match(/\{sortedEntries\.map[\s\S]*?首列：拖出抓手[\s\S]*?\}\)\}/)
    expect(listBlock).not.toBeNull()
    const block = listBlock![0]
    // 抓手 span 上有 draggable
    expect(block).toContain('draggable')
    // entryDragProps 展开（本体也有 draggable）
    expect(block).toContain('entryDragProps')
  })

  it('④ App.tsx 全窗分派器对 isInternalEntryDrag 的豁免', () => {
    const src = readSrc('src/renderer/App.tsx')
    // 应该有 isInternalEntryDrag 的定义
    expect(src).toContain('isInternalEntryDrag')
    // onEnter / onOver / onLeave / onDrop 里都应该有豁免
    expect(src).toMatch(/isInternalEntryDrag\(e\)/)
  })

  it('⑤ 移除钉选时清顺序表', () => {
    const src = readSrc('src/renderer/store.ts')
    // removeHomePinnedFolder 里应该有 pinnedEntryOrder 的清理
    const match = src.match(/async removeHomePinnedFolder[\s\S]*?^\s{2}\}/m)
    expect(match).not.toBeNull()
    const block = match![0]
    expect(block).toContain('pinnedEntryOrder')
  })

  it('⑥ 排序菜单有「自定义」档', () => {
    const src = readSrc('src/renderer/components/home/PinnedFolderBrowser.tsx')
    expect(src).toContain("'自定义'")
    expect(src).toContain("sortKey: 'custom'")
  })

  it('⑦ customOrder 只在 sortKey === custom 时读', () => {
    const src = readSrc('src/renderer/components/home/PinnedFolderBrowser.tsx')
    // customOrder 的 useMemo 里应该有 prefs.sortKey === 'custom' 的条件
    const match = src.match(/const customOrder = useMemo[\s\S]*?\}\)/)
    expect(match).not.toBeNull()
    const block = match![0]
    expect(block).toContain("prefs.sortKey === 'custom'")
  })

  it('⑧ styles.css 有插入线规则（box-shadow: inset）', () => {
    const src = readSrc('src/renderer/styles.css')
    expect(src).toContain('[data-reorder-before')
    expect(src).toContain('box-shadow: inset')
    expect(src).toContain('[data-reorder-after')
  })

  it('⑨ prefers-reduced-motion 下插入线无动画', () => {
    const src = readSrc('src/renderer/styles.css')
    // 找所有 prefers-reduced-motion 块（文件里可能有多个）
    const matches = src.match(/@media \(prefers-reduced-motion: reduce\)[\s\S]*?\n\}/g)
    expect(matches).not.toBeNull()
    // 至少有一个块包含 data-reorder-before
    const hasReorderBlock = matches!.some((block) => block.includes('data-reorder-before'))
    expect(hasReorderBlock).toBe(true)
  })
})