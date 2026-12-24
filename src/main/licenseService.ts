/**
 * 授权服务接线层 —— 把 license.ts（纯逻辑）+ licenseFingerprint.ts（指纹）
 * + WorkBuddy SDK + 磁盘凭证 串成可用的主进程服务。
 *
 * 职责：
 * 1. 启动时：读凭证 → 采指纹 → 联网心跳 → 判定 → 落盘/锁定
 * 2. 激活：输码 → 采指纹 → 调后端 activate → 落盘凭证
 * 3. 解绑：调后端 unbind → 删本地凭证
 * 4. IPC：暴露 license:getState / license:activate / license:unbind 给渲染层
 *
 * 工程纪律同 updateCheck.ts：永不抛异常、依赖可注入、单测不碰真实后端。
 */

import fs from 'node:fs'
import path from 'node:path'
import { app } from 'electron'
import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { createWorkBuddyCloud } from '@tencent-ai/workbuddy-cloud-sdk'
import { collectFingerprint, type CommandRunner } from './licenseFingerprint'
import {
  decideLicense,
  lockMessage,
  refreshCredential,
  verifyCredential,
  type LicenseCredential,
  type LicenseDecision,
  type LicenseRpcClient,
  type LicenseRpcResult
} from './license'

// ── 后端配置（publicConfig，激活时由 WorkBuddy 分配） ─────────────

const PUBLIC_CONFIG = {
  endpoint: 'https://idbox.app.workbuddy.host',
  publishableKey: 'wbpk_tXw84PWpyL4izJsB2zhIeV_gkHAxhIXL2pWjIdLRChGXVZiGTkwyrk1'
}

// ── 命令执行器（生产实现） ─────────────────────────────────────

/**
 * ⚠️ 必须用 `execFileSync(cmd, args)` 而不是 `execSync(\`${cmd} ${args.join(' ')}\`)`：
 * 后者会把参数拼成一条命令行交给 cmd.exe，PowerShell 里的 `|` 会被 cmd 当管道拆开
 * （`Get-CimInstance ... | Select-Object ...` → `Select-Object` 被当成命令 → 直接失败）。
 * Windows 11 24H2 起 `wmic` 已移除，指纹只能靠 PowerShell 兜底，拼串写法会让
 * 主板/系统盘序列号永远取不到（2026-12-23 dev 实测：wmic ENOENT + 拼串 ps 报
 * “Select-Object 不是内部或外部命令”）。execFileSync 按 argv 传参、不经 shell，管道正常。
 */
const runCommand: CommandRunner = (cmd, args) => {
  try {
    const out = execFileSync(cmd, args, {
      encoding: 'utf-8',
      timeout: 5000,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'ignore']
    })
    return out
  } catch {
    return null
  }
}

// ── SDK client（懒初始化，单例） ─────────────────────────────

let cloudClient: LicenseRpcClient | null = null

function getCloud(): LicenseRpcClient {
  if (!cloudClient) {
    const cloud = createWorkBuddyCloud(PUBLIC_CONFIG)
    cloudClient = cloud as unknown as LicenseRpcClient
  }
  return cloudClient
}

/** 暴露 SDK client 给 releaseService 复用（避免重复初始化） */
export function getSdkClient(): LicenseRpcClient {
  return getCloud()
}

// ── 凭证文件路径 ─────────────────────────────────────────────

function credPath(): string {
  // dev（未打包）用独立凭证文件：测试态（沙箱里读不到 MachineGuid）算出的指纹与安装版不同，
  // 共用 license.json 会互相触发 hardware_changed → 互删凭证。安装版仍只认 license.json。
  const file = app.isPackaged ? 'license.json' : 'license.dev.json'
  return path.join(app.getPath('userData'), file)
}

function readCredential(): LicenseCredential | null {
  try {
    const raw = fs.readFileSync(credPath(), 'utf-8')
    const parsed = JSON.parse(raw)
    if (
      typeof parsed?.code === 'string' &&
      typeof parsed?.machineFp === 'string' &&
      typeof parsed?.lastVerifiedAt === 'number' &&
      typeof parsed?.sig === 'string'
    ) {
      return parsed as LicenseCredential
    }
    return null
  } catch {
    return null
  }
}

