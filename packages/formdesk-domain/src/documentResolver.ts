import { getProductFormalName } from './productDisplay.js'
import { DOCUMENT_DETAIL_LINE_COUNT } from './documentLines.js'
import { draftRequiresContract } from './draftModel.js'
import type {
  DocumentBootstrapLike,
  DraftFormValues,
  DraftLineItem,
  ResolvedDocumentDraft,
  ResolvedDeliveryDocument,
  ResolvedDocumentLineItem,
  SignatureLayer,
  SignatureLayerState,
} from './documentTypes.js'

const REDACTED_DRIVER_ID_CARD = '/'

const vehicleGroupSharedFields = [
  ['vehicleNumber', '车号'],
  ['vehicleType', '车型'],
  ['driverName', '司机姓名'],
  ['driverPhone', '电话'],
  ['driverIdCard', '身份证'],
  ['destinationName', '目的地'],
  ['receiverWarehouseName', '收货仓'],
  ['receiverName', '接收人'],
  ['receiverPhone', '收货电话'],
  ['receiverAddress', '收货地址'],
  ['customerReceivingTime', '客户收货时间'],
  ['pickupNotes', '提货备注'],
  ['deliveryNotes', '送货备注'],
] as const satisfies ReadonlyArray<readonly [keyof DraftLineItem, string]>

export class VehicleGroupConflictError extends Error {
  constructor(fields: string[]) {
    super(`同一车辆的共同字段不一致：${fields.join('、')}`)
    this.name = 'VehicleGroupConflictError'
  }
}

export interface ResolveDocumentOptions {
  /** Validate that rows sharing a `vehicleKey` have identical vehicle/driver/receiver fields. Default true. */
  validateVehicleGroupConsistency?: boolean
  /** Include draft lines that only have `vehicleKey` populated in delivery grouping. Default false. */
  includeVehicleKeyOnlyLines?: boolean
}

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
    batch: '/',
    pickupNotes: '/',
    deliveryNotes: '/',
  }
}

function legacyDraftLineItem(draft: DraftFormValues): DraftLineItem {
  return {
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
    batch: draft.batch,
    pickupNotes: draft.pickupNotes,
    deliveryNotes: draft.deliveryNotes,
  }
}

function getDraftLineItemSource(draft: DraftFormValues): DraftLineItem[] {
  return draft.lineItems.length > 0 ? draft.lineItems : [legacyDraftLineItem(draft)]
}

function readNumber(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) ? value : fallback
}

const SAFE_RELATIVE_SIGNING_IMAGE_PATH =
  /^\/(?:trada\/(?:formdesk|folio|pacta)\/)?api\/(?:signing-presets|signing-assets)\/[A-Za-z0-9._~%-]+\/image(?:\?[A-Za-z0-9._~%&=-]*)?$/

function safeSignatureImageUrl(value: unknown): string {
  const url = String(value ?? '').trim()
  if (url.startsWith('data:image/')) return url
  if (SAFE_RELATIVE_SIGNING_IMAGE_PATH.test(url) && !url.includes('..')) return url
  return ''
}

