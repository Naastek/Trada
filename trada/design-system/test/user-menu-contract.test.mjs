import assert from 'node:assert/strict'
import test, { beforeEach, afterEach } from 'node:test'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { JSDOM } from 'jsdom'
import { tsImport } from 'tsx/esm/api'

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
    if (structured) assert.match(trigger.textContent, /sample · 普通用户 · 备注：制单审核/)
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
