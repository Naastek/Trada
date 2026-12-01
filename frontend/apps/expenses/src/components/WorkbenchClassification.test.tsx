import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { closestCenter, type CollisionDetection } from '@dnd-kit/core'
import { describe, expect, it, vi } from 'vitest'
import { ToastProvider } from '@trada/ui/toast'
import { Workbench } from './Workbench'
import { applyReclassificationResponse, dragSelectionItems, persistBatchItemReclassification, pointerFirstCollisionDetection } from './workbenchMove'
import type { BatchItem, Exception } from '../api/client'
import { selectChoice } from '../testChoice'
import { createWorkbenchTestFixture } from './workbenchTestFixture'

const api = vi.hoisted(() => ({ batchAttachmentFileUrl: vi.fn(() => '/itinerary.pdf'), batchItemFileUrl: vi.fn(() => '/preview.pdf'), batchItemReadablePreviewUrl: vi.fn(() => '/readable-preview.png'), createBatch: vi.fn(), deleteBatch: vi.fn(), deleteBatchAttachment: vi.fn(), deleteBatchItem: vi.fn(), downloadBatchExport: vi.fn(), fetchBatch: vi.fn(), fetchBatches: vi.fn(), fetchFeishuStatus: vi.fn(), fetchBatchExpenseTypes: vi.fn(), fetchFeishuOptions: vi.fn(async () => ({ categoryOptions: [] })), fetchFeishuTargets: vi.fn(), updateBatchFeishuTarget: vi.fn(), fetchReceiptAccountSetting: vi.fn(), isRuleWritePartialFailure: vi.fn((value: unknown) => typeof value === 'object' && value !== null && 'status' in value && value.status === 503), previewFeishuSubmission: vi.fn(), reconcileFeishuSubmission: vi.fn(), recognizeMissingBatchItems: vi.fn(), reclassifyItem: vi.fn(), reclassifyItems: vi.fn(), renameBatch: vi.fn(), reorderItems: vi.fn(), rerecognizeBatchItem: vi.fn(), resolveException: vi.fn(), saveReceiptAccountSetting: vi.fn(), submitFeishuApproval: vi.fn(), updateBatchItem: vi.fn(), uploadBatchAttachments: vi.fn(), uploadBatchItems: vi.fn() }))
vi.mock('../api/client', () => api)

const { batch, autoItem, exceptionItem, exception, renderLoaded, uploadInput, uploadFile, openDetail, registerMainHooks } = createWorkbenchTestFixture(api, Workbench, ToastProvider)

