import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ToastProvider } from '@trada/ui/toast'
import { Workbench } from './Workbench'
import type { Batch, BatchItem } from '../api/client'
import { EXPENSES_TOAST_EVENT } from './toastEvents'
import { createWorkbenchTestFixture } from './workbenchTestFixture'

const api = vi.hoisted(() => ({ batchAttachmentFileUrl: vi.fn(() => '/itinerary.pdf'), batchItemFileUrl: vi.fn(() => '/preview.pdf'), batchItemReadablePreviewUrl: vi.fn(() => '/readable-preview.png'), createBatch: vi.fn(), deleteBatch: vi.fn(), deleteBatchAttachment: vi.fn(), deleteBatchItem: vi.fn(), downloadBatchExport: vi.fn(), fetchBatch: vi.fn(), fetchBatches: vi.fn(), fetchFeishuStatus: vi.fn(), fetchBatchExpenseTypes: vi.fn(), fetchFeishuOptions: vi.fn(async () => ({ categoryOptions: [] })), fetchFeishuTargets: vi.fn(), updateBatchFeishuTarget: vi.fn(), fetchReceiptAccountSetting: vi.fn(), isRuleWritePartialFailure: vi.fn((value: unknown) => typeof value === 'object' && value !== null && 'status' in value && value.status === 503), previewFeishuSubmission: vi.fn(), reconcileFeishuSubmission: vi.fn(), recognizeMissingBatchItems: vi.fn(), reclassifyItem: vi.fn(), reclassifyItems: vi.fn(), renameBatch: vi.fn(), reorderItems: vi.fn(), rerecognizeBatchItem: vi.fn(), resolveException: vi.fn(), saveReceiptAccountSetting: vi.fn(), submitFeishuApproval: vi.fn(), updateBatchItem: vi.fn(), uploadBatchAttachments: vi.fn(), uploadBatchItems: vi.fn() }))
vi.mock('../api/client', () => api)

const { batch, autoItem, exceptionItem, exception, renderLoaded, uploadInput, uploadFrame, uploadFile, openDetail, registerMainHooks } = createWorkbenchTestFixture(api, Workbench, ToastProvider)

