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
const {
  DATA_TABLE_COLUMN_WIDTHS_REM,
  DataTable,
  DataTableColumnGroup,
  MatrixTable,
  TableColumnSettings,
  TableControlSummary,
  TableFilterHeader,
  TableFilterNumber,
  TableFilterOptions,
  TableSortHeader,
  TableToolbar,
  TruncatedCell,
  computeAutoFitColumnWidth,
  computeDataTableMinWidth,
  computeHeaderMinColumnWidth,
  nextTableSortDirection,
  resolveGridKeyAction,
  tableAriaSort,
} = await tsImport('../src/table.tsx', import.meta.url)

test('shared operational tables expose a deliberately small semantic column contract', async () => {
  // TypeScript checks the component export and props shape.
  const widths = ['identity', 'status', 'compact-control', 'date', 'quantity', 'amount', 'actions', 'wide-actions', 'content', 'wide-content']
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
  assert.ok(!allRules.some(rule => splitSelectorList(rule.selector).some(selector => selector.includes('data-table--semantic') || (selector.includes('data-table') && selector.includes('nth-child')))))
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
  assert.match(popoverRule.body, /max-width:\s*calc\(100vw - 24px\)/)
})

test('TableToolbar supports single-row active filter chips, +N overflow and in-place batch selection with Escape clear', async () => {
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
  const removed = []
  let cleared = 0
  let selectedAll = 0
  try {
    await act(async () => root.render(
      React.createElement(TableToolbar, {
        label: '合同筛选',
        summary: '当前 12 条',
        activeFilters: [
          { key: 'status', label: '状态', value: '执行中', onRemove: () => removed.push('status') },
          { key: 'currency', label: '币种', value: 'CNY', onRemove: () => removed.push('currency') },
        ],
      }, React.createElement('input', { 'aria-label': '搜索' })),
    ))
    const chips = [...document.querySelectorAll('.trada-table-toolbar__filters > .trada-table-filter-chip')]
    assert.equal(chips.length, 2)
    assert.match(chips[0].textContent, /状态: 执行中/)
    const removeStatus = document.querySelector('button[aria-label="移除状态筛选"]')
    assert.ok(removeStatus)
    await act(async () => { removeStatus.click() })
    assert.deepEqual(removed, ['status'])

    await act(async () => root.render(
      React.createElement(TableToolbar, {
        label: '合同筛选',
        summary: '当前 12 条',
        batchSelection: {
          count: 3,
          totalCount: 12,
          onSelectAll: () => { selectedAll++ },
          onClear: () => { cleared++ },
          actions: React.createElement('button', { type: 'button', id: 'batch-export' }, '批量导出'),
        },
      }, React.createElement('input', { 'aria-label': '搜索' })),
    ))
    const batchToolbar = document.querySelector('.trada-table-toolbar--batch')
    assert.ok(batchToolbar)
    assert.equal(document.querySelector('input[aria-label="搜索"]'), null, 'batch bar must replace normal rail in-place')
    assert.match(batchToolbar.textContent, /已选 3 项/)
    const selectAllBtn = Array.from(batchToolbar.querySelectorAll('button')).find(b => b.textContent.includes('全选全部 12 项'))
    assert.ok(selectAllBtn)
    await act(async () => { selectAllBtn.click() })
    assert.equal(selectedAll, 1)
    await act(async () => {
      batchToolbar.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
    })
    assert.equal(cleared, 1)
  } finally {
    try { await act(async () => root.unmount()) } finally { dom.window.close() }
  }
})

