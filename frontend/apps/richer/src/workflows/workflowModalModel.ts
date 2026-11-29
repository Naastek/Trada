import type { ContractRecognition, RecognitionDocumentType } from "../api";
import { addTax, centsToWorking, decimalToWorking, multiplyToWorking, removeTax, workingToCents } from "../amountMath";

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

export const CONTRACT_DIRECTION_OPTIONS = [
  { value: "purchase", label: "采购合同" },
  { value: "sale", label: "销售合同" },
];

export const DOCUMENT_NATURE_OPTIONS = [
  { value: "formal", label: "正式合同" },
  { value: "framework", label: "框架合同" },
  { value: "addendum", label: "补充协议" },
  { value: "quotation", label: "报价单" },
  { value: "other", label: "其他" },
];

export const TRADE_TERM_OPTIONS = [
  { value: "DDP", label: "DDP（完税后交货）" },
  { value: "DAP", label: "DAP（目的地交货）" },
  { value: "DPU", label: "DPU（卸货地交货）" },
  { value: "CIF", label: "CIF（成本、保险费加运费）" },
  { value: "CFR", label: "CFR（成本加运费）" },
  { value: "CIP", label: "CIP（运费、保险费付至）" },
  { value: "CPT", label: "CPT（运费付至）" },
  { value: "FOB", label: "FOB（船上交货）" },
  { value: "FCA", label: "FCA（货交承运人）" },
  { value: "FAS", label: "FAS（船边交货）" },
  { value: "EXW", label: "EXW（工厂交货）" },
];

export function tradeTermToPriceBasis(term: string): "delivered" | "ex_works" | null {
  if (!term) return null;
  if (term === "EXW" || term === "FCA" || term === "FAS" || term === "FOB") return "ex_works";
  return "delivered";
}

export const BORNE_OPTIONS = [
  { value: "company", label: "本公司承担" },
  { value: "supplier", label: "供应商承担" },
  { value: "customer", label: "客户承担" },
];

export const COMMERCIAL_TERMS_SCOPE_OPTIONS = [
  { value: "unified", label: "整份合同统一" },
  { value: "per_product", label: "按产品分别设置" },
];

export const CONTRACT_STRUCTURE_OPTIONS = [
  { value: "priced", label: "完整合同（正文已有商业条款）" },
  { value: "framework", label: "框架合同（稍后补充报价或协议）" },
];

export const CONTRACT_RECOGNITION_FIELD_LABELS: Record<keyof ContractRecognition["fields"], string> = {
  contractTitle: "合同名称",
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
  contractTitle: "contractTitle",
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
  ]>).filter(([, field]) => field?.value);
}

/** 单行小计（分）；数量、单价按十进制精确相乘后四舍五入到分。 */
export function computeContractLineSubtotal(line: {
  quantity: string;
  pricingMode: "unit_price" | "total_amount";
  unitPrice: string;
  totalAmount: string;
}): bigint | null {
  if (line.pricingMode === "total_amount") {
    const raw = line.totalAmount.trim();
    if (!raw || !/^\d+(?:\.\d+)?$/.test(raw)) return null;
    const value = decimalToWorking(raw);
    return value === null ? null : workingToCents(value);
  }
  const qtyRaw = line.quantity.trim();
  const priceRaw = line.unitPrice.trim();
  if (!qtyRaw || !priceRaw || !/^\d+(?:\.\d+)?$/.test(qtyRaw) || !/^\d+(?:\.\d+)?$/.test(priceRaw)) return null;
  if (!/[1-9]/.test(qtyRaw)) return null;
  const value = multiplyToWorking(qtyRaw, priceRaw);
  return value === null ? null : workingToCents(value);
}

export function computeContractLinesTotal(lines: Array<{
  quantity: string;
  pricingMode: "unit_price" | "total_amount";
  unitPrice: string;
  totalAmount: string;
}>): { total: bigint | null; pricedLineCount: number } {
  let sum = 0n;
  let pricedLineCount = 0;
  for (const line of lines) {
    const subtotal = computeContractLineSubtotal(line);
    if (subtotal !== null) {
      sum += subtotal;
      pricedLineCount += 1;
    }
  }
  return {
    total: pricedLineCount > 0 ? sum : null,
    pricedLineCount,
  };
}

