/**
 * 落点执行链路（T04 store 侧）：`runDropPlan` → `fs:copyIntoPin` → 结果条文案。
 *
 * 为什么需要这一层测试：真机验证要"从资源管理器拖一个文件进窗口"，而 HTML5 拖放
 * **无法用脚本合成**（`DataTransfer.files` 只读、没有 OS 级拖拽 API）。所以把
 * "结果条上到底写什么"用打桩的 IPC 钉在单测里 —— 这是能自动化的那部分；
 * 真正的鼠标拖拽留给 QA 真机点。
 *
 * 覆盖四类用户会看见的分支：
 * ① 复制成功 → 「已放入「目录」N 项」；② 移动回退 → 附加"已改为复制"；
 * ③ 同目录自投放 → 「文件已在该文件夹中」；④ 取消 → 附加"已取消"；
 * 另加：进度**按 batchId 过滤**（并行批次不许串台）、拒（库目录）走 notice。
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FsCopyIntoPinResult } from '../src/shared/ipc'

/* ── 打桩：window.modvault（必须在 import store 之前） ─────────────────── */
type ProgressCb = (ev: { batchId: string; done: number; total: number; currentName: string }) => void
const progressCbs: ProgressCb[] = []
const copyIntoPinnedDir = vi.fn<(input: Record<string, unknown>) => Promise<FsCopyIntoPinResult>>()
const cancelPinnedCopy = vi.fn(async () => ({ ok: true as const }))
const extractPinnedArchive = vi.fn(async () => ({ ok: true as const, dirName: '解压结果' }))

;(globalThis as unknown as { window: unknown }).window = {
  modvault: {
    copyIntoPinnedDir,
    cancelPinnedCopy,
    extractPinnedArchive,
    getPathForFile: (f: { name: string }) => f.name,
    onPinnedCopyProgress: (cb: ProgressCb) => {
      progressCbs.push(cb)
      return () => undefined
    }
  }
}

const { useVault } = await import('../src/renderer/store')

const PIN_PLAN = {
  kind: 'pin' as const,
  pinId: 'pin-1',
  dirRel: '1.工作资料',
  dirName: '1.工作资料',
  mode: 'copy' as const,
  sources: ['E:\\down\\a.jpg', 'E:\\down\\b.jpg']
}

/** 等 invoke 的 then/catch 跑完（一轮微任务足够：中间没有真实 IO） */
const flush = (): Promise<void> => new Promise((r) => setTimeout(r, 0))

function resultOf(over: Partial<Extract<FsCopyIntoPinResult, { ok: true }>>) {
  return {
    ok: true as const,
    batchId: 'x',
    placed: [],
    failed: [],
    sameDir: [],
    cancelled: false,
    copied: 0,
    moved: 0,
    ...over
  }
}

