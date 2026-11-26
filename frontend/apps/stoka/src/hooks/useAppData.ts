import { useEffect, useEffectEvent, useRef, useState } from 'react'
import {
  AppData,
  Binding,
  Customer,
  ActualPickupRow,
  CustomerPlanRow,
  emptyData,
  InventoryRow,
  ParameterRow,
  Product,
  ShipmentRow,
  User,
  WarehouseRow,
} from '../types'
import { canAccessView, canAccessWorkbenchSubview, hasStokaPermission } from '../navigation'
import { requestErrorMessage, requestErrorStatus, rows } from '../api/client'
import { useAutoDataSync } from './useAutoDataSync'
import { CUSTOMER_OPERATION_ROLES } from '../demandOrderWorkspace'

export function useAppData({ user, ready = true }: { user: User; ready?: boolean }) {
  const [data, setData] = useState<AppData>(emptyData)
  const [loading, setLoading] = useState(true)
  const [commonDataError, setCommonDataError] = useState('')
  const [loadError, setLoadError] = useState('')
  const [planLoadError, setPlanLoadError] = useState('')
  const [planReadRejected, setPlanReadRejected] = useState(false)
  const requestSequence = useRef(0)
  const planRequestSequence = useRef(0)
  const reloadInFlight = useRef(0)
  const readsFullWorkbench = canAccessWorkbenchSubview('matrix', user)
  const readsSharedPlans = hasStokaPermission(user, 'entry.demands.read', [...CUSTOMER_OPERATION_ROLES])
    || readsFullWorkbench

  async function reload(options: { signal?: AbortSignal } = {}) {
    const sequence = ++requestSequence.current
    planRequestSequence.current += 1
    reloadInFlight.current += 1
    const requestInit = options.signal ? { signal: options.signal } : undefined
    try {
      const readsBroadWorkbench = readsFullWorkbench
      const readsCustomerOperations =
        canAccessView('demands', user) ||
        canAccessView('customer_orders', user) ||
        canAccessView('outbound_registration', user) ||
        canAccessView('customer_workbench', user)
      // Inventory and transit are protected business data. Workbench access may
      // use aggregate endpoints, but never authorizes either raw data request.
      const readsInventory = hasStokaPermission(user, 'entry.inventory.read', ['admin', 'sales_assistant', 'upstream_china', 'key_account'])
      const readsShipments = hasStokaPermission(user, 'entry.shipments.read', ['admin', 'sales_assistant', 'upstream_singapore', 'key_account'])
      const readsOrders = hasStokaPermission(user, 'entry.outbound_registration.read', [...CUSTOMER_OPERATION_ROLES])
      const [
        products,
        customers,
        warehouses,
        bindings,
        parameters,
        customerPlans,
        actualPickups,
        inventories,
        shipments,
      ] = await Promise.all([
        rows<Product>('/api/products', requestInit),
        readsBroadWorkbench || readsCustomerOperations ? rows<Customer>('/api/customers', requestInit) : Promise.resolve([]),
        rows<WarehouseRow>('/api/warehouses', requestInit),
        readsCustomerOperations ? rows<Binding>('/api/product-customer-bindings', requestInit) : Promise.resolve([]),
        rows<ParameterRow>('/api/parameters', requestInit),
        readsSharedPlans ? rows<CustomerPlanRow>('/api/plan-amplifications', requestInit) : Promise.resolve([]),
        readsOrders ? rows<ActualPickupRow>('/api/customer-orders', requestInit) : Promise.resolve([]),
        readsInventory ? rows<InventoryRow>('/api/inventories', requestInit) : Promise.resolve([]),
        readsShipments ? rows<ShipmentRow>('/api/shipments', requestInit) : Promise.resolve([]),
      ])
      if (options.signal?.aborted || sequence !== requestSequence.current) return
      setLoadError('')
      setPlanLoadError('')
      setPlanReadRejected(false)
      const next: AppData = {
        products,
        customers,
        warehouses,
        bindings,
        parameters,
        customerPlans,
        actualPickups,
        inventories,
        shipments,
        backups: [],
        logs: [],
      }
      setData((previous) => {
        let changed = false
        const merged = { ...next }
        for (const key of Object.keys(next) as Array<keyof AppData>) {
          if (JSON.stringify(previous[key]) === JSON.stringify(next[key])) {
            // Each field keeps its own array type; only identical values are reused.
            Object.assign(merged, { [key]: previous[key] })
          } else changed = true
        }
        return changed ? merged : previous
      })
    } catch (error) {
      if (!options.signal?.aborted && sequence === requestSequence.current) {
        setLoadError(requestErrorMessage(error, '数据刷新失败，请重新读取。'))
        const status = requestErrorStatus(error)
        if (status !== null && status < 500) setData(emptyData)
      }
      throw error
    } finally {
      reloadInFlight.current -= 1
    }
  }

  async function refreshSharedPlans() {
    if (!readsSharedPlans || reloadInFlight.current) return false
    const sequence = ++planRequestSequence.current
    try {
      const plans = await rows<CustomerPlanRow>('/api/plan-amplifications')
      if (sequence !== planRequestSequence.current) return false
      setPlanLoadError('')
      setPlanReadRejected(false)
      setData((previous) => JSON.stringify(previous.customerPlans) === JSON.stringify(plans)
        ? previous : { ...previous, customerPlans: plans })
      return true
    } catch (error) {
      if (sequence === planRequestSequence.current) {
        setPlanLoadError(requestErrorMessage(error, '共享计划读取失败，请重新读取。'))
        const status = requestErrorStatus(error)
        if (status !== null && status < 500) {
          setPlanReadRejected(true)
          setData((previous) => ({ ...previous, customerPlans: [] }))
        }
      }
      return false
    }
  }

  // Source sync refreshes all permitted source data; amplification only changes plans.
  // reload preserves identities for unchanged arrays so open forms keep their drafts.
  useAutoDataSync(async (change) => {
    if ((change?.reason === 'inventory-matrix' || change?.reason === 'feishu-sync' || change?.reason === 'shipment-delay' || change?.reason === 'planning-products' || change?.reason === 'planning-customers')) await reload()
    else await refreshSharedPlans()
  }, { enabled: !loading })

  useEffect(() => {
    if (!ready) return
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
    return () => { controller.abort(); requestSequence.current += 1; planRequestSequence.current += 1 }
    // Initial bootstrap only; operational views own logs and backups independently.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready])

  const refreshCommon = useEffectEvent(async (signal: AbortSignal) => {
    if (loading || !ready || reloadInFlight.current) return
    try {
      const readsCustomers = readsFullWorkbench || canAccessView('demands', user) || canAccessView('customer_orders', user) || canAccessView('outbound_registration', user) || canAccessView('customer_workbench', user)
      const [products, warehouses, customers] = await Promise.all([
        rows<Product>('/api/products', { signal }), rows<WarehouseRow>('/api/warehouses', { signal }),
        readsCustomers ? rows<Customer>('/api/customers', { signal }) : Promise.resolve(undefined),
      ])
      if (signal.aborted) return
      setData(previous => ({ ...previous, products, warehouses, ...(customers ? { customers } : {}) }))
      setCommonDataError('')
    } catch (error) { if (!signal.aborted) setCommonDataError(requestErrorMessage(error, '共同资料刷新失败')) }
  })
  useEffect(() => {
    const controller = new AbortController()
    let inFlight = false
    const run = async () => {
      if (inFlight || document.visibilityState === 'hidden') return
      inFlight = true
      try { await refreshCommon(controller.signal) } finally { inFlight = false }
    }
    const timer = window.setInterval(() => { void run() }, 30000)
    window.addEventListener('focus', run)
    return () => { controller.abort(); window.clearInterval(timer); window.removeEventListener('focus', run) }
  }, [])
  return { data, loading, commonDataError, loadError: loadError || (planReadRejected ? planLoadError : ''), planLoadError, reload, refreshSharedPlans }
}
