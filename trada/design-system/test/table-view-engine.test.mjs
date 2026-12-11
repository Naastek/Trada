import assert from 'node:assert/strict'
import test from 'node:test'
import { tsImport } from 'tsx/esm/api'
import React, { act } from 'react'
import { JSDOM } from 'jsdom'

const initialDom = new JSDOM('<!doctype html>')
globalThis.window = initialDom.window
globalThis.document = initialDom.window.document
const { createRoot } = await import('react-dom/client')
const {
  DataTable,
  TableViewProvider,
  buildPresetViews,
  createDefaultTableViewConfig,
  createLocalStorageTableViewAdapter,
  processTableRows,
  reconcileTableViewConfig,
  reconcileTableViewSnapshot,
  resolveTableViewProtection,
} = await tsImport('../src/table.tsx', import.meta.url)

const SAMPLE_COLUMNS = [
  { key: 'code', title: '合同编号', width: 'identity', required: true, pixelWidth: 160, render: (r) => r.code },
  { key: 'customer', title: '客户', width: 'content', filterType: 'enum', pixelWidth: 140, render: (r) => r.customer },
  { key: 'status', title: '状态', width: 'status', filterType: 'enum', pixelWidth: 110, render: (r) => r.status },
  { key: 'amount', title: '金额', width: 'amount', numeric: true, pixelWidth: 130, render: (r) => String(r.amount) },
  { key: 'warehouse', title: '仓库', width: 'content', pixelWidth: 120, render: (r) => r.warehouse ?? '—' },
  { key: 'actions', title: '操作', width: 'actions', pinnedEnd: true, render: () => '详情' },
]

const SAMPLE_ROWS = [
  { id: '1', code: 'CT-001', customer: '塔斯汀', status: '正常履约', amount: 1200, warehouse: '上海仓' },
  { id: '2', code: 'CT-002', customer: '茶颜悦色', status: '余量预警', amount: 450, warehouse: '长沙仓' },
  { id: '3', code: 'CT-003', customer: '塔斯汀', status: '余量预警', amount: 800, warehouse: '' },
  { id: '4', code: 'CT-004', customer: '霸王茶姬', status: '已完结', amount: 2600, warehouse: '上海仓' },
]

function setupDom() {
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url: 'http://localhost', pretendToBeVisual: true })
  globalThis.window = dom.window
  globalThis.document = dom.window.document
  globalThis.HTMLElement = dom.window.HTMLElement
  globalThis.Element = dom.window.Element
  globalThis.Node = dom.window.Node
  globalThis.KeyboardEvent = dom.window.KeyboardEvent
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  dom.window.matchMedia = () => ({ matches: true })
  return dom
}

test('processTableRows handles search, multi-condition filters, multi-column sort and grouping', () => {
  const base = createDefaultTableViewConfig(SAMPLE_COLUMNS)

  // Search excludes action column and matches case-insensitively
  const searched = processTableRows(SAMPLE_ROWS, SAMPLE_COLUMNS, { ...base, search: 'ct-002' })
  assert.deepEqual(searched.rows.map((r) => r.code), ['CT-002'])

  // Multi-condition filter: customer == 塔斯汀 AND amount > 900
  const filtered = processTableRows(SAMPLE_ROWS, SAMPLE_COLUMNS, {
    ...base,
    filters: [
      { id: 'f1', field: 'customer', op: 'eq', value: '塔斯汀' },
      { id: 'f2', field: 'amount', op: 'gt', value: '900' },
    ],
  })
  assert.deepEqual(filtered.rows.map((r) => r.code), ['CT-001'])

  // isEmpty filter on warehouse
  const emptyWh = processTableRows(SAMPLE_ROWS, SAMPLE_COLUMNS, {
    ...base,
    filters: [{ id: 'f3', field: 'warehouse', op: 'isEmpty', value: '' }],
  })
  assert.deepEqual(emptyWh.rows.map((r) => r.code), ['CT-003'])

  // Multi-column sort: status asc then amount desc
  const sorted = processTableRows(SAMPLE_ROWS, SAMPLE_COLUMNS, {
    ...base,
    sorts: [
      { field: 'customer', direction: 'asc' },
      { field: 'amount', direction: 'desc' },
    ],
  })
  const tasingRows = sorted.rows.filter((r) => r.customer === '塔斯汀')
  assert.deepEqual(tasingRows.map((r) => r.amount), [1200, 800])

  // Grouping keeps rows contiguous per group with accurate counts
  const grouped = processTableRows(SAMPLE_ROWS, SAMPLE_COLUMNS, { ...base, groupBy: 'customer' })
  assert.equal(grouped.grouped, true)
  assert.equal(grouped.groupCounts.get('塔斯汀'), 2)
  assert.equal(grouped.groupCounts.get('茶颜悦色'), 1)
  assert.equal(grouped.groupCounts.get('霸王茶姬'), 1)
  assert.equal(grouped.rows[0].customer, '塔斯汀')
  assert.equal(grouped.rows[1].customer, '塔斯汀')
})

