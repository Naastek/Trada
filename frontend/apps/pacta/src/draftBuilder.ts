import type { DraftFormValues, DraftLineItem } from '@trada/formdesk-domain/types'
import { parseRawInput } from '@trada/formdesk-domain/intake'
import type { PactaCatalog, PactaDispatchBatch } from './types'

export interface VehicleDraftRow {
  vehicleKey: string
  vehicleNumber: string
  vehicleType: string
  driverName: string
  driverPhone: string
  driverIdCard: string
  externalSharedTonnage: string
  externalTonnageNote: string
}

export interface LineDispatchDraftRow {
  fulfillmentLineId: string
  productId: string
  productName: string
  productSpec: string
  packageUnit: string
  unitWeightKg: number | null
  orderedBoxQty: number
  vehicleIndex: number
  pickupBoxQty: string
  batchText: string
  pickupNotes: string
  deliveryNotes: string
}

export function todayDateString(): string {
  const now = new Date()
  const y = now.getFullYear()
  const m = String(now.getMonth() + 1).padStart(2, '0')
  const d = String(now.getDate()).padStart(2, '0')
  return `${y}-${m}-${d}`
}

export function formatTons(boxes: number, unitWeightKg: number | null): string {
  if (!Number.isFinite(boxes) || boxes <= 0 || !unitWeightKg || unitWeightKg <= 0) return ''
  const tons = Math.round(((boxes * unitWeightKg) / 1000 + Number.EPSILON) * 1000) / 1000
  return String(tons)
}

export function formatContractNumbersForBatch(
  batch: PactaDispatchBatch,
  direction: 'purchase' | 'sale',
): string {
  const numbers: string[] = []
  for (const line of batch.lines) {
    for (const alloc of line.allocations) {
      if (alloc.contractDirection !== direction) continue
      const label = alloc.originalContractNumber || alloc.contractCode
      if (label && !numbers.includes(label)) numbers.push(label)
    }
  }
  if (numbers.length > 0) return numbers.join(' / ')
  return direction === 'purchase'
    ? batch.rawUpstreamContractNumber ?? ''
    : batch.rawDownstreamContractNumber ?? ''
}

