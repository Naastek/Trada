import { getProductFormalName } from './productDisplay.js'
import { DOCUMENT_DETAIL_LINE_COUNT } from './documentLines.js'
import type {
  BootstrapPayload,
  DraftFormValues,
  ResolvedDocumentDraft,
  ResolvedDocumentLineItem,
  SignatureLayer,
  SignatureLayerState,
} from './types.js'

const REDACTED_DRIVER_ID_CARD = '/'

function slash(value: string | null | undefined): string {
  const normalized = value?.trim() ?? ''

  return normalized || '/'
}

function slashDate(value: string | null | undefined): string {
  return slash(value).replace(/^(\d{4})-(\d{2})-(\d{2})$/, '$1/$2/$3')
}

function sumQuantities(lineItems: ResolvedDocumentLineItem[]): string {
  const total = lineItems.reduce((sum, item) => {
    const numeric = Number.parseFloat(item.deliveryQuantity.replace(/[^\d.]/g, ''))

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
    deliveryTonnage: '/',
    pickupQuantity: '/',
    deliveryQuantity: '/',
    shipmentQuantity: '/',
    sealNumber: '/',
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
  options: { redactDriverIdCard?: boolean } = {},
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
            deliveryTonnage: draft.deliveryTonnage,
            pickupQuantity: draft.pickupQuantity,
            deliveryQuantity: draft.deliveryQuantity,
            shipmentQuantity: draft.shipmentQuantity,
            sealNumber: draft.sealNumber,
            pickupNotes: draft.pickupNotes,
          },
        ]

  const resolved = source.slice(0, DOCUMENT_DETAIL_LINE_COUNT).map((item) => {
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
      driverIdCard: options.redactDriverIdCard ? REDACTED_DRIVER_ID_CARD : slash(item.driverIdCard),
      pickupTonnage: slash(item.pickupTonnage),
      deliveryTonnage: slash(item.deliveryTonnage || item.pickupTonnage),
      pickupQuantity: slash(item.pickupQuantity || item.shipmentQuantity),
      deliveryQuantity: slash(item.deliveryQuantity || item.pickupQuantity || item.shipmentQuantity),
      shipmentQuantity: slash(item.shipmentQuantity || item.pickupQuantity),
      sealNumber: slash(item.sealNumber),
      pickupNotes: slash(item.pickupNotes),
    }
  })

  while (resolved.length < DOCUMENT_DETAIL_LINE_COUNT) {
    resolved.push(emptyLineItem())
  }

  return resolved
}

function pickPrimary(lineItems: ResolvedDocumentLineItem[]): ResolvedDocumentLineItem {
  return (
    lineItems.find((item) => item.productId.trim() || item.pickupQuantity !== '/' || item.deliveryQuantity !== '/') ??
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
  const pickupLineItems = resolveLineItems(bootstrap, draft)
  const deliveryLineItems = resolveLineItems(bootstrap, draft, { redactDriverIdCard: true })
  const pickupPrimary = pickPrimary(pickupLineItems)
  const deliveryPrimary = pickPrimary(deliveryLineItems)
  const pickupServiceCompanyName = pickupServiceCompany?.name ?? ''
  const deliveryServiceCompanyName = deliveryServiceCompany?.name ?? ''
  const resolvedSignatureLayers = normalizeSignatureLayers(signatureLayers)

  return {
    pickupDocument: {
      title: '提货委托书（汽车自提）',
      upstreamCompanyName: slash(draft.upstreamCompanyName),
      serviceCompanyName: pickupServiceCompanyName,
      vehicleNumber: slash(pickupPrimary.vehicleNumber !== '/' ? pickupPrimary.vehicleNumber : draft.vehicleNumber),
      productName: pickupPrimary.productName,
      productSpecification: pickupPrimary.productSpecification,
      productUnit: pickupPrimary.productUnit,
      pickupTonnage: pickupPrimary.pickupTonnage,
      pickupQuantity: pickupPrimary.pickupQuantity,
      shipmentQuantity: pickupPrimary.pickupQuantity,
      driverName: slash(pickupPrimary.driverName !== '/' ? pickupPrimary.driverName : draft.driverName),
      driverPhone: slash(pickupPrimary.driverPhone !== '/' ? pickupPrimary.driverPhone : draft.driverPhone),
      driverIdCard: slash(pickupPrimary.driverIdCard !== '/' ? pickupPrimary.driverIdCard : draft.driverIdCard),
      pickupDate: slashDate(draft.pickupDate),
      pickupWarehouseName: slash(draft.pickupWarehouseName),
      pickupNotes: pickupPrimary.pickupNotes,
      contractNumber: slash(draft.upstreamContractNumber),
      fillDate: slashDate(draft.fillDate),
      operatorName: slash(bootstrap.documentDefaults.operatorName),
      operatorPhone: slash(bootstrap.documentDefaults.operatorPhone),
      lineItems: pickupLineItems,
      signatureLayers: resolvedSignatureLayers,
    },
    deliveryDocument: {
      title: '送货单',
      serviceCompanyName: deliveryServiceCompanyName,
      customerName: slash(customer?.name),
      downstreamContractNumber: slash(draft.downstreamContractNumber),
      shippingDate: slashDate(draft.shippingDate),
      arrivalDate: slashDate(draft.arrivalDate),
      originName: slash(draft.originName),
      destinationName: slash(draft.destinationName),
      receiverWarehouseName: slash(draft.receiverWarehouseName),
      receiverName: slash(draft.receiverName),
      receiverPhone: slash(draft.receiverPhone),
      receiverAddress: slash(draft.receiverAddress),
      customerReceivingTime: slash(draft.customerReceivingTime),
      productName: deliveryPrimary.productName,
      productSpecification: deliveryPrimary.productSpecification,
      productUnit: deliveryPrimary.productUnit,
      deliveryTonnage: deliveryPrimary.deliveryTonnage,
      deliveryQuantity: deliveryPrimary.deliveryQuantity,
      shipmentQuantity: deliveryPrimary.deliveryQuantity,
      vehicleNumber: slash(deliveryPrimary.vehicleNumber !== '/' ? deliveryPrimary.vehicleNumber : draft.vehicleNumber),
      vehicleType: slash(deliveryPrimary.vehicleType !== '/' ? deliveryPrimary.vehicleType : draft.vehicleType),
      driverName: slash(deliveryPrimary.driverName !== '/' ? deliveryPrimary.driverName : draft.driverName),
      driverPhone: slash(deliveryPrimary.driverPhone !== '/' ? deliveryPrimary.driverPhone : draft.driverPhone),
      driverIdCard: REDACTED_DRIVER_ID_CARD,
      sealNumber: slash(deliveryPrimary.sealNumber !== '/' ? deliveryPrimary.sealNumber : draft.sealNumber),
      notes: slash(deliveryPrimary.pickupNotes !== '/' ? deliveryPrimary.pickupNotes : draft.deliveryNotes),
      lineItems: deliveryLineItems,
      totalShipmentQuantity: sumQuantities(deliveryLineItems),
      signatureLayers: resolvedSignatureLayers,
    },
  }
}
