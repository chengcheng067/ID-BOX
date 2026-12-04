/**
 * TODO-15 T02 · 标签状态接线与标签栏源码守卫（docs/67 v1.1 §1.5 / §5 T02）。
 *
 * vitest 是 `environment:'node'`（没有 jsdom），三态渲染无法真渲染 → 这里用源码守卫
 * 钉住**结构**，纯行为由 `tests/pinnedTabs.test.ts` 的表驱动用例覆盖：
 * ① App 两个**独立**渲染条件（标签栏常驻 / 浏览器按 activeId 挂载）；
 * ② 五个动作全部委托 `logic/pinnedTabs.ts`，组件里没有第二套状态逻辑；
 * ③ 回首页只改 activeId、保留 tabs；首页视图无标签看着像选中；
 * ④ 标签栏 §1.5 的硬规格（36px / 三段 / 关闭热区 / 中键 / scrollIntoView / 10 上限）；
 * ⑤ `PinnedFolderBrowser` 的 T02 最小接缝（五 props，内部状态未受控化）。
 */
import fs from 'node:fs'
import { describe, expect, it } from 'vitest'

const read = (rel: string): string =>
  fs.readFileSync(new URL(`../${rel}`, import.meta.url), 'utf8').replace(/\r\n/g, '\n')
const code = (rel: string): string =>
  read(rel)
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/\/\/.*$/gm, '')

const APP = 'src/renderer/App.tsx'
const TABS = 'src/renderer/components/home/PinnedTabs.tsx'
const CSS = 'src/renderer/components/home/pinned-tabs.css'
const BROWSER = 'src/renderer/components/home/PinnedFolderBrowser.tsx'

// ── ① 两个独立渲染条件 ────────────────────────────────────────────────────

describe('App 三态：标签栏与内容区是两个正交条件', () => {
  const app = code(APP)

  it('0 标签 + 首页：标签栏不渲染、HomeCover 渲染', () => {
    expect(app).toContain('pinnedTabs.tabs.length > 0 ? (')
    expect(app).toContain('activeTab !== null ? (')
    // 两个条件必须写成两个独立三元，不许合成一个
    expect(app).not.toContain('pinnedTabs.tabs.length > 0 && activeTab !== null')
    expect(app).toContain('<HomeCover')
  })

  it('3 标签 + 首页：标签栏照常渲染、浏览器完全不挂载', () => {
    expect(app).toContain('<PinnedTabs')
    expect(app).toContain('state={pinnedTabs}')
    // 浏览器只在 activeTab 非空时挂；不是 display:none 隐藏
    const branch = app.slice(app.indexOf('activeTab !== null ? ('), app.indexOf('<HomeCover'))
    expect(branch).toContain('<PinnedFolderBrowser')
    expect(branch).not.toContain('display: none')
    expect(branch).not.toContain('hidden')
  })

  it('3 标签 + 浏览：key=tabId 单实例重挂载', () => {
    expect(app).toContain('key={activeTab.id}')
    expect(app).toContain('tabId={activeTab.id}')
    expect(app).toContain('pinId={activeTab.pinId}')
    expect(app).toContain('pinName={livePinNameOf(activeTab, stableHomePinnedFolders)}')
    // 不许 keep-alive 循环渲染（PinnedThumb 渲染即请求，10 实例 = 10×2000 IPC）
    expect(app).not.toContain('.map((tab) => <PinnedFolderBrowser')
  })
})

// ── ② 五个动作委托纯函数 ──────────────────────────────────────────────────

describe('App 动作：不重算状态，全部委托 pinnedTabs 纯函数', () => {
  const app = code(APP)

  it('state 初值 EMPTY_TABS（没有 pinnedBrowser 单对象）', () => {
    expect(app).toContain('useState<PinnedTabsState>(EMPTY_TABS)')
    expect(app).not.toContain('useState<{ id: string; name: string } | null>')
    expect(app).not.toContain('setPinnedBrowser')
  })

  it('open / close / activate / cycle / home 五个动作都有纯函数调用', () => {
    for (const call of [
      'openTab(pinnedTabs,',
      'closeTab(s,',
      'activateTab(s,',
      'cycleTab(s,',
      'enterHomeView(s)'
    ]) {
      expect(app, `缺少纯函数调用 ${call}`).toContain(call)
    }
    // 组件里不许自己写焦点转移 / 上限的算术
    expect(app).not.toContain('tabs.length >= MAX_PINNED_TABS ?')
  })

  it('回首页只切视图：标签栏按钮置 exitRequest，退场结束才 enterHomeView', () => {
    expect(app).toContain('onHome={requestHomeView}')
    const fn = app.slice(app.indexOf('const requestHomeView'), app.indexOf('/** 浏览器退场结束'))
    expect(fn).toContain('setExitRequest(true)')
    expect(fn).not.toContain('setPinnedTabs((s) => closeTab')
    const ready = app.slice(app.indexOf('const handleExitReady'))
    expect(ready).toContain("intent === 'home'")
    expect(ready).toContain('return enterHomeView(s)')
  })

  it('「+」按三态取 pin：浏览取当前 tab / 首页取末个 tab / 0 标签置灰', () => {
    const body = app.slice(app.indexOf('const newTabFromBar'), app.indexOf('const newTabFromBar') + 900)
    expect(body).toContain('newTabPinIdOf(pinnedTabs)')
    expect(body).toContain('activeTabOf(pinnedTabs)?.pinId')
    expect(body).toContain('先从首页打开一个快速访问文件夹')
    // 10 上限的 notice 在唯一新建入口 openPinnedTab 里（所有新建路径共用）
    expect(app).toContain('最多 10 个标签，请先关掉一些')
  })

  it('入场动画只在新建标签时播；切标签/回旧标签不播', () => {
    const appCode = code(APP)
    expect(appCode).toContain('setPlayEnter(true)')
    expect(appCode).toContain('setPlayEnter(false)')
    expect(appCode).toContain('animateEnter={playEnter}')
    const browser = code(BROWSER)
    expect(browser).toContain("animateEnter ? 'pinned-browser-enter' : ''")
  })
})

