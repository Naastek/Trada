import { useEffect, useMemo, useState } from "react"
import { ChoiceSelectControl } from "@trada/ui/choiceSelect"
import { DynamicSummary } from "@trada/ui/dynamicSummary"
import { Button, TextAction } from "@trada/ui/controls"
import { Stack } from "@trada/ui/layout"
import { Panel } from "@trada/ui/surfaces"
import { EmptyState, ErrorState, LoadingState } from "@trada/ui/states"
import { TruncatedCell, type DataTableColumnSpec } from "@trada/ui/table"
import {
  richerApi,
  type Bootstrap,
  type BusinessHealth,
  type ContractAnalysisSummary,
  type Currency,
  type ReportingSummary,
  type TradeDeal,
} from "../api"
import { analysisResultsAreCurrent } from "../analysisState"
import { contractAnalysisSummaryItems, nonReadyAnalysisSummaryItems } from "../summaryItems"
import type { Selection } from "../workflowTypes"
import {
  errorMessage,
  formatAmount,
  formatBusinessDate,
  formatPercent,
  formatQuantity,
  labelOfOwner,
  labelOfParty,
  type BusinessMapTab,
} from "../workspaceModel"
import { Metric, Status, Table } from "../components/WorkspacePrimitives"

const HEALTH_LABELS: Record<BusinessHealth, string> = {
  loss: "亏损",
  thin: "薄利",
  healthy: "健康",
}

const HEALTH_TONES: Record<BusinessHealth, "critical" | "warning" | "positive"> = {
  loss: "critical",
  thin: "warning",
  healthy: "positive",
}

const EMPTY_CONTRACT_ANALYSIS: ContractAnalysisSummary = {
  availableMonths: [],
  availableTradeTypes: [],
  totalContractCount: 0,
  effectiveContractCount: 0,
  draftContractCount: 0,
  frameworkContractCount: 0,
  gapContractCount: 0,
  byCurrency: [],
  byDeal: [],
  byCustomer: [],
  byTradeType: [],
  byMonth: [],
  contracts: [],
  unscheduledContracts: [],
}

type DimensionTab = "contracts" | "customers" | "tradeTypes" | "months"
type ChartPoint = { label: string; value: number; valueLabel: string; emphasized?: boolean }

const REPORTS_CONTRACTS_COLUMNS: readonly DataTableColumnSpec[] = [
  { key: "contract", width: "identity", minWidth: "11.5rem" },
  { key: "customer", width: "wide-content" },
  { key: "product", width: "content", minWidth: "10rem" },
  { key: "amount", width: "amount", minWidth: "10rem" },
  { key: "otherCost", width: "amount" },
  { key: "cashAmount", width: "amount" },
  { key: "payment", width: "date", minWidth: "11rem" },
  { key: "status", width: "wide-content", minWidth: "12rem" },
]

const REPORTS_CUSTOMERS_COLUMNS: readonly DataTableColumnSpec[] = [
  { key: "customer", width: "identity", minWidth: "11rem" },
  { key: "counts", width: "content", minWidth: "10.5rem" },
  { key: "revenue", width: "amount" },
  { key: "purchase", width: "amount" },
  { key: "margin", width: "amount", minWidth: "10.5rem" },
  { key: "outflow", width: "amount" },
  { key: "inflow", width: "amount" },
  { key: "peakCash", width: "amount", minWidth: "10.5rem" },
  { key: "actions", width: "content", minWidth: "10rem" },
]

const REPORTS_TRADE_TYPES_COLUMNS: readonly DataTableColumnSpec[] = [
  { key: "tradeType", width: "identity", minWidth: "10rem" },
  { key: "counts", width: "content", minWidth: "10.5rem" },
  { key: "revenue", width: "amount" },
  { key: "purchase", width: "amount", minWidth: "10.5rem" },
  { key: "margin", width: "amount", minWidth: "10.5rem" },
  { key: "outflow", width: "amount" },
  { key: "inflow", width: "amount" },
  { key: "peakCash", width: "amount", minWidth: "10.5rem" },
  { key: "actions", width: "actions" },
]

const REPORTS_MONTHS_COLUMNS: readonly DataTableColumnSpec[] = [
  { key: "month", width: "date" },
  { key: "count", width: "quantity" },
  { key: "outflow", width: "amount", minWidth: "11rem" },
  { key: "inflow", width: "amount", minWidth: "11rem" },
  { key: "net", width: "amount" },
  { key: "peakCash", width: "amount", minWidth: "10.5rem" },
  { key: "revenue", width: "amount" },
  { key: "margin", width: "amount" },
  { key: "notes", width: "wide-content" },
]

const REPORTS_CASH_EVENTS_COLUMNS: readonly DataTableColumnSpec[] = [
  { key: "date", width: "date" },
  { key: "contract", width: "identity" },
  { key: "deal", width: "wide-content" },
  { key: "direction", width: "status", minWidth: "8rem" },
  { key: "amount", width: "amount" },
  { key: "status", width: "status", minWidth: "7rem" },
]

const REPORTS_UNSCHEDULED_COLUMNS: readonly DataTableColumnSpec[] = [
  { key: "contract", width: "identity" },
  { key: "kind", width: "content" },
  { key: "deal", width: "content", minWidth: "11rem" },
  { key: "gaps", width: "wide-content" },
]

