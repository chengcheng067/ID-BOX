/**
 * V1.5 F03 选款清单单测（docs/76 §7 T02:564）。
 *
 * 覆盖：HTML 转义 / CSV BOM 与特殊字符 / 1000 条 ≤5 s / 离线封面白名单 /
 * 取消不留临时文件 / 失败删 `.tmp` 且 `logError` 带 `destPath` 与真实 reason / 0 条禁用。
 */
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import {
  DEFAULT_SELECTION_LIST_FIELDS,
  renderSelectionListCsv,
  renderSelectionListHtml,
  safeCoverDataUrl,
  selectionListFileName,
  type SelectionListItem
} from '../src/shared/selectionList'
import {
  exportSelectionList,
  makeThumbDataUrlReader,
  type SelectionListExportDeps
} from '../src/main/selectionListExport'

const tmpRoots: string[] = []
afterEach(async () => {
  for (const d of tmpRoots.splice(0)) {
    await fs.rm(d, { recursive: true, force: true }).catch(() => {})
  }
})

async function tmpDir(): Promise<string> {
  const d = await fs.mkdtemp(path.join(os.tmpdir(), 'idbox-f03-'))
  tmpRoots.push(d)
  return d
}

const NASTY: SelectionListItem = {
  assetId: 'id-1',
  name: '<script>alert("x")</script> & \'引号\',逗号',
  category1: 'A/B',
  category2: 'C"D',
  format: 'skp',
  dimensions: '2048x1024',
  relFolder: '模型/家具/椅子/带,逗号与"引号"的目录',
  note: '第一行\n第二行',
  coverDataUrl: 'data:image/png;base64,iVBORw0KGgo='
}

describe('F03 · 共享渲染器（HTML / CSV 同一份数据）', () => {
  it('HTML 转义特殊字符、不执行脚本、不拼外链', () => {
    const html = renderSelectionListHtml('选款 <A>', DEFAULT_SELECTION_LIST_FIELDS, [NASTY])
    expect(html).toContain('<meta charset="utf-8" />')
    expect(html).toContain('&lt;script&gt;alert(&quot;x&quot;)&lt;/script&gt;')
    expect(html).not.toContain('<script>alert')
    expect(html).toContain('第一行<br />第二行')
    expect(html).toContain('src="data:image/png;base64,iVBORw0KGgo="')
  })

  it('CSV 带 UTF-8 BOM，逗号/引号/换行不串列', () => {
    const csv = renderSelectionListCsv('选款清单', DEFAULT_SELECTION_LIST_FIELDS, [NASTY])
    expect(csv.charCodeAt(0)).toBe(0xfeff)
    expect(csv).toContain('\r\n')
    expect(csv).toContain('""引号""')
    expect(csv).toContain('"第一行\n第二行"')
    // 封面列不进 CSV（纯表格）
    expect(csv.split('\r\n')[1]).not.toContain('封面')
  })

  it('safeCoverDataUrl 硬拒外链 / javascript: / 任意字符串', () => {
    expect(safeCoverDataUrl(NASTY.coverDataUrl)).toBe(NASTY.coverDataUrl)
    expect(safeCoverDataUrl('https://example.com/secret.jpg')).toBeNull()
    expect(safeCoverDataUrl('javascript:alert(1)')).toBeNull()
    expect(safeCoverDataUrl('')).toBeNull()
  })

  it('1000 条清单生成 ≤5 s（HTML 与 CSV 共用数据）', () => {
    const items: SelectionListItem[] = Array.from({ length: 1000 }, (_, i) => ({
      assetId: `id-${i}`,
      name: `模型_${i}`,
      category1: '家具',
      category2: '椅子',
      format: 'skp',
      dimensions: '1024x1024',
      relFolder: `模型/家具/椅子/模型_${i}`,
      note: `备注 ${i}`
    }))
    const t0 = performance.now()
    const html = renderSelectionListHtml('千条清单', DEFAULT_SELECTION_LIST_FIELDS, items)
    const csv = renderSelectionListCsv('千条清单', DEFAULT_SELECTION_LIST_FIELDS, items)
    const elapsed = performance.now() - t0
    expect(html).toContain('共 1000 项')
    expect(csv.split('\r\n').length).toBe(1003)
    expect(elapsed).toBeLessThan(5000)
  })

  it('文件名清洗 Windows 非法字符', () => {
    expect(selectionListFileName('A/B:C*D?', 'html')).toBe('A_B_C_D_.html')
  })
})

