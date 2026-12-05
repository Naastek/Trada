import { errorMessage } from './errorMessage'
import { useEffect, useRef, useState } from "react";
import { Download, Eye, Paperclip, Plus, RefreshCw } from "lucide-react";
import { Button, TextAction } from "@trada/ui/controls";
import { Stack } from "@trada/ui/layout";
import { Panel } from "@trada/ui/surfaces";
import { DataTable, type DataTableColumn } from "@trada/ui/table";
import { EmptyState, ErrorState, LoadingState, StatusBadge, type StatusBadgeTone } from "@trada/ui/states";
import { Modal } from "@trada/ui/surfaces";
import { richerApi, type Bootstrap, type BusinessDocument, type Currency, type SettlementPeriod, type TradeDeal } from "./api";
import type { Selection } from "./workflowTypes";
import { OrderContractLinks } from "./ContractDetails";
import { formatAmount, formatBusinessDate, formatQuantity } from "./workspaceModel";
import "./BusinessDealRecords.css";

type DealRecordsProps = {
  boot: Bootstrap;
  deal: TradeDeal;
  onOpen: (selection: Selection) => void;
  onReload: () => void;
};

type StatusTone = "neutral" | "positive" | "warning";

const settlementLabels: Record<SettlementPeriod["status"], string> = {
  open: "待提交",
  under_review: "核对中",
  confirmed: "已确认",
  reopened: "已重开",
};

const otherCostLabels = {
  freight: "运费",
  warehousing: "仓储费",
  sample: "样品费",
  handling: "装卸费",
  customs: "报关费",
  inspection: "检验费",
  insurance: "保险费",
  commission: "佣金",
  other: "其他成本",
} as const;

const freightBorneLabels = {
  company: "本公司承担",
  supplier: "供应商承担",
  customer: "客户承担",
} as const;

function amount(value?: string | null, currency: Currency | null = null) {
  return formatAmount(value, currency);
}

const quantity = formatQuantity;
const date = formatBusinessDate;

type ExecutionLabelRow = { id: string; reference?: string | null; executionDate?: string | null; quantity?: string | null };

function controlledRecordNumber(id: string, peerIds: string[]) {
  const compact = id.replaceAll("-", "").toUpperCase();
  const prefix = compact.slice(0, 4);
  for (let suffixLength = 2; suffixLength <= compact.length; suffixLength += 1) {
    const candidate = `${prefix}-${compact.slice(-suffixLength)}`;
    const conflicts = peerIds.some((peerId) => peerId !== id && `${peerId.replaceAll("-", "").toUpperCase().slice(0, 4)}-${peerId.replaceAll("-", "").toUpperCase().slice(-suffixLength)}` === candidate);
    if (!conflicts) return candidate;
  }
  return compact;
}
function executionPrimaryLabel(execution: ExecutionLabelRow, dealCode?: string) {
  if (execution.reference?.trim()) return execution.reference.trim();
  return ["未填写订单参考号", date(execution.executionDate), quantity(execution.quantity), dealCode ? `业务 ${dealCode}` : null]
    .filter((value): value is string => Boolean(value))
    .join("，");
}
function executionLabel(execution?: ExecutionLabelRow, dealCode?: string, allExecutions: ExecutionLabelRow[] = []) {
  if (!execution) return "订单已不可见";
  const primary = executionPrimaryLabel(execution, dealCode);
  const peers = allExecutions.filter((row) => executionPrimaryLabel(row, dealCode) === primary);
  return peers.length > 1 ? `${primary}，记录号 ${controlledRecordNumber(execution.id, peers.map((row) => row.id))}` : primary;
}

function failureMessage(cause: unknown) {
  return errorMessage(cause, "请求失败，请稍后重试。");
}

