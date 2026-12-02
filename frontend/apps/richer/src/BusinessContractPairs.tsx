import { errorMessage } from './errorMessage'
import type { MouseEvent as ReactMouseEvent, ReactNode } from "react";
import { folioReferenceLabel } from './folioReferenceLabel';
import { Plus } from "lucide-react";
import { Button, TextAction } from "@trada/ui/controls";
import { EmptyState, StatusBadge, type StatusBadgeTone } from "@trada/ui/states";
import { HelpTip } from "@trada/ui/surfaces";
import { DataTable, type DataTableColumn } from "@trada/ui/table";
import type {
  Bootstrap,
  BusinessDocument,
  ContractLink,
  Currency,
  Execution,
  LegalContract,
  OtherCostItem,
  SettlementPeriod,
} from "./api";
import { richerApi } from "./api";
import type { Selection } from "./workflowTypes";
import { ContractPairProfit } from "./ContractPairProfitPanel";
import { notify } from "./toast";
import { formatAmount, formatBusinessDate, formatQuantity, labelOfProduct } from "./workspaceModel";
import "./BusinessContractPairs.css";

type ContractActionHandler = (
  contract: LegalContract,
  anchor: HTMLElement,
  event?: ReactMouseEvent<HTMLElement>,
  initialFocus?: boolean,
) => void;

type LinkedPairGroup = {
  kind: "linked";
  key: string;
  link: ContractLink;
  purchase?: LegalContract;
  sale?: LegalContract;
};

type UnlinkedPairGroup = {
  kind: "unlinked";
  key: string;
  contracts: LegalContract[];
  invalidLinkCount: number;
};

export type ContractPairGroup = LinkedPairGroup | UnlinkedPairGroup;

const entryStatusLabels: Record<LegalContract["entryStatus"], string> = {
  draft: "录入草稿",
  completed: "录入完成",
};

const dateStatusLabels: Record<LegalContract["dateStatus"], string> = {
  pending: "待生效",
  active: "有效期内",
  expired: "已到期",
  terminated: "已终止",
  rescinded: "已解约",
};

const executionStatusLabels: Record<LegalContract["executionStatus"], string> = {
  no_basis: "无执行依据",
  no_current_price: "当前无价格",
  executable: "可执行",
  quantity_exhausted: "数量已用尽",
  stopped: "已停止",
};

const documentKindLabels: Record<BusinessDocument["documentKind"], string> = {
  main_contract: "正式合同",
  quotation: "报价单",
  addendum: "补充协议",
  order: "确认订单",
  supporting: "附件",
  reconciliation_statement: "对账单",
};

const basisSourceLabels = {
  contract: "合同正文",
  quotation: "报价单",
  addendum: "补充协议",
  confirmed_order: "确认订单",
} as const;

const settlementStatusLabels: Record<SettlementPeriod["status"], string> = {
  open: "待核对",
  under_review: "核对中",
  confirmed: "已确认",
  reopened: "已重开",
};

const otherCostLabels: Record<OtherCostItem["costType"], string> = {
  freight: "运费",
  warehousing: "仓储费",
  sample: "样品费",
  handling: "装卸费",
  customs: "报关费",
  inspection: "检验费",
  insurance: "保险费",
  commission: "佣金",
  other: "其他成本",
};

const date = formatBusinessDate;
const quantity = formatQuantity;

function amount(value?: string | null, currency?: Currency | null) {
  return formatAmount(value, currency);
}

function frozenName(contract: LegalContract, table: 'parties' | 'own_entities' | 'products', id: string | null) { return folioReferenceLabel(contract.revisions.find(item => item.revisionNumber === contract.currentRevision)?.folioReferences, table, id); }
function partyName(boot: Bootstrap, contract: LegalContract) {
  return frozenName(contract, 'parties', contract.partyId) ?? boot.parties.find((party) => party.id === contract.partyId)?.name ?? "历史合同未记录相对方";
}

