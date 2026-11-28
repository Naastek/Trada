import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ToastProvider } from '@trada/ui/toast'
import { Workbench } from './Workbench'
import { createWorkbenchTestFixture } from './workbenchTestFixture'

const api = vi.hoisted(() => ({ batchAttachmentFileUrl: vi.fn(() => '/itinerary.pdf'), batchItemFileUrl: vi.fn(() => '/preview.pdf'), batchItemReadablePreviewUrl: vi.fn(() => '/readable-preview.png'), createBatch: vi.fn(), deleteBatch: vi.fn(), deleteBatchAttachment: vi.fn(), deleteBatchItem: vi.fn(), downloadBatchExport: vi.fn(), fetchBatch: vi.fn(), fetchBatches: vi.fn(), fetchFeishuStatus: vi.fn(), saveDefaultFeishuConnection: vi.fn(), fetchBatchExpenseTypes: vi.fn(), fetchFeishuOptions: vi.fn(async () => ({ categoryOptions: [] })), fetchFeishuTargets: vi.fn(), updateBatchFeishuTarget: vi.fn(), fetchReceiptAccountSetting: vi.fn(), isRuleWritePartialFailure: vi.fn((value: unknown) => typeof value === 'object' && value !== null && 'status' in value && value.status === 503), previewFeishuSubmission: vi.fn(), reconcileFeishuSubmission: vi.fn(), recognizeMissingBatchItems: vi.fn(), reclassifyItems: vi.fn(), reorderItems: vi.fn(), rerecognizeBatchItem: vi.fn(), resolveException: vi.fn(), saveReceiptAccountSetting: vi.fn(), submitFeishuApproval: vi.fn(), updateBatchItem: vi.fn(), uploadBatchAttachments: vi.fn(), uploadBatchItems: vi.fn() }))
vi.mock('../api/client', () => api)
const feishuSettings = vi.hoisted(() => ({ open: vi.fn() }))
vi.mock('../../../../integrations/feishuIdentity', async (importOriginal) => ({ ...await importOriginal<typeof import('../../../../integrations/feishuIdentity')>(), useFeishuSettings: () => feishuSettings }))

const { batch, autoItem, renderLoaded, uploadFile, registerMainHooks } = createWorkbenchTestFixture(api, Workbench, ToastProvider)

function setTargets(status: { connections: { id: string; name: string; enabled: boolean; submitMode?: string }[]; identities: { connectionId: string; authUserId?: string }[]; defaultConnectionId: string }) {
  api.fetchFeishuTargets.mockResolvedValue({
    targets: status.connections.map((connection) => ({ connectionId: connection.id, connectionName: connection.name, tenantKey: 'tenant-' + connection.id, approvalName: '费用报销', approvalCode: 'approval-' + connection.id, approvalDefinitionId: 'definition-' + connection.id, connectionRevision: 2, enabled: connection.enabled, bound: status.identities.some((identity) => identity.connectionId === connection.id), selfBindAllowed: true })),
    defaultConnectionId: status.defaultConnectionId, defaultConnectionResolution: 'saved',
  })
}

