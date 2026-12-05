import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ReimbursementHistoryPage } from './ReimbursementHistoryPage'
import type { HistorySubmissionDetail, HistorySubmissionSummary } from '../api/client'

const api = vi.hoisted(() => ({
  downloadHistoryFile: vi.fn(),
  fetchHistoryPrintPdf: vi.fn(),
  fetchSubmissionHistory: vi.fn(),
  fetchSubmissionHistoryDetail: vi.fn(),
  historyFileUrl: vi.fn((path: string) => `/api/expenses${path}`),
}))

vi.mock('../api/client', () => api)

const ownSummary: HistorySubmissionSummary = {
  id: 'sub-1',
  connectionId: 'conn-1',
  connectionName: '广荟食品飞书',
  batchId: 'batch-1',
  batchTitle: '2026年12月差旅报销',
  submittedBy: { authUserId: 'user-1', displayName: '张三', username: 'zhangsan' },
  isOwn: true,
  status: 'approved',
  archiveStatus: 'retained',
  serialNumber: 'BX20261204001',
  totalAmountCents: 186500,
  invoiceCount: 2,
  submittedAt: '2026-12-04T09:00:00.000Z',
  statusUpdatedAt: '2026-12-04T10:30:00.000Z',
}

const returnedSummary: HistorySubmissionSummary = {
  ...ownSummary,
  id: 'sub-ret',
  batchId: 'batch-ret',
  batchTitle: '退回待修改差旅',
  status: 'returned',
  archiveStatus: 'retained',
  serialNumber: 'BX20261203005',
  returnReason: '请补齐行程单',
  canRevise: true,
  totalAmountCents: 68000,
  invoiceCount: 1,
}

const prunedSummary: HistorySubmissionSummary = {
  ...ownSummary,
  id: 'sub-pruned',
  batchId: 'batch-pruned',
  batchTitle: '早期归档报销',
  status: 'approved',
  archiveStatus: 'pruned',
  serialNumber: 'BX20261101009',
  totalAmountCents: null,
  invoiceCount: null,
  detailPrunedAt: '2026-12-03T08:00:00.000Z',
}

const detailPayload: HistorySubmissionDetail = {
  submission: ownSummary,
  printableFiles: [
    {
      id: 'approval-form:sub-1',
      filename: '费用报销审批单-BX20261204001.pdf',
      category: 'approval_form',
      role: 'approval_form',
      batchItemId: null,
      mediaType: 'application/pdf',
      sizeBytes: 0,
      printable: true,
      available: true,
      previewPath: '/history/submissions/sub-1/approval-pdf?disposition=inline',
      downloadPath: '/history/submissions/sub-1/approval-pdf',
    },
    {
      id: 'file-xlsx',
      filename: '报销明细.xlsx',
      category: 'artifact',
      role: 'workbook_xlsx',
      batchItemId: null,
      mediaType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      sizeBytes: 18432,
      printable: true,
      available: true,
      downloadPath: '/history/submissions/sub-1/files/file-xlsx',
    },
    {
      id: 'file-merged',
      filename: '报销附件.pdf',
      category: 'artifact',
      role: 'merged_pdf',
      batchItemId: null,
      mediaType: 'application/pdf',
      sizeBytes: 102400,
      printable: true,
      available: true,
      previewPath: '/history/submissions/sub-1/files/file-merged?disposition=inline',
      downloadPath: '/history/submissions/sub-1/files/file-merged',
    },
  ],
  standaloneFiles: [
    {
      id: 'att-docx',
      filename: '出差情况说明.docx',
      category: 'attachment',
      batchItemId: null,
      mediaType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      sizeBytes: 24576,
      printable: false,
      available: true,
      standaloneReason: 'Word/文档附件暂不支持自动转 PDF，请单独下载',
      downloadPath: '/history/submissions/sub-1/files/att-docx',
    },
  ],
  invoiceFiles: [
    {
      id: 'inv-1',
      filename: '增值税专票.pdf',
      category: 'invoice',
      batchItemId: 'inv-1',
      mediaType: 'application/pdf',
      sizeBytes: 40960,
      printable: false,
      available: true,
      previewPath: '/history/submissions/sub-1/files/inv-1?disposition=inline',
      downloadPath: '/history/submissions/sub-1/files/inv-1',
    },
  ],
  invoices: [
    {
      id: 'inv-1',
      filename: '增值税专票.pdf',
      category: '差旅费',
      invoiceType: '增值税专用发票',
      amountCents: 120000,
      taxAmountCents: null,
      invoiceDate: '2026-12-02',
      note: '上海往返差旅',
      mediaType: 'application/pdf',
    },
    {
      id: 'inv-2',
      filename: '住宿水单.pdf',
      category: '差旅费',
      invoiceType: '电子普通发票',
      amountCents: 66500,
      taxAmountCents: 3800,
      invoiceDate: '2026-12-03',
      note: '',
      mediaType: 'application/pdf',
    },
  ],
  printWarnings: ['飞书通讯录姓名暂用用户编号兜底，可不影响打印'],
}

