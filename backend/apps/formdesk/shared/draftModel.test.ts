import { describe, expect, it } from 'vitest'

import {
  applyCustomerServiceCompanyDefaults,
  createBlankDraftValues,
  createEmptyLineItem,
  getDraftExportMissingFields,
  getDraftAttentionMissingFields,
  syncDraftFromLineItems,
  findReceiverWarehouseMatch,
} from './draftModel'
import type { BootstrapPayload, DraftFormValues } from './types'

function createBootstrapForUser(username: string, name: string): BootstrapPayload {
  return {
    currentUser: {
      id: `user-${username}`,
      username,
      role: 'user',
      name,
      phone: '',
      createdAt: '',
      updatedAt: '',
    },
    customerHeaderDefaults: {
      'customer-tastient': { pickupServiceCompanyId: 'service-giverny', deliveryServiceCompanyId: 'service-giverny' },
      'customer-zhengxin': { pickupServiceCompanyId: 'service-nanjing-hengwei', deliveryServiceCompanyId: 'service-hengwei-shichuang' },
    },
    masterData: {
      customers: [
        { id: 'customer-tastient', name: '塔斯汀餐饮管理有限公司', shortName: '塔斯汀' },
        {
          id: 'customer-zhengxin',
          name: '正新集团',
          shortName: '正新',
          pickupServiceCompanyId: 'service-nanjing-hengwei',
          deliveryServiceCompanyId: 'service-hengwei-shichuang',
        },
      ],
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
          aliasName: '起酥油',
          specification: '16kg/箱',
          unit: '箱',
          requiresContract: true,
        },
      ],
      contracts: [],
      warehouses: [],
    },
    documentDefaults: {
      operatorName: name,
      operatorPhone: '',
    },
    signingPresets: [],
  }
}

function createQuantityDraft(overrides: Partial<DraftFormValues> = {}): DraftFormValues {
  const bootstrap = createBootstrapForUser('jessie', 'Jessie')
  const draft = createBlankDraftValues(bootstrap)

  return {
    ...draft,
    productId: 'product-butter',
    lineItems: [
      {
        ...createEmptyLineItem(),
        productId: 'product-butter',
      },
    ],
    ...overrides,
  }
}

describe('createBlankDraftValues', () => {
  it('prefills Jessie drafts with Giverny and Tastient while keeping fields editable', () => {
    const draft = createBlankDraftValues(createBootstrapForUser('jessie', 'Jessie'))

    expect(draft.serviceCompanyId).toBe('service-giverny')
    expect(draft.pickupStampEnabled).toBe(true)
    expect(draft.deliveryStampEnabled).toBe(true)
    expect(draft.customerId).toBe('customer-tastient')

    const manuallyChanged = {
      ...draft,
      serviceCompanyId: 'service-hengwei-shichuang',
      customerId: 'customer-zhengxin',
    }

    expect(manuallyChanged.serviceCompanyId).toBe('service-hengwei-shichuang')
    expect(manuallyChanged.customerId).toBe('customer-zhengxin')
  })

  it('prefills Li Zizhao drafts with Hengwei Shichuang and Zhengxin', () => {
    const draft = createBlankDraftValues(createBootstrapForUser('lizizhao', '李子钊'))

    expect(draft.serviceCompanyId).toBe('service-hengwei-shichuang')
    expect(draft.pickupServiceCompanyId).toBe('service-nanjing-hengwei')
    expect(draft.deliveryServiceCompanyId).toBe('service-hengwei-shichuang')
    expect(draft.customerId).toBe('customer-zhengxin')
  })

  it('prefills drafts from account customer permissions for configured business owners', () => {
    const bootstrap = createBootstrapForUser('operator', '业务员')
    bootstrap.currentUser.customerIds = ['customer-zhengxin']

    const draft = createBlankDraftValues(bootstrap)

    expect(draft.customerId).toBe('customer-zhengxin')
    expect(draft.pickupServiceCompanyId).toBe('service-nanjing-hengwei')
    expect(draft.deliveryServiceCompanyId).toBe('service-hengwei-shichuang')
    expect(draft.serviceCompanyId).toBe('service-hengwei-shichuang')
  })
})

