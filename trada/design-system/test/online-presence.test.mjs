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

test('OnlinePresenceHandle sends active heartbeat, shows count and names on click/escape, and sends leave on unmount', async () => {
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

    const handle = document.querySelector('.trada-online-presence__handle')
    assert.ok(handle)
    assert.equal(handle.textContent, '2 人在线')
    assert.equal(document.querySelector('.trada-online-presence__panel'), null)

    // Tap/click opens the panel with online count and names only
    await act(async () => {
      handle.click()
    })
    const panel = document.querySelector('.trada-online-presence__panel')
    assert.ok(panel)
    const names = Array.from(panel.querySelectorAll('.trada-online-presence__item-name')).map((el) => el.textContent)
    assert.deepEqual(names, ['张三', '李四'])

    // Pressing Escape closes the panel
    await act(async () => {
      document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    assert.equal(document.querySelector('.trada-online-presence__panel'), null)

    // pagehide sends leave with the same clientId (while React StrictMode unmount does not)
    await act(async () => {
      window.dispatchEvent(new window.Event('pagehide'))
    })
  })

  assert.deepEqual(leaves, [heartbeats[0]])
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
      mobile: { menuOpen: false, onToggleMenu() {}, menu: null },
      onlinePresence: {
        enabled: true,
        heartbeat: async () => ({ status: 'unauthorized' }),
      },
    }, '主内容'))

    assert.equal(document.querySelector('.trada-online-presence'), null)
  })
})

test('shared shell CSS keeps the online presence handle fixed without pushing layout and hides it on print', () => {
  const shellCss = readCssBundle(new URL('../src/styles/shell.css', import.meta.url))
  const rules = collectCssRules(shellCss)
  const baseRule = rules.find((rule) => splitSelectorList(rule.selector).includes('.trada-online-presence') && rule.atRules.length === 0)
  assert.ok(baseRule, 'missing base .trada-online-presence rule')
  assert.match(baseRule.body, /position\s*:\s*fixed/)

  const mobileRule = rules.find((rule) =>
    splitSelectorList(rule.selector).includes('.trada-online-presence') &&
    rule.atRules.some((at) => at.includes('max-width: 1023px')),
  )
  assert.ok(mobileRule, 'missing mobile .trada-online-presence rule')

  const printRule = rules.find((rule) =>
    splitSelectorList(rule.selector).includes('.trada-online-presence') &&
    rule.atRules.some((at) => at.includes('print')),
  )
  assert.ok(printRule, 'missing @media print .trada-online-presence rule')
  assert.match(printRule.body, /display\s*:\s*none/)
})
