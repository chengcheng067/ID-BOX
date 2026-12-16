/**
 * 钉选浏览器拖拽接线的源码守卫（docs/71 §8 验收清单）。
 *
 * 钉住四条硬约束（违反即返工）：
 * 1. `entryDragProps.onDragStart` **不含** `beginSystemDrag` 调用（内拖保留 HTML5 会话）
 * 2. 拖出抓手 `onDragStart` **第一步**是 `preventDefault`（防 OLE 重入崩溃）
 * 3. 抓手与本体是不同元素（各有一个 `draggable`）
 * 4. 全窗分派器对 `isInternalEntryDrag` 的豁免（不显示导入遮罩）
 *
 * 以及：
 * 5. 移除钉选时清顺序表
 * 6. 排序菜单有「自定义」档 + 升降序置灰
 * 7. customOrder 只在 sortKey === custom 时读
 * 8. styles.css 有插入线规则（box-shadow: inset）
 * 9. prefers-reduced-motion 下插入线无动画
 *
 * ⚠️ 2026-12-16 重写（QA-REPORT + team-lead 反馈）：旧版用例①③④⑥⑦是假绿 ——
 * 正则惰性匹配在目标代码块之前就终止，断言从未命中真实代码。
 * 新版改用「锚定关键调用本身」的精确匹配。
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const readSrc = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8')

describe('pinnedDragWiring · 源码守卫', () => {
  it('① entryDragProps.onDragStart 不含 beginSystemDrag 调用', () => {
    const src = readSrc('src/renderer/components/home/PinnedFolderBrowser.tsx')
    // 锚定 entryDragProps 的定义起点，取到 useCallback 的闭合（含 onDragStart + onDragEnd）
    const start = src.indexOf('const entryDragProps = useCallback(')
    expect(start).toBeGreaterThan(0)
    // 取定义起点后 800 字符（足够覆盖 onDragStart + onDragEnd 全体）
    const block = src.slice(start, start + 800)
    // 块内不应出现 beginSystemDrag 的**调用**（注释里提到是允许的，所以查调用形态）
    expect(block).not.toMatch(/beginSystemDrag(Pin)?\s*\(/)
    // 但必须出现内拖的 setData（证明确实是内拖接线，不是空块）
    expect(block).toContain("application/x-idbox-internal")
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
    // 锚定列表视图的 sortedEntries.map 块
    const mapStart = src.indexOf('{sortedEntries.map((entry) => {')
    expect(mapStart).toBeGreaterThan(0)
    // 取 map 块后 5000 字符（足够覆盖行容器 + 首列抓手 + 后续列）
    const block = src.slice(mapStart, mapStart + 5000)
    // 抓手 span 上必须有 draggable + beginSystemDragPin 调用
    expect(block).toContain('draggable')
    expect(block).toContain('beginSystemDragPin')
    // entryDragProps 展开（本体也有 draggable）
    expect(block).toContain('entryDragProps')
    // 抓手与本体是不同元素：beginSystemDragPin 调用必须在 entryDragProps 展开之后
    const entryDragPropsIdx = block.indexOf('entryDragProps')
    const beginSystemDragPinIdx = block.indexOf('beginSystemDragPin')
    expect(beginSystemDragPinIdx).toBeGreaterThan(entryDragPropsIdx)
  })

  it('④ App.tsx 全窗分派器对 isInternalEntryDrag 的豁免（四处）', () => {
    const src = readSrc('src/renderer/App.tsx')
    // 应该有 isInternalEntryDrag 的定义
    expect(src).toContain('const isInternalEntryDrag')
    // 四处豁免：onEnter / onOver / onLeave / onDrop
    const onEnterMatch = src.match(/const onEnter = \(e: DragEvent\) => \{[\s\S]*?\n    \}/)
    expect(onEnterMatch).not.toBeNull()
    expect(onEnterMatch![0]).toContain('isInternalEntryDrag')

    const onOverMatch = src.match(/const onOver = \(e: DragEvent\) => \{[\s\S]*?\n    \}/)
    expect(onOverMatch).not.toBeNull()
    expect(onOverMatch![0]).toContain('isInternalEntryDrag')

    const onLeaveMatch = src.match(/const onLeave = \(e: DragEvent\) => \{[\s\S]*?\n    \}/)
    expect(onLeaveMatch).not.toBeNull()
    expect(onLeaveMatch![0]).toContain('isInternalEntryDrag')

    const onDropMatch = src.match(/const onDrop = \(e: DragEvent\) => \{[\s\S]*?\n    \}/)
    expect(onDropMatch).not.toBeNull()
    expect(onDropMatch![0]).toContain('isInternalEntryDrag')
  })

  it('⑤ 移除钉选时清顺序表', () => {
    const src = readSrc('src/renderer/store.ts')
    // removeHomePinnedFolder 里应该有 pinnedEntryOrder 的清理
    const match = src.match(/async removeHomePinnedFolder[\s\S]*?^\s{2}\}/m)
    expect(match).not.toBeNull()
    const block = match![0]
    expect(block).toContain('pinnedEntryOrder')
  })

  it('⑥ 排序菜单有「自定义」档 + 升降序置灰', () => {
    const src = readSrc('src/renderer/components/home/PinnedFolderBrowser.tsx')
    // 锚定 sortMenuItems 的定义
    const start = src.indexOf('const sortMenuItems: PinnedMenuItem[] = useMemo(')
    expect(start).toBeGreaterThan(0)
    // 取定义起点后 1500 字符（足够覆盖所有菜单项）
    const block = src.slice(start, start + 1500)
    // 必须有「自定义」档
    expect(block).toContain("'自定义'")
    expect(block).toContain("sortKey: 'custom'")
    // 升降序必须有置灰逻辑
    expect(block).toContain("disabled: prefs.sortKey === 'custom'")
    expect(block).toContain('自定义顺序无升降序')
  })

  it('⑦ customOrder 只在 sortKey === custom 时读', () => {
    const src = readSrc('src/renderer/components/home/PinnedFolderBrowser.tsx')
    // 锚定 customOrder 的 useMemo 定义
    const start = src.indexOf('const customOrder = useMemo(')
    expect(start).toBeGreaterThan(0)
    // 取定义起点后 500 字符（足够覆盖 useMemo 体）
    const block = src.slice(start, start + 500)
    // 必须有条件判断
    expect(block).toContain("prefs.sortKey === 'custom'")
    // 必须调 getPinnedEntryOrder
    expect(block).toContain('getPinnedEntryOrder')
    // 注释必须说明「只在 sortKey 为 custom 时读」（与代码语义一致）
    expect(block).toContain('只在 sortKey 为 custom 时读')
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