test('processTableRows filters ISO timestamps by Asia/Shanghai date and supports custom sortCompare', () => {
  const columns = [
    { key: 'name', title: '成员', width: 'identity', required: true, render: (r) => r.name },
    {
      key: 'activity',
      title: '最后活跃',
      width: 'date',
      filterType: 'date',
      getValue: (r) => r.lastActiveAt ?? '',
      sortCompare: (left, right, dir) => {
        if (left.isOnline !== right.isOnline) return left.isOnline ? -1 : 1
        const l = Date.parse(left.lastActiveAt || '') || 0
        const r = Date.parse(right.lastActiveAt || '') || 0
        return dir === 'asc' ? l - r : r - l
      },
      render: (r) => r.lastActiveAt ?? '从未登录',
    },
  ]
  const rows = [
    // 2026-12-10T16:30:00.000Z is 2026-12-11 00:30 in Asia/Shanghai (UTC previous day!)
    { id: '1', name: '凌晨活跃', isOnline: false, lastActiveAt: '2026-12-10T16:30:00.000Z' },
    // 2026-12-10T15:30:00.000Z is 2026-12-10 23:30 in Asia/Shanghai
    { id: '2', name: '昨晚活跃', isOnline: false, lastActiveAt: '2026-12-10T15:30:00.000Z' },
    { id: '3', name: '当前在线', isOnline: true, lastActiveAt: '2026-12-11T04:00:00.000Z' },
  ]
  const base = createDefaultTableViewConfig(columns)

  // Date filter eq 2026-12-11 matches both Shanghai 00:30 and 12:00, excluding Shanghai 2026-12-10 23:30
  const eqToday = processTableRows(rows, columns, {
    ...base,
    filters: [{ id: 'd1', field: 'activity', op: 'eq', value: '2026-12-11' }],
  })
  assert.deepEqual(eqToday.rows.map((r) => r.name), ['凌晨活跃', '当前在线'])

  // Custom sortCompare pins online users at top regardless of asc/desc
  const sortedAsc = processTableRows(rows, columns, {
    ...base,
    sorts: [{ field: 'activity', direction: 'asc' }],
  })
  assert.deepEqual(sortedAsc.rows.map((r) => r.name), ['当前在线', '昨晚活跃', '凌晨活跃'])
  const sortedDesc = processTableRows(rows, columns, {
    ...base,
    sorts: [{ field: 'activity', direction: 'desc' }],
  })
  assert.deepEqual(sortedDesc.rows.map((r) => r.name), ['当前在线', '凌晨活跃', '昨晚活跃'])
})

