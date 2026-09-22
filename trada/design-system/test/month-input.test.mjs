import assert from 'node:assert/strict'
import test, { beforeEach, afterEach } from 'node:test'
import React, { act, useState } from 'react'
import { JSDOM } from 'jsdom'
import { tsImport } from 'tsx/esm/api'

// React detects input event support when react-dom first loads.
const initialDom = new JSDOM('<!doctype html><div></div>')
globalThis.window = initialDom.window
globalThis.document = initialDom.window.document
const { createRoot } = await import('react-dom/client')
const { Field } = await tsImport('../src/form.tsx', import.meta.url)
const { Modal } = await tsImport('../src/surfaces.tsx', import.meta.url)
const h = React.createElement
let dom, root, changes
beforeEach(() => {
  dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost', pretendToBeVisual: true })
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  for (const name of ['window', 'document', 'HTMLElement', 'Element', 'Node', 'KeyboardEvent']) globalThis[name] = name === 'window' ? dom.window : dom.window[name]
  window.matchMedia = () => ({ matches: true })
  changes = []
  root = createRoot(document.getElementById('root'))
})
afterEach(async () => { await act(async () => root.unmount()); dom.window.close() })

function Example({ disabled = false, readOnly = false, modal = false }) {
  const [value, setValue] = useState('2026-12')
  const fields = h(React.Fragment, null,
    h(Field, { label: '业务月份', type: 'month', value, disabled, readOnly, onChange: (next) => { changes.push(next); setValue(next) } }),
    h('button', { id: 'next' }, '保存'))
  return modal ? h(Modal, { open: true, title: '测试月份', onClose: () => {} }, fields) : fields
}
async function render(props = {}) { await act(async () => root.render(h(Example, props))) }
async function click(element) { await act(async () => element.click()) }
async function key(element, key, shiftKey = false) { await act(async () => element.dispatchEvent(new window.KeyboardEvent('keydown', { key, shiftKey, bubbles: true, cancelable: true }))) }
const input = () => document.querySelector('input')
const month = (iso) => document.querySelector(`[aria-label="选择 ${iso}"]`)

async function type(value) {
  await act(async () => {
    Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value').set.call(input(), value)
    input().dispatchEvent(new window.Event('input', { bubbles: true }))
  })
}

test('partial or invalid typed months stay local; complete months and clearing are committed', async () => {
  await render()
  for (const value of ['2026-1', '2026-13', '0000-01', 'invalid']) {
    await type(value)
    assert.equal(input().value, value)
    assert.deepEqual(changes, [])
  }
  await type('2027-01')
  await type('')
  assert.deepEqual(changes, ['2027-01', ''])
})

test('month fields use a shared 12-month calendar and keep month-only values', async () => {
  await render()
  assert.equal(input().type, 'text')
  await click(input())
  assert.equal(document.querySelectorAll('[data-month]').length, 12)
  await click(document.querySelector('[aria-label="下一年"]'))
  await click(month('2027-02'))
  assert.deepEqual(changes, ['2027-02'])
  assert.equal(input().value, '2027-02')
  assert.equal(document.activeElement, input())
  assert.equal(input().getAttribute('aria-expanded'), 'false')
})

test('keyboard movement crosses years without inventing a day and Escape restores focus', async () => {
  await render()
  await key(input(), 'ArrowDown')
  assert.equal(document.activeElement, month('2026-12'))
  await key(document.activeElement, 'ArrowRight')
  assert.equal(document.activeElement, month('2027-01'))
  await key(document.activeElement, 'PageUp')
  assert.equal(document.activeElement, month('2026-01'))
  await key(document.activeElement, 'End')
  assert.equal(document.activeElement, month('2026-12'))
  await key(document.activeElement, 'Escape')
  assert.equal(document.activeElement, input())
  assert.deepEqual(changes, [])
})

test('month picker closes when disabled or read-only and rejects selection', async () => {
  await render()
  await click(input())
  await render({ disabled: true })
  assert.equal(document.querySelector('[data-month]'), null)
  await render({ readOnly: true })
  await click(input())
  await key(input(), 'ArrowDown')
  assert.equal(document.querySelector('[data-month]'), null)
  assert.deepEqual(changes, [])
})

test('Tab leaves the month calendar for the next control inside its Modal', async () => {
  await render({ modal: true })
  await key(input(), 'ArrowDown')
  await key(document.activeElement, 'Tab')
  assert.equal(document.activeElement.id, 'next')
  assert.equal(input().getAttribute('aria-expanded'), 'false')
  assert.ok(document.querySelector('[aria-modal="true"]'))
})
