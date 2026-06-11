// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { DataTable, TableFilterSelect } from './DataTable'

describe('DataTable column controls', () => {
  it('opens a column filter menu from the matching header filter button', async () => {
    const user = userEvent.setup()
    const onSort = vi.fn()
    const onFilterChange = vi.fn()

    render(
      <DataTable
        ariaLabel="库存表"
        rows={[{ id: '1', warehouse: '上海仓', quantity: '20' }]}
        controlMode
        sort={{ field: 'warehouse', direction: 'asc' }}
        onSort={onSort}
        controlSummary={<span>排序：仓库升序</span>}
        columns={[
          {
            key: 'warehouse',
            title: '仓库',
            sortField: 'warehouse',
            filterControl: (
              <TableFilterSelect
                label="筛选仓库"
                value=""
                onChange={onFilterChange}
                options={[{ value: 'WH-001', label: '上海仓' }]}
                allLabel="全部仓库"
              />
            ),
            render: (row) => String(row.warehouse),
          },
          {
            key: 'quantity',
            title: '数量',
            sortField: 'quantity',
            render: (row) => String(row.quantity),
          },
        ]}
      />,
    )

    const table = screen.getByRole('table', { name: '库存表' })
    const warehouseHeader = within(table).getByRole('columnheader', { name: /仓库/ })
    expect(within(warehouseHeader).queryByRole('combobox', { name: '筛选仓库' })).not.toBeInTheDocument()
    const filterButton = within(warehouseHeader).getByRole('button', { name: '仓库筛选' })
    expect(filterButton).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText('点列名排序，点漏斗筛选')).not.toBeInTheDocument()

    await user.click(filterButton)

    expect(within(warehouseHeader).queryByRole('group', { name: '仓库筛选选单' })).not.toBeInTheDocument()
    const menu = screen.getByRole('group', { name: '仓库筛选选单' })
    expect(menu).toHaveClass('table-header-filter--popover')
    expect(menu).toHaveClass('table-filter-layer')
    expect(within(menu).queryByRole('combobox', { name: '筛选仓库' })).not.toBeInTheDocument()
    expect(within(menu).getByRole('listbox', { name: '筛选仓库' })).toBeInTheDocument()
    expect(within(menu).getByRole('option', { name: '全部仓库' })).toHaveAttribute('aria-selected', 'true')
    const warehouseOption = within(menu).getByRole('option', { name: '上海仓' })
    expect(filterButton).toHaveAttribute('aria-expanded', 'true')

    await user.click(warehouseOption)

    expect(onFilterChange).toHaveBeenCalledWith('WH-001')
    expect(screen.queryByRole('group', { name: '仓库筛选选单' })).not.toBeInTheDocument()

    await user.click(within(table).getByRole('button', { name: '数量' }))

    expect(onSort).toHaveBeenCalledWith('quantity')
  })

  it('marks the column filter button as active when a filter is selected', () => {
    render(
      <DataTable
        ariaLabel="库存表"
        rows={[{ id: '1', warehouse: '上海仓' }]}
        controlMode
        columns={[
          {
            key: 'warehouse',
            title: '仓库',
            sortField: 'warehouse',
            filterActive: true,
            filterControl: (
              <TableFilterSelect
                label="筛选仓库"
                value="WH-001"
                onChange={() => undefined}
                options={[{ value: 'WH-001', label: '上海仓' }]}
                allLabel="全部仓库"
              />
            ),
            render: (row) => String(row.warehouse),
          },
        ]}
      />,
    )

    const filterButton = within(screen.getByRole('columnheader', { name: /仓库/ })).getByRole('button', { name: '仓库筛选，已筛选' })
    expect(filterButton).toHaveClass('table-filter-button--active')
    expect(filterButton).toHaveAttribute('title', '仓库已筛选')
    expect(screen.queryByRole('combobox', { name: '筛选仓库' })).not.toBeInTheDocument()
  })
})
