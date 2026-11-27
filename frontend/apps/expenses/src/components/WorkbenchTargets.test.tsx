import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ToastProvider } from '@trada/ui/toast'
import { Workbench } from './Workbench'
import { selectChoice } from '../testChoice'
import { EXPENSES_TOAST_EVENT } from './toastEvents'
import { createWorkbenchTestFixture } from './workbenchTestFixture'

const api = vi.hoisted(() => ({ batchAttachmentFileUrl: vi.fn(() => '/itinerary.pdf'), batchItemFileUrl: vi.fn(() => '/preview.pdf'), batchItemReadablePreviewUrl: vi.fn(() => '/readable-preview.png'), createBatch: vi.fn(), deleteBatch: vi.fn(), deleteBatchAttachment: vi.fn(), deleteBatchItem: vi.fn(), downloadBatchExport: vi.fn(), fetchBatch: vi.fn(), fetchBatches: vi.fn(), fetchFeishuStatus: vi.fn(), saveDefaultFeishuConnection: vi.fn(), fetchBatchExpenseTypes: vi.fn(), fetchFeishuOptions: vi.fn(async () => ({ categoryOptions: [] })), fetchFeishuTargets: vi.fn(), updateBatchFeishuTarget: vi.fn(), fetchReceiptAccountSetting: vi.fn(), isRuleWritePartialFailure: vi.fn((value: unknown) => typeof value === 'object' && value !== null && 'status' in value && value.status === 503), previewFeishuSubmission: vi.fn(), reconcileFeishuSubmission: vi.fn(), recognizeMissingBatchItems: vi.fn(), reclassifyItem: vi.fn(), reclassifyItems: vi.fn(), reorderItems: vi.fn(), rerecognizeBatchItem: vi.fn(), resolveException: vi.fn(), saveReceiptAccountSetting: vi.fn(), submitFeishuApproval: vi.fn(), updateBatchItem: vi.fn(), uploadBatchAttachments: vi.fn(), uploadBatchItems: vi.fn() }))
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

  it('opens global verification for a legacy administrator mapping while submission stays disabled', async () => {
    api.fetchFeishuTargets.mockResolvedValue({ targets: [{ connectionId: 'primary', connectionName: '示例组织', tenantKey: 'tenant-primary', approvalName: '费用报销', approvalCode: 'approval-primary', enabled: true, bound: false, selfBindAllowed: false, verifyOwnIdentityAllowed: true, identityReason: 'legacy_verification_required' }], defaultConnectionId: '' })
    renderLoaded({ batch, items: [autoItem], exceptions: [] })
    await uploadFile()
    const verify = await screen.findByRole('button', { name: '重新绑定' })
    expect(screen.getByText(/旧账号绑定需重新确认/)).toBeInTheDocument()
    fireEvent.click(verify)
    expect(feishuSettings.open).toHaveBeenCalledWith({ module: 'expenses', connectionId: 'primary', tenantKey: 'tenant-primary' })
    expect(screen.getByRole('button', { name: '核对并提交飞书报销' })).toBeDisabled()
    expect(api.submitFeishuApproval).not.toHaveBeenCalled()
  })


  it('persists an explicit batch workflow before previewing and never writes the personal default', async () => {
    setTargets({ connections: [{ id: 'primary', name: '主飞书', enabled: true }, { id: 'south', name: '南区组织', enabled: true }, { id: 'disabled', name: '停用组织', enabled: false }, { id: 'unbound', name: '未绑定组织', enabled: true }], identities: [{ connectionId: 'primary' }, { connectionId: 'south' }], defaultConnectionId: 'primary' })
    renderLoaded({ batch, items: [autoItem], exceptions: [] })
    await uploadFile()
    const selector = await screen.findByRole('combobox', { name: '选择报销审批流程' })
    await waitFor(() => expect(selector).toBeEnabled())
    fireEvent.click(selector)
    expect(screen.queryByRole('option', { name: /停用组织/ })).not.toBeInTheDocument()
    expect(screen.getByRole('option', { name: /未绑定组织.*未绑定/ })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('option', { name: /南区组织/ }))
    await waitFor(() => expect(api.updateBatchFeishuTarget).toHaveBeenCalledWith(batch.id, 'south', batch.updated_at))
    await waitFor(() => expect(selector).toHaveTextContent('南区组织'))
    expect(screen.queryByText('已随本批次保存，修改默认流程不会改变本批次。')).not.toBeInTheDocument()
    expect(within(screen.getByRole('complementary', { name: '上传队列' })).getByText(autoItem.original_filename)).toBeInTheDocument()
    expect(api.fetchFeishuStatus).not.toHaveBeenCalled()
    expect(api.saveDefaultFeishuConnection).not.toHaveBeenCalled()
    expect(api.previewFeishuSubmission).not.toHaveBeenCalled()
    expect(api.submitFeishuApproval).not.toHaveBeenCalled()
  })

  it('uses the selected organization expense types and keeps historical invoices available without adding category tabs', async () => {
    setTargets({ connections: [{ id: 'primary', name: '上海实创', enabled: true }, { id: 'guanghui', name: '广荟食品', enabled: true }], identities: [{ connectionId: 'primary' }, { connectionId: 'guanghui' }], defaultConnectionId: 'primary' })
    renderLoaded({ batch, items: [autoItem], exceptions: [] }, { categories: ['交通费', '固定资产'] })
    await uploadFile()
    await screen.findByRole('button', { name: /固定资产0 张/ })
    api.fetchBatchExpenseTypes.mockResolvedValue({
      categoryOptions: [{ label: '培训费', value: 'gh-training' }, { label: '办公费', value: 'gh-office' }, { label: '市内交通费', value: 'gh-city' }],
    })
    selectChoice(screen.getByRole('combobox', { name: '选择报销审批流程' }), 'guanghui')
    await screen.findByRole('button', { name: /培训费0 张/ })
    expect(screen.getByRole('button', { name: /办公费0 张/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /市内交通费0 张/ })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /^交通费1 张/ })).not.toBeInTheDocument()
    expect(within(screen.getByRole('complementary', { name: '上传队列' })).getByText(autoItem.original_filename)).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /固定资产0 张/ })).not.toBeInTheDocument()
    const category = screen.getByRole('combobox', { name: '本次文件分类' })
    fireEvent.click(category)
    expect(screen.getByRole('option', { name: '培训费' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: '交通费' })).not.toBeInTheDocument()
  })

  it('keeps an unselected batch blocked even when a personal default exists', async () => {
    const unselected = { ...batch, feishu_target_connection_id: '', feishu_target_approval_code: '' }
    api.fetchBatches.mockResolvedValue({ batches: [unselected] })
    renderLoaded({ batch: unselected, items: [autoItem], exceptions: [] }, { activeBatchId: unselected.id })
    await screen.findByRole('button', { name: /拖动.*交通发票/ })
    const submit = screen.getByRole('button', { name: '核对并提交飞书报销' })
    expect(submit).toBeDisabled()
    expect(await screen.findByText('请先选择本次报销的组织和审批流程。')).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: '选择报销审批流程' })).toHaveTextContent('请选择组织，审批流程')
    expect(screen.queryByRole('button', { name: /^交通费1 张/ })).not.toBeInTheDocument()
    expect(api.fetchBatchExpenseTypes).not.toHaveBeenCalled()
    expect(api.fetchFeishuOptions).not.toHaveBeenCalled()
    fireEvent.click(submit)
    expect(api.updateBatchFeishuTarget).not.toHaveBeenCalled()
    expect(api.previewFeishuSubmission).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('hides previous categories while switching and after a failed read, then supports retry and clearing', async () => {
    setTargets({ connections: [{ id: 'primary', name: '主飞书', enabled: true }, { id: 'south', name: '南区组织', enabled: true }], identities: [{ connectionId: 'primary' }, { connectionId: 'south' }], defaultConnectionId: 'primary' })
    renderLoaded({ batch, items: [autoItem], exceptions: [] })
    await uploadFile()
    await screen.findByRole('button', { name: /^交通费1 张/ })
    let failRead!: (error: Error) => void
    api.fetchBatchExpenseTypes.mockImplementationOnce(() => new Promise((_, reject) => { failRead = reject }))
    const selector = screen.getByRole('combobox', { name: '选择报销审批流程' })
    selectChoice(selector, 'south')
    await screen.findByText('正在加载飞书费用类型…')
    await waitFor(() => expect(failRead).toBeTypeOf('function'))
    const tabs = screen.getByRole('group', { name: '报销类目' })
    expect(within(tabs).queryByRole('button')).not.toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: '本次文件分类' })).toBeDisabled()
    await act(async () => failRead(new Error('飞书表单读取失败')))
    expect(await screen.findByText('飞书表单读取失败')).toBeInTheDocument()
    expect(within(tabs).queryByRole('button')).not.toBeInTheDocument()

    api.fetchBatchExpenseTypes.mockResolvedValue({ categoryOptions: [{ label: '培训费', value: 'training' }] })
    fireEvent.click(screen.getByRole('button', { name: '重试' }))
    await screen.findByRole('button', { name: /^培训费0 张/ })
    fireEvent.click(selector)
    fireEvent.click(screen.getByRole('button', { name: '清空报销流程' }))
    await screen.findByText('请先选择本次报销的组织和审批流程。')
    expect(api.updateBatchFeishuTarget).toHaveBeenLastCalledWith(batch.id, '', expect.any(String))
    expect(within(tabs).queryByRole('button')).not.toBeInTheDocument()
    expect(within(screen.getByRole('complementary', { name: '上传队列' })).getByText(autoItem.original_filename)).toBeInTheDocument()
  })

  it('lets an unbound workflow be saved while blocking submission until authorization', async () => {
    setTargets({ connections: [{ id: 'primary', name: '主飞书', enabled: true }, { id: 'unbound', name: '待授权组织', enabled: true }], identities: [{ connectionId: 'primary' }], defaultConnectionId: 'primary' })
    renderLoaded({ batch, items: [autoItem], exceptions: [] })
    await uploadFile()
    await waitFor(() => expect(screen.getByRole('combobox', { name: '选择报销审批流程' })).toBeEnabled())
    selectChoice(screen.getByRole('combobox', { name: '选择报销审批流程' }), 'unbound')
    await waitFor(() => expect(api.updateBatchFeishuTarget).toHaveBeenCalledWith(batch.id, 'unbound', batch.updated_at))
    await screen.findByText('请点击左下角个人头像菜单 →「飞书账号」或点击下方按钮完成绑定后重试。')
    expect(screen.getByRole('button', { name: '核对并提交飞书报销' })).toBeDisabled()
    expect(within(screen.getByRole('complementary', { name: '上传队列' })).getByText(autoItem.original_filename)).toBeInTheDocument()
    expect(api.previewFeishuSubmission).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: '绑定飞书账号' }))
    expect(feishuSettings.open).toHaveBeenCalledWith({ module: 'expenses', connectionId: 'unbound', tenantKey: 'tenant-unbound' })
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
    expect(within(screen.getByRole('region', { name: '本次报销流程' })).getByText(/主飞书/)).toBeInTheDocument()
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

  it('restores the saved batch target independently of the current personal default', async () => {
    const savedBatch = { ...batch, feishu_target_connection_id: 'south', feishu_target_approval_code: 'approval-south' }
    setTargets({ connections: [{ id: 'primary', name: '主飞书', enabled: true }, { id: 'south', name: '南区组织', enabled: true }], identities: [{ connectionId: 'primary' }, { connectionId: 'south' }], defaultConnectionId: 'primary' })
    api.fetchBatches.mockResolvedValue({ batches: [savedBatch] })
    const firstView = renderLoaded({ batch: savedBatch, items: [autoItem], exceptions: [] }, { activeBatchId: savedBatch.id })
    await waitFor(() => expect(screen.getByRole('combobox', { name: '选择报销审批流程' })).toHaveTextContent('南区组织'))
    firstView.unmount()
    render(<ToastProvider eventName={EXPENSES_TOAST_EVENT}><Workbench activeBatchId={savedBatch.id} categories={['交通费']} /></ToastProvider>)
    await waitFor(() => expect(screen.getByRole('combobox', { name: '选择报销审批流程' })).toHaveTextContent('南区组织'))
    await waitFor(() => expect(screen.getByRole('button', { name: '核对并提交飞书报销' })).toBeEnabled())
    expect(api.updateBatchFeishuTarget).not.toHaveBeenCalled()
    expect(api.createBatch).not.toHaveBeenCalled()
  })

  it('preserves the saved workflow and invoices after a replacement fails to save', async () => {
    setTargets({ connections: [{ id: 'primary', name: '主飞书', enabled: true }, { id: 'south', name: '南区组织', enabled: true }], identities: [{ connectionId: 'primary' }, { connectionId: 'south' }], defaultConnectionId: 'primary' })
    api.updateBatchFeishuTarget.mockRejectedValueOnce(new Error('批次已更新，请重新加载后再选择流程。'))
    renderLoaded({ batch, items: [autoItem], exceptions: [] })
    await uploadFile()
    await waitFor(() => expect(screen.getByRole('combobox', { name: '选择报销审批流程' })).toBeEnabled())
    selectChoice(screen.getByRole('combobox', { name: '选择报销审批流程' }), 'south')
    expect(await screen.findByText('批次已更新，请重新加载后再选择流程。')).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: '选择报销审批流程' })).toHaveTextContent('主飞书')
    expect(within(screen.getByRole('complementary', { name: '上传队列' })).getByText(autoItem.original_filename)).toBeInTheDocument()
    expect(api.previewFeishuSubmission).not.toHaveBeenCalled()
  })

  it.each(['disabled', 'changed'] as const)('blocks a persisted target when its configuration is %s', async (condition) => {
    const savedBatch = { ...batch, feishu_target_approval_code: condition === 'changed' ? 'old-approval-code' : batch.feishu_target_approval_code }
    setTargets({ connections: [{ id: 'primary', name: '主飞书', enabled: condition !== 'disabled' }], identities: [{ connectionId: 'primary' }], defaultConnectionId: 'primary' })
    api.fetchBatches.mockResolvedValue({ batches: [savedBatch] })
    renderLoaded({ batch: savedBatch, items: [autoItem], exceptions: [] }, { activeBatchId: savedBatch.id })
    await screen.findByText('原流程已停用或配置已变化，请重新选择并确认；票据仍保留。')
    expect(screen.getByRole('button', { name: '核对并提交飞书报销' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '同时导出 Excel 和 PDF' })).toBeEnabled()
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
    expect(screen.queryByText('原流程已停用或配置已变化，请重新选择并确认；票据仍保留。')).not.toBeInTheDocument()
  })

  it('finishes a pending creation after navigation without taking over a newer workbench', async () => {
    let finishCreate!: (value: { batch: typeof batch }) => void
    const oldBatch = { ...batch, id: 'batch-created-before-navigation', feishu_target_connection_id: '', feishu_target_approval_code: '' }
    const currentBatch = { ...batch, id: 'batch-opened-after-navigation', title: '导航后的批次' }
    const currentItem = { ...autoItem, batch_id: currentBatch.id, original_filename: '导航后的发票.pdf' }
    const oldChange = vi.fn()
    const newChange = vi.fn()
    const oldView = renderLoaded({ batch, items: [], exceptions: [] }, { onActiveBatchChange: oldChange })
    api.createBatch.mockImplementationOnce(() => new Promise((resolve) => { finishCreate = resolve }))
    api.updateBatchFeishuTarget.mockImplementationOnce(async (_id: string, connectionId: string) => ({ batch: { ...oldBatch, feishu_target_connection_id: connectionId, feishu_target_approval_code: 'approval-' + connectionId } }))
    await waitFor(() => expect(screen.getByRole('combobox', { name: '选择报销审批流程' })).toBeEnabled())
    selectChoice(screen.getByRole('combobox', { name: '选择报销审批流程' }), 'primary')
    await waitFor(() => expect(api.createBatch).toHaveBeenCalledTimes(1))
    expect(api.updateBatchFeishuTarget).not.toHaveBeenCalled()
    oldView.unmount()

    api.fetchBatches.mockResolvedValue({ batches: [currentBatch] })
    renderLoaded({ batch: currentBatch, items: [currentItem], exceptions: [] }, { activeBatchId: currentBatch.id, onActiveBatchChange: newChange })
    await screen.findByRole('button', { name: /拖动.*导航后的发票/ })
    await act(async () => { finishCreate({ batch: oldBatch }) })
    await waitFor(() => expect(api.updateBatchFeishuTarget).toHaveBeenCalledWith(oldBatch.id, 'primary', oldBatch.updated_at))
    expect(oldChange).not.toHaveBeenCalled()
    expect(newChange).not.toHaveBeenCalled()
    expect(screen.getByRole('heading', { name: '导航后的批次' })).toBeInTheDocument()
    expect(within(screen.getByRole('complementary', { name: '上传队列' })).getByText(currentItem.original_filename)).toBeInTheDocument()
    expect(api.previewFeishuSubmission).not.toHaveBeenCalled()
  })

  it('keeps the externally opened batch visible when an older target patch finishes', async () => {
    let finishPatch!: (value: { batch: typeof batch }) => void
    const currentBatch = { ...batch, id: 'externally-opened-batch', title: '外部打开的批次' }
    const currentItem = { ...autoItem, batch_id: currentBatch.id, original_filename: '新批次的发票.pdf' }
    setTargets({ connections: [{ id: 'primary', name: '主飞书', enabled: true }, { id: 'south', name: '南区组织', enabled: true }], identities: [{ connectionId: 'primary' }, { connectionId: 'south' }], defaultConnectionId: 'primary' })
    api.fetchBatches.mockResolvedValue({ batches: [batch, currentBatch] })
    const view = renderLoaded({ batch, items: [autoItem], exceptions: [] }, { activeBatchId: batch.id })
    await screen.findByRole('button', { name: /拖动.*交通发票/ })
    api.updateBatchFeishuTarget.mockImplementationOnce(() => new Promise((resolve) => { finishPatch = resolve }))
    await waitFor(() => expect(screen.getByRole('combobox', { name: '选择报销审批流程' })).toBeEnabled())
    selectChoice(screen.getByRole('combobox', { name: '选择报销审批流程' }), 'south')
    await waitFor(() => expect(api.updateBatchFeishuTarget).toHaveBeenCalledWith(batch.id, 'south', batch.updated_at))

    api.fetchBatch.mockResolvedValueOnce({ batch: currentBatch, items: [currentItem], exceptions: [] })
    view.rerender(<ToastProvider eventName={EXPENSES_TOAST_EVENT}><Workbench activeBatchId={currentBatch.id} categories={['交通费']} /></ToastProvider>)
    await screen.findByRole('button', { name: /拖动.*新批次的发票/ })
    await act(async () => { finishPatch({ batch: { ...batch, feishu_target_connection_id: 'south', feishu_target_approval_code: 'approval-south' } }) })
    expect(screen.getByRole('heading', { name: '外部打开的批次' })).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: '选择报销审批流程' })).toHaveTextContent('主飞书')
    expect(within(screen.getByRole('complementary', { name: '上传队列' })).getByText(currentItem.original_filename)).toBeInTheDocument()
    expect(api.previewFeishuSubmission).not.toHaveBeenCalled()
  })

})
