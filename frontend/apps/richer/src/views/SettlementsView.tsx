import { useDeferredValue, useMemo, useState } from "react"
import { ChoiceSelectControl } from "@trada/ui/choiceSelect"
import { TextAction } from "@trada/ui/controls"
import { SearchField } from "@trada/ui/form"
import { Stack, TableActions } from "@trada/ui/layout"
import { Panel } from "@trada/ui/surfaces"
import { DataTable, TruncatedCell, type DataTableColumn } from "@trada/ui/table"
import { EmptyState } from "@trada/ui/states"
import { richerApi, type Bootstrap, type TradeDeal } from "../api"
import { type Selection } from "../workflowTypes"
import { notify } from "../toast"
import { type BusinessMapTab, dealBusinessPath, formatBusinessDate, formatAmount, labelOfSettlementPeriod, labelOfExecution, businessPortfolioFilterOptions, labelOfDeal, SETTLEMENT_STATUS_LABELS, labelOfOwner, errorMessage } from "../workspaceModel";
import { Status } from "../components/WorkspacePrimitives";

export function SettlementsView({
  boot,
  onNavigateToBusinessDeal,
  onOpen,
  onReload,
}: {
  boot: Bootstrap;
  onNavigateToBusinessDeal: (deal: TradeDeal, tab: BusinessMapTab) => void;
  onOpen: (selection: Selection) => void;
  onReload: () => void;
}) {
  const writable = boot.capabilities.settle;
  const [query, setQuery] = useState("");
  const [businessPortfolioId, setBusinessPortfolioId] = useState("");
  const deferredQuery = useDeferredValue(query.trim().toLowerCase());
  const dealsById = useMemo(() => new Map(boot.deals.map((deal) => [deal.id, deal])), [boot.deals]);
  const periods = useMemo(() => boot.settlementPeriods.filter((period) => { const deal = period.dealId ? dealsById.get(period.dealId) : undefined; const contractNo = period.contractId ? boot.legalContracts.find((c) => c.id === period.contractId)?.contractNumber ?? "" : ""; return (!businessPortfolioId || deal?.businessPortfolioId === businessPortfolioId) && (!deferredQuery || `${deal ? dealBusinessPath(boot, deal) : contractNo || "跨归组合同对账"} ${period.periodStart} ${period.periodEnd}`.toLowerCase().includes(deferredQuery)); }), [boot, businessPortfolioId, dealsById, deferredQuery]);
  return (
    <Stack>
      <Panel title={writable ? "上下游对账规则" : "上下游对账进度"}>
        <p className="richer-guidance">
          {writable
            ? "逐行确认后锁定期间；更正需先重开。"
            : "仅查看本人业务；操作由财务或管理员完成。"}
        </p>
      </Panel>
      <Panel title="合同额外金额">
        {(() => {
          const extraItems = boot.legalContracts.flatMap((contract) => (contract.amountItems ?? []).map((item) => ({ contract, item })));
          return extraItems.length ? (
            <DataTable
              ariaLabel="合同额外金额对账明细"
              tableId="richer.settlements.extra_amounts"
              viewMode="compact"
              columns={[
                { key: "contract", title: "合同", width: "identity", getValue: ({ contract }) => contract.contractNumber, render: ({ contract }) => contract.contractNumber },
                { key: "date", title: "发生日期", width: "date", filterType: "date", getValue: ({ item }) => item.occurredOn, render: ({ item }) => formatBusinessDate(item.occurredOn) },
                { key: "reason", title: "类型 / 原因", width: "wide-content", getValue: ({ item }) => item.reason, render: ({ item }) => <TruncatedCell>{item.reason}</TruncatedCell> },
                {
                  key: "effect",
                  title: "应收应付影响",
                  width: "status",
                  minWidth: "7.5rem",
                  getValue: ({ item }) => item.financialEffect === "increase_receivable" ? "增加应收" : item.financialEffect === "decrease_receivable" ? "减少应收" : item.financialEffect === "increase_payable" ? "增加应付" : "减少应付",
                  render: ({ item }) => item.financialEffect === "increase_receivable" ? "增加应收" : item.financialEffect === "decrease_receivable" ? "减少应收" : item.financialEffect === "increase_payable" ? "增加应付" : "减少应付",
                },
                { key: "amount", title: "金额", width: "amount", numeric: true, filterType: "number", getValue: ({ item }) => item.amount, render: ({ item }) => formatAmount(item.amount, item.currency) },
                { key: "status", title: "状态", width: "status", getValue: ({ item }) => item.status === "expected" ? "预计" : item.status === "confirmed" ? "已确认" : item.status === "received" ? "已收款" : "已付款", render: ({ item }) => item.status === "expected" ? "预计" : item.status === "confirmed" ? "已确认" : item.status === "received" ? "已收款" : "已付款" },
                {
                  key: "link",
                  title: "关联",
                  width: "content",
                  minWidth: "10rem",
                  getValue: ({ item }) => item.settlementPeriodId ? `对账期 ${labelOfSettlementPeriod(boot.settlementPeriods, item.settlementPeriodId)}` : item.executionId ? `订单 ${labelOfExecution(boot.executions, item.executionId, boot.deals)}` : "待关联",
                  render: ({ item }) => item.settlementPeriodId ? `对账期 ${labelOfSettlementPeriod(boot.settlementPeriods, item.settlementPeriodId)}` : item.executionId ? `订单 ${labelOfExecution(boot.executions, item.executionId, boot.deals)}` : "待关联",
                },
              ] satisfies DataTableColumn<(typeof extraItems)[number]>[]}
              rowKey={({ item }) => item.id}
              rows={extraItems}
              stickyFirstColumn
              tableClassName="richer-table"
              viewportClassName="richer-table-scroll"
            />
          ) : <EmptyState title="暂无合同额外金额" message="补偿、违约金、价差或折让登记后，会在这里独立对账。" />;
        })()}
      </Panel>
      <Panel title="对账单周期">
        <p className="richer-guidance">实际收付款以凭证为准。</p>
        <div className="richer-filters"><SearchField ariaLabel="搜索对账" placeholder="搜索业务路径或期间" value={query} onValueChange={setQuery} /><ChoiceSelectControl label="业务组" allLabel="全部业务组" options={businessPortfolioFilterOptions(boot)} selectedValues={businessPortfolioId ? [businessPortfolioId] : []} onSelectedValuesChange={(values) => setBusinessPortfolioId(values[0] ?? "")} sortOptions={false} /></div>
        <DataTable
          ariaLabel="结算周期"
          tableId="richer.settlements.periods"
          viewMode="full"
          columns={[
            {
              key: "deal",
              title: "业务",
              width: "wide-content",
              getValue: (row) => {
                const deal = row.dealId ? boot.deals.find((item) => item.id === row.dealId) : undefined;
                if (deal) return dealBusinessPath(boot, deal);
                if (row.dealId) return labelOfDeal(boot.deals, row.dealId);
                return row.contractId ? `跨归组合同 · ${boot.legalContracts.find((c) => c.id === row.contractId)?.contractNumber ?? "合同对账"}` : "跨归组合同对账";
              },
              render: (row) => {
                const deal = row.dealId ? boot.deals.find((item) => item.id === row.dealId) : undefined;
                const contractNo = row.contractId ? boot.legalContracts.find((contract) => contract.id === row.contractId)?.contractNumber ?? "合同已不可见" : "历史对账（未关联合同）";
                return deal ? <>{dealBusinessPath(boot, deal)}<br /><TextAction onClick={() => onNavigateToBusinessDeal(deal, "settlements")}>进入业务</TextAction><br /><span className="richer-cell-muted">{contractNo}</span></> : <><span>跨归组独立对账</span><br /><span className="richer-cell-muted">{contractNo}</span></>;
              },
            },
            {
              key: "direction",
              title: "方向",
              width: "content",
              minWidth: "9.5rem",
              getValue: (row) => row.direction === "receivable" ? "销售对账（应收）" : "采购对账（应付）",
              render: (row) => row.direction === "receivable" ? "销售对账（应收）" : "采购对账（应付）",
            },
            {
              key: "period",
              title: "期间",
              width: "date",
              minWidth: "12rem",
              filterType: "date",
              getValue: (row) => row.periodStart,
              render: (row) => `${row.periodStart} 至 ${row.periodEnd}`,
            },
            {
              key: "status",
              title: "状态",
              width: "status",
              getValue: (row) => SETTLEMENT_STATUS_LABELS[row.status],
              render: (row) => (
                <Status tone={row.status === "confirmed" ? "positive" : "warning"}>
                  {SETTLEMENT_STATUS_LABELS[row.status]}
                </Status>
              ),
            },
            {
              key: "revisions",
              title: "修订与逐行证据",
              width: "wide-content",
              minWidth: "15rem",
              render: (row) => {
                const currency = boot.deals.find((deal) => deal.id === row.dealId)?.currency;
                return row.revisions.length
                  ? row.revisions.map((revision) => (
                      <details key={revision.id}>
                        <summary>
                          v{revision.revisionNumber}，{" "}
                          {formatAmount(revision.totalConfirmedAmount, currency)}，{" "}
                          {labelOfOwner(boot, revision.confirmedByAuthUserId)}，{" "}
                          {formatBusinessDate(revision.confirmedAt)}
                        </summary>
                        <ul className="richer-evidence-list">
                          {revision.lines.map((line) => (
                            <li key={line.id}>
                              {labelOfExecution(boot.executions, line.executionId, boot.deals)}
                              ：预估 {formatAmount(line.estimatedAmount, currency)} /
                              确认 {formatAmount(line.confirmedAmount, currency)} / 调整{" "}
                              {formatAmount(line.adjustmentAmount, currency)}
                            </li>
                          ))}
                        </ul>
                      </details>
                    ))
                  : "尚未生成确认修订";
              },
            },
            {
              key: "actions",
              title: "操作",
              width: "wide-actions",
              resizable: false,
              render: (row) => writable ? (
                <TableActions>
                  {row.status === "open" || row.status === "reopened" ? (
                    <TextAction
                      onClick={async () => {
                        try {
                          await richerApi.markSettlementUnderReview(row.id);
                          notify("已提交核对", "success");
                          onReload();
                        } catch (cause) {
                          notify(errorMessage(cause), "error");
                        }
                      }}
                    >
                      提交核对
                    </TextAction>
                  ) : null}
                  {row.status === "under_review" ? (
                    <TextAction onClick={() => onOpen({ kind: "confirm", period: row })}>
                      确认
                    </TextAction>
                  ) : null}
                  {row.status === "confirmed" ? (
                    <TextAction onClick={() => onOpen({ kind: "reopen", period: row })}>
                      重开
                    </TextAction>
                  ) : null}
                  {row.status === "reopened" ? (
                    <TextAction onClick={() => onOpen({ kind: "adjustment", period: row })}>
                      新增调整
                    </TextAction>
                  ) : null}
                  {boot.capabilities.uploadDocuments ? <TextAction onClick={() => onOpen({ kind: "document", period: row })}>上传对账单备份</TextAction> : null}
                </TableActions>
              ) : boot.capabilities.uploadDocuments ? (
                <TextAction onClick={() => onOpen({ kind: "document", period: row })}>上传对账单备份</TextAction>
              ) : (
                <span className="richer-cell-muted">只读</span>
              ),
            },
          ] satisfies DataTableColumn<(typeof periods)[number]>[]}
          emptyMessage={writable ? "按合同和应收/应付方向建立期间。" : "暂无本人业务的结算周期。"}
          emptyTitle="暂无结算周期"
          rowKey={(row) => row.id}
          rows={periods}
          stickyFirstColumn
          tableClassName="richer-table"
          viewportClassName="richer-table-scroll"
        />
      </Panel>
    </Stack>
  );
}
