// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { render, screen, within } from '@testing-library/react'
import { expect, it } from 'vitest'
import { DataTable, MatrixTable } from './TableSystem'
import { readStokaRedesignCss } from '../../tests/fixtures/stokaCssSources'

function loadUnifiedTableCss(extraFiles: string[] = []): string {
  return [
    resolve(__dirname, '../../../../../trada/design-system/src/styles/components/table-viewport.css'),
    resolve(__dirname, '../../../../../trada/design-system/src/styles/components/data-table.css'),
    ...extraFiles,
    resolve(__dirname, '../styles/tables.css'),
    resolve(__dirname, '../styles/trada-redesign.css'),
  ].map((file) => (file.endsWith('/trada-redesign.css') ? readStokaRedesignCss() : readFileSync(file, 'utf8'))).join('\n')
}

it('keeps unified @trada/ui/table headers sticky, groups flush, and cells free of vertical borders', () => {
  const style = document.createElement('style')
  style.textContent = loadUnifiedTableCss()
  document.head.append(style)
  try {
    render(
      <DataTable
        ariaLabel="固定表头样式回归"
        virtualRows={{ height: 640 }}
        rows={Array.from({ length: 100 }, (_, i) => ({ id: String(i) }))}
        rowGroupPath={() => [{ key: 'east', label: '华东' }]}
        columns={[
          { key: 'warehouse', title: '仓库', width: 'identity', pinned: true, render: () => '仓库甲' },
          { key: 'product', title: '产品', width: 'identity', pinned: true, render: () => '产品甲' },
        ]}
      />,
    )
    const table = screen.getByRole('table', { name: '固定表头样式回归' })
    expect(getComputedStyle(table.querySelector('.trada-data-table__group-row th')!).paddingTop).toBe('0px')
    expect(getComputedStyle(table.querySelector('.trada-data-table__virtual-spacer td')!).paddingTop).toBe('0px')
    expect(getComputedStyle(table.parentElement!).maxHeight).toBe('var(--trada-table-virtual-height, 560px)')
    for (const name of ['仓库', '产品']) {
      const header = within(table).getByRole('columnheader', { name })
      expect(getComputedStyle(header).position).toBe('sticky')
      expect(getComputedStyle(header).borderLeftWidth).toBe('0px')
      expect(getComputedStyle(header).borderRightWidth).toBe('0px')
    }
  } finally {
    style.remove()
  }
})

it('keeps supply-demand filters beside titles and resize handles at the cell boundary', () => {
  const style = document.createElement('style')
  style.textContent = loadUnifiedTableCss([
    resolve(__dirname, '../pages/workbench/SupplyDemandTablePage.css'),
  ])
  document.head.append(style)
  try {
    render(
      <section className="supply-demand-workspace">
        <DataTable
          ariaLabel="供需表头布局回归"
          virtualRows={{ height: 640 }}
          rows={[{ id: 'row' }]}
          onSort={() => {}}
          onColumnResize={() => {}}
          columns={[
            { key: 'qty', title: '预计入仓', width: 'quantity', sortField: 'qty', filterControl: <span>筛选</span>, render: () => <button className="supply-demand-cell-action supply-demand-number">10</button> },
          ]}
        />
      </section>,
    )
    const table = screen.getByRole('table', { name: '供需表头布局回归' })
    const filter = within(table).getByRole('button', { name: '预计入仓筛选' })
    const resize = within(table).getByRole('separator', { name: '调整预计入仓列宽' })
    expect(filter.closest('.trada-data-table__header-inner')).not.toBeNull()
    expect(resize.parentElement?.tagName).toBe('TH')
    expect(getComputedStyle(resize).position).toBe('absolute')
    expect(getComputedStyle(table.querySelector('thead')!).position).toBe('sticky')
    expect(getComputedStyle(table.querySelector('thead')!).top).toBe('0px')
    expect(getComputedStyle(within(table).getByRole('button', { name: '10' })).textAlign).toBe('right')
  } finally {
    style.remove()
  }
})

it.each(['', 'plan-analysis-workspace', 'supply-demand-workspace'])(
  'keeps header inner layout and resize handles consistent in %s',
  (className) => {
    const style = document.createElement('style')
    style.textContent = loadUnifiedTableCss([
      resolve(__dirname, '../pages/workbench/SupplyDemandTablePage.css'),
      resolve(__dirname, '../pages/analytics/PlanAnalysisPage.css'),
    ])
    document.head.append(style)
    try {
      render(
        <section className={className}>
          <DataTable
            ariaLabel="多维表头布局回归"
            onSort={() => {}}
            onColumnResize={() => {}}
            rows={[{ id: 'row' }]}
            columns={[
              { key: 'qty', title: '计划量（吨）', width: 'quantity', pixelWidth: 96, sortField: 'qty', filterControl: <span>筛选</span>, render: () => '10' },
              { key: 'period', title: '周期', width: 'status', render: () => '进行中' },
            ]}
          />
        </section>,
      )
      const table = screen.getByRole('table', { name: '多维表头布局回归' })
      for (const header of table.querySelectorAll('thead th')) {
        expect(header.querySelector('.trada-data-table__header-inner')).not.toBeNull()
        const resize = header.querySelector('.trada-data-table__resize-handle')!
        expect(getComputedStyle(resize).position).toBe('absolute')
        expect(getComputedStyle(resize).margin).toBe('0px')
        expect(header.lastElementChild).toBe(resize)
      }
    } finally {
      style.remove()
    }
  },
)

