import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { RotateCcw } from 'lucide-react'
import { ChoiceSelectControl } from '@trada/ui/choiceSelect'
import { Button, SegmentedControl } from '@trada/ui/controls'
import { formatDate, formatQuantity } from '@trada/ui/format'
import { SearchField } from '@trada/ui/form'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import { Page } from '@trada/ui/surfaces'
import {
  CustomerBusinessLineageCanvas,
  type CustomerBusinessLineageAnchor,
} from './CustomerBusinessLineageCanvas'
import {
  ALL_CUSTOMERS_KEY,
  type CustomerBusinessApiClient,
  type CustomerBusinessHost,
  type CustomerBusinessLineageOptionsPayload,
  type CustomerBusinessStatusFilter,
  type LineageAnchorKind,
  type LineageOrderFulfillmentMode,
} from './types'
import './styles.css'

export interface CustomerBusinessLineageBoardProps {
  host: CustomerBusinessHost
  api: CustomerBusinessApiClient
  pageActions?: ReactNode
  pageNotices?: ReactNode
  /** True when this keep-alive page is visible; gates URL sync */
  active?: boolean
  /** Pacta host callback: jump to the draft workbench to edit a dispatch batch */
  onOpenDispatchBatch?: (dispatchBatchId: string) => void
}

type LineageModeFilterValue = 'all' | LineageOrderFulfillmentMode

const FULFILLMENT_MODE_OPTIONS: Array<{ value: LineageModeFilterValue; label: string }> = [
  { value: 'all', label: '全部履约模式' },
  { value: 'stockpile_inbound', label: '提货入仓（备库）' },
  { value: 'warehouse_outbound', label: '备库出仓送货' },
  { value: 'direct_ship', label: '采销同车直发' },
  { value: 'transfer_or_sample', label: '移库调拨 / 样品' },
]

const STATUS_OPTIONS: Array<{ value: CustomerBusinessStatusFilter; label: string }> = [
  { value: 'active', label: '执行中' },
  { value: 'all', label: '全部' },
  { value: 'archived', label: '已归档' },
]

function parseUrlAnchorKind(raw: string | null): LineageAnchorKind | null {
  if (raw === 'customer') return 'customer'
  if (raw === 'deal' || raw === 'sub_business') return 'deal'
  if (raw === 'contract') return 'contract'
  if (raw === 'batch' || raw === 'order' || raw === 'dispatch_batch') return 'batch'
  return null
}

function parseUrlStatus(raw: string | null): CustomerBusinessStatusFilter {
  if (raw === 'all' || raw === 'archived') return raw
  return 'active'
}

interface InitialBoardUrlState {
  customerKey: string
  statusFilter: CustomerBusinessStatusFilter
  anchor: CustomerBusinessLineageAnchor | null
  hasExplicitUrlAnchor: boolean
  docSelectionKey: string
}

function normalizeBoardCustomerKey(raw: string | null): string {
  const trimmed = raw?.trim() || ''
  if (!trimmed || trimmed === ALL_CUSTOMERS_KEY || trimmed === '__all_customers__') {
    return ALL_CUSTOMERS_KEY
  }
  return trimmed
}

function createAllCustomersAnchor(): CustomerBusinessLineageAnchor {
  return {
    anchorKind: 'customer',
    anchorId: ALL_CUSTOMERS_KEY,
    label: '全部客户',
    customerKey: ALL_CUSTOMERS_KEY,
  }
}

