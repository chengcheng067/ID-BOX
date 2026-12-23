/**
 * 授权接线源码守卫（2026-12-23 演示时发现两个逻辑缺口后补的回归锁）。
 *
 * 背景（两个缺口，均已在同一天修复）：
 * 1. `license:state` handler 原来每次调 `localState()`（只读本地凭证、不算心跳）→
 *    启动时 `startupVerify()` 的心跳拒绝（吊销 / 被踢 / not_bound）结果只进了日志，
 *    永远到不了门禁 → 被吊销的机器仍按 7 天宽限放行。
 * 2. 门禁「联网重试」按钮调的是同一个 `license:state`（localState）→ 永远还是
 *    offline_expired → 点多少次都出不来；缺一个真的重跑心跳的通道。
 *
 * 本文件钉住修复后的接线，防回退。
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

const readSrc = (rel: string) => fs.readFileSync(path.join(process.cwd(), rel), 'utf8')

describe('licenseWiring · 源码守卫', () => {
  it('① license:state handler 返回运行时快照 licenseState，而不是现调 localState()', () => {
    const src = readSrc('src/main/index.ts')
    const at = src.indexOf('ipcMain.handle(IPC.licenseState')
    expect(at, '找不到 IPC.licenseState 的 handler').toBeGreaterThan(0)
    // 取 handler 起点后 ~360 字符（足够覆盖回调体）
    const block = src.slice(at, at + 360)
    expect(block).toContain('return licenseState')
    expect(block).not.toContain('localState()')
  })

  it('② license:state 首次调用会等启动校验（含心跳）跑完（licenseVerifyInFlight）', () => {
    const src = readSrc('src/main/index.ts')
    const at = src.indexOf('ipcMain.handle(IPC.licenseState')
    const block = src.slice(at, at + 360)
    expect(block).toContain('licenseVerifyInFlight')
    // bootstrap 里必须把 startupVerify 的 promise 挂到该变量上
    const bootAt = src.indexOf('licenseVerifyInFlight = startupVerify()')
    expect(bootAt, 'bootstrap 没有把 startupVerify 挂到 licenseVerifyInFlight').toBeGreaterThan(0)
  })

  it('③ 激活成功会同步刷新快照（licenseState = result）', () => {
    const src = readSrc('src/main/index.ts')
    const at = src.indexOf('ipcMain.handle(IPC.licenseActivate')
    expect(at).toBeGreaterThan(0)
    const block = src.slice(at, at + 420)
    expect(block).toContain('licenseState = result')
  })

  it('④ 解绑会同步刷新快照（licenseState = result）', () => {
    const src = readSrc('src/main/index.ts')
    const at = src.indexOf('ipcMain.handle(IPC.licenseUnbind')
    expect(at).toBeGreaterThan(0)
    const block = src.slice(at, at + 260)
    expect(block).toContain('licenseState = result')
  })

  it('⑤ 存在 licenseRetry 通道：ipc / prefetch / main handler 三处齐全', () => {
    const ipc = readSrc('src/shared/ipc.ts')
    expect(ipc).toContain("licenseRetry: 'license:retry'")
    const preload = readSrc('src/preload/index.ts')
    expect(preload).toContain('licenseRetry:')
    const main = readSrc('src/main/index.ts')
    const at = main.indexOf('ipcMain.handle(IPC.licenseRetry')
    expect(at, 'main 没有 IPC.licenseRetry 的 handler').toBeGreaterThan(0)
    const block = main.slice(at, at + 420)
    // 重试必须真的重跑 startupVerify（读凭证→采指纹→心跳→判定）并更新快照
    expect(block).toContain('startupVerify()')
    expect(block).toContain('licenseState = state')
  })

  it('⑥ 门禁 handleRetry 必须调 licenseRetry（不是 licenseState —— 那是原地打转）', () => {
    const src = readSrc('src/renderer/components/LicenseGate.tsx')
    const at = src.indexOf('const handleRetry = useCallback')
    expect(at, '找不到 handleRetry').toBeGreaterThan(0)
    const block = src.slice(at, at + 600)
    expect(block).toContain('licenseRetry()')
    expect(block).not.toContain('licenseState()')
  })

  it('⑦ 解绑成功后设置页通知门禁重新评估（否则软件留在主界面直到重启）', () => {
    const src = readSrc('src/renderer/components/SettingsDialog.tsx')
    const at = src.indexOf('window.modvault.licenseUnbind()')
    expect(at, '找不到解绑调用').toBeGreaterThan(0)
    const block = src.slice(at, at + 520)
    expect(block).toContain('notifyLicenseChanged()')
    expect(block).toContain('onClose()')
  })

  it('⑧ 门禁订阅授权变化信号 + 非激活态重置 leaving（否则退回后的卡片永远透明）', () => {
    const gate = readSrc('src/renderer/components/LicenseGate.tsx')
    expect(gate).toContain('onLicenseChanged(')
    const applyAt = gate.indexOf('const applyState = useCallback')
    expect(applyAt).toBeGreaterThan(0)
    const applyBlock = gate.slice(applyAt, applyAt + 1200)
    expect(applyBlock).toContain('setLeaving(false)')
    // 订阅回调里要重新拉 licenseState 并喂给 applyState
    const subAt = gate.indexOf('onLicenseChanged(')
    const subBlock = gate.slice(subAt, subAt + 600)
    expect(subBlock).toContain('licenseState()')
    expect(subBlock).toContain('applyState(')
  })

  it('⑨ 解绑只在成功时刷新运行时快照（网络失败返回 locked 不能覆盖运行中的已激活态）', () => {
    const src = readSrc('src/main/index.ts')
    const at = src.indexOf('ipcMain.handle(IPC.licenseUnbind')
    expect(at).toBeGreaterThan(0)
    const block = src.slice(at, at + 420)
    expect(block).toContain("if (result.state === 'not_activated') licenseState = result")
  })

  it('⑩ 门禁「微信获取」是可点按钮 + 弹窗放微信二维码（不是死文本）', () => {
    const gate = readSrc('src/renderer/components/LicenseGate.tsx')
    // 复用设置页的微信联系二维码，不另起一张图
    expect(gate).toContain("from '../assets/brand/contact-qr.png'")
    // 按钮可点开弹窗（不再是 <span>私信获取</span> 这种按不动的文本）
    expect(gate).toContain('onClick={() => setContactOpen(true)}')
    expect(gate).toContain('<Modal title="获取激活码"')
    // 弹窗里有二维码 + 微信号复制
    expect(gate).toContain('alt="微信加好友二维码"')
    expect(gate).toContain("WECHAT_ID = 'Grinch0607'")
    expect(gate).toContain('navigator.clipboard.writeText(WECHAT_ID)')
  })
})
