import { getProductFormalName } from './productDisplay.js'
import type {
  BootstrapPayload,
  DraftFormValues,
  ResolvedDocumentDraft,
  ResolvedDocumentLineItem,
  SignatureLayer,
  SignatureLayerState,
} from './types.js'

const DETAIL_LINE_COUNT = 4

function slash(value: string | null | undefined): string {
  const normalized = value?.trim() ?? ''

  return normalized || '/'
}

function sumQuantities(lineItems: ResolvedDocumentLineItem[]): string {
  const total = lineItems.reduce((sum, item) => {
    const numeric = Number.parseFloat(item.shipmentQuantity.replace(/[^\d.]/g, ''))

    return Number.isFinite(numeric) ? sum + numeric : sum
  }, 0)

  return total > 0 ? String(total) : '/'
}

function emptyLineItem(): ResolvedDocumentLineItem {
  return {
    productId: '',
    productName: '/',
    productSpecification: '/',
    productUnit: '/',
    vehicleNumber: '/',
    vehicleType: '/',
    driverName: '/',
    driverPhone: '/',
    driverIdCard: '/',
    pickupTonnage: '/',
    shipmentQuantity: '/',
    pickupNotes: '/',
  }
}

function readNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

function normalizeLayer(layer: Partial<SignatureLayer>): SignatureLayer {
  return {
    id: String(layer.id ?? ''),
    kind: layer.kind === 'signature' ? 'signature' : 'stamp',
    name: String(layer.name ?? ''),
    imageUrl: String(layer.imageUrl ?? ''),
    x: readNumber(layer.x, 0),
    y: readNumber(layer.y, 0),
    width: readNumber(layer.width, 120),
    height: readNumber(layer.height, 64),
    rotation: readNumber(layer.rotation, 0),
  }
}

function normalizeSignatureLayers(value?: Partial<SignatureLayerState>): SignatureLayerState {
  return {
    pickup: Array.isArray(value?.pickup) ? value.pickup.map((layer) => normalizeLayer(layer)) : [],
    delivery: Array.isArray(value?.delivery) ? value.delivery.map((layer) => normalizeLayer(layer)) : [],
  }
}

function resolveLineItems(
  bootstrap: BootstrapPayload,
  draft: DraftFormValues,
): ResolvedDocumentLineItem[] {
  const source =
    draft.lineItems.length > 0
      ? draft.lineItems
      : [
          {
            productId: draft.productId,
            vehicleNumber: draft.vehicleNumber,
            vehicleType: draft.vehicleType,
            driverName: draft.driverName,
            driverPhone: draft.driverPhone,
            driverIdCard: draft.driverIdCard,
            pickupTonnage: draft.pickupTonnage,
            shipmentQuantity: draft.shipmentQuantity,
            pickupNotes: draft.pickupNotes,
          },
        ]

  const resolved = source.slice(0, DETAIL_LINE_COUNT).map((item) => {
    const product =
      bootstrap.masterData.products.find((record) => record.id === item.productId) ?? null

    return {
      productId: item.productId,
      productName: slash(getProductFormalName(product)),
      productSpecification: slash(product?.specification),
      productUnit: slash(product?.unit),
      vehicleNumber: slash(item.vehicleNumber),
      vehicleType: slash(item.vehicleType),
      driverName: slash(item.driverName),
      driverPhone: slash(item.driverPhone),
      driverIdCard: slash(item.driverIdCard),
      pickupTonnage: slash(item.pickupTonnage),
      shipmentQuantity: slash(item.shipmentQuantity),
      pickupNotes: slash(item.pickupNotes),
    }
  })

  while (resolved.length < DETAIL_LINE_COUNT) {
    resolved.push(emptyLineItem())
  }

  return resolved
}

function pickPrimary(lineItems: ResolvedDocumentLineItem[]): ResolvedDocumentLineItem {
  return (
    lineItems.find((item) => item.productId.trim() || item.shipmentQuantity !== '/') ??
    lineItems[0] ??
    emptyLineItem()
  )
}

