import { useCallback, useDeferredValue, useEffect, useMemo, useState, type ReactNode } from "react"
import { RefreshCw, CheckCircle2, ExternalLink } from "lucide-react"
import { CheckboxField } from "@trada/ui/checkbox"
import { ChoiceSelectControl } from "@trada/ui/choiceSelect"
import { Button, TextAction } from "@trada/ui/controls"
import { Field, FormGrid, SearchField, SelectField } from "@trada/ui/form"
import { PageActions, RowActions, Stack } from "@trada/ui/layout"
import { EmptyState, ErrorState, LoadingState } from "@trada/ui/states"
import { Modal, ModalActions, Page, Panel } from "@trada/ui/surfaces"
import { DataTable, TableToolbar, type DataTableColumn } from "@trada/ui/table"
import { WorkspaceTabsPage } from "@trada/ui/workspaceTabs"
import {
  richerApi,
  type Bootstrap,
  type ContractAmountItem,
  type Currency,
  type FreightAllocationBasis,
  type RicherFulfillmentOverview,
  type RicherFulfillmentSyncItem,
  type RicherVarianceSpecialLossCandidate,
  type RicherVehicleGroupFreightCandidate,
} from "../api"
import { richerFulfillmentOverviewCache } from "../dataCache"
import { Metric, Status } from "../components/WorkspacePrimitives"
import { centsToDecimal, decimalToScale, decimalToWorking, divideRounded, scaleToDecimal, workingToCents } from "../amountMath"
import { pactaContractUrl, pactaFreightUrl, pactaOtherCostsUrl, pactaVariancesUrl } from "../pactaLinks"
import { notify } from "../toast"
import type { Selection } from "../workflowTypes"
import {
  errorMessage,
  formatAmount,
  formatBusinessDate,
  formatQuantity,
  labelOfOwner,
  labelOfParty,
} from "../workspaceModel"

type SubTab = "feed" | "vehicles" | "pendingQuotes" | "variances"

const STAGE_LABEL: Record<RicherFulfillmentSyncItem["stage"], { label: string; tone: "neutral" | "warning" | "positive" }> = {
  pending_pickup: { label: "已下单待提", tone: "neutral" },
  estimated_in_transit: { label: "在途预估", tone: "warning" },
  actual_received: { label: "实收核定", tone: "positive" },
}

const SYNC_STATUS_LABEL: Record<RicherFulfillmentSyncItem["syncStatus"], { label: string; tone: "neutral" | "warning" | "positive" | "critical" }> = {
  pending_pickup: { label: "待提货", tone: "neutral" },
  ready_to_sync: { label: "待同步入账", tone: "warning" },
  needs_resync: { label: "待更新快照", tone: "warning" },
  synced: { label: "已同步入账", tone: "positive" },
  pending_quote: { label: "待补报价", tone: "critical" },
  locked: { label: "已锁账", tone: "neutral" },
}

function todayDate() {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date())
}

function formatTon(value: string | null | undefined) {
  if (!value) return "—"
  const working = decimalToWorking(value)
  if (working === null || working <= 0n) return "—"
  return `${formatQuantity(value, 3)} 吨`
}

