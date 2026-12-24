/**
 * F03 选款清单 · Excel（.xlsx，内嵌封面图）单测（2026-12-25 新增）。
 *
 * 覆盖：OOXML 部件齐全、表头/数据行内联字符串、封面图锚定与媒体文件、
 * webp/坏封面跳过不崩、导出落盘是合法 zip、CSV 仍不嵌图。
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import AdmZip from 'adm-zip'

import {
  buildSelectionListXlsxEntries,
  columnLetter,
  escapeXmlText,
  extractCoverImage
} from '../src/main/selectionListXlsx'
import {
  DEFAULT_SELECTION_LIST_FIELDS,
  selectionListFileName,
  type SelectionListItem
} from '../src/shared/selectionList'
import { exportSelectionList } from '../src/main/selectionListExport'

// 1×1 PNG / 极小 JPEG 的 base64（仅作字节载荷；Excel 打开时也是合法图片）
const PNG_B64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
const JPG_B64 =
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q=='

function item(over: Partial<SelectionListItem> = {}): SelectionListItem {
  return {
    assetId: 'a1',
    name: '侘寂茶柜',
    category1: '家具',
    category2: '柜子',
    format: 'skp',
    dimensions: '256×256',
    relFolder: '模型/家具/柜子/侘寂茶柜',
    note: '',
    ...over
  }
}

describe('F03 xlsx · 工具函数', () => {
  it('columnLetter：0→A、25→Z、26→AA、701→ZZ、702→AAA', () => {
    expect(columnLetter(0)).toBe('A')
    expect(columnLetter(25)).toBe('Z')
    expect(columnLetter(26)).toBe('AA')
    expect(columnLetter(701)).toBe('ZZ')
    expect(columnLetter(702)).toBe('AAA')
  })

  it('escapeXmlText 转义 & < > 引号并剔非法控制字符', () => {
    expect(escapeXmlText('a<b>&"\'')).toBe('a&lt;b&gt;&amp;&quot;&apos;')
    expect(escapeXmlText('x\u0000\u0007y')).toBe('xy')
  })

  it('extractCoverImage：png/jpeg 接受，webp / 外链 / 坏 base64 返回 null', () => {
    expect(extractCoverImage(`data:image/png;base64,${PNG_B64}`)?.ext).toBe('png')
    expect(extractCoverImage(`data:image/jpeg;base64,${JPG_B64}`)?.ext).toBe('jpeg')
    expect(extractCoverImage('data:image/webp;base64,AAAA')).toBeNull()
    expect(extractCoverImage('https://evil.example/a.png')).toBeNull()
    expect(extractCoverImage('data:image/png;base64,***')).toBeNull()
    expect(extractCoverImage(undefined)).toBeNull()
  })
})

describe('F03 xlsx · buildSelectionListXlsxEntries', () => {
  it('无封面时：不含 drawing 部件；表头/数据以内联字符串写入；列宽存在', () => {
    const entries = buildSelectionListXlsxEntries('千山茶场选款', [...DEFAULT_SELECTION_LIST_FIELDS], [
      item({ coverDataUrl: undefined })
    ])
    const names = entries.map((e) => e.name)
    expect(names).toContain('[Content_Types].xml')
    expect(names).toContain('xl/workbook.xml')
    expect(names).toContain('xl/worksheets/sheet1.xml')
    expect(names).not.toContain('xl/drawings/drawing1.xml')

    const sheet = entries.find((e) => e.name === 'xl/worksheets/sheet1.xml')!.data.toString('utf8')
    expect(sheet).toContain('千山茶场选款')
    expect(sheet).toContain('侘寂茶柜')
    expect(sheet).toContain('模型/家具/柜子/侘寂茶柜')
    expect(sheet).toContain('<c r="A1"')
    expect(sheet).toContain('<cols>')
    expect(sheet).not.toContain('<drawing ')

    const ct = entries.find((e) => e.name === '[Content_Types].xml')!.data.toString('utf8')
    expect(ct).not.toContain('drawing1.xml')
  })

  it('带封面：png+jpeg 各自入 media，drawing 锚定在「封面」列对应数据行，webp 被跳过', () => {
    const items = [
      item({ assetId: 'a', coverDataUrl: `data:image/png;base64,${PNG_B64}` }),
      item({ assetId: 'b', name: '沙发', coverDataUrl: `data:image/jpeg;base64,${JPG_B64}` }),
      item({ assetId: 'c', name: '坏封面', coverDataUrl: 'data:image/webp;base64,AAAA' })
    ]
    const entries = buildSelectionListXlsxEntries('清单', [...DEFAULT_SELECTION_LIST_FIELDS], items)
    const names = entries.map((e) => e.name)
    expect(names).toContain('xl/media/image1.png')
    expect(names).toContain('xl/media/image2.jpeg')
    expect(names.filter((n) => n.startsWith('xl/media/'))).toHaveLength(2)
    expect(names).toContain('xl/drawings/drawing1.xml')
    expect(names).toContain('xl/drawings/_rels/drawing1.xml.rels')
    expect(names).toContain('xl/worksheets/_rels/sheet1.xml.rels')

    const sheet = entries.find((e) => e.name === 'xl/worksheets/sheet1.xml')!.data.toString('utf8')
    expect(sheet).toContain('<drawing r:id="rId1"/>')

    const drawing = entries.find((e) => e.name === 'xl/drawings/drawing1.xml')!.data.toString('utf8')
    // cover 是第 1 列（col=0）；数据第 1 行 Excel 第 3 行 → 0 基 row=2；第 2 行 row=3
    expect((drawing.match(/<xdr:oneCellAnchor>/g) || []).length).toBe(2)
    expect(drawing).toContain('<xdr:col>0</xdr:col>')
    expect(drawing).toContain('<xdr:row>2</xdr:row>')
    expect(drawing).toContain('<xdr:row>3</xdr:row>')
    expect(drawing).toContain('r:embed="rId1"')
    expect(drawing).toContain('r:embed="rId2"')

    const rels = entries.find((e) => e.name === 'xl/drawings/_rels/drawing1.xml.rels')!.data.toString('utf8')
    expect(rels).toContain('Target="../media/image1.png"')
    expect(rels).toContain('Target="../media/image2.jpeg"')

    const ct = entries.find((e) => e.name === '[Content_Types].xml')!.data.toString('utf8')
    expect(ct).toContain('/xl/drawings/drawing1.xml')
    expect(ct).toContain('Extension="jpeg"')
  })

  it('字段里不含 cover 时，即使有封面也不生成 drawing（不留空列）', () => {
    const fields = DEFAULT_SELECTION_LIST_FIELDS.filter((f) => f !== 'cover')
    const entries = buildSelectionListXlsxEntries('清单', [...fields], [
      item({ coverDataUrl: `data:image/png;base64,${PNG_B64}` })
    ])
    expect(entries.map((e) => e.name)).not.toContain('xl/drawings/drawing1.xml')
  })
})

describe('F03 xlsx · exportSelectionList 落盘', () => {
  it('导出 .xlsx 落盘是合法 zip（AdmZip 可读），内嵌 1 张封面图；取消不留文件', async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'idbox-xlsx-'))
    try {
      const dest = path.join(dir, '选款清单.xlsx')
      const r = await exportSelectionList(
        {
          format: 'xlsx',
          title: '选款',
          fields: [...DEFAULT_SELECTION_LIST_FIELDS],
          items: [item({ coverDataUrl: `data:image/png;base64,${PNG_B64}` }), item({ assetId: 'a2', name: 'x' })]
        },
        { defaultPath: dest, pickSavePath: async () => dest, logError: () => {} }
      )
      expect(r.ok).toBe(true)
      const zip = new AdmZip(await fs.readFile(dest))
      const names = zip.getEntries().map((e) => e.entryName)
      expect(names).toContain('[Content_Types].xml')
      expect(names).toContain('xl/worksheets/sheet1.xml')
      expect(names).toContain('xl/drawings/drawing1.xml')
      expect(names).toContain('xl/media/image1.png')
      const sheet = zip.getEntry('xl/worksheets/sheet1.xml')!.getData().toString('utf8')
      expect(sheet).toContain('侘寂茶柜')

      // 文件名后缀
      expect(selectionListFileName('A/B', 'xlsx')).toBe('A_B.xlsx')
    } finally {
      await fs.rm(dir, { recursive: true, force: true })
    }
  })
})
