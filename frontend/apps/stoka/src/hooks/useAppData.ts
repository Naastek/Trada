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
import { clearStokaSessionCache, readCachedStokaAppData, writeCachedStokaAppData } from '../sessionDataCache'
import { useAutoDataSync } from './useAutoDataSync'
import { CUSTOMER_OPERATION_ROLES } from '../demandOrderWorkspace'

type AppDataCollectionKey =
  | 'products'
  | 'customers'
  | 'warehouses'
  | 'bindings'
  | 'parameters'
  | 'customerPlans'
  | 'actualPickups'
  | 'inventories'
  | 'shipments'

function primaryKeysForView(activeView?: string): Set<AppDataCollectionKey> {
  switch (activeView) {
    case 'products':
      return new Set(['products', 'warehouses', 'parameters'])
    case 'warehouses':
      return new Set(['warehouses'])
    case 'customer_workbench':
      return new Set(['customers', 'products', 'bindings'])
    case 'demands':
    case 'customer_orders':
    case 'outbound_registration':
      return new Set(['products', 'customers', 'warehouses', 'bindings', 'parameters', 'customerPlans', 'actualPickups'])
    case 'inventory':
      return new Set(['products', 'warehouses', 'parameters', 'inventories', 'shipments'])
    case 'shipments':
      return new Set(['products', 'warehouses', 'shipments'])
    case 'logs':
    case 'settings':
    case 'preferences':
      return new Set(['products', 'warehouses', 'parameters'])
    default:
      return new Set(['products', 'customers', 'warehouses', 'parameters', 'customerPlans', 'actualPickups', 'inventories', 'shipments'])
  }
}

function mergeAppData(previous: AppData, patch: Partial<AppData>): AppData {
  let changed = false
  const merged = { ...previous }
  for (const key of Object.keys(patch) as Array<keyof AppData>) {
    const nextValue = patch[key]
    if (nextValue === undefined) continue
    if (JSON.stringify(previous[key]) === JSON.stringify(nextValue)) {
      continue
    }
    Object.assign(merged, { [key]: nextValue })
    changed = true
  }
  return changed ? merged : previous
}

export function useAppData({ user, ready = true, activeView }: { user: User; ready?: boolean; activeView?: string }) {
  const initialCachedData = readCachedStokaAppData(user)
  const [data, setData] = useState<AppData>(() => initialCachedData ?? emptyData)
  const [loading, setLoading] = useState(() => initialCachedData === null)
  const [commonDataError, setCommonDataError] = useState('')
  const [loadError, setLoadError] = useState('')
  const [planLoadError, setPlanLoadError] = useState('')
  const [planReadRejected, setPlanReadRejected] = useState(false)
  const requestSequence = useRef(0)
  const planRequestSequence = useRef(0)
  const reloadInFlight = useRef(0)
  const activeViewRef = useRef(activeView)
  useEffect(() => {
    activeViewRef.current = activeView
  }, [activeView])
  const readsFullWorkbench = canAccessWorkbenchSubview('matrix', user)
  const readsSharedPlans = hasStokaPermission(user, 'entry.demands.read', [...CUSTOMER_OPERATION_ROLES])
    || readsFullWorkbench

  async function reload(options: { signal?: AbortSignal; onPrimaryReady?: () => void } = {}) {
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
      const primaryKeys = primaryKeysForView(activeViewRef.current)
      const collected: Partial<Pick<AppData, AppDataCollectionKey>> = {}

      const loadCollection = <K extends AppDataCollectionKey>(
        key: K,
        permitted: boolean,
        fetcher: () => Promise<AppData[K]>,
      ) => {
        const promise = (permitted ? fetcher() : Promise.resolve([] as AppData[K])).then((value) => {
          collected[key] = value
          return value
        })
        return { key, promise }
      }

      const tasks = [
        loadCollection('products', true, () => rows<Product>('/api/products', requestInit)),
        loadCollection('customers', readsBroadWorkbench || readsCustomerOperations, () => rows<Customer>('/api/customers', requestInit)),
        loadCollection('warehouses', true, () => rows<WarehouseRow>('/api/warehouses', requestInit)),
        loadCollection('bindings', readsCustomerOperations, () => rows<Binding>('/api/product-customer-bindings', requestInit)),
        loadCollection('parameters', true, () => rows<ParameterRow>('/api/parameters', requestInit)),
        loadCollection('customerPlans', readsSharedPlans, () => rows<CustomerPlanRow>('/api/plan-amplifications', requestInit)),
        loadCollection('actualPickups', readsOrders, () => rows<ActualPickupRow>('/api/customer-orders', requestInit)),
        loadCollection('inventories', readsInventory, () => rows<InventoryRow>('/api/inventories', requestInit)),
        loadCollection('shipments', readsShipments, () => rows<ShipmentRow>('/api/shipments', requestInit)),
      ]

      const primaryTasks = tasks.filter((task) => primaryKeys.has(task.key)).map((task) => task.promise)
      const secondaryTasks = tasks.filter((task) => !primaryKeys.has(task.key)).map((task) => task.promise)

      await Promise.all(primaryTasks)
      if (options.signal?.aborted || sequence !== requestSequence.current) return
      setLoadError('')
      setPlanLoadError('')
      setPlanReadRejected(false)
      setData((previous) => mergeAppData(previous, collected))
      options.onPrimaryReady?.()

      if (secondaryTasks.length > 0) {
        await Promise.all(secondaryTasks)
        if (options.signal?.aborted || sequence !== requestSequence.current) return
      }

      const next: AppData = {
        products: collected.products ?? [],
        customers: collected.customers ?? [],
        warehouses: collected.warehouses ?? [],
        bindings: collected.bindings ?? [],
        parameters: collected.parameters ?? [],
        customerPlans: collected.customerPlans ?? [],
        actualPickups: collected.actualPickups ?? [],
        inventories: collected.inventories ?? [],
        shipments: collected.shipments ?? [],
        backups: [],
        logs: [],
      }
      setData((previous) => {
        const merged = mergeAppData(previous, next)
        writeCachedStokaAppData(user, merged)
        return merged
      })
    } catch (error) {
      if (!options.signal?.aborted && sequence === requestSequence.current) {
        setLoadError(requestErrorMessage(error, '数据刷新失败，请重新读取。'))
        const status = requestErrorStatus(error)
        if (status !== null && status < 500) {
          setData(emptyData)
          if (status === 401 || status === 403) clearStokaSessionCache()
        }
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
      setData((previous) => {
        if (JSON.stringify(previous.customerPlans) === JSON.stringify(plans)) return previous
        const next = { ...previous, customerPlans: plans }
        writeCachedStokaAppData(user, next)
        return next
      })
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
    reload({
      signal: controller.signal,
      onPrimaryReady: () => {
        if (!controller.signal.aborted) {
          setLoading(false)
        }
      },
    })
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
      setData((previous) => {
        const next = { ...previous, products, warehouses, ...(customers ? { customers } : {}) }
        writeCachedStokaAppData(user, next)
        return next
      })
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
