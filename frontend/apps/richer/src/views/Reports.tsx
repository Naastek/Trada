import { useEffect, useMemo, useState } from "react"
import { isReadOnlyPreviewActive } from "@trada/shared/browserTransport"
import { ChoiceSelectControl } from "@trada/ui/choiceSelect"
import { DynamicSummary } from "@trada/ui/dynamicSummary"
import { Button, SegmentedControl, TextAction } from "@trada/ui/controls"
import { MonthInput } from "@trada/ui/form"
import { RowActions, Stack } from "@trada/ui/layout"
import { Modal, Panel } from "@trada/ui/surfaces"
import { EmptyState, ErrorState, LoadingState } from "@trada/ui/states"
import { DataTable, TruncatedCell, type DataTableColumn } from "@trada/ui/table"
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
import { decimalToWorking, workingToCents } from "../amountMath"
import { ContributionComparison } from "../ContributionComparison"
import { contributionApi, type ContributionDimension, type ContributionMode, type ContributionReport, type ContributionRow } from "../contributionApi"
import { contractAnalysisSummaryItems, nonReadyAnalysisSummaryItems } from "../summaryItems"
import { notify } from "../toast"
import { VerifiedProfitReview } from "../VerifiedProfitReview"
import type { Selection } from "../workflowTypes"
import {
  dealDisplayName,
  errorMessage,
  formatAmount,
  formatBusinessDate,
  formatPercent,
  formatQuantity,
  labelOfOwner,
  labelOfParty,
  type BusinessMapTab,
} from "../workspaceModel"
import { Metric, Status } from "../components/WorkspacePrimitives"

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

type CockpitMode = "gross_margin" | "verified_profit"
type DimensionTab = "contracts" | "customers" | "tradeTypes" | "months"
type ChartPoint = { label: string; value: number; valueLabel: string; emphasized?: boolean }

function shanghaiMonthNow(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
  }).format(new Date())
}

