import type { ContractRecognition, RecognitionDocumentType } from "../api";

export const TAX_OPTIONS = [
  { value: "tax_inclusive", label: "报价已含税" },
  { value: "tax_exclusive", label: "报价未含税" },
];

export const STANDARD_TAX_RATE_OPTIONS = ["0", "1", "3", "6", "9", "13"].map((value) => ({
  value,
  label: `${value}%`,
}));

export const PRICE_OPTIONS = [
  { value: "delivered", label: "到货价（含送到约定地点）" },
  { value: "ex_works", label: "出厂价（运费另计）" },
];

export const BORNE_OPTIONS = [
  { value: "company", label: "本公司承担" },
  { value: "supplier", label: "供应商承担" },
  { value: "customer", label: "客户承担" },
];

export const CONTRACT_STRUCTURE_OPTIONS = [
  { value: "priced", label: "完整合同（正文已有商业条款）" },
  { value: "framework", label: "框架合同（稍后补充报价或协议）" },
];

export const CONTRACT_RECOGNITION_FIELD_LABELS: Record<keyof ContractRecognition["fields"], string> = {
  contractNumber: "合同编号",
  orderReference: "订单参考号",
  ownEntityName: "我方签约主体",
  ownEntityTaxId: "我方税号",
  counterpartyName: "签约往来主体",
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

export const ORDER_RECOGNITION_FORM_FIELDS = {
  orderReference: "reference",
  executionStartDate: "executionDate",
  quantity: "quantity",
} satisfies Partial<Record<keyof ContractRecognition["fields"], string>>;

export const CONTRACT_RECOGNITION_FORM_FIELDS: Partial<Record<keyof ContractRecognition["fields"], string>> = {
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

export const RECOGNITION_CONFIDENCE_LABELS: Record<ContractRecognition["fields"]["contractNumber"]["confidence"], string> = {
  high: "可信度高",
  medium: "建议复核",
  low: "重点复核",
};

export const CONTRACT_RECOGNITION_DATE_FIELDS = new Set<keyof ContractRecognition["fields"]>([
  "signedDate",
  "effectiveDate",
  "expiryDate",
  "executionStartDate",
  "executionEndDate",
]);

export const CONTRACT_RECOGNITION_COMMERCIAL_FIELDS = new Set<keyof ContractRecognition["fields"]>([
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

export const RECOGNITION_DOCUMENT_TYPE_OPTIONS = [
  { value: "contract", label: "正式合同" },
  { value: "addendum", label: "补充协议" },
  { value: "quotation", label: "报价单" },
  { value: "order", label: "订单" },
] satisfies Array<{ value: RecognitionDocumentType; label: string }>;

export const RECOGNITION_DOCUMENT_TYPE_LABELS: Record<RecognitionDocumentType, string> = {
  contract: "正式合同",
  addendum: "补充协议",
  quotation: "报价单",
  order: "订单",
};

export const MAX_CONTRACT_RECOGNITION_FILE_BYTES = 10 * 1024 * 1024;

export type FolioSelection = { folioRecordId: string; folioSkuRecordId?: string };

export function folioOptionValue(selection: FolioSelection) {
  return `folio:${encodeURIComponent(JSON.stringify(selection))}`;
}

export function folioOptionSelection(value: string): FolioSelection | null {
  if (!value.startsWith("folio:")) return null;
  try {
    const parsed: unknown = JSON.parse(decodeURIComponent(value.slice("folio:".length)));
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    return typeof record.folioRecordId === "string" && record.folioRecordId
      ? { folioRecordId: record.folioRecordId, ...(typeof record.folioSkuRecordId === "string" && record.folioSkuRecordId ? { folioSkuRecordId: record.folioSkuRecordId } : {}) }
      : null;
  } catch { return null; }
}

export function recognitionDocumentKind(documentType: RecognitionDocumentType): "main_contract" | "addendum" | "supporting" {
  if (documentType === "addendum" || documentType === "quotation") return "addendum";
  if (documentType === "order") return "supporting";
  return "main_contract";
}

export const RECOGNITION_INPUT_LABELS: Record<NonNullable<ContractRecognition["input"]>["method"], string> = {
  provided_text: "文本",
  qwen_vision: "Qwen 视觉识别",
};

export function contractRecognitionFieldLabel(name: keyof ContractRecognition["fields"], direction: "purchase" | "sale") {
  if (name === "counterpartyName") return direction === "purchase" ? "供应商往来主体" : "客户往来主体";
  if (name === "counterpartyTaxId") return direction === "purchase" ? "供应商税号" : "客户税号";
  if (name === "paymentDays") return direction === "purchase" ? "付款账期" : "回款账期";
  return CONTRACT_RECOGNITION_FIELD_LABELS[name];
}

export function paymentTermsLabel(direction: "purchase" | "sale") {
  return direction === "purchase" ? "付款账期（天）" : "回款账期（天）";
}

export function paymentTermsHelp(direction: "purchase" | "sale") {
  return direction === "purchase"
    ? "预计付款日：未确认对账按订单履行日，已确认对账按对账期结束日。"
    : "预计回款日：未确认对账按订单履行日，已确认对账按对账期结束日。";
}

export function recognizedContractEntries(recognition: ContractRecognition) {
  return (Object.entries(recognition.fields) as Array<[
    keyof ContractRecognition["fields"],
    ContractRecognition["fields"][keyof ContractRecognition["fields"]],
  ]>).filter(([, field]) => field.value);
}

export function emptyWorkflowForm(): Record<string, string> {
  return {
    primaryAttachmentId: "",
    folioContractId: "",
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
    contractDealMode: "",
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
