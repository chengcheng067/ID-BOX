/**
 * 应用菜单安装（TODO-15 多标签页 T01 · docs/67 §1.3 T0）。
 *
 * ## 为什么 T01 第一件事就是拆菜单（顺序不可换）
 * 全仓唯一 `Menu.buildFromTemplate` 在 `main/index.ts` 的托盘菜单里，**从来没调用过
 * `Menu.setApplicationMenu`** ⇒ Electron 装的是默认应用菜单 ⇒ Windows 默认菜单里
 * **`Ctrl+W = Close Window` 是注册着的**。`frame: false` 只把菜单栏藏起来，加速键照常生效。
 *
 * 所以必须先拆菜单、**再**让渲染层绑 `Ctrl+W = 关标签`。反过来先绑键的话，两个 `Ctrl+W`
 * 竞争（有时关窗口、有时关标签），调试期必然被误判成"多标签页把软件搞崩了"。
 *
 * ## 打包 / 开发两态
 * - 打包态：`Menu.setApplicationMenu(null)` —— 用户一个菜单项都不需要；
 * - 开发态：只留"重新加载 / 强制重新加载 / 开发者工具(F12)"三项，够调试即可。
 *
 * ⚠️ **开发态菜单禁止出现** `role: 'windowMenu'` / `role: 'close'` / `role: 'quit'`，
 * 也不许给任何项写 `Ctrl+W` —— 否则等于只在开发态把 T0 撤销了，正式包看着正常、
 * 开发时却反复关窗口，最难查的那种回退。
 *
 * 不做的事：不改键位去绕开（`Ctrl+F4` / `Alt+W` 之类）—— `Ctrl+W` 是浏览器/编辑器/
 * 资源管理器共同惯例，正确做法是把系统的"关窗口"加速键拿掉，而不是换个怪键。
 */
import { app, Menu, type MenuItemConstructorOptions } from 'electron'

/**
 * 开发态最小菜单模板（导出供单测逐项核对，避免测试只能反推 Menu 对象内部结构）。
 *
 * 刻意不写 `Ctrl+W`；`reload` / `forceReload` 用 Electron 默认的 CmdOrCtrl+R /
 * CmdOrCtrl+Shift+R 语义（显式写出 accelerator 便于测试与排查）；`toggleDevTools` 的
 * `F12` 必须显式给 —— 不同 Electron 版本对 role 默认 accelerator 不完全一致。
 */
export function devMenuTemplate(): MenuItemConstructorOptions[] {
  return [
    { label: '重新加载', role: 'reload', accelerator: 'CmdOrCtrl+R' },
    { label: '强制重新加载', role: 'forceReload', accelerator: 'CmdOrCtrl+Shift+R' },
    { label: '开发者工具', role: 'toggleDevTools', accelerator: 'F12' }
  ]
}

/**
 * 安装应用菜单。**必须在 `createWindow()` 之前调用**（见文件头顺序约束）。
 *
 * 幂等：重复调用只会用新菜单覆盖旧菜单，不会残留 `Ctrl+W`。
 */
export function installAppMenu(): void {
  if (app.isPackaged) {
    Menu.setApplicationMenu(null)
    return
  }
  Menu.setApplicationMenu(Menu.buildFromTemplate(devMenuTemplate()))
}
