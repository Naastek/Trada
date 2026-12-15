import { useEffect, useMemo, useState } from 'react'
import {
  Check,
  ChevronDown,
  ChevronRight,
  ClipboardCheck,
  Clock,
  Download,
  ExternalLink,
  FileText,
  PackageCheck,
  ReceiptText,
  RotateCcw,
  Save,
  Truck,
} from 'lucide-react'
import { TRADA_DEPLOY_BASE_PATHS } from '@trada/shared/runtimeTopology'
import { DynamicSummary } from '@trada/ui/dynamicSummary'
import { DateInput } from '@trada/ui/form'
import { LoadingState, ErrorState, MicroStatus } from '@trada/ui/states'
import type {
  AppData,
  CustomerOrderContractSummaryRow,
  CustomerOrderOverviewRow,
  CustomerOrdersOverviewResponse,
  User,
} from '../../types'
import { putJson, requestErrorMessage, requestJson, STOKA_DATA_CHANGED_EVENT } from '../../api/client'
import {
  Button,
  ChoiceSelectControl,
  CustomerContextBar,
  DataTable,
  Message,
  Page,
  PageActions,
  Panel,
  SearchField,
  Stack,
  TableFilterSelect,
  type DataTableColumn,
} from '../../components/Primitives'
import {
  ALL_CUSTOMERS_VALUE,
  DEFAULT_CUSTOMERS_VALUE,
  demandOrderStateUpdates,
  readDemandOrderCustomerId,
  replaceDemandOrderSearchParams,
} from '../../demandOrderQuery'
import {
  availableDefaultCustomerIds,
  isAllCustomersScope,
  orderedWorkspaceCustomers,
  resolveWorkspaceCustomerId,
} from '../../demandOrderWorkspace'
import { activeWarehouses, displayDate, planningCustomers, todayLocalDate, ton, tonWithUnit } from '../../utils/format'
import './customerOrders.css'

type DefaultCustomerPreference = Pick<
  User,
  'defaultCustomerId' | 'defaultAllCustomers' | 'defaultCustomerIds' | 'defaultManagedCustomerIds' | 'defaultManagedCustomers'
>

function currentMonthRange(today: string): { startDate: string; endDate: string } {
  const month = today.slice(0, 7)
  const startDate = `${month}-01`
  const end = new Date(`${startDate}T00:00:00Z`)
  end.setUTCMonth(end.getUTCMonth() + 1, 0)
  return { startDate, endDate: end.toISOString().slice(0, 10) }
}

function csvCell(value: string) {
  const safeValue = /^[\s]*[=+@-]|^[\t\r\n]/.test(value) ? `'${value}` : value
  return `"${safeValue.replaceAll('"', '""')}"`
}

function fulfillmentStateKey(order: CustomerOrderOverviewRow): string {
  if (order.pickupStatus === 'pending_pickup') return 'pending_pickup'
  if (order.receiptStatus === 'pending_receipt') return 'in_transit'
  if (order.receiptStatus === 'rejected') return 'rejected'
  if (order.receiptStatus === 'partial_receipt') return 'partial_receipt'
  if (order.receiptStatus === 'partial_return') return 'partial_return'
  if (order.receiptStatus === 'received_with_variance') {
    return order.receivedBoxQty === 0 ? 'rejected' : 'partial_return'
  }
  return 'received'
}

function fulfillmentStateLabel(key: string): string {
  switch (key) {
    case 'pending_pickup':
      return '待排车'
    case 'in_transit':
      return '在途待收'
    case 'partial_receipt':
      return '部分签收'
    case 'partial_return':
      return '部分退货'
    case 'rejected':
      return '整单拒收'
    case 'received':
      return '足额实收'
    default:
      return key
  }
}

function contractNumbersLabel(order: CustomerOrderOverviewRow): string {
  const confirmed = order.saleContracts.filter((c) => c.allocationStatus !== 'cancelled')
  if (!confirmed.length) return '待归属'
  return confirmed.map((c) => c.contractTitle || c.contractCode).join(' / ')
}

function formatQtyPair(boxes: number, qtyTon: string, unit: string): string {
  return `${boxes.toLocaleString('zh-CN')} ${unit} · ${tonWithUnit(qtyTon)}`
}

