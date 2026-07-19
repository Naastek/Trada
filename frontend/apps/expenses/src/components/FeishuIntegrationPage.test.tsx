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
})
