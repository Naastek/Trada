import { useDeferredValue, useEffect, useMemo, useState } from 'react'
import { ChoiceSelectControl } from '@trada/ui/choiceSelect'
import { Button, CopyButton, SegmentedControl, TextAction } from '@trada/ui/controls'
import { Field, FormGrid, SearchField, SelectField, TextAreaField } from '@trada/ui/form'
import { RowActions, Stack } from '@trada/ui/layout'
import { EmptyState } from '@trada/ui/states'
import { Drawer, Modal, ModalActions, Panel } from '@trada/ui/surfaces'
import { DataTable, TableToolbar, TruncatedCell, type DataTableColumn } from '@trada/ui/table'
import type { Bootstrap, Currency } from '../../api'
import {
  arApApi,
  INVOICE_KIND_LABELS,
  INVOICE_RETURN_REASON_LABELS,
  type ArApInvoice,
  type ArApStatement,
  type PactaInvoiceSubmission,
  type SourceLedgerRow,
} from '../../arApApi'
import { Status } from '../../components/WorkspacePrimitives'
import type { LineageAnchorTarget } from '../../lineageApi'
import { notify } from '../../toast'
import { errorMessage, formatBusinessDate } from '../../workspaceModel'
import {
  contractDisplay,
  directionLabel,
  formatMoneyStrict,
  formatSubmissionLinkSummary,
  INVOICE_STATUS_META,
  ownEntityDisplay,
  partyDisplay,
  shanghaiToday,
  SOURCE_CHANNEL_LABELS,
  SOURCE_TYPE_LABELS,
  SUBMISSION_KIND_LABELS,
  SUBMISSION_STATUS_META,
  toCents,
} from './arApHelpers'
import { ArApInvoiceDrawer, type InvoiceDrawerSeed } from './ArApInvoiceDrawer'

export type InvoiceSubFilter = 'all' | 'queue' | 'receivable' | 'payable' | 'opening'

