import assert from 'node:assert/strict'
import test, { beforeEach, afterEach } from 'node:test'
import React, { act, useState } from 'react'
import { JSDOM } from 'jsdom'
import { tsImport } from 'tsx/esm/api'
const initialDom = new JSDOM('<!doctype html><div></div>')
globalThis.window = initialDom.window
globalThis.document = initialDom.window.document
const { createRoot } = await import('react-dom/client')
const { SearchField } = await tsImport('../src/form.tsx', import.meta.url)
const h = React.createElement
let dom, root, changes, submissions
beforeEach(() => {
  dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true })
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  for (const name of ['window', 'document', 'HTMLElement', 'Element', 'Node']) globalThis[name] = name === 'window' ? dom.window : dom.window[name]
  root = createRoot(document.getElementById('root')); changes = []; submissions = 0
})
afterEach(async () => { await act(async () => root.unmount()); dom.window.close() })
function Example({ initial = 'QA 集团', disabled = false, clearable = true, controlled = true } = {}) {
  const [value, setValue] = useState(initial)
  return h('form', { onSubmit: event => { event.preventDefault(); submissions++ } },
    h(SearchField, { ariaLabel: '搜索资料', value, disabled, clearable, onValueChange: next => { changes.push(next); if (controlled) setValue(next) } }))
}
const clear = () => document.querySelector('[aria-label="清除搜索资料"]')
const input = () => document.querySelector('input[type="search"]')
const render = async (props) => { await act(async () => root.render(h(Example, props))) }

test('clearing the controlled search emits one empty query and restores input focus without submitting', async () => {
  await render()
  assert.ok(clear(), 'A visible, named clear action is available for a nonempty query')
  assert.equal(clear().type, 'button')
  assert.equal(clear().closest('label'), null, 'the action must not become a second labelable control in an input label')
  await act(async () => { clear().focus(); clear().click() })
  assert.deepEqual(changes, [''])
  assert.equal(input().value, '')
  assert.equal(document.activeElement, input())
  assert.equal(clear(), null)
  assert.equal(submissions, 0)
})

test('clear keeps App query authority and does not fabricate a value update', async () => {
  await render({ controlled: false, initial: '0' })
  await act(async () => clear().click())
  assert.deepEqual(changes, [''])
  assert.equal(input().value, '0')
  assert.ok(clear())
})

test('empty, disabled and legacy searches do not expose an active clear action', async () => {
  await render({ disabled: true })
  assert.ok(clear()?.disabled || !clear())
  if (clear()) await act(async () => clear().click())
  assert.deepEqual(changes, [])
  await act(async () => root.render(h(Example, { key: 'empty', initial: '' })))
  assert.equal(clear(), null)
  await act(async () => root.render(h(Example, { key: 'legacy', clearable: false })))
  assert.equal(clear(), null)
  assert.equal(input().value, 'QA 集团')
})
