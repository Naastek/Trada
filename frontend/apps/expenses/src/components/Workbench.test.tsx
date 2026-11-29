import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ToastProvider } from '@trada/ui/toast'
import { Workbench } from './Workbench'
import type { Batch } from '../api/client'
import { selectChoice } from '../testChoice'
import { EXPENSES_TOAST_EVENT } from './toastEvents'
import { createWorkbenchTestFixture } from './workbenchTestFixture'

const api = vi.hoisted(() => ({ batchAttachmentFileUrl: vi.fn(() => '/itinerary.pdf'), batchItemFileUrl: vi.fn(() => '/preview.pdf'), batchItemReadablePreviewUrl: vi.fn(() => '/readable-preview.png'), createBatch: vi.fn(), deleteBatch: vi.fn(), deleteBatchAttachment: vi.fn(), deleteBatchItem: vi.fn(), downloadBatchExport: vi.fn(), fetchBatch: vi.fn(), fetchBatches: vi.fn(), fetchFeishuStatus: vi.fn(), fetchBatchExpenseTypes: vi.fn(), fetchFeishuOptions: vi.fn(async () => ({ categoryOptions: [] })), fetchFeishuTargets: vi.fn(), updateBatchFeishuTarget: vi.fn(), fetchReceiptAccountSetting: vi.fn(), isRuleWritePartialFailure: vi.fn((value: unknown) => typeof value === 'object' && value !== null && 'status' in value && value.status === 503), previewFeishuSubmission: vi.fn(), reconcileFeishuSubmission: vi.fn(), recognizeMissingBatchItems: vi.fn(), reclassifyItem: vi.fn(), reclassifyItems: vi.fn(), renameBatch: vi.fn(), reorderItems: vi.fn(), rerecognizeBatchItem: vi.fn(), resolveException: vi.fn(), saveFeishuWorkflowDefaults: vi.fn(), saveReceiptAccountSetting: vi.fn(), saveInvoiceGroups: vi.fn(), fetchInvoiceGroupOptions: vi.fn(), requestErrorStatus: vi.fn(), submitFeishuApproval: vi.fn(), updateBatchItem: vi.fn(), uploadBatchAttachments: vi.fn(), uploadBatchItems: vi.fn() }))
vi.mock('../api/client', () => api)

const { batch, autoItem, renderLoaded, uploadInput, uploadFile, loadReviewPreview, openDetail, registerMainHooks } = createWorkbenchTestFixture(api, Workbench, ToastProvider)

function setTargets(status: { connections: { id: string; name: string; enabled: boolean; submitMode?: string }[]; identities: { connectionId: string; authUserId?: string }[]; defaultConnectionId: string }) {
  api.fetchFeishuTargets.mockResolvedValue({
    targets: status.connections.map((connection) => ({ connectionId: connection.id, connectionName: connection.name, tenantKey: 'tenant-' + connection.id, approvalName: '费用报销', approvalCode: 'approval-' + connection.id, approvalDefinitionId: 'definition-' + connection.id, connectionRevision: 2, enabled: connection.enabled, bound: status.identities.some((identity) => identity.connectionId === connection.id), selfBindAllowed: true })),
    defaultConnectionId: status.defaultConnectionId, defaultConnectionResolution: 'saved',
  })
}

