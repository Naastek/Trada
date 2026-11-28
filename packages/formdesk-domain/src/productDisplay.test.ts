import { describe, expect, it } from 'vitest'
import { resolveDocument } from './documentResolver.js'
import {
  getProductFormalName,
  getProductInternalName,
  stripDuplicateSpecificationSuffix,
} from './productDisplay.js'
import { applyServiceCompanyStampLayers } from './signingLayers.js'
import type { DocumentBootstrapLike, DraftFormValues } from './documentTypes.js'

describe('productDisplay duplicate specification stripping', () => {
  it('strips trailing specification suffixes regardless of whitespace and casing', () => {
    expect(stripDuplicateSpecificationSuffix('紫维艺起酥油 16KG/箱', '16 kg/箱')).toBe('紫维艺起酥油')
    expect(stripDuplicateSpecificationSuffix('1/4细薯 12KG', '12 kg')).toBe('1/4细薯')
    expect(stripDuplicateSpecificationSuffix('新西兰两点水黄油 25KG/件', '25 kg/件')).toBe('新西兰两点水黄油')
    expect(stripDuplicateSpecificationSuffix('紫维艺起酥油（16KG/箱）', '16 kg/箱')).toBe('紫维艺起酥油')
    expect(stripDuplicateSpecificationSuffix('棕榈液油', '散装')).toBe('棕榈液油')
    expect(stripDuplicateSpecificationSuffix('16 kg/箱', '16 kg/箱')).toBe('16 kg/箱')
  })

  it('keeps formal and internal product names free of duplicated specifications in resolved documents', () => {
    const product = {
      id: 'fp-ziweiyi',
      officialName: '紫维艺起酥油 16KG/箱',
      aliasName: '紫维艺',
      specification: '16 kg/箱',
      unit: '箱',
      requiresContract: true,
    }
    expect(getProductFormalName(product)).toBe('紫维艺起酥油')
    expect(getProductInternalName(product)).toBe('紫维艺（紫维艺起酥油）')

    const bootstrap: DocumentBootstrapLike = {
      currentUser: { id: 'u1', username: 'lizizhao', name: '李子钊' },
      documentDefaults: { operatorName: '李子钊', operatorPhone: '' },
      masterData: {
        customers: [{ id: 'c1', name: '上海佳规供应链管理有限公司', shortName: '佳规' }],
        serviceCompanies: [{ id: 'sc-1', name: '吉维尼（上海）实业发展有限公司', shortName: '吉维尼' }],
        upstreamCompanies: [{ id: 'up-1', name: '星双耀食品供应链有限公司', shortName: '星双耀' }],
        products: [product],
        contracts: [],
        warehouses: [],
      },
      signingPresets: [],
    }
    const draft: DraftFormValues = {
      serviceCompanyId: 'sc-1',
      pickupServiceCompanyId: 'sc-1',
      deliveryServiceCompanyId: 'sc-1',
      customerId: 'c1',
      productId: 'fp-ziweiyi',
      upstreamCompanyName: '星双耀食品供应链有限公司',
      pickupWarehouseName: '天津仓',
      originName: '天津',
      destinationName: '上海',
      receiverWarehouseName: '上海仓',
      receiverName: '张三',
      receiverPhone: '13800000000',
      receiverAddress: '地址',
      vehicleNumber: '津C56831',
      vehicleType: '9.6米',
      driverName: '王志强',
      driverPhone: '13936560143',
      driverIdCard: '232325198301044010',
      pickupDate: '2026-11-29',
      shippingDate: '2026-11-29',
      arrivalDate: '2026-11-30',
      fillDate: '2026-11-28',
      pickupTonnage: '14.4吨',
      deliveryTonnage: '14.4吨',
      pickupQuantity: '900',
      deliveryQuantity: '900',
      shipmentQuantity: '900',
      batch: '',
      upstreamContractNumber: '2026112003',
      downstreamContractNumber: '',
      customerReceivingTime: '',
      pickupNotes: '随货coa',
      deliveryNotes: '',
      lineItems: [
        {
          productId: 'fp-ziweiyi',
          vehicleNumber: '津C56831',
          vehicleType: '9.6米',
          driverName: '王志强',
          driverPhone: '13936560143',
          driverIdCard: '232325198301044010',
          pickupTonnage: '14.4吨',
          pickupQuantity: '900',
          deliveryTonnage: '14.4吨',
          deliveryQuantity: '900',
          shipmentQuantity: '900',
          batch: '',
          pickupNotes: '随货coa',
          deliveryNotes: '',
        },
      ],
    }

    const resolved = resolveDocument(bootstrap, draft)
    expect(resolved.pickupDocument.lineItems[0]?.productName).toBe('紫维艺起酥油')
    expect(resolved.pickupDocument.lineItems[0]?.productSpecification).toBe('16 kg/箱')
    expect(resolved.deliveryDocument.lineItems[0]?.productName).toBe('紫维艺起酥油')
    expect(resolved.deliveryDocument.lineItems[0]?.productSpecification).toBe('16 kg/箱')
  })
})

describe('applyServiceCompanyStampLayers duplicate own-entity fallback', () => {
  it('falls back to a same-name service company shipping stamp when selected duplicate entity has no direct stamp', () => {
    const bootstrap: DocumentBootstrapLike = {
      currentUser: { id: 'u1', username: 'lizizhao', name: '李子钊' },
      documentDefaults: { operatorName: '李子钊', operatorPhone: '' },
      masterData: {
        customers: [],
        serviceCompanies: [
          { id: 'fe-000002', name: '吉维尼（上海）实业发展有限公司', shortName: '吉维尼' },
          { id: 'fe-000023', name: '吉维尼（上海）实业发展有限公司', shortName: '吉维尼' },
          { id: 'fe-other', name: '恒伟实创（上海）食品科技有限公司', shortName: '恒伟实创' },
        ],
        upstreamCompanies: [],
        products: [],
        contracts: [],
        warehouses: [],
      },
      signingPresets: [
        {
          id: 'stamp-giverny',
          kind: 'stamp',
          stampType: 'shipping',
          name: '吉维尼业务章',
          imageData: 'data:image/png;base64,AAA=',
          serviceCompanyId: 'fe-000002',
          isDefault: false,
        },
        {
          id: 'stamp-other',
          kind: 'stamp',
          stampType: 'shipping',
          name: '恒伟实创发货专用章',
          imageData: 'data:image/png;base64,BBB=',
          serviceCompanyId: 'fe-other',
          isDefault: false,
        },
      ],
    }

    const layers = applyServiceCompanyStampLayers(bootstrap, {
      serviceCompanyId: 'fe-000023',
      pickupServiceCompanyId: 'fe-000023',
      deliveryServiceCompanyId: 'fe-000023',
    })

    expect(layers.pickup).toHaveLength(1)
    expect(layers.pickup[0]?.presetId).toBe('stamp-giverny')
    expect(layers.delivery).toHaveLength(1)
    expect(layers.delivery[0]?.presetId).toBe('stamp-giverny')
  })
})
