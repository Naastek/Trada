import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ToastProvider } from '@trada/ui/toast'
import { Workbench } from './Workbench'
import type { Batch, BatchAttachment } from '../api/client'
import { selectChoice } from '../testChoice'
import { EXPENSES_TOAST_EVENT } from './toastEvents'
import { createWorkbenchTestFixture } from './workbenchTestFixture'

const api = vi.hoisted(() => ({ batchAttachmentFileUrl: vi.fn(() => '/itinerary.pdf'), batchItemFileUrl: vi.fn(() => '/preview.pdf'), batchItemReadablePreviewUrl: vi.fn(() => '/readable-preview.png'), createBatch: vi.fn(), deleteBatch: vi.fn(), deleteBatchAttachment: vi.fn(), deleteBatchItem: vi.fn(), downloadBatchExport: vi.fn(), fetchBatch: vi.fn(), fetchBatches: vi.fn(), fetchFeishuStatus: vi.fn(), fetchBatchExpenseTypes: vi.fn(), fetchFeishuOptions: vi.fn(async () => ({ categoryOptions: [] })), fetchFeishuTargets: vi.fn(), updateBatchFeishuTarget: vi.fn(), fetchReceiptAccountSetting: vi.fn(), isRuleWritePartialFailure: vi.fn((value: unknown) => typeof value === 'object' && value !== null && 'status' in value && value.status === 503), previewFeishuSubmission: vi.fn(), reconcileFeishuSubmission: vi.fn(), recognizeMissingBatchItems: vi.fn(), reclassifyItem: vi.fn(), reclassifyItems: vi.fn(), renameBatch: vi.fn(), reorderItems: vi.fn(), rerecognizeBatchItem: vi.fn(), resolveException: vi.fn(), saveFeishuWorkflowDefaults: vi.fn(), saveReceiptAccountSetting: vi.fn(), saveInvoiceGroups: vi.fn(), fetchInvoiceGroupOptions: vi.fn(), requestErrorStatus: vi.fn(), submitFeishuApproval: vi.fn(), updateBatchItem: vi.fn(), uploadBatchAttachments: vi.fn(), uploadBatchItemAttachments: vi.fn(), uploadBatchItems: vi.fn() }))
vi.mock('../api/client', () => api)

const { batch, autoItem, renderLoaded, uploadInput, openAttachmentsTab, uploadFile, loadReviewPreview, openDetail, registerMainHooks } = createWorkbenchTestFixture(api, Workbench, ToastProvider)

function setTargets(status: { connections: { id: string; name: string; enabled: boolean; submitMode?: string }[]; identities: { connectionId: string; authUserId?: string }[]; defaultConnectionId: string }) {
  api.fetchFeishuTargets.mockResolvedValue({
    targets: status.connections.map((connection) => ({ connectionId: connection.id, connectionName: connection.name, tenantKey: 'tenant-' + connection.id, approvalName: '费用报销', approvalCode: 'approval-' + connection.id, approvalDefinitionId: 'definition-' + connection.id, connectionRevision: 2, enabled: connection.enabled, bound: status.identities.some((identity) => identity.connectionId === connection.id), selfBindAllowed: true })),
    defaultConnectionId: status.defaultConnectionId, defaultConnectionResolution: 'saved',
  })
}

