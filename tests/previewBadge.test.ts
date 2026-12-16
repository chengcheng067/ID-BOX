import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'

/**
 * 「Preview」测试版徽标的 token 对齐（用户 2026-10-22 要求加，2026-12-16 要求从顶栏移除）。
 *
 * 现状（v1.4）：**顶栏胶囊已删，「关于」页的版本徽标保留**。
 * 所以 `--preview` / `--preview-tint` 这对 token 仍然必须存在 —— 不是残留，
 * 是「关于」页 `SettingsDialog.tsx` 里那颗 `bg-preview-tint text-preview` 胶囊在用。
 *
 * 为什么值得一条源码守卫：token 体系有三处必须同时对上才能生效 ——
 * ① `styles.css` 的**浅色与深色两个主题块**都要定义；
 * ② `tailwind.config.js` 要把它映射成颜色（否则 `bg-preview-tint` 不生成）；
 * ③ 组件里要用这两个类名而不是写死 hex。
 * 少任何一处，「关于」页那颗胶囊就会「浅色正常、深色看不见」或者
 * 「类名不生成、完全没有底」，而这类问题在真机上很容易被当成"没做"。
 *
 * ⚠️ 别把第 3 条改回"顶栏要有徽标"：用户 2026-12-16 明确要求去掉左上角
 * Preview 标识，`Toolbar.tsx` 里留了注释拦这件事。
 */
const read = (rel: string): string => readFileSync(new URL(rel, import.meta.url), 'utf-8')

describe('Preview 徽标：token 三处对齐', () => {
  it('styles.css 的浅色与深色主题都定义了 --preview / --preview-tint', () => {
    const css = read('../src/renderer/styles.css')
    // 每个 token 至少出现两次（浅色块 + 深色块）
    const preview = css.match(/--preview:/g) ?? []
    const previewTint = css.match(/--preview-tint:/g) ?? []
    expect(preview.length).toBeGreaterThanOrEqual(2)
    expect(previewTint.length).toBeGreaterThanOrEqual(2)
    // 色值必须真是紫的（防有人手滑写成蓝/灰）：浅色 #7a5af8、深色 #b18cff
    expect(css).toContain('--preview: #7a5af8')
    expect(css).toContain('--preview: #b18cff')
  })

  it('tailwind.config.js 把两个 token 映射成颜色类', () => {
    const cfg = read('../tailwind.config.js')
    expect(cfg).toContain("preview: token('--preview')")
    expect(cfg).toContain("'preview-tint': token('--preview-tint')")
  })

  it('「关于」页的版本徽标用 token 类渲染（不写死色值）', () => {
    const src = read('../src/renderer/components/SettingsDialog.tsx')
    expect(src).toContain('bg-preview-tint')
    expect(src).toContain('text-preview')
    // JSX 里文字常单独占一行，所以按「文字 + 闭标签」匹配，不按 `>Preview<`
    expect(src).toMatch(/Preview\s*<\/span>/)
    // 不许写死紫色 hex（会脱离深浅主题）
    expect(src).not.toMatch(/#7a5af8|#efe9fe|#b18cff|#2b2140/i)
  })

  it('顶栏不再有 Preview 状态胶囊（用户 2026-12-16 要求移除）', () => {
    const src = read('../src/renderer/components/Toolbar.tsx')
    // 剥掉 JSX 注释再判：Toolbar 里留了一段"别照着旧截图加回来"的说明，
    // 那段注释里出现了 `--preview` 字样，直接 grep 会误判成"徽标还在"。
    const bare = src.replace(/\{\/\*[\s\S]*?\*\/\}/g, '').replace(/\/\*[\s\S]*?\*\//g, '')
    expect(bare).not.toContain('bg-preview-tint')
    expect(bare).not.toContain('text-preview')
    expect(bare).not.toMatch(/>Preview</)
    // 但 ID BOX 标题本身必须还在（别把整个左段删了）
    expect(bare).toContain('ID BOX</span>')
  })
})
