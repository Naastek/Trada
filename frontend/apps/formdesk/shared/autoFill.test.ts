import { describe, expect, it } from 'vitest'

import { createBlankDraftValues, createEmptyLineItem } from './draftModel'
import { recognizeDraftFromRawInput } from './autoFill'
import { resolveDocument } from './documentResolver'
import type { BootstrapPayload } from './types'

const bootstrap: BootstrapPayload = {
  currentUser: {
    id: 'user-1',
    username: 'chen',
    role: 'user',
    name: '陈经理',
    phone: '13800000000',
    createdAt: '',
    updatedAt: '',
  },
  masterData: {
    customers: [{ id: 'customer-tastient', name: '塔斯汀餐饮管理有限公司', shortName: '塔斯汀' }],
    upstreamCompanies: [
      { id: 'upstream-xingshuangyao', name: '星双耀食品供应链有限公司', shortName: '星双耀' },
    ],
    serviceCompanies: [{ id: 'service-giverny', name: '吉维尼（上海）实业发展有限公司', shortName: '吉维尼' }],
    products: [
      {
        id: 'product-butter',
        officialName: '维艺起酥油',
        aliasName: '起酥油',
        specification: '16kg/箱',
        unit: '箱',
        requiresContract: true,
      },
      {
        id: 'product-cheese',
        officialName: '安佳奶油芝士',
        aliasName: '奶油芝士',
        specification: '12kg/箱',
        unit: '箱',
        requiresContract: true,
      },
    ],
    contracts: [
      {
        id: 'contract-downstream',
        customerId: 'customer-tastient',
        contractNumber: 'DOWN-2026-001',
        contractType: 'downstream',
        addedDate: '2026-04-27',
        description: '销售合同',
      },
    ],
    warehouses: [
      {
        id: 'warehouse-xuzhou',
        customerId: 'customer-tastient',
        destinationName: '徐州',
        warehouseName: '徐州',
        receiverName: '塔斯汀单证室',
        receiverPhone: '19306220816',
        receiverAddress: '江苏省徐州市泉山区苏山街道二环北路西延线（万纬冷链物流园）',
      },
    ],
  },
  documentDefaults: {
    operatorName: '陈经理',
    operatorPhone: '13800000000',
  },
  signingPresets: [],
}

function createDraftWithSelectedProduct(productId = 'product-butter') {
  const draft = createBlankDraftValues(bootstrap, new Date('2026-04-27T12:00:00+08:00'))

  return {
    ...draft,
    productId,
    lineItems: draft.lineItems.map((item) => ({ ...item, productId })),
  }
}

