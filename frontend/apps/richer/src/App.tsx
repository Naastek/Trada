import {
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import {
  ArrowRight,
  Archive,
  BarChart3,
  BookOpenCheck,
  Building2,
  Check,
  CalendarRange,
  ChevronDown,
  ChevronRight,
  FileText,
  Gauge,
  LogOut,
  Plus,
  RefreshCw,
  Settings,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  LockKeyhole,
  List,
  Paperclip,
  Trash2,
} from "lucide-react";
import { BusinessDealOrders, BusinessDealSettlements, BusinessDealDocuments } from "./BusinessDealRecords";
import { appSwitchOptionsFor } from "@trada/ui/appSwitch";
import { ChoiceSelectControl } from "@trada/ui/choiceSelect";
import { getAppReleaseVersion } from "@trada/shared/releaseVersions";
import { TRADA_DEPLOY_BASE_PATHS, TRADA_LOGIN_PATH } from "@trada/shared/runtimeTopology";
import {
  AccessDeniedScreen,
  PassAuthRedirectScreen,
  SessionExpiredDialog,
} from "@trada/ui/authScreens";
import { Button, IconButton, TextAction } from "@trada/ui/controls";
import { FloatingPopover } from "@trada/ui/floating";
import {
  CheckboxField,
  DisplayField,
  Field,
  FileInput,
  FormGrid,
  SearchField,
  SelectField,
  TextAreaField,
} from "@trada/ui/form";
import { PageActions, Stack, TableActions } from "@trada/ui/layout";
import { ScrollArea } from "@trada/ui/scrollArea";
import { AppShell, MobileMenuLogoutAction } from "@trada/ui/shell";
import { notifySessionRevoked, useIdleSessionGuard } from "@trada/ui/sessionGuard";
import { Modal, ModalActions, Page, Panel, useConfirmDialog } from "@trada/ui/surfaces";
import { TableEmptyState } from "@trada/ui/table";
import {
  EmptyState,
  ErrorState,
  FullscreenState,
  LoadingState,
  SuccessState,
} from "@trada/ui/states";
import {
  ApiError,
  fileToBase64,
  RICHER_SESSION_EXPIRED_EVENT,
  richerApi,
  type Bootstrap,
  type ApiSettingsStatus,
  type BusinessDocument,
  type BusinessCashOccupation,
  type BusinessHealth,
  type BusinessPortfolio,
  type Category,
  type ContractRecognition,
  type ContractClosureStatus,
  type ContractLink,
  type Currency,
  type CustomerGroup,
  type Execution,
  type ExecutionBasis,
  type FullCycleProjectionRow,
  type LegalContract,
  type LinkedType,
  type OwnEntity,
  type Party,
  type PartyRole,
  type PortfolioHealthRow,
  type Product,
  type OtherCostItem,
  type RecognitionDocumentType,
  type ReportingSummary,
  type SettlementPeriod,
  type TradeDeal,
} from "./api";
import { analysisResultsAreCurrent } from "./analysisState";
import { ContributionDashboard } from "./ContributionDashboard";
import { VerifiedProfitReviewEntry } from "./VerifiedProfitReview";
import { DraftAttachments } from "./DraftAttachments";
import { DraftAttachmentPreview } from "./DraftAttachmentPreview";
import { InputDraftList, InputDraftSaveStatus } from "./InputDraftList";
import { inputDraftApi, type InputDraft, type InputDraftAttachmentRole } from "./inputDraftApi";
import { useInputDraft } from "./useInputDraft";
import { restoreWorkflowForm, selectionFromInputDraft, workflowDraftContext, workflowDraftFields, workflowDraftSubmitAction } from "./workflowDraftState";
import { notify } from "./toast";
import { DeleteResolutionProvider } from "./DeleteResolution";
import { useDeleteResolution } from "./deleteContext";
import type { DeleteReference } from "./deletionPlan";

type View =
  | "business"
  | "globalLedger"
  | "analysis"
  | "masterData"
  | "access"
  | "settings";
type BusinessLedgerView = "current" | "full_cycle";
type BusinessMapTab = "overview" | "next" | "outcome" | "contracts" | "orders" | "settlements" | "documents";
type GlobalLedgerTab = "contracts" | "orders" | "reconciliation";
type ContractViewMode = "calendar" | "ledger";
type MasterDataSection = "entities" | "customerGroups" | "parties" | "categories" | "products";
type NavigationSubviews = {
  business: BusinessLedgerView;
  globalLedger: GlobalLedgerTab;
  contracts: ContractViewMode;
  masterData: MasterDataSection;
};

type CompletedDraftDestination =
  | { kind: "business"; deal: TradeDeal; tab: BusinessMapTab; label: string }
  | { kind: "globalLedger"; tab: GlobalLedgerTab; label: string }
  | { kind: "masterData"; section: MasterDataSection; label: string };

function completedDraftDestination(draft: InputDraft, boot: Bootstrap): CompletedDraftDestination | null {
  const completedResourceType = draft.completedResourceType;
  const completedResourceId = draft.completedResourceId;
  if (!completedResourceType || !completedResourceId) return null;
  const business = (dealId: string | null | undefined, tab: BusinessMapTab, label: string) => {
    const deal = dealId ? boot.deals.find((row) => row.id === dealId) : undefined;
    return deal ? { kind: "business" as const, deal, tab, label } : null;
  };
  if (completedResourceType === "trade_deal") return business(completedResourceId, "overview", "业务记录");
  if (completedResourceType === "legal_contract") return business(boot.legalContracts.find((row) => row.id === completedResourceId)?.dealId, "contracts", "合同记录");
  if (completedResourceType === "execution_basis") {
    const contract = boot.legalContracts.find((row) => row.executionBases?.some((basis) => basis.id === completedResourceId));
    return business(contract?.dealId, "contracts", "执行依据");
  }
  if (completedResourceType === "execution") return business(boot.executions.find((row) => row.id === completedResourceId)?.dealId, "orders", "订单记录");
  if (completedResourceType === "freight_order") {
    const freight = boot.freightOrders.find((row) => row.id === completedResourceId);
    const execution = freight?.allocations.map((allocation) => boot.executions.find((row) => row.id === allocation.executionId)).find(Boolean);
    return business(execution?.dealId, "orders", "运费记录") ?? { kind: "globalLedger", tab: "orders", label: "运费记录" };
  }
  if (completedResourceType === "other_cost") return business(boot.otherCosts.find((row) => row.id === completedResourceId)?.dealId, "orders", "其他成本记录");
  if (completedResourceType === "settlement_period") return business(boot.settlementPeriods.find((row) => row.id === completedResourceId)?.dealId, "settlements", "对账记录");
  if (completedResourceType === "party" && boot.parties.some((row) => row.id === completedResourceId)) return { kind: "masterData", section: "parties", label: "往来单位资料" };
  return null;
}
type ModalKind =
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
  | "legalContract"
  | "contractRevision"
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
  | null;
export type Selection = {
  kind: ModalKind;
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
  requireExecutableCounterpart?: boolean;
  executionBasis?: ExecutionBasis;
  contractLink?: ContractLink;
  otherCost?: OtherCostItem;
  document?: BusinessDocument;
};
type ContractGroupBy = "none" | "customer" | "product" | "ownEntity" | "relationship";
type ContractLedgerGroup = { key: string; label: string; rows: LegalContract[] };
type ContractLedgerEntry =
  | { kind: "group"; group: ContractLedgerGroup }
  | { kind: "contract"; key: string; contract: LegalContract };
const NAV_GROUPS = ["经营分析", "业务中心", "资料与治理"] as const;
type NavGroup = (typeof NAV_GROUPS)[number];
const NAV: Array<{
  view: View;
  label: string;
  icon: typeof BarChart3;
  group: NavGroup;
  gated?: "audit" | "systemSettings";
}> = [
  { view: "analysis", label: "经营看板", icon: Gauge, group: "经营分析" },
  { view: "business", label: "业务地图", icon: BookOpenCheck, group: "业务中心" },
  { view: "globalLedger", label: "全局台账", icon: FileText, group: "业务中心" },
  { view: "masterData", label: "资料中心", icon: Building2, group: "资料与治理" },
  { view: "access", label: "权限与审计", icon: ShieldCheck, group: "资料与治理", gated: "audit" },
  { view: "settings", label: "系统设置", icon: Settings, group: "资料与治理", gated: "systemSettings" },
];
const DEFAULT_NAVIGATION_SUBVIEWS: NavigationSubviews = {
  business: "current",
  globalLedger: "contracts",
  contracts: "ledger",
  masterData: "customerGroups",
};
const BUSINESS_LEDGER_VIEWS = new Set<BusinessLedgerView>(["current", "full_cycle"]);
const BUSINESS_MAP_TABS = new Set<BusinessMapTab>(["overview", "next", "outcome", "contracts", "orders", "settlements", "documents"]);
const GLOBAL_LEDGER_TABS = new Set<GlobalLedgerTab>(["contracts", "orders", "reconciliation"]);
const CONTRACT_VIEW_MODES = new Set<ContractViewMode>(["calendar", "ledger"]);
const MASTER_DATA_SECTION_VALUES = new Set<MasterDataSection>(["entities", "customerGroups", "parties", "categories", "products"]);

function readNavigationState(): { requestedView: View | null; subviews: NavigationSubviews; legacyTasksBookmark: boolean } {
  const params = new URLSearchParams(window.location.search);
  const requestedViewValue = params.get("view");
  const legacyTasksBookmark = requestedViewValue === "tasks";
  const requestedView = legacyTasksBookmark
    ? "business"
    : requestedViewValue === "contracts" || requestedViewValue === "operations" || requestedViewValue === "settlements"
      ? "globalLedger"
      : NAV.some((item) => item.view === requestedViewValue) ? requestedViewValue as View : null;
  const requestedSubview = params.get("subview");
  const requestedLedgerView = params.get("ledgerView") ?? requestedSubview;
  const globalLedger = requestedViewValue === "operations" ? "orders" : requestedViewValue === "settlements" ? "reconciliation" : requestedViewValue === "contracts" ? "contracts" : GLOBAL_LEDGER_TABS.has(requestedSubview as GlobalLedgerTab) ? requestedSubview as GlobalLedgerTab : DEFAULT_NAVIGATION_SUBVIEWS.globalLedger;
  return {
    requestedView,
    legacyTasksBookmark,
    subviews: {
      business: requestedView === "business" && BUSINESS_LEDGER_VIEWS.has(requestedSubview as BusinessLedgerView)
        ? requestedSubview as BusinessLedgerView
        : DEFAULT_NAVIGATION_SUBVIEWS.business,
      globalLedger,
      contracts: (requestedViewValue === "contracts" || requestedView === "globalLedger" || requestedView === "business") && CONTRACT_VIEW_MODES.has(requestedLedgerView as ContractViewMode)
        ? requestedLedgerView as ContractViewMode
        : DEFAULT_NAVIGATION_SUBVIEWS.contracts,
      masterData: requestedView === "masterData" && MASTER_DATA_SECTION_VALUES.has(requestedSubview as MasterDataSection)
        ? requestedSubview as MasterDataSection
        : DEFAULT_NAVIGATION_SUBVIEWS.masterData,
    },
  };
}

function replaceNavigationState(view: View, subviews: NavigationSubviews) {
  const params = new URLSearchParams(window.location.search);
  params.set("view", view);
  if (view === "business") {
    params.set("subview", subviews.business);
    if (params.get("tab") === "contracts") params.set("ledgerView", subviews.contracts);
  }
  else if (view === "globalLedger") {
    params.set("subview", subviews.globalLedger);
    if (subviews.globalLedger === "contracts") params.set("ledgerView", subviews.contracts);
    else params.delete("ledgerView");
  }
  else if (view === "masterData") params.set("subview", subviews.masterData);
  else params.delete("subview");
  if (view !== "globalLedger" && view !== "business") params.delete("ledgerView");
  if (view !== "business") {
    params.delete("layout");
    params.delete("customerGroup");
    params.delete("businessPortfolio");
    params.delete("deal");
    params.delete("tab");
    params.delete("filter");
  }
  const query = params.toString();
  window.history.replaceState(
    window.history.state,
    "",
    `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`,
  );
}

type BusinessMapLocation = { customerGroupId: string; businessPortfolioId: string; dealId: string; tab: BusinessMapTab };
function readBusinessMapLocation(): BusinessMapLocation {
  const params = new URLSearchParams(window.location.search);
  const tab = params.get("tab");
  return {
    customerGroupId: params.get("customerGroup") ?? "",
    businessPortfolioId: params.get("businessPortfolio") ?? "",
    dealId: params.get("deal") ?? "",
    tab: BUSINESS_MAP_TABS.has(tab as BusinessMapTab) ? tab as BusinessMapTab : "overview",
  };
}
function replaceBusinessMapLocation(location: Partial<BusinessMapLocation>) {
  const params = new URLSearchParams(window.location.search);
  params.set("view", "business");
  params.set("layout", "tree");
  const fields: Array<[keyof Omit<BusinessMapLocation, "tab">, string]> = [["customerGroupId", "customerGroup"], ["businessPortfolioId", "businessPortfolio"], ["dealId", "deal"]];
  for (const [field, queryName] of fields) {
    const value = location[field];
    if (value === undefined) continue;
    if (value) params.set(queryName, value); else params.delete(queryName);
  }
  if (location.tab) params.set("tab", location.tab);
  const query = params.toString();
  window.history.replaceState(window.history.state, "", `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`);
}
const PARTY_ROLES = [
  { value: "customer", label: "客户" },
  { value: "supplier", label: "供应商" },
  { value: "carrier", label: "物流商" },
];
const CONTRACT_GROUP_OPTIONS = [
  { value: "none", label: "不分组" },
  { value: "customer", label: "按客户分组" },
  { value: "product", label: "按产品分组" },
  { value: "ownEntity", label: "按我方主体分组" },
  { value: "relationship", label: "按背靠背关系分组" },
];
const TAX_OPTIONS = [
  { value: "tax_inclusive", label: "报价已含税" },
  { value: "tax_exclusive", label: "报价未含税" },
];
const STANDARD_TAX_RATE_OPTIONS = ["0", "1", "3", "6", "9", "13"].map((value) => ({
  value,
  label: `${value}%`,
}));
const PRICE_OPTIONS = [
  { value: "delivered", label: "到货价（含送到约定地点）" },
  { value: "ex_works", label: "出厂价（运费另计）" },
];
const BORNE_OPTIONS = [
  { value: "company", label: "本公司承担" },
  { value: "supplier", label: "供应商承担" },
  { value: "customer", label: "客户承担" },
];
const PARTY_ROLE_LABELS: Record<Party["roles"][number], string> = {
  customer: "客户",
  supplier: "供应商",
  carrier: "物流商",
};
const SETTLEMENT_STATUS_LABELS: Record<SettlementPeriod["status"], string> = {
  open: "待核对",
  under_review: "核对中",
  confirmed: "已确认",
  reopened: "已重开",
};
const CONTRACT_ENTRY_STATUS_LABELS: Record<LegalContract["entryStatus"], string> = { draft: "录入草稿", completed: "录入完成" };
const CONTRACT_DATE_STATUS_LABELS: Record<LegalContract["dateStatus"], string> = { pending: "待生效", active: "有效期内", expired: "已到期", terminated: "已终止", rescinded: "已解约" };
const CONTRACT_EXECUTION_STATUS_LABELS: Record<LegalContract["executionStatus"], string> = { no_basis: "无执行依据", no_current_price: "当前无价格", executable: "可执行", quantity_exhausted: "数量已用尽", stopped: "已停止" };
const BORNE_LABELS: Record<"company" | "supplier" | "customer", string> = {
  company: "本公司承担",
  supplier: "供应商承担",
  customer: "客户承担",
};
const CONTRACT_STRUCTURE_OPTIONS = [
  { value: "priced", label: "完整合同（正文已有商业条款）" },
  { value: "framework", label: "框架合同（稍后补充报价或协议）" },
];

function hasCompleteCommercialTerms(contract: LegalContract) {
  return Boolean(
    contract.currency &&
    contract.quantity &&
    contract.quantityUnit &&
    (contract.pricingMode === "unit_price" ? contract.unitPrice !== null : contract.totalAmount !== null) &&
    contract.taxBasis &&
    contract.taxRate !== null &&
    contract.priceBasis &&
    contract.paymentDays !== null &&
    contract.executionStartDate &&
    contract.executionEndDate,
  );
}
const CONTRACT_RECOGNITION_FIELD_LABELS: Record<keyof ContractRecognition["fields"], string> = {
  contractNumber: "合同编号",
  orderReference: "订单参考号",
  ownEntityName: "我方签约主体",
  ownEntityTaxId: "我方税号",
  counterpartyName: "签约往来单位",
  counterpartyTaxId: "相对方税号",
  signedDate: "签署日期",
  effectiveDate: "生效日期",
  expiryDate: "到期日期",
  currency: "币种",
  quantity: "合同数量",
  quantityUnit: "数量单位",
  unitPrice: "合同单价",
  totalAmount: "合同总价",
  taxBasis: "当前报价是否含税",
  taxRate: "增值税率",
  priceBasis: "报价交付方式",
  paymentDays: "账期",
  executionStartDate: "履行开始日期",
  executionEndDate: "履行结束日期",
};
const ORDER_RECOGNITION_FORM_FIELDS = {
  orderReference: "reference",
  executionStartDate: "executionDate",
  quantity: "quantity",
} satisfies Partial<Record<keyof ContractRecognition["fields"], string>>;
const CONTRACT_RECOGNITION_FORM_FIELDS: Partial<Record<keyof ContractRecognition["fields"], string>> = {
  contractNumber: "contractNumber",
  signedDate: "signedDate",
  effectiveDate: "effectiveDate",
  expiryDate: "expiryDate",
  currency: "currency",
  quantity: "quantity",
  quantityUnit: "quantityUnit",
  unitPrice: "unitPrice",
  totalAmount: "totalAmount",
  taxBasis: "taxBasis",
  taxRate: "taxRate",
  priceBasis: "priceBasis",
  paymentDays: "paymentDays",
  executionStartDate: "start",
  executionEndDate: "end",
};
const RECOGNITION_CONFIDENCE_LABELS: Record<ContractRecognition["fields"]["contractNumber"]["confidence"], string> = {
  high: "可信度高",
  medium: "建议复核",
  low: "重点复核",
};
const CONTRACT_RECOGNITION_DATE_FIELDS = new Set<keyof ContractRecognition["fields"]>([
  "signedDate",
  "effectiveDate",
  "expiryDate",
  "executionStartDate",
  "executionEndDate",
]);
const CONTRACT_RECOGNITION_COMMERCIAL_FIELDS = new Set<keyof ContractRecognition["fields"]>([
  "currency",
  "quantity",
  "quantityUnit",
  "unitPrice",
  "totalAmount",
  "taxBasis",
  "taxRate",
  "priceBasis",
  "paymentDays",
  "executionStartDate",
  "executionEndDate",
]);
const RECOGNITION_DOCUMENT_TYPE_OPTIONS = [
  { value: "contract", label: "正式合同" },
  { value: "addendum", label: "补充协议" },
  { value: "quotation", label: "报价单" },
  { value: "order", label: "订单" },
] satisfies Array<{ value: RecognitionDocumentType; label: string }>;
const RECOGNITION_DOCUMENT_TYPE_LABELS: Record<RecognitionDocumentType, string> = {
  contract: "正式合同",
  addendum: "补充协议",
  quotation: "报价单",
  order: "订单",
};
const MAX_CONTRACT_RECOGNITION_FILE_BYTES = 10 * 1024 * 1024;

function recognitionDocumentKind(documentType: RecognitionDocumentType): "main_contract" | "addendum" | "supporting" {
  if (documentType === "addendum" || documentType === "quotation") return "addendum";
  if (documentType === "order") return "supporting";
  return "main_contract";
}
const RECOGNITION_INPUT_LABELS: Record<NonNullable<ContractRecognition["input"]>["method"], string> = {
  provided_text: "文本",
  qwen_vision: "Qwen 视觉识别",
};

function contractRecognitionFieldLabel(name: keyof ContractRecognition["fields"], direction: "purchase" | "sale") {
  if (name === "counterpartyName") return direction === "purchase" ? "供应商往来单位" : "客户往来单位";
  if (name === "counterpartyTaxId") return direction === "purchase" ? "供应商税号" : "客户税号";
  if (name === "paymentDays") return direction === "purchase" ? "付款账期" : "回款账期";
  return CONTRACT_RECOGNITION_FIELD_LABELS[name];
}

function paymentTermsLabel(direction: "purchase" | "sale") {
  return direction === "purchase" ? "付款账期（天）" : "回款账期（天）";
}

function paymentTermsHelp(direction: "purchase" | "sale") {
  return direction === "purchase"
    ? "预计付款日：未确认对账按订单履行日，已确认对账按对账期结束日。"
    : "预计回款日：未确认对账按订单履行日，已确认对账按对账期结束日。";
}

function recognizedContractEntries(recognition: ContractRecognition) {
  return (Object.entries(recognition.fields) as Array<[
    keyof ContractRecognition["fields"],
    ContractRecognition["fields"][keyof ContractRecognition["fields"]],
  ]>).filter(([, field]) => field.value);
}

function summarizeContractRecognitionWarnings(warnings: string[], direction: "purchase" | "sale") {
  const grouped = new Map<string, string[]>();
  const remaining: string[] = [];
  for (const warning of warnings) {
    const match = warning.match(/^([A-Za-z]+) (?:的)?(缺少可核对的原文证据|识别值格式无效|原文证据过长)，已留空$/);
    const fieldName = match?.[1] as keyof ContractRecognition["fields"] | undefined;
    if (!match || !fieldName || !CONTRACT_RECOGNITION_FIELD_LABELS[fieldName]) {
      remaining.push((Object.keys(CONTRACT_RECOGNITION_FIELD_LABELS) as Array<keyof ContractRecognition["fields"]>)
        .reduce((message, name) => message.replaceAll(name, contractRecognitionFieldLabel(name, direction)), warning)
        .replaceAll("directCostLabel", "其他费用项目")
        .replaceAll("directCostAmount", "其他费用金额"));
      continue;
    }
    const reason = match[2] === "缺少可核对的原文证据" ? "缺少原文证据" : match[2];
    grouped.set(reason, [...(grouped.get(reason) ?? []), contractRecognitionFieldLabel(fieldName, direction)]);
  }
  return [
    ...[...grouped.entries()].map(([reason, fields]) => `${reason}，已留空：${fields.join("、")}`),
    ...remaining,
  ];
}

function formatAmount(value?: string | null, currency: Currency | 'MIXED' | null = 'CNY') {
  if (!value || !/^-?\d+(\.\d+)?$/.test(value)) return "—";
  const negative = value.startsWith("-");
  const [whole, fraction = ""] = (negative ? value.slice(1) : value).split(".");
  const formatted =
    whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",") +
    (fraction ? `.${fraction.slice(0, 2)}` : "");
  const symbols: Record<Currency, string> = { CNY: '¥', USD: '$', HKD: 'HK$', EUR: '€' };
  const effectiveCurrency = currency ?? 'CNY';
  return `${negative ? "-" : ""}${effectiveCurrency === 'MIXED' ? '' : symbols[effectiveCurrency]}${formatted}`;
}
function formatQuantity(value?: string, scale = 3) {
  if (!value || !/^-?\d+(\.\d+)?$/.test(value)) return "—";
  const negative = value.startsWith("-");
  const [whole, fraction = ""] = (negative ? value.slice(1) : value).split(".");
  const formatted = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${negative ? "-" : ""}${formatted}${
    scale ? `.${fraction.padEnd(scale, "0").slice(0, scale)}` : ""
  }`;
}
function formatBusinessDate(value?: string) {
  return value && /^\d{4}-\d{2}-\d{2}/.test(value)
    ? value.slice(0, 10)
    : value || "—";
}
function formatPercent(value?: string | null) {
  if (!value || !/^-?\d+(\.\d+)?$/.test(value)) return "—";
  return `${Number(value).toLocaleString("zh-CN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}%`;
}
function labelOfParty(parties: Party[], id: string) {
  return parties.find((row) => row.id === id)?.name ?? "—";
}
function labelOfOwnEntity(entities: OwnEntity[], id: string | null) {
  const row = entities.find((entity) => entity.id === id);
  return row ? (row.shortName || row.name) : "历史合同未记录抬头";
}
function labelOfDeal(deals: TradeDeal[], id: string) {
  const row = deals.find((deal) => deal.id === id);
  return row ? `${row.customerGroupName ?? row.customerName ?? "历史业务未绑定客户集团"} · ${row.category} · ${row.productName ?? "历史品名"}` : "—";
}
function controlledRecordNumber(id: string, peerIds: string[]) {
  const compact = id.replaceAll("-", "").toUpperCase();
  const prefix = compact.slice(0, 4);
  for (let suffixLength = 2; suffixLength <= compact.length; suffixLength += 1) {
    const candidate = `${prefix}-${compact.slice(-suffixLength)}`;
    const conflicts = peerIds.some((peerId) => peerId !== id && `${peerId.replaceAll("-", "").toUpperCase().slice(0, 4)}-${peerId.replaceAll("-", "").toUpperCase().slice(-suffixLength)}` === candidate);
    if (!conflicts) return candidate;
  }
  return compact;
}
function executionPrimaryLabel(row: Execution, deals: TradeDeal[]) {
  if (row.reference.trim()) return row.reference.trim();
  const businessCode = deals.find((deal) => deal.id === row.dealId)?.code;
  return ["未填写订单参考号", formatBusinessDate(row.executionDate), formatQuantity(row.quantity), businessCode ? `业务 ${businessCode}` : null]
    .filter((value): value is string => Boolean(value))
    .join(" · ");
}
function labelOfExecution(executions: Execution[], id: string, deals: TradeDeal[] = []) {
  const row = executions.find((execution) => execution.id === id);
  if (!row) return "订单已不可见";
  const primary = executionPrimaryLabel(row, deals);
  const peers = executions.filter((execution) => executionPrimaryLabel(execution, deals) === primary);
  return peers.length > 1 ? `${primary} · 记录号 ${controlledRecordNumber(row.id, peers.map((execution) => execution.id))}` : primary;
}
function labelOfSettlementPeriod(periods: SettlementPeriod[], id: string) {
  const row = periods.find((period) => period.id === id);
  return row ? `${row.periodStart} 至 ${row.periodEnd}` : "对账期已不可见";
}

function labelOfContractProducts(products: Product[], contract: LegalContract, deals: TradeDeal[]) {
  const fallbackProductId = deals.find((deal) => deal.id === contract.dealId)?.productId;
  const productIds = contract.productIds?.length ? contract.productIds : fallbackProductId ? [fallbackProductId] : [];
  return productIds.map((productId) => products.find((product) => product.id === productId)?.name ?? "产品已不可见").join("、") || "未关联产品";
}
function dealDisplayName(row: TradeDeal) {
  return `${row.customerGroupName ?? row.customerName ?? "历史业务未绑定客户集团"} · ${row.category} · ${row.productName ?? "历史业务未关联品名"}`;
}
function dealBusinessPath(boot: Bootstrap, deal: TradeDeal) {
  const group = boot.customerGroups.find((item) => item.id === deal.customerGroupId)?.name ?? deal.customerGroupName ?? "未归类历史业务";
  const portfolio = boot.businessPortfolios.find((item) => item.id === deal.businessPortfolioId)?.name ?? deal.businessPortfolioName ?? "未归业务组";
  return `${group} / ${portfolio} / ${deal.code}`;
}
function businessPortfolioFilterOptions(boot: Bootstrap) {
  const groupsById = new Map(boot.customerGroups.map((group) => [group.id, group.name]));
  return boot.businessPortfolios.map((portfolio) => ({
    value: portfolio.id,
    label: `${groupsById.get(portfolio.customerGroupId) ?? "未归类客户集团"} / ${portfolio.name}`,
  }));
}
function labelOfRole(role: Bootstrap["actor"]["role"]) {
  return role === "sales" ? "业务员" : role === "finance" ? "财务" : "管理员";
}

function roleSummary(actor: Bootstrap['actor']) {
  if (actor.isPlatformAdmin) return '平台管理员 · 全局范围'
  if (actor.role === 'sales') return '业务员 · 本人业务范围'
  if (actor.role === 'finance') return '财务 · 全局业务范围'
  return '管理员 · 全局范围'
}

function defaultViewForRole(role: Bootstrap["actor"]["role"]): View {
  return role === "sales" ? "business" : "analysis";
}

const HEALTH_LABELS: Record<BusinessHealth, string> = {
  loss: "亏损",
  thin: "低毛利",
  healthy: "健康",
};
const HEALTH_TONES: Record<BusinessHealth, "critical" | "warning" | "positive"> = {
  loss: "critical",
  thin: "warning",
  healthy: "positive",
};
function allowed(boot: Bootstrap, item: (typeof NAV)[number]) {
  return !item.gated ||
    (item.gated === "audit" && boot.capabilities.viewAudit) ||
    (item.gated === "systemSettings" && (boot.capabilities.manageApiSettings || boot.capabilities.rebuildReporting));
}
function labelOfOwner(boot: Bootstrap, authUserId: string) {
  if (authUserId === boot.actor.authUserId) return boot.actor.displayName;
  return (
    boot.profiles.find((profile) => profile.authUserId === authUserId)
      ?.displayName ?? "已停用账号"
  );
}
function labelOfAuditTarget(boot: Bootstrap, targetType: string, targetId: string) {
  if (targetType === "trade_deal") return boot.deals.find((deal) => deal.id === targetId)?.code ?? "业务已不可见";
  if (targetType === "execution") return labelOfExecution(boot.executions, targetId, boot.deals);
  if (targetType === "freight_order") return boot.freightOrders.find((row) => row.id === targetId)?.reference.trim() || "未填写运费单参考号";
  if (targetType === "settlement_period") return labelOfSettlementPeriod(boot.settlementPeriods, targetId);
  if (targetType === "legal_contract") return boot.legalContracts.find((row) => row.id === targetId)?.contractNumber ?? "合同已不可见";
  if (targetType === "contract_link") {
    const row = boot.contractLinks.find((link) => link.id === targetId);
    if (!row) return "合同关联记录已不可见";
    const purchase = boot.legalContracts.find((contract) => contract.id === row.purchaseContractId)?.contractNumber ?? "采购合同已不可见";
    const sale = boot.legalContracts.find((contract) => contract.id === row.saleContractId)?.contractNumber ?? "销售合同已不可见";
    return `${purchase} / ${sale}`;
  }
  if (targetType === "execution_basis") {
    const row = boot.legalContracts.flatMap((contract) => contract.executionBases).find((basis) => basis.id === targetId);
    return row?.basisNumber || "执行依据已不可见";
  }
  if (targetType === "price_interval") {
    const row = boot.legalContracts.flatMap((contract) => contract.executionBases).flatMap((basis) => basis.priceIntervals.map((interval) => ({ basis, interval }))).find(({ interval }) => interval.id === targetId);
    return row ? `${row.basis.basisNumber} · ${formatBusinessDate(row.interval.startDate ?? undefined)} 至 ${formatBusinessDate(row.interval.endDate ?? undefined)}` : "报价区间已不可见";
  }
  if (targetType === "other_cost") return boot.otherCosts.find((row) => row.id === targetId)?.label.trim() || "其他成本记录已不可见";
  if (targetType === "contract_amount_item") return boot.legalContracts.flatMap((contract) => contract.amountItems ?? []).find((item) => item.id === targetId)?.reason || "合同附加金额记录已不可见";
  if (targetType === "document") return boot.documents.find((row) => row.id === targetId)?.fileName ?? "资料已不可见";
  if (targetType === "party") return labelOfParty(boot.parties, targetId);
  if (targetType === "customer_title") return boot.customerTitles?.find((row) => row.id === targetId)?.name ?? "客户抬头已不可见";
  if (targetType === "own_entity") return labelOfOwnEntity(boot.ownEntities, targetId);
  if (targetType === "category") return boot.categories.find((row) => row.id === targetId)?.name ?? "品类已不可见";
  if (targetType === "product") return boot.products.find((row) => row.id === targetId)?.name ?? "产品已不可见";
  if (targetType === "business_portfolio") return boot.businessPortfolios.find((row) => row.id === targetId)?.name ?? "业务组已不可见";
  if (targetType === "customer_group") return boot.customerGroups.find((row) => row.id === targetId)?.name ?? "客户集团已不可见";
  if (targetType === "reporting_projection") return "经营报表投影";
  if (targetType === "system_setting") return "系统设置";
  if (targetType === "richer_profile") return labelOfOwner(boot, targetId);
  return "历史记录已不可见";
}
function errorMessage(cause: unknown) {
  return cause instanceof Error ? cause.message : "请求失败，请稍后重试。";
}
function apiStatus(cause: unknown) {
  return cause instanceof ApiError ? cause.status : 0;
}
async function downloadDocument(row: BusinessDocument) {
  try {
    const blob = await richerApi.downloadDocument(row.id);
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = row.fileName;
    anchor.click();
    URL.revokeObjectURL(url);
  } catch (cause) {
    notify(errorMessage(cause), "error");
  }
}

export default function App() {
  const [initialNavigation] = useState(readNavigationState);
  const [boot, setBoot] = useState<Bootstrap | null>(null);
  const [loading, setLoading] = useState(true);
  const [failure, setFailure] = useState<unknown>(null);
  const [view, setView] = useState<View>(initialNavigation.requestedView ?? "analysis");
  const [businessLedgerView, setBusinessLedgerView] = useState<BusinessLedgerView>(initialNavigation.subviews.business);
  const [globalLedgerTab, setGlobalLedgerTab] = useState<GlobalLedgerTab>(initialNavigation.subviews.globalLedger);
  const [contractViewMode, setContractViewMode] = useState<ContractViewMode>(initialNavigation.subviews.contracts);
  const [masterDataSection, setMasterDataSection] = useState<MasterDataSection>(initialNavigation.subviews.masterData);
  const [businessMapDealSelected, setBusinessMapDealSelected] = useState(() => Boolean(readBusinessMapLocation().dealId));
  const [collapsed, setCollapsed] = useState(false);
  const [menuOpen, setMenuOpen] = useState(false);
  const [selection, setSelection] = useState<Selection>({ kind: null });
  const [draftsOpen, setDraftsOpen] = useState(false);
  const [draftResumeError, setDraftResumeError] = useState("");
  const [draftCompletionMessage, setDraftCompletionMessage] = useState("");
  const restoredDraftRef = useRef(false);
  const [logoutError, setLogoutError] = useState("");
  const [loggingOut, setLoggingOut] = useState(false);
  const sessionExpired = useIdleSessionGuard({
    enabled: Boolean(boot) && !loggingOut,
    passAuthKeepAlive: richerApi.refreshPassAuthSession,
    sessionExpiredEventName: RICHER_SESSION_EXPIRED_EVENT,
  });
  const initialViewApplied = useRef(false);
  const workflowReturnFocusRef = useRef<HTMLElement | null>(null);
  const load = useCallback(async () => {
    setLoading(true);
    setFailure(null);
    try {
      const nextBoot = await richerApi.bootstrap();
      if (!initialViewApplied.current) {
        initialViewApplied.current = true;
        const initialNav = NAV.filter((item) => allowed(nextBoot, item));
        const roleDefault = defaultViewForRole(nextBoot.actor.role);
        const fallbackView = initialNav.some((item) => item.view === roleDefault) ? roleDefault : initialNav[0]?.view ?? "analysis";
        const initialView = initialNavigation.requestedView && initialNav.some((item) => item.view === initialNavigation.requestedView)
          ? initialNavigation.requestedView
          : fallbackView;
        setView(initialView);
        if (initialNavigation.legacyTasksBookmark) {
          const params = new URLSearchParams(window.location.search);
          params.set("filter", "closure-gaps");
          params.set("layout", "tree");
          window.history.replaceState(window.history.state, "", `${window.location.pathname}?${params}${window.location.hash}`);
        }
        replaceNavigationState(initialView, initialNavigation.subviews);
      }
      setBoot(nextBoot);
      return nextBoot;
    } catch (cause) {
      setFailure(cause);
      return undefined;
    } finally {
      setLoading(false);
    }
  }, [initialNavigation]);
  useEffect(() => {
    void load();
  }, [load]);
  useEffect(() => {
    if (view !== "business") setBusinessMapDealSelected(false);
  }, [view]);
  const nav = useMemo(
    () => (boot ? NAV.filter((item) => allowed(boot, item)) : []),
    [boot],
  );
  const navigationSubviews = useMemo<NavigationSubviews>(() => ({
    business: businessLedgerView,
    globalLedger: globalLedgerTab,
    contracts: contractViewMode,
    masterData: masterDataSection,
  }), [businessLedgerView, contractViewMode, globalLedgerTab, masterDataSection]);
  const navigateToView = useCallback((nextView: View) => {
    setView(nextView);
    replaceNavigationState(nextView, navigationSubviews);
  }, [navigationSubviews]);
  const navigateToBusinessDeal = useCallback((deal: TradeDeal, tab: BusinessMapTab) => {
    replaceBusinessMapLocation({ customerGroupId: deal.customerGroupId ?? "", businessPortfolioId: deal.businessPortfolioId ?? "", dealId: deal.id, tab });
    setView("business");
  }, []);
  const navigateToGlobalLedger = useCallback((nextTab: GlobalLedgerTab) => {
    setGlobalLedgerTab(nextTab);
    setView("globalLedger");
    replaceNavigationState("globalLedger", { ...navigationSubviews, globalLedger: nextTab });
  }, [navigationSubviews]);
  const changeBusinessLedgerView = useCallback((nextView: BusinessLedgerView) => {
    setBusinessLedgerView(nextView);
    if (view === "business") replaceNavigationState(view, { ...navigationSubviews, business: nextView });
  }, [navigationSubviews, view]);
  const changeGlobalLedgerTab = useCallback((nextTab: GlobalLedgerTab) => {
    setGlobalLedgerTab(nextTab);
    if (view === "globalLedger") replaceNavigationState(view, { ...navigationSubviews, globalLedger: nextTab });
  }, [navigationSubviews, view]);
  const changeContractViewMode = useCallback((nextView: ContractViewMode) => {
    setContractViewMode(nextView);
    if (view === "globalLedger" || view === "business") replaceNavigationState(view, { ...navigationSubviews, contracts: nextView });
  }, [navigationSubviews, view]);
  const changeMasterDataSection = useCallback((nextSection: MasterDataSection) => {
    setMasterDataSection(nextSection);
    if (view === "masterData") replaceNavigationState(view, { ...navigationSubviews, masterData: nextSection });
  }, [navigationSubviews, view]);
  const recoverCompletedDraft = useCallback(async (draft: InputDraft) => {
    try {
      if (draft.status !== "completed") throw new ApiError("这份草稿尚未完成提交。", 409);
      const refreshedBoot = await load();
      if (!refreshedBoot) throw new ApiError("提交结果已保存，但暂时无法刷新业务数据。", 503);
      const destination = completedDraftDestination(draft, refreshedBoot);
      if (!destination) throw new ApiError("提交结果已保存，但对应记录当前不可访问。", 409);
      const url = new URL(window.location.href);
      url.searchParams.delete("inputDraftId");
      window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
      setSelection({ kind: null });
      setDraftsOpen(false);
      setDraftResumeError("");
      setDraftCompletionMessage(`已确认提交成功，现已打开${destination.label}。`);
      if (destination.kind === "business") {
        replaceBusinessMapLocation({ customerGroupId: destination.deal.customerGroupId ?? "", businessPortfolioId: destination.deal.businessPortfolioId ?? "", dealId: destination.deal.id, tab: destination.tab });
        setBusinessMapDealSelected(true);
        setView("business");
        return;
      }
      if (destination.kind === "globalLedger") {
        setGlobalLedgerTab(destination.tab);
        setView("globalLedger");
        replaceNavigationState("globalLedger", { ...navigationSubviews, globalLedger: destination.tab });
        return;
      }
      setMasterDataSection(destination.section);
      setView("masterData");
      replaceNavigationState("masterData", { ...navigationSubviews, masterData: destination.section });
    } catch (cause) {
      setDraftResumeError(errorMessage(cause));
    }
  }, [load, navigationSubviews]);
  useEffect(() => {
    if (!boot || restoredDraftRef.current) return;
    restoredDraftRef.current = true;
    const id = new URLSearchParams(window.location.search).get("inputDraftId");
    if (!id) return;
    void inputDraftApi.get(id).then((draft) => {
      if (draft.status === "completed") {
        void recoverCompletedDraft(draft);
        return;
      }
      setSelection(selectionFromInputDraft(draft, boot));
    }).catch((cause) => setDraftResumeError(errorMessage(cause)));
  }, [boot, recoverCompletedDraft]);
  useEffect(() => {
    if (!boot || !initialViewApplied.current || !nav.length || nav.some((item) => item.view === view)) return;
    const roleDefault = defaultViewForRole(boot.actor.role);
    const fallbackView = nav.some((item) => item.view === roleDefault) ? roleDefault : nav[0]!.view;
    setView(fallbackView);
    replaceNavigationState(fallbackView, navigationSubviews);
  }, [boot, nav, navigationSubviews, view]);
  const logout = async () => {
    setLogoutError("");
    setLoggingOut(true);
    try {
      await richerApi.logout();
      notifySessionRevoked();
      window.location.assign(`${TRADA_LOGIN_PATH}?next=${TRADA_DEPLOY_BASE_PATHS.richer}`);
    } catch (cause) {
      setLogoutError(errorMessage(cause));
    } finally {
      setLoggingOut(false);
    }
  };
  if (loading)
    return <FullscreenState loading><LoadingState message="正在加载 Richer…" /></FullscreenState>;
  if (failure) {
    const status = apiStatus(failure);
    if (status === 401)
      return (
        <PassAuthRedirectScreen eyebrow="Richer · 管理会计" module="richer" />
      );
    if (status === 403)
      return (
        <AccessDeniedScreen
          eyebrow="Richer · 管理会计"
          heading="暂无 Richer 访问权限"
          message={errorMessage(failure)}
        />
      );
    return (
      <FullscreenState>
        <ErrorState
          title="Richer 未能加载"
          message={errorMessage(failure)}
          action={<Button onClick={() => void load()}>重新加载</Button>}
        />
      </FullscreenState>
    );
  }
  if (!boot) return null;
  const navigationItem = ({ view: key, label, icon: Icon }: (typeof nav)[number]) => (
    <button
      aria-current={view === key ? "page" : undefined}
      className={view === key ? "nav-item nav-item--active" : "nav-item"}
      key={key}
      type="button"
      onClick={() => {
        navigateToView(key);
        setMenuOpen(false);
      }}
    >
      <Icon aria-hidden="true" size={17} />
      <span>{label}</span>
    </button>
  );
  const navigationGroups = NAV_GROUPS.map((group) => {
    const items = nav.filter((item) => item.group === group);
    return items.length ? <section className="richer-nav-group" key={group} aria-label={group}><span className="richer-nav-group__label">{group}</span>{items.map(navigationItem)}</section> : null;
  });
  navigationGroups.push(<section className="richer-nav-group" key="drafts"><button className="nav-item" type="button" onClick={() => { setDraftsOpen(true); setMenuOpen(false); }}><FileText size={17} /><span>我的草稿</span></button></section>);
  const navigation = (
    <nav aria-label="Richer 主导航" className="nav-list richer-nav">
      {navigationGroups}
    </nav>
  );
  const title = NAV.find((item) => item.view === view)?.label ?? "Richer";
  const roleLabel = roleSummary(boot.actor);
  const openWorkflow = (next: Selection) => {
    const rowAnchor = document.querySelector<HTMLElement>("[data-menu-open='true']");
    const activeElement = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    workflowReturnFocusRef.current = rowAnchor ?? (activeElement?.isConnected ? activeElement : null);
    const url = new URL(window.location.href);
    if (next.inputDraftId) url.searchParams.set("inputDraftId", next.inputDraftId);
    else url.searchParams.delete("inputDraftId");
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
    setSelection(next);
  };
  const closeWorkflow = () => {
    const returnTarget = workflowReturnFocusRef.current;
    workflowReturnFocusRef.current = null;
    setSelection({ kind: null });
    const url = new URL(window.location.href);
    url.searchParams.delete("inputDraftId");
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
    window.setTimeout(() => returnTarget?.isConnected && returnTarget.focus({ preventScroll: true }), 0);
  };
  const inspectDeletionReference = (reference: DeleteReference) => {
    if (reference.documentId) { const document = boot.documents.find(row => row.id === reference.documentId); if (document) void downloadDocument(document); return; }
    const target = reference.target;
    const contract = target?.kind === "contracts" ? boot.legalContracts.find(row => row.id === target.id) : undefined;
    const dealId = reference.dealId ?? (target?.kind === "contractLinks" ? boot.contractLinks.find(row => row.id === target.id)?.dealId : undefined) ?? contract?.dealId ?? (target?.kind === "deals" ? target.id : undefined);
    if (dealId) {
      const deal = boot.deals.find(row => row.id === dealId);
      if (deal) {
        replaceBusinessMapLocation({ customerGroupId: deal.customerGroupId ?? "", businessPortfolioId: deal.businessPortfolioId ?? "", dealId: deal.id, tab: reference.tab ?? (contract || target?.kind === "contractLinks" ? "contracts" : "overview") });
        // A full navigation also restores an already-mounted map from its URL.
        window.location.assign(window.location.href);
      }
      return;
    }
    if (!target) { navigateToGlobalLedger("orders"); return; }
    if (target.kind === "portfolios") { const row = boot.businessPortfolios.find(row => row.id === target.id); if (row && boot.capabilities.manageBusinessPortfolios) openWorkflow({ kind: "businessPortfolioEdit", businessPortfolio: row }); return; }
    if (!boot.capabilities.manageMasterData) { notify("请联系有资料维护权限的管理员处理。", "info"); return; }
    if (target.kind === "customerGroups") openWorkflow({ kind: "customerGroupEdit", customerGroup: boot.customerGroups.find(row => row.id === target.id) });
    if (target.kind === "parties") openWorkflow({ kind: "partyEdit", party: boot.parties.find(row => row.id === target.id) });
    if (target.kind === "products") openWorkflow({ kind: "productEdit", product: boot.products.find(row => row.id === target.id) });
    if (target.kind === "categories") openWorkflow({ kind: "categoryEdit", category: boot.categories.find(row => row.id === target.id) });
    if (target.kind === "entities") openWorkflow({ kind: "ownEntityEdit", ownEntity: boot.ownEntities.find(row => row.id === target.id) });
  };
  return (
    <DeleteResolutionProvider boot={boot} onBeforeOpen={closeWorkflow} onInspect={inspectDeletionReference} onRefresh={async () => { const next = await richerApi.bootstrap(); if (next.capabilities.manageMasterData) next.customerTitles = await richerApi.customerTitleReferences(); setBoot(next); return next; }}>
    <AppShell
      appSwitchOptions={appSwitchOptionsFor("richer")}
      brand={{ title: "Richer", subtitle: "管理会计" }}
      collapsed={collapsed}
      version={getAppReleaseVersion("richer")}
      footer={
        <>
          <div>
            <strong>{boot.actor.displayName}</strong>
            <span>{roleLabel}</span>
          </div>
          <IconButton
            icon={<LogOut aria-hidden="true" size={16} />}
            disabled={loggingOut}
            label={loggingOut ? "正在退出" : "退出"}
            light={false}
            onClick={() => void logout()}
          />
        </>
      }
      mobile={{
        menuOpen,
        onToggleMenu: () => setMenuOpen((open) => !open),
        menu: (
          <div className="richer-mobile-menu-content">
            <div className="richer-mobile-menu__nav">{navigationGroups}</div>
            <div className="richer-mobile-menu__footer">
              <div className="richer-mobile-menu__user">
                <strong>{boot.actor.displayName}</strong>
                <span>{roleLabel}</span>
              </div>
              <MobileMenuLogoutAction
                disabled={loggingOut}
                label={loggingOut ? "正在退出…" : "退出登录"}
                onLogout={() => void logout()}
              />
            </div>
          </div>
        ),
      }}
      nav={navigation}
      onToggleCollapsed={() => setCollapsed((value) => !value)}
      overlay={
        <>
          {logoutError && !sessionExpired ? (
            <ErrorState
              action={<Button disabled={loggingOut} onClick={() => void logout()}>重试退出</Button>}
              className="logout-error-banner"
              message={logoutError}
            />
          ) : null}
          <SessionExpiredDialog open={sessionExpired} loginHref={`${TRADA_LOGIN_PATH}?next=${TRADA_DEPLOY_BASE_PATHS.richer}`} />
        </>
      }
    >
      <Page
        title={title}
        action={view === "settings" || (view === "business" && (boot.businessPortfoliosSupported || businessMapDealSelected)) ? undefined : (
          <PageActions>
            <WorkflowActions view={view} boot={boot} onOpen={openWorkflow} />
            <Button icon={<RefreshCw size={15} />} onClick={() => void load()}>
              刷新
            </Button>
          </PageActions>
        )}
      >
        {draftResumeError ? <ErrorState message={draftResumeError} action={<Button onClick={() => { setDraftResumeError(""); setDraftsOpen(true); }}>查看我的草稿</Button>} /> : null}
        {draftCompletionMessage ? <SuccessState message={draftCompletionMessage} /> : null}
        <ViewContent
          boot={boot}
          view={view}
          businessLedgerView={businessLedgerView}
          globalLedgerTab={globalLedgerTab}
          contractViewMode={contractViewMode}
          masterDataSection={masterDataSection}
          onBusinessLedgerViewChange={changeBusinessLedgerView}
          onGlobalLedgerTabChange={changeGlobalLedgerTab}
          onContractViewModeChange={changeContractViewMode}
          onMasterDataSectionChange={changeMasterDataSection}
          onNavigate={navigateToView}
          onNavigateToBusinessDeal={navigateToBusinessDeal}
          onNavigateToGlobalLedger={navigateToGlobalLedger}
          onBusinessMapDealSelectedChange={setBusinessMapDealSelected}
          onOpen={openWorkflow}
          onReload={load}
        />
      </Page>
      <InputDraftList open={draftsOpen} boot={boot} onClose={() => setDraftsOpen(false)} onResume={(draft) => {
        try { openWorkflow(selectionFromInputDraft(draft, boot)); setDraftsOpen(false); setDraftResumeError(""); }
        catch (cause) { setDraftResumeError(errorMessage(cause)); }
      }} onViewCompleted={(draft) => { void recoverCompletedDraft(draft); }} />
      {selection.kind ? <WorkflowModal
        key={`${selection.kind}:${selection.inputDraftId ?? "new"}:${selection.contractDirection ?? ""}:${selection.contract?.id ?? selection.deal?.id ?? selection.period?.id ?? selection.otherCost?.id ?? ""}`}
        boot={boot}
        selection={selection}
        onClose={closeWorkflow}
        onSwitchContractDirection={(direction) => openWorkflow({ ...selection, inputDraftId: undefined, inputDraftBaseVersion: undefined, contractDirection: direction })}
        onDraftPersisted={(id) => {
          const url = new URL(window.location.href);
          url.searchParams.set("inputDraftId", id);
          window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
        }}
        onOwnEntityCreated={(ownEntity) => setBoot((current) => current ? {
          ...current,
          ownEntities: [...current.ownEntities.filter((item) => item.id !== ownEntity.id), ownEntity],
        } : current)}
        onCustomerGroupCreated={(customerGroup) => setBoot((current) => current ? {
          ...current,
          customerGroups: [...current.customerGroups.filter((item) => item.id !== customerGroup.id), customerGroup],
        } : current)}
        onSaved={(message, tone = "success") => {
          closeWorkflow();
          if (message) notify(message, tone);
          void load();
        }}
      /> : null}
    </AppShell>
    </DeleteResolutionProvider>
  );
}

function WorkflowActions({ view, boot, onOpen }: { view: View; boot: Bootstrap; onOpen: (selection: Selection) => void }) {
  if (view === "business" && (boot.capabilities.createDeals || boot.capabilities.createBusinessPortfolios))
    return (
      <>
        {boot.capabilities.createBusinessPortfolios ? <Button icon={<Plus size={15} />} onClick={() => onOpen({ kind: "businessPortfolio" })}>新建业务组</Button> : null}
        {boot.capabilities.createDeals ? <Button icon={<Plus size={15} />} variant="primary" onClick={() => onOpen({ kind: "deal" })}>{boot.businessPortfoliosSupported ? "新建具体业务" : "新建业务"}</Button> : null}
      </>
    );
  if (view === "masterData") return null;
  return null;
}

function ContextAddButton({ label, onClick }: { label: string; onClick: () => void }) {
  return <IconButton className="richer-map-add" icon={<Plus aria-hidden="true" size={15} />} label={label} onClick={onClick} />;
}

function Metric({
  label,
  value,
  title,
  tone,
  note,
}: {
  label: string;
  value: string;
  title?: string;
  tone?: "positive" | "warning" | "critical";
  note?: string;
}) {
  return (
    <div className={`richer-metric ${tone ? `richer-metric--${tone}` : ""}`}>
      <span>{label}</span>
      <strong title={title ?? value}>{value}</strong>
      {note ? <small>{note}</small> : null}
    </div>
  );
}

type ChartPoint = { label: string; value: number; valueLabel: string; emphasized?: boolean };

function LineChart({ title, points, tone = "brand" }: { title: string; points: ChartPoint[]; tone?: "brand" | "warning" }) {
  const width = 720;
  const height = 238;
  const padding = { top: 22, right: 22, bottom: 42, left: 48 };
  const values = points.map((point) => point.value).filter(Number.isFinite);
  if (!values.length) return null;
  const minimum = Math.min(0, ...values);
  const maximum = Math.max(0, ...values);
  const range = maximum - minimum || 1;
  const plotWidth = width - padding.left - padding.right;
  const plotHeight = height - padding.top - padding.bottom;
  const coordinates = points.map((point, index) => ({
    ...point,
    x: padding.left + (points.length === 1 ? plotWidth / 2 : index * plotWidth / (points.length - 1)),
    y: padding.top + (maximum - point.value) / range * plotHeight,
  }));
  const zeroY = padding.top + maximum / range * plotHeight;
  const labelIndexes = new Set(points.length <= 5 ? points.map((_, index) => index) : [0, Math.floor((points.length - 1) / 2), points.length - 1]);
  return (
    <figure className={`richer-line-chart richer-line-chart--${tone}`} aria-label={title}>
      <figcaption>{title}</figcaption>
      <svg viewBox={`0 0 ${width} ${height}`} role="img" aria-label={`${title}，共 ${points.length} 个数据点`}>
        <line className="richer-line-chart__grid" x1={padding.left} x2={width - padding.right} y1={padding.top} y2={padding.top} />
        <line className="richer-line-chart__grid" x1={padding.left} x2={width - padding.right} y1={padding.top + plotHeight / 2} y2={padding.top + plotHeight / 2} />
        <line className="richer-line-chart__baseline" x1={padding.left} x2={width - padding.right} y1={zeroY} y2={zeroY} />
        <polyline className="richer-line-chart__line" fill="none" points={coordinates.map((point) => `${point.x},${point.y}`).join(" ")} />
        {coordinates.map((point, index) => (
          <g key={`${point.label}-${index}`}>
            <circle className={point.emphasized ? "richer-line-chart__point is-emphasized" : "richer-line-chart__point"} cx={point.x} cy={point.y} r={point.emphasized ? 5 : 4}>
              <title>{point.label}：{point.valueLabel}</title>
            </circle>
            {labelIndexes.has(index) ? <text className="richer-line-chart__x-label" x={point.x} y={height - 14} textAnchor={index === 0 ? "start" : index === points.length - 1 ? "end" : "middle"}>{formatBusinessDate(point.label)}</text> : null}
          </g>
        ))}
      </svg>
      <ul className="sr-only">{points.map((point, index) => <li key={`${point.label}-${index}`}>{point.label}：{point.valueLabel}</li>)}</ul>
    </figure>
  );
}

function moneyToCents(value: string) {
  const match = value.trim().match(/^(-?)(\d+)(?:\.(\d+))?$/);
  if (!match) return 0n;
  const fraction = `${match[3] ?? ""}00`.slice(0, 2);
  const cents = BigInt(match[2]!) * 100n + BigInt(fraction);
  return match[1] === "-" ? -cents : cents;
}

function centsToMoney(value: bigint) {
  const sign = value < 0n ? "-" : "";
  const absolute = value < 0n ? -value : value;
  return `${sign}${absolute / 100n}.${(absolute % 100n).toString().padStart(2, "0")}`;
}

function CustomerComparisonChart({ rows }: { rows: PortfolioHealthRow[] }) {
  const grouped = new Map<string, { customer: string; currency: Currency; revenue: bigint; margin: bigint }>();
  for (const row of rows) {
    const customer = row.customerGroupName ?? row.customerName ?? "历史业务未绑定客户集团";
    const key = `${customer}|${row.currency}`;
    const current = grouped.get(key) ?? { customer, currency: row.currency, revenue: 0n, margin: 0n };
    current.revenue += moneyToCents(row.revenueAmount);
    current.margin += moneyToCents(row.contributionMarginAmount);
    grouped.set(key, current);
  }
  const comparisonRows = [...grouped.values()].sort((left, right) => {
    const leftAbs = left.margin < 0n ? -left.margin : left.margin;
    const rightAbs = right.margin < 0n ? -right.margin : right.margin;
    return leftAbs === rightAbs ? left.customer.localeCompare(right.customer, "zh-CN") : leftAbs > rightAbs ? -1 : 1;
  });
  const maximum = comparisonRows.reduce((current, row) => {
    const absolute = row.margin < 0n ? -row.margin : row.margin;
    return absolute > current ? absolute : current;
  }, 0n);
  if (!comparisonRows.length) return <EmptyState title="暂无客户经营对比" message="暂无已登记订单的数据。" />;
  return (
    <figure className="richer-customer-chart" aria-label="客户经营毛利对比">
      <figcaption className="sr-only">按客户集团和币种比较经营毛利</figcaption>
      <div className="richer-customer-chart__legend"><span><i className="is-positive" />正毛利</span><span><i className="is-negative" />负毛利</span></div>
      <ol>
        {comparisonRows.map((row) => {
          const absolute = row.margin < 0n ? -row.margin : row.margin;
          const width = maximum === 0n ? 0 : Number(absolute * 10000n / maximum) / 100;
          const marginRate = row.revenue === 0n ? null : Number(row.margin * 10000n / row.revenue) / 100;
          return (
            <li key={`${row.customer}-${row.currency}`}>
              <div className="richer-customer-chart__label"><strong>{row.customer}</strong><span>{row.currency}</span></div>
              <div className="richer-customer-chart__track" aria-hidden="true"><span className={row.margin < 0n ? "is-negative" : "is-positive"} style={{ width: `${Math.max(width, absolute === 0n ? 0 : 2)}%` }} /></div>
              <div className="richer-customer-chart__value"><strong>{formatAmount(centsToMoney(row.margin), row.currency)}</strong><span>收入 {formatAmount(centsToMoney(row.revenue), row.currency)} · 毛利率 {marginRate === null ? "—" : `${marginRate.toFixed(2)}%`}</span></div>
            </li>
          );
        })}
      </ol>
    </figure>
  );
}

function Table({ children, label, className = "" }: { children: ReactNode; label: string; className?: string }) {
  return (
    <ScrollArea
      className="richer-table-scroll"
      viewportClassName="table-viewport"
    >
      <table className={`richer-table ${className}`.trim()}>
        <caption className="sr-only">{label}</caption>
        {children}
      </table>
    </ScrollArea>
  );
}
function Status({
  children,
  tone = "neutral",
}: {
  children: ReactNode;
  tone?: "neutral" | "positive" | "warning" | "critical";
}) {
  return (
    <span className={`richer-status richer-status--${tone}`}>{children}</span>
  );
}

function compatibleSettlementContracts(
  legalContracts: Bootstrap["legalContracts"],
  documents: Bootstrap["documents"],
  dealId?: string,
  settlementDirection?: "payable" | "receivable",
  settlementStartDate?: string,
  settlementEndDate?: string,
) {
  const requiredContractDirection = settlementDirection === "payable"
    ? "purchase"
    : settlementDirection === "receivable"
      ? "sale"
      : undefined;
  const mainDocumentContracts = new Set(
    documents
      .filter((document) => document.linkedType === "legal_contract" && document.documentKind === "main_contract" && document.isCurrent)
      .map((document) => document.linkedId),
  );
  return legalContracts.filter((contract) =>
    contract.status === "effective" &&
    (!dealId || contract.dealId === dealId) &&
    (!requiredContractDirection || contract.direction === requiredContractDirection) &&
    (!settlementStartDate || !contract.effectiveDate || contract.effectiveDate <= settlementStartDate) &&
    (!settlementEndDate || !contract.expiryDate || contract.expiryDate >= settlementEndDate) &&
    mainDocumentContracts.has(contract.id),
  );
}

type BusinessActionLane = "contract" | "document" | "review" | "settlement";
type BusinessActionKind =
  | "restore_contract"
  | "missing_main_document"
  | "incomplete_contract"
  | "pending_contract_review"
  | "open_settlement"
  | "missing_settlement";
type BusinessAction = {
  key: string;
  kind: BusinessActionKind;
  lane: BusinessActionLane;
  deal: TradeDeal;
  contract?: LegalContract;
  period?: SettlementPeriod;
  direction?: "purchase" | "sale";
  periodStart?: string;
  periodEnd?: string;
  title: string;
  detail: string;
  actionLabel: string;
  updatedAt: string;
  tone: "neutral" | "warning" | "critical";
};

const BUSINESS_ACTION_LANE_LABELS: Record<BusinessActionLane, string> = {
  contract: "合同需处理",
  document: "资料需补齐",
  review: "合同待核对",
  settlement: "对账需处理",
};

function contractsWithCurrentMainDocument(boot: Bootstrap) {
  return new Set(
    boot.documents
      .filter((document) => document.linkedType === "legal_contract" && document.documentKind === "main_contract" && document.isCurrent)
      .map((document) => document.linkedId),
  );
}

function businessActionsForDeal(boot: Bootstrap, deal: TradeDeal): BusinessAction[] {
  if (deal.status !== "active") return [];
  const mainDocumentContracts = contractsWithCurrentMainDocument(boot);
  const contracts = boot.legalContracts.filter((contract) => contract.dealId === deal.id);
  const periods = boot.settlementPeriods.filter((period) => period.dealId === deal.id);
  const executions = boot.executions.filter((execution) => execution.dealId === deal.id);
  const actions: BusinessAction[] = [];

  for (const contract of contracts) {
    const canReceiveMainDocument = contract.status === "draft" || contract.status === "effective";
    const hasMainDocument = mainDocumentContracts.has(contract.id);
    if (boot.capabilities.uploadDocuments && canReceiveMainDocument && !hasMainDocument) {
      actions.push({
        key: `missing-main-document:${contract.id}`,
        kind: "missing_main_document",
        lane: "document",
        deal,
        contract,
        title: `补正式主件 · ${contract.contractNumber}`,
        detail: "合同缺少当前正式合同文件。",
        actionLabel: "上传主件",
        updatedAt: contract.updatedAt,
        tone: "warning",
      });
    }
    if (contract.status !== "draft" || contract.entryStatus !== "draft") continue;
    const commercialTermsComplete = contract.contractStructure === "framework" || hasCompleteCommercialTerms(contract);
    if (boot.capabilities.manageContracts && contract.contractStructure === "complete" && !commercialTermsComplete) {
      actions.push({
        key: `incomplete-contract:${contract.id}`,
        kind: "incomplete_contract",
        lane: "document",
        deal,
        contract,
        title: `补全商业条款 · ${contract.contractNumber}`,
        detail: "价格、数量、税率、账期或履行信息尚未完整。",
        actionLabel: "补全合同",
        updatedAt: contract.updatedAt,
        tone: "warning",
      });
    }
    if (boot.capabilities.settle && commercialTermsComplete && hasMainDocument) {
      actions.push({
        key: `pending-contract-review:${contract.id}`,
        kind: "pending_contract_review",
        lane: "review",
        deal,
        contract,
        title: `完成合同录入 · ${contract.contractNumber}`,
        detail: contract.contractStructure === "framework" ? "正式主件已齐全，等待核对完成。" : "正式主件和商业条款已齐全，等待核对完成。",
        actionLabel: "完成录入",
        updatedAt: contract.updatedAt,
        tone: "neutral",
      });
    }
  }

  if (boot.capabilities.settle) {
    type SettlementGap = { direction: "purchase" | "sale"; contract?: LegalContract; count: number; start: string; end: string; updatedAt: string };
    const uncovered = new Map<string, SettlementGap>();
    const restoreRequired = new Map<string, SettlementGap>();
    const addToGap = (target: Map<string, SettlementGap>, key: string, gap: Omit<SettlementGap, "count">) => {
      const current = target.get(key);
      target.set(key, current ? {
        ...current,
        count: current.count + 1,
        start: gap.start < current.start ? gap.start : current.start,
        end: gap.end > current.end ? gap.end : current.end,
        updatedAt: gap.updatedAt > current.updatedAt ? gap.updatedAt : current.updatedAt,
      } : { ...gap, count: 1 });
    };
    for (const execution of executions) {
      const executionDate = formatBusinessDate(execution.executionDate);
      for (const direction of ["purchase", "sale"] as const) {
        const settlementDirection = direction === "purchase" ? "payable" : "receivable";
        const contractId = direction === "purchase" ? execution.purchaseContractId : execution.saleContractId;
        const contract = contractId ? contracts.find((item) => item.id === contractId) : undefined;
        const blockingPeriods = periods.filter((period) => period.direction === settlementDirection && (contractId ? !period.contractId || period.contractId === contractId : true));
        const covered = blockingPeriods.some((period) => executionDate >= period.periodStart && executionDate <= period.periodEnd);
        if (covered) continue;
        if (contractId) {
          if (contract?.status === "archived" && mainDocumentContracts.has(contract.id)) {
            addToGap(restoreRequired, contract.id, { direction, contract, start: executionDate, end: executionDate, updatedAt: execution.createdAt || deal.updatedAt });
            continue;
          }
          if (contract?.status !== "effective" || !mainDocumentContracts.has(contract.id)) continue;
        } else if (!contracts.some((item) => item.direction === direction && item.status === "effective" && mainDocumentContracts.has(item.id) && (!item.effectiveDate || item.effectiveDate <= executionDate) && (!item.expiryDate || item.expiryDate >= executionDate))) {
          continue;
        }
        const segment = blockingPeriods.filter((period) => period.periodEnd < executionDate).length;
        addToGap(uncovered, `${direction}:${contractId ?? "legacy"}:${segment}${contractId ? "" : `:${executionDate}`}`, { direction, contract, start: executionDate, end: executionDate, updatedAt: execution.createdAt || deal.updatedAt });
      }
    }
    for (const gap of restoreRequired.values()) {
      const contract = gap.contract;
      if (!contract) continue;
      actions.push({
        key: `restore-contract:${contract.id}`,
        kind: "restore_contract",
        lane: "contract",
        deal,
        contract,
        direction: gap.direction,
        title: `恢复${gap.direction === "purchase" ? "采购" : "销售"}合同以继续对账 · ${contract.contractNumber}`,
        detail: `${gap.count} 笔历史订单尚未完成对账 · ${gap.start} 至 ${gap.end}`,
        actionLabel: "恢复合同",
        updatedAt: gap.updatedAt,
        tone: "critical",
      });
    }
    for (const [gapKey, gap] of uncovered) {
      const settlementDirection = gap.direction === "purchase" ? "payable" : "receivable";
      const directionLabel = settlementDirection === "payable" ? "应付" : "应收";
      actions.push({
        key: `missing-settlement:${deal.id}:${gapKey}`,
        kind: "missing_settlement",
        lane: "settlement",
        deal,
        contract: gap.contract,
        direction: gap.direction,
        periodStart: gap.start,
        periodEnd: gap.end,
        title: `建立${directionLabel}对账周期${gap.contract ? ` · ${gap.contract.contractNumber}` : ""}`,
        detail: `${gap.count} 笔订单尚未被${directionLabel}对账周期覆盖 · ${gap.start} 至 ${gap.end}`,
        actionLabel: `建立${directionLabel}对账`,
        updatedAt: gap.updatedAt,
        tone: "warning",
      });
    }
    for (const period of periods) {
      if (period.status === "confirmed") continue;
      actions.push({
        key: `open-settlement:${period.id}`,
        kind: "open_settlement",
        lane: "settlement",
        deal,
        period,
        title: `处理${period.direction === "receivable" ? "应收" : "应付"}对账`,
        detail: `${formatBusinessDate(period.periodStart)} 至 ${formatBusinessDate(period.periodEnd)} · ${SETTLEMENT_STATUS_LABELS[period.status]}`,
        actionLabel: "打开对账台账",
        updatedAt: period.updatedAt,
        tone: "warning",
      });
    }
  }

  const priority = { critical: 0, warning: 1, neutral: 2 } as const;
  return actions.sort((left, right) => priority[left.tone] - priority[right.tone] || right.updatedAt.localeCompare(left.updatedAt));
}

function PortfolioHealthTable({
  boot,
  rows = boot.reporting.portfolio,
  limit,
}: {
  boot: Bootstrap;
  rows?: PortfolioHealthRow[];
  limit?: number;
}) {
  const visibleRows = typeof limit === "number" ? rows.slice(0, limit) : rows;
  if (!visibleRows.length)
    return (
      <EmptyState
        title="暂无可分析业务"
        message="登记订单后显示经营结果。"
      />
    );
  return (
    <Table label="业务经营明细表">
      <thead>
        <tr>
          <th>业务</th>
          {boot.reporting.scope === "global" ? <th>负责人</th> : null}
          <th>执行数量</th>
          <th>经营毛利</th>
          <th>单位毛利</th>
          <th>毛利率</th>
          <th>健康状态</th>
        </tr>
      </thead>
      <tbody>
        {visibleRows.map((row) => (
          <tr key={`${row.dealId}-${row.currency}-${row.quantityUnit}`}>
            <td>
              <strong>{row.code}</strong>
              <div className="richer-cell-muted">{row.category} · {row.currency}</div>
            </td>
            {boot.reporting.scope === "global" ? (
              <td>{labelOfOwner(boot, row.ownerAuthUserId)}</td>
            ) : null}
            <td>{formatQuantity(row.quantity)} {row.quantityUnit}</td>
            <td>{formatAmount(row.contributionMarginAmount, row.currency)}</td>
            <td>{formatAmount(row.unitMargin, row.currency)} / {row.quantityUnit}</td>
            <td>{formatPercent(row.marginRate)}</td>
            <td><Status tone={HEALTH_TONES[row.health]}>{HEALTH_LABELS[row.health]}</Status></td>
          </tr>
        ))}
      </tbody>
    </Table>
  );
}

function ViewContent({
  boot,
  view,
  businessLedgerView,
  globalLedgerTab,
  contractViewMode,
  masterDataSection,
  onBusinessLedgerViewChange,
  onGlobalLedgerTabChange,
  onContractViewModeChange,
  onMasterDataSectionChange,
  onNavigate,
  onNavigateToBusinessDeal,
  onNavigateToGlobalLedger,
  onBusinessMapDealSelectedChange,
  onOpen,
  onReload,
}: {
  boot: Bootstrap;
  view: View;
  businessLedgerView: BusinessLedgerView;
  globalLedgerTab: GlobalLedgerTab;
  contractViewMode: ContractViewMode;
  masterDataSection: MasterDataSection;
  onBusinessLedgerViewChange: (view: BusinessLedgerView) => void;
  onGlobalLedgerTabChange: (tab: GlobalLedgerTab) => void;
  onContractViewModeChange: (view: ContractViewMode) => void;
  onMasterDataSectionChange: (section: MasterDataSection) => void;
  onNavigate: (view: View) => void;
  onNavigateToBusinessDeal: (deal: TradeDeal, tab: BusinessMapTab) => void;
  onNavigateToGlobalLedger: (tab: GlobalLedgerTab) => void;
  onBusinessMapDealSelectedChange: (selected: boolean) => void;
  onOpen: (selection: Selection) => void;
  onReload: () => void;
}) {
  if (view === "business") return <DealsView boot={boot} ledgerView={businessLedgerView} contractViewMode={contractViewMode} onLedgerViewChange={onBusinessLedgerViewChange} onContractViewModeChange={onContractViewModeChange} onNavigate={onNavigate} onNavigateToGlobalLedger={onNavigateToGlobalLedger} onBusinessMapDealSelectedChange={onBusinessMapDealSelectedChange} onOpen={onOpen} onReload={onReload} />;
  if (view === "globalLedger") return <GlobalLedgerView boot={boot} tab={globalLedgerTab} contractViewMode={contractViewMode} onTabChange={onGlobalLedgerTabChange} onContractViewModeChange={onContractViewModeChange} onNavigateToBusinessDeal={onNavigateToBusinessDeal} onOpen={onOpen} onReload={onReload} />;
  if (view === "analysis")
    return <ManagementCockpitView boot={boot} onNavigateToBusinessDeal={onNavigateToBusinessDeal} />;
  if (view === "masterData") return <MasterDataView boot={boot} section={masterDataSection} onSectionChange={onMasterDataSectionChange} onOpen={onOpen} />;
  if (view === "settings") return <SettingsView boot={boot} onReload={onReload} />;
  return <AccessView boot={boot} />;
}

function GlobalLedgerView({
  boot,
  tab,
  contractViewMode,
  onTabChange,
  onContractViewModeChange,
  onNavigateToBusinessDeal,
  onOpen,
  onReload,
}: {
  boot: Bootstrap;
  tab: GlobalLedgerTab;
  contractViewMode: ContractViewMode;
  onTabChange: (tab: GlobalLedgerTab) => void;
  onContractViewModeChange: (view: ContractViewMode) => void;
  onNavigateToBusinessDeal: (deal: TradeDeal, tab: BusinessMapTab) => void;
  onOpen: (selection: Selection) => void;
  onReload: () => void;
}) {
  useEffect(() => {
    if (contractViewMode !== "ledger") onContractViewModeChange("ledger");
  }, [contractViewMode, onContractViewModeChange]);
  const tabs: Array<{ value: GlobalLedgerTab; label: string }> = [
    { value: "contracts", label: "合同" },
    { value: "orders", label: "订单" },
    { value: "reconciliation", label: "对账" },
  ];
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>, value: GlobalLedgerTab) => {
    const current = tabs.findIndex((item) => item.value === value);
    const target = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : event.key === "ArrowRight" ? (current + 1) % tabs.length : event.key === "ArrowLeft" ? (current - 1 + tabs.length) % tabs.length : -1;
    if (target < 0) return;
    event.preventDefault();
    const next = tabs[target]!.value;
    onTabChange(next);
    document.getElementById(`richer-global-ledger-tab-${next}`)?.focus();
  };
  return (
    <Stack>
      <Panel title="全局台账" titleHint="跨业务检索原始记录；每条记录都可回到所属业务继续处理。">
        <p className="richer-ledger-description">{tab === "contracts" ? "合同：查签约主体、采销关系和执行准备情况。价格时间轴在具体业务的“合同与价格”中查看。" : tab === "orders" ? "订单：查已登记的履行数量、执行日期和冻结的采销价格，核对经营结果的来源。" : "对账：查各合同的应收应付周期、确认状态和未结清事项；实际收付款仍以凭证为准。"}</p>
        <div className="richer-map-tabs" role="tablist" aria-label="全局台账分类">
          {tabs.map((item) => <button id={`richer-global-ledger-tab-${item.value}`} key={item.value} role="tab" type="button" aria-controls={`richer-global-ledger-panel-${item.value}`} aria-selected={tab === item.value} tabIndex={tab === item.value ? 0 : -1} onClick={() => onTabChange(item.value)} onKeyDown={(event) => onKeyDown(event, item.value)}>{item.label}</button>)}
        </div>
      </Panel>
      <div id={`richer-global-ledger-panel-${tab}`} role="tabpanel" aria-labelledby={`richer-global-ledger-tab-${tab}`}>
        {tab === "contracts" ? <ContractsView boot={boot} viewMode="ledger" onViewModeChange={onContractViewModeChange} onNavigateToBusinessDeal={onNavigateToBusinessDeal} onOpen={onOpen} onReload={onReload} /> : null}
        {tab === "orders" ? <OperationsView boot={boot} onNavigateToBusinessDeal={onNavigateToBusinessDeal} /> : null}
        {tab === "reconciliation" ? <SettlementsView boot={boot} onNavigateToBusinessDeal={onNavigateToBusinessDeal} onOpen={onOpen} onReload={onReload} /> : null}
      </div>
    </Stack>
  );
}

function OperationsView({ boot, onNavigateToBusinessDeal }: { boot: Bootstrap; onNavigateToBusinessDeal: (deal: TradeDeal, tab: BusinessMapTab) => void }) {
  const [query, setQuery] = useState("");
  const [businessPortfolioId, setBusinessPortfolioId] = useState("");
  const deferredQuery = useDeferredValue(query.trim().toLowerCase());
  const dealsById = useMemo(() => new Map(boot.deals.map((deal) => [deal.id, deal])), [boot.deals]);
  const executions = useMemo(() => boot.executions.filter((execution) => { const deal = dealsById.get(execution.dealId); return (!businessPortfolioId || deal?.businessPortfolioId === businessPortfolioId) && (!deferredQuery || `${deal ? dealBusinessPath(boot, deal) : execution.dealId} ${execution.reference}`.toLowerCase().includes(deferredQuery)); }), [boot, businessPortfolioId, dealsById, deferredQuery]);
  return (
    <Stack>
      <Panel
        title="订单记录"
        titleHint="已执行数量来自订单；支持手填或 AI 识别，暂不支持 Excel 导入。"
      >
        <div className="richer-filters"><SearchField ariaLabel="搜索订单" placeholder="搜索业务路径或订单号" value={query} onValueChange={setQuery} /><ChoiceSelectControl label="业务组" allLabel="全部业务组" options={businessPortfolioFilterOptions(boot)} selectedValues={businessPortfolioId ? [businessPortfolioId] : []} onSelectedValuesChange={(values) => setBusinessPortfolioId(values[0] ?? "")} sortOptions={false} /></div>
        <ExecutionTable rows={executions} deals={boot.deals} legalContracts={boot.legalContracts} boot={boot} onNavigateToBusinessDeal={onNavigateToBusinessDeal} />
      </Panel>
      <Panel
        title="运费与成本分摊"
      >
        <FreightTable boot={boot} />
      </Panel>
    </Stack>
  );
}
function FreightTable({ boot }: { boot: Bootstrap }) {
  return boot.freightOrders.length ? (
    <Table label="运费单">
      <thead>
        <tr>
          <th>运费单号</th>
          <th>物流商</th>
          <th>承担方</th>
          <th>金额</th>
          <th>分摊明细</th>
        </tr>
      </thead>
      <tbody>
        {boot.freightOrders.map((row) => {
          const currency = boot.deals.find((deal) => deal.id === boot.executions.find((execution) => execution.id === row.allocations[0]?.executionId)?.dealId)?.currency;
          return (
          <tr key={row.id}>
            <td>{row.reference}</td>
            <td>{labelOfParty(boot.parties, row.carrierPartyId)}</td>
            <td>{BORNE_LABELS[row.borneBy]}</td>
            <td>{formatAmount(row.amount, currency)}</td>
            <td>
              {row.allocations
                .map(
                  (allocation) =>
                    `${labelOfDeal(
                      boot.deals,
                      boot.executions.find(
                        (execution) => execution.id === allocation.executionId,
                      )?.dealId ?? "",
                    )} · ${formatAmount(allocation.amount, currency)}`,
                )
                .join("；")}
            </td>
          </tr>
        );})}
      </tbody>
    </Table>
  ) : (
    <EmptyState
      title="暂无运费单"
      message="登记订单后可录入运费。"
    />
  );
}

const MASTER_DATA_SECTIONS: Array<{ value: MasterDataSection; label: string }> = [
  { value: "entities", label: "自有主体" },
  { value: "customerGroups", label: "客户集团" },
  { value: "parties", label: "往来单位" },
  { value: "categories", label: "品类" },
  { value: "products", label: "产品信息" },
];

function MasterDataView({
  boot,
  section,
  onSectionChange,
  onOpen,
}: {
  boot: Bootstrap;
  section: MasterDataSection;
  onSectionChange: (section: MasterDataSection) => void;
  onOpen: (selection: Selection) => void;
}) {
  const [query, setQuery] = useState("");
  const deletingId = "";
  const openDelete = useDeleteResolution();
  const deferred = useDeferredValue(query.trim().toLowerCase());
  const includes = (...values: Array<string | null | undefined>) => !deferred || values.join(" ").toLowerCase().includes(deferred);
  const counts: Record<MasterDataSection, number> = { entities: boot.ownEntities.length, customerGroups: boot.customerGroups.length, parties: boot.parties.length, categories: boot.categories.length, products: boot.products.length };
  const actions: Partial<Record<MasterDataSection, { label: string; selection: Selection }>> = {
    entities: { label: "新增主体", selection: { kind: "ownEntity" } },
    customerGroups: { label: "新增客户集团", selection: { kind: "customerGroup" } },
    parties: { label: "新增往来单位", selection: { kind: "party" } },
    categories: { label: "新增品类", selection: { kind: "category" } },
    products: { label: "新增产品", selection: { kind: "product" } },
  };
  const action = actions[section];
  const canCreateAction = section === "customerGroups"
    ? boot.capabilities.createCustomers
    : section === "parties"
      ? boot.capabilities.createParties
    : section === "products"
      ? boot.capabilities.createProducts
      : boot.capabilities.manageMasterData;
  const sectionLabel = MASTER_DATA_SECTIONS.find((item) => item.value === section)!.label;
  const selectSection = (value: MasterDataSection) => { onSectionChange(value); setQuery(""); };
  const onTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, value: MasterDataSection) => {
    const current = MASTER_DATA_SECTIONS.findIndex((item) => item.value === value);
    const target = event.key === "Home" ? 0 : event.key === "End" ? MASTER_DATA_SECTIONS.length - 1 : event.key === "ArrowRight" ? (current + 1) % MASTER_DATA_SECTIONS.length : event.key === "ArrowLeft" ? (current - 1 + MASTER_DATA_SECTIONS.length) % MASTER_DATA_SECTIONS.length : -1;
    if (target < 0) return;
    event.preventDefault(); const next = MASTER_DATA_SECTIONS[target]!.value; selectSection(next); document.getElementById(`richer-master-tab-${next}`)?.focus();
  };
  const deleteMasterData = (kind: MasterDataSection, id: string, name: string) => openDelete({ kind, id, name });
  return (
    <>
    <Stack>
      <Panel title="资料中心">
        <div className="richer-master-summary">
          {MASTER_DATA_SECTIONS.filter((item) => item.value !== "parties").map((item) => <Metric key={item.value} label={item.label} value={`${counts[item.value]} 条`} />)}
        </div>
        <div className="richer-master-tabs" role="tablist" aria-label="基础资料分类">
          {MASTER_DATA_SECTIONS.map((item) => (
            <button id={`richer-master-tab-${item.value}`} key={item.value} type="button" role="tab" aria-selected={section === item.value} aria-controls={`richer-master-panel-${item.value}`} tabIndex={section === item.value ? 0 : -1} className={section === item.value ? "is-active" : ""} onClick={() => selectSection(item.value)} onKeyDown={(event) => onTabKeyDown(event, item.value)}>
              {item.label}<span>{counts[item.value]}</span>
            </button>
          ))}
        </div>
      </Panel>
      <div id={`richer-master-panel-${section}`} role="tabpanel" aria-labelledby={`richer-master-tab-${section}`}>
      <Panel
        title={sectionLabel}
        titleHint={section === "customerGroups" ? "集团仅用于归总；签约主体在往来单位维护。" : undefined}
        actions={<div className="richer-master-actions"><SearchField ariaLabel={`搜索${sectionLabel}`} placeholder="搜索当前清单" value={query} onValueChange={setQuery} />{canCreateAction && action ? <Button icon={<Plus size={15} />} variant="primary" onClick={() => onOpen(action.selection)}>{action.label}</Button> : null}</div>}
      >
        {section === "entities" ? <OwnEntitiesTable boot={boot} rows={boot.ownEntities.filter((row) => includes(row.name, row.shortName, row.taxId))} onOpen={onOpen} onDelete={(row) => void deleteMasterData("entities", row.id, row.name)} deletingId={deletingId} /> : null}
        {section === "customerGroups" ? <CustomerGroupsTable boot={boot} rows={boot.customerGroups.filter((row) => includes(row.name))} onOpen={onOpen} onDelete={(row) => void deleteMasterData("customerGroups", row.id, row.name)} deletingId={deletingId} /> : null}
        {section === "parties" ? <PartiesTable boot={boot} rows={boot.parties.filter((row) => includes(row.name, row.taxId, row.contactName, row.customerGroupName))} onOpen={onOpen} onDelete={(row) => void deleteMasterData("parties", row.id, row.name)} deletingId={deletingId} /> : null}
        {section === "categories" ? <CategoriesTable boot={boot} rows={boot.categories.filter((row) => includes(row.name))} onOpen={onOpen} onDelete={(row) => void deleteMasterData("categories", row.id, row.name)} deletingId={deletingId} /> : null}
        {section === "products" ? <ProductsTable boot={boot} rows={boot.products.filter((row) => includes(row.code, row.name, row.specification, boot.categories.find((category) => category.id === row.categoryId)?.name))} onOpen={onOpen} onDelete={(row) => void deleteMasterData("products", row.id, row.name)} deletingId={deletingId} /> : null}
      </Panel>
      </div>
    </Stack>
    </>
  );
}

function contractDirectionClosureLabel(direction: "采购" | "销售", status: ContractClosureStatus["directions"]["purchase"]["status"]) {
  if (status === "missing") return `缺${direction}合同`;
  if (status === "recorded_not_currently_usable") return `${direction}已录入，暂不可执行`;
  return `${direction}当前可用`;
}
const CLOSURE_RELATIONSHIP_LABELS: Record<ContractClosureStatus["relationship"], string> = {
  missing_direction: "尚缺合同方向",
  unlinked: "待确认关系",
  linked_not_ready: "已确认，暂不可执行",
  linked_currently_executable: "当前可执行",
};
function hasClosureGap(deal: TradeDeal) {
  return deal.status === "active" && Boolean(deal.contractClosureStatus?.reasonCodes.length);
}
function ContractClosureSummary({ status, compact = false }: { status?: ContractClosureStatus; compact?: boolean }) {
  if (!status) return <span className="richer-cell-muted">闭环状态待服务端计算</span>;
  const relationshipTone = status.relationship === "linked_currently_executable" ? "positive" : "warning";
  return (
    <div className={compact ? "richer-closure-summary richer-closure-summary--compact" : "richer-closure-summary"} aria-label="合同闭环状态">
      <span><Status tone={status.directions.purchase.status === "currently_usable" ? "positive" : "warning"}>{contractDirectionClosureLabel("采购", status.directions.purchase.status)}</Status> 当前可用 {status.directions.purchase.currentlyUsableCount}/{status.directions.purchase.contractCount}</span>
      <span><Status tone={status.directions.sale.status === "currently_usable" ? "positive" : "warning"}>{contractDirectionClosureLabel("销售", status.directions.sale.status)}</Status> 当前可用 {status.directions.sale.currentlyUsableCount}/{status.directions.sale.contractCount}</span>
      <span>背靠背 <Status tone={relationshipTone}>{CLOSURE_RELATIONSHIP_LABELS[status.relationship]}</Status> 已确认 {status.confirmedLinkCount}，可执行配对 {status.executableLinkCount}</span>
      {!compact ? <small>已确认关系不代表已覆盖全部数量或期间；仍须按执行依据、价格和履行范围核对。</small> : null}
    </div>
  );
}
function contractClosureCue(status?: ContractClosureStatus): { label: string; tone: "positive" | "warning" | "neutral" } {
  if (!status) return { label: "闭环待计算", tone: "neutral" };
  if (status.directions.purchase.status === "missing") return { label: "缺采购合同", tone: "warning" };
  if (status.directions.sale.status === "missing") return { label: "缺销售合同", tone: "warning" };
  if (status.directions.purchase.status === "recorded_not_currently_usable") return { label: "采购暂不可执行", tone: "warning" };
  if (status.directions.sale.status === "recorded_not_currently_usable") return { label: "销售暂不可执行", tone: "warning" };
  if (status.relationship === "unlinked") return { label: "待建立关系", tone: "warning" };
  if (status.relationship === "linked_not_ready") return { label: "关系暂不可执行", tone: "warning" };
  return { label: "合同闭环可执行", tone: "positive" };
}
function PrimaryClosureNextAction({ deal, boot, onOpen, onContracts, nextAction, onRun }: { deal: TradeDeal; boot: Bootstrap; onOpen: (selection: Selection) => void; onContracts: () => void; nextAction?: BusinessAction; onRun: (action: BusinessAction) => void }) {
  const status = deal.contractClosureStatus;
  if (!status) return <EmptyState title="下一步待确认" message="合同闭环状态由服务端计算后，会显示当前最优先动作。" />;
  const canManageContracts = boot.capabilities.manageContracts && deal.status === "active";
  const purchaseMissing = status.directions.purchase.status === "missing";
  const saleMissing = status.directions.sale.status === "missing";
  const action = purchaseMissing && canManageContracts
    ? { label: "新增采购合同", onClick: () => onOpen({ kind: "legalContract", deal, contractDirection: "purchase" }) }
    : saleMissing && canManageContracts
      ? { label: "新增销售合同", onClick: () => onOpen({ kind: "legalContract", deal, contractDirection: "sale" }) }
      : status.directions.purchase.status === "recorded_not_currently_usable"
        ? { label: "查看采购合同", onClick: onContracts }
        : status.directions.sale.status === "recorded_not_currently_usable"
          ? { label: "查看销售合同", onClick: onContracts }
          : status.relationship === "unlinked" && canManageContracts
            ? { label: "建立背靠背关系", onClick: () => { const purchase = boot.legalContracts.find((contract) => contract.dealId === deal.id && contract.direction === "purchase" && contract.executionStatus === "executable"); if (purchase) onOpen({ kind: "contractLink", contract: purchase, requireExecutableCounterpart: true }); } }
            : status.relationship === "linked_not_ready"
              ? { label: "查看关系所涉合同", onClick: onContracts }
              : null;
  if (!action && nextAction) return <section className="richer-business-next" aria-labelledby="richer-business-next-title"><div><span className="richer-eyebrow">优先处理</span><h3 id="richer-business-next-title">{nextAction.title}</h3><p>{nextAction.detail}</p></div><Button variant="primary" onClick={() => onRun(nextAction)}>{nextAction.actionLabel}</Button></section>;
  if (!action && status.reasonCodes.length) return <section className="richer-business-next" aria-labelledby="richer-business-next-title"><div><span className="richer-eyebrow">待处理</span><h3 id="richer-business-next-title">{contractClosureCue(status).label}</h3><p>当前账号无此操作权限，请由有权限的业务人员补齐。</p></div></section>;
  return <section className="richer-business-next" aria-labelledby="richer-business-next-title"><div><span className="richer-eyebrow">优先处理</span><h3 id="richer-business-next-title">{action ? "完成当前闭环动作" : "当前没有待处理的闭环动作"}</h3><p>{action ? "完成后系统会重新计算合同闭环和经营结果。" : "可继续查看经营结果，或维护后续订单、费用与对账资料。"}</p></div>{action ? <Button variant="primary" onClick={action.onClick}>{action.label}</Button> : null}</section>;
}

function BusinessActionList({ actions, onRun }: { actions: BusinessAction[]; onRun: (action: BusinessAction) => void }) {
  if (!actions.length) return null;
  return <section className="richer-business-actions" aria-labelledby="richer-business-actions-title">
    <div className="richer-business-actions__heading">
      <strong id="richer-business-actions-title">当前业务需处理</strong>
      <span>{actions.length} 项明确动作</span>
    </div>
    <ul>{actions.map((action) => <li key={action.key}>
      <div>
        <Status tone={action.tone}>{BUSINESS_ACTION_LANE_LABELS[action.lane]}</Status>
        <strong>{action.title}</strong>
        <small>{action.detail}</small>
      </div>
      <Button variant="secondary" onClick={() => onRun(action)}>{action.actionLabel}</Button>
    </li>)}</ul>
  </section>;
}

function BusinessScopeOverview({ boot, deals, title, portfolio, customerGroup, onOpen, onSelect }: { boot: Bootstrap; deals: TradeDeal[]; title: string; portfolio?: BusinessPortfolio; customerGroup?: CustomerGroup; onOpen: (selection: Selection) => void; onSelect: (deal: TradeDeal) => void }) {
  const openDelete = useDeleteResolution();
  const ids = new Set(deals.map((deal) => deal.id));
  const contracts = boot.legalContracts.filter((contract) => ids.has(contract.dealId));
  const orders = boot.executions.filter((order) => ids.has(order.dealId));
  const settlements = boot.settlementPeriods.filter((period) => ids.has(period.dealId));
  const currentRows = boot.reporting.portfolio.filter((row) => ids.has(row.dealId));
  const fullRows = boot.reporting.fullCyclePortfolio.filter((row) => ids.has(row.dealId));
  const gapDeals = deals.filter(hasClosureGap);
  const unanalysed = deals.filter((deal) => !currentRows.some((row) => row.dealId === deal.id) && !fullRows.some((row) => row.dealId === deal.id && row.contributionMarginAmount !== null));
  const currentHealth = businessHealthByDeal(currentRows);
  const atRisk = deals.filter((deal) => ["loss", "thin"].includes(currentHealth.get(deal.id) ?? ""));
  return <section className="richer-deal-workspace richer-scope-workspace" aria-label="集团与业务组详情">
    <header className="richer-deal-workspace__header">
      <div className="richer-deal-workspace__identity"><div><span className="richer-eyebrow">{portfolio ? `${customerGroup?.name ?? boot.customerGroups.find((group) => group.id === portfolio.customerGroupId)?.name ?? "客户集团"} / 业务组` : customerGroup ? "客户集团" : "业务总览"}</span><h2>{title}</h2><p>具体业务、合同准备情况与经营分析</p></div>
      <PageActions>{portfolio && boot.capabilities.manageBusinessPortfolios ? <Button onClick={() => onOpen({ kind: "businessPortfolioEdit", businessPortfolio: portfolio })}>编辑业务组</Button> : null}{portfolio?.status === "active" && boot.capabilities.createDeals ? <Button icon={<Plus size={15} />} onClick={() => onOpen({ kind: "deal", businessPortfolio: portfolio })}>新建具体业务</Button> : !portfolio && customerGroup && boot.capabilities.createBusinessPortfolios ? <Button icon={<Plus size={15} />} onClick={() => onOpen({ kind: "businessPortfolio", customerGroup })}>新建业务组</Button> : null}</PageActions></div>
    </header>
    <div className="richer-deal-workspace__body">
      <div className="richer-scope-facts" aria-label="业务范围统计"><span><strong>{deals.length}</strong> 笔业务（进行中 {deals.filter((deal) => deal.status === "active").length}）</span><span><strong>{contracts.length}</strong> 份合同</span><span><strong>{orders.length}</strong> 笔订单</span><span><strong>{settlements.length}</strong> 个对账周期</span></div>
      <section className="richer-scope-analysis" aria-label="范围经营分析"><h3>经营分析与待核对</h3><p>仅覆盖当前账号可见业务。订单预计、合同全周期预计与核实利润分别查看，金额不跨币种或单位合计。</p>
        <ul><li>{gapDeals.length ? `${gapDeals.length} 笔进行中业务的合同尚未就绪：先补齐采销合同、执行依据、有效价格或采销关系。` : "当前范围没有已知的合同准备缺口。"}{deals.some((deal) => !deal.contractClosureStatus) ? " 部分业务的合同状态仍待服务端计算。" : ""}</li>
        <li>{atRisk.length ? `${atRisk.length} 笔已登记订单的预计结果为薄利或亏损，需逐笔核对采购、售价及费用。` : "当前已登记订单的分析中，尚未发现薄利或亏损标记。"}</li>
        <li>{unanalysed.length ? `${unanalysed.length} 笔业务缺少可用的经营结果，不能判断盈利或将利润记为 0。` : "已有结果仍需核对价格覆盖、费用和收付日期，预估不等同于核实。"}</li></ul>
      </section>
      {deals.length ? <Table label="范围内具体业务" className="richer-scope-table"><thead><tr><th>业务 / 负责人</th><th>合同与履行</th><th>已登记订单预计</th><th>合同全周期预计</th></tr></thead><tbody>{deals.map((deal) => {
        const cue = contractClosureCue(deal.contractClosureStatus);
        const current = currentRows.filter((row) => row.dealId === deal.id);
        const full = fullRows.filter((row) => row.dealId === deal.id);
        return <tr key={deal.id}><td><TextAction onClick={() => onSelect(deal)}>{deal.code}</TextAction><strong className="richer-scope-product">{deal.productName ?? deal.category}</strong><span className="richer-cell-muted">{deal.businessPortfolioName ?? boot.businessPortfolios.find((item) => item.id === deal.businessPortfolioId)?.name ?? "未归业务组"} · {labelOfOwner(boot, deal.ownerAuthUserId)} · {deal.status === "active" ? "进行中" : deal.status === "draft" ? "草稿" : "已关闭"}</span></td>
          <td><Status tone={cue.tone}>{cue.label}</Status><p>{contracts.filter((contract) => contract.dealId === deal.id).length} 份合同 · {orders.filter((order) => order.dealId === deal.id).length} 笔订单</p><TextAction onClick={() => onSelect(deal)}>查看详情与分析</TextAction></td>
          <td>{current.length ? current.map((row, index) => <div className="richer-scope-result" key={`${row.currency}-${row.quantityUnit}-${index}`}><span>{row.currency} · {row.quantityUnit}</span><strong>预计利润 {formatAmount(row.contributionMarginAmount, row.currency)}</strong><span>收入 {formatAmount(row.revenueAmount, row.currency)} · 毛利率 {formatPercent(row.marginRate)}</span></div>) : <span className="richer-cell-muted">暂无订单结果，待登记或核对订单</span>}</td>
          <td>{full.length ? full.map((row, index) => <div className="richer-scope-result" key={`${row.currency}-${row.quantityUnit}-${index}`}><span>{row.currency} · {row.quantityUnit} · {row.coverage === "complete" ? "覆盖完整" : "覆盖不完整"}</span><strong>{row.contributionMarginAmount === null ? "利润待补齐证据" : `预计利润 ${formatAmount(row.contributionMarginAmount, row.currency)}`}</strong>{row.warnings.length || row.notes.length ? <details><summary>依据与缺口</summary><ul>{[...row.notes, ...row.warnings].map((note, i) => <li key={i}>{note}</li>)}</ul></details> : null}</div>) : <span className="richer-cell-muted">暂无合同测算，待补齐生效采销合同及执行依据</span>}</td></tr>;
      })}</tbody></Table> : <EmptyState title="当前范围暂无具体业务" message="可选择其他集团或业务组；有权限时在业务组下新建具体业务。" />}
    </div>
    {(portfolio && boot.capabilities.manageBusinessPortfolios) || (!portfolio && customerGroup && boot.capabilities.manageMasterData) ? <footer className="richer-scope-management" aria-label="范围管理操作"><PageActions>{portfolio ? <Button variant="danger" icon={<Trash2 size={15} />} onClick={() => openDelete({ kind: "portfolios", id: portfolio.id, name: portfolio.name })}>删除业务组</Button> : customerGroup ? <Button variant="danger" icon={<Trash2 size={15} />} onClick={() => openDelete({ kind: "customerGroups", id: customerGroup.id, name: customerGroup.name })}>删除客户集团</Button> : null}</PageActions></footer> : null}
  </section>;
}

function BusinessMapView({ boot, contractViewMode, onContractViewModeChange, onOpen, onNavigateToGlobalLedger, onBusinessMapDealSelectedChange, onReload, onSwitchToLedger }: { boot: Bootstrap; contractViewMode: ContractViewMode; onContractViewModeChange: (view: ContractViewMode) => void; onOpen: (selection: Selection) => void; onNavigate: (view: View) => void; onNavigateToGlobalLedger: (tab: GlobalLedgerTab) => void; onBusinessMapDealSelectedChange: (selected: boolean) => void; onReload: () => void; onSwitchToLedger: () => void }) {
  const [location, setLocation] = useState(readBusinessMapLocation);
  const [expanded, setExpanded] = useState<Set<string>>(() => {
    const initial = readBusinessMapLocation();
    const selected = boot.deals.find((deal) => deal.id === initial.dealId);
    const portfolioId = selected?.businessPortfolioId ?? initial.businessPortfolioId;
    const groupId = selected?.customerGroupId ?? initial.customerGroupId;
    return new Set([...(groupId ? [`group:${groupId}`] : []), ...(portfolioId ? [`portfolio:${portfolioId}`] : [])]);
  });
  const [isNarrow, setIsNarrow] = useState(() => window.innerWidth <= 720);
  const { confirm, confirmDialog } = useConfirmDialog();
  const closureGapFilter = new URLSearchParams(window.location.search).get("filter") === "closure-gaps";
  const visibleDeals = closureGapFilter ? boot.deals.filter(hasClosureGap) : boot.deals;
  const maps = useMemo(() => {
    const executionsByDeal = new Map<string, Execution[]>(); const settlementsByDeal = new Map<string, SettlementPeriod[]>(); const documentsByDeal = new Map<string, BusinessDocument[]>();
    const contracts = new Map(boot.legalContracts.map((row) => [row.id, row])); const executions = new Map(boot.executions.map((row) => [row.id, row])); const settlements = new Map(boot.settlementPeriods.map((row) => [row.id, row]));
    for (const execution of boot.executions) executionsByDeal.set(execution.dealId, [...(executionsByDeal.get(execution.dealId) ?? []), execution]);
    for (const settlement of boot.settlementPeriods) settlementsByDeal.set(settlement.dealId, [...(settlementsByDeal.get(settlement.dealId) ?? []), settlement]);
    for (const document of boot.documents) { const dealId = document.linkedType === "trade_deal" ? document.linkedId : document.linkedType === "legal_contract" ? contracts.get(document.linkedId)?.dealId : document.linkedType === "execution" ? executions.get(document.linkedId)?.dealId : document.linkedType === "settlement_period" ? settlements.get(document.linkedId)?.dealId : undefined; if (dealId) documentsByDeal.set(dealId, [...(documentsByDeal.get(dealId) ?? []), document]); }
    return { customerGroups: new Map(boot.customerGroups.map((row) => [row.id, row])), portfolios: new Map(boot.businessPortfolios.map((row) => [row.id, row])), deals: new Map(boot.deals.map((row) => [row.id, row])), executionsByDeal, settlementsByDeal, documentsByDeal, healthByDeal: businessHealthByDeal([...(boot.reporting.portfolio ?? []), ...(boot.reporting.fullCyclePortfolio ?? [])]) };
  }, [boot.businessPortfolios, boot.customerGroups, boot.deals, boot.documents, boot.executions, boot.legalContracts, boot.reporting.fullCyclePortfolio, boot.reporting.portfolio, boot.settlementPeriods]);
  useEffect(() => {
    const onResize = () => setIsNarrow(window.innerWidth <= 720);
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);
  const validLocation = useMemo(() => {
    const deal = location.dealId ? maps.deals.get(location.dealId) : undefined;
    if (deal && (!closureGapFilter || hasClosureGap(deal))) {
      const currentPortfolio = deal.businessPortfolioId ? maps.portfolios.get(deal.businessPortfolioId) : undefined;
      const currentGroupId = currentPortfolio?.customerGroupId ?? deal.customerGroupId ?? "__unclassified__";
      return { customerGroupId: currentGroupId, businessPortfolioId: currentPortfolio?.id ?? "", dealId: deal.id, tab: location.tab };
    }
    const portfolio = location.businessPortfolioId ? maps.portfolios.get(location.businessPortfolioId) : undefined;
    const group = location.customerGroupId ? maps.customerGroups.get(location.customerGroupId) : portfolio ? maps.customerGroups.get(portfolio.customerGroupId) : undefined;
    const isUnclassifiedHistory = location.customerGroupId === "__unclassified__" && boot.deals.some((item) => !item.customerGroupId && !item.businessPortfolioId);
    if (portfolio && (!group || portfolio.customerGroupId !== group.id)) return { customerGroupId: "", businessPortfolioId: "", dealId: "", tab: "overview" as const };
    return { customerGroupId: group?.id ?? (isUnclassifiedHistory ? "__unclassified__" : ""), businessPortfolioId: portfolio?.id ?? "", dealId: "", tab: location.tab };
  }, [boot.deals, closureGapFilter, location, maps]);
  useEffect(() => {
    if (JSON.stringify(location) === JSON.stringify(validLocation)) return;
    setLocation(validLocation); replaceBusinessMapLocation(validLocation);
  }, [location, validLocation]);
  const navigate = (next: Partial<BusinessMapLocation>) => {
    const updated = { ...validLocation, ...next };
    setExpanded((current) => new Set([...current, ...(updated.customerGroupId ? [`group:${updated.customerGroupId}`] : []), ...(updated.businessPortfolioId ? [`portfolio:${updated.businessPortfolioId}`] : [])]));
    setLocation(updated); replaceBusinessMapLocation(updated);
  };
  const portfoliosByGroup = useMemo(() => {
    const result = new Map<string, BusinessPortfolio[]>();
    for (const portfolio of boot.businessPortfolios) result.set(portfolio.customerGroupId, [...(result.get(portfolio.customerGroupId) ?? []), portfolio]);
    return result;
  }, [boot.businessPortfolios]);
  const dealsByPortfolio = useMemo(() => {
    const result = new Map<string, TradeDeal[]>();
    for (const deal of visibleDeals) if (deal.businessPortfolioId) result.set(deal.businessPortfolioId, [...(result.get(deal.businessPortfolioId) ?? []), deal]);
    return result;
  }, [visibleDeals]);
  const unassignedDealsByGroup = useMemo(() => {
    const result = new Map<string, TradeDeal[]>();
    for (const deal of visibleDeals) if (!deal.businessPortfolioId) result.set(deal.customerGroupId ?? "__unclassified__", [...(result.get(deal.customerGroupId ?? "__unclassified__") ?? []), deal]);
    return result;
  }, [visibleDeals]);
  const toggle = (key: string) => setExpanded((current) => { const next = new Set(current); if (next.has(key)) next.delete(key); else next.add(key); return next; });
  const setClosureGapFilter = (enabled: boolean) => {
    const params = new URLSearchParams(window.location.search);
    if (enabled) params.set("filter", "closure-gaps"); else params.delete("filter");
    window.history.replaceState(window.history.state, "", `${window.location.pathname}?${params}${window.location.hash}`);
    setLocation((current) => ({ ...current }));
  };
  const groupRows = [
    ...boot.customerGroups,
    ...(unassignedDealsByGroup.has("__unclassified__") ? [{ id: "__unclassified__", name: "未归类历史业务" }] : []),
  ];
  const selectedDeal = validLocation.dealId ? maps.deals.get(validLocation.dealId) : undefined;
  const selectedPortfolio = validLocation.businessPortfolioId ? maps.portfolios.get(validLocation.businessPortfolioId) : undefined;
  useEffect(() => {
    onBusinessMapDealSelectedChange(Boolean(selectedDeal));
  }, [onBusinessMapDealSelectedChange, selectedDeal]);
  const selectedActions = useMemo(() => selectedDeal ? businessActionsForDeal(boot, selectedDeal) : [], [boot, selectedDeal]);
  const selectDetailTab = (tab: BusinessMapTab) => navigate({ tab });
  const runBusinessAction = async (action: BusinessAction) => {
    if (action.kind === "restore_contract" && action.contract) {
      const approved = await confirm({
        title: "确认恢复归档合同",
        message: `确定恢复合同“${action.contract.contractNumber}”以继续处理历史订单对账吗？`,
        impact: ["合同将重新进入有效台账。", "恢复不会改写既有修订、附件或订单证据。"],
        confirmLabel: "确认恢复",
      });
      if (!approved) return;
      try {
        await richerApi.activateLegalContract(action.contract.id);
        notify("合同已恢复，可继续建立对账周期", "success");
        onReload();
      } catch (cause) {
        notify(errorMessage(cause), "error");
      }
      return;
    }
    if (action.kind === "missing_main_document" && action.contract) {
      onOpen({ kind: "contractFile", contract: action.contract });
      return;
    }
    if (action.kind === "incomplete_contract" && action.contract) {
      onOpen({ kind: "contractRevision", contract: action.contract });
      return;
    }
    if (action.kind === "pending_contract_review" && action.contract) {
      const approved = await confirm({
        title: "确认完成合同录入",
        message: `确定合同“${action.contract.contractNumber}”已经核对完成吗？`,
        impact: ["完成后合同进入正式台账，系统会生成首个执行依据。", "主件和商业条款不完整时不会完成。"],
        confirmLabel: "确认完成录入",
      });
      if (!approved) return;
      try {
        await richerApi.activateLegalContract(action.contract.id);
        notify("合同录入已完成", "success");
        onReload();
      } catch (cause) {
        notify(errorMessage(cause), "error");
      }
      return;
    }
    if (action.kind === "missing_settlement") {
      onOpen({
        kind: "settlement",
        deal: action.deal,
        contract: action.contract,
        settlementDirection: action.direction === "purchase" ? "payable" : "receivable",
        settlementStartDate: action.periodStart,
        settlementEndDate: action.periodEnd,
      });
      return;
    }
    selectDetailTab("settlements");
  };
  const onDetailTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, tab: BusinessMapTab) => {
    const tabs = ["outcome", "contracts", "orders", "settlements", "documents"] as const;
    const current = tabs.indexOf(tab === "overview" || tab === "next" ? "outcome" : tab);
    const target = event.key === "Home" ? 0 : event.key === "End" ? tabs.length - 1 : event.key === "ArrowRight" ? (current + 1) % tabs.length : event.key === "ArrowLeft" ? (current - 1 + tabs.length) % tabs.length : -1;
    if (target < 0) return;
    event.preventDefault(); const next = tabs[target]!; selectDetailTab(next); document.getElementById(`richer-business-detail-tab-${next}`)?.focus();
  };
  const selectedGroupName = selectedDeal ? maps.customerGroups.get(selectedDeal.customerGroupId ?? "")?.name ?? selectedDeal.customerGroupName ?? "未归组" : "";
  const selectedPortfolioName = selectedDeal ? maps.portfolios.get(selectedDeal.businessPortfolioId ?? "")?.name ?? selectedDeal.businessPortfolioName ?? "未归业务组" : "";
  const detailTab = validLocation.tab === "overview" || validLocation.tab === "next" ? "outcome" : validLocation.tab;
  const detail = selectedDeal ? (
    <section className="richer-deal-workspace" aria-labelledby="richer-deal-workspace-title">
      <header className="richer-deal-workspace__header">
        <div className="richer-deal-workspace__breadcrumb">
          {isNarrow ? <TextAction onClick={() => navigate({ dealId: "", tab: "overview" })}>{selectedPortfolio ? "返回业务组" : "返回客户集团"}</TextAction> : null}
          <span>{selectedGroupName}</span><ChevronRight aria-hidden="true" size={14} /><span>{selectedPortfolioName}</span>
        </div>
        <div className="richer-deal-workspace__identity">
          <div><span className="richer-eyebrow">当前业务</span><h2 id="richer-deal-workspace-title">{selectedDeal.code}</h2><p>{selectedDeal.productName ?? selectedDeal.category}</p></div>
          <div className="richer-deal-workspace__meta"><Status tone={selectedDeal.status === "active" ? "positive" : "neutral"}>{selectedDeal.status === "active" ? "进行中" : selectedDeal.status === "draft" ? "草稿" : "已关闭"}</Status><span>负责人：{labelOfOwner(boot, selectedDeal.ownerAuthUserId)}</span></div>
        </div>
      </header>
      <div className="richer-map-tabs" role="tablist" aria-label="业务详情">
        {(["outcome", "contracts", "orders", "settlements", "documents"] as const).map((tab) => <button id={`richer-business-detail-tab-${tab}`} key={tab} role="tab" type="button" aria-controls={`richer-business-detail-panel-${tab}`} aria-selected={detailTab === tab} tabIndex={detailTab === tab ? 0 : -1} onClick={() => selectDetailTab(tab)} onKeyDown={(event) => onDetailTabKeyDown(event, tab)}>{({ overview: "结果", next: "下一步", outcome: "经营结果", contracts: "合同与价格", orders: "订单与费用", settlements: "对账", documents: "附件" })[tab]}</button>)}
      </div>
      {detailTab === "outcome" ? <div className="richer-deal-workspace__results"><VerifiedProfitReviewEntry key={selectedDeal.id} boot={boot} deal={selectedDeal} onSaved={() => { notify("费用核实已保存，实际业务利润已更新。", "success"); onReload(); }} /><PrimaryClosureNextAction deal={selectedDeal} boot={boot} onOpen={onOpen} onContracts={() => selectDetailTab("contracts")} nextAction={selectedActions[0]} onRun={(action) => void runBusinessAction(action)} />{selectedActions.length ? <details className="richer-analysis-detail-toggle"><summary>全部待核对事项 · {selectedActions.length} 项</summary><BusinessActionList actions={selectedActions} onRun={(action) => void runBusinessAction(action)} /></details> : null}</div> : null}
      <div className="richer-deal-workspace__body" id={`richer-business-detail-panel-${detailTab}`} role="tabpanel" aria-labelledby={`richer-business-detail-tab-${detailTab}`}><>
      {detailTab === "outcome" ? (() => { const rows = [...boot.reporting.portfolio, ...boot.reporting.fullCyclePortfolio].filter((row) => row.dealId === selectedDeal.id); return rows.length ? <div className="richer-business-outcomes">{rows.map((row) => <section key={`${"coverage" in row ? "full" : "current"}-${row.currency}-${row.quantityUnit}`}><div><span>{"coverage" in row ? "全周期预计" : "已登记订单预计"} · {row.currency}</span><Status tone={row.health === "healthy" ? "positive" : row.health === "thin" ? "warning" : row.health === "loss" ? "critical" : "neutral"}>{row.health === "healthy" ? "健康" : row.health === "thin" ? "薄利" : row.health === "loss" ? "亏损" : "待补数据"}</Status></div><dl><div><dt>销售额</dt><dd>{formatAmount(row.revenueAmount, row.currency)}</dd></div><div><dt>预计业务利润</dt><dd>{row.contributionMarginAmount === null ? "待补齐证据" : formatAmount(row.contributionMarginAmount, row.currency)}</dd></div><div><dt>毛利率</dt><dd>{row.marginRate ? formatPercent(row.marginRate) : "—"}</dd></div></dl><dl><div><dt>采购成本</dt><dd>{formatAmount(row.purchaseCostAmount, row.currency)}</dd></div><div><dt>其他成本</dt><dd>{formatAmount(row.directCostAmount, row.currency)}</dd></div><div><dt>{"quantity" in row ? "已执行数量" : "采销数量"}</dt><dd>{"quantity" in row ? `${formatQuantity(row.quantity)} ${row.quantityUnit}` : `${formatQuantity(row.purchaseQuantity)} / ${formatQuantity(row.saleQuantity)} ${row.quantityUnit}`}</dd></div>{"freightCostAmount" in row ? <div><dt>订单运费</dt><dd>{formatAmount(row.freightCostAmount, row.currency)}</dd></div> : null}</dl><p className="richer-ledger-description">{row.health === "loss" ? "当前口径为亏损：优先核对采销价格、采购成本和费用。" : row.health === "thin" ? "当前口径为薄利：关注费用增加及价格变动对利润的影响。" : row.health === "healthy" ? "当前口径毛利率达到健康阈值；仍需核对实际费用与收付凭证。" : "证据不全，暂不能判断盈利情况。"}</p>{"coverage" in row ? <div className="richer-ledger-description"><strong>{row.coverage === "complete" ? "全周期覆盖完整" : "全周期覆盖不完整"}</strong><ul>{[...row.notes, ...row.warnings].map((note, index) => <li key={index}>{note}</li>)}</ul></div> : null}<BusinessCashOccupationCell cash={row.cashOccupation} scopeLabel="预计现金占用" />{row.cashOccupation.warnings.length ? <details><summary>现金测算依据与缺口</summary><ul>{row.cashOccupation.warnings.map((warning, index) => <li key={index}>{warning}</li>)}</ul></details> : null}</section>)}</div> : <EmptyState title="暂无经营结果" message="登记订单后显示当前进度；完成采销合同和执行依据后可查看全周期预计。" />; })() : null}
      {detailTab === "contracts" ? <ContractsView boot={boot} deal={selectedDeal} viewMode={contractViewMode} onViewModeChange={onContractViewModeChange} onNavigateToBusinessDeal={(deal, tab) => navigate({ customerGroupId: deal.customerGroupId ?? "", businessPortfolioId: deal.businessPortfolioId ?? "", dealId: deal.id, tab })} onNavigateToGlobalLedger={() => onNavigateToGlobalLedger("contracts")} onOpen={onOpen} onReload={onReload} /> : null}
      {detailTab === "orders" ? <BusinessDealOrders key={selectedDeal.id} boot={boot} deal={selectedDeal} onOpen={onOpen} onReload={onReload} /> : null}
      {detailTab === "settlements" ? <BusinessDealSettlements key={selectedDeal.id} boot={boot} deal={selectedDeal} onOpen={onOpen} onReload={onReload} /> : null}
      {detailTab === "documents" ? <BusinessDealDocuments key={selectedDeal.id} boot={boot} deal={selectedDeal} onOpen={onOpen} onReload={onReload} /> : null}</></div>
    </section>
  ) : <BusinessScopeOverview boot={boot} deals={visibleDeals.filter((deal) => selectedPortfolio ? deal.businessPortfolioId === selectedPortfolio.id : validLocation.customerGroupId ? (deal.customerGroupId ?? "__unclassified__") === validLocation.customerGroupId : true)} title={selectedPortfolio?.name ?? groupRows.find((group) => group.id === validLocation.customerGroupId)?.name ?? "全部业务概览"} portfolio={selectedPortfolio} customerGroup={maps.customerGroups.get(validLocation.customerGroupId)} onOpen={onOpen} onSelect={(deal) => navigate({ customerGroupId: deal.customerGroupId ?? "__unclassified__", businessPortfolioId: deal.businessPortfolioId ?? "", dealId: deal.id, tab: "outcome" })} />;
  const mapHint = "选择集团、业务组或具体业务，查看明细、经营分析与待核对事项。";
  const mapActions = <div className="richer-map-toolbar"><TextAction onClick={onSwitchToLedger}>跨业务经营汇总</TextAction><CheckboxField label="只看合同未就绪" checked={closureGapFilter} onCheckedChange={setClosureGapFilter} /></div>;
  const mobileDealRows = (deals: TradeDeal[], customerGroupId: string, businessPortfolioId: string) => deals.length ? <div className="richer-map-node__children" aria-label="业务列表">{deals.map((deal) => <div className="richer-map-node__row" key={deal.id}><TextAction onClick={() => navigate({ customerGroupId, businessPortfolioId, dealId: deal.id, tab: "overview" })}>{deal.code} · {deal.productName ?? deal.category}</TextAction><ContractClosureSummary status={deal.contractClosureStatus} compact /><Status tone={maps.healthByDeal.get(deal.id) === "loss" ? "critical" : maps.healthByDeal.get(deal.id) === "thin" ? "warning" : maps.healthByDeal.get(deal.id) === "healthy" ? "positive" : "neutral"}>{maps.healthByDeal.get(deal.id) === "loss" ? "亏损" : maps.healthByDeal.get(deal.id) === "thin" ? "薄利" : maps.healthByDeal.get(deal.id) === "healthy" ? "健康" : "待分析"}</Status></div>)}</div> : <EmptyState title={closureGapFilter ? "没有需要补合同的业务" : "暂无具体业务"} message={closureGapFilter ? "当前范围内没有缺采购、缺销售或采销关系尚不可执行的业务。" : "新建具体业务后显示在这里。"} />;
  const desktopTree = <aside className="richer-business-tree" aria-label="业务地图树导航">
    <header className="richer-business-tree__header"><div><h2>业务地图</h2><span>客户集团 → 业务组 → 具体业务</span></div></header>
    <div className="richer-business-tree__tools"><TextAction onClick={() => navigate({ customerGroupId: "", businessPortfolioId: "", dealId: "", tab: "overview" })}>全部业务概览</TextAction><TextAction onClick={onSwitchToLedger}>经营汇总</TextAction><TextAction onClick={onReload}>刷新</TextAction></div>
    <CheckboxField label="只看合同未就绪" checked={closureGapFilter} onCheckedChange={setClosureGapFilter} />
    {closureGapFilter ? <p className="richer-guidance">筛选缺采销合同、执行依据、有效价格或采销关系的进行中业务。</p> : null}
    <div className="richer-business-map">
      {groupRows.map((group) => {
        const portfolios = portfoliosByGroup.get(group.id) ?? [];
        const unassigned = unassignedDealsByGroup.get(group.id) ?? [];
        const isGroupOpen = expanded.has(`group:${group.id}`);
        const renderDeal = (deal: TradeDeal) => {
          const cue = contractClosureCue(deal.contractClosureStatus);
          return <div className="richer-map-node__row" data-current={deal.id === selectedDeal?.id ? true : undefined} key={deal.id}><span className="richer-map-leaf" aria-hidden="true" /><TextAction aria-current={deal.id === selectedDeal?.id ? "page" : undefined} onClick={() => navigate({ customerGroupId: group.id, businessPortfolioId: deal.businessPortfolioId ?? "", dealId: deal.id, tab: "outcome" })}>{deal.code} · {deal.productName ?? deal.category}</TextAction><Status tone={cue.tone}>{cue.label}</Status></div>;
        };
        return <section className="richer-map-node" key={group.id}>
          <div className="richer-map-node__row" data-current={validLocation.customerGroupId === group.id && !selectedPortfolio && !selectedDeal ? true : undefined}>
            <button aria-expanded={isGroupOpen} aria-label={`${group.name} ${isGroupOpen ? "收起" : "展开"}`} className="richer-map-expander" onClick={() => toggle(`group:${group.id}`)} type="button">{isGroupOpen ? <ChevronDown size={16} /> : <ChevronRight size={16} />}</button>
            <TextAction onClick={() => navigate({ customerGroupId: group.id, businessPortfolioId: "", dealId: "" })}>{group.name}</TextAction><span>{portfolios.reduce((total, portfolio) => total + (dealsByPortfolio.get(portfolio.id)?.length ?? 0), 0) + unassigned.length} 笔</span>
            {boot.capabilities.createBusinessPortfolios && maps.customerGroups.has(group.id) ? <ContextAddButton label={`在“${group.name}”下新建业务组`} onClick={() => onOpen({ kind: "businessPortfolio", customerGroup: maps.customerGroups.get(group.id) })} /> : null}
          </div>
          {isGroupOpen ? <div className="richer-map-node__children">{portfolios.map((portfolio) => {
            const deals = dealsByPortfolio.get(portfolio.id) ?? [];
            const isOpen = expanded.has(`portfolio:${portfolio.id}`);
            return <section className="richer-map-node" key={portfolio.id}><div className="richer-map-node__row" data-current={selectedPortfolio?.id === portfolio.id && !selectedDeal ? true : undefined}>
              <button aria-expanded={isOpen} aria-label={`${portfolio.name} ${isOpen ? "收起" : "展开"}`} className="richer-map-expander" onClick={() => toggle(`portfolio:${portfolio.id}`)} type="button">{isOpen ? <ChevronDown size={16} /> : <ChevronRight size={16} />}</button>
              <TextAction onClick={() => navigate({ customerGroupId: group.id, businessPortfolioId: portfolio.id, dealId: "" })}>{portfolio.name}</TextAction><span>{deals.length} 笔</span>
              {boot.capabilities.createDeals && portfolio.status === "active" ? <ContextAddButton label={`在“${portfolio.name}”下新建具体业务`} onClick={() => onOpen({ kind: "deal", businessPortfolio: portfolio })} /> : null}
            </div>{isOpen ? <div className="richer-map-node__children">{deals.map(renderDeal)}</div> : null}</section>;
          })}{unassigned.length ? <section className="richer-map-node"><strong>未归业务组</strong><div className="richer-map-node__children">{unassigned.map(renderDeal)}</div></section> : null}</div> : null}
        </section>;
      })}
      {!groupRows.length ? <EmptyState title="暂无业务地图" message="在资料中心新增客户集团后，在集团下建立业务组。" /> : null}
    </div>
  </aside>;
  if (isNarrow) {
    if (selectedDeal) return <Stack>{detail}{confirmDialog}</Stack>;
    if (selectedPortfolio) {
      return <Stack><div className="richer-map-breadcrumb"><TextAction onClick={() => navigate({ businessPortfolioId: "", dealId: "" })}>返回业务组列表</TextAction></div>{detail}{confirmDialog}</Stack>;
    }
    if (validLocation.customerGroupId) {
      const group = groupRows.find((item) => item.id === validLocation.customerGroupId);
      const portfolios = portfoliosByGroup.get(validLocation.customerGroupId) ?? [];
      const unassigned = unassignedDealsByGroup.get(validLocation.customerGroupId) ?? [];
      return <Stack><Panel title="业务地图" titleHint={mapHint} actions={mapActions}><div className="richer-map-breadcrumb"><TextAction onClick={() => navigate({ customerGroupId: "", businessPortfolioId: "", dealId: "" })}>返回客户集团列表</TextAction><span> / {group?.name ?? "未归类历史业务"}</span>{group && boot.capabilities.createBusinessPortfolios && maps.customerGroups.has(group.id) ? <ContextAddButton label={`在“${group.name}”下新建业务组`} onClick={() => onOpen({ kind: "businessPortfolio", customerGroup: maps.customerGroups.get(group.id) })} /> : null}</div><div className="richer-business-map" aria-label="业务组列表">{portfolios.map((portfolio) => <section className="richer-map-node" key={portfolio.id}><div className="richer-map-node__row"><TextAction onClick={() => navigate({ customerGroupId: validLocation.customerGroupId, businessPortfolioId: portfolio.id, dealId: "" })}>{portfolio.name}</TextAction><span>{(dealsByPortfolio.get(portfolio.id) ?? []).length} 笔 · {portfolio.status === "active" ? "进行中" : "已归档"}</span>{boot.capabilities.manageBusinessPortfolios ? <TextAction onClick={() => onOpen({ kind: "businessPortfolioEdit", businessPortfolio: portfolio })}>编辑业务组</TextAction> : null}{boot.capabilities.createDeals && portfolio.status === "active" ? <ContextAddButton label={`在“${portfolio.name}”下新建具体业务`} onClick={() => onOpen({ kind: "deal", businessPortfolio: portfolio })} /> : null}</div></section>)}{unassigned.length ? <section className="richer-map-node"><div className="richer-map-node__row"><strong>未归业务组</strong><span>{unassigned.length} 笔历史业务</span></div>{mobileDealRows(unassigned, validLocation.customerGroupId, "")}</section> : null}</div></Panel>{detail}{confirmDialog}</Stack>;
    }
    return <Stack><Panel title="业务地图" titleHint={mapHint} actions={mapActions}><div className="richer-business-map" aria-label="客户集团列表">{groupRows.map((group) => { const portfolios = portfoliosByGroup.get(group.id) ?? []; const unassigned = unassignedDealsByGroup.get(group.id) ?? []; return <section className="richer-map-node" key={group.id}><div className="richer-map-node__row"><TextAction onClick={() => navigate({ customerGroupId: group.id, businessPortfolioId: "", dealId: "" })}>{group.name}</TextAction><span>{portfolios.reduce((total, portfolio) => total + (dealsByPortfolio.get(portfolio.id)?.length ?? 0), 0) + unassigned.length} 笔可见业务</span>{boot.capabilities.createBusinessPortfolios && maps.customerGroups.has(group.id) ? <ContextAddButton label={`在“${group.name}”下新建业务组`} onClick={() => onOpen({ kind: "businessPortfolio", customerGroup: maps.customerGroups.get(group.id) })} /> : null}</div></section>; })}</div></Panel>{detail}{confirmDialog}</Stack>;
  }
  return <div className="richer-business-map-workspace">{desktopTree}<div className="richer-business-map-workspace__detail">{detail}</div>{confirmDialog}</div>;
}


function MasterRowActions({ deleting, onEdit, onDelete }: { deleting: boolean; onEdit: () => void; onDelete: () => void }) {
  return <div className="richer-master-row-actions"><TextAction disabled={deleting} onClick={onEdit}>编辑</TextAction><TextAction danger disabled={deleting} icon={<Trash2 size={14} />} onClick={onDelete}>{deleting ? "正在删除…" : "删除"}</TextAction></div>;
}
function OwnEntitiesTable({ boot, rows, onOpen, onDelete, deletingId }: { boot: Bootstrap; rows: OwnEntity[]; onOpen: (selection: Selection) => void; onDelete: (row: OwnEntity) => void; deletingId: string }) {
  if (!rows.length) return <EmptyState title="暂无自有主体" message="新增参与采销或结算的我方公司。" />;
  return <Table label="自有主体"><thead><tr><th>主体名称</th><th>简称</th><th>税号</th><th>状态</th><th>操作</th></tr></thead><tbody>{rows.map((row) => <tr key={row.id}><td><strong>{row.name}</strong></td><td>{row.shortName || "—"}</td><td>{row.taxId || "—"}</td><td><Status tone={row.status === "active" ? "positive" : "neutral"}>{row.status === "active" ? "启用" : "停用"}</Status></td><td>{boot.capabilities.manageMasterData ? <MasterRowActions deleting={deletingId === row.id} onEdit={() => onOpen({ kind: "ownEntityEdit", ownEntity: row })} onDelete={() => onDelete(row)} /> : <span className="richer-cell-muted">只读</span>}</td></tr>)}</tbody></Table>;
}
function CustomerGroupsTable({ boot, rows, onOpen, onDelete, deletingId }: { boot: Bootstrap; rows: CustomerGroup[]; onOpen: (selection: Selection) => void; onDelete: (row: CustomerGroup) => void; deletingId: string }) {
  if (!rows.length) return <EmptyState title="暂无客户集团" message="先新增集团，再归入客户往来单位。" />;
  return <Table label="客户集团"><thead><tr><th>集团名称</th><th>往来单位</th><th>进行中业务</th><th>状态</th><th>操作</th></tr></thead><tbody>{rows.map((row) => <tr key={row.id}><td><strong>{row.name}</strong></td><td>{boot.parties.filter((party) => party.customerGroupId === row.id).length} 个</td><td>{boot.deals.filter((deal) => deal.customerGroupId === row.id && deal.status === "active").length} 笔</td><td><Status tone={row.status === "active" ? "positive" : "neutral"}>{row.status === "active" ? "启用" : "停用"}</Status></td><td>{boot.capabilities.manageMasterData ? <MasterRowActions deleting={deletingId === row.id} onEdit={() => onOpen({ kind: "customerGroupEdit", customerGroup: row })} onDelete={() => onDelete(row)} /> : <span className="richer-cell-muted">只读</span>}</td></tr>)}</tbody></Table>;
}
function PartiesTable({ boot, rows, onOpen, onDelete, deletingId }: { boot: Bootstrap; rows: Party[]; onOpen: (selection: Selection) => void; onDelete: (row: Party) => void; deletingId: string }) {
  if (!rows.length) return <EmptyState title="暂无往来单位" message="新增客户、供应商或物流商。" />;
  return <Table label="往来单位"><thead><tr><th>名称 / 税号</th><th>角色</th><th>客户集团</th><th>联系人</th><th>状态</th><th>操作</th></tr></thead><tbody>{rows.map((row) => <tr key={row.id}><td><strong>{row.name}</strong><br/><span className="richer-cell-muted">{row.taxId || "未填写税号"}</span></td><td>{row.roles.map((role) => PARTY_ROLE_LABELS[role]).join("、")}</td><td>{row.roles.includes("customer") ? row.customerGroupName || "未归组" : "—"}</td><td>{row.contactName || "—"}</td><td><Status tone={row.status === "active" ? "positive" : "neutral"}>{row.status === "active" ? "启用" : "停用"}</Status></td><td>{boot.capabilities.manageMasterData ? <MasterRowActions deleting={deletingId === row.id} onEdit={() => onOpen({ kind: "partyEdit", party: row })} onDelete={() => onDelete(row)} /> : <span className="richer-cell-muted">只读</span>}</td></tr>)}</tbody></Table>;
}
function CategoriesTable({ boot, rows, onOpen, onDelete, deletingId }: { boot: Bootstrap; rows: Category[]; onOpen: (selection: Selection) => void; onDelete: (row: Category) => void; deletingId: string }) {
  if (!rows.length) return <EmptyState title="暂无品类" message="先新增品类，再新增产品。" />;
  return <Table label="品类"><thead><tr><th>品类名称</th><th>产品数量</th><th>业务数量</th><th>状态</th><th>操作</th></tr></thead><tbody>{rows.map((row) => <tr key={row.id}><td><strong>{row.name}</strong></td><td>{boot.products.filter((product) => product.categoryId === row.id).length}</td><td>{boot.deals.filter((deal) => deal.category === row.name).length}</td><td><Status tone={row.status === "active" ? "positive" : "neutral"}>{row.status === "active" ? "启用" : "停用"}</Status></td><td>{boot.capabilities.manageMasterData ? <MasterRowActions deleting={deletingId === row.id} onEdit={() => onOpen({ kind: "categoryEdit", category: row })} onDelete={() => onDelete(row)} /> : <span className="richer-cell-muted">只读</span>}</td></tr>)}</tbody></Table>;
}
function ProductsTable({ boot, rows, onOpen, onDelete, deletingId }: { boot: Bootstrap; rows: Product[]; onOpen: (selection: Selection) => void; onDelete: (row: Product) => void; deletingId: string }) {
  if (!rows.length) return <EmptyState title="暂无产品信息" message="新增产品并关联品类。" />;
  return <Table label="产品信息"><thead><tr><th>产品编码</th><th>品名</th><th>品类</th><th>规格</th><th>状态</th><th>操作</th></tr></thead><tbody>{rows.map((row) => <tr key={row.id}><td><strong>{row.code}</strong></td><td>{row.name}</td><td>{boot.categories.find((category) => category.id === row.categoryId)?.name ?? "—"}</td><td>{row.specification || "—"}</td><td><Status tone={row.status === "active" ? "positive" : "neutral"}>{row.status === "active" ? "启用" : "停用"}</Status></td><td>{boot.capabilities.manageMasterData ? <MasterRowActions deleting={deletingId === row.id} onEdit={() => onOpen({ kind: "productEdit", product: row })} onDelete={() => onDelete(row)} /> : <span className="richer-cell-muted">只读</span>}</td></tr>)}</tbody></Table>;
}

function SettingsView({ boot, onReload }: { boot: Bootstrap; onReload: () => void }) {
  const canManageApiSettings = boot.capabilities.manageApiSettings;
  const [status, setStatus] = useState<ApiSettingsStatus | null>(null);
  const [baseUrl, setBaseUrl] = useState("https://dashscope.aliyuncs.com/compatible-mode/v1");
  const [model, setModel] = useState("qwen3.8-max");
  const [apiKey, setApiKey] = useState("");
  const [timeoutMs, setTimeoutMs] = useState(45_000);
  const [loading, setLoading] = useState(canManageApiSettings);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [rebuildingReporting, setRebuildingReporting] = useState(false);
  const [error, setError] = useState("");

  const loadSettings = useCallback(async () => {
    if (!canManageApiSettings) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError("");
    try {
      const next = await richerApi.apiSettings();
      setStatus(next);
      setBaseUrl(next.baseUrl);
      setModel(next.model);
      setTimeoutMs(next.timeoutMs);
      setApiKey("");
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setLoading(false);
    }
  }, [canManageApiSettings]);

  useEffect(() => { void loadSettings(); }, [loadSettings]);

  const payload = () => ({ enabled: true, apiKey, baseUrl, model, timeoutMs });
  const testConnection = async () => {
    setTesting(true);
    setError("");
    try {
      const result = await richerApi.testQwenSettings(payload());
      notify(`${result.model} 连接测试通过`, "success");
    } catch (cause) {
      setError(errorMessage(cause));
      notify(errorMessage(cause), "error");
    } finally {
      setTesting(false);
    }
  };
  const save = async () => {
    setSaving(true);
    setError("");
    try {
      const next = await richerApi.updateQwenSettings(payload());
      setStatus(next);
      setApiKey("");
      notify("千问 API 配置已保存并启用", "success");
      onReload();
    } catch (cause) {
      setError(errorMessage(cause));
      notify(errorMessage(cause), "error");
    } finally {
      setSaving(false);
    }
  };
  const rebuildReporting = async () => {
    setRebuildingReporting(true);
    try {
      await richerApi.rebuildReporting();
      notify("经营分析数据已重新生成", "success");
      onReload();
    } catch (cause) {
      notify(errorMessage(cause), "error");
    } finally {
      setRebuildingReporting(false);
    }
  };

  const reportingMaintenance = boot.capabilities.rebuildReporting ? <Panel title="经营分析数据维护" titleHint="经营分析数据没有及时更新时使用；重新生成经营看板和经营汇总所需的数据，不会新建业务记录。"><Button disabled={rebuildingReporting} icon={<RefreshCw aria-hidden="true" size={15} />} onClick={() => void rebuildReporting()}>{rebuildingReporting ? "正在重新生成…" : "重新生成经营分析数据"}</Button></Panel> : null;

  if (!canManageApiSettings) return reportingMaintenance;
  if (loading) return <LoadingState message="正在读取 Richer 系统设置…" />;
  if (!status) return <ErrorState title="系统设置未能加载" message={error || "Richer API 设置暂不可用"} action={<Button onClick={() => void loadSettings()}>重新加载</Button>} />;

  const settingState = status.enabled ? "已配置" : status.configured ? "已停用" : "未配置";
  const settingTone = status.enabled ? "positive" : "warning";
  return (
    <div className="richer-settings-layout">
      <aside aria-label="系统设置分类" className="richer-settings-categories" role="tablist" aria-orientation="vertical">
        <button aria-controls="richer-settings-ai-panel" aria-selected="true" className="is-active" id="richer-settings-ai-tab" role="tab" type="button">
          <Sparkles aria-hidden="true" size={17} />
          <span>AI 与文档</span>
        </button>
        <button aria-disabled="true" disabled role="tab" type="button">
          <SlidersHorizontal aria-hidden="true" size={17} />
          <span>运行参数</span>
          <Status>待启用</Status>
        </button>
      </aside>
      <div className="richer-settings-detail">
      <Panel title="Qwen（千问）合同识别" titleHint="使用 Qwen 视觉模型识别合同和订单文件">
        <div aria-labelledby="richer-settings-ai-tab" id="richer-settings-ai-panel" role="tabpanel">
          <div className="richer-settings-readiness">
            <div className="richer-settings-readiness__headline">
              <Status tone={settingTone}>{settingState}</Status>
              <strong>{status.enabled ? "合同识别可用" : "合同识别当前不可用"}</strong>
            </div>
            <div className="richer-settings-dependencies" aria-label="合同识别依赖能力">
              <span>视觉输入 <strong className={boot.capabilities.contractVisionInput ? "is-ready" : "is-pending"}>{boot.capabilities.contractVisionInput ? "可用" : "不可用"}</strong></span>
              <span aria-hidden="true">/</span>
              <span>结构化识别 <strong className={status.enabled ? "is-ready" : "is-pending"}>{status.enabled ? "可用" : "待配置"}</strong></span>
            </div>
          </div>
          <div className="richer-settings-form">
            <div className="richer-settings-form__intro">
              <strong>配置</strong>
              <span>使用千问兼容 API；保存后立即生效。</span>
            </div>
            <Field label="API 地址" required value={baseUrl} onChange={setBaseUrl} placeholder="https://dashscope.aliyuncs.com/compatible-mode/v1" autoComplete="url" />
            <SelectField ariaLabel="Qwen 模型" label="Qwen 模型" required options={status.models.map((option) => ({ value: option.id, label: `${option.family} · ${option.label}` }))} value={model} onChange={setModel} sortOptions={false} wrapOptionLabels />
            <div className="richer-settings-secret">
              <Field label="API Key" required={!status.configured} type="password" value={apiKey} onChange={setApiKey} placeholder={status.configured ? "留空以保留当前密钥" : "输入千问 API Key"} autoComplete="new-password" maxLength={500} />
              <span>密钥不回显；{status.configured ? "留空保留当前密钥" : "尚未保存密钥"}</span>
            </div>
            <div className="richer-settings-security">
              <LockKeyhole aria-hidden="true" size={17} />
              <span>仅管理员可修改；服务端加密保存。</span>
            </div>
            {status.source === "environment" ? <p className="richer-settings-source-note">环境配置生效中；保存后改用加密配置。</p> : null}
            {status.updatedAt ? <p className="richer-settings-source-note">最近更新：{formatBusinessDate(status.updatedAt)}</p> : null}
            {error ? <ErrorState message={error} /> : null}
            <div className="richer-settings-actions">
              <Button disabled={saving || testing} onClick={() => void testConnection()}>{testing ? "正在测试…" : "测试连接"}</Button>
              <Button disabled={saving || testing} variant="primary" onClick={() => void save()}>{saving ? "正在保存…" : "保存配置"}</Button>
            </div>
          </div>
        </div>
      </Panel>
      {reportingMaintenance}
      </div>
    </div>
  );
}

function AccessView({ boot }: { boot: Bootstrap }) {
  const actionLabels: Record<string, string> = {
    "trade_deal.created": "创建业务",
    "trade_deal.updated": "更新业务",
    "trade_deal.archived": "归档业务",
    "trade_deal.deleted": "删除业务",
    "trade_deal.terms_versioned": "新增条款版本",
    "execution.posted": "登记订单",
    "execution_basis.created": "创建执行依据",
    "execution_basis.updated": "更新执行依据",
    "execution_basis.completed": "完成执行依据",
    "price_interval.created": "新增报价区间",
    "freight.allocated": "分摊运费",
    "other_cost.created": "新增其他成本",
    "other_cost.reconciled": "核对其他成本",
    "contract_link.created": "关联采销合同",
    "contract_link.deleted": "解除采销合同关联",
    "contract_amount_item.created": "新增合同附加金额",
    "settlement_period.created": "创建结算周期",
    "settlement_period.review_started": "提交结算核对",
    "settlement.confirmed": "确认结算",
    "settlement.reopened": "重开结算",
    "settlement.adjustment_added": "新增结算调整",
    "document.created": "上传资料",
    "document.versioned": "更新资料版本",
    "party.created": "创建往来单位",
    "party.updated": "更新往来单位",
    "party.deleted": "删除往来单位",
    "customer_group.created": "创建客户集团",
    "customer_group.updated": "更新客户集团",
    "customer_group.deleted": "删除客户集团",
    "business_portfolio.created": "创建业务组",
    "business_portfolio.updated": "更新业务组",
    "business_portfolio.deleted": "删除业务组",
    "customer_title.created": "创建客户抬头",
    "customer_title.updated": "更新客户抬头",
    "customer_title.deleted": "删除客户抬头",
    "own_entity.created": "创建自有主体",
    "own_entity.updated": "更新自有主体",
    "own_entity.deleted": "删除自有主体",
    "category.created": "创建品类",
    "category.updated": "更新品类",
    "category.deleted": "删除品类",
    "product.created": "创建产品",
    "product.updated": "更新产品",
    "product.deleted": "删除品名",
    "legal_contract.created": "创建合同草稿",
    "legal_contract.revised": "新增合同修订",
    "legal_contract.activated": "启用合同",
    "legal_contract.terminated": "终止合同",
    "legal_contract.termination_scheduled": "登记合同终止",
    "legal_contract.rescission_scheduled": "登记合同解约",
    "legal_contract.deactivated": "停用合同",
    "legal_contract.reactivated": "重新启用合同",
    "legal_contract.draft_updated": "更新合同草稿",
    "legal_contract.deleted": "删除合同",
    "reporting.rebuilt": "重建经营报表",
    "verified_profit.declared": "申报已核验利润",
    "api_settings.updated": "更新 API 设置",
  };
  const targetLabels: Record<string, string> = {
    trade_deal: "业务",
    execution: "订单记录",
    freight_order: "运费单",
    settlement_period: "结算周期",
    legal_contract: "采购或销售合同",
    contract_link: "采销合同关联",
    execution_basis: "执行依据",
    price_interval: "报价区间",
    other_cost: "其他成本",
    contract_amount_item: "合同附加金额",
    document: "业务资料",
    party: "往来单位",
    customer_title: "客户抬头",
    own_entity: "自有主体",
    category: "品类",
    product: "产品",
    business_portfolio: "业务组",
    customer_group: "客户集团",
    reporting_projection: "经营报表投影",
    system_setting: "系统设置",
    richer_profile: "Richer 用户资料",
  };
  const reasonLabel = (reason: string) =>
    reason === "Richer business operation"
      ? "业务操作"
      : reason || "系统记录";
  return (
    <Stack>
      <Panel
        title="权限与治理"
        titleHint="账号角色与状态在 PassAuth 管理。"
      >
        <div className="richer-profile">
          <span>账号</span>
          <strong>{boot.actor.displayName}</strong>
          <span>角色</span>
          <strong>{labelOfRole(boot.actor.role)}</strong>
          <span>数据范围</span>
          <strong>
            {boot.reporting.scope === "owner" ? "仅本人业务" : "全局业务"}
          </strong>
        </div>
        <Button onClick={() => window.location.assign("/trada/account-center")}>
          管理账号角色
        </Button>
      </Panel>
      <Panel
        title="审计记录"
        titleHint="仅记录操作人、时间、动作和对象。"
      >
        <Table label="审计记录">
          <thead>
            <tr>
              <th>时间</th>
              <th>操作者</th>
              <th>动作</th>
              <th>对象类型</th>
              <th>对象标识</th>
              <th>原因</th>
            </tr>
          </thead>
          <tbody>
            {boot.audit.length === 0 ? (
              <TableEmptyState
                colSpan={6}
                title="暂无审计记录"
                message="完成业务操作后显示。"
              />
            ) : boot.audit.map((row) => (
              <tr key={row.id}>
                <td>{row.createdAt}</td>
                <td>{labelOfOwner(boot, row.actorAuthUserId)}</td>
                <td>{actionLabels[row.action] ?? row.action}</td>
                <td>{targetLabels[row.targetType] ?? row.targetType}</td>
                <td>
                  <div>{labelOfAuditTarget(boot, row.targetType, row.targetId)}</div>
                  <details>
                    <summary>记录标识</summary>
                    <code>{row.targetId}</code>
                  </details>
                </td>
                <td>{reasonLabel(row.reason)}</td>
              </tr>
            ))}
          </tbody>
        </Table>
      </Panel>
    </Stack>
  );
}

function ExecutionTable({
  rows,
  deals,
  legalContracts,
  boot,
  onNavigateToBusinessDeal,
}: {
  rows: Execution[];
  deals: TradeDeal[];
  legalContracts: LegalContract[];
  boot?: Bootstrap;
  onNavigateToBusinessDeal?: (deal: TradeDeal, tab: BusinessMapTab) => void;
}) {
  const contractRevisionLabel = (row: Execution) => {
    if (row.purchaseContractRevisionId && row.saleContractRevisionId) {
      const purchaseRevision = legalContracts
        .find((contract) => contract.id === row.purchaseContractId)
        ?.revisions.find((revision) => revision.id === row.purchaseContractRevisionId)?.revisionNumber;
      const saleRevision = legalContracts
        .find((contract) => contract.id === row.saleContractId)
        ?.revisions.find((revision) => revision.id === row.saleContractRevisionId)?.revisionNumber;
      return `采购合同 v${purchaseRevision ?? '—'} / 销售合同 v${saleRevision ?? '—'}`;
    }
    return row.termsVersion == null ? '历史条款未记录' : `历史条款 v${row.termsVersion}`;
  };

  return rows.length ? (
    <Table label="订单记录">
      <thead>
        <tr>
          <th>执行日期</th>
          <th>业务</th>
          <th>执行依据</th>
          <th>数量</th>
          <th>快照预估毛利</th>
          <th>快照版本</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <tr key={row.id}>
            <td>{formatBusinessDate(row.executionDate)}</td>
            <td>{(() => { const deal = deals.find((item) => item.id === row.dealId); return deal && boot ? <>{dealBusinessPath(boot, deal)}<br />{onNavigateToBusinessDeal ? <TextAction onClick={() => onNavigateToBusinessDeal(deal, "orders")}>进入业务</TextAction> : null}</> : labelOfDeal(deals, row.dealId); })()}</td>
            <td>{contractRevisionLabel(row)}</td>
            <td>{formatQuantity(row.quantity)}</td>
            <td>{formatAmount(row.profitSnapshot.contributionMarginAmount, deals.find((deal) => deal.id === row.dealId)?.currency)}</td>
            <td>v{row.profitSnapshot.revision}</td>
          </tr>
        ))}
      </tbody>
    </Table>
  ) : (
    <EmptyState
      title="暂无订单记录"
      message="登记订单后显示明细。"
    />
  );
}
function DealsView({
  boot,
  ledgerView,
  contractViewMode,
  onLedgerViewChange,
  onContractViewModeChange,
  onNavigate,
  onNavigateToGlobalLedger,
  onBusinessMapDealSelectedChange,
  onOpen,
  onReload,
}: {
  boot: Bootstrap;
  ledgerView: BusinessLedgerView;
  contractViewMode: ContractViewMode;
  onLedgerViewChange: (view: BusinessLedgerView) => void;
  onContractViewModeChange: (view: ContractViewMode) => void;
  onNavigate: (view: View) => void;
  onNavigateToGlobalLedger: (tab: GlobalLedgerTab) => void;
  onBusinessMapDealSelectedChange: (selected: boolean) => void;
  onOpen: (selection: Selection) => void;
  onReload: () => void;
}) {
  const [layout, setLayout] = useState(() => new URLSearchParams(window.location.search).get("layout") === "ledger" ? "ledger" : "tree");
  const useBusinessMap = boot.businessPortfoliosSupported && layout === "tree";
  useEffect(() => {
    if (!useBusinessMap) onBusinessMapDealSelectedChange(false);
  }, [onBusinessMapDealSelectedChange, useBusinessMap]);
  if (useBusinessMap) return <BusinessMapView boot={boot} contractViewMode={contractViewMode} onContractViewModeChange={onContractViewModeChange} onOpen={onOpen} onNavigate={onNavigate} onNavigateToGlobalLedger={onNavigateToGlobalLedger} onBusinessMapDealSelectedChange={onBusinessMapDealSelectedChange} onReload={onReload} onSwitchToLedger={() => { const params = new URLSearchParams(window.location.search); params.set("layout", "ledger"); window.history.replaceState(window.history.state, "", `${window.location.pathname}?${params}${window.location.hash}`); setLayout("ledger"); }} />;
  return <BusinessLedgerLayout boot={boot} ledgerView={ledgerView} onLedgerViewChange={onLedgerViewChange} onNavigate={onNavigate} onOpen={onOpen} onReload={onReload} onSwitchToMap={(deal) => { if (deal) replaceBusinessMapLocation({ customerGroupId: deal.customerGroupId ?? "__unclassified__", businessPortfolioId: deal.businessPortfolioId ?? "", dealId: deal.id, tab: "outcome" }); const params = new URLSearchParams(window.location.search); params.set("layout", "tree"); window.history.replaceState(window.history.state, "", `${window.location.pathname}?${params}${window.location.hash}`); setLayout("tree"); }} />;
}
function BusinessLedgerLayout({
  boot,
  ledgerView,
  onLedgerViewChange,
  onNavigate,
  onOpen,
  onReload,
  onSwitchToMap,
}: {
  boot: Bootstrap;
  ledgerView: BusinessLedgerView;
  onLedgerViewChange: (view: BusinessLedgerView) => void;
  onNavigate: (view: View) => void;
  onOpen: (selection: Selection) => void;
  onReload: () => void;
  onSwitchToMap: (deal?: TradeDeal) => void;
}) {
  const [query, setQuery] = useState("");
  const deferredQuery = useDeferredValue(query.trim().toLowerCase());
  const rows = boot.deals.filter(
    (row) =>
      !deferredQuery ||
      `${row.code} ${row.customerGroupName ?? row.customerName ?? "历史业务未绑定客户集团"} ${row.productName ?? ""} ${row.category} ${labelOfOwner(boot, row.ownerAuthUserId)}`
        .toLowerCase()
        .includes(deferredQuery),
  );
  return (
    <Stack>
      {boot.businessPortfoliosSupported ? <div className="richer-ledger-map-switch"><TextAction onClick={() => onSwitchToMap()}>切换到业务地图</TextAction></div> : null}
      <BusinessSituationSummary boot={boot} deals={rows} ledgerView={ledgerView} />
      <BusinessAnalysisPanel
        onOpenBusiness={onSwitchToMap}
        boot={boot}
        deals={rows}
        ledgerView={ledgerView}
        query={query}
        onNavigate={onNavigate}
        onOpen={onOpen}
        onReload={onReload}
        onQueryChange={setQuery}
        onLedgerViewChange={onLedgerViewChange}
      />
    </Stack>
  );
}
function businessHealthByDeal(portfolio: Array<{ dealId: string; health: BusinessHealth | null }>) {
  const severity: Record<BusinessHealth, number> = { healthy: 0, thin: 1, loss: 2 };
  const healthByDeal = new Map<string, BusinessHealth>();
  for (const item of portfolio) {
    if (!item.health) continue;
    const current = healthByDeal.get(item.dealId);
    if (!current || severity[item.health] > severity[current]) healthByDeal.set(item.dealId, item.health);
  }
  return healthByDeal;
}
function BusinessCashOccupationCell({ cash, scopeLabel }: { cash: BusinessCashOccupation; scopeLabel?: string }) {
  if (cash.coverage === "execution_plan_required") return <div title={cash.warnings.join("；")}><Status tone="warning">暂无法测算</Status><br /><span className="richer-cell-muted">缺少预计执行日期或分批计划</span></div>;
  if (cash.coverage === "unavailable" || cash.peakAmount === null) return <div title={cash.warnings.join("；")}><Status tone="warning">暂不可计算</Status>{cash.warnings[0] ? <><br /><span className="richer-cell-muted">{scopeLabel ? `${scopeLabel} · ` : ""}{cash.warnings[0]}</span></> : null}</div>;
  return <div title={cash.warnings.join("；")}><strong>{formatAmount(cash.peakAmount, cash.currency)}</strong><br /><span className="richer-cell-muted">{scopeLabel ? `${scopeLabel} · ` : ""}{cash.coverage === "partial" ? "已覆盖事件峰值" : "口径已覆盖"} · {cash.peakDate ? `峰值 ${formatBusinessDate(cash.peakDate)}` : "当前无资金峰值"}{cash.coverage === "partial" && cash.warnings.length ? ` · 缺失 ${cash.warnings.length} 项` : ""}</span></div>;
}
function BusinessSituationSummary({ boot, deals, ledgerView }: { boot: Bootstrap; deals: TradeDeal[]; ledgerView: "current" | "full_cycle" }) {
  const dealIds = new Set(deals.map((deal) => deal.id));
  const portfolio = ledgerView === "current" ? boot.reporting.portfolio : (boot.reporting.fullCyclePortfolio ?? []);
  const healthByDeal = businessHealthByDeal(portfolio.filter((item) => dealIds.has(item.dealId)));
  const healthValues = [...healthByDeal.values()];
  const healthy = healthValues.filter((health) => health === "healthy").length;
  const thin = healthValues.filter((health) => health === "thin").length;
  const loss = healthValues.filter((health) => health === "loss").length;
  const pending = deals.length - healthByDeal.size;
  return (
    <Panel
      title="业务情况概览"
      hint={`${deals.length} 笔业务 · 经营结果来自${ledgerView === "current" ? "订单快照" : "已生效采销合同"}`}
    >
      <div className="richer-metrics" role="region" aria-label="业务情况分布">
        <Metric label="经营健康" value={`${healthy} 笔`} tone="positive" note="毛利率达到健康阈值" />
        <Metric label="薄利业务" value={`${thin} 笔`} tone={thin ? "warning" : undefined} note="毛利为正但低于健康阈值" />
        <Metric label="亏损业务" value={`${loss} 笔`} tone={loss ? "critical" : undefined} note="预估经营毛利小于零" />
        <Metric label="待分析" value={`${pending} 笔`} note={ledgerView === "current" ? "未登记订单" : "待补齐已生效采销合同"} />
      </div>
    </Panel>
  );
}

function ManagementCockpitView({
  boot,
  onNavigateToBusinessDeal,
}: {
  boot: Bootstrap;
  onNavigateToBusinessDeal: (deal: TradeDeal, tab: BusinessMapTab) => void;
}) {
  return <Reports boot={boot} onNavigateToBusinessDeal={onNavigateToBusinessDeal} />;
}

function BusinessAnalysisPanel({
  boot,
  deals,
  ledgerView,
  query,
  onNavigate,
  onOpenBusiness,
  onOpen,
  onReload,
  onQueryChange,
  onLedgerViewChange,
}: {
  boot: Bootstrap;
  deals: TradeDeal[];
  ledgerView: "current" | "full_cycle";
  query: string;
  onNavigate: (view: View) => void;
  onOpenBusiness: (deal: TradeDeal) => void;
  onOpen: (selection: Selection) => void;
  onReload: () => void;
  onQueryChange: (value: string) => void;
  onLedgerViewChange: (value: "current" | "full_cycle") => void;
}) {
  const openDelete = useDeleteResolution();
  const [actionMenu, setActionMenu] = useState<{
    deal: TradeDeal;
    point: { x: number; y: number };
    initialFocus: boolean;
  } | null>(null);
  const actionMenuRef = useRef<HTMLDivElement | null>(null);
  const actionMenuAnchorRef = useRef<HTMLElement | null>(null);
  const { confirm, confirmDialog } = useConfirmDialog();
  const currentByDeal = useMemo(() => {
    const grouped = new Map<string, PortfolioHealthRow[]>();
    for (const item of boot.reporting.portfolio) grouped.set(item.dealId, [...(grouped.get(item.dealId) ?? []), item]);
    return grouped;
  }, [boot.reporting.portfolio]);
  const fullCycleByDeal = useMemo(() => {
    const grouped = new Map<string, FullCycleProjectionRow[]>();
    for (const item of boot.reporting.fullCyclePortfolio ?? []) grouped.set(item.dealId, [...(grouped.get(item.dealId) ?? []), item]);
    return grouped;
  }, [boot.reporting.fullCyclePortfolio]);
  const currentRows = deals.flatMap<{ deal: TradeDeal; analysis: PortfolioHealthRow | null }>((deal) => {
    const analyses = currentByDeal.get(deal.id) ?? [];
    return analyses.length > 0
      ? analyses.map((analysis) => ({ deal, analysis }))
      : [{ deal, analysis: null }];
  });
  const fullCycleRows = deals.flatMap<{ deal: TradeDeal; analysis: FullCycleProjectionRow | null }>((deal) => {
    const analyses = fullCycleByDeal.get(deal.id) ?? [];
    return analyses.length > 0 ? analyses.map((analysis) => ({ deal, analysis })) : [{ deal, analysis: null }];
  });
  const healthLabel = { healthy: "健康", thin: "薄利", loss: "亏损" } as const;
  const canCreateContract = (deal: TradeDeal) => deal.status === "active" && boot.capabilities.manageContracts;
  const canManageBusiness = boot.capabilities.createDeals;
  const canEditBusiness = (deal: TradeDeal) => deal.status === "active" && canManageBusiness;
  const contractsForDeal = (deal: TradeDeal) => boot.legalContracts.filter((contract) => contract.dealId === deal.id);
  const canOpenActions = (deal: TradeDeal) => canCreateContract(deal) || canManageBusiness || contractsForDeal(deal).length > 0;
  const closeActionMenu = useCallback((restoreFocus = true) => {
    if (!restoreFocus) actionMenuAnchorRef.current = null;
    setActionMenu(null);
  }, []);
  const openActionMenu = (
    deal: TradeDeal,
    anchor: HTMLElement,
    event?: ReactMouseEvent<HTMLElement>,
    initialFocus = false,
  ) => {
    if (!canOpenActions(deal)) return;
    if (actionMenu?.deal.id === deal.id) {
      closeActionMenu();
      return;
    }
    const rect = anchor.getBoundingClientRect();
    const pointerX = event && event.clientX > 0 ? event.clientX : rect.left;
    const pointerY = event && event.clientY > 0 ? event.clientY : rect.bottom;
    actionMenuAnchorRef.current = anchor;
    setActionMenu({ deal, point: { x: pointerX, y: pointerY }, initialFocus });
  };
  const archiveBusiness = async (deal: TradeDeal) => {
    closeActionMenu(false);
    const confirmed = await confirm({
      title: "确认归档业务",
      message: `确定归档业务“${deal.code}”吗？`,
      impact: ["合同、订单、对账和文件会完整保留。", "归档后业务只读，不能再新增合同、订单或修改业务资料。"],
      confirmLabel: "确认归档",
    });
    if (!confirmed) return;
    try {
      await richerApi.archiveDeal(deal.id);
      notify("业务已归档", "success");
      onReload();
    } catch (cause) {
      notify(errorMessage(cause), "error");
    }
  };
  const deleteBusiness = (deal: TradeDeal) => { closeActionMenu(false); openDelete({ kind: "deals", id: deal.id, name: deal.code }); };
  const actionMenuContracts = actionMenu ? contractsForDeal(actionMenu.deal) : [];
  const menu = <FloatingPopover
      anchorPoint={actionMenu?.point ?? { x: 0, y: 0 }}
      className="richer-business-row-menu"
      contentRef={actionMenuRef}
      exclusiveGroup="richer-row-actions"
      id="richer-business-row-menu"
      initialFocus={Boolean(actionMenu?.initialFocus)}
      label={actionMenu ? `业务 ${actionMenu.deal.code} 操作` : "业务操作"}
      open={Boolean(actionMenu)}
      returnFocusRef={actionMenuAnchorRef}
      role="menu"
      width={380}
      onClose={closeActionMenu}
    >
      {actionMenu ? <>
      <div className="richer-business-row-menu__header">
        <strong>业务操作</strong>
      </div>
      <div className="richer-business-row-menu__actions">
        {canCreateContract(actionMenu.deal) ? (
          <Button role="menuitem" variant="secondary" onClick={() => { const deal = actionMenu.deal; closeActionMenu(false); onOpen({ kind: "legalContract", deal }); }}>
            新建合同
          </Button>
        ) : null}
        {canEditBusiness(actionMenu.deal) ? (
          <Button role="menuitem" variant="secondary" onClick={() => { const deal = actionMenu.deal; closeActionMenu(false); onOpen({ kind: "dealEdit", deal }); }}>
            编辑业务
          </Button>
        ) : null}
      </div>
      <div className="richer-business-row-menu__contracts">
        <strong>合同列表 · {actionMenuContracts.length} 份</strong>
        {actionMenuContracts.length ? (
          <div className="richer-business-row-menu__contract-list">
            {actionMenuContracts.map((contract) => (
              <Button
                aria-label={`查看${contract.direction === "purchase" ? "采购" : "销售"}合同 ${contract.contractNumber}`}
                className="richer-business-row-menu__contract"
                key={contract.id}
                role="menuitem"
                variant="secondary"
                onClick={() => { closeActionMenu(false); onNavigate("globalLedger"); }}
              >
                <span>
                  <strong>{contract.direction === "purchase" ? "采购合同" : "销售合同"} · {contract.contractNumber}</strong>
                  <small>{labelOfParty(boot.parties, contract.partyId)}</small>
                </span>
                <Status tone={contract.status === "effective" ? "positive" : contract.status === "draft" ? "warning" : "neutral"}>
                  {contract.status === "effective" ? "已生效" : contract.status === "draft" ? "草稿" : contract.status === "expired" ? "已到期" : contract.status === "archived" ? "已归档" : "已终止"}
                </Status>
              </Button>
            ))}
          </div>
        ) : <p>该业务暂无合同</p>}
      </div>
      {canManageBusiness ? (
        <div className="richer-business-row-menu__lifecycle">
          <strong>业务状态</strong>
          {actionMenu.deal.status === "active" ? (
            <>
              <p>归档保留全部历史；删除仅适用于误建的空业务。</p>
              <div>
                <Button icon={<Archive size={15} />} role="menuitem" variant="secondary" onClick={() => void archiveBusiness(actionMenu.deal)}>归档业务</Button>
                <Button icon={<Trash2 size={15} />} role="menuitem" variant="danger" onClick={() => void deleteBusiness(actionMenu.deal)}>删除业务</Button>
              </div>
            </>
          ) : <p>已归档，只读。</p>}
        </div>
      ) : null}
      </> : null}
    </FloatingPopover>;
  return (
    <>
    <Panel
      title="经营汇总"
      titleHint={ledgerView === "current" ? "按具体业务汇总已登记订单形成的经营结果；合同、订单和对账明细请到全局台账查询。" : "按具体业务汇总生效采销合同形成的全周期预计；合同、订单和对账明细请到全局台账查询。"}
      actions={
        <div className="richer-header-tools">
          <div className="richer-view-switch" role="group" aria-label="经营汇总口径">
            <Button aria-pressed={ledgerView === "current"} variant={ledgerView === "current" ? "primary" : "secondary"} onClick={() => onLedgerViewChange("current")}>当前进度</Button>
            <Button aria-pressed={ledgerView === "full_cycle"} variant={ledgerView === "full_cycle" ? "primary" : "secondary"} onClick={() => onLedgerViewChange("full_cycle")}>全周期预计</Button>
          </div>
          <SearchField
            ariaLabel="搜索经营汇总"
            placeholder="搜索客户、编码、品名或负责人"
            value={query}
            onValueChange={onQueryChange}
          />
        </div>
      }
    >
      <p className="richer-ledger-description">{ledgerView === "current" ? "当前进度：已登记订单的预计收入、成本、利润与现金占用，不等同于已核实利润。" : "全周期预计：生效采销合同和执行依据覆盖范围内的预估；缺失证据会明确标注。"} 每行是一笔具体业务，可打开业务工作区继续核对。不同币种、单位分开列示。</p>
      {ledgerView === "current" ? <Table className="richer-analysis-table" label="业务当前进度">
        <thead>
          <tr>
            <th>业务</th>
            <th>已执行数量</th>
            <th>已执行预估收入</th>
            <th>已执行成本构成</th>
            <th>单位利差</th>
            <th>当前预估经营毛利</th>
            <th>当前预计最大资金占用</th>
            <th>毛利率</th>
          </tr>
        </thead>
        <tbody>
          {currentRows.length === 0 ? (
            <TableEmptyState
              colSpan={8}
              title={query ? "没有匹配的业务" : "经营汇总暂无记录"}
              message={query ? "调整搜索条件。" : "新增业务；登记订单后显示经营结果。"}
            />
          ) : currentRows.map(({ deal, analysis }) => {
            return (
              <tr
                aria-controls={actionMenu?.deal.id === deal.id ? "richer-business-row-menu" : undefined}
                aria-expanded={canOpenActions(deal) ? actionMenu?.deal.id === deal.id : undefined}
                aria-haspopup={canOpenActions(deal) ? "menu" : undefined}
                aria-label={canOpenActions(deal) ? `业务 ${deal.code} 操作` : undefined}
                className="richer-business-analysis-row"
                data-actionable={canOpenActions(deal) ? true : undefined}
                data-menu-open={actionMenu?.deal.id === deal.id ? true : undefined}
                key={`${deal.id}-${analysis?.currency ?? "pending"}-${analysis?.quantityUnit ?? "pending"}`}
                onClick={canOpenActions(deal) ? (event) => openActionMenu(deal, event.currentTarget, event) : undefined}
                onKeyDown={canOpenActions(deal) ? (event) => {
                  if (event.key !== "Enter" && event.key !== " ") return;
                  event.preventDefault();
                  openActionMenu(deal, event.currentTarget, undefined, true);
                } : undefined}
                tabIndex={canOpenActions(deal) ? 0 : undefined}
              >
                <td>
                  <div className="richer-business-cell">
                    <TextAction onClick={(event) => { event.stopPropagation(); onOpenBusiness(deal); }} onKeyDown={(event) => event.stopPropagation()}>{dealDisplayName(deal)}</TextAction>
                    <span className="richer-cell-muted">{deal.code}</span>
                    <div className="richer-business-cell__meta">
                      <Status tone={deal.status === "active" ? "positive" : deal.status === "draft" ? "warning" : "neutral"}>
                        {deal.status === "active" ? "进行中" : deal.status === "draft" ? "草稿" : "已关闭"}
                      </Status>
                      {analysis ? (
                        <Status tone={analysis.health === "healthy" ? "positive" : analysis.health === "thin" ? "warning" : "critical"}>
                          {healthLabel[analysis.health]}
                        </Status>
                      ) : <Status tone="neutral">待登记订单</Status>}
                      <Status tone="neutral">负责人：{labelOfOwner(boot, deal.ownerAuthUserId)}</Status>
                    </div>
                  </div>
                </td>
                <td>{analysis ? `${formatQuantity(analysis.quantity)} ${analysis.quantityUnit}` : "—"}</td>
                <td>{analysis ? formatAmount(analysis.revenueAmount, analysis.currency) : "—"}</td>
                <td>{analysis ? <><span>采购 {formatAmount(analysis.purchaseCostAmount, analysis.currency)}</span><br /><span className="richer-cell-muted">运费 {formatAmount(analysis.freightCostAmount, analysis.currency)} · 其他费用 {formatAmount(analysis.directCostAmount, analysis.currency)}</span></> : "—"}</td>
                <td>{analysis ? `${formatAmount(analysis.unitMargin, analysis.currency)} / ${analysis.quantityUnit}` : "—"}</td>
                <td>{analysis ? <strong>{formatAmount(analysis.contributionMarginAmount, analysis.currency)}</strong> : "—"}</td>
                <td>{analysis ? <BusinessCashOccupationCell cash={analysis.cashOccupation} scopeLabel="整笔业务合并" /> : "—"}</td>
                <td>{analysis ? formatPercent(analysis.marginRate) : "—"}</td>
              </tr>
            );
          })}
        </tbody>
      </Table> : <Table className="richer-analysis-table" label="业务全周期预计">
        <thead><tr><th>业务</th><th>采购 / 销售合同数量</th><th>合同预计收入</th><th>合同预计成本</th><th>合同口径预计毛利</th><th>全周期最大资金占用</th><th>口径说明</th></tr></thead>
        <tbody>
          {fullCycleRows.length === 0 ? <TableEmptyState colSpan={7} title={query ? "没有匹配的业务" : "经营汇总暂无记录"} message={query ? "调整搜索条件。" : "新增业务并建立采销合同。"} /> : fullCycleRows.map(({ deal, analysis }) => (
            <tr
              aria-controls={actionMenu?.deal.id === deal.id ? "richer-business-row-menu" : undefined}
              aria-expanded={canOpenActions(deal) ? actionMenu?.deal.id === deal.id : undefined}
              aria-haspopup={canOpenActions(deal) ? "menu" : undefined}
              aria-label={canOpenActions(deal) ? `业务 ${deal.code} 操作` : undefined}
              className="richer-business-analysis-row"
              data-actionable={canOpenActions(deal) ? true : undefined}
              data-menu-open={actionMenu?.deal.id === deal.id ? true : undefined}
              key={`${deal.id}-${analysis?.currency ?? "pending"}-${analysis?.quantityUnit ?? "pending"}`}
              onClick={canOpenActions(deal) ? (event) => openActionMenu(deal, event.currentTarget, event) : undefined}
              onKeyDown={canOpenActions(deal) ? (event) => { if (event.key !== "Enter" && event.key !== " ") return; event.preventDefault(); openActionMenu(deal, event.currentTarget, undefined, true); } : undefined}
              tabIndex={canOpenActions(deal) ? 0 : undefined}
            >
              <td><div className="richer-business-cell"><TextAction onClick={(event) => { event.stopPropagation(); onOpenBusiness(deal); }} onKeyDown={(event) => event.stopPropagation()}>{dealDisplayName(deal)}</TextAction><span className="richer-cell-muted">{deal.code}</span><div className="richer-business-cell__meta"><Status tone={deal.status === "active" ? "positive" : deal.status === "draft" ? "warning" : "neutral"}>{deal.status === "active" ? "进行中" : deal.status === "draft" ? "草稿" : "已关闭"}</Status>{analysis?.health ? <Status tone={analysis.health === "healthy" ? "positive" : analysis.health === "thin" ? "warning" : "critical"}>{healthLabel[analysis.health]}</Status> : <Status tone="neutral">待补合同</Status>}<Status tone="neutral">负责人：{labelOfOwner(boot, deal.ownerAuthUserId)}</Status></div></div></td>
              <td>{analysis ? <>采购 {formatQuantity(analysis.purchaseQuantity)} {analysis.quantityUnit}<br /><span className="richer-cell-muted">销售 {formatQuantity(analysis.saleQuantity)} {analysis.quantityUnit}</span></> : "—"}</td>
              <td>{analysis ? formatAmount(analysis.revenueAmount, analysis.currency) : "—"}</td>
              <td>{analysis ? <>采购 {formatAmount(analysis.purchaseCostAmount, analysis.currency)}<br /><span className="richer-cell-muted">其他费用 {formatAmount(analysis.directCostAmount, analysis.currency)}</span></> : "—"}</td>
              <td>{analysis ? <strong>{formatAmount(analysis.contributionMarginAmount, analysis.currency)}</strong> : "—"}</td>
              <td>{analysis ? <BusinessCashOccupationCell cash={analysis.cashOccupation} /> : "—"}</td>
              <td>{analysis ? <div title={[...(analysis.notes ?? []), ...analysis.warnings].join("；")}>{(analysis.notes ?? []).map((note) => <div key={note}>{note}</div>)}{analysis.warnings.filter((warning) => !warning.includes("全周期最大资金占用")).map((warning) => <div className="richer-cell-muted" key={warning}>{warning}</div>)}</div> : <Status tone="neutral">待补合同</Status>}</td>
            </tr>
          ))}
        </tbody>
      </Table>}
      {menu}
    </Panel>
    {confirmDialog}
    </>
  );
}

function ContractPriceCalendar({ boot, selectedLinkId, onSelectLink, onOpen }: { boot: Bootstrap; selectedLinkId: string; onSelectLink: (id: string) => void; onOpen: (selection: Selection) => void }) {
  const link = boot.contractLinks.find((item) => item.id === selectedLinkId) ?? boot.contractLinks[0];
  const purchase = boot.legalContracts.find((contract) => contract.id === link?.purchaseContractId);
  const sale = boot.legalContracts.find((contract) => contract.id === link?.saleContractId);
  const deal = boot.deals.find((item) => item.id === link?.dealId);
  const rows = [purchase, sale].filter((contract): contract is LegalContract => Boolean(contract)).map((contract) => ({
    contract,
    intervals: (contract.executionBases ?? []).flatMap((basis) => basis.priceIntervals.filter((interval) => interval.entryStatus === "completed").map((interval) => ({ ...interval, basisNumber: basis.basisNumber, sourceType: basis.sourceType }))),
  }));
  const allIntervals = rows.flatMap((row) => row.intervals);
  const [selectedIntervalId, setSelectedIntervalId] = useState("");
  const selectedInterval = allIntervals.find((interval) => interval.id === selectedIntervalId) ?? allIntervals[0];
  const selectedContract = rows.find((row) => row.intervals.some((interval) => interval.id === selectedInterval?.id))?.contract;
  const selectedDocument = selectedInterval ? boot.documents.find((document) => document.id === selectedInterval.sourceDocumentId) : undefined;
  const dateCandidates = rows.flatMap(({ contract, intervals }) => [contract.executionStartDate, contract.executionEndDate, ...intervals.flatMap((interval) => [interval.startDate, interval.endDate])]).filter((date): date is string => Boolean(date));
  const today = new Date().toISOString().slice(0, 10);
  const start = dateCandidates.sort()[0] ?? today;
  const end = [...dateCandidates].sort().at(-1) ?? start;
  const utc = (date: string) => Date.parse(`${date}T00:00:00Z`);
  const span = Math.max(1, utc(end) - utc(start));
  const position = (date: string | null, fallback: string) => Math.max(0, Math.min(100, ((utc(date ?? fallback) - utc(start)) / span) * 100));
  const width = (from: string | null, to: string | null) => Math.max(2, position(to, end) - position(from, start));
  const monthLabels: Array<{ date: string; label: string; left: number }> = [];
  const monthCursor = new Date(`${start.slice(0, 7)}-01T00:00:00Z`);
  const endDate = new Date(`${end}T00:00:00Z`);
  while (monthCursor <= endDate && monthLabels.length < 36) {
    const date = monthCursor.toISOString().slice(0, 10);
    monthLabels.push({ date, label: `${monthCursor.getUTCFullYear()}年${monthCursor.getUTCMonth() + 1}月`, left: position(date, start) });
    monthCursor.setUTCMonth(monthCursor.getUTCMonth() + 1);
  }
  const costs = boot.otherCosts.filter((item) => item.contractLinkId === link?.id);
  const canManageCosts = boot.capabilities.manageContracts && deal?.status === "active";
  const costTypeLabels: Record<OtherCostItem["costType"], string> = { freight: "运费", warehousing: "仓储费", handling: "装卸费", customs: "报关费", inspection: "检验费", insurance: "保险费", commission: "佣金", other: "其他成本" };
  if (!link || !purchase || !sale) return <EmptyState title="暂无价格时间轴" message="请先将一份采购合同与一份销售合同建立背靠背关系，再补齐执行价格区间。" />;
  return <div className="richer-price-calendar">
    <div className="richer-price-calendar__heading">
      <div><span className="richer-eyebrow">采购 / 销售价格时间轴</span><h2>{deal?.productName ?? deal?.category ?? "合同价格"} · {purchase.contractNumber} ↔ {sale.contractNumber}</h2><p>{labelOfParty(boot.parties, purchase.partyId)} <ArrowRight aria-hidden="true" size={14} /> {labelOfParty(boot.parties, sale.partyId)}</p><p className="richer-price-calendar__description">横轴为日期，色块表示价格生效区间；这不是订单进度或排期。</p></div>
      <SelectField label="背靠背关系" options={boot.contractLinks.map((item) => { const left = boot.legalContracts.find((contract) => contract.id === item.purchaseContractId); const right = boot.legalContracts.find((contract) => contract.id === item.saleContractId); return { value: item.id, label: `${left?.contractNumber ?? "采购合同"} ↔ ${right?.contractNumber ?? "销售合同"}` }; })} value={link.id} onChange={onSelectLink} sortOptions={false} />
    </div>
    <div className="richer-price-calendar__workspace">
      <section aria-label="合同执行价格时间轴" className="richer-price-timeline">
        <div className="richer-price-timeline__months" aria-hidden="true">{monthLabels.map((month) => <span key={month.date} style={{ left: `${month.left}%` }}>{month.label}</span>)}</div>
        {today >= start && today <= end ? <div className="richer-price-timeline__plot-overlay" aria-hidden="true"><div className="richer-price-timeline__today" style={{ left: `${position(today, start)}%` }}><span>今天</span></div></div> : null}
        {rows.map(({ contract, intervals }) => <div className="richer-price-track" key={contract.id}>
          <div className="richer-price-track__label"><span>{contract.direction === "purchase" ? "采购" : "销售"}</span><strong>{contract.contractNumber}</strong><small>{contract.quantityUnit ? `单位：${contract.quantityUnit}` : "未填写单位"}</small></div>
          <div className="richer-price-track__rail">
            {intervals.length ? intervals.map((interval) => <button aria-pressed={selectedInterval?.id === interval.id} className={`richer-price-bar is-${contract.direction}`} key={interval.id} onClick={() => setSelectedIntervalId(interval.id)} style={{ left: `${position(interval.startDate, start)}%`, width: `${width(interval.startDate, interval.endDate)}%` }} type="button"><strong>{interval.pricingMode === "total_amount" ? formatAmount(interval.totalAmount, interval.currency ?? "CNY") : `${formatAmount(interval.unitPrice, interval.currency ?? "CNY")} / ${contract.quantityUnit ?? "单位"}`}</strong><span>{interval.startDate ?? start} — {interval.endDate ?? end}</span></button>) : <div className="richer-price-track__empty">尚无完成的报价或补充协议</div>}
          </div>
        </div>)}
      </section>
      <aside className="richer-price-inspector" aria-label="所选价格区间详情">
        {selectedInterval && selectedContract ? <><div className="richer-price-inspector__head"><Status tone={selectedContract.direction === "purchase" ? "warning" : "positive"}>{selectedContract.direction === "purchase" ? "采购价格" : "销售价格"}</Status><span>{selectedInterval.startDate ?? start} — {selectedInterval.endDate ?? end}</span></div><strong className="richer-price-inspector__amount">{selectedInterval.pricingMode === "total_amount" ? formatAmount(selectedInterval.totalAmount, selectedInterval.currency ?? "CNY") : `${formatAmount(selectedInterval.unitPrice, selectedInterval.currency ?? "CNY")} / ${selectedContract.quantityUnit ?? "单位"}`}</strong><dl><div><dt>执行依据</dt><dd>{selectedInterval.basisNumber}</dd></div><div><dt>计价口径</dt><dd>{selectedInterval.priceBasis === "delivered" ? "到货价" : selectedInterval.priceBasis === "ex_works" ? "出厂价" : "—"}</dd></div><div><dt>税率 / 账期</dt><dd>{selectedInterval.taxRate ?? "—"}% · {selectedInterval.paymentDays ?? "—"} 天</dd></div><div><dt>变更原因</dt><dd>{selectedInterval.changeReason || "初始执行价格"}</dd></div></dl>{selectedDocument ? <Button icon={<Paperclip size={15} />} variant="secondary" onClick={() => void downloadDocument(selectedDocument)}>查看 {selectedDocument.fileName}</Button> : <p className="richer-cell-muted">关联资料当前不可见</p>}</> : <EmptyState title="暂无完成的价格区间" message="完成合同录入，或补充已完成的报价与价格变更后显示；草稿不参与经营分析。" />}
      </aside>
    </div>
    <section className="richer-other-cost-ledger" aria-labelledby="richer-other-cost-heading">
      <div className="richer-other-cost-ledger__header"><div><span className="richer-eyebrow">背靠背关系成本</span><h3 id="richer-other-cost-heading">其他成本</h3><p>预估、实际和冲抵流水独立于合同条款。</p></div>{canManageCosts ? <Button icon={<Plus size={15} />} variant="primary" onClick={() => onOpen({ kind: "otherCost", contractLink: link })}>追加其他成本</Button> : null}</div>
      {costs.length ? <Table label="背靠背关系其他成本"><thead><tr><th>费用项目</th><th>周期</th><th>预估</th><th>实际</th><th>当前经营口径</th><th>差异</th><th>状态 / 操作</th></tr></thead><tbody>{costs.map((cost) => <tr key={cost.id}><td><strong>{cost.label}</strong><br/><span className="richer-cell-muted">{costTypeLabels[cost.costType]}</span></td><td>{cost.periodStart || "—"} 至 {cost.periodEnd || "—"}<br/><span className="richer-cell-muted">预计付款 {cost.expectedPaymentDate || "—"}</span></td><td>{formatAmount(cost.estimatedAmount, cost.currency)}</td><td>{cost.status === "estimated" ? "—" : formatAmount(cost.actualAmount, cost.currency)}</td><td><strong>{formatAmount(cost.effectiveAmount, cost.currency)}</strong></td><td>{cost.varianceAmount === null ? "—" : formatAmount(cost.varianceAmount, cost.currency)}</td><td><Status tone={cost.status === "reconciled" ? "positive" : "warning"}>{cost.status === "estimated" ? "预估待对账" : cost.status === "actual" ? "已登记实际" : "已冲抵"}</Status>{cost.status === "estimated" && canManageCosts ? <><br/><TextAction onClick={() => onOpen({ kind: "otherCostReconcile", otherCost: cost, contractLink: link })}>登记实际并冲抵</TextAction></> : null}</td></tr>)}</tbody></Table> : <EmptyState title="暂无其他成本" message="可追加预估运费、仓储费等，收到对账单后登记实际金额并冲抵。" />}
    </section>
  </div>;
}

function BusinessContractCards({
  boot,
  contracts,
  canOpenActions,
  activeContractId,
  onOpenActions,
}: {
  boot: Bootstrap;
  contracts: LegalContract[];
  canOpenActions: boolean;
  activeContractId?: string;
  onOpenActions: (contract: LegalContract, anchor: HTMLElement, event?: ReactMouseEvent<HTMLElement>, initialFocus?: boolean) => void;
}) {
  const groups = (["purchase", "sale"] as const).map((direction) => ({
    direction,
    contracts: contracts.filter((contract) => contract.direction === direction),
  })).filter((group) => group.contracts.length);
  return <div className="richer-business-contract-groups">
    {groups.map((group) => {
      const headingId = `richer-business-contracts-${group.direction}`;
      const executableCount = group.contracts.filter((contract) => {
        const entryStatus = contract.entryStatus ?? (contract.status === "draft" ? "draft" : "completed");
        const executionStatus = contract.executionStatus ?? (contract.status === "effective" ? "executable" : "stopped");
        return entryStatus === "completed" && executionStatus === "executable";
      }).length;
      return <section className="richer-business-contract-group" aria-labelledby={headingId} key={group.direction}>
        <header><div><span className={`richer-contract-direction richer-contract-direction--${group.direction}`}>{group.direction === "purchase" ? "采购" : "销售"}</span><h3 id={headingId}>{group.direction === "purchase" ? "采购合同" : "销售合同"}</h3></div><span>{group.contracts.length} 份 · {executableCount} 份当前可执行</span></header>
        <div className="richer-business-contract-list" role="list" aria-label={`${group.direction === "purchase" ? "采购" : "销售"}合同列表`}>
          {group.contracts.map((contract) => {
            const documents = boot.documents.filter((item) => item.linkedType === "legal_contract" && item.linkedId === contract.id);
            const currentMain = documents.find((item) => item.documentKind === "main_contract" && item.isCurrent);
            const completeCommercialTerms = hasCompleteCommercialTerms(contract);
            const entryStatus = contract.entryStatus ?? (contract.status === "draft" ? "draft" : "completed");
            const dateStatus = contract.dateStatus ?? (contract.status === "effective" ? "active" : contract.status === "expired" ? "expired" : contract.status === "terminated" ? "terminated" : "active");
            const executionStatus = contract.executionStatus ?? (contract.status === "effective" ? "executable" : "stopped");
            const readiness = entryStatus !== "draft"
              ? { label: CONTRACT_EXECUTION_STATUS_LABELS[executionStatus], tone: executionStatus === "executable" ? "positive" as const : executionStatus === "stopped" ? "neutral" as const : "warning" as const }
              : !currentMain
                ? { label: "缺正式合同文件", tone: "critical" as const }
                : !completeCommercialTerms
                  ? { label: "待补商业条款", tone: "warning" as const }
                  : { label: "待财务启用", tone: "warning" as const };
            const links = boot.contractLinks.filter((link) => link.purchaseContractId === contract.id || link.saleContractId === contract.id);
            const counterpartNumbers = links.map((link) => {
              const counterpartId = contract.direction === "purchase" ? link.saleContractId : link.purchaseContractId;
              return boot.legalContracts.find((item) => item.id === counterpartId)?.contractNumber ?? "合同已不可见";
            });
            const commercialTerms = contract.quantity
              ? contract.pricingMode === "total_amount"
                ? `${formatQuantity(contract.quantity)} ${contract.quantityUnit ?? ""} · 总价 ${formatAmount(contract.totalAmount, contract.currency ?? "CNY")}`
                : `${formatQuantity(contract.quantity)} ${contract.quantityUnit ?? ""} × ${formatAmount(contract.unitPrice, contract.currency ?? "CNY")}`
              : contract.contractStructure === "framework" ? "框架合同 · 价格由执行依据维护" : "合同正文未约定价格";
            return <div key={contract.id} role="listitem">
              <article
                aria-controls={activeContractId === contract.id ? "richer-contract-row-menu" : undefined}
                aria-expanded={canOpenActions ? activeContractId === contract.id : undefined}
                aria-haspopup={canOpenActions ? "menu" : undefined}
                aria-label={canOpenActions ? `打开合同 ${contract.contractNumber} 操作` : `合同 ${contract.contractNumber}`}
                className="richer-business-contract-card"
                data-actionable={canOpenActions ? true : undefined}
                data-menu-open={activeContractId === contract.id ? true : undefined}
                onClick={canOpenActions ? (event) => onOpenActions(contract, event.currentTarget, event) : undefined}
                onKeyDown={canOpenActions ? (event) => {
                  if (event.target !== event.currentTarget || (event.key !== "Enter" && event.key !== " ")) return;
                  event.preventDefault();
                  onOpenActions(contract, event.currentTarget, undefined, true);
                } : undefined}
                role={canOpenActions ? "button" : undefined}
                tabIndex={canOpenActions ? 0 : undefined}
              >
                <div className="richer-business-contract-card__heading"><div><h4>{contract.contractNumber}</h4><span>更新于 {formatBusinessDate(contract.updatedAt)}</span></div><Status tone={readiness.tone}>{readiness.label}</Status></div>
                <div className="richer-business-contract-card__statuses"><Status tone={entryStatus === "completed" ? "positive" : "warning"}>{CONTRACT_ENTRY_STATUS_LABELS[entryStatus]}</Status><Status tone={dateStatus === "active" ? "positive" : dateStatus === "pending" ? "warning" : "neutral"}>{CONTRACT_DATE_STATUS_LABELS[dateStatus]}</Status></div>
                <dl>
                  <div><dt>相对方</dt><dd>{labelOfParty(boot.parties, contract.partyId)}</dd></div>
                  <div><dt>我方主体</dt><dd>{labelOfOwnEntity(boot.ownEntities, contract.ownEntityId)}</dd></div>
                  <div><dt>商业条款</dt><dd>{commercialTerms}</dd></div>
                  <div><dt>履行区间</dt><dd>{contract.executionStartDate || "—"} 至 {contract.executionEndDate || "—"}</dd></div>
                </dl>
                <footer><span><strong>背靠背</strong>{counterpartNumbers.length ? counterpartNumbers.join("、") : "尚未关联"}</span><span><strong>资料</strong>{currentMain ? `主件已上传 · 共 ${documents.length} 份` : `缺正式合同文件 · 共 ${documents.length} 份`}</span>{canOpenActions ? <ChevronRight aria-hidden="true" size={17} /> : null}</footer>
              </article>
            </div>;
          })}
        </div>
      </section>;
    })}
  </div>;
}

function ContractsView({
  boot,
  deal,
  viewMode,
  onViewModeChange,
  onNavigateToBusinessDeal,
  onNavigateToGlobalLedger,
  onOpen,
  onReload,
}: {
  boot: Bootstrap;
  deal?: TradeDeal;
  viewMode: ContractViewMode;
  onViewModeChange: (view: ContractViewMode) => void;
  onNavigateToBusinessDeal: (deal: TradeDeal, tab: BusinessMapTab) => void;
  onNavigateToGlobalLedger?: () => void;
  onOpen: (selection: Selection) => void;
  onReload: () => void;
}) {
  const openDelete = useDeleteResolution();
  const dealId = deal?.id;
  const scopedContracts = useMemo(() => dealId ? boot.legalContracts.filter((contract) => contract.dealId === dealId) : boot.legalContracts, [boot.legalContracts, dealId]);
  const scopedContractIds = useMemo(() => new Set(scopedContracts.map((contract) => contract.id)), [scopedContracts]);
  const scopedLinks = useMemo(() => dealId ? boot.contractLinks.filter((link) => scopedContractIds.has(link.purchaseContractId) && scopedContractIds.has(link.saleContractId)) : boot.contractLinks, [boot.contractLinks, dealId, scopedContractIds]);
  const scopedBoot = useMemo(() => dealId ? { ...boot, legalContracts: scopedContracts, contractLinks: scopedLinks } : boot, [boot, dealId, scopedContracts, scopedLinks]);
  const [selectedLinkId, setSelectedLinkId] = useState(scopedLinks[0]?.id ?? "");
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("all");
  const [direction, setDirection] = useState("all");
  const [businessPortfolioFilter, setBusinessPortfolioFilter] = useState("all");
  const [groupBy, setGroupBy] = useState<ContractGroupBy>("none");
  const [collapsedGroups, setCollapsedGroups] = useState<Set<string>>(() => new Set());
  const [actionMenu, setActionMenu] = useState<{ contract: LegalContract; point: { x: number; y: number }; initialFocus: boolean } | null>(null);
  const actionMenuRef = useRef<HTMLDivElement | null>(null);
  const actionMenuAnchorRef = useRef<HTMLElement | null>(null);
  const { confirm, confirmDialog } = useConfirmDialog();
  const deferred = useDeferredValue(query.trim().toLowerCase());
  useEffect(() => {
    if (scopedLinks.some((link) => link.id === selectedLinkId)) return;
    setSelectedLinkId(scopedLinks[0]?.id ?? "");
  }, [scopedLinks, selectedLinkId]);
  const rows = useMemo(() => scopedContracts.filter((row) => { const rowDeal = boot.deals.find((item) => item.id === row.dealId); return (!deferred || `${row.contractNumber} ${labelOfDeal(boot.deals, row.dealId)} ${labelOfContractProducts(boot.products, row, boot.deals)} ${labelOfParty(boot.parties, row.partyId)} ${labelOfOwnEntity(boot.ownEntities, row.ownEntityId)}`.toLowerCase().includes(deferred)) && (status === "all" || row.status === status) && (direction === "all" || row.direction === direction) && (businessPortfolioFilter === "all" || rowDeal?.businessPortfolioId === businessPortfolioFilter); }), [boot.deals, boot.ownEntities, boot.parties, boot.products, businessPortfolioFilter, deferred, direction, scopedContracts, status]);
  const groups = useMemo<ContractLedgerGroup[]>(() => {
    if (groupBy === "none") return [];
    const dealsById = new Map(boot.deals.map((deal) => [deal.id, deal]));
    const contractsById = new Map(scopedContracts.map((contract) => [contract.id, contract]));
    const visibleIds = new Set(rows.map((contract) => contract.id));
    if (groupBy === "relationship") {
      const linkedIds = new Set<string>();
      const relationshipGroups = scopedLinks.flatMap((link) => {
        const purchase = contractsById.get(link.purchaseContractId);
        const sale = contractsById.get(link.saleContractId);
        if (!purchase || !sale) return [];
        linkedIds.add(purchase.id);
        linkedIds.add(sale.id);
        const groupRows = [purchase, sale].filter((contract) => visibleIds.has(contract.id));
        return groupRows.length ? [{ key: `relationship:${link.id}`, label: `${purchase.contractNumber} ↔ ${sale.contractNumber}`, rows: groupRows }] : [];
      });
      const unboundRows = rows.filter((contract) => !linkedIds.has(contract.id));
      if (unboundRows.length) relationshipGroups.push({ key: "relationship:unbound", label: "尚未建立背靠背关系", rows: unboundRows });
      return relationshipGroups;
    }
    const grouped = new Map<string, ContractLedgerGroup>();
    for (const contract of rows) {
      const deal = dealsById.get(contract.dealId);
      if (groupBy === "product") {
        const productIds = contract.productIds?.length ? contract.productIds : deal?.productId ? [deal.productId] : [];
        const identities = productIds.length
          ? productIds.map((productId) => ({ key: productId, label: boot.products.find((product) => product.id === productId)?.name ?? "产品已不可见" }))
          : [{ key: "unbound", label: "未绑定产品" }];
        for (const identity of identities) {
          const key = `product:${identity.key}`;
          const current = grouped.get(key);
          if (current) current.rows.push(contract);
          else grouped.set(key, { key, label: identity.label, rows: [contract] });
        }
        continue;
      }
      const identity = groupBy === "customer"
        ? { key: deal?.customerGroupId ?? deal?.customerPartyId ?? "unbound", label: deal?.customerGroupName ?? deal?.customerName ?? "未绑定客户" }
        : { key: contract.ownEntityId, label: labelOfOwnEntity(boot.ownEntities, contract.ownEntityId) };
      const key = `${groupBy}:${identity.key}`;
      const current = grouped.get(key);
      if (current) current.rows.push(contract);
      else grouped.set(key, { key, label: identity.label, rows: [contract] });
    }
    return [...grouped.values()].sort((left, right) => left.label.localeCompare(right.label, "zh-CN"));
  }, [boot.deals, boot.ownEntities, boot.products, groupBy, rows, scopedContracts, scopedLinks]);
  const ledgerEntries = useMemo<ContractLedgerEntry[]>(() => groupBy === "none"
    ? rows.map((contract) => ({ kind: "contract" as const, key: contract.id, contract }))
    : groups.flatMap((group) => [
      { kind: "group" as const, group },
      ...(collapsedGroups.has(group.key) ? [] : group.rows.map((contract) => ({ kind: "contract" as const, key: `${group.key}:${contract.id}`, contract }))),
    ]), [collapsedGroups, groupBy, groups, rows]);
  const toggleGroup = (key: string) => setCollapsedGroups((current) => {
    const next = new Set(current);
    if (next.has(key)) next.delete(key);
    else next.add(key);
    return next;
  });
  const statusLabel: Record<LegalContract["status"], string> = { draft: "草稿", effective: "生效", terminated: "已终止", expired: "已到期", archived: "已归档" };
  const canOpenActions = boot.capabilities.manageContracts || boot.capabilities.uploadDocuments || boot.capabilities.settle;
  const closeActionMenu = useCallback((restoreFocus = true) => {
    if (!restoreFocus) actionMenuAnchorRef.current = null;
    setActionMenu(null);
  }, []);
  const openActionMenu = (contract: LegalContract, anchor: HTMLElement, event?: ReactMouseEvent<HTMLElement>, initialFocus = false) => {
    if (!canOpenActions) return;
    if (actionMenu?.contract.id === contract.id) { closeActionMenu(); return; }
    const rect = anchor.getBoundingClientRect();
    const pointerX = event && event.clientX > 0 ? event.clientX : rect.left;
    const pointerY = event && event.clientY > 0 ? event.clientY : rect.bottom;
    actionMenuAnchorRef.current = anchor;
    setActionMenu({ contract, point: { x: pointerX, y: pointerY }, initialFocus });
  };
  const activateContract = async (contract: LegalContract) => {
    closeActionMenu(false);
    const confirmed = await confirm({
      title: "确认完成合同录入",
      message: `确定合同“${contract.contractNumber}”已经核对完成吗？`,
      impact: ["完成后合同进入正式台账，系统会生成首个执行依据。", "主件和商业条款不完整时不会完成。"],
      confirmLabel: "确认完成录入",
    });
    if (!confirmed) return;
    try { await richerApi.activateLegalContract(contract.id); notify("合同录入已完成", "success"); onReload(); } catch (cause) { notify(errorMessage(cause), "error"); }
  };
  const deleteContract = (contract: LegalContract) => { closeActionMenu(false); openDelete({ kind: "contracts", id: contract.id, name: contract.contractNumber }); };
  const archiveContract = async (contract: LegalContract) => {
    closeActionMenu(false);
    const confirmed = await confirm({ title: "确认归档合同", message: `确定归档合同“${contract.contractNumber}”吗？`, impact: ["合同、修订、订单和对账历史会完整保留。", "归档后不能新增订单或执行依据，需要时可恢复归档。"], confirmLabel: "确认归档" });
    if (!confirmed) return;
    try { await richerApi.deactivateLegalContract(contract.id); notify("合同已归档", "success"); onReload(); } catch (cause) { notify(errorMessage(cause), "error"); }
  };
  const restoreContract = async (contract: LegalContract) => {
    closeActionMenu(false);
    const confirmed = await confirm({ title: "确认恢复归档合同", message: `确定恢复合同“${contract.contractNumber}”吗？`, impact: ["合同将重新进入有效台账。", "恢复不会改写既有修订、附件或执行证据。"], confirmLabel: "确认恢复" });
    if (!confirmed) return;
    try { await richerApi.activateLegalContract(contract.id); notify("合同已恢复", "success"); onReload(); } catch (cause) { notify(errorMessage(cause), "error"); }
  };
  const actionMenuContract = actionMenu?.contract ?? null;
  const actionMenuEntryStatus = actionMenuContract?.entryStatus ?? (actionMenuContract?.status === "draft" ? "draft" : "completed");
  const actionMenuDeal = actionMenuContract ? boot.deals.find((deal) => deal.id === actionMenuContract.dealId) : undefined;
  const lifecycleLocked = actionMenuDeal?.status !== "active";
  const actionMenuCanDelete = actionMenuContract ? ["draft", "effective", "archived"].includes(actionMenuContract.status) : false;
  const actionMenuMainDocument = actionMenuContract ? boot.documents.find((item) => item.linkedType === "legal_contract" && item.linkedId === actionMenuContract.id && item.documentKind === "main_contract" && item.isCurrent) : undefined;
  const actionMenuLinks = actionMenuContract ? scopedLinks.filter((link) => link.purchaseContractId === actionMenuContract.id || link.saleContractId === actionMenuContract.id) : [];
  const menu = <FloatingPopover
      anchorPoint={actionMenu?.point ?? { x: 0, y: 0 }}
      className="richer-contract-row-menu"
      contentRef={actionMenuRef}
      exclusiveGroup="richer-row-actions"
      id="richer-contract-row-menu"
      initialFocus={Boolean(actionMenu?.initialFocus)}
      label={actionMenuContract ? `合同 ${actionMenuContract.contractNumber} 操作` : "合同操作"}
      open={Boolean(actionMenuContract)}
      returnFocusRef={actionMenuAnchorRef}
      role="menu"
      width={400}
      onClose={closeActionMenu}
    >
      {actionMenuContract ? <>
      <div className="richer-contract-row-menu__header">
        <strong>合同操作</strong>
        <span>{actionMenuContract.direction === "purchase" ? "采购合同" : "销售合同"} · {statusLabel[actionMenuContract.status]}</span>
      </div>
      <div className="richer-contract-row-menu__actions">
        {!lifecycleLocked && boot.capabilities.manageContracts ? <Button role="menuitem" variant="secondary" onClick={() => { const contract = actionMenuContract; closeActionMenu(false); onOpen({ kind: "contractLink", contract }); }}>建立背靠背关系</Button> : null}
        {!lifecycleLocked && boot.capabilities.manageContracts && actionMenuContract.status !== "archived" && actionMenuContract.status !== "terminated" ? <Button role="menuitem" variant="secondary" onClick={() => { const contract = actionMenuContract; closeActionMenu(false); onOpen({ kind: "contractRevision", contract }); }}>{actionMenuEntryStatus === "draft" ? "编辑合同草稿" : "编辑正式合同"}</Button> : null}
        {!lifecycleLocked && boot.capabilities.manageContracts && actionMenuContract.status === "effective" && actionMenuEntryStatus === "completed" ? <Button role="menuitem" variant="secondary" onClick={() => { const contract = actionMenuContract; closeActionMenu(false); onOpen({ kind: "executionBasis", contract }); }}>新增独立执行依据</Button> : null}
        {!lifecycleLocked && boot.capabilities.manageContracts && actionMenuContract.status === "effective" && actionMenuEntryStatus === "completed" && (actionMenuContract.executionBases ?? []).some((basis) => basis.entryStatus === "completed") ? <Button role="menuitem" variant="secondary" onClick={() => { const contract = actionMenuContract; const executionBasis = (actionMenuContract.executionBases ?? []).find((basis) => basis.entryStatus === "completed"); closeActionMenu(false); onOpen({ kind: "executionBasis", contract, executionBasis }); }}>从指定日期调整价格</Button> : null}
        {!lifecycleLocked && boot.capabilities.settle && actionMenuEntryStatus === "completed" && (actionMenuContract.legalEvents ?? []).length === 0 ? <Button role="menuitem" variant="secondary" onClick={() => { const contract = actionMenuContract; closeActionMenu(false); onOpen({ kind: "legalEvent", contract }); }}>登记终止 / 解约</Button> : null}
        {!lifecycleLocked && boot.capabilities.settle && actionMenuEntryStatus === "completed" ? <Button role="menuitem" variant="secondary" onClick={() => { const contract = actionMenuContract; closeActionMenu(false); onOpen({ kind: "contractAmount", contract }); }}>登记合同额外金额</Button> : null}
        {!lifecycleLocked && boot.capabilities.uploadDocuments && (!actionMenuMainDocument || boot.capabilities.manageContracts) && actionMenuContract.status !== "archived" && actionMenuContract.status !== "terminated" ? <Button role="menuitem" variant="secondary" onClick={() => { const contract = actionMenuContract; const document = actionMenuMainDocument; closeActionMenu(false); onOpen(document ? { kind: "contractRevision", contract, document } : { kind: "contractFile", contract }); }}>{actionMenuMainDocument ? "更新正式合同文件" : "上传正式合同文件"}</Button> : null}
        {!lifecycleLocked && boot.capabilities.uploadDocuments ? <Button role="menuitem" variant="secondary" onClick={() => { const contract = actionMenuContract; closeActionMenu(false); onOpen({ kind: "document", contract }); }}>上传订单、对账单及其他附件</Button> : null}
      </div>
      {actionMenuLinks.length ? <div className="richer-contract-row-menu__links">
        <strong>背靠背关系</strong>
        {actionMenuLinks.map((link) => {
          const counterpartId = actionMenuContract.direction === "purchase" ? link.saleContractId : link.purchaseContractId;
          const counterpart = boot.legalContracts.find((contract) => contract.id === counterpartId);
          return <div key={link.id}><span>{counterpart?.contractNumber ?? "对向合同"}</span>{!lifecycleLocked && boot.capabilities.manageContracts ? <Button role="menuitem" variant="danger" onClick={async () => {
            closeActionMenu(false);
            openDelete({ kind: "contractLinks", id: link.id, name: `${actionMenuContract.contractNumber} / ${counterpart?.contractNumber ?? "对向合同"}` });
          }}>解除关系</Button> : null}</div>;
        })}
      </div> : null}
      <div className="richer-contract-row-menu__lifecycle">
        <strong>合同状态</strong>
        {lifecycleLocked ? <p>所属业务已归档，合同只读。</p> : actionMenuContract.status === "terminated" ? <p>终止或解约合同属于法律历史，不能删除。</p> : actionMenuEntryStatus === "draft" ? <p>草稿可直接编辑；没有财务证据时可以删除。</p> : <p>正式合同可归档并保留历史；没有财务证据时也可永久删除。</p>}
        {!lifecycleLocked && !boot.capabilities.settle && actionMenuEntryStatus === "draft" ? <p>完成合同录入由财务或管理员操作。</p> : null}
        <div>
          {!lifecycleLocked && boot.capabilities.settle && actionMenuEntryStatus === "draft" ? <Button role="menuitem" variant="primary" onClick={() => void activateContract(actionMenuContract)}>完成合同录入</Button> : null}
          {!lifecycleLocked && boot.capabilities.settle && actionMenuContract.status === "effective" ? <Button icon={<Archive size={15} />} role="menuitem" variant="secondary" onClick={() => void archiveContract(actionMenuContract)}>归档合同</Button> : null}
          {!lifecycleLocked && boot.capabilities.settle && actionMenuContract.status === "archived" ? <Button icon={<RefreshCw size={15} />} role="menuitem" variant="secondary" onClick={() => void restoreContract(actionMenuContract)}>恢复归档合同</Button> : null}
          {!lifecycleLocked && actionMenuCanDelete && boot.capabilities.manageContracts ? <Button icon={<Trash2 size={15} />} role="menuitem" variant="danger" onClick={() => void deleteContract(actionMenuContract)}>删除合同</Button> : null}
        </div>
      </div>
      </> : null}
    </FloatingPopover>;
  const canCreateContract = Boolean(deal && deal.status === "active" && boot.capabilities.manageContracts);
  const viewSwitch = deal ? <div className="richer-segmented-control" role="group" aria-label={deal ? "当前业务合同视图" : "合同台账视图"}><button aria-pressed={viewMode === "calendar"} className={viewMode === "calendar" ? "is-active" : ""} type="button" onClick={() => onViewModeChange("calendar")}><CalendarRange aria-hidden="true" size={15} />价格时间轴</button><button aria-pressed={viewMode === "ledger"} className={viewMode === "ledger" ? "is-active" : ""} type="button" onClick={() => onViewModeChange("ledger")}><List aria-hidden="true" size={15} />{deal ? "合同清单" : "明细台账"}</button></div> : null;
  if (deal) {
    const closure = deal.contractClosureStatus;
    const executablePurchase = scopedContracts.find((contract) => contract.direction === "purchase" && contract.executionStatus === "executable");
    const directionNextAction = (direction: "purchase" | "sale") => {
      const directionLabel = direction === "purchase" ? "采购" : "销售";
      const contracts = scopedContracts.filter((contract) => contract.direction === direction && contract.status !== "archived" && contract.status !== "terminated" && contract.status !== "expired");
      const completed = contracts.filter((contract) => contract.entryStatus === "completed" && contract.status === "effective");
      const withoutMainDocument = completed.find((contract) => !boot.documents.some((document) => document.linkedType === "legal_contract" && document.linkedId === contract.id && document.documentKind === "main_contract" && document.isCurrent));
      if (withoutMainDocument) return { label: `上传${directionLabel}正式合同`, run: () => onOpen({ kind: "contractFile" as const, contract: withoutMainDocument }) };
      const withoutBasis = completed.find((contract) => contract.executionStatus === "no_basis");
      if (withoutBasis) return { label: `新增${directionLabel}执行依据`, run: () => onOpen({ kind: "executionBasis" as const, contract: withoutBasis }) };
      const withoutCurrentPrice = completed.find((contract) => contract.executionStatus === "no_current_price");
      if (withoutCurrentPrice) {
        const today = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
        const currentBasis = (withoutCurrentPrice.executionBases ?? []).find((basis) => basis.entryStatus === "completed" && (!basis.validFrom || basis.validFrom <= today) && (!basis.validTo || basis.validTo >= today) && (basis.remainingQuantity === null || Number(basis.remainingQuantity) > 0));
        if (currentBasis) return { label: `补充${directionLabel}当前价格`, run: () => onOpen({ kind: "executionBasis" as const, contract: withoutCurrentPrice, executionBasis: currentBasis }) };
        return { label: `新增${directionLabel}执行依据`, run: () => onOpen({ kind: "executionBasis" as const, contract: withoutCurrentPrice }) };
      }
      const exhausted = completed.find((contract) => contract.executionStatus === "quantity_exhausted");
      if (exhausted) return { label: `补充${directionLabel}执行依据`, run: () => onOpen({ kind: "executionBasis" as const, contract: exhausted }) };
      const draft = contracts.find((contract) => contract.entryStatus === "draft" || contract.status === "draft");
      if (draft) return { label: `完善${directionLabel}合同`, run: () => onOpen({ kind: "contractRevision" as const, contract: draft }) };
      return null;
    };
    const primaryAction = canCreateContract ? (() => {
      if (closure?.directions.purchase.status === "missing") return { label: "新增采购合同", run: () => onOpen({ kind: "legalContract" as const, deal, contractDirection: "purchase" as const }) };
      if (closure?.directions.sale.status === "missing") return { label: "新增销售合同", run: () => onOpen({ kind: "legalContract" as const, deal, contractDirection: "sale" as const }) };
      if (closure?.directions.purchase.status === "recorded_not_currently_usable") {
        const action = directionNextAction("purchase");
        if (action) return action;
      }
      if (closure?.directions.sale.status === "recorded_not_currently_usable") {
        const action = directionNextAction("sale");
        if (action) return action;
      }
      if (closure?.directions.purchase.status === "currently_usable" && closure.directions.sale.status === "currently_usable" && closure.relationship === "unlinked" && executablePurchase) return { label: "建立背靠背关系", run: () => onOpen({ kind: "contractLink" as const, contract: executablePurchase, requireExecutableCounterpart: true }) };
      return { label: "新增合同", run: () => onOpen({ kind: "legalContract" as const, deal }) };
    })() : null;
    return <Stack>
      <section className="richer-scoped-contracts" aria-labelledby="richer-scoped-contracts-title">
        <header className="richer-scoped-contracts__header"><div><span className="richer-eyebrow">合同闭环</span><h2 id="richer-scoped-contracts-title">当前业务合同</h2><p>先判断采购、销售与背靠背关系是否可执行，再处理具体合同。</p></div>{primaryAction ? <Button icon={primaryAction.label.startsWith("新增") ? <Plus size={15} /> : <ArrowRight size={15} />} variant="primary" onClick={primaryAction.run}>{primaryAction.label}</Button> : null}</header>
        <div className="richer-scoped-contracts__toolbar">{viewSwitch}{onNavigateToGlobalLedger ? <TextAction onClick={onNavigateToGlobalLedger}>跨业务查询全部合同</TextAction> : null}</div>
        <ContractClosureSummary status={deal.contractClosureStatus} />
        {viewMode === "calendar" ? <ContractPriceCalendar boot={scopedBoot} selectedLinkId={selectedLinkId} onSelectLink={setSelectedLinkId} onOpen={onOpen} /> : <>
          <div className="richer-scoped-contracts__filters"><ChoiceSelectControl label="状态" options={[{ value: "all", label: "全部状态" }, { value: "draft", label: "草稿" }, { value: "effective", label: "生效" }, { value: "terminated", label: "已终止" }, { value: "expired", label: "已到期" }, { value: "archived", label: "已归档" }]} selectedValues={[status]} onSelectedValuesChange={(values) => setStatus(values[0] ?? "all")} sortOptions={false} /><ChoiceSelectControl label="方向" options={[{ value: "all", label: "全部方向" }, { value: "purchase", label: "采购合同" }, { value: "sale", label: "销售合同" }]} selectedValues={[direction]} onSelectedValuesChange={(values) => setDirection(values[0] ?? "all")} sortOptions={false} /></div>
          {rows.length ? <BusinessContractCards boot={boot} contracts={rows} canOpenActions={canOpenActions} activeContractId={actionMenu?.contract.id} onOpenActions={openActionMenu} /> : <EmptyState title={scopedContracts.length ? "没有匹配的合同" : "当前业务暂无合同"} message={scopedContracts.length ? "调整筛选条件。" : "新增采购或销售合同后，可建立背靠背关系。"} />}
          {menu}
        </>}
      </section>
      {confirmDialog}
    </Stack>;
  }
  const viewActions = <div className="richer-header-tools">{viewSwitch}</div>;
  return (
    <Stack>
      <Panel title={deal ? "当前业务合同" : "合同台账"} titleHint={viewMode === "calendar" ? "像甘特图一样并排查看采购、销售价格的生效区间；色块不表示订单进度。" : deal ? "在当前业务中查看合同；点击合同记录可编辑、补资料、建立关系或管理状态。" : "点击合同记录可编辑、归档，或在无业务证据时删除。"} actions={viewActions}>
        {viewMode === "calendar" ? <ContractPriceCalendar boot={scopedBoot} selectedLinkId={selectedLinkId} onSelectLink={setSelectedLinkId} onOpen={onOpen} /> : <>
        <div className="richer-filters richer-contract-filters">
          {!deal ? <SearchField ariaLabel="搜索合同" placeholder="搜索合同编号、业务或相对方" value={query} onValueChange={setQuery} /> : null}
          <ChoiceSelectControl label="状态" options={[{ value: "all", label: "全部状态" }, { value: "draft", label: "草稿" }, { value: "effective", label: "生效" }, { value: "terminated", label: "已终止" }, { value: "expired", label: "已到期" }, { value: "archived", label: "已归档" }]} selectedValues={[status]} onSelectedValuesChange={(values) => setStatus(values[0] ?? "all")} sortOptions={false} />
          <ChoiceSelectControl label="方向" options={[{ value: "all", label: "全部方向" }, { value: "purchase", label: "上游合同" }, { value: "sale", label: "下游合同" }]} selectedValues={[direction]} onSelectedValuesChange={(values) => setDirection(values[0] ?? "all")} sortOptions={false} />
          {!deal ? <ChoiceSelectControl label="业务组" allLabel="全部业务组" options={businessPortfolioFilterOptions(boot)} selectedValues={businessPortfolioFilter === "all" ? [] : [businessPortfolioFilter]} onSelectedValuesChange={(values) => setBusinessPortfolioFilter(values[0] || "all")} sortOptions={false} /> : null}
          {!deal ? <ChoiceSelectControl label="分组方式" options={CONTRACT_GROUP_OPTIONS} selectedValues={[groupBy]} onSelectedValuesChange={(values) => setGroupBy((values[0] as ContractGroupBy) ?? "none")} sortOptions={false} /> : null}
        </div>
        <p className="richer-ledger-description">{rows.length} 份合同 · 先看相对方、采销方向和执行状态；点击记录处理合同，进入业务查看价格、订单及对账。</p>
        <Table className="richer-contract-table" label={deal ? "当前业务合同" : "合同台账"}>
          <thead><tr><th>合同编号</th>{!deal ? <th>业务</th> : null}<th>我方抬头 / 相对方</th><th>方向</th><th>采销关系</th><th>合同条款</th><th>履行区间</th><th>录入 / 法律 / 执行</th><th>资料与修订</th></tr></thead>
          <tbody>{rows.length === 0 ? <TableEmptyState colSpan={deal ? 8 : 9} title={scopedContracts.length ? "没有匹配的合同" : deal ? "当前业务暂无合同" : "暂无合同"} message={scopedContracts.length ? "调整筛选条件。" : "新增采购或销售合同后，可建立背靠背关系。"} /> : ledgerEntries.map((entry) => {
            if (entry.kind === "group") {
              const collapsed = collapsedGroups.has(entry.group.key);
              return <tr className="richer-contract-group-row" key={entry.group.key}><td colSpan={deal ? 8 : 9}><button aria-expanded={!collapsed} aria-label={`${collapsed ? "展开" : "收起"}${entry.group.label}分组`} type="button" onClick={() => toggleGroup(entry.group.key)}>{collapsed ? <ChevronRight size={16} /> : <ChevronDown size={16} />}<strong>{entry.group.label}</strong><span>{entry.group.rows.length} 份合同</span></button></td></tr>;
            }
            const row = entry.contract;
            const documents = boot.documents.filter((item) => item.linkedType === "legal_contract" && item.linkedId === row.id);
            const currentMain = documents.find((item) => item.documentKind === "main_contract" && item.isCurrent);
            const completeCommercialTerms = hasCompleteCommercialTerms(row);
            const contractStructure = row.contractStructure === "framework" ? "框架合同" : "完整合同";
            const entryStatus = row.entryStatus ?? (row.status === "draft" ? "draft" : "completed");
            const dateStatus = row.dateStatus ?? (row.status === "effective" ? "active" : row.status === "expired" ? "expired" : row.status === "terminated" ? "terminated" : "active");
            const executionStatus = row.executionStatus ?? (row.status === "effective" ? "executable" : "stopped");
            const readiness = entryStatus !== "draft"
              ? { label: CONTRACT_EXECUTION_STATUS_LABELS[executionStatus], tone: executionStatus === "executable" ? "positive" as const : executionStatus === "stopped" ? "neutral" as const : "warning" as const }
              : !currentMain
                ? { label: "缺正式合同文件", tone: "critical" as const }
                : !completeCommercialTerms
                  ? { label: "待补商业条款", tone: "warning" as const }
                  : { label: "待财务启用", tone: "warning" as const };
            const unboundDocuments = documents.filter((document) => !document.contractRevisionId);
            const links = boot.contractLinks.filter((link) => link.purchaseContractId === row.id || link.saleContractId === row.id);
            return <tr
              aria-controls={actionMenu?.contract.id === row.id ? "richer-contract-row-menu" : undefined}
              aria-expanded={canOpenActions ? actionMenu?.contract.id === row.id : undefined}
              aria-haspopup={canOpenActions ? "menu" : undefined}
              aria-label={canOpenActions ? `打开合同 ${row.contractNumber} 操作` : undefined}
              className="richer-contract-ledger-row"
              data-actionable={canOpenActions ? true : undefined}
              data-menu-open={actionMenu?.contract.id === row.id ? true : undefined}
              key={entry.key}
              onClick={canOpenActions ? (event) => {
                if ((event.target as HTMLElement).closest("button, a, input, summary, details")) return;
                openActionMenu(row, event.currentTarget, event);
              } : undefined}
              onKeyDown={canOpenActions ? (event) => {
                if (event.target !== event.currentTarget || (event.key !== "Enter" && event.key !== " ")) return;
                event.preventDefault();
                openActionMenu(row, event.currentTarget, undefined, true);
              } : undefined}
              tabIndex={canOpenActions ? 0 : undefined}
            >
              <td><strong>{row.contractNumber}</strong><br /><span className="richer-cell-muted">更新于 {formatBusinessDate(row.updatedAt)}</span></td>
              {!deal ? <td>{(() => { const rowDeal = boot.deals.find((item) => item.id === row.dealId); return rowDeal ? <>{dealBusinessPath(boot, rowDeal)}<br /><TextAction onClick={() => onNavigateToBusinessDeal(rowDeal, "contracts")}>进入业务</TextAction><br /><span className="richer-cell-muted">产品：{labelOfContractProducts(boot.products, row, boot.deals)}</span></> : labelOfDeal(boot.deals, row.dealId); })()}</td> : null}
              <td>{labelOfOwnEntity(boot.ownEntities, row.ownEntityId)}<br /><span className="richer-cell-muted">{labelOfParty(boot.parties, row.partyId)}</span></td>
              <td>{row.direction === "purchase" ? "采购合同" : "销售合同"}</td>
              <td>{links.length ? <ul className="richer-evidence-list">{links.map((link) => {
                const counterpartId = row.direction === "purchase" ? link.saleContractId : link.purchaseContractId;
                const counterpart = boot.legalContracts.find((contract) => contract.id === counterpartId);
                return <li key={link.id}><strong>{counterpart?.contractNumber ?? "合同已不可见"}</strong></li>;
              })}</ul> : <span className="richer-cell-muted">尚未关联</span>}</td>
              <td><Status tone={row.contractStructure === "framework" ? "warning" : "neutral"}>{contractStructure}</Status><br />{row.quantity ? row.pricingMode === "total_amount" ? `${formatQuantity(row.quantity)} ${row.quantityUnit ?? ""} · 总价 ${formatAmount(row.totalAmount, row.currency ?? "CNY")}` : `${formatQuantity(row.quantity)} ${row.quantityUnit ?? ""} × ${formatAmount(row.unitPrice, row.currency ?? "CNY")}` : "合同正文未约定价格"}<br /><span className="richer-cell-muted">{row.quantity ? <>增值税率 {row.taxRate ? `${row.taxRate}%` : "—"} · {row.direction === "purchase" ? "付款账期" : "回款账期"} {row.paymentDays ?? "—"} 天 · {row.priceBasis === "delivered" ? "到货价" : row.priceBasis === "ex_works" ? "出厂价" : "—"}</> : "完成录入后，通过执行依据维护报价"}</span></td>
              <td>{row.executionStartDate || "—"} 至 {row.executionEndDate || "—"}</td>
              <td><Status tone={entryStatus === "completed" ? "positive" : "warning"}>{CONTRACT_ENTRY_STATUS_LABELS[entryStatus]}</Status><br /><Status tone={dateStatus === "active" ? "positive" : dateStatus === "pending" ? "warning" : "neutral"}>{CONTRACT_DATE_STATUS_LABELS[dateStatus]}</Status><br /><Status tone={readiness.tone}>{readiness.label}</Status>{row.scheduledLegalEvent ? <><br /><span className="richer-cell-muted">{row.scheduledLegalEvent.lastExecutableDate} 后停止</span></> : null}</td>
              <td><details><summary>资料链 · 合同 v{row.currentRevision} · {documents.length} 份资料</summary><ol className="richer-evidence-list richer-contract-evidence-chain">{row.revisions.map((revision) => {
                const revisionDocuments = documents.filter((document) => document.contractRevisionId === revision.id);
                return <li key={revision.id}><strong>v{revision.revisionNumber} · {revision.changeReason || "合同修订"}</strong><span> · {formatBusinessDate(revision.createdAt)}</span>{revisionDocuments.length ? <ul>{revisionDocuments.map((document) => <li key={document.id}><button className="richer-link-button" type="button" onClick={() => void downloadDocument(document)}>{document.documentKind === "main_contract" ? "主件" : document.documentKind === "quotation" ? "报价单" : document.documentKind === "addendum" ? "补充协议" : document.documentKind === "order" ? "确认订单" : "附件"} · 关联合同 v{revision.revisionNumber} · {document.fileName}{document.isCurrent ? "（当前）" : ""}</button></li>)}</ul> : <div className="richer-cell-muted">本修订暂无关联文件</div>}</li>;
              })}{unboundDocuments.length ? <li><strong>未绑定修订的历史资料</strong><ul>{unboundDocuments.map((document) => <li key={document.id}><button className="richer-link-button" type="button" onClick={() => void downloadDocument(document)}>{document.documentKind === "main_contract" ? "主件" : document.documentKind === "quotation" ? "报价单" : document.documentKind === "addendum" ? "补充协议" : document.documentKind === "order" ? "确认订单" : "附件"} · 未绑定合同修订 · {document.fileName}{document.isCurrent ? "（当前）" : ""}</button></li>)}</ul></li> : null}{(row.executionBases ?? []).length ? <li><strong>执行依据</strong><ul>{(row.executionBases ?? []).map((basis) => <li key={basis.id}>{basis.basisNumber} · {basis.entryStatus === "draft" ? "草稿" : basis.entryStatus === "applied" ? "已形成价格变更" : `剩余 ${formatQuantity(basis.remainingQuantity ?? undefined)} ${basis.quantityUnit ?? ""}`} · {basis.priceIntervals.length} 个价格区间</li>)}</ul></li> : null}{(row.amountItems ?? []).length ? <li><strong>额外金额</strong><ul>{(row.amountItems ?? []).map((item) => <li key={item.id}>{item.reason} · {formatAmount(item.amount, item.currency)} · {item.status}</li>)}</ul></li> : null}</ol></details></td>
            </tr>;
          })}</tbody>
        </Table>
        {menu}
        </>}
        {deal && onNavigateToGlobalLedger ? <PageActions><Button onClick={onNavigateToGlobalLedger}>跨业务查询全部合同</Button></PageActions> : null}
      </Panel>
      {confirmDialog}
    </Stack>
  );
}
function SettlementsView({
  boot,
  onNavigateToBusinessDeal,
  onOpen,
  onReload,
}: {
  boot: Bootstrap;
  onNavigateToBusinessDeal: (deal: TradeDeal, tab: BusinessMapTab) => void;
  onOpen: (selection: Selection) => void;
  onReload: () => void;
}) {
  const writable = boot.capabilities.settle;
  const [query, setQuery] = useState("");
  const [businessPortfolioId, setBusinessPortfolioId] = useState("");
  const deferredQuery = useDeferredValue(query.trim().toLowerCase());
  const dealsById = useMemo(() => new Map(boot.deals.map((deal) => [deal.id, deal])), [boot.deals]);
  const periods = useMemo(() => boot.settlementPeriods.filter((period) => { const deal = dealsById.get(period.dealId); return (!businessPortfolioId || deal?.businessPortfolioId === businessPortfolioId) && (!deferredQuery || `${deal ? dealBusinessPath(boot, deal) : period.dealId} ${period.periodStart} ${period.periodEnd}`.toLowerCase().includes(deferredQuery)); }), [boot, businessPortfolioId, dealsById, deferredQuery]);
  return (
    <Stack>
      <Panel title={writable ? "上下游对账规则" : "上下游对账进度"}>
        <p className="richer-guidance">
          {writable
            ? "逐行确认后锁定期间；更正需先重开。"
            : "仅查看本人业务；操作由财务或管理员完成。"}
        </p>
      </Panel>
      <Panel title="合同额外金额" titleHint="与订单单价、合同原金额分开对账。">
        {(boot.legalContracts.flatMap((contract) => (contract.amountItems ?? []).map((item) => ({ contract, item })))).length ? <Table label="合同额外金额对账明细"><thead><tr><th>合同</th><th>发生日期</th><th>类型 / 原因</th><th>应收应付影响</th><th>金额</th><th>状态</th><th>关联</th></tr></thead><tbody>{boot.legalContracts.flatMap((contract) => (contract.amountItems ?? []).map((item) => <tr key={item.id}><td>{contract.contractNumber}</td><td>{formatBusinessDate(item.occurredOn)}</td><td>{item.reason}</td><td>{item.financialEffect === "increase_receivable" ? "增加应收" : item.financialEffect === "decrease_receivable" ? "减少应收" : item.financialEffect === "increase_payable" ? "增加应付" : "减少应付"}</td><td>{formatAmount(item.amount, item.currency)}</td><td>{item.status === "expected" ? "预计" : item.status === "confirmed" ? "已确认" : item.status === "received" ? "已收款" : "已付款"}</td><td>{item.settlementPeriodId ? `对账期 ${labelOfSettlementPeriod(boot.settlementPeriods, item.settlementPeriodId)}` : item.executionId ? `订单 ${labelOfExecution(boot.executions, item.executionId, boot.deals)}` : "待关联"}</td></tr>))}</tbody></Table> : <EmptyState title="暂无合同额外金额" message="补偿、违约金、价差或折让登记后，会在这里独立对账。" />}
      </Panel>
      <Panel
        title="对账单周期"
        titleHint="应收、应付分别建期；每期可附多份资料。"
      >
        <div className="richer-filters"><SearchField ariaLabel="搜索对账" placeholder="搜索业务路径或期间" value={query} onValueChange={setQuery} /><ChoiceSelectControl label="业务组" allLabel="全部业务组" options={businessPortfolioFilterOptions(boot)} selectedValues={businessPortfolioId ? [businessPortfolioId] : []} onSelectedValuesChange={(values) => setBusinessPortfolioId(values[0] ?? "")} sortOptions={false} /></div>
        <Table label="结算周期">
          <thead>
            <tr>
              <th>业务</th>
              <th>方向</th>
              <th>期间</th>
              <th>状态</th>
              <th>修订与逐行证据</th>
              <th>操作</th>
            </tr>
          </thead>
          <tbody>
            {periods.length === 0 ? (
              <TableEmptyState
                colSpan={6}
                title="暂无结算周期"
                message={writable ? "按合同和应收/应付方向建立期间。" : "暂无本人业务的结算周期。"}
              />
            ) : periods.map((row) => {
              const currency = boot.deals.find((deal) => deal.id === row.dealId)?.currency;
              return (
              <tr key={row.id}>
                <td>{(() => { const deal = boot.deals.find((item) => item.id === row.dealId); return deal ? <>{dealBusinessPath(boot, deal)}<br /><TextAction onClick={() => onNavigateToBusinessDeal(deal, "settlements")}>进入业务</TextAction><br /><span className="richer-cell-muted">{row.contractId ? boot.legalContracts.find((contract) => contract.id === row.contractId)?.contractNumber ?? "合同已不可见" : "历史对账（未关联合同）"}</span></> : labelOfDeal(boot.deals, row.dealId); })()}</td>
                <td>{row.direction === "receivable" ? "下游对账（应收）" : "上游对账（应付）"}</td>
                <td>
                  {row.periodStart} 至 {row.periodEnd}
                </td>
                <td>
                  <Status
                    tone={row.status === "confirmed" ? "positive" : "warning"}
                  >
                    {SETTLEMENT_STATUS_LABELS[row.status]}
                  </Status>
                </td>
                <td>
                  {row.revisions.length
                    ? row.revisions.map((revision) => (
                        <details key={revision.id}>
                          <summary>
                            v{revision.revisionNumber} ·{" "}
                            {formatAmount(revision.totalConfirmedAmount, currency)} ·{" "}
                            {labelOfOwner(boot, revision.confirmedByAuthUserId)} ·{" "}
                            {formatBusinessDate(revision.confirmedAt)}
                          </summary>
                          <ul className="richer-evidence-list">
                            {revision.lines.map((line) => (
                              <li key={line.id}>
                                {labelOfExecution(boot.executions, line.executionId, boot.deals)}
                                ：预估 {formatAmount(line.estimatedAmount, currency)} /
                                确认 {formatAmount(line.confirmedAmount, currency)} / 调整{" "}
                                {formatAmount(line.adjustmentAmount, currency)}
                              </li>
                            ))}
                          </ul>
                        </details>
                      ))
                    : "尚未生成确认修订"}
                </td>
                <td>
                  {writable ? (
                    <TableActions>
                      {row.status === "open" || row.status === "reopened" ? (
                        <TextAction
                          onClick={async () => {
                            try {
                              await richerApi.markSettlementUnderReview(row.id);
                              notify("已提交核对", "success");
                              onReload();
                            } catch (cause) {
                              notify(errorMessage(cause), "error");
                            }
                          }}
                        >
                          提交核对
                        </TextAction>
                      ) : null}
                      {row.status === "under_review" ? (
                        <TextAction
                          onClick={() =>
                            onOpen({ kind: "confirm", period: row })
                          }
                        >
                          确认
                        </TextAction>
                      ) : null}
                      {row.status === "confirmed" ? (
                        <TextAction
                          onClick={() =>
                            onOpen({ kind: "reopen", period: row })
                          }
                        >
                          重开
                        </TextAction>
                      ) : null}
                      {row.status === "reopened" ? (
                        <TextAction
                          onClick={() =>
                            onOpen({ kind: "adjustment", period: row })
                          }
                        >
                          新增调整
                        </TextAction>
                      ) : null}
                      {boot.capabilities.uploadDocuments ? <TextAction onClick={() => onOpen({ kind: "document", period: row })}>上传对账单备份</TextAction> : null}
                    </TableActions>
                  ) : boot.capabilities.uploadDocuments ? (
                    <TextAction onClick={() => onOpen({ kind: "document", period: row })}>上传对账单备份</TextAction>
                  ) : (
                    <span className="richer-cell-muted">只读</span>
                  )}
                </td>
              </tr>
            );})}
          </tbody>
        </Table>
      </Panel>
    </Stack>
  );
}
const CONTRACT_ATTENTION_LABELS: Record<ContractClosureStatus["reasonCodes"][number], string> = {
  purchase_contract_missing: "缺采购合同",
  sale_contract_missing: "缺销售合同",
  purchase_contract_not_currently_usable: "采购合同暂不可执行",
  sale_contract_not_currently_usable: "销售合同暂不可执行",
  contract_relationship_missing: "待建立采销关系",
  linked_contracts_not_currently_executable: "采销关系暂不可执行",
};
const CASH_COMPONENT_LABELS: Record<ReportingSummary["estimatedPeakCashOccupation"]["excludedComponents"][number]["component"], string> = {
  purchase_cost: "采购付款",
  sales_receipt: "销售回款",
  freight: "运费",
  direct_cost: "其他费用",
  contract_amount: "合同额外金额",
  non_cny: "非人民币业务",
};

function attentionLabelsForDeal(deal: TradeDeal, rows: PortfolioHealthRow[]) {
  const labels = (deal.contractClosureStatus?.reasonCodes ?? []).map((code) => CONTRACT_ATTENTION_LABELS[code]);
  const health = businessHealthByDeal(rows).get(deal.id);
  if (health === "loss") labels.push("预计亏损");
  if (health === "thin") labels.push("预计毛利偏低");
  if (rows.some((row) => row.dealId === deal.id && row.cashOccupation.coverage !== "complete")) labels.push("收付日期待补充");
  return [...new Set(labels)];
}

function Reports({
  boot,
  onNavigateToBusinessDeal,
}: {
  boot: Bootstrap;
  onNavigateToBusinessDeal: (deal: TradeDeal, tab: BusinessMapTab) => void;
}) {
  const [filters, setFilters] = useState({ customerGroupId: "", productId: "", month: "" });
  const [reporting, setReporting] = useState(boot.reporting);
  const [loading, setLoading] = useState(false);
  const [appliedFilterKey, setAppliedFilterKey] = useState("");
  const [loadFailure, setLoadFailure] = useState<{ filterKey: string; message: string } | null>(null);
  const [retryNonce, setRetryNonce] = useState(0);
  const filterKey = filters.customerGroupId || filters.productId || filters.month ? [filters.customerGroupId, filters.productId, filters.month].join("|") : "";
  useEffect(() => {
    if (!filters.customerGroupId && !filters.productId && !filters.month) {
      setReporting(boot.reporting);
      setAppliedFilterKey("");
      setLoading(false);
      setLoadFailure(null);
      return;
    }
    let cancelled = false;
    const requestFilters = { customerGroupId: filters.customerGroupId, productId: filters.productId, month: filters.month };
    const requestFilterKey = [requestFilters.customerGroupId, requestFilters.productId, requestFilters.month].join("|");
    setLoading(true);
    setLoadFailure(null);
    void richerApi.reporting(requestFilters).then((next) => {
      if (!cancelled) {
        setReporting(next);
        setAppliedFilterKey(requestFilterKey);
      }
    }).catch((cause: unknown) => {
      if (!cancelled) setLoadFailure({ filterKey: requestFilterKey, message: errorMessage(cause) });
    }).finally(() => {
      if (!cancelled) setLoading(false);
    });
    return () => { cancelled = true; };
  }, [boot.reporting, filters.customerGroupId, filters.productId, filters.month, retryNonce]);
  const customerOptions = [...new Map(boot.deals.filter((deal) => deal.customerGroupId && deal.customerGroupName).map((deal) => [deal.customerGroupId!, deal.customerGroupName!])).entries()].map(([value, label]) => ({ value, label }));
  const productOptions = [...new Map(boot.deals.filter((deal) => deal.productId && deal.productName).map((deal) => [deal.productId!, `${deal.category} · ${deal.productName!}`])).entries()].map(([value, label]) => ({ value, label }));
  const monthOptions = [...new Set(boot.executions.map((execution) => formatBusinessDate(execution.executionDate).slice(0, 7)).filter(Boolean))].sort().reverse().map((value) => ({ value, label: value }));
  const activeFilterLabels = [filters.customerGroupId ? customerOptions.find((option) => option.value === filters.customerGroupId)?.label : "", filters.productId ? productOptions.find((option) => option.value === filters.productId)?.label : "", filters.month].filter(Boolean);
  const loadError = loadFailure?.filterKey === filterKey ? loadFailure.message : "";
  const pending = loading || (!loadError && appliedFilterKey !== filterKey);
  const resultsReady = analysisResultsAreCurrent({ loading: pending, loadError, appliedFilterKey, filterKey });
  const peakCash = reporting.estimatedPeakCashOccupation;
  const reportedDealIds = new Set(reporting.portfolio.map((row) => row.dealId));
  const attentionDeals = boot.deals
    .filter((deal) => deal.status !== "closed")
    .filter((deal) => !filters.customerGroupId || deal.customerGroupId === filters.customerGroupId)
    .filter((deal) => !filters.productId || deal.productId === filters.productId)
    .filter((deal) => !filters.month || reportedDealIds.has(deal.id))
    .map((deal) => ({ deal, labels: attentionLabelsForDeal(deal, reporting.portfolio) }))
    .filter((item) => item.labels.length > 0);
  const marginAmount = Number(reporting.estimatedContributionMarginAmount ?? 0);
  const marginTone: "critical" | "positive" | undefined =
    reporting.estimatedContributionMarginAmount === null
      ? undefined
      : Number.isFinite(marginAmount) && marginAmount < 0
      ? "critical"
      : "positive";
  return (
    <Stack>
      <ContributionDashboard boot={boot} onOpenDeal={(deal) => onNavigateToBusinessDeal(deal, "overview")} />
      <details className="richer-analysis-detail-toggle"><summary>现金占用与经营明细</summary><Stack>
      <Panel
        title={reporting.scope === "owner" ? "我的经营结果" : "经营结果"}
        titleHint="先看结果与需处理业务；详细构成按需展开。"
        actions={<div className="richer-analysis-tools"><ChoiceSelectControl label="客户集团" allLabel="全部客户集团" options={customerOptions} selectedValues={filters.customerGroupId ? [filters.customerGroupId] : []} onSelectedValuesChange={(values) => setFilters((current) => ({ ...current, customerGroupId: values[0] ?? "" }))} sortOptions={false} /><ChoiceSelectControl label="月份" allLabel="全部月份" options={monthOptions} selectedValues={filters.month ? [filters.month] : []} onSelectedValuesChange={(values) => setFilters((current) => ({ ...current, month: values[0] ?? "" }))} sortOptions={false} /><ChoiceSelectControl label="产品" allLabel="全部产品" options={productOptions} selectedValues={filters.productId ? [filters.productId] : []} onSelectedValuesChange={(values) => setFilters((current) => ({ ...current, productId: values[0] ?? "" }))} sortOptions={false} />{activeFilterLabels.length ? <TextAction onClick={() => setFilters({ customerGroupId: "", productId: "", month: "" })}>重置筛选</TextAction> : null}</div>}
      >
        {pending ? <LoadingState message="正在更新经营分析…" /> : null}
        {loadError ? <ErrorState message={loadError} action={<Button onClick={() => setRetryNonce((value) => value + 1)}>重试</Button>} /> : null}
        {resultsReady ? <><div className="richer-metrics">
          <Metric label="预估经营毛利" value={formatAmount(reporting.estimatedContributionMarginAmount, reporting.currency)} title={reporting.estimatedContributionMarginAmount ?? undefined} tone={marginTone} note={reporting.currency === "MIXED" ? "多币种暂不合并" : reporting.estimatedContributionMarginRate ? `预计毛利率 ${formatPercent(reporting.estimatedContributionMarginRate)}` : "当前数据不足"} />
          <Metric label="预计最大现金占用" value={formatAmount(peakCash.peakAmount, peakCash.currency)} title={peakCash.peakAmount} tone={peakCash.coverage === "partial" ? "warning" : undefined} note={peakCash.peakDate ? `预计峰值 ${formatBusinessDate(peakCash.peakDate)}` : "收付日期不足，暂无法测算"} />
          <Metric label="需关注业务" value={`${attentionDeals.length} 笔`} tone={attentionDeals.length ? "critical" : reporting.portfolio.length ? "positive" : undefined} note="合同、收付日期或经营结果待处理" />
        </div>
        {peakCash.coverage === "partial" ? <div className="richer-coverage-note richer-coverage-note--warning" role="status"><Status tone="warning">现金数据不完整</Status><span>部分付款或回款日期尚未补齐，现金占用仅供参考。</span></div> : null}</> : null}
      </Panel>

      {resultsReady ? <>
      <Panel title="需关注业务" titleHint="只列需要补合同、补收付日期或经营结果异常的业务。">
        {attentionDeals.length ? <Table label="需关注业务"><thead><tr><th>业务</th>{reporting.scope === "global" ? <th>负责人</th> : null}<th>需要处理</th><th>预计毛利</th><th>最大现金占用</th><th>操作</th></tr></thead><tbody>{attentionDeals.map(({ deal, labels }) => { const rows = reporting.portfolio.filter((row) => row.dealId === deal.id); const analysis = rows.length === 1 ? rows[0] : null; return <tr key={deal.id}><td><strong>{deal.code}</strong><br /><span className="richer-cell-muted">{dealBusinessPath(boot, deal)}</span></td>{reporting.scope === "global" ? <td>{labelOfOwner(boot, deal.ownerAuthUserId)}</td> : null}<td><div className="richer-attention-labels">{labels.map((label) => <Status key={label} tone={label === "预计亏损" ? "critical" : "warning"}>{label}</Status>)}</div></td><td>{analysis ? formatAmount(analysis.contributionMarginAmount, analysis.currency) : rows.length > 1 ? "多口径，进入业务查看" : "—"}</td><td>{analysis ? formatAmount(analysis.cashOccupation.peakAmount, analysis.cashOccupation.currency) : rows.length > 1 ? "多口径，进入业务查看" : "—"}</td><td><TextAction onClick={() => onNavigateToBusinessDeal(deal, "overview")}>进入业务</TextAction></td></tr>; })}</tbody></Table> : <EmptyState title="当前没有需关注业务" message="暂未发现合同、收付日期或经营结果需要处理的业务。" />}
      </Panel>

      <details className="richer-analysis-details">
        <summary>查看分析明细</summary>
        <Stack>
      <Panel title="业务经营明细">
        <PortfolioHealthTable boot={boot} rows={reporting.portfolio} />
      </Panel>

      {reporting.portfolio.length ? <Panel title="客户经营对比"><CustomerComparisonChart rows={reporting.portfolio} /></Panel> : null}

      <Panel title="经营构成" hint="多币种不合并">
        <div className="richer-metrics">
          <Metric label="预估收入" value={formatAmount(reporting.estimatedRevenueAmount, reporting.currency)} />
          <Metric label="预估采购成本" value={formatAmount(reporting.estimatedPurchaseCostAmount, reporting.currency)} />
          <Metric label="本公司承担运费" value={formatAmount(reporting.estimatedFreightCostAmount, reporting.currency)} />
          <Metric label="其他费用" value={formatAmount(reporting.estimatedDirectCostAmount, reporting.currency)} />
          <Metric label="合同额外金额影响" value={formatAmount(reporting.contractAmountSummary.contributionMarginImpactAmount, reporting.contractAmountSummary.currency)} note="独立于合同单价和原合同总额" />
        </div>
        {reporting.contractAmountSummary.items.length ? <Table label="合同额外金额经营影响明细"><thead><tr><th>发生日期</th><th>合同</th><th>原因</th><th>财务影响</th><th>金额</th><th>状态</th></tr></thead><tbody>{reporting.contractAmountSummary.items.map((item) => { const contract = boot.legalContracts.find((row) => row.id === item.contractId); return <tr key={item.id}><td>{formatBusinessDate(item.occurredOn)}</td><td>{contract?.contractNumber ?? item.contractId}</td><td>{item.reason}</td><td>{item.financialEffect === "increase_receivable" ? "增加应收" : item.financialEffect === "decrease_receivable" ? "减少应收" : item.financialEffect === "increase_payable" ? "增加应付" : "减少应付"}</td><td>{formatAmount(item.amount, item.currency)}</td><td>{item.status === "expected" ? "预计" : item.status === "confirmed" ? "已确认" : item.status === "received" ? "已收款" : "已付款"}</td></tr>; })}</tbody></Table> : null}
      </Panel>

      <Panel title="订单毛利趋势" titleHint="按订单日期查看单位经营毛利的变化。">
        {reporting.marginTrend.length ? (
          <Stack compact>
            <div className="richer-chart-grid">
              {[...new Set(reporting.marginTrend.map((point) => `${point.currency}\u0000${point.quantityUnit}`))].map((seriesKey) => {
                const [currency, quantityUnit] = seriesKey.split("\u0000") as [Currency, string];
                return (
                <LineChart
                  key={seriesKey}
                  title={`${currency} / ${quantityUnit} 单位经营毛利`}
                  points={reporting.marginTrend.filter((point) => point.currency === currency && point.quantityUnit === quantityUnit).map((point) => ({ label: point.date, value: Number(point.unitMargin), valueLabel: `${formatAmount(point.unitMargin, point.currency)} / ${point.quantityUnit}` }))}
                />
                );
              })}
            </div>
            <details className="richer-chart-details">
              <summary>查看趋势明细数据</summary>
              <Table label="单位经营毛利趋势明细">
                <thead><tr><th>执行日期</th><th>币种</th><th>执行数量</th><th>经营毛利</th><th>单位毛利</th></tr></thead>
                <tbody>{reporting.marginTrend.map((point) => <tr key={`${point.date}-${point.currency}-${point.quantityUnit}`}><td>{formatBusinessDate(point.date)}</td><td>{point.currency}</td><td>{formatQuantity(point.quantity)} {point.quantityUnit}</td><td>{formatAmount(point.contributionMarginAmount, point.currency)}</td><td>{formatAmount(point.unitMargin, point.currency)} / {point.quantityUnit}</td></tr>)}</tbody>
              </Table>
            </details>
          </Stack>
        ) : <EmptyState title="暂无毛利趋势" message="登记订单后显示趋势。" />}
      </Panel>

      <Panel title="现金占用时间线" titleHint="查看预计现金占用随日期的变化。">
        {peakCash.timeline.length ? (
          <Stack compact>
            <LineChart
              title={`${peakCash.currency} 预计现金占用`}
              tone="warning"
              points={peakCash.timeline.map((point) => {
                const cumulative = Number(point.cumulativePosition);
                const occupation = Number.isFinite(cumulative) ? Math.max(0, -cumulative) : 0;
                return { label: point.date, value: occupation, valueLabel: formatAmount(occupation.toFixed(2), peakCash.currency), emphasized: point.date === peakCash.peakDate };
              })}
            />
            <details className="richer-chart-details">
              <summary>查看现金占用明细数据</summary>
              <Table label="现金占用时间线明细">
                <thead><tr><th>日期</th><th>当日净流入 / 流出</th><th>累计净头寸</th><th>峰值标记</th></tr></thead>
                <tbody>{peakCash.timeline.map((point) => <tr key={point.date}><td>{formatBusinessDate(point.date)}</td><td>{formatAmount(point.netFlowAmount, peakCash.currency)}</td><td>{formatAmount(point.cumulativePosition, peakCash.currency)}</td><td>{point.date === peakCash.peakDate ? <Status tone="warning">最大占用</Status> : "—"}</td></tr>)}</tbody>
              </Table>
            </details>
          </Stack>
        ) : <EmptyState title="暂无现金时间线" message="预计收付日期完整后显示。" />}
        {peakCash.peakComponents.length ? (
          <section className="richer-evidence-section" aria-labelledby="peak-cash-components-title">
            <h3 id="peak-cash-components-title">峰值构成证据</h3>
            <Table label="最大现金占用构成">
              <thead><tr><th>预计日期</th><th>业务</th><th>事件</th><th>方向</th><th>金额</th><th>状态</th></tr></thead>
              <tbody>{peakCash.peakComponents.map((item) => <tr key={`${item.executionId ?? item.contractAmountItemId}-${item.component}-${item.date}`}><td>{formatBusinessDate(item.date)}</td><td>{labelOfDeal(boot.deals, item.dealId)}</td><td>{CASH_COMPONENT_LABELS[item.component]}</td><td>{item.direction === "outflow" ? "流出" : "流入"}</td><td>{formatAmount(item.amount, peakCash.currency)}</td><td><Status>{item.status === "estimated" || item.status === "expected" ? "预计" : item.status === "confirmed" ? "已确认" : item.status === "received" ? "已收款" : "已付款"}</Status></td></tr>)}</tbody>
            </Table>
          </section>
        ) : null}
        {peakCash.warnings.length ? (
          <div className="richer-warning-list" role="status">
            <strong>未进入现金峰值计算</strong>
            <ul>{peakCash.warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul>
            {peakCash.excludedComponents.length ? (
              <Table label="现金占用排除项目">
                <thead><tr><th>项目</th><th>金额</th><th>排除原因</th></tr></thead>
                <tbody>{peakCash.excludedComponents.map((item, index) => <tr key={`${item.component}-${index}`}><td>{CASH_COMPONENT_LABELS[item.component]}</td><td>{formatAmount(item.amount, peakCash.currency)}</td><td>{item.reason}</td></tr>)}</tbody>
              </Table>
            ) : null}
          </div>
        ) : null}
      </Panel>
        </Stack>
      </details></> : null}
      </Stack></details>
    </Stack>
  );
}

function emptyWorkflowForm(): Record<string, string> {
  return {
    primaryAttachmentId: "",
    replacesDocumentId: "",
    name: "",
    roles: "customer",
    contactName: "",
    contactPhone: "",
    taxId: "",
    partyStatus: "active",
    shortName: "",
    masterStatus: "active",
    productCode: "",
    productName: "",
    productId: "",
    customerGroupId: "",
    businessPortfolioId: "",
    customerPartyId: "",
    productCategoryId: "",
    specification: "",
    unit: "",
    code: "",
    category: "",
    currency: "CNY",
    ownerAuthUserId: "",
    quantity: "",
    start: "",
    end: "",
    supplierId: "",
    customerId: "",
    taxBasis: "tax_inclusive",
    purchaseUnitPrice: "",
    saleUnitPrice: "",
    purchaseTaxRate: "13",
    saleTaxRate: "13",
    purchasePaymentDays: "0",
    salePaymentDays: "0",
    purchasePriceBasis: "delivered",
    salePriceBasis: "delivered",
    directCosts: "",
    ownEntityId: "",
    contractPartyId: "",
    quantityUnit: "",
    pricingMode: "unit_price",
    unitPrice: "",
    totalAmount: "",
    taxRate: "13",
    priceBasis: "delivered",
    paymentDays: "",
    dealId: "",
    purchaseContractId: "",
    saleContractId: "",
    purchaseExecutionBasisId: "",
    saleExecutionBasisId: "",
    counterpartContractId: "",
    executionDate: "",
    reference: "",
    carrierPartyId: "",
    amount: "",
    executionId: "",
    borneBy: "company",
    direction: "receivable",
    settlementContractId: "",
    periodStart: "",
    periodEnd: "",
    contractDirection: "purchase",
    commercialTermsMode: "priced",
    contractNumber: "",
    signedDate: "",
    effectiveDate: "",
    expiryDate: "",
    amendmentType: "content_update",
    revisionDocumentKind: "addendum",
    changeReason: "",
    basisNumber: "",
    basisSourceType: "quotation",
    basisPurpose: "independent",
    targetBasisId: "",
    priceStartDate: "",
    priceEndDate: "",
    basisSaveMode: "completed",
    legalEventType: "termination",
    lastExecutableDate: "",
    legalEventId: "",
    amountType: "compensation",
    financialEffect: "increase_receivable",
    amountStatus: "expected",
    costType: "freight",
    costEntryType: "estimate",
    occurredOn: "",
    expectedPaymentDate: "",
    notes: "",
    linkedType: "trade_deal",
    linkedId: "",
    reason: "",
    confirmedAmount: "",
  };
}
function WorkflowModal({
  boot,
  selection,
  onClose,
  onOwnEntityCreated,
  onCustomerGroupCreated,
  onSaved,
  onDraftPersisted,
  onSwitchContractDirection,
}: {
  boot: Bootstrap;
  selection: Selection;
  onClose: () => void;
  onOwnEntityCreated: (ownEntity: OwnEntity) => void;
  onCustomerGroupCreated: (customerGroup: CustomerGroup) => void;
  onSaved: (message: string, tone?: "success" | "error") => void;
  onDraftPersisted: (id: string) => void;
  onSwitchContractDirection: (direction: "purchase" | "sale") => void;
}) {
  const openDelete = useDeleteResolution();
  const [formReady, setFormReady] = useState(false);
  const [pendingAttachmentCount, setPendingAttachmentCount] = useState(0);
  const lastRecognizedDraftAttachment = useRef<string | null>(null);
  const [saving, setSaving] = useState(false);
  const [inlineSaving, setInlineSaving] = useState(false);
  const [error, setError] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [contractFiles, setContractFiles] = useState<Record<"purchase" | "sale", File | null>>({ purchase: null, sale: null });
  const [contractDocumentTypes, setContractDocumentTypes] = useState<Record<"purchase" | "sale", RecognitionDocumentType>>({ purchase: "contract", sale: "contract" });
  const [, setContractDrafts] = useState<Record<"purchase" | "sale", Record<string, string>>>({ purchase: emptyWorkflowForm(), sale: emptyWorkflowForm() });
  const [contractProductIds, setContractProductIds] = useState<Record<"purchase" | "sale", string[]>>({ purchase: [], sale: [] });
  const [sharedContractDealId, setSharedContractDealId] = useState("");
  const [contractSaveStatus, setContractSaveStatus] = useState<Record<"purchase" | "sale", "idle" | "saved" | "saved_missing_attachment" | "saving">>({ purchase: "idle", sale: "idle" });
  const recognitionRequestId = useRef(0);
  const autoRecognizeSkipRef = useRef(0);
  const recognizeContractRef = useRef<(sourceFile?: File | null) => Promise<void>>(async () => undefined);
  const recognizeExecutionOrderRef = useRef<(sourceFile?: File | null) => Promise<void>>(async () => undefined);
  const [recognizing, setRecognizing] = useState(false);
  const [recognitionError, setRecognitionError] = useState("");
  const [contractRecognition, setContractRecognition] = useState<ContractRecognition | null>(null);
  const [executionOrderFile, setExecutionOrderFile] = useState<File | null>(null);
  const [executionOrderDirection, setExecutionOrderDirection] = useState<"purchase" | "sale">("sale");
  const [executionOrderRecognition, setExecutionOrderRecognition] = useState<ContractRecognition | null>(null);
  const [executionOrderAppliedFields, setExecutionOrderAppliedFields] = useState<Set<keyof typeof ORDER_RECOGNITION_FORM_FIELDS>>(() => new Set());
  const [recognitionApplied, setRecognitionApplied] = useState(false);
  const [recognitionAppliedFields, setRecognitionAppliedFields] = useState<Set<keyof ContractRecognition["fields"]>>(() => new Set());
  const [recognitionFieldValues, setRecognitionFieldValues] = useState<Partial<Record<keyof ContractRecognition["fields"], string>>>({});
  const [recognitionDirectCosts, setRecognitionDirectCosts] = useState<Array<{ label: string; amount: string }>>([]);
  const [recognitionIdentityTargets, setRecognitionIdentityTargets] = useState<Record<"first" | "second", "ownEntity" | "party">>({ first: "ownEntity", second: "party" });
  const [recognitionIdentitySelections, setRecognitionIdentitySelections] = useState<Record<"first" | "second", string>>({ first: "", second: "" });
  const [form, setForm] = useState<Record<string, string>>(emptyWorkflowForm);
  const [confirmedAmounts, setConfirmedAmounts] = useState<
    Record<string, string>
  >({});
  const [selectedExecutionIds, setSelectedExecutionIds] = useState<string[]>(
    [],
  );
  const [selectedPartyRoles, setSelectedPartyRoles] = useState<PartyRole[]>(["customer"]);
  const [categories, setCategories] = useState<Category[]>(boot.categories);
  const [products, setProducts] = useState<Product[]>(boot.products);
  const [parties, setParties] = useState<Party[]>(boot.parties);
  const [ownEntities, setOwnEntities] = useState<OwnEntity[]>(boot.ownEntities);
  const [customerGroups, setCustomerGroups] = useState<CustomerGroup[]>(boot.customerGroups);
  const [addingProduct, setAddingProduct] = useState(false);
  const [addingCategory, setAddingCategory] = useState(false);
  const [addingCustomerGroup, setAddingCustomerGroup] = useState(false);
  const [addingPartyRole, setAddingPartyRole] = useState<PartyRole | null>(null);
  const [addingOwnEntity, setAddingOwnEntity] = useState(false);
  const [addingTaxRate, setAddingTaxRate] = useState<"purchase" | "sale" | null>(null);
  const [addingQuantityUnit, setAddingQuantityUnit] = useState(false);
  const [newQuantityUnit, setNewQuantityUnit] = useState("");
  const [showContractValidation, setShowContractValidation] = useState(false);
  const [newCategory, setNewCategory] = useState("");
  const [newCustomerGroupName, setNewCustomerGroupName] = useState("");
  const [newTaxRate, setNewTaxRate] = useState("");
  const [newPartyName, setNewPartyName] = useState("");
  const [newOwnEntityName, setNewOwnEntityName] = useState("");
  const [newPartyTaxId, setNewPartyTaxId] = useState("");
  const [newPartyContactName, setNewPartyContactName] = useState("");
  const [newPartyContactPhone, setNewPartyContactPhone] = useState("");
  const [newPartyCustomerGroupId, setNewPartyCustomerGroupId] = useState("");
  const [newOwnEntityShortName, setNewOwnEntityShortName] = useState("");
  const [newOwnEntityTaxId, setNewOwnEntityTaxId] = useState("");
  const [recognitionCreateTarget, setRecognitionCreateTarget] = useState<"ownEntity" | "party" | null>(null);
  const [recognitionCreateKey, setRecognitionCreateKey] = useState<"first" | "second" | null>(null);
  const { confirm, confirmDialog } = useConfirmDialog();
  useEffect(() => {
    setOwnEntities(boot.ownEntities);
  }, [boot.ownEntities]);
  useEffect(() => {
    setCustomerGroups(boot.customerGroups);
  }, [boot.customerGroups]);
  useEffect(() => {
    autoRecognizeSkipRef.current = 2;
    recognitionRequestId.current += 1;
    setError("");
    setFile(null);
    setContractFiles({ purchase: null, sale: null });
    setContractDocumentTypes({ purchase: "contract", sale: "contract" });
    setSharedContractDealId(selection.deal?.id ?? "");
    setContractSaveStatus({ purchase: "idle", sale: "idle" });
    setShowContractValidation(false);
    setRecognizing(false);
    setRecognitionError("");
    setContractRecognition(null);
    setExecutionOrderFile(null);
    setExecutionOrderDirection("sale");
    setExecutionOrderRecognition(null);
    setExecutionOrderAppliedFields(new Set());
    setRecognitionApplied(false);
    setRecognitionFieldValues({});
    setRecognitionDirectCosts([]);
    setRecognitionIdentityTargets({ first: "ownEntity", second: "party" });
    setRecognitionIdentitySelections({ first: "", second: "" });
    const next = emptyWorkflowForm();
    if (selection.party) Object.assign(next, { name: selection.party.name, taxId: selection.party.taxId ?? "", customerGroupId: selection.party.customerGroupId ?? "", contactName: selection.party.contactName ?? "", contactPhone: selection.party.contactPhone ?? "", partyStatus: selection.party.status });
    if (selection.customerGroup) Object.assign(next, { customerGroupId: selection.customerGroup.id });
    if (selection.customerGroup && (selection.kind === "customerGroup" || selection.kind === "customerGroupEdit")) Object.assign(next, { name: selection.customerGroup.name, masterStatus: selection.customerGroup.status });
    if (selection.businessPortfolio) Object.assign(next, { customerGroupId: selection.businessPortfolio.customerGroupId, businessPortfolioId: selection.businessPortfolio.id, name: selection.businessPortfolio.name, masterStatus: selection.businessPortfolio.status });
    if (selection.deal) Object.assign(next, { dealId: selection.deal.id, customerGroupId: selection.deal.customerGroupId ?? "", businessPortfolioId: selection.deal.businessPortfolioId ?? "", productId: selection.deal.productId ?? "", ownerAuthUserId: selection.deal.ownerAuthUserId });
    if (selection.contractDirection) Object.assign(next, { contractDirection: selection.contractDirection });
    if (selection.ownEntity) Object.assign(next, { name: selection.ownEntity.name, shortName: selection.ownEntity.shortName ?? "", taxId: selection.ownEntity.taxId ?? "", masterStatus: selection.ownEntity.status });
    if (selection.category) Object.assign(next, { category: selection.category.name, masterStatus: selection.category.status });
    if (selection.product) Object.assign(next, { productCode: selection.product.code, productName: selection.product.name, productCategoryId: selection.product.categoryId, specification: selection.product.specification ?? "", masterStatus: selection.product.status });
    if (selection.contract) Object.assign(next, { contractNumber: selection.contract.contractNumber, ownEntityId: selection.contract.ownEntityId ?? "", contractPartyId: selection.contract.partyId, currency: selection.contract.currency ?? "CNY", quantity: selection.contract.quantity ?? "", quantityUnit: selection.contract.quantityUnit ?? "", pricingMode: selection.contract.pricingMode, unitPrice: selection.contract.unitPrice ?? "", totalAmount: selection.contract.totalAmount ?? "", taxBasis: selection.contract.taxBasis ?? "tax_inclusive", taxRate: selection.contract.taxRate ?? "13", priceBasis: selection.contract.priceBasis ?? "delivered", paymentDays: String(selection.contract.paymentDays ?? 0), start: selection.contract.executionStartDate ?? "", end: selection.contract.executionEndDate ?? "", directCosts: (selection.contract.directCosts ?? []).map((cost) => `${cost.label}=${cost.amount}`).join("\n"), contractDirection: selection.contract.direction, signedDate: selection.contract.signedDate ?? "", effectiveDate: selection.contract.effectiveDate ?? "", expiryDate: selection.contract.expiryDate ?? "", dealId: selection.contract.dealId, commercialTermsMode: selection.contract.contractStructure === "framework" ? "framework" : "priced", revisionDocumentKind: selection.contract.contractStructure === "framework" ? "addendum" : "main_contract" });
    if (selection.kind === "settlement") {
      const compatibleContracts = compatibleSettlementContracts(boot.legalContracts, boot.documents, selection.deal?.id, selection.settlementDirection, selection.settlementStartDate, selection.settlementEndDate);
      const defaultContract = selection.contract ?? (compatibleContracts.length === 1 ? compatibleContracts[0] : undefined);
      Object.assign(next, { settlementContractId: defaultContract?.id ?? "", dealId: selection.deal?.id ?? defaultContract?.dealId ?? "", direction: selection.settlementDirection ?? (defaultContract?.direction === "purchase" ? "payable" : "receivable"), periodStart: selection.settlementStartDate ?? defaultContract?.effectiveDate ?? "", periodEnd: selection.settlementEndDate ?? defaultContract?.expiryDate ?? "" });
    }
    if (selection.kind === "executionBasis" && selection.contract) Object.assign(next, { basisNumber: "", basisSourceType: "quotation", basisPurpose: selection.executionBasis ? "price_change" : "independent", targetBasisId: selection.executionBasis?.id ?? "", priceStartDate: "", priceEndDate: selection.executionBasis?.validTo ?? selection.contract.executionEndDate ?? "", basisSaveMode: "completed" });
    if (selection.kind === "contractAmount" && selection.contract) Object.assign(next, { financialEffect: selection.contract.direction === "sale" ? "increase_receivable" : "increase_payable", currency: selection.contract.currency ?? "CNY", occurredOn: "", legalEventId: (selection.contract.legalEvents ?? []).at(-1)?.id ?? "" });
    if (selection.kind === "otherCost" && selection.contractLink) {
      const saleContract = boot.legalContracts.find((contract) => contract.id === selection.contractLink?.saleContractId);
      Object.assign(next, { currency: saleContract?.currency ?? "CNY", occurredOn: new Date().toISOString().slice(0, 10), periodStart: saleContract?.executionStartDate ?? "", periodEnd: saleContract?.executionEndDate ?? "" });
    }
    if (selection.kind === "otherCostReconcile" && selection.otherCost) Object.assign(next, { amount: selection.otherCost.effectiveAmount, occurredOn: new Date().toISOString().slice(0, 10), expectedPaymentDate: selection.otherCost.expectedPaymentDate ?? "" });
    if (selection.kind === "contractRevision" && selection.contract) {
      if (selection.document) Object.assign(next, { amendmentType: "administrative", revisionDocumentKind: "main_contract" });
      const documentType: RecognitionDocumentType = selection.contract.contractStructure === "framework" ? "quotation" : "contract";
      setContractDocumentTypes((current) => ({ ...current, [selection.contract!.direction]: documentType }));
    }
    if (selection.kind === "document" && selection.contract) Object.assign(next, { linkedType: "legal_contract", linkedId: selection.contract.id });
    if (selection.kind === "document" && selection.period) Object.assign(next, { linkedType: "settlement_period", linkedId: selection.period.id });
    if (selection.kind === "document" && selection.deal) Object.assign(next, { linkedType: "trade_deal", linkedId: selection.deal.id });
    setForm(next);
    setContractDrafts({ purchase: { ...next, dealId: selection.deal?.id ?? "", contractDirection: "purchase" }, sale: { ...next, dealId: selection.deal?.id ?? "", contractDirection: "sale" } });
    const contractDealProductId = selection.contract
      ? boot.deals.find((deal) => deal.id === selection.contract?.dealId)?.productId
      : undefined;
    const defaultProductIds = selection.contract?.productIds?.length
      ? selection.contract.productIds
      : selection.deal?.productId
        ? [selection.deal.productId]
        : contractDealProductId
          ? [contractDealProductId]
          : [""];
    setContractProductIds({ purchase: [...defaultProductIds], sale: [...defaultProductIds] });
    setSelectedPartyRoles(selection.party?.roles ?? ["customer"]);
    setConfirmedAmounts({});
    setSelectedExecutionIds([]);
    setProducts(boot.products);
    setCategories(boot.categories);
    setParties(boot.parties);
    setAddingProduct(false);
    setAddingCategory(false);
    setAddingPartyRole(null);
    setAddingOwnEntity(false);
    setAddingTaxRate(null);
    setAddingQuantityUnit(false);
    setNewQuantityUnit("");
    setNewCategory("");
    setNewCustomerGroupName("");
    setAddingCustomerGroup(false);
    setNewTaxRate("");
    setNewPartyName("");
    setNewOwnEntityName("");
    setNewPartyTaxId("");
    setNewPartyContactName("");
    setNewPartyContactPhone("");
    setNewPartyCustomerGroupId("");
    setNewOwnEntityShortName("");
    setNewOwnEntityTaxId("");
    setRecognitionCreateTarget(null);
    setRecognitionCreateKey(null);
    setFormReady(true);
  }, [boot.categories, boot.deals, boot.documents, boot.legalContracts, boot.parties, boot.products, selection.kind, selection.contractDirection, selection.settlementDirection, selection.settlementStartDate, selection.settlementEndDate, selection.period, selection.deal, selection.party, selection.customerGroup, selection.businessPortfolio, selection.ownEntity, selection.category, selection.product, selection.contract, selection.contractLink, selection.executionBasis, selection.otherCost, selection.document]);
  const draftContext = workflowDraftContext(selection, form, selectedExecutionIds.map(id => boot.executions.find(row => row.id === id)?.dealId ?? ""));
  const draftEnabled = Boolean(draftContext.formKind) && formReady;
  const draftDirection = form.contractDirection === "sale" ? "sale" : "purchase";
  const draftFields = workflowDraftFields({
    selection, form, productIds: contractProductIds[draftDirection], confirmedAmounts,
    selectedExecutionIds, executionOrderDirection, documentType: contractDocumentTypes[draftDirection],
    recognizedFields: recognitionFieldValues as Record<string, string>, recognitionAppliedFields: [...recognitionAppliedFields],
    embeddedMasterData: [
      { kind: "party", name: newPartyName, role: addingPartyRole ?? "", taxId: newPartyTaxId, contactName: newPartyContactName, contactPhone: newPartyContactPhone, customerGroupId: newPartyCustomerGroupId },
      { kind: "ownEntity", name: newOwnEntityName, shortName: newOwnEntityShortName, taxId: newOwnEntityTaxId },
      { kind: "product", name: form.productName, categoryId: form.productCategoryId, specification: form.specification },
      { kind: "category", name: newCategory }, { kind: "customerGroup", name: newCustomerGroupName },
      { kind: "taxRate", name: newTaxRate }, { kind: "quantityUnit", name: newQuantityUnit },
    ].filter(row => row.name || ("taxId" in row && row.taxId)).map(row => Object.fromEntries(Object.entries(row).filter((entry): entry is [string, string] => typeof entry[1] === "string"))),
  });
  const inputDraft = useInputDraft({
    enabled: draftEnabled, contextKey: `${selection.kind}:${selection.inputDraftId ?? "new"}:${selection.contractDirection ?? ""}`,
    draftId: selection.inputDraftId, formKind: draftContext.formKind ?? "trade_deal", dealId: draftContext.dealId,
    targetId: draftContext.targetId, baseVersion: draftContext.baseVersion, fields: draftFields, editRevision: JSON.stringify(draftFields),
    onHydrate: (draft) => {
      lastRecognizedDraftAttachment.current = typeof draft.fields.primaryAttachmentId === "string" && draft.fields.primaryAttachmentId ? draft.fields.primaryAttachmentId : draft.attachments.filter(row => row.isCurrent).length === 1 ? draft.attachments.find(row => row.isCurrent)!.id : null;
      setForm(current => restoreWorkflowForm(draft, current));
      const direction = draft.fields.contractDirection === "sale" ? "sale" : "purchase";
      if (Array.isArray(draft.fields.productIds)) setContractProductIds(current => ({ ...current, [direction]: draft.fields.productIds as string[] }));
      if (draft.fields.confirmedAmounts) setConfirmedAmounts(draft.fields.confirmedAmounts as Record<string, string>);
      if (Array.isArray(draft.fields.executionIds)) setSelectedExecutionIds(draft.fields.executionIds as string[]);
      if (draft.fields.executionOrderDirection === "purchase" || draft.fields.executionOrderDirection === "sale") setExecutionOrderDirection(draft.fields.executionOrderDirection);
      if (typeof draft.fields.recognitionDocumentType === "string") setContractDocumentTypes(current => ({ ...current, [direction]: draft.fields.recognitionDocumentType as RecognitionDocumentType }));
      if (Array.isArray(draft.fields.recognizedFields)) setRecognitionFieldValues(Object.fromEntries((draft.fields.recognizedFields as Array<{field:string;value:string}>).map(row => [row.field, row.value])));
      if (Array.isArray(draft.fields.recognitionAppliedFields)) setRecognitionAppliedFields(new Set(draft.fields.recognitionAppliedFields as Array<keyof ContractRecognition["fields"]>));
      for (const row of (draft.fields.embeddedMasterData ?? []) as Array<Record<string, string>>) {
        if (row.kind === "party") { setNewPartyName(row.name ?? ""); setNewPartyTaxId(row.taxId ?? ""); setNewPartyContactName(row.contactName ?? ""); setNewPartyContactPhone(row.contactPhone ?? ""); setNewPartyCustomerGroupId(row.customerGroupId ?? ""); }
        if (row.kind === "ownEntity") { setNewOwnEntityName(row.name ?? ""); setNewOwnEntityShortName(row.shortName ?? ""); setNewOwnEntityTaxId(row.taxId ?? ""); }
        if (row.kind === "product") setForm(current => ({ ...current, productName: row.name ?? "", productCategoryId: row.categoryId ?? "", specification: row.specification ?? "" }));
        if (row.kind === "category") setNewCategory(row.name ?? "");
        if (row.kind === "customerGroup") setNewCustomerGroupName(row.name ?? "");
        if (row.kind === "taxRate") setNewTaxRate(row.name ?? "");
        if (row.kind === "quantityUnit") setNewQuantityUnit(row.name ?? "");
      }
    },
  });
  useEffect(() => { if (inputDraft.draft?.id) onDraftPersisted(inputDraft.draft.id); }, [inputDraft.draft?.id, onDraftPersisted]);
  const currentDraftAttachments = inputDraft.attachments.filter(row => row.isCurrent);
  const selectedDraftAttachment = currentDraftAttachments.find(row => row.id === form.primaryAttachmentId) ?? (currentDraftAttachments.length === 1 ? currentDraftAttachments[0] : undefined);
  useEffect(() => {
    if (!draftEnabled || !selectedDraftAttachment || lastRecognizedDraftAttachment.current === selectedDraftAttachment.id || !draftContext.dealId || !boot.capabilities.recognizeContracts || !boot.capabilities.recognizeContractFiles) return;
    lastRecognizedDraftAttachment.current = selectedDraftAttachment.id;
    if (selection.kind === "legalContract" || selection.kind === "contractRevision") void recognizeContractRef.current();
    if (selection.kind === "execution") void recognizeExecutionOrderRef.current();
  }, [draftEnabled, selectedDraftAttachment, draftContext.dealId, selection.kind, boot.capabilities.recognizeContracts, boot.capabilities.recognizeContractFiles]);
  const activeContractRecognitionFile = selection.kind === "contractRevision"
    ? file
    : selection.kind === "legalContract"
      ? contractFiles[form.contractDirection as "purchase" | "sale"]
      : null;
  const recognitionDealId = selection.deal?.id || selection.contract?.dealId || sharedContractDealId || form.dealId;
  useEffect(() => {
    if (autoRecognizeSkipRef.current > 0) {
      autoRecognizeSkipRef.current -= 1;
      return;
    }
    if (!activeContractRecognitionFile) return;
    if (selection.kind !== "legalContract" && selection.kind !== "contractRevision") return;
    if (activeContractRecognitionFile.size > MAX_CONTRACT_RECOGNITION_FILE_BYTES) return;
    if (!recognitionDealId) return;
    if (!boot.capabilities.recognizeContracts || !boot.capabilities.recognizeContractFiles) return;
    void recognizeContractRef.current(activeContractRecognitionFile);
    // File identity and deal/document type are the auto-recognition triggers; recognizeContract reads latest form state.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeContractRecognitionFile, form.contractDirection, recognitionDealId, contractDocumentTypes[form.contractDirection as "purchase" | "sale"], selection.kind, boot.capabilities.recognizeContracts, boot.capabilities.recognizeContractFiles]);
  useEffect(() => {
    if (autoRecognizeSkipRef.current > 0) {
      autoRecognizeSkipRef.current -= 1;
      return;
    }
    if (selection.kind !== "execution" || !executionOrderFile) return;
    if (!form.dealId) return;
    if (!boot.capabilities.recognizeContracts || !boot.capabilities.recognizeContractFiles) return;
    void recognizeExecutionOrderRef.current(executionOrderFile);
  }, [selection.kind, executionOrderFile, form.dealId, executionOrderDirection, boot.capabilities.recognizeContracts, boot.capabilities.recognizeContractFiles]);
  if (!selection.kind) return null;
  const set = (name: string) => (value: string) =>
    setForm((current) => ({ ...current, [name]: value }));
  const required = (...keys: string[]) =>
    keys.every((key) => form[key]?.trim());
  const missingContractField = (key: string) => showContractValidation && !form[key]?.trim();
  const partyOptions = parties.map((row) => ({
    value: row.id,
    label: `${row.name}（${row.roles.join("、")}）`,
  }));
  const supplierOptions = parties
    .filter((row) => row.status === "active" && row.roles.includes("supplier"))
    .map((row) => ({ value: row.id, label: row.name }));
  const customerGroupOptions = customerGroups.filter((row) => row.status === "active" || row.id === selection.customerGroup?.id).map((row) => ({ value: row.id, label: row.name }));
  const businessPortfolioOptions = boot.businessPortfolios
    .filter((row) => row.customerGroupId === form.customerGroupId && (row.status === "active" || row.id === selection.deal?.businessPortfolioId))
    .map((row) => ({ value: row.id, label: row.name }));
  const carrierOptions = parties
    .filter((row) => row.status === "active" && row.roles.includes("carrier"))
    .map((row) => ({ value: row.id, label: row.name }));
  const ownEntityOptions = ownEntities.filter((row) => row.status === "active" || row.id === selection.contract?.ownEntityId).map((row) => ({ value: row.id, label: row.shortName ? `${row.shortName} · ${row.name}` : row.name }));
  const dealOptions = boot.deals.map((row) => ({
    value: row.id,
    label: dealDisplayName(row),
  }));
  const executionOptions = boot.executions
    .filter((row) => selection.kind !== "freight" || !selection.deal || row.dealId === selection.deal.id)
    .map((row) => ({
    value: row.id,
    label: labelOfExecution(boot.executions, row.id, boot.deals),
    }));
  const ownerOptions = boot.profiles
    .filter((profile) => profile.role === "sales")
    .map((profile) => ({
      value: profile.authUserId,
      label: profile.displayName,
    }));
  const activeProducts = products.filter((product) => product.status === "active");
  const selectedProduct = activeProducts.find((product) => product.id === form.productId);
  const selectedProductCategory = categories.find((category) => category.id === selectedProduct?.categoryId);
  const productOptions = activeProducts.map((product) => ({ value: product.id, label: product.name }));
  const productCategoryOptions = categories.filter((category) => category.status === "active").map((category) => ({ value: category.id, label: category.name }));
  const taxRateOptions = (selected: string) => STANDARD_TAX_RATE_OPTIONS.some((option) => option.value === selected) || !selected
    ? STANDARD_TAX_RATE_OPTIONS
    : [...STANDARD_TAX_RATE_OPTIONS, { value: selected, label: `${selected}%` }];
  const quantityUnitOptions = [...new Set(["吨", "箱", "袋", "KG", "件", "包", form.quantityUnit, ...boot.legalContracts.map((contract) => contract.quantityUnit).filter((unit): unit is string => Boolean(unit))].filter(Boolean))].map((unit) => ({ value: unit, label: unit }));
  const executionBasisOptions = boot.legalContracts.flatMap((contract) => (contract.executionBases ?? []).filter((basis) => basis.entryStatus === "completed" && Number(basis.remainingQuantity ?? 1) > 0).map((basis) => ({ contract, basis })));
  const selectedPurchaseBasis = executionBasisOptions.find((row) => row.basis.id === form.purchaseExecutionBasisId);
  const periodExecutions = selection.period
    ? boot.executions.filter(
        (row) =>
          row.dealId === selection.period!.dealId &&
          formatBusinessDate(row.executionDate) >=
            selection.period!.periodStart &&
          formatBusinessDate(row.executionDate) <= selection.period!.periodEnd &&
          (selection.period!.contractId === null || (!row.purchaseContractId && !row.saleContractId && (boot.deals.find((deal) => deal.id === row.dealId)?.currentTermsVersion ?? 0) > 0) || (selection.period!.direction === "receivable" ? row.saleContractId === selection.period!.contractId : row.purchaseContractId === selection.period!.contractId)),
      )
    : [];
  const linkedOptions: Record<
    LinkedType,
    Array<{ value: string; label: string }>
  > = {
    party: partyOptions,
    trade_deal: dealOptions,
    execution: executionOptions,
    settlement_period: boot.settlementPeriods.map((row) => ({
      value: row.id,
      label: `${labelOfDeal(boot.deals, row.dealId)} · ${row.periodStart}`,
    })),
    legal_contract: boot.legalContracts.map((row) => ({
      value: row.id,
      label: `${row.direction === "purchase" ? "采购" : "销售"} · ${
        row.contractNumber
      }`,
    })),
  };
  const contractCommercialPayload = () => ({
    ownEntityId: form.ownEntityId,
    partyId: form.contractPartyId,
    currency: form.currency as Currency,
    quantity: form.quantity,
    quantityUnit: form.quantityUnit,
    pricingMode: form.pricingMode as "unit_price" | "total_amount",
    ...(form.pricingMode === "total_amount" ? { totalAmount: form.totalAmount } : { unitPrice: form.unitPrice }),
    taxBasis: form.taxBasis as "tax_inclusive" | "tax_exclusive",
    taxRate: form.taxRate,
    priceBasis: form.priceBasis as "delivered" | "ex_works",
    paymentDays: Number(form.paymentDays || 0),
    executionStartDate: form.start,
    executionEndDate: form.end,
  });
  const selectedContractDeal = selection.deal ?? boot.deals.find((deal) => deal.id === (sharedContractDealId || selection.contract?.dealId || form.dealId));
  const contractDirection = form.contractDirection === "sale" ? "sale" : "purchase";
  const selectedContractProductIds = contractProductIds[contractDirection];
  const updateContractProduct = (index: number, productId: string) => {
    setContractProductIds((current) => ({
      ...current,
      [contractDirection]: current[contractDirection].map((value, currentIndex) => currentIndex === index ? productId : value),
    }));
  };
  const addContractProduct = () => {
    setContractProductIds((current) => ({ ...current, [contractDirection]: [...current[contractDirection], ""] }));
  };
  const removeContractProduct = (index: number) => {
    setContractProductIds((current) => ({
      ...current,
      [contractDirection]: current[contractDirection].filter((_, currentIndex) => currentIndex !== index),
    }));
  };
  const validatedContractProductIds = () => {
    const productIds = selectedContractProductIds.map((productId) => productId.trim());
    if (!productIds.length || productIds.some((productId) => !productId)) throw new ApiError("请为合同至少选择一个供应产品。", 400);
    if (new Set(productIds).size !== productIds.length) throw new ApiError("同一个产品不能在一份合同中重复关联。", 400);
    return productIds;
  };
  const contractProductEditor = <fieldset className="richer-form-section richer-contract-products"><legend>供应产品</legend>
    <p className="richer-guidance">一份合同可关联多个产品。合同数量、价格和税率仍按整份合同维护，不在产品之间自动分摊。</p>
    <div className="richer-contract-products__list">
      {selectedContractProductIds.map((productId, index) => {
        const selectedElsewhere = new Set(selectedContractProductIds.filter((_, currentIndex) => currentIndex !== index));
        const options = products
          .filter((product) => (product.status === "active" || product.id === productId) && !selectedElsewhere.has(product.id))
          .map((product) => ({ value: product.id, label: product.specification ? `${product.name} · ${product.specification}` : product.name }));
        return <div className="richer-contract-products__row" key={`${index}:${productId}`}>
          <SelectField label={`供应产品 ${index + 1}`} required options={options} value={productId} onChange={(value) => updateContractProduct(index, value)} wrapOptionLabels />
          <Button aria-label={`移除供应产品 ${index + 1}`} disabled={selectedContractProductIds.length === 1} icon={<Trash2 size={15} />} variant="danger" onClick={() => removeContractProduct(index)}>移除</Button>
        </div>;
      })}
    </div>
    <div className="richer-contract-products__actions"><Button disabled={selectedContractProductIds.length >= 50 || selectedContractProductIds.some((productId) => !productId)} icon={<Plus size={15} />} variant="secondary" onClick={addContractProduct}>增加产品</Button></div>
  </fieldset>;
  const customerPartyOptions = parties
    .filter((row) => row.customerGroupId === selectedContractDeal?.customerGroupId && row.roles.includes("customer") && (row.status === "active" || row.id === selection.contract?.partyId))
    .map((row) => ({ value: row.id, label: row.taxId ? `${row.name} · ${row.taxId}` : row.name }));
  const switchContractDirection = async (direction: "purchase" | "sale") => {
    if (direction === form.contractDirection) return;
    if (pendingAttachmentCount) { setError("请先重试或移除未上传的附件，再切换合同方向。"); return; }
    try {
      setSaving(true);
      if (inputDraft.dirty || inputDraft.draft) await inputDraft.save();
      onSwitchContractDirection(direction);
    } catch (cause) { setError(errorMessage(cause)); }
    finally { setSaving(false); }
  };
  const recognizeContract = async (sourceFile?: File | null) => {
    const direction = form.contractDirection as "purchase" | "sale";
    const dealId = selectedContractDeal?.id || form.dealId;
    const contractFile = sourceFile ?? (selection.kind === "contractRevision" ? file : contractFiles[direction]);
    const documentType = contractDocumentTypes[direction];
    setRecognitionError("");
    setRecognitionApplied(false);
    if (!boot.capabilities.recognizeContracts) {
      setRecognitionError("千问尚未在 Richer 服务端配置，请联系管理员。");
      return;
    }
    if (!dealId) {
      setRecognitionError("请先选择关联业务，选择文件后会自动识别。");
      return;
    }
    if (!contractFile && !selectedDraftAttachment) {
      setRecognitionError(`请先上传${RECOGNITION_DOCUMENT_TYPE_LABELS[documentType]}。`);
      return;
    }
    if (contractFile && contractFile.size > MAX_CONTRACT_RECOGNITION_FILE_BYTES) {
      setRecognitionError("合同识别文件不能超过 10 MB。");
      return;
    }
    if (!boot.capabilities.recognizeContractFiles) {
      setRecognitionError("合同视觉输入尚未在 Richer 服务端启用，请联系管理员或稍后重试。");
      return;
    }
    const requestId = ++recognitionRequestId.current;
    try {
      setRecognizing(true);
      if (draftEnabled) await inputDraft.save();
      const recognition = await richerApi.recognizeContract({ dealId, direction, documentType, ...(draftEnabled && inputDraft.draft && selectedDraftAttachment ? { draftId: inputDraft.draft.id, attachmentId: selectedDraftAttachment.id } : { file: contractFile ?? undefined }) });
      if (recognitionRequestId.current !== requestId) return;
      setContractRecognition(recognition);
      setRecognitionAppliedFields(new Set());
      setRecognitionFieldValues(Object.fromEntries(Object.entries(recognition.fields).map(([name, field]) => [name, field.value ?? ""])) as Partial<Record<keyof ContractRecognition["fields"], string>>);
      setRecognitionDirectCosts(recognition.directCosts.map((cost) => ({ label: cost.label.value ?? "", amount: cost.amount.value ?? "" })));
      setRecognitionIdentityTargets({ first: "ownEntity", second: "party" });
      setRecognitionIdentitySelections({ first: recognition.matches.ownEntityId ?? "", second: recognition.matches.partyId ?? "" });
      setForm((current) => ({
        ...current,
        ...(recognition.matches.ownEntityId && !current.ownEntityId ? { ownEntityId: recognition.matches.ownEntityId } : {}),
        ...(recognition.matches.partyId && !current.contractPartyId ? { contractPartyId: recognition.matches.partyId } : {}),
      }));
      setRecognitionCreateTarget(null);
      setRecognitionCreateKey(null);
    } catch (cause) {
      if (recognitionRequestId.current !== requestId) return;
      setContractRecognition(null);
      setRecognitionError(errorMessage(cause));
    } finally {
      if (recognitionRequestId.current === requestId) setRecognizing(false);
    }
  };
  const recognizeExecutionOrder = async (sourceFile?: File | null) => {
    const orderFile = sourceFile ?? executionOrderFile;
    setRecognitionError("");
    if (!boot.capabilities.recognizeContracts) {
      setRecognitionError("千问尚未在 Richer 服务端配置，请联系管理员。");
      return;
    }
    if (!form.dealId) {
      setRecognitionError("请先选择业务，选择文件后会自动识别。");
      return;
    }
    if (!orderFile && !selectedDraftAttachment) {
      setRecognitionError("请先上传订单。");
      return;
    }
    if (!boot.capabilities.recognizeContractFiles) {
      setRecognitionError("订单视觉输入尚未在 Richer 服务端启用，请联系管理员或稍后重试。");
      return;
    }
    const requestId = ++recognitionRequestId.current;
    try {
      setRecognizing(true);
      if (draftEnabled) await inputDraft.save();
      const recognition = await richerApi.recognizeContract({ dealId: form.dealId, direction: executionOrderDirection, documentType: "order", ...(draftEnabled && inputDraft.draft && selectedDraftAttachment ? { draftId: inputDraft.draft.id, attachmentId: selectedDraftAttachment.id } : { file: orderFile ?? undefined }) });
      if (recognitionRequestId.current !== requestId) return;
      setExecutionOrderRecognition(recognition);
      setExecutionOrderAppliedFields(new Set());
    } catch (cause) {
      if (recognitionRequestId.current !== requestId) return;
      setExecutionOrderRecognition(null);
      setRecognitionError(errorMessage(cause));
    } finally {
      if (recognitionRequestId.current === requestId) setRecognizing(false);
    }
  };
  /* Latest recognizers are invoked from effects and click handlers, never during render. */
  /* eslint-disable react-hooks/refs -- assigning latest async functions for effects/click handlers */
  recognizeContractRef.current = recognizeContract;
  recognizeExecutionOrderRef.current = recognizeExecutionOrder;
  /* eslint-enable react-hooks/refs */
  const applyExecutionOrderField = (fieldName: keyof typeof ORDER_RECOGNITION_FORM_FIELDS) => {
    if (!executionOrderRecognition) return;
    if (executionOrderRecognition.dealId !== form.dealId || executionOrderRecognition.direction !== executionOrderDirection) {
      setExecutionOrderRecognition(null);
      setRecognitionError("识别结果与当前业务或订单方向不一致，请重新识别。");
      return;
    }
    const value = executionOrderRecognition.fields[fieldName].value;
    if (!value) return;
    setForm((current) => ({ ...current, [ORDER_RECOGNITION_FORM_FIELDS[fieldName]]: value }));
    setExecutionOrderAppliedFields((current) => new Set(current).add(fieldName));
    notify(`已填入${CONTRACT_RECOGNITION_FIELD_LABELS[fieldName]}`, "success");
  };
  const applyExecutionOrderRecognition = () => {
    if (!executionOrderRecognition) return;
    if (executionOrderRecognition.dealId !== form.dealId || executionOrderRecognition.direction !== executionOrderDirection) {
      setExecutionOrderRecognition(null);
      setRecognitionError("识别结果与当前业务或订单方向不一致，请重新识别。");
      return;
    }
    const availableFields = (Object.keys(ORDER_RECOGNITION_FORM_FIELDS) as Array<keyof typeof ORDER_RECOGNITION_FORM_FIELDS>)
      .filter((fieldName) => Boolean(executionOrderRecognition.fields[fieldName].value));
    setForm((current) => Object.fromEntries(Object.entries(current).concat(availableFields.map((fieldName) => [ORDER_RECOGNITION_FORM_FIELDS[fieldName], executionOrderRecognition.fields[fieldName].value!]))) as Record<string, string>);
    setExecutionOrderAppliedFields(new Set(availableFields));
    notify("已填入订单识别字段", "success");
  };
  const applyContractRecognition = () => {
    if (!contractRecognition) return;
    const direction = form.contractDirection as "purchase" | "sale";
    const dealId = selectedContractDeal?.id || form.dealId;
    if (contractRecognition.dealId !== dealId || contractRecognition.direction !== direction) {
      setContractRecognition(null);
      setRecognitionApplied(false);
      setRecognitionError("识别结果与当前业务或合同方向不一致，请重新识别。");
      return;
    }
    const recognizedCosts = recognitionDirectCosts.flatMap((cost) =>
      cost.label.trim() && cost.amount.trim() ? [{ label: cost.label.trim(), amount: cost.amount.trim() }] : [],
    );
    setForm((current) => {
      const next: Record<string, string> = { ...current, commercialTermsMode: "priced" };
      for (const [fieldName, formName] of Object.entries(CONTRACT_RECOGNITION_FORM_FIELDS) as Array<[keyof ContractRecognition["fields"], string]>) {
        const value = recognitionFieldValues[fieldName] ?? contractRecognition.fields[fieldName]?.value;
        if (value) next[formName] = value;
      }
      const recognizedUnitPrice = recognitionFieldValues.unitPrice ?? contractRecognition.fields.unitPrice?.value;
      const recognizedTotalAmount = recognitionFieldValues.totalAmount ?? contractRecognition.fields.totalAmount?.value;
      if (recognizedUnitPrice) next.pricingMode = "unit_price";
      else if (recognizedTotalAmount) next.pricingMode = "total_amount";
      if (selection.kind === "contractRevision") {
        next.amendmentType = "content_update";
      }
      return next;
    });
    if (recognizedCosts.length > 0) notify("识别到其他费用，请保存合同并建立背靠背关系后单独追加。", "info");
    setRecognitionApplied(true);
    setRecognitionAppliedFields(new Set((Object.keys(CONTRACT_RECOGNITION_FORM_FIELDS) as Array<keyof ContractRecognition["fields"]>).filter((fieldName) => {
      const value = recognitionFieldValues[fieldName] ?? contractRecognition.fields[fieldName]?.value;
      return Boolean(value);
    })));
    notify(`已填入${direction === "purchase" ? "采购" : "销售"}合同的全部识别字段`, "success");
  };
  const applyRecognizedField = (fieldName: keyof ContractRecognition["fields"]) => {
    if (!contractRecognition) return;
    const direction = form.contractDirection as "purchase" | "sale";
    const dealId = selectedContractDeal?.id || form.dealId;
    if (contractRecognition.dealId !== dealId || contractRecognition.direction !== direction) {
      setContractRecognition(null);
      setRecognitionApplied(false);
      setRecognitionError("识别结果与当前业务或合同方向不一致，请重新识别。");
      return;
    }
    const formName = CONTRACT_RECOGNITION_FORM_FIELDS[fieldName];
    const value = recognitionFieldValues[fieldName] ?? contractRecognition.fields[fieldName]?.value;
    if (!formName || !value) return;
    setForm((current) => ({
      ...current,
      ...(CONTRACT_RECOGNITION_COMMERCIAL_FIELDS.has(fieldName) ? { commercialTermsMode: "priced" } : {}),
      ...(fieldName === "unitPrice" ? { pricingMode: "unit_price" } : fieldName === "totalAmount" ? { pricingMode: "total_amount" } : {}),
      [formName]: value,
    }));
    setRecognitionApplied(false);
    setRecognitionAppliedFields((current) => new Set(current).add(fieldName));
    notify(`已填入${CONTRACT_RECOGNITION_FIELD_LABELS[fieldName]}`, "success");
  };
  const recognitionPartyLabel = form.contractDirection === "purchase" ? "供应商往来单位" : "客户往来单位";
  const recognizedIdentitySuggestions = contractRecognition ? [
    { key: "first" as const, name: recognitionFieldValues.ownEntityName ?? contractRecognition.fields.ownEntityName.value, taxId: recognitionFieldValues.ownEntityTaxId ?? contractRecognition.fields.ownEntityTaxId.value, sourceText: contractRecognition.fields.ownEntityName.sourceText, confidence: contractRecognition.fields.ownEntityName.confidence },
    { key: "second" as const, name: recognitionFieldValues.counterpartyName ?? contractRecognition.fields.counterpartyName.value, taxId: recognitionFieldValues.counterpartyTaxId ?? contractRecognition.fields.counterpartyTaxId.value, sourceText: contractRecognition.fields.counterpartyName.sourceText, confidence: contractRecognition.fields.counterpartyName.confidence },
  ] : [];
  const changeRecognitionIdentityTarget = (key: "first" | "second", target: "ownEntity" | "party") => {
    const otherKey = key === "first" ? "second" : "first";
    setRecognitionIdentityTargets({ [key]: target, [otherKey]: target === "ownEntity" ? "party" : "ownEntity" } as Record<"first" | "second", "ownEntity" | "party">);
    setRecognitionIdentitySelections({ first: "", second: "" });
    setAddingOwnEntity(false);
    setAddingPartyRole(null);
    setRecognitionCreateTarget(null);
    setRecognitionCreateKey(null);
  };
  const confirmRecognizedIdentity = (key: "first" | "second") => {
    const target = recognitionIdentityTargets[key];
    const selectedId = recognitionIdentitySelections[key];
    if (!selectedId) return;
    set(target === "ownEntity" ? "ownEntityId" : "contractPartyId")(selectedId);
    setAddingOwnEntity(false);
    setAddingPartyRole(null);
    setRecognitionCreateTarget(null);
    setRecognitionCreateKey(null);
    notify(`已确认填入${target === "ownEntity" ? "我方签约主体" : recognitionPartyLabel}`, "success");
  };
  const beginRecognizedIdentityCreate = (key: "first" | "second", suggestion: { name: string | null; taxId: string | null }, target: "ownEntity" | "party") => {
    setRecognitionCreateKey(key);
    if (target === "ownEntity") {
      setAddingPartyRole(null);
      setAddingOwnEntity(true);
      setRecognitionCreateTarget("ownEntity");
      setNewOwnEntityName(suggestion.name ?? "");
      setNewOwnEntityTaxId(suggestion.taxId ?? "");
      setNewOwnEntityShortName("");
      return;
    }
    const role = form.contractDirection === "purchase" ? "supplier" : "customer";
    setAddingOwnEntity(false);
    setAddingPartyRole(role);
    setRecognitionCreateTarget("party");
    setNewPartyName(suggestion.name ?? "");
    setNewPartyTaxId(suggestion.taxId ?? "");
    setNewPartyContactName("");
    setNewPartyContactPhone("");
    setNewPartyCustomerGroupId(role === "customer" ? selectedContractDeal?.customerGroupId ?? "" : "");
  };
  const submitWorkflowDraft = async () => {
    if (pendingAttachmentCount) throw new ApiError("还有附件未上传成功，请重试或移除后再完成录入。已填写内容可以保存草稿。", 409);
    if (selection.kind === "legalContract" || (selection.kind === "contractRevision" && selection.contract?.status === "draft" && !selection.document)) {
      setShowContractValidation(true);
      validatedContractProductIds();
      if (!draftContext.dealId || !required("contractNumber", "ownEntityId", "contractPartyId")) throw new ApiError("请补齐合同编号、我方签约主体和往来单位；未完成时可保存草稿。", 400);
      if (form.commercialTermsMode !== "framework" && (!required("currency", "quantity", "quantityUnit", "taxBasis", "taxRate", "priceBasis", "paymentDays", "start", "end") || !required(form.pricingMode === "total_amount" ? "totalAmount" : "unitPrice"))) throw new ApiError("请补齐报价和履行条款，或选择框架合同；未完成时可保存草稿。", 400);
      if (selection.kind === "legalContract" && !currentDraftAttachments.length) throw new ApiError("请上传合同文件；文件还没准备好时可以先保存草稿。", 400);
    }
    const action = workflowDraftSubmitAction(selection);
    const acceptsPrimary = ["revise_legal_contract", "create_execution_basis", "create_other_cost", "reconcile_other_cost"].includes(action);
    const needsPrimary = selection.kind === "executionBasis" || selection.kind === "otherCostReconcile" || (selection.kind === "otherCost" && form.costEntryType === "actual") || (action === "revise_legal_contract" && (Boolean(selection.document) || form.amendmentType === "content_update" || form.amendmentType === "renewal"));
    if (needsPrimary && !selectedDraftAttachment) throw new ApiError("请选择本次录入的主凭证，作为金额或修订的依据。", 400);
    const result = await inputDraft.submit(action, currentDraftAttachments.map(attachment => ({ attachmentId: attachment.id, usage: acceptsPrimary && attachment.id === selectedDraftAttachment?.id ? "primary_evidence" : "formal_document" })));
    onSaved(result.replayed ? "已确认上次提交成功，未重复创建记录。" : selection.kind === "legalContract" ? "合同和附件已保存，可在合同与价格中继续核对并启用。" : "录入和附件已保存，业务数据已更新。");
  };
  const saveContractSide = async () => {
    if (draftEnabled) {
      setError(""); setSaving(true);
      try { await submitWorkflowDraft(); } catch (cause) { setError(errorMessage(cause)); } finally { setSaving(false); }
      return;
    }
    const direction = form.contractDirection as "purchase" | "sale";
    const dealId = selectedContractDeal?.id || form.dealId;
    const contractFile = contractFiles[direction];
    setError("");
    setShowContractValidation(true);
    try {
      const isFrameworkContract = form.commercialTermsMode === "framework";
      const productIds = validatedContractProductIds();
      if (!contractFile) throw new ApiError("请先上传合同文件。", 400);
      if (!dealId || !required("contractNumber", "ownEntityId", "contractPartyId")) throw new ApiError(`请完整填写合同编号、我方签约主体和${form.contractDirection === "purchase" ? "供应商" : "客户往来单位"}。`, 400);
      if (!isFrameworkContract && (!required("currency", "quantity", "quantityUnit", "taxBasis", "taxRate", "priceBasis", "paymentDays", "start", "end") || !required(form.pricingMode === "total_amount" ? "totalAmount" : "unitPrice"))) throw new ApiError("请填写高亮的报价和履行条款，或改为框架合同。", 400);
      setSaving(true);
      setContractSaveStatus((current) => ({ ...current, [direction]: "saving" }));
      const contract = await richerApi.createLegalContract({
        dealId,
        direction,
        contractStructure: isFrameworkContract ? "framework" : "complete",
        contractNumber: form.contractNumber,
        productIds,
        ownEntityId: form.ownEntityId,
        partyId: form.contractPartyId,
        ...(isFrameworkContract ? {} : {
          currency: form.currency as Currency,
          quantity: form.quantity,
          quantityUnit: form.quantityUnit,
          pricingMode: form.pricingMode as "unit_price" | "total_amount",
          ...(form.pricingMode === "total_amount" ? { totalAmount: form.totalAmount } : { unitPrice: form.unitPrice }),
          taxBasis: form.taxBasis as "tax_inclusive" | "tax_exclusive",
          taxRate: form.taxRate,
          priceBasis: form.priceBasis as "delivered" | "ex_works",
          paymentDays: Number(form.paymentDays || 0),
          executionStartDate: form.start,
          executionEndDate: form.end,
        }),
        signedDate: form.signedDate || undefined,
        effectiveDate: form.effectiveDate || undefined,
        expiryDate: form.expiryDate || undefined,
      });
      if (contractFile) {
        const documentType = contractDocumentTypes[direction];
        const documentKind = recognitionDocumentKind(documentType);
        try {
          await richerApi.uploadDocument({ fileName: contractFile.name, mimeType: contractFile.type || "application/octet-stream", base64: await fileToBase64(contractFile), linkedType: "legal_contract", linkedId: contract.id, documentKind });
        } catch (cause) {
          setContractSaveStatus((current) => ({ ...current, [direction]: "saved_missing_attachment" }));
          setError(`合同草稿已保存，但${RECOGNITION_DOCUMENT_TYPE_LABELS[documentType]}上传失败：${errorMessage(cause)}。请从合同台账重试上传。`);
          return;
        }
        setContractSaveStatus((current) => ({ ...current, [direction]: documentKind === "main_contract" ? "saved" : "saved_missing_attachment" }));
      }
      setContractDrafts((current) => ({ ...current, [direction]: form }));
      const savedFile = contractFiles[direction];
      const hasMainContract = savedFile ? recognitionDocumentKind(contractDocumentTypes[direction]) === "main_contract" : false;
      onSaved(`${direction === "purchase" ? "采购" : "销售"}合同草稿已保存${hasMainContract ? "" : "，正式合同文件（主件）待补"}。可继续为该业务新增其他合同。`);
    } catch (cause) {
      setContractSaveStatus((current) => ({ ...current, [direction]: "idle" }));
      setError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  };
  const createInlineCategory = async () => {
    setError("");
    try {
      setInlineSaving(true);
      const category = await richerApi.createCategory(newCategory);
      setCategories((current) => [...current, category]);
      set("productCategoryId")(category.id);
      setNewCategory("");
      setAddingCategory(false);
      notify("品类已新建", "success");
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setInlineSaving(false);
    }
  };
  const createInlineCustomerGroup = async () => {
    setError("");
    try {
      setInlineSaving(true);
      const name = newCustomerGroupName.trim();
      if (!name) throw new ApiError("请填写客户集团名称。", 400);
      const customerGroup = await richerApi.createCustomerGroup({ name });
      setCustomerGroups((current) => [...current, customerGroup]);
      onCustomerGroupCreated(customerGroup);
      set("customerGroupId")(customerGroup.id);
      setNewPartyCustomerGroupId(customerGroup.id);
      setNewCustomerGroupName("");
      setAddingCustomerGroup(false);
      notify("客户集团已新建并选中", "success");
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setInlineSaving(false);
    }
  };
  const createInlineProduct = async () => {
    setError("");
    try {
      setInlineSaving(true);
      if (!required("productName", "productCategoryId")) throw new ApiError("请完整填写品名和品类。", 400);
      const product = await richerApi.createProduct({
        name: form.productName,
        categoryId: form.productCategoryId,
        specification: form.specification || undefined,
      });
      setProducts((current) => [...current, product]);
      setForm((current) => ({
        ...current,
        productId: product.id,
        productCode: "",
        productName: "",
        productCategoryId: "",
        specification: "",
      }));
      setAddingProduct(false);
      setAddingCategory(false);
      notify("产品已新建并选中", "success");
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setInlineSaving(false);
    }
  };
  const createInlineParty = async () => {
    if (!addingPartyRole) return;
    setError("");
    try {
      setInlineSaving(true);
      const name = newPartyName.trim();
      if (!name) throw new ApiError("请填写往来单位名称。", 400);
      const customerGroupId = newPartyCustomerGroupId || selectedContractDeal?.customerGroupId || "";
      const party = await richerApi.createParty({
        name,
        roles: [addingPartyRole],
        ...(newPartyTaxId.trim() ? { taxId: newPartyTaxId.trim() } : {}),
        ...(newPartyContactName.trim() ? { contactName: newPartyContactName.trim() } : {}),
        ...(newPartyContactPhone.trim() ? { contactPhone: newPartyContactPhone.trim() } : {}),
        ...(addingPartyRole === "customer" && customerGroupId ? { customerGroupId } : {}),
      });
      setParties((current) => [...current, party]);
      const targetField = (selection.kind === "legalContract" || selection.kind === "contractRevision") ? "contractPartyId" : addingPartyRole === "supplier" ? "supplierId" : addingPartyRole === "customer" ? "customerId" : "carrierPartyId";
      const belongsToCurrentDeal = addingPartyRole !== "customer" || !selectedContractDeal?.customerGroupId || party.customerGroupId === selectedContractDeal.customerGroupId;
      if (belongsToCurrentDeal) set(targetField)(party.id);
      if (belongsToCurrentDeal && recognitionCreateTarget === "party" && recognitionCreateKey) {
        setRecognitionIdentitySelections((current) => ({ ...current, [recognitionCreateKey]: party.id }));
      }
      setNewPartyName("");
      setNewPartyTaxId("");
      setNewPartyContactName("");
      setNewPartyContactPhone("");
      setNewPartyCustomerGroupId("");
      setAddingPartyRole(null);
      setRecognitionCreateTarget(null);
      setRecognitionCreateKey(null);
      notify(belongsToCurrentDeal ? "往来单位已新建并选中" : "往来单位已新建；所属集团与当前业务不同，未填入本合同", "success");
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setInlineSaving(false);
    }
  };
  const createInlineOwnEntity = async () => {
    setError("");
    try {
      setInlineSaving(true);
      const name = newOwnEntityName.trim();
      if (!name) throw new ApiError("请填写主体名称。", 400);
      const ownEntity = await richerApi.createOwnEntity({
        name,
        ...(recognitionCreateTarget === "ownEntity" && newOwnEntityShortName.trim() ? { shortName: newOwnEntityShortName.trim() } : {}),
        ...(recognitionCreateTarget === "ownEntity" && newOwnEntityTaxId.trim() ? { taxId: newOwnEntityTaxId.trim() } : {}),
      });
      setOwnEntities((current) => [...current, ownEntity]);
      onOwnEntityCreated(ownEntity);
      set("ownEntityId")(ownEntity.id);
      if (recognitionCreateTarget === "ownEntity" && recognitionCreateKey) {
        setRecognitionIdentitySelections((current) => ({ ...current, [recognitionCreateKey]: ownEntity.id }));
      }
      setNewOwnEntityName("");
      setNewOwnEntityShortName("");
      setNewOwnEntityTaxId("");
      setAddingOwnEntity(false);
      setRecognitionCreateTarget(null);
      setRecognitionCreateKey(null);
      notify("主体已新建并选中", "success");
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setInlineSaving(false);
    }
  };
  const saveInlineTaxRate = () => {
    const value = newTaxRate.trim();
    if (!/^\d{1,3}(?:\.\d{1,2})?$/.test(value) || Number(value) > 100) {
      setError("增值税率请输入 0 至 100 之间、最多两位小数的百分比。");
      return;
    }
    set((selection.kind === "legalContract" || selection.kind === "contractRevision") ? "taxRate" : addingTaxRate === "purchase" ? "purchaseTaxRate" : "saleTaxRate")(String(Number(value)));
    setAddingTaxRate(null);
    setNewTaxRate("");
    setError("");
  };
  const removeDeal = () => { if (selection.deal) openDelete({ kind: "deals", id: selection.deal.id, name: selection.deal.code }); };
  const closeInlinePartyEditor = () => {
    setNewPartyName("");
    setNewPartyTaxId("");
    setNewPartyContactName("");
    setNewPartyContactPhone("");
    setNewPartyCustomerGroupId("");
    setAddingCustomerGroup(false);
    setNewCustomerGroupName("");
    setAddingPartyRole(null);
    setRecognitionCreateTarget(null);
    setRecognitionCreateKey(null);
    setError("");
  };
  const closeInlineOwnEntityEditor = () => {
    setNewOwnEntityName("");
    setNewOwnEntityShortName("");
    setNewOwnEntityTaxId("");
    setAddingOwnEntity(false);
    setRecognitionCreateTarget(null);
    setRecognitionCreateKey(null);
    setError("");
  };
  const inlineCustomerGroupEditor = addingCustomerGroup ? (
    <div className="richer-inline-create">
      <Field label="新客户集团名称" required value={newCustomerGroupName} onChange={setNewCustomerGroupName} />
      <Button disabled={inlineSaving} onClick={() => { setAddingCustomerGroup(false); setNewCustomerGroupName(""); }}>取消</Button>
      <Button disabled={inlineSaving || !newCustomerGroupName.trim()} variant="primary" onClick={() => void createInlineCustomerGroup()}>{inlineSaving ? "正在保存…" : "保存客户集团"}</Button>
    </div>
  ) : null;
  const inlinePartyEditor = addingPartyRole ? (
    <div className="richer-inline-create richer-inline-create--stacked">
      <strong>新增往来单位</strong>
      <FormGrid>
        <Field label="单位名称" required value={newPartyName} onChange={setNewPartyName} />
        <Field label="统一社会信用代码" value={newPartyTaxId} onChange={setNewPartyTaxId} />
        <Field label="联系人" value={newPartyContactName} onChange={setNewPartyContactName} />
        <Field label="联系电话" value={newPartyContactPhone} onChange={setNewPartyContactPhone} />
        <DisplayField label="往来单位角色" value={addingPartyRole === "supplier" ? "供应商" : addingPartyRole === "customer" ? "客户" : "物流商"} hint={recognitionCreateTarget === "party" ? "角色由当前合同方向确定" : "角色由当前入口确定"} />
        {addingPartyRole === "customer" ? <SelectField label="所属客户集团" required options={customerGroupOptions} value={newPartyCustomerGroupId || selectedContractDeal?.customerGroupId || ""} onChange={(value) => { setNewPartyCustomerGroupId(value); setAddingCustomerGroup(false); }} wrapOptionLabels createAction={boot.capabilities.createCustomers ? { label: "新增客户集团", onSelect: () => setAddingCustomerGroup(true) } : undefined} /> : null}
      </FormGrid>
      {addingPartyRole === "customer" ? inlineCustomerGroupEditor : null}
      {addingPartyRole === "customer" && selectedContractDeal?.customerGroupId ? <p className="richer-guidance">当前合同仅可选择“{selectedContractDeal.customerGroupName}”下的往来单位。</p> : null}
      <PageActions>
        <Button disabled={inlineSaving} onClick={closeInlinePartyEditor}>取消</Button>
        <Button disabled={inlineSaving || !newPartyName.trim() || (addingPartyRole === "customer" && !(newPartyCustomerGroupId || selectedContractDeal?.customerGroupId))} variant="primary" onClick={() => void createInlineParty()}>{inlineSaving ? "正在保存…" : "保存往来单位"}</Button>
      </PageActions>
    </div>
  ) : null;
  const inlineOwnEntityEditor = addingOwnEntity ? (
    <div className="richer-inline-create richer-inline-create--stacked">
      <strong>新增主体</strong>
      <FormGrid>
        <Field label="主体名称" required value={newOwnEntityName} onChange={setNewOwnEntityName} />
        {recognitionCreateTarget === "ownEntity" ? <Field label="主体简称" value={newOwnEntityShortName} onChange={setNewOwnEntityShortName} /> : null}
        {recognitionCreateTarget === "ownEntity" ? <Field label="统一社会信用代码" value={newOwnEntityTaxId} onChange={setNewOwnEntityTaxId} /> : null}
      </FormGrid>
      {recognitionCreateTarget === "ownEntity" ? <p className="richer-guidance">核对后保存并选中。</p> : <p className="richer-guidance">简称和税号可在资料中心补充。</p>}
      <PageActions>
        <Button disabled={inlineSaving} onClick={closeInlineOwnEntityEditor}>取消</Button>
        <Button disabled={inlineSaving || !newOwnEntityName.trim()} variant="primary" onClick={() => void createInlineOwnEntity()}>{inlineSaving ? "正在保存…" : recognitionCreateTarget === "ownEntity" ? "保存并选中" : "保存主体"}</Button>
      </PageActions>
    </div>
  ) : null;
  const inlineTaxRateEditor = addingTaxRate ? (
    <div className="richer-inline-create">
      <Field label={`新增${selection.kind === "legalContract" || selection.kind === "contractRevision" ? "合同" : addingTaxRate === "purchase" ? "采购" : "销售"}增值税率（%）`} required inputMode="decimal" value={newTaxRate} onChange={setNewTaxRate} />
      <Button disabled={!newTaxRate.trim()} onClick={saveInlineTaxRate}>添加增值税率</Button>
    </div>
  ) : null;
  const inlineQuantityUnitEditor = addingQuantityUnit ? (
    <div className="richer-inline-create">
      <Field label="新增数量单位" required maxLength={40} value={newQuantityUnit} onChange={setNewQuantityUnit} />
      <Button disabled={!newQuantityUnit.trim()} onClick={() => { set("quantityUnit")(newQuantityUnit.trim()); setAddingQuantityUnit(false); setNewQuantityUnit(""); }}>使用此单位</Button>
    </div>
  ) : null;
  const save = async () => {
    setError("");
    try {
      setSaving(true);
      if (draftEnabled) { await submitWorkflowDraft(); return; }
      if (selection.kind === "party" || selection.kind === "partyEdit") {
        if (!required("name")) throw new ApiError("请填写单位名称。", 400);
        if (selectedPartyRoles.length === 0) throw new ApiError("请至少选择一个单位角色。", 400);
        const payload = {
          name: form.name,
          taxId: form.taxId || undefined,
          customerGroupId: selectedPartyRoles.includes("customer") ? form.customerGroupId || undefined : undefined,
          roles: selectedPartyRoles,
          contactName: form.contactName || undefined,
          contactPhone: form.contactPhone || undefined,
        };
        if (selection.kind === "partyEdit" && selection.party) await richerApi.updateParty(selection.party.id, { ...payload, status: form.partyStatus as Party["status"] });
        else await richerApi.createParty(payload);
      }
      if (selection.kind === "customerGroup" || selection.kind === "customerGroupEdit") {
        if (!required("name")) throw new ApiError("请填写客户集团名称。", 400);
        if (selection.kind === "customerGroupEdit" && selection.customerGroup) await richerApi.updateCustomerGroup(selection.customerGroup.id, { name: form.name, status: form.masterStatus as CustomerGroup["status"] });
        else await richerApi.createCustomerGroup({ name: form.name });
      }
      if (selection.kind === "ownEntity" || selection.kind === "ownEntityEdit") {
        if (!required("name")) throw new ApiError("请填写主体名称。", 400);
        const payload = { name: form.name, shortName: form.shortName || undefined, taxId: form.taxId || undefined };
        if (selection.kind === "ownEntityEdit" && selection.ownEntity) await richerApi.updateOwnEntity(selection.ownEntity.id, { ...payload, status: form.masterStatus as OwnEntity["status"] });
        else await richerApi.createOwnEntity(payload);
      }
      if (selection.kind === "category" || selection.kind === "categoryEdit") {
        if (!required("category")) throw new ApiError("请填写品类名称。", 400);
        if (selection.kind === "categoryEdit" && selection.category) await richerApi.updateCategory(selection.category.id, { name: form.category, status: form.masterStatus as Category["status"] });
        else await richerApi.createCategory(form.category);
      }
      if (selection.kind === "product" || selection.kind === "productEdit") {
        if (!required("productName", "productCategoryId")) throw new ApiError("请完整填写品名和品类。", 400);
        const payload = { name: form.productName, categoryId: form.productCategoryId, specification: form.specification || undefined };
        if (selection.kind === "productEdit" && selection.product) await richerApi.updateProduct(selection.product.id, { ...payload, status: form.masterStatus as Product["status"] });
        else await richerApi.createProduct(payload);
      }
      if (selection.kind === "businessPortfolio" || selection.kind === "businessPortfolioEdit") {
        if (!required("name", "customerGroupId")) throw new ApiError("请选择客户集团并填写业务组名称。", 400);
        if (selection.kind === "businessPortfolioEdit" && selection.businessPortfolio) await richerApi.updateBusinessPortfolio(selection.businessPortfolio.id, { name: form.name, status: form.masterStatus as BusinessPortfolio["status"] });
        else await richerApi.createBusinessPortfolio({ customerGroupId: form.customerGroupId, name: form.name });
      }
      if (selection.kind === "deal") {
        if (!required("customerGroupId", "productId") || (boot.businessPortfoliosSupported && !required("businessPortfolioId")) || (boot.capabilities.assignDealOwners && !required("ownerAuthUserId")))
          throw new ApiError("请选择客户集团、业务组、品名和业务负责人。", 400);
        await richerApi.createDeal({
          customerGroupId: form.customerGroupId,
          ...(form.businessPortfolioId ? { businessPortfolioId: form.businessPortfolioId } : {}),
          productId: form.productId,
          ownerAuthUserId: boot.capabilities.assignDealOwners
            ? form.ownerAuthUserId
            : undefined,
        });
      }
      if (selection.kind === "dealEdit") {
        const needsCustomerBinding = Boolean(selection.deal && !selection.deal.customerGroupId && boot.capabilities.manageMasterData);
        if (!selection.deal || !required("productId") || (needsCustomerBinding && !required("customerGroupId")) || (boot.capabilities.assignDealOwners && !required("ownerAuthUserId")))
          throw new ApiError("请完整填写可编辑的业务信息。", 400);
        await richerApi.updateDeal(selection.deal.id, {
          ...(needsCustomerBinding ? { customerGroupId: form.customerGroupId } : {}),
          ...(form.businessPortfolioId ? { businessPortfolioId: form.businessPortfolioId } : {}),
          productId: form.productId,
          ...(boot.capabilities.assignDealOwners ? { ownerAuthUserId: form.ownerAuthUserId } : {}),
        });
      }
      if (selection.kind === "legalContract") {
        setShowContractValidation(true);
        const dealId = selection.deal?.id || form.dealId;
        const isFrameworkContract = form.commercialTermsMode === "framework";
        const productIds = validatedContractProductIds();
        if (!dealId || !required("contractNumber", "ownEntityId", "contractPartyId")) throw new ApiError(`请完整填写合同编号、我方签约主体和${form.contractDirection === "purchase" ? "供应商" : "客户往来单位"}。`, 400);
        if (!isFrameworkContract && (!required("currency", "quantity", "quantityUnit", "taxBasis", "taxRate", "priceBasis", "paymentDays", "start", "end") || !required(form.pricingMode === "total_amount" ? "totalAmount" : "unitPrice"))) throw new ApiError("请填写高亮的报价和履行条款，或改为框架合同。", 400);
        await richerApi.createLegalContract({
          dealId,
          direction: form.contractDirection as "purchase" | "sale",
          contractStructure: isFrameworkContract ? "framework" : "complete",
          contractNumber: form.contractNumber,
          productIds,
          ...(isFrameworkContract ? { ownEntityId: form.ownEntityId, partyId: form.contractPartyId } : contractCommercialPayload()),
          signedDate: form.signedDate || undefined,
          effectiveDate: form.effectiveDate || undefined,
          expiryDate: form.expiryDate || undefined,
        });
      }
      if (selection.kind === "contractLink") {
        if (!selection.contract || !required("counterpartContractId")) throw new ApiError("请选择要绑定的对向合同。", 400);
        await richerApi.createContractLink(selection.contract.direction === "purchase"
          ? { purchaseContractId: selection.contract.id, saleContractId: form.counterpartContractId }
          : { purchaseContractId: form.counterpartContractId, saleContractId: selection.contract.id });
      }
      if (selection.kind === "contractRevision") {
        setShowContractValidation(true);
        if (!selection.contract) throw new ApiError("合同不存在。", 404);
        const editingDraft = !selection.document && selection.contract.status === "draft";
        if (editingDraft) {
          const isFrameworkContract = selection.contract.contractStructure === "framework";
          const productIds = validatedContractProductIds();
          if (!required("contractNumber", "ownEntityId", "contractPartyId")) throw new ApiError(`请完整填写合同编号、我方签约主体和${form.contractDirection === "purchase" ? "供应商" : "客户往来单位"}。`, 400);
          if (!isFrameworkContract && (!required("currency", "quantity", "quantityUnit", "taxBasis", "taxRate", "priceBasis", "paymentDays", "start", "end") || !required(form.pricingMode === "total_amount" ? "totalAmount" : "unitPrice"))) throw new ApiError("请填写高亮的报价和履行条款。", 400);
          await richerApi.updateDraftLegalContract(selection.contract.id, {
            contractNumber: form.contractNumber,
            productIds,
            ...(isFrameworkContract ? { ownEntityId: form.ownEntityId, partyId: form.contractPartyId } : contractCommercialPayload()),
            signedDate: form.signedDate || undefined,
            effectiveDate: form.effectiveDate || undefined,
            expiryDate: form.expiryDate || undefined,
          });
        } else {
        if (!required("contractNumber", "changeReason")) throw new ApiError("请完整填写合同修订内容和原因。", 400);
        const productIds = validatedContractProductIds();
        if (selection.document) {
          if (!file) throw new ApiError("请选择新版正式合同文件（主件）。", 400);
          await richerApi.reviseLegalContract(selection.contract.id, { amendmentType: "administrative", changeReason: form.changeReason, contractNumber: form.contractNumber, productIds, fileName: file.name, mimeType: file.type || "application/octet-stream", base64: await fileToBase64(file), documentKind: "main_contract" });
        } else {
          if ((form.amendmentType === "content_update" || form.amendmentType === "renewal") && !file) throw new ApiError("内容变更或续签必须选择报价单、补充协议或新版正式合同文件（主件）。", 400);
          await richerApi.reviseLegalContract(selection.contract.id, { amendmentType: form.amendmentType as "administrative" | "content_update" | "renewal", changeReason: form.changeReason, contractNumber: form.contractNumber, productIds, signedDate: form.signedDate || undefined, effectiveDate: form.effectiveDate || undefined, expiryDate: form.expiryDate || undefined, ...(file ? { fileName: file.name, mimeType: file.type || "application/octet-stream", base64: await fileToBase64(file), documentKind: form.revisionDocumentKind as "main_contract" | "quotation" | "addendum" } : {}) });
        }
        }
      }
      if (selection.kind === "contractFile") {
        setShowContractValidation(true);
        if (!selection.contract || !file) throw new ApiError("请选择正式合同文件（主件）。", 400);
        if (selection.document && !required("changeReason")) throw new ApiError("更新主件必须填写变更原因。", 400);
        await richerApi.uploadDocument({ fileName: file.name, mimeType: file.type || "application/octet-stream", base64: await fileToBase64(file), linkedType: "legal_contract", linkedId: selection.contract.id, documentKind: "main_contract", replacesDocumentId: selection.document?.id, changeReason: form.changeReason || undefined });
      }
      if (selection.kind === "executionBasis") {
        if (!selection.contract || !file || !required("basisNumber", "basisSourceType")) throw new ApiError("请填写执行依据编号并上传报价单、补充协议、合同正文或确认订单。", 400);
        const saveAsDraft = form.basisSaveMode === "draft";
        if (!saveAsDraft && (!required("quantity", "quantityUnit", "start", "end", "priceStartDate", "currency", "taxBasis", "taxRate", "priceBasis", "paymentDays") || !required(form.pricingMode === "total_amount" ? "totalAmount" : "unitPrice"))) throw new ApiError("完成执行依据前，请补齐数量、期间、价格、税率、账期和交付方式。", 400);
        if (form.basisPurpose === "price_change" && !required("targetBasisId", "priceStartDate")) throw new ApiError("请选择要调整的执行依据和新价生效日。", 400);
        await richerApi.createExecutionBasis(selection.contract.id, {
          basisNumber: form.basisNumber,
          sourceType: form.basisSourceType as ExecutionBasis["sourceType"],
          purpose: form.basisPurpose as ExecutionBasis["purpose"],
          targetBasisId: form.targetBasisId || undefined,
          quantity: form.quantity || undefined,
          quantityUnit: form.quantityUnit || undefined,
          validFrom: form.start || undefined,
          validTo: form.end || undefined,
          currency: form.currency as Currency,
          pricingMode: form.pricingMode as "unit_price" | "total_amount",
          ...(form.pricingMode === "total_amount" ? { totalAmount: form.totalAmount || undefined } : { unitPrice: form.unitPrice || undefined }),
          taxBasis: form.taxBasis as "tax_inclusive" | "tax_exclusive",
          taxRate: form.taxRate || undefined,
          priceBasis: form.priceBasis as "delivered" | "ex_works",
          paymentDays: form.paymentDays === "" ? undefined : Number(form.paymentDays),
          priceStartDate: form.priceStartDate || undefined,
          priceEndDate: form.priceEndDate || undefined,
          changeReason: form.changeReason || undefined,
          saveAsDraft,
          fileName: file.name,
          mimeType: file.type || "application/octet-stream",
          base64: await fileToBase64(file),
        });
      }
      if (selection.kind === "legalEvent") {
        if (!selection.contract || !file || !required("legalEventType", "lastExecutableDate", "reason")) throw new ApiError("请填写最后可执行日期和原因，并上传终止或解约证据。", 400);
        await richerApi.createContractLegalEvent(selection.contract.id, { eventType: form.legalEventType as "termination" | "rescission", lastExecutableDate: form.lastExecutableDate, reason: form.reason, fileName: file.name, mimeType: file.type || "application/octet-stream", base64: await fileToBase64(file) });
      }
      if (selection.kind === "contractAmount") {
        if (!selection.contract || !required("amountType", "financialEffect", "amount", "currency", "occurredOn", "amountStatus", "reason")) throw new ApiError("请完整填写合同额外金额。", 400);
        await richerApi.createContractAmountItem(selection.contract.id, {
          legalEventId: form.legalEventId || undefined,
          amountType: form.amountType as "compensation" | "penalty" | "price_difference" | "discount_refund" | "termination_compensation" | "rescission_compensation" | "other",
          financialEffect: form.financialEffect as "increase_receivable" | "decrease_receivable" | "increase_payable" | "decrease_payable",
          amount: form.amount,
          currency: form.currency as Currency,
          occurredOn: form.occurredOn,
          expectedPaymentDate: form.expectedPaymentDate || undefined,
          status: form.amountStatus as "expected" | "confirmed" | "received" | "paid",
          reason: form.reason,
          notes: form.notes || undefined,
          ...(file ? { fileName: file.name, mimeType: file.type || "application/octet-stream", base64: await fileToBase64(file) } : {}),
        });
      }
      if (selection.kind === "otherCost") {
        if (!selection.contractLink || !required("costType", "name", "currency", "costEntryType", "amount", "occurredOn")) throw new ApiError("请完整填写其他成本。", 400);
        if (form.costEntryType === "actual" && !file) throw new ApiError("登记实际成本必须上传对账单或费用凭证。", 400);
        await richerApi.createOtherCost(selection.contractLink.id, {
          costType: form.costType as Parameters<typeof richerApi.createOtherCost>[1]["costType"],
          label: form.name,
          currency: form.currency as Currency,
          entryType: form.costEntryType as "estimate" | "actual",
          amount: form.amount,
          occurredOn: form.occurredOn,
          periodStart: form.periodStart || undefined,
          periodEnd: form.periodEnd || undefined,
          expectedPaymentDate: form.expectedPaymentDate || undefined,
          notes: form.notes || undefined,
          ...(file ? { fileName: file.name, mimeType: file.type || "application/octet-stream", base64: await fileToBase64(file) } : {}),
        });
      }
      if (selection.kind === "otherCostReconcile") {
        if (!selection.otherCost || !file || !required("amount", "occurredOn")) throw new ApiError("请填写实际金额并上传对账单或费用凭证。", 400);
        await richerApi.reconcileOtherCost(selection.otherCost.id, {
          actualAmount: form.amount,
          occurredOn: form.occurredOn,
          expectedPaymentDate: form.expectedPaymentDate || undefined,
          notes: form.notes || undefined,
          fileName: file.name,
          mimeType: file.type || "application/octet-stream",
          base64: await fileToBase64(file),
        });
      }
      if (selection.kind === "execution") {
        if (!required("dealId", "purchaseExecutionBasisId", "saleExecutionBasisId", "executionDate", "quantity"))
          throw new ApiError("请选择业务对应的采购执行依据和销售执行依据，并完整填写订单。", 400);
        const execution = await richerApi.createExecution({
          dealId: form.dealId,
          purchaseExecutionBasisId: form.purchaseExecutionBasisId,
          saleExecutionBasisId: form.saleExecutionBasisId,
          executionDate: form.executionDate,
          quantity: form.quantity,
          reference: form.reference || undefined,
        });
        if (executionOrderFile) {
          try {
            await richerApi.uploadDocument({ fileName: executionOrderFile.name, mimeType: executionOrderFile.type || "application/octet-stream", base64: await fileToBase64(executionOrderFile), linkedType: "execution", linkedId: execution.id, documentKind: "order" });
          } catch (cause) {
            onSaved(`订单已登记，但附件上传失败：${errorMessage(cause)}。请在附件资料中补传该订单文件。`, "error");
            return;
          }
        }
      }
      if (selection.kind === "freight") {
        if (
          !required("carrierPartyId", "reference", "amount") ||
          selectedExecutionIds.length === 0
        )
          throw new ApiError("请完整填写运费单并至少选择一条执行记录。", 400);
        await richerApi.createFreightOrder({
          carrierPartyId: form.carrierPartyId,
          reference: form.reference,
          amount: form.amount,
          borneBy: form.borneBy as "company" | "supplier" | "customer",
          executionIds: selectedExecutionIds,
        });
      }
      if (selection.kind === "settlement") {
        if (!required("dealId", "settlementContractId", "direction", "periodStart", "periodEnd"))
          throw new ApiError("请完整填写结算周期。", 400);
        await richerApi.createSettlementPeriod({
          dealId: form.dealId,
          contractId: form.settlementContractId,
          direction: form.direction as "receivable" | "payable",
          periodStart: form.periodStart,
          periodEnd: form.periodEnd,
        });
      }
      if (selection.kind === "confirm") {
        if (
          !selection.period ||
          periodExecutions.length === 0 ||
          periodExecutions.some((row) => !confirmedAmounts[row.id]?.trim())
        )
          throw new ApiError("请逐行填写本期间全部执行记录的确认金额。", 400);
        await richerApi.confirmSettlement(
          selection.period.id,
          periodExecutions.map((row) => ({
            executionId: row.id,
            confirmedAmount: confirmedAmounts[row.id],
          })),
        );
      }
      if (selection.kind === "reopen") {
        if (!selection.period || !required("reason"))
          throw new ApiError("请说明重开原因。", 400);
        await richerApi.reopenSettlement(selection.period.id, form.reason);
      }
      if (selection.kind === "adjustment") {
        if (!selection.period || !required("executionId", "amount", "reason"))
          throw new ApiError("请完整填写调整。", 400);
        await richerApi.addAdjustment(selection.period.id, {
          executionId: form.executionId,
          amount: form.amount,
          reason: form.reason,
        });
      }
      if (selection.kind === "document") {
        if (!file || !required("linkedType", "linkedId"))
          throw new ApiError("请选择文件和真实关联对象。", 400);
        await richerApi.uploadDocument({
          fileName: file.name,
          mimeType: file.type || "application/octet-stream",
          base64: await fileToBase64(file),
          linkedType: form.linkedType as LinkedType,
          linkedId: form.linkedId,
          documentKind: form.linkedType === "settlement_period" ? "reconciliation_statement" : "supporting",
        });
      }
      onSaved("保存成功，已刷新服务端证据。");
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setSaving(false);
    }
  };
  const title: Record<Exclude<ModalKind, null>, string> = {
    party: "新增往来单位",
    partyEdit: "编辑往来单位",
    customerGroup: "新增客户集团",
    customerGroupEdit: "编辑客户集团",
    businessPortfolio: "新建业务组",
    businessPortfolioEdit: "编辑业务组",
    ownEntity: "新增主体",
    ownEntityEdit: "编辑主体",
    category: "新增品类",
    categoryEdit: "编辑品类",
    product: "新增产品",
    productEdit: "编辑产品",
    deal: "新建具体业务",
    dealEdit: "编辑业务",
    legalContract: "新增一份合同",
    contractRevision: "新增合同修订",
    contractLink: "建立背靠背关系",
    contractFile: "上传正式合同文件",
    executionBasis: "新增执行依据",
    legalEvent: "登记合同终止 / 解约",
    contractAmount: "登记合同额外金额",
    otherCost: "追加其他成本",
    otherCostReconcile: "登记实际成本并冲抵预估",
    execution: "登记订单",
    freight: "录入运费单",
    settlement: "创建结算周期",
    document: "上传资料",
    confirm: "确认结算版本",
    reopen: "重开结算期间",
    adjustment: "新增结算调整",
  };
  const hasSavedContract = selection.kind === "legalContract" && (
    contractSaveStatus.purchase === "saved" ||
    contractSaveStatus.purchase === "saved_missing_attachment" ||
    contractSaveStatus.sale === "saved" ||
    contractSaveStatus.sale === "saved_missing_attachment"
  );
  const nestedMasterDataOpen = (selection.kind === "legalContract" || selection.kind === "contractRevision") && (addingOwnEntity || Boolean(addingPartyRole));
  const closeWorkflow = async () => {
    if (!draftEnabled) { if (hasSavedContract) onSaved(""); else onClose(); return; }
    if (pendingAttachmentCount && !await confirm({ title: "保存字段并离开？", message: "已保存的字段和附件会保留。尚未上传成功的本机文件无法随草稿恢复，下次需要重新选择。", confirmLabel: "保存字段并离开" })) return;
    setSaving(true);
    try { if (inputDraft.dirty || inputDraft.draft) await inputDraft.save(); onClose(); }
    catch (cause) { setError(errorMessage(cause)); }
    finally { setSaving(false); }
  };
  const onContractTabKeyDown = (event: KeyboardEvent<HTMLButtonElement>, direction: "purchase" | "sale") => {
    const directions = ["purchase", "sale"] as const;
    const current = directions.indexOf(direction);
    const target = event.key === "Home" ? 0 : event.key === "End" ? directions.length - 1 : event.key === "ArrowRight" ? (current + 1) % directions.length : event.key === "ArrowLeft" ? (current - 1 + directions.length) % directions.length : -1;
    if (target < 0) return;
    event.preventDefault();
    const next = directions[target]!;
    switchContractDirection(next);
    document.getElementById(`contract-tab-${next}`)?.focus();
  };
  return (
    <>
    <Modal className={draftEnabled ? "richer-input-workspace" : selection.kind === "legalContract" || (selection.kind === "contractRevision" && selection.contract?.status === "draft" && !selection.document) ? "richer-contract-modal" : undefined} open closeOnEscape={!saving && !inlineSaving && !nestedMasterDataOpen} hideCloseButton={saving || inlineSaving || nestedMasterDataOpen} title={selection.kind === "contractRevision" && selection.document ? "更新正式合同文件" : selection.kind === "contractRevision" && selection.contract?.status === "draft" ? "编辑合同草稿" : selection.kind === "contractRevision" ? "编辑正式合同" : selection.kind === "executionBasis" && selection.executionBasis ? "调整执行价格" : title[selection.kind]} onClose={closeWorkflow}>
      <div onSubmit={(event) => event.preventDefault()}>
      <Stack compact>
        {draftEnabled ? <div className="richer-input-workspace__summary"><p>可以先上传资料，也可以先填写。未完成的内容会自动保存到“我的草稿”。</p><InputDraftSaveStatus state={inputDraft.saveState} savedAt={inputDraft.draft?.updatedAt} error={inputDraft.error} pendingAttachmentCount={pendingAttachmentCount} /></div> : null}
        <fieldset className={`richer-input-workspace__fields${draftEnabled && ["legalContract", "contractRevision", "executionBasis", "document", "contractFile"].includes(selection.kind) ? " richer-input-workspace__fields--split" : ""}`} disabled={saving || inlineSaving || inputDraft.saveState === "loading"}>
        {draftEnabled ? <aside className="richer-input-workspace__files"><details className="richer-input-workspace__attachments" open={selection.kind !== "deal" && selection.kind !== "dealEdit" && selection.kind !== "settlement" && selection.kind !== "confirm"}>
          <summary>附件资料 {currentDraftAttachments.length ? `· ${currentDraftAttachments.length} 份已保存` : "· 支持拖拽、粘贴和多选"}</summary>
          <DraftAttachments draftId={inputDraft.draft?.id} attachments={inputDraft.attachments} disabled={saving || inlineSaving} uploadAttachment={inputDraft.uploadAttachment} removeAttachment={inputDraft.removeAttachment} defaultRole={(selection.kind === "legalContract" || selection.kind === "contractFile" ? "main_contract" : selection.kind === "execution" ? "order" : selection.kind === "executionBasis" ? "quotation" : selection.kind === "contractRevision" ? form.revisionDocumentKind : selection.kind === "settlement" || selection.kind === "confirm" ? "reconciliation_statement" : "supporting") as InputDraftAttachmentRole} onPendingCountChange={setPendingAttachmentCount} />
          {currentDraftAttachments.length > 1 ? <SelectField label="本次识别或金额核对的主凭证" value={form.primaryAttachmentId} options={currentDraftAttachments.map(row => ({ value: row.id, label: row.fileName }))} onChange={set("primaryAttachmentId")} /> : null}
        </details>{["legalContract", "contractRevision", "executionBasis", "document", "contractFile"].includes(selection.kind) ? <DraftAttachmentPreview draftId={inputDraft.draft?.id} attachment={selectedDraftAttachment} /> : null}</aside> : null}
        <div className="richer-input-workspace__form">
        {selection.kind === "party" || selection.kind === "partyEdit" ? (
          <Stack compact>
          <FormGrid>
            <Field
              label="单位名称"
              required
              value={form.name}
              onChange={set("name")}
            />
            <Field label="统一社会信用代码 / 税号" value={form.taxId} onChange={set("taxId")} />
            {selectedPartyRoles.includes("customer") ? <SelectField label="归属客户集团" required options={customerGroupOptions} value={form.customerGroupId} onChange={(value) => { set("customerGroupId")(value); setAddingCustomerGroup(false); }} createAction={boot.capabilities.createCustomers ? { label: "新增客户集团", onSelect: () => setAddingCustomerGroup(true) } : undefined} /> : null}
            <Field
              label="联系人"
              value={form.contactName}
              onChange={set("contactName")}
            />
            <Field
              label="联系电话"
              value={form.contactPhone}
              onChange={set("contactPhone")}
            />
            {selection.kind === "partyEdit" ? <SelectField label="状态" options={[{ value: "active", label: "启用" }, { value: "inactive", label: "停用" }]} value={form.partyStatus} onChange={set("partyStatus")} sortOptions={false} /> : null}
          </FormGrid>
          <div className="richer-checkbox-grid" role="group" aria-label="单位角色">
            {PARTY_ROLES.map((role) => <CheckboxField key={role.value} label={role.label} checked={selectedPartyRoles.includes(role.value as PartyRole)} onCheckedChange={(checked) => setSelectedPartyRoles((current) => boot.capabilities.manageMasterData ? (checked ? [...new Set([...current, role.value as PartyRole])] : current.filter((item) => item !== role.value)) : (checked ? [role.value as PartyRole] : []))} />)}
          </div>
          {selectedPartyRoles.includes("customer") ? inlineCustomerGroupEditor : null}
          </Stack>
        ) : null}
        {selection.kind === "customerGroup" || selection.kind === "customerGroupEdit" ? (
          <Stack compact>
            <div className="richer-customer-title-note"><ShieldCheck aria-hidden="true" size={18} /><div><strong>客户集团仅用于归总</strong><span>签约、开票和收付款主体在往来单位维护。</span></div></div>
            <FormGrid>
              <Field label="客户集团名称" required value={form.name} onChange={set("name")} />
              {selection.kind === "customerGroupEdit" ? <SelectField label="状态" options={[{ value: "active", label: "启用" }, { value: "inactive", label: "停用" }]} value={form.masterStatus} onChange={set("masterStatus")} sortOptions={false} /> : null}
            </FormGrid>
          </Stack>
        ) : null}
        {selection.kind === "businessPortfolio" || selection.kind === "businessPortfolioEdit" ? (
          <Stack compact>
            <p className="richer-guidance">业务组只用于管理聚合；合同、订单、对账和资料必须归属具体业务。</p>
            <FormGrid>
              {selection.businessPortfolio || selection.customerGroup ? <DisplayField label="客户集团" value={selection.customerGroup?.name ?? customerGroups.find((group) => group.id === selection.businessPortfolio?.customerGroupId)?.name ?? "客户集团"} /> : <SelectField label="客户集团" required options={customerGroupOptions} value={form.customerGroupId} onChange={set("customerGroupId")} />}
              <Field label="业务组名称" required value={form.name} onChange={set("name")} />
              {selection.kind === "businessPortfolioEdit" ? <SelectField label="状态" options={[{ value: "active", label: "进行中" }, { value: "archived", label: "已归档" }]} value={form.masterStatus} onChange={set("masterStatus")} sortOptions={false} /> : null}
            </FormGrid>
          </Stack>
        ) : null}
        {selection.kind === "ownEntity" || selection.kind === "ownEntityEdit" ? <FormGrid><Field label="主体名称" required value={form.name} onChange={set("name")} /><Field label="主体简称" value={form.shortName} onChange={set("shortName")} /><Field label="统一社会信用代码 / 税号" value={form.taxId} onChange={set("taxId")} />{selection.kind === "ownEntityEdit" ? <SelectField label="状态" options={[{ value: "active", label: "启用" }, { value: "inactive", label: "停用" }]} value={form.masterStatus} onChange={set("masterStatus")} sortOptions={false} /> : null}</FormGrid> : null}
        {selection.kind === "category" || selection.kind === "categoryEdit" ? <FormGrid><Field label="品类名称" required value={form.category} onChange={set("category")} />{selection.kind === "categoryEdit" ? <SelectField label="状态" options={[{ value: "active", label: "启用" }, { value: "inactive", label: "停用" }]} value={form.masterStatus} onChange={set("masterStatus")} sortOptions={false} /> : null}</FormGrid> : null}
        {selection.kind === "product" || selection.kind === "productEdit" ? <Stack compact>{selection.kind === "productEdit" ? <DisplayField label="产品编号" value={form.productCode} hint="自动生成，不可修改" /> : <p className="richer-guidance">保存后生成产品编号；计量单位在每份合同中维护。</p>}<FormGrid><Field label="品名" required value={form.productName} onChange={set("productName")} /><SelectField label="所属品类" required options={productCategoryOptions} value={form.productCategoryId} onChange={(value) => { set("productCategoryId")(value); setAddingCategory(false); }} sortOptions={false} createAction={boot.capabilities.manageMasterData ? { label: "新增品类", onSelect: () => setAddingCategory(true) } : undefined} /><Field label="规格型号" value={form.specification} onChange={set("specification")} />{selection.kind === "productEdit" ? <SelectField label="状态" options={[{ value: "active", label: "启用" }, { value: "inactive", label: "停用" }]} value={form.masterStatus} onChange={set("masterStatus")} sortOptions={false} /> : null}</FormGrid></Stack> : null}
        {(selection.kind === "product" || selection.kind === "productEdit") && addingCategory ? <div className="richer-inline-create"><Field label="新品类名称" required value={newCategory} onChange={setNewCategory} /><Button disabled={!newCategory.trim() || inlineSaving} onClick={() => void createInlineCategory()}>{inlineSaving ? "正在保存…" : "保存品类"}</Button></div> : null}
        {selection.kind === "deal" || selection.kind === "dealEdit" ? (
          <div className="richer-deal-form-sections">
            <fieldset className="richer-form-section">
              <legend>客户与产品</legend>
              <p className="richer-guidance">{selection.kind === "dealEdit" && !selection.deal?.customerGroupId ? "历史业务未绑定集团；管理员或财务可补绑，编码不变。" : selection.kind === "dealEdit" ? "业务可在同一客户集团的进行中业务组之间调整；销售合同可选择集团内往来单位。" : "保存后生成业务编号；签约主体在销售合同中选择。"}</p>
              <FormGrid>
                {selection.businessPortfolio ? <DisplayField label="客户集团" value={customerGroups.find((group) => group.id === selection.businessPortfolio?.customerGroupId)?.name ?? "已绑定客户集团"} hint="从业务组内新建，不可修改" /> : selection.deal?.customerGroupId ? <DisplayField label="客户集团" value={selection.deal.customerGroupName ?? "已绑定客户集团"} hint="业务组必须属于该集团" /> : <SelectField label="客户集团" required options={customerGroupOptions} value={form.customerGroupId} onChange={(value) => { set("customerGroupId")(value); set("businessPortfolioId")(""); setAddingCustomerGroup(false); }} createAction={boot.capabilities.createCustomers ? { label: "新增客户集团", onSelect: () => setAddingCustomerGroup(true) } : undefined} />}
                {boot.businessPortfoliosSupported ? selection.businessPortfolio ? <DisplayField label="业务组" value={selection.businessPortfolio.name} hint="具体业务将归入当前业务组" /> : <SelectField label="业务组" required options={businessPortfolioOptions} value={form.businessPortfolioId} onChange={set("businessPortfolioId")} sortOptions={false} /> : null}
                <SelectField label="品名" required options={productOptions} value={form.productId} onChange={(value) => { set("productId")(value); setAddingProduct(false); }} sortOptions={false} createAction={boot.capabilities.createProducts ? { label: "新增产品", onSelect: () => { setAddingPartyRole(null); setAddingProduct(true); } } : undefined} />
                <DisplayField label="品类" value={selectedProductCategory?.name ?? "选择品名后自动带出"} />
              </FormGrid>
              {inlineCustomerGroupEditor}
              {addingProduct ? <div className="richer-inline-create richer-inline-create--stacked"><strong>新增产品</strong><p className="richer-guidance">保存后生成产品编号；计量单位在合同中选择。</p><FormGrid><Field label="品名" required value={form.productName} onChange={set("productName")} /><SelectField label="所属品类" required options={productCategoryOptions} value={form.productCategoryId} onChange={(value) => { set("productCategoryId")(value); setAddingCategory(false); }} sortOptions={false} createAction={boot.capabilities.manageMasterData ? { label: "新增品类", onSelect: () => setAddingCategory(true) } : undefined} /><Field label="规格型号" value={form.specification} onChange={set("specification")} /></FormGrid>{addingCategory ? <div className="richer-inline-create"><Field label="新品类名称" required value={newCategory} onChange={setNewCategory} /><Button disabled={!newCategory.trim() || inlineSaving} onClick={() => void createInlineCategory()}>{inlineSaving ? "正在保存…" : "保存品类"}</Button></div> : null}<PageActions><Button disabled={inlineSaving} onClick={() => { setAddingProduct(false); setAddingCategory(false); }}>取消</Button><Button disabled={inlineSaving} variant="primary" onClick={() => void createInlineProduct()}>{inlineSaving ? "正在保存…" : "保存产品"}</Button></PageActions></div> : null}
            </fieldset>
            <fieldset className="richer-form-section">
              <legend>责任归属</legend>
              <p className="richer-guidance">负责人决定业务范围；管理员和财务可查看全局。</p>
              <FormGrid>
                {boot.capabilities.assignDealOwners ? <SelectField label="业务负责人" required options={ownerOptions} value={form.ownerAuthUserId} onChange={set("ownerAuthUserId")} /> : <DisplayField label="业务负责人" value={`${boot.actor.displayName}（本人）`} />}
              </FormGrid>
            </fieldset>
          </div>
        ) : null}
        {selection.kind === "contractLink" && selection.contract ? (() => {
          const linkedCounterpartIds = new Set(boot.contractLinks
            .filter((link) => link.purchaseContractId === selection.contract!.id || link.saleContractId === selection.contract!.id)
            .map((link) => selection.contract!.direction === "purchase" ? link.saleContractId : link.purchaseContractId));
          const options = boot.legalContracts
            .filter((contract) => contract.dealId === selection.contract!.dealId && contract.direction !== selection.contract!.direction && !linkedCounterpartIds.has(contract.id) && (!selection.requireExecutableCounterpart || contract.executionStatus === "executable"))
            .map((contract) => ({ value: contract.id, label: `${contract.contractNumber} · ${labelOfParty(boot.parties, contract.partyId)}` }));
          return <Stack compact>
            <DisplayField label="当前合同" value={`${selection.contract.direction === "purchase" ? "采购合同" : "销售合同"} · ${selection.contract.contractNumber}`} hint={labelOfDeal(boot.deals, selection.contract.dealId)} />
            {options.length ? <SelectField label={selection.contract.direction === "purchase" ? "关联销售合同" : "关联采购合同"} required options={options} value={form.counterpartContractId} onChange={set("counterpartContractId")} /> : <EmptyState title="没有可关联的对向合同" message="同一业务暂无可关联的对向合同。" />}
            <p className="richer-guidance">{selection.requireExecutableCounterpart ? "这里只显示当前可执行的对向合同；已确认关系仍不代表覆盖全部数量或期间。" : "可关联多份对向合同。"}</p>
          </Stack>;
        })() : null}
        {selection.kind === "legalContract" ? (
          <Stack compact>
            <div className="richer-contract-tabs" role="tablist" aria-label="本次新增合同方向">
              {(["purchase", "sale"] as const).map((direction) => <button key={direction} id={`contract-tab-${direction}`} type="button" role="tab" aria-controls={`contract-panel-${direction}`} aria-selected={form.contractDirection === direction} tabIndex={form.contractDirection === direction ? 0 : -1} className={form.contractDirection === direction ? "is-active" : ""} onClick={() => switchContractDirection(direction)} onKeyDown={(event) => onContractTabKeyDown(event, direction)}>{direction === "purchase" ? "新增采购合同" : "新增销售合同"}</button>)}
            </div>
            <div className="richer-contract-panel" id={`contract-panel-${form.contractDirection}`} role="tabpanel" aria-labelledby={`contract-tab-${form.contractDirection}`}><Stack compact>
            <fieldset className="richer-form-section">
              <legend>业务归属</legend>
              <FormGrid>
              {selection.deal ? <DisplayField label="关联业务" value={dealDisplayName(selection.deal)} hint="从经营汇总发起，关联业务不可修改" /> : <SelectField label="关联业务" required options={dealOptions} value={sharedContractDealId} onChange={(value) => { const dealProductId = boot.deals.find((deal) => deal.id === value)?.productId ?? ""; recognitionRequestId.current += 1; setSharedContractDealId(value); setContractProductIds({ purchase: [dealProductId], sale: [dealProductId] }); setRecognizing(false); setRecognitionError(""); setContractRecognition(null); setRecognitionApplied(false); setContractDrafts((current) => ({ purchase: { ...current.purchase, dealId: value }, sale: { ...current.sale, dealId: value, contractPartyId: "" } })); setForm((current) => ({ ...current, dealId: value, contractPartyId: current.contractDirection === "sale" ? "" : current.contractPartyId })); }} />}
                {selectedContractDeal ? <DisplayField label="客户集团" value={selectedContractDeal.customerGroupName ?? selectedContractDeal.customerName ?? "历史业务未绑定客户集团"} /> : null}
              </FormGrid>
            </fieldset>
            {contractProductEditor}
            <fieldset className="richer-form-section richer-contract-document-section">
              <legend>文件与智能识别</legend>
              <div className="richer-contract-intake">
            {draftEnabled ? null : <div className="richer-contract-subsection"><h3>上传文件</h3><FileInput label="合同文件" accept="application/pdf,image/png,image/jpeg" file={contractFiles[form.contractDirection as "purchase" | "sale"]} formats={["PDF", "PNG", "JPG"]} instruction={contractFiles[form.contractDirection as "purchase" | "sale"] ? "已选择合同" : "选择、拖拽或粘贴合同"} placeholder="" className={contractFiles[form.contractDirection as "purchase" | "sale"] ? "richer-contract-file-input--selected" : undefined} onFileSelect={(nextFile) => { recognitionRequestId.current += 1; setRecognizing(false); const direction = form.contractDirection as "purchase" | "sale"; setContractDocumentTypes((current) => ({ ...current, [direction]: "contract" })); setContractRecognition(null); setRecognitionApplied(false); setRecognitionAppliedFields(new Set()); setRecognitionFieldValues({}); setRecognitionDirectCosts([]); if (nextFile && nextFile.size > MAX_CONTRACT_RECOGNITION_FILE_BYTES) { setContractFiles((current) => ({ ...current, [direction]: null })); setRecognitionError("合同识别文件不能超过 10 MB。"); return; } setContractFiles((current) => ({ ...current, [direction]: nextFile })); setRecognitionError(""); }} /><p className="richer-guidance">PDF 最多支持 50 页，文件不超过 10 MB。</p></div>}
            <div className={`richer-contract-subsection richer-ai-recognition${contractFiles[form.contractDirection as "purchase" | "sale"] ? " is-ready" : ""}${recognitionError || contractRecognition ? " has-result" : ""}`}>
              <h3>AI 识别</h3>
              <div className="richer-ai-recognition__header">
                <div className="richer-ai-recognition__capabilities" aria-label="识别能力">
                  <span className={`richer-ai-capability ${boot.capabilities.recognizeContractFiles ? "is-ready" : ""}`} aria-label={`视觉输入 ${boot.capabilities.recognizeContractFiles ? "可用" : "不可用"}`}><span>视觉输入</span>{boot.capabilities.recognizeContractFiles ? <Check aria-hidden="true" size={14} strokeWidth={2.5} /> : null}</span>
                  <span className={`richer-ai-capability ${boot.capabilities.recognizeContracts ? "is-ready" : ""}`} aria-label={`${boot.contractRecognition?.model ?? "Qwen"} ${boot.capabilities.recognizeContracts ? "可用" : "不可用"}`}><span>{boot.contractRecognition?.model ?? "Qwen"}</span>{boot.capabilities.recognizeContracts ? <Check aria-hidden="true" size={14} strokeWidth={2.5} /> : null}</span>
                </div>
                <Button aria-label="AI 识别上传文件" disabled={recognizing || !(selectedDraftAttachment || contractFiles[form.contractDirection as "purchase" | "sale"]) || !selectedContractDeal || !boot.capabilities.recognizeContracts || !boot.capabilities.recognizeContractFiles || Boolean(contractRecognition && !recognitionError)} icon={<Sparkles aria-hidden="true" size={15} />} variant={recognitionError ? "primary" : "secondary"} onClick={() => void recognizeContract()}>{recognizing ? "正在识别…" : recognitionError ? "重新识别" : "识别上传文件"}</Button>
              </div>
              {!boot.capabilities.recognizeContracts || !boot.capabilities.recognizeContractFiles ? <p className="richer-ai-recognition__configuration">识别服务暂不可用</p> : null}
            </div>
            {recognitionError || contractRecognition ? (
                <div className="richer-ai-recognition__panel" id="richer-ai-recognition-panel" aria-label="AI 识别结果">
                  {recognitionError ? <div className="richer-ai-recognition__error" role="alert"><strong>识别未完成</strong><span>{recognitionError}</span></div> : null}
                  {contractRecognition ? (() => {
                    const recognizedFields = recognizedContractEntries(contractRecognition);
                    const contractFillableFieldCount = recognizedFields.filter(([name]) => Boolean(CONTRACT_RECOGNITION_FORM_FIELDS[name])).length;
                    const warnings = summarizeContractRecognitionWarnings(contractRecognition.warnings, contractRecognition.direction);
                    return <div className="richer-ai-recognition__result">
                      <div className="richer-ai-recognition__summary" role="status" aria-live="polite"><div><strong>{RECOGNITION_DOCUMENT_TYPE_LABELS[contractRecognition.documentType ?? contractDocumentTypes[form.contractDirection as "purchase" | "sale"]]}识别结果 · {recognizedFields.length} 个字段{contractRecognition.fields.orderReference.value ? `（${contractFillableFieldCount} 个可填入合同）` : ""}</strong>{contractRecognition.input ? <small>{RECOGNITION_INPUT_LABELS[contractRecognition.input.method]}{contractRecognition.input.pagesTotal > 0 ? ` · ${contractRecognition.input.pagesProcessed}/${contractRecognition.input.pagesTotal} 页` : ""}</small> : null}</div><Button disabled={recognitionApplied} variant="primary" onClick={applyContractRecognition}>{recognitionApplied ? "已填入全部字段" : "全部填入"}</Button></div>
                      {warnings.length > 0 ? <div className="richer-ai-recognition__warnings"><strong>需核对</strong><ul>{warnings.map((warning) => <li key={warning}>{warning}</li>)}</ul></div> : null}
                      <div className="richer-ai-recognition__identities" aria-label="签约双方识别建议">
                        {recognizedIdentitySuggestions.map((suggestion) => {
                          const target = recognitionIdentityTargets[suggestion.key];
                          const targetLabel = target === "ownEntity" ? "我方签约主体" : recognitionPartyLabel;
                          const recordOptions = target === "ownEntity" ? ownEntityOptions : form.contractDirection === "purchase" ? supplierOptions : customerPartyOptions;
                          const selectedId = recognitionIdentitySelections[suggestion.key];
                          const confirmedId = target === "ownEntity" ? form.ownEntityId : form.contractPartyId;
                          const name = suggestion.name ?? "未识别公司";
                          return <div className={`richer-ai-recognition__identity is-${suggestion.confidence}`} key={suggestion.key}>
                            <div className="richer-ai-recognition__identity-source"><span className={`richer-ai-recognition__confidence is-${suggestion.confidence}`}>{RECOGNITION_CONFIDENCE_LABELS[suggestion.confidence]}</span><strong>{name}</strong>{suggestion.taxId ? <span>税号：{suggestion.taxId}</span> : null}{suggestion.sourceText ? <small>“{suggestion.sourceText}”</small> : null}</div>
                            <div className="richer-ai-recognition__identity-controls">
                              <SelectField ariaLabel={`选择${name} 填入位置`} label="识别身份" options={[{ value: "ownEntity", label: "我方签约主体" }, { value: "party", label: recognitionPartyLabel }]} value={target} onChange={(value) => changeRecognitionIdentityTarget(suggestion.key, value as "ownEntity" | "party")} sortOptions={false} />
                              <SelectField ariaLabel={`选择${name} 对应${targetLabel}资料`} emptyLabel={`请选择${targetLabel}资料`} label={`对应${targetLabel}`} options={recordOptions} value={selectedId} onChange={(value) => setRecognitionIdentitySelections((current) => ({ ...current, [suggestion.key]: value }))} sortOptions={false} wrapOptionLabels />
                              <div className="richer-ai-recognition__identity-actions">
                                <Button aria-label={`确认将${name}填入${targetLabel}`} disabled={!selectedId || confirmedId === selectedId} variant="primary" onClick={() => confirmRecognizedIdentity(suggestion.key)}>{confirmedId === selectedId && selectedId ? "已确认填入" : "确认填入"}</Button>
                                {suggestion.name && (target === "ownEntity" ? boot.capabilities.manageMasterData : boot.capabilities.createParties) ? <Button onClick={() => beginRecognizedIdentityCreate(suggestion.key, suggestion, target)}>{target === "party" ? form.contractDirection === "sale" ? "新建客户" : "新建往来单位" : "新建我方签约主体"}</Button> : null}
                              </div>
                            </div>
                          </div>;
                        })}
                      </div>
                      <div className="richer-ai-recognition__details">
                        {contractRecognition.fields.orderReference.value ? <p className="richer-guidance">订单参考号“{contractRecognition.fields.orderReference.value}”不作为合同编号，请在订单页登记。</p> : null}
                        <dl className="richer-ai-recognition__evidence">{recognizedFields.flatMap(([name, field]) => {
                          const formName = CONTRACT_RECOGNITION_FORM_FIELDS[name];
                          if (!formName) return [];
                          const value = recognitionFieldValues[name] ?? field.value ?? "";
                          const applied = recognitionAppliedFields.has(name) && Boolean(value) && form[formName] === value;
                          const updateValue = (nextValue: string) => { setRecognitionFieldValues((current) => ({ ...current, [name]: nextValue })); setRecognitionAppliedFields((current) => { const next = new Set(current); next.delete(name); return next; }); setRecognitionApplied(false); };
                          return [<div key={name} className={`richer-ai-recognition__evidence-item is-${field.confidence}`}>
                            <dt><span>{contractRecognitionFieldLabel(name, contractRecognition.direction)}</span><span className={`richer-ai-recognition__confidence is-${field.confidence}`}>{RECOGNITION_CONFIDENCE_LABELS[field.confidence]}</span></dt>
                            <dd>
                              {name === "taxBasis" ? <SelectField label="识别结果：当前报价是否含税" options={TAX_OPTIONS} value={value} onChange={updateValue} sortOptions={false} /> : <Field label={`识别结果：${contractRecognitionFieldLabel(name, contractRecognition.direction)}`} type={CONTRACT_RECOGNITION_DATE_FIELDS.has(name) ? "date" : "text"} value={value} onChange={updateValue} />}
                              {name === "taxBasis" ? <p className="richer-ai-recognition__field-help">选择这份报价中的单价是否已经包含增值税。“报价已含税”表示税额已在单价内；“报价未含税”表示税额需按增值税率另计。</p> : null}
                              {name === "priceBasis" ? <p className="richer-ai-recognition__field-help">到货价已包含运输，不另计运费；出厂价如由本公司承担运输，应另行登记运费。</p> : null}
                              {name === "paymentDays" ? <p className="richer-ai-recognition__field-help">{paymentTermsHelp(contractRecognition.direction)}</p> : null}
                              {field.sourceText ? <q>{field.sourceText}</q> : null}
                              <Button disabled={!value || applied} onClick={() => applyRecognizedField(name)}>{applied ? "已填入此字段" : "填入此字段"}</Button>
                            </dd>
                          </div>];
                        })}</dl>
                        {recognitionDirectCosts.length > 0 ? <div className="richer-ai-recognition__costs"><strong>识别到 {recognitionDirectCosts.length} 项其他成本</strong><p className="richer-guidance">其他成本不会写入合同。请先保存采销合同并建立背靠背关系，再在价格时间轴下方逐项追加。</p></div> : null}
                      </div>
                    </div>;
                  })() : null}
                </div>
              ) : null}
              </div>
            </fieldset>
            <div className="richer-contract-sections">
            <fieldset className="richer-form-section"><legend>签约信息</legend><div className="richer-contract-subsection"><h3>签约双方</h3><FormGrid><SelectField label="我方签约主体" required highlight={missingContractField("ownEntityId")} options={ownEntityOptions} value={form.ownEntityId} onChange={(value) => { set("ownEntityId")(value); setAddingOwnEntity(false); setRecognitionCreateTarget(null); }} createAction={boot.capabilities.manageMasterData ? { label: "新增我方签约主体", onSelect: () => { setAddingPartyRole(null); setAddingOwnEntity(true); setRecognitionCreateTarget(null); } } : undefined} />{form.contractDirection === "purchase" ? <SelectField label="供应商往来单位" required highlight={missingContractField("contractPartyId")} options={supplierOptions} value={form.contractPartyId} onChange={set("contractPartyId")} createAction={boot.capabilities.createParties ? { label: "新增供应商往来单位", onSelect: () => { setAddingOwnEntity(false); setAddingPartyRole("supplier"); setRecognitionCreateTarget(null); } } : undefined} /> : <SelectField label="客户往来单位" required highlight={missingContractField("contractPartyId")} emptyLabel={customerPartyOptions.length ? "请选择集团下往来单位" : "集团下暂无可用往来单位"} options={customerPartyOptions} value={form.contractPartyId} onChange={set("contractPartyId")} wrapOptionLabels createAction={boot.capabilities.createParties && selectedContractDeal?.customerGroupId ? { label: "为当前集团新增客户往来单位", onSelect: () => { setAddingOwnEntity(false); setAddingPartyRole("customer"); setRecognitionCreateTarget(null); } } : undefined} />}</FormGrid>{form.contractDirection === "sale" && selectedContractDeal && customerPartyOptions.length === 0 ? <p className="richer-guidance richer-guidance--action">请新增集团内客户往来单位。</p> : null}</div>
            {addingOwnEntity && !nestedMasterDataOpen ? inlineOwnEntityEditor : null}
            <div className="richer-contract-subsection"><h3>合同基本信息</h3><FormGrid><Field label="合同编号" required highlight={missingContractField("contractNumber")} value={form.contractNumber} onChange={set("contractNumber")} /><Field label="签署日期" type="date" value={form.signedDate} onChange={set("signedDate")} /><Field label="生效日期" type="date" value={form.effectiveDate} onChange={set("effectiveDate")} /><Field label="到期日期" type="date" value={form.expiryDate} onChange={set("expiryDate")} /></FormGrid></div></fieldset>
            <fieldset className="richer-form-section"><legend>商业条款</legend><SelectField label="合同结构" options={CONTRACT_STRUCTURE_OPTIONS} value={form.commercialTermsMode} onChange={set("commercialTermsMode")} sortOptions={false} wrapOptionLabels />{form.commercialTermsMode === "framework" ? <p className="richer-guidance">补充报价或协议并形成修订后，方可启用和登记订单。</p> : <><FormGrid><SelectField label="币种" required highlight={missingContractField("currency")} options={boot.currencies.map((value) => ({ value, label: value }))} value={form.currency} onChange={set("currency")} sortOptions={false} /><Field label="合同数量" required highlight={missingContractField("quantity")} inputMode="decimal" value={form.quantity} onChange={set("quantity")} /><SelectField label="数量单位" required highlight={missingContractField("quantityUnit")} options={quantityUnitOptions} value={form.quantityUnit} onChange={set("quantityUnit")} sortOptions={false} createAction={{ label: "新增数量单位", onSelect: () => setAddingQuantityUnit(true) }} /><SelectField label="计价方式" required options={[{ value: "unit_price", label: "按单价计价" }, { value: "total_amount", label: "仅约定合同总价" }]} value={form.pricingMode} onChange={set("pricingMode")} sortOptions={false} />{form.pricingMode === "total_amount" ? <Field label="合同总价" required highlight={missingContractField("totalAmount")} inputMode="decimal" value={form.totalAmount} onChange={set("totalAmount")} /> : <Field label="合同单价" required highlight={missingContractField("unitPrice")} inputMode="decimal" value={form.unitPrice} onChange={set("unitPrice")} />}<SelectField label="当前报价是否含税" required highlight={missingContractField("taxBasis")} options={TAX_OPTIONS} value={form.taxBasis} onChange={set("taxBasis")} sortOptions={false} /><SelectField label="增值税率" required highlight={missingContractField("taxRate")} options={taxRateOptions(form.taxRate)} value={form.taxRate} onChange={set("taxRate")} sortOptions={false} createAction={{ label: "新增增值税率", onSelect: () => setAddingTaxRate(form.contractDirection as "purchase" | "sale") }} /><SelectField label="报价交付方式" required highlight={missingContractField("priceBasis")} options={PRICE_OPTIONS} value={form.priceBasis} onChange={set("priceBasis")} sortOptions={false} /></FormGrid>{inlineQuantityUnitEditor}<p className="richer-guidance">总价按履行数量分摊；不反算合同单价。到货价不另计运费；出厂价如由本公司承担运输，应另行登记运费。</p></>}</fieldset>
            {form.commercialTermsMode === "priced" ? <fieldset className="richer-form-section"><legend>履行与账期</legend><div className="richer-contract-subsection"><FormGrid><Field label={paymentTermsLabel(form.contractDirection as "purchase" | "sale")} required highlight={missingContractField("paymentDays")} inputMode="numeric" value={form.paymentDays} onChange={set("paymentDays")} /><Field label="履行开始日期" required highlight={missingContractField("start")} type="date" value={form.start} onChange={set("start")} /><Field label="履行结束日期" required highlight={missingContractField("end")} type="date" value={form.end} onChange={set("end")} /></FormGrid><p className="richer-guidance">{paymentTermsHelp(form.contractDirection as "purchase" | "sale")} 运输、仓储等其他成本请在合同建立背靠背关系后单独追加。</p></div></fieldset> : null}
            {addingPartyRole && !nestedMasterDataOpen ? inlinePartyEditor : null}{addingTaxRate ? inlineTaxRateEditor : null}</div></Stack></div>
          </Stack>
        ) : null}
        {selection.kind === "contractRevision" ? selection.document ? (
          <Stack compact><DisplayField label="合同编号" value={selection.contract?.contractNumber ?? "—"} /><DisplayField label="当前正式合同文件" value={selection.document.fileName} hint={`当前版本 v${selection.document.version}`} /><TextAreaField label="变更原因" required highlight={missingContractField("changeReason")} value={form.changeReason} onChange={set("changeReason")} />{draftEnabled ? null : <FileInput label="选择新版正式合同文件" accept="application/pdf,image/png,image/jpeg" file={file} instruction="选择、拖拽或粘贴新版正式合同文件" placeholder="选择 PDF、PNG 或 JPEG 正式合同文件" onFileSelect={setFile} />}</Stack>
        ) : selection.contract?.status === "draft" ? (
          <Stack compact>
            <p className="richer-guidance">草稿可直接更正；完成录入后，合同内容变更将通过新增修订保留历史。</p>
            <fieldset className="richer-form-section"><legend>签约信息</legend>
              <FormGrid>
                <DisplayField label="合同方向" value={selection.contract.direction === "purchase" ? "采购合同" : "销售合同"} />
                <DisplayField label="合同结构" value={selection.contract.contractStructure === "framework" ? "框架合同" : "完整合同"} />
                <SelectField label="我方签约主体" required highlight={missingContractField("ownEntityId")} options={ownEntityOptions} value={form.ownEntityId} onChange={set("ownEntityId")} createAction={boot.capabilities.manageMasterData ? { label: "新增我方签约主体", onSelect: () => { setAddingPartyRole(null); setAddingOwnEntity(true); } } : undefined} />
                {form.contractDirection === "purchase" ? <SelectField label="供应商往来单位" required highlight={missingContractField("contractPartyId")} options={supplierOptions} value={form.contractPartyId} onChange={set("contractPartyId")} createAction={boot.capabilities.createParties ? { label: "新增供应商往来单位", onSelect: () => { setAddingOwnEntity(false); setAddingPartyRole("supplier"); } } : undefined} /> : <SelectField label="客户往来单位" required highlight={missingContractField("contractPartyId")} options={customerPartyOptions} value={form.contractPartyId} onChange={set("contractPartyId")} wrapOptionLabels createAction={boot.capabilities.createParties && selectedContractDeal?.customerGroupId ? { label: "为当前集团新增客户往来单位", onSelect: () => { setAddingOwnEntity(false); setAddingPartyRole("customer"); } } : undefined} />}
                <Field label="合同编号" required highlight={missingContractField("contractNumber")} value={form.contractNumber} onChange={set("contractNumber")} />
                <Field label="签署日期" type="date" value={form.signedDate} onChange={set("signedDate")} />
                <Field label="生效日期" type="date" value={form.effectiveDate} onChange={set("effectiveDate")} />
                <Field label="到期日期" type="date" value={form.expiryDate} onChange={set("expiryDate")} />
              </FormGrid>
            </fieldset>
            {contractProductEditor}
            {selection.contract.contractStructure === "complete" ? <>
              <fieldset className="richer-form-section"><legend>商业条款</legend>
                <FormGrid>
                  <SelectField label="币种" required highlight={missingContractField("currency")} options={boot.currencies.map((value) => ({ value, label: value }))} value={form.currency} onChange={set("currency")} sortOptions={false} />
                  <Field label="合同数量" required highlight={missingContractField("quantity")} inputMode="decimal" value={form.quantity} onChange={set("quantity")} />
                  <SelectField label="数量单位" required highlight={missingContractField("quantityUnit")} options={quantityUnitOptions} value={form.quantityUnit} onChange={set("quantityUnit")} sortOptions={false} />
                  <SelectField label="计价方式" required options={[{ value: "unit_price", label: "按单价计价" }, { value: "total_amount", label: "仅约定合同总价" }]} value={form.pricingMode} onChange={set("pricingMode")} sortOptions={false} />
                  {form.pricingMode === "total_amount" ? <Field label="合同总价" required highlight={missingContractField("totalAmount")} inputMode="decimal" value={form.totalAmount} onChange={set("totalAmount")} /> : <Field label="合同单价" required highlight={missingContractField("unitPrice")} inputMode="decimal" value={form.unitPrice} onChange={set("unitPrice")} />}
                  <SelectField label="当前报价是否含税" required highlight={missingContractField("taxBasis")} options={TAX_OPTIONS} value={form.taxBasis} onChange={set("taxBasis")} sortOptions={false} />
                  <SelectField label="增值税率" required highlight={missingContractField("taxRate")} options={taxRateOptions(form.taxRate)} value={form.taxRate} onChange={set("taxRate")} sortOptions={false} />
                  <SelectField label="报价交付方式" required highlight={missingContractField("priceBasis")} options={PRICE_OPTIONS} value={form.priceBasis} onChange={set("priceBasis")} sortOptions={false} />
                </FormGrid>
                <p className="richer-guidance">到货价不另计运费；运输、仓储等其他成本在背靠背关系中单独维护。</p>
              </fieldset>
              <fieldset className="richer-form-section"><legend>履行与账期</legend>
                <FormGrid>
                  <Field label={paymentTermsLabel(form.contractDirection as "purchase" | "sale")} required highlight={missingContractField("paymentDays")} inputMode="numeric" value={form.paymentDays} onChange={set("paymentDays")} />
                  <Field label="履行开始日期" required highlight={missingContractField("start")} type="date" value={form.start} onChange={set("start")} />
                  <Field label="履行结束日期" required highlight={missingContractField("end")} type="date" value={form.end} onChange={set("end")} />
                </FormGrid>
              </fieldset>
            </> : <p className="richer-guidance">框架合同的价格、数量与履行期通过后续报价单、补充协议或确认订单形成执行依据。</p>}
          </Stack>
        ) : (
          <Stack compact>
            <fieldset className={`richer-form-section richer-ai-recognition${file ? " is-ready" : ""}${recognitionError || contractRecognition ? " has-result" : ""}`}>
              <legend>重新上传并识别</legend>
              <FormGrid>
                <SelectField label="重新上传文件类型" options={RECOGNITION_DOCUMENT_TYPE_OPTIONS.filter((option) => option.value !== "order")} value={contractDocumentTypes[form.contractDirection as "purchase" | "sale"]} onChange={(value) => {
                  recognitionRequestId.current += 1;
                  const direction = form.contractDirection as "purchase" | "sale";
                  const documentType = value as RecognitionDocumentType;
                  setContractDocumentTypes((current) => ({ ...current, [direction]: documentType }));
                  setForm((current) => ({ ...current, revisionDocumentKind: documentType === "contract" ? "main_contract" : documentType }));
                  setContractRecognition(null);
                  setRecognitionError("");
                  setRecognitionApplied(false);
                }} sortOptions={false} />
                {draftEnabled ? null : <FileInput label="重新上传并识别文件（可选）" accept="application/pdf,image/png,image/jpeg" file={file} formats={["PDF", "PNG", "JPG"]} instruction="选择、拖拽或粘贴新版合同、报价单或补充协议" placeholder="" onFileSelect={(nextFile) => {
                  recognitionRequestId.current += 1;
                  const direction = form.contractDirection as "purchase" | "sale";
                  setContractRecognition(null);
                  setRecognitionApplied(false);
                  setRecognitionAppliedFields(new Set());
                  setRecognitionFieldValues({});
                  setRecognitionDirectCosts([]);
                  if (nextFile && nextFile.size > MAX_CONTRACT_RECOGNITION_FILE_BYTES) {
                    setFile(null);
                    setContractFiles((current) => ({ ...current, [direction]: null }));
                    setRecognitionError("合同识别文件不能超过 10 MB。");
                    return;
                  }
                  setFile(nextFile);
                  setContractFiles((current) => ({ ...current, [direction]: nextFile }));
                  setRecognitionError("");
                }} />}
              </FormGrid>
              <p className="richer-guidance">重新识别不覆盖合同；核对后提交新修订。</p>
              <Button disabled={recognizing || !(selectedDraftAttachment || file) || !selectedContractDeal || !boot.capabilities.recognizeContracts || !boot.capabilities.recognizeContractFiles || Boolean(contractRecognition && !recognitionError)} icon={<Sparkles aria-hidden="true" size={15} />} variant={recognitionError ? "primary" : "secondary"} onClick={() => void recognizeContract()}>{recognizing ? "正在重新识别…" : recognitionError ? "重新识别" : "AI 重新识别"}</Button>
              {recognitionError ? <ErrorState title="合同重新识别失败" message={recognitionError} /> : null}
              {contractRecognition ? <div className="richer-ai-recognition__result" aria-label="现有合同重新识别结果">
                <div className="richer-ai-recognition__summary" role="status"><div><strong>重新识别完成 · {recognizedContractEntries(contractRecognition).length} 个字段</strong><small>请填入后逐项核对下方合同内容</small></div><Button disabled={recognitionApplied} variant="primary" onClick={applyContractRecognition}>{recognitionApplied ? "已填入识别结果" : "填入识别结果"}</Button></div>
                {summarizeContractRecognitionWarnings(contractRecognition.warnings, contractRecognition.direction).length ? <div className="richer-ai-recognition__warnings"><strong>需核对</strong><ul>{summarizeContractRecognitionWarnings(contractRecognition.warnings, contractRecognition.direction).map((warning) => <li key={warning}>{warning}</li>)}</ul></div> : null}
                <dl className="richer-ai-recognition__evidence">{recognizedContractEntries(contractRecognition).flatMap(([name, field]) => {
                  const formName = CONTRACT_RECOGNITION_FORM_FIELDS[name];
                  if (!formName) return [];
                  const value = recognitionFieldValues[name] ?? field.value ?? "";
                  const applied = recognitionAppliedFields.has(name) && Boolean(value) && form[formName] === value;
                  const updateValue = (nextValue: string) => {
                    setRecognitionFieldValues((current) => ({ ...current, [name]: nextValue }));
                    setRecognitionAppliedFields((current) => {
                      const next = new Set(current);
                      next.delete(name);
                      return next;
                    });
                    setRecognitionApplied(false);
                  };
                  return [<div key={name} className={`richer-ai-recognition__evidence-item is-${field.confidence}`}>
                    <dt><span>{contractRecognitionFieldLabel(name, contractRecognition.direction)}</span><span className={`richer-ai-recognition__confidence is-${field.confidence}`}>{RECOGNITION_CONFIDENCE_LABELS[field.confidence]}</span></dt>
                    <dd>
                      {name === "taxBasis" ? <SelectField label="识别结果：当前报价是否含税" options={TAX_OPTIONS} value={value} onChange={updateValue} sortOptions={false} /> : <Field label={`识别结果：${contractRecognitionFieldLabel(name, contractRecognition.direction)}`} type={CONTRACT_RECOGNITION_DATE_FIELDS.has(name) ? "date" : "text"} value={value} onChange={updateValue} />}
                      {field.sourceText ? <q>{field.sourceText}</q> : null}
                      <Button disabled={!value || applied} onClick={() => applyRecognizedField(name)}>{applied ? "已填入此字段" : "填入此字段"}</Button>
                    </dd>
                  </div>];
                })}</dl>
                {recognitionDirectCosts.length > 0 ? <div className="richer-ai-recognition__costs"><strong>识别到 {recognitionDirectCosts.length} 项其他成本</strong><p className="richer-guidance">其他成本不会写入合同修订。请在对应背靠背关系的价格时间轴下方登记或对账。</p></div> : null}
              </div> : null}
            </fieldset>
            {contractProductEditor}
            <FormGrid>
            <SelectField label="修订类型" options={[{ value: "administrative", label: "信息更正" }, { value: "content_update", label: "法律文本变更" }, { value: "renewal", label: "续签" }]} value={form.amendmentType} onChange={set("amendmentType")} sortOptions={false} />
            <DisplayField label="合同方向" value={selection.contract?.direction === "purchase" ? "采购合同" : "销售合同"} />
            <Field label="合同编号" required highlight={missingContractField("contractNumber")} value={form.contractNumber} onChange={set("contractNumber")} />
            <Field label="签署日期" type="date" value={form.signedDate} onChange={set("signedDate")} />
            <Field label="生效日期" type="date" value={form.effectiveDate} onChange={set("effectiveDate")} />
            <Field label="到期日期" type="date" value={form.expiryDate} onChange={set("expiryDate")} />
            <SelectField label="修订资料类型" options={[{ value: "main_contract", label: "新版正式合同" }, { value: "quotation", label: "报价单" }, { value: "addendum", label: "补充协议" }]} value={form.revisionDocumentKind} onChange={set("revisionDocumentKind")} sortOptions={false} />
            {draftEnabled ? null : <FileInput label="修订资料（按需上传）" accept="application/pdf,image/png,image/jpeg" file={file} instruction="选择、拖拽或粘贴新版合同、报价单或补充协议" placeholder="选择 PDF、PNG 或 JPEG 资料" onFileSelect={setFile} />}
          </FormGrid>
          <p className="richer-guidance">此处只修订合同编号、日期和法律文本。价格、数量、税率、账期或交付方式请通过执行依据维护；终止或解约请登记法律事件。</p>
          <TextAreaField label="修订原因" required highlight={missingContractField("changeReason")} value={form.changeReason} onChange={set("changeReason")} />
          {form.amendmentType === "content_update" || form.amendmentType === "renewal" ? <p className="richer-guidance">法律文本变更或续签必须上传对应资料。</p> : null}</Stack>
        ) : null}
        {selection.kind === "contractFile" ? (
          <Stack compact>{draftEnabled ? null : <FileInput label={selection.document ? "选择新版正式合同文件" : "选择正式合同文件"} accept="application/pdf,image/png,image/jpeg" file={file} placeholder="选择 PDF、PNG 或 JPEG 正式合同文件" onFileSelect={setFile} />}{selection.document ? <TextAreaField label="变更原因" required highlight={missingContractField("changeReason")} value={form.changeReason} onChange={set("changeReason")} /> : null}</Stack>
        ) : null}
        {selection.kind === "executionBasis" && selection.contract ? (
          <Stack compact>
            <p className="richer-guidance">执行依据承载实际可下单的数量、价格和有效期；报价单作为独立资料归档。</p>
            <DisplayField label="所属合同" value={`${selection.contract.direction === "purchase" ? "采购" : "销售"} · ${selection.contract.contractNumber}`} />
            <FormGrid>
              <Field label="执行依据编号" required value={form.basisNumber} onChange={set("basisNumber")} />
              <SelectField label="资料类型" required options={[{ value: "quotation", label: "报价单" }, { value: "addendum", label: "补充协议" }, { value: "confirmed_order", label: "已确认订单" }, { value: "contract", label: "合同正文" }]} value={form.basisSourceType} onChange={set("basisSourceType")} sortOptions={false} />
              <SelectField label="作用方式" required options={[{ value: "independent", label: "新建并行执行依据" }, { value: "price_change", label: "从指定日期调整现有价格" }]} value={form.basisPurpose} onChange={(value) => { set("basisPurpose")(value); if (value === "independent") set("targetBasisId")("" ); }} sortOptions={false} />
              {form.basisPurpose === "price_change" ? <SelectField label="目标执行依据" required options={(selection.contract.executionBases ?? []).filter((basis) => basis.entryStatus === "completed").map((basis) => ({ value: basis.id, label: `${basis.basisNumber} · 剩余 ${formatQuantity(basis.remainingQuantity ?? undefined)} ${basis.quantityUnit ?? ""}` }))} value={form.targetBasisId} onChange={set("targetBasisId")} /> : null}
              <SelectField label="保存状态" required options={[{ value: "completed", label: "完成，可供订单选择" }, { value: "draft", label: "保存变更草稿" }]} value={form.basisSaveMode} onChange={set("basisSaveMode")} sortOptions={false} />
              <Field label="可执行数量" required={form.basisSaveMode === "completed"} inputMode="decimal" value={form.quantity} onChange={set("quantity")} />
              <SelectField label="数量单位" required={form.basisSaveMode === "completed"} options={quantityUnitOptions} value={form.quantityUnit} onChange={set("quantityUnit")} />
              <Field label="履行开始日" required={form.basisSaveMode === "completed"} type="date" value={form.start} onChange={set("start")} />
              <Field label="履行结束日" required={form.basisSaveMode === "completed"} type="date" value={form.end} onChange={set("end")} />
              <Field label="新价生效日" required={form.basisSaveMode === "completed"} type="date" value={form.priceStartDate} onChange={set("priceStartDate")} />
              <Field label="价格结束日" type="date" value={form.priceEndDate} onChange={set("priceEndDate")} />
              <SelectField label="币种" required={form.basisSaveMode === "completed"} options={boot.currencies.map((currency) => ({ value: currency, label: currency }))} value={form.currency} onChange={set("currency")} />
              <SelectField label="计价方式" options={[{ value: "unit_price", label: "单价" }, { value: "total_amount", label: "总价" }]} value={form.pricingMode} onChange={set("pricingMode")} sortOptions={false} />
              {form.pricingMode === "total_amount" ? <Field label="总价" required={form.basisSaveMode === "completed"} inputMode="decimal" value={form.totalAmount} onChange={set("totalAmount")} /> : <Field label="单价" required={form.basisSaveMode === "completed"} inputMode="decimal" value={form.unitPrice} onChange={set("unitPrice")} />}
              <SelectField label="计价税基" required={form.basisSaveMode === "completed"} options={TAX_OPTIONS} value={form.taxBasis} onChange={set("taxBasis")} sortOptions={false} />
              <Field label="增值税率（%）" required={form.basisSaveMode === "completed"} inputMode="decimal" value={form.taxRate} onChange={set("taxRate")} />
              <SelectField label="交付方式" required={form.basisSaveMode === "completed"} options={PRICE_OPTIONS} value={form.priceBasis} onChange={set("priceBasis")} sortOptions={false} />
              <Field label="账期（天）" required={form.basisSaveMode === "completed"} inputMode="numeric" value={form.paymentDays} onChange={set("paymentDays")} />
            </FormGrid>
            <TextAreaField label="变更原因" required={form.basisPurpose === "price_change"} value={form.changeReason} onChange={set("changeReason")} />
            {draftEnabled ? null : <FileInput label="执行依据资料" accept="application/pdf,image/png,image/jpeg" file={file} instruction="选择、拖拽或粘贴报价单、补充协议、合同正文或确认订单" placeholder="选择 PDF、PNG 或 JPEG 资料" onFileSelect={setFile} />}
          </Stack>
        ) : null}
        {selection.kind === "legalEvent" && selection.contract ? <Stack compact>
          <p className="richer-guidance">最后可执行日当天仍可登记订单；次日起拒绝新订单，历史订单和对账证据保留。</p>
          <FormGrid><SelectField label="法律事件" required options={[{ value: "termination", label: "终止" }, { value: "rescission", label: "解约" }]} value={form.legalEventType} onChange={set("legalEventType")} sortOptions={false} /><Field label="最后可执行日" required type="date" value={form.lastExecutableDate} onChange={set("lastExecutableDate")} /></FormGrid>
          <TextAreaField label="原因" required value={form.reason} onChange={set("reason")} />
          {draftEnabled ? null : <FileInput label="终止 / 解约证据" accept="application/pdf,image/png,image/jpeg" file={file} instruction="选择、拖拽或粘贴正式证据" placeholder="选择 PDF、PNG 或 JPEG 证据" onFileSelect={setFile} />}
        </Stack> : null}
        {selection.kind === "contractAmount" && selection.contract ? <Stack compact>
          <p className="richer-guidance">额外金额独立于合同单价和原合同总额，用财务影响方向决定正负，避免重复计入。</p>
          <FormGrid>
            <SelectField label="金额类型" required options={[{ value: "compensation", label: "补偿" }, { value: "penalty", label: "违约金" }, { value: "price_difference", label: "价差" }, { value: "discount_refund", label: "折让 / 退款" }, { value: "termination_compensation", label: "终止补偿" }, { value: "rescission_compensation", label: "解约补偿" }, { value: "other", label: "其他" }]} value={form.amountType} onChange={set("amountType")} sortOptions={false} />
            <SelectField label="财务影响" required options={(selection.contract.direction === "sale" ? [{ value: "increase_receivable", label: "增加应收" }, { value: "decrease_receivable", label: "减少应收" }] : [{ value: "increase_payable", label: "增加应付" }, { value: "decrease_payable", label: "减少应付" }])} value={form.financialEffect} onChange={set("financialEffect")} sortOptions={false} />
            <Field label="金额" required inputMode="decimal" value={form.amount} onChange={set("amount")} />
            <SelectField label="币种" required options={boot.currencies.map((currency) => ({ value: currency, label: currency }))} value={form.currency} onChange={set("currency")} />
            <Field label="发生日期" required type="date" value={form.occurredOn} onChange={set("occurredOn")} />
            <Field label="预计收付日期" type="date" value={form.expectedPaymentDate} onChange={set("expectedPaymentDate")} />
            <SelectField label="状态" required options={[{ value: "expected", label: "预计" }, { value: "confirmed", label: "已确认" }, ...(selection.contract.direction === "sale" ? [{ value: "received", label: "已收款" }] : [{ value: "paid", label: "已付款" }])]} value={form.amountStatus} onChange={set("amountStatus")} sortOptions={false} />
            {(selection.contract.legalEvents ?? []).length ? <SelectField label="关联法律事件" options={[{ value: "", label: "不关联" }, ...(selection.contract.legalEvents ?? []).map((event) => ({ value: event.id, label: `${event.eventType === "termination" ? "终止" : "解约"} · ${event.lastExecutableDate}` }))]} value={form.legalEventId} onChange={set("legalEventId")} sortOptions={false} /> : null}
          </FormGrid>
          <TextAreaField label="原因" required value={form.reason} onChange={set("reason")} /><TextAreaField label="备注" value={form.notes} onChange={set("notes")} />
          {draftEnabled ? null : <FileInput label="证据文件（可选）" accept="application/pdf,image/png,image/jpeg" file={file} instruction="选择、拖拽或粘贴金额证据" placeholder="选择 PDF、PNG 或 JPEG 证据" onFileSelect={setFile} />}
        </Stack> : null}
        {selection.kind === "otherCost" && selection.contractLink ? <Stack compact>
          <p className="richer-guidance">费用归属当前背靠背关系，不写入采购或销售合同条款。预估费用收到对账单后可登记实际金额并自动冲抵。</p>
          <FormGrid>
            <SelectField label="费用类型" required options={[{ value: "freight", label: "运费" }, { value: "warehousing", label: "仓储费" }, { value: "handling", label: "装卸费" }, { value: "customs", label: "报关费" }, { value: "inspection", label: "检验费" }, { value: "insurance", label: "保险费" }, { value: "commission", label: "佣金" }, { value: "other", label: "其他成本" }]} value={form.costType} onChange={set("costType")} sortOptions={false} />
            <Field label="费用名称" required value={form.name} onChange={set("name")} placeholder="例如：8 月干线运费" />
            <SelectField label="金额状态" required options={[{ value: "estimate", label: "预估" }, { value: "actual", label: "实际" }]} value={form.costEntryType} onChange={set("costEntryType")} sortOptions={false} />
            <Field label="金额" required inputMode="decimal" value={form.amount} onChange={set("amount")} />
            <SelectField label="币种" required options={boot.currencies.map((currency) => ({ value: currency, label: currency }))} value={form.currency} onChange={set("currency")} sortOptions={false} />
            <Field label="发生日期" required type="date" value={form.occurredOn} onChange={set("occurredOn")} />
            <Field label="费用周期开始" type="date" value={form.periodStart} onChange={set("periodStart")} />
            <Field label="费用周期结束" type="date" value={form.periodEnd} onChange={set("periodEnd")} />
            <Field label="预计付款日期" type="date" value={form.expectedPaymentDate} onChange={set("expectedPaymentDate")} />
          </FormGrid>
          <TextAreaField label="备注" value={form.notes} onChange={set("notes")} />
          {draftEnabled ? null : <FileInput label={form.costEntryType === "actual" ? "对账单或费用凭证（必传）" : "预估依据（可选）"} accept="application/pdf,image/png,image/jpeg" file={file} instruction="选择、拖拽或粘贴对账单或费用凭证" placeholder="选择 PDF、PNG 或 JPEG 凭证" onFileSelect={setFile} />}
        </Stack> : null}
        {selection.kind === "otherCostReconcile" && selection.otherCost ? <Stack compact>
          <div className="richer-cost-reconcile-summary"><DisplayField label="费用项目" value={selection.otherCost.label} /><DisplayField label="当前预估" value={formatAmount(selection.otherCost.estimatedAmount, selection.otherCost.currency)} /><DisplayField label="当前经营口径" value={formatAmount(selection.otherCost.effectiveAmount, selection.otherCost.currency)} /></div>
          <p className="richer-guidance">保存后追加实际金额，并以等额冲抵流水归零原预估；历史流水不会被覆盖。</p>
          <FormGrid><Field label="实际金额" required inputMode="decimal" value={form.amount} onChange={set("amount")} /><Field label="实际发生日期" required type="date" value={form.occurredOn} onChange={set("occurredOn")} /><Field label="预计付款日期" type="date" value={form.expectedPaymentDate} onChange={set("expectedPaymentDate")} /></FormGrid>
          <TextAreaField label="对账说明" value={form.notes} onChange={set("notes")} />
          {draftEnabled ? null : <FileInput label="对账单或费用凭证（必传）" accept="application/pdf,image/png,image/jpeg" file={file} instruction="选择、拖拽或粘贴实际费用凭证" placeholder="选择 PDF、PNG 或 JPEG 凭证" onFileSelect={setFile} />}
        </Stack> : null}
        {selection.kind === "execution" ? (
          <Stack compact>
          <fieldset className="richer-form-section richer-ai-recognition"><legend>订单识别回填</legend>
            <FormGrid>
              <SelectField label="订单业务方向" options={[{ value: "sale", label: "客户订单（销售）" }, { value: "purchase", label: "采购订单（采购）" }]} value={executionOrderDirection} onChange={(value) => { recognitionRequestId.current += 1; setExecutionOrderDirection(value as "purchase" | "sale"); setExecutionOrderRecognition(null); setExecutionOrderAppliedFields(new Set()); setRecognitionError(""); }} sortOptions={false} />
              {draftEnabled ? null : <FileInput label="上传并识别订单（可选）" accept="application/pdf,image/png,image/jpeg" file={executionOrderFile} formats={["PDF", "PNG", "JPG"]} instruction="选择、拖拽或粘贴订单" placeholder="" onFileSelect={(nextFile) => { recognitionRequestId.current += 1; setExecutionOrderFile(nextFile); setExecutionOrderRecognition(null); setExecutionOrderAppliedFields(new Set()); setRecognitionError(""); }} />}
            </FormGrid>
            <p className="richer-guidance">可填入参考号、日期和数量；文件同时归档为履约附件。</p>
            <Button disabled={recognizing || !(selectedDraftAttachment || executionOrderFile) || !form.dealId || !boot.capabilities.recognizeContracts || !boot.capabilities.recognizeContractFiles || Boolean(executionOrderRecognition && !recognitionError)} onClick={() => void recognizeExecutionOrder()}>{recognizing ? "正在识别订单" : recognitionError ? "重新识别订单" : "AI 识别订单"}</Button>
            {recognitionError ? <ErrorState title="订单识别失败" message={recognitionError} /> : null}
            {executionOrderRecognition ? (() => {
              const recognizedOrderFields = (Object.keys(ORDER_RECOGNITION_FORM_FIELDS) as Array<keyof typeof ORDER_RECOGNITION_FORM_FIELDS>).filter((fieldName) => executionOrderRecognition.fields[fieldName].value);
              const allApplied = recognizedOrderFields.length > 0 && recognizedOrderFields.every((fieldName) => executionOrderAppliedFields.has(fieldName) && form[ORDER_RECOGNITION_FORM_FIELDS[fieldName]] === executionOrderRecognition.fields[fieldName].value);
              return <div className="richer-ai-recognition__result" aria-label="订单识别结果">
                <div className="richer-ai-recognition__summary" role="status"><div><strong>订单识别结果 · {recognizedOrderFields.length} 个可填字段</strong></div><Button variant="primary" disabled={recognizedOrderFields.length === 0 || allApplied} onClick={applyExecutionOrderRecognition}>{allApplied ? "已填入全部字段" : "全部填入"}</Button></div>
                <dl className="richer-ai-recognition__evidence">{recognizedOrderFields.map((fieldName) => {
                  const field = executionOrderRecognition.fields[fieldName];
                  const formName = ORDER_RECOGNITION_FORM_FIELDS[fieldName];
                  const applied = executionOrderAppliedFields.has(fieldName) && form[formName] === field.value;
                  return <div key={fieldName} className={`richer-ai-recognition__evidence-item is-${field.confidence}`}><dt><span>{CONTRACT_RECOGNITION_FIELD_LABELS[fieldName]}</span><span className={`richer-ai-recognition__confidence is-${field.confidence}`}>{RECOGNITION_CONFIDENCE_LABELS[field.confidence]}</span></dt><dd><Field label={`识别结果：${CONTRACT_RECOGNITION_FIELD_LABELS[fieldName]}`} type={fieldName === "executionStartDate" ? "date" : "text"} value={field.value ?? ""} onChange={() => {}} />{field.sourceText ? <q>{field.sourceText}</q> : null}<Button disabled={applied} onClick={() => applyExecutionOrderField(fieldName)}>{applied ? "已填入此字段" : "填入此字段"}</Button></dd></div>;
                })}</dl>
              </div>;
            })() : null}
          </fieldset>
          <FormGrid>
            <SelectField
              label="业务"
              required
              options={dealOptions}
              value={form.dealId}
              onChange={(value) => { recognitionRequestId.current += 1; setExecutionOrderRecognition(null); setExecutionOrderAppliedFields(new Set()); setRecognitionError(""); setForm((current) => ({ ...current, dealId: value, purchaseExecutionBasisId: "", saleExecutionBasisId: "" })); }}
            />
            <SelectField label="采购执行依据" required options={executionBasisOptions.filter(({ contract }) => contract.dealId === form.dealId && contract.direction === "purchase" && contract.executionStatus !== "stopped").map(({ contract, basis }) => ({ value: basis.id, label: `${contract.contractNumber} · ${basis.basisNumber} · 剩余 ${formatQuantity(basis.remainingQuantity ?? undefined)} ${basis.quantityUnit ?? ""}` }))} value={form.purchaseExecutionBasisId} onChange={(value) => setForm((current) => ({ ...current, purchaseExecutionBasisId: value, saleExecutionBasisId: "" }))} />
            <SelectField label="销售执行依据" required options={executionBasisOptions.filter(({ contract }) => contract.dealId === form.dealId && contract.direction === "sale" && contract.executionStatus !== "stopped" && selectedPurchaseBasis && boot.contractLinks.some((link) => link.purchaseContractId === selectedPurchaseBasis.contract.id && link.saleContractId === contract.id)).map(({ contract, basis }) => ({ value: basis.id, label: `${contract.contractNumber} · ${basis.basisNumber} · 剩余 ${formatQuantity(basis.remainingQuantity ?? undefined)} ${basis.quantityUnit ?? ""}` }))} value={form.saleExecutionBasisId} onChange={set("saleExecutionBasisId")} />
            {form.purchaseExecutionBasisId && selectedPurchaseBasis && !boot.contractLinks.some((link) => link.purchaseContractId === selectedPurchaseBasis.contract.id) ? <p className="richer-guidance">先在合同台账关联销售合同。</p> : null}
            <Field
              label="执行日期"
              required
              type="date"
              value={form.executionDate}
              onChange={set("executionDate")}
            />
            <Field
              label="执行数量"
              required
              inputMode="decimal"
              value={form.quantity}
              onChange={set("quantity")}
            />
            <Field
              label="业务参考号"
              value={form.reference}
              onChange={set("reference")}
            />
          </FormGrid>
          </Stack>
        ) : null}
        {selection.kind === "freight" ? (
          <Stack compact>
            {selection.deal ? <DisplayField label="关联业务" value={dealBusinessPath(boot, selection.deal)} hint="从业务地图发起，仅可关联当前业务的订单" /> : null}
            <FormGrid>
              <SelectField
                label="物流商"
                required
                options={carrierOptions}
                value={form.carrierPartyId}
                onChange={set("carrierPartyId")}
                createAction={boot.capabilities.createParties ? { label: "新增物流商", onSelect: () => setAddingPartyRole("carrier") } : undefined}
              />
              <Field
                label="运费单号"
                required
                value={form.reference}
                onChange={set("reference")}
              />
              <Field
                label="运费金额"
                required
                inputMode="decimal"
                value={form.amount}
                onChange={set("amount")}
              />
              <SelectField
                label="承担方"
                options={BORNE_OPTIONS}
                value={form.borneBy}
                onChange={set("borneBy")}
                sortOptions={false}
              />
            </FormGrid>
            {addingPartyRole === "carrier" ? inlinePartyEditor : null}
            <Panel
              title="关联执行记录"
              hint="按执行数量分摊；不可跨负责人"
            >
              {executionOptions.map((option) => (
                <CheckboxField
                  key={option.value}
                  label={option.label}
                  checked={selectedExecutionIds.includes(option.value)}
                  onCheckedChange={(checked) =>
                    setSelectedExecutionIds((current) =>
                      checked
                        ? [...current, option.value]
                        : current.filter((id) => id !== option.value),
                    )
                  }
                />
              ))}
              {executionOptions.length === 0 ? (
                <EmptyState
                  title="暂无可关联执行"
                  message="登记订单后可关联。"
                />
              ) : null}
            </Panel>
          </Stack>
        ) : null}
        {selection.kind === "settlement" ? (
          <FormGrid>
            <SelectField
              label="关联合同"
              required
              options={compatibleSettlementContracts(boot.legalContracts, boot.documents, selection.deal?.id, selection.settlementDirection, selection.settlementStartDate, selection.settlementEndDate).map((row) => ({ value: row.id, label: `${row.direction === "purchase" ? "上游" : "下游"} · ${row.contractNumber} · ${labelOfDeal(boot.deals, row.dealId)}` }))}
              value={form.settlementContractId}
              onChange={(value) => {
                const contract = boot.legalContracts.find((row) => row.id === value);
                setForm((current) => ({ ...current, settlementContractId: value, dealId: contract?.dealId ?? "", direction: contract?.direction === "purchase" ? "payable" : "receivable", periodStart: selection.settlementStartDate ?? contract?.effectiveDate ?? "", periodEnd: selection.settlementEndDate ?? contract?.expiryDate ?? "" }));
              }}
            />
            <DisplayField label="业务" value={labelOfDeal(boot.deals, form.dealId)} />
            <DisplayField label="对账方向" value={form.direction === "receivable" ? "应收" : "应付"} />
            <Field
              label="期间开始"
              required
              type="date"
              value={form.periodStart}
              onChange={set("periodStart")}
            />
            <Field
              label="期间结束"
              required
              type="date"
              value={form.periodEnd}
              onChange={set("periodEnd")}
            />
          </FormGrid>
        ) : null}
        {selection.kind === "confirm" ? (
          <Stack compact>
            <Panel title="确认影响">
              <p className="richer-guidance">
                确认后锁定整个期间；请逐行核对。
              </p>
            </Panel>
            <Table label="本期间逐行确认">
              <thead>
                <tr>
                  <th>执行日期</th>
                  <th>参考号</th>
                  <th>数量</th>
                  <th>确认金额</th>
                </tr>
              </thead>
              <tbody>
                {periodExecutions.map((row) => (
                  <tr key={row.id}>
                    <td>{formatBusinessDate(row.executionDate)}</td>
                    <td>{labelOfExecution(periodExecutions, row.id, boot.deals)}</td>
                    <td>{formatQuantity(row.quantity)}</td>
                    <td>
                      <Field
                        label={`执行记录 ${labelOfExecution(periodExecutions, row.id, boot.deals)} 确认金额`}
                        required
                        inputMode="decimal"
                        value={confirmedAmounts[row.id] ?? ""}
                        onChange={(value) =>
                          setConfirmedAmounts((current) => ({
                            ...current,
                            [row.id]: value,
                          }))
                        }
                      />
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
            {periodExecutions.length === 0 ? (
              <ErrorState message="该期间没有可确认的执行记录。" />
            ) : null}
          </Stack>
        ) : null}
        {selection.kind === "reopen" ? (
          <TextAreaField
            label="重开原因"
            required
            value={form.reason}
            onChange={set("reason")}
          />
        ) : null}
        {selection.kind === "adjustment" ? (
          <FormGrid>
            <SelectField
              label="执行记录"
              required
              options={periodExecutions.map((row) => ({
                value: row.id,
                label: labelOfExecution(periodExecutions, row.id, boot.deals),
              }))}
              value={form.executionId}
              onChange={set("executionId")}
            />
            <Field
              label="调整金额"
              required
              inputMode="decimal"
              value={form.amount}
              onChange={set("amount")}
            />
            <TextAreaField
              label="调整原因"
              required
              value={form.reason}
              onChange={set("reason")}
            />
          </FormGrid>
        ) : null}
        {selection.kind === "document" ? (
          <Stack compact>
            <SelectField
              label="关联类型"
              options={[
                { value: "party", label: "往来单位" },
                { value: "trade_deal", label: "业务" },
                { value: "execution", label: "执行记录" },
                { value: "settlement_period", label: "结算期间" },
                { value: "legal_contract", label: "采购或销售合同" },
              ]}
              value={form.linkedType}
              onChange={(value) => {
                set("linkedType")(value);
                set("linkedId")("");
              }}
              sortOptions={false}
            />
            <SelectField
              label="关联对象"
              required
              options={linkedOptions[form.linkedType as LinkedType]}
              value={form.linkedId}
              onChange={set("linkedId")}
            />
            {draftEnabled ? null : <FileInput
              accept=".pdf,.png,.jpg,.jpeg"
              file={file}
              formats={["PDF", "PNG", "JPEG"]}
              label={form.linkedType === "legal_contract" ? "订单、对账单或其他合同附件" : "选择业务资料"}
              placeholder="文件不超过 8 MB"
              onFileSelect={setFile}
              onReject={setError}
            />}
          </Stack>
        ) : null}
        </div></fieldset>
        {error ? <ErrorState message={error} /> : null}
        <ModalActions align="end" className="richer-input-workspace__footer">
          {draftEnabled ? <Button disabled={saving || inlineSaving || inputDraft.saveState === "loading"} onClick={() => {
            setError(""); setSaving(true);
            void inputDraft.save().then(() => notify(pendingAttachmentCount ? "字段已保存，仍有附件需要重试上传。" : "草稿已保存，可以稍后继续填写。", "success")).catch(cause => setError(errorMessage(cause))).finally(() => setSaving(false));
          }}>保存草稿</Button> : null}
          {selection.kind === "dealEdit" ? (
            <Button disabled={saving || inlineSaving} icon={<Trash2 size={15} />} variant="danger" onClick={() => void removeDeal()}>
              删除业务
            </Button>
          ) : null}
          <Button
            disabled={saving || inlineSaving || addingProduct || addingCustomerGroup || addingOwnEntity || Boolean(addingPartyRole) || Boolean(addingTaxRate) || (selection.kind === "legalContract" && (contractSaveStatus[form.contractDirection as "purchase" | "sale"] === "saved" || contractSaveStatus[form.contractDirection as "purchase" | "sale"] === "saved_missing_attachment"))}
            variant="primary"
            onClick={() => void (selection.kind === "legalContract" ? saveContractSide() : save())}
          >
            {saving ? "正在保存…" : draftEnabled ? "完成录入" : selection.kind === "legalContract" && contractSaveStatus[form.contractDirection as "purchase" | "sale"] === "saved" ? `${form.contractDirection === "purchase" ? "采购" : "销售"}合同已保存` : selection.kind === "legalContract" && contractSaveStatus[form.contractDirection as "purchase" | "sale"] === "saved_missing_attachment" ? "合同已保存，正式合同文件待补" : selection.kind === "legalContract" ? `保存${form.contractDirection === "purchase" ? "采购" : "销售"}合同草稿` : "保存"}
          </Button>
          <Button disabled={saving || inlineSaving} onClick={closeWorkflow}>
            {draftEnabled ? "保存并离开" : selection.kind === "legalContract" && (contractSaveStatus.purchase !== "idle" || contractSaveStatus.sale !== "idle") ? "完成" : "取消"}
          </Button>
        </ModalActions>
      </Stack>
      </div>
    </Modal>
    <Modal
      backdropClassName="richer-submodal-backdrop"
      className="richer-master-data-submodal"
      open={nestedMasterDataOpen}
      closeOnEscape={!inlineSaving}
      hideCloseButton={inlineSaving}
      title={addingOwnEntity ? selection.kind === "legalContract" || selection.kind === "contractRevision" ? "新建我方签约主体" : "新建我方主体" : `新建${addingPartyRole === "supplier" ? "供应商" : "客户"}`}
      onClose={addingOwnEntity ? closeInlineOwnEntityEditor : closeInlinePartyEditor}
    >
      <Stack compact>
        {addingOwnEntity ? inlineOwnEntityEditor : inlinePartyEditor}
        {error ? <ErrorState message={error} /> : null}
      </Stack>
    </Modal>
    {confirmDialog}
    </>
  );
}