describe('Workbench', () => {
  registerMainHooks()

  it('groups selected invoices before choosing an approval and restores both saved groups', async () => {
    const itemB = { ...autoItem, id: 'item-b', original_filename: '另一张交通发票.pdf', sort_order: 1 }
    let draft = { ...batch, invoiceApprovalGroups: [] as NonNullable<Batch['invoiceApprovalGroups']> }
    const items = [autoItem, itemB]
    api.fetchBatches.mockResolvedValue({ batches: [draft] })
    api.saveInvoiceGroups.mockImplementation(async (_batch, change) => {
      const groups = change.groups?.map((group: { id: string; category: string; itemIds: string[] }) => ({
        ...group, bindings: draft.invoiceApprovalGroups.find((saved) => saved.id === group.id)?.bindings ?? {},
      })) ?? draft.invoiceApprovalGroups.map((group) => group.id === change.selection.groupId ? {
        ...group, bindings: { outing: { instanceCode: change.selection.instanceCode, label: `外出申请 #${change.selection.instanceCode}` } },
      } : group)
      draft = { ...draft, invoiceApprovalGroups: groups }
      return { batch: draft }
    })
    api.fetchInvoiceGroupOptions.mockImplementation(async (_batch, _connection, groupId) => ({
      connectFields: [{
        widgetId: 'outing', selectionKey: groupId, name: '交通费 → 外出申请', options: [
          { instanceCode: 'A', approvalName: '外出申请', serialId: 'A' },
          { instanceCode: 'B', approvalName: '外出申请', serialId: 'B' },
        ],
      }],
    }))
    const view = renderLoaded({ batch: draft, items, exceptions: [] }, { activeBatchId: draft.id })
    for (const [index, item] of items.entries()) {
      const category = await screen.findByRole('region', { name: index ? '交通费，未分组 分类' : '交通费 分类' })
      fireEvent.click(within(category).getByRole('checkbox', { name: `选择发票：${item.original_filename}` }))
      fireEvent.click(screen.getByRole('button', { name: '将已选发票新建为组' }))
      const group = await screen.findByRole('region', { name: `发票组 ${index + 1} 分类` })
      expect(within(group).getByText(item.original_filename)).toBeInTheDocument()
      fireEvent.click(within(group).getByRole('button', { name: '选择审批' }))
      const dialog = await screen.findByRole('dialog')
      selectChoice(await within(dialog).findByRole('combobox'), index ? 'B' : 'A')
      await within(group).findByText(`外出申请 #${index ? 'B' : 'A'}`)
      fireEvent.click(within(dialog).getByRole('button', { name: '关闭弹窗' }))
    }
    view.unmount()
    renderLoaded({ batch: draft, items, exceptions: [] }, { activeBatchId: draft.id })
    expect(within(await screen.findByRole('region', { name: '发票组 1 分类' })).getByText('外出申请 #A')).toBeInTheDocument()
    expect(within(await screen.findByRole('region', { name: '发票组 2 分类' })).getByText('外出申请 #B')).toBeInTheDocument()
  })

  it('creates a batch then uploads all selected files', async () => {
    renderLoaded()
    expect(screen.getByRole('button', { name: '发票上传区' })).toBeInTheDocument()
    const formats = screen.getByLabelText('支持的文件格式')
    for (const format of ['PDF', 'JPG', 'PNG']) expect(formats).toHaveTextContent(format)
    expect(document.querySelectorAll('.workbench-upload-hub .file-input-native')).toHaveLength(2)
    expect(document.querySelector('.workbench-import-panel')).not.toBeInTheDocument()
    await uploadFile()
    expect(api.createBatch).toHaveBeenCalledWith(expect.stringMatching(/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}$/))
    expect(api.uploadBatchItems).toHaveBeenCalledWith('batch-1', [expect.objectContaining({ name: 'invoice.pdf' })])
    expect(api.fetchBatch).toHaveBeenCalledWith('batch-1')
  })

  it('blocks submission with explicit prompts when receipt account is empty and unlocks after saving', async () => {
    api.fetchReceiptAccountSetting.mockResolvedValue({ setting: { value: '户名：\n收款人账号：\n收款人账号开户行：', configured: false, updatedAt: '' } })
    renderLoaded({ batch, items: [autoItem], exceptions: [] })
    await uploadFile()

    const receiptButton = screen.getByRole('button', { name: '收款账户' })
    await waitFor(() => expect(receiptButton).toHaveTextContent('未填写'))
    expect(receiptButton).toHaveClass('workbench-receipt-account-btn--missing')
    expect(screen.getByRole('note', { name: '提交前待完成事项' })).toHaveTextContent('填写右上角「收款账户」')
    expect(screen.getByRole('button', { name: '收款账户未填写，点击设置' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '核对并提交飞书报销' })).toBeDisabled()

    fireEvent.click(receiptButton)
    const field = await screen.findByLabelText('报销款收款账户')
    expect(field).toHaveValue('户名：\n收款人账号：\n收款人账号开户行：')

    const value = '户名：张三\n收款人账号：622200\n收款人账号开户行：中国工商银行'
    fireEvent.change(field, { target: { value } })
    fireEvent.click(screen.getByRole('button', { name: '保存收款账户' }))

    await waitFor(() => expect(api.saveReceiptAccountSetting).toHaveBeenCalledWith(value))
    expect(await screen.findByText('收款账户设置已保存，提交飞书审批时会自动填写。')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('button', { name: '核对并提交飞书报销' })).toBeEnabled())
    expect(receiptButton).not.toHaveTextContent('未填写')
    expect(screen.queryByRole('button', { name: '收款账户未填写，点击设置' })).not.toBeInTheDocument()
  })

  it('omits automatic PDF recognition subtitle on review cards while preserving special VAT badge and dynamic attachment remaining count', async () => {
    const pdfSpecialVat = { ...autoItem, id: 'item-pdf-vat', original_filename: '专票电子版.pdf', media_type: 'application/pdf', recognition_method: 'pdf_text' as const, invoice_type: '增值税专用发票' as const }
    const attachment = { id: 'att-1', batch_id: batch.id, kind: 'itinerary' as const, original_filename: '行程单.pdf', stored_size_bytes: 1024, media_type: 'application/pdf' as const, status: 'active' as const, created_at: batch.created_at, updated_at: batch.updated_at }
    renderLoaded({ batch, items: [pdfSpecialVat], attachments: [attachment], exceptions: [] } as Parameters<typeof renderLoaded>[0])
    await uploadFile()

    expect(screen.queryByText('电子 PDF 自动识别')).not.toBeInTheDocument()
    const board = screen.getByRole('region', { name: '分类审核看板' }).querySelector<HTMLElement>('.workbench-review')!
    const badge = within(board).getByText('专票')
    expect(badge.closest('.workbench-item__invoice-type')).not.toBeNull()
    expect(badge.closest('.workbench-item__main')).toBeNull()
    expect(screen.getByText('还可添加 27 个')).toBeInTheDocument()
  })

  it('keeps Feishu subject settings out of the workbench', async () => {
    renderLoaded()

    expect(await screen.findByRole('button', { name: '核对并提交飞书报销' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '默认飞书设置' })).not.toBeInTheDocument()
  })

  it('keeps only receipt account and submission in the top-right workbench action bar without summary settings, copy, or export buttons', async () => {
    renderLoaded()

    const actionBar = document.querySelector<HTMLElement>('.workbench-export-actions__bar')
    if (!actionBar) throw new Error('工作台操作区不存在')
    expect(within(actionBar).getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual([
      '收款账户',
      '核对并提交飞书报销',
    ])
    expect(screen.queryByRole('button', { name: '摘要设置' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '一键复制信息' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '同时导出 Excel 和 PDF' })).not.toBeInTheDocument()

    const summary = screen.getByRole('group', { name: '批次摘要' })
    expect([...summary.querySelectorAll('[data-summary-id]')].map((node) => node.getAttribute('data-summary-id'))).toEqual([
      'invoice-count',
      'reimbursement-total',
      'review-required',
      'other-attachments',
    ])
  })

  it('shows shared upload guidance in the footer and hides duplicate category text inside grouped invoice rows', async () => {
    renderLoaded({ batch, items: [autoItem], exceptions: [] })
    await uploadFile()

    const formats = screen.getByLabelText('支持的文件格式')
    expect(formats).toHaveTextContent('支持PDF / JPG / PNG，点击、拖拽、粘贴上传文件')

    const categorySection = screen.getByRole('region', { name: '交通费 分类' })
    const itemButton = categorySection.querySelector<HTMLButtonElement>('[data-workbench-item-id="item-auto"]')
    if (!itemButton) throw new Error('发票条目按钮不存在')
    expect(within(itemButton).queryByText('交通费')).not.toBeInTheDocument()
  })

  it('uploads a payment record as a standalone other attachment instead of creating a reimbursement item', async () => {
    const attachment = { id: 'attachment-1', batch_id: batch.id, kind: 'itinerary' as const, original_filename: '支付记录.pdf', stored_size_bytes: 2048, media_type: 'application/pdf' as const, status: 'active' as const, created_at: batch.created_at, updated_at: batch.updated_at }
    const payload = { batch, items: [autoItem], attachments: [], exceptions: [] }
    renderLoaded(payload)
    api.uploadBatchAttachments.mockResolvedValue({ attachments: [attachment] })
    api.fetchBatch.mockResolvedValue({ ...payload, attachments: [attachment] })

    const input = document.querySelector<HTMLInputElement>('.workbench-itinerary-file-input .file-input-native')
    if (!input) throw new Error('行程单选择器不存在')
    const file = new File(['taxi trip'], attachment.original_filename, { type: 'application/pdf' })
    fireEvent.change(input, { target: { files: [file] } })
    await waitFor(() => expect(api.uploadBatchAttachments).toHaveBeenCalledWith(batch.id, [file]))
    expect(screen.queryByRole('list', { name: '已上传的其他附件' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '管理已上传附件（1 个）' }))
    const dialog = await screen.findByRole('dialog', { name: '管理其他附件（1 / 28）' })
    expect(await within(within(dialog).getByRole('list', { name: '已上传的其他附件' })).findByText(attachment.original_filename)).toBeInTheDocument()
    expect(document.querySelector('[data-summary-id="other-attachments"]')).toHaveTextContent('1 个')
    expect(document.querySelector('[data-summary-id="invoice-count"]')).toHaveTextContent('1 张')
    expect(screen.queryByRole('button', { name: `查看发票：${attachment.original_filename}` })).not.toBeInTheDocument()
  })

  it('lets the user select the same attachment again after an automatic upload failure', async () => {
    const payload = { batch, items: [autoItem], attachments: [], exceptions: [] }
    renderLoaded(payload)
    api.uploadBatchAttachments.mockRejectedValue(new Error('附件服务暂不可用'))
    const input = document.querySelector<HTMLInputElement>('.workbench-itinerary-file-input .file-input-native')
    if (!input) throw new Error('行程单选择器不存在')
    const file = new File(['payment'], '支付记录.pdf', { type: 'application/pdf' })

    fireEvent.change(input, { target: { files: [file] } })
    expect(await screen.findByText('附件服务暂不可用')).toBeInTheDocument()
    await waitFor(() => expect(input.value).toBe(''))
    await waitFor(() => expect(input).toBeEnabled())

    fireEvent.change(input, { target: { files: [file] } })
    await waitFor(() => expect(api.uploadBatchAttachments).toHaveBeenCalledTimes(2))
  })

  it('routes itinerary files selected from the invoice importer into the standalone attachment queue', async () => {
    const attachmentNames = [
      '滴滴出行行程报销单A.pdf',
      '滴滴出行行程报销单B.pdf',
      '滴滴出行行程报销单C.pdf',
    ]
    const attachments = attachmentNames.map((original_filename, index) => ({
      id: `attachment-${index + 1}`,
      batch_id: batch.id,
      kind: 'itinerary' as const,
      original_filename,
      stored_size_bytes: 2048,
      media_type: 'application/pdf' as const,
      status: 'active' as const,
      created_at: batch.created_at,
      updated_at: batch.updated_at,
    }))
    const payload = { batch, items: [autoItem], attachments: [], exceptions: [] }
    renderLoaded(payload)
    api.uploadBatchAttachments.mockResolvedValue({ attachments })
    api.fetchBatch.mockResolvedValue({ ...payload, attachments })
    const itineraryFiles = attachmentNames.map((name) => new File(['trip'], name, { type: 'application/pdf' }))
    const invoiceFile = new File(['invoice'], '交通发票.pdf', { type: 'application/pdf' })

    fireEvent.change(uploadInput(), { target: { files: [invoiceFile, ...itineraryFiles] } })

    expect(screen.getByRole('button', { name: /^发票分类\s*1$/ })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /^发票分类\s*1$/ }))
    expect(screen.getByLabelText('本次待导入发票')).toHaveTextContent('交通发票.pdf')
    expect(screen.getByLabelText('本次待导入发票')).not.toHaveTextContent(attachmentNames[0]!)
    fireEvent.click(screen.getByRole('button', { name: '关闭' }))
    expect(screen.getByRole('note', { name: '提交前待完成事项' })).toHaveTextContent('上传 1 个已选择的发票')
    expect(screen.queryByText('还不能提交飞书审批')).not.toBeInTheDocument()

    await waitFor(() => expect(api.uploadBatchAttachments).toHaveBeenCalledWith(batch.id, itineraryFiles))
    expect(api.uploadBatchItems).not.toHaveBeenCalled()
  })

  it('cross-disables invoice upload controls while the first itinerary batch is being created', async () => {
    let resolveCreate: ((value: { batch: Batch }) => void) | undefined
    renderLoaded({ batch, items: [], exceptions: [] })
    api.createBatch.mockImplementation(() => new Promise((resolve) => { resolveCreate = resolve }))
    api.uploadBatchAttachments.mockResolvedValue({ attachments: [] })
    const itineraryInput = document.querySelector<HTMLInputElement>('.workbench-itinerary-file-input .file-input-native')
    if (!itineraryInput) throw new Error('行程单选择器不存在')
    fireEvent.change(itineraryInput, { target: { files: [new File(['trip'], '出租车行程单.pdf', { type: 'application/pdf' })] } })
    await waitFor(() => expect(api.createBatch).toHaveBeenCalledTimes(1))

    await waitFor(() => expect(uploadInput()).toBeDisabled())
    fireEvent.click(screen.getByRole('button', { name: /^发票分类\s*\d+$/ }))
    expect(screen.getByLabelText('本次文件分类')).toBeDisabled()
    expect(screen.getByRole('button', { name: '创建批次并自动分类' })).toBeDisabled()

    resolveCreate?.({ batch })
    await waitFor(() => expect(api.uploadBatchAttachments).toHaveBeenCalled())
  })

  it('cross-disables itinerary upload controls while the first invoice batch is being created', async () => {
    let resolveCreate: ((value: { batch: Batch }) => void) | undefined
    renderLoaded({ batch, items: [], exceptions: [] })
    api.createBatch.mockImplementation(() => new Promise((resolve) => { resolveCreate = resolve }))
    fireEvent.change(uploadInput(), { target: { files: [new File(['invoice'], '出租车发票.pdf', { type: 'application/pdf' })] } })
    fireEvent.click(screen.getByRole('button', { name: /^发票分类\s*\d+$/ }))
    fireEvent.click(screen.getByRole('button', { name: '创建批次并自动分类' }))
    await waitFor(() => expect(api.createBatch).toHaveBeenCalledTimes(1))

    const itineraryInput = document.querySelector<HTMLInputElement>('.workbench-itinerary-file-input .file-input-native')
    if (!itineraryInput) throw new Error('行程单选择器不存在')
    expect(itineraryInput).toBeDisabled()
    expect(api.uploadBatchAttachments).not.toHaveBeenCalled()

    resolveCreate?.({ batch })
    await waitFor(() => expect(api.uploadBatchItems).toHaveBeenCalled())
  })

  it('assigns the selected category only to the current file upload', async () => {
    api.fetchBatches.mockResolvedValue({ batches: [batch] })
    renderLoaded({ batch, items: [autoItem], exceptions: [] }, { activeBatchId: batch.id, categories: ['交通费', '招待费'] })
    await screen.findByRole('button', { name: /招待费0¥0\.00/ })
    const firstFile = new File(['hospitality'], '招待发票.pdf', { type: 'application/pdf' })
    fireEvent.change(uploadInput(), { target: { files: [firstFile] } })
    fireEvent.click(screen.getByRole('button', { name: /^发票分类\s*1$/ }))
    selectChoice(screen.getByLabelText('本次文件分类'), '招待费')
    fireEvent.click(screen.getByRole('button', { name: '追加并归入招待费' }))

    await waitFor(() => expect(api.uploadBatchItems).toHaveBeenCalledWith('batch-1', [firstFile], '招待费'))

    const nextFile = new File(['courier'], '快递发票.pdf', { type: 'application/pdf' })
    fireEvent.change(uploadInput(), { target: { files: [nextFile] } })
    fireEvent.click(screen.getByRole('button', { name: /^发票分类\s*1$/ }))
    expect(screen.getByLabelText('本次文件分类')).toHaveValue('')
    fireEvent.click(screen.getByRole('button', { name: '追加并自动分类' }))
    await waitFor(() => expect(api.uploadBatchItems).toHaveBeenLastCalledWith('batch-1', [nextFile]))
  })

  it('previews and confirms a review-mode Feishu reimbursement submission', async () => {
    const preview = { batchId: batch.id, batchUpdatedAt: batch.updated_at, connectionId: 'primary', connectionName: '主飞书', connectionRevision: 2, reimbursementPerson: 'Operator', totalAmountCents: 4800, invoiceCount: 1, summary: '报销人：Operator\n报销总金额：¥48.00', details: [{ category: '交通费', reimbursementType: '市内交通', amountCents: 4800, invoiceCount: 1 }], submitMode: 'review', accountOptionId: 'bank-option', accountBindingKey: 'account-v1', feishuUserId: 'feishu-operator', feishuUserName: '飞书操作员', attachments: ['报销明细.xlsx', '报销附件.pdf'], itineraryAttachments: [], companyField: { widgetId: 'company', name: '所属公司', required: true, options: [{ value: 'company-shanghai', label: '上海实创食品科技有限公司' }] }, connectFields: [] }
    api.previewFeishuSubmission.mockResolvedValue(preview)
    let resolveSubmission!: (value: { instanceCode: string; status: 'submitted'; duplicate: boolean; localAuditPending: boolean }) => void
    api.submitFeishuApproval.mockImplementation(() => new Promise((resolve) => { resolveSubmission = resolve }))
    renderLoaded({ batch, items: [autoItem], exceptions: [] })
    await uploadFile()

    await waitFor(() => expect(screen.getByRole('button', { name: '核对并提交飞书报销' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: '核对并提交飞书报销' }))
    expect(await screen.findByRole('heading', { name: '流程信息与发票核对' })).toBeInTheDocument()
    expect(screen.queryByText('正在加载飞书提交信息…')).not.toBeInTheDocument()
    expect(screen.queryByText('飞书提交信息已加载，请完成提交前核对。')).not.toBeInTheDocument()
    expect(screen.getByText('飞书操作员')).toBeInTheDocument()
    expect(screen.queryByText(/^提交至：/)).not.toBeInTheDocument()
    expect(screen.queryByText(/^申请人：/)).not.toBeInTheDocument()
    expect(screen.queryByText('feishu-operator')).not.toBeInTheDocument()
    expect(screen.getByText('报销明细.xlsx、报销附件.pdf')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('报销事由补充（选填）'), { target: { value: '  用于客户项目现场沟通产生的交通费用  ' } })
    expect(api.submitFeishuApproval).not.toHaveBeenCalled()
    loadReviewPreview()
    fireEvent.click(screen.getByRole('button', { name: '确认本张无误' }))
    expect(screen.getByRole('button', { name: '提交至「费用报销」' })).toBeDisabled()
    fireEvent.click(screen.getByRole('combobox', { name: '选择所属公司' }))
    fireEvent.click(screen.getByRole('option', { name: '上海实创食品科技有限公司' }))
    fireEvent.click(screen.getByRole('button', { name: '提交至「费用报销」' }))
    await waitFor(() => expect(api.submitFeishuApproval).toHaveBeenCalledWith(batch.id, { ...preview, connectionId: 'primary', reimbursementPurpose: '用于客户项目现场沟通产生的交通费用', companyOptionId: 'company-shanghai', reviewedItemIds: [autoItem.id] }))
    const loadingToast = await screen.findByText('正在提交飞书审批…')
    const toastId = loadingToast.closest<HTMLElement>('[data-toast-id]')?.dataset.toastId
    expect(toastId).toBeTruthy()
    resolveSubmission({ instanceCode: 'instance-1', status: 'submitted', duplicate: false, localAuditPending: false })
    expect(await screen.findByText('已提交飞书审批，工作台已清空。可在“审批进展”查看后续状态。')).toBeInTheDocument()
    expect(document.querySelector(`[data-toast-id="${toastId}"]`)).toHaveTextContent('已提交飞书审批，工作台已清空。可在“审批进展”查看后续状态。')
    expect(screen.queryByText('飞书提交信息已加载，请完成提交前核对。')).not.toBeInTheDocument()
    expect(document.querySelector('.workbench-success')).not.toBeInTheDocument()
  })

  it('submits through the fixed Guanghui workflow with its workflow fields and without a workflow selector', async () => {
    const guanghuiBatch = { ...batch, feishu_target_connection_id: 'guanghui', feishu_target_approval_code: 'approval-guanghui' }
    const guanghuiPreview = {
      batchId: guanghuiBatch.id,
      batchUpdatedAt: guanghuiBatch.updated_at,
      connectionId: 'guanghui',
      connectionName: '广荟食品',
      connectionRevision: 2,
      reimbursementPerson: 'Operator',
      totalAmountCents: 4800,
      invoiceCount: 1,
      summary: '报销人：Operator',
      details: [{ category: '交通费', reimbursementType: '市内交通', amountCents: 4800, invoiceCount: 1 }],
      submitMode: 'review' as const,
      accountOptionId: 'bank-option',
      accountBindingKey: 'account-v1',
      workflowFields: [
        { widgetId: 'business-type', selectionKey: 'business-type', name: '业务类型', type: 'radioV2' as const, required: false, placement: 'topLevel' as const, categories: [], options: [{ value: 'daily', label: '日常费用' }] },
        { widgetId: 'reimbursement-method', selectionKey: 'reimbursement-method', name: '报销方式', type: 'radioV2' as const, required: false, placement: 'topLevel' as const, categories: [], options: [{ value: 'personal', label: '个人报销' }] },
      ],
      feishuUserId: 'guanghui-operator',
      feishuUserName: '广荟操作员',
      attachments: ['报销明细.xlsx'],
      itineraryAttachments: [],
      connectFields: [],
      pdfExportSettings: { separator: '/', fields: ['sequence' as const, 'filename' as const, 'category' as const, 'amount' as const] },
      pdfExportSettingsRevision: 'pdf-v1',
      exportDate: '2026-07-25',
    }
    setTargets({
      connections: [{ id: 'guanghui', name: '广荟食品', enabled: true, submitMode: 'review' }],
      identities: [{ connectionId: 'guanghui', authUserId: 'user-1' }], defaultConnectionId: 'guanghui',
    })
    api.fetchBatches.mockResolvedValue({ batches: [guanghuiBatch] })
    api.previewFeishuSubmission.mockResolvedValue(guanghuiPreview)
    api.submitFeishuApproval.mockResolvedValue({ instanceCode: 'instance-override', status: 'submitted', duplicate: false, localAuditPending: false })
    renderLoaded({ batch: guanghuiBatch, items: [autoItem], exceptions: [] }, { activeBatchId: guanghuiBatch.id })

    await waitFor(() => expect(screen.getByRole('button', { name: '核对并提交飞书报销' })).toBeEnabled())
    expect(screen.queryByRole('combobox', { name: '选择报销审批流程' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '核对并提交飞书报销' }))
    await waitFor(() => expect(api.previewFeishuSubmission).toHaveBeenLastCalledWith(guanghuiBatch.id, 'guanghui'))
    expect(await screen.findByRole('heading', { name: '流程信息与发票核对' })).toBeInTheDocument()
    expect(screen.getByText('广荟操作员')).toBeInTheDocument()
    expect(screen.queryByText('所属公司')).not.toBeInTheDocument()
    expect(screen.getByText('业务类型')).toBeInTheDocument()
    expect(screen.getByText('报销方式')).toBeInTheDocument()
    expect(screen.getByLabelText('报销事由补充（选填）')).toHaveValue('')
    loadReviewPreview()
    fireEvent.click(screen.getByRole('button', { name: '确认本张无误' }))
    fireEvent.click(screen.getByRole('button', { name: '提交至「费用报销」' }))

    await waitFor(() => expect(api.submitFeishuApproval).toHaveBeenCalledWith(guanghuiBatch.id, {
      ...guanghuiPreview,
      connectionId: 'guanghui',
      reviewedItemIds: [autoItem.id],
      workflowValues: {},
    }))
  })

  it('backfills saved personal workflow defaults on preview and lets the user update them from the review modal', async () => {
    const guanghuiBatch = { ...batch, feishu_target_connection_id: 'guanghui', feishu_target_approval_code: 'approval-guanghui' }
    const guanghuiPreview = {
      batchId: guanghuiBatch.id,
      batchUpdatedAt: guanghuiBatch.updated_at,
      connectionId: 'guanghui',
      connectionName: '广荟食品',
      connectionRevision: 2,
      reimbursementPerson: 'Operator',
      totalAmountCents: 4800,
      invoiceCount: 1,
      summary: '报销人：Operator',
      details: [{ category: '交通费', reimbursementType: '市内交通', amountCents: 4800, invoiceCount: 1 }],
      submitMode: 'review' as const,
      accountOptionId: 'bank-option',
      accountBindingKey: 'account-v1',
      workflowFields: [
        { widgetId: 'business-type', selectionKey: 'business-type', name: '业务类型', type: 'radioV2' as const, required: true, placement: 'topLevel' as const, categories: [], options: [{ value: 'daily', label: '日常费用' }, { value: 'project', label: '项目费用' }] },
        { widgetId: 'reimbursement-method', selectionKey: 'reimbursement-method', name: '报销方式', type: 'radioV2' as const, required: true, placement: 'topLevel' as const, categories: [], options: [{ value: 'personal', label: '个人报销' }] },
      ],
      defaultWorkflowValues: { 'business-type': 'daily' },
      feishuUserId: 'guanghui-operator',
      feishuUserName: '广荟操作员',
      attachments: ['报销明细.xlsx'],
      itineraryAttachments: [],
      connectFields: [],
      pdfExportSettings: { separator: '/', fields: ['sequence' as const, 'filename' as const, 'category' as const, 'amount' as const] },
      pdfExportSettingsRevision: 'pdf-v1',
      exportDate: '2026-07-25',
    }
    setTargets({
      connections: [{ id: 'guanghui', name: '广荟食品', enabled: true, submitMode: 'review' }],
      identities: [{ connectionId: 'guanghui', authUserId: 'user-1' }], defaultConnectionId: 'guanghui',
    })
    api.fetchBatches.mockResolvedValue({ batches: [guanghuiBatch] })
    api.previewFeishuSubmission.mockResolvedValue(guanghuiPreview)
    api.saveFeishuWorkflowDefaults.mockResolvedValue({
      setting: {
        connectionId: 'guanghui',
        connectionName: '广荟食品',
        companyOptionId: '',
        workflowValues: { 'business-type': 'project', 'reimbursement-method': 'personal' },
        updatedAt: '2026-07-25T10:00:00.000Z',
      },
    })
    api.submitFeishuApproval.mockResolvedValue({ instanceCode: 'instance-defaults', status: 'submitted', duplicate: false, localAuditPending: false })
    renderLoaded({ batch: guanghuiBatch, items: [autoItem], exceptions: [] }, { activeBatchId: guanghuiBatch.id })

    await waitFor(() => expect(screen.getByRole('button', { name: '核对并提交飞书报销' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: '核对并提交飞书报销' }))
    expect(await screen.findByRole('heading', { name: '流程信息与发票核对' })).toBeInTheDocument()

    // Backfilled default value is already selected in the review modal
    expect(screen.getByLabelText(/业务类型/)).toHaveTextContent('日常费用')

    // Open quick settings modal from the right of「广荟食品审批信息」
    fireEvent.click(screen.getByRole('button', { name: '设置广荟食品默认审批信息' }))
    const defaultsDialog = await screen.findByRole('dialog', { name: '广荟食品默认审批信息' })
    selectChoice(within(defaultsDialog).getByLabelText('业务类型'), 'project')
    selectChoice(within(defaultsDialog).getByLabelText('报销方式'), 'personal')
    fireEvent.click(within(defaultsDialog).getByRole('button', { name: '保存默认设置' }))

    await waitFor(() => expect(api.saveFeishuWorkflowDefaults).toHaveBeenCalledWith({
      connectionId: 'guanghui',
      companyOptionId: '',
      workflowValues: { 'business-type': 'project', 'reimbursement-method': 'personal' },
    }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '广荟食品默认审批信息' })).not.toBeInTheDocument())

    loadReviewPreview()
    fireEvent.click(screen.getByRole('button', { name: '确认本张无误' }))
    fireEvent.click(screen.getByRole('button', { name: '提交至「费用报销」' }))

    await waitFor(() => expect(api.submitFeishuApproval).toHaveBeenCalledWith(guanghuiBatch.id, expect.objectContaining({
      connectionId: 'guanghui',
      reviewedItemIds: [autoItem.id],
      workflowValues: { 'business-type': 'project', 'reimbursement-method': 'personal' },
    })))
  })

  it('hides stale workflow fields when the returned Feishu preview does not match the batch connection', async () => {
    const stalePreview = {
      batchId: batch.id,
      batchUpdatedAt: batch.updated_at,
      connectionId: 'stale-other',
      connectionName: '旧主体',
      connectionRevision: 2,
      reimbursementPerson: 'Operator',
      totalAmountCents: 4800,
      invoiceCount: 1,
      summary: '报销人：Operator',
      details: [],
      submitMode: 'review' as const,
      accountOptionId: 'bank-option',
      accountBindingKey: 'account-v1',
      companyField: {
        widgetId: 'company',
        name: '所属公司',
        required: true,
        options: [{ value: 'shanghai', label: '上海实创食品科技有限公司' }],
      },
      feishuUserId: 'feishu-operator',
      feishuUserName: '飞书操作员',
      attachments: ['报销明细.xlsx'],
      itineraryAttachments: [],
      connectFields: [],
    }
    api.previewFeishuSubmission.mockResolvedValue(stalePreview)
    renderLoaded({ batch, items: [autoItem], exceptions: [] })
    await uploadFile()

    await waitFor(() => expect(screen.getByRole('button', { name: '核对并提交飞书报销' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: '核对并提交飞书报销' }))

    expect(await screen.findByText('飞书主体已变化，请重新加载提交信息。')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '流程信息与发票核对' })).toBeInTheDocument()
    expect(within(screen.getByRole('dialog')).queryByRole('combobox', { name: '选择报销审批流程' })).not.toBeInTheDocument()
    expect(screen.queryByText('提交至：旧主体')).not.toBeInTheDocument()
    expect(screen.queryByText('所属公司')).not.toBeInTheDocument()
  })

  it('shows the actionable backend error when the Feishu preview fails', async () => {
    api.previewFeishuSubmission.mockRejectedValue(new Error('尚未同步飞书原生收款账户。请填写本人已通过的费用报销审批编号完成同步。'))
    renderLoaded({ batch, items: [autoItem], exceptions: [] })
    await uploadFile()

    await waitFor(() => expect(screen.getByRole('button', { name: '核对并提交飞书报销' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: '核对并提交飞书报销' }))

    expect(await screen.findByText('尚未同步飞书原生收款账户。请填写本人已通过的费用报销审批编号完成同步。')).toBeInTheDocument()
    expect(screen.queryByText('加载所选飞书主体的提交信息失败')).not.toBeInTheDocument()
  })

  it('shows an OpenAPI submission failure without claiming success', async () => {
    const preview = { batchId: batch.id, batchUpdatedAt: batch.updated_at, connectionId: 'primary', connectionName: '主飞书', connectionRevision: 2, reimbursementPerson: 'Operator', totalAmountCents: 4800, invoiceCount: 1, summary: '报销人：Operator', details: [{ category: '交通费', reimbursementType: '交通费', amountCents: 4800, invoiceCount: 1 }], submitMode: 'review', accountOptionId: 'bank-option', accountBindingKey: 'account-v1', feishuUserId: 'feishu-operator', feishuUserName: '飞书操作员', attachments: ['报销明细.xlsx', '报销附件.pdf'], connectFields: [] }
    api.previewFeishuSubmission.mockResolvedValue(preview)
    let rejectSubmission!: (reason?: unknown) => void
    api.submitFeishuApproval.mockImplementation(() => new Promise((_resolve, reject) => { rejectSubmission = reject }))
    renderLoaded({ batch, items: [autoItem], exceptions: [] })
    await uploadFile()

    await waitFor(() => expect(screen.getByRole('button', { name: '核对并提交飞书报销' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: '核对并提交飞书报销' }))
    expect(await screen.findByRole('heading', { name: '流程信息与发票核对' })).toBeInTheDocument()
    loadReviewPreview()
    fireEvent.click(screen.getByRole('button', { name: '确认本张无误' }))
    fireEvent.click(screen.getByRole('button', { name: '提交至「费用报销」' }))
    const loadingToast = await screen.findByText('正在提交飞书审批…')
    const toastId = loadingToast.closest<HTMLElement>('[data-toast-id]')?.dataset.toastId
    expect(toastId).toBeTruthy()
    rejectSubmission(new Error('飞书附件上传超时，请稍后重试'))
    const dialog = screen.getByRole('heading', { name: '流程信息与发票核对' }).closest<HTMLElement>('[role="dialog"]')!
    const persistentFailure = await within(dialog).findByRole('alert')
    expect(persistentFailure).toHaveTextContent('飞书附件上传超时，请稍后重试')
    const failureToast = document.querySelector<HTMLElement>(`[data-toast-id="${toastId}"]`)
    expect(failureToast).toHaveTextContent('飞书附件上传超时，请稍后重试')
    expect(failureToast).toHaveClass('trada-toast')
    expect(failureToast).toHaveAttribute('role', 'alert')
    expect(screen.getByRole('heading', { name: '流程信息与发票核对' })).toBeInTheDocument()
    expect(screen.queryByText(/已提交飞书审批/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '核对回执' })).not.toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: '关闭提示' }))
    expect(screen.getByRole('button', { name: '提交至「费用报销」' })).toBeEnabled()
  })

  it('restores an unknown submission locked and reconciles without creating another approval', async () => {
    const unknownBatch = { ...batch, status: 'submit_unknown' }
    api.fetchBatches.mockResolvedValue({ batches: [{ ...unknownBatch, item_count: 1 }] })
    const onActiveBatchChange = vi.fn()
    renderLoaded({ batch: unknownBatch, items: [autoItem], exceptions: [] }, { activeBatchId: batch.id, onActiveBatchChange })
    const check = await screen.findByRole('button', { name: '核对回执' })
    expect(screen.getByRole('toolbar', { name: '报销批次切换' })).toHaveClass('workbench-batch-tabs--locked')
    expect(screen.getByRole('button', { name: '发票上传区' })).toHaveAttribute('aria-disabled', 'true')
    expect(screen.queryByRole('button', { name: '核对并提交飞书报销' })).not.toBeInTheDocument()
    openDetail(autoItem.original_filename)
    expect(screen.getByLabelText('金额（元）*')).toBeDisabled()
    expect(screen.getByRole('button', { name: `删除文件：${autoItem.original_filename}` })).toBeDisabled()
    let finishCheck!: (value: { status: string; instanceCode: string; duplicate: boolean }) => void
    api.reconcileFeishuSubmission.mockImplementationOnce(() => new Promise((resolve) => { finishCheck = resolve }))
    fireEvent.click(check)
    fireEvent.click(check)
    expect(api.reconcileFeishuSubmission).toHaveBeenCalledTimes(1)
    finishCheck({ status: 'unknown', instanceCode: '', duplicate: true })
    expect(await screen.findByText('暂未查到审批回执，当前批次仍锁定。请稍后再次核对。')).toBeInTheDocument()
    api.reconcileFeishuSubmission.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    fireEvent.click(screen.getByRole('button', { name: '核对回执' }))
    expect(await screen.findByText('未能核对审批回执，请检查网络后重试。当前批次仍锁定。')).toBeInTheDocument()
    expect(screen.getByRole('toolbar', { name: '报销批次切换' })).toHaveClass('workbench-batch-tabs--locked')
    api.reconcileFeishuSubmission.mockResolvedValueOnce({ status: 'submitted', instanceCode: 'same-instance', duplicate: true })
    fireEvent.click(screen.getByRole('button', { name: '核对回执' }))
    await waitFor(() => expect(onActiveBatchChange).toHaveBeenCalledWith(null))
    expect(api.reconcileFeishuSubmission).toHaveBeenLastCalledWith(batch.id)
    expect(api.submitFeishuApproval).not.toHaveBeenCalled()
    expect(api.previewFeishuSubmission).not.toHaveBeenCalled()
  })

  it('checks a returned revision receipt through reconciliation without resubmitting', async () => {
    const revisionBatch = { ...batch, status: 'resubmit_unknown', feishuRevision: { sourceSubmissionId: 'original', connectionId: 'original-connection', serialNumber: 'SYNTHETIC', returnReason: '' } }
    api.fetchBatches.mockResolvedValue({ batches: [{ ...revisionBatch, item_count: 1 }] })
    renderLoaded({ batch: revisionBatch, items: [autoItem], exceptions: [] }, { activeBatchId: batch.id })
    api.reconcileFeishuSubmission.mockResolvedValueOnce({ status: 'submitted', instanceCode: 'original-instance', duplicate: true })
    fireEvent.click(await screen.findByRole('button', { name: '核对回执' }))
    expect(await screen.findByText('已重新提交原飞书审批，工作台已清空。可在“审批进展”查看后续状态。')).toBeInTheDocument()
    expect(api.reconcileFeishuSubmission).toHaveBeenCalledWith(batch.id)
    expect(api.submitFeishuApproval).not.toHaveBeenCalled()
    expect(api.previewFeishuSubmission).not.toHaveBeenCalled()
  })

  it('keeps the batch locked when both submission and authoritative refresh disconnect', async () => {
    api.previewFeishuSubmission.mockResolvedValue({ batchId: batch.id, batchUpdatedAt: batch.updated_at, connectionId: 'primary', connectionName: '主飞书', connectionRevision: 2, totalAmountCents: 4800, invoiceCount: 1, details: [], connectFields: [], attachments: [] })
    renderLoaded({ batch, items: [autoItem], exceptions: [] })
    await uploadFile()
    await waitFor(() => expect(screen.getByRole('button', { name: '核对并提交飞书报销' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: '核对并提交飞书报销' }))
    await screen.findByRole('heading', { name: '流程信息与发票核对' })
    loadReviewPreview()
    fireEvent.click(screen.getByRole('button', { name: '确认本张无误' }))
    api.submitFeishuApproval.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    api.fetchBatch.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    fireEvent.click(screen.getByRole('button', { name: '提交至「费用报销」' }))
    await screen.findByRole('button', { name: '核对回执' })
    expect(screen.getByRole('toolbar', { name: '报销批次切换' })).toHaveClass('workbench-batch-tabs--locked')
    expect(screen.queryByText('Failed to fetch')).not.toBeInTheDocument()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    expect(api.submitFeishuApproval).toHaveBeenCalledTimes(1)
  })

  it('requires visual review even when the Feishu connection is in automatic mode', async () => {
    const preview = { batchId: batch.id, batchUpdatedAt: batch.updated_at, connectionId: 'primary', connectionName: '主飞书', connectionRevision: 3, reimbursementPerson: 'Operator', totalAmountCents: 4800, invoiceCount: 1, summary: '报销人：Operator', details: [{ category: '交通费', reimbursementType: '市内交通', amountCents: 4800, invoiceCount: 1 }], submitMode: 'automatic', accountOptionId: 'bank-option', accountBindingKey: 'account-v1', feishuUserId: 'feishu-operator', feishuUserName: '飞书操作员', attachments: ['报销明细.xlsx', '报销附件.pdf'], connectFields: [] }
    api.previewFeishuSubmission.mockResolvedValue(preview)
    api.submitFeishuApproval.mockResolvedValue({ instanceCode: 'instance-auto', status: 'submitted', duplicate: false, localAuditPending: false })
    renderLoaded({ batch, items: [autoItem], exceptions: [] })
    await uploadFile()

    await waitFor(() => expect(screen.getByRole('button', { name: '核对并提交飞书报销' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: '核对并提交飞书报销' }))
    expect(await screen.findByRole('heading', { name: '流程信息与发票核对' })).toBeInTheDocument()
    expect(api.submitFeishuApproval).not.toHaveBeenCalled()
    loadReviewPreview()
    fireEvent.click(screen.getByRole('button', { name: '确认本张无误' }))
    fireEvent.click(screen.getByRole('button', { name: '提交至「费用报销」' }))
    await waitFor(() => expect(api.submitFeishuApproval).toHaveBeenCalledWith(batch.id, { ...preview, connectionId: 'primary', reviewedItemIds: [autoItem.id] }))
    expect(await screen.findByText('已提交飞书审批，工作台已清空。可在“审批进展”查看后续状态。')).toBeInTheDocument()
  })

  it('keeps a returned approval revision editable and resubmits it through its original Feishu connection', async () => {
    const revisionBatch: Batch = { ...batch, id: 'revision-batch', feishu_target_approval_code: 'approval-original-connection', feishuRevision: { sourceSubmissionId: 'submission-1', connectionId: 'original-connection', serialNumber: '202601010001', returnReason: '请拆分招待费' } }
    const revisionItem = { ...autoItem, batch_id: revisionBatch.id }
    const preview = { batchId: revisionBatch.id, batchUpdatedAt: revisionBatch.updated_at, connectionId: 'original-connection', connectionName: '原飞书主体', connectionRevision: 2, reimbursementPerson: 'Operator', totalAmountCents: 4800, invoiceCount: 1, summary: '报销人：Operator', details: [], submitMode: 'review' as const, accountOptionId: 'bank-option', accountBindingKey: 'account-v1', feishuUserId: 'feishu-operator', feishuUserName: '飞书操作员', attachments: ['报销明细.xlsx'], itineraryAttachments: [], connectFields: [], pdfExportSettings: { separator: '/', fields: ['sequence', 'filename', 'category', 'amount'] as const }, pdfExportSettingsRevision: 'pdf-v1', exportDate: '2026-08-01' }
    setTargets({ connections: [{ id: 'original-connection', name: '原飞书主体', enabled: true }], identities: [{ connectionId: 'original-connection' }], defaultConnectionId: 'primary' })
    api.fetchBatches.mockResolvedValue({ batches: [revisionBatch] })
    api.fetchBatch.mockResolvedValue({ batch: revisionBatch, items: [revisionItem], exceptions: [] })
    api.previewFeishuSubmission.mockResolvedValue(preview)
    api.submitFeishuApproval.mockResolvedValue({ instanceCode: 'instance-revision', status: 'submitted', duplicate: false, localAuditPending: false })
    render(<ToastProvider eventName={EXPENSES_TOAST_EVENT}><Workbench activeBatchId={revisionBatch.id} categories={['交通费', '招待费']} /></ToastProvider>)

    await screen.findByRole('button', { name: '重新提交原飞书审批' })
    expect(document.querySelector('.workbench-revision-banner')).toHaveTextContent('请拆分招待费')
    await waitFor(() => expect(screen.getByRole('button', { name: '重新提交原飞书审批' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: '重新提交原飞书审批' }))
    expect(await screen.findByRole('heading', { name: '重新提交：流程信息与发票核对' })).toBeInTheDocument()
    expect(api.previewFeishuSubmission).toHaveBeenCalledWith(revisionBatch.id, 'original-connection')
    expect(api.fetchFeishuStatus).not.toHaveBeenCalled()
    expect(screen.queryByRole('combobox', { name: '选择报销审批流程' })).not.toBeInTheDocument()
    expect(api.updateBatchFeishuTarget).not.toHaveBeenCalled()
    expect(screen.getAllByRole('status').some((element) => /沿原审批重新提交.*审批连接和审批流程保持不变。/.test(element.textContent ?? ''))).toBe(true)
    expect(screen.queryByRole('combobox', { name: '选择飞书组织' })).not.toBeInTheDocument()
    loadReviewPreview()
    fireEvent.click(screen.getByRole('button', { name: '确认本张无误' }))
    fireEvent.click(screen.getByRole('button', { name: '确认并重新提交原审批' }))
    await waitFor(() => expect(api.submitFeishuApproval).toHaveBeenCalledWith(revisionBatch.id, { ...preview, connectionId: 'original-connection', reviewedItemIds: [revisionItem.id] }))
    expect(await screen.findByText('已重新提交原飞书审批，工作台已清空。可在“审批进展”查看后续状态。')).toBeInTheDocument()
  })

  it('selects the newest reusable Feishu connect choice and unlocks submission in automatic mode', async () => {
    const preview = {
      batchId: batch.id,
      batchUpdatedAt: batch.updated_at,
      connectionId: 'primary',
      connectionName: '主飞书',
      connectionRevision: 4,
      reimbursementPerson: 'Operator',
      totalAmountCents: 4800,
      invoiceCount: 1,
      summary: '报销人：Operator',
      details: [{ category: '交通费', reimbursementType: '市内交通', amountCents: 4800, invoiceCount: 1 }],
      submitMode: 'automatic',
      accountOptionId: 'bank-option',
      accountBindingKey: 'account-v1',
      feishuUserId: 'feishu-operator',
      feishuUserName: '飞书操作员',
      attachments: ['报销明细.xlsx', '报销附件.pdf'],
      connectFields: [
        { widgetId: 'travel-connect', selectionKey: 'travel-connect', name: '差旅费 → 出差申请', required: true, placement: 'detailRow', categories: ['差旅费'], options: [{ instanceCode: 'travel-newest', approvalCode: 'travel-approval', approvalName: '出差申请', title: '广州出差', serialId: '202607240004', status: 'approved', startTime: '1784937600000', endTime: '' }, { instanceCode: 'travel-older', approvalCode: 'travel-approval', approvalName: '出差申请', title: '流程测试', serialId: '202607230006', status: 'approved', startTime: '1784851200000', endTime: '' }] },
        { widgetId: 'activity-connect', selectionKey: 'activity-connect', name: '团建费 → 活动经费申请', required: true, placement: 'detailRow', categories: ['团建费'], options: [{ instanceCode: 'activity-newest', approvalCode: 'activity-approval', approvalName: '活动经费申请', title: '团建', serialId: '202607240005', status: 'approved', startTime: '1784937600000', endTime: '' }, { instanceCode: 'activity-older', approvalCode: 'activity-approval', approvalName: '活动经费申请', title: '旧团建', serialId: '202607240002', status: 'approved', startTime: '1784851200000', endTime: '' }] },
      ],
    }
    api.previewFeishuSubmission.mockResolvedValue(preview)
    api.submitFeishuApproval.mockResolvedValue({ instanceCode: 'instance-connect', status: 'submitted', duplicate: false, localAuditPending: false })
    renderLoaded({ batch, items: [autoItem], exceptions: [] })
    await uploadFile()

    await waitFor(() => expect(screen.getByRole('button', { name: '核对并提交飞书报销' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: '核对并提交飞书报销' }))
    expect(await screen.findByRole('heading', { name: '流程信息与发票核对' })).toBeInTheDocument()
    loadReviewPreview()
    fireEvent.click(screen.getByRole('button', { name: '确认本张无误' }))
    expect(screen.getByRole('button', { name: '提交至「费用报销」' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: '选择每项最新一条' }))
    const submit = screen.getByRole('button', { name: '提交至「费用报销」' })
    expect(submit).toBeEnabled()
    fireEvent.click(submit)
    await waitFor(() => expect(api.submitFeishuApproval).toHaveBeenCalledWith(batch.id, { ...preview, connectionId: 'primary', connectSelections: { 'travel-connect': 'travel-newest', 'activity-connect': 'activity-newest' }, reviewedItemIds: [autoItem.id] }))
  })

  it('shows activity details and submits one approval selection for every expense category', async () => {
    const preview = {
      batchId: batch.id,
      batchUpdatedAt: batch.updated_at,
      connectionId: 'primary',
      connectionName: '主飞书',
      connectionRevision: 6,
      reimbursementPerson: 'Operator',
      totalAmountCents: 60_000,
      invoiceCount: 3,
      summary: '报销人：Operator',
      details: [
        { category: '差旅费', reimbursementType: '差旅费', amountCents: 10_000, invoiceCount: 1 },
        { category: '招待费', reimbursementType: '招待费', amountCents: 20_000, invoiceCount: 1 },
        { category: '团建费', reimbursementType: '团建费', amountCents: 30_000, invoiceCount: 1 },
      ],
      submitMode: 'review',
      accountOptionId: 'bank-option',
      accountBindingKey: 'account-v1',
      feishuUserId: 'feishu-operator',
      feishuUserName: '飞书操作员',
      attachments: ['报销明细.xlsx', '报销附件.pdf'],
      connectFields: [
        { widgetId: 'travel-connect', selectionKey: 'travel-connect:travel-option', name: '差旅费 → 出差申请', required: true, placement: 'detailRow', categories: ['差旅费'], options: [{ instanceCode: 'travel-instance', approvalCode: 'travel-approval', approvalName: '出差申请', title: '上海出差', serialId: '202607230001', status: 'approved', startTime: '1784764800000', endTime: '', travelReason: '客户项目现场沟通', travelItinerary: '上海、深圳、2026-07-25' }] },
        { widgetId: 'activity-connect', selectionKey: 'activity-connect:entertainment-option', name: '招待费 → 活动经费申请', required: true, placement: 'detailRow', categories: ['招待费'], options: [{ instanceCode: 'entertainment-instance', approvalCode: 'activity-approval', approvalName: '活动经费申请', title: '', serialId: '202607230002', status: 'approved', startTime: '1784851200000', endTime: '', activityType: '招待费', activityDescription: '客户晚宴' }], loadWarning: '有 1 条活动经费申请暂时无法读取，已隐藏；请稍后重新打开本窗口。' },
        { widgetId: 'activity-connect', selectionKey: 'activity-connect:team-building-option', name: '团建费 → 活动经费申请', required: true, placement: 'detailRow', categories: ['团建费'], options: [{ instanceCode: 'team-building-instance', approvalCode: 'activity-approval', approvalName: '活动经费申请', title: '', serialId: '202607230003', status: 'approved', startTime: '1784937600000', endTime: '', activityType: '团建费', activityDescription: '研发团队拓展' }] },
      ],
    }
    api.previewFeishuSubmission.mockResolvedValue(preview)
    api.submitFeishuApproval.mockResolvedValue({ instanceCode: 'instance-mixed', status: 'submitted', duplicate: false, localAuditPending: false })
    renderLoaded({ batch, items: [autoItem], exceptions: [] })
    await uploadFile()

    await waitFor(() => expect(screen.getByRole('button', { name: '核对并提交飞书报销' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: '核对并提交飞书报销' }))
    expect(await screen.findByRole('heading', { name: '流程信息与发票核对' })).toBeInTheDocument()
    const travelSelect = screen.getByRole('combobox', { name: '选择差旅费 → 出差申请' })
    fireEvent.click(travelSelect)
    expect(screen.getByRole('option', { name: /出差申请，出差事由：客户项目现场沟通，出差行程：上海、深圳、2026-07-25/u })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('option', { name: /出差事由：客户项目现场沟通/u }))
    const entertainmentSelect = screen.getByRole('combobox', { name: '选择招待费 → 活动经费申请' })
    fireEvent.click(entertainmentSelect)
    expect(screen.getByRole('option', { name: /活动经费类型：招待费，活动说明：客户晚宴/u })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('option', { name: /活动经费类型：招待费/u }))
    const teamBuildingSelect = screen.getByRole('combobox', { name: '选择团建费 → 活动经费申请' })
    fireEvent.click(teamBuildingSelect)
    expect(screen.getByRole('option', { name: /活动经费类型：团建费，活动说明：研发团队拓展/u })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('option', { name: /活动经费类型：团建费/u }))
    expect(screen.getByText(/有 1 条活动经费申请暂时无法读取，已隐藏；请稍后重新打开本窗口。/)).toBeInTheDocument()

    loadReviewPreview()
    fireEvent.click(screen.getByRole('button', { name: '确认本张无误' }))
    fireEvent.click(screen.getByRole('button', { name: '提交至「费用报销」' }))

    await waitFor(() => expect(api.submitFeishuApproval).toHaveBeenCalledWith(batch.id, {
      ...preview,
      connectionId: 'primary',
      connectSelections: {
        'travel-connect:travel-option': 'travel-instance',
        'activity-connect:entertainment-option': 'entertainment-instance',
        'activity-connect:team-building-option': 'team-building-instance',
      },
      reviewedItemIds: [autoItem.id],
    }))
  })

  it('blocks automatic submission when a required connect has no approved candidates', async () => {
    const preview = { batchId: batch.id, batchUpdatedAt: batch.updated_at, connectionId: 'primary', connectionName: '主飞书', connectionRevision: 5, reimbursementPerson: 'Operator', totalAmountCents: 4800, invoiceCount: 1, summary: '报销人：Operator', details: [{ category: '差旅费', reimbursementType: '差旅费', amountCents: 4800, invoiceCount: 1 }], submitMode: 'automatic', accountOptionId: 'bank-option', accountBindingKey: 'account-v1', feishuUserId: 'feishu-operator', feishuUserName: '飞书操作员', attachments: ['报销明细.xlsx', '报销附件.pdf'], connectFields: [{ widgetId: 'travel-connect', selectionKey: 'travel-connect:travel-option', name: '出差申请', required: true, placement: 'detailRow', categories: ['差旅费'], options: [] }] }
    api.previewFeishuSubmission.mockResolvedValue(preview)
    renderLoaded({ batch, items: [autoItem], exceptions: [] })
    await uploadFile()

    await waitFor(() => expect(screen.getByRole('button', { name: '核对并提交飞书报销' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: '核对并提交飞书报销' }))

    expect(await screen.findByRole('heading', { name: '流程信息与发票核对' })).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: '选择出差申请' })).toHaveTextContent('暂无已通过的出差申请')
    expect(screen.getByText(/请先在飞书提交并通过对应审批/)).toBeInTheDocument()
    loadReviewPreview()
    fireEvent.click(screen.getByRole('button', { name: '确认本张无误' }))
    expect(screen.getByRole('button', { name: '提交至「费用报销」' })).toBeDisabled()
    expect(api.submitFeishuApproval).not.toHaveBeenCalled()
  })
})
