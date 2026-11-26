import { useDeferredValue, useMemo, useState } from "react"
import { ChoiceSelectControl } from "@trada/ui/choiceSelect"
import { TextAction } from "@trada/ui/controls"
import { SearchField } from "@trada/ui/form"
import { Stack, TableActions } from "@trada/ui/layout"
import { Panel } from "@trada/ui/surfaces"
import { TableEmptyState, TruncatedCell, type DataTableColumnSpec } from "@trada/ui/table"
import { EmptyState } from "@trada/ui/states"
import { richerApi, type Bootstrap, type TradeDeal } from "../api"
import { type Selection } from "../workflowTypes"
import { notify } from "../toast"
import { type BusinessMapTab, dealBusinessPath, formatBusinessDate, formatAmount, labelOfSettlementPeriod, labelOfExecution, businessPortfolioFilterOptions, labelOfDeal, SETTLEMENT_STATUS_LABELS, labelOfOwner, errorMessage } from "../workspaceModel";
import { Table, Status } from "../components/WorkspacePrimitives";

const EXTRA_AMOUNT_COLUMNS: readonly DataTableColumnSpec[] = [
  { key: "contract", width: "identity" },
  { key: "date", width: "date" },
  { key: "reason", width: "wide-content" },
  { key: "effect", width: "status", minWidth: "7.5rem" },
  { key: "amount", width: "amount" },
  { key: "status", width: "status" },
  { key: "link", width: "content", minWidth: "10rem" },
]

const SETTLEMENT_PERIOD_COLUMNS: readonly DataTableColumnSpec[] = [
  { key: "deal", width: "wide-content" },
  { key: "direction", width: "content", minWidth: "9.5rem" },
  { key: "period", width: "date", minWidth: "12rem" },
  { key: "status", width: "status" },
  { key: "revisions", width: "wide-content", minWidth: "15rem" },
  { key: "actions", width: "wide-actions" },
]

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
  const periods = useMemo(() => boot.settlementPeriods.filter((period) => { const deal = dealsById.get(period.dealId); return (!businessPortfolioId || deal?.businessPortfolioId === businessPortfolioId) && (!deferredQuery || `${deal ? dealBusinessPath(boot, deal) : period.dealId} ${period.periodStart} ${period.periodEnd}`.toLowerCase().includes(deferredQuery)); }), [boot, businessPortfolioId, dealsById, deferredQuery]);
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
        {(boot.legalContracts.flatMap((contract) => (contract.amountItems ?? []).map((item) => ({ contract, item })))).length ? <Table columns={EXTRA_AMOUNT_COLUMNS} label="合同额外金额对账明细"><thead><tr><th>合同</th><th>发生日期</th><th>类型 / 原因</th><th>应收应付影响</th><th>金额</th><th>状态</th><th>关联</th></tr></thead><tbody>{boot.legalContracts.flatMap((contract) => (contract.amountItems ?? []).map((item) => <tr key={item.id}><td>{contract.contractNumber}</td><td>{formatBusinessDate(item.occurredOn)}</td><td><TruncatedCell>{item.reason}</TruncatedCell></td><td>{item.financialEffect === "increase_receivable" ? "增加应收" : item.financialEffect === "decrease_receivable" ? "减少应收" : item.financialEffect === "increase_payable" ? "增加应付" : "减少应付"}</td><td>{formatAmount(item.amount, item.currency)}</td><td>{item.status === "expected" ? "预计" : item.status === "confirmed" ? "已确认" : item.status === "received" ? "已收款" : "已付款"}</td><td>{item.settlementPeriodId ? `对账期 ${labelOfSettlementPeriod(boot.settlementPeriods, item.settlementPeriodId)}` : item.executionId ? `订单 ${labelOfExecution(boot.executions, item.executionId, boot.deals)}` : "待关联"}</td></tr>))}</tbody></Table> : <EmptyState title="暂无合同额外金额" message="补偿、违约金、价差或折让登记后，会在这里独立对账。" />}
      </Panel>
      <Panel title="对账单周期">
        <p className="richer-guidance">实际收付款以凭证为准。</p>
        <div className="richer-filters"><SearchField ariaLabel="搜索对账" placeholder="搜索业务路径或期间" value={query} onValueChange={setQuery} /><ChoiceSelectControl label="业务组" allLabel="全部业务组" options={businessPortfolioFilterOptions(boot)} selectedValues={businessPortfolioId ? [businessPortfolioId] : []} onSelectedValuesChange={(values) => setBusinessPortfolioId(values[0] ?? "")} sortOptions={false} /></div>
        <Table columns={SETTLEMENT_PERIOD_COLUMNS} label="结算周期">
          <thead>
            <tr>
              <th>业务</th>
              <th>方向</th>
              <th>期间</th>
              <th>状态</th>
              <th>修订与逐行证据</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {periods.length === 0 ? (
              <TableEmptyState
                colSpan={6}
                title="暂无结算周期"
                message={writable ? "按合同和应收/应付方向建立期间。" : "暂无本人业务的结算周期。"}
              />
            ) : periods.map((row) => {
              const currency = boot.deals.find((deal) => deal.id === row.dealId)?.currency;
              return (
              <tr key={row.id}>
                <td>{(() => { const deal = boot.deals.find((item) => item.id === row.dealId); return deal ? <>{dealBusinessPath(boot, deal)}<br /><TextAction onClick={() => onNavigateToBusinessDeal(deal, "settlements")}>进入业务</TextAction><br /><span className="richer-cell-muted">{row.contractId ? boot.legalContracts.find((contract) => contract.id === row.contractId)?.contractNumber ?? "合同已不可见" : "历史对账（未关联合同）"}</span></> : labelOfDeal(boot.deals, row.dealId); })()}</td>
                <td>{row.direction === "receivable" ? "销售对账（应收）" : "采购对账（应付）"}</td>
                <td>
                  {row.periodStart} 至 {row.periodEnd}
                </td>
                <td>
                  <Status
                    tone={row.status === "confirmed" ? "positive" : "warning"}
                  >
                    {SETTLEMENT_STATUS_LABELS[row.status]}
                  </Status>
                </td>
                <td>
                  {row.revisions.length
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
                    : "尚未生成确认修订"}
                </td>
                <td>
                  {writable ? (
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
                        <TextAction
                          onClick={() =>
                            onOpen({ kind: "confirm", period: row })
                          }
                        >
                          确认
                        </TextAction>
                      ) : null}
                      {row.status === "confirmed" ? (
                        <TextAction
                          onClick={() =>
                            onOpen({ kind: "reopen", period: row })
                          }
                        >
                          重开
                        </TextAction>
                      ) : null}
                      {row.status === "reopened" ? (
                        <TextAction
                          onClick={() =>
                            onOpen({ kind: "adjustment", period: row })
                          }
                        >
                          新增调整
                        </TextAction>
                      ) : null}
                      {boot.capabilities.uploadDocuments ? <TextAction onClick={() => onOpen({ kind: "document", period: row })}>上传对账单备份</TextAction> : null}
                    </TableActions>
                  ) : boot.capabilities.uploadDocuments ? (
                    <TextAction onClick={() => onOpen({ kind: "document", period: row })}>上传对账单备份</TextAction>
                  ) : (
                    <span className="richer-cell-muted">只读</span>
                  )}
                </td>
              </tr>
            );})}
          </tbody>
        </Table>
      </Panel>
    </Stack>
  );
}