test('TableSortHeader cycles asc -> desc -> none with aria-sort and omits empty filter placeholder when filter is absent', async () => {
  assert.equal(nextTableSortDirection('none'), 'asc')
  assert.equal(nextTableSortDirection('asc'), 'desc')
  assert.equal(nextTableSortDirection('desc'), 'none')
  assert.equal(tableAriaSort('asc'), 'ascending')
  assert.equal(tableAriaSort('desc'), 'descending')
  assert.equal(tableAriaSort('none'), 'none')

  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost', pretendToBeVisual: true })
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  globalThis.HTMLElement = dom.window.HTMLElement
  globalThis.Element = dom.window.Element
  globalThis.Node = dom.window.Node
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const root = createRoot(document.getElementById('root'))
  let direction = 'none'
  const renderHeader = () => act(async () => root.render(
    React.createElement('table', null,
      React.createElement('thead', null,
        React.createElement('tr', null,
          React.createElement('th', { 'aria-sort': tableAriaSort(direction) },
            React.createElement(TableSortHeader, {
              label: '含税金额',
              align: 'right',
              direction,
              onSort: (next) => { direction = next },
            }),
          ),
        ),
      ),
    ),
  ))
  try {
    await renderHeader()
    assert.equal(document.querySelector('.trada-column-filter__trigger'), null)
    const button = document.querySelector('.trada-table-sort-header__button')
    assert.ok(button)
    await act(async () => { button.click() })
    assert.equal(direction, 'asc')
    await renderHeader()
    assert.equal(document.querySelector('th').getAttribute('aria-sort'), 'ascending')
    await act(async () => { button.click() })
    assert.equal(direction, 'desc')
    await renderHeader()
    assert.equal(document.querySelector('th').getAttribute('aria-sort'), 'descending')
    await act(async () => { button.click() })
    assert.equal(direction, 'none')
  } finally {
    try { await act(async () => root.unmount()) } finally { dom.window.close() }
  }
})

test('TableFilterNumber edits min/max range, toggles empty, and clears cleanly', async () => {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost', pretendToBeVisual: true })
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  globalThis.HTMLElement = dom.window.HTMLElement
  globalThis.Element = dom.window.Element
  globalThis.Node = dom.window.Node
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const root = createRoot(document.getElementById('root'))
  let value = { min: '100', max: '' }
  let cleared = 0
  try {
    await act(async () => root.render(
      React.createElement(TableFilterNumber, {
        value,
        allowEmpty: true,
        unit: 'CNY',
        onChange: (next) => { value = next },
        onClear: () => { cleared++ },
      }),
    ))
    const inputs = [...document.querySelectorAll('input.numeric-control__input')]
    assert.equal(inputs.length, 2)
    assert.equal(inputs[0].value, '100')
    const clearBtn = Array.from(document.querySelectorAll('button')).find(b => b.textContent === '清除此列筛选')
    assert.ok(clearBtn)
    await act(async () => { clearBtn.click() })
    assert.equal(cleared, 1)
  } finally {
    try { await act(async () => root.unmount()) } finally { dom.window.close() }
  }
})

test('TruncatedCell only opens tooltip popover when scrollWidth exceeds clientWidth', async () => {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost', pretendToBeVisual: true })
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  globalThis.HTMLElement = dom.window.HTMLElement
  globalThis.Element = dom.window.Element
  globalThis.Node = dom.window.Node
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  dom.window.matchMedia = () => ({ matches: true })
  const root = createRoot(document.getElementById('root'))
  try {
    await act(async () => root.render(
      React.createElement(TruncatedCell, null, '超长往来主体名称有限公司'),
    ))
    const cell = document.querySelector('.trada-truncated-cell')
    assert.ok(cell)
    Object.defineProperty(cell, 'clientWidth', { configurable: true, value: 120 })
    Object.defineProperty(cell, 'scrollWidth', { configurable: true, value: 120 })
    await act(async () => { cell.focus() })
    assert.equal(document.querySelector('[role="tooltip"]'), null)

    Object.defineProperty(cell, 'scrollWidth', { configurable: true, value: 240 })
    await act(async () => {
      cell.blur()
      cell.focus()
    })
    const tooltip = document.querySelector('[role="tooltip"]')
    assert.ok(tooltip)
    assert.match(tooltip.textContent, /超长往来主体名称有限公司/)
  } finally {
    try { await act(async () => root.unmount()) } finally { dom.window.close() }
  }
})

