import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { FeishuIntegrationPage } from './FeishuIntegrationPage'
import type { FeishuConnection, FeishuIdentity } from '../api/client'

const api = vi.hoisted(() => ({
  fetchFeishuStatus: vi.fn(), fetchFeishuOptions: vi.fn(), readFeishuDefinition: vi.fn(), saveFeishuAccountOption: vi.fn(), saveFeishuConnection: vi.fn(), saveFeishuConnectionDraft: vi.fn(), subscribeFeishuApprovalEvents: vi.fn(), syncFeishuNativeAccount: vi.fn(), verifyFeishuConnection: vi.fn(), feishuAuthorizeUrl: vi.fn(() => '/oauth'),
}))
vi.mock('../api/client', () => api)

const fields = { reason: 'reason', details: 'details', detailType: 'type', detailContent: 'content', detailDate: 'date', detailAmount: 'amount', account: 'account', attachments: 'attachments' }
const primaryConnection: FeishuConnection = { id: 'primary', name: '费用报销', appId: 'cli_test', hasAppSecret: true, hasVerificationToken: true, approvalCode: 'approval-code', approvalDefinitionId: '7418928911667068932', oauthRedirectUrl: 'https://example.com/callback', enabled: true, submitMode: 'review', fields, categoryOptions: { 差旅费: 'travel-option' } }
const primaryIdentity: FeishuIdentity = { connectionId: 'primary', authUserId: 'u1', feishuUserId: 'f1', feishuUserName: '张三', accountOptionId: 'bank-option', updatedAt: 'now' }
function feishuStatus(connection: FeishuConnection = primaryConnection, identity: FeishuIdentity | null = primaryIdentity, connectionDrafts: unknown[] = []) { return { connections: [connection], connectionDrafts, identities: identity ? [identity] : [], defaultConnectionId: connection.id, eventSync: { pending: 2, failed: 1 } } }