function ownEntityName(boot: Bootstrap, contract: LegalContract) {
  const frozen = frozenName(contract, 'own_entities', contract.ownEntityId);
  if (frozen) return frozen;
  const entity = boot.ownEntities.find((item) => item.id === contract.ownEntityId);
  return entity ? entity.shortName || entity.name : "历史合同未记录抬头";
}

async function downloadDocument(document: BusinessDocument) {
  try {
    const blob = await richerApi.downloadDocument(document.id);
    const url = URL.createObjectURL(blob);
    const anchor = window.document.createElement("a");
    anchor.href = url;
    anchor.download = document.fileName;
    anchor.click();
    window.setTimeout(() => URL.revokeObjectURL(url), 0);
  } catch (cause) {
    notify(errorMessage(cause, "资料下载失败，请稍后重试。"), "error");
  }
}

function productNames(boot: Bootstrap, contract: LegalContract) {
  const names = contract.productIds.map((id) => frozenName(contract, 'products', id) ?? labelOfProduct(boot.products, id)).filter((name): name is string => Boolean(name));
  return names.length ? names.join("、") : "待补产品";
}

function isVisibleContract(contract: LegalContract | undefined, visibleIds: Set<string>) {
  return Boolean(contract && visibleIds.has(contract.id));
}

/** A filtered contract may lead to a link whose counterpart remains outside the current business scope. */
// eslint-disable-next-line react-refresh/only-export-components
export function groupContractPairs(boot: Bootstrap, contracts: LegalContract[]): ContractPairGroup[] {
  const visibleIds = new Set(contracts.map((contract) => contract.id));
  const byId = new Map(boot.legalContracts.map((contract) => [contract.id, contract]));
  const matchingLinks = boot.contractLinks.filter((link) => visibleIds.has(link.purchaseContractId) || visibleIds.has(link.saleContractId));
  const validLinks = matchingLinks.filter((link) => {
    const purchase = byId.get(link.purchaseContractId);
    const sale = byId.get(link.saleContractId);
    return purchase?.direction === "purchase" && sale?.direction === "sale" && purchase.dealId === link.dealId && sale.dealId === link.dealId;
  });
  const linkedIds = new Set(validLinks.flatMap((link) => [link.purchaseContractId, link.saleContractId]));
  const paired = validLinks.map((link) => ({
    kind: "linked" as const,
    key: `link:${link.id}`,
    link,
    purchase: byId.get(link.purchaseContractId),
    sale: byId.get(link.saleContractId),
  }));
  const unlinked = contracts.filter((contract) => !linkedIds.has(contract.id));
  const invalidLinkCount = matchingLinks.length - validLinks.length;
  return unlinked.length ? [...paired, { kind: "unlinked", key: "unlinked", contracts: unlinked, invalidLinkCount }] : paired;
}

const PAIR_STATUS_TONE_MAP: Record<"neutral" | "positive" | "warning" | "critical", StatusBadgeTone> = {
  neutral: "neutral",
  positive: "ok",
  warning: "warning",
  critical: "danger",
};

function Status({ tone = "neutral", children }: { tone?: "neutral" | "positive" | "warning" | "critical"; children: ReactNode }) {
  return <StatusBadge indicator="icon" tone={PAIR_STATUS_TONE_MAP[tone]}>{children}</StatusBadge>;
}

function MoreRecords({ children, remaining }: { children: ReactNode; remaining: number }) {
  if (!remaining) return null;
  return <li className="richer-contract-pairs__more"><details><summary>查看另外 {remaining} 条</summary>{children}</details></li>;
}

function RecordList({ label, children, count }: { label: string; children: ReactNode[]; count: number }) {
  const first = children.slice(0, 3);
  const rest = children.slice(3);
  return <section className="richer-contract-pairs__record-group">
    <h5>{label}<span>{count} 条</span></h5>
    {count ? <ul>{first}{rest.length ? <MoreRecords remaining={rest.length}><ul>{rest}</ul></MoreRecords> : null}</ul> : <p>暂无记录</p>}
  </section>;
}

