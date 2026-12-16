/**
 * ID BOX 授权核心 —— 纯函数 + 可注入依赖，零第三方运行时依赖。
 *
 * 职责（与 updateCheck.ts 同一套工程纪律）：
 * 1. **永不抛异常**：所有网络/存储失败折进结果对象，调用方按 `reason` 分支。
 * 2. **依赖全注入**：SDK client、文件读写、时间、哈希全部可传桩，单测不碰真实后端。
 * 3. **离线宽限靠签名凭证**：本地存 `{code, machineFp, lastVerifiedAt, sig}`，
 *    `sig = HMAC-SHA256(secret, payload)`。用户改 `lastVerifiedAt` 会导致 sig 校验失败
 *    → 视为凭证被篡改 → 要求联网重新验证。secret 打进二进制（防君子不防小人，
 *    但能挡住"改个时间字段就无限离线"的脚本小子）。
 *
 * 状态机：
 *   未激活 → 输码激活（联网）→ 已激活
 *   已激活 → 启动心跳（联网）→ 放行 / 被踢（device_limit / kicked）
 *   已激活 → 断网 → 宽限期内（≤7 天）放行；超期 → 锁定，必须联网
 *   已激活 → 解绑本机 → 回到未激活
 */

import { createHmac } from 'node:crypto'

// ── 常量 ─────────────────────────────────────────────

/** 离线宽限期：7 天（毫秒）。用户 2026-12-16 拍板。 */
export const OFFLINE_GRACE_MS = 7 * 24 * 60 * 60 * 1000

/** 凭证签名 secret。⚠️ 这个值进二进制，改动会让所有老凭证失效（视为篡改→要求重新联网）。 */
export const LICENSE_SECRET = 'idbox-license-v1-20261216'

/** 凭证文件在 userData 下的文件名 */
export const LICENSE_FILE_NAME = 'license.json'

// ── 类型 ─────────────────────────────────────────────

/** 本地凭证（落盘 JSON） */
export interface LicenseCredential {
  /** 激活码 */
  code: string
  /** 机器码指纹 */
  machineFp: string
  /** 最后一次成功联网验证的时间戳（ms） */
  lastVerifiedAt: number
  /** HMAC-SHA256 签名（hex），防篡改 */
  sig: string
}

/** 授权判定结果 */
export type LicenseDecision =
  | { state: 'activated'; reason: 'ok' | 'grace' }
  | { state: 'locked'; reason: 'invalid_code' | 'device_limit' | 'not_bound' | 'kicked' | 'revoked' }
  | { state: 'offline_expired'; reason: 'grace_expired' }
  | { state: 'not_activated' }

/** 后端 RPC 返回（与云端函数对齐） */
export interface LicenseRpcResult {
  ok: boolean
  reason: string
  license_id?: number
  bound?: boolean
  device_count?: number
  limit?: number
}

/**
 * 可注入的 SDK 形状（只用到 rpc，避免依赖完整类型）。
 *
 * ⚠️ `error` 的类型必须与 `releaseService.ts` 的 `ReleaseRpcClient` 一致
 * （`{ message: string } | null`），否则 `index.ts` 把同一个 `getSdkClient()`
 * 同时喂给两个模块时会 TS2322（2026-12-17 实测踩过）。
 *
 * 为什么是 `{ message: string } | null` 而不是 `unknown`：
 * SDK 的 `database.rpc` 是 PostgREST 语义，`await` 后得 `{ data, error }`，
 * `error` 是 PostgREST 的错误对象（必有 `message`）；`null` 表示无错误。
 * 本模块只把 `error` 当布尔用（`if (error)` → 中文兜底文案），不读 `.message`，
 * 所以收窄类型不会丢信息；真正要读 message 的地方（releaseService）本来就这么声明。
 */
export interface LicenseRpcClient {
  database: {
    rpc(fn: string, args: Record<string, unknown>): Promise<{ data: unknown; error: { message: string } | null }>
  }
}

// ── 签名 ─────────────────────────────────────────────

/** 计算凭证签名 */
export function signCredential(code: string, machineFp: string, lastVerifiedAt: number): string {
  const payload = `${code}|${machineFp}|${lastVerifiedAt}`
  return createHmac('sha256', LICENSE_SECRET).update(payload).digest('hex')
}

/** 校验凭证签名 */
export function verifyCredential(cred: LicenseCredential): boolean {
  return signCredential(cred.code, cred.machineFp, cred.lastVerifiedAt) === cred.sig
}

// ── 核心判定 ─────────────────────────────────────────

/**
 * 启动时的授权判定（纯函数，不做 IO）。
 *
 * @param cred 本地凭证（null = 从未激活）
 * @param now 当前时间戳（ms）
 * @param heartbeat 后端心跳结果（null = 本次没联网/网络失败）
 * @returns 判定结果
 */
export function decideLicense(
  cred: LicenseCredential | null,
  now: number,
  heartbeat: LicenseRpcResult | null
): LicenseDecision {
  // 没激活过
  if (!cred) return { state: 'not_activated' }

  // 凭证被篡改（sig 不匹配）→ 视为无效，要求重新联网验证
  if (!verifyCredential(cred)) {
    return { state: 'locked', reason: 'invalid_code' }
  }

  // 联网了：以后端结果为准
  if (heartbeat) {
    if (!heartbeat.ok) {
      // 后端明确拒绝
      return { state: 'locked', reason: mapRejectReason(heartbeat.reason) }
    }
    // 后端放行：刷新凭证时间戳（调用方负责落盘）
    return { state: 'activated', reason: 'ok' }
  }

  // 没联网：看宽限期
  const elapsed = now - cred.lastVerifiedAt
  if (elapsed <= OFFLINE_GRACE_MS) {
    return { state: 'activated', reason: 'grace' }
  }
  return { state: 'offline_expired', reason: 'grace_expired' }
}

/** 锁定态的 reason 枚举（从 LicenseDecision 提取，避免手写漂移） */
type LockedReason = Extract<LicenseDecision, { state: 'locked' }>['reason']

/** 后端拒绝原因 → 本地状态机原因 */
function mapRejectReason(r: string): LockedReason {
  switch (r) {
    case 'invalid_code': return 'invalid_code'
    case 'device_limit': return 'device_limit'
    case 'not_bound': return 'not_bound'
    case 'kicked_other': return 'kicked'
    case 'revoked': return 'revoked'
    default: return 'invalid_code'
  }
}

/**
 * 心跳成功后生成新凭证（刷新 lastVerifiedAt）。
 * 调用方应把这个写回磁盘。
 */
export function refreshCredential(code: string, machineFp: string, now: number): LicenseCredential {
  return {
    code,
    machineFp,
    lastVerifiedAt: now,
    sig: signCredential(code, machineFp, now)
  }
}

// ── 用户可见文案 ─────────────────────────────────────

/** 锁定原因 → 给用户看的一句话（渲染层直接显示） */
export function lockMessage(reason: string): string {
  switch (reason) {
    case 'invalid_code': return '激活码无效或已被吊销，请重新输入'
    case 'device_limit': return '该激活码已绑定 2 台设备，请在旧设备上解绑或联系卖家'
    case 'not_bound': return '此设备未绑定该激活码，请重新激活'
    case 'kicked': return '该激活码设备数超限，本机已被下线，请重新激活或联系卖家'
    case 'revoked': return '激活码已被吊销，请联系卖家'
    case 'grace_expired': return '离线超过 7 天，请联网验证后继续使用'
    default: return '授权验证失败，请联网后重试'
  }
}
