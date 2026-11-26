import { useEffect, useMemo, useRef, useState, type DragEvent } from "react"
import { ChevronDown, ChevronRight, FolderKanban, FolderOpen, GripVertical, Layers, Pencil, Plus, Unlink } from "lucide-react"
import { Button, TextAction } from "@trada/ui/controls"
import { EmptyState } from "@trada/ui/states"
import { richerApi, type Bootstrap, type LegalContract, type TradeDeal } from "../api"
import { Status } from "../components/WorkspacePrimitives"
import { notify } from "../toast"
import { type Selection } from "../workflowTypes"
import {
  contractDirectionLabel,
  dealProjectName,
  errorMessage,
  formatAmount,
  labelOfOwner,
  labelOfParty,
} from "../workspaceModel"

const CONTRACT_STATUS_LABELS: Record<LegalContract["status"], string> = {
  draft: "待核对",
  effective: "已生效",
  terminated: "已终止",
  expired: "已到期",
  archived: "已归档",
}

function directionShortLabel(contract: Pick<LegalContract, "direction" | "folioContractKind">) {
  if (contract.direction === "purchase") return "采"
  if (contract.direction === "sale") return "销"
  if (contract.folioContractKind === "transport") return "运"
  if (contract.folioContractKind === "tripartite") return "三"
  return "他"
}