describe('Workbench', () => {
  registerMainHooks()

  it('keeps categories hidden and invoice fields blank before workflow selection', () => {
    renderLoaded()
    const categoryTabs = screen.getByRole('group', { name: '报销类目' })
    expect(within(categoryTabs).queryByRole('button')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /^发票分类\s*0$/ }))
    expect(screen.getByRole('combobox', { name: '本次文件分类' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: '关闭' }))
    const detail = screen.getByRole('complementary', { name: '发票详情' }).querySelector<HTMLElement>('.workbench-detail')!
    expect(within(detail).getByLabelText('金额（元）*')).toHaveValue('')
    expect(within(detail).getByLabelText('金额（元）*')).toBeDisabled()
    expect(within(detail).getByLabelText('报销类目 *')).toBeDisabled()
    expect(within(detail).getByLabelText('发票类型 *')).toBeDisabled()
    expect(within(detail).getByLabelText('备注')).toHaveValue('')
    expect(screen.queryByText('未提交批次')).not.toBeInTheDocument()
    expect(within(screen.getByRole('group', { name: '批次摘要' })).queryByRole('button', { name: /全部展开|收起摘要/ })).not.toBeInTheDocument()
    expect(screen.getByRole('group', { name: '批次摘要' }).querySelectorAll('[data-summary-id]')).toHaveLength(4)
    expect(within(screen.getByRole('complementary', { name: '报销类目导航' })).getByRole('heading', { name: '报销类目' })).toBeInTheDocument()
  })

  it('shows the recognized invoice item name instead of a generic completion status', async () => {
    const identifiedItem = { ...autoItem, matched_item_type_keys: ['出租车'] } as BatchItem & { matched_item_type_keys: string[] }
    renderLoaded({ batch, items: [identifiedItem], exceptions: [] })
    await uploadFile()

    expect(within(await screen.findByRole('region', { name: '交通费 分类' })).getByText('出租车')).toBeInTheDocument()
    expect(screen.queryByText('自动识别完成')).not.toBeInTheDocument()
  })

  it('visually marks special VAT invoices on the classification board', async () => {
    const specialInvoice = { ...autoItem, invoice_type: '增值税专用发票' as const }
    renderLoaded({ batch, items: [specialInvoice], exceptions: [] })
    await uploadFile()

    const board = screen.getByRole('region', { name: '分类审核看板' }).querySelector<HTMLElement>('.workbench-review')!
    const boardCard = within(board).getByText(specialInvoice.original_filename).closest('.workbench-item')

    expect(boardCard).toHaveClass('workbench-item--special-vat')
    expect(within(boardCard as HTMLElement).getByText(/专票/u)).toBeInTheDocument()

    fireEvent.click(within(boardCard as HTMLElement).getByRole('checkbox', { name: `选择发票：${specialInvoice.original_filename}` }))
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

    expect(screen.getByRole('button', { name: /^发票分类\s*1$/ })).toBeInTheDocument()
    frame.focus()
    fireEvent.paste(frame, { clipboardData: { items: [{ kind: 'file', getAsFile: () => new File(['image'], '粘贴发票.png', { type: 'image/png' }) }] } })

    expect(frame).toHaveFocus()
    fireEvent.click(screen.getByRole('button', { name: /^发票分类\s*2$/ }))
    expect(screen.getByLabelText('本次待导入发票')).toHaveTextContent('拖入发票.pdf')
    expect(screen.getByLabelText('本次待导入发票')).toHaveTextContent('粘贴发票.png')
    expect(screen.getByRole('button', { name: '创建批次并自动分类' })).toBeEnabled()
  })

  it('opens every recognized invoice for confirmation, requires a missing amount, and advances to the next invoice', async () => {
    api.updateBatchItem.mockResolvedValueOnce({ item: { ...autoItem, information_confirmed: true, classification_status: 'confirmed' }, resolvedException: null })
    const rendered = renderLoaded({ batch, items: [{ ...autoItem, information_confirmed: false }, { ...autoItem, id: 'item-2', original_filename: '第二张发票.pdf', information_confirmed: false, sort_order: 1 }], exceptions: [] })
    await uploadFile()

    await waitFor(() => expect(screen.getByRole('complementary', { name: '发票详情' })).toHaveTextContent('交通发票.pdf'))
    expect(screen.getByRole('button', { name: '核对并提交飞书报销' })).toBeDisabled()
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
    expect(screen.queryByRole('heading', { name: '分类审核看板' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '批量归类说明' })).not.toBeInTheDocument()
  })

  it('keeps the new-batch guidance before the first import', () => {
    renderLoaded()

    expect(screen.getByRole('heading', { name: '新报销批次' })).toBeInTheDocument()
    expect(screen.queryByRole('note', { name: '提交前待完成事项' })).not.toBeInTheDocument()
    expect(screen.queryByText('上传后自动识别、查重并分类。')).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '发票' })).not.toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '其他附件' })).not.toBeInTheDocument()
    expect(screen.getByText('待选发票')).toBeInTheDocument()
    expect(screen.getByText('还可添加 28 个')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '发票上传区' })).toHaveTextContent('上传发票')
    expect(screen.getByRole('button', { name: '其他附件上传区' })).toHaveTextContent('上传附件')
    const classifyButton = screen.getByRole('button', { name: /^发票分类\s*0$/ })
    expect(classifyButton).toBeInTheDocument()
    expect(classifyButton.querySelector('svg')).toBeNull()
    expect(screen.queryByRole('combobox', { name: '本次文件分类' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '创建批次并自动分类' })).not.toBeInTheDocument()
    expect(screen.queryByText('选择后自动上传，行程单、支付记录等')).not.toBeInTheDocument()
    const formats = screen.getByLabelText('支持的文件格式')
    expect(formats).toHaveTextContent('支持PDF / JPG / PNG，点击、拖拽、粘贴上传文件')
    expect(screen.queryByText(/无内层虚线框/)).not.toBeInTheDocument()
    const manageAttachmentsButton = screen.getByRole('button', { name: '管理已上传附件' })
    expect(manageAttachmentsButton).toHaveTextContent('管理附件0')
    expect(screen.queryByText(/最多 .* 个附件/)).not.toBeInTheDocument()
    expect(screen.queryByText('尚未添加报销文件。')).not.toBeInTheDocument()
    expect(screen.getByRole('group', { name: '报销类目' })).toBeInTheDocument()
    expect(screen.getByText('选择发票后显示预览')).toBeInTheDocument()
    expect(screen.queryByText('完成后可继续添加下一批')).not.toBeInTheDocument()

    fireEvent.click(classifyButton)
    expect(screen.getByRole('heading', { name: '发票分类（0）' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '创建批次并自动分类' })).toBeDisabled()
  })

  it('manages pending invoices, category selection, and upload submission inside the 发票分类 modal', async () => {
    renderLoaded({ batch, items: [autoItem], exceptions: [] })
    const firstFile = new File(['invoice-1'], '高铁票.pdf', { type: 'application/pdf' })
    const secondFile = new File(['invoice-2'], '酒店专票.pdf', { type: 'application/pdf' })

    fireEvent.change(uploadInput(), { target: { files: [firstFile, secondFile] } })
    expect(screen.getByText('已选 2 个')).toBeInTheDocument()
    const classifyButton = screen.getByRole('button', { name: /^发票分类\s*2$/ })
    expect(classifyButton.querySelector('svg')).toBeNull()

    fireEvent.click(classifyButton)
    expect(screen.getByRole('heading', { name: '发票分类（2）' })).toBeInTheDocument()
    const pendingList = screen.getByLabelText('本次待导入发票')
    expect(within(pendingList).getByText('高铁票.pdf')).toBeInTheDocument()
    expect(within(pendingList).getByText('酒店专票.pdf')).toBeInTheDocument()

    fireEvent.click(within(pendingList).getByRole('button', { name: '移除待上传发票：高铁票.pdf' }))
    expect(screen.getByRole('heading', { name: '发票分类（1）' })).toBeInTheDocument()
    expect(within(pendingList).queryByText('高铁票.pdf')).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '创建批次并自动分类' }))
    await waitFor(() => expect(api.uploadBatchItems).toHaveBeenCalledWith(batch.id, [secondFile]))
    await waitFor(() => expect(screen.queryByRole('heading', { name: /发票分类（/ })).not.toBeInTheDocument())
    expect(screen.getByRole('button', { name: /^发票分类\s*0$/ })).toBeInTheDocument()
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

  it('renames a persisted batch from the pencil icon and syncs the top document tab', async () => {
    const renamedBatch: Batch = { ...batch, title: '11月杭州出差报销', updated_at: '2026-07-13T00:05:00.000Z' }
    api.fetchBatches.mockResolvedValue({ batches: [{ ...batch, title: '2026-11-18 13:15', item_count: 1 }] })
    api.renameBatch.mockResolvedValue({ batch: renamedBatch })
    renderLoaded({ batch: { ...batch, title: '2026-11-18 13:15' }, items: [autoItem], exceptions: [] }, { activeBatchId: batch.id })

    await screen.findByRole('heading', { name: '2026-11-18 13:15' })
    fireEvent.click(screen.getByRole('button', { name: '重命名批次' }))
    const input = screen.getByRole('textbox', { name: '批次名称' })
    expect(input).toHaveValue('2026-11-18 13:15')
    fireEvent.change(input, { target: { value: '11月杭州出差报销' } })
    fireEvent.click(screen.getByRole('button', { name: '保存批次名称' }))

    await waitFor(() => expect(api.renameBatch).toHaveBeenCalledWith(batch.id, '11月杭州出差报销'))
    expect(await screen.findByRole('heading', { name: '11月杭州出差报销' })).toBeInTheDocument()
    const tablist = screen.getByRole('tablist', { name: '报销批次' })
    expect(within(tablist).getByRole('tab', { name: '11月杭州出差报销（1）' })).toBeInTheDocument()
    expect(screen.getByText('批次名称已更新。')).toBeInTheDocument()
  })

  it('lets the user name a brand-new draft batch before uploading and renders centered top-bar requirements', async () => {
    renderLoaded()
    fireEvent.click(screen.getByRole('button', { name: '重命名批次' }))
    const input = screen.getByRole('textbox', { name: '批次名称' })
    fireEvent.change(input, { target: { value: '上海客户拜访' } })
    fireEvent.click(screen.getByRole('button', { name: '保存批次名称' }))

    expect(screen.getByRole('heading', { name: '上海客户拜访' })).toBeInTheDocument()
    expect(within(screen.getByRole('tablist', { name: '报销批次' })).getByRole('tab', { name: '上海客户拜访' })).toBeInTheDocument()

    const file = new File(['invoice'], 'invoice.pdf', { type: 'application/pdf' })
    fireEvent.change(uploadInput(), { target: { files: [file] } })
    const statusSlot = document.querySelector<HTMLElement>('.workbench-overview__status')
    expect(statusSlot).toBeInTheDocument()
    expect(within(statusSlot!).getByRole('note', { name: '提交前待完成事项' })).toHaveTextContent('上传 1 个已选择的发票')

    fireEvent.click(screen.getByRole('button', { name: /^发票分类\s*1$/ }))
    fireEvent.click(screen.getByRole('button', { name: '创建批次并自动分类' }))
    await waitFor(() => expect(api.createBatch).toHaveBeenCalledWith('上海客户拜访'))
  })

  it('keeps the invoice detail column mounted while its selection changes', async () => {
    renderLoaded()
    const detail = screen.getByRole('complementary', { name: '发票详情' }).querySelector<HTMLElement>('.workbench-detail')!
    expect(detail).toHaveTextContent('选择发票后显示预览')

    await uploadFile()
    expect(screen.getByRole('complementary', { name: '发票详情' }).querySelector('.workbench-detail')).toBe(detail)
    expect(detail).toHaveTextContent('选择发票后显示预览')
    openDetail(autoItem.original_filename)
    expect(screen.getByRole('complementary', { name: '发票详情' }).querySelector('.workbench-detail')).toBe(detail)
    expect(detail).toHaveTextContent(autoItem.original_filename)

    fireEvent.click(screen.getByRole('button', { name: '取消选择当前发票' }))
    expect(screen.getByRole('complementary', { name: '发票详情' }).querySelector('.workbench-detail')).toBe(detail)
    expect(detail).toHaveTextContent('选择发票后显示预览')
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

  it('keeps side columns independently scrollable without coupling middle-column scroll', async () => {
    renderLoaded()
    await uploadFile()
    openDetail(autoItem.original_filename)

    const categoriesPane = screen.getByRole('complementary', { name: '报销类目导航' }).querySelector<HTMLElement>('.workbench-categories')!
    const review = screen.getByRole('region', { name: '分类审核看板' }).querySelector<HTMLElement>('.workbench-review')!
    const detail = screen.getByRole('complementary', { name: '发票详情' }).querySelector<HTMLElement>('.workbench-detail')!
    categoriesPane.scrollTop = 20
    detail.scrollTop = 5
    review.scrollTop = 40
    fireEvent.scroll(review)
    expect(categoriesPane.scrollTop).toBe(20)
    expect(detail.scrollTop).toBe(5)

    categoriesPane.scrollTop = 75
    detail.scrollTop = 10
    review.scrollTop = 55
    fireEvent.scroll(review)
    expect(categoriesPane.scrollTop).toBe(75)
    expect(detail.scrollTop).toBe(10)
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
    fireEvent.click(screen.getByRole('button', { name: /^发票分类\s*2$/ }))
    fireEvent.click(screen.getByRole('button', { name: '创建批次并自动分类' }))

    expect(await screen.findByText('已添加 1 个发票文件；识别到 1 个行程单，已归入其他附件。')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '管理已上传附件（1 个）' }))
    expect(await screen.findByLabelText('已上传的其他附件')).toHaveTextContent('出租车行程单.pdf')
    expect(screen.queryByRole('button', { name: /查看.*出租车行程单/ })).not.toBeInTheDocument()
  })

  it('accepts files dropped onto the upload zone', async () => {
    renderLoaded()
    const file = new File(['dropped invoice'], 'dropped.pdf', { type: 'application/pdf' })
    fireEvent.drop(uploadFrame(), { dataTransfer: { files: [file] } })
    expect(screen.getByRole('button', { name: /^发票分类\s*1$/ })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /^发票分类\s*1$/ }))
    expect(screen.getByRole('button', { name: '创建批次并自动分类' })).toBeEnabled()
  })

  it('clears the active batch before creating and uploading to a fresh batch', async () => {
    const nextBatch: Batch = { ...batch, id: 'batch-2', title: '八月报销' }
    const onActiveBatchChange = vi.fn()
    renderLoaded(undefined, { onActiveBatchChange })
    api.createBatch.mockResolvedValueOnce({ batch }).mockResolvedValueOnce({ batch: nextBatch })

    await uploadFile()
    fireEvent.click(screen.getByRole('button', { name: '新建报销批次' }))
    expect(onActiveBatchChange).toHaveBeenLastCalledWith(null)
    expect(screen.getByRole('button', { name: /^发票分类\s*0$/ })).toBeInTheDocument()

    const input = uploadInput()
    fireEvent.change(input, { target: { files: [new File(['next invoice'], 'next-invoice.pdf', { type: 'application/pdf' })] } })
    fireEvent.click(screen.getByRole('button', { name: /^发票分类\s*1$/ }))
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
    fireEvent.click(screen.getByRole('button', { name: /^发票分类\s*1$/ }))
    fireEvent.click(screen.getByRole('button', { name: '创建批次并自动分类' }))
    await screen.findByText(/已添加 \d+ 个文件。/)
    expect(input).toHaveValue('')

    Object.defineProperty(input, 'value', { configurable: true, writable: true, value: 'C:\\fakepath\\invoice.pdf' })
    fireEvent.change(input, { target: { files: [file] } })
    fireEvent.click(screen.getByRole('button', { name: '新建报销批次' }))
    expect(input).toHaveValue('')

    fireEvent.change(input, { target: { files: [file] } })
    fireEvent.click(screen.getByRole('button', { name: /^发票分类\s*1$/ }))
    fireEvent.click(screen.getByRole('button', { name: '创建批次并自动分类' }))
    await waitFor(() => expect(api.uploadBatchItems).toHaveBeenCalledTimes(2))
  })

  it('reopens the selected persisted batch from the recent-batch list', async () => {
    const onActiveBatchChange = vi.fn()
    api.fetchBatches.mockResolvedValue({ batches: [{ ...batch, item_count: 3 }] })
    api.fetchBatch.mockResolvedValue({ batch, items: [autoItem], exceptions: [] })
    render(<ToastProvider eventName={EXPENSES_TOAST_EVENT}><Workbench activeBatchId={batch.id} categories={['交通费']} onActiveBatchChange={onActiveBatchChange} /></ToastProvider>)

    expect(await screen.findByRole('button', { name: '拖动 交通发票.pdf 以调整分类' })).toBeInTheDocument()
    const tablist = screen.getByRole('tablist', { name: '报销批次' })
    expect(within(tablist).getByRole('tab', { name: /^未命名批次/ })).toHaveAttribute('aria-selected', 'true')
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
    fireEvent.click(within(screen.getByRole('tablist', { name: '报销批次' })).getByRole('tab', { name: /^八月报销/ }))

    expect(screen.queryByRole('button', { name: '拖动 交通发票.pdf 以调整分类' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '上移' })).not.toBeInTheDocument()
    expect(screen.queryByText('新的报销批次')).not.toBeInTheDocument()
    expect(screen.queryByText('导入第一批文件')).not.toBeInTheDocument()
    expect(screen.getByText('正在加载已有文件')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /^发票分类\s*0$/ }))
    expect(screen.getByRole('button', { name: '创建批次并自动分类' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: '关闭' }))
    const summary = screen.getByRole('group', { name: '批次摘要' })
    expect(summary.querySelector('[data-summary-id="invoice-count"]')).toHaveAttribute('data-summary-state', 'loading')
    expect(summary.querySelector('[data-summary-id="reimbursement-total"]')).toHaveAttribute('data-summary-state', 'loading')
    expect(within(summary).getAllByText('读取中')).toHaveLength(4)

    rendered.rerender(<Workbench activeBatchId={nextBatch.id} categories={['交通费']} onActiveBatchChange={vi.fn()} />)
    await waitFor(() => expect(api.fetchBatch).toHaveBeenCalledWith(nextBatch.id))
    expect(screen.getByRole('heading', { name: '八月报销' })).toBeInTheDocument()
    expect(screen.queryByText('正在恢复报销批次')).not.toBeInTheDocument()
    resolveNextBatch?.(nextPayload)
    expect(await screen.findByRole('button', { name: '拖动 八月交通发票.pdf 以调整分类' })).toBeInTheDocument()

    // Switching back to the previously visited batch renders cached data immediately while revalidating silently.
    let resolveRevalidate!: (value: { batch: Batch; items: typeof nextPayload.items; exceptions: [] }) => void
    api.fetchBatch.mockImplementationOnce(() => new Promise((resolve) => { resolveRevalidate = resolve }))
    rendered.rerender(<Workbench activeBatchId={batch.id} categories={['交通费']} onActiveBatchChange={vi.fn()} />)
    expect(screen.getByRole('button', { name: '拖动 交通发票.pdf 以调整分类' })).toBeInTheDocument()
    expect(screen.queryByText('正在加载批次分类结果...')).not.toBeInTheDocument()
    expect(screen.queryByText('读取中')).not.toBeInTheDocument()
    await waitFor(() => expect(resolveRevalidate).toBeTypeOf('function'))
    resolveRevalidate({ batch, items: [autoItem], exceptions: [] })
  })

  it('renders batch switching as horizontal document tabs at the top without helper copy', async () => {
    api.fetchBatches.mockResolvedValue({ batches: [{ ...batch, title: '报销批次 2026-11-18 12:18', item_count: 3 }] })
    render(<Workbench categories={['交通费']} />)

    const tablist = await screen.findByRole('tablist', { name: '报销批次' })
    expect(within(tablist).getByRole('tab', { name: '2026-11-18 12:18（3）' })).toBeInTheDocument()
    expect(within(tablist).getByRole('button', { name: '关闭 2026-11-18 12:18（3）' })).toBeInTheDocument()
    expect(within(tablist).getByRole('button', { name: '新建报销批次' })).toBeInTheDocument()
    expect(screen.queryByText(/报销批次 2026-11-18/)).not.toBeInTheDocument()
    expect(screen.queryByText(/每个账号最多保留 .* 个未提交批次/)).not.toBeInTheDocument()
  })

  it('confirms and deletes the oldest batch before creating a new one when six batches already exist', async () => {
    const existing = Array.from({ length: 6 }, (_, index) => ({
      ...batch,
      id: `batch-${index + 1}`,
      title: `2026-11-0${index + 1} 10:00`,
      item_count: index + 1,
      created_at: `2026-11-0${index + 1}T02:00:00.000Z`,
      updated_at: `2026-11-0${index + 1}T02:00:00.000Z`,
    }))
    const onActiveBatchChange = vi.fn()
    api.fetchBatches.mockResolvedValue({ batches: [...existing].reverse() })
    api.fetchBatch.mockResolvedValue({ batch: existing[5]!, items: [autoItem], exceptions: [] })
    api.deleteBatch.mockResolvedValue({ deleted: existing[0]!.id })
    render(<ToastProvider eventName={EXPENSES_TOAST_EVENT}><Workbench activeBatchId={existing[5]!.id} categories={['交通费']} onActiveBatchChange={onActiveBatchChange} /></ToastProvider>)

    await screen.findByRole('button', { name: '拖动 交通发票.pdf 以调整分类' })
    fireEvent.click(screen.getByRole('button', { name: '新建报销批次' }))

    const dialog = await screen.findByRole('dialog', { name: '未提交批次已达上限（6 个）' })
    expect(dialog).toHaveTextContent('2026-11-01 10:00')
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))
    expect(api.deleteBatch).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('button', { name: '新建报销批次' }))
    const confirmDialog = await screen.findByRole('dialog', { name: '未提交批次已达上限（6 个）' })
    fireEvent.click(within(confirmDialog).getByRole('button', { name: '删除最旧批次并新建' }))

    await waitFor(() => expect(api.deleteBatch).toHaveBeenCalledWith('batch-1'))
    await waitFor(() => expect(onActiveBatchChange).toHaveBeenLastCalledWith(null))
    expect(screen.queryByRole('tab', { name: /^2026-11-01 10:00/ })).not.toBeInTheDocument()
    expect(screen.getByText('已自动删除最旧批次“2026-11-01 10:00”。')).toBeInTheDocument()
  })

  it('deletes an active batch after confirmation and clears its selection', async () => {
    const onActiveBatchChange = vi.fn()
    api.fetchBatches.mockResolvedValue({ batches: [{ ...batch, item_count: 3 }] })
    api.fetchBatch.mockResolvedValue({ batch, items: [autoItem], exceptions: [] })
    api.deleteBatch.mockResolvedValue({ deleted: batch.id })
    render(<ToastProvider eventName={EXPENSES_TOAST_EVENT}><Workbench activeBatchId={batch.id} categories={['交通费']} onActiveBatchChange={onActiveBatchChange} /></ToastProvider>)

    await screen.findByRole('button', { name: '拖动 交通发票.pdf 以调整分类' })
    fireEvent.click(screen.getByRole('button', { name: /关闭 未命名批次/ }))
    expect(await screen.findByRole('heading', { name: '删除报销批次' })).toBeInTheDocument()
    vi.useFakeTimers({ shouldAdvanceTime: true })
    fireEvent.pointerDown(screen.getByRole('button', { name: '删除批次' }), { button: 0, pointerId: 1 })
    await act(async () => { await vi.advanceTimersByTimeAsync(950) })
    vi.useRealTimers()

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
    expect(screen.queryByText('继续添加到当前批次')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '新建批次' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: /^发票分类\s*1$/ }))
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
    expect(removeButton).toHaveClass('danger-subtle-button')
    fireEvent.click(removeButton)
    expect(await screen.findByRole('heading', { name: '删除发票' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '删除发票' }))

    await waitFor(() => expect(api.deleteBatchItem).toHaveBeenCalledWith(batch.id, autoItem.id))
    expect(screen.queryByText(autoItem.original_filename)).not.toBeInTheDocument()
    expect(screen.getByText(`已从当前批次删除“${autoItem.original_filename}”。`)).toBeInTheDocument()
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
    fireEvent.click(screen.getByRole('button', { name: /办公费1¥0\.00/ }))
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
    expect(summary.querySelector('[data-summary-id="invoice-count"]')).toHaveAttribute('data-summary-state', 'error')
    expect(within(summary).getAllByText('读取失败')).toHaveLength(4)
    expect(within(summary).queryByText('0 张')).not.toBeInTheDocument()
    expect(uploadFrame()).toHaveAttribute('aria-disabled', 'true')
    expect(uploadInput()).toBeDisabled()
    expect(screen.getByRole('button', { name: '正在处理…' })).toBeDisabled()
    openDetail(exceptionItem.original_filename)
    expect(screen.getByLabelText('金额（元）*')).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: /^发票分类\s*0$/ }))
    expect(screen.getByRole('button', { name: '追加并自动分类' })).toBeDisabled()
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
})
