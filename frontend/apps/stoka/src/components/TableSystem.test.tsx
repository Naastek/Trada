// @vitest-environment jsdom
import { useState } from 'react'
import { fireEvent, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import { moveTableSort, nextTableSort } from '../tableControls'
import { DataTable, MatrixTable, TableControlSummary, TableFilterSelect } from './TableSystem'

describe('DataTable column controls', () => {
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

    expect(container.querySelector('.coverage-table-wrap')).toHaveClass('table-viewport')
    expect(screen.getByRole('table', { name: '供货矩阵' })).toHaveClass('coverage-overview-table')
  })

  it('uses shared semantic geometry classes without taking over Stoka table appearance', () => {
    render(
      <DataTable
        ariaLabel="几何列宽表"
        rows={[{ id: '1', warehouse: '上海仓', quantity: '20', status: '正常', updatedAt: '2026-07-20' }]}
        columns={[
          { key: 'warehouse', title: '仓库', width: 'identity', render: (row) => String(row.warehouse) },
          { key: 'quantity', title: '数量', width: 'quantity', render: (row) => String(row.quantity) },
          { key: 'status', title: '状态', width: 'status', render: (row) => String(row.status) },
          { key: 'updatedAt', title: '更新', width: 'date', render: (row) => String(row.updatedAt) },
        ]}
      />,
    )

    const table = screen.getByRole('table', { name: '几何列宽表' })
    expect(table).toHaveClass('data-table--semantic')
    expect(table).not.toHaveClass('trada-data-table')
    const columns = table.querySelectorAll('col')
    expect(columns).toHaveLength(4)
    expect(columns[0]).toHaveClass('trada-data-table__column--identity')
    expect(columns[1]).toHaveClass('trada-data-table__column--quantity')
    expect(columns[2]).toHaveClass('trada-data-table__column--status')
    expect(columns[3]).toHaveClass('trada-data-table__column--date')
  })

  it('renders a sticky summary footer for the current rows', () => {
    render(
      <DataTable
        ariaLabel="库存合计表"
        rows={[
          { id: '1', warehouse: '上海仓', quantity: '20' },
          { id: '2', warehouse: '宁波仓', quantity: '7' },
        ]}
        columns={[
          { key: 'warehouse', title: '仓库', width: 'identity', footer: '合计', render: (row) => String(row.warehouse) },
          { key: 'quantity', title: '数量', width: 'quantity', footer: '27', render: (row) => String(row.quantity) },
        ]}
      />,
    )

    const table = screen.getByRole('table', { name: '库存合计表' })
    const summary = within(table).getByRole('row', { name: /筛选结果合计/ })
    expect(summary).toHaveTextContent('合计')
    expect(summary).toHaveTextContent('27')
    expect(summary.closest('tfoot')).toBeInTheDocument()
  })

  it('keeps headers and renders an empty dataset in the shared table empty state', () => {
    render(
      <DataTable
        ariaLabel="空库存表"
        empty="暂无库存记录"
        rows={[]}
        columns={[
          { key: 'warehouse', title: '仓库', width: 'identity', render: (row) => String(row.warehouse) },
          { key: 'quantity', title: '数量', width: 'quantity', render: (row) => String(row.quantity) },
        ]}
      />,
    )

    const table = screen.getByRole('table', { name: '空库存表' })
    expect(within(table).getByRole('columnheader', { name: '仓库' })).toBeInTheDocument()
    expect(within(table).getByRole('columnheader', { name: '数量' })).toBeInTheDocument()
    const emptyCell = within(table).getByRole('cell', { name: '暂无库存记录' })
    expect(emptyCell).toHaveAttribute('colspan', '2')
    expect(emptyCell).toHaveClass('trada-table-empty-state__cell')
    expect(emptyCell.closest('tr')).toHaveClass('trada-table-empty-state')
  })

  it('renders multi-level groups and lets the caller collapse a stable group key', async () => {
    const user = userEvent.setup()
    function GroupedTable() {
      const [collapsed, setCollapsed] = useState<Set<string>>(new Set())
      return (
        <DataTable
          ariaLabel="分组库存表"
          collapsedGroupKeys={collapsed}
          rowGroupPath={(row) => [
            { key: `warehouse\u001f${String(row.warehouse)}`, label: String(row.warehouse), summary: '2 个组合' },
            { key: `warehouse\u001f${String(row.warehouse)}\u001f${String(row.series)}`, label: String(row.series) },
          ]}
          onToggleGroup={(key) => setCollapsed((current) => {
            const next = new Set(current)
            if (next.has(key)) next.delete(key)
            else next.add(key)
            return next
          })}
          rows={[
            { id: '1', warehouse: '上海仓', series: 'A 系列', product: 'A-001' },
            { id: '2', warehouse: '上海仓', series: 'A 系列', product: 'A-002' },
          ]}
          columns={[{ key: 'product', title: '产品', width: 'identity', render: (row) => String(row.product) }]}
        />
      )
    }

    render(<GroupedTable />)
    const group = screen.getByRole('button', { name: '折叠 上海仓' })
    expect(group).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText('2 个组合')).toBeInTheDocument()
    expect(screen.getByText('A-001')).toBeInTheDocument()

    await user.click(group)

    expect(screen.getByRole('button', { name: '展开 上海仓' })).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText('A-001')).not.toBeInTheDocument()
    expect(screen.queryByText('A 系列')).not.toBeInTheDocument()
  })

  it('supports pointer-independent keyboard column resizing and keeps an identity column pinned', () => {
    const onColumnResize = vi.fn()
    render(
      <DataTable
        ariaLabel="可调列宽库存表"
        onColumnResize={onColumnResize}
        rows={[{ id: '1', warehouse: '上海仓', quantity: '20' }]}
        columns={[
          { key: 'warehouse', title: '仓库', width: 'identity', pinned: true, render: (row) => String(row.warehouse) },
          { key: 'quantity', title: '数量', width: 'quantity', render: (row) => String(row.quantity) },
        ]}
      />,
    )

    const table = screen.getByRole('table', { name: '可调列宽库存表' })
    const warehouseHeader = within(table).getByRole('columnheader', { name: /仓库/ })
    expect(warehouseHeader).toHaveClass('data-table-column--pinned')
    const resizeHandle = within(warehouseHeader).getByRole('separator', { name: '调整仓库列宽' })
    expect(resizeHandle).toHaveAttribute('aria-valuenow', '152')
    fireEvent.pointerDown(resizeHandle, { clientX: 100, pointerId: 1 })
    fireEvent.pointerMove(window, { clientX: 128, pointerId: 1 })
    fireEvent.pointerUp(window, { pointerId: 1 })
    expect(onColumnResize).toHaveBeenLastCalledWith('warehouse', 180)
    fireEvent.keyDown(resizeHandle, { key: 'ArrowRight' })
    expect(onColumnResize).toHaveBeenLastCalledWith('warehouse', 188)
    fireEvent.keyDown(resizeHandle, { key: 'Home' })
    expect(onColumnResize).toHaveBeenLastCalledWith('warehouse', 72)
  })

  it('windows non-pinned columns while retaining pinned columns and complete ARIA count', () => {
    const originalClientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth')
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => 420 })
    try {
      const columns = [
        { key: 'identity', title: '身份', width: 'identity' as const, pinned: true, render: (row: Record<string, unknown>) => String(row.identity) },
        ...Array.from({ length: 12 }, (_, index) => ({
          key: `period-${index}`,
          title: `周期 ${index}`,
          width: 'quantity' as const,
          groupTitle: `日期 ${Math.floor(index / 3)}`,
          pixelWidth: 120,
          render: (row: Record<string, unknown>) => String(row[`period-${index}`]),
        })),
      ]
      render(<DataTable ariaLabel="宽周期表" horizontalWindow={{ overscanPx: 0 }} rows={[{ id: '1', identity: '上海仓 / A', 'period-0': '0', 'period-11': '11' }]} columns={columns} />)
      const table = screen.getByRole('table', { name: '宽周期表' })
      expect(table).toHaveAttribute('aria-colcount', '13')
      expect(within(table).getByRole('columnheader', { name: '身份' })).toHaveClass('data-table-column--pinned')
      expect(within(table).getByRole('columnheader', { name: '周期 0' })).toBeInTheDocument()
      expect(within(table).queryByRole('columnheader', { name: '周期 11' })).not.toBeInTheDocument()
      expect(table.querySelectorAll('.data-table-horizontal-spacer')).not.toHaveLength(0)
    } finally {
      if (originalClientWidth) Object.defineProperty(HTMLElement.prototype, 'clientWidth', originalClientWidth)
      else delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth
    }
  })

  it('keeps controlled column widths and offsets in one fixed geometry through resizing', () => {
    render(<DataTable ariaLabel="固定列回归" controlMode onColumnResize={vi.fn()} rows={[{ id: 'one' }]} columns={[
      { key: 'warehouse', title: '仓库', width: 'identity', pinned: true, render: () => '很长的港口仓库名称' },
      { key: 'product', title: '产品', width: 'identity', pinned: true, render: () => '很长的产品名称' },
      { key: 'amount', title: '数量', width: 'quantity', render: () => '100' },
    ]} />)
    const table = screen.getByRole('table', { name: '固定列回归' })
    expect(table).toHaveStyle({ width: '424px', minWidth: '424px', tableLayout: 'fixed' })
    const product = within(table).getByRole('columnheader', { name: /产品/ })
    expect(product.style.getPropertyValue('--table-pinned-offset')).toBe('152px')
    fireEvent.keyDown(screen.getByRole('separator', { name: '调整仓库列宽' }), { key: 'ArrowRight' })
    expect(table).toHaveStyle({ width: '432px', minWidth: '432px' })
    expect(product.style.getPropertyValue('--table-pinned-offset')).toBe('160px')
    expect(table.querySelector('tbody td:nth-child(2)')?.getAttribute('style')).toContain('--table-pinned-offset: 160px')
  })

  it('restores controlled widths after a drag or keyboard resize when a saved layout resets', () => {
    function Host() {
      const [settings, setSettings] = useState<import('./TableSystem').TableColumnSettingsState>({})
      return <><button onClick={() => setSettings({})}>重置布局</button><DataTable
        ariaLabel="布局重置回归" columnSettings={settings}
        onColumnResize={(key, pixelWidth) => setSettings({ columns: { [key]: { pixelWidth } } })}
        rows={[{ id: 'one' }]} columns={[
          { key: 'warehouse', title: '仓库', width: 'identity', pinned: true, render: () => '仓库甲' },
          { key: 'amount', title: '数量', width: 'quantity', render: () => '1' },
        ]}
      /></>
    }
    render(<Host />)
    const resize = screen.getByRole('separator', { name: '调整仓库列宽' })
    fireEvent.keyDown(resize, { key: 'ArrowRight' })
    expect(resize).toHaveAttribute('aria-valuenow', '160')
    fireEvent.click(screen.getByRole('button', { name: '重置布局' }))
    expect(resize).toHaveAttribute('aria-valuenow', '152')
    expect(screen.getByRole('table', { name: '布局重置回归' })).toHaveStyle({ width: '272px' })
  })

  it('renders the full horizontal viewport after scrolling and releases oversized pinned strips', () => {
    const original = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth')
    let viewportWidth = 500
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', { configurable: true, get: () => viewportWidth })
    try {
      render(<DataTable ariaLabel="横向滚动回归" horizontalWindow={{ overscanPx: 0 }} rows={[{ id: 'one' }]} columns={[
        { key: 'warehouse', title: '仓库', width: 'identity', pinned: true, render: () => '仓库甲' },
        ...Array.from({ length: 20 }, (_, i) => ({ key: `p${i}`, title: `周期 ${i}`, width: 'quantity' as const, render: () => i })),
      ]} />)
      const table = screen.getByRole('table', { name: '横向滚动回归' })
      const viewport = table.parentElement!
      fireEvent.scroll(viewport, { target: { scrollLeft: 600 } })
      expect(within(table).getByRole('columnheader', { name: '周期 7' })).toBeInTheDocument()
      expect(table).toHaveStyle({ width: '2552px' })
      viewportWidth = 240
      fireEvent.scroll(viewport, { target: { scrollLeft: 0 } })
      expect(within(table).getByRole('columnheader', { name: '仓库' })).not.toHaveClass('data-table-column--pinned')
      viewportWidth = 500
      fireEvent.scroll(viewport)
      expect(within(table).getByRole('columnheader', { name: '仓库' })).toHaveClass('data-table-column--pinned')
    } finally {
      if (original) Object.defineProperty(HTMLElement.prototype, 'clientWidth', original)
      else delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth
    }
  })

  it('rejects unsafe partial semantic geometry instead of silently falling back to content width', () => {
    const unsafeColumns = [
      { key: 'warehouse', title: '仓库', width: 'identity', render: (row: Record<string, unknown>) => String(row.warehouse) },
      { key: 'quantity', title: '数量', render: (row: Record<string, unknown>) => String(row.quantity) },
    ] as unknown as Array<import('./TableSystem').DataTableColumn<Record<string, unknown>>>

    expect(() => render(
      <DataTable ariaLabel="不完整列宽表" rows={[{ id: '1', warehouse: '上海仓', quantity: '20' }]} columns={unsafeColumns} />,
    )).toThrow('DataTable requires an explicit semantic width for every column: quantity')
  })

  it('keeps conditional action columns aligned in both branches', () => {
    function ConditionalTable({ canEdit }: { canEdit: boolean }) {
      return (
        <DataTable
          ariaLabel={canEdit ? '可编辑条件表' : '只读条件表'}
          rows={[{ id: '1', warehouse: '上海仓', quantity: '20' }]}
          columns={[
            { key: 'warehouse', title: '仓库', width: 'identity', render: (row) => String(row.warehouse) },
            { key: 'quantity', title: '数量', width: 'quantity', render: (row) => String(row.quantity) },
            ...(canEdit ? [{ key: 'actions', title: '操作', width: 'actions' as const, render: () => <button type="button">编辑</button> }] : []),
          ]}
        />
      )
    }

    const { rerender } = render(<ConditionalTable canEdit />)
    expect(screen.getByRole('table', { name: '可编辑条件表' }).querySelectorAll('col')).toHaveLength(3)
    expect(screen.getByRole('table', { name: '可编辑条件表' }).querySelector('col:last-child')).toHaveClass('trada-data-table__column--actions')

    rerender(<ConditionalTable canEdit={false} />)
    expect(screen.getByRole('table', { name: '只读条件表' }).querySelectorAll('col')).toHaveLength(2)
  })

  it('adds formula hover affordances to numeric and dated table cells', async () => {
    const user = userEvent.setup()
    render(
      <DataTable
        ariaLabel="库存公式表"
        rows={[{ id: '1', quantity: '20.5', updatedAt: '2026-06-18', warehouse: '上海仓' }]}
        columns={[
          { key: 'warehouse', title: '仓库', width: 'identity', render: (row) => String(row.warehouse) },
          { key: 'quantity', title: '数量吨', width: 'quantity', render: (row) => String(row.quantity) },
          { key: 'updatedAt', title: '更新日期', width: 'date', render: (row) => String(row.updatedAt) },
        ]}
      />,
    )

    const table = screen.getByRole('table', { name: '库存公式表' })
    expect(within(table).getByText('上海仓').closest('.formula-value')).not.toBeInTheDocument()

    const quantity = within(table).getByText('20.5').closest('.formula-value')
    const updatedAt = within(table).getByText('2026-06-18').closest('.formula-value')
    expect(quantity).toBeInTheDocument()
    expect(updatedAt).toBeInTheDocument()
    expect(quantity).not.toHaveStyle('border-bottom: 1px dotted')

    await user.hover(within(table).getByText('20.5'))
    const quantityTooltip = screen.getByRole('tooltip', { name: /数量吨/ })
    expect(quantityTooltip).toHaveTextContent('汇总值')
    expect(quantityTooltip.parentElement?.parentElement).toBe(document.body)

    await user.unhover(within(table).getByText('20.5'))
    await user.hover(within(table).getByText('2026-06-18'))
    expect(screen.getByRole('tooltip', { name: /更新日期/ })).toHaveTextContent('日期字段')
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
          { key: 'order', title: '订单', width: 'identity', render: (row) => String(row.order) },
        ]}
      />,
    )

    const table = screen.getByRole('table', { name: '订单表' })
    const controlBar = table.closest('.table-shell')?.querySelector('.table-control-bar')
    expect(controlBar).toBeInstanceOf(HTMLElement)
    const controls = within(controlBar as HTMLElement)
    expect(controls.getByRole('checkbox', { name: '选择全部订单' })).toHaveAttribute('aria-checked', 'mixed')

    await user.click(controls.getByRole('checkbox', { name: '选择全部订单' }))
    expect(onToggleAll).toHaveBeenCalledTimes(1)
    expect(controls.getByText('已选择 2 / 5 条')).toBeInTheDocument()

    const deleteButton = controls.getByRole('button', { name: '删除所选订单' })
    expect(deleteButton).toHaveClass('danger-button')
    await user.click(deleteButton)
    expect(onBulkDelete).toHaveBeenCalledTimes(1)
  })

  it('keeps existing controls above the viewport by default and supports grouped columns with bottom controls', () => {
    const { container } = render(
      <DataTable
        ariaLabel="分组计划表"
        rows={[{ id: '1', plan: 'P-001', warehouse: '上海仓', original: '20', remaining: '12', status: '进行中' }]}
        controlsPosition="bottom"
        controlSummary={<span>已选择计划筛选</span>}
        columns={[
          { key: 'plan', title: '计划', width: 'identity', render: (row) => String(row.plan) },
          { key: 'warehouse', title: '仓库', groupTitle: '大仓拆分', width: 'identity', render: (row) => String(row.warehouse) },
          { key: 'original', title: '原始计划', groupTitle: '大仓拆分', width: 'quantity', render: (row) => String(row.original) },
          { key: 'remaining', title: '剩余计划', groupTitle: '放大预测', width: 'quantity', render: (row) => String(row.remaining) },
          { key: 'status', title: '状态', groupTitle: '状态', width: 'status', render: (row) => String(row.status) },
        ]}
      />,
    )

    const shell = container.querySelector('.table-shell') as HTMLElement
    const viewport = shell.querySelector('.table-viewport') as HTMLElement
    const controlBar = shell.querySelector('.table-control-bar') as HTMLElement
    expect(viewport.compareDocumentPosition(controlBar) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    const groupHeaders = [...screen.getByRole('table', { name: '分组计划表' }).querySelectorAll('.data-table-column-groups th')]
    expect(groupHeaders.map((header) => ({ title: header.textContent, span: header.getAttribute('colspan') }))).toEqual([
      { title: '', span: '1' },
      { title: '大仓拆分', span: '2' },
      { title: '放大预测', span: '1' },
      { title: '状态', span: '1' },
    ])
    expect(groupHeaders.every((header) => header.getAttribute('scope') === 'colgroup')).toBe(true)

    const { container: defaultContainer } = render(
      <DataTable
        ariaLabel="默认控制条表"
        rows={[{ id: '1', plan: 'P-001' }]}
        controlSummary={<span>默认在顶部</span>}
        columns={[{ key: 'plan', title: '计划', width: 'identity', render: (row) => String(row.plan) }]}
      />,
    )
    const defaultShell = defaultContainer.querySelector('.table-shell') as HTMLElement
    const defaultControlBar = defaultShell.querySelector('.table-control-bar') as HTMLElement
    const defaultViewport = defaultShell.querySelector('.table-viewport') as HTMLElement
    expect(defaultControlBar.compareDocumentPosition(defaultViewport) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('opens a row context menu with pointer and keyboard metadata without taking over ordinary row clicks', () => {
    const onRowClick = vi.fn()
    const onRowContextMenu = vi.fn()
    render(
      <DataTable
        ariaLabel="可操作计划表"
        rows={[{ id: '1', plan: 'P-001' }]}
        onRowClick={onRowClick}
        onRowContextMenu={onRowContextMenu}
        rowPopupState={() => ({ hasPopup: 'menu' })}
        columns={[
          { key: 'plan', title: '计划', width: 'identity', render: (row) => <><span>{String(row.plan)}</span><button type="button">编辑计划</button></> },
        ]}
      />,
    )

    const row = screen.getByText('P-001').closest('tr') as HTMLTableRowElement
    expect(row).toHaveAttribute('tabindex', '0')
    expect(row).toHaveAttribute('aria-haspopup', 'menu')

    expect(fireEvent.contextMenu(row, { clientX: 128, clientY: 256 })).toBe(false)
    expect(onRowContextMenu).toHaveBeenLastCalledWith(expect.objectContaining({ id: '1' }), expect.objectContaining({
      rowElement: row,
      trigger: 'pointer',
      clientX: 128,
      clientY: 256,
    }))

    fireEvent.keyDown(row, { key: 'ContextMenu' })
    fireEvent.keyDown(row, { key: 'F10', shiftKey: true })
    expect(onRowContextMenu).toHaveBeenCalledTimes(3)
    expect(onRowContextMenu.mock.calls.slice(1).every(([, meta]) => meta.trigger === 'keyboard' && meta.clientX === undefined && meta.clientY === undefined)).toBe(true)

    fireEvent.keyDown(row, { key: 'Enter' })
    expect(onRowClick).toHaveBeenLastCalledWith(expect.objectContaining({ id: '1' }), expect.objectContaining({ rowElement: row, trigger: 'keyboard' }))

    const editButton = screen.getByRole('button', { name: '编辑计划' })
    expect(fireEvent.contextMenu(editButton)).toBe(true)
    fireEvent.click(editButton)
    expect(onRowContextMenu).toHaveBeenCalledTimes(3)
    expect(onRowClick).toHaveBeenCalledTimes(1)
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
            width: 'identity',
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
            width: 'quantity',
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
    const menu = screen.getByRole('dialog', { name: '仓库筛选选单' })
    expect(menu.parentElement).toHaveClass('trada-floating-layer')
    expect(menu).toHaveClass('table-filter-layer')
    expect(within(menu).queryByRole('combobox', { name: '筛选仓库' })).not.toBeInTheDocument()
    expect(within(menu).getByRole('listbox', { name: '筛选仓库' })).toBeInTheDocument()
    expect(within(menu).getByRole('button', { name: '全部仓库' })).toHaveAttribute('aria-pressed', 'true')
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
            width: 'identity',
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

  it('renders draggable multi-sort priority chips in the filter summary', async () => {
    const user = userEvent.setup()
    const sortLabels = {
      warehouse: '仓库',
      quantity: '数量',
      product: '产品',
    }
    type TestSortField = keyof typeof sortLabels
    type TestSort = { field: TestSortField; direction: 'asc' | 'desc' }

    function Host() {
      const [sorts, setSorts] = useState<TestSort[]>([
        { field: 'warehouse', direction: 'asc' as const },
        { field: 'quantity', direction: 'desc' as const },
      ])

      return (
        <DataTable
          ariaLabel="库存表"
          rows={[{ id: '1', warehouse: '宁波仓', quantity: '20', product: 'A 产品' }]}
          controlMode
          sort={sorts}
          onSort={(field) => setSorts((current) => nextTableSort(current, field as TestSortField))}
          controlSummary={(
            <TableControlSummary
              sortLabel="仓库升序 > 数量降序"
              sortChips={sorts.map((sort) => ({
                key: sort.field,
                label: sortLabels[sort.field],
                direction: sort.direction,
                onClear: () => setSorts((current) => current.filter((item) => item.field !== sort.field)),
              }))}
              onSortReorder={(fromIndex, toIndex) => setSorts((current) => moveTableSort(current, fromIndex, toIndex))}
              filters={[]}
            />
          )}
          columns={[
            { key: 'warehouse', title: '仓库', width: 'identity', sortField: 'warehouse', render: (row) => String(row.warehouse) },
            { key: 'quantity', title: '数量', width: 'quantity', sortField: 'quantity', render: (row) => String(row.quantity) },
            { key: 'product', title: '产品', width: 'identity', sortField: 'product', render: (row) => String(row.product) },
          ]}
        />
      )
    }

    render(<Host />)

    const warehouseHeaderButton = within(screen.getByRole('columnheader', { name: /仓库/ })).getByRole('button', { name: /仓库/ })
    expect(warehouseHeaderButton).toHaveTextContent('1')
    expect(warehouseHeaderButton).toHaveTextContent('↑')
    const quantityHeaderButton = within(screen.getByRole('columnheader', { name: /数量/ })).getByRole('button', { name: /数量/ })
    expect(quantityHeaderButton).toHaveTextContent('2')
    expect(quantityHeaderButton).toHaveTextContent('↓')

    const warehouseChip = screen.getByRole('button', { name: '排序优先级 1 仓库 升序，拖动调整顺序' })
    const quantityChip = screen.getByRole('button', { name: '排序优先级 2 数量 降序，拖动调整顺序' })
    expect(warehouseChip).toHaveAttribute('draggable', 'true')

    fireEvent.dragStart(quantityChip)
    expect(quantityChip).toHaveClass('table-sort-chip--dragging')

    fireEvent.dragOver(warehouseChip)
    expect(warehouseChip).toHaveClass('table-sort-chip--drop-target')

    fireEvent.drop(warehouseChip)

    expect(screen.getByRole('button', { name: '排序优先级 1 数量 降序，拖动调整顺序' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '排序优先级 2 仓库 升序，拖动调整顺序' })).toBeInTheDocument()

    await user.click(within(screen.getByRole('columnheader', { name: /产品/ })).getByRole('button', { name: '产品' }))

    expect(screen.getByRole('button', { name: '排序优先级 3 产品 升序，拖动调整顺序' })).toBeInTheDocument()
  })

  it('keeps sort chips removable after a drag gesture ends', async () => {
    const user = userEvent.setup()

    function Host() {
      const [sorts, setSorts] = useState([
        { field: 'warehouse', direction: 'asc' as const },
        { field: 'quantity', direction: 'desc' as const },
      ])

      return (
        <TableControlSummary
          sortLabel="仓库升序 > 数量降序"
          sortChips={sorts.map((sort) => ({
            key: sort.field,
            label: sort.field === 'warehouse' ? '仓库' : '数量',
            direction: sort.direction,
            onClear: () => setSorts((current) => current.filter((item) => item.field !== sort.field)),
          }))}
          onSortReorder={(fromIndex, toIndex) => setSorts((current) => moveTableSort(current, fromIndex, toIndex))}
          filters={[]}
        />
      )
    }

    render(<Host />)

    const quantityChip = screen.getByRole('button', { name: '排序优先级 2 数量 降序，拖动调整顺序' })
    fireEvent.dragStart(quantityChip)
    fireEvent.dragEnd(quantityChip)

    await user.click(quantityChip)

    expect(screen.queryByRole('button', { name: /数量 降序/ })).not.toBeInTheDocument()
  })
})