export function hasPerProductCommercialTerms(lines?: Array<{
  taxBasis?: string | null;
  tradeTerm?: string | null;
  priceBasis?: string | null;
  paymentDays?: number | string | null;
}>): boolean {
  return Boolean(lines?.some((line) =>
    Boolean(line.taxBasis)
    || Boolean(line.tradeTerm)
    || Boolean(line.priceBasis)
    || (line.paymentDays !== undefined && line.paymentDays !== null && line.paymentDays !== ""),
  ));
}

export function computeContractLinesTaxSummary(
  lines: Array<{
    quantity: string;
    pricingMode: "unit_price" | "total_amount";
    unitPrice: string;
    totalAmount: string;
    taxRate?: string;
    taxBasis?: string;
  }>,
  fallbackTaxBasis: string,
  perProduct: boolean,
): {
  total: bigint | null;
  taxInclusiveTotal: bigint | null;
  taxExclusiveTotal: bigint | null;
  taxBasis: "tax_inclusive" | "tax_exclusive" | "mixed";
  missingTaxRateForMixed: boolean;
  pricedLineCount: number;
} {
  const defaultBasis = fallbackTaxBasis === "tax_exclusive" ? "tax_exclusive" as const : "tax_inclusive" as const;
  let rawSum = 0n;
  let inclSum = 0n;
  let exclSum = 0n;
  let pricedLineCount = 0;
  let missingRateForIncl = false;
  let missingRateForExcl = false;
  const bases = new Set<"tax_inclusive" | "tax_exclusive">();

  for (const line of lines) {
    const subtotal = computeContractLineSubtotal(line);
    if (subtotal === null) continue;
    pricedLineCount += 1;
    rawSum += subtotal;
    const working = centsToWorking(subtotal);
    const effectiveBasis = (perProduct ? (line.taxBasis || defaultBasis) : defaultBasis) === "tax_exclusive"
      ? "tax_exclusive" as const
      : "tax_inclusive" as const;
    bases.add(effectiveBasis);
    const rateRaw = (line.taxRate ?? "").trim();
    const validRate = rateRaw && /^\d+(?:\.\d+)?$/.test(rateRaw) && Number(rateRaw) <= 100 ? rateRaw : null;

    if (effectiveBasis === "tax_inclusive") {
      inclSum += working;
      if (validRate !== null) exclSum += removeTax(working, validRate)!;
      else missingRateForExcl = true;
    } else {
      exclSum += working;
      if (validRate !== null) inclSum += addTax(working, validRate)!;
      else missingRateForIncl = true;
    }
  }

  if (pricedLineCount === 0) {
    return {
      total: null,
      taxInclusiveTotal: null,
      taxExclusiveTotal: null,
      taxBasis: defaultBasis,
      missingTaxRateForMixed: false,
      pricedLineCount: 0,
    };
  }

  const taxInclusiveTotal = missingRateForIncl ? null : workingToCents(inclSum);
  const taxExclusiveTotal = missingRateForExcl ? null : workingToCents(exclSum);

  if (bases.size > 1) {
    return {
      total: taxInclusiveTotal,
      taxInclusiveTotal,
      taxExclusiveTotal,
      taxBasis: "mixed",
      missingTaxRateForMixed: missingRateForIncl || missingRateForExcl,
      pricedLineCount,
    };
  }

  return {
    total: rawSum,
    taxInclusiveTotal,
    taxExclusiveTotal,
    taxBasis: [...bases][0]!,
    missingTaxRateForMixed: false,
    pricedLineCount,
  };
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
    tradeType: "",
    tradeTypeCustom: "",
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
    tradeTerm: "",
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
    contractTitle: "",
    documentNature: "formal",
    commercialTermsMode: "priced",
    commercialTermsScope: "unified",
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
