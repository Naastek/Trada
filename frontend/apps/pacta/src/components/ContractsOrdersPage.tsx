import { Fragment, useEffect, useMemo, useState } from 'react'
import { ChevronDown, ChevronRight, FilePenLine, Pencil, Plus, RefreshCw, Truck } from 'lucide-react'
import { TRADA_API_BASE_PATHS } from '@trada/shared/runtimeTopology'
import { Button, SegmentedControl, TextAction } from '@trada/ui/controls'
import { SearchField } from '@trada/ui/form'
import { PageActions, TableActions } from '@trada/ui/layout'
import { ScrollArea } from '@trada/ui/scrollArea'
import { ErrorState, LoadingState, MicroStatus } from '@trada/ui/states'
import { Page } from '@trada/ui/surfaces'
import {
  DataTableColumnGroup,
  TableColumnFilter,
  TableEmptyState,
  TableFilterHeader,
  TableFilterOptions,
  TableToolbar,
  type DataTableColumnSpec,
  type TableActiveFilter,
} from '@trada/ui/table'
import { ContractEditorModal } from '../../../../integrations/contractEntry'
import { api, ApiError, SESSION_EXPIRED_EVENT, toast } from '../api'
import { getContractsCache } from '../dataCache'
import type {
  PactaContractProductProgress,
  PactaContractSummary,
} from '../types'
import type { OrderEntryLaunch } from '../draftLaunch'

type ContractKindFilter = 'all' | 'sale' | 'purchase'
type QuotaStatusKey = 'normal' | 'low' | 'over' | 'framework'

interface ContractProductRow {
  contract: PactaContractSummary
  product: PactaContractProductProgress
  quotaStatus: QuotaStatusKey
  rowKey: string
}

function classifyQuotaStatus(p: PactaContractProductProgress): QuotaStatusKey {
  if (p.isFrameworkUnlimited || p.agreedQuantity == null) return 'framework'
  if ((p.remainingAvailableQty ?? 0) < 0) return 'over'
  if (p.agreedQuantity > 0 && (p.remainingAvailableQty ?? 0) / p.agreedQuantity <= 0.15) return 'low'
  return 'normal'
}

function formatQtyPair(boxes: number | null, tons: number | null, unit = '箱'): string {
  if (boxes == null && tons == null) return '—'
  const b = boxes != null ? `${boxes.toLocaleString('zh-CN')} ${unit}` : ''
  const t = tons != null ? `${tons.toLocaleString('zh-CN')} 吨` : ''
  if (b && t) return `${b} / ${t}`
  return b || t || '—'
}

const QUOTA_STATUS_LABELS: Record<QuotaStatusKey, string> = {
  normal: '余量正常',
  low: '尾量预警',
  over: '已超发',
  framework: '框架不限量',
}

const CONTRACT_TABLE_COLUMNS: readonly DataTableColumnSpec[] = [
  { key: 'contract', width: 'identity', minWidth: 196 },
  { key: 'kind', width: 'status', minWidth: 72 },
  { key: 'counterparty', width: 'wide-content', minWidth: 180 },
  { key: 'product', width: 'content', minWidth: 150 },
  { key: 'validity', width: 'date', minWidth: 148 },
  { key: 'agreed', width: 'quantity', minWidth: 112 },
  { key: 'inTransit', width: 'quantity', minWidth: 128 },
  { key: 'received', width: 'quantity', minWidth: 108 },
  { key: 'remaining', width: 'content', minWidth: 156 },
  { key: 'actions', width: 'wide-actions', minWidth: 264 },
]

