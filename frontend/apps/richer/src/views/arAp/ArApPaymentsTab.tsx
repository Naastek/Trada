import { useDeferredValue, useMemo, useState } from 'react'
import { ChoiceSelectControl } from '@trada/ui/choiceSelect'
import { Button, CopyButton, SegmentedControl, TextAction } from '@trada/ui/controls'
import { Field, SearchField, TextAreaField } from '@trada/ui/form'
import { RowActions, Stack } from '@trada/ui/layout'
import { EmptyState } from '@trada/ui/states'
import { Drawer, Modal, ModalActions, Panel } from '@trada/ui/surfaces'
import { DataTable, TableToolbar, TruncatedCell, type DataTableColumn } from '@trada/ui/table'
import type { Bootstrap, Currency } from '../../api'
import {
  arApApi,
  PAYMENT_METHOD_LABELS,
  type ArApInvoice,
  type ArApPayment,
  type ArApPaymentAllocation,
  type SourceLedgerRow,
} from '../../arApApi'
import { Status } from '../../components/WorkspacePrimitives'
import type { LineageAnchorTarget } from '../../lineageApi'
import { notify } from '../../toast'
import { errorMessage, formatBusinessDate } from '../../workspaceModel'
import {
  directionLabel,
  formatMoneyStrict,
  ownEntityDisplay,
  partyDisplay,
  PAYMENT_STATUS_META,
  shanghaiToday,
  toCents,
} from './arApHelpers'
import { ArApPaymentDrawer, type PaymentDrawerSeed } from './ArApPaymentDrawer'

type PaymentSubFilter = 'all' | 'receivable' | 'payable' | 'advance_pool'

