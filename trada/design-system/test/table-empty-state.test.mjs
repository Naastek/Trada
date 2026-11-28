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
const { TableEmptyState } = await tsImport('../src/table.tsx', import.meta.url)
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

test('TableEmptyState owns the semantic empty table row behind a small interface', async () => {
  // Props and type exports are enforced by TypeScript and app compilation.
  assert.equal(typeof TableEmptyState, 'function')
  let clicks = 0
  await withDom(async render => {
    await render(h('table', null, h('thead', null, h('tr', null, h('th', null, '名称'))), h('tbody', null,
      h(TableEmptyState, { colSpan: 3, title: '暂无记录', message: '请新增', action: h('button', { onClick: () => clicks++ }, '新增') }))))
    const row = document.querySelector('tbody > tr')
    const cell = row.querySelector('td')
    assert.equal(cell.colSpan, 3)
    assert.equal(document.querySelector('thead th').textContent, '名称')
    assert.ok(cell.textContent.includes('暂无记录'))
    assert.ok(cell.textContent.includes('请新增'))
    assert.ok(cell.querySelector('.trada-table-empty-state__content'))
    await act(async () => cell.querySelector('button').click())
    assert.equal(clicks, 1)
  })
})

test('TableEmptyState is centered on a shared subtle table-body surface', () => {
  const css = readCssBundle(new URL('../src/styles/components/table-viewport.css', import.meta.url))
  const scrollCss = readCssBundle(new URL('../src/styles/components/scroll-area.css', import.meta.url))
  const viewport = rule(css, '.table-viewport')
  const scroll = rule(scrollCss, '.trada-scroll-area__viewport')
  const hover = rule(css, '.trada-table-empty-state:hover > .trada-table-empty-state__cell')
  const content = rule(css, '.trada-table-empty-state__content')
  assert.equal(viewport['container-type'], 'inline-size')
  assert.notEqual(scroll['container-type'], 'inline-size')
  assert.equal(hover.background, 'transparent')
  assert.equal(content['min-height'], 'var(--trada-table-empty-state-min-height)')
  assert.equal(content.position, 'sticky')
  assert.equal(content.width, '100cqi')
  assert.equal(content.display, 'grid')
  assert.equal(content['place-content'], 'center')
  assert.equal(content['justify-items'], 'center')
  assert.equal(content['text-align'], 'center')
  const foundation = readCssBundle(new URL('../src/styles/tokens.css', import.meta.url))
  assert.ok(rule(foundation, ':root')['--trada-table-empty-state-min-height'])
})

test('active apps with header-kept empty tables consume the shared table state', async () => {
  const groups = await Promise.all([
    sourceFiles('frontend/apps/richer/src/'),
    readFile(new URL('frontend/apps/stoka/src/components/TableSystem.tsx', repoRoot), 'utf8').then(s => [s]),
    sourceFiles('frontend/apps/seal/src/'),
    readFile(new URL('frontend/apps/platform/src/components/AccountTable.tsx', repoRoot), 'utf8').then(s => [s]),
    readFile(new URL('frontend/apps/platform/src/routes/IdManager.tsx', repoRoot), 'utf8').then(s => [s]),
    sourceFiles('frontend/apps/formdesk/src/'),
  ])
  for (const [index, files] of groups.entries()) {
    const consumers = files.flatMap(text => {
      const imported = nodes(text, node => (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && ts.isStringLiteral(node.moduleSpecifier) && node.moduleSpecifier.text === '@trada/ui/table')
      const usesSharedTable = nodes(text, node => (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) && ['TableEmptyState', 'DataTable', 'MatrixTable'].includes(node.tagName.getText()))
      return imported.length ? (usesSharedTable.length ? usesSharedTable : imported) : []
    })
    assert.ok(consumers.length >= (index === 0 ? 4 : index === 2 ? 3 : 1), `group ${index} must import and render shared empty state or DataTable`)
  }
})