describe('Workbench', () => {
  registerMainHooks()

  it('dynamically enables grouping only for categories with detail connect, caches category options, supports empty groups and inline approval binding', async () => {
    const travelA = { ...autoItem, id: 'item-travel-a', original_filename: '高铁票A.pdf', classification_category: '差旅费', amount_cents: 12000, sort_order: 0 }
    const travelB = { ...autoItem, id: 'item-travel-b', original_filename: '酒店发票B.pdf', classification_category: '差旅费', amount_cents: 20000, sort_order: 1 }
    const officeItem = { ...autoItem, id: 'item-office', original_filename: '办公用品.pdf', classification_category: '办公费', amount_cents: 5000, sort_order: 2 }
    let draft = { ...batch, invoiceApprovalGroups: [] as NonNullable<Batch['invoiceApprovalGroups']> }
    const items = [travelA, travelB, officeItem]
    api.fetchBatches.mockResolvedValue({ batches: [draft] })
    api.saveInvoiceGroups.mockImplementation(async (_batch, change) => {
      const groups = change.groups?.map((group: { id: string; category: string; itemIds: string[] }) => ({
        ...group, bindings: draft.invoiceApprovalGroups.find((saved) => saved.id === group.id)?.bindings ?? {},
      })) ?? draft.invoiceApprovalGroups.map((group) => {
        if (group.id !== change.selection.groupId) return group
        const nextBindings = { ...group.bindings }
        if (!change.selection.instanceCode) delete nextBindings[change.selection.widgetId]
        else nextBindings[change.selection.widgetId] = { instanceCode: change.selection.instanceCode, label: `出差申请 #${change.selection.instanceCode}` }
        return { ...group, bindings: nextBindings }
      })
      draft = { ...draft, invoiceApprovalGroups: groups }
      return { batch: draft }
    })
    api.fetchInvoiceGroupOptions.mockImplementation(async (_batch, _connection, target) => ({
      connectFields: [{
        widgetId: 'travel-connect',
        selectionKey: typeof target === 'string' ? target : target.category ?? '',
        name: '差旅费 → 出差申请',
        required: true,
        placement: 'detailRow',
        categories: ['差旅费'],
        options: [
          { instanceCode: 'A', approvalName: '出差申请', serialId: 'A', title: '北京出差', status: 'approved', startTime: '', endTime: '', approvalCode: 'travel' },
          { instanceCode: 'B', approvalName: '出差申请', serialId: 'B', title: '上海出差', status: 'approved', startTime: '', endTime: '', approvalCode: 'travel' },
        ],
      }],
    }))
    api.fetchBatchExpenseTypes.mockResolvedValue({
      categoryOptions: [
        { value: 'travel', label: '差旅费', hasDetailConnect: true, detailConnectRequired: false, detailConnectLabel: '出差申请' },
        { value: 'office', label: '办公费', hasDetailConnect: false },
      ],
    })
    api.fetchBatch.mockResolvedValue({ batch: draft, items, exceptions: [] })
    const mounted = render(<ToastProvider eventName={EXPENSES_TOAST_EVENT}><Workbench activeBatchId={draft.id} categories={['差旅费', '办公费']} /></ToastProvider>)

    // 普通类目（办公费）保持单栏简洁样式，不显示未分组后缀与分组按钮
    const officeRegion = await screen.findByRole('region', { name: '办公费 分类' })
    expect(within(officeRegion).getByText('办公用品.pdf')).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: '办公费 · 未分组 分类' })).not.toBeInTheDocument()

    // 可关联类目（差旅费）显示未分组区与「新增一组」按钮
    const travelUngrouped = await screen.findByRole('region', { name: '差旅费 · 未分组 分类' })
    expect(within(travelUngrouped).getByText('2 张，¥320.00')).toBeInTheDocument()

    // 勾选两张差旅费发票新建为组 1，核对组内张数与金额合计统计
    fireEvent.click(within(travelUngrouped).getByRole('checkbox', { name: '选择发票：高铁票A.pdf' }))
    fireEvent.click(within(travelUngrouped).getByRole('checkbox', { name: '选择发票：酒店发票B.pdf' }))
    fireEvent.click(screen.getByRole('button', { name: '新增一组（带入 2 张）' }))

    const group1 = await screen.findByRole('region', { name: '差旅费 · 组 1' })
    expect(within(group1).getByText('2 张，¥320.00')).toBeInTheDocument()
    expect(within(group1).getByText('高铁票A.pdf')).toBeInTheDocument()
    expect(within(group1).getByText('酒店发票B.pdf')).toBeInTheDocument()

    // 未勾选发票时点「新增一组」直接创建空组 2（itemIds: []）
    fireEvent.click(screen.getByRole('button', { name: '新增一组' }))
    const group2 = await screen.findByRole('region', { name: '差旅费 · 组 2' })
    expect(within(group2).getByText('0 张，¥0.00')).toBeInTheDocument()
    expect(within(group2).getByText('点击选择、拖入或粘贴本地发票，也可拖动已有发票到此组')).toBeInTheDocument()
    expect(api.saveInvoiceGroups).toHaveBeenLastCalledWith(
      expect.objectContaining({ id: draft.id }),
      {
        groups: [
          expect.objectContaining({ category: '差旅费', itemIds: ['item-travel-a', 'item-travel-b'] }),
          expect.objectContaining({ category: '差旅费', itemIds: [] }),
        ],
      },
    )

    // 同一个类目两个分组只按 category 查询一次飞书候选审批
    const group1Select = await within(group1).findByRole('combobox', { name: '差旅费 组 1 出差申请' })
    const group2Select = await within(group2).findByRole('combobox', { name: '差旅费 组 2 出差申请' })
    expect(api.fetchInvoiceGroupOptions).toHaveBeenCalledTimes(1)
    expect(api.fetchInvoiceGroupOptions).toHaveBeenCalledWith(draft.id, 'primary', { category: '差旅费' })

    // 直接在右侧内联下拉选择绑定（无需弹窗），并支持清空与空组绑定
    selectChoice(group1Select, 'A')
    await waitFor(() => expect(group1Select).toHaveTextContent(/出差申请.*#A/))
    selectChoice(group2Select, 'B')
    await waitFor(() => expect(group2Select).toHaveTextContent(/出差申请.*#B/))
    fireEvent.click(group2Select)
    fireEvent.click(screen.getByRole('button', { name: '未绑定审批' }))
    await waitFor(() => expect(group2Select).toHaveTextContent('未绑定审批'))
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()

    // 解散空组 2
    fireEvent.click(within(group2).getByRole('button', { name: '解散组' }))
    await waitFor(() => expect(screen.queryByRole('region', { name: '差旅费 · 组 2' })).not.toBeInTheDocument())

    // 重新挂载后仍保留已保存的分组与审批绑定
    mounted.unmount()
    api.fetchBatch.mockResolvedValue({ batch: draft, items, exceptions: [] })
    render(<ToastProvider eventName={EXPENSES_TOAST_EVENT}><Workbench activeBatchId={draft.id} categories={['差旅费', '办公费']} /></ToastProvider>)
    const restoredGroup1 = await screen.findByRole('region', { name: '差旅费 · 组 1' })
    expect(await within(restoredGroup1).findByRole('combobox', { name: '差旅费 组 1 出差申请' })).toHaveTextContent(/出差申请.*#A/)
  })

  it('keeps legacy saved groups visible for viewing and dissolving even when the category no longer has detail connect', async () => {
    const legacyGroup = { id: 'legacy-group-1', category: '办公费', itemIds: [autoItem.id], bindings: { old: { instanceCode: 'OLD-1', label: '旧活动审批 #OLD-1' } } }
    const officeItem = { ...autoItem, classification_category: '办公费' }
    let draft = { ...batch, invoiceApprovalGroups: [legacyGroup] }
    api.fetchBatches.mockResolvedValue({ batches: [draft] })
    api.saveInvoiceGroups.mockImplementation(async (_batch, change) => {
      draft = { ...draft, invoiceApprovalGroups: change.groups?.map((g: { id: string; category: string; itemIds: string[] }) => ({ ...g, bindings: {} })) ?? [] }
      return { batch: draft }
    })
    api.fetchInvoiceGroupOptions.mockResolvedValue({ connectFields: [] })
    api.fetchBatchExpenseTypes.mockResolvedValue({ categoryOptions: [{ value: 'office', label: '办公费', hasDetailConnect: false }] })
    api.fetchBatch.mockResolvedValue({ batch: draft, items: [officeItem], exceptions: [] })
    render(<ToastProvider eventName={EXPENSES_TOAST_EVENT}><Workbench activeBatchId={draft.id} categories={['办公费']} /></ToastProvider>)

    const groupRegion = await screen.findByRole('region', { name: '办公费 · 组 1' })
    expect(await within(groupRegion).findByText('旧活动审批 #OLD-1')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /新增一组/ })).not.toBeInTheDocument()
    fireEvent.click(within(groupRegion).getByRole('button', { name: '解散组' }))
    await waitFor(() => expect(screen.queryByRole('region', { name: '办公费 · 组 1' })).not.toBeInTheDocument())
  })

  it('creates a batch then uploads all selected files', async () => {
    renderLoaded()
    const uploadZone = await screen.findByRole('button', { name: '上传发票并自动分类' })
    expect(uploadZone).toBeInTheDocument()
    for (const format of ['PDF', 'JPG', 'PNG']) expect(uploadZone).toHaveTextContent(format)
    expect(document.querySelector('.workbench-compact-strip')).not.toBeInTheDocument()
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
    const attachmentsTab = screen.getByRole('button', { name: /整单附件/ })
    expect(attachmentsTab).toHaveTextContent('整单附件1上限 20')
    fireEvent.click(attachmentsTab)
    expect(await screen.findByText(/还可添加 19 个/)).toBeInTheDocument()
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
    expect(screen.queryByRole('group', { name: '批次摘要' })).not.toBeInTheDocument()
  })

  it('shows shared upload guidance in the footer and hides duplicate category text inside grouped invoice rows', async () => {
    renderLoaded({ batch, items: [autoItem], exceptions: [] })
    await uploadFile()

    const categorySection = screen.getByRole('region', { name: '交通费 分类' })
    const itemButton = categorySection.querySelector<HTMLButtonElement>('[data-workbench-item-id="item-auto"]')
    if (!itemButton) throw new Error('发票条目按钮不存在')
    expect(within(itemButton).queryByText('交通费')).not.toBeInTheDocument()

    fireEvent.click(await screen.findByRole('button', { name: /整单附件/ }))
    expect(await screen.findByRole('region', { name: '整单附件列表' })).toHaveTextContent(/支持 JPG\/PNG\/PDF\/Word\/Excel\/CSV\/TXT\/ZIP/)
  })

  it('uploads a payment record as a standalone other attachment instead of creating a reimbursement item', async () => {
    const attachment = { id: 'attachment-1', batch_id: batch.id, kind: 'itinerary' as const, original_filename: '支付记录.pdf', stored_size_bytes: 2048, media_type: 'application/pdf' as const, status: 'active' as const, created_at: batch.created_at, updated_at: batch.updated_at }
    const payload = { batch, items: [autoItem], attachments: [], exceptions: [] }
    renderLoaded(payload)
    api.uploadBatchAttachments.mockResolvedValue({ attachments: [attachment] })
    api.fetchBatch.mockResolvedValue({ ...payload, attachments: [attachment] })

    await screen.findByRole('button', { name: /整单附件/ })
    openAttachmentsTab()
    const input = document.querySelector<HTMLInputElement>('.workbench-batch-attachments-board input[type="file"]')
    if (!input) throw new Error('整单附件选择器不存在')
    const file = new File(['taxi trip'], attachment.original_filename, { type: 'application/pdf' })
    fireEvent.change(input, { target: { files: [file] } })
    await waitFor(() => expect(api.uploadBatchAttachments).toHaveBeenCalledWith(batch.id, [file]))
    const board = await screen.findByRole('region', { name: '整单附件列表' })
    expect(await within(board).findByText(attachment.original_filename)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /全部发票1/ })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: `查看发票：${attachment.original_filename}` })).not.toBeInTheDocument()
  })

  it('lets the user select the same attachment again after an automatic upload failure', async () => {
    const payload = { batch, items: [autoItem], attachments: [], exceptions: [] }
    renderLoaded(payload)
    api.uploadBatchAttachments.mockRejectedValue(new Error('附件服务暂不可用'))
    await screen.findByRole('button', { name: /整单附件/ })
    openAttachmentsTab()
    const input = document.querySelector<HTMLInputElement>('.workbench-batch-attachments-board input[type="file"]')
    if (!input) throw new Error('整单附件选择器不存在')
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

    await waitFor(() => expect(api.uploadBatchItems).toHaveBeenCalledWith(batch.id, [invoiceFile]))
    await waitFor(() => expect(api.uploadBatchAttachments).toHaveBeenCalledWith(batch.id, itineraryFiles))
  })

  it('cross-disables invoice upload controls while the first itinerary batch is being created', async () => {
    let resolveCreate: ((value: { batch: Batch }) => void) | undefined
    renderLoaded({ batch, items: [], exceptions: [] })
    api.createBatch.mockImplementation(() => new Promise((resolve) => { resolveCreate = resolve }))
    api.uploadBatchAttachments.mockResolvedValue({ attachments: [] })
    await screen.findByRole('button', { name: /整单附件/ })
    openAttachmentsTab()
    const attachmentInput = document.querySelector<HTMLInputElement>('.workbench-batch-attachments-board input[type="file"]')
    if (!attachmentInput) throw new Error('整单附件选择器不存在')
    fireEvent.change(attachmentInput, { target: { files: [new File(['trip'], '出租车行程单.pdf', { type: 'application/pdf' })] } })
    await waitFor(() => expect(api.createBatch).toHaveBeenCalledTimes(1))

    fireEvent.click(screen.getByRole('button', { name: /全部发票/ }))
    await waitFor(() => expect(screen.getByRole('button', { name: '上传发票并自动分类' })).toHaveAttribute('aria-disabled', 'true'))

    resolveCreate?.({ batch })
    await waitFor(() => expect(api.uploadBatchAttachments).toHaveBeenCalled())
  })

  it('cross-disables itinerary upload controls while the first invoice batch is being created', async () => {
    let resolveCreate: ((value: { batch: Batch }) => void) | undefined
    renderLoaded({ batch, items: [], exceptions: [] })
    api.createBatch.mockImplementation(() => new Promise((resolve) => { resolveCreate = resolve }))
    await screen.findByRole('button', { name: /整单附件/ })
    fireEvent.change(uploadInput(), { target: { files: [new File(['invoice'], '出租车发票.pdf', { type: 'application/pdf' })] } })
    await waitFor(() => expect(api.createBatch).toHaveBeenCalledTimes(1))

    openAttachmentsTab()
    const attachmentInput = document.querySelector<HTMLInputElement>('.workbench-batch-attachments-board input[type="file"]')
    if (!attachmentInput) throw new Error('整单附件选择器不存在')
    expect(attachmentInput).toBeDisabled()
    expect(api.uploadBatchAttachments).not.toHaveBeenCalled()

    resolveCreate?.({ batch })
    await waitFor(() => expect(api.uploadBatchItems).toHaveBeenCalled())
  })

  it('assigns the selected category only to the current file upload', async () => {
    api.fetchBatches.mockResolvedValue({ batches: [batch] })
    renderLoaded({ batch, items: [autoItem], exceptions: [] }, { activeBatchId: batch.id, categories: ['交通费', '招待费'] })
    const hospitalityTab = await screen.findByRole('button', { name: /招待费0¥0\.00/ })
    fireEvent.click(hospitalityTab)
    const firstFile = new File(['hospitality'], '招待发票.pdf', { type: 'application/pdf' })
    fireEvent.change(uploadInput(), { target: { files: [firstFile] } })

    await waitFor(() => expect(api.uploadBatchItems).toHaveBeenCalledWith('batch-1', [firstFile], '招待费'))

    fireEvent.click(screen.getByRole('button', { name: /inbox/ }))
    const nextFile = new File(['courier'], '快递发票.pdf', { type: 'application/pdf' })
    fireEvent.change(uploadInput(), { target: { files: [nextFile] } })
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
    expect(await screen.findByText('已提交飞书审批，工作台已清空。可在“报销历史”查看后续状态。')).toBeInTheDocument()
    expect(document.querySelector(`[data-toast-id="${toastId}"]`)).toHaveTextContent('已提交飞书审批，工作台已清空。可在“报销历史”查看后续状态。')
    expect(screen.queryByText('飞书提交信息已加载，请完成提交前核对。')).not.toBeInTheDocument()
    expect(document.querySelector('.workbench-success')).not.toBeInTheDocument()
    const guideModal = await screen.findByRole('dialog', { name: '报销已提交至飞书审批' })
    expect(within(guideModal).getByText('本次报销及全部附件已自动归档保存（每人保留最近 6 笔已提交报销的完整附件）。')).toBeInTheDocument()
    expect(within(guideModal).getByText(/前往左侧菜单/)).toHaveTextContent('请等待飞书审批流程通过后，前往左侧菜单 「报销处理 → 报销历史」 找到本次报销记录，即可一键打印包含飞书审批单在内的全部附件。')
    expect(within(guideModal).getByText('审批中也可随时查看已归档附件；如需打印带有完整审批记录的报销单，建议待流程通过后再操作打印。')).toHaveClass('workbench-guide-hint')
    fireEvent.click(within(guideModal).getByRole('button', { name: '留在工作台' }))
    await waitFor(() => expect(screen.queryByRole('dialog', { name: '报销已提交至飞书审批' })).not.toBeInTheDocument())
  })

  it('navigates to reimbursement history with submissionId from post-submission guidance modal', async () => {
    const preview = { batchId: batch.id, batchUpdatedAt: batch.updated_at, connectionId: 'primary', connectionName: '主飞书', connectionRevision: 2, reimbursementPerson: 'Operator', totalAmountCents: 4800, invoiceCount: 1, summary: '报销人：Operator', details: [{ category: '交通费', reimbursementType: '市内交通', amountCents: 4800, invoiceCount: 1 }], submitMode: 'review', accountOptionId: 'bank-option', accountBindingKey: 'account-v1', feishuUserId: 'feishu-operator', feishuUserName: '飞书操作员', attachments: ['报销明细.xlsx'], itineraryAttachments: [], connectFields: [] }
    const onNavigateToHistory = vi.fn()
    api.previewFeishuSubmission.mockResolvedValue(preview)
    api.submitFeishuApproval.mockResolvedValue({ instanceCode: 'instance-guide', submissionId: 'sub-guide-1', status: 'submitted', duplicate: false, localAuditPending: false })
    renderLoaded({ batch, items: [autoItem], exceptions: [] }, { onNavigateToHistory })
    await uploadFile()

    fireEvent.click(await screen.findByRole('button', { name: '核对并提交飞书报销' }))
    await screen.findByRole('heading', { name: '流程信息与发票核对' })
    loadReviewPreview()
    fireEvent.click(screen.getByRole('button', { name: '确认本张无误' }))
    fireEvent.click(screen.getByRole('button', { name: '提交至「费用报销」' }))

    const guideModal = await screen.findByRole('dialog', { name: '报销已提交至飞书审批' })
    fireEvent.click(within(guideModal).getByRole('button', { name: '前往报销历史' }))
    expect(onNavigateToHistory).toHaveBeenCalledTimes(1)
    expect(onNavigateToHistory).toHaveBeenCalledWith('sub-guide-1')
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
    expect(screen.getByRole('button', { name: '上传发票到交通费' })).toBeDisabled()
    expect(screen.queryByRole('button', { name: '核对并提交飞书报销' })).not.toBeInTheDocument()
    openDetail(autoItem.original_filename)
    expect(screen.getByLabelText('金额（元）*')).toBeDisabled()
    expect(screen.getByRole('button', { name: `从当前批次删除：${autoItem.original_filename}` })).toBeDisabled()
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
    expect(await screen.findByText('已重新提交原飞书审批，工作台已清空。可在“报销历史”查看后续状态。')).toBeInTheDocument()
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
    expect(await screen.findByText('已提交飞书审批，工作台已清空。可在“报销历史”查看后续状态。')).toBeInTheDocument()
  })

  it('keeps a returned approval revision editable and resubmits it through its original Feishu connection', async () => {
    const revisionBatch: Batch = { ...batch, id: 'revision-batch', feishu_target_approval_code: 'approval-original-connection', feishuRevision: { sourceSubmissionId: 'submission-1', connectionId: 'original-connection', serialNumber: '202601010001', returnReason: '请拆分招待费' } }
    const revisionItem = { ...autoItem, batch_id: revisionBatch.id }
    const preview = { batchId: revisionBatch.id, batchUpdatedAt: revisionBatch.updated_at, connectionId: 'original-connection', connectionName: '原飞书主体', connectionRevision: 2, reimbursementPerson: 'Operator', totalAmountCents: 4800, invoiceCount: 1, summary: '报销人：Operator', details: [], submitMode: 'review' as const, accountOptionId: 'bank-option', accountBindingKey: 'account-v1', feishuUserId: 'feishu-operator', feishuUserName: '飞书操作员', attachments: ['报销明细.xlsx'], itineraryAttachments: [], connectFields: [], pdfExportSettings: { separator: '/', fields: ['sequence', 'filename', 'category', 'amount'] as const }, pdfExportSettingsRevision: 'pdf-v1', exportDate: '2026-08-01' }
    setTargets({ connections: [{ id: 'original-connection', name: '原飞书主体', enabled: true }], identities: [{ connectionId: 'original-connection' }], defaultConnectionId: 'primary' })
    api.fetchBatches.mockResolvedValue({ batches: [revisionBatch] })
    api.fetchBatch.mockResolvedValue({ batch: revisionBatch, items: [revisionItem], exceptions: [] })
    const onNavigateToHistory = vi.fn()
    api.previewFeishuSubmission.mockResolvedValue(preview)
    api.submitFeishuApproval.mockResolvedValue({ instanceCode: 'instance-revision', submissionId: 'submission-1', status: 'submitted', duplicate: false, localAuditPending: false })
    render(<ToastProvider eventName={EXPENSES_TOAST_EVENT}><Workbench activeBatchId={revisionBatch.id} categories={['交通费', '招待费']} onNavigateToHistory={onNavigateToHistory} /></ToastProvider>)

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
    expect(await screen.findByText('已重新提交原飞书审批，工作台已清空。可在“报销历史”查看后续状态。')).toBeInTheDocument()
    const revisionGuideModal = await screen.findByRole('dialog', { name: '报销已重新提交至飞书审批' })
    fireEvent.click(within(revisionGuideModal).getByRole('button', { name: '前往报销历史' }))
    expect(onNavigateToHistory).toHaveBeenCalledWith('submission-1')
  })

  it('does not open guidance modal when submission fails or remains uncertain', async () => {
    const preview = { batchId: batch.id, batchUpdatedAt: batch.updated_at, connectionId: 'primary', connectionName: '主飞书', connectionRevision: 2, reimbursementPerson: 'Operator', totalAmountCents: 4800, invoiceCount: 1, summary: '报销人：Operator', details: [{ category: '交通费', reimbursementType: '市内交通', amountCents: 4800, invoiceCount: 1 }], submitMode: 'review', accountOptionId: 'bank-option', accountBindingKey: 'account-v1', feishuUserId: 'feishu-operator', feishuUserName: '飞书操作员', attachments: ['报销明细.xlsx'], itineraryAttachments: [], connectFields: [] }
    api.previewFeishuSubmission.mockResolvedValue(preview)
    api.submitFeishuApproval.mockRejectedValue(new Error('飞书网络超时'))
    api.reconcileFeishuSubmission.mockResolvedValue({ status: 'unknown', duplicate: true })

    renderLoaded({ batch, items: [autoItem], exceptions: [] }, { onNavigateToHistory: vi.fn() })
    await uploadFile()
    api.fetchBatch.mockResolvedValue({ batch: { ...batch, status: 'submission_unknown' }, items: [autoItem], exceptions: [] })

    fireEvent.click(await screen.findByRole('button', { name: '核对并提交飞书报销' }))
    await screen.findByRole('heading', { name: '流程信息与发票核对' })
    loadReviewPreview()
    fireEvent.click(screen.getByRole('button', { name: '确认本张无误' }))
    fireEvent.click(screen.getByRole('button', { name: '提交至「费用报销」' }))

    expect((await screen.findAllByText('提交结果尚未确认，当前批次已锁定。请核对回执，勿重复提交。')).length).toBeGreaterThan(0)
    expect(screen.queryByRole('dialog', { name: /报销已(重新)?提交至飞书审批/ })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '核对回执' }))
    expect((await screen.findAllByText('暂未查到审批回执，当前批次仍锁定。请稍后再次核对。')).length).toBeGreaterThan(0)
    expect(screen.queryByRole('dialog', { name: /报销已(重新)?提交至飞书审批/ })).not.toBeInTheDocument()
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
    const travelSelect = screen.getByRole('combobox', { name: '选择差旅费（明细行）→ 出差申请' })
    fireEvent.click(travelSelect)
    expect(screen.getByRole('option', { name: /出差申请，出差事由：客户项目现场沟通，出差行程：上海、深圳、2026-07-25/u })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('option', { name: /出差事由：客户项目现场沟通/u }))
    const entertainmentSelect = screen.getByRole('combobox', { name: '选择招待费（明细行）→ 活动经费申请' })
    fireEvent.click(entertainmentSelect)
    expect(screen.getByRole('option', { name: /活动经费类型：招待费，活动说明：客户晚宴/u })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('option', { name: /活动经费类型：招待费/u }))
    const teamBuildingSelect = screen.getByRole('combobox', { name: '选择团建费（明细行）→ 活动经费申请' })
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
    expect(screen.getByRole('combobox', { name: '选择差旅费（明细行）→ 出差申请' })).toHaveTextContent('暂无已通过的出差申请')
    expect(screen.getByText(/请先在飞书提交并通过对应审批/)).toBeInTheDocument()
    loadReviewPreview()
    fireEvent.click(screen.getByRole('button', { name: '确认本张无误' }))
    expect(screen.getByRole('button', { name: '提交至「费用报销」' })).toBeDisabled()
    expect(api.submitFeishuApproval).not.toHaveBeenCalled()
  })

  it('uploads and manages per-invoice attachments in the invoice detail pane without mixing them into batch-level attachments', async () => {
    const itemB = { ...autoItem, id: 'item-2', original_filename: '第二张交通发票.pdf', sort_order: 1 }
    let currentAttachments: BatchAttachment[] = [
      {
        id: 'batch-att-1',
        batch_id: batch.id,
        batch_item_id: null,
        kind: 'itinerary' as const,
        original_filename: '整单行程单.pdf',
        stored_size_bytes: 2048,
        media_type: 'application/pdf' as const,
        status: 'active' as const,
        created_at: '2026-07-01T00:00:00Z',
        updated_at: '2026-07-01T00:00:00Z',
      },
    ]
    api.fetchBatches.mockResolvedValue({ batches: [batch] })
    api.uploadBatchItemAttachments.mockImplementation(async (_batchId: string, itemId: string) => {
      const added = [
        {
          id: 'item-att-1',
          batch_id: batch.id,
          batch_item_id: itemId,
          kind: 'itinerary' as const,
          original_filename: '付款截图.png',
          stored_size_bytes: 4096,
          media_type: 'image/png' as const,
          status: 'active' as const,
          created_at: '2026-07-01T00:01:00Z',
          updated_at: '2026-07-01T00:01:00Z',
        },
        {
          id: 'item-att-2',
          batch_id: batch.id,
          batch_item_id: itemId,
          kind: 'itinerary' as const,
          original_filename: '采购明细.docx',
          stored_size_bytes: 5120,
          media_type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' as const,
          status: 'active' as const,
          created_at: '2026-07-01T00:02:00Z',
          updated_at: '2026-07-01T00:02:00Z',
        },
      ]
      currentAttachments = [...currentAttachments, ...added]
      return { attachments: added }
    })
    api.deleteBatchAttachment.mockImplementation(async (_batchId: string, attachmentId: string) => {
      currentAttachments = currentAttachments.filter((entry) => entry.id !== attachmentId)
      return { deleted: attachmentId }
    })

    renderLoaded({ batch, items: [autoItem, itemB], attachments: currentAttachments, exceptions: [] }, { activeBatchId: batch.id })
    api.fetchBatch.mockImplementation(async () => ({ batch, items: [autoItem, itemB], attachments: currentAttachments, exceptions: [] }))
    await screen.findByRole('region', { name: '分类审核看板' })
    openDetail(autoItem.original_filename)

    const detailRegion = screen.getByRole('region', { name: '发票附件' })
    const fileInput = within(detailRegion).getByLabelText('上传发票附件') as HTMLInputElement
    const pngFile = new File([new Uint8Array([0x89, 0x50, 0x4e, 0x47])], '付款截图.png', { type: 'image/png' })
    const docxFile = new File([new Uint8Array([0x50, 0x4b, 0x03, 0x04])], '采购明细.docx', { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' })
    fireEvent.change(fileInput, { target: { files: [pngFile, docxFile] } })

    await waitFor(() => expect(api.uploadBatchItemAttachments).toHaveBeenCalledWith(batch.id, autoItem.id, [pngFile, docxFile]))
    expect(await within(detailRegion).findByText('付款截图.png')).toBeInTheDocument()
    expect(within(detailRegion).getByText('合并入PDF')).toBeInTheDocument()
    expect(within(detailRegion).getByText('采购明细.docx')).toBeInTheDocument()
    expect(within(detailRegion).getByText('独立提交')).toBeInTheDocument()
    expect(screen.getByText('附件 2')).toBeInTheDocument()
    // Batch-level attachment count stays 1 (isolated from invoice-level attachments)
    expect(screen.getByRole('button', { name: /整单附件/ })).toHaveTextContent('整单附件1上限 20')

    // Switching to itemB shows empty invoice attachments
    await openDetail(itemB.original_filename)
    expect(within(screen.getByRole('region', { name: '发票附件' })).getByText(/暂无发票附件/)).toBeInTheDocument()

    // Switching back and deleting one invoice attachment
    await openDetail(autoItem.original_filename)
    fireEvent.click(within(screen.getByRole('region', { name: '发票附件' })).getByRole('button', { name: '删除发票附件：付款截图.png' }))
    const confirmDialog = await screen.findByRole('dialog', { name: '删除发票附件' })
    fireEvent.click(within(confirmDialog).getByRole('button', { name: '删除附件' }))
    await waitFor(() => expect(api.deleteBatchAttachment).toHaveBeenCalledWith(batch.id, 'item-att-1'))
    await waitFor(() => expect(within(screen.getByRole('region', { name: '发票附件' })).queryByText('付款截图.png')).not.toBeInTheDocument())
  })

  it('starts required-approval categories directly in Group 1, auto-assigns ungrouped invoices, and only allows deleting extra empty groups', async () => {
    const hospitalityItem = { ...autoItem, id: 'item-hosp-1', original_filename: '客户晚宴.pdf', classification_category: '招待费', amount_cents: 26000, sort_order: 0 }
    let draft = { ...batch, invoiceApprovalGroups: [] as NonNullable<Batch['invoiceApprovalGroups']> }
    api.fetchBatches.mockResolvedValue({ batches: [draft] })
    api.saveInvoiceGroups.mockImplementation(async (_batch, change) => {
      const groups = change.groups?.map((group: { id: string; category: string; itemIds: string[] }) => ({
        ...group, bindings: draft.invoiceApprovalGroups.find((saved) => saved.id === group.id)?.bindings ?? {},
      })) ?? draft.invoiceApprovalGroups
      draft = { ...draft, invoiceApprovalGroups: groups, updated_at: `2026-07-13T00:00:0${groups.length}Z` }
      return { batch: draft }
    })
    api.fetchInvoiceGroupOptions.mockResolvedValue({
      connectFields: [{
        widgetId: 'connect-activity',
        name: '活动经费申请',
        required: true,
        options: [{ instanceCode: 'ACT-1', approvalName: '活动经费申请', serialId: 'ACT-1', title: '客户答谢', status: 'approved', startTime: '', endTime: '', approvalCode: 'act' }],
      }],
    })
    api.fetchBatchExpenseTypes.mockResolvedValue({
      categoryOptions: [
        { value: 'hospitality', label: '招待费', hasDetailConnect: true, detailConnectRequired: true, detailConnectLabel: '活动经费申请' },
        { value: 'travel', label: '差旅费', hasDetailConnect: true, detailConnectRequired: true, detailConnectLabel: '出差申请' },
      ],
    })
    api.fetchBatch.mockImplementation(async () => ({ batch: draft, items: [hospitalityItem], exceptions: [] }))

    render(<ToastProvider eventName={EXPENSES_TOAST_EVENT}><Workbench activeBatchId={draft.id} categories={['招待费', '差旅费']} /></ToastProvider>)

    // 已有未归组发票自动归入组 1，且绝不渲染「招待费 · 未分组」
    const group1 = await screen.findByRole('region', { name: '招待费 · 组 1' })
    expect(screen.queryByRole('region', { name: '招待费 · 未分组 分类' })).not.toBeInTheDocument()
    expect(within(group1).getByText('客户晚宴.pdf')).toBeInTheDocument()
    await waitFor(() => expect(api.saveInvoiceGroups).toHaveBeenCalledWith(
      expect.objectContaining({ id: draft.id }),
      { groups: [expect.objectContaining({ category: '招待费', itemIds: ['item-hosp-1'] })] },
    ))
    // 唯一分组不可解散/删除
    expect(within(group1).queryByRole('button', { name: /解散组|删除空组/ })).not.toBeInTheDocument()

    // 新增空组 2 后，非空的组 1 仍不可删除，空组 2 显示「删除空组」
    fireEvent.click(screen.getByRole('button', { name: '新增一组' }))
    const group2 = await screen.findByRole('region', { name: '招待费 · 组 2' })
    expect(within(group1).queryByRole('button', { name: /解散组|删除空组/ })).not.toBeInTheDocument()
    const deleteEmptyBtn = within(group2).getByRole('button', { name: '删除空组' })
    fireEvent.click(deleteEmptyBtn)
    await waitFor(() => expect(screen.queryByRole('region', { name: '招待费 · 组 2' })).not.toBeInTheDocument())

    // 切换到空的强制绑定类目「差旅费」，直接看到默认可用组 1 且可点击/拖入/粘贴上传
    fireEvent.click(screen.getByRole('button', { name: /差旅费0¥0\.00/ }))
    const emptyTravelGroup = await screen.findByRole('region', { name: '差旅费 · 组 1' })
    expect(screen.queryByRole('region', { name: '差旅费 · 未分组 分类' })).not.toBeInTheDocument()
    expect(within(emptyTravelGroup).getByRole('button', { name: '点击、拖入或粘贴发票到差旅费 组 1' })).toBeInTheDocument()
  })

  it('distinguishes inbox and all-invoices tabs visually, manages batch attachments from the bottom sidebar item, and ignores pastes inside editable inputs', async () => {
    let currentAttachments: BatchAttachment[] = []
    api.fetchBatches.mockResolvedValue({ batches: [batch] })
    api.fetchBatch.mockImplementation(async () => ({ batch, items: [autoItem], attachments: currentAttachments, exceptions: [] }))
    api.uploadBatchAttachments.mockImplementation(async (_batchId: string, uploaded: File[]) => {
      const added: BatchAttachment[] = uploaded.map((file, idx) => ({
        id: `batch-att-${idx + 1}`,
        batch_id: batch.id,
        kind: 'itinerary',
        original_filename: file.name,
        stored_size_bytes: 4096,
        media_type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
        status: 'active',
        created_at: batch.created_at,
        updated_at: batch.updated_at,
      }))
      currentAttachments = [...currentAttachments, ...added]
      return { attachments: added }
    })
    api.deleteBatchAttachment.mockImplementation(async (_batchId: string, id: string) => {
      currentAttachments = currentAttachments.filter((entry) => entry.id !== id)
      return { deleted: id }
    })

    renderLoaded({ batch, items: [autoItem], attachments: [], exceptions: [] }, { activeBatchId: batch.id })
    api.fetchBatch.mockImplementation(async () => ({ batch, items: [autoItem], attachments: currentAttachments, exceptions: [] }))
    await screen.findByRole('region', { name: '交通费 分类' })

    // inbox 与全部发票具备差异化系统样式，整单附件位于报销类目最下方
    const sidebarButtons = within(screen.getByRole('group', { name: '报销类目' })).getAllByRole('button')
    expect(sidebarButtons[0]).toHaveClass('workbench-category-tab--system')
    expect(sidebarButtons[1]).toHaveClass('workbench-category-tab--system', 'workbench-category-tab--all')
    const attachmentsTab = sidebarButtons.at(-1)!
    expect(attachmentsTab).toHaveClass('workbench-category-tab--system', 'workbench-category-tab--attachments')
    expect(attachmentsTab).toHaveTextContent('整单附件')

    // 焦点在备注输入框内粘贴文件不应误触发上传
    openDetail(autoItem.original_filename)
    const noteInput = screen.getByLabelText(/^备注/)
    noteInput.focus()
    fireEvent.paste(noteInput, { clipboardData: { items: [{ kind: 'file', getAsFile: () => new File(['img'], '误粘贴.png', { type: 'image/png' }) }] } })
    expect(api.uploadBatchItems).not.toHaveBeenCalled()

    // 拖放 Word 说明文档到左侧「整单附件」栏目自动切入并上传，可在右侧查看详情并删除
    const docFile = new File(['doc'], '差旅说明.docx', { type: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' })
    fireEvent.drop(attachmentsTab, { dataTransfer: { types: ['Files'], files: [docFile] } })
    await waitFor(() => expect(api.uploadBatchAttachments).toHaveBeenCalledWith(batch.id, [docFile]))
    const attachmentBoard = await screen.findByRole('region', { name: '整单附件列表' })
    expect(await within(attachmentBoard).findByText('差旅说明.docx')).toBeInTheDocument()
    const detailPane = screen.getByRole('complementary', { name: '附件详情' })
    expect(detailPane).toHaveTextContent('差旅说明.docx')
    fireEvent.click(within(detailPane).getByRole('button', { name: '删除附件' }))
    const confirmDialog = await screen.findByRole('dialog', { name: '删除整单附件' })
    fireEvent.click(within(confirmDialog).getByRole('button', { name: '删除附件' }))
    await waitFor(() => expect(api.deleteBatchAttachment).toHaveBeenCalledWith(batch.id, 'batch-att-1'))
  })
})
