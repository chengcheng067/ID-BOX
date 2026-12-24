/**
 * F04 `.idbox-used.json` 词表契约单测（`environment: 'node'`，零 Node/electron 依赖污染）。
 *
 * 覆盖：合法 / 损坏 JSON / 字段缺失 / 超 1 MB / 非法字符 / 侧车排除守卫。
 * 契约源：`docs/76 §5.1:287-333`、`docs/76 §4.5:240-256`。
 */
import { describe, expect, it } from 'vitest'

import {
  isUsedSidecar,
  parseUsedVocabulary,
  parseUsedVocabularyText,
  USED_SIDECAR_MARKER,
  USED_SIDECAR_NAME,
  USED_VOCABULARY_API_VERSION,
  USED_VOCABULARY_MAX_BYTES,
  type UsedVocabulary
} from '../src/shared/usedVocabulary'

const ASSET_ID = '7c2e8a10-9b4f-4c1e-8a3d-5f6e7d8c9b0a'
const SKP_IDENTITY = `path:${'9f4b'.padEnd(64, 'a')}`
const SKP_FINGERPRINT = `sha256:${'3a1c'.padEnd(64, 'b')}`

/** 逐字对应 `docs/76 §5.1:291-308` 的磁盘契约样例 */
const VALID: UsedVocabulary = {
  apiVersion: 1,
  sidecar: 'idbox-used-v1',
  assetId: ASSET_ID,
  updatedAt: '2026-12-24T17:56:00+08:00',
  records: [
    {
      projectFolder: 'D:\\Projects\\3.千山茶屋',
      skpIdentity: SKP_IDENTITY,
      skpFingerprint: SKP_FINGERPRINT,
      assetId: ASSET_ID,
      at: '2026-12-24T17:54:12+08:00',
      pluginVersion: '1.3.0'
    }
  ]
}

function clone(): UsedVocabulary {
  return JSON.parse(JSON.stringify(VALID)) as UsedVocabulary
}

describe('isUsedSidecar：固定名侧车排除守卫', () => {
  it('只认 `.idbox-used.json` 单段文件名（大小写不敏感，兼容 Windows NTFS）', () => {
    expect(USED_SIDECAR_NAME).toBe('.idbox-used.json')
    expect(isUsedSidecar('.idbox-used.json')).toBe(true)
    expect(isUsedSidecar('.IDBOX-USED.JSON')).toBe(true)
    expect(isUsedSidecar('.Idbox-Used.Json')).toBe(true)
  })

  it('反例：中间态 / 相似名 / 带路径 / 空串一律 false', () => {
    expect(isUsedSidecar('.idbox-used.json.tmp')).toBe(false)
    expect(isUsedSidecar('idbox-used.json')).toBe(false)
    expect(isUsedSidecar('.idbox-used.json.bak')).toBe(false)
    expect(isUsedSidecar('.idbox-used.json ')).toBe(false)
    expect(isUsedSidecar('a/.idbox-used.json')).toBe(false)
    expect(isUsedSidecar('..\\.idbox-used.json')).toBe(false)
    expect(isUsedSidecar('index.json')).toBe(false)
    expect(isUsedSidecar('')).toBe(false)
  })
})

