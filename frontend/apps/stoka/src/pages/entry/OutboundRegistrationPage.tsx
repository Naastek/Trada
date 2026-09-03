import type { AppData, User } from '../../types'
import { DEFAULT_PLAN_MODEL, type PlanModel } from '../../planModel'
import { demandOrderWorkspaceGrants } from '../../demandOrderWorkspace'
import { DemandOrderPage } from './DemandOrderPage'

/**
 * Legacy `view=outbound_registration` links resolve to the unified plan and
 * order workspace, scrolling to the order section.
 */
export function OutboundRegistrationPage({
  data,
  reload,
  user,
  planModel = DEFAULT_PLAN_MODEL,
  canEdit = true,
}: {
  data: AppData
  reload: () => Promise<void>
  user?: User
  planModel?: PlanModel
  canEdit?: boolean
}) {
  const grants = demandOrderWorkspaceGrants(user, { canEditOrders: canEdit })
  return (
    <DemandOrderPage
      data={data}
      reload={reload}
      user={user}
      planModel={planModel}
      initialFocus="orders"
      {...grants}
    />
  )
}
