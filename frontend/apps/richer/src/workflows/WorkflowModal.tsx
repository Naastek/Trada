import { MasterDataWorkflowModal } from "../MasterDataWorkflowModal"
import { SettlementWorkflowModal } from "../SettlementWorkflowModal"
import { useEffect, useRef, useState, type KeyboardEvent } from "react"
import { Check, Plus, Sparkles, Trash2 } from "lucide-react"
import { Button } from "@trada/ui/controls"
import { CheckboxField, DisplayField, Field, FileInput, FormGrid, SelectField, TextAreaField } from "@trada/ui/form"
import { PageActions, Stack } from "@trada/ui/layout"
import { Modal, ModalActions, Panel, useConfirmDialog } from "@trada/ui/surfaces"
import { EmptyState, ErrorState } from "@trada/ui/states"
import { ApiError, fileToBase64, richerApi, type Bootstrap, type Category, type ContractRecognition, type Currency, type CustomerGroup, type ExecutionBasis, type LinkedType, type OwnEntity, type Party, type PartyRole, type Product, type RecognitionDocumentType } from "../api"
import { DraftAttachments } from "../DraftAttachments"
import { DraftAttachmentPreview } from "../DraftAttachmentPreview"
import { InputDraftSaveStatus } from "../InputDraftList"
import { type InputDraftAttachmentRole } from "../inputDraftApi"
import { useInputDraft } from "../useInputDraft"
import { restoreWorkflowForm, workflowDraftContext, workflowDraftFields, workflowDraftSubmitAction } from "../workflowDraftState"
import { masterDataWorkflowKinds, settlementWorkflowKinds, type ModalKind, type Selection } from "../workflowTypes"
import { notify } from "../toast"
import { useDeleteResolution } from "../deleteContext"
import { dealDisplayName, labelOfExecution, labelOfDeal, errorMessage, labelOfParty, formatQuantity, formatAmount, dealBusinessPath } from "../workspaceModel";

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

const CONTRACT_STRUCTURE_OPTIONS = [
  { value: "priced", label: "完整合同（正文已有商业条款）" },
  { value: "framework", label: "框架合同（稍后补充报价或协议）" },
];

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

export function WorkflowModal(props: {
  boot: Bootstrap;
  selection: Selection;
  onClose: () => void;
  onOwnEntityCreated: (ownEntity: OwnEntity) => void;
  onCustomerGroupCreated: (customerGroup: CustomerGroup) => void;
  onSaved: (message: string, tone?: "success" | "error") => void;
  onDraftPersisted: (id: string) => void;
  onSwitchContractDirection: (direction: "purchase" | "sale") => void;
}) {
  if (props.selection.kind && masterDataWorkflowKinds.has(props.selection.kind)) {
    return <MasterDataWorkflowModal {...props} />;
  }
  if (props.selection.kind && settlementWorkflowKinds.has(props.selection.kind)) {
    return <SettlementWorkflowModal {...props} />;
  }
  return <WorkflowModalContent {...props} />;
}

