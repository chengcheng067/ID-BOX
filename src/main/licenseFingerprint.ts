/**
 * 机器码指纹采集（Windows）—— 纯函数 + 可注入命令执行，零第三方依赖。
 *
 * 设计约束（与 updateCheck.ts 同一套工程纪律）：
 * 1. **绝不抛异常**：任何采集失败都折进结果，返回空字符串或 null。
 * 2. **绝不真跑命令做单测**：`runCommand` 可注入，测试传桩。
 * 3. **不在本模块 import electron**：调用方传 `execSync` 之类的实现。
 *
 * 指纹组成（Windows）：主板序列号 + 系统盘序列号 + MachineGuid，SHA-256 后取前 16 位。
 * - 主板序列号：`wmic baseboard get serialnumber`（Win11 24H2 起 wmic 被移除，退回 PowerShell Get-CimInstance）
 * - 系统盘序列号：`wmic diskdrive get serialnumber`（同上退回）
 * - MachineGuid：注册表 `HKLM\SOFTWARE\Microsoft\Cryptography\MachineGuid`（`reg query`）
 *
 * 为什么用这三个：Windows Update 不改硬件指纹；MachineGuid 重装系统才变；
 * 三者组合后"同一台电脑"的指纹在正常生命周期内稳定，换主板/换系统盘/重装系统会变。
 */

/** 指纹采集结果 */
export interface FingerprintResult {
  /** SHA-256 前 16 位（大写），采集失败为空串 */
  fp: string
  /** 人类可读的设备标签（主板型号 + 系统盘型号），用于台账展示 */
  label: string
  /** 各分项是否采集成功（诊断用） */
  parts: { board: boolean; disk: boolean; guid: boolean }
}

/** 命令执行器：返回 stdout；失败/不存在返回 null */
export type CommandRunner = (cmd: string, args: string[]) => string | null

/**
 * 从命令输出里提取第一个非空行（wmic/reg 输出有多行表头和空行）。
 * 去掉空白、去掉 "Serial Number" 之类的表头行。
 */
function firstMeaningfulLine(output: string | null): string | null {
  if (!output) return null
  const lines = output
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter((l) => l.length > 0)
  // 跳过表头（wmic 输出第一行是 "Serial Number"，reg 输出是 "HKEY_LOCAL_MACHINE\..."）
  for (const line of lines) {
    if (/^serial\s*number$/i.test(line)) continue
    if (/^hkey_/i.test(line)) continue
    if (/^microsoft\s+windows/i.test(line)) continue
    return line
  }
  return null
}

/**
 * 采集机器码指纹。
 *
 * @param run 命令执行器（生产传 child_process.execSync 包装；测试传桩）
 * @param sha256 哈希函数（生产传 node:crypto createHash；测试传桩）
 * @returns 指纹结果；命令全挂时 fp 为空串（调用方应视为采集失败）
 */
export function collectFingerprint(
  run: CommandRunner,
  sha256: (input: string) => string
): FingerprintResult {
  const parts = { board: false, disk: false, guid: false }

  // 主板序列号：先试 wmic，失败退回 PowerShell
  let board = firstMeaningfulLine(run('wmic', ['baseboard', 'get', 'serialnumber']))
  if (!board) {
    board = firstMeaningfulLine(
      run('powershell', ['-NoProfile', '-Command', 'Get-CimInstance Win32_BaseBoard | Select-Object -ExpandProperty SerialNumber'])
    )
  }
  if (board) parts.board = true

  // 系统盘序列号
  let disk = firstMeaningfulLine(run('wmic', ['diskdrive', 'get', 'serialnumber']))
  if (!disk) {
    disk = firstMeaningfulLine(
      run('powershell', ['-NoProfile', '-Command', 'Get-CimInstance Win32_DiskDrive | Select-Object -First 1 -ExpandProperty SerialNumber'])
    )
  }
  if (disk) parts.disk = true

  // MachineGuid
  const guidRaw = firstMeaningfulLine(
    run('reg', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid'])
  )
  // reg query 输出形如 "    MachineGuid    REG_SZ    xxxxxxxx-xxxx-..."，取最后一段
  let guid: string | null = null
  if (guidRaw) {
    const segs = guidRaw.split(/\s+/)
    guid = segs[segs.length - 1] || null
  }
  if (guid) parts.guid = true

  // 三个分项全空 → 采集失败
  if (!parts.board && !parts.disk && !parts.guid) {
    return { fp: '', label: '', parts }
  }

  // 组合哈希：主板|系统盘|MachineGuid，缺项用空串占位（保证同机稳定）
  const combined = `${board ?? ''}|${disk ?? ''}|${guid ?? ''}`
  const fp = sha256(combined).slice(0, 16).toUpperCase()

  // 设备标签：取主板/系统盘的原始值拼一个可读串（台账展示用）
  const labelParts: string[] = []
  if (board) labelParts.push(`MB:${board}`)
  if (disk) labelParts.push(`DISK:${disk}`)
  if (guid) labelParts.push(`GUID:${guid.slice(0, 8)}`)

  return { fp, label: labelParts.join(' '), parts }
}