test('reconcileTableViewConfig and reconcileTableViewSnapshot survive schema drift and protect required columns', () => {
  const reconciled = reconcileTableViewConfig(SAMPLE_COLUMNS, {
    colOrder: ['deleted_col', 'amount', 'code'],
    hiddenCols: ['code', 'warehouse', 'deleted_col'],
    frozenCols: ['code', 'warehouse', 'actions', 'deleted_col'],
    groupBy: 'deleted_col',
    sorts: [
      { field: 'deleted_col', direction: 'asc' },
      { field: 'amount', direction: 'desc' },
    ],
  })

  // Deleted columns removed, newly existing columns appended
  assert.deepEqual(reconciled.colOrder, ['amount', 'code', 'customer', 'status', 'warehouse', 'actions'])
  // Required column `code` cannot be hidden
  assert.deepEqual(reconciled.hiddenCols, ['warehouse'])
  // Hidden column `warehouse` and pinnedEnd `actions` cannot be frozen
  assert.deepEqual(reconciled.frozenCols, ['code'])
  assert.equal(reconciled.groupBy, null)
  assert.deepEqual(reconciled.sorts, [{ field: 'amount', direction: 'desc' }])

  const presets = buildPresetViews(SAMPLE_COLUMNS, [{ id: 'default', name: '全部合同' }])
  const snap = reconcileTableViewSnapshot('pacta.contracts', SAMPLE_COLUMNS, presets, {
    schemaVersion: 1,
    tableId: 'pacta.contracts',
    activeViewId: 'missing-id',
    views: [{ id: 'custom-1', name: '我的视图', config: reconciled }],
  })
  assert.equal(snap.views.some((v) => v.id === 'default'), true)
  assert.equal(snap.views.some((v) => v.id === 'custom-1'), true)
  assert.equal(snap.activeViewId, 'default')
})

test('resolveTableViewProtection locks column order, visibility, grouping and views during inline editing', () => {
  const locked = resolveTableViewProtection({ inlineEditing: true })
  assert.equal(locked.inlineEditing, true)
  assert.equal(locked.lockColumnOrder, true)
  assert.equal(locked.lockColumnVisibility, true)
  assert.equal(locked.lockGrouping, true)
  assert.equal(locked.lockViews, true)
  assert.equal(locked.lockFreeze, false)

  const ro = resolveTableViewProtection(undefined, true)
  assert.equal(ro.readOnlyPersistence, true)
})

test('DataTable viewMode="off" preserves legacy rendering with zero view chrome', async () => {
  const dom = setupDom()
  const root = createRoot(document.getElementById('root'))
  try {
    await act(async () => {
      root.render(React.createElement(DataTable, { columns: SAMPLE_COLUMNS, rows: SAMPLE_ROWS }))
    })
    assert.equal(document.querySelector('[data-trada-table-viewbar]'), null)
    assert.equal(document.querySelector('[data-trada-table-ribbon]'), null)
    assert.equal(document.querySelector('.trada-data-table__header-menu-trigger'), null)
    assert.equal(document.querySelector('th[draggable="true"]'), null)
  } finally {
    try { await act(async () => root.unmount()) } finally { dom.window.close() }
  }
})