function WorkflowModalContent({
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
  const [selectedExecutionIds, setSelectedExecutionIds] = useState<string[]>(
    [],
  );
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
    if (selection.deal) Object.assign(next, { dealId: selection.deal.id, customerGroupId: selection.deal.customerGroupId ?? "", businessPortfolioId: selection.deal.businessPortfolioId ?? "", productId: selection.deal.productId ?? "", ownerAuthUserId: selection.deal.ownerAuthUserId });
    if (selection.contractDirection) Object.assign(next, { contractDirection: selection.contractDirection });
    if (selection.ownEntity) Object.assign(next, { name: selection.ownEntity.name, shortName: selection.ownEntity.shortName ?? "", taxId: selection.ownEntity.taxId ?? "", masterStatus: selection.ownEntity.status });
    if (selection.category) Object.assign(next, { category: selection.category.name, masterStatus: selection.category.status });
    if (selection.product) Object.assign(next, { productCode: selection.product.code, productName: selection.product.name, productCategoryId: selection.product.categoryId, specification: selection.product.specification ?? "", masterStatus: selection.product.status });
    if (selection.contract) Object.assign(next, { contractNumber: selection.contract.contractNumber, ownEntityId: selection.contract.ownEntityId ?? "", contractPartyId: selection.contract.partyId, currency: selection.contract.currency ?? "CNY", quantity: selection.contract.quantity ?? "", quantityUnit: selection.contract.quantityUnit ?? "", pricingMode: selection.contract.pricingMode, unitPrice: selection.contract.unitPrice ?? "", totalAmount: selection.contract.totalAmount ?? "", taxBasis: selection.contract.taxBasis ?? "tax_inclusive", taxRate: selection.contract.taxRate ?? "13", priceBasis: selection.contract.priceBasis ?? "delivered", paymentDays: String(selection.contract.paymentDays ?? 0), start: selection.contract.executionStartDate ?? "", end: selection.contract.executionEndDate ?? "", directCosts: (selection.contract.directCosts ?? []).map((cost) => `${cost.label}=${cost.amount}`).join("\n"), contractDirection: selection.contract.direction, signedDate: selection.contract.signedDate ?? "", effectiveDate: selection.contract.effectiveDate ?? "", expiryDate: selection.contract.expiryDate ?? "", dealId: selection.contract.dealId, commercialTermsMode: selection.contract.contractStructure === "framework" ? "framework" : "priced", revisionDocumentKind: selection.contract.contractStructure === "framework" ? "addendum" : "main_contract" });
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
  }, [boot.categories, boot.deals, boot.documents, boot.legalContracts, boot.parties, boot.products, selection.kind, selection.contractDirection, selection.period, selection.deal, selection.party, selection.customerGroup, selection.businessPortfolio, selection.ownEntity, selection.category, selection.product, selection.contract, selection.contractLink, selection.executionBasis, selection.otherCost, selection.document]);
  const draftContext = workflowDraftContext(selection, form, selectedExecutionIds.map(id => boot.executions.find(row => row.id === id)?.dealId ?? ""));
  const draftEnabled = Boolean(draftContext.formKind) && formReady;
  const draftDirection = form.contractDirection === "sale" ? "sale" : "purchase";
  const draftFields = workflowDraftFields({
    selection, form, productIds: contractProductIds[draftDirection],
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
      setRecognitionError("千问识别服务尚未配置，请联系系统管理员。");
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
      setRecognitionError("合同视觉识别功能尚未启用，请联系管理员或稍后重试。");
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
      setRecognitionError("千问识别服务尚未配置，请联系系统管理员。");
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
      setRecognitionError("订单视觉识别功能尚未启用，请联系管理员或稍后重试。");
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
        {draftEnabled ? <aside className="richer-input-workspace__files"><details className="richer-input-workspace__attachments" open={selection.kind !== "deal" && selection.kind !== "dealEdit"}>
          <summary>附件资料 {currentDraftAttachments.length ? `· ${currentDraftAttachments.length} 份已保存` : "· 支持拖拽、粘贴和多选"}</summary>
          <DraftAttachments draftId={inputDraft.draft?.id} attachments={inputDraft.attachments} disabled={saving || inlineSaving} uploadAttachment={inputDraft.uploadAttachment} removeAttachment={inputDraft.removeAttachment} defaultRole={(selection.kind === "legalContract" || selection.kind === "contractFile" ? "main_contract" : selection.kind === "execution" ? "order" : selection.kind === "executionBasis" ? "quotation" : selection.kind === "contractRevision" ? form.revisionDocumentKind : "supporting") as InputDraftAttachmentRole} onPendingCountChange={setPendingAttachmentCount} />
          {currentDraftAttachments.length > 1 ? <SelectField label="本次识别或金额核对的主凭证" value={form.primaryAttachmentId} options={currentDraftAttachments.map(row => ({ value: row.id, label: row.fileName }))} onChange={set("primaryAttachmentId")} /> : null}
        </details>{["legalContract", "contractRevision", "executionBasis", "document", "contractFile"].includes(selection.kind) ? <DraftAttachmentPreview draftId={inputDraft.draft?.id} attachment={selectedDraftAttachment} /> : null}</aside> : null}
        <div className="richer-input-workspace__form">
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
