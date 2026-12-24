/**
 * 更新检查接线层的 RPC 传参：灰度白名单（2026-12-25 新增）。
 *
 * 背景：后端 `idbox_latest_releases(p_code text default null)` 按 `releases.target_codes`
 * 决定某个版本（内测/灰度）回给谁。客户端在检查更新时要把本机激活码带上；
 * 没有激活码（未激活 / 无凭证）就和旧客户端一样只发 `{}`，只能拿到公开版。
 */
import { describe, expect, it, vi } from 'vitest'
import { fetchCloudRelease, type ReleaseRpcClient } from '../src/main/releaseService'

type RpcCall = { fn: string; args: Record<string, unknown> }

function stubRpc(rows: unknown[]): { client: ReleaseRpcClient; calls: RpcCall[] } {
  const calls: RpcCall[] = []
  const client: ReleaseRpcClient = {
    database: {
      rpc: vi.fn(async (fn: string, args: Record<string, unknown>) => {
        calls.push({ fn, args })
        return { data: rows, error: null }
      })
    }
  }
  return { client, calls }
}

const PUB_RELEASE = {
  version: '1.4.0',
  notes: '## v1.4.0\n\n- 公开版说明',
  exe_url: 'https://example.com/IDBOX-Setup-1.4.0.exe',
  zip_url: 'https://example.com/IDBOX-Setup-1.4.0.zip',
  published: true,
  created_at: '2026-12-24T01:08:51+08:00'
}

describe('fetchCloudRelease · 灰度白名单传参', () => {
  it('有激活码 → 调 RPC 带 p_code（trim + 大写）', async () => {
    const { client, calls } = stubRpc([PUB_RELEASE])
    await fetchCloudRelease({ current: '1.3.0', rpcClient: client, code: '  idb-6bb1-e6b5-11fa ' })
    expect(calls).toHaveLength(1)
    expect(calls[0].fn).toBe('idbox_latest_releases')
    expect(calls[0].args).toEqual({ p_code: 'IDB-6BB1-E6B5-11FA' })
  })

  it('无激活码（null / undefined / 空串）→ 只传 {}（公开版行为，兼容旧客户端）', async () => {
    for (const code of [undefined, null, '', '   ']) {
      const { client, calls } = stubRpc([PUB_RELEASE])
      await fetchCloudRelease({ current: '1.3.0', rpcClient: client, code })
      expect(calls[0].args).toEqual({})
    }
  })

  it('带码时仍正常解析返回行（发布版本 + 说明）', async () => {
    const { client } = stubRpc([PUB_RELEASE])
    const info = await fetchCloudRelease({
      current: '1.3.0',
      rpcClient: client,
      code: 'IDB-6BB1-E6B5-11FA'
    })
    expect(info.error).toBeNull()
    expect(info.hasUpdate).toBe(true)
    expect(info.latest).toBe('1.4.0')
    expect(info.assetUrl).toBe('https://example.com/IDBOX-Setup-1.4.0.zip')
  })

  it('RPC 报错 → 折进 UpdateInfo.error，不抛', async () => {
    const client: ReleaseRpcClient = {
      database: { rpc: vi.fn(async () => ({ data: null, error: { message: 'boom' } })) }
    }
    const info = await fetchCloudRelease({ current: '1.3.0', rpcClient: client, code: 'IDB-XXXX' })
    expect(info.error).toBe('network')
    expect(info.hasUpdate).toBe(false)
  })
})
