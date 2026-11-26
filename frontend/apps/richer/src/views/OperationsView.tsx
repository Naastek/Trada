import { useDeferredValue, useMemo, useState } from "react"
import { ChoiceSelectControl } from "@trada/ui/choiceSelect"
import { TextAction } from "@trada/ui/controls"
import { SearchField } from "@trada/ui/form"
import { Stack } from "@trada/ui/layout"
import { Panel } from "@trada/ui/surfaces"
import { EmptyState } from "@trada/ui/states"
import { TruncatedCell, type DataTableColumnSpec } from "@trada/ui/table"
import { folioReferenceLabel } from '../folioReferenceLabel';
import { type Bootstrap, type Execution, type LegalContract, type TradeDeal } from "../api"
import { type BusinessMapTab, dealBusinessPath, businessPortfolioFilterOptions, labelOfParty, formatAmount, labelOfDeal, formatBusinessDate, formatQuantity } from "../workspaceModel";
import { OrderContractLinks } from "../ContractDetails";
import type { Selection } from "../workflowTypes";
import { Table } from "../components/WorkspacePrimitives";

const BORNE_LABELS: Record<"company" | "supplier" | "customer", string> = {
  company: "本公司承担",
  supplier: "供应商承担",
  customer: "客户承担",
};

export function OperationsView({ boot, onOpen, onNavigateToBusinessDeal }: { boot: Bootstrap; onOpen?: (selection: Selection) => void; onNavigateToBusinessDeal: (deal: TradeDeal, tab: BusinessMapTab) => void }) {
  const [query, setQuery] = useState("");
  const [businessPortfolioId, setBusinessPortfolioId] = useState("");
  const deferredQuery = useDeferredValue(query.trim().toLowerCase());
  const dealsById = useMemo(() => new Map(boot.deals.map((deal) => [deal.id, deal])), [boot.deals]);
  const executions = useMemo(() => boot.executions.filter((execution) => { const deal = execution.dealId ? dealsById.get(execution.dealId) : undefined; return (!businessPortfolioId || deal?.businessPortfolioId === businessPortfolioId) && (!deferredQuery || `${deal ? dealBusinessPath(boot, deal) : execution.dealId ?? ""} ${execution.reference}`.toLowerCase().includes(deferredQuery)); }), [boot, businessPortfolioId, dealsById, deferredQuery]);
  return (
    <Stack>
      <Panel title="订单记录">
        <div className="richer-filters"><SearchField ariaLabel="搜索订单" placeholder="搜索业务路径或订单号" value={query} onValueChange={setQuery} /><ChoiceSelectControl label="业务组" allLabel="全部业务组" options={businessPortfolioFilterOptions(boot)} selectedValues={businessPortfolioId ? [businessPortfolioId] : []} onSelectedValuesChange={(values) => setBusinessPortfolioId(values[0] ?? "")} sortOptions={false} /></div>
        <ExecutionTable rows={executions} deals={boot.deals} legalContracts={boot.legalContracts} boot={boot} onOpen={onOpen} onNavigateToBusinessDeal={onNavigateToBusinessDeal} />
      </Panel>
      <Panel
        title="运费与成本分摊"
      >
        <FreightTable boot={boot} />
      </Panel>
    </Stack>
  );
}

const FREIGHT_COLUMNS: readonly DataTableColumnSpec[] = [
  { key: "reference", width: "identity" },
  { key: "carrier", width: "content", minWidth: "10rem" },
  { key: "borneBy", width: "status", minWidth: "7.5rem" },
  { key: "amount", width: "amount" },
  { key: "allocations", width: "wide-content", minWidth: "15rem" },
]

const EXECUTION_COLUMNS: readonly DataTableColumnSpec[] = [
  { key: "date", width: "date" },
  { key: "deal", width: "wide-content" },
  { key: "basis", width: "wide-content" },
  { key: "quantity", width: "quantity" },
  { key: "margin", width: "amount", minWidth: "9.5rem" },
  { key: "revision", width: "status" },
]