function priceText(contract: LegalContract) {
  if (!contract.quantity) return contract.contractStructure === "framework" ? "框架合同，价格由执行依据维护" : "合同正文未约定价格";
  const price = contract.pricingMode === "total_amount"
    ? `总价 ${amount(contract.totalAmount, contract.currency)}`
    : `单价 ${amount(contract.unitPrice, contract.currency)}${contract.quantityUnit ? ` / ${contract.quantityUnit}` : ""}`;
  return `${quantity(contract.quantity)} ${contract.quantityUnit ?? "未定单位"}，${price}`;
}

function intervalText(interval: LegalContract["executionBases"][number]["priceIntervals"][number], unit: string | null) {
  const price = interval.pricingMode === "total_amount"
    ? `总价 ${amount(interval.totalAmount, interval.currency)}`
    : `单价 ${amount(interval.unitPrice, interval.currency)}${unit ? ` / ${unit}` : ""}`;
  return `${date(interval.startDate)} 至 ${date(interval.endDate)}，${price}`;
}

function ContractFacts({ boot, contract, pairLinkCount }: { boot: Bootstrap; contract: LegalContract; pairLinkCount: number }) {
  const documents = boot.documents.filter((document) => document.linkedType === "legal_contract" && document.linkedId === contract.id);
  const settlements = boot.settlementPeriods.filter((period) => period.contractId === contract.id && period.dealId === contract.dealId);
  const bases = contract.executionBases ?? [];
  const intervals = bases.flatMap((basis) => basis.priceIntervals.map((interval) => ({ basis, interval })));
  const scopeNotice = pairLinkCount > 1 ? "该合同已复用在多个背靠背关系；以下为合同范围资料，不按本组重复分摊。" : "以下资料、执行依据、价格与对账为当前合同范围。";
  return <details className="richer-contract-pairs__facts" open>
    <summary>已录入资料与执行信息</summary>
    <p className="richer-contract-pairs__scope-note">{scopeNotice}</p>
    <div className="richer-contract-pairs__records">
      <RecordList label="资料" count={documents.length}>
        {documents.map((document) => <li key={document.id}>{documentKindLabels[document.documentKind]}，<button className="richer-link-button" onClick={() => void downloadDocument(document)} type="button">{document.fileName}{document.isCurrent ? "（当前）" : ""}</button>，v{document.version}</li>)}
      </RecordList>
      <RecordList label="执行依据" count={bases.length}>
        {bases.map((basis) => <li key={basis.id}>{basis.basisNumber}，{basisSourceLabels[basis.sourceType]}，{basis.entryStatus === "draft" ? "草稿" : basis.entryStatus === "applied" ? "已形成价格变更" : `剩余 ${quantity(basis.remainingQuantity)} ${basis.quantityUnit ?? ""}`}</li>)}
      </RecordList>
      <RecordList label="价格区间" count={intervals.length}>
        {intervals.map(({ basis, interval }) => {
          const source = boot.documents.find((document) => document.id === interval.sourceDocumentId);
          return <li key={interval.id}>{basis.basisNumber}，{intervalText(interval, basis.quantityUnit)}，{interval.entryStatus === "completed" ? "已完成" : "草稿"}，{source ? <button className="richer-link-button" onClick={() => void downloadDocument(source)} type="button">来源：{source.fileName}</button> : "来源资料当前不可见"}</li>;
        })}
      </RecordList>
      <RecordList label="合同金额事项" count={(contract.amountItems ?? []).length}>
        {(contract.amountItems ?? []).map((item) => <li key={item.id}>{date(item.occurredOn)}，{{ increase_receivable: "增加应收", decrease_receivable: "减少应收", increase_payable: "增加应付", decrease_payable: "减少应付" }[item.financialEffect]} {amount(item.amount, item.currency)}，{item.status === "expected" ? "预估" : item.status === "confirmed" ? "已确认" : "已收付"}，{item.reason} {(() => { const evidence = boot.documents.find(document => document.id === item.evidenceDocumentId); return evidence ? <TextAction onClick={() => void downloadDocument(evidence)}>凭证：{evidence.fileName}</TextAction> : null; })()}</li>)}
      </RecordList>
      <RecordList label="对账期" count={settlements.length}>
        {settlements.map((period) => <li key={period.id}>{date(period.periodStart)} 至 {date(period.periodEnd)}，{period.direction === "receivable" ? "应收" : "应付"}，{settlementStatusLabels[period.status]}</li>)}
      </RecordList>
    </div>
  </details>;
}

