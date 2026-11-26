import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { emptyData, type AppData, type User } from '../../types'
import { PreferencesPage } from './PreferencesPage'

const data: AppData = {
  ...emptyData,
  customers: [
    { id: 'CUST-001', customer_code: 'CUST-001', customer_name: '塔斯汀' },
    { id: 'CUST-002', customer_code: 'CUST-002', customer_name: '喜茶' },
  ],
}

const self: User = {
  id: 'USER-001', username: 'planner', displayName: '计划员', role: 'planner', defaultCustomerId: 'CUST-001', defaultAllCustomers: false,
}

const directoryRows = [
  {
    userId: 'USER-001', displayName: '计划员', status: 'active', isCurrentUser: true,
    responsibleCustomers: [{ customerId: 'CUST-001', customerName: '塔斯汀' }],
    defaultCustomers: [{ customerId: 'CUST-001', customerName: '塔斯汀' }], defaultAllCustomers: false, updatedAt: '2026-09-05T08:30:00.000Z',
  },
  {
    userId: 'USER-002', displayName: '订单专员', status: 'active', isCurrentUser: false,
    responsibleCustomers: [{ customerId: 'CUST-002', customerName: '喜茶' }],
    defaultCustomers: [], defaultAllCustomers: true, updatedAt: null,
  },
]

function renderSettings(user: User = self, onUserPreferencesChange = vi.fn()) {
  return render(
    <PreferencesPage
      data={data}
      user={user}
      onUserPreferencesChange={onUserPreferencesChange}
    />,
  )
}

function response(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } })
}

