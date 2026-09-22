// @vitest-environment jsdom
import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FeishuBitablePanel } from './FeishuBitablePanel'
import { StokaFeishuFloatingSync } from './StokaFeishuFloatingSync'
import { publishFeishuSyncStatus } from '../feishuSyncEvents'
import { fallbackUnconfiguredStatus, type FeishuBitablePublicStatus } from '../feishuBitable'
import { feishuSettingsDraftStorageKey, writeFeishuSettingsDraft } from '../feishuBitableDraft'

const ownerId = 'USER-001'

function stubLocalStorage() {
  const store = new Map<string, string>()
  Object.defineProperty(window, 'localStorage', {
    configurable: true,
    value: {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => {
        store.set(key, value)
      },
      removeItem: (key: string) => {
        store.delete(key)
      },
      clear: () => {
        store.clear()
      },
    },
  })
}

function publicStatus(overrides: Partial<FeishuBitablePublicStatus> = {}): FeishuBitablePublicStatus {
  const base = fallbackUnconfiguredStatus()
  return {
    ...base,
    capabilityStatus: 'pending_verification',
    appId: 'cli_demo',
    appIdMasked: 'cli_***',
    appSecretConfigured: true,
    credentialsConfigured: true,
    mapping: {
      plans: { customer: '客户', product: '产品' },
      orders: { customer: '客户', warehouse: '港口大仓' },
    },
    ...overrides,
  }
}

