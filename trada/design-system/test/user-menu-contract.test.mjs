import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test, { beforeEach, afterEach } from 'node:test'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { JSDOM } from 'jsdom'
import { tsImport } from 'tsx/esm/api'
import { collectCssRules, splitSelectorList } from './css-test-utils.mjs'

const { SidebarUserMenu, SidebarUserMenuAction } = await tsImport('../src/userMenu.tsx', import.meta.url)
const h = React.createElement
let dom, root
beforeEach(() => {
  dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost', pretendToBeVisual: true })
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  for (const name of ['window', 'document', 'HTMLElement', 'Element', 'Node', 'KeyboardEvent']) globalThis[name] = name === 'window' ? dom.window : dom.window[name]
  window.matchMedia = () => ({ matches: true })
  root = createRoot(document.getElementById('root'))
})
afterEach(async () => { await act(async () => root.unmount()); dom.window.close() })

for (const structured of [false, true]) {
  test(`${structured ? 'structured' : 'legacy'} identity appears once when the action menu is open`, async () => {
    const identity = structured
      ? { userIdentity: { displayName: '验收用户', role: '普通用户', username: 'sample', note: '制单审核' } }
      : { identity: h('strong', null, '验收用户') }
    await act(async () => root.render(h(SidebarUserMenu, identity,
      h(SidebarUserMenuAction, { label: '退出登录', icon: null }))))
    const trigger = document.querySelector('[aria-label="用户菜单"]')
    assert.match(trigger.textContent, /验收用户/)
    if (structured) assert.match(trigger.textContent, /sample 普通用户 备注：制单审核/)
    await act(async () => trigger.click())
    const menu = document.querySelector('[role="menu"]')
    assert.ok(menu)
    assert.doesNotMatch(menu.textContent, /验收用户|普通用户|制单审核/)
    assert.equal(document.body.textContent.match(/验收用户/g)?.length, 1)
    assert.equal(document.querySelector('[role="menuitem"]').textContent, '退出登录')
  })
}

test('structured identity suppresses a duplicate role remark without hiding a meaningful note', async () => {
  for (const note of [' 管理员 ', '管理员', '']) {
    await act(async () => root.render(h(SidebarUserMenu, {
      userIdentity: { displayName: '验收用户', role: '管理员', note },
    }, h(SidebarUserMenuAction, { label: '退出登录', icon: null }))))
    const trigger = document.querySelector('[aria-label="用户菜单"]')
    assert.equal(trigger.textContent, '验收用户管理员')
  }
})

test('structured identity suppresses username when it duplicates displayName', async () => {
  for (const [displayName, username] of [['junyu', 'junyu'], ['Junyu', ' junyu '], ['管理员', '管理员']]) {
    await act(async () => root.render(h(SidebarUserMenu, {
      userIdentity: { displayName, username, role: '管理员' },
    }, h(SidebarUserMenuAction, { label: '退出登录', icon: null }))))
    const trigger = document.querySelector('[aria-label="用户菜单"]')
    assert.equal(trigger.querySelector('.sidebar-user-menu__username'), null)
    assert.equal(trigger.textContent, `${displayName}管理员`)
  }
})

test('identity text stays bounded and wraps metadata compactly without stacking duplicate footer chrome', () => {
  const css = readFileSync(new URL('../src/styles/shell.css', import.meta.url), 'utf8')
  const rules = collectCssRules(css)
  const ruleFor = selector => rules.find(rule => splitSelectorList(rule.selector).includes(selector))?.body ?? ''
  const identityRule = ruleFor('.sidebar-user-menu__identity')
  assert.match(identityRule, /grid-template-columns:\s*minmax\(0,\s*1fr\)/)
  assert.match(identityRule, /min-width:\s*0/)
  assert.match(identityRule, /max-width:\s*100%/)
  const metadataRule = ruleFor('.sidebar-user-menu__identity > .sidebar-user-menu__metadata')
  assert.match(metadataRule, /display:\s*flex/)
  assert.match(metadataRule, /flex-wrap:\s*wrap/)
  assert.match(metadataRule, /min-width:\s*0/)
  assert.match(metadataRule, /max-width:\s*100%/)
  for (const selector of ['.sidebar-user-menu__username', '.sidebar-user-menu__role', '.sidebar-user-menu__remark']) {
    const rule = ruleFor(selector)
    assert.match(rule, /min-width:\s*0/)
    assert.match(rule, /max-width:\s*100%/)
    assert.match(rule, /overflow-wrap:\s*anywhere/)
    assert.match(rule, /white-space:\s*normal/)
    assert.doesNotMatch(rule, /text-overflow:\s*ellipsis|overflow:\s*hidden/)
  }
  const footerRule = ruleFor('.sidebar-footer')
  assert.doesNotMatch(footerRule, /border-top\s*:/)
  assert.match(footerRule, /padding:\s*0/)
  const sidebarRule = ruleFor('.sidebar')
  assert.match(sidebarRule, /height:\s*100dvh/)
})