function ContractCell({
  boot,
  contract,
  visible,
  pairLinkCount,
  canOpenActions,
  activeContractId,
  onOpenActions,
  missingLabel = "对向合同当前不可见",
}: {
  boot: Bootstrap;
  contract?: LegalContract;
  visible: boolean;
  pairLinkCount: number;
  canOpenActions: boolean;
  activeContractId?: string;
  onOpenActions: ContractActionHandler;
  missingLabel?: string;
}) {
  if (!contract) return <div className="richer-contract-pairs__missing">{missingLabel}</div>;
  const entryStatus = contract.entryStatus ?? (contract.status === "draft" ? "draft" : "completed");
  const dateStatus = contract.dateStatus ?? (contract.status === "effective" ? "active" : contract.status === "expired" ? "expired" : contract.status === "terminated" ? "terminated" : "pending");
  const executionStatus = contract.executionStatus ?? (contract.status === "effective" ? "executable" : "stopped");
  const actionable = visible && canOpenActions;
  return <article className="richer-contract-pairs__contract" data-menu-open={activeContractId === contract.id || undefined}>
    <header
      aria-controls={activeContractId === contract.id ? "richer-contract-row-menu" : undefined}
      aria-expanded={actionable ? activeContractId === contract.id : undefined}
      aria-haspopup={actionable ? "menu" : undefined}
      aria-label={actionable ? `打开合同 ${contract.contractNumber} 操作` : undefined}
      data-actionable={actionable || undefined}
      onClick={actionable ? (event) => onOpenActions(contract, event.currentTarget, event) : undefined}
      onKeyDown={actionable ? (event) => {
        if (event.target !== event.currentTarget || (event.key !== "Enter" && event.key !== " ")) return;
        event.preventDefault();
        onOpenActions(contract, event.currentTarget, undefined, true);
      } : undefined}
      role={actionable ? "button" : undefined}
      tabIndex={actionable ? 0 : undefined}
    >
      <div><h4>{contract.contractNumber}</h4><span>更新于 {date(contract.updatedAt)}</span></div>
      {!visible ? <Status tone="neutral">关联对向合同</Status> : null}
    </header>
    <div className="richer-contract-pairs__statuses" aria-label="合同状态">
      <Status tone={entryStatus === "completed" ? "positive" : "warning"}>{entryStatusLabels[entryStatus]}</Status>
      <Status tone={dateStatus === "active" ? "positive" : dateStatus === "pending" ? "warning" : "neutral"}>{dateStatusLabels[dateStatus]}</Status>
      <Status tone={executionStatus === "executable" ? "positive" : executionStatus === "stopped" ? "neutral" : "warning"}>{executionStatusLabels[executionStatus]}</Status>
    </div>
    <dl className="richer-contract-pairs__terms">
      <div><dt>相对方</dt><dd>{partyName(boot, contract)}</dd></div>
      <div><dt>我方主体</dt><dd>{ownEntityName(boot, contract)}</dd></div>
      <div><dt>产品</dt><dd>{productNames(boot, contract)}</dd></div>
      <div><dt>数量与价格</dt><dd>{priceText(contract)}</dd></div>
      <div><dt>币种与税口径</dt><dd>{contract.currency ?? "未定币种"}，{contract.taxBasis === "tax_inclusive" ? "含税" : contract.taxBasis === "tax_exclusive" ? "未税" : "待补税口径"}{contract.taxRate ? `，税率 ${contract.taxRate}%` : ""}</dd></div>
      <div><dt>履行区间</dt><dd>{date(contract.executionStartDate)} 至 {date(contract.executionEndDate)}</dd></div>
      <div><dt>{contract.direction === "purchase" ? "付款条件" : "收款条件"}</dt><dd>{contract.paymentDays === null ? "待补账期" : `${contract.paymentDays} 天`}</dd></div>
      <div><dt>交付与价格口径</dt><dd>{contract.priceBasis === "delivered" ? "到货价" : contract.priceBasis === "ex_works" ? "出厂价" : "待补"}</dd></div>
    </dl>
    <ContractFacts boot={boot} contract={contract} pairLinkCount={pairLinkCount} />
  </article>;
}