test('DataTable viewMode="full" supports header quick menu (sort, group, freeze, move, hide), dirty save and async adapter sync', async () => {
  const dom = setupDom()
  const root = createRoot(document.getElementById('root'))
  const localWrites = []
  const remoteSaves = []
  const adapter = {
    userLabel: '林知行',
    readLocal: () => null,
    writeLocal: (tableId, snap) => localWrites.push({ tableId, snap }),
    load: async () => null,
    save: async (tableId, snap) => {
      remoteSaves.push({ tableId, snap })
      return { ...snap, revision: remoteSaves.length }
    },
  }

  try {
    await act(async () => {
      root.render(
        React.createElement(
          TableViewProvider,
          { adapter },
          React.createElement(DataTable, {
            tableId: 'pacta.contracts',
            viewMode: 'full',
            columns: SAMPLE_COLUMNS,
            rows: SAMPLE_ROWS,
            presetViews: [{ id: 'default', name: '全部合同' }],
          }),
        ),
      )
    })

    // Layer 1 viewbar and Layer 2 ribbon exist
    assert.ok(document.querySelector('[data-trada-table-viewbar="true"]'))
    assert.ok(document.querySelector('[data-trada-table-ribbon="full"]'))
    assert.match(document.querySelector('.trada-table-sync-pill').textContent, /林知行/)

    // Non-pinnedEnd headers are draggable
    const codeTh = document.querySelector('th[data-col-key="code"]')
    const actionsTh = document.querySelector('th[data-col-key="actions"]')
    assert.equal(codeTh.getAttribute('draggable'), 'true')
    assert.equal(actionsTh.getAttribute('draggable'), null)

    // Open header quick menu on "客户" and group by it
    const customerMenuBtn = document.querySelector('button[aria-label="客户列快捷菜单"]')
    assert.ok(customerMenuBtn)
    await act(async () => { customerMenuBtn.click() })
    const groupAction = Array.from(document.querySelectorAll('[role="menuitem"]')).find((el) => el.textContent.includes('按此列分组'))
    assert.ok(groupAction)
    await act(async () => { groupAction.click() })

    // Collapsible group rows rendered
    const groupRows = document.querySelectorAll('.trada-data-table__group-row')
    assert.equal(groupRows.length, 3)

    // Collapse first group
    const firstGroupToggle = document.querySelector('button.trada-data-table__group-toggle')
    await act(async () => { firstGroupToggle.click() })
    assert.equal(firstGroupToggle.getAttribute('aria-expanded'), 'false')

    // Freeze only "客户" (2nd column) via header quick menu without freezing preceding columns or reordering
    await act(async () => { customerMenuBtn.click() })
    const freezeAction = Array.from(document.querySelectorAll('[role="menuitem"]')).find((el) => el.textContent.includes('冻结此列'))
    assert.ok(freezeAction)
    await act(async () => { freezeAction.click() })

    const headerKeys = [...document.querySelectorAll('thead th[data-col-key]')].map((el) => el.getAttribute('data-col-key'))
    assert.deepEqual(headerKeys, ['code', 'customer', 'status', 'amount', 'warehouse', 'actions'])

    const frozenHeaders = [...document.querySelectorAll('thead th[data-frozen="true"]')]
    assert.equal(frozenHeaders.length, 1)
    assert.equal(frozenHeaders[0].getAttribute('data-col-key'), 'customer')
    assert.equal(frozenHeaders[0].style.getPropertyValue('--trada-frozen-offset'), '0px')
    assert.equal(frozenHeaders[0].getAttribute('data-frozen-edge'), 'true')

    // Active chips rendered and view is dirty -> Save View persists to adapter
    assert.ok(document.querySelector('[data-trada-table-chips="true"]'))
    const saveBtn = Array.from(document.querySelectorAll('button')).find((b) => b.textContent.includes('保存视图'))
    assert.ok(saveBtn)
    await act(async () => { saveBtn.click() })

    assert.ok(localWrites.length >= 1)
    assert.equal(localWrites.at(-1).snap.revision, 1)
    assert.equal(remoteSaves.length, 1)
    assert.equal(remoteSaves[0].tableId, 'pacta.contracts')
    assert.equal(remoteSaves[0].snap.views[0].config.groupBy, 'customer')
    assert.deepEqual(remoteSaves[0].snap.views[0].config.frozenCols, ['customer'])
  } finally {
    try { await act(async () => root.unmount()) } finally { dom.window.close() }
  }
})

