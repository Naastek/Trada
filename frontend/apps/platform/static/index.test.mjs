import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { setImmediate } from 'node:timers'
import vm from 'node:vm'
import { URL } from 'node:url'
import { tsImport } from 'tsx/esm/api'
import { readCssSource } from '../tests/fixtures/readCssSource.mjs'

import {
  collectCssRules,
  readCssBundle,
  selectorTargetsClass,
  splitSelectorList,
} from '../../../../trada/design-system/test/css-test-utils.mjs'

const html = await readFile(new URL('./index.html', import.meta.url), 'utf8')
const installScript = await readFile(new URL('./install.js', import.meta.url), 'utf8')
const favicon = await readFile(new URL('../public/assets/trada-favicon.svg', import.meta.url), 'utf8')
const formDeskApp = await readFile(new URL('../../formdesk/src/App.tsx', import.meta.url), 'utf8')
const formDeskStyles = await readCssSource(new URL('../../formdesk/src/App.styles.css', import.meta.url))
const sealApp = await readFile(new URL('../../seal/src/App.tsx', import.meta.url), 'utf8')
const sealStyles = await readCssSource(new URL('../../seal/src/App.styles.css', import.meta.url))
const expensesApp = await readFile(new URL('../../expenses/src/App.tsx', import.meta.url), 'utf8')
const expensesStyles = await readFile(new URL('../../expenses/src/App.css', import.meta.url), 'utf8')
const stokaApp = await readFile(new URL('../../stoka/src/App.tsx', import.meta.url), 'utf8')
const stokaStyles = await readCssSource(
  new URL('../../stoka/src/App.css', import.meta.url),
  (url) => /\/stoka\/src\/styles\/trada-redesign(?:-[^/]+)?\.css$/.test(url.pathname),
)
const stokaAuthPages = await readFile(new URL('../../stoka/src/pages/auth/AuthPages.tsx', import.meta.url), 'utf8')
const stokaNavigation = await readFile(new URL('../../stoka/src/navigation.ts', import.meta.url), 'utf8')
const platformApp = await readFile(new URL('../src/App.tsx', import.meta.url), 'utf8')
const platformStyles = await readCssSource(new URL('../src/styles.entry.css', import.meta.url))
const uiAppSwitch = await readFile(new URL('../../../../trada/design-system/src/appSwitch.ts', import.meta.url), 'utf8')
const uiPackage = await readFile(new URL('../../../../trada/design-system/package.json', import.meta.url), 'utf8')
const uiAuthScreens = await readFile(new URL('../../../../trada/design-system/src/authScreens.tsx', import.meta.url), 'utf8')
const uiShell = await readFile(new URL('../../../../trada/design-system/src/shell.tsx', import.meta.url), 'utf8')
const uiFoundationStyles = await readCssBundle(new URL('../../../../trada/design-system/src/styles/foundation.css', import.meta.url))
const uiShellStyles = await readFile(new URL('../../../../trada/design-system/src/styles/shell.css', import.meta.url), 'utf8')
const {
  TRADA_APP_CATEGORIES,
  TRADA_APP_SWITCH_OPTIONS,
  appSwitchOptionsFor,
  buildTradaAppSwitchOptions,
  groupAppSwitchOptions,
} = await tsImport('../../../../trada/design-system/src/appSwitch.ts', import.meta.url)
const appManifest = JSON.parse(await readFile(
  new URL('../../../../trada/foundation/shared/src/app-manifest.json', import.meta.url),
  'utf8',
))
const runtimeEnabledManifestApps = appManifest.apps.filter((app) => app.runtimeEnabled)