function diffDecimalCents(left: string | null | undefined, right: string | null | undefined): bigint | null {
  const leftWorking = decimalToWorking(left)
  const rightWorking = decimalToWorking(right)
  if (leftWorking === null || rightWorking === null) return null
  return workingToCents(leftWorking) - workingToCents(rightWorking)
}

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
  onReload,
}: {
  boot: Bootstrap
  onNavigateToBusinessDeal: (deal: TradeDeal, tab: BusinessMapTab) => void
  onOpen?: (selection: Selection) => void
  onReload?: () => void
}) {
  const [cockpitMode, setCockpitMode] = useState<CockpitMode>("gross_margin")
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

  // Verified monthly profit comparison & declaration modal state
  const [verifiedMonth, setVerifiedMonth] = useState<string>(() => shanghaiMonthNow())
  const [verifiedDimension, setVerifiedDimension] = useState<ContributionDimension>("trade_deal")
  const [verifiedDisplayMode, setVerifiedDisplayMode] = useState<ContributionMode>("verified")
  const [verifiedCurrency, setVerifiedCurrency] = useState<Currency | "">("")
  const [verifiedCustomerGroupId, setVerifiedCustomerGroupId] = useState("")
  const [verifiedReport, setVerifiedReport] = useState<ContributionReport | null>(null)
  const [estimatedReport, setEstimatedReport] = useState<ContributionReport | null>(null)
  const [verifiedLoading, setVerifiedLoading] = useState(false)
  const [verifiedError, setVerifiedError] = useState("")
  const [verifiedReloadNonce, setVerifiedReloadNonce] = useState(0)
  const [verifiedReviewTarget, setVerifiedReviewTarget] = useState<{ deal: TradeDeal; month: string; currency: Currency } | null>(null)
  const [verifiedModalSaving, setVerifiedModalSaving] = useState(false)
  const canDeclareVerifiedProfit = boot.capabilities.settle && !isReadOnlyPreviewActive()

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

  useEffect(() => {
    if (cockpitMode !== "verified_profit") return
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(verifiedMonth)) return
    let cancelled = false
    setVerifiedLoading(true)
    setVerifiedError("")
    const commonFilters = {
      month: verifiedMonth,
      dimension: verifiedDimension,
      customerGroupId: verifiedCustomerGroupId || undefined,
      currency: verifiedCurrency || undefined,
    }
    void Promise.all([
      contributionApi.report({ ...commonFilters, mode: "verified" }),
      contributionApi.report({ ...commonFilters, mode: "estimated" }),
    ])
      .then(([nextVerified, nextEstimated]) => {
        if (cancelled) return
        setVerifiedReport(nextVerified)
        setEstimatedReport(nextEstimated)
      })
      .catch((cause: unknown) => {
        if (!cancelled) setVerifiedError(errorMessage(cause, "加载月度核实利润对比失败"))
      })
      .finally(() => {
        if (!cancelled) setVerifiedLoading(false)
      })
    return () => { cancelled = true }
  }, [cockpitMode, verifiedMonth, verifiedDimension, verifiedCustomerGroupId, verifiedCurrency, verifiedReloadNonce])

  const dealsById = useMemo(() => new Map(boot.deals.map((deal) => [deal.id, deal])), [boot.deals])

  const openVerifiedProfitModal = (dealId: string, currency?: Currency | null, month?: string) => {
    const deal = dealsById.get(dealId)
    if (!deal) return
    const targetCurrency = currency ?? deal.currency ?? boot.currencies[0] ?? "CNY"
    const targetMonth = month && /^\d{4}-(0[1-9]|1[0-2])$/.test(month) ? month : verifiedMonth
    setVerifiedReviewTarget({ deal, month: targetMonth, currency: targetCurrency })
  }

  const verifiedComparisonBuckets = useMemo(() => {
    const currencies = new Set<Currency>()
    for (const bucket of estimatedReport?.buckets ?? []) currencies.add(bucket.currency)
    for (const bucket of verifiedReport?.buckets ?? []) currencies.add(bucket.currency)
    return [...currencies].sort().map((currency) => {
      const estBucket = estimatedReport?.buckets.find((b) => b.currency === currency) ?? null
      const verBucket = verifiedReport?.buckets.find((b) => b.currency === currency) ?? null
      const estById = new Map((estBucket?.rows ?? []).map((row) => [row.id, row]))
      const verById = new Map((verBucket?.rows ?? []).map((row) => [row.id, row]))
      const allIds = new Set<string>([...estById.keys(), ...verById.keys()])
      const rows = [...allIds].map((id) => {
        const est = estById.get(id) ?? null
        const ver = verById.get(id) ?? null
        const primary: ContributionRow = (verifiedDisplayMode === "verified" ? ver : est) ?? est ?? ver!
        const hasVerified = Boolean(ver && ver.includedDealCount > 0)
        const hasEstimated = Boolean(est && est.includedDealCount > 0)
        const varianceCents = hasVerified && hasEstimated ? diffDecimalCents(ver!.profitAmount, est!.profitAmount) : null
        return {
          id,
          label: primary.label,
          customerGroupId: primary.customerGroupId,
          businessPortfolioId: primary.businessPortfolioId,
          dealId: primary.dealId,
          currency,
          estimatedSalesAmount: hasEstimated ? est!.salesAmount : null,
          estimatedProfitAmount: hasEstimated ? est!.profitAmount : null,
          verifiedSalesAmount: hasVerified ? ver!.salesAmount : null,
          verifiedProfitAmount: hasVerified ? ver!.profitAmount : null,
          verifiedProfitRate: hasVerified ? ver!.profitRate : null,
          hasVerified,
          varianceCents,
          includedExecutionCount: ver?.includedExecutionCount ?? 0,
          selectedExecutionCount: ver?.selectedExecutionCount ?? est?.selectedExecutionCount ?? 0,
          blockers: ver?.blockers ?? [],
        }
      })
      const chartSourceRows = (verifiedDisplayMode === "verified" ? verBucket?.rows : estBucket?.rows) ?? []
      const chartItems = chartSourceRows
        .filter((row) => row.includedDealCount > 0)
        .map((row) => ({
          id: row.id,
          label: row.label,
          salesAmount: row.salesAmount,
          profitAmount: row.profitAmount,
        }))
      return {
        currency,
        estBucket,
        verBucket,
        rows,
        chartItems,
      }
    })
  }, [estimatedReport, verifiedDisplayMode, verifiedReport])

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
      <div className="richer-analysis-tools" role="region" aria-label="经营透视模式切换">
        <SegmentedControl
          ariaLabel="经营透视模式"
          value={cockpitMode}
          onChange={setCockpitMode}
          options={[
            { value: "gross_margin", label: "经营毛利分析" },
            { value: "verified_profit", label: "月度核实利润" },
          ]}
        />
      </div>

      {cockpitMode === "verified_profit" ? (
        <Stack>
          <Panel
            title="月度已核实利润申报与对比"
            actions={
              <div className="richer-analysis-tools">
                <MonthInput
                  ariaLabel="业务月份"
                  value={verifiedMonth}
                  onChange={setVerifiedMonth}
                />
                <SegmentedControl
                  ariaLabel="利润对比口径"
                  value={verifiedDisplayMode}
                  onChange={setVerifiedDisplayMode}
                  options={[
                    { value: "verified", label: "月度已核实利润" },
                    { value: "estimated", label: "预估经营毛利" },
                  ]}
                />
                <SegmentedControl
                  ariaLabel="核实利润聚合维度"
                  value={verifiedDimension}
                  onChange={setVerifiedDimension}
                  options={[
                    { value: "trade_deal", label: "按子业务" },
                    { value: "customer_group", label: "按客户集团" },
                    { value: "business_portfolio", label: "按业务组" },
                  ]}
                />
                {customerOptions.length > 0 ? (
                  <ChoiceSelectControl
                    label="往来集团"
                    allLabel="全部往来集团"
                    options={customerOptions}
                    selectedValues={verifiedCustomerGroupId ? [verifiedCustomerGroupId] : []}
                    onSelectedValuesChange={(values) => setVerifiedCustomerGroupId(values[0] ?? "")}
                    sortOptions={false}
                  />
                ) : null}
                {boot.currencies.length > 1 ? (
                  <ChoiceSelectControl
                    label="币种"
                    allLabel="全部币种"
                    options={boot.currencies.map((c) => ({ value: c, label: c }))}
                    selectedValues={verifiedCurrency ? [verifiedCurrency] : []}
                    onSelectedValuesChange={(values) => setVerifiedCurrency((values[0] as Currency) ?? "")}
                    sortOptions={false}
                  />
                ) : null}
              </div>
            }
          >
            {verifiedLoading ? (
              <LoadingState motif="stack" message="正在加载预估经营毛利与月度已核实利润对比…" />
            ) : verifiedError ? (
              <ErrorState
                title="月度核实利润加载失败"
                message={verifiedError}
                action={<Button onClick={() => setVerifiedReloadNonce((v) => v + 1)}>重试</Button>}
              />
            ) : verifiedComparisonBuckets.length > 0 ? (
              <Stack>
                {verifiedComparisonBuckets.map((bucket) => (
                  <div className="richer-currency-overview" key={`verified-${bucket.currency}`}>
                    <div className="richer-currency-overview__head">
                      <strong>{bucket.currency} · {verifiedMonth} 预估经营毛利与月度已核实利润对比</strong>
                      <span>
                        已核实 {bucket.verBucket?.includedDealCount ?? 0} / {bucket.verBucket?.selectedDealCount ?? bucket.estBucket?.selectedDealCount ?? 0} 笔子业务
                      </span>
                    </div>
                    <div className="richer-metrics">
                      <Metric
                        label="预估经营毛利"
                        value={bucket.estBucket && bucket.estBucket.includedDealCount > 0 ? formatAmount(bucket.estBucket.totalProfitAmount, bucket.currency) : "—"}
                        note={bucket.estBucket ? `预估销售额 ${formatAmount(bucket.estBucket.totalSalesAmount, bucket.currency)}` : "本月无预估执行"}
                      />
                      <Metric
                        label="月度已核实利润"
                        value={bucket.verBucket && bucket.verBucket.includedDealCount > 0 ? formatAmount(bucket.verBucket.totalProfitAmount, bucket.currency) : "待核实"}
                        tone={bucket.verBucket && bucket.verBucket.includedDealCount > 0 ? (bucket.verBucket.totalProfitAmount.startsWith("-") ? "critical" : "positive") : "warning"}
                        note={bucket.verBucket && bucket.verBucket.includedDealCount > 0 ? `已核实销售额 ${formatAmount(bucket.verBucket.totalSalesAmount, bucket.currency)}` : "逐笔完成五项成本核实后自动汇总"}
                      />
                      <Metric
                        label="已核实执行覆盖"
                        value={`${bucket.verBucket?.includedExecutionCount ?? 0} / ${bucket.verBucket?.selectedExecutionCount ?? bucket.estBucket?.selectedExecutionCount ?? 0}`}
                        note="仅纳入完成五项核实留证的子业务，未核实不计作 0"
                      />
                    </div>

                    {bucket.chartItems.length > 0 ? (
                      <ContributionComparison
                        currency={bucket.currency}
                        items={bucket.chartItems}
                        onSelect={(selectedId) => {
                          const targetRow = bucket.rows.find((r) => r.id === selectedId)
                          if (targetRow?.dealId) {
                            openVerifiedProfitModal(targetRow.dealId, bucket.currency, verifiedMonth)
                          } else if (verifiedDimension === "customer_group" && targetRow?.customerGroupId) {
                            setVerifiedCustomerGroupId(targetRow.customerGroupId)
                            setVerifiedDimension("trade_deal")
                          }
                        }}
                      />
                    ) : (
                      <EmptyState
                        title={verifiedDisplayMode === "verified" ? `${verifiedMonth}（${bucket.currency}）尚无已核实利润声明` : `${verifiedMonth}（${bucket.currency}）暂无可比较的预估经营毛利`}
                        message={verifiedDisplayMode === "verified" ? "请在下表中点击子业务右侧的「核实利润」，完成运费、直接成本、其他费用、差异调整与特殊损失五项核实留证。" : "请切换其他月份或先确认该月执行记录。"}
                      />
                    )}

                    <DataTable
                      ariaLabel={`${bucket.currency} 预估经营毛利与月度已核实利润对比表`}
                      tableId={`richer.reports.verified_comparison.${bucket.currency}`}
                      viewMode="full"
                      columns={[
                        {
                          key: "label",
                          title: verifiedDimension === "trade_deal" ? "子业务" : verifiedDimension === "customer_group" ? "往来集团" : "业务组",
                          width: "wide-content",
                          getValue: (row) => row.label,
                          render: (row) => <strong>{row.label}</strong>,
                        },
                        {
                          key: "estSales",
                          title: "预估销售额",
                          width: "amount",
                          numeric: true,
                          render: (row) => row.estimatedSalesAmount !== null ? formatAmount(row.estimatedSalesAmount, row.currency) : "—",
                        },
                        {
                          key: "estProfit",
                          title: "预估经营毛利",
                          width: "amount",
                          numeric: true,
                          render: (row) => row.estimatedProfitAmount !== null ? formatAmount(row.estimatedProfitAmount, row.currency) : "—",
                        },
                        {
                          key: "verProfit",
                          title: "月度已核实利润",
                          width: "amount",
                          numeric: true,
                          render: (row) => row.hasVerified && row.verifiedProfitAmount !== null ? (
                            <>
                              <strong>{formatAmount(row.verifiedProfitAmount, row.currency)}</strong>
                              <div className="richer-cell-muted">
                                {row.verifiedProfitRate !== null ? `利润率 ${formatPercent(row.verifiedProfitRate)}` : "—"}
                              </div>
                            </>
                          ) : (
                            <Status tone="warning">待核实</Status>
                          ),
                        },
                        {
                          key: "variance",
                          title: "核实差额（实绩 − 预估）",
                          width: "amount",
                          numeric: true,
                          render: (row) => row.varianceCents !== null ? formatAmount(row.varianceCents, row.currency) : "—",
                        },
                        {
                          key: "coverage",
                          title: "核实进度与阻断",
                          width: "content",
                          minWidth: "10rem",
                          render: (row) => row.hasVerified ? (
                            <Status tone="positive">已核实（{row.includedExecutionCount}/{row.selectedExecutionCount}）</Status>
                          ) : row.blockers.length > 0 ? (
                            <TruncatedCell className="richer-cell-muted">{row.blockers[0]!.message}</TruncatedCell>
                          ) : (
                            <Status tone="neutral">未提交声明</Status>
                          ),
                        },
                        {
                          key: "actions",
                          title: "操作",
                          width: "actions",
                          resizable: false,
                          render: (row) => {
                            const matchedDeal = row.dealId ? dealsById.get(row.dealId) : undefined
                            return (
                              <RowActions>
                                {matchedDeal ? (
                                  <TextAction onClick={() => openVerifiedProfitModal(matchedDeal.id, row.currency, verifiedMonth)}>
                                    {canDeclareVerifiedProfit && matchedDeal.status === "active" ? "核实利润" : "查看核实结果"}
                                  </TextAction>
                                ) : row.customerGroupId ? (
                                  <TextAction
                                    onClick={() => {
                                      setVerifiedCustomerGroupId(row.customerGroupId!)
                                      setVerifiedDimension("trade_deal")
                                    }}
                                  >
                                    按子业务核实
                                  </TextAction>
                                ) : null}
                                {matchedDeal ? (
                                  <TextAction onClick={() => openDeal(matchedDeal.id, "outcome")}>进入归组</TextAction>
                                ) : null}
                              </RowActions>
                            )
                          },
                        },
                      ] satisfies DataTableColumn<(typeof bucket.rows)[number]>[]}
                      rowKey={(row) => `${bucket.currency}-${row.id}`}
                      rows={bucket.rows}
                      stickyFirstColumn
                      tableClassName="richer-table"
                      viewportClassName="richer-table-scroll"
                    />
                  </div>
                ))}
              </Stack>
            ) : (
              <Stack compact>
                <EmptyState
                  title={`${verifiedMonth} 暂无可对比的子业务执行记录`}
                  message="您仍可直接选择下方进行中的子业务，核查其当月已对账数据并提交月度已核实利润声明。"
                />
                {boot.deals.length > 0 ? (
                  <DataTable
                    ariaLabel="可直接发起核实利润的子业务列表"
                    tableId="richer.reports.verified_direct_deals"
                    viewMode="compact"
                    columns={[
                      { key: "deal", title: "子业务", width: "wide-content", render: (deal) => <strong>{dealDisplayName(deal)}</strong> },
                      { key: "code", title: "编码", width: "identity", render: (deal) => deal.code },
                      { key: "currency", title: "默认币种", width: "status", render: (deal) => deal.currency ?? "—" },
                      {
                        key: "actions",
                        title: "操作",
                        width: "actions",
                        resizable: false,
                        render: (deal) => (
                          <RowActions>
                            <TextAction onClick={() => openVerifiedProfitModal(deal.id, deal.currency, verifiedMonth)}>
                              {canDeclareVerifiedProfit && deal.status === "active" ? "核实利润" : "查看核实结果"}
                            </TextAction>
                            <TextAction onClick={() => openDeal(deal.id, "outcome")}>进入归组</TextAction>
                          </RowActions>
                        ),
                      },
                    ] satisfies DataTableColumn<TradeDeal>[]}
                    rowKey={(deal) => deal.id}
                    rows={boot.deals.filter((deal) => !verifiedCustomerGroupId || deal.customerGroupId === verifiedCustomerGroupId)}
                    tableClassName="richer-table"
                    viewportClassName="richer-table-scroll"
                  />
                ) : null}
              </Stack>
            )}
          </Panel>
        </Stack>
      ) : (
        <>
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
        {pending ? <LoadingState motif="stack" message="正在更新经营透视测算…" /> : null}
        {loadError ? <ErrorState message={loadError} action={<Button onClick={() => setRetryNonce(value => value + 1)}>重试</Button>} /> : null}
        {resultsReady && visibleCurrencies.length > 0 ? (
          <Stack compact>
            {visibleCurrencies.map(bucket => (
              <div className="richer-currency-overview" key={bucket.currency}>
                <div className="richer-currency-overview__head">
                  <strong>{bucket.currency} 经营毛利与资金总览</strong>
                  <span>{bucket.contractCount} 份合同（采购 {bucket.purchaseContractCount} · 销售 {bucket.saleContractCount}）</span>
                  {cashCoverageBadge(bucket.cash.coverage)}
                </div>
                <div className="richer-metrics">
                  <Metric
                    label="整体预计经营毛利"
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
                    label="履约经营毛利"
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
            <SegmentedControl
              ariaLabel="透视维度"
              value={dimension}
              onChange={setDimension}
              options={[
                { value: "contracts", label: `按合同组 / 单合同（${visibleDeals.length}）` },
                { value: "customers", label: `按客户（${visibleCustomers.length}）` },
                { value: "tradeTypes", label: `按贸易类型（${visibleTradeTypes.length}）` },
                { value: "months", label: `按时间（${visibleMonths.length}）` },
              ]}
            />
          }
        >
          {dimension === "contracts" ? (
            <Stack>
              <section aria-label="按合同归组汇总">
                <h3 className="richer-section-heading">子业务经营毛利与所需资金</h3>
                {visibleDeals.length ? (
                  <DataTable
                    ariaLabel="合同归组利润与资金占用表"
                    tableId="richer.reports.deal_profit_funding"
                    viewMode="full"
                    columns={[
                      {
                        key: "deal",
                        title: "合同归组 / 客户与贸易类型",
                        width: "wide-content",
                        getValue: (row) => `${row.name?.trim() || row.code} ${row.customerGroupName ?? ""} ${row.tradeType ?? ""} ${row.code}`,
                        render: (row) => (
                          <>
                            <strong>{row.name?.trim() || row.code}</strong>
                            <div className="richer-cell-muted">
                              {row.customerGroupName ?? "未归类客户"}
                              {row.tradeType ? ` · ${row.tradeType}` : ""}
                              {` · ${row.code}`}
                            </div>
                          </>
                        ),
                      },
                      ...(reporting.scope === "global" ? [{ key: "owner", title: "负责人", width: "status" as const, minWidth: "6.5rem", getValue: (row: (typeof visibleDeals)[number]) => labelOfOwner(boot, row.ownerAuthUserId), render: (row: (typeof visibleDeals)[number]) => labelOfOwner(boot, row.ownerAuthUserId) }] : []),
                      {
                        key: "contracts",
                        title: "采销合同与数量",
                        width: "content",
                        minWidth: "11rem",
                        getValue: (row) => `采 ${row.purchaseContractCount} / 销 ${row.saleContractCount}`,
                        render: (row) => (
                          <>
                            <div>采 {row.purchaseContractCount} 份 / 销 {row.saleContractCount} 份</div>
                            <div className="richer-cell-muted">
                              {row.quantityUnit
                                ? `采 ${row.purchaseQuantity ? formatQuantity(row.purchaseQuantity) : "—"} / 销 ${row.saleQuantity ? formatQuantity(row.saleQuantity) : "—"} ${row.quantityUnit}`
                                : "数量或单位待补"}
                            </div>
                          </>
                        ),
                      },
                      { key: "revenue", title: "预计销售额", width: "amount", numeric: true, filterType: "number", getValue: (row) => row.revenueAmount, render: (row) => formatAmount(row.revenueAmount, row.currency) },
                      {
                        key: "cost",
                        title: "采购成本 / 业务费用",
                        width: "amount",
                        minWidth: "10.5rem",
                        numeric: true,
                        filterType: "number",
                        getValue: (row) => row.purchaseCostAmount,
                        render: (row) => (
                          <>
                            <div>{formatAmount(row.purchaseCostAmount, row.currency)}</div>
                            <div className="richer-cell-muted">
                              业务费用 {formatAmount(row.otherCostAmount ?? row.directCostAmount, row.currency)}
                            </div>
                          </>
                        ),
                      },
                      {
                        key: "margin",
                        title: "整体毛利 / 毛利率",
                        width: "amount",
                        minWidth: "10.5rem",
                        numeric: true,
                        filterType: "number",
                        getValue: (row) => row.contributionMarginAmount,
                        render: (row) => (
                          <>
                            <div>
                              <strong>{row.contributionMarginAmount !== null ? formatAmount(row.contributionMarginAmount, row.currency) : "待补条款"}</strong>
                            </div>
                            <div className="richer-cell-muted">
                              {row.marginRate ? formatPercent(row.marginRate) : "—"}
                              {row.health ? <> · <Status tone={HEALTH_TONES[row.health]}>{HEALTH_LABELS[row.health]}</Status></> : null}
                            </div>
                          </>
                        ),
                      },
                      {
                        key: "cash",
                        title: "所需资金（峰值）",
                        width: "amount",
                        minWidth: "10.5rem",
                        numeric: true,
                        filterType: "number",
                        getValue: (row) => row.peakCashOccupationAmount,
                        render: (row) => (
                          <>
                            <div>
                              <strong>{row.peakCashOccupationAmount !== null ? formatAmount(row.peakCashOccupationAmount, row.currency) : "暂无法测算"}</strong>
                            </div>
                            <div className="richer-cell-muted">
                              {row.peakDate ? `峰值 ${formatBusinessDate(row.peakDate)}` : row.cashCoverage === "unavailable" ? "缺日期或账期" : "无垫付峰值"}
                            </div>
                          </>
                        ),
                      },
                      {
                        key: "gaps",
                        title: "口径与缺口",
                        width: "content",
                        minWidth: "9.5rem",
                        render: (row) => row.warnings.length ? (
                          <details>
                            <summary><Status tone="warning">{row.warnings.length} 项提示</Status></summary>
                            <ul>{[...row.notes, ...row.warnings].map((note, idx) => <li key={idx}>{note}</li>)}</ul>
                          </details>
                        ) : (
                          <Status tone="positive">条款完整</Status>
                        ),
                      },
                      {
                        key: "actions",
                        title: "操作",
                        width: "actions",
                        minWidth: "9.5rem",
                        resizable: false,
                        render: (row) => {
                          const matchedDeal = dealsById.get(row.dealId)
                          return (
                            <RowActions>
                              {matchedDeal ? (
                                <TextAction onClick={() => openVerifiedProfitModal(row.dealId, row.currency, filters.month || verifiedMonth)}>
                                  {canDeclareVerifiedProfit && matchedDeal.status === "active" ? "核实利润" : "查看核实结果"}
                                </TextAction>
                              ) : null}
                              <TextAction onClick={() => openDeal(row.dealId, "outcome")}>进入归组</TextAction>
                            </RowActions>
                          )
                        },
                      },
                    ] satisfies DataTableColumn<(typeof visibleDeals)[number]>[]}
                    rowKey={(row) => `${row.dealId}-${row.currency}`}
                    rows={visibleDeals}
                    stickyFirstColumn
                    tableClassName="richer-table"
                    viewportClassName="richer-table-scroll"
                  />
                ) : (
                  <EmptyState title="暂无合同归组汇总记录" message="在「合同归组」中将相关采销合同归组后将自动生成配对盈亏与资金测算。" />
                )}
              </section>

              <section aria-label="逐份合同资金与条款明细">
                <h3 className="richer-section-heading">逐份合同明细</h3>
                <DataTable
                  ariaLabel="逐份合同资金与条款明细表"
                  tableId="richer.reports.contract_funding_details"
                  viewMode="full"
                  columns={[
                    {
                      key: "contract",
                      title: "合同编号 / 方向",
                      width: "wide-content",
                      getValue: (row) => `${row.contractNumber} ${row.direction === "purchase" ? "采购" : "销售"}`,
                      render: (row) => (
                        <>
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
                        </>
                      ),
                    },
                    {
                      key: "customer",
                      title: "客户与所属归组",
                      width: "wide-content",
                      render: (row) => (
                        <>
                          <div>{row.customerGroupName ?? "未归类客户"}</div>
                          <div className="richer-cell-muted">
                            {labelOfParty(boot.parties, row.partyId)} · {row.dealName?.trim() || row.dealCode}
                            {row.tradeType ? `（${row.tradeType}）` : ""}
                          </div>
                        </>
                      ),
                    },
                    {
                      key: "product",
                      title: "产品与数量",
                      width: "content",
                      render: (row) => (
                        <>
                          <div>{row.productName ?? (row.category || "未指定产品")}</div>
                          <div className="richer-cell-muted">
                            {row.quantity && row.quantityUnit ? `${formatQuantity(row.quantity)} ${row.quantityUnit}` : "数量待补"}
                          </div>
                        </>
                      ),
                    },
                    {
                      key: "amount",
                      title: "合同金额 / 税率",
                      width: "amount",
                      numeric: true,
                      render: (row) => (
                        <>
                          <div>{formatAmount(row.contractAmount, row.currency)}</div>
                          <div className="richer-cell-muted">{taxSummaryLabel(row.taxBasis, row.taxRate)}</div>
                        </>
                      ),
                    },
                    {
                      key: "otherCost",
                      title: "挂接其他费用",
                      width: "amount",
                      numeric: true,
                      render: (row) => row.otherCostAmount && row.otherCostAmount !== "0.00" ? formatAmount(row.otherCostAmount, row.currency) : "—",
                    },
                    { key: "cashAmount", title: "含税资金额", width: "amount", numeric: true, render: (row) => <strong>{formatAmount(row.cashAmount, row.currency)}</strong> },
                    {
                      key: "payment",
                      title: "账期与预计收付日",
                      width: "date",
                      render: (row) => (
                        <>
                          <div>{row.paymentDays !== null ? `账期 ${row.paymentDays} 天` : "账期未填"}</div>
                          <div className="richer-cell-muted">
                            {row.expectedCashDate
                              ? `预计 ${formatBusinessDate(row.expectedCashDate)}`
                              : row.cashBaseDate
                                ? `基准日 ${formatBusinessDate(row.cashBaseDate)}`
                                : "缺少履行/生效日期"}
                          </div>
                        </>
                      ),
                    },
                    {
                      key: "status",
                      title: "状态与缺口",
                      width: "content",
                      render: (row) => (
                        <div className="richer-attention-labels">
                          <Status tone={row.status === "effective" ? "positive" : "warning"}>
                            {row.status === "effective" ? "已生效" : "待核对"}
                          </Status>
                          {row.gaps.filter(gap => gap !== "合同待核对生效").map(gap => (
                            <Status key={gap} tone="warning">{gap}</Status>
                          ))}
                        </div>
                      ),
                    },
                  ] satisfies DataTableColumn<(typeof visibleContracts)[number]>[]}
                  rowKey={(row) => row.contractId}
                  rows={visibleContracts}
                  stickyFirstColumn
                  tableClassName="richer-table"
                  viewportClassName="richer-table-scroll"
                />
              </section>
            </Stack>
          ) : null}

          {dimension === "customers" ? (
            visibleCustomers.length ? (
              <DataTable
                ariaLabel="按客户资金需求与利润对比表"
                tableId="richer.reports.customer_comparison"
                viewMode="full"
                columns={[
                  {
                    key: "customer",
                    title: "往来集团 / 币种",
                    width: "identity",
                    getValue: (row) => `${row.customerGroupName} ${row.currency}`,
                    render: (row) => (
                      <>
                        <strong>{row.customerGroupName}</strong>
                        <div className="richer-cell-muted">{row.currency}</div>
                      </>
                    ),
                  },
                  {
                    key: "counts",
                    title: "业务与合同数",
                    width: "content",
                    render: (row) => (
                      <>
                        <div>{row.dealCount} 笔业务 · {row.contractCount} 份合同</div>
                        <div className="richer-cell-muted">
                          采 {row.purchaseContractCount} / 销 {row.saleContractCount}
                          {row.frameworkContractCount ? ` · 框架 ${row.frameworkContractCount}` : ""}
                        </div>
                      </>
                    ),
                  },
                  { key: "revenue", title: "预计销售额", width: "amount", numeric: true, render: (row) => formatAmount(row.estimatedRevenueAmount, row.currency) },
                  { key: "cost", title: "预计采购成本", width: "amount", numeric: true, render: (row) => formatAmount(row.estimatedPurchaseCostAmount, row.currency) },
                  {
                    key: "margin",
                    title: "预计毛利 / 毛利率",
                    width: "amount",
                    numeric: true,
                    render: (row) => (
                      <>
                        <div><strong>{row.estimatedContributionMarginAmount !== null ? formatAmount(row.estimatedContributionMarginAmount, row.currency) : "待配齐采销"}</strong></div>
                        <div className="richer-cell-muted">
                          {row.estimatedContributionMarginRate ? formatPercent(row.estimatedContributionMarginRate) : "—"}
                          {row.health ? <> · <Status tone={HEALTH_TONES[row.health]}>{HEALTH_LABELS[row.health]}</Status></> : null}
                        </div>
                      </>
                    ),
                  },
                  { key: "outflow", title: "采购资金流出", width: "amount", numeric: true, render: (row) => formatAmount(row.totalPurchaseOutflowAmount, row.currency) },
                  { key: "inflow", title: "销售回款流入", width: "amount", numeric: true, render: (row) => formatAmount(row.totalSaleInflowAmount, row.currency) },
                  {
                    key: "peak",
                    title: "预计最大资金占用",
                    width: "amount",
                    numeric: true,
                    render: (row) => (
                      <>
                        <div><strong>{row.peakCashOccupationAmount !== null ? formatAmount(row.peakCashOccupationAmount, row.currency) : "暂无法测算"}</strong></div>
                        <div className="richer-cell-muted">
                          {row.peakDate ? `峰值 ${formatBusinessDate(row.peakDate)}` : row.cashCoverage === "unavailable" ? "缺日期或账期" : "无垫付峰值"}
                        </div>
                      </>
                    ),
                  },
                  {
                    key: "actions",
                    title: "缺口与操作",
                    width: "actions",
                    resizable: false,
                    render: (row) => (
                      <>
                        {row.warnings.length ? <div className="richer-cell-muted">{row.warnings[0]}</div> : <Status tone="positive">完整</Status>}
                        {row.customerGroupId ? (
                          <TextAction onClick={() => { setFilters(current => ({ ...current, customerGroupId: row.customerGroupId! })); setDimension("contracts") }}>
                            查看合同明细
                          </TextAction>
                        ) : null}
                      </>
                    ),
                  },
                ] satisfies DataTableColumn<(typeof visibleCustomers)[number]>[]}
                rowKey={(row) => `${row.customerGroupId ?? "unassigned"}-${row.currency}`}
                rows={visibleCustomers}
                stickyFirstColumn
                tableClassName="richer-table"
                viewportClassName="richer-table-scroll"
              />
            ) : (
              <EmptyState title="暂无客户汇总数据" message="登记含币种的合同后，将按往来集团自动汇总资金需求与利润。" />
            )
          ) : null}

          {dimension === "tradeTypes" ? (
            visibleTradeTypes.length ? (
              <DataTable
                ariaLabel="按贸易类型利润与资金对比表"
                tableId="richer.reports.trade_type_comparison"
                viewMode="full"
                columns={[
                  {
                    key: "tradeType",
                    title: "贸易类型 / 币种",
                    width: "identity",
                    getValue: (row) => `${row.tradeType} ${row.currency}`,
                    render: (row) => (
                      <>
                        <strong>{row.tradeType}</strong>
                        <div className="richer-cell-muted">{row.currency}</div>
                      </>
                    ),
                  },
                  {
                    key: "counts",
                    title: "合同组与合同数",
                    width: "content",
                    render: (row) => (
                      <>
                        <div>{row.dealCount} 个合同组 · {row.contractCount} 份合同</div>
                        <div className="richer-cell-muted">采 {row.purchaseContractCount} / 销 {row.saleContractCount}</div>
                      </>
                    ),
                  },
                  { key: "revenue", title: "预计销售额", width: "amount", numeric: true, render: (row) => formatAmount(row.estimatedRevenueAmount, row.currency) },
                  {
                    key: "cost",
                    title: "采购成本 / 其他费用",
                    width: "amount",
                    numeric: true,
                    render: (row) => (
                      <>
                        <div>{formatAmount(row.estimatedPurchaseCostAmount, row.currency)}</div>
                        <div className="richer-cell-muted">其他费用 {formatAmount(row.estimatedOtherCostAmount, row.currency)}</div>
                      </>
                    ),
                  },
                  {
                    key: "margin",
                    title: "整体毛利 / 毛利率",
                    width: "amount",
                    numeric: true,
                    render: (row) => (
                      <>
                        <div><strong>{row.estimatedContributionMarginAmount !== null ? formatAmount(row.estimatedContributionMarginAmount, row.currency) : "待配齐采销"}</strong></div>
                        <div className="richer-cell-muted">
                          {row.estimatedContributionMarginRate ? formatPercent(row.estimatedContributionMarginRate) : "—"}
                          {row.health ? <> · <Status tone={HEALTH_TONES[row.health]}>{HEALTH_LABELS[row.health]}</Status></> : null}
                        </div>
                      </>
                    ),
                  },
                  { key: "outflow", title: "采购与费用流出", width: "amount", numeric: true, render: (row) => formatAmount(row.totalPurchaseOutflowAmount, row.currency) },
                  { key: "inflow", title: "销售回款流入", width: "amount", numeric: true, render: (row) => formatAmount(row.totalSaleInflowAmount, row.currency) },
                  {
                    key: "peak",
                    title: "所需资金（峰值）",
                    width: "amount",
                    numeric: true,
                    render: (row) => (
                      <>
                        <div><strong>{row.peakCashOccupationAmount !== null ? formatAmount(row.peakCashOccupationAmount, row.currency) : "暂无法测算"}</strong></div>
                        <div className="richer-cell-muted">
                          {row.peakDate ? `峰值 ${formatBusinessDate(row.peakDate)}` : row.cashCoverage === "unavailable" ? "缺日期或账期" : "无垫付峰值"}
                        </div>
                      </>
                    ),
                  },
                  {
                    key: "actions",
                    title: "操作",
                    width: "actions",
                    resizable: false,
                    render: (row) => (
                      <TextAction onClick={() => { setFilters(current => ({ ...current, tradeType: row.isUnclassified ? "__unclassified__" : row.tradeType })); setDimension("contracts") }}>
                        查看该类归组
                      </TextAction>
                    ),
                  },
                ] satisfies DataTableColumn<(typeof visibleTradeTypes)[number]>[]}
                rowKey={(row) => `${row.tradeType}-${row.currency}`}
                rows={visibleTradeTypes}
                stickyFirstColumn
                tableClassName="richer-table"
                viewportClassName="richer-table-scroll"
              />
            ) : (
              <EmptyState title="暂无贸易类型汇总数据" message="为合同归组标记「贸易类型」（如内贸、进口、出口、转口）后，将按贸易业务类型自动汇总盈亏与资金需求。" />
            )
          ) : null}

          {dimension === "months" ? (
            <Stack>
              {visibleMonths.length ? (
                <DataTable
                  ariaLabel="按月份资金需求与利润表"
                  tableId="richer.reports.monthly_funding"
                  viewMode="full"
                  columns={[
                    {
                      key: "month",
                      title: "月份 / 币种",
                      width: "identity",
                      getValue: (row) => `${row.month} ${row.currency}`,
                      render: (row) => (
                        <>
                          <strong>{row.month}</strong>
                          <div className="richer-cell-muted">{row.currency}</div>
                        </>
                      ),
                    },
                    { key: "contracts", title: "涉及合同", width: "status", render: (row) => `${row.contractCount} 份` },
                    { key: "outflow", title: "当月采购付款（流出）", width: "amount", numeric: true, render: (row) => formatAmount(row.purchaseOutflowAmount, row.currency) },
                    { key: "inflow", title: "当月销售回款（流入）", width: "amount", numeric: true, render: (row) => formatAmount(row.saleInflowAmount, row.currency) },
                    { key: "net", title: "当月净现金流", width: "amount", numeric: true, render: (row) => formatAmount(row.netCashFlowAmount, row.currency) },
                    {
                      key: "peak",
                      title: "当月峰值资金占用",
                      width: "amount",
                      render: (row) => (
                        <>
                          <strong>{formatAmount(row.monthPeakCashOccupationAmount, row.currency)}</strong>
                          <div className="richer-cell-muted">{row.monthPeakDate ? `峰值 ${formatBusinessDate(row.monthPeakDate)}` : "无垫付峰值"}</div>
                        </>
                      ),
                    },
                    { key: "revenue", title: "当月预计销售额", width: "amount", numeric: true, render: (row) => formatAmount(row.estimatedRevenueAmount, row.currency) },
                    { key: "margin", title: "当月预计毛利", width: "amount", numeric: true, render: (row) => row.estimatedContributionMarginAmount !== null ? formatAmount(row.estimatedContributionMarginAmount, row.currency) : "—" },
                    { key: "note", title: "说明", width: "content", render: (row) => row.warnings.length ? <TruncatedCell className="richer-cell-muted">{row.warnings.join("；")}</TruncatedCell> : <Status tone="positive">完整</Status> },
                  ] satisfies DataTableColumn<(typeof visibleMonths)[number]>[]}
                  rowKey={(row) => `${row.month}-${row.currency}`}
                  rows={visibleMonths}
                  stickyFirstColumn
                  tableClassName="richer-table"
                  viewportClassName="richer-table-scroll"
                />
              ) : (
                <EmptyState title="暂无按月资金排期" message="为合同补齐履行/生效日期和账期天数后，将自动生成月度资金需求表。" />
              )}

              {visibleCurrencies.map(bucket => bucket.cash.timeline.length ? (
                <Stack compact key={`timeline-${bucket.currency}`}>
                  <LineChart
                    title={`${bucket.currency} 预计资金占用时间线`}
                    tone="warning"
                    points={bucket.cash.timeline.map(point => {
                      const cumulativeWorking = decimalToWorking(point.cumulativePosition)
                      const occupationCents = cumulativeWorking !== null && cumulativeWorking < 0n ? workingToCents(-cumulativeWorking) : 0n
                      return {
                        label: point.date,
                        value: Number(occupationCents) / 100,
                        valueLabel: formatAmount(occupationCents, bucket.currency),
                        emphasized: point.date === bucket.cash.peakDate,
                      }
                    })}
                  />
                  <details className="richer-chart-details">
                    <summary>查看 {bucket.currency} 逐日资金事件明细（{bucket.cash.events.length} 笔）</summary>
                    <DataTable
                      ariaLabel={`${bucket.currency} 合同资金事件明细`}
                      tableId="richer.reports.monthly_cash_events"
                      viewMode="compact"
                      columns={[
                        { key: "date", title: "预计收付日", width: "date", filterType: "date", getValue: (event) => event.date, render: (event) => formatBusinessDate(event.date) },
                        {
                          key: "contract",
                          title: "合同编号",
                          width: "identity",
                          render: (event) => event.contractId && onOpen ? (
                            <TextAction onClick={() => openContract(event.contractId!)}>{event.contractNumber}</TextAction>
                          ) : event.contractNumber,
                        },
                        { key: "deal", title: "客户与业务", width: "wide-content", render: (event) => `${event.customerGroupName ?? "未归类客户"} · ${event.dealCode}` },
                        {
                          key: "direction",
                          title: "方向",
                          width: "status",
                          render: (event) => <Status tone={event.direction === "outflow" ? "warning" : "positive"}>{event.sourceType === "freight" ? "整车运费流出" : event.sourceType === "other_cost" ? "其他费用流出" : event.direction === "outflow" ? "采购流出" : "销售回款"}</Status>,
                        },
                        { key: "amount", title: "含税资金额", width: "amount", numeric: true, render: (event) => formatAmount(event.amount, event.currency) },
                        {
                          key: "status",
                          title: "合同状态",
                          width: "status",
                          render: (event) => <Status tone={event.status === "effective" || event.status === "reconciled" || event.status === "allocated" ? "positive" : "neutral"}>{event.status === "effective" ? "已生效" : event.status === "draft" ? "待核对" : event.status === "reconciled" ? "已冲抵" : event.status === "allocated" ? "已分摊" : event.status === "actual" ? "实际费用" : "预估费用"}</Status>,
                        },
                      ] satisfies DataTableColumn<(typeof bucket.cash.events)[number]>[]}
                      rowKey={(event, idx) => `${event.contractId ?? event.otherCostItemId ?? idx}-${event.date}-${idx}`}
                      rows={bucket.cash.events}
                      stickyFirstColumn
                      tableClassName="richer-table"
                      viewportClassName="richer-table-scroll"
                    />
                  </details>
                </Stack>
              ) : null)}

              {visibleUnscheduled.length ? (
                <section className="richer-warning-list" aria-label="暂未排入资金时间线的合同">
                  <strong>暂未排入资金时间线的合同（{visibleUnscheduled.length} 份）</strong>
                  <p className="richer-cell-muted">以下合同（含框架合同）因缺少数量、价格、履行/生效日期或账期，未计入上方时间线与峰值资金占用，请如实补全后再测算：</p>
                  <DataTable
                    ariaLabel="未排期合同缺口清单"
                    tableId="richer.reports.unscheduled_gaps"
                    viewMode="compact"
                    columns={[
                      {
                        key: "contract",
                        title: "合同编号",
                        width: "identity",
                        getValue: (row) => row.contractNumber,
                        render: (row) => onOpen ? (
                          <TextAction onClick={() => openContract(row.contractId)}>{row.contractNumber}</TextAction>
                        ) : row.contractNumber,
                      },
                      { key: "kind", title: "结构 / 方向", width: "content", render: (row) => `${row.contractStructure === "framework" ? "框架合同" : "完整合同"} · ${row.direction === "purchase" ? "采购" : "销售"}` },
                      { key: "deal", title: "客户与业务", width: "wide-content", render: (row) => `${row.customerGroupName ?? "未归类客户"} · ${row.dealCode}` },
                      { key: "gaps", title: "缺口说明", width: "wide-content", render: (row) => row.gaps.join("；") },
                    ] satisfies DataTableColumn<(typeof visibleUnscheduled)[number]>[]}
                    rowKey={(row) => row.contractId}
                    rows={visibleUnscheduled}
                    stickyFirstColumn
                    tableClassName="richer-table"
                    viewportClassName="richer-table-scroll"
                  />
                </section>
              ) : null}
            </Stack>
          ) : null}
        </Panel>
      ) : null}
        </>
      )}

      <Modal
        mobilePresentation="sheet"
        open={Boolean(verifiedReviewTarget)}
        title={verifiedReviewTarget ? `月度已核实利润申报 · ${dealDisplayName(verifiedReviewTarget.deal)}` : "月度已核实利润申报"}
        hideCloseButton={verifiedModalSaving}
        closeOnEscape={!verifiedModalSaving}
        onClose={() => !verifiedModalSaving && setVerifiedReviewTarget(null)}
      >
        {verifiedReviewTarget ? (
          <VerifiedProfitReview
            boot={boot}
            deal={verifiedReviewTarget.deal}
            initialMonth={verifiedReviewTarget.month}
            initialCurrency={verifiedReviewTarget.currency}
            onSavingChange={setVerifiedModalSaving}
            onSaved={() => {
              setVerifiedReviewTarget(null)
              setVerifiedReloadNonce((v) => v + 1)
              notify("已保存月度已核实利润声明", "success")
              onReload?.()
            }}
          />
        ) : null}
      </Modal>
    </Stack>
  )
}