/**
 * 本机激活码（只读本地 `license.json`，不联网）。
 * 用途：更新检查时随 RPC 上报，后端按 `target_codes` 白名单决定是否把灰度/内测版本
 * 推给这台机器；未激活 / 无凭证 → null（行为与旧客户端一致，只拿到公开版）。
 */
export function storedLicenseCode(): string | null {
  const cred = readCredential()
  return cred ? cred.code : null
}

function writeCredential(cred: LicenseCredential): void {
  try {
    fs.writeFileSync(credPath(), JSON.stringify(cred, null, 2), 'utf-8')
  } catch {
    // 落盘失败不阻断（内存里还有），下次启动重新验证
  }
}

function deleteCredential(): void {
  try {
    fs.unlinkSync(credPath())
  } catch {
    // 文件不存在也无所谓
  }
}

// ── 指纹采集（生产） ─────────────────────────────────────────

function sha256(input: string): string {
  return createHash('sha256').update(input).digest('hex')
}

function currentFingerprint() {
  return collectFingerprint(runCommand, sha256)
}

// ── 核心服务 ─────────────────────────────────────────────

export interface LicenseState {
  /** 当前状态 */
  state: 'activated' | 'locked' | 'offline_expired' | 'not_activated'
  /** 原因（渲染层显示文案用） */
  reason: string
  /** 用户可见文案 */
  message: string
  /** 已绑定的激活码（脱敏：只显示前 4 位 + 后 4 位） */
  maskedCode: string | null
  /** 设备绑定数（从后端拿，失败为 null） */
  deviceCount: number | null
}

/**
 * 启动验证：读凭证 → 采指纹 → 联网心跳 → 判定。
 * 这是 app.whenReady() 后、窗口创建前调用的入口。
 */
async function runStartupVerify(): Promise<LicenseState> {
  const cred = readCredential()
  const fp = currentFingerprint()

  // 指纹采集失败 → 无法验证，要求联网重新激活
  if (!fp.fp) {
    return lockedState('invalid_code', '无法采集本机指纹，请重新激活')
  }

  // 凭证里的指纹和当前不一致 → 硬件变了，要求重新激活
  if (cred && cred.machineFp !== fp.fp) {
    deleteCredential()
    return { state: 'not_activated', reason: 'hardware_changed', message: '本机硬件已变更，请重新激活', maskedCode: null, deviceCount: null }
  }

  // 尝试联网心跳
  let heartbeat: LicenseRpcResult | null = null
  if (cred) {
    try {
      const { data, error } = await getCloud().database.rpc('idbox_heartbeat', {
        p_code: cred.code,
        p_machine_fp: fp.fp,
        p_app_version: app.getVersion()
      })
      if (!error && data && typeof data === 'object') {
        heartbeat = data as LicenseRpcResult
      }
    } catch {
      // 网络失败 → heartbeat 保持 null，走宽限期判定
    }
  }

  const decision = decideLicense(cred, Date.now(), heartbeat)

  // 联网成功 → 刷新凭证落盘
  if (decision.state === 'activated' && heartbeat) {
    const newCred = refreshCredential(cred!.code, fp.fp, Date.now())
    writeCredential(newCred)
  }

  return stateFromDecision(decision, cred)
}

/**
 * 启动验证入口（对外保持原名）。
 *
 * 测试便利（仅 dev，`!app.isPackaged`）：仍未激活且启动时带了环境变量
 * `IDBOX_DEV_LICENSE_CODE` → 自动用该激活码走一次激活，成功后直接进主页，
 * 不用每次测试手敲激活码。安装版没有这个分支（环境变量被忽略）。
 * 激活失败（码错 / 设备超限 / 断网）就照常回落到激活页。
 */
export async function startupVerify(): Promise<LicenseState> {
  const state = await runStartupVerify()
  if (state.state !== 'activated' && !app.isPackaged) {
    const devCode = (process.env.IDBOX_DEV_LICENSE_CODE || '').trim()
    if (devCode) {
      const activated = await activate(devCode)
      if (activated.state === 'activated') return activated
      return state
    }
  }
  return state
}

/**
 * 激活：输码 → 调后端 → 落盘凭证。
 */
