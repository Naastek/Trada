import type { AppData } from '../../types'
import { InventoryPage } from './InventoryPage'

/**
 * Legacy `view=shipments` links intentionally resolve to the unified inventory
 * and transit workspace. Keeping this adapter preserves bookmarked URLs while
 * the sidebar exposes one operational entry point.
 */
export function ShipmentPage({
  data,
  reload,
  canReadInventory = false,
  canReadTransit = true,
}: {
  data: AppData
  reload: () => Promise<void>
  canEdit?: boolean
  canReadInventory?: boolean
  canReadTransit?: boolean
}) {
  return (
    <InventoryPage
      data={data}
      reload={reload}
      canReadInventory={canReadInventory}
      canReadTransit={canReadTransit}
    />
  )
}