describe('Customer workspace preferences', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '?view=preferences')
  })

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('removes background instructions and help tooltips while leaving dirty and error feedback visible', async () => {
    const actor = userEvent.setup()
    vi.stubGlobal('fetch', vi.fn(async () => response({ rows: directoryRows })))
    renderSettings()
    expect(screen.queryByText('已选择 0 个客户。')).not.toBeInTheDocument()
    expect(screen.queryByText('当前修改已保存。')).not.toBeInTheDocument()
    expect(screen.queryByText(/可多选，通过拖动/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '我负责的客户说明' })).not.toBeInTheDocument()
    await actor.click(screen.getByRole('checkbox', { name: '我负责的客户：喜茶' }))
    expect(screen.getByText('有未保存的修改')).toBeInTheDocument()
  })

  it('saves ordered multi-customer responsibility and defaults through one self endpoint', async () => {
    const actor = userEvent.setup()
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === '/api/user-preferences/customer-directory') return response({ rows: directoryRows })
      if (String(input) === '/api/user-preferences/customer-workspace') return response({
        responsibleCustomerIds: ['CUST-002', 'CUST-001'], defaultCustomerIds: ['CUST-002', 'CUST-001'], defaultAllCustomers: false,
      })
      return response({})
    })
    vi.stubGlobal('fetch', fetchMock)
    const onUserPreferencesChange = vi.fn()
    renderSettings(self, onUserPreferencesChange)

    await actor.click(screen.getByRole('checkbox', { name: '我负责的客户：喜茶' }))
    await actor.click(screen.getByRole('checkbox', { name: '我负责的客户：塔斯汀' }))
    await actor.click(screen.getByRole('checkbox', { name: '我的默认客户：喜茶' }))
    await actor.click(within(screen.getByLabelText('我的默认客户')).getByRole('button', { name: '将喜茶上移' }))
    await actor.click(screen.getByRole('button', { name: '保存个人偏好' }))

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/user-preferences/customer-workspace', expect.objectContaining({
      method: 'PUT',
      body: JSON.stringify({ responsibleCustomerIds: ['CUST-002', 'CUST-001'], defaultCustomerIds: ['CUST-002', 'CUST-001'], defaultAllCustomers: false }),
    })))
    expect(onUserPreferencesChange).toHaveBeenCalledWith(expect.objectContaining({ responsibleCustomerIds: ['CUST-002', 'CUST-001'] }))
  })

  it('saves the default plan model from personal preferences and reports success', async () => {
    const actor = userEvent.setup()
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === '/api/user-preferences/customer-directory') return response({ rows: directoryRows })
      if (String(input) === '/api/user-preferences/default-plan-model') return response({ userId: 'USER-001', defaultPlanModel: 'daily_linear' })
      return response({})
    })
    vi.stubGlobal('fetch', fetchMock)
    const onUserPreferencesChange = vi.fn()
    renderSettings({ ...self, defaultPlanModel: 'iso_week_linear' }, onUserPreferencesChange)

    expect(screen.getByRole('combobox', { name: '默认计划口径' })).toHaveTextContent('周线性')
    await actor.click(screen.getByRole('combobox', { name: '默认计划口径' }))
    await actor.click(screen.getByRole('option', { name: '日线性' }))
    await actor.click(screen.getByRole('button', { name: '保存默认口径' }))

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/user-preferences/default-plan-model', expect.objectContaining({
      method: 'PUT', body: JSON.stringify({ planModel: 'daily_linear' }),
    })))
    expect(onUserPreferencesChange).toHaveBeenCalledWith(expect.objectContaining({ defaultPlanModel: 'daily_linear' }))
    expect(screen.getByText('默认计划口径已保存。')).toBeInTheDocument()
  })

  it('keeps the selected default plan model editable after a failed save', async () => {
    const actor = userEvent.setup()
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === '/api/user-preferences/customer-directory') return response({ rows: directoryRows })
      if (String(input) === '/api/user-preferences/default-plan-model') return response({ message: '暂时无法保存默认口径' }, 500)
      return response({})
    }))
    renderSettings({ ...self, defaultPlanModel: 'iso_week_linear' })

    await actor.click(screen.getByRole('combobox', { name: '默认计划口径' }))
    await actor.click(screen.getByRole('option', { name: '日线性' }))
    await actor.click(screen.getByRole('button', { name: '保存默认口径' }))

    expect(await screen.findByText('暂时无法保存默认口径')).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: '默认计划口径' })).toHaveTextContent('日线性')
    expect(screen.getByRole('button', { name: '保存默认口径' })).toBeEnabled()
  })

  it('shows every user to a non-admin without offering another user edit controls', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response({ rows: directoryRows })))
    renderSettings()

    expect(await screen.findByRole('table', { name: '团队客户配置' })).toHaveTextContent('订单专员')
    expect(screen.getByText('计划员（我）')).toBeInTheDocument()
    expect(screen.getByRole('table', { name: '团队客户配置' })).toHaveTextContent('1.')
    expect(screen.queryByRole('button', { name: /编辑订单专员/ })).not.toBeInTheDocument()
    expect(screen.queryByText('管理其他用户')).not.toBeInTheDocument()
  })

  it('keeps the draft after a failed save and locks saving in flight', async () => {
    const actor = userEvent.setup()
    let resolveSave!: (value: Response) => void
    vi.stubGlobal('fetch', vi.fn((input: RequestInfo | URL) => {
      if (String(input) === '/api/user-preferences/customer-directory') return Promise.resolve(response({ rows: directoryRows }))
      return new Promise<Response>((resolve) => { resolveSave = resolve })
    }))
    renderSettings()
    await actor.click(screen.getByRole('checkbox', { name: '我负责的客户：喜茶' }))
    const saveButton = screen.getByRole('button', { name: '保存个人偏好' })
    await actor.click(saveButton)
    expect(saveButton).toHaveAttribute('aria-disabled', 'true')
    expect(saveButton).toHaveAttribute('aria-busy', 'true')

    await act(async () => { resolveSave(response({ message: '暂时无法保存' }, 500)) })
    expect(await screen.findByText('暂时无法保存')).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: '我负责的客户：喜茶' })).toBeChecked()
    expect(screen.getByRole('button', { name: '保存个人偏好' })).toBeEnabled()
  })

  it('sends an empty default list when all customers is the explicit default', async () => {
    const actor = userEvent.setup()
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input) === '/api/user-preferences/customer-directory') return response({ rows: directoryRows })
      return response({ responsibleCustomerIds: [], defaultCustomerIds: [], defaultAllCustomers: true })
    })
    vi.stubGlobal('fetch', fetchMock)
    renderSettings()
    await actor.click(screen.getByRole('checkbox', { name: '默认打开全部客户' }))
    await actor.click(screen.getByRole('button', { name: '保存个人偏好' }))
    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/api/user-preferences/customer-workspace', expect.objectContaining({
      body: JSON.stringify({ responsibleCustomerIds: [], defaultCustomerIds: [], defaultAllCustomers: true }),
    })))
  })

  it('reloads the self editor from unified fields and keeps unknown ids visible as a data gap', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response({ rows: directoryRows })))
    const view = renderSettings({
      ...self,
      responsibleCustomerIds: ['CUST-002', 'GONE'],
      defaultCustomerIds: ['CUST-002'],
      defaultAllCustomers: false,
    })

    expect(screen.getByRole('checkbox', { name: '我负责的客户：喜茶' })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: '我的默认客户：喜茶' })).toBeChecked()
    expect(screen.getByText(/1 个客户当前不在可选范围内/)).toBeInTheDocument()

    view.rerender(
      <PreferencesPage
        data={data}
        user={{ ...self, responsibleCustomerIds: ['CUST-001'], defaultAllCustomers: true, defaultCustomerIds: [] }}
        onUserPreferencesChange={vi.fn()}
      />,
    )
    expect(screen.getByRole('checkbox', { name: '我负责的客户：塔斯汀' })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: '默认打开全部客户' })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: '我的默认客户：喜茶' })).toBeDisabled()
  })

  it('does not erase a dirty draft when an unrelated current-user field reloads', async () => {
    const actor = userEvent.setup()
    vi.stubGlobal('fetch', vi.fn(async () => response({ rows: directoryRows })))
    const view = renderSettings()
    await actor.click(screen.getByRole('checkbox', { name: '我负责的客户：喜茶' }))
    view.rerender(
      <PreferencesPage
        data={data}
        user={{ ...self, roleLabel: '计划协调' }}
        onUserPreferencesChange={vi.fn()}
      />,
    )
    expect(screen.getByRole('checkbox', { name: '我负责的客户：喜茶' })).toBeChecked()
    expect(screen.getByText('有未保存的修改')).toBeInTheDocument()
  })

  it('hides customers disabled from planning in personal preference pickers', () => {
    vi.stubGlobal('fetch', vi.fn(async () => response({ rows: directoryRows })))
    render(
      <PreferencesPage
        data={{
          ...data,
          customers: [
            { id: 'CUST-001', customer_code: 'CUST-001', customer_name: '塔斯汀', planning_enabled: true, planning_sort_order: 0 },
            { id: 'CUST-002', customer_code: 'CUST-002', customer_name: '喜茶', planning_enabled: false, planning_sort_order: null },
          ],
        }}
        user={self}
        onUserPreferencesChange={vi.fn()}
      />,
    )
    expect(screen.getByRole('checkbox', { name: '我负责的客户：塔斯汀' })).toBeInTheDocument()
    expect(screen.queryByRole('checkbox', { name: '我负责的客户：喜茶' })).not.toBeInTheDocument()
  })

  it('shows a retryable error instead of treating a malformed directory response as an empty roster', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response({ rows: [{ userId: 'USER-001' }] })))
    renderSettings()
    expect(await screen.findByText('团队客户配置响应不完整，请重新读取。')).toBeInTheDocument()
    expect(screen.queryByText('暂无团队客户配置')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '重新读取' })).toBeInTheDocument()
  })
})
