import { useEffect } from "react";
import { type Bootstrap,type BusinessPortfolio,type CustomerGroup,type LegalContract,type OwnEntity,type TradeDeal } from "../api";
import { FolioCreateModal } from "../FolioCreateModal";
import { type RicherBindingTable } from "../folioNavigation";
import { MasterDataWorkflowModal } from "../MasterDataWorkflowModal";
import { SettlementWorkflowModal } from "../SettlementWorkflowModal";
import { masterDataWorkflowKinds,settlementWorkflowKinds,type ModalKind,type Selection } from "../workflowTypes";
import { type View } from "../workspaceModel";
import { WorkflowModalContent } from "./WorkflowModalContent";

export function WorkflowModal(props: {
  boot: Bootstrap;
  selection: Selection;
  onClose: () => void;
  onNavigate?: (view: View) => void;
  onOpenFolioContract?: (target: { recordId?: string | null; code?: string | null }) => void;
  onOwnEntityCreated: (ownEntity: OwnEntity) => void;
  onCustomerGroupCreated: (customerGroup: CustomerGroup) => void;
  onBusinessPortfolioCreated?: (portfolio: BusinessPortfolio) => void;
  onDealCreated?: (deal: TradeDeal) => void;
  onOpenContract?: (contract: LegalContract) => void;
  onSaved: (message: string, tone?: "success" | "error") => void;
  onContractRegistered?: (draft: import("../inputDraftApi").InputDraft) => void;
  onDraftPersisted: (id: string) => void;
  onSwitchContractDirection: (direction: "purchase" | "sale") => void;
}) {
  if (props.selection.kind && folioCreateKinds.has(props.selection.kind)) {
    const table: RicherBindingTable = props.selection.kind === "party" ? "parties"
      : props.selection.kind === "customerGroup" ? "customer_groups"
      : props.selection.kind === "ownEntity" ? "own_entities" : "products";
    return <FolioCreateModal table={table} onClose={props.onClose} onCreated={() => props.onSaved("资料已保存，可立即选用")} />;
  }
  if (props.selection.kind && folioDirectoryKinds.has(props.selection.kind)) {
    return <FolioRedirect kind={props.selection.kind} onClose={props.onClose} onNavigate={props.onNavigate} />;
  }
  if (props.selection.kind && masterDataWorkflowKinds.has(props.selection.kind)) {
    return <MasterDataWorkflowModal {...props} />;
  }
  if (props.selection.kind && settlementWorkflowKinds.has(props.selection.kind)) {
    return <SettlementWorkflowModal {...props} />;
  }
  return <WorkflowModalContent {...props} />;
}

const folioCreateKinds = new Set<NonNullable<ModalKind>>([
  "party", "customerGroup", "ownEntity", "product",
]);

const folioDirectoryKinds = new Set<NonNullable<ModalKind>>([
  "partyEdit", "customerGroupEdit", "ownEntityEdit", "productEdit",
]);

function FolioRedirect({ kind, onClose, onNavigate }: { kind: NonNullable<ModalKind>; onClose: () => void; onNavigate?: (view: View) => void }) {
  useEffect(() => {
    const targetView: View = kind === "partyEdit" ? "folioCounterparties"
      : kind === "customerGroupEdit" ? "folioGroups"
      : kind === "ownEntityEdit" ? "folioOwnEntities" : "folioProducts";
    onClose();
    onNavigate?.(targetView);
  }, [kind, onClose, onNavigate]);
  return null;
}