describe('parseUsedVocabulary：合法样例', () => {
  it('契约样例原样通过，字段逐项一致', () => {
    const r = parseUsedVocabulary(clone())
    expect(r.ok).toBe(true)
    if (!r.ok) return
    expect(r.vocabulary).toEqual(VALID)
    expect(r.vocabulary.apiVersion).toBe(USED_VOCABULARY_API_VERSION)
    expect(r.vocabulary.sidecar).toBe(USED_SIDECAR_MARKER)
  })

  it('空 records 是结构合法的词表（尚未写入任何有效记录）', () => {
    const v = clone()
    v.records = []
    const r = parseUsedVocabulary(v)
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.vocabulary.records).toEqual([])
  })

  it('正斜杠绝对路径 + `Z` 时区 + 多条不同 skp 记录通过', () => {
    const v = clone()
    v.updatedAt = '2026-12-24T09:56:00Z'
    v.records.push({
      ...v.records[0]!,
      projectFolder: 'D:/Projects/3.千山茶屋',
      skpIdentity: `path:${'c'.repeat(64)}`,
      skpFingerprint: `sha256:${'d'.repeat(64)}`,
      at: '2026-12-25T10:00:00+08:00'
    })
    const r = parseUsedVocabulary(v)
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.vocabulary.records).toHaveLength(2)
  })

  it('字符串字段 trim 后入库（盘上可能出现首尾空白）', () => {
    const v = clone()
    v.assetId = ` ${ASSET_ID} `
    v.records[0]!.assetId = ` ${ASSET_ID} `
    v.records[0]!.projectFolder = '  D:\\Projects\\3.千山茶屋  '
    const r = parseUsedVocabulary(v)
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.vocabulary.records[0]!.projectFolder).toBe('D:\\Projects\\3.千山茶屋')
  })
})

describe('parseUsedVocabulary：判废真值表（字段缺失 / 损坏 / 非法字符）', () => {
  const cases: Array<{ name: string; raw: unknown; keyword: string }> = [
    { name: 'null（截断空文件）', raw: null, keyword: '不是一个 JSON 对象' },
    { name: '数组（把多条词表拼成数组）', raw: [VALID], keyword: '不是一个 JSON 对象' },
    { name: '字符串', raw: JSON.stringify(VALID), keyword: '不是一个 JSON 对象' },
    { name: '数字', raw: 1, keyword: '不是一个 JSON 对象' },
    { name: 'apiVersion 缺失', raw: { ...clone(), apiVersion: undefined }, keyword: 'apiVersion' },
    { name: 'apiVersion 是 2', raw: { ...clone(), apiVersion: 2 }, keyword: 'apiVersion' },
    { name: 'apiVersion 是字符串 "1"', raw: { ...clone(), apiVersion: '1' }, keyword: 'apiVersion' },
    { name: 'sidecar 标记缺失', raw: { ...clone(), sidecar: undefined }, keyword: 'sidecar' },
    { name: 'sidecar 标记写错', raw: { ...clone(), sidecar: 'idbox-used-v2' }, keyword: 'sidecar' },
    { name: '顶层 assetId 缺失', raw: { ...clone(), assetId: undefined }, keyword: 'assetId 缺失' },
    { name: '顶层 assetId 含路径分隔符', raw: { ...clone(), assetId: '../evil' }, keyword: '非法字符' },
    { name: '顶层 assetId 含 Windows 保留字符 *', raw: { ...clone(), assetId: 'a*b' }, keyword: '非法字符' },
    { name: '顶层 assetId 含控制字符', raw: { ...clone(), assetId: 'a\u0007b' }, keyword: '非法字符' },
    { name: '顶层 assetId 超过 64 字', raw: { ...clone(), assetId: 'a'.repeat(65) }, keyword: '过长' },
    { name: 'updatedAt 缺失', raw: { ...clone(), updatedAt: undefined }, keyword: 'updatedAt' },
    { name: 'updatedAt 不带时区偏移', raw: { ...clone(), updatedAt: '2026-12-24T17:56:00' }, keyword: 'updatedAt' },
    { name: 'records 缺失', raw: { ...clone(), records: undefined }, keyword: 'records' },
    { name: 'records 不是数组', raw: { ...clone(), records: {} }, keyword: 'records' },
    { name: 'records 元素不是对象', raw: { ...clone(), records: [null] }, keyword: '不是对象' },
    { name: 'record.projectFolder 缺失', raw: recordWith({ projectFolder: undefined }), keyword: 'projectFolder' },
    { name: 'record.projectFolder 是相对路径', raw: recordWith({ projectFolder: 'Projects/3.千山茶屋' }), keyword: 'Windows 绝对路径' },
    { name: 'record.projectFolder 含 Windows 保留字符', raw: recordWith({ projectFolder: 'D:\\Projects\\a|b' }), keyword: '非法字符' },
    { name: 'record.skpIdentity 缺失', raw: recordWith({ skpIdentity: undefined }), keyword: 'skpIdentity' },
    { name: 'record.skpIdentity 形态不对', raw: recordWith({ skpIdentity: 'path:not-a-hash' }), keyword: 'skpIdentity' },
    { name: 'record.skpFingerprint 缺失', raw: recordWith({ skpFingerprint: undefined }), keyword: 'skpFingerprint' },
    { name: 'record.skpFingerprint 形态不对', raw: recordWith({ skpFingerprint: 'md5:1234' }), keyword: 'skpFingerprint' },
    { name: 'record.assetId 缺失', raw: recordWith({ assetId: undefined }), keyword: 'assetId 缺失' },
    { name: 'record.assetId 与顶层不一致', raw: recordWith({ assetId: '11111111-1111-4111-8111-111111111111' }), keyword: '不一致' },
    { name: 'record.at 缺失', raw: recordWith({ at: undefined }), keyword: 'at' },
    { name: 'record.at 不带时区', raw: recordWith({ at: '2026-12-24T17:54:12' }), keyword: 'at' },
    { name: 'record.pluginVersion 缺失', raw: recordWith({ pluginVersion: undefined }), keyword: 'pluginVersion' },
    { name: 'record.pluginVersion 含空格', raw: recordWith({ pluginVersion: '1.3.0 beta' }), keyword: 'pluginVersion' },
    { name: '同 (skpIdentity, assetId) 重复记录', raw: duplicateRecord(), keyword: '重复' }
  ]

  for (const c of cases) {
    it(`判废：${c.name}`, () => {
      const r = parseUsedVocabulary(c.raw)
      expect(r.ok).toBe(false)
      if (r.ok) return
      expect(r.reason).toContain(c.keyword)
    })
  }
})

