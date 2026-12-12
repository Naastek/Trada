import { DOCUMENT_DETAIL_LINE_COUNT } from '../../shared/documentLines'
import type { ResolvedDocumentDraft, ResolvedDocumentLineItem, SignatureLayerState } from '../../shared/types'
import type { PreviewEditableField, PreviewFieldValues } from '../../src/components/DocumentPreview'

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
