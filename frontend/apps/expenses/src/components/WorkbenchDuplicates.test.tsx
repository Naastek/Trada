import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { ToastProvider } from '@trada/ui/toast'
import { Workbench } from './Workbench'
import { EXPENSES_TOAST_EVENT } from './toastEvents'
import { createWorkbenchTestFixture } from './workbenchTestFixture'

const api = vi.hoisted(() => ({ batchAttachmentFileUrl: vi.fn(() => '/itinerary.pdf'), batchItemFileUrl: vi.fn(() => '/preview.pdf'), batchItemReadablePreviewUrl: vi.fn(() => '/readable-preview.png'), createBatch: vi.fn(), deleteBatch: vi.fn(), deleteBatchAttachment: vi.fn(), deleteBatchItem: vi.fn(), downloadBatchExport: vi.fn(), fetchBatch: vi.fn(), fetchBatches: vi.fn(), fetchFeishuStatus: vi.fn(), fetchBatchExpenseTypes: vi.fn(), fetchFeishuOptions: vi.fn(async () => ({ categoryOptions: [] })), fetchFeishuTargets: vi.fn(), updateBatchFeishuTarget: vi.fn(), fetchReceiptAccountSetting: vi.fn(), isRuleWritePartialFailure: vi.fn((value: unknown) => typeof value === 'object' && value !== null && 'status' in value && value.status === 503), previewFeishuSubmission: vi.fn(), reconcileFeishuSubmission: vi.fn(), recognizeMissingBatchItems: vi.fn(), reclassifyItem: vi.fn(), reclassifyItems: vi.fn(), reorderItems: vi.fn(), rerecognizeBatchItem: vi.fn(), resolveException: vi.fn(), saveReceiptAccountSetting: vi.fn(), submitFeishuApproval: vi.fn(), updateBatchItem: vi.fn(), uploadBatchAttachments: vi.fn(), uploadBatchItems: vi.fn() }))
vi.mock('../api/client', () => api)

const { batch, autoItem, exceptionItem, exception, uploadInput, openDetail, registerDuplicateHooks } = createWorkbenchTestFixture(api, Workbench, ToastProvider)

describe('Workbench duplicate warnings', () => {
  registerDuplicateHooks()

  it('offers a keep-one choice for a same-batch duplicate pair and deletes the rejected invoice', async () => {
  const duplicate = { ...autoItem, id: 'item-duplicate', original_filename: '出租车票照片.jpg', duplicate_warning: { duplicate_of_item_id: autoItem.id, reason: '发票代码和号码相同' as const } }
  const payload = { batch, items: [autoItem, duplicate], exceptions: [] }
  api.fetchBatches.mockResolvedValue({ batches: [batch] })
  api.fetchBatch.mockResolvedValueOnce(payload).mockResolvedValueOnce({ batch, items: [autoItem], exceptions: [] })
  api.deleteBatchItem.mockResolvedValue({ deleted: duplicate.id })
  render(<ToastProvider eventName={EXPENSES_TOAST_EVENT}><Workbench activeBatchId={batch.id} categories={['交通费']} /></ToastProvider>)

  const pending = await screen.findByRole('region', { name: '待处理 分类' })
  expect(within(pending).getByText('疑似重复票据（1 组）')).toBeInTheDocument()
  expect(screen.getByRole('button', { name: '核对并提交飞书报销' })).toBeDisabled()
  const duplicateReview = screen.getByRole('group', { name: '重复票据只保留一张：交通发票.pdf 与 出租车票照片.jpg' })
  expect(within(duplicateReview).getByText('交通发票.pdf')).toBeInTheDocument()
  expect(within(duplicateReview).getByText('出租车票照片.jpg')).toBeInTheDocument()
  fireEvent.click(within(duplicateReview).getByRole('button', { name: '保留交通发票.pdf' }))
  expect(await screen.findByRole('heading', { name: '只保留交通发票.pdf' })).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: '保留此张并删除另一张' }))

  await waitFor(() => expect(api.deleteBatchItem).toHaveBeenCalledWith(batch.id, duplicate.id))
  expect(await screen.findByText('已只保留“交通发票.pdf”，本组其余票据已删除。')).toBeInTheDocument()
  expect(screen.queryByText('疑似重复票据（1 组）')).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: '核对并提交飞书报销' })).toBeEnabled()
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
  expect(screen.getByRole('button', { name: '核对并提交飞书报销' })).toBeEnabled()
  })

  it('automatically keeps the earliest uploaded invoice when duplicate sort orders match', async () => {
  api.fetchBatchExpenseTypes.mockResolvedValue({ categoryOptions: [{ label: '交通费', value: 'transport' }, { label: '办公费', value: 'office' }] })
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
  vi.useFakeTimers({ shouldAdvanceTime: true })
  fireEvent.pointerDown(screen.getByRole('button', { name: '自动保留并删除重复项' }), { button: 0, pointerId: 1 })
  await act(async () => { await vi.advanceTimersByTimeAsync(950) })
  vi.useRealTimers()

  await waitFor(() => expect(api.deleteBatchItem).toHaveBeenCalledTimes(2))
  expect(api.deleteBatchItem).toHaveBeenNthCalledWith(1, batch.id, laterOriginal.id)
  expect(api.deleteBatchItem).toHaveBeenNthCalledWith(2, batch.id, secondDuplicate.id)
  expect(api.fetchBatch).toHaveBeenCalledTimes(2)
  expect(await screen.findByText('已自动处理 2 组重复票据：每组保留排序最前的一张，共删除 2 张。')).toBeInTheDocument()
  expect(screen.queryByText('疑似重复票据（2 组）')).not.toBeInTheDocument()
  expect(screen.getByLabelText('报销类目 *')).toHaveValue('办公费')
  expect(screen.getByLabelText('金额（元）*')).toHaveValue('99.00')
  expect(screen.getByLabelText(/^备注/)).toHaveValue('副本草稿')
  expect(screen.getByRole('button', { name: '核对并提交飞书报销' })).toBeEnabled()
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
  const confirmButton = await screen.findByRole('button', { name: '自动保留并删除重复项' })
  vi.useFakeTimers({ shouldAdvanceTime: true })
  fireEvent.pointerDown(confirmButton, { button: 0, pointerId: 1 })
  await act(async () => { await vi.advanceTimersByTimeAsync(950) })
  vi.useRealTimers()

  expect(await screen.findByText(/删除后刷新失败；当前批次操作保持禁用。 删除结果：已删除 1 张，另有 1 张删除失败（第二张副本.pdf）。/)).toBeInTheDocument()
  fireEvent.click(screen.getByRole('button', { name: /^发票分类\s*0$/ }))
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
  expect(within(pending).getByText('1 组重复，1 张待分类')).toBeInTheDocument()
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
  expect(screen.getByRole('button', { name: '核对并提交飞书报销' })).toBeDisabled()
  })
})
