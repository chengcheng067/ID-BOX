/**
 * DEV 假数据注入（小红书宣传截图专用，2026-12-07）。
 *
 * ## 这是什么
 *
 * 给「假 dev 截图会话」提供一条**不碰真实库、不碰真实 userData** 的资产注入通道：
 *
 * 1. **保存**：渲染层把假资产清单交给主进程（`window.modvault.devAssetsSave`），
 *    主进程在 `before-quit` 时落盘到 `<userData>/dev-assets.json`（仅当启动带
 *    `--user-data-dir` 时生效，见 `main/index.ts:installDevDataHooks`）。
 * 2. **加载**：下次启动（同样带 `--user-data-dir`），主进程在页面加载完成后调用
 *    `window.__injectDevAssets(assets)`，这里注入 `useVault` 内存态 + 写 Dexie
 *    （假 userData 的 IndexedDB，随便写）。
 *
 * ## 为什么走「内存注入」而不是「直接写真实库」
 *
 * 真实库（`E:\ModVault\Library`）和真实 userData（`%APPDATA%\idbox` 的 IndexedDB）
 * 是用户的生产数据，截图会话**一个字节都不能碰**。走 `--user-data-dir` 隔离目录 +
 * 内存注入，假资产只活在假 userData 里，退出即弃。
 *
 * ## 生产安全
 *
 * - 主进程 handler 只在 `process.env.IDBOX_DEV_DATA === '1'` 时注册；
 * - 渲染层通过 `typeof window.modvault?.devAssetsSave === 'function'` 能力探测调用；
 * - 加载侧的 `window.__injectDevAssets` 只在 `import.meta.env.DEV` 下挂载
 *   （生产构建 tree-shake，全局函数不存在）。⚠️ 渲染层不能用 `process.env`
 *   （Vite 不注入 process，直接引用会 ReferenceError 炸掉整条渲染链路）。
 *
 * 详见 `main/index.ts` 的 `installDevDataHooks` 头注。
 */

/// <reference types="vite/client" />

import type { Asset } from '../../shared/types'
import { db } from '../db'
import { useVault } from '../store'

/**
 * 把假资产清单注入 store（内存态 + Dexie）。
 *
 * 幂等：按 `id` 去重，已存在的 id 跳过（重复调用安全）。
 * 清单格式非法（不是数组 / 元素缺 `id`）时静默放弃，绝不影响正常启动。
 */
export async function injectDevAssets(raw: unknown): Promise<void> {
  if (!Array.isArray(raw)) return
  const valid = raw.filter(
    (a): a is Asset =>
      !!a && typeof a === 'object' && typeof (a as Asset).id === 'string'
  )
  if (valid.length === 0) return

  const state = useVault.getState()
  const existing = new Set(state.assets.map((a) => a.id))
  const fresh = valid.filter((a) => !existing.has(a.id))
  if (fresh.length === 0) return

  // 先写 Dexie（假 userData 的 IndexedDB，随便写），再注入内存态。
  // 写库失败不阻塞注入（截图会话里 Dexie 挂了也不影响界面显示）。
  try {
    await db.assets.bulkPut(fresh)
  } catch {
    /* 假数据注入失败不影响界面 */
  }
  useVault.setState({ assets: [...state.assets, ...fresh] })
}

/**
 * 保存当前内存态的假资产清单给主进程（退出时落盘）。
 *
 * 在截图会话里由外部脚本（或手动）调用：`window.modvault.devAssetsSave(assets)`。
 * 渲染层不主动调用 —— 只有带 `--user-data-dir` 的假 dev 会话才需要保存。
 */
export async function saveDevAssets(assets: Asset[]): Promise<void> {
  const api = window.modvault as unknown as {
    devAssetsSave?: (assets: unknown[]) => Promise<void>
  }
  if (typeof api?.devAssetsSave !== 'function') return
  try {
    await api.devAssetsSave(assets)
  } catch {
    /* 保存失败不影响主流程 */
  }
}

/**
 * DEV 守卫下挂全局注入函数（主进程 `executeJavaScript` 的调用目标）。
 *
 * 判据用 `import.meta.env.DEV`（Vite 渲染层构建期常量）：
 * - 开发态（`electron-vite dev`）= true → 挂全局函数，主进程可注入；
 * - 生产构建 = false → 整段 tree-shake，全局函数不存在。
 *
 * ⚠️ 不能用 `process.env`：Vite 渲染层不注入 `process`（浏览器全局没有它），
 * 直接引用会 `ReferenceError: process is not defined`，整条渲染链路炸掉。
 */
if (import.meta.env.DEV) {
  ;(window as unknown as { __injectDevAssets?: (assets: unknown) => Promise<void> }).__injectDevAssets =
    injectDevAssets
}