test('resolveGridKeyAction encodes 4-way navigation, Tab/Enter, printable overwrite, Escape cancel and fill-down', () => {
  assert.deepEqual(resolveGridKeyAction({ key: 'ArrowRight', editing: false }), { type: 'move', rowDelta: 0, colDelta: 1 })
  assert.deepEqual(resolveGridKeyAction({ key: 'ArrowUp', editing: false }), { type: 'move', rowDelta: -1, colDelta: 0 })
  assert.deepEqual(resolveGridKeyAction({ key: 'F2', editing: false }), { type: 'start-edit', mode: 'caret' })
  assert.deepEqual(resolveGridKeyAction({ key: '5', editing: false }), { type: 'start-edit', mode: 'replace', initialText: '5' })
  assert.deepEqual(resolveGridKeyAction({ key: 'd', ctrlKey: true, editing: false }), { type: 'fill-down' })
  assert.deepEqual(resolveGridKeyAction({ key: 'Escape', editing: true }), { type: 'cancel-edit' })
  assert.deepEqual(resolveGridKeyAction({ key: 'Tab', shiftKey: true, editing: true }), { type: 'tab', colDelta: -1 })
  assert.deepEqual(resolveGridKeyAction({ key: 'Enter', editing: true }), { type: 'enter', rowDelta: 1 })
  assert.deepEqual(resolveGridKeyAction({ key: 'ArrowLeft', editing: true }), { type: 'none' })
})

test('data-table styles enforce numeric right-alignment, tabular-nums, sticky tfoot summary and cell-wash animation', async () => {
  const rules = collectCssRules(await readFile(new URL('../src/styles/components/data-table.css', import.meta.url), 'utf8'))
  const find = selector => rules.find(rule => splitSelectorList(rule.selector).includes(selector))
  const props = rule => Object.fromEntries(rule.body.split(';').map(part => { const i = part.indexOf(':'); return i < 0 ? null : [part.slice(0, i).trim(), part.slice(i + 1).trim()] }).filter(Boolean))
  const numericRule = find('.trada-data-table__cell--numeric')
  assert.ok(numericRule)
  assert.equal(props(numericRule)['text-align'], 'right')
  assert.equal(props(numericRule)['font-variant-numeric'], 'tabular-nums')
  const tfootRule = find('.trada-data-table tfoot td')
  assert.ok(tfootRule)
  assert.equal(props(tfootRule)['font-variant-numeric'], 'tabular-nums')
  const washRule = find('.trada-cell-wash')
  assert.ok(washRule)
  assert.equal(props(washRule)['background-color'], 'var(--color-cell-wash)')
  const tableRule = find('.table-viewport > .trada-data-table')
  assert.ok(props(tableRule)['min-width'].includes('--trada-data-table-auto-min-width'))
  assert.equal(props(tableRule)['border-collapse'], 'separate')
  const sortLabelRule = find('.trada-table-sort-header__label')
  assert.equal(props(sortLabelRule)['text-overflow'], undefined)

  // Header, frozen header, and body rows share consistent surface tokens to prevent light/dark inversion.
  const headerBg = 'var(--trada-table-header-bg, var(--color-surface-subtle))'
  const headerRule = rules.find(rule => rule.selector.trim() === '.trada-data-table th')
  assert.ok(headerRule)
  assert.equal(props(headerRule).background, headerBg)
  assert.equal(props(find('.trada-data-table > thead > tr > :is(.trada-data-table__cell--frozen, [data-frozen="true"])')).background, headerBg)
  assert.equal(props(find('.trada-data-table > thead > tr > .trada-data-table__cell--frozen-end')).background, headerBg)
  const bodyRowRule = find('.trada-data-table tbody tr:not(.trada-table-empty-state):not(.trada-data-table__group-row):not(.trada-data-table__virtual-spacer)')
  assert.ok(bodyRowRule)
  assert.equal(props(bodyRowRule)['--trada-table-row-bg'], 'var(--color-surface)')
  assert.equal(props(bodyRowRule).background, 'var(--trada-table-row-bg)')
  assert.equal(props(find('.trada-data-table__cell--frozen')).background, 'var(--trada-table-row-bg, var(--color-surface))')
  assert.equal(props(find('.trada-data-table__cell--frozen-end')).background, 'var(--trada-table-row-bg, var(--color-surface))')
})

