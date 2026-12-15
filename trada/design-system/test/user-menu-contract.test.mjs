import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test, { beforeEach, afterEach } from 'node:test'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { JSDOM } from 'jsdom'
import { tsImport } from 'tsx/esm/api'
import { collectCssRules, splitSelectorList } from './css-test-utils.mjs'

const { SidebarChromeContext, SidebarUserMenu, SidebarUserMenuAction } = await tsImport('../src/userMenu.tsx', import.meta.url)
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

test('legacy identity appears in trigger without duplicating inside the open menu', async () => {
  await act(async () => root.render(h(SidebarUserMenu, { identity: h('strong', null, '验收用户') },
    h(SidebarUserMenuAction, { label: '退出登录', icon: null }))))
  const trigger = document.querySelector('[aria-label="用户菜单"]')
  assert.equal(trigger.textContent, '验收用户')
  assert.equal(trigger.querySelector('.sidebar-user-menu__chevron'), null)
  await act(async () => trigger.click())
  const menu = document.querySelector('[role="menu"]')
  assert.ok(menu)
  assert.doesNotMatch(menu.textContent, /验收用户/)
  assert.equal(document.querySelector('[role="menuitem"]').textContent, '退出登录')
})

test('structured identity keeps trigger single-line with tooltip and renders full identity card inside popover', async () => {
  await act(async () => root.render(h(SidebarUserMenu, {
    userIdentity: { displayName: '验收用户', role: '普通用户', username: 'sample', note: '制单审核' },
  }, h(SidebarUserMenuAction, { label: '退出登录', icon: null }))))
  const trigger = document.querySelector('[aria-label="用户菜单"]')
  assert.equal(trigger.textContent, '验收用户')
  assert.equal(trigger.getAttribute('title'), '验收用户 · 普通用户 · 备注：制单审核')
  assert.equal(trigger.querySelector('.sidebar-user-menu__avatar')?.getAttribute('data-initial'), '验')
  assert.equal(trigger.querySelector('.sidebar-user-menu__metadata'), null)

  await act(async () => trigger.click())
  const menu = document.querySelector('[role="menu"]')
  assert.ok(menu)
  const header = menu.querySelector('.sidebar-user-menu__header')
  assert.ok(header)
  assert.equal(header.querySelector('.sidebar-user-menu__header-name')?.textContent, '验收用户')
  assert.equal(header.querySelector('.sidebar-user-menu__username')?.textContent, 'sample')
  assert.equal(header.querySelector('.sidebar-user-menu__role')?.textContent, '普通用户')
  assert.equal(header.querySelector('.sidebar-user-menu__remark')?.textContent, '备注：制单审核')
  assert.equal(document.querySelector('[role="menuitem"]').textContent, '退出登录')
})

test('structured identity suppresses a duplicate role remark without hiding a meaningful note', async () => {
  for (const note of [' 管理员 ', '管理员', '']) {
    await act(async () => root.render(h(SidebarUserMenu, {
      userIdentity: { displayName: '验收用户', role: '管理员', note },
    }, h(SidebarUserMenuAction, { label: '退出登录', icon: null }))))
    const trigger = document.querySelector('[aria-label="用户菜单"]')
    assert.equal(trigger.getAttribute('title'), '验收用户 · 管理员')
    await act(async () => trigger.click())
    const menu = document.querySelector('[role="menu"]')
    assert.equal(menu.querySelector('.sidebar-user-menu__role')?.textContent, '管理员')
    assert.equal(menu.querySelector('.sidebar-user-menu__remark'), null)
    await act(async () => trigger.click())
  }
})