export async function activate(code: string): Promise<LicenseState> {
  // 激活码统一大写匹配：后端 licenses.code 存的是大写（IDB-XXXX-XXXX-XXXX），
  // 用户手敲/从聊天里复制小写也能激活（2026-12-23 顺手修：之前 `code = p_code` 精确比较会判无效）。
  const trimmed = code.trim().toUpperCase()
  if (!trimmed) return lockedState('invalid_code', '请输入激活码')

  const fp = currentFingerprint()
  if (!fp.fp) {
    return lockedState('invalid_code', '无法采集本机指纹，请重试')
  }

  try {
    const { data, error } = await getCloud().database.rpc('idbox_activate', {
      p_code: trimmed,
      p_machine_fp: fp.fp,
      p_machine_label: fp.label,
      p_app_version: app.getVersion()
    })
    if (error) {
      return lockedState('invalid_code', '网络异常，请检查网络连接后重试')
    }
    const result = data as LicenseRpcResult
    if (!result.ok) {
      return lockedState(result.reason, lockMessage(result.reason))
    }
    // 激活成功 → 落盘凭证
    const cred = refreshCredential(trimmed, fp.fp, Date.now())
    writeCredential(cred)
    return {
      state: 'activated',
      reason: 'ok',
      message: '激活成功',
      maskedCode: maskCode(trimmed),
      deviceCount: null
    }
  } catch {
    return lockedState('invalid_code', '网络异常，请检查网络连接后重试')
  }
}

/**
 * 解绑本机：调后端 → 删本地凭证。
 */
export async function unbind(): Promise<LicenseState> {
  const cred = readCredential()
  if (!cred) {
    return { state: 'not_activated', reason: 'not_activated', message: '当前未激活', maskedCode: null, deviceCount: null }
  }

  const fp = currentFingerprint()
  try {
    const { data, error } = await getCloud().database.rpc('idbox_unbind', {
      p_code: cred.code,
      p_machine_fp: fp.fp || cred.machineFp
    })
    if (error) {
      return lockedState('invalid_code', '网络异常，请检查网络连接后重试')
    }
    const result = data as LicenseRpcResult
    if (!result.ok) {
      return lockedState(result.reason, lockMessage(result.reason))
    }
    // 解绑成功 → 删本地凭证
    deleteCredential()
    return { state: 'not_activated', reason: 'unbound', message: '已解绑本机，请重新激活', maskedCode: null, deviceCount: null }
  } catch {
    return lockedState('invalid_code', '网络异常，请检查网络连接后重试')
  }
}

/**
 * 查询当前状态（不联网，只读本地凭证 + 签名校验）。
 * 渲染层打开设置页时用，避免每次开设置都打后端。
 */
export function localState(): LicenseState {
  const cred = readCredential()
  if (!cred) {
    return { state: 'not_activated', reason: 'not_activated', message: '未激活', maskedCode: null, deviceCount: null }
  }
  if (!verifyCredential(cred)) {
    return lockedState('invalid_code', '授权凭证异常，请联网重新验证')
  }
  const decision = decideLicense(cred, Date.now(), null)
  return stateFromDecision(decision, cred)
}

// ── 辅助 ─────────────────────────────────────────────

function stateFromDecision(decision: LicenseDecision, cred: LicenseCredential | null): LicenseState {
  const masked = cred ? maskCode(cred.code) : null
  switch (decision.state) {
    case 'activated':
      return {
        state: 'activated',
        reason: decision.reason,
        message: decision.reason === 'grace' ? '离线宽限期内，可正常使用' : '已激活',
        maskedCode: masked,
        deviceCount: null
      }
    case 'locked':
      return lockedState(decision.reason, lockMessage(decision.reason), masked)
    case 'offline_expired':
      return lockedState('grace_expired', lockMessage('grace_expired'), masked)
    case 'not_activated':
      return { state: 'not_activated', reason: 'not_activated', message: '未激活', maskedCode: null, deviceCount: null }
  }
}

function lockedState(reason: string, message: string, masked: string | null = null): LicenseState {
  return { state: 'locked', reason, message, maskedCode: masked, deviceCount: null }
}

function maskCode(code: string): string {
  if (code.length <= 8) return code
  return `${code.slice(0, 4)}…${code.slice(-4)}`
}
