import { createEmptySignatureLayers, getSigningPresetDefaultLayers } from '../../../shared/signingLayers'
import { DOCUMENT_DETAIL_LINE_COUNT } from '../../../shared/documentLines'
import type { ResolvedDocumentDraft, ResolvedDocumentLineItem, SignatureLayer, SignatureLayerState, SigningLayerGeometry, SigningPresetDefaultLayers, SigningPresetInput, SigningPresetKind, SigningPresetRecord, UserRecord } from '../../../shared/types'
import type { PreviewEditableField, PreviewFieldValues } from '../../components/DocumentPreview'
import { type DocumentSide, signingKindLabel } from '../../workspaceModel'

const BLANK_PREVIEW_VALUE = '\u200b'

const PREVIEW_FIELDS: PreviewEditableField[] = [
  'serviceCompanyId',
  'customerId',
  'productId',
  'upstreamCompanyName',
  'pickupWarehouseName',
  'originName',
  'destinationName',
  'receiverWarehouseName',
  'receiverName',
  'receiverPhone',
  'receiverAddress',
  'pickupDate',
  'shippingDate',
  'arrivalDate',
  'fillDate',
  'pickupTonnage',
  'deliveryTonnage',
  'pickupQuantity',
  'deliveryQuantity',
  'shipmentQuantity',
  'batch',
  'upstreamContractNumber',
  'downstreamContractNumber',
  'customerReceivingTime',
  'vehicleNumber',
  'vehicleType',
  'driverName',
  'driverPhone',
  'driverIdCard',
  'pickupNotes',
  'deliveryNotes',
]

export const BLANK_PREVIEW_FIELD_VALUES = Object.fromEntries(
  PREVIEW_FIELDS.map((field) => [field, '']),
) as PreviewFieldValues

export function signingPresetOwnerLabel(preset: SigningPresetRecord, users: UserRecord[], currentUser: UserRecord): string {
  if (preset.kind !== 'signature') {
    return ''
  }

  const owner = users.find((user) => user.id === preset.userId)

  if (owner) {
    return owner.name || owner.username
  }

  if (preset.userId === currentUser.id) {
    return currentUser.name || currentUser.username
  }

  return preset.userId ? '未知用户' : '未关联用户'
}

export function createEmptySigningPresetForm(
  kind: SigningPresetKind = 'signature',
  currentUser?: UserRecord,
): SigningPresetInput {
  return {
    kind,
    name: '',
    imageData: '',
    userId: kind === 'signature' ? currentUser?.id ?? '' : '',
    serviceCompanyId: '',
    isDefault: false,
    documentSides: ['pickup', 'delivery'],
    defaultLayers: getSigningPresetDefaultLayers({ kind }),
  }
}

export function signingPresetToForm(preset: SigningPresetRecord): SigningPresetInput {
  return {
    kind: preset.kind,
    name: preset.name,
    imageData: preset.imageData,
    userId: preset.userId ?? '',
    serviceCompanyId: preset.serviceCompanyId ?? '',
    isDefault: preset.isDefault,
    documentSides: preset.documentSides ?? ['pickup', 'delivery'],
    defaultLayers: getSigningPresetDefaultLayers(preset),
  }
}

export function updateSigningDefaultLayer(
  defaultLayers: SigningPresetDefaultLayers | undefined,
  kind: SigningPresetKind,
  side: DocumentSide,
  field: keyof SigningLayerGeometry,
  value: string,
): SigningPresetDefaultLayers {
  const numericValue = Number.parseInt(value, 10)
  const nextValue = Number.isFinite(numericValue) ? numericValue : 0
  const current = defaultLayers ?? getSigningPresetDefaultLayers({ kind })

  return {
    ...current,
    [side]: {
      ...current[side],
      [field]: nextValue,
    },
  }
}

function createBlankPreviewLineItem(): ResolvedDocumentLineItem {
  return {
    productId: BLANK_PREVIEW_VALUE,
    productName: BLANK_PREVIEW_VALUE,
    productSpecification: BLANK_PREVIEW_VALUE,
    productUnit: BLANK_PREVIEW_VALUE,
    vehicleNumber: BLANK_PREVIEW_VALUE,
    vehicleType: BLANK_PREVIEW_VALUE,
    driverName: BLANK_PREVIEW_VALUE,
    driverPhone: BLANK_PREVIEW_VALUE,
    driverIdCard: BLANK_PREVIEW_VALUE,
    pickupTonnage: BLANK_PREVIEW_VALUE,
    deliveryTonnage: BLANK_PREVIEW_VALUE,
    pickupQuantity: BLANK_PREVIEW_VALUE,
    deliveryQuantity: BLANK_PREVIEW_VALUE,
    shipmentQuantity: BLANK_PREVIEW_VALUE,
    batch: BLANK_PREVIEW_VALUE,
    pickupNotes: BLANK_PREVIEW_VALUE,
    deliveryNotes: BLANK_PREVIEW_VALUE,
  }
}

