import { useEffect, useState } from 'react'
import {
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
  RouteRow,
  ShipmentRow,
  User,
  WarehouseRow,
} from '../types'
import { canAccessView } from '../navigation'
import { optionalRows, requestErrorMessage, requestJson, rows } from '../api/client'

export function useAppData({ user, activeView }: { user: User; activeView: string }) {
  const [data, setData] = useState<AppData>(emptyData)
  const [busy, setBusy] = useState(false)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')

  async function reload() {
    setLoadError('')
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
      customerPlans,
      actualPickups,
      inventories,
      shipments,
      backups,
      logs,
    })
  }

  async function recalculate() {
    setBusy(true)
    try {
      await requestJson('/api/calculation/run', { method: 'POST', body: JSON.stringify({}) })
      await reload()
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