test('DataTable viewMode="compact" renders single-row console and inlineEditing protection locks drag & grouping', async () => {
  const dom = setupDom()
  const root = createRoot(document.getElementById('root'))
  const roWrites = []
  const roAdapter = {
    readOnly: true,
    readLocal: () => null,
    writeLocal: () => roWrites.push('local'),
    load: async () => null,
    save: async () => roWrites.push('remote'),
  }
  try {
    await act(async () => {
      root.render(
        React.createElement(DataTable, {
          tableId: 'folio.subtable',
          viewMode: 'compact',
          viewAdapter: roAdapter,
          viewProtection: { inlineEditing: true },
          columns: SAMPLE_COLUMNS,
          rows: SAMPLE_ROWS,
        }),
      )
    })

    // Compact mode omits Layer 1 viewbar and uses single-row compact ribbon
    assert.equal(document.querySelector('[data-trada-table-viewbar]'), null)
    assert.ok(document.querySelector('[data-trada-table-ribbon="compact"]'))

    // Inline editing locks header dragging and disables grouping button
    assert.equal(document.querySelector('th[draggable="true"]'), null)
    const groupBtn = Array.from(document.querySelectorAll('.trada-table-tool')).find((b) => b.textContent.includes('分组'))
    assert.ok(groupBtn)
    assert.equal(groupBtn.disabled, true)
    assert.equal(roWrites.length, 0)
  } finally {
    try { await act(async () => root.unmount()) } finally { dom.window.close() }
  }
})

test('createLocalStorageTableViewAdapter isolates by userId and respects readOnly', async () => {
  const dom = setupDom()
  try {
    const adapterA = createLocalStorageTableViewAdapter({ userId: 'u-a' })
    const adapterB = createLocalStorageTableViewAdapter({ userId: 'u-b' })
    const roAdapter = createLocalStorageTableViewAdapter({ userId: 'u-a', readOnly: true })
    const snap = {
      schemaVersion: 1,
      tableId: 't1',
      activeViewId: 'v1',
      views: [{ id: 'v1', name: 'A视图', config: createDefaultTableViewConfig(SAMPLE_COLUMNS) }],
    }
    await adapterA.save('t1', snap)
    assert.equal(adapterA.readLocal('t1')?.views[0].name, 'A视图')
    assert.equal(adapterB.readLocal('t1'), null)

    await roAdapter.save('t1', { ...snap, views: [{ id: 'v2', name: '被篡改', config: createDefaultTableViewConfig(SAMPLE_COLUMNS) }] })
    assert.equal(adapterA.readLocal('t1')?.views[0].name, 'A视图')
  } finally {
    dom.window.close()
  }
})