function LineChart({ title, points, tone = "brand" }: { title: string; points: ChartPoint[]; tone?: "brand" | "warning" }) {
  const width = 720
  const height = 238
  const padding = { top: 22, right: 22, bottom: 42, left: 48 }
  const values = points.map(point => point.value).filter(Number.isFinite)
  if (!values.length) return null
  const minimum = Math.min(0, ...values)
  const maximum = Math.max(0, ...values)
  const range = maximum - minimum || 1
  const plotWidth = width - padding.left - padding.right
  const plotHeight = height - padding.top - padding.bottom
  const coordinates = points.map((point, index) => ({
    ...point,
    x: padding.left + (points.length === 1 ? plotWidth / 2 : index * plotWidth / (points.length - 1)),
    y: padding.top + (maximum - point.value) / range * plotHeight,
  }))
  const zeroY = padding.top + maximum / range * plotHeight
  const labelIndexes = new Set(points.length <= 5 ? points.map((_, index) => index) : [0, Math.floor((points.length - 1) / 2), points.length - 1])
  return (
    <figure className={`richer-line-chart richer-line-chart--${tone}`} aria-label={title}>
      <figcaption>{title}</figcaption>
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`${title}，共 ${points.length} 个数据点`}>
        <line className="richer-line-chart__grid" x1={padding.left} x2={width - padding.right} y1={padding.top} y2={padding.top} />
        <line className="richer-line-chart__grid" x1={padding.left} x2={width - padding.right} y1={padding.top + plotHeight / 2} y2={padding.top + plotHeight / 2} />
        <line className="richer-line-chart__baseline" x1={padding.left} x2={width - padding.right} y1={zeroY} y2={zeroY} />
        <polyline className="richer-line-chart__line" fill="none" points={coordinates.map(point => `${point.x},${point.y}`).join(" ")} />
        {coordinates.map((point, index) => (
          <g key={`${point.label}-${index}`}>
            <circle className={point.emphasized ? "richer-line-chart__point is-emphasized" : "richer-line-chart__point"} cx={point.x} cy={point.y} r={point.emphasized ? 5 : 4}>
              <title>{point.label}：{point.valueLabel}</title>
            </circle>
            {labelIndexes.has(index) ? (
              <text className="richer-line-chart__x-label" x={point.x} y={height - 14} textAnchor={index === 0 ? "start" : index === points.length - 1 ? "end" : "middle"}>
                {formatBusinessDate(point.label)}
              </text>
            ) : null}
          </g>
        ))}
      </svg>
      <ul className="sr-only">{points.map((point, index) => <li key={`${point.label}-${index}`}>{point.label}：{point.valueLabel}</li>)}</ul>
    </figure>
  )
}

function taxSummaryLabel(taxBasis: "tax_inclusive" | "tax_exclusive" | null, taxRate: string | null) {
  if (!taxBasis && taxRate === null) return "未填"
  const basis = taxBasis === "tax_inclusive" ? "含税" : taxBasis === "tax_exclusive" ? "不含税" : "税口径待补"
  return taxRate !== null ? `${basis} ${taxRate}%` : `${basis}（缺税率）`
}

function cashCoverageBadge(coverage: "complete" | "partial" | "unavailable") {
  if (coverage === "complete") return <Status tone="positive">时间线完整</Status>
  if (coverage === "partial") return <Status tone="warning">部分覆盖</Status>
  return <Status tone="warning">缺日期/账期</Status>
}

