import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { FeishuIntegrationPage } from './FeishuIntegrationPage'
import type { FeishuConnection, FeishuIdentity } from '../api/client'
import { selectChoice } from '../testChoice'

const api = vi.hoisted(() => ({
  deleteFeishuConnectionDraft: vi.fn(), fetchFeishuStatus: vi.fn(), fetchFeishuOptions: vi.fn(), readFeishuDefinition: vi.fn(), saveDefaultFeishuConnection: vi.fn(), saveFeishuConnection: vi.fn(), saveFeishuConnectionDraft: vi.fn(), subscribeFeishuApprovalEvents: vi.fn(), verifyFeishuConnection: vi.fn(),
}))
vi.mock('../api/client', () => api)
const feishuSettings = vi.hoisted(() => ({open:vi.fn()}))
vi.mock('../../../../integrations/feishuIdentity', () => ({useFeishuSettings:()=>feishuSettings}))

const fields = { reason: 'reason', details: 'details', detailType: 'type', detailContent: 'content', detailDate: 'date', detailAmount: 'amount', account: 'account', attachments: 'attachments' }
const primaryConnection: FeishuConnection = { id: 'primary', name: '总部飞书', approvalName: '费用报销', appId: 'cli_test', hasAppSecret: true, hasVerificationToken: true, approvalCode: 'approval-code', approvalDefinitionId: '7418928911667068932', oauthRedirectUrl: 'https://example.com/callback', enabled: true, submitMode: 'review', fields, categoryOptions: { 差旅费: 'travel-option' } }
const primaryIdentity: FeishuIdentity = { connectionId: 'primary', authUserId: 'u1', feishuUserId: 'f1', feishuUserName: '张三', accountOptionId: 'bank-option', updatedAt: 'now' }
function feishuStatus(connection: FeishuConnection = primaryConnection, identity: FeishuIdentity | null = primaryIdentity, connectionDrafts: unknown[] = []) { return { connections: [connection], connectionDrafts, identities: identity ? [identity] : [], defaultConnectionId: connection.id, eventSync: { pending: 2, failed: 1 } } }
function openAdminSection() {
  if (!screen.queryByRole('heading', { name: '飞书主体配置' })) fireEvent.click(screen.getByRole('button', { name: '飞书集成' }))
}

async function openAdminEditor() {
  openAdminSection()
  fireEvent.click(await screen.findByRole('button', { name: '编辑配置' }))
}

function findSubjectCard(name: string) {
  return screen.findByText(name, { selector: '.feishu-subject-card strong' })
}

