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
const { AppShell, DEFAULT_ONLINE_PRESENCE_IDLE_THRESHOLD_MS } = await tsImport('../src/shell.tsx', import.meta.url)
const { AccessDeniedScreen } = await tsImport('../src/authScreens.tsx', import.meta.url)
const { formatExactLastOnlineTime, formatLastOnlineTime, parseOnlinePresenceSnapshot } = await tsImport('../../foundation/shared/src/onlinePresence.ts', import.meta.url)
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

function makeSnapshot() {
  const now = Date.now()
  return {
    onlineCount: 2,
    users: [
      { id: 'u-1', name: '张三' },
      { id: 'u-2', name: '李四' },
    ],
    recentOfflineUsers: [
      { id: 'u-3', name: '王五', lastOnlineAt: new Date(now - 5 * 60_000).toISOString() },
      { id: 'u-4', name: '赵六', lastOnlineAt: new Date(now - 2 * 3_600_000).toISOString() },
      { id: 'u-5', name: '钱七', lastOnlineAt: new Date(now - 2 * 86_400_000).toISOString() },
    ],
  }
}

test('AppShell splits desktop sidebar bottom row into pure version (left) and online count trigger (right), expanding right with recent offline users and zero top-bar handle', async () => {
  const heartbeats = []
  const leaves = []
  const snapshot = makeSnapshot()

  await withDom(async (render, window) => {
    const props = (collapsed, menuOpen = false) => ({
      collapsed,
      onToggleCollapsed() {},
      brand: { title: 'Trada' },
      nav: h('nav', null, '导航'),
      footer: h('span', null, '账户'),
      version: '1.2.3',
      appSwitchOptions: [],
      mobile: { menuOpen, onToggleMenu() {}, menu: null },
      onlinePresence: {
        enabled: true,
        heartbeatIntervalMs: 60_000,
        refreshMinGapMs: 60_000,
        hoverCloseDelayMs: 50,
        heartbeat: async (clientId) => {
          heartbeats.push(clientId)
          return { status: 'ok', snapshot }
        },
        leave: (clientId) => {
          leaves.push(clientId)
        },
      },
    })

    // Expanded desktop: two-column row — pure version on left, independent green dot + count trigger on right
    await render(h(AppShell, props(false), '主内容'))
    assert.equal(heartbeats.length, 1)
    assert.equal(document.querySelector('.trada-online-presence__handle'), null)
    const rowEl = document.querySelector('.sidebar-version-row')
    assert.ok(rowEl)
    const versionEl = rowEl.querySelector('.sidebar-version')
    assert.ok(versionEl)
    assert.equal(versionEl.querySelector('.sidebar-online-trigger__dot'), null)
    const onlineTrigger = rowEl.querySelector('.sidebar-online-trigger')
    assert.ok(onlineTrigger)
    assert.ok(onlineTrigger.querySelector('.sidebar-online-trigger__dot'))
    assert.equal(onlineTrigger.querySelector('.sidebar-online-trigger__count')?.textContent, '2')
    assert.equal(onlineTrigger.getAttribute('aria-label'), '当前在线 2 人')
    assert.equal(document.querySelector('.trada-online-presence__panel'), null)

    // Hovering pure version column does NOT open the presence popover
    await act(async () => {
      const event = new window.Event('pointerover', { bubbles: true })
      Object.defineProperty(event, 'pointerType', { value: 'mouse' })
      versionEl.dispatchEvent(event)
    })
    assert.equal(document.querySelector('.trada-online-presence__panel'), null, 'hovering version text must not open presence popover')

    // Mouse hover on right-column online trigger expands right-aligned popover with online + 3 recent offline users
    await act(async () => {
      const event = new window.Event('pointerover', { bubbles: true })
      Object.defineProperty(event, 'pointerType', { value: 'mouse' })
      onlineTrigger.dispatchEvent(event)
    })
    const panel = document.querySelector('.trada-online-presence__panel')
    assert.ok(panel, 'hovering right-column online trigger must open right-expanding presence popover')
    const onlineNames = Array.from(panel.querySelectorAll('.trada-online-presence__list .trada-online-presence__item-name')).map((el) => el.textContent)
    assert.deepEqual(onlineNames, ['张三', '李四'])
    const offlineNames = Array.from(panel.querySelectorAll('.trada-online-presence__offline-item .trada-online-presence__item-name')).map((el) => el.textContent)
    assert.deepEqual(offlineNames, ['王五', '赵六', '钱七'])
    const offlineTimes = Array.from(panel.querySelectorAll('.trada-online-presence__item-time')).map((el) => el.textContent)
    assert.deepEqual(offlineTimes, ['5分钟前', '2小时前', '2天前'])

    // Pressing Escape closes the popover
    await act(async () => {
      document.dispatchEvent(new window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    })
    await act(async () => new Promise((resolve) => setTimeout(resolve, 150)))
    assert.equal(document.querySelector('.trada-online-presence__panel'), null)

    // Collapsed desktop: version text hidden, minimal dot remains and opens the same popover
    await render(h(AppShell, props(true), '主内容'))
    assert.equal(document.querySelector('.sidebar-version'), null)
    assert.equal(document.querySelector('.sidebar-online-trigger'), null)
    const dotButton = document.querySelector('.sidebar-online-dot')
    assert.ok(dotButton)
    assert.equal(dotButton.getAttribute('aria-label'), '当前在线 2 人')
    await act(async () => {
      dotButton.click()
    })
    const collapsedPanel = document.querySelector('.trada-online-presence__panel')
    assert.ok(collapsedPanel)
    assert.equal(collapsedPanel.querySelectorAll('.trada-online-presence__offline-item').length, 3)

    // Mobile menu open: shows both online colleagues and recent 3 offline colleagues with no duplicate heartbeat
    await render(h(AppShell, props(false, true), '主内容'))
    assert.equal(heartbeats.length, 1)
    const mobileOnline = document.querySelector('.mobile-menu .mobile-menu__online')
    assert.ok(mobileOnline)
    assert.deepEqual(
      Array.from(mobileOnline.querySelectorAll('.mobile-menu__online-item')).map((el) => el.textContent),
      ['张三', '李四'],
    )
    assert.deepEqual(
      Array.from(mobileOnline.querySelectorAll('.mobile-menu__offline-name')).map((el) => el.textContent),
      ['王五', '赵六', '钱七'],
    )
    assert.deepEqual(
      Array.from(mobileOnline.querySelectorAll('.mobile-menu__offline-time')).map((el) => el.textContent),
      ['5分钟前', '2小时前', '2天前'],
    )

    // pagehide sends leave with the same clientId
    await act(async () => {
      window.dispatchEvent(new window.Event('pagehide'))
    })
  })

  assert.deepEqual(leaves, [heartbeats[0]])
})

test('AppShell hides online presence cleanly on unauthorized response', async () => {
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

    assert.equal(document.querySelector('.sidebar-online-trigger'), null)
    assert.equal(document.querySelector('.sidebar-online-dot'), null)
    assert.equal(document.querySelector('.mobile-menu__online'), null)
  })
})