// ── ③ 首页视图无激活态 ────────────────────────────────────────────────────

describe('首页视图：所有标签非激活，标签栏仍有底色分隔', () => {
  const tabs = code(TABS)
  const css = read(CSS)

  it('active 只在 activeId 非空时可能为真', () => {
    expect(tabs).toContain("const active = activeId !== null && item.id === activeId")
    expect(tabs).toContain('data-view={activeId === null ? \'home\' : \'browse\'}')
    // 首页视图下不触发 scrollIntoView（没有激活项可滚）
    const effect = tabs.slice(tabs.indexOf('useEffect(() =>'), tabs.indexOf('const noTabs'))
    expect(effect).toContain('if (activeId === null) return')
    expect(effect).toContain('scrollIntoView')
  })

  it('CSS 用 data-view 出两种底色，首页视图标签区降到 80%', () => {
    expect(css).toContain("[data-view='browse']")
    expect(css).toContain('var(--bg-canvas)')
    expect(css).toContain('opacity: 0.8')
  })

  it('2026-12-04 液态玻璃泡泡：激活标签 = 磨砂胶囊，surface-card 实底与 2px 顶条退役', () => {
    // 材质：backdrop-filter 豁免（用户 2026-12-04 点名，全仓第三处）+ 渐变填充
    expect(css).toMatch(/\.ptab-active \{[\s\S]*?backdrop-filter: blur/)
    // 2026-12-04 微调轮：填充峰值 0.30→0.34（顶亮更清楚）
    expect(css).toMatch(/\.ptab-active \{[\s\S]*?linear-gradient\(\s*-75deg,\s*rgba\(255, 255, 255, 0\.1\),\s*rgba\(255, 255, 255, 0\.34\),\s*rgba\(255, 255, 255, 0\.1\)\s*\)/)
    // 立体光影 inset 三件套：顶部内暗 / 底部内亮（水珠感关键层）/ 内圈弥散光
    expect(css).toMatch(/\.ptab-active \{[\s\S]*?inset 0 1px 1px rgba\(0, 0, 0, 0\.06\)/)
    expect(css).toMatch(/\.ptab-active \{[\s\S]*?inset 0 -1px 1px rgba\(255, 255, 255, 0\.45\)/)
    expect(css).toMatch(/\.ptab-active \{[\s\S]*?inset 0 0 1px 2px rgba\(255, 255, 255, 0\.15\)/)
    // 外投影三层 = 收敛版（2026-12-04 微调轮：阴影往泡身收）：贴身 1px / 中 3px/8px / 大 8px/18px blur，alpha ≤0.04
    expect(css).toMatch(/\.ptab-active \{[\s\S]*?0 1px 1px rgba\(0, 0, 0, 0\.04\)/)
    expect(css).toMatch(/\.ptab-active \{[\s\S]*?0 3px 8px rgba\(0, 0, 0, 0\.04\)/)
    expect(css).toMatch(/\.ptab-active \{[\s\S]*?0 8px 18px rgba\(0, 0, 0, 0\.03\)/)
    // 静态反光带 ::after：白渐变横带 + screen 混合（玻璃质感暗示）；微调轮峰值 0.42→0.55、带高 34%→38%
    expect(css).toMatch(/\.ptab-active::after \{[\s\S]*?mix-blend-mode: screen/)
    expect(css).toMatch(/\.ptab-active::after \{[\s\S]*?linear-gradient\(/)
    expect(css).toMatch(/\.ptab-active::after \{[\s\S]*?height: 38%/)
    expect(css).toMatch(/\.ptab-active::after \{[\s\S]*?rgba\(255, 255, 255, 0\.55\) 50%/)
    expect(css).toMatch(/\[data-theme='dark'\] \.ptab-active::after/)
    const darkAfter = css.slice(css.indexOf("[data-theme='dark'] .ptab-active::after"), css.indexOf('/* 激活圆点'))
    expect(darkAfter).toContain('rgba(255, 255, 255, 0.22) 50%')
    // 均匀 color-mix 填充已死（那是"半透明贴片"的来源）；外描边已去（贴纸边）
    const lightBlock = css.slice(css.indexOf('.ptab-active {'), css.indexOf('.ptab-active::after'))
    expect(lightBlock).not.toContain('color-mix(in srgb, #ffffff 45%, transparent)')
    expect(lightBlock).not.toMatch(/^\s*border:/m)
    // 单层硬边已死（max blur 8px / alpha 0.10 就是切边来源）
    expect(lightBlock).not.toMatch(/0 2px 8px rgba\(0, 0, 0, 0\.1\)/)
    // 贴边暗环已死：拉大轮旧值（4px/12px、12px/28px）与软化轮旧值（8px/20px）都不许回来
    expect(lightBlock).not.toMatch(/0 4px 12px|0 12px 28px|0 8px 20px/)
    // 深色主题：inset 亮暗层方向相反（顶部内亮 + 底部内暗）
    const darkBlock = css.slice(css.indexOf("[data-theme='dark'] .ptab-active {"), css.indexOf("[data-theme='dark'] .ptab-active::after"))
    expect(darkBlock).toContain('inset 0 1px 1px rgba(255, 255, 255, 0.14)')
    expect(darkBlock).toContain('inset 0 -1px 1px rgba(0, 0, 0, 0.4)')
    // 旧高对比块已死：.ptab-active 不再用 surface-card 实底、::before 2px 顶条删除
    const activeBlock = css.slice(css.indexOf('.ptab-active {'), css.indexOf('.ptab-dot'))
    expect(activeBlock).not.toContain('var(--surface-card)')
    expect(css).not.toContain('.ptab-active::before')
    expect(css).not.toContain('height: 2px')
    // 形状：悬浮胶囊（rounded-full）+ 行内居中（items-center），贴顶 rounded-t-btn / items-stretch 已死
    expect(tabs).toContain('rounded-full')
    expect(tabs).not.toContain('rounded-t-btn')
    expect(tabs).toContain('min-w-0 flex-1 items-center gap-1 overflow-x-auto')
    expect(tabs).not.toContain('items-stretch')
    // 激活指示：文字 accent + 左侧圆点（恒定占位 visibility）
    expect(tabs).toContain("active ? 'ptab-active text-accent' : 'text-secondary'")
    expect(tabs).toContain('ptab-dot h-1.5 w-1.5 shrink-0 rounded-full bg-accent')
    expect(css).toContain('.ptab-dot {')
    expect(css).toContain('.ptab-active .ptab-dot {')
    // 圆点不激活时恒定占位：visibility 而非 display
    const dotBlock = css.slice(css.indexOf('.ptab-dot {'), css.indexOf('.ptab:focus-visible'))
    expect(dotBlock).toContain('visibility: hidden')
  })

  it('2026-12-04 补充轮：阴影裁切负边距补偿 + 回首页按钮玻璃气泡', () => {
    // ① .ptabs-scroll 负边距补偿：padding 留余量 + margin 原样抵消，布局零位移
    const scrollBlock = css.slice(css.indexOf('.ptabs-scroll {'), css.indexOf('.ptab {', css.indexOf('.ptabs-scroll')))
    expect(scrollBlock).toContain('padding: 6px 12px')
    expect(scrollBlock).toContain('margin: -6px -12px')
    // ② 回首页按钮玻璃气泡：类存在 + 接线（形状 rounded-full 与激活胶囊同语言）
    expect(css).toContain('.ptabs-homebtn {')
    expect(tabs).toContain('ptabs-homebtn')
    expect(tabs).toMatch(/ptabs-homebtn btn btn-ghost.*rounded-full/)
    expect(tabs).toMatch(/className="ptabs-homebtn btn btn-ghost/)
    // 材质同配方但更透：浅色 0.06/0.21/0.06（微调轮同比例提亮；ptab-active 是 0.1/0.34/0.1）
    const homebtnBlock = css.slice(css.indexOf('.ptabs-homebtn {'), css.indexOf('.ptabs-homebtn:hover'))
    expect(homebtnBlock).toMatch(/linear-gradient\(\s*-75deg,\s*rgba\(255, 255, 255, 0\.06\),\s*rgba\(255, 255, 255, 0\.21\),\s*rgba\(255, 255, 255, 0\.06\)\s*\)/)
    expect(homebtnBlock).toMatch(/backdrop-filter: blur/)
    // 阴影同步收敛：8px/18px 档（拉大轮的 12px/28px 不许回来）
    expect(homebtnBlock).toMatch(/0 8px 18px rgba\(0, 0, 0, 0\.02\)/)
    expect(homebtnBlock).not.toMatch(/0 12px 28px/)
    // 深色主题更透：0.03/0.095/0.03
    const darkHomebtn = css.slice(css.indexOf("[data-theme='dark'] .ptabs-homebtn {"), css.indexOf("[data-theme='dark'] .ptabs-homebtn:hover"))
    expect(darkHomebtn).toMatch(/rgba\(255, 255, 255, 0\.03\),\s*rgba\(255, 255, 255, 0\.095\),\s*rgba\(255, 255, 255, 0\.03\)/)
    // 豁免声明扩展覆盖 homebtn
    expect(css).toContain('同批豁免')
    // 它不是激活态指示：无圆点
    expect(homebtnBlock).not.toContain('ptab-dot')
  })

  it('2026-12-04 合并返工：标签栏是「一张卡」的上半（同语言浮岛，不再通栏直角条）', () => {
    // browse 态：与头卡同底色/描边 token + 只上圆角 + 无底边（分隔线让位给头卡上边框）
    const browseBlock = css.slice(css.indexOf(".ptabs[data-view='browse']"), css.indexOf('.ptabs[data-view=\'home\'] .ptabs-scroll'))
    expect(browseBlock).toContain('border-radius: var(--radius-modal) var(--radius-modal) 0 0')
    expect(browseBlock).toContain('border-bottom: none')
    expect(browseBlock).toContain('margin-top: 16px')
    // 基础 .ptabs 与头卡同语言：color-mix --bg-canvas 80% + 白 10% 描边 + mx 边距
    const baseBlock = css.slice(css.indexOf('.ptabs {'), css.indexOf(".ptabs[data-view='browse']"))
    expect(baseBlock).toContain('color-mix(in srgb, var(--bg-canvas) 80%, transparent)')
    expect(baseBlock).toContain('color-mix(in srgb, #ffffff 10%, transparent)')
    expect(baseBlock).toContain('margin: 0 20px')
    // Tailwind 根节点不再带通栏 border-b（那条直角分隔线已死）
    expect(tabs).not.toContain('border-b border-line')
    // 组件根节点仍挂着 .ptabs + data-view 三元（claim / h-9 命中区不许被动）
    expect(tabs).toContain('className="ptabs flex h-9 shrink-0 items-center gap-1 px-2"')
    // 头卡出下半：mt-4 已删（上移给标签栏），圆角只留下半
    const browserCss = read('src/renderer/components/home/pinned-browser.css')
    const headBlock = browserCss.slice(browserCss.indexOf('.pinned-browser-head {'), browserCss.indexOf('.pinned-browser-foot'))
    expect(headBlock).toContain('border-radius: 0 0 var(--radius-modal) var(--radius-modal)')
    expect(code(BROWSER)).toContain('pinned-browser-head mx-5 shrink-0')
    expect(code(BROWSER)).not.toContain('pinned-browser-head mx-5 mt-4')
  })

  it('无激活标签绝不残留激活态（泡泡/圆点只跟 active 走）', () => {
    expect(tabs).not.toContain('active={true}')
    expect(tabs).not.toContain("state.activeId ?? ''")
    expect(css).toContain('.ptab-dot {')
    expect(css).toContain('.ptab-active .ptab-dot {')
  })
})

// ── ④ 标签栏 §1.5 硬规格 ──────────────────────────────────────────────────

describe('PinnedTabs：36px / 三段 / 热区 / 中键 / 上限', () => {
  const tabs = code(TABS)
  const css = read(CSS)

  it('根节点 h-9 三态同高，内部三段：回首页 / 滚动区 / +', () => {
    expect(tabs).toContain('flex h-9 shrink-0 items-center')
    expect(tabs.indexOf('onClick={onHome}')).toBeLessThan(tabs.indexOf('ptabs-scroll'))
    expect(tabs.indexOf('ptabs-scroll')).toBeLessThan(tabs.lastIndexOf('onClick={onNew}'))
    // 2026-12-04 液态玻璃返工：条目垂直居中（items-center）= 胶囊在 36px 行内悬浮
    expect(tabs).toContain('min-w-0 flex-1 items-center gap-1 overflow-x-auto')
  })

  it('标签宽 180 / 窄窗 120 / 上限 200，滚动条隐藏', () => {
    expect(tabs).toContain('w-[180px] min-w-[120px] max-w-[200px]')
    expect(css).toContain('scrollbar-width: none')
    expect(css).toContain('::-webkit-scrollbar')
    expect(css).toContain('display: none')
    expect(css).toContain('@media (max-width: 899px)')
    expect(css).toContain('width: 120px')
  })

  it('关闭按钮恒定占位（opacity 不用 display），命中区 20×20', () => {
    expect(tabs).toContain('ptab-close')
    expect(tabs).toContain('h-5 w-5')
    expect(css).toContain('.ptab-close {\n  opacity: 0;\n}')
    expect(css).not.toMatch(/\.ptab-close[^{]*\{[^}]*display:\s*none/)
    // 首页视图下也照常可关（不因 activeId 为 null 而禁掉 close）
    expect(tabs).toContain('onClick={(e) => {\n                  e.stopPropagation()')
  })

  it('中键两处都接：mousedown 防自动滚动 + auxclick 关标签', () => {
    expect(tabs).toContain('onMouseDown={(e) => {\n                if (e.button === 1) e.preventDefault()')
    expect(tabs).toContain('onAuxClick={(e) => {\n                if (e.button !== 1) return')
    expect(tabs).toContain('onClose(item.id)')
  })

  it('+ 的 disabled 与 title 三态齐全（T05：拖拽中一并 disabled）', () => {
    expect(tabs).toContain('disabled={noTabs || newTabBlocked || dragActive}')
    expect(tabs).toContain('先从首页打开一个快速访问文件夹')
    expect(tabs).toContain('最多 10 个标签')
    expect(tabs).toContain('新建标签')
  })

  it('展示模型来自纯函数，不许在组件里重算标题', () => {
    expect(tabs).toContain('toTabItems(state, pins)')
    expect(tabs).toContain('item.pathText')
    expect(tabs).not.toContain('segments.slice(-1)')
  })
})

// ── ⑤ PinnedFolderBrowser 最小接缝 ────────────────────────────────────────

describe('PinnedFolderBrowser：T02 只改接缝，不动内部状态', () => {
  const browser = code(BROWSER)

  it('五个新 props 到位，旧 onClose 已从浏览器 props 移除', () => {
    const propsBlock = browser.slice(
      browser.indexOf('export interface PinnedFolderBrowserProps'),
      browser.indexOf('const UNDO_BAR_SECONDS')
    )
    for (const p of ['tabId:', 'onExitReady:', 'animateEnter:', 'exitRequest:', 'isOnlyTab:']) {
      expect(propsBlock, `缺少 props ${p}`).toContain(p)
    }
    expect(propsBlock).not.toContain('onClose: () => void')
    expect(browser).not.toContain('setTimeout(onClose')
  })

  it('退出统一经 requestExit(intent) 且绑定发起退场的 tabId（T03 转场身份），回首页不删标签', () => {
    expect(browser).toMatch(/window\.setTimeout\(\(\) => onExitReady\(\w+TabId\w*, intent\), EXIT_ANIM_MS\)/)
    expect(browser).toContain("requestExit('home')")
    expect(browser).toContain("requestExit('close')")
    // 'home' 分支只发 intent，绝不在这里 dispatch 任何删除/关标签动作
    const homeBlock = browser.slice(browser.indexOf("requestExit('home')"), browser.indexOf("requestExit('home')") + 260)
    expect(homeBlock).not.toContain('closeTab')
    expect(homeBlock).not.toContain('trash')
  })

  it('错误卡按钮文案随 isOnlyTab 切换', () => {
    expect(browser).toContain("isOnlyTab ? '回首页' : '关闭此标签'")
  })
})

// ── ⑥ PinnedFolderBrowser 快照保真（T03 · docs/67 §1.2）────────────────────

describe('PinnedFolderBrowser：T03 受控化（快照初始化 / 上行 / 卸载提交 / 首帧豁免）', () => {
  const browser = code(BROWSER)

  it('props 契约：initialSnapshot / onSnapshotChange 就位，onExitReady 携带 tabId', () => {
    const propsBlock = browser.slice(
      browser.indexOf('export interface PinnedFolderBrowserProps'),
      browser.indexOf('const UNDO_BAR_SECONDS')
    )
    for (const p of ['initialSnapshot:', 'onSnapshotChange:', 'tabId:']) {
      expect(propsBlock, `缺少 props ${p}`).toContain(p)
    }
    expect(propsBlock).toContain("onExitReady: (tabId: string, intent: 'close' | 'home') => void")
  })

  it('S2：history / selected 从快照初始化（挂载时读一次）', () => {
    expect(browser).toContain('useState<PinnedHistory>(() => initialSnapshot.history)')
    expect(browser).toContain('new Set(initialSnapshot.selected)')
    expect(browser).toContain('initialSnapshot.scrollTop')
    // 父永不回灌：不允许出现从 props 回写本地 state 的受控写法
    expect(browser).not.toContain('setHistory(initialSnapshot')
    expect(browser).not.toContain('setSelected(initialSnapshot')
  })

  it('S3：history 上行 effect 跳过挂载首跑（firstRef）', () => {
    const block = browser.slice(
      browser.indexOf('firstHistoryRunRef'),
      browser.indexOf('historyRef = useRef')
    )
    expect(block).toContain('onSnapshotChange({ history })')
    expect(block).toContain('firstHistoryRunRef.current = false')
    expect(block).toContain('[history, onSnapshotChange]')
  })

  it('S4：卸载提交经 refs（history/selected/scrollTop 三键一次发齐），与卸载原因无关', () => {
    const at = browser.indexOf('historyRef = useRef<PinnedHistory>(history)')
    expect(at).toBeGreaterThanOrEqual(0)
    const block = browser.slice(at, at + 900)
    expect(block).toContain('scrollTopRef.current')
    expect(block).toContain('selectedRef.current')
    expect(block).toContain('history: historyRef.current')
    // 卸载提交里绝不允许删标签 / 清快照（那是 closeTab 的职责）
    expect(block).not.toContain('closeTab')
    expect(block).not.toContain('EMPTY_TABS')
  })

  it('S5：滚动只写 ref 采集；useLayoutEffect 在 !loading && !error 一次性恢复', () => {
    expect(browser).toMatch(/scrollTopRef\.current = container\.scrollTop/)
    const restore = browser.slice(
      browser.indexOf('scrollTopRestoredRef'),
      browser.indexOf('scrollTopRestoredRef') + 900
    )
    expect(restore).toContain('useLayoutEffect')
    expect(restore).toContain('loading || error !== null')
    expect(restore).toContain('container.scrollTop = initialSnapshot.scrollTop')
    // 只恢复一次（刷新/换层不再跳）
    expect(restore).toContain('scrollTopRestoredRef.current = true')
  })

  it('S6：换层清选中有 prevRelPathRef 首帧豁免（防快照恢复被当场抹掉）', () => {
    expect(browser).toContain('prevRelPathRef')
    const block = browser.slice(
      browser.indexOf('prevRelPathRef'),
      browser.indexOf('prevRelPathRef') + 700
    )
    expect(block).toContain('clearSelection()')
    expect(block).toContain('relPath')
  })

  it('S8：加载完成后裁剪失效选中（防幽灵计数），只跑一次', () => {
    expect(browser).toContain('selectionPrunedRef')
    const block = browser.slice(
      browser.indexOf('selectionPrunedRef'),
      browser.indexOf('selectionPrunedRef') + 900
    )
    expect(block).toContain('setSelected(new Set(next))')
    expect(block).not.toContain('closeTab')
  })
})

// ── ⑦ App 侧快照回写（T03 · docs/67 §3.5 / §8.1 坑 #5）────────────────────

describe('App：patchTabSnapshot 函数式 + handleExitReady 携带发起 tabId', () => {
  const app = code(APP)

  it('patchTabSnapshot 用函数式 setState（闭包旧值会把 activeId 覆盖回去）', () => {
    const at = app.indexOf('const patchTabSnapshot')
    expect(at).toBeGreaterThanOrEqual(0)
    const body = app.slice(at, at + 400)
    expect(body).toContain('setPinnedTabs((s) => patchTab(s, tabId, patch))')
  })

  it('handleExitReady 按 (tabId, intent) 关"发起退场的那个标签"，不读当前 activeId', () => {
    const at = app.indexOf('const handleExitReady')
    const body = app.slice(at, at + 800)
    expect(body).toContain("(exitingTabId: string, intent: 'close' | 'home')")
    expect(body).toContain('closeTab(s, exitingTabId)')
    expect(body).toContain('enterHomeView(s)')
    // 不许再出现"事后读 activeId 关标签"的旧写法
    expect(body).not.toContain('closeTab(s, s.activeId)')
  })

  it('挂载点传 initialSnapshot={activeTab}，onSnapshotChange 是绑定 tabId 的稳定引用', () => {
    expect(app).toContain('initialSnapshot={activeTab}')
    // 内联箭头每帧换引用 → 浏览器 history 上行 effect 每渲染跑一次 = 无限循环
    expect(app).not.toContain('onSnapshotChange={(patch) =>')
    expect(app).toContain('onSnapshotChange={patchActiveTabSnapshot}')
    const fn = app.slice(app.indexOf('const patchActiveTabSnapshot'), app.indexOf('const patchActiveTabSnapshot') + 500)
    expect(fn).toContain('patchTabSnapshot(activeTabId, patch)')
  })
})

// ── ⑧ 标签页快捷键（T04 · docs/67 §6.4 三闸门）───────────────────────────

describe('App 标签页快捷键：Ctrl+W / Ctrl+T / Ctrl+Tab 三闸门', () => {
  const app = code(APP)

  /** 快捷键 effect 的函数体（从 effect 开始到挂监听为止） */
  const fn = app.slice(
    app.indexOf('const onTabKey'),
    app.indexOf("window.addEventListener('keydown', onTabKey)")
  )

  it('四个键只在这一处处理（浏览器内绝不重复消费）', () => {
    const browser = code(BROWSER)
    // App 有 onTabKey；浏览器 keydown 里不得出现这四个键
    expect(fn).toContain("e.key === 'w'")
    for (const k of ["'w'", "'t'", "'Tab'"]) {
      // 浏览器 keydown 段（从 onKey 到挂监听）里没有 Ctrl+W/T/Tab 分支
      const key = browser.slice(
        browser.indexOf('const onKey = (e: KeyboardEvent)'),
        browser.indexOf("window.addEventListener('keydown', onKey)")
      )
      expect(key).not.toContain(`e.key === ${k}`)
    }
    // T02 的 void cyclePinnedTab 占位已随接线删除
    expect(app).not.toContain('void cyclePinnedTab')
  })

  it('闸门① isTypingTarget 在所有键判定之前', () => {
    const typing = fn.indexOf('isTypingTarget(e.target)')
    expect(typing).toBeGreaterThan(-1)
    expect(typing).toBeLessThan(fn.indexOf("e.key === 'w'"))
  })

  it('闸门② Esc 层栈 / 确认类弹窗在场让路', () => {
    expect(fn).toContain('hasEscLayer()')
    expect(fn).toContain('pendingDelete')
  })

  it('闸门③ 首页视图 Ctrl+W 无动作（绝不关窗口）；Ctrl+T 0 标签给 notice', () => {
    const closeBlock = fn.slice(fn.indexOf('if (isClose)'), fn.indexOf('if (isCycle)'))
    expect(closeBlock).toContain('pinnedTabs.activeId === null')
    expect(closeBlock).toContain('return')
    // Ctrl+T 的 0 标签路径：newTabPinIdOf → null → notice
    expect(fn).toContain('newTabPinIdOf(pinnedTabs)')
    expect(fn).toContain('先从首页打开一个快速访问文件夹')
    // 切换：shift 反向（Ctrl+Shift+Tab = -1）
    expect(fn).toContain('cyclePinnedTab(e.shiftKey ? -1 : 1)')
  })

  it('Ctrl+W 走 closePinnedTab（唯一关闭入口），监听依赖含 pinnedTabs', () => {
    expect(fn).toContain('closePinnedTab(pinnedTabs.activeId)')
    const deps = app.slice(
      app.indexOf('window.addEventListener(\'keydown\', onTabKey)'),
      app.indexOf("window.addEventListener('keydown', onTabKey)") + 300
    )
    expect(deps).toContain('[pinnedTabs, closePinnedTab, cyclePinnedTab, openPinnedTab]')
  })
})

// ── ⑨ 三处「在新标签页打开」入口接线（T04 · docs/67 §3.1）────────────────

describe('T04 三处新标签入口接线', () => {
  const app = code(APP)
  const browser = code(BROWSER)
  const cover = code('src/renderer/components/home/HomeCover.tsx')

  it('① 首页 pin 卡：HomeCover 有 onOpenPinnedInNewTab/newTabBlocked，App 已传', () => {
    expect(cover).toContain('onOpenPinnedInNewTab:')
    expect(cover).toContain('newTabBlocked')
    expect(app).toContain('onOpenPinnedInNewTab={openHomePinnedInNewTab}')
    expect(app).toContain('newTabBlocked={newTabBlocked}')
  })

  it('② 浏览器条目菜单：pinnedEntryMenuItems 调用传 onOpenInNewTab 与 { blocked }', () => {
    expect(browser).toContain('onOpenInNewTab: () => {')
    expect(browser).toContain('{ blocked: newTabBlocked }')
  })

  it('③ 面包屑右键：crumbMenu 单项菜单 + 每段 onContextMenu', () => {
    expect(browser).toContain('openCrumbMenu(crumb.index, e)')
    expect(browser).toContain('<PinnedBrowserMenu')
    const crumbBlock = browser.slice(
      browser.indexOf('crumbMenuItems'),
      browser.indexOf('crumbMenuItems') + 900
    )
    expect(crumbBlock).toContain('在新标签页打开')
    expect(crumbBlock).toContain('onOpenInNewTab(target)')
  })

  it('浏览器 props 契约：onOpenInNewTab / newTabBlocked 在 props 接口里', () => {
    const propsBlock = browser.slice(
      browser.indexOf('export interface PinnedFolderBrowserProps'),
      browser.indexOf('const UNDO_BAR_SECONDS')
    )
    expect(propsBlock).toContain('onOpenInNewTab: (segments: readonly string[]) => void')
    expect(propsBlock).toContain('newTabBlocked: boolean')
    expect(app).toMatch(/onOpenInNewTab=\{\(segments\) =>/)
  })
})

// ── ⑩ T05 拖放锚点 + 标签栏禁落（docs/67 v1.1 §4.2/§4.3/§4.4） ─────────────

describe('T05 · 拖放视图锚点：记录 / 丢弃 / 复位', () => {
  const app = code(APP)
  // 拖放 effect 函数体（从 onEnter 起点到监听器挂载行）
  const dropStart = app.indexOf('const onEnter = (e: DragEvent)')
  const dropEnd = app.indexOf("window.addEventListener('dragenter', onEnter)")
  const dropBody = app.slice(dropStart, dropEnd)

  it('dragenter depth 0→1 记锚点 + 置 dragActive；不在 dragover 逐帧刷新', () => {
    const enterBlock = dropBody.slice(0, dropBody.indexOf('const onOver'))
    expect(enterBlock).toContain('if (depth === 0) {')
    expect(enterBlock).toContain('dragViewAnchorRef.current = viewAnchorOf(pinnedTabsRef.current)')
    expect(enterBlock).toContain('dragActiveRef.current = true')
    expect(enterBlock).toContain('setDragActive(true)')
    // dragover（onOver）里不许碰锚点 —— 逐帧刷新会把"起点"洗掉
    const overBlock = dropBody.slice(
      dropBody.indexOf('const onOver'),
      dropBody.indexOf('const onLeave')
    )
    expect(overBlock).not.toContain('dragViewAnchorRef')
  })

  it('drop：先取并清锚点 → 视图已切换则丢弃 + notice → 才走取路径/A 层/分派', () => {
    const dropFn = dropBody.slice(dropBody.indexOf('const onDrop'))
    // 顺序（§4.3 表）：复位锚点 → 丢弃判定 → readDroppedItems（判定在取路径之前，越早越省）
    const idxAnchor = dropFn.indexOf('const anchor = dragViewAnchorRef.current')
    const idxDiscard = dropFn.indexOf('shouldDiscardDropForViewChange(anchor')
    const idxRead = dropFn.indexOf('readDroppedItems(')
    for (const [name, idx] of [
      ['anchor', idxAnchor],
      ['discard', idxDiscard],
      ['read', idxRead]
    ] as const) {
      expect(`${name}:${idx > 0}`).toBe(`${name}:true`)
    }
    expect(idxAnchor).toBeLessThan(idxDiscard)
    expect(idxDiscard).toBeLessThan(idxRead)
    expect(dropFn).toContain("setNotice('拖拽期间切换了标签，已取消本次放入')")
  })

  it('drop / dragleave 到 depth 0 都复位锚点与 dragActive（拖拽取消也算）', () => {
    const leaveBlock = dropBody.slice(
      dropBody.indexOf('const onLeave'),
      dropBody.indexOf('const onDrop')
    )
    expect(leaveBlock).toContain('if (depth <= 0) {')
    expect(leaveBlock).toContain('dragViewAnchorRef.current = null')
    expect(leaveBlock).toContain('dragActiveRef.current = false')
    expect(leaveBlock).toContain('setDragActive(false)')
    const dropFn = dropBody.slice(dropBody.indexOf('const onDrop'))
    expect(dropFn).toContain('dragViewAnchorRef.current = null')
    expect(dropFn).toContain('dragActiveRef.current = false')
    expect(dropFn).toContain('setDragActive(false)')
  })

  it('dragActive 是 state + ref 双份；键盘闸门读 ref 不读 state（§4.4 ⚠️ 闭包旧值）', () => {
    expect(app).toContain('const dragActiveRef = useRef(false)')
    expect(app).toContain('const [dragActive, setDragActive] = useState(false)')
    const keyIdx = app.indexOf('const onTabKey')
    // 终点取 onTabKey 自己的监听器挂载行（全局 onKey 的监听器在文件更前面，别切到它）
    const keyBody = app.slice(
      keyIdx,
      app.indexOf("window.addEventListener('keydown', onTabKey)", keyIdx)
    )
    expect(keyBody).toContain('if (dragActiveRef.current) return')
    expect(keyBody).not.toContain('if (dragActive)')
  })
})

describe('T05 · 标签栏禁落：claim 属性 + dragActive 禁用接线', () => {
  const tabs = code(TABS)
  const app = code(APP)

  it('根节点用 T01 常量声明 claim（不手写字符串），首页/浏览视图都认领', () => {
    expect(tabs).toContain(
      "import { DROP_CLAIM_ATTR, DROP_CLAIM_ID_ATTR } from '../../logic/dropRoute'"
    )
    expect(tabs).toContain("{...{ [DROP_CLAIM_ATTR]: 'tabs', [DROP_CLAIM_ID_ATTR]: 'pinned-tabs' }}")
    // 不许手写字符串属性名
    expect(tabs).not.toMatch(/data-drop-claim=/)
    // 根节点同时挂着 data-view 三元 —— claim 与视图无关（首页视图也认领）
    expect(tabs).toContain(`data-view={activeId === null ? 'home' : 'browse'}`)
  })

  it('dragActive 传入组件；三处交互（回首页/关标签/新建）disabled', () => {
    expect(tabs).toContain('dragActive: boolean')
    expect(app).toContain('dragActive={dragActive}')
    expect(tabs).toContain('disabled={dragActive}')
    expect(tabs).toMatch(/disabled=\{noTabs \|\| newTabBlocked \|\| dragActive\}/)
    expect(tabs).toContain('aria-disabled={dragActive || undefined}')
  })

  it('锚点纯函数仍导出自 pinnedTabs.ts（App 只消费不重算）', () => {
    const logic = code('src/renderer/logic/pinnedTabs.ts')
    expect(logic).toContain('export function viewAnchorOf')
    expect(logic).toContain('export function shouldDiscardDropForViewChange')
    expect(app).toContain('shouldDiscardDropForViewChange,')
    expect(app).toContain('viewAnchorOf,')
  })
})
