import { describe, expect, it } from 'vitest'

import { normalizeBatchText, parseRawInput } from './intake.js'

describe('parseRawInput', () => {
  it.each([
    ['上海浦东-杭州 萧山', '上海-杭州'],
    ['上海 浦东-杭州 萧山', '上海-杭州'],
    ['武汉黄陂-南昌市', '武汉-南昌'],
    ['乌鲁木齐天山-石家庄长安', '乌鲁木齐-石家庄'],
  ])('normalizes route districts to prefecture-level cities for %s', (rawInput, expectedRoute) => {
    expect(parseRawInput(rawInput).route).toBe(expectedRoute)
  })

  it.each([
    ['青岛港-徐州泉山', '青岛港-徐州'],
    ['青岛前湾港-徐州泉山', '青岛前湾港-徐州'],
    ['青岛市前湾港-徐州泉山', '青岛市前湾港-徐州'],
    ['青岛万纬冷链仓-徐州泉山', '青岛万纬冷链仓-徐州'],
    ['青岛市万纬冷链仓-徐州泉山', '青岛市万纬冷链仓-徐州'],
  ])('keeps explicit logistics places while normalizing city details for %s', (rawInput, expectedRoute) => {
    expect(parseRawInput(rawInput).route).toBe(expectedRoute)
  })

  it('normalizes a labeled multi-vehicle destination city', () => {
    const parsed = parseRawInput(`第1车：
目的地：南昌市
车号：赣A12345`)

    expect(parsed.lineItems[0]).toMatchObject({
      destinationName: '南昌',
      receiverWarehouseName: '南昌',
      vehicleKey: 'vehicle-1',
    })
  })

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
        vehicleKey: 'vehicle-1',
        driverName: '张三',
        shipmentQuantity: '1800',
        loadedQuantity: '1750',
      },
      {
        vehicleNumber: '鲁PR8158',
        vehicleKey: 'vehicle-2',
        driverName: '李四',
        shipmentQuantity: '1200',
        loadedQuantity: '1180',
      },
    ])
  })

  it('creates one line item per cargo while inheriting vehicle fields and allowing cargo overrides', () => {
    const parsed = parseRawInput(`第1车：
车号：鲁BH3059
车型：冷藏车
司机姓名：张三
司机电话：13800138000
身份证号：370101199001011234
起止地：青岛港-南昌市
接收人：王五
收货电话：13900139000
收货地址：南昌市青山湖区
客户收货时间：上午九点
备注：需要提前联系
货物1：
产品：鸡排
装运数量：1800件
本车实装1750件，需要换纸箱50个
批次：20260101 100 袋
货物2：
产品：薯条
装运数量：1200件
本车实装1180件，需要换纸箱20个
批次：20260102 94 袋
车号：鲁PR8158
司机姓名：李四
目的地：杭州萧山
接收人：赵六
备注：第二批单独卸货`)

    expect(parsed.lineItems).toEqual([
      expect.objectContaining({
        vehicleKey: 'vehicle-1',
        product: '鸡排',
        shipmentQuantity: '1800',
        loadedQuantity: '1750',
        batch: '20260101 100 袋',
        vehicleNumber: '鲁BH3059',
        vehicleType: '冷藏车',
        driverName: '张三',
        phone: '13800138000',
        idCard: '370101199001011234',
        destinationName: '南昌',
        receiverWarehouseName: '南昌',
        receiverName: '王五',
        receiverPhone: '13900139000',
        receiverAddress: '南昌市青山湖区',
        customerReceivingTime: '上午九点',
        notes: '需要提前联系',
      }),
      expect.objectContaining({
        vehicleKey: 'vehicle-1',
        product: '薯条',
        shipmentQuantity: '1200',
        loadedQuantity: '1180',
        batch: '20260102 94 袋',
        vehicleNumber: '鲁PR8158',
        vehicleType: '冷藏车',
        driverName: '李四',
        phone: '13800138000',
        idCard: '370101199001011234',
        destinationName: '杭州',
        receiverWarehouseName: '杭州',
        receiverName: '赵六',
        receiverPhone: '13900139000',
        receiverAddress: '南昌市青山湖区',
        customerReceivingTime: '上午九点',
        notes: '第二批单独卸货',
      }),
    ])
  })

  it('keeps the implicit first cargo before a later cargo marker in the same vehicle', () => {
    const parsed = parseRawInput(`第1车：
车号：鲁BH3059
司机姓名：张三
产品：鸡排
装运数量：1800件
批次：20260101 100 袋
货物2：
产品：薯条
装运数量：1200件
批次：20260102 94 袋`)

    expect(parsed.lineItems).toMatchObject([
      {
        vehicleKey: 'vehicle-1',
        vehicleNumber: '鲁BH3059',
        driverName: '张三',
        product: '鸡排',
        shipmentQuantity: '1800',
        batch: '20260101 100 袋',
      },
      {
        vehicleKey: 'vehicle-1',
        vehicleNumber: '鲁BH3059',
        driverName: '张三',
        product: '薯条',
        shipmentQuantity: '1200',
        batch: '20260102 94 袋',
      },
    ])
  })

  it('retains an explicitly empty first cargo slot so a later cargo cannot shift into it', () => {
    const parsed = parseRawInput(`第1车：
货物1：

货物2：
产品：薯条
装运数量：1200件
批次：20260102 94 袋`)

    expect(parsed.lineItems).toHaveLength(2)
    expect(parsed.lineItems[0]).toMatchObject({
      vehicleKey: 'vehicle-1',
      product: '',
      shipmentQuantity: '',
    })
    expect(parsed.lineItems[1]).toMatchObject({
      vehicleKey: 'vehicle-1',
      product: '薯条',
      shipmentQuantity: '1200',
      batch: '20260102 94 袋',
    })
  })

  it('skips empty vehicle markers before assigning stable keys to actual vehicle blocks', () => {
    const parsed = parseRawInput(`第1车：

第2车：
车号：鲁BH3059
装运数量：1800件

第3车：

第4车：
车号：鲁PR8158
装运数量：1200件

第5车：`)

    expect(parsed.lineItems).toMatchObject([
      { vehicleKey: 'vehicle-1', vehicleNumber: '鲁BH3059', shipmentQuantity: '1800' },
      { vehicleKey: 'vehicle-2', vehicleNumber: '鲁PR8158', shipmentQuantity: '1200' },
    ])
  })

  it('parses a labeled batch and renders semicolon-separated entries on separate lines', () => {
    const parsed = parseRawInput('批次：20260101 100 袋；20260102 94 袋')

    expect(parsed.batch).toBe('20260101 100 袋\n20260102 94 袋')
  })

  it('does not absorb an unlabeled loaded-quantity line into a single-vehicle batch', () => {
    const parsed = parseRawInput(`批次：20260101 100 袋；20260102 94 袋
本车实装1800件，需要换纸箱75个`)

    expect(parsed.batch).toBe('20260101 100 袋\n20260102 94 袋')
    expect(parsed.loadedQuantity).toBe('1800')
  })

  it('does not let an unsupported legacy template line bleed into neighboring fields', () => {
    const parsed = parseRawInput(`车型：\n附加字段：待定
批次：20260101 100 袋`)

    expect(parsed.vehicleType).toBe('')
    expect(parsed.batch).toBe('20260101 100 袋')
  })

  it('normalizes Chinese and ASCII semicolons plus existing line breaks', () => {
    expect(normalizeBatchText(' 20260101 100 袋； 20260102 94 袋;\n 20260103 80 袋 \n\n'))
      .toBe('20260101 100 袋\n20260102 94 袋\n20260103 80 袋')
  })

  it('keeps each vehicle batch isolated and normalizes separators to line breaks', () => {
    const parsed = parseRawInput(`第1车：
车号：鲁BH3059
批次：20260101 100 袋; 20260102 94 袋
本车实装1800件，需要换纸箱75个
第2车：
车号：鲁PR8158
批次：20260103 80 袋；
20260104 76 袋
本车实装1200件，需要换纸箱20个`)

    expect(parsed.lineItems).toMatchObject([
      {
        vehicleNumber: '鲁BH3059',
        vehicleKey: 'vehicle-1',
        batch: '20260101 100 袋\n20260102 94 袋',
        loadedQuantity: '1800',
      },
      {
        vehicleNumber: '鲁PR8158',
        vehicleKey: 'vehicle-2',
        batch: '20260103 80 袋\n20260104 76 袋',
        loadedQuantity: '1200',
      },
    ])
  })
})