function downloadOrderDetailsCsv(rows: CustomerOrderOverviewRow[], startDate: string, endDate: string) {
  const headings = [
    '到货日期',
    '出库日期',
    '单号',
    '客户',
    '归属销售合同',
    'SKU',
    '规格',
    '发货大仓',
    '送达地',
    '出库箱数',
    '出库吨数',
    '实收箱数',
    '实收吨数',
    '履约状态',
  ]
  const body = rows
    .map((row) =>
      [
        row.arrivalDate ? displayDate(row.arrivalDate) : '待填写',
        row.warehouseDeductionDate ? displayDate(row.warehouseDeductionDate) : '—',
        row.batchCode || row.id,
        row.customerName,
        contractNumbersLabel(row),
        row.productName,
        row.productSpec || '—',
        row.warehouseName,
        [row.destinationCity, row.shipToLocationName].filter(Boolean).join(' · ') || '—',
        String(row.outboundBoxQty),
        ton(row.outboundQtyTon),
        row.receivedBoxQty == null ? '—' : String(row.receivedBoxQty),
        row.receivedQtyTon == null ? '—' : ton(row.receivedQtyTon),
        fulfillmentStateLabel(fulfillmentStateKey(row)),
      ]
        .map(csvCell)
        .join(','),
    )
    .join('\n')
  const blob = new Blob([`\ufeff${headings.map(csvCell).join(',')}\n${body}`], { type: 'text/csv;charset=utf-8' })
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = `stoka-customer-orders-${startDate}_${endDate}.csv`
  link.click()
  URL.revokeObjectURL(url)
}

