import type { AppData, User } from '../../types'
import { DEFAULT_PLAN_MODEL, type PlanModel } from '../../planModel'
import { demandOrderWorkspaceGrants } from '../../demandOrderWorkspace'
import { DemandOrderPage } from './DemandOrderPage'

/**
 * Legacy `view=demands` links resolve to the unified plan and order workspace.
 */
export function DemandPage({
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
  const grants = demandOrderWorkspaceGrants(user, { canEditPlans: canEdit })
  return (
    <DemandOrderPage
      data={data}
      reload={reload}
      user={user}
      planModel={planModel}
      initialFocus="plans"
      {...grants}
    />
  )
}
