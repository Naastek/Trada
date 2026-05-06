import { useEffect, useState } from 'react'
import {
  AllocationRow,
  AlertRow,
  AppData,
  BackupRow,
  Binding,
  Customer,
  CustomerDc,
  ActualPickupRow,
  CustomerPlanRow,
  emptyData,
  InventoryRow,
  OperationLogRow,
  ParameterRow,
  Product,
  QuotaRow,
  ResultRow,
  RouteRow,
  ShipmentRow,
  ShortageRow,
  User,
  WarehouseRow,
} from '../types'
import { canAccessView } from '../navigation'
import { optionalRows, requestErrorMessage, requestJson, rows } from '../api/client'
import { ResultFilters } from '../pages/analytics/ResultPage'

export function useAppData({ user, activeView }: { user: User; activeView: string }) {
  const [data, setData] = useState<AppData>(emptyData)
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')

  async function reload(filters?: ResultFilters) {
    setLoadError('')
    const params = new URLSearchParams()
    if (filters?.date) params.set('date', filters.date)
    if (filters?.customerId) params.set('customerId', filters.customerId)
    if (filters?.dcId) params.set('dcId', filters.dcId)
    if (filters?.productId) params.set('productId', filters.productId)
    const resultUrl = params.toString() ? `/api/calculation/result?${params}` : '/api/calculation/result'
    const [
      products,
      customers,
      dcs,
      warehouses,
      bindings,
      routes,
      parameters,
      customerPlans,
      actualPickups,
      inventories,
      shipments,
      allocations,
      shortages,
      alerts,
      quotas,
      results,
      backups,
      logs,
    ] = await Promise.all([
      rows<Product>('/api/products'),
      rows<Customer>('/api/customers'),
      rows<CustomerDc>('/api/customer-dcs'),
      rows<WarehouseRow>('/api/warehouses'),
      rows<Binding>('/api/product-customer-bindings'),
      rows<RouteRow>('/api/customer-dc-warehouse-routes'),
      rows<ParameterRow>('/api/parameters'),
      rows<CustomerPlanRow>('/api/customer-plans'),
      rows<ActualPickupRow>('/api/actual-pickups'),
      rows<InventoryRow>('/api/inventories'),
      rows<ShipmentRow>('/api/shipments'),
      rows<AllocationRow>('/api/allocations'),
      rows<ShortageRow>('/api/shortages'),
      rows<AlertRow>('/api/alerts'),
      rows<QuotaRow>('/api/quotas'),
      rows<ResultRow>(resultUrl),
      user.role === 'admin' ? optionalRows<BackupRow>('/api/backups') : Promise.resolve([]),
      canAccessView('logs', user.role)
        ? activeView === 'logs'
          ? rows<OperationLogRow>('/api/operation-logs')
          : optionalRows<OperationLogRow>('/api/operation-logs')
        : Promise.resolve([]),
    ])
    setData({
      products,
      customers,
      dcs,
      warehouses,
      bindings,
      routes,
      parameters,
      demands: [],
      effectiveDemands: [],
      customerPlans,
      actualPickups,
      inventories,
      shipments,
      allocations,
      shortages,
      alerts,
      quotas,
      results,
      backups,
      logs,
    })
  }

  async function recalculate(filters?: ResultFilters) {
    setBusy(true)
    try {
      await requestJson('/api/calculation/run', { method: 'POST', body: JSON.stringify({}) })
      await reload(filters)
    } finally {
      setBusy(false)
    }
  }

  useEffect(() => {
    reload()
      .catch((error) => setLoadError(requestErrorMessage(error, '数据加载失败')))
      .finally(() => setLoading(false))
    // Initial bootstrap only; reload captures the current authenticated user and active view.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return { data, busy, loading, loadError, reload, recalculate }
}
