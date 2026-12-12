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
  type LineageViewMode,
} from './CustomerBusinessLineageCanvas'
import {
  ALL_CUSTOMERS_KEY,
  type CustomerBusinessApiClient,
  type CustomerBusinessHost,
  type CustomerBusinessLineageOptionsPayload,
  type CustomerBusinessStatusFilter,
  type LineageAnchorKind,
} from './types'
import './styles.css'

export interface CustomerBusinessLineageBoardProps {
  host: CustomerBusinessHost
  api: CustomerBusinessApiClient
  pageActions?: ReactNode
  pageNotices?: ReactNode
  /** True when this keep-alive page is visible; gates URL sync & SVG edge re-measurement */
  active?: boolean
}

const STATUS_OPTIONS: Array<{ value: CustomerBusinessStatusFilter; label: string }> = [
  { value: 'active', label: '执行中' },
  { value: 'all', label: '全部' },
  { value: 'archived', label: '已归档' },
]

const VIEW_MODE_OPTIONS: Array<{ value: LineageViewMode; label: string }> = [
  { value: 'all', label: '全景四环展开' },
  { value: 'focus', label: '聚焦主干' },
]

function parseUrlAnchorKind(raw: string | null): LineageAnchorKind | null {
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
  dealId: string
  contractId: string
  batchId: string
}

function readInitialBoardUrlState(): InitialBoardUrlState {
  if (typeof window === 'undefined') {
    return {
      customerKey: ALL_CUSTOMERS_KEY,
      statusFilter: 'active',
      anchor: null,
      dealId: '',
      contractId: '',
      batchId: '',
    }
  }
  const params = new URLSearchParams(window.location.search)
  const customerKey = params.get('lineageCustomer')?.trim() || ALL_CUSTOMERS_KEY
  const statusFilter = parseUrlStatus(params.get('lineageStatus'))
  const anchorKind = parseUrlAnchorKind(params.get('lineageAnchorKind'))
  const anchorId = params.get('lineageAnchorId')?.trim() || ''

  const anchor: CustomerBusinessLineageAnchor | null =
    anchorKind && anchorId
      ? {
          anchorKind,
          anchorId,
          label: anchorId,
          customerKey: customerKey !== ALL_CUSTOMERS_KEY ? customerKey : undefined,
        }
      : null

  return {
    customerKey,
    statusFilter,
    anchor,
    dealId: anchorKind === 'deal' ? anchorId : '',
    contractId: anchorKind === 'contract' ? anchorId : '',
    batchId: anchorKind === 'batch' ? anchorId : '',
  }
}

