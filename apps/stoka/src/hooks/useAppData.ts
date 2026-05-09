import { useEffect, useState } from 'react'
import {
  AppData,
  BackupRow,
  Binding,
  Customer,
  ActualPickupRow,
  CustomerPlanRow,
  CustomerPlanSplitTemplateRow,
  emptyData,
  InventoryRow,
  OperationLogRow,
  ParameterRow,
  Product,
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
      warehouses,
      bindings,
      parameters,
      planSplitTemplates,
      customerPlans,
      actualPickups,
      inventories,
      shipments,
      backups,
      logs,
    ] = await Promise.all([
      rows<Product>('/api/products'),
      rows<Customer>('/api/customers'),
      rows<WarehouseRow>('/api/warehouses'),
      rows<Binding>('/api/product-customer-bindings'),
      rows<ParameterRow>('/api/parameters'),
      rows<CustomerPlanSplitTemplateRow>('/api/customer-plan-split-templates'),
      rows<CustomerPlanRow>('/api/customer-plans'),
      rows<ActualPickupRow>('/api/customer-orders'),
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
      warehouses,
      bindings,
      parameters,
      planSplitTemplates,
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