test('parseOnlinePresenceSnapshot deduplicates offline users against online users and formatLastOnlineTime formats Chinese relative labels', () => {
  const now = Date.parse('2026-11-27T16:00:00.000Z')
  assert.equal(formatLastOnlineTime('2026-11-27T15:59:30.000Z', now), '刚刚')
  assert.equal(formatLastOnlineTime('2026-11-27T15:48:00.000Z', now), '12分钟前')
  assert.equal(formatLastOnlineTime('2026-11-27T13:00:00.000Z', now), '3小时前')
  assert.equal(formatLastOnlineTime('2026-11-25T16:00:00.000Z', now), '2天前')

  const parsed = parseOnlinePresenceSnapshot({
    onlineCount: 1,
    users: [{ id: 'u1', name: '张三' }],
    recentOfflineUsers: [
      { id: 'u1', name: '张三', lastOnlineAt: '2026-11-27T15:50:00.000Z' },
      { id: 'u2', name: '李四', lastOnlineAt: '2026-11-27T15:40:00.000Z' },
      { id: 'u3', name: '王五', lastOnlineAt: '2026-11-27T15:30:00.000Z' },
      { id: 'u4', name: '赵六', lastOnlineAt: '2026-11-27T15:20:00.000Z' },
      { id: 'u5', name: '钱七', lastOnlineAt: '2026-11-27T15:10:00.000Z' },
    ],
  })
  assert.deepEqual(parsed?.recentOfflineUsers?.map((u) => u.id), ['u2', 'u3', 'u4'])
})

