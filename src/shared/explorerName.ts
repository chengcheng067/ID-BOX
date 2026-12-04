/**
 * 钉选目录的 Explorer 命名（`名字 (2).jpg`）—— 纯函数，放在 shared 的理由见下。
 *
 * 产品里**刻意并存两套**重名风格（docs/65 §6.1，禁令）：
 * - 素材库内（导入 / 指派分类 / 重新归类）：`名字-2`，实现 `shared/naming.ts#uniqueName`；
 * - 钉选目录内（本次拖放新增）：`名字 (2)`（空格 + 半角括号），与 Windows 资源管理器一致。
 *
 * ⛔ 不许为了"看起来统一"把任意一侧改成另一侧：一侧是我们的库（内部约定），
 * 一侧是用户的盘（用户的肌肉记忆在资源管理器上）。
 *
 * 为什么纯函数放 shared 而不是 `main/pinnedCopy.ts`：渲染层在**拖拽经过**时就要预告
 * 「将存为 效果图 (2).jpg」（确认文案，PRD §3.3），如果渲染层自己再写一份"预览版"
 * 算法，两处必然漂移 —— 用户看到的预告名与真落盘名不一致是最难查的一类 bug。
 * 主进程 T02 的 `uniqueExplorerName` 直接复用本函数（只多做一次 `readdir` 取 `taken`）。
 */

/** Windows 文件名不区分大小写：`A.jpg` 与 `a.jpg` 是同一个名字 */
const sameName = (a: string, b: string): boolean => a.toLowerCase() === b.toLowerCase()

/** 把名字拆成「主名 + 扩展名」；无扩展名 / 隐藏文件名（`.gitignore`）时 ext 为 `''` */
export function splitExplorerName(name: string): { base: string; ext: string } {
  const at = name.lastIndexOf('.')
  // `at <= 0`：没有点，或点是首字符（`.gitignore` 这种没有"主名"）→ 整个名字都是主名
  if (at <= 0) return { base: name, ext: '' }
  return { base: name.slice(0, at), ext: name.slice(at) }
}

/**
 * 在 `taken` 里挑一个不冲突的名字：`名字 (2)`、`名字 (3)`……
 *
 * - **永不覆盖**（PRD §3.5）：调用方拿到的名字一定不与 `taken` 冲突；
 * - 序号从 2 起（资源管理器同款：第一份就是原名，重复才加括号序号）；
 * - 大小写不敏感（Windows 语义）——`A (2).JPG` 与 `a (2).jpg` 算重名；
 * - `taken` 可以是 Set / 数组，内部自行小写化（避免调用方各自记得 `toLowerCase`）。
 */
export function uniqueExplorerName(
  base: string,
  ext: string,
  taken: Iterable<string>
): string {
  const dotExt = ext === '' || ext.startsWith('.') ? ext : `.${ext}`
  const used = new Set<string>()
  for (const name of taken) used.add(name.toLowerCase())
  let candidate = `${base}${dotExt}`
  let n = 2
  while (used.has(candidate.toLowerCase())) {
    candidate = `${base} (${n})${dotExt}`
    n += 1
  }
  return candidate
}

/** 单段文件名的重名预览（拖拽预告用）：`效果图.jpg` + 已占用 → `效果图 (2).jpg` */
export function previewExplorerName(name: string, taken: Iterable<string>): string {
  const { base, ext } = splitExplorerName(name)
  return uniqueExplorerName(base, ext, taken)
}

/** 两个名字是否算同一个（Windows 大小写不敏感）—— 只导出给调用方做"是否改名"判断 */
export function isSameExplorerName(a: string, b: string): boolean {
  return sameName(a, b)
}
