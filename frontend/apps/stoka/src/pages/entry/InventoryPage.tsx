import { EmptyState } from '@trada/ui/states'
import type { AppData } from '../../types'
import { Page } from '../../components/Primitives'
import { InventoryMatrixWorkspace } from './InventoryMatrixWorkspace'
import type { PlanModel } from '../../planModel'

export function InventoryPage({
  reload,
  canEdit = false,
  canEditTransit = false,
  canReadInventory = true,
  canReadTransit = true,
}: {
  data: AppData
  reload: () => Promise<void>
  canEdit?: boolean
  canEditTransit?: boolean
  canReadInventory?: boolean
  canReadTransit?: boolean
  canUploadInventoryTransit?: boolean
  canReadDynamicInventory?: boolean
  planModel?: PlanModel
}) {
  if (!canReadInventory && !canReadTransit) {
    return <Page title="库存与在途"><EmptyState title="暂无库存与在途查看权限" /></Page>
  }

  return (
    <Page title="库存与在途">
      <InventoryMatrixWorkspace
        canReadInventory={canReadInventory}
        canWriteInventory={canEdit}
        canReadTransit={canReadTransit}
        canWriteTransit={canEditTransit}
        onSaved={reload}
      />
    </Page>
  )
}
