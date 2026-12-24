/**
 * F03/F04 共用选款清单渲染器（HTML / CSV / PDF 同一份数据与模板，零 DOM/electron 依赖）。
 *
 * 契约源：`docs/76 §3.1:113`、`§4.1:204`、`§7 T02:564`；`docs/75 §2 F03:149-171`。
 *
 * ## 为什么 PDF 也走这份 HTML
 *
 * PDF 由主进程隐藏 `BrowserWindow.printToPDF` 渲染 `renderSelectionListHtml()` 的同一份
 * 自包含 HTML 产出 ⇒ 中文不缺字、封面不丢、字段与 HTML/CSV 零漂移，无需第二套模板。
 *
 * ## 安全口径
 *
 * - 所有文本字段经 {@link escapeHtml} / {@link escapeCsvCell} 转义，
 *   名称含 `<>&"、` 逗号、换行都不破版、不串列（CSV 字段用双引号包裹 + 内嵌 `"` 翻倍）；
 * - HTML 封面只接受 `data:image/(png|jpeg|webp|gif);base64,` 形态，其它值一律回退占位图，
 *   杜绝把不可信字符串拼进 `src` 造成外链或脚本注入；
 * - CSV 带 UTF-8 BOM（`\uFEFF`），Excel 打开中文不乱码。
 */

export type SelectionListFormat = 'html' | 'csv' | 'pdf' | 'xlsx'

export type SelectionListFieldKey =
  | 'cover'
  | 'name'
  | 'category1'
  | 'category2'
  | 'format'
  | 'dimensions'
  | 'relFolder'
  | 'note'

export const SELECTION_LIST_FIELDS: readonly {
  key: SelectionListFieldKey
  label: string
}[] = [
  { key: 'cover', label: '封面' },
  { key: 'name', label: '名称' },
  { key: 'category1', label: '一级分类' },
  { key: 'category2', label: '二级分类' },
  { key: 'format', label: '格式' },
  { key: 'dimensions', label: '尺寸' },
  { key: 'relFolder', label: '相对路径' },
  { key: 'note', label: '备注' }
]

export const DEFAULT_SELECTION_LIST_FIELDS: readonly SelectionListFieldKey[] =
  SELECTION_LIST_FIELDS.map((f) => f.key)

export interface SelectionListItem {
  assetId: string
  name: string
  category1?: string
  category2?: string
  format?: string
  dimensions?: string
  relFolder?: string
  note?: string
  /** 自包含 base64 data URL；由主进程从本地 thumbs 缓存生成，绝不外链 */
  coverDataUrl?: string
  /** 缩略图缓存文件名（`vault://thumb/<name>` 同源）；主进程据此内嵌封面，渲染层不必传大字节 */
  coverThumb?: string
}

export interface SelectionListExportInput {
  format: SelectionListFormat
  title: string
  fields: SelectionListFieldKey[]
  items: SelectionListItem[]
}

/** HTML 文本转义（& < > " ' 五字符） */
export function escapeHtml(value: string): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

