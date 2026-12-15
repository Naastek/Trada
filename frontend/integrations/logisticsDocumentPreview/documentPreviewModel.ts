import type { ResolvedDocumentDraft, ResolvedDocumentLineItem, SignatureLayer } from '@trada/formdesk-domain/types'

export const FORMAL_SHEET_WIDTH_PX = 1080
export const FORMAL_SHEET_HEIGHT_PX = (FORMAL_SHEET_WIDTH_PX * 210) / 297

export type PreviewZoom = 'fit' | '50' | '75' | '100' | '125'
export const PREVIEW_CREATE_OPTION = '__create__'
export type DocumentSide = 'pickup' | 'delivery'
export type SignatureLayerSelection = { side: DocumentSide; id: string }
export type ResizeCorner = 'nw' | 'ne' | 'sw' | 'se'
export type MissingHighlight = false | 'required' | 'optional'

export type PreviewEditableField =
  | 'serviceCompanyId'
  | 'customerId'
  | 'productId'
  | 'upstreamCompanyName'
  | 'pickupWarehouseName'
  | 'originName'
  | 'destinationName'
  | 'receiverWarehouseName'
  | 'receiverName'
  | 'receiverPhone'
  | 'receiverAddress'
  | 'pickupDate'
  | 'shippingDate'
  | 'arrivalDate'
  | 'fillDate'
  | 'pickupTonnage'
  | 'deliveryTonnage'
  | 'pickupQuantity'
  | 'deliveryQuantity'
  | 'shipmentQuantity'
  | 'batch'
  | 'upstreamContractNumber'
  | 'downstreamContractNumber'
  | 'customerReceivingTime'
  | 'vehicleNumber'
  | 'vehicleType'
  | 'driverName'
  | 'driverPhone'
  | 'driverIdCard'
  | 'pickupNotes'
  | 'deliveryNotes'

export interface PreviewFieldOption {
  label: string
  value: string
}

export type PreviewFieldValues = Record<PreviewEditableField, string>

export interface DocumentPreviewProps {
  draft: ResolvedDocumentDraft | null
  editableField: string | null
  fieldOptions: Partial<Record<PreviewEditableField, PreviewFieldOption[]>>
  fieldValues: PreviewFieldValues
  highlightMissing?: boolean
  missingFields?: string[]
  requiredMissingFields?: string[]
  selectedSignatureLayer?: SignatureLayerSelection | null
  zoom?: PreviewZoom
  /** Limit the editor preview to one document side; normal/export previews keep both. */
  visibleSide?: DocumentSide
  fitWithinViewport?: boolean
  readOnly?: boolean
  /** Optional label override for fillDate on pickup/delivery sheets (defaults to '填写日期' for FormDesk compatibility). */
  fillDateLabel?: string
  /** When true, also show the issue/fill date cell in the delivery sheet metadata table (defaults to false). */
  showDeliveryIssueDate?: boolean
  onActivateField: (field: string | null) => void
  onChangeField: (
    field: PreviewEditableField,
    value: string,
    slot?: string,
    interaction?: 'change' | 'commit',
  ) => void | Promise<void>
  onChangeSignatureLayer?: (
    side: DocumentSide,
    id: string,
    patch: Partial<Pick<SignatureLayer, 'x' | 'y' | 'width' | 'height' | 'rotation'>>,
  ) => void
  onSelectSignatureLayer?: (selection: SignatureLayerSelection) => void
}

export interface EditableValueProps {
  displayValue: string
  editableField: string | null
  editorValue?: string
  emptyHint?: string
  editor?: 'date' | 'multiline' | 'select' | 'text'
  field: PreviewEditableField
  fieldOptions: Partial<Record<PreviewEditableField, PreviewFieldOption[]>>
  fieldValues: PreviewFieldValues
  label: string
  missing?: boolean | MissingHighlight
  slot?: string
  onActivateField: (field: string | null) => void
  onChangeField: (
    field: PreviewEditableField,
    value: string,
    slot?: string,
    interaction?: 'change' | 'commit',
  ) => void | Promise<void>
}

export function slash(value: string): string {
  return value.trim() || '/'
}

export function displayDate(value: string): string {
  return slash(value).replace(/^(\d{4})-(\d{2})-(\d{2})$/, '$1/$2/$3')
}

export function isPreviewDateValue(value: string) {
  const normalized = value.trim()
  if (!normalized) return true
  const match = normalized.match(/^(\d{4})-(\d{2})-(\d{2})$/)
  if (!match) return false
  const year = Number(match[1])
  const month = Number(match[2]) - 1
  const day = Number(match[3])
  const date = new Date(year, month, day)
  return date.getFullYear() === year && date.getMonth() === month && date.getDate() === day
}

export function missingLabelForPreviewField(field: PreviewEditableField): string | null {
  const labels: Partial<Record<PreviewEditableField, string>> = {
    serviceCompanyId: '我方主体',
    customerId: '客户',
    productId: '产品',
    upstreamCompanyName: '上游公司',
    pickupWarehouseName: '发货仓库',
    originName: '发货仓库',
    destinationName: '收货仓库',
    receiverWarehouseName: '收货仓库',
    receiverName: '收货人',
    receiverPhone: '收货电话',
    receiverAddress: '收货地址',
    pickupDate: '提货日期',
    shippingDate: '提货日期',
    arrivalDate: '到货日期',
    fillDate: '填写日期',
    upstreamContractNumber: '合同编号',
    customerReceivingTime: '客户收货时间',
    vehicleNumber: '车牌号',
    vehicleType: '车型',
    driverName: '司机',
    driverPhone: '司机电话',
    driverIdCard: '司机身份证',
    batch: '批次',
  }

  return labels[field] ?? null
}

export function isPreviewMissing(
  field: PreviewEditableField,
  displayValue: string,
  highlightMissing: boolean,
  missingFields: string[],
  requiredMissingFields: string[],
): MissingHighlight {
  const label = missingLabelForPreviewField(field)
  const normalizedDisplayValue = displayValue.trim()

  if (
    !highlightMissing ||
    !label ||
    !missingFields.includes(label) ||
    (normalizedDisplayValue && normalizedDisplayValue !== '/')
  ) {
    return false
  }

  return requiredMissingFields.includes(label) ? 'required' : 'optional'
}

export function createEmptyResolvedLineItem(): ResolvedDocumentLineItem {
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
    pickupTonnage: '',
    deliveryTonnage: '',
    pickupQuantity: '',
    deliveryQuantity: '',
    shipmentQuantity: '',
    batch: '',
    pickupNotes: '',
    deliveryNotes: '',
  }
}

export function documentSideLabel(side: DocumentSide): string {
  return side === 'pickup' ? '提货单' : '送货单'
}

export function deliveryPreviewContext(
  draft: ResolvedDocumentDraft['deliveryDocument'],
  index: number,
  total: number,
) {
  if (total <= 1) return ''

  const destination = [draft.receiverWarehouseName, draft.destinationName]
    .map((value) => value.trim())
    .find((value) => value && value !== '/')

  return destination ? `第${index + 1}份，${destination}` : `第${index + 1}份`
}

export function cornerLabel(corner: ResizeCorner): string {
  const labels: Record<ResizeCorner, string> = {
    nw: '左上角',
    ne: '右上角',
    sw: '左下角',
    se: '右下角',
  }

  return labels[corner]
}
