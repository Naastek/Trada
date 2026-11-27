import assert from 'node:assert/strict'
import test from 'node:test'
import React, { act } from 'react'
import { JSDOM } from 'jsdom'
import { tsImport } from 'tsx/esm/api'
import { collectCssRules, readCssBundle, splitSelectorList } from './css-test-utils.mjs'

const initialDom = new JSDOM('<!doctype html>')
globalThis.window = initialDom.window
globalThis.document = initialDom.window.document
const { createRoot } = await import('react-dom/client')
const { AppShell, OnlinePresenceHandle } = await tsImport('../src/shell.tsx', import.meta.url)
const h = React.createElement

async function withDom(run) {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true })
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  for (const name of ['window', 'document', 'HTMLElement', 'Element', 'Node']) {
    globalThis[name] = name === 'window' ? dom.window : dom.window[name]
  }
  const root = createRoot(document.getElementById('root'))
  try {
    await run(
      (element) => act(async () => { root.render(element) }),
      dom.window,
    )
  } finally {
    await act(async () => { root.unmount() })
    dom.window.close()
  }
}

test('OnlinePresenceHandle renders a thin textless bar at rest, expands in-place to pure names without duplicate chrome, and sends leave on pagehide', async () => {
  const heartbeats = []
  const leaves = []

  await withDom(async (render, window) => {
    await render(h(OnlinePresenceHandle, {
      enabled: true,
      heartbeatIntervalMs: 60_000,
      heartbeat: async (clientId) => {
        heartbeats.push(clientId)
        return {
          status: 'ok',
          snapshot: {
            onlineCount: 2,
            users: [
              { id: 'u-1', name: '张三' },
              { id: 'u-2', name: '李四' },
            ],
          },
        }
      },
      leave: (clientId) => {
        leaves.push(clientId)
      },
    }))

    assert.equal(heartbeats.length, 1)
    assert.ok(heartbeats[0])

    // Rest state: thin bar only, no text pill, no chevron, no panel
    const handle = document.querySelector('.trada-online-presence__handle')
    assert.ok(handle)
    assert.equal(handle.textContent, '')
    assert.equal(handle.getAttribute('aria-label'), '当前在线 2 人')
    assert.ok(handle.querySelector('.trada-online-presence__bar'))
    assert.equal(document.querySelector('.trada-online-presence__panel'), null)

    // Opening replaces the handle in-place with a pure-name card (no handle, no header, no item dots)
    await act(async () => {
      handle.click()
    })
    assert.equal(document.querySelector('.trada-online-presence__handle'), null)
    const panel = document.querySelector('.trada-online-presence__panel')
    assert.ok(panel)
    assert.equal(panel.querySelector('.trada-online-presence__header'), null)
    assert.equal(panel.querySelector('.trada-online-presence__item-dot'), null)
    const names = Array.from(panel.querySelectorAll('.trada-online-presence__item-name')).map((el) => el.textContent)
    assert.deepEqual(names, ['张三', '李四'])

    // Pressing Escape collapses back to the thin bar
    await act(async () => {
      document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    assert.equal(document.querySelector('.trada-online-presence__panel'), null)
    assert.ok(document.querySelector('.trada-online-presence__handle'))

    // pagehide sends leave with the same clientId (while React StrictMode unmount does not)
    await act(async () => {
      window.dispatchEvent(new window.Event('pagehide'))
    })
  })

  assert.deepEqual(leaves, [heartbeats[0]])
})

test('AppShell shares one heartbeat across desktop bar and mobile menu, showing pure names inside mobile menu only when open', async () => {
  const heartbeats = []

  await withDom(async (render) => {
    const props = (menuOpen) => ({
      collapsed: false,
      onToggleCollapsed() {},
      brand: { title: 'Trada' },
      nav: h('nav', null, '导航'),
      footer: h('span', null, '账户'),
      version: '1.0.0',
      appSwitchOptions: [],
      mobile: { menuOpen, onToggleMenu() {}, menu: null },
      onlinePresence: {
        enabled: true,
        heartbeatIntervalMs: 60_000,
        refreshMinGapMs: 60_000,
        heartbeat: async (clientId) => {
          heartbeats.push(clientId)
          return {
            status: 'ok',
            snapshot: {
              onlineCount: 2,
              users: [
                { id: 'u-1', name: '张三' },
                { id: 'u-2', name: '李四' },
              ],
            },
          }
        },
      },
    })

    // Closed mobile menu: heartbeat still runs, desktop node exists, mobile menu is closed
    await render(h(AppShell, props(false), '主内容'))
    assert.equal(heartbeats.length, 1)
    assert.equal(document.querySelector('.mobile-menu__online'), null)
    assert.ok(document.querySelector('.trada-online-presence__handle'))

    // Open mobile menu: online names appear inside .mobile-menu with no duplicate heartbeat
    await render(h(AppShell, props(true), '主内容'))
    assert.equal(heartbeats.length, 1)
    const mobileOnline = document.querySelector('.mobile-menu .mobile-menu__online')
    assert.ok(mobileOnline)
    const mobileNames = Array.from(mobileOnline.querySelectorAll('.mobile-menu__online-item')).map((el) => el.textContent)
    assert.deepEqual(mobileNames, ['张三', '李四'])
  })
})

test('OnlinePresenceHandle hides cleanly on unauthorized response inside AppShell', async () => {
  await withDom(async (render) => {
    await render(h(AppShell, {
      collapsed: false,
      onToggleCollapsed() {},
      brand: { title: 'Trada' },
      nav: h('nav', null, '导航'),
      footer: h('span', null, '账户'),
      version: '1.0.0',
      appSwitchOptions: [],
      mobile: { menuOpen: true, onToggleMenu() {}, menu: null },
      onlinePresence: {
        enabled: true,
        heartbeat: async () => ({ status: 'unauthorized' }),
      },
    }, '主内容'))

    assert.equal(document.querySelector('.trada-online-presence'), null)
    assert.equal(document.querySelector('.mobile-menu__online'), null)
  })
})

test('shared shell CSS keeps the desktop bar flush at top, hides floating presence on mobile and print, and styles mobile menu online list', () => {
  const shellCss = readCssBundle(new URL('../src/styles/shell.css', import.meta.url))
  const rules = collectCssRules(shellCss)

  const baseRule = rules.find((rule) => splitSelectorList(rule.selector).includes('.trada-online-presence') && rule.atRules.length === 0)
  assert.ok(baseRule, 'missing base .trada-online-presence rule')
  assert.match(baseRule.body, /position\s*:\s*fixed/)

  const barRule = rules.find((rule) => splitSelectorList(rule.selector).includes('.trada-online-presence__bar') && rule.atRules.length === 0)
  assert.ok(barRule, 'missing .trada-online-presence__bar rule')
  assert.match(barRule.body, /height\s*:\s*4px/)

  const mobileRule = rules.find((rule) =>
    splitSelectorList(rule.selector).includes('.trada-online-presence') &&
    rule.atRules.some((at) => at.includes('max-width: 1023px')),
  )
  assert.ok(mobileRule, 'missing mobile .trada-online-presence rule')
  assert.match(mobileRule.body, /display\s*:\s*none/)

  const mobileMenuOnlineRule = rules.find((rule) =>
    splitSelectorList(rule.selector).includes('.mobile-menu__online') &&
    rule.atRules.some((at) => at.includes('max-width: 1023px')),
  )
  assert.ok(mobileMenuOnlineRule, 'missing mobile .mobile-menu__online rule')

  const printRule = rules.find((rule) =>
    splitSelectorList(rule.selector).includes('.trada-online-presence') &&
    rule.atRules.some((at) => at.includes('print')),
  )
  assert.ok(printRule, 'missing @media print .trada-online-presence rule')
  assert.match(printRule.body, /display\s*:\s*none/)
})
