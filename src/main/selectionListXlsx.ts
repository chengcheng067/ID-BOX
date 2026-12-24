/**
 * F03 选款清单 · Excel（`.xlsx`）生成器 —— **带封面图内嵌**（2026-12-25 用户需求：
 * 「导出选款清单 Excel 表格的这个版本，有办法把图片给做进去不？」）。
 *
 * ## 为什么手写 OOXML 而不引库
 *
 * 本项目「零新增依赖」是硬约束（主包零增重、供应链风险）。一个只含 6 个 XML 部件 +
 * `xl/media/*` 的最小 xlsx 足够满足需求；写入走主进程既有 `archiver`（已在依赖里）。
 *
 * ## 边界（刻意不做）
 *
 * - **CSV 不做图片**：CSV 是纯文本，任何"把 base64 塞进单元格"都是让 Excel 里出现一坨
 *   文本而不是图；要图就选 Excel（.xlsx）/ HTML / PDF。
 * - **不嵌入 webp**：Excel 对 webp 支持不稳；webp 封面直接跳过（那一格空着，不报错）。
 * - 不引主题 / 不引风格表以外的样式体系 → 只两张 cellXfs（正文 / 加粗），
 *   避免 theme 部件缺了让 Excel 报「内容有问题」。
 * - 固定 96px 正方形图（EMU = 914400），行高 72pt；图片按单元格锚定（oneCellAnchor），
 *   `picLocks noChangeAspect=1` 保持比例不拉伸。
 */
import {
  cellText,
  normalizeFields,
  safeCoverDataUrl,
  SELECTION_LIST_FIELDS,
  type SelectionListFieldKey,
  type SelectionListItem
} from '../shared/selectionList'

export interface XlsxZipEntry {
  name: string
  data: Buffer
}

const EMU_PER_PX = 9525
const COVER_PX = 96
const COVER_EMU = COVER_PX * EMU_PER_PX
const COVER_CELL_PAD_EMU = 23813 // ~2.5px
const COVER_COL_WIDTH = 14
const DATA_ROW_HEIGHT_PT = 72
const TITLE_ROW_HEIGHT_PT = 24

const COL_WIDTHS: Record<SelectionListFieldKey, number> = {
  cover: COVER_COL_WIDTH,
  name: 34,
  category1: 14,
  category2: 14,
  format: 9,
  dimensions: 12,
  relFolder: 46,
  note: 18
}

const FIELD_LABELS = new Map(SELECTION_LIST_FIELDS.map((f) => [f.key, f.label]))

