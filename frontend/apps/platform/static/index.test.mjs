import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { URL } from 'node:url'

const html = await readFile(new URL('./index.html', import.meta.url), 'utf8')
const formDeskApp = await readFile(new URL('../../formdesk/src/App.tsx', import.meta.url), 'utf8')
const sealApp = await readFile(new URL('../../seal/src/App.tsx', import.meta.url), 'utf8')
const sealStyles = await readFile(new URL('../../seal/src/App.css', import.meta.url), 'utf8')
const stokaApp = await readFile(new URL('../../stoka/src/App.tsx', import.meta.url), 'utf8')
const stokaAuthPages = await readFile(new URL('../../stoka/src/pages/auth/AuthPages.tsx', import.meta.url), 'utf8')
const stokaNavigation = await readFile(new URL('../../stoka/src/navigation.ts', import.meta.url), 'utf8')
const platformApp = await readFile(new URL('../src/App.tsx', import.meta.url), 'utf8')
const platformStyles = await readFile(new URL('../src/styles.css', import.meta.url), 'utf8')
const uiAppSwitch = await readFile(new URL('../../../packages/ui/src/appSwitch.ts', import.meta.url), 'utf8')
const uiTheme = await readFile(new URL('../../../packages/ui/src/theme.ts', import.meta.url), 'utf8')
const uiAuthScreens = await readFile(new URL('../../../packages/ui/src/authScreens.tsx', import.meta.url), 'utf8')
const uiShell = await readFile(new URL('../../../packages/ui/src/shell.tsx', import.meta.url), 'utf8')
const designSystem = await readFile(new URL('../../../../docs/ui/trada-ui-design-system.md', import.meta.url), 'utf8')

test('root page redirects into the unified login selector instead of rendering a launcher', () => {
  assert.match(html, /Trada/)
  assert.match(html, /正在打开登录/)
  assert.match(html, /Trada 入口已合并到统一登录页。/)
  assert.match(html, /window\.location\.replace\('\/Trada\/login\?next=\/Trada\/formdesk\/'\)/)
  assert.match(html, /href="\/Trada\/login\?next=\/Trada\/formdesk\/"/)
  assert.doesNotMatch(html, /\/passauth\/api\/auth\/me/)
  assert.doesNotMatch(html, /href="\/formdesk\/"[\s\S]*FormDesk[\s\S]*制单/)
  assert.doesNotMatch(html, /href="\/stoka\/"[\s\S]*Stoka[\s\S]*计划/)
  assert.doesNotMatch(html, /href="\/seal\/"[\s\S]*Seal[\s\S]*用印/)
  assert.doesNotMatch(html, /href="\/passauth\/"[\s\S]*PassAuth[\s\S]*账号/)
  assert.doesNotMatch(html, /\/passauth\/api\/auth\/logout/)
  assert.doesNotMatch(html, /id="platform-login-form"/)
  assert.doesNotMatch(html, /\/formdesk\/api\/auth\/login/)
  assert.doesNotMatch(html, /\/stoka\/api\/auth\/login/)
  assert.doesNotMatch(html, /\/seal\/api\/auth\/login/)
  assert.doesNotMatch(html, /Promise\.allSettled/)
  assert.doesNotMatch(html, /password/i)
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
  const sharedSwitchSummary =
    uiShell.match(/<summary className="sidebar-app-switch__summary">[\s\S]*?<\/summary>/)?.[0] ?? ''

  assert.match(uiShell, /label = '切换软件'/)
  assert.match(
    uiShell,
    /<details[\s\S]*className="sidebar-app-switch"[\s\S]*<summary[\s\S]*className="sidebar-app-switch__summary"[\s\S]*className="sidebar-app-switch__label"[\s\S]*ChevronDown[\s\S]*className="sidebar-app-switch__menu"[\s\S]*options\.map[\s\S]*aria-current=\{option\.current \? 'page' : undefined\}[\s\S]*href=\{option\.href\}[\s\S]*\{option\.label\}[\s\S]*\{option\.description\}/,
  )
  assert.doesNotMatch(sharedSwitchSummary, /FormDesk|Stoka|Document Desk|Supply Plan/)

  assert.match(formDeskApp, /className="brand-block"/)
  assert.match(formDeskApp, /<AppSwitchMenu options=\{APP_SWITCH_OPTIONS\}/)
  assert.match(formDeskApp, /const APP_SWITCH_OPTIONS = appSwitchOptionsFor\('formdesk'\)/)
  assert.match(
    formDeskApp,
    /className="nav-list sidebar-account-nav"[\s\S]*<AppSwitchMenu[\s\S]*className="sidebar-footer"/,
  )
  assert.doesNotMatch(formDeskApp, /className="sidebar-app-switch__target"/)
  assert.doesNotMatch(formDeskApp, /app-switch-menu/)
  assert.doesNotMatch(formDeskApp, /className="brand brand-switcher__summary"/)
  assert.doesNotMatch(formDeskApp, /className="mobile-header__brand mobile-header__brand--link"/)

  assert.match(stokaApp, /className="brand-block"/)
  assert.match(stokaApp, /<AppSwitchMenu options=\{APP_SWITCH_OPTIONS\}/)
  assert.match(
    stokaApp,
    /className=\{sidebarNavScrolling \? 'nav-list nav-list--scrolling' : 'nav-list'\}[\s\S]*<AppSwitchMenu[\s\S]*className="sidebar-footer"/,
  )
  assert.match(stokaNavigation, /const APP_SWITCH_OPTIONS = appSwitchOptionsFor\('stoka'\)/)
  assert.match(uiAppSwitch, /href: TRADA_DEPLOY_BASE_PATHS\.formdesk[\s\S]*label: 'FormDesk'[\s\S]*description: '制单'/)
  assert.match(uiAppSwitch, /href: TRADA_DEPLOY_BASE_PATHS\.stoka[\s\S]*label: 'Stoka'[\s\S]*description: '计划'/)
  assert.match(uiAppSwitch, /href: TRADA_DEPLOY_BASE_PATHS\.seal[\s\S]*label: 'Seal'[\s\S]*description: '用印'/)
  assert.match(uiAppSwitch, /href: TRADA_DEPLOY_BASE_PATHS\.passauth[\s\S]*label: 'PassAuth'[\s\S]*description: '账号'/)
  assert.doesNotMatch(stokaApp, /className="sidebar-app-switch__target"/)
  assert.doesNotMatch(stokaApp, /app-switch-menu/)
  assert.doesNotMatch(stokaApp, /className="brand brand-switcher__summary"/)

  assert.match(sealApp, /className="brand-block"/)
  assert.match(sealApp, /<AppSwitchMenu options=\{APP_SWITCH_OPTIONS\}/)
  assert.match(sealApp, /const APP_SWITCH_OPTIONS = appSwitchOptionsFor\('seal'\)/)
  assert.match(sealApp, /className="nav-list sidebar-main-nav"[\s\S]*<AppSwitchMenu[\s\S]*className="sidebar-footer"/)
})