describe('FeishuIntegrationPage', () => {
  beforeEach(() => {
    window.history.replaceState(null, '', '/trada/expenses/')
    vi.useRealTimers()
    vi.resetAllMocks()
    api.fetchFeishuStatus.mockResolvedValue(feishuStatus())
    api.fetchFeishuOptions.mockResolvedValue({ accountOptions: [{ value: 'bank-option', label: '工资卡' }], accountWidgetType: 'radioV2', categoryOptions: [{ value: 'travel-option', label: '差旅费' }] })
    api.saveFeishuConnection.mockResolvedValue({ connection: {} })
    api.deleteFeishuConnectionDraft.mockResolvedValue({ deleted: 'draft-only' })
    api.saveDefaultFeishuConnection.mockResolvedValue({ defaultConnectionId: 'primary' })
    api.saveFeishuConnectionDraft.mockImplementation(async (draft) => ({ draft: { ...draft, appSecretConfigured: Boolean(draft.appSecret), verificationTokenConfigured: Boolean(draft.verificationToken), updatedAt: '2026-07-20T08:00:00.000Z' } }))
    api.subscribeFeishuApprovalEvents.mockResolvedValue({ ok: true, approvalCode: 'approval-code' })
    api.verifyFeishuConnection.mockResolvedValue({ ok: true, approvalCode: 'approval-code', definitionName: '费用报销', checkedFields: 8 })
    api.readFeishuDefinition.mockResolvedValue({ ok: true, approvalCode: 'approval-code', definitionName: '费用报销', fields, categoryOptions: { 差旅费: 'travel-option' }, categoryChoices: [{ value: 'travel-option', label: '差旅费' }], accountChoices: [{ value: 'bank-option', label: '工资卡' }], accountWidgetType: 'radioV2' })
  })

  it('opens embedded administrator settings directly on configuration without personal cards or summary', async () => {
    window.history.replaceState(null, '', '/trada/expenses/?view=feishu&integrationEmbed=1&connection=primary')
    render(<FeishuIntegrationPage categories={['差旅费']} isPlatformAdmin preferredConnectionId="primary" />)

    expect(await screen.findByRole('heading', { name: '飞书主体配置' })).toBeVisible()
    expect(screen.getByRole('region', { name: '飞书主体列表' })).toBeVisible()
    expect(screen.queryByRole('button', { name: '飞书集成' })).not.toBeInTheDocument()
    expect(screen.queryByRole('group', { name: '飞书提交摘要' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '我的飞书' })).not.toBeInTheDocument()
    expect(screen.queryByText('对应飞书账号：张三')).not.toBeInTheDocument()
    expect(screen.getByText('审批同步待处理 3 项')).toBeVisible()
    expect(screen.queryByLabelText('App Secret（已加密保存）')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '编辑配置' }))
    expect(await screen.findByLabelText('飞书主体名称')).toHaveValue('总部飞书')
    expect(window.location.search).toBe('?view=feishu&integrationEmbed=1&connection=primary')
  })

  it('keeps embedded default choices limited to matched enabled subjects and saves the selected default', async () => {
    window.history.replaceState(null, '', '/trada/expenses/?view=feishu&integrationEmbed=1')
    api.fetchFeishuStatus.mockResolvedValue({
      connections: [primaryConnection, { ...primaryConnection, id: 'east', name: '华东飞书' }, { ...primaryConnection, id: 'unmatched', name: '待匹配飞书' }, { ...primaryConnection, id: 'disabled', name: '已停用飞书', enabled: false }],
      identities: [primaryIdentity, { ...primaryIdentity, connectionId: 'east' }, { ...primaryIdentity, connectionId: 'disabled' }],
      defaultConnectionId: 'primary',
    })
    render(<FeishuIntegrationPage categories={['差旅费']} isPlatformAdmin />)

    const selector = await screen.findByLabelText('默认报销流程')
    fireEvent.click(selector)
    expect(screen.queryByRole('option', { name: /待匹配飞书|已停用飞书/ })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('option', { name: '华东飞书 / 费用报销' }))
    await waitFor(() => expect(api.saveDefaultFeishuConnection).toHaveBeenCalledExactlyOnceWith('east'))
    expect(await screen.findByText('已将“华东飞书”设为默认报销流程。')).toBeInTheDocument()
  })

  it('opens shared settings for the embedded selected subject and refreshes only on a verified connection', async () => {
    window.history.replaceState(null, '', '/trada/expenses/?view=feishu&integrationEmbed=1')
    api.fetchFeishuStatus.mockResolvedValue(feishuStatus({ ...primaryConnection, tenantKey: 'tenant-a' }))
    render(<FeishuIntegrationPage categories={['差旅费']} isPlatformAdmin />)

    fireEvent.click(await screen.findByRole('button', { name: '重新匹配账号' }))
    expect(feishuSettings.open).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ module: 'expenses', connectionId: 'primary', tenantKey: 'tenant-a', onConnected: expect.any(Function) }))
    const readsBeforeConnection = api.fetchFeishuStatus.mock.calls.length
    await act(async () => feishuSettings.open.mock.calls[0]![0].onConnected())
    expect(api.fetchFeishuStatus.mock.calls.length).toBeGreaterThan(readsBeforeConnection)
  })

  it('keeps the embedded edited connection and blocks leaving when its draft cannot be saved', async () => {
    window.history.replaceState(null, '', '/trada/expenses/?view=feishu&integrationEmbed=1')
    api.fetchFeishuStatus.mockResolvedValue({ ...feishuStatus(), connections: [primaryConnection, { ...primaryConnection, id: 'east', name: '华东飞书' }] })
    api.saveFeishuConnectionDraft.mockRejectedValue(new Error('草稿暂时无法保存'))
    const registerLeaveGuard = vi.fn()
    const onConnectionChange = vi.fn()
    render(<FeishuIntegrationPage categories={['差旅费']} isPlatformAdmin onRegisterLeaveGuard={registerLeaveGuard} onConnectionChange={onConnectionChange} />)
    fireEvent.click(await screen.findByRole('button', { name: '编辑配置' }))
    fireEvent.change(screen.getByLabelText('飞书主体名称'), { target: { value: '总部飞书（修改中）' } })
    const targetRow = screen.getByRole('row', { name: /华东飞书/ })
    fireEvent.click(within(targetRow).getByRole('button', { name: '查看配置' }))

    expect(await screen.findByText('草稿暂时无法保存')).toBeVisible()
    expect(screen.getByLabelText('飞书主体名称')).toHaveValue('总部飞书（修改中）')
    expect(onConnectionChange).not.toHaveBeenCalled()
    const guard = registerLeaveGuard.mock.calls.at(-1)![0]
    await act(async () => { expect(await guard()).toBe(false) })
  })

  it('opens shared identity settings for the selected connection and refreshes only after verified connection', async () => {
    api.fetchFeishuStatus.mockResolvedValue(feishuStatus({...primaryConnection,tenantKey:'tenant-a'},null))
    render(<FeishuIntegrationPage categories={['差旅费']} isPlatformAdmin={false} />)
    fireEvent.click(await screen.findByRole('button',{name:'匹配飞书账号'}))
    expect(feishuSettings.open).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({module:'expenses',connectionId:'primary',tenantKey:'tenant-a',onConnected:expect.any(Function)}))
    const readsBeforeConnection=api.fetchFeishuStatus.mock.calls.length
    const request=feishuSettings.open.mock.calls[0]?.[0]
    await act(async()=>request.onConnected())
    expect(api.fetchFeishuStatus.mock.calls.length).toBeGreaterThan(readsBeforeConnection)
    const readsAfterConnection=api.fetchFeishuStatus.mock.calls.length
    await act(async()=>window.dispatchEvent(new CustomEvent('trada:feishu-identity-changed',{detail:{tenantKey:'tenant-a'}})))
    expect(api.fetchFeishuStatus.mock.calls.length).toBeGreaterThan(readsAfterConnection)
  })

  it('marks an initial Feishu status read failure without presenting zero subjects as configuration data', async () => {
    api.fetchFeishuStatus.mockRejectedValueOnce(new Error('飞书状态暂不可读'))
    render(<FeishuIntegrationPage categories={['差旅费']} isPlatformAdmin />)

    const summary = await screen.findByRole('group', { name: '飞书提交摘要' })
    await waitFor(() => expect(summary.querySelector('[data-summary-id="enabled-subjects"]')).toHaveAttribute('data-summary-state', 'error'))
    expect(within(summary).getAllByText('读取失败')).toHaveLength(5)
    expect(within(summary).queryByText('0 个')).not.toBeInTheDocument()
    expect(within(summary).queryByText('未设置')).not.toBeInTheDocument()
  })

  it('marks cached Feishu status as stale when a subsequent refresh fails', async () => {
    api.fetchFeishuStatus.mockResolvedValueOnce(feishuStatus()).mockRejectedValueOnce(new Error('飞书状态刷新失败'))
    render(<FeishuIntegrationPage categories={['差旅费']} isPlatformAdmin />)

    const summary = await screen.findByRole('group', { name: '飞书提交摘要' })
    await waitFor(() => expect(summary.querySelector('[data-summary-id="default-subject"]')).toHaveAttribute('data-summary-state', 'stale'))
    expect(within(summary).getAllByText('待更新')).toHaveLength(5)
    expect(within(summary).queryByText('总部飞书')).not.toBeInTheDocument()
  })

  it('shows a fixed encrypted placeholder without exposing the stored app secret', async () => {
    render(<FeishuIntegrationPage categories={['差旅费']} isPlatformAdmin />)
    expect(await screen.findByText('对应飞书账号：张三')).toBeInTheDocument()
    await openAdminEditor()
    expect(screen.getByLabelText('App Secret（已加密保存）')).toHaveValue('••••••••••••')
    expect(screen.getByLabelText('App Secret（已加密保存）')).toBeDisabled()
    fireEvent.click(screen.getByText('高级连接信息'))
    expect(screen.getByLabelText('Verification Token（已加密保存）')).toHaveValue('••••••••••••')
    expect(screen.getByText('事件同步异常：待处理 2 条，已停止重试 1 条。')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '基础信息与安全凭据' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '审批控件映射' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '报销类型映射' })).toBeInTheDocument()
    expect(screen.queryByDisplayValue('stored-secret')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '重新填写 App Secret' }))
    expect(await screen.findByLabelText('新 App Secret')).toHaveValue('')
    expect(screen.getByRole('button', { name: '取消更换' })).toBeInTheDocument()
  })

  it('keeps administrator configuration locked until the explicit edit action', async () => {
    render(<FeishuIntegrationPage categories={['差旅费']} isPlatformAdmin />)
    await screen.findByText('对应飞书账号：张三')
    expect(screen.getByRole('heading', { name: '飞书主体配置' })).toBeVisible()
    openAdminSection()

    expect(await screen.findByRole('button', { name: '编辑配置' })).toBeInTheDocument()
    expect(screen.getByText('配置默认锁定，避免误改凭据和审批映射。')).toBeInTheDocument()
    expect(screen.queryByLabelText('飞书主体名称')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '保存加密配置' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '编辑配置' }))
    expect(await screen.findByLabelText('飞书主体名称')).toHaveValue('总部飞书')
    expect(screen.getByRole('button', { name: '退出编辑' })).toBeInTheDocument()
  })

  it('uses the selected connection in the read-only event callback URL', async () => {
    api.fetchFeishuStatus.mockResolvedValue({ connections: [{ id: 'primary', name: '主飞书', enabled: true, submitMode: 'review' }, { id: 'second', name: '备用飞书', enabled: true, submitMode: 'review' }], identities: [], defaultConnectionId: 'primary' })
    render(<FeishuIntegrationPage categories={['差旅费']} isPlatformAdmin />)
    await findSubjectCard('主飞书')
    await openAdminEditor()
    await screen.findByLabelText('飞书主体名称')
    fireEvent.click(screen.getByText('高级连接信息'))
    expect((screen.getByLabelText('事件回调地址') as HTMLInputElement).value).toContain('/primary')
    fireEvent.click(screen.getByRole('button', { name: '退出编辑' }))
    await screen.findByRole('button', { name: '编辑配置' })
    const secondRow = screen.getByRole('row', { name: /备用飞书/ })
    api.fetchFeishuStatus.mockImplementationOnce(() => new Promise(() => undefined))
    fireEvent.click(within(secondRow).getByRole('button', { name: '查看配置' }))
    fireEvent.click(await screen.findByRole('button', { name: '编辑配置' }))
    expect(screen.getByLabelText('飞书主体名称')).toHaveValue('备用飞书')
    expect((screen.getByLabelText('事件回调地址') as HTMLInputElement).value).toContain('/second')
  })

  it('performs live approval-definition verification without requesting the stored secret', async () => {
    render(<FeishuIntegrationPage categories={['差旅费']} isPlatformAdmin />)
    await screen.findByText('对应飞书账号：张三')
    await openAdminEditor()
    fireEvent.click(screen.getByRole('button', { name: '校验审批定义' }))
    await waitFor(() => expect(api.verifyFeishuConnection).toHaveBeenCalledTimes(1))
    expect(await screen.findByText(/校验通过：费用报销/)).toBeInTheDocument()
  })

  it('saves an enabled OpenAPI connection without the legacy AppLink definition id', async () => {
    api.fetchFeishuStatus.mockResolvedValue(feishuStatus({ ...primaryConnection, approvalDefinitionId: '' }, null))
    render(<FeishuIntegrationPage categories={['差旅费']} isPlatformAdmin />)
    await findSubjectCard('总部飞书')
    await openAdminEditor()
    await screen.findByLabelText('Approval Code')

    fireEvent.click(screen.getByRole('button', { name: '保存加密配置' }))

    await waitFor(() => expect(api.saveFeishuConnection).toHaveBeenCalledWith(expect.objectContaining({ enabled: true, approvalDefinitionId: '' })))
  })

  it('keeps a newly added connection selected until it is explicitly saved', async () => {
    render(<FeishuIntegrationPage categories={['差旅费']} isPlatformAdmin />)
    await findSubjectCard('总部飞书')
    await openAdminEditor()
    await screen.findByLabelText('Approval Code')

    fireEvent.click(screen.getByRole('button', { name: '新增飞书主体' }))
    await screen.findByText('正在编辑：新飞书主体')
    fireEvent.click(screen.getByText('高级连接信息'))
    const callback = screen.getByLabelText('事件回调地址') as HTMLInputElement
    expect(callback.value).toMatch(/\/feishu-[^/]+$/)
    expect(screen.getByLabelText('App ID')).toHaveValue('')
    fireEvent.change(screen.getByLabelText('飞书主体名称'), { target: { value: '财务备用飞书' } })
    fireEvent.click(screen.getByRole('button', { name: '保存加密配置' }))

    await waitFor(() => expect(api.saveFeishuConnection).toHaveBeenCalledWith(expect.objectContaining({
      id: callback.value.split('/').at(-1), name: '财务备用飞书', appId: '',
    })))
  })

  it('reads the approval definition and fills widget and option ids', async () => {
    api.readFeishuDefinition.mockResolvedValueOnce({
      ok: true,
      approvalCode: 'approval-code',
      definitionName: '费用报销',
      fields: { ...fields, company: 'company' },
      categoryOptions: { 差旅费: 'travel-option' },
      categoryChoices: [{ value: 'travel-option', label: '差旅费' }],
      accountChoices: [{ value: 'bank-option', label: '工资卡' }],
      accountWidgetType: 'radioV2',
      companyChoices: [
        { value: 'company-hengwei', label: '恒伟实创（上海）食品科技有限公司' },
        { value: 'company-shichuang', label: '上海实创食品科技有限公司' },
      ],
      companyWidgetType: 'radioV2',
    })
    render(<FeishuIntegrationPage categories={['差旅费']} isPlatformAdmin />)
    await screen.findByText('对应飞书账号：张三')
    await openAdminEditor()
    fireEvent.click(screen.getByRole('button', { name: '读取审批定义' }))

    await waitFor(() => expect(api.readFeishuDefinition).toHaveBeenCalledTimes(1))
    fireEvent.click(screen.getByText('显示审批控件 ID'))
    expect(screen.getByLabelText('所属公司（当前主体可选）控件 ID')).toHaveValue('company')
    expect(screen.getByLabelText('报销事由控件 ID')).toHaveValue('reason')
    expect(screen.getByLabelText('费用明细控件 ID')).toHaveValue('details')
    expect(screen.queryByLabelText('审批定义 ID（飞书发起页）')).not.toBeInTheDocument()
    expect(screen.getByLabelText('差旅费')).toHaveValue('travel-option')
    expect(await screen.findByText(/“所属公司”已绑定当前主体流程，并会在每次提交前动态读取 2 个选项/)).toBeInTheDocument()
  })

  it('blocks a native account widget before saving an unsupported automatic-submission mapping', async () => {
    api.readFeishuDefinition.mockResolvedValueOnce({ ok: true, approvalCode: 'approval-code', definitionName: '费用报销', fields, categoryOptions: { 差旅费: 'travel-option' }, categoryChoices: [{ value: 'travel-option', label: '差旅费' }], accountChoices: [], accountWidgetType: 'account' })
    render(<FeishuIntegrationPage categories={['差旅费']} isPlatformAdmin />)
    await screen.findByText('对应飞书账号：张三')
    await openAdminEditor()
    fireEvent.click(screen.getByRole('button', { name: '读取审批定义' }))

    expect(await screen.findByText(/创建审批实例 API 不支持原生“收款账户（account）”控件/)).toBeInTheDocument()
    expect(screen.queryByText(/手工提交一笔测试审批/)).not.toBeInTheDocument()
  })

  it('does not expose receipt-account configuration in My Feishu', async () => {
    api.fetchFeishuOptions.mockResolvedValue({ accountOptions: [], accountWidgetType: 'textarea', categoryOptions: [{ value: 'travel-option', label: '差旅费' }] })
    api.readFeishuDefinition.mockResolvedValueOnce({ ok: true, approvalCode: 'approval-code', definitionName: '费用报销', fields, categoryOptions: { 差旅费: 'travel-option' }, categoryChoices: [{ value: 'travel-option', label: '差旅费' }], accountChoices: [], accountWidgetType: 'textarea' })
    render(<FeishuIntegrationPage categories={['差旅费']} isPlatformAdmin />)

    expect(await screen.findByText('对应飞书账号：张三')).toBeInTheDocument()
    expect(screen.queryByLabelText('收款账户')).not.toBeInTheDocument()
    expect(screen.queryByText('报销款收款账户')).not.toBeInTheDocument()
    await openAdminEditor()
    fireEvent.click(screen.getByRole('button', { name: '读取审批定义' }))

    expect(await screen.findByText(/识别“报销款收款账户”文本控件/)).toBeInTheDocument()
    fireEvent.click(screen.getByText('显示审批控件 ID'))
    expect(screen.getByLabelText('报销款收款账户控件 ID')).toHaveValue('account')
    expect(screen.queryByLabelText('收款账户')).not.toBeInTheDocument()
  })

  it('does not require users to synchronize a fixed native account before each submission', async () => {
    const guanghui = { ...primaryConnection, id: 'guanghui', name: '广荟食品' }
    api.fetchFeishuStatus.mockResolvedValue({
      connections: [primaryConnection, guanghui],
      connectionDrafts: [],
      identities: [
        primaryIdentity,
        { ...primaryIdentity, connectionId: 'guanghui', accountOptionId: '' },
      ],
      defaultConnectionId: 'primary',
    })
    api.fetchFeishuOptions.mockImplementation(async (connectionId: string) => connectionId === 'guanghui'
      ? { accountOptions: [], accountWidgetType: 'account', categoryOptions: [{ value: 'travel-option', label: '差旅费' }] }
      : { accountOptions: [], accountWidgetType: 'textarea', categoryOptions: [{ value: 'travel-option', label: '差旅费' }] })
    render(<FeishuIntegrationPage categories={['差旅费']} isPlatformAdmin={false} />)

    const guanghuiCard = (await screen.findByText('广荟食品')).closest('article')!
    expect(within(guanghuiCard).queryByText('收款账户尚未同步')).not.toBeInTheDocument()
    expect(within(guanghuiCard).queryByLabelText('广荟食品已有飞书审批编号')).not.toBeInTheDocument()
  })

  it('subscribes the saved approval to Feishu events', async () => {
    render(<FeishuIntegrationPage categories={['差旅费']} isPlatformAdmin />)
    await screen.findByText('对应飞书账号：张三')
    await openAdminEditor()
    fireEvent.click(screen.getByRole('button', { name: '订阅审批事件' }))
    await waitFor(() => expect(api.subscribeFeishuApprovalEvents).toHaveBeenCalledTimes(1))
    expect(await screen.findByText(/已订阅审批 approval-code/)).toBeInTheDocument()
  })

  it('keeps enterprise credentials hidden from ordinary users', async () => {
    render(<FeishuIntegrationPage categories={['差旅费']} isPlatformAdmin={false} />)
    expect(await screen.findByText('对应飞书账号：张三')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '飞书集成' })).not.toBeInTheDocument()
    expect(screen.queryByText('飞书主体配置')).not.toBeInTheDocument()
    expect(screen.queryByLabelText(/App Secret/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '保存加密配置' })).not.toBeInTheDocument()
  })

  it('does not offer self-service rebinding when an administrator manages the identity', async () => {
    api.fetchFeishuStatus.mockResolvedValue(feishuStatus({ id: 'primary', name: '费用报销', enabled: true, submitMode: 'review' }, { connectionId: 'primary', authUserId: 'u1', feishuUserId: 'f-admin', feishuUserName: '管理员指定用户', accountOptionId: 'bank-option', adminManaged: true, updatedAt: 'now' }))
    render(<FeishuIntegrationPage categories={['差旅费']} isPlatformAdmin={false} />)

    expect(await screen.findByText(/由管理员统一配置/)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /重新匹配账号/ })).not.toBeInTheDocument()
    expect(screen.queryByLabelText('收款账户')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '保存收款账户' })).not.toBeInTheDocument()
  })

  it('switches Feishu subjects in My Feishu and lets a matched subject become the default', async () => {
    api.fetchFeishuStatus.mockResolvedValue({
      connections: [primaryConnection, { ...primaryConnection, id: 'east', name: '华东飞书' }],
      connectionDrafts: [],
      identities: [primaryIdentity, { ...primaryIdentity, connectionId: 'east', feishuUserName: '李四' }],
      defaultConnectionId: 'primary',
    })
    api.saveDefaultFeishuConnection.mockResolvedValue({ defaultConnectionId: 'east' })
    render(<FeishuIntegrationPage categories={['差旅费']} isPlatformAdmin={false} />)

    expect(await screen.findByText('对应飞书账号：张三')).toBeInTheDocument()
    expect(screen.getByText('对应飞书账号：李四')).toBeInTheDocument()
    expect(screen.getAllByText('审批流程：费用报销')).toHaveLength(2)
    expect(screen.queryByLabelText('飞书主体')).not.toBeInTheDocument()
    const rebindButton = screen.getAllByRole('button', { name: '重新匹配账号' })[0]!
    expect(rebindButton.closest('.feishu-subject-card__actions')).not.toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '设为默认报销流程' }))

    await waitFor(() => expect(api.saveDefaultFeishuConnection).toHaveBeenCalledWith('east'))
    expect(await screen.findByText('已将“华东飞书”设为默认报销流程。')).toBeInTheDocument()
  })

  it('loads a disabled connection so an administrator can enable it again', async () => {
    api.fetchFeishuStatus.mockResolvedValue(feishuStatus({ ...primaryConnection, hasVerificationToken: false, enabled: false }, null))
    render(<FeishuIntegrationPage categories={['差旅费']} isPlatformAdmin />)

    await screen.findByText('暂无可用的飞书主体，请联系管理员。')
    await openAdminEditor()
    expect(await screen.findByLabelText('连接状态')).toHaveValue('disabled')
    expect(screen.getByLabelText('App ID')).toHaveValue('cli_test')
    expect(screen.queryByLabelText('审批定义 ID（飞书发起页）')).not.toBeInTheDocument()
    expect(screen.getByText('暂无可用的飞书主体，请联系管理员。')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /匹配飞书账号/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '保存收款账户' })).not.toBeInTheDocument()
    expect(api.fetchFeishuOptions).not.toHaveBeenCalled()
    selectChoice(screen.getByLabelText('连接状态'), 'enabled')
    fireEvent.click(screen.getByRole('button', { name: '保存加密配置' }))
    await waitFor(() => expect(api.saveFeishuConnection).toHaveBeenCalledWith(expect.objectContaining({ enabled: true, appId: 'cli_test' })))
  })

  it('restores an unfinished server draft and autosaves later edits', async () => {
    api.fetchFeishuStatus.mockResolvedValue(feishuStatus({ ...primaryConnection, name: '已保存连接', appId: 'cli_saved', approvalCode: 'saved-code' }, null, [{ id: 'primary', name: '未提交连接', appId: 'cli_draft', appSecretConfigured: true, tenantKey: 'tenant-draft', approvalCode: 'draft-code', oauthRedirectUrl: 'https://example.com/draft-callback', enabled: false, submitMode: 'automatic', fields, categoryOptions: { 差旅费: 'travel-option' }, updatedAt: '2026-07-20T07:00:00.000Z' }]))
    render(<FeishuIntegrationPage categories={['差旅费']} isPlatformAdmin />)

    await findSubjectCard('已保存连接')
    await openAdminEditor()
    expect(await screen.findByDisplayValue('未提交连接')).toBeInTheDocument()
    expect(screen.getByText(/已恢复未提交草稿/)).toBeInTheDocument()
    expect(screen.getByLabelText('App Secret（已加密保存）')).toHaveValue('••••••••••••')
    vi.useFakeTimers({ shouldAdvanceTime: true })
    fireEvent.change(screen.getByLabelText('飞书主体名称'), { target: { value: '继续填写的连接' } })
    await act(async () => { await vi.advanceTimersByTimeAsync(750) })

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

    await findSubjectCard('总部飞书')
    openAdminSection()
    const row = await screen.findByRole('row', { name: /华东主体 费用报销 cli_east/ })
    expect(row).toBeInTheDocument()
    fireEvent.click(screen.getAllByRole('button', { name: '账号绑定管理' })[1]!)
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

    await findSubjectCard('总部飞书')
    openAdminSection()
    const row = await screen.findByRole('row', { name: /尚未完成的华南主体/ })
    expect(row).toHaveTextContent('已保存草稿，未正式启用')
    expect(row).toHaveTextContent('草稿')
    expect(row).not.toHaveTextContent('已启用')
    fireEvent.click(screen.getAllByRole('button', { name: '查看配置' })[1]!)
    fireEvent.click(await screen.findByRole('button', { name: '编辑配置' }))
    await waitFor(() => expect(screen.getByText('正在编辑：尚未完成的华南主体')).toBeInTheDocument())
    await waitFor(() => expect(screen.getByLabelText('飞书主体名称')).toHaveValue('尚未完成的华南主体'))
    expect(screen.queryByLabelText('飞书主体')).not.toBeInTheDocument()
  })

  it('does not create a server draft until a new subject contains meaningful input', async () => {
    render(<FeishuIntegrationPage categories={['差旅费']} isPlatformAdmin />)
    await findSubjectCard('总部飞书')
    openAdminSection()
    fireEvent.click(screen.getByRole('button', { name: '新增飞书主体' }))
    await screen.findByLabelText('飞书主体名称')
    vi.useFakeTimers({ shouldAdvanceTime: true })
    await act(async () => { await vi.advanceTimersByTimeAsync(1_000) })
    expect(api.saveFeishuConnectionDraft).not.toHaveBeenCalled()
    fireEvent.change(screen.getByLabelText('飞书主体名称'), { target: { value: '华南飞书' } })
    await act(async () => { await vi.advanceTimersByTimeAsync(750) })
    expect(api.saveFeishuConnectionDraft).toHaveBeenCalledWith(expect.objectContaining({ name: '华南飞书' }))
    vi.useRealTimers()
  })

  it('deletes a draft-only subject after confirmation', async () => {
    api.fetchFeishuStatus.mockResolvedValue(feishuStatus(primaryConnection, null, [{
      id: 'draft-only', name: '幽灵草稿', appId: '', appSecretConfigured: false, tenantKey: '', approvalCode: '',
      oauthRedirectUrl: 'https://example.com/callback', enabled: true, submitMode: 'review', fields: emptyFieldsForTest(),
      categoryOptions: {}, updatedAt: '2026-07-25T09:00:00.000Z',
    }]))
    render(<FeishuIntegrationPage categories={['差旅费']} isPlatformAdmin />)
    await findSubjectCard('总部飞书')
    openAdminSection()
    const row = screen.getByRole('row', { name: /幽灵草稿/ })
    fireEvent.click(within(row).getByRole('button', { name: '查看配置' }))
    fireEvent.click(within(row).getByRole('button', { name: '删除草稿' }))
    await screen.findByRole('heading', { name: '删除飞书主体草稿？' })
    fireEvent.click(screen.getAllByRole('button', { name: '删除草稿' }).at(-1)!)
    await waitFor(() => expect(api.deleteFeishuConnectionDraft).toHaveBeenCalledWith('draft-only'))
    fireEvent.click(await screen.findByRole('button', { name: '编辑配置' }))
    expect(screen.getByLabelText('飞书主体名称')).toHaveValue('总部飞书')
    expect(screen.getByLabelText('App ID')).toHaveValue('cli_test')
  })

  it('waits for an in-flight autosave before deleting a draft so it cannot be recreated', async () => {
    const draftOnly = {
      id: 'draft-only', name: '待删除草稿', appId: 'cli_draft', appSecretConfigured: false, tenantKey: '', approvalCode: '',
      oauthRedirectUrl: 'https://example.com/callback', enabled: true, submitMode: 'review', fields: emptyFieldsForTest(),
      categoryOptions: {}, updatedAt: '2026-07-25T09:00:00.000Z',
    }
    api.fetchFeishuStatus.mockResolvedValue(feishuStatus(primaryConnection, null, [draftOnly]))
    api.deleteFeishuConnectionDraft.mockImplementationOnce(async () => {
      api.fetchFeishuStatus.mockResolvedValue(feishuStatus(primaryConnection, null, []))
      return { deleted: 'draft-only' }
    })
    let finishAutosave!: () => void
    api.saveFeishuConnectionDraft.mockImplementationOnce((savedDraft) => new Promise((resolve) => {
      finishAutosave = () => resolve({ draft: { ...savedDraft, appSecretConfigured: false, updatedAt: '2026-07-25T09:01:00.000Z' } })
    }))
    render(<FeishuIntegrationPage categories={['差旅费']} isPlatformAdmin />)
    await findSubjectCard('总部飞书')
    openAdminSection()
    const row = screen.getByRole('row', { name: /待删除草稿/ })
    fireEvent.click(within(row).getByRole('button', { name: '查看配置' }))
    fireEvent.click(await screen.findByRole('button', { name: '编辑配置' }))
    await screen.findByDisplayValue('待删除草稿')
    vi.useFakeTimers({ shouldAdvanceTime: true })
    fireEvent.change(screen.getByLabelText('飞书主体名称'), { target: { value: '待删除草稿（修改中）' } })
    await act(async () => { await vi.advanceTimersByTimeAsync(750) })
    expect(api.saveFeishuConnectionDraft).toHaveBeenCalledTimes(1)

    fireEvent.click(within(row).getByRole('button', { name: '删除草稿' }))
    await screen.findByRole('heading', { name: '删除飞书主体草稿？' })
    fireEvent.click(screen.getAllByRole('button', { name: '删除草稿' }).at(-1)!)
    expect(api.deleteFeishuConnectionDraft).not.toHaveBeenCalled()
    await act(async () => { finishAutosave(); await Promise.resolve() })
    await waitFor(() => expect(api.deleteFeishuConnectionDraft).toHaveBeenCalledWith('draft-only'))
    expect(api.saveFeishuConnectionDraft.mock.invocationCallOrder[0]).toBeLessThan(api.deleteFeishuConnectionDraft.mock.invocationCallOrder[0]!)
    vi.useRealTimers()
  })
})

function emptyFieldsForTest() {
  return { reason: '', details: '', detailType: '', detailContent: '', detailDate: '', detailAmount: '', account: '', attachments: '' }
}