describe('F03 · exportSelectionList 写盘 / 取消 / 失败', () => {
  it('HTML：从本地 thumb 内嵌封面，断网可看', async () => {
    const dir = await tmpDir()
    const thumbs = path.join(dir, 'thumbs')
    await fs.mkdir(thumbs, { recursive: true })
    await fs.writeFile(path.join(thumbs, 'a-stub.png'), Buffer.from('PNG-BYTES'))
    const dest = path.join(dir, 'list.html')
    const deps: SelectionListExportDeps = {
      defaultPath: dest,
      pickSavePath: async () => dest,
      coverDataUrlOf: makeThumbDataUrlReader(thumbs),
      logError: () => {}
    }
    const r = await exportSelectionList(
      { format: 'html', title: '选款', fields: [...DEFAULT_SELECTION_LIST_FIELDS], items: [{ ...NASTY, coverDataUrl: undefined, coverThumb: 'a-stub.png' }] },
      deps
    )
    expect(r.ok).toBe(true)
    if (!r.ok || !('destPath' in r)) throw new Error('expected ok')
    expect(r.destPath).toBe(dest)
    const text = await fs.readFile(dest, 'utf8')
    expect(text).toContain('data:image/png;base64,UE5HLUJZVEVT')
    expect(text).not.toContain('a-stub.png')
  })

  it('CSV：落盘带 BOM', async () => {
    const dir = await tmpDir()
    const dest = path.join(dir, 'list.csv')
    const r = await exportSelectionList(
      { format: 'csv', title: '选款', fields: [...DEFAULT_SELECTION_LIST_FIELDS], items: [NASTY] },
      { defaultPath: dest, pickSavePath: async () => dest, logError: () => {} }
    )
    expect(r.ok).toBe(true)
    const buf = await fs.readFile(dest)
    expect(buf[0]).toBe(0xef)
    expect(buf[1]).toBe(0xbb)
    expect(buf[2]).toBe(0xbf)
  })

  it('PDF：走注入的 printToPDF 渲染同一份 HTML，临时 HTML 删除', async () => {
    const dir = await tmpDir()
    const dest = path.join(dir, 'list.pdf')
    let seenHtml = ''
    let tmpSeen = ''
    const r = await exportSelectionList(
      { format: 'pdf', title: '选款', fields: [...DEFAULT_SELECTION_LIST_FIELDS], items: [NASTY] },
      {
        defaultPath: dest,
        pickSavePath: async () => dest,
        tmpDir: dir,
        renderPdf: async (html, tmpHtml) => {
          seenHtml = html
          tmpSeen = tmpHtml
          return Buffer.from('%PDF-1.4 fake')
        },
        logError: () => {}
      }
    )
    expect(r.ok).toBe(true)
    expect(seenHtml).toContain('&lt;script&gt;')
    expect((await fs.readFile(dest, 'utf8')).startsWith('%PDF-1.4')).toBe(true)
    await expect(fs.stat(tmpSeen)).rejects.toThrow()
  })

  it('取消不留任何临时文件', async () => {
    const dir = await tmpDir()
    const dest = path.join(dir, 'list.html')
    const r = await exportSelectionList(
      { format: 'html', title: '选款', fields: [...DEFAULT_SELECTION_LIST_FIELDS], items: [NASTY] },
      { defaultPath: dest, pickSavePath: async () => null, logError: () => {} }
    )
    expect(r).toEqual({ ok: false, canceled: true })
    expect(await fs.readdir(dir)).toEqual([])
  })

  it('0 条禁用；写盘失败删 .tmp，日志带 destPath 与真实 reason', async () => {
    const dir = await tmpDir()
    const dest = path.join(dir, 'list.html')
    const logged: Array<{ msg: string; err: unknown; ctx?: Record<string, unknown> }> = []
    const empty = await exportSelectionList(
      { format: 'html', title: '选款', fields: [...DEFAULT_SELECTION_LIST_FIELDS], items: [] },
      { defaultPath: dest, pickSavePath: async () => dest, logError: (msg, err, ctx) => logged.push({ msg, err, ctx }) }
    )
    expect(empty.ok).toBe(false)
    if (empty.ok || !('error' in empty)) throw new Error('expected error')
    expect(empty.error).toContain('至少一条')

    // 目标路径被目录占用：rename 必失败且 .tmp 必须删干净，日志带真实 reason
    await fs.mkdir(dest)
    const fail = await exportSelectionList(
      { format: 'html', title: '选款', fields: [...DEFAULT_SELECTION_LIST_FIELDS], items: [NASTY] },
      {
        defaultPath: dest,
        pickSavePath: async () => dest,
        logError: (msg, err, ctx) => logged.push({ msg, err, ctx })
      }
    )
    expect(fail.ok).toBe(false)
    if (fail.ok || !('error' in fail)) throw new Error('expected error')
    expect(fail.error).toBeTruthy()
    expect(logged.at(-1)?.ctx?.['destPath']).toBe(dest)
    expect(await fs.readdir(dir)).toEqual(['list.html'])
  })
})