describe('Workbench', () => {
  registerMainHooks()

  it('groups sentinel-category exceptions as pending and never as droppable categories', async () => {
    renderLoaded()
    await uploadFile()
    await screen.findByRole('region', { name: '交通费 分类' })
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

  it('marks the entire unrecognized invoice entry red in the pending list', async () => {
    renderLoaded()
    await uploadFile()

    const pendingEntry = screen.getByRole('button', { name: `查看发票：${exceptionItem.original_filename}` }).closest('article')
    expect(pendingEntry).toHaveClass('workbench-exception--unrecognized')
  })

  it('opens the matching invoice details directly from an exception entry', async () => {
    renderLoaded()
    await uploadFile()

    expect(screen.getByRole('complementary', { name: '发票详情' })).toHaveTextContent('选择发票后显示预览')
    fireEvent.click(screen.getByRole('button', { name: `查看发票：${exceptionItem.original_filename}` }))

    expect(screen.getByAltText(`发票预览：${exceptionItem.original_filename}`)).toBeInTheDocument()
    expect(screen.getByLabelText('报销类目 *')).toHaveValue('')

    openDetail(autoItem.original_filename)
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
    expect(screen.getByRole('button', { name: /全部发票2¥48\.00/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '核对并提交飞书报销' })).toBeDisabled()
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

    expect(screen.queryByText('金额已从铁路电子客票票价读取。')).not.toBeInTheDocument()
    expect(screen.getByLabelText('金额（元）*')).toHaveValue('261.00')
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

    fireEvent.click(screen.getByRole('button', { name: `查看发票：${exceptionItem.original_filename}` }))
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

    fireEvent.click(screen.getByRole('button', { name: '新建报销批次' }))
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

    const officeTarget = await screen.findByRole('button', { name: /办公费0¥0\.00/ })
    expect(officeTarget).toBeVisible()
    fireEvent.click(officeTarget)
    expect(screen.getByRole('region', { name: '办公费 分类' })).toHaveTextContent('点击选择、拖入或粘贴本地发票，也可拖动已有发票到此分类')
  })

  it('places inbox above all invoices with pure-number counts and filters uncategorized or single-category views', async () => {
    const officeItem = { ...autoItem, id: 'item-office', original_filename: '办公发票.pdf', classification_category: '办公费', classification_status: 'confirmed' as const, sort_order: 1 }
    const uncategorizedItem = { ...autoItem, id: 'item-inbox', original_filename: '未分类发票.pdf', classification_category: null, classification_status: 'auto' as const, amount_cents: 12600, sort_order: 2 }
    renderLoaded({ batch, items: [autoItem, officeItem, uncategorizedItem], exceptions: [] })
    await uploadFile()
    await screen.findByRole('region', { name: '交通费 分类' })

    const sidebarButtons = within(screen.getByRole('group', { name: '报销类目' })).getAllByRole('button')
    expect(sidebarButtons[0]).toHaveTextContent('inbox1¥126.00')
    expect(sidebarButtons[1]).toHaveTextContent('全部发票3¥222.00')
    expect(sidebarButtons[0]).not.toHaveTextContent('张')
    expect(sidebarButtons[1]).not.toHaveTextContent('张')
    expect(screen.getByRole('button', { name: /全部发票3¥222\.00/ })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('region', { name: '交通费 分类' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: '办公费 分类' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /inbox1¥126\.00/ }))
    expect(screen.getByRole('button', { name: /inbox1¥126\.00/ })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('region', { name: 'inbox · 未分类 分类' })).toHaveTextContent(uncategorizedItem.original_filename)
    expect(screen.queryByRole('region', { name: '交通费 分类' })).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: '办公费 分类' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /办公费1¥48\.00/ }))

    expect(screen.getByRole('button', { name: /办公费1¥48\.00/ })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('region', { name: '办公费 分类' })).toHaveTextContent(officeItem.original_filename)
    expect(screen.queryByRole('region', { name: '交通费 分类' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: /全部发票3¥222\.00/ }))
    expect(screen.getByRole('region', { name: '交通费 分类' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: '办公费 分类' })).toBeInTheDocument()
  })

  it('moves an invoice from the application context menu', async () => {
    api.reclassifyItems.mockResolvedValue({ batch, items: [{ ...autoItem, classification_category: '办公费', classification_status: 'confirmed' }], exceptions: [] })
    renderLoaded({ batch, items: [autoItem], exceptions: [] })
    await uploadFile()
    await screen.findByRole('region', { name: '交通费 分类' })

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
    await screen.findByRole('region', { name: '交通费 分类' })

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
    await screen.findByRole('region', { name: '交通费 分类' })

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

    const cancelAll = screen.getByRole('button', { name: '取消选择' })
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
    await screen.findByRole('region', { name: '交通费 分类' })

    for (const item of [autoItem, exceptionItem, confirmedItem, alreadyTargetedItem]) fireEvent.click(screen.getAllByRole('checkbox', { name: `选择发票：${item.original_filename}` })[0]!)
    expect(screen.getByText('4 张已选')).toBeInTheDocument()
    const board = screen.getByRole('region', { name: '分类审核看板' })
    fireEvent.contextMenu(within(board).getByText(autoItem.original_filename).closest('article')!, { clientX: 240, clientY: 180 })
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
    const board = screen.getByRole('region', { name: '分类审核看板' })
    fireEvent.contextMenu(within(board).getByText(autoItem.original_filename).closest('article')!, { clientX: 240, clientY: 180 })
    const menu = screen.getByRole('menu', { name: '操作已选 2 张发票' })
    fireEvent.click(within(menu).getByRole('menuitem', { name: '删除所选项目' }))

    expect(await screen.findByRole('heading', { name: '删除所选发票' })).toBeInTheDocument()
    vi.useFakeTimers({ shouldAdvanceTime: true })
    fireEvent.pointerDown(screen.getByRole('button', { name: '删除所选项目' }), { button: 0, pointerId: 1 })
    await act(async () => { await vi.advanceTimersByTimeAsync(950) })
    vi.useRealTimers()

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
    fireEvent.click(screen.getByRole('button', { name: '全选发票' }))
    const board = screen.getByRole('region', { name: '分类审核看板' })
    fireEvent.contextMenu(within(board).getByText(autoItem.original_filename).closest('article')!)
    fireEvent.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: '删除所选项目' }))
    const deleteConfirmButton = await screen.findByRole('button', { name: '删除所选项目' })
    vi.useFakeTimers({ shouldAdvanceTime: true })
    fireEvent.pointerDown(deleteConfirmButton, { button: 0, pointerId: 1 })
    await act(async () => { await vi.advanceTimersByTimeAsync(950) })
    vi.useRealTimers()

    await waitFor(() => expect(api.deleteBatchItem).toHaveBeenCalledWith(batch.id, autoItem.id))
    expect(screen.getByRole('toolbar', { name: '报销批次切换' })).toHaveClass('workbench-batch-tabs--locked')
    expect(screen.getByRole('button', { name: '刷新' })).toBeDisabled()

    finishDelete({ deleted: autoItem.id })
    expect(await screen.findByText('已从当前批次删除 1 张所选发票。')).toBeInTheDocument()
  })

  it('renders a pointer-following overlay while a keyboard drag is active', async () => {
    renderLoaded({ batch, items: [autoItem], exceptions: [] })
    await uploadFile()

    const handle = await screen.findByRole('button', { name: `拖动 ${autoItem.original_filename} 以调整分类` })
    handle.focus()
    fireEvent.keyDown(handle, { key: ' ', code: 'Space' })
    expect(await screen.findByText('移动分类')).toBeInTheDocument()
  })

  it('keeps a large category list in the direct-drop region', async () => {
    const categories = ['交通费', ...Array.from({ length: 200 }, (_, index) => `自定义类别 ${index + 1}`)]
    renderLoaded({ batch, items: [autoItem], exceptions: [] }, { categories })
    await uploadFile()

    expect(await screen.findByRole('button', { name: /自定义类别 2000¥0\.00/ })).toBeVisible()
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
    await screen.findByText(/刷新失败；当前批次操作保持禁用。/)
    expect(within(screen.getByRole('region', { name: '待处理 分类' })).getByText('未知发票.pdf')).toBeInTheDocument()
    expect(screen.queryByText('还有 1 项未处理')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '核对并提交飞书报销' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '正在处理…' })).toBeDisabled()
    openDetail(autoItem.original_filename)
    expect(screen.getByLabelText('金额（元）*')).toBeDisabled()
  })

  it('resolves a single-candidate exception by sending its item type with the default setting', async () => {
    api.resolveException.mockResolvedValue({ exception: { ...exception, status: 'resolved', resolved_category: '交通费' }, item: { ...exceptionItem, classification_category: '交通费', classification_status: 'confirmed' } })
    const onRefresh = vi.fn(async () => {})
    renderLoaded(undefined, { onRefresh })
    await uploadFile()
    expect(screen.getByRole('button', { name: '核对并提交飞书报销' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '解决异常' })).toBeDisabled()
    const category = screen.getByLabelText(`处理异常 ${exceptionItem.original_filename}`)
    await waitFor(() => expect(category).toBeEnabled())
    selectChoice(category, '交通费')
    fireEvent.click(screen.getByLabelText('设为以后默认'))
    fireEvent.click(screen.getByRole('button', { name: '解决异常' }))
    await waitFor(() => expect(api.resolveException).toHaveBeenCalledWith(batch.id, exception.id, { category: '交通费', applyAsDefault: true, itemTypeKey: '交通服务' }))
    expect(onRefresh).toHaveBeenCalledTimes(1)
    expect(screen.getByRole('button', { name: '核对并提交飞书报销' })).toBeDisabled()
  })

  it('refreshes the rule state and batch when a default rule is saved before reclassification fails', async () => {
    api.resolveException.mockRejectedValue(Object.assign(new Error('规则已保存，但待确认项目自动重算失败；请稍后重试。'), { status: 503 }))
    const onRefresh = vi.fn(async () => {})
    renderLoaded(undefined, { onRefresh })
    await uploadFile()
    const category = screen.getByLabelText(`处理异常 ${exceptionItem.original_filename}`)
    await waitFor(() => expect(category).toBeEnabled())
    selectChoice(category, '交通费')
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

    const category = screen.getByLabelText(`处理异常 ${exceptionItem.original_filename}`)
    await waitFor(() => expect(category).toBeEnabled())
    fireEvent.click(screen.getByLabelText('设为以后默认'))
    selectChoice(category, '交通费')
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

  it('resolves a multi-rule conflict exception without saving a default rule', async () => {
    const conflictException: Exception = {
      ...exception,
      reason: '多个费用类别得分相同，需要结合业务用途确认',
      candidates: ['交通费', '车辆费'],
      matched_keywords: ['通行费', '高速公路'],
      item_type_candidates: [
        { key: '高速费', default_category: '交通费' },
        { key: '车辆相关费用', default_category: '车辆费' },
      ],
    }
    api.resolveException.mockResolvedValue({
      exception: { ...conflictException, status: 'resolved', resolved_category: '交通费' },
      item: { ...exceptionItem, classification_category: '交通费', classification_status: 'confirmed' },
    })
    renderLoaded({ batch, items: [autoItem, exceptionItem], exceptions: [conflictException] }, { categories: ['交通费', '车辆费'] })
    await uploadFile()

    const category = screen.getByLabelText(`处理异常 ${exceptionItem.original_filename}`)
    await waitFor(() => expect(category).toBeEnabled())
    selectChoice(category, '交通费')
    const resolveButton = screen.getByRole('button', { name: '解决异常' })
    expect(resolveButton).toBeEnabled()
    fireEvent.click(resolveButton)

    await waitFor(() => expect(api.resolveException).toHaveBeenCalledWith(batch.id, conflictException.id, { category: '交通费', applyAsDefault: false }))
  })

  it('drags a single invoice onto a target category tab and reclassifies it', async () => {
    const officeItem = { ...autoItem, id: 'item-office', original_filename: '办公发票.pdf', classification_category: '办公费', classification_status: 'confirmed' as const, sort_order: 1 }
    api.reclassifyItems.mockResolvedValue({
      batch,
      items: [{ ...autoItem, classification_category: '办公费', classification_status: 'confirmed' }, officeItem],
      exceptions: [],
    })
    renderLoaded({ batch, items: [autoItem, officeItem], exceptions: [] })
    await uploadFile()

    const travelRegion = await screen.findByRole('region', { name: '交通费 分类' })
    const officeRegion = screen.getByRole('region', { name: '办公费 分类' })
    const handle = within(travelRegion).getByRole('button', { name: `拖动 ${autoItem.original_filename} 以调整分类` })
    const officeTab = screen.getByRole('button', { name: /办公费1¥48\.00/ })
    const travelTab = screen.getByRole('button', { name: /交通费1¥48\.00/ })
    const newGroupDrop = document.querySelector<HTMLElement>('.workbench-group-drop')
    if (newGroupDrop) vi.spyOn(newGroupDrop, 'getBoundingClientRect').mockReturnValue({ x: 900, y: 1300, left: 900, top: 1300, right: 1200, bottom: 1360, width: 300, height: 60, toJSON: () => ({}) } as DOMRect)
    vi.spyOn(travelRegion, 'getBoundingClientRect').mockReturnValue({ x: 900, y: 900, left: 900, top: 900, right: 1200, bottom: 1000, width: 300, height: 100, toJSON: () => ({}) } as DOMRect)
    vi.spyOn(officeRegion, 'getBoundingClientRect').mockReturnValue({ x: 900, y: 1100, left: 900, top: 1100, right: 1200, bottom: 1200, width: 300, height: 100, toJSON: () => ({}) } as DOMRect)
    vi.spyOn(travelTab, 'getBoundingClientRect').mockReturnValue({ x: 900, y: 700, left: 900, top: 700, right: 1000, bottom: 740, width: 100, height: 40, toJSON: () => ({}) } as DOMRect)
    vi.spyOn(handle.closest('article')!, 'getBoundingClientRect').mockReturnValue({ x: 300, y: 120, left: 300, top: 120, right: 340, bottom: 160, width: 40, height: 40, toJSON: () => ({}) } as DOMRect)
    vi.spyOn(officeTab, 'getBoundingClientRect').mockReturnValue({ x: 275, y: 120, left: 275, top: 120, right: 315, bottom: 160, width: 40, height: 40, toJSON: () => ({}) } as DOMRect)

    const cardSelect = travelRegion.querySelector<HTMLButtonElement>(`[data-workbench-item-id="${autoItem.id}"]`)!
    expect(cardSelect).not.toHaveAttribute('aria-roledescription', 'draggable')
    fireEvent.keyDown(cardSelect, { key: ' ', code: 'Space' })
    expect(screen.queryByText('移动分类')).not.toBeInTheDocument()

    handle.focus()
    fireEvent.keyDown(handle, { key: ' ', code: 'Space' })
    expect(await screen.findByText('移动分类')).toBeInTheDocument()
    fireEvent.keyDown(document, { key: 'ArrowLeft', code: 'ArrowLeft' })
    fireEvent.keyDown(document, { key: ' ', code: 'Space' })

    await waitFor(() => expect(api.reclassifyItems).toHaveBeenCalledWith(batch.id, [autoItem.id], '办公费'))
  })

  it('drags a cross-category multi-selection onto an active category tab to move all selected invoices', async () => {
    const officeItem = { ...autoItem, id: 'item-office', original_filename: '办公发票.pdf', classification_category: '办公费', classification_status: 'confirmed' as const, sort_order: 1 }
    const courierItem = { ...autoItem, id: 'item-courier', original_filename: '快递发票.pdf', classification_category: '快递费', classification_status: 'confirmed' as const, sort_order: 2 }
    api.reclassifyItems.mockResolvedValue({
      batch,
      items: [
        autoItem,
        { ...officeItem, classification_category: '交通费' },
        { ...courierItem, classification_category: '交通费' },
      ],
      exceptions: [],
    })
    renderLoaded({ batch, items: [autoItem, officeItem, courierItem], exceptions: [] }, { categories: ['交通费', '办公费', '快递费'] })
    await uploadFile()

    for (const item of [autoItem, officeItem, courierItem]) {
      fireEvent.click(screen.getByRole('checkbox', { name: `选择发票：${item.original_filename}` }))
    }
    const travelTab = screen.getByRole('button', { name: /交通费1¥48\.00/ })
    const officeTab = screen.getByRole('button', { name: /办公费1¥48\.00/ })
    const courierTab = screen.getByRole('button', { name: /快递费1¥48\.00/ })
    fireEvent.click(travelTab)
    expect(travelTab).toHaveAttribute('aria-pressed', 'true')

    const travelRegion = screen.getByRole('region', { name: '交通费 分类' })
    const handle = within(travelRegion).getByRole('button', { name: `拖动 ${autoItem.original_filename} 以调整分类` })
    const newGroupDrop = document.querySelector<HTMLElement>('.workbench-group-drop')
    if (newGroupDrop) vi.spyOn(newGroupDrop, 'getBoundingClientRect').mockReturnValue({ x: 900, y: 1300, left: 900, top: 1300, right: 1200, bottom: 1360, width: 300, height: 60, toJSON: () => ({}) } as DOMRect)
    vi.spyOn(travelRegion, 'getBoundingClientRect').mockReturnValue({ x: 900, y: 900, left: 900, top: 900, right: 1200, bottom: 1000, width: 300, height: 100, toJSON: () => ({}) } as DOMRect)
    vi.spyOn(officeTab, 'getBoundingClientRect').mockReturnValue({ x: 900, y: 700, left: 900, top: 700, right: 1000, bottom: 740, width: 100, height: 40, toJSON: () => ({}) } as DOMRect)
    vi.spyOn(courierTab, 'getBoundingClientRect').mockReturnValue({ x: 900, y: 760, left: 900, top: 760, right: 1000, bottom: 800, width: 100, height: 40, toJSON: () => ({}) } as DOMRect)
    vi.spyOn(handle.closest('article')!, 'getBoundingClientRect').mockReturnValue({ x: 300, y: 120, left: 300, top: 120, right: 340, bottom: 160, width: 40, height: 40, toJSON: () => ({}) } as DOMRect)
    vi.spyOn(travelTab, 'getBoundingClientRect').mockReturnValue({ x: 275, y: 120, left: 275, top: 120, right: 315, bottom: 160, width: 40, height: 40, toJSON: () => ({}) } as DOMRect)

    const cardSelect = travelRegion.querySelector<HTMLButtonElement>(`[data-workbench-item-id="${autoItem.id}"]`)!
    expect(cardSelect).not.toHaveAttribute('aria-roledescription', 'draggable')
    fireEvent.keyDown(cardSelect, { key: ' ', code: 'Space' })
    expect(screen.queryByText('移动分类')).not.toBeInTheDocument()

    handle.focus()
    fireEvent.keyDown(handle, { key: ' ', code: 'Space' })
    expect(await screen.findByText('3 张一起移动')).toBeInTheDocument()
    fireEvent.keyDown(document, { key: 'ArrowLeft', code: 'ArrowLeft' })
    fireEvent.keyDown(document, { key: ' ', code: 'Space' })

    await waitFor(() => expect(api.reclassifyItems).toHaveBeenCalledWith(batch.id, [officeItem.id, courierItem.id], '交通费'))
  })

  it('supports Shift+click range selection across rows via both checkboxes and invoice rows across categories', async () => {
    const travelSecond = { ...autoItem, id: 'item-travel-2', original_filename: '交通发票2.pdf', amount_cents: 3200, sort_order: 1 }
    const officeItem = { ...autoItem, id: 'item-office', original_filename: '办公发票.pdf', classification_category: '办公费', classification_status: 'confirmed' as const, amount_cents: 10000, sort_order: 2 }
    const courierItem = { ...autoItem, id: 'item-courier', original_filename: '快递发票.pdf', classification_category: '快递费', classification_status: 'confirmed' as const, amount_cents: 2000, sort_order: 3 }
    renderLoaded(
      { batch, items: [autoItem, travelSecond, officeItem, courierItem], exceptions: [] },
      { categories: ['交通费', '办公费', '快递费'] },
    )
    await uploadFile()
    await screen.findByRole('region', { name: '交通费 分类' })

    // 1. 普通勾选第 1 张作为锚点，按住 Shift 点击跨分类第 3 张的复选框 -> 连续选中 1~3
    fireEvent.click(screen.getByRole('checkbox', { name: `选择发票：${autoItem.original_filename}` }))
    fireEvent.click(screen.getByRole('checkbox', { name: `选择发票：${officeItem.original_filename}` }), { shiftKey: true })

    expect(screen.getByText('3 张已选')).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: `选择发票：${autoItem.original_filename}` })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: `选择发票：${travelSecond.original_filename}` })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: `选择发票：${officeItem.original_filename}` })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: `选择发票：${courierItem.original_filename}` })).not.toBeChecked()

    // 2. 继续按住 Shift 点击第 4 张发票行主体 -> 跨分类扩展到全部 4 张并进入批量备注详情
    const courierRowButton = screen.getByRole('region', { name: '快递费 分类' }).querySelector<HTMLButtonElement>(`[data-workbench-item-id="${courierItem.id}"]`)!
    fireEvent.click(courierRowButton, { shiftKey: true })
    expect(screen.getByText('4 张已选')).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: `选择发票：${courierItem.original_filename}` })).toBeChecked()
    expect(screen.getByRole('textbox', { name: '批量备注' })).toBeInTheDocument()

    // 3. 取消选择清空锚点后，点击第 2 张发票行选中详情设新锚点，再 Shift 点击第 4 张发票行 -> 只选中 2~4
    fireEvent.click(screen.getByRole('button', { name: '取消选择' }))
    expect(screen.queryByText(/^\d+ 张已选$/)).not.toBeInTheDocument()
    const travelSecondRowButton = screen.getByRole('region', { name: '交通费 分类' }).querySelector<HTMLButtonElement>(`[data-workbench-item-id="${travelSecond.id}"]`)!
    fireEvent.click(travelSecondRowButton)
    fireEvent.click(courierRowButton, { shiftKey: true })
    expect(screen.getByText('3 张已选')).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: `选择发票：${autoItem.original_filename}` })).not.toBeChecked()
    expect(screen.getByRole('checkbox', { name: `选择发票：${travelSecond.original_filename}` })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: `选择发票：${officeItem.original_filename}` })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: `选择发票：${courierItem.original_filename}` })).toBeChecked()
  })

  it('updates detail counter to match the focused sidebar category and switches previewed invoices with arrow keys', async () => {
    const travelSecond = { ...autoItem, id: 'item-travel-2', original_filename: '高铁票.pdf', sort_order: 1 }
    const officeItem = { ...autoItem, id: 'item-office', original_filename: '办公用品.pdf', classification_category: '办公费', sort_order: 2 }
    renderLoaded({ batch, items: [autoItem, travelSecond, officeItem], exceptions: [] })
    await uploadFile()

    openDetail(autoItem.original_filename)
    const detailPane = screen.getByRole('complementary', { name: '发票详情' })
    expect(within(detailPane).getByText('1 / 3')).toBeInTheDocument()

    // 切到左侧「交通费」类目，计数变为当前类目内的 1 / 2
    fireEvent.click(screen.getByRole('button', { name: /^交通费2/ }))
    expect(within(detailPane).getByText('1 / 2')).toBeInTheDocument()

    // 切到左侧「办公费」类目，详情自动切到该类目第 1 张，计数变为 1 / 1
    fireEvent.click(screen.getByRole('button', { name: /^办公费1/ }))
    expect(within(detailPane).getByText('1 / 1')).toBeInTheDocument()
    expect(within(detailPane).getByRole('img', { name: `发票预览：${officeItem.original_filename}` })).toBeInTheDocument()

    // 切回「全部发票」并打开放大预览，验证上下左右方向键切换前后发票
    fireEvent.click(screen.getByRole('button', { name: /^全部发票3/ }))
    expect(within(detailPane).getByText('3 / 3')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: `放大查看：${officeItem.original_filename}` }))
    expect(screen.getByRole('dialog', { name: `查看发票：${officeItem.original_filename}` })).toBeInTheDocument()

    fireEvent.keyDown(window, { key: 'ArrowLeft' })
    expect(screen.getByRole('dialog', { name: `查看发票：${travelSecond.original_filename}` })).toBeInTheDocument()
    fireEvent.keyDown(window, { key: 'ArrowUp' })
    expect(screen.getByRole('dialog', { name: `查看发票：${autoItem.original_filename}` })).toBeInTheDocument()
    fireEvent.keyDown(window, { key: 'ArrowDown' })
    expect(screen.getByRole('dialog', { name: `查看发票：${travelSecond.original_filename}` })).toBeInTheDocument()
    fireEvent.keyDown(window, { key: 'ArrowRight' })
    expect(screen.getByRole('dialog', { name: `查看发票：${officeItem.original_filename}` })).toBeInTheDocument()
  })

  it('shows missing special VAT tax validation inline under the tax field instead of in the detail header', async () => {
    renderLoaded({ batch, items: [autoItem], exceptions: [] })
    await uploadFile()
    openDetail(autoItem.original_filename)

    selectChoice(screen.getByRole('combobox', { name: '发票类型 *' }), '增值税专用发票')
    expect(await screen.findByText('请填写增值税专用发票税额。', {}, { timeout: 1500 })).toBeInTheDocument()
    expect(screen.queryByText('税额格式无效')).not.toBeInTheDocument()
  })
})