/** CSV 单元格转义：含逗号 / 双引号 / 换行 / 回车时双引号包裹，内部 `"` 翻倍 */
export function escapeCsvCell(value: string): string {
  const s = String(value ?? '')
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`
  return s
}

/** 封面白名单：只接受内嵌 base64 图片，拒绝外链 / javascript: / 任意字符串 */
export function safeCoverDataUrl(url: string | undefined): string | null {
  if (typeof url !== 'string') return null
  return /^data:image\/(?:png|jpeg|webp|gif);base64,[A-Za-z0-9+/=\r\n]+$/.test(url) ? url : null
}

const PLACEHOLDER_COVER =
  'data:image/svg+xml;base64,PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSI2MCIgaGVpZ2h0PSI2MCI+PHJlY3Qgd2lkdGg9IjYwIiBoZWlnaHQ9IjYwIiBmaWxsPSIjZTNlNWU5Ii8+PC9zdmc+'

export function normalizeFields(fields: readonly SelectionListFieldKey[]): SelectionListFieldKey[] {
  const valid = new Set<string>(SELECTION_LIST_FIELDS.map((f) => f.key))
  const picked = (Array.isArray(fields) ? fields : DEFAULT_SELECTION_LIST_FIELDS).filter((k) =>
    valid.has(k)
  )
  return picked.length > 0 ? picked : [...DEFAULT_SELECTION_LIST_FIELDS]
}

export function cellText(item: SelectionListItem, key: SelectionListFieldKey): string {
  switch (key) {
    case 'name':
      return item.name ?? ''
    case 'category1':
      return item.category1 ?? ''
    case 'category2':
      return item.category2 ?? ''
    case 'format':
      return item.format ?? ''
    case 'dimensions':
      return item.dimensions ?? ''
    case 'relFolder':
      return item.relFolder ?? ''
    case 'note':
      return item.note ?? ''
    case 'cover':
      return safeCoverDataUrl(item.coverDataUrl) ?? ''
  }
}

/** 自包含 HTML（断网可看；PDF 打印复用同一份） */
export function renderSelectionListHtml(
  title: string,
  fields: readonly SelectionListFieldKey[],
  items: readonly SelectionListItem[]
): string {
  const cols = normalizeFields(fields)
  const labels = new Map(SELECTION_LIST_FIELDS.map((f) => [f.key, f.label]))
  const head = cols.map((k) => `<th>${escapeHtml(labels.get(k) ?? k)}</th>`).join('')
  const rows = items
    .map((item) => {
      const tds = cols
        .map((k) => {
          if (k === 'cover') {
            const src = safeCoverDataUrl(item.coverDataUrl) ?? PLACEHOLDER_COVER
            return `<td class="cover"><img src="${escapeHtml(src)}" alt="" /></td>`
          }
          return `<td>${escapeHtml(cellText(item, k)).replace(/\r?\n/g, '<br />')}</td>`
        })
        .join('')
      return `<tr>${tds}</tr>`
    })
    .join('\n')

  return `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>${escapeHtml(title || 'ID BOX 选款清单')}</title>
<style>
  @page { size: A4 landscape; margin: 12mm; }
  body { font-family: "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", sans-serif; color: #1f2329; background: #fff; margin: 24px; }
  h1 { font-size: 20px; margin: 0 0 8px; }
  .meta { font-size: 12px; color: #646a73; margin-bottom: 16px; }
  table { border-collapse: collapse; width: 100%; table-layout: fixed; font-size: 12px; }
  th, td { border: 1px solid #d9dce1; padding: 6px 8px; text-align: left; vertical-align: middle; overflow-wrap: anywhere; }
  th { background: #f3f4f6; font-weight: 600; }
  td.cover { width: 72px; text-align: center; }
  td.cover img { width: 56px; height: 56px; object-fit: cover; border-radius: 4px; }
  tr:nth-child(even) td { background: #fafbfc; }
</style>
</head>
<body>
<h1>${escapeHtml(title || 'ID BOX 选款清单')}</h1>
<div class="meta">共 ${items.length} 项 · 由 ID BOX 本机生成</div>
<table>
<thead><tr>${head}</tr></thead>
<tbody>
${rows}
</tbody>
</table>
</body>
</html>`
}

/** CSV（带 UTF-8 BOM，CRLF 行尾，Excel 中文不乱码） */
export function renderSelectionListCsv(
  title: string,
  fields: readonly SelectionListFieldKey[],
  items: readonly SelectionListItem[]
): string {
  const cols = normalizeFields(fields).filter((k) => k !== 'cover')
  const labels = new Map(SELECTION_LIST_FIELDS.map((f) => [f.key, f.label]))
  const lines: string[] = []
  lines.push([escapeCsvCell(`选款清单：${title || 'ID BOX 选款清单'}`)].join(','))
  lines.push(cols.map((k) => escapeCsvCell(labels.get(k) ?? k)).join(','))
  for (const item of items) {
    lines.push(cols.map((k) => escapeCsvCell(cellText(item, k))).join(','))
  }
  return `\uFEFF${lines.join('\r\n')}\r\n`
}

/** 清单标题 → 安全文件名（去 Windows 非法字符） */
export function selectionListFileName(title: string, ext: 'html' | 'csv' | 'pdf' | 'xlsx'): string {
  const safe = String(title || 'IDBOX-选款清单')
    .replace(/[\\/:*?"<>|\u0000-\u001f\u007f]/g, '_')
    .trim()
    .slice(0, 80)
  return `${safe || 'IDBOX-选款清单'}.${ext}`
}