function PairExecutions({ boot, link }: { boot: Bootstrap; link: ContractLink }) {
  const executions = boot.executions.filter((execution) => execution.dealId === link.dealId && execution.purchaseContractId === link.purchaseContractId && execution.saleContractId === link.saleContractId);
  return <details className="richer-contract-pairs__pair-executions" open>
    <summary>本背靠背关联的订单执行 <span>{executions.length} 条</span></summary>
    {executions.length ? <DataTable
      ariaLabel="背靠背订单执行记录"
      tableId="richer.business_pairs.executions"
      viewMode="compact"
      columns={[
        { key: "reference", title: "订单参考", width: "identity", getValue: (execution) => execution.reference.trim() || "未填写订单参考号", render: (execution) => execution.reference.trim() || "未填写订单参考号" },
        { key: "date", title: "执行日期", width: "date", filterType: "date", getValue: (execution) => execution.executionDate, render: (execution) => date(execution.executionDate) },
        { key: "quantity", title: "数量", width: "quantity", numeric: true, filterType: "number", getValue: (execution) => execution.quantity, render: (execution) => `${quantity(execution.quantity)} ${executionUnit(boot, execution)}` },
        { key: "status", title: "订单状态", width: "status", getValue: () => "已过账", render: () => "已过账" },
      ] satisfies DataTableColumn<Execution>[]}
      rowKey={(execution) => execution.id}
      rows={executions}
      stickyFirstColumn
      viewportClassName="richer-contract-pairs__inner-scroll"
      viewportProps={{ "aria-label": "背靠背订单执行记录", tabIndex: 0 }}
    /> : <EmptyState title={null} message="暂无同时关联本采购与销售合同的订单；合同范围内的其他订单不会列入本组。" />}
  </details>;
}

function executionUnit(boot: Bootstrap, execution: Execution) {
  const purchase = boot.legalContracts.find((contract) => contract.id === execution.purchaseContractId && contract.dealId === execution.dealId);
  const revision = purchase?.revisions.find((item) => item.id === execution.purchaseContractRevisionId);
  const basis = purchase?.executionBases.find((item) => item.id === execution.purchaseExecutionBasisId);
  return execution.purchaseExecutionBasisId ? basis?.quantityUnit ?? "未记录冻结单位" : revision?.quantityUnit ?? "未记录冻结单位";
}

