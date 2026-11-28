import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { requestJson } from './api/client'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { render, installAppTestEnvironment, createAdminUser, createInitialUsers, rowsResponse, jsonResponse, appFetchFallback, isWarehouseProductOverviewUrl } from '../tests/fixtures/appTestFixtures'

async function holdConfirm(button: HTMLElement) {
  vi.useFakeTimers()
  try {
    fireEvent.pointerDown(button, { button: 0, pointerId: 1, pointerType: 'mouse' })
    await act(async () => { await vi.advanceTimersByTimeAsync(950) })
  } finally {
    vi.useRealTimers()
  }
}

describe('App account management', () => {
  let adminUser: ReturnType<typeof createAdminUser>
  let initialUsers: ReturnType<typeof createInitialUsers>
  let resizeObserverFixture: ReturnType<typeof installAppTestEnvironment>
  beforeEach(() => {
    resizeObserverFixture = installAppTestEnvironment()
    adminUser = createAdminUser()
    initialUsers = createInitialUsers()
  })

  afterEach(() => {
    try {
      cleanup()
      expect(resizeObserverFixture.activeTargets()).toHaveLength(0)
    } finally {
      vi.restoreAllMocks()
      vi.unstubAllGlobals()
      window.localStorage.clear()
    }
  })

  it('shows a session expired modal with a login link when an api call returns 401', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'full_matrix')
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)

      if (url === '/api/me') {
        return jsonResponse({ user: adminUser })
      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '全盘透视' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: '登录已过期' })).not.toBeInTheDocument()

    fetchMock.mockImplementation(async () => jsonResponse({ message: '请先登录 PassAuth' }, 401))
    await act(async () => {
      await requestJson('/api/parameters').catch(() => undefined)
    })

    const dialog = await screen.findByRole('dialog', { name: '登录已过期' })
    expect(dialog).toHaveTextContent('登录状态已过期，请重新登录后继续使用。')
    expect(within(dialog).getByRole('link', { name: '重新登录' })).toHaveAttribute('href', '/trada/login?next=/trada/stoka/')
  })

  it('locks cached Stoka pages after 1 hour idle and blocks page actions', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })

    try {
      window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'full_matrix')
      const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
        const url = String(input)

        if (url === '/api/me') {
          return jsonResponse({ user: adminUser })
        }

        return rowsResponse()
      })

      render(<App />)

      expect(await screen.findByRole('heading', { name: '全盘透视' })).toBeInTheDocument()

      act(() => {
        vi.advanceTimersByTime(60 * 60 * 1000)
      })

      const dialog = await screen.findByRole('dialog', { name: '登录已过期' })
      expect(dialog).toHaveTextContent('登录状态已过期，请重新登录后继续使用。')

      const requestCountBeforeClick = fetchMock.mock.calls.length
      fireEvent.click(screen.getByRole('tab', { name: '总览' }))

      expect(screen.getByRole('heading', { name: '全盘透视' })).toBeInTheDocument()
      expect(screen.queryByRole('tab', { name: '总览' })).not.toHaveAttribute('aria-selected', 'true')
      expect(fetchMock.mock.calls).toHaveLength(requestCountBeforeClick)
    } finally {
      vi.useRealTimers()
    }
  })

  it('stops PassAuth keepalive immediately after logout starts', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })

    try {
      window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'full_matrix')
      const fetchMock = vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
        const url = String(input)

        if (url === '/api/me') {
          return jsonResponse({ user: adminUser })
        }

        if (url === '/trada/passauth/api/auth/me') {
          return jsonResponse({ account: { username: adminUser.username } })
        }

        if ((url === '/api/auth/logout' || url === '/trada/passauth/api/auth/logout') && init?.method === 'POST') {
          return new Promise<Response>(() => undefined)
        }

        return rowsResponse()
      })

      render(<App />)

      expect(await screen.findByRole('heading', { name: '全盘透视' })).toBeInTheDocument()
      await act(async () => undefined)

      const moduleKeepAliveCalls = () => fetchMock.mock.calls.filter(([input]) => String(input) === '/api/me').length
      const passAuthKeepAliveCalls = () =>
        fetchMock.mock.calls.filter(([input]) => String(input) === '/trada/passauth/api/auth/me').length
      const initialModuleKeepAliveCalls = moduleKeepAliveCalls()

      fireEvent.pointerDown(window)
      act(() => {
        vi.advanceTimersByTime(10 * 60 * 1000)
      })
      expect(moduleKeepAliveCalls()).toBe(initialModuleKeepAliveCalls + 1)
      expect(passAuthKeepAliveCalls()).toBe(1)

      fireEvent.click(screen.getByRole('button', { name: '用户菜单' }))
      await act(async () => {
        fireEvent.click(screen.getByRole('menuitem', { name: '退出登录' }))
      })

      fireEvent.pointerDown(window)
      act(() => {
        vi.advanceTimersByTime(10 * 60 * 1000)
      })
      expect(moduleKeepAliveCalls()).toBe(initialModuleKeepAliveCalls + 1)
      expect(passAuthKeepAliveCalls()).toBe(1)
    } finally {
      vi.useRealTimers()
    }
  })

  it('keeps supply analysis views in the workbench without embedding calculation history in the supply overview', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'full_matrix')
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)

      if (url === '/api/me') {
        return jsonResponse({ user: adminUser })
      }

      if (isWarehouseProductOverviewUrl(url)) {
        return jsonResponse({ calculationRunId: null, periods: [], rows: [] })
      }

      if (url === '/api/calculation-history') {
        return jsonResponse({
          rows: [
            {
              id: 'RUN-LATEST',
              createdAt: '2026-05-09T10:00:00.000Z',
              pinned: false,
              summary: { coveragePercent: '80.0', shortageQtyTon: '12.000', openAlerts: 1 },
            },
            {
              id: 'RUN-BASELINE',
              createdAt: '2026-05-08T10:00:00.000Z',
              pinned: false,
              summary: { coveragePercent: '70.0', shortageQtyTon: '20.000', openAlerts: 2 },
            },
          ],
        })
      }

      if (url === '/api/calculation-history/diff?baseline=RUN-BASELINE&target=RUN-LATEST') {
        return jsonResponse({ baseline: 'RUN-BASELINE', target: 'RUN-LATEST', rows: [] })
      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '全盘透视' })).toBeInTheDocument()
    const mainNav = screen.getByRole('navigation', { name: '主导航' })
    expect(within(mainNav).queryByRole('button', { name: '供货总览' })).not.toBeInTheDocument()
    expect(within(mainNav).queryByRole('button', { name: '补货队列' })).not.toBeInTheDocument()
    expect(within(mainNav).queryByText('库存信息')).not.toBeInTheDocument()
    expect(within(mainNav).queryByRole('button', { name: '库存走势' })).not.toBeInTheDocument()
    expect(screen.getByRole('tab', { name: '总览' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: '矩阵' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.queryByRole('tab', { name: '补货处理' })).not.toBeInTheDocument()
    expect(within(mainNav).queryByRole('button', { name: '补货清单' })).not.toBeInTheDocument()
    expect(within(mainNav).queryByText('分析处理')).not.toBeInTheDocument()
    expect(within(mainNav).queryByRole('button', { name: '计算历史' })).not.toBeInTheDocument()
    await waitFor(() => expect(screen.queryByText('批次列表')).not.toBeInTheDocument())
  })

  it('shows warehouse inventory in the overview instead of a separate workbench tab', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'full_matrix')
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)

      if (url === '/api/me') {
        return jsonResponse({ user: adminUser })
      }

      if (url.startsWith('/api/warehouse-inventory/overview')) {
        return jsonResponse({
          today: '2026-06-09',
          horizonEnd: '2026-09-07',
          summary: {
            currentShortageCount: 0,
            futureShortageCount: 1,
            okCount: 0,
            currentShortageQtyTon: '0.000',
            futureShortageQtyTon: '60.000',
            earliestShortageDate: '2026-06-20',
            affectedCustomerCount: 1,
          },
          pools: [{
            id: 'WH-001::起酥油',
            warehouseId: 'WH-001',
            warehouseCode: 'WH-001',
            warehouseName: '上海仓',
            productFamily: '起酥油',
            productIds: ['SKU-001', 'SKU-002'],
            productLabels: ['土维艺起酥油 / SKU-001', '紫维艺起酥油 / SKU-002'],
            acceptedCoverageProductIds: ['SKU-001', 'SKU-002'],
            acceptedCoverageProductLabels: ['土维艺起酥油 / SKU-001', '紫维艺起酥油 / SKU-002'],
            currentInventoryQtyTon: '180.000',
            futureInboundQtyTon: '0.000',
            currentShortageQtyTon: '0.000',
            futureShortageQtyTon: '60.000',
            nearestShortageDate: '2026-06-20',
            riskLevel: 'warning',
            acceptedCustomers: [{ customerId: 'CUST-001', customerName: '塔斯汀' }],
            demandCustomers: [{
              customerId: 'CUST-001',
              customerName: '塔斯汀',
              requiredQtyTon: '120.000',
              allocatedQtyTon: '60.000',
              shortageQtyTon: '60.000',
              nearestShortageDate: '2026-06-20',
              acceptedProductIds: ['SKU-001', 'SKU-002'],
            }],
            demandCustomerCount: 1,
            affectedCustomerCount: 1,
            skuRows: [],
            suggestedAction: '2026-06-20前为塔斯汀安排起酥油备选覆盖 SKU 入仓，预计缺口60.000吨。',
          }],
          rows: [
            {
              warehouseId: 'WH-001',
              warehouseCode: 'WH-001',
              warehouseName: '上海仓',
              productId: 'SKU-001',
              productCode: 'SKU-001',
              productName: '土维艺起酥油',
              productFamily: '起酥油',
              currentInventoryQtyTon: '100.000',
              futureInboundQtyTon: '0.000',
              currentShortageQtyTon: '0.000',
              futureShortageQtyTon: '60.000',
              nearestShortageDate: '2026-06-20',
              nearestShortageCustomerId: 'CUST-001',
              nearestShortageCustomerName: '塔斯汀',
              riskLevel: 'warning',
              acceptedCustomers: [{ customerId: 'CUST-001', customerName: '塔斯汀' }],
              demandCustomers: [],
              suggestedAction: '2026-06-20前为塔斯汀补足60.000吨。',
            },
            {
              warehouseId: 'WH-001',
              warehouseCode: 'WH-001',
              warehouseName: '上海仓',
              productId: 'SKU-002',
              productCode: 'SKU-002',
              productName: '紫维艺起酥油',
              productFamily: '起酥油',
              currentInventoryQtyTon: '80.000',
              futureInboundQtyTon: '0.000',
              currentShortageQtyTon: '0.000',
              futureShortageQtyTon: '0.000',
              nearestShortageDate: null,
              nearestShortageCustomerId: null,
              nearestShortageCustomerName: null,
              riskLevel: 'ok',
              acceptedCustomers: [{ customerId: 'CUST-001', customerName: '塔斯汀' }],
              demandCustomers: [],
              suggestedAction: '当前至预测窗口内库存满足已录入客户计划。',
            },
          ],
        })
      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '全盘透视' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('tab', { name: '总览' }))
    expect(screen.getByRole('tab', { name: '总览' })).toHaveAttribute('aria-selected', 'true')
    expect(screen.queryByRole('tab', { name: '仓库产品池' })).not.toBeInTheDocument()
  })

  it.each([
    'result',
    'allocations',
    'shortages',
    'weekly_matrix',
    'snapshot_diff',
    'quotas',
  ])('ignores retired page %s and opens the coverage board', async (storedView) => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', storedView)
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = String(input)

      if (url === '/api/me') {
        return jsonResponse({ user: adminUser })
      }

      if (isWarehouseProductOverviewUrl(url)) {
        return jsonResponse({ calculationRunId: null, periods: [], rows: [] })
      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '全盘透视' })).toBeInTheDocument()
  })

  it('requires confirmation then performs ordered logout and returns to PassAuth after restoring a backup', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'settings')
    const user = userEvent.setup()
    const requests: Array<{ url: string; init?: RequestInit }> = []
    const prompt = vi.spyOn(window, 'prompt').mockReturnValue('取消')

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      requests.push({ url, init })

      if (url === '/api/me') {
        return jsonResponse({ user: adminUser })
      }

      if (url === '/api/users') {
        return rowsResponse(initialUsers)
      }

      if (url === '/api/backups/BACKUP-1/restore' && init?.method === 'POST') {
        return jsonResponse({ row: { id: 'RESTORE-1', status: 'completed' } })
      }

      if (url === '/api/backups') {
        return rowsResponse([
          {
            id: 'BACKUP-1',
            file_name: 'stoka-backup.json',
            file_size_bytes: '2048',
            backup_type: 'manual',
            status: 'completed',
            created_at: '2026-05-01T08:00:00.000Z',
          },
        ])
      }

      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: 'Stoka 设置' })).toBeInTheDocument()
    await userEvent.click(await screen.findByRole('tab', { name: '备份与恢复' }))
    await user.click(await screen.findByRole('button', { name: '恢复' }))

    expect(prompt).not.toHaveBeenCalled()
    const cancelDialog = await screen.findByRole('dialog', { name: '确认恢复备份' })
    expect(within(cancelDialog).getByRole('button', { name: '恢复备份' })).toBeDisabled()
    await user.click(within(cancelDialog).getByRole('button', { name: '取消' }))
    expect(requests.some((request) => request.url === '/api/backups/BACKUP-1/restore')).toBe(false)

    await user.click(screen.getByRole('button', { name: '恢复' }))
    const restoreDialog = await screen.findByRole('dialog', { name: '确认恢复备份' })
    await user.type(within(restoreDialog).getByRole('textbox'), '确认恢复')
    await holdConfirm(within(restoreDialog).getByRole('button', { name: '恢复备份' }))

    await waitFor(() => {
      expect(requests).toContainEqual(
        expect.objectContaining({
          url: '/api/backups/BACKUP-1/restore',
          init: expect.objectContaining({
            body: JSON.stringify({ confirmation: '确认恢复' }),
            method: 'POST',
          }),
        }),
      )
    })
    expect(await screen.findByRole('heading', { name: 'PassAuth 登录' })).toBeInTheDocument()
    expect(requests
      .filter(({ url }) => [
        '/api/backups/BACKUP-1/restore',
        '/trada/passauth/api/auth/logout',
        '/api/auth/logout',
      ].includes(url))
      .map(({ url }) => url))
      .toEqual([
        '/api/backups/BACKUP-1/restore',
        '/trada/passauth/api/auth/logout',
        '/api/auth/logout',
      ])
  })

  it('hard-gates the restored workspace when PassAuth logout fails and retries the full unfinished sequence', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'settings')
    const user = userEvent.setup()
    const requests: Array<{ url: string; init?: RequestInit }> = []
    let passAuthLogoutAttempts = 0

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      requests.push({ url, init })
      if (url === '/api/me') return jsonResponse({ user: adminUser })
      if (url === '/api/users') return rowsResponse(initialUsers)
      if (url === '/api/backups') {
        return rowsResponse([{
          id: 'BACKUP-1',
          file_name: 'stoka-backup.json',
          file_size_bytes: '2048',
          backup_type: 'manual',
          status: 'completed',
          created_at: '2026-05-01T08:00:00.000Z',
        }])
      }
      if (url === '/api/backups/BACKUP-1/restore' && init?.method === 'POST') {
        return jsonResponse({ row: { id: 'RESTORE-1', status: 'completed' } })
      }
      if (url === '/trada/passauth/api/auth/logout' && init?.method === 'POST') {
        passAuthLogoutAttempts += 1
        return passAuthLogoutAttempts === 1
          ? jsonResponse({ message: 'PassAuth 暂时不可用' }, 503)
          : jsonResponse({ ok: true })
      }
      if (url === '/api/auth/logout' && init?.method === 'POST') {
        return jsonResponse({ ok: true })
      }
      return rowsResponse()
    })

    render(<App />)
    expect(await screen.findByRole('heading', { name: 'Stoka 设置' })).toBeInTheDocument()
    await userEvent.click(await screen.findByRole('tab', { name: '备份与恢复' }))
    const detachedWriteButton = screen.getByRole('button', { name: '立即备份' })
    await user.click(await screen.findByRole('button', { name: '恢复' }))
    const dialog = await screen.findByRole('dialog', { name: '确认恢复备份' })
    await user.type(within(dialog).getByRole('textbox'), '确认恢复')
    await holdConfirm(within(dialog).getByRole('button', { name: '恢复备份' }))

    expect(await screen.findByRole('heading', { name: '恢复已完成，请重新登录' })).toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: '主导航' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '立即备份' })).not.toBeInTheDocument()
    fireEvent.click(detachedWriteButton)
    expect(requests.filter(({ url, init }) => url === '/api/backups' && init?.method === 'POST')).toEqual([])
    expect(requests.filter(({ url }) => url === '/api/auth/logout')).toHaveLength(0)

    await user.click(screen.getByRole('button', { name: '重试退出并重新登录' }))
    expect(await screen.findByRole('heading', { name: 'PassAuth 登录' })).toBeInTheDocument()
    expect(requests
      .filter(({ url }) => ['/trada/passauth/api/auth/logout', '/api/auth/logout'].includes(url))
      .map(({ url }) => url))
      .toEqual([
        '/trada/passauth/api/auth/logout',
        '/trada/passauth/api/auth/logout',
        '/api/auth/logout',
      ])
  })

  it('enters the restore hard gate when the server rejects a write even without a browser marker', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'settings')
    const user = userEvent.setup()
    const requestOrder: string[] = []

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      if (url === '/api/me') return jsonResponse({ user: adminUser })
      if (url === '/api/users') return rowsResponse(initialUsers)
      if (url === '/api/backups' && init?.method === 'POST') {
        requestOrder.push('blocked-write')
        return jsonResponse({
          code: 'STOKA_REAUTH_REQUIRED_AFTER_RESTORE',
          message: '数据恢复后需要重新登录 PassAuth 才能继续修改',
          reauthRequired: true,
        }, 423)
      }
      if (url === '/api/backups') return rowsResponse([])
      if (url === '/trada/passauth/api/auth/logout' && init?.method === 'POST') {
        requestOrder.push('passauth-logout')
        return jsonResponse({ message: 'PassAuth 暂时不可用' }, 503)
      }
      if (url === '/api/auth/logout' && init?.method === 'POST') {
        requestOrder.push('local-logout')
        return jsonResponse({ ok: true })
      }
      return appFetchFallback(url)
    })

    render(<App />)
    expect(await screen.findByRole('heading', { name: 'Stoka 设置' })).toBeInTheDocument()
    await userEvent.click(await screen.findByRole('tab', { name: '备份与恢复' }))
    expect(window.localStorage.getItem('stoka:restore-relogin-required:USER-ADMIN')).toBeNull()

    await user.click(await screen.findByRole('button', { name: '立即备份' }))

    expect(await screen.findByRole('heading', { name: '恢复已完成，请重新登录' })).toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: '主导航' })).not.toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('PassAuth 退出失败')
    expect(requestOrder).toEqual(['blocked-write', 'passauth-logout'])
    expect(window.localStorage.getItem('stoka:restore-relogin-required:USER-ADMIN'))
      .toBe(JSON.stringify({ version: 2 }))
  })

  it('starts only one ordered logout when concurrent writes both receive the restore re-auth response', async () => {
    let passAuthLogoutAttempts = 0
    let resolvePassAuthLogout!: (response: Response) => void
    const pendingPassAuthLogout = new Promise<Response>((resolve) => {
      resolvePassAuthLogout = resolve
    })

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      if (url === '/api/me') return jsonResponse({ user: adminUser })
      if (url === '/api/reauth-one' || url === '/api/reauth-two') {
        return jsonResponse({
          code: 'STOKA_REAUTH_REQUIRED_AFTER_RESTORE',
          message: '数据恢复后需要重新登录 PassAuth 才能继续修改',
          reauthRequired: true,
        }, 423)
      }
      if (url === '/trada/passauth/api/auth/logout' && init?.method === 'POST') {
        passAuthLogoutAttempts += 1
        return pendingPassAuthLogout
      }
      return rowsResponse()
    })

    render(<App />)
    expect(await screen.findByRole('heading', { name: '全盘透视' })).toBeInTheDocument()

    const writes = [
      requestJson('/api/reauth-one', { method: 'POST' }).catch((error) => error),
      requestJson('/api/reauth-two', { method: 'PATCH' }).catch((error) => error),
    ]
    await waitFor(() => expect(passAuthLogoutAttempts).toBe(1))

    resolvePassAuthLogout(jsonResponse({ message: 'PassAuth 暂时不可用' }, 503))
    await Promise.all(writes)
    expect(await screen.findByRole('heading', { name: '恢复已完成，请重新登录' })).toBeInTheDocument()
    expect(passAuthLogoutAttempts).toBe(1)
  })

  it('re-runs both logout phases after a remount instead of trusting persisted completion flags', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'settings')
    const user = userEvent.setup()
    const logoutOrder: string[] = []
    let localLogoutAttempts = 0

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      if (url === '/api/me') return jsonResponse({ user: adminUser })
      if (url === '/api/users') return rowsResponse(initialUsers)
      if (url === '/api/backups') {
        return rowsResponse([{
          id: 'BACKUP-1',
          file_name: 'stoka-backup.json',
          file_size_bytes: '2048',
          backup_type: 'manual',
          status: 'completed',
          created_at: '2026-05-01T08:00:00.000Z',
        }])
      }
      if (url === '/api/backups/BACKUP-1/restore' && init?.method === 'POST') {
        return jsonResponse({ row: { id: 'RESTORE-1', status: 'completed' } })
      }
      if (url === '/trada/passauth/api/auth/logout' && init?.method === 'POST') {
        logoutOrder.push('passauth')
        return jsonResponse({ ok: true })
      }
      if (url === '/api/auth/logout' && init?.method === 'POST') {
        localLogoutAttempts += 1
        logoutOrder.push('local')
        return localLogoutAttempts === 1
          ? jsonResponse({ message: 'Stoka 暂时不可用' }, 503)
          : jsonResponse({ ok: true })
      }
      return rowsResponse()
    })

    const view = render(<App />)
    expect(await screen.findByRole('heading', { name: 'Stoka 设置' })).toBeInTheDocument()
    await userEvent.click(await screen.findByRole('tab', { name: '备份与恢复' }))
    await user.click(await screen.findByRole('button', { name: '恢复' }))
    const dialog = await screen.findByRole('dialog', { name: '确认恢复备份' })
    await user.type(within(dialog).getByRole('textbox'), '确认恢复')
    await holdConfirm(within(dialog).getByRole('button', { name: '恢复备份' }))

    expect(await screen.findByRole('heading', { name: '恢复已完成，请重新登录' })).toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: '主导航' })).not.toBeInTheDocument()
    expect(logoutOrder).toEqual(['passauth', 'local'])

    view.unmount()
    render(<App />)
    expect(await screen.findByRole('heading', { name: '恢复已完成，请重新登录' })).toBeInTheDocument()
    expect(screen.queryByRole('navigation', { name: '主导航' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '重试退出并重新登录' }))
    expect(await screen.findByRole('heading', { name: 'PassAuth 登录' })).toBeInTheDocument()
    expect(logoutOrder).toEqual(['passauth', 'local', 'passauth', 'local'])
  })

  it('retries only the unfinished local logout phase within the same mounted session', async () => {
    window.localStorage.setItem('stoka:active-view:USER-ADMIN', 'settings')
    const user = userEvent.setup()
    const logoutOrder: string[] = []
    let localLogoutAttempts = 0

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      if (url === '/api/me') return jsonResponse({ user: adminUser })
      if (url === '/api/users') return rowsResponse(initialUsers)
      if (url === '/api/backups') {
        return rowsResponse([{
          id: 'BACKUP-1',
          file_name: 'stoka-backup.json',
          file_size_bytes: '2048',
          backup_type: 'manual',
          status: 'completed',
          created_at: '2026-05-01T08:00:00.000Z',
        }])
      }
      if (url === '/api/backups/BACKUP-1/restore' && init?.method === 'POST') {
        return jsonResponse({ row: { id: 'RESTORE-1', status: 'completed' } })
      }
      if (url === '/trada/passauth/api/auth/logout' && init?.method === 'POST') {
        logoutOrder.push('passauth')
        return jsonResponse({ ok: true })
      }
      if (url === '/api/auth/logout' && init?.method === 'POST') {
        localLogoutAttempts += 1
        logoutOrder.push('local')
        return localLogoutAttempts === 1
          ? jsonResponse({ message: 'Stoka 暂时不可用' }, 503)
          : jsonResponse({ ok: true })
      }
      return rowsResponse()
    })

    render(<App />)
    expect(await screen.findByRole('heading', { name: 'Stoka 设置' })).toBeInTheDocument()
    await userEvent.click(await screen.findByRole('tab', { name: '备份与恢复' }))
    await user.click(await screen.findByRole('button', { name: '恢复' }))
    const dialog = await screen.findByRole('dialog', { name: '确认恢复备份' })
    await user.type(within(dialog).getByRole('textbox'), '确认恢复')
    await holdConfirm(within(dialog).getByRole('button', { name: '恢复备份' }))
    expect(await screen.findByRole('heading', { name: '恢复已完成，请重新登录' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: '重试退出并重新登录' }))
    expect(await screen.findByRole('heading', { name: 'PassAuth 登录' })).toBeInTheDocument()
    expect(logoutOrder).toEqual(['passauth', 'local', 'local'])
  })

  it.each([
    ['legacy v1', { version: 1, passAuthRevoked: true, localRevoked: true }],
    ['current v2 with client-edited flags', { version: 2, passAuthRevoked: true, localRevoked: true }],
  ] as const)('treats %s persisted completed flags only as a hard-gate marker and calls both logout endpoints', async (_label, marker) => {
    window.localStorage.setItem('stoka:restore-relogin-required:USER-ADMIN', JSON.stringify(marker))
    const user = userEvent.setup()
    const logoutOrder: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      if (url === '/api/me') return jsonResponse({ user: adminUser })
      if (url === '/trada/passauth/api/auth/logout' && init?.method === 'POST') {
        logoutOrder.push('passauth')
        return jsonResponse({ ok: true })
      }
      if (url === '/api/auth/logout' && init?.method === 'POST') {
        logoutOrder.push('local')
        return jsonResponse({ ok: true })
      }
      return rowsResponse()
    })

    render(<App />)
    expect(await screen.findByRole('heading', { name: '恢复已完成，请重新登录' })).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: '重试退出并重新登录' }))

    expect(await screen.findByRole('heading', { name: 'PassAuth 登录' })).toBeInTheDocument()
    expect(logoutOrder).toEqual(['passauth', 'local'])
  })

  it('scopes a persisted restore hard gate to its owning user', async () => {
    window.localStorage.setItem('stoka:restore-relogin-required:USER-A', JSON.stringify({ version: 2 }))
    const otherAdmin = { ...adminUser, id: 'USER-B', username: 'other-admin' }
    const logoutRequests: string[] = []
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input, init) => {
      const url = String(input)
      if (url === '/api/me') return jsonResponse({ user: otherAdmin })
      if (url.includes('/auth/logout') && init?.method === 'POST') logoutRequests.push(url)
      return rowsResponse()
    })

    render(<App />)

    expect(await screen.findByRole('heading', { name: '全盘透视' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '恢复已完成，请重新登录' })).not.toBeInTheDocument()
    expect(logoutRequests).toEqual([])
  })


})
