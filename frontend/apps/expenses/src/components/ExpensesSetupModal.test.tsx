import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { ExpensesSetupModal } from './ExpensesSetupModal'

const api = vi.hoisted(() => ({
  fetchFeishuStatus: vi.fn(),
  fetchReceiptAccountSetting: vi.fn(),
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
  })

  it('does not require a global Expenses receipt account before entering the workbench', async () => {
    render(<ExpensesSetupModal
      error=""
      isPlatformAdmin={false}
      loading={false}
      open
      status={{ ready: false, connectionConfigured: true, identityConfigured: false, receiptAccountConfigured: false, identity: null, receiptAccountUpdatedAt: '', defaultConnectionId: '', eligibleConnections: [] }}
      onOpenFeishuSettings={vi.fn()}
      onRefresh={vi.fn(async () => undefined)}
    />)

    expect(await screen.findByText('匹配飞书账号')).toBeInTheDocument()
    expect(screen.queryByText('填写本人收款账户')).not.toBeInTheDocument()
    expect(screen.queryByLabelText('报销款收款账户')).not.toBeInTheDocument()
  })

  it('routes default Feishu selection to My Feishu when several subjects require a choice', async () => {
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
    const onOpenFeishuSettings = vi.fn()
    render(<ExpensesSetupModal
      error=""
      isPlatformAdmin={false}
      loading={false}
      open
      status={{ ready: false, connectionConfigured: false, identityConfigured: false, receiptAccountConfigured: true, identity: null, receiptAccountUpdatedAt: 'now', defaultConnectionId: '', defaultConnectionResolution: 'selection_required', eligibleConnections: [{ id: 'primary', name: '主流程' }, { id: 'backup', name: '备用流程' }] }}
      onOpenFeishuSettings={onOpenFeishuSettings}
      onRefresh={onRefresh}
    />)

    expect(await screen.findByText('选择默认飞书主体')).toBeInTheDocument()
    expect(screen.getAllByText('步骤 1')).toHaveLength(1)
    expect(screen.queryByLabelText('默认飞书主体')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '前往我的飞书选择默认主体' }))

    expect(onOpenFeishuSettings).toHaveBeenCalledOnce()
    expect(onRefresh).not.toHaveBeenCalled()
  })

  it('routes first-time matching through My Feishu even when only one subject is enabled', async () => {
    api.fetchFeishuStatus.mockResolvedValue({
      connections: [{ id: 'unbound', name: '新流程公司飞书', enabled: true, submitMode: 'review' }],
      identities: [],
      defaultConnectionId: '',
      defaultConnectionResolution: 'unavailable',
    })
    const onOpenFeishuSettings = vi.fn()
    render(<ExpensesSetupModal
      error=""
      isPlatformAdmin={false}
      loading={false}
      open
      status={{ ready: false, connectionConfigured: false, identityConfigured: false, receiptAccountConfigured: false, identity: null, receiptAccountUpdatedAt: '', defaultConnectionId: '', eligibleConnections: [] }}
      onOpenFeishuSettings={onOpenFeishuSettings}
      onRefresh={vi.fn(async () => undefined)}
    />)

    fireEvent.click(await screen.findByRole('button', { name: '前往我的飞书匹配账号' }))
    expect(onOpenFeishuSettings).toHaveBeenCalledOnce()
    expect(screen.queryByLabelText('飞书主体')).not.toBeInTheDocument()
  })

  it('does not duplicate the subject selector when several subjects are available', async () => {
    api.fetchFeishuStatus.mockResolvedValue({
      connections: [
        { id: 'primary', name: '主流程', enabled: true, submitMode: 'review' },
        { id: 'backup', name: '备用流程', enabled: true, submitMode: 'review' },
      ],
      identities: [],
      defaultConnectionId: '',
      defaultConnectionResolution: 'unavailable',
    })
    const onOpenFeishuSettings = vi.fn()
    render(<ExpensesSetupModal
      error=""
      isPlatformAdmin={false}
      loading={false}
      open
      status={{ ready: false, connectionConfigured: false, identityConfigured: false, receiptAccountConfigured: false, identity: null, receiptAccountUpdatedAt: '', defaultConnectionId: '', eligibleConnections: [] }}
      onOpenFeishuSettings={onOpenFeishuSettings}
      onRefresh={vi.fn(async () => undefined)}
    />)

    fireEvent.click(await screen.findByRole('button', { name: '前往我的飞书匹配账号' }))
    expect(onOpenFeishuSettings).toHaveBeenCalledOnce()
    expect(screen.queryByLabelText('飞书主体')).not.toBeInTheDocument()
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

    expect(screen.getByText('正在读取可绑定的飞书主体...')).toBeInTheDocument()
    await act(async () => rejectLookup?.(new Error('飞书连接读取失败')))
    expect(await screen.findByText('飞书连接读取失败')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    expect(await screen.findByRole('button', { name: '前往我的飞书匹配账号' })).toBeEnabled()
  })
})