export function ArApPaymentsTab({
  boot,
  payments,
  invoices,
  sources,
  canManage,
  drawerOpen,
  drawerSeed,
  onOpenDrawer,
  onCloseDrawer,
  onReload,
  onOpenLineage,
}: {
  boot: Bootstrap
  payments: ArApPayment[]
  invoices: ArApInvoice[]
  sources: SourceLedgerRow[]
  canManage: boolean
  drawerOpen: boolean
  drawerSeed: PaymentDrawerSeed | null
  onOpenDrawer: (seed: PaymentDrawerSeed) => void
  onCloseDrawer: () => void
  onReload: () => void
  onOpenLineage?: (anchor: LineageAnchorTarget) => void
}) {
  const [subFilter, setSubFilter] = useState<PaymentSubFilter>('all')
  const [currencyFilter, setCurrencyFilter] = useState<Currency | ''>('')
  const [query, setQuery] = useState('')
  const deferredQuery = useDeferredValue(query.trim().toLowerCase())

  // Detail & allocation reversal drawer
  const [detailPayment, setDetailPayment] = useState<ArApPayment | null>(null)
  const [reverseAlloc, setReverseAlloc] = useState<ArApPaymentAllocation | null>(null)
  const [reverseReason, setReverseReason] = useState('')
  const [reverseDate, setReverseDate] = useState(() => shanghaiToday())
  const [reverseError, setReverseError] = useState('')
  const [reversing, setReversing] = useState(false)

  // Void payment modal
  const [voidModalPay, setVoidModalPay] = useState<ArApPayment | null>(null)
  const [voidReason, setVoidReason] = useState('')
  const [voidDate, setVoidDate] = useState(() => shanghaiToday())
  const [voidError, setVoidError] = useState('')
  const [voiding, setVoiding] = useState(false)

  const invoiceMap = useMemo(() => new Map(invoices.map((i) => [i.id, i])), [invoices])

  const advancePoolCount = useMemo(
    () =>
      payments.filter(
        (p) => p.status !== 'voided' && p.paymentKind !== 'refund' && toCents(p.unallocatedAmount) > 0n,
      ).length,
    [payments],
  )

  const visiblePayments = useMemo(() => {
    return payments.filter((p) => {
      if (subFilter === 'receivable' && p.direction !== 'receivable') return false
      if (subFilter === 'payable' && p.direction !== 'payable') return false
      if (
        subFilter === 'advance_pool' &&
        (p.status === 'voided' || p.paymentKind === 'refund' || toCents(p.unallocatedAmount) <= 0n)
      ) {
        return false
      }
      if (currencyFilter && p.currency !== currencyFilter) return false
      if (deferredQuery) {
        const invNos = p.allocations
          .filter((a) => a.isActive && a.invoiceId)
          .map((a) => invoiceMap.get(a.invoiceId!)?.invoiceNumber ?? '')
          .join(' ')
        const text = [
          p.code,
          p.bankReference,
          ownEntityDisplay(boot, p.ownEntityId),
          partyDisplay(boot, p.partyId),
          p.notes,
          invNos,
        ]
          .join(' ')
          .toLowerCase()
        if (!text.includes(deferredQuery)) return false
      }
      return true
    })
  }, [boot, currencyFilter, deferredQuery, invoiceMap, payments, subFilter])

  const openDetail = async (payment: ArApPayment) => {
    setDetailPayment(payment)
    try {
      const full = await arApApi.getPayment(payment.id)
      setDetailPayment(full)
    } catch {
      // keep existing row
    }
  }

  const handleConfirmReverse = async () => {
    if (!reverseAlloc) return
    setReverseError('')
    if (!reverseReason.trim()) {
      setReverseError('反核销必须填写原因。')
      return
    }
    setReversing(true)
    try {
      const updated = await arApApi.reversePaymentAllocation(reverseAlloc.id, {
        reason: reverseReason.trim(),
        effectiveDate: reverseDate || undefined,
      })
      setDetailPayment(updated)
      setReverseAlloc(null)
      notify('已完成反核销并回退对应发票与订单余额', 'success')
      onReload()
    } catch (err) {
      setReverseError(errorMessage(err))
    } finally {
      setReversing(false)
    }
  }

  const handleConfirmVoidPayment = async () => {
    if (!voidModalPay) return
    setVoidError('')
    if (!voidReason.trim()) {
      setVoidError('作废收付款流水必须填写原因。')
      return
    }
    setVoiding(true)
    try {
      await arApApi.voidPayment(voidModalPay.id, voidReason.trim(), voidDate || undefined)
      notify(`流水 ${voidModalPay.code} 已作废`, 'success')
      setVoidModalPay(null)
      onReload()
    } catch (err) {
      setVoidError(errorMessage(err))
    } finally {
      setVoiding(false)
    }
  }

  return (
    <Stack>
      <Panel
        title="收付款流水与预收/预付挂账池"
        actions={
          <SegmentedControl
            ariaLabel="收付款流水分类"
            value={subFilter}
            onChange={(val) => setSubFilter(val as PaymentSubFilter)}
            options={[
              { value: 'all', label: `全部流水 (${payments.length})` },
              {
                value: 'receivable',
                label: `应收回款 (${payments.filter((p) => p.direction === 'receivable').length})`,
              },
              {
                value: 'payable',
                label: `应付付款 (${payments.filter((p) => p.direction === 'payable').length})`,
              },
              { value: 'advance_pool', label: `预收预付挂账池 (${advancePoolCount})` },
            ]}
          />
        }
      >
        <TableToolbar
          label="筛选收付款流水"
          summary={`${visiblePayments.length} 笔流水`}
          onReset={
            query || currencyFilter || subFilter !== 'all'
              ? () => {
                  setQuery('')
                  setCurrencyFilter('')
                  setSubFilter('all')
                }
              : undefined
          }
        >
          <SearchField
            ariaLabel="搜索收付款流水"
            placeholder="搜索流水号、水单号、发票号、主体或备注"
            value={query}
            onValueChange={setQuery}
          />
          <ChoiceSelectControl
            label="币种"
            allLabel="全部币种"
            options={boot.currencies.map((c) => ({ value: c, label: c }))}
            selectedValues={currencyFilter ? [currencyFilter] : []}
            onSelectedValuesChange={(values) => setCurrencyFilter((values[0] as Currency) ?? '')}
            sortOptions={false}
          />
        </TableToolbar>

        <DataTable
          ariaLabel="收付款核销流水表"
          tableId="richer.arap.payments"
          viewMode="full"
          columns={[
            {
              key: 'code',
              title: '流水号',
              width: 'identity',
              minWidth: '10.5rem',
              render: (p) => (
                <span className="richer-arap-code-cell">
                  <TextAction onClick={() => void openDetail(p)}>{p.code}</TextAction>
                  <CopyButton value={p.code} label="复制流水号" />
                </span>
              ),
            },
            {
              key: 'date',
              title: '收付日期',
              width: 'date',
              render: (p) => formatBusinessDate(p.paymentDate),
            },
            {
              key: 'dirKind',
              title: '方向与性质',
              width: 'status',
              minWidth: '9rem',
              render: (p) => (
                <div>
                  <span>{directionLabel(p.direction)}</span>
                  <div className="richer-cell-muted">
                    {p.paymentKind === 'advance'
                      ? '预收/预付'
                      : p.paymentKind === 'refund'
                        ? '退款冲减'
                        : '常规核销'}
                  </div>
                </div>
              ),
            },
            {
              key: 'party',
              title: '往来主体 / 我方',
              width: 'content',
              minWidth: '11rem',
              render: (p) => (
                <div>
                  <TruncatedCell>{partyDisplay(boot, p.partyId)}</TruncatedCell>
                  <div className="richer-cell-muted">{ownEntityDisplay(boot, p.ownEntityId)}</div>
                </div>
              ),
            },
            {
              key: 'total',
              title: '实收付总额',
              width: 'amount',
              numeric: true,
              render: (p) => <strong>{formatMoneyStrict(p.totalAmount, p.currency)}</strong>,
            },
            {
              key: 'allocated',
              title: '已核销额',
              width: 'amount',
              numeric: true,
              render: (p) => formatMoneyStrict(p.allocatedAmount, p.currency),
            },
            {
              key: 'pool',
              title: '挂账待对冲',
              width: 'amount',
              minWidth: '9.5rem',
              numeric: true,
              render: (p) => {
                const hasPool = p.status !== 'voided' && p.paymentKind !== 'refund' && toCents(p.unallocatedAmount) > 0n
                return hasPool ? (
                  <Status tone="warning">{formatMoneyStrict(p.unallocatedAmount, p.currency)}</Status>
                ) : (
                  formatMoneyStrict(p.unallocatedAmount, p.currency)
                )
              },
            },
            {
              key: 'method',
              title: '方式 / 水单',
              width: 'content',
              render: (p) => (
                <div>
                  <span>{PAYMENT_METHOD_LABELS[p.paymentMethod] ?? p.paymentMethod}</span>
                  {p.bankReference ? <div className="richer-cell-muted">{p.bankReference}</div> : null}
                </div>
              ),
            },
            {
              key: 'invoices',
              title: '关联发票摘要',
              width: 'wide-content',
              render: (p) => {
                const invNos = p.allocations
                  .filter((a) => a.isActive && a.invoiceId)
                  .map((a) => invoiceMap.get(a.invoiceId!)?.invoiceNumber ?? a.invoiceId!.slice(0, 8))
                return invNos.length ? <TruncatedCell>{invNos.join('、')}</TruncatedCell> : <span className="richer-cell-muted">—</span>
              },
            },
            {
              key: 'status',
              title: '状态',
              width: 'status',
              render: (p) => {
                const meta = PAYMENT_STATUS_META[p.status] ?? { label: p.status, tone: 'neutral' as const }
                return <Status tone={meta.tone}>{meta.label}</Status>
              },
            },
            {
              key: 'actions',
              title: '操作',
              width: 'wide-actions',
              resizable: false,
              render: (p) => {
                const canAllocate =
                  canManage &&
                  p.status !== 'voided' &&
                  p.paymentKind !== 'refund' &&
                  toCents(p.unallocatedAmount) > 0n
                const canVoid =
                  canManage &&
                  p.status !== 'voided' &&
                  !p.allocations.some((a) => a.isActive)
                return (
                  <RowActions>
                    <TextAction onClick={() => void openDetail(p)}>核销明细</TextAction>
                    {onOpenLineage ? (
                      <TextAction
                        onClick={() =>
                          onOpenLineage({ anchorType: 'payment', anchorId: p.id, title: p.code })
                        }
                      >
                        全链路
                      </TextAction>
                    ) : null}
                    {canAllocate ? (
                      <TextAction
                        onClick={() => onOpenDrawer({ mode: 'allocate', existingPayment: p })}
                      >
                        挂账对冲
                      </TextAction>
                    ) : null}
                    {canAllocate ? (
                      <TextAction
                        onClick={() => onOpenDrawer({ mode: 'refund', existingPayment: p })}
                      >
                        退款
                      </TextAction>
                    ) : null}
                    {canVoid ? (
                      <TextAction
                        onClick={() => {
                          setVoidReason('')
                          setVoidDate(shanghaiToday())
                          setVoidError('')
                          setVoidModalPay(p)
                        }}
                      >
                        作废
                      </TextAction>
                    ) : null}
                  </RowActions>
                )
              },
            },
          ] satisfies DataTableColumn<ArApPayment>[]}
          emptyTitle="暂无收付款流水"
          emptyMessage={canManage ? '点击右上角「登记收付款」录入银行回单并勾选发票核销。' : '当前范围内暂无收付款记录。'}
          rowKey={(p) => p.id}
          rows={visiblePayments}
          stickyFirstColumn
          tableClassName="richer-table"
          viewportClassName="richer-table-scroll"
        />
      </Panel>

      {/* Create / Allocate / Refund Payment Drawer */}
      <ArApPaymentDrawer
        boot={boot}
        open={drawerOpen}
        seed={drawerSeed}
        invoices={invoices}
        sources={sources}
        onClose={onCloseDrawer}
        onSaved={onReload}
      />

      {/* Payment Allocation Detail & Reversal Drawer */}
      <Drawer
        open={Boolean(detailPayment)}
        title={detailPayment ? `核销明细与反核销 · ${detailPayment.code}` : '核销明细'}
        width={820}
        onClose={() => setDetailPayment(null)}
      >
        {detailPayment ? (
          <Stack>
            <div className="richer-arap-summary-bar">
              <span>{directionLabel(detailPayment.direction)}</span>
              <span>总额：{formatMoneyStrict(detailPayment.totalAmount, detailPayment.currency)}</span>
              {onOpenLineage ? (
                <Button
                  variant="secondary"
                  onClick={() => {
                    const pay = detailPayment
                    setDetailPayment(null)
                    onOpenLineage({ anchorType: 'payment', anchorId: pay.id, title: pay.code })
                  }}
                >
                  查看全链路
                </Button>
              ) : null}
              <span>已核销：{formatMoneyStrict(detailPayment.allocatedAmount, detailPayment.currency)}</span>
              <span>已退款：{formatMoneyStrict(detailPayment.refundedAmount, detailPayment.currency)}</span>
              <span>挂账余额：{formatMoneyStrict(detailPayment.unallocatedAmount, detailPayment.currency)}</span>
            </div>

            {detailPayment.allocations.length === 0 ? (
              <EmptyState title="暂无核销明细" message="该笔资金当前全部留存在预收/预付挂账池中等待对冲。" />
            ) : (
              <DataTable
                ariaLabel="流水核销明细列表"
                tableId="richer.arap.payment.detail_allocs"
                viewMode="compact"
                columns={[
                  {
                    key: 'target',
                    title: '核销对象',
                    width: 'wide-content',
                    render: (a) =>
                      a.invoiceId
                        ? `发票 ${invoiceMap.get(a.invoiceId)?.invoiceNumber ?? a.invoiceId.slice(0, 8)}`
                        : a.sourceId
                          ? `源单直结 (${a.sourceType})`
                          : a.targetKind === 'payment_refund'
                            ? '退款冲减'
                            : a.targetKind,
                  },
                  {
                    key: 'eff',
                    title: '生效日',
                    width: 'date',
                    render: (a) => formatBusinessDate(a.effectiveDate),
                  },
                  {
                    key: 'amt',
                    title: '金额',
                    width: 'amount',
                    numeric: true,
                    render: (a) => formatMoneyStrict(a.allocatedAmount, detailPayment.currency),
                  },
                  {
                    key: 'state',
                    title: '状态',
                    width: 'status',
                    render: (a) => (
                      <Status tone={a.isActive ? 'positive' : 'neutral'}>
                        {a.isActive ? '有效核销' : `已反核销${a.voidReason ? `（${a.voidReason}）` : ''}`}
                      </Status>
                    ),
                  },
                  {
                    key: 'actions',
                    title: '操作',
                    width: 'actions',
                    resizable: false,
                    render: (a) =>
                      canManage && a.isActive && a.targetKind !== 'payment_refund' ? (
                        <RowActions>
                          <TextAction
                            onClick={() => {
                              setReverseReason('')
                              setReverseDate(shanghaiToday())
                              setReverseError('')
                              setReverseAlloc(a)
                            }}
                          >
                            反核销
                          </TextAction>
                          {detailPayment.paymentKind !== 'refund' ? (
                            <TextAction
                              onClick={() => {
                                setDetailPayment(null)
                                onOpenDrawer({
                                  mode: 'refund',
                                  existingPayment: detailPayment,
                                  refundTargetAllocation: a,
                                })
                              }}
                            >
                              按此笔退款
                            </TextAction>
                          ) : null}
                        </RowActions>
                      ) : (
                        '—'
                      ),
                  },
                ]}
                rowKey={(a) => a.id}
                rows={detailPayment.allocations}
                tableClassName="richer-table"
              />
            )}
          </Stack>
        ) : null}
      </Drawer>

      {/* Reverse Allocation Modal */}
      <Modal
        open={Boolean(reverseAlloc)}
        title="反核销确认"
        onClose={() => setReverseAlloc(null)}
      >
        <Stack>
          {reverseError ? <div className="richer-arap-inline-alert" role="alert">{reverseError}</div> : null}
          <p className="richer-guidance">
            反核销会将该笔核销额退回至原流水挂账池，并恢复对应发票及订单的待收/待付余额；若生效日落入已关账期间将被拦截。
          </p>
          <Field label="反核销生效日" type="date" required value={reverseDate} onChange={setReverseDate} />
          <TextAreaField
            label="反核销原因"
            required
            rows={3}
            value={reverseReason}
            onChange={setReverseReason}
            placeholder="请填写反核销原因"
          />
          <ModalActions align="end">
            <Button onClick={() => setReverseAlloc(null)}>取消</Button>
            <Button variant="danger" disabled={reversing} onClick={() => void handleConfirmReverse()}>
              {reversing ? '处理中…' : '确认反核销'}
            </Button>
          </ModalActions>
        </Stack>
      </Modal>

      {/* Void Payment Modal */}
      <Modal
        open={Boolean(voidModalPay)}
        title={voidModalPay ? `作废流水 · ${voidModalPay.code}` : '作废流水'}
        onClose={() => setVoidModalPay(null)}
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
            placeholder="请填写作废原因（须先反核销全部有效核销记录）"
          />
          <ModalActions align="end">
            <Button onClick={() => setVoidModalPay(null)}>取消</Button>
            <Button variant="danger" disabled={voiding} onClick={() => void handleConfirmVoidPayment()}>
              {voiding ? '处理中…' : '确认作废'}
            </Button>
          </ModalActions>
        </Stack>
      </Modal>
    </Stack>
  )
}
