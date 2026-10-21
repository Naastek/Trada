import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { closestCenter, type CollisionDetection } from '@dnd-kit/core'
import type { ComponentProps } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ToastProvider } from '@trada/ui/toast'
import { Workbench } from './Workbench'
import { applyReclassificationResponse, dragSelectionItems, persistBatchItemReclassification, pointerFirstCollisionDetection } from './workbenchMove'
import type { Batch, BatchItem, Exception } from '../api/client'
import { selectChoice } from '../testChoice'
import { EXPENSES_TOAST_EVENT } from './toastEvents'

const api = vi.hoisted(() => ({ batchAttachmentFileUrl: vi.fn(() => '/itinerary.pdf'), batchItemFileUrl: vi.fn(() => '/preview.pdf'), batchItemReadablePreviewUrl: vi.fn(() => '/readable-preview.png'), createBatch: vi.fn(), deleteBatch: vi.fn(), deleteBatchAttachment: vi.fn(), deleteBatchItem: vi.fn(), downloadBatchExport: vi.fn(), fetchBatch: vi.fn(), fetchBatches: vi.fn(), fetchFeishuStatus: vi.fn(), fetchReceiptAccountSetting: vi.fn(), isRuleWritePartialFailure: vi.fn((value: unknown) => typeof value === 'object' && value !== null && 'status' in value && value.status === 503), previewFeishuSubmission: vi.fn(), reconcileFeishuSubmission: vi.fn(), recognizeMissingBatchItems: vi.fn(), reclassifyItem: vi.fn(), reclassifyItems: vi.fn(), reorderItems: vi.fn(), rerecognizeBatchItem: vi.fn(), resolveException: vi.fn(), saveReceiptAccountSetting: vi.fn(), submitFeishuApproval: vi.fn(), updateBatchItem: vi.fn(), uploadBatchAttachments: vi.fn(), uploadBatchItems: vi.fn() }))
vi.mock('../api/client', () => api)

const batch: Batch = { id: 'batch-1', owner_auth_user_id: 'user-1', title: '', status: 'draft', pdf_corner_config: { top_left: 'sequence', top_right: 'reimbursement_person', bottom_left: 'category', bottom_right: 'amount' }, created_at: '2026-07-13T00:00:00.000Z', updated_at: '2026-07-13T00:00:00.000Z' }
const autoItem: BatchItem = { id: 'item-auto', batch_id: batch.id, kind: 'invoice', original_filename: '交通发票.pdf', media_type: 'image/jpeg', recognition_method: 'ocr', requires_manual_review: true, extracted_text_excerpt: '出租车', classification_category: '交通费', classification_status: 'auto', amount_cents: 4800, amount_verification_status: 'verified', information_confirmed: true, note: '', paired_item_id: null, sort_order: 0, created_at: batch.created_at, updated_at: batch.updated_at }
const exceptionItem: BatchItem = { id: 'item-exception', batch_id: batch.id, kind: 'invoice', original_filename: '未知发票.pdf', media_type: 'image/jpeg', recognition_method: 'ocr', requires_manual_review: true, extracted_text_excerpt: '待确认', classification_category: '待人工确认', classification_status: 'exception', amount_cents: null, amount_verification_status: 'missing', information_confirmed: true, note: '', paired_item_id: null, sort_order: 1, created_at: batch.created_at, updated_at: batch.updated_at }
const itinerary: BatchItem = { id: 'item-itinerary', batch_id: batch.id, kind: 'itinerary', original_filename: '行程单.pdf', media_type: 'application/pdf', recognition_method: 'pdf_text', requires_manual_review: false, extracted_text_excerpt: '', classification_category: '交通费', classification_status: 'confirmed', amount_cents: null, amount_verification_status: 'missing', information_confirmed: true, note: '', paired_item_id: autoItem.id, sort_order: 2, created_at: batch.created_at, updated_at: batch.updated_at }
const exception: Exception = { id: 'exception-1', batch_id: batch.id, batch_item_id: exceptionItem.id, reason: '无法确定分类', candidates: ['交通费'], matched_keywords: ['出租车'], item_type_candidates: [{ key: '交通服务', default_category: '交通费' }], status: 'open', resolved_category: null, resolved_by: null, resolved_at: null, created_at: batch.created_at }

function renderLoaded(payload = { batch, items: [autoItem, exceptionItem, itinerary], exceptions: [exception] }, props: Partial<ComponentProps<typeof Workbench>> = {}) {
  api.createBatch.mockResolvedValue({ batch })
  api.uploadBatchItems.mockResolvedValue({ items: payload.items, exceptions: payload.exceptions })
  api.fetchBatch.mockResolvedValue(payload)
  return render(<ToastProvider eventName={EXPENSES_TOAST_EVENT}><Workbench categories={['交通费', '办公费']} {...props} /></ToastProvider>)
}
function uploadInput() {
  const input = document.querySelector<HTMLInputElement>('.workbench-queue-import .file-input-native')
  if (!input) throw new Error('报销文件选择器不存在')
  return input
}
function uploadFrame() { return screen.getByRole('button', { name: '发票上传区' }) }
async function uploadFile() {
  const input = uploadInput()
  fireEvent.change(input, { target: { files: [new File(['invoice'], 'invoice.pdf', { type: 'application/pdf' })] } })
  fireEvent.click(screen.getByRole('button', { name: '创建批次并自动分类' }))
  await screen.findByText(/已添加 \d+ 个文件。/)
}
function loadReviewPreview() {
  fireEvent.load(screen.getByRole('img', { name: /发票预览：/ }))
}
function openDetail(filename: string) {
  const queue = screen.getByRole('complementary', { name: '上传队列' })
  fireEvent.click(within(queue).getByText(filename).closest('button')!)
}

