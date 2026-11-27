import { useCallback, useDeferredValue, useEffect, useMemo, useState, type DragEvent } from 'react'
import {
  Archive,
  ChevronDown,
  ChevronRight,
  FolderKanban,
  FolderOpen,
  GitFork,
  GripVertical,
  List,
  Pencil,
  Plus,
  Receipt,
  RefreshCw,
  Trash2,
  Truck,
  Unlink,
} from 'lucide-react'
import { Button, SegmentedControl, TextAction } from '@trada/ui/controls'
import { Field, FormGrid, SearchField, SelectField } from '@trada/ui/form'
import { PageActions, Stack } from '@trada/ui/layout'
import { ScrollArea } from '@trada/ui/scrollArea'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import { Modal, ModalActions, Page, Panel, useConfirmDialog } from '@trada/ui/surfaces'
import { DataTableColumnGroup, TableEmptyState, TableToolbar, type DataTableColumnSpec } from '@trada/ui/table'
import { api, ApiError, toast } from '../api'
import { pactaDealsCache } from '../dataCache'
import type {
  PactaActor,
  PactaCatalog,
  PactaDealSummary,
  PactaDealsPayload,
  PactaGroupedContract,
} from '../types'
import type { OrderEntryLaunch } from '../draftLaunch'

const DEAL_TABLE_COLUMNS: readonly DataTableColumnSpec[] = [
  { key: 'deal', width: 'identity', minWidth: 196 },
  { key: 'tradeType', width: 'status', minWidth: 92 },
  { key: 'group', width: 'content', minWidth: 140 },
  { key: 'owner', width: 'status', minWidth: 92 },
  { key: 'contracts', width: 'wide-content', minWidth: 210 },
  { key: 'progress', width: 'content', minWidth: 168 },
  { key: 'status', width: 'status', minWidth: 84 },
  { key: 'actions', width: 'wide-actions', minWidth: 204 },
]

function directionPill(contract: Pick<PactaGroupedContract, 'direction' | 'folioContractKind'>): {
  short: string
  tone: string
} {
  if (contract.direction === 'purchase') return { short: '采', tone: 'purchase' }
  if (contract.direction === 'sale') return { short: '销', tone: 'sale' }
  if (contract.folioContractKind === 'transport') return { short: '运', tone: 'other' }
  if (contract.folioContractKind === 'tripartite') return { short: '三', tone: 'other' }
  return { short: '他', tone: 'other' }
}

function summarizeDealProgress(deal: PactaDealSummary): string {
  let ordered = 0
  let inTransit = 0
  let received = 0
  for (const c of deal.contracts) {
    if (!c.fulfillment) continue
    ordered += c.fulfillment.orderedPendingPickupBoxQty
    inTransit += c.fulfillment.pickedUpInTransitBoxQty
    received += c.fulfillment.receivedBoxQty
  }
  if (ordered === 0 && inTransit === 0 && received === 0) return '暂无履约记录'
  return `待提 ${ordered} · 在途 ${inTransit} · 实收 ${received} 箱`
}