describe('ReimbursementHistoryPage', () => {
  const originalCreateObjectUrl = URL.createObjectURL
  const originalRevokeObjectUrl = URL.revokeObjectURL

  beforeEach(() => {
    vi.clearAllMocks()
    URL.createObjectURL = vi.fn(() => 'blob:mock-merged-pdf')
    URL.revokeObjectURL = vi.fn()
  })

  afterEach(() => {
    URL.createObjectURL = originalCreateObjectUrl
    URL.revokeObjectURL = originalRevokeObjectUrl
  })

  it('shows only own submissions without submitter filter, supports refresh/revision/return reason, and varies row actions by archive status', async () => {
    const onReviseApproval = vi.fn()
    api.fetchSubmissionHistory.mockResolvedValue({ submissions: [ownSummary, returnedSummary, prunedSummary] })
    render(<ReimbursementHistoryPage onReviseApproval={onReviseApproval} />)

    expect(await screen.findByText('2026年12月差旅报销')).toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: /提交人/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('columnheader', { name: '提交人' })).not.toBeInTheDocument()
    expect(screen.getByText('退回意见：请补齐行程单')).toBeInTheDocument()

    const retainedRow = screen.getByText('2026年12月差旅报销').closest('tr')!
    expect(within(retainedRow).getByRole('button', { name: '一键打印' })).toBeInTheDocument()
    expect(within(retainedRow).getByRole('button', { name: '查看详情/附件' })).toBeInTheDocument()

    const returnedRow = screen.getByText('退回待修改差旅').closest('tr')!
    expect(within(returnedRow).getByRole('button', { name: '一键打印' })).toBeInTheDocument()
    fireEvent.click(within(returnedRow).getByRole('button', { name: '修改后重新提交' }))
    expect(onReviseApproval).toHaveBeenCalledWith(returnedSummary)

    const prunedRow = screen.getByText('早期归档报销').closest('tr')!
    expect(within(prunedRow).queryByRole('button', { name: '一键打印' })).not.toBeInTheDocument()
    expect(within(prunedRow).getAllByText('附件已清理').length).toBeGreaterThanOrEqual(2)
    expect(within(prunedRow).getAllByText('待补充').length).toBe(2)
    expect(within(prunedRow).getByRole('button', { name: '查看详情/附件' })).toBeInTheDocument()

    fireEvent.change(screen.getByRole('searchbox', { name: '搜索报销历史' }), { target: { value: '早期' } })
    expect(screen.queryByText('2026年12月差旅报销')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '清除筛选' }))
    expect(screen.getByText('2026年12月差旅报销')).toBeInTheDocument()

    api.fetchSubmissionHistory.mockResolvedValueOnce({
      submissions: [ownSummary, returnedSummary, prunedSummary],
      refreshStatus: {
        ok: false,
        status: 'failed',
        checkedCount: 1,
        updatedCount: 0,
        failedCount: 1,
        unconfirmedCount: 0,
        message: '读取飞书审批状态失败，当前展示的仍是上次同步结果，请稍后重试。',
      },
    })
    fireEvent.click(screen.getByRole('button', { name: '刷新审批状态' }))
    await waitFor(() => {
      expect(api.fetchSubmissionHistory).toHaveBeenLastCalledWith({ refresh: true })
    })
    expect(await screen.findByText(/当前展示的仍是上次同步结果/)).toBeInTheDocument()
  })

  it('removes hidden iframe print, opens placeholder tab synchronously before await, and navigates to standard A4 PDF blob URL', async () => {
    api.fetchSubmissionHistory.mockResolvedValue({ submissions: [ownSummary] })
    api.fetchSubmissionHistoryDetail.mockResolvedValue(detailPayload)
    let resolvePdf!: (value: { blob: Blob; warnings: string[]; filename: string }) => void
    api.fetchHistoryPrintPdf.mockImplementation(
      () => new Promise((resolve) => { resolvePdf = resolve }),
    )

    const replaceSpy = vi.fn()
    const closeSpy = vi.fn()
    const fakePopup = {
      opener: window,
      closed: false,
      document: { title: '', body: { textContent: '' } },
      location: { replace: replaceSpy },
      close: closeSpy,
    } as unknown as Window
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(fakePopup)

    render(<ReimbursementHistoryPage />)
    const row = (await screen.findByText('2026年12月差旅报销')).closest('tr')!
    expect(document.querySelector('iframe.history-print-iframe')).toBeNull()
    expect(document.querySelector('iframe')).toBeNull()

    fireEvent.click(within(row).getByRole('button', { name: '一键打印' }))
    const confirmModal = await screen.findByRole('dialog', { name: '打印前排版检查提醒' })
    expect(await within(confirmModal).findByText('出差情况说明.docx')).toBeInTheDocument()
    expect(within(confirmModal).getByText(/标准 A4 完整 PDF/)).toBeInTheDocument()
    expect(within(confirmModal).getByText(/不会拼入完整 PDF/)).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: /归档与打印/ })).not.toBeInTheDocument()

    fireEvent.click(within(confirmModal).getByRole('button', { name: '新标签页打开 PDF' }))
    // Must open placeholder window synchronously inside user click handler to avoid browser popup blocking
    expect(openSpy).toHaveBeenCalledTimes(1)
    expect(openSpy).toHaveBeenCalledWith('', '_blank')
    expect((fakePopup as unknown as { opener: unknown }).opener).toBeNull()
    expect(replaceSpy).not.toHaveBeenCalled()

    resolvePdf({
      blob: new Blob(['%PDF-1.7'], { type: 'application/pdf' }),
      warnings: ['附件 出差情况说明.docx（当前格式不支持自动合并转 PDF）已跳过合并，请单独下载'],
      filename: '2026年12月差旅报销-合并打印.pdf',
    })

    await waitFor(() => {
      expect(api.fetchHistoryPrintPdf).toHaveBeenCalledWith('sub-1', { includeApprovalForm: true })
      expect(replaceSpy).toHaveBeenCalledWith('blob:mock-merged-pdf')
    })
    expect(closeSpy).not.toHaveBeenCalled()
    expect(await screen.findByText(/出差情况说明.docx/)).toBeInTheDocument()
    openSpy.mockRestore()
  })

  it('gracefully falls back to downloading the standard A4 PDF with a clear notice when browser blocks popup windows', async () => {
    api.fetchSubmissionHistory.mockResolvedValue({ submissions: [ownSummary] })
    api.fetchSubmissionHistoryDetail.mockResolvedValue(detailPayload)
    api.fetchHistoryPrintPdf.mockResolvedValue({
      blob: new Blob(['%PDF-1.7'], { type: 'application/pdf' }),
      warnings: [],
      filename: '2026年12月差旅报销-合并打印.pdf',
    })

    const openSpy = vi.spyOn(window, 'open').mockReturnValue(null)
    const anchorClickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)

    render(<ReimbursementHistoryPage />)
    const row = (await screen.findByText('2026年12月差旅报销')).closest('tr')!
    fireEvent.click(within(row).getByRole('button', { name: '一键打印' }))
    const confirmModal = await screen.findByRole('dialog', { name: '打印前排版检查提醒' })
    await within(confirmModal).findByText('出差情况说明.docx')
    fireEvent.click(within(confirmModal).getByRole('button', { name: '新标签页打开 PDF' }))

    await waitFor(() => {
      expect(anchorClickSpy).toHaveBeenCalledTimes(1)
    })
    expect(await screen.findByText(/浏览器拦截了新标签页打开，已自动改为直接下载完整标准 A4 PDF/)).toBeInTheDocument()

    anchorClickSpy.mockRestore()
    openSpy.mockRestore()
  })

  it('opens drawer, renders print order/standalone files/null tax as em-dash, supports download & retry without iframe print', async () => {
    api.fetchSubmissionHistory.mockResolvedValue({ submissions: [ownSummary] })
    api.fetchSubmissionHistoryDetail.mockResolvedValue(detailPayload)
    api.fetchHistoryPrintPdf
      .mockResolvedValueOnce({
        blob: new Blob(['%PDF-1.7'], { type: 'application/pdf' }),
        warnings: [],
        filename: '2026年12月差旅报销-合并打印.pdf',
      })
      .mockRejectedValueOnce(new Error('临时网络超时'))
      .mockResolvedValueOnce({
        blob: new Blob(['%PDF-1.7'], { type: 'application/pdf' }),
        warnings: [],
        filename: '2026年12月差旅报销-合并打印.pdf',
      })
    api.downloadHistoryFile.mockResolvedValue(undefined)

    const replaceSpy = vi.fn()
    const closeSpy = vi.fn()
    const fakePopup = {
      opener: window,
      closed: false,
      document: { title: '', body: { textContent: '' } },
      location: { replace: replaceSpy },
      close: closeSpy,
    } as unknown as Window
    const openSpy = vi.spyOn(window, 'open').mockReturnValue(fakePopup)
    const anchorClickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => undefined)

    render(<ReimbursementHistoryPage />)
    expect(document.querySelector('iframe.history-print-iframe')).toBeNull()

    fireEvent.click(await screen.findByRole('button', { name: '查看详情/附件' }))

    const drawer = await screen.findByRole('dialog', { name: /归档与打印/ })
    expect(within(drawer).getByText('费用报销审批单-BX20261204001.pdf')).toBeInTheDocument()
    expect(within(drawer).getByText('报销明细.xlsx')).toBeInTheDocument()
    expect(within(drawer).getByText('报销附件.pdf')).toBeInTheDocument()
    expect(within(drawer).getByText('出差情况说明.docx')).toBeInTheDocument()
    expect(within(drawer).getByText('Word/文档附件暂不支持自动转 PDF，请单独下载')).toBeInTheDocument()
    expect(within(drawer).getByText('飞书通讯录姓名暂用用户编号兜底，可不影响打印')).toBeInTheDocument()
    // Null tax amount on special VAT invoice must render as '—', never '¥0.00'
    expect(within(drawer).getByText('税额：—')).toBeInTheDocument()

    // Uncheck approval form updates printable order and API flag
    const approvalCheckbox = within(drawer).getByRole('checkbox', { name: /包含飞书《费用报销审批单》/ })
    fireEvent.click(approvalCheckbox)
    expect(within(drawer).queryByText('费用报销审批单-BX20261204001.pdf')).not.toBeInTheDocument()
    expect(within(drawer).getByText('一键合并打印顺序（共 2 项）')).toBeInTheDocument()

    // Download standalone file individually
    const standaloneSection = within(drawer).getByText('需单独下载的附件（共 1 个）').closest('section')!
    fireEvent.click(within(standaloneSection).getByRole('button', { name: '下载' }))
    await waitFor(() => {
      expect(api.downloadHistoryFile).toHaveBeenCalledWith('/history/submissions/sub-1/files/att-docx', '出差情况说明.docx')
    })

    // Click One-Click Print -> opens check reminder modal -> choose "下载完整 PDF" without window.open
    fireEvent.click(within(drawer).getByRole('button', { name: '一键打印全部' }))
    const confirmModal = await screen.findByRole('dialog', { name: '打印前排版检查提醒' })
    expect(within(confirmModal).getByText(/是否存在多余空白页/)).toBeInTheDocument()
    fireEvent.click(within(confirmModal).getByRole('button', { name: '下载完整 PDF' }))

    await waitFor(() => {
      expect(api.fetchHistoryPrintPdf).toHaveBeenCalledWith('sub-1', { includeApprovalForm: false })
      expect(anchorClickSpy).toHaveBeenCalledTimes(1)
    })
    expect(openSpy).not.toHaveBeenCalled()

    // Direct open button fails -> closes placeholder window and shows "重试打开 PDF" which retries via new tab
    fireEvent.click(within(drawer).getByRole('button', { name: '新标签页打开 PDF' }))
    expect(await within(drawer).findByText('临时网络超时')).toBeInTheDocument()
    expect(closeSpy).toHaveBeenCalledTimes(1)

    fireEvent.click(within(drawer).getByRole('button', { name: '重试打开 PDF' }))
    await waitFor(() => {
      expect(replaceSpy).toHaveBeenCalledWith('blob:mock-merged-pdf')
    })

    anchorClickSpy.mockRestore()
    openSpy.mockRestore()
  })

  it('allocates wide non-clipping action column width and horizontal scroll min-width for both standard and returned rows', async () => {
    api.fetchSubmissionHistory.mockResolvedValue({ submissions: [ownSummary] })
    const { unmount } = render(<ReimbursementHistoryPage />)
    await screen.findByText('2026年12月差旅报销')

    const standardTable = document.querySelector('table.trada-data-table') as HTMLTableElement
    expect(standardTable).toBeTruthy()
    const standardCols = Array.from(standardTable.querySelectorAll('colgroup col')) as HTMLTableColElement[]
    expect(standardCols.at(-1)?.style.width).toBe('276px')
    expect(standardTable.style.getPropertyValue('--trada-data-table-auto-min-width')).toBe('1048px')
    unmount()

    api.fetchSubmissionHistory.mockResolvedValue({ submissions: [ownSummary, returnedSummary] })
    render(<ReimbursementHistoryPage onReviseApproval={vi.fn()} />)
    await screen.findByText('退回待修改差旅')

    const returnedTable = document.querySelector('table.trada-data-table') as HTMLTableElement
    const returnedCols = Array.from(returnedTable.querySelectorAll('colgroup col')) as HTMLTableColElement[]
    expect(returnedCols.at(-1)?.style.width).toBe('384px')
    expect(returnedTable.style.getPropertyValue('--trada-data-table-auto-min-width')).toBe('1156px')
  })
})