/** XML 文本转义 + 去除 XML 1.0 非法控制字符（否则 Excel 报文件损坏） */
export function escapeXmlText(value: string): string {
  return String(value ?? '')
    .replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/g, '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

/** 0 基列号 → Excel 列字母（A、B … Z、AA …） */
export function columnLetter(index: number): string {
  let n = index + 1
  let out = ''
  while (n > 0) {
    const rem = (n - 1) % 26
    out = String.fromCharCode(65 + rem) + out
    n = Math.floor((n - 1) / 26)
  }
  return out
}

/** 从封面 data URL 取可嵌入 Excel 的图片字节（仅 png/jpg；webp/gif/坏值跳过） */
export function extractCoverImage(dataUrl: string | undefined): { ext: 'png' | 'jpeg'; data: Buffer } | null {
  const safe = safeCoverDataUrl(dataUrl)
  if (!safe) return null
  const m = /^data:image\/(png|jpeg);base64,([A-Za-z0-9+/=\r\n]+)$/.exec(safe)
  if (!m) return null
  try {
    const data = Buffer.from(m[2]!.replace(/\r?\n/g, ''), 'base64')
    if (data.length < 8) return null
    return { ext: m[1] as 'png' | 'jpeg', data }
  } catch {
    return null
  }
}

/**
 * 生成一个最小可用 xlsx 的全部 zip 条目（路径 → 字节）。
 * 返回顺序即写入顺序：[Content_Types].xml 在最前（部分解包器不关心，但规范化）。
 */
export function buildSelectionListXlsxEntries(
  title: string,
  fields: readonly SelectionListFieldKey[],
  items: readonly SelectionListItem[]
): XlsxZipEntry[] {
  const cols = normalizeFields(fields)
  const coverCol = cols.indexOf('cover')

  // ── 数据行 + 图片引用 ──────────────────────────────────────────────
  const sheetRows: string[] = []
  const images: Array<{ rowIndex0: number; ext: 'png' | 'jpeg'; data: Buffer }> = []

  // 第 1 行：清单标题（加粗）
  sheetRows.push(
    `<row r="1" ht="${TITLE_ROW_HEIGHT_PT}" customHeight="1"><c r="A1" t="inlineStr" s="1"><is><t xml:space="preserve">${escapeXmlText(title || 'ID BOX 选款清单')}</t></is></c></row>`
  )
  // 第 2 行：表头（加粗）
  const headCells = cols
    .map((k, i) => {
      const ref = `${columnLetter(i)}2`
      return `<c r="${ref}" t="inlineStr" s="1"><is><t xml:space="preserve">${escapeXmlText(FIELD_LABELS.get(k) ?? k)}</t></is></c>`
    })
    .join('')
  sheetRows.push(`<row r="2">${headCells}</row>`)

  // 数据行：Excel 行号 = 3 + i；0 基行号 = 2 + i
  items.forEach((item, i) => {
    const rowNumber = 3 + i
    const rowIndex0 = rowNumber - 1
    let hasCover = false
    if (coverCol >= 0) {
      const img = extractCoverImage(item.coverDataUrl)
      if (img) {
        images.push({ rowIndex0, ext: img.ext, data: img.data })
        hasCover = true
      }
    }
    const cells: string[] = []
    cols.forEach((k, ci) => {
      if (k === 'cover') return // 封面列留空，图走 drawing 锚定
      const text = cellText(item, k)
      if (!text) return
      const ref = `${columnLetter(ci)}${rowNumber}`
      cells.push(`<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeXmlText(text)}</t></is></c>`)
    })
    const rowAttrs = hasCover ? ` r="${rowNumber}" ht="${DATA_ROW_HEIGHT_PT}" customHeight="1"` : ` r="${rowNumber}"`
    sheetRows.push(`<row${rowAttrs}>${cells.join('')}</row>`)
  })

  // ── cols 定义 ───────────────────────────────────────────────────
  const colDefs = cols
    .map((k, i) => `<col min="${i + 1}" max="${i + 1}" width="${COL_WIDTHS[k] ?? 14}" customWidth="1"/>`)
    .join('')

  const hasDrawing = images.length > 0

  const sheetXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheetViews><sheetView workbookViewId="0"/></sheetViews><sheetFormatPr defaultRowHeight="16"/><cols>${colDefs}</cols><sheetData>${sheetRows.join('')}</sheetData>${hasDrawing ? '<drawing r:id="rId1"/>' : ''}</worksheet>`

  const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Default Extension="png" ContentType="image/png"/><Default Extension="jpeg" ContentType="image/jpeg"/><Default Extension="jpg" ContentType="image/jpeg"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${hasDrawing ? '<Override PartName="/xl/drawings/drawing1.xml" ContentType="application/vnd.openxmlformats-officedocument.drawing+xml"/>' : ''}</Types>`

  const rootRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`

  const workbookXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="${escapeXmlText(safeSheetName(title))}" sheetId="1" r:id="rId1"/></sheets></workbook>`

  const workbookRels = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`

  const stylesXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="2"><font><sz val="11"/><name val="Microsoft YaHei"/><family val="2"/></font><font><b/><sz val="11"/><name val="Microsoft YaHei"/><family val="2"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="2"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="0" fontId="1" fillId="0" borderId="0" xfId="0" applyFont="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`

  const entries: XlsxZipEntry[] = [
    { name: '[Content_Types].xml', data: Buffer.from(contentTypes, 'utf8') },
    { name: '_rels/.rels', data: Buffer.from(rootRels, 'utf8') },
    { name: 'xl/workbook.xml', data: Buffer.from(workbookXml, 'utf8') },
    { name: 'xl/_rels/workbook.xml.rels', data: Buffer.from(workbookRels, 'utf8') },
    { name: 'xl/styles.xml', data: Buffer.from(stylesXml, 'utf8') },
    { name: 'xl/worksheets/sheet1.xml', data: Buffer.from(sheetXml, 'utf8') }
  ]

  if (hasDrawing) {
    const anchors: string[] = []
    const drawingRels: string[] = []
    images.forEach((img, idx) => {
      const n = idx + 1
      const relId = `rId${n}`
      const mediaName = `image${n}.${img.ext}`
      anchors.push(
        `<xdr:oneCellAnchor><xdr:from><xdr:col>${coverCol}</xdr:col><xdr:colOff>${COVER_CELL_PAD_EMU}</xdr:colOff><xdr:row>${img.rowIndex0}</xdr:row><xdr:rowOff>${COVER_CELL_PAD_EMU}</xdr:rowOff></xdr:from><xdr:ext cx="${COVER_EMU}" cy="${COVER_EMU}"/><xdr:pic><xdr:nvPicPr><xdr:cNvPr id="${n + 1}" name="cover${n}"/><xdr:cNvPicPr><a:picLocks noChangeAspect="1"/></xdr:cNvPicPr></xdr:nvPicPr><xdr:blipFill><a:blip r:embed="${relId}"/><a:stretch><a:fillRect/></a:stretch></xdr:blipFill><xdr:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${COVER_EMU}" cy="${COVER_EMU}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></xdr:spPr></xdr:pic><xdr:clientData/></xdr:oneCellAnchor>`
      )
      drawingRels.push(
        `<Relationship Id="${relId}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../media/${mediaName}"/>`
      )
      entries.push({ name: `xl/media/${mediaName}`, data: img.data })
    })

    const drawingXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<xdr:wsDr xmlns:xdr="http://schemas.openxmlformats.org/drawingml/2006/spreadsheetDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">${anchors.join('')}</xdr:wsDr>`

    const drawingRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${drawingRels.join('')}</Relationships>`

    const sheetRelsXml = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/drawing" Target="../drawings/drawing1.xml"/></Relationships>`

    entries.push(
      { name: 'xl/worksheets/_rels/sheet1.xml.rels', data: Buffer.from(sheetRelsXml, 'utf8') },
      { name: 'xl/drawings/drawing1.xml', data: Buffer.from(drawingXml, 'utf8') },
      { name: 'xl/drawings/_rels/drawing1.xml.rels', data: Buffer.from(drawingRelsXml, 'utf8') }
    )
  }

  return entries
}

/** 工作表名：Excel 限制 ≤31 字符，且不能含 []:*?/\ */
function safeSheetName(title: string): string {
  const cleaned = String(title || '选款清单')
    .replace(/[\[\]:*?/\\]/g, ' ')
    .trim()
    .slice(0, 31)
  return cleaned || '选款清单'
}
