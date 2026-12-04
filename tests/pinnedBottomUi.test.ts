/**
 * 钉选浏览器 2026-12-03 三个实测问题的回归测试。
 *
 * | # | 问题 | 判据 |
 * |---|------|------|
 * | ① | 底部两个气泡重叠（截图：多选浮条下半截压在提示气泡上） | 底部浮层不再各自 `fixed bottom-*`，全部走 `BottomStack` 的 `flex-col-reverse` 列 |
 * | ② | 只选 1 个文件时不该出现多选浮条 | 门槛 `selected.size > 1` + `Delete` 键补上删除入口（走确认层，不直接删） |
 * | ③ | 「已粘贴 0 项（1 项已在该文件夹中）」别扭 | 成功项为 0 时不提"已粘贴"；拖放结果条同源问题一并修 |
 *
 * 三条都是**用户看得见的文案 / 布局**，且都在 `environment:'node'`、无 jsdom 的约束下，
 * 所以：布局与接线用源码守卫（与 `noticeLifecycle.test.ts` 同款），文案用纯函数断言。
 */
import fs from 'node:fs'
import { describe, expect, it } from 'vitest'
import { pasteSummaryText } from '../src/renderer/logic/pinnedClipboard'
import { summarizePinnedDrop } from '../src/renderer/logic/pinnedDrop'
import type { FsPlacedItem } from '../src/shared/ipc'

/** 相对仓库根读源码，CRLF → LF 归一化 */
function readSrc(rel: string): string {
  return fs.readFileSync(new URL(`../${rel}`, import.meta.url), 'utf-8').replace(/\r\n/g, '\n')
}

/** 剥注释只留代码（反向断言用；文件头注释里会引用旧写法） */
function codeOnly(src: string): string {
  return src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '')
}

// ─────────────────────────────────────────────────────────────────────────────
// ① 底部浮层堆叠
// ─────────────────────────────────────────────────────────────────────────────

