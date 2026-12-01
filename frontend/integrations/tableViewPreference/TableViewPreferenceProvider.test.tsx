// @vitest-environment jsdom
import { StrictMode, useState } from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { SESSION_REVOKED_EVENT, SESSION_REVOKED_STORAGE_KEY } from '@trada/ui/sessionGuard'
import {
  TABLE_VIEW_SCHEMA_VERSION,
  TableViewPreferenceProvider,
  tableViewCacheKey,
  useTableViewPreference,
  type TableViewTableState,
} from './index'

function makeState(name: string): TableViewTableState {
  return {
    schemaVersion: TABLE_VIEW_SCHEMA_VERSION,
    activeViewId: 'v1',
    views: [
      {
        id: 'v1',
        name,
        config: {
          filters: [
            { field: 'status', operator: 'eq', value: 'open' },
            { field: 'unitCost', operator: 'gt', value: 10 },
          ],
        },
      },
    ],
  }
}

function DemoTable({
  tableId,
  validColumnKeys,
}: {
  tableId: string
  validColumnKeys?: readonly string[]
}) {
  const { snapshot, adapter } = useTableViewPreference(tableId, { validColumnKeys })
  const activeName = snapshot.state.views[0]?.name ?? '默认视图'
  const filterFields = snapshot.state.views[0]?.config.filters?.map((f) => f.field).join(',') ?? ''
  return (
    <div>
      <span data-testid="view-name">{activeName}</span>
      <span data-testid="filter-fields">{filterFields}</span>
      <span data-testid="mode">{snapshot.previewMode ? 'preview' : snapshot.revoked ? 'revoked' : 'live'}</span>
      <button onClick={() => adapter.saveState(makeState('已保存个人视图'))}>保存视图</button>
    </div>
  )
}

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
  localStorage.clear()
})

