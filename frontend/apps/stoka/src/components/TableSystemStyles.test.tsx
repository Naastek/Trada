// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { render, screen, within } from '@testing-library/react'
import { expect, it } from 'vitest'
import { DataTable } from './TableSystem'

it('keeps controlled headers sticky after the application table styles load', () => {
  const style = document.createElement('style')
  // Reproduce the import order that previously replaced sticky with relative.
  style.textContent = [
    resolve(__dirname, 'tableEnhancements.css'),
    resolve(__dirname, '../styles/tables.css'),
    resolve(__dirname, '../styles/trada-redesign.css'),
  ].map((file) => readFileSync(file, 'utf8')).join('\n')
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

it('keeps the supply-demand resize handle and filter in the title row without changing sticky geometry', () => {
  const style = document.createElement('style')
  style.textContent = [
    resolve(__dirname, 'tableEnhancements.css'),
    resolve(__dirname, '../pages/workbench/SupplyDemandTablePage.css'),
    resolve(__dirname, '../styles/tables.css'),
    resolve(__dirname, '../styles/trada-redesign.css'),
  ].map((file) => readFileSync(file, 'utf8')).join('\n')
  document.head.append(style)
  try {
    render(<section className="supply-demand-workspace"><DataTable ariaLabel="供需表头布局回归" controlMode virtualRows={{ height: 640 }} rows={[{ id: 'row' }]} onColumnResize={() => {}} columns={[
      { key: 'qty', title: '预计入仓', width: 'quantity', sortField: 'qty', filterControl: <span>筛选</span>, render: () => <button className="supply-demand-cell-action supply-demand-number">10</button> },
    ]} /></section>)
    const table = screen.getByRole('table', { name: '供需表头布局回归' })
    const filter = within(table).getByRole('button', { name: '预计入仓筛选' })
    const resize = within(table).getByRole('separator', { name: '调整预计入仓列宽' })
    expect(getComputedStyle(filter).gridRow).toBe('1')
    expect(getComputedStyle(filter).gridColumn).toBe('2')
    expect(getComputedStyle(resize).gridRow).toBe('1')
    expect(getComputedStyle(resize).gridColumn).toBe('3')
    expect(getComputedStyle(table.querySelector('thead')!).position).toBe('sticky')
    expect(getComputedStyle(table.querySelector('thead')!).top).toBe('0px')
    expect(getComputedStyle(within(table).getByRole('button', { name: '10' })).textAlign).toBe('right')
  } finally { style.remove() }
})