export function ArApInvoicesTab({
  boot,
  invoices,
  submissions,
  statements,
  sources,
  canManage,
  subFilter,
  onSubFilterChange,
  drawerOpen,
  drawerSeed,
  onOpenDrawer,
  onCloseDrawer,
  onReload,
  onGoToPaymentForInvoice,
  onOpenOpeningImport,
  onOpenLineage,
}: {
  boot: Bootstrap
  invoices: ArApInvoice[]
  submissions: PactaInvoiceSubmission[]
  statements: ArApStatement[]
  sources: SourceLedgerRow[]
  canManage: boolean
  subFilter: InvoiceSubFilter
  onSubFilterChange: (next: InvoiceSubFilter) => void
  drawerOpen: boolean
  drawerSeed: InvoiceDrawerSeed | null
  onOpenDrawer: (seed: InvoiceDrawerSeed) => void
  onCloseDrawer: () => void
  onReload: () => void
  onGoToPaymentForInvoice: (invoice: ArApInvoice) => void
  onOpenOpeningImport: () => void
  onOpenLineage?: (anchor: LineageAnchorTarget) => void
}) {
  const [statusFilter, setStatusFilter] = useState('')
  const [currencyFilter, setCurrencyFilter] = useState<Currency | ''>('')
  const [query, setQuery] = useState('')
  const deferredQuery = useDeferredValue(query.trim().toLowerCase())

  // Detail drawer state
  const [detailInvoice, setDetailInvoice] = useState<ArApInvoice | null>(null)
  const [detailPreviewUrl, setDetailPreviewUrl] = useState<string | null>(null)
  const [detailPreviewMime, setDetailPreviewMime] = useState('')

  // Void invoice modal
  const [voidModalInv, setVoidModalInv] = useState<ArApInvoice | null>(null)
  const [voidReason, setVoidReason] = useState('')
  const [voidDate, setVoidDate] = useState(() => shanghaiToday())
  const [voidError, setVoidError] = useState('')
  const [voiding, setVoiding] = useState(false)

  // Reallocate advance invoice modal
  const [reallocModalInv, setReallocModalInv] = useState<ArApInvoice | null>(null)
  const [reallocTargetKey, setReallocTargetKey] = useState('')
  const [reallocAmount, setReallocAmount] = useState('')
  const [reallocError, setReallocError] = useState('')
  const [reallocating, setReallocating] = useState(false)

  const pendingSubmissions = useMemo(
    () => submissions.filter((s) => s.status === 'pending_verification'),
    [submissions],
  )

  const openDetail = async (inv: ArApInvoice) => {
    setDetailInvoice(inv)
    setDetailPreviewUrl(null)
    setDetailPreviewMime('')
    try {
      const full = await arApApi.getInvoice(inv.id)
      setDetailInvoice(full)
    } catch {
      // keep list row fallback
    }
  }

  useEffect(() => {
    if (!detailInvoice?.folioFileId) {
      setDetailPreviewUrl(null)
      return
    }
    const controller = new AbortController()
    let objectUrl: string | null = null
    void arApApi
      .fetchInvoiceFileBlob(detailInvoice.id, controller.signal)
      .then((blob) => {
        if (controller.signal.aborted) return
        setDetailPreviewMime(blob.type)
        objectUrl = URL.createObjectURL(blob)
        setDetailPreviewUrl(objectUrl)
      })
      .catch(() => {
        if (!controller.signal.aborted) setDetailPreviewUrl(null)
      })
    return () => {
      controller.abort()
      if (objectUrl) URL.revokeObjectURL(objectUrl)
    }
  }, [detailInvoice?.folioFileId, detailInvoice?.id])

  const visibleSubmissions = useMemo(() => {
    if (subFilter !== 'queue') return []
    return submissions.filter((s) => {
      if (statusFilter && s.status !== statusFilter) return false
      if (deferredQuery) {
        const text = [
          s.code,
          s.fileName,
          s.submittedByDisplayName ?? '',
          s.submitterNote,
          formatSubmissionLinkSummary(boot, s.links),
        ]
          .join(' ')
          .toLowerCase()
        if (!text.includes(deferredQuery)) return false
      }
      return true
    })
  }, [boot, deferredQuery, statusFilter, subFilter, submissions])

  const visibleInvoices = useMemo(() => {
    if (subFilter === 'queue') return []
    return invoices.filter((inv) => {
      if (subFilter === 'receivable' && inv.direction !== 'receivable') return false
      if (subFilter === 'payable' && inv.direction !== 'payable') return false
      if (subFilter === 'opening' && inv.sourceChannel !== 'erp_opening_import') return false
      if (statusFilter && inv.status !== statusFilter) return false
      if (currencyFilter && inv.currency !== currencyFilter) return false
      if (deferredQuery) {
        const text = [
          inv.code,
          inv.invoiceNumber,
          inv.invoiceCode ?? '',
          ownEntityDisplay(boot, inv.ownEntityId),
          partyDisplay(boot, inv.partyId),
          inv.notes,
        ]
          .join(' ')
          .toLowerCase()
        if (!text.includes(deferredQuery)) return false
      }
      return true
    })
  }, [boot, currencyFilter, deferredQuery, invoices, statusFilter, subFilter])

  const handleVoidInvoice = async () => {
    if (!voidModalInv) return
    setVoidError('')
    if (!voidReason.trim()) {
      setVoidError('作废发票必须填写原因。')
      return
    }
    setVoiding(true)
    try {
      await arApApi.voidInvoice(voidModalInv.id, voidReason.trim(), voidDate || undefined)
      notify(`发票 ${voidModalInv.invoiceNumber} 已作废`, 'success')
      setVoidModalInv(null)
      onReload()
    } catch (err) {
      setVoidError(errorMessage(err))
    } finally {
      setVoiding(false)
    }
  }

  const handleReallocateAdvance = async () => {
    if (!reallocModalInv) return
    setReallocError('')
    const [sourceType, sourceId] = reallocTargetKey.split(':')
    if (!sourceType || !sourceId || !reallocAmount.trim()) {
      setReallocError('请选择下推目标源单并填写分摊金额。')
      return
    }
    setReallocating(true)
    try {
      await arApApi.reallocateAdvanceInvoice(reallocModalInv.id, [
        {
          sourceType: sourceType as SourceLedgerRow['valuation']['sourceType'],
          sourceId,
          allocatedAmount: reallocAmount.trim(),
        },
      ])
      notify(`预开票 ${reallocModalInv.invoiceNumber} 已完成下推重分摊`, 'success')
      setReallocModalInv(null)
      onReload()
    } catch (err) {
      setReallocError(errorMessage(err))
    } finally {
      setReallocating(false)
    }
  }

  return (
    <Stack>
      <Panel
        title="发票核验与台账"
        actions={
          <SegmentedControl
            ariaLabel="发票视图切换"
            value={subFilter}
            onChange={(val) => {
              setStatusFilter('')
              onSubFilterChange(val as InvoiceSubFilter)
            }}
            options={[
              { value: 'all', label: `全部发票 (${invoices.length})` },
              {
                value: 'queue',
                label: `待核验队列 (${pendingSubmissions.length})`,
              },
              {
                value: 'receivable',
                label: `销项应收 (${invoices.filter((i) => i.direction === 'receivable').length})`,
              },
              {
                value: 'payable',
                label: `进项应付 (${invoices.filter((i) => i.direction === 'payable').length})`,
              },
              {
                value: 'opening',
                label: `期初导入 (${invoices.filter((i) => i.sourceChannel === 'erp_opening_import').length})`,
              },
            ]}
          />
        }
      >
        <TableToolbar
          label="筛选发票与待核验队列"
          summary={
            subFilter === 'queue'
              ? `${visibleSubmissions.length} 条投递记录`
              : `${visibleInvoices.length} 张发票`
          }
          onReset={
            query || statusFilter || currencyFilter
              ? () => {
                  setQuery('')
                  setStatusFilter('')
                  setCurrencyFilter('')
                }
              : undefined
          }
        >
          <SearchField
            ariaLabel="搜索发票或投递单"
            placeholder="搜索发票号码、系统号、往来主体或文件名"
            value={query}
            onValueChange={setQuery}
          />
          {subFilter === 'queue' ? (
            <ChoiceSelectControl
              label="核验状态"
              allLabel="全部状态"
              options={[
                { value: 'pending_verification', label: '待财务核验' },
                { value: 'posted', label: '已入账' },
                { value: 'returned', label: '已退回' },
                { value: 'withdrawn', label: '已撤回' },
              ]}
              selectedValues={statusFilter ? [statusFilter] : []}
              onSelectedValuesChange={(values) => setStatusFilter(values[0] ?? '')}
              sortOptions={false}
            />
          ) : (
            <>
              <ChoiceSelectControl
                label="状态"
                allLabel="全部状态"
                options={[
                  { value: 'posted', label: '待核销' },
                  { value: 'partially_settled', label: '部分核销' },
                  { value: 'settled', label: '已核销结清' },
                  { value: 'voided', label: '已作废' },
                ]}
                selectedValues={statusFilter ? [statusFilter] : []}
                onSelectedValuesChange={(values) => setStatusFilter(values[0] ?? '')}
                sortOptions={false}
              />
              <ChoiceSelectControl
                label="币种"
                allLabel="全部币种"
                options={boot.currencies.map((c) => ({ value: c, label: c }))}
                selectedValues={currencyFilter ? [currencyFilter] : []}
                onSelectedValuesChange={(values) => setCurrencyFilter((values[0] as Currency) ?? '')}
                sortOptions={false}
              />
            </>
          )}
          {subFilter === 'opening' && canManage ? (
            <Button variant="secondary" onClick={onOpenOpeningImport}>
              导入历史期初 Excel
            </Button>
          ) : null}
        </TableToolbar>

        {subFilter === 'queue' ? (
          <DataTable
            ariaLabel="Pacta 业务员待核验发票队列"
            tableId="richer.arap.invoice_submissions"
            viewMode="full"
            columns={[
              {
                key: 'code',
                title: '投递单号',
                width: 'identity',
                render: (s) => s.code,
              },
              {
                key: 'kind',
                title: '票据类型',
                width: 'status',
                render: (s) => SUBMISSION_KIND_LABELS[s.submissionKind] ?? s.submissionKind,
              },
              {
                key: 'file',
                title: '附件原件 / 1B 预识别号',
                width: 'wide-content',
                minWidth: '15rem',
                render: (s) => {
                  const preview = (s.previewRecognition ?? {}) as Record<string, { value?: string | null }>
                  const invNo = typeof preview.invoiceNumber?.value === 'string' ? preview.invoiceNumber.value : null
                  return (
                    <div>
                      <TruncatedCell>{s.fileName}</TruncatedCell>
                      {invNo ? <div className="richer-cell-muted">票号预览：{invNo}</div> : null}
                    </div>
                  )
                },
              },
              {
                key: 'links',
                title: '业务员预选关联',
                width: 'wide-content',
                render: (s) => <TruncatedCell>{formatSubmissionLinkSummary(boot, s.links)}</TruncatedCell>,
              },
              {
                key: 'submitter',
                title: '提交人 / 时间',
                width: 'content',
                render: (s) => (
                  <div>
                    <div>{s.submittedByDisplayName || '业务员'}</div>
                    <div className="richer-cell-muted">{formatBusinessDate(s.createdAt)}</div>
                  </div>
                ),
              },
              {
                key: 'status',
                title: '状态',
                width: 'status',
                minWidth: '9rem',
                render: (s) => {
                  const meta = SUBMISSION_STATUS_META[s.status] ?? { label: s.status, tone: 'neutral' as const }
                  return (
                    <div>
                      <Status tone={meta.tone}>{meta.label}</Status>
                      {s.returnReasonCode ? (
                        <div className="richer-cell-muted">
                          {INVOICE_RETURN_REASON_LABELS[s.returnReasonCode] ?? s.returnReasonCode}
                        </div>
                      ) : null}
                    </div>
                  )
                },
              },
              {
                key: 'actions',
                title: '操作',
                width: 'actions',
                resizable: false,
                render: (s) => (
                  <RowActions>
                    {canManage && s.status === 'pending_verification' ? (
                      <TextAction onClick={() => onOpenDrawer({ submission: s })}>
                        核验入账
                      </TextAction>
                    ) : (
                      <span className="richer-cell-muted">已处理</span>
                    )}
                  </RowActions>
                ),
              },
            ] satisfies DataTableColumn<PactaInvoiceSubmission>[]}
            emptyTitle="暂无待核验发票投递"
            emptyMessage="Pacta 业务员提交销售/采购/运费发票后，会实时进入本队列等待财务核验。"
            rowKey={(s) => s.id}
            rows={visibleSubmissions}
            stickyFirstColumn
            tableClassName="richer-table"
            viewportClassName="richer-table-scroll"
          />
        ) : (
          <DataTable
            ariaLabel="发票台账列表"
            tableId="richer.arap.invoices"
            viewMode="full"
            columns={[
              {
                key: 'code',
                title: '系统编号 / 类型',
                width: 'identity',
                minWidth: '10.5rem',
                render: (inv) => (
                  <div>
                    <TextAction onClick={() => void openDetail(inv)}>{inv.code}</TextAction>
                    <div className="richer-cell-muted">
                      {directionLabel(inv.direction)}
                      {inv.invoiceNature === 'red_credit' ? ' · 红字冲销' : ''}
                    </div>
                  </div>
                ),
              },
              {
                key: 'invoiceNumber',
                title: '发票号码',
                width: 'wide-content',
                minWidth: '14rem',
                render: (inv) => (
                  <span className="richer-arap-code-cell">
                    <span>{inv.invoiceNumber}</span>
                    <CopyButton value={inv.invoiceNumber} label="复制发票号码" />
                  </span>
                ),
              },
              {
                key: 'issueDate',
                title: '开票日',
                width: 'date',
                render: (inv) =>
                  inv.issueDate ? (
                    formatBusinessDate(inv.issueDate)
                  ) : (
                    <Status tone="warning">待核</Status>
                  ),
              },
              {
                key: 'party',
                title: '往来主体 / 我方',
                width: 'content',
                minWidth: '11rem',
                render: (inv) => (
                  <div>
                    <TruncatedCell>{partyDisplay(boot, inv.partyId)}</TruncatedCell>
                    <div className="richer-cell-muted">{ownEntityDisplay(boot, inv.ownEntityId)}</div>
                  </div>
                ),
              },
              {
                key: 'total',
                title: '价税合计',
                width: 'amount',
                minWidth: '10rem',
                numeric: true,
                render: (inv) =>
                  inv.totalAmount !== null ? (
                    <strong>{formatMoneyStrict(inv.totalAmount, inv.currency)}</strong>
                  ) : (
                    <div>
                      <Status tone="warning">整票待核</Status>
                      {inv.importedAllocatedSum ? (
                        <div className="richer-cell-muted">
                          导入分摊 {formatMoneyStrict(inv.importedAllocatedSum, inv.currency)}
                        </div>
                      ) : null}
                    </div>
                  ),
              },
              {
                key: 'tax',
                title: '税额',
                width: 'amount',
                numeric: true,
                render: (inv) => formatMoneyStrict(inv.taxAmount, inv.currency),
              },
              {
                key: 'allocated',
                title: '已分摊额',
                width: 'amount',
                numeric: true,
                render: (inv) => formatMoneyStrict(inv.allocatedAmount, inv.currency),
              },
              {
                key: 'settled',
                title: '已核销 / 未核销',
                width: 'amount',
                minWidth: '11rem',
                numeric: true,
                render: (inv) => (
                  <div>
                    <span>{formatMoneyStrict(inv.settledAmount, inv.currency)}</span>
                    <span className="richer-cell-muted">
                      {' / '}
                      {formatMoneyStrict(inv.remainingAmount, inv.currency)}
                    </span>
                  </div>
                ),
              },
              {
                key: 'channel',
                title: '来源',
                width: 'status',
                render: (inv) => SOURCE_CHANNEL_LABELS[inv.sourceChannel] ?? inv.sourceChannel,
              },
              {
                key: 'status',
                title: '状态',
                width: 'status',
                minWidth: '8.5rem',
                render: (inv) => {
                  const meta = INVOICE_STATUS_META[inv.status] ?? { label: inv.status, tone: 'neutral' as const }
                  return <Status tone={meta.tone}>{meta.label}</Status>
                },
              },
              {
                key: 'actions',
                title: '操作',
                width: 'wide-actions',
                resizable: false,
                render: (inv) => {
                  const isAdvance = inv.allocations.some((a) => a.allocationMode === 'contract_advance')
                  return (
                    <RowActions>
                      <TextAction onClick={() => void openDetail(inv)}>票据明细</TextAction>
                      {onOpenLineage ? (
                        <TextAction
                          onClick={() =>
                            onOpenLineage({ anchorType: 'invoice', anchorId: inv.id, title: inv.invoiceNumber || inv.code })
                          }
                        >
                          全链路
                        </TextAction>
                      ) : null}
                      {canManage && inv.status !== 'voided' && inv.invoiceNature === 'normal' && toCents(inv.remainingAmount) > 0n ? (
                        <TextAction onClick={() => onGoToPaymentForInvoice(inv)}>去核销</TextAction>
                      ) : null}
                      {canManage && inv.status !== 'voided' && inv.invoiceNature === 'normal' && isAdvance ? (
                        <TextAction
                          onClick={() => {
                            setReallocError('')
                            setReallocTargetKey('')
                            setReallocAmount(inv.allocatedAmount)
                            setReallocModalInv(inv)
                          }}
                        >
                          下推重分摊
                        </TextAction>
                      ) : null}
                      {canManage && inv.status !== 'voided' && inv.invoiceNature === 'normal' ? (
                        <TextAction onClick={() => onOpenDrawer({ redCreditFromInvoice: inv })}>
                          红字冲抵
                        </TextAction>
                      ) : null}
                      {canManage && inv.status !== 'voided' ? (
                        <TextAction
                          onClick={() => {
                            setVoidReason('')
                            setVoidDate(shanghaiToday())
                            setVoidError('')
                            setVoidModalInv(inv)
                          }}
                        >
                          作废
                        </TextAction>
                      ) : null}
                    </RowActions>
                  )
                },
              },
            ] satisfies DataTableColumn<ArApInvoice>[]}
            emptyTitle="暂无发票记录"
            emptyMessage={canManage ? '点击右上角「上传/登记发票」或切换至「待核验队列」审核业务员投递。' : '当前范围内暂无发票记录。'}
            rowKey={(inv) => inv.id}
            rows={visibleInvoices}
            stickyFirstColumn
            tableClassName="richer-table"
            viewportClassName="richer-table-scroll"
          />
        )}
      </Panel>

      {/* Invoice Verification & Direct Entry Split Drawer */}
      <ArApInvoiceDrawer
        boot={boot}
        open={drawerOpen}
        seed={drawerSeed}
        statements={statements}
        sources={sources}
        onClose={onCloseDrawer}
        onSaved={onReload}
      />

      {/* Invoice Detail Drawer */}
      <Drawer
        open={Boolean(detailInvoice)}
        title={detailInvoice ? `发票明细 · ${detailInvoice.invoiceNumber}` : '发票明细'}
        className="richer-arap-split-drawer"
        onClose={() => setDetailInvoice(null)}
      >
        {detailInvoice ? (
          <div className="richer-arap-split">
            <div className="richer-arap-split__preview">
              <h3>原件附件</h3>
              {detailPreviewUrl ? (
                detailPreviewMime === 'application/pdf' ? (
                  <iframe title="已入账发票原件预览" src={detailPreviewUrl} className="richer-arap-split__viewer-frame" />
                ) : (
                  <img alt={detailInvoice.invoiceNumber} src={detailPreviewUrl} className="richer-arap-split__viewer" />
                )
              ) : (
                <EmptyState title="无原件附件" message="该发票为手工登记或期初导入，未关联 PDF/图像原件。" />
              )}
            </div>
            <div className="richer-arap-split__form">
              <div className="richer-arap-summary-bar">
                <span>系统号：{detailInvoice.code}</span>
                <span>票种：{INVOICE_KIND_LABELS[detailInvoice.invoiceKind] ?? detailInvoice.invoiceKind}</span>
                <span>开票日：{detailInvoice.issueDate ? formatBusinessDate(detailInvoice.issueDate) : '待核'}</span>
                <span>价税合计：{detailInvoice.totalAmount !== null ? formatMoneyStrict(detailInvoice.totalAmount, detailInvoice.currency) : '整票待核'}</span>
                <span>剩余未核销：{formatMoneyStrict(detailInvoice.remainingAmount, detailInvoice.currency)}</span>
                {onOpenLineage ? (
                  <Button
                    variant="secondary"
                    onClick={() => {
                      const inv = detailInvoice
                      setDetailInvoice(null)
                      onOpenLineage({ anchorType: 'invoice', anchorId: inv.id, title: inv.invoiceNumber || inv.code })
                    }}
                  >
                    查看全链路
                  </Button>
                ) : null}
              </div>

              <Panel title={`分摊挂接明细（${detailInvoice.allocations.length}）`}>
                <DataTable
                  ariaLabel="发票分摊挂接明细"
                  tableId="richer.arap.invoice.detail_allocs"
                  viewMode="compact"
                  columns={[
                    {
                      key: 'mode',
                      title: '分摊模式',
                      width: 'status',
                      render: (a) =>
                        a.allocationMode === 'statement_line'
                          ? '对账单行'
                          : a.allocationMode === 'contract_advance'
                            ? '合同预开票'
                            : '源单直挂',
                    },
                    {
                      key: 'target',
                      title: '挂接对象',
                      width: 'content',
                      render: (a) =>
                        a.sourceType
                          ? SOURCE_TYPE_LABELS[a.sourceType]
                          : contractDisplay(boot, a.legalContractId),
                    },
                    {
                      key: 'amount',
                      title: '分摊金额',
                      width: 'amount',
                      numeric: true,
                      render: (a) => formatMoneyStrict(a.allocatedAmount, detailInvoice.currency),
                    },
                  ]}
                  rowKey={(a) => a.id}
                  rows={detailInvoice.allocations}
                  tableClassName="richer-table"
                />
              </Panel>

              {(detailInvoice.items?.length ?? 0) > 0 ? (
                <Panel title={`票面商品明细（${detailInvoice.items!.length} 行）`}>
                  <DataTable
                    ariaLabel="票面商品明细"
                    tableId="richer.arap.invoice.detail_items"
                    viewMode="compact"
                    columns={[
                      { key: 'name', title: '货物或应税劳务', width: 'wide-content', render: (it) => it.itemName },
                      { key: 'qty', title: '数量', width: 'status', numeric: true, render: (it) => it.quantity || '—' },
                      { key: 'amt', title: '金额', width: 'amount', numeric: true, render: (it) => formatMoneyStrict(it.amount, detailInvoice.currency) },
                      { key: 'tax', title: '税额', width: 'amount', numeric: true, render: (it) => formatMoneyStrict(it.taxAmount, detailInvoice.currency) },
                    ]}
                    rowKey={(it) => it.id}
                    rows={detailInvoice.items!}
                    tableClassName="richer-table"
                  />
                </Panel>
              ) : null}
            </div>
          </div>
        ) : null}
      </Drawer>

      {/* Reallocate Advance Invoice Modal */}
      <Modal
        open={Boolean(reallocModalInv)}
        title={reallocModalInv ? `预开票下推重分摊 · ${reallocModalInv.invoiceNumber}` : '预开票下推重分摊'}
        onClose={() => setReallocModalInv(null)}
      >
        <Stack>
          {reallocError ? <div className="richer-arap-inline-alert" role="alert">{reallocError}</div> : null}
          {reallocModalInv ? (
            <>
              <p className="richer-guidance">
                将原挂合同预开票金额（{formatMoneyStrict(reallocModalInv.allocatedAmount, reallocModalInv.currency)}）下推落定至具体已发运履约单。
              </p>
              <FormGrid>
                <SelectField
                  label="目标源单"
                  required
                  value={reallocTargetKey}
                  onChange={setReallocTargetKey}
                  options={sources
                    .filter(
                      (s) =>
                        s.valuation.valuationStatus === 'ready' &&
                        s.valuation.direction === reallocModalInv.direction &&
                        s.valuation.ownEntityId === reallocModalInv.ownEntityId &&
                        s.valuation.partyId === reallocModalInv.partyId &&
                        s.valuation.currency === reallocModalInv.currency &&
                        toCents(s.unbilledAmount) > 0n,
                    )
                    .map((s) => ({
                      value: `${s.valuation.sourceType}:${s.valuation.sourceId}`,
                      label: `${s.valuation.reference}（未开票 ${formatMoneyStrict(s.unbilledAmount, s.valuation.currency)}）`,
                    }))}
                />
                <Field
                  label="重分摊金额"
                  required
                  value={reallocAmount}
                  onChange={setReallocAmount}
                />
              </FormGrid>
            </>
          ) : null}
          <ModalActions align="end">
            <Button onClick={() => setReallocModalInv(null)}>取消</Button>
            <Button variant="primary" disabled={reallocating} onClick={() => void handleReallocateAdvance()}>
              {reallocating ? '处理中…' : '确认下推'}
            </Button>
          </ModalActions>
        </Stack>
      </Modal>

      {/* Void Invoice Modal */}
      <Modal
        open={Boolean(voidModalInv)}
        title={voidModalInv ? `作废发票 · ${voidModalInv.invoiceNumber}` : '作废发票'}
        onClose={() => setVoidModalInv(null)}
      >
        <Stack>
          {voidError ? <div className="richer-arap-inline-alert" role="alert">{voidError}</div> : null}
          <Field label="作废生效日" type="date" required value={voidDate} onChange={setVoidDate} />
          <TextAreaField
            label="作废原因"
            required
            rows={3}
            value={voidReason}
            onChange={setVoidReason}
            placeholder="请填写发票作废原因（已关账期间会拦截）"
          />
          <ModalActions align="end">
            <Button onClick={() => setVoidModalInv(null)}>取消</Button>
            <Button variant="danger" disabled={voiding} onClick={() => void handleVoidInvoice()}>
              {voiding ? '处理中…' : '确认作废'}
            </Button>
          </ModalActions>
        </Stack>
      </Modal>
    </Stack>
  )
}
