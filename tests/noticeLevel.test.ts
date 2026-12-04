/// <reference lib="dom" />
// ↑ 本文件经由 tsconfig.node（tests/**）编译，renderer 源码依赖 DOM 全局（window）。
//   与 tests/undoGrace.test.ts / tests/ensureThumbGuard.test.ts 同手法。
/**
 * 提示级别（info / error）单测（2026-12-03 用户实测）。
 *
 * ## 用户原话
 * > 「如果这个是失败了的话，是不是前面应该是叉叉呀？」
 *
 * 上一版气泡只有一种形态（绿圆勾），于是出现「✅ 写入系统剪贴板失败」的自相矛盾组合。
 *
 * ## 判据
 * 只有一条：**这条提示出现时，用户的操作有没有生效**。
 * `info` = 生效（已复制 / 已重命名…）；`error` = 没生效（写入剪贴板失败 / 粘贴失败…）。
 *
 * ## 为什么这样测（无 jsdom 的约束照旧）
 * vitest 是 `environment: 'node'`，没有 RTL。所以分三层：
 * ① **运行时纯逻辑**：`createNoticeRuntime` + 假时钟，验证 level 跟着记录与队列条目走；
 * ② **store 行为**：真 store（假 db / 假 preload），验证 `setNotice(..., 'error')` 两个字段
 *    成对写入、下一条不残留、裸写一律回落 `info`；
 * ③ **源码守卫**：`NoticeToast` 的 error 分支用了 `text-danger` + 叉形 path，且**两个撤销
 *    区块里不出现 `noticeLevel`**（级别与撤销条正交 —— 这条最容易在后续改动里被顺手写坏）。
 */
import { describe, expect, it, vi } from 'vitest'
import type { ModVaultApi } from '../src/preload/index'
import type { Asset } from '../src/shared/types'
import type { IndexBackup } from '../src/renderer/db'

