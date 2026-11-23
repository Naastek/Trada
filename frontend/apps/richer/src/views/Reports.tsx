import { useEffect, useState } from "react"
import { ChoiceSelectControl } from "@trada/ui/choiceSelect"
import { DynamicSummary } from "@trada/ui/dynamicSummary"
import { Button, TextAction } from "@trada/ui/controls"
import { Stack } from "@trada/ui/layout"
import { Panel } from "@trada/ui/surfaces"
import { EmptyState, ErrorState, LoadingState } from "@trada/ui/states"
import { richerApi, type Bootstrap, type BusinessHealth, type ContractClosureStatus, type Currency, type PortfolioHealthRow, type ReportingSummary, type TradeDeal } from "../api"
import { analysisResultsAreCurrent } from "../analysisState"
import { ContributionDashboard } from "../ContributionDashboard"
import { analysisSummaryItems, nonReadyAnalysisSummaryItems } from "../summaryItems"
import { formatBusinessDate, formatAmount, labelOfOwner, formatQuantity, formatPercent, businessHealthByDeal, type BusinessMapTab, errorMessage, dealBusinessPath, labelOfDeal } from "../workspaceModel";
import { Table, Status, Metric } from "../components/WorkspacePrimitives";

const HEALTH_LABELS: Record<BusinessHealth, string> = {
  loss: "亏损",
  thin: "低毛利",
  healthy: "健康",
};

const HEALTH_TONES: Record<BusinessHealth, "critical" | "warning" | "positive"> = {
  loss: "critical",
  thin: "warning",
  healthy: "positive",
};

type ChartPoint = { label: string; value: number; valueLabel: string; emphasized?: boolean };

function LineChart({ title, points, tone = "brand" }: { title: string; points: ChartPoint[]; tone?: "brand" | "warning" }) {
  const width = 720;
  const height = 238;
  const padding = { top: 22, right: 22, bottom: 42, left: 48 };
  const values = points.map((point) => point.value).filter(Number.isFinite);
  if (!values.length) return null;
  const minimum = Math.min(0, ...values);
  const maximum = Math.max(0, ...values);
  const range = maximum - minimum || 1;
  const plotWidth = width - padding.left - padding.right;
  const plotHeight = height - padding.top - padding.bottom;
  const coordinates = points.map((point, index) => ({
    ...point,
    x: padding.left + (points.length === 1 ? plotWidth / 2 : index * plotWidth / (points.length - 1)),
    y: padding.top + (maximum - point.value) / range * plotHeight,
  }));
  const zeroY = padding.top + maximum / range * plotHeight;
  const labelIndexes = new Set(points.length <= 5 ? points.map((_, index) => index) : [0, Math.floor((points.length - 1) / 2), points.length - 1]);
  return (
    <figure className={`richer-line-chart richer-line-chart--${tone}`} aria-label={title}>
      <figcaption>{title}</figcaption>
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`${title}，共 ${points.length} 个数据点`}>
        <line className="richer-line-chart__grid" x1={padding.left} x2={width - padding.right} y1={padding.top} y2={padding.top} />
        <line className="richer-line-chart__grid" x1={padding.left} x2={width - padding.right} y1={padding.top + plotHeight / 2} y2={padding.top + plotHeight / 2} />
        <line className="richer-line-chart__baseline" x1={padding.left} x2={width - padding.right} y1={zeroY} y2={zeroY} />
        <polyline className="richer-line-chart__line" fill="none" points={coordinates.map((point) => `${point.x},${point.y}`).join(" ")} />
        {coordinates.map((point, index) => (
          <g key={`${point.label}-${index}`}>
            <circle className={point.emphasized ? "richer-line-chart__point is-emphasized" : "richer-line-chart__point"} cx={point.x} cy={point.y} r={point.emphasized ? 5 : 4}>
              <title>{point.label}：{point.valueLabel}</title>
            </circle>
            {labelIndexes.has(index) ? <text className="richer-line-chart__x-label" x={point.x} y={height - 14} textAnchor={index === 0 ? "start" : index === points.length - 1 ? "end" : "middle"}>{formatBusinessDate(point.label)}</text> : null}
          </g>
        ))}
      </svg>
      <ul className="sr-only">{points.map((point, index) => <li key={`${point.label}-${index}`}>{point.label}：{point.valueLabel}</li>)}</ul>
    </figure>
  );
}

