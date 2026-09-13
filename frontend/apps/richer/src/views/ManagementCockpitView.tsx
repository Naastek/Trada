import { type Bootstrap, type TradeDeal } from "../api"
import { type BusinessMapTab } from "../workspaceModel";
import { Reports } from "./Reports"

export function ManagementCockpitView({
  boot,
  onNavigateToBusinessDeal,
}: {
  boot: Bootstrap;
  onNavigateToBusinessDeal: (deal: TradeDeal, tab: BusinessMapTab) => void;
}) {
  return <Reports boot={boot} onNavigateToBusinessDeal={onNavigateToBusinessDeal} />;
}
