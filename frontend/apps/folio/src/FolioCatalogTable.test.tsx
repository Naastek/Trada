import { useState } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Catalog, FolioRecord } from './api'
import { FolioCatalogTable } from './FolioCatalogTable'

const catalog: Catalog = { key: 'groups', label: '往来集团', nameField: '集团名称', fields: [{ name: '集团名称', type: 'text' }] }
const record: FolioRecord = { id: 'qa-group', kind: 'groups', code: 'QA-G01', fields: { 集团名称: 'QA 集团' }, version: 1, createdAt: '', updatedAt: '', syncStatus: 'synced', availability: 'available', readonlyFields: [] }

afterEach(cleanup)

function table(disabled = false, onOpen = vi.fn()) {
  render(<FolioCatalogTable catalog={catalog} query="" onQueryChange={vi.fn()} statusScope="all" onStatusScopeChange={vi.fn()} onResetFilters={vi.fn()} sort={null} onSort={vi.fn()} rows={[record]} emptyKind={null} disabled={disabled} onOpen={onOpen} renderCell={(_record, column) => column === '集团名称' ? 'QA 集团' : 'QA-G01'} />)
  return { onOpen, row: screen.getByText('QA 集团').closest('tr')! }
}

describe('Folio catalog search and row activation', () => {
  it.each(['all', 'inactive'] as const)('resets search and %s status in one URL update', (initialStatus) => {
    const atomicReset = vi.fn(), partialChange = vi.fn()
    function Example() {
      const [filters, setFilters] = useState({ query: '燕麦', status: initialStatus as 'all' | 'active' | 'inactive' })
      return <FolioCatalogTable catalog={catalog} query={filters.query} onQueryChange={partialChange} statusScope={filters.status} onStatusScopeChange={partialChange}
        onResetFilters={() => { atomicReset(); setFilters({ query: '', status: 'active' }); window.history.replaceState(null, '', '?view=groups') }} sort={null} onSort={vi.fn()} rows={[record]} emptyKind={null} disabled={false} onOpen={vi.fn()} renderCell={() => 'QA 集团'} />
    }
    render(<Example />)
    fireEvent.click(screen.getByRole('button', { name: '清除筛选' }))
    expect(atomicReset).toHaveBeenCalledTimes(1)
    expect(partialChange).not.toHaveBeenCalled()
    expect(screen.getByRole('searchbox', { name: '搜索往来集团' })).toHaveValue('')
    expect(new URLSearchParams(window.location.search).get('q')).toBeNull()
    expect(screen.queryByRole('button', { name: '清除筛选' })).not.toBeInTheDocument()
  })

  it('clears the controlled search once and returns focus to the search input', () => {
    const changed = vi.fn(), opened = vi.fn()
    function Example() {
      const [query, setQuery] = useState('QA')
      return <FolioCatalogTable catalog={catalog} query={query} onQueryChange={value => { changed(value); setQuery(value) }} statusScope="all" onStatusScopeChange={vi.fn()} onResetFilters={vi.fn()} sort={null} onSort={vi.fn()} rows={[record]} emptyKind={null} disabled={false} onOpen={opened} renderCell={() => 'QA 集团'} />
    }
    render(<Example />)
    const input = screen.getByRole('searchbox', { name: '搜索往来集团' })
    const clear = screen.getByRole('button', { name: '清除搜索往来集团' })
    clear.focus()
    fireEvent.click(clear)
    expect(changed).toHaveBeenCalledExactlyOnceWith('')
    expect(input).toHaveValue('')
    expect(input).toHaveFocus()
    expect(screen.queryByRole('button', { name: '清除搜索往来集团' })).not.toBeInTheDocument()
    expect(opened).not.toHaveBeenCalled()
  })

  it('opens details only from the code, with a hover hint and no reading-state action column', () => {
    const { onOpen, row } = table()
    const code = screen.getByRole('button', { name: '查看资料 · QA-G01' })
    expect(code).toHaveAttribute('title', '打开完整资料详情')
    expect(screen.queryByRole('columnheader', { name: '操作' })).not.toBeInTheDocument()
    fireEvent.click(row)
    fireEvent.keyDown(row, { key: 'Enter' })
    expect(onOpen).not.toHaveBeenCalled()
    fireEvent.click(code)
    expect(onOpen).toHaveBeenCalledExactlyOnceWith(record)
  })

  it('disables the code while the table is busy', () => {
    const { onOpen } = table(true)
    const code = screen.getByRole('button', { name: '查看资料 · QA-G01' })
    expect(code).toBeDisabled()
    fireEvent.click(code)
    expect(onOpen).not.toHaveBeenCalled()
  })

  it('toggles compact mobile search disclosure and keeps batch edit in overflow menu', () => {
    const selectCatalog: Catalog = {
      key: 'contracts',
      label: '合同',
      nameField: '合同名称',
      fields: [
        { name: '合同名称', type: 'text' },
        { name: '合同类型', type: 'select', options: ['采购合同', '销售合同'] },
      ],
    }
    const contractRecord: FolioRecord = {
      ...record,
      kind: 'contracts',
      code: 'FC-000001',
      fields: { 合同名称: '测试合同', 合同类型: '销售合同' },
    }
    const { container } = render(
      <FolioCatalogTable
        catalog={selectCatalog}
        query=""
        onQueryChange={vi.fn()}
        statusScope="active"
        onStatusScopeChange={vi.fn()}
        onResetFilters={vi.fn()}
        sort={null}
        onSort={vi.fn()}
        rows={[contractRecord]}
        emptyKind={null}
        disabled={false}
        onOpen={vi.fn()}
        onStageSelect={vi.fn()}
        renderCell={(_rec, column) => column === '合同名称' ? '测试合同' : '销售合同'}
      />,
    )
    const searchWrap = container.querySelector('.folio-catalog-search')!
    const searchToggle = screen.getByRole('button', { name: '搜索合同' })
    expect(searchWrap).toHaveAttribute('data-expanded', 'false')
    expect(screen.getByRole('button', { name: '更多操作' })).toBeInTheDocument()

    fireEvent.click(searchToggle)
    expect(searchWrap).toHaveAttribute('data-expanded', 'true')
    expect(screen.getByRole('searchbox', { name: '搜索合同' })).toHaveFocus()

    fireEvent.click(screen.getByRole('button', { name: '收起搜索' }))
    expect(searchWrap).toHaveAttribute('data-expanded', 'false')
  })

  it('marks frozen first column edge and keeps readable widths when viewport is narrow', () => {
    const originalRect = HTMLElement.prototype.getBoundingClientRect
    const originalClientWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'clientWidth')
    HTMLElement.prototype.getBoundingClientRect = function () {
      if (this.tagName === 'TH') return { width: 96, height: 36, top: 0, left: 0, right: 96, bottom: 36, x: 0, y: 0, toJSON() {} } as DOMRect
      return originalRect.call(this)
    }
    Object.defineProperty(HTMLElement.prototype, 'clientWidth', {
      configurable: true,
      get() {
        return this.classList.contains('folio-table-wrap') ? 347 : 0
      },
    })
    try {
      const { container } = render(
        <FolioCatalogTable
          catalog={catalog}
          query=""
          onQueryChange={vi.fn()}
          statusScope="active"
          onStatusScopeChange={vi.fn()}
          onResetFilters={vi.fn()}
          sort={null}
          onSort={vi.fn()}
          rows={[record]}
          emptyKind={null}
          disabled={false}
          frozenColumns={['code']}
          onOpen={vi.fn()}
          renderCell={(_rec, column) => column === '集团名称' ? '上海超长名称贸易集团有限公司' : 'QA-G01'}
        />,
      )
      const frozenHeader = container.querySelector('thead th.folio-frozen-cell')
      expect(frozenHeader).toHaveAttribute('data-frozen', 'true')
      expect(frozenHeader).toHaveAttribute('data-frozen-edge', 'true')
      const tableEl = container.querySelector('table.folio-catalog-table') as HTMLTableElement
      // Readable minimums: code (112px) + 集团名称 wide-content (224px) + sync status adaptive header (112px) = 448px > 347px viewport
      expect(tableEl.style.width).toContain('448px')
    } finally {
      HTMLElement.prototype.getBoundingClientRect = originalRect
      if (originalClientWidth) Object.defineProperty(HTMLElement.prototype, 'clientWidth', originalClientWidth)
      else delete (HTMLElement.prototype as { clientWidth?: number }).clientWidth
    }
  })

  it('opens contracts from both the contract name button and row-end edit action', () => {
    const onOpen = vi.fn()
    const contractsCatalog: Catalog = {
      key: 'contracts',
      label: '合同',
      nameField: '合同名称',
      fields: [
        { name: '合同名称', type: 'text' },
        { name: '合同类型', type: 'select', options: ['采购合同', '销售合同'] },
      ],
    }
    const contractRecord: FolioRecord = {
      ...record,
      id: 'fc-14',
      kind: 'contracts',
      code: 'FC-000014',
      fields: { 合同名称: '采购合同2026112003', 合同类型: '采购合同' },
    }
    render(
      <FolioCatalogTable
        catalog={contractsCatalog}
        query=""
        onQueryChange={vi.fn()}
        statusScope="active"
        onStatusScopeChange={vi.fn()}
        onResetFilters={vi.fn()}
        sort={null}
        onSort={vi.fn()}
        rows={[contractRecord]}
        emptyKind={null}
        disabled={false}
        onOpen={onOpen}
        openActionLabel="编辑"
        renderCell={(_rec, column) => column === '合同名称' ? '采购合同2026112003 (2026110203)' : '采购合同'}
      />,
    )

    expect(screen.getByRole('columnheader', { name: '操作' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '采购合同2026112003 (2026110203)' }))
    fireEvent.click(screen.getByRole('button', { name: '编辑' }))
    expect(onOpen).toHaveBeenCalledTimes(2)
    expect(onOpen).toHaveBeenNthCalledWith(1, contractRecord)
    expect(onOpen).toHaveBeenNthCalledWith(2, contractRecord)
  })

  it('enables Scheme 03 viewMode="full" with per-catalog tableId and locks view reordering during inlineEditing', () => {
    const { container, rerender } = render(
      <FolioCatalogTable
        catalog={catalog}
        query=""
        onQueryChange={vi.fn()}
        statusScope="active"
        onStatusScopeChange={vi.fn()}
        onResetFilters={vi.fn()}
        sort={null}
        onSort={vi.fn()}
        rows={[record]}
        emptyKind={null}
        disabled={false}
        onOpen={vi.fn()}
        renderCell={() => 'QA 集团'}
      />,
    )

    expect(container.querySelector('[data-trada-table-viewbar]')).toBeInTheDocument()
    expect(container.querySelector('[data-trada-table-ribbon="full"]')).toBeInTheDocument()
    expect(container.querySelector('th[draggable="true"]')).toBeInTheDocument()

    rerender(
      <FolioCatalogTable
        catalog={catalog}
        query=""
        onQueryChange={vi.fn()}
        statusScope="active"
        onStatusScopeChange={vi.fn()}
        onResetFilters={vi.fn()}
        sort={null}
        onSort={vi.fn()}
        rows={[record]}
        emptyKind={null}
        disabled={false}
        onOpen={vi.fn()}
        rowEditor={{
          record,
          renderCell: () => <input aria-label="行内编辑集团" defaultValue="QA 集团" />,
          actions: <button type="button">保存</button>,
        }}
        renderCell={() => 'QA 集团'}
      />,
    )

    expect(container.querySelector('th[draggable="true"]')).toBeNull()
    expect(screen.getByRole('button', { name: /分组/ })).toBeDisabled()
  })

  it('merges freeze action into the header quick menu without duplicate column menu buttons', () => {
    const entityCatalog: Catalog = {
      key: 'entities',
      label: '主体',
      nameField: '主体名称',
      fields: [
        { name: '主体名称', type: 'text' },
        { name: '主体用途', type: 'multiSelect', options: ['采购主体', '销售主体'] },
        { name: '税号', type: 'text' },
      ],
    }
    const entityRecord: FolioRecord = {
      ...record,
      kind: 'entities',
      code: 'FE-000001',
      fields: { 主体名称: '上海测试有限公司', 主体用途: ['采购主体'], 税号: '91310115MA1K38888X' },
    }
    const { container } = render(
      <FolioCatalogTable
        catalog={entityCatalog}
        query=""
        onQueryChange={vi.fn()}
        statusScope="active"
        onStatusScopeChange={vi.fn()}
        onResetFilters={vi.fn()}
        sort={null}
        onSort={vi.fn()}
        rows={[entityRecord]}
        emptyKind={null}
        disabled={false}
        onOpen={vi.fn()}
        renderCell={(_rec, column) => column === '税号' ? '91310115MA1K38888X' : '采购主体'}
      />,
    )

    // No duplicate legacy "..." column menu triggers
    expect(container.querySelector('.folio-column-menu-trigger')).toBeNull()
    // Default code column is frozen via view engine
    const codeHeader = container.querySelector('th[data-col-key="code"]')
    expect(codeHeader).toHaveAttribute('data-frozen', 'true')

    // Open quick menu on code column and unfreeze it
    fireEvent.click(screen.getByRole('button', { name: '编号列快捷菜单' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '取消冻结此列' }))
    expect(container.querySelector('th[data-col-key="code"]')).not.toHaveAttribute('data-frozen', 'true')

    // Freeze up to 税号 via quick menu
    fireEvent.click(screen.getByRole('button', { name: '税号列快捷菜单' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '冻结至此列' }))
    expect(container.querySelector('th[data-col-key="税号"]')).toHaveAttribute('data-frozen', 'true')
  })

  it('keeps drag range fill within the active group and hides handle on the last row of a group', () => {
    const locationsCatalog: Catalog = {
      key: 'locations',
      label: '地点',
      nameField: '地点名称',
      fields: [
        { name: '地点名称', type: 'text' },
        { name: '所属集团', type: 'select', options: ['凝识实创广荟集团', '塔斯汀集团'] },
        { name: '所在地区', type: 'select', options: ['华东', '华南'] },
      ],
    }
    const mkLoc = (id: string, code: string, name: string, group: string, region: string): FolioRecord => ({
      ...record,
      id,
      kind: 'locations',
      code,
      fields: { 地点名称: name, 所属集团: group, 所在地区: region },
    })
    const rows = [
      mkLoc('a1', 'FL-001', 'A1', '凝识实创广荟集团', '华东'),
      mkLoc('a2', 'FL-002', 'A2', '凝识实创广荟集团', '华南'),
      mkLoc('a3', 'FL-003', 'A3', '凝识实创广荟集团', '华南'),
      mkLoc('b1', 'FL-004', 'B1', '塔斯汀集团', '华南'),
    ]
    const onStageRange = vi.fn()
    const origElementFromPoint = document.elementFromPoint
    const origSetPointerCapture = HTMLElement.prototype.setPointerCapture
    let hoverRowId = 'a3'
    document.elementFromPoint = () => document.querySelector(`[data-folio-fill-row="${hoverRowId}"]`)
    HTMLElement.prototype.setPointerCapture = vi.fn()
    try {
      const baseProps = {
        catalog: locationsCatalog,
        query: '',
        onQueryChange: vi.fn(),
        statusScope: 'active' as const,
        onStatusScopeChange: vi.fn(),
        onResetFilters: vi.fn(),
        sort: null,
        onSort: vi.fn(),
        rows,
        emptyKind: null,
        disabled: false,
        onOpen: vi.fn(),
        onEditCell: vi.fn(),
        onStageRange,
        renderCell: (rec: FolioRecord, col: string) => String(rec.fields[col] ?? rec.code ?? ''),
      }
      const { rerender } = render(<FolioCatalogTable {...baseProps} />)

      // Group by 所属集团 via DataTable view engine quick menu before inline editing locks it
      fireEvent.click(screen.getByRole('button', { name: '所属集团列快捷菜单' }))
      fireEvent.click(screen.getByRole('menuitem', { name: '按此列分组' }))

      rerender(
        <FolioCatalogTable
          {...baseProps}
          rowEditor={{
            record: rows[0],
            activeField: '所在地区',
            activeValue: '华东',
            draftFields: rows[0].fields,
            actions: null,
            renderCell: () => <span>华东</span>,
          }}
        />,
      )

      const handle = screen.getByRole('button', { name: '向下填充范围' })
      // Dragging within the same group (a1 -> a3) stages a2 and a3
      hoverRowId = 'a3'
      fireEvent.pointerDown(handle, { pointerId: 1, button: 0, isPrimary: true, clientX: 10, clientY: 10 })
      fireEvent.pointerMove(handle, { pointerId: 1, clientX: 10, clientY: 40 })
      fireEvent.pointerUp(handle, { pointerId: 1, clientX: 10, clientY: 40 })
      expect(onStageRange).toHaveBeenCalledTimes(1)
      expect(onStageRange.mock.calls[0][0].map((r: FolioRecord) => r.id)).toEqual(['a2', 'a3'])

      // Dragging across the group boundary (a1 -> b1) must not stage any cross-group rows
      onStageRange.mockClear()
      hoverRowId = 'b1'
      fireEvent.pointerDown(handle, { pointerId: 2, button: 0, isPrimary: true, clientX: 10, clientY: 10 })
      fireEvent.pointerMove(handle, { pointerId: 2, clientX: 10, clientY: 80 })
      fireEvent.pointerUp(handle, { pointerId: 2, clientX: 10, clientY: 80 })
      expect(onStageRange).not.toHaveBeenCalled()

      // Last row of group A (a3) must not expose a downward fill handle into group B
      rerender(
        <FolioCatalogTable
          {...baseProps}
          rowEditor={{
            record: rows[2],
            activeField: '所在地区',
            activeValue: '华东',
            draftFields: rows[2].fields,
            actions: null,
            renderCell: () => <span>华东</span>,
          }}
        />,
      )
      expect(screen.queryByRole('button', { name: '向下填充范围' })).not.toBeInTheDocument()
    } finally {
      document.elementFromPoint = origElementFromPoint
      HTMLElement.prototype.setPointerCapture = origSetPointerCapture
    }
  })

  it('aligns drag range fill order with DataTable client-side sort in viewMode="full"', () => {
    const locationsCatalog: Catalog = {
      key: 'locations',
      label: '地点',
      nameField: '地点名称',
      fields: [
        { name: '地点名称', type: 'text' },
        { name: '所在地区', type: 'select', options: ['华东', '华南'] },
      ],
    }
    const mkLoc = (id: string, code: string, name: string, region: string): FolioRecord => ({
      ...record,
      id,
      kind: 'locations',
      code,
      fields: { 地点名称: name, 所在地区: region },
    })
    const rows = [
      mkLoc('r1', 'FL-001', '1号', '华南'),
      mkLoc('r2', 'FL-002', '2号', '华南'),
      mkLoc('r3', 'FL-003', '3号', '华东'),
    ]
    const onStageRange = vi.fn()
    const origElementFromPoint = document.elementFromPoint
    const origSetPointerCapture = HTMLElement.prototype.setPointerCapture
    document.elementFromPoint = () => document.querySelector('[data-folio-fill-row="r1"]')
    HTMLElement.prototype.setPointerCapture = vi.fn()
    try {
      const baseProps = {
        catalog: locationsCatalog,
        query: '',
        onQueryChange: vi.fn(),
        statusScope: 'active' as const,
        onStatusScopeChange: vi.fn(),
        onResetFilters: vi.fn(),
        sort: null,
        onSort: vi.fn(),
        rows,
        emptyKind: null,
        disabled: false,
        onOpen: vi.fn(),
        onEditCell: vi.fn(),
        onStageRange,
        renderCell: (rec: FolioRecord, col: string) => String(rec.fields[col] ?? rec.code ?? ''),
      }
      const { rerender } = render(
        <FolioCatalogTable
          {...baseProps}
          rowEditor={{
            record: rows[2],
            activeField: '所在地区',
            activeValue: '华东',
            draftFields: rows[2].fields,
            actions: null,
            renderCell: () => <span>华东</span>,
          }}
        />,
      )

      // Before sorting, r3 is at the bottom so no downward fill handle exists
      expect(screen.queryByRole('button', { name: '向下填充范围' })).not.toBeInTheDocument()

      // Unlock view controls, sort descending by 编号 via DataTable quick menu so order becomes [r3, r2, r1], then re-enter editing
      rerender(<FolioCatalogTable {...baseProps} />)
      fireEvent.click(screen.getByRole('button', { name: '编号列快捷菜单' }))
      fireEvent.click(screen.getByRole('menuitem', { name: '按此列降序' }))
      rerender(
        <FolioCatalogTable
          {...baseProps}
          rowEditor={{
            record: rows[2],
            activeField: '所在地区',
            activeValue: '华东',
            draftFields: rows[2].fields,
            actions: null,
            renderCell: () => <span>华东</span>,
          }}
        />,
      )

      const handle = screen.getByRole('button', { name: '向下填充范围' })
      fireEvent.pointerDown(handle, { pointerId: 1, button: 0, isPrimary: true, clientX: 10, clientY: 10 })
      fireEvent.pointerMove(handle, { pointerId: 1, clientX: 10, clientY: 40 })
      fireEvent.pointerUp(handle, { pointerId: 1, clientX: 10, clientY: 40 })
      expect(onStageRange).toHaveBeenCalledTimes(1)
      expect(onStageRange.mock.calls[0][0].map((r: FolioRecord) => r.id)).toEqual(['r2', 'r1'])
    } finally {
      document.elementFromPoint = origElementFromPoint
      HTMLElement.prototype.setPointerCapture = origSetPointerCapture
    }
  })

  it('truncates Ctrl+D fillDown at the current group boundary', () => {
    const locationsCatalog: Catalog = {
      key: 'locations',
      label: '地点',
      nameField: '地点名称',
      fields: [
        { name: '地点名称', type: 'text' },
        { name: '所属集团', type: 'select', options: ['凝识实创广荟集团', '塔斯汀集团'] },
        { name: '所在地区', type: 'select', options: ['华东', '华南'] },
      ],
    }
    const mkLoc = (id: string, code: string, name: string, group: string, region: string): FolioRecord => ({
      ...record,
      id,
      kind: 'locations',
      code,
      fields: { 地点名称: name, 所属集团: group, 所在地区: region },
    })
    const rows = [
      mkLoc('a1', 'FL-001', 'A1', '凝识实创广荟集团', '华东'),
      mkLoc('a2', 'FL-002', 'A2', '凝识实创广荟集团', '华南'),
      mkLoc('b1', 'FL-003', 'B1', '塔斯汀集团', '华南'),
    ]
    const onStageSelect = vi.fn()
    const baseProps = {
      catalog: locationsCatalog,
      query: '',
      onQueryChange: vi.fn(),
      statusScope: 'active' as const,
      onStatusScopeChange: vi.fn(),
      onResetFilters: vi.fn(),
      sort: null,
      onSort: vi.fn(),
      rows,
      emptyKind: null,
      disabled: false,
      onOpen: vi.fn(),
      onEditCell: vi.fn(),
      onStageSelect,
      renderCell: (rec: FolioRecord, col: string) => String(rec.fields[col] ?? rec.code ?? ''),
    }
    const { rerender } = render(<FolioCatalogTable {...baseProps} />)

    fireEvent.click(screen.getByRole('button', { name: '所属集团列快捷菜单' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '按此列分组' }))

    rerender(
      <FolioCatalogTable
        {...baseProps}
        rowEditor={{
          record: rows[0],
          activeField: '所在地区',
          activeValue: '华东',
          draftFields: rows[0].fields,
          actions: null,
          renderCell: () => <span>华东</span>,
        }}
      />,
    )

    fireEvent.click(screen.getByRole('button', { name: '批量修改' }))
    fireEvent.click(screen.getByRole('checkbox', { name: '选择资料 · FL-002' }))
    fireEvent.click(screen.getByRole('checkbox', { name: '选择资料 · FL-003' }))

    const table = screen.getByRole('table', { name: '地点列表' })
    fireEvent.keyDown(table, { key: 'd', ctrlKey: true })

    expect(onStageSelect).toHaveBeenCalledTimes(1)
    expect(onStageSelect.mock.calls[0][0].map((r: FolioRecord) => r.id)).toEqual(['a2'])
  })

  it('opens contract row context menu when right-clicking TruncatedCell text, contract name button, or code button', () => {
    const contractCatalog: Catalog = {
      key: 'contracts',
      label: '合同',
      nameField: '合同名称',
      fields: [
        { name: '合同名称', type: 'text' },
        { name: '合同类型', type: 'select', options: ['正式合同', '补充协议'] },
      ],
    }
    const contractRecord: FolioRecord = {
      ...record,
      id: 'c-1',
      kind: 'contracts',
      code: 'FC-000001',
      fields: { 合同名称: '华东采购框架合同', 合同类型: '正式合同' },
    }
    const onOpen = vi.fn()
    const onDelete = vi.fn()

    render(
      <FolioCatalogTable
        catalog={contractCatalog}
        query=""
        onQueryChange={vi.fn()}
        statusScope="active"
        onStatusScopeChange={vi.fn()}
        onResetFilters={vi.fn()}
        sort={null}
        onSort={vi.fn()}
        rows={[contractRecord]}
        emptyKind={null}
        disabled={false}
        onOpen={onOpen}
        rowContextMenu={{
          label: (rec) => `合同操作 · ${rec.code ?? rec.id}`,
          items: (rec) => [
            { key: 'open', label: '编辑合同', onSelect: () => onOpen(rec) },
            { key: 'delete', label: '删除合同', variant: 'danger', onSelect: () => onDelete(rec) },
          ],
        }}
        renderCell={(rec, column) => {
          const text = String(rec.fields[column] ?? rec.code ?? '')
          return column === '合同名称'
            ? <span className="folio-cell-wrap">{text}</span>
            : <span className="trada-truncated-cell" tabIndex={0}>{text}</span>
        }}
      />,
    )

    // Right-click on TruncatedCell text
    const typeText = screen.getByText('正式合同')
    expect(fireEvent.contextMenu(typeText, { clientX: 120, clientY: 180 })).toBe(false)
    expect(screen.getByRole('menu', { name: '合同操作 · FC-000001' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('menuitem', { name: '删除合同' }))
    expect(onDelete).toHaveBeenCalledTimes(1)

    // Right-click on contract name button
    const nameButton = screen.getByText('华东采购框架合同').closest('button')!
    expect(fireEvent.contextMenu(nameButton, { clientX: 140, clientY: 200 })).toBe(false)
    expect(screen.getByRole('menu', { name: '合同操作 · FC-000001' })).toBeInTheDocument()

    // Right-click on contract code button
    const codeButton = screen.getByRole('button', { name: '查看资料 · FC-000001' })
    expect(fireEvent.contextMenu(codeButton, { clientX: 80, clientY: 200 })).toBe(false)
    expect(screen.getByRole('menu', { name: '合同操作 · FC-000001' })).toBeInTheDocument()

    // Left-click on contract name/code buttons still opens record
    fireEvent.click(nameButton)
    fireEvent.click(codeButton)
    expect(onOpen).toHaveBeenCalledTimes(2)
  })

  it('displays and sorts contract createdAt and createdBy columns with graceful fallback', () => {
    const contractCatalog: Catalog = {
      key: 'contracts',
      label: '合同',
      nameField: '合同名称',
      fields: [
        { name: '合同名称', type: 'text', required: true },
        { name: '合同类型', type: 'select' },
        { name: '资料状态', type: 'select' },
      ],
    }
    const older: FolioRecord = {
      id: 'fc-1',
      kind: 'contracts',
      code: 'FC-000001',
      version: 1,
      createdAt: '2026-11-28T23:30:00.000Z', // 2026-11-29 07:30 Asia/Shanghai
      updatedAt: '2026-11-28T23:30:00.000Z',
      syncStatus: 'synced',
      availability: 'available',
      createdByDisplayName: '张三',
      readonlyFields: [],
      fields: { 合同名称: '早期合同', 合同类型: '采购合同', 资料状态: '正常' },
    }
    const newer: FolioRecord = {
      id: 'fc-2',
      kind: 'contracts',
      code: 'FC-000002',
      version: 1,
      createdAt: '2026-12-01T01:15:00.000Z', // 2026-12-01 09:15 Asia/Shanghai
      updatedAt: '2026-12-01T01:15:00.000Z',
      syncStatus: 'synced',
      availability: 'available',
      createdByDisplayName: null,
      readonlyFields: [],
      fields: { 合同名称: '最新合同', 合同类型: '销售合同', 资料状态: '正常' },
    }
    const onSort = vi.fn()

    const { container } = render(
      <FolioCatalogTable
        catalog={contractCatalog}
        query=""
        onQueryChange={vi.fn()}
        statusScope="active"
        onStatusScopeChange={vi.fn()}
        onResetFilters={vi.fn()}
        sort={{ field: 'createdAt', direction: 'desc' }}
        onSort={onSort}
        rows={[older, newer]}
        emptyKind={null}
        disabled={false}
        onOpen={vi.fn()}
        renderCell={(rec, column) => {
          if (column === 'createdAt') return rec.createdAt ? (rec.id === 'fc-1' ? '2026-11-29 07:30' : '2026-12-01 09:15') : '—'
          if (column === 'createdBy') return rec.createdByDisplayName?.trim() || '—'
          return String(rec.fields[column] ?? rec.code ?? '—')
        }}
      />,
    )

    expect(screen.getByText('添加用户')).toBeInTheDocument()
    expect(screen.getByText('添加时间')).toBeInTheDocument()
    expect(screen.getByText('张三')).toBeInTheDocument()
    expect(screen.getByText('2026-11-29 07:30')).toBeInTheDocument()
    expect(screen.getByText('2026-12-01 09:15')).toBeInTheDocument()
    expect(screen.getAllByText('—').length).toBeGreaterThanOrEqual(1)

    fireEvent.click(screen.getByRole('button', { name: '添加时间列快捷菜单' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '按此列降序' }))

    const bodyRows = Array.from(container.querySelectorAll('tbody tr')).map((row) => row.textContent ?? '')
    expect(bodyRows[0]).toContain('FC-000002')
    expect(bodyRows[1]).toContain('FC-000001')

    fireEvent.click(screen.getByRole('button', { name: '添加用户列快捷菜单' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '按此列升序' }))

    const sortedByCreator = Array.from(container.querySelectorAll('tbody tr')).map((row) => row.textContent ?? '')
    expect(sortedByCreator[0]).toContain('FC-000001')
    expect(sortedByCreator[1]).toContain('FC-000002')
  })
})
