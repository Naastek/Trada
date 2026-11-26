// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { render, screen, within } from '@testing-library/react'
import { expect, it } from 'vitest'
import { DataTable } from './TableSystem'
import { readStokaRedesignCss } from '../../tests/fixtures/stokaCssSources'

it('keeps controlled headers sticky after the application table styles load', () => {
  const style = document.createElement('style')
  // Reproduce the import order that previously replaced sticky with relative.
  style.textContent = [
    resolve(__dirname, 'tableEnhancements.css'),
    resolve(__dirname, '../styles/tables.css'),
    resolve(__dirname, '../styles/trada-redesign.css'),
  ].map((file) => file.endsWith('/trada-redesign.css') ? readStokaRedesignCss() : readFileSync(file, 'utf8')).join('\n')
  document.head.append(style)
  try {
    render(<DataTable ariaLabel="固定表头样式回归" controlMode virtualRows={{ height: 640 }} rows={Array.from({ length: 100 }, (_, i) => ({ id: String(i) }))}
      rowGroupPath={() => [{ key: 'east', label: '华东' }]} columns={[
      { key: 'warehouse', title: '仓库', width: 'identity', pinned: true, render: () => '仓库甲' },
      { key: 'product', title: '产品', width: 'identity', pinned: true, render: () => '产品甲' },
    ]} />)
    const table = screen.getByRole('table', { name: '固定表头样式回归' })
    expect(getComputedStyle(table.querySelector('.data-table-group-row th')!).paddingTop).toBe('0px')
    expect(getComputedStyle(table.querySelector('.data-table-virtual-spacer td')!).paddingTop).toBe('0px')
    expect(getComputedStyle(table.parentElement!).maxHeight).toBe('var(--table-virtual-height, 560px)')
    for (const name of ['仓库', '产品']) {
      const header = within(table).getByRole('columnheader', { name })
      expect(getComputedStyle(header).position).toBe('sticky')
    }
  } finally {
    style.remove()
  }
})

it('keeps supply-demand filters beside titles and resize handles at the cell boundary', () => {
  const style = document.createElement('style')
  style.textContent = [
    resolve(__dirname, 'tableEnhancements.css'),
    resolve(__dirname, '../pages/workbench/SupplyDemandTablePage.css'),
    resolve(__dirname, '../styles/tables.css'),
    resolve(__dirname, '../styles/trada-redesign.css'),
  ].map((file) => file.endsWith('/trada-redesign.css') ? readStokaRedesignCss() : readFileSync(file, 'utf8')).join('\n')
  document.head.append(style)
  try {
    render(<section className="supply-demand-workspace"><DataTable ariaLabel="供需表头布局回归" controlMode virtualRows={{ height: 640 }} rows={[{ id: 'row' }]} onColumnResize={() => {}} columns={[
      { key: 'qty', title: '预计入仓', width: 'quantity', sortField: 'qty', filterControl: <span>筛选</span>, render: () => <button className="supply-demand-cell-action supply-demand-number">10</button> },
    ]} /></section>)
    const table = screen.getByRole('table', { name: '供需表头布局回归' })
    const filter = within(table).getByRole('button', { name: '预计入仓筛选' })
    const resize = within(table).getByRole('separator', { name: '调整预计入仓列宽' })
    expect(filter.parentElement).toHaveClass('table-header-title-row')
    expect(resize.parentElement?.tagName).toBe('TH')
    expect(getComputedStyle(resize).position).toBe('absolute')
    expect(getComputedStyle(resize).right).toBe('0px')
    expect(getComputedStyle(table.querySelector('thead')!).position).toBe('sticky')
    expect(getComputedStyle(table.querySelector('thead')!).top).toBe('0px')
    expect(getComputedStyle(within(table).getByRole('button', { name: '10' })).textAlign).toBe('right')
  } finally { style.remove() }
})


