import { randomUUID } from 'node:crypto'
import type { QueryResultRow } from 'pg'
import {
  extractProductPackageUnitFromFields,
  extractProductUnitWeightKgFromFields,
  FolioContractError,
  isTonUnit,
  listPriceFreeFolioContracts,
  toDateOnly,
  type FolioAddendumMode,
  type FolioContractKind,
  type FolioContractStatus,
  type FolioDocumentNature,
  type PriceFreeFolioContract,
  type QuotaDeductionBasis,
} from './contracts.js'
import { matchContractByRef } from './contractRef.js'
import {
  extractFolioProductSpecification,
  folioEntityShortName,
  folioGroupName,
  folioLocationName,
  folioProductDisplayName,
} from './folioFields.js'
import { ensureContractHierarchyAndM2mSchema, ensurePactaCoreSchema, nextPactaCode, type Queryable } from './sequences.js'
import { safeCoreTableColumns, safeCoreTableExists } from './businessCosts.js'
import { isMissingRelationOrSchemaError } from './allocationPairing.js'

export type PactaSourceKind = 'pacta_native' | 'formdesk_sync' | 'historical_import'
export type PactaBusinessType = 'normal_trade' | 'stockpile' | 'transfer' | 'sample'
export type PactaAttributionStatus = 'matched' | 'pending_attribution' | 'uncontracted_confirmed' | 'cancelled'
export type PactaFulfillmentStatus = 'draft' | 'ordered' | 'dispatched' | 'partially_received' | 'received' | 'rejected' | 'cancelled'
export type PactaShipFromWarehouseKind = 'xsy_port_warehouse' | 'supplier_factory' | 'external_other'
export type PactaPickupStatus = 'pending_pickup' | 'picked_up' | 'cancelled'
export type PactaReceiptStatus =
  | 'pending_receipt'
  | 'received'
  | 'partial_receipt'
  | 'partial_return'
  | 'rejected'
  | 'received_with_variance'
export type PactaReceiptMode = 'full_receipt' | 'partial_receipt' | 'partial_return' | 'rejected'
export type PactaReturnDisposition = 'reusable' | 'damaged_loss'
export type PactaAllocationMode = 'single' | 'cross_contract_split'
export type PactaVarianceDisposition = 'keep_open' | 'close_as_fulfilled'
export type PactaAllocationStatus = 'confirmed' | 'pending_confirm' | 'cancelled'
export type PactaContractDirection = 'purchase' | 'sale'
export type PactaAllocationInputMode = 'quantity' | 'ratio'
export type PactaFulfillmentRole = 'direct_fulfillment' | 'inventory_cost_trace'
export type PactaCostSourceMode = 'contract_tier' | 'warehouse_pool_mwac'

/**
 * Hard guard enforcing TRADA-15 Rule 2 & Rule 4:
 * - Framework contracts (`documentNature === 'framework'`) are strictly forbidden from direct shipment/fulfillment.
 * - Override addendums (`documentNature === 'addendum' && addendumMode === 'override'`) merge into their parent contract
 *   and cannot be fulfilled independently to avoid double-dispatching.
 */
export function assertExecutableContractNature(contract: {
  id?: string
  code?: string | null
  title?: string | null
  documentNature: FolioDocumentNature | string | null | undefined
  addendumMode?: FolioAddendumMode | string | null | undefined
}): void {
  const label = contract.code || contract.title || contract.id || ''
  if (contract.documentNature === 'framework') {
    throw new FolioContractError(
      'FRAMEWORK_CONTRACT_DIRECT_FULFILLMENT_FORBIDDEN',
      `框架合同${label ? `（${label}）` : ''}不可直接关联提货或出货履约，请选择或新建具体执行子单`,
      400,
    )
  }
  if (contract.documentNature === 'addendum' && contract.addendumMode === 'override') {
    throw new FolioContractError(
      'OVERRIDE_ADDENDUM_DIRECT_FULFILLMENT_FORBIDDEN',
      `修订覆盖型补充协议${label ? `（${label}）` : ''}已并入主合同执行，不可单独关联出货履约`,
      400,
    )
  }
}

export async function assertExecutableContractsByIds(client: Queryable, contractIds: Array<string | null | undefined>): Promise<void> {
  const uniqueIds = [...new Set(contractIds.filter((id): id is string => Boolean(id && id.trim())))]
  if (!uniqueIds.length) return
  const placeholders = uniqueIds.map((_, i) => `$${i + 1}`).join(', ')
  const rows = (
    await client.query<
      QueryResultRow & {
        id: string
        code: string
        title: string
        document_nature: FolioDocumentNature
        addendum_mode?: FolioAddendumMode | null
        status: FolioContractStatus
      }
    >(
      `SELECT id, code, title, document_nature, addendum_mode, status
       FROM folio.contracts
       WHERE id IN (${placeholders})`,
      uniqueIds,
    )
  ).rows
  for (const row of rows) {
    if (row.status === 'deleted') {
      throw new FolioContractError('CONTRACT_DELETED', `合同（${row.code}）已删除，不可关联出货履约`, 400)
    }
    assertExecutableContractNature({
      id: row.id,
      code: row.code,
      title: row.title,
      documentNature: row.document_nature,
      addendumMode: row.addendum_mode ?? null,
    })
  }
}

export function normalizePactaReceiptStatus(
  status: PactaReceiptStatus | string,
  receivedBoxQty?: number | null,
  returnDisposition?: PactaReturnDisposition | string | null,
): 'pending_receipt' | 'received' | 'partial_receipt' | 'partial_return' | 'rejected' {
  if (status === 'pending_receipt') return 'pending_receipt'
  if (status === 'received') return 'received'
  if (status === 'rejected') return 'rejected'
  if (status === 'partial_receipt') return 'partial_receipt'
  if (status === 'partial_return') {
    return returnDisposition === 'damaged_loss' ? 'partial_receipt' : 'partial_return'
  }
  if (status === 'received_with_variance') {
    if (receivedBoxQty === 0) return 'rejected'
    return returnDisposition === 'damaged_loss' ? 'partial_receipt' : 'partial_return'
  }
  return 'pending_receipt'
}

export interface PactaContractProductProgress {
  quotaId: string
  productId: string
  productCode: string | null
  productName: string
  productSpec: string
  packageUnit: string | null
  unitWeightKg: number | null
  agreedQuantity: number | null
  agreedUnit: string | null
  agreedQtyTon: number | null
  isFrameworkUnlimited: boolean
  quotaDeductionBasis: QuotaDeductionBasis
  /** Orders entered in Pacta not yet picked up / dispatched. */
  orderedPendingPickupBoxQty: number
  orderedPendingPickupTon: number
  /** Picked up / dispatched lines still in transit awaiting customer receipt. */
  pickedUpInTransitBoxQty: number
  pickedUpInTransitTon: number
  /** Total pending commitment = orderedPendingPickup + pickedUpInTransit. */
  inTransitPendingBoxQty: number
  inTransitPendingTon: number
  /** Cumulative actually picked up goods (both in-transit and already received). */
  actualPickedUpBoxQty: number
  actualPickedUpTon: number
  /** Cumulative settled/received quantity under the contract's deduction basis. */
  receivedBoxQty: number
  receivedTon: number
  /** Variance closed as fulfilled (no re-shipment). */
  closedVarianceBoxQty: number
  closedVarianceTon: number
  /** Remaining available quota in the contract's agreed unit (null for unlimited framework). Negative means over-dispatched. */
  remainingAvailableQty: number | null
  remainingAvailableTon: number | null
  /** Price-free tier progress breakdown when a contract has multiple pricing tiers for the same product. */
  tiers?: Array<{
    quotaId: string
    tierIndex: number
    tierLabel: string | null
    ratioPercent: number | null
    agreedQuantity: number | null
    agreedUnit: string | null
    committedBoxQty: number
    remainingAvailableQty: number | null
  }>
}

export interface PactaFrameworkRollupProgress {
  /** Framework own total quantity cap (null for open-ended framework or mixed units without conversion). */
  capQty: number | null
  capUnit: string | null
  /** Sum of effective contracted quantity across all executable descendant contracts (null if units cannot be normalized). */
  committedByChildrenQty: number | null
  /** Sum of actually fulfilled (picked up / received) quantity across all executable descendant contracts (null if unit conversion missing). */
  fulfilledViaChildrenQty: number | null
  fulfilledViaChildrenTon: number | null
  /** capQty - committedByChildrenQty; null when open-ended or units incomparable; negative when over-committed. */
  remainingUncommittedQty: number | null
  overcommitted: boolean
  isOpenEnded: boolean
  childContractCount: number
  /** Non-null when child quotas or fulfillment rows use mixed units without conversion weight. */
  unitMismatchReason?: string | null
}

export interface PactaReceiptFileSummary {
  id: string
  fulfillmentLineId: string
  dispatchBatchId: string
  fileId: string
  fileName: string
  mimeType: string
  byteSize: number
  uploadedByAuthUserId: string | null
  createdAt: string
}

/**
 * Price-free, PII-free order & pickup line detail exposed to Folio and Pacta contract trees.
 * Explicitly excludes unitPrice, taxRate, totalAmount, profit, receiverPhone, receiverAddress, and driverIdCard.
 */
export interface PactaContractFulfillmentOrderItem {
  allocationId: string
  fulfillmentLineId: string
  dispatchBatchId: string
  batchCode: string
  sourceKind: PactaSourceKind
  businessType: PactaBusinessType
  fulfillmentStatus: PactaFulfillmentStatus
  attributionStatus: PactaAttributionStatus
  pickupStatus: PactaPickupStatus
  receiptStatus: PactaReceiptStatus
  contractDirection: PactaContractDirection
  allocationMode: PactaAllocationMode
  splitSequence: number
  allocationStatus: PactaAllocationStatus
  folioContractProductId?: string | null
  inputMode?: PactaAllocationInputMode
  inputRatioPercent?: number | null
  fulfillmentRole?: PactaFulfillmentRole
  costSourceMode?: PactaCostSourceMode
  targetWarehouseFolioId?: string | null
  productId: string
  productCode: string | null
  productName: string
  productSpec: string
  packageUnit: string
  unitWeightKg: number | null
  customerGroupName: string | null
  counterpartyName: string | null
  receivingCompanyName: string | null
  shipFromWarehouseName: string | null
  shipFromWarehouseKind: PactaShipFromWarehouseKind
  shipToLocationName: string | null
  destinationCity: string | null
  vehicleGroupCode: string | null
  vehicleNumber: string | null
  orderDate: string | null
  pickupDate: string | null
  shippingDate: string | null
  arrivalDate: string | null
  actualReceivedDate: string | null
  lineOrderedBoxQty: number
  linePickupBoxQty: number | null
  lineReceivedBoxQty: number | null
  allocatedOrderedBoxQty: number
  allocatedOrderedQtyTon: number | null
  allocatedPickupBoxQty: number | null
  allocatedPickupQtyTon: number | null
  allocatedReceivedBoxQty: number | null
  allocatedReceivedQtyTon: number | null
  varianceBoxQty: number | null
  varianceReason: string | null
  varianceDisposition: PactaVarianceDisposition
  returnDisposition: PactaReturnDisposition | null
  documentCount: number
  receiptFileCount: number
  receiptFiles: PactaReceiptFileSummary[]
  notes: string | null
  createdByAuthUserId: string | null
  createdByDisplayName: string | null
  createdAt: string
}

export interface PactaContractFulfillmentProgress {
  contractId: string
  code: string
  title: string
  contractKind: FolioContractKind
  documentNature: FolioDocumentNature
  addendumMode?: FolioAddendumMode | null
  status: FolioContractStatus
  customerGroupId: string | null
  parentContractId: string | null
  effectiveDate: string | null
  expiryDate: string | null
  createdAt: string
  productProgress: PactaContractProductProgress[]
  frameworkRollup?: PactaFrameworkRollupProgress | null
  orders: PactaContractFulfillmentOrderItem[]
  summary: {
    totalOrderLines: number
    pendingPickupLines: number
    pickedUpInTransitLines: number
    receivedLines: number
    partialReceiptLines?: number
    partialReturnLines: number
    rejectedLines: number
  }
}

export interface PactaOrderAllocationInput {
  contractDirection: PactaContractDirection
  folioContractId: string
  allocatedOrderedBoxQty: number
  allocationMode?: PactaAllocationMode
  splitSequence?: number
  allocationStatus?: PactaAllocationStatus
  folioContractProductId?: string | null
  inputMode?: PactaAllocationInputMode
  inputRatioPercent?: number | null
  fulfillmentRole?: PactaFulfillmentRole
  costSourceMode?: PactaCostSourceMode
  explicitFxRate?: number | null
  pairedAllocationId?: string | null
  targetWarehouseFolioId?: string | null
}

export interface PactaOrderLineInput {
  id?: string
  productId: string
  packageUnit?: string
  unitWeightKg?: number | null
  orderedBoxQty: number
  orderedQtyTon?: number | null
  batchText?: string | null
  pickupNotes?: string | null
  deliveryNotes?: string | null
  allocations?: PactaOrderAllocationInput[]
}

export interface CreatePactaOrderBatchInput {
  sourceKind?: PactaSourceKind
  businessType?: PactaBusinessType
  attributionStatus?: PactaAttributionStatus
  attributionReason?: string | null
  customerGroupId?: string | null
  customerEntityId?: string | null
  receivingCompanyName?: string | null
  upstreamEntityId?: string | null
  pickupServiceEntityId?: string | null
  deliveryServiceEntityId?: string | null
  shipFromWarehouseId?: string | null
  shipFromWarehouseKind?: PactaShipFromWarehouseKind
  shipFromWarehouseRaw?: string | null
  shipToLocationId?: string | null
  shipToWarehouseRaw?: string | null
  destinationCity?: string | null
  receiverName?: string | null
  receiverPhone?: string | null
  receiverAddress?: string | null
  customerReceivingTime?: string | null
  orderDate?: string | null
  arrivalDate?: string | null
  rawUpstreamContractNumber?: string | null
  rawDownstreamContractNumber?: string | null
  notes?: string | null
  actorAuthUserId?: string | null
  lines: PactaOrderLineInput[]
}

export interface PactaVehicleGroupInput {
  id?: string
  vehicleKey?: string | null
  vehicleNumber?: string | null
  vehicleType?: string | null
  driverName?: string | null
  driverPhone?: string | null
  driverIdCard?: string | null
  externalSharedTonnage?: number | null
  externalTonnageNote?: string | null
}

export interface AssignPactaDispatchInput {
  fillDate?: string | null
  pickupDate?: string | null
  shippingDate?: string | null
  arrivalDate?: string | null
  shipFromWarehouseId?: string | null
  shipFromWarehouseKind?: PactaShipFromWarehouseKind
  shipFromWarehouseRaw?: string | null
  shipToLocationId?: string | null
  shipToWarehouseRaw?: string | null
  destinationCity?: string | null
  receiverName?: string | null
  receiverPhone?: string | null
  receiverAddress?: string | null
  customerReceivingTime?: string | null
  actorAuthUserId?: string | null
  vehicles: Array<
    PactaVehicleGroupInput & {
      lineUpdates: Array<{
        fulfillmentLineId: string
        pickupBoxQty?: number | null
        pickupQtyTon?: number | null
        batchText?: string | null
        pickupNotes?: string | null
        deliveryNotes?: string | null
      }>
    }
  >
  documents?: Array<{
    side: 'pickup' | 'delivery'
    vehicleKey?: string | null
    exportId?: string | null
    fileName: string
    sha256?: string | null
    storageKey?: string | null
    snapshotJson?: Record<string, unknown>
  }>
}

export interface RecordPactaReceiptInput {
  receivedBoxQty: number
  receivedQtyTon?: number | null
  actualReceivedDate?: string | null
  varianceReason?: string | null
  varianceDisposition?: PactaVarianceDisposition
  /** First-class receipt mode: distinguishes partial_receipt (damaged_loss) from partial_return (reusable). */
  receiptMode?: PactaReceiptMode
  /** Whether returned/rejected goods are reusable (releases purchase quota & cost) or damaged loss (retains full purchase liability). */
  returnDisposition?: PactaReturnDisposition
  /** Optional explicit per-allocation received box quantities; if omitted, FIFO by split_sequence is used. */
  allocationReceivedOverrides?: Array<{
    allocationId: string
    receivedBoxQty: number
    varianceDisposition?: PactaVarianceDisposition
  }>
  /** Optional folio.files IDs to attach as signed receipt proofs for this line. */
  receiptFileIds?: string[]
  actorAuthUserId?: string | null
}