function mockStatus(status: FeishuBitablePublicStatus = publicStatus()) {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const path = String(input)
    if (path.includes('/api/products')) {
      return new Response(JSON.stringify({ rows: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    if (path === '/api/feishu-bitable/settings' && init?.method === 'PUT') {
      return new Response(JSON.stringify(status), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }
    return new Response(JSON.stringify(status), { status: 200, headers: { 'Content-Type': 'application/json' } })
  }))
}

describe('FeishuBitablePanel settings editors', () => {
  beforeEach(() => {
    stubLocalStorage()
    window.history.replaceState(null, '', '?view=settings&section=feishu')
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('does not restore retired source values from an autosaved draft after refreshing and saving', async () => {
    const base = publicStatus()
    const fresh = publicStatus({
      bitableAppTokenConfigured: true, lastProbeStatus: 'connected',
      tables: { ...base.tables, plans: { ...base.tables.plans, configured: true, tableId: 'plans' } },
      mapping: { plans: { customer: '客户', product: '产品', warehouse: '仓库', planDate: '月份', quantity: '箱数',
        productMapping: { 新产品: 'p' }, customerMapping: { 新客户: 'c' }, warehouseMapping: { 新仓库: 'w' } }, orders: {} } as unknown as FeishuBitablePublicStatus['mapping'],
      discoveredTables: [{ tableId: 'plans', tableName: '计划', fieldNames: ['客户', '产品', '仓库', '月份', '箱数'],
        fields: [['客户', ['新客户']], ['产品', ['新产品']], ['仓库', ['新仓库']], ['月份', []], ['箱数', []]].map(([fieldName, options]) => ({ fieldId: String(fieldName), fieldName: String(fieldName), type: 'text', options: options as string[] })) }],
      lastSyncSummary: { plansRead: 1, plansUpserted: 0, plansRemoved: 0, ordersRead: 0, ordersUpserted: 0, ordersRemoved: 0,
        mappingIssues: [{ table: 'plans', message: '客户“旧客户”无法匹配' }] },
    })
    writeFeishuSettingsDraft(ownerId, { updatedAt: '2026-09-07T12:00:00Z',
      planProductMapping: { 旧产品: 'p' }, planCustomerMapping: { 旧客户: 'c' }, planWarehouseMapping: { 旧仓库: 'w' } })
    const saved: Array<{ mapping: unknown }> = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input)
      let payload: unknown = fresh
      if (path.includes('/api/products')) payload = { rows: ['p', 'p2'].map(id => ({ id, product_name: id === 'p' ? '产品' : '另一产品', product_code: id, specification: '16kg/箱', box_weight_kg: '16', status: 'active' })) }
      if (path.includes('/api/customers')) payload = { rows: [{ id: 'c', customer_name: '客户', customer_code: 'C' }] }
      if (path.includes('/api/warehouses')) payload = { rows: [{ id: 'w', warehouse_name: '仓库', warehouse_code: 'W', status: 'active' }] }
      if (path.includes('/api/feishu-bitable/settings') && init?.method === 'PUT') saved.push(JSON.parse(String(init.body)))
      return new Response(JSON.stringify(payload), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }))
    render(<FeishuBitablePanel variant="settings" canManage draftOwnerId={ownerId} />)
    const user = userEvent.setup()
    await user.click(await screen.findByRole('button', { name: '配置计划列映射' }))
    const dialog = await screen.findByRole('dialog', { name: '配置计划列映射' })
    await waitFor(() => expect(within(dialog).queryByRole('combobox', { name: '旧产品' })).not.toBeInTheDocument())
    expect(within(dialog).queryByRole('combobox', { name: '旧客户' })).not.toBeInTheDocument()
    expect(within(dialog).queryByRole('combobox', { name: '旧仓库' })).not.toBeInTheDocument()
    // Keep the 300ms autosave pending: an immediate refresh must persist the
    // current valid choice synchronously instead of restoring the older draft.
    const timeout = window.setTimeout.bind(window)
    vi.spyOn(window, 'setTimeout').mockImplementation((handler, delay, ...args) => (
      delay === 300 ? 0 : timeout(handler, delay, ...args)
    ) as unknown as ReturnType<typeof window.setTimeout>)
    await user.click(within(dialog).getByRole('combobox', { name: '新产品' }))
    await user.click(await screen.findByRole('option', { name: /另一产品/ }))
    await user.click(within(dialog).getByRole('button', { name: '刷新飞书字段与选项' }))
    await waitFor(() => expect(within(dialog).getByRole('button', { name: '保存计划列映射' })).toBeEnabled())
    expect(within(dialog).getByRole('combobox', { name: '新产品' })).toHaveAttribute('data-choice-value', 'p2')
    await user.click(within(dialog).getByRole('button', { name: '保存计划列映射' }))
    await waitFor(() => expect(saved).toHaveLength(1))
    expect(JSON.stringify(saved)).not.toMatch(/旧产品|旧客户|旧仓库/)
    expect(saved[0]).toMatchObject({ mapping: { plans: { productMapping: { 新产品: 'p2' }, customerMapping: { 新客户: 'c' }, warehouseMapping: { 新仓库: 'w' } } } })
  })

  it('keeps workspace collapsed, delegates settings to the supplied callback, and does not duplicate global sync', async () => {
    mockStatus()
    const onOpenSettings = vi.fn()
    window.history.replaceState(null, '', '?view=entry&customerId=customer-1')
    render(<FeishuBitablePanel variant="workspace" draftOwnerId={ownerId} canSync onOpenSettings={onOpenSettings} />)
    const toggle = await screen.findByRole('button', { name: /飞书计划与订单/ })
    expect(screen.queryByRole('heading', { name: '飞书计划与订单' })).not.toBeInTheDocument()
    expect(toggle).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByRole('button', { name: '仅同步计划' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '仅同步订单' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '同步计划和订单' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '重新读取状态' })).not.toBeInTheDocument()
    await userEvent.setup().click(toggle)
    expect(screen.getByRole('button', { name: '重新读取状态' })).toBeVisible()
    await userEvent.setup().click(screen.getByRole('button', { name: '连接飞书多维表格' }))
    expect(onOpenSettings).toHaveBeenCalledOnce()
    expect(window.location.search).toBe('?view=entry&customerId=customer-1')
  })

  it.each(['plans', 'orders'] as const)('does not flag a healthy %s-only connection as an exception', async (configuredTable) => {
    const base = publicStatus({
      capabilityStatus: 'connected',
      credentialsConfigured: true,
      bitableAppTokenConfigured: true,
      tables: {
        ...fallbackUnconfiguredStatus().tables,
        [configuredTable]: {
          ...fallbackUnconfiguredStatus().tables[configuredTable],
          configured: true,
          fieldMappingComplete: true,
          tableId: configuredTable,
          tableName: configuredTable === 'plans' ? '计划表' : '订单表',
        },
      },
    })
    mockStatus(base)
    render(<FeishuBitablePanel variant="workspace" />)
    expect(await screen.findByText(/已接入 · 尚未同步/)).toBeVisible()
    expect(screen.queryByText(/需要处理/)).not.toBeInTheDocument()
  })

  it('shows an unconfigured connection state without manufacturing a mapping exception', async () => {
    mockStatus(fallbackUnconfiguredStatus())
    render(<FeishuBitablePanel variant="workspace" />)
    expect(await screen.findByText(/连接未配置 · 尚未同步/)).toBeVisible()
    expect(screen.queryByText(/需要处理/)).not.toBeInTheDocument()
  })

  it.each([
    ['配置应用凭证', '配置飞书应用凭证'],
    ['配置多维表格', '配置多维表格'],
    ['配置计划列映射', '配置计划列映射'],
    ['配置订单列映射', '配置订单列映射'],
  ])('keeps the workspace URL while opening and closing embedded %s', async (triggerLabel, dialogLabel) => {
    mockStatus()
    const user = userEvent.setup()
    window.history.replaceState(null, '', '?view=entry&customerId=customer-1')
    render(<FeishuBitablePanel variant="settings" canManage draftOwnerId={ownerId} inPlaceSettings />)
    await user.click(await screen.findByRole('button', { name: triggerLabel }))
    expect(await screen.findByRole('dialog', { name: dialogLabel })).toBeVisible()
    expect(window.location.search).toBe('?view=entry&customerId=customer-1')
    await user.click(screen.getByRole('button', { name: '关闭弹窗' }))
    expect(screen.queryByRole('dialog', { name: dialogLabel })).not.toBeInTheDocument()
    expect(window.location.search).toBe('?view=entry&customerId=customer-1')
  })

  it('replaces old panel errors and timestamp after floating sync without remounting', async () => {
    const old = publicStatus({
      lastSyncAt: '2026-09-04T09:18:00Z', lastSyncStatus: 'partial', lastSyncError: '25 条记录未能写入',
      lastSyncSummary: { plansRead: 1, plansUpserted: 0, plansRemoved: 0, ordersRead: 24, ordersUpserted: 0, ordersRemoved: 0, mappingIssues: [{ table: 'orders', recordId: 'old', message: '过时错误' }] },
    })
    const next = publicStatus({
      lastSyncAt: '2026-09-04T11:40:00Z', lastSyncStatus: 'success', lastSyncError: null,
      lastSyncSummary: { plansRead: 1, plansUpserted: 1, plansRemoved: 0, ordersRead: 24, ordersUpserted: 24, ordersRemoved: 0, mappingIssues: [] },
    })
    mockStatus(old)
    const fetchMock = vi.mocked(fetch)
    const original = fetchMock.getMockImplementation()!
    let synced = false
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input) === '/api/feishu-sync/manual') {
        synced = true
        return new Response(JSON.stringify({ sources: {
          plansOrders: { status: 'success', message: '计划与订单已同步', calculationRunId: 'RUN-PANEL-SYNC' },
          inventory: { status: 'skipped', message: '库存来源尚未配置' },
        } }), { status: 200 })
      }
      if (synced && String(input) === '/api/feishu-bitable/status') return new Response(JSON.stringify(next), { status: 200 })
      return original(input, init)
    })
    render(<><FeishuBitablePanel variant="settings" draftOwnerId={ownerId} /><StokaFeishuFloatingSync user={{ id: ownerId, username: 'mock', displayName: 'Mock', role: 'admin' }} /></>)
    expect(await screen.findByText('25 条记录未能写入')).toBeVisible()
    await userEvent.setup().click(screen.getByRole('button', { name: '同步飞书' }))
    expect(await screen.findByText('上次同步 2026/09/04 19:40 · 北京时间')).toBeVisible()
    expect(screen.queryByText('25 条记录未能写入')).not.toBeInTheDocument()
    expect(screen.queryByText('过时错误')).not.toBeInTheDocument()
  })

  it('preserves an unsaved settings field when external sync publishes status', async () => {
    mockStatus()
    const user = userEvent.setup()
    render(<FeishuBitablePanel variant="settings" canManage draftOwnerId={ownerId} />)
    await user.click(await screen.findByRole('button', { name: '配置应用凭证' }))
    const dialog = await screen.findByRole('dialog', { name: '配置飞书应用凭证' })
    const input = within(dialog).getByLabelText(/App ID/)
    await user.clear(input)
    await user.type(input, 'cli_unsaved')
    act(() => publishFeishuSyncStatus(publicStatus({ lastSyncAt: '2026-09-04T12:00:00Z', lastSyncStatus: 'success' }), ownerId))
    expect(input).toHaveValue('cli_unsaved')
  })

  it('does not let a late initial status response replace completed sync status', async () => {
    let resolveStatus!: (response: Response) => void
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => String(input) === '/api/feishu-bitable/status'
      ? new Promise<Response>((resolve) => { resolveStatus = resolve })
      : Promise.resolve(new Response(JSON.stringify({ rows: [] }), { status: 200 }))))
    render(<FeishuBitablePanel variant="workspace" />)
    await waitFor(() => expect(resolveStatus).toBeDefined())
    act(() => publishFeishuSyncStatus(publicStatus({ lastSyncAt: '2026-09-04T12:00:00Z', lastSyncStatus: 'success' }), ''))
    await act(async () => { resolveStatus(new Response(JSON.stringify(publicStatus({ lastSyncError: '过时响应', lastSyncAt: '2026-09-04T09:18:00Z' })), { status: 200 })) })
    await userEvent.setup().click(screen.getByRole('button', { name: /飞书计划与订单/ }))
    expect(screen.getByText('上次同步 2026/09/04 20:00 · 北京时间')).toBeVisible()
    expect(screen.queryByText('过时响应')).not.toBeInTheDocument()
  })

  it('ignores a completed request published by a different signed-in owner', async () => {
    mockStatus()
    render(<FeishuBitablePanel variant="settings" draftOwnerId={ownerId} />)
    expect(await screen.findByText('上次同步 尚未同步')).toBeVisible()
    act(() => publishFeishuSyncStatus(publicStatus({ lastSyncAt: '2026-09-04T12:00:00Z', lastSyncStatus: 'success' }), 'previous-owner'))
    expect(screen.getByText('上次同步 尚未同步')).toBeVisible()
  })

  it('keeps the summary compact and exposes every returned issue on demand', async () => {
    const issues = Array.from({ length: 42 }, (_, index) => ({
      table: index < 4 ? 'plans' as const : 'orders' as const,
      recordId: `demo-record-${index + 1}`,
      message: `示例异常 ${index + 1}`,
    }))
    mockStatus(publicStatus({
      lastProbeAt: '2026-09-04T08:42:10.234Z',
      lastSyncAt: '2026-09-04T08:42:10.234Z',
      lastSyncStatus: 'partial',
      lastSyncError: '42 条记录未能写入',
      lastSyncSummary: { plansRead: 16, plansUpserted: 12, plansRemoved: 0, ordersRead: 46, ordersUpserted: 8, ordersRemoved: 0, mappingIssues: issues },
    }))
    const user = userEvent.setup()
    render(<FeishuBitablePanel variant="workspace" />)
    expect(await screen.findByText(/需要处理 · \d+ 项/)).toBeVisible()
    expect(screen.queryByText('42 条记录未能写入')).not.toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: /飞书计划与订单/ }))
    expect(screen.getByText('部分同步成功')).toBeVisible()
    expect(screen.getByText('42 条记录未能写入')).toBeVisible()
    expect(screen.getByText('上次同步 2026/09/04 16:42 · 北京时间')).toBeVisible()
    expect(screen.getByText('计划：读取 16 · 写入 12 · 移除 0')).toBeVisible()
    expect(screen.getByText('示例异常 42')).not.toBeVisible()
    expect(screen.getByText('cli_***')).not.toBeVisible()
    await user.click(screen.getByText('查看异常明细（42 项）'))
    const region = screen.getByRole('region', { name: '同步异常明细' })
    expect(within(region).getAllByRole('listitem')).toHaveLength(42)
    expect(within(region).getByText('示例异常 42')).toBeVisible()
    expect(within(region).getByText('飞书记录：demo-record-42')).toBeVisible()
    await user.click(screen.getByText('查看异常明细（42 项）'))
    expect(screen.getByText('示例异常 42')).not.toBeVisible()
    await user.click(screen.getByText('连接详情'))
    expect(screen.getByText('cli_***')).toBeVisible()
  })

  it('does not attach a timezone to missing or invalid timestamps', async () => {
    mockStatus(publicStatus({ lastProbeAt: 'invalid-date' }))
    render(<FeishuBitablePanel variant="workspace" />)
    await userEvent.setup().click(await screen.findByRole('button', { name: /飞书计划与订单/ }))
    expect(await screen.findByText('上次探测 时间未知')).toBeVisible()
    expect(screen.getByText('上次同步 尚未同步')).toBeVisible()
    expect(screen.queryByText(/北京时间/)).not.toBeInTheDocument()
  })

  it.each([
    ['success', '同步完成'], ['failed', '同步失败'], ['unexpected', '同步状态待确认'], [null, '尚未同步'],
  ])('renders the %s sync state without treating unknown states as success', async (lastSyncStatus, label) => {
    mockStatus(publicStatus({ lastSyncStatus, lastProbeError: '无法读取表头' }))
    render(<FeishuBitablePanel variant="workspace" />)
    await userEvent.setup().click(await screen.findByRole('button', { name: /飞书计划与订单/ }))
    expect(await screen.findByText(label, { exact: true })).toBeVisible()
    expect(screen.getByText('无法读取表头')).toBeVisible()
    expect(screen.queryByText(/查看异常明细/)).not.toBeInTheDocument()
  })

  it.each(['plans', 'orders'] as const)('uses dropdowns only in %s mapping, including when source options are empty', async (table) => {
    const base = publicStatus()
    const status = publicStatus({
      tables: { ...base.tables, [table]: { ...base.tables[table], tableId: table } },
      mapping: { ...base.mapping, [table]: { customer: '客户', product: '产品', warehouse: '仓库' } },
      discoveredTables: [{ tableId: table, tableName: table, fieldNames: ['客户', '产品', '仓库'], fields: [] }],
    })
    mockStatus(status)
    const user = userEvent.setup()
    render(<FeishuBitablePanel variant="settings" canManage draftOwnerId={ownerId} />)
    const title = table === 'plans' ? '配置计划列映射' : '配置订单列映射'
    await user.click(await screen.findByRole('button', { name: title }))
    const dialog = await screen.findByRole('dialog', { name: title })
    expect(within(dialog).queryByRole('textbox')).not.toBeInTheDocument()
    expect(within(dialog).queryByRole('button', { name: '添加' })).not.toBeInTheDocument()
    expect(within(dialog).queryByText(/补充/)).not.toBeInTheDocument()
    expect(within(dialog).getAllByText(/请.*刷新飞书字段与选项/)).toHaveLength(3)
    await user.click(within(dialog).getByRole('combobox', { name: '客户' }))
    expect(await screen.findByRole('option', { name: '客户' })).toBeInTheDocument()
  })

  it('refreshes newly created Stoka candidates and source options when reopening mappings after sync', async () => {
    const base = publicStatus()
    let added = false
    const status = () => publicStatus({
      tables: { plans: { ...base.tables.plans, tableId: 'plans' }, orders: { ...base.tables.orders, tableId: 'orders' } },
      mapping: {
        plans: { customer: '客户', product: '产品', customerMapping: { 仅计划客户: 'old' }, productMapping: { 仅计划产品: 'old' } } as unknown as Record<string, string>,
        orders: { customer: '客户', product: '产品' },
      },
      discoveredTables: ['plans', 'orders'].map(tableId => ({ tableId, tableName: tableId, fieldNames: ['客户', '产品'], fields: [
        { fieldId: 'c', fieldName: '客户', type: 'text', options: added ? ['新增飞书客户'] : ['旧客户'] },
        { fieldId: 'p', fieldName: '产品', type: 'text', options: added ? ['新增飞书产品'] : ['旧产品'] },
      ] })),
    })
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input)
      let payload: unknown = status()
      if (path === '/api/products') payload = { rows: added ? [{ id: 'new-sku', product_name: '新增SKU', product_code: 'NEW', status: 'active' }] : [] }
      if (path === '/api/customers') payload = { rows: added ? [{ id: 'new-customer', customer_name: '新增客户', customer_code: 'NEW' }] : [] }
      if (path === '/api/warehouses') payload = { rows: [] }
      return new Response(JSON.stringify(payload), { status: 200, headers: { 'Content-Type': 'application/json' } })
    })
    vi.stubGlobal('fetch', fetchMock)
    const user = userEvent.setup()
    render(<FeishuBitablePanel variant="settings" canManage draftOwnerId={ownerId} />)
    await screen.findByRole('button', { name: '配置订单列映射' })
    added = true
    await user.click(screen.getByRole('button', { name: '配置订单列映射' }))
    const customer = await screen.findByRole('combobox', { name: '新增飞书客户' })
    expect(customer).toHaveTextContent('请选择')
    expect(screen.queryByText('仅计划客户')).not.toBeInTheDocument()
    expect(screen.queryByText('仅计划产品')).not.toBeInTheDocument()
    await user.click(customer)
    expect(await screen.findByRole('option', { name: /新增客户/ })).toBeInTheDocument()
    await user.keyboard('{Escape}')
    await user.click(screen.getByRole('combobox', { name: '新增飞书产品' }))
    expect(await screen.findByRole('option', { name: /新增SKU/ })).toBeInTheDocument()
    expect(fetchMock.mock.calls.filter(([path]) => path === '/api/customers').length).toBeGreaterThan(1)
    expect(fetchMock.mock.calls.filter(([path]) => path === '/api/warehouses').length).toBeGreaterThan(1)
  })

  it('keeps long editors in separate dialogs and does not invent column names on the settings page', async () => {
    mockStatus()
    render(<FeishuBitablePanel variant="settings" canManage canSync draftOwnerId={ownerId} />)

    expect(await screen.findByRole('button', { name: '配置应用凭证' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '配置多维表格' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '配置计划列映射' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '配置订单列映射' })).toBeInTheDocument()
    expect(screen.getAllByText(/请先试连接，再从下拉选择飞书列/)).toHaveLength(2)
    expect(screen.queryByLabelText(/App ID/)).not.toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: '计划列 · 客户' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '仅同步计划' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '仅同步订单' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '同步计划和订单' })).not.toBeInTheDocument()
  })

  it('opens the requested editor from the URL and restores a non-secret draft', async () => {
    writeFeishuSettingsDraft(ownerId, {
      appId: 'cli_draft_app',
      updatedAt: '2026-09-03T12:00:00.000Z',
    })
    window.history.replaceState(null, '', '?view=settings&section=feishu&panel=credentials')
    mockStatus()
    render(<FeishuBitablePanel variant="settings" canManage draftOwnerId={ownerId} />)

    const dialog = await screen.findByRole('dialog', { name: '配置飞书应用凭证' })
    await waitFor(() => {
      expect(within(dialog).getByLabelText(/App ID/)).toHaveValue('cli_draft_app')
    })
    expect(within(dialog).getByText(/草稿已自动保存/)).toBeInTheDocument()
  })

  it('auto-saves unfinished table links without writing App Secret', async () => {
    mockStatus()
    const user = userEvent.setup()
    render(<FeishuBitablePanel variant="settings" canManage draftOwnerId={ownerId} />)

    await user.click(await screen.findByRole('button', { name: '配置应用凭证' }))
    const dialog = await screen.findByRole('dialog', { name: '配置飞书应用凭证' })
    await waitFor(() => {
      expect(within(dialog).getByLabelText(/App ID/)).toHaveValue('cli_demo')
    })
    await user.clear(within(dialog).getByLabelText(/App ID/))
    await user.type(within(dialog).getByLabelText(/App ID/), 'cli_typed')
    await user.type(within(dialog).getByLabelText(/App Secret/), 'plaintext-secret')

    await waitFor(() => {
      expect(window.localStorage.getItem(feishuSettingsDraftStorageKey(ownerId))).toContain('cli_typed')
    })
    expect(window.localStorage.getItem(feishuSettingsDraftStorageKey(ownerId))).not.toMatch(/plaintext-secret|appSecret/i)
  })

  it('writes the editor panel into the URL so refresh can reopen it', async () => {
    mockStatus()
    const user = userEvent.setup()
    render(<FeishuBitablePanel variant="settings" canManage draftOwnerId={ownerId} />)

    await user.click(await screen.findByRole('button', { name: '配置计划列映射' }))
    expect(await screen.findByRole('dialog', { name: '配置计划列映射' })).toBeInTheDocument()
    expect(window.location.search).toContain('panel=plan-mapping')

    await user.click(screen.getByRole('button', { name: '关闭弹窗' }))
    await waitFor(() => {
      expect(screen.queryByRole('dialog', { name: '配置计划列映射' })).not.toBeInTheDocument()
    })
    expect(window.location.search).not.toContain('panel=')
  })

  it('loads Feishu column names after probe and lets the user pick mapping from a dropdown', async () => {
    const user = userEvent.setup()
    const table = fallbackUnconfiguredStatus().tables.plans
    const initial = publicStatus({
      mapping: { plans: {}, orders: {} },
      tables: {
        plans: { ...table, configured: true, tableId: 'tblPlans', capabilityStatus: 'pending_verification' },
        orders: fallbackUnconfiguredStatus().tables.orders,
      },
    })
    const probed = {
      ...initial,
      discoveredTables: [{
        tableId: 'tblPlans',
        tableName: '客户计划',
        fieldNames: ['客户名称', 'SKU', '开始日', '结束日', '吨数'],
      }],
    }
    let current = initial
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) === '/api/feishu-bitable/probe' && init?.method === 'POST') {
        current = probed
      }
      return new Response(JSON.stringify(current), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }))

    render(<FeishuBitablePanel variant="settings" canManage draftOwnerId={ownerId} />)

    await user.click(await screen.findByRole('button', { name: '配置计划列映射' }))
    const dialog = await screen.findByRole('dialog', { name: '配置计划列映射' })
    expect(within(dialog).getByText(/未读取到飞书计划表列/)).toBeInTheDocument()
    expect(within(dialog).queryByRole('combobox', { name: '客户' })).not.toBeInTheDocument()
    expect(within(dialog).queryByRole('textbox', { name: /客户/ })).not.toBeInTheDocument()

    await user.click(within(dialog).getByRole('button', { name: '试连接' }))
    const customerSelect = await screen.findByRole('combobox', { name: '客户' })
    expect(customerSelect).toBeInTheDocument()
    expect(within(dialog).queryByRole('textbox', { name: /客户/ })).not.toBeInTheDocument()

    await user.click(customerSelect)
    expect(await screen.findByRole('option', { name: '客户名称' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: '客户' })).not.toBeInTheDocument()
  })

  it('renders discovered product options and allows mapping them to Stoka products', async () => {
    const user = userEvent.setup()
    const base = publicStatus()
    const probed = {
      ...base,
      tables: {
        plans: {
          ...base.tables.plans,
          tableId: 'tblPlans',
          tableName: '客户计划',
        },
        orders: {
          ...base.tables.orders,
          tableId: null,
          tableName: null,
        },
      },
      mapping: {
        plans: { customer: '客户名称', product: '产品名称', planDate: '月份', warehouse: '仓库', totalQtyTon: '数量' },
        orders: {},
      },
      discoveredTables: [{
        tableId: 'tblPlans',
        tableName: '客户计划',
        fieldNames: ['客户名称', '产品名称', '月份', '仓库', '数量'],
        fields: [
          { fieldId: 'fld-p', fieldName: '产品名称', type: 'singleSelect', options: ['土维艺起酥油', '未匹配产品'] },
        ],
      }],
    }

    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input)
      if (path.includes('/api/products')) {
        return new Response(JSON.stringify({
          rows: [
            { id: 'prod-001', product_name: '土维艺起酥油', product_code: 'TWY-01', specification: '16kg/箱', package_unit: '箱', box_weight_kg: '16.00', status: 'active' },
            { id: 'prod-pending', product_name: '待配置产品', product_code: 'PENDING', package_unit: '箱', box_weight_kg: null, status: 'active', storage_state: 'pending' },
          ],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      return new Response(JSON.stringify(probed), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }))

    render(<FeishuBitablePanel variant="settings" canManage draftOwnerId={ownerId} />)

    await user.click(await screen.findByRole('button', { name: '配置计划列映射' }))
    const dialog = await screen.findByRole('dialog', { name: '配置计划列映射' })
    expect(within(dialog).getByText('产品映射')).toBeInTheDocument()
    expect(within(dialog).getByText('土维艺起酥油')).toBeInTheDocument()
    await user.click(within(dialog).getByRole('combobox', { name: '未匹配产品' }))
    expect(screen.getByRole('option', { name: /土维艺起酥油/ })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: /待配置产品/ })).not.toBeInTheDocument()
  })

  it('saves only manual value maps', async () => {
    const user = userEvent.setup()
    const base = publicStatus()
    const mapped = {
      ...base,
      tables: {
        plans: { ...base.tables.plans, configured: true, tableId: 'tblPlans', fieldMappingComplete: true },
        orders: base.tables.orders,
      },
      mapping: {
        plans: {
          customer: '客户', product: '产品', planDate: '月份', warehouse: '仓库', quantity: '数量', unit: '单位',
          customerMapping: { '客户A': 'cust-a' },
          productMapping: { '产品A': 'prod-a' },
          warehouseMapping: { 上海: 'wh-shanghai' },
          unitMapping: { 桶: 'package:桶' },
        },
        orders: {},
      },
      discoveredTables: [{
        tableId: 'tblPlans', tableName: '计划',
        fieldNames: ['客户', '产品', '月份', '仓库', '数量', '单位'],
        fields: [
          { fieldId: 'customer', fieldName: '客户', type: 'singleSelect', options: ['客户A'] },
          { fieldId: 'product', fieldName: '产品', type: 'singleSelect', options: ['产品A'] },
          { fieldId: 'warehouse', fieldName: '仓库', type: 'singleSelect', options: ['上海'] },
          { fieldId: 'unit', fieldName: '单位', type: 'singleSelect', options: ['箱', '桶'] },
        ],
      }],
    }
    const payloads: unknown[] = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input)
      if (path.includes('/api/products')) return new Response(JSON.stringify({ rows: [{ id: 'prod-a', product_name: '产品A', product_code: 'A', specification: '20kg/桶', package_unit: '桶', box_weight_kg: '20', status: 'active' }] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      if (path.includes('/api/customers')) return new Response(JSON.stringify({ rows: [{ id: 'cust-a', customer_name: '客户A', customer_code: 'A' }] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      if (path.includes('/api/warehouses')) return new Response(JSON.stringify({ rows: [{ id: 'wh-shanghai', warehouse_name: '上海', warehouse_code: 'SH', port_name: '上海', status: 'active' }] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      if (path.includes('/api/feishu-bitable/settings') && init?.method === 'PUT') {
        payloads.push(JSON.parse(String(init.body)))
      }
      return new Response(JSON.stringify(mapped), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }))

    render(<FeishuBitablePanel variant="settings" canManage draftOwnerId={ownerId} />)
    await user.click(await screen.findByRole('button', { name: '配置计划列映射' }))
    const dialog = await screen.findByRole('dialog', { name: '配置计划列映射' })
    expect(within(dialog).queryByText('单位映射')).not.toBeInTheDocument()
    expect(within(dialog).queryByRole('combobox', { name: '单位' })).not.toBeInTheDocument()
    expect(within(dialog).queryByText(/旧版/)).not.toBeInTheDocument()
    expect(within(dialog).getByRole('combobox', { name: '数量（箱）' })).toHaveAttribute('aria-required', 'true')
    await user.click(within(dialog).getByRole('button', { name: '保存计划列映射' }))
    await waitFor(() => expect(payloads).toHaveLength(1))
    expect(payloads[0]).toMatchObject({ mapping: { plans: { quantity: '数量', customerMapping: { '客户A': 'cust-a' }, warehouseMapping: { 上海: 'wh-shanghai' } } } })
    expect(JSON.stringify(payloads[0])).not.toMatch(/unitMapping|totalQtyTon|totalBoxQty|"unit"/)

  })

  it('leaves exact-name customer and product matches blank until the user selects them', async () => {
    const user = userEvent.setup()
    const base = publicStatus()
    const status = {
      ...base,
      bitableAppTokenConfigured: true,
      tables: { plans: { ...base.tables.plans, configured: true, tableId: 'tblPlans' }, orders: base.tables.orders },
      mapping: { plans: { customer: '客户', product: '产品', planDate: '月份', warehouse: '仓库', quantity: '数量', unit: '单位' }, orders: {} },
      discoveredTables: [{
        tableId: 'tblPlans', tableName: '计划', fieldNames: ['客户', '产品', '月份', '仓库', '数量', '单位'],
        fields: [
          { fieldId: 'customer', fieldName: '客户', type: 'singleSelect', options: ['客户A'] },
          { fieldId: 'product', fieldName: '产品', type: 'singleSelect', options: ['产品A'] },
          { fieldId: 'warehouse', fieldName: '仓库', type: 'singleSelect', options: ['上海'] },
          { fieldId: 'unit', fieldName: '单位', type: 'singleSelect', options: ['箱'] },
        ],
      }],
    }
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input)
      if (path.includes('/api/products')) return new Response(JSON.stringify({ rows: [{ id: 'prod-a', product_name: '产品A', product_code: 'A', status: 'active' }] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      if (path.includes('/api/customers')) return new Response(JSON.stringify({ rows: [{ id: 'cust-a', customer_name: '客户A', customer_code: 'A' }] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      if (path.includes('/api/warehouses')) return new Response(JSON.stringify({ rows: [{ id: 'wh-shanghai', warehouse_name: '上海', warehouse_code: 'SH', port_name: '上海', status: 'active' }] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      return new Response(JSON.stringify(status), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }))

    render(<FeishuBitablePanel variant="settings" canManage draftOwnerId={ownerId} />)
    await user.click(await screen.findByRole('button', { name: '配置计划列映射' }))
    const dialog = await screen.findByRole('dialog', { name: '配置计划列映射' })
    expect(within(dialog).getByRole('combobox', { name: '客户A' })).toHaveAttribute('data-choice-value', '')
    expect(within(dialog).getByRole('combobox', { name: '产品A' })).toHaveAttribute('data-choice-value', '')
  })

  it('detects a new Feishu product and opens its manual product mapping without selecting a SKU', async () => {
    const user = userEvent.setup()
    const base = publicStatus()
    const status = {
      ...base,
      bitableAppTokenConfigured: true,
      tables: { plans: { ...base.tables.plans, configured: true, tableId: 'tblPlans' }, orders: base.tables.orders },
      mapping: { plans: { customer: '客户', product: '产品', planDate: '月份', warehouse: '仓库', quantity: '数量', unit: '单位' }, orders: {} },
      discoveredTables: [{
        tableId: 'tblPlans', tableName: '计划', fieldNames: ['客户', '产品', '月份', '仓库', '数量', '单位'],
        fields: [{ fieldId: 'product', fieldName: '产品', type: 'singleSelect', options: ['新桶装产品'] }],
      }],
    }
    const detection = {
      tables: {
        plans: { tableId: 'tblPlans', productField: '产品', sourceProducts: ['新桶装产品'], pendingProducts: [{ sourceValue: '新桶装产品', reason: 'unmapped' }], recordsRead: 1, error: null },
        orders: { tableId: null, productField: null, sourceProducts: [], pendingProducts: [], recordsRead: null, error: null },
      },
    }
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input)
      if (path.includes('/api/feishu-bitable/detect-mappings')) return new Response(JSON.stringify(detection), { status: 200, headers: { 'Content-Type': 'application/json' } })
      if (path.includes('/api/products')) return new Response(JSON.stringify({ rows: [{ id: 'prod-bucket', product_name: '桶装产品', product_code: 'BUCKET-20', specification: '20kg/桶', package_unit: '桶', box_weight_kg: '20', status: 'active' }] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      if (path.includes('/api/customers') || path.includes('/api/warehouses')) return new Response(JSON.stringify({ rows: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      return new Response(JSON.stringify(status), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }))

    render(<FeishuBitablePanel variant="settings" canManage draftOwnerId={ownerId} />)

    await user.click(await screen.findByRole('button', { name: '匹配 1 个产品' }))
    const dialog = await screen.findByRole('dialog', { name: '配置计划列映射' })
    expect(within(dialog).getByText(/检测到 1 个待处理产品：新桶装产品/)).toBeInTheDocument()
    expect(within(dialog).getByRole('combobox', { name: '新桶装产品' })).toHaveAttribute('data-choice-value', '')
  })

  it.each(['ready', 'pending'] as const)('recomputes detection for a mapped product with storage state %s', async (storageState) => {
    const base = publicStatus()
    const status = {
      ...base,
      bitableAppTokenConfigured: true,
      tables: { plans: { ...base.tables.plans, configured: true, tableId: 'tblPlans' }, orders: base.tables.orders },
      mapping: { plans: { product: '产品', productMapping: { '新桶装产品': 'prod-bucket' } }, orders: {} },
    }
    const detection = {
      tables: {
        // Detection snapshots are intentionally immutable. The UI must re-evaluate them using the saved map above.
        plans: { tableId: 'tblPlans', productField: '产品', sourceProducts: ['新桶装产品'], pendingProducts: [{ sourceValue: '新桶装产品', reason: 'unmapped' }], recordsRead: 2, error: null },
        orders: { tableId: null, productField: null, sourceProducts: [], pendingProducts: [], recordsRead: null, error: null },
      },
    }
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input)
      if (path.includes('/api/feishu-bitable/detect-mappings')) return new Response(JSON.stringify(detection), { status: 200, headers: { 'Content-Type': 'application/json' } })
      if (path.includes('/api/products')) return new Response(JSON.stringify({ rows: [{ id: 'prod-bucket', product_name: '桶装产品', product_code: 'BUCKET-20', specification: '20kg/桶', package_unit: '桶', box_weight_kg: '20', status: 'active', storage_state: storageState }] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      if (path.includes('/api/customers') || path.includes('/api/warehouses')) return new Response(JSON.stringify({ rows: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      return new Response(JSON.stringify(status), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }))

    render(<FeishuBitablePanel variant="settings" canManage draftOwnerId={ownerId} />)

    const expected = storageState === 'pending' ? '计划表：已读取 2 条记录，1 个产品待手动匹配' : '计划表：已读取 2 条记录，暂无待匹配产品'
    expect(await screen.findByText(expected)).toBeInTheDocument()
  })

  it('shows an HTTP-successful but incomplete detection as an error instead of all matched', async () => {
    const base = publicStatus()
    const status = {
      ...base,
      bitableAppTokenConfigured: true,
      tables: { plans: { ...base.tables.plans, configured: true, tableId: 'tblPlans' }, orders: base.tables.orders },
      mapping: { plans: { product: '产品' }, orders: {} },
    }
    const detection = {
      tables: {
        plans: { tableId: 'tblPlans', productField: '产品', sourceProducts: [], pendingProducts: [], recordsRead: null, error: '产品列不存在，请重新选择列映射' },
        orders: { tableId: null, productField: null, sourceProducts: [], pendingProducts: [], recordsRead: null, error: null },
      },
    }
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const path = String(input)
      if (path.includes('/api/feishu-bitable/detect-mappings')) return new Response(JSON.stringify(detection), { status: 200, headers: { 'Content-Type': 'application/json' } })
      if (path.includes('/api/products') || path.includes('/api/customers') || path.includes('/api/warehouses')) return new Response(JSON.stringify({ rows: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      return new Response(JSON.stringify(status), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }))

    render(<FeishuBitablePanel variant="settings" canManage draftOwnerId={ownerId} />)

    expect(await screen.findByRole('alert')).toHaveTextContent('计划表待匹配产品检测未完成')
    expect(screen.getByText(/计划表：检测未完成，产品列不存在/)).toBeInTheDocument()
    expect(screen.getByText(/订单表：尚未检测/)).toBeInTheDocument()
  })

  it('opens a read-only preview and never calls sync', async () => {
    const user = userEvent.setup()
    const status = publicStatus({
      mapping: { plans: { customer: '客户', product: '产品', planDate: '月份', warehouse: '仓库', quantity: '数量', unit: '单位' }, orders: {} },
      tables: {
        plans: { ...publicStatus().tables.plans, configured: true, tableId: 'tblPlans', fieldMappingComplete: true },
        orders: publicStatus().tables.orders,
      },
    })
    const requests: Array<{ path: string; method?: string }> = []
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const path = String(input)
      requests.push({ path, method: init?.method })
      if (path.includes('/api/feishu-bitable/preview')) {
        return new Response(JSON.stringify({ table: 'plans', mode: 'box_quantity', recordsRead: 1, validCount: 1, issues: [], truncated: false, rows: [{ recordId: 'rec1', sourceBoxQty: '100', customerId: 'cust-a', productId: 'prod-a', warehouseId: 'wh-shanghai', packageUnit: '箱', packageWeightKg: '16.000', qtyTon: '1.600', boxQty: 100 }] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      }
      if (path.includes('/api/products') || path.includes('/api/customers') || path.includes('/api/warehouses')) return new Response(JSON.stringify({ rows: [] }), { status: 200, headers: { 'Content-Type': 'application/json' } })
      return new Response(JSON.stringify(status), { status: 200, headers: { 'Content-Type': 'application/json' } })
    }))

    render(<FeishuBitablePanel variant="settings" canManage canSync draftOwnerId={ownerId} />)
    await user.click(await screen.findByRole('button', { name: '预览计划换算' }))
    const dialog = await screen.findByRole('dialog', { name: '计划换算预览（只读）' })
    expect(within(dialog).getByText(/不会写入计划、订单或库存/)).toBeInTheDocument()
    expect(within(dialog).getByText('1.600')).toBeInTheDocument()
    expect(within(dialog).getByText('16.000 kg/箱')).toBeInTheDocument()
    expect(within(dialog).getByText('100 箱')).toBeInTheDocument()
    expect(requests.some((request) => request.path.includes('/api/feishu-bitable/sync'))).toBe(false)
  })

})