describe('Workbench saved approval target', () => {
  registerMainHooks()

  it('hides the Feishu target name on a blank workbench and shows binding controls when unbound without a dropdown', async () => {
    setTargets({ connections: [{ id: 'guanghui', name: '广荟食品', enabled: true }], identities: [], defaultConnectionId: '' })
    renderLoaded({ batch, items: [], exceptions: [] })

    const region = await screen.findByRole('region', { name: '本次报销流程' })
    expect(region).not.toHaveTextContent('广荟食品')
    expect(region).not.toHaveTextContent('报销审批流程')
    expect(region).not.toHaveTextContent('费用报销')
    expect(region).not.toHaveTextContent('申请人：')
    expect(screen.queryByRole('combobox', { name: '选择报销审批流程' })).not.toBeInTheDocument()
    expect(screen.getByText('请点击左下角个人头像菜单 →「飞书账号」或点击下方按钮完成绑定后重试。')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '绑定飞书账号' }))
    expect(feishuSettings.open).toHaveBeenCalledWith({ module: 'expenses', connectionId: 'guanghui', tenantKey: 'tenant-guanghui' })
    expect(screen.getByRole('button', { name: '核对并提交飞书报销' })).toBeDisabled()
    expect(api.submitFeishuApproval).not.toHaveBeenCalled()
  })

  it('opens global verification for a legacy administrator mapping while submission stays disabled', async () => {
    api.fetchFeishuTargets.mockResolvedValue({ targets: [{ connectionId: 'primary', connectionName: '广荟食品', tenantKey: 'tenant-primary', approvalName: '费用报销', approvalCode: 'approval-primary', enabled: true, bound: false, selfBindAllowed: false, verifyOwnIdentityAllowed: true, identityReason: 'legacy_verification_required' }], defaultConnectionId: '' })
    renderLoaded({ batch, items: [autoItem], exceptions: [] })
    await uploadFile()
    expect(screen.queryByRole('combobox', { name: '选择报销审批流程' })).not.toBeInTheDocument()
    const verify = await screen.findByRole('button', { name: '重新绑定' })
    expect(screen.getByText(/旧账号绑定需重新确认/)).toBeInTheDocument()
    fireEvent.click(verify)
    expect(feishuSettings.open).toHaveBeenCalledWith({ module: 'expenses', connectionId: 'primary', tenantKey: 'tenant-primary' })
    expect(screen.getByRole('button', { name: '核对并提交飞书报销' })).toBeDisabled()
    expect(api.submitFeishuApproval).not.toHaveBeenCalled()
  })

  it('blocks an unlinked legacy draft until the user confirms the current fixed workflow', async () => {
    const unselected = { ...batch, feishu_target_connection_id: '', feishu_target_approval_code: '' }
    api.fetchBatches.mockResolvedValue({ batches: [unselected] })
    renderLoaded({ batch: unselected, items: [autoItem], exceptions: [] }, { activeBatchId: unselected.id })
    await screen.findByRole('button', { name: /拖动.*交通发票/ })
    const submit = screen.getByRole('button', { name: '核对并提交飞书报销' })
    expect(submit).toBeDisabled()
    expect(screen.queryByRole('combobox', { name: '选择报销审批流程' })).not.toBeInTheDocument()
    expect(await screen.findByText('当前草稿尚未绑定报销流程，请先确认使用当前流程。')).toBeInTheDocument()
    expect(api.fetchBatchExpenseTypes).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '确认使用当前流程' }))
    await waitFor(() => expect(api.updateBatchFeishuTarget).toHaveBeenCalledWith(unselected.id, 'primary', unselected.updated_at))
    await waitFor(() => expect(submit).toBeEnabled())
  })

  it('retries loading expense types after a transient read failure', async () => {
    let failRead!: (error: Error) => void
    api.fetchBatchExpenseTypes.mockImplementationOnce(() => new Promise((_, reject) => { failRead = reject }))
    renderLoaded({ batch, items: [autoItem], exceptions: [] })
    await uploadFile()
    await waitFor(() => expect(failRead).toBeTypeOf('function'))
    expect(screen.queryByText('正在加载飞书费用类型…')).not.toBeInTheDocument()
    expect(screen.queryByText('未归入当前表单的发票')).not.toBeInTheDocument()
    const tabs = screen.getByRole('group', { name: '报销类目' })
    expect(within(tabs).queryByRole('button')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /^发票分类\s*0$/ }))
    expect(screen.getByRole('combobox', { name: '本次文件分类' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: '关闭' }))
    await act(async () => failRead(new Error('飞书表单读取失败')))
    expect(await screen.findByText('飞书表单读取失败')).toBeInTheDocument()

    api.fetchBatchExpenseTypes.mockResolvedValue({ categoryOptions: [{ label: '培训费', value: 'training' }] })
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    await screen.findByRole('button', { name: /^培训费0¥0\.00/ })
    expect(within(screen.getByRole('region', { name: '分类审核看板' })).getByText(autoItem.original_filename)).toBeInTheDocument()
  })

  it('ignores a late preview after canceling and starts a fresh preview when reopened', async () => {
    let resolve!: (value: unknown) => void
    api.previewFeishuSubmission.mockReturnValue(new Promise((done) => { resolve = done }))
    renderLoaded({ batch, items: [autoItem], exceptions: [] })
    await uploadFile()
    await waitFor(() => expect(screen.getByRole('button', { name: '核对并提交飞书报销' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: '核对并提交飞书报销' }))
    fireEvent.click(await screen.findByRole('button', { name: '取消' }))
    await act(async () => { resolve({ connectionId: 'primary', companyField: { name: '过期公司' } }) })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(screen.queryByText('过期公司')).not.toBeInTheDocument()
    expect(api.submitFeishuApproval).not.toHaveBeenCalled()
    expect(screen.queryByRole('region', { name: '本次报销流程' })).not.toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: '选择报销审批流程' })).not.toBeInTheDocument()
    api.previewFeishuSubmission.mockImplementation(() => new Promise(() => {}))
    fireEvent.click(screen.getByRole('button', { name: '核对并提交飞书报销' }))
    await waitFor(() => expect(api.previewFeishuSubmission).toHaveBeenCalledTimes(2))
  })

  it('does not start a preview when a late workflow list arrives after unmounting', async () => {
    let resolve!: (value: unknown) => void
    api.fetchFeishuTargets.mockReturnValue(new Promise((done) => { resolve = done }))
    const view = renderLoaded({ batch, items: [autoItem], exceptions: [] })
    await uploadFile()
    expect(screen.getByRole('button', { name: '核对并提交飞书报销' })).toBeDisabled()
    view.unmount()
    await act(async () => { resolve({ targets: [], defaultConnectionId: 'primary', defaultConnectionResolution: 'saved' }) })
    expect(api.previewFeishuSubmission).not.toHaveBeenCalled()
  })

  it.each(['disabled', 'changed'] as const)('blocks a persisted target when its configuration is %s', async (condition) => {
    const savedBatch = { ...batch, feishu_target_approval_code: condition === 'changed' ? 'old-approval-code' : batch.feishu_target_approval_code }
    setTargets({ connections: [{ id: 'primary', name: '主飞书', enabled: condition !== 'disabled' }], identities: [{ connectionId: 'primary' }], defaultConnectionId: 'primary' })
    api.fetchBatches.mockResolvedValue({ batches: [savedBatch] })
    renderLoaded({ batch: savedBatch, items: [autoItem], exceptions: [] }, { activeBatchId: savedBatch.id })
    await screen.findByText('原流程已停用或配置已变化，请确认更新为当前流程；票据仍保留。')
    expect(screen.getByRole('button', { name: '核对并提交飞书报销' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: '同时导出 Excel 和 PDF' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '核对并提交飞书报销' }))
    expect(api.previewFeishuSubmission).not.toHaveBeenCalled()
    expect(api.submitFeishuApproval).not.toHaveBeenCalled()
    expect(api.updateBatchFeishuTarget).not.toHaveBeenCalled()
  })

  it('requires explicit reconfirmation of an updated approval before enabling submission', async () => {
    const changedBatch = { ...batch, feishu_target_approval_code: 'old-approval-code' }
    api.fetchBatches.mockResolvedValue({ batches: [changedBatch] })
    renderLoaded({ batch: changedBatch, items: [autoItem], exceptions: [] }, { activeBatchId: changedBatch.id })
    fireEvent.click(await screen.findByRole('button', { name: '确认使用更新后的流程' }))
    await waitFor(() => expect(api.updateBatchFeishuTarget).toHaveBeenCalledWith(batch.id, 'primary', batch.updated_at))
    await waitFor(() => expect(screen.getByRole('button', { name: '核对并提交飞书报销' })).toBeEnabled())
    expect(screen.queryByText('原流程已停用或配置已变化，请确认更新为当前流程；票据仍保留。')).not.toBeInTheDocument()
  })

  it('preserves the saved workflow and invoices after a reconfirmation fails to save', async () => {
    const changedBatch = { ...batch, feishu_target_approval_code: 'old-approval-code' }
    api.fetchBatches.mockResolvedValue({ batches: [changedBatch] })
    api.updateBatchFeishuTarget.mockRejectedValueOnce(new Error('批次已更新，请重新加载后再选择流程。'))
    renderLoaded({ batch: changedBatch, items: [autoItem], exceptions: [] }, { activeBatchId: changedBatch.id })
    fireEvent.click(await screen.findByRole('button', { name: '确认使用更新后的流程' }))
    expect(await screen.findByText('批次已更新，请重新加载后再选择流程。')).toBeInTheDocument()
    expect(within(screen.getByRole('region', { name: '分类审核看板' })).getByText(autoItem.original_filename)).toBeInTheDocument()
    expect(api.previewFeishuSubmission).not.toHaveBeenCalled()
  })

  it('reuses cached Feishu targets and expense types across batch switches without flashing uncategorized state', async () => {
    const secondBatch = { ...batch, id: 'batch-2', title: '八月报销', updated_at: '2026-08-02T02:00:00.000Z' }
    const secondItem = { ...autoItem, id: 'item-2', batch_id: secondBatch.id, original_filename: '八月交通发票.pdf' }
    api.fetchBatches.mockResolvedValue({ batches: [{ ...batch, item_count: 1 }, { ...secondBatch, item_count: 1 }] })
    const view = renderLoaded({ batch, items: [autoItem], exceptions: [] }, { activeBatchId: batch.id })
    api.fetchBatch.mockImplementation(async (id: string) => id === secondBatch.id
      ? { batch: secondBatch, items: [secondItem], attachments: [], exceptions: [] }
      : { batch, items: [autoItem], attachments: [], exceptions: [] })

    expect(await screen.findByRole('button', { name: '拖动 交通发票.pdf 以调整分类' })).toBeInTheDocument()
    await waitFor(() => expect(api.fetchBatchExpenseTypes).toHaveBeenCalledTimes(1))
    expect(api.fetchFeishuTargets).toHaveBeenCalledTimes(1)

    view.rerender(<ToastProvider eventName="expenses:toast"><Workbench activeBatchId={secondBatch.id} categories={['交通费', '差旅费']} /></ToastProvider>)
    expect(await screen.findByRole('button', { name: '拖动 八月交通发票.pdf 以调整分类' })).toBeInTheDocument()
    expect(screen.queryByText('正在加载飞书费用类型…')).not.toBeInTheDocument()
    expect(screen.queryByText('未归入当前表单的发票')).not.toBeInTheDocument()
    expect(api.fetchFeishuTargets).toHaveBeenCalledTimes(1)
    expect(api.fetchBatchExpenseTypes).toHaveBeenCalledTimes(1)
  })
})