function quantityUnit(boot: Bootstrap, executionId: string) {
  const execution = boot.executions.find((row) => row.id === executionId);
  if (!execution) return "未定单位";
  for (const contract of boot.legalContracts) {
    if (contract.id !== execution.purchaseContractId && contract.id !== execution.saleContractId) continue;
    const basis = contract.executionBases.find((row) => row.id === execution.purchaseExecutionBasisId || row.id === execution.saleExecutionBasisId);
    if (basis?.quantityUnit) return basis.quantityUnit;
    if (contract.quantityUnit) return contract.quantityUnit;
  }
  return "未定单位";
}

function executionCurrency(boot: Bootstrap, executionId: string, direction: "purchase" | "sale") {
  const execution = boot.executions.find((row) => row.id === executionId);
  const contractId = direction === "purchase" ? execution?.purchaseContractId : execution?.saleContractId;
  const basisId = direction === "purchase" ? execution?.purchaseExecutionBasisId : execution?.saleExecutionBasisId;
  const intervalId = direction === "purchase" ? execution?.purchasePriceIntervalId : execution?.salePriceIntervalId;
  const contract = boot.legalContracts.find((row) => row.id === contractId);
  const basis = contract?.executionBases.find((row) => row.id === basisId);
  return basis?.priceIntervals.find((row) => row.id === intervalId)?.currency ?? contract?.currency ?? null;
}

function freightAllocationCurrency(boot: Bootstrap, executionId: string) {
  const execution = boot.executions.find((row) => row.id === executionId);
  if (!execution) return null;
  const saleContract = boot.legalContracts.find((row) => row.id === execution.saleContractId);
  if (saleContract?.currency) return saleContract.currency;
  return boot.deals.find((row) => row.id === execution.dealId)?.currency ?? null;
}

const DEAL_STATUS_TONE_MAP: Record<StatusTone, StatusBadgeTone> = {
  neutral: "neutral",
  positive: "ok",
  warning: "warning",
};

function Status({ tone = "neutral", children }: { tone?: StatusTone; children: React.ReactNode }) {
  return <StatusBadge indicator="icon" tone={DEAL_STATUS_TONE_MAP[tone]}>{children}</StatusBadge>;
}