test('structured identity suppresses username when it duplicates displayName', async () => {
  for (const [displayName, username] of [['junyu', 'junyu'], ['Junyu', ' junyu '], ['管理员', '管理员']]) {
    await act(async () => root.render(h(SidebarUserMenu, {
      userIdentity: { displayName, username, role: '管理员' },
    }, h(SidebarUserMenuAction, { label: '退出登录', icon: null }))))
    const trigger = document.querySelector('[aria-label="用户菜单"]')
    await act(async () => trigger.click())
    const menu = document.querySelector('[role="menu"]')
    assert.equal(menu.querySelector('.sidebar-user-menu__username'), null)
    assert.equal(menu.querySelector('.sidebar-user-menu__header-name')?.textContent, displayName)
    assert.equal(menu.querySelector('.sidebar-user-menu__role')?.textContent, '管理员')
    await act(async () => trigger.click())
  }
})

test('SidebarChromeContext forwards version footer, local dev badge, and update indicator to user menu', async () => {
  let openedUpdate = 0
  await act(async () => root.render(
    h(SidebarChromeContext.Provider, {
      value: {
        collapsed: false,
        versionLabel: 'v1.91.30',
        versionTitle: 'abc1234，2026-12-15，本地开发，尚未发布',
        isLocalDev: true,
        nextUpdateLabel: '',
        onOpenUpdate: () => { openedUpdate += 1 },
      },
    }, h(SidebarUserMenu, {
      userIdentity: { displayName: '张俊宇', role: '系统管理员' },
    }, h(SidebarUserMenuAction, { label: '退出登录', icon: null }))),
  ))
  const trigger = document.querySelector('[aria-label="用户菜单"]')
  assert.equal(trigger.querySelector('.sidebar-user-menu__update-dot'), null)
  await act(async () => trigger.click())
  const version = document.querySelector('.sidebar-user-menu__version')
  assert.ok(version)
  assert.equal(version.getAttribute('aria-label'), '版本 v1.91.30')
  assert.equal(version.getAttribute('title'), 'abc1234，2026-12-15，本地开发，尚未发布')
  assert.match(version.textContent, /v1\.91\.30/)
  assert.match(version.textContent, /开发/)
  assert.equal(document.querySelector('.sidebar-user-menu__footer-update'), null)

  // With update available: avatar shows amber dot and popover footer exposes clickable update action.
  await act(async () => root.render(
    h(SidebarChromeContext.Provider, {
      value: {
        collapsed: false,
        versionLabel: 'v1.91.30',
        versionTitle: 'abc1234，2026-12-15',
        isLocalDev: false,
        nextUpdateLabel: 'v1.92.0',
        onOpenUpdate: () => { openedUpdate += 1 },
      },
    }, h(SidebarUserMenu, {
      userIdentity: { displayName: '张俊宇', role: '系统管理员' },
    }, h(SidebarUserMenuAction, { label: '退出登录', icon: null }))),
  ))
  assert.ok(trigger.querySelector('.sidebar-user-menu__update-dot'))
  const updateButton = document.querySelector('.sidebar-user-menu__footer-update')
  assert.ok(updateButton)
  assert.match(updateButton.textContent, /有更新/)
  await act(async () => updateButton.click())
  assert.equal(openedUpdate, 1)
})

test('trigger identity stays single-line truncated while popover metadata wraps cleanly without stacking duplicate footer chrome', () => {
  const css = readFileSync(new URL('../src/styles/shell.css', import.meta.url), 'utf8')
  const rules = collectCssRules(css)
  const ruleFor = selector => rules.find(rule => splitSelectorList(rule.selector).includes(selector))?.body ?? ''
  const identityRule = ruleFor('.sidebar-user-menu__identity')
  assert.match(identityRule, /min-width:\s*0/)
  assert.match(identityRule, /overflow:\s*hidden/)
  assert.match(identityRule, /text-overflow:\s*ellipsis/)
  assert.match(identityRule, /white-space:\s*nowrap/)
  const strongRule = ruleFor('.sidebar-user-menu__identity > strong')
  assert.match(strongRule, /overflow:\s*hidden/)
  assert.match(strongRule, /text-overflow:\s*ellipsis/)
  assert.match(strongRule, /white-space:\s*nowrap/)
  const metadataRule = ruleFor('.sidebar-user-menu__metadata')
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
