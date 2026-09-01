import { describe, expect, it } from 'vitest'

import { resolveDocument } from './documentResolver'
import type { BootstrapPayload, DraftFormValues } from './types'

const bootstrap: BootstrapPayload = {
  currentUser: {
    id: 'user-1',
    username: 'chen',
    role: 'user',
    name: '陈经理',
    phone: '13800000000',
    createdAt: '2026-04-27T00:00:00.000Z',
    updatedAt: '2026-04-27T00:00:00.000Z',
  },
  masterData: {
    customers: [{ id: 'customer-tastient', name: '塔斯汀餐饮管理有限公司', shortName: '塔斯汀' }],
    upstreamCompanies: [
      { id: 'upstream-xingshuangyao', name: '星双耀食品供应链有限公司', shortName: '星双耀' },
    ],
    serviceCompanies: [
      { id: 'service-giverny', name: '吉维尼（上海）实业发展有限公司', shortName: '吉维尼' },
      {
        id: 'service-nanjing-hengwei',
        name: '南京恒伟供应链管理有限公司',
        shortName: '南京恒伟',
      },
      {
        id: 'service-hengwei-shichuang',
        name: '恒伟实创（上海）食品科技有限公司',
        shortName: '恒伟实创',
      },
    ],
    products: [
      {
        id: 'product-butter',
        officialName: '维艺起酥油',
        aliasName: '维益起酥油-16kg',
        specification: '16kg/箱',
        unit: '箱',
        requiresContract: true,
      },
    ],
    contracts: [],
    warehouses: [],
  },
  documentDefaults: {
    operatorName: '陈经理',
    operatorPhone: '13800000000',
  },
  signingPresets: [
    {
      id: 'preset-signature',
      kind: 'signature',
      name: '默认签名',
      imageData: 'data:image/svg+xml,%3Csvg%3E%3C/svg%3E',
      isDefault: true,
    },
  ],
}

const draft: DraftFormValues = {
  serviceCompanyId: 'service-giverny',
  customerId: 'customer-tastient',
  productId: 'product-butter',
  upstreamCompanyName: '星双耀食品供应链有限公司',
  pickupWarehouseName: '天津仓',
  originName: '天津',
  destinationName: '武汉',
  receiverWarehouseName: '武汉冷链仓',
  receiverName: '王丽',
  receiverPhone: '13900000000',
  receiverAddress: '武汉市东西湖区冷链物流园',
  vehicleNumber: '沪A12345',
  vehicleType: '冷藏车',
  driverName: '李强',
  driverPhone: '13700000000',
  driverIdCard: '310101199001011234',
  pickupDate: '2026-04-27',
  shippingDate: '2026-04-27',
  arrivalDate: '2026-04-28',
  fillDate: '2026-04-27',
  pickupTonnage: '30吨',
  deliveryTonnage: '30吨',
  pickupQuantity: '1875',
  deliveryQuantity: '1875',
  shipmentQuantity: '1875',
  batch: '20260101 100 袋',
  upstreamContractNumber: 'UP-2026-001',
  downstreamContractNumber: 'DOWN-2026-001',
  customerReceivingTime: '上午收货',
  pickupNotes: '注意温控',
  deliveryNotes: '到仓联系接收人',
  lineItems: [
    {
      productId: 'product-butter',
      vehicleNumber: '沪A12345',
      vehicleType: '冷藏车',
      driverName: '李强',
      driverPhone: '13700000000',
      driverIdCard: '310101199001011234',
      pickupTonnage: '30吨',
      deliveryTonnage: '30吨',
      pickupQuantity: '1875',
      deliveryQuantity: '1875',
      shipmentQuantity: '1875',
      batch: '20260101 100 袋',
      pickupNotes: '注意温控',
    },
  ],
}

