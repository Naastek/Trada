import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { URL } from 'node:url'
import { JSDOM, VirtualConsole } from 'jsdom'

const html = await readFile(new URL('./index.html', import.meta.url), 'utf8')
const formDeskApp = await readFile(new URL('../../formdesk/src/App.tsx', import.meta.url), 'utf8')
const stokaApp = await readFile(new URL('../../stoka/src/App.tsx', import.meta.url), 'utf8')

function createPlatformDom(fetchHandler, search = '?app=formdesk') {
  const virtualConsole = new VirtualConsole()
  virtualConsole.on('jsdomError', () => undefined)

  return new JSDOM(html, {
    beforeParse(window) {
      window.fetch = fetchHandler
    },
    runScripts: 'dangerously',
    url: `http://trada.local/${search}`,
    virtualConsole,
  })
}

async function flushDom(dom) {
  await new Promise((resolve) => dom.window.setTimeout(resolve, 0))
  await Promise.resolve()
  await new Promise((resolve) => dom.window.setTimeout(resolve, 0))
}

test('root page is the unified app login form', () => {
  assert.match(html, /id="platform-login-form"/)
  assert.match(html, /data-app="formdesk"/)
  assert.match(html, /data-app="stoka"/)
  assert.match(html, /\/formdesk\/api\/auth\/login/)
  assert.match(html, /\/stoka\/api\/auth\/login/)
  assert.match(html, /\/formdesk\/api\/auth\/logout/)
  assert.match(html, /\/stoka\/api\/auth\/logout/)
  assert.match(html, /loginTargets/)
  assert.match(html, /Promise\.allSettled/)
  assert.match(html, /failedIndex/)
})

test('root login posts credentials to both app sessions', async () => {
  const calls = []
  const dom = createPlatformDom(async (url, init) => {
    calls.push({ init, url })
    return { ok: true, json: async () => ({}) }
  })

  dom.window.document.querySelector('#password').value = 'secret'
  dom.window.document
    .querySelector('#platform-login-form')
    .dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }))

  await flushDom(dom)
  assert.deepEqual(calls.map((call) => call.url), ['/formdesk/api/auth/login', '/stoka/api/auth/login'])
  assert.deepEqual(calls.map((call) => call.init.credentials), ['include', 'include'])
  assert.deepEqual(
    calls.map((call) => JSON.parse(call.init.body).password),
    ['secret', 'secret'],
  )
  dom.window.close()
})

test('root login cleans up partial sessions when peer sync fails', async () => {
  const calls = []
  const dom = createPlatformDom(async (url, init) => {
    calls.push({ init, url })
    if (url === '/stoka/api/auth/login') {
      return { ok: false, json: async () => ({ message: '账号未同步' }) }
    }
    return { ok: true, json: async () => ({}) }
  })

  dom.window.document.querySelector('#password').value = 'secret'
  dom.window.document
    .querySelector('#platform-login-form')
    .dispatchEvent(new dom.window.Event('submit', { bubbles: true, cancelable: true }))

  await flushDom(dom)
  assert.deepEqual(calls.map((call) => call.url), [
    '/formdesk/api/auth/login',
    '/stoka/api/auth/login',
    '/formdesk/api/auth/logout',
    '/stoka/api/auth/logout',
  ])
  assert.match(dom.window.document.querySelector('#login-error').textContent, /Stoka 登录同步失败：账号未同步/)
  dom.window.close()
})

test('app login screens switch back to the unified login page', () => {
  assert.match(formDeskApp, /href="\/\?app=formdesk"/)
  assert.match(formDeskApp, /href="\/\?app=stoka"/)
  assert.match(stokaApp, /href="\/\?app=formdesk"/)
  assert.match(stokaApp, /href="\/\?app=stoka"/)
})

test('app login screens also create the peer app session', () => {
  assert.match(formDeskApp, /syncPeerLogin\('\/stoka\/api\/auth\/login'/)
  assert.match(formDeskApp, /Stoka 登录同步失败/)
  assert.match(formDeskApp, /requestJson\('\/api\/auth\/logout'/)
  assert.match(stokaApp, /syncPeerLogin\('\/formdesk\/api\/auth\/login'/)
  assert.match(stokaApp, /FormDesk 登录同步失败/)
  assert.match(stokaApp, /requestJson\('\/api\/auth\/logout'/)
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

test('app switcher uses the authenticated session bridge before navigating', () => {
  assert.match(formDeskApp, /\/api\/auth\/switch-token\?target=stoka/)
  assert.match(formDeskApp, /\/stoka\/api\/auth\/bridge-login/)
  assert.match(formDeskApp, /switchToPeerApp/)
  assert.match(formDeskApp, /切换会话同步失败/)
  assert.doesNotMatch(formDeskApp, /fallbackUrl: '\/\?app=stoka'/)
  assert.match(stokaApp, /\/api\/auth\/switch-token\?target=formdesk/)
  assert.match(stokaApp, /\/formdesk\/api\/auth\/bridge-login/)
  assert.match(stokaApp, /switchToPeerApp/)
  assert.match(stokaApp, /切换会话同步失败/)
  assert.doesNotMatch(stokaApp, /fallbackUrl: '\/\?app=formdesk'/)
})
