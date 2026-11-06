import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import test, { beforeEach, afterEach } from 'node:test'
import React, { act, useState } from 'react'
import { JSDOM } from 'jsdom'
import { tsImport } from 'tsx/esm/api'
import { collectCssRules, splitSelectorList } from './css-test-utils.mjs'

registerHooks({ load(url, context, nextLoad) { return new URL(url).pathname.endsWith('.css') ? { format: 'module', source: '', shortCircuit: true } : nextLoad(url, context) } })
const initial = new JSDOM('<!doctype html>')
globalThis.window = initial.window; globalThis.document = initial.window.document
const { createRoot } = await import('react-dom/client')
const { RadioGroup } = await tsImport('../src/radio.tsx', import.meta.url)
const h = React.createElement
let dom, root, changes
beforeEach(() => {
  dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true })
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  for (const name of ['window', 'document', 'HTMLElement', 'Element', 'Node']) globalThis[name] = name === 'window' ? dom.window : dom.window[name]
  root = createRoot(document.getElementById('root')); changes = []
})
afterEach(async () => { await act(async () => root.unmount()); dom.window.close() })
function Example() {
  const [value, setValue] = useState('a')
  return h(RadioGroup, { ariaLabel: 'Choice', value, onChange: v => { changes.push(v); setValue(v) }, options: [
    { value: 'a', label: 'A' }, { value: 'b', label: 'B', disabled: true }, { value: 'c', label: 'C' },
  ] })
}
test('radio semantics, disabled choices and keyboard navigation', async () => {
  await act(async () => root.render(h(Example)))
  const group = document.querySelector('[role="radiogroup"][aria-label="Choice"]')
  assert.ok(group)
  const [a, b, c] = group.querySelectorAll('[role="radio"]')
  assert.equal(a.getAttribute('aria-checked'), 'true'); assert.equal(a.tabIndex, 0)
  assert.equal(b.getAttribute('aria-disabled'), 'true'); assert.equal(b.disabled, true); assert.equal(b.tabIndex, -1)
  const key = async (element, name) => act(async () => element.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: name, bubbles: true })))
  for (const name of ['ArrowRight', 'ArrowDown']) {
    await key(a, name); assert.equal(document.activeElement, c); assert.equal(c.getAttribute('aria-checked'), 'true')
    await key(c, 'Home'); assert.equal(document.activeElement, a)
  }
  for (const name of ['ArrowLeft', 'ArrowUp']) {
    await key(a, name); assert.equal(document.activeElement, c)
    await key(c, 'Home')
  }
  await key(a, 'End'); assert.equal(document.activeElement, c); assert.equal(c.tabIndex, 0)
  await act(async () => b.click()); assert.equal(changes.at(-1), 'c')
})
test('selected and disabled radio styles use shared palette tokens', async () => {
  const rules = collectCssRules(await readFile(new URL('../src/radio.css', import.meta.url), 'utf8'))
  const rule = selector => rules.find(r => splitSelectorList(r.selector).includes(selector))
  const checked = rule('.trada-radio-option--checked'); const disabled = rule('.trada-radio-option--disabled')
  assert.ok(checked && disabled)
  assert.ok(checked.body.includes('var(--color-brand)'))
  assert.ok(disabled.body.includes('var(--color-surface-muted)'))
})

test('radio public package entry resolves to its implementation', async () => {
  const entry = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8')).exports['./radio']
  assert.equal(entry.default, './src/radio.tsx')
})
