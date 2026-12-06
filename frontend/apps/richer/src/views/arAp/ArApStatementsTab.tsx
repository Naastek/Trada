import { useDeferredValue, useEffect, useMemo, useState } from 'react'
import { Checkbox } from '@trada/ui/checkbox'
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
  type ArApDirection,
  type ArApStatement,
  type SourceLedgerRow,
} from '../../arApApi'
import { Status } from '../../components/WorkspacePrimitives'
import type { LineageAnchorTarget } from '../../lineageApi'
import { notify } from '../../toast'
import { errorMessage, formatBusinessDate, SETTLEMENT_STATUS_LABELS } from '../../workspaceModel'
import {
  centsToDecimalString,
  contractDisplay,
  directionLabel,
  formatMoneyStrict,
  ownEntityDisplay,
  partyDisplay,
  shanghaiToday,
  SOURCE_TYPE_LABELS,
  sourceKey,
  STATEMENT_STATUS_META,
  toCents,
} from './arApHelpers'

type StatementDirectionFilter = 'all' | ArApDirection

export interface StatementCreateSeed {
  direction: ArApDirection
  ownEntityId: string
  partyId: string
  currency: Currency
  sourceKeys: string[]
}

export function ArApStatementsTab({
  boot,
  statements,
  canManage,
  createOpen,
  createSeed,
  onCloseCreate,
  onReload,
  onGoToInvoiceFromStatement,
  onOpenLineage,
}: {
  boot: Bootstrap
  statements: ArApStatement[]
  canManage: boolean
  createOpen: boolean
  createSeed: StatementCreateSeed | null
  onCloseCreate: () => void
  onReload: () => void
  onGoToInvoiceFromStatement: (statement: ArApStatement) => void
  onOpenLineage?: (anchor: LineageAnchorTarget) => void
}) {
  const [dirFilter, setDirFilter] = useState<StatementDirectionFilter>('all')
  const [statusFilter, setStatusFilter] = useState<string>('')
  const [query, setQuery] = useState('')
  const deferredQuery = useDeferredValue(query.trim().toLowerCase())

  // Detail & lifecycle modal states
  const [detailStatement, setDetailStatement] = useState<ArApStatement | null>(null)
  const [loadingDetail, setLoadingDetail] = useState(false)
  const [actionModal, setActionModal] = useState<{
    kind: 'confirm' | 'reopen' | 'void'
    statement: ArApStatement
  } | null>(null)
  const [actionReason, setActionReason] = useState('')
  const [actionError, setActionError] = useState('')
  const [submittingAction, setSubmittingAction] = useState(false)

  // Create statement form state
  const [formDirection, setFormDirection] = useState<ArApDirection>('receivable')
  const [formOwnEntityId, setFormOwnEntityId] = useState('')
  const [formPartyId, setFormPartyId] = useState('')
  const [formCurrency, setFormCurrency] = useState<Currency>('CNY')
  const [formPeriodStart, setFormPeriodStart] = useState(() => `${shanghaiToday().slice(0, 7)}-01`)
  const [formPeriodEnd, setFormPeriodEnd] = useState(() => shanghaiToday())
  const [formDueDate, setFormDueDate] = useState('')
  const [formNotes, setFormNotes] = useState('')
  const [candidateSources, setCandidateSources] = useState<SourceLedgerRow[]>([])
  const [loadingCandidates, setLoadingCandidates] = useState(false)
  const [selectedKeys, setSelectedKeys] = useState<Set<string>>(() => new Set())
  const [adjustments, setAdjustments] = useState<Record<string, { amount: string; reason: string }>>({})
  const [createError, setCreateError] = useState('')
  const [creating, setCreating] = useState(false)

  // Apply seed when opened from Overview row action
  useEffect(() => {
    if (!createOpen) return
    setCreateError('')
    if (createSeed) {
      setFormDirection(createSeed.direction)
      setFormOwnEntityId(createSeed.ownEntityId)
      setFormPartyId(createSeed.partyId)
      setFormCurrency(createSeed.currency)
      setSelectedKeys(new Set(createSeed.sourceKeys))
    } else {
      if (boot.ownEntities.length === 1) {
        setFormOwnEntityId((cur) => cur || boot.ownEntities[0]!.id)
      }
      setSelectedKeys(new Set())
    }
    setAdjustments({})
  }, [boot.ownEntities, createOpen, createSeed])

  // Auto-load eligible unreconciled sources across ALL contracts for ownEntity + party + currency
  useEffect(() => {
    if (!createOpen || !formOwnEntityId || !formPartyId || !formCurrency) {
      setCandidateSources([])
      return
    }
    const controller = new AbortController()
    setLoadingCandidates(true)
    void arApApi
      .listBillableSources(
        {
          direction: formDirection,
          ownEntityId: formOwnEntityId,
          partyId: formPartyId,
          currency: formCurrency,
          onlyUnreconciled: true,
        },
        controller.signal,
      )
      .then((rows) => {
        setCandidateSources(rows)
      })
      .catch((err) => {
        if (controller.signal.aborted) return
        setCreateError(errorMessage(err))
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingCandidates(false)
      })
    return () => controller.abort()
  }, [createOpen, formCurrency, formDirection, formOwnEntityId, formPartyId])

  const openStatementDetail = async (st: ArApStatement) => {
    setDetailStatement(st)
    setLoadingDetail(true)
    try {
      const full = await arApApi.getStatement(st.id)
      setDetailStatement(full)
    } catch (err) {
      notify(errorMessage(err), 'error')
    } finally {
      setLoadingDetail(false)
    }
  }

  const visibleStatements = useMemo(() => {
    return statements.filter((st) => {
      if (dirFilter !== 'all' && st.direction !== dirFilter) return false
      if (statusFilter && st.status !== statusFilter) return false
      if (deferredQuery) {
        const text = [
          st.code,
          ownEntityDisplay(boot, st.ownEntityId),
          partyDisplay(boot, st.partyId),
          st.periodStart,
          st.periodEnd,
          st.notes,
        ]
          .join(' ')
          .toLowerCase()
        if (!text.includes(deferredQuery)) return false
      }
      return true
    })
  }, [boot, deferredQuery, dirFilter, statements, statusFilter])

  const selectedSummary = useMemo(() => {
    let sysCents = 0n
    let adjCents = 0n
    let count = 0
    for (const row of candidateSources) {
      const sk = sourceKey(row.valuation.sourceType, row.valuation.sourceId)
      if (!selectedKeys.has(sk)) continue
      if (row.valuation.billableAmount === null) continue
      count += 1
      sysCents += toCents(row.valuation.billableAmount)
      const adjStr = adjustments[sk]?.amount?.trim()
      if (adjStr && /^-?\d+(?:\.\d{1,2})?$/.test(adjStr)) {
        adjCents += toCents(adjStr)
      }
    }
    return {
      count,
      systemTotal: centsToDecimalString(sysCents),
      adjTotal: centsToDecimalString(adjCents),
      confirmedTotal: centsToDecimalString(sysCents + adjCents),
    }
  }, [adjustments, candidateSources, selectedKeys])

  const handleSubmitCreate = async () => {
    setCreateError('')
    if (!formOwnEntityId || !formPartyId) {
      setCreateError('请先选择我方主体与往来主体。')
      return
    }
    if (!formPeriodStart || !formPeriodEnd) {
      setCreateError('请填写完整的对账周期起止日期。')
      return
    }
    const chosen = candidateSources.filter((row) =>
      selectedKeys.has(sourceKey(row.valuation.sourceType, row.valuation.sourceId)),
    )
    if (chosen.length === 0) {
      setCreateError('请至少勾选一条具备核算依据的待对账单据。')
      return
    }
    for (const row of chosen) {
      const sk = sourceKey(row.valuation.sourceType, row.valuation.sourceId)
      const adj = adjustments[sk]?.amount?.trim()
      if (adj && toCents(adj) !== 0n && !(adjustments[sk]?.reason ?? '').trim()) {
        setCreateError(`单据 ${row.valuation.reference} 存在尾差调整金额时，必须填写调整原因。`)
        return
      }
    }

    setCreating(true)
    try {
      await arApApi.createStatement({
        direction: formDirection,
        ownEntityId: formOwnEntityId,
        partyId: formPartyId,
        currency: formCurrency,
        periodStart: formPeriodStart,
        periodEnd: formPeriodEnd,
        dueDate: formDueDate || null,
        notes: formNotes.trim(),
        lines: chosen.map((row) => {
          const sk = sourceKey(row.valuation.sourceType, row.valuation.sourceId)
          const adj = adjustments[sk]
          return {
            sourceType: row.valuation.sourceType,
            sourceId: row.valuation.sourceId,
            adjustmentAmount: adj?.amount?.trim() || undefined,
            adjustmentReason: adj?.reason?.trim() || undefined,
          }
        }),
      })
      notify('账期对账单已创建', 'success')
      onCloseCreate()
      onReload()
    } catch (err) {
      setCreateError(errorMessage(err))
    } finally {
      setCreating(false)
    }
  }

  const handleStatementReview = async (st: ArApStatement) => {
    try {
      await arApApi.submitStatementReview(st.id)
      notify(`对账单 ${st.code} 已提交核对`, 'success')
      onReload()
    } catch (err) {
      notify(errorMessage(err), 'error')
    }
  }

  const handleLifecycleConfirm = async () => {
    if (!actionModal) return
    setActionError('')
    const reason = actionReason.trim()
    if ((actionModal.kind === 'reopen' || actionModal.kind === 'void') && !reason) {
      setActionError(actionModal.kind === 'reopen' ? '重开对账单必须填写原因。' : '作废对账单必须填写原因。')
      return
    }
    setSubmittingAction(true)
    try {
      if (actionModal.kind === 'confirm') {
        await arApApi.confirmStatement(actionModal.statement.id, reason)
        notify(`对账单 ${actionModal.statement.code} 已确认锁账`, 'success')
      } else if (actionModal.kind === 'reopen') {
        await arApApi.reopenStatement(actionModal.statement.id, reason)
        notify(`对账单 ${actionModal.statement.code} 已重开`, 'success')
      } else {
        await arApApi.voidStatement(actionModal.statement.id, reason)
        notify(`对账单 ${actionModal.statement.code} 已作废`, 'success')
      }
      setActionModal(null)
      setActionReason('')
      onReload()
    } catch (err) {
      setActionError(errorMessage(err))
    } finally {
      setSubmittingAction(false)
    }
  }

  return (
    <Stack>
      <Panel
        title="跨合同账期对账单"
        actions={
          <SegmentedControl
            ariaLabel="对账单方向"
            value={dirFilter}
            onChange={(val) => setDirFilter(val as StatementDirectionFilter)}
            options={[
              { value: 'all', label: `全部 (${statements.length})` },
              {
                value: 'receivable',
                label: `销售应收 (${statements.filter((s) => s.direction === 'receivable').length})`,
              },
              {
                value: 'payable',
                label: `采购应付 (${statements.filter((s) => s.direction === 'payable').length})`,
              },
            ]}
          />
        }
      >
        <TableToolbar
          label="筛选账期对账单"
          summary={`${visibleStatements.length} 张对账单`}
          onReset={
            query || statusFilter || dirFilter !== 'all'
              ? () => {
                  setQuery('')
                  setStatusFilter('')
                  setDirFilter('all')
                }
              : undefined
          }
        >
          <SearchField
            ariaLabel="搜索对账单"
            placeholder="搜索对账单号、主体、账期或备注"
            value={query}
            onValueChange={setQuery}
          />
          <ChoiceSelectControl
            label="状态"
            allLabel="全部状态"
            options={[
              { value: 'draft', label: '草稿' },
              { value: 'under_review', label: '核对中' },
              { value: 'confirmed', label: '已确认锁账' },
              { value: 'reopened', label: '已重开' },
              { value: 'voided', label: '已作废' },
            ]}
            selectedValues={statusFilter ? [statusFilter] : []}
            onSelectedValuesChange={(values) => setStatusFilter(values[0] ?? '')}
            sortOptions={false}
          />
        </TableToolbar>

        <DataTable
          ariaLabel="账期对账单列表"
          tableId="richer.arap.statements"
          viewMode="full"
          columns={[
            {
              key: 'code',
              title: '对账单号',
              width: 'identity',
              minWidth: '10.5rem',
              getValue: (st) => st.code,
              render: (st) => (
                <span className="richer-arap-code-cell">
                  <TextAction onClick={() => void openStatementDetail(st)}>{st.code}</TextAction>
                  <CopyButton value={st.code} label="复制对账单号" />
                </span>
              ),
            },
            {
              key: 'direction',
              title: '方向',
              width: 'status',
              render: (st) => directionLabel(st.direction),
            },
            {
              key: 'ownEntity',
              title: '我方主体',
              width: 'content',
              render: (st) => <TruncatedCell>{ownEntityDisplay(boot, st.ownEntityId)}</TruncatedCell>,
            },
            {
              key: 'party',
              title: '往来主体',
              width: 'content',
              minWidth: '10rem',
              render: (st) => <TruncatedCell>{partyDisplay(boot, st.partyId)}</TruncatedCell>,
            },
            {
              key: 'period',
              title: '账期 / 到期日',
              width: 'date',
              minWidth: '12rem',
              render: (st) => (
                <div>
                  <div>{formatBusinessDate(st.periodStart)} 至 {formatBusinessDate(st.periodEnd)}</div>
                  {st.dueDate ? (
                    <div className="richer-cell-muted">到期 {formatBusinessDate(st.dueDate)}</div>
                  ) : null}
                </div>
              ),
            },
            {
              key: 'lineCount',
              title: '含单数',
              width: 'status',
              numeric: true,
              render: (st) => `${st.lines.length} 笔`,
            },
            {
              key: 'confirmedGross',
              title: '确认总额',
              width: 'amount',
              minWidth: '9rem',
              numeric: true,
              render: (st) => <strong>{formatMoneyStrict(st.confirmedGrossAmount, st.currency)}</strong>,
            },
            {
              key: 'invoiced',
              title: '已开票',
              width: 'amount',
              minWidth: '8.5rem',
              numeric: true,
              render: (st) => formatMoneyStrict(st.invoicedAmount, st.currency),
            },
            {
              key: 'settled',
              title: '已收付',
              width: 'amount',
              minWidth: '8.5rem',
              numeric: true,
              render: (st) => formatMoneyStrict(st.settledAmount, st.currency),
            },
            {
              key: 'status',
              title: '状态',
              width: 'status',
              minWidth: '8.5rem',
              render: (st) => {
                const meta = STATEMENT_STATUS_META[st.status] ?? { label: st.status, tone: 'neutral' as const }
                return (
                  <Status tone={meta.tone}>
                    {meta.label}
                    {st.currentRevision > 0 ? ` · v${st.currentRevision}` : ''}
                  </Status>
                )
              },
            },
            {
              key: 'actions',
              title: '操作',
              width: 'wide-actions',
              resizable: false,
              render: (st) => (
                <RowActions>
                  <TextAction onClick={() => void openStatementDetail(st)}>明细与修订</TextAction>
                  {onOpenLineage ? (
                    <TextAction
                      onClick={() =>
                        onOpenLineage({ anchorType: 'statement', anchorId: st.id, title: st.code })
                      }
                    >
                      全链路
                    </TextAction>
                  ) : null}
                  {canManage && (st.status === 'draft' || st.status === 'reopened') ? (
                    <TextAction onClick={() => void handleStatementReview(st)}>提交核对</TextAction>
                  ) : null}
                  {canManage && (st.status === 'draft' || st.status === 'under_review' || st.status === 'reopened') ? (
                    <TextAction
                      onClick={() => {
                        setActionReason('')
                        setActionError('')
                        setActionModal({ kind: 'confirm', statement: st })
                      }}
                    >
                      确认锁账
                    </TextAction>
                  ) : null}
                  {canManage && st.status === 'confirmed' ? (
                    <>
                      <TextAction onClick={() => onGoToInvoiceFromStatement(st)}>
                        去开票/收票
                      </TextAction>
                      <TextAction
                        onClick={() => {
                          setActionReason('')
                          setActionError('')
                          setActionModal({ kind: 'reopen', statement: st })
                        }}
                      >
                        重开
                      </TextAction>
                    </>
                  ) : null}
                  {canManage && st.status !== 'confirmed' && st.status !== 'voided' ? (
                    <TextAction
                      onClick={() => {
                        setActionReason('')
                        setActionError('')
                        setActionModal({ kind: 'void', statement: st })
                      }}
                    >
                      作废
                    </TextAction>
                  ) : null}
                </RowActions>
              ),
            },
          ] satisfies DataTableColumn<ArApStatement>[]}
          emptyTitle="暂无跨合同账期对账单"
          emptyMessage={canManage ? '点击右上角「新建对账单」勾选同一主体同币种订单打包对账。' : '当前范围内暂无对账单记录。'}
          rowKey={(st) => st.id}
          rows={visibleStatements}
          stickyFirstColumn
          tableClassName="richer-table"
          viewportClassName="richer-table-scroll"
        />
      </Panel>

      {boot.settlementPeriods.length > 0 ? (
        <Panel title={`历史单合同结算周期参考（${boot.settlementPeriods.length}）`}>
          <DataTable
            ariaLabel="历史单合同结算周期"
            tableId="richer.arap.legacy_settlements"
            viewMode="compact"
            columns={[
              {
                key: 'contract',
                title: '合同',
                width: 'identity',
                render: (row) => contractDisplay(boot, row.contractId),
              },
              {
                key: 'direction',
                title: '方向',
                width: 'status',
                render: (row) => directionLabel(row.direction),
              },
              {
                key: 'period',
                title: '账期',
                width: 'date',
                render: (row) => `${formatBusinessDate(row.periodStart)} 至 ${formatBusinessDate(row.periodEnd)}`,
              },
              {
                key: 'status',
                title: '状态',
                width: 'status',
                render: (row) => (
                  <Status tone={row.status === 'confirmed' ? 'positive' : 'warning'}>
                    {SETTLEMENT_STATUS_LABELS[row.status]}
                  </Status>
                ),
              },
            ]}
            rowKey={(row) => row.id}
            rows={boot.settlementPeriods}
            tableClassName="richer-table"
          />
        </Panel>
      ) : null}

      {/* Create Statement Drawer */}
      <Drawer
        open={createOpen}
        title="新建跨合同账期对账单"
        width={920}
        onClose={onCloseCreate}
        footer={
          <ModalActions align="end">
            <Button onClick={onCloseCreate}>取消</Button>
            <Button
              variant="primary"
              disabled={creating || selectedSummary.count === 0}
              onClick={() => void handleSubmitCreate()}
            >
              {creating ? '正在生成…' : `生成对账单（${selectedSummary.count} 笔）`}
            </Button>
          </ModalActions>
        }
      >
        <Stack>
          {createError ? <div className="richer-arap-inline-alert" role="alert">{createError}</div> : null}

          <FormGrid>
            <SelectField
              label="账务方向"
              required
              value={formDirection}
              onChange={(val) => setFormDirection(val as ArApDirection)}
              options={[
                { value: 'receivable', label: '销售应收对账' },
                { value: 'payable', label: '采购/费用应付对账' },
              ]}
              sortOptions={false}
              showEmptyOption={false}
            />
            <SelectField
              label="我方主体"
              required
              value={formOwnEntityId}
              onChange={setFormOwnEntityId}
              options={boot.ownEntities.map((oe) => ({ value: oe.id, label: oe.name }))}
            />
            <SelectField
              label="往来主体（客户 / 供应商）"
              required
              value={formPartyId}
              onChange={setFormPartyId}
              options={boot.parties.map((p) => ({ value: p.id, label: p.name }))}
            />
            <SelectField
              label="结算币种"
              required
              value={formCurrency}
              onChange={(val) => setFormCurrency(val as Currency)}
              options={boot.currencies.map((c) => ({ value: c, label: c }))}
              sortOptions={false}
              showEmptyOption={false}
            />
            <Field
              label="账期开始日"
              type="date"
              required
              value={formPeriodStart}
              onChange={setFormPeriodStart}
            />
            <Field
              label="账期结束日"
              type="date"
              required
              value={formPeriodEnd}
              onChange={setFormPeriodEnd}
            />
            <Field
              label="约定到期日（可选）"
              type="date"
              value={formDueDate}
              onChange={setFormDueDate}
            />
          </FormGrid>

          <TextAreaField
            label="对账备注（可选）"
            rows={2}
            value={formNotes}
            onChange={setFormNotes}
            placeholder="填写账期约定或合单说明"
          />

          <div className="richer-arap-section-block">
            <div className="richer-arap-section-block__head">
              <h3>勾选跨合同待对账单据（含订单、退货扣减与业务费用）</h3>
              <span className="richer-cell-muted">
                已选 {selectedSummary.count} 笔 · 确认总额：
                <strong>{formatMoneyStrict(selectedSummary.confirmedTotal, formCurrency)}</strong>
              </span>
            </div>

            {!formOwnEntityId || !formPartyId ? (
              <EmptyState title="请先选定主体与币种" message="选定我方主体、往来主体与币种后，系统将自动拉取该组合下全部待对账源单。" />
            ) : loadingCandidates ? (
              <p className="richer-guidance">正在加载待对账单据…</p>
            ) : candidateSources.length === 0 ? (
              <EmptyState title="暂无待对账单据" message="该我方主体、往来主体与币种下没有尚未对账的订单或费用。" />
            ) : (
              <DataTable
                ariaLabel="跨合同待对账单据选择"
                tableId="richer.arap.statement.candidates"
                viewMode="compact"
                columns={[
                  {
                    key: 'select',
                    title: '选择',
                    width: 'status',
                    render: (row) => {
                      const sk = sourceKey(row.valuation.sourceType, row.valuation.sourceId)
                      const disabled = row.valuation.valuationStatus !== 'ready' || row.valuation.legacySettlementConflict
                      return (
                        <Checkbox
                          ariaLabel={`选择 ${row.valuation.reference}`}
                          checked={selectedKeys.has(sk)}
                          disabled={disabled}
                          onCheckedChange={(checked) => {
                            setSelectedKeys((prev) => {
                              const next = new Set(prev)
                              if (checked) next.add(sk)
                              else next.delete(sk)
                              return next
                            })
                          }}
                        />
                      )
                    },
                  },
                  {
                    key: 'reference',
                    title: '单据编号 / 类型',
                    width: 'identity',
                    render: (row) => (
                      <div>
                        <strong>{row.valuation.reference}</strong>
                        <div className="richer-cell-muted">
                          {SOURCE_TYPE_LABELS[row.valuation.sourceType]} · {formatBusinessDate(row.valuation.sourceDate)}
                        </div>
                      </div>
                    ),
                  },
                  {
                    key: 'contract',
                    title: '关联合同',
                    width: 'content',
                    render: (row) => contractDisplay(boot, row.valuation.legalContractId),
                  },
                  {
                    key: 'estimated',
                    title: '系统应结金额',
                    width: 'amount',
                    numeric: true,
                    render: (row) =>
                      row.valuation.valuationStatus === 'ready'
                        ? formatMoneyStrict(row.valuation.billableAmount, row.valuation.currency)
                        : row.valuation.valuationNote || '口径待补',
                  },
                  {
                    key: 'adjustment',
                    title: '尾差调整额 / 原因',
                    width: 'wide-content',
                    minWidth: '16rem',
                    render: (row) => {
                      const sk = sourceKey(row.valuation.sourceType, row.valuation.sourceId)
                      if (!selectedKeys.has(sk)) return <span className="richer-cell-muted">勾选后可调</span>
                      const adj = adjustments[sk] ?? { amount: '', reason: '' }
                      return (
                        <div style={{ display: 'grid', gridTemplateColumns: '110px minmax(110px, 1fr)', gap: 6 }}>
                          <Field
                            label="调整金额"
                            labelVisibility="hidden"
                            placeholder="0.00"
                            value={adj.amount}
                            onChange={(val) =>
                              setAdjustments((prev) => ({
                                ...prev,
                                [sk]: { amount: val, reason: prev[sk]?.reason ?? '' },
                              }))
                            }
                          />
                          <Field
                            label="调整原因"
                            labelVisibility="hidden"
                            placeholder="调整原因（非零必填）"
                            value={adj.reason}
                            onChange={(val) =>
                              setAdjustments((prev) => ({
                                ...prev,
                                [sk]: { amount: prev[sk]?.amount ?? '', reason: val },
                              }))
                            }
                          />
                        </div>
                      )
                    },
                  },
                ] satisfies DataTableColumn<SourceLedgerRow>[]}
                rowKey={(row) => sourceKey(row.valuation.sourceType, row.valuation.sourceId)}
                rows={candidateSources}
                tableClassName="richer-table"
              />
            )}
          </div>
        </Stack>
      </Drawer>

      {/* Statement Detail & Revisions Drawer */}
      <Drawer
        open={Boolean(detailStatement)}
        title={detailStatement ? `对账单详情 · ${detailStatement.code}` : '对账单详情'}
        width={800}
        onClose={() => setDetailStatement(null)}
      >
        {detailStatement ? (
          <Stack>
            <div className="richer-arap-summary-bar">
              <span>方向：{directionLabel(detailStatement.direction)}</span>
              <span>我方：{ownEntityDisplay(boot, detailStatement.ownEntityId)}</span>
              <span>往来方：{partyDisplay(boot, detailStatement.partyId)}</span>
              <span>确认总额：{formatMoneyStrict(detailStatement.confirmedGrossAmount, detailStatement.currency)}</span>
              <span>已开票：{formatMoneyStrict(detailStatement.invoicedAmount, detailStatement.currency)}</span>
              <span>已收付：{formatMoneyStrict(detailStatement.settledAmount, detailStatement.currency)}</span>
              {onOpenLineage ? (
                <Button
                  variant="secondary"
                  onClick={() => {
                    const st = detailStatement
                    setDetailStatement(null)
                    onOpenLineage({ anchorType: 'statement', anchorId: st.id, title: st.code })
                  }}
                >
                  查看全链路
                </Button>
              ) : null}
            </div>

            <Panel title={`对账明细行（${detailStatement.lines.length} 笔）`}>
              <DataTable
                ariaLabel="对账单明细行"
                tableId="richer.arap.statement.detail_lines"
                viewMode="compact"
                columns={[
                  {
                    key: 'type',
                    title: '源单类型',
                    width: 'status',
                    render: (line) => SOURCE_TYPE_LABELS[line.sourceType],
                  },
                  {
                    key: 'contract',
                    title: '合同',
                    width: 'content',
                    render: (line) => contractDisplay(boot, line.legalContractId),
                  },
                  {
                    key: 'sys',
                    title: '系统预估',
                    width: 'amount',
                    numeric: true,
                    render: (line) => formatMoneyStrict(line.systemEstimatedAmount, detailStatement.currency),
                  },
                  {
                    key: 'adj',
                    title: '调整额 / 原因',
                    width: 'content',
                    render: (line) =>
                      `${formatMoneyStrict(line.adjustmentAmount, detailStatement.currency)}${line.adjustmentReason ? `（${line.adjustmentReason}）` : ''}`,
                  },
                  {
                    key: 'confirmed',
                    title: '核定金额',
                    width: 'amount',
                    numeric: true,
                    render: (line) => <strong>{formatMoneyStrict(line.confirmedLineAmount, detailStatement.currency)}</strong>,
                  },
                ]}
                rowKey={(line) => line.id}
                rows={detailStatement.lines}
                tableClassName="richer-table"
              />
            </Panel>

            <Panel title="锁账修订留痕">
              {loadingDetail ? (
                <p className="richer-guidance">正在加载修订记录…</p>
              ) : (detailStatement.revisions?.length ?? 0) === 0 ? (
                <EmptyState title="尚未确认锁账" message="对账单确认锁账后会冻结当前行快照并生成版本记录。" />
              ) : (
                <DataTable
                  ariaLabel="对账单修订记录"
                  tableId="richer.arap.statement.revisions"
                  viewMode="compact"
                  columns={[
                    { key: 'rev', title: '版本', width: 'status', render: (r) => `v${r.revisionNumber}` },
                    {
                      key: 'amount',
                      title: '锁账总额',
                      width: 'amount',
                      numeric: true,
                      render: (r) => formatMoneyStrict(r.totalConfirmedAmount, detailStatement.currency),
                    },
                    { key: 'reason', title: '说明/原因', width: 'wide-content', render: (r) => r.reason || '—' },
                    { key: 'at', title: '确认时间', width: 'date', render: (r) => formatBusinessDate(r.confirmedAt) },
                  ]}
                  rowKey={(r) => r.id}
                  rows={detailStatement.revisions ?? []}
                  tableClassName="richer-table"
                />
              )}
            </Panel>
          </Stack>
        ) : null}
      </Drawer>

      {/* Confirm / Reopen / Void Modal */}
      <Modal
        open={Boolean(actionModal)}
        title={
          actionModal?.kind === 'confirm'
            ? `确认锁账 · ${actionModal.statement.code}`
            : actionModal?.kind === 'reopen'
              ? `重开对账单 · ${actionModal.statement.code}`
              : actionModal
                ? `作废对账单 · ${actionModal.statement.code}`
                : ''
        }
        onClose={() => setActionModal(null)}
      >
        <Stack>
          {actionError ? <div className="richer-arap-inline-alert" role="alert">{actionError}</div> : null}
          <p className="richer-guidance">
            {actionModal?.kind === 'confirm'
              ? '确认锁账后将冻结对账单金额快照与账期边界；若勾选了预估业务费用且调整了确认金额，锁账时将自动核平冲抵原预估费用；锁账后如需修改必须先重开并留痕。'
              : actionModal?.kind === 'reopen'
                ? '重开对账单将记录审计原因，并同步回退关联履约单的微状态至「对账中」。'
                : '仅未关联有效发票分摊的非锁账对账单允许作废。'}
          </p>
          <TextAreaField
            label={actionModal?.kind === 'confirm' ? '确认备注（可选）' : '操作原因'}
            required={actionModal?.kind !== 'confirm'}
            rows={3}
            value={actionReason}
            onChange={setActionReason}
            placeholder={actionModal?.kind === 'confirm' ? '例如：双方盖章确认无误' : '请填写具体原因'}
          />
          <ModalActions align="end">
            <Button onClick={() => setActionModal(null)}>取消</Button>
            <Button
              variant={actionModal?.kind === 'void' ? 'danger' : 'primary'}
              disabled={submittingAction}
              onClick={() => void handleLifecycleConfirm()}
            >
              {submittingAction ? '处理中…' : '确认提交'}
            </Button>
          </ModalActions>
        </Stack>
      </Modal>
    </Stack>
  )
}
