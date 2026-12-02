import assert from 'node:assert/strict'
import test from 'node:test'
import { readFileSync } from 'node:fs'
import React from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { JSDOM } from 'jsdom'
import { tsImport } from 'tsx/esm/api'

const { LoadingState, EmptyState, ErrorState, SuccessState, PermissionGate, StatusBadge, MicroStatus, InlineStatus } = await tsImport('../src/states.tsx', import.meta.url)
const h = React.createElement
const render = (element) => new JSDOM(renderToStaticMarkup(element)).window.document

test('shared states render their content and accessibility semantics', () => {
  const doc = render(h('div', null,
    h(LoadingState, { message: 'Loading' }),
    h(EmptyState, { title: 'Empty', message: 'No items', action: h('button', null, 'Add') }),
    h(ErrorState, { message: 'Failed' }), h(SuccessState, { message: 'Saved' })))
  assert.equal(doc.querySelector('.loading-state[aria-live="polite"]').textContent, 'Loading')
  assert.equal(doc.querySelector('.loading-state[role="status"]').getAttribute('data-variant'), 'block')
  assert.equal(doc.querySelector('.loading-state[role="status"]').getAttribute('data-delay'), '200')
  assert.ok(doc.querySelector('.loading-state .loading-state__spinner'))
  assert.equal(doc.querySelector('.empty-state').textContent, 'EmptyNo itemsAdd')
  assert.equal(doc.querySelector('.error-message[role="alert"]').textContent, 'Failed')
  assert.equal(doc.querySelector('.success-message[aria-live="polite"]').textContent, 'Saved')
})

test('LoadingState supports page skeleton/inline variants and anti-flash delay overrides', () => {
  const pageDoc = render(h(LoadingState, { variant: 'page', message: 'Loading page' }))
  const pageEl = pageDoc.querySelector('.loading-state.loading-state--page.trada-page-skeleton.loading-state--immediate')
  assert.ok(pageEl)
  assert.equal(pageEl.getAttribute('data-variant'), 'page')
  assert.equal(pageEl.getAttribute('data-delay'), '0')
  assert.equal(pageEl.getAttribute('data-skeleton'), 'true')
  assert.ok(pageEl.querySelector('.trada-page-skeleton__toolbar'))
  assert.ok(pageEl.querySelector('.trada-page-skeleton__summary'))
  assert.ok(pageEl.querySelector('.trada-page-skeleton__surface'))
  assert.equal(pageEl.textContent, 'Loading page')

  const plainPageDoc = render(h(LoadingState, { variant: 'page', skeleton: false, message: 'Compact page' }))
  const plainPageEl = plainPageDoc.querySelector('.loading-state.loading-state--page')
  assert.ok(plainPageEl)
  assert.equal(plainPageEl.classList.contains('trada-page-skeleton'), false)
  assert.equal(plainPageEl.getAttribute('data-delay'), '0')
  assert.equal(plainPageEl.textContent, 'Compact page')

  const inlineDoc = render(h(LoadingState, { variant: 'inline', delayMs: 0, message: 'Syncing' }))
  const inlineEl = inlineDoc.querySelector('.loading-state.loading-state--inline.loading-state--immediate')
  assert.ok(inlineEl)
  assert.equal(inlineEl.getAttribute('data-delay'), '0')
  assert.equal(inlineEl.textContent, 'Syncing')

  const customDelayDoc = render(h(LoadingState, { delayMs: 350, message: 'Slow' }))
  const customEl = customDelayDoc.querySelector('.loading-state')
  assert.equal(customEl.getAttribute('data-delay'), '350')
  assert.match(customEl.getAttribute('style') ?? '', /--trada-loading-delay:\s*350ms/)
})

test('PermissionGate renders only the permitted branch', () => {
  for (const allowed of [true, false]) {
    const doc = render(h(PermissionGate, { allowed, fallback: h('span', null, 'Denied') }, h('span', null, 'Allowed')))
    assert.equal(doc.body.textContent, allowed ? 'Allowed' : 'Denied')
  }
  assert.equal(render(h(PermissionGate, { allowed: false }, 'Allowed')).body.textContent, '')
})

test('StatusBadge and MicroStatus default to zero-dot micro-symbol indicators and support blocker tint', () => {
  for (const tone of ['neutral', 'info', 'ok', 'warning', 'danger']) {
    const doc = render(h(StatusBadge, { tone, className: 'extra' }, `Label-${tone}`))
    const badge = doc.querySelector(`.trada-status-badge.trada-status-badge--${tone}.extra`)
    assert.ok(badge, `expected badge for tone ${tone}`)
    assert.equal(badge.getAttribute('data-tone'), tone)
    assert.equal(badge.getAttribute('data-indicator'), 'icon')
    assert.ok(badge.querySelector('.trada-status-badge__icon'))
    assert.equal(badge.querySelector('.trada-status-badge__dot'), null)
    assert.equal(badge.textContent, `Label-${tone}`)

    const microDoc = render(h(MicroStatus, { tone, blocker: tone === 'danger' }, `Micro-${tone}`))
    const micro = microDoc.querySelector(`.trada-status-badge.trada-status-badge--${tone}`)
    assert.ok(micro)
    assert.equal(micro.classList.contains('trada-status-badge--blocker'), tone === 'danger')
    assert.ok(micro.querySelector('.trada-status-badge__icon'))

    const dotDoc = render(h(StatusBadge, { tone, indicator: 'dot' }, `Label-${tone}`))
    assert.ok(dotDoc.querySelector('.trada-status-badge__dot'))

    const noneDoc = render(h(StatusBadge, { tone, indicator: 'none' }, `Label-${tone}`))
    assert.equal(noneDoc.querySelector('.trada-status-badge__dot'), null)
    assert.equal(noneDoc.querySelector('.trada-status-badge__icon'), null)
  }
})

test('InlineStatus renders explicit states with accessible live regions', () => {
  for (const [status, role, live] of [
    ['idle', 'status', 'polite'],
    ['saving', 'status', 'polite'],
    ['saved', 'status', 'polite'],
    ['error', 'alert', 'assertive'],
  ]) {
    const doc = render(h(InlineStatus, { status, message: `msg-${status}`, compact: status === 'saved' }))
    const el = doc.querySelector(`.trada-inline-status.trada-inline-status--${status}`)
    assert.ok(el)
    assert.equal(el.getAttribute('role'), role)
    assert.equal(el.getAttribute('aria-live'), live)
    assert.equal(el.getAttribute('data-status'), status)
    assert.equal(el.textContent, `msg-${status}`)
  }
})

test('states public package entry resolves to its implementation', () => {
  const entry = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).exports['./states']
  assert.deepEqual(entry, { types: './src/states.tsx', default: './src/states.tsx' })
})
