/**
 * PowerShell 脚本的 **UTF-8 BOM 守卫**（2026-12-03 用户实测事故复盘）。
 *
 * ## 事故
 * `resources/ps/clipboard-files.ps1` 被存成 **UTF-8 无 BOM**。脚本语法没错、逻辑没错，
 * 但 Windows PowerShell 5.1 读无 BOM 脚本时按**系统 ANSI 代码页**解析（中文机器 = GBK）：
 * 中文注释变乱码 → 引号配对错乱 → 在 `param(...)` 的收尾括号报
 * 「表达式或语句中包含意外的标记 )」。用户侧表现只是「复制没反应」。
 *
 * ## 为什么必须用测试钉住
 * 这条约束**看不见**：任何人用普通编辑器（VS Code 默认 UTF-8 **无 BOM**）保存一次就会复发，
 * 而且复发的表现依然是「复制没反应」，不是红着的测试。所以前三字节 `EF BB BF` 只能靠断言守。
 *
 * ## 覆盖
 * ① 仓库里**所有** `resources/ps/*.ps1` 都必须带 BOM（不是只看这一个文件，防止新增脚本再踩）；
 * ② 文件必须是合法 UTF-8（坏字节同样会让解析崩，只是报错更晚）；
 * ③ 源码守卫：`clipboardFiles.ts` 的失败分支必须把原始错误交给 `logWarn`（"用户看人话、
 *    日志留真相" —— 上一轮正是这一句缺失，把 ParserError 吞成了「写入系统剪贴板失败」）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const PS_DIR = path.join(process.cwd(), 'resources', 'ps')
const BOM = Buffer.from([0xef, 0xbb, 0xbf])

function psScripts(): string[] {
  return fs
    .readdirSync(PS_DIR)
    .filter((f) => f.toLowerCase().endsWith('.ps1'))
    .map((f) => path.join(PS_DIR, f))
}

describe('resources/ps/*.ps1 必须带 UTF-8 BOM', () => {
  it('至少有一个 ps1（否则这条守卫是空转的）', () => {
    expect(psScripts().length).toBeGreaterThan(0)
  })

  it('每个 ps1 的前 3 字节都是 EF BB BF', () => {
    for (const file of psScripts()) {
      const buf = fs.readFileSync(file)
      const head = buf.subarray(0, 3)
      expect(
        head.equals(BOM),
        `${path.basename(file)} 缺少 UTF-8 BOM（前三字节是 ${head.toString('hex')}）。` +
          'PowerShell 5.1 会把无 BOM 的 UTF-8 当系统 ANSI(GBK) 读，中文注释会让脚本语法崩在 ' +
          "param(...) 的收尾括号上，报「意外的标记 )」—— 而用户只看到「复制没反应」。" +
          '请用「UTF-8 with BOM」重新保存。'
      ).toBe(true)
    }
  })

  it('去掉 BOM 后仍是合法 UTF-8（坏字节同样会崩，且报错更晚更难查）', () => {
    for (const file of psScripts()) {
      const buf = fs.readFileSync(file)
      const body = buf.subarray(0, 3).equals(BOM) ? buf.subarray(3) : buf
      expect(() => new TextDecoder('utf-8', { fatal: true }).decode(body), path.basename(file)).not.toThrow()
    }
  })

  it('clipboard-files.ps1 必须在注释里写明「为什么必须带 BOM」（防止被当风格问题删掉）', () => {
    const src = fs.readFileSync(path.join(PS_DIR, 'clipboard-files.ps1'), 'utf8')
    // 中英双语：中文给本项目维护者，英文给非中文 Windows 的协作者
    expect(src).toContain('必须')
    expect(src.toLowerCase()).toContain('utf-8 with bom')
  })
})

describe('clipboardFiles.ts：外部进程失败必须留日志真相', () => {
  const src = fs
    .readFileSync(path.join(process.cwd(), 'src', 'main', 'clipboardFiles.ts'), 'utf8')
    .replace(/\r\n/g, '\n')

  it('write / read 的 catch 都调了 logWarn，且带上截断后的原始错误', () => {
    expect(src).toContain("logWarn('clipboard:write-failed'")
    expect(src).toContain("logWarn('clipboard:read-failed'")
    // 200 字符截断：完整 stderr 可能很长，日志不该被一条命令刷屏
    expect(src).toContain('slice(0, 200)')
  })

  it('默认执行器把 PowerShell 的 stderr 拼进错误（否则事件现场只剩 Command failed）', () => {
    expect(src).toContain('String(stderr ?? \'\')')
  })
})
