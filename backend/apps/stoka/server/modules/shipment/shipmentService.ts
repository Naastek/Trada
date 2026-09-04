import type { Queryable } from '../../shared/types.js'
import { listActiveShipments } from './shipmentRepository.js'

/**
 * Read-only historical shipment access for `/shipments/legacy`. New supply
 * data is owned by the weekly shipment snapshot workflow.
 */
export async function listShipments(pool: Queryable) {
  return listActiveShipments(pool)
}
