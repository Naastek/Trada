import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Eye, RefreshCw, RotateCcw, Undo2 } from 'lucide-react'
import { isReadOnlyPreviewActive } from '@trada/shared/browserTransport'
import { Button, CopyButton, SegmentedControl, TextAction } from '@trada/ui/controls'
import { SearchField } from '@trada/ui/form'
import { TableActions } from '@trada/ui/layout'
import { SandboxEntryButton } from '../../../../integrations/tradeLineage'
import { ErrorState, LoadingState, MicroStatus } from '@trada/ui/states'
import { Page, Panel, useConfirmDialog } from '@trada/ui/surfaces'
import { DataTable, TableToolbar, type DataTableColumn } from '@trada/ui/table'
import { api, ApiError, toast } from '../api'
import { getContractsCache, getDispatchesCache, pactaBusinessExpensesCache, pactaInvoiceSubmissionsCache } from '../dataCache'
import type {
  PactaActor,
  PactaBusinessExpenseView,
  PactaContractSummary,
  PactaDispatchBatch,
  PactaInvoiceSubmission,
  PactaInvoiceSubmissionStatus,
} from '../types'
import { formatPactaDateTime } from '../utils/format'
import {
  buildInvoiceLinkOptions,
  canSubmitInvoices,
  formatInvoiceFileByteSize,
  INVOICE_SUBMISSION_KIND_LABELS,
  INVOICE_SUBMISSION_STATUS_META,
} from '../utils/invoiceSubmission'
import { InvoiceBatchWorkspace } from './InvoiceBatchWorkspace'
import { InvoiceSubmissionModal, type InvoiceSubmissionModalRequest } from './InvoiceSubmissionModal'

type StatusFilter = 'all' | PactaInvoiceSubmissionStatus

