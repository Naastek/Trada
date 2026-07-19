import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { FeishuIntegrationPage } from './FeishuIntegrationPage'

const api = vi.hoisted(() => ({
  fetchFeishuStatus: vi.fn(), fetchFeishuOptions: vi.fn(), saveFeishuAccountOption: vi.fn(), saveFeishuConnection: vi.fn(), verifyFeishuConnection: vi.fn(), feishuAuthorizeUrl: vi.fn(() => '/oauth'),
}))
vi.mock('../api/client', () => api)

const fields = { reason: 'reason', details: 'details', detailType: 'type', detailContent: 'content', detailDate: 'date', detailAmount: 'amount', account: 'account', attachments: 'attachments' }

describe('FeishuIntegrationPage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    api.fetchFeishuStatus.mockResolvedValue({ connection: { id: 'primary', name: '费用报销', appId: 'cli_test', hasAppSecret: true, approvalCode: 'approval-code', oauthRedirectUrl: 'https://example.com/callback', enabled: true, submitMode: 'review', fields, categoryOptions: { 差旅费: 'travel-option' } }, identity: { connectionId: 'primary', authUserId: 'u1', feishuUserId: 'f1', feishuUserName: '张三', accountOptionId: 'bank-option', updatedAt: 'now' } })
    api.fetchFeishuOptions.mockResolvedValue({ accountOptions: [{ value: 'bank-option', label: '工资卡' }], categoryOptions: [{ value: 'travel-option', label: '差旅费' }] })
    api.saveFeishuConnection.mockResolvedValue({ connection: {} })
    api.verifyFeishuConnection.mockResolvedValue({ ok: true, approvalCode: 'approval-code', definitionName: '费用报销', checkedFields: 8 })
  })

  it('never renders the stored app secret and performs live approval-definition verification', async () => {
    render(<FeishuIntegrationPage categories={['差旅费']} isPlatformAdmin />)
    expect(await screen.findByText('已绑定：张三')).toBeInTheDocument()
    expect(screen.getByLabelText('App Secret（留空保持不变）')).toHaveValue('')
    expect(screen.queryByDisplayValue('stored-secret')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '校验审批定义' }))
    await waitFor(() => expect(api.verifyFeishuConnection).toHaveBeenCalledTimes(1))
    expect(await screen.findByText(/校验通过：费用报销/)).toBeInTheDocument()
  })

  it('keeps enterprise credentials hidden from ordinary users', async () => {
    render(<FeishuIntegrationPage categories={['差旅费']} isPlatformAdmin={false} />)
    expect(await screen.findByText('已绑定：张三')).toBeInTheDocument()
    expect(screen.queryByLabelText(/App Secret/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '保存加密配置' })).not.toBeInTheDocument()
  })

  it('does not offer self-service rebinding when an administrator manages the identity', async () => {
    api.fetchFeishuStatus.mockResolvedValueOnce({
      connection: { id: 'primary', name: '费用报销', enabled: true, submitMode: 'review' },
      identity: { connectionId: 'primary', authUserId: 'u1', feishuUserId: 'f-admin', feishuUserName: '管理员指定用户', accountOptionId: 'bank-option', adminManaged: true, updatedAt: 'now' },
    })
    render(<FeishuIntegrationPage categories={['差旅费']} isPlatformAdmin={false} />)

    expect(await screen.findByText(/由管理员统一配置/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /重新绑定飞书/ })).not.toBeInTheDocument()
    expect(screen.queryByLabelText('收款账户')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '保存收款账户' })).not.toBeInTheDocument()
  })

  it('loads a disabled connection so an administrator can enable it again', async () => {
    api.fetchFeishuStatus.mockResolvedValueOnce({
      connection: { id: 'primary', name: '费用报销', appId: 'cli_test', hasAppSecret: true, approvalCode: 'approval-code', oauthRedirectUrl: 'https://example.com/callback', enabled: false, submitMode: 'review', fields, categoryOptions: { 差旅费: 'travel-option' } },
      identity: null,
    })
    render(<FeishuIntegrationPage categories={['差旅费']} isPlatformAdmin />)

    expect(await screen.findByLabelText('连接状态')).toHaveValue('disabled')
    expect(screen.getByLabelText('App ID')).toHaveValue('cli_test')
    expect(screen.getByText('飞书费用报销连接已停用，请先由管理员重新启用。')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /绑定飞书/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '保存收款账户' })).not.toBeInTheDocument()
    expect(api.fetchFeishuOptions).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText('连接状态'), { target: { value: 'enabled' } })
    fireEvent.click(screen.getByRole('button', { name: '保存加密配置' }))
    await waitFor(() => expect(api.saveFeishuConnection).toHaveBeenCalledWith(expect.objectContaining({ enabled: true, appId: 'cli_test' })))
  })
})
