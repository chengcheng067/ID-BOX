/**
 * `ensureMissingThumbs()` 的**通道缺失守卫**（2026-12-02）。
 *
 * 为什么要这条测试：它是 floating promise（调用点全是 `void ensureMissingThumbs()`），
 * 一旦 `ensureThumb` 不存在，内部 `.catch` 会抛 TypeError → **未捕获的异步错误**：
 * 界面照常、vitest 甚至可能显示全绿，只在日志里留一条。
 * 这种"静默炸"比红着的测试贵得多，所以专门钉一条。
 *
 * 场景来源：preload 与主进程版本不匹配（同包发布不会发生；将来做热更新渲染层才会）。
 */
import { describe, expect, it, vi } from 'vitest'
import type { ModVaultApi } from '../src/preload/index'
import type { Asset } from '../src/shared/types'
import type { IndexBackup } from '../src/renderer/db'

const unhandled: unknown[] = []
process.on('unhandledRejection', (err) => unhandled.push(err))

// preload **故意缺 ensureThumb**（模拟版本不匹配）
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
const fakeAssets = {
  put: vi.fn(async (a: Asset) => a.id),
  bulkPut: vi.fn(async () => 0),
  bulkDelete: vi.fn(async () => 0),
  toArray: vi.fn(async () => []),
  where: vi.fn()
}
const fakeBackups = {
  put: vi.fn(async (b: IndexBackup) => b.id),
  toArray: vi.fn(async () => []),
  bulkDelete: vi.fn(async () => 0)
}
Object.defineProperty(db, 'assets', { value: fakeAssets, configurable: true })
Object.defineProperty(db, 'backups', { value: fakeBackups, configurable: true })

const { ensureMissingThumbs, useVault } = await import('../src/renderer/store')

describe('ensureThumb 通道缺失 → 补齐队列安静退出', () => {
  it('ensureThumb 不存在时 ensureMissingThumbs() 正常 resolve，且不产生未捕获错误', async () => {
    // 造一个"有封面但缺缩略图"的资产 → 正常情况下它会进候选
    useVault.setState({
      assets: [
        {
          id: 'a1',
          name: 'x',
          kind: 'model',
          folder: 'E:\\Lib\\模型\\a\\b\\x',
          relFolder: '模型/a/b/x',
          cover: 'cover.jpg',
          thumbStatus: 'none',
          files: [],
          size: 1,
          tags: [],
          note: '',
          favorite: false,
          rating: 0,
          colorTag: null,
          dedupeKey: 'model:x',
          importedAt: 1,
          updatedAt: 1
        } as unknown as Asset
      ]
    })

    await expect(ensureMissingThumbs()).resolves.toBeUndefined()
    // 让潜在的 floating rejection 有机会冒出来
    await new Promise((r) => setTimeout(r, 20))
    expect(unhandled).toEqual([])
  })

  it('源码里确实有 typeof 守卫（防止有人"顺手"删掉那行）', async () => {
    const fs = await import('node:fs')
    const src = fs.readFileSync('src/renderer/store.ts', 'utf8')
    expect(src).toContain("typeof window.modvault?.ensureThumb !== 'function'")
    // 只看**代码**：注释里本来就要写出反例（`window.modvault.ensureThumb(...)` 的坏样子），
    // 不剥注释的话这条断言会被自己的说明文字判死。
    const code = src
      .replace(/\/\*[\s\S]*?\*\//g, '') // 块注释
      .replace(/^\s*\/\/.*$/gm, '') // 整行注释
    // 三处直调也必须走安全包装（不许再出现裸 `ensureThumb(...)` 后直接 `.catch`）
    expect(code).not.toContain('window.modvault.ensureThumb(')
    // 包装函数定义 1 处 + 调用点 ≥ 3 处
    expect(code.match(/safeEnsureThumb\(/g)?.length ?? 0).toBeGreaterThanOrEqual(4)
  })
})
