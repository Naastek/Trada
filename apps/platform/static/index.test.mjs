import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { URL } from 'node:url'

const html = await readFile(new URL('./index.html', import.meta.url), 'utf8')
const formDeskApp = await readFile(new URL('../../formdesk/src/App.tsx', import.meta.url), 'utf8')
const stokaApp = await readFile(new URL('../../stoka/src/App.tsx', import.meta.url), 'utf8')

test('root page checks PassAuth session before showing the Trada launcher', () => {
  assert.match(html, /恒伟实创贸易数字化解决方案/)
  assert.match(html, /\/passauth\/api\/auth\/me/)
  assert.match(html, /const loginPath = '\/login\?next=\/'/)
  assert.match(html, /location\.replace\(loginPath\)/)
  assert.match(html, /href="\/formdesk\/"[\s\S]*FormDesk[\s\S]*制单/)
  assert.match(html, /href="\/stoka\/"[\s\S]*Stoka[\s\S]*计划/)
  assert.match(html, /href="\/passauth\/"[\s\S]*PassAuth[\s\S]*账号/)
  assert.match(html, /\/passauth\/api\/auth\/logout/)
  assert.doesNotMatch(html, /id="platform-login-form"/)
  assert.doesNotMatch(html, /\/formdesk\/api\/auth\/login/)
  assert.doesNotMatch(html, /\/stoka\/api\/auth\/login/)
  assert.doesNotMatch(html, /Promise\.allSettled/)
  assert.doesNotMatch(html, /password/i)
})

test('app login screens route users through PassAuth', () => {
  assert.match(formDeskApp, /href="\/login\?next=\/formdesk\/"/)
  assert.match(formDeskApp, /href="\/login\?next=\/stoka\/"/)
  assert.match(stokaApp, /href="\/login\?next=\/formdesk\/"/)
  assert.match(stokaApp, /href="\/login\?next=\/stoka\/"/)
  assert.doesNotMatch(formDeskApp, /href="\/\?app=/)
  assert.doesNotMatch(stokaApp, /href="\/\?app=/)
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
  const formDeskSwitchSummary =
    formDeskApp.match(/<summary className="sidebar-app-switch__summary">[\s\S]*?<\/summary>/)?.[0] ?? ''
  const stokaSwitchSummary =
    stokaApp.match(/<summary className="sidebar-app-switch__summary">[\s\S]*?<\/summary>/)?.[0] ?? ''

  assert.match(formDeskApp, /className="brand-block"/)
  assert.match(
    formDeskApp,
    /<details[\s\S]*className="sidebar-app-switch"[\s\S]*<summary[\s\S]*className="sidebar-app-switch__summary"[\s\S]*切换软件[\s\S]*ChevronDown[\s\S]*className="sidebar-app-switch__menu"[\s\S]*href="\/formdesk\/"[\s\S]*aria-current="page"[\s\S]*FormDesk[\s\S]*href="\/stoka\/"[\s\S]*Stoka[\s\S]*href="\/passauth\/"[\s\S]*PassAuth/,
  )
  assert.doesNotMatch(formDeskSwitchSummary, /FormDesk|Stoka|Document Desk|Supply Plan/)
  assert.match(
    formDeskApp,
    /className="nav-list sidebar-account-nav"[\s\S]*className="sidebar-app-switch"[\s\S]*className="sidebar-footer"/,
  )
  assert.doesNotMatch(formDeskApp, /className="sidebar-app-switch__target"/)
  assert.doesNotMatch(formDeskApp, /app-switch-menu/)
  assert.doesNotMatch(formDeskApp, /className="brand brand-switcher__summary"/)
  assert.match(formDeskApp, /className="mobile-header__brand mobile-header__brand--link"[\s\S]*href="\/stoka\/"/)
  assert.match(stokaApp, /className="brand-block"/)
  assert.match(
    stokaApp,
    /<details[\s\S]*className="sidebar-app-switch"[\s\S]*<summary[\s\S]*className="sidebar-app-switch__summary"[\s\S]*切换软件[\s\S]*ChevronDown[\s\S]*className="sidebar-app-switch__menu"[\s\S]*href="\/stoka\/"[\s\S]*aria-current="page"[\s\S]*Stoka[\s\S]*href="\/formdesk\/"[\s\S]*FormDesk[\s\S]*href="\/passauth\/"[\s\S]*PassAuth[\s\S]*className="sidebar-footer"/,
  )
  assert.doesNotMatch(stokaSwitchSummary, /FormDesk|Stoka|Document Desk|Supply Plan/)
  assert.doesNotMatch(stokaApp, /className="sidebar-app-switch__target"/)
  assert.doesNotMatch(stokaApp, /app-switch-menu/)
  assert.doesNotMatch(stokaApp, /className="brand brand-switcher__summary"/)
})

test('app switcher uses the PassAuth session with direct navigation', () => {
  assert.match(formDeskApp, /href="\/stoka\/"/)
  assert.match(stokaApp, /href="\/formdesk\/"/)
  assert.doesNotMatch(formDeskApp, /\/api\/auth\/switch-token\?target=stoka/)
  assert.doesNotMatch(formDeskApp, /\/stoka\/api\/auth\/bridge-login/)
  assert.doesNotMatch(formDeskApp, /switchToPeerApp/)
  assert.doesNotMatch(formDeskApp, /切换会话同步失败/)
  assert.doesNotMatch(stokaApp, /\/api\/auth\/switch-token\?target=formdesk/)
  assert.doesNotMatch(stokaApp, /\/formdesk\/api\/auth\/bridge-login/)
  assert.doesNotMatch(stokaApp, /switchToPeerApp/)
  assert.doesNotMatch(stokaApp, /切换会话同步失败/)
})
