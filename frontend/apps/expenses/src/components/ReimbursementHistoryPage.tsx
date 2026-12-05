import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, Download, ExternalLink, FilePenLine, FileSpreadsheet, FileText, Printer, RefreshCw } from 'lucide-react'
import { Button, TextAction } from '@trada/ui/controls'
import { Checkbox } from '@trada/ui/checkbox'
import { ChoiceSelectControl } from '@trada/ui/choiceSelect'
import { SearchField } from '@trada/ui/form'
import { TableActions } from '@trada/ui/layout'
import { ScrollArea } from '@trada/ui/scrollArea'
import { EmptyState, ErrorState, LoadingState, StatusBadge, type StatusBadgeTone } from '@trada/ui/states'
import { Drawer, Modal, ModalActions, Panel } from '@trada/ui/surfaces'
import { DataTable, TableToolbar, type DataTableColumn } from '@trada/ui/table'
import {
  downloadHistoryFile,
  fetchHistoryPrintPdf,
  fetchSubmissionHistory,
  fetchSubmissionHistoryDetail,
  historyFileUrl,
  type HistoryFileEntry,
  type HistorySubmissionDetail,
  type HistorySubmissionSummary,
} from '../api/client'
import { requestErrorMessage } from '../errorMessage'
import { formatDisplayDateTime } from '../formatDisplayDateTime'
import { readCachedExpensesEndpoint, writeCachedExpensesEndpoint } from '../sessionDataCache'
import { formatAmount } from './workbenchPresentation'

const APPROVAL_STATUS: Record<HistorySubmissionSummary['status'], { label: string; tone: StatusBadgeTone }> = {
  pending: { label: '审批中', tone: 'info' },
  approved: { label: '已通过', tone: 'ok' },
  rejected: { label: '已拒绝', tone: 'danger' },
  canceled: { label: '已撤销', tone: 'neutral' },
  returned: { label: '已退回', tone: 'warning' },
}

const ARCHIVE_STATUS: Record<HistorySubmissionSummary['archiveStatus'], { label: string; tone: StatusBadgeTone }> = {
  retained: { label: '附件完整', tone: 'ok' },
  pruned: { label: '附件已清理', tone: 'neutral' },
}