export function CustomerBusinessLineageBoard({
  host,
  api,
  pageActions,
  pageNotices,
  active = true,
}: CustomerBusinessLineageBoardProps) {
  const initialState = useMemo(() => readInitialBoardUrlState(), [])

  const [statusFilter, setStatusFilter] = useState<CustomerBusinessStatusFilter>(initialState.statusFilter)
  const [selectedCustomerKey, setSelectedCustomerKey] = useState<string>(initialState.customerKey)
  const [selectedDealId, setSelectedDealId] = useState<string>(initialState.dealId)
  const [selectedContractId, setSelectedContractId] = useState<string>(initialState.contractId)
  const [selectedBatchId, setSelectedBatchId] = useState<string>(initialState.batchId)
  const [searchInput, setSearchInput] = useState<string>('')
  const [debouncedQuery, setDebouncedQuery] = useState<string>('')
  const [viewMode, setViewMode] = useState<LineageViewMode>('all')
  const [anchor, setAnchor] = useState<CustomerBusinessLineageAnchor | null>(initialState.anchor)

  const [optionsPayload, setOptionsPayload] = useState<CustomerBusinessLineageOptionsPayload | null>(null)
  const [optionsLoading, setOptionsLoading] = useState<boolean>(true)
  const [optionsError, setOptionsError] = useState<string | null>(null)

  const autoPickNextRef = useRef<boolean>(initialState.anchor === null)

  // Debounce keyword search for contracts / batches
  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedQuery(searchInput.trim())
    }, 220)
    return () => window.clearTimeout(timer)
  }, [searchInput])

  // Fetch cascading filter options whenever customer / deal / contract / q / status changes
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
        dealId: selectedDealId || undefined,
        contractId: selectedContractId || undefined,
        q: debouncedQuery || undefined,
        status: statusFilter,
      })
      .then((res) => {
        if (cancelled) return
        setOptionsPayload(res)
        if (autoPickNextRef.current) {
          autoPickNextRef.current = false
          if (res.defaultAnchor) {
            setAnchor({
              anchorKind: res.defaultAnchor.anchorKind,
              anchorId: res.defaultAnchor.anchorId,
              label: res.defaultAnchor.label,
              customerKey:
                selectedCustomerKey !== ALL_CUSTOMERS_KEY
                  ? selectedCustomerKey
                  : res.defaultAnchor.customerKey,
            })
            setSelectedDealId(res.defaultAnchor.anchorKind === 'deal' ? res.defaultAnchor.anchorId : '')
            setSelectedContractId(res.defaultAnchor.anchorKind === 'contract' ? res.defaultAnchor.anchorId : '')
            setSelectedBatchId(res.defaultAnchor.anchorKind === 'batch' ? res.defaultAnchor.anchorId : '')
          } else {
            setAnchor(null)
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
  }, [api, selectedCustomerKey, selectedDealId, selectedContractId, debouncedQuery, statusFilter])

  // Synchronize board-dedicated URL query params ONLY while this view is active
  useEffect(() => {
    if (!active || typeof window === 'undefined') return
    const params = new URLSearchParams(window.location.search)
    if (selectedCustomerKey && selectedCustomerKey !== ALL_CUSTOMERS_KEY) {
      params.set('lineageCustomer', selectedCustomerKey)
    } else {
      params.delete('lineageCustomer')
    }
    if (anchor) {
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
    const base = [{ value: ALL_CUSTOMERS_KEY, label: '全部可见客户' }]
    for (const c of optionsPayload?.customers ?? []) {
      const countText = `销${c.saleContractCount}·采${c.purchaseContractCount}`
      base.push({
        value: c.key,
        label: c.code ? `${c.name}（${c.code} · ${countText}）` : `${c.name}（${countText}）`,
      })
    }
    return base
  }, [optionsPayload])

  const dealChoices = useMemo(() => {
    const base = [{ value: '', label: '全部子业务' }]
    for (const d of optionsPayload?.deals ?? []) {
      const prefix = selectedCustomerKey === ALL_CUSTOMERS_KEY && d.customerName ? `${d.customerName} / ` : ''
      base.push({
        value: d.id,
        label: `${prefix}${d.name}（销${d.saleContractCount}·单${d.orderCount}）`,
      })
    }
    return base
  }, [optionsPayload, selectedCustomerKey])

  const contractChoices = useMemo(() => {
    const base = [{ value: '', label: '全部合同' }]
    for (const c of optionsPayload?.contracts ?? []) {
      const kindTag = c.kind === 'purchase' ? '[采]' : '[销]'
      const tonTag = c.quantityTon !== null ? ` · ${formatQuantity(c.quantityTon, { scale: 2, trimZeros: true, unit: '吨' })}` : ''
      base.push({
        value: c.folioContractId,
        label: `${kindTag} ${c.code} · ${c.title}${tonTag}`,
      })
    }
    return base
  }, [optionsPayload])

  const batchChoices = useMemo(() => {
    const base = [{ value: '', label: '全部订单批次' }]
    for (const b of optionsPayload?.batches ?? []) {
      const dateStr = b.dispatchDate ? formatDate(b.dispatchDate, { timeZone: 'Asia/Shanghai' }) : ''
      const tonStr = b.quantityTon !== null ? `${formatQuantity(b.quantityTon, { scale: 2, trimZeros: true, unit: '吨' })}` : ''
      const meta = [dateStr, b.summaryLabel, tonStr].filter(Boolean).join(' · ')
      base.push({
        value: b.batchId,
        label: meta ? `${b.batchCode} · ${meta}` : b.batchCode,
      })
    }
    return base
  }, [optionsPayload])

  const handleCustomerChange = useCallback((vals: string[]) => {
    const next = vals[0] ?? ALL_CUSTOMERS_KEY
    setSelectedCustomerKey(next)
    setSelectedDealId('')
    setSelectedContractId('')
    setSelectedBatchId('')
    autoPickNextRef.current = true
  }, [])

  const handleDealChange = useCallback(
    (vals: string[]) => {
      const next = vals[0] ?? ''
      setSelectedDealId(next)
      setSelectedContractId('')
      setSelectedBatchId('')
      if (!next) {
        autoPickNextRef.current = true
        return
      }
      autoPickNextRef.current = false
      const deal = optionsPayload?.deals.find((d) => d.id === next)
      setAnchor({
        anchorKind: 'deal',
        anchorId: next,
        label: deal?.name ?? next,
        customerKey: selectedCustomerKey !== ALL_CUSTOMERS_KEY ? selectedCustomerKey : deal?.customerKey,
      })
    },
    [optionsPayload, selectedCustomerKey],
  )

  const handleContractChange = useCallback(
    (vals: string[]) => {
      const next = vals[0] ?? ''
      setSelectedContractId(next)
      setSelectedBatchId('')
      if (!next) {
        if (selectedDealId) {
          const deal = optionsPayload?.deals.find((d) => d.id === selectedDealId)
          autoPickNextRef.current = false
          setAnchor({
            anchorKind: 'deal',
            anchorId: selectedDealId,
            label: deal?.name ?? selectedDealId,
            customerKey: selectedCustomerKey !== ALL_CUSTOMERS_KEY ? selectedCustomerKey : deal?.customerKey,
          })
        } else {
          autoPickNextRef.current = true
        }
        return
      }
      autoPickNextRef.current = false
      const contract = optionsPayload?.contracts.find((c) => c.folioContractId === next)
      setAnchor({
        anchorKind: 'contract',
        anchorId: next,
        label: contract?.code ?? next,
        customerKey: selectedCustomerKey !== ALL_CUSTOMERS_KEY ? selectedCustomerKey : contract?.customerKey,
      })
    },
    [optionsPayload, selectedCustomerKey, selectedDealId],
  )

  const handleBatchChange = useCallback(
    (vals: string[]) => {
      const next = vals[0] ?? ''
      setSelectedBatchId(next)
      if (!next) {
        if (selectedContractId) {
          const contract = optionsPayload?.contracts.find((c) => c.folioContractId === selectedContractId)
          autoPickNextRef.current = false
          setAnchor({
            anchorKind: 'contract',
            anchorId: selectedContractId,
            label: contract?.code ?? selectedContractId,
            customerKey: selectedCustomerKey !== ALL_CUSTOMERS_KEY ? selectedCustomerKey : contract?.customerKey,
          })
        } else if (selectedDealId) {
          const deal = optionsPayload?.deals.find((d) => d.id === selectedDealId)
          autoPickNextRef.current = false
          setAnchor({
            anchorKind: 'deal',
            anchorId: selectedDealId,
            label: deal?.name ?? selectedDealId,
            customerKey: selectedCustomerKey !== ALL_CUSTOMERS_KEY ? selectedCustomerKey : deal?.customerKey,
          })
        } else {
          autoPickNextRef.current = true
        }
        return
      }
      autoPickNextRef.current = false
      const batch = optionsPayload?.batches.find((b) => b.batchId === next)
      setAnchor({
        anchorKind: 'batch',
        anchorId: next,
        label: batch?.batchCode ?? next,
        customerKey: selectedCustomerKey !== ALL_CUSTOMERS_KEY ? selectedCustomerKey : undefined,
      })
    },
    [optionsPayload, selectedCustomerKey, selectedContractId, selectedDealId],
  )

  const handleStatusChange = useCallback((next: CustomerBusinessStatusFilter) => {
    setStatusFilter(next)
    setSelectedDealId('')
    setSelectedContractId('')
    setSelectedBatchId('')
    autoPickNextRef.current = true
  }, [])

  const handleSwitchAnchorFromCanvas = useCallback((next: CustomerBusinessLineageAnchor) => {
    autoPickNextRef.current = false
    setAnchor(next)
    if (next.anchorKind === 'deal') {
      setSelectedDealId(next.anchorId)
      setSelectedContractId('')
      setSelectedBatchId('')
    } else if (next.anchorKind === 'contract') {
      setSelectedContractId(next.anchorId)
      setSelectedBatchId('')
    } else if (next.anchorKind === 'batch') {
      setSelectedBatchId(next.anchorId)
    }
  }, [])

  const handleReset = useCallback(() => {
    setSelectedCustomerKey(ALL_CUSTOMERS_KEY)
    setSelectedDealId('')
    setSelectedContractId('')
    setSelectedBatchId('')
    setSearchInput('')
    setDebouncedQuery('')
    setStatusFilter('active')
    setViewMode('all')
    autoPickNextRef.current = true
  }, [])

  const hasActiveFilters =
    selectedCustomerKey !== ALL_CUSTOMERS_KEY ||
    Boolean(selectedDealId) ||
    Boolean(selectedContractId) ||
    Boolean(selectedBatchId) ||
    Boolean(searchInput.trim()) ||
    statusFilter !== 'active' ||
    viewMode !== 'all'

  return (
    <Page title="业务链路看板" action={pageActions}>
      {pageNotices}
      <div
        className="cbp-ln-board"
        data-host={host}
        data-testid="customer-business-lineage-board"
      >
        {/* Top Multi-Dimensional Cascading Filter Bar */}
        <section className="cbp-ln-board__filters" aria-label="业务链路筛选条件">
          <div className="cbp-ln-board__filter-row">
            <div className="cbp-ln-board__select" data-testid="lineage-filter-customer">
              <ChoiceSelectControl
                label="客户"
                ariaLabel="按客户筛选"
                options={customerChoices}
                selectedValues={[selectedCustomerKey]}
                onSelectedValuesChange={handleCustomerChange}
                sortOptions={false}
              />
            </div>

            <div className="cbp-ln-board__select" data-testid="lineage-filter-deal">
              <ChoiceSelectControl
                label="子业务"
                ariaLabel="按子业务筛选"
                options={dealChoices}
                selectedValues={[selectedDealId]}
                onSelectedValuesChange={handleDealChange}
                sortOptions={false}
              />
            </div>

            <div className="cbp-ln-board__select cbp-ln-board__select--wide" data-testid="lineage-filter-contract">
              <ChoiceSelectControl
                label="合同"
                ariaLabel="按合同筛选"
                options={contractChoices}
                selectedValues={[selectedContractId]}
                onSelectedValuesChange={handleContractChange}
                sortOptions={false}
              />
            </div>

            <div className="cbp-ln-board__select cbp-ln-board__select--wide" data-testid="lineage-filter-batch">
              <ChoiceSelectControl
                label="订单批次"
                ariaLabel="按订单批次筛选"
                options={batchChoices}
                selectedValues={[selectedBatchId]}
                onSelectedValuesChange={handleBatchChange}
                sortOptions={false}
              />
            </div>
          </div>

          <div className="cbp-ln-board__control-row">
            <div className="cbp-ln-board__search">
              <SearchField
                ariaLabel="搜索合同号或发运单号"
                placeholder="搜合同号 / 发运单号 / 往来方…"
                value={searchInput}
                onValueChange={setSearchInput}
              />
            </div>

            <div className="cbp-ln-board__controls-right">
              <SegmentedControl<CustomerBusinessStatusFilter>
                ariaLabel="合同状态筛选"
                value={statusFilter}
                onChange={handleStatusChange}
                options={STATUS_OPTIONS}
              />

              <SegmentedControl<LineageViewMode>
                ariaLabel="四环链路展示模式"
                value={viewMode}
                onChange={setViewMode}
                options={VIEW_MODE_OPTIONS}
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
          </div>
        </section>

        {/* Full-Width 4-Ring Lineage Canvas */}
        <div className="cbp-ln-board__body">
          {optionsError ? (
            <ErrorState message={optionsError} />
          ) : optionsLoading && !optionsPayload && !anchor ? (
            <LoadingState message="正在加载业务链路筛选目录与默认四环图谱..." />
          ) : !anchor && !optionsLoading ? (
            <EmptyState
              title="当前筛选范围内暂无业务链路"
              message="请切换客户、状态（如「全部」）或清除筛选条件后查看上下游采销与发运链路。"
            />
          ) : (
            <CustomerBusinessLineageCanvas
              api={api}
              anchor={anchor}
              onSwitchAnchor={handleSwitchAnchorFromCanvas}
              defaultViewMode="all"
              viewMode={viewMode}
              onViewModeChange={setViewMode}
              variant="board"
              hideModeToggle
              active={active}
              emptyTitle="当前筛选范围内暂无业务链路"
              emptyMessage="请选择客户、子业务、合同或订单批次查看四环上下游链路。"
            />
          )}
        </div>
      </div>
    </Page>
  )
}