export function BusinessDealOrders({ boot, deal, onOpen }: DealRecordsProps) {
  const executions = boot.executions.filter((row) => row.dealId === deal.id);
  const executionIds = new Set(executions.map((row) => row.id));
  const costs = boot.otherCosts.filter((row) =>
    row.dealId === deal.id ||
    (row.orderAllocations ?? []).some((a) => Boolean(a.legacyExecutionId && executionIds.has(a.legacyExecutionId))),
  );
  const migratedFreightIds = new Set(costs.map((c) => c.legacyFreightOrderId).filter((id): id is string => Boolean(id)));
  const freightAllocations = boot.freightOrders
    .filter((freight) => !migratedFreightIds.has(freight.id))
    .flatMap((freight) => freight.allocations
      .filter((allocation) => executionIds.has(allocation.executionId))
      .map((allocation) => ({ freight, allocation, execution: executions.find((row) => row.id === allocation.executionId) })));
  const links = new Map(boot.contractLinks.filter((link) => link.dealId === deal.id).map((link) => [link.id, link]));
  const contracts = new Map(boot.legalContracts.map((contract) => [contract.id, contract]));
  const editable = deal.status === "active";

  return <Stack>
    <Panel title="订单记录" actions={boot.capabilities.recordExecutions && editable ? <Button icon={<Plus size={15} />} variant="primary" onClick={() => onOpen({ kind: "execution", deal })}>登记订单</Button> : undefined}>
      <DataTable
        ariaLabel="当前业务订单"
        tableId="richer.deal_records.orders"
        viewMode="compact"
        columns={[
          {
            key: "order",
            title: "订单 / 来源",
            width: "wide-content",
            getValue: (row) => executionLabel(row, deal.code, executions),
            render: (row) => (
              <>
                <strong>{executionLabel(row, deal.code, executions)}</strong><br />
                <span className="richer-cell-muted">订单执行，已过账</span>
                <OrderContractLinks row={row} contracts={boot.legalContracts} onOpen={onOpen} />
              </>
            ),
          },
          { key: "date", title: "日期", width: "date", render: (row) => date(row.executionDate) },
          { key: "quantity", title: "数量", width: "quantity", numeric: true, render: (row) => `${quantity(row.quantity)} ${quantityUnit(boot, row.id)}` },
          { key: "revenue", title: "预估销售额", width: "amount", numeric: true, render: (row) => amount(row.profitSnapshot?.revenueAmount, executionCurrency(boot, row.id, "sale")) },
          { key: "purchaseCost", title: "预估采购成本", width: "amount", numeric: true, render: (row) => amount(row.profitSnapshot?.purchaseCostAmount, executionCurrency(boot, row.id, "purchase")) },
          {
            key: "currency",
            title: "币种",
            width: "content",
            render: (row) => {
              const saleCurrency = executionCurrency(boot, row.id, "sale");
              const purchaseCurrency = executionCurrency(boot, row.id, "purchase");
              return saleCurrency || purchaseCurrency ? `销售 ${saleCurrency ?? "未记录"} / 采购 ${purchaseCurrency ?? "未记录"}` : "未记录";
            },
          },
        ] satisfies DataTableColumn<(typeof executions)[number]>[]}
        emptyMessage="当前业务登记订单后，数量、收入和采购成本会在这里按订单显示。"
        emptyTitle="暂无订单"
        rowKey={(row) => row.id}
        rows={executions}
        stickyFirstColumn
        tableClassName="richer-table richer-deal-records__table"
        viewportClassName="richer-table-scroll"
      />
    </Panel>
    <Panel title="当前业务费用" actions={boot.capabilities.recordFreight && editable && executions.length ? <Button icon={<Plus size={15} />} onClick={() => onOpen({ kind: "freight", deal })}>录入运费</Button> : undefined}>
      {(() => {
        type ExpenseRow =
          | { kind: "freight"; key: string; freight: (typeof freightAllocations)[number]["freight"]; allocation: (typeof freightAllocations)[number]["allocation"]; execution: (typeof freightAllocations)[number]["execution"] }
          | { kind: "cost"; key: string; cost: (typeof costs)[number] };
        const expenseRows: ExpenseRow[] = [
          ...freightAllocations.map(({ freight, allocation, execution }) => ({ kind: "freight" as const, key: `${freight.id}-${allocation.id}`, freight, allocation, execution })),
          ...costs.map((cost) => ({ kind: "cost" as const, key: cost.id, cost })),
        ];
        return expenseRows.length ? (
          <DataTable
            ariaLabel="当前业务费用"
            tableId="richer.deal_records.costs"
            viewMode="compact"
            columns={[
              {
                key: "item",
                title: "费用 / 来源",
                width: "wide-content",
                getValue: (entry) => entry.kind === "freight" ? `运费 ${entry.freight.reference}` : `${entry.cost.label} ${otherCostLabels[entry.cost.costType]}`,
                render: (entry) => entry.kind === "freight" ? (
                  <><strong>运费，{entry.freight.reference}</strong><br /><span className="richer-cell-muted">物流单分摊，{freightBorneLabels[entry.freight.borneBy]}</span></>
                ) : (
                  <>
                    <strong>{entry.cost.code ? `${entry.cost.code} · ` : ""}{entry.cost.label}</strong><br />
                    <span className="richer-cell-muted">
                      {otherCostLabels[entry.cost.costType]}
                      {entry.cost.borneBy ? ` · ${freightBorneLabels[entry.cost.borneBy]}` : ""}
                      {` · ${entry.cost.entries.length} 条流水`}
                    </span>
                  </>
                ),
              },
              {
                key: "target",
                title: "关联订单或合同",
                width: "wide-content",
                render: (entry) => {
                  if (entry.kind === "freight") return executionLabel(entry.execution, deal.code, executions);
                  if (entry.cost.allocationScope === "order_allocated") {
                    return `按订单分摊（${entry.cost.orderAllocations?.length ?? 0} 笔）`;
                  }
                  const link = entry.cost.contractLinkId ? links.get(entry.cost.contractLinkId) : undefined;
                  const purchase = entry.cost.purchaseContractId ? contracts.get(entry.cost.purchaseContractId)?.contractNumber ?? "采购合同已不可见" : null;
                  const sale = entry.cost.saleContractId ? contracts.get(entry.cost.saleContractId)?.contractNumber ?? "销售合同已不可见" : null;
                  return link && purchase && sale ? `${purchase} ↔ ${sale}` : entry.cost.contractLinkId ? "背靠背关系已不可见" : "项目直接费用";
                },
              },
              {
                key: "period",
                title: "日期或周期",
                width: "date",
                render: (entry) => entry.kind === "freight" ? "按数量分摊" : (
                  <>
                    {date(entry.cost.periodStart)} 至 {date(entry.cost.periodEnd)}<br />
                    {entry.cost.expectedPaymentDate
                      ? <span className="richer-cell-muted">预计付款 {date(entry.cost.expectedPaymentDate)}</span>
                      : (!entry.cost.borneBy || entry.cost.borneBy === "company")
                        ? <Status tone="warning">缺预计付款日</Status>
                        : <span className="richer-cell-muted">—</span>}
                  </>
                ),
              },
              {
                key: "amount",
                title: "金额",
                width: "amount",
                numeric: true,
                render: (entry) => {
                  if (entry.kind === "freight") {
                    const currency = freightAllocationCurrency(boot, entry.allocation.executionId);
                    return <>{amount(entry.allocation.amount, currency)}<br /><span className="richer-cell-muted">{currency ?? "币种未记录"}</span></>;
                  }
                  return <><strong>{amount(entry.cost.effectiveAmount, entry.cost.currency)}</strong><br /><span className="richer-cell-muted">预估 {amount(entry.cost.estimatedAmount, entry.cost.currency)} / 实际 {amount(entry.cost.actualAmount, entry.cost.currency)}</span></>;
                },
              },
              {
                key: "status",
                title: "状态 / 操作",
                width: "actions",
                resizable: false,
                render: (entry) => {
                  if (entry.kind === "freight") {
                    return <Status tone={entry.freight.borneBy === "company" ? "positive" : "neutral"}>{entry.freight.borneBy === "company" ? "本业务已分摊" : "仅记录分摊，不计本公司成本"}</Status>;
                  }
                  const link = entry.cost.contractLinkId ? links.get(entry.cost.contractLinkId) : undefined;
                  return (
                    <>
                      <Status tone={entry.cost.status === "reconciled" ? "positive" : "warning"}>{entry.cost.status === "estimated" ? "预估待对账" : entry.cost.status === "actual" ? "已登记实际" : "已冲抵"}</Status>
                      {entry.cost.status === "estimated" && editable && boot.capabilities.manageContracts ? <><br /><TextAction onClick={() => onOpen({ kind: "otherCostReconcile", otherCost: entry.cost, ...(link ? { contractLink: link } : { deal }) })}>核实实际并冲抵</TextAction></> : null}
                    </>
                  );
                },
              },
            ] satisfies DataTableColumn<ExpenseRow>[]}
            rowKey={(entry) => entry.key}
            rows={expenseRows}
            stickyFirstColumn
            tableClassName="richer-table richer-deal-records__table"
            viewportClassName="richer-table-scroll"
          />
        ) : <EmptyState title="暂无当前业务费用" message="登记订单后可录入运费；其他成本必须先绑定本业务的背靠背合同关系。" />;
      })()}
      {boot.capabilities.manageContracts && editable && links.size ? <div className="richer-deal-records__actions">{[...links.values()].map((link) => <TextAction key={link.id} onClick={() => onOpen({ kind: "otherCost", contractLink: link })}>为 {contracts.get(link.purchaseContractId)?.contractNumber ?? "采购合同"} ↔ {contracts.get(link.saleContractId)?.contractNumber ?? "销售合同"} 追加其他成本</TextAction>)}</div> : null}
    </Panel>
  </Stack>;
}