export function buildDraftFormValuesFromDispatch(input: {
  batch: PactaDispatchBatch
  catalog: PactaCatalog
  pickupServiceEntityId: string
  deliveryServiceEntityId: string
  pickupStampEnabled: boolean
  deliveryStampEnabled: boolean
  shipFromWarehouseId: string
  shipFromWarehouseRaw: string
  shipToLocationId: string
  destinationCity: string
  receiverName: string
  receiverPhone: string
  receiverAddress: string
  customerReceivingTime: string
  fillDate: string
  pickupDate: string
  shippingDate: string
  arrivalDate: string
  vehicles: VehicleDraftRow[]
  lines: LineDispatchDraftRow[]
}): DraftFormValues {
  const { batch, catalog, vehicles, lines } = input
  const shipFromLoc = catalog.locations.find((l) => l.id === input.shipFromWarehouseId)
  const shipToLoc = catalog.locations.find((l) => l.id === input.shipToLocationId)
  const upstreamEntity = catalog.entities.find((e) => e.id === batch.upstreamEntityId)

  const pickupWarehouseName = shipFromLoc?.name || input.shipFromWarehouseRaw || batch.shipFromWarehouseName || ''
  const originName = shipFromLoc?.region || pickupWarehouseName
  const receiverWarehouseName = shipToLoc?.name || batch.shipToLocationName || ''
  const destinationName = input.destinationCity || shipToLoc?.region || batch.destinationCity || ''

  const upstreamContractNumber = formatContractNumbersForBatch(batch, 'purchase')
  const downstreamContractNumber = formatContractNumbersForBatch(batch, 'sale')

  const lineItems: DraftLineItem[] = lines.map((line) => {
    const vehicle = vehicles[line.vehicleIndex] ?? vehicles[0]
    const qtyNum = Number.parseInt(line.pickupBoxQty || String(line.orderedBoxQty), 10)
    const validQty = Number.isFinite(qtyNum) && qtyNum > 0 ? qtyNum : line.orderedBoxQty
    const tons = formatTons(validQty, line.unitWeightKg)

    return {
      vehicleKey: vehicle?.vehicleKey || 'vehicle-1',
      productId: line.productId,
      receiverWarehouseId: input.shipToLocationId || undefined,
      destinationName,
      receiverWarehouseName,
      receiverName: input.receiverName,
      receiverPhone: input.receiverPhone,
      receiverAddress: input.receiverAddress,
      customerReceivingTime: input.customerReceivingTime,
      vehicleNumber: vehicle?.vehicleNumber || '',
      vehicleType: vehicle?.vehicleType || '',
      driverName: vehicle?.driverName || '',
      driverPhone: vehicle?.driverPhone || '',
      driverIdCard: vehicle?.driverIdCard || '',
      pickupTonnage: tons,
      deliveryTonnage: tons,
      pickupQuantity: String(validQty),
      deliveryQuantity: String(validQty),
      shipmentQuantity: String(validQty),
      batch: line.batchText,
      pickupNotes: line.pickupNotes,
      deliveryNotes: line.deliveryNotes,
    }
  })

  const first = lineItems[0]
  const primaryServiceId = input.pickupServiceEntityId || input.deliveryServiceEntityId || catalog.serviceCompanies[0]?.id || ''

  return {
    dispatchSessionId: batch.id,
    serviceCompanyId: primaryServiceId,
    pickupServiceCompanyId: input.pickupServiceEntityId || primaryServiceId,
    deliveryServiceCompanyId: input.deliveryServiceEntityId || primaryServiceId,
    pickupStampEnabled: input.pickupStampEnabled,
    deliveryStampEnabled: input.deliveryStampEnabled,
    customerId: batch.customerEntityId || '',
    productId: first?.productId || '',
    upstreamCompanyName: upstreamEntity?.name || batch.upstreamEntityName || '',
    pickupWarehouseName,
    originName,
    destinationName,
    receiverWarehouseName,
    receiverName: input.receiverName,
    receiverPhone: input.receiverPhone,
    receiverAddress: input.receiverAddress,
    vehicleNumber: first?.vehicleNumber || '',
    vehicleType: first?.vehicleType || '',
    driverName: first?.driverName || '',
    driverPhone: first?.driverPhone || '',
    driverIdCard: first?.driverIdCard || '',
    pickupDate: input.pickupDate,
    shippingDate: input.shippingDate,
    arrivalDate: input.arrivalDate,
    fillDate: input.fillDate,
    pickupTonnage: first?.pickupTonnage || '',
    deliveryTonnage: first?.deliveryTonnage || '',
    pickupQuantity: first?.pickupQuantity || '',
    deliveryQuantity: first?.deliveryQuantity || '',
    shipmentQuantity: first?.shipmentQuantity || '',
    batch: first?.batch || '',
    upstreamContractNumber,
    downstreamContractNumber,
    customerReceivingTime: input.customerReceivingTime,
    pickupNotes: first?.pickupNotes || '',
    deliveryNotes: first?.deliveryNotes || '',
    lineItems,
  }
}

export function parseFleetTextToVehicles(rawText: string): {
  vehicles: VehicleDraftRow[]
  pickupDate?: string
  arrivalDate?: string
  batchText?: string
} {
  const parsed = parseRawInput(rawText)
  const vehicles: VehicleDraftRow[] = []

  if (parsed.vehicleNumber || parsed.driverName || parsed.phone || parsed.idCard) {
    vehicles.push({
      vehicleKey: 'vehicle-1',
      vehicleNumber: parsed.vehicleNumber || '',
      vehicleType: parsed.vehicleType || '',
      driverName: parsed.driverName || '',
      driverPhone: parsed.phone || '',
      driverIdCard: parsed.idCard || '',
      externalSharedTonnage: '',
      externalTonnageNote: '',
    })
  }

  return {
    vehicles,
    pickupDate: parsed.date || undefined,
    arrivalDate: undefined,
    batchText: parsed.batch || undefined,
  }
}
