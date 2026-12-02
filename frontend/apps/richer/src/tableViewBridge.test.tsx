import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { DataTable, useTableViewAdapter, type DataTableColumn } from '@trada/ui/table'
import {
  RicherTableViewProvider,
  prefConfigToUiConfig,
  prefStateToUiSnapshot,
  uiConfigToPrefConfig,
  uiSnapshotToPrefState,
} from './tableViewBridge'

describe('tableViewBridge', () => {
  beforeEach(() => {
    window.localStorage?.clear?.()
  })

  it('round-trips UI TableViewConfig and PassAuth preference config without losing operators or layout', () => {
    const uiConfig = {
      search: '钢材',
      filters: [
        { id: 'f1', field: 'status', op: 'notContains' as const, value: '归档' },
        { id: 'f2', field: 'amount', op: 'isNotEmpty' as const, value: '' },
        { id: 'f3', field: 'note', op: 'isEmpty' as const, value: '' },
      ],
      groupBy: 'tradeType',
      sorts: [{ field: 'margin', direction: 'desc' as const }],
      frozenCols: ['deal'],
      hiddenCols: ['note'],
      colOrder: ['deal', 'tradeType', 'margin', 'note'],
      columnWidths: { deal: 220 },
    }

    const prefConfig = uiConfigToPrefConfig(uiConfig)
    expect(prefConfig.filters?.map((f) => f.operator)).toEqual(['not_contains', 'not_empty', 'empty'])
    expect(prefConfig.groupBy).toEqual(['tradeType'])
    expect(prefConfig.frozenColumns).toEqual(['deal'])

    const roundTripped = prefConfigToUiConfig(prefConfig)
    expect(roundTripped).toEqual(uiConfig)

    const snapshot = {
      schemaVersion: 1,
      tableId: 'richer.deals.ledger',
      activeViewId: 'v-1',
      views: [{ id: 'v-1', name: '我的毛利视图', isPreset: false, config: uiConfig }],
    }
    const prefState = uiSnapshotToPrefState(snapshot)
    const uiSnapshot = prefStateToUiSnapshot('richer.deals.ledger', prefState, 3)
    expect(uiSnapshot).toEqual({ ...snapshot, revision: 3, updatedAt: undefined })
  })

  it('provides readOnly adapter in preview mode without issuing network requests', () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch')
    function Probe() {
      const adapter = useTableViewAdapter()
      return <span data-testid="ro">{adapter?.readOnly ? 'readonly' : 'writable'}</span>
    }
    render(
      <RicherTableViewProvider authUserId="user-1" preview userLabel="测试用户">
        <Probe />
      </RicherTableViewProvider>,
    )
    expect(screen.getByTestId('ro').textContent).toBe('readonly')
    expect(fetchSpy).not.toHaveBeenCalled()
    fetchSpy.mockRestore()
  })

  it('renders Scheme 03 DataTable inside RicherTableViewProvider and preserves null amount cells', () => {
    interface Row {
      id: string
      name: string
      margin: string | null
    }
    const columns: DataTableColumn<Row>[] = [
      { key: 'name', title: '归组', width: 'identity', render: (r) => r.name },
      { key: 'margin', title: '毛利', width: 'amount', numeric: true, filterType: 'number', getValue: (r) => r.margin, render: (r) => r.margin ?? '待补条款' },
    ]
    const rows: Row[] = [
      { id: '1', name: '业务 A', margin: '1200.00' },
      { id: '2', name: '业务 B', margin: null },
    ]
    render(
      <RicherTableViewProvider authUserId={null} preview>
        <DataTable
          ariaLabel="测试台账"
          columns={columns}
          rowKey={(r) => r.id}
          rows={rows}
          tableId="richer.test.ledger"
          viewMode="full"
        />
      </RicherTableViewProvider>,
    )
    expect(screen.getByText('业务 A')).toBeInTheDocument()
    expect(screen.getByText('待补条款')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /筛选/ })).toBeInTheDocument()
  })
})