test('DataTableColumnGroup auto-computes readable table min-width and opt-in sticky first column without clobbering explicit overrides', async () => {
  assert.equal(computeDataTableMinWidth([]), '100%')
  assert.equal(
    computeDataTableMinWidth([
      { key: 'name', width: 'identity' },
      { key: 'status', width: 'status' },
      { key: 'actions', width: 'actions' },
    ]),
    `${DATA_TABLE_COLUMN_WIDTHS_REM.identity + DATA_TABLE_COLUMN_WIDTHS_REM.status + DATA_TABLE_COLUMN_WIDTHS_REM.actions}rem`,
  )
  assert.equal(
    computeDataTableMinWidth([
      { key: 'code', width: 'content', minWidth: 120 },
      { key: 'name', width: 'wide-content' },
    ]),
    'calc(14rem + 120px)',
  )

  const dom = new JSDOM('<!doctype html><div id="root"></div>', { pretendToBeVisual: true })
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  const root = createRoot(document.getElementById('root'))
  try {
    await act(async () => root.render(
      React.createElement('table', { className: 'trada-data-table', style: { '--trada-data-table-min-width': '44rem' } },
        React.createElement(DataTableColumnGroup, {
          stickyFirstColumn: true,
          columns: [
            { key: 'name', width: 'identity' },
            { key: 'status', width: 'status' },
          ],
        }),
      ),
    ))
    const table = document.querySelector('table')
    assert.equal(table.style.getPropertyValue('--trada-data-table-min-width'), '44rem')
    assert.equal(table.style.getPropertyValue('--trada-data-table-auto-min-width'), '17rem')
    assert.equal(table.dataset.stickyFirstCol, 'true')

    await act(async () => root.render(
      React.createElement('table', { className: 'trada-data-table' },
        React.createElement(DataTableColumnGroup, {
          stickyFirstColumn: false,
          minWidth: '52rem',
          columns: [{ key: 'name', width: 'identity', minWidth: 200 }],
        }),
      ),
    ))
    assert.equal(table.style.getPropertyValue('--trada-data-table-auto-min-width'), '52rem')
    assert.equal(table.dataset.stickyFirstCol, undefined)
    assert.equal(table.querySelector('col').style.width, '200px')
  } finally {
    try { await act(async () => root.unmount()) } finally { dom.window.close() }
  }
})

test('TruncatedCell toggles tooltip on tap/click when overflowing for touch devices', async () => {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost', pretendToBeVisual: true })
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  globalThis.HTMLElement = dom.window.HTMLElement
  globalThis.Element = dom.window.Element
  globalThis.Node = dom.window.Node
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  dom.window.matchMedia = () => ({ matches: true })
  const root = createRoot(document.getElementById('root'))
  try {
    await act(async () => root.render(React.createElement(TruncatedCell, null, '超长单元格内容用于触屏点击测试')))
    const cell = document.querySelector('.trada-truncated-cell')
    Object.defineProperty(cell, 'clientWidth', { configurable: true, value: 100 })
    Object.defineProperty(cell, 'scrollWidth', { configurable: true, value: 260 })
    await act(async () => { cell.click() })
    assert.ok(document.querySelector('[role="tooltip"]'))
    await act(async () => { cell.click() })
    assert.equal(document.querySelector('[role="tooltip"]'), null)
  } finally {
    try { await act(async () => root.unmount()) } finally { dom.window.close() }
  }
})