test('DataTable supports independent multi-column in-place freeze, progressive left-edge stacking on scroll, and horizontalWindow', async () => {
  const dom = setupDom()
  const root = createRoot(document.getElementById('root'))
  try {
    await act(async () => {
      root.render(
        React.createElement(DataTable, {
          tableId: 'pacta.freeze-in-place',
          viewMode: 'full',
          columns: SAMPLE_COLUMNS,
          rows: SAMPLE_ROWS,
          presetViews: [{ id: 'default', name: '全部合同' }],
        }),
      )
    })

    // Open Freeze popover and independently toggle "金额" (4th) then "客户" (2nd)
    const freezeToolBtn = Array.from(document.querySelectorAll('.trada-table-tool')).find((b) => b.textContent.includes('冻结'))
    assert.ok(freezeToolBtn)
    await act(async () => { freezeToolBtn.click() })

    const amountCheckbox = document.querySelector('[role="checkbox"][aria-label="冻结金额"]')
    const customerCheckbox = document.querySelector('[role="checkbox"][aria-label="冻结客户"]')
    assert.ok(amountCheckbox)
    assert.ok(customerCheckbox)
    await act(async () => { amountCheckbox.click() })
    await act(async () => { customerCheckbox.click() })

    // Columns stay in original order (in-place freeze), never hoisted to front
    const headerKeys = [...document.querySelectorAll('thead th[data-col-key]')].map((el) => el.getAttribute('data-col-key'))
    assert.deepEqual(headerKeys, ['code', 'customer', 'status', 'amount', 'warehouse', 'actions'])

    // Sticky offsets stack in original column order: customer (0px), amount (140px)
    const customerTh = document.querySelector('thead th[data-col-key="customer"]')
    const amountTh = document.querySelector('thead th[data-col-key="amount"]')
    assert.equal(customerTh.getAttribute('data-frozen'), 'true')
    assert.equal(amountTh.getAttribute('data-frozen'), 'true')
    assert.equal(customerTh.style.getPropertyValue('--trada-frozen-offset'), '0px')
    assert.equal(amountTh.style.getPropertyValue('--trada-frozen-offset'), '140px')
    assert.equal(amountTh.getAttribute('data-frozen-edge'), 'true')

    // Chips bar lists frozen columns in visible column order
    const chipsText = document.querySelector('[data-trada-table-chips="true"]')?.textContent ?? ''
    assert.match(chipsText, /2 列 \(客户、金额\)/)

    // Progressive data-frozen-edge as horizontal scroll passes each frozen column's natural position:
    // code=160, customer=140 (naturalLeft=160, offset=0 -> sticks at scrollLeft>=160)
    // status=110, amount=130 (naturalLeft=410, offset=140 -> sticks at scrollLeft>=270)
    const viewport = document.querySelector('.table-viewport')
    assert.ok(viewport)
    Object.defineProperty(viewport, 'clientWidth', { configurable: true, value: 600 })

    const scrollToX = async (x) => {
      Object.defineProperty(viewport, 'scrollLeft', { configurable: true, writable: true, value: x })
      await act(async () => {
        viewport.dispatchEvent(new dom.window.Event('scroll'))
      })
    }

    await scrollToX(100)
    assert.equal(document.querySelector('thead th[data-col-key="customer"]').getAttribute('data-frozen-edge'), null)
    assert.equal(document.querySelector('thead th[data-col-key="amount"]').getAttribute('data-frozen-edge'), null)

    await scrollToX(200)
    assert.equal(document.querySelector('thead th[data-col-key="customer"]').getAttribute('data-frozen-edge'), 'true')
    assert.equal(document.querySelector('thead th[data-col-key="amount"]').getAttribute('data-frozen-edge'), null)

    await scrollToX(300)
    assert.equal(document.querySelector('thead th[data-col-key="customer"]').getAttribute('data-frozen-edge'), null)
    assert.equal(document.querySelector('thead th[data-col-key="amount"]').getAttribute('data-frozen-edge'), 'true')

    // Clear all freeze from popover footer
    const clearAllBtn = Array.from(document.querySelectorAll('.trada-table-view-popover button')).find((b) => b.textContent.includes('取消全部冻结'))
    assert.ok(clearAllBtn)
    await act(async () => { clearAllBtn.click() })
    assert.equal(document.querySelectorAll('thead th[data-frozen="true"]').length, 0)

    // horizontalWindow keeps frozen column mounted in-place with preceding spacer when scrolled far right
    await act(async () => {
      root.render(
        React.createElement(DataTable, {
          columns: SAMPLE_COLUMNS,
          rows: SAMPLE_ROWS,
          pinnedColumns: ['customer'],
          horizontalWindow: { overscanPx: 0 },
        }),
      )
    })
    const vp2 = document.querySelector('.table-viewport')
    Object.defineProperty(vp2, 'clientWidth', { configurable: true, value: 460 })
    Object.defineProperty(vp2, 'scrollLeft', { configurable: true, writable: true, value: 350 })
    await act(async () => {
      vp2.dispatchEvent(new dom.window.Event('scroll'))
    })
    const ths = [...document.querySelectorAll('thead tr > th')]
    assert.equal(ths[0].classList.contains('trada-data-table__spacer'), true)
    assert.equal(ths[1].getAttribute('data-col-key'), 'customer')
    assert.equal(ths[1].getAttribute('data-frozen'), 'true')
  } finally {
    try { await act(async () => root.unmount()) } finally { dom.window.close() }
  }
})