test('desktop sidebars implement the required unified collapse control', () => {
  assert.match(designSystem, /桌面端侧栏必须支持折叠/)
  assert.match(designSystem, /折叠控件必须放在侧栏品牌区同一行/)
  // Desktop apps use @trada/ui shell's SidebarCollapseButton; icons and accessible labels live in one shared component.
  assert.match(uiShell, /export function SidebarCollapseButton/)
  assert.match(uiShell, /const label = collapsed \? expandLabel : collapseLabel/)
  assert.match(uiShell, /aria-label=\{label\}/)
  assert.match(uiShell, /ChevronRight aria-hidden="true"/)
  assert.match(uiShell, /ChevronLeft aria-hidden="true"/)
  assert.match(formDeskApp, /<SidebarCollapseButton[\s\S]*?collapseLabel="折叠菜单"[\s\S]*?expandLabel="展开菜单"/)
  assert.match(stokaApp, /<SidebarCollapseButton[\s\S]*?collapsed=\{sidebarCollapsed\}/)
  assert.match(sealApp, /<SidebarCollapseButton[\s\S]*?collapsed=\{sidebarCollapsed\}/)
  assert.match(platformApp, /<SidebarCollapseButton[\s\S]*?collapseLabel="折叠菜单"[\s\S]*?expandLabel="展开菜单"/)
  assert.doesNotMatch(platformApp, /PanelLeftClose|PanelLeftOpen/)
})