test('shared shell CSS styles sidebar presence dot, right-expanding popover, mobile offline list, and hides popover on mobile and print', () => {
  const shellCss = readCssBundle(new URL('../src/styles/shell.css', import.meta.url))
  const rules = collectCssRules(shellCss)

  assert.equal(
    rules.find((rule) => splitSelectorList(rule.selector).includes('.trada-online-presence__handle')),
    undefined,
    'top-edge handle CSS must be removed',
  )
  assert.ok(rules.find((rule) => splitSelectorList(rule.selector).includes('.sidebar-version-row')))
  assert.ok(rules.find((rule) => splitSelectorList(rule.selector).includes('.sidebar-online-trigger')))
  assert.ok(rules.find((rule) => splitSelectorList(rule.selector).includes('.sidebar-online-dot')))
  assert.ok(rules.find((rule) => splitSelectorList(rule.selector).includes('.trada-online-presence__popover') && rule.atRules.length === 0))

  const mobilePopoverRule = rules.find((rule) =>
    splitSelectorList(rule.selector).includes('.trada-online-presence__popover') &&
    rule.atRules.some((at) => at.includes('max-width: 1023px')),
  )
  assert.ok(mobilePopoverRule, 'missing mobile .trada-online-presence__popover rule')
  assert.match(mobilePopoverRule.body, /display\s*:\s*none/)

  const mobileOfflineRule = rules.find((rule) =>
    splitSelectorList(rule.selector).includes('.mobile-menu__offline') &&
    rule.atRules.some((at) => at.includes('max-width: 1023px')),
  )
  assert.ok(mobileOfflineRule, 'missing mobile .mobile-menu__offline rule')

  const printRule = rules.find((rule) =>
    splitSelectorList(rule.selector).includes('.trada-online-presence__popover') &&
    rule.atRules.some((at) => at.includes('print')),
  )
  assert.ok(printRule, 'missing @media print .trada-online-presence__popover rule')
  assert.match(printRule.body, /display\s*:\s*none/)
})

test('online presence defaults to 15-minute visible idle threshold and stays enabled when currentAppKey is empty (Flow) and on AccessDeniedScreen', async () => {
  assert.equal(DEFAULT_ONLINE_PRESENCE_IDLE_THRESHOLD_MS, 15 * 60_000)
  assert.equal(formatExactLastOnlineTime('2026-12-10T16:30:00.000Z'), '2026-12-11 00:30')

  const flowHeartbeats = []
  const deniedHeartbeats = []
  const snapshot = makeSnapshot()

  await withDom(async (render) => {
    // AppShell with empty currentAppKey (e.g. Flow workflow page where every switch option has current: false)
    await render(h(AppShell, {
      collapsed: false,
      onToggleCollapsed() {},
      brand: { title: 'Flow', subtitle: '工作流' },
      nav: h('nav', null, 'Flow 导航'),
      footer: h('span', null, '账户'),
      version: '1.0.0',
      appSwitchOptions: [
        { key: 'pacta', label: 'Pacta', description: '合同履约', href: '/trada/pacta/', category: 'management', current: false },
      ],
      mobile: { menuOpen: false, onToggleMenu() {}, menu: null },
      onlinePresence: {
        enabled: true,
        heartbeatIntervalMs: 60_000,
        heartbeat: async (clientId) => {
          flowHeartbeats.push(clientId)
          return { status: 'ok', snapshot }
        },
      },
    }, '工作流'))

    assert.equal(flowHeartbeats.length, 1)
    assert.ok(document.querySelector('.sidebar-online-trigger'))

    // AccessDeniedScreen (403 unauthorized sub-app screen) also keeps online presence alive
    await render(h(AccessDeniedScreen, {
      eyebrow: 'Pacta',
      heading: '暂未开通访问权限',
      message: '请联系管理员开通权限',
      onlinePresence: {
        enabled: true,
        heartbeatIntervalMs: 60_000,
        heartbeat: async (clientId) => {
          deniedHeartbeats.push(clientId)
          return { status: 'ok', snapshot }
        },
      },
    }))

    assert.equal(deniedHeartbeats.length, 1)
  })
})
