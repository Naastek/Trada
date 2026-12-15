import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent } from 'react'
import {
  Archive,
  ArchiveRestore,
  ArrowRight,
  ChevronDown,
  ExternalLink,
  FilePlus2,
  FolderKanban,
  FolderPlus,
  GitBranch,
  MoreHorizontal,
  Plus,
  ReceiptText,
  Trash2,
  Truck,
  X,
} from 'lucide-react'
import { ChoiceSelectControl } from '@trada/ui/choiceSelect'
import { Button, IconButton } from '@trada/ui/controls'
import { FloatingPopover, useOverlayHandle } from '@trada/ui/floating'
import { SearchField } from '@trada/ui/form'
import { MISSING_VALUE, formatMoney, formatPercent, formatQuantity } from '@trada/ui/format'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import { DataTable, type DataTableColumn, type DataTableRowClickMeta } from '@trada/ui/table'
import {
  CustomerBusinessLineageModal,
  type CustomerBusinessLineageAnchor,
} from './CustomerBusinessLineageModal'
import {
  OrdersCostsDrawer,
  type DrawerTabKey,
  type OrdersCostsDrawerAnchor,
} from './OrdersCostsDrawer'
import { ShareBandSection } from './ShareBandSection'
import {
  ALL_CUSTOMERS_KEY,
  PENDING_ATTRIBUTION_BUCKET_KEY,
  STOCKPILE_PURCHASE_BUCKET_KEY,
  UNGROUPED_SUB_BUSINESS_ID,
  type CustomerBusinessApiClient,
  type CustomerBusinessHost,
  type CustomerBusinessHostActions,
  type CustomerBusinessHostContext,
  type CustomerBusinessMetric,
  type CustomerBusinessStatusFilter,
  type CustomerBusinessWorkspacePayload,
  type CustomerDirectoryItem,
  type CustomerDirectoryPayload,
  type PanoramaContractRow,
  type SubBusinessShareItem,
} from './types'
import './styles.css'

export interface CustomerBusinessWorkbenchProps {
  host: CustomerBusinessHost
  api: CustomerBusinessApiClient
  initialCustomerKey?: string | null
  initialSubBusinessId?: string | null
  statusFilter?: CustomerBusinessStatusFilter
  onStatusFilterChange?: (next: CustomerBusinessStatusFilter) => void
  onSelectionChange?: (selection: { customerKey: string; subBusinessId: string | null }) => void
  refreshNonce?: number
  hostActions?: CustomerBusinessHostActions
}

const METRIC_OPTIONS = [
  { value: 'sale_tonnage', label: '销售合同吨数' },
  { value: 'sale_tax_inclusive_amount', label: '销售合同额（含税）' },
]

const STATUS_OPTIONS = [
  { value: 'active', label: '生效中' },
  { value: 'archived', label: '已归档' },
  { value: 'all', label: '全部状态' },
]

const NATURE_LABELS: Record<PanoramaContractRow['documentNature'], string> = {
  formal: '正式',
  framework: '框架',
  addendum: '补充',
  quotation: '报价',
  other: '其他',
}

const WIDE_DESKTOP_MEDIA_QUERY = '(min-width: 840px)'

export type WorkbenchAccordionPane = 'customers' | 'contracts' | 'fulfillment'

function readIsWideDesktop(): boolean {
  if (typeof window === 'undefined') return true
  if (typeof window.matchMedia === 'function') {
    return window.matchMedia(WIDE_DESKTOP_MEDIA_QUERY).matches
  }
  return window.innerWidth >= 840
}