function PairCosts({ boot, link, onOpen }: { boot: Bootstrap; link: ContractLink; onOpen: (selection: Selection) => void }) {
  const costs = boot.otherCosts.filter((cost) => cost.contractLinkId === link.id && cost.dealId === link.dealId && cost.purchaseContractId === link.purchaseContractId && cost.saleContractId === link.saleContractId);
  const deal = boot.deals.find((item) => item.id === link.dealId);
  const readOnly = deal?.status !== "active";
  const canManageCosts = boot.capabilities.manageContracts && !readOnly;
  return <section className="richer-contract-pairs__costs" aria-label="本背靠背关系其他成本">
    <header><div><h4>其他成本</h4><p>费用按本背靠背关系归集，预估、实际和冲抵独立于双方合同条款。</p></div>{canManageCosts ? <Button icon={<Plus size={15} />} variant="secondary" onClick={() => onOpen({ kind: "otherCost", contractLink: link })}>追加其他成本</Button> : null}</header>
    {readOnly ? <p className="richer-contract-pairs__scope-note">当前业务已关闭，成本记录仅供查阅。</p> : null}
    {costs.length ? <DataTable
      ariaLabel="背靠背其他成本"
      tableId="richer.business_pairs.costs"
      viewMode="compact"
      columns={[
        {
          key: "item",
          title: "费用项目",
          width: "wide-content",
          getValue: (cost) => `${cost.label} ${otherCostLabels[cost.costType]}`,
          render: (cost) => (
            <>
              <strong>{cost.label}</strong><br />
              <span className="richer-cell-muted">{otherCostLabels[cost.costType]}，{cost.currency}</span>
              <details>
                <summary>费用流水，{cost.entries.length} 条</summary>
                <ul>{cost.entries.map(entry => { const evidence = boot.documents.find(document => document.id === entry.evidenceDocumentId); return <li key={entry.id}>{date(entry.occurredOn)}，{{ estimate: "预估", actual: "实际", offset: "冲抵" }[entry.entryType]} {amount(entry.amount, cost.currency)} {evidence ? <TextAction onClick={() => void downloadDocument(evidence)}>凭证：{evidence.fileName}</TextAction> : null}</li>; })}</ul>
              </details>
            </>
          ),
        },
        { key: "period", title: "周期", width: "date", render: (cost) => `${date(cost.periodStart)} 至 ${date(cost.periodEnd)}` },
        { key: "estimated", title: "预估", width: "amount", numeric: true, render: (cost) => amount(cost.estimatedAmount, cost.currency) },
        { key: "actual", title: "实际", width: "amount", numeric: true, render: (cost) => cost.status === "estimated" ? "—" : amount(cost.actualAmount, cost.currency) },
        { key: "effective", title: "当前口径", width: "amount", numeric: true, render: (cost) => amount(cost.effectiveAmount, cost.currency) },
        {
          key: "status",
          title: "状态 / 操作",
          width: "actions",
          resizable: false,
          render: (cost) => (
            <>
              <Status tone={cost.status === "reconciled" ? "positive" : "warning"}>{cost.status === "estimated" ? "预估待对账" : cost.status === "actual" ? "已登记实际" : "已冲抵"}</Status>
              {cost.status === "estimated" && canManageCosts ? <><br /><TextAction onClick={() => onOpen({ kind: "otherCostReconcile", otherCost: cost, contractLink: link })}>登记实际并冲抵</TextAction></> : null}
            </>
          ),
        },
      ] satisfies DataTableColumn<OtherCostItem>[]}
      rowKey={(cost) => cost.id}
      rows={costs}
      stickyFirstColumn
      viewportClassName="richer-contract-pairs__inner-scroll"
      viewportProps={{ "aria-label": "背靠背其他成本", tabIndex: 0 }}
    /> : <EmptyState title={null} message="暂无其他成本记录。" />}
  </section>;
}

