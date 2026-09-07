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
