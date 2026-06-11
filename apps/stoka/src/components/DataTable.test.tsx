// @vitest-environment jsdom
import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { DataTable, MatrixTable, TableFilterSelect } from './DataTable'

describe('DataTable column controls', () => {
  it('exports the table design system from component entry points', async () => {
    const dataTableModule = await import('./DataTable') as typeof import('./DataTable') & {
      TableSystem?: { DataTable: unknown; FilterSelect: unknown; ControlSummary: unknown; MatrixTable: unknown; classNames: { table: string; filterLayer: string } }
      tableSystemClassNames?: { table: string; filterLayer: string }
    }
    const primitivesModule = await import('./Primitives') as typeof import('./Primitives') & {
      TableSystem?: { DataTable: unknown; FilterSelect: unknown; ControlSummary: unknown; MatrixTable: unknown; classNames: { table: string; filterLayer: string } }
      tableSystemClassNames?: { table: string; filterLayer: string }
    }

    expect(dataTableModule.TableSystem?.DataTable).toBe(dataTableModule.DataTable)
    expect(dataTableModule.TableSystem?.FilterSelect).toBe(dataTableModule.TableFilterSelect)
    expect(dataTableModule.TableSystem?.ControlSummary).toBe(dataTableModule.TableControlSummary)
    expect(dataTableModule.TableSystem?.MatrixTable).toBe(dataTableModule.MatrixTable)
    expect(dataTableModule.tableSystemClassNames?.table).toBe('data-table')
    expect(dataTableModule.tableSystemClassNames?.filterLayer).toBe('table-filter-layer')
    expect(primitivesModule.TableSystem?.DataTable).toBe(primitivesModule.DataTable)
    expect(primitivesModule.TableSystem?.MatrixTable).toBe(primitivesModule.MatrixTable)
    expect(primitivesModule.tableSystemClassNames?.table).toBe('data-table')
  })

  it('renders matrix tables through the table system wrapper', () => {
    const { container } = render(
      <MatrixTable wrapClassName="coverage-table-wrap" tableClassName="coverage-overview-table" ariaLabel="供货矩阵">
        <thead>
          <tr>
            <th>客户 / SKU</th>
            <th>本周</th>
          </tr>
        </thead>
        <tbody>
          <tr>
            <th scope="row">重庆客户</th>
            <td>可供货</td>
          </tr>
        </tbody>
      </MatrixTable>,
    )

    expect(container.querySelector('.coverage-table-wrap')).toBeInTheDocument()
    expect(screen.getByRole('table', { name: '供货矩阵' })).toHaveClass('coverage-overview-table')
  })

  it('renders bulk selection actions inside the table control bar', async () => {
    const user = userEvent.setup()
    const onToggleAll = vi.fn()
    const onBulkDelete = vi.fn()

    render(
      <DataTable
        ariaLabel="订单表"
        rows={[{ id: '1', order: 'PICKUP-001' }]}
        bulkSelection={{
          selectAllLabel: '选择全部订单',
          selectedCount: 2,
          totalCount: 5,
          allSelected: false,
          onToggleAll,
          actions: [{
            key: 'delete',
            label: '删除所选订单',
            icon: <span aria-hidden="true">D</span>,
            variant: 'danger',
            onClick: onBulkDelete,
          }],
        }}
        columns={[
          { key: 'order', title: '订单', render: (row) => String(row.order) },
        ]}
      />,
    )

    const table = screen.getByRole('table', { name: '订单表' })
    const controlBar = table.closest('.table-shell')?.querySelector('.table-control-bar')
    expect(controlBar).toBeInstanceOf(HTMLElement)
    const controls = within(controlBar as HTMLElement)

    await user.click(controls.getByRole('checkbox', { name: '选择全部订单' }))
    expect(onToggleAll).toHaveBeenCalledTimes(1)
    expect(controls.getByText('已选择 2 / 5 条')).toBeInTheDocument()

    const deleteButton = controls.getByRole('button', { name: '删除所选订单' })
    expect(deleteButton).toHaveClass('danger-button')
    await user.click(deleteButton)
    expect(onBulkDelete).toHaveBeenCalledTimes(1)
  })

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
