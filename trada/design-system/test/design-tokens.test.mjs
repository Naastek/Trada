import { collectCssRules, splitSelectorList } from './css-test-utils.mjs'
import { collectAllFrontendProductFiles, repoPath } from './ui-unification-guard-helpers.mjs'
import { readdir, readFile } from 'node:fs/promises'
import test from 'node:test'
import assert from 'node:assert/strict'
import { tsImport } from 'tsx/esm/api'
import React, { act } from 'react'
import { JSDOM } from 'jsdom'

const stylesDir = new URL('../src/styles/', import.meta.url)
async function cssFiles(dir) {
  return (await Promise.all((await readdir(dir, { withFileTypes: true })).map(entry => {
    const url = new URL(entry.name + (entry.isDirectory() ? '/' : ''), dir)
    return entry.isDirectory() ? cssFiles(url) : entry.name.endsWith('.css') ? [url] : []
  }))).flat()
}
const declarations = rule => Object.fromEntries(rule.body.split(';').map(part => {
  const i = part.indexOf(':')
  return i < 0 ? null : [part.slice(0, i).trim(), part.slice(i + 1).trim()]
}).filter(Boolean))
const rulesFor = async path => collectCssRules(await readFile(new URL(path, stylesDir), 'utf8'))
const find = (rules, selector, predicate = () => true) => {
  const rule = rules.find(item => splitSelectorList(item.selector).includes(selector) && predicate(item))
  assert.ok(rule, `missing ${selector}`)
  return declarations(rule)
}
const initialDom = new JSDOM('<!doctype html>')
globalThis.window = initialDom.window
globalThis.document = initialDom.window.document
const { createRoot } = await import('react-dom/client')
const { AppSwitchMenu } = await tsImport('../src/shell.tsx', import.meta.url)
const { TextActionLink } = await tsImport('../src/controls.tsx', import.meta.url)
async function withDom(run) {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true })
  dom.window.matchMedia = () => ({ matches: true, addEventListener() {}, removeEventListener() {} })
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  for (const name of ['window', 'document', 'HTMLElement', 'HTMLInputElement', 'HTMLButtonElement', 'Element', 'Node', 'File']) globalThis[name] = name === 'window' ? dom.window : dom.window[name]
  const root = createRoot(document.getElementById('root'))
  const bounded = async (work, ms) => { let timer; try { return await Promise.race([work, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('render did not settle')), ms) })]) } finally { clearTimeout(timer) } }
  try { await bounded(run(element => act(async () => root.render(element)), dom.window), 10000) }
  finally { try { await bounded(act(async () => root.unmount()), 2000) } finally { dom.window.close() } }
}

test('shared UI component styles consume design tokens instead of hardcoded colors', async () => {
  const violations = []
  for (const file of await cssFiles(stylesDir)) for (const rule of collectCssRules(await readFile(file, 'utf8'))) {
    for (const [property, value] of Object.entries(declarations(rule))) {
      if (!property.startsWith('--') && /#[0-9a-f]{3,8}\b|rgba?\(/i.test(value)) violations.push(`${file.pathname}:${rule.line} ${property}`)
    }
  }
  assert.deepEqual(violations, [])
})

test('shared UI radii stay on the 8px component scale', async () => {
  const violations = []
  for (const file of await cssFiles(stylesDir)) for (const rule of collectCssRules(await readFile(file, 'utf8'))) {
    const radius = declarations(rule)['border-radius']
    if (radius && /(?:^|\s)(?:9|1[0-5])px\b/.test(radius)) violations.push(`${file.pathname}:${rule.line}`)
  }
  assert.deepEqual(violations, [])
})

test('text fields and choice triggers use the control radius rather than the panel radius', async () => {
  const tokens = find(await rulesFor('tokens.css'), ':root')
  assert.ok(tokens['--radius-sm'])
  const rules = await rulesFor('inputs.css')
  for (const selector of ['.field textarea', '.choice-select-trigger']) assert.equal(find(rules, selector)['border-radius'], 'var(--radius-sm)')
})

test('shared app switch links keep readable accessible names', async () => {
  await withDom(async (render, window) => {
    await render(React.createElement(AppSwitchMenu, { options: [{ key: 'formdesk', label: '制单', description: '办理', href: '/formdesk', current: false }] }))
    await act(async () => document.querySelector('button.sidebar-app-switch__summary').dispatchEvent(new window.KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true })))
    assert.equal(document.querySelector('[role="menuitem"][href="/formdesk"]').getAttribute('aria-label'), '制单 办理')
  })
})

