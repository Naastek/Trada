import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type DragEvent } from 'react'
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
import { isReadOnlyPreviewActive } from '@trada/shared/browserTransport'
import { Button, SegmentedControl, TextAction } from '@trada/ui/controls'
import { SearchField, SelectField } from '@trada/ui/form'
import { PageActions, Stack, TableActions } from '@trada/ui/layout'
import { EmptyState, ErrorState, LoadingState, MicroStatus } from '@trada/ui/states'
import { Modal, ModalActions, Page, Panel, useConfirmDialog } from '@trada/ui/surfaces'
import { DataTable, TableToolbar, type DataTableColumn } from '@trada/ui/table'
import { DocumentTabsBar, type WorkspaceTab } from '@trada/ui/workspaceTabs'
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
import {
  DealDetailTabPanel,
  NewDealTabPanel,
  dealDirectionPill as directionPill,
  summarizeDealProgress,
} from './DealTabPanels'

type OpenDealTab =
  | {
      tabId: string
      kind: 'detail'
      dealId: string
      label: string
      dirty: boolean
      enterEditMode: boolean
    }
  | {
      tabId: string
      kind: 'new'
      defaultLabel: string
      label: string
      dirty: boolean
    }

function formatDealTabLabel(deal: Pick<PactaDealSummary, 'name' | 'code'> | null, fallbackId: string): string {
  if (!deal) return `归组 · ${fallbackId.slice(0, 8)}`
  return deal.name.trim() || deal.code || `归组 · ${fallbackId.slice(0, 8)}`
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
  const readOnlyPreview = isReadOnlyPreviewActive()
  const [payload, setPayload] = useState<PactaDealsPayload | null>(() => pactaDealsCache.read())
  const [loading, setLoading] = useState(() => !pactaDealsCache.read())
  const [error, setError] = useState('')
  const [layout, setLayout] = useState<'list' | 'tree'>('list')
  const [statusFilter, setStatusFilter] = useState<'active' | 'closed' | 'all'>('active')
  const [query, setQuery] = useState('')
  const deferredQuery = useDeferredValue(query.trim().toLowerCase())

  // Multi-document tabs state
  const newTabSeqRef = useRef(0)
  const [openTabs, setOpenTabs] = useState<OpenDealTab[]>([])
  const [activeTab, setActiveTab] = useState<string>('list')

  // Tree drag state
  const [collapsedIds, setCollapsedIds] = useState<Set<string>>(() => new Set())
  const [draggingContractId, setDraggingContractId] = useState<string | null>(null)
  const [dragOverTarget, setDragOverTarget] = useState<string | null>(null)
  const [movingContractId, setMovingContractId] = useState<string | null>(null)
  const [mobilePane, setMobilePane] = useState<'tree' | 'pool'>('tree')

  // Quick assign contract modal (for mobile/keyboard accessibility)
  const [assignTarget, setAssignTarget] = useState<PactaGroupedContract | null>(null)
  const [assignDealId, setAssignDealId] = useState('')
  const [savingAssign, setSavingAssign] = useState(false)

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

  const deals = useMemo(() => payload?.deals ?? [], [payload?.deals])
  const ungroupedContracts = useMemo(() => payload?.ungroupedContracts ?? [], [payload?.ungroupedContracts])
  const owners = payload?.owners ?? []
  const tradeTypes = payload?.tradeTypes ?? ['内贸', '进口', '出口', '转口']

  const dealsById = useMemo(() => {
    const map = new Map<string, PactaDealSummary>()
    for (const d of deals) map.set(d.id, d)
    return map
  }, [deals])

  // Keep open deal tab labels fresh when deals payload updates
  useEffect(() => {
    if (deals.length === 0) return
    setOpenTabs((prev) => {
      let changed = false
      const next = prev.map((tab) => {
        if (tab.kind !== 'detail') return tab
        const deal = dealsById.get(tab.dealId)
        if (!deal) return tab
        const nextLabel = formatDealTabLabel(deal, tab.dealId)
        if (nextLabel === tab.label) return tab
        changed = true
        return { ...tab, label: nextLabel }
      })
      return changed ? next : prev
    })
  }, [deals, dealsById])

  const openDealTab = useCallback(
    (dealId: string, options?: { editMode?: boolean }) => {
      const deal = dealsById.get(dealId) ?? null
      const label = formatDealTabLabel(deal, dealId)
      setOpenTabs((prev) => {
        const existing = prev.find((t) => t.kind === 'detail' && t.dealId === dealId)
        if (existing && existing.kind === 'detail') {
          if (options?.editMode && !existing.enterEditMode) {
            return prev.map((t) =>
              t.kind === 'detail' && t.dealId === dealId ? { ...t, enterEditMode: true } : t,
            )
          }
          return prev
        }
        return [
          ...prev,
          {
            tabId: dealId,
            kind: 'detail',
            dealId,
            label,
            dirty: false,
            enterEditMode: Boolean(options?.editMode),
          },
        ]
      })
      setActiveTab(dealId)
    },
    [dealsById],
  )

  const openNewDealTab = useCallback(() => {
    if (readOnlyPreview) return
    newTabSeqRef.current += 1
    const seq = newTabSeqRef.current
    const tabId = `new-deal-${seq}-${Date.now()}`
    setOpenTabs((prev) => {
      const hasNew = prev.some((t) => t.kind === 'new')
      const defaultLabel = hasNew ? `新建合同归组 #${seq}` : '新建合同归组'
      return [
        ...prev,
        {
          tabId,
          kind: 'new',
          defaultLabel,
          label: defaultLabel,
          dirty: false,
        },
      ]
    })
    setActiveTab(tabId)
  }, [readOnlyPreview])

  const removeTabImmediately = useCallback((tabId: string) => {
    setOpenTabs((prev) => {
      const idx = prev.findIndex((t) => t.tabId === tabId)
      if (idx === -1) return prev
      const remaining = prev.filter((t) => t.tabId !== tabId)
      setActiveTab((cur) => {
        if (cur !== tabId) return cur
        if (remaining.length > 0) {
          const fallback = remaining[Math.max(0, idx - 1)] ?? remaining[0]!
          return fallback.tabId
        }
        return 'list'
      })
      return remaining
    })
  }, [])

  const handleCloseTab = async (tabId: string) => {
    const target = openTabs.find((t) => t.tabId === tabId)
    if (target?.dirty) {
      const ok = await confirm(
        target.kind === 'new'
          ? {
              title: '关闭未保存的新建合同归组？',
              message: '该新建归组标签内有尚未保存的内容，关闭标签将丢弃已填写的数据。',
              impact: [target.label],
              confirmLabel: '放弃内容并关闭',
            }
          : {
              title: '关闭未保存的合同归组编辑？',
              message: '该合同归组标签内有未保存的修改，关闭标签将丢弃这些改动。',
              impact: [target.label],
              confirmLabel: '放弃修改并关闭',
            },
      )
      if (!ok) return
    }
    removeTabImmediately(tabId)
  }

  const handleNewDealCreated = useCallback(
    async (tempTabId: string, saved: PactaDealSummary) => {
      const nextLabel = formatDealTabLabel(saved, saved.id)
      setOpenTabs((prev) => {
        const alreadyOpen = prev.some((t) => t.kind === 'detail' && t.dealId === saved.id)
        if (alreadyOpen) {
          return prev.filter((t) => t.tabId !== tempTabId)
        }
        return prev.map((t) =>
          t.tabId === tempTabId
            ? {
                tabId: saved.id,
                kind: 'detail',
                dealId: saved.id,
                label: nextLabel,
                dirty: false,
                enterEditMode: false,
              }
            : t,
        )
      })
      setActiveTab((cur) => (cur === tempTabId ? saved.id : cur))
      await loadDeals()
      onDataChanged()
    },
    [loadDeals, onDataChanged],
  )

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

  const appliedInitialDealIdRef = useRef<string | null>(null)

  useEffect(() => {
    if (!initialDealId) {
      appliedInitialDealIdRef.current = null
      return
    }
    if (appliedInitialDealIdRef.current === initialDealId) return
    appliedInitialDealIdRef.current = initialDealId
    openDealTab(initialDealId)
    onClearInitialDealId?.()
  }, [initialDealId, openDealTab, onClearInitialDealId])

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
      confirmLabel: '按住永久删除',
      confirmMode: 'hold',
      confirmVariant: 'danger',
    })
    if (!ok) return
    try {
      await api.deleteDeal(deal.id)
      toast('空归组已删除')
      removeTabImmediately(deal.id)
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

  const tabOptions: WorkspaceTab<string>[] = [
    { value: 'list', label: '合同归组', pinned: true },
    ...openTabs.map<WorkspaceTab<string>>((tab) => ({
      value: tab.tabId,
      label: tab.label,
      closable: true,
      dirty: tab.dirty,
    })),
  ]

  return (
    <>
      <DocumentTabsBar
        label="合同归组标签"
        options={tabOptions}
        value={activeTab}
        onChange={setActiveTab}
        onCloseTab={(tabId) => void handleCloseTab(tabId)}
        onAddTab={readOnlyPreview ? undefined : openNewDealTab}
        addTabLabel="新建合同归组"
      />

      <div hidden={activeTab !== 'list'} style={activeTab === 'list' ? undefined : { display: 'none' }}>
        <Page
          title="合同归组"
          action={
            <PageActions>
              <Button icon={<RefreshCw size={14} aria-hidden="true" />} onClick={() => void loadDeals()}>
                刷新
              </Button>
              {!readOnlyPreview ? (
                <Button variant="primary" icon={<Plus size={14} aria-hidden="true" />} onClick={openNewDealTab}>
                  新建合同归组
                </Button>
              ) : null}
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
              <DataTable<PactaDealSummary>
                ariaLabel="合同归组列表"
                rows={filteredDeals}
                rowKey={(deal) => deal.id}
                stickyFirstColumn
                onRowClick={(deal) => openDealTab(deal.id)}
                emptyTitle={query ? '没有匹配的合同归组' : '暂无合同归组'}
                emptyMessage="点击右上角「新建合同归组」创建业务归组，并关联上下游采销合同。"
                columns={[
                  {
                    key: 'deal',
                    title: '归组名称',
                    width: 'identity',
                    minWidth: 196,
                    render: (deal) => (
                      <div className="pacta-cell-stack">
                        <TextAction
                          onClick={(event) => {
                            event.stopPropagation()
                            openDealTab(deal.id)
                          }}
                        >
                          <strong className="pacta-cell-primary">{deal.name}</strong>
                        </TextAction>
                        <span className="pacta-row-code">{deal.code}</span>
                      </div>
                    ),
                  },
                  {
                    key: 'tradeType',
                    title: '贸易类型',
                    width: 'status',
                    minWidth: 92,
                    render: (deal) => deal.tradeType || '—',
                  },
                  {
                    key: 'group',
                    title: '往来集团',
                    width: 'content',
                    minWidth: 140,
                    render: (deal) => deal.customerGroupName || '未绑定集团',
                  },
                  {
                    key: 'owner',
                    title: '负责人',
                    width: 'status',
                    minWidth: 92,
                    render: (deal) => deal.ownerDisplayName,
                  },
                  {
                    key: 'contracts',
                    title: '上下游合同',
                    width: 'wide-content',
                    minWidth: 210,
                    render: (deal) => (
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
                                  onClick={(event) => {
                                    event.stopPropagation()
                                    if (c.folioContractId) onOpenContract(c.folioContractId)
                                  }}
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
                    ),
                  },
                  {
                    key: 'progress',
                    title: '货物执行进度',
                    width: 'content',
                    minWidth: 168,
                    render: (deal) => <span className="pacta-cell-secondary">{summarizeDealProgress(deal)}</span>,
                  },
                  {
                    key: 'status',
                    title: '状态',
                    width: 'status',
                    minWidth: 84,
                    render: (deal) => (
                      <MicroStatus tone={deal.status === 'active' ? 'ok' : 'neutral'}>
                        {deal.status === 'active' ? '进行中' : '已归档'}
                      </MicroStatus>
                    ),
                  },
                  {
                    key: 'actions',
                    title: '操作',
                    width: 'wide-actions',
                    minWidth: 224,
                    align: 'right',
                    resizable: false,
                    render: (deal) => (
                      <TableActions>
                        <TextAction
                          onClick={(event) => {
                            event.stopPropagation()
                            openDealTab(deal.id)
                          }}
                        >
                          详情
                        </TextAction>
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
                            onClick={(event) => {
                              event.stopPropagation()
                              launchFromDeal(deal)
                            }}
                          >
                            排车制单
                          </TextAction>
                        ) : null}
                        <TextAction
                          muted
                          icon={<Receipt size={13} aria-hidden="true" />}
                          onClick={(event) => {
                            event.stopPropagation()
                            onOpenOtherCostsForDeal(deal.id)
                          }}
                        >
                          杂费{deal.otherCostCount > 0 ? `(${deal.otherCostCount})` : ''}
                        </TextAction>
                        {deal.status === 'active' && !readOnlyPreview ? (
                          <>
                            <TextAction
                              muted
                              icon={<Pencil size={13} aria-hidden="true" />}
                              onClick={(event) => {
                                event.stopPropagation()
                                openDealTab(deal.id, { editMode: true })
                              }}
                            >
                              编辑
                            </TextAction>
                            <TextAction
                              muted
                              icon={<Archive size={13} aria-hidden="true" />}
                              onClick={(event) => {
                                event.stopPropagation()
                                void handleArchiveDeal(deal)
                              }}
                            >
                              归档
                            </TextAction>
                            {deal.canDelete ? (
                              <TextAction
                                danger
                                icon={<Trash2 size={13} aria-hidden="true" />}
                                onClick={(event) => {
                                  event.stopPropagation()
                                  void handleDeleteDeal(deal)
                                }}
                              >
                                删除
                              </TextAction>
                            ) : null}
                          </>
                        ) : null}
                      </TableActions>
                    ),
                  },
                ] satisfies DataTableColumn<PactaDealSummary>[]}
              />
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
                                    <TextAction onClick={() => openDealTab(deal.id)}>
                                      <strong>{deal.name}</strong>
                                    </TextAction>{' '}
                                    <span className="pacta-row-code">{deal.code}</span>
                                    {deal.tradeType ? <span className="pacta-cell-secondary"> · {deal.tradeType}</span> : null}
                                  </div>
                                  <div className="pacta-cell-secondary">
                                    {deal.customerGroupName || '未绑定集团'} · 负责人 {deal.ownerDisplayName} · 采 {deal.purchaseCount} / 销 {deal.saleCount} · {summarizeDealProgress(deal)}
                                  </div>
                                </div>
                                <div className="pacta-inline-actions">
                                  <TextAction onClick={() => openDealTab(deal.id)}>详情</TextAction>
                                  <TextAction onClick={() => onOpenOtherCostsForDeal(deal.id)}>杂费</TextAction>
                                  {isActive && !readOnlyPreview ? (
                                    <TextAction onClick={() => openDealTab(deal.id, { editMode: true })}>编辑</TextAction>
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
      </Page>
      </div>

      {openTabs.map((tab) => {
        const isCurrent = activeTab === tab.tabId
        if (tab.kind === 'new') {
          return (
            <div key={tab.tabId} hidden={!isCurrent} style={isCurrent ? undefined : { display: 'none' }}>
              <NewDealTabPanel
                actor={actor}
                catalog={catalog}
                owners={owners}
                tradeTypes={tradeTypes}
                ungroupedContracts={ungroupedContracts}
                onTitleChange={(nextName) => {
                  const nextLabel = nextName || tab.defaultLabel
                  setOpenTabs((prev) =>
                    prev.map((t) =>
                      t.tabId === tab.tabId && t.kind === 'new' && t.label !== nextLabel ? { ...t, label: nextLabel } : t,
                    ),
                  )
                }}
                onDirtyChange={(dirty) =>
                  setOpenTabs((prev) =>
                    prev.map((t) => (t.tabId === tab.tabId && t.dirty !== dirty ? { ...t, dirty } : t)),
                  )
                }
                onCreated={(saved) => handleNewDealCreated(tab.tabId, saved)}
                onCancel={() => void handleCloseTab(tab.tabId)}
              />
            </div>
          )
        }
        return (
          <div key={tab.tabId} hidden={!isCurrent} style={isCurrent ? undefined : { display: 'none' }}>
            <DealDetailTabPanel
              deal={dealsById.get(tab.dealId) ?? null}
              loading={loading}
              actor={actor}
              catalog={catalog}
              owners={owners}
              tradeTypes={tradeTypes}
              ungroupedContracts={ungroupedContracts}
              initialEditMode={tab.enterEditMode}
              onConsumeInitialEditMode={() =>
                setOpenTabs((prev) =>
                  prev.map((t) =>
                    t.tabId === tab.tabId && t.kind === 'detail' && t.enterEditMode ? { ...t, enterEditMode: false } : t,
                  ),
                )
              }
              readOnly={readOnlyPreview}
              movingContractId={movingContractId}
              onDirtyChange={(dirty) =>
                setOpenTabs((prev) =>
                  prev.map((t) => (t.tabId === tab.tabId && t.dirty !== dirty ? { ...t, dirty } : t)),
                )
              }
              onOpenContract={onOpenContract}
              onLaunchOrderEntry={onLaunchOrderEntry}
              onOpenOtherCostsForDeal={onOpenOtherCostsForDeal}
              onArchiveDeal={handleArchiveDeal}
              onDeleteDeal={handleDeleteDeal}
              onMoveContract={moveContract}
              onSaved={async () => {
                await loadDeals()
                onDataChanged()
              }}
            />
          </div>
        )
      })}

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
    </>
  )
}
