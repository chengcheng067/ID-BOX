/**
 * 授权状态变化信号（渲染层内部广播）。
 *
 * 背景（2026-12-23 dev 实测发现）：在设置页点「解绑本机」成功后，主进程的运行时快照
 * 已经变成 `not_activated`、本地凭证也删了，但门禁 `LicenseGate` 是启动时评估一次就
 * 放行 children 的，**没人通知它重新评估** → 软件留在主界面，要重启才会退回激活窗口。
 *
 * 解绑 / 激活 / 任何授权变化的调用方在成功后调用 `notifyLicenseChanged()`，
 * `LicenseGate` 订阅该信号并重新拉一次 `licenseState()`。
 *
 * 为什么用 DOM 事件而不是 store：授权状态只属于门禁自身（一个组件），不参与持久化，
 * 不必往 Zustand store 里塞一个只读快照（也避免持久化脏数据）。
 */

export const LICENSE_CHANGED_EVENT = 'idbox:license-changed'

/** 通知门禁重新评估授权状态（解绑成功后调用）。 */
export function notifyLicenseChanged(): void {
  window.dispatchEvent(new Event(LICENSE_CHANGED_EVENT))
}

/** 订阅授权变化信号，返回取消订阅函数。 */
export function onLicenseChanged(handler: () => void): () => void {
  window.addEventListener(LICENSE_CHANGED_EVENT, handler)
  return () => window.removeEventListener(LICENSE_CHANGED_EVENT, handler)
}
