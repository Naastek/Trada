import { render, screen, waitFor } from '@testing-library/react'
import { describe, expect, it, vi, beforeEach } from 'vitest'
import { DataTable, type DataTableColumn } from '@trada/ui/table'
import { TableViewPreferenceProvider } from '../../../integrations/tableViewPreference'
import {
  StokaTableViewProvider,
  integrationConfigToUiConfig,
  integrationStateToUiSnapshot,
  uiConfigToIntegrationConfig,
  uiSnapshotToIntegrationState,
} from './tableViewAdapter'

describe('tableViewAdapter', () => {
  beforeEach(() => {
    window.localStorage?.clear?.()
    vi.restoreAllMocks()
  })

  it('maps configs and snapshots bidirectionally without losing filters, grouping, sorts, freeze or widths', () => {
    const uiSnapshot = {
      schemaVersion: 1,
      tableId: 'stoka.test_table',
      activeViewId: 'custom-1',
      views: [
        {
          id: 'custom-1',
          name: '华东视图',
          config: {
            search: '上海',
            filters: [
              { id: 'f1', field: 'status', op: 'neq' as const, value: 'closed' },
              { id: 'f2', field: 'qty', op: 'gte' as const, value: '10' },
              { id: 'f3', field: 'remark', op: 'isNotEmpty' as const, value: '' },
            ],
            groupBy: 'warehouse',
            sorts: [{ field: 'qty', direction: 'desc' as const }],
            frozenCols: ['sku'],
            hiddenCols: ['remark'],
            colOrder: ['sku', 'warehouse', 'qty', 'remark'],
            columnWidths: { sku: 180 },
          },
        },
      ],
    }

    const integrationState = uiSnapshotToIntegrationState(uiSnapshot)
    expect(integrationState.activeViewId).toBe('custom-1')
    expect(integrationState.views[0]?.config.groupBy).toEqual(['warehouse'])
    expect(integrationState.views[0]?.config.filters?.map((f) => f.operator)).toEqual(['neq', 'gte', 'not_empty'])

    const roundTrip = integrationStateToUiSnapshot('stoka.test_table', integrationState, 3)
    expect(roundTrip).toEqual({
      ...uiSnapshot,
      revision: 3,
    })

    const uiConfigRoundTrip = integrationConfigToUiConfig(uiConfigToIntegrationConfig(uiSnapshot.views[0].config))
    expect(uiConfigRoundTrip).toEqual(uiSnapshot.views[0].config)
  })

  it('connects DataTable viewMode="full" to TableViewPreferenceProvider and respects read-only preview mode', async () => {
    const fetchMock = vi.fn(async (_input?: RequestInfo | URL, _init?: RequestInit) => {
      void _input
      void _init
      return new Response(JSON.stringify({ ok: false }), { status: 404 })
    })
    vi.stubGlobal('fetch', fetchMock)

    const columns: Array<DataTableColumn<{ id: string; name: string; qty: number }>> = [
      { key: 'name', title: '名称', width: 'identity', render: (row) => row.name },
      { key: 'qty', title: '数量', width: 'quantity', numeric: true, render: (row) => row.qty },
    ]
    const rows = [
      { id: '1', name: '产品 A', qty: 12 },
      { id: '2', name: '产品 B', qty: 5 },
    ]

    render(
      <TableViewPreferenceProvider authUserId="user-1" preview debounceMs={0}>
        <StokaTableViewProvider userLabel="测试用户">
          <DataTable
            tableId="stoka.adapter_preview_test"
            viewMode="full"
            ariaLabel="测试台账"
            rows={rows}
            columns={columns}
          />
        </StokaTableViewProvider>
      </TableViewPreferenceProvider>,
    )

    await waitFor(() => {
      expect(screen.getByRole('table', { name: '测试台账' })).toBeInTheDocument()
    })
    expect(screen.getByText(/只读预览/)).toBeInTheDocument()
    // Preview mode must never issue cloud PUTs
    expect(fetchMock.mock.calls.filter((call) => String((call[1] as RequestInit | undefined)?.method ?? 'GET') !== 'GET')).toHaveLength(0)
  })
})