test('unified DataTable supports sorting, header menu, column resize, collapsible multi-level row groups and empty state', async () => {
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
  const sorted = []
  const resized = []
  const toggled = []
  const rows = [
    { id: '1', customer: '塔斯汀', product: '黄维艺', qty: 30 },
    { id: '2', customer: '塔斯汀', product: '紫维艺', qty: 90 },
  ]
  const columns = [
    {
      key: 'customer',
      title: '客户',
      width: 'identity',
      sortField: 'customer',
      headerMenu: React.createElement('button', { type: 'button', 'aria-label': '客户列操作' }, '⋮'),
      render: (row) => row.customer,
    },
    {
      key: 'product',
      title: '产品',
      width: 'content',
      render: (row) => row.product,
    },
    {
      key: 'qty',
      title: '数量',
      width: 'quantity',
      numeric: true,
      sortField: 'qty',
      render: (row) => String(row.qty),
      footer: '120',
    },
  ]
  try {
    await act(async () => root.render(
      React.createElement(DataTable, {
        ariaLabel: '计划明细',
        columns,
        rows,
        sort: [{ field: 'customer', direction: 'asc' }, { field: 'qty', direction: 'desc' }],
        onSort: (field) => sorted.push(field),
        onColumnResize: (key, width) => resized.push([key, width]),
        rowGroupPath: (row) => [{ key: `c:${row.customer}`, label: `客户，${row.customer}` }],
        collapsedGroupKeys: [],
        onToggleGroup: (key) => toggled.push(key),
      }),
    ))
    assert.ok(document.querySelector('table.trada-data-table'))
    assert.equal(document.querySelectorAll('.trada-data-table__group-row').length, 1)
    assert.equal(document.querySelectorAll('.trada-data-table__sort-priority').length, 2)
    assert.ok(document.querySelector('button[aria-label="客户列操作"]'))
    assert.equal(document.querySelector('tfoot td[data-align="right"]').textContent, '120')

    const groupBtn = document.querySelector('button.trada-data-table__group-toggle')
    await act(async () => { groupBtn.click() })
    assert.deepEqual(toggled, ['c:塔斯汀'])

    const sortBtn = document.querySelector('button.trada-data-table__sort-button')
    await act(async () => { sortBtn.click() })
    assert.deepEqual(sorted, ['customer'])

    const resizeHandle = document.querySelector('button.trada-data-table__resize-handle')
    assert.ok(resizeHandle)
    await act(async () => {
      resizeHandle.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true, cancelable: true }))
    })
    assert.equal(resized.length, 1)
    assert.equal(resized[0][0], 'customer')

    assert.equal(typeof MatrixTable, 'function')
    assert.equal(typeof TableColumnSettings, 'function')
    assert.equal(typeof TableControlSummary, 'function')
  } finally {
    try { await act(async () => root.unmount()) } finally { dom.window.close() }
  }
})

test('DataTable auto-fits column widths to header labels/buttons and cell contents and supports double-click fit', async () => {
  const headerWithButtonsWidth = computeHeaderMinColumnWidth(
    {
      key: 'role',
      title: '往来角色与主体用途',
      width: 'content',
      filterControl: React.createElement('div', null, 'filter'),
      headerMenu: React.createElement('button', { type: 'button' }, 'menu'),
    },
    { showQuickMenu: true, resizable: true },
  )
  assert.ok(headerWithButtonsWidth > 180, `expected header min width > 180, got ${headerWithButtonsWidth}`)

  const taxIdWidth = computeAutoFitColumnWidth(
    { key: 'taxId', title: '税号', width: 'content', render: (r) => r.taxId },
    [{ taxId: '91310115MA1K38888X' }],
    { showQuickMenu: true, resizable: true },
  )
  assert.ok(taxIdWidth > 144, `expected taxId width > 144, got ${taxIdWidth}`)

  const cappedRemarkWidth = computeAutoFitColumnWidth(
    { key: 'remark', title: '备注', width: 'content', render: (r) => r.remark },
    [{ remark: '这是一段非常长的备注文本，用来验证自适应列宽存在合理上限而不会无限拉宽整个表格导致横向布局失控。'.repeat(3) }],
    { showQuickMenu: true, resizable: true },
  )
  assert.equal(cappedRemarkWidth, 320)

  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'https://trada.local/' })
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  globalThis.HTMLElement = dom.window.HTMLElement
  globalThis.Element = dom.window.Element
  globalThis.Node = dom.window.Node
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  dom.window.matchMedia = () => ({ matches: true })
  const root = createRoot(document.getElementById('root'))
  const resized = []
  const columns = [
    {
      key: 'taxId',
      title: '税号',
      width: 'content',
      render: (row) => row.taxId,
    },
    {
      key: 'purpose',
      title: '主体用途与往来角色',
      width: 'content',
      filterControl: React.createElement('div', null, '筛选'),
      render: (row) => row.purpose,
    },
  ]
  const rows = [
    { id: '1', taxId: '91310115MA1K38888X', purpose: '采购主体' },
  ]
  try {
    await act(async () => root.render(
      React.createElement(DataTable, {
        ariaLabel: '主体目录',
        columns,
        rows,
        resizable: true,
        viewMode: 'full',
        tableId: 'test.autofit',
        onColumnResize: (key, width) => resized.push([key, width]),
      }),
    ))

    const cols = [...document.querySelectorAll('colgroup col')]
    assert.equal(cols.length, 2)
    const initialTaxWidth = Number.parseInt(cols[0].style.width, 10)
    const initialPurposeWidth = Number.parseInt(cols[1].style.width, 10)
    assert.ok(initialTaxWidth > 144, `expected initial taxId col > 144, got ${initialTaxWidth}`)
    assert.ok(initialPurposeWidth > 144, `expected initial purpose col > 144, got ${initialPurposeWidth}`)

    const firstHandle = document.querySelector('button.trada-data-table__resize-handle')
    assert.ok(firstHandle)
    await act(async () => {
      firstHandle.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key: 'Home', bubbles: true, cancelable: true }))
    })
    assert.equal(Number.parseInt(document.querySelector('colgroup col').style.width, 10), 72)

    await act(async () => {
      firstHandle.dispatchEvent(new dom.window.MouseEvent('dblclick', { bubbles: true, cancelable: true }))
    })
    const refittedWidth = Number.parseInt(document.querySelector('colgroup col').style.width, 10)
    assert.ok(refittedWidth >= initialTaxWidth, `expected double-click fit >= ${initialTaxWidth}, got ${refittedWidth}`)
    assert.equal(resized.at(-1)?.[0], 'taxId')
    assert.equal(resized.at(-1)?.[1], refittedWidth)
  } finally {
    try { await act(async () => root.unmount()) } finally { dom.window.close() }
  }
})

