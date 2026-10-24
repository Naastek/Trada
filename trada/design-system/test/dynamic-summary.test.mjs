import assert from 'node:assert/strict'
import test, { beforeEach, afterEach } from 'node:test'
import React, { act } from 'react'
import { createRoot } from 'react-dom/client'
import { JSDOM } from 'jsdom'
import { tsImport } from 'tsx/esm/api'

const { DynamicSummary, SummaryPreferencesProvider } = await tsImport('../src/dynamicSummary.tsx', import.meta.url)
const { summaryPreferenceStorageKey, defaultSummaryPreferences } = await tsImport('../src/summaryModel.ts', import.meta.url)
const h = React.createElement
let dom, root
const metrics = [
  { id: 'late', label: '未来事项', value: 7, unit: '项', active: true, severity: 'info', dueAt: '2026-09-18' },
  { id: 'critical', label: '当前阻断', value: 2, unit: '项', severity: 'critical', active: true },
  { id: 'near', label: '近期预警', value: 3, unit: '项', severity: 'warning', dueAt: '2026-09-10' },
  { id: 'unknown', label: '证据状态', value: 999, unit: '吨', state: 'unknown', active: false },
  { id: 'normal', label: '当前记录', value: 24, unit: '条', severity: 'normal' },
  { id: 'zero', label: '正常周期', value: 0, unit: '项', active: false },
]

beforeEach(() => {
  dom = new JSDOM('<!doctype html><button id="outside">Outside</button><div id="root"></div>', { url: 'http://localhost', pretendToBeVisual: true })
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  for (const name of ['window', 'document', 'HTMLElement', 'HTMLButtonElement', 'HTMLInputElement', 'HTMLSelectElement', 'Element', 'Node', 'KeyboardEvent', 'MouseEvent', 'Event', 'CustomEvent', 'StorageEvent']) {
    globalThis[name] = name === 'window' ? dom.window : dom.window[name]
  }
  window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} })
  root = createRoot(document.getElementById('root'))
})
afterEach(async () => { await act(async () => root.unmount()); dom.window.close() })

async function render(items = metrics, { userId = 'actor-a', appId = 'example', pageKey = 'overview', ...props } = {}) {
  await act(async () => root.render(h(SummaryPreferencesProvider, { userId, appId },
    h(DynamicSummary, { preferenceKey: pageKey, title: '当前页面概览', items, ...props }))))
}
function displayedIds() { return [...document.querySelectorAll('[data-summary-id]')].map((node) => node.dataset.summaryId) }
function button(text, scope = document) { return [...scope.querySelectorAll('button')].find((element) => element.textContent.trim() === text || element.getAttribute('aria-label') === text) }
async function click(element) { assert.ok(element, 'expected control to exist'); await act(async () => element.click()) }
function dialog() { return document.querySelector('[role="dialog"][aria-modal="true"]') }

test('permanent card defaults to five ranked metrics; expand exposes zero values without fabricating unknown amounts', async () => {
  await render()
  assert.deepEqual(displayedIds(), ['critical', 'near', 'unknown', 'late', 'normal'])
  const unknown = document.querySelector('[data-summary-id="unknown"]')
  assert.match(unknown.textContent, /待确认/)
  assert.doesNotMatch(unknown.textContent, /999|吨/)
  assert.match(unknown.className, /--unknown/)
  assert.equal(document.querySelector('[role="group"]').getAttribute('aria-label'), '当前页面概览')
  await click(button('全部展开（6）'))
  assert.equal(displayedIds().length, 6)
  assert.match(document.querySelector('[data-summary-id="zero"]').textContent, /0项/)
  assert.equal(button('收起摘要').getAttribute('aria-expanded'), 'true')
})

test('null, undefined and invalid numbers are unknown; known zero remains an actual numeric value', async () => {
  await render([{ id: 'empty', label: '缺值', value: null }, { id: 'nan', label: '无效值', value: NaN }, { id: 'zero', label: '零值', value: 0 }])
  assert.equal(document.querySelector('[data-summary-id="empty"]').dataset.summaryState, 'unknown')
  assert.equal(document.querySelector('[data-summary-id="nan"]').dataset.summaryState, 'unknown')
  assert.equal(document.querySelector('[data-summary-id="zero"]').dataset.summaryState, 'ready')
  assert.match(document.querySelector('[data-summary-id="zero"]').textContent, /0/)
})

test('expand is available only when it can reveal more items, including details-only preferences', async () => {
  for (const count of [3, 5]) {
    await render(metrics.slice(0, count))
    assert.equal(displayedIds().length, count)
    assert.equal(Boolean(button(`全部展开（${count}）`)), false)
  }
  await render()
  await click(button('全部展开（6）'))
  assert.equal(displayedIds().length, 6)
  await click(button('收起摘要'))
  assert.equal(displayedIds().length, 5)

  const key = summaryPreferenceStorageKey('example', 'actor-a', 'overview')
  window.localStorage.setItem(key, JSON.stringify({ ...defaultSummaryPreferences(), detailOnlyIds: ['normal'] }))
  await act(async () => window.dispatchEvent(new window.StorageEvent('storage', { key })))
  await render(metrics.slice(0, 5))
  assert.equal(displayedIds().length, 4)
  await click(button('全部展开（5）'))
  assert.equal(displayedIds().includes('normal'), true)
})