export function DealTreeWorkspace({
  boot,
  deals,
  deferredQuery,
  highlightDealId,
  highlightContractId,
  contractAnalysisByDeal,
  onOpenProject,
  onOpen,
  onReload,
}: {
  boot: Bootstrap
  deals: TradeDeal[]
  deferredQuery: string
  highlightDealId: string
  highlightContractId: string
  contractAnalysisByDeal: Map<string, NonNullable<Bootstrap["reporting"]["contractAnalysis"]>["byDeal"]>
  onOpenProject: (deal: TradeDeal, tab?: "overview" | "contracts" | "costs") => void
  onOpen: (selection: Selection) => void
  onReload: () => void
}) {
  const [collapsedDealIds, setCollapsedDealIds] = useState<Set<string>>(() => new Set())
  const [draggingContractId, setDraggingContractId] = useState<string | null>(null)
  const [dragOverTarget, setDragOverTarget] = useState<string | null>(null)
  const [movingContractId, setMovingContractId] = useState<string | null>(null)
  const [mobilePane, setMobilePane] = useState<"tree" | "pool">("tree")
  const highlightedNodeRef = useRef<HTMLDivElement | null>(null)

  const canDragAssign = boot.capabilities.manageContracts

  useEffect(() => {
    if (!highlightDealId) return
    setCollapsedDealIds((current) => {
      if (!current.has(highlightDealId)) return current
      const next = new Set(current)
      next.delete(highlightDealId)
      return next
    })
    const node = highlightedNodeRef.current
    if (node && typeof node.scrollIntoView === "function") {
      node.scrollIntoView({ behavior: "smooth", block: "center" })
    }
  }, [highlightDealId])

  const contractsByDealId = useMemo(() => {
    const map = new Map<string, LegalContract[]>()
    for (const contract of boot.legalContracts) {
      if (!contract.dealId) continue
      const list = map.get(contract.dealId) ?? []
      list.push(contract)
      map.set(contract.dealId, list)
    }
    return map
  }, [boot.legalContracts])

  const ungroupedContracts = useMemo(() => {
    return boot.legalContracts.filter((contract) => {
      if (contract.dealId) return false
      if (contract.status === "archived" || contract.status === "terminated") return false
      if (!deferredQuery) return true
      const haystack = [
        contract.title ?? "",
        contract.contractNumber,
        contract.folioCode ?? "",
        contractDirectionLabel(contract),
        labelOfParty(boot.parties, contract.partyId),
      ].join(" ").toLowerCase()
      return haystack.includes(deferredQuery)
    })
  }, [boot.legalContracts, boot.parties, deferredQuery])

  const totalGroupedCount = useMemo(
    () => deals.reduce((sum, deal) => sum + (contractsByDealId.get(deal.id)?.length ?? 0), 0),
    [contractsByDealId, deals],
  )
  const totalPurchaseInDeals = useMemo(
    () => deals.reduce((sum, deal) => sum + (contractsByDealId.get(deal.id)?.filter((c) => c.direction === "purchase").length ?? 0), 0),
    [contractsByDealId, deals],
  )
  const totalSaleInDeals = useMemo(
    () => deals.reduce((sum, deal) => sum + (contractsByDealId.get(deal.id)?.filter((c) => c.direction === "sale").length ?? 0), 0),
    [contractsByDealId, deals],
  )

  const toggleDeal = (dealId: string) => {
    setCollapsedDealIds((current) => {
      const next = new Set(current)
      if (next.has(dealId)) next.delete(dealId)
      else next.add(dealId)
      return next
    })
  }

  const allCollapsed = deals.length > 0 && deals.every((deal) => collapsedDealIds.has(deal.id))
  const toggleAllDeals = () => {
    if (allCollapsed) setCollapsedDealIds(new Set())
    else setCollapsedDealIds(new Set(deals.map((deal) => deal.id)))
  }

  const moveContractToDeal = async (contractId: string, targetDealId: string | null) => {
    const contract = boot.legalContracts.find((c) => c.id === contractId)
    if (!contract) return
    if ((contract.dealId ?? null) === targetDealId) return
    if (contract.status === "archived" || contract.status === "terminated") {
      notify("已归档或终止的合同不能调整归组", "error")
      return
    }
    setMovingContractId(contractId)
    try {
      await richerApi.assignLegalContractDeal(contractId, targetDealId)
      const targetDeal = targetDealId ? boot.deals.find((d) => d.id === targetDealId) : null
      notify(
        targetDeal
          ? `已将合同「${contract.title?.trim() || contract.contractNumber}」归入「${dealProjectName(targetDeal)}」`
          : `已将合同「${contract.title?.trim() || contract.contractNumber}」移出归组`,
        "success",
      )
      onReload()
    } catch (cause) {
      notify(errorMessage(cause), "error")
    } finally {
      setMovingContractId(null)
    }
  }

  const handleDragStart = (event: DragEvent<HTMLElement>, contract: LegalContract) => {
    if (!canDragAssign || contract.status === "archived" || contract.status === "terminated") {
      event.preventDefault()
      return
    }
    event.dataTransfer.effectAllowed = "move"
    event.dataTransfer.setData("text/plain", contract.id)
    setDraggingContractId(contract.id)
  }

  const handleDragEnd = () => {
    setDraggingContractId(null)
    setDragOverTarget(null)
  }

  const handleDropOnDeal = (event: DragEvent<HTMLElement>, deal: TradeDeal) => {
    event.preventDefault()
    setDragOverTarget(null)
    if (!canDragAssign || deal.status !== "active") return
    const contractId = event.dataTransfer.getData("text/plain") || draggingContractId
    setDraggingContractId(null)
    if (contractId) void moveContractToDeal(contractId, deal.id)
  }

  const handleDropOnUngrouped = (event: DragEvent<HTMLElement>) => {
    event.preventDefault()
    setDragOverTarget(null)
    if (!canDragAssign) return
    const contractId = event.dataTransfer.getData("text/plain") || draggingContractId
    setDraggingContractId(null)
    if (contractId) void moveContractToDeal(contractId, null)
  }

  const draggingContract = draggingContractId ? boot.legalContracts.find((c) => c.id === draggingContractId) ?? null : null

  return (
    <div className="richer-deal-tree-shell">
      <div className="richer-deal-tree-mobile-tabs" role="tablist" aria-label="树状视图分区切换">
        <Button
          role="tab"
          aria-selected={mobilePane === "tree"}
          variant={mobilePane === "tree" ? "primary" : "secondary"}
          onClick={() => setMobilePane("tree")}
        >
          合同归组（{deals.length}）
        </Button>
        <Button
          role="tab"
          aria-selected={mobilePane === "pool"}
          variant={mobilePane === "pool" ? "primary" : "secondary"}
          onClick={() => setMobilePane("pool")}
        >
          待归组合同（{ungroupedContracts.length}）
        </Button>
      </div>
      <div className="richer-deal-tree-workspace" data-mobile-pane={mobilePane} role="region" aria-label="合同归组树状拖拽视图">
      <section
        aria-label="待归组合同池"
        className={`richer-deal-tree-pool${dragOverTarget === "__ungrouped__" ? " is-drop-target" : ""}`}
        onDragOver={(event) => {
          if (!canDragAssign) return
          if (draggingContract && !draggingContract.dealId) return
          event.preventDefault()
          event.dataTransfer.dropEffect = "move"
          if (dragOverTarget !== "__ungrouped__") setDragOverTarget("__ungrouped__")
        }}
        onDragLeave={(event) => {
          if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
            if (dragOverTarget === "__ungrouped__") setDragOverTarget(null)
          }
        }}
        onDrop={handleDropOnUngrouped}
      >
        <div className="richer-deal-tree-pool__header">
          <div>
            <strong>待归组合同（{ungroupedContracts.length}）</strong>
            <div className="richer-cell-muted">
              {canDragAssign ? "拖动合同卡片到右侧任意业务归组" : "仅查看，无归组调整权限"}
            </div>
          </div>
          {boot.capabilities.createDeals && ungroupedContracts.length > 0 ? (
            <Button
              icon={<Plus size={14} />}
              onClick={() => onOpen({ kind: "deal", initialContractIds: ungroupedContracts.slice(0, 1).map((c) => c.id) })}
            >
              新建归组
            </Button>
          ) : null}
        </div>

        {dragOverTarget === "__ungrouped__" ? (
          <div className="richer-deal-tree-drop-hint" role="status">
            松开鼠标将合同移出当前归组
          </div>
        ) : null}

        {ungroupedContracts.length === 0 ? (
          <div className="richer-deal-tree-pool__empty">
            <span className="richer-cell-muted">
              {deferredQuery ? "没有匹配的待归组合同" : "暂无待归组合同，或拖动右侧合同到此移出归组"}
            </span>
          </div>
        ) : (
          <ul className="richer-deal-tree-pool__list">
            {ungroupedContracts.map((contract) => {
              const draggable = canDragAssign && movingContractId !== contract.id
              const title = contract.title?.trim() || contract.contractNumber
              return (
                <li
                  key={contract.id}
                  draggable={draggable}
                  onDragStart={(event) => handleDragStart(event, contract)}
                  onDragEnd={handleDragEnd}
                  className={`richer-deal-tree-contract-card${draggingContractId === contract.id ? " is-dragging" : ""}${highlightContractId === contract.id ? " is-highlighted" : ""}`}
                >
                  <div className="richer-deal-tree-contract-card__main">
                    {draggable ? <GripVertical size={15} className="richer-deal-tree-grip" aria-hidden="true" /> : null}
                    <span className={`richer-direction-pill richer-direction-pill--${contract.direction}`}>
                      {directionShortLabel(contract)}
                    </span>
                    <div className="richer-deal-tree-contract-card__text">
                      <TextAction onClick={() => onOpen({ kind: "contractDetails", contract })}>
                        <strong>{title}</strong>
                      </TextAction>
                      <div className="richer-cell-muted">
                        {contract.contractNumber}
                        {contract.partyId ? ` · ${labelOfParty(boot.parties, contract.partyId)}` : " · 未填相对方"}
                      </div>
                    </div>
                  </div>
                  <div className="richer-deal-tree-contract-card__meta">
                    <Status tone={contract.status === "effective" ? "positive" : "warning"}>
                      {CONTRACT_STATUS_LABELS[contract.status]}
                    </Status>
                    {canDragAssign ? (
                      <TextAction onClick={() => onOpen({ kind: "contractGroupAssign", contract })}>
                        归组
                      </TextAction>
                    ) : null}
                  </div>
                </li>
              )
            })}
          </ul>
        )}
      </section>

      <section aria-label="全部业务树状汇总" className="richer-deal-tree-canvas">
        <div className="richer-deal-tree-root">
          <div className="richer-deal-tree-root__identity">
            <Layers size={18} aria-hidden="true" />
            <div>
              <strong>全部业务</strong>
              <div className="richer-cell-muted">
                {deals.length} 个合同归组 · 已归组合同 {totalGroupedCount} 份（采 {totalPurchaseInDeals} / 销 {totalSaleInDeals}）· 待归组 {ungroupedContracts.length} 份
              </div>
            </div>
          </div>
          <div className="richer-deal-tree-root__actions">
            {deals.length > 0 ? (
              <TextAction onClick={toggleAllDeals}>{allCollapsed ? "全部展开" : "全部收起"}</TextAction>
            ) : null}
            {boot.capabilities.createDeals ? (
              <Button variant="primary" icon={<Plus size={14} />} onClick={() => onOpen({ kind: "deal" })}>
                新建合同归组
              </Button>
            ) : null}
          </div>
        </div>

        {deals.length === 0 ? (
          <EmptyState
            title={deferredQuery ? "没有匹配的合同归组" : "暂无合同归组"}
            message={deferredQuery ? "调整搜索关键词或筛选条件后再试。" : "点击右上角「新建合同归组」，再从左侧拖入合同完成归组。"}
          />
        ) : (
          <div className="richer-deal-tree-branches" role="tree" aria-label="全部业务合同归组树">
            {deals.map((deal) => {
              const dealContracts = contractsByDealId.get(deal.id) ?? []
              const purchaseCount = dealContracts.filter((c) => c.direction === "purchase").length
              const saleCount = dealContracts.filter((c) => c.direction === "sale").length
              const otherCount = dealContracts.length - purchaseCount - saleCount
              const analysis = (contractAnalysisByDeal.get(deal.id) ?? [])[0] ?? null
              const collapsed = collapsedDealIds.has(deal.id)
              const isActive = deal.status === "active"
              const isDropTarget = dragOverTarget === deal.id
              const isHighlighted = highlightDealId === deal.id

              return (
                <div
                  key={deal.id}
                  ref={isHighlighted ? highlightedNodeRef : undefined}
                  role="treeitem"
                  aria-expanded={!collapsed}
                  className={`richer-deal-tree-branch${isDropTarget ? " is-drop-target" : ""}${isHighlighted ? " is-highlighted" : ""}${!isActive ? " is-archived" : ""}`}
                  onDragOver={(event) => {
                    if (!canDragAssign || !isActive) return
                    if (draggingContract && draggingContract.dealId === deal.id) return
                    event.preventDefault()
                    event.dataTransfer.dropEffect = "move"
                    if (dragOverTarget !== deal.id) setDragOverTarget(deal.id)
                  }}
                  onDragLeave={(event) => {
                    if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                      if (dragOverTarget === deal.id) setDragOverTarget(null)
                    }
                  }}
                  onDrop={(event) => handleDropOnDeal(event, deal)}
                >
                  <div className="richer-deal-tree-branch__header">
                    <button
                      type="button"
                      className="richer-deal-tree-toggle"
                      aria-label={`${collapsed ? "展开" : "收起"}合同归组 ${dealProjectName(deal)}`}
                      onClick={() => toggleDeal(deal.id)}
                    >
                      {collapsed ? <ChevronRight size={16} /> : <ChevronDown size={16} />}
                      {collapsed ? <FolderKanban size={16} /> : <FolderOpen size={16} />}
                    </button>

                    <div className="richer-deal-tree-branch__info">
                      <div className="richer-deal-tree-branch__title-row">
                        <TextAction onClick={() => onOpenProject(deal, "overview")}>
                          <strong>{dealProjectName(deal)}</strong>
                        </TextAction>
                        <span className="richer-cell-muted">{deal.code}</span>
                        {deal.tradeType ? <Status tone="neutral">{deal.tradeType}</Status> : null}
                        {!isActive ? <Status tone="neutral">已归档</Status> : null}
                      </div>
                      <div className="richer-cell-muted">
                        {deal.customerGroupName ?? deal.customerName ?? "未绑定集团"} · 负责人 {labelOfOwner(boot, deal.ownerAuthUserId)}
                        {analysis?.contributionMarginAmount != null ? ` · 预计毛利 ${formatAmount(analysis.contributionMarginAmount, analysis.currency)}` : ""}
                      </div>
                    </div>

                    <div className="richer-deal-tree-branch__summary">
                      <span className="richer-deal-tree-count">
                        采 {purchaseCount} / 销 {saleCount}{otherCount > 0 ? ` / 他 ${otherCount}` : ""}
                      </span>
                      <div className="richer-row-actions">
                        <TextAction onClick={() => onOpenProject(deal, "overview")}>详情</TextAction>
                        {isActive && boot.capabilities.manageContracts ? (
                          <TextAction onClick={() => onOpen({ kind: "legalContract", deal })}>+合同</TextAction>
                        ) : null}
                        {isActive && boot.capabilities.createDeals ? (
                          <TextAction icon={<Pencil size={13} />} onClick={() => onOpen({ kind: "dealEdit", deal })}>编辑</TextAction>
                        ) : null}
                      </div>
                    </div>
                  </div>

                  {isDropTarget ? (
                    <div className="richer-deal-tree-drop-hint" role="status">
                      松开鼠标将合同归入「{dealProjectName(deal)}」
                    </div>
                  ) : null}

                  {!collapsed ? (
                    <div className="richer-deal-tree-children" role="group">
                      {dealContracts.length === 0 ? (
                        <div className="richer-deal-tree-empty-branch">
                          {isActive
                            ? "暂无合同，可从左侧拖入合同到此归组，或点击「+合同」录入"
                            : "当前已归档归组下无合同"}
                        </div>
                      ) : (
                        dealContracts.map((contract) => {
                          const draggable = canDragAssign && isActive && contract.status !== "archived" && contract.status !== "terminated" && movingContractId !== contract.id
                          const title = contract.title?.trim() || contract.contractNumber
                          const isContractHighlighted = highlightContractId === contract.id
                          return (
                            <div
                              key={contract.id}
                              draggable={draggable}
                              onDragStart={(event) => handleDragStart(event, contract)}
                              onDragEnd={handleDragEnd}
                              className={`richer-deal-tree-leaf${draggingContractId === contract.id ? " is-dragging" : ""}${isContractHighlighted ? " is-highlighted" : ""}`}
                            >
                              <div className="richer-deal-tree-leaf__main">
                                {draggable ? <GripVertical size={14} className="richer-deal-tree-grip" aria-hidden="true" /> : null}
                                <span className={`richer-direction-pill richer-direction-pill--${contract.direction}`}>
                                  {directionShortLabel(contract)}
                                </span>
                                <div className="richer-deal-tree-leaf__text">
                                  <TextAction onClick={() => onOpen({ kind: "contractDetails", contract })}>
                                    <strong>{title}</strong>
                                  </TextAction>
                                  <span className="richer-cell-muted">
                                    {contract.contractNumber}
                                    {contract.partyId ? ` · ${labelOfParty(boot.parties, contract.partyId)}` : " · 未填相对方"}
                                  </span>
                                </div>
                              </div>
                              <div className="richer-deal-tree-leaf__actions">
                                <Status tone={contract.status === "effective" ? "positive" : contract.status === "draft" ? "warning" : "neutral"}>
                                  {CONTRACT_STATUS_LABELS[contract.status]}
                                </Status>
                                {draggable ? (
                                  <TextAction
                                    icon={<Unlink size={13} />}
                                    onClick={() => void moveContractToDeal(contract.id, null)}
                                  >
                                    移出
                                  </TextAction>
                                ) : null}
                              </div>
                            </div>
                          )
                        })
                      )}
                    </div>
                  ) : null}
                </div>
              )
            })}
          </div>
        )}
      </section>
      </div>
    </div>
  )
}
