import { useDeferredValue, useMemo, useState } from "react"
import { CheckCircle2, ExternalLink, RotateCcw } from "lucide-react"
import { isReadOnlyPreviewActive } from "@trada/shared/browserTransport"
import { ChoiceSelectControl } from "@trada/ui/choiceSelect"
import { SegmentedControl, TextAction } from "@trada/ui/controls"
import { SearchField } from "@trada/ui/form"
import { RowActions, Stack } from "@trada/ui/layout"
import { EmptyState } from "@trada/ui/states"
import { Panel } from "@trada/ui/surfaces"
import { DataTable, TableToolbar, TruncatedCell, type DataTableColumn } from "@trada/ui/table"
import { richerApi, type Bootstrap, type Currency, type LegalContract, type OtherCostItem, type PaymentReminderSettlement, type StructuredSettlementSnapshot, type TradeDeal } from "../api"
import { addTax, centsToDecimal, decimalToWorking, multiplyToWorking, workingToCents } from "../amountMath"
import { Metric, Status } from "../components/WorkspacePrimitives"
import { pactaContractUrl, pactaFreightUrl, pactaGroupUrl, pactaOtherCostsUrl } from "../pactaLinks"
import { notify } from "../toast"
import type { Selection } from "../workflowTypes"
import {
  OTHER_COST_TYPE_LABELS,
  dealProjectName,
  errorMessage,
  formatAmount,
  formatBusinessDate,
  labelOfParty,
  labelOfProduct,
  type BusinessMapTab,
} from "../workspaceModel"

type ReminderTab = "payable" | "receivable" | "missing"
type WindowFilter = "all" | "overdue" | "7d" | "30d" | "later"
type SettlementFilter = "pending" | "settled" | "all"

export type ReminderArApActionSeed = {
  direction: "payable" | "receivable"
  ownEntityId: string
  partyId: string
  currency: Currency
  sourceKey?: string
}

type ScheduledReminderItem = {
  id: string
  kind: "purchase_contract" | "sale_contract" | "other_cost" | "execution_payable" | "execution_receivable" | "freight_order" | "contract_amount"
  direction: "payable" | "receivable"
  dueDate: string
  daysUntilDue: number
  title: string
  subtitle: string
  counterparty: string
  ownEntityId: string | null
  partyId: string | null
  arApSourceKey: string | null
  deal: TradeDeal | null
  contract: LegalContract | null
  otherCost: OtherCostItem | null
  currency: Currency | null
  amount: string
  basisText: string
  statusText: string
  statusTone: "positive" | "warning" | "critical" | "neutral"
}

type MissingReminderItem = {
  id: string
  kind: "contract" | "other_cost" | "freight_order" | "execution"
  title: string
  directionLabel: string
  counterparty: string
  deal: TradeDeal | null
  contract: LegalContract | null
  otherCost: OtherCostItem | null
  missingReasons: string[]
}

function shanghaiToday(): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date())
}

function addCalendarDays(date: string, days: number): string {
  const [year, month, day] = date.split("-").map(Number)
  const value = new Date(Date.UTC(year!, month! - 1, day! + days))
  return `${value.getUTCFullYear().toString().padStart(4, "0")}-${String(value.getUTCMonth() + 1).padStart(2, "0")}-${String(value.getUTCDate()).padStart(2, "0")}`
}

function diffCalendarDays(fromDate: string, toDate: string): number {
  const fromUtc = Date.parse(`${fromDate}T00:00:00Z`)
  const toUtc = Date.parse(`${toDate}T00:00:00Z`)
  return Math.round((toUtc - fromUtc) / 86_400_000)
}

