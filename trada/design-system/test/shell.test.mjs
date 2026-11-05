import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { collectCssRules, splitSelectorList } from './css-test-utils.mjs'

const shellUrl = new URL('../src/shell.tsx', import.meta.url)
const shellCssUrl = new URL('../src/styles/shell.css', import.meta.url)
const authScreensUrl = new URL('../src/authScreens.tsx', import.meta.url)
const repoRoot = new URL('../../../', import.meta.url)
const appManifestUrl = new URL('trada/foundation/shared/src/app-manifest.json', repoRoot)

test('AppShell bounds arbitrary navigation slots separately from the fixed footer', async () => {
  const source = await readFile(shellUrl, 'utf8')
  const css = await readFile(shellCssUrl, 'utf8')
  assert.match(source, /<ScrollArea className="sidebar-navigation" viewportClassName="sidebar-navigation__viewport">\{nav\}<\/ScrollArea>\s*\{collapsed \? null :/)
  assert.match(css, /\.sidebar-navigation\s*\{[^}]*flex:\s*1;[^}]*min-height:\s*0;[^}]*overflow:\s*hidden;/s)
  assert.match(css, /\.sidebar-navigation__viewport > \*\s*\{[^}]*flex:\s*0 0 auto;/s)
  assert.match(css, /\.sidebar-navigation__viewport > \.nav-list\s*\{[^}]*flex:\s*0 0 auto;[^}]*overflow-y:\s*visible;/s)
  assert.match(css, /\.sidebar__viewport > :not\(\.sidebar-navigation\)\s*\{[^}]*flex-shrink:\s*0;/s)
})

test('shared shell owns the consistent mobile logout action while apps own the logout callback', async () => {
  const source = await readFile(shellUrl, 'utf8')

  assert.match(source, /export function MobileMenuLogoutAction\(/)
  assert.match(source, /className="mobile-menu__item mobile-menu__item--logout"/)
  assert.match(source, /disabled=\{disabled\}/)
  assert.match(source, /<LogOut aria-hidden="true" size=\{16\} \/>/)
  assert.match(source, /<span>\{label\}<\/span>/)
})

// A dev server that is missing from the allowlist resolves the login redirect
// against its own origin, so the expected ports come from each App's config.
async function frontendDevPort(workspace) {
  const pkg = JSON.parse(await readFile(new URL(`${workspace}/package.json`, repoRoot), 'utf8'))
  const fromScript = /--port\s+(\d+)/.exec(pkg.scripts?.dev ?? '')?.[1]
  if (fromScript) return fromScript
  const vite = await readFile(new URL(`${workspace}/vite.config.ts`, repoRoot), 'utf8')
  const fromConfig = /server\s*:\s*\{[^}]*?\bport\s*:\s*(\d+)/s.exec(vite)?.[1]
  assert.ok(fromConfig, `${workspace} must declare a development server port`)
  return fromConfig
}

test('PassAuth redirect supports manifest apps while keeping development origins explicit', async () => {
  const source = await readFile(authScreensUrl, 'utf8')
  const manifest = JSON.parse(await readFile(appManifestUrl, 'utf8'))

  assert.match(source, /import type \{ AppKey \} from '@trada\/shared\/appManifest'/)
  assert.doesNotMatch(source, /export type TradaModule/)

  const declared = source.match(/\[([^\]]*?)\]\s*\.includes\(window\.location\.port\)/)?.[1]
  assert.ok(declared, 'authScreens must declare the development origin allowlist')
  const allowed = new Set([...declared.matchAll(/'(\d+)'/g)].map(match => match[1]))
  for (const app of manifest.apps.filter(entry => entry.runtimeEnabled)) {
    const port = await frontendDevPort(app.frontend.workspace)
    assert.ok(allowed.has(port), `${app.key} dev port ${port} must resolve the login redirect to PassAuth`)
  }
})

test('every runtime-enabled app consumes the shared mobile logout chrome without sharing logout policy', async () => {
  const manifest = JSON.parse(await readFile(appManifestUrl, 'utf8'))

  for (const app of manifest.apps.filter((entry) => entry.runtimeEnabled)) {
    const source = await readFile(new URL(`${app.frontend.workspace}/src/App.tsx`, repoRoot), 'utf8')
    assert.match(source, /MobileMenuLogoutAction/, `${app.key} must consume the shared mobile logout action`)
  }
})

