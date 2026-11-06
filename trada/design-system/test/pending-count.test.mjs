import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { tsImport } from 'tsx/esm/api'
import { collectCssRules, splitSelectorList } from './css-test-utils.mjs'

const { PendingCountBadge, formatPendingCount } = await tsImport('../src/pendingCount.tsx', import.meta.url)
const styles = readFileSync(new URL('../src/styles/pendingCount.css', import.meta.url), 'utf8')

test('formats only positive, finite pending counts and caps the visual marker at 99+', () => {
  assert.equal(formatPendingCount(0), null)
  assert.equal(formatPendingCount(-3), null)
  assert.equal(formatPendingCount(Number.NaN), null)
  assert.equal(formatPendingCount(Number.POSITIVE_INFINITY), null)
  assert.equal(formatPendingCount(1), '1')
  assert.equal(formatPendingCount(99), '99')
  assert.equal(formatPendingCount(100), '99+')
  assert.equal(formatPendingCount(120.8), '99+')
})

test('keeps the complete pending count available to assistive technology', () => {
  const html = renderToStaticMarkup(createElement(PendingCountBadge, { count: 120, label: '资料变更通知' }))

  assert.match(html, /aria-hidden="true" class="trada-pending-count__visual">99\+<\/span>/)
  assert.match(html, /<span class="sr-only">资料变更通知，120 条待处理<\/span>/)
})

test('composes with a sidebar item and a standard action button without owning either adapter', () => {
  const sidebarHtml = renderToStaticMarkup(createElement('a', { className: 'nav-item', href: '/notices' }, '资料变更通知', createElement(PendingCountBadge, { count: 3, label: '资料变更通知' })))
  const actionHtml = renderToStaticMarkup(createElement('button', { className: 'secondary-button', type: 'button' }, '处理资料变更', createElement(PendingCountBadge, { count: 3, label: '资料变更' })))

  assert.match(sidebarHtml, /class="nav-item"/)
  assert.match(sidebarHtml, /资料变更通知，3 条待处理/)
  assert.match(actionHtml, /class="secondary-button"/)
  assert.match(actionHtml, /资料变更，3 条待处理/)
})

test('renders no visual or assistive marker for zero, negative or non-finite values', () => {
  for (const count of [0, -1, Number.NaN, Number.NEGATIVE_INFINITY]) {
    assert.equal(renderToStaticMarkup(createElement(PendingCountBadge, { count })), '')
  }
})

function rule(selector) {
  const found = collectCssRules(styles).find(item => splitSelectorList(item.selector).includes(selector))
  assert.ok(found, selector)
  return Object.fromEntries(found.body.split(';').map(part => part.split(':').map(value => value.trim())).filter(part => part.length === 2))
}

test('uses theme tokens and aligns the marker at the right edge of either adapter', () => {
  assert.equal(rule('.trada-pending-count')['margin-inline-start'], 'auto')
  const visual = rule('.trada-pending-count__visual')
  assert.equal(visual.background, 'var(--color-danger)')
  assert.equal(visual.color, 'var(--color-surface)')
})

test('keeps the compact visual marker visible in a collapsed AppShell navigation item', () => {
  const marker = rule('.app-shell--sidebar-collapsed .nav-item > .trada-pending-count')
  assert.equal(marker.position, 'absolute')
  assert.ok(parseFloat(marker.top) >= 0 && parseFloat(marker.right) >= 0)
  assert.equal(marker.overflow, 'visible')
  assert.equal(marker.clip, 'auto')
  const visual = rule('.app-shell--sidebar-collapsed .nav-item > .trada-pending-count > .trada-pending-count__visual')
  assert.equal(visual.overflow, 'visible')
  assert.equal(visual.clip, 'auto')
  assert.ok(parseFloat(visual['min-width']) > 0 && parseFloat(visual['font-size']) > 0)
})
