import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  ArrowLeft,
  FolderPlus,
  RefreshCw,
  RotateCcw,
  Trash2,
} from 'lucide-react'
import { isReadOnlyPreviewActive } from '@trada/shared/browserTransport'
import { TRADA_API_BASE_PATHS } from '@trada/shared/runtimeTopology'
import { Button, CopyButton, TextAction } from '@trada/ui/controls'
import { SelectField } from '@trada/ui/form'
import { PageActions } from '@trada/ui/layout'
import { ErrorState, LoadingState, MicroStatus } from '@trada/ui/states'
import { Modal, ModalActions, Page, useConfirmDialog } from '@trada/ui/surfaces'
import { DataTable, TableToolbar } from '@trada/ui/table'
import { DocumentTabsBar, type WorkspaceTab } from '@trada/ui/workspaceTabs'
import type { ContractEditorContract } from '../../../../integrations/contractEntry'
import {
  CustomerBusinessWorkbench,
  createCustomerBusinessApi,
  type CustomerBusinessHostActions,
  type PanoramaContractRow,
} from '../../../../integrations/customerBusiness'
import { api, ApiError, SESSION_EXPIRED_EVENT, toast } from '../api'
import { getContractsCache, pactaDealsCache } from '../dataCache'
import type { OrderEntryLaunch } from '../draftLaunch'
import type {
  PactaActor,
  PactaCatalog,
  PactaContractDeleteBlocker,
  PactaContractSummary,
  PactaDealSummary,
  PactaDealsPayload,
  PactaGroupedContract,
} from '../types'
import { ContractDetailTabPanel } from './ContractDetailTabPanel'
import { DealDetailTabPanel, NewDealTabPanel } from './DealTabPanels'
import { FulfillmentLineageModal, type FulfillmentLineageRequest } from './fulfillmentLineage/FulfillmentLineageModal'
import { NewContractTabPanel } from './NewContractTabPanel'

type ContractKindFilter = 'all' | 'sale' | 'purchase'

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

function resolveContractPrimaryTitle(contract: Pick<PactaContractSummary, 'title' | 'code'>): string {
  return contract.title.trim() || contract.code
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
      initialCustomerGroupId?: string | null
      initialParentContractId?: string | null
      initialDealId?: string | null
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
      initialCustomerGroupId?: string | null
    }

export interface OpenContractRequest {
  contractId: string
  editMode?: boolean
  nonce: number
}

function contractDirectionShort(kind: string | undefined): string {
  if (kind === 'sale') return '销'
  if (kind === 'purchase') return '采'
  if (kind === 'transport') return '运'
  if (kind === 'tripartite') return '三'
  return '合'
}

function formatContractTabLabel(
  contract: Pick<PactaContractSummary, 'contractKind' | 'code' | 'title'> | null,
  fallbackId: string,
): string {
  if (!contract) return `合同 · ${fallbackId.slice(0, 8)}`
  const ref = contract.title.trim() || contract.code || fallbackId.slice(0, 8)
  return `${contractDirectionShort(contract.contractKind)} · ${ref}`
}

function formatDealTabLabel(deal: Pick<PactaDealSummary, 'name' | 'code'> | null, fallbackId: string): string {
  if (!deal) return `子业务 · ${fallbackId.slice(0, 8)}`
  const ref = deal.name.trim() || deal.code || fallbackId.slice(0, 8)
  return `子业务 · ${ref}`
}

