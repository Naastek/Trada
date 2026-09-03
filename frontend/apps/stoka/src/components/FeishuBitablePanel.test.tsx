// @vitest-environment jsdom
import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { FeishuBitablePanel } from './FeishuBitablePanel'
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
    expect(within(dialog).getByText(/未完成草稿已自动保存/)).toBeInTheDocument()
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
    expect(within(dialog).getByText(/不要手工填写列名/)).toBeInTheDocument()
    expect(within(dialog).queryByRole('combobox', { name: '计划列 · 客户' })).not.toBeInTheDocument()
    expect(within(dialog).queryByRole('textbox', { name: /计划列 · 客户/ })).not.toBeInTheDocument()

    await user.click(within(dialog).getByRole('button', { name: '试连接' }))
    const customerSelect = await screen.findByRole('combobox', { name: '计划列 · 客户' })
    expect(customerSelect).toBeInTheDocument()
    expect(within(dialog).queryByRole('textbox', { name: /计划列 · 客户/ })).not.toBeInTheDocument()

    await user.click(customerSelect)
    expect(await screen.findByRole('option', { name: '客户名称' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: '客户' })).not.toBeInTheDocument()
  })
})
