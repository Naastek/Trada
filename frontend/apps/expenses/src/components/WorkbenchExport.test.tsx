import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ToastProvider } from '@trada/ui/toast'
import { Workbench } from './Workbench'
import type { Batch, BatchItem, Exception } from '../api/client'
import { createWorkbenchTestFixture } from './workbenchTestFixture'

const api = vi.hoisted(() => ({ batchAttachmentFileUrl: vi.fn(() => '/itinerary.pdf'), batchItemFileUrl: vi.fn(() => '/preview.pdf'), batchItemReadablePreviewUrl: vi.fn(() => '/readable-preview.png'), createBatch: vi.fn(), deleteBatch: vi.fn(), deleteBatchAttachment: vi.fn(), deleteBatchItem: vi.fn(), downloadBatchExport: vi.fn(), fetchBatch: vi.fn(), fetchBatches: vi.fn(), fetchFeishuStatus: vi.fn(), fetchBatchExpenseTypes: vi.fn(), fetchFeishuOptions: vi.fn(async () => ({ categoryOptions: [] })), fetchFeishuTargets: vi.fn(), updateBatchFeishuTarget: vi.fn(), fetchReceiptAccountSetting: vi.fn(), isRuleWritePartialFailure: vi.fn((value: unknown) => typeof value === 'object' && value !== null && 'status' in value && value.status === 503), previewFeishuSubmission: vi.fn(), reconcileFeishuSubmission: vi.fn(), recognizeMissingBatchItems: vi.fn(), reclassifyItem: vi.fn(), reclassifyItems: vi.fn(), reorderItems: vi.fn(), rerecognizeBatchItem: vi.fn(), resolveException: vi.fn(), saveReceiptAccountSetting: vi.fn(), submitFeishuApproval: vi.fn(), updateBatchItem: vi.fn(), uploadBatchAttachments: vi.fn(), uploadBatchItems: vi.fn() }))
vi.mock('../api/client', () => api)

const { batch, autoItem, exceptionItem, itinerary, exception, renderLoaded, uploadInput, uploadFile, openDetail, registerMainHooks } = createWorkbenchTestFixture(api, Workbench, ToastProvider)

describe('Workbench', () => {
  registerMainHooks()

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
    expect(screen.getByRole('button', { name: '一键复制信息' })).toHaveAttribute('data-copied', 'true')
    expect(screen.getAllByRole('status').some((element) => element.textContent === '已复制')).toBe(true)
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
    expect(within(summary).queryByText('还不能提交飞书审批')).not.toBeInTheDocument()
    expect(summary.querySelector('[data-summary-id="batch-readiness"]')).toBeNull()
    const requirements = screen.getByRole('note', { name: '提交前待完成事项' })
    expect(requirements).toHaveTextContent('等待当前保存、上传或导出操作完成')
    expect(requirements.closest('.workbench-export-actions')).not.toBeNull()
    expect(screen.getByRole('button', { name: '核对并提交飞书报销' })).toHaveAttribute('aria-describedby', requirements.id)
    expect(screen.getByRole('button', { name: '追加并自动分类' })).toBeDisabled()
    expect(screen.getByLabelText('金额（元）*')).toBeDisabled()
    expect(screen.getByRole('button', { name: `删除文件：${autoItem.original_filename}` })).toBeDisabled()

    finishDownload(new Blob(['export']))
    await waitFor(() => expect(uploadInput()).toBeEnabled())
    expect(screen.queryByRole('note', { name: '提交前待完成事项' })).not.toBeInTheDocument()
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
    fireEvent.click(screen.getByRole('tab', { name: /^八月报销/ }))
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

    fireEvent.click(screen.getByRole('tab', { name: /^八月报销/ }))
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