function formatBytes(bytes: number): string {
  if (!bytes || bytes <= 0) return '—'
  if (bytes < 1024) return `${bytes} B`
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`
}

function formatNullableAmountCents(cents: number | null | undefined): string {
  if (cents === null || cents === undefined) return '—'
  return formatAmount(cents)
}

function triggerBlobDownload(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  document.body.appendChild(link)
  link.click()
  link.remove()
  window.setTimeout(() => URL.revokeObjectURL(url), 1000)
}

function openPdfPlaceholderWindow(): Window | null {
  const popup = window.open('', '_blank')
  if (!popup) return null
  try {
    popup.opener = null
    popup.document.title = '正在生成标准 A4 完整 PDF…'
    if (popup.document.body) {
      popup.document.body.textContent = '正在生成标准 A4 报销合并 PDF，请稍候…'
    }
  } catch {
    // Ignore restricted window document access in hardened/test environments.
  }
  return popup
}

export function ReimbursementHistoryPage({
  authUserId,
  initialSubmissionId = null,
  openingId = null,
  onInitialSubmissionHandled,
  onReviseApproval,
}: {
  authUserId?: string | null
  initialSubmissionId?: string | null
  openingId?: string | null
  onInitialSubmissionHandled?: () => void
  onReviseApproval?: (submission: HistorySubmissionSummary) => void | Promise<void>
}) {
  const initialCached = useMemo(
    () => readCachedExpensesEndpoint<{ submissions: HistorySubmissionSummary[] }>(authUserId, '/api/history/submissions'),
    [authUserId],
  )
  const [submissions, setSubmissions] = useState<HistorySubmissionSummary[]>(() => initialCached?.data.submissions ?? [])
  const hasSubmissionsRef = useRef(Boolean(initialCached?.data.submissions))
  const [loading, setLoading] = useState(() => !initialCached)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState('')
  const [refreshWarning, setRefreshWarning] = useState('')

  const [searchQuery, setSearchQuery] = useState('')
  const [statusFilter, setStatusFilter] = useState('')
  const [archiveFilter, setArchiveFilter] = useState('')

  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [detail, setDetail] = useState<HistorySubmissionDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState('')

  const [includeApprovalForm, setIncludeApprovalForm] = useState(true)
  const [printTargetId, setPrintTargetId] = useState<string | null>(null)
  const [printConfirmDetail, setPrintConfirmDetail] = useState<HistorySubmissionDetail | null>(null)
  const [printConfirmDetailLoading, setPrintConfirmDetailLoading] = useState(false)
  const [printConfirmDetailError, setPrintConfirmDetailError] = useState('')
  const [printingId, setPrintingId] = useState<string | null>(null)
  const [lastPrintMode, setLastPrintMode] = useState<'open' | 'download'>('open')
  const [printError, setPrintError] = useState('')
  const [runtimeWarnings, setRuntimeWarnings] = useState<string[]>([])
  const [downloadingFileKey, setDownloadingFileKey] = useState<string | null>(null)

  const printBlobUrlsRef = useRef<string[]>([])
  const printConfirmRequestId = useRef(0)

  const revokePrintBlobUrls = useCallback(() => {
    for (const url of printBlobUrlsRef.current) {
      URL.revokeObjectURL(url)
    }
    printBlobUrlsRef.current = []
  }, [])

  useEffect(() => () => revokePrintBlobUrls(), [revokePrintBlobUrls])

  const loadList = useCallback(async (opts: { refresh?: boolean; background?: boolean } = {}) => {
    if (opts.refresh) setRefreshing(true)
    else if (!opts.background && !hasSubmissionsRef.current) setLoading(true)
    setError('')
    try {
      const payload = await fetchSubmissionHistory({
        refresh: opts.refresh,
      })
      setSubmissions(payload.submissions)
      hasSubmissionsRef.current = true
      writeCachedExpensesEndpoint(authUserId, '/api/history/submissions', { submissions: payload.submissions })
      if (opts.refresh) {
        if (payload.refreshStatus && !payload.refreshStatus.ok) {
          setRefreshWarning(payload.refreshStatus.message || '部分或全部飞书审批状态未能实时确认，当前展示的仍是上次同步结果，请稍后重试。')
        } else {
          setRefreshWarning('')
        }
      }
    } catch (cause) {
      const message = requestErrorMessage(cause, '报销历史加载失败')
      if (opts.refresh && hasSubmissionsRef.current) {
        setRefreshWarning(`${message}（当前展示的仍是上次同步结果，请稍后重试）`)
      } else if (opts.refresh || !hasSubmissionsRef.current) {
        setError(message)
      }
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }, [authUserId])

  useEffect(() => {
    const cached = readCachedExpensesEndpoint<{ submissions: HistorySubmissionSummary[] }>(authUserId, '/api/history/submissions')
    if (cached) {
      setSubmissions(cached.data.submissions)
      hasSubmissionsRef.current = true
      setLoading(false)
      void loadList({ background: true })
      return
    }
    void loadList()
  }, [authUserId, loadList])

  const openDetail = useCallback(async (submissionId: string) => {
    setSelectedId(submissionId)
    setDetail(null)
    setDetailError('')
    setPrintError('')
    setRuntimeWarnings([])
    setDetailLoading(true)
    try {
      const next = await fetchSubmissionHistoryDetail(submissionId)
      setDetail(next)
      setIncludeApprovalForm(true)
    } catch (cause) {
      setDetailError(requestErrorMessage(cause, '加载报销历史详情失败'))
    } finally {
      setDetailLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!initialSubmissionId) return
    void openDetail(initialSubmissionId)
    onInitialSubmissionHandled?.()
  }, [initialSubmissionId, onInitialSubmissionHandled, openDetail])

  const filteredSubmissions = useMemo(() => {
    const query = searchQuery.trim().toLowerCase()
    return submissions.filter((entry) => {
      if (statusFilter && entry.status !== statusFilter) return false
      if (archiveFilter && entry.archiveStatus !== archiveFilter) return false
      if (query) {
        const haystack = [
          entry.batchTitle,
          entry.serialNumber ?? '',
          entry.returnReason ?? '',
        ].join(' ').toLowerCase()
        if (!haystack.includes(query)) return false
      }
      return true
    })
  }, [archiveFilter, searchQuery, statusFilter, submissions])

  const hasFilters = Boolean(searchQuery.trim() || statusFilter || archiveFilter)
  const resetFilters = () => {
    setSearchQuery('')
    setStatusFilter('')
    setArchiveFilter('')
  }

  const closePrintConfirm = useCallback(() => {
    printConfirmRequestId.current += 1
    setPrintTargetId(null)
    setPrintConfirmDetail(null)
    setPrintConfirmDetailLoading(false)
    setPrintConfirmDetailError('')
  }, [])

  const openPrintConfirm = useCallback((submissionId: string) => {
    const reqId = ++printConfirmRequestId.current
    setPrintError('')
    setRuntimeWarnings([])
    setPrintConfirmDetailError('')
    setPrintTargetId(submissionId)
    if (detail?.submission.id === submissionId) {
      setPrintConfirmDetail(detail)
      setPrintConfirmDetailLoading(false)
      return
    }
    setPrintConfirmDetail(null)
    setPrintConfirmDetailLoading(true)
    void fetchSubmissionHistoryDetail(submissionId)
      .then((loaded) => {
        if (printConfirmRequestId.current !== reqId) return
        setPrintConfirmDetail(loaded)
      })
      .catch((cause) => {
        if (printConfirmRequestId.current !== reqId) return
        setPrintConfirmDetailError(requestErrorMessage(cause, '暂未能预先核对未合并附件清单'))
      })
      .finally(() => {
        if (printConfirmRequestId.current === reqId) {
          setPrintConfirmDetailLoading(false)
        }
      })
  }, [detail])

  const executeMergedPrint = async (mode: 'open' | 'download', targetIdInput?: string) => {
    const targetId = targetIdInput ?? printTargetId ?? selectedId
    if (!targetId || printingId) return
    const useIncludeApproval = targetId === selectedId ? includeApprovalForm : true
    setLastPrintMode(mode)
    // Open the placeholder tab synchronously inside the click handler so browsers do not block it after await.
    const previewWindow = mode === 'open' ? openPdfPlaceholderWindow() : null
    closePrintConfirm()
    setPrintingId(targetId)
    setPrintError('')
    setRuntimeWarnings([])
    try {
      const result = await fetchHistoryPrintPdf(targetId, { includeApprovalForm: useIncludeApproval })
      if (mode === 'download') {
        setRuntimeWarnings(result.warnings)
        triggerBlobDownload(result.blob, result.filename)
        return
      }
      if (!previewWindow) {
        triggerBlobDownload(result.blob, result.filename)
        setRuntimeWarnings([
          ...result.warnings,
          '浏览器拦截了新标签页打开，已自动改为直接下载完整标准 A4 PDF，请在系统「预览」或 PDF 阅读器中以 A4 纸张打印。',
        ])
        return
      }
      if (previewWindow.closed) {
        triggerBlobDownload(result.blob, result.filename)
        setRuntimeWarnings([
          ...result.warnings,
          '新标签页已被提前关闭，已自动改为直接下载完整标准 A4 PDF。',
        ])
        return
      }
      const url = URL.createObjectURL(result.blob)
      printBlobUrlsRef.current.push(url)
      try {
        previewWindow.location.replace(url)
        setRuntimeWarnings(result.warnings)
      } catch {
        triggerBlobDownload(result.blob, result.filename)
        setRuntimeWarnings([
          ...result.warnings,
          '新标签页无法加载 PDF，已自动改为直接下载完整标准 A4 PDF。',
        ])
      }
    } catch (cause) {
      if (previewWindow && !previewWindow.closed) {
        try {
          previewWindow.close()
        } catch {
          // Ignore close errors on synthetic/restricted windows.
        }
      }
      setPrintError(requestErrorMessage(cause, '合成完整 PDF 失败，请重试或取消勾选飞书审批单后再试。'))
    } finally {
      setPrintingId(null)
    }
  }

  const handleDownloadSingleFile = async (file: HistoryFileEntry) => {
    const key = `${file.category}:${file.id}`
    if (downloadingFileKey) return
    setDownloadingFileKey(key)
    setPrintError('')
    try {
      await downloadHistoryFile(file.downloadPath, file.filename)
    } catch (cause) {
      setPrintError(requestErrorMessage(cause, `下载文件 ${file.filename} 失败`))
    } finally {
      setDownloadingFileKey(null)
    }
  }

  const hasRevisableSubmission = useMemo(
    () => Boolean(onReviseApproval) && submissions.some((row) => row.status === 'returned' && Boolean(row.canRevise)),
    [onReviseApproval, submissions],
  )

  const columns = useMemo<DataTableColumn<HistorySubmissionSummary>[]>(() => [
    {
      key: 'batch',
      title: '报销批次',
      width: 'identity',
      minWidth: 180,
      required: true,
      getValue: (row) => `${row.batchTitle} ${row.serialNumber ?? ''}`.trim(),
      render: (row) => (
        <div className="feishu-approval-stack">
          <strong>{row.batchTitle}</strong>
          {row.serialNumber ? <small>编号：{row.serialNumber}</small> : null}
        </div>
      ),
    },
    {
      key: 'amount',
      title: '报销金额',
      width: 'amount',
      minWidth: 120,
      numeric: true,
      getValue: (row) => (row.totalAmountCents === null ? -1 : row.totalAmountCents / 100),
      render: (row) => <strong>{formatAmount(row.totalAmountCents)}</strong>,
    },
    {
      key: 'status',
      title: '审批状态',
      width: 'status',
      minWidth: 112,
      getValue: (row) => APPROVAL_STATUS[row.status].label,
      render: (row) => {
        const badge = APPROVAL_STATUS[row.status]
        return (
          <div className="feishu-approval-status-detail">
            <StatusBadge indicator="icon" tone={badge.tone}>{badge.label}</StatusBadge>
            {row.status === 'returned' && row.returnReason ? <small>退回意见：{row.returnReason}</small> : null}
          </div>
        )
      },
    },
    {
      key: 'archiveStatus',
      title: '附件留存',
      width: 'status',
      minWidth: 112,
      getValue: (row) => ARCHIVE_STATUS[row.archiveStatus].label,
      render: (row) => {
        const badge = ARCHIVE_STATUS[row.archiveStatus]
        return <StatusBadge indicator="icon" tone={badge.tone}>{badge.label}</StatusBadge>
      },
    },
    {
      key: 'invoiceCount',
      title: '发票',
      width: 'quantity',
      minWidth: 96,
      render: (row) => (row.invoiceCount === null || row.invoiceCount === undefined ? '待补充' : `${row.invoiceCount} 张`),
    },
    {
      key: 'submittedAt',
      title: '提交时间',
      width: 'date',
      minWidth: 152,
      render: (row) => formatDisplayDateTime(row.submittedAt),
    },
    {
      key: 'actions',
      title: '操作',
      titleContent: <span className="sr-only">操作</span>,
      width: 'wide-actions',
      minWidth: hasRevisableSubmission ? 384 : 276,
      sortable: false,
      filterable: false,
      groupable: false,
      render: (row) => (
        <TableActions>
          {row.archiveStatus === 'retained' ? (
            <TextAction
              disabled={Boolean(printingId) || Boolean(openingId)}
              icon={<Printer size={14} />}
              onClick={() => openPrintConfirm(row.id)}
            >
              {printingId === row.id ? '正在生成 PDF…' : '一键打印'}
            </TextAction>
          ) : (
            <span className="history-row-pruned-note">附件已清理</span>
          )}
          <TextAction
            disabled={Boolean(openingId)}
            icon={<ExternalLink size={14} />}
            onClick={() => void openDetail(row.id)}
          >
            查看详情/附件
          </TextAction>
          {row.status === 'returned' && row.canRevise && onReviseApproval ? (
            <TextAction
              disabled={Boolean(openingId)}
              icon={<FilePenLine size={14} />}
              onClick={() => void onReviseApproval(row)}
            >
              {openingId === row.id ? '正在创建修订草稿' : '修改后重新提交'}
            </TextAction>
          ) : null}
        </TableActions>
      ),
    },
  ], [hasRevisableSubmission, onReviseApproval, openDetail, openPrintConfirm, openingId, printingId])

  const allWarnings = useMemo(() => {
    const merged = [...(detail?.printWarnings ?? []), ...runtimeWarnings]
    return [...new Set(merged)]
  }, [detail?.printWarnings, runtimeWarnings])

  const selectedSummary = detail?.submission ?? submissions.find((entry) => entry.id === selectedId) ?? null

  return (
    <div className="stack">
      <Panel
        title="报销历史"
        actions={
          <Button disabled={loading || refreshing} icon={<RefreshCw size={15} />} onClick={() => void loadList({ refresh: true })}>
            刷新审批状态
          </Button>
        }
      >
        <TableToolbar
          label="筛选报销历史"
          onReset={hasFilters ? resetFilters : undefined}
          summary={`共 ${filteredSubmissions.length} 笔`}
        >
          <SearchField
            ariaLabel="搜索报销历史"
            onValueChange={setSearchQuery}
            placeholder="搜索批次名称或申请编号"
            value={searchQuery}
          />
          <ChoiceSelectControl
            allLabel="全部审批状态"
            label="审批状态"
            onSelectedValuesChange={(values) => setStatusFilter(values[0] ?? '')}
            options={Object.entries(APPROVAL_STATUS).map(([value, item]) => ({ value, label: item.label }))}
            selectedValues={statusFilter ? [statusFilter] : []}
            sortOptions={false}
          />
          <ChoiceSelectControl
            allLabel="全部留存状态"
            label="附件留存"
            onSelectedValuesChange={(values) => setArchiveFilter(values[0] ?? '')}
            options={Object.entries(ARCHIVE_STATUS).map(([value, item]) => ({ value, label: item.label }))}
            selectedValues={archiveFilter ? [archiveFilter] : []}
            sortOptions={false}
          />
        </TableToolbar>

        {refreshWarning ? (
          <div className="history-drawer-warnings" role="status">
            <div className="history-drawer-warning-item">
              <AlertTriangle aria-hidden="true" size={15} />
              <span>{refreshWarning}</span>
            </div>
          </div>
        ) : null}

        {!selectedId && runtimeWarnings.length ? (
          <div className="history-drawer-warnings" role="status">
            {runtimeWarnings.map((warning) => (
              <div className="history-drawer-warning-item" key={warning}>
                <AlertTriangle aria-hidden="true" size={15} />
                <span>{warning}</span>
              </div>
            ))}
          </div>
        ) : null}

        {!selectedId && printError ? (
          <ErrorState
            action={<Button onClick={() => setPrintError('')}>关闭</Button>}
            message={printError}
          />
        ) : null}

        {loading ? (
          <LoadingState motif="sync" message="正在加载报销历史…" />
        ) : error ? (
          <ErrorState action={<Button onClick={() => void loadList()}>重试</Button>} message={error} />
        ) : filteredSubmissions.length ? (
          <DataTable
            columns={columns}
            emptyAction={hasFilters ? <TextAction onClick={resetFilters}>清除筛选</TextAction> : undefined}
            emptyTitle="暂无匹配的报销历史"
            rowKey={(row) => row.id}
            rows={filteredSubmissions}
            stickyFirstColumn
            tableId="expenses.history"
            viewMode="full"
            viewportClassName="table-wrap"
          />
        ) : (
          <EmptyState message={hasFilters ? '没有符合当前筛选条件的报销记录' : '暂无已提交的报销历史'} />
        )}
      </Panel>

      <Drawer
        mobilePlacement="bottom"
        onClose={() => {
          setSelectedId(null)
          setDetail(null)
          closePrintConfirm()
        }}
        open={Boolean(selectedId)}
        title={selectedSummary ? `${selectedSummary.batchTitle} · 归档与打印` : '报销历史详情'}
        width={640}
      >
        {detailLoading ? (
          <LoadingState motif="document" message="正在读取报销详情与附件清单…" />
        ) : detailError ? (
          <ErrorState action={selectedId ? <Button onClick={() => void openDetail(selectedId)}>重试</Button> : undefined} message={detailError} />
        ) : detail ? (
          <ScrollArea className="history-drawer-scroll" viewportClassName="history-drawer-viewport">
            <div className="history-drawer-body">
              <header className="history-drawer-meta">
                <div>
                  <strong>{detail.submission.batchTitle}</strong>
                  <div className="history-drawer-meta__sub">
                    {detail.submission.serialNumber ? <span>申请编号：{detail.submission.serialNumber}</span> : null}
                    <span>提交时间：{formatDisplayDateTime(detail.submission.submittedAt)}</span>
                  </div>
                </div>
                <div className="history-drawer-meta__right">
                  <strong className="history-drawer-meta__amount">{formatAmount(detail.submission.totalAmountCents)}</strong>
                  <div className="history-drawer-meta__badges">
                    <StatusBadge indicator="icon" tone={APPROVAL_STATUS[detail.submission.status].tone}>
                      {APPROVAL_STATUS[detail.submission.status].label}
                    </StatusBadge>
                    <StatusBadge indicator="icon" tone={ARCHIVE_STATUS[detail.submission.archiveStatus].tone}>
                      {ARCHIVE_STATUS[detail.submission.archiveStatus].label}
                    </StatusBadge>
                  </div>
                </div>
              </header>

              {detail.submission.status === 'returned' && detail.submission.returnReason ? (
                <div className="workbench-revision-banner" role="status">
                  <strong>退回意见</strong>
                  <small>{detail.submission.returnReason}</small>
                </div>
              ) : null}

              {allWarnings.length ? (
                <div className="history-drawer-warnings" role="status">
                  {allWarnings.map((warning) => (
                    <div className="history-drawer-warning-item" key={warning}>
                      <AlertTriangle aria-hidden="true" size={15} />
                      <span>{warning}</span>
                    </div>
                  ))}
                </div>
              ) : null}

              {printError ? (
                <ErrorState
                  action={
                    <Button onClick={() => void executeMergedPrint(lastPrintMode, detail.submission.id)}>
                      {lastPrintMode === 'download' ? '重试下载 PDF' : '重试打开 PDF'}
                    </Button>
                  }
                  message={printError}
                />
              ) : null}

              <section className="history-drawer-print-bar">
                <Checkbox
                  checked={includeApprovalForm}
                  onCheckedChange={(next) => setIncludeApprovalForm(Boolean(next))}
                >
                  包含飞书《费用报销审批单》（拼在最前面）
                </Checkbox>
                <div className="history-drawer-print-actions">
                  {detail.submission.status === 'returned' && detail.submission.canRevise && onReviseApproval ? (
                    <Button
                      disabled={Boolean(openingId)}
                      icon={<FilePenLine size={15} />}
                      onClick={() => void onReviseApproval(detail.submission)}
                      variant="primary"
                    >
                      {openingId === detail.submission.id ? '正在创建修订草稿' : '修改后重新提交'}
                    </Button>
                  ) : null}
                  <Button
                    disabled={Boolean(printingId) || (detail.submission.archiveStatus === 'pruned' && !includeApprovalForm)}
                    icon={<Printer size={15} />}
                    loading={printingId === detail.submission.id}
                    onClick={() => openPrintConfirm(detail.submission.id)}
                    variant={detail.submission.status === 'returned' && detail.submission.canRevise && onReviseApproval ? undefined : 'primary'}
                  >
                    {printingId === detail.submission.id ? '正在生成完整 PDF…' : '一键打印全部'}
                  </Button>
                  <Button
                    disabled={Boolean(printingId) || (detail.submission.archiveStatus === 'pruned' && !includeApprovalForm)}
                    icon={<ExternalLink size={14} />}
                    onClick={() => void executeMergedPrint('open', detail.submission.id)}
                  >
                    新标签页打开 PDF
                  </Button>
                  <Button
                    disabled={Boolean(printingId) || (detail.submission.archiveStatus === 'pruned' && !includeApprovalForm)}
                    icon={<Download size={14} />}
                    onClick={() => void executeMergedPrint('download', detail.submission.id)}
                  >
                    下载完整 PDF
                  </Button>
                </div>
              </section>

              <section className="history-drawer-section">
                <h3>一键合并打印顺序（共 {detail.printableFiles.filter((f) => includeApprovalForm || f.category !== 'approval_form').length} 项）</h3>
                <ul className="history-file-list">
                  {detail.printableFiles
                    .filter((f) => includeApprovalForm || f.category !== 'approval_form')
                    .map((file, index) => (
                      <li className="history-file-row" key={`${file.category}:${file.id}`}>
                        <div className="history-file-row__info">
                          <span className="history-file-row__order">{index + 1}</span>
                          {file.mediaType.includes('spreadsheet') ? <FileSpreadsheet size={15} /> : <FileText size={15} />}
                          <div>
                            <strong>{file.filename}</strong>
                            <small>
                              {file.category === 'approval_form'
                                ? '实时拉取飞书审批流并绘制 A4 审批单'
                                : file.mediaType.includes('spreadsheet')
                                  ? `自动适配一页宽与横/竖版并入打印流 · ${formatBytes(file.sizeBytes)}`
                                  : file.role === 'merged_pdf'
                                    ? `已含全部发票及单张发票 PDF/图片附件 · ${formatBytes(file.sizeBytes)}`
                                    : formatBytes(file.sizeBytes)}
                            </small>
                          </div>
                        </div>
                        <div className="history-file-row__actions">
                          {file.previewPath ? (
                            <a
                              className="history-file-link"
                              href={historyFileUrl(file.previewPath)}
                              rel="noreferrer"
                              target="_blank"
                            >
                              预览
                            </a>
                          ) : null}
                          <TextAction
                            disabled={Boolean(downloadingFileKey)}
                            icon={<Download size={13} />}
                            onClick={() => void handleDownloadSingleFile(file)}
                          >
                            下载
                          </TextAction>
                        </div>
                      </li>
                    ))}
                </ul>
              </section>

              {detail.standaloneFiles.length ? (
                <section className="history-drawer-section">
                  <h3>需单独下载的附件（共 {detail.standaloneFiles.length} 个）</h3>
                  <ul className="history-file-list">
                    {detail.standaloneFiles.map((file) => (
                      <li className="history-file-row history-file-row--standalone" key={`${file.category}:${file.id}`}>
                        <div className="history-file-row__info">
                          <FileText size={15} />
                          <div>
                            <strong>{file.filename}</strong>
                            <small>{file.standaloneReason || '该文件暂不支持合并打印，请单独下载'}</small>
                          </div>
                        </div>
                        <div className="history-file-row__actions">
                          {file.available ? (
                            <Button
                              disabled={Boolean(downloadingFileKey)}
                              icon={<Download size={14} />}
                              onClick={() => void handleDownloadSingleFile(file)}
                            >
                              下载
                            </Button>
                          ) : (
                            <span className="muted">物理文件已清理</span>
                          )}
                        </div>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}

              <section className="history-drawer-section">
                <h3>发票明细（共 {detail.invoices.length} 张）</h3>
                {detail.invoices.length ? (
                  <ul className="history-invoice-list">
                    {detail.invoices.map((inv, idx) => {
                      const fileEntry = detail.invoiceFiles.find((f) => f.id === inv.id)
                      return (
                        <li className="history-invoice-row" key={inv.id}>
                          <div className="history-invoice-row__main">
                            <strong>{idx + 1}. {inv.filename}</strong>
                            <small>
                              {[
                                inv.category || '未分类',
                                inv.invoiceType,
                                inv.invoiceDate || '日期未识别',
                                inv.note ? `备注：${inv.note}` : '',
                              ].filter(Boolean).join(' · ')}
                            </small>
                          </div>
                          <div className="history-invoice-row__meta">
                            <div className="history-invoice-row__amounts">
                              <strong>{formatNullableAmountCents(inv.amountCents)}</strong>
                              {inv.invoiceType === '增值税专用发票' ? (
                                <small>税额：{formatNullableAmountCents(inv.taxAmountCents)}</small>
                              ) : null}
                            </div>
                            {fileEntry?.available ? (
                              <TextAction
                                disabled={Boolean(downloadingFileKey)}
                                icon={<Download size={13} />}
                                onClick={() => void handleDownloadSingleFile(fileEntry)}
                              >
                                下载原件
                              </TextAction>
                            ) : null}
                          </div>
                        </li>
                      )
                    })}
                  </ul>
                ) : (
                  <EmptyState message="暂无发票明细记录" />
                )}
              </section>
            </div>
          </ScrollArea>
        ) : null}
      </Drawer>

      <Modal
        open={Boolean(printTargetId)}
        onClose={closePrintConfirm}
        title="打印前排版检查提醒"
      >
        <p className="history-print-confirm-text">
          即将生成<strong>标准 A4 完整 PDF</strong>（包含所选审批单、明细表格与可合并凭证附件）。建议在独立 PDF 标签页打开预览，或下载后在系统「预览」/ PDF 阅读器中以 A4 纸张打印。
        </p>
        <ul className="history-print-confirm-list">
          <li>合并文件为<strong>纯标准 A4 规格</strong>（横/竖版自动匹配），请在独立 PDF 页面或系统「预览」中确认纸张设为 <strong>A4</strong> 后打印，避免浏览器默认 Letter 裁切右侧内容；</li>
          <li>请重点检查页面中<strong>是否存在多余空白页</strong>，并确认横/纵向方向正常；</li>
          <li>请确认<strong>总页数与各类附件是否有漏页</strong>后再正式打印。</li>
        </ul>
        {printConfirmDetailLoading ? (
          <p className="history-print-confirm-note">正在核对是否存在不会合并的附件…</p>
        ) : printConfirmDetail?.standaloneFiles.length ? (
          <div className="history-print-unmerged-box" role="alert">
            <div className="history-drawer-warning-item">
              <AlertTriangle aria-hidden="true" size={15} />
              <strong>以下 {printConfirmDetail.standaloneFiles.length} 个文件不会拼入完整 PDF，请打印后前往详情单独下载：</strong>
            </div>
            <ul>
              {printConfirmDetail.standaloneFiles.map((file) => (
                <li key={`${file.category}:${file.id}`}>
                  <strong>{file.filename}</strong>
                  {file.standaloneReason ? `（${file.standaloneReason}）` : null}
                </li>
              ))}
            </ul>
          </div>
        ) : printConfirmDetailError ? (
          <p className="history-print-confirm-note">
            {printConfirmDetailError}；若包含 Word 或不支持转换的表格附件，请打开「查看详情/附件」单独下载。
          </p>
        ) : null}
        <ModalActions align="end">
          <Button
            disabled={printConfirmDetailLoading || Boolean(printingId)}
            icon={<ExternalLink size={14} />}
            onClick={() => void executeMergedPrint('open', printTargetId ?? undefined)}
            variant="primary"
          >
            新标签页打开 PDF
          </Button>
          <Button
            disabled={printConfirmDetailLoading || Boolean(printingId)}
            icon={<Download size={14} />}
            onClick={() => void executeMergedPrint('download', printTargetId ?? undefined)}
          >
            下载完整 PDF
          </Button>
          <Button onClick={closePrintConfirm}>取消</Button>
        </ModalActions>
      </Modal>
    </div>
  )
}
