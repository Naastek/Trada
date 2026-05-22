import { describe, expect, it } from 'vitest'
import { navGroups } from './navigation'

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
})
