import { useState } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Catalog, FolioRecord } from './api'
import { FolioCatalogTable } from './FolioCatalogTable'

const catalog: Catalog = { key: 'groups', label: '往来集团', nameField: '集团名称', fields: [{ name: '集团名称', type: 'text' }] }
const record: FolioRecord = { id: 'qa-group', kind: 'groups', code: 'QA-G01', fields: { 集团名称: 'QA 集团' }, version: 1, createdAt: '', updatedAt: '', syncStatus: 'synced', availability: 'available', readonlyFields: [] }

afterEach(cleanup)

function table(disabled = false, onOpen = vi.fn()) {
  render(<FolioCatalogTable catalog={catalog} canEdit={false} query="" onQueryChange={vi.fn()} statusScope="all" onStatusScopeChange={vi.fn()} onResetFilters={vi.fn()} sort={null} onSort={vi.fn()} rows={[record]} emptyKind={null} disabled={disabled} onOpen={onOpen} renderCell={(_record, column) => column === '集团名称' ? 'QA 集团' : 'QA-G01'} />)
  return { onOpen, row: screen.getByText('QA 集团').closest('tr')! }
}

describe('Folio catalog search and row activation', () => {
  it.each(['all', 'active'] as const)('resets search and %s status in one URL update', (initialStatus) => {
    const atomicReset = vi.fn(), partialChange = vi.fn()
    function Example() {
      const [filters, setFilters] = useState({ query: '燕麦', status: initialStatus as 'all' | 'active' })
      return <FolioCatalogTable catalog={catalog} canEdit={false} query={filters.query} onQueryChange={partialChange} statusScope={filters.status} onStatusScopeChange={partialChange}
        onResetFilters={() => { atomicReset(); setFilters({ query: '', status: 'all' }); window.history.replaceState(null, '', '?view=groups') }} sort={null} onSort={vi.fn()} rows={[record]} emptyKind={null} disabled={false} onOpen={vi.fn()} renderCell={() => 'QA 集团'} />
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
      return <FolioCatalogTable catalog={catalog} canEdit={false} query={query} onQueryChange={value => { changed(value); setQuery(value) }} statusScope="all" onStatusScopeChange={vi.fn()} onResetFilters={vi.fn()} sort={null} onSort={vi.fn()} rows={[record]} emptyKind={null} disabled={false} onOpen={opened} renderCell={() => 'QA 集团'} />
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

  it.each(['click', 'Enter', ' '] as const)('does not open a disabled row through %s', (activation) => {
    const { onOpen, row } = table(true)
    if (activation === 'click') fireEvent.click(row)
    else fireEvent.keyDown(row, { key: activation })
    expect(onOpen).not.toHaveBeenCalled()
  })

  it.each(['Enter', ' '] as const)('opens an enabled row exactly once through %s', (key) => {
    const { onOpen, row } = table()
    row.focus()
    fireEvent.keyDown(row, { key })
    expect(onOpen).toHaveBeenCalledExactlyOnceWith(record)
  })

  it('leaves Enter on the nested action to the button rather than opening again from its row', () => {
    const { onOpen } = table()
    const action = screen.getByRole('button', { name: '查看资料' })
    action.focus()
    fireEvent.keyDown(action, { key: 'Enter' })
    expect(onOpen).not.toHaveBeenCalled()
    // JSDOM does not synthesize the native button click from keydown.
    // Dispatch it separately to verify the single legitimate action path.
    fireEvent.click(action)
    expect(onOpen).toHaveBeenCalledExactlyOnceWith(record)
  })
})