it('enables readable auto min-width and sticky first column by default when no columns are pinned', () => {
  const style = document.createElement('style')
  style.textContent = loadUnifiedTableCss()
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
  } finally {
    style.remove()
  }
})

it('renders continuous 1px vertical column dividers across thead/tbody/tfoot in MatrixTable and opt-in columnDividers DataTable without affecting ordinary DataTable', () => {
  const style = document.createElement('style')
  style.textContent = loadUnifiedTableCss()
  document.head.append(style)
  try {
    render(
      <>
        <MatrixTable ariaLabel="矩阵竖线回归">
          <thead>
            <tr>
              <th data-col-divider="strong" rowSpan={2}>仓库</th>
              <th data-col-divider="strong" colSpan={2}>未来在途</th>
              <th rowSpan={2}>在途小计</th>
            </tr>
            <tr>
              <th>W50</th>
              <th data-col-divider="strong">W51</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row" data-col-divider="strong">上海仓</th>
              <td>100</td>
              <td data-col-divider="strong">200</td>
              <td>300</td>
            </tr>
          </tbody>
          <tfoot>
            <tr>
              <th scope="row" data-col-divider="strong">合计</th>
              <td>100</td>
              <td data-col-divider="strong">200</td>
              <td>300</td>
            </tr>
          </tfoot>
        </MatrixTable>
        <MatrixTable ariaLabel="无竖线卡片矩阵回归" columnDividers={false}>
          <thead>
            <tr>
              <th>仓库</th>
              <th>W50</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <th scope="row">上海仓</th>
              <td>100</td>
            </tr>
          </tbody>
        </MatrixTable>
        <DataTable
          ariaLabel="交叉透视竖线回归"
          columnDividers
          rows={[{ id: '1', name: '客户甲', qty: '120' }]}
          columns={[
            { key: 'name', title: '客户', width: 'identity', render: (row) => String(row.name) },
            { key: 'qty', title: '数量', width: 'quantity', render: (row) => String(row.qty) },
          ]}
        />
      </>,
    )

    const matrix = screen.getByRole('table', { name: '矩阵竖线回归' })
    const matrixWhHeader = within(matrix).getByRole('columnheader', { name: '仓库' })
    const matrixW50Header = within(matrix).getByRole('columnheader', { name: 'W50' })
    const matrixW51Header = within(matrix).getByRole('columnheader', { name: 'W51' })
    const matrixSummaryHeader = within(matrix).getByRole('columnheader', { name: '在途小计' })
    const matrixBodyCells = matrix.querySelectorAll('tbody tr > *')
    const matrixFootCells = matrix.querySelectorAll('tfoot tr > *')

    expect(getComputedStyle(matrixWhHeader).borderRightWidth).toBe('1px')
    expect(getComputedStyle(matrixW50Header).borderRightWidth).toBe('1px')
    expect(getComputedStyle(matrixW51Header).borderRightWidth).toBe('1px')
    expect(getComputedStyle(matrixSummaryHeader).borderRightWidth).toBe('0px')
    expect(getComputedStyle(matrixBodyCells[0]).borderRightWidth).toBe('1px')
    expect(getComputedStyle(matrixBodyCells[1]).borderRightWidth).toBe('1px')
    expect(getComputedStyle(matrixBodyCells[2]).borderRightWidth).toBe('1px')
    expect(getComputedStyle(matrixBodyCells[3]).borderRightWidth).toBe('0px')
    expect(getComputedStyle(matrixFootCells[0]).borderRightWidth).toBe('1px')
    expect(getComputedStyle(matrixFootCells[1]).borderRightWidth).toBe('1px')
    expect(getComputedStyle(matrixFootCells[2]).borderRightWidth).toBe('1px')
    expect(getComputedStyle(matrixFootCells[3]).borderRightWidth).toBe('0px')

    const cardMatrix = screen.getByRole('table', { name: '无竖线卡片矩阵回归' })
    expect(getComputedStyle(within(cardMatrix).getByRole('columnheader', { name: '仓库' })).borderRightWidth).toBe('0px')

    const pivot = screen.getByRole('table', { name: '交叉透视竖线回归' })
    expect(getComputedStyle(within(pivot).getByRole('columnheader', { name: '客户' })).borderRightWidth).toBe('1px')
    expect(getComputedStyle(within(pivot).getByRole('columnheader', { name: '数量' })).borderRightWidth).toBe('0px')
  } finally {
    style.remove()
  }
})