describe('getDraftExportMissingFields', () => {
  it('uses the consignee label for a missing receiver and clears it when supplied', () => {
    const draft = createQuantityDraft({ receiverName: '' })

    expect(getDraftExportMissingFields(draft)).toContain('收货人')
    expect(getDraftExportMissingFields(draft)).not.toContain('接收人')
    expect(getDraftExportMissingFields({ ...draft, receiverName: '验收收货人' })).not.toContain('收货人')
  })

  it('requires the upstream contract number without treating customer receiving time as required', () => {
    const draft = createBlankDraftValues(createBootstrapForUser('jessie', 'Jessie'))

    expect(getDraftExportMissingFields(draft)).toContain('合同编号')
    expect(getDraftExportMissingFields(draft)).not.toContain('客户收货时间')
  })

  it('allows blank contracts only when every selected product is configured as no-contract', () => {
    const bootstrap = createBootstrapForUser('jessie', 'Jessie')
    bootstrap.masterData.products[0].requiresContract = false
    const noContractDraft = createQuantityDraft({ upstreamContractNumber: '' })

    expect(getDraftExportMissingFields(noContractDraft, bootstrap.masterData.products)).not.toContain('合同编号')

    bootstrap.masterData.products.push({
      id: 'product-contract',
      officialName: '合同采购产品',
      aliasName: '',
      specification: '10kg/箱',
      unit: '箱',
      requiresContract: true,
    })
    const mixedDraft = {
      ...noContractDraft,
      lineItems: [
        ...noContractDraft.lineItems,
        { ...createEmptyLineItem(), productId: 'product-contract' },
      ],
    }

    expect(getDraftExportMissingFields(mixedDraft, bootstrap.masterData.products)).toContain('合同编号')
  })
})

describe('syncDraftFromLineItems quantity splits', () => {
  it('normalizes legacy shipment quantity into matching pickup and delivery quantities', () => {
    const bootstrap = createBootstrapForUser('jessie', 'Jessie')
    const draft = createQuantityDraft({
      shipmentQuantity: '1875',
      lineItems: [
        {
          ...createEmptyLineItem(),
          productId: 'product-butter',
          shipmentQuantity: '1875',
        },
      ],
    })

    const synced = syncDraftFromLineItems(draft, bootstrap)

    expect(synced.shipmentQuantity).toBe('1875')
    expect(synced.pickupQuantity).toBe('1875')
    expect(synced.deliveryQuantity).toBe('1875')
    expect(synced.pickupTonnage).toBe('30吨')
    expect(synced.deliveryTonnage).toBe('30吨')
    expect(synced.lineItems[0]).toMatchObject({
      pickupQuantity: '1875',
      deliveryQuantity: '1875',
      pickupTonnage: '30吨',
      deliveryTonnage: '30吨',
    })
  })

  it('keeps delivery quantities linked to pickup quantities until delivery is manually edited', () => {
    const bootstrap = createBootstrapForUser('jessie', 'Jessie')
    const initial = syncDraftFromLineItems(
      createQuantityDraft({
        lineItems: [
          {
            ...createEmptyLineItem(),
            productId: 'product-butter',
            pickupQuantity: '1875',
          },
        ],
      }),
      bootstrap,
    )

    const synced = syncDraftFromLineItems(
      {
        ...initial,
        lineItems: [
          {
            ...initial.lineItems[0],
            pickupQuantity: '2000',
          },
        ],
      },
      bootstrap,
    )

    expect(synced.lineItems[0].pickupQuantity).toBe('2000')
    expect(synced.lineItems[0].deliveryQuantity).toBe('2000')
    expect(synced.lineItems[0].pickupTonnage).toBe('32吨')
    expect(synced.lineItems[0].deliveryTonnage).toBe('32吨')
  })

  it('preserves manually split delivery quantities and tonnage', () => {
    const bootstrap = createBootstrapForUser('jessie', 'Jessie')
    const synced = syncDraftFromLineItems(
      createQuantityDraft({
        lineItems: [
          {
            ...createEmptyLineItem(),
            productId: 'product-butter',
            pickupQuantity: '1875',
            deliveryQuantity: '1800',
            deliveryTonnage: '28.8吨',
            isDeliveryQuantityManual: true,
            isDeliveryTonnageManual: true,
          },
        ],
      }),
      bootstrap,
    )

    expect(synced.lineItems[0].pickupQuantity).toBe('1875')
    expect(synced.lineItems[0].deliveryQuantity).toBe('1800')
    expect(synced.lineItems[0].pickupTonnage).toBe('30吨')
    expect(synced.lineItems[0].deliveryTonnage).toBe('28.8吨')
  })

  it('calculates delivery tonnage from manually split delivery quantity', () => {
    const bootstrap = createBootstrapForUser('jessie', 'Jessie')
    const synced = syncDraftFromLineItems(
      createQuantityDraft({
        lineItems: [
          {
            ...createEmptyLineItem(),
            productId: 'product-butter',
            pickupQuantity: '1800',
            deliveryQuantity: '1875',
            isDeliveryQuantityManual: true,
          },
        ],
      }),
      bootstrap,
    )

    expect(synced.lineItems[0].pickupQuantity).toBe('1800')
    expect(synced.lineItems[0].deliveryQuantity).toBe('1875')
    expect(synced.lineItems[0].pickupTonnage).toBe('28.8吨')
    expect(synced.lineItems[0].deliveryTonnage).toBe('30吨')
  })

  it('does not overwrite manually edited pickup or delivery tonnage', () => {
    const bootstrap = createBootstrapForUser('jessie', 'Jessie')
    const synced = syncDraftFromLineItems(
      createQuantityDraft({
        lineItems: [
          {
            ...createEmptyLineItem(),
            productId: 'product-butter',
            pickupQuantity: '1875',
            deliveryQuantity: '1800',
            pickupTonnage: '29.5吨',
            deliveryTonnage: '28吨',
            isPickupTonnageManual: true,
            isDeliveryQuantityManual: true,
            isDeliveryTonnageManual: true,
          },
        ],
      }),
      bootstrap,
    )

    expect(synced.lineItems[0].pickupTonnage).toBe('29.5吨')
    expect(synced.lineItems[0].deliveryTonnage).toBe('28吨')
  })
})

