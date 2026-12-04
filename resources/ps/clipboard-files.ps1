# 钉选目录的「复制 / 剪切 / 粘贴」系统剪贴板桥（2026-12-02，docs/25 TODO-16）。
#
# 由 app 的主进程用 child_process 调用（不是给用户双击跑的）：
#   powershell.exe -NoProfile -NonInteractive -STA -ExecutionPolicy Bypass \
#                  -File clipboard-files.ps1 -Mode write|read -JsonPath <cfg.json>
#
# ⛔ 为什么非得起一个 PowerShell（这条比脚本本身重要，别"优化"掉）：
#   Electron 的 `clipboard.writeBuffer('CF_HDROP', …)` 写进去的是**名为 CF_HDROP 的
#   自定义格式**（ID ≥ 0xC000），不是 Windows 预定义的 15 号格式。系统 API 与资源管理器
#   都读不到 —— 而它**全程不报错**（写入返回成功、readBuffer 也读得回）。
#   判据只有一条：`Get-Clipboard -Format FileDropList` 读得到，或资源管理器能粘出来。
#
# ⛔ 为什么两个格式必须**一次** SetDataObject 写完：
#   Electron 的 `writeBuffer` 每次调用都会清空整个剪贴板 —— 写完 FileDrop 再写
#   Preferred DropEffect，前者立刻消失。只有 .NET 的 DataObject 能一次带两个格式。
#
# 输出：单行 JSON（主进程按行解析）。任何失败都 exit 1 + stderr，让调用方降级。
#
# ⛔⛔ 本文件**必须**以 UTF-8 BOM（EF BB BF）保存 —— 这不是风格问题，是能不能跑的问题：
#   Windows PowerShell 5.1 读**无 BOM** 的脚本时按**系统 ANSI 代码页**解析（中文机器 = GBK），
#   文件里的中文注释与字符串会变成乱码，引号配对随之错位，脚本在 `param(...)` 的**收尾括号**
#   直接报「表达式或语句中包含意外的标记 )」—— 而调用方只能看到一句「写入系统剪贴板失败」。
#   VS Code 默认存成「UTF-8 无 BOM」，用普通编辑器保存一次就会复发。
#   守卫：`tests/psScriptBom.test.ts` 检查前三字节；改本文件请用「UTF-8 with BOM」。
#
# ⛔⛔ This file MUST be saved as UTF-8 **with BOM** (first three bytes EF BB BF).
#   Windows PowerShell 5.1 decodes a BOM-less script with the **system ANSI code page**
#   (GBK on Chinese Windows), which garbles every non-ASCII comment/string, breaks quote
#   pairing, and fails at the closing paren of `param(...)` with "unexpected token ')'".
#   The caller only sees a generic "clipboard write failed". Keep the BOM.
#   Guarded by `tests/psScriptBom.test.ts` — save as "UTF-8 with BOM", not plain UTF-8.
param(
  [Parameter(Mandatory = $true)][ValidateSet('write', 'read')][string]$Mode,
  [Parameter(Mandatory = $false)][string]$JsonPath
)

$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms

# 剪贴板被别的进程占用时（资源管理器复制大文件的过程中很常见）OpenClipboard 会抛，
# 重试几次比直接失败友好；总共最多 ~200ms，远小于主进程 10s 超时。
function Invoke-ClipboardWithRetry([scriptblock]$Action) {
  $last = $null
  for ($i = 0; $i -lt 4; $i++) {
    try { return & $Action } catch {
      $last = $_
      Start-Sleep -Milliseconds 50
    }
  }
  throw $last
}

try {
  if ($Mode -eq 'read') {
    $snapshot = Invoke-ClipboardWithRetry {
      $has = [System.Windows.Forms.Clipboard]::ContainsFileDropList()
      if (-not $has) {
        # effect 用 0 表示"没有 Preferred DropEffect 标记"（= 当作复制）
        return [pscustomobject]@{ ok = $true; hasFiles = $false; files = @(); effect = 0 }
      }
      $files = @([System.Windows.Forms.Clipboard]::GetFileDropList())
      $effect = 0
      try {
        $raw = [System.Windows.Forms.Clipboard]::GetDataObject().GetData('Preferred DropEffect')
        # 该格式是 4 字节小端 DWORD；低 2 位：1=copy、2=move
        if ($raw -is [byte[]] -and $raw.Length -ge 4) { $effect = [BitConverter]::ToInt32($raw, 0) }
      } catch {
        # 没有这个格式（从别的程序复制的普通文件列表）→ 按复制处理
        $effect = 0
      }
      return [pscustomobject]@{ ok = $true; hasFiles = $true; files = $files; effect = $effect }
    }
    $snapshot | ConvertTo-Json -Compress -Depth 4
    exit 0
  }

  # ── write ──
  if (-not $JsonPath) { throw 'JsonPath is required for write mode' }
  $cfg = Get-Content -LiteralPath $JsonPath -Raw -Encoding UTF8 | ConvertFrom-Json
  $paths = @($cfg.paths | Where-Object { $_ -is [string] -and $_.Length -gt 0 })
  if ($paths.Count -eq 0) { throw 'no paths' }
  $effect = [int]$cfg.effect   # 1 = copy, 2 = move(cut)

  Invoke-ClipboardWithRetry {
    $do = New-Object System.Windows.Forms.DataObject
    $do.SetData([System.Windows.Forms.DataFormats]::FileDrop, [string[]]$paths)
    $do.SetData('Preferred DropEffect', [BitConverter]::GetBytes([int]$effect))
    [System.Windows.Forms.Clipboard]::SetDataObject($do, $true)
    return $true
  } | Out-Null

  [pscustomobject]@{ ok = $true; count = $paths.Count; effect = $effect } | ConvertTo-Json -Compress
  exit 0
} catch {
  [Console]::Error.WriteLine($_.Exception.Message)
  exit 1
}