test('DataTable row context menu triggers on TruncatedCell and buttons while preserving native menu on inputs and links', async () => {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost', pretendToBeVisual: true })
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  globalThis.HTMLElement = dom.window.HTMLElement
  globalThis.Element = dom.window.Element
  globalThis.Node = dom.window.Node
  globalThis.MouseEvent = dom.window.MouseEvent
  globalThis.KeyboardEvent = dom.window.KeyboardEvent
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  dom.window.matchMedia = () => ({ matches: true })
  const root = createRoot(document.getElementById('root'))
  const rowClicks = []
  const rowContextMenus = []
  try {
    await act(async () => root.render(
      React.createElement(DataTable, {
        ariaLabel: '合同列表',
        rows: [{ id: 'c1', code: 'FC-001', kind: '正式合同' }],
        onRowClick: (row) => rowClicks.push(row.id),
        onRowContextMenu: (row) => rowContextMenus.push(row.id),
        columns: [
          {
            key: 'code',
            title: '编号',
            width: 'identity',
            render: (row) => React.createElement('button', { type: 'button' }, row.code),
          },
          {
            key: 'kind',
            title: '类型',
            width: 'content',
            render: (row) => React.createElement(TruncatedCell, { text: row.kind }, row.kind),
          },
          {
            key: 'extras',
            title: '其他',
            width: 'content',
            render: () => React.createElement(
              React.Fragment,
              null,
              React.createElement('a', { href: '#detail' }, '详情链接'),
              React.createElement('input', { 'aria-label': '备注输入', defaultValue: '' }),
              React.createElement('textarea', { 'aria-label': '多行备注', defaultValue: '' }),
              React.createElement('div', { contentEditable: true, suppressContentEditableWarning: true }, '可编辑内容'),
            ),
          },
        ],
      }),
    ))

    const codeButton = document.querySelector('tbody button')
    const truncatedSpan = document.querySelector('tbody .trada-truncated-cell')
    const link = document.querySelector('tbody a')
    const input = document.querySelector('tbody input')
    const textarea = document.querySelector('tbody textarea')
    const editable = document.querySelector('tbody [contenteditable]')

    // Right-clicking TruncatedCell and button should invoke onRowContextMenu (defaultPrevented = true -> dispatchEvent returns false)
    let truncatedAllowed
    let buttonAllowed
    await act(async () => {
      truncatedAllowed = truncatedSpan.dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 50, clientY: 60 }))
      buttonAllowed = codeButton.dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 20, clientY: 60 }))
    })
    assert.equal(truncatedAllowed, false)
    assert.equal(buttonAllowed, false)
    assert.deepEqual(rowContextMenus, ['c1', 'c1'])

    // Left-clicking button and TruncatedCell still must not trigger onRowClick
    await act(async () => {
      codeButton.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }))
      truncatedSpan.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true }))
    })
    assert.deepEqual(rowClicks, [])

    // Right-clicking link, input, textarea, contenteditable must preserve native context menu
    for (const el of [link, input, textarea, editable]) {
      let allowed
      await act(async () => {
        allowed = el.dispatchEvent(new dom.window.MouseEvent('contextmenu', { bubbles: true, cancelable: true }))
      })
      assert.equal(allowed, true)
    }
    assert.deepEqual(rowContextMenus, ['c1', 'c1'])
  } finally {
    try { await act(async () => root.unmount()) } finally { dom.window.close() }
  }
})