function moneyToCents(value: string) {
  const match = value.trim().match(/^(-?)(\d+)(?:\.(\d+))?$/);
  if (!match) return 0n;
  const fraction = `${match[3] ?? ""}00`.slice(0, 2);
  const cents = BigInt(match[2]!) * 100n + BigInt(fraction);
  return match[1] === "-" ? -cents : cents;
}

function centsToMoney(value: bigint) {
  const sign = value < 0n ? "-" : "";
  const absolute = value < 0n ? -value : value;
  return `${sign}${absolute / 100n}.${(absolute % 100n).toString().padStart(2, "0")}`;
}

function CustomerComparisonChart({ rows }: { rows: PortfolioHealthRow[] }) {
  const grouped = new Map<string, { customer: string; currency: Currency; revenue: bigint; margin: bigint }>();
  for (const row of rows) {
    const customer = row.customerGroupName ?? row.customerName ?? "历史业务未绑定往来集团";
    const key = `${customer}|${row.currency}`;
    const current = grouped.get(key) ?? { customer, currency: row.currency, revenue: 0n, margin: 0n };
    current.revenue += moneyToCents(row.revenueAmount);
    current.margin += moneyToCents(row.contributionMarginAmount);
    grouped.set(key, current);
  }
  const comparisonRows = [...grouped.values()].sort((left, right) => {
    const leftAbs = left.margin < 0n ? -left.margin : left.margin;
    const rightAbs = right.margin < 0n ? -right.margin : right.margin;
    return leftAbs === rightAbs ? left.customer.localeCompare(right.customer, "zh-CN") : leftAbs > rightAbs ? -1 : 1;
  });
  const maximum = comparisonRows.reduce((current, row) => {
    const absolute = row.margin < 0n ? -row.margin : row.margin;
    return absolute > current ? absolute : current;
  }, 0n);
  if (!comparisonRows.length) return <EmptyState title="暂无客户经营对比" message="暂无已登记订单的数据。" />;
  return (
    <figure className="richer-customer-chart" aria-label="客户经营毛利对比">
      <figcaption className="sr-only">按往来集团和币种比较经营毛利</figcaption>
      <div className="richer-customer-chart__legend"><span><i className="is-positive" />正毛利</span><span><i className="is-negative" />负毛利</span></div>
      <ol>
        {comparisonRows.map((row) => {
          const absolute = row.margin < 0n ? -row.margin : row.margin;
          const width = maximum === 0n ? 0 : Number(absolute * 10000n / maximum) / 100;
          const marginRate = row.revenue === 0n ? null : Number(row.margin * 10000n / row.revenue) / 100;
          return (
            <li key={`${row.customer}-${row.currency}`}>
              <div className="richer-customer-chart__label"><strong>{row.customer}</strong><span>{row.currency}</span></div>
              <div className="richer-customer-chart__track" aria-hidden="true"><span className={row.margin < 0n ? "is-negative" : "is-positive"} style={{ width: `${Math.max(width, absolute === 0n ? 0 : 2)}%` }} /></div>
              <div className="richer-customer-chart__value"><strong>{formatAmount(centsToMoney(row.margin), row.currency)}</strong><span>收入 {formatAmount(centsToMoney(row.revenue), row.currency)}，毛利率 {marginRate === null ? "—" : `${marginRate.toFixed(2)}%`}</span></div>
            </li>
          );
        })}
      </ol>
    </figure>
  );
}

