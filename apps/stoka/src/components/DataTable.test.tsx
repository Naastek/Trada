// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { DataTable, TableFilterSelect } from './DataTable'

describe('DataTable column controls', () => {
  it('opens a column filter menu from the matching header filter button', async () => {
    const user = userEvent.setup()
    const onSort = vi.fn()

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
                onChange={() => undefined}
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

    expect(within(warehouseHeader).getByRole('combobox', { name: '筛选仓库' })).toBeInTheDocument()
    expect(filterButton).toHaveAttribute('aria-expanded', 'true')

    await user.click(within(table).getByRole('button', { name: '数量' }))

    expect(onSort).toHaveBeenCalledWith('quantity')
  })
})