describe('recognizeDraftFromRawInput', () => {
  it('matches remembered customer while preserving the selected product', () => {
    const result = recognizeDraftFromRawInput(
      bootstrap,
      createDraftWithSelectedProduct('product-butter'),
      '4月27日 塔斯汀 起酥油 天津-武汉 1875箱 车号沪A12345 车型4.2米 司机李强 13700000000 身份证310101199001011234 批次：20260101 100 袋',
    )

    expect(result.draftValues.customerId).toBe('customer-tastient')
    expect(result.draftValues.productId).toBe('product-butter')
    expect(result.draftValues.pickupWarehouseName).toBe('天津')
    expect(result.draftValues.originName).toBe('天津')
    expect(result.draftValues.destinationName).toBe('武汉')
    expect(result.draftValues.receiverWarehouseName).toBe('武汉')
    expect(result.draftValues.vehicleNumber).toBe('沪A12345')
    expect(result.draftValues.driverIdCard).toBe('310101199001011234')
    expect(result.draftValues.lineItems[0].driverIdCard).toBe('310101199001011234')
    expect(result.draftValues.shipmentQuantity).toBe('1875')
    expect(result.draftValues.pickupTonnage).toBe('30吨')
    expect(result.stats.recognizedCount).toBe(10)
    expect(result.stats.matchedCount).toBe(10)
    expect(result.stats.pendingCount).toBe(0)
  })

  it('ignores ISO dates and contract numbers when finding an unlabeled route', () => {
    const result = recognizeDraftFromRawInput(
      bootstrap,
      createDraftWithSelectedProduct('product-butter'),
      '2026-07-20 合同DOWN-2026-001 塔斯汀 起酥油 天津-武汉 1875箱 车号沪A12345',
    )

    expect(result.draftValues.pickupWarehouseName).toBe('天津')
    expect(result.draftValues.originName).toBe('天津')
    expect(result.draftValues.destinationName).toBe('武汉')
    expect(result.draftValues.receiverWarehouseName).toBe('武汉')
  })

  it('removes an adjacent Chinese date before finding an unlabeled route', () => {
    const result = recognizeDraftFromRawInput(
      bootstrap,
      createDraftWithSelectedProduct('product-butter'),
      '2026年7月20日天津-武汉 1875箱 车号沪A12345',
    )

    expect(result.draftValues.pickupWarehouseName).toBe('天津')
    expect(result.draftValues.originName).toBe('天津')
    expect(result.draftValues.destinationName).toBe('武汉')
  })

  it.each([
    ['上海浦东-杭州 萧山', '上海', '杭州'],
    ['上海 浦东-杭州 萧山', '上海', '杭州'],
    ['武汉黄陂-南昌市', '武汉', '南昌'],
  ])('fills prefecture-level route cities from district details in %s', (rawInput, originName, destinationName) => {
    const result = recognizeDraftFromRawInput(
      bootstrap,
      createDraftWithSelectedProduct('product-butter'),
      rawInput,
    )

    expect(result.draftValues.originName).toBe(originName)
    expect(result.draftValues.pickupWarehouseName).toBe(originName)
    expect(result.draftValues.destinationName).toBe(destinationName)
    expect(result.draftValues.receiverWarehouseName).toBe(destinationName)
  })

  it('updates the selected product from a recognized product label in single-vehicle input', () => {
    const result = recognizeDraftFromRawInput(
      bootstrap,
      createDraftWithSelectedProduct('product-cheese'),
      `产品：起酥油
提货日期：4月2日
起止地：青岛-徐州
装运数量：1200件`,
    )

    expect(result.draftValues.productId).toBe('product-butter')
    expect(result.draftValues.lineItems[0].productId).toBe('product-butter')
    expect(result.warnings).not.toContain('产品：起酥油')
  })

  it('requires a unique specification when multiple products have the same original name', () => {
    const variants = {
      ...bootstrap,
      masterData: {
        ...bootstrap.masterData,
        products: [
          ...bootstrap.masterData.products,
          { ...bootstrap.masterData.products[0], id: 'product-butter-8', specification: '8kg/箱' },
        ],
      },
    }
    const draft = createBlankDraftValues(variants, new Date('2026-04-27T12:00:00+08:00'))
    const selected = recognizeDraftFromRawInput(variants, draft, '产品：维艺起酥油 8KG/箱\n装运数量：100箱')
    expect(selected.draftValues.lineItems[0]).toMatchObject({ productId: 'product-butter-8', pickupTonnage: '0.8吨' })
    for (const name of ['维艺起酥油', '维艺起酥油 10KG/箱']) {
      const ambiguous = recognizeDraftFromRawInput(variants, draft, `产品：${name}\n装运数量：100箱`)
      expect(ambiguous.draftValues.lineItems[0].productId).toBe('')
      expect(ambiguous.warnings).toContain(`产品：${name}`)
    }

    const multi = recognizeDraftFromRawInput(variants, draft, `第1车：
车号：鲁BH3059
货物1：
产品：维艺起酥油 16KG/箱
装运数量：100箱
货物2：
产品：起酥油（8公斤/箱）
装运数量：100箱`)
    expect(multi.draftValues.lineItems.slice(0, 2).map(line => [line.productId, line.deliveryTonnage]))
      .toEqual([['product-butter', '1.6吨'], ['product-butter-8', '0.8吨']])
  })

  it('warns about an unrecognized product label without erasing the selected product', () => {
    const result = recognizeDraftFromRawInput(
      bootstrap,
      createDraftWithSelectedProduct('product-cheese'),
      '产品：未维护货物\n装运数量：1200件',
    )

    expect(result.draftValues.productId).toBe('product-cheese')
    expect(result.draftValues.lineItems[0].productId).toBe('product-cheese')
    expect(result.warnings).toContain('产品：未维护货物')
  })

  it('treats spaces inside vehicle numbers as absent during recognition', () => {
    const result = recognizeDraftFromRawInput(
      bootstrap,
      createBlankDraftValues(bootstrap, new Date('2026-06-11T12:00:00+08:00')),
      `日期：6月12日-13号卸货
起止地：青岛-济南
车号：鲁P R8158
车型：13米箱车
装运数量：1875件
司机姓名：齐成建
电话：18663574696
身份证：371522198510295117
批次：20260101 100 袋；20260102 94 袋`,
    )

    expect(result.draftValues.pickupDate).toBe('2026-06-12')
    expect(result.draftValues.vehicleNumber).toBe('鲁PR8158')
    expect(result.draftValues.lineItems[0].vehicleNumber).toBe('鲁PR8158')
    expect(result.draftValues.driverName).toBe('齐成建')
    expect(result.draftValues.driverPhone).toBe('18663574696')
    expect(result.draftValues.driverIdCard).toBe('371522198510295117')
  })

  it('matches remembered contract numbers into the corresponding contract field', () => {
    const result = recognizeDraftFromRawInput(
      bootstrap,
      createBlankDraftValues(bootstrap),
      '合同编号DOWN-2026-001 塔斯汀 起酥油 天津-武汉',
    )

    expect(result.draftValues.downstreamContractNumber).toBe('DOWN-2026-001')
    expect(result.draftValues.upstreamContractNumber).toBe('')
    expect(result.stats.matchedCount).toBe(3)
  })

  it('matches remembered upstream company names from raw text', () => {
    const result = recognizeDraftFromRawInput(
      bootstrap,
      createBlankDraftValues(bootstrap),
      '星双耀 塔斯汀 起酥油 天津-武汉 1875箱',
    )

    expect(result.draftValues.upstreamCompanyName).toBe('星双耀食品供应链有限公司')
    expect(result.stats.matchedCount).toBeGreaterThanOrEqual(3)
  })

  it('fills receiver data when the recognized destination matches a customer warehouse', () => {
    const draft = {
      ...createBlankDraftValues(bootstrap, new Date('2026-04-27T12:00:00+08:00')),
      customerId: 'customer-tastient',
    }
    const result = recognizeDraftFromRawInput(
      bootstrap,
      draft,
      '4月2日 青岛-徐州 1875箱 车号鲁BH3059 批次：20260103 80 袋；20260104 76 袋',
    )

    expect(result.draftValues.pickupWarehouseName).toBe('青岛')
    expect(result.draftValues.originName).toBe('青岛')
    expect(result.draftValues.destinationName).toBe('徐州')
    expect(result.draftValues.receiverWarehouseName).toBe('徐州')
    expect(result.draftValues.receiverName).toBe('塔斯汀单证室')
    expect(result.draftValues.receiverPhone).toBe('19306220816')
    expect(result.draftValues.receiverAddress).toBe('江苏省徐州市泉山区苏山街道二环北路西延线（万纬冷链物流园）')
    expect(result.draftValues.batch).toBe('20260103 80 袋\n20260104 76 袋')
    expect(result.draftValues.shipmentQuantity).toBe('1875')
    expect(result.draftValues.pickupTonnage).toBe('')
    expect(result.draftValues.pickupDate).toBe('2026-04-02')
    expect(result.draftValues.shippingDate).toBe('2026-04-02')
    expect(result.draftValues.arrivalDate).toBe('2026-04-03')
    expect(result.draftValues.fillDate).toBe('2026-04-27')
  })

  it('treats the recognized date as the pickup date and derives arrival one day later', () => {
    const result = recognizeDraftFromRawInput(
      bootstrap,
      createBlankDraftValues(bootstrap, new Date('2026-04-27T12:00:00+08:00')),
      '日期：4月30日 起止地：青岛-徐州 装运数量：1875件',
    )

    expect(result.draftValues.pickupDate).toBe('2026-04-30')
    expect(result.draftValues.shippingDate).toBe('2026-04-30')
    expect(result.draftValues.arrivalDate).toBe('2026-05-01')
  })

  it('calculates pickup tonnage from shipment quantity and product kilogram specification', () => {
    const result = recognizeDraftFromRawInput(
      bootstrap,
      createDraftWithSelectedProduct('product-butter'),
      '塔斯汀 起酥油 日期：4月2日 起止地：青岛-徐州 装运数量：1875件',
    )

    expect(result.draftValues.productId).toBe('product-butter')
    expect(result.draftValues.shipmentQuantity).toBe('1875')
    expect(result.draftValues.pickupTonnage).toBe('30吨')
    expect(result.draftValues.lineItems[0].pickupTonnage).toBe('30吨')
  })

  it('uses loaded package count for pickup values while delivery keeps shipment quantity', () => {
    const result = recognizeDraftFromRawInput(
      bootstrap,
      createDraftWithSelectedProduct('product-butter'),
      `提货日期：4月2日
起止地：青岛-徐州
装运数量：1875件
备注：随货 COA
本车实装1800件，需要换纸箱75个`,
    )

    expect(result.draftValues.productId).toBe('product-butter')
    expect(result.draftValues.deliveryNotes).toBe('随货 COA')
    expect(result.draftValues.pickupNotes).toBe('随货 COA')
    expect(result.draftValues.lineItems[0].pickupNotes).toBe('随货 COA')
    expect(result.draftValues.shipmentQuantity).toBe('1800')
    expect(result.draftValues.pickupQuantity).toBe('1800')
    expect(result.draftValues.deliveryQuantity).toBe('1875')
    expect(result.draftValues.pickupTonnage).toBe('28.8吨')
    expect(result.draftValues.deliveryTonnage).toBe('30吨')
    expect(result.draftValues.lineItems[0]).toMatchObject({
      pickupQuantity: '1800',
      deliveryQuantity: '1875',
      pickupTonnage: '28.8吨',
      deliveryTonnage: '30吨',
      isPickupQuantityManual: true,
      isDeliveryQuantityManual: true,
      isDeliveryTonnageManual: false,
    })
    expect(result.stats.recognizedCount).toBe(5)
    expect(result.stats.matchedCount).toBe(5)
  })

  it('recognizes labeled remarks into delivery notes', () => {
    const result = recognizeDraftFromRawInput(
      bootstrap,
      createBlankDraftValues(bootstrap, new Date('2026-04-27T12:00:00+08:00')),
      `提货日期：4月2日
起止地：青岛-徐州
装运数量：1875件
备注：随货 COA`,
    )

    expect(result.draftValues.deliveryNotes).toBe('随货 COA')
    expect(result.draftValues.pickupNotes).toBe('随货 COA')
    expect(result.draftValues.lineItems[0].pickupNotes).toBe('随货 COA')
    expect(result.stats.recognizedCount).toBe(4)
    expect(result.stats.matchedCount).toBe(4)
  })

  it('ignores the default loaded quantity placeholder in remarks', () => {
    const result = recognizeDraftFromRawInput(
      bootstrap,
      createBlankDraftValues(bootstrap, new Date('2026-04-27T12:00:00+08:00')),
      `提货日期：4月2日
起止地：青岛-徐州
装运数量：1875件
备注：随货 COA
本车实装*件，需要换纸箱*个`,
    )

    expect(result.draftValues.deliveryNotes).toBe('随货 COA')
    expect(result.draftValues.pickupNotes).toBe('随货 COA')
    expect(result.draftValues.lineItems[0].pickupNotes).toBe('随货 COA')
    expect(result.draftValues.pickupQuantity).toBe('1875')
    expect(result.draftValues.deliveryQuantity).toBe('1875')
    expect(result.draftValues.lineItems[0]).toMatchObject({
      pickupQuantity: '1875',
      deliveryQuantity: '1875',
      isPickupQuantityManual: false,
      isDeliveryQuantityManual: false,
    })
  })

  it('recognizes labeled remarks pasted directly after the previous field', () => {
    const result = recognizeDraftFromRawInput(
      bootstrap,
      createBlankDraftValues(bootstrap, new Date('2026-04-27T12:00:00+08:00')),
      `提货日期：4月2日
起止地：青岛-徐州
装运数量：1875件
批次：20260101 100 袋；20260102 94 袋 备注：随货 COA`,
    )

    expect(result.draftValues.deliveryNotes).toBe('随货 COA')
  })

  it('recognizes multi-vehicle blocks into separate five-row detail items', () => {
    const result = recognizeDraftFromRawInput(
      bootstrap,
      createDraftWithSelectedProduct('product-butter'),
      `客户：塔斯汀
提货日期：4月2日
起止地：青岛-徐州

第1车：
车号：鲁BH3059
车型：12.5米箱车
装运数量：1875件
司机姓名：李德彬
电话：15376122555
身份证：372926198610073915
批次：20260101 100 袋；20260102 94 袋
备注：随货 COA
本车实装1800件，需要换纸箱75个

第2车：
车号：鲁BH3060
车型：13米箱车
装运数量：1200件
司机姓名：王强
电话：18663574696
身份证：371522198510295117
批次：20260103 80 袋；20260104 76 袋
备注：第二车冷藏`,
    )

    expect(result.draftValues.lineItems).toHaveLength(5)
    expect(result.draftValues.lineItems[0]).toMatchObject({
      productId: 'product-butter',
      vehicleNumber: '鲁BH3059',
      vehicleType: '12.5米箱车',
      driverName: '李德彬',
      driverPhone: '15376122555',
      driverIdCard: '372926198610073915',
      pickupQuantity: '1800',
      deliveryQuantity: '1875',
      pickupTonnage: '28.8吨',
      deliveryTonnage: '30吨',
      batch: '20260101 100 袋\n20260102 94 袋',
      pickupNotes: '随货 COA',
    })
    expect(result.draftValues.lineItems[1]).toMatchObject({
      productId: 'product-butter',
      vehicleNumber: '鲁BH3060',
      vehicleType: '13米箱车',
      driverName: '王强',
      driverPhone: '18663574696',
      driverIdCard: '371522198510295117',
      pickupQuantity: '1200',
      deliveryQuantity: '1200',
      pickupTonnage: '19.2吨',
      deliveryTonnage: '19.2吨',
      batch: '20260103 80 袋\n20260104 76 袋',
      pickupNotes: '第二车冷藏',
    })
    expect(result.draftValues.productId).toBe('product-butter')
    expect(result.draftValues.vehicleNumber).toBe('鲁BH3059')
    expect(result.draftValues.batch).toBe('20260101 100 袋\n20260102 94 袋')
    expect(result.draftValues.deliveryNotes).toBe('随货 COA')
  })

  it('keeps 件数 separate from the preceding ID card in multi-vehicle input', () => {
    const result = recognizeDraftFromRawInput(
      bootstrap,
      createDraftWithSelectedProduct('product-butter'),
      `第1车：
日期：7月20日
起止：重庆-兰州
车号：辽PG3486
司机：赵文
电话：18525759279
身份证号码：211422199010055859
件数：1100件
备注：兰州；刷标签；随货coa

第2车：
日期：7月20日
起止：重庆-成都
车号：川AU5125
司机：古富勇
电话：15983242166
身份证号码：513902198510198530
件数：1000件
备注：成都；刷标签；随货coa`,
    )
    const resolved = resolveDocument(bootstrap, result.draftValues)

    expect(result.draftValues.lineItems[0]).toMatchObject({
      destinationName: '兰州',
      vehicleNumber: '辽PG3486',
      driverIdCard: '211422199010055859',
      pickupQuantity: '1100',
      deliveryQuantity: '1100',
    })
    expect(result.draftValues.lineItems[1]).toMatchObject({
      destinationName: '成都',
      vehicleNumber: '川AU5125',
      driverIdCard: '513902198510198530',
      pickupQuantity: '1000',
      deliveryQuantity: '1000',
    })
    expect(resolved.deliveryDocuments).toHaveLength(2)
    expect(resolved.deliveryDocuments[0]).toMatchObject({
      destinationName: '兰州',
      vehicleNumber: '辽PG3486',
      deliveryQuantity: '1100',
    })
    expect(resolved.deliveryDocuments[1]).toMatchObject({
      destinationName: '成都',
      vehicleNumber: '川AU5125',
      deliveryQuantity: '1000',
    })
  })

  it('recognizes UI and PDF field-label variants without mixing receiver and driver details', () => {
    const result = recognizeDraftFromRawInput(
      bootstrap,
      createDraftWithSelectedProduct('product-butter'),
      `第1车：
路线：重庆-兰州
车牌号：辽PG3486
驾驶员姓名：赵文
收货电话：19300000001
司机电话：18525759279
司机身份证号码：211422199010055859
送货件数：1100
本车实装1000件，需要换纸箱100个

第2车：
线路：重庆-成都
车牌号：川AU5125
驾驶员姓名：古富勇
收货电话：19300000002
司机电话：15983242166
司机身份证号：513902198510198530
箱数：1000`,
    )
    const resolved = resolveDocument(bootstrap, result.draftValues)

    expect(result.draftValues.lineItems[0]).toMatchObject({
      destinationName: '兰州',
      vehicleNumber: '辽PG3486',
      driverName: '赵文',
      driverPhone: '18525759279',
      driverIdCard: '211422199010055859',
      pickupQuantity: '1000',
      deliveryQuantity: '1100',
    })
    expect(result.draftValues.lineItems[1]).toMatchObject({
      destinationName: '成都',
      vehicleNumber: '川AU5125',
      driverName: '古富勇',
      driverPhone: '15983242166',
      driverIdCard: '513902198510198530',
      deliveryQuantity: '1000',
    })
    expect(resolved.deliveryDocuments).toHaveLength(2)
    expect(resolved.deliveryDocuments[0]).toMatchObject({
      destinationName: '兰州',
      vehicleNumber: '辽PG3486',
      driverPhone: '18525759279',
      deliveryQuantity: '1100',
    })
    expect(resolved.deliveryDocuments[1]).toMatchObject({
      destinationName: '成都',
      vehicleNumber: '川AU5125',
      driverPhone: '15983242166',
      deliveryQuantity: '1000',
    })
  })

  it('keeps the same field-label variants working in single-vehicle mode', () => {
    const result = recognizeDraftFromRawInput(
      bootstrap,
      createDraftWithSelectedProduct('product-butter'),
      `路线：青岛-徐州
车牌号：鲁BH3059
驾驶员姓名：齐成建
司机电话：18663574696
司机身份证号：371522198510295117
提货件数：875
本车实装800件，需要换纸箱75个`,
    )

    expect(result.draftValues).toMatchObject({
      originName: '青岛',
      destinationName: '徐州',
      vehicleNumber: '鲁BH3059',
      driverName: '齐成建',
      driverPhone: '18663574696',
      driverIdCard: '371522198510295117',
      pickupQuantity: '800',
      deliveryQuantity: '875',
    })
  })

  it('does not derive a driver phone from a receiver phone or ID card', () => {
    const single = recognizeDraftFromRawInput(
      bootstrap,
      createDraftWithSelectedProduct('product-butter'),
      `路线：青岛-徐州
收货电话：19300000001
身份证号码：211422199010055859
件数：875`,
    )
    const multi = recognizeDraftFromRawInput(
      bootstrap,
      createDraftWithSelectedProduct('product-butter'),
      `第1车：
路线：重庆-兰州
收货电话：19300000001
身份证号码：211422199010055859
件数：1100

第2车：
路线：重庆-成都
身份证号码：513902198510198530
件数：1000`,
    )

    expect(single.draftValues.driverPhone).toBe('')
    expect(single.draftValues.lineItems[0].driverPhone).toBe('')
    expect(multi.draftValues.lineItems[0].driverPhone).toBe('')
    expect(multi.draftValues.lineItems[1].driverPhone).toBe('')
  })

  it.each([5, 5, 4, 4, 3, 3, 2, 2, 1, 1].map((vehicleCount, caseIndex) => ({
    caseIndex,
    vehicleCount,
  })))('keeps frontend recognition aligned for acceptance case $caseIndex with $vehicleCount vehicle(s)', ({
    caseIndex,
    vehicleCount,
  }) => {
    const destinations = ['徐州', '苏州', '南京', '杭州', '合肥']
    const driverNames = ['赵晨阳', '钱宇航', '孙嘉诚', '李文博', '周浩然']
    const vehicles = Array.from({ length: vehicleCount }, (_, vehicleIndex) => ({
      batch: `202608${String(vehicleIndex + 1).padStart(2, '0')} ${900 + caseIndex * 100 + vehicleIndex * 37} 袋\n202609${String(vehicleIndex + 1).padStart(2, '0')} ${vehicleIndex + 1} 袋`,
      deliveryQuantity: String(900 + caseIndex * 100 + vehicleIndex * 37),
      destinationName: destinations[vehicleIndex],
      driverName: driverNames[vehicleIndex],
      driverPhone: `138${String(caseIndex * 10 + vehicleIndex).padStart(8, '0')}`,
      vehicleNumber: `鲁${String.fromCharCode(65 + caseIndex)}${String(10000 + caseIndex * 10 + vehicleIndex)}`,
    }))
    const blocks = vehicles.map((vehicle, vehicleIndex) => `提货日期：2026/08/${String(caseIndex + 1).padStart(2, '0')}
起止地：天津-${vehicle.destinationName}
车号：${vehicle.vehicleNumber}
车型：13米箱车
装运数量：${vehicle.deliveryQuantity}件
司机姓名：${vehicle.driverName}
电话：${vehicle.driverPhone}
身份证：37010219900101${String(caseIndex * 10 + vehicleIndex).padStart(4, '0')}
批次：${vehicle.batch.replace('\n', '；')}`)
    const rawInput = vehicleCount === 1
      ? blocks[0]
      : blocks.map((block, vehicleIndex) => `第${vehicleIndex + 1}车：\n${block}`).join('\n\n')
    const selectedProductDraft = createDraftWithSelectedProduct('product-butter')
    const baseDraft = vehicleCount === 1
      ? {
          ...selectedProductDraft,
          lineItems: selectedProductDraft.lineItems.map((lineItem, index) => ({
            ...lineItem,
            productId: index === 0 ? 'product-butter' : '',
          })),
        }
      : selectedProductDraft
    const result = recognizeDraftFromRawInput(bootstrap, baseDraft, rawInput)
    const resolved = resolveDocument(bootstrap, result.draftValues)

    expect(resolved.deliveryDocuments).toHaveLength(vehicleCount)
    vehicles.forEach((vehicle, vehicleIndex) => {
      expect(result.draftValues.lineItems[vehicleIndex]).toMatchObject({
        batch: vehicle.batch,
        deliveryQuantity: vehicle.deliveryQuantity,
        driverName: vehicle.driverName,
        driverPhone: vehicle.driverPhone,
        vehicleNumber: vehicle.vehicleNumber,
      })
      expect(resolved.deliveryDocuments[vehicleIndex]).toMatchObject({
        deliveryQuantity: vehicle.deliveryQuantity,
        destinationName: vehicle.destinationName,
        driverName: vehicle.driverName,
        driverPhone: vehicle.driverPhone,
        vehicleNumber: vehicle.vehicleNumber,
      })
      expect(resolved.deliveryDocuments[vehicleIndex].lineItems[0]?.batch).toBe(vehicle.batch)
    })
  })

  it('uses the unified selected product when multi-vehicle pasted text omits product labels', () => {
    const currentDraft = {
      ...createBlankDraftValues(bootstrap, new Date('2026-04-27T12:00:00+08:00')),
      customerId: 'customer-tastient',
      productId: 'product-butter',
      lineItems: [
        { ...createEmptyLineItem(), productId: 'product-butter' },
        { ...createEmptyLineItem(), productId: 'product-cheese' },
        createEmptyLineItem(),
        createEmptyLineItem(),
        createEmptyLineItem(),
      ],
    }
    const result = recognizeDraftFromRawInput(
      bootstrap,
      currentDraft,
      `第1车：
送达仓：徐州
车号：鲁BH3059
装运数量：1875件

第2车：
送达仓：南京
车号：鲁BH3060
装运数量：1200件`,
    )

    expect(result.draftValues.lineItems[0]).toMatchObject({
      productId: 'product-butter',
      receiverWarehouseName: '徐州',
      vehicleNumber: '鲁BH3059',
      deliveryQuantity: '1875',
    })
    expect(result.draftValues.lineItems[1]).toMatchObject({
      productId: 'product-butter',
      receiverWarehouseName: '南京',
      vehicleNumber: '鲁BH3060',
      deliveryQuantity: '1200',
    })
    expect(result.warnings).not.toContain('产品：')
  })

  it('keeps multiple recognized cargos on their parsed vehicle and resolves each product independently', () => {
    const result = recognizeDraftFromRawInput(
      bootstrap,
      createDraftWithSelectedProduct('product-butter'),
      `第1车：
车号：鲁BH3059
车型：13米箱车
司机姓名：李德彬
货物1：
产品：起酥油
装运数量：100件
批次：20260101 100 袋
货物2：
产品：安佳奶油芝士（12kg/箱）
装运数量：100件
批次：20260102 100 袋`,
    )

    expect(result.draftValues.lineItems[0]).toMatchObject({
      vehicleKey: 'vehicle-1',
      productId: 'product-butter',
      vehicleNumber: '鲁BH3059',
      deliveryQuantity: '100',
      deliveryTonnage: '1.6吨',
      batch: '20260101 100 袋',
    })
    expect(result.draftValues.lineItems[1]).toMatchObject({
      vehicleKey: 'vehicle-1',
      productId: 'product-cheese',
      vehicleNumber: '鲁BH3059',
      deliveryQuantity: '100',
      deliveryTonnage: '1.2吨',
      batch: '20260102 100 袋',
    })
  })

  it('preserves an existing cargo when its explicit recognition slot is empty', () => {
    const currentDraft = createDraftWithSelectedProduct('product-butter')
    currentDraft.lineItems[0] = {
      ...currentDraft.lineItems[0],
      vehicleKey: 'vehicle-1',
      deliveryQuantity: '77',
      isDeliveryQuantityManual: true,
    }

    const result = recognizeDraftFromRawInput(
      bootstrap,
      currentDraft,
      `第1车：
货物1：

货物2：
产品：奶油芝士
装运数量：50件
批次：ONLY-SECOND`,
    )

    expect(result.draftValues.lineItems[0]).toMatchObject({
      vehicleKey: 'vehicle-1',
      deliveryQuantity: '77',
      isDeliveryQuantityManual: true,
    })
    expect(result.draftValues.lineItems[1]).toMatchObject({
      vehicleKey: 'vehicle-1',
      productId: 'product-cheese',
      deliveryQuantity: '50',
      batch: 'ONLY-SECOND',
    })
  })

  it('does not fill an empty vehicle type from the next labeled field', () => {
    const result = recognizeDraftFromRawInput(
      bootstrap,
      createBlankDraftValues(bootstrap, new Date('2026-04-27T12:00:00+08:00')),
      `客户：塔斯汀
产品：紫维艺
日期：4月2日
起止地：青岛-徐州
车号：
车型：
装运数量：1875件
司机姓名：李德彬
电话：15376122555
身份证：372926198610073915
运价：待定
批次：20260101 100 袋；20260102 94 袋`,
    )

    expect(result.draftValues.vehicleNumber).toBe('')
    expect(result.draftValues.vehicleType).toBe('')
    expect(result.draftValues.lineItems[0].vehicleType).toBe('')
    expect(result.draftValues.shipmentQuantity).toBe('1875')
    expect(result.draftValues.lineItems[0].shipmentQuantity).toBe('1875')
    expect(result.draftValues.driverName).toBe('李德彬')
    expect(result.draftValues.driverIdCard).toBe('372926198610073915')
    expect(result.draftValues.lineItems[0].driverIdCard).toBe('372926198610073915')
  })
})