// ── preload 桩：只需要 store 初始化会碰的几项 ────────────────────────────────
;(globalThis as unknown as { window: { modvault: ModVaultApi } }).window = {
  modvault: {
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

const { useVault, resetNoticeForTests } = await import('../src/renderer/store')
const { createNoticeRuntime, makeNotice, noticeLevelOf, toNoticeState } = await import(
  '../src/renderer/logic/noticeLifecycle'
)

// ── ① 运行时纯逻辑：级别跟着记录 / 队列条目走 ──────────────────────────────

describe('notice 运行时：level 与生命周期同构', () => {
  const build = () => {
    let now = 0
    const timers: { id: number; cb: () => void; at: number }[] = []
    let seq = 0
    const runtime = createNoticeRuntime({
      now: () => now,
      schedule: (cb, ms) => {
        seq += 1
        timers.push({ id: seq, cb, at: now + ms })
        return seq
      },
      cancel: (h) => {
        const i = timers.findIndex((t) => t.id === h)
        if (i >= 0) timers.splice(i, 1)
      },
      emit: () => undefined,
      durationMs: 3000
    })
    const advance = (ms: number) => {
      now += ms
      for (const t of timers.filter((x) => x.at <= now)) {
        const i = timers.indexOf(t)
        if (i >= 0) timers.splice(i, 1)
        t.cb()
      }
    }
    return { runtime, advance }
  }

  it('show 写入 level；不传 = info', () => {
    const { runtime } = build()
    expect(runtime.show('已复制 3 项')?.level).toBe('info')
    expect(runtime.show('写入系统剪贴板失败', 'error')?.level).toBe('error')
    expect(runtime.show('已复制 1 项')?.level).toBe('info')
  })

  it('makeNotice 的 level 只认 error，脏值回落 info', () => {
    expect(makeNotice('x', 1, 0).level).toBe('info')
    expect(makeNotice('x', 1, 0, 3000, 'error').level).toBe('error')
    expect(makeNotice('x', 1, 0, 3000, 'oops' as never).level).toBe('info')
  })

  it('队列的级别跟着自己那一条走（不会被前一条污染）', () => {
    const { runtime, advance } = build()
    runtime.enqueue('已跳过 2 个重复素材', 'info')
    runtime.enqueue('覆盖失败：文件被占用', 'error')
    expect(runtime.getState()?.level).toBe('info')
    advance(3000) // 第一条到期 → 展示第二条
    expect(runtime.getState()?.text).toBe('覆盖失败：文件被占用')
    expect(runtime.getState()?.level).toBe('error')
  })

  it('noticeLevelOf(state) —— null 回落 info', () => {
    expect(noticeLevelOf(null)).toBe('info')
    expect(noticeLevelOf(makeNotice('x', 1, 0, 3000, 'error'))).toBe('error')
  })

  it('toNoticeState 可带 level（视图只用它做空值守卫，不参与关闭判据）', () => {
    expect(toNoticeState('x', { id: 1, expiresAt: 9 }, 'error')?.level).toBe('error')
    expect(toNoticeState('x', { id: 1, expiresAt: 9 })?.level).toBe('info')
  })
})

// ── ② store 行为：两个字段成对写、不残留、裸写回落 info ────────────────────

describe('store.noticeLevel：与 notice 成对写入', () => {
  it('setNotice / showNotice 都接受 level；不传 = info', () => {
    resetNoticeForTests()
    useVault.getState().setNotice('已复制 3 项')
    expect(useVault.getState().notice).toBe('已复制 3 项')
    expect(useVault.getState().noticeLevel).toBe('info')

    useVault.getState().setNotice('写入系统剪贴板失败', 'error')
    expect(useVault.getState().noticeLevel).toBe('error')

    useVault.getState().showNotice('粘贴失败，请重试', 'error')
    expect(useVault.getState().notice).toBe('粘贴失败，请重试')
    expect(useVault.getState().noticeLevel).toBe('error')

    // 换一条不带 level 的 → 必须回到 info（否则「红叉 + 已复制」）
    useVault.getState().showNotice('已复制 1 项')
    expect(useVault.getState().noticeLevel).toBe('info')
  })

  it('裸写 set({ notice })（~90 处存量调用）一律回落 info，不吃上一条的 error', () => {
    resetNoticeForTests()
    useVault.getState().setNotice('删除失败：文件被占用', 'error')
    expect(useVault.getState().noticeLevel).toBe('error')

    // 模拟历史代码的裸写（不经 action）
    useVault.setState({ notice: '已移入「最近删除」（左侧栏可还原）' })
    expect(useVault.getState().notice).toBe('已移入「最近删除」（左侧栏可还原）')
    expect(useVault.getState().noticeLevel).toBe('info')
  })

  it('error 提示不会碰撤销条状态（setState 是合并，不是替换）', () => {
    resetNoticeForTests()
    useVault.setState({
      pendingDelete: {
        ids: ['a1'],
        targets: [{ id: 'a1', name: 'x', folder: 'E:\\Lib\\x', kind: 'model' } as never],
        stage: 'grace',
        startedAt: Date.now(),
        graceMs: 5000
      }
    })
    useVault.getState().setNotice('写入系统剪贴板失败', 'error')
    const s = useVault.getState()
    expect(s.noticeLevel).toBe('error')
    // 撤销条仍在宽限期内：notice 换了一条，删除撤销条一个字没变
    expect(s.pendingDelete?.stage).toBe('grace')
    expect(s.pendingDelete?.ids).toEqual(['a1'])
  })
})

// ── ③ 源码守卫：渲染分支与「撤销条不被污染」─────────────────────────────────

import fs from 'node:fs'

const TOAST_SRC = fs.readFileSync('src/renderer/components/NoticeToast.tsx', 'utf8')

describe('NoticeToast 渲染：error → 红叉 + 红字，撤销条不读 level', () => {
  const src = TOAST_SRC

  it('error 分支用既有 danger token + 叉形 path；info 仍是绿勾', () => {
    expect(src).toContain("noticeIsError ? 'bg-danger-tint text-danger' : 'bg-success text-white'")
    expect(src).toContain("noticeIsError ? 'text-danger' : 'text-secondary'")
    // 叉形：两条对角线（不是新造图形，沿用既有 24 网格 + 3.2 描边）
    expect(src).toContain('M18 6L6 18')
    expect(src).toContain('M6 6l12 12')
    // 绿勾必须还在（info 的老形态不能丢）
    expect(src).toContain('M20 6L9 17l-5-5')
    // 颜色只走既有 token（bg-danger-tint / text-danger / bg-success），不出现十六进制色值
    expect(src).not.toMatch(/#[0-9a-fA-F]{3,8}['")]/)
  })

  it('级别只作用于 notice 那一行：两个撤销区块里不出现 noticeLevel', () => {
    const start = src.indexOf('{grace && (')
    expect(start).toBeGreaterThan(0)
    const undoRegion = src.slice(start)
    expect(undoRegion).not.toContain('noticeLevel')
    expect(undoRegion).not.toContain('noticeIsError')
    // 撤销条的既有行为（倒计时归零自动收尾）原样保留
    expect(src).toContain('if (left <= 0) void commitDelete()')
    expect(src).toContain('if (left <= 0) commitAssign(pendingAssign.startedAt)')
    expect(src).toContain('撤销 ${secondsLeft}s')
    expect(src).toContain('撤销 ${assignSecondsLeft}s')
  })
})