export function BusinessDealSettlements({ boot, deal, onOpen, onReload }: DealRecordsProps) {
  const [submittingId, setSubmittingId] = useState<string | null>(null);
  const submittingRef = useRef(false);
  const [failure, setFailure] = useState<{ row: SettlementPeriod; message: string } | null>(null);
  const periods = boot.settlementPeriods.filter((row) => row.dealId === deal.id);
  const executions = new Map(boot.executions.filter((row) => row.dealId === deal.id).map((row) => [row.id, row]));
  const contracts = new Map(boot.legalContracts.filter((row) => row.dealId === deal.id).map((row) => [row.id, row]));
  const editable = boot.capabilities.settle && deal.status === "active";
  const submitReview = async (row: SettlementPeriod) => {
    if (submittingRef.current) return;
    submittingRef.current = true;
    setFailure(null); setSubmittingId(row.id);
    try { await richerApi.markSettlementUnderReview(row.id); onReload(); }
    catch (cause) { setFailure({ row, message: failureMessage(cause) }); }
    finally { submittingRef.current = false; setSubmittingId(null); }
  };

  return <Stack>
    <Panel title="当前业务对账" actions={editable ? <Button icon={<Plus size={15} />} variant="primary" onClick={() => onOpen({ kind: "settlement", deal })}>创建对账</Button> : undefined}>
      {failure ? <ErrorState message={failure.message} action={<Button disabled={submittingId !== null} icon={<RefreshCw size={15} />} onClick={() => void submitReview(failure.row)} loading={submittingId === failure.row.id}>重试提交核对</Button>} /> : null}
      <DataTable
        ariaLabel="当前业务对账期"
        tableId="richer.deal_records.settlements"
        viewMode="compact"
        columns={[
          {
            key: "direction",
            title: "方向 / 合同",
            width: "wide-content",
            getValue: (period) => `${period.direction === "receivable" ? "下游应收" : "上游应付"} ${period.contractId ? contracts.get(period.contractId)?.contractNumber ?? "" : ""}`,
            render: (period) => (
              <>
                <strong>{period.direction === "receivable" ? "下游应收" : "上游应付"}</strong><br />
                <span className="richer-cell-muted">{period.contractId ? contracts.get(period.contractId)?.contractNumber ?? "合同已不可见" : "历史对账（未关联合同）"}</span>
              </>
            ),
          },
          { key: "period", title: "对账期间", width: "date", render: (period) => `${date(period.periodStart)} 至 ${date(period.periodEnd)}` },
          { key: "status", title: "状态", width: "status", render: (period) => <Status tone={period.status === "confirmed" ? "positive" : "warning"}>{settlementLabels[period.status]}</Status> },
          {
            key: "revisions",
            title: "修订与逐行证据",
            width: "wide-content",
            render: (period) => {
              const currency = period.contractId ? contracts.get(period.contractId)?.currency ?? null : null;
              return period.revisions.length ? period.revisions.map((revision) => <details key={revision.id}><summary>v{revision.revisionNumber}，{amount(revision.totalConfirmedAmount, currency)}，{date(revision.confirmedAt)}</summary><ul className="richer-evidence-list">{revision.lines.map((line) => <li key={line.id}>{executionLabel(executions.get(line.executionId), deal.code, [...executions.values()])}：预估 {amount(line.estimatedAmount, currency)} / 确认 {amount(line.confirmedAmount, currency)} / 调整 {amount(line.adjustmentAmount, currency)}</li>)}</ul></details>) : <span className="richer-cell-muted">尚未形成确认修订</span>;
            },
          },
          {
            key: "actions",
            title: "操作",
            width: "actions",
            resizable: false,
            render: (period) => (
              <div className="richer-deal-records__row-actions">
                {editable && (period.status === "open" || period.status === "reopened") ? <TextAction disabled={submittingId !== null} onClick={() => void submitReview(period)}>{submittingId === period.id ? "正在提交…" : "提交核对"}</TextAction> : null}
                {editable && period.status === "under_review" ? <TextAction onClick={() => onOpen({ kind: "confirm", period })}>确认</TextAction> : null}
                {editable && period.status === "confirmed" ? <TextAction onClick={() => onOpen({ kind: "reopen", period })}>重开</TextAction> : null}
                {editable && period.status === "reopened" ? <TextAction onClick={() => onOpen({ kind: "adjustment", period })}>新增调整</TextAction> : null}
                {boot.capabilities.uploadDocuments ? <TextAction onClick={() => onOpen({ kind: "document", period })}>上传对账附件</TextAction> : null}
                {!editable && !boot.capabilities.uploadDocuments ? <span className="richer-cell-muted">只读</span> : null}
              </div>
            ),
          },
        ] satisfies DataTableColumn<(typeof periods)[number]>[]}
        emptyMessage={editable ? "按合同和应收或应付方向创建对账期。" : "暂无可查看的对账期。"}
        emptyTitle="暂无当前业务对账期"
        rowKey={(period) => period.id}
        rows={periods}
        stickyFirstColumn
        tableClassName="richer-table richer-deal-records__table"
        viewportClassName="richer-table-scroll"
      />
    </Panel>
  </Stack>;
}

