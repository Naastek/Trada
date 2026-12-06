import { useCallback, useDeferredValue, useMemo, useState } from 'react'
import { ExternalLink } from 'lucide-react'
import { ChoiceSelectControl } from '@trada/ui/choiceSelect'
import { CopyButton, SegmentedControl, TextAction } from '@trada/ui/controls'
import { SearchField } from '@trada/ui/form'
import { RowActions, Stack } from '@trada/ui/layout'
import { EmptyState } from '@trada/ui/states'
import { Panel } from '@trada/ui/surfaces'
import { DataTable, TableToolbar, TruncatedCell, type DataTableColumn } from '@trada/ui/table'
import type { Bootstrap, Currency } from '../../api'
import type { ArApInvoice, ArApOverviewResult, ArApPayment, ArApStatement, SourceLedgerRow } from '../../arApApi'
import { Status } from '../../components/WorkspacePrimitives'
import type { LineageAnchorTarget } from '../../lineageApi'
import { pactaContractUrl, pactaFreightUrl, pactaGroupUrl, pactaOtherCostsUrl } from '../../pactaLinks'
import { formatBusinessDate } from '../../workspaceModel'
import {
  contractDisplay,
  dealDisplay,
  diffCalendarDays,
  formatDueBadge,
  formatMoneyStrict,
  ownEntityDisplay,
  partyDisplay,
  SOURCE_TYPE_LABELS,
  sourceKey,
  VALUATION_STATUS_LABELS,
} from './arApHelpers'
import { ArApVoucherDrawer } from './ArApVoucherDrawer'

type OverviewSubTab = 'receivable' | 'payable' | 'gaps'
type DueWindowFilter = 'all' | 'overdue' | '7d' | '30d' | 'later'

