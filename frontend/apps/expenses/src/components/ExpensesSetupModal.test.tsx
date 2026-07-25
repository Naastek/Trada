import { fireEvent, render, screen, waitFor } from '@testing-library/react'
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

  it('requires an explicit replacement when the saved default Feishu connection is unavailable', async () => {
    const onRefresh = vi.fn(async () => undefined)
    render(<ExpensesSetupModal
      error=""
      isPlatformAdmin={false}
      loading={false}
      open
      status={{ ready: false, connectionConfigured: false, identityConfigured: true, receiptAccountConfigured: true, identity: { feishuUserId: 'feishu-user', feishuUserName: '用户', adminManaged: false }, receiptAccountUpdatedAt: 'now', defaultConnectionId: 'disabled-default', eligibleConnections: [{ id: 'backup', name: '备用飞书' }] }}
      onOpenFeishuSettings={vi.fn()}
      onRefresh={onRefresh}
    />)

    expect(await screen.findByText('选择默认报销飞书')).toBeInTheDocument()
    expect(screen.getByText(/原默认飞书不可用/)).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('默认报销飞书'), { target: { value: 'backup' } })
    fireEvent.click(screen.getByRole('button', { name: '保存默认飞书' }))

    await waitFor(() => expect(api.saveDefaultFeishuConnection).toHaveBeenCalledWith('backup'))
    expect(onRefresh).toHaveBeenCalled()
  })

  it('lets a first-time user choose an enabled connection before binding', async () => {
    api.fetchFeishuStatus.mockResolvedValue({
      connections: [{ id: 'unbound', name: '新流程公司飞书', enabled: true, submitMode: 'review' }],
      identities: [],
      defaultConnectionId: '',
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

    const connection = await screen.findByLabelText('要绑定的飞书报销连接')
    expect(screen.getByText('待绑定')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '绑定飞书账号' })).toBeDisabled()
    fireEvent.change(connection, { target: { value: 'unbound' } })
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

    expect(screen.getByText('正在读取可绑定的飞书连接...')).toBeInTheDocument()
    rejectLookup?.(new Error('飞书连接读取失败'))
    expect(await screen.findByText('飞书连接读取失败')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(await screen.findByLabelText('要绑定的飞书报销连接')).toHaveValue('')
  })
})