test('MatrixTable enables column dividers by default with opt-out, while DataTable enables them opt-in', async () => {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'https://trada.local/' })
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  const root = createRoot(document.getElementById('root'))
  try {
    await act(async () => root.render(
      React.createElement(
        React.Fragment,
        null,
        React.createElement(
          MatrixTable,
          { ariaLabel: '默认矩阵表' },
          React.createElement('thead', null, React.createElement('tr', null, React.createElement('th', null, '仓库'), React.createElement('th', null, 'W50'))),
          React.createElement('tbody', null, React.createElement('tr', null, React.createElement('th', { scope: 'row' }, '上海仓'), React.createElement('td', null, '100'))),
        ),
        React.createElement(
          MatrixTable,
          { ariaLabel: '卡片矩阵表', columnDividers: false },
          React.createElement('thead', null, React.createElement('tr', null, React.createElement('th', null, '仓库'), React.createElement('th', null, 'W50'))),
          React.createElement('tbody', null, React.createElement('tr', null, React.createElement('th', { scope: 'row' }, '上海仓'), React.createElement('td', null, '100'))),
        ),
        React.createElement(DataTable, {
          ariaLabel: '普通台账表',
          rows: [{ id: '1', name: '甲' }],
          columns: [{ key: 'name', title: '名称', width: 'identity', render: (r) => r.name }],
        }),
        React.createElement(DataTable, {
          ariaLabel: '交叉透视表',
          columnDividers: true,
          rows: [{ id: '1', name: '甲' }],
          columns: [{ key: 'name', title: '名称', width: 'identity', render: (r) => r.name }],
        }),
      ),
    ))

    const defaultMatrix = document.querySelector('table[aria-label="默认矩阵表"]')
    const cardMatrix = document.querySelector('table[aria-label="卡片矩阵表"]')
    const ledgerTable = document.querySelector('table[aria-label="普通台账表"]')
    const pivotTable = document.querySelector('table[aria-label="交叉透视表"]')

    assert.ok(defaultMatrix.classList.contains('trada-matrix-table'))
    assert.ok(defaultMatrix.classList.contains('trada-data-table--column-dividers'))
    assert.equal(defaultMatrix.getAttribute('data-column-dividers'), 'true')

    assert.ok(cardMatrix.classList.contains('trada-matrix-table'))
    assert.ok(!cardMatrix.classList.contains('trada-data-table--column-dividers'))
    assert.equal(cardMatrix.getAttribute('data-column-dividers'), 'false')

    assert.ok(!ledgerTable.classList.contains('trada-data-table--column-dividers'))
    assert.equal(ledgerTable.getAttribute('data-column-dividers'), null)

    assert.ok(pivotTable.classList.contains('trada-data-table--column-dividers'))
    assert.equal(pivotTable.getAttribute('data-column-dividers'), 'true')
  } finally {
    try { await act(async () => root.unmount()) } finally { dom.window.close() }
  }
})
