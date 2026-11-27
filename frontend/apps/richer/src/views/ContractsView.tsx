import { TableEmptyState, TableFilterHeader, TableFilterOptions, TableToolbar, type DataTableColumnSpec } from '@trada/ui/table'
import { folioReferenceLabel } from '../folioReferenceLabel'
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type CSSProperties, type MouseEvent as ReactMouseEvent } from "react"
import { Archive, ChevronDown, ChevronRight, FolderPlus, Plus, RefreshCw, Trash2 } from "lucide-react"
import { Checkbox } from "@trada/ui/checkbox"
import { ChoiceSelectControl } from "@trada/ui/choiceSelect"
import { Button, CopyButton, TextAction } from "@trada/ui/controls"
import { FloatingPopover } from "@trada/ui/floating"
import { SearchField } from "@trada/ui/form"
import { PageActions, Stack } from "@trada/ui/layout"
import { Panel, useConfirmDialog } from "@trada/ui/surfaces"
import { richerApi, type Bootstrap, type LegalContract, type Product, type TradeDeal } from "../api"
import { type Selection } from "../workflowTypes"
import { notify } from "../toast"
import { useDeleteResolution } from "../deleteContext"
import {
  contractDirectionLabel,
  contractDocumentNatureLabel,
  labelOfParty,
  labelOfProduct,
  formatAmount,
  downloadDocument,
  type ContractViewMode,
  type BusinessMapTab,
  type View,
  labelOfDeal,
  labelOfOwnEntity,
  errorMessage,
  dealProjectFilterOptions,
  dealProjectName,
  hasCompleteCommercialTerms,
  formatBusinessDate,
  dealBusinessPath,
  formatQuantity,
} from "../workspaceModel"
import { Status, Table } from "../components/WorkspacePrimitives"

type ContractGroupBy = "none" | "customer" | "product" | "ownEntity"

type ContractLedgerGroup = { key: string; label: string; rows: LegalContract[] }

type ContractLedgerEntry =
  | { kind: "group"; group: ContractLedgerGroup }
  | { kind: "contract"; key: string; contract: LegalContract }

const CONTRACT_GROUP_OPTIONS = [
  { value: "none", label: "不分组" },
  { value: "customer", label: "按客户分组" },
  { value: "product", label: "按产品分组" },
  { value: "ownEntity", label: "按我方主体分组" },
]

const CONTRACT_STATUS_LABELS: Record<LegalContract["status"], string> = {
  draft: "待核对",
  effective: "已生效",
  terminated: "已终止",
  expired: "已到期",
  archived: "已归档",
}

function frozenContractName(contract: LegalContract, table: 'parties' | 'own_entities' | 'products', id: string | null) {
  return folioReferenceLabel(contract.revisions.find(item => item.revisionNumber === contract.currentRevision)?.folioReferences, table, id)
}
function contractPartyName(boot: Bootstrap, contract: LegalContract) {
  return frozenContractName(contract, 'parties', contract.partyId) ?? labelOfParty(boot.parties, contract.partyId)
}
function contractOwnEntityName(boot: Bootstrap, contract: LegalContract) {
  return frozenContractName(contract, 'own_entities', contract.ownEntityId) ?? labelOfOwnEntity(boot.ownEntities, contract.ownEntityId)
}

function labelOfContractProducts(products: Product[], contract: LegalContract, deals: TradeDeal[]) {
  const fallbackProductId = deals.find((deal) => deal.id === contract.dealId)?.productId
  const productIds = contract.productIds?.length ? contract.productIds : fallbackProductId ? [fallbackProductId] : []
  return productIds.map((productId) => frozenContractName(contract, 'products', productId) ?? labelOfProduct(products, productId) ?? "产品已不可见").join("、") || "未关联产品"
}