export function InvoiceSubmissionsPage({
  actor,
  refreshKey = 0,
  onSubmissionsChanged,
}: {
  actor: PactaActor | null
  refreshKey?: number
  onSubmissionsChanged?: (submissions: PactaInvoiceSubmission[]) => void
}) {
  const readOnlyPreview = isReadOnlyPreviewActive()
  const hasSubmitPermission = canSubmitInvoices(actor)
  const { confirm, confirmDialog } = useConfirmDialog()

  const cachedSubmissions = pactaInvoiceSubmissionsCache.read()?.submissions
  const [submissions, setSubmissions] = useState<PactaInvoiceSubmission[]>(() => cachedSubmissions ?? [])
  const [contracts, setContracts] = useState<PactaContractSummary[]>(
    () => getContractsCache('all', 'active').read()?.contracts ?? [],
  )
  const [batches, setBatches] = useState<PactaDispatchBatch[]>(
    () => getDispatchesCache('all').read()?.batches ?? [],
  )
  const [expenses, setExpenses] = useState<PactaBusinessExpenseView[]>(
    () => pactaBusinessExpensesCache.read()?.items ?? [],
  )
  const [loading, setLoading] = useState(() => !cachedSubmissions)
  const [error, setError] = useState('')
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all')
  const [query, setQuery] = useState('')
  const [resubmitModal, setResubmitModal] = useState<InvoiceSubmissionModalRequest | null>(null)
  const [busyId, setBusyId] = useState<string | null>(null)

  const authUserId = actor?.authUserId
  const onSubmissionsChangedRef = useRef(onSubmissionsChanged)
  useEffect(() => {
    onSubmissionsChangedRef.current = onSubmissionsChanged
  }, [onSubmissionsChanged])

  const loadAll = useCallback(
    async (options?: { background?: boolean }) => {
      const background = Boolean(options?.background && pactaInvoiceSubmissionsCache.read())
      if (!background) {
        setLoading(true)
        setError('')
      }
      try {
        const [subRes, contractRes, dispatchRes, expenseRes] = await Promise.all([
          api.listInvoiceSubmissions(),
          api.listContracts({ kind: 'all', status: 'active' }).catch(() => null),
          api.listDispatches({ stage: 'all' }).catch(() => null),
          typeof api.listBusinessExpenses === 'function' ? api.listBusinessExpenses().catch(() => null) : Promise.resolve(null),
        ])
        pactaInvoiceSubmissionsCache.write(subRes, authUserId)
        setSubmissions(subRes.submissions)
        onSubmissionsChangedRef.current?.(subRes.submissions)
        if (contractRes) {
          getContractsCache('all', 'active').write(contractRes, authUserId)
          setContracts(contractRes.contracts)
        }
        if (dispatchRes) {
          getDispatchesCache('all').write(dispatchRes, authUserId)
          setBatches(dispatchRes.batches)
        }
        if (expenseRes) {
          pactaBusinessExpensesCache.write(expenseRes, authUserId)
          setExpenses(expenseRes.items)
        }
      } catch (cause) {
        if (!background) {
          setError(cause instanceof ApiError ? cause.message : '加载发票投递记录失败')
        }
      } finally {
        if (!background) setLoading(false)
      }
    },
    [authUserId],
  )

  useEffect(() => {
    void loadAll({ background: Boolean(pactaInvoiceSubmissionsCache.read()) })
  }, [loadAll, refreshKey])

  const optionByKey = useMemo(() => {
    const opts = buildInvoiceLinkOptions(contracts, batches, expenses)
    return new Map(opts.map((o) => [o.key, o]))
  }, [contracts, batches, expenses])

  const filteredSubmissions = useMemo(() => {
    const q = query.trim().toLowerCase()
    return submissions.filter((item) => {
      if (statusFilter !== 'all' && item.status !== statusFilter) return false
      if (!q) return true
      const invNo = item.previewRecognition?.invoiceNumber.value ?? ''
      const seller = item.previewRecognition?.sellerName.value ?? ''
      const buyer = item.previewRecognition?.buyerName.value ?? ''
      const linkCodes = item.links
        .map((l) => optionByKey.get(`${l.linkKind}:${l.targetId}`)?.code ?? l.targetId)
        .join(' ')
      return `${item.code} ${item.fileName} ${invNo} ${seller} ${buyer} ${item.submitterNote} ${linkCodes}`
        .toLowerCase()
        .includes(q)
    })
  }, [submissions, statusFilter, query, optionByKey])

  const handleWithdraw = async (item: PactaInvoiceSubmission) => {
    const ok = await confirm({
      title: `撤回发票投递单 · ${item.code}`,
      message: `确定撤回发票「${item.fileName}」的核验申请吗？`,
      impact: ['撤回后将从 Richer 财务待核验队列移出，之后可重新关联订单并再次提交。'],
      confirmLabel: '确认撤回',
      confirmVariant: 'danger',
    })
    if (!ok) return
    setBusyId(item.id)
    try {
      await api.withdrawInvoiceSubmission(item.id)
      toast(`已撤回投递单 ${item.code}`)
      await loadAll()
    } catch (cause) {
      toast(cause instanceof ApiError ? cause.message : '撤回失败', 'error')
    } finally {
      setBusyId(null)
    }
  }

  return (
    <>
      <Page title="发票提交">
        <Panel title="上传并提交发票">
          <InvoiceBatchWorkspace
            actor={actor}
            contracts={contracts}
            batches={batches}
            expenses={expenses}
            onSubmitted={async () => {
              await loadAll()
            }}
          />
        </Panel>

        <Panel
          title="我提交的发票"
          hint={`仅展示本人提交记录 · 共 ${filteredSubmissions.length} 条`}
          actions={
            <>
              <SandboxEntryButton
                topic="4"
                sourceApp="pacta"
                isPlatformAdmin={Boolean(actor?.isPlatformAdmin)}
              />
              <Button icon={<RefreshCw size={14} aria-hidden="true" />} onClick={() => void loadAll()}>
                刷新
              </Button>
            </>
          }
        >
          <TableToolbar
            label="筛选我提交的发票"
            summary={`共 ${filteredSubmissions.length} 条投递记录`}
          >
            <SegmentedControl
              ariaLabel="核验状态筛选"
              value={statusFilter}
              onChange={(v) => setStatusFilter(v as StatusFilter)}
              options={[
                { value: 'all', label: '全部' },
                { value: 'pending_verification', label: '待财务核验' },
                { value: 'posted', label: '已入账' },
                { value: 'returned', label: '已退回' },
                { value: 'withdrawn', label: '已撤回' },
              ]}
            />
            <div className="pacta-toolbar-search">
              <SearchField
                ariaLabel="搜索投递单"
                value={query}
                onValueChange={setQuery}
                placeholder="搜投递单号 PI-、文件名、发票号或购销方…"
              />
            </div>
          </TableToolbar>

          {error ? (
            <ErrorState message={error} action={<Button onClick={() => void loadAll()}>重试</Button>} />
          ) : loading ? (
            <LoadingState message="正在加载我的发票投递记录…" />
          ) : (
            <DataTable<PactaInvoiceSubmission>
              tableId="pacta.invoice_submissions"
              viewMode="compact"
              ariaLabel="我提交的发票"
              rows={filteredSubmissions}
              rowKey={(item) => item.id}
              stickyFirstColumn
              emptyTitle="暂无本人发票提交记录"
              columns={[
                {
                  key: 'code',
                  title: '投递单号',
                  width: 'identity',
                  minWidth: 148,
                  required: true,
                  render: (item) => (
                    <span className="pacta-code-inline">
                      <span className="pacta-row-code">{item.code}</span>
                      <CopyButton iconOnly label={`复制投递单号 ${item.code}`} value={item.code} />
                    </span>
                  ),
                },
                {
                  key: 'kind',
                  title: '类型',
                  width: 'status',
                  minWidth: 96,
                  render: (item) => INVOICE_SUBMISSION_KIND_LABELS[item.submissionKind] ?? item.submissionKind,
                },
                {
                  key: 'file',
                  title: '发票原件',
                  width: 'wide-content',
                  minWidth: 180,
                  render: (item) => (
                    <div className="pacta-cell-stack">
                      <span className="pacta-cell-primary">{item.fileName}</span>
                      <span className="pacta-cell-secondary">{formatInvoiceFileByteSize(item.byteSize)}</span>
                    </div>
                  ),
                },
                {
                  key: 'preview',
                  title: '票面身份核对（零金额）',
                  width: 'wide-content',
                  minWidth: 230,
                  render: (item) => {
                    const p = item.previewRecognition
                    if (!p) return <span className="pacta-cell-secondary">手工核对提交</span>
                    const invNo = p.invoiceNumber.value
                    const issueDate = p.issueDate.value
                    const seller = p.sellerName.value
                    const buyer = p.buyerName.value
                    return (
                      <div className="pacta-cell-stack">
                        <span className="pacta-code-inline">
                          <span className="pacta-row-code">{invNo || '未识票号'}</span>
                          {issueDate ? <span className="pacta-cell-secondary">· {issueDate}</span> : null}
                        </span>
                        {(seller || buyer) ? (
                          <span className="pacta-cell-secondary">
                            {seller || '—'} → {buyer || '—'}
                          </span>
                        ) : null}
                      </div>
                    )
                  },
                },
                {
                  key: 'links',
                  title: '关联订单 / 合同',
                  width: 'wide-content',
                  minWidth: 170,
                  render: (item) => {
                    const codes = [
                      ...new Set(
                        item.links.map(
                          (l) => optionByKey.get(`${l.linkKind}:${l.targetId}`)?.code ?? l.targetId.slice(0, 8),
                        ),
                      ),
                    ]
                    return codes.length ? (
                      <div className="pacta-cell-stack">
                        <span>{codes.slice(0, 2).join('、')}{codes.length > 2 ? ` 等 ${codes.length} 项` : ''}</span>
                        {item.submitterNote ? (
                          <span className="pacta-cell-secondary">{item.submitterNote}</span>
                        ) : null}
                      </div>
                    ) : (
                      '—'
                    )
                  },
                },
                {
                  key: 'status',
                  title: '核验状态',
                  width: 'status',
                  minWidth: 116,
                  render: (item) => {
                    const meta = INVOICE_SUBMISSION_STATUS_META[item.status]
                    return <MicroStatus tone={meta.tone}>{meta.label}</MicroStatus>
                  },
                },
                {
                  key: 'returnReason',
                  title: '退回原因',
                  width: 'content',
                  minWidth: 168,
                  render: (item) =>
                    item.returnReasonLabel ? (
                      <MicroStatus tone="danger">{item.returnReasonLabel}</MicroStatus>
                    ) : (
                      <span className="pacta-cell-secondary">—</span>
                    ),
                },
                {
                  key: 'createdAt',
                  title: '提交时间',
                  width: 'date',
                  minWidth: 148,
                  render: (item) => formatPactaDateTime(item.createdAt),
                },
                {
                  key: 'actions',
                  title: '操作',
                  width: 'actions',
                  minWidth: 168,
                  align: 'right',
                  resizable: false,
                  render: (item) => (
                    <TableActions>
                      <TextAction
                        icon={<Eye size={13} aria-hidden="true" />}
                        onClick={() =>
                          window.open(api.invoiceSubmissionFileUrl(item.id), '_blank', 'noopener,noreferrer')
                        }
                      >
                        预览
                      </TextAction>
                      {item.status === 'pending_verification' ? (
                        <TextAction
                          danger
                          icon={<Undo2 size={13} aria-hidden="true" />}
                          disabled={readOnlyPreview || !hasSubmitPermission || busyId === item.id}
                          onClick={() => void handleWithdraw(item)}
                        >
                          撤回
                        </TextAction>
                      ) : null}
                      {item.status === 'returned' || item.status === 'withdrawn' ? (
                        <TextAction
                          icon={<RotateCcw size={13} aria-hidden="true" />}
                          disabled={readOnlyPreview || !hasSubmitPermission || busyId === item.id}
                          onClick={() =>
                            setResubmitModal({
                              mode: 'resubmit',
                              title: `重新提交发票 · ${item.code}`,
                              resubmitTarget: item,
                            })
                          }
                        >
                          重新提交
                        </TextAction>
                      ) : null}
                    </TableActions>
                  ),
                },
              ] satisfies DataTableColumn<PactaInvoiceSubmission>[]}
            />
          )}
        </Panel>
      </Page>

      <InvoiceSubmissionModal
        request={resubmitModal}
        actor={actor}
        contracts={contracts}
        batches={batches}
        expenses={expenses}
        onClose={() => setResubmitModal(null)}
        onSubmitted={async () => {
          await loadAll()
        }}
      />

      {confirmDialog}
    </>
  )
}