describe('Workbench', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    api.fetchBatches.mockResolvedValue({ batches: [] })
    api.fetchFeishuStatus.mockResolvedValue({ connections: [{ id: 'primary', name: '主飞书', enabled: true, submitMode: 'review' }], identities: [{ connectionId: 'primary', authUserId: 'user-1', feishuUserId: 'feishu-operator', feishuUserName: '飞书操作员', accountOptionId: 'bank-option', updatedAt: 'now' }], defaultConnectionId: 'primary' })
    api.fetchReceiptAccountSetting.mockResolvedValue({ setting: { value: '户名：\n收款人账号：\n收款人账号开户行：', configured: false, updatedAt: '' } })
    api.saveReceiptAccountSetting.mockImplementation(async (value: string) => ({ setting: { value, configured: true, updatedAt: '2026-07-24T08:00:00.000Z' } }))
    vi.stubGlobal('URL', { createObjectURL: vi.fn(() => 'blob:workbench'), revokeObjectURL: vi.fn() })
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
  })
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

  it('chooses among bound organizations inside the submit dialog without saving a default', async () => {
    api.fetchFeishuStatus.mockResolvedValue({ connections: [{ id: 'north', name: '北区组织', enabled: true }, { id: 'south', name: '南区组织', enabled: true }, { id: 'disabled', name: '停用组织', enabled: false }, { id: 'unbound', name: '未绑定组织', enabled: true }], identities: [{ connectionId: 'north' }, { connectionId: 'south' }, { connectionId: 'disabled' }], defaultConnectionId: '' })
    renderLoaded({ batch, items: [autoItem], exceptions: [] })
    await uploadFile()
    expect(screen.queryByLabelText('飞书组织')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '提交飞书费用报销' }))
    const selector = await screen.findByRole('combobox', { name: '选择飞书组织' })
    expect(api.previewFeishuSubmission).not.toHaveBeenCalled()
    fireEvent.click(selector)
    expect(screen.getByRole('option', { name: '北区组织' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: '停用组织' })).not.toBeInTheDocument()
    expect(screen.queryByRole('option', { name: '未绑定组织' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('option', { name: '南区组织' }))
    await waitFor(() => expect(api.previewFeishuSubmission).toHaveBeenCalledWith(batch.id, 'south'))
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(api.submitFeishuApproval).not.toHaveBeenCalled()
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('discards a late organization status response after canceling the submit dialog', async () => {
    let resolve!: (value: unknown) => void
    api.fetchFeishuStatus.mockReturnValue(new Promise((done) => { resolve = done }))
    renderLoaded({ batch, items: [autoItem], exceptions: [] })
    await uploadFile()
    fireEvent.click(screen.getByRole('button', { name: '提交飞书费用报销' }))
    fireEvent.click(await screen.findByRole('button', { name: '取消' }))
    resolve({ connections: [{ id: 'primary', name: '主组织', enabled: true }], identities: [{ connectionId: 'primary' }], defaultConnectionId: 'primary' })
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument())
    expect(api.previewFeishuSubmission).not.toHaveBeenCalled()
    expect(api.submitFeishuApproval).not.toHaveBeenCalled()
  })

  it('creates a batch then uploads all selected files', async () => {
    renderLoaded()
    const queue = screen.getByRole('complementary', { name: '上传队列' })
    expect(within(queue).getByRole('button', { name: '发票上传区' })).toBeInTheDocument()
    for (const format of ['PDF', 'JPG', 'PNG']) expect(within(uploadFrame()).getByText(format)).toBeInTheDocument()
    expect(document.querySelectorAll('.workbench-queue-import .file-input-native')).toHaveLength(2)
    expect(document.querySelector('.workbench-import-panel')).not.toBeInTheDocument()
    await uploadFile()
    expect(api.createBatch).toHaveBeenCalledWith(expect.stringMatching(/^报销批次 \d{4}-\d{2}-\d{2} \d{2}:\d{2}$/))
    expect(api.uploadBatchItems).toHaveBeenCalledWith('batch-1', [expect.objectContaining({ name: 'invoice.pdf' })])
    expect(api.fetchBatch).toHaveBeenCalledWith('batch-1')
  })

  it('opens the receipt account settings from the workbench top-right and saves the three-line value', async () => {
    renderLoaded()

    fireEvent.click(screen.getByRole('button', { name: '收款账户设置' }))
    const field = await screen.findByLabelText('报销款收款账户')
    expect(field).toHaveValue('户名：\n收款人账号：\n收款人账号开户行：')

    const value = '户名：张三\n收款人账号：622200\n收款人账号开户行：中国工商银行'
    fireEvent.change(field, { target: { value } })
    fireEvent.click(screen.getByRole('button', { name: '保存设置' }))

    await waitFor(() => expect(api.saveReceiptAccountSetting).toHaveBeenCalledWith(value))
    expect(await screen.findByText('收款账户设置已保存，提交飞书审批时会自动填写。')).toBeInTheDocument()
  })

  it('keeps Feishu subject settings out of the workbench', async () => {
    renderLoaded()

    expect(await screen.findByRole('button', { name: '提交飞书费用报销' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '默认飞书设置' })).not.toBeInTheDocument()
  })

  it('places file export to the left of the top-right Feishu submission action', async () => {
    renderLoaded()

    const primaryActions = document.querySelector<HTMLElement>('.workbench-export-actions__primary')
    if (!primaryActions) throw new Error('工作台主操作区不存在')
    expect(within(primaryActions).getAllByRole('button').map((button) => button.getAttribute('aria-label'))).toEqual([
      '同时导出 Excel 和 PDF',
      '提交飞书费用报销',
    ])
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
    expect(await within(screen.getByRole('list', { name: '已上传的其他附件' })).findByText(attachment.original_filename)).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '本批次文件 1 张发票 · 1 个其他附件' })).toBeInTheDocument()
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

    expect(screen.getByLabelText('本次待导入发票')).toHaveTextContent('交通发票.pdf')
    expect(screen.getByLabelText('本次待导入发票')).not.toHaveTextContent(attachmentNames[0]!)
    expect(screen.getByText('还不能提交飞书审批')).toBeInTheDocument()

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
    renderLoaded({ batch, items: [autoItem], exceptions: [] }, { categories: ['交通费', '招待费'] })
    const firstFile = new File(['hospitality'], '招待发票.pdf', { type: 'application/pdf' })
    fireEvent.change(uploadInput(), { target: { files: [firstFile] } })
    selectChoice(screen.getByLabelText('本次文件分类'), '招待费')
    fireEvent.click(screen.getByRole('button', { name: /创建批次/ }))

    await waitFor(() => expect(api.uploadBatchItems).toHaveBeenCalledWith('batch-1', [firstFile], '招待费'))
    expect(screen.getByLabelText('本次文件分类')).toHaveValue('')

    const nextFile = new File(['courier'], '快递发票.pdf', { type: 'application/pdf' })
    fireEvent.change(uploadInput(), { target: { files: [nextFile] } })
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

    fireEvent.click(screen.getByRole('button', { name: '提交飞书费用报销' }))
    expect(await screen.findByRole('heading', { name: '提交前核对发票' })).toBeInTheDocument()
    expect(screen.queryByText('正在加载飞书提交信息…')).not.toBeInTheDocument()
    expect(screen.queryByText('飞书提交信息已加载，请完成提交前核对。')).not.toBeInTheDocument()
    expect(screen.getByText('飞书操作员')).toBeInTheDocument()
    expect(screen.getByText('提交至：主飞书')).toBeInTheDocument()
    expect(screen.getByText('申请人：飞书操作员')).toBeInTheDocument()
    expect(screen.queryByText('feishu-operator')).not.toBeInTheDocument()
    expect(screen.getByText('报销明细.xlsx、报销附件.pdf')).toBeInTheDocument()
    fireEvent.change(screen.getByLabelText('报销用途说明（选填）'), { target: { value: '  用于客户项目现场沟通产生的交通费用  ' } })
    expect(api.submitFeishuApproval).not.toHaveBeenCalled()
    loadReviewPreview()
    fireEvent.click(screen.getByRole('button', { name: '确认本张无误' }))
    expect(screen.getByRole('button', { name: '确认并提交' })).toBeDisabled()
    fireEvent.click(screen.getByRole('combobox', { name: '选择所属公司' }))
    fireEvent.click(screen.getByRole('option', { name: '上海实创食品科技有限公司' }))
    fireEvent.click(screen.getByRole('button', { name: '确认并提交' }))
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

  it('reloads the preview and pins an explicit submit-time Feishu override', async () => {
    const primaryPreview = {
      batchId: batch.id,
      batchUpdatedAt: batch.updated_at,
      connectionId: 'primary',
      connectionName: '上海实创',
      connectionRevision: 2,
      reimbursementPerson: 'Operator',
      totalAmountCents: 4800,
      invoiceCount: 1,
      summary: '报销人：Operator',
      details: [{ category: '交通费', reimbursementType: '市内交通', amountCents: 4800, invoiceCount: 1 }],
      submitMode: 'review' as const,
      accountOptionId: 'bank-option',
      accountBindingKey: 'account-v1',
      companyField: { widgetId: 'company', name: '所属公司', required: false, options: [{ value: 'shanghai', label: '上海实创食品科技有限公司' }] },
      feishuUserId: 'feishu-operator',
      feishuUserName: '飞书操作员',
      attachments: ['报销明细.xlsx'],
      itineraryAttachments: [],
      connectFields: [],
      pdfExportSettings: { separator: '/', fields: ['sequence' as const, 'filename' as const, 'category' as const, 'amount' as const] },
      pdfExportSettingsRevision: 'pdf-v1',
      exportDate: '2026-07-25',
    }
    const backupPreview = {
      ...primaryPreview,
      connectionId: 'backup',
      connectionName: '广荟食品',
      companyField: undefined,
      workflowFields: [
        { widgetId: 'business-type', selectionKey: 'business-type', name: '业务类型', type: 'radioV2' as const, required: false, placement: 'topLevel' as const, categories: [], options: [{ value: 'daily', label: '日常费用' }] },
        { widgetId: 'reimbursement-method', selectionKey: 'reimbursement-method', name: '报销方式', type: 'radioV2' as const, required: false, placement: 'topLevel' as const, categories: [], options: [{ value: 'personal', label: '个人报销' }] },
      ],
      feishuUserId: 'backup-operator',
      feishuUserName: '备用操作员',
    }
    api.fetchFeishuStatus.mockResolvedValue({
      connections: [{ id: 'primary', name: '上海实创', enabled: true, submitMode: 'review' }, { id: 'backup', name: '广荟食品', enabled: true, submitMode: 'review' }],
      identities: [{ connectionId: 'primary', authUserId: 'user-1' }, { connectionId: 'backup', authUserId: 'user-1' }], defaultConnectionId: 'primary',
    })
    api.previewFeishuSubmission.mockImplementation(async (_batchId: string, connectionId: string) => connectionId === 'backup' ? backupPreview : primaryPreview)
    api.submitFeishuApproval.mockResolvedValue({ instanceCode: 'instance-override', status: 'submitted', duplicate: false, localAuditPending: false })
    renderLoaded({ batch, items: [autoItem], exceptions: [] })
    await uploadFile()

    fireEvent.click(screen.getByRole('button', { name: '提交飞书费用报销' }))
    await screen.findByRole('heading', { name: '提交前核对发票' })
    fireEvent.click(screen.getByRole('combobox', { name: '选择所属公司' }))
    fireEvent.click(screen.getByRole('option', { name: '上海实创食品科技有限公司' }))
    loadReviewPreview()
    fireEvent.click(screen.getByRole('button', { name: '确认本张无误' }))
    expect(screen.getByRole('button', { name: '确认并提交' })).toBeEnabled()
    expect(screen.getByText('所属公司：上海实创食品科技有限公司')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('combobox', { name: '选择飞书组织' }))
    fireEvent.click(screen.getByRole('option', { name: '广荟食品' }))
    await waitFor(() => expect(api.previewFeishuSubmission).toHaveBeenLastCalledWith(batch.id, 'backup'))
    expect(await screen.findByText('提交至：广荟食品')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '请先核对全部 1 张发票' })).toBeDisabled()
    expect(screen.getByText('申请人：备用操作员')).toBeInTheDocument()
    expect(screen.queryByText('所属公司')).not.toBeInTheDocument()
    expect(screen.getByText('业务类型')).toBeInTheDocument()
    expect(screen.getByText('报销方式')).toBeInTheDocument()
    loadReviewPreview()
    fireEvent.click(screen.getByRole('button', { name: '确认本张无误' }))
    fireEvent.click(screen.getByRole('button', { name: '确认并提交' }))

    await waitFor(() => expect(api.submitFeishuApproval).toHaveBeenCalledWith(batch.id, {
      ...backupPreview,
      connectionId: 'backup',
      reviewedItemIds: [autoItem.id],
      workflowValues: {},
    }))
  })

  it('hides stale workflow fields when the selected Feishu subject preview does not match', async () => {
    const primaryPreview = {
      batchId: batch.id,
      batchUpdatedAt: batch.updated_at,
      connectionId: 'primary',
      connectionName: '上海实创',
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
    api.fetchFeishuStatus.mockResolvedValue({ connections: [{ id: 'primary', name: '主飞书', enabled: true, submitMode: 'review' }, { id: 'backup', name: '备用飞书', enabled: true, submitMode: 'review' }], identities: [{ connectionId: 'primary', authUserId: 'user-1' }, { connectionId: 'backup', authUserId: 'user-1' }], defaultConnectionId: 'primary' })
    api.previewFeishuSubmission.mockResolvedValue(primaryPreview)
    renderLoaded({ batch, items: [autoItem], exceptions: [] })
    await uploadFile()

    fireEvent.click(screen.getByRole('button', { name: '提交飞书费用报销' }))
    await screen.findByRole('heading', { name: '提交前核对发票' })
    fireEvent.click(screen.getByRole('combobox', { name: '选择飞书组织' }))
    fireEvent.click(screen.getByRole('option', { name: '备用飞书' }))

    expect(await screen.findByText('审批预览与所选飞书主体不一致，请重新选择主体后重试。')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '提交前核对发票' })).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: '选择飞书组织' })).toBeEnabled()
    expect(screen.queryByText('提交至：上海实创')).not.toBeInTheDocument()
    expect(screen.queryByText('所属公司')).not.toBeInTheDocument()
  })

  it('shows the actionable backend error when the selected Feishu subject preview fails', async () => {
    const primaryPreview = { batchId: batch.id, batchUpdatedAt: batch.updated_at, connectionId: 'primary', connectionName: '主飞书', connectionRevision: 2, reimbursementPerson: 'Operator', totalAmountCents: 4800, invoiceCount: 1, summary: '报销人：Operator', details: [], submitMode: 'review' as const, accountOptionId: 'bank-option', accountBindingKey: 'account-v1', feishuUserId: 'feishu-operator', feishuUserName: '飞书操作员', attachments: ['报销明细.xlsx'], itineraryAttachments: [], connectFields: [] }
    api.fetchFeishuStatus.mockResolvedValue({ connections: [{ id: 'primary', name: '主飞书', enabled: true, submitMode: 'review' }, { id: 'guanghui', name: '广荟食品', enabled: true, submitMode: 'review' }], identities: [{ connectionId: 'primary', authUserId: 'user-1' }, { connectionId: 'guanghui', authUserId: 'user-1' }], defaultConnectionId: 'primary' })
    api.previewFeishuSubmission.mockImplementation(async (_batchId: string, connectionId: string) => {
      if (connectionId === 'guanghui') throw new Error('尚未同步飞书原生收款账户。请填写本人已通过的费用报销审批编号完成同步。')
      return primaryPreview
    })
    renderLoaded({ batch, items: [autoItem], exceptions: [] })
    await uploadFile()

    fireEvent.click(screen.getByRole('button', { name: '提交飞书费用报销' }))
    await screen.findByRole('heading', { name: '提交前核对发票' })
    fireEvent.click(screen.getByRole('combobox', { name: '选择飞书组织' }))
    fireEvent.click(screen.getByRole('option', { name: '广荟食品' }))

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

    fireEvent.click(screen.getByRole('button', { name: '提交飞书费用报销' }))
    expect(await screen.findByRole('heading', { name: '提交前核对发票' })).toBeInTheDocument()
    loadReviewPreview()
    fireEvent.click(screen.getByRole('button', { name: '确认本张无误' }))
    fireEvent.click(screen.getByRole('button', { name: '确认并提交' }))
    const loadingToast = await screen.findByText('正在提交飞书审批…')
    const toastId = loadingToast.closest<HTMLElement>('[data-toast-id]')?.dataset.toastId
    expect(toastId).toBeTruthy()
    rejectSubmission(new Error('飞书附件上传超时，请稍后重试'))
    const dialog = screen.getByRole('heading', { name: '提交前核对发票' }).closest<HTMLElement>('[role="dialog"]')!
    const persistentFailure = await within(dialog).findByRole('alert')
    expect(persistentFailure).toHaveTextContent('飞书附件上传超时，请稍后重试')
    const failureToast = document.querySelector<HTMLElement>(`[data-toast-id="${toastId}"]`)
    expect(failureToast).toHaveTextContent('飞书附件上传超时，请稍后重试')
    expect(failureToast).toHaveClass('trada-toast')
    expect(failureToast).toHaveAttribute('role', 'alert')
    expect(screen.getByRole('heading', { name: '提交前核对发票' })).toBeInTheDocument()
    expect(screen.queryByText(/已提交飞书审批/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '核对回执' })).not.toBeInTheDocument()
    fireEvent.click(within(dialog).getByRole('button', { name: '关闭提示' }))
    expect(screen.getByRole('button', { name: '确认并提交' })).toBeEnabled()
  })

  it('restores an unknown submission locked and reconciles without creating another approval', async () => {
    const unknownBatch = { ...batch, status: 'submit_unknown' }
    api.fetchBatches.mockResolvedValue({ batches: [{ ...unknownBatch, item_count: 1 }] })
    const onActiveBatchChange = vi.fn()
    renderLoaded({ batch: unknownBatch, items: [autoItem], exceptions: [] }, { activeBatchId: batch.id, onActiveBatchChange })
    const check = await screen.findByRole('button', { name: '核对回执' })
    expect(screen.getByRole('button', { name: '新建批次' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '发票上传区' })).toHaveAttribute('aria-disabled', 'true')
    expect(screen.queryByRole('button', { name: '提交飞书费用报销' })).not.toBeInTheDocument()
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
    expect(screen.getByRole('button', { name: '新建批次' })).toBeDisabled()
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
    fireEvent.click(screen.getByRole('button', { name: '提交飞书费用报销' }))
    await screen.findByRole('heading', { name: '提交前核对发票' })
    loadReviewPreview()
    fireEvent.click(screen.getByRole('button', { name: '确认本张无误' }))
    api.submitFeishuApproval.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    api.fetchBatch.mockRejectedValueOnce(new TypeError('Failed to fetch'))
    fireEvent.click(screen.getByRole('button', { name: '确认并提交' }))
    await screen.findByRole('button', { name: '核对回执' })
    expect(screen.getByRole('button', { name: '新建批次' })).toBeDisabled()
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

    fireEvent.click(screen.getByRole('button', { name: '提交飞书费用报销' }))
    expect(await screen.findByRole('heading', { name: '提交前核对发票' })).toBeInTheDocument()
    expect(api.submitFeishuApproval).not.toHaveBeenCalled()
    loadReviewPreview()
    fireEvent.click(screen.getByRole('button', { name: '确认本张无误' }))
    fireEvent.click(screen.getByRole('button', { name: '确认并提交' }))
    await waitFor(() => expect(api.submitFeishuApproval).toHaveBeenCalledWith(batch.id, { ...preview, connectionId: 'primary', reviewedItemIds: [autoItem.id] }))
    expect(await screen.findByText('已提交飞书审批，工作台已清空。可在“审批进展”查看后续状态。')).toBeInTheDocument()
  })

  it('keeps a returned approval revision editable and resubmits it through its original Feishu connection', async () => {
    const revisionBatch: Batch = { ...batch, id: 'revision-batch', feishuRevision: { sourceSubmissionId: 'submission-1', connectionId: 'original-connection', serialNumber: '202601010001', returnReason: '请拆分招待费' } }
    const revisionItem = { ...autoItem, batch_id: revisionBatch.id }
    const preview = { batchId: revisionBatch.id, batchUpdatedAt: revisionBatch.updated_at, connectionId: 'original-connection', connectionName: '原飞书主体', connectionRevision: 2, reimbursementPerson: 'Operator', totalAmountCents: 4800, invoiceCount: 1, summary: '报销人：Operator', details: [], submitMode: 'review' as const, accountOptionId: 'bank-option', accountBindingKey: 'account-v1', feishuUserId: 'feishu-operator', feishuUserName: '飞书操作员', attachments: ['报销明细.xlsx'], itineraryAttachments: [], connectFields: [], pdfExportSettings: { separator: '/', fields: ['sequence', 'filename', 'category', 'amount'] as const }, pdfExportSettingsRevision: 'pdf-v1', exportDate: '2026-08-01' }
    api.fetchBatches.mockResolvedValue({ batches: [revisionBatch] })
    api.fetchBatch.mockResolvedValue({ batch: revisionBatch, items: [revisionItem], exceptions: [] })
    api.previewFeishuSubmission.mockResolvedValue(preview)
    api.submitFeishuApproval.mockResolvedValue({ instanceCode: 'instance-revision', status: 'submitted', duplicate: false, localAuditPending: false })
    render(<ToastProvider eventName={EXPENSES_TOAST_EVENT}><Workbench activeBatchId={revisionBatch.id} categories={['交通费', '招待费']} /></ToastProvider>)

    await screen.findByRole('button', { name: '重新提交原飞书审批' })
    expect(document.querySelector('.workbench-revision-banner')).toHaveTextContent('请拆分招待费')
    fireEvent.click(screen.getByRole('button', { name: '重新提交原飞书审批' }))
    expect(await screen.findByRole('heading', { name: '重新提交前核对发票' })).toBeInTheDocument()
    expect(api.previewFeishuSubmission).toHaveBeenCalledWith(revisionBatch.id, 'original-connection')
    expect(api.fetchFeishuStatus).not.toHaveBeenCalled()
    expect(screen.getAllByRole('status').some((element) => element.textContent?.includes('沿原审批重新提交，审批连接和审批流程保持不变。'))).toBe(true)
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

    fireEvent.click(screen.getByRole('button', { name: '提交飞书费用报销' }))
    expect(await screen.findByRole('heading', { name: '提交前核对发票' })).toBeInTheDocument()
    loadReviewPreview()
    fireEvent.click(screen.getByRole('button', { name: '确认本张无误' }))
    expect(screen.getByRole('button', { name: '确认并提交' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: '选择每项最新一条' }))
    const submit = screen.getByRole('button', { name: '确认并提交' })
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

    fireEvent.click(screen.getByRole('button', { name: '提交飞书费用报销' }))
    expect(await screen.findByRole('heading', { name: '提交前核对发票' })).toBeInTheDocument()
    const travelSelect = screen.getByRole('combobox', { name: '选择差旅费 → 出差申请' })
    fireEvent.click(travelSelect)
    expect(screen.getByRole('option', { name: /出差申请 · 出差事由：客户项目现场沟通 · 出差行程：上海、深圳、2026-07-25/u })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('option', { name: /出差事由：客户项目现场沟通/u }))
    const entertainmentSelect = screen.getByRole('combobox', { name: '选择招待费 → 活动经费申请' })
    fireEvent.click(entertainmentSelect)
    expect(screen.getByRole('option', { name: /活动经费类型：招待费 · 活动说明：客户晚宴/u })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('option', { name: /活动经费类型：招待费/u }))
    const teamBuildingSelect = screen.getByRole('combobox', { name: '选择团建费 → 活动经费申请' })
    fireEvent.click(teamBuildingSelect)
    expect(screen.getByRole('option', { name: /活动经费类型：团建费 · 活动说明：研发团队拓展/u })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('option', { name: /活动经费类型：团建费/u }))
    expect(screen.getByText(/有 1 条活动经费申请暂时无法读取，已隐藏；请稍后重新打开本窗口。/)).toBeInTheDocument()

    loadReviewPreview()
    fireEvent.click(screen.getByRole('button', { name: '确认本张无误' }))
    fireEvent.click(screen.getByRole('button', { name: '确认并提交' }))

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

    fireEvent.click(screen.getByRole('button', { name: '提交飞书费用报销' }))

    expect(await screen.findByRole('heading', { name: '提交前核对发票' })).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: '选择出差申请' })).toHaveTextContent('暂无已通过的出差申请')
    expect(screen.getByText(/请先在飞书提交并通过对应审批/)).toBeInTheDocument()
    loadReviewPreview()
    fireEvent.click(screen.getByRole('button', { name: '确认本张无误' }))
    expect(screen.getByRole('button', { name: '确认并提交' })).toBeDisabled()
    expect(api.submitFeishuApproval).not.toHaveBeenCalled()
  })

  it('shows the recognized invoice item name instead of a generic completion status', async () => {
    const identifiedItem = { ...autoItem, matched_item_type_keys: ['出租车'] } as BatchItem & { matched_item_type_keys: string[] }
    renderLoaded({ batch, items: [identifiedItem], exceptions: [] })
    await uploadFile()

    expect(await screen.findByText('出租车')).toBeInTheDocument()
    expect(screen.queryByText('自动识别完成')).not.toBeInTheDocument()
  })

  it('visually marks special VAT invoices in the upload queue and classification board', async () => {
    const specialInvoice = { ...autoItem, invoice_type: '增值税专用发票' as const }
    renderLoaded({ batch, items: [specialInvoice], exceptions: [] })
    await uploadFile()

    const queue = screen.getByRole('complementary', { name: '上传队列' })
    const queueRow = within(queue).getByText(specialInvoice.original_filename).closest('.workbench-queue__row')
    const board = screen.getByRole('heading', { name: '分类审核看板' }).closest<HTMLElement>('.workbench-review')!
    const boardCard = within(board).getByText(specialInvoice.original_filename).closest('.workbench-item')

    expect(queueRow).toHaveClass('workbench-queue__row--special-vat')
    expect(within(queueRow as HTMLElement).getByText('专票')).toBeInTheDocument()
    expect(boardCard).toHaveClass('workbench-item--special-vat')
    expect(within(boardCard as HTMLElement).getByText(/专票/u)).toBeInTheDocument()

    fireEvent.click(within(queueRow as HTMLElement).getByRole('checkbox', { name: `选择发票：${specialInvoice.original_filename}` }))
    expect(queueRow).toHaveClass('workbench-queue__row--special-vat', 'workbench-queue__row--checked')
    expect(boardCard).toHaveClass('workbench-item--special-vat', 'workbench-item--checked')
  })

  it('keeps the special VAT marker while an invoice is waiting for manual classification', async () => {
    const specialExceptionItem = { ...exceptionItem, invoice_type: '增值税专用发票' as const }
    renderLoaded({ batch, items: [autoItem, specialExceptionItem], exceptions: [exception] })
    await uploadFile()

    const pendingEntry = screen.getByRole('button', { name: `查看发票：${specialExceptionItem.original_filename}` }).closest('article')!
    expect(pendingEntry).toHaveClass('workbench-exception--special-vat', 'workbench-exception--unrecognized')
    expect(within(pendingEntry).getByText('专票')).toBeInTheDocument()
  })

  it('uses the shared upload frame for file choosing, dropping, and pasting', () => {
    renderLoaded()
    const frame = uploadFrame()
    const nativeClick = vi.spyOn(uploadInput(), 'click')
    const droppedFile = new File(['invoice'], '拖入发票.pdf', { type: 'application/pdf' })

    fireEvent.click(frame)
    expect(nativeClick).toHaveBeenCalledTimes(1)
    fireEvent.drop(frame, { dataTransfer: { files: [droppedFile] } })

    expect(screen.getByLabelText('本次待导入发票')).toHaveTextContent('拖入发票.pdf')
    frame.focus()
    fireEvent.paste(frame, { clipboardData: { items: [{ kind: 'file', getAsFile: () => new File(['image'], '粘贴发票.png', { type: 'image/png' }) }] } })

    expect(frame).toHaveFocus()
    expect(screen.getByLabelText('本次待导入发票')).toHaveTextContent('粘贴发票.png')
    expect(screen.getByRole('button', { name: '创建批次并自动分类' })).toBeEnabled()
  })

  it('opens every recognized invoice for confirmation, requires a missing amount, and advances to the next invoice', async () => {
    api.updateBatchItem.mockResolvedValueOnce({ item: { ...autoItem, information_confirmed: true, classification_status: 'confirmed' }, resolvedException: null })
    const rendered = renderLoaded({ batch, items: [{ ...autoItem, information_confirmed: false }, { ...autoItem, id: 'item-2', original_filename: '第二张发票.pdf', information_confirmed: false, sort_order: 1 }], exceptions: [] })
    await uploadFile()

    await waitFor(() => expect(screen.getByRole('complementary', { name: '发票详情' })).toHaveTextContent('交通发票.pdf'))
    expect(screen.getByRole('button', { name: '同时导出 Excel 和 PDF' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: '确认票面信息' }))

    await waitFor(() => expect(api.updateBatchItem).toHaveBeenCalledWith(batch.id, autoItem.id, expect.objectContaining({ amount: 48, confirm_information: true })))
    await waitFor(() => expect(screen.getByRole('complementary', { name: '发票详情' })).toHaveTextContent('第二张发票.pdf'))

    rendered.unmount()
    api.fetchBatches.mockResolvedValueOnce({ batches: [{ ...batch, item_count: 1 }] })
    api.fetchBatch.mockResolvedValueOnce({ batch, items: [{ ...exceptionItem, classification_category: '交通费', classification_status: 'auto', information_confirmed: false }], exceptions: [] })
    render(<Workbench activeBatchId={batch.id} categories={['交通费']} />)
    expect(await screen.findByText('未识别到经大写金额核对的“价税合计（小写）”，请手动填写金额。')).toBeInTheDocument()
    fireEvent.click(screen.getAllByRole('button', { name: '确认票面信息' }).at(-1)!)
    expect(await screen.findByText('请填写发票金额。')).toBeInTheDocument()
  })

  it('does not show PDF export settings inside the reimbursement workbench', async () => {
    renderLoaded()
    expect(screen.queryByRole('complementary', { name: '导出设置' })).not.toBeInTheDocument()
  })

  it('omits batch, export, queue, and review helper copy from the loaded workbench', async () => {
    renderLoaded({ batch, items: [autoItem], exceptions: [] })
    await uploadFile()

    expect(screen.queryByText('当前报销批次')).not.toBeInTheDocument()
    expect(screen.queryByText('后续每次导入都会追加到这个批次，不会覆盖已上传的发票。')).not.toBeInTheDocument()
    expect(screen.queryByText('一次下载台账与附件 PDF')).not.toBeInTheDocument()
    expect(screen.queryByText('每次导入都会追加在这里，并自动进入右侧分类。')).not.toBeInTheDocument()
    expect(screen.queryByText('勾选多张后，右键任意已选发票批量归类；也可拖动单张调整。')).not.toBeInTheDocument()
  })

  it('keeps the new-batch guidance before the first import', () => {
    renderLoaded()

    expect(screen.getByText('新报销批次')).toBeInTheDocument()
    expect(screen.getByText('等待添加发票')).toBeInTheDocument()
    expect(screen.queryByText('上传后自动识别、查重并分类。')).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '发票' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '其他附件' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '发票上传区' })).toHaveTextContent('选择、拖拽或粘贴发票支持格式PDFJPGPNG')
    expect(screen.getByRole('button', { name: '其他附件上传区' })).toHaveTextContent('选择、拖拽或粘贴附件选择后自动上传 · 行程单、支付记录等支持格式PDFJPGPNG')
    expect(screen.getByText('选择后自动上传 · 行程单、支付记录等')).toHaveClass('file-input-description')
    expect(screen.getAllByText('支持格式')).toHaveLength(2)
    expect(screen.getAllByText('PDF').every((item) => item.classList.contains('file-input-format'))).toBe(true)
    expect(screen.getByText('28')).toHaveClass('workbench-attachment-limit')
    expect(screen.getByText('28').closest('p')).toHaveTextContent('飞书上限 28 个附件，超出请在评论区上传。')
    expect(screen.queryByText('尚未添加报销文件。')).not.toBeInTheDocument()
    expect(screen.getByText('上传后将在这里显示分类结果。')).toBeInTheDocument()
    expect(screen.getByText('选择一张发票查看和修改详情。')).toBeInTheDocument()
    expect(screen.queryByText('完成后可继续添加下一批')).not.toBeInTheDocument()
  })

  it('does not flash new-batch guidance while restoring an existing batch', async () => {
    api.fetchBatches.mockResolvedValue({ batches: [{ ...batch, item_count: 1 }] })
    api.fetchBatch.mockReturnValue(new Promise(() => {}))

    render(<Workbench activeBatchId={batch.id} categories={['交通费']} />)

    expect(screen.getByText('正在恢复报销批次...')).toBeInTheDocument()
    expect(screen.queryByText('新的报销批次')).not.toBeInTheDocument()
    expect(screen.queryByText('分批导入，统一自动归类')).not.toBeInTheDocument()
    expect(screen.queryByText('第一批可以混合导入；完成后仍可继续补充招待费、餐饮费等文件。')).not.toBeInTheDocument()
    expect(screen.queryByText('导入第一批文件')).not.toBeInTheDocument()
    expect(screen.queryByText('完成后可继续添加下一批')).not.toBeInTheDocument()
    expect(screen.queryByText('导入后，全部文件会集中显示在这里。')).not.toBeInTheDocument()
    expect(screen.queryByText('上传后，系统会按默认规则和用户创建的分类文件夹自动归类。')).not.toBeInTheDocument()
    expect(screen.queryByText('上传发票后，从左侧队列或中间看板选择一张查看详情。')).not.toBeInTheDocument()
  })

  it('groups the left file list by upload sequence instead of filename order', async () => {
    const firstUpload = { ...autoItem, id: 'item-z', original_filename: 'Z-第一批.pdf', upload_sequence: 1, created_at: '2026-07-17T02:10:00.000Z' }
    const secondUpload = { ...autoItem, id: 'item-a', original_filename: 'A-第二批.pdf', sort_order: 1, upload_sequence: 2, created_at: '2026-07-17T02:15:00.000Z' }
    renderLoaded({ batch, items: [firstUpload, secondUpload], exceptions: [] })
    await uploadFile()

    const firstGroup = screen.getByRole('region', { name: '第 1 批导入' })
    const secondGroup = screen.getByRole('region', { name: '第 2 批导入' })
    expect(firstGroup).toHaveTextContent('第 1 批')
    expect(firstGroup).toHaveTextContent('Z-第一批.pdf')
    expect(secondGroup).toHaveTextContent('第 2 批')
    expect(secondGroup).toHaveTextContent('A-第二批.pdf')
    expect(firstGroup.compareDocumentPosition(secondGroup) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
  })

  it('keeps the invoice detail column mounted while its selection changes', async () => {
    renderLoaded()
    const detail = screen.getByRole('complementary', { name: '发票详情' })
    expect(detail).toHaveTextContent('选择一张发票查看和修改详情。')

    await uploadFile()
    expect(screen.getByRole('complementary', { name: '发票详情' })).toBe(detail)
    expect(detail).toHaveTextContent('选择一张发票查看和修改详情。')
    openDetail(autoItem.original_filename)
    expect(screen.getByRole('complementary', { name: '发票详情' })).toBe(detail)
    expect(detail).toHaveTextContent(autoItem.original_filename)

    fireEvent.click(screen.getByRole('button', { name: '取消选择当前发票' }))
    expect(screen.getByRole('complementary', { name: '发票详情' })).toBe(detail)
    expect(detail).toHaveTextContent('选择一张发票查看和修改详情。')
  })

  it('automatically saves invoice detail changes without a save button', async () => {
    const pdfItem: BatchItem = { ...autoItem, media_type: 'application/pdf', recognition_method: 'pdf_text', requires_manual_review: false }
    api.updateBatchItem.mockResolvedValue({ item: { ...pdfItem, note: '自动保存备注' }, resolvedException: null })
    renderLoaded({ batch, items: [pdfItem], exceptions: [] })
    await uploadFile()
    openDetail(pdfItem.original_filename)

    const preview = screen.getByRole('img', { name: `发票预览：${pdfItem.original_filename}` })
    expect(preview).toHaveAttribute('src', '/readable-preview.png')
    expect(screen.queryByRole('link', { name: '查看原 PDF（全部页）' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /保存发票信息/ })).not.toBeInTheDocument()
    fireEvent.change(screen.getByLabelText(/^备注/), { target: { value: '自动保存备注' } })
    await waitFor(() => expect(api.updateBatchItem).toHaveBeenCalledWith(batch.id, pdfItem.id, expect.objectContaining({ note: '自动保存备注' })), { timeout: 1500 })
    expect(await screen.findByText(`已自动保存“${pdfItem.original_filename}”的改动。`)).toBeInTheDocument()
  })

  it('does not repeatedly retry a failed automatic detail save until the user edits again', async () => {
    const pdfItem: BatchItem = { ...autoItem, media_type: 'application/pdf', recognition_method: 'pdf_text', requires_manual_review: false }
    api.updateBatchItem.mockRejectedValue(new Error('保存服务暂不可用'))
    renderLoaded({ batch, items: [pdfItem], exceptions: [] })
    await uploadFile()
    openDetail(pdfItem.original_filename)

    fireEvent.change(screen.getByLabelText(/^备注/), { target: { value: '第一次改动' } })
    expect(await screen.findByText('保存服务暂不可用', {}, { timeout: 1500 })).toBeInTheDocument()
    await new Promise((resolve) => setTimeout(resolve, 900))
    expect(api.updateBatchItem).toHaveBeenCalledTimes(1)

    fireEvent.change(screen.getByLabelText(/^备注/), { target: { value: '第二次改动' } })
    await waitFor(() => expect(api.updateBatchItem).toHaveBeenCalledTimes(2), { timeout: 1500 })
  })

  it('keeps side columns independently scrollable and follows middle-column scroll deltas', async () => {
    renderLoaded()
    await uploadFile()
    openDetail(autoItem.original_filename)

    const queue = screen.getByRole('complementary', { name: '上传队列' })
    const review = screen.getByRole('heading', { name: '分类审核看板' }).closest<HTMLElement>('.workbench-review')!
    const detail = screen.getByRole('complementary', { name: '发票详情' })
    queue.scrollTop = 20
    detail.scrollTop = 5
    review.scrollTop = 40
    fireEvent.scroll(review)
    expect(queue.scrollTop).toBe(60)
    expect(detail.scrollTop).toBe(45)

    queue.scrollTop = 75
    detail.scrollTop = 10
    review.scrollTop = 55
    fireEvent.scroll(review)
    expect(queue.scrollTop).toBe(90)
    expect(detail.scrollTop).toBe(25)
  })

  it('retains detected itineraries as standalone attachments instead of adding them to the invoice queue', async () => {
    renderLoaded()
    const attachment = { id: 'itinerary-1', batch_id: batch.id, kind: 'itinerary', original_filename: '出租车行程单.pdf', stored_size_bytes: 1024, media_type: 'application/pdf', status: 'active', created_at: batch.created_at, updated_at: batch.updated_at }
    api.uploadBatchItems.mockResolvedValueOnce({ items: [autoItem], attachments: [attachment], exceptions: [] })
    api.fetchBatch.mockResolvedValueOnce({ batch, items: [autoItem], attachments: [attachment], exceptions: [] })

    const input = uploadInput()
    fireEvent.change(input, { target: { files: [
      new File(['invoice'], '出租车发票.pdf', { type: 'application/pdf' }),
      new File(['itinerary'], '待服务器识别文件.pdf', { type: 'application/pdf' }),
    ] } })
    fireEvent.click(screen.getByRole('button', { name: '创建批次并自动分类' }))

    expect(await screen.findByText('已添加 1 个发票文件；识别到 1 个行程单，已归入其他附件。')).toBeInTheDocument()
    expect(screen.getByLabelText('已上传的其他附件')).toHaveTextContent('出租车行程单.pdf')
    expect(screen.queryByRole('button', { name: /查看.*出租车行程单/ })).not.toBeInTheDocument()
  })

  it('accepts files dropped onto the upload zone', async () => {
    renderLoaded()
    const file = new File(['dropped invoice'], 'dropped.pdf', { type: 'application/pdf' })
    fireEvent.drop(uploadFrame(), { dataTransfer: { files: [file] } })
    expect(screen.getByRole('button', { name: '创建批次并自动分类' })).toBeEnabled()
  })

  it('clears the active batch before creating and uploading to a fresh batch', async () => {
    const nextBatch: Batch = { ...batch, id: 'batch-2', title: '八月报销' }
    const onActiveBatchChange = vi.fn()
    renderLoaded(undefined, { onActiveBatchChange })
    api.createBatch.mockResolvedValueOnce({ batch }).mockResolvedValueOnce({ batch: nextBatch })

    await uploadFile()
    fireEvent.click(screen.getByRole('button', { name: '新建批次' }))
    expect(onActiveBatchChange).toHaveBeenLastCalledWith(null)
    expect(screen.getByRole('button', { name: '创建批次并自动分类' })).toBeInTheDocument()

    const input = uploadInput()
    fireEvent.change(input, { target: { files: [new File(['next invoice'], 'next-invoice.pdf', { type: 'application/pdf' })] } })
    fireEvent.click(screen.getByRole('button', { name: '创建批次并自动分类' }))

    await waitFor(() => expect(api.uploadBatchItems).toHaveBeenLastCalledWith('batch-2', [expect.objectContaining({ name: 'next-invoice.pdf' })]))
    expect(api.createBatch).toHaveBeenCalledTimes(2)
  })

  it('clears the native picker after upload and when starting a new batch so the same file can be selected again', async () => {
    const file = new File(['invoice'], 'invoice.pdf', { type: 'application/pdf' })
    renderLoaded()
    const input = uploadInput()

    Object.defineProperty(input, 'value', { configurable: true, writable: true, value: 'C:\\fakepath\\invoice.pdf' })
    fireEvent.change(input, { target: { files: [file] } })
    fireEvent.click(screen.getByRole('button', { name: '创建批次并自动分类' }))
    await screen.findByText(/已添加 \d+ 个文件。/)
    expect(input).toHaveValue('')

    Object.defineProperty(input, 'value', { configurable: true, writable: true, value: 'C:\\fakepath\\invoice.pdf' })
    fireEvent.change(input, { target: { files: [file] } })
    fireEvent.click(screen.getByRole('button', { name: '新建批次' }))
    expect(input).toHaveValue('')

    fireEvent.change(input, { target: { files: [file] } })
    fireEvent.click(screen.getByRole('button', { name: '创建批次并自动分类' }))
    await waitFor(() => expect(api.uploadBatchItems).toHaveBeenCalledTimes(2))
  })

  it('reopens the selected persisted batch from the recent-batch list', async () => {
    const onActiveBatchChange = vi.fn()
    api.fetchBatches.mockResolvedValue({ batches: [{ ...batch, item_count: 3 }] })
    api.fetchBatch.mockResolvedValue({ batch, items: [autoItem], exceptions: [] })
    render(<ToastProvider eventName={EXPENSES_TOAST_EVENT}><Workbench activeBatchId={batch.id} categories={['交通费']} onActiveBatchChange={onActiveBatchChange} /></ToastProvider>)

    expect(await screen.findByRole('button', { name: '拖动 交通发票.pdf 以调整分类' })).toBeInTheDocument()
    expect(screen.getByText(/当前：未命名批次/)).toBeInTheDocument()
    expect(api.fetchBatch).toHaveBeenCalledWith(batch.id)
    expect(onActiveBatchChange).not.toHaveBeenCalledWith(null)
  })

  it('clears the previous batch and locks mutations while opening another batch', async () => {
    const nextBatch: Batch = { ...batch, id: 'batch-2', title: '八月报销', created_at: '2026-08-01T01:00:00.000Z', updated_at: '2026-08-02T02:00:00.000Z' }
    const nextPayload = { batch: nextBatch, items: [{ ...autoItem, id: 'item-next', batch_id: nextBatch.id, original_filename: '八月交通发票.pdf' }], exceptions: [] }
    let resolveNextBatch: ((value: typeof nextPayload) => void) | undefined
    api.fetchBatches.mockResolvedValue({ batches: [{ ...batch, item_count: 3 }, { ...nextBatch, item_count: 1 }] })
    api.fetchBatch.mockImplementation((batchId: string) => batchId === nextBatch.id ? new Promise((resolve) => { resolveNextBatch = resolve }) : Promise.resolve({ batch, items: [autoItem], exceptions: [] }))
    const rendered = render(<Workbench activeBatchId={batch.id} categories={['交通费']} onActiveBatchChange={vi.fn()} />)

    expect(await screen.findByRole('button', { name: '拖动 交通发票.pdf 以调整分类' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /打开：八月报销/ }))

    expect(screen.queryByRole('button', { name: '拖动 交通发票.pdf 以调整分类' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '创建批次并自动分类' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: '上移' })).not.toBeInTheDocument()
    expect(screen.queryByText('新的报销批次')).not.toBeInTheDocument()
    expect(screen.queryByText('导入第一批文件')).not.toBeInTheDocument()
    expect(screen.getByText('正在恢复已有批次')).toBeInTheDocument()
    const summary = screen.getByRole('group', { name: '批次摘要' })
    expect(summary.querySelector('[data-summary-id="batch-readiness"]')).toHaveAttribute('data-summary-state', 'loading')
    expect(summary.querySelector('[data-summary-id="reimbursement-total"]')).toHaveAttribute('data-summary-state', 'loading')
    expect(within(summary).getAllByText('读取中')).toHaveLength(5)

    rendered.rerender(<Workbench activeBatchId={nextBatch.id} categories={['交通费']} onActiveBatchChange={vi.fn()} />)
    await waitFor(() => expect(api.fetchBatch).toHaveBeenCalledWith(nextBatch.id))
    resolveNextBatch?.(nextPayload)
    expect(await screen.findByRole('button', { name: '拖动 八月交通发票.pdf 以调整分类' })).toBeInTheDocument()
  })

  it('shows timestamps for every recent batch', async () => {
    api.fetchBatches.mockResolvedValue({ batches: [{ ...batch, title: '七月报销', item_count: 3 }] })
    render(<Workbench categories={['交通费']} />)

    expect(await screen.findByText(/创建 .*，更新 /)).toBeInTheDocument()
  })

  it('labels persisted itinerary attachments separately from invoice counts', async () => {
    api.fetchBatches.mockResolvedValue({ batches: [{ ...batch, title: '出租车报销', item_count: 2, attachment_count: 1 }] })
    render(<Workbench categories={['交通费']} />)

    expect(await screen.findByText(/打开：出租车报销（2 张发票 · 1 个其他附件；/)).toBeInTheDocument()
    expect(screen.queryByText(/2 个文件/)).not.toBeInTheDocument()
  })

  it('shows where to delete old batches before the account reaches its limit', async () => {
    api.fetchBatches.mockResolvedValue({ batches: [{ ...batch, item_count: 1 }] })
    render(<Workbench categories={['交通费']} />)

    expect(await screen.findByText('每个账号最多保留 3 个未提交批次；达到上限后，请在这里删除旧批次。')).toBeInTheDocument()
    expect(screen.getByText('切换报销批次（1）')).toBeInTheDocument()
  })

  it('deletes an active batch after confirmation and clears its selection', async () => {
    const onActiveBatchChange = vi.fn()
    api.fetchBatches.mockResolvedValue({ batches: [{ ...batch, item_count: 3 }] })
    api.fetchBatch.mockResolvedValue({ batch, items: [autoItem], exceptions: [] })
    api.deleteBatch.mockResolvedValue({ deleted: batch.id })
    render(<ToastProvider eventName={EXPENSES_TOAST_EVENT}><Workbench activeBatchId={batch.id} categories={['交通费']} onActiveBatchChange={onActiveBatchChange} /></ToastProvider>)

    await screen.findByRole('button', { name: '拖动 交通发票.pdf 以调整分类' })
    fireEvent.click(screen.getByRole('button', { name: /删除批次：未命名批次/ }))
    expect(await screen.findByRole('heading', { name: '删除报销批次' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '删除批次' }))

    await waitFor(() => expect(api.deleteBatch).toHaveBeenCalledWith(batch.id))
    expect(onActiveBatchChange).toHaveBeenLastCalledWith(null)
    expect(screen.queryByRole('button', { name: '拖动 交通发票.pdf 以调整分类' })).not.toBeInTheDocument()
    expect(screen.getByText('批次已删除，已释放对应的文件存储空间。')).toBeInTheDocument()
  })

  it('keeps adding multiple imports to the same active batch', async () => {
    renderLoaded()
    await uploadFile()

    const nextFile = new File(['dining invoice'], '招待餐饮.pdf', { type: 'application/pdf' })
    fireEvent.change(uploadInput(), { target: { files: [nextFile] } })
    expect(screen.getByText('继续添加到当前批次')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '追加并自动分类' }))

    await waitFor(() => expect(api.uploadBatchItems).toHaveBeenCalledTimes(2))
    expect(api.createBatch).toHaveBeenCalledTimes(1)
    expect(api.uploadBatchItems).toHaveBeenLastCalledWith(batch.id, [expect.objectContaining({ name: '招待餐饮.pdf' })])
  })

  it('deletes one selected invoice after confirmation and refreshes the active batch', async () => {
    const afterDelete = { batch, items: [exceptionItem], exceptions: [exception] }
    api.deleteBatchItem.mockResolvedValue({ deleted: autoItem.id })
    renderLoaded()
    api.fetchBatch.mockResolvedValueOnce({ batch, items: [autoItem, exceptionItem], exceptions: [exception] }).mockResolvedValueOnce(afterDelete)
    await uploadFile()

    openDetail(autoItem.original_filename)
    const fileManagement = screen.getByText('文件管理').closest('.workbench-detail__management')
    expect(fileManagement).toBeInTheDocument()
    if (!(fileManagement instanceof HTMLElement)) throw new Error('未找到文件管理区')
    const removeButton = within(fileManagement).getByRole('button', { name: `删除文件：${autoItem.original_filename}` })
    expect(removeButton).toHaveClass('danger-button')
    fireEvent.click(removeButton)
    expect(await screen.findByRole('heading', { name: '删除发票' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '删除发票' }))

    await waitFor(() => expect(api.deleteBatchItem).toHaveBeenCalledWith(batch.id, autoItem.id))
    expect(screen.queryByText(autoItem.original_filename)).not.toBeInTheDocument()
    expect(screen.getByText(`已从当前批次删除“${autoItem.original_filename}”。`)).toBeInTheDocument()
  })

  it('offers the same item deletion flow from the batch file list', async () => {
    const afterDelete = { batch, items: [exceptionItem], exceptions: [exception] }
    api.deleteBatchItem.mockResolvedValue({ deleted: autoItem.id })
    renderLoaded()
    api.fetchBatch.mockResolvedValueOnce({ batch, items: [autoItem, exceptionItem], exceptions: [exception] }).mockResolvedValueOnce(afterDelete)
    await uploadFile()

    fireEvent.click(screen.getByRole('button', { name: `从本批次导入文件删除：${autoItem.original_filename}` }))
    fireEvent.click(await screen.findByRole('button', { name: '删除发票' }))

    await waitFor(() => expect(api.deleteBatchItem).toHaveBeenCalledWith(batch.id, autoItem.id))
    expect(screen.queryByRole('button', { name: `从本批次导入文件删除：${autoItem.original_filename}` })).not.toBeInTheDocument()
  })

  it('offers the same item deletion flow from each classification card', async () => {
    const afterDelete = { batch, items: [exceptionItem], exceptions: [exception] }
    api.deleteBatchItem.mockResolvedValue({ deleted: autoItem.id })
    renderLoaded()
    api.fetchBatch.mockResolvedValueOnce({ batch, items: [autoItem, exceptionItem], exceptions: [exception] }).mockResolvedValueOnce(afterDelete)
    await uploadFile()

    const deleteButton = screen.getByRole('button', { name: `从当前批次删除：${autoItem.original_filename}` })
    expect(deleteButton).toHaveClass('text-action--danger')
    fireEvent.click(deleteButton)
    fireEvent.click(await screen.findByRole('button', { name: '删除发票' }))

    await waitFor(() => expect(api.deleteBatchItem).toHaveBeenCalledWith(batch.id, autoItem.id))
    expect(screen.queryByRole('button', { name: `从当前批次删除：${autoItem.original_filename}` })).not.toBeInTheDocument()
  })

  it('disables every classification-card trash button while one deletion is in progress', async () => {
    let finishDelete!: (value: { deleted: string }) => void
    api.deleteBatchItem.mockImplementation(() => new Promise((resolve) => { finishDelete = resolve }))
    renderLoaded({ batch, items: [autoItem, { ...exceptionItem, classification_category: '办公费', classification_status: 'confirmed' }], exceptions: [] })
    await uploadFile()

    fireEvent.click(screen.getByRole('button', { name: `从当前批次删除：${autoItem.original_filename}` }))
    fireEvent.click(await screen.findByRole('button', { name: '删除发票' }))

    await waitFor(() => expect(api.deleteBatchItem).toHaveBeenCalledWith(batch.id, autoItem.id))
    expect(screen.getAllByRole('button', { name: `正在删除：${autoItem.original_filename}` }).every((button) => button.hasAttribute('disabled'))).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: /办公费1 张/ }))
    expect(screen.getByRole('button', { name: `从当前批次删除：${exceptionItem.original_filename}` })).toBeDisabled()

    finishDelete({ deleted: autoItem.id })
    await waitFor(() => expect(screen.queryByRole('button', { name: `正在删除：${autoItem.original_filename}` })).not.toBeInTheDocument())
  })

  it('locks every batch mutation when the authoritative refresh after deletion fails', async () => {
    api.fetchBatches.mockResolvedValue({ batches: [{ ...batch, item_count: 2 }] })
    api.deleteBatchItem.mockResolvedValue({ deleted: autoItem.id })
    api.fetchBatch.mockResolvedValueOnce({ batch, items: [autoItem, exceptionItem], exceptions: [exception] }).mockRejectedValueOnce(new Error('删除后刷新失败'))
    render(<Workbench activeBatchId={batch.id} categories={['交通费', '办公费']} />)
    await screen.findByRole('button', { name: `拖动 ${autoItem.original_filename} 以调整分类` })

    openDetail(autoItem.original_filename)
    fireEvent.click(screen.getByRole('button', { name: `删除文件：${autoItem.original_filename}` }))
    fireEvent.click(await screen.findByRole('button', { name: '删除发票' }))

    await screen.findByText(/删除后刷新失败；当前批次操作保持禁用。/)
    const summary = screen.getByRole('group', { name: '批次摘要' })
    expect(summary.querySelector('[data-summary-id="batch-readiness"]')).toHaveAttribute('data-summary-state', 'error')
    expect(within(summary).getAllByText('读取失败')).toHaveLength(5)
    expect(within(summary).queryByText('0 张')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '追加并自动分类' })).toBeDisabled()
    expect(uploadFrame()).toHaveAttribute('aria-disabled', 'true')
    expect(uploadInput()).toBeDisabled()
    expect(screen.getByRole('button', { name: '正在处理…' })).toBeDisabled()
    openDetail(exceptionItem.original_filename)
    expect(screen.getByLabelText('金额（元）*')).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: '追加并自动分类' }))
    expect(api.uploadBatchItems).not.toHaveBeenCalled()
  })

  it('shows a persisted deletion as retryable and disables detail edits', async () => {
    const deletingItem = { ...autoItem, classification_status: 'deleting' as const }
    api.fetchBatches.mockResolvedValue({ batches: [{ ...batch, item_count: 1 }] })
    api.fetchBatch.mockResolvedValue({ batch, items: [deletingItem], exceptions: [] })
    api.deleteBatchItem.mockResolvedValue({ deleted: deletingItem.id })
    render(<Workbench activeBatchId={batch.id} categories={['交通费']} />)

    expect((await screen.findAllByText('删除待重试')).length).toBeGreaterThan(0)
    openDetail(deletingItem.original_filename)
    expect(screen.getByLabelText('金额（元）*')).toBeDisabled()
    expect(screen.getByLabelText('报销类目 *')).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: `删除文件：${deletingItem.original_filename}` }))
    fireEvent.click(await screen.findByRole('button', { name: '删除发票' }))
    await waitFor(() => expect(api.deleteBatchItem).toHaveBeenCalledWith(batch.id, deletingItem.id))
  })

  it('groups sentinel-category exceptions as pending and never as droppable categories', async () => {
    renderLoaded()
    await uploadFile()
    const pending = screen.getByRole('region', { name: '待处理 分类' })
    const travel = screen.getByRole('region', { name: '交通费 分类' })
    expect(within(pending).getByText('未知发票.pdf')).toBeInTheDocument()
    expect(within(pending).getByText('待处理')).toBeInTheDocument()
    expect(within(pending).getByText('1 张待分类')).toBeInTheDocument()
    expect(within(pending).getByLabelText(`处理异常 ${exceptionItem.original_filename}`)).toBeInTheDocument()
    expect(within(travel).getByText('交通发票.pdf')).toBeInTheDocument()
    expect(within(travel).queryByText(/行程单.pdf/)).not.toBeInTheDocument()
    expect(screen.queryByText('还有 1 项未处理')).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: '待人工确认 分类' })).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: '无法读取-待处理 分类' })).not.toBeInTheDocument()
  })

  it('marks the entire unrecognized invoice entry red in the queue and pending list', async () => {
    renderLoaded()
    await uploadFile()

    const queue = screen.getByRole('complementary', { name: '上传队列' })
    const queueRow = within(queue).getByText(exceptionItem.original_filename).closest('.workbench-queue__row')
    const recognizedQueueRow = within(queue).getByText(autoItem.original_filename).closest('.workbench-queue__row')
    const pendingEntry = screen.getByRole('button', { name: `查看发票：${exceptionItem.original_filename}` }).closest('article')

    expect(queueRow).toHaveClass('workbench-queue__row--unrecognized')
    expect(recognizedQueueRow).not.toHaveClass('workbench-queue__row--unrecognized')
    expect(recognizedQueueRow?.querySelector('.workbench-queue__index svg')).toBeNull()
    expect(queueRow?.querySelector('.workbench-queue__index--attention svg')).toBeInTheDocument()
    expect(pendingEntry).toHaveClass('workbench-exception--unrecognized')
  })

  it('opens the matching invoice details directly from an exception entry', async () => {
    renderLoaded()
    await uploadFile()

    expect(screen.getByRole('complementary', { name: '发票详情' })).toHaveTextContent('选择一张发票查看和修改详情。')
    fireEvent.click(screen.getByRole('button', { name: `查看发票：${exceptionItem.original_filename}` }))

    expect(screen.getByAltText(`发票预览：${exceptionItem.original_filename}`)).toBeInTheDocument()
    expect(screen.getByLabelText('报销类目 *')).toHaveValue('')

    fireEvent.click(within(screen.getByRole('complementary', { name: '上传队列' })).getByRole('button', { name: `1${autoItem.original_filename}¥48.00` }))
    fireEvent.click(screen.getByRole('button', { name: `查看发票：${exceptionItem.original_filename}` }).closest('article')!.querySelector('.workbench-exception__actions')!)
    expect(screen.getByAltText(`发票预览：${exceptionItem.original_filename}`)).toBeInTheDocument()
  })

  it('shows and locates the invoice that blocks submission because its amount is missing', async () => {
    const missingAmountItem = {
      ...autoItem,
      id: 'item-missing-amount',
      original_filename: '26449123471000331072-电子发票.pdf',
      media_type: 'application/pdf' as const,
      recognition_method: 'pdf_text' as const,
      requires_manual_review: false,
      classification_category: '差旅费',
      matched_item_type_keys: ['铁路电子客票'],
      amount_cents: null,
      amount_verification_status: 'missing' as const,
    }
    api.fetchBatches.mockResolvedValue({ batches: [{ ...batch, item_count: 2 }] })
    renderLoaded({ batch, items: [autoItem, missingAmountItem], exceptions: [] }, { activeBatchId: batch.id })

    expect(await screen.findByRole('button', { name: '1 张缺少金额，点击定位' })).toBeInTheDocument()
    const summary = screen.getByRole('group', { name: '批次摘要' })
    const amountCard = summary.querySelector<HTMLElement>('[data-summary-id="reimbursement-total"]')
    if (!amountCard) throw new Error('报销金额摘要卡不存在')
    expect(amountCard).toHaveAttribute('data-summary-state', 'unknown')
    expect(within(amountCard).getByText('金额待补齐')).toBeInTheDocument()
    expect(within(amountCard).queryByText('¥48.00')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '提交飞书费用报销' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: '1 张缺少金额，点击定位' }))

    expect(await screen.findByText('未识别到铁路电子客票票价，请手动填写金额。')).toBeInTheDocument()
    expect(screen.getByLabelText('金额（元）*')).toHaveValue('')
  })

  it('explains that a railway electronic ticket amount came from its fare', async () => {
    const railwayItem = {
      ...autoItem,
      id: 'item-railway-fare',
      original_filename: '26449123471000331072-电子发票.pdf',
      media_type: 'application/pdf' as const,
      recognition_method: 'pdf_text' as const,
      requires_manual_review: false,
      classification_category: '差旅费',
      matched_item_type_keys: ['铁路电子客票'],
      amount_cents: 26_100,
      amount_verification_status: 'verified' as const,
    }
    renderLoaded({ batch, items: [railwayItem], exceptions: [] })
    await uploadFile()
    openDetail(railwayItem.original_filename)

    expect(screen.getByText('金额已从铁路电子客票票价读取。')).toBeInTheDocument()
  })

  it('asks before closing or switching away from unsaved invoice details', async () => {
    renderLoaded()
    await uploadFile()
    openDetail(autoItem.original_filename)
    fireEvent.change(screen.getByLabelText('金额（元）*'), { target: { value: '88.00' } })

    fireEvent.click(screen.getByRole('button', { name: '取消选择当前发票' }))
    const closeDialog = await screen.findByRole('dialog', { name: '放弃未保存的发票信息？' })
    fireEvent.click(within(closeDialog).getByRole('button', { name: '取消' }))
    expect(screen.getByLabelText('金额（元）*')).toHaveValue('88.00')

    fireEvent.click(within(screen.getByRole('complementary', { name: '上传队列' })).getByText(exceptionItem.original_filename).closest('button')!)
    const switchDialog = await screen.findByRole('dialog', { name: '放弃未保存的发票信息？' })
    fireEvent.click(within(switchDialog).getByRole('button', { name: '放弃并继续' }))
    expect(await screen.findByAltText(`发票预览：${exceptionItem.original_filename}`)).toBeInTheDocument()
  })

  it('asks before starting a new batch with unsaved invoice details', async () => {
    const onActiveBatchChange = vi.fn()
    renderLoaded(undefined, { onActiveBatchChange })
    await uploadFile()
    openDetail(autoItem.original_filename)
    fireEvent.change(await screen.findByLabelText(/^备注/), { target: { value: '尚未保存的用途说明' } })

    fireEvent.click(screen.getByRole('button', { name: '新建批次' }))
    const dialog = await screen.findByRole('dialog', { name: '放弃未保存的发票信息？' })
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))

    expect(screen.getByLabelText(/^备注/)).toHaveValue('尚未保存的用途说明')
    expect(onActiveBatchChange).not.toHaveBeenLastCalledWith(null)
  })

  it('deletes an unresolved item from its exception row', async () => {
    const afterDelete = { batch, items: [autoItem], exceptions: [] }
    api.deleteBatchItem.mockResolvedValue({ deleted: exceptionItem.id })
    renderLoaded()
    api.fetchBatch.mockResolvedValueOnce({ batch, items: [autoItem, exceptionItem], exceptions: [exception] }).mockResolvedValueOnce(afterDelete)
    await uploadFile()

    fireEvent.click(screen.getByRole('button', { name: `删除未处理项：${exceptionItem.original_filename}` }))
    expect(await screen.findByRole('heading', { name: '删除发票' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '删除发票' }))

    await waitFor(() => expect(api.deleteBatchItem).toHaveBeenCalledWith(batch.id, exceptionItem.id))
    expect(screen.queryByRole('region', { name: '待处理 分类' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: `删除未处理项：${exceptionItem.original_filename}` })).not.toBeInTheDocument()
  })

  it('opens the selected invoice preview in a large modal', async () => {
    const pdfItem: BatchItem = { ...autoItem, media_type: 'application/pdf', recognition_method: 'pdf_text', requires_manual_review: false }
    renderLoaded({ batch, items: [pdfItem], exceptions: [] })
    await uploadFile()

    openDetail(pdfItem.original_filename)
    fireEvent.click(screen.getByRole('button', { name: `放大查看：${pdfItem.original_filename}` }))

    expect(screen.getByRole('dialog', { name: `查看发票：${pdfItem.original_filename}` })).toBeInTheDocument()
    expect(screen.getByRole('img', { name: `放大发票预览：${pdfItem.original_filename}` })).toHaveAttribute('src', '/readable-preview.png')
    expect(within(screen.getByRole('dialog')).getByRole('link', { name: '查看原 PDF（全部页）' })).toHaveAttribute('href', '/preview.pdf')
    fireEvent.click(screen.getByRole('button', { name: '关闭弹窗' }))
    expect(screen.queryByRole('dialog', { name: `查看发票：${pdfItem.original_filename}` })).not.toBeInTheDocument()
  })

  it('opens an unrecognized invoice preview directly from its pending card', async () => {
    renderLoaded({ batch, items: [exceptionItem], exceptions: [exception] })
    await uploadFile()

    fireEvent.click(screen.getByRole('button', { name: `放大预览：${exceptionItem.original_filename}` }))

    expect(screen.getByRole('dialog', { name: `查看发票：${exceptionItem.original_filename}` })).toBeInTheDocument()
    expect(screen.getByRole('img', { name: `放大发票预览：${exceptionItem.original_filename}` })).toHaveAttribute('src', '/preview.pdf')
  })

  it('shows a retry and original-PDF fallback when the high-resolution preview fails', async () => {
    const pdfItem: BatchItem = { ...autoItem, media_type: 'application/pdf', recognition_method: 'pdf_text', requires_manual_review: false }
    renderLoaded({ batch, items: [pdfItem], exceptions: [] })
    await uploadFile()
    openDetail(pdfItem.original_filename)

    fireEvent.error(screen.getByRole('img', { name: `发票预览：${pdfItem.original_filename}` }))

    expect(screen.getByRole('alert')).toHaveTextContent('PDF 高清预览暂时失败')
    expect(screen.getByRole('link', { name: '查看原 PDF（全部页）' })).toHaveAttribute('href', '/preview.pdf')
    fireEvent.click(screen.getByRole('button', { name: '重试高清预览' }))
    expect(screen.getByRole('img', { name: `发票预览：${pdfItem.original_filename}` })).toHaveAttribute('src', '/readable-preview.png?retry=1')
  })

  it('fits image invoices inside the centered detail preview before opening the large view', async () => {
    renderLoaded({ batch, items: [autoItem], exceptions: [] })
    await uploadFile()

    openDetail(autoItem.original_filename)

    const preview = screen.getByRole('img', { name: `发票预览：${autoItem.original_filename}` })
    expect(preview).toHaveClass('workbench-preview--image')
    expect(preview).toHaveAttribute('src', '/preview.pdf')
    expect(preview.tagName).toBe('IMG')
  })

  it('shows empty categories as immediate drop targets without hiding them behind another view', async () => {
    renderLoaded({ batch, items: [autoItem], exceptions: [] })
    await uploadFile()

    const officeTarget = screen.getByRole('button', { name: /办公费0 张/ })
    expect(officeTarget).toBeVisible()
    fireEvent.click(officeTarget)
    expect(screen.getByRole('region', { name: '办公费 分类' })).toHaveTextContent('拖到此处调整分类')
  })

  it('shows one occupied category at a time and follows queue selection', async () => {
    const officeItem = { ...autoItem, id: 'item-office', original_filename: '办公发票.pdf', classification_category: '办公费', classification_status: 'confirmed' as const, sort_order: 1 }
    renderLoaded({ batch, items: [autoItem, officeItem], exceptions: [] })
    await uploadFile()

    expect(screen.getByRole('button', { name: /交通费1 张/ })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('region', { name: '交通费 分类' })).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: '办公费 分类' })).not.toBeInTheDocument()

    openDetail(officeItem.original_filename)

    expect(screen.getByRole('button', { name: /办公费1 张/ })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('region', { name: '办公费 分类' })).toHaveTextContent(officeItem.original_filename)
    expect(screen.queryByRole('region', { name: '交通费 分类' })).not.toBeInTheDocument()
  })

  it('moves an invoice from the application context menu', async () => {
    api.reclassifyItems.mockResolvedValue({ batch, items: [{ ...autoItem, classification_category: '办公费', classification_status: 'confirmed' }], exceptions: [] })
    renderLoaded({ batch, items: [autoItem], exceptions: [] })
    await uploadFile()

    const card = within(screen.getByRole('region', { name: '交通费 分类' })).getByText(autoItem.original_filename).closest('article')!
    fireEvent.contextMenu(card, { clientX: 180, clientY: 220 })
    const menu = screen.getByRole('menu', { name: `操作发票“${autoItem.original_filename}”` })
    expect(within(menu).getByRole('menuitemradio', { name: /交通费.*当前/ })).toBeDisabled()
    fireEvent.click(within(menu).getByRole('menuitemradio', { name: '办公费' }))

    await waitFor(() => expect(api.reclassifyItems).toHaveBeenCalledWith(batch.id, [autoItem.id], '办公费'))
    expect(screen.queryByRole('menu', { name: `操作发票“${autoItem.original_filename}”` })).not.toBeInTheDocument()
    await waitFor(() => expect(within(screen.getByRole('region', { name: '办公费 分类' })).getByText(autoItem.original_filename).closest('button')).toHaveFocus())
  })

  it('opens and closes the category menu from the keyboard', async () => {
    renderLoaded({ batch, items: [autoItem], exceptions: [] }, { categories: ['交通费', '办公费', '快递费'] })
    await uploadFile()

    const cardButton = within(screen.getByRole('region', { name: '交通费 分类' })).getByText(autoItem.original_filename).closest('button')!
    cardButton.focus()
    fireEvent.keyDown(cardButton, { key: 'F10', shiftKey: true })
    const menu = screen.getByRole('menu', { name: `操作发票“${autoItem.original_filename}”` })
    const office = within(menu).getByRole('menuitemradio', { name: '办公费' })
    const delivery = within(menu).getByRole('menuitemradio', { name: '快递费' })
    expect(office).toHaveFocus()
    fireEvent.keyDown(office, { key: 'ArrowDown' })
    expect(delivery).toHaveFocus()
    fireEvent.keyDown(delivery, { key: 'Home' })
    expect(office).toHaveFocus()

    fireEvent.keyDown(office, { key: 'Escape' })
    expect(screen.queryByRole('menu', { name: `操作发票“${autoItem.original_filename}”` })).not.toBeInTheDocument()
    await waitFor(() => expect(cardButton).toHaveFocus())
  })

  it('focuses the delete action when every category option is already selected', async () => {
    renderLoaded({ batch, items: [autoItem], exceptions: [] }, { categories: ['交通费'] })
    await uploadFile()

    const cardButton = within(screen.getByRole('region', { name: '交通费 分类' })).getByText(autoItem.original_filename).closest('button')!
    cardButton.focus()
    fireEvent.keyDown(cardButton, { key: 'F10', shiftKey: true })

    const menu = screen.getByRole('menu', { name: `操作发票“${autoItem.original_filename}”` })
    expect(within(menu).getByRole('menuitem', { name: '删除所选项目' })).toHaveFocus()
  })

  it('cancels all selected invoices across pending and classified sections', async () => {
    const confirmedItem = { ...autoItem, id: 'item-confirmed', original_filename: '已分类发票.pdf', classification_category: '办公费', classification_status: 'confirmed' as const, sort_order: 2 }
    renderLoaded({ batch, items: [autoItem, exceptionItem, confirmedItem], exceptions: [exception] })
    await uploadFile()

    const cancelAll = screen.getByRole('button', { name: '取消全选' })
    expect(cancelAll).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: '全选发票' }))

    expect(screen.getByText('3 张已选')).toBeInTheDocument()
    for (const item of [autoItem, exceptionItem, confirmedItem]) {
      expect(screen.getAllByRole('checkbox', { name: `选择发票：${item.original_filename}` })[0]).toBeChecked()
    }

    fireEvent.click(cancelAll)

    expect(screen.queryByText('3 张已选')).not.toBeInTheDocument()
    for (const item of [autoItem, exceptionItem, confirmedItem]) {
      expect(screen.getAllByRole('checkbox', { name: `选择发票：${item.original_filename}` })[0]).not.toBeChecked()
    }
    expect(cancelAll).toBeDisabled()
  })

  it('bulk reclassifies pending, automatic, and already classified invoices from a right click', async () => {
    const confirmedItem = { ...autoItem, id: 'item-confirmed', original_filename: '已分类发票.pdf', classification_category: '办公费', classification_status: 'confirmed' as const, sort_order: 2 }
    const alreadyTargetedItem = { ...autoItem, id: 'item-targeted', original_filename: '已在快递费.pdf', classification_category: '快递费', classification_status: 'confirmed' as const, sort_order: 3 }
    const nextItems = [autoItem, exceptionItem, confirmedItem].map((item) => ({ ...item, classification_category: '快递费', classification_status: 'confirmed' as const })).concat(alreadyTargetedItem)
    api.reclassifyItems.mockResolvedValue({ batch, items: nextItems, exceptions: [{ ...exception, status: 'resolved', resolved_category: '快递费' }] })
    renderLoaded({ batch, items: [autoItem, exceptionItem, confirmedItem, alreadyTargetedItem], exceptions: [exception] }, { categories: ['交通费', '办公费', '快递费'] })
    await uploadFile()

    for (const item of [autoItem, exceptionItem, confirmedItem, alreadyTargetedItem]) fireEvent.click(screen.getAllByRole('checkbox', { name: `选择发票：${item.original_filename}` })[0]!)
    expect(screen.getByText('4 张已选')).toBeInTheDocument()
    const queue = screen.getByRole('complementary', { name: '上传队列' })
    fireEvent.contextMenu(within(queue).getByText(autoItem.original_filename).closest('.workbench-queue__row')!, { clientX: 240, clientY: 180 })
    const menu = screen.getByRole('menu', { name: '操作已选 4 张发票' })
    fireEvent.click(within(menu).getByRole('menuitemradio', { name: '快递费' }))

    await waitFor(() => expect(api.reclassifyItems).toHaveBeenCalledWith(batch.id, [autoItem.id, exceptionItem.id, confirmedItem.id], '快递费'))
    expect(await screen.findByText('已将 3 张发票归入“快递费”。')).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: '待处理 分类' })).not.toBeInTheDocument()
  })

  it('deletes all selected invoices from the right-click menu after confirmation', async () => {
    const selectedItems = [autoItem, exceptionItem]
    api.deleteBatchItem.mockResolvedValue({ deleted: 'item' })
    renderLoaded({ batch, items: selectedItems, exceptions: [exception] })
    api.fetchBatch.mockResolvedValueOnce({ batch, items: selectedItems, exceptions: [exception] }).mockResolvedValueOnce({ batch, items: [], exceptions: [] })
    await uploadFile()

    fireEvent.click(screen.getByRole('button', { name: '全选发票' }))
    const queue = screen.getByRole('complementary', { name: '上传队列' })
    fireEvent.contextMenu(within(queue).getByText(autoItem.original_filename).closest('.workbench-queue__row')!, { clientX: 240, clientY: 180 })
    const menu = screen.getByRole('menu', { name: '操作已选 2 张发票' })
    fireEvent.click(within(menu).getByRole('menuitem', { name: '删除所选项目' }))

    expect(await screen.findByRole('heading', { name: '删除所选发票' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '删除所选项目' }))

    await waitFor(() => expect(api.deleteBatchItem).toHaveBeenNthCalledWith(1, batch.id, autoItem.id))
    expect(api.deleteBatchItem).toHaveBeenNthCalledWith(2, batch.id, exceptionItem.id)
    expect(await screen.findByText('已从当前批次删除 2 张所选发票。')).toBeInTheDocument()
    expect(screen.queryByText('2 张已选')).not.toBeInTheDocument()
  })

  it('blocks batch switching and refresh while selected invoices are being deleted', async () => {
    let finishDelete!: (value: { deleted: string }) => void
    api.fetchBatches.mockResolvedValue({ batches: [{ ...batch, item_count: 1 }] })
    api.deleteBatchItem.mockImplementation(() => new Promise((resolve) => { finishDelete = resolve }))
    renderLoaded({ batch, items: [autoItem], exceptions: [] })
    api.fetchBatch.mockResolvedValueOnce({ batch, items: [autoItem], exceptions: [] }).mockResolvedValueOnce({ batch, items: [], exceptions: [] })
    await uploadFile()
    fireEvent.click(screen.getByText('切换报销批次（1）'))
    fireEvent.click(screen.getByRole('button', { name: '全选发票' }))
    const queue = screen.getByRole('complementary', { name: '上传队列' })
    fireEvent.contextMenu(within(queue).getByText(autoItem.original_filename).closest('.workbench-queue__row')!)
    fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: '删除所选项目' }))
    fireEvent.click(await screen.findByRole('button', { name: '删除所选项目' }))

    await waitFor(() => expect(api.deleteBatchItem).toHaveBeenCalledWith(batch.id, autoItem.id))
    expect(screen.getByRole('button', { name: '新建批次' })).toBeDisabled()
    expect(screen.getByRole('button', { name: /打开：未命名批次/ })).toBeDisabled()
    expect(screen.getByRole('button', { name: '刷新' })).toBeDisabled()

    finishDelete({ deleted: autoItem.id })
    expect(await screen.findByText('已从当前批次删除 1 张所选发票。')).toBeInTheDocument()
  })

  it('renders a pointer-following overlay while a keyboard drag is active', async () => {
    renderLoaded({ batch, items: [autoItem], exceptions: [] })
    await uploadFile()

    const handle = screen.getByRole('button', { name: `拖动 ${autoItem.original_filename} 以调整分类` })
    fireEvent.keyDown(handle, { key: ' ', code: 'Space' })
    expect(screen.getByText('移动分类')).toBeInTheDocument()
  })

  it('keeps a large category list in the direct-drop region', async () => {
    const categories = ['交通费', ...Array.from({ length: 200 }, (_, index) => `自定义类别 ${index + 1}`)]
    renderLoaded({ batch, items: [autoItem], exceptions: [] }, { categories })
    await uploadFile()

    expect(screen.getByRole('button', { name: /自定义类别 2000 张/ })).toBeVisible()
  })

  it('moves the whole checked selection when dragging any checked invoice', () => {
    const second = { ...autoItem, id: 'item-second', original_filename: '第二张发票.pdf' }
    const third = { ...autoItem, id: 'item-third', original_filename: '第三张发票.pdf' }

    expect(dragSelectionItems([autoItem, second, third], new Set([autoItem.id, second.id]), second.id).map((item) => item.id)).toEqual([autoItem.id, second.id])
    expect(dragSelectionItems([autoItem, second, third], new Set([autoItem.id, second.id]), third.id).map((item) => item.id)).toEqual([third.id])
  })

  it('prefers the category directly under the pointer over a closer large drop area', () => {
    const rect = (x: number, y: number, width: number, height: number) => ({ x, y, width, height, top: y, left: x, right: x + width, bottom: y + height })
    const origin = { id: 'batch-category:交通费' }
    const target = { id: 'batch-category-tab:招待费' }
    const args = {
      collisionRect: rect(350, 220, 290, 80),
      droppableContainers: [origin, target],
      droppableRects: new Map([[origin.id, rect(350, 210, 290, 240)], [target.id, rect(500, 100, 140, 52)]]),
      pointerCoordinates: { x: 570, y: 125 },
    } as unknown as Parameters<CollisionDetection>[0]

    expect(closestCenter(args)[0]?.id).toBe(origin.id)
    expect(pointerFirstCollisionDetection(args)[0]?.id).toBe(target.id)
  })

  it('optimistically reclassifies on drag and calls the batch item API', async () => {
    let items = [autoItem]
    const onChange = (update: (current: BatchItem[]) => BatchItem[]) => { items = update(items) }
    const request = vi.fn(async () => ({ item: { ...autoItem, classification_category: '办公费' }, resolvedException: null }))
    await expect(persistBatchItemReclassification({ batchId: batch.id, itemId: autoItem.id, previousItem: autoItem, category: '办公费', onChange, onError: vi.fn(), request })).resolves.toBe(true)
    expect(request).toHaveBeenCalledWith(batch.id, autoItem.id, '办公费')
    expect(items[0].classification_category).toBe('办公费')
  })

  it('restores the complete exception classification after a failed optimistic reclassify', async () => {
    let items = [exceptionItem]
    const onChange = (update: (current: BatchItem[]) => BatchItem[]) => { items = update(items) }
    await expect(persistBatchItemReclassification({ batchId: batch.id, itemId: exceptionItem.id, previousItem: exceptionItem, category: '交通费', onChange, onError: vi.fn(), request: vi.fn(async () => { throw new Error('网络失败') }) })).resolves.toBe(false)
    expect(items[0]).toMatchObject({ classification_category: '待人工确认', classification_status: 'exception' })
  })

  it('removes the server-resolved exception from local state after drag reclassification', () => {
    const next = applyReclassificationResponse({ batch, items: [autoItem, exceptionItem], exceptions: [exception] }, { item: { ...exceptionItem, classification_category: '交通费', classification_status: 'confirmed' }, resolvedException: { ...exception, status: 'resolved', resolved_category: '交通费' } })
    expect(next.items.find((item) => item.id === exceptionItem.id)).toMatchObject({ classification_category: '交通费', classification_status: 'confirmed' })
    expect(next.exceptions).toEqual([])
  })

  it('keeps export disabled and shows uploaded exceptions when the authoritative refresh fails', async () => {
    api.createBatch.mockResolvedValue({ batch })
    api.uploadBatchItems.mockResolvedValue({ items: [autoItem, exceptionItem], exceptions: [exception] })
    api.fetchBatch.mockRejectedValue(new Error('刷新失败'))
    render(<Workbench categories={['交通费', '办公费']} />)
    const input = uploadInput()
    fireEvent.change(input, { target: { files: [new File(['invoice'], 'invoice.pdf', { type: 'application/pdf' })] } })
    fireEvent.click(screen.getByRole('button', { name: '创建批次并自动分类' }))
    await screen.findByText(/刷新失败；当前批次操作保持禁用。/)
    expect(within(screen.getByRole('region', { name: '待处理 分类' })).getByText('未知发票.pdf')).toBeInTheDocument()
    expect(screen.queryByText('还有 1 项未处理')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '同时导出 Excel 和 PDF' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '追加并自动分类' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '正在处理…' })).toBeDisabled()
    openDetail(autoItem.original_filename)
    expect(screen.getByLabelText('金额（元）*')).toBeDisabled()
  })

  it('resolves a single-candidate exception by sending its item type with the default setting', async () => {
    api.resolveException.mockResolvedValue({ exception: { ...exception, status: 'resolved', resolved_category: '交通费' }, item: { ...exceptionItem, classification_category: '交通费', classification_status: 'confirmed' } })
    const onRefresh = vi.fn(async () => {})
    renderLoaded(undefined, { onRefresh })
    await uploadFile()
    expect(screen.getByRole('button', { name: '同时导出 Excel 和 PDF' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '解决异常' })).toBeDisabled()
    selectChoice(screen.getByLabelText(`处理异常 ${exceptionItem.original_filename}`), '交通费')
    fireEvent.click(screen.getByLabelText('设为以后默认'))
    fireEvent.click(screen.getByRole('button', { name: '解决异常' }))
    await waitFor(() => expect(api.resolveException).toHaveBeenCalledWith(batch.id, exception.id, { category: '交通费', applyAsDefault: true, itemTypeKey: '交通服务' }))
    expect(onRefresh).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: '同时导出 Excel 和 PDF' })).toBeDisabled()
  })

  it('refreshes the rule state and batch when a default rule is saved before reclassification fails', async () => {
    api.resolveException.mockRejectedValue(Object.assign(new Error('规则已保存，但待确认项目自动重算失败；请稍后重试。'), { status: 503 }))
    const onRefresh = vi.fn(async () => {})
    renderLoaded(undefined, { onRefresh })
    await uploadFile()
    selectChoice(screen.getByLabelText(`处理异常 ${exceptionItem.original_filename}`), '交通费')
    fireEvent.click(screen.getByLabelText('设为以后默认'))
    fireEvent.click(screen.getByRole('button', { name: '解决异常' }))

    await waitFor(() => expect(onRefresh).toHaveBeenCalledTimes(1))
    expect(api.fetchBatch).toHaveBeenCalledWith(batch.id)
    expect(await screen.findByText(/异常处理和规则调整已保存并自动备份/)).toBeInTheDocument()
    expect(screen.queryByText('处理异常失败')).not.toBeInTheDocument()
  })

  it('lets the reviewer choose which item type receives a new default when several matched', async () => {
    const multiCandidateException: Exception = { ...exception, item_type_candidates: [{ key: '餐饮服务', default_category: '业务招待费' }, { key: '住宿服务', default_category: '差旅费' }] }
    const payload = { batch, items: [autoItem, exceptionItem], exceptions: [multiCandidateException] }
    api.resolveException.mockResolvedValue({ exception: { ...multiCandidateException, status: 'resolved', resolved_category: '交通费' }, item: { ...exceptionItem, classification_category: '交通费', classification_status: 'confirmed' } })
    renderLoaded(payload)
    await uploadFile()

    fireEvent.click(screen.getByLabelText('设为以后默认'))
    selectChoice(screen.getByLabelText(`处理异常 ${exceptionItem.original_filename}`), '交通费')
    const itemTypeSelect = screen.getByLabelText('为以后默认选择开票项目')
    expect(itemTypeSelect).toHaveValue('餐饮服务')
    selectChoice(itemTypeSelect, '住宿服务')
    fireEvent.click(screen.getByRole('button', { name: '解决异常' }))

    await waitFor(() => expect(api.resolveException).toHaveBeenCalledWith(batch.id, multiCandidateException.id, { category: '交通费', applyAsDefault: true, itemTypeKey: '住宿服务' }))
  })

  it('does not offer a default setting when no item type matched the invoice', async () => {
    const noCandidateException: Exception = { ...exception, item_type_candidates: [] }
    renderLoaded({ batch, items: [autoItem, exceptionItem], exceptions: [noCandidateException] })
    await uploadFile()

    expect(screen.queryByLabelText('设为以后默认')).not.toBeInTheDocument()
  })

  it('does not offer a merge action for a historical unpaired itinerary', async () => {
    const itineraryExceptionItem: BatchItem = { ...itinerary, paired_item_id: null, classification_status: 'exception', classification_category: '待人工确认' }
    const itineraryException: Exception = { ...exception, id: 'exception-itinerary', batch_item_id: itineraryExceptionItem.id, reason: '行程单合并功能已停用，请从当前批次删除该行程单' }
    const payload = { batch, items: [autoItem, itineraryExceptionItem], exceptions: [itineraryException] }
    renderLoaded(payload)
    await uploadFile()

    expect(screen.queryByLabelText('设为以后默认')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '确认是同一笔' })).not.toBeInTheDocument()
    expect(screen.getByText('历史行程单，不参与报销合并')).toBeInTheDocument()
    expect(api.resolveException).not.toHaveBeenCalled()
  })

  it('saves a changed export order and downloads both final files', async () => {
    const secondItem = { ...autoItem, id: exceptionItem.id, original_filename: exceptionItem.original_filename, classification_category: '办公费', sort_order: 1 }
    const payload: { batch: Batch; items: BatchItem[]; exceptions: Exception[] } = { batch, items: [autoItem, secondItem], exceptions: [] }
    api.reorderItems.mockResolvedValue({ items: [{ ...secondItem, sort_order: 0 }, { ...autoItem, sort_order: 1 }] })
    api.downloadBatchExport.mockResolvedValue(new Blob(['export']))
    renderLoaded(payload)
    await uploadFile()
    openDetail(autoItem.original_filename)
    fireEvent.click(screen.getAllByRole('button', { name: '下移' }).find((button) => !button.hasAttribute('disabled'))!)
    await waitFor(() => expect(api.reorderItems).toHaveBeenCalledWith(batch.id, ['item-exception', 'item-auto']))
    fireEvent.click(screen.getByRole('button', { name: '同时导出 Excel 和 PDF' }))
    await waitFor(() => expect(api.downloadBatchExport).toHaveBeenCalledWith(batch.id, 'xlsx'))
    await waitFor(() => expect(api.downloadBatchExport).toHaveBeenCalledWith(batch.id, 'pdf'))
    expect(api.downloadBatchExport).toHaveBeenCalledTimes(2)
  })

  it('copies the reimbursement user, total, and per-category details with readable line breaks', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    vi.stubGlobal('navigator', { clipboard: { writeText } })
    const travelItems: BatchItem[] = [
      { ...autoItem, id: 'travel-1', classification_category: '差旅费', amount_cents: 7000, sort_order: 1 },
      { ...autoItem, id: 'travel-2', classification_category: '差旅费', amount_cents: 5050, sort_order: 2 },
    ]
    renderLoaded({ batch, items: [autoItem, ...travelItems], exceptions: [] }, { categories: ['交通费', '差旅费', '招待费'], currentUserName: '张三' })
    await uploadFile()

    fireEvent.click(screen.getByRole('button', { name: '一键复制信息' }))

    await waitFor(() => expect(writeText).toHaveBeenCalledWith([
      '报销人：张三',
      '报销总金额：¥168.50',
      '发票总数：共 3 张发票',
      '',
      '分类明细：',
      '交通费：¥48.00，共 1 张发票',
      '差旅费：¥120.50，共 2 张发票',
    ].join('\n')))
    expect(screen.getByText('已复制报销信息。')).toBeInTheDocument()
  })

  it('disables other batch mutations while an export download is in progress', async () => {
    const payload: { batch: Batch; items: BatchItem[]; exceptions: Exception[] } = { batch, items: [autoItem], exceptions: [] }
    let finishDownload!: (value: Blob) => void
    api.downloadBatchExport.mockImplementationOnce(() => new Promise((resolve) => { finishDownload = resolve })).mockResolvedValueOnce(new Blob(['pdf']))
    renderLoaded(payload)
    await uploadFile()

    openDetail(autoItem.original_filename)
    fireEvent.click(screen.getByRole('button', { name: '同时导出 Excel 和 PDF' }))
    await waitFor(() => expect(api.downloadBatchExport).toHaveBeenCalledWith(batch.id, 'xlsx'))
    const summary = screen.getByRole('group', { name: '批次摘要' })
    expect(within(summary).getByText('还不能提交飞书审批')).toBeInTheDocument()
    fireEvent.click(within(summary).getByRole('button', { name: '当前批次说明' }))
    expect(await screen.findByRole('tooltip', { name: '当前批次说明' })).toHaveTextContent('等待当前保存、上传或导出操作完成')
    expect(screen.getByRole('button', { name: '追加并自动分类' })).toBeDisabled()
    expect(screen.getByLabelText('金额（元）*')).toBeDisabled()
    expect(screen.getByRole('button', { name: `删除文件：${autoItem.original_filename}` })).toBeDisabled()

    finishDownload(new Blob(['export']))
    await waitFor(() => expect(uploadInput()).toBeEnabled())
  })

  it('keeps export disabled until a pending reorder is committed', async () => {
    const secondItem = { ...autoItem, id: exceptionItem.id, original_filename: exceptionItem.original_filename, classification_category: '办公费', sort_order: 1 }
    const payload: { batch: Batch; items: BatchItem[]; exceptions: Exception[] } = { batch, items: [autoItem, secondItem], exceptions: [] }
    let resolveReorder: ((value: { items: BatchItem[] }) => void) | undefined
    api.reorderItems.mockImplementation(() => new Promise((resolve) => { resolveReorder = resolve }))
    renderLoaded(payload)
    await uploadFile()

    openDetail(autoItem.original_filename)
    fireEvent.click(screen.getAllByRole('button', { name: '下移' }).find((button) => !button.hasAttribute('disabled'))!)
    await waitFor(() => expect(api.reorderItems).toHaveBeenCalledWith(batch.id, ['item-exception', 'item-auto']))
    expect(screen.getByRole('button', { name: '同时导出 Excel 和 PDF' })).toBeDisabled()

    resolveReorder?.({ items: [{ ...secondItem, sort_order: 0 }, { ...autoItem, sort_order: 1 }] })
    await waitFor(() => expect(screen.getByRole('button', { name: '同时导出 Excel 和 PDF' })).toBeEnabled())
  })

  it('drops a reorder response when another batch has become active', async () => {
    const nextBatch: Batch = { ...batch, id: 'batch-2', title: '八月报销' }
    const initialPayload: { batch: Batch; items: BatchItem[]; exceptions: Exception[] } = { batch, items: [autoItem, { ...exceptionItem, classification_category: '办公费', classification_status: 'confirmed' }], exceptions: [] }
    const nextPayload: { batch: Batch; items: BatchItem[]; exceptions: Exception[] } = { batch: nextBatch, items: [{ ...autoItem, id: 'item-next', batch_id: nextBatch.id, original_filename: '八月交通发票.pdf' }], exceptions: [] }
    let resolveReorder: ((value: { items: BatchItem[] }) => void) | undefined
    const onActiveBatchChange = vi.fn()
    api.fetchBatches.mockResolvedValue({ batches: [{ ...batch, item_count: 2 }, { ...nextBatch, item_count: 1 }] })
    api.fetchBatch.mockImplementation((batchId: string) => Promise.resolve(batchId === nextBatch.id ? nextPayload : initialPayload))
    api.reorderItems.mockImplementation(() => new Promise((resolve) => { resolveReorder = resolve }))
    const rendered = render(<Workbench activeBatchId={batch.id} categories={['交通费', '办公费']} onActiveBatchChange={onActiveBatchChange} />)

    await screen.findByRole('button', { name: `拖动 ${autoItem.original_filename} 以调整分类` })
    openDetail(autoItem.original_filename)
    fireEvent.click(screen.getAllByRole('button', { name: '下移' }).find((button) => !button.hasAttribute('disabled'))!)
    await waitFor(() => expect(api.reorderItems).toHaveBeenCalledWith(batch.id, ['item-exception', 'item-auto']))
    fireEvent.click(screen.getByRole('button', { name: /打开：八月报销/ }))
    expect(onActiveBatchChange).toHaveBeenCalledWith(nextBatch.id)
    rendered.rerender(<Workbench activeBatchId={nextBatch.id} categories={['交通费', '办公费']} onActiveBatchChange={onActiveBatchChange} />)
    expect((await screen.findAllByText('八月交通发票.pdf')).length).toBeGreaterThan(0)

    resolveReorder?.({ items: [{ ...exceptionItem, classification_category: '办公费', classification_status: 'confirmed', sort_order: 0 }, { ...autoItem, sort_order: 1 }] })
    await waitFor(() => expect(screen.getAllByText('八月交通发票.pdf').length).toBeGreaterThan(0))
    expect(screen.queryByText('未知发票.pdf')).not.toBeInTheDocument()
  })

  it('prevents switching batches while an invoice upload is in flight', async () => {
    const nextBatch: Batch = { ...batch, id: 'batch-2', title: '八月报销' }
    const initialPayload = { batch, items: [autoItem], exceptions: [] }
    const nextPayload = { batch: nextBatch, items: [{ ...autoItem, id: 'item-next', batch_id: nextBatch.id, original_filename: '八月交通发票.pdf' }], exceptions: [] }
    let resolveUpload: ((value: { items: BatchItem[]; exceptions: Exception[] }) => void) | undefined
    const onActiveBatchChange = vi.fn()
    api.fetchBatches.mockResolvedValue({ batches: [{ ...batch, item_count: 1 }, { ...nextBatch, item_count: 1 }] })
    api.fetchBatch.mockImplementation((batchId: string) => Promise.resolve(batchId === nextBatch.id ? nextPayload : initialPayload))
    api.uploadBatchItems.mockImplementation(() => new Promise((resolve) => { resolveUpload = resolve }))
    render(<Workbench activeBatchId={batch.id} categories={['交通费']} onActiveBatchChange={onActiveBatchChange} />)

    await screen.findByRole('button', { name: '追加并自动分类' })
    fireEvent.change(uploadInput(), { target: { files: [new File(['stale upload'], 'stale-upload.pdf', { type: 'application/pdf' })] } })
    fireEvent.click(screen.getByRole('button', { name: '追加并自动分类' }))
    await waitFor(() => expect(api.uploadBatchItems).toHaveBeenCalledWith(batch.id, [expect.objectContaining({ name: 'stale-upload.pdf' })]))

    expect(screen.getByRole('button', { name: /打开：八月报销/ })).toBeDisabled()
    expect(onActiveBatchChange).not.toHaveBeenCalledWith(nextBatch.id)
    const itineraryInput = document.querySelector<HTMLInputElement>('.workbench-itinerary-file-input .file-input-native')
    expect(itineraryInput).toBeDisabled()
    expect(screen.getByRole('button', { name: '其他附件上传区' })).toHaveAttribute('aria-disabled', 'true')

    resolveUpload?.({ items: [{ ...autoItem, id: 'item-stale', original_filename: 'stale-upload.pdf' }], exceptions: [] })
    await waitFor(() => expect(screen.getByRole('button', { name: '追加并自动分类' })).toBeDisabled())

    // The refresh after upload is authoritative.  Do not keep an optimistic
    // upload result when the server's current batch does not contain it.
    expect(screen.queryByText('stale-upload.pdf')).not.toBeInTheDocument()
  })
})

