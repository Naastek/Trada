import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, Download, ExternalLink, FileSpreadsheet, FileText, Printer, RefreshCw } from 'lucide-react'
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
  type HistorySubmitterOption,
} from '../api/client'
import { requestErrorMessage } from '../errorMessage'
import { formatDisplayDateTime } from '../formatDisplayDateTime'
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

export function ReimbursementHistoryPage({
  isPlatformAdmin = false,
  initialSubmissionId = null,
  onInitialSubmissionHandled,
}: {
  authUserId?: string | null
  isPlatformAdmin?: boolean
  initialSubmissionId?: string | null
  onInitialSubmissionHandled?: () => void
}) {
  const [submissions, setSubmissions] = useState<HistorySubmissionSummary[]>([])
  const [submitters, setSubmitters] = useState<HistorySubmitterOption[]>([])
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState('')

  const [searchQuery, setSearchQuery] = useState('')
  const [ownerFilter, setOwnerFilter] = useState('')
  const [statusFilter, setStatusFilter] = useState('')
  const [archiveFilter, setArchiveFilter] = useState('')

  const [selectedId, setSelectedId] = useState<string | null>(null)
  const [detail, setDetail] = useState<HistorySubmissionDetail | null>(null)
  const [detailLoading, setDetailLoading] = useState(false)
  const [detailError, setDetailError] = useState('')

  const [includeApprovalForm, setIncludeApprovalForm] = useState(true)
  const [printConfirmOpen, setPrintConfirmOpen] = useState(false)
  const [printing, setPrinting] = useState(false)
  const [printError, setPrintError] = useState('')
  const [runtimeWarnings, setRuntimeWarnings] = useState<string[]>([])
  const [downloadingFileKey, setDownloadingFileKey] = useState<string | null>(null)

  const printFrameRef = useRef<HTMLIFrameElement | null>(null)
  const printBlobUrlRef = useRef<string | null>(null)

  const revokePrintBlobUrl = useCallback(() => {
    if (printBlobUrlRef.current) {
      URL.revokeObjectURL(printBlobUrlRef.current)
      printBlobUrlRef.current = null
    }
  }, [])

  useEffect(() => () => revokePrintBlobUrl(), [revokePrintBlobUrl])

  const loadList = useCallback(async (opts: { refresh?: boolean; ownerAuthUserId?: string } = {}) => {
    if (opts.refresh) setRefreshing(true)
    else setLoading(true)
    setError('')
    try {
      const payload = await fetchSubmissionHistory({
        ownerAuthUserId: opts.ownerAuthUserId ?? (ownerFilter || undefined),
        refresh: opts.refresh,
      })
      setSubmissions(payload.submissions)
      if (payload.submitters) setSubmitters(payload.submitters)
    } catch (cause) {
      setError(requestErrorMessage(cause, '报销历史加载失败'))
    } finally {
      setLoading(false)
      setRefreshing(false)
    }
  }, [ownerFilter])

  useEffect(() => {
    void loadList({ ownerAuthUserId: ownerFilter || undefined })
  }, [loadList, ownerFilter])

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
          entry.submittedBy.displayName,
          entry.submittedBy.username,
        ].join(' ').toLowerCase()
        if (!haystack.includes(query)) return false
      }
      return true
    })
  }, [archiveFilter, searchQuery, statusFilter, submissions])

  const hasFilters = Boolean(searchQuery.trim() || ownerFilter || statusFilter || archiveFilter)
  const resetFilters = () => {
    setSearchQuery('')
    setOwnerFilter('')
    setStatusFilter('')
    setArchiveFilter('')
  }

  const executeMergedPrint = async (mode: 'print' | 'download' | 'open') => {
    if (!selectedId || printing) return
    setPrintConfirmOpen(false)
    setPrinting(true)
    setPrintError('')
    setRuntimeWarnings([])
    try {
      const result = await fetchHistoryPrintPdf(selectedId, { includeApprovalForm })
      setRuntimeWarnings(result.warnings)
      if (mode === 'download') {
        triggerBlobDownload(result.blob, result.filename)
        return
      }
      revokePrintBlobUrl()
      const url = URL.createObjectURL(result.blob)
      printBlobUrlRef.current = url
      if (mode === 'open') {
        window.open(url, '_blank', 'noopener,noreferrer')
        return
      }
      const frame = printFrameRef.current
      if (!frame) {
        triggerBlobDownload(result.blob, result.filename)
        return
      }
      frame.onload = () => {
        try {
          frame.contentWindow?.focus()
          frame.contentWindow?.print()
        } catch {
          triggerBlobDownload(result.blob, result.filename)
        }
      }
      frame.src = url
    } catch (cause) {
      setPrintError(requestErrorMessage(cause, '合成打印 PDF 失败，请重试或取消勾选飞书审批单后打印附件。'))
    } finally {
      setPrinting(false)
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

  const columns = useMemo<DataTableColumn<HistorySubmissionSummary>[]>(() => [
    ...(isPlatformAdmin ? [{
      key: 'submitter',
      title: '提交人',
      width: 'identity' as const,
      getValue: (row: HistorySubmissionSummary) => `${row.submittedBy.displayName} ${row.submittedBy.username}`,
      render: (row: HistorySubmissionSummary) => (
        <div className="feishu-approval-stack">
          <strong>{row.submittedBy.displayName}</strong>
          {row.submittedBy.username ? <small>{row.submittedBy.username}</small> : null}
        </div>
      ),
    }] : []),
    {
      key: 'batch',
      title: '报销批次',
      width: 'identity',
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
      numeric: true,
      getValue: (row) => row.totalAmountCents / 100,
      render: (row) => <strong>{formatAmount(row.totalAmountCents)}</strong>,
    },
    {
      key: 'status',
      title: '审批状态',
      width: 'status',
      getValue: (row) => APPROVAL_STATUS[row.status].label,
      render: (row) => {
        const badge = APPROVAL_STATUS[row.status]
        return <StatusBadge indicator="icon" tone={badge.tone}>{badge.label}</StatusBadge>
      },
    },
    {
      key: 'archiveStatus',
      title: '附件留存',
      width: 'status',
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
      render: (row) => `${row.invoiceCount} 张`,
    },
    {
      key: 'submittedAt',
      title: '提交时间',
      width: 'date',
      render: (row) => formatDisplayDateTime(row.submittedAt),
    },
    {
      key: 'actions',
      title: '操作',
      titleContent: <span className="sr-only">操作</span>,
      width: 'actions',
      render: (row) => (
        <TableActions>
          <TextAction icon={<Printer size={14} />} onClick={() => void openDetail(row.id)}>
            详情与打印
          </TextAction>
        </TableActions>
      ),
    },
  ], [isPlatformAdmin, openDetail])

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
            刷新记录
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
          {isPlatformAdmin && submitters.length > 0 ? (
            <ChoiceSelectControl
              allLabel="全部成员"
              label="提交人"
              onSelectedValuesChange={(values) => setOwnerFilter(values[0] ?? '')}
              options={submitters.map((item) => ({
                value: item.authUserId,
                label: `${item.displayName}（${item.count} 笔）`,
              }))}
              selectedValues={ownerFilter ? [ownerFilter] : []}
            />
          ) : null}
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
            tableId={isPlatformAdmin ? 'expenses.history_admin' : 'expenses.history_own'}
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
          setPrintConfirmOpen(false)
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
                    <span>提交人：{detail.submission.submittedBy.displayName}</span>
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
                    <Button onClick={() => void executeMergedPrint('print')}>重试打印</Button>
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
                  <Button
                    disabled={printing || (detail.submission.archiveStatus === 'pruned' && !includeApprovalForm)}
                    icon={<Printer size={15} />}
                    loading={printing}
                    onClick={() => setPrintConfirmOpen(true)}
                    variant="primary"
                  >
                    {printing ? '正在合成打印文件…' : '一键打印全部'}
                  </Button>
                  <Button
                    disabled={printing || (detail.submission.archiveStatus === 'pruned' && !includeApprovalForm)}
                    icon={<Download size={14} />}
                    onClick={() => void executeMergedPrint('download')}
                  >
                    下载合并 PDF
                  </Button>
                  <Button
                    disabled={printing || (detail.submission.archiveStatus === 'pruned' && !includeApprovalForm)}
                    icon={<ExternalLink size={14} />}
                    onClick={() => void executeMergedPrint('open')}
                  >
                    新标签页打开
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
        open={printConfirmOpen}
        onClose={() => setPrintConfirmOpen(false)}
        title="打印前排版检查提醒"
      >
        <p className="history-print-confirm-text">
          即将在系统打印预览中打开合并后的完整 PDF（包含所选审批单、明细表格与全部凭证附件）。
        </p>
        <ul className="history-print-confirm-list">
          <li>请重点检查预览页面中<strong>是否存在多余空白页</strong>；</li>
          <li>请核对表格与凭证的<strong>纸张方向（横/纵向）及缩放比例是否正常</strong>；</li>
          <li>请确认<strong>总页数与各类附件是否有漏页</strong>后再正式打印。</li>
        </ul>
        <ModalActions align="end">
          <Button onClick={() => void executeMergedPrint('print')} variant="primary">
            确认并打印
          </Button>
          <Button onClick={() => setPrintConfirmOpen(false)}>取消</Button>
        </ModalActions>
      </Modal>

      <iframe
        aria-hidden="true"
        className="history-print-iframe"
        ref={printFrameRef}
        title="报销合并打印预览"
      />
    </div>
  )
}