function readInitialBoardUrlState(): InitialBoardUrlState {
  if (typeof window === 'undefined') {
    return {
      customerKey: ALL_CUSTOMERS_KEY,
      statusFilter: 'active',
      anchor: createAllCustomersAnchor(),
      hasExplicitUrlAnchor: false,
      docSelectionKey: '',
    }
  }
  const params = new URLSearchParams(window.location.search)
  const customerKey = normalizeBoardCustomerKey(params.get('lineageCustomer'))
  const statusFilter = parseUrlStatus(params.get('lineageStatus'))
  const anchorKind = parseUrlAnchorKind(params.get('lineageAnchorKind'))
  const rawAnchorId = params.get('lineageAnchorId')?.trim() || ''
  const anchorId =
    anchorKind === 'customer' && rawAnchorId
      ? normalizeBoardCustomerKey(rawAnchorId)
      : rawAnchorId

  const effectiveCustomerKey =
    anchorKind === 'customer' && anchorId ? anchorId : customerKey

  const hasExplicitUrlAnchor = Boolean(anchorKind && anchorId)
  const anchor: CustomerBusinessLineageAnchor | null = hasExplicitUrlAnchor
    ? {
        anchorKind: anchorKind!,
        anchorId,
        label: anchorKind === 'customer' && anchorId === ALL_CUSTOMERS_KEY ? '全部客户' : anchorId,
        customerKey: effectiveCustomerKey !== ALL_CUSTOMERS_KEY ? effectiveCustomerKey : undefined,
      }
    : effectiveCustomerKey === ALL_CUSTOMERS_KEY
      ? createAllCustomersAnchor()
      : null

  const docSelectionKey =
    anchorKind === 'contract' && anchorId
      ? `contract:${anchorId}`
      : anchorKind === 'batch' && anchorId
        ? `batch:${anchorId}`
        : ''

  return {
    customerKey: effectiveCustomerKey,
    statusFilter,
    anchor,
    hasExplicitUrlAnchor,
    docSelectionKey,
  }
}