export function ArApOverviewTab({
  boot,
  overview,
  sources,
  statements,
  invoices,
  payments,
  canManage,
  onJumpToSubmissions,
  onStartStatementFromSource,
  onStartInvoiceFromSource,
  onStartPaymentFromSource,
  onOpenLineage,
}: {
  boot: Bootstrap
  overview: ArApOverviewResult | null
  sources: SourceLedgerRow[]
  statements: ArApStatement[]
  invoices: ArApInvoice[]
  payments: ArApPayment[]
  canManage: boolean
  onJumpToSubmissions: () => void
  onStartStatementFromSource: (source: SourceLedgerRow) => void
  onStartInvoiceFromSource: (source: SourceLedgerRow) => void
  onStartPaymentFromSource: (source: SourceLedgerRow) => void
  onOpenLineage?: (anchor: LineageAnchorTarget) => void
}) {
  const sourceLineageAnchor = (row: SourceLedgerRow): LineageAnchorTarget | null => {
    const val = row.valuation
    if (val.sourceType === 'execution_sale' || val.sourceType === 'execution_purchase') {
      return { anchorType: 'execution', anchorId: val.sourceId, title: val.reference }
    }
    if (val.sourceType === 'other_cost_item') {
      return { anchorType: 'business_cost', anchorId: val.sourceId, title: val.reference }
    }
    if (val.sourceType === 'contract_amount_item') {
      return { anchorType: 'contract_amount_item', anchorId: val.sourceId, title: val.reference }
    }
    if (val.legalContractId) {
      return { anchorType: 'contract', anchorId: val.legalContractId, title: val.reference }
    }
    if (val.dealId) {
      return { anchorType: 'deal', anchorId: val.dealId, title: val.reference }
    }
    return null
  }
  const [subTab, setSubTab] = useState<OverviewSubTab>('receivable')
  const [dueWindow, setDueWindow] = useState<DueWindowFilter>('all')
  const [currencyFilter, setCurrencyFilter] = useState<Currency | ''>('')
  const [onlyUnsettled, setOnlyUnsettled] = useState<'unsettled' | 'all'>('all')
  const [query, setQuery] = useState('')
  const [drillSource, setDrillSource] = useState<SourceLedgerRow | null>(null)
  const deferredQuery = useDeferredValue(query.trim().toLowerCase())

  const asOfDate = overview?.asOfDate ?? ''

  // Build quick map of invoice numbers & authoritative dueDate per source
  const invoicesBySourceKey = useMemo(() => {
    const map = new Map<string, ArApInvoice[]>()
    for (const inv of invoices) {
      if (inv.status === 'voided') continue
      for (const alloc of inv.allocations) {
        if (!alloc.sourceType || !alloc.sourceId) continue
        const sk = sourceKey(alloc.sourceType, alloc.sourceId)
        const list = map.get(sk) ?? []
        if (!list.some((x) => x.id === inv.id)) list.push(inv)
        map.set(sk, list)
      }
    }
    return map
  }, [invoices])

  const statementDueDateById = useMemo(() => {
    const map = new Map<string, string>()
    for (const st of statements) {
      if (st.status === 'confirmed' && st.dueDate) map.set(st.id, st.dueDate)
    }
    return map
  }, [statements])

  const readyRows = useMemo(() => {
    return sources.filter((row) => row.valuation.valuationStatus === 'ready')
  }, [sources])

  const gapRows = useMemo(() => {
    const list = overview?.pendingValuationItems ?? sources.filter((r) => r.valuation.valuationStatus !== 'ready')
    return list
  }, [overview, sources])

  const currencies = useMemo(() => {
    const set = new Set<Currency>()
    for (const b of overview?.summaryByCurrency ?? []) set.add(b.currency)
    for (const r of readyRows) if (r.valuation.currency) set.add(r.valuation.currency)
    return [...set]
  }, [overview, readyRows])

  const resolveEffectiveDueDate = useCallback((row: SourceLedgerRow): string | null => {
    const sk = sourceKey(row.valuation.sourceType, row.valuation.sourceId)
    const linkedInvs = (invoicesBySourceKey.get(sk) ?? []).filter(
      (i) => i.invoiceNature === 'normal' && i.status !== 'settled' && i.dueDate,
    )
    if (linkedInvs.length > 0) {
      return linkedInvs.map((i) => i.dueDate!).sort()[0] ?? null
    }
    if (row.statementId && statementDueDateById.has(row.statementId)) {
      return statementDueDateById.get(row.statementId) ?? null
    }
    return row.valuation.dueDate
  }, [invoicesBySourceKey, statementDueDateById])

  const visibleLedgerRows = useMemo(() => {
    if (subTab === 'gaps') return []
    return readyRows.filter((row) => {
      if (row.valuation.direction !== subTab) return false
      if (currencyFilter && row.valuation.currency !== currencyFilter) return false
      if (onlyUnsettled === 'unsettled' && row.settlementStatus === 'settled') return false

      const effectiveDue = resolveEffectiveDueDate(row)
      if (dueWindow !== 'all') {
        if (!effectiveDue || !asOfDate) return false
        const days = diffCalendarDays(asOfDate, effectiveDue)
        if (dueWindow === 'overdue' && days > 0) return false
        if (dueWindow === '7d' && (days <= 0 || days > 7)) return false
        if (dueWindow === '30d' && (days < 0 || days > 30)) return false
        if (dueWindow === 'later' && days <= 30) return false
      }

      if (deferredQuery) {
        const sk = sourceKey(row.valuation.sourceType, row.valuation.sourceId)
        const invNos = (invoicesBySourceKey.get(sk) ?? []).map((i) => i.invoiceNumber).join(' ')
        const text = [
          row.valuation.reference,
          row.statementCode ?? '',
          partyDisplay(boot, row.valuation.partyId),
          ownEntityDisplay(boot, row.valuation.ownEntityId),
          contractDisplay(boot, row.valuation.legalContractId),
          dealDisplay(boot, row.valuation.dealId),
          row.valuation.productName ?? '',
          invNos,
        ]
          .join(' ')
          .toLowerCase()
        if (!text.includes(deferredQuery)) return false
      }
      return true
    })
  }, [
    asOfDate,
    boot,
    currencyFilter,
    deferredQuery,
    dueWindow,
    invoicesBySourceKey,
    onlyUnsettled,
    readyRows,
    resolveEffectiveDueDate,
    subTab,
  ])

  const visibleGapRows = useMemo(() => {
    if (subTab !== 'gaps') return []
    if (!deferredQuery) return gapRows
    return gapRows.filter((row) => {
      const text = [
        row.valuation.reference,
        partyDisplay(boot, row.valuation.partyId),
        contractDisplay(boot, row.valuation.legalContractId),
        row.valuation.valuationNote ?? '',
      ]
        .join(' ')
        .toLowerCase()
      return text.includes(deferredQuery)
    })
  }, [boot, deferredQuery, gapRows, subTab])

  const receivableCount = readyRows.filter((r) => r.valuation.direction === 'receivable').length
  const payableCount = readyRows.filter((r) => r.valuation.direction === 'payable').length
  const summaryBuckets = overview?.summaryByCurrency ?? []

  return (
    <Stack>
      <Panel
        title="多币种应收应付总览"
        actions={
          (overview?.pendingSubmissionCount ?? 0) > 0 ? (
            <TextAction onClick={onJumpToSubmissions}>
              待核验业务员发票：{overview!.pendingSubmissionCount} 张
            </TextAction>
          ) : undefined
        }
      >
        {summaryBuckets.length === 0 ? (
          <div className="richer-arap-currency-grid">
            <div className="richer-arap-currency-card">
              <div className="richer-arap-currency-card__header">
                <span className="richer-arap-currency-card__code">暂无未结清币种汇总</span>
                <Status tone="neutral">
                  待核验发票 {overview?.pendingSubmissionCount ?? 0} 张
                </Status>
              </div>
              <div className="richer-arap-currency-card__metrics">
                <div><span className="richer-cell-muted">逾期应收</span><div><strong>—</strong></div></div>
                <div><span className="richer-cell-muted">7日内到期应收</span><div><strong>—</strong></div></div>
                <div><span className="richer-cell-muted">逾期应付</span><div><strong>—</strong></div></div>
                <div><span className="richer-cell-muted">7日内到期应付</span><div><strong>—</strong></div></div>
              </div>
            </div>
          </div>
        ) : (
          <div className="richer-arap-currency-grid">
            {summaryBuckets.map((bucket) => (
              <div key={bucket.currency} className="richer-arap-currency-card">
                <div className="richer-arap-currency-card__header">
                  <span className="richer-arap-currency-card__code">{bucket.currency} 账簿汇总</span>
                  <span className="richer-cell-muted">
                    截止 {formatBusinessDate(overview?.asOfDate)}
                  </span>
                </div>
                <div className="richer-arap-currency-card__metrics">
                  <div>
                    <span className="richer-cell-muted">逾期未收</span>
                    <div><strong>{formatMoneyStrict(bucket.overdueReceivable, bucket.currency)}</strong></div>
                  </div>
                  <div>
                    <span className="richer-cell-muted">7日内到期应收</span>
                    <div><strong>{formatMoneyStrict(bucket.dueSoon7dReceivable, bucket.currency)}</strong></div>
                  </div>
                  <div>
                    <span className="richer-cell-muted">应收总未收</span>
                    <div><strong>{formatMoneyStrict(bucket.totalUncollectedReceivable, bucket.currency)}</strong></div>
                  </div>
                  <div>
                    <span className="richer-cell-muted">逾期未付</span>
                    <div><strong>{formatMoneyStrict(bucket.overduePayable, bucket.currency)}</strong></div>
                  </div>
                  <div>
                    <span className="richer-cell-muted">7日内到期应付</span>
                    <div><strong>{formatMoneyStrict(bucket.dueSoon7dPayable, bucket.currency)}</strong></div>
                  </div>
                  <div>
                    <span className="richer-cell-muted">应付总未付</span>
                    <div><strong>{formatMoneyStrict(bucket.totalUnpaidPayable, bucket.currency)}</strong></div>
                  </div>
                  <div>
                    <span className="richer-cell-muted">预收挂账池</span>
                    <div><strong>{formatMoneyStrict(bucket.receivableAdvancePool, bucket.currency)}</strong></div>
                  </div>
                  <div>
                    <span className="richer-cell-muted">预付挂账池</span>
                    <div><strong>{formatMoneyStrict(bucket.payableAdvancePool, bucket.currency)}</strong></div>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </Panel>

      <Panel
        title="应收应付明细台账"
        actions={
          <SegmentedControl
            ariaLabel="应收应付台账分类"
            value={subTab}
            onChange={(val) => setSubTab(val as OverviewSubTab)}
            options={[
              { value: 'receivable', label: `应收提醒 (${receivableCount})` },
              { value: 'payable', label: `应付提醒 (${payableCount})` },
              { value: 'gaps', label: `待补口径缺口 (${gapRows.length})` },
            ]}
          />
        }
      >
        <TableToolbar
          label="筛选应收应付台账"
          summary={
            subTab === 'gaps'
              ? `${visibleGapRows.length} 项待补口径`
              : `${visibleLedgerRows.length} 笔单据`
          }
          onReset={
            query || dueWindow !== 'all' || currencyFilter || onlyUnsettled !== 'all'
              ? () => {
                  setQuery('')
                  setDueWindow('all')
                  setCurrencyFilter('')
                  setOnlyUnsettled('all')
                }
              : undefined
          }
        >
          <SearchField
            ariaLabel="搜索应收应付单据"
            placeholder="搜索单据编号、发票号、往来主体、合同或商品"
            value={query}
            onValueChange={setQuery}
          />
          {subTab !== 'gaps' ? (
            <>
              <ChoiceSelectControl
                label="核销筛选"
                options={[
                  { value: 'all', label: '全部单据' },
                  { value: 'unsettled', label: '仅未结清' },
                ]}
                selectedValues={[onlyUnsettled]}
                onSelectedValuesChange={(values) =>
                  setOnlyUnsettled((values[0] as 'unsettled' | 'all') ?? 'all')
                }
                sortOptions={false}
              />
              <ChoiceSelectControl
                label="到期窗口"
                options={[
                  { value: 'all', label: '全部时间' },
                  { value: 'overdue', label: '已逾期 / 今日到期' },
                  { value: '7d', label: '未来 7 天' },
                  { value: '30d', label: '未来 30 天' },
                  { value: 'later', label: '30 天以后' },
                ]}
                selectedValues={[dueWindow]}
                onSelectedValuesChange={(values) =>
                  setDueWindow((values[0] as DueWindowFilter) ?? 'all')
                }
                sortOptions={false}
              />
              {currencies.length > 0 ? (
                <ChoiceSelectControl
                  label="币种"
                  allLabel="全部币种"
                  options={currencies.map((c) => ({ value: c, label: c }))}
                  selectedValues={currencyFilter ? [currencyFilter] : []}
                  onSelectedValuesChange={(values) =>
                    setCurrencyFilter((values[0] as Currency) ?? '')
                  }
                  sortOptions={false}
                />
              ) : null}
            </>
          ) : null}
        </TableToolbar>

        {subTab !== 'gaps' ? (
          <DataTable
            ariaLabel={subTab === 'receivable' ? '应收明细台账表' : '应付明细台账表'}
            tableId={`richer.arap.overview.${subTab}`}
            viewMode="full"
            columns={[
              {
                key: 'status',
                title: '单据状态',
                width: 'status',
                minWidth: '9.5rem',
                render: (row) => {
                  const invTxt =
                    row.invoiceStatus === 'invoiced'
                      ? '已开票'
                      : row.invoiceStatus === 'partially_invoiced'
                        ? '部分开票'
                        : '未开票'
                  const setTxt =
                    row.settlementStatus === 'settled'
                      ? '已结清'
                      : row.settlementStatus === 'partially_settled'
                        ? '部分核销'
                        : '未核销'
                  const tone =
                    row.settlementStatus === 'settled'
                      ? 'positive'
                      : row.settlementStatus === 'partially_settled'
                        ? 'warning'
                        : 'neutral'
                  return (
                    <Status tone={tone}>
                      {setTxt} · {invTxt}
                    </Status>
                  )
                },
              },
              {
                key: 'sourceDate',
                title: '单据日期',
                width: 'date',
                filterType: 'date',
                getValue: (row) => row.valuation.sourceDate ?? '',
                render: (row) => formatBusinessDate(row.valuation.sourceDate),
              },
              {
                key: 'reference',
                title: '单据编号',
                width: 'identity',
                minWidth: '10rem',
                getValue: (row) => row.valuation.reference,
                render: (row) => (
                  <div>
                    <TextAction onClick={() => setDrillSource(row)}>
                      {row.valuation.reference}
                    </TextAction>
                    <div className="richer-cell-muted">
                      {SOURCE_TYPE_LABELS[row.valuation.sourceType]}
                      {row.statementCode ? ` · ${row.statementCode}` : ''}
                    </div>
                  </div>
                ),
              },
              {
                key: 'party',
                title: subTab === 'receivable' ? '客户' : '供应商 / 承运商',
                width: 'content',
                minWidth: '10rem',
                getValue: (row) => partyDisplay(boot, row.valuation.partyId),
                render: (row) => (
                  <TruncatedCell>
                    {partyDisplay(boot, row.valuation.partyId)}
                  </TruncatedCell>
                ),
              },
              {
                key: 'settled',
                title: '已核销金额',
                width: 'amount',
                minWidth: '8.5rem',
                numeric: true,
                render: (row) => formatMoneyStrict(row.settledOnSourceAmount, row.valuation.currency),
              },
              {
                key: 'unsettled',
                title: '未核销金额',
                width: 'amount',
                minWidth: '8.5rem',
                numeric: true,
                render: (row) => (
                  <strong>{formatMoneyStrict(row.remainingClaimAmount, row.valuation.currency)}</strong>
                ),
              },
              {
                key: 'invoiced',
                title: '开票金额',
                width: 'amount',
                minWidth: '8.5rem',
                numeric: true,
                render: (row) => formatMoneyStrict(row.netInvoicedAmount, row.valuation.currency),
              },
              {
                key: 'uninvoiced',
                title: '未开票金额',
                width: 'amount',
                minWidth: '8.5rem',
                numeric: true,
                render: (row) => formatMoneyStrict(row.unbilledAmount, row.valuation.currency),
              },
              {
                key: 'invoiceNumbers',
                title: '发票号码',
                width: 'wide-content',
                minWidth: '13rem',
                render: (row) => {
                  const sk = sourceKey(row.valuation.sourceType, row.valuation.sourceId)
                  const invs = invoicesBySourceKey.get(sk) ?? []
                  if (!invs.length) return <span className="richer-cell-muted">—</span>
                  return (
                    <div className="richer-arap-code-cell">
                      <TruncatedCell>{invs.map((i) => i.invoiceNumber).join('、')}</TruncatedCell>
                      <CopyButton value={invs[0]!.invoiceNumber} label="复制发票号码" />
                    </div>
                  )
                },
              },
              {
                key: 'product',
                title: '商品 / 合同',
                width: 'content',
                minWidth: '9.5rem',
                render: (row) => (
                  <div>
                    <span>{row.valuation.productName || '—'}</span>
                    <div className="richer-cell-muted">
                      {contractDisplay(boot, row.valuation.legalContractId)}
                    </div>
                  </div>
                ),
              },
              {
                key: 'due',
                title: '到期 / 逾期天数',
                width: 'date',
                minWidth: '10.5rem',
                render: (row) => {
                  const effectiveDue = resolveEffectiveDueDate(row)
                  if (row.settlementStatus === 'settled') {
                    return <Status tone="positive">已结清</Status>
                  }
                  const badge = formatDueBadge(effectiveDue, asOfDate)
                  return (
                    <div>
                      <div>{formatBusinessDate(effectiveDue)}</div>
                      <Status tone={badge.tone}>{badge.label}</Status>
                    </div>
                  )
                },
              },
              {
                key: 'actions',
                title: '操作',
                width: 'wide-actions',
                resizable: false,
                render: (row) => (
                  <RowActions>
                    {canManage && !row.statementId ? (
                      <TextAction onClick={() => onStartStatementFromSource(row)}>
                        生成对账单
                      </TextAction>
                    ) : null}
                    {canManage && row.invoiceStatus !== 'invoiced' ? (
                      <TextAction onClick={() => onStartInvoiceFromSource(row)}>
                        开票/收票
                      </TextAction>
                    ) : null}
                    {canManage && row.settlementStatus !== 'settled' ? (
                      <TextAction onClick={() => onStartPaymentFromSource(row)}>
                        登记收付款
                      </TextAction>
                    ) : null}
                    <TextAction onClick={() => setDrillSource(row)}>凭证下钻</TextAction>
                    {onOpenLineage ? (() => {
                      const anchor = sourceLineageAnchor(row)
                      return anchor ? (
                        <TextAction onClick={() => onOpenLineage(anchor)}>全链路</TextAction>
                      ) : null
                    })() : null}
                  </RowActions>
                ),
              },
            ] satisfies DataTableColumn<SourceLedgerRow>[]}
            emptyTitle={subTab === 'receivable' ? '暂无应收台账记录' : '暂无应付台账记录'}
            emptyMessage="Pacta 履约发运同步或历史期初建账匹配后，符合核算口径的单据会自动进入台账。"
            rowKey={(row) => sourceKey(row.valuation.sourceType, row.valuation.sourceId)}
            rows={visibleLedgerRows}
            stickyFirstColumn
            tableClassName="richer-table"
            viewportClassName="richer-table-scroll"
          />
        ) : visibleGapRows.length === 0 ? (
          <EmptyState
            title="全部履约单据已具备核算口径"
            message="当前没有缺失签收实收数、合同单价、税率、币种或我方主体的单据。"
          />
        ) : (
          <DataTable
            ariaLabel="待补口径缺口清单"
            tableId="richer.arap.overview.gaps"
            viewMode="full"
            columns={[
              {
                key: 'reference',
                title: '单据编号',
                width: 'identity',
                render: (row) => (
                  <div>
                    <strong>{row.valuation.reference}</strong>
                    <div className="richer-cell-muted">
                      {SOURCE_TYPE_LABELS[row.valuation.sourceType]}
                    </div>
                  </div>
                ),
              },
              {
                key: 'party',
                title: '往来主体',
                width: 'content',
                render: (row) => partyDisplay(boot, row.valuation.partyId),
              },
              {
                key: 'contract',
                title: '合同 / 归组',
                width: 'content',
                render: (row) => (
                  <div>
                    <div>{contractDisplay(boot, row.valuation.legalContractId)}</div>
                    <div className="richer-cell-muted">{dealDisplay(boot, row.valuation.dealId)}</div>
                  </div>
                ),
              },
              {
                key: 'status',
                title: '缺失原因',
                width: 'wide-content',
                minWidth: '14rem',
                render: (row) => (
                  <div>
                    <Status tone="warning">
                      {VALUATION_STATUS_LABELS[row.valuation.valuationStatus]}
                    </Status>
                    {row.valuation.valuationNote ? (
                      <div className="richer-cell-muted">{row.valuation.valuationNote}</div>
                    ) : null}
                  </div>
                ),
              },
              {
                key: 'actions',
                title: '操作',
                width: 'actions',
                resizable: false,
                render: (row) => (
                  <RowActions>
                    <a
                      className="text-action"
                      href={
                        row.valuation.sourceType === 'freight_order'
                          ? pactaFreightUrl()
                          : row.valuation.sourceType === 'other_cost_item' ||
                              row.valuation.sourceType === 'other_cost_entry'
                            ? pactaOtherCostsUrl({
                                dealId: row.valuation.dealId,
                                contractId: row.valuation.folioContractId ?? row.valuation.legalContractId,
                              })
                            : row.valuation.folioContractId
                              ? pactaContractUrl(row.valuation.folioContractId)
                              : row.valuation.dealId
                                ? pactaGroupUrl(row.valuation.dealId)
                                : pactaContractUrl()
                      }
                      target="_blank"
                      rel="noreferrer"
                    >
                      <ExternalLink size={13} aria-hidden="true" /> 去 Pacta 补全
                    </a>
                  </RowActions>
                ),
              },
            ] satisfies DataTableColumn<SourceLedgerRow>[]}
            rowKey={(row) => sourceKey(row.valuation.sourceType, row.valuation.sourceId)}
            rows={visibleGapRows}
            stickyFirstColumn
            tableClassName="richer-table"
            viewportClassName="richer-table-scroll"
          />
        )}
      </Panel>

      <ArApVoucherDrawer
        boot={boot}
        source={drillSource}
        statements={statements}
        invoices={invoices}
        payments={payments}
        open={Boolean(drillSource)}
        onClose={() => setDrillSource(null)}
      />
    </Stack>
  )
}
