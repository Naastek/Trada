import { describe, expect, it } from 'vitest'
import { canAccessView, navGroups } from './navigation'

describe('Stoka navigation', () => {
  it('orders data entry by operational flow', () => {
    const dataEntryGroup = navGroups.find((group) => group.label === '数据录入')

    expect(dataEntryGroup?.items.map((item) => item.label)).toEqual([
      '当前库存',
      '客户计划',
      '客户订单',
      '船期安排',
    ])
  })

  it('limits customer plan entry to customer-plan operators', () => {
    expect(canAccessView('demands', 'admin')).toBe(true)
    expect(canAccessView('demands', 'planner')).toBe(true)
    expect(canAccessView('demands', 'dashboard_viewer')).toBe(false)
    expect(canAccessView('demands', 'upstream_china')).toBe(false)
    expect(canAccessView('demands', 'upstream_singapore')).toBe(false)
  })

  it('keeps the internal component demo out of production navigation', () => {
    expect(canAccessView('component_demo', 'admin', { allowInternalDemo: true })).toBe(true)
    expect(canAccessView('component_demo', 'admin', { allowInternalDemo: false })).toBe(false)
    expect(canAccessView('component_demo', 'dashboard_viewer', { allowInternalDemo: false })).toBe(false)
  })
})