export function BusinessDealDocuments({ boot, deal, onOpen }: DealRecordsProps) {
  const [failure, setFailure] = useState<{ document: BusinessDocument; action: "preview" | "download"; message: string } | null>(null);
  const [previewTarget, setPreviewTarget] = useState<{ document: BusinessDocument; retry: number } | null>(null);
  const [preview, setPreview] = useState<{ document: BusinessDocument; url: string } | null>(null);
  const contracts = boot.legalContracts.filter((row) => row.dealId === deal.id);
  const executions = boot.executions.filter((row) => row.dealId === deal.id);
  const periods = boot.settlementPeriods.filter((row) => row.dealId === deal.id);
  const contractIds = new Set(contracts.map((row) => row.id));
  const executionIds = new Set(executions.map((row) => row.id));
  const periodIds = new Set(periods.map((row) => row.id));
  const related = boot.documents.filter((document) => (document.linkedType === "trade_deal" && document.linkedId === deal.id) || (document.linkedType === "legal_contract" && contractIds.has(document.linkedId)) || (document.linkedType === "execution" && executionIds.has(document.linkedId)) || (document.linkedType === "settlement_period" && periodIds.has(document.linkedId))).map((document) => ({ document, owner: document.linkedType === "trade_deal" ? "当前业务" : document.linkedType === "legal_contract" ? `合同，${contracts.find((row) => row.id === document.linkedId)?.contractNumber ?? "已不可见"}` : document.linkedType === "execution" ? `订单，${executionLabel(executions.find((row) => row.id === document.linkedId), deal.code, executions)}` : `对账，${periods.find((row) => row.id === document.linkedId)?.periodStart ?? "已不可见"}` }));
  useEffect(() => {
    const controller = new AbortController();
    let objectUrl: string | undefined;
    setPreview(null);
    if (!previewTarget) return () => controller.abort();
    void richerApi.downloadDocument(previewTarget.document.id).then((blob) => {
      if (controller.signal.aborted) return;
      objectUrl = URL.createObjectURL(blob);
      setPreview({ document: previewTarget.document, url: objectUrl });
    }).catch((cause) => {
      if (!controller.signal.aborted) setFailure({ document: previewTarget.document, action: "preview", message: failureMessage(cause) });
    });
    return () => { controller.abort(); if (objectUrl) URL.revokeObjectURL(objectUrl); };
  }, [previewTarget]);
  const download = async (document: BusinessDocument) => {
    setFailure(null);
    try {
      const blob = await richerApi.downloadDocument(document.id);
      const url = URL.createObjectURL(blob);
      const anchor = window.document.createElement("a"); anchor.href = url; anchor.download = document.fileName; anchor.click();
      window.setTimeout(() => URL.revokeObjectURL(url), 0);
    } catch (cause) { setFailure({ document, action: "download", message: failureMessage(cause) }); }
  };

  return <Stack>
    <Panel title="关联资料" actions={boot.capabilities.uploadDocuments && deal.status === "active" ? <Button icon={<Paperclip size={15} />} variant="primary" onClick={() => onOpen({ kind: "document", deal })}>上传业务资料</Button> : undefined}>
      {failure?.action === "download" ? <ErrorState message={failure.message} action={<Button icon={<RefreshCw size={15} />} onClick={() => void download(failure.document)}>重试下载</Button>} /> : null}
      {related.length ? <DataTable
        ariaLabel="当前业务关联资料"
        tableId="richer.deal_records.related"
        viewMode="compact"
        columns={[
          {
            key: "file",
            title: "文件",
            width: "wide-content",
            getValue: ({ document }) => document.fileName,
            render: ({ document }) => (
              <>
                <strong>{document.fileName}</strong><br />
                <span className="richer-cell-muted">{document.documentKind === "main_contract" ? "正式合同主件" : document.documentKind === "reconciliation_statement" ? "对账单" : "业务附件"}</span>
              </>
            ),
          },
          { key: "owner", title: "归属", width: "content", render: ({ owner }) => owner },
          {
            key: "version",
            title: "版本 / 状态",
            width: "status",
            render: ({ document }) => (
              <>
                v{document.version}，<Status tone={document.isCurrent ? "positive" : "neutral"}>{document.isCurrent ? "当前版本" : "历史版本"}</Status>
                {document.documentKind === "main_contract" && document.isCurrent ? <div className="richer-cell-muted">已归档主件不可在此替换</div> : null}
              </>
            ),
          },
          {
            key: "actions",
            title: "操作",
            width: "actions",
            resizable: false,
            render: ({ document }) => (
              <div className="richer-deal-records__row-actions">
                <TextAction icon={<Eye size={15} />} onClick={() => { setFailure(null); setPreviewTarget({ document, retry: 0 }); }}>预览</TextAction>
                <TextAction icon={<Download size={15} />} onClick={() => void download(document)}>下载</TextAction>
              </div>
            ),
          },
        ] satisfies DataTableColumn<(typeof related)[number]>[]}
        rowKey={({ document }) => document.id}
        rows={related}
        stickyFirstColumn
        tableClassName="richer-table richer-deal-records__table"
        viewportClassName="richer-table-scroll"
      /> : <EmptyState title="暂无关联资料" message="上传业务资料，或在合同、订单和对账期中补充附件后，会在此处汇总。" />}
    </Panel>
    <Modal mobilePresentation="sheet" open={Boolean(previewTarget)} title={previewTarget ? `预览：${previewTarget.document.fileName}` : "预览资料"} onClose={() => { setPreviewTarget(null); setFailure(null); }}>
      {failure?.action === "preview" ? <ErrorState message={failure.message} action={<Button icon={<RefreshCw size={15} />} onClick={() => previewTarget && setPreviewTarget({ ...previewTarget, retry: previewTarget.retry + 1 })}>重试预览</Button>} /> : !preview ? <LoadingState motif="document" message="正在载入原件…" /> : preview.document.mimeType.startsWith("image/") ? <img className="richer-deal-records__preview-image" src={preview.url} alt={preview.document.fileName} /> : <iframe className="richer-deal-records__preview-frame" src={preview.url} title={`原件预览：${preview.document.fileName}`} />}
    </Modal>
  </Stack>;
}