describe('getDraftAttentionMissingFields', () => {
  it('keeps receiving contact labels consistent without making them export requirements', () => {
    const draft = createQuantityDraft({ receiverPhone: '', receiverAddress: '' })
    expect(getDraftAttentionMissingFields(draft)).toEqual(expect.arrayContaining(['收货电话', '收货地址']))
    expect(getDraftExportMissingFields(draft)).not.toContain('收货电话')
    expect(getDraftExportMissingFields(draft)).not.toContain('收货地址')
    const completed = getDraftAttentionMissingFields({ ...draft, receiverPhone: '13800000000', receiverAddress: '验收地址' })
    expect(completed).not.toContain('收货电话')
    expect(completed).not.toContain('收货地址')
  })
})

describe('个人客户默认', () => {
  it('未配置时不继承共享默认或上一客户抬头，保留其他草稿内容', () => {
    const bootstrap = createBootstrapForUser('operator', '测试用户')
    bootstrap.customerHeaderDefaults = {}
    const draft = { ...createBlankDraftValues(bootstrap), customerId: 'customer-zhengxin', pickupServiceCompanyId: 'service-giverny', deliveryServiceCompanyId: 'service-giverny', serviceCompanyId: 'service-giverny', receiverName: '保留草稿' }
    const result = applyCustomerServiceCompanyDefaults(draft, bootstrap)
    expect(result.pickupServiceCompanyId).toBe('')
    expect(result.deliveryServiceCompanyId).toBe('')
    expect(result.serviceCompanyId).toBe('')
    expect(result.receiverName).toBe('保留草稿')
    expect(draft.pickupServiceCompanyId).toBe('service-giverny')
  })

  it('隐藏或失效默认留空且不会用另一侧抬头替补', () => {
    const bootstrap = createBootstrapForUser('operator', '测试用户')
    bootstrap.hiddenServiceCompanyIds = ['service-nanjing-hengwei']
    const draft = { ...createBlankDraftValues(bootstrap), customerId: 'customer-zhengxin' }
    const result = applyCustomerServiceCompanyDefaults(draft, bootstrap)
    expect(result.pickupServiceCompanyId).toBe('')
    expect(result.deliveryServiceCompanyId).toBe('service-hengwei-shichuang')
    expect(result.serviceCompanyId).toBe('')
  })
})

it('matches the 库 suffix without broadening customer scope or resolving ambiguity', () => {
  const b = createBootstrapForUser('test', 'Synthetic')
  const warehouse = {id:'nanchang',customerId:'customer-tastient',warehouseName:'南昌仓',destinationName:'南昌',receiverName:'示例',receiverPhone:'示例',receiverAddress:'示例'}
  b.masterData.warehouses = [warehouse]
  expect(findReceiverWarehouseMatch(b,'customer-tastient','南昌库')?.id).toBe('nanchang')
  expect(findReceiverWarehouseMatch(b,'other','南昌库')).toBeNull()
  b.masterData.warehouses.push({...warehouse,id:'second'})
  expect(findReceiverWarehouseMatch(b,'customer-tastient','南昌库')).toBeNull()
})
