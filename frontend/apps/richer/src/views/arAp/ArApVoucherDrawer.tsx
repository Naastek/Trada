import { useEffect, useState } from 'react'
import { CopyButton, SegmentedControl } from '@trada/ui/controls'
import { Stack } from '@trada/ui/layout'
import { EmptyState } from '@trada/ui/states'
import { Drawer, Panel } from '@trada/ui/surfaces'
import { DataTable, type DataTableColumn } from '@trada/ui/table'
import type { Bootstrap } from '../../api'
import type { ArApInvoice, ArApPayment, ArApStatement, SourceLedgerRow } from '../../arApApi'
import { TradeLineageCanvas } from '../../components/lineage/TradeLineageCanvas'
import { Status } from '../../components/WorkspacePrimitives'
import type { LineageAnchorTarget } from '../../lineageApi'
import { formatBusinessDate } from '../../workspaceModel'
import {
  contractDisplay,
  dealDisplay,
  directionLabel,
  formatMoneyStrict,
  INVOICE_STATUS_META,
  ownEntityDisplay,
  partyDisplay,
  PAYMENT_STATUS_META,
  SOURCE_TYPE_LABELS,
  STATEMENT_STATUS_META,
  VALUATION_STATUS_LABELS,
} from './arApHelpers'

export function ArApVoucherDrawer({
  boot,
  source,
  statements,
  invoices,
  payments,
  open,
  onClose,
}: {
  boot: Bootstrap
  source: SourceLedgerRow | null
  statements: ArApStatement[]
  invoices: ArApInvoice[]
  payments: ArApPayment[]
  open: boolean
  onClose: () => void
}) {
  const [drawerTab, setDrawerTab] = useState<'voucher' | 'lineage'>('voucher')
  useEffect(() => {
    setDrawerTab('voucher')
  }, [source?.valuation.sourceType, source?.valuation.sourceId, open])

  if (!source) {
    return (
      <Drawer open={open} title="源单凭证下钻" width={720} onClose={onClose}>
        <EmptyState title="未选择源单" message="请先在台账中选择一条单据。" />
      </Drawer>
    )
  }

  const val = source.valuation
  const lineageAnchor: LineageAnchorTarget | null =
    val.sourceType === 'execution_sale' || val.sourceType === 'execution_purchase'
      ? { anchorType: 'execution', anchorId: val.sourceId, title: val.reference }
      : val.sourceType === 'other_cost_item'
        ? { anchorType: 'business_cost', anchorId: val.sourceId, title: val.reference }
        : val.sourceType === 'contract_amount_item'
          ? { anchorType: 'contract_amount_item', anchorId: val.sourceId, title: val.reference }
          : val.legalContractId
            ? { anchorType: 'contract', anchorId: val.legalContractId, title: val.reference }
            : val.dealId
              ? { anchorType: 'deal', anchorId: val.dealId, title: val.reference }
              : null
  const linkedStatement = source.statementId
    ? statements.find((st) => st.id === source.statementId) ?? null
    : null

  const linkedInvoices = invoices.filter(
    (inv) =>
      inv.status !== 'voided' &&
      inv.allocations.some(
        (alloc) => alloc.sourceType === val.sourceType && alloc.sourceId === val.sourceId,
      ),
  )

  const linkedInvoiceIds = new Set(linkedInvoices.map((inv) => inv.id))
  const relatedPaymentRows = payments.flatMap((payment) =>
    payment.allocations
      .filter((alloc) => {
        if (!alloc.isActive) return false
        if (alloc.sourceType === val.sourceType && alloc.sourceId === val.sourceId) return true
        if (alloc.invoiceId && linkedInvoiceIds.has(alloc.invoiceId)) return true
        if (
          alloc.explicitSourceBreakdown?.some(
            (b) => b.sourceType === val.sourceType && b.sourceId === val.sourceId,
          )
        ) {
          return true
        }
        return false
      })
      .map((alloc) => ({ payment, alloc })),
  )

  const stmtMeta = linkedStatement
    ? STATEMENT_STATUS_META[linkedStatement.status] ?? { label: linkedStatement.status, tone: 'neutral' as const }
    : null

  return (
    <Drawer
      open={open}
      title={`源单凭证下钻 · ${val.reference}`}
      width={drawerTab === 'lineage' ? 960 : 780}
      onClose={onClose}
    >
      <Stack>
        {lineageAnchor ? (
          <div>
            <SegmentedControl
              ariaLabel="凭证抽屉视图切换"
              options={[
                { value: 'voucher', label: '凭证明细' },
                { value: 'lineage', label: '链路透视' },
              ]}
              value={drawerTab}
              onChange={setDrawerTab}
            />
          </div>
        ) : null}

        {drawerTab === 'lineage' && lineageAnchor ? (
          <TradeLineageCanvas
            anchorType={lineageAnchor.anchorType}
            anchorId={lineageAnchor.anchorId}
            initialTitle={lineageAnchor.title}
          />
        ) : (
        <>
        <Panel title="单据与核算口径">
          <div className="richer-arap-summary-bar">
            <span>方向：{directionLabel(val.direction)} · {SOURCE_TYPE_LABELS[val.sourceType]}</span>
            <span>我方：{ownEntityDisplay(boot, val.ownEntityId)}</span>
            <span>往来方：{partyDisplay(boot, val.partyId)}</span>
            <span>合同：{contractDisplay(boot, val.legalContractId)}</span>
            <span>归组：{dealDisplay(boot, val.dealId)}</span>
          </div>
          <div className="richer-arap-currency-card__metrics" style={{ marginTop: 10 }}>
            <div>
              <span className="richer-cell-muted">核算状态</span>
              <div>
                <Status tone={val.valuationStatus === 'ready' ? 'positive' : 'warning'}>
                  {VALUATION_STATUS_LABELS[val.valuationStatus]}
                </Status>
              </div>
            </div>
            <div>
              <span className="richer-cell-muted">有效应结金额</span>
              <div><strong>{formatMoneyStrict(source.effectiveBillableAmount, val.currency)}</strong></div>
            </div>
            <div>
              <span className="richer-cell-muted">净开票 / 未开票</span>
              <div>
                <strong>{formatMoneyStrict(source.netInvoicedAmount, val.currency)}</strong>
                <span className="richer-cell-muted"> / {formatMoneyStrict(source.unbilledAmount, val.currency)}</span>
              </div>
            </div>
            <div>
              <span className="richer-cell-muted">已核销 / 剩余债权</span>
              <div>
                <strong>{formatMoneyStrict(source.settledOnSourceAmount, val.currency)}</strong>
                <span className="richer-cell-muted"> / {formatMoneyStrict(source.remainingClaimAmount, val.currency)}</span>
              </div>
            </div>
          </div>
        </Panel>

        <Panel title="关联账期对账单">
          {linkedStatement && stmtMeta ? (
            <div className="richer-arap-summary-bar">
              <span className="richer-arap-code-cell">
                <strong>{linkedStatement.code}</strong>
                <CopyButton value={linkedStatement.code} label="复制对账单号" />
              </span>
              <span>账期：{formatBusinessDate(linkedStatement.periodStart)} 至 {formatBusinessDate(linkedStatement.periodEnd)}</span>
              <span>确认额：{formatMoneyStrict(source.confirmedLineAmount, linkedStatement.currency)}</span>
              <Status tone={stmtMeta.tone}>{stmtMeta.label}</Status>
            </div>
          ) : (
            <EmptyState title="尚未进入对账单" message="该单据当前未归属任何有效账期对账单。" />
          )}
        </Panel>

        <Panel title={`关联发票（${linkedInvoices.length} 张）`}>
          {linkedInvoices.length === 0 ? (
            <EmptyState title="暂无关联发票" message="该单据尚未关联已入账或期初导入的发票。" />
          ) : (
            <DataTable
              ariaLabel="源单关联发票明细"
              tableId="richer.arap.voucher.invoices"
              viewMode="compact"
              columns={[
                {
                  key: 'code',
                  title: '系统编号',
                  width: 'identity',
                  render: (inv) => inv.code,
                },
                {
                  key: 'invoiceNumber',
                  title: '发票号码',
                  width: 'wide-content',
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
                  render: (inv) => (inv.issueDate ? formatBusinessDate(inv.issueDate) : '待核'),
                },
                {
                  key: 'allocated',
                  title: '分摊本单金额',
                  width: 'amount',
                  numeric: true,
                  render: (inv) => {
                    const matchedAlloc = inv.allocations.find(
                      (a) => a.sourceType === val.sourceType && a.sourceId === val.sourceId,
                    )
                    return formatMoneyStrict(matchedAlloc?.allocatedAmount ?? null, inv.currency)
                  },
                },
                {
                  key: 'status',
                  title: '状态',
                  width: 'status',
                  render: (inv) => {
                    const meta = INVOICE_STATUS_META[inv.status] ?? { label: inv.status, tone: 'neutral' as const }
                    return <Status tone={meta.tone}>{meta.label}</Status>
                  },
                },
              ] satisfies DataTableColumn<ArApInvoice>[]}
              rowKey={(inv) => inv.id}
              rows={linkedInvoices}
              tableClassName="richer-table"
            />
          )}
        </Panel>

        <Panel title={`关联收付款核销流水（${relatedPaymentRows.length} 笔）`}>
          {relatedPaymentRows.length === 0 ? (
            <EmptyState title="暂无收付款核销记录" message="尚未发生与该单据或关联发票匹配的收付款核销。" />
          ) : (
            <DataTable
              ariaLabel="源单关联收付款明细"
              tableId="richer.arap.voucher.payments"
              viewMode="compact"
              columns={[
                {
                  key: 'code',
                  title: '流水号',
                  width: 'identity',
                  render: ({ payment }) => payment.code,
                },
                {
                  key: 'date',
                  title: '生效日',
                  width: 'date',
                  render: ({ alloc }) => formatBusinessDate(alloc.effectiveDate),
                },
                {
                  key: 'kind',
                  title: '核销路径',
                  width: 'content',
                  render: ({ alloc, payment }) =>
                    payment.sourceChannel === 'erp_opening_import'
                      ? '期初已核销结转'
                      : alloc.targetKind === 'invoice'
                        ? '按发票核销'
                        : alloc.targetKind === 'payment_refund'
                          ? '退款冲减'
                          : '订单直结核销',
                },
                {
                  key: 'amount',
                  title: '核销金额',
                  width: 'amount',
                  numeric: true,
                  render: ({ alloc, payment }) => formatMoneyStrict(alloc.allocatedAmount, payment.currency),
                },
                {
                  key: 'status',
                  title: '状态',
                  width: 'status',
                  render: ({ payment }) => {
                    const meta = PAYMENT_STATUS_META[payment.status] ?? { label: payment.status, tone: 'neutral' as const }
                    return <Status tone={meta.tone}>{meta.label}</Status>
                  },
                },
              ] satisfies DataTableColumn<(typeof relatedPaymentRows)[number]>[]}
              rowKey={({ alloc }) => alloc.id}
              rows={relatedPaymentRows}
              tableClassName="richer-table"
            />
          )}
        </Panel>
        </>
        )}
      </Stack>
    </Drawer>
  )
}
