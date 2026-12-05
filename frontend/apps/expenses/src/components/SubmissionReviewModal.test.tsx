import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { useEffect } from 'react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { SubmissionReviewModal } from './SubmissionReviewModal'
import type { BatchItem, FeishuPreview } from '../api/client'
import { selectChoice } from '../testChoice'

const api = vi.hoisted(() => ({
  batchItemFileUrl: vi.fn((_batchId: string, itemId: string) => `/files/${itemId}`),
  batchItemReadablePreviewUrl: vi.fn((_batchId: string, itemId: string) => `/previews/${itemId}.png`),
}))
vi.mock('../api/client', async (importOriginal) => ({ ...await importOriginal<typeof import('../api/client')>(), ...api }))
vi.mock('./InvoicePdfReview', () => ({ InvoicePdfReview: ({ infoBandText, onStatusChange, readablePreviewUrl, title }: { infoBandText: string; onStatusChange: (status: 'ready') => void; readablePreviewUrl: (pageNumber: number) => string; title: string }) => {
  useEffect(() => onStatusChange('ready'), [onStatusChange])
  return <div aria-label={title} data-readable-preview-url={readablePreviewUrl(1)} tabIndex={0} title={title}><div aria-label="PDF 下方信息栏">{infoBandText}</div></div>
} }))

const firstItem: BatchItem = {
  id: 'invoice-1',
  batch_id: 'batch-1',
  kind: 'invoice',
  original_filename: '交通费.pdf',
  media_type: 'application/pdf',
  recognition_method: 'pdf_text',
  requires_manual_review: false,
  extracted_text_excerpt: '价税合计 48 元',
  matched_item_type_keys: ['交通服务'],
  classification_category: '交通费',
  classification_status: 'auto',
  amount_cents: 4800,
  amount_verification_status: 'verified',
  information_confirmed: true,
  note: '客户拜访',
  paired_item_id: null,
  sort_order: 0,
  created_at: '2026-07-24T00:00:00.000Z',
  updated_at: '2026-07-24T00:00:00.000Z',
}
const secondItem: BatchItem = { ...firstItem, id: 'invoice-2', original_filename: '招待费.jpg', media_type: 'image/jpeg', recognition_method: 'ocr', requires_manual_review: true, classification_category: '招待费', amount_cents: 12000, matched_item_type_keys: ['餐饮服务'], sort_order: 1 }
const preview: FeishuPreview = {
  batchId: 'batch-1',
  batchUpdatedAt: '2026-07-24T00:00:00.000Z',
  connectionId: 'connection-1',
  connectionName: '飞书费用报销',
  connectionRevision: 1,
  reimbursementPerson: 'Operator',
  totalAmountCents: 16800,
  invoiceCount: 2,
  summary: '报销人：Operator',
  details: [],
  submitMode: 'review',
  accountOptionId: 'account-1',
  feishuUserId: 'feishu-1',
  feishuUserName: '飞书用户',
  attachments: ['报销明细.xlsx', '报销附件.pdf'],
  itineraryAttachments: [{ id: 'itinerary-1', original_filename: '出租车票行程单.pdf', media_type: 'application/pdf', stored_size_bytes: 1024 }],
  workflowFields: [],
  connectFields: [],
  exportDate: '2026-07-24',
  pdfExportSettings: {
    separator: '/',
    fields: ['sequence', 'reimbursement_date', 'filename', 'category', 'amount', 'note'],
  },
  pdfExportSettingsRevision: 'pdf-settings-v1',
}

function renderModal(overrides: Partial<Parameters<typeof SubmissionReviewModal>[0]> = {}) {
  const props: Parameters<typeof SubmissionReviewModal>[0] = {
    batchId: 'batch-1',
    categories: ['交通费', '招待费'],
    connectionId: 'connection-1',
    companyOptionId: '',
    connectSelections: {},
    reimbursementPurpose: '',
    workflowValues: {},
    error: '',
    items: [firstItem, secondItem],
    onClose: vi.fn(),
    onClearError: vi.fn(),
    onCompanyOptionChange: vi.fn(),
    onConnectSelectionChange: vi.fn(),
    onReimbursementPurposeChange: vi.fn(),
    onWorkflowValueChange: vi.fn(),
    onRerecognize: vi.fn(async (item, category) => ({ ...item, classification_category: category })),
    onSaveItem: vi.fn(async (item, input) => ({ ...item, classification_category: input.classification_category, amount_cents: Math.round(input.amount * 100), invoice_type: input.invoice_type, tax_amount_cents: input.tax_amount === null ? null : Math.round(input.tax_amount * 100), note: input.note })),
    onSubmit: vi.fn(),
    open: true,
    preview,
    loadingConnection: false,
    submitting: false,
    ...overrides,
  }
  return { ...render(<SubmissionReviewModal {...props} />), props }
}