export interface CrossContractSplitPreview {
  primaryContractId: string
  requestedBoxQty: number
  primaryAvailableBoxQty: number | null
  needsSplit: boolean
  allocations: Array<{
    folioContractId: string | null
    contractCode: string | null
    contractTitle: string | null
    allocatedBoxQty: number
    allocatedTon: number | null
    allocationMode: PactaAllocationMode
    splitSequence: number
    allocationStatus: PactaAllocationStatus
  }>
  overflowPendingBoxQty: number
}

export interface FormDeskExportSyncLineInput {
  vehicleKey?: string | null
  vehicleNumber?: string | null
  vehicleType?: string | null
  driverName?: string | null
  driverPhone?: string | null
  driverIdCard?: string | null
  productId: string
  packageUnit?: string | null
  unitWeightKg?: number | null
  orderedBoxQty: number
  orderedQtyTon?: number | null
  pickupBoxQty?: number | null
  pickupQtyTon?: number | null
  batchText?: string | null
  pickupNotes?: string | null
  deliveryNotes?: string | null
}

export interface FormDeskExportSyncPayload {
  sessionId: string
  exportId: string
  side: 'pickup' | 'delivery'
  fileName: string
  sha256?: string | null
  storageKey?: string | null
  snapshotJson?: Record<string, unknown>
  businessType?: PactaBusinessType
  customerGroupId?: string | null
  customerEntityId?: string | null
  receivingCompanyName?: string | null
  upstreamEntityId?: string | null
  pickupServiceEntityId?: string | null
  deliveryServiceEntityId?: string | null
  shipFromWarehouseId?: string | null
  shipFromWarehouseKind?: PactaShipFromWarehouseKind
  shipFromWarehouseRaw?: string | null
  shipToLocationId?: string | null
  shipToWarehouseRaw?: string | null
  destinationCity?: string | null
  receiverName?: string | null
  receiverPhone?: string | null
  receiverAddress?: string | null
  customerReceivingTime?: string | null
  fillDate?: string | null
  pickupDate?: string | null
  shippingDate?: string | null
  arrivalDate?: string | null
  rawUpstreamContractNumber?: string | null
  rawDownstreamContractNumber?: string | null
  actorAuthUserId?: string | null
  lines: FormDeskExportSyncLineInput[]
}

export interface FormDeskExportSyncResult {
  dispatchBatchId: string
  batchCode: string
  exportRevision: number
  attributionStatus: PactaAttributionStatus
  attributionReason: string | null
  preservedManualReceipt: boolean
  matchedContracts: Array<{ direction: PactaContractDirection; folioContractId: string; status: PactaAllocationStatus }>
}

/**
 * Price-free and PII-free projection for Stoka (计划) customer orders & inventory deduction.
 */
export interface StokaCustomerOrderProjection {
  fulfillmentLineId: string
  dispatchBatchId: string
  batchCode: string
  businessType: 'normal_trade'
  fulfillmentStatus: PactaFulfillmentStatus
  attributionStatus: PactaAttributionStatus
  pickupStatus: PactaPickupStatus
  receiptStatus: PactaReceiptStatus
  customerGroupId: string | null
  customerEntityId: string | null
  receivingCompanyName: string | null
  productId: string
  packageUnit: string
  unitWeightKg: number | null
  shipFromWarehouseId: string | null
  shipFromWarehouseName: string | null
  shipToLocationId: string | null
  shipToLocationName: string | null
  destinationCity: string | null
  orderDate: string | null
  pickupDate: string | null
  shippingDate: string | null
  arrivalDate: string | null
  actualReceivedDate: string | null
  /** Physical warehouse departure date: coalesce(pickup_date, shipping_date, arrival_date). */
  warehouseDeductionDate: string | null
  orderedBoxQty: number
  orderedQtyTon: number | null
  /** Physical outbound boxes deducted from port warehouse: coalesce(pickup_box_qty, ordered_box_qty). */
  outboundBoxQty: number
  outboundQtyTon: number | null
  receivedBoxQty: number | null
  receivedQtyTon: number | null
  returnDisposition: PactaReturnDisposition | null
  saleContractAllocations: Array<{
    allocationId: string
    folioContractId: string
    contractCode: string
    contractTitle: string | null
    allocatedOrderedBoxQty: number
    allocatedReceivedBoxQty: number | null
    varianceDisposition: PactaVarianceDisposition
    allocationStatus: PactaAllocationStatus
  }>
}

/**
 * Fulfillment + vehicle-group feed consumed by Richer for zero-re-entry costing & freight allocation.
 */
export interface RicherFulfillmentFeedItem {
  fulfillmentLineId: string
  dispatchBatchId: string
  batchCode: string
  businessType: PactaBusinessType
  fulfillmentStatus: PactaFulfillmentStatus
  pickupStatus: PactaPickupStatus
  receiptStatus: PactaReceiptStatus
  productId: string
  packageUnit: string
  unitWeightKg: number | null
  orderedBoxQty: number
  orderedQtyTon: number | null
  pickupBoxQty: number | null
  pickupQtyTon: number | null
  receivedBoxQty: number | null
  receivedQtyTon: number | null
  varianceBoxQty: number | null
  varianceReason: string | null
  returnDisposition: PactaReturnDisposition | null
  orderDate: string | null
  pickupDate: string | null
  shippingDate: string | null
  arrivalDate: string | null
  actualReceivedDate: string | null
  vehicleGroup: {
    id: string
    code: string
    vehicleNumber: string | null
    vehicleType: string | null
    driverName: string | null
    externalSharedTonnage: number | null
    externalTonnageNote: string | null
  } | null
  purchaseAllocations: Array<{
    allocationId: string
    folioContractId: string
    pairedAllocationId?: string | null
    allocatedOrderedBoxQty: number
    allocatedPickupBoxQty: number | null
    allocatedReceivedBoxQty: number | null
    allocationStatus: PactaAllocationStatus
  }>
  saleAllocations: Array<{
    allocationId: string
    folioContractId: string
    pairedAllocationId?: string | null
    allocatedOrderedBoxQty: number
    allocatedPickupBoxQty: number | null
    allocatedReceivedBoxQty: number | null
    allocationStatus: PactaAllocationStatus
  }>
}

function round3(value: number): number {
  return Math.round((value + Number.EPSILON) * 1000) / 1000
}

function boxesToTon(boxes: number | null | undefined, unitWeightKg: number | null | undefined, explicitTon?: number | null): number | null {
  if (explicitTon != null && Number.isFinite(explicitTon)) return round3(explicitTon)
  if (boxes == null || !Number.isFinite(boxes)) return null
  if (unitWeightKg != null && Number.isFinite(unitWeightKg) && unitWeightKg > 0) {
    return round3((boxes * unitWeightKg) / 1000)
  }
  return null
}

function toNum(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null
  const num = typeof value === 'number' ? value : Number(value)
  return Number.isFinite(num) ? num : null
}