describe('① 底部浮层：同一堆叠列，不再各自 fixed bottom-*', () => {
  const stack = codeOnly(readSrc('src/renderer/components/BottomStack.tsx'))
  const browser = codeOnly(readSrc('src/renderer/components/home/PinnedFolderBrowser.tsx'))

  it('堆叠容器：锚点由 CSS 变量算（状态胶囊之上）+ 居中 + z-48 + flex-col-reverse', () => {
    // 2026-12-03：锚点从手写 `bottom-4`(16px) 改成 `--bottom-stack-offset`，
    // 因为 16px 正好压在底部状态胶囊（实测 25.83px，钉 26px + mb 10px）上。
    expect(stack).toContain('bottom-[var(--bottom-stack-offset)]')
    expect(stack).not.toContain('fixed bottom-4')
    expect(stack).toContain('left-1/2')
    expect(stack).toContain('-translate-x-1/2')
    expect(stack).toContain('z-48')
    expect(stack).toContain('flex-col-reverse')
    expect(stack).toContain('pointer-events-none')
    expect(stack).toContain('createPortal')
  })

  it('锚点 = 状态胶囊高 + 胶囊下边距 + ≥12px 间距（三个值都从 CSS 读，防漂）', () => {
    const css = readSrc('src/renderer/styles.css')
    const num = (name: string): number => {
      const m = new RegExp(`--${name}:\\s*(\\d+)px`).exec(css)
      expect(m, `styles.css 缺少 --${name}`).not.toBeNull()
      return Number(m![1])
    }
    const pill = num('status-pill-h')
    const mb = num('status-pill-mb')
    const gap = num('bottom-stack-gap')
    // 实测：11px 字 × line-height 1.5 = 16.5 + py-1(8) + 1px 边框(1.33) = 25.83 → 钉 26
    expect(pill).toBeGreaterThanOrEqual(26)
    // 2026-12-03 第二轮：用户「再往上抬一点点」→ 间距 12 → 16
    expect(gap).toBeGreaterThanOrEqual(16)
    // calc 必须由这三个变量相加（而不是又写死一个数字）
    expect(css).toMatch(
      /--bottom-stack-offset:\s*calc\(\s*var\(--status-pill-h\)\s*\+\s*var\(--status-pill-mb\)\s*\+\s*var\(--bottom-stack-gap\)\s*\)/
    )
    expect(pill + mb + gap).toBe(52)
  })

  it('状态胶囊高度被钉死（否则 11px 字的 line-height 一漂，锚点就不准）', () => {
    expect(browser).toContain('h-[var(--status-pill-h)]')
    expect(browser).toContain('mb-[var(--status-pill-mb)]')
    // 老写法：靠 py-1 + 字体 metrics 撑高 → 不可计算
    expect(browser).not.toContain('py-1 text-[11px] text-secondary')
  })

  it('六件底部浮层全部投进堆叠列（order 1–5），谁也不许再自带 fixed bottom-*', () => {
    const six = [
      ['NoticeToast（提示气泡，含删除/归类撤销行）', 'src/renderer/components/NoticeToast.tsx', '<BottomStackItem order={1}>'],
      ['PinnedFolderBrowser（删除/粘贴撤销条）', 'src/renderer/components/home/PinnedFolderBrowser.tsx', '<BottomStackItem order={2}>'],
      ['PinnedFolderBrowser（多选浮条）', 'src/renderer/components/home/PinnedFolderBrowser.tsx', '<BottomStackItem order={3}>'],
      ['PinnedDropBar（拖放结果条）', 'src/renderer/components/home/PinnedDropBar.tsx', '<BottomStackItem order={4}>'],
      ['ImportQueue（导入队列）', 'src/renderer/components/ImportQueue.tsx', '<BottomStackItem order={5}>']
    ] as const
    for (const [label, file, marker] of six) {
      const src = codeOnly(readSrc(file))
      expect(src, `${label} 应投进堆叠列`).toContain(marker)
      // 有人"顺手"加一个写死锚点就会重新叠起来 —— 这条是这次修的防回退
      expect(src, `${label} 不许再自带 fixed bottom-*`).not.toMatch(/fixed[^"'`]*\bbottom-(?!\[var)/)
    }
  })

  it('App 根部包住 Provider（所有底部浮层共享同一个 host）', () => {
    const app = codeOnly(readSrc('src/renderer/App.tsx'))
    const open = app.indexOf('<BottomStackProvider>')
    const close = app.indexOf('</BottomStackProvider>')
    expect(open).toBeGreaterThan(-1)
    expect(close).toBeGreaterThan(open)
    // 六件浮层的使用点都必须落在 Provider 区间内
    for (const tag of ['<NoticeToast />', '<PinnedFolderBrowser', '<PinnedDropBar />', '<ImportQueue />']) {
      expect(app.indexOf(tag), `${tag} 不在 Provider 内`).toBeGreaterThan(open)
      expect(app.indexOf(tag), `${tag} 不在 Provider 内`).toBeLessThan(close)
    }
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// ② 单选不显示浮条 + Delete 键
// ─────────────────────────────────────────────────────────────────────────────

describe('② 只有多选才出浮条；单选走 Delete 键（确认层）', () => {
  const src = readSrc('src/renderer/components/home/PinnedFolderBrowser.tsx')
  const code = codeOnly(src)

  it('多选浮条门槛是 > 1（单选不再出现）', () => {
    expect(code).toContain('selected.size > 1 && error === null && !loading')
    expect(code).not.toContain('selected.size > 0 && error === null && !loading')
  })

  it('Delete 已绑定，且与 Backspace（上一级）彻底分开', () => {
    expect(code).toContain("if (e.key === 'Delete')")
    expect(code).toContain("if (e.key === 'Backspace')")
    // 两个分支各自 return，不许串成一条
    const del = code.indexOf("if (e.key === 'Delete')")
    const delBlock = code.slice(del, del + 400)
    expect(delBlock).toContain('e.preventDefault()')
    expect(delBlock).toContain('st.deleteSelected.current()')
    expect(delBlock).not.toContain('goUp')
  })

  it('Delete 只打开现有确认层，不直接删（不碰 trashPinnedEntries）', () => {
    const at = code.indexOf('deleteSelectedRef.current = () => {')
    expect(at).toBeGreaterThan(-1)
    const block = code.slice(at, code.indexOf('\n  }', at))
    expect(block).toContain("setDialog({ kind: 'delete', targets: selectedEntries })")
    expect(block).not.toContain('trashPinnedEntries')
    expect(block).not.toContain('removePinned')
  })
})

// ─────────────────────────────────────────────────────────────────────────────
// ③ 文案：成功项为 0 时不提"已粘贴 / 已放入"
// ─────────────────────────────────────────────────────────────────────────────

const placed = (over: Partial<FsPlacedItem> = {}): FsPlacedItem => ({
  sourceName: 'a.jpg',
  name: 'a.jpg',
  renamed: false,
  isDir: false,
  modeFallback: false,
  ...over
})

describe('③ 粘贴结果文案：0 项成功不出现「已粘贴 0 项」', () => {
  it('全部同目录 → 只报「1 项已在该文件夹中」', () => {
    const t = pasteSummaryText({ placed: 0, failed: 0, sameDir: 1, cut: false, moved: 0, trashed: 0 })
    expect(t).toBe('1 项已在该文件夹中')
    expect(t).not.toContain('已粘贴')
  })

  it('混合：成功的项照旧说，附加项用「；」平铺', () => {
    const t = pasteSummaryText({ placed: 2, failed: 0, sameDir: 1, cut: false, moved: 0, trashed: 0 })
    expect(t).toBe('已粘贴 2 项；1 项已在该文件夹中')
  })

  it('全部失败 → 只报失败，不提"已粘贴 0 项"', () => {
    const t = pasteSummaryText({ placed: 0, failed: 1, sameDir: 0, cut: false, moved: 0, trashed: 0 })
    expect(t).toBe('1 项失败')
    expect(t).not.toContain('已粘贴')
  })

  it('剪切：主句仍是"已移入"，源去向照旧说清', () => {
    const t = pasteSummaryText({ placed: 2, failed: 0, sameDir: 0, cut: true, moved: 2, trashed: 0 })
    expect(t).toBe('已移入 2 项；源文件已移走')
  })

  it('什么都没有（兜底）→ 不说 0 项', () => {
    const t = pasteSummaryText({ placed: 0, failed: 0, sameDir: 0, cut: false, moved: 0, trashed: 0 })
    expect(t).toBe('没有可粘贴的内容')
    expect(t).not.toContain('0 项')
  })
})

describe('③ 拖放结果条：同源问题（"已放入 0 项"）一并修掉', () => {
  it('全部失败 → 主文案直说失败条数，不再出现"已放入 0 项"', () => {
    const s = summarizePinnedDrop({
      dirName: '现场照片',
      mode: 'copy',
      placed: [],
      failed: [
        { sourceName: 'a.jpg', message: '无权限' },
        { sourceName: 'b.jpg', message: '被占用' }
      ],
      cancelled: false
    })
    expect(s.key).toBe('result.failedOnly')
    expect(s.text).toBe('2 项未能放入「现场照片」')
    expect(s.blocking).toBe(true)
    // 主文案与附加行都不许出现"0 项"
    expect(s.text).not.toContain('0 项')
    expect(s.extra.join('｜')).not.toContain('0 项')
  })

  it('同目录自投放多份 → 带条数', () => {
    const s = summarizePinnedDrop({
      dirName: 'x',
      mode: 'copy',
      placed: [],
      failed: [],
      cancelled: false,
      sameDir: 3
    })
    expect(s.text).toBe('3 项已在该文件夹中')
  })

  it('取消且一项都没落位 → 「已取消」，不说"已放入 0 项，已取消"', () => {
    const s = summarizePinnedDrop({
      dirName: 'x',
      mode: 'copy',
      placed: [],
      failed: [],
      cancelled: true
    })
    // 主文案直接是"已取消"（不是"文件已在该文件夹中"，也不是"已放入 0 项"）
    expect(s.text).toBe('已取消')
    expect(s.extra.join('｜')).not.toContain('0 项')
  })

  it('正常落位时文案口径不变（回归保护）', () => {
    const s = summarizePinnedDrop({
      dirName: '现场照片',
      mode: 'copy',
      placed: [placed(), placed({ name: 'b.jpg' })],
      failed: [],
      cancelled: false
    })
    expect(s.text).toBe('已放入「现场照片」2 项')
    expect(s.extra).toEqual([])
  })
})