function normalizeLayer(layer: Partial<SignatureLayer>): SignatureLayer {
  return {
    id: String(layer.id ?? ''),
    kind: layer.kind === 'signature' ? 'signature' : 'stamp',
    name: String(layer.name ?? ''),
    imageUrl: safeSignatureImageUrl(layer.imageUrl),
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
  bootstrap: DocumentBootstrapLike,
  draft: DraftFormValues,
  options: { redactDriverIdCard?: boolean } = {},
): ResolvedDocumentLineItem[] {
  const source = getDraftLineItemSource(draft)

  const resolved: ResolvedDocumentLineItem[] = source.slice(0, DOCUMENT_DETAIL_LINE_COUNT).map((item, index) => {
    const product =
      bootstrap.masterData.products.find((record) => record.id === item.productId) ?? null

    return {
      vehicleKey: item.vehicleKey,
      productId: item.productId,
      sourceLineIndex: index,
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
      batch: slash(item.batch),
      pickupNotes: slash(item.pickupNotes),
      deliveryNotes: slash(
        typeof item.deliveryNotes === 'string'
          ? item.deliveryNotes
          : index === 0
            ? draft.deliveryNotes
            : '',
      ),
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

function hasLineDeliveryOverride(lineItem: DraftLineItem): boolean {
  return [
    lineItem.destinationName,
    lineItem.receiverWarehouseName,
    lineItem.receiverName,
    lineItem.receiverPhone,
    lineItem.receiverAddress,
    lineItem.customerReceivingTime,
  ].some((value) => Boolean(value?.trim()))
}

function hasDeliveryLineContent(
  lineItem: DraftLineItem,
  resolvedLineItem: ResolvedDocumentLineItem,
  includeVehicleKeyOnlyLines: boolean,
): boolean {
  return (
    (includeVehicleKeyOnlyLines && Boolean(lineItem.vehicleKey?.trim())) ||
    hasLineDeliveryOverride(lineItem) ||
    resolvedLineItem.deliveryQuantity !== '/' ||
    resolvedLineItem.vehicleNumber !== '/' ||
    resolvedLineItem.driverName !== '/'
  )
}

function assertVehicleGroupConsistency(
  entries: Array<{ lineItem: DraftLineItem }>,
): void {
  const groups = new Map<string, DraftLineItem[]>()

  for (const { lineItem } of entries) {
    const vehicleKey = lineItem.vehicleKey?.trim()

    if (!vehicleKey) {
      continue
    }

    const group = groups.get(vehicleKey)

    if (group) {
      group.push(lineItem)
    } else {
      groups.set(vehicleKey, [lineItem])
    }
  }

  for (const lineItems of groups.values()) {
    const first = lineItems[0]
    const conflictingFields = vehicleGroupSharedFields
      .filter(([field]) => lineItems.some((lineItem) => (lineItem[field] ?? '').trim() !== (first[field] ?? '').trim()))
      .map(([, label]) => label)

    if (conflictingFields.length > 0) {
      throw new VehicleGroupConflictError(conflictingFields)
    }
  }
}

function padResolvedLineItems(lineItems: ResolvedDocumentLineItem[]): ResolvedDocumentLineItem[] {
  const padded = lineItems.slice(0, DOCUMENT_DETAIL_LINE_COUNT)

  while (padded.length < DOCUMENT_DETAIL_LINE_COUNT) {
    padded.push(emptyLineItem())
  }

  return padded
}

function createDeliveryDocument({
  customerName,
  deliveryServiceCompanyName,
  draft,
  lineItems,
  lineOverride,
  signatureLayers,
}: {
  customerName: string
  deliveryServiceCompanyName: string
  draft: DraftFormValues
  lineItems: ResolvedDocumentLineItem[]
  lineOverride?: DraftLineItem
  signatureLayers: SignatureLayerState
}): ResolvedDeliveryDocument {
  const deliveryPrimary = pickPrimary(lineItems)
  const receiverWarehouseName =
    lineOverride?.receiverWarehouseName || lineOverride?.destinationName || draft.receiverWarehouseName

  return {
    title: '送货单',
    serviceCompanyName: deliveryServiceCompanyName,
    customerName: slash(customerName),
    downstreamContractNumber: slash(draft.downstreamContractNumber),
    shippingDate: slashDate(draft.shippingDate),
    arrivalDate: slashDate(draft.arrivalDate),
    fillDate: slashDate(draft.fillDate),
    originName: slash(draft.originName),
    destinationName: slash(lineOverride?.destinationName || lineOverride?.receiverWarehouseName || draft.destinationName),
    receiverWarehouseName: slash(receiverWarehouseName),
    receiverName: slash(lineOverride?.receiverName || draft.receiverName),
    receiverPhone: slash(lineOverride?.receiverPhone || draft.receiverPhone),
    receiverAddress: slash(lineOverride?.receiverAddress || draft.receiverAddress),
    customerReceivingTime: slash(lineOverride?.customerReceivingTime || draft.customerReceivingTime),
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
    batch: slash(deliveryPrimary.batch !== '/' ? deliveryPrimary.batch : draft.batch),
    notes: slash(deliveryPrimary.deliveryNotes !== '/' ? deliveryPrimary.deliveryNotes : draft.deliveryNotes),
    lineItems: padResolvedLineItems(lineItems),
    totalShipmentQuantity: sumQuantities(lineItems),
    signatureLayers,
  }
}

export function resolveDocument(
  bootstrap: DocumentBootstrapLike,
  draft: DraftFormValues,
  signatureLayers?: SignatureLayerState,
  options: ResolveDocumentOptions = {},
): ResolvedDocumentDraft {
  const validateVehicleGroupConsistency = options.validateVehicleGroupConsistency ?? true
  const includeVehicleKeyOnlyLines = options.includeVehicleKeyOnlyLines ?? false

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
  const pickupServiceCompanyName = pickupServiceCompany?.name ?? ''
  const deliveryServiceCompanyName = deliveryServiceCompany?.name ?? ''
  const resolvedSignatureLayers = normalizeSignatureLayers(signatureLayers)
  const draftLineItems = getDraftLineItemSource(draft).slice(0, DOCUMENT_DETAIL_LINE_COUNT)
  const deliveryLineEntries = draftLineItems
    .map((lineItem, index) => ({
      lineItem,
      resolvedLineItem: deliveryLineItems[index] ?? emptyLineItem(),
    }))
    .filter(({ lineItem, resolvedLineItem }) =>
      hasDeliveryLineContent(lineItem, resolvedLineItem, includeVehicleKeyOnlyLines),
    )
  if (validateVehicleGroupConsistency) {
    assertVehicleGroupConsistency(deliveryLineEntries)
  }
  const deliveryGroups = deliveryLineEntries.reduce<Array<{
    lineItems: ResolvedDocumentLineItem[]
    lineOverride: DraftLineItem
    vehicleKey?: string
  }>>((groups, entry) => {
    const vehicleKey = entry.lineItem.vehicleKey?.trim()

    if (!vehicleKey) {
      groups.push({ lineItems: [entry.resolvedLineItem], lineOverride: entry.lineItem })
      return groups
    }

    const existing = groups.find((group) => group.vehicleKey === vehicleKey)

    if (existing) {
      existing.lineItems.push(entry.resolvedLineItem)
      return groups
    }

    groups.push({ vehicleKey, lineItems: [entry.resolvedLineItem], lineOverride: entry.lineItem })
    return groups
  }, [])
  const shouldSplitDeliveryDocuments =
    deliveryGroups.length > 1 || deliveryLineEntries.some(({ lineItem }) => hasLineDeliveryOverride(lineItem))
  const splitDeliveryDocuments = shouldSplitDeliveryDocuments
    ? deliveryGroups.map((group) =>
        createDeliveryDocument({
          customerName: customer?.name ?? '',
          deliveryServiceCompanyName,
          draft,
          lineItems: group.lineItems,
          lineOverride: group.lineOverride,
          signatureLayers: resolvedSignatureLayers,
        }),
      )
    : []
  const legacyDeliveryDocument = createDeliveryDocument({
    customerName: customer?.name ?? '',
    deliveryServiceCompanyName,
    draft,
    lineItems: deliveryLineItems,
    signatureLayers: resolvedSignatureLayers,
  })
  const deliveryDocuments =
    splitDeliveryDocuments.length > 0 ? splitDeliveryDocuments : [legacyDeliveryDocument]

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
      contractRequired: draftRequiresContract(draft, bootstrap.masterData.products),
      fillDate: slashDate(draft.fillDate),
      operatorName: slash(bootstrap.documentDefaults.operatorName),
      operatorPhone: slash(bootstrap.documentDefaults.operatorPhone),
      lineItems: pickupLineItems,
      signatureLayers: resolvedSignatureLayers,
    },
    deliveryDocument: deliveryDocuments[0] ?? legacyDeliveryDocument,
    deliveryDocuments,
  }
}