export function ContractGroupsPage({
  actor,
  catalog,
  refreshKey = 0,
  initialDealId,
  onClearInitialDealId,
  onOpenContract,
  onLaunchOrderEntry,
  onOpenOtherCostsForDeal,
  onDataChanged,
}: {
  actor: PactaActor
  catalog: PactaCatalog
  refreshKey?: number
  initialDealId?: string | null
  onClearInitialDealId?: () => void
  onOpenContract: (folioContractId: string) => void
  onLaunchOrderEntry: (launch: OrderEntryLaunch) => void
  onOpenOtherCostsForDeal: (dealId: string) => void
  onDataChanged: () => void
}) {
  const { confirm, confirmDialog } = useConfirmDialog()
  const [payload, setPayload] = useState<PactaDealsPayload | null>(() => pactaDealsCache.read())
  const [loading, setLoading] = useState(() => !pactaDealsCache.read())
  const [error, setError] = useState('')
  const [layout, setLayout] = useState<'list' | 'tree'>('list')
  const [statusFilter, setStatusFilter] = useState<'active' | 'closed' | 'all'>('active')
  const [query, setQuery] = useState('')
  const deferredQuery = useDeferredValue(query.trim().toLowerCase())

  // Tree drag state
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set())
  const [draggingContractId, setDraggingContractId] = useState<string | null>(null)
  const [dragOverTarget, setDragOverTarget] = useState<string | null>(null)
  const [movingContractId, setMovingContractId] = useState<string | null>(null)
  const [mobilePane, setMobilePane] = useState<'tree' | 'pool'>('tree')

  // Create / Edit modal state
  const [dealModal, setDealModal] = useState<{ mode: 'create' | 'edit'; deal?: PactaDealSummary } | null>(null)
  const [dealName, setDealName] = useState('')
  const [dealTradeType, setDealTradeType] = useState('')
  const [dealGroupId, setDealGroupId] = useState('')
  const [dealOwnerId, setDealOwnerId] = useState(actor.authUserId)
  const [savingDeal, setSavingDeal] = useState(false)

  // Quick assign contract modal (for mobile/keyboard accessibility)
  const [assignTarget, setAssignTarget] = useState<PactaGroupedContract | null>(null)
  const [assignDealId, setAssignDealId] = useState('')
  const [savingAssign, setSavingAssign] = useState(false)

  const isAdmin = actor.isPlatformAdmin || actor.role === 'admin'

  const loadDeals = useCallback(async (options?: { background?: boolean }) => {
    const background = Boolean(options?.background && pactaDealsCache.read())
    if (!background) {
      setLoading(true)
      setError('')
    }
    try {
      const data = await api.listDeals()
      pactaDealsCache.write(data)
      setPayload(data)
    } catch (cause) {
      if (!background) {
        setError(cause instanceof ApiError ? cause.message : '加载合同归组失败')
      }
    } finally {
      if (!background) setLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadDeals({ background: Boolean(pactaDealsCache.read()) })
  }, [loadDeals, refreshKey])

  const launchFromGroupedContract = (contract: PactaGroupedContract, primaryAction: 'order' | 'dispatch' = 'dispatch') => {
    if (!contract.folioContractId) return
    if (contract.direction === 'purchase') {
      onLaunchOrderEntry({
        mode: 'from_purchase',
        purchaseContractId: contract.folioContractId,
        primaryAction,
      })
    } else if (contract.direction === 'sale') {
      onLaunchOrderEntry({
        mode: 'from_sale',
        saleContractId: contract.folioContractId,
        primaryAction,
      })
    }
  }

  const launchFromDeal = (deal: PactaDealSummary) => {
    const activePurchase = deal.contracts.find(
      (c) => c.direction === 'purchase' && c.folioContractId && c.status !== 'archived' && c.status !== 'terminated',
    )
    const activeSale = deal.contracts.find(
      (c) => c.direction === 'sale' && c.folioContractId && c.status !== 'archived' && c.status !== 'terminated',
    )
    if (activePurchase && activeSale) {
      onLaunchOrderEntry({
        mode: 'direct',
        purchaseContractId: activePurchase.folioContractId!,
        saleContractId: activeSale.folioContractId!,
        primaryAction: 'dispatch',
      })
    } else if (activePurchase) {
      onLaunchOrderEntry({
        mode: 'from_purchase',
        purchaseContractId: activePurchase.folioContractId!,
        primaryAction: 'dispatch',
      })
    } else if (activeSale) {
      onLaunchOrderEntry({
        mode: 'from_sale',
        saleContractId: activeSale.folioContractId!,
        primaryAction: 'dispatch',
      })
    }
  }

  useEffect(() => {
    if (!initialDealId || !payload) return
    const target = payload.deals.find((d) => d.id === initialDealId)
    if (target) {
      if (target.status === 'closed') setStatusFilter('all')
      setQuery(target.code)
    }
    onClearInitialDealId?.()
  }, [initialDealId, payload, onClearInitialDealId])

  const deals = payload?.deals ?? []
  const ungroupedContracts = payload?.ungroupedContracts ?? []
  const owners = payload?.owners ?? []
  const tradeTypes = payload?.tradeTypes ?? ['内贸', '进口', '出口', '转口']

  const filteredDeals = useMemo(() => {
    return deals.filter((deal) => {
      if (statusFilter === 'active' && deal.status !== 'active') return false
      if (statusFilter === 'closed' && deal.status !== 'closed') return false
      if (!deferredQuery) return true
      const hay = [
        deal.name,
        deal.code,
        deal.tradeType ?? '',
        deal.customerGroupName ?? '',
        deal.ownerDisplayName,
        ...deal.contracts.flatMap((c) => [c.title, c.contractNumber, c.folioCode ?? '', c.partyName ?? '']),
      ]
        .join(' ')
        .toLowerCase()
      return hay.includes(deferredQuery)
    })
  }, [deals, statusFilter, deferredQuery])

  const filteredUngrouped = useMemo(() => {
    if (!deferredQuery) return ungroupedContracts
    return ungroupedContracts.filter((c) =>
      `${c.title} ${c.contractNumber} ${c.folioCode ?? ''} ${c.partyName ?? ''}`.toLowerCase().includes(deferredQuery),
    )
  }, [ungroupedContracts, deferredQuery])

  const activeDeals = useMemo(() => deals.filter((d) => d.status === 'active'), [deals])

  const openCreateModal = () => {
    setDealModal({ mode: 'create' })
    setDealName('')
    setDealTradeType('内贸')
    setDealGroupId(catalog.groups[0]?.id ?? '')
    setDealOwnerId(actor.authUserId)
  }

  const openEditModal = (deal: PactaDealSummary) => {
    setDealModal({ mode: 'edit', deal })
    setDealName(deal.name)
    setDealTradeType(deal.tradeType ?? '')
    setDealGroupId(deal.customerGroupId ?? '')
    setDealOwnerId(deal.ownerAuthUserId)
  }

  const handleSaveDeal = async () => {
    if (!dealName.trim()) {
      toast('请填写归组名称', 'error')
      return
    }
    setSavingDeal(true)
    try {
      if (dealModal?.mode === 'edit' && dealModal.deal) {
        await api.updateDeal(dealModal.deal.id, {
          name: dealName.trim(),
          tradeType: dealTradeType.trim() || null,
          customerGroupId: dealGroupId || null,
          ...(isAdmin ? { ownerAuthUserId: dealOwnerId } : {}),
        })
        toast('合同归组已更新')
      } else {
        await api.createDeal({
          name: dealName.trim(),
          tradeType: dealTradeType.trim() || null,
          customerGroupId: dealGroupId || null,
          ...(isAdmin ? { ownerAuthUserId: dealOwnerId } : {}),
        })
        toast('合同归组已创建')
      }
      setDealModal(null)
      await loadDeals()
      onDataChanged()
    } catch (cause) {
      toast(cause instanceof ApiError ? cause.message : '保存合同归组失败', 'error')
    } finally {
      setSavingDeal(false)
    }
  }

  const handleArchiveDeal = async (deal: PactaDealSummary) => {
    const ok = await confirm({
      title: '确认归档合同归组',
      message: `归档后「${deal.name}」（${deal.code}）将变为只读，不能再移入合同或新增费用。`,
      confirmLabel: '确认归档',
    })
    if (!ok) return
    try {
      await api.archiveDeal(deal.id)
      toast('合同归组已归档')
      await loadDeals()
      onDataChanged()
    } catch (cause) {
      toast(cause instanceof ApiError ? cause.message : '归档失败', 'error')
    }
  }

  const handleDeleteDeal = async (deal: PactaDealSummary) => {
    const ok = await confirm({
      title: '确认删除空归组',
      message: `确定永久删除空归组「${deal.name}」（${deal.code}）吗？此操作不可恢复。`,
      confirmLabel: '永久删除',
    })
    if (!ok) return
    try {
      await api.deleteDeal(deal.id)
      toast('空归组已删除')
      await loadDeals()
      onDataChanged()
    } catch (cause) {
      toast(cause instanceof ApiError ? cause.message : '删除失败', 'error')
    }
  }

  const moveContract = async (contract: PactaGroupedContract, targetDealId: string | null) => {
    if ((contract.dealId ?? null) === targetDealId) return
    setMovingContractId(contract.legalContractId)
    try {
      await api.assignContractDeal(contract.folioContractId || contract.legalContractId, targetDealId)
      const targetDeal = targetDealId ? deals.find((d) => d.id === targetDealId) : null
      toast(
        targetDeal
          ? `已将合同「${contract.title}」归入「${targetDeal.name}」`
          : `已将合同「${contract.title}」移出归组`,
      )
      await loadDeals()
      onDataChanged()
    } catch (cause) {
      toast(cause instanceof ApiError ? cause.message : '调整合同归组失败', 'error')
    } finally {
      setMovingContractId(null)
    }
  }

  const handleDragStart = (event: DragEvent<HTMLElement>, contract: PactaGroupedContract) => {
    if (contract.status === 'archived' || contract.status === 'terminated') {
      event.preventDefault()
      return
    }
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData('text/plain', contract.legalContractId)
    setDraggingContractId(contract.legalContractId)
  }

  const allContractsById = useMemo(() => {
    const map = new Map<string, PactaGroupedContract>()
    for (const c of ungroupedContracts) map.set(c.legalContractId, c)
    for (const d of deals) {
      for (const c of d.contracts) map.set(c.legalContractId, c)
    }
    return map
  }, [deals, ungroupedContracts])

  const handleDropOnDeal = (event: DragEvent<HTMLElement>, deal: PactaDealSummary) => {
    event.preventDefault()
    setDragOverTarget(null)
    if (deal.status !== 'active') return
    const id = event.dataTransfer.getData('text/plain') || draggingContractId
    setDraggingContractId(null)
    const contract = id ? allContractsById.get(id) : undefined
    if (contract) void moveContract(contract, deal.id)
  }

  const handleDropOnPool = (event: DragEvent<HTMLElement>) => {
    event.preventDefault()
    setDragOverTarget(null)
    const id = event.dataTransfer.getData('text/plain') || draggingContractId
    setDraggingContractId(null)
    const contract = id ? allContractsById.get(id) : undefined
    if (contract && contract.dealId) void moveContract(contract, null)
  }

  const toggleCollapse = (dealId: string) => {
    setCollapsedIds((prev) => {
      const next = new Set(prev)
      if (next.has(dealId)) next.delete(dealId)
      else next.add(dealId)
      return next
    })
  }

  const handleConfirmAssign = async () => {
    if (!assignTarget) return
    setSavingAssign(true)
    try {
      await moveContract(assignTarget, assignDealId || null)
      setAssignTarget(null)
    } finally {
      setSavingAssign(false)
    }
  }

  return (
    <Page
      title="合同归组"
      action={
        <PageActions>
          <Button icon={<RefreshCw size={14} aria-hidden="true" />} onClick={() => void loadDeals()}>
            刷新
          </Button>
          <Button variant="primary" icon={<Plus size={14} aria-hidden="true" />} onClick={openCreateModal}>
            新建合同归组
          </Button>
        </PageActions>
      }
    >
      <Stack>
        {error ? <ErrorState message={error} action={<Button onClick={() => void loadDeals()}>重试</Button>} /> : null}
        {loading && !payload ? <LoadingState message="正在加载合同归组..." /> : null}

        {payload ? (
          <Panel
            title={layout === 'tree' ? `合同归组树状视图（${filteredDeals.length}）` : `合同归组列表（${filteredDeals.length}）`}
            actions={
              <div className="pacta-inline-actions">
                <SegmentedControl
                  ariaLabel="归组状态"
                  value={statusFilter}
                  onChange={setStatusFilter}
                  options={[
                    { value: 'active', label: `进行中（${deals.filter((d) => d.status === 'active').length}）` },
                    { value: 'closed', label: `已归档（${deals.filter((d) => d.status === 'closed').length}）` },
                    { value: 'all', label: '全部' },
                  ]}
                />
                <Button
                  icon={<List size={14} aria-hidden="true" />}
                  variant={layout === 'list' ? 'primary' : 'secondary'}
                  onClick={() => setLayout('list')}
                >
                  列表
                </Button>
                <Button
                  icon={<GitFork size={14} aria-hidden="true" />}
                  variant={layout === 'tree' ? 'primary' : 'secondary'}
                  onClick={() => setLayout('tree')}
                >
                  树状拖拽
                </Button>
              </div>
            }
          >
            <TableToolbar
              label="筛选合同归组"
              summary={`${filteredDeals.length} 个归组 · 待归组合同 ${ungroupedContracts.length} 份`}
              onReset={query || statusFilter !== 'active' ? () => { setQuery(''); setStatusFilter('active') } : undefined}
            >
              <SearchField
                ariaLabel="搜索合同归组"
                placeholder="搜索归组名称、编号、客户集团、负责人或合同号"
                value={query}
                onValueChange={setQuery}
              />
            </TableToolbar>

            {layout === 'list' ? (
              <ScrollArea className="pacta-table-scroll" viewportClassName="table-viewport">
                <table className="trada-data-table trada-data-table--sticky-first-col">
                  <DataTableColumnGroup columns={DEAL_TABLE_COLUMNS} stickyFirstColumn />
                  <thead>
                    <tr>
                      <th>归组名称</th>
                      <th>贸易类型</th>
                      <th>客户集团</th>
                      <th>负责人</th>
                      <th>上下游合同</th>
                      <th>货物执行进度</th>
                      <th>状态</th>
                      <th className="pacta-actions-col">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredDeals.length === 0 ? (
                      <TableEmptyState
                        colSpan={DEAL_TABLE_COLUMNS.length}
                        title={query ? '没有匹配的合同归组' : '暂无合同归组'}
                        message="点击右上角「新建合同归组」创建业务归组，并关联上下游采销合同。"
                      />
                    ) : (
                      filteredDeals.map((deal) => (
                        <tr key={deal.id} className="pacta-row">
                          <td>
                            <div className="pacta-cell-stack">
                              <span className="pacta-cell-primary">{deal.name}</span>
                              <span className="pacta-row-code">{deal.code}</span>
                            </div>
                          </td>
                          <td>{deal.tradeType || '—'}</td>
                          <td>{deal.customerGroupName || '未绑定集团'}</td>
                          <td>{deal.ownerDisplayName}</td>
                          <td>
                            <div className="pacta-cell-stack">
                              <span>
                                采 {deal.purchaseCount} / 销 {deal.saleCount}
                                {deal.otherCount > 0 ? ` / 他 ${deal.otherCount}` : ''}
                              </span>
                              {deal.contracts.length > 0 ? (
                                <div className="pacta-group-contract-chips">
                                  {deal.contracts.slice(0, 3).map((c) => {
                                    const pill = directionPill(c)
                                    return (
                                      <button
                                        key={c.legalContractId}
                                        type="button"
                                        className="pacta-contract-chip"
                                        onClick={() => c.folioContractId && onOpenContract(c.folioContractId)}
                                      >
                                        <span className={`pacta-dir-badge pacta-dir-badge--${pill.tone}`}>{pill.short}</span>
                                        <span>{c.contractNumber}</span>
                                      </button>
                                    )
                                  })}
                                  {deal.contracts.length > 3 ? (
                                    <span className="pacta-cell-secondary">等 {deal.contracts.length} 份</span>
                                  ) : null}
                                </div>
                              ) : null}
                            </div>
                          </td>
                          <td className="pacta-cell-secondary">{summarizeDealProgress(deal)}</td>
                          <td>
                            <span className={`pacta-status-tag ${deal.status === 'active' ? 'pacta-status-tag--ok' : ''}`}>
                              {deal.status === 'active' ? '进行中' : '已归档'}
                            </span>
                          </td>
                          <td style={{ textAlign: 'right' }}>
                            <div className="pacta-inline-actions" style={{ justifyContent: 'flex-end' }}>
                              {deal.status === 'active' &&
                              deal.contracts.some(
                                (c) =>
                                  (c.direction === 'purchase' || c.direction === 'sale') &&
                                  c.folioContractId &&
                                  c.status !== 'archived' &&
                                  c.status !== 'terminated',
                              ) ? (
                                <TextAction
                                  icon={<Truck size={13} aria-hidden="true" />}
                                  onClick={() => launchFromDeal(deal)}
                                >
                                  排车制单
                                </TextAction>
                              ) : null}
                              <TextAction
                                icon={<Receipt size={13} aria-hidden="true" />}
                                onClick={() => onOpenOtherCostsForDeal(deal.id)}
                              >
                                杂费{deal.otherCostCount > 0 ? `(${deal.otherCostCount})` : ''}
                              </TextAction>
                              {deal.status === 'active' ? (
                                <>
                                  <TextAction
                                    className="pacta-row-secondary-action"
                                    icon={<Pencil size={13} aria-hidden="true" />}
                                    onClick={() => openEditModal(deal)}
                                  >
                                    编辑
                                  </TextAction>
                                  <TextAction
                                    className="pacta-row-secondary-action"
                                    icon={<Archive size={13} aria-hidden="true" />}
                                    onClick={() => void handleArchiveDeal(deal)}
                                  >
                                    归档
                                  </TextAction>
                                  {deal.canDelete ? (
                                    <TextAction
                                      danger
                                      className="pacta-row-secondary-action"
                                      icon={<Trash2 size={13} aria-hidden="true" />}
                                      onClick={() => void handleDeleteDeal(deal)}
                                    >
                                      删除
                                    </TextAction>
                                  ) : null}
                                </>
                              ) : null}
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </ScrollArea>
            ) : (
              <div className="pacta-deal-tree-shell">
                <div className="pacta-deal-tree-mobile-tabs" role="tablist" aria-label="树状归组切换">
                  <Button
                    role="tab"
                    aria-selected={mobilePane === 'tree'}
                    variant={mobilePane === 'tree' ? 'primary' : 'secondary'}
                    onClick={() => setMobilePane('tree')}
                  >
                    合同归组（{filteredDeals.length}）
                  </Button>
                  <Button
                    role="tab"
                    aria-selected={mobilePane === 'pool'}
                    variant={mobilePane === 'pool' ? 'primary' : 'secondary'}
                    onClick={() => setMobilePane('pool')}
                  >
                    待归组合同（{filteredUngrouped.length}）
                  </Button>
                </div>

                <div className="pacta-deal-tree-grid" data-mobile-pane={mobilePane}>
                  <section
                    aria-label="待归组合同池"
                    className={`pacta-deal-tree-pool${dragOverTarget === '__pool__' ? ' is-drop-target' : ''}`}
                    onDragOver={(event) => {
                      event.preventDefault()
                      event.dataTransfer.dropEffect = 'move'
                      if (dragOverTarget !== '__pool__') setDragOverTarget('__pool__')
                    }}
                    onDragLeave={(event) => {
                      if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                        if (dragOverTarget === '__pool__') setDragOverTarget(null)
                      }
                    }}
                    onDrop={handleDropOnPool}
                  >
                    <div className="pacta-deal-tree-pool__head">
                      <strong>待归组合同（{filteredUngrouped.length}）</strong>
                    </div>
                    {filteredUngrouped.length === 0 ? (
                      <div className="pacta-cell-secondary" style={{ padding: '16px 0' }}>
                        暂无待归组合同，拖动右侧合同到此可移出归组
                      </div>
                    ) : (
                      <ul className="pacta-deal-tree-list">
                        {filteredUngrouped.map((contract) => {
                          const pill = directionPill(contract)
                          const busy = movingContractId === contract.legalContractId
                          return (
                            <li
                              key={contract.legalContractId}
                              draggable={!busy}
                              onDragStart={(e) => handleDragStart(e, contract)}
                              onDragEnd={() => { setDraggingContractId(null); setDragOverTarget(null) }}
                              className="pacta-deal-tree-card"
                            >
                              <div className="pacta-deal-tree-card__main">
                                <GripVertical size={14} aria-hidden="true" />
                                <span className={`pacta-dir-badge pacta-dir-badge--${pill.tone}`}>{pill.short}</span>
                                <div className="pacta-cell-stack">
                                  <TextAction onClick={() => contract.folioContractId && onOpenContract(contract.folioContractId)}>
                                    <strong>{contract.title}</strong>
                                  </TextAction>
                                  <span className="pacta-cell-secondary">
                                    {contract.contractNumber}
                                    {contract.partyName ? ` · ${contract.partyName}` : ''}
                                  </span>
                                </div>
                              </div>
                              <div className="pacta-inline-actions">
                                {(contract.direction === 'purchase' || contract.direction === 'sale') &&
                                contract.folioContractId &&
                                contract.status !== 'archived' &&
                                contract.status !== 'terminated' ? (
                                  <TextAction
                                    icon={<Truck size={13} aria-hidden="true" />}
                                    onClick={() => launchFromGroupedContract(contract, 'dispatch')}
                                  >
                                    排车制单
                                  </TextAction>
                                ) : null}
                                <TextAction
                                  onClick={() => {
                                    setAssignTarget(contract)
                                    setAssignDealId(activeDeals[0]?.id ?? '')
                                  }}
                                >
                                  归组
                                </TextAction>
                              </div>
                            </li>
                          )
                        })}
                      </ul>
                    )}
                  </section>

                  <section aria-label="合同归组树" className="pacta-deal-tree-canvas">
                    {filteredDeals.length === 0 ? (
                      <EmptyState title="暂无合同归组" message="点击右上角「新建合同归组」，再拖入合同。" />
                    ) : (
                      <div className="pacta-deal-tree-branches">
                        {filteredDeals.map((deal) => {
                          const collapsed = collapsedIds.has(deal.id)
                          const isActive = deal.status === 'active'
                          const isTarget = dragOverTarget === deal.id
                          return (
                            <div
                              key={deal.id}
                              className={`pacta-deal-branch${isTarget ? ' is-drop-target' : ''}`}
                              onDragOver={(event) => {
                                if (!isActive) return
                                event.preventDefault()
                                event.dataTransfer.dropEffect = 'move'
                                if (dragOverTarget !== deal.id) setDragOverTarget(deal.id)
                              }}
                              onDragLeave={(event) => {
                                if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
                                  if (dragOverTarget === deal.id) setDragOverTarget(null)
                                }
                              }}
                              onDrop={(event) => handleDropOnDeal(event, deal)}
                            >
                              <div className="pacta-deal-branch__head">
                                <button
                                  type="button"
                                  className="pacta-deal-branch__toggle"
                                  aria-expanded={!collapsed}
                                  onClick={() => toggleCollapse(deal.id)}
                                >
                                  {collapsed ? <ChevronRight size={15} /> : <ChevronDown size={15} />}
                                  {collapsed ? <FolderKanban size={15} /> : <FolderOpen size={15} />}
                                </button>
                                <div className="pacta-cell-stack" style={{ flex: 1 }}>
                                  <div>
                                    <strong>{deal.name}</strong>{' '}
                                    <span className="pacta-row-code">{deal.code}</span>
                                    {deal.tradeType ? <span className="pacta-cell-secondary"> · {deal.tradeType}</span> : null}
                                  </div>
                                  <div className="pacta-cell-secondary">
                                    {deal.customerGroupName || '未绑定集团'} · 负责人 {deal.ownerDisplayName} · 采 {deal.purchaseCount} / 销 {deal.saleCount} · {summarizeDealProgress(deal)}
                                  </div>
                                </div>
                                <div className="pacta-inline-actions">
                                  <TextAction onClick={() => onOpenOtherCostsForDeal(deal.id)}>杂费</TextAction>
                                  {isActive ? (
                                    <TextAction onClick={() => openEditModal(deal)}>编辑</TextAction>
                                  ) : null}
                                </div>
                              </div>

                              {!collapsed ? (
                                <div className="pacta-deal-branch__children">
                                  {deal.contracts.length === 0 ? (
                                    <div className="pacta-cell-secondary" style={{ padding: '6px 0' }}>
                                      暂无合同，从左侧拖入即可归组
                                    </div>
                                  ) : (
                                    deal.contracts.map((contract) => {
                                      const pill = directionPill(contract)
                                      const draggable = isActive && contract.status !== 'archived' && contract.status !== 'terminated'
                                      return (
                                        <div
                                          key={contract.legalContractId}
                                          draggable={draggable}
                                          onDragStart={(e) => handleDragStart(e, contract)}
                                          onDragEnd={() => { setDraggingContractId(null); setDragOverTarget(null) }}
                                          className="pacta-deal-leaf"
                                        >
                                          <div className="pacta-deal-tree-card__main">
                                            {draggable ? <GripVertical size={13} aria-hidden="true" /> : null}
                                            <span className={`pacta-dir-badge pacta-dir-badge--${pill.tone}`}>{pill.short}</span>
                                            <TextAction onClick={() => contract.folioContractId && onOpenContract(contract.folioContractId)}>
                                              <strong>{contract.title}</strong>
                                            </TextAction>
                                            <span className="pacta-cell-secondary">
                                              {contract.contractNumber}
                                              {contract.partyName ? ` · ${contract.partyName}` : ''}
                                            </span>
                                          </div>
                                          <div className="pacta-inline-actions">
                                            {(contract.direction === 'purchase' || contract.direction === 'sale') &&
                                            contract.folioContractId &&
                                            contract.status !== 'archived' &&
                                            contract.status !== 'terminated' ? (
                                              <TextAction
                                                icon={<Truck size={13} aria-hidden="true" />}
                                                onClick={() => launchFromGroupedContract(contract, 'dispatch')}
                                              >
                                                排车制单
                                              </TextAction>
                                            ) : null}
                                            {draggable ? (
                                              <TextAction
                                                icon={<Unlink size={13} aria-hidden="true" />}
                                                onClick={() => void moveContract(contract, null)}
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
            )}
          </Panel>
        ) : null}
      </Stack>

      <Modal
        open={Boolean(dealModal)}
        mobilePresentation="sheet"
        title={dealModal?.mode === 'edit' ? '编辑合同归组' : '新建合同归组'}
        onClose={() => setDealModal(null)}
      >
        <Stack>
          <FormGrid>
            <Field
              label="归组名称"
              required
              value={dealName}
              onChange={setDealName}
              placeholder="如：正新集团 · 薯条业务"
            />
            <SelectField
              label="贸易类型"
              value={dealTradeType}
              onChange={setDealTradeType}
              options={tradeTypes.map((t) => ({ value: t, label: t }))}
              emptyLabel="未分类"
            />
            <SelectField
              label="客户集团"
              value={dealGroupId}
              onChange={setDealGroupId}
              options={catalog.groups.map((g) => ({ value: g.id, label: g.name }))}
              emptyLabel="不绑定集团"
            />
            {isAdmin ? (
              <SelectField
                label="负责人"
                value={dealOwnerId}
                onChange={setDealOwnerId}
                options={owners.map((o) => ({ value: o.authUserId, label: o.displayName }))}
                showEmptyOption={false}
              />
            ) : null}
          </FormGrid>
          <ModalActions>
            <Button onClick={() => setDealModal(null)}>取消</Button>
            <Button variant="primary" loading={savingDeal} onClick={() => void handleSaveDeal()}>
              保存
            </Button>
          </ModalActions>
        </Stack>
      </Modal>

      <Modal
        open={Boolean(assignTarget)}
        mobilePresentation="sheet"
        title={assignTarget ? `调整归组 · ${assignTarget.contractNumber}` : '调整归组'}
        onClose={() => setAssignTarget(null)}
      >
        <Stack>
          <SelectField
            label="目标合同归组"
            value={assignDealId}
            onChange={setAssignDealId}
            options={activeDeals.map((d) => ({ value: d.id, label: `${d.name}（${d.code}）` }))}
            emptyLabel="移出归组（待归组）"
          />
          <ModalActions>
            <Button onClick={() => setAssignTarget(null)}>取消</Button>
            <Button variant="primary" loading={savingAssign} onClick={() => void handleConfirmAssign()}>
              确认归组
            </Button>
          </ModalActions>
        </Stack>
      </Modal>

      {confirmDialog}
    </Page>
  )
}