function FreightTable({ boot }: { boot: Bootstrap }) {
  return boot.freightOrders.length ? (
    <Table columns={FREIGHT_COLUMNS} label="运费单">
      <thead>
        <tr>
          <th>运费单号</th>
          <th>物流商</th>
          <th>承担方</th>
          <th>金额</th>
          <th>分摊明细</th>
        </tr>
      </thead>
      <tbody>
        {boot.freightOrders.map((row) => {
          const currency = boot.deals.find((deal) => deal.id === boot.executions.find((execution) => execution.id === row.allocations[0]?.executionId)?.dealId)?.currency;
          return (
          <tr key={row.id}>
            <td>{row.reference}</td>
            <td>{folioReferenceLabel(row.folioReferences, 'parties', row.carrierPartyId) ?? labelOfParty(boot.parties, row.carrierPartyId)}</td>
            <td>{BORNE_LABELS[row.borneBy]}</td>
            <td>{formatAmount(row.amount, currency)}</td>
            <td>
              <TruncatedCell>
                {row.allocations
                  .map(
                    (allocation) =>
                      `${labelOfDeal(
                        boot.deals,
                        boot.executions.find(
                          (execution) => execution.id === allocation.executionId,
                        )?.dealId ?? "",
                      )}，${formatAmount(allocation.amount, currency)}`,
                  )
                  .join("；")}
              </TruncatedCell>
            </td>
          </tr>
        );})}
      </tbody>
    </Table>
  ) : (
    <EmptyState
      title="暂无运费单"
      message="登记订单后可录入运费。"
    />
  );
}

function ExecutionTable({
  rows,
  deals,
  legalContracts,
  boot,
  onOpen,
  onNavigateToBusinessDeal,
}: {
  rows: Execution[];
  deals: TradeDeal[];
  legalContracts: LegalContract[];
  boot?: Bootstrap;
  onOpen?: (selection: Selection) => void;
  onNavigateToBusinessDeal?: (deal: TradeDeal, tab: BusinessMapTab) => void;
}) {
  const contractRevisionLabel = (row: Execution) => {
    if (row.purchaseContractRevisionId && row.saleContractRevisionId) {
      const purchaseRevision = legalContracts
        .find((contract) => contract.id === row.purchaseContractId)
        ?.revisions.find((revision) => revision.id === row.purchaseContractRevisionId)?.revisionNumber;
      const saleRevision = legalContracts
        .find((contract) => contract.id === row.saleContractId)
        ?.revisions.find((revision) => revision.id === row.saleContractRevisionId)?.revisionNumber;
      return `采购合同 v${purchaseRevision ?? '—'} / 销售合同 v${saleRevision ?? '—'}`;
    }
    return row.termsVersion == null ? '历史条款未记录' : `历史条款 v${row.termsVersion}`;
  };

  return rows.length ? (
    <Table columns={EXECUTION_COLUMNS} label="订单记录">
      <thead>
        <tr>
          <th>执行日期</th>
          <th>业务</th>
          <th>执行依据</th>
          <th>数量</th>
          <th>快照预估毛利</th>
          <th>快照版本</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.id}>
            <td>{formatBusinessDate(row.executionDate)}</td>
            <td>{(() => { const deal = row.dealId ? deals.find((item) => item.id === row.dealId) : undefined; return deal && boot ? <>{dealBusinessPath(boot, deal)}<br />{onNavigateToBusinessDeal ? <TextAction onClick={() => onNavigateToBusinessDeal(deal, "orders")}>进入业务</TextAction> : null}</> : row.dealId ? labelOfDeal(deals, row.dealId) : "未归组履约"; })()}</td>
            <td>{onOpen && (row.purchaseContractId || row.saleContractId) ? <OrderContractLinks row={row} contracts={legalContracts} onOpen={onOpen} /> : contractRevisionLabel(row)}</td>
            <td>{formatQuantity(row.quantity)}</td>
            <td>{formatAmount(row.profitSnapshot.contributionMarginAmount, deals.find((deal) => deal.id === row.dealId)?.currency)}</td>
            <td>v{row.profitSnapshot.revision}</td>
          </tr>
        ))}
      </tbody>
    </Table>
  ) : (
    <EmptyState
      title="暂无订单记录"
      message="登记订单后显示明细。"
    />
  );
}
