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
})
