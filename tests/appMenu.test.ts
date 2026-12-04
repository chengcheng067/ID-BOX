/**
 * TODO-15 T01 · 应用菜单安装单测（docs/67 §1.3 T0）。
 *
 * 要钉的两件事：
 * ① **打包态** `Menu.setApplicationMenu(null)` —— 拿掉 Windows 默认菜单里的
 *    `Ctrl+W = Close Window`（`frame:false` 只藏菜单栏，不废加速键）；
 * ② **开发态**只留 reload / forceReload / F12 三项，绝不出现 `windowMenu` / `close` /
 *    `quit` / `Ctrl+W`（否则等于只在开发态撤销 T0）。
 * 顺带源码守卫：`installAppMenu()` 在 `whenReady` 里**settings 读完、createWindow 之前**。
 *
 * Electron 在 vitest 里不可用 → `vi.mock('electron')` 只 mock `app.isPackaged` 与 Menu。
 */
import fs from 'node:fs'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const state = vi.hoisted(() => ({
  packaged: false,
  setMenuCalls: [] as Array<unknown>,
  templateCalls: [] as Array<unknown>
}))

vi.mock('electron', () => ({
  app: {
    get isPackaged() {
      return state.packaged
    }
  },
  Menu: {
    setApplicationMenu: (menu: unknown) => {
      state.setMenuCalls.push(menu)
    },
    buildFromTemplate: (template: unknown) => {
      state.templateCalls.push(template)
      return { __menu: template }
    }
  }
}))

const { devMenuTemplate, installAppMenu } = await import('../src/main/appMenu')

interface TemplateItem {
  label: string
  role?: string
  accelerator?: string
}

beforeEach(() => {
  state.packaged = false
  state.setMenuCalls.length = 0
  state.templateCalls.length = 0
})

describe('installAppMenu：打包态直接 null', () => {
  it('app.isPackaged === true → setApplicationMenu(null)，不建模板', () => {
    state.packaged = true
    installAppMenu()

    expect(state.setMenuCalls).toHaveLength(1)
    expect(state.setMenuCalls[0]).toBeNull()
    expect(state.templateCalls).toHaveLength(0)
  })

  it('反复调用是幂等的（不会把 null 又改回默认菜单）', () => {
    state.packaged = true
    installAppMenu()
    installAppMenu()
    expect(state.setMenuCalls).toEqual([null, null])
  })
})

describe('installAppMenu：开发态最小菜单', () => {
  it('恰好三项：reload / forceReload / toggleDevTools(F12)', () => {
    installAppMenu()
    const template = state.templateCalls[0] as TemplateItem[]
    expect(template).toHaveLength(3)
    expect(template.map((i) => i.role)).toEqual(['reload', 'forceReload', 'toggleDevTools'])
    expect(template.map((i) => i.label)).toEqual(['重新加载', '强制重新加载', '开发者工具'])
    expect(template[2]?.accelerator).toBe('F12')
    // buildFromTemplate 的产物确实被装上了（不是只算了个模板）
    expect(state.setMenuCalls).toHaveLength(1)
    expect(state.setMenuCalls[0]).toEqual({ __menu: template })
  })

  it('没有任何窗口/退出角色，也没有 Ctrl+W（T0 禁止项）', () => {
    installAppMenu()
    const template = state.templateCalls[0] as TemplateItem[]
    for (const item of template) {
      expect(item.role).not.toBe('windowMenu')
      expect(item.role).not.toBe('close')
      expect(item.role).not.toBe('quit')
      expect(String(item.accelerator ?? '').toLowerCase()).not.toContain('w')
    }
    expect(JSON.stringify(template).toLowerCase()).not.toContain('ctrl+w')
  })

  it('devMenuTemplate() 是纯模板，可单独核对', () => {
    expect(devMenuTemplate()).toEqual(state.templateCalls[0] ?? devMenuTemplate())
    // 两次调用互不共享数组（T04 之后会被复用，别改出单例可变数组）
    const a = devMenuTemplate()
    const b = devMenuTemplate()
    expect(a).not.toBe(b)
  })
})

describe('调用位置：settings 读完 → installAppMenu → createWindow', () => {
  const main = fs.readFileSync('src/main/index.ts', 'utf8')

  it('全仓只有 main/index.ts 一处调用（菜单不能被别处重新装回去）', () => {
    const calls = main.match(/installAppMenu\(\)/g) ?? []
    // 1 次 import 名 + 1 次调用：文本里 `installAppMenu` 出现 2 次，但带括号只有 1 次
    expect(calls).toHaveLength(1)
    expect(main).toContain("import { installAppMenu } from './appMenu'")
  })

  it('whenReady 内顺序正确：loadSettings → installAppMenu → createWindow', () => {
    const ready = main.indexOf('app.whenReady().then(async () => {')
    expect(ready).toBeGreaterThan(0)
    const body = main.slice(ready, ready + 4000)
    const loaded = body.indexOf('settings = await loadSettings()')
    const installed = body.indexOf('installAppMenu()')
    // 从 installed 之后才开始找 createWindow：注释里也写了"createWindow() 之前"
    const window = body.indexOf('createWindow()', installed + 1)
    expect(loaded).toBeGreaterThanOrEqual(0)
    expect(installed).toBeGreaterThan(loaded)
    expect(window).toBeGreaterThan(installed)
  })

  it('appMenu.ts 不 import electron 之外的运行时依赖（不碰 logger/settings）', () => {
    const src = fs.readFileSync('src/main/appMenu.ts', 'utf8')
    expect(src).toContain("from 'electron'")
    expect(src).not.toContain("from './logger'")
    expect(src).not.toContain("from './settings'")
  })

  it('源码守卫（剥注释）：代码里没有 close / windowMenu / Ctrl+W', () => {
    // 只看真实代码：文件头注释逐字解释了"为什么禁止这些角色"，会被字面断言误伤
    const code = fs
      .readFileSync('src/main/appMenu.ts', 'utf8')
      .replace(/\/\*[\s\S]*?\*\//g, '')
      .replace(/\/\/.*$/gm, '')
    expect(code).not.toMatch(/role:\s*['"](close|windowMenu|quit)['"]/)
    expect(code).not.toMatch(/Ctrl\+W/i)
    expect(code).toContain('Menu.setApplicationMenu(null)')
    expect(code).toContain('toggleDevTools')
  })
})