export function CustomerBusinessLineageBoard({
  host,
  api,
  pageActions,
  pageNotices,
  active = true,
  onOpenDispatchBatch,
}: CustomerBusinessLineageBoardProps) {
  const initialState = useMemo(() => readInitialBoardUrlState(), [])

  const [statusFilter, setStatusFilter] = useState<CustomerBusinessStatusFilter>(initialState.statusFilter)
  const [selectedCustomerKey, setSelectedCustomerKey] = useState<string>(initialState.customerKey)
  const [fulfillmentModeFilter, setFulfillmentModeFilter] = useState<LineageModeFilterValue>('all')
  const [selectedDocKey, setSelectedDocKey] = useState<string>(initialState.docSelectionKey)
  const [searchInput, setSearchInput] = useState<string>('')
  const [debouncedQuery, setDebouncedQuery] = useState<string>('')
  const [anchor, setAnchor] = useState<CustomerBusinessLineageAnchor | null>(initialState.anchor)

  const [optionsPayload, setOptionsPayload] = useState<CustomerBusinessLineageOptionsPayload | null>(null)
  const [optionsLoading, setOptionsLoading] = useState<boolean>(true)
  const [optionsError, setOptionsError] = useState<string | null>(null)

  const autoPickNextRef = useRef<boolean>(!initialState.hasExplicitUrlAnchor)

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim())
    }, 220)
    return () => window.clearTimeout(timer)
  }, [searchInput])

  // Fetch scoped filter directory (customers, contracts, batches)
  useEffect(() => {
    if (!api.fetchLineageOptions) {
      setOptionsError('当前工作台尚未接入业务链路筛选接口')
      setOptionsLoading(false)
      return
    }
    let cancelled = false
    setOptionsLoading(true)
    setOptionsError(null)

    api
      .fetchLineageOptions({
        customerKey: selectedCustomerKey !== ALL_CUSTOMERS_KEY ? selectedCustomerKey : undefined,
        q: debouncedQuery || undefined,
        status: statusFilter,
      })
      .then((res) => {
        if (cancelled) return
        setOptionsPayload(res)
        if (autoPickNextRef.current) {
          autoPickNextRef.current = false
          if (selectedCustomerKey !== ALL_CUSTOMERS_KEY) {
            const matchedCust = res.customers.find((c) => c.key === selectedCustomerKey)
            if (
              matchedCust &&
              (matchedCust.saleContractCount > 0 ||
                matchedCust.purchaseContractCount > 0 ||
                matchedCust.dealCount > 0)
            ) {
              setAnchor({
                anchorKind: 'customer',
                anchorId: matchedCust.key,
                label: matchedCust.name,
                customerKey: matchedCust.key,
              })
              setSelectedDocKey('')
              return
            }
          }
          if (res.defaultAnchor) {
            const nextAnchor: CustomerBusinessLineageAnchor = {
              anchorKind: res.defaultAnchor.anchorKind,
              anchorId: res.defaultAnchor.anchorId,
              label: res.defaultAnchor.label,
              customerKey:
                selectedCustomerKey !== ALL_CUSTOMERS_KEY
                  ? selectedCustomerKey
                  : res.defaultAnchor.customerKey,
            }
            setAnchor((prev) => {
              if (
                prev &&
                prev.anchorKind === nextAnchor.anchorKind &&
                prev.anchorId === nextAnchor.anchorId &&
                (prev.customerKey ?? ALL_CUSTOMERS_KEY) === (nextAnchor.customerKey ?? ALL_CUSTOMERS_KEY)
              ) {
                return prev
              }
              return nextAnchor
            })
            if (res.defaultAnchor.anchorKind === 'contract') {
              setSelectedDocKey(`contract:${res.defaultAnchor.anchorId}`)
            } else if (res.defaultAnchor.anchorKind === 'batch') {
              setSelectedDocKey(`batch:${res.defaultAnchor.anchorId}`)
            } else {
              setSelectedDocKey('')
            }
          } else {
            setAnchor(null)
            setSelectedDocKey('')
          }
        }
      })
      .catch((err: unknown) => {
        if (cancelled) return
        setOptionsError(err instanceof Error ? err.message : '加载业务链路筛选项失败')
      })
      .finally(() => {
        if (!cancelled) setOptionsLoading(false)
      })

    return () => {
      cancelled = true
    }
  }, [api, selectedCustomerKey, debouncedQuery, statusFilter])

  // Synchronize board-dedicated URL query params ONLY while this view is active
  useEffect(() => {
    if (!active || typeof window === 'undefined') return
    const params = new URLSearchParams(window.location.search)
    if (selectedCustomerKey && selectedCustomerKey !== ALL_CUSTOMERS_KEY) {
      params.set('lineageCustomer', selectedCustomerKey)
    } else {
      params.delete('lineageCustomer')
    }
    if (anchor && !(anchor.anchorKind === 'customer' && anchor.anchorId === ALL_CUSTOMERS_KEY)) {
      params.set('lineageAnchorKind', anchor.anchorKind)
      params.set('lineageAnchorId', anchor.anchorId)
    } else {
      params.delete('lineageAnchorKind')
      params.delete('lineageAnchorId')
    }
    if (statusFilter !== 'active') {
      params.set('lineageStatus', statusFilter)
    } else {
      params.delete('lineageStatus')
    }
    const nextSearch = params.toString()
    const nextUrl = `${window.location.pathname}${nextSearch ? `?${nextSearch}` : ''}${window.location.hash}`
    const curUrl = `${window.location.pathname}${window.location.search}${window.location.hash}`
    if (nextUrl !== curUrl) {
      window.history.replaceState(window.history.state, '', nextUrl)
    }
  }, [active, selectedCustomerKey, anchor, statusFilter])

  const customerChoices = useMemo(() => {
    const base = [{ value: ALL_CUSTOMERS_KEY, label: '全部客户' }]
    for (const c of optionsPayload?.customers ?? []) {
      const subText =
        c.dealCount > 0
          ? `${c.dealCount} 块子业务`
          : `销${c.saleContractCount}·采${c.purchaseContractCount}`
      base.push({
        value: c.key,
        label: `${c.name}（${subText}）`,
      })
    }
    return base
  }, [optionsPayload])

  const quickDocChoices = useMemo(() => {
    const base = [{ value: '', label: '全部单据' }]
    for (const c of optionsPayload?.contracts ?? []) {
      const kindTag = c.kind === 'purchase' ? '[采]' : '[销]'
      const tonTag =
        c.quantityTon !== null
          ? ` · ${formatQuantity(c.quantityTon, { scale: 2, trimZeros: true, unit: '吨' })}`
          : ''
      base.push({
        value: `contract:${c.folioContractId}`,
        label: `${kindTag} ${c.title || c.code} · ${c.code}${tonTag}`,
      })
    }
    for (const b of optionsPayload?.batches ?? []) {
      const dateStr = b.dispatchDate ? formatDate(b.dispatchDate, { timeZone: 'Asia/Shanghai' }) : ''
      const tonStr =
        b.quantityTon !== null
          ? formatQuantity(b.quantityTon, { scale: 2, trimZeros: true, unit: '吨' })
          : ''
      const whOrSummary = b.shipToWarehouseName || b.summaryLabel
      const meta = [whOrSummary, tonStr, dateStr, b.batchCode].filter(Boolean).join(' · ')
      base.push({
        value: `batch:${b.batchId}`,
        label: `[订单] ${meta}`,
      })
    }
    return base
  }, [optionsPayload])

  const handleCustomerChange = useCallback(
    (vals: string[]) => {
      const next = vals[0] ?? ALL_CUSTOMERS_KEY
      setSelectedCustomerKey(next)
      setSelectedDocKey('')
      if (next !== ALL_CUSTOMERS_KEY) {
        const cust = optionsPayload?.customers.find((c) => c.key === next)
        autoPickNextRef.current = false
        setAnchor({
          anchorKind: 'customer',
          anchorId: next,
          label: cust?.name ?? next,
          customerKey: next,
        })
      } else {
        autoPickNextRef.current = true
      }
    },
    [optionsPayload],
  )

  const handleQuickDocChange = useCallback(
    (vals: string[]) => {
      const next = vals[0] ?? ''
      setSelectedDocKey(next)
      if (!next) {
        if (selectedCustomerKey !== ALL_CUSTOMERS_KEY) {
          const cust = optionsPayload?.customers.find((c) => c.key === selectedCustomerKey)
          autoPickNextRef.current = false
          setAnchor({
            anchorKind: 'customer',
            anchorId: selectedCustomerKey,
            label: cust?.name ?? selectedCustomerKey,
            customerKey: selectedCustomerKey,
          })
        } else if (optionsPayload?.defaultAnchor) {
          autoPickNextRef.current = false
          setAnchor({
            anchorKind: optionsPayload.defaultAnchor.anchorKind,
            anchorId: optionsPayload.defaultAnchor.anchorId,
            label: optionsPayload.defaultAnchor.label,
            customerKey: optionsPayload.defaultAnchor.customerKey,
          })
        } else {
          autoPickNextRef.current = true
        }
        return
      }
      autoPickNextRef.current = false
      if (next.startsWith('contract:')) {
        const fid = next.slice('contract:'.length)
        const contract = optionsPayload?.contracts.find((c) => c.folioContractId === fid)
        setAnchor({
          anchorKind: 'contract',
          anchorId: fid,
          label: contract?.title || contract?.code || fid,
          customerKey: selectedCustomerKey !== ALL_CUSTOMERS_KEY ? selectedCustomerKey : undefined,
        })
      } else if (next.startsWith('batch:')) {
        const bid = next.slice('batch:'.length)
        const batch = optionsPayload?.batches.find((b) => b.batchId === bid)
        setAnchor({
          anchorKind: 'batch',
          anchorId: bid,
          label: batch?.shipToWarehouseName || batch?.batchCode || bid,
          customerKey: selectedCustomerKey !== ALL_CUSTOMERS_KEY ? selectedCustomerKey : undefined,
        })
      }
    },
    [optionsPayload, selectedCustomerKey],
  )

  const handleModeFilterChange = useCallback((vals: string[]) => {
    const next = (vals[0] ?? 'all') as LineageModeFilterValue
    setFulfillmentModeFilter(next)
  }, [])

  const handleStatusChange = useCallback((next: CustomerBusinessStatusFilter) => {
    setStatusFilter(next)
    setSelectedDocKey('')
    autoPickNextRef.current = true
  }, [])

  const handleSwitchAnchorFromCanvas = useCallback((next: CustomerBusinessLineageAnchor) => {
    autoPickNextRef.current = false
    setAnchor(next)
    if (next.anchorKind === 'customer') {
      setSelectedCustomerKey(next.anchorId)
      setSelectedDocKey('')
    } else if (next.anchorKind === 'deal') {
      if (next.customerKey && next.customerKey !== ALL_CUSTOMERS_KEY) {
        setSelectedCustomerKey(next.customerKey)
      }
      setSelectedDocKey('')
    } else if (next.anchorKind === 'contract') {
      setSelectedDocKey(`contract:${next.anchorId}`)
    } else if (next.anchorKind === 'batch') {
      setSelectedDocKey(`batch:${next.anchorId}`)
    }
  }, [])

  const handleReset = useCallback(() => {
    const willRefetchOptions =
      selectedCustomerKey !== ALL_CUSTOMERS_KEY ||
      debouncedQuery !== '' ||
      statusFilter !== 'active'
    setSelectedCustomerKey(ALL_CUSTOMERS_KEY)
    setFulfillmentModeFilter('all')
    setSelectedDocKey('')
    setSearchInput('')
    setDebouncedQuery('')
    setStatusFilter('active')
    if (willRefetchOptions) {
      autoPickNextRef.current = true
    } else if (optionsPayload?.defaultAnchor) {
      autoPickNextRef.current = false
      setAnchor({
        anchorKind: optionsPayload.defaultAnchor.anchorKind,
        anchorId: optionsPayload.defaultAnchor.anchorId,
        label: optionsPayload.defaultAnchor.label,
        customerKey: optionsPayload.defaultAnchor.customerKey,
      })
    } else {
      autoPickNextRef.current = false
      setAnchor(null)
    }
  }, [selectedCustomerKey, debouncedQuery, statusFilter, optionsPayload])

  const hasActiveFilters =
    selectedCustomerKey !== ALL_CUSTOMERS_KEY ||
    fulfillmentModeFilter !== 'all' ||
    Boolean(selectedDocKey) ||
    Boolean(searchInput.trim()) ||
    statusFilter !== 'active'

  return (
    <Page title="业务链路看板" action={pageActions}>
      {pageNotices}
      <div
        className="cbp-ln-board"
        data-host={host}
        data-testid="customer-business-lineage-board"
      >
        {/* Single-row 32px Constant-Height Top Filter Rail (Zero nested boxes!) */}
        <section className="cbp-ln-rail-toolbar" aria-label="业务链路筛选条件">
          <div className="cbp-ln-rail-toolbar__left">
            <div className="cbp-ln-rail-toolbar__customer" data-testid="lineage-filter-customer">
              <ChoiceSelectControl
                label="客户"
                ariaLabel="按客户筛选"
                options={customerChoices}
                selectedValues={[selectedCustomerKey]}
                onSelectedValuesChange={handleCustomerChange}
                sortOptions={false}
              />
            </div>

            <div className="cbp-ln-rail-toolbar__mode" data-testid="lineage-filter-mode">
              <ChoiceSelectControl
                label="履约模式"
                ariaLabel="按履约模式筛选"
                options={FULFILLMENT_MODE_OPTIONS}
                selectedValues={[fulfillmentModeFilter]}
                onSelectedValuesChange={handleModeFilterChange}
                sortOptions={false}
              />
            </div>

            <div className="cbp-ln-rail-toolbar__doc" data-testid="lineage-filter-doc">
              <ChoiceSelectControl
                label="单据定位"
                ariaLabel="按合同或发货订单快速定位"
                options={quickDocChoices}
                selectedValues={[selectedDocKey]}
                onSelectedValuesChange={handleQuickDocChange}
                sortOptions={false}
              />
            </div>

            <div className="cbp-ln-rail-toolbar__search">
              <SearchField
                ariaLabel="搜索合同名、供应商、仓库、车牌或司机"
                placeholder="搜合同名 / 供应商 / 仓库 / 车牌 / 司机…"
                value={searchInput}
                onValueChange={setSearchInput}
              />
            </div>
          </div>

          <div className="cbp-ln-rail-toolbar__right">
            <SegmentedControl<CustomerBusinessStatusFilter>
              ariaLabel="合同状态筛选"
              value={statusFilter}
              onChange={handleStatusChange}
              options={STATUS_OPTIONS}
            />

            <Button
              variant="secondary"
              icon={<RotateCcw size={13} aria-hidden="true" />}
              disabled={!hasActiveFilters}
              data-testid="lineage-filter-reset"
              onClick={handleReset}
            >
              清除筛选
            </Button>
          </div>
        </section>

        {/* Interactive Attribution Top Bar + 3-Column Borderless Hairline Ledger */}
        <div className="cbp-ln-board__body">
          {optionsError ? (
            <ErrorState message={optionsError} />
          ) : optionsLoading && !optionsPayload && !anchor ? (
            <LoadingState message="正在加载筛选选项与业务链路..." />
          ) : !anchor && !optionsLoading ? (
            <EmptyState
              title="当前筛选下暂无关联单据"
              message="请切换客户、合同状态（如「全部」）或点「清除筛选」查看其他单据。"
            />
          ) : (
            <CustomerBusinessLineageCanvas
              api={api}
              anchor={anchor}
              onSwitchAnchor={handleSwitchAnchorFromCanvas}
              onOpenDispatchBatch={onOpenDispatchBatch}
              variant="board"
              active={active}
              statusFilter={statusFilter}
              fulfillmentModeFilter={fulfillmentModeFilter}
              searchQuery={searchInput}
              emptyTitle="当前筛选下暂无关联单据"
              emptyMessage="请选择客户、子业务、合同或发货订单查看采销与发货往来。"
            />
          )}
        </div>
      </div>
    </Page>
  )
}