export function ContractsOrdersPage({
  kindFilter,
  refreshKey = 0,
  onKindFilterChange,
  onOpenDispatchBatch,
  onLaunchOrderEntry,
  onOpenContractEntry,
  externalEditContractId,
  onClearExternalEditContractId,
  onDataChanged,
}: {
  kindFilter: ContractKindFilter
  refreshKey?: number
  onKindFilterChange: (next: ContractKindFilter) => void
  onOpenDispatchBatch: (batchId: string) => void
  onLaunchOrderEntry: (launch: OrderEntryLaunch) => void
  onOpenContractEntry?: () => void
  externalEditContractId?: string | null
  onClearExternalEditContractId?: () => void
  onDataChanged: () => void
}) {
  const [contracts, setContracts] = useState<PactaContractSummary[]>(() => getContractsCache(kindFilter, 'active').read()?.contracts ?? [])
  const [editingContractId, setEditingContractId] = useState<string | null>(null)
  const [loading, setLoading] = useState(() => !getContractsCache(kindFilter, 'active').read())
  const [error, setError] = useState('')
  const [search, setSearch] = useState('')
  const [groupFilter, setGroupFilter] = useState<string[]>([])
  const [counterpartyFilter, setCounterpartyFilter] = useState<string[]>([])
  const [productFilter, setProductFilter] = useState<string[]>([])
  const [quotaFilter, setQuotaFilter] = useState<string[]>([])
  const [expandedKeys, setExpandedKeys] = useState<Record<string, boolean>>({})

  const loadContracts = async (options?: { background?: boolean }) => {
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
  }

  useEffect(() => {
    const cached = getContractsCache(kindFilter, 'active').read()
    if (cached) {
      setContracts(cached.contracts)
      setLoading(false)
    }
    void loadContracts({ background: Boolean(cached) })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [kindFilter, refreshKey])

  useEffect(() => {
    if (externalEditContractId) {
      setEditingContractId(externalEditContractId)
    }
  }, [externalEditContractId])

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
    const groups = new Map<string, string>()
    const parties = new Map<string, string>()
    const products = new Map<string, string>()
    for (const r of rows) {
      if (r.contract.customerGroupId && r.contract.customerGroupName) {
        groups.set(r.contract.customerGroupId, r.contract.customerGroupName)
      }
      for (const name of r.contract.counterpartyEntityNames) {
        if (name) parties.set(name, name)
      }
      if (r.product.productId) {
        products.set(r.product.productId, `${r.product.productName}${r.product.productSpec ? ` (${r.product.productSpec})` : ''}`)
      }
    }
    return {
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
    return rows.filter((row) => {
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
      if (q) {
        const hay = [
          row.contract.code,
          row.contract.originalContractNumber,
          row.contract.title,
          row.contract.customerGroupName,
          ...row.contract.counterpartyEntityNames,
          row.product.productName,
          row.product.productSpec,
        ]
          .filter(Boolean)
          .join(' ')
          .toLowerCase()
        if (!hay.includes(q)) return false
      }
      return true
    })
  }, [rows, groupFilter, counterpartyFilter, productFilter, quotaFilter, search])

  const activeFilters = useMemo<TableActiveFilter[]>(() => {
    const list: TableActiveFilter[] = []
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
    if (quotaFilter.length) {
      list.push({
        key: 'quota',
        label: '余量状态',
        value: quotaFilter.map((v) => QUOTA_STATUS_LABELS[v as QuotaStatusKey] ?? v).join('、'),
        onRemove: () => setQuotaFilter([]),
      })
    }
    return list
  }, [groupFilter, counterpartyFilter, productFilter, quotaFilter, filterOptions])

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

  const handleCancelBatch = async (batchId: string, batchCode: string) => {
    try {
      await api.cancelBatch(batchId, '从合同与订单页作废')
      toast(`已作废批次 ${batchCode}`)
      await loadContracts()
      onDataChanged()
    } catch (cause) {
      toast(cause instanceof ApiError ? cause.message : '作废失败', 'error')
    }
  }

  const resetAllFilters = () => {
    setSearch('')
    setGroupFilter([])
    setCounterpartyFilter([])
    setProductFilter([])
    setQuotaFilter([])
  }

  return (
    <Page
      title="合同台账"
      action={
        <PageActions>
          {onOpenContractEntry ? (
            <Button variant="primary" icon={<FilePenLine size={14} aria-hidden="true" />} onClick={onOpenContractEntry}>
              录入合同
            </Button>
          ) : null}
          <Button icon={<RefreshCw size={14} aria-hidden="true" />} onClick={() => void loadContracts()}>
            刷新
          </Button>
        </PageActions>
      }
    >
      <section className="panel">
        <TableToolbar
          label="筛选合同"
          activeFilters={activeFilters}
          onReset={activeFilters.length || search ? resetAllFilters : undefined}
          summary={`共 ${filteredRows.length} 项合同产品`}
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
            placeholder="搜索合同号、FC 码、产品、主体..."
            value={search}
            onValueChange={setSearch}
          />
        </TableToolbar>

        {error ? (
          <ErrorState message={error} action={<Button onClick={() => void loadContracts()}>重试</Button>} />
        ) : null}
        {loading ? (
          <LoadingState message="正在加载合同履约台账..." />
        ) : (
          <ScrollArea className="pacta-table-scroll" viewportClassName="table-viewport">
            <table className="trada-data-table trada-data-table--sticky-first-col">
              <DataTableColumnGroup columns={CONTRACT_TABLE_COLUMNS} stickyFirstColumn />
              <thead>
                <tr>
                  <th>合同编号</th>
                  <th>方向</th>
                  <th>
                    <div className="trada-table-filter-header">
                      <span className="trada-table-filter-header__label">往来主体 / 集团</span>
                      <TableColumnFilter active={groupFilter.length > 0} label="集团">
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
                      <TableColumnFilter active={counterpartyFilter.length > 0} label="往来主体">
                        {({ close }) => (
                          <TableFilterOptions
                            label="往来主体"
                            options={filterOptions.parties}
                            value={counterpartyFilter}
                            onChange={setCounterpartyFilter}
                            allowMultiSelect
                            onRequestClose={close}
                          />
                        )}
                      </TableColumnFilter>
                    </div>
                  </th>
                  <th>
                    <TableFilterHeader
                      label="产品与规格"
                      active={productFilter.length > 0}
                      filter={({ close }) => (
                        <TableFilterOptions
                          label="产品"
                          options={filterOptions.products}
                          value={productFilter}
                          onChange={setProductFilter}
                          allowMultiSelect
                          onRequestClose={close}
                        />
                      )}
                    />
                  </th>
                  <th>有效期</th>
                  <th className="pacta-num">约定总量</th>
                  <th className="pacta-num">在途待收</th>
                  <th className="pacta-num">已实收</th>
                  <th className="pacta-num">
                    <TableFilterHeader
                      className="pacta-filter-header--right"
                      label="剩余可用"
                      active={quotaFilter.length > 0}
                      filter={({ close }) => (
                        <TableFilterOptions
                          label="余量状态"
                          options={filterOptions.quotas}
                          value={quotaFilter}
                          onChange={setQuotaFilter}
                          allowMultiSelect
                          onRequestClose={close}
                        />
                      )}
                    />
                  </th>
                  <th className="pacta-actions-col">操作</th>
                </tr>
              </thead>
              <tbody>
                {filteredRows.length === 0 ? (
                  <TableEmptyState
                    colSpan={CONTRACT_TABLE_COLUMNS.length}
                    title="暂无匹配的采销合同"
                    action={
                      activeFilters.length || search ? (
                        <Button onClick={resetAllFilters}>清除筛选</Button>
                      ) : undefined
                    }
                  />
                ) : filteredRows.map((row) => {
                  const { contract, product, quotaStatus, rowKey } = row
                  const expanded = Boolean(expandedKeys[rowKey])
                  const unit = product.agreedUnit || product.packageUnit || '箱'
                  const committed = product.inTransitPendingBoxQty + product.receivedBoxQty + product.closedVarianceBoxQty
                  const ratio =
                    product.agreedQuantity && product.agreedQuantity > 0
                      ? Math.min(100, Math.round((committed / product.agreedQuantity) * 100))
                      : 0
                  const relatedOrders = contract.orders.filter(
                    (o) => !product.productId || o.productId === product.productId,
                  )

                  return (
                    <Fragment key={rowKey}>
                      <tr className="pacta-row">
                        <td>
                          <div className="pacta-contract-cell">
                            <button
                              type="button"
                              className="pacta-expand-toggle"
                              aria-label={expanded ? '收起履约明细' : '展开履约明细'}
                              aria-expanded={expanded}
                              onClick={() =>
                                setExpandedKeys((prev) => ({ ...prev, [rowKey]: !prev[rowKey] }))
                              }
                            >
                              {expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
                            </button>
                            <div className="pacta-cell-stack">
                              <span className="pacta-cell-primary">
                                {contract.originalContractNumber || contract.title}
                              </span>
                              <span className="pacta-row-code">{contract.code}</span>
                            </div>
                          </div>
                        </td>
                        <td>
                          <span
                            className={`pacta-kind-label ${
                              contract.contractKind === 'sale'
                                ? 'pacta-kind-label--sale'
                                : 'pacta-kind-label--purchase'
                            }`}
                          >
                            {contract.contractKind === 'sale' ? '销售' : '采购'}
                          </span>
                        </td>
                        <td>
                          <div className="pacta-cell-stack">
                            <span>{contract.counterpartyEntityNames.join('、') || '—'}</span>
                            {contract.customerGroupName ? (
                              <span className="pacta-cell-secondary">{contract.customerGroupName}</span>
                            ) : null}
                          </div>
                        </td>
                        <td>
                          <div className="pacta-cell-stack">
                            <span>{product.productName}</span>
                            {product.productSpec ? (
                              <span className="pacta-cell-secondary">{product.productSpec}</span>
                            ) : null}
                          </div>
                        </td>
                        <td className="pacta-cell-secondary">
                          {contract.effectiveDate || '—'} ~ {contract.expiryDate || '长期'}
                        </td>
                        <td className="pacta-num">
                          {product.isFrameworkUnlimited || product.agreedQuantity == null ? (
                            <MicroStatus tone="neutral" indicator="none">框架不限量</MicroStatus>
                          ) : (
                            <div className="pacta-cell-stack">
                              <span>
                                {product.agreedQuantity.toLocaleString('zh-CN')} {unit}
                              </span>
                              {product.agreedQtyTon != null ? (
                                <span className="pacta-cell-secondary">{product.agreedQtyTon} 吨</span>
                              ) : null}
                            </div>
                          )}
                        </td>
                        <td className="pacta-num">
                          <div className="pacta-cell-stack">
                            <span>{formatQtyPair(product.inTransitPendingBoxQty, product.inTransitPendingTon, unit)}</span>
                            <span className="pacta-cell-secondary">
                              待排 {product.orderedPendingPickupBoxQty} · 在途 {product.pickedUpInTransitBoxQty}
                            </span>
                          </div>
                        </td>
                        <td className="pacta-num">
                          {formatQtyPair(product.receivedBoxQty, product.receivedTon, unit)}
                        </td>
                        <td className="pacta-num">
                          {product.isFrameworkUnlimited || product.remainingAvailableQty == null ? (
                            <span className="pacta-cell-secondary">
                              已执行 {committed.toLocaleString('zh-CN')} {unit}
                            </span>
                          ) : (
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
                                {product.remainingAvailableQty < 0
                                  ? `超发 ${Math.abs(product.remainingAvailableQty)} ${unit}`
                                  : `${product.remainingAvailableQty.toLocaleString('zh-CN')} ${unit}`}
                                {product.remainingAvailableTon != null
                                  ? ` (${product.remainingAvailableTon}t)`
                                  : ''}
                              </span>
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
                          )}
                        </td>
                        <td style={{ textAlign: 'right' }}>
                          <TableActions>
                            <TextAction
                              icon={<Truck size={13} aria-hidden="true" />}
                              onClick={() => handleLaunchFromContract(contract, product, 'dispatch')}
                            >
                              排车制单
                            </TextAction>
                            <TextAction
                              muted
                              icon={<Plus size={13} aria-hidden="true" />}
                              onClick={() => handleLaunchFromContract(contract, product, 'order')}
                            >
                              录入订单
                            </TextAction>
                            <TextAction
                              muted
                              icon={<Pencil size={13} aria-hidden="true" />}
                              onClick={() => setEditingContractId(contract.contractId)}
                            >
                              编辑合同
                            </TextAction>
                          </TableActions>
                        </td>
                      </tr>

                      {expanded ? (
                        <tr className="pacta-expanded-row">
                          <td colSpan={CONTRACT_TABLE_COLUMNS.length}>
                            {relatedOrders.length === 0 ? (
                              <span className="pacta-cell-secondary">该合同下暂无履约订单</span>
                            ) : (
                              <table className="pacta-subtable">
                                <thead>
                                  <tr>
                                    <th>批次号</th>
                                    <th>状态</th>
                                    <th>日期（下单 / 提货 / 到货）</th>
                                    <th>发货大仓 → 收货仓</th>
                                    <th>车牌</th>
                                    <th className="pacta-num">订单量</th>
                                    <th className="pacta-num">提货量</th>
                                    <th className="pacta-num">实收量</th>
                                    <th style={{ textAlign: 'right' }}>操作</th>
                                  </tr>
                                </thead>
                                <tbody>
                                  {relatedOrders.map((order) => (
                                    <tr key={order.allocationId} className="pacta-subrow">
                                      <td>
                                        <span className="pacta-row-code">{order.batchCode}</span>
                                        {order.allocationMode === 'cross_contract_split' ? (
                                          <MicroStatus tone="warning" style={{ marginLeft: 6 }}>
                                            跨合同拆分
                                          </MicroStatus>
                                        ) : null}
                                      </td>
                                      <td>
                                        <MicroStatus
                                          tone={
                                            order.receiptStatus === 'received'
                                              ? 'ok'
                                              : order.receiptStatus === 'received_with_variance'
                                                ? 'warning'
                                                : order.pickupStatus === 'picked_up'
                                                  ? 'info'
                                                  : 'neutral'
                                          }
                                        >
                                          {order.receiptStatus === 'received'
                                            ? '已实收'
                                            : order.receiptStatus === 'received_with_variance'
                                              ? `差异实收(差${order.varianceBoxQty ?? 0})`
                                              : order.pickupStatus === 'picked_up'
                                                ? '在途待收'
                                                : '待排车'}
                                        </MicroStatus>
                                      </td>
                                      <td className="pacta-cell-secondary">
                                        {order.orderDate || '—'} / {order.pickupDate || '—'} / {order.arrivalDate || '—'}
                                      </td>
                                      <td>
                                        {order.shipFromWarehouseName || '待定仓库'} → {order.shipToLocationName || order.destinationCity || '—'}
                                      </td>
                                      <td>{order.vehicleNumber || '待排车'}</td>
                                      <td className="pacta-num">
                                        {order.allocatedOrderedBoxQty} {order.packageUnit}
                                      </td>
                                      <td className="pacta-num">
                                        {order.allocatedPickupBoxQty != null ? `${order.allocatedPickupBoxQty} ${order.packageUnit}` : '—'}
                                      </td>
                                      <td className="pacta-num">
                                        {order.allocatedReceivedBoxQty != null ? `${order.allocatedReceivedBoxQty} ${order.packageUnit}` : '—'}
                                      </td>
                                      <td style={{ textAlign: 'right' }}>
                                        <TableActions>
                                          <TextAction
                                            icon={<Truck size={13} aria-hidden="true" />}
                                            onClick={() => onOpenDispatchBatch(order.dispatchBatchId)}
                                          >
                                            {order.pickupStatus === 'pending_pickup' ? '排车制单' : '提货与实收'}
                                          </TextAction>
                                          <TextAction
                                            danger
                                            className="pacta-row-secondary-action"
                                            onClick={() => void handleCancelBatch(order.dispatchBatchId, order.batchCode)}
                                          >
                                            作废
                                          </TextAction>
                                        </TableActions>
                                      </td>
                                    </tr>
                                  ))}
                                </tbody>
                              </table>
                            )}
                          </td>
                        </tr>
                      ) : null}
                    </Fragment>
                  )
                })}
              </tbody>
            </table>
          </ScrollArea>
        )}
      </section>

      <ContractEditorModal
        open={Boolean(editingContractId)}
        apiBasePath={TRADA_API_BASE_PATHS.pacta}
        sessionExpiredEventName={SESSION_EXPIRED_EVENT}
        contractId={editingContractId}
        onClose={() => {
          setEditingContractId(null)
          onClearExternalEditContractId?.()
        }}
        onOpenDuplicateContract={(dup) => setEditingContractId(dup.id)}
        onSaved={() => {
          toast('合同已更新')
          void loadContracts()
          onDataChanged()
        }}
      />
    </Page>
  )
}
