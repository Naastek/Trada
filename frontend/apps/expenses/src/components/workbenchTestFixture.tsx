import { fireEvent, render, screen, within } from '@testing-library/react'
import type { ComponentProps } from 'react'
import { afterEach, beforeEach, vi, type Mock } from 'vitest'
import type { Batch, BatchAttachment, BatchItem, Exception } from '../api/client'
import { EXPENSES_TOAST_EVENT } from './toastEvents'

type WorkbenchMockApi = Record<
  'createBatch' | 'uploadBatchItems' | 'fetchBatch' | 'fetchBatches' |
  'fetchFeishuStatus' | 'fetchBatchExpenseTypes' | 'fetchFeishuTargets' | 'updateBatchFeishuTarget' | 'fetchReceiptAccountSetting' | 'saveReceiptAccountSetting',
  Mock
> & { fetchFeishuOptions?: Mock }

export function createWorkbenchTestFixture(
  api: WorkbenchMockApi,
  Workbench: typeof import('./Workbench').Workbench,
  ToastProvider: typeof import('@trada/ui/toast').ToastProvider,
) {
  const batch: Batch = { id: 'batch-1', owner_auth_user_id: 'user-1', title: '', status: 'draft', feishu_target_connection_id: 'primary', feishu_target_approval_code: 'approval-primary', pdf_corner_config: { top_left: 'sequence', top_right: 'reimbursement_person', bottom_left: 'category', bottom_right: 'amount' }, created_at: '2026-07-13T00:00:00.000Z', updated_at: '2026-07-13T00:00:00.000Z' }
  const autoItem: BatchItem = { id: 'item-auto', batch_id: batch.id, kind: 'invoice', original_filename: '交通发票.pdf', media_type: 'image/jpeg', recognition_method: 'ocr', requires_manual_review: true, extracted_text_excerpt: '出租车', classification_category: '交通费', classification_status: 'auto', amount_cents: 4800, amount_verification_status: 'verified', information_confirmed: true, note: '', paired_item_id: null, sort_order: 0, created_at: batch.created_at, updated_at: batch.updated_at }
  const exceptionItem: BatchItem = { id: 'item-exception', batch_id: batch.id, kind: 'invoice', original_filename: '未知发票.pdf', media_type: 'image/jpeg', recognition_method: 'ocr', requires_manual_review: true, extracted_text_excerpt: '待确认', classification_category: '待人工确认', classification_status: 'exception', amount_cents: null, amount_verification_status: 'missing', information_confirmed: true, note: '', paired_item_id: null, sort_order: 1, created_at: batch.created_at, updated_at: batch.updated_at }
  const itinerary: BatchItem = { id: 'item-itinerary', batch_id: batch.id, kind: 'itinerary', original_filename: '行程单.pdf', media_type: 'application/pdf', recognition_method: 'pdf_text', requires_manual_review: false, extracted_text_excerpt: '', classification_category: '交通费', classification_status: 'confirmed', amount_cents: null, amount_verification_status: 'missing', information_confirmed: true, note: '', paired_item_id: autoItem.id, sort_order: 2, created_at: batch.created_at, updated_at: batch.updated_at }
  const exception: Exception = { id: 'exception-1', batch_id: batch.id, batch_item_id: exceptionItem.id, reason: '无法确定分类', candidates: ['交通费'], matched_keywords: ['出租车'], item_type_candidates: [{ key: '交通服务', default_category: '交通费' }], status: 'open', resolved_category: null, resolved_by: null, resolved_at: null, created_at: batch.created_at }

  function renderLoaded(payload: { batch: Batch; items: BatchItem[]; attachments?: BatchAttachment[]; exceptions: Exception[] } = { batch, items: [autoItem, exceptionItem, itinerary], exceptions: [exception] }, props: Partial<ComponentProps<typeof Workbench>> = {}) {
    const categories = props.categories ?? ['交通费', '办公费']
    api.fetchBatchExpenseTypes.mockResolvedValue({ categoryOptions: categories.map((label) => ({ label, value: label })) })
    api.fetchFeishuOptions?.mockResolvedValue({ categoryOptions: categories.map((label) => ({ label, value: label })) })
    api.createBatch.mockResolvedValue({ batch })
    api.uploadBatchItems.mockResolvedValue({ items: payload.items, exceptions: payload.exceptions })
    api.fetchBatch.mockResolvedValue(payload)
    return render(<ToastProvider eventName={EXPENSES_TOAST_EVENT}><Workbench categories={categories} {...props} /></ToastProvider>)
  }
  function uploadInput() {
    const input = document.querySelector<HTMLInputElement>('.workbench-inline-upload input[type="file"]')
      ?? document.querySelector<HTMLInputElement>('.workbench-review-pane input[type="file"]')
    if (!input) throw new Error('报销文件选择器不存在')
    return input
  }
  function uploadFrame() {
    const frame = document.querySelector<HTMLElement>('.workbench-inline-upload')
    if (!frame) throw new Error('发票上传区不存在')
    return frame
  }
  function openAttachmentsTab() {
    fireEvent.click(screen.getByRole('button', { name: /整单附件/ }))
  }
  async function uploadFile() {
    const input = uploadInput()
    fireEvent.change(input, { target: { files: [new File(['invoice'], 'invoice.pdf', { type: 'application/pdf' })] } })
    await screen.findByText(/已上传 \d+ 张发票/)
  }
  function loadReviewPreview() {
    fireEvent.load(screen.getByRole('img', { name: /发票预览：/ }))
  }
  function openDetail(filename: string) {
    const board = screen.getByRole('region', { name: '分类审核看板' })
    const itemSelect = [...board.querySelectorAll<HTMLButtonElement>('[data-workbench-item-id]')]
      .find((button) => button.textContent?.includes(filename))
    const target = itemSelect ?? within(board).getByRole('button', { name: `查看发票：${filename}` })
    fireEvent.click(target)
  }

  function configureTargets() {
    api.fetchFeishuTargets.mockResolvedValue({ targets: [{ connectionId: 'primary', connectionName: '主飞书', tenantKey: 'tenant-primary', approvalName: '费用报销', approvalCode: 'approval-primary', approvalDefinitionId: 'definition-primary', connectionRevision: 2, enabled: true, bound: true, selfBindAllowed: true }], defaultConnectionId: 'primary', defaultConnectionResolution: 'saved' })
    api.updateBatchFeishuTarget.mockImplementation(async (_id: string, connectionId: string) => ({ batch: { ...batch, feishu_target_connection_id: connectionId, feishu_target_approval_code: 'approval-' + connectionId, updated_at: '2026-07-13T00:01:00.000Z' } }))
  }

  function registerMainHooks() {
      beforeEach(() => {
        vi.clearAllMocks()
        configureTargets()
        api.fetchBatches.mockResolvedValue({ batches: [] })
        api.fetchFeishuStatus.mockResolvedValue({ connections: [{ id: 'primary', name: '主飞书', enabled: true, submitMode: 'review' }], identities: [{ connectionId: 'primary', authUserId: 'user-1', feishuUserId: 'feishu-operator', feishuUserName: '飞书操作员', accountOptionId: 'bank-option', updatedAt: 'now' }], defaultConnectionId: 'primary' })
        api.fetchReceiptAccountSetting.mockResolvedValue({ setting: { value: '户名：张三\n收款人账号：622200\n收款人账号开户行：中国工商银行', configured: true, updatedAt: '2026-07-24T08:00:00.000Z' } })
        api.saveReceiptAccountSetting.mockImplementation(async (value: string) => ({ setting: { value, configured: true, updatedAt: '2026-07-24T08:00:00.000Z' } }))
        vi.stubGlobal('URL', { createObjectURL: vi.fn(() => 'blob:workbench'), revokeObjectURL: vi.fn() })
        vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {})
      })
      afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })
  }

  function registerDuplicateHooks() {
      beforeEach(() => { vi.clearAllMocks(); configureTargets(); api.fetchBatches.mockResolvedValue({ batches: [] }); api.fetchReceiptAccountSetting.mockResolvedValue({ setting: { value: '户名：张三\n收款人账号：622200\n收款人账号开户行：中国工商银行', configured: true, updatedAt: '2026-07-24T08:00:00.000Z' } }) })
  }

  return {
    batch, autoItem, exceptionItem, itinerary, exception,
    renderLoaded, uploadInput, uploadFrame, openAttachmentsTab, uploadFile, loadReviewPreview, openDetail,
    registerMainHooks, registerDuplicateHooks,
  }
}
