import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type DragEvent } from 'react'
import {
  Archive,
  ChevronDown,
  ChevronRight,
  Eye,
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
  Users,
} from 'lucide-react'
import { isReadOnlyPreviewActive } from '@trada/shared/browserTransport'
import { ChoiceSelectControl } from '@trada/ui/choiceSelect'
import { Button, CopyButton, SegmentedControl, TextAction } from '@trada/ui/controls'
import { FloatingPopover } from '@trada/ui/floating'
import { SearchField, SelectField } from '@trada/ui/form'
import { PageActions, Stack } from '@trada/ui/layout'
import { EmptyState, ErrorState, LoadingState, MicroStatus } from '@trada/ui/states'
import { Modal, ModalActions, Page, Panel, useConfirmDialog } from '@trada/ui/surfaces'
import {
  DataTable,
  TableFilterDateRange,
  TableFilterOptions,
  TableToolbar,
  type DataTableColumn,
  type DataTableRowClickMeta,
  type DataTableRowGroupSegment,
  type TableActiveFilter,
  type TableDateRangeFilterValue,
  type TableSortState,
} from '@trada/ui/table'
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
import { formatPactaDate, formatPactaDateTime } from '../utils/format'
import {
  DealDetailTabPanel,
  NewDealTabPanel,
  dealDirectionPill as directionPill,
  summarizeDealProgress,
} from './DealTabPanels'

type DealGroupBy = 'none' | 'ownEntity' | 'group' | 'tradeType' | 'owner' | 'status'
type DealSortField = 'code' | 'deal' | 'tradeType' | 'ownEntity' | 'group' | 'owner' | 'contracts' | 'createdAt' | 'status'

const DEFAULT_DEAL_SORT: TableSortState = { field: 'createdAt', direction: 'desc' }
const DESC_FIRST_DEAL_SORT_FIELDS = new Set<string>(['createdAt', 'contracts'])

const DEAL_GROUP_OPTIONS: Array<{ value: DealGroupBy; label: string }> = [
  { value: 'none', label: '不分组' },
  { value: 'ownEntity', label: '按我方主体' },
  { value: 'group', label: '按往来集团' },
  { value: 'tradeType', label: '按贸易类型' },
  { value: 'owner', label: '按负责人' },
  { value: 'status', label: '按状态' },
]

function isDuplicateReference(primary: string, ref: string): boolean {
  const normPrimary = primary.replace(/\s+/g, '').toLowerCase()
  const normRef = ref.replace(/\s+/g, '').toLowerCase()
  return Boolean(normRef && normPrimary.includes(normRef))
}

function getDealOwnEntityNames(deal: PactaDealSummary): string[] {
  const names = new Set<string>()
  for (const contract of deal.contracts) {
    const raw = contract.ownEntityName?.trim()
    if (!raw) continue
    for (const part of raw.split('、')) {
      const trimmed = part.trim()
      if (trimmed) names.add(trimmed)
    }
  }
  return [...names]
}

function compareDealsByField(left: PactaDealSummary, right: PactaDealSummary, field: DealSortField): number {
  switch (field) {
    case 'code':
      return left.code.localeCompare(right.code, 'zh-Hans-CN')
    case 'deal':
      return left.name.localeCompare(right.name, 'zh-Hans-CN') || left.code.localeCompare(right.code)
    case 'tradeType':
      return (left.tradeType ?? '').localeCompare(right.tradeType ?? '', 'zh-Hans-CN')
    case 'ownEntity':
      return getDealOwnEntityNames(left).join('、').localeCompare(getDealOwnEntityNames(right).join('、'), 'zh-Hans-CN')
    case 'group':
      return (left.customerGroupName ?? '').localeCompare(right.customerGroupName ?? '', 'zh-Hans-CN')
    case 'owner':
      return left.ownerDisplayName.localeCompare(right.ownerDisplayName, 'zh-Hans-CN')
    case 'contracts':
      return left.contracts.length - right.contracts.length
    case 'createdAt':
      return (left.createdAt ?? '').localeCompare(right.createdAt ?? '') || left.code.localeCompare(right.code)
    case 'status':
      return left.status.localeCompare(right.status)
  }
}

