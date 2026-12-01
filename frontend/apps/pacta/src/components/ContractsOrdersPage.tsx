import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  Building2,
  Eye,
  FilePenLine,
  FolderInput,
  FolderKanban,
  FolderPlus,
  Pencil,
  Plus,
  RefreshCw,
  Settings,
  Truck,
  Unlink,
  Users,
} from 'lucide-react'
import { stripDuplicateSpecificationSuffix } from '@trada/formdesk-domain/productDisplay'
import { isReadOnlyPreviewActive } from '@trada/shared/browserTransport'
import { ChoiceSelectControl } from '@trada/ui/choiceSelect'
import { Button, CopyButton, SegmentedControl } from '@trada/ui/controls'
import { FloatingPopover } from '@trada/ui/floating'
import { SearchField, SelectField } from '@trada/ui/form'
import { PageActions } from '@trada/ui/layout'
import { ErrorState, LoadingState, MicroStatus } from '@trada/ui/states'
import { Modal, ModalActions, Page, useConfirmDialog } from '@trada/ui/surfaces'
import {
  DataTable,
  TableColumnFilter,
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
import type { ContractEditorContract } from '../../../../integrations/contractEntry'
import { api, ApiError, toast } from '../api'
import { getContractsCache, pactaDealsCache } from '../dataCache'
import type { OrderEntryLaunch } from '../draftLaunch'
import type {
  PactaActor,
  PactaCatalog,
  PactaContractProductProgress,
  PactaContractSummary,
  PactaDealSummary,
  PactaDealsPayload,
  PactaGroupedContract,
} from '../types'
import {
  formatBoxQty,
  formatPactaDate,
  formatPactaDateTime,
  formatQtyPair,
  formatTonQty,
} from '../utils/format'
import { ContractDetailTabPanel } from './ContractDetailTabPanel'
import { DealDirectoryTree, type DealTreeFilter } from './DealDirectoryTree'
import { DealDetailTabPanel, NewDealTabPanel, launchOrderFromDeal } from './DealTabPanels'
import { NewContractTabPanel } from './NewContractTabPanel'

type ContractKindFilter = 'all' | 'sale' | 'purchase'
type QuotaStatusKey = 'normal' | 'low' | 'over' | 'framework'
type ContractGroupBy = 'none' | 'deal' | 'ownEntity' | 'group' | 'counterparty' | 'kind' | 'product' | 'quota'
type ContractSortField =
  | 'code'
  | 'title'
  | 'kind'
  | 'deal'
  | 'ownEntity'
  | 'counterparty'
  | 'product'
  | 'createdAt'
  | 'validity'
  | 'remaining'
  | 'inTransit'

const DEFAULT_CONTRACT_SORT: TableSortState = { field: 'createdAt', direction: 'desc' }
const DESC_FIRST_CONTRACT_SORT_FIELDS = new Set<string>([
  'createdAt',
  'validity',
  'remaining',
  'inTransit',
])

const CONTRACT_GROUP_OPTIONS: Array<{ value: ContractGroupBy; label: string }> = [
  { value: 'none', label: '不分组' },
  { value: 'deal', label: '按合同归组' },
  { value: 'ownEntity', label: '按我方主体' },
  { value: 'group', label: '按往来集团' },
  { value: 'counterparty', label: '按往来主体' },
  { value: 'kind', label: '按合同方向' },
  { value: 'product', label: '按产品' },
  { value: 'quota', label: '按余量状态' },
]

const FALLBACK_ACTOR: PactaActor = {
  authUserId: '',
  username: '',
  displayName: '',
  isPlatformAdmin: false,
  role: 'dispatcher',
  customerGroupIds: [],
  phone: '',
}

const FALLBACK_CATALOG: PactaCatalog = {
  groups: [],
  entities: [],
  serviceCompanies: [],
  customers: [],
  upstreamCompanies: [],
  products: [],
  locations: [],
  shipFromWarehouses: [],
  receivingWarehouses: [],
}

function resolveContractPrimaryTitle(contract: Pick<PactaContractSummary, 'title' | 'originalContractNumber' | 'code'>): string {
  return contract.title.trim() || contract.originalContractNumber?.trim() || contract.code
}

function isDuplicateReference(primary: string, ref: string): boolean {
  const normPrimary = primary.replace(/\s+/g, '').toLowerCase()
  const normRef = ref.replace(/\s+/g, '').toLowerCase()
  return Boolean(normRef && normPrimary.includes(normRef))
}

function isTonUnit(unit: string | null | undefined): boolean {
  const normalized = (unit ?? '').trim().toLowerCase()
  return normalized === '吨' || normalized === 't' || normalized === 'ton' || normalized === 'tons' || normalized === 'mt'
}

function round3(value: number): number {
  return Math.round(value * 1000) / 1000
}

function computeRemainingByReceived(product: PactaContractProductProgress): {
  isUnlimited: boolean
  isTonAgreed: boolean
  remainingQty: number | null
  totalQty: number | null
  remainingTon: number | null
  totalTon: number | null
  receivedPrimary: number
} {
  const isTonAgreed = isTonUnit(product.agreedUnit)
  if (product.isFrameworkUnlimited || product.agreedQuantity == null) {
    return {
      isUnlimited: true,
      isTonAgreed,
      remainingQty: null,
      totalQty: null,
      remainingTon: null,
      totalTon: null,
      receivedPrimary: isTonAgreed ? product.receivedTon : product.receivedBoxQty,
    }
  }
  const totalQty = product.agreedQuantity
  const receivedPrimary = isTonAgreed ? product.receivedTon : product.receivedBoxQty
  const remainingQty = round3(totalQty - receivedPrimary)
  const totalTon = isTonAgreed ? totalQty : product.agreedQtyTon
  const remainingTon = totalTon != null ? round3(totalTon - product.receivedTon) : null
  return {
    isUnlimited: false,
    isTonAgreed,
    remainingQty,
    totalQty,
    remainingTon,
    totalTon,
    receivedPrimary,
  }
}

function resolveProductDisplayName(product: Pick<PactaContractProductProgress, 'productName' | 'productSpec'>): string {
  return stripDuplicateSpecificationSuffix(product.productName, product.productSpec)
}

function compareContractRowsByField(left: ContractProductRow, right: ContractProductRow, field: ContractSortField): number {
  switch (field) {
    case 'code':
      return left.contract.code.localeCompare(right.contract.code, 'zh-Hans-CN')
    case 'title':
      return resolveContractPrimaryTitle(left.contract).localeCompare(
        resolveContractPrimaryTitle(right.contract),
        'zh-Hans-CN',
      )
    case 'kind':
      return left.contract.contractKind.localeCompare(right.contract.contractKind)
    case 'deal': {
      const a = left.contract.dealName || left.contract.dealCode || ''
      const b = right.contract.dealName || right.contract.dealCode || ''
      return a.localeCompare(b, 'zh-Hans-CN')
    }
    case 'ownEntity': {
      const a = left.contract.ownEntityNames.join('、')
      const b = right.contract.ownEntityNames.join('、')
      return a.localeCompare(b, 'zh-Hans-CN')
    }
    case 'counterparty': {
      const a = left.contract.counterpartyEntityNames.join('、') || left.contract.customerGroupName || ''
      const b = right.contract.counterpartyEntityNames.join('、') || right.contract.customerGroupName || ''
      return a.localeCompare(b, 'zh-Hans-CN')
    }
    case 'product': {
      const a = `${resolveProductDisplayName(left.product)} ${left.product.productSpec}`
      const b = `${resolveProductDisplayName(right.product)} ${right.product.productSpec}`
      return a.localeCompare(b, 'zh-Hans-CN')
    }
    case 'createdAt': {
      const a = left.contract.createdAt ?? ''
      const b = right.contract.createdAt ?? ''
      return a.localeCompare(b) || left.contract.code.localeCompare(right.contract.code)
    }
    case 'validity': {
      const a = `${left.contract.effectiveDate ?? ''}|${left.contract.expiryDate ?? ''}`
      const b = `${right.contract.effectiveDate ?? ''}|${right.contract.expiryDate ?? ''}`
      return a.localeCompare(b)
    }
    case 'inTransit':
      return (
        left.product.pickedUpInTransitBoxQty - right.product.pickedUpInTransitBoxQty
        || left.product.pickedUpInTransitTon - right.product.pickedUpInTransitTon
      )
    case 'remaining': {
      const leftRem = computeRemainingByReceived(left.product)
      const rightRem = computeRemainingByReceived(right.product)
      const a = leftRem.isUnlimited ? Number.POSITIVE_INFINITY : (leftRem.remainingQty ?? Number.NEGATIVE_INFINITY)
      const b = rightRem.isUnlimited ? Number.POSITIVE_INFINITY : (rightRem.remainingQty ?? Number.NEGATIVE_INFINITY)
      return a === b ? 0 : a < b ? -1 : 1
    }
  }
}

function getContractGroupInfo(row: ContractProductRow, groupBy: Exclude<ContractGroupBy, 'none'>): { key: string; label: string } {
  switch (groupBy) {
    case 'deal': {
      const label = row.contract.dealName?.trim() || row.contract.dealCode?.trim() || '待归组合同'
      return { key: `deal:${row.contract.dealId ?? '__ungrouped__'}`, label }
    }
    case 'ownEntity': {
      const label = row.contract.ownEntityNames.join('、') || '未填我方主体'
      return { key: `ownEntity:${label}`, label }
    }
    case 'group': {
      const label = row.contract.customerGroupName?.trim() || '未绑定集团'
      return { key: `group:${row.contract.customerGroupId ?? '__none__'}`, label }
    }
    case 'counterparty': {
      const label = row.contract.counterpartyEntityNames.join('、') || '未填往来主体'
      return { key: `counterparty:${label}`, label }
    }
    case 'kind': {
      const label = row.contract.contractKind === 'sale' ? '销售合同' : '采购合同'
      return { key: `kind:${row.contract.contractKind}`, label }
    }
    case 'product': {
      const name = resolveProductDisplayName(row.product)
      const label = row.product.productSpec ? `${name}（${row.product.productSpec}）` : name
      return { key: `product:${row.product.productId || '__empty__'}`, label }
    }
    case 'quota': {
      const label = QUOTA_STATUS_LABELS[row.quotaStatus]
      return { key: `quota:${row.quotaStatus}`, label }
    }
  }
}

interface ContractProductRow {
  contract: PactaContractSummary
  product: PactaContractProductProgress
  quotaStatus: QuotaStatusKey
  rowKey: string
}

type OpenContractTab =
  | {
      tabId: string
      kind: 'detail'
      contractId: string
      label: string
      dirty: boolean
      enterEditMode: boolean
    }
  | {
      tabId: string
      kind: 'new'
      sequence: number
      initialKind: 'sale' | 'purchase'
      label: string
      dirty: boolean
    }
  | {
      tabId: string
      kind: 'deal'
      dealId: string
      label: string
      dirty: boolean
      enterEditMode: boolean
    }
  | {
      tabId: string
      kind: 'new-deal'
      defaultLabel: string
      label: string
      dirty: boolean
      initialContractIds?: string[]
    }

export interface OpenContractRequest {
  contractId: string
  editMode?: boolean
  nonce: number
}

function classifyQuotaStatus(p: PactaContractProductProgress): QuotaStatusKey {
  const { isUnlimited, remainingQty, totalQty } = computeRemainingByReceived(p)
  if (isUnlimited || totalQty == null || remainingQty == null) return 'framework'
  if (remainingQty < 0) return 'over'
  if (totalQty > 0 && remainingQty / totalQty <= 0.15) return 'low'
  return 'normal'
}

function contractDirectionShort(kind: string | undefined): string {
  if (kind === 'sale') return '销'
  if (kind === 'purchase') return '采'
  if (kind === 'transport') return '运'
  if (kind === 'tripartite') return '三'
  return '合'
}

function formatContractTabLabel(
  contract: Pick<PactaContractSummary, 'contractKind' | 'originalContractNumber' | 'code' | 'title'> | null,
  fallbackId: string,
): string {
  if (!contract) return `合同 · ${fallbackId.slice(0, 8)}`
  const ref = contract.originalContractNumber || contract.code || contract.title || fallbackId.slice(0, 8)
  return `${contractDirectionShort(contract.contractKind)} · ${ref}`
}

function formatDealTabLabel(deal: Pick<PactaDealSummary, 'name' | 'code'> | null, fallbackId: string): string {
  if (!deal) return `归组 · ${fallbackId.slice(0, 8)}`
  const ref = deal.name.trim() || deal.code || fallbackId.slice(0, 8)
  return `归组 · ${ref}`
}

const QUOTA_STATUS_LABELS: Record<QuotaStatusKey, string> = {
  normal: '余量正常',
  low: '尾量预警',
  over: '已超发',
  framework: '框架不限量',
}

export function ContractsOrdersPage({
  actor = FALLBACK_ACTOR,
  catalog = FALLBACK_CATALOG,
  kindFilter,
  refreshKey = 0,
  initialActiveContractId = null,
  initialDealId = null,
  openContractRequest = null,
  onClearOpenContractRequest,
  onClearInitialDealId,
  onActiveContractIdChange,
  onKindFilterChange,
  onOpenOtherCostsForDeal,
  onOpenDispatchBatch,
  onLaunchOrderEntry,
  onOpenContractEntry,
  onDataChanged,
}: {
  actor?: PactaActor
  catalog?: PactaCatalog
  kindFilter: ContractKindFilter
  refreshKey?: number
  initialActiveContractId?: string | null
  initialDealId?: string | null
  openContractRequest?: OpenContractRequest | null
  onClearOpenContractRequest?: () => void
  onClearInitialDealId?: () => void
  onActiveContractIdChange?: (contractId: string | null) => void
  onKindFilterChange: (next: ContractKindFilter) => void
  onOpenDeal?: (dealId: string) => void
  onOpenOtherCostsForDeal?: (dealId: string) => void
  onOpenDispatchBatch: (batchId: string) => void
  onLaunchOrderEntry: (launch: OrderEntryLaunch) => void
  onOpenContractEntry?: () => void
  onDataChanged: () => void
}) {
  const { confirm, confirmDialog } = useConfirmDialog()
  const readOnlyPreview = isReadOnlyPreviewActive()
  const [contracts, setContracts] = useState<PactaContractSummary[]>(() => getContractsCache(kindFilter, 'active').read()?.contracts ?? [])
  const [loading, setLoading] = useState(() => !getContractsCache(kindFilter, 'active').read())
  const [error, setError] = useState('')

  const [dealsPayload, setDealsPayload] = useState<PactaDealsPayload | null>(() => pactaDealsCache.read())
  const [dealsLoading, setDealsLoading] = useState(() => !pactaDealsCache.read())
  const [selectedDealFilter, setSelectedDealFilter] = useState<DealTreeFilter>('all')
  const [treeCollapsed, setTreeCollapsed] = useState(false)
  const [movingContractId, setMovingContractId] = useState<string | null>(null)

  // Quick assign modal from row context menu
  const [assignTarget, setAssignTarget] = useState<PactaContractSummary | null>(null)
  const [assignDealId, setAssignDealId] = useState('')
  const [savingAssign, setSavingAssign] = useState(false)

  const [search, setSearch] = useState('')
  const [ownEntityFilter, setOwnEntityFilter] = useState<string[]>([])
  const [groupFilter, setGroupFilter] = useState<string[]>([])
  const [counterpartyFilter, setCounterpartyFilter] = useState<string[]>([])
  const [productFilter, setProductFilter] = useState<string[]>([])
  const [quotaFilter, setQuotaFilter] = useState<string[]>([])
  const [createdDateFilter, setCreatedDateFilter] = useState<TableDateRangeFilterValue | null>(null)
  const [sort, setSort] = useState<TableSortState>(DEFAULT_CONTRACT_SORT)
  const [groupBy, setGroupBy] = useState<ContractGroupBy>('none')
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set())
  const [tabsActionsSlot, setTabsActionsSlot] = useState<HTMLDivElement | null>(null)
  const [contextMenu, setContextMenu] = useState<{
    row: ContractProductRow
    point: { x: number; y: number }
    initialFocus: boolean
  } | null>(null)
  const contextMenuAnchorRef = useRef<HTMLElement | null>(null)

  const newTabSeqRef = useRef(0)
  const newDealTabSeqRef = useRef(0)
  const [openTabs, setOpenTabs] = useState<OpenContractTab[]>(() =>
    initialActiveContractId
      ? [
          {
            tabId: initialActiveContractId,
            kind: 'detail',
            contractId: initialActiveContractId,
            label: formatContractTabLabel(
              getContractsCache(kindFilter, 'active')
                .read()
                ?.contracts.find((c) => c.contractId === initialActiveContractId) ?? null,
              initialActiveContractId,
            ),
            dirty: false,
            enterEditMode: false,
          },
        ]
      : [],
  )
  const [activeTab, setActiveTab] = useState<string>(() => initialActiveContractId || 'list')

  const loadContracts = useCallback(async (options?: { background?: boolean }) => {
    const cache = getContractsCache(kindFilter, 'active')
    const cached = cache.read()
    const background = Boolean(options?.background && cached)
    if (cached && !background) {
      setContracts(cached.contracts)
    }
    if (!background) {
      setLoading(true)
      setError('')
    }
    try {
      const data = await api.listContracts({ kind: kindFilter, status: 'active' })
      cache.write(data)
      setContracts(data.contracts)
    } catch (cause) {
      if (!background) {
        setError(cause instanceof ApiError ? cause.message : '加载合同履约进度失败')
      }
    } finally {
      if (!background) setLoading(false)
    }
  }, [kindFilter])

  const loadDeals = useCallback(async (options?: { background?: boolean }) => {
    const cached = pactaDealsCache.read()
    const background = Boolean(options?.background && cached)
    if (!background) {
      setDealsLoading(true)
    }
    try {
      const data = await api.listDeals()
      pactaDealsCache.write(data)
      setDealsPayload(data)
    } catch {
      // Deals list failure should not block the core contract ledger
    } finally {
      if (!background) setDealsLoading(false)
    }
  }, [])

  useEffect(() => {
    const cached = getContractsCache(kindFilter, 'active').read()
    if (cached) {
      setContracts(cached.contracts)
      setLoading(false)
    }
    void loadContracts({ background: Boolean(cached) })
  }, [kindFilter, refreshKey, loadContracts])

  useEffect(() => {
    void loadDeals({ background: Boolean(pactaDealsCache.read()) })
  }, [refreshKey, loadDeals])

  const deals = useMemo(() => dealsPayload?.deals ?? [], [dealsPayload?.deals])
  const ungroupedContracts = useMemo(() => dealsPayload?.ungroupedContracts ?? [], [dealsPayload?.ungroupedContracts])
  const dealOwners = dealsPayload?.owners ?? []
  const dealTradeTypes = dealsPayload?.tradeTypes ?? ['内贸', '进口', '出口', '转口']

  const dealsById = useMemo(() => {
    const map = new Map<string, PactaDealSummary>()
    for (const d of deals) map.set(d.id, d)
    return map
  }, [deals])

  const activeDeals = useMemo(() => deals.filter((d) => d.status === 'active'), [deals])

  const selectedDeal = useMemo(() => {
    if (selectedDealFilter === 'all' || selectedDealFilter === 'ungrouped') return null
    return dealsById.get(selectedDealFilter) ?? null
  }, [selectedDealFilter, dealsById])

  const contractsById = useMemo(() => {
    const map = new Map<string, PactaContractSummary>()
    for (const c of contracts) map.set(c.contractId, c)
    return map
  }, [contracts])

  const groupedContractByFolioId = useMemo(() => {
    const map = new Map<string, PactaGroupedContract>()
    for (const c of ungroupedContracts) {
      if (c.folioContractId) map.set(c.folioContractId, c)
    }
    for (const d of deals) {
      for (const c of d.contracts) {
        if (c.folioContractId) map.set(c.folioContractId, c)
      }
    }
    return map
  }, [deals, ungroupedContracts])

  // Keep open contract tab labels fresh once contract summaries arrive
  useEffect(() => {
    if (contracts.length === 0) return
    setOpenTabs((prev) => {
      let changed = false
      const next = prev.map((tab) => {
        if (tab.kind !== 'detail') return tab
        const summary = contractsById.get(tab.contractId)
        if (!summary) return tab
        const nextLabel = formatContractTabLabel(summary, tab.contractId)
        if (nextLabel === tab.label) return tab
        changed = true
        return { ...tab, label: nextLabel }
      })
      return changed ? next : prev
    })
  }, [contracts, contractsById])

  // Keep open deal settings tab labels fresh once deals payload arrives
  useEffect(() => {
    if (deals.length === 0) return
    setOpenTabs((prev) => {
      let changed = false
      const next = prev.map((tab) => {
        if (tab.kind !== 'deal') return tab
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

  const openContractTab = useCallback(
    (contractId: string, options?: { editMode?: boolean }) => {
      const summary = contractsById.get(contractId) ?? null
      const label = formatContractTabLabel(summary, contractId)
      setOpenTabs((prev) => {
        const existing = prev.find((t) => t.kind === 'detail' && t.contractId === contractId)
        if (existing && existing.kind === 'detail') {
          if (options?.editMode && !existing.enterEditMode) {
            return prev.map((t) =>
              t.kind === 'detail' && t.contractId === contractId ? { ...t, enterEditMode: true } : t,
            )
          }
          return prev
        }
        return [
          ...prev,
          {
            tabId: contractId,
            kind: 'detail',
            contractId,
            label,
            dirty: false,
            enterEditMode: Boolean(options?.editMode),
          },
        ]
      })
      setActiveTab(contractId)
    },
    [contractsById],
  )

  const openNewContractTab = useCallback(() => {
    newTabSeqRef.current += 1
    const tabId = `new-contract-${newTabSeqRef.current}-${Date.now()}`
    const initialKind: 'sale' | 'purchase' = kindFilter === 'sale' ? 'sale' : 'purchase'
    setOpenTabs((prev) => {
      let maxSeq = 0
      for (const tab of prev) {
        if (tab.kind === 'new' && tab.sequence > maxSeq) maxSeq = tab.sequence
      }
      const seq = maxSeq + 1
      const label = seq > 1 ? `新录入合同 #${seq}` : '新录入合同'
      return [
        ...prev,
        {
          tabId,
          kind: 'new',
          sequence: seq,
          initialKind,
          label,
          dirty: false,
        },
      ]
    })
    setActiveTab(tabId)
  }, [kindFilter])

  const openDealSettingsTab = useCallback(
    (dealId: string, options?: { editMode?: boolean }) => {
      const deal = dealsById.get(dealId) ?? null
      const tabId = `deal:${dealId}`
      const label = formatDealTabLabel(deal, dealId)
      setOpenTabs((prev) => {
        const existing = prev.find((t) => t.kind === 'deal' && t.dealId === dealId)
        if (existing && existing.kind === 'deal') {
          if (options?.editMode && !existing.enterEditMode) {
            return prev.map((t) =>
              t.kind === 'deal' && t.dealId === dealId ? { ...t, enterEditMode: true } : t,
            )
          }
          return prev
        }
        return [
          ...prev,
          {
            tabId,
            kind: 'deal',
            dealId,
            label,
            dirty: false,
            enterEditMode: Boolean(options?.editMode),
          },
        ]
      })
      setActiveTab(tabId)
    },
    [dealsById],
  )

  const openNewDealTab = useCallback(
    (initialContractIds?: string[]) => {
      if (readOnlyPreview) return
      newDealTabSeqRef.current += 1
      const seq = newDealTabSeqRef.current
      const tabId = `new-deal-${seq}-${Date.now()}`
      setOpenTabs((prev) => {
        const hasNew = prev.some((t) => t.kind === 'new-deal')
        const defaultLabel = hasNew ? `新建合同归组 #${seq}` : '新建合同归组'
        return [
          ...prev,
          {
            tabId,
            kind: 'new-deal',
            defaultLabel,
            label: defaultLabel,
            dirty: false,
            initialContractIds,
          },
        ]
      })
      setActiveTab(tabId)
    },
    [readOnlyPreview],
  )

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

  const handleNewContractCreated = useCallback(
    (tempTabId: string, saved: ContractEditorContract) => {
      const nextLabel = formatContractTabLabel(saved, saved.id)
      setOpenTabs((prev) => {
        const alreadyOpen = prev.some((t) => t.kind === 'detail' && t.contractId === saved.id)
        if (alreadyOpen) {
          return prev.filter((t) => t.tabId !== tempTabId)
        }
        return prev.map((t) =>
          t.tabId === tempTabId
            ? {
                tabId: saved.id,
                kind: 'detail',
                contractId: saved.id,
                label: nextLabel,
                dirty: false,
                enterEditMode: false,
              }
            : t,
        )
      })
      setActiveTab((cur) => (cur === tempTabId ? saved.id : cur))
      void import('../../../../integrations/folioCatalog').then((m) => m.clearFolioCatalogWorkspaceCache())
      void loadContracts()
      void loadDeals()
      onDataChanged()
    },
    [loadContracts, loadDeals, onDataChanged],
  )

  const handleNewDealCreated = useCallback(
    async (tempTabId: string, saved: PactaDealSummary) => {
      const nextTabId = `deal:${saved.id}`
      const nextLabel = formatDealTabLabel(saved, saved.id)
      setOpenTabs((prev) => {
        const alreadyOpen = prev.some((t) => t.kind === 'deal' && t.dealId === saved.id)
        if (alreadyOpen) {
          return prev.filter((t) => t.tabId !== tempTabId)
        }
        return prev.map((t) =>
          t.tabId === tempTabId
            ? {
                tabId: nextTabId,
                kind: 'deal',
                dealId: saved.id,
                label: nextLabel,
                dirty: false,
                enterEditMode: false,
              }
            : t,
        )
      })
      setSelectedDealFilter(saved.id)
      setActiveTab((cur) => (cur === tempTabId ? nextTabId : cur))
      await Promise.all([loadDeals(), loadContracts()])
      onDataChanged()
    },
    [loadDeals, loadContracts, onDataChanged],
  )

  useEffect(() => {
    if (!openContractRequest) return
    openContractTab(openContractRequest.contractId, { editMode: openContractRequest.editMode })
    onClearOpenContractRequest?.()
  }, [openContractRequest, openContractTab, onClearOpenContractRequest])

  const appliedInitialDealIdRef = useRef<string | null>(null)
  useEffect(() => {
    if (!initialDealId) {
      appliedInitialDealIdRef.current = null
      return
    }
    if (appliedInitialDealIdRef.current === initialDealId) return
    appliedInitialDealIdRef.current = initialDealId
    setSelectedDealFilter(initialDealId)
    openDealSettingsTab(initialDealId)
    onClearInitialDealId?.()
  }, [initialDealId, openDealSettingsTab, onClearInitialDealId])

  useEffect(() => {
    const current = openTabs.find((t) => t.tabId === activeTab)
    onActiveContractIdChange?.(current?.kind === 'detail' ? current.contractId : null)
  }, [activeTab, openTabs, onActiveContractIdChange])

  const handleCloseTab = async (tabId: string) => {
    const target = openTabs.find((t) => t.tabId === tabId)
    if (target?.dirty) {
      const ok = await confirm(
        target.kind === 'new'
          ? {
              title: '关闭未保存的新录入合同？',
              message: '该新录入合同标签内有尚未保存的内容，关闭标签将丢弃已填写的数据。',
              impact: [target.label],
              confirmLabel: '放弃内容并关闭',
            }
          : target.kind === 'new-deal'
            ? {
                title: '关闭未保存的新建合同归组？',
                message: '该新建归组标签内有尚未保存的内容，关闭标签将丢弃已填写的数据。',
                impact: [target.label],
                confirmLabel: '放弃内容并关闭',
              }
            : target.kind === 'deal'
              ? {
                  title: '关闭未保存的归组设置？',
                  message: '该归组设置标签内有未保存的修改，关闭标签将丢弃这些改动。',
                  impact: [target.label],
                  confirmLabel: '放弃修改并关闭',
                }
              : {
                  title: '关闭未保存的合同编辑？',
                  message: '该合同详情标签内有未保存的修改，关闭标签将丢弃这些改动。',
                  impact: [target.label],
                  confirmLabel: '放弃修改并关闭',
                },
      )
      if (!ok) return
    }
    removeTabImmediately(tabId)
  }

  const handleContractMetadataLoaded = useCallback((contract: ContractEditorContract) => {
    const nextLabel = formatContractTabLabel(contract, contract.id)
    setOpenTabs((prev) =>
      prev.map((t) =>
        t.kind === 'detail' && t.contractId === contract.id && t.label !== nextLabel ? { ...t, label: nextLabel } : t,
      ),
    )
  }, [])

  const handleArchiveDeal = useCallback(
    async (deal: PactaDealSummary) => {
      const ok = await confirm({
        title: '确认归档合同归组',
        message: `归档后「${deal.name}」（${deal.code}）将变为只读锁定，不能再编辑、移入合同或新增费用。`,
        confirmLabel: '确认归档',
      })
      if (!ok) return
      try {
        await api.archiveDeal(deal.id)
        toast('合同归组已归档锁定')
        await Promise.all([loadDeals(), loadContracts()])
        onDataChanged()
      } catch (cause) {
        toast(cause instanceof ApiError ? cause.message : '归档失败', 'error')
      }
    },
    [confirm, loadDeals, loadContracts, onDataChanged],
  )

  const handleDeleteDeal = useCallback(
    async (deal: PactaDealSummary) => {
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
        removeTabImmediately(`deal:${deal.id}`)
        setSelectedDealFilter((cur) => (cur === deal.id ? 'all' : cur))
        await Promise.all([loadDeals(), loadContracts()])
        onDataChanged()
      } catch (cause) {
        toast(cause instanceof ApiError ? cause.message : '删除失败', 'error')
      }
    },
    [confirm, removeTabImmediately, loadDeals, loadContracts, onDataChanged],
  )

  const assignContractToDeal = useCallback(
    async (contractId: string, contractTitle: string, currentDealId: string | null, targetDealId: string | null) => {
      if ((currentDealId ?? null) === (targetDealId ?? null)) return
      const sourceDeal = currentDealId ? dealsById.get(currentDealId) : null
      if (sourceDeal && sourceDeal.status !== 'active') {
        toast(`「${sourceDeal.name}」已归档只读，不可移出合同`, 'error')
        return
      }
      const targetDeal = targetDealId ? dealsById.get(targetDealId) : null
      if (targetDeal && targetDeal.status !== 'active') {
        toast(`「${targetDeal.name}」已归档只读，不可移入合同`, 'error')
        return
      }
      setMovingContractId(contractId)
      try {
        await api.assignContractDeal(contractId, targetDealId)
        toast(
          targetDeal
            ? `已将合同「${contractTitle}」归入「${targetDeal.name}」`
            : `已将合同「${contractTitle}」移出归组`,
        )
        await Promise.all([loadDeals(), loadContracts()])
        onDataChanged()
      } catch (cause) {
        toast(cause instanceof ApiError ? cause.message : '调整合同归组失败', 'error')
      } finally {
        setMovingContractId(null)
      }
    },
    [dealsById, loadDeals, loadContracts, onDataChanged],
  )

  const handleMoveGroupedContract = useCallback(
    async (contract: PactaGroupedContract, targetDealId: string | null) => {
      await assignContractToDeal(
        contract.folioContractId || contract.legalContractId,
        contract.title || contract.contractNumber,
        contract.dealId ?? null,
        targetDealId,
      )
    },
    [assignContractToDeal],
  )

  const handleDropContractOnDeal = useCallback(
    (contractId: string, targetDealId: string | null) => {
      const summary = contractsById.get(contractId)
      if (!summary) return
      void assignContractToDeal(
        summary.contractId,
        resolveContractPrimaryTitle(summary),
        summary.dealId ?? null,
        targetDealId,
      )
    },
    [contractsById, assignContractToDeal],
  )

  const openAssignModalForContract = (contract: PactaContractSummary) => {
    const sourceDeal = contract.dealId ? dealsById.get(contract.dealId) : null
    if (sourceDeal && sourceDeal.status !== 'active') {
      toast(`「${sourceDeal.name}」已归档只读，不可调整合同归属`, 'error')
      return
    }
    setAssignTarget(contract)
    setAssignDealId(contract.dealId ?? activeDeals[0]?.id ?? '')
  }

  const handleConfirmAssign = async () => {
    if (!assignTarget) return
    setSavingAssign(true)
    try {
      await assignContractToDeal(
        assignTarget.contractId,
        resolveContractPrimaryTitle(assignTarget),
        assignTarget.dealId ?? null,
        assignDealId || null,
      )
      setAssignTarget(null)
    } finally {
      setSavingAssign(false)
    }
  }

  const rows = useMemo<ContractProductRow[]>(() => {
    const out: ContractProductRow[] = []
    for (const contract of contracts) {
      if (contract.productProgress.length === 0) {
        out.push({
          contract,
          product: {
            quotaId: `${contract.contractId}:empty`,
            productId: '',
            productCode: null,
            productName: '未登记产品',
            productSpec: '',
            packageUnit: '箱',
            unitWeightKg: null,
            agreedQuantity: null,
            agreedUnit: null,
            agreedQtyTon: null,
            isFrameworkUnlimited: contract.documentNature === 'framework',
            quotaDeductionBasis: 'auto_direction',
            orderedPendingPickupBoxQty: 0,
            orderedPendingPickupTon: 0,
            pickedUpInTransitBoxQty: 0,
            pickedUpInTransitTon: 0,
            inTransitPendingBoxQty: 0,
            inTransitPendingTon: 0,
            actualPickedUpBoxQty: 0,
            actualPickedUpTon: 0,
            receivedBoxQty: 0,
            receivedTon: 0,
            closedVarianceBoxQty: 0,
            closedVarianceTon: 0,
            remainingAvailableQty: null,
            remainingAvailableTon: null,
          },
          quotaStatus: contract.documentNature === 'framework' ? 'framework' : 'normal',
          rowKey: `${contract.contractId}:empty`,
        })
      } else {
        for (const product of contract.productProgress) {
          out.push({
            contract,
            product,
            quotaStatus: classifyQuotaStatus(product),
            rowKey: `${contract.contractId}:${product.productId}`,
          })
        }
      }
    }
    return out
  }, [contracts])

  const filterOptions = useMemo(() => {
    const ownEntities = new Map<string, string>()
    const groups = new Map<string, string>()
    const parties = new Map<string, string>()
    const products = new Map<string, string>()
    for (const r of rows) {
      for (const name of r.contract.ownEntityNames) {
        if (name) ownEntities.set(name, name)
      }
      if (r.contract.customerGroupId && r.contract.customerGroupName) {
        groups.set(r.contract.customerGroupId, r.contract.customerGroupName)
      }
      for (const name of r.contract.counterpartyEntityNames) {
        if (name) parties.set(name, name)
      }
      if (r.product.productId) {
        const displayName = resolveProductDisplayName(r.product)
        products.set(r.product.productId, `${displayName}${r.product.productSpec ? ` (${r.product.productSpec})` : ''}`)
      }
    }
    return {
      ownEntities: [...ownEntities.entries()].map(([value, label]) => ({ value, label })),
      groups: [...groups.entries()].map(([value, label]) => ({ value, label })),
      parties: [...parties.entries()].map(([value, label]) => ({ value, label })),
      products: [...products.entries()].map(([value, label]) => ({ value, label })),
      quotas: (Object.keys(QUOTA_STATUS_LABELS) as QuotaStatusKey[]).map((k) => ({
        value: k,
        label: QUOTA_STATUS_LABELS[k],
      })),
    }
  }, [rows])

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase()
    const createdFrom = createdDateFilter?.from?.trim() || ''
    const createdTo = createdDateFilter?.to?.trim() || ''
    const createdEmpty = Boolean(createdDateFilter?.empty)
    return rows.filter((row) => {
      if (selectedDealFilter === 'ungrouped') {
        if (row.contract.dealId) return false
      } else if (selectedDealFilter !== 'all') {
        if (row.contract.dealId !== selectedDealFilter) return false
      }
      if (ownEntityFilter.length && !row.contract.ownEntityNames.some((n) => ownEntityFilter.includes(n))) {
        return false
      }
      if (groupFilter.length && (!row.contract.customerGroupId || !groupFilter.includes(row.contract.customerGroupId))) {
        return false
      }
      if (counterpartyFilter.length && !row.contract.counterpartyEntityNames.some((n) => counterpartyFilter.includes(n))) {
        return false
      }
      if (productFilter.length && !productFilter.includes(row.product.productId)) {
        return false
      }
      if (quotaFilter.length && !quotaFilter.includes(row.quotaStatus)) {
        return false
      }
      if (createdEmpty || createdFrom || createdTo) {
        const dateStr = row.contract.createdAt ? formatPactaDate(row.contract.createdAt) : ''
        const validDate = /^\d{4}-\d{2}-\d{2}$/.test(dateStr) ? dateStr : ''
        if (createdEmpty) {
          if (validDate) return false
        } else {
          if (!validDate) return false
          if (createdFrom && validDate < createdFrom) return false
          if (createdTo && validDate > createdTo) return false
        }
      }
      if (q) {
        const hay = [
          row.contract.code,
          row.contract.originalContractNumber,
          row.contract.title,
          row.contract.dealName,
          row.contract.dealCode,
          ...row.contract.ownEntityNames,
          row.contract.customerGroupName,
          ...row.contract.counterpartyEntityNames,
          resolveProductDisplayName(row.product),
          row.product.productName,
          row.product.productSpec,
          row.contract.createdAt ? formatPactaDate(row.contract.createdAt) : '',
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [
    rows,
    selectedDealFilter,
    ownEntityFilter,
    groupFilter,
    counterpartyFilter,
    productFilter,
    quotaFilter,
    createdDateFilter,
    search,
  ])

  const sortedRows = useMemo(() => {
    const list = [...filteredRows]
    const dir = sort.direction === 'asc' ? 1 : -1
    const field = sort.field as ContractSortField
    list.sort((left, right) => {
      if (groupBy !== 'none') {
        const leftGroup = getContractGroupInfo(left, groupBy)
        const rightGroup = getContractGroupInfo(right, groupBy)
        const groupCmp = leftGroup.label.localeCompare(rightGroup.label, 'zh-Hans-CN')
        if (groupCmp !== 0) return groupCmp
      }
      const primaryCmp = compareContractRowsByField(left, right, field) * dir
      if (primaryCmp !== 0) return primaryCmp
      return (right.contract.createdAt ?? '').localeCompare(left.contract.createdAt ?? '')
        || right.contract.code.localeCompare(left.contract.code)
        || left.rowKey.localeCompare(right.rowKey)
    })
    return list
  }, [filteredRows, sort, groupBy])

  const groupRowCounts = useMemo(() => {
    if (groupBy === 'none') return new Map<string, number>()
    const counts = new Map<string, number>()
    for (const row of sortedRows) {
      const info = getContractGroupInfo(row, groupBy)
      counts.set(info.key, (counts.get(info.key) ?? 0) + 1)
    }
    return counts
  }, [sortedRows, groupBy])

  const contractRowGroupPath = useCallback(
    (row: ContractProductRow): readonly DataTableRowGroupSegment[] => {
      if (groupBy === 'none') return []
      const info = getContractGroupInfo(row, groupBy)
      const count = groupRowCounts.get(info.key) ?? 0
      return [{ key: info.key, label: info.label, summary: `${count} 项` }]
    },
    [groupBy, groupRowCounts],
  )

  const handleSort = useCallback((field: string) => {
    setSort((current) => {
      if (current.field === field) {
        return { field, direction: current.direction === 'asc' ? 'desc' : 'asc' }
      }
      return {
        field,
        direction: DESC_FIRST_CONTRACT_SORT_FIELDS.has(field) ? 'desc' : 'asc',
      }
    })
  }, [])

  const toggleGroup = useCallback((groupKey: string) => {
    setCollapsedGroups((prev) => {
      const next = new Set(prev)
      if (next.has(groupKey)) next.delete(groupKey)
      else next.add(groupKey)
      return next
    })
  }, [])

  const hasCreatedDateFilter = Boolean(
    createdDateFilter?.empty || createdDateFilter?.from?.trim() || createdDateFilter?.to?.trim(),
  )

  const activeFilters = useMemo<TableActiveFilter[]>(() => {
    const list: TableActiveFilter[] = []
    if (selectedDealFilter === 'ungrouped') {
      list.push({
        key: 'dealTree',
        label: '合同归组',
        value: '待归组合同',
        onRemove: () => setSelectedDealFilter('all'),
      })
    } else if (selectedDealFilter !== 'all') {
      const dealLabel = selectedDeal?.name || selectedDeal?.code || selectedDealFilter
      list.push({
        key: 'dealTree',
        label: '合同归组',
        value: dealLabel,
        onRemove: () => setSelectedDealFilter('all'),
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
        label: '集团',
        value: groupFilter.map((v) => filterOptions.groups.find((o) => o.value === v)?.label ?? v).join('、'),
        onRemove: () => setGroupFilter([]),
      })
    }
    if (counterpartyFilter.length) {
      list.push({
        key: 'counterparty',
        label: '往来主体',
        value: counterpartyFilter.join('、'),
        onRemove: () => setCounterpartyFilter([]),
      })
    }
    if (productFilter.length) {
      list.push({
        key: 'product',
        label: '产品',
        value: productFilter.map((v) => filterOptions.products.find((o) => o.value === v)?.label ?? v).join('、'),
        onRemove: () => setProductFilter([]),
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
    if (quotaFilter.length) {
      list.push({
        key: 'quota',
        label: '余量状态',
        value: quotaFilter.map((v) => QUOTA_STATUS_LABELS[v as QuotaStatusKey] ?? v).join('、'),
        onRemove: () => setQuotaFilter([]),
      })
    }
    return list
  }, [
    selectedDealFilter,
    selectedDeal,
    ownEntityFilter,
    groupFilter,
    counterpartyFilter,
    productFilter,
    hasCreatedDateFilter,
    createdDateFilter,
    quotaFilter,
    filterOptions,
  ])

  const handleLaunchFromContract = (
    contract: PactaContractSummary,
    product: PactaContractProductProgress,
    primaryAction: 'order' | 'dispatch',
  ) => {
    if (contract.contractKind === 'purchase') {
      onLaunchOrderEntry({
        mode: 'from_purchase',
        purchaseContractId: contract.contractId,
        productId: product.productId || undefined,
        primaryAction,
      })
    } else {
      onLaunchOrderEntry({
        mode: 'from_sale',
        saleContractId: contract.contractId,
        productId: product.productId || undefined,
        primaryAction,
      })
    }
  }

  const handleCancelBatch = useCallback(
    async (batchId: string, batchCode: string) => {
      const ok = await confirm({
        title: '确认作废发运批次',
        message: `确定作废批次 ${batchCode} 吗？`,
        impact: ['作废后该批次下的履约扣减将回滚，操作不可撤销。'],
        confirmLabel: '按住作废批次',
        confirmMode: 'hold',
        confirmVariant: 'danger',
      })
      if (!ok) return
      try {
        await api.cancelBatch(batchId, '从合同与订单页作废')
        toast(`已作废批次 ${batchCode}`)
        await loadContracts()
        onDataChanged()
      } catch (cause) {
        toast(cause instanceof ApiError ? cause.message : '作废失败', 'error')
      }
    },
    [confirm, loadContracts, onDataChanged],
  )

  const resetAllFilters = () => {
    setSelectedDealFilter('all')
    setSearch('')
    setOwnEntityFilter([])
    setGroupFilter([])
    setCounterpartyFilter([])
    setProductFilter([])
    setQuotaFilter([])
    setCreatedDateFilter(null)
    setGroupBy('none')
    setCollapsedGroups(new Set())
    setSort(DEFAULT_CONTRACT_SORT)
  }

  const closeContextMenu = useCallback((restoreFocus = true) => {
    if (!restoreFocus) contextMenuAnchorRef.current = null
    setContextMenu(null)
  }, [])

  const openContextMenu = useCallback((row: ContractProductRow, meta: DataTableRowClickMeta) => {
    const rect = meta.rowElement.getBoundingClientRect()
    const mouseEvent = meta.trigger === 'pointer' ? (meta.event as { clientX?: number; clientY?: number }) : null
    const pointerX = mouseEvent && typeof mouseEvent.clientX === 'number' && mouseEvent.clientX > 0 ? mouseEvent.clientX : rect.left + rect.width / 2
    const pointerY = mouseEvent && typeof mouseEvent.clientY === 'number' && mouseEvent.clientY > 0 ? mouseEvent.clientY : rect.bottom
    contextMenuAnchorRef.current = meta.rowElement
    setContextMenu({
      row,
      point: { x: pointerX, y: pointerY },
      initialFocus: meta.trigger === 'keyboard',
    })
  }, [])

  const ungroupedContractCount = useMemo(
    () => contracts.filter((c) => !c.dealId).length,
    [contracts],
  )

  const showDealColumn = selectedDealFilter === 'all'

  const tableColumns = useMemo<DataTableColumn<ContractProductRow>[]>(() => {
    const cols: DataTableColumn<ContractProductRow>[] = [
      {
        key: 'code',
        title: '系统编号',
        width: 'identity',
        pixelWidth: 140,
        minWidth: 128,
        sortField: 'code',
        render: (row) => (
          <span className="pacta-code-inline">
            <span className="pacta-row-code pacta-cell-primary">{row.contract.code}</span>
            <CopyButton
              iconOnly
              label={`复制系统编号 ${row.contract.code}`}
              value={row.contract.code}
            />
          </span>
        ),
      },
      {
        key: 'title',
        title: '合同名称',
        width: 'wide-content',
        pixelWidth: 204,
        minWidth: 176,
        sortField: 'title',
        render: (row) => {
          const primaryText = resolveContractPrimaryTitle(row.contract)
          const origNo = row.contract.originalContractNumber?.trim() || ''
          const duplicateOrig = Boolean(origNo && isDuplicateReference(primaryText, origNo))
          const showOrigSecondary = Boolean(origNo && !duplicateOrig)
          return (
            <div className="pacta-cell-stack">
              <span className="pacta-code-inline">
                <span className="pacta-cell-primary">{primaryText}</span>
                {duplicateOrig ? (
                  <CopyButton
                    iconOnly
                    label={`复制原合同号 ${origNo}`}
                    value={origNo}
                  />
                ) : null}
              </span>
              {showOrigSecondary ? (
                <span className="pacta-code-inline">
                  <span className="pacta-row-code">{origNo}</span>
                  <CopyButton
                    iconOnly
                    label={`复制原合同号 ${origNo}`}
                    value={origNo}
                  />
                </span>
              ) : null}
            </div>
          )
        },
      },
      {
        key: 'kind',
        title: '方向',
        width: 'status',
        pixelWidth: 72,
        minWidth: 72,
        sortField: 'kind',
        render: (row) => (
          <span
            className={`pacta-kind-label ${
              row.contract.contractKind === 'sale'
                ? 'pacta-kind-label--sale'
                : 'pacta-kind-label--purchase'
            }`}
          >
            {row.contract.contractKind === 'sale' ? '销售' : '采购'}
          </span>
        ),
      },
    ]

    if (showDealColumn) {
      cols.push({
        key: 'deal',
        title: '所属归组',
        width: 'content',
        pixelWidth: 168,
        minWidth: 144,
        sortField: 'deal',
        render: (row) => {
          if (!row.contract.dealId) {
            return <span className="pacta-cell-secondary">待归组</span>
          }
          const dealLabel = row.contract.dealName || row.contract.dealCode || row.contract.dealId
          return (
            <button
              type="button"
              className="pacta-contract-chip"
              title={`打开归组设置：${dealLabel}`}
              onClick={(e) => {
                e.stopPropagation()
                setSelectedDealFilter(row.contract.dealId!)
                openDealSettingsTab(row.contract.dealId!)
              }}
            >
              <FolderKanban size={12} aria-hidden="true" />
              <span>{dealLabel}</span>
            </button>
          )
        },
      })
    }

    cols.push(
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
            options={filterOptions.ownEntities}
            value={ownEntityFilter}
            onChange={setOwnEntityFilter}
            allowMultiSelect
            onRequestClose={close}
          />
        ),
        render: (row) => <span>{row.contract.ownEntityNames.join('、') || '—'}</span>,
      },
      {
        key: 'counterparty',
        title: '往来主体 / 集团',
        width: 'wide-content',
        pixelWidth: 212,
        minWidth: 184,
        sortField: 'counterparty',
        filterActive: counterpartyFilter.length > 0,
        filterAriaLabel: counterpartyFilter.length > 0 ? '按往来主体（公司）筛选，已筛选' : '按往来主体（公司）筛选',
        filterTitle: counterpartyFilter.length > 0 ? '往来主体（公司）已筛选' : '按往来主体（公司）筛选',
        filterIcon: <Building2 aria-hidden="true" size={14} strokeWidth={2} />,
        filterControl: ({ close }) => (
          <TableFilterOptions
            label="往来主体"
            options={filterOptions.parties}
            value={counterpartyFilter}
            onChange={setCounterpartyFilter}
            allowMultiSelect
            onRequestClose={close}
          />
        ),
        headerMenu: (
          <TableColumnFilter
            active={groupFilter.length > 0}
            ariaLabel={groupFilter.length > 0 ? '按往来集团筛选，已筛选' : '按往来集团筛选'}
            icon={<Users aria-hidden="true" size={14} strokeWidth={2} />}
            label="集团"
            title={groupFilter.length > 0 ? '往来集团已筛选' : '按往来集团筛选'}
          >
            {({ close }) => (
              <TableFilterOptions
                label="集团"
                options={filterOptions.groups}
                value={groupFilter}
                onChange={setGroupFilter}
                allowMultiSelect
                onRequestClose={close}
              />
            )}
          </TableColumnFilter>
        ),
        render: (row) => (
          <div className="pacta-cell-stack">
            <span>{row.contract.counterpartyEntityNames.join('、') || '—'}</span>
            {row.contract.customerGroupName ? (
              <span className="pacta-cell-secondary">{row.contract.customerGroupName}</span>
            ) : null}
          </div>
        ),
      },
      {
        key: 'product',
        title: '产品与规格',
        width: 'content',
        pixelWidth: 184,
        minWidth: 164,
        sortField: 'product',
        filterActive: productFilter.length > 0,
        filterAriaLabel: '产品',
        filterControl: ({ close }) => (
          <TableFilterOptions
            label="产品"
            options={filterOptions.products}
            value={productFilter}
            onChange={setProductFilter}
            allowMultiSelect
            onRequestClose={close}
          />
        ),
        render: (row) => (
          <div className="pacta-cell-stack">
            <span>{resolveProductDisplayName(row.product)}</span>
            {row.product.productSpec ? (
              <span className="pacta-cell-secondary">{row.product.productSpec}</span>
            ) : null}
          </div>
        ),
      },
      {
        key: 'createdAt',
        title: '添加日期',
        width: 'date',
        pixelWidth: 132,
        minWidth: 124,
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
        render: (row) => (
          <span
            className="pacta-cell-secondary"
            title={row.contract.createdAt ? formatPactaDateTime(row.contract.createdAt) : undefined}
          >
            {formatPactaDate(row.contract.createdAt)}
          </span>
        ),
      },
      {
        key: 'validity',
        title: '有效期',
        width: 'date',
        pixelWidth: 164,
        minWidth: 148,
        sortField: 'validity',
        render: (row) => (
          <span className="pacta-cell-secondary">
            {row.contract.effectiveDate || '—'} ~ {row.contract.expiryDate || '长期'}
          </span>
        ),
      },
      {
        key: 'remaining',
        title: '剩余量 / 总量',
        width: 'wide-content',
        pixelWidth: 204,
        minWidth: 184,
        numeric: true,
        sortField: 'remaining',
        filterActive: quotaFilter.length > 0,
        filterAriaLabel: '余量状态',
        filterControl: ({ close }) => (
          <TableFilterOptions
            label="余量状态"
            options={filterOptions.quotas}
            value={quotaFilter}
            onChange={setQuotaFilter}
            allowMultiSelect
            onRequestClose={close}
          />
        ),
        render: (row) => {
          const { product, quotaStatus } = row
          const pkgUnit = product.packageUnit || '箱'
          const rem = computeRemainingByReceived(product)
          if (rem.isUnlimited || rem.totalQty == null || rem.remainingQty == null) {
            return (
              <div className="pacta-cell-stack">
                <MicroStatus tone="neutral" indicator="none">框架不限量</MicroStatus>
                <span className="pacta-cell-secondary">
                  已签收 {formatQtyPair(product.receivedBoxQty, product.receivedTon, pkgUnit)}
                </span>
              </div>
            )
          }
          const ratio =
            rem.totalQty > 0
              ? Math.min(100, Math.max(0, Math.round((rem.receivedPrimary / rem.totalQty) * 100)))
              : 0
          const primaryUnit = rem.isTonAgreed ? '吨' : (product.agreedUnit || pkgUnit)
          const formatPrimary = (val: number) =>
            rem.isTonAgreed ? formatTonQty(val) : formatBoxQty(val, primaryUnit)
          const primaryLabel = `${
            rem.remainingQty < 0 ? `超发 ${formatPrimary(Math.abs(rem.remainingQty))}` : formatPrimary(rem.remainingQty)
          } / ${formatPrimary(rem.totalQty)}`
          const secondaryTonLabel =
            !rem.isTonAgreed && rem.totalTon != null && rem.remainingTon != null
              ? `${
                  rem.remainingTon < 0
                    ? `超发 ${formatTonQty(Math.abs(rem.remainingTon))}`
                    : formatTonQty(rem.remainingTon)
                } / ${formatTonQty(rem.totalTon)}`
              : null
          return (
            <div className="pacta-quota-bar">
              <span
                className={
                  quotaStatus === 'over'
                    ? 'pacta-remaining-over'
                    : quotaStatus === 'low'
                      ? 'pacta-remaining-warn'
                      : undefined
                }
              >
                {primaryLabel}
              </span>
              {secondaryTonLabel ? (
                <span className="pacta-cell-secondary">{secondaryTonLabel}</span>
              ) : null}
              <div className="pacta-quota-track" aria-hidden="true">
                <div
                  className={`pacta-quota-fill${
                    quotaStatus === 'over'
                      ? ' pacta-quota-fill--over'
                      : quotaStatus === 'low'
                        ? ' pacta-quota-fill--warn'
                        : ''
                  }`}
                  style={{ width: `${ratio}%` }}
                />
              </div>
            </div>
          )
        },
      },
      {
        key: 'inTransit',
        title: '在途',
        width: 'quantity',
        pixelWidth: 168,
        minWidth: 152,
        numeric: true,
        sortField: 'inTransit',
        render: (row) => {
          const pkgUnit = row.product.packageUnit || '箱'
          const isZero = row.product.pickedUpInTransitBoxQty === 0 && row.product.pickedUpInTransitTon === 0
          return (
            <span className={isZero ? 'pacta-cell-secondary' : undefined}>
              {formatQtyPair(row.product.pickedUpInTransitBoxQty, row.product.pickedUpInTransitTon, pkgUnit)}
            </span>
          )
        },
      },
    )

    return cols
  }, [
    showDealColumn,
    openDealSettingsTab,
    ownEntityFilter,
    groupFilter,
    counterpartyFilter,
    productFilter,
    quotaFilter,
    hasCreatedDateFilter,
    createdDateFilter,
    filterOptions,
  ])

  const tabOptions: WorkspaceTab<string>[] = [
    { value: 'list', label: '合同台账', pinned: true },
    ...openTabs.map<WorkspaceTab<string>>((tab) => ({
      value: tab.tabId,
      label: tab.label,
      closable: true,
      dirty: tab.dirty,
    })),
  ]

  const contextMenuContractDeal = contextMenu?.row.contract.dealId
    ? dealsById.get(contextMenu.row.contract.dealId) ?? null
    : null
  const contextMenuDealLocked = Boolean(contextMenuContractDeal && contextMenuContractDeal.status !== 'active')

  return (
    <>
      <DocumentTabsBar
        label="合同台账标签"
        options={tabOptions}
        value={activeTab}
        onChange={setActiveTab}
        onCloseTab={(tabId) => void handleCloseTab(tabId)}
        onAddTab={openNewContractTab}
        addTabLabel="新录入合同"
        actionsRef={setTabsActionsSlot}
        actions={
          activeTab === 'list' ? (
            <PageActions>
              {selectedDeal ? (
                <Button
                  icon={<Settings size={14} aria-hidden="true" />}
                  onClick={() => openDealSettingsTab(selectedDeal.id)}
                >
                  归组设置
                </Button>
              ) : null}
              {!readOnlyPreview ? (
                <Button
                  icon={<FolderPlus size={14} aria-hidden="true" />}
                  onClick={() => openNewDealTab()}
                >
                  新建归组
                </Button>
              ) : null}
              <Button
                variant="primary"
                icon={<FilePenLine size={14} aria-hidden="true" />}
                onClick={onOpenContractEntry ?? openNewContractTab}
              >
                录入合同
              </Button>
              <Button
                icon={<RefreshCw size={14} aria-hidden="true" />}
                onClick={() => {
                  void loadContracts()
                  void loadDeals()
                }}
              >
                刷新
              </Button>
            </PageActions>
          ) : undefined
        }
      />

      <div hidden={activeTab !== 'list'} style={activeTab === 'list' ? undefined : { display: 'none' }}>
        <Page title="合同台账">
          <div className="pacta-ledger-split">
            <DealDirectoryTree
              deals={deals}
              totalContractCount={contracts.length}
              ungroupedCount={ungroupedContractCount}
              selectedFilter={selectedDealFilter}
              collapsed={treeCollapsed}
              readOnly={readOnlyPreview}
              loading={dealsLoading}
              onToggleCollapsed={() => setTreeCollapsed((v) => !v)}
              onSelectFilter={setSelectedDealFilter}
              onOpenDealSettings={openDealSettingsTab}
              onOpenNewDeal={() => openNewDealTab()}
              onLaunchOrderFromDeal={(deal) => launchOrderFromDeal(deal, onLaunchOrderEntry)}
              onOpenOtherCostsForDeal={onOpenOtherCostsForDeal}
              onArchiveDeal={handleArchiveDeal}
              onDeleteDeal={handleDeleteDeal}
              onDropContractOnDeal={handleDropContractOnDeal}
            />

            <section className="panel pacta-ledger-split__main">
              <TableToolbar
                label="筛选合同"
                activeFilters={activeFilters}
                onReset={activeFilters.length || search || groupBy !== 'none' ? resetAllFilters : undefined}
                summary={`共 ${sortedRows.length} 项合同产品`}
              >
                <SegmentedControl
                  ariaLabel="合同方向"
                  value={kindFilter}
                  onChange={(v) => onKindFilterChange(v as ContractKindFilter)}
                  options={[
                    { value: 'all', label: '全部采销' },
                    { value: 'sale', label: '销售合同' },
                    { value: 'purchase', label: '采购合同' },
                  ]}
                />
                <SearchField
                  ariaLabel="搜索合同号、FC 编码、产品或主体"
                  className="pacta-toolbar-search"
                  placeholder="搜索合同号、FC 码、归组、产品、主体..."
                  value={search}
                  onValueChange={setSearch}
                />
                <ChoiceSelectControl
                  ariaLabel="分组方式"
                  label="分组方式"
                  options={CONTRACT_GROUP_OPTIONS}
                  selectedValues={[groupBy]}
                  showEmptyOption={false}
                  onSelectedValuesChange={(values) => {
                    const next = (values[0] as ContractGroupBy) ?? 'none'
                    setGroupBy(next)
                    setCollapsedGroups(new Set())
                  }}
                  sortOptions={false}
                />
              </TableToolbar>

              {error ? (
                <ErrorState message={error} action={<Button onClick={() => void loadContracts()}>重试</Button>} />
              ) : null}
              {loading ? (
                <LoadingState message="正在加载合同履约台账..." />
              ) : (
                <DataTable<ContractProductRow>
                  ariaLabel="合同履约台账"
                  tableClassName="pacta-centered-header-table"
                  rows={sortedRows}
                  rowKey={(row) => row.rowKey}
                  stickyFirstColumn
                  sort={sort}
                  onSort={handleSort}
                  rowGroupPath={groupBy === 'none' ? undefined : contractRowGroupPath}
                  collapsedGroupKeys={collapsedGroups}
                  onToggleGroup={toggleGroup}
                  emptyTitle={selectedDeal ? `归组「${selectedDeal.name}」暂无匹配的采销合同` : '暂无匹配的采销合同'}
                  emptyAction={
                    selectedDeal ? (
                      <div className="pacta-inline-actions">
                        <Button
                          variant="primary"
                          icon={<Settings size={14} aria-hidden="true" />}
                          onClick={() => openDealSettingsTab(selectedDeal.id)}
                        >
                          打开归组设置
                        </Button>
                        <Button onClick={resetAllFilters}>查看全部合同</Button>
                      </div>
                    ) : activeFilters.length || search || groupBy !== 'none' ? (
                      <Button onClick={resetAllFilters}>清除筛选</Button>
                    ) : undefined
                  }
                  onRowClick={(row) => openContractTab(row.contract.contractId)}
                  onRowContextMenu={openContextMenu}
                  rowPopupState={(row) => ({
                    hasPopup: 'menu',
                    expanded: contextMenu?.row.rowKey === row.rowKey,
                    controls: contextMenu?.row.rowKey === row.rowKey ? 'pacta-contract-row-menu' : undefined,
                  })}
                  getRowProps={(row) => {
                    const rowDeal = row.contract.dealId ? dealsById.get(row.contract.dealId) : null
                    const canDrag = !readOnlyPreview && (!rowDeal || rowDeal.status === 'active')
                    return {
                      'data-menu-open': contextMenu?.row.rowKey === row.rowKey ? true : undefined,
                      draggable: canDrag,
                      onDragStart: canDrag
                        ? (event) => {
                            event.dataTransfer.effectAllowed = 'move'
                            event.dataTransfer.setData('text/plain', row.contract.contractId)
                          }
                        : undefined,
                    }
                  }}
                  columns={tableColumns}
                />
              )}

              <FloatingPopover
                id="pacta-contract-row-menu"
                className="pacta-row-context-menu"
                exclusiveGroup="pacta-row-actions"
                anchorPoint={contextMenu?.point ?? { x: 0, y: 0 }}
                open={Boolean(contextMenu)}
                initialFocus={Boolean(contextMenu?.initialFocus)}
                returnFocusRef={contextMenuAnchorRef}
                mobileSheet
                role="menu"
                width={236}
                label={contextMenu ? `合同 ${contextMenu.row.contract.code} 操作` : '合同操作'}
                onClose={() => closeContextMenu(true)}
              >
                {contextMenu ? (
                  <>
                    <div className="pacta-row-context-menu__header">
                      <strong>{resolveContractPrimaryTitle(contextMenu.row.contract)}</strong>
                      <span>
                        {contextMenu.row.contract.code} · {contextMenu.row.contract.contractKind === 'sale' ? '销售合同' : '采购合同'}
                      </span>
                    </div>
                    <div className="pacta-row-context-menu__actions">
                      <Button
                        role="menuitem"
                        variant="secondary"
                        icon={<Eye size={14} aria-hidden="true" />}
                        onClick={() => {
                          const targetId = contextMenu.row.contract.contractId
                          closeContextMenu(false)
                          openContractTab(targetId)
                        }}
                      >
                        查看合同详情
                      </Button>
                      <Button
                        role="menuitem"
                        variant="secondary"
                        icon={<Truck size={14} aria-hidden="true" />}
                        onClick={() => {
                          const target = contextMenu.row
                          closeContextMenu(false)
                          handleLaunchFromContract(target.contract, target.product, 'dispatch')
                        }}
                      >
                        排车制单
                      </Button>
                      <Button
                        role="menuitem"
                        variant="secondary"
                        icon={<Plus size={14} aria-hidden="true" />}
                        onClick={() => {
                          const target = contextMenu.row
                          closeContextMenu(false)
                          handleLaunchFromContract(target.contract, target.product, 'order')
                        }}
                      >
                        录入订单
                      </Button>
                      <Button
                        role="menuitem"
                        variant="secondary"
                        icon={<Pencil size={14} aria-hidden="true" />}
                        onClick={() => {
                          const targetId = contextMenu.row.contract.contractId
                          closeContextMenu(false)
                          openContractTab(targetId, { editMode: true })
                        }}
                      >
                        编辑合同
                      </Button>
                      {!readOnlyPreview && !contextMenuDealLocked ? (
                        <Button
                          role="menuitem"
                          variant="secondary"
                          icon={<FolderInput size={14} aria-hidden="true" />}
                          onClick={() => {
                            const target = contextMenu.row.contract
                            closeContextMenu(false)
                            openAssignModalForContract(target)
                          }}
                        >
                          {contextMenu.row.contract.dealId ? '更换所属归组…' : '归入合同归组…'}
                        </Button>
                      ) : null}
                      {contextMenu.row.contract.dealId ? (
                        <Button
                          role="menuitem"
                          variant="secondary"
                          icon={<Settings size={14} aria-hidden="true" />}
                          onClick={() => {
                            const targetDealId = contextMenu.row.contract.dealId!
                            closeContextMenu(false)
                            setSelectedDealFilter(targetDealId)
                            openDealSettingsTab(targetDealId)
                          }}
                        >
                          打开所属归组设置
                        </Button>
                      ) : null}
                      {contextMenu.row.contract.dealId && !readOnlyPreview && !contextMenuDealLocked ? (
                        <Button
                          role="menuitem"
                          variant="secondary"
                          icon={<Unlink size={14} aria-hidden="true" />}
                          onClick={() => {
                            const target = contextMenu.row.contract
                            closeContextMenu(false)
                            void assignContractToDeal(
                              target.contractId,
                              resolveContractPrimaryTitle(target),
                              target.dealId ?? null,
                              null,
                            )
                          }}
                        >
                          移出当前归组
                        </Button>
                      ) : null}
                    </div>
                  </>
                ) : null}
              </FloatingPopover>
            </section>
          </div>
        </Page>
      </div>

      {openTabs.map((tab) => {
        const isCurrent = activeTab === tab.tabId
        if (tab.kind === 'new') {
          return (
            <div key={tab.tabId} hidden={!isCurrent} style={isCurrent ? undefined : { display: 'none' }}>
              <NewContractTabPanel
                initialKind={tab.initialKind}
                sequence={tab.sequence}
                onOpenContractTab={(targetId) => openContractTab(targetId)}
                onLabelChange={(nextLabel) =>
                  setOpenTabs((prev) =>
                    prev.map((t) => (t.tabId === tab.tabId && t.label !== nextLabel ? { ...t, label: nextLabel } : t)),
                  )
                }
                onDirtyChange={(dirty) =>
                  setOpenTabs((prev) =>
                    prev.map((t) => (t.tabId === tab.tabId && t.dirty !== dirty ? { ...t, dirty } : t)),
                  )
                }
                onContractCreated={(saved) => handleNewContractCreated(tab.tabId, saved)}
              />
            </div>
          )
        }
        if (tab.kind === 'deal') {
          return (
            <div key={tab.tabId} hidden={!isCurrent} style={isCurrent ? undefined : { display: 'none' }}>
              <DealDetailTabPanel
                active={isCurrent}
                actionsSlot={tabsActionsSlot}
                deal={dealsById.get(tab.dealId) ?? null}
                loading={dealsLoading}
                actor={actor}
                catalog={catalog}
                owners={dealOwners}
                tradeTypes={dealTradeTypes}
                ungroupedContracts={ungroupedContracts}
                initialEditMode={tab.enterEditMode}
                onConsumeInitialEditMode={() =>
                  setOpenTabs((prev) =>
                    prev.map((t) =>
                      t.tabId === tab.tabId && t.kind === 'deal' && t.enterEditMode ? { ...t, enterEditMode: false } : t,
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
                onOpenContract={(folioContractId) => openContractTab(folioContractId)}
                onLaunchOrderEntry={onLaunchOrderEntry}
                onOpenOtherCostsForDeal={(dealId) => onOpenOtherCostsForDeal?.(dealId)}
                onArchiveDeal={handleArchiveDeal}
                onDeleteDeal={handleDeleteDeal}
                onMoveContract={handleMoveGroupedContract}
                onSaved={async () => {
                  await Promise.all([loadDeals(), loadContracts()])
                  onDataChanged()
                }}
              />
            </div>
          )
        }
        if (tab.kind === 'new-deal') {
          return (
            <div key={tab.tabId} hidden={!isCurrent} style={isCurrent ? undefined : { display: 'none' }}>
              <NewDealTabPanel
                active={isCurrent}
                actionsSlot={tabsActionsSlot}
                actor={actor}
                catalog={catalog}
                owners={dealOwners}
                tradeTypes={dealTradeTypes}
                ungroupedContracts={ungroupedContracts}
                initialContractIds={tab.initialContractIds}
                onTitleChange={(name) =>
                  setOpenTabs((prev) =>
                    prev.map((t) =>
                      t.tabId === tab.tabId && t.kind === 'new-deal'
                        ? { ...t, label: name ? `新建 · ${name}` : t.defaultLabel }
                        : t,
                    ),
                  )
                }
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
            <ContractDetailTabPanel
              active={isCurrent}
              actionsSlot={tabsActionsSlot}
              contractId={tab.contractId}
              summary={contractsById.get(tab.contractId) ?? null}
              initialEditMode={tab.enterEditMode}
              onConsumeInitialEditMode={() =>
                setOpenTabs((prev) =>
                  prev.map((t) =>
                    t.tabId === tab.tabId && t.kind === 'detail' && t.enterEditMode ? { ...t, enterEditMode: false } : t,
                  ),
                )
              }
              onOpenDeal={(dealId) => {
                setSelectedDealFilter(dealId)
                openDealSettingsTab(dealId)
              }}
              onOpenDispatchBatch={onOpenDispatchBatch}
              onLaunchOrderEntry={onLaunchOrderEntry}
              onOpenContractTab={(targetId) => openContractTab(targetId)}
              onCancelBatch={handleCancelBatch}
              onContractMetadataLoaded={handleContractMetadataLoaded}
              onDirtyChange={(dirty) =>
                setOpenTabs((prev) =>
                  prev.map((t) => (t.tabId === tab.tabId && t.dirty !== dirty ? { ...t, dirty } : t)),
                )
              }
              onDataChanged={() => {
                void loadContracts()
                void loadDeals()
                onDataChanged()
              }}
            />
          </div>
        )
      })}

      <Modal
        open={Boolean(assignTarget)}
        title={assignTarget?.dealId ? '更换所属合同归组' : '归入合同归组'}
        onClose={() => setAssignTarget(null)}
        footer={
          <ModalActions>
            {!readOnlyPreview ? (
              <Button
                icon={<FolderPlus size={14} aria-hidden="true" />}
                onClick={() => {
                  const target = assignTarget
                  setAssignTarget(null)
                  const grouped = target ? groupedContractByFolioId.get(target.contractId) : undefined
                  openNewDealTab(grouped ? [grouped.legalContractId] : undefined)
                }}
              >
                新建归组并归入
              </Button>
            ) : null}
            <Button onClick={() => setAssignTarget(null)}>取消</Button>
            <Button
              variant="primary"
              loading={savingAssign}
              onClick={() => void handleConfirmAssign()}
            >
              确认
            </Button>
          </ModalActions>
        }
      >
        {assignTarget ? (
          <div className="pacta-form-stack">
            <p className="pacta-cell-secondary" style={{ margin: 0 }}>
              合同：{resolveContractPrimaryTitle(assignTarget)}（{assignTarget.code}）
            </p>
            <SelectField
              label="目标合同归组（仅进行中归组可选）"
              value={assignDealId}
              onChange={setAssignDealId}
              options={activeDeals.map((d) => ({
                value: d.id,
                label: `${d.name}${d.customerGroupName ? ` · ${d.customerGroupName}` : ''}（${d.code}）`,
              }))}
              emptyLabel="移出归组（设为待归组）"
            />
          </div>
        ) : null}
      </Modal>

      {confirmDialog}
    </>
  )
}
