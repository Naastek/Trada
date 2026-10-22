import { createBlankDraftValues, createEmptyLineItem } from '../../shared/draftModel'
import type { BootstrapPayload, SignatureLayerState } from '../../shared/types'

/** Entirely synthetic: no production identities, contact details, or credentials. */
export function createPreviewReturnFixture() {
  const bootstrap: BootstrapPayload = {
    currentUser: {
      id: 'synthetic-preview-editor', username: 'synthetic-preview-editor',
      name: '合成制单测试员', role: 'user', phone: '', createdAt: '', updatedAt: '',
      customerIds: ['synthetic-preview-customer'], favoriteProductIds: ['synthetic-preview-product'],
    },
    masterData: {
      customers: [{ id: 'synthetic-preview-customer', name: '合成预览客户', shortName: '合成客户' }],
      serviceCompanies: [{ id: 'synthetic-preview-company', name: '合成预览主体', shortName: '合成主体' }],
      upstreamCompanies: [{ id: 'synthetic-preview-upstream', name: '合成预览上游', shortName: '合成上游' }],
      products: [{ id: 'synthetic-preview-product', officialName: '合成预览测试品', aliasName: '合成测试品', specification: '10kg/箱', unit: '箱', requiresContract: false }],
      contracts: [], warehouses: [],
    },
    documentDefaults: { operatorName: '合成制单测试员', operatorPhone: '' },
    signingPresets: [],
  }
  const lineItem = {
    ...createEmptyLineItem(), productId: 'synthetic-preview-product',
    vehicleNumber: '合成车001', driverName: '合成司机',
    pickupQuantity: '0012.00', deliveryQuantity: '0012.00', shipmentQuantity: '0012.00',
    pickupTonnage: '0.1200', deliveryTonnage: '0.1200',
    isPickupQuantityManual: true, isDeliveryQuantityManual: true,
    isPickupTonnageManual: true, isDeliveryTonnageManual: true,
    batch: 'SYNTHETIC-BATCH-001',
  }
  const draft = {
    ...createBlankDraftValues(bootstrap, new Date('2026-10-22T00:00:00+08:00')),
    serviceCompanyId: 'synthetic-preview-company',
    pickupServiceCompanyId: 'synthetic-preview-company',
    deliveryServiceCompanyId: 'synthetic-preview-company',
    customerId: 'synthetic-preview-customer', productId: 'synthetic-preview-product',
    upstreamCompanyName: '合成预览上游', pickupWarehouseName: '合成提货仓',
    destinationName: '合成送货仓', receiverWarehouseName: '合成送货仓',
    receiverName: '合成收货员', receiverAddress: '合成测试地址，不用于配送',
    vehicleNumber: lineItem.vehicleNumber, driverName: lineItem.driverName,
    pickupQuantity: lineItem.pickupQuantity, deliveryQuantity: lineItem.deliveryQuantity,
    shipmentQuantity: lineItem.shipmentQuantity,
    pickupTonnage: lineItem.pickupTonnage, deliveryTonnage: lineItem.deliveryTonnage,
    batch: lineItem.batch, lineItems: [lineItem],
  }
  const signatureLayers: SignatureLayerState = { pickup: [], delivery: [] }
  const rawInput = '  产品：合成测试品\n装运数量：0012.00箱\n吨数：0.1200\n批次：SYNTHETIC-BATCH-001\n\n  保留原文空格与换行  '
  return { bootstrap, draft, signatureLayers, rawInput }
}