function getDealGroupInfo(deal: PactaDealSummary, groupBy: Exclude<DealGroupBy, 'none'>): { key: string; label: string } {
  switch (groupBy) {
    case 'ownEntity': {
      const label = getDealOwnEntityNames(deal).join('、') || '未填我方主体'
      return { key: `ownEntity:${label}`, label }
    }
    case 'group': {
      const label = deal.customerGroupName?.trim() || '未绑定集团'
      return { key: `group:${deal.customerGroupId ?? '__none__'}`, label }
    }
    case 'tradeType': {
      const label = deal.tradeType?.trim() || '未设贸易类型'
      return { key: `tradeType:${label}`, label }
    }
    case 'owner': {
      const label = deal.ownerDisplayName || '未指定负责人'
      return { key: `owner:${deal.ownerAuthUserId}`, label }
    }
    case 'status': {
      const label = deal.status === 'active' ? '进行中' : '已归档'
      return { key: `status:${deal.status}`, label }
    }
  }
}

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
  const [tradeTypeFilter, setTradeTypeFilter] = useState<string[]>([])
  const [ownEntityFilter, setOwnEntityFilter] = useState<string[]>([])
  const [groupFilter, setGroupFilter] = useState<string[]>([])
  const [ownerFilter, setOwnerFilter] = useState<string[]>([])
  const [createdDateFilter, setCreatedDateFilter] = useState<TableDateRangeFilterValue | null>(null)
  const [sort, setSort] = useState<TableSortState>(DEFAULT_DEAL_SORT)
  const [groupBy, setGroupBy] = useState<DealGroupBy>('none')
  const [collapsedTableGroups, setCollapsedTableGroups] = useState<Set<string>>(() => new Set())
  const [contextMenu, setContextMenu] = useState<{
    deal: PactaDealSummary
    point: { x: number; y: number }
    initialFocus: boolean
  } | null>(null)
  const contextMenuAnchorRef = useRef<HTMLElement | null>(null)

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
  const [tabsActionsSlot, setTabsActionsSlot] = useState<HTMLDivElement | null>(null)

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

  const dealFilterOptions = useMemo(() => {
    const tradeTypeMap = new Map<string, string>()
    const ownEntityMap = new Map<string, string>()
    const groupMap = new Map<string, string>()
    const ownerMap = new Map<string, string>()
    for (const d of deals) {
      if (d.tradeType) tradeTypeMap.set(d.tradeType, d.tradeType)
      for (const name of getDealOwnEntityNames(d)) {
        ownEntityMap.set(name, name)
      }
      if (d.customerGroupId && d.customerGroupName) groupMap.set(d.customerGroupId, d.customerGroupName)
      if (d.ownerAuthUserId && d.ownerDisplayName) ownerMap.set(d.ownerAuthUserId, d.ownerDisplayName)
    }
    return {
      tradeTypes: [...tradeTypeMap.entries()].map(([value, label]) => ({ value, label })),
      ownEntities: [...ownEntityMap.entries()].map(([value, label]) => ({ value, label })),
      groups: [...groupMap.entries()].map(([value, label]) => ({ value, label })),
      owners: [...ownerMap.entries()].map(([value, label]) => ({ value, label })),
    }
  }, [deals])

  const hasCreatedDateFilter = Boolean(
    createdDateFilter?.empty || createdDateFilter?.from?.trim() || createdDateFilter?.to?.trim(),
  )

  const filteredDeals = useMemo(() => {
    const createdFrom = createdDateFilter?.from?.trim() || ''
    const createdTo = createdDateFilter?.to?.trim() || ''
    const createdEmpty = Boolean(createdDateFilter?.empty)
    return deals.filter((deal) => {
      if (statusFilter === 'active' && deal.status !== 'active') return false
      if (statusFilter === 'closed' && deal.status !== 'closed') return false
      if (tradeTypeFilter.length && (!deal.tradeType || !tradeTypeFilter.includes(deal.tradeType))) return false
      if (ownEntityFilter.length && !getDealOwnEntityNames(deal).some((n) => ownEntityFilter.includes(n))) return false
      if (groupFilter.length && (!deal.customerGroupId || !groupFilter.includes(deal.customerGroupId))) return false
      if (ownerFilter.length && !ownerFilter.includes(deal.ownerAuthUserId)) return false
      if (createdEmpty || createdFrom || createdTo) {
        const dateStr = deal.createdAt ? formatPactaDate(deal.createdAt) : ''
        const validDate = /^\d{4}-\d{2}-\d{2}$/.test(dateStr) ? dateStr : ''
        if (createdEmpty) {
          if (validDate) return false
        } else {
          if (!validDate) return false
          if (createdFrom && validDate < createdFrom) return false
          if (createdTo && validDate > createdTo) return false
        }
      }
      if (!deferredQuery) return true
      const hay = [
        deal.name,
        deal.code,
        deal.tradeType ?? '',
        ...getDealOwnEntityNames(deal),
        deal.customerGroupName ?? '',
        deal.ownerDisplayName,
        deal.createdAt ? formatPactaDate(deal.createdAt) : '',
        ...deal.contracts.flatMap((c) => [c.title, c.contractNumber, c.folioCode ?? '', c.partyName ?? '', c.ownEntityName ?? '']),
      ]
        .join(' ')
        .toLowerCase()
      return hay.includes(deferredQuery)
    })
  }, [deals, statusFilter, tradeTypeFilter, ownEntityFilter, groupFilter, ownerFilter, createdDateFilter, deferredQuery])

  const sortedDeals = useMemo(() => {
    const list = [...filteredDeals]
    const dir = sort.direction === 'asc' ? 1 : -1
    const field = sort.field as DealSortField
    list.sort((left, right) => {
      if (layout === 'list' && groupBy !== 'none') {
        const leftGroup = getDealGroupInfo(left, groupBy)
        const rightGroup = getDealGroupInfo(right, groupBy)
        const groupCmp = leftGroup.label.localeCompare(rightGroup.label, 'zh-Hans-CN')
        if (groupCmp !== 0) return groupCmp
      }
      const primaryCmp = compareDealsByField(left, right, field) * dir
      if (primaryCmp !== 0) return primaryCmp
      return (right.createdAt ?? '').localeCompare(left.createdAt ?? '') || right.code.localeCompare(left.code)
    })
    return list
  }, [filteredDeals, sort, layout, groupBy])

  const dealGroupCounts = useMemo(() => {
    if (groupBy === 'none') return new Map<string, number>()
    const counts = new Map<string, number>()
    for (const deal of sortedDeals) {
      const info = getDealGroupInfo(deal, groupBy)
      counts.set(info.key, (counts.get(info.key) ?? 0) + 1)
    }
    return counts
  }, [sortedDeals, groupBy])

  const dealRowGroupPath = useCallback(
    (deal: PactaDealSummary): readonly DataTableRowGroupSegment[] => {
      if (groupBy === 'none') return []
      const info = getDealGroupInfo(deal, groupBy)
      const count = dealGroupCounts.get(info.key) ?? 0
      return [{ key: info.key, label: info.label, summary: `${count} 个归组` }]
    },
    [groupBy, dealGroupCounts],
  )

  const handleSort = useCallback((field: string) => {
    setSort((current) => {
      if (current.field === field) {
        return { field, direction: current.direction === 'asc' ? 'desc' : 'asc' }
      }
      return {
        field,
        direction: DESC_FIRST_DEAL_SORT_FIELDS.has(field) ? 'desc' : 'asc',
      }
    })
  }, [])

  const toggleTableGroup = useCallback((groupKey: string) => {
    setCollapsedTableGroups((prev) => {
      const next = new Set(prev)
      if (next.has(groupKey)) next.delete(groupKey)
      else next.add(groupKey)
      return next
    })
  }, [])

  const activeFilters = useMemo<TableActiveFilter[]>(() => {
    const list: TableActiveFilter[] = []
    if (tradeTypeFilter.length) {
      list.push({
        key: 'tradeType',
        label: '贸易类型',
        value: tradeTypeFilter.join('、'),
        onRemove: () => setTradeTypeFilter([]),
      })
    }
    if (ownEntityFilter.length) {
      list.push({
        key: 'ownEntity',
        label: '我方主体',
        value: ownEntityFilter.join('、'),
        onRemove: () => setOwnEntityFilter([]),
      })
    }
    if (groupFilter.length) {
      list.push({
        key: 'group',
        label: '往来集团',
        value: groupFilter.map((v) => dealFilterOptions.groups.find((o) => o.value === v)?.label ?? v).join('、'),
        onRemove: () => setGroupFilter([]),
      })
    }
    if (ownerFilter.length) {
      list.push({
        key: 'owner',
        label: '负责人',
        value: ownerFilter.map((v) => dealFilterOptions.owners.find((o) => o.value === v)?.label ?? v).join('、'),
        onRemove: () => setOwnerFilter([]),
      })
    }
    if (hasCreatedDateFilter) {
      const value = createdDateFilter?.empty
        ? '为空'
        : `${createdDateFilter?.from || '不限'} ~ ${createdDateFilter?.to || '不限'}`
      list.push({
        key: 'createdAt',
        label: '添加日期',
        value,
        onRemove: () => setCreatedDateFilter(null),
      })
    }
    return list
  }, [tradeTypeFilter, ownEntityFilter, groupFilter, ownerFilter, hasCreatedDateFilter, createdDateFilter, dealFilterOptions])

  const resetAllFilters = () => {
    setQuery('')
    setStatusFilter('active')
    setTradeTypeFilter([])
    setOwnEntityFilter([])
    setGroupFilter([])
    setOwnerFilter([])
    setCreatedDateFilter(null)
    setGroupBy('none')
    setCollapsedTableGroups(new Set())
    setSort(DEFAULT_DEAL_SORT)
  }

  const closeContextMenu = useCallback((restoreFocus = true) => {
    if (!restoreFocus) contextMenuAnchorRef.current = null
    setContextMenu(null)
  }, [])

  const openContextMenu = useCallback((deal: PactaDealSummary, meta: DataTableRowClickMeta) => {
    const rect = meta.rowElement.getBoundingClientRect()
    const mouseEvent = meta.trigger === 'pointer' ? (meta.event as { clientX?: number; clientY?: number }) : null
    const pointerX = mouseEvent && typeof mouseEvent.clientX === 'number' && mouseEvent.clientX > 0 ? mouseEvent.clientX : rect.left + rect.width / 2
    const pointerY = mouseEvent && typeof mouseEvent.clientY === 'number' && mouseEvent.clientY > 0 ? mouseEvent.clientY : rect.bottom
    contextMenuAnchorRef.current = meta.rowElement
    setContextMenu({
      deal,
      point: { x: pointerX, y: pointerY },
      initialFocus: meta.trigger === 'keyboard',
    })
  }, [])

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
        actionsRef={setTabsActionsSlot}
        actions={
          activeTab === 'list' ? (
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
          ) : undefined
        }
      />

      <div hidden={activeTab !== 'list'} style={activeTab === 'list' ? undefined : { display: 'none' }}>
        <Page title="合同归组">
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
              activeFilters={activeFilters}
              summary={`${sortedDeals.length} 个归组 · 待归组合同 ${ungroupedContracts.length} 份`}
              onReset={query || statusFilter !== 'active' || activeFilters.length || groupBy !== 'none' ? resetAllFilters : undefined}
            >
              <SearchField
                ariaLabel="搜索合同归组"
                placeholder="搜索归组名称、编号、客户集团、负责人或合同号"
                value={query}
                onValueChange={setQuery}
              />
              {layout === 'list' ? (
                <ChoiceSelectControl
                  ariaLabel="分组方式"
                  label="分组方式"
                  options={DEAL_GROUP_OPTIONS}
                  selectedValues={[groupBy]}
                  showEmptyOption={false}
                  onSelectedValuesChange={(values) => {
                    const next = (values[0] as DealGroupBy) ?? 'none'
                    setGroupBy(next)
                    setCollapsedTableGroups(new Set())
                  }}
                  sortOptions={false}
                />
              ) : null}
            </TableToolbar>

            {layout === 'list' ? (
              <>
                <DataTable<PactaDealSummary>
                  ariaLabel="合同归组列表"
                  tableClassName="pacta-centered-header-table"
                  rows={sortedDeals}
                  rowKey={(deal) => deal.id}
                  stickyFirstColumn
                  sort={sort}
                  onSort={handleSort}
                  rowGroupPath={groupBy === 'none' ? undefined : dealRowGroupPath}
                  collapsedGroupKeys={collapsedTableGroups}
                  onToggleGroup={toggleTableGroup}
                  onRowClick={(deal) => openDealTab(deal.id)}
                  onRowContextMenu={openContextMenu}
                  rowPopupState={(deal) => ({
                    hasPopup: 'menu',
                    expanded: contextMenu?.deal.id === deal.id,
                    controls: contextMenu?.deal.id === deal.id ? 'pacta-deal-row-menu' : undefined,
                  })}
                  getRowProps={(deal) => ({
                    'data-menu-open': contextMenu?.deal.id === deal.id ? true : undefined,
                  })}
                  emptyTitle={query || activeFilters.length ? '没有匹配的合同归组' : '暂无合同归组'}
                  emptyMessage="点击右上角「新建合同归组」创建业务归组，并关联上下游采销合同。"
                  emptyAction={
                    query || activeFilters.length || statusFilter !== 'active' || groupBy !== 'none' ? (
                      <Button onClick={resetAllFilters}>清除筛选</Button>
                    ) : undefined
                  }
                  columns={[
                    {
                      key: 'code',
                      title: '系统编号',
                      width: 'identity',
                      pixelWidth: 148,
                      minWidth: 136,
                      sortField: 'code',
                      render: (deal) => (
                        <span className="pacta-code-inline">
                          <span className="pacta-row-code pacta-cell-primary">{deal.code}</span>
                          <CopyButton
                            iconOnly
                            label={`复制归组编号 ${deal.code}`}
                            value={deal.code}
                          />
                        </span>
                      ),
                    },
                    {
                      key: 'deal',
                      title: '归组名称',
                      width: 'wide-content',
                      minWidth: 184,
                      sortField: 'deal',
                      render: (deal) => (
                        <TextAction
                          onClick={(event) => {
                            event.stopPropagation()
                            openDealTab(deal.id)
                          }}
                        >
                          <strong className="pacta-cell-primary">{deal.name}</strong>
                        </TextAction>
                      ),
                    },
                    {
                      key: 'tradeType',
                      title: '贸易类型',
                      width: 'status',
                      minWidth: 100,
                      sortField: 'tradeType',
                      filterActive: tradeTypeFilter.length > 0,
                      filterAriaLabel: '贸易类型筛选',
                      filterControl: ({ close }) => (
                        <TableFilterOptions
                          label="贸易类型"
                          options={dealFilterOptions.tradeTypes}
                          value={tradeTypeFilter}
                          onChange={setTradeTypeFilter}
                          allowMultiSelect
                          onRequestClose={close}
                        />
                      ),
                      render: (deal) => deal.tradeType || '—',
                    },
                    {
                      key: 'ownEntity',
                      title: '我方主体',
                      width: 'content',
                      pixelWidth: 168,
                      minWidth: 144,
                      sortField: 'ownEntity',
                      filterActive: ownEntityFilter.length > 0,
                      filterAriaLabel: ownEntityFilter.length > 0 ? '按我方主体筛选，已筛选' : '按我方主体筛选',
                      filterTitle: ownEntityFilter.length > 0 ? '我方主体已筛选' : '按我方主体筛选',
                      filterControl: ({ close }) => (
                        <TableFilterOptions
                          label="我方主体"
                          options={dealFilterOptions.ownEntities}
                          value={ownEntityFilter}
                          onChange={setOwnEntityFilter}
                          allowMultiSelect
                          onRequestClose={close}
                        />
                      ),
                      render: (deal) => {
                        const names = getDealOwnEntityNames(deal)
                        return names.length ? names.join('、') : '—'
                      },
                    },
                    {
                      key: 'group',
                      title: '往来集团',
                      width: 'content',
                      minWidth: 148,
                      sortField: 'group',
                      filterActive: groupFilter.length > 0,
                      filterAriaLabel: groupFilter.length > 0 ? '按往来集团筛选，已筛选' : '按往来集团筛选',
                      filterTitle: groupFilter.length > 0 ? '往来集团已筛选' : '按往来集团筛选',
                      filterIcon: <Users aria-hidden="true" size={14} strokeWidth={2} />,
                      filterControl: ({ close }) => (
                        <TableFilterOptions
                          label="往来集团"
                          options={dealFilterOptions.groups}
                          value={groupFilter}
                          onChange={setGroupFilter}
                          allowMultiSelect
                          onRequestClose={close}
                        />
                      ),
                      render: (deal) => deal.customerGroupName || '未绑定集团',
                    },
                    {
                      key: 'owner',
                      title: '负责人',
                      width: 'status',
                      minWidth: 100,
                      sortField: 'owner',
                      filterActive: ownerFilter.length > 0,
                      filterAriaLabel: '负责人筛选',
                      filterControl: ({ close }) => (
                        <TableFilterOptions
                          label="负责人"
                          options={dealFilterOptions.owners}
                          value={ownerFilter}
                          onChange={setOwnerFilter}
                          allowMultiSelect
                          onRequestClose={close}
                        />
                      ),
                      render: (deal) => deal.ownerDisplayName,
                    },
                    {
                      key: 'contracts',
                      title: '上下游合同',
                      width: 'wide-content',
                      minWidth: 210,
                      sortField: 'contracts',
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
                      key: 'createdAt',
                      title: '添加日期',
                      width: 'date',
                      minWidth: 132,
                      sortField: 'createdAt',
                      filterActive: hasCreatedDateFilter,
                      filterAriaLabel: '添加日期筛选',
                      filterControl: () => (
                        <TableFilterDateRange
                          value={createdDateFilter}
                          onChange={setCreatedDateFilter}
                          onClear={() => setCreatedDateFilter(null)}
                        />
                      ),
                      render: (deal) => (
                        <span
                          className="pacta-cell-secondary"
                          title={deal.createdAt ? formatPactaDateTime(deal.createdAt) : undefined}
                        >
                          {formatPactaDate(deal.createdAt)}
                        </span>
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
                      sortField: 'status',
                      render: (deal) => (
                        <MicroStatus tone={deal.status === 'active' ? 'ok' : 'neutral'}>
                          {deal.status === 'active' ? '进行中' : '已归档'}
                        </MicroStatus>
                      ),
                    },
                  ] satisfies DataTableColumn<PactaDealSummary>[]}
                />
                <FloatingPopover
                  id="pacta-deal-row-menu"
                  className="pacta-row-context-menu"
                  exclusiveGroup="pacta-row-actions"
                  anchorPoint={contextMenu?.point ?? { x: 0, y: 0 }}
                  open={Boolean(contextMenu)}
                  initialFocus={Boolean(contextMenu?.initialFocus)}
                  returnFocusRef={contextMenuAnchorRef}
                  mobileSheet
                  role="menu"
                  width={236}
                  label={contextMenu ? `合同归组 ${contextMenu.deal.code} 操作` : '合同归组操作'}
                  onClose={() => closeContextMenu(true)}
                >
                  {contextMenu ? (
                    <>
                      <div className="pacta-row-context-menu__header">
                        <strong>{contextMenu.deal.name}</strong>
                        <span>
                          {contextMenu.deal.code} · {contextMenu.deal.status === 'active' ? '进行中' : '已归档'}
                        </span>
                      </div>
                      <div className="pacta-row-context-menu__actions">
                        <Button
                          role="menuitem"
                          variant="secondary"
                          icon={<Eye size={14} aria-hidden="true" />}
                          onClick={() => {
                            const targetId = contextMenu.deal.id
                            closeContextMenu(false)
                            openDealTab(targetId)
                          }}
                        >
                          查看归组详情
                        </Button>
                        {contextMenu.deal.status === 'active' &&
                        contextMenu.deal.contracts.some(
                          (c) =>
                            (c.direction === 'purchase' || c.direction === 'sale') &&
                            c.folioContractId &&
                            c.status !== 'archived' &&
                            c.status !== 'terminated',
                        ) ? (
                          <Button
                            role="menuitem"
                            variant="secondary"
                            icon={<Truck size={14} aria-hidden="true" />}
                            onClick={() => {
                              const target = contextMenu.deal
                              closeContextMenu(false)
                              launchFromDeal(target)
                            }}
                          >
                            排车制单
                          </Button>
                        ) : null}
                        <Button
                          role="menuitem"
                          variant="secondary"
                          icon={<Receipt size={14} aria-hidden="true" />}
                          onClick={() => {
                            const targetId = contextMenu.deal.id
                            closeContextMenu(false)
                            onOpenOtherCostsForDeal(targetId)
                          }}
                        >
                          杂费{contextMenu.deal.otherCostCount > 0 ? `(${contextMenu.deal.otherCostCount})` : ''}
                        </Button>
                        {contextMenu.deal.status === 'active' && !readOnlyPreview ? (
                          <>
                            <Button
                              role="menuitem"
                              variant="secondary"
                              icon={<Pencil size={14} aria-hidden="true" />}
                              onClick={() => {
                                const targetId = contextMenu.deal.id
                                closeContextMenu(false)
                                openDealTab(targetId, { editMode: true })
                              }}
                            >
                              编辑归组
                            </Button>
                            <Button
                              role="menuitem"
                              variant="secondary"
                              icon={<Archive size={14} aria-hidden="true" />}
                              onClick={() => {
                                const target = contextMenu.deal
                                closeContextMenu(false)
                                void handleArchiveDeal(target)
                              }}
                            >
                              归档归组
                            </Button>
                            {contextMenu.deal.canDelete ? (
                              <Button
                                role="menuitem"
                                variant="danger-subtle"
                                icon={<Trash2 size={14} aria-hidden="true" />}
                                onClick={() => {
                                  const target = contextMenu.deal
                                  closeContextMenu(false)
                                  void handleDeleteDeal(target)
                                }}
                              >
                                删除空归组
                              </Button>
                            ) : null}
                          </>
                        ) : null}
                      </div>
                    </>
                  ) : null}
                </FloatingPopover>
              </>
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
                                    {[
                                      !isDuplicateReference(contract.title, contract.contractNumber) ? contract.contractNumber : null,
                                      contract.ownEntityName,
                                      contract.partyName,
                                      contract.createdAt ? formatPactaDate(contract.createdAt) : null,
                                    ]
                                      .filter(Boolean)
                                      .join(' · ')}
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
                    {sortedDeals.length === 0 ? (
                      <EmptyState title="暂无合同归组" message="点击右上角「新建合同归组」，再拖入合同。" />
                    ) : (
                      <div className="pacta-deal-tree-branches">
                        {sortedDeals.map((deal) => {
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
                                    </TextAction>
                                    {!isDuplicateReference(deal.name, deal.code) ? (
                                      <>
                                        {' '}
                                        <span className="pacta-row-code">{deal.code}</span>
                                      </>
                                    ) : null}
                                    {deal.tradeType ? <span className="pacta-cell-secondary"> · {deal.tradeType}</span> : null}
                                  </div>
                                  <div className="pacta-cell-secondary">
                                    {deal.customerGroupName || '未绑定集团'} · 负责人 {deal.ownerDisplayName} · 添加于 {formatPactaDate(deal.createdAt)} · 采 {deal.purchaseCount} / 销 {deal.saleCount} · {summarizeDealProgress(deal)}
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
                                              {[
                                                !isDuplicateReference(contract.title, contract.contractNumber) ? contract.contractNumber : null,
                                                contract.ownEntityName,
                                                contract.partyName,
                                              ]
                                                .filter(Boolean)
                                                .join(' · ')}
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
                active={isCurrent}
                actionsSlot={tabsActionsSlot}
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
              active={isCurrent}
              actionsSlot={tabsActionsSlot}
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
