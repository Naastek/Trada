import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { ExpensesSetupModal } from './ExpensesSetupModal'

const api = vi.hoisted(() => ({
  fetchFeishuStatus: vi.fn(),
  fetchReceiptAccountSetting: vi.fn(),
  feishuAuthorizeUrl: vi.fn(),
  saveDefaultFeishuConnection: vi.fn(),
  saveReceiptAccountSetting: vi.fn(),
}))
vi.mock('../api/client', () => api)

describe('ExpensesSetupModal', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    api.fetchReceiptAccountSetting.mockResolvedValue({ setting: { value: '', configured: true, updatedAt: 'now' } })
    api.fetchFeishuStatus.mockResolvedValue({
      connections: [
        { id: 'disabled-default', name: '停用飞书', enabled: false, submitMode: 'review' },
        { id: 'backup', name: '备用飞书', enabled: true, submitMode: 'review' },
      ],
      identities: [{ connectionId: 'backup', authUserId: 'user-1', feishuUserId: 'feishu-user', feishuUserName: '用户', accountOptionId: '', updatedAt: 'now' }],
      defaultConnectionId: 'disabled-default',
    })
    api.saveDefaultFeishuConnection.mockResolvedValue({ defaultConnectionId: 'backup' })
  })

  it('keeps default selection inside step one when several eligible flows require a choice', async () => {
    api.fetchFeishuStatus.mockResolvedValue({
      connections: [
        { id: 'primary', name: '主流程', enabled: true, submitMode: 'review' },
        { id: 'backup', name: '备用流程', enabled: true, submitMode: 'review' },
      ],
      identities: [
        { connectionId: 'primary', authUserId: 'user-1', feishuUserId: 'primary-user', feishuUserName: '主用户', accountOptionId: '', updatedAt: 'now' },
        { connectionId: 'backup', authUserId: 'user-1', feishuUserId: 'backup-user', feishuUserName: '备用用户', accountOptionId: '', updatedAt: 'now' },
      ],
      defaultConnectionId: '',
      defaultConnectionResolution: 'selection_required',
    })
    const onRefresh = vi.fn(async () => undefined)
    render(<ExpensesSetupModal
      error=""
      isPlatformAdmin={false}
      loading={false}
      open
      status={{ ready: false, connectionConfigured: false, identityConfigured: false, receiptAccountConfigured: true, identity: null, receiptAccountUpdatedAt: 'now', defaultConnectionId: '', defaultConnectionResolution: 'selection_required', eligibleConnections: [{ id: 'primary', name: '主流程' }, { id: 'backup', name: '备用流程' }] }}
      onOpenFeishuSettings={vi.fn()}
      onRefresh={onRefresh}
    />)

    expect(await screen.findByText('选择默认报销流程')).toBeInTheDocument()
    expect(screen.getAllByText('步骤 1')).toHaveLength(1)
    fireEvent.change(screen.getByLabelText('默认报销流程'), { target: { value: 'backup' } })
    fireEvent.click(screen.getByRole('button', { name: '保存默认流程' }))

    await waitFor(() => expect(api.saveDefaultFeishuConnection).toHaveBeenCalledWith('backup'))
    expect(onRefresh).toHaveBeenCalled()
  })

  it('binds the only enabled flow directly without showing a meaningless selector', async () => {
    api.fetchFeishuStatus.mockResolvedValue({
      connections: [{ id: 'unbound', name: '新流程公司飞书', enabled: true, submitMode: 'review' }],
      identities: [],
      defaultConnectionId: '',
      defaultConnectionResolution: 'unavailable',
    })
    render(<ExpensesSetupModal
      error=""
      isPlatformAdmin={false}
      loading={false}
      open
      status={{ ready: false, connectionConfigured: false, identityConfigured: false, receiptAccountConfigured: false, identity: null, receiptAccountUpdatedAt: '', defaultConnectionId: '', eligibleConnections: [] }}
      onOpenFeishuSettings={vi.fn()}
      onRefresh={vi.fn(async () => undefined)}
    />)

    expect(await screen.findByRole('button', { name: '绑定新流程公司飞书账号' })).toBeEnabled()
    expect(screen.queryByLabelText('报销流程')).not.toBeInTheDocument()
  })

  it('asks which reimbursement flow to bind when several enabled flows are available', async () => {
    api.fetchFeishuStatus.mockResolvedValue({
      connections: [
        { id: 'primary', name: '主流程', enabled: true, submitMode: 'review' },
        { id: 'backup', name: '备用流程', enabled: true, submitMode: 'review' },
      ],
      identities: [],
      defaultConnectionId: '',
      defaultConnectionResolution: 'unavailable',
    })
    render(<ExpensesSetupModal
      error=""
      isPlatformAdmin={false}
      loading={false}
      open
      status={{ ready: false, connectionConfigured: false, identityConfigured: false, receiptAccountConfigured: false, identity: null, receiptAccountUpdatedAt: '', defaultConnectionId: '', eligibleConnections: [] }}
      onOpenFeishuSettings={vi.fn()}
      onRefresh={vi.fn(async () => undefined)}
    />)

    const connection = await screen.findByLabelText('报销流程')
    expect(screen.getByRole('button', { name: '绑定飞书账号' })).toBeDisabled()
    fireEvent.change(connection, { target: { value: 'backup' } })
    expect(screen.getByRole('button', { name: '绑定飞书账号' })).toBeEnabled()
  })

  it('keeps first-time binding in a loading state and provides a retry after connection lookup fails', async () => {
    let rejectLookup: ((cause: Error) => void) | undefined
    api.fetchFeishuStatus.mockImplementationOnce(() => new Promise((_, reject) => { rejectLookup = reject }))
      .mockResolvedValueOnce({ connections: [{ id: 'recovered', name: '恢复后的飞书', enabled: true, submitMode: 'review' }], identities: [], defaultConnectionId: '' })
    render(<ExpensesSetupModal
      error=""
      isPlatformAdmin={false}
      loading={false}
      open
      status={{ ready: false, connectionConfigured: true, identityConfigured: false, receiptAccountConfigured: false, identity: null, receiptAccountUpdatedAt: '', defaultConnectionId: '', eligibleConnections: [] }}
      onOpenFeishuSettings={vi.fn()}
      onRefresh={vi.fn(async () => undefined)}
    />)

    expect(screen.getByText('正在读取可绑定的报销流程...')).toBeInTheDocument()
    await act(async () => rejectLookup?.(new Error('飞书连接读取失败')))
    expect(await screen.findByText('飞书连接读取失败')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(await screen.findByRole('button', { name: '绑定恢复后的飞书账号' })).toBeEnabled()
  })
})