export function resolveDocument(
  bootstrap: BootstrapPayload,
  draft: DraftFormValues,
  signatureLayers?: SignatureLayerState,
): ResolvedDocumentDraft {
  const pickupServiceCompany =
    bootstrap.masterData.serviceCompanies.find(
      (record) => record.id === (draft.pickupServiceCompanyId || draft.serviceCompanyId),
    ) ??
    null
  const deliveryServiceCompany =
    bootstrap.masterData.serviceCompanies.find(
      (record) => record.id === (draft.deliveryServiceCompanyId || draft.serviceCompanyId),
    ) ??
    null
  const customer =
    bootstrap.masterData.customers.find((record) => record.id === draft.customerId) ?? null
  const lineItems = resolveLineItems(bootstrap, draft)
  const primary = pickPrimary(lineItems)
  const pickupServiceCompanyName = pickupServiceCompany?.name ?? ''
  const deliveryServiceCompanyName = deliveryServiceCompany?.name ?? ''
  const resolvedSignatureLayers = normalizeSignatureLayers(signatureLayers)

  return {
    pickupDocument: {
      title: '提货委托书（汽车自提）',
      upstreamCompanyName: slash(draft.upstreamCompanyName),
      serviceCompanyName: pickupServiceCompanyName,
      vehicleNumber: slash(primary.vehicleNumber !== '/' ? primary.vehicleNumber : draft.vehicleNumber),
      productName: primary.productName,
      productSpecification: primary.productSpecification,
      productUnit: primary.productUnit,
      pickupTonnage: primary.pickupTonnage,
      shipmentQuantity: primary.shipmentQuantity,
      driverName: slash(primary.driverName !== '/' ? primary.driverName : draft.driverName),
      driverPhone: slash(primary.driverPhone !== '/' ? primary.driverPhone : draft.driverPhone),
      driverIdCard: slash(primary.driverIdCard !== '/' ? primary.driverIdCard : draft.driverIdCard),
      pickupDate: slash(draft.pickupDate),
      pickupWarehouseName: slash(draft.pickupWarehouseName),
      pickupNotes: primary.pickupNotes,
      contractNumber: slash(draft.upstreamContractNumber),
      fillDate: slash(draft.fillDate),
      operatorName: slash(bootstrap.documentDefaults.operatorName),
      operatorPhone: slash(bootstrap.documentDefaults.operatorPhone),
      lineItems,
      signatureLayers: resolvedSignatureLayers,
    },
    deliveryDocument: {
      title: '送货单',
      serviceCompanyName: deliveryServiceCompanyName,
      customerName: slash(customer?.name),
      downstreamContractNumber: slash(draft.downstreamContractNumber),
      shippingDate: slash(draft.shippingDate),
      arrivalDate: slash(draft.arrivalDate),
      originName: slash(draft.originName),
      destinationName: slash(draft.destinationName),
      receiverWarehouseName: slash(draft.receiverWarehouseName),
      receiverName: slash(draft.receiverName),
      receiverPhone: slash(draft.receiverPhone),
      receiverAddress: slash(draft.receiverAddress),
      customerReceivingTime: slash(draft.customerReceivingTime),
      productName: primary.productName,
      productSpecification: primary.productSpecification,
      productUnit: primary.productUnit,
      shipmentQuantity: primary.shipmentQuantity,
      vehicleNumber: slash(primary.vehicleNumber !== '/' ? primary.vehicleNumber : draft.vehicleNumber),
      vehicleType: slash(primary.vehicleType !== '/' ? primary.vehicleType : draft.vehicleType),
      driverName: slash(primary.driverName !== '/' ? primary.driverName : draft.driverName),
      driverPhone: slash(primary.driverPhone !== '/' ? primary.driverPhone : draft.driverPhone),
      driverIdCard: slash(primary.driverIdCard !== '/' ? primary.driverIdCard : draft.driverIdCard),
      sealNumber: slash(draft.sealNumber),
      notes: slash(draft.deliveryNotes),
      lineItems,
      totalShipmentQuantity: sumQuantities(lineItems),
      signatureLayers: resolvedSignatureLayers,
    },
  }
}
