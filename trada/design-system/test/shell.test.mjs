import { collectCssRules, readCssBundle, splitSelectorList } from './css-test-utils.mjs'
import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import test from 'node:test'
import React, { act } from 'react'
import { JSDOM } from 'jsdom'
import { tsImport } from 'tsx/esm/api'
import ts from 'typescript'

const repoRoot = new URL('../../../', import.meta.url)
const initialDom = new JSDOM('<!doctype html>')
globalThis.window = initialDom.window
globalThis.document = initialDom.window.document
const { createRoot } = await import('react-dom/client')
const { AppShell, AppSwitchMenu, MobileAppSwitch, MobileMenuLogoutAction, SidebarFolioGroup, SidebarNavGroup, SidebarReleaseVersion, SidebarUserMenu, SidebarUserMenuAction } = await tsImport('../src/shell.tsx', import.meta.url)
const { useUnsavedChangesGuard } = await tsImport('../src/sessionGuard.ts', import.meta.url)
const h = React.createElement

async function withDom(run) {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true })
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  for (const name of ['window', 'document', 'HTMLElement', 'Element', 'Node']) globalThis[name] = name === 'window' ? dom.window : dom.window[name]
  const root = createRoot(document.getElementById('root'))
  const bounded = async (work, ms, stage) => {
    let timer
    try { return await Promise.race([work, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${stage} did not settle in ${ms}ms`)), ms) })]) }
    finally { clearTimeout(timer) }
  }
  try { await bounded(run(element => act(async () => root.render(element)), dom.window), 10000, 'test body') }
  finally { try { await bounded(act(async () => root.unmount()), 2000, 'unmount') } finally { dom.window.close() } }
}

function nodes(text, predicate) {
  const ast = ts.createSourceFile('source.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const found = []
  function visit(node) { if (predicate(node)) found.push(node); ts.forEachChild(node, visit) }
  visit(ast)
  return found
}
function rule(css, selector) {
  const found = collectCssRules(css).find(item => splitSelectorList(item.selector).includes(selector))
  assert.ok(found, `missing rule: ${selector}`)
  return Object.fromEntries(found.body.split(';').map(declaration => {
    const index = declaration.indexOf(':')
    return index < 0 ? null : [declaration.slice(0, index).trim(), declaration.slice(index + 1).trim()]
  }).filter(Boolean))
}

const shellUrl = new URL('../src/shell.tsx', import.meta.url)
const shellCss = readCssBundle(new URL('../src/styles/shell.css', import.meta.url))
const manifest = JSON.parse(await readFile(new URL('trada/foundation/shared/src/app-manifest.json', repoRoot), 'utf8'))
const apps = manifest.apps.filter(app => app.runtimeEnabled)
function jsx(text, name) { return nodes(text, n => (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) && n.tagName.getText() === name) }
function attribute(node, name) { return node.attributes.properties.find(n => ts.isJsxAttribute(n) && n.name.getText() === name)?.initializer }
function contains(node, predicate) { let found = false; function visit(n) { if (predicate(n)) found = true; ts.forEachChild(n, visit) }; if (node) visit(node); return found }
const isJsx = (n, name) => (ts.isJsxOpeningElement(n) || ts.isJsxSelfClosingElement(n)) && n.tagName.getText() === name
const appSource = app => readFile(new URL(`${app.frontend.workspace}/src/App.tsx`, repoRoot), 'utf8')
function shellProps(collapsed = false) { return { collapsed, onToggleCollapsed() {}, brand: { title: '品牌' }, nav: h('nav', null, '导航'), footer: h('span', null, '账户'), version: '1.2.3', appSwitchOptions: [], mobile: { menuOpen: false, onToggleMenu() {}, menu: null } } }

test('AppShell bounds arbitrary navigation slots separately from the fixed footer', async () => {
  await withDom(async render => {
    await render(h(AppShell, shellProps(), '内容'))
    const navigation = document.querySelector('.sidebar-navigation__viewport')
    assert.equal(navigation.querySelector('nav').textContent, '导航')
    assert.equal(navigation.contains(document.querySelector('.sidebar-footer')), false)
    assert.equal(document.querySelector('.sidebar-footer').textContent, '账户')
  })
  const nav = rule(shellCss, '.sidebar-navigation')
  assert.equal(nav.flex, '1'); assert.equal(Number(nav['min-height']), 0); assert.equal(nav.overflow, 'hidden')
  assert.equal(rule(shellCss, '.sidebar-navigation__viewport > *').flex, '0 0 auto')
  assert.equal(rule(shellCss, '.sidebar-navigation__viewport > .nav-list').flex, '0 0 auto')
  assert.equal(rule(shellCss, '.sidebar-navigation__viewport > .nav-list')['overflow-y'], 'visible')
  assert.equal(rule(shellCss, '.sidebar > :not(.sidebar-navigation)')['flex-shrink'], '0')
})

test('shared shell owns the consistent mobile logout action while apps own the logout callback', async () => {
  // Function export and props are enforced by TypeScript and app compilation.
  assert.equal(typeof MobileMenuLogoutAction, 'function')
  let calls = 0
  await withDom(async render => {
    await render(h(MobileMenuLogoutAction, { label: '退出', onLogout: () => calls++ }))
    const button = document.querySelector('button')
    assert.equal(button.type, 'button'); assert.equal(button.textContent, '退出')
    assert.equal(button.querySelector('svg').getAttribute('aria-hidden'), 'true')
    await act(async () => button.click()); assert.equal(calls, 1)
    await render(h(MobileMenuLogoutAction, { disabled: true, onLogout: () => calls++ }))
    assert.equal(document.querySelector('button').disabled, true)
    await act(async () => document.querySelector('button').click()); assert.equal(calls, 1)
  })
})

async function frontendDevPort(workspace) {
  const pkg = JSON.parse(await readFile(new URL(`${workspace}/package.json`, repoRoot), 'utf8'))
  const args = (pkg.scripts?.dev ?? '').split(' '); const i = args.indexOf('--port')
  if (i >= 0) return args[i + 1]
  const vite = await readFile(new URL(`${workspace}/vite.config.ts`, repoRoot), 'utf8')
  const properties = nodes(vite, n => ts.isPropertyAssignment(n) && n.name.getText() === 'port' && ts.isNumericLiteral(n.initializer))
  assert.equal(properties.length, 1, `${workspace} needs a development port`)
  return properties[0].initializer.text
}

test('PassAuth redirect supports manifest apps while keeping development origins explicit', async () => {
  // Type imports and aliases are enforced by TypeScript.
  const text = await readFile(new URL('../src/authScreens.tsx', import.meta.url), 'utf8')
  const calls = nodes(text, n => ts.isCallExpression(n) && ts.isPropertyAccessExpression(n.expression) && n.expression.name.text === 'includes' && ts.isArrayLiteralExpression(n.expression.expression) && n.arguments.some(arg => ts.isPropertyAccessExpression(arg) && arg.getText() === 'window.location.port'))
  assert.equal(calls.length, 1)
  const allowed = new Set(calls[0].expression.expression.elements.filter(ts.isStringLiteral).map(n => n.text))
  for (const app of apps) { const port = await frontendDevPort(app.frontend.workspace); assert.ok(allowed.has(port), `${app.key} dev port ${port} must resolve to PassAuth`) }
})

test('every runtime-enabled app consumes the shared mobile logout chrome without sharing logout policy', async () => {
  for (const app of apps) assert.ok(jsx(await appSource(app), 'MobileMenuLogoutAction').length, `${app.key} must render shared logout`)
})

test('shared mobile menu styles make disabled actions visibly non-interactive', () => {
  for (const selector of ['.mobile-menu__item:disabled', '.mobile-menu .nav-item:disabled']) {
    const style = rule(shellCss, selector); assert.equal(style.cursor, 'not-allowed')
    assert.ok(Number(style.opacity) > 0 && Number(style.opacity) < 1)
  }
})

test('shared shell owns a compact single-row bottom dock and passes app sub-version into the user menu footer', async () => {
  assert.equal(typeof SidebarReleaseVersion, 'function')
  await withDom(async render => {
    const propsWithUserMenu = (collapsed = false) => ({
      ...shellProps(collapsed),
      footer: h(SidebarUserMenu, { userIdentity: { displayName: '张俊宇', role: '系统管理员' } },
        h(SidebarUserMenuAction, { label: '退出登录', icon: null })),
    })
    await render(h(AppShell, propsWithUserMenu(false), '内容'))
    const dock = document.querySelector('.sidebar-dock')
    assert.ok(dock)
    assert.ok(dock.querySelector('.sidebar-footer'))
    assert.ok(dock.querySelector('.sidebar-app-switch'))
    assert.equal(document.querySelector('.sidebar-end .sidebar-version'), null, 'version does not occupy permanent sidebar height')
    assert.equal(document.querySelector('.sidebar-update-banner'), null, 'update banner stays absent when up to date')
    const expandedSwitch = dock.querySelector('button[aria-label="所有应用"]')
    assert.equal(expandedSwitch.title, '所有应用')
    assert.equal(expandedSwitch.querySelector('.sidebar-app-switch__label'), null)

    // Opening the user menu exposes the app sub-version in the quiet popover footer.
    await act(async () => dock.querySelector('[aria-label="用户菜单"]').click())
    const versionEl = document.querySelector('.sidebar-user-menu__version')
    assert.ok(versionEl)
    assert.equal(versionEl.getAttribute('aria-label'), '版本 v1.2.3')
    await act(async () => dock.querySelector('[aria-label="用户菜单"]').click())

    await render(h(AppShell, propsWithUserMenu(true), '内容'))
    assert.equal(document.querySelector('.sidebar-version'), null)
    const switchButton = document.querySelector('button[aria-label="所有应用"]')
    assert.equal(switchButton.title, '所有应用')
    assert.equal(switchButton.getAttribute('href'), null)
    assert.equal(switchButton.querySelector('.sidebar-app-switch__label'), null)
    await act(async () => switchButton.click())
    assert.equal(switchButton.getAttribute('aria-expanded'), 'true')
    assert.ok(document.querySelector('[role="menu"][aria-label="所有应用"]'))
    await act(async () => switchButton.click())
    assert.equal(switchButton.getAttribute('aria-expanded'), 'false')
    await act(async () => switchButton.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })))
    assert.equal(switchButton.getAttribute('aria-expanded'), 'true')
    await act(async () => document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true })))
    assert.equal(switchButton.getAttribute('aria-expanded'), 'false')
    assert.equal(document.activeElement, switchButton)
  })
  const dock = rule(shellCss, '.sidebar-dock'), versionRow = rule(shellCss, '.sidebar-version-row'), updateBanner = rule(shellCss, '.sidebar-update-banner')
  assert.equal(dock.display, 'flex'); assert.ok(dock['border-top'])
  assert.equal(versionRow.position, undefined, 'no absolute positioned version row overlapping navigation')
  assert.equal(updateBanner.position, undefined, 'update banner stays in normal flex flow')
})

test('shared shell owns the default desktop brand row, C brand bar divider, and collapsed alignment', () => {
  const top = rule(shellCss, '.sidebar-top'), collapsed = rule(shellCss, '.app-shell--sidebar-collapsed .sidebar-top')
  const brandBar = rule(shellCss, '.sidebar-top::after'), collapsedBrandBar = rule(shellCss, '.app-shell--sidebar-collapsed .sidebar-top::after')
  assert.equal(top.position, 'relative')
  assert.equal(top.display, 'grid'); assert.ok(top['grid-template-columns']); assert.equal(top['align-items'], 'center')
  assert.equal(top['padding-bottom'], '14px'); assert.ok(top['border-bottom'])
  assert.equal(brandBar.width, '28px'); assert.equal(brandBar.height, '2px'); assert.equal(brandBar.background, 'var(--color-sidebar-active-bar)')
  assert.equal(collapsed['grid-template-columns'], '1fr'); assert.equal(collapsed['justify-items'], 'center')
  assert.equal(collapsedBrandBar.width, '20px')
  for (const name of ['brand-block', 'sidebar-user-menu__identity']) assert.equal(rule(shellCss, `.app-shell--sidebar-collapsed .${name}`).display, 'none')
})

test('every runtime App explicitly supplies product actions while shared chrome stays independent', async () => {
  for (const app of apps) {
    const text = await appSource(app)
    assert.equal(jsx(text, 'FeishuSettingsProvider').length, 1, `${app.key} needs one product host`)
    assert.ok(nodes(text, n => ts.isJsxAttribute(n) && n.name.getText() === 'productActions' && contains(n.initializer, x => isJsx(x, 'FeishuSettingsSidebarAction'))).length, `${app.key} desktop action`)
    assert.ok(nodes(text, n => ts.isPropertyAssignment(n) && n.name.getText() === 'productActions' && contains(n.initializer, x => isJsx(x, 'FeishuSettingsMobileAction'))).length, `${app.key} mobile action`)
  }
  for (const url of [shellUrl, new URL('../src/userMenu.tsx', import.meta.url)]) {
    const text = await readFile(url, 'utf8')
    assert.equal(nodes(text, n => ts.isIdentifier(n) && (n.text.toLowerCase().includes('feishusettings') || n.text === 'fetch')).length, 0)
    assert.equal(nodes(text, n => ts.isStringLiteral(n) && (n.text.includes('feishu-identities') || n.text.includes('identity-connections'))).length, 0)
  }
})

test('mobile header exposes an independent app switcher with explicit navigation and pending state', async () => {
  await withDom(async (render, win) => {
    const navigated = []
    let menuOpen = false
    const options = [
      { key: 'folio', href: '/trada/folio/', label: 'Folio', description: '资料', current: true },
      { key: 'formdesk', href: '/trada/formdesk/', label: 'FormDesk', description: '制单', current: false },
    ]
    const renderShell = () => render(h(AppShell, {
      ...shellProps(),
      appSwitchOptions: options,
      mobile: {
        menuOpen,
        onToggleMenu() {
          menuOpen = !menuOpen
          void renderShell()
        },
        menu: h('button', { type: 'button', className: 'mobile-menu__item' }, '应用内菜单'),
      },
    }, '内容'))

    const originalWindow = globalThis.window
    globalThis.window = new Proxy(win, {
      get(target, prop) {
        if (prop === 'location') return { assign: href => navigated.push(href) }
        const value = Reflect.get(target, prop, target)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })

    try {
      await renderShell()
      const switchToggle = document.querySelector('.mobile-app-switch-toggle')
      const menuToggle = document.querySelector('.mobile-menu-toggle')
      assert.ok(switchToggle, 'dedicated mobile app switch toggle must render')
      assert.equal(switchToggle.getAttribute('aria-expanded'), 'false')

      await act(async () => switchToggle.click())
      assert.equal(switchToggle.getAttribute('aria-expanded'), 'true')
      const panel = document.querySelector('.mobile-app-switch-panel')
      assert.ok(panel, 'app switch panel must open independently')
      assert.equal(panel.classList.contains('trada-scroll-area'), true, 'app switch panel must use shared ScrollArea')
      assert.ok(panel.querySelector('.mobile-app-switch-panel__viewport'), 'app switch panel must expose its ScrollArea viewport')
      const overviewLink = panel.querySelector('a[href="/trada/"]')
      assert.ok(overviewLink, 'mobile app switch must provide overview entry as the first link')
      assert.equal(panel.querySelector('a'), overviewLink)

      // Opening app nav menu closes the app switcher.
      await act(async () => menuToggle.click())
      assert.equal(document.querySelector('.mobile-app-switch-panel'), null)
      assert.ok(document.querySelector('.mobile-menu__viewport'))

      // Re-open app switcher (closes nav menu) and tap current app -> closes without navigating.
      await act(async () => switchToggle.click())
      assert.equal(menuOpen, false)
      const currentLink = document.querySelector('.mobile-app-switch-panel a[aria-current="page"]')
      await act(async () => currentLink.click())
      assert.deepEqual(navigated, [])
      assert.equal(document.querySelector('.mobile-app-switch-panel'), null)

      // Re-open and tap another app -> shows pending state and calls location.assign.
      await act(async () => switchToggle.click())
      const targetLink = document.querySelector('.mobile-app-switch-panel a[href="/trada/formdesk/"]')
      await act(async () => targetLink.click())
      assert.deepEqual(navigated, ['/trada/formdesk/'])
      assert.equal(targetLink.getAttribute('data-navigating'), 'true')
      assert.match(targetLink.textContent, /正在打开/)
    } finally {
      globalThis.window = originalWindow
    }
  })
})

test('mobile header uses an opaque surface with a fixed safe-area backdrop to prevent iOS PWA top blur', async () => {
  await withDom(async render => {
    await render(h(AppShell, shellProps(), '内容'))
    const backdrop = document.querySelector('.mobile-status-bar-backdrop')
    assert.ok(backdrop, 'AppShell must render a real DOM status-bar backdrop for iOS PWA top sampling')
    assert.equal(backdrop.getAttribute('aria-hidden'), 'true')
  })

  const mobileRules = collectCssRules(shellCss)
  const mobileHeader = mobileRules.find(item =>
    splitSelectorList(item.selector).includes('.mobile-header') && item.body.includes('position: sticky'),
  )
  assert.ok(mobileHeader, 'missing mobile @media .mobile-header rule')
  assert.match(mobileHeader.body, /background:\s*var\(--color-surface\)\s*;/)
  assert.doesNotMatch(mobileHeader.body, /backdrop-filter\s*:/)
  assert.match(mobileHeader.body, /padding:\s*calc\(14px \+ env\(safe-area-inset-top,\s*0px\)\)/)

  const backdropRule = mobileRules.find(item =>
    splitSelectorList(item.selector).includes('.mobile-status-bar-backdrop') && item.body.includes('position: fixed'),
  )
  assert.ok(backdropRule, 'missing mobile @media .mobile-status-bar-backdrop rule')
  assert.match(backdropRule.body, /inset:\s*0 0 auto\s*;/)
  assert.match(backdropRule.body, /height:\s*env\(safe-area-inset-top,\s*0px\)\s*;/)
  assert.match(backdropRule.body, /background:\s*var\(--color-surface\)\s*;/)
  assert.match(backdropRule.body, /pointer-events:\s*none\s*;/)
})

test('SidebarNavGroup renders B tray card groups, SidebarFolioGroup frames Folio links, and both hide labels when collapsed', async () => {
  await withDom(async render => {
    await render(h(React.Fragment, null,
      h(SidebarNavGroup, { label: '工作台' }, h('button', { type: 'button', className: 'nav-item' }, '全盘透视')),
      h(SidebarFolioGroup, { label: 'Folio' }, h('button', { type: 'button', className: 'nav-item' }, '产品')),
    ))
    const section = document.querySelector('section.sidebar-nav-group')
    assert.ok(section, 'SidebarNavGroup must render a section landmark')
    assert.equal(section.getAttribute('aria-label'), '工作台')
    assert.equal(section.querySelector('.sidebar-nav-group__label')?.textContent, '工作台')
    assert.equal(section.querySelector('.sidebar-nav-group__items button')?.textContent, '全盘透视')

    const fieldset = document.querySelector('fieldset.sidebar-folio-group')
    assert.ok(fieldset, 'SidebarFolioGroup must render a fieldset for a clean legend border break')
    assert.equal(fieldset.getAttribute('aria-label'), 'Folio')
    const legend = fieldset.querySelector('legend.sidebar-folio-group__legend')
    assert.equal(legend?.textContent, 'Folio')
    assert.equal(fieldset.querySelector('.sidebar-folio-group__items button')?.textContent, '产品')
  })

  const navGroupRule = rule(shellCss, '.sidebar-nav-group')
  assert.equal(navGroupRule['border-radius'], 'var(--radius)')
  assert.ok(navGroupRule.background?.includes('color-mix'))
  const navGroupLabelRule = rule(shellCss, '.sidebar-nav-group__label')
  assert.equal(navGroupLabelRule.color, 'var(--color-sidebar-accent)')

  const groupRule = rule(shellCss, '.sidebar-folio-group')
  assert.equal(groupRule['border-radius'], 'var(--radius)')
  assert.equal(groupRule.background, 'transparent')
  const legendRule = rule(shellCss, '.sidebar-folio-group__legend')
  assert.equal(legendRule.padding, '0 8px')
  assert.equal(legendRule.color, 'var(--color-sidebar-accent)')
  for (const selector of [
    '.app-shell--sidebar-collapsed .sidebar-folio-group__legend',
    '.app-shell--sidebar-collapsed .sidebar-nav-group__label',
  ]) {
    assert.equal(rule(shellCss, selector).display, 'none')
  }
})

test('every runtime-enabled app wires ContentRefreshTransition for unified smooth page transitions', async () => {
  for (const app of apps) {
    assert.ok(jsx(await appSource(app), 'ContentRefreshTransition').length, `${app.key} must wire ContentRefreshTransition`)
  }
})

test('cross-app fallback fade activates when ::view-transition-new(root) is supported without cross-document transitions, and recovers if beforeunload cancels leaving', async () => {
  await withDom(async (render, domWindow) => {
    const originalWindow = globalThis.window
    const originalCSS = globalThis.CSS
    const navigated = []
    let cancelLeave = true
    const onBeforeUnload = event => { if (cancelLeave) event.preventDefault() }
    domWindow.addEventListener('beforeunload', onBeforeUnload)
    const mockWindow = new Proxy(domWindow, {
      get(target, prop) {
        if (prop === 'location') {
          return {
            assign(href) {
              navigated.push(href)
              const event = new domWindow.Event('beforeunload', { cancelable: true })
              domWindow.dispatchEvent(event)
            },
          }
        }
        const value = target[prop]
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    globalThis.window = mockWindow
    globalThis.CSS = { supports: () => true }

    try {
      const options = [
        { key: 'formdesk', label: 'FormDesk', description: '制单', href: '/trada/formdesk/', category: 'tools', current: true },
        { key: 'richer', label: 'Richer', description: '管理会计', href: '/trada/richer/', category: 'management', current: false },
      ]
      await render(h(AppShell, { ...shellProps(), appSwitchOptions: options }, '内容'))

      // Open mobile app switcher and click Richer: navigates immediately without artificial delay,
      // and recovers cleanly if beforeunload cancels leaving.
      await act(async () => document.querySelector('.mobile-app-switch-toggle').click())
      const targetLink = document.querySelector('.mobile-app-switch-panel a[href="/trada/richer/"]')
      await act(async () => targetLink.click())
      assert.deepEqual(navigated, ['/trada/richer/'])

      // Wait a tick for cancelled beforeunload recovery.
      await act(async () => new Promise(resolve => setTimeout(resolve, 20)))
      assert.equal(document.documentElement.classList.contains('trada-app-navigating-out'), false)
      assert.equal(targetLink.getAttribute('data-navigating'), null)

      // Allow leaving and click again -> must be able to navigate a second time immediately.
      cancelLeave = false
      await act(async () => targetLink.click())
      assert.deepEqual(navigated, ['/trada/richer/', '/trada/richer/'])
      // Simulate pagehide on successful leave.
      await act(async () => domWindow.dispatchEvent(new domWindow.Event('pagehide')))
    } finally {
      domWindow.removeEventListener('beforeunload', onBeforeUnload)
      globalThis.window = originalWindow
      globalThis.CSS = originalCSS
    }
  })
})

test('cross-app switch skips fallback fade when cross-document View Transitions are supported', async () => {
  await withDom(async (render, domWindow) => {
    const originalWindow = globalThis.window
    const originalCSS = globalThis.CSS
    const navigated = []
    Object.defineProperty(domWindow, 'onpagereveal', { value: null, configurable: true })
    const mockWindow = new Proxy(domWindow, {
      get(target, prop) {
        if (prop === 'location') return { assign: href => navigated.push(href) }
        const value = target[prop]
        return typeof value === 'function' ? value.bind(target) : value
      },
      has(target, prop) {
        if (prop === 'onpagereveal') return true
        return prop in target
      },
    })
    globalThis.window = mockWindow
    globalThis.CSS = { supports: () => true }

    try {
      const options = [
        { key: 'formdesk', label: 'FormDesk', description: '制单', href: '/trada/formdesk/', category: 'tools', current: true },
        { key: 'richer', label: 'Richer', description: '管理会计', href: '/trada/richer/', category: 'management', current: false },
      ]
      await render(h(AppShell, { ...shellProps(), appSwitchOptions: options }, '内容'))
      await act(async () => document.querySelector('.mobile-app-switch-toggle').click())
      const targetLink = document.querySelector('.mobile-app-switch-panel a[href="/trada/richer/"]')
      await act(async () => targetLink.click())
      assert.equal(document.documentElement.classList.contains('trada-app-navigating-out'), false)
      assert.deepEqual(navigated, ['/trada/richer/'])
    } finally {
      globalThis.window = originalWindow
      globalThis.CSS = originalCSS
    }
  })
})

test('shared motion styles deliver 180ms top-to-bottom staggered cascade and cross-app transitions without persistent fixed containing blocks', async () => {
  const motionCss = await readFile(new URL('../src/motion.css', import.meta.url), 'utf8')
  const launcherCss = await readFile(new URL('frontend/apps/platform/static/styles.css', repoRoot), 'utf8')
  const dialogsCss = await readFile(new URL('../src/styles/components/dialogs.css', import.meta.url), 'utf8')

  // Fast top-to-bottom staggered cascade (180ms page / 160ms tab) with smooth zero-overshoot ease-out curve and locked desktop sidebar on cross-app view transitions.
  assert.match(motionCss, /--trada-motion-duration-page:\s*180ms/)
  assert.match(motionCss, /--trada-motion-duration-tab:\s*160ms/)
  assert.match(motionCss, /--trada-motion-duration-stage:\s*180ms/)
  assert.match(motionCss, /--trada-motion-ease-page:\s*cubic-bezier\(0\.25,\s*1,\s*0\.5,\s*1\)/)
  assert.match(motionCss, /\.app-shell > \.sidebar\s*\{\s*view-transition-name:\s*trada-sidebar;/s)
  assert.match(motionCss, /::view-transition-group\(trada-sidebar\)\s*\{\s*animation-duration:\s*0ms;/s)
  assert.match(motionCss, /::view-transition-group\(root\)/)
  const keyframeBlock = (css, name) => {
    const match = css.match(new RegExp(`@keyframes ${name} \\{[\\s\\S]*?\\n\\}`))
    assert.ok(match, `missing @keyframes ${name}`)
    return match[0]
  }
  assert.match(keyframeBlock(motionCss, 'trada-motion-app-exit'), /opacity:\s*0;/)
  assert.doesNotMatch(keyframeBlock(motionCss, 'trada-motion-app-exit'), /translateX/)
  assert.match(keyframeBlock(motionCss, 'trada-motion-app-enter'), /opacity:\s*0;/)
  assert.doesNotMatch(keyframeBlock(motionCss, 'trada-motion-app-enter'), /translateX/)
  assert.doesNotMatch(keyframeBlock(motionCss, 'trada-motion-stage-enter'), /translateX/)
  assert.match(keyframeBlock(motionCss, 'trada-motion-view-content-enter'), /opacity:\s*0;[\s\S]*?translateY\(-4px\)/)
  assert.match(keyframeBlock(motionCss, 'trada-motion-cascade-enter-a'), /opacity:\s*0;[\s\S]*?translateY\(-4px\)/)
  assert.match(keyframeBlock(motionCss, 'trada-motion-cascade-settle-a'), /opacity:\s*0;/)
  assert.doesNotMatch(keyframeBlock(motionCss, 'trada-motion-cascade-settle-a'), /translateY/)
  assert.match(motionCss, /@keyframes trada-motion-nav-indicator-enter[\s\S]*?scaleY\(0\.35\)/)
  assert.match(motionCss, /@keyframes trada-motion-drawer-enter[\s\S]*?translateX\(24px\)/)
  assert.match(dialogsCss, /@keyframes trada-drawer-enter-right[\s\S]*?translateX\(24px\)/)

  // Launcher cross-document view transitions stay aligned with shared motion.
  assert.match(launcherCss, /::view-transition-group\(root\)/)
  assert.match(keyframeBlock(launcherCss, 'trada-launcher-exit'), /opacity:\s*0;/)
  assert.doesNotMatch(keyframeBlock(launcherCss, 'trada-launcher-exit'), /translateX/)
  assert.match(keyframeBlock(launcherCss, 'trada-launcher-enter'), /opacity:\s*0;/)
  assert.doesNotMatch(keyframeBlock(launcherCss, 'trada-launcher-enter'), /translateX/)

  // Prevent horizontal scrollbar flicker without creating an intermediate scroll container (preserves sticky tabs).
  const baseTransitionRule = rule(motionCss, '.trada-content-transition')
  assert.equal(baseTransitionRule['overflow-x'], 'clip')
  assert.notEqual(baseTransitionRule['overflow-x'], 'hidden')

  // Never leave persistent transform, filter, or will-change: transform on modal-wrapping containers (#208).
  assert.equal(baseTransitionRule.transform, undefined)
  assert.equal(baseTransitionRule.filter, undefined)
  assert.equal(baseTransitionRule['will-change'], undefined)
  assert.doesNotMatch(motionCss, /will-change:\s*[^;]*transform/)

  // DOM transform animations must use backwards fill-mode (never forwards/both) so transform returns to none on finish.
  assert.match(motionCss, /\.trada-content-transition--animating > \*,\s*\n\s*\.trada-route-loading\s*\{[^}]*backwards;/s)
  assert.match(motionCss, /\.trada-content-transition--animating \[data-trada-cascade='a'\]\s*\{[^}]*backwards;/s)
  assert.match(motionCss, /\.app-shell:not\(\.trada-boot-shell\) > :is\(\.main-area,\s*\.main-content\) > \.app-shell__main-viewport\s*\{[^}]*backwards;/s)
})

test('AppShell shows bottom-right release update card, snoozes to expanded/collapsed sidebar and mobile markers, and distinguishes feature vs patch copy', async () => {
  await withDom(async (render) => {
    let reloads = 0
    let currentUpdate = {
      appKey: 'folio',
      currentVersion: '1.2.3',
      nextVersion: '1.3.0',
      updateKind: 'feature',
      nextCommit: 'b'.repeat(40),
      sourceCommit: 'b'.repeat(40),
    }
    const options = [
      { key: 'folio', href: '/trada/folio/', label: 'Folio', description: '资料', current: true },
    ]
    const makeProps = (collapsed = false) => ({
      ...shellProps(collapsed),
      appSwitchOptions: options,
      releaseUpdateCheck: {
        enabled: true,
        initialDelayMs: 0,
        cooldownMs: 0,
        probe: async () => currentUpdate,
        reload: () => { reloads += 1 },
      },
    })

    await render(h(AppShell, makeProps(false), '内容'))
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)))

    const card = document.querySelector('.trada-release-update')
    assert.ok(card, 'floating update card should render in bottom-right')
    assert.match(card.textContent, /发现新版本 · 新功能已发布/)
    assert.match(card.textContent, /v1\.3\.0/)

    // Clicking "稍后" hides the floating card and surfaces compact sidebar update banner + mobile marker.
    const snoozeButton = [...card.querySelectorAll('button')].find((button) => button.textContent === '稍后')
    await act(async () => snoozeButton.click())
    assert.equal(document.querySelector('.trada-release-update'), null)
    const expandedBanner = document.querySelector('.sidebar-update-banner')
    assert.ok(expandedBanner, 'expanded sidebar must show compact update banner above dock divider')
    assert.match(expandedBanner.textContent, /新版本就绪/)
    assert.ok(document.querySelector('.mobile-update-toggle'), 'mobile header must keep update trigger')

    // Collapsing sidebar to 72px replaces expanded banner with compact update badge.
    await render(h(AppShell, makeProps(true), '内容'))
    assert.equal(document.querySelector('.sidebar-update-banner'), null)
    const collapsedBadge = document.querySelector('.sidebar-version-update-badge')
    assert.ok(collapsedBadge, 'collapsed sidebar must show update badge above dock divider')

    // Clicking collapsed update badge re-opens the floating card.
    await act(async () => collapsedBadge.click())
    assert.ok(document.querySelector('.trada-release-update'))
    assert.equal(document.querySelector('.sidebar-version-update-badge'), null)

    // Clean page refresh proceeds immediately without confirmation.
    const refreshButton = [...document.querySelectorAll('.trada-release-update button')].find((button) => button.textContent === '立即刷新')
    await act(async () => refreshButton.click())
    assert.equal(reloads, 1)

    // Patch release update uses patch/fix copy when triggered via vite:preloadError.
    currentUpdate = {
      appKey: 'folio',
      currentVersion: '1.2.3',
      nextVersion: '1.2.4',
      updateKind: 'patch',
      nextCommit: 'c'.repeat(40),
      sourceCommit: 'c'.repeat(40),
    }
    const preloadError = new window.Event('vite:preloadError', { cancelable: true })
    await act(async () => {
      window.dispatchEvent(preloadError)
      await new Promise((resolve) => setTimeout(resolve, 20))
    })
    assert.equal(preloadError.defaultPrevented, true)
    assert.match(document.querySelector('.trada-release-update')?.textContent ?? '', /问题修复与优化/)
    assert.match(document.querySelector('.trada-release-update')?.textContent ?? '', /v1\.2\.4/)
  })
})

test('AppShell defers update popup while editing unsaved content and confirms in Chinese before bypassing beforeunload once', async () => {
  await withDom(async (render, domWindow) => {
    const reloads = []
    const options = [
      { key: 'stoka', href: '/trada/stoka/', label: 'Stoka', description: '计划', current: true },
    ]
    const nextUpdate = {
      appKey: 'stoka',
      currentVersion: '1.2.3',
      nextVersion: '1.3.0',
      updateKind: 'feature',
      nextCommit: 'd'.repeat(40),
      sourceCommit: 'd'.repeat(40),
    }

    function Harness({ dirty }) {
      useUnsavedChangesGuard(dirty)
      return h(AppShell, {
        ...shellProps(false),
        appSwitchOptions: options,
        releaseUpdateCheck: {
          enabled: true,
          initialDelayMs: 0,
          cooldownMs: 0,
          probe: async () => nextUpdate,
          reload: () => {
            const unload = new domWindow.Event('beforeunload', { cancelable: true })
            domWindow.dispatchEvent(unload)
            reloads.push(unload.defaultPrevented)
          },
        },
      }, '编辑内容')
    }

    // While dirty, the floating card stays silently deferred until edits are saved/cancelled.
    await render(h(Harness, { dirty: true }))
    await act(async () => new Promise((resolve) => setTimeout(resolve, 20)))
    assert.equal(document.querySelector('.trada-release-update'), null)
    const sidebarUpdateMarker = document.querySelector('.sidebar-update-banner')
    assert.ok(sidebarUpdateMarker, 'sidebar retains compact update banner while deferred')

    // User can still open it manually from the sidebar marker -> clicking refresh confirms in-place in Chinese.
    await act(async () => sidebarUpdateMarker.click())
    const card = document.querySelector('.trada-release-update')
    assert.ok(card)
    const refreshButton = [...card.querySelectorAll('button')].find((button) => button.textContent === '立即刷新')
    await act(async () => refreshButton.click())
    assert.match(card.textContent, /当前有未保存的修改/)
    const goSaveButton = [...card.querySelectorAll('button')].find((button) => button.textContent === '先去保存')
    const discardButton = [...card.querySelectorAll('button')].find((button) => button.textContent === '放弃修改并刷新')
    assert.ok(goSaveButton)
    assert.ok(discardButton)
    assert.equal(discardButton.classList.contains('danger-button'), true)

    // Clicking "先去保存" closes the popup while dirty; saving/clearing dirty then automatically surfaces the update popup.
    await act(async () => goSaveButton.click())
    assert.equal(document.querySelector('.trada-release-update'), null)
    await render(h(Harness, { dirty: false }))
    assert.ok(document.querySelector('.trada-release-update'), 'update popup surfaces once unsaved edits are cleared')

    // Re-dirty and click "放弃修改并刷新": must bypass beforeunload once so browser does not show a second native prompt.
    await render(h(Harness, { dirty: true }))
    await act(async () => document.querySelector('.sidebar-update-banner').click())
    await act(async () => [...document.querySelectorAll('.trada-release-update button')].find((button) => button.textContent === '立即刷新').click())
    await act(async () => [...document.querySelectorAll('.trada-release-update button')].find((button) => button.textContent === '放弃修改并刷新').click())
    assert.deepEqual(reloads, [false])
  })
})

test('AppSwitchMenu and MobileAppSwitch preheat target app entry documents on hover/focus/pointerdown with deduplication', async () => {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'https://trada.example/trada/folio/', pretendToBeVisual: true })
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  for (const name of ['window', 'document', 'HTMLElement', 'Element', 'Node']) globalThis[name] = name === 'window' ? dom.window : dom.window[name]
  const root = createRoot(document.getElementById('root'))
  try {
    const options = [
      { key: 'folio', href: '/trada/folio/', label: 'Folio', description: '资料', current: true },
      { key: 'formdesk', href: '/trada/formdesk/', label: 'FormDesk', description: '制单', current: false },
      { key: 'richer', href: '/trada/richer/', label: 'Richer', description: '管理会计', current: false },
    ]
    await act(async () => root.render(h(React.Fragment, null,
      h(AppSwitchMenu, { options }),
      h(MobileAppSwitch, { options, standalone: true }),
    )))

    const prefetchLinks = () => [...document.head.querySelectorAll('link[rel="prefetch"]')].map((link) => ({
      href: link.getAttribute('href'),
      as: link.getAttribute('as'),
    }))

    // Open desktop menu and verify current app does not prefetch.
    const trigger = document.querySelector('.sidebar-app-switch__summary')
    await act(async () => trigger.click())
    const desktopFormdesk = document.querySelector('.sidebar-app-switch__menu a[href="/trada/formdesk/"]')
    const desktopFolio = document.querySelector('.sidebar-app-switch__menu a[href="/trada/folio/"]')
    assert.ok(desktopFormdesk)
    assert.ok(desktopFolio)

    await act(async () => { desktopFolio.focus() })
    assert.deepEqual(prefetchLinks(), [])

    // Focusing target app injects a single document prefetch hint.
    await act(async () => { desktopFormdesk.focus() })
    assert.deepEqual(prefetchLinks(), [
      { href: 'https://trada.example/trada/formdesk/', as: 'document' },
    ])

    // Repeated focus / mobile pointerdown on the same app is deduplicated.
    const mobileFormdesk = document.querySelector('.mobile-app-switch a[href="/trada/formdesk/"]')
    await act(async () => {
      mobileFormdesk.dispatchEvent(new dom.window.Event('pointerdown', { bubbles: true }))
    })
    assert.deepEqual(prefetchLinks(), [
      { href: 'https://trada.example/trada/formdesk/', as: 'document' },
    ])

    // Mobile pointerdown on another app injects its document prefetch hint.
    const mobileRicher = document.querySelector('.mobile-app-switch a[href="/trada/richer/"]')
    await act(async () => {
      mobileRicher.dispatchEvent(new dom.window.Event('pointerdown', { bubbles: true }))
    })
    assert.deepEqual(prefetchLinks(), [
      { href: 'https://trada.example/trada/formdesk/', as: 'document' },
      { href: 'https://trada.example/trada/richer/', as: 'document' },
    ])
  } finally {
    await act(async () => root.unmount())
    dom.window.close()
  }
})

test('AppSwitchMenu notifies onPrefetchApp and dispatches trada:prefetch-app-entry once per target, and skips on saveData/2g', async () => {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'https://trada.example/trada/folio/', pretendToBeVisual: true })
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const originalNavigator = globalThis.navigator
  for (const name of ['window', 'document', 'HTMLElement', 'Element', 'Node']) globalThis[name] = name === 'window' ? dom.window : dom.window[name]
  const root = createRoot(document.getElementById('root'))
  try {
    const callbacks = []
    const events = []
    dom.window.addEventListener('trada:prefetch-app-entry', (event) => {
      events.push(event.detail)
    })
    const options = [
      { key: 'folio', href: '/trada/folio/', label: 'Folio', description: '资料', current: true },
      { key: 'pacta', href: '/trada/pacta/', label: 'Pacta', description: '合同', current: false },
      { key: 'seal', href: '/trada/seal/', label: 'Seal', description: '用印', current: false },
    ]
    await act(async () => root.render(h(AppSwitchMenu, {
      options,
      onPrefetchApp: (href) => callbacks.push(href),
    })))
    await act(async () => document.querySelector('.sidebar-app-switch__summary').click())
    const pactaLink = document.querySelector('.sidebar-app-switch__menu a[href="/trada/pacta/"]')
    await act(async () => { pactaLink.focus() })
    await act(async () => { pactaLink.focus() })
    assert.deepEqual(callbacks, ['https://trada.example/trada/pacta/'])
    assert.deepEqual(events, [{ href: 'https://trada.example/trada/pacta/', pathname: '/trada/pacta/' }])

    Object.defineProperty(globalThis, 'navigator', {
      value: { onLine: true, connection: { saveData: true, effectiveType: '4g' } },
      configurable: true,
    })
    const sealLink = document.querySelector('.sidebar-app-switch__menu a[href="/trada/seal/"]')
    await act(async () => { sealLink.focus() })
    assert.deepEqual(callbacks, ['https://trada.example/trada/pacta/'])
  } finally {
    Object.defineProperty(globalThis, 'navigator', { value: originalNavigator, configurable: true })
    await act(async () => root.unmount())
    dom.window.close()
  }
})

test('AppSwitchMenu and MobileAppSwitch preheat target app on hover with deduplication on hover-capable devices', async () => {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'https://trada.example/trada/folio/', pretendToBeVisual: true })
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const originalFetch = globalThis.fetch
  globalThis.fetch = async () => new Response('', { status: 404 })
  for (const name of ['window', 'document', 'HTMLElement', 'Element', 'Node', 'MouseEvent', 'Event']) globalThis[name] = name === 'window' ? dom.window : dom.window[name]
  const { MobileAppSwitch: IsolatedMobileAppSwitch } = await tsImport('../src/shell.tsx', import.meta.url)
  const root = createRoot(document.getElementById('root'))
  try {
    const options = [
      { key: 'folio', href: '/trada/folio/', label: 'Folio', description: '资料', current: true },
      { key: 'stoka', href: '/trada/stoka/', label: 'Stoka', description: '库存', current: false },
    ]
    await act(async () => root.render(h(IsolatedMobileAppSwitch, { options, standalone: true })))
    const stokaLink = document.querySelector('.mobile-app-switch a[href="/trada/stoka/"]')
    assert.ok(stokaLink)
    await act(async () => {
      stokaLink.dispatchEvent(new dom.window.MouseEvent('pointerover', { bubbles: true }))
      stokaLink.dispatchEvent(new dom.window.MouseEvent('mouseover', { bubbles: true }))
    })
    await act(async () => {
      stokaLink.dispatchEvent(new dom.window.MouseEvent('pointerover', { bubbles: true }))
      stokaLink.dispatchEvent(new dom.window.MouseEvent('mouseover', { bubbles: true }))
    })
    const links = [...document.head.querySelectorAll('link[rel="prefetch"][as="document"]')]
      .map((link) => link.getAttribute('href'))
    assert.deepEqual(links, ['https://trada.example/trada/stoka/'])
  } finally {
    globalThis.fetch = originalFetch
    await act(async () => root.unmount())
    dom.window.close()
  }
})

test('AppSwitchMenu keeps single-row overview header and places Flow inside 基础服务 with accurate active state', async () => {
  const overviewGroupRule = rule(shellCss, '.sidebar-app-switch__overview-group')
  assert.equal(overviewGroupRule['grid-template-columns'], undefined)

  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'https://trada.example/trada/?view=workflow', pretendToBeVisual: true })
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  for (const name of ['window', 'document', 'HTMLElement', 'Element', 'Node']) globalThis[name] = name === 'window' ? dom.window : dom.window[name]
  const root = createRoot(document.getElementById('root'))
  try {
    const options = [
      { key: 'folio', href: '/trada/folio/', label: 'Folio', description: '资料', current: false },
      { key: 'passauth', href: '/trada/passauth/', label: 'PassAuth', description: '账号', current: false },
    ]
    await act(async () => root.render(h(AppSwitchMenu, { options })))
    await act(async () => document.querySelector('.sidebar-app-switch__summary').click())

    const overviewLinks = [...document.querySelectorAll('.sidebar-app-switch__overview-group a')]
    assert.equal(overviewLinks.length, 1)
    assert.equal(overviewLinks[0].textContent.trim(), '应用选择')
    assert.equal(overviewLinks[0].getAttribute('aria-current'), null)

    const foundationGroup = document.querySelector('.sidebar-app-switch__group[aria-label="基础服务"]')
    assert.ok(foundationGroup)
    const flowLink = foundationGroup.querySelector('a[href="/trada/?view=workflow"]')
    assert.ok(flowLink)
    assert.equal(flowLink.getAttribute('aria-label'), 'Flow 工作流')
    assert.equal(flowLink.getAttribute('aria-current'), 'page')
    assert.equal(flowLink.querySelector('.sidebar-app-switch__option-name')?.textContent, '工作流')
    assert.equal(flowLink.querySelector('.sidebar-app-switch__action')?.textContent, 'Flow')
  } finally {
    await act(async () => root.unmount())
    dom.window.close()
  }
})
