import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { activeViewStorageKey, canAccessView, canAccessWorkbenchSubview, defaultActiveView, navGroups, readStoredActiveView, readWorkbenchSubview } from './navigation'
import type { User } from './types'

const adminUser = {
  id: 'USER-ADMIN',
  username: 'admin',
  displayName: '管理员',
  role: 'admin',
} as User

describe('Stoka navigation', () => {
  beforeEach(() => {
    const localStorageData = new Map<string, string>()
    const localStorageMock = {
      getItem: vi.fn((key: string) => localStorageData.get(key) ?? null),
      setItem: vi.fn((key: string, value: string) => {
        localStorageData.set(key, value)
      }),
      removeItem: vi.fn((key: string) => {
        localStorageData.delete(key)
      }),
      clear: vi.fn(() => {
        localStorageData.clear()
      }),
    }
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: localStorageMock,
    })
  })

  afterEach(() => {
    window.localStorage.clear()
    vi.restoreAllMocks()
    window.history.replaceState(null, '', '/trada/stoka/')
  })

  it('shows only the consolidated workbench entry points in the sidebar', () => {
    const workbenchGroup = navGroups.find((group) => group.label === '工作台')

    expect(workbenchGroup?.items.map((item) => item.label)).toEqual(['全盘透视', '计划分析', '库存预测'])
  })

  it('removes redundant inventory analysis from sidebar-level navigation', () => {
    expect(navGroups.map((group) => group.label)).toEqual([
      '工作台',
      '数据录入',
      'Folio',
      '设置与管理',
    ])

    expect(navGroups.map((group) => group.label)).not.toContain('库存信息')
    expect(canAccessView('coverage_board', 'admin')).toBe(false)
    expect(canAccessView('warehouse_inventory', 'admin')).toBe(false)
    expect(canAccessView('sku_trend', 'admin')).toBe(false)
    expect(canAccessView('full_matrix', 'admin')).toBe(true)
    expect(defaultActiveView).toBe('full_matrix')
  })

  it('falls back retired workbench views but restores the SKU timeline drilldown', () => {
    window.localStorage.setItem(activeViewStorageKey(adminUser), 'coverage_board')
    expect(readStoredActiveView(adminUser)).toBe('full_matrix')

    window.localStorage.setItem(activeViewStorageKey(adminUser), 'warehouse_inventory')
    expect(readStoredActiveView(adminUser)).toBe('full_matrix')

    window.localStorage.setItem(activeViewStorageKey(adminUser), 'sku_trend')
    expect(readStoredActiveView(adminUser)).toBe('sku_trend')

    window.history.replaceState(null, '', '/trada/stoka/?view=warehouse_inventory')
    expect(readStoredActiveView(adminUser)).toBe('full_matrix')

    window.history.replaceState(null, '', '/trada/stoka/?view=sku_trend')
    expect(readStoredActiveView(adminUser)).toBe('sku_trend')

    window.history.replaceState(null, '', '/trada/stoka/?view=inventory&invView=dynamic')
    expect(readStoredActiveView(adminUser)).toBe('inventory_forecast')
  })

  it('opens the product page for legacy master-data bookmarks', () => {
    window.localStorage.setItem(activeViewStorageKey(adminUser), 'master')
    expect(readStoredActiveView(adminUser)).toBe('products')

    window.history.replaceState(null, '', '/trada/stoka/?view=master')
    expect(readStoredActiveView(adminUser)).toBe('products')
  })

  it('maps retired workbench subviews to their retained views', () => {
    window.history.replaceState(null, '', '/trada/stoka/?view=full_matrix&subview=warehouse_pool')
    expect(readWorkbenchSubview()).toBe('overview')

    window.history.replaceState(null, '', '/trada/stoka/?view=full_matrix&subview=supply_demand_table&filter=risk#row')
    expect(readWorkbenchSubview()).toBe('supply_demand_table')

    window.history.replaceState(null, '', '/trada/stoka/?view=shortage_worklist&subview=supply_demand_table&filter=risk#row')
    expect(readStoredActiveView(adminUser)).toBe('full_matrix')
    expect(readWorkbenchSubview()).toBe('shortage_processing')

    window.history.replaceState(null, '', '/trada/stoka/?view=full_matrix&subview=retired')
    expect(readWorkbenchSubview()).toBe('matrix')

    window.history.replaceState(null, '', '/trada/stoka/?view=coverage_board&subview=supply_demand_table')
    expect(readWorkbenchSubview()).toBe('overview')

    window.history.replaceState(null, '', '/trada/stoka/?view=warehouse_inventory&subview=matrix')
    expect(readWorkbenchSubview()).toBe('overview')

    window.history.replaceState(null, '', '/trada/stoka/?filter=view%3Dshortage_worklist&subview=overview')
    expect(readWorkbenchSubview()).toBe('overview')
  })

  it('orders data entry by operational flow', () => {
    const dataEntryGroup = navGroups.find((group) => group.label === '数据录入')

    expect(dataEntryGroup?.items.map((item) => item.label)).toEqual([
      '库存与在途',
      '客户计划',
      '客户订单',
    ])
  })

  it('keeps customer-plan and customer-order operators in split workspaces', () => {
    expect(canAccessView('demands', 'admin')).toBe(true)
    expect(canAccessView('demands', 'planner')).toBe(true)
    expect(canAccessView('demands', 'sales_assistant')).toBe(true)
    expect(canAccessView('demands', 'key_account')).toBe(true)
    expect(canAccessView('customer_orders', 'planner')).toBe(true)
    expect(canAccessView('outbound_registration', 'planner')).toBe(true)
    expect(canAccessView('demands', 'dashboard_viewer')).toBe(false)
    expect(canAccessView('customer_orders', 'dashboard_viewer')).toBe(false)
    expect(canAccessView('demands', 'upstream_china')).toBe(false)
    expect(canAccessView('demands', 'upstream_singapore')).toBe(false)
  })

  it('lets an order-only grant open customer_orders and legacy outbound_registration without demands', () => {
    const orderOnlyUser = {
      id: 'USER-ORDER-ONLY',
      username: 'order-only',
      displayName: '只看订单',
      role: 'key_account',
      modulePermissions: {
        effectivePermissionKeys: ['entry.outbound_registration.read'],
      },
    } as User

    expect(canAccessView('demands', orderOnlyUser)).toBe(false)
    expect(canAccessView('customer_orders', orderOnlyUser)).toBe(true)
    expect(canAccessView('outbound_registration', orderOnlyUser)).toBe(true)
  })

  it('lets a plan-only grant open demands without customer_orders', () => {
    const planOnlyUser = {
      id: 'USER-PLAN-ONLY',
      username: 'plan-only',
      displayName: '只看计划',
      role: 'key_account',
      modulePermissions: {
        effectivePermissionKeys: ['entry.demands.read'],
      },
    } as User

    expect(canAccessView('demands', planOnlyUser)).toBe(true)
    expect(canAccessView('customer_orders', planOnlyUser)).toBe(false)
    expect(canAccessView('outbound_registration', planOnlyUser)).toBe(false)
  })

  it('keeps outbound_registration bookmarks as a demand-workspace alias', () => {
    window.history.replaceState(null, '', '/trada/stoka/?view=outbound_registration')
    expect(readStoredActiveView(adminUser)).toBe('outbound_registration')

    window.history.replaceState(null, '', '/trada/stoka/')
    window.localStorage.setItem(activeViewStorageKey(adminUser), 'outbound_registration')
    expect(readStoredActiveView(adminUser)).toBe('outbound_registration')
  })

  it('keeps upstream execution accounts in only their own data-entry module', () => {
    expect(canAccessView('coverage_board', 'upstream_china')).toBe(false)
    expect(canAccessView('warehouse_inventory', 'upstream_china')).toBe(false)
    expect(canAccessView('shortage_worklist', 'upstream_china')).toBe(false)
    expect(canAccessView('inventory', 'upstream_china')).toBe(true)
    expect(canAccessView('shipments', 'upstream_china')).toBe(true)

    expect(canAccessView('coverage_board', 'upstream_singapore')).toBe(false)
    expect(canAccessView('warehouse_inventory', 'upstream_singapore')).toBe(false)
    expect(canAccessView('shortage_worklist', 'upstream_singapore')).toBe(true)
    expect(canAccessView('full_matrix', 'upstream_singapore')).toBe(true)
    expect(canAccessView('inventory', 'upstream_singapore')).toBe(true)
    expect(canAccessView('shipments', 'upstream_singapore')).toBe(true)
  })

  it('limits a shortage-only grant to replenishment processing inside the composite workspace', () => {
    const shortageOnlyUser = {
      id: 'USER-SHORTAGE-ONLY',
      username: 'shortage-only',
      displayName: '只处理补货',
      role: 'upstream_singapore',
      modulePermissions: {
        effectivePermissionKeys: ['workbench.shortage_worklist.read'],
      },
    } as User

    expect(canAccessView('full_matrix', shortageOnlyUser)).toBe(true)
    expect(canAccessWorkbenchSubview('shortage_processing', shortageOnlyUser)).toBe(true)
    expect(canAccessWorkbenchSubview('overview', shortageOnlyUser)).toBe(false)
    expect(canAccessWorkbenchSubview('matrix', shortageOnlyUser)).toBe(false)
    expect(canAccessWorkbenchSubview('supply_demand_table', shortageOnlyUser)).toBe(false)
    expect(readWorkbenchSubview(shortageOnlyUser)).toBe('shortage_processing')
  })

  it('keeps planner out of inventory and shipment entry while sales assistants and KA can open both', () => {
    expect(canAccessView('inventory', 'planner')).toBe(false)
    expect(canAccessView('shipments', 'planner')).toBe(false)
    expect(canAccessView('inventory', 'key_account')).toBe(true)
    expect(canAccessView('shipments', 'key_account')).toBe(true)
    expect(canAccessView('inventory', 'sales_assistant')).toBe(true)
    expect(canAccessView('shipments', 'sales_assistant')).toBe(true)
  })

  it('keeps the internal component demo out of production navigation', () => {
    expect(canAccessView('component_demo', 'admin', { allowInternalDemo: true })).toBe(true)
    expect(canAccessView('component_demo', 'admin', { allowInternalDemo: false })).toBe(false)
    expect(canAccessView('component_demo', 'dashboard_viewer', { allowInternalDemo: false })).toBe(false)
  })

  it('merges parameters into system settings while keeping operation logs separate', () => {
    const folioGroup = navGroups.find((group) => group.label === 'Folio')
    const configGroup = navGroups.find((group) => group.label === '设置与管理')

    expect(folioGroup?.variant).toBe('folio')
    expect(folioGroup?.items.map((item) => item.label)).toEqual([
      '往来集团',
      '产品',
      '仓库',
    ])
    expect(configGroup?.items.map((item) => item.label)).toEqual([
      '偏好设置',
      'Stoka 设置',
      '操作日志',
    ])
    expect(canAccessView('preferences', 'dashboard_viewer')).toBe(true)
    expect(canAccessView('preferences', 'upstream_china')).toBe(true)
    expect(canAccessView('preferences', 'upstream_singapore')).toBe(true)
    expect(canAccessView('products', 'planner')).toBe(true)
    expect(canAccessView('warehouses', 'planner')).toBe(true)
    expect(canAccessView('master', 'admin')).toBe(false)
    expect(canAccessView('parameters', 'admin')).toBe(false)
    expect(canAccessView('settings', 'dashboard_viewer')).toBe(true)
    expect(canAccessView('settings', 'upstream_china')).toBe(true)
    expect(canAccessView('settings', 'upstream_singapore')).toBe(true)
    expect(canAccessView('logs', 'planner')).toBe(true)
    expect(canAccessView('logs', 'sales_assistant')).toBe(false)
    expect(canAccessView('logs', 'dashboard_viewer')).toBe(false)
  })
})


describe('plan analysis navigation', () => {
  it('requires both plan and order grants and restores its direct URL', () => {
    const user: User = { id: 'analysis-user', username: 'analysis', displayName: '分析员', role: 'planner', modulePermissions: { effectivePermissionKeys: ['entry.demands.read'] } }
    expect(canAccessView('plan_analysis', user)).toBe(false)
    user.modulePermissions!.effectivePermissionKeys!.push('entry.outbound_registration.read')
    expect(canAccessView('plan_analysis', user)).toBe(true)
    window.history.replaceState(null, '', '/?view=plan_analysis&paView=warehouses#keep')
    expect(readStoredActiveView(user)).toBe('plan_analysis')
    expect(window.location.hash).toBe('#keep')
    window.history.replaceState(null, '', '/')
  })
})