it.each(['', 'plan-analysis-workspace', 'supply-demand-workspace'])(
  'keeps filters in a two-slot grid and resize handles outside its flow in %s', (className) => {
    const style = document.createElement('style')
    style.textContent = [
      resolve(__dirname, 'tableEnhancements.css'),
      resolve(__dirname, '../pages/workbench/SupplyDemandTablePage.css'),
      resolve(__dirname, '../pages/analytics/PlanAnalysisPage.css'),
      resolve(__dirname, '../styles/tables.css'),
      resolve(__dirname, '../styles/trada-redesign.css'),
    ].map((file) => file.endsWith('/trada-redesign.css') ? readStokaRedesignCss() : readFileSync(file, 'utf8')).join('\n')
    document.head.append(style)
    try {
      render(<section className={className}><DataTable ariaLabel="多维表头布局回归" controlMode onColumnResize={() => {}} rows={[{ id: 'row' }]} columns={[
        { key: 'qty', title: '计划量（吨）', width: 'quantity', pixelWidth: 96, sortField: 'qty', filterControl: <span>筛选</span>, render: () => '10' },
        { key: 'period', title: '周期', width: 'status', render: () => '进行中' },
      ]} /></section>)
      const table = screen.getByRole('table', { name: '多维表头布局回归' })
      for (const header of table.querySelectorAll('thead th')) {
        const row = header.querySelector('.table-header-title-row')!
        expect(getComputedStyle(row).gridTemplateColumns).toBe('minmax(0, 1fr) 28px')
        expect(row.children).toHaveLength(2)
        const filter = row.querySelector('.table-filter-button, .table-filter-placeholder')!
        expect(row.lastElementChild).toBe(filter)
        const resize = header.querySelector('.data-table-column-resize-handle')!
        expect(getComputedStyle(resize).position).toBe('absolute')
        expect(getComputedStyle(resize).right).toBe('0px')
        expect(getComputedStyle(resize).margin).toBe('0px')
        // Tab order follows the visible title / filter / resize order.
        expect(header.lastElementChild).toBe(resize)
        const title = row.querySelector('.table-header-title')!
        expect(getComputedStyle(title).minWidth).toBe('0px')
        expect(getComputedStyle(title).whiteSpace).toBe('normal')
      }
    } finally { style.remove() }
  },
)

it('lays out resize handles for plain pivot headers and separates pinned cells without a drop shadow', () => {
  const style = document.createElement('style')
  style.textContent = [
    resolve(__dirname, 'tableEnhancements.css'),
    resolve(__dirname, '../styles/tables.css'),
    resolve(__dirname, '../styles/trada-redesign.css'),
  ].map((file) => file.endsWith('/trada-redesign.css') ? readStokaRedesignCss() : readFileSync(file, 'utf8')).join('\n')
    // jsdom does not resolve custom properties inside border shorthands.
    .replaceAll('var(--color-border-medium)', '#ccc')
  document.head.append(style)
  try {
    render(<DataTable ariaLabel="交叉表头回归" onColumnResize={() => {}} rows={[{ id: 'row' }]} columns={[
      { key: 'customer', title: '客户', width: 'identity', pinned: true, render: () => '客户甲', footer: '合计' },
      { key: 'month', title: '2026-09', width: 'quantity', render: () => '10' },
    ]} />)
    const table = screen.getByRole('table', { name: '交叉表头回归' })
    for (const header of table.querySelectorAll('thead th')) {
      const resize = header.querySelector('.data-table-column-resize-handle')!
      expect(resize.parentElement).toBe(header)
      expect(getComputedStyle(resize).position).toBe('absolute')
      expect(getComputedStyle(resize).right).toBe('0px')
      expect(getComputedStyle(header).position).toBe(header.classList.contains('data-table-column--pinned') ? 'sticky' : 'relative')
    }
    // The footer retains its existing inset top rule; only the frozen strip's
    // lateral drop shadow is removed.
    for (const cell of table.querySelectorAll('thead .data-table-column--pinned, tbody .data-table-column--pinned')) {
      expect(getComputedStyle(cell).boxShadow).toBe('none')
      expect(getComputedStyle(cell).borderRightWidth).toBe('1px')
      expect(getComputedStyle(cell).borderRightStyle).toBe('solid')
    }
  } finally { style.remove() }
})

it('enables readable auto min-width and sticky first column by default when no columns are pinned', () => {
  const style = document.createElement('style')
  style.textContent = [
    resolve(__dirname, 'tableEnhancements.css'),
    resolve(__dirname, '../styles/tables.css'),
    resolve(__dirname, '../styles/trada-redesign.css'),
  ].map((file) => file.endsWith('/trada-redesign.css') ? readStokaRedesignCss() : readFileSync(file, 'utf8')).join('\n')
  document.head.append(style)
  try {
    render(
      <DataTable
        ariaLabel="默认首列冻结回归"
        rows={[{ id: '1', name: '客户甲', qty: '120', date: '2026-11-27' }]}
        columns={[
          { key: 'name', title: '客户', width: 'identity', render: (row) => String(row.name) },
          { key: 'qty', title: '数量', width: 'quantity', render: (row) => String(row.qty) },
          { key: 'date', title: '日期', width: 'date', render: (row) => String(row.date) },
        ]}
      />,
    )
    const table = screen.getByRole('table', { name: '默认首列冻结回归' })
    expect(table).toHaveAttribute('data-sticky-first-col', 'true')
    expect(table).toHaveClass('trada-data-table--sticky-first-col')
    expect(table.style.getPropertyValue('--trada-data-table-auto-min-width')).toBe('27.5rem')
    const firstHeader = within(table).getByRole('columnheader', { name: '客户' })
    const firstCell = within(table).getByRole('cell', { name: '客户甲' })
    expect(getComputedStyle(firstHeader).position).toBe('sticky')
    expect(getComputedStyle(firstCell).position).toBe('sticky')
  } finally { style.remove() }
})