test('offline launch handles only entry navigations and preserves online responses', async () => {
  const worker = await readFile(new URL('./service-worker.js', import.meta.url), 'utf8')
  const listeners = new Map()
  const origin = 'https://trada.example'
  const maintenance = new globalThis.Response('maintenance', { status: 503 })
  let online = true
  vm.runInNewContext(worker, {
    self: { location: { origin }, addEventListener: (name, listener) => listeners.set(name, listener) },
    Response: globalThis.Response,
    URL,
    fetch: async () => {
      if (!online) throw new TypeError('Network request failed')
      return maintenance
    },
  })

  function navigate(path, overrides = {}) {
    let response
    listeners.get('fetch')({
      request: { url: new URL(path, origin).href, method: 'GET', mode: 'navigate', ...overrides },
      respondWith: value => { response = value },
    })
    return response
  }

  assert.equal(await navigate('/trada/'), maintenance)
  online = false
  for (const path of ['/trada/', '/trada/login?next=/trada/', ...runtimeEnabledManifestApps.map(app => app.publicBasePath), '/trada/folio/records?view=groups']) {
    const response = await navigate(path)
    assert.equal(response.headers.get('cache-control'), 'no-store')
    const page = await response.text()
    assert.match(page, /请重新联网/)
    assert.match(page, /href="\/trada\/">重新连接/)
  }
  assert.equal(navigate('/trada/passauth/api/auth/me'), undefined)
  assert.equal(navigate('/trada/formdesk/assets/chunk.js'), undefined)
  assert.equal(navigate('/trada/folio/internal/consumers/locations'), undefined)
  assert.equal(navigate('/trada/login', { method: 'POST' }), undefined)
  assert.equal(navigate('/trada/', { mode: 'cors' }), undefined)
  assert.equal(navigate('https://other.example/trada/'), undefined)
})

function runLauncher(fetch) {
  const navigations = []
  const elements = new Map()
  let pullToRefresh
  const window = { location: { assign: path => navigations.push(path) }, addEventListener() {}, setTimeout() { return 1 }, clearTimeout() {} }
  const document = {
    getElementById(id) {
      if (!elements.has(id)) elements.set(id, { hidden: true, addEventListener(name, callback) { this[name] = callback }, querySelectorAll() { return [] } })
      return elements.get(id)
    },
    addEventListener() {},
  }
  vm.runInNewContext(installScript, {
    window, document, navigator: {}, Date, AbortSignal: globalThis.AbortSignal, fetch,
    installMobileRefresh: callback => { pullToRefresh = callback },
  })
  return { navigations, elements, refresh: pullToRefresh }
}

const flushLauncher = () => new Promise(resolve => setImmediate(resolve))

test('root launcher shows target apps during active preview and routes invalid previews to recovery UI', async () => {
  const activeRequests = []
  const active = runLauncher(async path => {
    activeRequests.push(path)
    return {
      ok: true,
      json: async () => path.endsWith('readonly-preview')
        ? {
            context: {
              id: 'synthetic',
              actor: { accountId: 'admin-1', username: 'admin', displayName: '管理员', isPlatformAdmin: true },
              target: { accountId: 'user-1', username: 'target', displayName: '目标员工' },
              readOnly: true,
              expiresAt: '2099-01-01T00:00:00Z',
            },
            invalid: false,
            modules: ['expenses', 'pacta'],
          }
        : { ok: false, status: 403 },
    }
  })
  await flushLauncher()
  assert.ok(activeRequests.includes('/trada/passauth/api/passauth/readonly-preview'))
  assert.equal(active.elements.get('app-launcher').hidden, false)
  assert.match(active.elements.get('session-status').textContent, /只读模拟 · 目标员工/)
  assert.equal(active.elements.get('preview-exit').hidden, false)
  assert.deepEqual(active.navigations, ['/trada/'])

  const invalidRequests = []
  const invalid = runLauncher(async path => {
    invalidRequests.push(path)
    return {
      ok: true,
      json: async () => path.endsWith('readonly-preview')
        ? { context: null, invalid: true }
        : { account: { displayName: '示例用户', grants: [] } },
    }
  })
  await flushLauncher()
  assert.ok(invalidRequests.includes('/trada/passauth/api/passauth/readonly-preview'))
  assert.deepEqual(invalid.navigations, ['/trada/passauth/'])
  assert.equal(invalid.elements.get('app-launcher').hidden, true)
})

