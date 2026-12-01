import { collectCssRules, readCssBundle, splitSelectorList } from './css-test-utils.mjs'
import assert from 'node:assert/strict'
import { readFile, readdir } from 'node:fs/promises'
import test from 'node:test'
import React, { act } from 'react'
import { JSDOM } from 'jsdom'
import { tsImport } from 'tsx/esm/api'
import ts from 'typescript'

const repoRoot = new URL('../../../', import.meta.url)
const initialDom = new JSDOM('<!doctype html>')
globalThis.window = initialDom.window
globalThis.document = initialDom.window.document
const { createRoot } = await import('react-dom/client')
const { ScrollArea } = await tsImport('../src/scrollArea.tsx', import.meta.url)
const h = React.createElement

async function withDom(run) {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true })
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  for (const name of ['window', 'document', 'HTMLElement', 'Element', 'Node']) globalThis[name] = name === 'window' ? dom.window : dom.window[name]
  const root = createRoot(document.getElementById('root'))
  const bounded = async (work, ms, stage) => {
    let timer
    try { return await Promise.race([work, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(`${stage} did not settle in ${ms}ms`)), ms) })]) }
    finally { clearTimeout(timer) }
  }
  try { await bounded(run(element => act(async () => root.render(element)), dom.window), 10000, 'test body') }
  finally { try { await bounded(act(async () => root.unmount()), 2000, 'unmount') } finally { dom.window.close() } }
}

