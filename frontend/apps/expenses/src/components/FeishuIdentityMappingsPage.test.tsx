import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import * as api from '../api/client'
import { FeishuIdentityMappingsPage } from './FeishuIdentityMappingsPage'

vi.mock('../api/client', async () => {
  const actual = await vi.importActual<typeof import('../api/client')>('../api/client')
  return { ...actual, fetchFeishuMappingAccounts: vi.fn(), fetchFeishuIdentityLinks: vi.fn(), fetchFeishuOptions: vi.fn(), fetchFeishuStatus: vi.fn(), saveFeishuIdentityLink: vi.fn() }
})

describe('FeishuIdentityMappingsPage', () => {
  beforeEach(() => {
    vi.mocked(api.fetchFeishuStatus).mockResolvedValue({ connections: [{ id: 'primary', name: '费用报销', enabled: true, submitMode: 'review' }], identities: [], defaultConnectionId: 'primary' })
    vi.mocked(api.fetchFeishuMappingAccounts).mockResolvedValue({ accounts: [{ id: 'trada-1', username: 'zhangsan', displayName: '张三', status: 'active', isPlatformAdmin: false, grants: [{ accountId: 'trada-1', moduleKey: 'expenses', enabled: true }] }] })
    vi.mocked(api.fetchFeishuIdentityLinks).mockResolvedValue({ identityLinks: [{ connectionId: 'primary', authUserId: 'trada-1', feishuUserId: 'feishu-1', feishuUserName: '飞书张三', accountOptionId: 'bank-1', updatedAt: '2026-07-19T08:00:00.000Z' }] })
    vi.mocked(api.fetchFeishuOptions).mockResolvedValue({ accountOptions: [{ value: 'bank-1', label: '工资卡' }], accountWidgetType: 'radioV2', categoryOptions: [] })
    vi.mocked(api.saveFeishuIdentityLink).mockResolvedValue({ identity: { connectionId: 'primary', authUserId: 'trada-1', feishuUserId: 'feishu-2', feishuUserName: '飞书张三', accountOptionId: 'bank-1', updatedAt: '2026-07-19T09:00:00.000Z' } })
  })

  it('shows the complete Trada-to-Feishu mapping and lets an administrator edit it', async () => {
    render(<FeishuIdentityMappingsPage />)
    expect(await screen.findByText('飞书张三')).toBeInTheDocument()
    expect(screen.queryByText('feishu-1')).not.toBeInTheDocument()
    expect(screen.queryByText('trada-1')).not.toBeInTheDocument()
    expect(screen.getAllByText('工资卡')).not.toHaveLength(0)
    expect(screen.getByRole('button', { name: '新增账号绑定' })).toBeInTheDocument()
    expect(screen.queryByLabelText('飞书 user_id')).not.toBeInTheDocument()
    fireEvent.focus(screen.getByRole('button', { name: '账号绑定管理说明' }))
    expect(await screen.findByRole('tooltip')).toHaveTextContent('账号绑定按飞书主体隔离')

    fireEvent.click(screen.getByRole('button', { name: '编辑' }))
    const feishuUserId = screen.getByLabelText('飞书 user_id')
    expect(feishuUserId).toHaveValue('feishu-1')
    expect(feishuUserId).toHaveAttribute('aria-describedby', 'feishu-mapping-user-id-description')
    expect(screen.getByText('当前企业账号；一个飞书账号只能绑定一个 Trada 用户。')).toBeInTheDocument()
    fireEvent.change(feishuUserId, { target: { value: 'feishu-2' } })
    fireEvent.click(screen.getByRole('button', { name: '保存账号绑定' }))

    expect(api.saveFeishuIdentityLink).toHaveBeenCalledWith({ connectionId: 'primary', authUserId: 'trada-1', feishuUserId: 'feishu-2', feishuUserName: '飞书张三', accountOptionId: 'bank-1' })
    expect(await screen.findByText('账号绑定已保存。')).toBeInTheDocument()
  })

  it('opens a blank editor only after the administrator clicks add', async () => {
    render(<FeishuIdentityMappingsPage />)
    await screen.findByText('飞书张三')

    fireEvent.click(screen.getByRole('button', { name: '新增账号绑定' }))

    expect(screen.getByRole('dialog', { name: '新增账号绑定' })).toBeInTheDocument()
    expect(screen.getByLabelText('飞书 user_id')).toHaveValue('')
    expect(screen.getByRole('button', { name: '保存账号绑定' })).toBeDisabled()
  })

  it('keeps PassAuth users selectable when Feishu options are unavailable', async () => {
    vi.mocked(api.fetchFeishuOptions).mockRejectedValue(new Error('尚未配置飞书集成'))

    render(<FeishuIdentityMappingsPage />)
    await screen.findByText('尚未配置飞书集成')
    fireEvent.click(screen.getByRole('button', { name: '新增账号绑定' }))
    fireEvent.click(screen.getByLabelText('Trada 登录用户'))

    expect(await screen.findByRole('option', { name: '张三（zhangsan）' })).toBeInTheDocument()
  })

  it('shows that native account controls are unsupported and blocks saving the mapping', async () => {
    vi.mocked(api.fetchFeishuIdentityLinks).mockResolvedValue({ identityLinks: [{ connectionId: 'primary', authUserId: 'trada-1', feishuUserId: 'feishu-1', feishuUserName: '飞书张三', accountOptionId: 'legacy-native-account-value', updatedAt: '2026-07-19T08:00:00.000Z' }] })
    vi.mocked(api.fetchFeishuOptions).mockResolvedValue({ accountOptions: [], accountWidgetType: 'account', categoryOptions: [] })
    render(<FeishuIdentityMappingsPage />)

    expect(await screen.findByText('当前流程控件不受 OpenAPI 支持')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '编辑' }))
    expect(screen.queryByLabelText('飞书收款账户')).not.toBeInTheDocument()
    expect(screen.getByText(/请先把审批定义改为多行文本控件/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '保存账号绑定' })).toBeDisabled()
  })

  it('keeps text receipt-account settings on each user workbench', async () => {
    vi.mocked(api.fetchFeishuIdentityLinks).mockResolvedValue({ identityLinks: [{ connectionId: 'primary', authUserId: 'trada-1', feishuUserId: 'feishu-1', feishuUserName: '飞书张三', accountOptionId: '', updatedAt: '2026-07-19T08:00:00.000Z' }] })
    vi.mocked(api.fetchFeishuOptions).mockResolvedValue({ accountOptions: [], accountWidgetType: 'textarea', categoryOptions: [] })
    render(<FeishuIdentityMappingsPage />)

    expect(await screen.findByText('用户在工作台维护')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '编辑' }))
    expect(screen.getByText(/由该用户在 Expenses 报销工作台右上角自行维护/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '保存账号绑定' })).toBeEnabled()
  })

  it('ignores stale mapping responses after the administrator switches Feishu subjects', async () => {
    let resolveSlowLinks!: (value: { identityLinks: import('../api/client').FeishuIdentity[] }) => void
    const slowLinks = new Promise<{ identityLinks: import('../api/client').FeishuIdentity[] }>((resolve) => { resolveSlowLinks = resolve })
    vi.mocked(api.fetchFeishuStatus).mockResolvedValue({
      connections: [
        { id: 'primary', name: '主主体', enabled: true, submitMode: 'review' },
        { id: 'slow', name: '慢主体', enabled: true, submitMode: 'review' },
        { id: 'fast', name: '目标主体', enabled: true, submitMode: 'review' },
      ],
      identities: [],
      defaultConnectionId: 'primary',
    })
    vi.mocked(api.fetchFeishuIdentityLinks).mockImplementation(async (connectionId) => {
      if (connectionId === 'slow') return slowLinks
      return { identityLinks: [{ connectionId, authUserId: 'trada-1', feishuUserId: `feishu-${connectionId}`, feishuUserName: connectionId === 'fast' ? '目标主体用户' : '主主体用户', accountOptionId: 'bank-1', updatedAt: '2026-07-25T08:00:00.000Z' }] }
    })
    render(<FeishuIdentityMappingsPage />)
    await screen.findByText('主主体用户')

    const chooseFeishuConnection = (name: string) => {
      fireEvent.click(screen.getByRole('combobox', { name: '飞书主体 / 集成' }))
      fireEvent.click(within(screen.getByRole('dialog', { name: '飞书主体 / 集成选择器' })).getByRole('option', { name }))
    }
    chooseFeishuConnection('慢主体')
    await waitFor(() => expect(api.fetchFeishuIdentityLinks).toHaveBeenCalledWith('slow'))
    chooseFeishuConnection('目标主体')
    expect(await screen.findByText('目标主体用户')).toBeInTheDocument()

    await act(async () => {
      resolveSlowLinks({ identityLinks: [{ connectionId: 'slow', authUserId: 'trada-1', feishuUserId: 'feishu-slow', feishuUserName: '过期慢响应用户', accountOptionId: 'bank-1', updatedAt: '2026-07-25T08:00:00.000Z' }] })
      await slowLinks
    })
    expect(screen.getByText('目标主体用户')).toBeInTheDocument()
    expect(screen.queryByText('过期慢响应用户')).not.toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: '飞书主体 / 集成' })).toHaveValue('fast')
  })
})
