import { useEffect, useMemo, useState } from 'react'
import { Checkbox } from '@trada/ui/checkbox'
import { Button, SegmentedControl, TextAction } from '@trada/ui/controls'
import { Field, FormGrid, SelectField, TextAreaField } from '@trada/ui/form'
import { Stack } from '@trada/ui/layout'
import { EmptyState } from '@trada/ui/states'
import { Drawer, ModalActions } from '@trada/ui/surfaces'
import { DataTable, type DataTableColumn } from '@trada/ui/table'
import type { Bootstrap, Currency } from '../../api'
import {
  arApApi,
  PAYMENT_METHOD_LABELS,
  type ArApDirection,
  type ArApInvoice,
  type ArApPayment,
  type ArApPaymentAllocation,
  type ExplicitSourceBreakdownItem,
  type PaymentAllocationPayload,
  type PaymentKind,
  type PaymentMethod,
  type SourceLedgerRow,
} from '../../arApApi'
import { notify } from '../../toast'
import { errorMessage, formatBusinessDate } from '../../workspaceModel'
import {
  centsToDecimalString,
  directionLabel,
  formatMoneyStrict,
  ownEntityDisplay,
  partyDisplay,
  shanghaiToday,
  SOURCE_TYPE_LABELS,
  sourceKey,
  toCents,
} from './arApHelpers'

export interface PaymentDrawerSeed {
  mode: 'create' | 'allocate' | 'refund'
  existingPayment?: ArApPayment | null
  refundTargetAllocation?: ArApPaymentAllocation | null
  initialDirection?: ArApDirection
  initialOwnEntityId?: string
  initialPartyId?: string
  initialCurrency?: Currency
  initialInvoiceId?: string
  initialSourceKey?: string
}

