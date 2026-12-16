/**
 * 授权系统纯逻辑单测（license.ts + licenseFingerprint.ts）。
 * 不碰真实后端、不碰磁盘、不跑命令 —— 全部传桩。
 */
import { describe, expect, it } from 'vitest'
import { createHmac } from 'node:crypto'
import {
  decideLicense,
  lockMessage,
  OFFLINE_GRACE_MS,
  refreshCredential,
  signCredential,
  verifyCredential,
  type LicenseCredential,
  type LicenseRpcResult
} from '../src/main/license'
import { collectFingerprint, type CommandRunner } from '../src/main/licenseFingerprint'

// ── 工具 ─────────────────────────────────────────────

const NOW = 1700000000000
const CODE = 'TEST-CODE-1234'
const FP = 'ABCD1234EF GH5678'

function makeCred(overrides: Partial<LicenseCredential> = {}): LicenseCredential {
  const code = overrides.code ?? CODE
  const machineFp = overrides.machineFp ?? FP
  const lastVerifiedAt = overrides.lastVerifiedAt ?? NOW
  return {
    code,
    machineFp,
    lastVerifiedAt,
    sig: signCredential(code, machineFp, lastVerifiedAt)
  }
}

function hb(overrides: Partial<LicenseRpcResult> = {}): LicenseRpcResult {
  return { ok: true, reason: 'ok', ...overrides }
}

// ── 签名 ─────────────────────────────────────────────

describe('signCredential / verifyCredential', () => {
  it('签名确定性：同输入同输出', () => {
    const a = signCredential(CODE, FP, NOW)
    const b = signCredential(CODE, FP, NOW)
    expect(a).toBe(b)
  })

  it('签名与 HMAC-SHA256 一致', () => {
    const expected = createHmac('sha256', 'idbox-license-v1-20261216')
      .update(`${CODE}|${FP}|${NOW}`)
      .digest('hex')
    expect(signCredential(CODE, FP, NOW)).toBe(expected)
  })

  it('verify 通过正常凭证', () => {
    expect(verifyCredential(makeCred())).toBe(true)
  })

  it('verify 拒绝被篡改的 lastVerifiedAt', () => {
    const cred = makeCred()
    cred.lastVerifiedAt = NOW - OFFLINE_GRACE_MS - 1000 // 改时间想无限离线
    expect(verifyCredential(cred)).toBe(false)
  })

  it('verify 拒绝被篡改的 code', () => {
    const cred = makeCred()
    cred.code = 'HACKED'
    expect(verifyCredential(cred)).toBe(false)
  })
})

// ── decideLicense 状态机 ─────────────────────────────

describe('decideLicense', () => {
  it('无凭证 → not_activated', () => {
    expect(decideLicense(null, NOW, null)).toEqual({ state: 'not_activated' })
  })

  it('凭证被篡改 → locked/invalid_code（不看宽限期）', () => {
    const cred = makeCred()
    cred.sig = 'tampered'
    expect(decideLicense(cred, NOW, null)).toEqual({ state: 'locked', reason: 'invalid_code' })
  })

  it('联网心跳成功 → activated/ok', () => {
    expect(decideLicense(makeCred(), NOW, hb())).toEqual({ state: 'activated', reason: 'ok' })
  })

  it('联网心跳被拒 device_limit → locked/device_limit', () => {
    expect(decideLicense(makeCred(), NOW, hb({ ok: false, reason: 'device_limit' }))).toEqual({
      state: 'locked',
      reason: 'device_limit'
    })
  })

  it('联网心跳被拒 not_bound → locked/not_bound', () => {
    expect(decideLicense(makeCred(), NOW, hb({ ok: false, reason: 'not_bound' }))).toEqual({
      state: 'locked',
      reason: 'not_bound'
    })
  })

  it('联网心跳被拒 kicked_other → locked/kicked', () => {
    expect(decideLicense(makeCred(), NOW, hb({ ok: false, reason: 'kicked_other' }))).toEqual({
      state: 'locked',
      reason: 'kicked'
    })
  })

  it('断网但在宽限期内 → activated/grace', () => {
    const cred = makeCred({ lastVerifiedAt: NOW - OFFLINE_GRACE_MS + 1000 })
    expect(decideLicense(cred, NOW, null)).toEqual({ state: 'activated', reason: 'grace' })
  })

  it('断网刚好在宽限期边界 → activated/grace（≤ 判定）', () => {
    const cred = makeCred({ lastVerifiedAt: NOW - OFFLINE_GRACE_MS })
    expect(decideLicense(cred, NOW, null)).toEqual({ state: 'activated', reason: 'grace' })
  })

  it('断网超宽限期 → offline_expired/grace_expired', () => {
    const cred = makeCred({ lastVerifiedAt: NOW - OFFLINE_GRACE_MS - 1 })
    expect(decideLicense(cred, NOW, null)).toEqual({ state: 'offline_expired', reason: 'grace_expired' })
  })

  it('联网成功优先于宽限期（即使凭证很旧）', () => {
    const cred = makeCred({ lastVerifiedAt: NOW - OFFLINE_GRACE_MS - 999_999 })
    expect(decideLicense(cred, NOW, hb())).toEqual({ state: 'activated', reason: 'ok' })
  })
})

