import { useEffect } from "react";
import { type Bootstrap,type CustomerGroup,type OwnEntity } from "../api";
import { openFolioCreate,openFolioDirectory,type RicherBindingTable } from "../folioNavigation";
import { MasterDataWorkflowModal } from "../MasterDataWorkflowModal";
import { SettlementWorkflowModal } from "../SettlementWorkflowModal";
import { masterDataWorkflowKinds,settlementWorkflowKinds,type ModalKind,type Selection } from "../workflowTypes";
import { WorkflowModalContent } from "./WorkflowModalContent";

export function WorkflowModal(props: {
  boot: Bootstrap;
  selection: Selection;
  onClose: () => void;
  onOwnEntityCreated: (ownEntity: OwnEntity) => void;
  onCustomerGroupCreated: (customerGroup: CustomerGroup) => void;
  onSaved: (message: string, tone?: "success" | "error") => void;
  onContractRegistered?: (draft: import("../inputDraftApi").InputDraft) => void;
  onDraftPersisted: (id: string) => void;
  onSwitchContractDirection: (direction: "purchase" | "sale") => void;
}) {
  if (props.selection.kind && folioRedirectKinds.has(props.selection.kind)) {
    return <FolioRedirect kind={props.selection.kind} onClose={props.onClose} />;
  }
  if (props.selection.kind && masterDataWorkflowKinds.has(props.selection.kind)) {
    return <MasterDataWorkflowModal {...props} />;
  }
  if (props.selection.kind && settlementWorkflowKinds.has(props.selection.kind)) {
    return <SettlementWorkflowModal {...props} />;
  }
  return <WorkflowModalContent {...props} />;
}

const folioRedirectKinds = new Set<NonNullable<ModalKind>>([
  "party", "partyEdit", "customerGroup", "customerGroupEdit", "ownEntity", "ownEntityEdit", "product", "productEdit",
]);

function FolioRedirect({ kind, onClose }: { kind: NonNullable<ModalKind>; onClose: () => void }) {
  useEffect(() => {
    const table = kind === "party" || kind === "partyEdit" ? "parties"
      : kind === "customerGroup" || kind === "customerGroupEdit" ? "customer_groups"
      : kind === "ownEntity" || kind === "ownEntityEdit" ? "own_entities" : "products";
    onClose();
    if (kind === "party" || kind === "customerGroup" || kind === "ownEntity" || kind === "product") openFolioCreate(table);
    else openFolioDirectory(table as RicherBindingTable);
  }, [kind, onClose]);
  return null;
}