describe('SubmissionReviewModal', () => {
  beforeEach(() => vi.clearAllMocks())

  it('restores dialog focus after a failed submission loses focus so Escape can close it', () => {
    const { props, rerender } = renderModal({ items: [firstItem] })
    fireEvent.click(screen.getByRole('button', { name: '确认本张无误' }))
    const submit = screen.getByRole('button', { name: '确认并提交' })
    submit.focus()
    rerender(<SubmissionReviewModal {...props} submitting />)
    // Chromium can drop focus to body when the active button becomes disabled.
    document.body.tabIndex = -1
    document.body.focus()
    document.body.removeAttribute('tabindex')
    expect(document.activeElement).toBe(document.body)
    rerender(<SubmissionReviewModal {...props} error="请求失败" />)
    const dialog = screen.getByRole('dialog', { name: '流程信息与发票核对' })
    expect(dialog).toHaveFocus()
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(props.onClose).toHaveBeenCalledOnce()
    expect(props.onSubmit).not.toHaveBeenCalled()
  })

  it('keeps a focused review field when a submission error arrives', () => {
    const { props, rerender } = renderModal({ items: [firstItem] })
    const field = screen.getByRole('textbox', { name: '报销事由补充（选填）' })
    field.focus()
    rerender(<SubmissionReviewModal {...props} error="请求失败" />)
    expect(field).toHaveFocus()
  })

  it('omits the duplicate top connection summary and shows category totals without repeating the applicant name', () => {
    renderModal({ items: [firstItem, secondItem] })

    expect(screen.queryByRole('button', { name: '选择飞书组织' })).not.toBeInTheDocument()
    expect(screen.queryByText(/^提交至：/)).not.toBeInTheDocument()
    expect(screen.queryByText(/^申请人：/)).not.toBeInTheDocument()
    expect(screen.queryByText('feishu-1')).not.toBeInTheDocument()
    expect(screen.getByText('飞书用户')).toBeInTheDocument()
    const totalCard = screen.getByText('本次流程合计').closest<HTMLElement>('.submission-review__batch-total')!
    expect(totalCard).toHaveTextContent('¥168.00')
    expect(totalCard).toHaveTextContent('共 2 张发票')
    expect(totalCard).not.toHaveTextContent('Operator')
    const breakdown = within(totalCard).getByRole('list', { name: '各类目金额汇总' })
    expect(breakdown).toHaveTextContent('交通费（1 张）')
    expect(breakdown).toHaveTextContent('¥48.00')
    expect(breakdown).toHaveTextContent('招待费（1 张）')
    expect(breakdown).toHaveTextContent('¥120.00')
  })

  it('keeps the workflow fixed inside the modal and invalidates proof when its saved target changes', () => {
    const { props, rerender } = renderModal({ items: [firstItem], targetLabel: '上海实创，费用报销', preview: { ...preview, connectionName: '上海实创' } })
    expect(screen.queryByRole('combobox', { name: '选择报销流程' })).not.toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: '选择飞书组织' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '确认本张无误' }))
    expect(screen.getByRole('button', { name: '确认并提交' })).toBeEnabled()
    rerender(<SubmissionReviewModal {...props} connectionId="configured-alternative" targetLabel="广荟食品，费用报销" preview={{ ...preview, connectionId: 'configured-alternative', connectionName: '广荟食品' }} />)
    expect(screen.getByRole('button', { name: '确认本张无误' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '确认并提交' })).not.toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: '选择报销流程' })).not.toBeInTheDocument()
  })

  it('directs a missing target back to the batch header and never exposes a temporary selector', () => {
    const { props } = renderModal({ connectionId: '', preview: null })
    expect(screen.getByText('请关闭窗口，在批次顶部选择报销流程。')).toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: '选择飞书组织' })).not.toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: '选择报销流程' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '取消' }))
    expect(props.onClose).toHaveBeenCalledOnce()
    expect(props.onSubmit).not.toHaveBeenCalled()
  })

  it('names the final submission action after the saved approval', () => {
    renderModal({ items: [firstItem], targetLabel: '合成组织，差旅费用', targetApprovalName: '差旅费用' })
    fireEvent.click(screen.getByRole('button', { name: '确认本张无误' }))
    expect(screen.getByRole('button', { name: '提交至「差旅费用」' })).toBeEnabled()
  })

  it('distinguishes the selected legal company from the approval connection', () => {
    const companyField = { widgetId: 'configured-company', name: '所属公司', required: true, options: [{ value: 'legal-company', label: '合成公司甲' }] }
    const { props, rerender } = renderModal({ companyOptionId: 'legal-company', preview: { ...preview, connectionName: '广荟食品', companyField } })
    expect(screen.getByRole('combobox', { name: '选择所属公司' })).toHaveTextContent('合成公司甲')
    expect(screen.getByRole('status', { name: '提交条件' })).not.toHaveTextContent('选择所属公司')
    rerender(<SubmissionReviewModal {...props} companyOptionId="" />)
    expect(screen.getByRole('status', { name: '提交条件' })).toHaveTextContent('选择所属公司')
    rerender(<SubmissionReviewModal {...props} preview={{ ...preview, connectionName: '广荟食品', workflowFields: [{ widgetId: 'company-workflow', selectionKey: 'company-choice', name: '公司名称', type: 'radioV2', required: true, placement: 'topLevel', categories: [], options: [{ value: 'company-b', label: '合成公司乙' }] }] }} workflowValues={{ 'company-choice': 'company-b' }} />)
    expect(screen.getByRole('combobox', { name: '选择公司名称' })).toHaveTextContent('合成公司乙')
  })

  it('shows the original connection on a revision without offering a company switch', () => {
    renderModal({ isRevision: true, items: [firstItem], preview: { ...preview, connectionName: '上海实创' } })
    expect(screen.getByText('上海实创')).toBeInTheDocument()
    expect(screen.getByText(/沿原审批重新提交.*审批连接和审批流程保持不变。/)).toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: '选择飞书组织' })).not.toBeInTheDocument()
    expect(screen.queryByText(/可切换至/)).not.toBeInTheDocument()
  })

  it('collects an optional purpose description with inline placeholder guidance and live Feishu reason preview', () => {
    const onReimbursementPurposeChange = vi.fn()
    renderModal({ onReimbursementPurposeChange, reimbursementPurpose: '用于客户项目现场沟通' })

    const field = screen.getByLabelText('报销事由补充（选填）')
    expect(field).toHaveValue('用于客户项目现场沟通')
    expect(field).toHaveAttribute('maxlength', '500')
    expect(field).toHaveAttribute('placeholder', '这段文字会显示在飞书“报销事由”的最上方，仅用于说明本次报销的用途。')
    const reasonPreview = screen.getByLabelText('飞书报销事由预览')
    expect(reasonPreview).toHaveTextContent('报销用途：用于客户项目现场沟通')
    expect(reasonPreview).toHaveTextContent(preview.summary)
    fireEvent.change(field, { target: { value: '补充后的用途说明' } })
    expect(onReimbursementPurposeChange).toHaveBeenCalledWith('补充后的用途说明')
  })

  it('aligns PDF info band truncation with backend export limits for long filenames and notes', () => {
    const longFilename = '这是一段超过二十八个字符的超长原始发票文件名用于验证预览截断规则.pdf'
    const longNote = '这是一段超过二十八个字但不超过一百个字的详细报销备注说明用于核实预览与导出均不硬截断'
    renderModal({
      items: [{ ...firstItem, original_filename: longFilename, note: longNote }],
      preview: {
        ...preview,
        pdfExportSettings: { separator: '/', fields: ['sequence', 'filename', 'note'] },
      },
    })

    const infoBand = screen.getByLabelText('PDF 下方信息栏')
    expect(infoBand).toHaveTextContent(`文件 ${longFilename.slice(0, 27)}…`)
    expect(infoBand).toHaveTextContent(`备注 ${longNote}`)
  })

  it('uses the server-rendered readable page as the PDF review base', () => {
    renderModal({ items: [firstItem] })

    const invoicePreview = screen.getByTitle('发票预览：交通费.pdf')
    expect(invoicePreview).toHaveAttribute('data-readable-preview-url', '/previews/invoice-1.png')
    expect(within(invoicePreview).getByLabelText('PDF 下方信息栏')).toHaveTextContent('金额 ¥48.00')
    expect(api.batchItemReadablePreviewUrl).toHaveBeenCalledWith('batch-1', 'invoice-1', 1)
  })

  it('merges review confirmation and final submission into one action beside the top preview controls', () => {
    renderModal({ items: [firstItem] })

    const controls = screen.getByRole('region', { name: '预览与提交操作' })
    const previewEl = screen.getByRole('region', { name: '发票预览：交通费.pdf' })

    expect(within(controls).getByRole('button', { name: '确认本张无误' })).toBeInTheDocument()
    expect(within(controls).queryByRole('button', { name: '确认并提交' })).not.toBeInTheDocument()
    expect(controls.compareDocumentPosition(previewEl) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()
    fireEvent.click(within(controls).getByRole('button', { name: '确认本张无误' }))
    expect(within(controls).getByRole('button', { name: '确认并提交' })).toBeEnabled()
  })

  it('reviews invoices in the same ascending issue-date order as the exports', () => {
    renderModal({
      items: [
        { ...firstItem, invoice_date: '2026-07-24' },
        { ...secondItem, invoice_date: '2026-07-03' },
      ],
    })

    expect(screen.getAllByText('招待费.jpg').length).toBeGreaterThan(0)
    expect(screen.getByRole('button', { name: '查看第 1 张发票：招待费.jpg' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '查看第 2 张发票：交通费.pdf' })).toBeInTheDocument()
    expect(screen.queryByText('1 / 2')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '上一张发票' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '下一张发票' })).not.toBeInTheDocument()
  })

  it('shows recognized values over the original and requires every invoice to be reviewed', () => {
    const { props } = renderModal()

    const highlights = screen.getByLabelText('识别内容高亮')
    expect(highlights).toHaveTextContent('金额')
    expect(highlights).toHaveTextContent('¥48.00')
    expect(highlights).toHaveTextContent('类别')
    expect(highlights).toHaveTextContent('交通费')
    expect(highlights).toHaveTextContent('交通服务')
    expect(screen.getAllByLabelText('PDF 下方信息栏').find((element) => !element.closest('[hidden]'))).toHaveTextContent('报销日期 2026-07-24')
    expect(screen.getAllByLabelText('PDF 下方信息栏').find((element) => !element.closest('[hidden]'))).toHaveTextContent('备注 客户拜访')
    expect(screen.queryByRole('button', { name: '确认并提交' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '确认本张并查看下一张' }))
    const image = screen.getByRole('img', { name: '发票预览：招待费.jpg' })
    expect(image).toBeInTheDocument()
    fireEvent.load(image)
    fireEvent.click(screen.getByRole('button', { name: '确认本张无误' }))
    const submit = screen.getByRole('button', { name: '确认并提交' })
    expect(submit).toBeEnabled()
    fireEvent.click(submit)
    expect(props.onSubmit).toHaveBeenCalledWith(['invoice-1', 'invoice-2'])
  })

  it('shows and requires the tax amount only for a special VAT invoice', async () => {
    const specialItem: BatchItem = {
      ...firstItem,
      invoice_type: '增值税专用发票',
      tax_amount_cents: null,
    }
    const onSaveItem = vi.fn(async (item: BatchItem, input: { classification_category: string; amount: number; invoice_type: '普通发票' | '增值税专用发票'; tax_amount: number | null; note: string }) => ({
      ...item,
      invoice_type: input.invoice_type,
      tax_amount_cents: input.tax_amount === null ? null : Math.round(input.tax_amount * 100),
    }))
    const { props, rerender } = renderModal({ items: [specialItem], onSaveItem })

    expect(screen.getByLabelText('识别内容高亮')).toHaveTextContent('增值税专用发票')
    expect(screen.getByRole('button', { name: '请先补充税额' })).toBeDisabled()
    fireEvent.click(within(screen.getByLabelText('Excel 明细')).getByRole('button', { name: '待补充' }))
    fireEvent.change(screen.getByLabelText('修改税额'), { target: { value: '16.98' } })
    fireEvent.click(screen.getByRole('button', { name: '保存本张修改' }))

    await waitFor(() => expect(onSaveItem).toHaveBeenCalledWith(specialItem, expect.objectContaining({
      invoice_type: '增值税专用发票',
      tax_amount: 16.98,
    })))
    rerender(<SubmissionReviewModal {...props} items={[{ ...specialItem, tax_amount_cents: 1_698 }]} />)
    expect(screen.getByRole('button', { name: '¥16.98' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '确认本张无误' })).toBeEnabled()
  })

  it('shows current company choices and blocks submission until the required company is selected', () => {
    const onCompanyOptionChange = vi.fn()
    const companyPreview = {
      ...preview,
      companyField: {
        widgetId: 'company',
        name: '所属公司',
        required: true,
        options: [
          { value: 'company-1', label: '恒伟实创（上海）食品科技有限公司' },
          { value: 'company-2', label: '上海实创食品科技有限公司' },
        ],
      },
    }
    renderModal({ companyOptionId: '', items: [firstItem], onCompanyOptionChange, preview: companyPreview })

    fireEvent.click(screen.getByRole('button', { name: '确认本张无误' }))
    expect(screen.getByRole('button', { name: '确认并提交' })).toBeDisabled()
    fireEvent.click(screen.getByRole('combobox', { name: '选择所属公司' }))
    fireEvent.click(screen.getByRole('option', { name: '上海实创食品科技有限公司' }))

    expect(onCompanyOptionChange).toHaveBeenCalledWith('company-2')
  })

  it('shows Guanghui workflow fields and only requires tax fields when a special VAT invoice is selected', () => {
    const onWorkflowValueChange = vi.fn()
    const guanghuiPreview: FeishuPreview = {
      ...preview,
      connectionName: '广荟食品',
      workflowFields: [
        { widgetId: 'company', selectionKey: 'company', name: '公司名称', type: 'radioV2', required: true, placement: 'topLevel', categories: [], options: [{ value: 'guanghui', label: '广荟食品' }] },
        { widgetId: 'business-type', selectionKey: 'business-type', name: '业务类型', type: 'radioV2', required: true, placement: 'topLevel', categories: [], options: [{ value: 'daily-expense', label: '日常费用' }] },
        { widgetId: 'reimbursement-method', selectionKey: 'reimbursement-method', name: '报销方式', type: 'radioV2', required: true, placement: 'topLevel', categories: [], options: [{ value: 'employee', label: '员工报销' }] },
        { widgetId: 'vat', selectionKey: 'vat:transport', name: '是否增值税专票', type: 'radioV2', required: true, placement: 'detailRow', categories: ['交通费'], options: [{ value: 'yes', label: '是' }, { value: 'no', label: '否' }] },
        { widgetId: 'tax', selectionKey: 'tax:transport', name: '税额', type: 'number', required: true, placement: 'detailRow', categories: ['交通费'], options: [], visibleWhen: { selectionKey: 'vat:transport', values: ['yes'] } },
      ],
    }
    const { rerender, props } = renderModal({ items: [firstItem], onWorkflowValueChange, preview: guanghuiPreview, workflowValues: {} })

    expect(screen.getByText('广荟食品审批信息')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '确认本张无误' })).toBeEnabled()
    fireEvent.click(screen.getByRole('combobox', { name: '选择公司名称' }))
    fireEvent.click(screen.getByRole('option', { name: '广荟食品' }))
    expect(onWorkflowValueChange).toHaveBeenCalledWith('company', 'guanghui')
    expect(screen.getByRole('combobox', { name: '选择业务类型' })).toBeInTheDocument()
    expect(screen.getByRole('combobox', { name: '选择报销方式' })).toBeInTheDocument()
    expect(screen.queryByLabelText('交通费，税额')).not.toBeInTheDocument()

    rerender(<SubmissionReviewModal {...props} workflowValues={{ company: 'guanghui', 'business-type': 'daily-expense', 'reimbursement-method': 'employee', 'vat:transport': 'yes' }} />)
    expect(screen.getByLabelText('交通费，税额')).toBeInTheDocument()
  })

  it('only asks for a receipt account when the selected reimbursement method makes it visible', () => {
    const conditionalAccountPreview: FeishuPreview = {
      ...preview,
      connectionName: '广荟食品',
      workflowFields: [
        { widgetId: 'reimbursement-method', selectionKey: 'reimbursement-method', name: '报销方式', type: 'radioV2', required: true, placement: 'topLevel', categories: [], options: [{ value: 'bank-transfer', label: '银行转账' }, { value: 'advance-offset', label: '冲备用金' }] },
      ],
      receiptAccount: { name: '收款账户', required: true, configured: false, visibleWhen: { selectionKey: 'reimbursement-method', values: ['bank-transfer'] } },
    }
    const { rerender, props } = renderModal({ items: [firstItem], preview: conditionalAccountPreview, workflowValues: { 'reimbursement-method': 'advance-offset' } })

    expect(screen.getByRole('status', { name: '提交条件' })).not.toHaveTextContent('设置收款账户')
    expect(screen.queryByText('当前报销方式需要收款账户。请关闭本窗口后，在工作台右上角「收款账户」或侧栏「偏好设置」完成填写，再重新预览提交。')).not.toBeInTheDocument()

    rerender(<SubmissionReviewModal {...props} workflowValues={{ 'reimbursement-method': 'bank-transfer' }} />)
    expect(screen.getByRole('status', { name: '提交条件' })).toHaveTextContent('设置收款账户')
    expect(screen.getByText('当前报销方式需要收款账户。请关闭本窗口后，在工作台右上角「收款账户」或侧栏「偏好设置」完成填写，再重新预览提交。')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '确认本张无误' }))
    const submit = screen.getByRole('button', { name: '确认并提交' })
    expect(submit).toBeDisabled()
    fireEvent.click(submit)
    expect(props.onSubmit).not.toHaveBeenCalled()
    rerender(<SubmissionReviewModal {...props} workflowValues={{ 'reimbursement-method': 'advance-offset' }} />)
    expect(submit).toBeEnabled()
    fireEvent.click(submit)
    expect(props.onSubmit).toHaveBeenCalledWith([firstItem.id])
  })

  it('explains every remaining requirement beside the disabled final submit action', () => {
    const blockedPreview = {
      ...preview,
      companyField: {
        widgetId: 'company',
        name: '所属公司',
        required: true,
        options: [{ value: 'company-1', label: '恒伟实创（上海）食品科技有限公司' }],
      },
      connectFields: [
        { widgetId: 'travel', selectionKey: 'travel:option', name: '差旅费 → 出差申请', required: true, placement: 'detailRow' as const, categories: ['差旅费'], options: [] },
        { widgetId: 'activity', selectionKey: 'activity:option', name: '团建费 → 活动经费申请', required: true, placement: 'detailRow' as const, categories: ['团建费'], options: [] },
      ],
    }
    renderModal({ companyOptionId: '', connectSelections: {}, items: [firstItem], preview: blockedPreview })

    const requirements = screen.getByRole('status', { name: '提交条件' })
    expect(requirements.closest('.submission-review__titlebar')).not.toBeNull()
    expect(requirements).toHaveTextContent('还差 4 项即可提交')
    expect(requirements).toHaveTextContent('核对剩余 1 张发票')
    expect(requirements).toHaveTextContent('选择所属公司')
    expect(requirements).toHaveTextContent('选择差旅费 → 出差申请')
    expect(requirements).toHaveTextContent('选择团建费 → 活动经费申请')
    fireEvent.click(screen.getByRole('button', { name: '确认本张无误' }))
    expect(screen.getByRole('button', { name: '确认并提交' })).toBeDisabled()
  })

  it('lets the user explicitly select the newest approved option for every missing association', () => {
    const onConnectSelectionChange = vi.fn()
    const reusablePreview = {
      ...preview,
      connectFields: [
        {
          widgetId: 'travel',
          selectionKey: 'travel:option',
          name: '差旅费 → 出差申请',
          required: true,
          placement: 'detailRow' as const,
          categories: ['差旅费'],
          options: [
            { instanceCode: 'travel-newest', approvalCode: 'travel', approvalName: '出差申请', title: '广州出差', serialId: '202607240004', status: 'approved', startTime: '2', endTime: '' },
            { instanceCode: 'travel-older', approvalCode: 'travel', approvalName: '出差申请', title: '流程测试', serialId: '202607230006', status: 'approved', startTime: '1', endTime: '' },
          ],
        },
        {
          widgetId: 'activity',
          selectionKey: 'activity:option',
          name: '团建费 → 活动经费申请',
          required: true,
          placement: 'detailRow' as const,
          categories: ['团建费'],
          options: [
            { instanceCode: 'activity-newest', approvalCode: 'activity', approvalName: '活动经费申请', title: '团建', serialId: '202607240005', status: 'approved', startTime: '2', endTime: '' },
            { instanceCode: 'activity-older', approvalCode: 'activity', approvalName: '活动经费申请', title: '旧团建', serialId: '202607240002', status: 'approved', startTime: '1', endTime: '' },
          ],
        },
      ],
    }
    renderModal({ connectSelections: {}, items: [firstItem], onConnectSelectionChange, preview: reusablePreview })

    expect(screen.getByText('已通过的关联审批可以重复使用，不会因之前提交过报销而失效。')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '选择每项最新一条' }))

    expect(onConnectSelectionChange).toHaveBeenNthCalledWith(1, 'travel:option', 'travel-newest')
    expect(onConnectSelectionChange).toHaveBeenNthCalledWith(2, 'activity:option', 'activity-newest')
  })

  it('does not allow confirmation before the current invoice preview loads', () => {
    renderModal({ items: [secondItem] })

    expect(screen.getByRole('button', { name: '正在加载票面…' })).toBeDisabled()
    fireEvent.load(screen.getByRole('img', { name: '发票预览：招待费.jpg' }))
    expect(screen.getByRole('button', { name: '确认本张无误' })).toBeEnabled()
  })

  it('uses the server-rendered readable preview for a railway electronic ticket', () => {
    const railwayItem = {
      ...firstItem,
      original_filename: '26449123471000331072-电子发票.pdf',
      matched_item_type_keys: ['铁路电子客票'],
    }
    renderModal({ items: [railwayItem] })

    const image = screen.getByRole('img', { name: `发票预览：${railwayItem.original_filename}` })
    expect(image).toHaveAttribute('src', '/previews/invoice-1.png')
    expect(api.batchItemReadablePreviewUrl).toHaveBeenCalledWith('batch-1', 'invoice-1')
  })

  it('does not infer railway preview behavior from a filename', () => {
    const railwayItem = {
      ...firstItem,
      original_filename: '２６４４９１２３４７１０００３３１０７２-电子发票.pdf',
      matched_item_type_keys: ['交通服务'],
    }
    renderModal({ items: [railwayItem] })

    expect(screen.queryByRole('img', { name: `发票预览：${railwayItem.original_filename}` })).not.toBeInTheDocument()
    expect(screen.getByTitle(`发票预览：${railwayItem.original_filename}`)).toBeInTheDocument()
  })

  it('switches invoices with the up and down arrow keys outside editable controls', () => {
    renderModal()

    expect(screen.getByTitle('发票预览：交通费.pdf')).toBeInTheDocument()
    fireEvent.keyDown(window, { key: 'ArrowDown' })
    expect(screen.getByRole('img', { name: '发票预览：招待费.jpg' })).toBeInTheDocument()
    fireEvent.keyDown(window, { key: 'ArrowUp' })
    expect(screen.getByTitle('发票预览：交通费.pdf')).toBeInTheDocument()
  })

  it('keeps arrow-key navigation active while the rendered PDF has focus', () => {
    renderModal()
    const pdf = screen.getByTitle('发票预览：交通费.pdf')
    pdf.focus()

    fireEvent.keyDown(pdf, { key: 'ArrowDown' })

    expect(screen.getByRole('img', { name: '发票预览：招待费.jpg' })).toBeInTheDocument()
  })

  it('renders retained itinerary attachment names from the public attachment shape', () => {
    renderModal()
    expect(screen.getByLabelText('随飞书提交的其他附件')).toHaveTextContent('出租车票行程单.pdf')
  })

  it('edits displayed export data and invalidates the current visual check', async () => {
    const onSaveItem = vi.fn(async (item: BatchItem, input: { classification_category: string; amount: number; invoice_type: '普通发票' | '增值税专用发票'; tax_amount: number | null; note: string }) => ({ ...item, amount_cents: Math.round(input.amount * 100), classification_category: input.classification_category, invoice_type: input.invoice_type, tax_amount_cents: input.tax_amount === null ? null : Math.round(input.tax_amount * 100), note: input.note }))
    renderModal({ onSaveItem })

    const metadata = screen.getByLabelText('Excel 明细')
    fireEvent.click(within(metadata).getByRole('button', { name: '¥48.00' }))
    fireEvent.change(screen.getByLabelText('修改金额'), { target: { value: '52.30' } })
    fireEvent.click(screen.getByRole('button', { name: '保存本张修改' }))

    await waitFor(() => expect(onSaveItem).toHaveBeenCalledWith(firstItem, { classification_category: '交通费', amount: 52.3, invoice_type: '普通发票', tax_amount: null, note: '客户拜访' }))
    expect(within(metadata).getByRole('button', { name: '¥52.30' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '确认本张并查看下一张' })).toBeEnabled()
  })

  it('keeps the workflow fixed and submission disabled while saving a reviewed invoice', async () => {
    let resolveSave: ((item: BatchItem) => void) | undefined
    const onSaveItem = vi.fn(() => new Promise<BatchItem>((resolve) => { resolveSave = resolve }))
    renderModal({ onSaveItem })

    const metadata = screen.getByLabelText('Excel 明细')
    fireEvent.click(within(metadata).getByRole('button', { name: '¥48.00' }))
    fireEvent.change(screen.getByLabelText('修改金额'), { target: { value: '52.30' } })
    fireEvent.click(screen.getByRole('button', { name: '保存本张修改' }))

    expect(screen.queryByRole('combobox', { name: '选择飞书组织' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '确认本张并查看下一张' })).toBeDisabled()
    resolveSave?.({ ...firstItem, amount_cents: 5230 })
    await waitFor(() => expect(within(metadata).getByRole('button', { name: '¥52.30' })).toBeEnabled())
  })

  it('disables modal mutations while a replacement connection preview is loading', () => {
    renderModal({ loadingConnection: true })

    expect(screen.queryByRole('combobox', { name: '选择飞书组织' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '¥48.00' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '按指定类目重新识别' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '确认本张并查看下一张' })).toBeDisabled()
  })

  it('uses the pencil action to apply a newly selected recognition module', async () => {
    const onRerecognize = vi.fn(async (item: BatchItem, category: string) => ({ ...item, classification_category: category }))
    renderModal({ onRerecognize })

    fireEvent.click(screen.getByRole('button', { name: '按指定类目重新识别' }))
    selectChoice(screen.getByLabelText('指定识别类目'), '招待费')
    fireEvent.click(screen.getByRole('button', { name: '按此类目重新识别并修改' }))

    await waitFor(() => expect(onRerecognize).toHaveBeenCalledWith(firstItem, '招待费'))
  })

  it('shows a default-settings action beside the workflow approval info heading and triggers the callback', () => {
    const onOpenWorkflowDefaults = vi.fn()
    render(<SubmissionReviewModal
      batchId="batch-1"
      categories={['交通费']}
      companyOptionId=""
      connectSelections={{}}
      connectionId="guanghui"
      error=""
      items={[firstItem]}
      onClearError={vi.fn()}
      onClose={vi.fn()}
      onCompanyOptionChange={vi.fn()}
      onConnectSelectionChange={vi.fn()}
      onOpenWorkflowDefaults={onOpenWorkflowDefaults}
      onReimbursementPurposeChange={vi.fn()}
      onRerecognize={vi.fn()}
      onSaveItem={vi.fn()}
      onSubmit={vi.fn()}
      onWorkflowValueChange={vi.fn()}
      open
      preview={{
        ...preview,
        connectionId: 'guanghui',
        connectionName: '广荟食品',
        companyField: undefined,
        workflowFields: [
          { widgetId: 'guanghui-company', selectionKey: 'guanghui-company', name: '公司名称', type: 'radioV2', required: true, placement: 'topLevel', categories: [], options: [{ value: 'gh-1', label: '广荟食品' }] },
          { widgetId: 'guanghui-business-type', selectionKey: 'guanghui-business-type', name: '业务类型', type: 'radioV2', required: true, placement: 'topLevel', categories: [], options: [{ value: 'daily', label: '日常费用' }] },
        ],
      }}
      reimbursementPurpose=""
      submitting={false}
      workflowValues={{}}
    />)

    const settingsButton = screen.getByRole('button', { name: '设置广荟食品默认审批信息' })
    expect(settingsButton).toHaveTextContent('默认设置')
    fireEvent.click(settingsButton)
    expect(onOpenWorkflowDefaults).toHaveBeenCalledTimes(1)
  })

  it('formats read-only draft amounts consistently with batch totals and shows 待补充 when missing', () => {
    const { rerender, props } = renderModal({
      items: [{ ...firstItem, amount_cents: 105_948, invoice_type: '增值税专用发票', tax_amount_cents: null }],
      preview: { ...preview, totalAmountCents: 105_948 },
    })

    const detailSection = screen.getByLabelText('Excel 明细')
    expect(within(detailSection).getByRole('button', { name: '¥1,059.48' })).toBeInTheDocument()
    expect(within(detailSection).getByRole('button', { name: '待补充' })).toBeInTheDocument()

    rerender(<SubmissionReviewModal {...props} items={[{ ...firstItem, amount_cents: null }]} />)
    expect(within(screen.getByLabelText('Excel 明细')).getByRole('button', { name: '待补充' })).toBeInTheDocument()
  })

  it('orders detail-row connect fields above top-level connect fields and collapses optional unselected top-level connect by default', () => {
    const onConnectSelectionChange = vi.fn()
    const layeredPreview = {
      ...preview,
      connectFields: [
        {
          widgetId: 'top-connect',
          selectionKey: 'top-connect',
          name: '关联审批',
          required: false,
          placement: 'topLevel' as const,
          categories: [],
          options: [
            { instanceCode: 'top-1', approvalCode: 'general', approvalName: '通用审批', title: '专项预算', serialId: 'TOP001', status: 'approved', startTime: '', endTime: '' },
          ],
        },
        {
          widgetId: 'activity-connect',
          selectionKey: 'activity-connect:entertainment:group-1',
          groupId: 'group-1',
          name: '招待费 · 发票组 1 → 活动经费申请',
          required: true,
          placement: 'detailRow' as const,
          categories: ['招待费'],
          selectedInstanceCode: 'act-1',
          selectedLabel: '活动经费申请 #ACT001',
          options: [
            { instanceCode: 'act-1', approvalCode: 'activity', approvalName: '活动经费申请', title: '客户晚宴', serialId: 'ACT001', status: 'approved', startTime: '', endTime: '' },
          ],
        },
        {
          widgetId: 'travel-connect',
          selectionKey: 'travel-connect:travel',
          name: '差旅费 → 出差申请',
          required: true,
          placement: 'detailRow' as const,
          categories: ['差旅费'],
          options: [
            { instanceCode: 'trv-1', approvalCode: 'travel', approvalName: '出差申请', title: '上海出差', serialId: 'TRV001', status: 'approved', startTime: '', endTime: '' },
          ],
        },
      ],
    }

    renderModal({ connectSelections: {}, items: [firstItem], onConnectSelectionChange, preview: layeredPreview })

    const connectSection = screen.getByRole('region', { name: '关联审批' })
    const detailSection = within(connectSection).getByLabelText('明细行关联审批')
    const topLevelSection = within(connectSection).getByLabelText('整单关联审批（选填）')

    // 明细行关联必须在整单关联上方
    expect(detailSection.compareDocumentPosition(topLevelSection) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy()

    // 明细行分组项显示清晰只读核对，未分组明细行标明「费用类型（明细行）→ 审批名」
    expect(detailSection).toHaveTextContent('招待费 · 组 1 → 活动经费申请 #ACT001')
    expect(within(detailSection).getByRole('combobox', { name: '选择差旅费（明细行）→ 出差申请' })).toBeInTheDocument()

    // 顶层非必填且未选中时默认折叠，不直接展示下拉框
    expect(within(topLevelSection).queryByRole('combobox')).not.toBeInTheDocument()
    const expandButton = within(topLevelSection).getByRole('button', { name: '展开填写' })
    fireEvent.click(expandButton)

    // 展开后可选择顶层整单关联审批
    const topSelect = within(topLevelSection).getByRole('combobox', { name: '选择整单关联审批（选填）' })
    selectChoice(topSelect, 'top-1')
    expect(onConnectSelectionChange).toHaveBeenCalledWith('top-connect', 'top-1')
  })

  it('keeps required top-level connect expanded and marks missing grouped detail bindings clearly', () => {
    const requiredTopPreview = {
      ...preview,
      connectFields: [
        {
          widgetId: 'top-connect',
          selectionKey: 'top-connect',
          name: '关联审批',
          required: true,
          placement: 'topLevel' as const,
          categories: [],
          options: [
            { instanceCode: 'top-1', approvalCode: 'general', approvalName: '通用审批', title: '预算申请', serialId: 'TOP001', status: 'approved', startTime: '', endTime: '' },
          ],
        },
        {
          widgetId: 'activity-connect',
          selectionKey: 'activity-connect:entertainment:group-2',
          groupId: 'group-2',
          name: '招待费 · 组 1 → 活动经费申请',
          required: true,
          placement: 'detailRow' as const,
          categories: ['招待费'],
          options: [],
        },
      ],
    }

    renderModal({ connectSelections: {}, items: [firstItem], preview: requiredTopPreview })

    const detailSection = screen.getByLabelText('明细行关联审批')
    expect(detailSection).toHaveTextContent('未绑定审批，请关闭窗口并在分类审核看板为该组选择关联审批')

    const topLevelSection = screen.getByLabelText('整单关联审批')
    expect(within(topLevelSection).queryByRole('button', { name: '展开填写' })).not.toBeInTheDocument()
    expect(within(topLevelSection).getByRole('combobox', { name: '选择整单关联审批' })).toBeInTheDocument()
  })

  it('stays on the next invoice after saving and confirming even when items reorder or preview refreshes asynchronously', async () => {
    const thirdItem: BatchItem = {
      ...firstItem,
      id: 'invoice-3',
      original_filename: '办公费.pdf',
      classification_category: '交通费',
      amount_cents: 8800,
      invoice_date: '2026-07-26',
      sort_order: 2,
    }
    const itemsList: BatchItem[] = [
      { ...firstItem, invoice_date: '2026-07-10' },
      { ...secondItem, id: 'invoice-2', original_filename: '差旅费.pdf', media_type: 'application/pdf', invoice_date: '2026-07-15' },
      thirdItem,
    ]

    let resolveSave: ((value: BatchItem) => void) | null = null
    const onSaveItem = vi.fn((item: BatchItem) => new Promise<BatchItem>((resolve) => {
      resolveSave = resolve
      void item
    }))

    const { props, rerender } = renderModal({ items: itemsList, onSaveItem })

    // Verify we start on invoice-1 (交通费.pdf)
    expect(screen.getByRole('region', { name: '发票预览：交通费.pdf' })).toBeInTheDocument()

    // Click inline note button to edit note on invoice-1 so the primary button becomes "保存并确认下一张"
    const metadata = screen.getByLabelText('Excel 明细')
    fireEvent.click(within(metadata).getByRole('button', { name: '客户拜访' }))
    const noteInput = within(metadata).getByRole('textbox')
    fireEvent.change(noteInput, { target: { value: '已补充报销说明' } })
    fireEvent.click(screen.getByRole('button', { name: '保存并确认下一张' }))

    expect(onSaveItem).toHaveBeenCalledOnce()

    // Simulate backend save updating invoice-1's date so it reorders AFTER invoice-2,
    // plus parent refreshing preview object reference while modal stays open.
    const savedItem: BatchItem = { ...itemsList[0]!, note: '已补充报销说明', invoice_date: '2026-07-20' }
    resolveSave!(savedItem)
    rerender(
      <SubmissionReviewModal
        {...props}
        items={[savedItem, itemsList[1]!, itemsList[2]!]}
        preview={{ ...preview, batchUpdatedAt: '2026-07-24T01:00:00.000Z' }}
      />,
    )

    // Must advance cleanly to invoice-2 (差旅费.pdf) and NEVER bounce back to invoice-1
    await waitFor(() => {
      expect(screen.getByRole('region', { name: '发票预览：差旅费.pdf' })).toBeInTheDocument()
    })

    // Confirm invoice-2 and advance to invoice-3 (办公费.pdf)
    fireEvent.click(screen.getByRole('button', { name: '确认本张并查看下一张' }))
    await waitFor(() => {
      expect(screen.getByRole('region', { name: '发票预览：办公费.pdf' })).toBeInTheDocument()
    })

    // A subsequent preview refresh while open must keep us on invoice-3 rather than resetting to item 1
    rerender(
      <SubmissionReviewModal
        {...props}
        items={[savedItem, itemsList[1]!, itemsList[2]!]}
        preview={{ ...preview, batchUpdatedAt: '2026-07-24T02:00:00.000Z' }}
      />,
    )
    expect(screen.getByRole('region', { name: '发票预览：办公费.pdf' })).toBeInTheDocument()
  })

  it('does not switch invoices when ArrowDown is pressed inside a focused combobox', () => {
    renderModal({ items: [firstItem, secondItem] })
    expect(screen.getByRole('region', { name: '发票预览：交通费.pdf' })).toBeInTheDocument()
    const metadata = screen.getByLabelText('Excel 明细')
    fireEvent.click(within(metadata).getByRole('button', { name: '交通费' }))
    const categoryCombobox = within(metadata).getByRole('combobox')
    categoryCombobox.focus()
    fireEvent.keyDown(categoryCombobox, { key: 'ArrowDown' })
    expect(screen.getByRole('region', { name: '发票预览：交通费.pdf' })).toBeInTheDocument()
  })
})