export function CustomerBusinessWorkbench({
  host,
  api,
  initialCustomerKey,
  initialSubBusinessId,
  statusFilter: controlledStatusFilter,
  onStatusFilterChange,
  onSelectionChange,
  refreshNonce = 0,
  hostActions,
}: CustomerBusinessWorkbenchProps) {
  const [internalStatus, setInternalStatus] = useState<CustomerBusinessStatusFilter>('active')
  const statusFilter = controlledStatusFilter ?? internalStatus
  const setStatusFilter = useCallback(
    (next: CustomerBusinessStatusFilter) => {
      setInternalStatus(next)
      onStatusFilterChange?.(next)
    },
    [onStatusFilterChange],
  )

  const [activeAccordionPane, setActiveAccordionPane] = useState<WorkbenchAccordionPane>('contracts')
  const [customerSearch, setCustomerSearch] = useState('')
  const [directory, setDirectory] = useState<CustomerDirectoryPayload | null>(null)
  const [directoryLoading, setDirectoryLoading] = useState(true)
  const [directoryError, setDirectoryError] = useState<string | null>(null)

  const [selectedCustomerKey, setSelectedCustomerKey] = useState<string>(
    initialCustomerKey?.trim() || '',
  )
  const [selectedSubBusinessId, setSelectedSubBusinessId] = useState<string | null>(
    initialSubBusinessId?.trim() || null,
  )
  const [metric, setMetric] = useState<CustomerBusinessMetric>('sale_tonnage')
  const [contractQuery, setContractQuery] = useState('')
  const [selectedProductId, setSelectedProductId] = useState<string>('')

  const [workspace, setWorkspace] = useState<CustomerBusinessWorkspacePayload | null>(null)
  const [workspaceLoading, setWorkspaceLoading] = useState(false)
  const [workspaceError, setWorkspaceError] = useState<string | null>(null)
  const [drawerAnchor, setDrawerAnchor] = useState<OrdersCostsDrawerAnchor | null>(null)
  const [activeDetailTab, setActiveDetailTab] = useState<DrawerTabKey>('all')
  const [lineageAnchor, setLineageAnchor] = useState<CustomerBusinessLineageAnchor | null>(null)
  const [isWideDesktop, setIsWideDesktop] = useState<boolean>(readIsWideDesktop)
  const pendingAutoDrillRef = useRef<{ customerKey: string; tab: DrawerTabKey } | null>(null)

  const createMenuRef = useRef<HTMLSpanElement | null>(null)
  const [createMenuOpen, setCreateMenuOpen] = useState(false)

  const subMenu = useOverlayHandle<SubBusinessShareItem>()
  const contractMenu = useOverlayHandle<PanoramaContractRow>()

  const isCustomersExpanded = isWideDesktop && activeAccordionPane === 'customers'
  const isContractsExpanded = !isWideDesktop || activeAccordionPane === 'contracts'
  const isFulfillmentExpanded = isWideDesktop && activeAccordionPane === 'fulfillment'

  useEffect(() => {
    if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return
    const mq = window.matchMedia(WIDE_DESKTOP_MEDIA_QUERY)
    const sync = () => setIsWideDesktop(mq.matches)
    sync()
    if (typeof mq.addEventListener === 'function') {
      mq.addEventListener('change', sync)
      return () => mq.removeEventListener('change', sync)
    }
    mq.addListener(sync)
    return () => mq.removeListener(sync)
  }, [])

  // Sync external deep-link changes
  useEffect(() => {
    if (initialCustomerKey && initialCustomerKey.trim()) {
      setSelectedCustomerKey(initialCustomerKey.trim())
    }
  }, [initialCustomerKey])

  useEffect(() => {
    if (initialSubBusinessId !== undefined) {
      setSelectedSubBusinessId(initialSubBusinessId?.trim() || null)
    }
  }, [initialSubBusinessId])

  // Load left customer directory
  useEffect(() => {
    let cancelled = false
    setDirectoryLoading(true)
    setDirectoryError(null)
    api
      .fetchCustomers({ q: customerSearch.trim() || undefined, status: statusFilter })
      .then((res) => {
        if (cancelled) return
        if (!res || !Array.isArray(res.customers) || !res.specialBuckets || !res.allSummary) {
          setDirectory(null)
          return
        }
        setDirectory(res)
        setSelectedCustomerKey((prev) => {
          if (prev) return prev
          if (res.customers.length > 0) return res.customers[0]!.key
          if (res.specialBuckets.stockpilePurchase.contractCount > 0) return STOCKPILE_PURCHASE_BUCKET_KEY
          if (res.specialBuckets.pendingAttribution.contractCount > 0) return PENDING_ATTRIBUTION_BUCKET_KEY
          return ALL_CUSTOMERS_KEY
        })
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setDirectoryError(err instanceof Error ? err.message : '加载客户名录失败')
      })
      .finally(() => {
        if (!cancelled) setDirectoryLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [api, customerSearch, statusFilter, refreshNonce])

  // Load right workspace whenever selectedCustomerKey / filters change
  useEffect(() => {
    if (!selectedCustomerKey) return
    let cancelled = false
    setWorkspaceLoading(true)
    setWorkspaceError(null)
    api
      .fetchWorkspace({
        customerKey: selectedCustomerKey,
        status: statusFilter,
        q: contractQuery.trim() || undefined,
        productId: selectedProductId || undefined,
      })
      .then((res) => {
        if (cancelled) return
        if (!res || !res.customer || !Array.isArray(res.subBusinesses)) {
          setWorkspace(null)
          return
        }
        setWorkspace(res)
        const pending = pendingAutoDrillRef.current
        if (pending && pending.customerKey === selectedCustomerKey) {
          pendingAutoDrillRef.current = null
          const firstWritableSub = res.subBusinesses.find((s) => !s.isVirtual)
          if (firstWritableSub) {
            setDrawerAnchor({
              scopeKind: 'deal',
              scopeId: firstWritableSub.id,
              scopeLabel: firstWritableSub.name,
              customerKey: res.customer.key,
              customerName: res.customer.name,
              parentDeal: null,
              initialTab: pending.tab,
            })
          } else {
            const firstContract = res.salesContracts[0] ?? res.purchaseContracts[0] ?? null
            if (firstContract) {
              setDrawerAnchor({
                scopeKind: 'contract',
                scopeId: firstContract.folioContractId,
                scopeLabel: firstContract.contractNumber || firstContract.code,
                customerKey: res.customer.key,
                customerName: res.customer.name,
                parentDeal: firstContract.dealId
                  ? {
                      id: firstContract.dealId,
                      code: firstContract.dealCode || '',
                      name: firstContract.dealName || firstContract.dealCode || '所属子业务',
                    }
                  : null,
                initialTab: pending.tab,
              })
            } else {
              setDrawerAnchor(null)
            }
          }
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setWorkspaceError(err instanceof Error ? err.message : '加载客户业务全景失败')
      })
      .finally(() => {
        if (!cancelled) setWorkspaceLoading(false)
      })
    return () => {
      cancelled = true
    }
  }, [api, selectedCustomerKey, statusFilter, contractQuery, selectedProductId, refreshNonce])

  const handleSelectCustomer = useCallback(
    (nextKey: string) => {
      pendingAutoDrillRef.current = null
      setDrawerAnchor(null)
      setSelectedCustomerKey(nextKey)
      setSelectedSubBusinessId(null)
      setSelectedProductId('')
      onSelectionChange?.({ customerKey: nextKey, subBusinessId: null })
    },
    [onSelectionChange],
  )

  const handleSelectCustomerAndOpenContracts = useCallback(
    (nextKey: string) => {
      pendingAutoDrillRef.current = null
      setDrawerAnchor(null)
      setSelectedCustomerKey(nextKey)
      setSelectedSubBusinessId(null)
      setSelectedProductId('')
      setActiveAccordionPane('contracts')
      onSelectionChange?.({ customerKey: nextKey, subBusinessId: null })
    },
    [onSelectionChange],
  )

  const handleSelectCustomerFromRail = useCallback(
    (nextKey: string) => {
      if (nextKey === selectedCustomerKey) return
      if (activeAccordionPane !== 'fulfillment') {
        handleSelectCustomer(nextKey)
        return
      }
      if (nextKey === ALL_CUSTOMERS_KEY || nextKey === PENDING_ATTRIBUTION_BUCKET_KEY) {
        pendingAutoDrillRef.current = null
        setDrawerAnchor(null)
        setActiveAccordionPane('contracts')
        setSelectedCustomerKey(nextKey)
        setSelectedSubBusinessId(null)
        setSelectedProductId('')
        onSelectionChange?.({ customerKey: nextKey, subBusinessId: null })
        return
      }
      pendingAutoDrillRef.current = { customerKey: nextKey, tab: activeDetailTab }
      setSelectedCustomerKey(nextKey)
      setSelectedSubBusinessId(null)
      setSelectedProductId('')
      onSelectionChange?.({ customerKey: nextKey, subBusinessId: null })
    },
    [selectedCustomerKey, activeAccordionPane, activeDetailTab, handleSelectCustomer, onSelectionChange],
  )

  const handleCloseDetailStage = useCallback(() => {
    pendingAutoDrillRef.current = null
    setDrawerAnchor(null)
    setActiveAccordionPane('contracts')
  }, [])

  const handleToggleSubBusiness = useCallback(
    (subId: string) => {
      setSelectedSubBusinessId((prev) => {
        const next = prev === subId ? null : subId
        onSelectionChange?.({ customerKey: selectedCustomerKey, subBusinessId: next })
        return next
      })
    },
    [onSelectionChange, selectedCustomerKey],
  )

  const canAccessPacta = hostActions?.canAccessPacta ?? directory?.hostCapabilities?.canAccessPacta ?? (host === 'pacta')
  const canWrite = hostActions?.canWrite ?? directory?.hostCapabilities?.canWriteContracts ?? (host === 'pacta')

  const selectedSubBusiness = useMemo(
    () => workspace?.subBusinesses.find((s) => s.id === selectedSubBusinessId) ?? null,
    [workspace, selectedSubBusinessId],
  )

  const hostContext = useMemo<CustomerBusinessHostContext>(() => {
    const customerKey = workspace?.customer.key ?? selectedCustomerKey ?? ALL_CUSTOMERS_KEY
    const customerGroupId =
      workspace?.customer.kind === 'group' ? workspace.customer.recordId : null
    return {
      customerKey,
      customerGroupId,
      customerName: workspace?.customer.name ?? '全部合同',
      subBusinessId:
        selectedSubBusiness && !selectedSubBusiness.isVirtual ? selectedSubBusiness.id : null,
      subBusinessName:
        selectedSubBusiness && !selectedSubBusiness.isVirtual ? selectedSubBusiness.name : null,
    }
  }, [workspace, selectedCustomerKey, selectedSubBusiness])

  // Filter contracts strictly by selectedSubBusinessId WITHOUT mutating top 100% shareSummary denominator
  const visibleSalesContracts = useMemo(() => {
    const list = workspace?.salesContracts ?? []
    if (!selectedSubBusinessId) return list
    return list.filter((c) => c.subBusinessId === selectedSubBusinessId)
  }, [workspace, selectedSubBusinessId])

  const visiblePurchaseContracts = useMemo(() => {
    const list = workspace?.purchaseContracts ?? []
    if (!selectedSubBusinessId) return list
    const visibleSaleIds = new Set(visibleSalesContracts.map((s) => s.folioContractId))
    return list.filter(
      (c) =>
        c.subBusinessId === selectedSubBusinessId ||
        c.linkedSaleContracts.some((ref) => visibleSaleIds.has(ref.folioContractId)),
    )
  }, [workspace, selectedSubBusinessId, visibleSalesContracts])

  const mobileCustomerOptions = useMemo(() => {
    if (!directory) return []
    const opts = [
      {
        value: ALL_CUSTOMERS_KEY,
        label: `全部合同（${directory.allSummary.totalContractCount}）`,
      },
      ...directory.customers.map((c) => ({
        value: c.key,
        label: `${c.name}（销 ${c.saleContractCount}）`,
      })),
      {
        value: STOCKPILE_PURCHASE_BUCKET_KEY,
        label: `${directory.specialBuckets.stockpilePurchase.label}（${directory.specialBuckets.stockpilePurchase.contractCount}）`,
      },
      {
        value: PENDING_ATTRIBUTION_BUCKET_KEY,
        label: `${directory.specialBuckets.pendingAttribution.label}（${directory.specialBuckets.pendingAttribution.contractCount}）`,
      },
    ]
    return opts
  }, [directory])

  const productOptions = useMemo(
    () =>
      (workspace?.productOptions ?? []).map((p) => ({
        value: p.id,
        label: p.name,
      })),
    [workspace],
  )

  const openContractDrawer = useCallback(
    (contract: PanoramaContractRow, initialTab: DrawerTabKey = 'all') => {
      setActiveDetailTab(initialTab)
      setDrawerAnchor({
        scopeKind: 'contract',
        scopeId: contract.folioContractId,
        scopeLabel: contract.contractNumber || contract.code,
        customerKey: workspace?.customer.key ?? selectedCustomerKey,
        customerName: workspace?.customer.name ?? '全部合同',
        parentDeal:
          contract.dealId
            ? {
                id: contract.dealId,
                code: contract.dealCode || '',
                name: contract.dealName || contract.dealCode || '所属子业务',
              }
            : null,
        initialTab,
      })
      setActiveAccordionPane('fulfillment')
    },
    [workspace, selectedCustomerKey],
  )

  const openSubBusinessDrawer = useCallback(
    (sub: SubBusinessShareItem, initialTab: DrawerTabKey) => {
      if (sub.isVirtual) return
      setActiveDetailTab(initialTab)
      setDrawerAnchor({
        scopeKind: 'deal',
        scopeId: sub.id,
        scopeLabel: sub.name,
        customerKey: workspace?.customer.key ?? selectedCustomerKey,
        customerName: workspace?.customer.name ?? '全部合同',
        parentDeal: null,
        initialTab,
      })
      setActiveAccordionPane('fulfillment')
    },
    [workspace, selectedCustomerKey],
  )

  const resolveDefaultFulfillmentAnchor = useCallback(
    (preferredTab: DrawerTabKey): OrdersCostsDrawerAnchor | null => {
      if (!workspace) return null
      if (selectedSubBusiness && !selectedSubBusiness.isVirtual) {
        return {
          scopeKind: 'deal',
          scopeId: selectedSubBusiness.id,
          scopeLabel: selectedSubBusiness.name,
          customerKey: workspace.customer.key,
          customerName: workspace.customer.name,
          parentDeal: null,
          initialTab: preferredTab,
        }
      }
      const firstWritableSub = workspace.subBusinesses.find((s) => !s.isVirtual)
      if (firstWritableSub) {
        return {
          scopeKind: 'deal',
          scopeId: firstWritableSub.id,
          scopeLabel: firstWritableSub.name,
          customerKey: workspace.customer.key,
          customerName: workspace.customer.name,
          parentDeal: null,
          initialTab: preferredTab,
        }
      }
      const firstContract =
        visibleSalesContracts[0] ??
        visiblePurchaseContracts[0] ??
        workspace.salesContracts[0] ??
        workspace.purchaseContracts[0] ??
        null
      if (firstContract) {
        return {
          scopeKind: 'contract',
          scopeId: firstContract.folioContractId,
          scopeLabel: firstContract.contractNumber || firstContract.code,
          customerKey: workspace.customer.key,
          customerName: workspace.customer.name,
          parentDeal: firstContract.dealId
            ? {
                id: firstContract.dealId,
                code: firstContract.dealCode || '',
                name: firstContract.dealName || firstContract.dealCode || '所属子业务',
              }
            : null,
          initialTab: preferredTab,
        }
      }
      return null
    },
    [workspace, selectedSubBusiness, visibleSalesContracts, visiblePurchaseContracts],
  )

  const openFulfillmentPane = useCallback(
    (preferredTab: DrawerTabKey = 'all') => {
      const nextTab = preferredTab
      setActiveDetailTab(nextTab)
      const currentCustomerKey = workspace?.customer.key ?? selectedCustomerKey
      if (drawerAnchor && drawerAnchor.customerKey === currentCustomerKey) {
        if (drawerAnchor.initialTab !== nextTab) {
          setDrawerAnchor({ ...drawerAnchor, initialTab: nextTab })
        }
      } else {
        setDrawerAnchor(resolveDefaultFulfillmentAnchor(nextTab))
      }
      setActiveAccordionPane('fulfillment')
    },
    [workspace, selectedCustomerKey, drawerAnchor, resolveDefaultFulfillmentAnchor],
  )

  const handleSelectCustomerAndOpenFulfillment = useCallback(
    (nextKey: string) => {
      setActiveDetailTab('all')
      if (nextKey === selectedCustomerKey && workspace?.customer.key === nextKey) {
        setDrawerAnchor(resolveDefaultFulfillmentAnchor('all'))
        setActiveAccordionPane('fulfillment')
        return
      }
      pendingAutoDrillRef.current = { customerKey: nextKey, tab: 'all' }
      setSelectedCustomerKey(nextKey)
      setSelectedSubBusinessId(null)
      setSelectedProductId('')
      setActiveAccordionPane('fulfillment')
      onSelectionChange?.({ customerKey: nextKey, subBusinessId: null })
    },
    [selectedCustomerKey, workspace, resolveDefaultFulfillmentAnchor, onSelectionChange],
  )

  // Keyboard shortcuts: Alt+1/2/3 switch accordion panes, Escape returns focus to Pane 02 (contracts)
  useEffect(() => {
    if (!isWideDesktop || lineageAnchor || createMenuOpen || subMenu.open || contractMenu.open) {
      return
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (document.querySelector('[role="dialog"], [aria-modal="true"]')) return
      const target = event.target as HTMLElement | null
      const isEditable = Boolean(target && (target.matches('input, textarea, select') || target.isContentEditable))

      if (event.altKey && !event.ctrlKey && !event.metaKey && !isEditable) {
        if (event.key === '1') {
          event.preventDefault()
          setActiveAccordionPane('customers')
          return
        }
        if (event.key === '2') {
          event.preventDefault()
          setActiveAccordionPane('contracts')
          return
        }
        if (event.key === '3') {
          event.preventDefault()
          openFulfillmentPane()
          return
        }
      }

      if (event.key === 'Escape' && activeAccordionPane !== 'contracts') {
        if (isEditable) {
          target!.blur()
          return
        }
        event.preventDefault()
        handleCloseDetailStage()
      }
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [
    isWideDesktop,
    activeAccordionPane,
    lineageAnchor,
    createMenuOpen,
    subMenu.open,
    contractMenu.open,
    openFulfillmentPane,
    handleCloseDetailStage,
  ])

  const openLineageModal = useCallback(
    (next: CustomerBusinessLineageAnchor) => {
      setLineageAnchor({
        ...next,
        customerKey: next.customerKey ?? workspace?.customer.key ?? selectedCustomerKey,
      })
    },
    [workspace, selectedCustomerKey],
  )

  const handleDropContractToSubBusiness = useCallback(
    async (contractId: string, targetSubId: string) => {
      if (!hostActions?.onAssignContractToSubBusiness || !workspace) return
      const target = [...workspace.salesContracts, ...workspace.purchaseContracts].find(
        (c) => c.folioContractId === contractId || c.legalContractId === contractId,
      )
      if (!target) return
      await hostActions.onAssignContractToSubBusiness(target, targetSubId)
    },
    [hostActions, workspace],
  )

  const buildContractColumns = useCallback(
    (section: 'sale' | 'purchase'): DataTableColumn<PanoramaContractRow>[] => [
      {
        key: 'contract',
        title: section === 'sale' ? '销售合同' : '配套采购合同',
        pinned: true,
        minWidth: 112,
        pixelWidth: 128,
        render: (row) => (
          <div className="cbp-contract-cell">
            <div className="cbp-contract-cell__top">
              <span className="cbp-contract-cell__code" title={row.title}>
                {row.contractNumber || row.code}
              </span>
              {row.documentNature !== 'formal' ? (
                <span className="cbp-micro-tag">{NATURE_LABELS[row.documentNature]}</span>
              ) : null}
              {row.addendumMode === 'override' ? (
                <span className="cbp-micro-tag cbp-micro-tag--warning" title="覆盖型补充协议不重复累加分母">
                  覆盖
                </span>
              ) : null}
              {row.isSharedAcrossCustomers ? (
                <span
                  className="cbp-micro-tag cbp-micro-tag--warning"
                  title="跨客户共享采购合同，仅作关联参考，不重复认列整单量额"
                >
                  共享
                </span>
              ) : null}
            </div>
            <span className="cbp-contract-cell__sub" title={row.title}>
              {row.title !== row.contractNumber ? row.title : row.code}
            </span>
          </div>
        ),
      },
      {
        key: 'counterparty',
        title: section === 'sale' ? '签约主体' : '供应商主体',
        minWidth: 96,
        pixelWidth: 108,
        render: (row) => (
          <div className="cbp-contract-cell">
            <span
              className="cbp-contract-cell__code"
              title={row.counterpartyEntityNames.join('、') || undefined}
            >
              {row.counterpartyEntityNames.length > 0
                ? row.counterpartyEntityNames.join('、')
                : MISSING_VALUE}
            </span>
            {section === 'purchase' && row.linkedSaleContracts.length > 0 ? (
              <div className="cbp-evidence-chips">
                {row.linkedSaleContracts.map((s) => {
                  const kind = s.evidenceKind ?? 'contract_link'
                  const badgeLabel =
                    kind === 'fulfilled' ? '已履约' : kind === 'supply_link' ? '预占' : '关联'
                  const toneClass =
                    kind === 'fulfilled'
                      ? 'cbp-micro-tag--ok'
                      : kind === 'supply_link'
                        ? 'cbp-micro-tag--warning'
                        : 'cbp-micro-tag--brand'
                  const detailParts: string[] = []
                  if (kind === 'fulfilled' && s.fulfilledTon != null) {
                    detailParts.push(
                      formatQuantity(s.fulfilledTon, { scale: 3, trimZeros: true, unit: '吨' }),
                    )
                  }
                  if (s.plannedQuantity != null) {
                    detailParts.push(
                      formatQuantity(s.plannedQuantity, {
                        scale: 2,
                        trimZeros: true,
                        unit: s.plannedUnit ?? '',
                      }),
                    )
                  }
                  if (s.tierLabel) detailParts.push(s.tierLabel)
                  if (s.targetWarehouseName) detailParts.push(s.targetWarehouseName)
                  const detailText = detailParts.length > 0 ? ` (${detailParts.join(' · ')})` : ''
                  return (
                    <span
                      key={s.folioContractId}
                      className={`cbp-micro-tag ${toneClass}`}
                      title={`${badgeLabel} ${s.code} · ${s.title}${detailText}`}
                    >
                      {badgeLabel} {s.code}
                      {detailText}
                    </span>
                  )
                })}
              </div>
            ) : row.ownEntityNames.length > 0 ? (
              <span className="cbp-contract-cell__sub" title={`我方：${row.ownEntityNames.join('、')}`}>
                我方：{row.ownEntityNames.join('、')}
              </span>
            ) : null}
          </div>
        ),
      },
      {
        key: 'subBusiness',
        title: '所属子业务',
        minWidth: 78,
        pixelWidth: 86,
        render: (row) =>
          row.dealName ? (
            <span className="cbp-cell-ellipsis" title={row.dealName}>
              {row.dealName}
            </span>
          ) : (
            <span className="cbp-muted">未归组合同</span>
          ),
      },
      {
        key: 'totalAmount',
        title: '合同总额',
        numeric: true,
        minWidth: 118,
        pixelWidth: 124,
        render: (row) =>
          row.totalTaxInclusiveAmount !== null && row.currency ? (
            <span className="cbp-num" style={{ whiteSpace: 'nowrap' }}>
              {formatMoney(row.totalTaxInclusiveAmount, { currency: row.currency, scale: 2 })}
            </span>
          ) : (
            <span className="cbp-muted" title={row.amountMissingReason ?? '未填写商业金额'}>
              {MISSING_VALUE}
            </span>
          ),
      },
      {
        key: 'agreedTon',
        title: '约定量',
        numeric: true,
        minWidth: 68,
        pixelWidth: 74,
        render: (row) => (
          <div className="cbp-contract-cell" style={{ alignItems: 'flex-end' }}>
            <span className="cbp-num" style={{ whiteSpace: 'nowrap' }}>
              {row.agreedTon !== null
                ? formatQuantity(row.agreedTon, { scale: 3, trimZeros: true, unit: '吨' })
                : row.isFrameworkUnlimited
                  ? '框架不限量'
                  : MISSING_VALUE}
            </span>
            {row.agreedQuantity !== null && row.agreedUnit && row.agreedUnit !== '吨' ? (
              <span className="cbp-contract-cell__sub cbp-num">
                {formatQuantity(row.agreedQuantity, { scale: 2, trimZeros: true, unit: row.agreedUnit })}
              </span>
            ) : row.tonMissingReason ? (
              <span className="cbp-contract-cell__sub" style={{ color: 'var(--color-warning)' }}>
                {row.tonMissingReason}
              </span>
            ) : null}
          </div>
        ),
      },
      {
        key: 'progress',
        title: '待提 / 在途 / 实收',
        numeric: true,
        minWidth: 108,
        pixelWidth: 112,
        render: (row) => (
          <span className="cbp-progress-cell">
            {formatQuantity(row.pendingPickupTon, { scale: 2, trimZeros: true })} /{' '}
            {formatQuantity(row.inTransitTon, { scale: 2, trimZeros: true })} /{' '}
            <strong>{formatQuantity(row.receivedTon, { scale: 2, trimZeros: true })}</strong>
          </span>
        ),
      },
      {
        key: 'ordersAndCosts',
        title: '单/费/链路',
        numeric: true,
        minWidth: 148,
        pixelWidth: 154,
        render: (row) => (
          <div className="cbp-contract-pills">
            <button
              type="button"
              className="cbp-pill-btn cbp-pill-btn--compact"
              onClick={(e) => {
                e.stopPropagation()
                openContractDrawer(row, 'orders')
              }}
            >
              单 {row.orderCount}
            </button>
            <button
              type="button"
              className="cbp-pill-btn cbp-pill-btn--compact"
              onClick={(e) => {
                e.stopPropagation()
                openContractDrawer(row, 'costs')
              }}
            >
              费 {row.costCount}
            </button>
            <button
              type="button"
              className="cbp-pill-btn cbp-pill-btn--compact"
              data-testid={`cbp-contract-lineage-${row.folioContractId}`}
              title="查看该合同的上下游拆分与归属链路"
              onClick={(e) => {
                e.stopPropagation()
                openLineageModal({
                  anchorKind: 'contract',
                  anchorId: row.folioContractId,
                  label: row.contractNumber || row.code,
                })
              }}
            >
              <GitBranch size={11} aria-hidden="true" />
              <span>链路</span>
            </button>
          </div>
        ),
      },
      {
        key: 'financeMicro',
        title: '协同状态',
        minWidth: 74,
        pixelWidth: 80,
        render: (row) => {
          const fs = row.financeStatus
          if (!fs) return <span className="cbp-muted">{MISSING_VALUE}</span>
          return (
            <div className="cbp-micro-dots">
              {fs.reconciliationStatus !== 'unreconciled' ? (
                <span
                  className={`cbp-micro-tag ${fs.reconciliationStatus === 'reconciled' ? 'cbp-micro-tag--ok' : 'cbp-micro-tag--brand'}`}
                >
                  {fs.reconciliationStatus === 'reconciled' ? '已对账' : '对账中'}
                </span>
              ) : null}
              {fs.invoiceStatus !== 'uninvoiced' ? (
                <span
                  className={`cbp-micro-tag ${fs.invoiceStatus === 'invoiced' ? 'cbp-micro-tag--ok' : 'cbp-micro-tag--brand'}`}
                >
                  {fs.invoiceStatus === 'invoiced' ? '已开票' : '部分票'}
                </span>
              ) : null}
              {fs.settlementStatus !== 'unsettled' ? (
                <span
                  className={`cbp-micro-tag ${fs.settlementStatus === 'settled' ? 'cbp-micro-tag--ok' : 'cbp-micro-tag--brand'}`}
                >
                  {fs.settlementStatus === 'settled' ? '已结清' : '部分结'}
                </span>
              ) : null}
              {fs.reconciliationStatus === 'unreconciled' &&
              fs.invoiceStatus === 'uninvoiced' &&
              fs.settlementStatus === 'unsettled' ? (
                <span className="cbp-muted">{MISSING_VALUE}</span>
              ) : null}
            </div>
          )
        },
      },
      {
        key: 'actions',
        title: '',
        pixelWidth: 36,
        resizable: false,
        render: (row) => {
          const triggerProps = contractMenu.getTriggerProps(row.folioContractId, row, {
            ariaHaspopup: 'menu',
            controlsId: 'cbp-contract-row-menu',
          })
          return (
            <IconButton
              {...triggerProps}
              icon={<MoreHorizontal size={15} />}
              label={`更多操作 ${row.contractNumber}`}
              onClick={(e) => {
                e.stopPropagation()
                triggerProps.onClick?.(e)
              }}
            />
          )
        },
      },
    ],
    [contractMenu, openContractDrawer, openLineageModal],
  )

  const customerDirectoryColumns = useMemo<DataTableColumn<CustomerDirectoryItem>[]>(
    () => [
      {
        key: 'customerName',
        title: '客户名称与编号',
        pinned: true,
        minWidth: 136,
        pixelWidth: 148,
        render: (cust) => (
          <div className="cbp-contract-cell">
            <span className="cbp-contract-cell__code" title={cust.name}>
              {cust.name}
            </span>
            <span className="cbp-contract-cell__sub cbp-ln-mono">
              {cust.code || MISSING_VALUE}
            </span>
          </div>
        ),
      },
      {
        key: 'kind',
        title: '主体性质',
        minWidth: 64,
        pixelWidth: 70,
        render: (cust) => (
          <span className={`cbp-micro-tag ${cust.kind === 'group' ? 'cbp-micro-tag--brand' : ''}`}>
            {cust.kind === 'group' ? '集团' : '独立主体'}
          </span>
        ),
      },
      {
        key: 'dealCount',
        title: '活跃子业务',
        numeric: true,
        minWidth: 58,
        pixelWidth: 68,
        render: (cust) => <span className="cbp-num">{cust.dealCount} 个</span>,
      },
      {
        key: 'saleContractCount',
        title: '销售合同',
        numeric: true,
        minWidth: 58,
        pixelWidth: 64,
        render: (cust) => <span className="cbp-num">{cust.saleContractCount} 份</span>,
      },
      {
        key: 'purchaseContractCount',
        title: '配套采购',
        numeric: true,
        minWidth: 58,
        pixelWidth: 64,
        render: (cust) => <span className="cbp-num">{cust.purchaseContractCount} 份</span>,
      },
      {
        key: 'saleTotalTon',
        title: '销售签约总吨',
        numeric: true,
        minWidth: 96,
        pixelWidth: 104,
        render: (cust) => (
          <div className="cbp-contract-cell" style={{ alignItems: 'flex-end' }}>
            <span className="cbp-num" style={{ fontWeight: 600, whiteSpace: 'nowrap' }}>
              {cust.saleTotalTon !== null
                ? formatQuantity(cust.saleTotalTon, { scale: 2, trimZeros: true, unit: '吨' })
                : MISSING_VALUE}
            </span>
            {cust.saleMissingTonCount > 0 ? (
              <span className="cbp-contract-cell__sub" style={{ color: 'var(--color-warning)' }}>
                未覆盖 {cust.saleMissingTonCount} 份
              </span>
            ) : null}
          </div>
        ),
      },
      {
        key: 'saleAmountsByCurrency',
        title: '销售含税总额（分币种）',
        numeric: true,
        minWidth: 136,
        pixelWidth: 148,
        render: (cust) => (
          <div className="cbp-contract-cell" style={{ alignItems: 'flex-end' }}>
            {cust.saleAmountsByCurrency.length > 0 ? (
              cust.saleAmountsByCurrency.map((amt) => (
                <span key={amt.currency} className="cbp-num" style={{ whiteSpace: 'nowrap' }}>
                  {formatMoney(amt.amount, { currency: amt.currency, scale: 2 })}
                </span>
              ))
            ) : (
              <span className="cbp-muted">{MISSING_VALUE}</span>
            )}
            {cust.saleAmountMissingCount > 0 ? (
              <span className="cbp-contract-cell__sub" style={{ color: 'var(--color-warning)' }}>
                缺额 {cust.saleAmountMissingCount} 份
              </span>
            ) : null}
          </div>
        ),
      },
      {
        key: 'actions',
        title: '直达操作',
        minWidth: 206,
        pixelWidth: 216,
        render: (cust) => (
          <div className="cbp-dir-table-actions">
            <button
              type="button"
              className="cbp-pill-btn cbp-pill-btn--compact"
              data-testid={`cbp-dir-enter-${cust.key}`}
              onClick={(e) => {
                e.stopPropagation()
                handleSelectCustomerAndOpenContracts(cust.key)
              }}
            >
              <span>子业务与合同</span>
            </button>
            <button
              type="button"
              className="cbp-pill-btn cbp-pill-btn--compact"
              data-testid={`cbp-dir-fulfillment-${cust.key}`}
              onClick={(e) => {
                e.stopPropagation()
                handleSelectCustomerAndOpenFulfillment(cust.key)
              }}
            >
              <span>订单与费用</span>
            </button>
          </div>
        ),
      },
    ],
    [handleSelectCustomerAndOpenContracts, handleSelectCustomerAndOpenFulfillment],
  )

  const salesColumns = useMemo(() => buildContractColumns('sale'), [buildContractColumns])
  const purchaseColumns = useMemo(() => buildContractColumns('purchase'), [buildContractColumns])

  const getContractRowProps = useCallback(
    (row: PanoramaContractRow) => {
      const draggable = host === 'pacta' && canWrite && row.status === 'active'
      return {
        className: 'cbp-row-draggable',
        draggable,
        onDragStart: draggable
          ? (event: DragEvent<HTMLTableRowElement>) => {
              event.dataTransfer.setData('application/x-trada-contract-id', row.folioContractId)
              event.dataTransfer.effectAllowed = 'move'
            }
          : undefined,
        onKeyDown: (event: React.KeyboardEvent<HTMLTableRowElement>) => {
          if ((event.shiftKey && event.key === 'F10') || event.key === 'ContextMenu') {
            event.preventDefault()
            contractMenu.openWith(row, {
              trigger: event.currentTarget,
              triggerId: row.folioContractId,
            })
          }
        },
      }
    },
    [host, canWrite, contractMenu],
  )

  const handleRowContextMenu = useCallback(
    (row: PanoramaContractRow, meta: DataTableRowClickMeta) => {
      meta.event.preventDefault()
      contractMenu.openWith(row, {
        trigger: meta.rowElement,
        triggerId: row.folioContractId,
        ...(meta.clientX !== undefined && meta.clientY !== undefined
          ? { anchorPoint: { x: meta.clientX, y: meta.clientY } }
          : {}),
      })
    },
    [contractMenu],
  )

  const activeSubMenuPayload = subMenu.payload
  const activeContractMenuPayload = contractMenu.payload

  const railSubBusinesses = useMemo(
    () => (workspace?.subBusinesses ?? []).filter((s) => !s.isVirtual),
    [workspace],
  )

  const railContracts = useMemo(() => {
    if (!workspace) return []
    return [
      ...workspace.salesContracts.map((row) => ({ kind: 'sale' as const, row })),
      ...workspace.purchaseContracts.map((row) => ({ kind: 'purchase' as const, row })),
    ]
  }, [workspace])

  const isSwitchingCustomerInDetail =
    isFulfillmentExpanded &&
    Boolean(selectedCustomerKey) &&
    workspace?.customer.key !== selectedCustomerKey

  // Live condensed metrics for Pane 03 collapsed accordion pillar (strictly null-honest, never faking 0)
  const fulfillmentRailSummary = useMemo(() => {
    const scopeLabel = selectedSubBusiness
      ? selectedSubBusiness.name
      : workspace?.customer.name ?? '当前客户'
    const isSpecialBucket =
      workspace?.customer.kind === 'stockpile_purchase' ||
      workspace?.customer.kind === 'pending_attribution'
    const allContracts = [...visibleSalesContracts, ...visiblePurchaseContracts]
    const tonnageSource = visibleSalesContracts.length > 0 ? visibleSalesContracts : visiblePurchaseContracts

    let orderCount: number | null = null
    let costCount: number | null = null
    let dealBundleCostCount = 0

    if (workspace) {
      if (selectedSubBusiness) {
        orderCount = selectedSubBusiness.orderCount
        costCount = selectedSubBusiness.costCount
        dealBundleCostCount = selectedSubBusiness.dealOnlyCostCount
      } else if (!isSpecialBucket && workspace.subBusinesses.length > 0) {
        orderCount = workspace.subBusinesses.reduce((acc, s) => acc + s.orderCount, 0)
        costCount = workspace.subBusinesses.reduce((acc, s) => acc + s.costCount, 0)
        dealBundleCostCount = workspace.subBusinesses.reduce((acc, s) => acc + s.dealOnlyCostCount, 0)
      } else {
        orderCount = allContracts.reduce((acc, c) => acc + c.orderCount, 0)
        costCount = allContracts.reduce((acc, c) => acc + c.costCount, 0)
      }
    }

    const receivedTon: number | null =
      tonnageSource.length > 0
        ? Math.round(tonnageSource.reduce((acc, c) => acc + c.receivedTon, 0) * 1000) / 1000
        : null

    let agreedTon: number | null = null
    if (selectedSubBusiness) {
      agreedTon = selectedSubBusiness.saleTon
    } else if (!isSpecialBucket && workspace?.shareSummary.tonnage.totalTon !== null && workspace?.shareSummary.tonnage.totalTon !== undefined) {
      agreedTon = workspace.shareSummary.tonnage.totalTon
    } else if (tonnageSource.length > 0) {
      const known = tonnageSource.filter((c) => c.agreedTon !== null)
      if (known.length > 0) {
        agreedTon = Math.round(known.reduce((acc, c) => acc + (c.agreedTon ?? 0), 0) * 1000) / 1000
      }
    }

    const previewContracts = allContracts
      .filter((c) => c.orderCount > 0 || c.costCount > 0)
      .slice(0, 3)

    return {
      scopeLabel,
      orderCount,
      costCount,
      dealBundleCostCount,
      receivedTon,
      agreedTon,
      previewContracts,
      hasData: Boolean(workspace && (allContracts.length > 0 || railSubBusinesses.length > 0)),
    }
  }, [workspace, selectedSubBusiness, visibleSalesContracts, visiblePurchaseContracts, railSubBusinesses])

  const effectiveActivePane: WorkbenchAccordionPane = isWideDesktop ? activeAccordionPane : 'contracts'

  return (
    <div
      className={[
        'cbp-workbench',
        isWideDesktop ? 'cbp-workbench--accordion' : '',
        isFulfillmentExpanded ? 'cbp-workbench--detail' : '',
      ]
        .filter(Boolean)
        .join(' ')}
      data-testid="customer-business-workbench"
      data-host={host}
      data-active-pane={effectiveActivePane}
      data-focus={
        isFulfillmentExpanded
          ? 'detail'
          : isCustomersExpanded
            ? 'customers'
            : 'overview'
      }
    >
      {/* Mobile Customer Selector Bar (< 840px only) */}
      <div className="cbp-mobile-customer-bar" data-testid="cbp-mobile-customer-bar">
        <div style={{ flex: '1 1 auto', minWidth: 0 }}>
          <ChoiceSelectControl
            label="选择客户"
            ariaLabel="选择客户"
            options={mobileCustomerOptions}
            selectedValues={selectedCustomerKey ? [selectedCustomerKey] : []}
            onSelectedValuesChange={(vals) => {
              if (vals[0]) handleSelectCustomer(vals[0])
            }}
            sortOptions={false}
          />
        </div>
      </div>

      {/* Accordion Pane 01: 客户名录 (Collapsed ~148px pillar by default; expands to ~58% full directory on click or Alt+1) */}
      <aside
        className={[
          'cbp-pane',
          'cbp-sidebar',
          !isCustomersExpanded ? 'cbp-sidebar--rail' : 'cbp-sidebar--expanded',
        ]
          .filter(Boolean)
          .join(' ')}
        data-accordion-pane="customers"
        data-active={isCustomersExpanded ? 'true' : 'false'}
        aria-label="客户名录"
      >
        {!isCustomersExpanded ? (
          <div
            className="cbp-dir-rail"
            data-testid="cbp-dir-rail"
            onClick={() => setActiveAccordionPane('customers')}
          >
            <button
              type="button"
              className="cbp-pane-rail-head"
              data-testid="cbp-rail-expand-dir"
              aria-expanded={false}
              title="展开 01 客户名录（Alt+1）"
              onClick={(e) => {
                e.stopPropagation()
                setActiveAccordionPane('customers')
              }}
            >
              <span className="cbp-pane-rail-head__title">
                <span className="cbp-pane-badge" aria-hidden="true">01</span>
                <span className="cbp-pane-rail-head__name">客户</span>
              </span>
              <span className="cbp-pane-rail-head__hint">总表</span>
            </button>

            <div className="cbp-dir-rail__list" role="listbox" aria-label="快速切换客户">
              {directory ? (
                <button
                  type="button"
                  role="option"
                  aria-selected={selectedCustomerKey === ALL_CUSTOMERS_KEY}
                  data-testid="cbp-rail-customer-all"
                  title={`全部合同 · ${directory.allSummary.totalContractCount} 份`}
                  className={[
                    'cbp-rail-cust',
                    selectedCustomerKey === ALL_CUSTOMERS_KEY ? 'cbp-rail-cust--active' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  onClick={(e) => {
                    e.stopPropagation()
                    handleSelectCustomerFromRail(ALL_CUSTOMERS_KEY)
                  }}
                >
                  <span className="cbp-rail-cust__name">全部合同</span>
                  <span className="cbp-rail-cust__meta cbp-num">
                    {directory.allSummary.totalContractCount} 份 · {directory.allSummary.totalCustomerCount} 客
                  </span>
                </button>
              ) : null}

              {directoryLoading && !directory ? (
                <div style={{ padding: '12px 4px' }}>
                  <LoadingState message="加载客户..." />
                </div>
              ) : directoryError ? (
                <div style={{ padding: '6px 4px' }}>
                  <ErrorState message={directoryError} />
                </div>
              ) : (
                (directory?.customers ?? []).map((cust) => {
                  const active = selectedCustomerKey === cust.key
                  const tonText =
                    cust.saleTotalTon !== null
                      ? formatQuantity(cust.saleTotalTon, { scale: 1, trimZeros: true, unit: '吨' })
                      : MISSING_VALUE
                  const metricText = `${cust.saleContractCount} 销 · ${tonText}`
                  return (
                    <button
                      key={cust.key}
                      type="button"
                      role="option"
                      aria-selected={active}
                      data-testid={`cbp-rail-customer-${cust.key}`}
                      title={`${cust.name} · ${metricText}`}
                      className={['cbp-rail-cust', active ? 'cbp-rail-cust--active' : '']
                        .filter(Boolean)
                        .join(' ')}
                      onClick={(e) => {
                        e.stopPropagation()
                        handleSelectCustomerFromRail(cust.key)
                      }}
                    >
                      <span className="cbp-rail-cust__name">{cust.name}</span>
                      <span className="cbp-rail-cust__meta cbp-num">{metricText}</span>
                    </button>
                  )
                })
              )}
            </div>

            {directory ? (
              <div className="cbp-dir-rail__pools">
                <div className="cbp-dir-rail__label">专项池</div>
                <button
                  type="button"
                  data-testid="cbp-rail-bucket-stockpile"
                  aria-selected={selectedCustomerKey === STOCKPILE_PURCHASE_BUCKET_KEY}
                  title={directory.specialBuckets.stockpilePurchase.label}
                  className={[
                    'cbp-rail-cust',
                    selectedCustomerKey === STOCKPILE_PURCHASE_BUCKET_KEY ? 'cbp-rail-cust--active' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  onClick={(e) => {
                    e.stopPropagation()
                    handleSelectCustomerFromRail(STOCKPILE_PURCHASE_BUCKET_KEY)
                  }}
                >
                  <span className="cbp-rail-cust__name">
                    {directory.specialBuckets.stockpilePurchase.label}
                  </span>
                  <span className="cbp-rail-cust__meta cbp-num">
                    {directory.specialBuckets.stockpilePurchase.contractCount} 份
                  </span>
                </button>
                <button
                  type="button"
                  data-testid="cbp-rail-bucket-pending"
                  aria-selected={selectedCustomerKey === PENDING_ATTRIBUTION_BUCKET_KEY}
                  title={directory.specialBuckets.pendingAttribution.label}
                  className={[
                    'cbp-rail-cust',
                    selectedCustomerKey === PENDING_ATTRIBUTION_BUCKET_KEY ? 'cbp-rail-cust--active' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  onClick={(e) => {
                    e.stopPropagation()
                    handleSelectCustomerFromRail(PENDING_ATTRIBUTION_BUCKET_KEY)
                  }}
                >
                  <span className="cbp-rail-cust__name">
                    {directory.specialBuckets.pendingAttribution.label}
                  </span>
                  <span className="cbp-rail-cust__meta cbp-num">
                    {directory.specialBuckets.pendingAttribution.contractCount} 份
                  </span>
                </button>
              </div>
            ) : null}
          </div>
        ) : (
          <div className="cbp-dir-stage" data-testid="cbp-dir-stage">
            <header className="cbp-dir-stage__head">
              <div className="cbp-dir-stage__title-group">
                <span className="cbp-pane-badge" aria-hidden="true">01</span>
                <h2 className="cbp-dir-stage__title">客户全景经营总表</h2>
                {directory ? (
                  <span className="cbp-muted cbp-num" style={{ fontSize: 12 }}>
                    {directory.allSummary.totalCustomerCount} 家客户 · {directory.allSummary.totalDealCount} 子业务 ·{' '}
                    {directory.allSummary.totalContractCount} 份合同
                  </span>
                ) : null}
              </div>
              <div className="cbp-dir-stage__controls">
                <div className="cbp-dir-stage__search">
                  <SearchField
                    value={customerSearch}
                    onValueChange={setCustomerSearch}
                    clearable
                    size="compact"
                    placeholder="搜客户名 / 编号..."
                    ariaLabel="搜索客户"
                  />
                </div>
                <Button
                  variant="primary"
                  data-testid="cbp-dir-open-contracts"
                  onClick={() => setActiveAccordionPane('contracts')}
                >
                  <span>查看子业务与合同</span>
                  <ArrowRight size={14} aria-hidden="true" />
                </Button>
              </div>
            </header>

            <div className="cbp-dir-stage__body">
              {directory ? (
                <div
                  role="option"
                  tabIndex={0}
                  aria-selected={selectedCustomerKey === ALL_CUSTOMERS_KEY}
                  data-testid="cbp-customer-item-all"
                  className={[
                    'cbp-dir-summary-row',
                    selectedCustomerKey === ALL_CUSTOMERS_KEY ? 'cbp-dir-summary-row--active' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                  onClick={() => handleSelectCustomer(ALL_CUSTOMERS_KEY)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter' || e.key === ' ') {
                      e.preventDefault()
                      handleSelectCustomer(ALL_CUSTOMERS_KEY)
                    }
                  }}
                >
                  <div className="cbp-dir-summary-row__info">
                    <strong>全部合同汇总</strong>
                    <span className="cbp-muted cbp-num">
                      共 {directory.allSummary.totalCustomerCount} 家客户 · {directory.allSummary.totalDealCount} 子业务 · 销{' '}
                      {directory.allSummary.saleContractCount} / 采 {directory.allSummary.purchaseContractCount}
                    </span>
                  </div>
                  <button
                    type="button"
                    className="cbp-pill-btn"
                    onClick={(e) => {
                      e.stopPropagation()
                      handleSelectCustomerAndOpenContracts(ALL_CUSTOMERS_KEY)
                    }}
                  >
                    <span>进入合同表</span>
                    <ArrowRight size={12} aria-hidden="true" />
                  </button>
                </div>
              ) : null}

              {directoryLoading && !directory ? (
                <LoadingState message="加载客户名录..." />
              ) : directoryError ? (
                <ErrorState message={directoryError} />
              ) : (
                <section className="cbp-section-block" aria-label="客户全景经营总表">
                  <DataTable
                    ariaLabel="客户全景经营总表"
                    columns={customerDirectoryColumns}
                    rows={directory?.customers ?? []}
                    rowKey={(row) => row.key}
                    stickyFirstColumn
                    compact
                    getRowProps={(cust) => ({
                      'data-testid': `cbp-customer-item-${cust.key}`,
                      'aria-selected': selectedCustomerKey === cust.key,
                      className: selectedCustomerKey === cust.key ? 'cbp-dir-row--active' : undefined,
                    })}
                    onRowClick={(cust) => handleSelectCustomer(cust.key)}
                    emptyTitle="暂无匹配客户"
                    emptyMessage="当前筛选条件下未找到客户记录，请清空搜索词重试。"
                  />
                </section>
              )}

              {directory ? (
                <div className="cbp-dir-buckets">
                  <div className="cbp-sidebar__bucket-label">专项与兜底池</div>
                  <div className="cbp-dir-buckets__row">
                    <button
                      type="button"
                      data-testid="cbp-bucket-stockpile"
                      className={[
                        'cbp-dir-bucket-card',
                        selectedCustomerKey === STOCKPILE_PURCHASE_BUCKET_KEY
                          ? 'cbp-dir-bucket-card--active'
                          : '',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                      onClick={() => handleSelectCustomerAndOpenContracts(STOCKPILE_PURCHASE_BUCKET_KEY)}
                    >
                      <div className="cbp-dir-bucket-card__info">
                        <span className="cbp-dir-bucket-card__name">
                          {directory.specialBuckets.stockpilePurchase.label}
                        </span>
                        <span className="cbp-dir-bucket-card__meta cbp-num">
                          采购 {directory.specialBuckets.stockpilePurchase.purchaseContractCount} 份 · 销售{' '}
                          {directory.specialBuckets.stockpilePurchase.saleContractCount} 份
                        </span>
                      </div>
                      <span className="cbp-bucket-badge">
                        {directory.specialBuckets.stockpilePurchase.contractCount} 份
                      </span>
                    </button>
                    <button
                      type="button"
                      data-testid="cbp-bucket-pending"
                      className={[
                        'cbp-dir-bucket-card',
                        selectedCustomerKey === PENDING_ATTRIBUTION_BUCKET_KEY
                          ? 'cbp-dir-bucket-card--active'
                          : '',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                      onClick={() => handleSelectCustomerAndOpenContracts(PENDING_ATTRIBUTION_BUCKET_KEY)}
                    >
                      <div className="cbp-dir-bucket-card__info">
                        <span className="cbp-dir-bucket-card__name">
                          {directory.specialBuckets.pendingAttribution.label}
                        </span>
                        <span className="cbp-dir-bucket-card__meta cbp-num">
                          销售 {directory.specialBuckets.pendingAttribution.saleContractCount} 份 · 采购{' '}
                          {directory.specialBuckets.pendingAttribution.purchaseContractCount} 份
                        </span>
                      </div>
                      <span
                        className={[
                          'cbp-bucket-badge',
                          directory.specialBuckets.pendingAttribution.contractCount > 0
                            ? 'cbp-bucket-badge--warning'
                            : '',
                        ]
                          .filter(Boolean)
                          .join(' ')}
                      >
                        {directory.specialBuckets.pendingAttribution.contractCount} 份
                      </span>
                    </button>
                  </div>
                </div>
              ) : null}
            </div>
          </div>
        )}
      </aside>

      {/* Accordion Pane 02: 子业务与采销合同 (Default expanded main stage ~64%; contracts to ~184px anchor rail when Pane 01 or 03 expands) */}
      <main
        className={[
          'cbp-pane',
          'cbp-main',
          !isContractsExpanded ? 'cbp-main--rail' : 'cbp-main--expanded',
        ]
          .filter(Boolean)
          .join(' ')}
        data-accordion-pane="contracts"
        data-active={isContractsExpanded ? 'true' : 'false'}
      >
        {!isContractsExpanded ? (
          <div
            className="cbp-contracts-rail"
            data-testid="cbp-contracts-rail"
            onClick={() => setActiveAccordionPane('contracts')}
          >
            <button
              type="button"
              className="cbp-pane-rail-head cbp-pane-rail-head--accent"
              data-testid="cbp-rail-back-btn"
              aria-expanded={false}
              title="展开 02 子业务与采销合同（Alt+2 / Esc）"
              onClick={(e) => {
                e.stopPropagation()
                handleCloseDetailStage()
              }}
            >
              <span className="cbp-pane-rail-head__title">
                <span className="cbp-pane-badge" aria-hidden="true">02</span>
                <span className="cbp-pane-rail-head__name">子业务与合同</span>
              </span>
              <span className="cbp-pane-rail-head__hint">展开</span>
            </button>

            {workspaceLoading && (!workspace || workspace.customer.key !== selectedCustomerKey) ? (
              <div style={{ padding: '12px 4px' }}>
                <LoadingState message="切换客户中..." />
              </div>
            ) : (
              <>
                {railSubBusinesses.length > 0 &&
                workspace?.customer.kind !== 'stockpile_purchase' &&
                workspace?.customer.kind !== 'pending_attribution' ? (
                  <div className="cbp-rail-group">
                    <div className="cbp-rail-group__label">子业务占比 ({railSubBusinesses.length})</div>
                    {railSubBusinesses.map((sub) => {
                      const isActive =
                        drawerAnchor?.scopeKind === 'deal' && drawerAnchor.scopeId === sub.id
                      const pctNum =
                        metric === 'sale_tonnage'
                          ? sub.saleTonSharePercent
                          : (sub.saleAmountsByCurrency[0]?.sharePercent ?? null)
                      const pctText =
                        pctNum !== null
                          ? formatPercent(pctNum, { scale: 1, input: 'percent' })
                          : MISSING_VALUE
                      const valText =
                        metric === 'sale_tonnage'
                          ? sub.saleTon !== null
                            ? formatQuantity(sub.saleTon, { scale: 2, trimZeros: true, unit: '吨' })
                            : MISSING_VALUE
                          : sub.saleAmountsByCurrency[0]
                            ? formatMoney(sub.saleAmountsByCurrency[0].amount, {
                                currency: sub.saleAmountsByCurrency[0].currency,
                                scale: 0,
                              })
                            : MISSING_VALUE
                      return (
                        <button
                          key={sub.id}
                          type="button"
                          aria-selected={isActive}
                          data-testid={`cbp-anchor-sub-${sub.id}`}
                          className={[
                            'cbp-anchor-card',
                            isActive ? 'cbp-anchor-card--active' : '',
                          ]
                            .filter(Boolean)
                            .join(' ')}
                          onClick={(e) => {
                            e.stopPropagation()
                            openSubBusinessDrawer(sub, activeDetailTab)
                          }}
                        >
                          <div className="cbp-anchor-card__top">
                            <span className="cbp-anchor-card__name" title={sub.name}>
                              {sub.name}
                            </span>
                            <span className="cbp-anchor-card__pct cbp-num">{pctText}</span>
                          </div>
                          <div className="cbp-mini-bar" aria-hidden="true">
                            <span
                              style={{
                                width: `${pctNum !== null ? Math.min(100, Math.max(0, pctNum)) : 0}%`,
                              }}
                            />
                          </div>
                          <div className="cbp-anchor-card__foot">
                            <span className="cbp-num">{valText}</span>
                            <span className="cbp-num">
                              单 {sub.orderCount} · 费 {sub.costCount}
                            </span>
                          </div>
                        </button>
                      )
                    })}
                  </div>
                ) : null}

                <div className="cbp-rail-group">
                  <div className="cbp-rail-group__label">名下采销合同 ({railContracts.length})</div>
                  {railContracts.length > 0 ? (
                    railContracts.map(({ kind, row }) => {
                      const isActive =
                        drawerAnchor?.scopeKind === 'contract' &&
                        drawerAnchor.scopeId === row.folioContractId
                      const tonText =
                        row.agreedTon !== null
                          ? formatQuantity(row.agreedTon, { scale: 1, trimZeros: true, unit: '吨' })
                          : row.isFrameworkUnlimited
                            ? '框架'
                            : MISSING_VALUE
                      return (
                        <button
                          key={row.folioContractId}
                          type="button"
                          aria-selected={isActive}
                          data-testid={`cbp-anchor-contract-${row.folioContractId}`}
                          className={[
                            'cbp-anchor-card',
                            isActive ? 'cbp-anchor-card--active' : '',
                          ]
                            .filter(Boolean)
                            .join(' ')}
                          onClick={(e) => {
                            e.stopPropagation()
                            openContractDrawer(row, activeDetailTab)
                          }}
                        >
                          <div className="cbp-anchor-card__top">
                            <span className="cbp-anchor-card__code-wrap">
                              <span
                                className={`cbp-micro-tag ${kind === 'sale' ? 'cbp-micro-tag--ok' : 'cbp-micro-tag--brand'}`}
                              >
                                {kind === 'sale' ? '销' : '采'}
                              </span>
                              <span
                                className="cbp-anchor-card__code cbp-num"
                                title={row.contractNumber || row.code}
                              >
                                {row.contractNumber || row.code}
                              </span>
                            </span>
                            <span className="cbp-anchor-card__ton cbp-num">{tonText}</span>
                          </div>
                          <div className="cbp-anchor-card__title" title={row.title}>
                            {row.title}
                          </div>
                          <div className="cbp-anchor-card__foot">
                            <span className="cbp-anchor-card__deal" title={row.dealName || '未归组'}>
                              {row.dealName || '未归组'}
                            </span>
                            <span className="cbp-num">
                              单 {row.orderCount} · 费 {row.costCount}
                            </span>
                          </div>
                        </button>
                      )
                    })
                  ) : (
                    <div className="cbp-rail-empty">当前范围暂无合同</div>
                  )}
                </div>
              </>
            )}
          </div>
        ) : (
          <div className="cbp-contracts-stage">
        {/* Top Customer Header + Unique Metric Dropdown + Single Primary Action */}
        <header className="cbp-header">
          <div className="cbp-header__identity">
            <div className="cbp-header__title-row">
              {isWideDesktop ? (
                <span className="cbp-pane-badge" aria-hidden="true">02</span>
              ) : null}
              <h2 className="cbp-header__title" data-testid="cbp-workspace-title">
                {workspace?.customer.name ?? (directoryLoading ? '加载中...' : '客户业务')}
              </h2>
              {workspace?.customer.code ? (
                <span className="cbp-micro-tag">{workspace.customer.code}</span>
              ) : null}
            </div>
            {workspace && workspace.customer.entityNames.length > 0 ? (
              <div className="cbp-header__subtitle">
                <span>签约主体：{workspace.customer.entityNames.join('、')}</span>
              </div>
            ) : null}
          </div>

          <div className="cbp-header__actions">
            <div className="cbp-metric-select">
              <ChoiceSelectControl
                label="占比口径"
                ariaLabel="占比口径"
                options={METRIC_OPTIONS}
                selectedValues={[metric]}
                onSelectedValuesChange={(vals) => {
                  const next = vals[0]
                  if (next === 'sale_tonnage' || next === 'sale_tax_inclusive_amount') {
                    setMetric(next)
                  }
                }}
                sortOptions={false}
              />
            </div>

            <div style={{ minWidth: 112 }}>
              <ChoiceSelectControl
                label="合同状态"
                ariaLabel="合同状态"
                options={STATUS_OPTIONS}
                selectedValues={[statusFilter]}
                onSelectedValuesChange={(vals) => {
                  const next = vals[0]
                  if (next === 'active' || next === 'archived' || next === 'all') {
                    setStatusFilter(next)
                  }
                }}
                sortOptions={false}
              />
            </div>

            {host === 'pacta' && hostActions?.onOpenRecycleBin ? (
              <Button
                variant="secondary"
                icon={<ArchiveRestore size={14} />}
                onClick={hostActions.onOpenRecycleBin}
              >
                回收站
                {typeof hostActions.recycleBinCount === 'number' && hostActions.recycleBinCount > 0
                  ? ` (${hostActions.recycleBinCount})`
                  : ''}
              </Button>
            ) : null}

            {host === 'pacta' && canWrite && (hostActions?.onCreateContract || hostActions?.onCreateSubBusiness) ? (
              <>
                <span ref={createMenuRef}>
                  <Button
                    variant="primary"
                    icon={<Plus size={14} />}
                    aria-haspopup="menu"
                    aria-expanded={createMenuOpen}
                    onClick={() => setCreateMenuOpen((o) => !o)}
                  >
                    新建
                    <ChevronDown size={14} aria-hidden="true" />
                  </Button>
                </span>
                <FloatingPopover
                  open={createMenuOpen}
                  onClose={() => setCreateMenuOpen(false)}
                  anchorRef={createMenuRef}
                  label="新建菜单"
                  role="menu"
                  placement="bottom-end"
                >
                  <div className="cbp-menu-list">
                    {hostActions.onCreateSubBusiness ? (
                      <button
                        type="button"
                        role="menuitem"
                        className="cbp-menu-item"
                        onClick={() => {
                          setCreateMenuOpen(false)
                          hostActions.onCreateSubBusiness?.(hostContext)
                        }}
                      >
                        <FolderPlus size={14} aria-hidden="true" />
                        <span>新建子业务</span>
                      </button>
                    ) : null}
                    {hostActions.onCreateContract ? (
                      <button
                        type="button"
                        role="menuitem"
                        className="cbp-menu-item"
                        onClick={() => {
                          setCreateMenuOpen(false)
                          hostActions.onCreateContract?.({ ...hostContext, direction: 'sale' })
                        }}
                      >
                        <FilePlus2 size={14} aria-hidden="true" />
                        <span>新建销售合同</span>
                      </button>
                    ) : null}
                    {hostActions.onCreateContract ? (
                      <button
                        type="button"
                        role="menuitem"
                        className="cbp-menu-item"
                        onClick={() => {
                          setCreateMenuOpen(false)
                          hostActions.onCreateContract?.({ ...hostContext, direction: 'purchase' })
                        }}
                      >
                        <FilePlus2 size={14} aria-hidden="true" />
                        <span>新建采购合同</span>
                      </button>
                    ) : null}
                  </div>
                </FloatingPopover>
              </>
            ) : null}

            {host === 'richer' && hostActions?.onOpenInPacta ? (
              <Button
                variant="secondary"
                icon={<ExternalLink size={14} />}
                disabled={!canAccessPacta}
                title={
                  canAccessPacta
                    ? '带当前客户与子业务上下文前往 Pacta 办理'
                    : '当前账号尚未开通 Pacta 访问权限'
                }
                onClick={() =>
                  hostActions.onOpenInPacta?.({
                    customerKey: hostContext.customerKey,
                    dealId: hostContext.subBusinessId,
                    action: 'view',
                  })
                }
              >
                在 Pacta 办理
              </Button>
            ) : null}
          </div>
        </header>

        {workspaceLoading && !workspace ? (
          <LoadingState message="正在汇总客户子业务与合同全景..." />
        ) : workspaceError ? (
          <ErrorState message={workspaceError} />
        ) : !workspace ? (
          <EmptyState title="暂无可查看的客户业务" message="当前授权范围内还没有客户合同或子业务记录。" />
        ) : (
          <>
            {/* 100% Share Band + Sub-business Legend */}
            {workspace.customer.kind !== 'stockpile_purchase' &&
            workspace.customer.kind !== 'pending_attribution' ? (
              <ShareBandSection
                host={host}
                metric={metric}
                shareSummary={workspace.shareSummary}
                subBusinesses={workspace.subBusinesses}
                selectedSubBusinessId={selectedSubBusinessId}
                onToggleSubBusiness={handleToggleSubBusiness}
                onOpenOrders={(sub) => openSubBusinessDrawer(sub, 'orders')}
                onOpenCosts={(sub) => openSubBusinessDrawer(sub, 'costs')}
                onOpenLineage={(sub) =>
                  openLineageModal({
                    anchorKind: 'deal',
                    anchorId: sub.id,
                    label: sub.name,
                  })
                }
                onOpenSubMenu={(sub, anchorEl) =>
                  subMenu.openWith(sub, { trigger: anchorEl, triggerId: sub.id })
                }
                canDragDropAssign={host === 'pacta' && canWrite && Boolean(hostActions?.onAssignContractToSubBusiness)}
                onDropContractToSubBusiness={handleDropContractToSubBusiness}
              />
            ) : null}

            {/* Lightweight Contract Search + Product Filter */}
            <div className="cbp-filter-bar">
              <div className="cbp-filter-bar__left">
                <div className="cbp-filter-bar__search">
                  <SearchField
                    value={contractQuery}
                    onValueChange={setContractQuery}
                    clearable
                    placeholder="搜合同号 / 标题 / 签约主体..."
                    ariaLabel="搜索合同"
                  />
                </div>
                {productOptions.length > 0 ? (
                  <div className="cbp-filter-bar__product">
                    <ChoiceSelectControl
                      label="按产品筛选"
                      ariaLabel="按产品筛选"
                      allLabel="全部产品"
                      options={productOptions}
                      selectedValues={selectedProductId ? [selectedProductId] : []}
                      onSelectedValuesChange={(vals) => setSelectedProductId(vals[0] ?? '')}
                    />
                  </div>
                ) : null}
                {selectedSubBusiness ? (
                  <span className="cbp-active-chip">
                    <span>子业务：{selectedSubBusiness.name}</span>
                    <button
                      type="button"
                      className="cbp-active-chip__clear"
                      aria-label="取消子业务筛选"
                      onClick={() => handleToggleSubBusiness(selectedSubBusiness.id)}
                    >
                      <X size={13} />
                    </button>
                  </span>
                ) : null}
              </div>
              <span className="cbp-muted" style={{ fontSize: 12 }}>
                点击合同行查看订单与费用明细
                {host === 'pacta' && canWrite ? '，拖拽合同行可调整子业务' : ''}
              </span>
            </div>

            {/* Section 1: Sales Contracts */}
            <section className="cbp-section-block" aria-label="销售合同">
              <div className="cbp-section-block__head">
                <h3 className="cbp-section-block__title">
                  <span>销售合同</span>
                  <span className="cbp-section-block__count">({visibleSalesContracts.length})</span>
                </h3>
              </div>
              <DataTable
                ariaLabel="销售合同列表"
                columns={salesColumns}
                rows={visibleSalesContracts}
                rowKey={(row) => row.folioContractId}
                stickyFirstColumn
                compact
                getRowProps={getContractRowProps}
                onRowClick={(row) => openContractDrawer(row, 'all')}
                onRowContextMenu={handleRowContextMenu}
                emptyTitle="暂无销售合同"
                emptyMessage={
                  selectedSubBusiness
                    ? `「${selectedSubBusiness.name}」下暂无符合筛选条件的销售合同。`
                    : '当前客户范围下暂无销售合同。'
                }
              />
            </section>

            {/* Section 2: Supporting Purchase Contracts */}
            <section className="cbp-section-block" aria-label="配套采购合同">
              <div className="cbp-section-block__head">
                <h3 className="cbp-section-block__title">
                  <span>配套采购合同</span>
                  <span className="cbp-section-block__count">({visiblePurchaseContracts.length})</span>
                </h3>
              </div>
              <DataTable
                ariaLabel="配套采购合同列表"
                columns={purchaseColumns}
                rows={visiblePurchaseContracts}
                rowKey={(row) => row.folioContractId}
                stickyFirstColumn
                compact
                getRowProps={getContractRowProps}
                onRowClick={(row) => openContractDrawer(row, 'all')}
                onRowContextMenu={handleRowContextMenu}
                emptyTitle="暂无配套采购合同"
                emptyMessage="当前范围内尚未关联上游采购合同。"
              />
            </section>
          </>
        )}
          </div>
        )}
      </main>

      {/* Accordion Pane 03: 履约订单与关联费用 (Always visible on >= 840px; collapsed ~168px metric pillar by default, glides open to ~66% main stage on click or Alt+3) */}
      {isWideDesktop ? (
        <section
          className={[
            'cbp-pane',
            'cbp-detail-pane',
            isFulfillmentExpanded ? 'cbp-detail-stage' : 'cbp-detail-pane--rail',
          ]
            .filter(Boolean)
            .join(' ')}
          data-accordion-pane="fulfillment"
          data-active={isFulfillmentExpanded ? 'true' : 'false'}
          aria-label="履约订单与关联费用明细"
          data-testid={isFulfillmentExpanded ? 'cbp-detail-stage' : 'cbp-fulfillment-pane'}
        >
          {isFulfillmentExpanded ? (
            <OrdersCostsDrawer
              host={host}
              api={api}
              anchor={drawerAnchor}
              onClose={handleCloseDetailStage}
              onSwitchAnchor={(next) => setDrawerAnchor(next)}
              onOpenLineageModal={openLineageModal}
              onActiveTabChange={setActiveDetailTab}
              loadingOverride={isSwitchingCustomerInDetail}
              hostActions={hostActions}
              canAccessPacta={canAccessPacta}
              canWrite={canWrite}
              presentation="inline"
            />
          ) : (
            <div
              className="cbp-fulfillment-rail"
              data-testid="cbp-fulfillment-rail"
              onClick={() => openFulfillmentPane('all')}
            >
              <button
                type="button"
                className="cbp-pane-rail-head cbp-pane-rail-head--accent"
                data-testid="cbp-rail-expand-fulfillment"
                aria-expanded={false}
                title="展开 03 履约订单与关联费用明细（Alt+3）"
                onClick={(e) => {
                  e.stopPropagation()
                  openFulfillmentPane('all')
                }}
              >
                <span className="cbp-pane-rail-head__title">
                  <span className="cbp-pane-badge" aria-hidden="true">03</span>
                  <span className="cbp-pane-rail-head__name">订单费用</span>
                </span>
              </button>

              <div className="cbp-fulfillment-rail__scope" title={fulfillmentRailSummary.scopeLabel}>
                {fulfillmentRailSummary.scopeLabel}
              </div>

              <div className="cbp-fulfillment-rail__cards">
                <button
                  type="button"
                  className="cbp-fulfillment-metric"
                  data-testid="cbp-fulfillment-metric-orders"
                  onClick={(e) => {
                    e.stopPropagation()
                    openFulfillmentPane('orders')
                  }}
                >
                  <span className="cbp-fulfillment-metric__label">
                    <Truck size={11} aria-hidden="true" />
                    <span>订单</span>
                  </span>
                  <strong className="cbp-fulfillment-metric__value cbp-num">
                    {fulfillmentRailSummary.orderCount !== null
                      ? `${fulfillmentRailSummary.orderCount} 笔`
                      : MISSING_VALUE}
                  </strong>
                </button>

                <button
                  type="button"
                  className="cbp-fulfillment-metric"
                  data-testid="cbp-fulfillment-metric-tonnage"
                  onClick={(e) => {
                    e.stopPropagation()
                    openFulfillmentPane('all')
                  }}
                >
                  <span className="cbp-fulfillment-metric__label">
                    <span>实收吨数</span>
                  </span>
                  <strong className="cbp-fulfillment-metric__value cbp-num">
                    {fulfillmentRailSummary.receivedTon !== null
                      ? formatQuantity(fulfillmentRailSummary.receivedTon, { scale: 1, trimZeros: true, unit: '吨' })
                      : MISSING_VALUE}
                  </strong>
                  {fulfillmentRailSummary.agreedTon !== null ? (
                    <span className="cbp-fulfillment-metric__sub cbp-muted cbp-num">
                      / {formatQuantity(fulfillmentRailSummary.agreedTon, { scale: 1, trimZeros: true, unit: '吨' })}
                    </span>
                  ) : null}
                </button>

                <button
                  type="button"
                  className="cbp-fulfillment-metric"
                  data-testid="cbp-fulfillment-metric-costs"
                  onClick={(e) => {
                    e.stopPropagation()
                    openFulfillmentPane('costs')
                  }}
                >
                  <span className="cbp-fulfillment-metric__label">
                    <ReceiptText size={11} aria-hidden="true" />
                    <span>费用</span>
                  </span>
                  <strong className="cbp-fulfillment-metric__value cbp-num">
                    {fulfillmentRailSummary.costCount !== null
                      ? `${fulfillmentRailSummary.costCount} 笔`
                      : MISSING_VALUE}
                  </strong>
                  {fulfillmentRailSummary.dealBundleCostCount > 0 ? (
                    <span className="cbp-fulfillment-metric__sub">
                      含{fulfillmentRailSummary.dealBundleCostCount}统包
                    </span>
                  ) : null}
                </button>
              </div>

              {fulfillmentRailSummary.previewContracts.length > 0 ? (
                <div className="cbp-fulfillment-rail__preview">
                  <div className="cbp-dir-rail__label">快捷直达</div>
                  {fulfillmentRailSummary.previewContracts.map((row) => (
                    <button
                      key={row.folioContractId}
                      type="button"
                      className="cbp-fulfillment-quick-row"
                      title={`展开 ${row.contractNumber || row.code} 履约订单与费用`}
                      onClick={(e) => {
                        e.stopPropagation()
                        openContractDrawer(row, 'all')
                      }}
                    >
                      <span className="cbp-fulfillment-quick-row__code cbp-num">
                        {row.contractNumber || row.code}
                      </span>
                      <span className="cbp-fulfillment-quick-row__meta cbp-num">
                        单{row.orderCount} · 费{row.costCount}
                      </span>
                    </button>
                  ))}
                </div>
              ) : null}

              <div className="cbp-fulfillment-rail__cta">
                <span>展开明细</span>
                <ArrowRight size={11} aria-hidden="true" />
              </div>
            </div>
          )}
        </section>
      ) : null}

      {/* Single-Instance Sub-business Overflow Menu */}
      <FloatingPopover
        id="cbp-sub-row-menu"
        handle={subMenu}
        label="子业务操作"
        role="menu"
        placement="bottom-end"
      >
        {activeSubMenuPayload ? (
          <div className="cbp-menu-list">
            <button
              type="button"
              role="menuitem"
              className="cbp-menu-item"
              onClick={() => {
                const sub = activeSubMenuPayload
                subMenu.close()
                openSubBusinessDrawer(sub, 'orders')
              }}
            >
              <Truck size={14} aria-hidden="true" />
              <span>查看全部履约订单</span>
            </button>
            <button
              type="button"
              role="menuitem"
              className="cbp-menu-item"
              onClick={() => {
                const sub = activeSubMenuPayload
                subMenu.close()
                openSubBusinessDrawer(sub, 'costs')
              }}
            >
              <ReceiptText size={14} aria-hidden="true" />
              <span>查看全部费用（含统包）</span>
            </button>
            <button
              type="button"
              role="menuitem"
              className="cbp-menu-item"
              onClick={() => {
                const sub = activeSubMenuPayload
                subMenu.close()
                openLineageModal({
                  anchorKind: 'deal',
                  anchorId: sub.id,
                  label: sub.name,
                })
              }}
            >
              <GitBranch size={14} aria-hidden="true" />
              <span>上下游链路</span>
            </button>

            {host === 'richer' && hostActions?.onOpenSubBusinessFinance ? (
              <button
                type="button"
                role="menuitem"
                className="cbp-menu-item"
                onClick={() => {
                  const sub = activeSubMenuPayload
                  subMenu.close()
                  hostActions.onOpenSubBusinessFinance?.(sub)
                }}
              >
                <FolderKanban size={14} aria-hidden="true" />
                <span>查看归组财务与业财链路</span>
              </button>
            ) : null}

            {host === 'richer' && hostActions?.onOpenInPacta ? (
              <button
                type="button"
                role="menuitem"
                className="cbp-menu-item"
                disabled={!canAccessPacta}
                onClick={() => {
                  const sub = activeSubMenuPayload
                  subMenu.close()
                  hostActions.onOpenInPacta?.({
                    customerKey: hostContext.customerKey,
                    dealId: sub.id,
                    action: 'view',
                  })
                }}
              >
                <ExternalLink size={14} aria-hidden="true" />
                <span>在 Pacta 办理</span>
              </button>
            ) : null}

            {host === 'pacta' && canWrite ? (
              <>
                <div className="cbp-menu-divider" />
                {hostActions?.onCreateContract && activeSubMenuPayload.status === 'active' ? (
                  <button
                    type="button"
                    role="menuitem"
                    className="cbp-menu-item"
                    onClick={() => {
                      const sub = activeSubMenuPayload
                      subMenu.close()
                      hostActions.onCreateContract?.({
                        ...hostContext,
                        subBusinessId: sub.id,
                        subBusinessName: sub.name,
                      })
                    }}
                  >
                    <FilePlus2 size={14} aria-hidden="true" />
                    <span>在此子业务下新建合同</span>
                  </button>
                ) : null}
                {hostActions?.onRecordCost ? (
                  <button
                    type="button"
                    role="menuitem"
                    className="cbp-menu-item"
                    onClick={() => {
                      const sub = activeSubMenuPayload
                      subMenu.close()
                      hostActions.onRecordCost?.({
                        scopeKind: 'deal',
                        scopeId: sub.id,
                        label: sub.name,
                      })
                    }}
                  >
                    <ReceiptText size={14} aria-hidden="true" />
                    <span>登记子业务统包费用</span>
                  </button>
                ) : null}
                {hostActions?.onEditSubBusiness && activeSubMenuPayload.status === 'active' ? (
                  <button
                    type="button"
                    role="menuitem"
                    className="cbp-menu-item"
                    onClick={() => {
                      const sub = activeSubMenuPayload
                      subMenu.close()
                      hostActions.onEditSubBusiness?.(sub, hostContext)
                    }}
                  >
                    <FolderKanban size={14} aria-hidden="true" />
                    <span>编辑子业务设置</span>
                  </button>
                ) : null}
                {hostActions?.onArchiveSubBusiness && activeSubMenuPayload.status === 'active' ? (
                  <button
                    type="button"
                    role="menuitem"
                    className="cbp-menu-item"
                    onClick={() => {
                      const sub = activeSubMenuPayload
                      subMenu.close()
                      hostActions.onArchiveSubBusiness?.(sub, hostContext)
                    }}
                  >
                    <Archive size={14} aria-hidden="true" />
                    <span>归档锁定子业务</span>
                  </button>
                ) : null}
                {hostActions?.onDeleteSubBusiness && activeSubMenuPayload.canDelete ? (
                  <button
                    type="button"
                    role="menuitem"
                    className="cbp-menu-item cbp-menu-item--danger"
                    onClick={() => {
                      const sub = activeSubMenuPayload
                      subMenu.close()
                      hostActions.onDeleteSubBusiness?.(sub, hostContext)
                    }}
                  >
                    <Trash2 size={14} aria-hidden="true" />
                    <span>删除空子业务</span>
                  </button>
                ) : null}
              </>
            ) : null}
          </div>
        ) : null}
      </FloatingPopover>

      {/* Single-Instance Contract Row Overflow / Context Menu */}
      <FloatingPopover
        id="cbp-contract-row-menu"
        handle={contractMenu}
        label="合同操作"
        role="menu"
        placement="bottom-end"
      >
        {activeContractMenuPayload ? (
          <div className="cbp-menu-list">
            <button
              type="button"
              role="menuitem"
              className="cbp-menu-item"
              onClick={() => {
                const row = activeContractMenuPayload
                contractMenu.close()
                openContractDrawer(row, 'orders')
              }}
            >
              <Truck size={14} aria-hidden="true" />
              <span>查看履约订单 ({activeContractMenuPayload.orderCount})</span>
            </button>
            <button
              type="button"
              role="menuitem"
              className="cbp-menu-item"
              onClick={() => {
                const row = activeContractMenuPayload
                contractMenu.close()
                openContractDrawer(row, 'costs')
              }}
            >
              <ReceiptText size={14} aria-hidden="true" />
              <span>查看关联费用 ({activeContractMenuPayload.costCount})</span>
            </button>

            {hostActions?.onOpenContractDetail ? (
              <button
                type="button"
                role="menuitem"
                className="cbp-menu-item"
                onClick={() => {
                  const row = activeContractMenuPayload
                  contractMenu.close()
                  hostActions.onOpenContractDetail?.(row)
                }}
              >
                <FolderKanban size={14} aria-hidden="true" />
                <span>打开合同详情页签</span>
              </button>
            ) : null}

            <button
              type="button"
              role="menuitem"
              className="cbp-menu-item"
              onClick={() => {
                const row = activeContractMenuPayload
                contractMenu.close()
                openLineageModal({
                  anchorKind: 'contract',
                  anchorId: row.folioContractId,
                  label: row.contractNumber || row.code,
                })
              }}
            >
              <GitBranch size={14} aria-hidden="true" />
              <span>上下游链路</span>
            </button>

            {hostActions?.onOpenLineage ? (
              <button
                type="button"
                role="menuitem"
                className="cbp-menu-item"
                onClick={() => {
                  const row = activeContractMenuPayload
                  contractMenu.close()
                  hostActions.onOpenLineage?.({
                    scopeKind: 'contract',
                    scopeId: row.folioContractId,
                    label: row.contractNumber || row.code,
                  })
                }}
              >
                <GitBranch size={14} aria-hidden="true" />
                <span>{host === 'richer' ? '查看业财链路' : '查看履约链路'}</span>
              </button>
            ) : null}

            {host === 'richer' && hostActions?.onOpenInPacta ? (
              <>
                <div className="cbp-menu-divider" />
                <button
                  type="button"
                  role="menuitem"
                  className="cbp-menu-item"
                  disabled={!canAccessPacta}
                  onClick={() => {
                    const row = activeContractMenuPayload
                    contractMenu.close()
                    hostActions.onOpenInPacta?.({
                      customerKey: hostContext.customerKey,
                      dealId: row.dealId,
                      contractId: row.folioContractId,
                      action: 'view',
                    })
                  }}
                >
                  <ExternalLink size={14} aria-hidden="true" />
                  <span>在 Pacta 办理</span>
                </button>
              </>
            ) : null}

            {host === 'pacta' && canWrite ? (
              <>
                <div className="cbp-menu-divider" />
                {hostActions?.onEditContract && activeContractMenuPayload.status === 'active' ? (
                  <button
                    type="button"
                    role="menuitem"
                    className="cbp-menu-item"
                    onClick={() => {
                      const row = activeContractMenuPayload
                      contractMenu.close()
                      hostActions.onEditContract?.(row)
                    }}
                  >
                    <FolderKanban size={14} aria-hidden="true" />
                    <span>编辑合同</span>
                  </button>
                ) : null}
                {hostActions?.onCreateAddendum && activeContractMenuPayload.status === 'active' ? (
                  <button
                    type="button"
                    role="menuitem"
                    className="cbp-menu-item"
                    onClick={() => {
                      const row = activeContractMenuPayload
                      contractMenu.close()
                      hostActions.onCreateAddendum?.(row)
                    }}
                  >
                    <FilePlus2 size={14} aria-hidden="true" />
                    <span>新建补充协议</span>
                  </button>
                ) : null}
                {hostActions?.onOpenAssignSubBusinessModal && activeContractMenuPayload.status === 'active' ? (
                  <button
                    type="button"
                    role="menuitem"
                    className="cbp-menu-item"
                    onClick={() => {
                      const row = activeContractMenuPayload
                      contractMenu.close()
                      hostActions.onOpenAssignSubBusinessModal?.(row)
                    }}
                  >
                    <FolderKanban size={14} aria-hidden="true" />
                    <span>移入 / 移出子业务</span>
                  </button>
                ) : null}
                {hostActions?.onAssignContractToSubBusiness &&
                activeContractMenuPayload.dealId &&
                activeContractMenuPayload.subBusinessId !== UNGROUPED_SUB_BUSINESS_ID &&
                activeContractMenuPayload.status === 'active' ? (
                  <button
                    type="button"
                    role="menuitem"
                    className="cbp-menu-item"
                    onClick={() => {
                      const row = activeContractMenuPayload
                      contractMenu.close()
                      void hostActions.onAssignContractToSubBusiness?.(row, null)
                    }}
                  >
                    <X size={14} aria-hidden="true" />
                    <span>移出当前子业务</span>
                  </button>
                ) : null}
                {hostActions?.onDispatchContract && activeContractMenuPayload.status === 'active' ? (
                  <button
                    type="button"
                    role="menuitem"
                    className="cbp-menu-item"
                    onClick={() => {
                      const row = activeContractMenuPayload
                      contractMenu.close()
                      hostActions.onDispatchContract?.(row)
                    }}
                  >
                    <Truck size={14} aria-hidden="true" />
                    <span>发起排车制单</span>
                  </button>
                ) : null}
                {hostActions?.onRecordCost ? (
                  <button
                    type="button"
                    role="menuitem"
                    className="cbp-menu-item"
                    onClick={() => {
                      const row = activeContractMenuPayload
                      contractMenu.close()
                      hostActions.onRecordCost?.({
                        scopeKind: 'contract',
                        scopeId: row.folioContractId,
                        label: row.contractNumber || row.code,
                      })
                    }}
                  >
                    <ReceiptText size={14} aria-hidden="true" />
                    <span>登记业务费用</span>
                  </button>
                ) : null}
                {hostActions?.onDeleteContract ? (
                  <>
                    <div className="cbp-menu-divider" />
                    <button
                      type="button"
                      role="menuitem"
                      className="cbp-menu-item cbp-menu-item--danger"
                      onClick={() => {
                        const row = activeContractMenuPayload
                        contractMenu.close()
                        hostActions.onDeleteContract?.(row)
                      }}
                    >
                      <Trash2 size={14} aria-hidden="true" />
                      <span>移入 30 天回收站</span>
                    </button>
                  </>
                ) : null}
              </>
            ) : null}
          </div>
        ) : null}
      </FloatingPopover>

      {/* Narrow-screen (< 840px) Fallback Orders & Costs Drawer */}
      {!isWideDesktop ? (
        <OrdersCostsDrawer
          host={host}
          api={api}
          anchor={drawerAnchor}
          onClose={handleCloseDetailStage}
          onSwitchAnchor={(next) => setDrawerAnchor(next)}
          onOpenLineageModal={openLineageModal}
          onActiveTabChange={setActiveDetailTab}
          hostActions={hostActions}
          canAccessPacta={canAccessPacta}
          canWrite={canWrite}
          presentation="drawer"
        />
      ) : null}

      {/* Wide Centered 4-Ring Customer Business Lineage Modal */}
      <CustomerBusinessLineageModal
        api={api}
        anchor={lineageAnchor}
        onClose={() => setLineageAnchor(null)}
        onSwitchAnchor={openLineageModal}
      />
    </div>
  )
}
