import { collectCssRules, readCssBundle, splitSelectorList } from './css-test-utils.mjs'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { tsImport } from 'tsx/esm/api'
import React, { act } from 'react'
import { JSDOM } from 'jsdom'
import ts from 'typescript'

const initialDom = new JSDOM('<!doctype html>')
globalThis.window = initialDom.window
globalThis.document = initialDom.window.document
const { createRoot } = await import('react-dom/client')
const { DataTableColumnGroup, TableFilterHeader, TableFilterOptions } = await tsImport('../src/table.tsx', import.meta.url)

test('shared operational tables expose a deliberately small semantic column contract', async () => {
  // TypeScript checks the component export and props shape.
  const widths = ['identity', 'status', 'compact-control', 'date', 'quantity', 'actions', 'wide-actions', 'content', 'wide-content']
  const source = await readFile(new URL('../src/table.tsx', import.meta.url), 'utf8')
  const tree = ts.createSourceFile('table.tsx', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
  const union = tree.statements.find(node => ts.isTypeAliasDeclaration(node) && node.name.text === 'DataTableColumnWidth')?.type
  assert.ok(union && ts.isUnionTypeNode(union))
  assert.deepEqual(union.types.map(type => ts.isLiteralTypeNode(type) && ts.isStringLiteral(type.literal) ? type.literal.text : null).sort(), [...widths].sort())
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true })
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const root = createRoot(document.getElementById('root'))
  const bounded = async (work, ms) => {
    let timer
    try { return await Promise.race([work, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('render did not settle')), ms) })]) }
    finally { clearTimeout(timer) }
  }
  try {
    await bounded(act(async () => root.render(React.createElement('table', null, React.createElement(DataTableColumnGroup, { columns: widths.map(width => ({ key: width, width })) })))), 10000)
    const cols = [...document.querySelectorAll('table > colgroup > col')]
    assert.equal(cols.length, widths.length)
    widths.forEach((width, index) => assert.ok(cols[index].classList.contains(`trada-data-table__column--${width}`)))
  } finally {
    try { await bounded(act(async () => root.unmount()), 2000) } finally { dom.window.close() }
  }
  const pkg = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
  assert.ok(pkg.exports['./table'])
  const rules = collectCssRules(await readFile(new URL('../src/styles/components/data-table.css', import.meta.url), 'utf8'))
  const find = selector => rules.find(rule => splitSelectorList(rule.selector).includes(selector))
  const props = rule => Object.fromEntries(rule.body.split(';').map(part => { const i = part.indexOf(':'); return i < 0 ? null : [part.slice(0, i).trim(), part.slice(i + 1).trim()] }).filter(Boolean))
  assert.equal(props(find('.table-viewport > .trada-data-table'))['table-layout'], 'fixed')
  for (const width of widths) assert.ok(props(find(`.trada-data-table__column--${width}`)).width, width)
  const widthOf = name => parseFloat(props(find(`.trada-data-table__column--${name}`)).width)
  assert.ok(widthOf('wide-actions') > widthOf('actions'))
  assert.ok(widthOf('wide-content') > widthOf('content'))
  assert.ok(widthOf('quantity') < widthOf('wide-actions'))
  assert.equal(find('.trada-data-table__column--grant'), undefined)
  const allRules = collectCssRules(readCssBundle(new URL('../src/styles/components.css', import.meta.url)))
  assert.ok(!allRules.some(rule => splitSelectorList(rule.selector).some(selector => selector.includes('data-table--semantic') || selector.includes('nth-child'))))
})

test('shared TableFilterHeader opens a content-sized viewport-bounded column funnel popover', async () => {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost', pretendToBeVisual: true })
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  globalThis.HTMLElement = dom.window.HTMLElement
  globalThis.Element = dom.window.Element
  globalThis.Node = dom.window.Node
  globalThis.KeyboardEvent = dom.window.KeyboardEvent
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  dom.window.matchMedia = () => ({ matches: true })
  const root = createRoot(document.getElementById('root'))
  let selected = ''
  try {
    await act(async () => root.render(
      React.createElement('table', null,
        React.createElement('thead', null,
          React.createElement('tr', null,
            React.createElement('th', null,
              React.createElement(TableFilterHeader, {
                label: '状态',
                active: Boolean(selected),
                filter: React.createElement(TableFilterOptions, {
                  label: '状态',
                  allLabel: '全部状态',
                  value: selected,
                  options: [{ value: 'active', label: '正常' }, { value: 'archived', label: '归档' }],
                  onChange: (value) => { selected = value },
                }),
              }),
            ),
          ),
        ),
      ),
    ))
    const trigger = document.querySelector('button[aria-label="状态筛选"]')
    assert.ok(trigger)
    assert.equal(trigger.getAttribute('aria-expanded'), 'false')
    await act(async () => { trigger.click() })
    assert.equal(trigger.getAttribute('aria-expanded'), 'true')
    const layer = document.querySelector('.trada-floating-layer')
    assert.ok(layer)
    assert.equal(layer.style.width, 'fit-content')
    const option = Array.from(document.querySelectorAll('[role="option"]')).find((el) => el.textContent === '正常')
    assert.ok(option)
    await act(async () => { option.click() })
    assert.equal(selected, 'active')
    assert.equal(trigger.getAttribute('aria-expanded'), 'false')
  } finally {
    try { await act(async () => root.unmount()) } finally { dom.window.close() }
  }
  const rules = collectCssRules(await readFile(new URL('../src/styles/components/data-table.css', import.meta.url), 'utf8'))
  const popoverRule = rules.find(rule => splitSelectorList(rule.selector).includes('.trada-column-filter-popover'))
  assert.ok(popoverRule)
  assert.match(popoverRule.body, /max-width:\s*min\(22rem,\s*calc\(100vw - 24px\)\)/)
})
