import { describe, expect, it } from 'vitest'

import {
  createAcceptanceBaseDraft,
  multiVehicleAcceptanceBootstrap,
  multiVehicleAcceptanceCases,
} from '../scripts/multiVehicleAcceptanceCases'
import { getDraftExportMissingFields } from '../shared/draftModel'
import { recognizeDraftFromRawInput } from '../shared/autoFill'
import { resolveDocument } from '../shared/documentResolver'
import { buildDocumentHtml } from './documentPdfRenderer'

describe('FormDesk 10-group multi-vehicle acceptance matrix', () => {
  it('covers 5, 4, 3, 2 and 1 vehicle exports with ten fixture groups', () => {
    expect(multiVehicleAcceptanceCases).toHaveLength(10)
    expect(multiVehicleAcceptanceCases.map((acceptanceCase) => acceptanceCase.vehicles.length)).toEqual([
      5, 5, 4, 4, 3, 3, 2, 2, 1, 1,
    ])
  })

  it.each(multiVehicleAcceptanceCases)('$id recognizes and maps $label to one pickup plus every vehicle delivery', (acceptanceCase) => {
    const recognition = recognizeDraftFromRawInput(
      multiVehicleAcceptanceBootstrap,
      createAcceptanceBaseDraft(acceptanceCase),
      acceptanceCase.rawInput,
    )
    const resolved = resolveDocument(multiVehicleAcceptanceBootstrap, recognition.draftValues)
    const populatedPickupLines = resolved.pickupDocument.lineItems.filter((lineItem) => lineItem.productName !== '/')
    const pickupHtml = buildDocumentHtml(resolved, 'pickup')

    expect(recognition.warnings).toEqual([])
    expect(getDraftExportMissingFields(recognition.draftValues)).toEqual([])
    expect(populatedPickupLines).toHaveLength(acceptanceCase.vehicles.length)
    expect(resolved.deliveryDocuments).toHaveLength(acceptanceCase.vehicles.length)

    acceptanceCase.vehicles.forEach((vehicle, index) => {
      const pickupLine = populatedPickupLines[index]
      const deliveryDocument = resolved.deliveryDocuments[index]
      const deliveryHtml = buildDocumentHtml({ ...resolved, deliveryDocument }, 'delivery')

      expect(pickupLine).toMatchObject({
        deliveryQuantity: vehicle.deliveryQuantity,
        driverName: vehicle.driverName,
        driverPhone: vehicle.driverPhone,
        pickupQuantity: vehicle.loadedQuantity,
        vehicleNumber: vehicle.vehicleNumber,
        vehicleType: vehicle.vehicleType,
      })
      expect(deliveryDocument).toMatchObject({
        deliveryQuantity: vehicle.deliveryQuantity,
        destinationName: vehicle.destinationName,
        driverName: vehicle.driverName,
        driverPhone: vehicle.driverPhone,
        receiverAddress: vehicle.receiverAddress,
        receiverName: vehicle.receiverName,
        receiverPhone: vehicle.receiverPhone,
        receiverWarehouseName: vehicle.receiverWarehouseName,
        totalShipmentQuantity: vehicle.deliveryQuantity,
        vehicleNumber: vehicle.vehicleNumber,
        vehicleType: vehicle.vehicleType,
      })
      expect(deliveryDocument.lineItems.filter((lineItem) => lineItem.productName !== '/')).toHaveLength(1)
      expect(pickupHtml).toContain(vehicle.vehicleNumber)
      expect(pickupHtml).toContain(vehicle.driverName)
      expect(pickupHtml).toContain(vehicle.loadedQuantity)
      expect(deliveryHtml).toContain(vehicle.vehicleNumber)
      expect(deliveryHtml).toContain(vehicle.driverName)
      expect(deliveryHtml).toContain(vehicle.deliveryQuantity)
      expect(deliveryHtml).toContain(vehicle.receiverWarehouseName)
      acceptanceCase.vehicles.forEach((siblingVehicle, siblingIndex) => {
        if (siblingIndex === index) {
          return
        }
        expect(deliveryHtml).not.toContain(siblingVehicle.vehicleNumber)
        expect(deliveryHtml).not.toContain(siblingVehicle.driverPhone)
      })
    })
  })
})
