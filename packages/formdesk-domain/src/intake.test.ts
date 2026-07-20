import { describe, expect, it } from 'vitest'

import { parseRawInput } from './intake.js'

describe('parseRawInput', () => {
  it('keeps adjacent multi-vehicle labels and quantities isolated to their own vehicle', () => {
    const parsed = parseRawInput(`客户：塔斯汀
第1车：
车号：鲁BH3059
司机姓名：张三
装运数量：1800件
本车实装1750件，需要换纸箱50个
第2车：
车号：鲁PR8158
司机姓名：李四
装运数量：1200件
本车实装1180件，需要换纸箱20个`)

    expect(parsed.lineItems).toHaveLength(2)
    expect(parsed.lineItems).toMatchObject([
      {
        vehicleNumber: '鲁BH3059',
        driverName: '张三',
        shipmentQuantity: '1800',
        loadedQuantity: '1750',
      },
      {
        vehicleNumber: '鲁PR8158',
        driverName: '李四',
        shipmentQuantity: '1200',
        loadedQuantity: '1180',
      },
    ])
  })
})
