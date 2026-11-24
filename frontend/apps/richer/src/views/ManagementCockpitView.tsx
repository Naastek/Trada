import { type Bootstrap, type TradeDeal } from "../api"
import { type Selection } from "../workflowTypes"
import { type BusinessMapTab } from "../workspaceModel"
import { Reports } from "./Reports"

export function ManagementCockpitView({
  boot,
  onNavigateToBusinessDeal,
  onOpen,
}: {
  boot: Bootstrap
  onNavigateToBusinessDeal: (deal: TradeDeal, tab: BusinessMapTab) => void
  onOpen?: (selection: Selection) => void
}) {
  return <Reports boot={boot} onNavigateToBusinessDeal={onNavigateToBusinessDeal} onOpen={onOpen} />
}