export function normalizeContractNumberForMatch(raw: string | null | undefined): string {
  if (!raw) return ''
  return raw
    .normalize('NFKC')
    .trim()
    .replace(/^合同(?:编号|号)?[:：\s-]*/i, '')
    .replace(/[\s_—–-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .toUpperCase()
}

async function tryAdvisoryXactLock(client: Queryable, lockKey: string): Promise<void> {
  await client
    .query(`SELECT pg_advisory_xact_lock(hashtextextended($1, 0))`, [lockKey])
    .catch(() => {
      // pg-mem does not implement hashtextextended/pg_advisory_xact_lock; real PostgreSQL acquires the xact lock.
    })
}

async function loadFolioRecordsByIds(
  client: Queryable,
  ids: string[],
): Promise<Map<string, { id: string; kind: string; code: string | null; fields: Record<string, unknown> }>> {
  const unique = [...new Set(ids.filter(Boolean))]
  const map = new Map<string, { id: string; kind: string; code: string | null; fields: Record<string, unknown> }>()
  if (!unique.length) return map
  const placeholders = unique.map((_, i) => `$${i + 1}`).join(', ')
  const rows = (
    await client.query<QueryResultRow & { id: string; kind: string; code: string | null; fields: Record<string, unknown> | null }>(
      `SELECT id, kind, code, fields FROM folio.records WHERE id IN (${placeholders})`,
      unique,
    )
  ).rows
  for (const row of rows) {
    map.set(row.id, { id: row.id, kind: row.kind, code: row.code, fields: row.fields ?? {} })
  }
  return map
}

function resolveSettledQuantitySource(
  contractKind: FolioContractKind,
  basis: QuotaDeductionBasis,
  alloc: {
    receipt_status: PactaReceiptStatus
    return_disposition: PactaReturnDisposition | null
  },
): 'outbound' | 'received' {
  const isExplicitPartialOrReject =
    alloc.receipt_status === 'partial_receipt' ||
    alloc.receipt_status === 'partial_return' ||
    alloc.receipt_status === 'rejected'

  if (contractKind === 'purchase') {
    // Purchase side: partial_receipt / damaged_loss ALWAYS retains full pickup qty/liability;
    // reusable returns shrink to received qty. Legacy `received_with_variance` (return_disposition=null) keeps basis.
    if (alloc.receipt_status === 'partial_receipt' || alloc.return_disposition === 'damaged_loss') return 'outbound'
    if (alloc.return_disposition === 'reusable') return 'received'
  } else if (contractKind === 'sale') {
    // Sale side: governed strictly by sale-side `keep_open` / `close_as_fulfilled` (never by purchase return_disposition).
    // For partial_receipt / partial_return / rejected, always settle received qty here; `close_as_fulfilled` adds closed variance in caller.
    if (isExplicitPartialOrReject) return 'received'
  }

  return basis === 'outbound'
    ? 'outbound'
    : basis === 'received'
      ? 'received'
      : contractKind === 'purchase'
        ? 'outbound'
        : 'received'
}

function effectiveSettledBoxesForAllocation(
  contractKind: FolioContractKind,
  basis: QuotaDeductionBasis,
  alloc: {
    receipt_status: PactaReceiptStatus
    return_disposition: PactaReturnDisposition | null
    allocated_ordered_box_qty: number
    allocated_pickup_box_qty: number | null
    allocated_received_box_qty: number | null
  },
): number {
  const source = resolveSettledQuantitySource(contractKind, basis, alloc)
  if (source === 'outbound') {
    return Number(alloc.allocated_pickup_box_qty ?? alloc.allocated_ordered_box_qty)
  }
  return Number(alloc.allocated_received_box_qty ?? 0)
}

function effectiveSettledTonForAllocation(
  contractKind: FolioContractKind,
  basis: QuotaDeductionBasis,
  unitWeightKg: number | null,
  alloc: {
    receipt_status: PactaReceiptStatus
    return_disposition: PactaReturnDisposition | null
    allocated_ordered_box_qty: number
    allocated_ordered_qty_ton: string | number | null
    allocated_pickup_box_qty: number | null
    allocated_pickup_qty_ton: string | number | null
    allocated_received_box_qty: number | null
    allocated_received_qty_ton: string | number | null
  },
): number {
  const source = resolveSettledQuantitySource(contractKind, basis, alloc)
  if (source === 'outbound') {
    return (
      toNum(alloc.allocated_pickup_qty_ton) ??
      toNum(alloc.allocated_ordered_qty_ton) ??
      boxesToTon(alloc.allocated_pickup_box_qty ?? alloc.allocated_ordered_box_qty, unitWeightKg) ??
      0
    )
  }
  return (
    toNum(alloc.allocated_received_qty_ton) ??
    boxesToTon(alloc.allocated_received_box_qty ?? 0, unitWeightKg) ??
    0
  )
}

type ContractAllocationJoinRow = QueryResultRow & {
  allocation_id: string
  fulfillment_line_id: string
  dispatch_batch_id: string
  batch_code: string
  source_kind: PactaSourceKind
  business_type: PactaBusinessType
  fulfillment_status: PactaFulfillmentStatus
  attribution_status: PactaAttributionStatus
  pickup_status: PactaPickupStatus
  receipt_status: PactaReceiptStatus
  contract_direction: PactaContractDirection
  folio_contract_id: string
  allocation_mode: PactaAllocationMode
  split_sequence: number
  allocation_status: PactaAllocationStatus
  product_id: string
  package_unit: string
  unit_weight_kg: string | number | null
  customer_group_id: string | null
  customer_entity_id: string | null
  upstream_entity_id: string | null
  receiving_company_name: string | null
  ship_from_warehouse_id: string | null
  ship_from_warehouse_kind: PactaShipFromWarehouseKind
  ship_from_warehouse_raw: string | null
  ship_to_location_id: string | null
  ship_to_warehouse_raw: string | null
  destination_city: string | null
  vehicle_group_code: string | null
  vehicle_number: string | null
  order_date: Date | string | null
  pickup_date: Date | string | null
  shipping_date: Date | string | null
  arrival_date: Date | string | null
  actual_received_date: Date | string | null
  line_ordered_box_qty: number
  line_pickup_box_qty: number | null
  line_received_box_qty: number | null
  allocated_ordered_box_qty: number
  allocated_ordered_qty_ton: string | number | null
  allocated_pickup_box_qty: number | null
  allocated_pickup_qty_ton: string | number | null
  allocated_received_box_qty: number | null
  allocated_received_qty_ton: string | number | null
  variance_box_qty: number | null
  variance_reason: string | null
  variance_disposition: PactaVarianceDisposition
  return_disposition: PactaReturnDisposition | null
  folio_contract_product_id?: string | null
  input_mode?: PactaAllocationInputMode | null
  input_ratio_percent?: string | number | null
  fulfillment_role?: PactaFulfillmentRole | null
  cost_source_mode?: PactaCostSourceMode | null
  target_warehouse_folio_id?: string | null
  notes: string | null
  created_by_auth_user_id: string | null
  created_at: Date | string | null
}

export async function loadPactaReceiptFilesByLineIds(
  client: Queryable,
  lineIds: string[],
): Promise<Map<string, PactaReceiptFileSummary[]>> {
  const result = new Map<string, PactaReceiptFileSummary[]>()
  const uniqueIds = [...new Set(lineIds.filter(Boolean))]
  if (!uniqueIds.length) return result

  const hasTable = await client
    .query(`SELECT 1 FROM pacta.fulfillment_line_receipt_files LIMIT 0`)
    .then(() => true)
    .catch(() => false)
  if (!hasTable) return result

  const placeholders = uniqueIds.map((_, i) => `$${i + 1}`).join(', ')
  const rows = (
    await client.query<
      QueryResultRow & {
        id: string
        fulfillment_line_id: string
        dispatch_batch_id: string
        file_id: string
        file_name: string
        mime_type: string
        byte_size: number | string
        uploaded_by_auth_user_id: string | null
        created_at: Date | string
      }
    >(
      `SELECT rf.id,
              rf.fulfillment_line_id,
              rf.dispatch_batch_id,
              rf.file_id,
              ff.file_name,
              ff.mime_type,
              ff.byte_size,
              rf.uploaded_by_auth_user_id,
              rf.created_at
       FROM pacta.fulfillment_line_receipt_files rf
       JOIN folio.files ff ON ff.id = rf.file_id
       WHERE rf.fulfillment_line_id IN (${placeholders})
       ORDER BY rf.created_at DESC, rf.id ASC`,
      uniqueIds,
    )
  ).rows

  for (const row of rows) {
    const lineId = String(row.fulfillment_line_id)
    const list = result.get(lineId) ?? []
    list.push({
      id: String(row.id),
      fulfillmentLineId: lineId,
      dispatchBatchId: String(row.dispatch_batch_id),
      fileId: String(row.file_id),
      fileName: String(row.file_name),
      mimeType: String(row.mime_type),
      byteSize: Number(row.byte_size),
      uploadedByAuthUserId: (row.uploaded_by_auth_user_id as string | null) ?? null,
      createdAt:
        row.created_at instanceof Date ? row.created_at.toISOString() : String(row.created_at ?? ''),
    })
    result.set(lineId, list)
  }
  return result
}

async function computeContractFulfillmentProgressBatch(
  client: Queryable,
  contracts: PriceFreeFolioContract[],
): Promise<PactaContractFulfillmentProgress[]> {
  if (!contracts.length) return []

  const contractIds = contracts.map((c) => c.id)
  const inPlaceholders = contractIds.map((_, i) => `$${i + 1}`).join(', ')

  const hasPactaTables = await client
    .query(`SELECT 1 FROM pacta.contract_allocations LIMIT 0`)
    .then(() => true)
    .catch(() => false)

  const allocRows: ContractAllocationJoinRow[] = hasPactaTables
    ? (
        await client.query<ContractAllocationJoinRow>(
          `SELECT
             ca.id AS allocation_id,
             ca.fulfillment_line_id,
             fl.dispatch_batch_id,
             db.code AS batch_code,
             db.source_kind,
             db.business_type,
             db.fulfillment_status,
             db.attribution_status,
             fl.pickup_status,
             fl.receipt_status,
             ca.contract_direction,
             ca.folio_contract_id,
             ca.allocation_mode,
             ca.split_sequence,
             ca.allocation_status,
             ca.folio_contract_product_id,
             ca.input_mode,
             ca.input_ratio_percent,
             ca.fulfillment_role,
             ca.cost_source_mode,
             ca.target_warehouse_folio_id,
             ca.product_id,
             fl.package_unit,
             fl.unit_weight_kg,
             db.customer_group_id,
             db.customer_entity_id,
             db.upstream_entity_id,
             db.receiving_company_name,
             db.ship_from_warehouse_id,
             db.ship_from_warehouse_kind,
             db.ship_from_warehouse_raw,
             db.ship_to_location_id,
             db.ship_to_warehouse_raw,
             db.destination_city,
             vg.code AS vehicle_group_code,
             vg.vehicle_number,
             db.order_date,
             db.pickup_date,
             db.shipping_date,
             db.arrival_date,
             db.actual_received_date,
             fl.ordered_box_qty AS line_ordered_box_qty,
             fl.pickup_box_qty AS line_pickup_box_qty,
             fl.received_box_qty AS line_received_box_qty,
             ca.allocated_ordered_box_qty,
             ca.allocated_ordered_qty_ton,
             ca.allocated_pickup_box_qty,
             ca.allocated_pickup_qty_ton,
             ca.allocated_received_box_qty,
             ca.allocated_received_qty_ton,
             fl.variance_box_qty,
             fl.variance_reason,
             ca.variance_disposition,
             fl.return_disposition,
             db.notes,
             db.created_by_auth_user_id,
             db.created_at
           FROM pacta.contract_allocations ca
           JOIN pacta.fulfillment_lines fl ON fl.id = ca.fulfillment_line_id
           JOIN pacta.dispatch_batches db ON db.id = fl.dispatch_batch_id
           LEFT JOIN pacta.vehicle_groups vg ON vg.id = fl.vehicle_group_id
           WHERE ca.folio_contract_id IN (${inPlaceholders})
             AND ca.allocation_status <> 'cancelled'
             AND db.fulfillment_status <> 'cancelled'
             AND db.deleted_at IS NULL
           ORDER BY COALESCE(db.pickup_date, db.shipping_date, db.order_date, db.arrival_date) DESC NULLS LAST,
                    db.created_at DESC, fl.line_no ASC, ca.split_sequence ASC`,
          contractIds,
        )
      ).rows
    : []

  const batchIds = [...new Set(allocRows.map((r) => r.dispatch_batch_id))]
  const lineIds = [...new Set(allocRows.map((r) => r.fulfillment_line_id))]
  const docCountByBatch = new Map<string, number>()
  const receiptFilesByLine = hasPactaTables
    ? await loadPactaReceiptFilesByLineIds(client, lineIds)
    : new Map<string, PactaReceiptFileSummary[]>()
  if (hasPactaTables && batchIds.length) {
    const docPlaceholders = batchIds.map((_, i) => `$${i + 1}`).join(', ')
    const docRows = (
      await client.query<QueryResultRow & { dispatch_batch_id: string; cnt: string | number }>(
        `SELECT dispatch_batch_id, count(*) AS cnt FROM pacta.dispatch_documents WHERE dispatch_batch_id IN (${docPlaceholders}) GROUP BY dispatch_batch_id`,
        batchIds,
      )
    ).rows
    for (const row of docRows) {
      docCountByBatch.set(row.dispatch_batch_id, Number(row.cnt))
    }
  }

  const recordIdsToLoad = new Set<string>()
  for (const contract of contracts) {
    for (const pid of contract.productIds) recordIdsToLoad.add(pid)
    for (const q of contract.productQuotas) recordIdsToLoad.add(q.productId)
  }
  for (const row of allocRows) {
    recordIdsToLoad.add(row.product_id)
    if (row.customer_group_id) recordIdsToLoad.add(row.customer_group_id)
    if (row.customer_entity_id) recordIdsToLoad.add(row.customer_entity_id)
    if (row.upstream_entity_id) recordIdsToLoad.add(row.upstream_entity_id)
    if (row.ship_from_warehouse_id) recordIdsToLoad.add(row.ship_from_warehouse_id)
    if (row.ship_to_location_id) recordIdsToLoad.add(row.ship_to_location_id)
  }
  const recordsMap = await loadFolioRecordsByIds(client, [...recordIdsToLoad])

  const allocsByContract = new Map<string, ContractAllocationJoinRow[]>()
  for (const row of allocRows) {
    const list = allocsByContract.get(row.folio_contract_id) ?? []
    list.push(row)
    allocsByContract.set(row.folio_contract_id, list)
  }

  const frameworkIds = contracts.filter((c) => c.documentNature === 'framework').map((c) => c.id)
  const frameworkRollupById = new Map<string, PactaFrameworkRollupProgress>()
  if (frameworkIds.length > 0) {
    // Load all active/archived contracts to roll up descendant executable contracts (max 3 levels)
    const allLiveContracts = await listPriceFreeFolioContracts(client)
    const byParent = new Map<string, PriceFreeFolioContract[]>()
    for (const c of allLiveContracts) {
      if (!c.parentContractId) continue
      const list = byParent.get(c.parentContractId) ?? []
      list.push(c)
      byParent.set(c.parentContractId, list)
    }

    const collectExecutableDescendants = (rootId: string): PriceFreeFolioContract[] => {
      const result: PriceFreeFolioContract[] = []
      const visited = new Set<string>([rootId])
      let frontier = [rootId]
      for (let hop = 0; hop < 3; hop++) {
        const next: string[] = []
        for (const pid of frontier) {
          for (const ch of byParent.get(pid) ?? []) {
            if (visited.has(ch.id)) continue
            visited.add(ch.id)
            next.push(ch.id)
            if (ch.documentNature !== 'framework' && !(ch.documentNature === 'addendum' && ch.addendumMode === 'override')) {
              result.push(ch)
            }
          }
        }
        frontier = next
      }
      return result
    }

    const descendantMap = new Map<string, PriceFreeFolioContract[]>()
    const allDescendantIds = new Set<string>()
    for (const fwId of frameworkIds) {
      const desc = collectExecutableDescendants(fwId)
      descendantMap.set(fwId, desc)
      for (const d of desc) allDescendantIds.add(d.id)
    }

    // Helper: normalize quantity across compatible units (箱 <-> 吨 via unitWeightKg); return null when unknown.
    const normalizeUnitKind = (unit: string | null | undefined): 'ton' | 'box' | 'other' | null => {
      if (!unit) return null
      const trimmed = unit.trim().toLowerCase()
      if (!trimmed) return null
      if (isTonUnit(trimmed)) return 'ton'
      if (['箱', '件', 'box', 'boxes', 'ctn', 'ctns', 'carton', 'cartons'].includes(trimmed)) return 'box'
      return 'other'
    }
    const convertQtyToUnit = (
      qty: number,
      fromUnit: string | null | undefined,
      toUnit: string | null | undefined,
      unitWeightKg: number | null | undefined,
    ): number | null => {
      if (!toUnit) return qty
      if (!fromUnit) return null
      if (fromUnit.trim().toLowerCase() === toUnit.trim().toLowerCase()) return qty
      const fromKind = normalizeUnitKind(fromUnit)
      const toKind = normalizeUnitKind(toUnit)
      if (fromKind && toKind && fromKind === toKind && fromKind !== 'other') return qty
      if (fromKind === 'box' && toKind === 'ton') {
        return unitWeightKg != null && unitWeightKg > 0 ? round3((qty * unitWeightKg) / 1000) : null
      }
      if (fromKind === 'ton' && toKind === 'box') {
        return unitWeightKg != null && unitWeightKg > 0 ? round3((qty * 1000) / unitWeightKg) : null
      }
      return null
    }

    // Load confirmed direct_fulfillment allocations for descendant contracts.
    // STRICTLY count only actually dispatched (picked_up) or settled/received allocations — NEVER count pending_pickup ordered qty as fulfilled!
    const descFulfilledByContract = new Map<
      string,
      { boxQty: number; ton: number; hasUnknownTon: boolean; hasUnknownFulfilled: boolean }
    >()
    if (hasPactaTables && allDescendantIds.size > 0) {
      const descIds = [...allDescendantIds]
      const descPlaceholders = descIds.map((_, i) => `$${i + 1}`).join(', ')
      const descAllocRows = (
        await client.query<
          QueryResultRow & {
            folio_contract_id: string
            contract_direction: PactaContractDirection
            allocated_ordered_box_qty: number | string
            allocated_ordered_qty_ton: string | number | null
            allocated_pickup_box_qty: number | string | null
            allocated_pickup_qty_ton: string | number | null
            allocated_received_box_qty: number | string | null
            allocated_received_qty_ton: string | number | null
            pickup_status: PactaPickupStatus
            receipt_status: PactaReceiptStatus
            return_disposition: PactaReturnDisposition | null
            unit_weight_kg: string | number | null
            fulfillment_role?: string | null
          }
        >(
          `SELECT ca.folio_contract_id, ca.contract_direction,
                  ca.allocated_ordered_box_qty, ca.allocated_ordered_qty_ton,
                  ca.allocated_pickup_box_qty, ca.allocated_pickup_qty_ton,
                  ca.allocated_received_box_qty, ca.allocated_received_qty_ton,
                  fl.pickup_status, fl.receipt_status, fl.return_disposition, fl.unit_weight_kg,
                  ca.fulfillment_role
           FROM pacta.contract_allocations ca
           JOIN pacta.fulfillment_lines fl ON fl.id = ca.fulfillment_line_id
           JOIN pacta.dispatch_batches db ON db.id = fl.dispatch_batch_id
           WHERE ca.folio_contract_id IN (${descPlaceholders})
             AND ca.allocation_status = 'confirmed'
             AND COALESCE(ca.fulfillment_role, 'direct_fulfillment') = 'direct_fulfillment'
             AND db.fulfillment_status <> 'cancelled'
             AND db.deleted_at IS NULL`,
          descIds,
        )
      ).rows
      for (const row of descAllocRows) {
        // Pending pickup (not yet dispatched) MUST NOT be counted as fulfilled.
        if (row.receipt_status === 'pending_receipt' && row.pickup_status === 'pending_pickup') {
          continue
        }
        const prev = descFulfilledByContract.get(row.folio_contract_id) ?? {
          boxQty: 0,
          ton: 0,
          hasUnknownTon: false,
          hasUnknownFulfilled: false,
        }
        const lineWeight = toNum(row.unit_weight_kg)
        const purchaseDamagedLoss =
          row.contract_direction === 'purchase' &&
          (row.receipt_status === 'partial_receipt' || row.return_disposition === 'damaged_loss')
        const rawBoxes =
          row.receipt_status !== 'pending_receipt' && !purchaseDamagedLoss
            ? (row.allocated_received_box_qty ?? row.allocated_pickup_box_qty)
            : row.allocated_pickup_box_qty
        if (rawBoxes == null) {
          // Status says picked_up / received, yet actual qty is missing -> keep unknown rather than fabricating ordered qty.
          prev.hasUnknownFulfilled = true
          prev.hasUnknownTon = true
          descFulfilledByContract.set(row.folio_contract_id, prev)
          continue
        }
        const boxes = Number(rawBoxes)
        const resolvedTon =
          row.receipt_status !== 'pending_receipt' && !purchaseDamagedLoss
            ? (toNum(row.allocated_received_qty_ton) ?? boxesToTon(boxes, lineWeight))
            : (toNum(row.allocated_pickup_qty_ton) ?? boxesToTon(boxes, lineWeight))
        descFulfilledByContract.set(row.folio_contract_id, {
          boxQty: round3(prev.boxQty + boxes),
          ton: resolvedTon !== null ? round3(prev.ton + resolvedTon) : prev.ton,
          hasUnknownTon: prev.hasUnknownTon || (boxes > 0 && resolvedTon === null),
          hasUnknownFulfilled: prev.hasUnknownFulfilled,
        })
      }
    }

    for (const fwContract of contracts.filter((c) => c.documentNature === 'framework')) {
      const capQuotas = fwContract.productQuotas.filter((q) => q.agreedQuantity != null)
      const desc = descendantMap.get(fwContract.id) ?? []
      // Determine target rollup unit: framework capUnit first, otherwise first child quota unit.
      const firstChildUnit = desc.flatMap((c) => c.productQuotas).find((q) => q.agreedUnit)?.agreedUnit ?? null
      const capUnit = capQuotas[0]?.agreedUnit ?? firstChildUnit ?? null

      let capQty: number | null = null
      let capUnitMismatch: string | null = null
      if (capQuotas.length > 0) {
        let capSum = 0
        for (const q of capQuotas) {
          const converted = convertQtyToUnit(q.agreedQuantity!, q.agreedUnit, capUnit, q.unitWeightKg)
          if (converted === null) {
            capUnitMismatch = `框架额度单位不一致（${q.agreedUnit ?? '未知'} 无法换算为 ${capUnit ?? '未知'}）`
            break
          }
          capSum += converted
        }
        capQty = capUnitMismatch ? null : round3(capSum)
      }

      let committedSum = 0
      let committedUnknownReason: string | null = capUnitMismatch
      let fulfilledQtySum = 0
      let fulfilledQtyUnknown = false
      let fulfilledTonSum = 0
      let fulfilledTonUnknown = false

      const capKind = normalizeUnitKind(capUnit)

      for (const child of desc) {
        for (const q of child.productQuotas) {
          if (q.agreedQuantity != null && !committedUnknownReason) {
            const converted = convertQtyToUnit(q.agreedQuantity, q.agreedUnit, capUnit, q.unitWeightKg)
            if (converted === null) {
              committedUnknownReason = `子单额度单位不一致且缺少换算依据（${q.agreedUnit ?? '未知'} -> ${capUnit ?? '未知'}）`
            } else {
              committedSum += converted
            }
          }
        }
        const f = descFulfilledByContract.get(child.id)
        if (f) {
          if (f.hasUnknownFulfilled) {
            fulfilledQtyUnknown = true
            fulfilledTonUnknown = true
          } else {
            if (f.hasUnknownTon) {
              fulfilledTonUnknown = true
            } else {
              fulfilledTonSum += f.ton
            }
            if (capKind === 'ton') {
              if (f.hasUnknownTon) fulfilledQtyUnknown = true
              else fulfilledQtySum += f.ton
            } else if (!capKind || capKind === 'box') {
              fulfilledQtySum += f.boxQty
            } else {
              // Framework unit is neither ton nor box -> cannot blindly sum boxes into incompatible unit.
              fulfilledQtyUnknown = true
              if (!committedUnknownReason) {
                committedUnknownReason = `框架单位「${capUnit}」与履约箱数缺少换算依据`
              }
            }
          }
        }
      }

      const committedByChildrenQty = committedUnknownReason ? null : round3(committedSum)
      const fulfilledViaChildrenQty = fulfilledQtyUnknown ? null : round3(fulfilledQtySum)
      const fulfilledViaChildrenTon = fulfilledTonUnknown ? null : round3(fulfilledTonSum)
      const remainingUncommittedQty =
        capQty !== null && committedByChildrenQty !== null ? round3(capQty - committedByChildrenQty) : null
      frameworkRollupById.set(fwContract.id, {
        capQty,
        capUnit,
        committedByChildrenQty,
        fulfilledViaChildrenQty,
        fulfilledViaChildrenTon,
        remainingUncommittedQty,
        overcommitted: remainingUncommittedQty !== null && remainingUncommittedQty < 0,
        isOpenEnded: capQuotas.length === 0,
        childContractCount: desc.length,
        unitMismatchReason: committedUnknownReason,
      })
    }
  }

  return contracts.map((contract): PactaContractFulfillmentProgress => {
    const contractAllocs = allocsByContract.get(contract.id) ?? []
    // Exclude `inventory_cost_trace` rows from purchase contract quota deduction so port stockpile
    // outbound sales never double-deduct the source supplier purchase contract quota!
    const confirmedAllocs = contractAllocs.filter(
      (r) =>
        r.allocation_status === 'confirmed' &&
        !(r.contract_direction === 'purchase' && r.fulfillment_role === 'inventory_cost_trace'),
    )

    const quotasByProduct = new Map<string, PriceFreeFolioContract['productQuotas']>()
    for (const q of contract.productQuotas) {
      const list = quotasByProduct.get(q.productId) ?? []
      list.push(q)
      quotasByProduct.set(q.productId, list)
    }
    const productOrder: string[] = []
    for (const q of contract.productQuotas) {
      if (!productOrder.includes(q.productId)) productOrder.push(q.productId)
    }
    for (const pid of contract.productIds) {
      if (!productOrder.includes(pid)) productOrder.push(pid)
    }
    for (const row of contractAllocs) {
      if (!productOrder.includes(row.product_id)) productOrder.push(row.product_id)
    }

    const productProgress: PactaContractProductProgress[] = productOrder.map((productId) => {
      const productQuotasForProd = quotasByProduct.get(productId) ?? []
      const quota = productQuotasForProd[0]
      const prodRec = recordsMap.get(productId)
      const prodFields = prodRec?.fields ?? {}
      const unitWeightKg = quota?.unitWeightKg ?? extractProductUnitWeightKgFromFields(prodFields)
      const packageUnit = extractProductPackageUnitFromFields(prodFields)
      const basis = quota?.quotaDeductionBasis ?? 'auto_direction'
      const summedAgreedQuantity =
        productQuotasForProd.some((q) => q.agreedQuantity != null)
          ? round3(productQuotasForProd.reduce((acc, q) => acc + (q.agreedQuantity ?? 0), 0))
          : null
      const summedAgreedQtyTon =
        productQuotasForProd.some((q) => q.agreedQtyTon != null)
          ? round3(productQuotasForProd.reduce((acc, q) => acc + (q.agreedQtyTon ?? 0), 0))
          : null
      const isFrameworkUnlimited = contract.documentNature === 'framework' && summedAgreedQuantity == null

      const prodAllocs = confirmedAllocs.filter((r) => r.product_id === productId)
      let orderedPendingPickupBoxQty = 0
      let orderedPendingPickupTon = 0
      let pickedUpInTransitBoxQty = 0
      let pickedUpInTransitTon = 0
      let actualPickedUpBoxQty = 0
      let actualPickedUpTon = 0
      let receivedBoxQty = 0
      let receivedTon = 0
      let closedVarianceBoxQty = 0
      let closedVarianceTon = 0

      for (const row of prodAllocs) {
        const lineWeight = toNum(row.unit_weight_kg) ?? unitWeightKg
        const orderedBoxes = Number(row.allocated_ordered_box_qty)
        const orderedTon = toNum(row.allocated_ordered_qty_ton) ?? boxesToTon(orderedBoxes, lineWeight) ?? 0
        const pickupBoxes = Number(row.allocated_pickup_box_qty ?? row.allocated_ordered_box_qty)
        const pickupTon =
          toNum(row.allocated_pickup_qty_ton) ??
          toNum(row.allocated_ordered_qty_ton) ??
          boxesToTon(pickupBoxes, lineWeight) ??
          0

        if (row.pickup_status === 'picked_up') {
          actualPickedUpBoxQty += pickupBoxes
          actualPickedUpTon += pickupTon
        }

        if (row.receipt_status === 'pending_receipt') {
          if (row.pickup_status === 'picked_up') {
            const transitBoxes = contract.contractKind === 'purchase' ? pickupBoxes : orderedBoxes
            const transitTon = contract.contractKind === 'purchase' ? pickupTon : orderedTon
            pickedUpInTransitBoxQty += transitBoxes
            pickedUpInTransitTon += transitTon
          } else {
            orderedPendingPickupBoxQty += orderedBoxes
            orderedPendingPickupTon += orderedTon
          }
        } else {
          const settledBoxes = effectiveSettledBoxesForAllocation(contract.contractKind, basis, row)
          const settledTon = effectiveSettledTonForAllocation(contract.contractKind, basis, lineWeight, row)
          receivedBoxQty += settledBoxes
          receivedTon += settledTon

          if (
            row.variance_disposition === 'close_as_fulfilled' &&
            !(contract.contractKind === 'purchase' && row.return_disposition === 'reusable')
          ) {
            const baselineBoxes = contract.contractKind === 'purchase' ? pickupBoxes : orderedBoxes
            const unreceivedVariance = Math.max(0, baselineBoxes - settledBoxes)
            if (unreceivedVariance > 0) {
              closedVarianceBoxQty += unreceivedVariance
              closedVarianceTon += boxesToTon(unreceivedVariance, lineWeight) ?? 0
            }
          }
        }
      }

      const inTransitPendingBoxQty = orderedPendingPickupBoxQty + pickedUpInTransitBoxQty
      const inTransitPendingTon = round3(orderedPendingPickupTon + pickedUpInTransitTon)
      const committedBoxQty = inTransitPendingBoxQty + receivedBoxQty + closedVarianceBoxQty
      const committedTon = round3(inTransitPendingTon + receivedTon + closedVarianceTon)

      let remainingAvailableQty: number | null = null
      let remainingAvailableTon: number | null = null
      if (!isFrameworkUnlimited && summedAgreedQuantity != null) {
        if (isTonUnit(quota?.agreedUnit)) {
          remainingAvailableQty = round3(summedAgreedQuantity - committedTon)
        } else {
          remainingAvailableQty = round3(summedAgreedQuantity - committedBoxQty)
        }
      }
      if (!isFrameworkUnlimited && summedAgreedQtyTon != null) {
        remainingAvailableTon = round3(summedAgreedQtyTon - committedTon)
      }

      const tiers =
        productQuotasForProd.length > 0
          ? productQuotasForProd.map((tq) => {
              const tierAllocs = prodAllocs.filter(
                (r) =>
                  r.folio_contract_product_id === tq.id ||
                  (!r.folio_contract_product_id && tq.tierIndex === 0),
              )
              let tierCommittedBox = 0
              for (const r of tierAllocs) {
                if (r.receipt_status === 'pending_receipt') {
                  tierCommittedBox +=
                    r.pickup_status === 'picked_up' && contract.contractKind === 'purchase'
                      ? Number(r.allocated_pickup_box_qty ?? r.allocated_ordered_box_qty)
                      : Number(r.allocated_ordered_box_qty)
                } else {
                  tierCommittedBox += effectiveSettledBoxesForAllocation(contract.contractKind, basis, r)
                }
              }
              return {
                quotaId: tq.id,
                tierIndex: tq.tierIndex,
                tierLabel: tq.tierLabel ?? null,
                ratioPercent: tq.ratioPercent ?? null,
                agreedQuantity: tq.agreedQuantity ?? null,
                agreedUnit: tq.agreedUnit ?? null,
                committedBoxQty: tierCommittedBox,
                remainingAvailableQty:
                  tq.agreedQuantity != null && !isTonUnit(tq.agreedUnit)
                    ? round3(tq.agreedQuantity - tierCommittedBox)
                    : null,
              }
            })
          : undefined

      const productSpec = extractFolioProductSpecification(prodFields)
      return {
        quotaId: quota?.id ?? `${contract.id}:${productId}`,
        productId,
        productCode: prodRec?.code ?? null,
        productName: folioProductDisplayName(prodFields, productSpec) || prodRec?.code || productId,
        productSpec,
        packageUnit,
        unitWeightKg,
        agreedQuantity: summedAgreedQuantity,
        agreedUnit: quota?.agreedUnit ?? null,
        agreedQtyTon: summedAgreedQtyTon,
        isFrameworkUnlimited,
        quotaDeductionBasis: basis,
        orderedPendingPickupBoxQty,
        orderedPendingPickupTon: round3(orderedPendingPickupTon),
        pickedUpInTransitBoxQty,
        pickedUpInTransitTon: round3(pickedUpInTransitTon),
        inTransitPendingBoxQty,
        inTransitPendingTon,
        actualPickedUpBoxQty,
        actualPickedUpTon: round3(actualPickedUpTon),
        receivedBoxQty,
        receivedTon: round3(receivedTon),
        closedVarianceBoxQty,
        closedVarianceTon: round3(closedVarianceTon),
        remainingAvailableQty,
        remainingAvailableTon,
        tiers,
      }
    })

    const orders: PactaContractFulfillmentOrderItem[] = contractAllocs.map((row) => {
      const prodRec = recordsMap.get(row.product_id)
      const prodFields = prodRec?.fields ?? {}
      const groupRec = row.customer_group_id ? recordsMap.get(row.customer_group_id) : undefined
      const counterpartyId = row.contract_direction === 'purchase' ? row.upstream_entity_id : row.customer_entity_id
      const counterpartyRec = counterpartyId ? recordsMap.get(counterpartyId) : undefined
      const shipFromRec = row.ship_from_warehouse_id ? recordsMap.get(row.ship_from_warehouse_id) : undefined
      const shipToRec = row.ship_to_location_id ? recordsMap.get(row.ship_to_location_id) : undefined

      const orderProductSpec = extractFolioProductSpecification(prodFields)
      return {
        allocationId: row.allocation_id,
        fulfillmentLineId: row.fulfillment_line_id,
        dispatchBatchId: row.dispatch_batch_id,
        batchCode: row.batch_code,
        sourceKind: row.source_kind,
        businessType: row.business_type,
        fulfillmentStatus: row.fulfillment_status,
        attributionStatus: row.attribution_status,
        pickupStatus: row.pickup_status,
        receiptStatus: row.receipt_status,
        contractDirection: row.contract_direction,
        allocationMode: row.allocation_mode,
        splitSequence: Number(row.split_sequence),
        allocationStatus: row.allocation_status,
        folioContractProductId: row.folio_contract_product_id ?? null,
        inputMode: (row.input_mode ?? 'quantity') as PactaAllocationInputMode,
        inputRatioPercent: toNum(row.input_ratio_percent),
        fulfillmentRole: (row.fulfillment_role ?? 'direct_fulfillment') as PactaFulfillmentRole,
        costSourceMode: (row.cost_source_mode ?? 'contract_tier') as PactaCostSourceMode,
        targetWarehouseFolioId: row.target_warehouse_folio_id ?? null,
        productId: row.product_id,
        productCode: prodRec?.code ?? null,
        productName: folioProductDisplayName(prodFields, orderProductSpec) || prodRec?.code || row.product_id,
        productSpec: orderProductSpec,
        packageUnit: row.package_unit,
        unitWeightKg: toNum(row.unit_weight_kg),
        customerGroupName: groupRec ? folioGroupName(groupRec.fields) || groupRec.code : null,
        counterpartyName: counterpartyRec ? folioEntityShortName(counterpartyRec.fields) || counterpartyRec.code : null,
        receivingCompanyName: row.receiving_company_name ?? null,
        shipFromWarehouseName:
          (shipFromRec ? folioLocationName(shipFromRec.fields) : '') || row.ship_from_warehouse_raw || null,
        shipFromWarehouseKind: row.ship_from_warehouse_kind,
        shipToLocationName: (shipToRec ? folioLocationName(shipToRec.fields) : '') || row.ship_to_warehouse_raw || null,
        destinationCity: row.destination_city ?? null,
        vehicleGroupCode: row.vehicle_group_code ?? null,
        vehicleNumber: row.vehicle_number ?? null,
        orderDate: toDateOnly(row.order_date),
        pickupDate: toDateOnly(row.pickup_date),
        shippingDate: toDateOnly(row.shipping_date),
        arrivalDate: toDateOnly(row.arrival_date),
        actualReceivedDate: toDateOnly(row.actual_received_date),
        lineOrderedBoxQty: Number(row.line_ordered_box_qty),
        linePickupBoxQty: row.line_pickup_box_qty == null ? null : Number(row.line_pickup_box_qty),
        lineReceivedBoxQty: row.line_received_box_qty == null ? null : Number(row.line_received_box_qty),
        allocatedOrderedBoxQty: Number(row.allocated_ordered_box_qty),
        allocatedOrderedQtyTon: toNum(row.allocated_ordered_qty_ton),
        allocatedPickupBoxQty: row.allocated_pickup_box_qty == null ? null : Number(row.allocated_pickup_box_qty),
        allocatedPickupQtyTon: toNum(row.allocated_pickup_qty_ton),
        allocatedReceivedBoxQty: row.allocated_received_box_qty == null ? null : Number(row.allocated_received_box_qty),
        allocatedReceivedQtyTon: toNum(row.allocated_received_qty_ton),
        varianceBoxQty: row.variance_box_qty == null ? null : Number(row.variance_box_qty),
        varianceReason: row.variance_reason ?? null,
        varianceDisposition: row.variance_disposition,
        returnDisposition: (row.return_disposition ?? null) as PactaReturnDisposition | null,
        documentCount: docCountByBatch.get(row.dispatch_batch_id) ?? 0,
        receiptFileCount: (receiptFilesByLine.get(row.fulfillment_line_id) ?? []).length,
        receiptFiles: receiptFilesByLine.get(row.fulfillment_line_id) ?? [],
        notes: row.notes ?? null,
        createdByAuthUserId: row.created_by_auth_user_id ?? null,
        createdByDisplayName: null,
        createdAt:
          row.created_at instanceof Date
            ? row.created_at.toISOString()
            : typeof row.created_at === 'string' && row.created_at.trim()
              ? row.created_at
              : '',
      }
    })

    const confirmedOrders = orders.filter((o) => o.allocationStatus === 'confirmed')
    return {
      contractId: contract.id,
      code: contract.code,
      title: contract.title,
      contractKind: contract.contractKind,
      documentNature: contract.documentNature,
      addendumMode: contract.addendumMode ?? null,
      status: contract.status,
      customerGroupId: contract.customerGroupId,
      parentContractId: contract.parentContractId,
      effectiveDate: contract.effectiveDate,
      expiryDate: contract.expiryDate,
      createdAt: contract.createdAt,
      productProgress,
      frameworkRollup: frameworkRollupById.get(contract.id) ?? null,
      orders,
      summary: {
        totalOrderLines: confirmedOrders.length,
        pendingPickupLines: confirmedOrders.filter((o) => o.pickupStatus === 'pending_pickup').length,
        pickedUpInTransitLines: confirmedOrders.filter(
          (o) => o.pickupStatus === 'picked_up' && o.receiptStatus === 'pending_receipt',
        ).length,
        receivedLines: confirmedOrders.filter((o) => o.receiptStatus !== 'pending_receipt').length,
        partialReceiptLines: confirmedOrders.filter(
          (o) => normalizePactaReceiptStatus(o.receiptStatus, o.lineReceivedBoxQty, o.returnDisposition) === 'partial_receipt',
        ).length,
        partialReturnLines: confirmedOrders.filter(
          (o) => normalizePactaReceiptStatus(o.receiptStatus, o.lineReceivedBoxQty, o.returnDisposition) === 'partial_return',
        ).length,
        rejectedLines: confirmedOrders.filter(
          (o) => normalizePactaReceiptStatus(o.receiptStatus, o.lineReceivedBoxQty, o.returnDisposition) === 'rejected',
        ).length,
      },
    }
  })
}

export async function getContractFulfillmentProgress(
  client: Queryable,
  folioContractId: string,
  options: { includeDeleted?: boolean } = {},
): Promise<PactaContractFulfillmentProgress | null> {
  const contracts = await listPriceFreeFolioContracts(client, {
    id: folioContractId,
    includeDeleted: options.includeDeleted,
  })
  if (!contracts.length) return null
  const results = await computeContractFulfillmentProgressBatch(client, contracts)
  return results[0] ?? null
}

export async function listContractFulfillmentSummaries(
  client: Queryable,
  filters: {
    status?: FolioContractStatus
    contractKinds?: FolioContractKind[]
    query?: string
  } = {},
): Promise<PactaContractFulfillmentProgress[]> {
  const contracts = await listPriceFreeFolioContracts(client, filters)
  return computeContractFulfillmentProgressBatch(client, contracts)
}

/**
 * Computes a tail-quantity split preview when a requested order/dispatch exceeds
 * the primary contract's remaining available quota, automatically finding the next
 * active contract for the same customer group/counterparty, direction, and product.
 */
export async function previewCrossContractSplit(
  client: Queryable,
  input: {
    primaryContractId: string
    productId: string
    requestedBoxQty: number
    unitWeightKg?: number | null
  },
): Promise<CrossContractSplitPreview> {
  if (!Number.isInteger(input.requestedBoxQty) || input.requestedBoxQty <= 0) {
    throw new Error('请求数量必须是正整数箱数')
  }
  const primaryContracts = await listPriceFreeFolioContracts(client, { id: input.primaryContractId })
  const primary = primaryContracts[0]
  if (!primary) throw new Error(`合同不存在：${input.primaryContractId}`)
  assertExecutableContractNature(primary)

  const progress = (await computeContractFulfillmentProgressBatch(client, [primary]))[0]!
  const prodProg = progress.productProgress.find((p) => p.productId === input.productId)
  const unitWeightKg = input.unitWeightKg ?? prodProg?.unitWeightKg ?? null

  if (!prodProg || prodProg.remainingAvailableQty == null) {
    return {
      primaryContractId: primary.id,
      requestedBoxQty: input.requestedBoxQty,
      primaryAvailableBoxQty: null,
      needsSplit: false,
      allocations: [
        {
          folioContractId: primary.id,
          contractCode: primary.code,
          contractTitle: primary.title,
          allocatedBoxQty: input.requestedBoxQty,
          allocatedTon: boxesToTon(input.requestedBoxQty, unitWeightKg),
          allocationMode: 'single',
          splitSequence: 0,
          allocationStatus: 'confirmed',
        },
      ],
      overflowPendingBoxQty: 0,
    }
  }

  let availableBoxes = prodProg.remainingAvailableQty
  if (isTonUnit(prodProg.agreedUnit) && unitWeightKg && unitWeightKg > 0) {
    availableBoxes = Math.floor((prodProg.remainingAvailableQty * 1000) / unitWeightKg)
  } else {
    availableBoxes = Math.floor(prodProg.remainingAvailableQty)
  }

  if (availableBoxes >= input.requestedBoxQty) {
    return {
      primaryContractId: primary.id,
      requestedBoxQty: input.requestedBoxQty,
      primaryAvailableBoxQty: availableBoxes,
      needsSplit: false,
      allocations: [
        {
          folioContractId: primary.id,
          contractCode: primary.code,
          contractTitle: primary.title,
          allocatedBoxQty: input.requestedBoxQty,
          allocatedTon: boxesToTon(input.requestedBoxQty, unitWeightKg),
          allocationMode: 'single',
          splitSequence: 0,
          allocationStatus: 'confirmed',
        },
      ],
      overflowPendingBoxQty: 0,
    }
  }

  const allocations: CrossContractSplitPreview['allocations'] = []
  let remaining = input.requestedBoxQty
  let seq = 0

  if (availableBoxes > 0) {
    allocations.push({
      folioContractId: primary.id,
      contractCode: primary.code,
      contractTitle: primary.title,
      allocatedBoxQty: availableBoxes,
      allocatedTon: boxesToTon(availableBoxes, unitWeightKg),
      allocationMode: 'cross_contract_split',
      splitSequence: seq++,
      allocationStatus: 'confirmed',
    })
    remaining -= availableBoxes
  }

  // Locate next active contract with same kind, same product, and same customerGroup or counterparty.
  const allSameKind = await listPriceFreeFolioContracts(client, {
    status: 'active',
    contractKinds: [primary.contractKind],
  })
  const successorCandidates = allSameKind
    .filter((c) => {
      if (c.id === primary.id) return false
      if (c.documentNature === 'framework') return false
      if (c.documentNature === 'addendum' && c.addendumMode === 'override') return false
      if (!c.productIds.includes(input.productId)) return false
      const sameGroup = Boolean(primary.customerGroupId && c.customerGroupId === primary.customerGroupId)
      const sameCounterparty = primary.counterpartyEntityIds.some((eid) => c.counterpartyEntityIds.includes(eid))
      return sameGroup || sameCounterparty
    })
    .sort((a, b) => (a.effectiveDate ?? a.createdAt).localeCompare(b.effectiveDate ?? b.createdAt))

  if (successorCandidates.length > 0 && remaining > 0) {
    const candidateProgressList = await computeContractFulfillmentProgressBatch(client, successorCandidates)
    for (let i = 0; i < successorCandidates.length && remaining > 0; i++) {
      const cand = successorCandidates[i]!
      const candProg = candidateProgressList[i]!.productProgress.find((p) => p.productId === input.productId)
      let candAvail = Infinity
      if (candProg && candProg.remainingAvailableQty != null) {
        candAvail =
          isTonUnit(candProg.agreedUnit) && unitWeightKg && unitWeightKg > 0
            ? Math.floor((candProg.remainingAvailableQty * 1000) / unitWeightKg)
            : Math.floor(candProg.remainingAvailableQty)
      }
      if (candAvail <= 0) continue
      const take = Math.min(remaining, candAvail)
      allocations.push({
        folioContractId: cand.id,
        contractCode: cand.code,
        contractTitle: cand.title,
        allocatedBoxQty: take,
        allocatedTon: boxesToTon(take, unitWeightKg),
        allocationMode: 'cross_contract_split',
        splitSequence: seq++,
        allocationStatus: 'confirmed',
      })
      remaining -= take
    }
  }

  return {
    primaryContractId: primary.id,
    requestedBoxQty: input.requestedBoxQty,
    primaryAvailableBoxQty: availableBoxes,
    needsSplit: true,
    allocations,
    overflowPendingBoxQty: remaining,
  }
}

/**
 * Stage 1 (订单录入): Creates a Pacta order batch in `ordered` status (unassigned vehicle, pending_pickup)
 * along with its fulfillment lines and contract allocations.
 */
export async function createPactaOrderBatch(
  client: Queryable,
  input: CreatePactaOrderBatchInput,
): Promise<{ dispatchBatchId: string; batchCode: string; lineIds: string[]; allocationIds: string[] }> {
  await ensurePactaCoreSchema(client)
  await ensureContractHierarchyAndM2mSchema(client)
  if (!input.lines.length) throw new Error('订单至少需要一条产品明细')

  // Enforce executable contract guard (blocks framework contracts & override addendums)
  const referencedContractIds = input.lines.flatMap((line) =>
    (line.allocations ?? []).map((a) => a.folioContractId),
  )
  await assertExecutableContractsByIds(client, referencedContractIds)

  const batchId = randomUUID()
  const batchCode = await nextPactaCode(client, 'batches')
  const productRecords = await loadFolioRecordsByIds(
    client,
    input.lines.map((l) => l.productId),
  )

  await client.query(
    `INSERT INTO pacta.dispatch_batches (
      id, code, source_kind, business_type, attribution_status, attribution_reason, fulfillment_status,
      customer_group_id, customer_entity_id, receiving_company_name, upstream_entity_id,
      pickup_service_entity_id, delivery_service_entity_id,
      ship_from_warehouse_id, ship_from_warehouse_kind, ship_from_warehouse_raw,
      ship_to_location_id, ship_to_warehouse_raw, destination_city,
      receiver_name, receiver_phone, receiver_address, customer_receiving_time,
      order_date, arrival_date, raw_upstream_contract_number, raw_downstream_contract_number,
      notes, created_by_auth_user_id, updated_by_auth_user_id
    ) VALUES (
      $1,$2,$3,$4,$5,$6,'ordered',
      $7,$8,$9,$10,
      $11,$12,
      $13,$14,$15,
      $16,$17,$18,
      $19,$20,$21,$22,
      $23,$24,$25,$26,
      $27,$28,$28
    )`,
    [
      batchId,
      batchCode,
      input.sourceKind ?? 'pacta_native',
      input.businessType ?? 'normal_trade',
      input.attributionStatus ?? 'matched',
      input.attributionReason ?? null,
      input.customerGroupId ?? null,
      input.customerEntityId ?? null,
      input.receivingCompanyName ?? null,
      input.upstreamEntityId ?? null,
      input.pickupServiceEntityId ?? null,
      input.deliveryServiceEntityId ?? null,
      input.shipFromWarehouseId ?? null,
      input.shipFromWarehouseKind ?? 'external_other',
      input.shipFromWarehouseRaw ?? null,
      input.shipToLocationId ?? null,
      input.shipToWarehouseRaw ?? null,
      input.destinationCity ?? null,
      input.receiverName ?? null,
      input.receiverPhone ?? null,
      input.receiverAddress ?? null,
      input.customerReceivingTime ?? null,
      input.orderDate ?? null,
      input.arrivalDate ?? null,
      input.rawUpstreamContractNumber ?? null,
      input.rawDownstreamContractNumber ?? null,
      input.notes ?? null,
      input.actorAuthUserId ?? null,
    ],
  )

  const lineIds: string[] = []
  const allocationIds: string[] = []

  for (const [idx, line] of input.lines.entries()) {
    if (!Number.isInteger(line.orderedBoxQty) || line.orderedBoxQty <= 0) {
      throw new Error('订单箱数必须是正整数')
    }
    const lineId = line.id ?? randomUUID()
    const prodFields = productRecords.get(line.productId)?.fields
    const packageUnit = line.packageUnit?.trim() || extractProductPackageUnitFromFields(prodFields) || '箱'
    const unitWeightKg = line.unitWeightKg ?? extractProductUnitWeightKgFromFields(prodFields)
    const orderedQtyTon = boxesToTon(line.orderedBoxQty, unitWeightKg, line.orderedQtyTon)

    await client.query(
      `INSERT INTO pacta.fulfillment_lines (
        id, dispatch_batch_id, vehicle_group_id, line_no, product_id, package_unit, unit_weight_kg,
        ordered_box_qty, ordered_qty_ton, pickup_box_qty, pickup_qty_ton, pickup_status,
        received_box_qty, received_qty_ton, receipt_status, batch_text, pickup_notes, delivery_notes
      ) VALUES ($1,$2,NULL,$3,$4,$5,$6,$7,$8,NULL,NULL,'pending_pickup',NULL,NULL,'pending_receipt',$9,$10,$11)`,
      [
        lineId,
        batchId,
        idx + 1,
        line.productId,
        packageUnit,
        unitWeightKg,
        line.orderedBoxQty,
        orderedQtyTon,
        line.batchText ?? null,
        line.pickupNotes ?? null,
        line.deliveryNotes ?? null,
      ],
    )
    lineIds.push(lineId)

    for (const [allocIdx, alloc] of (line.allocations ?? []).entries()) {
      const allocId = randomUUID()
      const allocTon = boxesToTon(alloc.allocatedOrderedBoxQty, unitWeightKg)
      await client.query(
        `INSERT INTO pacta.contract_allocations (
          id, fulfillment_line_id, contract_direction, folio_contract_id, product_id,
          allocation_mode, split_sequence, allocated_ordered_box_qty, allocated_ordered_qty_ton,
          allocated_pickup_box_qty, allocated_pickup_qty_ton, allocated_received_box_qty, allocated_received_qty_ton,
          variance_disposition, allocation_status,
          folio_contract_product_id, input_mode, input_ratio_percent,
          fulfillment_role, cost_source_mode, explicit_fx_rate, paired_allocation_id, target_warehouse_folio_id
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,NULL,NULL,NULL,NULL,'keep_open',$10,$11,$12,$13,$14,$15,$16,$17,$18)`,
        [
          allocId,
          lineId,
          alloc.contractDirection,
          alloc.folioContractId,
          line.productId,
          alloc.allocationMode ?? 'single',
          alloc.splitSequence ?? allocIdx,
          alloc.allocatedOrderedBoxQty,
          allocTon,
          alloc.allocationStatus ?? 'confirmed',
          alloc.folioContractProductId ?? null,
          alloc.inputMode ?? 'quantity',
          alloc.inputRatioPercent ?? null,
          alloc.fulfillmentRole ?? 'direct_fulfillment',
          alloc.costSourceMode ?? 'contract_tier',
          alloc.explicitFxRate ?? null,
          alloc.pairedAllocationId ?? null,
          alloc.targetWarehouseFolioId ?? null,
        ],
      )
      allocationIds.push(allocId)
    }
  }

  return { dispatchBatchId: batchId, batchCode, lineIds, allocationIds }
}

/**
 * Stage 2 (提货运输与制单导出): Assigns vehicle group(s), records pickup & shipping details,
 * marks lines as `picked_up`, advances batch to `dispatched`, and attaches exported PDF document snapshots.
 */
export async function assignPactaDispatchAndPickup(
  client: Queryable,
  dispatchBatchId: string,
  input: AssignPactaDispatchInput,
): Promise<{ dispatchBatchId: string; vehicleGroups: Array<{ id: string; code: string }>; documentIds: string[] }> {
  await ensurePactaCoreSchema(client)
  const batch = (
    await client.query<QueryResultRow & { id: string; fulfillment_status: PactaFulfillmentStatus }>(
      `SELECT id, fulfillment_status FROM pacta.dispatch_batches WHERE id = $1 AND deleted_at IS NULL`,
      [dispatchBatchId],
    )
  ).rows[0]
  if (!batch) throw new Error(`履约批次不存在：${dispatchBatchId}`)
  if (batch.fulfillment_status === 'cancelled') throw new Error('已作废的履约批次不能排车提货')

  await client.query(
    `UPDATE pacta.dispatch_batches
     SET fill_date = COALESCE($2, fill_date),
         pickup_date = COALESCE($3, pickup_date),
         shipping_date = COALESCE($4, shipping_date),
         arrival_date = COALESCE($5, arrival_date),
         ship_from_warehouse_id = COALESCE($6, ship_from_warehouse_id),
         ship_from_warehouse_kind = COALESCE($7, ship_from_warehouse_kind),
         ship_from_warehouse_raw = COALESCE($8, ship_from_warehouse_raw),
         ship_to_location_id = COALESCE($9, ship_to_location_id),
         ship_to_warehouse_raw = COALESCE($10, ship_to_warehouse_raw),
         destination_city = COALESCE($11, destination_city),
         receiver_name = COALESCE($12, receiver_name),
         receiver_phone = COALESCE($13, receiver_phone),
         receiver_address = COALESCE($14, receiver_address),
         customer_receiving_time = COALESCE($15, customer_receiving_time),
         fulfillment_status = CASE WHEN fulfillment_status IN ('draft', 'ordered') THEN 'dispatched' ELSE fulfillment_status END,
         updated_by_auth_user_id = COALESCE($16, updated_by_auth_user_id),
         updated_at = now()
     WHERE id = $1`,
    [
      dispatchBatchId,
      input.fillDate ?? null,
      input.pickupDate ?? null,
      input.shippingDate ?? null,
      input.arrivalDate ?? null,
      input.shipFromWarehouseId ?? null,
      input.shipFromWarehouseKind ?? null,
      input.shipFromWarehouseRaw ?? null,
      input.shipToLocationId ?? null,
      input.shipToWarehouseRaw ?? null,
      input.destinationCity ?? null,
      input.receiverName ?? null,
      input.receiverPhone ?? null,
      input.receiverAddress ?? null,
      input.customerReceivingTime ?? null,
      input.actorAuthUserId ?? null,
    ],
  )

  const createdVehicles: Array<{ id: string; code: string }> = []
  const vehicleIdByKey = new Map<string, string>()

  for (const vehicle of input.vehicles) {
    const vehicleId = vehicle.id ?? randomUUID()
    const vehicleCode = await nextPactaCode(client, 'vehicles')
    await client.query(
      `INSERT INTO pacta.vehicle_groups (
        id, code, dispatch_batch_id, vehicle_key, vehicle_number, vehicle_type,
        driver_name, driver_phone, driver_id_card, external_shared_tonnage, external_tonnage_note
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [
        vehicleId,
        vehicleCode,
        dispatchBatchId,
        vehicle.vehicleKey ?? null,
        vehicle.vehicleNumber ?? null,
        vehicle.vehicleType ?? null,
        vehicle.driverName ?? null,
        vehicle.driverPhone ?? null,
        vehicle.driverIdCard ?? null,
        vehicle.externalSharedTonnage ?? null,
        vehicle.externalTonnageNote ?? null,
      ],
    )
    createdVehicles.push({ id: vehicleId, code: vehicleCode })
    if (vehicle.vehicleKey) vehicleIdByKey.set(vehicle.vehicleKey, vehicleId)

    for (const update of vehicle.lineUpdates) {
      const line = (
        await client.query<QueryResultRow & { id: string; ordered_box_qty: number; unit_weight_kg: string | number | null }>(
          `SELECT id, ordered_box_qty, unit_weight_kg FROM pacta.fulfillment_lines WHERE id = $1 AND dispatch_batch_id = $2`,
          [update.fulfillmentLineId, dispatchBatchId],
        )
      ).rows[0]
      if (!line) throw new Error(`履约明细行不存在：${update.fulfillmentLineId}`)

      const unitWeightKg = toNum(line.unit_weight_kg)
      const pickupBoxQty = update.pickupBoxQty ?? Number(line.ordered_box_qty)
      const pickupQtyTon = boxesToTon(pickupBoxQty, unitWeightKg, update.pickupQtyTon)

      await client.query(
        `UPDATE pacta.fulfillment_lines
         SET vehicle_group_id = $2,
             pickup_box_qty = $3,
             pickup_qty_ton = $4,
             pickup_status = 'picked_up',
             batch_text = COALESCE($5, batch_text),
             pickup_notes = COALESCE($6, pickup_notes),
             delivery_notes = COALESCE($7, delivery_notes),
             updated_at = now()
         WHERE id = $1`,
        [
          line.id,
          vehicleId,
          pickupBoxQty,
          pickupQtyTon,
          update.batchText ?? null,
          update.pickupNotes ?? null,
          update.deliveryNotes ?? null,
        ],
      )

      // Distribute pickup boxes across this line's contract allocations per direction (FIFO by split_sequence).
      for (const direction of ['purchase', 'sale'] as const) {
        const allocs = (
          await client.query<QueryResultRow & { id: string; allocated_ordered_box_qty: number }>(
            `SELECT id, allocated_ordered_box_qty
             FROM pacta.contract_allocations
             WHERE fulfillment_line_id = $1 AND contract_direction = $2 AND allocation_status <> 'cancelled'
             ORDER BY split_sequence ASC, id ASC`,
            [line.id, direction],
          )
        ).rows
        let remainingPickup = pickupBoxQty
        for (let i = 0; i < allocs.length; i++) {
          const alloc = allocs[i]!
          const isLast = i === allocs.length - 1
          const assigned = isLast ? remainingPickup : Math.min(remainingPickup, Number(alloc.allocated_ordered_box_qty))
          remainingPickup = Math.max(0, remainingPickup - assigned)
          await client.query(
            `UPDATE pacta.contract_allocations
             SET allocated_pickup_box_qty = $2,
                 allocated_pickup_qty_ton = $3,
                 updated_at = now()
             WHERE id = $1`,
            [alloc.id, assigned, boxesToTon(assigned, unitWeightKg)],
          )
        }
      }
    }
  }

  const documentIds: string[] = []
  for (const doc of input.documents ?? []) {
    const docId = randomUUID()
    const vehicleGroupId = doc.vehicleKey ? (vehicleIdByKey.get(doc.vehicleKey) ?? null) : (createdVehicles[0]?.id ?? null)
    const revRow = (
      await client.query<QueryResultRow & { max_rev: number | null }>(
        `SELECT MAX(document_revision) AS max_rev FROM pacta.dispatch_documents WHERE dispatch_batch_id = $1 AND side = $2`,
        [dispatchBatchId, doc.side],
      )
    ).rows[0]
    const nextRev = Number(revRow?.max_rev ?? 0) + 1
    await client.query(
      `INSERT INTO pacta.dispatch_documents (
        id, dispatch_batch_id, vehicle_group_id, side, document_revision, export_id,
        file_name, sha256, storage_key, snapshot_json, exported_by_auth_user_id
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::jsonb,$11)`,
      [
        docId,
        dispatchBatchId,
        vehicleGroupId,
        doc.side,
        nextRev,
        doc.exportId ?? null,
        doc.fileName,
        doc.sha256 ?? null,
        doc.storageKey ?? null,
        JSON.stringify(doc.snapshotJson ?? {}),
        input.actorAuthUserId ?? null,
      ],
    )
    documentIds.push(docId)
  }

  return { dispatchBatchId, vehicleGroups: createdVehicles, documentIds }
}

/**
 * Stage 3 (到货实收回填): Records customer received quantity on a fulfillment line,
 * applies FIFO settlement across cross-contract splits (older contract settled first by split_sequence
 * unless explicit overrides are supplied), and rolls up parent batch fulfillment_status.
 */
export async function recordPactaReceipt(
  client: Queryable,
  fulfillmentLineId: string,
  input: RecordPactaReceiptInput,
): Promise<{
  fulfillmentLineId: string
  dispatchBatchId: string
  receiptStatus: PactaReceiptStatus
  varianceBoxQty: number
  batchFulfillmentStatus: PactaFulfillmentStatus
}> {
  if (!Number.isInteger(input.receivedBoxQty) || input.receivedBoxQty < 0) {
    throw new Error('实收箱数必须是非负整数')
  }

  const line = (
    await client.query<
      QueryResultRow & {
        id: string
        dispatch_batch_id: string
        ordered_box_qty: number
        pickup_box_qty: number | null
        unit_weight_kg: string | number | null
      }
    >(
      `SELECT id, dispatch_batch_id, ordered_box_qty, pickup_box_qty, unit_weight_kg
       FROM pacta.fulfillment_lines WHERE id = $1`,
      [fulfillmentLineId],
    )
  ).rows[0]
  if (!line) throw new Error(`履约明细行不存在：${fulfillmentLineId}`)

  const unitWeightKg = toNum(line.unit_weight_kg)
  const effectivePickupBoxes =
    line.pickup_box_qty != null ? Number(line.pickup_box_qty) : Number(line.ordered_box_qty)
  const varianceBoxQty = Math.max(0, effectivePickupBoxes - input.receivedBoxQty)
  if (input.receiptMode === 'full_receipt' && input.receivedBoxQty !== effectivePickupBoxes) {
    throw new Error('足额实收的实收箱数必须等于实际提货箱数')
  }
  if (input.receiptMode === 'rejected' && input.receivedBoxQty !== 0) {
    throw new Error('整单拒收的实收箱数必须为 0')
  }
  if (
    (input.receiptMode === 'partial_receipt' || input.receiptMode === 'partial_return') &&
    (input.receivedBoxQty <= 0 || input.receivedBoxQty >= effectivePickupBoxes)
  ) {
    throw new Error('部分签收/部分退货的实收箱数必须大于 0 且小于实际提货箱数')
  }
  const isPartialQty = input.receivedBoxQty > 0 && input.receivedBoxQty < effectivePickupBoxes
  const isPartialReceiptMode =
    isPartialQty &&
    (input.receiptMode === 'partial_receipt' ||
      (!input.receiptMode && input.returnDisposition === 'damaged_loss'))
  const receiptStatus: PactaReceiptStatus =
    input.receivedBoxQty === 0
      ? 'rejected'
      : isPartialReceiptMode
        ? 'partial_receipt'
        : isPartialQty
          ? 'partial_return'
          : 'received'
  const returnDisposition: PactaReturnDisposition | null =
    receiptStatus === 'received'
      ? null
      : receiptStatus === 'partial_receipt'
        ? 'damaged_loss'
        : receiptStatus === 'partial_return'
          ? 'reusable'
          : input.returnDisposition === 'damaged_loss'
            ? 'damaged_loss'
            : 'reusable'
  const receivedQtyTon = boxesToTon(input.receivedBoxQty, unitWeightKg, input.receivedQtyTon)

  await client.query(
    `UPDATE pacta.fulfillment_lines
     SET received_box_qty = $2,
         received_qty_ton = $3,
         variance_box_qty = $4,
         variance_reason = $5,
         receipt_status = $6,
         return_disposition = $7,
         pickup_status = CASE WHEN pickup_status = 'pending_pickup' THEN 'picked_up' ELSE pickup_status END,
         pickup_box_qty = COALESCE(pickup_box_qty, ordered_box_qty),
         pickup_qty_ton = COALESCE(pickup_qty_ton, ordered_qty_ton),
         updated_at = now()
     WHERE id = $1`,
    [
      fulfillmentLineId,
      input.receivedBoxQty,
      receivedQtyTon,
      varianceBoxQty,
      input.varianceReason ?? null,
      receiptStatus,
      returnDisposition,
    ],
  )

  const overrideMap = new Map((input.allocationReceivedOverrides ?? []).map((o) => [o.allocationId, o]))

  for (const direction of ['purchase', 'sale'] as const) {
    const allocs = (
      await client.query<
        QueryResultRow & {
          id: string
          allocated_ordered_box_qty: number
          allocated_pickup_box_qty: number | null
        }
      >(
        `SELECT id, allocated_ordered_box_qty, allocated_pickup_box_qty
         FROM pacta.contract_allocations
         WHERE fulfillment_line_id = $1 AND contract_direction = $2 AND allocation_status <> 'cancelled'
         ORDER BY split_sequence ASC, id ASC`,
        [fulfillmentLineId, direction],
      )
    ).rows

    let remainingReceived = input.receivedBoxQty
    for (let i = 0; i < allocs.length; i++) {
      const alloc = allocs[i]!
      const override = overrideMap.get(alloc.id)
      const isLast = i === allocs.length - 1
      const allocCap = Number(alloc.allocated_pickup_box_qty ?? alloc.allocated_ordered_box_qty)
      const assignedBoxes = override
        ? override.receivedBoxQty
        : isLast
          ? remainingReceived
          : Math.min(remainingReceived, allocCap)
      remainingReceived = Math.max(0, remainingReceived - assignedBoxes)
      const disposition = override?.varianceDisposition ?? input.varianceDisposition ?? 'keep_open'

      await client.query(
        `UPDATE pacta.contract_allocations
         SET allocated_received_box_qty = $2,
             allocated_received_qty_ton = $3,
             variance_disposition = $4,
             updated_at = now()
         WHERE id = $1`,
        [alloc.id, assignedBoxes, boxesToTon(assignedBoxes, unitWeightKg), disposition],
      )
    }
  }

  const siblingLines = (
    await client.query<QueryResultRow & { receipt_status: PactaReceiptStatus; received_box_qty: number | null }>(
      `SELECT receipt_status, received_box_qty FROM pacta.fulfillment_lines WHERE dispatch_batch_id = $1 AND pickup_status <> 'cancelled'`,
      [line.dispatch_batch_id],
    )
  ).rows
  const allReceived = siblingLines.length > 0 && siblingLines.every((r) => r.receipt_status !== 'pending_receipt')
  const allRejected =
    allReceived &&
    siblingLines.every(
      (r) => normalizePactaReceiptStatus(r.receipt_status, r.received_box_qty) === 'rejected',
    )
  const anyReceived = siblingLines.some((r) => r.receipt_status !== 'pending_receipt')
  const batchFulfillmentStatus: PactaFulfillmentStatus = allRejected
    ? 'rejected'
    : allReceived
      ? 'received'
      : anyReceived
        ? 'partially_received'
        : 'dispatched'

  await client.query(
    `UPDATE pacta.dispatch_batches
     SET fulfillment_status = $2,
         actual_received_date = COALESCE($3, actual_received_date),
         updated_by_auth_user_id = COALESCE($4, updated_by_auth_user_id),
         updated_at = now()
     WHERE id = $1`,
    [line.dispatch_batch_id, batchFulfillmentStatus, input.actualReceivedDate ?? null, input.actorAuthUserId ?? null],
  )

  if (Array.isArray(input.receiptFileIds) && input.receiptFileIds.length > 0) {
    await ensurePactaCoreSchema(client)
    const uniqueFileIds = [...new Set(input.receiptFileIds.map((id) => id.trim()).filter(Boolean))]
    for (const fileId of uniqueFileIds) {
      await client.query(
        `INSERT INTO pacta.fulfillment_line_receipt_files (
           id, fulfillment_line_id, dispatch_batch_id, file_id, uploaded_by_auth_user_id
         ) VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (fulfillment_line_id, file_id) DO NOTHING`,
        [randomUUID(), fulfillmentLineId, line.dispatch_batch_id, fileId, input.actorAuthUserId ?? null],
      )
    }
  }

  return {
    fulfillmentLineId,
    dispatchBatchId: line.dispatch_batch_id,
    receiptStatus,
    varianceBoxQty,
    batchFulfillmentStatus,
  }
}

/**
 * Idempotent FormDesk PDF export sync into `pacta.*`.
 * Uses `source_export_key = 'formdesk:' + sessionId` with a transaction-scoped advisory lock
 * so repeated PDF exports (pickup + delivery, or revised edits) update in place without double deduction.
 */
export async function syncFormDeskExportToPacta(
  client: Queryable,
  payload: FormDeskExportSyncPayload,
): Promise<FormDeskExportSyncResult> {
  await ensurePactaCoreSchema(client)
  const sessionKey = payload.sessionId?.trim() || payload.exportId?.trim()
  if (!sessionKey) throw new Error('缺少 FormDesk 同步会话标识')
  if (!payload.lines.length) throw new Error('FormDesk 导出单据缺少货物明细行')

  const sourceExportKey = `formdesk:${sessionKey}`
  await tryAdvisoryXactLock(client, sourceExportKey)

  const existingBatch = (
    await client.query<
      QueryResultRow & {
        id: string
        code: string
        export_revision: number
        fulfillment_status: PactaFulfillmentStatus
      }
    >(
      `SELECT id, code, export_revision, fulfillment_status
       FROM pacta.dispatch_batches WHERE source_export_key = $1 AND deleted_at IS NULL LIMIT 1`,
      [sourceExportKey],
    )
  ).rows[0]

  // Check if Pacta has already recorded manual receipt or manual cross-contract split on this batch
  let preservedManualReceipt = false
  if (existingBatch) {
    const receiptCheck = await client.query(
      `SELECT 1 FROM pacta.fulfillment_lines WHERE dispatch_batch_id = $1 AND receipt_status <> 'pending_receipt' LIMIT 1`,
      [existingBatch.id],
    )
    const splitCheck = await client.query(
      `SELECT 1 FROM pacta.contract_allocations ca
       JOIN pacta.fulfillment_lines fl ON fl.id = ca.fulfillment_line_id
       WHERE fl.dispatch_batch_id = $1 AND ca.allocation_mode = 'cross_contract_split' LIMIT 1`,
      [existingBatch.id],
    )
    preservedManualReceipt = Boolean(receiptCheck.rowCount || splitCheck.rowCount)
  }

  // Match upstream purchase contract & downstream sale contract by Folio code, exact title, or unique token inside title
  const allActiveContracts = await listPriceFreeFolioContracts(client, { status: 'active' })
  const matchContract = (
    direction: PactaContractDirection,
    rawNumber: string | null | undefined,
  ): { contract: PriceFreeFolioContract | null; reason: string | null } => {
    const result = matchContractByRef(
      allActiveContracts.filter((c) => c.contractKind === direction),
      rawNumber,
    )
    if (result.status === 'empty') {
      return { contract: null, reason: `${direction === 'purchase' ? '上游' : '下游'}未填合同号` }
    }
    if (result.status === 'matched' && result.match) {
      if (result.match.documentNature === 'framework') {
        return {
          contract: null,
          reason: `框架合同 ${result.match.code} 不可直接提货出库，请改绑具体执行子单`,
        }
      }
      if (result.match.documentNature === 'addendum' && result.match.addendumMode === 'override') {
        return {
          contract: null,
          reason: `修订覆盖型补充协议 ${result.match.code} 已并入主合同，请绑定对应主合同`,
        }
      }
      return { contract: result.match, reason: null }
    }
    if (result.status === 'ambiguous') {
      return { contract: null, reason: `命中多份${direction === 'purchase' ? '采购' : '销售'}合同候选` }
    }
    return { contract: null, reason: `合同号 ${rawNumber?.trim()} 尚未在 Folio 建档` }
  }

  const upstreamMatch = payload.rawUpstreamContractNumber?.trim()
    ? matchContract('purchase', payload.rawUpstreamContractNumber)
    : { contract: null, reason: null }
  const downstreamMatch = payload.rawDownstreamContractNumber?.trim()
    ? matchContract('sale', payload.rawDownstreamContractNumber)
    : { contract: null, reason: null }

  const reasons: string[] = []
  if (upstreamMatch.reason) reasons.push(upstreamMatch.reason)
  if (downstreamMatch.reason) reasons.push(downstreamMatch.reason)
  if (!upstreamMatch.contract && !downstreamMatch.contract && !reasons.length) {
    reasons.push('未填合同号')
  }

  // Check tail quota overflow for matched contracts
  const matchedContracts: FormDeskExportSyncResult['matchedContracts'] = []
  const checkMatchedQuota = async (direction: PactaContractDirection, contract: PriceFreeFolioContract) => {
    const progress = (await computeContractFulfillmentProgressBatch(client, [contract]))[0]!
    let hasOverflow = false
    for (const line of payload.lines) {
      const prodProg = progress.productProgress.find((p) => p.productId === line.productId)
      if (prodProg && !prodProg.isFrameworkUnlimited && prodProg.remainingAvailableQty != null) {
        const lineQty = direction === 'purchase' ? (line.pickupBoxQty ?? line.orderedBoxQty) : line.orderedBoxQty
        const availBoxes =
          isTonUnit(prodProg.agreedUnit) && prodProg.unitWeightKg && prodProg.unitWeightKg > 0
            ? Math.floor((prodProg.remainingAvailableQty * 1000) / prodProg.unitWeightKg)
            : Math.floor(prodProg.remainingAvailableQty)
        if (availBoxes < lineQty) {
          hasOverflow = true
        }
      }
    }
    const status: PactaAllocationStatus = hasOverflow ? 'pending_confirm' : 'confirmed'
    if (hasOverflow) {
      reasons.push(`${direction === 'purchase' ? '采购' : '销售'}合同 ${contract.code} 尾量不足待拆分`)
    }
    matchedContracts.push({ direction, folioContractId: contract.id, status })
  }

  if (upstreamMatch.contract) await checkMatchedQuota('purchase', upstreamMatch.contract)
  if (downstreamMatch.contract) await checkMatchedQuota('sale', downstreamMatch.contract)

  const attributionStatus: PactaAttributionStatus =
    reasons.length === 0 && matchedContracts.some((m) => m.status === 'confirmed') ? 'matched' : 'pending_attribution'
  const attributionReason = reasons.length ? reasons.join('；') : null

  const batchId = existingBatch?.id ?? randomUUID()
  const batchCode = existingBatch?.code ?? (await nextPactaCode(client, 'batches'))
  const nextRevision = existingBatch ? Number(existingBatch.export_revision) + 1 : 1

  if (!existingBatch) {
    await client.query(
      `INSERT INTO pacta.dispatch_batches (
        id, code, source_kind, source_export_key, export_revision,
        business_type, attribution_status, attribution_reason, fulfillment_status,
        customer_group_id, customer_entity_id, receiving_company_name, upstream_entity_id,
        pickup_service_entity_id, delivery_service_entity_id,
        ship_from_warehouse_id, ship_from_warehouse_kind, ship_from_warehouse_raw,
        ship_to_location_id, ship_to_warehouse_raw, destination_city,
        receiver_name, receiver_phone, receiver_address, customer_receiving_time,
        order_date, fill_date, pickup_date, shipping_date, arrival_date,
        raw_upstream_contract_number, raw_downstream_contract_number,
        created_by_auth_user_id, updated_by_auth_user_id
      ) VALUES (
        $1,$2,'formdesk_sync',$3,1,
        $4,$5,$6,'dispatched',
        $7,$8,$9,$10,
        $11,$12,
        $13,$14,$15,
        $16,$17,$18,
        $19,$20,$21,$22,
        $23,$24,$25,$26,$27,
        $28,$29,
        $30,$30
      )`,
      [
        batchId,
        batchCode,
        sourceExportKey,
        payload.businessType ?? 'normal_trade',
        attributionStatus,
        attributionReason,
        payload.customerGroupId ?? null,
        payload.customerEntityId ?? null,
        payload.receivingCompanyName ?? null,
        payload.upstreamEntityId ?? null,
        payload.pickupServiceEntityId ?? null,
        payload.deliveryServiceEntityId ?? null,
        payload.shipFromWarehouseId ?? null,
        payload.shipFromWarehouseKind ?? 'external_other',
        payload.shipFromWarehouseRaw ?? null,
        payload.shipToLocationId ?? null,
        payload.shipToWarehouseRaw ?? null,
        payload.destinationCity ?? null,
        payload.receiverName ?? null,
        payload.receiverPhone ?? null,
        payload.receiverAddress ?? null,
        payload.customerReceivingTime ?? null,
        payload.fillDate ?? payload.pickupDate ?? null,
        payload.fillDate ?? null,
        payload.pickupDate ?? null,
        payload.shippingDate ?? null,
        payload.arrivalDate ?? null,
        payload.rawUpstreamContractNumber ?? null,
        payload.rawDownstreamContractNumber ?? null,
        payload.actorAuthUserId ?? null,
      ],
    )
  } else if (preservedManualReceipt) {
    // Do not clobber already-received quantities or manual cross-contract splits; record revision alert & attach PDF snapshot.
    await client.query(
      `UPDATE pacta.dispatch_batches
       SET export_revision = $2,
           revision_alert = '上游制单台已修订原单并重导 PDF，请复核实收与合同分摊',
           updated_by_auth_user_id = COALESCE($3, updated_by_auth_user_id),
           updated_at = now()
       WHERE id = $1`,
      [batchId, nextRevision, payload.actorAuthUserId ?? null],
    )
  } else {
    await client.query(
      `UPDATE pacta.dispatch_batches
       SET export_revision = $2,
           business_type = $3,
           attribution_status = $4,
           attribution_reason = $5,
           customer_group_id = $6,
           customer_entity_id = $7,
           receiving_company_name = $8,
           upstream_entity_id = $9,
           pickup_service_entity_id = $10,
           delivery_service_entity_id = $11,
           ship_from_warehouse_id = $12,
           ship_from_warehouse_kind = $13,
           ship_from_warehouse_raw = $14,
           ship_to_location_id = $15,
           ship_to_warehouse_raw = $16,
           destination_city = $17,
           receiver_name = $18,
           receiver_phone = $19,
           receiver_address = $20,
           customer_receiving_time = $21,
           fill_date = $22,
           pickup_date = $23,
           shipping_date = $24,
           arrival_date = $25,
           raw_upstream_contract_number = $26,
           raw_downstream_contract_number = $27,
           updated_by_auth_user_id = COALESCE($28, updated_by_auth_user_id),
           updated_at = now()
       WHERE id = $1`,
      [
        batchId,
        nextRevision,
        payload.businessType ?? 'normal_trade',
        attributionStatus,
        attributionReason,
        payload.customerGroupId ?? null,
        payload.customerEntityId ?? null,
        payload.receivingCompanyName ?? null,
        payload.upstreamEntityId ?? null,
        payload.pickupServiceEntityId ?? null,
        payload.deliveryServiceEntityId ?? null,
        payload.shipFromWarehouseId ?? null,
        payload.shipFromWarehouseKind ?? 'external_other',
        payload.shipFromWarehouseRaw ?? null,
        payload.shipToLocationId ?? null,
        payload.shipToWarehouseRaw ?? null,
        payload.destinationCity ?? null,
        payload.receiverName ?? null,
        payload.receiverPhone ?? null,
        payload.receiverAddress ?? null,
        payload.customerReceivingTime ?? null,
        payload.fillDate ?? null,
        payload.pickupDate ?? null,
        payload.shippingDate ?? null,
        payload.arrivalDate ?? null,
        payload.rawUpstreamContractNumber ?? null,
        payload.rawDownstreamContractNumber ?? null,
        payload.actorAuthUserId ?? null,
      ],
    )
    // Replace lines & vehicles in place (only safe because no manual receipt/split exists)
    await client.query(`DELETE FROM pacta.fulfillment_lines WHERE dispatch_batch_id = $1`, [batchId])
    await client.query(`DELETE FROM pacta.vehicle_groups WHERE dispatch_batch_id = $1`, [batchId])
  }

  if (!preservedManualReceipt) {
    const productRecords = await loadFolioRecordsByIds(
      client,
      payload.lines.map((l) => l.productId),
    )
    const vehicleGroupByKey = new Map<string, string>()

    for (const [idx, line] of payload.lines.entries()) {
      const vKey = line.vehicleKey?.trim() || line.vehicleNumber?.trim() || 'vehicle-1'
      let vehicleGroupId = vehicleGroupByKey.get(vKey)
      if (!vehicleGroupId) {
        vehicleGroupId = randomUUID()
        const vehicleCode = await nextPactaCode(client, 'vehicles')
        await client.query(
          `INSERT INTO pacta.vehicle_groups (
            id, code, dispatch_batch_id, vehicle_key, vehicle_number, vehicle_type,
            driver_name, driver_phone, driver_id_card
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
          [
            vehicleGroupId,
            vehicleCode,
            batchId,
            vKey,
            line.vehicleNumber ?? null,
            line.vehicleType ?? null,
            line.driverName ?? null,
            line.driverPhone ?? null,
            line.driverIdCard ?? null,
          ],
        )
        vehicleGroupByKey.set(vKey, vehicleGroupId)
      }

      const prodFields = productRecords.get(line.productId)?.fields
      const packageUnit = line.packageUnit?.trim() || extractProductPackageUnitFromFields(prodFields) || '箱'
      const unitWeightKg = line.unitWeightKg ?? extractProductUnitWeightKgFromFields(prodFields)
      const orderedBoxQty = line.orderedBoxQty
      const orderedQtyTon = boxesToTon(orderedBoxQty, unitWeightKg, line.orderedQtyTon)
      const pickupBoxQty = line.pickupBoxQty ?? orderedBoxQty
      const pickupQtyTon = boxesToTon(pickupBoxQty, unitWeightKg, line.pickupQtyTon)
      const lineId = randomUUID()

      await client.query(
        `INSERT INTO pacta.fulfillment_lines (
          id, dispatch_batch_id, vehicle_group_id, line_no, product_id, package_unit, unit_weight_kg,
          ordered_box_qty, ordered_qty_ton, pickup_box_qty, pickup_qty_ton, pickup_status,
          received_box_qty, received_qty_ton, receipt_status, batch_text, pickup_notes, delivery_notes
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,'picked_up',NULL,NULL,'pending_receipt',$12,$13,$14)`,
        [
          lineId,
          batchId,
          vehicleGroupId,
          idx + 1,
          line.productId,
          packageUnit,
          unitWeightKg,
          orderedBoxQty,
          orderedQtyTon,
          pickupBoxQty,
          pickupQtyTon,
          line.batchText ?? null,
          line.pickupNotes ?? null,
          line.deliveryNotes ?? null,
        ],
      )

      for (const matched of matchedContracts) {
        await client.query(
          `INSERT INTO pacta.contract_allocations (
            id, fulfillment_line_id, contract_direction, folio_contract_id, product_id,
            allocation_mode, split_sequence, allocated_ordered_box_qty, allocated_ordered_qty_ton,
            allocated_pickup_box_qty, allocated_pickup_qty_ton, allocated_received_box_qty, allocated_received_qty_ton,
            variance_disposition, allocation_status
          ) VALUES ($1,$2,$3,$4,$5,'single',0,$6,$7,$8,$9,NULL,NULL,'keep_open',$10)`,
          [
            randomUUID(),
            lineId,
            matched.direction,
            matched.folioContractId,
            line.productId,
            orderedBoxQty,
            orderedQtyTon,
            pickupBoxQty,
            pickupQtyTon,
            matched.status,
          ],
        )
      }
    }
  }

  // Always attach latest document snapshot idempotently
  await client.query(
    `INSERT INTO pacta.dispatch_documents (
      id, dispatch_batch_id, vehicle_group_id, side, document_revision, export_id,
      file_name, sha256, storage_key, snapshot_json, exported_by_auth_user_id
    ) VALUES ($1,$2,NULL,$3,$4,$5,$6,$7,$8,$9::jsonb,$10)`,
    [
      randomUUID(),
      batchId,
      payload.side,
      nextRevision,
      payload.exportId,
      payload.fileName,
      payload.sha256 ?? null,
      payload.storageKey ?? null,
      JSON.stringify(payload.snapshotJson ?? {}),
      payload.actorAuthUserId ?? null,
    ],
  )

  return {
    dispatchBatchId: batchId,
    batchCode,
    exportRevision: nextRevision,
    attributionStatus,
    attributionReason,
    preservedManualReceipt,
    matchedContracts,
  }
}

/**
 * Price-free and PII-free projection for Stoka (计划).
 * Strictly filters `business_type = 'normal_trade'`, `ship_from_warehouse_kind = 'xsy_port_warehouse'`,
 * and `fulfillment_status <> 'cancelled'`, computing `warehouseDeductionDate = coalesce(pickup_date, shipping_date, arrival_date)`.
 */
export async function listStokaCustomerOrdersProjection(
  client: Queryable,
  filters: {
    startDate?: string
    endDate?: string
    customerGroupId?: string
    productId?: string
    shipFromWarehouseId?: string
  } = {},
): Promise<StokaCustomerOrderProjection[]> {
  const hasPacta = await client
    .query(`SELECT 1 FROM pacta.fulfillment_lines LIMIT 0`)
    .then(() => true)
    .catch((err) => {
      if (isMissingRelationOrSchemaError(err)) return false
      throw err
    })
  if (!hasPacta) return []

  const conditions = [
    `db.business_type = 'normal_trade'`,
    `db.ship_from_warehouse_kind = 'xsy_port_warehouse'`,
    `db.fulfillment_status <> 'cancelled'`,
    `db.deleted_at IS NULL`,
    `fl.pickup_status <> 'cancelled'`,
  ]
  const params: unknown[] = []
  let idx = 1

  if (filters.customerGroupId) {
    conditions.push(`db.customer_group_id = $${idx++}`)
    params.push(filters.customerGroupId)
  }
  if (filters.productId) {
    conditions.push(`fl.product_id = $${idx++}`)
    params.push(filters.productId)
  }
  if (filters.shipFromWarehouseId) {
    conditions.push(`db.ship_from_warehouse_id = $${idx++}`)
    params.push(filters.shipFromWarehouseId)
  }

  const rows = (
    await client.query<
      QueryResultRow & {
        fulfillment_line_id: string
        dispatch_batch_id: string
        batch_code: string
        fulfillment_status: PactaFulfillmentStatus
        attribution_status: PactaAttributionStatus
        pickup_status: PactaPickupStatus
        receipt_status: PactaReceiptStatus
        return_disposition: PactaReturnDisposition | null
        customer_group_id: string | null
        customer_entity_id: string | null
        receiving_company_name: string | null
        product_id: string
        package_unit: string
        unit_weight_kg: string | number | null
        ship_from_warehouse_id: string | null
        ship_from_warehouse_raw: string | null
        ship_to_location_id: string | null
        ship_to_warehouse_raw: string | null
        destination_city: string | null
        order_date: Date | string | null
        pickup_date: Date | string | null
        shipping_date: Date | string | null
        arrival_date: Date | string | null
        actual_received_date: Date | string | null
        ordered_box_qty: number
        ordered_qty_ton: string | number | null
        pickup_box_qty: number | null
        pickup_qty_ton: string | number | null
        received_box_qty: number | null
        received_qty_ton: string | number | null
      }
    >(
      `SELECT
         fl.id AS fulfillment_line_id,
         fl.dispatch_batch_id,
         db.code AS batch_code,
         db.fulfillment_status,
         db.attribution_status,
         fl.pickup_status,
         fl.receipt_status,
         fl.return_disposition,
         db.customer_group_id,
         db.customer_entity_id,
         db.receiving_company_name,
         fl.product_id,
         fl.package_unit,
         fl.unit_weight_kg,
         db.ship_from_warehouse_id,
         db.ship_from_warehouse_raw,
         db.ship_to_location_id,
         db.ship_to_warehouse_raw,
         db.destination_city,
         db.order_date,
         db.pickup_date,
         db.shipping_date,
         db.arrival_date,
         db.actual_received_date,
         fl.ordered_box_qty,
         fl.ordered_qty_ton,
         fl.pickup_box_qty,
         fl.pickup_qty_ton,
         fl.received_box_qty,
         fl.received_qty_ton
       FROM pacta.fulfillment_lines fl
       JOIN pacta.dispatch_batches db ON db.id = fl.dispatch_batch_id
       WHERE ${conditions.join(' AND ')}
       ORDER BY COALESCE(db.arrival_date, db.shipping_date, db.pickup_date, db.order_date) DESC NULLS LAST,
                db.created_at DESC, fl.line_no ASC`,
      params,
    )
  ).rows

  if (!rows.length) return []

  const lineIds = rows.map((r) => r.fulfillment_line_id)
  const linePlaceholders = lineIds.map((_, i) => `$${i + 1}`).join(', ')
  const saleAllocRows = (
    await client.query<
      QueryResultRow & {
        id: string
        fulfillment_line_id: string
        folio_contract_id: string
        contract_code: string
        contract_title: string | null
        allocated_ordered_box_qty: number
        allocated_received_box_qty: number | null
        variance_disposition: PactaVarianceDisposition
        allocation_status: PactaAllocationStatus
      }
    >(
      `SELECT
         ca.id,
         ca.fulfillment_line_id,
         ca.folio_contract_id,
         fc.code AS contract_code,
         fc.title AS contract_title,
         ca.allocated_ordered_box_qty,
         ca.allocated_received_box_qty,
         ca.variance_disposition,
         ca.allocation_status
       FROM pacta.contract_allocations ca
       JOIN folio.contracts fc ON fc.id = ca.folio_contract_id
       WHERE ca.fulfillment_line_id IN (${linePlaceholders})
         AND ca.contract_direction = 'sale'
         AND ca.allocation_status <> 'cancelled'
         AND fc.status <> 'deleted'
       ORDER BY ca.split_sequence ASC, ca.id ASC`,
      lineIds,
    )
  ).rows

  const saleAllocsByLine = new Map<string, StokaCustomerOrderProjection['saleContractAllocations']>()
  for (const row of saleAllocRows) {
    const list = saleAllocsByLine.get(row.fulfillment_line_id) ?? []
    list.push({
      allocationId: row.id,
      folioContractId: row.folio_contract_id,
      contractCode: row.contract_code,
      contractTitle: row.contract_title,
      allocatedOrderedBoxQty: Number(row.allocated_ordered_box_qty),
      allocatedReceivedBoxQty: row.allocated_received_box_qty == null ? null : Number(row.allocated_received_box_qty),
      varianceDisposition: row.variance_disposition ?? 'keep_open',
      allocationStatus: row.allocation_status,
    })
    saleAllocsByLine.set(row.fulfillment_line_id, list)
  }

  const locationIds = rows.flatMap((r) => [r.ship_from_warehouse_id, r.ship_to_location_id]).filter((v): v is string => Boolean(v))
  const locationsMap = await loadFolioRecordsByIds(client, locationIds)

  return rows
    .map((row): StokaCustomerOrderProjection => {
      const orderDate = toDateOnly(row.order_date)
      const pickupDate = toDateOnly(row.pickup_date)
      const shippingDate = toDateOnly(row.shipping_date)
      const arrivalDate = toDateOnly(row.arrival_date)
      const actualReceivedDate = toDateOnly(row.actual_received_date)
      const warehouseDeductionDate = pickupDate ?? shippingDate ?? arrivalDate ?? orderDate
      const unitWeightKg = toNum(row.unit_weight_kg)
      const orderedBoxQty = Number(row.ordered_box_qty)
      const outboundBoxQty = Number(row.pickup_box_qty ?? row.ordered_box_qty)
      const outboundQtyTon =
        toNum(row.pickup_qty_ton) ?? toNum(row.ordered_qty_ton) ?? boxesToTon(outboundBoxQty, unitWeightKg)
      const shipFromRec = row.ship_from_warehouse_id ? locationsMap.get(row.ship_from_warehouse_id) : undefined
      const shipToRec = row.ship_to_location_id ? locationsMap.get(row.ship_to_location_id) : undefined

      return {
        fulfillmentLineId: row.fulfillment_line_id,
        dispatchBatchId: row.dispatch_batch_id,
        batchCode: row.batch_code,
        businessType: 'normal_trade',
        fulfillmentStatus: row.fulfillment_status,
        attributionStatus: row.attribution_status,
        pickupStatus: row.pickup_status,
        receiptStatus: row.receipt_status,
        customerGroupId: row.customer_group_id,
        customerEntityId: row.customer_entity_id,
        receivingCompanyName: row.receiving_company_name,
        productId: row.product_id,
        packageUnit: row.package_unit,
        unitWeightKg,
        shipFromWarehouseId: row.ship_from_warehouse_id,
        shipFromWarehouseName:
          (shipFromRec ? folioLocationName(shipFromRec.fields) : '') || row.ship_from_warehouse_raw || null,
        shipToLocationId: row.ship_to_location_id,
        shipToLocationName: (shipToRec ? folioLocationName(shipToRec.fields) : '') || row.ship_to_warehouse_raw || null,
        destinationCity: row.destination_city,
        orderDate,
        pickupDate,
        shippingDate,
        arrivalDate,
        actualReceivedDate,
        warehouseDeductionDate,
        orderedBoxQty,
        orderedQtyTon: toNum(row.ordered_qty_ton),
        outboundBoxQty,
        outboundQtyTon,
        receivedBoxQty: row.received_box_qty == null ? null : Number(row.received_box_qty),
        receivedQtyTon: toNum(row.received_qty_ton),
        returnDisposition: (row.return_disposition ?? null) as PactaReturnDisposition | null,
        saleContractAllocations: saleAllocsByLine.get(row.fulfillment_line_id) ?? [],
      }
    })
    .filter((item) => {
      const anchor = item.arrivalDate ?? item.warehouseDeductionDate
      if (filters.startDate && anchor && anchor < filters.startDate) return false
      if (filters.endDate && anchor && anchor > filters.endDate) return false
      return true
    })
}

/**
 * Fulfillment + vehicle-group feed for Richer zero-re-entry costing & freight allocation.
 */
export async function listRicherFulfillmentFeed(
  client: Queryable,
  filters: {
    folioContractId?: string
    vehicleGroupId?: string
    includeUnpickedOrders?: boolean
  } = {},
): Promise<RicherFulfillmentFeedItem[]> {
  const hasPacta = await safeCoreTableExists(client, 'pacta', 'fulfillment_lines')
  if (!hasPacta) return []

  const conditions = [`db.fulfillment_status <> 'cancelled'`, `db.deleted_at IS NULL`, `fl.pickup_status <> 'cancelled'`]
  const params: unknown[] = []
  let idx = 1

  if (!filters.includeUnpickedOrders) {
    conditions.push(`fl.pickup_status = 'picked_up'`)
  }
  if (filters.vehicleGroupId) {
    conditions.push(`fl.vehicle_group_id = $${idx++}`)
    params.push(filters.vehicleGroupId)
  }
  if (filters.folioContractId) {
    const matchedLineRows = (
      await client.query<QueryResultRow & { fulfillment_line_id: string }>(
        `SELECT DISTINCT ca.fulfillment_line_id
         FROM pacta.contract_allocations ca
         WHERE ca.folio_contract_id = $1
           AND ca.allocation_status = 'confirmed'`,
        [filters.folioContractId],
      )
    ).rows
    const matchedLineIds = matchedLineRows.map((r) => String(r.fulfillment_line_id)).filter(Boolean)
    if (!matchedLineIds.length) return []
    const placeholders = matchedLineIds.map(() => `$${idx++}`).join(', ')
    conditions.push(`fl.id IN (${placeholders})`)
    params.push(...matchedLineIds)
  }

  const rows = (
    await client.query<
      QueryResultRow & {
        fulfillment_line_id: string
        dispatch_batch_id: string
        batch_code: string
        business_type: PactaBusinessType
        fulfillment_status: PactaFulfillmentStatus
        pickup_status: PactaPickupStatus
        receipt_status: PactaReceiptStatus
        product_id: string
        package_unit: string
        unit_weight_kg: string | number | null
        ordered_box_qty: number
        ordered_qty_ton: string | number | null
        pickup_box_qty: number | null
        pickup_qty_ton: string | number | null
        received_box_qty: number | null
        received_qty_ton: string | number | null
        variance_box_qty: number | null
        variance_reason: string | null
        return_disposition: PactaReturnDisposition | null
        order_date: Date | string | null
        pickup_date: Date | string | null
        shipping_date: Date | string | null
        arrival_date: Date | string | null
        actual_received_date: Date | string | null
        vg_id: string | null
        vg_code: string | null
        vg_vehicle_number: string | null
        vg_vehicle_type: string | null
        vg_driver_name: string | null
        vg_external_shared_tonnage: string | number | null
        vg_external_tonnage_note: string | null
      }
    >(
      `SELECT
         fl.id AS fulfillment_line_id,
         fl.dispatch_batch_id,
         db.code AS batch_code,
         db.business_type,
         db.fulfillment_status,
         fl.pickup_status,
         fl.receipt_status,
         fl.product_id,
         fl.package_unit,
         fl.unit_weight_kg,
         fl.ordered_box_qty,
         fl.ordered_qty_ton,
         fl.pickup_box_qty,
         fl.pickup_qty_ton,
         fl.received_box_qty,
         fl.received_qty_ton,
         fl.variance_box_qty,
         fl.variance_reason,
         fl.return_disposition,
         db.order_date,
         db.pickup_date,
         db.shipping_date,
         db.arrival_date,
         db.actual_received_date,
         vg.id AS vg_id,
         vg.code AS vg_code,
         vg.vehicle_number AS vg_vehicle_number,
         vg.vehicle_type AS vg_vehicle_type,
         vg.driver_name AS vg_driver_name,
         vg.external_shared_tonnage AS vg_external_shared_tonnage,
         vg.external_tonnage_note AS vg_external_tonnage_note
       FROM pacta.fulfillment_lines fl
       JOIN pacta.dispatch_batches db ON db.id = fl.dispatch_batch_id
       LEFT JOIN pacta.vehicle_groups vg ON vg.id = fl.vehicle_group_id
       WHERE ${conditions.join(' AND ')}
       ORDER BY COALESCE(db.pickup_date, db.shipping_date, db.order_date) DESC NULLS LAST, db.created_at DESC, fl.line_no ASC`,
      params,
    )
  ).rows

  if (!rows.length) return []

  const lineIds = rows.map((r) => r.fulfillment_line_id)
  const placeholders = lineIds.map((_, i) => `$${i + 1}`).join(', ')
  const caCols = await safeCoreTableColumns(client, 'pacta', 'contract_allocations')
  const hasPairedAllocCol = caCols.has('paired_allocation_id')
  const allocRows = (
    await client.query<
      QueryResultRow & {
        id: string
        fulfillment_line_id: string
        contract_direction: PactaContractDirection
        folio_contract_id: string
        paired_allocation_id: string | null
        allocated_ordered_box_qty: number
        allocated_pickup_box_qty: number | null
        allocated_received_box_qty: number | null
        allocation_status: PactaAllocationStatus
      }
    >(
      `SELECT id, fulfillment_line_id, contract_direction, folio_contract_id,
              ${hasPairedAllocCol ? 'paired_allocation_id' : 'NULL::text AS paired_allocation_id'},
              allocated_ordered_box_qty, allocated_pickup_box_qty, allocated_received_box_qty, allocation_status
       FROM pacta.contract_allocations
       WHERE fulfillment_line_id IN (${placeholders}) AND allocation_status = 'confirmed' AND folio_contract_id IS NOT NULL
       ORDER BY split_sequence ASC, id ASC`,
      lineIds,
    )
  ).rows

  const purchaseByLine = new Map<string, RicherFulfillmentFeedItem['purchaseAllocations']>()
  const saleByLine = new Map<string, RicherFulfillmentFeedItem['saleAllocations']>()
  for (const alloc of allocRows) {
    const entry = {
      allocationId: alloc.id,
      folioContractId: alloc.folio_contract_id,
      pairedAllocationId: alloc.paired_allocation_id ? String(alloc.paired_allocation_id) : null,
      allocatedOrderedBoxQty: Number(alloc.allocated_ordered_box_qty),
      allocatedPickupBoxQty: alloc.allocated_pickup_box_qty == null ? null : Number(alloc.allocated_pickup_box_qty),
      allocatedReceivedBoxQty: alloc.allocated_received_box_qty == null ? null : Number(alloc.allocated_received_box_qty),
      allocationStatus: alloc.allocation_status,
    }
    const target = alloc.contract_direction === 'purchase' ? purchaseByLine : saleByLine
    const list = target.get(alloc.fulfillment_line_id) ?? []
    list.push(entry)
    target.set(alloc.fulfillment_line_id, list)
  }

  return rows.map((row) => ({
    fulfillmentLineId: row.fulfillment_line_id,
    dispatchBatchId: row.dispatch_batch_id,
    batchCode: row.batch_code,
    businessType: row.business_type,
    fulfillmentStatus: row.fulfillment_status,
    pickupStatus: row.pickup_status,
    receiptStatus: row.receipt_status,
    productId: row.product_id,
    packageUnit: row.package_unit,
    unitWeightKg: toNum(row.unit_weight_kg),
    orderedBoxQty: Number(row.ordered_box_qty),
    orderedQtyTon: toNum(row.ordered_qty_ton),
    pickupBoxQty: row.pickup_box_qty == null ? null : Number(row.pickup_box_qty),
    pickupQtyTon: toNum(row.pickup_qty_ton),
    receivedBoxQty: row.received_box_qty == null ? null : Number(row.received_box_qty),
    receivedQtyTon: toNum(row.received_qty_ton),
    varianceBoxQty: row.variance_box_qty == null ? null : Number(row.variance_box_qty),
    varianceReason: row.variance_reason,
    returnDisposition: (row.return_disposition ?? null) as PactaReturnDisposition | null,
    orderDate: toDateOnly(row.order_date),
    pickupDate: toDateOnly(row.pickup_date),
    shippingDate: toDateOnly(row.shipping_date),
    arrivalDate: toDateOnly(row.arrival_date),
    actualReceivedDate: toDateOnly(row.actual_received_date),
    vehicleGroup: row.vg_id
      ? {
          id: row.vg_id,
          code: row.vg_code!,
          vehicleNumber: row.vg_vehicle_number,
          vehicleType: row.vg_vehicle_type,
          driverName: row.vg_driver_name,
          externalSharedTonnage: toNum(row.vg_external_shared_tonnage),
          externalTonnageNote: row.vg_external_tonnage_note,
        }
      : null,
    purchaseAllocations: purchaseByLine.get(row.fulfillment_line_id) ?? [],
    saleAllocations: saleByLine.get(row.fulfillment_line_id) ?? [],
  }))
}