describe('TableViewPreferenceProvider & useTableViewPreference', () => {
  it('hydrates from cloud, saves changes, strips unpermitted columns, and isolates identities on account switch', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          tableId: 'pacta.contracts',
          schemaVersion: 1,
          state: makeState('员工A云端视图'),
          revision: 1,
          updatedAt: '2026-12-01T10:00:00.000Z',
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          tableId: 'pacta.contracts',
          schemaVersion: 1,
          state: makeState('已保存个人视图'),
          revision: 2,
          updatedAt: '2026-12-01T10:01:00.000Z',
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          tableId: 'pacta.contracts',
          schemaVersion: 1,
          state: { schemaVersion: 1, activeViewId: null, views: [] },
          revision: 0,
          updatedAt: null,
        }),
      )
    vi.stubGlobal('fetch', fetchMock)

    const view = render(
      <TableViewPreferenceProvider authUserId="actor-a" debounceMs={0}>
        <DemoTable tableId="pacta.contracts" validColumnKeys={['status', 'title']} />
      </TableViewPreferenceProvider>,
    )

    await waitFor(() => expect(screen.getByTestId('view-name').textContent).toBe('员工A云端视图'))
    // Sensitive column `unitCost` is stripped because it is not in validColumnKeys
    expect(screen.getByTestId('filter-fields').textContent).toBe('status')

    fireEvent.click(screen.getByRole('button', { name: '保存视图' }))
    await waitFor(() => expect(screen.getByTestId('view-name').textContent).toBe('已保存个人视图'))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2))

    // Switch to actor-b -> actor-a's view must never leak into actor-b
    view.rerender(
      <TableViewPreferenceProvider authUserId="actor-b" debounceMs={0}>
        <DemoTable tableId="pacta.contracts" validColumnKeys={['status', 'title']} />
      </TableViewPreferenceProvider>,
    )
    await waitFor(() => expect(screen.getByTestId('view-name').textContent).toBe('默认视图'))
    expect(localStorage.getItem(tableViewCacheKey('actor-b', 'pacta.contracts'))).toContain('"views":[]')
  })

  it('runs in memory-only mode during readonly preview without issuing any network calls', () => {
    const fetchMock = vi.fn()
    vi.stubGlobal('fetch', fetchMock)

    render(
      <TableViewPreferenceProvider authUserId="target-user" preview debounceMs={0}>
        <DemoTable tableId="pacta.contracts" />
      </TableViewPreferenceProvider>,
    )

    expect(screen.getByTestId('mode').textContent).toBe('preview')
    fireEvent.click(screen.getByRole('button', { name: '保存视图' }))
    expect(screen.getByTestId('view-name').textContent).toBe('已保存个人视图')
    expect(fetchMock).not.toHaveBeenCalled()
    expect(localStorage.length).toBe(0)
  })

  it('refreshes on cross-tab storage change and revokes on SESSION_REVOKED_EVENT', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(
        Response.json({
          tableId: 'folio.catalog.products',
          schemaVersion: 1,
          state: { schemaVersion: 1, activeViewId: null, views: [] },
          revision: 0,
          updatedAt: null,
        }),
      )
      .mockResolvedValueOnce(
        Response.json({
          tableId: 'folio.catalog.products',
          schemaVersion: 1,
          state: makeState('跨标签页同步视图'),
          revision: 1,
          updatedAt: '2026-12-01T10:05:00.000Z',
        }),
      )
    vi.stubGlobal('fetch', fetchMock)

    render(
      <TableViewPreferenceProvider authUserId="actor-a" debounceMs={0}>
        <DemoTable tableId="folio.catalog.products" />
      </TableViewPreferenceProvider>,
    )
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))

    act(() => {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: tableViewCacheKey('actor-a', 'folio.catalog.products'),
          newValue: JSON.stringify({ version: 1, state: makeState('跨标签页同步视图'), revision: 1 }),
        }),
      )
    })
    await waitFor(() => expect(screen.getByTestId('view-name').textContent).toBe('跨标签页同步视图'))

    act(() => {
      window.dispatchEvent(
        new StorageEvent('storage', {
          key: SESSION_REVOKED_STORAGE_KEY,
          newValue: '1',
        }),
      )
      window.dispatchEvent(new Event(SESSION_REVOKED_EVENT))
    })
    await waitFor(() => expect(screen.getByTestId('mode').textContent).toBe('revoked'))
  })

  it('hydrates and saves reliably under React StrictMode double effect invocation', async () => {
    const fetchMock = vi.fn().mockImplementation((_url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        return Promise.resolve(
          Response.json({
            tableId: 'pacta.contracts',
            schemaVersion: 1,
            state: makeState('已保存个人视图'),
            revision: 2,
            updatedAt: '2026-12-01T10:10:00.000Z',
          }),
        )
      }
      return Promise.resolve(
        Response.json({
          tableId: 'pacta.contracts',
          schemaVersion: 1,
          state: makeState('StrictMode云端视图'),
          revision: 1,
          updatedAt: '2026-12-01T10:09:00.000Z',
        }),
      )
    })
    vi.stubGlobal('fetch', fetchMock)

    render(
      <StrictMode>
        <TableViewPreferenceProvider authUserId="actor-a" debounceMs={0}>
          <DemoTable tableId="pacta.contracts" />
        </TableViewPreferenceProvider>
      </StrictMode>,
    )

    await waitFor(() => expect(screen.getByTestId('view-name').textContent).toBe('StrictMode云端视图'))

    fireEvent.click(screen.getByRole('button', { name: '保存视图' }))
    await waitFor(() => expect(screen.getByTestId('view-name').textContent).toBe('已保存个人视图'))
    await waitFor(() =>
      expect(fetchMock.mock.calls.some((call) => (call[1] as RequestInit | undefined)?.method === 'PUT')).toBe(true),
    )
  })

  it('preserves a debounced save when navigating away immediately and returning to the table', async () => {
    let serverRevision = 0
    let serverState: TableViewTableState = { schemaVersion: 1, activeViewId: null, views: [] }
    const fetchMock = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') {
        const parsed = JSON.parse(String(init.body)) as { state: TableViewTableState }
        serverRevision += 1
        serverState = parsed.state
      }
      return Response.json({
        tableId: 'pacta.contracts',
        schemaVersion: 1,
        state: serverState,
        revision: serverRevision,
        updatedAt: serverRevision > 0 ? '2026-12-01T10:20:00.000Z' : null,
      })
    })
    vi.stubGlobal('fetch', fetchMock)

    function NavigableShell() {
      const [showTable, setShowTable] = useState(true)
      return (
        <TableViewPreferenceProvider authUserId="actor-a" debounceMs={300}>
          <button onClick={() => setShowTable((prev) => !prev)}>切换页面</button>
          {showTable ? <DemoTable tableId="pacta.contracts" /> : <span>其他页面</span>}
        </TableViewPreferenceProvider>
      )
    }

    render(<NavigableShell />)
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(1))

    // Save and immediately unmount the table within the 300ms debounce window
    fireEvent.click(screen.getByRole('button', { name: '保存视图' }))
    fireEvent.click(screen.getByRole('button', { name: '切换页面' }))
    expect(screen.getByText('其他页面')).toBeTruthy()

    // Flushed PUT commits to server
    await waitFor(() => expect(serverRevision).toBe(1))

    // Navigate back -> the saved view is preserved
    fireEvent.click(screen.getByRole('button', { name: '切换页面' }))
    await waitFor(() => expect(screen.getByTestId('view-name').textContent).toBe('已保存个人视图'))
  })
})