test('focus freezes order but values and revoked items update immediately', async () => {
  const initial = metrics.map((item) => ({ ...item, onClick() {} }))
  await render(initial)
  const criticalButton = document.querySelector('[data-summary-id="critical"] button')
  await act(async () => criticalButton.focus())
  const update = initial.map((item) => item.id === 'late' ? { ...item, severity: 'critical', dueAt: '2026-09-08', value: 11 } : item)
  await render(update)
  assert.deepEqual(displayedIds(), ['critical', 'near', 'unknown', 'late', 'normal'])
  assert.match(document.querySelector('[data-summary-id="late"]').textContent, /11/)
  await render(update.filter((item) => item.id !== 'normal'))
  assert.equal(document.querySelector('[data-summary-id="normal"]'), null)
  await act(async () => document.getElementById('outside').focus())
  assert.equal(displayedIds()[0], 'late')
})

test('hover preserves targets and a new hidden critical event still has a visible attention disclosure', async () => {
  await render()
  const region = document.querySelector('.trada-dynamic-summary')
  await act(async () => region.dispatchEvent(new window.MouseEvent('pointerover', { bubbles: true })))
  await render([{ id: 'new', label: '新阻断', value: 1, severity: 'critical', dueAt: '2026-09-01' }, ...metrics])
  assert.equal(displayedIds().includes('new'), false)
  const notice = button('还有 1 项需要关注，展开查看')
  assert.ok(notice)
  await click(notice)
  assert.equal(displayedIds()[0], 'new')
})

test('preferences save only display metadata, restore on remount, and remain isolated by user/app/page', async () => {
  await render()
  await click(button('摘要设置'))
  await click(button('紧急事项自动靠前', dialog()))
  await click(button('下移未来事项', dialog()))
  await click(button('保存设置', dialog()))
  const key = summaryPreferenceStorageKey('example', 'actor-a', 'overview')
  const saved = JSON.parse(window.localStorage.getItem(key))
  assert.equal(saved.urgentFirst, false)
  assert.deepEqual(saved.order.slice(0, 2), ['critical', 'late'])
  const serialized = JSON.stringify(saved)
  assert.doesNotMatch(serialized, /999|24|当前阻断|未来事项/)
  await render(metrics, { userId: 'actor-b' })
  assert.equal(displayedIds()[0], 'critical')
  assert.equal(window.localStorage.getItem(summaryPreferenceStorageKey('example', 'actor-b', 'overview')), null)
  await render(metrics, { userId: 'actor-a' })
  await click(button('摘要设置'))
  assert.equal(button('紧急事项自动靠前', dialog()).getAttribute('aria-checked'), 'false')
  await render(metrics, { pageKey: 'another-page' })
  assert.equal(dialog(), null)
  await click(button('摘要设置'))
  assert.equal(button('紧急事项自动靠前', dialog()).getAttribute('aria-checked'), 'true')
})

test('settings support priority display and details-only with standard accessible selectors', async () => {
  const routine = metrics.map((item) => ({ ...item, severity: 'normal', state: 'ready', active: true }))
  await render(routine)
  await click(button('摘要设置'))
  const selector = button('选择当前记录展示方式', dialog())
  await click(selector)
  await click(button('优先展示'))
  await click(button('保存设置', dialog()))
  assert.equal(displayedIds()[0], 'normal')
  await click(button('摘要设置'))
  await click(button('选择当前记录展示方式', dialog()))
  await click(button('仅展开显示'))
  await click(button('保存设置', dialog()))
  assert.equal(displayedIds().includes('normal'), false)
  await click(button('全部展开（6）'))
  assert.equal(displayedIds().includes('normal'), true)
})

test('cancel does not save, storage failure is honest and leaves the editable draft open', async () => {
  await render()
  await click(button('摘要设置'))
  await click(button('紧急事项自动靠前', dialog()))
  await click(button('取消', dialog()))
  assert.equal(window.localStorage.length, 0)
  await click(button('摘要设置'))
  assert.equal(button('紧急事项自动靠前', dialog()).getAttribute('aria-checked'), 'true')
  window.Storage.prototype.setItem = () => { throw new Error('blocked') }
  await click(button('保存设置', dialog()))
  assert.match(dialog().textContent, /未能保存到本机/)
  assert.ok(button('保存设置', dialog()))
})

test('anonymous scopes never write persistent preferences and malformed storage cannot block the page', async () => {
  const key = summaryPreferenceStorageKey('example', 'actor-a', 'overview')
  window.localStorage.setItem(key, '{not-json')
  await render()
  assert.equal(displayedIds().length, 5)
  window.localStorage.clear()
  await render(metrics, { userId: null })
  await click(button('摘要设置'))
  await click(button('保存设置', dialog()))
  assert.equal(window.localStorage.length, 0)
  assert.match(document.querySelector('[role="status"]').textContent, /仅本次页面有效/)
})

test('another tab updates the matching preference scope without importing metric data', async () => {
  await render()
  const key = summaryPreferenceStorageKey('example', 'actor-a', 'overview')
  window.localStorage.setItem(key, JSON.stringify({ ...defaultSummaryPreferences(4), order: ['normal'] }))
  await act(async () => window.dispatchEvent(new window.StorageEvent('storage', { key })))
  assert.equal(displayedIds().length, 4)
})
