import { useEffect, useMemo, useState } from 'react'
import { ChevronRight, FilePenLine, Pencil, Plus, RefreshCw, Truck } from 'lucide-react'
import { TRADA_API_BASE_PATHS } from '@trada/shared/runtimeTopology'
import { Button, SegmentedControl, TextAction } from '@trada/ui/controls'
import { SearchField } from '@trada/ui/form'
import { PageActions, TableActions } from '@trada/ui/layout'
import { ErrorState, LoadingState, MicroStatus } from '@trada/ui/states'
import { Drawer, Page } from '@trada/ui/surfaces'
import {
  DataTable,
  TableColumnFilter,
  TableFilterOptions,
  TableToolbar,
  type DataTableColumn,
  type TableActiveFilter,
} from '@trada/ui/table'
import { ContractEditorModal } from '../../../../integrations/contractEntry'
import { api, ApiError, SESSION_EXPIRED_EVENT, toast } from '../api'
import { getContractsCache } from '../dataCache'
import type {
  PactaContractOrderItem,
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
  const [detailRowKey, setDetailRowKey] = useState<string | null>(null)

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
          <DataTable<ContractProductRow>
            ariaLabel="合同履约台账"
            rows={filteredRows}
            rowKey={(row) => row.rowKey}
            stickyFirstColumn
            emptyTitle="暂无匹配的采销合同"
            emptyAction={
              activeFilters.length || search ? (
                <Button onClick={resetAllFilters}>清除筛选</Button>
              ) : undefined
            }
            onRowClick={(row) => setDetailRowKey(row.rowKey)}
            columns={[
              {
                key: 'contract',
                title: '合同编号',
                width: 'identity',
                pixelWidth: 210,
                minWidth: 196,
                render: (row) => (
                  <div className="pacta-contract-cell">
                    <button
                      type="button"
                      className="pacta-expand-toggle"
                      aria-label="查看履约明细"
                      aria-expanded={detailRowKey === row.rowKey}
                      onClick={(event) => {
                        event.stopPropagation()
                        setDetailRowKey(row.rowKey)
                      }}
                    >
                      <ChevronRight size={15} />
                    </button>
                    <div className="pacta-cell-stack">
                      <span className="pacta-cell-primary">
                        {row.contract.originalContractNumber || row.contract.title}
                      </span>
                      <span className="pacta-row-code">{row.contract.code}</span>
                    </div>
                  </div>
                ),
              },
              {
                key: 'kind',
                title: '方向',
                width: 'status',
                pixelWidth: 72,
                minWidth: 72,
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
              {
                key: 'counterparty',
                title: '往来主体 / 集团',
                width: 'wide-content',
                pixelWidth: 204,
                minWidth: 180,
                filterActive: groupFilter.length > 0,
                filterAriaLabel: '集团',
                filterControl: ({ close }) => (
                  <TableFilterOptions
                    label="集团"
                    options={filterOptions.groups}
                    value={groupFilter}
                    onChange={setGroupFilter}
                    allowMultiSelect
                    onRequestClose={close}
                  />
                ),
                headerMenu: (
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
                    <span>{row.product.productName}</span>
                    {row.product.productSpec ? (
                      <span className="pacta-cell-secondary">{row.product.productSpec}</span>
                    ) : null}
                  </div>
                ),
              },
              {
                key: 'validity',
                title: '有效期',
                width: 'date',
                pixelWidth: 164,
                minWidth: 148,
                render: (row) => (
                  <span className="pacta-cell-secondary">
                    {row.contract.effectiveDate || '—'} ~ {row.contract.expiryDate || '长期'}
                  </span>
                ),
              },
              {
                key: 'agreed',
                title: '约定总量',
                width: 'quantity',
                pixelWidth: 136,
                minWidth: 120,
                numeric: true,
                render: (row) => {
                  const unit = row.product.agreedUnit || row.product.packageUnit || '箱'
                  if (row.product.isFrameworkUnlimited || row.product.agreedQuantity == null) {
                    return <MicroStatus tone="neutral" indicator="none">框架不限量</MicroStatus>
                  }
                  return (
                    <div className="pacta-cell-stack">
                      <span>
                        {row.product.agreedQuantity.toLocaleString('zh-CN')} {unit}
                      </span>
                      {row.product.agreedQtyTon != null ? (
                        <span className="pacta-cell-secondary">{row.product.agreedQtyTon} 吨</span>
                      ) : null}
                    </div>
                  )
                },
              },
              {
                key: 'inTransit',
                title: '在途待收',
                width: 'quantity',
                pixelWidth: 184,
                minWidth: 168,
                numeric: true,
                render: (row) => {
                  const unit = row.product.agreedUnit || row.product.packageUnit || '箱'
                  return (
                    <div className="pacta-cell-stack">
                      <span>{formatQtyPair(row.product.inTransitPendingBoxQty, row.product.inTransitPendingTon, unit)}</span>
                      <span className="pacta-cell-secondary">
                        待排 {row.product.orderedPendingPickupBoxQty} · 在途 {row.product.pickedUpInTransitBoxQty}
                      </span>
                    </div>
                  )
                },
              },
              {
                key: 'received',
                title: '已实收',
                width: 'quantity',
                pixelWidth: 152,
                minWidth: 136,
                numeric: true,
                render: (row) => {
                  const unit = row.product.agreedUnit || row.product.packageUnit || '箱'
                  return formatQtyPair(row.product.receivedBoxQty, row.product.receivedTon, unit)
                },
              },
              {
                key: 'remaining',
                title: '剩余可用',
                width: 'content',
                pixelWidth: 172,
                minWidth: 156,
                numeric: true,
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
                  const unit = product.agreedUnit || product.packageUnit || '箱'
                  const committed = product.inTransitPendingBoxQty + product.receivedBoxQty + product.closedVarianceBoxQty
                  const ratio =
                    product.agreedQuantity && product.agreedQuantity > 0
                      ? Math.min(100, Math.round((committed / product.agreedQuantity) * 100))
                      : 0
                  if (product.isFrameworkUnlimited || product.remainingAvailableQty == null) {
                    return (
                      <span className="pacta-cell-secondary">
                        已执行 {committed.toLocaleString('zh-CN')} {unit}
                      </span>
                    )
                  }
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
                  )
                },
              },
              {
                key: 'actions',
                title: '操作',
                width: 'wide-actions',
                pixelWidth: 264,
                minWidth: 252,
                align: 'right',
                resizable: false,
                render: (row) => (
                  <TableActions>
                    <TextAction
                      icon={<Truck size={13} aria-hidden="true" />}
                      onClick={() => handleLaunchFromContract(row.contract, row.product, 'dispatch')}
                    >
                      排车制单
                    </TextAction>
                    <TextAction
                      muted
                      icon={<Plus size={13} aria-hidden="true" />}
                      onClick={() => handleLaunchFromContract(row.contract, row.product, 'order')}
                    >
                      录入订单
                    </TextAction>
                    <TextAction
                      muted
                      icon={<Pencil size={13} aria-hidden="true" />}
                      onClick={() => setEditingContractId(row.contract.contractId)}
                    >
                      编辑合同
                    </TextAction>
                  </TableActions>
                ),
              },
            ] satisfies DataTableColumn<ContractProductRow>[]}
          />
        )}
      </section>

      {(() => {
        const detailRow = detailRowKey ? rows.find((r) => r.rowKey === detailRowKey) ?? null : null
        const relatedOrders = detailRow
          ? detailRow.contract.orders.filter(
              (o) => !detailRow.product.productId || o.productId === detailRow.product.productId,
            )
          : []
        return (
          <Drawer
            open={Boolean(detailRow)}
            width="min(94vw, 980px)"
            title={
              detailRow
                ? `${detailRow.contract.originalContractNumber || detailRow.contract.title} · ${detailRow.product.productName} 履约明细`
                : '履约明细'
            }
            onClose={() => setDetailRowKey(null)}
          >
            {detailRow ? (
              <DataTable<PactaContractOrderItem>
                ariaLabel="合同履约订单明细"
                rows={relatedOrders}
                rowKey={(order) => order.allocationId}
                stickyFirstColumn
                emptyTitle="该合同下暂无履约订单"
                columns={[
                  {
                    key: 'batchCode',
                    title: '批次号',
                    width: 'identity',
                    pixelWidth: 168,
                    render: (order) => (
                      <div className="pacta-cell-stack">
                        <span className="pacta-row-code">{order.batchCode}</span>
                        {order.allocationMode === 'cross_contract_split' ? (
                          <MicroStatus tone="warning">跨合同拆分</MicroStatus>
                        ) : null}
                      </div>
                    ),
                  },
                  {
                    key: 'status',
                    title: '状态',
                    width: 'status',
                    pixelWidth: 112,
                    render: (order) => (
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
                    ),
                  },
                  {
                    key: 'dates',
                    title: '日期（下单 / 提货 / 到货）',
                    width: 'date',
                    pixelWidth: 196,
                    render: (order) => (
                      <span className="pacta-cell-secondary">
                        {order.orderDate || '—'} / {order.pickupDate || '—'} / {order.arrivalDate || '—'}
                      </span>
                    ),
                  },
                  {
                    key: 'warehouses',
                    title: '发货大仓 → 收货仓',
                    width: 'content',
                    pixelWidth: 176,
                    render: (order) =>
                      `${order.shipFromWarehouseName || '待定仓库'} → ${order.shipToLocationName || order.destinationCity || '—'}`,
                  },
                  {
                    key: 'vehicle',
                    title: '车牌',
                    width: 'content',
                    pixelWidth: 108,
                    render: (order) => order.vehicleNumber || '待排车',
                  },
                  {
                    key: 'orderedQty',
                    title: '订单量',
                    width: 'quantity',
                    pixelWidth: 104,
                    numeric: true,
                    render: (order) => `${order.allocatedOrderedBoxQty} ${order.packageUnit}`,
                  },
                  {
                    key: 'pickupQty',
                    title: '提货量',
                    width: 'quantity',
                    pixelWidth: 104,
                    numeric: true,
                    render: (order) =>
                      order.allocatedPickupBoxQty != null ? `${order.allocatedPickupBoxQty} ${order.packageUnit}` : '—',
                  },
                  {
                    key: 'receivedQty',
                    title: '实收量',
                    width: 'quantity',
                    pixelWidth: 104,
                    numeric: true,
                    render: (order) =>
                      order.allocatedReceivedBoxQty != null ? `${order.allocatedReceivedBoxQty} ${order.packageUnit}` : '—',
                  },
                  {
                    key: 'actions',
                    title: '操作',
                    width: 'actions',
                    pixelWidth: 156,
                    align: 'right',
                    resizable: false,
                    render: (order) => (
                      <TableActions>
                        <TextAction
                          icon={<Truck size={13} aria-hidden="true" />}
                          onClick={() => onOpenDispatchBatch(order.dispatchBatchId)}
                        >
                          {order.pickupStatus === 'pending_pickup' ? '排车制单' : '提货与实收'}
                        </TextAction>
                        <TextAction
                          danger
                          onClick={() => void handleCancelBatch(order.dispatchBatchId, order.batchCode)}
                        >
                          作废
                        </TextAction>
                      </TableActions>
                    ),
                  },
                ] satisfies DataTableColumn<PactaContractOrderItem>[]}
              />
            ) : null}
          </Drawer>
        )
      })()}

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