describe('parseUsedVocabularyText：JSON 损坏与 1 MB 硬上限', () => {
  it('合法序列化文本通过', () => {
    const r = parseUsedVocabularyText(JSON.stringify(VALID))
    expect(r.ok).toBe(true)
    if (r.ok) expect(r.vocabulary).toEqual(VALID)
  })

  it('损坏 JSON / 空串整份跳过，返回人类可读中文 reason', () => {
    expect(parseUsedVocabularyText('{"apiVersion":1,"sidecar":"idbox-used-v').ok).toBe(false)
    expect(parseUsedVocabularyText('').ok).toBe(false)
    const r = parseUsedVocabularyText('not json')
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toContain('JSON 损坏')
  })

  it('超过 1 MiB 整份跳过（按 UTF-8 字节，中文占 3 字节也算）', () => {
    const oversized = `{"pad":"${'中'.repeat(USED_VOCABULARY_MAX_BYTES)}"}`
    // 3 * 1 MiB 中文 + 固定开销，必然 > 1 MiB
    const r = parseUsedVocabularyText(oversized)
    expect(r.ok).toBe(false)
    if (!r.ok) expect(r.reason).toContain('超过')
  })

  it('恰好 1 MiB 以内的合法词表通过（边界不误杀）', () => {
    const v = clone()
    const baseBytes = new TextEncoder().encode(JSON.stringify(v)).length
    const padChars = Math.max(0, USED_VOCABULARY_MAX_BYTES - baseBytes - 512)
    v.records.push({
      ...v.records[0]!,
      skpIdentity: `path:${'c'.repeat(64)}`,
      projectFolder: `D:\\P${'x'.repeat(padChars)}`
    })
    const padded = JSON.stringify(v)
    expect(new TextEncoder().encode(padded).length).toBeLessThanOrEqual(USED_VOCABULARY_MAX_BYTES)
    expect(parseUsedVocabularyText(padded).ok).toBe(true)
  })
})

function recordWith(patch: Record<string, unknown>): UsedVocabulary {
  const v = clone()
  v.records[0] = { ...v.records[0]!, ...patch } as UsedVocabulary['records'][number]
  return v
}

function duplicateRecord(): UsedVocabulary {
  const v = clone()
  v.records.push({ ...v.records[0]! })
  return v
}
