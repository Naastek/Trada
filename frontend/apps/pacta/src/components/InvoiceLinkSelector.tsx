import { useEffect, useMemo, useRef, useState } from 'react'
import { ChevronDown, ChevronRight, FileText, Sparkles, X } from 'lucide-react'
import { Checkbox } from '@trada/ui/checkbox'
import { TextAction } from '@trada/ui/controls'
import { SearchField } from '@trada/ui/form'
import { ScrollArea } from '@trada/ui/scrollArea'
import { MicroStatus } from '@trada/ui/states'
import { toast } from '../api'
import type {
  PactaInvoicePreviewPayload,
  PactaInvoiceSubmissionKind,
  PactaInvoiceSubmissionLink,
  PactaInvoiceSubmissionLinkKind,
} from '../types'
import {
  applyContractLinkToggle,
  applyGenericLinkToggle,
  applyOrderLinkToggle,
  groupSelectedLinksForDisplay,
  matchesSearchQuery,
  scorePartyMatchForContract,
  scorePartyMatchForExpense,
  scorePartyMatchForOrder,
  type InvoiceContractNode,
  type InvoiceExpenseNode,
  type InvoiceLinkGraph,
  type InvoiceLinkOption,
  type InvoiceOrderNode,
} from '../utils/invoiceSubmission'

function linkKindTag(kind: PactaInvoiceSubmissionLinkKind): string {
  if (kind === 'fulfillment_line') return '订单'
  if (kind === 'dispatch_batch') return '批次'
  if (kind === 'vehicle_group') return '车次'
  if (kind === 'other_cost_item') return '费用'
  return '合同'
}

export interface InvoiceLinkSelectorProps {
  submissionKind: PactaInvoiceSubmissionKind
  preview: PactaInvoicePreviewPayload | null
  graph: InvoiceLinkGraph
  optionByKey: ReadonlyMap<string, InvoiceLinkOption>
  selectedLinks: ReadonlyArray<PactaInvoiceSubmissionLink>
  wholeContractIds: ReadonlySet<string>
  disabled?: boolean
  onChange: (next: { links: PactaInvoiceSubmissionLink[]; wholeContractIds: Set<string> }) => void
}