export function Reports({
  boot,
  onNavigateToBusinessDeal,
  onOpen,
}: {
  boot: Bootstrap
  onNavigateToBusinessDeal: (deal: TradeDeal, tab: BusinessMapTab) => void
  onOpen?: (selection: Selection) => void
}) {
  const [filters, setFilters] = useState<{ customerGroupId: string; productId: string; tradeType: string; month: string; currency: Currency | "" }>({
    customerGroupId: "",
    productId: "",
    tradeType: "",
    month: "",
    currency: "",
  })
  const [dimension, setDimension] = useState<DimensionTab>("contracts")
  const [reporting, setReporting] = useState<ReportingSummary>(boot.reporting)
  const [loading, setLoading] = useState(false)
  const [appliedFilterKey, setAppliedFilterKey] = useState("")
  const [loadFailure, setLoadFailure] = useState<{ filterKey: string; message: string } | null>(null)
  const [retryNonce, setRetryNonce] = useState(0)

  const filterKey = filters.customerGroupId || filters.productId || filters.tradeType || filters.month
    ? [filters.customerGroupId, filters.productId, filters.tradeType, filters.month].join("|")
    : ""

  useEffect(() => {
    if (!filters.customerGroupId && !filters.productId && !filters.tradeType && !filters.month) {
      setReporting(boot.reporting)
      setAppliedFilterKey("")
      setLoading(false)
      setLoadFailure(null)
      return
    }
    let cancelled = false
    const requestFilters = { customerGroupId: filters.customerGroupId, productId: filters.productId, tradeType: filters.tradeType, month: filters.month }
    const requestFilterKey = [requestFilters.customerGroupId, requestFilters.productId, requestFilters.tradeType, requestFilters.month].join("|")
    setLoading(true)
    setLoadFailure(null)
    void richerApi.reporting(requestFilters).then(next => {
      if (!cancelled) {
        setReporting(next)
        setAppliedFilterKey(requestFilterKey)
      }
    }).catch((cause: unknown) => {
      if (!cancelled) setLoadFailure({ filterKey: requestFilterKey, message: errorMessage(cause) })
    }).finally(() => {
      if (!cancelled) setLoading(false)
    })
    return () => { cancelled = true }
  }, [boot.reporting, filters.customerGroupId, filters.productId, filters.tradeType, filters.month, retryNonce])

  const analysis = reporting.contractAnalysis ?? EMPTY_CONTRACT_ANALYSIS
  const currencyOptions = useMemo(
    () => analysis.byCurrency.map(item => ({ value: item.currency, label: item.currency })),
    [analysis.byCurrency],
  )
  const activeCurrency: Currency | "" = filters.currency && analysis.byCurrency.some(item => item.currency === filters.currency)
    ? filters.currency
    : ""

  const customerOptions = useMemo(() => {
    const map = new Map<string, string>()
    for (const deal of boot.deals) {
      if (deal.customerGroupId && deal.customerGroupName) map.set(deal.customerGroupId, deal.customerGroupName)
    }
    const partyById = new Map(boot.parties.map(party => [party.id, party]))
    for (const contract of boot.legalContracts) {
      const party = contract.partyId ? partyById.get(contract.partyId) : undefined
      if (party?.customerGroupId && party.customerGroupName && !map.has(party.customerGroupId)) {
        map.set(party.customerGroupId, party.customerGroupName)
      }
    }
    return [...map.entries()].map(([value, label]) => ({ value, label }))
  }, [boot.deals, boot.legalContracts, boot.parties])

  const productOptions = useMemo(() => {
    const map = new Map<string, string>()
    const categoryById = new Map(boot.categories.map((cat) => [cat.id, cat.name]))
    const productById = new Map(boot.products.map((prod) => [prod.id, prod]))
    for (const deal of boot.deals) {
      if (deal.productId && deal.productName) {
        map.set(deal.productId, deal.category ? `${deal.category}，${deal.productName}` : deal.productName)
      }
    }
    for (const contract of boot.legalContracts) {
      const ids = [
        ...(contract.productIds ?? []),
        ...(contract.lines ?? []).map((line) => line.productId),
      ]
      for (const pid of ids) {
        if (!pid || map.has(pid)) continue
        const prod = productById.get(pid)
        if (!prod) continue
        const catName = prod.categoryId ? categoryById.get(prod.categoryId) : undefined
        map.set(pid, catName ? `${catName}，${prod.name}` : prod.name)
      }
    }
    return [...map.entries()].map(([value, label]) => ({ value, label }))
  }, [boot.categories, boot.deals, boot.legalContracts, boot.products])

  const monthOptions = useMemo(() => {
    const months = new Set<string>([
      ...(boot.reporting.contractAnalysis?.availableMonths ?? []),
      ...analysis.availableMonths,
      ...boot.executions.map(execution => formatBusinessDate(execution.executionDate).slice(0, 7)).filter(Boolean),
    ])
    return [...months].sort().reverse().map(value => ({ value, label: value }))
  }, [analysis.availableMonths, boot.executions, boot.reporting.contractAnalysis?.availableMonths])

  const tradeTypeOptions = useMemo(() => {
    const types = new Set<string>([
      ...(boot.reporting.contractAnalysis?.availableTradeTypes ?? []),
      ...boot.deals.map(deal => deal.tradeType?.trim()).filter((value): value is string => Boolean(value)),
    ])
    const options = [...types].sort((left, right) => left.localeCompare(right, "zh-CN")).map(value => ({ value, label: value }))
    if (boot.deals.some(deal => !deal.tradeType?.trim()) || boot.legalContracts.some(contract => !contract.dealId)) {
      options.push({ value: "__unclassified__", label: "未分类" })
    }
    return options
  }, [boot.deals, boot.legalContracts, boot.reporting.contractAnalysis?.availableTradeTypes])

  const activeFilterLabels = [
    filters.tradeType ? (filters.tradeType === "__unclassified__" ? "未分类贸易类型" : filters.tradeType) : "",
    filters.customerGroupId ? customerOptions.find(option => option.value === filters.customerGroupId)?.label : "",
    filters.productId ? productOptions.find(option => option.value === filters.productId)?.label : "",
    filters.month,
    activeCurrency,
  ].filter(Boolean)

  const loadError = loadFailure?.filterKey === filterKey ? loadFailure.message : ""
  const pending = loading || (!loadError && appliedFilterKey !== filterKey)
  const resultsReady = analysisResultsAreCurrent({ loading: pending, loadError, appliedFilterKey, filterKey })

  const visibleCurrencies = activeCurrency
    ? analysis.byCurrency.filter(item => item.currency === activeCurrency)
    : analysis.byCurrency
  const visibleDeals = activeCurrency
    ? analysis.byDeal.filter(item => item.currency === activeCurrency)
    : analysis.byDeal
  const visibleCustomers = activeCurrency
    ? analysis.byCustomer.filter(item => item.currency === activeCurrency)
    : analysis.byCustomer
  const visibleTradeTypes = activeCurrency
    ? (analysis.byTradeType ?? []).filter(item => item.currency === activeCurrency)
    : (analysis.byTradeType ?? [])
  const visibleMonths = activeCurrency
    ? analysis.byMonth.filter(item => item.currency === activeCurrency)
    : analysis.byMonth
  const visibleContracts = activeCurrency
    ? analysis.contracts.filter(item => item.currency === activeCurrency)
    : analysis.contracts
  const visibleUnscheduled = activeCurrency
    ? analysis.unscheduledContracts.filter(item => !item.currency || item.currency === activeCurrency)
    : analysis.unscheduledContracts

  const currentSummaryItems = contractAnalysisSummaryItems(analysis, activeCurrency)
  const summaryItems = pending
    ? nonReadyAnalysisSummaryItems(currentSummaryItems, "loading")
    : loadError
      ? nonReadyAnalysisSummaryItems(currentSummaryItems, "error")
      : currentSummaryItems

  const openContract = (contractId: string) => {
    const contract = boot.legalContracts.find(item => item.id === contractId)
    if (contract && onOpen) onOpen({ kind: "contractDetails", contract })
  }

  const openDeal = (dealId: string, tab: BusinessMapTab = "outcome") => {
    const deal = boot.deals.find(item => item.id === dealId)
    if (deal) onNavigateToBusinessDeal(deal, tab)
  }

  return (
    <Stack>
      <DynamicSummary
        preferenceKey="contract-analysis"
        title={reporting.scope === "owner" ? "我的经营透视摘要" : "经营透视摘要"}
        scopeLabel={activeFilterLabels.length ? activeFilterLabels.join("，") : "全部可见合同与归组"}
        items={summaryItems}
        defaultVisibleCount={5}
      />

      <Panel
        title="经营总览与筛选"
        actions={
          <div className="richer-analysis-tools">
            {tradeTypeOptions.length > 0 ? (
              <ChoiceSelectControl
                label="贸易类型"
                allLabel="全部类型"
                options={tradeTypeOptions}
                selectedValues={filters.tradeType ? [filters.tradeType] : []}
                onSelectedValuesChange={values => setFilters(current => ({ ...current, tradeType: values[0] ?? "" }))}
                sortOptions={false}
              />
            ) : null}
            <ChoiceSelectControl
              label="往来集团"
              allLabel="全部往来集团"
              options={customerOptions}
              selectedValues={filters.customerGroupId ? [filters.customerGroupId] : []}
              onSelectedValuesChange={values => setFilters(current => ({ ...current, customerGroupId: values[0] ?? "" }))}
              sortOptions={false}
            />
            <ChoiceSelectControl
              label="月份"
              allLabel="全部月份"
              options={monthOptions}
              selectedValues={filters.month ? [filters.month] : []}
              onSelectedValuesChange={values => setFilters(current => ({ ...current, month: values[0] ?? "" }))}
              sortOptions={false}
            />
            <ChoiceSelectControl
              label="产品"
              allLabel="全部产品"
              options={productOptions}
              selectedValues={filters.productId ? [filters.productId] : []}
              onSelectedValuesChange={values => setFilters(current => ({ ...current, productId: values[0] ?? "" }))}
              sortOptions={false}
            />
            {currencyOptions.length > 1 ? (
              <ChoiceSelectControl
                label="币种"
                allLabel="全部币种"
                options={currencyOptions}
                selectedValues={activeCurrency ? [activeCurrency] : []}
                onSelectedValuesChange={values => setFilters(current => ({ ...current, currency: (values[0] as Currency) ?? "" }))}
                sortOptions={false}
              />
            ) : null}
            {activeFilterLabels.length ? (
              <TextAction onClick={() => setFilters({ customerGroupId: "", productId: "", tradeType: "", month: "", currency: "" })}>
                重置筛选
              </TextAction>
            ) : null}
          </div>
        }
      >
        {pending ? <LoadingState message="正在更新经营透视测算…" /> : null}
        {loadError ? <ErrorState message={loadError} action={<Button onClick={() => setRetryNonce(value => value + 1)}>重试</Button>} /> : null}
        {resultsReady && visibleCurrencies.length > 0 ? (
          <Stack compact>
            {visibleCurrencies.map(bucket => (
              <div className="richer-currency-overview" key={bucket.currency}>
                <div className="richer-currency-overview__head">
                  <strong>{bucket.currency} 经营利润与资金总览</strong>
                  <span>{bucket.contractCount} 份合同（采购 {bucket.purchaseContractCount} · 销售 {bucket.saleContractCount}）</span>
                  {cashCoverageBadge(bucket.cash.coverage)}
                </div>
                <div className="richer-metrics">
                  <Metric
                    label="整体预计利润"
                    value={bucket.estimatedContributionMarginAmount !== null ? formatAmount(bucket.estimatedContributionMarginAmount, bucket.currency) : "待配齐采销"}
                    tone={bucket.estimatedContributionMarginAmount?.startsWith("-") ? "critical" : "positive"}
                    note={bucket.estimatedContributionMarginRate ? `整体毛利率 ${formatPercent(bucket.estimatedContributionMarginRate)}` : "已扣减挂接的其他费用"}
                  />
                  <Metric
                    label="整体毛利率"
                    value={bucket.estimatedContributionMarginRate ? formatPercent(bucket.estimatedContributionMarginRate) : "—"}
                    tone={bucket.estimatedContributionMarginAmount?.startsWith("-") ? "critical" : "positive"}
                    note={`预计销售额 ${formatAmount(bucket.estimatedRevenueAmount, bucket.currency)}`}
                  />
                  <Metric
                    label="所需资金（最大占用）"
                    value={bucket.cash.coverage === "unavailable" ? "待补日期/账期" : formatAmount(bucket.cash.peakCashOccupationAmount, bucket.currency)}
                    tone={bucket.cash.coverage === "partial" ? "warning" : undefined}
                    note={bucket.cash.peakDate ? `预计峰值日 ${formatBusinessDate(bucket.cash.peakDate)}` : "按采购、费用流出与销售回款轧差"}
                  />
                  <Metric
                    label="采购成本 / 其他费用"
                    value={formatAmount(bucket.estimatedPurchaseCostAmount, bucket.currency)}
                    note={`挂接其他费用 ${formatAmount(bucket.estimatedOtherCostAmount ?? bucket.estimatedDirectCostAmount, bucket.currency)}`}
                  />
                </div>
                {bucket.warnings.length ? (
                  <div className="richer-coverage-note richer-coverage-note--warning" role="status">
                    <Status tone="warning">口径提示</Status>
                    <span>{bucket.warnings.join("；")}</span>
                  </div>
                ) : null}
              </div>
            ))}
            {reporting.executionCount > 0 && reporting.currency !== "MIXED" ? (
              <div className="richer-currency-overview">
                <div className="richer-currency-overview__head">
                  <strong>已同步履约核算实绩（{reporting.currency}）</strong>
                  <span>{reporting.executionCount} 笔已入账履约执行（含在途预估与实收核定）</span>
                  <Status tone={reporting.estimatedPeakCashOccupation.coverage === "complete" ? "positive" : "warning"}>
                    {reporting.estimatedPeakCashOccupation.coverage === "complete" ? "现金流覆盖完整" : "现金流部分覆盖"}
                  </Status>
                </div>
                <div className="richer-metrics">
                  <Metric
                    label="履约销售收入"
                    value={formatAmount(reporting.estimatedRevenueAmount, reporting.currency)}
                    note={`采购成本 ${formatAmount(reporting.estimatedPurchaseCostAmount, reporting.currency)}`}
                  />
                  <Metric
                    label="已分摊运费 / 直接成本"
                    value={formatAmount(reporting.estimatedFreightCostAmount, reporting.currency)}
                    note={`其他与直接成本 ${formatAmount(reporting.estimatedDirectCostAmount, reporting.currency)}`}
                  />
                  <Metric
                    label="履约边际毛利"
                    value={formatAmount(reporting.estimatedContributionMarginAmount, reporting.currency)}
                    tone={reporting.estimatedContributionMarginAmount?.startsWith("-") ? "critical" : "positive"}
                    note={reporting.estimatedContributionMarginRate ? `毛利率 ${formatPercent(reporting.estimatedContributionMarginRate)}` : "—"}
                  />
                  <Metric
                    label="履约峰值资金占用"
                    value={formatAmount(reporting.estimatedPeakCashOccupation.peakAmount, "CNY")}
                    note={reporting.estimatedPeakCashOccupation.peakDate ? `峰值日 ${formatBusinessDate(reporting.estimatedPeakCashOccupation.peakDate)}` : "无垫付峰值"}
                  />
                </div>
              </div>
            ) : null}
          </Stack>
        ) : resultsReady ? (
          <EmptyState
            title="当前范围暂无可测算合同"
            message="请先前往 Pacta 或 Folio 录入含币种与条款的合同。"
          />
        ) : null}
      </Panel>

      {resultsReady && analysis.totalContractCount > 0 ? (
        <Panel
          title="多维经营透视"
          actions={
            <div className="richer-dimension-tabs" role="tablist" aria-label="透视维度">
              <button
                type="button"
                role="tab"
                aria-selected={dimension === "contracts"}
                className={dimension === "contracts" ? "richer-dimension-tab is-active" : "richer-dimension-tab"}
                onClick={() => setDimension("contracts")}
              >
                按合同组 / 单合同（{visibleDeals.length}）
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={dimension === "customers"}
                className={dimension === "customers" ? "richer-dimension-tab is-active" : "richer-dimension-tab"}
                onClick={() => setDimension("customers")}
              >
                按客户（{visibleCustomers.length}）
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={dimension === "tradeTypes"}
                className={dimension === "tradeTypes" ? "richer-dimension-tab is-active" : "richer-dimension-tab"}
                onClick={() => setDimension("tradeTypes")}
              >
                按贸易类型（{visibleTradeTypes.length}）
              </button>
              <button
                type="button"
                role="tab"
                aria-selected={dimension === "months"}
                className={dimension === "months" ? "richer-dimension-tab is-active" : "richer-dimension-tab"}
                onClick={() => setDimension("months")}
              >
                按时间（{visibleMonths.length}）
              </button>
            </div>
          }
        >
          {dimension === "contracts" ? (
            <Stack>
              <section aria-label="按合同归组汇总">
                <h3 className="richer-section-heading">合同归组利润与所需资金</h3>
                {visibleDeals.length ? (
                  <Table
                    columns={[
                      { key: "deal", width: "wide-content" },
                      ...(reporting.scope === "global" ? [{ key: "owner", width: "status" as const, minWidth: "6.5rem" }] : []),
                      { key: "contracts", width: "content", minWidth: "11rem" },
                      { key: "revenue", width: "amount" },
                      { key: "cost", width: "amount", minWidth: "10.5rem" },
                      { key: "margin", width: "amount", minWidth: "10.5rem" },
                      { key: "cash", width: "amount", minWidth: "10.5rem" },
                      { key: "gaps", width: "content", minWidth: "9.5rem" },
                      { key: "actions", width: "status", minWidth: "6.5rem" },
                    ]}
                    label="合同归组利润与资金占用表"
                  >
                    <thead>
                      <tr>
                        <th>合同归组 / 客户与贸易类型</th>
                        {reporting.scope === "global" ? <th>负责人</th> : null}
                        <th>采销合同与数量</th>
                        <th>预计销售额</th>
                        <th>采购成本 / 其他费用</th>
                        <th>整体毛利 / 毛利率</th>
                        <th>所需资金（峰值）</th>
                        <th>口径与缺口</th>
                        <th>操作</th>
                      </tr>
                    </thead>
                    <tbody>
                      {visibleDeals.map(row => (
                        <tr key={`${row.dealId}-${row.currency}`}>
                          <td>
                            <strong>{row.name?.trim() || row.code}</strong>
                            <div className="richer-cell-muted">
                              {row.customerGroupName ?? "未归类客户"}
                              {row.tradeType ? ` · ${row.tradeType}` : ""}
                              {` · ${row.code}`}
                            </div>
                          </td>
                          {reporting.scope === "global" ? <td>{labelOfOwner(boot, row.ownerAuthUserId)}</td> : null}
                          <td>
                            <div>采 {row.purchaseContractCount} 份 / 销 {row.saleContractCount} 份</div>
                            <div className="richer-cell-muted">
                              {row.quantityUnit
                                ? `采 ${row.purchaseQuantity ? formatQuantity(row.purchaseQuantity) : "—"} / 销 ${row.saleQuantity ? formatQuantity(row.saleQuantity) : "—"} ${row.quantityUnit}`
                                : "数量或单位待补"}
                            </div>
                          </td>
                          <td>{formatAmount(row.revenueAmount, row.currency)}</td>
                          <td>
                            <div>{formatAmount(row.purchaseCostAmount, row.currency)}</div>
                            <div className="richer-cell-muted">其他费用 {formatAmount(row.otherCostAmount ?? row.directCostAmount, row.currency)}</div>
                          </td>
                          <td>
                            <div>
                              <strong>{row.contributionMarginAmount !== null ? formatAmount(row.contributionMarginAmount, row.currency) : "待补条款"}</strong>
                            </div>
                            <div className="richer-cell-muted">
                              {row.marginRate ? formatPercent(row.marginRate) : "—"}
                              {row.health ? <> · <Status tone={HEALTH_TONES[row.health]}>{HEALTH_LABELS[row.health]}</Status></> : null}
                            </div>
                          </td>
                          <td>
                            <div>
                              <strong>{row.peakCashOccupationAmount !== null ? formatAmount(row.peakCashOccupationAmount, row.currency) : "暂无法测算"}</strong>
                            </div>
                            <div className="richer-cell-muted">
                              {row.peakDate ? `峰值 ${formatBusinessDate(row.peakDate)}` : row.cashCoverage === "unavailable" ? "缺日期或账期" : "无垫付峰值"}
                            </div>
                          </td>
                          <td>
                            {row.warnings.length ? (
                              <details>
                                <summary><Status tone="warning">{row.warnings.length} 项提示</Status></summary>
                                <ul>{[...row.notes, ...row.warnings].map((note, idx) => <li key={idx}>{note}</li>)}</ul>
                              </details>
                            ) : (
                              <Status tone="positive">条款完整</Status>
                            )}
                          </td>
                          <td>
                            <TextAction onClick={() => openDeal(row.dealId, "outcome")}>进入归组</TextAction>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </Table>
                ) : (
                  <EmptyState title="暂无合同归组汇总记录" message="在「合同归组」中将相关采销合同归组后将自动生成配对盈亏与资金测算。" />
                )}
              </section>

              <section aria-label="逐份合同资金与条款明细">
                <h3 className="richer-section-heading">逐份合同明细</h3>
                <Table columns={REPORTS_CONTRACTS_COLUMNS} label="逐份合同资金与条款明细表">
                  <thead>
                    <tr>
                      <th>合同编号 / 方向</th>
                      <th>客户与所属归组</th>
                      <th>产品与数量</th>
                      <th>合同金额 / 税率</th>
                      <th>挂接其他费用</th>
                      <th>含税资金额</th>
                      <th>账期与预计收付日</th>
                      <th>状态与缺口</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleContracts.map(row => (
                      <tr key={row.contractId}>
                        <td>
                          {onOpen ? (
                            <TextAction onClick={() => openContract(row.contractId)}>
                              <strong>{row.contractNumber}</strong>
                            </TextAction>
                          ) : (
                            <strong>{row.contractNumber}</strong>
                          )}
                          <div className="richer-cell-muted">
                            {row.direction === "purchase" ? "采购（流出）" : "销售（流入）"} · {row.contractStructure === "framework" ? "框架合同" : "完整合同"}
                          </div>
                        </td>
                        <td>
                          <div>{row.customerGroupName ?? "未归类客户"}</div>
                          <div className="richer-cell-muted">
                            {labelOfParty(boot.parties, row.partyId)} · {row.dealName?.trim() || row.dealCode}
                            {row.tradeType ? `（${row.tradeType}）` : ""}
                          </div>
                        </td>
                        <td>
                          <div>{row.productName ?? (row.category || "未指定产品")}</div>
                          <div className="richer-cell-muted">
                            {row.quantity && row.quantityUnit ? `${formatQuantity(row.quantity)} ${row.quantityUnit}` : "数量待补"}
                          </div>
                        </td>
                        <td>
                          <div>{formatAmount(row.contractAmount, row.currency)}</div>
                          <div className="richer-cell-muted">{taxSummaryLabel(row.taxBasis, row.taxRate)}</div>
                        </td>
                        <td>
                          <div>{row.otherCostAmount && row.otherCostAmount !== "0.00" ? formatAmount(row.otherCostAmount, row.currency) : "—"}</div>
                        </td>
                        <td>
                          <strong>{formatAmount(row.cashAmount, row.currency)}</strong>
                        </td>
                        <td>
                          <div>{row.paymentDays !== null ? `账期 ${row.paymentDays} 天` : "账期未填"}</div>
                          <div className="richer-cell-muted">
                            {row.expectedCashDate
                              ? `预计 ${formatBusinessDate(row.expectedCashDate)}`
                              : row.cashBaseDate
                                ? `基准日 ${formatBusinessDate(row.cashBaseDate)}`
                                : "缺少履行/生效日期"}
                          </div>
                        </td>
                        <td>
                          <div className="richer-attention-labels">
                            <Status tone={row.status === "effective" ? "positive" : "warning"}>
                              {row.status === "effective" ? "已生效" : "待核对"}
                            </Status>
                            {row.gaps.filter(gap => gap !== "合同待核对生效").map(gap => (
                              <Status key={gap} tone="warning">{gap}</Status>
                            ))}
                          </div>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              </section>
            </Stack>
          ) : null}

          {dimension === "customers" ? (
            visibleCustomers.length ? (
              <Table columns={REPORTS_CUSTOMERS_COLUMNS} label="按客户资金需求与利润对比表">
                <thead>
                  <tr>
                    <th>往来集团 / 币种</th>
                    <th>业务与合同数</th>
                    <th>预计销售额</th>
                    <th>预计采购成本</th>
                    <th>预计毛利 / 毛利率</th>
                    <th>采购资金流出</th>
                    <th>销售回款流入</th>
                    <th>预计最大资金占用</th>
                    <th>缺口与操作</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleCustomers.map(row => (
                    <tr key={`${row.customerGroupId ?? "unassigned"}-${row.currency}`}>
                      <td>
                        <strong>{row.customerGroupName}</strong>
                        <div className="richer-cell-muted">{row.currency}</div>
                      </td>
                      <td>
                        <div>{row.dealCount} 笔业务 · {row.contractCount} 份合同</div>
                        <div className="richer-cell-muted">
                          采 {row.purchaseContractCount} / 销 {row.saleContractCount}
                          {row.frameworkContractCount ? ` · 框架 ${row.frameworkContractCount}` : ""}
                        </div>
                      </td>
                      <td>{formatAmount(row.estimatedRevenueAmount, row.currency)}</td>
                      <td>{formatAmount(row.estimatedPurchaseCostAmount, row.currency)}</td>
                      <td>
                        <div><strong>{row.estimatedContributionMarginAmount !== null ? formatAmount(row.estimatedContributionMarginAmount, row.currency) : "待配齐采销"}</strong></div>
                        <div className="richer-cell-muted">
                          {row.estimatedContributionMarginRate ? formatPercent(row.estimatedContributionMarginRate) : "—"}
                          {row.health ? <> · <Status tone={HEALTH_TONES[row.health]}>{HEALTH_LABELS[row.health]}</Status></> : null}
                        </div>
                      </td>
                      <td>{formatAmount(row.totalPurchaseOutflowAmount, row.currency)}</td>
                      <td>{formatAmount(row.totalSaleInflowAmount, row.currency)}</td>
                      <td>
                        <div><strong>{row.peakCashOccupationAmount !== null ? formatAmount(row.peakCashOccupationAmount, row.currency) : "暂无法测算"}</strong></div>
                        <div className="richer-cell-muted">
                          {row.peakDate ? `峰值 ${formatBusinessDate(row.peakDate)}` : row.cashCoverage === "unavailable" ? "缺日期或账期" : "无垫付峰值"}
                        </div>
                      </td>
                      <td>
                        {row.warnings.length ? <div className="richer-cell-muted">{row.warnings[0]}</div> : <Status tone="positive">完整</Status>}
                        {row.customerGroupId ? (
                          <TextAction onClick={() => { setFilters(current => ({ ...current, customerGroupId: row.customerGroupId! })); setDimension("contracts") }}>
                            查看合同明细
                          </TextAction>
                        ) : null}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            ) : (
              <EmptyState title="暂无客户汇总数据" message="登记含币种的合同后，将按往来集团自动汇总资金需求与利润。" />
            )
          ) : null}

          {dimension === "tradeTypes" ? (
            visibleTradeTypes.length ? (
              <Table columns={REPORTS_TRADE_TYPES_COLUMNS} label="按贸易类型利润与资金对比表">
                <thead>
                  <tr>
                    <th>贸易类型 / 币种</th>
                    <th>合同组与合同数</th>
                    <th>预计销售额</th>
                    <th>采购成本 / 其他费用</th>
                    <th>整体毛利 / 毛利率</th>
                    <th>采购与费用流出</th>
                    <th>销售回款流入</th>
                    <th>所需资金（峰值）</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleTradeTypes.map(row => (
                    <tr key={`${row.tradeType}-${row.currency}`}>
                      <td>
                        <strong>{row.tradeType}</strong>
                        <div className="richer-cell-muted">{row.currency}</div>
                      </td>
                      <td>
                        <div>{row.dealCount} 个合同组 · {row.contractCount} 份合同</div>
                        <div className="richer-cell-muted">采 {row.purchaseContractCount} / 销 {row.saleContractCount}</div>
                      </td>
                      <td>{formatAmount(row.estimatedRevenueAmount, row.currency)}</td>
                      <td>
                        <div>{formatAmount(row.estimatedPurchaseCostAmount, row.currency)}</div>
                        <div className="richer-cell-muted">其他费用 {formatAmount(row.estimatedOtherCostAmount, row.currency)}</div>
                      </td>
                      <td>
                        <div><strong>{row.estimatedContributionMarginAmount !== null ? formatAmount(row.estimatedContributionMarginAmount, row.currency) : "待配齐采销"}</strong></div>
                        <div className="richer-cell-muted">
                          {row.estimatedContributionMarginRate ? formatPercent(row.estimatedContributionMarginRate) : "—"}
                          {row.health ? <> · <Status tone={HEALTH_TONES[row.health]}>{HEALTH_LABELS[row.health]}</Status></> : null}
                        </div>
                      </td>
                      <td>{formatAmount(row.totalPurchaseOutflowAmount, row.currency)}</td>
                      <td>{formatAmount(row.totalSaleInflowAmount, row.currency)}</td>
                      <td>
                        <div><strong>{row.peakCashOccupationAmount !== null ? formatAmount(row.peakCashOccupationAmount, row.currency) : "暂无法测算"}</strong></div>
                        <div className="richer-cell-muted">
                          {row.peakDate ? `峰值 ${formatBusinessDate(row.peakDate)}` : row.cashCoverage === "unavailable" ? "缺日期或账期" : "无垫付峰值"}
                        </div>
                      </td>
                      <td>
                        <TextAction onClick={() => { setFilters(current => ({ ...current, tradeType: row.isUnclassified ? "__unclassified__" : row.tradeType })); setDimension("contracts") }}>
                          查看该类归组
                        </TextAction>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            ) : (
              <EmptyState title="暂无贸易类型汇总数据" message="为合同归组标记「贸易类型」（如内贸、进口、出口、转口）后，将按贸易业务类型自动汇总盈亏与资金需求。" />
            )
          ) : null}

          {dimension === "months" ? (
            <Stack>
              {visibleMonths.length ? (
                <Table columns={REPORTS_MONTHS_COLUMNS} label="按月份资金需求与利润表">
                  <thead>
                    <tr>
                      <th>月份 / 币种</th>
                      <th>涉及合同</th>
                      <th>当月采购付款（流出）</th>
                      <th>当月销售回款（流入）</th>
                      <th>当月净现金流</th>
                      <th>当月峰值资金占用</th>
                      <th>当月预计销售额</th>
                      <th>当月预计毛利</th>
                      <th>说明</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleMonths.map(row => (
                      <tr key={`${row.month}-${row.currency}`}>
                        <td>
                          <strong>{row.month}</strong>
                          <div className="richer-cell-muted">{row.currency}</div>
                        </td>
                        <td>{row.contractCount} 份</td>
                        <td>{formatAmount(row.purchaseOutflowAmount, row.currency)}</td>
                        <td>{formatAmount(row.saleInflowAmount, row.currency)}</td>
                        <td>{formatAmount(row.netCashFlowAmount, row.currency)}</td>
                        <td>
                          <strong>{formatAmount(row.monthPeakCashOccupationAmount, row.currency)}</strong>
                          <div className="richer-cell-muted">{row.monthPeakDate ? `峰值 ${formatBusinessDate(row.monthPeakDate)}` : "无垫付峰值"}</div>
                        </td>
                        <td>{formatAmount(row.estimatedRevenueAmount, row.currency)}</td>
                        <td>{row.estimatedContributionMarginAmount !== null ? formatAmount(row.estimatedContributionMarginAmount, row.currency) : "—"}</td>
                        <td>{row.warnings.length ? <TruncatedCell className="richer-cell-muted">{row.warnings.join("；")}</TruncatedCell> : <Status tone="positive">完整</Status>}</td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              ) : (
                <EmptyState title="暂无按月资金排期" message="为合同补齐履行/生效日期和账期天数后，将自动生成月度资金需求表。" />
              )}

              {visibleCurrencies.map(bucket => bucket.cash.timeline.length ? (
                <Stack compact key={`timeline-${bucket.currency}`}>
                  <LineChart
                    title={`${bucket.currency} 预计资金占用时间线`}
                    tone="warning"
                    points={bucket.cash.timeline.map(point => {
                      const cumulative = Number(point.cumulativePosition)
                      const occupation = Number.isFinite(cumulative) ? Math.max(0, -cumulative) : 0
                      return {
                        label: point.date,
                        value: occupation,
                        valueLabel: formatAmount(occupation.toFixed(2), bucket.currency),
                        emphasized: point.date === bucket.cash.peakDate,
                      }
                    })}
                  />
                  <details className="richer-chart-details">
                    <summary>查看 {bucket.currency} 逐日资金事件明细（{bucket.cash.events.length} 笔）</summary>
                    <Table columns={REPORTS_CASH_EVENTS_COLUMNS} label={`${bucket.currency} 合同资金事件明细`}>
                      <thead>
                        <tr>
                          <th>预计收付日</th>
                          <th>合同编号</th>
                          <th>客户与业务</th>
                          <th>方向</th>
                          <th>含税资金额</th>
                          <th>合同状态</th>
                        </tr>
                      </thead>
                      <tbody>
                        {bucket.cash.events.map((event, idx) => (
                          <tr key={`${event.contractId ?? event.otherCostItemId ?? idx}-${event.date}-${idx}`}>
                            <td>{formatBusinessDate(event.date)}</td>
                            <td>
                              {event.contractId && onOpen ? (
                                <TextAction onClick={() => openContract(event.contractId!)}>{event.contractNumber}</TextAction>
                              ) : event.contractNumber}
                            </td>
                            <td>{event.customerGroupName ?? "未归类客户"} · {event.dealCode}</td>
                            <td><Status tone={event.direction === "outflow" ? "warning" : "positive"}>{event.sourceType === "freight" ? "整车运费流出" : event.sourceType === "other_cost" ? "其他费用流出" : event.direction === "outflow" ? "采购流出" : "销售回款"}</Status></td>
                            <td>{formatAmount(event.amount, event.currency)}</td>
                            <td><Status tone={event.status === "effective" || event.status === "reconciled" || event.status === "allocated" ? "positive" : "neutral"}>{event.status === "effective" ? "已生效" : event.status === "draft" ? "待核对" : event.status === "reconciled" ? "已冲抵" : event.status === "allocated" ? "已分摊" : event.status === "actual" ? "实际费用" : "预估费用"}</Status></td>
                          </tr>
                        ))}
                      </tbody>
                    </Table>
                  </details>
                </Stack>
              ) : null)}

              {visibleUnscheduled.length ? (
                <section className="richer-warning-list" aria-label="暂未排入资金时间线的合同">
                  <strong>暂未排入资金时间线的合同（{visibleUnscheduled.length} 份）</strong>
                  <p className="richer-cell-muted">以下合同（含框架合同）因缺少数量、价格、履行/生效日期或账期，未计入上方时间线与峰值资金占用，请如实补全后再测算：</p>
                  <Table columns={REPORTS_UNSCHEDULED_COLUMNS} label="未排期合同缺口清单">
                    <thead>
                      <tr>
                        <th>合同编号</th>
                        <th>结构 / 方向</th>
                        <th>客户与业务</th>
                        <th>缺口说明</th>
                      </tr>
                    </thead>
                    <tbody>
                      {visibleUnscheduled.map(row => (
                        <tr key={row.contractId}>
                          <td>
                            {onOpen ? (
                              <TextAction onClick={() => openContract(row.contractId)}>{row.contractNumber}</TextAction>
                            ) : row.contractNumber}
                          </td>
                          <td>{row.contractStructure === "framework" ? "框架合同" : "完整合同"} · {row.direction === "purchase" ? "采购" : "销售"}</td>
                          <td>{row.customerGroupName ?? "未归类客户"} · {row.dealCode}</td>
                          <td>{row.gaps.join("；")}</td>
                        </tr>
                      ))}
                    </tbody>
                  </Table>
                </section>
              ) : null}
            </Stack>
          ) : null}
        </Panel>
      ) : null}
    </Stack>
  )
}