export function ContractsOrdersPage({
  actor = FALLBACK_ACTOR,
  catalog = FALLBACK_CATALOG,
  kindFilter,
  refreshKey = 0,
  initialActiveContractId = null,
  initialCustomerKey = null,
  initialDealId = null,
  openContractRequest = null,
  onClearOpenContractRequest,
  onClearInitialDealId,
  onActiveContractIdChange,
  onOpenOtherCostsForContract,
  onOpenDispatchBatch,
  onLaunchOrderEntry,
  onInvoiceSubmitted,
  onDataChanged,
}: {
  actor?: PactaActor
  catalog?: PactaCatalog
  kindFilter: ContractKindFilter
  refreshKey?: number
  initialActiveContractId?: string | null
  initialCustomerKey?: string | null
  initialDealId?: string | null
  openContractRequest?: OpenContractRequest | null
  onClearOpenContractRequest?: () => void
  onClearInitialDealId?: () => void
  onActiveContractIdChange?: (contractId: string | null) => void
  onKindFilterChange: (next: ContractKindFilter) => void
  onOpenDeal?: (dealId: string) => void
  onOpenOtherCostsForContract?: (contractId: string, dealId?: string | null) => void
  onOpenDispatchBatch: (batchId: string) => void
  onLaunchOrderEntry: (launch: OrderEntryLaunch) => void
  onOpenContractEntry?: () => void
  onInvoiceSubmitted?: () => void
  onDataChanged: () => void
}) {
  const { confirm, confirmDialog } = useConfirmDialog()
  const readOnlyPreview = isReadOnlyPreviewActive()

  const panoramaApi = useMemo(
    () =>
      createCustomerBusinessApi({
        apiBasePath: TRADA_API_BASE_PATHS.pacta,
        sessionExpiredEventName: SESSION_EXPIRED_EVENT,
      }),
    [],
  )

  const [panoramaNonce, setPanoramaNonce] = useState(0)
  const [contracts, setContracts] = useState<PactaContractSummary[]>(
    () => getContractsCache('all', 'active').read()?.contracts ?? [],
  )
  const [dealsPayload, setDealsPayload] = useState<PactaDealsPayload | null>(() => pactaDealsCache.read())
  const [dealsLoading, setDealsLoading] = useState(() => !pactaDealsCache.read())
  const [movingContractId, setMovingContractId] = useState<string | null>(null)

  const [assignTarget, setAssignTarget] = useState<{
    contractId: string
    code: string
    title: string
    dealId: string | null
  } | null>(null)
  const [assignDealId, setAssignDealId] = useState('')
  const [savingAssign, setSavingAssign] = useState(false)

  const [tabsActionsSlot, setTabsActionsSlot] = useState<HTMLDivElement | null>(null)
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
              getContractsCache('all', 'active')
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
  const [contractStatusFilter, setContractStatusFilter] = useState<'active' | 'deleted'>('active')
  const [deletedContracts, setDeletedContracts] = useState<PactaContractSummary[]>([])
  const [deletedLoading, setDeletedLoading] = useState(false)
  const [deletedError, setDeletedError] = useState('')
  const [contractDeleteBusy, setContractDeleteBusy] = useState(false)
  const [blockedDeleteDialog, setBlockedDeleteDialog] = useState<{
    code: string
    title: string
    blockers: PactaContractDeleteBlocker[]
  } | null>(null)
  const [lineageRequest, setLineageRequest] = useState<FulfillmentLineageRequest | null>(null)
  const [deepLinkSubBusinessId, setDeepLinkSubBusinessId] = useState<string | null>(initialDealId)

  const loadContracts = useCallback(async (options?: { background?: boolean }) => {
    const cache = getContractsCache('all', 'active')
    const cached = cache.read()
    const background = Boolean(options?.background && cached)
    if (cached && !background) {
      setContracts(cached.contracts)
    }
    try {
      const data = await api.listContracts({ kind: 'all', status: 'active' })
      cache.write(data)
      setContracts(data.contracts)
    } catch {
      // Panorama queries remain primary; background sync failure must not block workspace
    }
  }, [])

  const loadDeals = useCallback(async (options?: { background?: boolean }) => {
    const cached = pactaDealsCache.read()
    const background = Boolean(options?.background && cached)
    if (!background) setDealsLoading(true)
    try {
      const data = await api.listDeals()
      pactaDealsCache.write(data)
      setDealsPayload(data)
    } catch {
      // Non-blocking
    } finally {
      if (!background) setDealsLoading(false)
    }
  }, [])

  const loadDeletedContracts = useCallback(async () => {
    setDeletedLoading(true)
    setDeletedError('')
    try {
      const data = await api.listContracts({ kind: 'all', status: 'deleted' })
      setDeletedContracts(data.contracts)
    } catch (cause) {
      setDeletedError(cause instanceof ApiError ? cause.message : '加载合同回收站失败')
    } finally {
      setDeletedLoading(false)
    }
  }, [])

  const refreshAll = useCallback(async () => {
    setPanoramaNonce((n) => n + 1)
    await Promise.all([loadContracts(), loadDeals()])
    if (contractStatusFilter === 'deleted') {
      await loadDeletedContracts()
    }
    onDataChanged()
  }, [loadContracts, loadDeals, contractStatusFilter, loadDeletedContracts, onDataChanged])

  useEffect(() => {
    void loadContracts({ background: Boolean(getContractsCache('all', 'active').read()) })
    void loadDeals({ background: Boolean(pactaDealsCache.read()) })
  }, [refreshKey, loadContracts, loadDeals])

  useEffect(() => {
    if (contractStatusFilter === 'deleted') {
      void loadDeletedContracts()
    }
  }, [contractStatusFilter, refreshKey, loadDeletedContracts])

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

  const openNewContractTab = useCallback(
    (options?: {
      direction?: 'sale' | 'purchase'
      customerGroupId?: string | null
      parentContractId?: string | null
      dealId?: string | null
    }) => {
      newTabSeqRef.current += 1
      const tabId = `new-contract-${newTabSeqRef.current}-${Date.now()}`
      const initialKind: 'sale' | 'purchase' =
        options?.direction ?? (kindFilter === 'sale' ? 'sale' : 'purchase')
      setOpenTabs((prev) => {
        let maxSeq = 0
        for (const tab of prev) {
          if (tab.kind === 'new' && tab.sequence > maxSeq) maxSeq = tab.sequence
        }
        const seq = maxSeq + 1
        const baseLabel = options?.parentContractId ? '新建补充协议' : '新录入合同'
        const label = seq > 1 ? `${baseLabel} #${seq}` : baseLabel
        return [
          ...prev,
          {
            tabId,
            kind: 'new',
            sequence: seq,
            initialKind,
            initialCustomerGroupId: options?.customerGroupId ?? null,
            initialParentContractId: options?.parentContractId ?? null,
            initialDealId: options?.dealId ?? null,
            label,
            dirty: false,
          },
        ]
      })
      setActiveTab(tabId)
    },
    [kindFilter],
  )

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
    (options?: { initialContractIds?: string[]; initialCustomerGroupId?: string | null }) => {
      if (readOnlyPreview) return
      newDealTabSeqRef.current += 1
      const seq = newDealTabSeqRef.current
      const tabId = `new-deal-${seq}-${Date.now()}`
      setOpenTabs((prev) => {
        const hasNew = prev.some((t) => t.kind === 'new-deal')
        const defaultLabel = hasNew ? `新建子业务 #${seq}` : '新建子业务'
        return [
          ...prev,
          {
            tabId,
            kind: 'new-deal',
            defaultLabel,
            label: defaultLabel,
            dirty: false,
            initialContractIds: options?.initialContractIds,
            initialCustomerGroupId: options?.initialCustomerGroupId ?? null,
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
    async (
      tempTabId: string,
      saved: ContractEditorContract,
      meta?: { initialDealId?: string | null },
    ) => {
      if (meta?.initialDealId) {
        try {
          await api.assignContractDeal(saved.id, meta.initialDealId)
        } catch {
          // Non-blocking: contract itself is saved
        }
      }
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
      await refreshAll()
    },
    [refreshAll],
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
      setActiveTab((cur) => (cur === tempTabId ? nextTabId : cur))
      await refreshAll()
    },
    [refreshAll],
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
    const params = new URLSearchParams(window.location.search)
    if (params.get('from') === 'richer' && params.get('openDealTab') !== '1') {
      setDeepLinkSubBusinessId(initialDealId)
    } else {
      openDealSettingsTab(initialDealId)
    }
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
                title: '关闭未保存的新建子业务？',
                message: '该新建子业务标签内有尚未保存的内容，关闭标签将丢弃已填写的数据。',
                impact: [target.label],
                confirmLabel: '放弃内容并关闭',
              }
            : target.kind === 'deal'
              ? {
                  title: '关闭未保存的子业务设置？',
                  message: '该子业务设置标签内有未保存的修改，关闭标签将丢弃这些改动。',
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
    async (deal: Pick<PactaDealSummary, 'id' | 'name' | 'code'>) => {
      const ok = await confirm({
        title: '确认归档锁定子业务',
        message: `归档后「${deal.name}」（${deal.code}）将变为只读锁定，不能再编辑、移入合同或新增费用。`,
        confirmLabel: '确认归档',
      })
      if (!ok) return
      try {
        await api.archiveDeal(deal.id)
        toast('子业务已归档锁定')
        await refreshAll()
      } catch (cause) {
        toast(cause instanceof ApiError ? cause.message : '归档失败', 'error')
      }
    },
    [confirm, refreshAll],
  )

  const handleDeleteDeal = useCallback(
    async (deal: Pick<PactaDealSummary, 'id' | 'name' | 'code'>) => {
      const ok = await confirm({
        title: '确认删除空子业务',
        message: `确定永久删除空子业务「${deal.name}」（${deal.code}）吗？此操作不可恢复。`,
        confirmLabel: '按住永久删除',
        confirmMode: 'hold',
        confirmVariant: 'danger',
      })
      if (!ok) return
      try {
        await api.deleteDeal(deal.id)
        toast('空子业务已删除')
        removeTabImmediately(`deal:${deal.id}`)
        await refreshAll()
      } catch (cause) {
        toast(cause instanceof ApiError ? cause.message : '删除失败', 'error')
      }
    },
    [confirm, removeTabImmediately, refreshAll],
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
            : `已将合同「${contractTitle}」移出子业务`,
        )
        await refreshAll()
      } catch (cause) {
        toast(cause instanceof ApiError ? cause.message : '调整合同子业务归属失败', 'error')
      } finally {
        setMovingContractId(null)
      }
    },
    [dealsById, refreshAll],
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

  const handleDeleteContract = useCallback(
    async (contract: { contractId: string; code: string; title: string; version: number }) => {
      if (contractDeleteBusy) return
      setContractDeleteBusy(true)
      try {
        const check = await api.checkDeleteContract(contract.contractId)
        if (!check.deletable) {
          setBlockedDeleteDialog({
            code: contract.code,
            title: contract.title,
            blockers: check.blockers,
          })
          return
        }
        const ok = await confirm({
          title: '确认删除合同',
          message: `确定将合同「${contract.code} · ${contract.title}」移入回收站吗？`,
          impact: ['移入回收站后保留 30 天，期间可随时恢复或手动立即彻底删除。'],
          confirmLabel: '确认删除',
          confirmVariant: 'danger',
        })
        if (!ok) return
        await api.deleteContract(contract.contractId, contract.version)
        toast(`已将合同 ${contract.code} 移入回收站（30 天内可恢复）`)
        await refreshAll()
      } catch (cause) {
        toast(cause instanceof ApiError ? cause.message : '删除合同失败', 'error')
      } finally {
        setContractDeleteBusy(false)
      }
    },
    [contractDeleteBusy, confirm, refreshAll],
  )

  const handleRestoreContract = async (contract: PactaContractSummary) => {
    if (contractDeleteBusy) return
    setContractDeleteBusy(true)
    try {
      await api.restoreContract(contract.contractId)
      toast(`已恢复合同 ${contract.code}`)
      await refreshAll()
    } catch (cause) {
      toast(cause instanceof ApiError ? cause.message : '恢复合同失败', 'error')
    } finally {
      setContractDeleteBusy(false)
    }
  }

  const handlePurgeContract = async (contract: PactaContractSummary) => {
    if (contractDeleteBusy) return
    const ok = await confirm({
      title: '确认立即彻底删除合同',
      message: `确定立即彻底删除合同「${contract.code} · ${contract.title}」吗？`,
      impact: ['删除后将立即从数据库与附件中物理移除，无法通过回收站恢复。'],
      confirmLabel: '确认彻底删除',
      confirmVariant: 'danger',
      confirmMode: 'hold',
    })
    if (!ok) return
    setContractDeleteBusy(true)
    try {
      await api.purgeContract(contract.contractId)
      toast(`已彻底删除合同 ${contract.code}`)
      await refreshAll()
    } catch (cause) {
      toast(cause instanceof ApiError ? cause.message : '彻底删除失败', 'error')
    } finally {
      setContractDeleteBusy(false)
    }
  }

  const handleEmptyContractRecycleBin = async () => {
    if (contractDeleteBusy || !deletedContracts.length) return
    const preview = deletedContracts.slice(0, 3).map((c) => c.code).join('、')
    const ok = await confirm({
      title: '确认清空合同回收站',
      message: `确定立即彻底清空当前回收站内的 ${deletedContracts.length} 份已删除合同（含 ${preview}${deletedContracts.length > 3 ? ' 等' : ''}）吗？`,
      impact: ['清空后将立即从数据库与附件中物理移除，无法恢复。'],
      confirmLabel: `确认清空 ${deletedContracts.length} 份`,
      confirmVariant: 'danger',
      confirmMode: 'hold',
    })
    if (!ok) return
    setContractDeleteBusy(true)
    try {
      const res = await api.purgeContractRecycleBin()
      toast(
        res.skippedBlocked > 0
          ? `已彻底清理 ${res.purged} 份合同，另有 ${res.skippedBlocked} 份仍有关联未删除单据已跳过`
          : `已彻底清空 ${res.purged} 份已删除合同`,
      )
      await refreshAll()
    } catch (cause) {
      toast(cause instanceof ApiError ? cause.message : '清空回收站失败', 'error')
    } finally {
      setContractDeleteBusy(false)
    }
  }

  const handleCancelBatch = async (batchId: string) => {
    const ok = await confirm({
      title: '确认取消履约订单？',
      message: '取消后该订单将不再占用合同余量。',
      confirmLabel: '确认取消',
      confirmVariant: 'danger',
    })
    if (!ok) return
    try {
      await api.cancelBatch(batchId)
      toast('已取消履约订单')
      await refreshAll()
    } catch (cause) {
      toast(cause instanceof ApiError ? cause.message : '取消订单失败', 'error')
    }
  }

  const handleConfirmAssign = async () => {
    if (!assignTarget) return
    setSavingAssign(true)
    try {
      await assignContractToDeal(
        assignTarget.contractId,
        assignTarget.title || assignTarget.code,
        assignTarget.dealId ?? null,
        assignDealId || null,
      )
      setAssignTarget(null)
    } finally {
      setSavingAssign(false)
    }
  }

  const handleDispatchFromPanorama = useCallback(
    (contract: PanoramaContractRow) => {
      const summary = contractsById.get(contract.folioContractId)
      const firstProd = summary?.productProgress[0]
      const launch: OrderEntryLaunch = {
        mode: contract.contractKind === 'purchase' ? 'from_purchase' : 'from_sale',
        primaryAction: 'dispatch',
        nonce: Date.now() + Math.random(),
        saleContractId: contract.contractKind === 'sale' ? contract.folioContractId : undefined,
        purchaseContractId: contract.contractKind === 'purchase' ? contract.folioContractId : undefined,
        productId: firstProd?.productId || contract.productIds[0] || undefined,
      }
      onLaunchOrderEntry(launch)
    },
    [contractsById, onLaunchOrderEntry],
  )

  const hostActions = useMemo<CustomerBusinessHostActions>(
    () => ({
      canWrite: !readOnlyPreview,
      recycleBinCount: deletedContracts.length,
      onOpenRecycleBin: () => setContractStatusFilter('deleted'),
      onCreateSubBusiness: (ctx) =>
        openNewDealTab({ initialCustomerGroupId: ctx.customerGroupId }),
      onCreateContract: (ctx) =>
        openNewContractTab({
          direction: ctx.direction,
          customerGroupId: ctx.customerGroupId,
          dealId: ctx.subBusinessId,
        }),
      onEditSubBusiness: (sub) => openDealSettingsTab(sub.id, { editMode: true }),
      onArchiveSubBusiness: (sub) =>
        void handleArchiveDeal({ id: sub.id, name: sub.name, code: sub.code || sub.id }),
      onDeleteSubBusiness: (sub) =>
        void handleDeleteDeal({ id: sub.id, name: sub.name, code: sub.code || sub.id }),
      onOpenContractDetail: (contract) => openContractTab(contract.folioContractId),
      onEditContract: (contract) => openContractTab(contract.folioContractId, { editMode: true }),
      onCreateAddendum: (contract) =>
        openNewContractTab({
          direction: contract.contractKind === 'purchase' ? 'purchase' : 'sale',
          customerGroupId: contract.customerGroupId,
          parentContractId: contract.folioContractId,
          dealId: contract.dealId,
        }),
      onAssignContractToSubBusiness: async (contract, targetSubId) => {
        await assignContractToDeal(
          contract.folioContractId,
          contract.title || contract.contractNumber,
          contract.dealId,
          targetSubId,
        )
      },
      onOpenAssignSubBusinessModal: (contract) => {
        const sourceDeal = contract.dealId ? dealsById.get(contract.dealId) : null
        if (sourceDeal && sourceDeal.status !== 'active') {
          toast(`「${sourceDeal.name}」已归档只读，不可调整合同归属`, 'error')
          return
        }
        setAssignTarget({
          contractId: contract.folioContractId,
          code: contract.code,
          title: contract.title || contract.contractNumber,
          dealId: contract.dealId,
        })
        setAssignDealId(contract.dealId ?? activeDeals[0]?.id ?? '')
      },
      onDispatchContract: handleDispatchFromPanorama,
      onRecordCost: onOpenOtherCostsForContract
        ? (anchor) => {
            if (anchor.scopeKind === 'deal') {
              onOpenOtherCostsForContract('', anchor.scopeId)
              return
            }
            const grouped = groupedContractByFolioId.get(anchor.scopeId)
            const summary = contractsById.get(anchor.scopeId)
            onOpenOtherCostsForContract(
              grouped?.legalContractId ?? anchor.scopeId,
              summary?.dealId ?? grouped?.dealId ?? null,
            )
          }
        : undefined,
      onOpenLineage: (anchor) => {
        if (anchor.scopeKind === 'contract') {
          setLineageRequest({
            rootKind: 'folio_contract',
            rootId: anchor.scopeId,
            title: anchor.label,
          })
        }
      },
      onDeleteContract: (contract) =>
        void handleDeleteContract({
          contractId: contract.folioContractId,
          code: contract.code,
          title: contract.title || contract.contractNumber,
          version: contract.version,
        }),
    }),
    [
      readOnlyPreview,
      deletedContracts.length,
      openNewDealTab,
      openNewContractTab,
      openDealSettingsTab,
      handleArchiveDeal,
      handleDeleteDeal,
      openContractTab,
      assignContractToDeal,
      dealsById,
      activeDeals,
      handleDispatchFromPanorama,
      onOpenOtherCostsForContract,
      groupedContractByFolioId,
      contractsById,
      handleDeleteContract,
    ],
  )

  const tabOptions: WorkspaceTab<string>[] = [
    { value: 'list', label: '合同管理', pinned: true },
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
        label="合同管理标签"
        options={tabOptions}
        value={activeTab}
        onChange={setActiveTab}
        onCloseTab={(tabId) => void handleCloseTab(tabId)}
        onAddTab={() => openNewContractTab()}
        addTabLabel="新录入合同"
        actionsRef={setTabsActionsSlot}
        actions={
          activeTab === 'list' ? (
            <PageActions>
              <Button
                icon={<RefreshCw size={14} aria-hidden="true" />}
                onClick={() => void refreshAll()}
              >
                刷新
              </Button>
            </PageActions>
          ) : undefined
        }
      />

      <div hidden={activeTab !== 'list'} style={activeTab === 'list' ? undefined : { display: 'none' }}>
        <Page title="合同管理">
          {contractStatusFilter === 'deleted' ? (
            <section className="panel">
              <TableToolbar
                label="合同回收站"
                summary={`回收站共 ${deletedContracts.length} 份已删除合同（30 天内可恢复）`}
                actions={
                  <PageActions>
                    <Button
                      icon={<ArrowLeft size={14} aria-hidden="true" />}
                      onClick={() => setContractStatusFilter('active')}
                    >
                      返回客户业务
                    </Button>
                    {deletedContracts.length > 0 && !readOnlyPreview ? (
                      <Button
                        variant="danger"
                        icon={<Trash2 size={14} aria-hidden="true" />}
                        disabled={contractDeleteBusy}
                        onClick={() => void handleEmptyContractRecycleBin()}
                      >
                        清空回收站
                      </Button>
                    ) : null}
                  </PageActions>
                }
              >
                {null}
              </TableToolbar>

              {deletedError ? (
                <ErrorState
                  message={deletedError}
                  action={<Button onClick={() => void loadDeletedContracts()}>重试</Button>}
                />
              ) : null}

              {deletedLoading ? (
                <LoadingState message="正在加载合同回收站..." />
              ) : (
                <DataTable<PactaContractSummary>
                  tableId="pacta.contracts.deleted"
                  viewMode="compact"
                  ariaLabel="合同回收站"
                  rows={deletedContracts}
                  rowKey={(c) => c.contractId}
                  emptyTitle="合同回收站为空"
                  columns={[
                    {
                      key: 'code',
                      title: '合同编号',
                      width: 'content',
                      minWidth: 120,
                      render: (c) => <CopyButton value={c.code} />,
                    },
                    {
                      key: 'title',
                      title: '合同名称',
                      width: 'content',
                      minWidth: 200,
                      render: (c) => c.title || c.code,
                    },
                    {
                      key: 'kind',
                      title: '方向',
                      width: 'status',
                      minWidth: 84,
                      render: (c) => (
                        <MicroStatus tone="neutral">
                          {c.contractKind === 'sale'
                            ? '销售'
                            : c.contractKind === 'purchase'
                              ? '采购'
                              : c.contractKind}
                        </MicroStatus>
                      ),
                    },
                    {
                      key: 'counterparty',
                      title: '往来方 / 集团',
                      width: 'content',
                      minWidth: 160,
                      render: (c) => c.counterpartyEntityNames.join('、') || c.customerGroupName || '—',
                    },
                    {
                      key: 'deletedBy',
                      title: '删除人',
                      width: 'content',
                      minWidth: 100,
                      render: (c) => c.deletedByDisplayName || '—',
                    },
                    {
                      key: 'deletedAt',
                      title: '删除时间',
                      width: 'date',
                      minWidth: 140,
                      render: (c) => (c.deletedAt ? c.deletedAt.slice(0, 16).replace('T', ' ') : '—'),
                    },
                    {
                      key: 'actions',
                      title: '操作',
                      width: 'actions',
                      minWidth: 150,
                      render: (c) => (
                        <span style={{ display: 'inline-flex', alignItems: 'center', gap: 10 }}>
                          <TextAction
                            icon={<RotateCcw size={13} aria-hidden="true" />}
                            disabled={contractDeleteBusy || readOnlyPreview}
                            onClick={() => void handleRestoreContract(c)}
                          >
                            恢复
                          </TextAction>
                          <TextAction
                            danger
                            disabled={contractDeleteBusy || readOnlyPreview}
                            onClick={() => void handlePurgeContract(c)}
                          >
                            彻底删除
                          </TextAction>
                        </span>
                      ),
                    },
                  ]}
                />
              )}
            </section>
          ) : (
            <CustomerBusinessWorkbench
              host="pacta"
              api={panoramaApi}
              initialCustomerKey={initialCustomerKey}
              initialSubBusinessId={deepLinkSubBusinessId}
              refreshNonce={refreshKey + panoramaNonce}
              hostActions={hostActions}
            />
          )}
        </Page>
      </div>

      {openTabs.map((tab) => {
        const isCurrent = activeTab === tab.tabId
        if (tab.kind === 'new') {
          return (
            <div key={tab.tabId} hidden={!isCurrent} style={isCurrent ? undefined : { display: 'none' }}>
              <NewContractTabPanel
                initialKind={tab.initialKind}
                initialCustomerGroupId={tab.initialCustomerGroupId}
                initialParentContractId={tab.initialParentContractId}
                initialDealId={tab.initialDealId}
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
                onContractCreated={(saved, meta) => void handleNewContractCreated(tab.tabId, saved, meta)}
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
                onArchiveDeal={handleArchiveDeal}
                onDeleteDeal={handleDeleteDeal}
                onMoveContract={handleMoveGroupedContract}
                onSaved={refreshAll}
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
                initialCustomerGroupId={tab.initialCustomerGroupId}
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
        const detailSummary = contractsById.get(tab.contractId) ?? null
        const detailDeal = detailSummary?.dealId ? dealsById.get(detailSummary.dealId) ?? null : null
        const detailDealLocked = Boolean(detailDeal && detailDeal.status !== 'active')
        return (
          <div key={tab.tabId} hidden={!isCurrent} style={isCurrent ? undefined : { display: 'none' }}>
            <ContractDetailTabPanel
              active={isCurrent}
              actionsSlot={tabsActionsSlot}
              actor={actor}
              allContracts={contracts}
              contractId={tab.contractId}
              summary={detailSummary}
              initialEditMode={tab.enterEditMode}
              onConsumeInitialEditMode={() =>
                setOpenTabs((prev) =>
                  prev.map((t) =>
                    t.tabId === tab.tabId && t.kind === 'detail' && t.enterEditMode ? { ...t, enterEditMode: false } : t,
                  ),
                )
              }
              onOpenDeal={(dealId) => openDealSettingsTab(dealId)}
              onOpenOtherCosts={
                onOpenOtherCostsForContract && !detailDealLocked
                  ? () => {
                      const grouped = groupedContractByFolioId.get(tab.contractId)
                      onOpenOtherCostsForContract(
                        grouped?.legalContractId ?? tab.contractId,
                        detailSummary?.dealId ?? grouped?.dealId ?? null,
                      )
                    }
                  : undefined
              }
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
              onInvoiceSubmitted={onInvoiceSubmitted}
              onDataChanged={() => void refreshAll()}
            />
          </div>
        )
      })}

      <Modal
        open={Boolean(assignTarget)}
        title={assignTarget?.dealId ? '更换所属子业务' : '移入子业务'}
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
                  openNewDealTab({
                    initialContractIds: grouped ? [grouped.legalContractId] : undefined,
                  })
                }}
              >
                新建子业务并归入
              </Button>
            ) : null}
            <Button onClick={() => setAssignTarget(null)}>取消</Button>
            <Button variant="primary" loading={savingAssign} onClick={() => void handleConfirmAssign()}>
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
              label="目标子业务（仅生效中子业务可选）"
              value={assignDealId}
              onChange={setAssignDealId}
              options={activeDeals.map((d) => ({
                value: d.id,
                label: `${d.name}${d.customerGroupName ? ` · ${d.customerGroupName}` : ''}（${d.code}）`,
              }))}
              emptyLabel="移出子业务（设为未归组合同）"
            />
          </div>
        ) : null}
      </Modal>

      <Modal
        open={Boolean(blockedDeleteDialog)}
        onClose={() => setBlockedDeleteDialog(null)}
        title={`暂无法删除合同 · ${blockedDeleteDialog?.code ?? ''}`}
      >
        {blockedDeleteDialog ? (
          <>
            <p style={{ marginTop: 0 }}>
              合同「{blockedDeleteDialog.code} · {blockedDeleteDialog.title}」当前仍关联以下未删除单据：
            </p>
            <ul style={{ margin: '8px 0 16px', paddingLeft: 20 }}>
              {blockedDeleteDialog.blockers.map((b, idx) => (
                <li key={`${b.category}-${idx}`} style={{ marginBottom: 6 }}>
                  <strong>{b.label}</strong>：{b.summary}
                  {b.references.length > 0 ? (
                    <div className="pacta-cell-secondary">
                      单号：{b.references.map((r) => r.code).filter(Boolean).join('、')}
                    </div>
                  ) : null}
                </li>
              ))}
            </ul>
            <p className="pacta-cell-secondary" style={{ marginTop: 0 }}>
              将关联的订单移入回收站后，即可立即删除本合同。
            </p>
            <ModalActions align="end">
              <Button variant="primary" onClick={() => setBlockedDeleteDialog(null)}>
                知道了
              </Button>
            </ModalActions>
          </>
        ) : null}
      </Modal>

      <FulfillmentLineageModal
        request={lineageRequest}
        onClose={() => setLineageRequest(null)}
        onOpenContract={(targetId) => openContractTab(targetId)}
        onOpenDispatchBatch={onOpenDispatchBatch}
      />

      {confirmDialog}
    </>
  )
}