test('shared app switch menu keeps compact desktop rows and touch-sized coarse-pointer targets', async () => {
  const rules = await rulesFor('shell.css')
  const selector = ".sidebar-app-switch__menu .sidebar-app-switch__option[role='menuitem']"
  const desktop = find(rules, selector, rule => rule.atRules.some(at => at.includes('pointer: fine')))['min-height']
  const touch = find(rules, selector, rule => rule.atRules.some(at => at.includes('pointer: coarse')))['min-height']
  assert.ok(desktop && touch)
  assert.ok(desktop.endsWith('px') && parseFloat(desktop) <= 28)
  assert.ok(touch.endsWith('px') && parseFloat(touch) >= 44)
  assert.ok(parseFloat(touch) > parseFloat(desktop))
})

test('shared shell nav items expose one active indicator for every app shell', async () => {
  const rules = await rulesFor('shell.css')
  for (const selector of ['.nav-item.nav-item--active', '.nav-item--active', '.nav-item.active', '.nav-item.is-active']) {
    assert.ok(find(rules, selector).background)
    assert.equal(find(rules, `${selector}::before`).background, 'var(--color-sidebar-active-bar)')
  }
})

test('shared text actions support links without local class wiring', async () => {
  // TypeScript checks the exported component and its props.
  await withDom(async render => {
    await render(React.createElement(TextActionLink, { href: '/example' }, '打开'))
    const link = document.querySelector('a')
    assert.equal(link.getAttribute('href'), '/example')
    assert.ok(link.classList.contains('text-action'))
    assert.equal(link.textContent, '打开')
  })
})

test('shared text buttons preserve complete action labels in flex toolbars', async () => {
  const rules = await rulesFor('inputs.css')
  for (const selector of ['.primary-button', '.secondary-button', '.danger-button', '.black-button']) {
    const button = find(rules, selector, item => declarations(item)['white-space'] === 'nowrap')
    assert.equal(button.flex, '0 0 auto')
  }
  const surfaces = await rulesFor('components/surfaces.css')
  assert.equal(find(surfaces, '.panel-heading')['flex-wrap'], 'wrap')
  assert.equal(find(surfaces, '.panel-tools')['max-width'], '100%')
})

test('frontend product CSS and JSX enforce shrink-only hardcoded color baseline and forbid local --accent overrides (M9)', async () => {
  const baseline = JSON.parse(
    await readFile(new URL('./fixtures/hardcoded-color-baseline.json', import.meta.url), 'utf8'),
  )
  const allowedCounts = baseline.files ?? {}
  const isPrintRule = (rule) => (rule.atRules ?? []).some((at) => /\bprint\b/i.test(at))
  const isPrintOnlyFile = (filePath) => /(?:print|paper|pdf-sheet)/i.test(filePath)

  const cssFiles = await collectAllFrontendProductFiles((name) => name.endsWith('.css'))
  const violations = []
  for (const fileUrl of cssFiles) {
    const filePath = repoPath(fileUrl)
    if (isPrintOnlyFile(filePath)) continue
    let count = 0
    for (const rule of collectCssRules(await readFile(fileUrl, 'utf8'))) {
      if (isPrintRule(rule)) continue
      for (const [property, value] of Object.entries(declarations(rule))) {
        if (property === '--accent') {
          violations.push(`${filePath}:${rule.line} defines forbidden local --accent override`)
          continue
        }
        if (!property.startsWith('--') && /#[0-9a-f]{3,8}\b|rgba?\(/i.test(value)) {
          count += 1
        }
      }
    }
    const maxAllowed = allowedCounts[filePath] ?? 0
    if (count > maxAllowed) {
      violations.push(
        `${filePath} has ${count} hardcoded color declaration(s), exceeding shrink-only baseline ${maxAllowed}`,
      )
    }
  }

  const tsxFiles = await collectAllFrontendProductFiles(
    (name) => /\.(?:tsx|jsx)$/.test(name) && !/\.(?:test|spec)\./.test(name),
  )
  for (const fileUrl of tsxFiles) {
    const filePath = repoPath(fileUrl)
    const lines = (await readFile(fileUrl, 'utf8')).split('\n')
    lines.forEach((lineText, idx) => {
      if (/(?:color|background|backgroundColor|borderColor)\s*:\s*['"`](?:#[0-9a-f]{3,8}\b|rgba?\()/i.test(lineText)) {
        violations.push(`${filePath}:${idx + 1} uses hardcoded color in JSX inline style`)
      }
    })
  }

  assert.deepEqual(
    violations,
    [],
    `Use @trada/ui semantic CSS tokens instead of new hardcoded colors or local --accent overrides:\n${violations.join('\n')}`,
  )
})
