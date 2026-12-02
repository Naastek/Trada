import { useDeferredValue, useMemo, useState } from "react"
import { ChoiceSelectControl } from "@trada/ui/choiceSelect"
import { TextAction } from "@trada/ui/controls"
import { SearchField } from "@trada/ui/form"
import { Stack } from "@trada/ui/layout"
import { Panel } from "@trada/ui/surfaces"
import { EmptyState } from "@trada/ui/states"
import { DataTable, TruncatedCell, type DataTableColumn } from "@trada/ui/table"
import { folioReferenceLabel } from '../folioReferenceLabel';
import { type Bootstrap, type Execution, type LegalContract, type TradeDeal } from "../api"
import { type BusinessMapTab, dealBusinessPath, businessPortfolioFilterOptions, labelOfParty, formatAmount, labelOfDeal, formatBusinessDate, formatQuantity } from "../workspaceModel";
import { OrderContractLinks } from "../ContractDetails";
import type { Selection } from "../workflowTypes";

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

function FreightTable({ boot }: { boot: Bootstrap }) {
  const columns: DataTableColumn<Bootstrap["freightOrders"][number]>[] = [
    { key: "reference", title: "运费单号", width: "identity", render: (row) => row.reference },
    {
      key: "carrier",
      title: "物流商",
      width: "content",
      minWidth: "10rem",
      getValue: (row) => folioReferenceLabel(row.folioReferences, 'parties', row.carrierPartyId) ?? labelOfParty(boot.parties, row.carrierPartyId),
      render: (row) => folioReferenceLabel(row.folioReferences, 'parties', row.carrierPartyId) ?? labelOfParty(boot.parties, row.carrierPartyId),
    },
    { key: "borneBy", title: "承担方", width: "status", minWidth: "7.5rem", getValue: (row) => BORNE_LABELS[row.borneBy], render: (row) => BORNE_LABELS[row.borneBy] },
    {
      key: "amount",
      title: "金额",
      width: "amount",
      numeric: true,
      render: (row) => {
        const currency = boot.deals.find((deal) => deal.id === boot.executions.find((execution) => execution.id === row.allocations[0]?.executionId)?.dealId)?.currency;
        return formatAmount(row.amount, currency);
      },
    },
    {
      key: "allocations",
      title: "分摊明细",
      width: "wide-content",
      minWidth: "15rem",
      render: (row) => {
        const currency = boot.deals.find((deal) => deal.id === boot.executions.find((execution) => execution.id === row.allocations[0]?.executionId)?.dealId)?.currency;
        return (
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
        );
      },
    },
  ];
  return boot.freightOrders.length ? (
    <DataTable ariaLabel="运费单" columns={columns} rowKey={(row) => row.id} rows={boot.freightOrders} stickyFirstColumn tableClassName="richer-table" tableId="richer.operations.freight_orders" viewMode="full" viewportClassName="richer-table-scroll" />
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

  // 订单利润按订单冻结的合同版本币种展示；双方币种不一致为 MIXED，取不到时由 formatAmount 标注「币种待补」，不猜人民币。
  const executionCurrency = (row: Execution) => {
    const frozenRevision = (contractId: string | null, revisionId: string | null) => legalContracts
      .find((contract) => contract.id === contractId)
      ?.revisions.find((revision) => revision.id === revisionId);
    const purchaseCurrency = frozenRevision(row.purchaseContractId, row.purchaseContractRevisionId)?.currency ?? null;
    const saleCurrency = frozenRevision(row.saleContractId, row.saleContractRevisionId)?.currency ?? null;
    if (purchaseCurrency && saleCurrency && purchaseCurrency !== saleCurrency) return 'MIXED' as const;
    return saleCurrency
      ?? purchaseCurrency
      ?? (row.purchaseContractRevisionId || row.saleContractRevisionId ? null : deals.find((deal) => deal.id === row.dealId)?.currency)
      ?? null;
  };

  const columns: DataTableColumn<Execution>[] = [
    { key: "date", title: "执行日期", width: "date", filterType: "date", getValue: (row) => row.executionDate, render: (row) => formatBusinessDate(row.executionDate) },
    {
      key: "deal",
      title: "业务",
      width: "wide-content",
      getValue: (row) => {
        const deal = row.dealId ? deals.find((item) => item.id === row.dealId) : undefined;
        return deal && boot ? dealBusinessPath(boot, deal) : row.dealId ? labelOfDeal(deals, row.dealId) : "未归组履约";
      },
      render: (row) => {
        const deal = row.dealId ? deals.find((item) => item.id === row.dealId) : undefined;
        return deal && boot ? <>{dealBusinessPath(boot, deal)}<br />{onNavigateToBusinessDeal ? <TextAction onClick={() => onNavigateToBusinessDeal(deal, "orders")}>进入业务</TextAction> : null}</> : row.dealId ? labelOfDeal(deals, row.dealId) : "未归组履约";
      },
    },
    {
      key: "basis",
      title: "执行依据",
      width: "wide-content",
      getValue: (row) => contractRevisionLabel(row),
      render: (row) => onOpen && (row.purchaseContractId || row.saleContractId) ? <OrderContractLinks row={row} contracts={legalContracts} onOpen={onOpen} /> : contractRevisionLabel(row),
    },
    { key: "quantity", title: "数量", width: "quantity", numeric: true, filterType: "number", getValue: (row) => row.quantity, render: (row) => formatQuantity(row.quantity) },
    {
      key: "margin",
      title: "快照预估毛利",
      width: "amount",
      minWidth: "9.5rem",
      numeric: true,
      filterType: "number",
      getValue: (row) => row.profitSnapshot.contributionMarginAmount,
      render: (row) => formatAmount(row.profitSnapshot.contributionMarginAmount, executionCurrency(row)),
    },
    { key: "revision", title: "快照版本", width: "status", getValue: (row) => `v${row.profitSnapshot.revision}`, render: (row) => `v${row.profitSnapshot.revision}` },
  ];

  return rows.length ? (
    <DataTable ariaLabel="订单记录" columns={columns} rowKey={(row) => row.id} rows={rows} stickyFirstColumn tableClassName="richer-table" tableId="richer.operations.orders" viewMode="full" viewportClassName="richer-table-scroll" />
  ) : (
    <EmptyState
      title="暂无订单记录"
      message="登记订单后显示明细。"
    />
  );
}