export function ContractsView({
  boot,
  deal,
  initialQuery = "",
  onNavigate,
  onNavigateToBusinessDeal,
  onNavigateToGlobalLedger,
  onOpenFolioContract,
  onOpen,
  onReload,
}: {
  boot: Bootstrap
  deal?: TradeDeal
  initialQuery?: string
  viewMode?: ContractViewMode
  onViewModeChange?: (view: ContractViewMode) => void
  onNavigate?: (view: View) => void
  onNavigateToBusinessDeal: (deal: TradeDeal, tab: BusinessMapTab, options?: { locateInTree?: boolean; highlightContractId?: string; fromView?: View }) => void
  onNavigateToGlobalLedger?: () => void
  onOpenFolioContract?: (target: { recordId?: string | null; code?: string | null }) => void
  onOpen: (selection: Selection) => void
  onReload: () => void
}) {
  const openDelete = useDeleteResolution()
  const dealId = deal?.id
  const scopedContracts = useMemo(
    () => (dealId ? boot.legalContracts.filter((contract) => contract.dealId === dealId) : boot.legalContracts),
    [boot.legalContracts, dealId],
  )
  const [query, setQuery] = useState(initialQuery)
  const [status, setStatus] = useState("all")
  const [quickFilter, setQuickFilter] = useState<"all" | "ungrouped" | "draft" | "gaps" | "framework_unquoted" | "effective" | "archived">("all")
  const [direction, setDirection] = useState("all")
  const [projectFilter, setProjectFilter] = useState("all")
  const [groupBy, setGroupBy] = useState<ContractGroupBy>("none")
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set())
  const [selectedContractIds, setSelectedContractIds] = useState<Set<string>>(() => new Set())
  const [batchTargetDealId, setBatchTargetDealId] = useState("")
  const [batchMoving, setBatchMoving] = useState(false)
  const [actionMenu, setActionMenu] = useState<{ contract: LegalContract; point: { x: number; y: number }; initialFocus: boolean } | null>(null)
  const actionMenuRef = useRef<HTMLDivElement | null>(null)
  const actionMenuAnchorRef = useRef<HTMLElement | null>(null)
  const { confirm, confirmDialog } = useConfirmDialog()
  const deferred = useDeferredValue(query.trim().toLowerCase())

  const mainDocContractIds = useMemo(() => new Set(
    boot.documents
      .filter((doc) => doc.linkedType === "legal_contract" && doc.documentKind === "main_contract" && doc.isCurrent)
      .map((doc) => doc.linkedId),
  ), [boot.documents])

  const hasContractGaps = useCallback((row: LegalContract) => {
    if (row.status === "archived" || row.status === "terminated") return false
    const hasMain = mainDocContractIds.has(row.id)
    if (!hasMain) return true
    const hasPricedLines = Boolean(row.lines?.some((line) => line.unitPrice !== null || line.totalAmount !== null))
    if (row.contractStructure === "framework") {
      return !hasPricedLines
    }
    return !hasCompleteCommercialTerms(row) && !hasPricedLines
  }, [mainDocContractIds])

  const isFrameworkUnquoted = useCallback((row: LegalContract) => {
    if (row.contractStructure !== "framework" || row.status === "archived" || row.status === "terminated") return false
    const hasPricedLines = Boolean(row.lines?.some((line) => line.unitPrice !== null || line.totalAmount !== null))
    return !hasPricedLines
  }, [])

  useEffect(() => {
    const validIds = new Set(scopedContracts.filter((c) => c.status !== "archived" && c.status !== "terminated").map((c) => c.id))
    setSelectedContractIds((current) => {
      if (current.size === 0) return current
      const next = new Set([...current].filter((id) => validIds.has(id)))
      return next.size === current.size ? current : next
    })
  }, [scopedContracts])

  const rows = useMemo(() => scopedContracts.filter((row) => {
    const matchesQuick =
      quickFilter === "all" ? true
      : quickFilter === "ungrouped" ? !row.dealId && row.status !== "archived" && row.status !== "terminated"
      : quickFilter === "draft" ? row.status === "draft"
      : quickFilter === "gaps" ? hasContractGaps(row)
      : quickFilter === "framework_unquoted" ? isFrameworkUnquoted(row)
      : quickFilter === "effective" ? row.status === "effective"
      : row.status === "archived"
    return matchesQuick
      && (!deferred || `${row.contractNumber} ${row.title ?? ""} ${row.folioCode ?? ""} ${row.dealId ? labelOfDeal(boot.deals, row.dealId) : ""} ${labelOfContractProducts(boot.products, row, boot.deals)} ${contractPartyName(boot, row)} ${contractOwnEntityName(boot, row)}`.toLowerCase().includes(deferred))
      && (status === "all" || row.status === status)
      && (direction === "all" || row.direction === direction)
      && (projectFilter === "all" || row.dealId === projectFilter)
  }), [boot, deferred, direction, hasContractGaps, isFrameworkUnquoted, projectFilter, quickFilter, scopedContracts, status])

  const groups = useMemo<ContractLedgerGroup[]>(() => {
    if (groupBy === "none") return []
    const dealsById = new Map(boot.deals.map((d) => [d.id, d]))
    const partiesById = new Map(boot.parties.map((party) => [party.id, party]))
    const grouped = new Map<string, ContractLedgerGroup>()
    for (const contract of rows) {
      const rowDeal = contract.dealId ? dealsById.get(contract.dealId) : undefined
      if (groupBy === "product") {
        const productIds = contract.productIds?.length ? contract.productIds : rowDeal?.productId ? [rowDeal.productId] : []
        const identities = productIds.length
          ? productIds.map((productId) => ({ key: productId, label: labelOfProduct(boot.products, productId) ?? "产品已不可见" }))
          : [{ key: "unbound", label: "未绑定产品" }]
        for (const identity of identities) {
          const key = `product:${identity.key}`
          const current = grouped.get(key)
          if (current) current.rows.push(contract)
          else grouped.set(key, { key, label: identity.label, rows: [contract] })
        }
        continue
      }
      const party = contract.partyId ? partiesById.get(contract.partyId) : undefined
      const identity = groupBy === "customer" && contract.direction === "sale"
        ? party?.customerGroupId
          ? { key: party.customerGroupId, label: party.customerGroupName ?? "集团资料不可见" }
          : { key: "sale-without-group", label: "主体未关联集团" }
        : groupBy === "customer"
          ? { key: rowDeal?.customerGroupId ?? rowDeal?.customerPartyId ?? "unbound", label: rowDeal?.customerGroupName ?? rowDeal?.customerName ?? "未绑定客户" }
          : { key: contract.ownEntityId ?? "unbound", label: labelOfOwnEntity(boot.ownEntities, contract.ownEntityId) }
      const key = `${groupBy}:${identity.key}`
      const current = grouped.get(key)
      if (current) current.rows.push(contract)
      else grouped.set(key, { key, label: identity.label, rows: [contract] })
    }
    return [...grouped.values()].sort((left, right) => left.label.localeCompare(right.label, "zh-CN"))
  }, [boot.deals, boot.ownEntities, boot.parties, boot.products, groupBy, rows])

  const ledgerEntries = useMemo<ContractLedgerEntry[]>(() => groupBy === "none"
    ? rows.map((contract) => ({ kind: "contract" as const, key: contract.id, contract }))
    : groups.flatMap((group) => [
      { kind: "group" as const, group },
      ...(collapsedGroups.has(group.key) ? [] : group.rows.map((contract) => ({ kind: "contract" as const, key: `${group.key}:${contract.id}`, contract }))),
    ]), [collapsedGroups, groupBy, groups, rows])

  const quickFilterCounts = useMemo(() => ({
    all: scopedContracts.length,
    ungrouped: scopedContracts.filter((row) => !row.dealId && row.status !== "archived" && row.status !== "terminated").length,
    draft: scopedContracts.filter((row) => row.status === "draft").length,
    gaps: scopedContracts.filter((row) => hasContractGaps(row)).length,
    framework_unquoted: scopedContracts.filter((row) => isFrameworkUnquoted(row)).length,
    effective: scopedContracts.filter((row) => row.status === "effective").length,
    archived: scopedContracts.filter((row) => row.status === "archived").length,
  }), [hasContractGaps, isFrameworkUnquoted, scopedContracts])

  const toggleGroup = (key: string) => setCollapsedGroups((current) => {
    const next = new Set(current)
    if (next.has(key)) next.delete(key)
    else next.add(key)
    return next
  })

  const canBatchGroup = !deal && (boot.capabilities.createDeals || boot.capabilities.manageContracts)
  const selectableVisibleRows = useMemo(
    () => rows.filter((row) => row.status !== "archived" && row.status !== "terminated"),
    [rows],
  )
  const allVisibleSelected = selectableVisibleRows.length > 0
    && selectableVisibleRows.every((row) => selectedContractIds.has(row.id))
  const selectedContractsList = useMemo(
    () => scopedContracts.filter((row) => selectedContractIds.has(row.id)),
    [scopedContracts, selectedContractIds],
  )
  const selectedPurchaseCount = selectedContractsList.filter((row) => row.direction === "purchase").length
  const selectedSaleCount = selectedContractsList.filter((row) => row.direction === "sale").length
  const activeDeals = useMemo(() => boot.deals.filter((d) => d.status === "active"), [boot.deals])

  const toggleContractSelection = (contractId: string) => {
    setSelectedContractIds((current) => {
      const next = new Set(current)
      if (next.has(contractId)) next.delete(contractId)
      else next.add(contractId)
      return next
    })
  }

  const toggleAllVisibleSelection = () => {
    setSelectedContractIds((current) => {
      const next = new Set(current)
      if (allVisibleSelected) {
        for (const row of selectableVisibleRows) next.delete(row.id)
      } else {
        for (const row of selectableVisibleRows) next.add(row.id)
      }
      return next
    })
  }

  const openCreateGroupFromSelection = () => {
    const ids = [...selectedContractIds]
    if (!ids.length) return
    setSelectedContractIds(new Set())
    setBatchTargetDealId("")
    onOpen({ kind: "deal", initialContractIds: ids })
  }

  const moveSelectedToDeal = async () => {
    const ids = [...selectedContractIds]
    const targetDeal = activeDeals.find((d) => d.id === batchTargetDealId)
    if (!ids.length || !targetDeal) return
    setBatchMoving(true)
    try {
      let movedCount = 0
      for (const id of ids) {
        await richerApi.assignLegalContractDeal(id, targetDeal.id)
        movedCount += 1
      }
      notify(`已将 ${movedCount} 份合同移入「${dealProjectName(targetDeal)}」`, "success")
      setSelectedContractIds(new Set())
      setBatchTargetDealId("")
      onReload()
    } catch (cause) {
      notify(errorMessage(cause), "error")
      onReload()
    } finally {
      setBatchMoving(false)
    }
  }

  const canOpenActions = boot.capabilities.manageContracts || boot.capabilities.uploadDocuments || boot.capabilities.settle
  const closeActionMenu = useCallback((restoreFocus = true) => {
    if (!restoreFocus) actionMenuAnchorRef.current = null
    setActionMenu(null)
  }, [])
  const openActionMenu = (contract: LegalContract, anchor: HTMLElement, event?: ReactMouseEvent<HTMLElement>, initialFocus = false) => {
    if (!canOpenActions) return
    if (actionMenu?.contract.id === contract.id) { closeActionMenu(); return }
    const rect = anchor.getBoundingClientRect()
    const pointerX = event && event.clientX > 0 ? event.clientX : rect.left
    const pointerY = event && event.clientY > 0 ? event.clientY : rect.bottom
    actionMenuAnchorRef.current = anchor
    setActionMenu({ contract, point: { x: pointerX, y: pointerY }, initialFocus })
  }
  const activateContract = async (contract: LegalContract) => {
    closeActionMenu(false)
    const confirmed = await confirm({
      title: "确认完成合同录入",
      message: `确定合同“${contract.contractNumber}”已经核对完成吗？`,
      impact: ["完成后合同进入正式台账。", "主件和商业条款不完整时不会完成。"],
      confirmLabel: "确认完成录入",
    })
    if (!confirmed) return
    try { await richerApi.activateLegalContract(contract.id); notify("合同录入已完成", "success"); onReload() } catch (cause) { notify(errorMessage(cause), "error") }
  }
  const deleteContract = (contract: LegalContract) => { closeActionMenu(false); openDelete({ kind: "contracts", id: contract.id, name: contract.contractNumber }) }
  const archiveContract = async (contract: LegalContract) => {
    closeActionMenu(false)
    const confirmed = await confirm({ title: "确认归档合同", message: `确定归档合同“${contract.contractNumber}”吗？`, impact: ["合同、修订、报价行和附件历史会完整保留。", "归档后合同只读，需要时可恢复归档。"], confirmLabel: "确认归档" })
    if (!confirmed) return
    try { await richerApi.deactivateLegalContract(contract.id); notify("合同已归档", "success"); onReload() } catch (cause) { notify(errorMessage(cause), "error") }
  }
  const restoreContract = async (contract: LegalContract) => {
    closeActionMenu(false)
    const confirmed = await confirm({ title: "确认恢复归档合同", message: `确定恢复合同“${contract.contractNumber}”吗？`, impact: ["合同将重新进入有效台账。", "恢复不会改写既有修订或附件。"], confirmLabel: "确认恢复" })
    if (!confirmed) return
    try { await richerApi.activateLegalContract(contract.id); notify("合同已恢复", "success"); onReload() } catch (cause) { notify(errorMessage(cause), "error") }
  }

  const actionMenuContract = actionMenu?.contract ?? null
  const actionMenuEntryStatus = actionMenuContract?.entryStatus ?? (actionMenuContract?.status === "draft" ? "draft" : "completed")
  const actionMenuDeal = actionMenuContract ? boot.deals.find((d) => d.id === actionMenuContract.dealId) : undefined
  const lifecycleLocked = Boolean(actionMenuDeal && actionMenuDeal.status !== "active")
  const actionMenuCanDelete = actionMenuContract ? ["draft", "effective", "archived"].includes(actionMenuContract.status) : false
  const actionMenuMainDocument = actionMenuContract ? boot.documents.find((item) => item.linkedType === "legal_contract" && item.linkedId === actionMenuContract.id && item.documentKind === "main_contract" && item.isCurrent) : undefined

  const menu = (
    <FloatingPopover
      anchorPoint={actionMenu?.point ?? { x: 0, y: 0 }}
      className="richer-contract-row-menu"
      contentRef={actionMenuRef}
      exclusiveGroup="richer-row-actions"
      id="richer-contract-row-menu"
      initialFocus={Boolean(actionMenu?.initialFocus)}
      label={actionMenuContract ? `合同 ${actionMenuContract.contractNumber} 操作` : "合同操作"}
      mobileSheet
      open={Boolean(actionMenuContract)}
      returnFocusRef={actionMenuAnchorRef}
      role="menu"
      width={380}
      onClose={closeActionMenu}
    >
      {actionMenuContract ? (
        <>
          <div className="richer-contract-row-menu__header">
            <strong>合同操作</strong>
            <span>{contractDirectionLabel(actionMenuContract)}，{CONTRACT_STATUS_LABELS[actionMenuContract.status]}</span>
          </div>
          <div className="richer-contract-row-menu__actions">
            <Button role="menuitem" variant="secondary" onClick={() => { closeActionMenu(false); onOpen({ kind: "contractDetails", contract: actionMenuContract }) }}>查看合同详情</Button>
            {!lifecycleLocked && boot.capabilities.manageContracts && actionMenuContract.status !== "archived" && actionMenuContract.status !== "terminated" ? (
              <Button role="menuitem" variant="secondary" onClick={() => { const contract = actionMenuContract; closeActionMenu(false); onOpen({ kind: "contractGroupAssign", contract }) }}>归组 / 调整合同组</Button>
            ) : null}
            {!lifecycleLocked && boot.capabilities.manageContracts && actionMenuContract.status !== "archived" && actionMenuContract.status !== "terminated" ? (
              <Button role="menuitem" variant="secondary" onClick={() => { const contract = actionMenuContract; closeActionMenu(false); onOpen({ kind: "otherCost", contract }) }}>记一笔合同费用</Button>
            ) : null}
            {!lifecycleLocked && boot.capabilities.manageContracts && actionMenuContract.status !== "archived" && actionMenuContract.status !== "terminated" ? (
              <Button role="menuitem" variant="secondary" onClick={() => { const contract = actionMenuContract; closeActionMenu(false); onOpen({ kind: "contractLines", contract }) }}>录报价 / 调价</Button>
            ) : null}
            {!lifecycleLocked && boot.capabilities.manageContracts && actionMenuContract.status !== "archived" && actionMenuContract.status !== "terminated" ? (
              <Button role="menuitem" variant="secondary" onClick={() => { const contract = actionMenuContract; closeActionMenu(false); onOpen({ kind: "contractRevision", contract }) }}>{actionMenuEntryStatus === "draft" ? "编辑合同草稿" : "编辑正式合同"}</Button>
            ) : null}
            {!lifecycleLocked && boot.capabilities.uploadDocuments && (!actionMenuMainDocument || boot.capabilities.manageContracts) && actionMenuContract.status !== "archived" && actionMenuContract.status !== "terminated" ? (
              <Button role="menuitem" variant="secondary" onClick={() => { const contract = actionMenuContract; const document = actionMenuMainDocument; closeActionMenu(false); onOpen(document ? { kind: "contractRevision", contract, document } : { kind: "contractFile", contract }) }}>{actionMenuMainDocument ? "更新正式合同文件" : "上传正式合同文件"}</Button>
            ) : null}
            {!lifecycleLocked && boot.capabilities.uploadDocuments ? (
              <Button role="menuitem" variant="secondary" onClick={() => { const contract = actionMenuContract; closeActionMenu(false); onOpen({ kind: "document", contract }) }}>上传订单、对账单及其他附件</Button>
            ) : null}
            {!lifecycleLocked && boot.capabilities.settle && actionMenuEntryStatus === "completed" && (actionMenuContract.legalEvents ?? []).length === 0 ? (
              <Button role="menuitem" variant="secondary" onClick={() => { const contract = actionMenuContract; closeActionMenu(false); onOpen({ kind: "legalEvent", contract }) }}>登记终止 / 解约</Button>
            ) : null}
          </div>
          <div className="richer-contract-row-menu__lifecycle">
            <strong>合同状态</strong>
            {lifecycleLocked ? <p>所属归组已归档，合同只读。</p> : actionMenuContract.status === "terminated" ? <p>终止或解约合同属于法律历史，不能删除。</p> : actionMenuEntryStatus === "draft" ? <p>草稿可直接编辑；没有财务证据时可以删除。</p> : <p>正式合同可归档并保留历史；没有财务证据时也可永久删除。</p>}
            {!lifecycleLocked && !boot.capabilities.settle && actionMenuEntryStatus === "draft" ? <p>完成合同录入由财务或管理员操作。</p> : null}
            <div>
              {!lifecycleLocked && boot.capabilities.settle && actionMenuEntryStatus === "draft" ? <Button role="menuitem" variant="primary" onClick={() => void activateContract(actionMenuContract)}>完成合同录入</Button> : null}
              {!lifecycleLocked && boot.capabilities.settle && actionMenuContract.status === "effective" ? <Button icon={<Archive size={15} />} role="menuitem" variant="secondary" onClick={() => void archiveContract(actionMenuContract)}>归档合同</Button> : null}
              {!lifecycleLocked && boot.capabilities.settle && actionMenuContract.status === "archived" ? <Button icon={<RefreshCw size={15} />} role="menuitem" variant="secondary" onClick={() => void restoreContract(actionMenuContract)}>恢复归档合同</Button> : null}
              {!lifecycleLocked && actionMenuCanDelete && boot.capabilities.manageContracts ? <Button icon={<Trash2 size={15} />} role="menuitem" variant="danger" onClick={() => void deleteContract(actionMenuContract)}>删除合同</Button> : null}
            </div>
          </div>
        </>
      ) : null}
    </FloatingPopover>
  )

  const canCreateContractInDeal = Boolean(deal && deal.status === "active" && boot.capabilities.manageContracts)
  const colSpan = (canBatchGroup ? 1 : 0) + (deal ? 8 : 9)
  const contractColumns = useMemo<DataTableColumnSpec[]>(() => [
    ...(canBatchGroup ? [{ key: "select", width: "compact-control" as const, minWidth: 44 }] : []),
    { key: "title", width: "wide-content" as const, minWidth: "13rem" },
    ...(!deal ? [{ key: "deal", width: "content" as const, minWidth: "10.5rem" }] : []),
    { key: "parties", width: "wide-content" as const, minWidth: "13rem" },
    { key: "direction", width: "status" as const, minWidth: "7.5rem" },
    { key: "products", width: "wide-content" as const, minWidth: "12rem" },
    { key: "progress", width: "content" as const, minWidth: "10rem" },
    { key: "period", width: "date" as const, minWidth: "11rem" },
    { key: "status", width: "status" as const, minWidth: "8rem" },
    { key: "docs", width: "actions" as const, minWidth: "10rem" },
  ], [canBatchGroup, deal])
  const frozenCheckStyle = { "--trada-frozen-offset": "0px" } as CSSProperties
  const frozenTitleStyle = { "--trada-frozen-offset": "44px" } as CSSProperties

  return (
    <Stack>
      <Panel
        title={deal ? "当前归组合同" : "合同列表"}
        actions={deal ? (
          <PageActions>
            {canCreateContractInDeal ? (
              <Button icon={<Plus size={15} />} variant="primary" onClick={() => onOpen({ kind: "legalContract", deal })}>
                新增合同
              </Button>
            ) : null}
            {onNavigateToGlobalLedger ? (
              <Button onClick={onNavigateToGlobalLedger}>跨归组查询全部合同</Button>
            ) : null}
          </PageActions>
        ) : undefined}
      >
        {!deal ? (
          <div className="richer-dimension-tabs" role="tablist" aria-label="合同快捷筛选" style={{ marginBottom: 12 }}>
            {([
              ["all", `全部（${quickFilterCounts.all}）`],
              ["ungrouped", `未归组（${quickFilterCounts.ungrouped}）`],
              ["draft", `待核对（${quickFilterCounts.draft}）`],
              ["gaps", `有缺口（${quickFilterCounts.gaps}）`],
              ["framework_unquoted", `框架待补报价（${quickFilterCounts.framework_unquoted}）`],
              ["effective", `已生效（${quickFilterCounts.effective}）`],
              ["archived", `已归档（${quickFilterCounts.archived}）`],
            ] as const).map(([key, label]) => (
              <button
                key={key}
                type="button"
                role="tab"
                aria-selected={quickFilter === key}
                className={quickFilter === key ? "richer-dimension-tab is-active" : "richer-dimension-tab"}
                onClick={() => setQuickFilter(key)}
              >
                {label}
              </button>
            ))}
          </div>
        ) : null}

        {canBatchGroup && selectedContractIds.size > 0 ? (
          <div className="richer-batch-bar" role="region" aria-label="批量合同归组操作">
            <div className="richer-batch-bar__summary">
              <strong>已选 {selectedContractIds.size} 份合同</strong>
              <span>采购 {selectedPurchaseCount} 份 · 销售 {selectedSaleCount} 份</span>
            </div>
            <div className="richer-batch-bar__actions">
              {boot.capabilities.createDeals ? (
                <Button icon={<FolderPlus size={15} />} variant="primary" onClick={openCreateGroupFromSelection}>
                  新建合同归组
                </Button>
              ) : null}
              {boot.capabilities.manageContracts && activeDeals.length > 0 ? (
                <div className="richer-batch-bar__move">
                  <ChoiceSelectControl
                    label="移入已有归组"
                    allLabel="选择已有归组"
                    options={activeDeals.map((d) => ({
                      value: d.id,
                      label: `${dealBusinessPath(boot, d)}${d.tradeType ? ` · ${d.tradeType}` : ""}（${d.code}）`,
                    }))}
                    selectedValues={batchTargetDealId ? [batchTargetDealId] : []}
                    onSelectedValuesChange={(values) => setBatchTargetDealId(values[0] ?? "")}
                    sortOptions={false}
                  />
                  <Button
                    disabled={!batchTargetDealId || batchMoving}
                    loading={batchMoving}
                    onClick={() => void moveSelectedToDeal()}
                  >
                    确认移入
                  </Button>
                </div>
              ) : null}
              <TextAction onClick={() => { setSelectedContractIds(new Set()); setBatchTargetDealId("") }}>
                取消选择
              </TextAction>
            </div>
          </div>
        ) : null}

        <TableToolbar
          label="筛选合同"
          summary={`${rows.length} 份合同`}
          onReset={query || status !== "all" || quickFilter !== "all" || direction !== "all" || projectFilter !== "all" ? () => { setQuery(""); setStatus("all"); setQuickFilter("all"); setDirection("all"); setProjectFilter("all") } : undefined}
        >
          {!deal ? <SearchField ariaLabel="搜索合同" placeholder="搜索合同号、Folio 编号、合同归组或相对方" value={query} onValueChange={setQuery} /> : null}
          {!deal ? <ChoiceSelectControl label="分组方式" options={CONTRACT_GROUP_OPTIONS} selectedValues={[groupBy]} onSelectedValuesChange={(values) => setGroupBy((values[0] as ContractGroupBy) ?? "none")} sortOptions={false} /> : null}
          {deal ? (
            <>
              <ChoiceSelectControl
                label="状态"
                options={[
                  { value: "all", label: "全部状态" },
                  { value: "draft", label: "待核对" },
                  { value: "effective", label: "已生效" },
                  { value: "terminated", label: "已终止" },
                  { value: "expired", label: "已到期" },
                  { value: "archived", label: "已归档" },
                ]}
                selectedValues={[status]}
                onSelectedValuesChange={(values) => setStatus(values[0] ?? "all")}
                sortOptions={false}
              />
              <ChoiceSelectControl
                label="类型"
                options={[
                  { value: "all", label: "全部类型" },
                  { value: "purchase", label: "采购合同" },
                  { value: "sale", label: "销售合同" },
                  { value: "other", label: "其他协议" },
                ]}
                selectedValues={[direction]}
                onSelectedValuesChange={(values) => setDirection(values[0] ?? "all")}
                sortOptions={false}
              />
            </>
          ) : null}
        </TableToolbar>

        <Table
          className={canBatchGroup ? "richer-contract-table richer-contract-table--with-check" : "richer-contract-table"}
          columns={contractColumns}
          label={deal ? "当前归组合同" : "合同管理"}
          stickyFirstColumn={!canBatchGroup}
        >
          <thead>
            <tr>
              {canBatchGroup ? (
                <th className="richer-table-check-col trada-data-table__cell--frozen" data-frozen="true" style={frozenCheckStyle}>
                  <Checkbox
                    ariaLabel="全选当前列表合同"
                    checked={allVisibleSelected}
                    disabled={selectableVisibleRows.length === 0}
                    size="compact"
                    onCheckedChange={() => toggleAllVisibleSelection()}
                  />
                </th>
              ) : null}
              <th
                className={canBatchGroup ? "trada-data-table__cell--frozen trada-data-table__cell--frozen-edge" : undefined}
                data-frozen={canBatchGroup ? "true" : undefined}
                data-frozen-edge={canBatchGroup ? "true" : undefined}
                style={canBatchGroup ? frozenTitleStyle : undefined}
              >
                合同名称 / 编号
              </th>
              {!deal ? (
                <th>
                  <TableFilterHeader
                    active={projectFilter !== "all"}
                    filter={
                      <TableFilterOptions
                        allLabel="全部合同归组"
                        label="合同归组"
                        options={dealProjectFilterOptions(boot)}
                        sortOptions={false}
                        value={projectFilter === "all" ? "" : projectFilter}
                        onChange={(value) => setProjectFilter(value || "all")}
                      />
                    }
                    label="所属合同归组"
                  />
                </th>
              ) : null}
              <th>签约双方</th>
              <th>
                <TableFilterHeader
                  active={direction !== "all"}
                  filter={
                    <TableFilterOptions
                      allLabel="全部类型"
                      label="类型"
                      options={[
                        { value: "purchase", label: "采购合同" },
                        { value: "sale", label: "销售合同" },
                        { value: "other", label: "其他协议" },
                      ]}
                      sortOptions={false}
                      value={direction === "all" ? "" : direction}
                      onChange={(value) => setDirection(value || "all")}
                    />
                  }
                  label="合同类型"
                />
              </th>
              <th>产品与报价</th>
              <th>履约进度</th>
              <th>履行区间</th>
              <th>
                <TableFilterHeader
                  active={status !== "all"}
                  filter={
                    <TableFilterOptions
                      allLabel="全部状态"
                      label="状态"
                      options={[
                        { value: "draft", label: "待核对" },
                        { value: "effective", label: "已生效" },
                        { value: "terminated", label: "已终止" },
                        { value: "expired", label: "已到期" },
                        { value: "archived", label: "已归档" },
                      ]}
                      sortOptions={false}
                      value={status === "all" ? "" : status}
                      onChange={(value) => setStatus(value || "all")}
                    />
                  }
                  filterAriaLabel={status !== "all" ? "状态筛选，已筛选" : "状态筛选"}
                  label="合同状态"
                />
              </th>
              <th>资料与修订</th>
            </tr>
          </thead>
          <tbody>
            {rows.length === 0 ? (
              <TableEmptyState
                colSpan={colSpan}
                title={scopedContracts.length ? "没有匹配的合同" : deal ? "当前归组暂无合同" : "暂无合同"}
                message={scopedContracts.length ? "调整筛选条件。" : deal ? "点击右上角「新增合同」，或在「合同管理」勾选合同批量移入本归组。" : "请前往 Pacta 或 Folio 录入采购/销售合同，保存后将自动同步至此。"}
              />
            ) : ledgerEntries.map((entry) => {
              if (entry.kind === "group") {
                const collapsed = collapsedGroups.has(entry.group.key)
                return (
                  <tr className="richer-contract-group-row" key={entry.group.key}>
                    <td colSpan={colSpan}>
                      <button
                        aria-expanded={!collapsed}
                        aria-label={`${collapsed ? "展开" : "收起"}${entry.group.label}分组`}
                        type="button"
                        onClick={() => toggleGroup(entry.group.key)}
                      >
                        {collapsed ? <ChevronRight size={16} /> : <ChevronDown size={16} />}
                        <strong>{entry.group.label}</strong>
                        <span>{entry.group.rows.length} 份合同</span>
                      </button>
                    </td>
                  </tr>
                )
              }
              const row = entry.contract
              const documents = boot.documents.filter((item) => item.linkedType === "legal_contract" && item.linkedId === row.id)
              const currentMain = documents.find((item) => item.documentKind === "main_contract" && item.isCurrent)
              const completeCommercialTerms = hasCompleteCommercialTerms(row)
              const hasPricedLines = Boolean(row.lines?.some((line) => line.unitPrice !== null || line.totalAmount !== null))
              const contractNature = contractDocumentNatureLabel(row)
              const selectable = row.status !== "archived" && row.status !== "terminated"
              const isSelected = selectedContractIds.has(row.id)
              const missingParty = !row.partyId || !row.ownEntityId
              const readiness = row.status === "archived" || row.status === "terminated" || row.status === "expired"
                ? null
                : !currentMain
                  ? { label: "缺合同原件", tone: "critical" as const }
                  : missingParty
                    ? { label: "待补签约主体", tone: "warning" as const }
                    : row.contractStructure === "framework" && !hasPricedLines
                      ? { label: "待补报价行", tone: "warning" as const }
                      : !completeCommercialTerms && !hasPricedLines
                        ? { label: "待补商业条款", tone: "warning" as const }
                        : row.status === "draft"
                          ? { label: "待财务核对", tone: "warning" as const }
                          : null
              const unboundDocuments = documents.filter((document) => !document.contractRevisionId)
              const rowStatusTone = row.status === "effective" ? "positive" : row.status === "draft" ? "warning" : "neutral"
              const displayTitle = row.title?.trim() || row.contractNumber
              const hasDistinctTitle = Boolean(row.title?.trim() && row.title.trim() !== row.contractNumber)
              const showDistinctFolioCode = Boolean(row.folioCode && row.folioCode !== row.contractNumber)
              const ownName = contractOwnEntityName(boot, row)
              const partyName = contractPartyName(boot, row)
              const productSummary = labelOfContractProducts(boot.products, row, boot.deals)
              const periodStart = row.executionStartDate || row.effectiveDate
              const periodEnd = row.executionEndDate || row.expiryDate
              return (
                <tr
                  aria-controls={actionMenu?.contract.id === row.id ? "richer-contract-row-menu" : undefined}
                  aria-expanded={canOpenActions ? actionMenu?.contract.id === row.id : undefined}
                  aria-haspopup={canOpenActions ? "menu" : undefined}
                  aria-label={canOpenActions ? `打开合同 ${row.contractNumber} 操作` : undefined}
                  className={`richer-contract-ledger-row${isSelected ? " is-selected" : ""}`}
                  data-actionable={canOpenActions ? true : undefined}
                  data-menu-open={actionMenu?.contract.id === row.id ? true : undefined}
                  key={entry.key}
                  onClick={canOpenActions ? (event) => {
                    if ((event.target as HTMLElement).closest("button, a, input, summary, details, label")) return
                    if (window.getSelection()?.toString().trim()) return
                    openActionMenu(row, event.currentTarget, event)
                  } : undefined}
                  onKeyDown={canOpenActions ? (event) => {
                    if (event.target !== event.currentTarget || (event.key !== "Enter" && event.key !== " ")) return
                    event.preventDefault()
                    openActionMenu(row, event.currentTarget, undefined, true)
                  } : undefined}
                  tabIndex={canOpenActions ? 0 : undefined}
                >
                  {canBatchGroup ? (
                    <td
                      className="richer-table-check-col trada-data-table__cell--frozen"
                      data-frozen="true"
                      style={frozenCheckStyle}
                      onClick={(event) => event.stopPropagation()}
                    >
                      <Checkbox
                        ariaLabel={`勾选合同 ${row.contractNumber}`}
                        checked={isSelected}
                        disabled={!selectable}
                        size="compact"
                        onCheckedChange={() => toggleContractSelection(row.id)}
                      />
                    </td>
                  ) : null}
                  <td
                    className={canBatchGroup ? "trada-data-table__cell--frozen trada-data-table__cell--frozen-edge" : undefined}
                    data-frozen={canBatchGroup ? "true" : undefined}
                    data-frozen-edge={canBatchGroup ? "true" : undefined}
                    style={canBatchGroup ? frozenTitleStyle : undefined}
                  >
                    <div className="richer-contract-title-cell">
                      <TextAction onClick={() => onOpen({ kind: "contractDetails", contract: row })}>
                        <strong>{displayTitle}</strong>
                      </TextAction>
                      {!hasDistinctTitle && row.contractNumber ? (
                        <CopyButton iconOnly label={`复制合同号 ${row.contractNumber}`} value={row.contractNumber} />
                      ) : null}
                    </div>
                    {(hasDistinctTitle || row.folioCode) ? (
                      <div className="richer-contract-code-line">
                        {hasDistinctTitle ? (
                          <>
                            <span className="richer-contract-code">{row.contractNumber}</span>
                            {row.contractNumber ? <CopyButton iconOnly label={`复制合同号 ${row.contractNumber}`} value={row.contractNumber} /> : null}
                          </>
                        ) : null}
                        {row.folioCode ? (
                          onOpenFolioContract ? (
                            <TextAction onClick={() => onOpenFolioContract({ recordId: row.folioContractId, code: row.folioCode })}>
                              {showDistinctFolioCode ? row.folioCode : "Folio"}
                            </TextAction>
                          ) : showDistinctFolioCode ? (
                            onNavigate ? (
                              <TextAction onClick={() => onNavigate("folioContracts")}>{row.folioCode}</TextAction>
                            ) : (
                              <span className="richer-cell-muted">{row.folioCode}</span>
                            )
                          ) : null
                        ) : null}
                      </div>
                    ) : null}
                  </td>
                  {!deal ? (
                    <td>
                      {(() => {
                        const rowDeal = row.dealId ? boot.deals.find((item) => item.id === row.dealId) : undefined
                        return rowDeal ? (
                          <div className="richer-contract-group-cell">
                            <TextAction onClick={() => onNavigateToBusinessDeal(rowDeal, "contracts", { locateInTree: true, highlightContractId: row.id, fromView: "globalLedger" })}>
                              <strong>{dealProjectName(rowDeal)}</strong>
                            </TextAction>
                            {rowDeal.customerGroupName && !dealProjectName(rowDeal).includes(rowDeal.customerGroupName) ? (
                              <span className="richer-cell-muted">{rowDeal.customerGroupName}</span>
                            ) : null}
                          </div>
                        ) : row.dealId ? (
                          labelOfDeal(boot.deals, row.dealId)
                        ) : (
                          <Status tone="warning">未归组</Status>
                        )
                      })()}
                    </td>
                  ) : null}
                  <td>
                    <div className="richer-contract-parties-cell">
                      <div>
                        <span className="richer-cell-muted">我方：</span>
                        <span className={row.ownEntityId ? undefined : "richer-cell-muted"}>{ownName}</span>
                      </div>
                      <div>
                        <span className="richer-cell-muted">对方：</span>
                        <span className={row.partyId ? undefined : "richer-cell-muted"}>{partyName}</span>
                      </div>
                    </div>
                  </td>
                  <td>
                    <div className="richer-contract-kind-cell">
                      <span>{contractDirectionLabel(row)}</span>
                      <Status tone={row.contractStructure === "framework" ? "warning" : "neutral"}>{contractNature}</Status>
                    </div>
                  </td>
                  <td>
                    {productSummary !== "未关联产品" ? (
                      <div className="richer-contract-products-summary">{productSummary}</div>
                    ) : null}
                    {row.lines?.length ? (
                      <div className="richer-cell-muted">
                        {row.lines.slice(0, 2).map((line) => `${labelOfProduct(boot.products, line.productId) ?? "产品"} ${line.unitPrice ? formatAmount(line.unitPrice, row.currency ?? "CNY") : line.totalAmount ? formatAmount(line.totalAmount, row.currency ?? "CNY") : "待报价"}`).join("；")}
                        {row.lines.length > 2 ? ` 等 ${row.lines.length} 项` : ""}
                      </div>
                    ) : row.quantity ? (
                      <>
                        <div>
                          {row.pricingMode === "total_amount"
                            ? `${formatQuantity(row.quantity)} ${row.quantityUnit ?? ""}，总价 ${formatAmount(row.totalAmount, row.currency ?? "CNY")}`
                            : `${formatQuantity(row.quantity)} ${row.quantityUnit ?? ""} × ${formatAmount(row.unitPrice, row.currency ?? "CNY")}`}
                        </div>
                        <div className="richer-cell-muted">
                          税率 {row.taxRate ? `${row.taxRate}%` : "—"} · 账期 {row.paymentDays ?? "—"} 天 · {row.priceBasis === "delivered" ? "到货价" : row.priceBasis === "ex_works" ? "出厂价" : "—"}
                        </div>
                      </>
                    ) : row.totalAmount ? (
                      <div>总额 {formatAmount(row.totalAmount, row.currency ?? "CNY")}</div>
                    ) : (
                      <span className="richer-cell-muted">待补报价</span>
                    )}
                  </td>
                  <td>
                    {(() => {
                      const prog = row.fulfillmentProgress
                      if (!prog) return <span className="richer-cell-muted">—</span>
                      const unit = prog.agreedUnit ?? "箱"
                      if (prog.isFrameworkUnlimited || prog.agreedTotal === null) {
                        const activeTotal = row.direction === "purchase" ? prog.pickedUpTotal : prog.receivedTotal
                        return (
                          <div className="richer-progress-cell">
                            <span>框架 · 累计 {formatQuantity(String(activeTotal))} {unit}</span>
                            {(prog.inTransitTotal > 0 || prog.orderedPendingPickupTotal > 0) ? (
                              <span className="richer-cell-muted">在途 {formatQuantity(String(prog.inTransitTotal))} · 待提 {formatQuantity(String(prog.orderedPendingPickupTotal))}</span>
                            ) : null}
                          </div>
                        )
                      }
                      const pct = Math.min(100, Math.max(0, prog.completionRate ?? 0))
                      const fillClass = prog.isOverDispatched
                        ? "richer-progress-bar__fill is-over"
                        : pct >= 100
                          ? "richer-progress-bar__fill is-complete"
                          : "richer-progress-bar__fill"
                      return (
                        <div className="richer-progress-cell">
                          <div className="richer-progress-bar" aria-label={`履约进度 ${prog.completionRate ?? 0}%`}>
                            <div className={fillClass} style={{ width: `${pct}%` }} />
                          </div>
                          <div>
                            {prog.isOverDispatched ? (
                              <Status tone="critical">超发 {formatQuantity(String(Math.abs(prog.remainingTotal ?? 0)))} {unit}</Status>
                            ) : (
                              <span>
                                实收 {formatQuantity(String(prog.receivedTotal))} / 约定 {formatQuantity(String(prog.agreedTotal))} {unit}
                              </span>
                            )}
                          </div>
                          {(prog.inTransitTotal > 0 || prog.orderedPendingPickupTotal > 0) ? (
                            <span className="richer-cell-muted">
                              在途 {formatQuantity(String(prog.inTransitTotal))} · 待提 {formatQuantity(String(prog.orderedPendingPickupTotal))}
                            </span>
                          ) : null}
                        </div>
                      )
                    })()}
                  </td>
                  <td>{periodStart || periodEnd ? `${periodStart || "—"} ~ ${periodEnd || "—"}` : <span className="richer-cell-muted">—</span>}</td>
                  <td>
                    <div className="richer-contract-status-cell">
                      <Status tone={rowStatusTone}>{CONTRACT_STATUS_LABELS[row.status]}</Status>
                      {readiness ? <Status tone={readiness.tone}>{readiness.label}</Status> : null}
                      {row.scheduledLegalEvent ? <span className="richer-cell-muted">{row.scheduledLegalEvent.lastExecutableDate} 后停止</span> : null}
                    </div>
                  </td>
                  <td>
                    <details>
                      <summary>资料链，合同 v{row.currentRevision}，{documents.length} 份资料</summary>
                      <ol className="richer-evidence-list richer-contract-evidence-chain">
                        {row.revisions.map((revision) => {
                          const revisionDocuments = documents.filter((document) => document.contractRevisionId === revision.id)
                          return (
                            <li key={revision.id}>
                              <strong>v{revision.revisionNumber}，{revision.changeReason || "合同修订"}</strong>
                              <span>，{formatBusinessDate(revision.createdAt)}</span>
                              {revisionDocuments.length ? (
                                <ul>
                                  {revisionDocuments.map((document) => (
                                    <li key={document.id}>
                                      <button className="richer-link-button" type="button" onClick={() => void downloadDocument(document)}>
                                        {document.documentKind === "main_contract" ? "主件" : document.documentKind === "quotation" ? "报价单" : document.documentKind === "addendum" ? "补充协议" : document.documentKind === "order" ? "确认订单" : "附件"}，关联合同 v{revision.revisionNumber}，{document.fileName}{document.isCurrent ? "（当前）" : ""}
                                      </button>
                                    </li>
                                  ))}
                                </ul>
                              ) : (
                                <div className="richer-cell-muted">本修订暂无关联文件</div>
                              )}
                            </li>
                          )
                        })}
                        {unboundDocuments.length ? (
                          <li>
                            <strong>未绑定修订的历史资料</strong>
                            <ul>
                              {unboundDocuments.map((document) => (
                                <li key={document.id}>
                                  <button className="richer-link-button" type="button" onClick={() => void downloadDocument(document)}>
                                    {document.documentKind === "main_contract" ? "主件" : document.documentKind === "quotation" ? "报价单" : document.documentKind === "addendum" ? "补充协议" : document.documentKind === "order" ? "确认订单" : "附件"}，未绑定合同修订，{document.fileName}{document.isCurrent ? "（当前）" : ""}
                                  </button>
                                </li>
                              ))}
                            </ul>
                          </li>
                        ) : null}
                      </ol>
                    </details>
                    <div className="richer-cell-muted">更新于 {formatBusinessDate(row.updatedAt)}</div>
                  </td>
                </tr>
              )
            })}
          </tbody>
        </Table>
        {menu}
      </Panel>
      {confirmDialog}
    </Stack>
  )
}