async function sourceFiles(path) {
  const directory = new URL(path, repoRoot)
  const entries = await readdir(directory, { withFileTypes: true })
  return (await Promise.all(entries.map(async entry => {
    const url = new URL(entry.name + (entry.isDirectory() ? '/' : ''), directory)
    if (entry.isDirectory()) return sourceFiles(url.pathname.replace(repoRoot.pathname, ''))
    return /\.(ts|tsx)$/.test(entry.name) && !/\.test\./.test(entry.name) ? [await readFile(url, 'utf8')] : []
  }))).flat()
}
function nodes(text, predicate) {
  const ast = ts.createSourceFile('source.tsx', text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const found = []
  function visit(node) { if (predicate(node)) found.push(node); ts.forEachChild(node, visit) }
  visit(ast)
  return found
}
function rule(css, selector) {
  const found = collectCssRules(css).find(item => item.atRules.length === 0 && splitSelectorList(item.selector).includes(selector))
  assert.ok(found, `missing rule: ${selector}`)
  return Object.fromEntries(found.body.split(';').map(declaration => {
    const index = declaration.indexOf(':')
    return index < 0 ? null : [declaration.slice(0, index).trim(), declaration.slice(index + 1).trim()]
  }).filter(Boolean))
}

test('shared table viewport preserves intrinsic table geometry and scrolls both axes', async () => {
  const css = readCssBundle(new URL('../src/styles/components/table-viewport.css', import.meta.url))
  const viewportStyle = rule(css, '.table-viewport')
  assert.equal(viewportStyle['max-width'], '100%')
  assert.ok(viewportStyle['max-height'].includes('--trada-table-viewport-max-height'))
  assert.ok(viewportStyle['max-height'].includes('max(420px, calc(100dvh - 220px))'))
  assert.equal(viewportStyle.overflow, 'auto')
  assert.equal(viewportStyle['scrollbar-gutter'], undefined)
  assert.equal(viewportStyle.background, undefined)
  assert.ok(rule(css, '.table-viewport[data-scrolled-x="true"]')['box-shadow'].includes('inset 10px'))
  assert.ok(rule(css, '.table-viewport[data-scrolled-x-end="true"]')['box-shadow'].includes('inset -10px'))
  const bothSidesShadow = rule(css, '.table-viewport[data-scrolled-x="true"][data-scrolled-x-end="true"]')['box-shadow']
  assert.ok(bothSidesShadow.includes('inset 10px') && bothSidesShadow.includes('inset -10px'))
  assert.equal(rule(css, '.trada-scroll-area[data-can-scroll-y="true"]:has(> .table-viewport)')['padding-right'], 'var(--trada-scrollbar-size)')
  assert.equal(rule(css, '.trada-scroll-area[data-can-scroll-x="true"]:has(> .table-viewport)')['padding-bottom'], 'var(--trada-scrollbar-size)')
  const tableStyle = rule(css, '.table-viewport > table')
  assert.equal(tableStyle.width, 'max-content')
  assert.equal(tableStyle['min-width'], '100%')
  for (const [tag, edge] of [['thead', 'top'], ['tfoot', 'bottom']]) {
    const sticky = rule(css, `.table-viewport > table:not(.trada-table-own-sticky-header) > ${tag}`)
    assert.equal(sticky.position, 'sticky')
    assert.equal(sticky.background, 'var(--color-surface-subtle)')
    assert.equal(sticky['z-index'], 'var(--trada-z-table-header)')
    assert.equal(Number(sticky[edge]), 0)
  }
  assert.ok(Number(rule(readCssBundle(new URL('../src/styles/tokens.css', import.meta.url)), ':root')['--trada-z-table-header']) > 0)
  await withDom(async (render, window) => {
    await render(h(ScrollArea, { viewportClassName: 'table-viewport' }, h('table', null, h('tbody', null, h('tr', null, h('td', null, '数据'))))))
    const viewport = document.querySelector('.table-viewport')
    assert.equal(viewport.querySelector('table td').textContent, '数据')
    for (const [name, value] of Object.entries({ clientWidth: 100, scrollWidth: 300, clientHeight: 100, scrollHeight: 400 })) Object.defineProperty(viewport, name, { configurable: true, value })
    await act(async () => { viewport.scrollLeft = 60; viewport.scrollTop = 90; viewport.dispatchEvent(new window.Event('scroll', { bubbles: true })); await new Promise(resolve => window.requestAnimationFrame(resolve)) })
    for (const [axis, value] of [['horizontal', '60'], ['vertical', '90']]) {
      const control = document.querySelector(`[role="scrollbar"][aria-orientation="${axis}"]`)
      assert.equal(control.getAttribute('aria-controls'), viewport.id)
      assert.equal(control.getAttribute('aria-valuenow'), value)
      assert.equal(control.getAttribute('aria-hidden'), 'false')
    }
    assert.equal(viewport.dataset.canScrollX, 'true')
    assert.equal(viewport.dataset.scrolledX, 'true')
    assert.equal(viewport.dataset.scrolledXEnd, 'true')
    await act(async () => { viewport.scrollLeft = 200; viewport.dispatchEvent(new window.Event('scroll', { bubbles: true })); await new Promise(resolve => window.requestAnimationFrame(resolve)) })
    assert.equal(viewport.dataset.scrolledX, 'true')
    assert.equal(viewport.dataset.scrolledXEnd, 'false')
  })
})

function jsx(text, name) {
  return nodes(text, node => (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && node.tagName.getText() === name)
}
function hasClass(node, prop, name) {
  const attribute = node.attributes.properties.find(item => ts.isJsxAttribute(item) && item.name.getText() === prop)
  if (!attribute?.initializer) return false
  const parts = []
  function visit(item) { if (ts.isStringLiteral(item) || ts.isNoSubstitutionTemplateLiteral(item) || ts.isTemplateHead(item) || ts.isTemplateMiddle(item) || ts.isTemplateTail(item)) parts.push(item.text); ts.forEachChild(item, visit) }
  visit(attribute.initializer)
  return parts.some(part => part.split(/\s+/).includes(name))
}

test('all interactive table implementations consume the shared viewport', async () => {
  const file = async path => [await readFile(new URL(path, repoRoot), 'utf8')]
  const dataTableSource = await readFile(new URL('trada/design-system/src/table/DataTable.tsx', repoRoot), 'utf8')
  assert.ok(jsx(dataTableSource, 'ScrollArea').some(node => hasClass(node, 'viewportClassName', 'table-viewport')), 'shared DataTable must wrap its table in ScrollArea.table-viewport')
  const groups = await Promise.all([
    file('frontend/apps/stoka/src/components/TableSystem.tsx'),
    file('frontend/apps/platform/src/components/AccountTable.tsx'),
    file('frontend/apps/platform/src/routes/IdManager.tsx'),
    sourceFiles('frontend/apps/formdesk/src/'), sourceFiles('frontend/apps/seal/src/'),
    file('frontend/apps/expenses/src/App.tsx'), file('frontend/apps/expenses/src/components/AuditLog.tsx'),
    sourceFiles('frontend/apps/richer/src/'),
  ])
  for (const [index, files] of groups.entries()) {
    const usesShared = files.some(text =>
      text.includes('@trada/ui/table')
      || jsx(text, 'DataTable').length > 0
      || jsx(text, 'MatrixTable').length > 0
      || jsx(text, 'ScrollArea').some(node => hasClass(node, 'viewportClassName', 'table-viewport')))
    assert.ok(usesShared, `group ${index} must use shared DataTable or table viewport scrolling`)
  }
  const formdeskCss = await readFile(new URL('frontend/apps/formdesk/src/App.css', repoRoot), 'utf8')
  const rules = collectCssRules(formdeskCss)
  for (const selector of ['.data-table', '.data-table thead', '.data-table tbody']) {
    for (const item of rules.filter(item => splitSelectorList(item.selector).includes(selector))) {
      const declarations = Object.fromEntries(item.body.split(';').map(d => { const i = d.indexOf(':'); return i < 0 ? null : [d.slice(0, i).trim(), d.slice(i + 1).trim()] }).filter(Boolean))
      assert.notEqual(declarations.display, 'block')
    }
  }
})

test('document preview tables remain an explicit fixed-layout exception', async () => {
  const preview = await readFile(new URL('frontend/integrations/logisticsDocumentPreview/DocumentPreview.tsx', repoRoot), 'utf8')
  assert.ok(jsx(preview, 'table').length > 0)
  assert.equal(nodes(preview, n => (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n) || ts.isTemplateHead(n) || ts.isTemplateMiddle(n) || ts.isTemplateTail(n)) && n.text.includes('table-viewport')).length, 0)
})