export function FulfillmentCostingView({
  boot,
  onOpen,
  onReload,
  actions,
  notices,
}: {
  boot: Bootstrap
  onOpen: (selection: Selection) => void
  onReload: () => void
  actions?: ReactNode
  notices?: ReactNode
}) {
  const [subTab, setSubTab] = useState<SubTab>("feed")
  const [overview, setOverview] = useState<RicherFulfillmentOverview | null>(() => richerFulfillmentOverviewCache.read() ?? null)
  const [loading, setLoading] = useState(() => !richerFulfillmentOverviewCache.read())
  const [loadError, setLoadError] = useState("")
  const [syncing, setSyncing] = useState(false)
  const [query, setQuery] = useState("")
  const [stageFilter, setStageFilter] = useState("all")
  const deferredQuery = useDeferredValue(query.trim().toLowerCase())

  // Vehicle freight allocation modal state
  const [freightTarget, setFreightTarget] = useState<RicherVehicleGroupFreightCandidate | null>(null)
  const [carrierPartyId, setCarrierPartyId] = useState("")
  const [freightRef, setFreightRef] = useState("")
  const [grossVehicleAmount, setGrossVehicleAmount] = useState("")
  const [freightCurrency, setFreightCurrency] = useState<Currency>("CNY")
  const [borneBy, setBorneBy] = useState<"company" | "supplier" | "customer">("company")
  const [allocationBasis, setAllocationBasis] = useState<FreightAllocationBasis>("received_tonnage")
  const [expectedPaymentDate, setExpectedPaymentDate] = useState("")
  const [includeExternalTonnage, setIncludeExternalTonnage] = useState(true)
  const [externalTonnageOverride, setExternalTonnageOverride] = useState("")
  const [externalTonnageNote, setExternalTonnageNote] = useState("")
  const [submittingFreight, setSubmittingFreight] = useState(false)

  // Variance special loss modal state
  const [varianceTarget, setVarianceTarget] = useState<RicherVarianceSpecialLossCandidate | null>(null)
  const [varianceContractId, setVarianceContractId] = useState("")
  const [varianceAmountType, setVarianceAmountType] = useState<ContractAmountItem["amountType"]>("compensation")
  const [varianceEffect, setVarianceEffect] = useState<ContractAmountItem["financialEffect"]>("decrease_payable")
  const [varianceAmount, setVarianceAmount] = useState("")
  const [varianceOccurredOn, setVarianceOccurredOn] = useState("")
  const [varianceExpectedDate, setVarianceExpectedDate] = useState("")
  const [varianceStatus, setVarianceStatus] = useState<ContractAmountItem["status"]>("expected")
  const [varianceReason, setVarianceReason] = useState("")
  const [varianceNotes, setVarianceNotes] = useState("")
  const [submittingVariance, setSubmittingVariance] = useState(false)

  const carriers = useMemo(
    () => boot.parties.filter((p) => p.status === "active" && p.roles.includes("carrier")),
    [boot.parties],
  )
  const contractsById = useMemo(
    () => new Map(boot.legalContracts.map((c) => [c.id, c])),
    [boot.legalContracts],
  )

  const loadOverview = useCallback(async (signal?: AbortSignal) => {
    if (!richerFulfillmentOverviewCache.read()) {
      setLoading(true)
    }
    setLoadError("")
    try {
      const next = await richerApi.fulfillmentOverview(signal)
      setOverview(next)
    } catch (cause) {
      if (signal?.aborted) return
      setLoadError(errorMessage(cause))
    } finally {
      if (!signal?.aborted) setLoading(false)
    }
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    void loadOverview(controller.signal)
    return () => controller.abort()
  }, [boot.executions.length, boot.freightOrders.length, boot.legalContracts.length, loadOverview])

  const handleSync = async () => {
    setSyncing(true)
    try {
      const res = await richerApi.syncFulfillments()
      const parts: string[] = []
      if (res.createdCount > 0) parts.push(`新增 ${res.createdCount} 笔`)
      if (res.updatedCount > 0) parts.push(`更新 ${res.updatedCount} 笔`)
      if (res.pendingQuoteCount > 0) parts.push(`${res.pendingQuoteCount} 笔待补报价`)
      if (res.skippedLockedCount > 0) parts.push(`${res.skippedLockedCount} 笔已锁账跳过`)
      notify(parts.length ? `履约同步完成：${parts.join("，")}` : "当前履约记录均已是最新计价状态", "success")
      await loadOverview()
      onReload()
    } catch (cause) {
      notify(errorMessage(cause), "error")
    } finally {
      setSyncing(false)
    }
  }

  const _openFreightModal = (vg: RicherVehicleGroupFreightCandidate) => {
    const existing = vg.existingFreightOrder
    setFreightTarget(vg)
    setCarrierPartyId(existing?.carrierPartyId ?? carriers[0]?.id ?? "")
    setFreightRef(existing?.reference ?? `FRT-${vg.vehicleGroupCode}`)
    setGrossVehicleAmount(existing?.grossVehicleAmount ?? existing?.amount ?? "")
    setFreightCurrency(existing?.currency ?? vg.currency ?? "CNY")
    setBorneBy(existing?.borneBy ?? "company")
    setAllocationBasis(vg.hasAllReceivedTonnage ? "received_tonnage" : existing?.allocationBasis ?? "received_tonnage")
    setExpectedPaymentDate(existing?.expectedPaymentDate ?? "")
    const extVal = existing?.externalSharedTonnage ?? (Number(vg.externalSharedTonnage) > 0 ? vg.externalSharedTonnage : "")
    setIncludeExternalTonnage(Number(extVal || 0) > 0)
    setExternalTonnageOverride(extVal || "")
    setExternalTonnageNote(existing?.externalTonnageNote ?? vg.externalTonnageNote ?? "")
  }

  const freightPreview = useMemo(() => {
    if (!freightTarget) return null
    const grossWorking = decimalToWorking(grossVehicleAmount)
    if (grossWorking === null || grossWorking <= 0n) return null
    const grossCents = workingToCents(grossWorking)
    const receivedMilli = decimalToScale(freightTarget.businessReceivedTonnage, 3) ?? 0n
    const dispatchedMilli = decimalToScale(freightTarget.businessDispatchedTonnage, 3) ?? 0n
    const businessMilli =
      allocationBasis === "received_tonnage" && receivedMilli > 0n
        ? receivedMilli
        : dispatchedMilli
    const rawExtMilli = includeExternalTonnage ? (decimalToScale(externalTonnageOverride || "0", 3) ?? 0n) : 0n
    const extMilli = rawExtMilli > 0n ? rawExtMilli : 0n
    const totalMilli = businessMilli + extMilli
    if (totalMilli <= 0n) return null
    const externalCents = extMilli > 0n ? divideRounded(grossCents * extMilli, totalMilli) : 0n
    const businessCents = grossCents - externalCents
    return {
      businessWeight: scaleToDecimal(businessMilli, 3),
      extWeight: scaleToDecimal(extMilli, 3),
      totalWeight: scaleToDecimal(totalMilli, 3),
      businessAmount: centsToDecimal(businessCents),
      externalAmount: centsToDecimal(externalCents),
    }
  }, [allocationBasis, externalTonnageOverride, freightTarget, grossVehicleAmount, includeExternalTonnage])

  const submitVehicleFreight = async () => {
    if (!freightTarget) return
    if (!carrierPartyId) {
      notify("请先选择承运商（具备 carrier 角色的往来主体）", "error")
      return
    }
    setSubmittingFreight(true)
    try {
      await richerApi.allocateVehicleGroupFreight(freightTarget.vehicleGroupId, {
        carrierPartyId,
        reference: freightRef.trim(),
        grossVehicleAmount: grossVehicleAmount.trim(),
        currency: freightCurrency,
        borneBy,
        allocationBasis,
        expectedPaymentDate: expectedPaymentDate.trim() || null,
        includeExternalSharedTonnage: includeExternalTonnage,
        externalSharedTonnageOverride: includeExternalTonnage && externalTonnageOverride.trim() ? externalTonnageOverride.trim() : null,
        externalTonnageNote: includeExternalTonnage && externalTonnageNote.trim() ? externalTonnageNote.trim() : null,
        recalculateExisting: Boolean(freightTarget.existingFreightOrder),
      })
      notify(freightTarget.existingFreightOrder ? `车次 ${freightTarget.vehicleGroupCode} 整车运费已按最新口径重算` : `车次 ${freightTarget.vehicleGroupCode} 整车运费已分摊入账`, "success")
      setFreightTarget(null)
      await loadOverview()
      onReload()
    } catch (cause) {
      notify(errorMessage(cause), "error")
    } finally {
      setSubmittingFreight(false)
    }
  }

  const openVarianceModal = (candidate: RicherVarianceSpecialLossCandidate) => {
    const defaultContractId = candidate.purchaseContractId ?? candidate.saleContractId ?? ""
    const targetContract = defaultContractId ? contractsById.get(defaultContractId) : undefined
    setVarianceTarget(candidate)
    setVarianceContractId(defaultContractId)
    setVarianceAmountType("compensation")
    setVarianceEffect(targetContract?.direction === "sale" ? "increase_receivable" : "decrease_payable")
    setVarianceAmount(candidate.estimatedUnitLossAmount ?? "")
    setVarianceOccurredOn(candidate.actualReceivedDate ?? todayDate())
    setVarianceExpectedDate("")
    setVarianceStatus("expected")
    setVarianceReason(
      `批次 ${candidate.batchCode} 途损短少 ${formatQuantity(candidate.varianceQty)} ${candidate.quantityUnit}${candidate.varianceReason ? `（${candidate.varianceReason}）` : ""}`,
    )
    setVarianceNotes("")
  }

  const handleVarianceContractChange = (nextContractId: string) => {
    setVarianceContractId(nextContractId)
    const targetContract = contractsById.get(nextContractId)
    if (targetContract?.direction === "sale") {
      setVarianceEffect("increase_receivable")
      if (varianceStatus === "paid") setVarianceStatus("expected")
    } else if (targetContract?.direction === "purchase") {
      setVarianceEffect("decrease_payable")
      if (varianceStatus === "received") setVarianceStatus("expected")
    }
  }

  const submitVarianceSpecialLoss = async () => {
    if (!varianceTarget || !varianceContractId) return
    setSubmittingVariance(true)
    try {
      await richerApi.resolveExecutionVariance(varianceTarget.executionId, {
        contractId: varianceContractId,
        amountType: varianceAmountType,
        financialEffect: varianceEffect,
        amount: varianceAmount.trim(),
        currency: varianceTarget.currency,
        occurredOn: varianceOccurredOn,
        expectedPaymentDate: varianceExpectedDate.trim() || null,
        status: varianceStatus,
        reason: varianceReason.trim(),
        notes: varianceNotes.trim() || undefined,
      })
      notify("途损赔付 / 特殊单已登记并关联执行记录", "success")
      setVarianceTarget(null)
      await loadOverview()
      onReload()
    } catch (cause) {
      notify(errorMessage(cause), "error")
    } finally {
      setSubmittingVariance(false)
    }
  }

  const openQuoteModalForItem = (item: RicherFulfillmentSyncItem) => {
    const targetId =
      item.missingQuoteDirection === "purchase"
        ? item.purchaseContractId
        : item.missingQuoteDirection === "sale"
          ? item.saleContractId
          : item.saleContractId ?? item.purchaseContractId
    const contract = targetId ? contractsById.get(targetId) : undefined
    if (!contract) {
      notify("请先在合同管理中打开对应合同补录报价", "info")
      return
    }
    onOpen({ kind: "contractLines", contract })
  }

  const filteredItems = useMemo(() => {
    if (!overview) return []
    return overview.items.filter((item) => {
      if (stageFilter !== "all" && item.stage !== stageFilter) return false
      if (!deferredQuery) return true
      const hay = `${item.batchCode} ${item.vehicleGroupCode ?? ""} ${item.vehicleNumber ?? ""} ${item.productName} ${item.purchaseContractNumber ?? ""} ${item.saleContractNumber ?? ""}`.toLowerCase()
      return hay.includes(deferredQuery)
    })
  }, [deferredQuery, overview, stageFilter])

  const filteredVehicles = useMemo(() => {
    if (!overview) return []
    return overview.vehicleGroups.filter((vg) => {
      if (!deferredQuery) return true
      const hay = `${vg.vehicleGroupCode} ${vg.vehicleNumber ?? ""} ${vg.driverName ?? ""} ${vg.batchCodes.join(" ")}`.toLowerCase()
      return hay.includes(deferredQuery)
    })
  }, [deferredQuery, overview])

  void _openFreightModal
  const canSync = false
  const canResolveVariance = false

  if (loading && !overview) {
    return (
      <Page title="履约核算" action={actions}>
        <Stack>
          {notices}
          <LoadingState motif="sync" message="正在读取 Pacta 履约与同车运费数据…" />
        </Stack>
      </Page>
    )
  }

  if (loadError && !overview) {
    return (
      <Page title="履约核算" action={actions}>
        <Stack>
          {notices}
          <ErrorState message={loadError} action={<Button onClick={() => void loadOverview()}>重试</Button>} />
        </Stack>
      </Page>
    )
  }

  const summary = overview?.summary ?? {
    totalFeedCount: 0,
    pendingPickupCount: 0,
    syncedCount: 0,
    readyToSyncCount: 0,
    pendingQuoteCount: 0,
    unallocatedVehicleCount: 0,
    unresolvedVarianceCount: 0,
    inTransitCount: 0,
    actualReceivedCount: 0,
  }

  const varianceContract = varianceContractId ? contractsById.get(varianceContractId) : undefined
  const topBarActions = canSync ? (
    <>
      <PageActions>
        <Button
          variant="primary"
          icon={<RefreshCw size={15} />}
          disabled={syncing}
          onClick={() => void handleSync()}
        >
          {syncing ? "正在同步…" : "同步履约并计价"}
        </Button>
      </PageActions>
      {actions}
    </>
  ) : actions

  return (
    <>
    <WorkspaceTabsPage
      title="履约核算"
      label="履约核算视角"
      value={subTab}
      onChange={setSubTab}
      actions={topBarActions}
      options={[
        { value: "feed", label: `履约核算台账（${overview?.items.length ?? 0}）` },
        { value: "vehicles", label: `同车运费分摊（${overview?.vehicleGroups.length ?? 0}）` },
        { value: "pendingQuotes", label: `待补报价履约（${overview?.pendingQuoteItems.length ?? 0}）` },
        { value: "variances", label: `途损特殊单候选（${overview?.varianceCandidates.length ?? 0}）` },
      ]}
    >
      <Stack>
      {notices}
      <Panel title="履约与运费核算">
        <div className="richer-metrics">
          <Metric
            label="已同步入账"
            value={`${summary.syncedCount} 笔`}
            tone="positive"
            note={`在途预估 ${summary.inTransitCount} · 实收核定 ${summary.actualReceivedCount}`}
          />
          <Metric
            label="待同步 / 待更新"
            value={`${summary.readyToSyncCount} 笔`}
            tone={summary.readyToSyncCount > 0 ? "warning" : undefined}
            note={`已下单待提 ${summary.pendingPickupCount} 笔`}
          />
          <Metric
            label="待分摊车次"
            value={`${summary.unallocatedVehicleCount} 车`}
            tone={summary.unallocatedVehicleCount > 0 ? "warning" : undefined}
            note={`共 ${overview?.vehicleGroups.length ?? 0} 个同车分组`}
          />
          <Metric
            label="待补报价 / 途损待处理"
            value={`${summary.pendingQuoteCount} / ${summary.unresolvedVarianceCount}`}
            tone={summary.pendingQuoteCount > 0 || summary.unresolvedVarianceCount > 0 ? "critical" : "positive"}
            note="补录报价后自动重算，途损可一键登记赔付"
          />
        </div>
      </Panel>
      <Panel title="履约核算明细">
        {(subTab === "feed" || subTab === "vehicles") ? (
          <TableToolbar
            label="筛选履约核算"
            summary={subTab === "feed" ? `${filteredItems.length} 条履约记录` : `${filteredVehicles.length} 个车次分组`}
            onReset={query || stageFilter !== "all" ? () => { setQuery(""); setStageFilter("all") } : undefined}
          >
            <SearchField
              ariaLabel="搜索履约或车次"
              placeholder="搜索批次号、车次号、车牌、产品或合同号"
              value={query}
              onValueChange={setQuery}
            />
            {subTab === "feed" ? (
              <ChoiceSelectControl
                label="履约阶段"
                options={[
                  { value: "all", label: "全部阶段" },
                  { value: "pending_pickup", label: "已下单待提" },
                  { value: "estimated_in_transit", label: "在途预估" },
                  { value: "actual_received", label: "实收核定" },
                ]}
                selectedValues={[stageFilter]}
                onSelectedValuesChange={(values) => setStageFilter(values[0] ?? "all")}
                sortOptions={false}
              />
            ) : null}
          </TableToolbar>
        ) : null}

        {subTab === "feed" ? (
          <DataTable
            ariaLabel="履约核算台账表"
            tableId="richer.fulfillment.costing_ledger"
            viewMode="full"
            columns={[
              {
                key: "batch",
                title: "批次 / 车次",
                width: "identity",
                getValue: (item) => [item.batchCode, item.vehicleGroupCode, item.vehicleNumber].filter(Boolean).join(" "),
                render: (item) => (
                  <>
                    <strong>{item.batchCode}</strong>
                    <div className="richer-cell-muted">
                      {[item.vehicleGroupCode, item.vehicleNumber, formatBusinessDate(item.pickupDate ?? item.orderDate ?? undefined)].filter(Boolean).join(" · ")}
                    </div>
                  </>
                ),
              },
              {
                key: "product",
                title: "产品与数量（下单 / 提货 / 实收）",
                width: "wide-content",
                getValue: (item) => item.productName,
                render: (item) => (
                  <>
                    <strong>{item.productName}</strong>
                    <div className="richer-cell-muted">
                      下单 {formatQuantity(item.orderedQty)} / 提货 {item.pickupQty ? formatQuantity(item.pickupQty) : "—"} / 实收 {item.receivedQty !== null ? formatQuantity(item.receivedQty) : "—"} {item.packageUnit}
                      {item.receiptStatus === "rejected" || (item.receiptStatus === "received_with_variance" && Number(item.receivedQty ?? 0) === 0) ? (
                        <> · <Status tone="critical">整单拒收</Status></>
                      ) : item.varianceQty && Number(item.varianceQty) > 0 ? (
                        <> · <Status tone="warning">部分退货 · 退 {formatQuantity(item.varianceQty)}</Status></>
                      ) : null}
                    </div>
                  </>
                ),
              },
              {
                key: "contracts",
                title: "采销合同",
                width: "wide-content",
                getValue: (item) => [item.purchaseContractNumber, item.saleContractNumber].filter(Boolean).join(" "),
                render: (item) => (
                  <>
                    <div>
                      <span className="richer-cell-muted">采：</span>
                      {item.purchaseContractId ? (
                        <TextAction onClick={() => {
                          const c = contractsById.get(item.purchaseContractId!)
                          if (c) onOpen({ kind: "contractDetails", contract: c })
                        }}>
                          {item.purchaseContractNumber}
                        </TextAction>
                      ) : "—"}
                    </div>
                    <div>
                      <span className="richer-cell-muted">销：</span>
                      {item.saleContractId ? (
                        <TextAction onClick={() => {
                          const c = contractsById.get(item.saleContractId!)
                          if (c) onOpen({ kind: "contractDetails", contract: c })
                        }}>
                          {item.saleContractNumber}
                        </TextAction>
                      ) : "—"}
                    </div>
                  </>
                ),
              },
              {
                key: "stage",
                title: "阶段与同步状态",
                width: "content",
                getValue: (item) => `${STAGE_LABEL[item.stage].label} ${SYNC_STATUS_LABEL[item.syncStatus].label}`,
                render: (item) => {
                  const isRejected =
                    item.receiptStatus === "rejected" ||
                    (item.receiptStatus === "received_with_variance" && Number(item.receivedQty ?? 0) === 0)
                  const isPartialReceipt = item.receiptStatus === "partial_receipt"
                  const isPartialReturn =
                    !isPartialReceipt &&
                    (item.receiptStatus === "partial_return" ||
                      (item.receiptStatus === "received_with_variance" && !isRejected))
                  const stageMeta =
                    item.stage === "actual_received"
                      ? isRejected
                        ? { label: "整单拒收", tone: "critical" as const }
                        : isPartialReceipt
                          ? { label: "部分签收", tone: "warning" as const }
                          : isPartialReturn
                            ? { label: "部分退货", tone: "warning" as const }
                            : { label: "足额实收", tone: "positive" as const }
                      : STAGE_LABEL[item.stage]
                  const statusMeta = SYNC_STATUS_LABEL[item.syncStatus]
                  return (
                    <div className="richer-contract-status-cell">
                      <Status tone={stageMeta.tone}>{stageMeta.label}</Status>
                      <Status tone={statusMeta.tone}>
                        {statusMeta.label}{item.snapshotRevision ? ` · v${item.snapshotRevision}` : ""}
                      </Status>
                    </div>
                  )
                },
              },
              {
                key: "costRevenue",
                title: "采购成本 / 销售收入",
                width: "amount",
                numeric: true,
                render: (item) => (
                  <>
                    <div>采 {item.purchaseCostAmount ? formatAmount(item.purchaseCostAmount, item.currency) : "—"}</div>
                    <div>销 {item.revenueAmount ? formatAmount(item.revenueAmount, item.currency) : "—"}</div>
                  </>
                ),
              },
              {
                key: "freightMargin",
                title: "业务费用 / 毛利",
                width: "amount",
                numeric: true,
                render: (item) => {
                  const relatedForeignCosts = boot.otherCosts.filter((c) => {
                    if (c.borneBy === "supplier" || c.borneBy === "customer") return false
                    if (!c.currency || c.currency === item.currency) return false
                    return Boolean(c.orderAllocations?.some((a) => a.fulfillmentLineId === item.fulfillmentLineId || a.dispatchBatchId === item.dispatchBatchId))
                  })
                  const missingPayDateCount = boot.otherCosts.filter((c) => {
                    if (c.borneBy === "supplier" || c.borneBy === "customer" || c.expectedPaymentDate) return false
                    return Boolean(c.orderAllocations?.some((a) => a.fulfillmentLineId === item.fulfillmentLineId || a.dispatchBatchId === item.dispatchBatchId))
                  }).length
                  return (
                    <>
                      <div className="richer-cell-muted">费 {item.freightCostAmount ? formatAmount(item.freightCostAmount, item.currency) : "—"}</div>
                      {relatedForeignCosts.length > 0 ? (
                        <div className="richer-cell-muted">
                          另含异币{" "}
                          {relatedForeignCosts
                            .map((c) => {
                              const match = c.orderAllocations?.find((a) => a.fulfillmentLineId === item.fulfillmentLineId || a.dispatchBatchId === item.dispatchBatchId)
                              return formatAmount(match?.allocatedAmount ?? c.effectiveAmount, c.currency)
                            })
                            .join(" / ")}
                        </div>
                      ) : null}
                      <div><strong>{item.contributionMarginAmount ? formatAmount(item.contributionMarginAmount, item.currency) : "—"}</strong></div>
                      {missingPayDateCount > 0 ? (
                        <div className="richer-cell-muted">含 {missingPayDateCount} 笔缺预计付款日费用</div>
                      ) : null}
                    </>
                  )
                },
              },
              {
                key: "actions",
                title: "操作",
                width: "actions",
                resizable: false,
                render: (item) => (
                  <RowActions>
                    {item.executionId ? (
                      <TextAction
                        onClick={() =>
                          onOpen({
                            kind: "lineage",
                            lineageAnchor: {
                              anchorType: "execution",
                              anchorId: item.executionId!,
                              title: item.batchCode || item.executionId!,
                            },
                          })
                        }
                      >
                        链路
                      </TextAction>
                    ) : null}
                    {item.syncStatus === "pending_quote" && boot.capabilities.manageContracts ? (
                      <TextAction onClick={() => openQuoteModalForItem(item)}>去补录报价</TextAction>
                    ) : null}
                    {item.executionId && item.varianceQty && Number(item.varianceQty) > 0 && !item.varianceResolvedAmountItemId && canResolveVariance ? (
                      <TextAction onClick={() => {
                        const candidate = overview?.varianceCandidates.find((v) => v.executionId === item.executionId)
                        if (candidate) openVarianceModal(candidate)
                      }}>登记途损</TextAction>
                    ) : null}
                  </RowActions>
                ),
              },
            ] satisfies DataTableColumn<RicherFulfillmentSyncItem>[]}
            emptyMessage="在 Pacta 录入订单、提货与实收后，这里将免重录自动读取并生成利润快照。"
            emptyTitle="暂无 Pacta 履约记录"
            rowKey={(item) => item.syncKey}
            rows={filteredItems}
            stickyFirstColumn
            tableClassName="richer-table"
            viewportClassName="richer-table-scroll"
          />
        ) : null}

        {subTab === "vehicles" ? (
          <DataTable
            ariaLabel="同车运费分摊表"
            tableId="richer.fulfillment.freight_allocations"
            viewMode="compact"
            columns={[
              {
                key: "vehicle",
                title: "车次与车辆信息",
                width: "identity",
                getValue: (vg) => [vg.vehicleGroupCode, vg.vehicleNumber, vg.driverName].filter(Boolean).join(" "),
                render: (vg) => (
                  <>
                    <strong>{vg.vehicleGroupCode}</strong>
                    <div className="richer-cell-muted">
                      {[vg.vehicleNumber, vg.vehicleType, vg.driverName].filter(Boolean).join(" · ") || "未填车辆信息"}
                    </div>
                  </>
                ),
              },
              {
                key: "lines",
                title: "装载货品与负责人",
                width: "wide-content",
                render: (vg) => (
                  <>
                    <div>{vg.lineCount} 笔明细（已入账 {vg.syncedExecutionCount} 笔）</div>
                    <div className="richer-cell-muted">
                      {vg.isCrossOwner ? <Status tone="warning">跨负责人拼车</Status> : null}
                      {vg.ownerAuthUserIds.length ? ` ${vg.ownerAuthUserIds.map((id) => labelOfOwner(boot, id)).join("、")}` : ""}
                    </div>
                  </>
                ),
              },
              {
                key: "tonnage",
                title: "业务吨数（发 / 实收）",
                width: "content",
                numeric: true,
                render: (vg) => (
                  <>
                    <div>发货 {formatTon(vg.businessDispatchedTonnage)}</div>
                    <div className="richer-cell-muted">实收 {vg.hasAllReceivedTonnage ? formatTon(vg.businessReceivedTonnage) : "部分在途"}</div>
                  </>
                ),
              },
              {
                key: "external",
                title: "表外拼车共摊",
                width: "content",
                numeric: true,
                render: (vg) => Number(vg.externalSharedTonnage) > 0 ? (
                  <>
                    <strong>{formatTon(vg.externalSharedTonnage)}</strong>
                    {vg.externalTonnageNote ? <div className="richer-cell-muted">{vg.externalTonnageNote}</div> : null}
                  </>
                ) : <span className="richer-cell-muted">无表外捎带</span>,
              },
              {
                key: "freight",
                title: "已分摊运费",
                width: "wide-content",
                numeric: true,
                render: (vg) => vg.existingFreightOrder ? (
                  <>
                    <div>
                      <strong>{formatAmount(vg.existingFreightOrder.amount, vg.existingFreightOrder.currency)}</strong>
                      {vg.existingFreightOrder.externalSharedAmount ? (
                        <span className="richer-cell-muted">（整车 {formatAmount(vg.existingFreightOrder.grossVehicleAmount, vg.existingFreightOrder.currency)}）</span>
                      ) : null}
                    </div>
                    <div className="richer-cell-muted">
                      {labelOfParty(boot.parties, vg.existingFreightOrder.carrierPartyId)}
                      {vg.existingFreightOrder.expectedPaymentDate ? ` · 预计付 ${formatBusinessDate(vg.existingFreightOrder.expectedPaymentDate)}` : " · 未填付款日"}
                    </div>
                    {vg.needsFreightRecalculation ? <Status tone="warning">实收已变，建议重算</Status> : null}
                  </>
                ) : (
                  <Status tone="warning">待分摊</Status>
                ),
              },
              {
                key: "actions",
                title: "操作",
                width: "actions",
                resizable: false,
                render: (vg) => (
                  <a
                    className="text-action"
                    href={vg.vehicleGroupId ? pactaFreightUrl(vg.vehicleGroupId) : pactaOtherCostsUrl()}
                    target="_blank"
                    rel="noreferrer"
                  >
                    <ExternalLink size={13} aria-hidden="true" /> 去 Pacta 维护业务费用
                  </a>
                ),
              },
            ] satisfies DataTableColumn<RicherVehicleGroupFreightCandidate>[]}
            emptyMessage="在 Pacta 排车提货后，系统将按车次（PV-*）自动聚合整车货品用于一键分摊运费。"
            emptyTitle="暂无可分摊的同车分组"
            rowKey={(vg) => vg.vehicleGroupId}
            rows={filteredVehicles}
            stickyFirstColumn
            tableClassName="richer-table"
            viewportClassName="richer-table-scroll"
          />
        ) : null}

        {subTab === "pendingQuotes" ? (
          (overview?.pendingQuoteItems.length ?? 0) === 0 ? (
            <EmptyState title="暂无待补报价履约" message="所有已提货履约均已匹配到有效合同报价行。" />
          ) : (
            <DataTable
              ariaLabel="待补报价履约表"
              tableId="richer.fulfillment.pending_quotes"
              viewMode="compact"
              columns={[
                {
                  key: "batch",
                  title: "批次 / 提货日",
                  width: "identity",
                  getValue: (item) => item.batchCode,
                  render: (item) => (
                    <>
                      <strong>{item.batchCode}</strong>
                      <div className="richer-cell-muted">{formatBusinessDate(item.pickupDate ?? item.orderDate ?? undefined)}</div>
                    </>
                  ),
                },
                {
                  key: "product",
                  title: "产品与数量",
                  width: "wide-content",
                  render: (item) => (
                    <>
                      <strong>{item.productName}</strong>
                      <div className="richer-cell-muted">提货 {formatQuantity(item.pickupQty ?? item.orderedQty)} {item.packageUnit}</div>
                    </>
                  ),
                },
                {
                  key: "contracts",
                  title: "缺报价合同",
                  width: "content",
                  render: (item) => (
                    <>
                      {item.purchaseContractNumber ? <div>采：{item.purchaseContractNumber}</div> : null}
                      {item.saleContractNumber ? <div>销：{item.saleContractNumber}</div> : null}
                    </>
                  ),
                },
                { key: "reason", title: "缺失原因", width: "content", render: (item) => <Status tone="critical">{item.missingQuoteReason ?? "缺少有效报价行"}</Status> },
                {
                  key: "actions",
                  title: "操作",
                  width: "actions",
                  resizable: false,
                  render: (item) => (
                    <a
                      className="text-action"
                      href={pactaContractUrl(
                        contractsById.get(item.saleContractId ?? item.purchaseContractId ?? "")?.folioContractId,
                      )}
                      target="_blank"
                      rel="noreferrer"
                    >
                      <ExternalLink size={13} aria-hidden="true" /> 去 Pacta 补录报价
                    </a>
                  ),
                },
              ] satisfies DataTableColumn<NonNullable<typeof overview>["pendingQuoteItems"][number]>[]}
              rowKey={(item) => item.syncKey}
              rows={overview!.pendingQuoteItems}
              stickyFirstColumn
              tableClassName="richer-table"
              viewportClassName="richer-table-scroll"
            />
          )
        ) : null}

        {subTab === "variances" ? (
          (overview?.varianceCandidates.length ?? 0) === 0 ? (
            <EmptyState title="暂无途损特殊单候选" message="当 Pacta 登记客户实收短少或破损时，将自动推送至此供财务确认赔付或特殊单处理。" />
          ) : (
            <DataTable
              ariaLabel="途损特殊单候选表"
              tableId="richer.fulfillment.transit_loss_candidates"
              viewMode="compact"
              columns={[
                {
                  key: "batch",
                  title: "批次 / 实收日",
                  width: "identity",
                  getValue: (item) => [item.batchCode, item.vehicleGroupCode].filter(Boolean).join(" "),
                  render: (item) => (
                    <>
                      <strong>{item.batchCode}</strong>
                      <div className="richer-cell-muted">
                        {[item.vehicleGroupCode, formatBusinessDate(item.actualReceivedDate ?? undefined)].filter(Boolean).join(" · ")}
                      </div>
                    </>
                  ),
                },
                {
                  key: "product",
                  title: "产品与途损量",
                  width: "wide-content",
                  render: (item) => (
                    <>
                      <strong>{item.productName}</strong>
                      <div className="richer-cell-muted">
                        提货 {formatQuantity(item.pickupQty)} / 实收 {formatQuantity(item.receivedQty)} / 途损 <Status tone="critical">{formatQuantity(item.varianceQty)} {item.quantityUnit}</Status>
                      </div>
                      {item.varianceReason ? <div className="richer-cell-muted">{item.varianceReason}</div> : null}
                    </>
                  ),
                },
                {
                  key: "contracts",
                  title: "采销合同",
                  width: "content",
                  render: (item) => (
                    <>
                      {item.purchaseContractNumber ? <div>采：{item.purchaseContractNumber}</div> : null}
                      {item.saleContractNumber ? <div>销：{item.saleContractNumber}</div> : null}
                    </>
                  ),
                },
                { key: "loss", title: "参考货损成本", width: "amount", numeric: true, render: (item) => item.estimatedUnitLossAmount ? formatAmount(item.estimatedUnitLossAmount, item.currency) : "—" },
                {
                  key: "status",
                  title: "处理状态",
                  width: "status",
                  render: (item) => item.resolvedAmountItemId ? <Status tone="positive">已登记特殊单</Status> : <Status tone="warning">待处理</Status>,
                },
                {
                  key: "actions",
                  title: "操作",
                  width: "actions",
                  resizable: false,
                  render: (item) => !item.resolvedAmountItemId ? (
                    <a
                      className="text-action"
                      href={pactaVariancesUrl(item.purchaseContractId ?? item.saleContractId)}
                      target="_blank"
                      rel="noreferrer"
                    >
                      <ExternalLink size={13} aria-hidden="true" /> 去 Pacta 处理货损
                    </a>
                  ) : (
                    <Status tone="positive"><CheckCircle2 size={13} /> 已闭环</Status>
                  ),
                },
              ] satisfies DataTableColumn<RicherVarianceSpecialLossCandidate>[]}
              rowKey={(item) => item.executionId}
              rows={overview!.varianceCandidates}
              stickyFirstColumn
              tableClassName="richer-table"
              viewportClassName="richer-table-scroll"
            />
          )
        ) : null}
      </Panel>
      </Stack>
    </WorkspaceTabsPage>

      <Modal
        open={Boolean(freightTarget)}
        title={freightTarget ? `分摊整车运费 · ${freightTarget.vehicleGroupCode}` : "分摊整车运费"}
        onClose={() => setFreightTarget(null)}
      >
        {freightTarget ? (
          <Stack>
            <FormGrid>
              <SelectField
                label="承运商"
                value={carrierPartyId}
                onChange={setCarrierPartyId}
                options={[
                  { value: "", label: carriers.length ? "请选择承运商" : "暂无启用承运商（请在 Folio 维护）" },
                  ...carriers.map((c) => ({ value: c.id, label: c.name })),
                ]}
              />
              <Field
                label="运费单号"
                value={freightRef}
                onChange={setFreightRef}
                placeholder="如 FRT-PV-2026-0001"
              />
              <Field
                label="整车运费总额"
                inputMode="decimal"
                value={grossVehicleAmount}
                onChange={setGrossVehicleAmount}
                placeholder="输入整车总运费"
              />
              <SelectField
                label="币种"
                value={freightCurrency}
                onChange={(v) => setFreightCurrency(v as Currency)}
                options={boot.currencies.map((c) => ({ value: c, label: c }))}
              />
              <SelectField
                label="承担方"
                value={borneBy}
                onChange={(v) => setBorneBy(v as "company" | "supplier" | "customer")}
                options={[
                  { value: "company", label: "我方承担（计入毛利与应付）" },
                  { value: "supplier", label: "供应商承担" },
                  { value: "customer", label: "客户承担" },
                ]}
              />
              <SelectField
                label="分摊权重口径"
                value={allocationBasis}
                onChange={(v) => setAllocationBasis(v as FreightAllocationBasis)}
                options={[
                  { value: "received_tonnage", label: "按实收吨数（在途自动回退提货吨数）" },
                  { value: "dispatched_tonnage", label: "按提货吨数" },
                  { value: "quantity", label: "按箱数 / 数量" },
                ]}
              />
              <Field
                label="预计付款日（纳入现金流与提醒）"
                type="date"
                value={expectedPaymentDate}
                onChange={setExpectedPaymentDate}
              />
              <CheckboxField
                className="richer-checkbox-inline"
                checked={includeExternalTonnage}
                onCheckedChange={setIncludeExternalTonnage}
                label="计入表外拼车共摊吨数（将表外捎带吨数纳入整车分母）"
              />
              {includeExternalTonnage ? (
                <>
                  <Field
                    label="表外拼车共摊吨数（吨）"
                    inputMode="decimal"
                    value={externalTonnageOverride}
                    onChange={setExternalTonnageOverride}
                    placeholder="如 8.000"
                  />
                  <Field
                    label="表外捎带备注"
                    value={externalTonnageNote}
                    onChange={setExternalTonnageNote}
                    placeholder="如 第三方捎带 8 吨"
                  />
                </>
              ) : null}
            </FormGrid>

            {freightPreview ? (
              <div className="richer-coverage-note" role="status">
                <Status tone="positive">分摊试算</Status>
                <span>
                  本业务权重 {freightPreview.businessWeight} 吨 + 表外 {freightPreview.extWeight} 吨 = 总计 {freightPreview.totalWeight} 吨；
                  分摊入 Richer 业务毛利 <strong>{formatAmount(freightPreview.businessAmount, freightCurrency)}</strong>
                  {Number(freightPreview.externalAmount) > 0 ? `，表外共摊 ${formatAmount(freightPreview.externalAmount, freightCurrency)}` : ""}
                </span>
              </div>
            ) : null}
          </Stack>
        ) : null}
        <ModalActions>
          <Button onClick={() => setFreightTarget(null)}>取消</Button>
          <Button
            variant="primary"
            disabled={submittingFreight || !carrierPartyId || !freightRef.trim() || !grossVehicleAmount.trim()}
            onClick={() => void submitVehicleFreight()}
          >
            {submittingFreight ? "正在保存…" : freightTarget?.existingFreightOrder ? "确认重算并入账" : "确认分摊并入账"}
          </Button>
        </ModalActions>
      </Modal>

      <Modal
        open={Boolean(varianceTarget)}
        title={varianceTarget ? `登记途损赔付 / 特殊单 · ${varianceTarget.batchCode}` : "登记途损特殊单"}
        onClose={() => setVarianceTarget(null)}
      >
        {varianceTarget ? (
          <Stack>
            <div className="richer-coverage-note" role="status">
              <Status tone="warning">防重复扣减提示</Status>
              <span>
                销售收入已按实收量（{formatQuantity(varianceTarget.receivedQty)} {varianceTarget.quantityUnit}）核定，
                此处用于登记向承运商/供应商索赔或额外扣款（途损 {formatQuantity(varianceTarget.varianceQty)} {varianceTarget.quantityUnit}）。
              </span>
            </div>
            <FormGrid>
              <SelectField
                label="关联合同"
                value={varianceContractId}
                onChange={handleVarianceContractChange}
                options={[
                  ...(varianceTarget.purchaseContractId ? [{ value: varianceTarget.purchaseContractId, label: `采购合同 ${varianceTarget.purchaseContractNumber}` }] : []),
                  ...(varianceTarget.saleContractId ? [{ value: varianceTarget.saleContractId, label: `销售合同 ${varianceTarget.saleContractNumber}` }] : []),
                ]}
              />
              <SelectField
                label="处理类型"
                value={varianceAmountType}
                onChange={(v) => setVarianceAmountType(v as ContractAmountItem["amountType"])}
                options={[
                  { value: "compensation", label: "货损赔付 / 索赔" },
                  { value: "price_difference", label: "短少补差" },
                  { value: "penalty", label: "违约扣款" },
                  { value: "other", label: "其他特殊单调整" },
                ]}
              />
              <SelectField
                label="财务影响方向"
                value={varianceEffect}
                onChange={(v) => setVarianceEffect(v as ContractAmountItem["financialEffect"])}
                options={
                  varianceContract?.direction === "sale"
                    ? [
                        { value: "increase_receivable", label: "增加应收（向客户追补）" },
                        { value: "decrease_receivable", label: "扣减应收（额外折让）" },
                      ]
                    : [
                        { value: "decrease_payable", label: "扣减应付（向供应商扣赔）" },
                        { value: "increase_payable", label: "增加应付（补付货款）" },
                      ]
                }
              />
              <Field
                label={`金额（${varianceTarget.currency}）`}
                inputMode="decimal"
                value={varianceAmount}
                onChange={setVarianceAmount}
              />
              <Field label="发生日期" type="date" value={varianceOccurredOn} onChange={setVarianceOccurredOn} />
              <Field label="预计收付日期" type="date" value={varianceExpectedDate} onChange={setVarianceExpectedDate} />
              <SelectField
                label="结算状态"
                value={varianceStatus}
                onChange={(v) => setVarianceStatus(v as ContractAmountItem["status"])}
                options={[
                  { value: "expected", label: "预计待确认" },
                  { value: "confirmed", label: "已确认待收付" },
                  ...(varianceContract?.direction === "sale"
                    ? [{ value: "received", label: "已收款" }]
                    : [{ value: "paid", label: "已抵扣/付款" }]),
                ]}
              />
              <Field label="原因说明" value={varianceReason} onChange={setVarianceReason} />
              <Field label="备注" value={varianceNotes} onChange={setVarianceNotes} placeholder="选填：理赔单号或签收单说明" />
            </FormGrid>
          </Stack>
        ) : null}
        <ModalActions>
          <Button onClick={() => setVarianceTarget(null)}>取消</Button>
          <Button
            variant="primary"
            disabled={submittingVariance || !varianceContractId || !varianceAmount.trim() || !varianceReason.trim()}
            onClick={() => void submitVarianceSpecialLoss()}
          >
            {submittingVariance ? "正在登记…" : "确认登记特殊单"}
          </Button>
        </ModalActions>
      </Modal>
    </>
  )
}