export function ArApPaymentDrawer({
  boot,
  open,
  seed,
  invoices,
  sources,
  onClose,
  onSaved,
}: {
  boot: Bootstrap
  open: boolean
  seed: PaymentDrawerSeed | null
  invoices: ArApInvoice[]
  sources: SourceLedgerRow[]
  onClose: () => void
  onSaved: () => void
}) {
  const mode = seed?.mode ?? 'create'
  const existingPayment = seed?.existingPayment ?? null
  const refundTargetAlloc = seed?.refundTargetAllocation ?? null

  const [direction, setDirection] = useState<ArApDirection>('receivable')
  const [paymentKind, setPaymentKind] = useState<PaymentKind>('regular')
  const [ownEntityId, setOwnEntityId] = useState('')
  const [partyId, setPartyId] = useState('')
  const [currency, setCurrency] = useState<Currency>('CNY')
  const [paymentDate, setPaymentDate] = useState(() => shanghaiToday())
  const [totalAmount, setTotalAmount] = useState('')
  const [paymentMethod, setPaymentMethod] = useState<PaymentMethod>('bank_transfer')
  const [bankReference, setBankReference] = useState('')
  const [prelinkedContractId, setPrelinkedContractId] = useState('')
  const [notes, setNotes] = useState('')

  // Allocation inputs
  const [invoiceAmounts, setInvoiceAmounts] = useState<Record<string, string>>({})
  const [explicitBreakdowns, setExplicitBreakdowns] = useState<Record<string, Record<string, string>>>({})
  const [expanded2AInvoiceId, setExpanded2AInvoiceId] = useState<string | null>(null)
  const [directSourceAmounts, setDirectSourceAmounts] = useState<Record<string, string>>({})

  const [submitError, setSubmitError] = useState('')
  const [submitting, setSubmitting] = useState(false)

  useEffect(() => {
    if (!open) return
    setSubmitError('')
    setExpanded2AInvoiceId(null)
    setExplicitBreakdowns({})
    setDirectSourceAmounts({})

    if (mode === 'allocate' && existingPayment) {
      setDirection(existingPayment.direction)
      setPaymentKind(existingPayment.paymentKind)
      setOwnEntityId(existingPayment.ownEntityId)
      setPartyId(existingPayment.partyId)
      setCurrency(existingPayment.currency)
      setPaymentDate(shanghaiToday())
      setTotalAmount(existingPayment.unallocatedAmount)
      setInvoiceAmounts({})
      return
    }

    if (mode === 'refund' && existingPayment) {
      setDirection(existingPayment.direction)
      setPaymentKind('refund')
      setOwnEntityId(existingPayment.ownEntityId)
      setPartyId(existingPayment.partyId)
      setCurrency(existingPayment.currency)
      setPaymentDate(shanghaiToday())
      setTotalAmount(
        refundTargetAlloc
          ? refundTargetAlloc.allocatedAmount
          : existingPayment.unallocatedAmount,
      )
      setPaymentMethod(existingPayment.paymentMethod)
      setBankReference('')
      setPrelinkedContractId('')
      setNotes(
        refundTargetAlloc
          ? `退回原核销记录（原流水 ${existingPayment.code}）`
          : `从挂账池退款（原流水 ${existingPayment.code}）`,
      )
      setInvoiceAmounts({})
      return
    }

    const initDir = seed?.initialDirection ?? 'receivable'
    setDirection(initDir)
    setPaymentKind('regular')
    setOwnEntityId(seed?.initialOwnEntityId || boot.ownEntities[0]?.id || '')
    setPartyId(seed?.initialPartyId || '')
    setCurrency(seed?.initialCurrency || 'CNY')
    setPaymentDate(shanghaiToday())
    setPaymentMethod('bank_transfer')
    setBankReference('')
    setPrelinkedContractId('')
    setNotes('')

    if (seed?.initialInvoiceId) {
      const inv = invoices.find((i) => i.id === seed.initialInvoiceId)
      if (inv) {
        setDirection(inv.direction)
        setOwnEntityId(inv.ownEntityId)
        setPartyId(inv.partyId)
        setCurrency(inv.currency)
        setTotalAmount(inv.remainingAmount)
        setInvoiceAmounts({ [inv.id]: inv.remainingAmount })
        return
      }
    }

    if (seed?.initialSourceKey) {
      const src = sources.find(
        (s) => sourceKey(s.valuation.sourceType, s.valuation.sourceId) === seed.initialSourceKey,
      )
      if (src) {
        setTotalAmount(src.remainingClaimAmount ?? '')
        if (src.remainingClaimAmount) {
          setDirectSourceAmounts({ [seed.initialSourceKey]: src.remainingClaimAmount })
        }
        return
      }
    }

    setTotalAmount('')
    setInvoiceAmounts({})
  }, [boot.ownEntities, existingPayment, invoices, mode, open, refundTargetAlloc, seed, sources])

  const openInvoices = useMemo(() => {
    return invoices
      .filter(
        (inv) =>
          inv.status !== 'voided' &&
          inv.invoiceNature === 'normal' &&
          inv.direction === direction &&
          (!ownEntityId || inv.ownEntityId === ownEntityId) &&
          (!partyId || inv.partyId === partyId) &&
          inv.currency === currency &&
          toCents(inv.remainingAmount) > 0n,
      )
      .sort((a, b) => (a.dueDate ?? a.issueDate ?? '9999-12-31').localeCompare(b.dueDate ?? b.issueDate ?? '9999-12-31'))
  }, [currency, direction, invoices, ownEntityId, partyId])

  const openDirectSources = useMemo(() => {
    return sources.filter(
      (s) =>
        s.valuation.valuationStatus === 'ready' &&
        s.valuation.direction === direction &&
        (!ownEntityId || s.valuation.ownEntityId === ownEntityId) &&
        (!partyId || s.valuation.partyId === partyId) &&
        s.valuation.currency === currency &&
        toCents(s.remainingClaimAmount) > 0n,
    )
  }, [currency, direction, ownEntityId, partyId, sources])

  const eligibleContracts = useMemo(() => {
    const expectedDir = direction === 'receivable' ? 'sale' : 'purchase'
    return boot.legalContracts.filter(
      (c) =>
        c.direction === expectedDir &&
        (!ownEntityId || c.ownEntityId === ownEntityId) &&
        (!partyId || c.partyId === partyId) &&
        c.currency === currency,
    )
  }, [boot.legalContracts, currency, direction, ownEntityId, partyId])

  const sourceMap = useMemo(() => {
    return new Map(sources.map((s) => [sourceKey(s.valuation.sourceType, s.valuation.sourceId), s]))
  }, [sources])

  const availableBudgetCents = useMemo(() => {
    if (mode === 'allocate' && existingPayment) return toCents(existingPayment.unallocatedAmount)
    return toCents(totalAmount)
  }, [existingPayment, mode, totalAmount])

  const allocatedSumCents = useMemo(() => {
    let sum = 0n
    for (const v of Object.values(invoiceAmounts)) {
      if (v && /^\d+(?:\.\d{1,2})?$/.test(v.trim())) sum += toCents(v)
    }
    for (const v of Object.values(directSourceAmounts)) {
      if (v && /^\d+(?:\.\d{1,2})?$/.test(v.trim())) sum += toCents(v)
    }
    return sum
  }, [directSourceAmounts, invoiceAmounts])

  const excessToPoolCents = availableBudgetCents > allocatedSumCents ? availableBudgetCents - allocatedSumCents : 0n

  const handleAutoMatchByDueDate = () => {
    let remaining = availableBudgetCents
    if (remaining <= 0n) {
      setSubmitError('请先输入大于 0 的收付款总金额后再自动勾稽。')
      return
    }
    const next: Record<string, string> = {}
    for (const inv of openInvoices) {
      if (remaining <= 0n) break
      const invRem = toCents(inv.remainingAmount)
      if (invRem <= 0n) continue
      const take = remaining < invRem ? remaining : invRem
      next[inv.id] = centsToDecimalString(take)
      remaining -= take
    }
    setInvoiceAmounts(next)
    setDirectSourceAmounts({})
    setSubmitError('')
  }

  const buildAllocations = (): PaymentAllocationPayload[] => {
    const list: PaymentAllocationPayload[] = []
    for (const inv of openInvoices) {
      const rawAmt = invoiceAmounts[inv.id]?.trim()
      if (!rawAmt || toCents(rawAmt) <= 0n) continue
      const bdMap = explicitBreakdowns[inv.id]
      let explicitSourceBreakdown: ExplicitSourceBreakdownItem[] | undefined
      if (bdMap) {
        const items: ExplicitSourceBreakdownItem[] = []
        for (const alloc of inv.allocations) {
          if (!alloc.sourceType || !alloc.sourceId) continue
          const sk = sourceKey(alloc.sourceType, alloc.sourceId)
          const bVal = bdMap[sk]?.trim()
          if (bVal && toCents(bVal) > 0n) {
            items.push({
              sourceType: alloc.sourceType,
              sourceId: alloc.sourceId,
              amount: bVal,
            })
          }
        }
        if (items.length > 0) explicitSourceBreakdown = items
      }
      list.push({
        targetKind: 'invoice',
        invoiceId: inv.id,
        allocatedAmount: rawAmt,
        explicitSourceBreakdown: explicitSourceBreakdown ?? null,
      })
    }

    for (const s of openDirectSources) {
      const sk = sourceKey(s.valuation.sourceType, s.valuation.sourceId)
      const rawAmt = directSourceAmounts[sk]?.trim()
      if (!rawAmt || toCents(rawAmt) <= 0n) continue
      list.push({
        targetKind: 'source_direct',
        sourceType: s.valuation.sourceType,
        sourceId: s.valuation.sourceId,
        allocatedAmount: rawAmt,
      })
    }
    return list
  }

  const handleSubmit = async () => {
    setSubmitError('')

    if (mode === 'refund' && existingPayment) {
      if (!paymentDate || !totalAmount.trim() || toCents(totalAmount) <= 0n) {
        setSubmitError('请填写有效的退款日期与退款金额。')
        return
      }
      setSubmitting(true)
      try {
        await arApApi.createPayment({
          direction: existingPayment.direction,
          paymentKind: 'refund',
          originalPaymentId: existingPayment.id,
          refundTargetAllocationId: refundTargetAlloc?.id ?? null,
          paymentDate,
          ownEntityId: existingPayment.ownEntityId,
          partyId: existingPayment.partyId,
          currency: existingPayment.currency,
          totalAmount: totalAmount.trim(),
          paymentMethod,
          bankReference: bankReference.trim(),
          notes: notes.trim(),
        })
        notify('退款流水已登记', 'success')
        onClose()
        onSaved()
      } catch (err) {
        setSubmitError(errorMessage(err))
      } finally {
        setSubmitting(false)
      }
      return
    }

    if (mode === 'allocate' && existingPayment) {
      const allocations = buildAllocations()
      if (allocations.length === 0) {
        setSubmitError('请至少填写一笔本次对冲核销金额。')
        return
      }
      if (allocatedSumCents > availableBudgetCents) {
        setSubmitError('本次对冲合计超出该流水剩余挂账余额。')
        return
      }
      setSubmitting(true)
      try {
        await arApApi.allocatePayment(existingPayment.id, {
          effectiveDate: paymentDate || undefined,
          allocations,
        })
        notify('挂账对冲核销已完成', 'success')
        onClose()
        onSaved()
      } catch (err) {
        setSubmitError(errorMessage(err))
      } finally {
        setSubmitting(false)
      }
      return
    }

    if (!ownEntityId || !partyId) {
      setSubmitError('请先选定我方主体与往来主体。')
      return
    }
    if (!paymentDate || !totalAmount.trim() || toCents(totalAmount) <= 0n) {
      setSubmitError('请填写收付款日期与大于 0 的收付款金额。')
      return
    }
    const allocations = paymentKind === 'advance' ? [] : buildAllocations()
    if (allocatedSumCents > toCents(totalAmount)) {
      setSubmitError('勾选核销合计不能大于本笔收付款实收付总额。')
      return
    }

    setSubmitting(true)
    try {
      await arApApi.createPayment({
        direction,
        paymentKind,
        paymentDate,
        ownEntityId,
        partyId,
        currency,
        totalAmount: totalAmount.trim(),
        paymentMethod,
        bankReference: bankReference.trim(),
        prelinkedContractId: prelinkedContractId || null,
        notes: notes.trim(),
        allocations,
      })
      notify(
        excessToPoolCents > 0n && paymentKind !== 'advance'
          ? `收付款已入账，超额 ${formatMoneyStrict(centsToDecimalString(excessToPoolCents), currency)} 已自动计入挂账池`
          : '收付款流水已登记',
        'success',
      )
      onClose()
      onSaved()
    } catch (err) {
      setSubmitError(errorMessage(err))
    } finally {
      setSubmitting(false)
    }
  }

  const title =
    mode === 'allocate' && existingPayment
      ? `预收/预付挂账对冲 · ${existingPayment.code}`
      : mode === 'refund' && existingPayment
        ? `登记退款 · 原流水 ${existingPayment.code}`
        : '登记收付款与核销'

  return (
    <Drawer
      open={open}
      title={title}
      width={940}
      onClose={onClose}
      footer={
        <ModalActions align="end">
          <Button onClick={onClose}>取消</Button>
          <Button variant="primary" disabled={submitting} onClick={() => void handleSubmit()}>
            {submitting
              ? '提交中…'
              : mode === 'allocate'
                ? '确认对冲核销'
                : mode === 'refund'
                  ? '确认登记退款'
                  : '确认入账'}
          </Button>
        </ModalActions>
      }
    >
      <Stack>
        {submitError ? <div className="richer-arap-inline-alert" role="alert">{submitError}</div> : null}

        {mode === 'create' ? (
          <div className="richer-arap-section-block">
            <div className="richer-arap-section-block__head">
              <h3>流水基本要素</h3>
              <SegmentedControl
                ariaLabel="收付款业务类型"
                value={paymentKind}
                onChange={(val) => setPaymentKind(val as PaymentKind)}
                options={[
                  { value: 'regular', label: '常规核销 / 混合挂账' },
                  { value: 'advance', label: '纯预收 / 预付挂账' },
                ]}
              />
            </div>
            <FormGrid>
              <SelectField
                label="收付方向"
                required
                value={direction}
                onChange={(val) => setDirection(val as ArApDirection)}
                options={[
                  { value: 'receivable', label: '收款（应收回款）' },
                  { value: 'payable', label: '付款（应付打款）' },
                ]}
                sortOptions={false}
                showEmptyOption={false}
              />
              <SelectField
                label="我方主体"
                required
                value={ownEntityId}
                onChange={setOwnEntityId}
                options={boot.ownEntities.map((oe) => ({ value: oe.id, label: oe.name }))}
              />
              <SelectField
                label="往来主体"
                required
                value={partyId}
                onChange={setPartyId}
                options={boot.parties.map((p) => ({ value: p.id, label: p.name }))}
              />
              <SelectField
                label="币种"
                required
                value={currency}
                onChange={(val) => setCurrency(val as Currency)}
                options={boot.currencies.map((c) => ({ value: c, label: c }))}
                sortOptions={false}
                showEmptyOption={false}
              />
              <Field label="收付款日期" type="date" required value={paymentDate} onChange={setPaymentDate} />
              <Field label="实收/实付总金额" required value={totalAmount} onChange={setTotalAmount} placeholder="0.00" />
              <SelectField
                label="支付方式"
                required
                value={paymentMethod}
                onChange={(val) => setPaymentMethod(val as PaymentMethod)}
                options={Object.entries(PAYMENT_METHOD_LABELS).map(([k, label]) => ({ value: k, label }))}
                sortOptions={false}
                showEmptyOption={false}
              />
              <Field label="银行水单 / 流水号" value={bankReference} onChange={setBankReference} placeholder="银行回单编号" />
              {paymentKind === 'advance' ? (
                <SelectField
                  label="预挂合同（可选）"
                  value={prelinkedContractId}
                  onChange={setPrelinkedContractId}
                  options={eligibleContracts.map((c) => ({ value: c.id, label: c.contractNumber }))}
                />
              ) : null}
            </FormGrid>
            <TextAreaField label="备注（可选）" rows={2} value={notes} onChange={setNotes} />
          </div>
        ) : null}

        {mode === 'allocate' && existingPayment ? (
          <div className="richer-arap-summary-bar">
            <span>{directionLabel(existingPayment.direction)}</span>
            <span>我方：{ownEntityDisplay(boot, existingPayment.ownEntityId)}</span>
            <span>往来方：{partyDisplay(boot, existingPayment.partyId)}</span>
            <span>可用挂账余额：<strong>{formatMoneyStrict(existingPayment.unallocatedAmount, existingPayment.currency)}</strong></span>
            <Field label="核销生效日" type="date" value={paymentDate} onChange={setPaymentDate} />
          </div>
        ) : null}

        {mode === 'refund' && existingPayment ? (
          <div className="richer-arap-section-block">
            <div className="richer-arap-summary-bar">
              <span>原流水：{existingPayment.code}（实收付 {formatMoneyStrict(existingPayment.totalAmount, existingPayment.currency)}）</span>
              <span>
                {refundTargetAlloc
                  ? `按指定核销记录退回（原核销 ${formatMoneyStrict(refundTargetAlloc.allocatedAmount, existingPayment.currency)}）`
                  : `从挂账池退回（可退 ${formatMoneyStrict(existingPayment.unallocatedAmount, existingPayment.currency)}）`}
              </span>
            </div>
            <FormGrid>
              <Field label="退款日期" type="date" required value={paymentDate} onChange={setPaymentDate} />
              <Field label="退款金额" required value={totalAmount} onChange={setTotalAmount} />
              <SelectField
                label="退款方式"
                required
                value={paymentMethod}
                onChange={(val) => setPaymentMethod(val as PaymentMethod)}
                options={Object.entries(PAYMENT_METHOD_LABELS).map(([k, label]) => ({ value: k, label }))}
                sortOptions={false}
                showEmptyOption={false}
              />
              <Field label="银行退汇水单号" value={bankReference} onChange={setBankReference} />
            </FormGrid>
            <TextAreaField label="退款原因备注" rows={2} value={notes} onChange={setNotes} />
          </div>
        ) : null}

        {mode !== 'refund' && paymentKind !== 'advance' ? (
          <>
            <div className="richer-arap-summary-bar">
              <span>
                本笔总额：<strong>{formatMoneyStrict(centsToDecimalString(availableBudgetCents), currency)}</strong>
              </span>
              <span>
                本次核销合计：<strong>{formatMoneyStrict(centsToDecimalString(allocatedSumCents), currency)}</strong>
              </span>
              <span>
                将入预收/预付挂账池：
                <strong>{formatMoneyStrict(centsToDecimalString(excessToPoolCents), currency)}</strong>
              </span>
              <Button variant="secondary" onClick={handleAutoMatchByDueDate}>
                按到期日自动勾稽
              </Button>
            </div>

            <div className="richer-arap-section-block">
              <div className="richer-arap-section-block__head">
                <h3>核销待收/待付发票（按到期日升序）</h3>
                <span className="richer-cell-muted">多单合一票可展开「按单指定清分（2A）」</span>
              </div>
              {openInvoices.length === 0 ? (
                <EmptyState
                  title="暂无待核销发票"
                  message="不勾选发票直接入账时，资金将自动进入该主体预收/预付挂账池。"
                />
              ) : (
                <DataTable
                  ariaLabel="待核销发票清单"
                  tableId="richer.arap.payment.open_invoices"
                  viewMode="compact"
                  columns={[
                    {
                      key: 'pick',
                      title: '全选',
                      width: 'status',
                      render: (inv) => {
                        const checked = toCents(invoiceAmounts[inv.id]) > 0n
                        return (
                          <Checkbox
                            ariaLabel={`核销发票 ${inv.invoiceNumber}`}
                            checked={checked}
                            onCheckedChange={(next) => {
                              setInvoiceAmounts((prev) => ({
                                ...prev,
                                [inv.id]: next ? inv.remainingAmount : '',
                              }))
                            }}
                          />
                        )
                      },
                    },
                    {
                      key: 'inv',
                      title: '发票号 / 到期日',
                      width: 'wide-content',
                      minWidth: '14rem',
                      render: (inv) => {
                        const sourceAllocs = inv.allocations.filter((a) => a.sourceType && a.sourceId)
                        const isMultiOrder = sourceAllocs.length > 1
                        return (
                          <div>
                            <strong>{inv.invoiceNumber}</strong>
                            <div className="richer-cell-muted">
                              {inv.code} · 到期 {formatBusinessDate(inv.dueDate ?? inv.issueDate)}
                            </div>
                            {isMultiOrder && toCents(invoiceAmounts[inv.id]) > 0n ? (
                              <div>
                                <TextAction
                                  onClick={() =>
                                    setExpanded2AInvoiceId((cur) => (cur === inv.id ? null : inv.id))
                                  }
                                >
                                  {expanded2AInvoiceId === inv.id ? '收起按单清分 (2A)' : `按单指定清分 (2A · ${sourceAllocs.length} 单)`}
                                </TextAction>
                                {expanded2AInvoiceId === inv.id ? (
                                  <div className="richer-arap-breakdown-box">
                                    {sourceAllocs.map((a) => {
                                      const sk = sourceKey(a.sourceType!, a.sourceId!)
                                      const src = sourceMap.get(sk)
                                      return (
                                        <div key={a.id} className="richer-arap-breakdown-row">
                                          <span className="richer-cell-muted">
                                            {src?.valuation.reference ?? sk}（票分摊 {formatMoneyStrict(a.allocatedAmount, inv.currency)}）
                                          </span>
                                          <Field
                                            label="指定清分额"
                                            labelVisibility="hidden"
                                            placeholder="0.00"
                                            value={explicitBreakdowns[inv.id]?.[sk] ?? ''}
                                            onChange={(val) =>
                                              setExplicitBreakdowns((prev) => ({
                                                ...prev,
                                                [inv.id]: {
                                                  ...(prev[inv.id] ?? {}),
                                                  [sk]: val,
                                                },
                                              }))
                                            }
                                          />
                                        </div>
                                      )
                                    })}
                                  </div>
                                ) : null}
                              </div>
                            ) : null}
                          </div>
                        )
                      },
                    },
                    {
                      key: 'rem',
                      title: '发票待核销余额',
                      width: 'amount',
                      numeric: true,
                      render: (inv) => formatMoneyStrict(inv.remainingAmount, inv.currency),
                    },
                    {
                      key: 'allocAmt',
                      title: '本次核销额',
                      width: 'amount',
                      minWidth: '10.5rem',
                      numeric: true,
                      render: (inv) => (
                        <Field
                          label={`发票 ${inv.invoiceNumber} 本次核销额`}
                          labelVisibility="hidden"
                          value={invoiceAmounts[inv.id] ?? ''}
                          placeholder="0.00"
                          onChange={(val) =>
                            setInvoiceAmounts((prev) => ({ ...prev, [inv.id]: val }))
                          }
                        />
                      ),
                    },
                  ] satisfies DataTableColumn<ArApInvoice>[]}
                  rowKey={(inv) => inv.id}
                  rows={openInvoices}
                  tableClassName="richer-table"
                />
              )}
            </div>

            {openDirectSources.length > 0 ? (
              <div className="richer-arap-section-block">
                <div className="richer-arap-section-block__head">
                  <h3>直结核销未开票订单（先收付后开票）</h3>
                  <span className="richer-cell-muted">后续开票时可勾选「直结自动结转」避免重复收款</span>
                </div>
                <DataTable
                  ariaLabel="可直结核销源单清单"
                  tableId="richer.arap.payment.direct_sources"
                  viewMode="compact"
                  columns={[
                    {
                      key: 'ref',
                      title: '单据编号',
                      width: 'identity',
                      render: (s) => (
                        <div>
                          <strong>{s.valuation.reference}</strong>
                          <div className="richer-cell-muted">{SOURCE_TYPE_LABELS[s.valuation.sourceType]}</div>
                        </div>
                      ),
                    },
                    {
                      key: 'claim',
                      title: '剩余债权',
                      width: 'amount',
                      numeric: true,
                      render: (s) => formatMoneyStrict(s.remainingClaimAmount, s.valuation.currency),
                    },
                    {
                      key: 'amt',
                      title: '本次直结额',
                      width: 'amount',
                      minWidth: '10.5rem',
                      render: (s) => {
                        const sk = sourceKey(s.valuation.sourceType, s.valuation.sourceId)
                        return (
                          <Field
                            label={`${s.valuation.reference} 直结核销额`}
                            labelVisibility="hidden"
                            value={directSourceAmounts[sk] ?? ''}
                            placeholder="0.00"
                            onChange={(val) =>
                              setDirectSourceAmounts((prev) => ({ ...prev, [sk]: val }))
                            }
                          />
                        )
                      },
                    },
                  ]}
                  rowKey={(s) => sourceKey(s.valuation.sourceType, s.valuation.sourceId)}
                  rows={openDirectSources}
                  tableClassName="richer-table"
                />
              </div>
            ) : null}
          </>
        ) : null}
      </Stack>
    </Drawer>
  )
}