describe('FeishuIntegrationPage', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    api.fetchFeishuStatus.mockResolvedValue(feishuStatus())
    api.fetchFeishuOptions.mockResolvedValue({ accountOptions: [{ value: 'bank-option', label: '工资卡' }], accountWidgetType: 'radioV2', categoryOptions: [{ value: 'travel-option', label: '差旅费' }] })
    api.saveFeishuConnection.mockResolvedValue({ connection: {} })
    api.saveFeishuConnectionDraft.mockImplementation(async (draft) => ({ draft: { ...draft, appSecretConfigured: Boolean(draft.appSecret), verificationTokenConfigured: Boolean(draft.verificationToken), updatedAt: '2026-07-20T08:00:00.000Z' } }))
    api.subscribeFeishuApprovalEvents.mockResolvedValue({ ok: true, approvalCode: 'approval-code' })
    api.verifyFeishuConnection.mockResolvedValue({ ok: true, approvalCode: 'approval-code', definitionName: '费用报销', checkedFields: 8 })
    api.readFeishuDefinition.mockResolvedValue({ ok: true, approvalCode: 'approval-code', definitionName: '费用报销', fields, categoryOptions: { 差旅费: 'travel-option' }, categoryChoices: [{ value: 'travel-option', label: '差旅费' }], accountChoices: [{ value: 'bank-option', label: '工资卡' }], accountWidgetType: 'radioV2' })
    api.syncFeishuNativeAccount.mockResolvedValue({ identity: { connectionId: 'primary', authUserId: 'u1', feishuUserId: 'f1', feishuUserName: '张三', accountOptionId: '', nativeAccountConfigured: true, updatedAt: 'now' }, serialId: '202607200008', instanceCode: 'instance-1', alreadyConfigured: false })
  })

  it('shows a fixed encrypted placeholder without exposing the stored app secret', async () => {
    render(<FeishuIntegrationPage categories={['差旅费']} isPlatformAdmin />)
    expect(await screen.findByText('飞书账号：张三')).toBeInTheDocument()
    expect(screen.getByLabelText('App Secret（已加密保存）')).toHaveValue('••••••••••••')
    expect(screen.getByLabelText('App Secret（已加密保存）')).toBeDisabled()
    fireEvent.click(screen.getByText('高级配置'))
    expect(screen.getByLabelText('Verification Token（已加密保存）')).toHaveValue('••••••••••••')
    expect(screen.getByText('事件同步异常：待处理 2 条，已停止重试 1 条。')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '主体名称与安全凭据' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '审批控件映射' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '报销类型映射' })).toBeInTheDocument()
    expect(screen.queryByDisplayValue('stored-secret')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '重新填写 App Secret' }))
    expect(await screen.findByLabelText('新 App Secret')).toHaveValue('')
    expect(screen.getByRole('button', { name: '取消更换' })).toBeInTheDocument()
  })

  it('uses the selected connection in the read-only event callback URL', async () => {
    api.fetchFeishuStatus.mockResolvedValue({ connections: [{ id: 'primary', name: '主飞书', enabled: true, submitMode: 'review' }, { id: 'second', name: '备用飞书', enabled: true, submitMode: 'review' }], identities: [], defaultConnectionId: 'primary' })
    render(<FeishuIntegrationPage categories={['差旅费']} isPlatformAdmin />)
    await screen.findByLabelText('正在编辑的飞书集成')
    fireEvent.click(screen.getByText('高级配置'))
    expect((screen.getByLabelText('事件回调地址') as HTMLInputElement).value).toContain('/primary')
    fireEvent.change(screen.getByLabelText('正在编辑的飞书集成'), { target: { value: 'second' } })
    await waitFor(() => expect((screen.getByLabelText('事件回调地址') as HTMLInputElement).value).toContain('/second'))
  })

  it('performs live approval-definition verification without requesting the stored secret', async () => {
    render(<FeishuIntegrationPage categories={['差旅费']} isPlatformAdmin />)
    await screen.findByText('飞书账号：张三')
    fireEvent.click(screen.getByRole('button', { name: '校验审批定义' }))
    await waitFor(() => expect(api.verifyFeishuConnection).toHaveBeenCalledTimes(1))
    expect(await screen.findByText(/校验通过：费用报销/)).toBeInTheDocument()
  })

  it('saves an enabled OpenAPI connection without the legacy AppLink definition id', async () => {
    api.fetchFeishuStatus.mockResolvedValue(feishuStatus({ ...primaryConnection, approvalDefinitionId: '' }, null))
    render(<FeishuIntegrationPage categories={['差旅费']} isPlatformAdmin />)
    await screen.findByLabelText('Approval Code')

    fireEvent.click(screen.getByRole('button', { name: '保存加密配置' }))

    await waitFor(() => expect(api.saveFeishuConnection).toHaveBeenCalledWith(expect.objectContaining({ enabled: true, approvalDefinitionId: '' })))
  })

  it('keeps a newly added connection selected until it is explicitly saved', async () => {
    render(<FeishuIntegrationPage categories={['差旅费']} isPlatformAdmin />)
    await screen.findByLabelText('Approval Code')

    fireEvent.click(screen.getByRole('button', { name: '新增飞书集成' }))
    await waitFor(() => expect((screen.getByLabelText('正在编辑的飞书集成') as HTMLSelectElement).value).toMatch(/^feishu-/))
    fireEvent.click(screen.getByText('高级配置'))
    const callback = screen.getByLabelText('事件回调地址') as HTMLInputElement
    expect(callback.value).toMatch(/\/feishu-[^/]+$/)
    expect(screen.getByLabelText('App ID')).toHaveValue('')
    fireEvent.change(screen.getByLabelText('飞书主体 / 集成名称'), { target: { value: '财务备用飞书' } })
    fireEvent.click(screen.getByRole('button', { name: '保存加密配置' }))

    await waitFor(() => expect(api.saveFeishuConnection).toHaveBeenCalledWith(expect.objectContaining({
      id: callback.value.split('/').at(-1), name: '财务备用飞书', appId: '',
    })))
  })

  it('reads the approval definition and fills widget and option ids', async () => {
    render(<FeishuIntegrationPage categories={['差旅费']} isPlatformAdmin />)
    await screen.findByText('飞书账号：张三')
    fireEvent.click(screen.getByRole('button', { name: '读取审批定义' }))

    await waitFor(() => expect(api.readFeishuDefinition).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByText('显示审批控件 ID'))
    expect(screen.getByLabelText('报销事由控件 ID')).toHaveValue('reason')
    expect(screen.getByLabelText('费用明细控件 ID')).toHaveValue('details')
    expect(screen.queryByLabelText('审批定义 ID（飞书发起页）')).not.toBeInTheDocument()
    expect(screen.getByLabelText('差旅费')).toHaveValue('travel-option')
    expect(await screen.findByText(/已读取审批定义“费用报销”/)).toBeInTheDocument()
  })

  it('explains how a native account widget is learned for automatic submission', async () => {
    api.readFeishuDefinition.mockResolvedValueOnce({ ok: true, approvalCode: 'approval-code', definitionName: '费用报销', fields, categoryOptions: { 差旅费: 'travel-option' }, categoryChoices: [{ value: 'travel-option', label: '差旅费' }], accountChoices: [], accountWidgetType: 'account' })
    render(<FeishuIntegrationPage categories={['差旅费']} isPlatformAdmin />)
    await screen.findByText('飞书账号：张三')
    fireEvent.click(screen.getByRole('button', { name: '读取审批定义' }))

    expect(await screen.findByText(/已读取审批定义.*手工提交一笔测试审批/)).toBeInTheDocument()
  })

  it('routes a text receipt-account widget to each user workbench setting', async () => {
    api.fetchFeishuOptions.mockResolvedValue({ accountOptions: [], accountWidgetType: 'textarea', categoryOptions: [{ value: 'travel-option', label: '差旅费' }] })
    api.readFeishuDefinition.mockResolvedValueOnce({ ok: true, approvalCode: 'approval-code', definitionName: '费用报销', fields, categoryOptions: { 差旅费: 'travel-option' }, categoryChoices: [{ value: 'travel-option', label: '差旅费' }], accountChoices: [], accountWidgetType: 'textarea' })
    render(<FeishuIntegrationPage categories={['差旅费']} isPlatformAdmin />)

    expect(await screen.findByText(/由每位用户在报销工作台右上角“收款账户设置”维护/)).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '读取审批定义' }))

    expect(await screen.findByText(/识别“报销款收款账户”文本控件/)).toBeInTheDocument()
    fireEvent.click(screen.getByText('显示审批控件 ID'))
    expect(screen.getByLabelText('报销款收款账户控件 ID')).toHaveValue('account')
    expect(screen.queryByLabelText('收款账户')).not.toBeInTheDocument()
  })

  it('subscribes the saved approval to Feishu events', async () => {
    render(<FeishuIntegrationPage categories={['差旅费']} isPlatformAdmin />)
    await screen.findByText('飞书账号：张三')
    fireEvent.click(screen.getByRole('button', { name: '订阅审批事件' }))
    await waitFor(() => expect(api.subscribeFeishuApprovalEvents).toHaveBeenCalledTimes(1))
    expect(await screen.findByText(/已订阅审批 approval-code/)).toBeInTheDocument()
  })

  it('keeps enterprise credentials hidden from ordinary users', async () => {
    render(<FeishuIntegrationPage categories={['差旅费']} isPlatformAdmin={false} />)
    expect(await screen.findByText('飞书账号：张三')).toBeInTheDocument()
    expect(screen.queryByLabelText(/App Secret/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '保存加密配置' })).not.toBeInTheDocument()
  })

  it('does not offer self-service rebinding when an administrator manages the identity', async () => {
    api.fetchFeishuStatus.mockResolvedValue(feishuStatus({ id: 'primary', name: '费用报销', enabled: true, submitMode: 'review' }, { connectionId: 'primary', authUserId: 'u1', feishuUserId: 'f-admin', feishuUserName: '管理员指定用户', accountOptionId: 'bank-option', adminManaged: true, updatedAt: 'now' }))
    render(<FeishuIntegrationPage categories={['差旅费']} isPlatformAdmin={false} />)

    expect(await screen.findByText(/由管理员统一配置/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /重新绑定飞书/ })).not.toBeInTheDocument()
    expect(screen.queryByLabelText('收款账户')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '保存收款账户' })).not.toBeInTheDocument()
  })

  it('explains native-account handling for an administrator-managed identity', async () => {
    api.fetchFeishuStatus.mockResolvedValue(feishuStatus({ id: 'primary', name: '费用报销', enabled: true, submitMode: 'review' }, { connectionId: 'primary', authUserId: 'u1', feishuUserId: 'f-admin', feishuUserName: '管理员指定用户', accountOptionId: '', nativeAccountConfigured: true, adminManaged: true, updatedAt: 'now' }))
    api.fetchFeishuOptions.mockResolvedValue({ accountOptions: [], accountWidgetType: 'account', categoryOptions: [] })
    render(<FeishuIntegrationPage categories={['差旅费']} isPlatformAdmin={false} />)

    expect(await screen.findByText(/已从飞书测试审批同步/)).toBeInTheDocument()
  })

  it('synchronizes the current identity native account from an existing approval serial id', async () => {
    api.fetchFeishuStatus.mockResolvedValue(feishuStatus({ id: 'primary', name: '费用报销', enabled: true, submitMode: 'review' }, { connectionId: 'primary', authUserId: 'u1', feishuUserId: 'f1', feishuUserName: '张三', accountOptionId: '', nativeAccountConfigured: false, updatedAt: 'now' }))
    api.fetchFeishuOptions.mockResolvedValue({ accountOptions: [], accountWidgetType: 'account', categoryOptions: [] })
    render(<FeishuIntegrationPage categories={['差旅费']} isPlatformAdmin={false} />)

    const serial = await screen.findByLabelText('已有飞书审批编号')
    fireEvent.change(serial, { target: { value: '202607200008' } })
    fireEvent.click(screen.getByRole('button', { name: '同步收款账户' }))

    await waitFor(() => expect(api.syncFeishuNativeAccount).toHaveBeenCalledWith('primary', '202607200008'))
    expect(await screen.findByText('已从审批 202607200008 同步当前用户的收款账户。')).toBeInTheDocument()
  })

  it('loads a disabled connection so an administrator can enable it again', async () => {
    api.fetchFeishuStatus.mockResolvedValue(feishuStatus({ ...primaryConnection, hasVerificationToken: false, enabled: false }, null))
    render(<FeishuIntegrationPage categories={['差旅费']} isPlatformAdmin />)

    expect(await screen.findByLabelText('连接状态')).toHaveValue('disabled')
    expect(screen.getByLabelText('App ID')).toHaveValue('cli_test')
    expect(screen.queryByLabelText('审批定义 ID（飞书发起页）')).not.toBeInTheDocument()
    expect(screen.getByText('该报销流程已停用，请联系管理员。')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /绑定飞书/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '保存收款账户' })).not.toBeInTheDocument()
    expect(api.fetchFeishuOptions).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText('连接状态'), { target: { value: 'enabled' } })
    fireEvent.click(screen.getByRole('button', { name: '保存加密配置' }))
    await waitFor(() => expect(api.saveFeishuConnection).toHaveBeenCalledWith(expect.objectContaining({ enabled: true, appId: 'cli_test' })))
  })

  it('restores an unfinished server draft and autosaves later edits every ten seconds', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    api.fetchFeishuStatus.mockResolvedValue(feishuStatus({ ...primaryConnection, name: '已保存连接', appId: 'cli_saved', approvalCode: 'saved-code' }, null, [{ id: 'primary', name: '未提交连接', appId: 'cli_draft', appSecretConfigured: true, tenantKey: 'tenant-draft', approvalCode: 'draft-code', oauthRedirectUrl: 'https://example.com/draft-callback', enabled: false, submitMode: 'automatic', fields, categoryOptions: { 差旅费: 'travel-option' }, updatedAt: '2026-07-20T07:00:00.000Z' }]))
    render(<FeishuIntegrationPage categories={['差旅费']} isPlatformAdmin />)

    expect(await screen.findByDisplayValue('未提交连接')).toBeInTheDocument()
    expect(screen.getByText(/已恢复未提交草稿/)).toBeInTheDocument()
    expect(screen.getByLabelText('App Secret（已加密保存）')).toHaveValue('••••••••••••')
    fireEvent.change(screen.getByLabelText('飞书主体 / 集成名称'), { target: { value: '继续填写的连接' } })
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000) })

    await waitFor(() => expect(api.saveFeishuConnectionDraft).toHaveBeenCalledWith(expect.objectContaining({ name: '继续填写的连接', appId: 'cli_draft' })))
    expect(screen.getByText(/草稿已自动保存/)).toBeInTheDocument()
    vi.useRealTimers()
  })

  it('shows every Feishu subject as an explicit row and opens its user mappings', async () => {
    const openMappings = vi.fn()
    api.fetchFeishuStatus.mockResolvedValue({
      connections: [
        primaryConnection,
        { ...primaryConnection, id: 'second', name: '华东主体', appId: 'cli_east', approvalCode: 'approval-east' },
      ],
      connectionDrafts: [],
      identities: [],
      defaultConnectionId: 'primary',
    })
    render(<FeishuIntegrationPage categories={['差旅费']} isPlatformAdmin onOpenIdentityMappings={openMappings} />)

    const row = await screen.findByRole('row', { name: /华东主体 cli_east approval-east/ })
    expect(row).toBeInTheDocument()
    fireEvent.click(screen.getAllByRole('button', { name: '用户匹配' })[1]!)
    expect(openMappings).toHaveBeenCalledWith('second')
  })

  it('keeps draft-only Feishu integrations visible and editable after returning to the page', async () => {
    api.fetchFeishuStatus.mockResolvedValue(feishuStatus(primaryConnection, null, [{
      id: 'draft-only',
      name: '尚未完成的华南主体',
      appId: 'cli_south_draft',
      appSecretConfigured: true,
      tenantKey: '',
      approvalCode: 'approval-south',
      oauthRedirectUrl: 'https://example.com/callback',
      enabled: true,
      submitMode: 'review',
      fields,
      categoryOptions: { 差旅费: 'travel-option' },
      updatedAt: '2026-07-25T09:00:00.000Z',
    }]))
    render(<FeishuIntegrationPage categories={['差旅费']} isPlatformAdmin />)

    const row = (await screen.findByText('尚未完成的华南主体')).closest('tr')!
    expect(row).toHaveTextContent('已保存草稿，未正式启用')
    fireEvent.click(screen.getAllByRole('button', { name: '编辑设置' })[1]!)
    await waitFor(() => expect(screen.getByLabelText('正在编辑的飞书集成')).toHaveValue('draft-only'))
    await waitFor(() => expect(screen.getByLabelText('飞书主体 / 集成名称')).toHaveValue('尚未完成的华南主体'))
  })
})
