import assert from 'node:assert/strict'
import test, { beforeEach, afterEach } from 'node:test'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { JSDOM } from 'jsdom'
import { tsImport } from 'tsx/esm/api'

const { ThemeProvider, ThemeSelector, THEME_PRESETS, THEME_STATUS_BAR_COLORS, getThemeStatusBarColor, SidebarUserMenu, SidebarUserMenuAction } = await tsImport('./fixtures/theme-harness.tsx', import.meta.url)
const h = React.createElement
let dom, root
beforeEach(() => {
  dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost', pretendToBeVisual: true })
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  for (const name of ['window', 'document', 'HTMLElement', 'Element', 'Node', 'KeyboardEvent']) globalThis[name] = name === 'window' ? dom.window : dom.window[name]
  window.matchMedia = () => ({ matches: true })
  root = createRoot(document.getElementById('root'))
})
afterEach(async () => { await act(async () => root.unmount()); assert.equal(document.documentElement.dataset.theme, 'turquoise'); assert.equal(document.documentElement.dataset.themeScheme, undefined); dom.window.close() })

test('appearance is controlled independently from account brand and cleans up without persistence', async () => {
  await act(async () => root.render(h(ThemeProvider, { theme: 'indigo', scheme: 'dark', onThemeChange() {} }, h(ThemeSelector))))
  assert.equal(document.documentElement.dataset.theme, 'indigo')
  assert.equal(document.documentElement.dataset.themeScheme, 'dark')
  assert.equal(document.querySelectorAll('[role="menuitemradio"]').length, 4)
  await act(async () => root.render(h(ThemeProvider, { theme: 'indigo', onThemeChange() {} }, h(ThemeSelector))))
  assert.equal(document.documentElement.dataset.themeScheme, 'light')
  assert.equal(window.localStorage.length, 0)
})

test('controlled preset choices apply only their input theme and notify without local persistence', async () => {
  const requests = []
  for (const { id } of THEME_PRESETS) {
    await act(async () => root.render(h(ThemeProvider, { theme: id, onThemeChange: value => requests.push(value) }, h(ThemeSelector))))
    assert.equal(document.documentElement.dataset.theme, id)
    assert.equal(document.querySelectorAll('[role="menuitemradio"]').length, 4)
    assert.equal(document.querySelectorAll('[aria-checked="true"]').length, 1)
    await act(async () => document.querySelector('[role="menuitemradio"]').click())
    assert.equal(document.documentElement.dataset.theme, id, 'the parent, not the selector, commits changes')
    assert.equal(window.localStorage.length, 0)
  }
  assert.deepEqual(requests, ['turquoise', 'turquoise', 'turquoise', 'turquoise'])
})

test('preview choices are disabled and errors retain a retry action', async () => {
  let changes = 0, retries = 0
  await act(async () => root.render(h(ThemeProvider, { theme: 'turquoise', readOnly: true, onThemeChange: () => changes++ }, h(ThemeSelector))))
  for (const button of document.querySelectorAll('[role="menuitemradio"]')) {
    assert.equal(button.disabled, true)
    await act(async () => button.click())
  }
  assert.equal(changes, 0)
  await act(async () => root.render(h(ThemeProvider, { theme: 'indigo', error: '保存失败', onRetry: () => retries++, onThemeChange: () => changes++ }, h(ThemeSelector))))
  assert.equal(document.querySelector('[role="alert"]').textContent, '保存失败')
  await act(async () => document.querySelector('[role="menuitem"]').click())
  assert.equal(retries, 1)
})

test('mobile theme menu owns arrow navigation and emits selection to its existing disclosure', async () => {
  let closed = 0
  await act(async () => root.render(h(ThemeProvider, { theme: 'turquoise', onThemeChange: () => undefined }, h(ThemeSelector, { onSelect: () => closed++ }))))
  const buttons = [...document.querySelectorAll('[role="menuitemradio"]')]
  buttons[0].focus()
  await act(async () => buttons[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true })))
  assert.equal(document.activeElement.textContent, '靛蓝')
  await act(async () => buttons[1].dispatchEvent(new KeyboardEvent('keydown', { key: 'End', bubbles: true })))
  assert.equal(document.activeElement.textContent, '石墨')
  await act(async () => buttons[3].click())
  assert.equal(closed, 1)
})

test('desktop theme choices precede product and logout actions, close and restore keyboard focus', async () => {
  const choices = []
  await act(async () => root.render(h(ThemeProvider, { theme: 'turquoise', onThemeChange: value => choices.push(value), saving: true },
    h(SidebarUserMenu, { userIdentity: { displayName: '用户', role: '普通用户' }, productActions: h(SidebarUserMenuAction, { label: '个人设置', icon: null }) },
      h(SidebarUserMenuAction, { label: '退出登录', icon: null })))))
  const trigger = document.querySelector('[aria-label="用户菜单"]')
  trigger.focus()
  await act(async () => trigger.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })))
  const menu = document.querySelector('[role="menu"]')
  const choicesInMenu = [...menu.querySelectorAll('[role="menuitemradio"], [role="menuitem"]')]
  assert.deepEqual(choicesInMenu.map(node => node.textContent), ['松石绿', '靛蓝', '赭石', '石墨', '个人设置', '退出登录'])
  choicesInMenu[0].focus()
  await act(async () => choicesInMenu[0].dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })))
  assert.equal(document.activeElement.textContent, '靛蓝')
  await act(async () => choicesInMenu[1].click())
  assert.deepEqual(choices, ['indigo'])
  assert.equal(trigger.getAttribute('aria-expanded'), 'false')
  assert.equal(document.activeElement.getAttribute('aria-label'), '用户菜单')
})

test('ThemeProvider synchronizes meta[name="theme-color"] across all 4 brand presets and light/dark schemes', async () => {
  for (const scheme of ['light', 'dark']) {
    for (const { id } of THEME_PRESETS) {
      await act(async () => root.render(h(ThemeProvider, { theme: id, scheme, onThemeChange() {} }, h('div'))))
      const meta = document.head.querySelector('meta[name="theme-color"]')
      assert.ok(meta, 'ThemeProvider must create or update meta[name="theme-color"]')
      assert.equal(meta.content, THEME_STATUS_BAR_COLORS[scheme][id])
      assert.equal(meta.content, getThemeStatusBarColor(id, scheme))
    }
  }
  await act(async () => root.render(h('div')))
  assert.equal(document.head.querySelector('meta[name="theme-color"]').content, '#15241f')
})