export function InvoiceLinkSelector({
  submissionKind,
  preview,
  graph,
  optionByKey,
  selectedLinks,
  wholeContractIds,
  disabled = false,
  onChange,
}: InvoiceLinkSelectorProps) {
  const [query, setQuery] = useState('')
  const [dropdownOpen, setDropdownOpen] = useState(false)
  const [expandedDropdownContracts, setExpandedDropdownContracts] = useState<Set<string>>(() => new Set())
  const [expandedSelectedContracts, setExpandedSelectedContracts] = useState<Set<string>>(() => new Set())
  const containerRef = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    if (!dropdownOpen) return
    const handlePointerDown = (event: PointerEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) {
        setDropdownOpen(false)
      }
    }
    document.addEventListener('pointerdown', handlePointerDown)
    return () => document.removeEventListener('pointerdown', handlePointerDown)
  }, [dropdownOpen])

  const selectedLineIds = useMemo(
    () => new Set(selectedLinks.filter((l) => l.linkKind === 'fulfillment_line').map((l) => l.targetId)),
    [selectedLinks],
  )
  const selectedContractIds = useMemo(
    () => new Set(selectedLinks.filter((l) => l.linkKind === 'folio_contract').map((l) => l.targetId)),
    [selectedLinks],
  )
  const selectedExpenseIds = useMemo(
    () => new Set(selectedLinks.filter((l) => l.linkKind === 'other_cost_item').map((l) => l.targetId)),
    [selectedLinks],
  )

  const grouped = useMemo(
    () => groupSelectedLinksForDisplay(selectedLinks, wholeContractIds, graph, optionByKey),
    [selectedLinks, wholeContractIds, graph, optionByKey],
  )

  const isExpenseMode = submissionKind === 'freight_invoice'

  const scoredContracts = useMemo(() => {
    const items = graph.contracts
      .filter((c) => matchesSearchQuery(c.searchText, c.pinyinInitials, query))
      .map((c) => ({
        node: c,
        match: scorePartyMatchForContract(preview, submissionKind, c),
      }))
    items.sort((a, b) => {
      if (b.match.score !== a.match.score) return b.match.score - a.match.score
      return 0
    })
    return items.slice(0, query.trim() ? 25 : 10)
  }, [graph.contracts, preview, query, submissionKind])

  const scoredOrders = useMemo(() => {
    const items = graph.orders
      .filter((o) => matchesSearchQuery(o.searchText, o.pinyinInitials, query))
      .map((o) => ({
        node: o,
        match: scorePartyMatchForOrder(preview, submissionKind, o),
      }))
    items.sort((a, b) => {
      if (b.match.score !== a.match.score) return b.match.score - a.match.score
      return 0
    })
    return items.slice(0, query.trim() ? 25 : 12)
  }, [graph.orders, preview, query, submissionKind])

  const scoredExpenses = useMemo(() => {
    const items = graph.expenses
      .filter((e) => matchesSearchQuery(e.searchText, e.pinyinInitials, query))
      .map((e) => ({
        node: e,
        match: scorePartyMatchForExpense(preview, e),
      }))
    items.sort((a, b) => {
      if (b.match.score !== a.match.score) return b.match.score - a.match.score
      return 0
    })
    return items.slice(0, query.trim() ? 25 : 15)
  }, [graph.expenses, preview, query])

  const aiQuickPicks = useMemo(() => {
    if (disabled) return { contracts: [] as InvoiceContractNode[], orders: [] as InvoiceOrderNode[], expenses: [] as InvoiceExpenseNode[] }
    if (isExpenseMode) {
      const matched = graph.expenses
        .map((e) => ({ node: e, match: scorePartyMatchForExpense(preview, e) }))
        .filter((x) => x.match.matched && !selectedExpenseIds.has(x.node.expenseId))
        .sort((a, b) => b.match.score - a.match.score)
        .slice(0, 3)
        .map((x) => x.node)
      return { contracts: [], orders: [], expenses: matched }
    }
    const matchedContracts = graph.contracts
      .map((c) => ({ node: c, match: scorePartyMatchForContract(preview, submissionKind, c) }))
      .filter((x) => x.match.matched && !selectedContractIds.has(x.node.contractId))
      .sort((a, b) => b.match.score - a.match.score)
      .slice(0, 2)
      .map((x) => x.node)
    const matchedOrders = graph.orders
      .map((o) => ({ node: o, match: scorePartyMatchForOrder(preview, submissionKind, o) }))
      .filter((x) => x.match.matched && !selectedLineIds.has(x.node.fulfillmentLineId))
      .sort((a, b) => b.match.score - a.match.score)
      .slice(0, 2)
      .map((x) => x.node)
    return { contracts: matchedContracts, orders: matchedOrders, expenses: [] }
  }, [
    disabled,
    graph.contracts,
    graph.expenses,
    graph.orders,
    isExpenseMode,
    preview,
    selectedContractIds,
    selectedExpenseIds,
    selectedLineIds,
    submissionKind,
  ])

  const handleToggleOrder = (lineId: string) => {
    if (disabled) return
    const res = applyOrderLinkToggle({
      selectedLinks,
      wholeContractIds,
      lineId,
      graph,
    })
    if (res.limitReached) {
      toast('单次最多关联 50 个业务对象', 'error')
      return
    }
    onChange({ links: res.links, wholeContractIds: res.wholeContractIds })
  }

  const handleToggleContract = (contractId: string) => {
    if (disabled) return
    const res = applyContractLinkToggle({
      selectedLinks,
      wholeContractIds,
      contractId,
      graph,
    })
    if (res.limitReached) {
      toast('单次最多关联 50 个业务对象', 'error')
      return
    }
    onChange({ links: res.links, wholeContractIds: res.wholeContractIds })
  }

  const handleToggleGeneric = (link: PactaInvoiceSubmissionLink) => {
    if (disabled) return
    const res = applyGenericLinkToggle({
      selectedLinks,
      wholeContractIds,
      link,
    })
    if (res.limitReached) {
      toast('单次最多关联 50 个业务对象', 'error')
      return
    }
    onChange({ links: res.links, wholeContractIds: res.wholeContractIds })
  }

  const toggleExpandDropdownContract = (contractId: string) => {
    setExpandedDropdownContracts((prev) => {
      const next = new Set(prev)
      if (next.has(contractId)) next.delete(contractId)
      else next.add(contractId)
      return next
    })
  }

  const toggleExpandSelectedContract = (contractId: string) => {
    setExpandedSelectedContracts((prev) => {
      const next = new Set(prev)
      if (next.has(contractId)) next.delete(contractId)
      else next.add(contractId)
      return next
    })
  }

  const totalMatches = isExpenseMode ? scoredExpenses.length : scoredContracts.length + scoredOrders.length
  const hasAiPicks =
    aiQuickPicks.contracts.length > 0 || aiQuickPicks.orders.length > 0 || aiQuickPicks.expenses.length > 0

  return (
    <div className="pacta-invoice-selector" ref={containerRef}>
      <div className="pacta-invoice-composer__row">
        <span className="pacta-invoice-composer__label">
          关联业务对象 *（已选 {selectedLinks.length} 项）
        </span>
      </div>

      {selectedLinks.length > 0 ? (
        <div className="pacta-invoice-selected-tree" aria-label="已选关联对象">
          {grouped.contractGroups.map((group) => {
            const expanded = expandedSelectedContracts.has(group.contractId)
            const hasAvailableOrders = Boolean(group.contract && group.contract.orders.length > 0)
            return (
              <div key={group.contractId} className="pacta-invoice-tree-group">
                <div className="pacta-invoice-tree-group__head">
                  <div className="pacta-invoice-tree-group__identity">
                    <span className="pacta-invoice-kind-tag">合同</span>
                    <span className="pacta-cell-primary pacta-row-code">{`${group.code} · ${group.title}`}</span>
                    {group.dealName ? (
                      <span className="pacta-invoice-deal-tag">{`归组 · ${group.dealName}`}</span>
                    ) : null}
                    {group.isWholeContract ? <MicroStatus tone="info">整份合同</MicroStatus> : null}
                  </div>
                  <div className="pacta-invoice-tree-group__actions">
                    {hasAvailableOrders && !disabled ? (
                      <TextAction
                        icon={expanded ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />}
                        onClick={() => toggleExpandSelectedContract(group.contractId)}
                      >
                        {expanded ? '收起订单' : `展开订单 (${group.contract!.orders.length})`}
                      </TextAction>
                    ) : null}
                    {!disabled ? (
                      <button
                        type="button"
                        className="pacta-invoice-chip__remove"
                        aria-label={`移除关联合同 ${group.code}`}
                        onClick={() => handleToggleContract(group.contractId)}
                      >
                        <X size={12} aria-hidden="true" />
                      </button>
                    ) : null}
                  </div>
                </div>

                {group.selectedOrders.length > 0 ? (
                  <div className="pacta-invoice-tree-children" aria-label={`合同 ${group.code} 旗下已选订单`}>
                    {group.selectedOrders.map((ord) => (
                      <span key={ord.fulfillmentLineId} className="pacta-contract-chip pacta-invoice-chip">
                        <span>
                          订单 {ord.batchCode} · {ord.productName}（{ord.qtyText}）
                          {ord.vehicleNumber ? ` · ${ord.vehicleNumber}` : ''}
                        </span>
                        {!disabled ? (
                          <button
                            type="button"
                            className="pacta-invoice-chip__remove"
                            aria-label={`移除关联订单 ${ord.batchCode} ${ord.productName}`}
                            onClick={() => handleToggleOrder(ord.fulfillmentLineId)}
                          >
                            <X size={12} aria-hidden="true" />
                          </button>
                        ) : null}
                      </span>
                    ))}
                  </div>
                ) : null}

                {expanded && group.contract ? (
                  <div className="pacta-invoice-tree-expand-list" aria-label={`勾选合同 ${group.code} 名下订单`}>
                    {group.contract.orders.map((ord) => {
                      const checked = selectedLineIds.has(ord.fulfillmentLineId)
                      return (
                        <Checkbox
                          key={ord.fulfillmentLineId}
                          ariaLabel={`勾选合同内订单 ${ord.batchCode} ${ord.productName}`}
                          checked={checked}
                          disabled={disabled}
                          size="compact"
                          onCheckedChange={() => handleToggleOrder(ord.fulfillmentLineId)}
                        >
                          <span className="pacta-invoice-link-item__top">
                            <span className="pacta-row-code">{ord.batchCode}</span>
                            <span>{ord.productName}（{ord.qtyText}）</span>
                            {ord.orderDate ? <span className="pacta-cell-secondary">· {ord.orderDate}</span> : null}
                          </span>
                        </Checkbox>
                      )
                    })}
                  </div>
                ) : null}
              </div>
            )
          })}

          {grouped.standaloneOrders.length > 0 || grouped.expenses.length > 0 || grouped.otherLinks.length > 0 ? (
            <div className="pacta-invoice-selected-chips">
              {grouped.standaloneOrders.map((ord) => {
                const label = `${ord.batchCode} · ${ord.productName}（${ord.qtyText}）`
                return (
                  <span key={`line:${ord.fulfillmentLineId}`} className="pacta-contract-chip pacta-invoice-chip">
                    <span>订单 · {label}</span>
                    {!disabled ? (
                      <button
                        type="button"
                        className="pacta-invoice-chip__remove"
                        aria-label={`移除关联 ${label}`}
                        onClick={() => handleToggleOrder(ord.fulfillmentLineId)}
                      >
                        <X size={12} aria-hidden="true" />
                      </button>
                    ) : null}
                  </span>
                )
              })}

              {grouped.expenses.map(({ targetId, node }) => {
                const label = node
                  ? `${node.code} · ${node.label}（${node.costTypeLabel}）`
                  : `费用 · ${targetId.slice(0, 8)}`
                return (
                  <span
                    key={`exp:${targetId}`}
                    className="pacta-contract-chip pacta-invoice-chip"
                    title={node?.meta || undefined}
                  >
                    <span>{node?.meta ? `${label} · ${node.meta}` : label}</span>
                    {!disabled ? (
                      <button
                        type="button"
                        className="pacta-invoice-chip__remove"
                        aria-label={`移除关联 ${label}`}
                        onClick={() => handleToggleGeneric({ linkKind: 'other_cost_item', targetId })}
                      >
                        <X size={12} aria-hidden="true" />
                      </button>
                    ) : null}
                  </span>
                )
              })}

              {grouped.otherLinks.map((link) => {
                const key = `${link.linkKind}:${link.targetId}`
                const opt = optionByKey.get(key)
                const label = opt
                  ? `${opt.code} · ${opt.title}`
                  : `${linkKindTag(link.linkKind)} · ${link.targetId.slice(0, 8)}`
                return (
                  <span key={key} className="pacta-contract-chip pacta-invoice-chip">
                    <span>{label}</span>
                    {!disabled ? (
                      <button
                        type="button"
                        className="pacta-invoice-chip__remove"
                        aria-label={`移除关联 ${label}`}
                        onClick={() => handleToggleGeneric(link)}
                      >
                        <X size={12} aria-hidden="true" />
                      </button>
                    ) : null}
                  </span>
                )
              })}
            </div>
          ) : null}
        </div>
      ) : null}

      {hasAiPicks ? (
        <div className="pacta-invoice-ai-picks" aria-label="AI 往来方匹配推荐">
          <span className="pacta-invoice-ai-picks__label">
            <Sparkles size={13} aria-hidden="true" />
            <span>推荐关联</span>
          </span>
          {aiQuickPicks.contracts.map((c) => (
            <button
              key={`rec-c:${c.contractId}`}
              type="button"
              className="pacta-contract-chip pacta-invoice-ai-pick-btn"
              onClick={() => handleToggleContract(c.contractId)}
            >
              <span>+ 合同 {c.code} · {c.title}</span>
            </button>
          ))}
          {aiQuickPicks.orders.map((o) => (
            <button
              key={`rec-o:${o.fulfillmentLineId}`}
              type="button"
              className="pacta-contract-chip pacta-invoice-ai-pick-btn"
              onClick={() => handleToggleOrder(o.fulfillmentLineId)}
            >
              <span>
                + 订单 {o.batchCode} · {o.productName}
                {o.contracts[0] ? `（属 ${o.contracts[0].code}）` : ''}
              </span>
            </button>
          ))}
          {aiQuickPicks.expenses.map((e) => (
            <button
              key={`rec-e:${e.expenseId}`}
              type="button"
              className="pacta-contract-chip pacta-invoice-ai-pick-btn"
              onClick={() => handleToggleGeneric({ linkKind: 'other_cost_item', targetId: e.expenseId })}
            >
              <span>+ 费用 {e.code} · {e.label}</span>
            </button>
          ))}
        </div>
      ) : null}

      <div
        className="pacta-invoice-search-box"
        onFocus={() => {
          if (!disabled) setDropdownOpen(true)
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') setDropdownOpen(false)
        }}
      >
        <SearchField
          ariaLabel={isExpenseMode ? '搜索业务费用单' : '搜索关联合同或订单'}
          value={query}
          disabled={disabled}
          onValueChange={(next) => {
            setQuery(next)
            if (!disabled) setDropdownOpen(true)
          }}
          placeholder={
            isExpenseMode
              ? '搜费用编号 BC-、费用名称、服务商、关联合同或订单…'
              : '搜合同 FC-、订单 PD-、产品、车牌或往来方（选订单自动带出合同）…'
          }
        />

        {dropdownOpen && !disabled ? (
          <div className="pacta-invoice-dropdown" role="region" aria-label={isExpenseMode ? '业务费用联想候选' : '合同与订单联想候选'}>
            <div className="pacta-invoice-dropdown__head">
              <span className="pacta-cell-secondary">
                {isExpenseMode
                  ? `匹配 ${totalMatches} 笔公司承担业务费用`
                  : `匹配 ${totalMatches} 项 · 选订单自动关联对应合同，先选合同可展开订单`}
              </span>
              <TextAction onClick={() => setDropdownOpen(false)}>收起</TextAction>
            </div>

            <ScrollArea className="pacta-invoice-link-scroll" viewportClassName="pacta-invoice-link-scroll__viewport">
              {totalMatches === 0 ? (
                <div className="pacta-invoice-link-empty">
                  <FileText size={16} aria-hidden="true" />
                  <span>没有匹配的可关联业务对象</span>
                </div>
              ) : isExpenseMode ? (
                <ul className="pacta-invoice-link-list" role="list">
                  {scoredExpenses.map(({ node: exp, match }) => {
                    const checked = selectedExpenseIds.has(exp.expenseId)
                    return (
                      <li key={exp.expenseId} className="pacta-invoice-link-item">
                        <Checkbox
                          ariaLabel={`关联 ${exp.code} ${exp.label}`}
                          checked={checked}
                          disabled={disabled}
                          onCheckedChange={() =>
                            handleToggleGeneric({ linkKind: 'other_cost_item', targetId: exp.expenseId })
                          }
                        >
                          <span className="pacta-invoice-link-item__content">
                            <span className="pacta-invoice-link-item__top">
                              <span className="pacta-row-code">{exp.code}</span>
                              <span className="pacta-cell-primary">
                                {exp.label}（{exp.costTypeLabel}）
                              </span>
                              {match.matched ? <MicroStatus tone="info">{match.reason || 'AI 推荐'}</MicroStatus> : null}
                            </span>
                            <span className="pacta-cell-secondary">{exp.meta || '公司承担业务费用'}</span>
                          </span>
                        </Checkbox>
                      </li>
                    )
                  })}
                </ul>
              ) : (
                <div className="pacta-invoice-dropdown__sections">
                  {scoredContracts.length > 0 ? (
                    <div className="pacta-invoice-dropdown__section">
                      <div className="pacta-invoice-dropdown__section-title">合同（可直接整份关联，或展开选订单）</div>
                      <ul className="pacta-invoice-link-list" role="list">
                        {scoredContracts.map(({ node: contract, match }) => {
                          const checked = selectedContractIds.has(contract.contractId)
                          const expanded = expandedDropdownContracts.has(contract.contractId)
                          return (
                            <li key={contract.contractId} className="pacta-invoice-link-item">
                              <div className="pacta-invoice-contract-option-row">
                                <Checkbox
                                  ariaLabel={`关联合同 ${contract.code} ${contract.title}`}
                                  checked={checked}
                                  disabled={disabled}
                                  onCheckedChange={() => handleToggleContract(contract.contractId)}
                                >
                                  <span className="pacta-invoice-link-item__content">
                                    <span className="pacta-invoice-link-item__top">
                                      <span className="pacta-row-code">{contract.code}</span>
                                      <span className="pacta-cell-primary">{contract.title}</span>
                                      {contract.dealName ? (
                                        <span className="pacta-invoice-deal-tag">{`归组 · ${contract.dealName}`}</span>
                                      ) : null}
                                      {match.matched ? (
                                        <MicroStatus tone="info">{match.reason || 'AI 推荐'}</MicroStatus>
                                      ) : null}
                                    </span>
                                    <span className="pacta-cell-secondary">
                                      {[
                                        contract.kindLabel,
                                        contract.counterpartyText,
                                        contract.orders.length > 0 ? `${contract.orders.length} 笔订单` : '',
                                      ]
                                        .filter(Boolean)
                                        .join(' · ')}
                                    </span>
                                  </span>
                                </Checkbox>
                                {contract.orders.length > 0 ? (
                                  <TextAction
                                    icon={
                                      expanded ? (
                                        <ChevronDown size={13} aria-hidden="true" />
                                      ) : (
                                        <ChevronRight size={13} aria-hidden="true" />
                                      )
                                    }
                                    onClick={() => toggleExpandDropdownContract(contract.contractId)}
                                  >
                                    {expanded ? '收起' : `展开订单 (${contract.orders.length})`}
                                  </TextAction>
                                ) : null}
                              </div>

                              {expanded && contract.orders.length > 0 ? (
                                <div className="pacta-invoice-tree-expand-list">
                                  {contract.orders.map((ord) => {
                                    const ordChecked = selectedLineIds.has(ord.fulfillmentLineId)
                                    return (
                                      <Checkbox
                                        key={`${contract.contractId}:${ord.fulfillmentLineId}`}
                                        ariaLabel={`关联 ${ord.batchCode} ${ord.productName}`}
                                        checked={ordChecked}
                                        disabled={disabled}
                                        size="compact"
                                        onCheckedChange={() => handleToggleOrder(ord.fulfillmentLineId)}
                                      >
                                        <span className="pacta-invoice-link-item__top">
                                          <span className="pacta-row-code">{ord.batchCode}</span>
                                          <span>{ord.productName}（{ord.qtyText}）</span>
                                          {ord.orderDate ? <span className="pacta-cell-secondary">· {ord.orderDate}</span> : null}
                                        </span>
                                      </Checkbox>
                                    )
                                  })}
                                </div>
                              ) : null}
                            </li>
                          )
                        })}
                      </ul>
                    </div>
                  ) : null}

                  {scoredOrders.length > 0 ? (
                    <div className="pacta-invoice-dropdown__section">
                      <div className="pacta-invoice-dropdown__section-title">订单明细（勾选自动带出所属合同）</div>
                      <ul className="pacta-invoice-link-list" role="list">
                        {scoredOrders.map(({ node: ord, match }) => {
                          const checked = selectedLineIds.has(ord.fulfillmentLineId)
                          return (
                            <li key={ord.fulfillmentLineId} className="pacta-invoice-link-item">
                              <Checkbox
                                ariaLabel={`关联 ${ord.batchCode} ${ord.productName}`}
                                checked={checked}
                                disabled={disabled}
                                onCheckedChange={() => handleToggleOrder(ord.fulfillmentLineId)}
                              >
                                <span className="pacta-invoice-link-item__content">
                                  <span className="pacta-invoice-link-item__top">
                                    <span className="pacta-row-code">{ord.batchCode}</span>
                                    <span className="pacta-cell-primary">
                                      {ord.productName}（{ord.qtyText}）
                                    </span>
                                    {match.matched ? (
                                      <MicroStatus tone="info">{match.reason || 'AI 推荐'}</MicroStatus>
                                    ) : null}
                                  </span>
                                  <span className="pacta-cell-secondary">
                                    {[
                                      ord.contracts.length > 0
                                        ? `属 ${ord.contracts
                                            .map((c) => (c.dealName ? `${c.code}（${c.dealName}）` : c.code))
                                            .join('、')}`
                                        : '未关联合同',
                                      ord.counterparty,
                                      ord.vehicleNumber ? `车牌 ${ord.vehicleNumber}` : '',
                                      ord.orderDate || '',
                                    ]
                                      .filter(Boolean)
                                      .join(' · ')}
                                  </span>
                                </span>
                              </Checkbox>
                            </li>
                          )
                        })}
                      </ul>
                    </div>
                  ) : null}
                </div>
              )}
            </ScrollArea>
          </div>
        ) : null}
      </div>
    </div>
  )
}