export function BusinessContractPairs({
  boot,
  contracts,
  canOpenActions,
  activeContractId,
  onOpenActions,
  onOpen,
}: {
  boot: Bootstrap;
  contracts: LegalContract[];
  canOpenActions: boolean;
  activeContractId?: string;
  onOpenActions: ContractActionHandler;
  onOpen: (selection: Selection) => void;
}) {
  const visibleIds = new Set(contracts.map((contract) => contract.id));
  const groups = groupContractPairs(boot, contracts);
  if (!groups.length) return null;
  return <div className="richer-contract-pairs">
    {groups.map((group) => {
      if (group.kind === "unlinked") return <section className="richer-contract-pairs__group" key={group.key} aria-labelledby="richer-unlinked-contracts-heading">
        <header className="richer-contract-pairs__group-heading"><div><h3 id="richer-unlinked-contracts-heading">尚未关联的合同</h3><p>{group.invalidLinkCount ? `发现 ${group.invalidLinkCount} 条方向、业务范围或端点不一致的关联记录；系统未将其用于展示或计算，请在合同操作中修正。` : "建立明确的采购与销售关系后，才会展示本组执行、成本与利润。"}</p></div><span>{group.contracts.length} 份</span></header>
        <ContractTable label="尚未关联的合同" groups={group.contracts.map((contract) => ({ purchase: contract.direction === "purchase" ? contract : undefined, sale: contract.direction === "sale" ? contract : undefined, key: contract.id, purchaseLinkCount: 0, saleLinkCount: 0 }))} boot={boot} visibleIds={visibleIds} canOpenActions={canOpenActions} activeContractId={activeContractId} onOpenActions={onOpenActions} missingLabel="尚未关联" />
      </section>;
      const pairLinkCount = (contractId: string | undefined) => contractId ? boot.contractLinks.filter((link) => link.purchaseContractId === contractId || link.saleContractId === contractId).length : 0;
      const headingId = `richer-contract-pair-${group.link.id}`;
      return <section className="richer-contract-pairs__group" key={group.key} aria-labelledby={headingId}>
        <header className="richer-contract-pairs__group-heading"><div><h3 id={headingId}>{group.purchase?.contractNumber ?? "采购合同不可见"} <span aria-hidden="true">↔</span> {group.sale?.contractNumber ?? "销售合同不可见"} <HelpTip label="背靠背关系归集说明" content="双方条款并排对照；订单、成本与利润仅按本条明确关系归集。" /></h3></div><span>关系已建立</span></header>
        <ContractTable label={`${group.purchase?.contractNumber ?? "采购"}与${group.sale?.contractNumber ?? "销售"}背靠背关系`} groups={[{ key: group.link.id, purchase: group.purchase, sale: group.sale, purchaseLinkCount: pairLinkCount(group.purchase?.id), saleLinkCount: pairLinkCount(group.sale?.id) }]} boot={boot} visibleIds={visibleIds} canOpenActions={canOpenActions} activeContractId={activeContractId} onOpenActions={onOpenActions} />
        <PairExecutions boot={boot} link={group.link} />
        <ContractPairProfit boot={boot} link={group.link} />
        <PairCosts boot={boot} link={group.link} onOpen={onOpen} />
      </section>;
    })}
  </div>;
}

function ContractTable({
  label,
  groups,
  boot,
  visibleIds,
  canOpenActions,
  activeContractId,
  onOpenActions,
  missingLabel,
}: {
  label: string;
  groups: Array<{ key: string; purchase?: LegalContract; sale?: LegalContract; purchaseLinkCount: number; saleLinkCount: number }>;
  boot: Bootstrap;
  visibleIds: Set<string>;
  canOpenActions: boolean;
  activeContractId?: string;
  onOpenActions: ContractActionHandler;
  missingLabel?: string;
}) {
  return <DataTable
    ariaLabel={label}
    tableId="richer.business_pairs.contracts"
    viewMode="compact"
    columns={[
      {
        key: "purchase",
        title: "采购合同，上游",
        width: "wide-content",
        getValue: (group) => group.purchase?.contractNumber ?? "",
        render: (group) => <ContractCell boot={boot} contract={group.purchase} visible={isVisibleContract(group.purchase, visibleIds)} pairLinkCount={group.purchaseLinkCount} canOpenActions={canOpenActions} activeContractId={activeContractId} onOpenActions={onOpenActions} missingLabel={missingLabel} />,
      },
      {
        key: "sale",
        title: "销售合同，下游",
        width: "wide-content",
        getValue: (group) => group.sale?.contractNumber ?? "",
        render: (group) => <ContractCell boot={boot} contract={group.sale} visible={isVisibleContract(group.sale, visibleIds)} pairLinkCount={group.saleLinkCount} canOpenActions={canOpenActions} activeContractId={activeContractId} onOpenActions={onOpenActions} missingLabel={missingLabel} />,
      },
    ] satisfies DataTableColumn<(typeof groups)[number]>[]}
    rowKey={(group) => group.key}
    rows={groups}
    stickyFirstColumn={false}
    tableClassName="richer-contract-pairs__table"
    viewportClassName="richer-contract-pairs__scroll"
    viewportProps={{ "aria-label": label, tabIndex: 0 }}
  />;
}