export function createSigningPresetPreviewLayers(form: SigningPresetInput): SignatureLayerState {
  if (!form.imageData) {
    return createEmptySignatureLayers()
  }

  const defaultLayers = form.defaultLayers ?? getSigningPresetDefaultLayers(form)
  const name = form.name.trim() || signingKindLabel(form.kind)
  const createLayer = (side: DocumentSide): SignatureLayer => ({
    id: `signing-default-preview-${side}`,
    kind: form.kind,
    name,
    imageUrl: form.imageData,
    ...defaultLayers[side],
  })

  return {
    pickup: form.kind === 'stamp' && !(form.documentSides ?? ['pickup', 'delivery']).includes('pickup') ? [] : [createLayer('pickup')],
    delivery: form.kind === 'stamp' && !(form.documentSides ?? ['pickup', 'delivery']).includes('delivery') ? [] : [createLayer('delivery')],
  }
}

export function createBlankSigningPreviewDraft(signatureLayers: SignatureLayerState): ResolvedDocumentDraft {
  const lineItems = Array.from({ length: DOCUMENT_DETAIL_LINE_COUNT }, createBlankPreviewLineItem)
  const deliveryDocument: ResolvedDocumentDraft['deliveryDocument'] = {
    title: '送货单',
    serviceCompanyName: BLANK_PREVIEW_VALUE,
    customerName: BLANK_PREVIEW_VALUE,
    downstreamContractNumber: BLANK_PREVIEW_VALUE,
    shippingDate: BLANK_PREVIEW_VALUE,
    arrivalDate: BLANK_PREVIEW_VALUE,
    originName: BLANK_PREVIEW_VALUE,
    destinationName: BLANK_PREVIEW_VALUE,
    receiverWarehouseName: BLANK_PREVIEW_VALUE,
    receiverName: BLANK_PREVIEW_VALUE,
    receiverPhone: BLANK_PREVIEW_VALUE,
    receiverAddress: BLANK_PREVIEW_VALUE,
    customerReceivingTime: BLANK_PREVIEW_VALUE,
    productName: BLANK_PREVIEW_VALUE,
    productSpecification: BLANK_PREVIEW_VALUE,
    productUnit: BLANK_PREVIEW_VALUE,
    deliveryTonnage: BLANK_PREVIEW_VALUE,
    deliveryQuantity: BLANK_PREVIEW_VALUE,
    shipmentQuantity: BLANK_PREVIEW_VALUE,
    vehicleNumber: BLANK_PREVIEW_VALUE,
    vehicleType: BLANK_PREVIEW_VALUE,
    driverName: BLANK_PREVIEW_VALUE,
    driverPhone: BLANK_PREVIEW_VALUE,
    driverIdCard: BLANK_PREVIEW_VALUE,
    batch: BLANK_PREVIEW_VALUE,
    notes: BLANK_PREVIEW_VALUE,
    lineItems,
    totalShipmentQuantity: BLANK_PREVIEW_VALUE,
    signatureLayers,
  }

  return {
    pickupDocument: {
      title: '提货委托书（汽车自提）',
      upstreamCompanyName: BLANK_PREVIEW_VALUE,
      serviceCompanyName: BLANK_PREVIEW_VALUE,
      vehicleNumber: BLANK_PREVIEW_VALUE,
      productName: BLANK_PREVIEW_VALUE,
      productSpecification: BLANK_PREVIEW_VALUE,
      productUnit: BLANK_PREVIEW_VALUE,
      pickupTonnage: BLANK_PREVIEW_VALUE,
      pickupQuantity: BLANK_PREVIEW_VALUE,
      shipmentQuantity: BLANK_PREVIEW_VALUE,
      driverName: BLANK_PREVIEW_VALUE,
      driverPhone: BLANK_PREVIEW_VALUE,
      driverIdCard: BLANK_PREVIEW_VALUE,
      pickupDate: BLANK_PREVIEW_VALUE,
      pickupWarehouseName: BLANK_PREVIEW_VALUE,
      pickupNotes: BLANK_PREVIEW_VALUE,
      contractNumber: BLANK_PREVIEW_VALUE,
      contractRequired: true,
      fillDate: BLANK_PREVIEW_VALUE,
      operatorName: BLANK_PREVIEW_VALUE,
      operatorPhone: BLANK_PREVIEW_VALUE,
      lineItems,
      signatureLayers,
    },
    deliveryDocument,
    deliveryDocuments: [deliveryDocument],
  }
}
