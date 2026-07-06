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
import { canAccessView, hasStokaPermission } from '../navigation'
import { optionalRows, requestErrorMessage, rows } from '../api/client'

export function useAppData({ user, activeView }: { user: User; activeView: string }) {
  const [data, setData] = useState<AppData>(emptyData)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')

  async function reload(options: { signal?: AbortSignal } = {}) {
    const requestInit = options.signal ? { signal: options.signal } : undefined
    setLoadError('')
    const readsBroadWorkbench = ['coverage_board', 'warehouse_inventory', 'full_matrix', 'sku_trend']
      .some((viewId) => canAccessView(viewId, user))
    const readsCustomerOperations =
      canAccessView('demands', user) ||
      canAccessView('outbound_registration', user) ||
      canAccessView('customer_workbench', user)
    const readsInventory = canAccessView('inventory', user) || readsBroadWorkbench
    const readsShipments = canAccessView('shipments', user) || readsBroadWorkbench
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
      rows<Product>('/api/products', requestInit),
      readsBroadWorkbench || readsCustomerOperations ? rows<Customer>('/api/customers', requestInit) : Promise.resolve([]),
      rows<WarehouseRow>('/api/warehouses', requestInit),
      readsCustomerOperations ? rows<Binding>('/api/product-customer-bindings', requestInit) : Promise.resolve([]),
      rows<ParameterRow>('/api/parameters', requestInit),
      readsCustomerOperations ? rows<CustomerPlanSplitTemplateRow>('/api/customer-plan-split-templates', requestInit) : Promise.resolve([]),
      readsCustomerOperations ? rows<CustomerPlanRow>('/api/customer-plans', requestInit) : Promise.resolve([]),
      readsCustomerOperations ? rows<ActualPickupRow>('/api/customer-orders', requestInit) : Promise.resolve([]),
      readsInventory ? rows<InventoryRow>('/api/inventories', requestInit) : Promise.resolve([]),
      readsShipments ? rows<ShipmentRow>('/api/shipments', requestInit) : Promise.resolve([]),
      hasStokaPermission(user, 'system.backups.manage') ? optionalRows<BackupRow>('/api/backups', requestInit) : Promise.resolve([]),
      canAccessView('logs', user)
        ? activeView === 'logs'
          ? rows<OperationLogRow>('/api/operation-logs', requestInit)
          : optionalRows<OperationLogRow>('/api/operation-logs', requestInit)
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

  useEffect(() => {
    const controller = new AbortController()
    reload({ signal: controller.signal })
      .catch((error) => {
        if (!controller.signal.aborted) {
          setLoadError(requestErrorMessage(error, '数据加载失败'))
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) {
          setLoading(false)
        }
      })
    return () => controller.abort()
    // Initial bootstrap only; reload captures the current authenticated user and active view.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return { data, loading, loadError, reload }
}