function PortfolioHealthTable({
  boot,
  rows = boot.reporting.portfolio,
  limit,
}: {
  boot: Bootstrap;
  rows?: PortfolioHealthRow[];
  limit?: number;
}) {
  const visibleRows = typeof limit === "number" ? rows.slice(0, limit) : rows;
  if (!visibleRows.length)
    return (
      <EmptyState
        title="暂无可分析业务"
        message="登记订单后显示经营结果。"
      />
    );
  return (
    <Table label="业务经营明细表">
      <thead>
        <tr>
          <th>业务</th>
          {boot.reporting.scope === "global" ? <th>负责人</th> : null}
          <th>执行数量</th>
          <th>经营毛利</th>
          <th>单位毛利</th>
          <th>毛利率</th>
          <th>健康状态</th>
        </tr>
      </thead>
      <tbody>
        {visibleRows.map((row) => (
          <tr key={`${row.dealId}-${row.currency}-${row.quantityUnit}`}>
            <td>
              <strong>{row.code}</strong>
              <div className="richer-cell-muted">{row.category}，{row.currency}</div>
            </td>
            {boot.reporting.scope === "global" ? (
              <td>{labelOfOwner(boot, row.ownerAuthUserId)}</td>
            ) : null}
            <td>{formatQuantity(row.quantity)} {row.quantityUnit}</td>
            <td>{formatAmount(row.contributionMarginAmount, row.currency)}</td>
            <td>{formatAmount(row.unitMargin, row.currency)} / {row.quantityUnit}</td>
            <td>{formatPercent(row.marginRate)}</td>
            <td><Status tone={HEALTH_TONES[row.health]}>{HEALTH_LABELS[row.health]}</Status></td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}

const CONTRACT_ATTENTION_LABELS: Record<ContractClosureStatus["reasonCodes"][number], string> = {
  purchase_contract_missing: "缺采购合同",
  sale_contract_missing: "缺销售合同",
  purchase_contract_not_currently_usable: "采购合同暂不可执行",
  sale_contract_not_currently_usable: "销售合同暂不可执行",
  contract_relationship_missing: "待建立采销关系",
  linked_contracts_not_currently_executable: "采销关系暂不可执行",
};

const CASH_COMPONENT_LABELS: Record<ReportingSummary["estimatedPeakCashOccupation"]["excludedComponents"][number]["component"], string> = {
  purchase_cost: "采购付款",
  sales_receipt: "销售回款",
  freight: "运费",
  direct_cost: "其他费用",
  contract_amount: "合同额外金额",
  other_cost: "其他费用",
  non_cny: "非人民币业务",
};

function attentionLabelsForDeal(deal: TradeDeal, rows: PortfolioHealthRow[]) {
  const labels = (deal.contractClosureStatus?.reasonCodes ?? []).map((code) => CONTRACT_ATTENTION_LABELS[code]);
  const health = businessHealthByDeal(rows).get(deal.id);
  if (health === "loss") labels.push("预计亏损");
  if (health === "thin") labels.push("预计毛利偏低");
  if (rows.some((row) => row.dealId === deal.id && row.cashOccupation.coverage !== "complete")) labels.push("收付日期待补充");
  return [...new Set(labels)];
}

export function Reports({
  boot,
  onNavigateToBusinessDeal,
}: {
  boot: Bootstrap;
  onNavigateToBusinessDeal: (deal: TradeDeal, tab: BusinessMapTab) => void;
}) {
  const [filters, setFilters] = useState({ customerGroupId: "", productId: "", month: "" });
  const [reporting, setReporting] = useState(boot.reporting);
  const [loading, setLoading] = useState(false);
  const [appliedFilterKey, setAppliedFilterKey] = useState("");
  const [loadFailure, setLoadFailure] = useState<{ filterKey: string; message: string } | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const filterKey = filters.customerGroupId || filters.productId || filters.month ? [filters.customerGroupId, filters.productId, filters.month].join("|") : "";
  useEffect(() => {
    if (!filters.customerGroupId && !filters.productId && !filters.month) {
      setReporting(boot.reporting);
      setAppliedFilterKey("");
      setLoading(false);
      setLoadFailure(null);
      return;
    }
    let cancelled = false;
    const requestFilters = { customerGroupId: filters.customerGroupId, productId: filters.productId, month: filters.month };
    const requestFilterKey = [requestFilters.customerGroupId, requestFilters.productId, requestFilters.month].join("|");
    setLoading(true);
    setLoadFailure(null);
    void richerApi.reporting(requestFilters).then((next) => {
      if (!cancelled) {
        setReporting(next);
        setAppliedFilterKey(requestFilterKey);
      }
    }).catch((cause: unknown) => {
      if (!cancelled) setLoadFailure({ filterKey: requestFilterKey, message: errorMessage(cause) });
    }).finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => { cancelled = true; };
  }, [boot.reporting, filters.customerGroupId, filters.productId, filters.month, retryNonce]);
  const customerOptions = [...new Map(boot.deals.filter((deal) => deal.customerGroupId && deal.customerGroupName).map((deal) => [deal.customerGroupId!, deal.customerGroupName!])).entries()].map(([value, label]) => ({ value, label }));
  const productOptions = [...new Map(boot.deals.filter((deal) => deal.productId && deal.productName).map((deal) => [deal.productId!, `${deal.category}，${deal.productName!}`])).entries()].map(([value, label]) => ({ value, label }));
  const monthOptions = [...new Set(boot.executions.map((execution) => formatBusinessDate(execution.executionDate).slice(0, 7)).filter(Boolean))].sort().reverse().map((value) => ({ value, label: value }));
  const activeFilterLabels = [filters.customerGroupId ? customerOptions.find((option) => option.value === filters.customerGroupId)?.label : "", filters.productId ? productOptions.find((option) => option.value === filters.productId)?.label : "", filters.month].filter(Boolean);
  const loadError = loadFailure?.filterKey === filterKey ? loadFailure.message : "";
  const pending = loading || (!loadError && appliedFilterKey !== filterKey);
  const resultsReady = analysisResultsAreCurrent({ loading: pending, loadError, appliedFilterKey, filterKey });
  const peakCash = reporting.estimatedPeakCashOccupation;
  const reportedDealIds = new Set(reporting.portfolio.map((row) => row.dealId));
  const attentionDeals = boot.deals
    .filter((deal) => deal.status !== "closed")
    .filter((deal) => !filters.customerGroupId || deal.customerGroupId === filters.customerGroupId)
    .filter((deal) => !filters.productId || deal.productId === filters.productId)
    .filter((deal) => !filters.month || reportedDealIds.has(deal.id))
    .map((deal) => ({ deal, labels: attentionLabelsForDeal(deal, reporting.portfolio) }))
    .filter((item) => item.labels.length > 0);
  const currentAnalysisItems = analysisSummaryItems(reporting, attentionDeals.length);
  const analysisItems = pending
    ? nonReadyAnalysisSummaryItems(currentAnalysisItems, "loading")
    : loadError
    ? nonReadyAnalysisSummaryItems(currentAnalysisItems, "error")
    : currentAnalysisItems;
  return (
    <Stack>
      <DynamicSummary preferenceKey="analysis" title={reporting.scope === "owner" ? "我的经营摘要" : "经营摘要"} scopeLabel={activeFilterLabels.length ? activeFilterLabels.join("，") : "全部可见业务"} items={analysisItems} defaultVisibleCount={5} />
      <ContributionDashboard boot={boot} onOpenDeal={(deal) => onNavigateToBusinessDeal(deal, "overview")} />
      <details className="richer-analysis-detail-toggle"><summary>现金占用与经营明细</summary><Stack>
      <Panel
        title={reporting.scope === "owner" ? "我的经营结果" : "经营结果"}
        titleHint="先看结果与需处理业务；详细构成按需展开。"
        actions={<div className="richer-analysis-tools"><ChoiceSelectControl label="往来集团" allLabel="全部往来集团" options={customerOptions} selectedValues={filters.customerGroupId ? [filters.customerGroupId] : []} onSelectedValuesChange={(values) => setFilters((current) => ({ ...current, customerGroupId: values[0] ?? "" }))} sortOptions={false} /><ChoiceSelectControl label="月份" allLabel="全部月份" options={monthOptions} selectedValues={filters.month ? [filters.month] : []} onSelectedValuesChange={(values) => setFilters((current) => ({ ...current, month: values[0] ?? "" }))} sortOptions={false} /><ChoiceSelectControl label="产品" allLabel="全部产品" options={productOptions} selectedValues={filters.productId ? [filters.productId] : []} onSelectedValuesChange={(values) => setFilters((current) => ({ ...current, productId: values[0] ?? "" }))} sortOptions={false} />{activeFilterLabels.length ? <TextAction onClick={() => setFilters({ customerGroupId: "", productId: "", month: "" })}>重置筛选</TextAction> : null}</div>}
      >
        {pending ? <LoadingState message="正在更新经营分析…" /> : null}
        {loadError ? <ErrorState message={loadError} action={<Button onClick={() => setRetryNonce((value) => value + 1)}>重试</Button>} /> : null}
        {resultsReady && peakCash.coverage === "partial" ? <div className="richer-coverage-note richer-coverage-note--warning" role="status"><Status tone="warning">现金数据不完整</Status><span>部分付款或回款日期尚未补齐，现金占用仅供参考。</span></div> : null}
      </Panel>

      {resultsReady ? <>
      <Panel title="需关注业务" titleHint="只列需要补合同、补收付日期或经营结果异常的业务。">
        {attentionDeals.length ? <Table label="需关注业务"><thead><tr><th>业务</th>{reporting.scope === "global" ? <th>负责人</th> : null}<th>需要处理</th><th>预计毛利</th><th>最大现金占用</th><th>操作</th></tr></thead><tbody>{attentionDeals.map(({ deal, labels }) => { const rows = reporting.portfolio.filter((row) => row.dealId === deal.id); const analysis = rows.length === 1 ? rows[0] : null; return <tr key={deal.id}><td><strong>{deal.code}</strong><br /><span className="richer-cell-muted">{dealBusinessPath(boot, deal)}</span></td>{reporting.scope === "global" ? <td>{labelOfOwner(boot, deal.ownerAuthUserId)}</td> : null}<td><div className="richer-attention-labels">{labels.map((label) => <Status key={label} tone={label === "预计亏损" ? "critical" : "warning"}>{label}</Status>)}</div></td><td>{analysis ? formatAmount(analysis.contributionMarginAmount, analysis.currency) : rows.length > 1 ? "多口径，进入业务查看" : "—"}</td><td>{analysis ? formatAmount(analysis.cashOccupation.peakAmount, analysis.cashOccupation.currency) : rows.length > 1 ? "多口径，进入业务查看" : "—"}</td><td><TextAction onClick={() => onNavigateToBusinessDeal(deal, "overview")}>进入业务</TextAction></td></tr>; })}</tbody></Table> : <EmptyState title="当前没有需关注业务" message="暂未发现合同、收付日期或经营结果需要处理的业务。" />}
      </Panel>

      <details className="richer-analysis-details">
        <summary>查看分析明细</summary>
        <Stack>
      <Panel title="业务经营明细">
        <PortfolioHealthTable boot={boot} rows={reporting.portfolio} />
      </Panel>

      {reporting.portfolio.length ? <Panel title="客户经营对比"><CustomerComparisonChart rows={reporting.portfolio} /></Panel> : null}

      <Panel title="经营构成" hint="多币种不合并">
        <div className="richer-metrics">
          <Metric label="预估收入" value={formatAmount(reporting.estimatedRevenueAmount, reporting.currency)} />
          <Metric label="预估采购成本" value={formatAmount(reporting.estimatedPurchaseCostAmount, reporting.currency)} />
          <Metric label="本公司承担运费" value={formatAmount(reporting.estimatedFreightCostAmount, reporting.currency)} />
          <Metric label="其他费用" value={formatAmount(reporting.estimatedDirectCostAmount, reporting.currency)} />
          <Metric label="合同额外金额影响" value={formatAmount(reporting.contractAmountSummary.contributionMarginImpactAmount, reporting.contractAmountSummary.currency)} note="独立于合同单价和原合同总额" />
        </div>
        {reporting.contractAmountSummary.items.length ? <Table label="合同额外金额经营影响明细"><thead><tr><th>发生日期</th><th>合同</th><th>原因</th><th>财务影响</th><th>金额</th><th>状态</th></tr></thead><tbody>{reporting.contractAmountSummary.items.map((item) => { const contract = boot.legalContracts.find((row) => row.id === item.contractId); return <tr key={item.id}><td>{formatBusinessDate(item.occurredOn)}</td><td>{contract?.contractNumber ?? "合同已不可见"}</td><td>{item.reason}</td><td>{item.financialEffect === "increase_receivable" ? "增加应收" : item.financialEffect === "decrease_receivable" ? "减少应收" : item.financialEffect === "increase_payable" ? "增加应付" : "减少应付"}</td><td>{formatAmount(item.amount, item.currency)}</td><td>{item.status === "expected" ? "预计" : item.status === "confirmed" ? "已确认" : item.status === "received" ? "已收款" : item.status === "reconciled" ? "已对账" : item.status === "actual" ? "实际" : "已付款"}</td></tr>; })}</tbody></Table> : null}
      </Panel>

      <Panel title="订单毛利趋势" titleHint="按订单日期查看单位经营毛利的变化。">
        {reporting.marginTrend.length ? (
          <Stack compact>
            <div className="richer-chart-grid">
              {[...new Set(reporting.marginTrend.map((point) => `${point.currency}\u0000${point.quantityUnit}`))].map((seriesKey) => {
                const [currency, quantityUnit] = seriesKey.split("\u0000") as [Currency, string];
                return (
                <LineChart
                  key={seriesKey}
                  title={`${currency} / ${quantityUnit} 单位经营毛利`}
                  points={reporting.marginTrend.filter((point) => point.currency === currency && point.quantityUnit === quantityUnit).map((point) => ({ label: point.date, value: Number(point.unitMargin), valueLabel: `${formatAmount(point.unitMargin, point.currency)} / ${point.quantityUnit}` }))}
                />
                );
              })}
            </div>
            <details className="richer-chart-details">
              <summary>查看趋势明细数据</summary>
              <Table label="单位经营毛利趋势明细">
                <thead><tr><th>执行日期</th><th>币种</th><th>执行数量</th><th>经营毛利</th><th>单位毛利</th></tr></thead>
                <tbody>{reporting.marginTrend.map((point) => <tr key={`${point.date}-${point.currency}-${point.quantityUnit}`}><td>{formatBusinessDate(point.date)}</td><td>{point.currency}</td><td>{formatQuantity(point.quantity)} {point.quantityUnit}</td><td>{formatAmount(point.contributionMarginAmount, point.currency)}</td><td>{formatAmount(point.unitMargin, point.currency)} / {point.quantityUnit}</td></tr>)}</tbody>
              </Table>
            </details>
          </Stack>
        ) : <EmptyState title="暂无毛利趋势" message="登记订单后显示趋势。" />}
      </Panel>

      <Panel title="现金占用时间线" titleHint="查看预计现金占用随日期的变化。">
        {peakCash.timeline.length ? (
          <Stack compact>
            <LineChart
              title={`${peakCash.currency} 预计现金占用`}
              tone="warning"
              points={peakCash.timeline.map((point) => {
                const cumulative = Number(point.cumulativePosition);
                const occupation = Number.isFinite(cumulative) ? Math.max(0, -cumulative) : 0;
                return { label: point.date, value: occupation, valueLabel: formatAmount(occupation.toFixed(2), peakCash.currency), emphasized: point.date === peakCash.peakDate };
              })}
            />
            <details className="richer-chart-details">
              <summary>查看现金占用明细数据</summary>
              <Table label="现金占用时间线明细">
                <thead><tr><th>日期</th><th>当日净流入 / 流出</th><th>累计净头寸</th><th>峰值标记</th></tr></thead>
                <tbody>{peakCash.timeline.map((point) => <tr key={point.date}><td>{formatBusinessDate(point.date)}</td><td>{formatAmount(point.netFlowAmount, peakCash.currency)}</td><td>{formatAmount(point.cumulativePosition, peakCash.currency)}</td><td>{point.date === peakCash.peakDate ? <Status tone="warning">最大占用</Status> : "—"}</td></tr>)}</tbody>
              </Table>
            </details>
          </Stack>
        ) : <EmptyState title="暂无现金时间线" message="预计收付日期完整后显示。" />}
        {peakCash.peakComponents.length ? (
          <section className="richer-evidence-section" aria-labelledby="peak-cash-components-title">
            <h3 id="peak-cash-components-title">峰值构成证据</h3>
            <Table label="最大现金占用构成">
              <thead><tr><th>预计日期</th><th>业务</th><th>事件</th><th>方向</th><th>金额</th><th>状态</th></tr></thead>
              <tbody>{peakCash.peakComponents.map((item) => <tr key={`${item.executionId ?? item.contractAmountItemId ?? item.otherCostItemId}-${item.component}-${item.date}`}><td>{formatBusinessDate(item.date)}</td><td>{labelOfDeal(boot.deals, item.dealId)}</td><td>{CASH_COMPONENT_LABELS[item.component]}</td><td>{item.direction === "outflow" ? "流出" : "流入"}</td><td>{formatAmount(item.amount, peakCash.currency)}</td><td><Status>{item.status === "estimated" || item.status === "expected" ? "预计" : item.status === "confirmed" ? "已确认" : item.status === "received" ? "已收款" : item.status === "reconciled" ? "已对账" : item.status === "actual" ? "实际" : "已付款"}</Status></td></tr>)}</tbody>
            </Table>
          </section>
        ) : null}
        {peakCash.warnings.length ? (
          <div className="richer-warning-list" role="status">
            <strong>未进入现金峰值计算</strong>
            <ul>{peakCash.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>
            {peakCash.excludedComponents.length ? (
              <Table label="现金占用排除项目">
                <thead><tr><th>项目</th><th>金额</th><th>排除原因</th></tr></thead>
                <tbody>{peakCash.excludedComponents.map((item, index) => <tr key={`${item.component}-${index}`}><td>{CASH_COMPONENT_LABELS[item.component]}</td><td>{formatAmount(item.amount, peakCash.currency)}</td><td>{item.reason}</td></tr>)}</tbody>
              </Table>
            ) : null}
          </div>
        ) : null}
      </Panel>
        </Stack>
      </details></> : null}
      </Stack></details>
    </Stack>
  );
}