test('login check timeout exposes retry and shares one request with pull to refresh', async () => {
  let rejectRequest
  const requests = []
  const { navigations, elements, refresh } = runLauncher(async (path, options) => {
    requests.push(path)
    assert.equal(options.cache, 'no-store')
    assert.ok(options.signal instanceof globalThis.AbortSignal)
    if (requests.length === 1) return new Promise((_, reject) => { rejectRequest = reject })
    return { ok: true, json: async () => path.endsWith('readonly-preview')
      ? { context: null, invalid: false }
      : { account: { displayName: '示例用户', grants: [] } } }
  })
  refresh()
  assert.equal(requests.length, 2)
  rejectRequest(new globalThis.DOMException('Timed out', 'TimeoutError'))
  await flushLauncher()
  assert.equal(elements.get('session-retry').hidden, false)
  assert.equal(elements.get('app-launcher').hidden, true)
  assert.deepEqual(navigations, [])

  elements.get('session-retry').click()
  refresh()
  await flushLauncher()
  assert.equal(requests.length, 4)
  assert.equal(elements.get('app-launcher').hidden, false)
  assert.match(elements.get('session-status').textContent, /示例用户/)
  assert.deepEqual(navigations, ['/trada/'])
})

test('PassAuth service errors keep the launcher on the retry screen', async () => {
  const { navigations, elements } = runLauncher(async path => path.endsWith('readonly-preview')
    ? { ok: true, json: async () => ({ context: null, invalid: false }) }
    : { ok: false, status: 503 })
  await flushLauncher()
  assert.deepEqual(navigations, [])
  assert.equal(elements.get('session-retry').hidden, false)
  assert.equal(elements.get('app-launcher').hidden, true)
})

test('install.js safely registers the service worker and skips launcher DOM wiring on sub-app entry shells', () => {
  const registered = []
  let pullCalled = false
  let fetchCalled = false
  vm.runInNewContext(installScript, {
    window: { location: { assign() {} }, addEventListener() {}, setTimeout() { return 1 }, clearTimeout() {} },
    document: { getElementById() { return null }, addEventListener() {} },
    navigator: { serviceWorker: { register: async (path) => { registered.push(path) } } },
    Date,
    AbortSignal: globalThis.AbortSignal,
    fetch: async () => { fetchCalled = true },
    installMobileRefresh: () => { pullCalled = true },
  })
  assert.deepEqual(registered, ['/trada/service-worker.js'])
  assert.equal(pullCalled, false)
  assert.equal(fetchCalled, false)
})

test('PWA manifest declares adaptive maskable icons and shortcuts aligned with runtime-enabled apps', async () => {
  const pwaManifest = JSON.parse(await readFile(new URL('./manifest.webmanifest', import.meta.url), 'utf8'))
  const purposes = new Set((pwaManifest.icons ?? []).map((icon) => icon.purpose))
  assert.ok(purposes.has('any'), 'manifest must declare any icons')
  assert.ok(purposes.has('maskable'), 'manifest must declare maskable icons')
  assert.ok(Array.isArray(pwaManifest.shortcuts) && pwaManifest.shortcuts.length >= 4, 'manifest must declare shortcuts')
  const validPaths = new Set(runtimeEnabledManifestApps.map((app) => app.publicBasePath))
  for (const shortcut of pwaManifest.shortcuts) {
    assert.ok(validPaths.has(shortcut.url), `shortcut ${shortcut.url} must match a runtime-enabled app`)
    assert.ok(shortcut.name && shortcut.short_name)
    assert.equal(shortcut.icons?.[0]?.src, `${shortcut.url}assets/install-192.png`, `shortcut ${shortcut.url} must use its own sub-app icon`)
  }
})

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

function assertManifestSwitchParity(options) {
  assert.equal(options.length, runtimeEnabledManifestApps.length)
  assert.deepEqual(
    options.map((option) => option.key).sort(),
    runtimeEnabledManifestApps.map((app) => app.key).sort(),
  )

  for (const app of runtimeEnabledManifestApps) {
    const option = options.find((candidate) => candidate.key === app.key)
    assert.ok(option, `${app.key} must be discoverable in the App switch`)
    assert.equal(option.href, app.publicBasePath, `${app.key} must navigate directly to its manifest path`)
    assert.equal(option.label, app.label, `${app.key} must use its display brand`)
    assert.equal(option.description, app.chineseName, `${app.key} must use its manifest Chinese name`)
  }

  for (const requiredKey of ['expenses', 'passauth']) {
    assert.ok(options.some((option) => option.key === requiredKey), `${requiredKey} must remain directly discoverable`)
  }
}