// ── refreshCredential ────────────────────────────────

describe('refreshCredential', () => {
  it('生成新凭证且签名正确', () => {
    const cred = refreshCredential(CODE, FP, NOW + 1000)
    expect(cred.code).toBe(CODE)
    expect(cred.machineFp).toBe(FP)
    expect(cred.lastVerifiedAt).toBe(NOW + 1000)
    expect(verifyCredential(cred)).toBe(true)
  })
})

// ── lockMessage ──────────────────────────────────────

describe('lockMessage', () => {
  it('每个 reason 都有非空文案', () => {
    const reasons = ['invalid_code', 'device_limit', 'not_bound', 'kicked', 'revoked', 'grace_expired']
    for (const r of reasons) {
      expect(lockMessage(r).length).toBeGreaterThan(0)
    }
  })

  it('未知 reason 有兜底文案', () => {
    expect(lockMessage('whatever').length).toBeGreaterThan(0)
  })
})

// ── collectFingerprint ───────────────────────────────

describe('collectFingerprint', () => {
  const sha256 = (input: string) => createHmac('sha256', 'test').update(input).digest('hex')

  it('三项全采集成功 → 16 位大写指纹', () => {
    // 用 PowerShell 路径（wmic 在 Win11 24H2 被移除）
    const runPs: CommandRunner = (cmd, args) => {
      if (cmd === 'powershell' && args[2]?.includes('BaseBoard')) return '\r\nSerial Number\r\n123456789\r\n'
      if (cmd === 'powershell' && args[2]?.includes('DiskDrive')) return '\r\nSerial Number\r\n987654321\r\n'
      if (cmd === 'reg') return '\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\Microsoft\\Cryptography\r\n    MachineGuid    REG_SZ    abc-def-123\r\n'
      return null
    }
    const result = collectFingerprint(runPs, sha256)
    expect(result.fp).toMatch(/^[A-F0-9]{16}$/)
    expect(result.parts.board).toBe(true)
    expect(result.parts.disk).toBe(true)
    expect(result.parts.guid).toBe(true)
    expect(result.label).toContain('MB:')
  })

  it('全失败 → 空指纹', () => {
    const run: CommandRunner = () => null
    const result = collectFingerprint(run, sha256)
    expect(result.fp).toBe('')
    expect(result.parts.board).toBe(false)
  })

  it('只有 MachineGuid → 仍能出指纹', () => {
    const run: CommandRunner = (cmd) => {
      if (cmd === 'reg') return '    MachineGuid    REG_SZ    guid-only-123\r\n'
      return null
    }
    const result = collectFingerprint(run, sha256)
    expect(result.fp).toMatch(/^[A-F0-9]{16}$/)
    expect(result.parts.guid).toBe(true)
    expect(result.parts.board).toBe(false)
  })

  it('wmic 输出含表头行时正确跳过', () => {
    const run: CommandRunner = (cmd) => {
      if (cmd === 'wmic') return 'Serial Number\r\nABC123\r\n'
      if (cmd === 'reg') return '    MachineGuid    REG_SZ    x-y-z\r\n'
      return null
    }
    const result = collectFingerprint(run, sha256)
    expect(result.fp).toMatch(/^[A-F0-9]{16}$/)
    expect(result.parts.board).toBe(true)
  })
})