describe('resolveDocument', () => {
  it('resolves remembered customer, service company and product with free text transport fields', () => {
    const resolved = resolveDocument(bootstrap, draft)

    expect(resolved.pickupDocument.serviceCompanyName).toBe('吉维尼（上海）实业发展有限公司')
    expect(resolved.pickupDocument.upstreamCompanyName).toBe('星双耀食品供应链有限公司')
    expect(resolved.pickupDocument.productName).toBe('维艺起酥油')
    expect(resolved.deliveryDocument.customerName).toBe('塔斯汀餐饮管理有限公司')
    expect(resolved.deliveryDocument.receiverWarehouseName).toBe('武汉冷链仓')
    expect(resolved.deliveryDocument.lineItems).toHaveLength(5)
  })

  it('resolves separate pickup and delivery service companies', () => {
    const resolved = resolveDocument(bootstrap, {
      ...draft,
      pickupServiceCompanyId: 'service-nanjing-hengwei',
      deliveryServiceCompanyId: 'service-hengwei-shichuang',
    })

    expect(resolved.pickupDocument.serviceCompanyName).toBe('南京恒伟供应链管理有限公司')
    expect(resolved.deliveryDocument.serviceCompanyName).toBe('恒伟实创（上海）食品科技有限公司')
  })

  it('resolves separate pickup and delivery line quantities for the two documents', () => {
    const resolved = resolveDocument(bootstrap, {
      ...draft,
      pickupTonnage: '30吨',
      deliveryTonnage: '28.8吨',
      pickupQuantity: '1875',
      deliveryQuantity: '1800',
      shipmentQuantity: '1875',
      lineItems: [
        {
          ...draft.lineItems[0],
          pickupTonnage: '30吨',
          deliveryTonnage: '28.8吨',
          pickupQuantity: '1875',
          deliveryQuantity: '1800',
          shipmentQuantity: '1875',
          isDeliveryQuantityManual: true,
          isDeliveryTonnageManual: true,
        },
      ],
    })

    expect(resolved.pickupDocument.pickupTonnage).toBe('30吨')
    expect(resolved.pickupDocument.pickupQuantity).toBe('1875')
    expect(resolved.pickupDocument.lineItems[0]).toMatchObject({
      pickupTonnage: '30吨',
      pickupQuantity: '1875',
    })
    expect(resolved.deliveryDocument.deliveryTonnage).toBe('28.8吨')
    expect(resolved.deliveryDocument.deliveryQuantity).toBe('1800')
    expect(resolved.deliveryDocument.totalShipmentQuantity).toBe('1800')
    expect(resolved.deliveryDocument.lineItems[0]).toMatchObject({
      deliveryTonnage: '28.8吨',
      deliveryQuantity: '1800',
    })
  })

  it('keeps driver ID cards in pickup documents and redacts them from delivery documents', () => {
    const resolved = resolveDocument(bootstrap, draft)

    expect(resolved.pickupDocument.driverIdCard).toBe('310101199001011234')
    expect(resolved.deliveryDocument.driverIdCard).toBe('/')
    expect(resolved.pickupDocument.lineItems[0].driverIdCard).toBe('310101199001011234')
    expect(resolved.deliveryDocument.lineItems[0].driverIdCard).toBe('/')
  })

  it('keeps batches and remarks on each resolved detail line', () => {
    const resolved = resolveDocument(bootstrap, {
      ...draft,
      batch: '全局批次',
      deliveryNotes: '全局备注',
      lineItems: [
        {
          ...draft.lineItems[0],
          batch: '第一车批次',
          pickupNotes: '第一车备注',
          deliveryNotes: '第一车送货备注',
        },
        {
          ...draft.lineItems[0],
          vehicleNumber: '沪A54321',
          driverName: '王强',
          pickupQuantity: '1000',
          deliveryQuantity: '1000',
          shipmentQuantity: '1000',
          batch: '第二车批次',
          pickupNotes: '第二车备注',
          deliveryNotes: '第二车送货备注',
        },
      ],
    })

    expect(resolved.deliveryDocument.lineItems[0]).toMatchObject({
      batch: '第一车批次',
      pickupNotes: '第一车备注',
      deliveryNotes: '第一车送货备注',
    })
    expect(resolved.deliveryDocuments[1].lineItems[0]).toMatchObject({
      batch: '第二车批次',
      pickupNotes: '第二车备注',
      deliveryNotes: '第二车送货备注',
    })
  })

  it('groups explicitly keyed goods by vehicle while preserving their order and batches', () => {
    const resolved = resolveDocument(bootstrap, {
      ...draft,
      lineItems: [
        {
          ...draft.lineItems[0],
          vehicleKey: 'vehicle-a',
          vehicleNumber: '沪A12345',
          batch: 'A-1；A-2',
          pickupQuantity: '1000',
          deliveryQuantity: '1000',
          shipmentQuantity: '1000',
        },
        {
          ...draft.lineItems[0],
          vehicleKey: 'vehicle-a',
          vehicleNumber: '沪A12345',
          batch: 'A-3\nA-4',
          pickupQuantity: '500',
          deliveryQuantity: '500',
          shipmentQuantity: '500',
        },
        {
          ...draft.lineItems[0],
          vehicleKey: 'vehicle-b',
          vehicleNumber: '沪A54321',
          driverName: '王强',
          batch: 'B-1；B-2',
          pickupQuantity: '800',
          deliveryQuantity: '800',
          shipmentQuantity: '800',
        },
      ],
    })

    expect(resolved.deliveryDocuments).toHaveLength(2)
    expect(resolved.deliveryDocuments[0]).toMatchObject({
      vehicleNumber: '沪A12345',
      totalShipmentQuantity: '1500',
    })
    expect(resolved.deliveryDocuments[0].lineItems.slice(0, 2)).toMatchObject([
      { batch: 'A-1；A-2', vehicleNumber: '沪A12345' },
      { batch: 'A-3\nA-4', vehicleNumber: '沪A12345' },
    ])
    expect(resolved.deliveryDocuments[1]).toMatchObject({
      vehicleNumber: '沪A54321',
      totalShipmentQuantity: '800',
    })
    expect(resolved.deliveryDocuments[1].lineItems[0].batch).toBe('B-1；B-2')
    expect(resolved.deliveryDocuments[1].lineItems.map((item) => item.batch)).not.toContain('A-1；A-2')
  })

  it('rejects conflicting shared vehicle fields for explicitly grouped goods', () => {
    expect(() => resolveDocument(bootstrap, {
      ...draft,
      lineItems: [
        { ...draft.lineItems[0], vehicleKey: 'vehicle-a', batch: 'A-1', deliveryQuantity: '1000', shipmentQuantity: '1000' },
        { ...draft.lineItems[0], vehicleKey: 'vehicle-a', vehicleNumber: '沪A54321', batch: 'A-2', deliveryQuantity: '500', shipmentQuantity: '500' },
      ],
    })).toThrow('同一车辆的共同字段不一致：车号')
  })

  it('keeps unkeyed legacy detail rows as separate delivery documents', () => {
    const resolved = resolveDocument(bootstrap, {
      ...draft,
      lineItems: [
        { ...draft.lineItems[0], batch: '旧草稿第一行', deliveryQuantity: '1000', shipmentQuantity: '1000' },
        { ...draft.lineItems[0], vehicleNumber: '沪A54321', batch: '旧草稿第二行', deliveryQuantity: '800', shipmentQuantity: '800' },
      ],
    })

    expect(resolved.deliveryDocuments).toHaveLength(2)
    expect(resolved.deliveryDocuments.map((document) => document.lineItems[0].batch)).toEqual([
      '旧草稿第一行',
      '旧草稿第二行',
    ])
  })

  it('splits delivery documents for each loaded vehicle even when delivery fields are shared', () => {
    const resolved = resolveDocument(bootstrap, {
      ...draft,
      destinationName: '西安',
      receiverWarehouseName: '西安仓',
      receiverName: '刘亚彬',
      receiverPhone: '13592511662',
      receiverAddress: '陕西省咸阳市泾阳县王桥镇鑫康现代农业园区',
      lineItems: [
        {
          ...draft.lineItems[0],
          vehicleNumber: '陕B3217挂',
          driverName: '温永杰',
          driverPhone: '13514729809',
          pickupTonnage: '24吨',
          deliveryTonnage: '24吨',
          pickupQuantity: '1500',
          deliveryQuantity: '1500',
          shipmentQuantity: '1500',
          pickupNotes: '随货coa',
        },
        {
          ...draft.lineItems[0],
          vehicleNumber: '豫K02272',
          vehicleType: '6.8米高栏',
          driverName: '崔斯睿',
          driverPhone: '15503919013',
          pickupTonnage: '11.2吨',
          deliveryTonnage: '11.2吨',
          pickupQuantity: '700',
          deliveryQuantity: '700',
          shipmentQuantity: '700',
          pickupNotes: '随货coa',
        },
      ],
    })

    expect(resolved.deliveryDocuments).toHaveLength(2)
    expect(resolved.deliveryDocuments.map((document) => document.receiverWarehouseName)).toEqual(['西安仓', '西安仓'])
    expect(resolved.deliveryDocuments.map((document) => document.totalShipmentQuantity)).toEqual(['1500', '700'])
    expect(resolved.deliveryDocuments[0].lineItems[0]).toMatchObject({
      vehicleNumber: '陕B3217挂',
      deliveryQuantity: '1500',
    })
    expect(resolved.deliveryDocuments[0].lineItems[1].productName).toBe('/')
    expect(resolved.deliveryDocuments[1].lineItems[0]).toMatchObject({
      vehicleNumber: '豫K02272',
      deliveryQuantity: '700',
    })
  })

  it('splits delivery documents by line-level destinations while keeping one pickup document', () => {
    const resolved = resolveDocument(bootstrap, {
      ...draft,
      destinationName: '武汉',
      receiverWarehouseName: '武汉冷链仓',
      lineItems: [
        {
          ...draft.lineItems[0],
          destinationName: '徐州',
          receiverWarehouseName: '徐州冷链仓',
          receiverName: '徐州收货人',
          receiverPhone: '13900000001',
          receiverAddress: '徐州市冷链园',
          customerReceivingTime: '上午收货',
          pickupQuantity: '1000',
          deliveryQuantity: '1000',
          shipmentQuantity: '1000',
        } as DraftFormValues['lineItems'][number],
        {
          ...draft.lineItems[0],
          vehicleNumber: '沪A54321',
          driverName: '王强',
          destinationName: '苏州',
          receiverWarehouseName: '苏州冷链仓',
          receiverName: '苏州收货人',
          receiverPhone: '13900000002',
          receiverAddress: '苏州市冷链园',
          customerReceivingTime: '下午收货',
          pickupQuantity: '875',
          deliveryQuantity: '875',
          shipmentQuantity: '875',
          batch: '第二车批次',
        } as DraftFormValues['lineItems'][number],
      ],
    })
    const deliveryDocuments = resolved.deliveryDocuments

    expect(resolved.pickupDocument.lineItems[0].deliveryQuantity).toBe('1000')
    expect(resolved.pickupDocument.lineItems[1].deliveryQuantity).toBe('875')
    expect(deliveryDocuments).toHaveLength(2)
    expect(deliveryDocuments[0]).toMatchObject({
      destinationName: '徐州',
      receiverWarehouseName: '徐州冷链仓',
      receiverName: '徐州收货人',
      totalShipmentQuantity: '1000',
    })
    expect(deliveryDocuments[0].lineItems[0]).toMatchObject({
      vehicleNumber: '沪A12345',
      deliveryQuantity: '1000',
    })
    expect(deliveryDocuments[0].lineItems[1].productName).toBe('/')
    expect(deliveryDocuments[1]).toMatchObject({
      destinationName: '苏州',
      receiverWarehouseName: '苏州冷链仓',
      receiverName: '苏州收货人',
      totalShipmentQuantity: '875',
    })
    expect(resolved.deliveryDocument.destinationName).toBe('徐州')
  })

  it('does not create delivery documents for empty vehicle rows that only inherit the selected product', () => {
    const resolved = resolveDocument(bootstrap, {
      ...draft,
      lineItems: [
        {
          ...draft.lineItems[0],
          destinationName: '徐州',
          receiverWarehouseName: '徐州冷链仓',
          pickupQuantity: '1000',
          deliveryQuantity: '1000',
          shipmentQuantity: '1000',
        } as DraftFormValues['lineItems'][number],
        {
          productId: 'product-butter',
          vehicleNumber: '',
          vehicleType: '',
          driverName: '',
          driverPhone: '',
          driverIdCard: '',
          pickupTonnage: '',
          deliveryTonnage: '',
          pickupQuantity: '',
          deliveryQuantity: '',
          shipmentQuantity: '',
          batch: '',
          pickupNotes: '',
        } as DraftFormValues['lineItems'][number],
        {
          ...draft.lineItems[0],
          vehicleNumber: '沪A54321',
          driverName: '王强',
          destinationName: '苏州',
          receiverWarehouseName: '苏州冷链仓',
          pickupQuantity: '875',
          deliveryQuantity: '875',
          shipmentQuantity: '875',
        } as DraftFormValues['lineItems'][number],
      ],
    })

    expect(resolved.deliveryDocuments).toHaveLength(2)
    expect(resolved.deliveryDocuments.map((document) => document.destinationName)).toEqual(['徐州', '苏州'])
  })

  it('renders empty optional values as slash placeholders', () => {
    const resolved = resolveDocument(bootstrap, {
      ...draft,
      receiverPhone: '',
      receiverAddress: '',
      lineItems: [],
    })

    expect(resolved.deliveryDocument.receiverPhone).toBe('/')
    expect(resolved.deliveryDocument.receiverAddress).toBe('/')
    expect(resolved.pickupDocument.lineItems[1].productName).toBe('/')
  })

  it('carries temporary signature layers without saving document history', () => {
    const resolved = resolveDocument(bootstrap, draft, {
      pickup: [
        {
          id: 'layer-pickup-signature',
          kind: 'signature',
          name: '负责人签名',
          imageUrl: 'data:image/svg+xml,%3Csvg%3E%3C/svg%3E',
          x: 720,
          y: 54,
          width: 108,
          height: 36,
          rotation: -2,
        },
      ],
      delivery: [],
    })

    expect(resolved.pickupDocument.signatureLayers.pickup).toEqual([
      expect.objectContaining({ id: 'layer-pickup-signature', name: '负责人签名' }),
    ])
    expect(resolved.deliveryDocument.signatureLayers.pickup).toHaveLength(1)
  })
})