function clampDayOfMonth(year: number, month: number, day: number): string {
  const maxDay = new Date(Date.UTC(year, month, 0)).getUTCDate()
  const clamped = Math.min(Math.max(1, day), maxDay)
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(clamped).padStart(2, "0")}`
}

function computeNextReconciliationDate(eventDate: string, rule: StructuredSettlementSnapshot): string | null {
  if (!rule.settlementCycle) return null
  if (rule.settlementCycle === "prepaid" || rule.settlementCycle === "per_order") return eventDate
  const [y, m, d] = eventDate.split("-").map(Number)
  if (!y || !m || !d) return null
  if (rule.settlementCycle === "weekly") {
    const targetIsoDay = rule.reconciliationDay ?? 5
    const cur = new Date(Date.UTC(y, m - 1, d))
    const curIsoDay = cur.getUTCDay() === 0 ? 7 : cur.getUTCDay()
    const delta = (targetIsoDay - curIsoDay + 7) % 7
    return addCalendarDays(eventDate, delta)
  }
  if (rule.settlementCycle === "monthly") {
    const day = rule.reconciliationDay ?? 31
    const curMonthDate = clampDayOfMonth(y, m, day)
    if (curMonthDate >= eventDate) return curMonthDate
    const nextM = m === 12 ? 1 : m + 1
    const nextY = m === 12 ? y + 1 : y
    return clampDayOfMonth(nextY, nextM, day)
  }
  if (rule.settlementCycle === "semi_monthly") {
    const d1 = rule.reconciliationDay ?? 15
    const d2 = rule.reconciliationDaySecondary ?? 31
    const candidates = [clampDayOfMonth(y, m, d1), clampDayOfMonth(y, m, d2)].sort()
    for (const c of candidates) {
      if (c >= eventDate) return c
    }
    const nextM = m === 12 ? 1 : m + 1
    const nextY = m === 12 ? y + 1 : y
    return clampDayOfMonth(nextY, nextM, Math.min(d1, d2))
  }
  return null
}

function resolveStructuredDueDate(
  rule: StructuredSettlementSnapshot,
  dates: { outboundDate: string | null; receivedDate: string | null; fallbackDate: string },
  defaultLabel: string,
): { dueDate: string; reconciliationDate: string | null; basisText: string } | null {
  const days = rule.paymentDays
  if (days === null || days === undefined) return null
  const eventDate =
    rule.paymentAnchor === "outbound_date"
      ? (dates.outboundDate ?? dates.fallbackDate)
      : rule.paymentAnchor === "received_date"
        ? (dates.receivedDate ?? dates.fallbackDate)
        : (dates.receivedDate ?? dates.outboundDate ?? dates.fallbackDate)
  const reconciliationDate = computeNextReconciliationDate(eventDate, rule)
  if (rule.paymentAnchor === "reconciliation_date" && reconciliationDate) {
    const dueDate = addCalendarDays(reconciliationDate, days)
    return {
      dueDate,
      reconciliationDate,
      basisText: `应发起对账日 ${formatBusinessDate(reconciliationDate)} + ${days} 天`,
    }
  }
  const dueDate = addCalendarDays(eventDate, days)
  const anchorText =
    rule.paymentAnchor === "outbound_date"
      ? "提货日"
      : rule.paymentAnchor === "received_date"
        ? "签收日"
        : rule.paymentAnchor === "invoice_date"
          ? "开票起算"
          : defaultLabel
  const recSuffix = reconciliationDate && rule.settlementCycle && rule.settlementCycle !== "per_order" && rule.settlementCycle !== "prepaid"
    ? ` · 周期对账日 ${formatBusinessDate(reconciliationDate)}`
    : ""
  return {
    dueDate,
    reconciliationDate,
    basisText: `${anchorText} ${formatBusinessDate(eventDate)} + ${days} 天${recSuffix}`,
  }
}

function lineGrossAmount(
  line: NonNullable<LegalContract["lines"]>[number],
  contract: LegalContract,
): bigint | null {
  const raw = line.pricingMode === "total_amount"
    ? (line.totalAmount ? decimalToWorking(line.totalAmount) : null)
    : (line.quantity && line.unitPrice ? multiplyToWorking(line.quantity, line.unitPrice) : null)
  if (raw === null) return null
  const basis = line.taxBasis ?? contract.taxBasis
  const rate = line.taxRate ?? contract.taxRate
  if (basis === "tax_exclusive") {
    if (rate == null) return null
    const withTax = addTax(raw, String(rate))
    return withTax === null ? null : workingToCents(withTax)
  }
  return workingToCents(raw)
}

function contractGrossAmount(contract: LegalContract): bigint | null {
  const lines = contract.lines ?? []
  const pricedLines = lines.filter((line) =>
    line.pricingMode === "total_amount"
      ? Boolean(line.totalAmount)
      : Boolean(line.quantity && line.unitPrice),
  )
  if (pricedLines.length > 0) {
    let sum = 0n
    for (const line of pricedLines) {
      const amount = lineGrossAmount(line, contract)
      if (amount === null) return null
      sum += amount
    }
    return sum
  }
  const raw = contract.pricingMode === "total_amount"
    ? (contract.totalAmount ? decimalToWorking(contract.totalAmount) : null)
    : (contract.quantity && contract.unitPrice ? multiplyToWorking(contract.quantity, contract.unitPrice) : null)
  if (raw === null) return null
  if (contract.taxBasis === "tax_exclusive") {
    if (contract.taxRate == null) return null
    const withTax = addTax(raw, String(contract.taxRate))
    return withTax === null ? null : workingToCents(withTax)
  }
  return workingToCents(raw)
}

function dueBadge(daysUntilDue: number): { label: string; tone: "critical" | "warning" | "positive" | "neutral" } {
  if (daysUntilDue < 0) return { label: `已逾期 ${Math.abs(daysUntilDue)} 天`, tone: "critical" }
  if (daysUntilDue === 0) return { label: "今日到期", tone: "critical" }
  if (daysUntilDue <= 7) return { label: `${daysUntilDue} 天后到期`, tone: "warning" }
  if (daysUntilDue <= 30) return { label: `${daysUntilDue} 天后到期`, tone: "positive" }
  return { label: `${daysUntilDue} 天后`, tone: "neutral" }
}

function matchesWindow(daysUntilDue: number, windowFilter: WindowFilter): boolean {
  if (windowFilter === "all") return true
  if (windowFilter === "overdue") return daysUntilDue <= 0
  if (windowFilter === "7d") return daysUntilDue > 0 && daysUntilDue <= 7
  if (windowFilter === "30d") return daysUntilDue >= 0 && daysUntilDue <= 30
  return daysUntilDue > 30
}

function summarizeByCurrency(items: ScheduledReminderItem[]): string {
  if (!items.length) return "—"
  const totals = new Map<Currency | null, bigint>()
  for (const item of items) {
    const working = decimalToWorking(item.amount)
    if (working === null) continue
    const cents = workingToCents(working)
    totals.set(item.currency, (totals.get(item.currency) ?? 0n) + cents)
  }
  const entries = [...totals.entries()]
  if (!entries.length) return "—"
  if (entries.length === 1) {
    const [currency, sum] = entries[0]!
    return formatAmount(sum, currency)
  }
  return entries.map(([currency, sum]) => formatAmount(sum, currency)).join(" / ")
}

export function FinanceRemindersView({
  boot,
  onNavigateToBusinessDeal,
  onOpen,
  onReload,
  onStartStatementFromReminder,
  onStartPaymentFromReminder,
}: {
  boot: Bootstrap
  onNavigateToBusinessDeal?: (deal: TradeDeal, tab: BusinessMapTab) => void
  onOpen?: (selection: Selection) => void
  onReload?: () => void
  onStartStatementFromReminder?: (seed: ReminderArApActionSeed) => void
  onStartPaymentFromReminder?: (seed: ReminderArApActionSeed) => void
}) {
  const [tab, setTab] = useState<ReminderTab>("payable")
  const [windowFilter, setWindowFilter] = useState<WindowFilter>("all")
  const [settlementFilter, setSettlementFilter] = useState<SettlementFilter>("pending")
  const [currencyFilter, setCurrencyFilter] = useState<Currency | "">("")
  const [query, setQuery] = useState("")
  const [busyKey, setBusyKey] = useState<string | null>(null)
  const [optimisticMap, setOptimisticMap] = useState<Record<string, PaymentReminderSettlement | null>>({})
  const deferredQuery = useDeferredValue(query.trim().toLowerCase())
  const today = useMemo(() => shanghaiToday(), [])
  const canToggleSettlement = boot.capabilities.settle && !isReadOnlyPreviewActive()

  const settledByKey = useMemo(() => {
    const map = new Map<string, PaymentReminderSettlement>()
    for (const s of boot.reminderSettlements ?? []) map.set(s.reminderKey, s)
    for (const [key, val] of Object.entries(optimisticMap)) {
      if (val) map.set(key, val)
      else map.delete(key)
    }
    return map
  }, [boot.reminderSettlements, optimisticMap])

  const handleToggleSettled = async (item: ScheduledReminderItem) => {
    const currentlySettled = settledByKey.has(item.id)
    setBusyKey(item.id)
    try {
      if (currentlySettled) {
        await richerApi.unsettleFinanceReminder(item.id)
        setOptimisticMap((prev) => ({ ...prev, [item.id]: null }))
        notify("已撤回未结清状态", "success")
      } else {
        const saved = await richerApi.settleFinanceReminder({
          reminderKey: item.id,
          direction: item.direction,
        })
        setOptimisticMap((prev) => ({ ...prev, [item.id]: saved }))
        notify(item.direction === "payable" ? "已标记为已付" : "已标记为已收", "success")
      }
      onReload?.()
    } catch (cause) {
      notify(errorMessage(cause), "error")
    } finally {
      setBusyKey(null)
    }
  }

  const dealsById = useMemo(() => new Map(boot.deals.map((deal) => [deal.id, deal])), [boot.deals])
  const contractsById = useMemo(() => new Map(boot.legalContracts.map((contract) => [contract.id, contract])), [boot.legalContracts])

  const { payables, receivables, missingItems } = useMemo(() => {
    const nextPayables: ScheduledReminderItem[] = []
    const nextReceivables: ScheduledReminderItem[] = []
    const nextMissing: MissingReminderItem[] = []

    // Track contracts already covered by synced Pacta executions to prevent double-counting contract-level estimates.
    const contractsWithSyncedExecutions = new Set<string>()
    for (const execution of boot.executions) {
      if (!execution.pactaSyncKey) continue
      const deal = execution.dealId ? dealsById.get(execution.dealId) ?? null : null
      const purchaseContract = execution.purchaseContractId ? contractsById.get(execution.purchaseContractId) ?? null : null
      const saleContract = execution.saleContractId ? contractsById.get(execution.saleContractId) ?? null : null
      const purchaseWorking = decimalToWorking(execution.profitSnapshot.purchaseCostAmount)
      const purchaseCents = purchaseWorking !== null ? workingToCents(purchaseWorking) : null
      const saleWorking = decimalToWorking(execution.profitSnapshot.revenueAmount)
      const saleCents = saleWorking !== null ? workingToCents(saleWorking) : null

      if (
        purchaseContract &&
        execution.purchaseFulfillmentRole !== "inventory_cost_trace" &&
        purchaseCents !== null &&
        purchaseCents > 0n
      ) {
        contractsWithSyncedExecutions.add(purchaseContract.id)
        const matchedLine = execution.purchaseContractLineId
          ? purchaseContract.lines?.find((l) => l.id === execution.purchaseContractLineId)
          : undefined
        const frozenRule = execution.frozenPurchaseSettlementJson ?? null
        const effectiveRule: StructuredSettlementSnapshot = {
          settlementCycle: frozenRule?.settlementCycle ?? purchaseContract.settlementCycle ?? null,
          reconciliationDay: frozenRule?.reconciliationDay ?? purchaseContract.reconciliationDay ?? null,
          reconciliationDaySecondary: frozenRule?.reconciliationDaySecondary ?? purchaseContract.reconciliationDaySecondary ?? null,
          paymentAnchor: frozenRule?.paymentAnchor ?? purchaseContract.paymentAnchor ?? null,
          paymentDays:
            execution.frozenPurchasePaymentDays ??
            frozenRule?.paymentDays ??
            matchedLine?.paymentDays ??
            purchaseContract.paymentDays ??
            null,
        }
        const baseDate = execution.pickupDate ?? execution.executionDate
        const currency = purchaseContract.currency ?? null
        const counterparty = labelOfParty(boot.parties, purchaseContract.partyId)
        const scheduled = resolveStructuredDueDate(
          effectiveRule,
          {
            outboundDate: execution.pickupDate ?? execution.executionDate,
            receivedDate: execution.actualReceivedDate ?? execution.arrivalDate ?? null,
            fallbackDate: baseDate,
          },
          "提货日",
        )
        if (!scheduled) {
          nextMissing.push({
            id: `exec-pay:${execution.id}`,
            kind: "execution",
            title: `${execution.pactaBatchCode ?? execution.reference} · ${purchaseContract.contractNumber}`,
            directionLabel: "履约采购（应付）",
            counterparty,
            deal,
            contract: purchaseContract,
            otherCost: null,
            missingReasons: ["缺少采购合同付款账期天数"],
          })
        } else {
          nextPayables.push({
            id: `exec-pay:${execution.id}`,
            kind: "execution_payable",
            direction: "payable",
            dueDate: scheduled.dueDate,
            daysUntilDue: diffCalendarDays(today, scheduled.dueDate),
            title: `${execution.pactaBatchCode ?? execution.reference} · ${purchaseContract.contractNumber}`,
            subtitle: execution.pactaVehicleGroupCode ? `车次 ${execution.pactaVehicleGroupCode}` : "Pacta 同步履约",
            counterparty,
            ownEntityId: purchaseContract.ownEntityId ?? null,
            partyId: purchaseContract.partyId ?? null,
            arApSourceKey: `execution_purchase:${execution.id}`,
            deal,
            contract: purchaseContract,
            otherCost: null,
            currency,
            amount: centsToDecimal(purchaseCents),
            basisText: scheduled.basisText,
            statusText: execution.settlementQtyStatus === "actual_received" ? "实收核定" : "提货应付",
            statusTone: execution.settlementQtyStatus === "actual_received" ? "positive" : "warning",
          })
        }
      }

      if (saleContract && saleCents !== null && saleCents > 0n) {
        contractsWithSyncedExecutions.add(saleContract.id)
        const matchedLine = execution.saleContractLineId
          ? saleContract.lines?.find((l) => l.id === execution.saleContractLineId)
          : undefined
        const frozenRule = execution.frozenSaleSettlementJson ?? null
        const effectiveRule: StructuredSettlementSnapshot = {
          settlementCycle: frozenRule?.settlementCycle ?? saleContract.settlementCycle ?? null,
          reconciliationDay: frozenRule?.reconciliationDay ?? saleContract.reconciliationDay ?? null,
          reconciliationDaySecondary: frozenRule?.reconciliationDaySecondary ?? saleContract.reconciliationDaySecondary ?? null,
          paymentAnchor: frozenRule?.paymentAnchor ?? saleContract.paymentAnchor ?? null,
          paymentDays:
            execution.frozenSalePaymentDays ??
            frozenRule?.paymentDays ??
            matchedLine?.paymentDays ??
            saleContract.paymentDays ??
            null,
        }
        const baseDate = execution.actualReceivedDate ?? execution.arrivalDate ?? execution.executionDate
        const currency = saleContract.currency ?? null
        const counterparty = labelOfParty(boot.parties, saleContract.partyId)
        const isReceived = execution.settlementQtyStatus === "actual_received"
        const scheduled = resolveStructuredDueDate(
          effectiveRule,
          {
            outboundDate: execution.pickupDate ?? execution.executionDate,
            receivedDate: execution.actualReceivedDate ?? execution.arrivalDate ?? execution.executionDate,
            fallbackDate: baseDate,
          },
          isReceived ? "实收日" : "预计到货日",
        )
        if (!scheduled) {
          nextMissing.push({
            id: `exec-rec:${execution.id}`,
            kind: "execution",
            title: `${execution.pactaBatchCode ?? execution.reference} · ${saleContract.contractNumber}`,
            directionLabel: "履约销售（应收）",
            counterparty,
            deal,
            contract: saleContract,
            otherCost: null,
            missingReasons: ["缺少销售合同回款账期天数"],
          })
        } else {
          nextReceivables.push({
            id: `exec-rec:${execution.id}`,
            kind: "execution_receivable",
            direction: "receivable",
            dueDate: scheduled.dueDate,
            daysUntilDue: diffCalendarDays(today, scheduled.dueDate),
            title: `${execution.pactaBatchCode ?? execution.reference} · ${saleContract.contractNumber}`,
            subtitle: execution.pactaVehicleGroupCode ? `车次 ${execution.pactaVehicleGroupCode}` : "Pacta 同步履约",
            counterparty,
            ownEntityId: saleContract.ownEntityId ?? null,
            partyId: saleContract.partyId ?? null,
            arApSourceKey: `execution_sale:${execution.id}`,
            deal,
            contract: saleContract,
            otherCost: null,
            currency,
            amount: centsToDecimal(saleCents),
            basisText: scheduled.basisText,
            statusText: isReceived ? "实收核定" : "在途预估",
            statusTone: isReceived ? "positive" : "warning",
          })
        }
      }
    }

    for (const contract of boot.legalContracts) {
      if (contract.status === "archived" || contract.status === "terminated") continue
      if (contract.documentNature === "framework" || contract.addendumMode === "override") continue
      const deal = contract.dealId ? dealsById.get(contract.dealId) ?? null : null
      const counterparty = labelOfParty(boot.parties, contract.partyId)

      // Include unsettled contract amount items (e.g. shortage compensation / special loss claims).
      for (const item of contract.amountItems ?? []) {
        if (item.status === "received" || item.status === "paid") continue
        const isInflow = item.financialEffect === "increase_receivable" || item.financialEffect === "decrease_payable"
        if (!item.expectedPaymentDate) {
          nextMissing.push({
            id: `amount-item:${item.id}`,
            kind: "contract",
            title: `${contract.contractNumber} · ${item.reason}`,
            directionLabel: isInflow ? "特殊单/赔付（应收/扣减）" : "特殊单/附加款（应付）",
            counterparty,
            deal,
            contract,
            otherCost: null,
            missingReasons: ["缺少预计收付日期"],
          })
          continue
        }
        const reminder: ScheduledReminderItem = {
          id: `amount-item:${item.id}`,
          kind: "contract_amount",
          direction: isInflow ? "receivable" : "payable",
          dueDate: item.expectedPaymentDate,
          daysUntilDue: diffCalendarDays(today, item.expectedPaymentDate),
          title: `${contract.contractNumber} · ${item.reason}`,
          subtitle: "合同附加金额 / 途损特殊单",
          counterparty,
          ownEntityId: contract.ownEntityId ?? null,
          partyId: contract.partyId ?? null,
          arApSourceKey: `contract_amount_item:${item.id}`,
          deal,
          contract,
          otherCost: null,
          currency: item.currency,
          amount: item.amount,
          basisText: `预计收付日 ${formatBusinessDate(item.expectedPaymentDate)}`,
          statusText: item.status === "confirmed" ? "已确认" : "预计待确认",
          statusTone: item.status === "confirmed" ? "positive" : "warning",
        }
        if (isInflow) nextReceivables.push(reminder)
        else nextPayables.push(reminder)
      }

      if (contractsWithSyncedExecutions.has(contract.id)) continue
      const baseDate = contract.executionStartDate ?? contract.effectiveDate ?? null
      const dealSubtitle = deal ? `${dealProjectName(deal)}${deal.tradeType ? ` · ${deal.tradeType}` : ""}` : "未归组合同"
      const pricedLines = (contract.lines ?? []).filter((line) =>
        line.pricingMode === "total_amount"
          ? Boolean(line.totalAmount)
          : Boolean(line.quantity && line.unitPrice),
      )

      if (pricedLines.length > 0) {
        const lineBuckets = new Map<number, { paymentDays: number; amount: bigint; productNames: string[] }>()
        const missingLineReasons = new Set<string>()
        for (const line of pricedLines) {
          const days = line.paymentDays ?? contract.paymentDays ?? null
          const gross = lineGrossAmount(line, contract)
          const productName = labelOfProduct(boot.products, line.productId) ?? "产品"
          if (days === null || days === undefined) {
            missingLineReasons.add(`${productName}缺少收付款账期天数`)
            continue
          }
          if (gross === null) {
            missingLineReasons.add(`${productName}缺少含税金额或税率`)
            continue
          }
          const existing = lineBuckets.get(days)
          if (existing) {
            existing.amount += gross
            if (!existing.productNames.includes(productName)) existing.productNames.push(productName)
          } else {
            lineBuckets.set(days, { paymentDays: days, amount: gross, productNames: [productName] })
          }
        }

        const contractReasons: string[] = []
        if (!baseDate) contractReasons.push("缺少履行开始日或生效日期")
        if (!contract.currency) contractReasons.push("缺少合同币种")
        if (lineBuckets.size === 0) {
          contractReasons.push(...(missingLineReasons.size ? [...missingLineReasons] : ["缺少收付款账期或金额条款"]))
        }

        if (contractReasons.length > 0) {
          nextMissing.push({
            id: `contract:${contract.id}`,
            kind: "contract",
            title: contract.contractNumber,
            directionLabel: contract.direction === "purchase" ? "采购合同（应付）" : "销售合同（应收）",
            counterparty,
            deal,
            contract,
            otherCost: null,
            missingReasons: contractReasons,
          })
          continue
        }

        const sortedBuckets = [...lineBuckets.values()].sort((a, b) => a.paymentDays - b.paymentDays)
        const isSplitByProductTerms = sortedBuckets.length > 1 || missingLineReasons.size > 0
        for (const bucket of sortedBuckets) {
          const dueDate = addCalendarDays(baseDate!, bucket.paymentDays)
          const daysUntilDue = diffCalendarDays(today, dueDate)
          const item: ScheduledReminderItem = {
            id: isSplitByProductTerms ? `contract:${contract.id}:days:${bucket.paymentDays}` : `contract:${contract.id}`,
            kind: contract.direction === "purchase" ? "purchase_contract" : "sale_contract",
            direction: contract.direction === "purchase" ? "payable" : "receivable",
            dueDate,
            daysUntilDue,
            title: contract.contractNumber,
            subtitle: isSplitByProductTerms
              ? `${bucket.productNames.join("、")}（账期 ${bucket.paymentDays} 天） · ${dealSubtitle}`
              : dealSubtitle,
            counterparty,
            ownEntityId: contract.ownEntityId ?? null,
            partyId: contract.partyId ?? null,
            arApSourceKey: null,
            deal,
            contract,
            otherCost: null,
            currency: contract.currency!,
            amount: centsToDecimal(bucket.amount),
            basisText: `${contract.executionStartDate ? "履行日" : "生效日"} ${formatBusinessDate(baseDate!)} + ${bucket.paymentDays} 天${isSplitByProductTerms ? "（分产品账期）" : ""}`,
            statusText: contract.status === "effective" ? "已生效" : "待核对草稿",
            statusTone: contract.status === "effective" ? "positive" : "warning",
          }
          if (item.direction === "payable") nextPayables.push(item)
          else nextReceivables.push(item)
        }

        if (missingLineReasons.size > 0) {
          nextMissing.push({
            id: `contract:${contract.id}:partial`,
            kind: "contract",
            title: contract.contractNumber,
            directionLabel: contract.direction === "purchase" ? "采购合同（应付）" : "销售合同（应收）",
            counterparty,
            deal,
            contract,
            otherCost: null,
            missingReasons: [...missingLineReasons],
          })
        }
        continue
      }

      const effectivePaymentDays = contract.paymentDays !== null && contract.paymentDays !== undefined
        ? contract.paymentDays
        : null
      const amount = contractGrossAmount(contract)

      const reasons: string[] = []
      if (!baseDate) reasons.push("缺少履行开始日或生效日期")
      if (effectivePaymentDays === null) reasons.push("缺少收付款账期天数")
      if (!contract.currency) reasons.push("缺少合同币种")
      if (amount === null) reasons.push("缺少报价或金额条款")

      if (reasons.length > 0) {
        nextMissing.push({
          id: `contract:${contract.id}`,
          kind: "contract",
          title: contract.contractNumber,
          directionLabel: contract.direction === "purchase" ? "采购合同（应付）" : "销售合同（应收）",
          counterparty,
          deal,
          contract,
          otherCost: null,
          missingReasons: reasons,
        })
        continue
      }

      const dueDate = addCalendarDays(baseDate!, effectivePaymentDays!)
      const daysUntilDue = diffCalendarDays(today, dueDate)
      const item: ScheduledReminderItem = {
        id: `contract:${contract.id}`,
        kind: contract.direction === "purchase" ? "purchase_contract" : "sale_contract",
        direction: contract.direction === "purchase" ? "payable" : "receivable",
        dueDate,
        daysUntilDue,
        title: contract.contractNumber,
        subtitle: dealSubtitle,
        counterparty,
        ownEntityId: contract.ownEntityId ?? null,
        partyId: contract.partyId ?? null,
        arApSourceKey: null,
        deal,
        contract,
        otherCost: null,
        currency: contract.currency!,
        amount: centsToDecimal(amount!),
        basisText: `${contract.executionStartDate ? "履行日" : "生效日"} ${formatBusinessDate(baseDate!)} + ${effectivePaymentDays} 天`,
        statusText: contract.status === "effective" ? "已生效" : "待核对草稿",
        statusTone: contract.status === "effective" ? "positive" : "warning",
      }
      if (item.direction === "payable") nextPayables.push(item)
      else nextReceivables.push(item)
    }

    // Include standalone logistics/carrier damage claim items (contractId === null) in reminders
    const seenAmountItemIds = new Set(
      boot.legalContracts.flatMap((c) => (c.amountItems ?? []).map((item) => item.id)),
    )
    for (const item of boot.reporting?.contractAmountSummary?.items ?? []) {
      if (item.contractId || seenAmountItemIds.has(item.id)) continue
      if (item.status === "received" || item.status === "paid") continue
      const isInflow = item.financialEffect === "increase_receivable" || item.financialEffect === "decrease_payable"
      const counterparty = item.partyId ? labelOfParty(boot.parties, item.partyId) : "物流承运商"
      const deal = item.dealId ? dealsById.get(item.dealId) ?? null : null
      if (!item.expectedPaymentDate) {
        nextMissing.push({
          id: `amount-item:${item.id}`,
          kind: "contract",
          title: `物流赔款 · ${item.reason}`,
          directionLabel: isInflow ? "物流货损赔款（应收）" : "物流附加款（应付）",
          counterparty,
          deal,
          contract: null,
          otherCost: null,
          missingReasons: ["缺少预计收付日期"],
        })
        continue
      }
      const reminder: ScheduledReminderItem = {
        id: `amount-item:${item.id}`,
        kind: "contract_amount",
        direction: isInflow ? "receivable" : "payable",
        dueDate: item.expectedPaymentDate,
        daysUntilDue: diffCalendarDays(today, item.expectedPaymentDate),
        title: `物流赔款 · ${item.reason}`,
        subtitle: "独立应收物流货损赔款",
        counterparty,
        ownEntityId: item.ownEntityId ?? null,
        partyId: item.partyId ?? null,
        arApSourceKey: `contract_amount_item:${item.id}`,
        deal,
        contract: null,
        otherCost: null,
        currency: item.currency,
        amount: item.amount,
        basisText: `预计收付日 ${formatBusinessDate(item.expectedPaymentDate)}`,
        statusText: item.status === "confirmed" ? "已确认" : "预计待确认",
        statusTone: item.status === "confirmed" ? "positive" : "warning",
      }
      if (isInflow) nextReceivables.push(reminder)
      else nextPayables.push(reminder)
    }

    const migratedLegacyFreightOrderIds = new Set(
      boot.otherCosts
        .map((c) => c.legacyFreightOrderId)
        .filter((id): id is string => Boolean(id)),
    )

    for (const cost of boot.otherCosts) {
      if (cost.borneBy === "supplier" || cost.borneBy === "customer") continue
      const effectiveVal = Number(cost.effectiveAmount)
      if (!Number.isFinite(effectiveVal) || effectiveVal <= 0) continue
      const resolvedContractId = cost.contractId ?? cost.contractIds?.[0] ?? null
      const contract = resolvedContractId ? contractsById.get(resolvedContractId) ?? null : null
      const dealId = contract?.dealId ?? cost.dealId ?? null
      const deal = dealId ? dealsById.get(dealId) ?? null : null
      const typeLabel = OTHER_COST_TYPE_LABELS[cost.costType] ?? cost.costType
      const payeeName = cost.payeePartyId ? labelOfParty(boot.parties, cost.payeePartyId) : null
      const counterparty = payeeName
        ? payeeName
        : contract
          ? `挂接合同 ${contract.contractNumber}`
          : deal
            ? dealProjectName(deal)
            : "待补收款服务商"
      const titlePrefix = cost.code ? `${cost.code} · ` : ""

      if (!cost.expectedPaymentDate) {
        const missingReasons = [
          "缺少预计付款日期",
          ...(!cost.payeePartyId ? ["缺少收款服务商"] : []),
        ]
        nextMissing.push({
          id: `cost:${cost.id}`,
          kind: "other_cost",
          title: `${titlePrefix}${cost.label}（${typeLabel}）`,
          directionLabel: "业务费用（应付）",
          counterparty,
          deal,
          contract,
          otherCost: cost,
          missingReasons,
        })
        continue
      }

      const daysUntilDue = diffCalendarDays(today, cost.expectedPaymentDate)
      nextPayables.push({
        id: `cost:${cost.id}`,
        kind: "other_cost",
        direction: "payable",
        dueDate: cost.expectedPaymentDate,
        daysUntilDue,
        title: cost.label,
        subtitle: contract
          ? `${OTHER_COST_TYPE_LABELS[cost.costType]} · 合同 ${contract.contractNumber}`
          : deal
            ? `${OTHER_COST_TYPE_LABELS[cost.costType]} · ${dealProjectName(deal)}`
            : OTHER_COST_TYPE_LABELS[cost.costType],
        counterparty: payeeName ?? (contract ? labelOfParty(boot.parties, contract.partyId) : (deal?.customerGroupName ?? "—")),
        ownEntityId: cost.ownEntityId ?? contract?.ownEntityId ?? null,
        partyId: cost.payeePartyId ?? contract?.partyId ?? null,
        arApSourceKey: `other_cost_item:${cost.id}`,
        deal,
        contract,
        otherCost: cost,
        currency: cost.currency,
        amount: cost.effectiveAmount,
        basisText: `预计付款日 ${formatBusinessDate(cost.expectedPaymentDate)}`,
        statusText: cost.status === "reconciled" ? "已冲抵" : cost.status === "actual" ? "已登记实际" : "预估待对账",
        statusTone: cost.status === "reconciled" ? "positive" : "warning",
      })
    }

    for (const freight of boot.freightOrders) {
      if (migratedLegacyFreightOrderIds.has(freight.id)) continue
      if (freight.borneBy !== "company") continue
      const amountVal = Number(freight.amount)
      if (!Number.isFinite(amountVal) || amountVal <= 0) continue
      const carrierName = labelOfParty(boot.parties, freight.carrierPartyId)
      const title = freight.pactaVehicleGroupCode ? `${freight.reference} (${freight.pactaVehicleGroupCode})` : freight.reference
      if (!freight.expectedPaymentDate) {
        nextMissing.push({
          id: `freight:${freight.id}`,
          kind: "freight_order",
          title,
          directionLabel: "整车运费（应付）",
          counterparty: carrierName,
          deal: null,
          contract: null,
          otherCost: null,
          missingReasons: ["缺少运费预计付款日期"],
        })
        continue
      }
      nextPayables.push({
        id: `freight:${freight.id}`,
        kind: "freight_order",
        direction: "payable",
        dueDate: freight.expectedPaymentDate,
        daysUntilDue: diffCalendarDays(today, freight.expectedPaymentDate),
        title,
        subtitle: freight.externalSharedAmount
          ? `整车 ${formatAmount(freight.grossVehicleAmount, freight.currency)}（已扣表外共摊 ${formatAmount(freight.externalSharedAmount, freight.currency)}）`
          : "我方承担整车运费",
        counterparty: carrierName,
        ownEntityId: null,
        partyId: freight.carrierPartyId ?? null,
        arApSourceKey: `freight_order:${freight.id}`,
        deal: null,
        contract: null,
        otherCost: null,
        currency: freight.currency ?? null,
        amount: freight.amount,
        basisText: `预计付款日 ${formatBusinessDate(freight.expectedPaymentDate)}`,
        statusText: "已分摊",
        statusTone: "positive",
      })
    }

    nextPayables.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.title.localeCompare(b.title))
    nextReceivables.sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.title.localeCompare(b.title))
    return { payables: nextPayables, receivables: nextReceivables, missingItems: nextMissing }
  }, [boot.executions, boot.freightOrders, boot.legalContracts, boot.otherCosts, boot.parties, boot.products, contractsById, dealsById, today])

  const currencies = useMemo(() => {
    const set = new Set<Currency>(
      [
        ...payables.map((item) => item.currency),
        ...receivables.map((item) => item.currency),
      ].filter((currency): currency is Currency => Boolean(currency)),
    )
    return [...set].sort()
  }, [payables, receivables])

  const visiblePayables = useMemo(() => payables.filter((item) => {
    const isSettled = settledByKey.has(item.id)
    if (settlementFilter === "pending" && isSettled) return false
    if (settlementFilter === "settled" && !isSettled) return false
    if (!matchesWindow(item.daysUntilDue, windowFilter)) return false
    if (currencyFilter && item.currency !== currencyFilter) return false
    if (!deferredQuery) return true
    const haystack = `${item.title} ${item.subtitle} ${item.counterparty} ${item.dueDate}`.toLowerCase()
    return haystack.includes(deferredQuery)
  }), [payables, settledByKey, settlementFilter, windowFilter, currencyFilter, deferredQuery])
  const visibleReceivables = useMemo(() => receivables.filter((item) => {
    const isSettled = settledByKey.has(item.id)
    if (settlementFilter === "pending" && isSettled) return false
    if (settlementFilter === "settled" && !isSettled) return false
    if (!matchesWindow(item.daysUntilDue, windowFilter)) return false
    if (currencyFilter && item.currency !== currencyFilter) return false
    if (!deferredQuery) return true
    const haystack = `${item.title} ${item.subtitle} ${item.counterparty} ${item.dueDate}`.toLowerCase()
    return haystack.includes(deferredQuery)
  }), [receivables, settledByKey, settlementFilter, windowFilter, currencyFilter, deferredQuery])
  const visibleMissing = useMemo(() => missingItems.filter((item) => {
    if (!deferredQuery) return true
    const haystack = `${item.title} ${item.directionLabel} ${item.counterparty} ${item.missingReasons.join(" ")}`.toLowerCase()
    return haystack.includes(deferredQuery)
  }), [missingItems, deferredQuery])

  const pendingPayables = useMemo(() => payables.filter((item) => !settledByKey.has(item.id)), [payables, settledByKey])
  const pendingReceivables = useMemo(() => receivables.filter((item) => !settledByKey.has(item.id)), [receivables, settledByKey])
  const nearPayables = pendingPayables.filter((item) => item.daysUntilDue <= 30)
  const nearReceivables = pendingReceivables.filter((item) => item.daysUntilDue <= 30)
  const overduePayablesCount = pendingPayables.filter((item) => item.daysUntilDue < 0).length
  const overdueReceivablesCount = pendingReceivables.filter((item) => item.daysUntilDue < 0).length
  const settledTotalCount = payables.filter((i) => settledByKey.has(i.id)).length + receivables.filter((i) => settledByKey.has(i.id)).length

  return (
    <Stack>
      <Panel title="收付款提醒概览">
        <div className="richer-metrics">
          <Metric
            label="30 天内待付打款"
            value={summarizeByCurrency(nearPayables)}
            tone={overduePayablesCount > 0 ? "critical" : nearPayables.length > 0 ? "warning" : undefined}
            note={`待付 ${nearPayables.length} 笔${overduePayablesCount > 0 ? `（含 ${overduePayablesCount} 笔已逾期）` : ""}`}
          />
          <Metric
            label="30 天内待收回款"
            value={summarizeByCurrency(nearReceivables)}
            tone={overdueReceivablesCount > 0 ? "warning" : "positive"}
            note={`待收 ${nearReceivables.length} 笔${overdueReceivablesCount > 0 ? `（含 ${overdueReceivablesCount} 笔已逾期）` : ""}`}
          />
          <Metric
            label="待办 / 已结清收付款"
            value={`${pendingPayables.length + pendingReceivables.length} / ${settledTotalCount}`}
            note={`待付 ${pendingPayables.length} · 待收 ${pendingReceivables.length} · 已核销 ${settledTotalCount}`}
          />
          <Metric
            label="待补账期 / 日期提醒"
            value={`${missingItems.length} 项`}
            tone={missingItems.length > 0 ? "warning" : "positive"}
            note={missingItems.length > 0 ? "前往 Pacta 补齐后自动纳入提醒" : "所有合同与费用均已具备收付日期"}
          />
        </div>
      </Panel>

      <Panel
        title="收付款提醒清单"
        actions={
          <SegmentedControl
            ariaLabel="收付款提醒分类"
            value={tab}
            onChange={setTab}
            options={[
              { value: "payable", label: `应付打款提醒（${payables.length}）` },
              { value: "receivable", label: `应收回款提醒（${receivables.length}）` },
              { value: "missing", label: `待补账期/日期（${missingItems.length}）` },
            ]}
          />
        }
      >
        <TableToolbar
          label="筛选收付款提醒"
          summary={
            tab === "payable"
              ? `${visiblePayables.length} 笔应付`
              : tab === "receivable"
                ? `${visibleReceivables.length} 笔应收`
                : `${visibleMissing.length} 项待补`
          }
          onReset={query || windowFilter !== "all" || settlementFilter !== "pending" || currencyFilter ? () => { setQuery(""); setWindowFilter("all"); setSettlementFilter("pending"); setCurrencyFilter("") } : undefined}
        >
          <SearchField ariaLabel="搜索收付款提醒" placeholder="搜索合同号、费用名称、往来方或合同组" value={query} onValueChange={setQuery} />
          {tab !== "missing" ? (
            <ChoiceSelectControl
              label="结清状态"
              options={[
                { value: "pending", label: "待收付" },
                { value: "settled", label: "已结清" },
                { value: "all", label: "全部" },
              ]}
              selectedValues={[settlementFilter]}
              onSelectedValuesChange={(values) => setSettlementFilter((values[0] as SettlementFilter) ?? "pending")}
              sortOptions={false}
            />
          ) : null}
          {tab !== "missing" ? (
            <ChoiceSelectControl
              label="到期窗口"
              options={[
                { value: "all", label: "全部时间" },
                { value: "overdue", label: "已逾期 / 今日到期" },
                { value: "7d", label: "未来 7 天" },
                { value: "30d", label: "未来 30 天" },
                { value: "later", label: "30 天以后" },
              ]}
              selectedValues={[windowFilter]}
              onSelectedValuesChange={(values) => setWindowFilter((values[0] as WindowFilter) ?? "all")}
              sortOptions={false}
            />
          ) : null}
          {tab !== "missing" && currencies.length > 1 ? (
            <ChoiceSelectControl
              label="币种"
              allLabel="全部币种"
              options={currencies.map((currency) => ({ value: currency, label: currency }))}
              selectedValues={currencyFilter ? [currencyFilter] : []}
              onSelectedValuesChange={(values) => setCurrencyFilter((values[0] as Currency) ?? "")}
              sortOptions={false}
            />
          ) : null}
        </TableToolbar>

        {tab === "payable" ? (
          <DataTable
            ariaLabel="应付打款提醒表"
            tableId="richer.reminders.payables"
            viewMode="full"
            columns={[
              {
                key: "dueDate",
                title: "预计付款日",
                width: "date",
                minWidth: "9.5rem",
                filterType: "date",
                getValue: (item) => item.dueDate,
                render: (item) => {
                  const isSettled = settledByKey.has(item.id)
                  const badge = isSettled ? { label: "已付结清", tone: "positive" as const } : dueBadge(item.daysUntilDue)
                  return (
                    <>
                      <strong>{formatBusinessDate(item.dueDate)}</strong>
                      <div><Status tone={badge.tone}>{badge.label}</Status></div>
                    </>
                  )
                },
              },
              {
                key: "source",
                title: "款项来源",
                width: "status",
                minWidth: "7rem",
                getValue: (item) => item.kind === "other_cost" ? "业务费用" : item.kind === "freight_order" ? "整车运费" : item.kind === "execution_payable" ? "履约应付" : item.kind === "contract_amount" ? "特殊单" : "采购合同",
                render: (item) => (
                  <Status tone={item.kind === "other_cost" || item.kind === "freight_order" ? "neutral" : "warning"}>
                    {item.kind === "other_cost"
                      ? "其他费用"
                      : item.kind === "freight_order"
                        ? "整车运费"
                        : item.kind === "execution_payable"
                          ? "履约应付"
                          : item.kind === "contract_amount"
                            ? "特殊单"
                            : "采购合同"}
                  </Status>
                ),
              },
              {
                key: "title",
                title: "合同 / 费用与归组",
                width: "wide-content",
                render: (item) => (
                  <>
                    <strong>{item.title}</strong>
                    <div className="richer-cell-muted">{item.subtitle}</div>
                  </>
                ),
              },
              { key: "counterparty", title: "相对方", width: "content", minWidth: "10rem", render: (item) => item.counterparty },
              {
                key: "amount",
                title: "预计付款额",
                width: "amount",
                minWidth: "9.5rem",
                numeric: true,
                render: (item) => <strong>{formatAmount(item.amount, item.currency)}</strong>,
              },
              {
                key: "basis",
                title: "账期依据",
                width: "wide-content",
                render: (item) => <TruncatedCell className="richer-cell-muted">{item.basisText}</TruncatedCell>,
              },
              {
                key: "status",
                title: "状态",
                width: "status",
                minWidth: "7rem",
                render: (item) => {
                  const isSettled = settledByKey.has(item.id)
                  return <Status tone={isSettled ? "positive" : item.statusTone}>{isSettled ? "已付" : item.statusText}</Status>
                },
              },
              {
                key: "actions",
                title: "操作",
                width: "actions",
                resizable: false,
                render: (item) => {
                  const isSettled = settledByKey.has(item.id)
                  const canTriggerArAp = Boolean(canToggleSettlement && !isSettled && item.ownEntityId && item.partyId && item.currency)
                  return (
                    <RowActions>
                      {canTriggerArAp && onStartStatementFromReminder ? (
                        <TextAction
                          onClick={() =>
                            onStartStatementFromReminder({
                              direction: item.direction,
                              ownEntityId: item.ownEntityId!,
                              partyId: item.partyId!,
                              currency: item.currency!,
                              sourceKey: item.arApSourceKey ?? undefined,
                            })
                          }
                        >
                          去建对账单
                        </TextAction>
                      ) : null}
                      {canTriggerArAp && onStartPaymentFromReminder ? (
                        <TextAction
                          onClick={() =>
                            onStartPaymentFromReminder({
                              direction: item.direction,
                              ownEntityId: item.ownEntityId!,
                              partyId: item.partyId!,
                              currency: item.currency!,
                              sourceKey: item.arApSourceKey ?? undefined,
                            })
                          }
                        >
                          登记收付款
                        </TextAction>
                      ) : null}
                      {canToggleSettlement ? (
                        <TextAction
                          disabled={busyKey === item.id}
                          icon={isSettled ? <RotateCcw size={13} aria-hidden="true" /> : <CheckCircle2 size={13} aria-hidden="true" />}
                          onClick={() => void handleToggleSettled(item)}
                        >
                          {isSettled ? "撤回未结清" : "标记已付"}
                        </TextAction>
                      ) : null}
                      {item.contract && onOpen ? <TextAction onClick={() => onOpen({ kind: "contractDetails", contract: item.contract! })}>查看合同</TextAction> : null}
                      {item.deal && onNavigateToBusinessDeal ? <TextAction onClick={() => onNavigateToBusinessDeal(item.deal!, "overview")}>进入归组</TextAction> : null}
                    </RowActions>
                  )
                },
              },
            ] satisfies DataTableColumn<(typeof visiblePayables)[number]>[]}
            emptyMessage="录入含账期的采购合同，或为合同挂接含预计付款日的其他费用后将自动显示。"
            emptyTitle="当前范围暂无应付打款提醒"
            rowKey={(item) => item.id}
            rows={visiblePayables}
            stickyFirstColumn
            tableClassName="richer-table"
            viewportClassName="richer-table-scroll"
          />
        ) : null}

        {tab === "receivable" ? (
          <DataTable
            ariaLabel="应收回款提醒表"
            tableId="richer.reminders.receivables"
            viewMode="full"
            columns={[
              {
                key: "dueDate",
                title: "预计回款日",
                width: "date",
                minWidth: "9.5rem",
                filterType: "date",
                getValue: (item) => item.dueDate,
                render: (item) => {
                  const isSettled = settledByKey.has(item.id)
                  const badge = isSettled ? { label: "已收结清", tone: "positive" as const } : dueBadge(item.daysUntilDue)
                  return (
                    <>
                      <strong>{formatBusinessDate(item.dueDate)}</strong>
                      <div><Status tone={badge.tone}>{badge.label}</Status></div>
                    </>
                  )
                },
              },
              {
                key: "title",
                title: "销售合同与归组",
                width: "wide-content",
                render: (item) => (
                  <>
                    <strong>{item.title}</strong>
                    <div className="richer-cell-muted">{item.subtitle}</div>
                  </>
                ),
              },
              { key: "counterparty", title: "客户往来主体", width: "content", minWidth: "10rem", render: (item) => item.counterparty },
              {
                key: "amount",
                title: "预计回款额",
                width: "amount",
                minWidth: "9.5rem",
                numeric: true,
                render: (item) => <strong>{formatAmount(item.amount, item.currency)}</strong>,
              },
              {
                key: "basis",
                title: "账期依据",
                width: "wide-content",
                render: (item) => <TruncatedCell className="richer-cell-muted">{item.basisText}</TruncatedCell>,
              },
              {
                key: "status",
                title: "状态",
                width: "status",
                minWidth: "7rem",
                render: (item) => {
                  const isSettled = settledByKey.has(item.id)
                  return <Status tone={isSettled ? "positive" : item.statusTone}>{isSettled ? "已收" : item.statusText}</Status>
                },
              },
              {
                key: "actions",
                title: "操作",
                width: "actions",
                resizable: false,
                render: (item) => {
                  const isSettled = settledByKey.has(item.id)
                  const canTriggerArAp = Boolean(canToggleSettlement && !isSettled && item.ownEntityId && item.partyId && item.currency)
                  return (
                    <RowActions>
                      {canTriggerArAp && onStartStatementFromReminder ? (
                        <TextAction
                          onClick={() =>
                            onStartStatementFromReminder({
                              direction: item.direction,
                              ownEntityId: item.ownEntityId!,
                              partyId: item.partyId!,
                              currency: item.currency!,
                              sourceKey: item.arApSourceKey ?? undefined,
                            })
                          }
                        >
                          去建对账单
                        </TextAction>
                      ) : null}
                      {canTriggerArAp && onStartPaymentFromReminder ? (
                        <TextAction
                          onClick={() =>
                            onStartPaymentFromReminder({
                              direction: item.direction,
                              ownEntityId: item.ownEntityId!,
                              partyId: item.partyId!,
                              currency: item.currency!,
                              sourceKey: item.arApSourceKey ?? undefined,
                            })
                          }
                        >
                          登记收付款
                        </TextAction>
                      ) : null}
                      {canToggleSettlement ? (
                        <TextAction
                          disabled={busyKey === item.id}
                          icon={isSettled ? <RotateCcw size={13} aria-hidden="true" /> : <CheckCircle2 size={13} aria-hidden="true" />}
                          onClick={() => void handleToggleSettled(item)}
                        >
                          {isSettled ? "撤回未结清" : "标记已收"}
                        </TextAction>
                      ) : null}
                      {item.contract && onOpen ? <TextAction onClick={() => onOpen({ kind: "contractDetails", contract: item.contract! })}>查看合同</TextAction> : null}
                      {item.deal && onNavigateToBusinessDeal ? <TextAction onClick={() => onNavigateToBusinessDeal(item.deal!, "overview")}>进入归组</TextAction> : null}
                    </RowActions>
                  )
                },
              },
            ] satisfies DataTableColumn<(typeof visibleReceivables)[number]>[]}
            emptyMessage="录入含回款账期和生效/履行日期的销售合同后，系统将自动生成回款提醒。"
            emptyTitle="当前范围暂无应收回款提醒"
            rowKey={(item) => item.id}
            rows={visibleReceivables}
            stickyFirstColumn
            tableClassName="richer-table"
            viewportClassName="richer-table-scroll"
          />
        ) : null}

        {tab === "missing" ? (
          visibleMissing.length === 0 ? (
            <EmptyState title="所有合同与费用均已具备收付排期" message="当前没有缺少账期、生效/履行日期或预计付款日的记录。" />
          ) : (
            <DataTable
              ariaLabel="待补账期与日期提醒表"
              tableId="richer.reminders.missing_dates"
              viewMode="full"
              columns={[
                {
                  key: "title",
                  title: "项目 / 合同编号",
                  width: "identity",
                  minWidth: "11rem",
                  getValue: (item) => [item.title, item.deal ? dealProjectName(item.deal) : ""].filter(Boolean).join(" "),
                  render: (item) => (
                    <>
                      <strong>{item.title}</strong>
                      {item.deal ? <div className="richer-cell-muted">{dealProjectName(item.deal)}</div> : null}
                    </>
                  ),
                },
                { key: "direction", title: "类型", width: "content", minWidth: "9.5rem", render: (item) => item.directionLabel },
                { key: "counterparty", title: "往来方 / 归属", width: "content", minWidth: "10rem", render: (item) => item.counterparty },
                {
                  key: "reasons",
                  title: "缺失项",
                  width: "wide-content",
                  minWidth: "14rem",
                  render: (item) => (
                    <div className="richer-attention-labels">
                      {item.missingReasons.map((reason) => (
                        <Status key={reason} tone="warning">{reason}</Status>
                      ))}
                    </div>
                  ),
                },
                {
                  key: "actions",
                  title: "操作",
                  width: "actions",
                  minWidth: "11rem",
                  resizable: false,
                  render: (item) => (
                    <RowActions>
                      <a
                        className="text-action"
                        href={
                          item.kind === "freight_order"
                            ? pactaFreightUrl()
                            : item.kind === "other_cost"
                              ? pactaOtherCostsUrl({ dealId: item.deal?.id, contractId: item.contract?.id })
                              : item.contract?.folioContractId
                                ? pactaContractUrl(item.contract.folioContractId)
                                : item.deal
                                  ? pactaGroupUrl(item.deal.id)
                                  : pactaContractUrl()
                        }
                        target="_blank"
                        rel="noreferrer"
                      >
                        <ExternalLink size={13} aria-hidden="true" /> 去 Pacta 补全
                      </a>
                      {item.contract && onOpen ? (
                        <TextAction onClick={() => onOpen({ kind: "contractDetails", contract: item.contract! })}>查看合同</TextAction>
                      ) : null}
                      {item.deal && onNavigateToBusinessDeal ? <TextAction onClick={() => onNavigateToBusinessDeal(item.deal!, "overview")}>进入归组</TextAction> : null}
                    </RowActions>
                  ),
                },
              ] satisfies DataTableColumn<(typeof visibleMissing)[number]>[]}
              rowKey={(item) => item.id}
              rows={visibleMissing}
              stickyFirstColumn
              tableClassName="richer-table"
              viewportClassName="richer-table-scroll"
            />
          )
        ) : null}
      </Panel>
    </Stack>
  )
}
