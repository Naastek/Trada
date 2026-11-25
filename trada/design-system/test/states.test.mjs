import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { JSDOM } from 'jsdom'
import { tsImport } from 'tsx/esm/api'

const { LoadingState, EmptyState, ErrorState, SuccessState, PermissionGate, StatusBadge } = await tsImport('../src/states.tsx', import.meta.url)
const h = React.createElement
const render = (element) => new JSDOM(renderToStaticMarkup(element)).window.document

test('shared states render their content and accessibility semantics', () => {
  const doc = render(h('div', null,
    h(LoadingState, { message: 'Loading' }),
    h(EmptyState, { title: 'Empty', message: 'No items', action: h('button', null, 'Add') }),
    h(ErrorState, { message: 'Failed' }), h(SuccessState, { message: 'Saved' })))
  assert.equal(doc.querySelector('.loading-state[aria-live="polite"]').textContent, 'Loading')
  assert.equal(doc.querySelector('.empty-state').textContent, 'EmptyNo itemsAdd')
  assert.equal(doc.querySelector('.error-message[role="alert"]').textContent, 'Failed')
  assert.equal(doc.querySelector('.success-message[aria-live="polite"]').textContent, 'Saved')
})

test('PermissionGate renders only the permitted branch', () => {
  for (const allowed of [true, false]) {
    const doc = render(h(PermissionGate, { allowed, fallback: h('span', null, 'Denied') }, h('span', null, 'Allowed')))
    assert.equal(doc.body.textContent, allowed ? 'Allowed' : 'Denied')
  }
  assert.equal(render(h(PermissionGate, { allowed: false }, 'Allowed')).body.textContent, '')
})

test('StatusBadge renders semantic tones and preserves custom classes', () => {
  for (const tone of ['neutral', 'info', 'ok', 'warning', 'danger']) {
    const doc = render(h(StatusBadge, { tone, className: 'extra' }, `Label-${tone}`))
    const badge = doc.querySelector(`.trada-status-badge.trada-status-badge--${tone}.extra`)
    assert.ok(badge, `expected badge for tone ${tone}`)
    assert.equal(badge.getAttribute('data-tone'), tone)
    assert.equal(badge.textContent, `Label-${tone}`)
  }
})

test('states public package entry resolves to its implementation', () => {
  const entry = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).exports['./states']
  assert.deepEqual(entry, { types: './src/states.tsx', default: './src/states.tsx' })
})
