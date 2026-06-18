import { describe, expect, it } from 'vitest'
import { canAccessView, navGroups } from './navigation'

describe('Stoka navigation', () => {
  it('orders workbench views by decision flow', () => {
    const workbenchGroup = navGroups.find((group) => group.label === '工作台')

    expect(workbenchGroup?.items.map((item) => item.label)).toEqual([
      '供货总览',
      '全盘透视',
      '补货建议',
    ])
  })

  it('keeps inventory information directly below the workbench', () => {
    expect(navGroups.slice(0, 3).map((group) => group.label)).toEqual([
      '工作台',
      '库存信息',
      '数据录入',
    ])

    const inventoryInfoGroup = navGroups.find((group) => group.label === '库存信息')

    expect(inventoryInfoGroup?.items.map((item) => item.label)).toEqual([
      '仓库库存',
      '库存走势',
    ])
  })

  it('orders data entry by operational flow', () => {
    const dataEntryGroup = navGroups.find((group) => group.label === '数据录入')

    expect(dataEntryGroup?.items.map((item) => item.label)).toEqual([
      '库存录入',
      '计划录入',
      '订单录入',
      '船期安排',
    ])
  })

  it('limits customer plan entry to customer-plan operators', () => {
    expect(canAccessView('demands', 'admin')).toBe(true)
    expect(canAccessView('demands', 'planner')).toBe(true)
    expect(canAccessView('demands', 'sales_assistant')).toBe(true)
    expect(canAccessView('demands', 'key_account')).toBe(true)
    expect(canAccessView('demands', 'dashboard_viewer')).toBe(false)
    expect(canAccessView('demands', 'upstream_china')).toBe(false)
    expect(canAccessView('demands', 'upstream_singapore')).toBe(false)
  })

  it('keeps upstream execution accounts in only their own data-entry module', () => {
    expect(canAccessView('coverage_board', 'upstream_china')).toBe(false)
    expect(canAccessView('warehouse_inventory', 'upstream_china')).toBe(false)
    expect(canAccessView('shortage_worklist', 'upstream_china')).toBe(false)
    expect(canAccessView('inventory', 'upstream_china')).toBe(true)
    expect(canAccessView('shipments', 'upstream_china')).toBe(false)

    expect(canAccessView('coverage_board', 'upstream_singapore')).toBe(false)
    expect(canAccessView('warehouse_inventory', 'upstream_singapore')).toBe(false)
    expect(canAccessView('shortage_worklist', 'upstream_singapore')).toBe(true)
    expect(canAccessView('inventory', 'upstream_singapore')).toBe(false)
    expect(canAccessView('shipments', 'upstream_singapore')).toBe(true)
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
    const configGroup = navGroups.find((group) => group.label === '配置系统')

    expect(configGroup?.items.map((item) => item.label)).toEqual([
      '客户管理',
      '产品与仓库',
      '系统设置',
      '操作日志',
    ])
    expect(canAccessView('parameters', 'admin')).toBe(false)
    expect(canAccessView('settings', 'dashboard_viewer')).toBe(true)
    expect(canAccessView('settings', 'upstream_china')).toBe(true)
    expect(canAccessView('settings', 'upstream_singapore')).toBe(true)
    expect(canAccessView('logs', 'planner')).toBe(true)
    expect(canAccessView('logs', 'sales_assistant')).toBe(false)
    expect(canAccessView('logs', 'dashboard_viewer')).toBe(false)
  })
})