describe('Workbench duplicate warnings', () => {
  beforeEach(() => { vi.clearAllMocks(); api.fetchBatches.mockResolvedValue({ batches: [] }) })

  it('offers a keep-one choice for a same-batch duplicate pair and deletes the rejected invoice', async () => {
  const duplicate = { ...autoItem, id: 'item-duplicate', original_filename: '出租车票照片.jpg', duplicate_warning: { duplicate_of_item_id: autoItem.id, reason: '发票代码和号码相同' as const } }
  const payload = { batch, items: [autoItem, duplicate], exceptions: [] }
  api.fetchBatches.mockResolvedValue({ batches: [batch] })
  api.fetchBatch.mockResolvedValueOnce(payload).mockResolvedValueOnce({ batch, items: [autoItem], exceptions: [] })
  api.deleteBatchItem.mockResolvedValue({ deleted: duplicate.id })
  render(<ToastProvider eventName={EXPENSES_TOAST_EVENT}><Workbench activeBatchId={batch.id} categories={['交通费']} /></ToastProvider>)

  const pending = await screen.findByRole('region', { name: '待处理 分类' })
  expect(within(pending).getByText('疑似重复票据（1 组）')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '同时导出 Excel 和 PDF' })).toBeDisabled()
  const duplicateReview = screen.getByRole('group', { name: '重复票据只保留一张：交通发票.pdf 与 出租车票照片.jpg' })
  expect(within(duplicateReview).getByText('交通发票.pdf')).toBeInTheDocument()
  expect(within(duplicateReview).getByText('出租车票照片.jpg')).toBeInTheDocument()
  fireEvent.click(within(duplicateReview).getByRole('button', { name: '保留交通发票.pdf' }))
  expect(await screen.findByRole('heading', { name: '只保留交通发票.pdf' })).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '保留此张并删除另一张' }))

  await waitFor(() => expect(api.deleteBatchItem).toHaveBeenCalledWith(batch.id, duplicate.id))
  expect(await screen.findByText('已只保留“交通发票.pdf”，本组其余票据已删除。')).toBeInTheDocument()
  expect(screen.queryByText('疑似重复票据（1 组）')).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: '同时导出 Excel 和 PDF' })).toBeEnabled()
  expect(uploadInput()).toHaveAttribute('accept', expect.stringContaining('image/jpeg'))
  })

  it('groups three copies together and can keep a later invoice while deleting the other two', async () => {
  const later = { ...autoItem, id: 'item-later', original_filename: '后上传发票.pdf', sort_order: 1, duplicate_warning: { duplicate_of_item_id: autoItem.id, reason: '发票代码和号码相同' as const } }
  const third = { ...autoItem, id: 'item-third', original_filename: '第三张发票.pdf', sort_order: 2, duplicate_warning: { duplicate_of_item_id: autoItem.id, reason: '发票代码和号码相同' as const } }
  api.fetchBatches.mockResolvedValue({ batches: [batch] })
  api.fetchBatch.mockResolvedValueOnce({ batch, items: [autoItem, later, third], exceptions: [] }).mockResolvedValueOnce({ batch, items: [{ ...later, duplicate_warning: null }], exceptions: [] })
  api.deleteBatchItem.mockResolvedValue({ deleted: 'item' })
  render(<ToastProvider eventName={EXPENSES_TOAST_EVENT}><Workbench activeBatchId={batch.id} categories={['交通费']} /></ToastProvider>)

  expect(await screen.findByText('疑似重复票据（1 组）')).toBeInTheDocument()
  const duplicateReview = screen.getByRole('group', { name: '重复票据只保留一张：交通发票.pdf 与 后上传发票.pdf 与 第三张发票.pdf' })
  expect(within(duplicateReview).getAllByRole('button')).toHaveLength(3)
  fireEvent.click(within(duplicateReview).getByRole('button', { name: '保留后上传发票.pdf' }))
  expect(await screen.findByRole('heading', { name: '只保留后上传发票.pdf' })).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '保留此张并删除其余票据' }))

  await waitFor(() => expect(api.deleteBatchItem).toHaveBeenCalledTimes(2))
  expect(api.deleteBatchItem).toHaveBeenNthCalledWith(1, batch.id, autoItem.id)
  expect(api.deleteBatchItem).toHaveBeenNthCalledWith(2, batch.id, third.id)
  expect(await screen.findByText('已只保留“后上传发票.pdf”，本组其余票据已删除。')).toBeInTheDocument()
  expect(screen.queryByText('疑似重复票据（1 组）')).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: '同时导出 Excel 和 PDF' })).toBeEnabled()
  })

  it('automatically keeps the earliest uploaded invoice when duplicate sort orders match', async () => {
  const laterOriginal = { ...autoItem, created_at: '2026-07-13T00:02:00.000Z' }
  const firstDuplicate = { ...autoItem, id: 'item-first-duplicate', original_filename: '交通发票副本.pdf', sort_order: 0, created_at: '2026-07-13T00:01:00.000Z', classification_category: '办公费', amount_cents: 9900, note: '副本草稿', duplicate_warning: { duplicate_of_item_id: laterOriginal.id, reason: '发票代码和号码相同' as const } }
  const secondOriginal = { ...autoItem, id: 'item-second-original', original_filename: '办公发票.pdf', classification_category: '办公费', sort_order: 2 }
  const secondDuplicate = { ...secondOriginal, id: 'item-second-duplicate', original_filename: '办公发票副本.pdf', sort_order: 3, duplicate_warning: { duplicate_of_item_id: secondOriginal.id, reason: '文件内容完全相同' as const } }
  api.fetchBatches.mockResolvedValue({ batches: [batch] })
  api.fetchBatch.mockResolvedValueOnce({ batch, items: [laterOriginal, firstDuplicate, secondOriginal, secondDuplicate], exceptions: [] }).mockResolvedValueOnce({ batch, items: [{ ...firstDuplicate, duplicate_warning: null }, secondOriginal], exceptions: [] })
  api.deleteBatchItem.mockResolvedValue({ deleted: 'item' })
  render(<ToastProvider eventName={EXPENSES_TOAST_EVENT}><Workbench activeBatchId={batch.id} categories={['交通费', '办公费']} /></ToastProvider>)

  expect(await screen.findByText('疑似重复票据（2 组）')).toBeInTheDocument()
  openDetail(laterOriginal.original_filename)
  expect(screen.getByLabelText('金额（元）*')).toHaveValue('48.00')
  fireEvent.click(screen.getByRole('button', { name: '自动保留每组首张重复票据' }))
  expect(await screen.findByRole('heading', { name: '自动处理全部重复票据' })).toBeInTheDocument()
  expect(screen.getByText('将处理 2 组重复票据：每组保留当前排序最前的一张（同序时保留最早上传的一张），共删除其余 2 张。')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '自动保留并删除重复项' }))

  await waitFor(() => expect(api.deleteBatchItem).toHaveBeenCalledTimes(2))
  expect(api.deleteBatchItem).toHaveBeenNthCalledWith(1, batch.id, laterOriginal.id)
  expect(api.deleteBatchItem).toHaveBeenNthCalledWith(2, batch.id, secondDuplicate.id)
  expect(api.fetchBatch).toHaveBeenCalledTimes(2)
  expect(await screen.findByText('已自动处理 2 组重复票据：每组保留排序最前的一张，共删除 2 张。')).toBeInTheDocument()
  expect(screen.queryByText('疑似重复票据（2 组）')).not.toBeInTheDocument()
  expect(screen.getByLabelText('报销类目 *')).toHaveValue('办公费')
  expect(screen.getByLabelText('金额（元）*')).toHaveValue('99.00')
  expect(screen.getByLabelText(/^备注/)).toHaveValue('副本草稿')
  expect(screen.getByRole('button', { name: '同时导出 Excel 和 PDF' })).toBeEnabled()
  })

  it('reports partial duplicate deletion results when the authoritative refresh fails', async () => {
  const firstDuplicate = { ...autoItem, id: 'item-first-duplicate', original_filename: '第一张副本.pdf', sort_order: 1, duplicate_warning: { duplicate_of_item_id: autoItem.id, reason: '发票代码和号码相同' as const } }
  const secondDuplicate = { ...autoItem, id: 'item-second-duplicate', original_filename: '第二张副本.pdf', sort_order: 2, duplicate_warning: { duplicate_of_item_id: autoItem.id, reason: '发票代码和号码相同' as const } }
  api.fetchBatches.mockResolvedValue({ batches: [batch] })
  api.fetchBatch.mockResolvedValueOnce({ batch, items: [autoItem, firstDuplicate, secondDuplicate], exceptions: [] }).mockRejectedValueOnce(new Error('删除后刷新失败'))
  api.deleteBatchItem.mockResolvedValueOnce({ deleted: firstDuplicate.id }).mockRejectedValueOnce(new Error('删除失败'))
  render(<Workbench activeBatchId={batch.id} categories={['交通费']} />)

  expect(await screen.findByText('疑似重复票据（1 组）')).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '自动保留每组首张重复票据' }))
  fireEvent.click(await screen.findByRole('button', { name: '自动保留并删除重复项' }))

  expect(await screen.findByText(/删除后刷新失败；当前批次操作保持禁用。 删除结果：已删除 1 张，另有 1 张删除失败（第二张副本.pdf）。/)).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '追加并自动分类' })).toBeDisabled()
  })

  it('merges duplicate and classification tasks without rendering duplicate members twice', async () => {
  const duplicate = { ...exceptionItem, id: 'item-duplicate', original_filename: '未知发票副本.pdf', sort_order: 2, duplicate_warning: { duplicate_of_item_id: exceptionItem.id, reason: '文件内容完全相同' as const } }
  const duplicateException = { ...exception, id: 'exception-duplicate', batch_item_id: duplicate.id }
  const standalone = { ...exceptionItem, id: 'item-standalone', original_filename: '单独待分类.pdf', sort_order: 3 }
  const standaloneException = { ...exception, id: 'exception-standalone', batch_item_id: standalone.id }
  api.fetchBatches.mockResolvedValue({ batches: [batch] })
  api.fetchBatch.mockResolvedValue({ batch, items: [exceptionItem, duplicate, standalone], exceptions: [exception, duplicateException, standaloneException] })
  render(<Workbench activeBatchId={batch.id} categories={['交通费']} />)

  const pending = await screen.findByRole('region', { name: '待处理 分类' })
  expect(within(pending).getByText('1 组重复 · 1 张待分类')).toBeInTheDocument()
  expect(within(pending).getByRole('group', { name: '重复票据只保留一张：未知发票.pdf 与 未知发票副本.pdf' })).toBeInTheDocument()
  expect(within(pending).getByLabelText('处理异常 单独待分类.pdf')).toBeInTheDocument()
  expect(within(pending).queryByLabelText('处理异常 未知发票.pdf')).not.toBeInTheDocument()
  expect(within(pending).queryByLabelText('处理异常 未知发票副本.pdf')).not.toBeInTheDocument()
  expect(screen.getAllByRole('region', { name: '待处理 分类' })).toHaveLength(1)
  })

  it('returns the kept duplicate to classification tasks when its exception is still open', async () => {
  const duplicate = { ...exceptionItem, id: 'item-duplicate', original_filename: '未知发票副本.pdf', sort_order: 2, duplicate_warning: { duplicate_of_item_id: exceptionItem.id, reason: '文件内容完全相同' as const } }
  const duplicateException = { ...exception, id: 'exception-duplicate', batch_item_id: duplicate.id }
  api.fetchBatches.mockResolvedValue({ batches: [batch] })
  api.fetchBatch.mockResolvedValueOnce({ batch, items: [exceptionItem, duplicate], exceptions: [exception, duplicateException] }).mockResolvedValueOnce({ batch, items: [exceptionItem], exceptions: [exception] })
  api.deleteBatchItem.mockResolvedValue({ deleted: duplicate.id })
  render(<Workbench activeBatchId={batch.id} categories={['交通费']} />)

  const pending = await screen.findByRole('region', { name: '待处理 分类' })
  fireEvent.click(screen.getByRole('button', { name: '1 项待处理，点击定位' }))
  expect(within(pending).getByRole('button', { name: '保留未知发票.pdf' })).toHaveFocus()
  fireEvent.click(within(pending).getByRole('button', { name: '保留未知发票.pdf' }))
  fireEvent.click(await screen.findByRole('button', { name: '保留此张并删除另一张' }))

  await waitFor(() => expect(api.deleteBatchItem).toHaveBeenCalledWith(batch.id, duplicate.id))
  const refreshedPending = await screen.findByRole('region', { name: '待处理 分类' })
  expect(within(refreshedPending).getByText('1 张待分类')).toBeInTheDocument()
  expect(within(refreshedPending).getByLabelText('处理异常 未知发票.pdf')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '同时导出 Excel 和 PDF' })).toBeDisabled()
  })
})