test('mobile menus keep app switching available when desktop sidebars are hidden', () => {
  assert.match(designSystem, /移动菜单必须提供软件切换入口/)
  assert.match(
    uiAppSwitch,
    /TRADA_APP_SWITCH_OPTIONS[\s\S]*href: TRADA_DEPLOY_BASE_PATHS\.formdesk[\s\S]*label: 'FormDesk'[\s\S]*description: '制单'[\s\S]*href: TRADA_DEPLOY_BASE_PATHS\.stoka[\s\S]*label: 'Stoka'[\s\S]*description: '计划'[\s\S]*href: TRADA_DEPLOY_BASE_PATHS\.seal[\s\S]*label: 'Seal'[\s\S]*description: '用印'[\s\S]*href: TRADA_DEPLOY_BASE_PATHS\.passauth[\s\S]*label: 'PassAuth'[\s\S]*description: '账号'/,
  )
  assert.match(formDeskApp, /const APP_SWITCH_OPTIONS = appSwitchOptionsFor\('formdesk'\)/)
  assert.match(
    formDeskApp,
    /<nav aria-label="手机导航"[\s\S]*APP_SWITCH_OPTIONS\.map\(\(option\) => \([\s\S]*href=\{option\.href\}[\s\S]*role="menuitem"[\s\S]*\{option\.label\}[\s\S]*\{option\.description\}/,
  )
  assert.match(stokaNavigation, /const APP_SWITCH_OPTIONS = appSwitchOptionsFor\('stoka'\)/)
  assert.match(
    stokaApp,
    /<nav aria-label="手机导航"[\s\S]*APP_SWITCH_OPTIONS\.map\(\(option\) => \([\s\S]*href=\{option\.href\}[\s\S]*role="menuitem"[\s\S]*\{option\.label\}[\s\S]*\{option\.description\}/,
  )
  assert.match(sealApp, /<header className="mobile-header"/)
  assert.match(
    sealApp,
    /<nav aria-label="手机导航"[\s\S]*APP_SWITCH_OPTIONS\.map\(\(option\) => \([\s\S]*href=\{option\.href\}[\s\S]*role="menuitem"[\s\S]*\{option\.label\}[\s\S]*\{option\.description\}/,
  )
  assert.match(sealStyles, /@media \(max-width: 1023px\)[\s\S]*\.sidebar\s*\{[\s\S]*display: none;/)
  assert.doesNotMatch(sealStyles, /@media \(max-width: 1023px\)[\s\S]*\.sidebar\s*\{[^}]*flex-direction: row;/)
  assert.match(
    platformApp,
    /<nav aria-label="手机导航"[\s\S]*href=\{option\.href\}[\s\S]*\{option\.label\}[\s\S]*\{option\.description\}/,
  )
})

test('PassAuth implements the unified account-scoped theme model', () => {
  assert.match(designSystem, /主题只有 `sage`、`blue`、`mono`，且按账号保存/)
  assert.match(uiTheme, /type ThemeMode = 'sage' \| 'blue' \| 'mono'/)
  assert.match(platformApp, /type ThemeMode/)
  assert.match(platformApp, /PASSAUTH_THEME_STORAGE_PREFIX = 'passauth-theme'/)
  assert.match(platformApp, /document\.documentElement\.dataset\.theme = themeMode/)
  assert.match(platformStyles, /:root\[data-theme='blue'\]/)
  assert.match(platformStyles, /:root\[data-theme='mono'\]/)
  assert.doesNotMatch(platformStyles, /:root\[data-theme='clay'\]/)
})

test('app switcher uses the PassAuth session with direct navigation', () => {
  assert.match(uiAppSwitch, /href: TRADA_DEPLOY_BASE_PATHS\.stoka/)
  assert.match(uiAppSwitch, /href: TRADA_DEPLOY_BASE_PATHS\.formdesk/)
  assert.match(uiAppSwitch, /href: TRADA_DEPLOY_BASE_PATHS\.seal/)
  assert.doesNotMatch(formDeskApp, /\/api\/auth\/switch-token\?target=stoka/)
  assert.doesNotMatch(formDeskApp, /\/stoka\/api\/auth\/bridge-login/)
  assert.doesNotMatch(formDeskApp, /switchToPeerApp/)
  assert.doesNotMatch(formDeskApp, /切换会话同步失败/)
  assert.doesNotMatch(stokaApp, /\/api\/auth\/switch-token\?target=formdesk/)
  assert.doesNotMatch(stokaApp, /\/formdesk\/api\/auth\/bridge-login/)
  assert.doesNotMatch(stokaApp, /switchToPeerApp/)
  assert.doesNotMatch(stokaApp, /切换会话同步失败/)
})