describe('runDropPlan（钉选分支）→ 结果条文案', () => {
  beforeEach(() => {
    copyIntoPinnedDir.mockReset()
    cancelPinnedCopy.mockReset()
    useVault.setState({ pinnedDrop: null, pinnedDropVersion: 0, notice: null })
  })

  it('复制成功 → 「已放入「1.工作资料」2 项」，版本号 +1（列表据此刷新）', async () => {
    copyIntoPinnedDir.mockResolvedValue(
      resultOf({
        placed: [
          { sourceName: 'a.jpg', name: 'a.jpg', renamed: false, isDir: false, modeFallback: false },
          { sourceName: 'b.jpg', name: 'b.jpg', renamed: false, isDir: false, modeFallback: false }
        ],
        copied: 2
      })
    )
    useVault.getState().runDropPlan(PIN_PLAN)
    // 进行中：结果条先显示进度态
    expect(useVault.getState().pinnedDrop?.summary).toBeNull()
    await flush()
    const drop = useVault.getState().pinnedDrop
    expect(drop?.summary?.text).toBe('已放入「1.工作资料」2 项')
    expect(drop?.summary?.blocking).toBe(false)
    expect(useVault.getState().pinnedDropVersion).toBe(1)
    // 调的是独立复制通道，**不是**导入
    expect(copyIntoPinnedDir).toHaveBeenCalledWith({
      pinId: 'pin-1',
      dirRel: '1.工作资料',
      sources: PIN_PLAN.sources,
      mode: 'copy',
      batchId: expect.any(String)
    })
  })

  it('移动回退 → 附加行「已改为复制」（用户要能知道源文件还在）', async () => {
    copyIntoPinnedDir.mockResolvedValue(
      resultOf({
        placed: [
          { sourceName: 'a.jpg', name: 'a.jpg', renamed: false, isDir: false, modeFallback: true }
        ],
        copied: 1
      })
    )
    useVault.getState().runDropPlan({ ...PIN_PLAN, mode: 'move' })
    await flush()
    const summary = useVault.getState().pinnedDrop?.summary
    expect(summary?.extra.join('')).toContain('已改为复制')
  })

  it('同目录自投放 → 「文件已在该文件夹中」（不算失败）', async () => {
    copyIntoPinnedDir.mockResolvedValue(resultOf({ sameDir: ['a.jpg'] }))
    useVault.getState().runDropPlan(PIN_PLAN)
    await flush()
    expect(useVault.getState().pinnedDrop?.summary?.text).toBe('文件已在该文件夹中')
    // 没落位就不刷新列表（避免闪一下）
    expect(useVault.getState().pinnedDropVersion).toBe(0)
  })

  it('取消 → 保留已放入项 + 附加"已取消"', async () => {
    copyIntoPinnedDir.mockResolvedValue(
      resultOf({
        placed: [
          { sourceName: 'a.jpg', name: 'a.jpg', renamed: false, isDir: false, modeFallback: false }
        ],
        cancelled: true,
        copied: 1
      })
    )
    useVault.getState().runDropPlan(PIN_PLAN)
    await flush()
    const summary = useVault.getState().pinnedDrop?.summary
    expect(summary?.text).toContain('1 项')
    expect(summary?.extra.join('')).toContain('已取消')
  })

  it('整批失败（ok:false）→ 阻断态，直接显示主进程的中文单行', async () => {
    copyIntoPinnedDir.mockResolvedValue({
      ok: false,
      reason: 'guard',
      error: '这是素材库自己的目录，不能直接放文件'
    })
    useVault.getState().runDropPlan(PIN_PLAN)
    await flush()
    const summary = useVault.getState().pinnedDrop?.summary
    expect(summary?.blocking).toBe(true)
    expect(summary?.text).toContain('素材库自己的目录')
  })

  it('进度事件**按 batchId 过滤**：别的批次不许改这一条的 N/M', async () => {
    copyIntoPinnedDir.mockImplementation(() => new Promise(() => undefined)) // 永不 resolve
    useVault.getState().runDropPlan(PIN_PLAN)
    const batchId = useVault.getState().pinnedDrop!.batchId
    // 订阅在第一次 runDropPlan 时绑定一次（模块级幂等），所以永远只有第一个回调
    const cb = progressCbs[0]!
    cb({ batchId: 'someone-else', done: 9, total: 9, currentName: 'x' })
    expect(useVault.getState().pinnedDrop?.done).toBe(0)
    cb({ batchId, done: 1, total: 2, currentName: 'b.jpg' })
    expect(useVault.getState().pinnedDrop?.done).toBe(1)
    expect(useVault.getState().pinnedDrop?.total).toBe(2)
  })
})

describe('runDropPlan（其它分支）', () => {
  beforeEach(() => {
    useVault.setState({ pinnedDrop: null, notice: null })
  })

  it('reject 带文案 → 走 notice；reject 无文案（回收站）→ 静默', () => {
    useVault.getState().runDropPlan({ kind: 'reject', text: '这是素材库自己的目录' })
    expect(useVault.getState().notice).toContain('素材库自己的目录')
    useVault.setState({ notice: null })
    useVault.getState().runDropPlan({ kind: 'reject', text: null })
    expect(useVault.getState().notice).toBeNull()
  })

  it('none → 什么都不做（不产生结果条）', () => {
    useVault.getState().runDropPlan({ kind: 'none' })
    expect(useVault.getState().pinnedDrop).toBeNull()
  })
})