export function CustomerOrdersPage({
  data,
  user,
  onUserPreferencesChange,
}: {
  data: AppData
  user?: User
  onUserPreferencesChange?: (preferences: DefaultCustomerPreference) => void
}) {
  const today = todayLocalDate()
  const defaultRange = useMemo(() => currentMonthRange(today), [today])
  const [startDate, setStartDate] = useState(defaultRange.startDate)
  const [endDate, setEndDate] = useState(defaultRange.endDate)
  const [warehouseId, setWarehouseId] = useState('')

  const customerOptions = useMemo(() => orderedWorkspaceCustomers(planningCustomers(data), user), [data, user])
  const warehouseOptions = useMemo(() => activeWarehouses(data), [data])
  const [customerId, setCustomerId] = useState(() =>
    resolveWorkspaceCustomerId(customerOptions, user, readDemandOrderCustomerId()),
  )
  const [savedDefault, setSavedDefault] = useState<DefaultCustomerPreference>(() => ({
    defaultCustomerId: user?.defaultCustomerId,
    defaultAllCustomers: user?.defaultAllCustomers,
    defaultCustomerIds: user?.defaultCustomerIds,
  }))
  const [savingDefaultCustomer, setSavingDefaultCustomer] = useState(false)
  const [message, setMessage] = useState('')

  useEffect(() => {
    setSavedDefault({
      defaultCustomerId: user?.defaultCustomerId,
      defaultAllCustomers: user?.defaultAllCustomers,
      defaultCustomerIds: user?.defaultCustomerIds,
    })
  }, [user?.id, user?.defaultCustomerId, user?.defaultAllCustomers, user?.defaultCustomerIds])

  useEffect(() => {
    const nextCustomerId = resolveWorkspaceCustomerId(customerOptions, user, readDemandOrderCustomerId() ?? customerId)
    if (nextCustomerId !== customerId) setCustomerId(nextCustomerId)
  }, [customerId, customerOptions, user])

  useEffect(() => {
    replaceDemandOrderSearchParams(demandOrderStateUpdates({ customerId: customerId || null }))
  }, [customerId])

  const savedDefaultIds = availableDefaultCustomerIds(customerOptions, savedDefault)
  const savedDefaultCustomerId = savedDefault.defaultAllCustomers
    ? ALL_CUSTOMERS_VALUE
    : savedDefaultIds.length > 1
      ? DEFAULT_CUSTOMERS_VALUE
      : savedDefaultIds[0] ?? savedDefault.defaultCustomerId
  const isDefaultCustomer = Boolean(customerId && customerId === savedDefaultCustomerId)
  const selectedCustomer = customerOptions.find((row) => row.id === customerId)
  const isDefaultGroup = customerId === DEFAULT_CUSTOMERS_VALUE

  const [overview, setOverview] = useState<CustomerOrdersOverviewResponse | null>(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  const [reloadTick, setReloadTick] = useState(0)

  const [summaryQuery, setSummaryQuery] = useState('')
  const [summaryProductIds, setSummaryProductIds] = useState<string[]>([])
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(() => new Set())

  const [detailQuery, setDetailQuery] = useState('')
  const [detailProductIds, setDetailProductIds] = useState<string[]>([])
  const [detailWarehouseIds, setDetailWarehouseIds] = useState<string[]>([])
  const [detailStatuses, setDetailStatuses] = useState<string[]>([])

  useEffect(() => {
    const handleChanged = () => setReloadTick((n) => n + 1)
    window.addEventListener(STOKA_DATA_CHANGED_EVENT, handleChanged)
    return () => window.removeEventListener(STOKA_DATA_CHANGED_EVENT, handleChanged)
  }, [])

  useEffect(() => {
    const controller = new AbortController()
    const params = new URLSearchParams({ startDate, endDate })
    if (customerId && !isAllCustomersScope(customerId) && !isDefaultGroup) {
      params.set('customerId', customerId)
    } else if (isDefaultGroup && savedDefaultIds.length > 0) {
      for (const id of savedDefaultIds) params.append('customerIds', id)
    }
    if (warehouseId) params.set('warehouseId', warehouseId)

    setLoading(true)
    setLoadError('')
    requestJson<CustomerOrdersOverviewResponse>(`/api/customer-orders/overview?${params.toString()}`, {
      signal: controller.signal,
    })
      .then((res) => {
        if (!controller.signal.aborted) {
          setOverview(res)
          setLoadError('')
        }
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          setLoadError(requestErrorMessage(error, '读取客户订单与合同进度失败'))
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false)
      })
    return () => controller.abort()
  }, [customerId, endDate, isDefaultGroup, reloadTick, savedDefaultIds.join(','), startDate, warehouseId])

  function selectCustomer(nextCustomerId: string) {
    setCustomerId(nextCustomerId)
    replaceDemandOrderSearchParams(demandOrderStateUpdates({ customerId: nextCustomerId || null }))
  }

  async function saveDefaultCustomer() {
    if (!customerId || isDefaultCustomer || isDefaultGroup || savingDefaultCustomer) return
    setMessage('')
    setSavingDefaultCustomer(true)
    try {
      const preferences = await putJson<DefaultCustomerPreference>('/api/user-preferences/default-customer', {
        customerId: isAllCustomersScope(customerId) ? null : customerId,
      })
      setSavedDefault(preferences)
      onUserPreferencesChange?.(preferences)
      setMessage('默认客户已更新')
    } catch (error) {
      setMessage(requestErrorMessage(error, '默认客户保存失败'))
    } finally {
      setSavingDefaultCustomer(false)
    }
  }

  function toggleExpanded(key: string) {
    setExpandedKeys((prev) => {
      const next = new Set(prev)
      if (next.has(key)) next.delete(key)
      else next.add(key)
      return next
    })
  }

  function resetFilters() {
    setStartDate(defaultRange.startDate)
    setEndDate(defaultRange.endDate)
    setWarehouseId('')
    setSummaryQuery('')
    setSummaryProductIds([])
    setDetailQuery('')
    setDetailProductIds([])
    setDetailWarehouseIds([])
    setDetailStatuses([])
  }

  const summaryRows = overview?.contractProgressRows ?? []
  const summaryProductOptions = useMemo(
    () =>
      [...new Map(summaryRows.map((row) => [row.productId, row.productName])).entries()].map(([value, label]) => ({
        value,
        label,
      })),
    [summaryRows],
  )
  const visibleSummaryRows = useMemo(() => {
    const keyword = summaryQuery.trim().toLocaleLowerCase('zh-CN')
    return summaryRows.filter((row) => {
      if (summaryProductIds.length > 0 && !summaryProductIds.includes(row.productId)) return false
      if (!keyword) return true
      const contractText = row.contracts.map((c) => `${c.contractCode} ${c.title ?? ''}`).join(' ')
      return [row.customerName, row.productName, row.productSpec, contractText]
        .join(' ')
        .toLocaleLowerCase('zh-CN')
        .includes(keyword)
    })
  }, [summaryProductIds, summaryQuery, summaryRows])

  const detailRows = overview?.orders ?? []
  const detailProductOptions = useMemo(
    () =>
      [...new Map(detailRows.map((row) => [row.productId, row.productName])).entries()].map(([value, label]) => ({
        value,
        label,
      })),
    [detailRows],
  )
  const detailWarehouseOptions = useMemo(
    () =>
      [...new Map(detailRows.map((row) => [row.warehouseId, row.warehouseName])).entries()].map(([value, label]) => ({
        value,
        label,
      })),
    [detailRows],
  )
  const detailStatusOptions = useMemo(
    () =>
      (['pending_pickup', 'in_transit', 'received', 'received_with_variance'] as const).map((value) => ({
        value,
        label: fulfillmentStateLabel(value),
      })),
    [],
  )
  const visibleDetailRows = useMemo(() => {
    const keyword = detailQuery.trim().toLocaleLowerCase('zh-CN')
    return detailRows.filter((row) => {
      if (detailProductIds.length > 0 && !detailProductIds.includes(row.productId)) return false
      if (detailWarehouseIds.length > 0 && !detailWarehouseIds.includes(row.warehouseId)) return false
      if (detailStatuses.length > 0 && !detailStatuses.includes(fulfillmentStateKey(row))) return false
      if (!keyword) return true
      return [
        row.batchCode ?? row.id,
        row.customerName,
        row.productName,
        row.warehouseName,
        row.destinationCity ?? '',
        row.shipToLocationName ?? '',
        contractNumbersLabel(row),
      ]
        .join(' ')
        .toLocaleLowerCase('zh-CN')
        .includes(keyword)
    })
  }, [detailProductIds, detailQuery, detailRows, detailStatuses, detailWarehouseIds])

  const summaryColumns: Array<DataTableColumn<Record<string, unknown>>> = [
    {
      key: 'customerName',
      title: '客户',
      width: 'identity',
      render: (raw) => (raw as CustomerOrderContractSummaryRow).customerName,
    },
    {
      key: 'productName',
      title: 'SKU',
      width: 'identity',
      filterActive: summaryProductIds.length > 0,
      filterControl: (
        <TableFilterSelect
          label="筛选 SKU"
          value={summaryProductIds}
          onChange={setSummaryProductIds}
          options={summaryProductOptions}
          allLabel="全部 SKU"
          allowMultiSelect
        />
      ),
      render: (raw) => {
        const row = raw as CustomerOrderContractSummaryRow
        return (
          <div className="co-cell-stack">
            <span>{row.productName}</span>
            {row.productSpec ? <small className="muted">{row.productSpec}</small> : null}
          </div>
        )
      },
    },
    {
      key: 'agreedQtyTon',
      title: '关联有效合同量',
      width: 'content',
      render: (raw) => {
        const row = raw as CustomerOrderContractSummaryRow
        const expanded = expandedKeys.has(row.key)
        const hasContracts = row.contracts.length > 0
        return (
          <div className="co-contract-cell">
            {hasContracts ? (
              <button
                type="button"
                className="co-expand-btn"
                aria-expanded={expanded}
                aria-label={
                  expanded
                    ? `收起 ${row.customerName} ${row.productName} 合同明细`
                    : `展开 ${row.customerName} ${row.productName} 合同明细`
                }
                onClick={() => toggleExpanded(row.key)}
              >
                {expanded ? <ChevronDown size={15} /> : <ChevronRight size={15} />}
              </button>
            ) : null}
            <div className="co-cell-stack">
              {row.agreedQtyTon !== null ? (
                <span>{tonWithUnit(row.agreedQtyTon)}</span>
              ) : row.hasFrameworkContract ? (
                <MicroStatus tone="info">框架协议</MicroStatus>
              ) : (
                <span className="muted">无关联定量合同</span>
              )}
              {row.contractRemainingTon !== null ? (
                <small className={Number(row.contractRemainingTon) < 0 ? 'co-over-dispatched' : 'muted'}>
                  {Number(row.contractRemainingTon) < 0
                    ? `超发 ${tonWithUnit(Math.abs(Number(row.contractRemainingTon)))}`
                    : `剩余可用 ${tonWithUnit(row.contractRemainingTon)}`}
                </small>
              ) : row.contractCount > 0 ? (
                <small className="muted">{row.contractCount} 份合同</small>
              ) : null}
            </div>
          </div>
        )
      },
    },
    {
      key: 'periodOrdered',
      title: '期间订单总量',
      width: 'quantity',
      numeric: true,
      render: (raw) => {
        const row = raw as CustomerOrderContractSummaryRow
        return formatQtyPair(row.periodOrderedBoxQty, row.periodOrderedTon, row.packageUnit)
      },
    },
    {
      key: 'periodPendingPickup',
      title: '未提货订单',
      width: 'quantity',
      numeric: true,
      render: (raw) => {
        const row = raw as CustomerOrderContractSummaryRow
        return row.periodPendingPickupBoxQty > 0
          ? formatQtyPair(row.periodPendingPickupBoxQty, row.periodPendingPickupTon, row.packageUnit)
          : '—'
      },
    },
    {
      key: 'periodInTransit',
      title: '已提货在途',
      width: 'quantity',
      numeric: true,
      render: (raw) => {
        const row = raw as CustomerOrderContractSummaryRow
        return row.periodPickedUpInTransitBoxQty > 0
          ? formatQtyPair(row.periodPickedUpInTransitBoxQty, row.periodPickedUpInTransitTon, row.packageUnit)
          : '—'
      },
    },
    {
      key: 'periodReceived',
      title: '期间已实收',
      width: 'quantity',
      numeric: true,
      render: (raw) => {
        const row = raw as CustomerOrderContractSummaryRow
        if (row.periodReceivedBoxQty <= 0) return '—'
        return (
          <div className="co-cell-stack">
            <span>{formatQtyPair(row.periodReceivedBoxQty, row.periodReceivedTon, row.packageUnit)}</span>
            {row.periodVarianceBoxQty > 0 ? (
              <small className="co-variance">含途损 {row.periodVarianceBoxQty} {row.packageUnit}</small>
            ) : null}
          </div>
        )
      },
    },
    {
      key: 'periodPlan',
      title: '同期计划量',
      width: 'quantity',
      numeric: true,
      render: (raw) => {
        const row = raw as CustomerOrderContractSummaryRow
        return Number(row.periodPlanTon) > 0 ? tonWithUnit(row.periodPlanTon) : '—'
      },
    },
    {
      key: 'planFulfillmentPct',
      title: '计划落实进度',
      width: 'content',
      render: (raw) => {
        const row = raw as CustomerOrderContractSummaryRow
        if (row.planFulfillmentPct === null) return <span className="muted">无计划基数</span>
        return (
          <div className="co-progress">
            <div className="co-progress__bar">
              <span
                className="co-progress__fill"
                style={{ width: `${Math.min(100, row.planFulfillmentPct)}%` }}
              />
            </div>
            <span className="co-progress__label">{row.planFulfillmentPct}%</span>
          </div>
        )
      },
    },
  ]

  const expandedSummaryRows = useMemo(
    () => visibleSummaryRows.filter((row) => expandedKeys.has(row.key) && row.contracts.length > 0),
    [expandedKeys, visibleSummaryRows],
  )

  const contractSubColumns: Array<DataTableColumn<Record<string, unknown>>> = [
    {
      key: 'contractCode',
      title: '合同名称',
      width: 'identity',
      render: (raw) => {
        const c = raw as CustomerOrderContractSummaryRow['contracts'][number]
        return (
          <div className="co-cell-stack">
            <span className="co-mono">{c.title || c.contractCode}</span>
            <small className="muted">{c.contractCode}</small>
          </div>
        )
      },
    },
    {
      key: 'validity',
      title: '有效期',
      width: 'date',
      render: (raw) => {
        const c = raw as CustomerOrderContractSummaryRow['contracts'][number]
        return c.effectiveDate || c.expiryDate
          ? `${c.effectiveDate ? displayDate(c.effectiveDate) : '—'} ~ ${c.expiryDate ? displayDate(c.expiryDate) : '长期'}`
          : '—'
      },
    },
    {
      key: 'agreed',
      title: '合同约定总量',
      width: 'quantity',
      numeric: true,
      render: (raw) => {
        const c = raw as CustomerOrderContractSummaryRow['contracts'][number]
        return c.isFrameworkUnlimited ? '框架不限量' : c.agreedQtyTon != null ? tonWithUnit(c.agreedQtyTon) : '—'
      },
    },
    {
      key: 'pending',
      title: '整单累计未提货',
      width: 'quantity',
      numeric: true,
      render: (raw) => tonWithUnit((raw as CustomerOrderContractSummaryRow['contracts'][number]).cumulativeOrderedPendingPickupTon),
    },
    {
      key: 'pickedUp',
      title: '整单累计已提货',
      width: 'quantity',
      numeric: true,
      render: (raw) => tonWithUnit((raw as CustomerOrderContractSummaryRow['contracts'][number]).cumulativeActualPickedUpTon),
    },
    {
      key: 'received',
      title: '整单累计已实收',
      width: 'quantity',
      numeric: true,
      render: (raw) => tonWithUnit((raw as CustomerOrderContractSummaryRow['contracts'][number]).cumulativeReceivedTon),
    },
    {
      key: 'remaining',
      title: '合同剩余可用',
      width: 'quantity',
      numeric: true,
      render: (raw) => {
        const c = raw as CustomerOrderContractSummaryRow['contracts'][number]
        if (c.isFrameworkUnlimited) return '框架不限量'
        if (c.remainingAvailableTon == null) return '—'
        const num = Number(c.remainingAvailableTon)
        return num < 0
          ? <span className="co-over-dispatched">超发 {tonWithUnit(Math.abs(num))}</span>
          : tonWithUnit(c.remainingAvailableTon)
      },
    },
    {
      key: 'periodOrdered',
      title: '所选期间拿货',
      width: 'quantity',
      numeric: true,
      render: (raw) => tonWithUnit((raw as CustomerOrderContractSummaryRow['contracts'][number]).periodOrderedTon),
    },
  ]

  const detailColumns: Array<DataTableColumn<Record<string, unknown>>> = [
    {
      key: 'arrivalDate',
      title: '到货日期',
      width: 'date',
      render: (raw) => {
        const row = raw as CustomerOrderOverviewRow
        return row.arrivalDate ? displayDate(row.arrivalDate) : '待填写'
      },
    },
    {
      key: 'warehouseDeductionDate',
      title: '出库日期',
      width: 'date',
      render: (raw) => {
        const row = raw as CustomerOrderOverviewRow
        return row.warehouseDeductionDate ? displayDate(row.warehouseDeductionDate) : '—'
      },
    },
    {
      key: 'batchCode',
      title: '单号',
      width: 'identity',
      render: (raw) => {
        const row = raw as CustomerOrderOverviewRow
        return <span className="co-mono">{row.batchCode || row.id}</span>
      },
    },
    {
      key: 'customerName',
      title: '客户',
      width: 'identity',
      render: (raw) => (raw as CustomerOrderOverviewRow).customerName,
    },
    {
      key: 'saleContracts',
      title: '归属销售合同',
      width: 'identity',
      render: (raw) => {
        const row = raw as CustomerOrderOverviewRow
        const label = contractNumbersLabel(row)
        return label === '待归属' ? <MicroStatus tone="warning">待归属</MicroStatus> : <span className="co-mono">{label}</span>
      },
    },
    {
      key: 'productName',
      title: 'SKU',
      width: 'identity',
      filterActive: detailProductIds.length > 0,
      filterControl: (
        <TableFilterSelect
          label="筛选 SKU"
          value={detailProductIds}
          onChange={setDetailProductIds}
          options={detailProductOptions}
          allLabel="全部 SKU"
          allowMultiSelect
        />
      ),
      render: (raw) => {
        const row = raw as CustomerOrderOverviewRow
        return (
          <div className="co-cell-stack">
            <span>{row.productName}</span>
            {row.productSpec ? <small className="muted">{row.productSpec}</small> : null}
          </div>
        )
      },
    },
    {
      key: 'warehouseName',
      title: '发货大仓',
      width: 'identity',
      filterActive: detailWarehouseIds.length > 0,
      filterControl: (
        <TableFilterSelect
          label="筛选发货大仓"
          value={detailWarehouseIds}
          onChange={setDetailWarehouseIds}
          options={detailWarehouseOptions}
          allLabel="全部发货大仓"
          allowMultiSelect
        />
      ),
      render: (raw) => (raw as CustomerOrderOverviewRow).warehouseName,
    },
    {
      key: 'destination',
      title: '送达地',
      width: 'identity',
      render: (raw) => {
        const row = raw as CustomerOrderOverviewRow
        return [row.destinationCity, row.shipToLocationName].filter(Boolean).join(' · ') || '—'
      },
    },
    {
      key: 'outboundQty',
      title: '出库 / 订单量',
      width: 'quantity',
      numeric: true,
      render: (raw) => {
        const row = raw as CustomerOrderOverviewRow
        return formatQtyPair(row.outboundBoxQty, row.outboundQtyTon, row.packageUnit)
      },
    },
    {
      key: 'receiptStatus',
      title: '实收 / 状态',
      width: 'status',
      filterActive: detailStatuses.length > 0,
      filterControl: (
        <TableFilterSelect
          label="筛选履约状态"
          value={detailStatuses}
          onChange={setDetailStatuses}
          options={detailStatusOptions}
          allLabel="全部状态"
          allowMultiSelect
        />
      ),
      render: (raw) => {
        const row = raw as CustomerOrderOverviewRow
        const state = fulfillmentStateKey(row)
        if (state === 'pending_pickup') {
          return <MicroStatus tone="neutral">待排车</MicroStatus>
        }
        if (state === 'in_transit') {
          return <MicroStatus tone="info">在途待收</MicroStatus>
        }
        return (
          <div className="co-cell-stack">
            <MicroStatus
              tone={
                state === 'rejected'
                  ? 'danger'
                  : state === 'partial_receipt' || state === 'partial_return'
                    ? 'warning'
                    : 'ok'
              }
            >
              {fulfillmentStateLabel(state)}
            </MicroStatus>
            {row.receivedBoxQty != null && row.receivedQtyTon != null ? (
              <small className="muted">{formatQtyPair(row.receivedBoxQty, row.receivedQtyTon, row.packageUnit)}</small>
            ) : null}
          </div>
        )
      },
    },
    {
      key: 'coverage',
      title: '近两周覆盖',
      width: 'status',
      render: (raw) => {
        const row = raw as CustomerOrderOverviewRow
        if (!row.coverageKnown) return <span className="muted">—</span>
        if (row.hasCoverageRisk && row.coverageShortageQtyTon) {
          return <MicroStatus tone="danger" blocker>缺口 {tonWithUnit(row.coverageShortageQtyTon)}</MicroStatus>
        }
        return <MicroStatus tone="ok">可覆盖</MicroStatus>
      },
    },
  ]

  const summary = overview?.summary
  const summaryItems = summary
    ? [
        {
          id: 'contract-agreed',
          label: '关联有效合同量',
          value:
            summary.totalContractAgreedTon !== null ? (
              <>
                {ton(summary.totalContractAgreedTon)}
                <small className="plan-metric-unit">吨</small>
              </>
            ) : summary.frameworkContractCount > 0 ? (
              '框架协议'
            ) : (
              '—'
            ),
          description:
            summary.contractCount > 0
              ? `${summary.contractCount} 份关联销售合同${summary.frameworkContractCount > 0 ? `（含 ${summary.frameworkContractCount} 份框架）` : ''}`
              : '期间暂无关联销售合同',
          icon: <FileText size={14} aria-hidden="true" />,
          severity: 'info' as const,
          active: summary.contractCount > 0,
        },
        {
          id: 'period-ordered',
          label: '期间订单总量',
          value: (
            <>
              {ton(summary.periodOrderedTon)}
              <small className="plan-metric-unit">吨</small>
            </>
          ),
          description: `${summary.orderCount} 笔，共 ${summary.periodOrderedBoxQty.toLocaleString('zh-CN')} 箱`,
          icon: <ReceiptText size={14} aria-hidden="true" />,
          severity: 'attention' as const,
          active: summary.orderCount > 0,
        },
        {
          id: 'period-pending-pickup',
          label: '未提货订单',
          value: (
            <>
              {ton(summary.periodPendingPickupTon)}
              <small className="plan-metric-unit">吨</small>
            </>
          ),
          description: `${summary.periodPendingPickupBoxQty.toLocaleString('zh-CN')} 箱，已冲减当月计划`,
          icon: <Clock size={14} aria-hidden="true" />,
          severity: 'info' as const,
          active: summary.periodPendingPickupBoxQty > 0,
        },
        {
          id: 'period-in-transit',
          label: '已提货在途',
          value: (
            <>
              {ton(summary.periodPickedUpInTransitTon)}
              <small className="plan-metric-unit">吨</small>
            </>
          ),
          description: `${summary.periodPickedUpInTransitBoxQty.toLocaleString('zh-CN')} 箱，待客户实收`,
          icon: <Truck size={14} aria-hidden="true" />,
          severity: 'attention' as const,
          active: summary.periodPickedUpInTransitBoxQty > 0,
        },
        {
          id: 'period-received',
          label: '期间已实收',
          value: (
            <>
              {ton(summary.periodReceivedTon)}
              <small className="plan-metric-unit">吨</small>
            </>
          ),
          description: `${summary.periodReceivedBoxQty.toLocaleString('zh-CN')} 箱`,
          icon: <PackageCheck size={14} aria-hidden="true" />,
          severity: 'normal' as const,
          active: summary.periodReceivedBoxQty > 0,
        },
        {
          id: 'period-plan',
          label: '同期客户计划',
          value: (
            <>
              {ton(summary.periodPlanTon)}
              <small className="plan-metric-unit">吨</small>
            </>
          ),
          description: `${displayDate(startDate)} ~ ${displayDate(endDate)}`,
          icon: <ClipboardCheck size={14} aria-hidden="true" />,
          severity: 'info' as const,
          active: Number(summary.periodPlanTon) > 0,
        },
      ]
    : []

  const warehouseSelectOptions = useMemo(
    () => warehouseOptions.map((w) => ({ value: w.id, label: w.warehouse_name })),
    [warehouseOptions],
  )

  return (
    <div className="plan-order-workspace customer-orders-workspace">
      <div className="plan-workspace-customer-filter">
        <div
          className={
            isDefaultCustomer
              ? 'plan-customer-preference plan-customer-preference--default'
              : 'plan-customer-preference'
          }
        >
          <CustomerContextBar
            currentCustomerName={selectedCustomer?.customer_name ?? ''}
            value={customerId}
            options={[
              { value: ALL_CUSTOMERS_VALUE, label: '全部客户' },
              ...(savedDefaultIds.length > 1 ? [{ value: DEFAULT_CUSTOMERS_VALUE, label: '我的默认客户' }] : []),
              ...customerOptions.map((row) => ({ value: row.id, label: row.customer_name })),
            ].map((option) => ({
              ...option,
              label: option.value === savedDefaultCustomerId ? `${option.label}（默认）` : option.label,
            }))}
            facts={summary ? [{ label: '期间订单', value: `${summary.orderCount} 笔` }] : []}
            onChange={selectCustomer}
            actions={
              <Button
                disabled={!customerId || isDefaultCustomer || savingDefaultCustomer}
                icon={isDefaultCustomer ? <Check size={15} /> : <Save size={15} />}
                onClick={() => void saveDefaultCustomer()}
                loading={savingDefaultCustomer}
              >
                {isDefaultCustomer ? '已是默认客户' : '设为默认客户'}
              </Button>
            }
          />
        </div>
      </div>

      <Page
        title="客户订单"
        action={
          <Button
            variant="primary"
            icon={<ExternalLink size={15} />}
            onClick={() => {
              window.open(`${TRADA_DEPLOY_BASE_PATHS.pacta}?view=orders`, '_blank', 'noopener,noreferrer')
            }}
          >
            去 Pacta 录单
          </Button>
        }
      >
        <Stack>
          <Message value={message} />

          <div className="co-filter-bar" role="region" aria-label="订单时间与大仓筛选">
            <label className="co-date-field">
              <span>起日</span>
              <DateInput
                ariaLabel="开始日期"
                value={startDate}
                onChange={(nextValue) => {
                  if (nextValue && nextValue <= endDate) setStartDate(nextValue)
                }}
              />
            </label>
            <label className="co-date-field">
              <span>止日</span>
              <DateInput
                ariaLabel="结束日期"
                value={endDate}
                onChange={(nextValue) => {
                  if (nextValue && nextValue >= startDate) setEndDate(nextValue)
                }}
              />
            </label>
            <div className="co-warehouse-filter">
              <ChoiceSelectControl
                label="发货大仓"
                ariaLabel="筛选星双耀发货大仓"
                selectedValues={warehouseId ? [warehouseId] : []}
                onSelectedValuesChange={(values) => setWarehouseId(values[0] ?? '')}
                options={warehouseSelectOptions}
                allLabel="全部星双耀大仓"
              />
            </div>
            <Button icon={<RotateCcw size={14} />} onClick={resetFilters}>
              清除筛选
            </Button>
          </div>

          {loadError ? (
            <ErrorState
              title="订单数据读取失败"
              message={loadError}
              action={<Button onClick={() => setReloadTick((n) => n + 1)}>重试</Button>}
            />
          ) : loading && !overview ? (
            <LoadingState variant="page" message="读取合同与订单履约进度中" />
          ) : (
            <>
              {summaryItems.length > 0 ? (
                <DynamicSummary
                  preferenceKey="stoka-customer-orders"
                  title="期间合同与订单概览"
                  items={summaryItems}
                  defaultVisibleCount={6}
                />
              ) : null}

              <Panel
                title="期间合同与订单拿货汇总"
                actions={
                  <PageActions>
                    <SearchField
                      ariaLabel="搜索合同与订单汇总"
                      clearable
                      placeholder="搜索客户 / SKU / 合同号"
                      size="compact"
                      value={summaryQuery}
                      onValueChange={setSummaryQuery}
                    />
                  </PageActions>
                }
              >
                <DataTable
                  tableId="stoka.customer_orders.summary"
                  viewMode="full"
                  resizable
                  ariaLabel="期间合同与订单拿货汇总表"
                  rows={visibleSummaryRows as unknown as Array<Record<string, unknown>>}
                  columns={summaryColumns}
                  emptyTitle="当前筛选时间段内暂无合同或订单拿货记录。"
                />
                {expandedSummaryRows.map((row) => (
                  <div key={row.key} className="co-expanded-contracts">
                    <div className="co-expanded-contracts__header">
                      <strong>{row.customerName} · {row.productName} 关联销售合同</strong>
                      <Button onClick={() => toggleExpanded(row.key)}>收起</Button>
                    </div>
                    <DataTable
                      tableId="stoka.customer_orders.contract_sub"
                      viewMode="compact"
                      ariaLabel={`${row.customerName} ${row.productName} 关联销售合同明细`}
                      rows={row.contracts as unknown as Array<Record<string, unknown>>}
                      columns={contractSubColumns}
                      emptyTitle="暂无关联销售合同。"
                    />
                  </div>
                ))}
              </Panel>

              <Panel
                title="客户订单履约明细"
                actions={
                  <PageActions>
                    <span className="muted" role="status">
                      {visibleDetailRows.length
                        ? `共 ${visibleDetailRows.length} 笔，合计 ${ton(visibleDetailRows.reduce((s, r) => s + Number(r.outboundQtyTon), 0))} 吨`
                        : '共 0 笔'}
                    </span>
                    <SearchField
                      ariaLabel="搜索客户订单履约明细"
                      clearable
                      placeholder="搜索单号 / 合同号 / 客户 / SKU / 发货仓"
                      size="compact"
                      value={detailQuery}
                      onValueChange={setDetailQuery}
                    />
                    <Button
                      icon={<Download size={15} />}
                      disabled={!visibleDetailRows.length}
                      onClick={() => downloadOrderDetailsCsv(visibleDetailRows, startDate, endDate)}
                    >
                      导出 CSV
                    </Button>
                  </PageActions>
                }
              >
                <DataTable
                  tableId="stoka.customer_orders.details"
                  viewMode="full"
                  resizable
                  ariaLabel="客户订单履约明细表"
                  rows={visibleDetailRows as unknown as Array<Record<string, unknown>>}
                  columns={detailColumns}
                  emptyTitle="当前筛选时间段下没有客户订单。"
                />
              </Panel>
            </>
          )}
        </Stack>
      </Page>
    </div>
  )
}
