import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { ReimbursementHistoryPage } from './ReimbursementHistoryPage'
import { selectChoice } from '../testChoice'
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

const teammateSummary: HistorySubmissionSummary = {
  ...ownSummary,
  id: 'sub-2',
  batchId: 'batch-2',
  batchTitle: '华东市场推广费',
  submittedBy: { authUserId: 'user-2', displayName: '李四', username: 'lisi' },
  isOwn: false,
  status: 'returned',
  archiveStatus: 'pruned',
  serialNumber: 'BX20261201009',
  totalAmountCents: 52000,
  invoiceCount: 1,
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

  it('supports admin submitter filter and hides submitter column for regular members', async () => {
    api.fetchSubmissionHistory.mockResolvedValue({ submissions: [ownSummary] })
    const { unmount } = render(<ReimbursementHistoryPage isPlatformAdmin={false} />)

    expect(await screen.findByText('2026年12月差旅报销')).toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: /提交人/ })).not.toBeInTheDocument()
    unmount()

    api.fetchSubmissionHistory.mockResolvedValue({
      submissions: [ownSummary, teammateSummary],
      submitters: [
        { authUserId: 'user-1', displayName: '张三', username: 'zhangsan', count: 1 },
        { authUserId: 'user-2', displayName: '李四', username: 'lisi', count: 1 },
      ],
    })
    render(<ReimbursementHistoryPage isPlatformAdmin />)

    expect(await screen.findByText('华东市场推广费')).toBeInTheDocument()
    fireEvent.change(screen.getByRole('searchbox', { name: '搜索报销历史' }), { target: { value: '华东' } })
    expect(screen.queryByText('2026年12月差旅报销')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '清除筛选' }))
    expect(screen.getByText('2026年12月差旅报销')).toBeInTheDocument()
    selectChoice(screen.getByRole('combobox', { name: '选择提交人' }), 'user-2')
    await waitFor(() => {
      expect(api.fetchSubmissionHistory).toHaveBeenLastCalledWith({
        ownerAuthUserId: 'user-2',
        refresh: undefined,
      })
    })
  })

  it('opens drawer, renders print order/standalone files/null tax as em-dash, and prints via hidden iframe after confirmation modal', async () => {
    api.fetchSubmissionHistory.mockResolvedValue({ submissions: [ownSummary] })
    api.fetchSubmissionHistoryDetail.mockResolvedValue(detailPayload)
    api.fetchHistoryPrintPdf.mockResolvedValue({
      blob: new Blob(['%PDF-1.7'], { type: 'application/pdf' }),
      warnings: [],
      filename: '2026年12月差旅报销-合并打印.pdf',
    })
    api.downloadHistoryFile.mockResolvedValue(undefined)

    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null)
    render(<ReimbursementHistoryPage isPlatformAdmin={false} />)

    fireEvent.click(await screen.findByRole('button', { name: '详情与打印' }))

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

    // Click One-Click Print -> opens check reminder modal -> confirm -> triggers hidden iframe print without window.open
    const iframe = document.querySelector('iframe.history-print-iframe') as HTMLIFrameElement
    expect(iframe).toBeTruthy()
    const printSpy = vi.fn()
    Object.defineProperty(iframe, 'contentWindow', {
      configurable: true,
      value: { focus: vi.fn(), print: printSpy },
    })

    fireEvent.click(within(drawer).getByRole('button', { name: '一键打印全部' }))
    const confirmModal = await screen.findByRole('dialog', { name: '打印前排版检查提醒' })
    expect(within(confirmModal).getByText(/是否存在多余空白页/)).toBeInTheDocument()
    fireEvent.click(within(confirmModal).getByRole('button', { name: '确认并打印' }))

    await waitFor(() => {
      expect(api.fetchHistoryPrintPdf).toHaveBeenCalledWith('sub-1', { includeApprovalForm: false })
      expect(iframe.src).toContain('blob:mock-merged-pdf')
    })
    fireEvent.load(iframe)
    expect(printSpy).toHaveBeenCalledTimes(1)
    expect(openSpy).not.toHaveBeenCalled()
    openSpy.mockRestore()
  })
})