function mobileSidebarRules(source) {
  return collectCssRules(source).filter(
    (rule) =>
      rule.atRules.includes('@media (max-width: 1023px)') &&
      splitSelectorList(rule.selector).includes('.sidebar'),
  )
}

function rulesTargetingClass(source, classSelector) {
  return collectCssRules(source).filter((rule) =>
    splitSelectorList(rule.selector).some((selector) => selectorTargetsClass(selector, classSelector)),
  )
}

function staticLauncherGroups(source) {
  return [...source.matchAll(/<section class="launcher-group" data-category="([^"]+)"[\s\S]*?<\/section>/g)].map(
    ([markup, key]) => ({
      key,
      hrefs: [...markup.matchAll(/<a class="app-link" href="([^"]+)">/g)].map(([, href]) => href),
    }),
  )
}

test('root page shows an authenticated app switcher and keeps the login fallback for guests', () => {
  assert.match(html, /Trada/)
  assert.match(html, /所有应用/)
  assert.match(html, /<script type="module" src="\/trada\/install\.js"><\/script>/)
  assert.match(installScript, /正在检查登录状态/)
  assert.match(installScript, /已登录/)
  assert.match(installScript, /\/trada\/passauth\/api\/auth\/me/)
  assert.match(installScript, /credentials: 'same-origin'/)
  for (const option of TRADA_APP_SWITCH_OPTIONS) {
    assert.match(
      html,
      new RegExp(`href="${escapeRegExp(option.href)}"[\\s\\S]*?<strong>${escapeRegExp(option.description)}</strong>[\\s\\S]*?<span>${escapeRegExp(option.label)}</span>`),
      `${option.key} must appear in the authenticated root switcher`,
    )
  }
  assert.doesNotMatch(html, /\/trada\/buttercheck\//)
  assert.doesNotMatch(html, /\/trada\/calculator\//)
  assert.match(html, /href="\/trada\/login\?next=\/trada\/"/)
  assert.doesNotMatch(html, /window\.location\.replace\('\/trada\/login\?next=\/trada\/'\)/)
  assert.doesNotMatch(html, /id="platform-login-form"/)
  assert.doesNotMatch(html, /\/formdesk\/api\/auth\/login/)
  assert.doesNotMatch(html, /\/stoka\/api\/auth\/login/)
  assert.doesNotMatch(html, /\/seal\/api\/auth\/login/)
  assert.doesNotMatch(html, /Promise\.allSettled/)
})

test('root launcher groups direct app links in the shared category order', () => {
  const staticGroups = staticLauncherGroups(html)
  const sharedGroups = groupAppSwitchOptions(TRADA_APP_SWITCH_OPTIONS)

  assert.deepEqual(staticGroups.map((group) => group.key), TRADA_APP_CATEGORIES.map((category) => category.key))
  assert.deepEqual(
    staticGroups,
    sharedGroups.map((group) => ({
      key: group.key,
      hrefs: group.options.map((option) => option.href),
    })),
  )

  for (const category of TRADA_APP_CATEGORIES) {
    assert.match(
      html,
      new RegExp(`data-category="${escapeRegExp(category.key)}"[\\s\\S]*?<h2[^>]*>${escapeRegExp(category.label)}<\\/h2>`),
      `${category.key} must expose the shared Chinese category label`,
    )
    assert.doesNotMatch(html, new RegExp(`>\\s*${escapeRegExp(category.englishLabel)}\\s*<`),
      `${category.key} must not render a duplicate English category label`)
  }
})

test('shared category grouping keeps only non-empty authorized subsets', () => {
  const filteredOptions = TRADA_APP_SWITCH_OPTIONS.filter((option) => option.key === 'seal')
  assert.deepEqual(groupAppSwitchOptions(filteredOptions).map((group) => group.key), ['workflows'])
})

test('Trada launcher is a build template and never silently falls back to a stale version', () => {
  assert.match(html, /class="launcher-version"/)
  assert.match(html, /版本信息待构建/)
  assert.doesNotMatch(html, /Trada v1\.0\.0/)
  assert.match(html, /id="page-title"[\s\S]*class="launcher-version"[\s\S]*id="session-status"/)
  assert.doesNotMatch(html, /id="app-launcher"[\s\S]*class="launcher-version"/)
})

test('root switcher revalidates stale sessions before navigation and reacts to shared revocation', () => {
  assert.match(installScript, /SESSION_REVOKED_STORAGE_KEY/)
  assert.match(installScript, /window\.addEventListener\('storage'/)
  assert.match(installScript, /document\.addEventListener\('visibilitychange'/)
  assert.match(installScript, /window\.addEventListener\('focus'/)
  assert.match(installScript, /launcher\.addEventListener\('click'/)
  assert.match(installScript, /await loadSession\(\{ redirectOnMissing: false \}\)/)
  assert.match(installScript, /SESSION_IDLE_TIMEOUT_MS/)
})

test('root page exposes the same explicit browser identity contract as runtime Apps', () => {
  assert.match(html, /<link rel="icon" type="image\/svg\+xml" href="\.\/assets\/trada-favicon\.svg" \/>/)
  assert.match(html, /<title>Trada｜所有应用<\/title>/)
  assert.match(favicon, /viewBox="0 0 32 32"/)
  assert.match(favicon, /<rect\b[^>]*rx="7"/)
  assert.match(favicon, /#15241f/)
  assert.match(favicon, /(?:fill|stroke)="#f7f7ef"/)
  assert.doesNotMatch(favicon, /<text\b/)
})

test('shared App switch derives identity and direct paths from runtime-enabled manifest entries', () => {
  assert.match(uiAppSwitch, /RUNTIME_ENABLED_APPS/)
  assert.match(uiAppSwitch, /href: app\.publicBasePath/)
  assert.match(uiAppSwitch, /label: app\.label/)
  assert.match(uiAppSwitch, /description: app\.chineseName/)
  assert.doesNotMatch(uiAppSwitch, /presentation\.label|presentation\.description/)
  assert.match(uiAppSwitch, /APP_SWITCH_PRESENTATION[\s\S]*satisfies Record<RuntimeEnabledAppKey, AppSwitchPresentation>/)
  assert.doesNotMatch(uiAppSwitch, /TRADA_DEPLOY_BASE_PATHS/)
  assertManifestSwitchParity(TRADA_APP_SWITCH_OPTIONS)

  const template = appManifest.apps.find((app) => app.key === 'expenses')
  assert.ok(template)
  const disabledSyntheticApp = {
    ...template,
    key: 'disabled-synthetic',
    technicalKey: 'disabled-synthetic',
    label: 'Disabled Synthetic',
    runtimeEnabled: false,
    grantable: false,
    publicBasePath: '/trada/disabled-synthetic/',
    apiBasePath: '/trada/disabled-synthetic/api',
  }
  const optionsWithDisabledApp = buildTradaAppSwitchOptions([
    ...appManifest.apps,
    disabledSyntheticApp,
  ])

  assertManifestSwitchParity(optionsWithDisabledApp)
  assert.equal(optionsWithDisabledApp.some((option) => option.key === disabledSyntheticApp.key), false)
})

test('app login screens route users through PassAuth', () => {
  // App-level auth screens only redirect into PassAuth. The destination picker lives on the real PassAuth login page.
  assert.match(uiAuthScreens, /TRADA_LOGIN_PATH/)
  assert.match(uiAuthScreens, /TRADA_DEPLOY_BASE_PATHS\[module\]/)
  assert.match(uiAuthScreens, /href=\{loginUrl\}/)
  assert.match(uiAuthScreens, /window\.location\.replace\(loginUrl\)/)
  assert.match(formDeskApp, /module="formdesk"/)
  assert.match(stokaAuthPages, /module="stoka"/)
  assert.match(sealApp, /module="seal"/)
  assert.doesNotMatch(uiAuthScreens, /login-system-switcher/)
  assert.doesNotMatch(formDeskApp, /href="\/\?app=/)
  assert.doesNotMatch(stokaAuthPages, /href="\/\?app=/)
  assert.doesNotMatch(sealApp, /href="\/\?app=/)
})

test('app login screens do not sync raw passwords to the peer app', () => {
  assert.doesNotMatch(formDeskApp, /syncPeerLogin/)
  assert.doesNotMatch(formDeskApp, /\/stoka\/api\/auth\/login/)
  assert.doesNotMatch(formDeskApp, /Stoka 登录同步失败/)
  assert.doesNotMatch(stokaApp, /syncPeerLogin/)
  assert.doesNotMatch(stokaApp, /\/formdesk\/api\/auth\/login/)
  assert.doesNotMatch(stokaApp, /FormDesk 登录同步失败/)
})

test('app sidebars expose a C-mode app switch menu above the account footer', () => {
  // The app-switch menu markup lives once in the shared @trada/ui shell; apps wire it.
  const sharedSwitchTrigger =
    uiShell.match(/<button[\s\S]*?className="sidebar-app-switch__summary"[\s\S]*?<\/button>/)?.[0] ?? ''

  assert.match(uiShell, /label = '所有应用'/)
  assert.match(uiShell, /import \{ FloatingPopover \} from '\.\/floating'/)
  assert.match(
    uiShell,
    /<div className="sidebar-app-switch">[\s\S]*?<button[\s\S]*?className="sidebar-app-switch__summary"[\s\S]*?aria-label=\{label\}[\s\S]*?title=\{label\}[\s\S]*?aria-haspopup="menu"[\s\S]*?aria-expanded=\{open\}[\s\S]*?aria-controls=\{open \? menuId : undefined\}[\s\S]*?<LayoutGrid[\s\S]*?<FloatingPopover[\s\S]*?open=\{open\}[\s\S]*?anchorRef=\{triggerRef\}[\s\S]*?placement=\{collapsed \? 'right-end' : 'top-start'\}[\s\S]*?role="menu"[\s\S]*?label=\{label\}[\s\S]*?id=\{menuId\}[\s\S]*?className="sidebar-app-switch__menu"[\s\S]*?options\.map[\s\S]*?aria-current=\{option\.current \? 'page' : undefined\}[\s\S]*?role="menuitem"[\s\S]*?href=\{option\.href\}[\s\S]*?\{option\.description\}[\s\S]*?\{option\.label\}/,
  )
  assert.doesNotMatch(sharedSwitchTrigger, /ChevronDown|FormDesk|Stoka|Document Desk|Supply Plan/)

  // FormDesk adopts the shared AppShell; the app-switch-above-footer chrome is centralized (verified vs uiShell above).
  assert.match(formDeskApp, /<AppShell/)
  assert.match(formDeskApp, /const APP_BRAND = appBrandFor\('formdesk'\)/)
  assert.match(formDeskApp, /brand=\{APP_BRAND\}/)
  assert.match(formDeskApp, /appSwitchOptions=\{APP_SWITCH_OPTIONS\}/)
  assert.match(formDeskApp, /const APP_SWITCH_OPTIONS = appSwitchOptionsFor\('formdesk'\)/)
  assert.match(formDeskApp, /<SidebarUserMenu/)
  assert.doesNotMatch(formDeskApp, /className="sidebar-app-switch__target"/)
  assert.doesNotMatch(formDeskApp, /app-switch-menu/)
  assert.doesNotMatch(formDeskApp, /className="brand brand-switcher__summary"/)
  assert.doesNotMatch(formDeskApp, /className="mobile-header__brand mobile-header__brand--link"/)

  // Stoka adopts the shared AppShell; Stoka-specific class names and grouped nav remain app-local slots.
  assert.match(stokaApp, /<AppShell/)
  assert.match(stokaApp, /brand=\{appBrandFor\('stoka'\)\}/)
  assert.match(stokaApp, /appSwitchOptions=\{APP_SWITCH_OPTIONS\}/)
  assert.match(stokaApp, /<AppShell[\s\S]*?collapsed=\{sidebarCollapsed\}/)
  assert.doesNotMatch(stokaApp, /collapsedModifier=/)
  assert.match(stokaApp, /mainClassName="main-area"/)
  assert.match(
    stokaApp,
    /nav=\{[\s\S]*className="nav-list"[\s\S]*visibleNavGroups\.map\(\(group\) => \([\s\S]*<SidebarFolioGroup[\s\S]*<SidebarNavGroup/,
  )
  assert.match(stokaNavigation, /const APP_SWITCH_OPTIONS = appSwitchOptionsFor\('stoka'\)/)
  const desktopSwitchOptions = appSwitchOptionsFor('stoka')
  assertManifestSwitchParity(desktopSwitchOptions)
  assert.equal(desktopSwitchOptions.filter((option) => option.current).length, 1)
  assert.equal(desktopSwitchOptions.find((option) => option.current)?.key, 'stoka')
  assert.doesNotMatch(stokaApp, /className="sidebar-app-switch__target"/)
  assert.doesNotMatch(stokaApp, /app-switch-menu/)
  assert.doesNotMatch(stokaApp, /className="brand brand-switcher__summary"/)

  // Seal adopts the shared AppShell: the compact single-row bottom dock is centralized in @trada/ui/shell,
  // so the structural assertion moves to the shared component and Seal is checked for correct adoption.
  assert.match(
    uiShell,
    /\{nav\}[\s\S]*<SidebarChromeContext\.Provider[\s\S]*<div className="sidebar-end">[\s\S]*<div className="sidebar-dock">[\s\S]*<div className="sidebar-footer">\{footer\}<\/div>[\s\S]*<div className="sidebar-dock__tools">[\s\S]*<AppSwitchMenu options=\{appSwitchOptions\} collapsed=\{collapsed\}[\s\S]*?\/>/,
  )
  assert.doesNotMatch(uiShell, /sidebar-end[\s\S]*SidebarReleaseVersion/)
  assert.match(sealApp, /<AppShell/)
  assert.match(sealApp, /const APP_BRAND = appBrandFor\('seal'\)/)
  assert.match(sealApp, /brand=\{APP_BRAND\}/)
  assert.match(sealApp, /appSwitchOptions=\{APP_SWITCH_OPTIONS\}/)
  assert.match(sealApp, /const APP_SWITCH_OPTIONS = appSwitchOptionsFor\('seal'\)/)
  assert.match(sealApp, /className="nav-list sidebar-main-nav"/)
})

test('desktop sidebars implement the required unified collapse control', () => {
  // Desktop apps use @trada/ui shell's SidebarCollapseButton; icons and accessible labels live in one shared component.
  assert.match(uiShell, /export function SidebarCollapseButton/)
  assert.match(uiShell, /const label = collapsed \? expandLabel : collapseLabel/)
  assert.match(uiShell, /aria-label=\{label\}/)
  assert.match(uiShell, /ChevronRight aria-hidden="true"/)
  assert.match(uiShell, /ChevronLeft aria-hidden="true"/)
  assert.match(formDeskApp, /<AppShell[\s\S]*?collapsed=\{sidebarCollapsed\}/)
  assert.match(stokaApp, /<AppShell[\s\S]*?collapsed=\{sidebarCollapsed\}/)
  // Seal routes collapse state through the shared AppShell, which renders the shared SidebarCollapseButton.
  assert.match(uiShell, /<SidebarCollapseButton[\s\S]*?collapsed=\{collapsed\}[\s\S]*?onToggle=\{onToggleCollapsed\}/)
  assert.match(sealApp, /<AppShell[\s\S]*?collapsed=\{sidebarCollapsed\}/)
  assert.match(platformApp, /<AppShell[\s\S]*?collapsed=\{sidebarCollapsed\}/)
  assert.doesNotMatch(platformApp, /PanelLeftClose|PanelLeftOpen/)
})

test('mobile menus keep app switching available as a dedicated header control when desktop sidebars are hidden', () => {
  assertManifestSwitchParity(TRADA_APP_SWITCH_OPTIONS)
  assert.match(formDeskApp, /const APP_SWITCH_OPTIONS = appSwitchOptionsFor\('formdesk'\)/)
  assert.doesNotMatch(formDeskApp, /<MobileAppSwitch\b/)
  assert.match(stokaNavigation, /const APP_SWITCH_OPTIONS = appSwitchOptionsFor\('stoka'\)/)
  assert.match(
    stokaApp,
    /menu: \([\s\S]*visibleNavGroups\.flatMap\(\(group\) =>[\s\S]*className=\{activeNavView === item\.id \? 'mobile-menu__item mobile-menu__item--active' : 'mobile-menu__item'\}/,
  )
  assert.doesNotMatch(stokaApp, /<MobileAppSwitch\b/)
  // Shared AppShell owns both the independent mobile app-switch button/panel and the mobile nav menu.
  assert.match(uiShell, /<header className="mobile-header"/)
  assert.match(uiShell, /className="mobile-app-switch-toggle"/)
  assert.match(uiShell, /className="mobile-menu mobile-app-switch-panel"[\s\S]*<MobileAppSwitch options=\{appSwitchOptions\} standalone/)
  assert.match(uiShell, /<ScrollArea as="nav" aria-label=\{mobile\.navLabel \?\? '手机导航'\} className="mobile-menu" viewportClassName="mobile-menu__viewport"/)
  assert.match(sealApp, /<AppShell/)
  assert.doesNotMatch(sealApp, /<MobileAppSwitch\b/)
  const sharedMobileSidebarRules = mobileSidebarRules(uiShellStyles)
  assert.equal(sharedMobileSidebarRules.length, 1)
  assert.match(sharedMobileSidebarRules[0].body, /(?:^|[;\n])\s*display\s*:\s*none\s*(?:;|$)/)

  assert.deepEqual(rulesTargetingClass(sealStyles, '.sidebar'), [])
  assert.match(platformApp, /<AppShell/)
  assert.doesNotMatch(platformApp, /<MobileAppSwitch\b/)
})

test('mobile sidebar CSS guard keeps media and selector ownership boundaries exact', () => {
  const misplacedRule = `
    @media (max-width: 1023px) {}
    .sidebar { display: none; }
  `
  const combinedLocalRule = `
    .seal-shell,
      .sidebar { color: red; }
  `

  assert.deepEqual(mobileSidebarRules(misplacedRule), [])
  assert.equal(rulesTargetingClass(combinedLocalRule, '.sidebar').length, 1)
})

test('Trada themes come from the shared controlled entry with no App-local palettes', () => {
  assert.match(uiPackage, /"\.\/theme"/)
  assert.match(uiFoundationStyles, /:root\[data-theme="indigo"\]/)
  assert.match(uiShell, /ThemeSelector/)
  for (const appSource of [platformApp, formDeskApp, stokaApp, sealApp, expensesApp]) {
    assert.match(appSource, /AccountThemeProvider/)
    assert.doesNotMatch(appSource, /dataset\.theme|themeStorage|passauth-theme|formdesk-theme|stoka-theme/)
  }
  for (const appStyles of [platformStyles, formDeskStyles, stokaStyles, sealStyles, expensesStyles]) {
    assert.doesNotMatch(appStyles, /--color-(?:brand|sidebar)[\w-]*\s*:|data-theme/)
  }
})

test('app switcher uses the PassAuth session with direct navigation', () => {
  const directOptions = appSwitchOptionsFor('formdesk')
  const passAuthManifest = runtimeEnabledManifestApps.find((app) => app.key === 'passauth')
  assert.ok(passAuthManifest)
  assertManifestSwitchParity(directOptions)
  assert.equal(directOptions.find((option) => option.key === 'passauth')?.href, passAuthManifest.publicBasePath)
  assert.equal(directOptions.find((option) => option.key === 'passauth')?.href.includes('/login'), false)
  assert.equal(directOptions.find((option) => option.key === 'formdesk')?.current, true)
  assert.doesNotMatch(formDeskApp, /\/api\/auth\/switch-token\?target=stoka/)
  assert.doesNotMatch(formDeskApp, /\/stoka\/api\/auth\/bridge-login/)
  assert.doesNotMatch(formDeskApp, /switchToPeerApp/)
  assert.doesNotMatch(formDeskApp, /切换会话同步失败/)
  assert.doesNotMatch(stokaApp, /\/api\/auth\/switch-token\?target=formdesk/)
  assert.doesNotMatch(stokaApp, /\/formdesk\/api\/auth\/bridge-login/)
  assert.doesNotMatch(stokaApp, /switchToPeerApp/)
  assert.doesNotMatch(stokaApp, /切换会话同步失败/)
})