test('shared mobile menu styles make disabled actions visibly non-interactive', async () => {
  const source = await readFile(shellCssUrl, 'utf8')
  const rules = collectCssRules(source)
  for (const selector of ['.mobile-menu__item:disabled', '.mobile-menu .nav-item:disabled']) {
    const rule = rules.find(rule => splitSelectorList(rule.selector).includes(selector))
    assert.ok(rule, `${selector} must have a shared disabled rule`)
    assert.match(rule.body, /cursor:\s*not-allowed;/)
    const opacity = rule.body.match(/opacity:\s*([\d.]+)\s*;/)?.[1]
    assert.ok(opacity && Number(opacity) > 0 && Number(opacity) < 1,
      `${selector} must remain visible while showing a disabled state`)
  }
})

test('shared shell owns the app sub-version above the desktop software switch', async () => {
  const source = await readFile(shellUrl, 'utf8')
  const css = await readFile(shellCssUrl, 'utf8')

  assert.match(source, /export function SidebarReleaseVersion\(/)
  assert.match(source, /className="sidebar-version"/)
  assert.match(source, /formatAppReleaseVersionLabel/)
  assert.match(source, /<div className="sidebar-switch-cluster">/)
  assert.match(source, /<SidebarReleaseVersion version=\{version\} appKey=/)
  assert.match(
    source,
    /<div className="sidebar-switch-cluster">[\s\S]*<SidebarReleaseVersion version=\{version\} appKey=[\s\S]*<AppSwitchMenu options=\{appSwitchOptions\} \/>/,
  )
  assert.doesNotMatch(source, /sidebar-end[\s\S]*SidebarReleaseVersion/)
  assert.match(css, /\.sidebar-switch-cluster\s*\{[^}]*display:\s*grid;/s)
  assert.match(css, /\.sidebar-version\s*\{[^}]*font-size:\s*12px;/s)
  assert.match(css, /\.sidebar-switch-cluster\s*\{[^}]*position:\s*relative;/s)
  assert.match(css, /\.sidebar-switch-cluster\s*\{[^}]*margin-top:\s*12px;/s)
  assert.match(css, /\.sidebar-version\s*\{[^}]*position:\s*absolute;[^}]*bottom:\s*calc\(100% \+ 12px\);/s)
  assert.doesNotMatch(css.match(/\.sidebar-version\s*\{[^}]*\}/s)?.[0] ?? '', /opacity:/)
  assert.doesNotMatch(css.match(/\.sidebar-switch-cluster\s*\{[^}]*\}/s)?.[0] ?? '', /gap:/)
})

test('shared shell owns the default desktop brand row and collapsed alignment', async () => {
  const source = await readFile(shellCssUrl, 'utf8')

  assert.match(
    source,
    /\.sidebar-top\s*\{[^}]*display:\s*grid;[^}]*grid-template-columns:\s*minmax\(0,\s*1fr\) auto;[^}]*align-items:\s*center;/s,
  )
  assert.match(
    source,
    /\.app-shell--sidebar-collapsed \.sidebar-top\s*\{[^}]*grid-template-columns:\s*1fr;[^}]*justify-items:\s*center;/s,
  )
  assert.match(
    source,
    /\.app-shell--sidebar-collapsed \.brand-block,\s*\.app-shell--sidebar-collapsed \.sidebar-user-menu__identity,\s*\.app-shell--sidebar-collapsed \.sidebar-user-menu__chevron,\s*\.app-shell--sidebar-collapsed \.sidebar-switch-cluster\s*\{[^}]*display:\s*none;/s,
  )
})


test('every runtime App explicitly supplies product actions while shared chrome stays independent', async () => {
  const manifest = JSON.parse(await readFile(appManifestUrl, 'utf8'))
  for (const app of manifest.apps.filter((entry) => entry.runtimeEnabled)) {
    const source = await readFile(new URL(`${app.frontend.workspace}/src/App.tsx`, repoRoot), 'utf8')
    assert.equal((source.match(/<FeishuSettingsProvider[ >]/g) ?? []).length, 1, `${app.key} needs one authenticated-workspace product host`)
    assert.match(source, /productActions=\{<FeishuSettingsSidebarAction \/>\}/, `${app.key} must explicitly supply the desktop action`)
    if (app.key === 'passauth') assert.match(source, /<FeishuSettingsMobileAction \/>/)
    else assert.match(source, /productActions: <FeishuSettingsMobileAction \/>/, `${app.key} must explicitly supply the mobile action`)
  }
  for (const url of [shellUrl, new URL('../src/userMenu.tsx', import.meta.url)]) {
    const source = await readFile(url, 'utf8')
    assert.doesNotMatch(source, /FeishuSettings|feishuSettings|feishu-identities|identity-connections|\bfetch\(/)
  }
})
