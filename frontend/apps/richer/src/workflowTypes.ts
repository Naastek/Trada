import type {
  BusinessDocument,
  BusinessPortfolio,
  Category,
  ContractLink,
  CustomerGroup,
  ExecutionBasis,
  LegalContract,
  OtherCostItem,
  OwnEntity,
  Party,
  Product,
  SettlementPeriod,
  TradeDeal,
} from "./api";
import type { LineageAnchorTarget } from "./lineageApi";

/**
 * The workflow launcher contract belongs to Richer's workflow surface, rather
 * than to the App shell. Views and draft restoration both use this boundary.
 */
export type ModalKind =
  | "party"
  | "partyEdit"
  | "customerGroup"
  | "customerGroupEdit"
  | "businessPortfolio"
  | "businessPortfolioEdit"
  | "ownEntity"
  | "ownEntityEdit"
  | "category"
  | "categoryEdit"
  | "product"
  | "productEdit"
  | "deal"
  | "dealEdit"
  | "contractDetails"
  | "legalContract"
  | "contractRevision"
  | "contractLines"
  | "contractGroupAssign"
  | "contractLink"
  | "contractFile"
  | "executionBasis"
  | "legalEvent"
  | "contractAmount"
  | "otherCost"
  | "otherCostReconcile"
  | "execution"
  | "freight"
  | "settlement"
  | "document"
  | "confirm"
  | "reopen"
  | "adjustment"
  | "lineage"
  | null;

export type Selection = {
  kind: ModalKind;
  lineageAnchor?: LineageAnchorTarget;
  contractRevisionId?: string;
  contractPriceIntervalId?: string;
  inputDraftId?: string;
  inputDraftBaseVersion?: string | null;
  contractDirection?: "purchase" | "sale";
  settlementDirection?: "receivable" | "payable";
  settlementStartDate?: string;
  settlementEndDate?: string;
  period?: SettlementPeriod;
  deal?: TradeDeal;
  party?: Party;
  customerGroup?: CustomerGroup;
  businessPortfolio?: BusinessPortfolio;
  ownEntity?: OwnEntity;
  category?: Category;
  product?: Product;
  contract?: LegalContract;
  initialContractIds?: string[];
  requireExecutableCounterpart?: boolean;
  executionBasis?: ExecutionBasis;
  contractLink?: ContractLink;
  otherCost?: OtherCostItem;
  document?: BusinessDocument;
};

export const masterDataWorkflowKinds = new Set<NonNullable<ModalKind>>([
  "party", "partyEdit", "customerGroup", "customerGroupEdit",
  "businessPortfolio", "businessPortfolioEdit", "ownEntity", "ownEntityEdit",
  "category", "categoryEdit", "product", "productEdit",
]);

export const settlementWorkflowKinds = new Set<NonNullable<ModalKind>>([
  "settlement", "confirm", "reopen", "adjustment",
]);
