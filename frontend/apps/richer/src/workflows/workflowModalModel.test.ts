import { describe, expect, it } from "vitest";
import type { ContractRecognition } from "../api";
import {
  CONTRACT_RECOGNITION_COMMERCIAL_FIELDS,
  CONTRACT_RECOGNITION_FORM_FIELDS,
  ORDER_RECOGNITION_FORM_FIELDS,
  computeContractLineSubtotal,
  computeContractLinesTaxSummary,
  computeContractLinesTotal,
  contractRecognitionFieldLabel,
  emptyWorkflowForm,
  folioOptionSelection,
  folioOptionValue,
  hasPerProductCommercialTerms,
  paymentTermsHelp,
  paymentTermsLabel,
  recognitionDocumentKind,
  recognizedContractEntries,
} from "./workflowModalModel";

describe("workflow modal pure model", () => {
  it("round-trips Folio record and SKU IDs without accepting malformed options", () => {
    const selection = { folioRecordId: "产品/一 %\r\n", folioSkuRecordId: "规格?2" };
    expect(folioOptionSelection(folioOptionValue(selection))).toEqual(selection);
    expect(folioOptionSelection(folioOptionValue({ folioRecordId: "主体一" }))).toEqual({ folioRecordId: "主体一" });
    expect(folioOptionSelection("source-id")).toBeNull();
    expect(folioOptionSelection("folio:%not-a-uri")).toBeNull();
    expect(folioOptionSelection("folio:%5B%5D")).toBeNull();
    expect(folioOptionSelection(folioOptionValue({ folioRecordId: "" }))).toBeNull();
    expect(folioOptionSelection("folio:%7B%22folioRecordId%22%3A%22x%22%2C%22folioSkuRecordId%22%3A42%7D")).toEqual({ folioRecordId: "x" });
  });

  it("creates independent forms with the workflow's business defaults", () => {
    const first = emptyWorkflowForm();
    const second = emptyWorkflowForm();
    expect(first).not.toBe(second);
    expect(first).toMatchObject({
      currency: "CNY", contractDirection: "purchase", commercialTermsMode: "priced",
      pricingMode: "unit_price", taxBasis: "tax_inclusive", taxRate: "13",
      basisPurpose: "independent", basisSaveMode: "completed", costEntryType: "estimate",
      linkedType: "trade_deal", primaryAttachmentId: "", contractPartyId: "",
    });
    first.contractDirection = "sale";
    expect(second.contractDirection).toBe("purchase");
  });

  it("maps recognition document kinds and field destinations without crossing order and contract", () => {
    expect(["contract", "addendum", "quotation", "order"].map((kind) => recognitionDocumentKind(kind as "contract" | "addendum" | "quotation" | "order")))
      .toEqual(["main_contract", "addendum", "addendum", "supporting"]);
    expect(ORDER_RECOGNITION_FORM_FIELDS).toEqual({ orderReference: "reference", executionStartDate: "executionDate", quantity: "quantity" });
    expect(CONTRACT_RECOGNITION_FORM_FIELDS.orderReference).toBeUndefined();
    expect(CONTRACT_RECOGNITION_FORM_FIELDS.executionStartDate).toBe("start");
    expect(CONTRACT_RECOGNITION_FORM_FIELDS.paymentDays).toBe("paymentDays");
    expect(CONTRACT_RECOGNITION_COMMERCIAL_FIELDS.has("paymentDays")).toBe(true);
    expect(CONTRACT_RECOGNITION_COMMERCIAL_FIELDS.has("contractNumber")).toBe(false);
  });

  it("keeps purchase and sale recognition labels and payment guidance distinct", () => {
    expect(contractRecognitionFieldLabel("counterpartyName", "purchase")).toBe("供应商往来主体");
    expect(contractRecognitionFieldLabel("counterpartyName", "sale")).toBe("客户往来主体");
    expect(contractRecognitionFieldLabel("paymentDays", "purchase")).toBe("付款账期");
    expect(contractRecognitionFieldLabel("paymentDays", "sale")).toBe("回款账期");
    expect(paymentTermsLabel("purchase")).toBe("付款账期（天）");
    expect(paymentTermsLabel("sale")).toBe("回款账期（天）");
    expect(paymentTermsHelp("purchase")).toContain("预计付款日");
    expect(paymentTermsHelp("sale")).toContain("预计回款日");
  });

  it("returns recognized non-empty fields in source order", () => {
    const field = (value: string | null) => ({ value, sourceText: null, confidence: "high" as const });
    const recognition = { fields: { contractTitle: field("年度采购合同"), contractNumber: field("PO-1"), orderReference: field(null), quantity: field("10"), unitPrice: field("") } } as unknown as ContractRecognition;
    expect(recognizedContractEntries(recognition).map(([name]) => name)).toEqual(["contractTitle", "contractNumber", "quantity"]);
    expect(CONTRACT_RECOGNITION_FORM_FIELDS.contractTitle).toBe("contractTitle");
    expect(contractRecognitionFieldLabel("contractTitle", "purchase")).toBe("合同名称");
  });

  it("computes per-line subtotals and contract totals across unit-price and total-amount modes", () => {
    const lines = [
      { quantity: "12.5", pricingMode: "unit_price" as const, unitPrice: "80", totalAmount: "" },
      { quantity: "3", pricingMode: "total_amount" as const, unitPrice: "", totalAmount: "450.55" },
      { quantity: "", pricingMode: "unit_price" as const, unitPrice: "100", totalAmount: "" },
    ];
    expect(computeContractLineSubtotal(lines[0]!)).toBe(100000n);
    expect(computeContractLineSubtotal(lines[1]!)).toBe(45055n);
    expect(computeContractLineSubtotal(lines[2]!)).toBeNull();
    expect(computeContractLinesTotal(lines)).toEqual({ total: 145055n, pricedLineCount: 2 });
    // 浮点相乘会得到 0.30000000000000004 等误差；十进制精确运算必须得到整分
    expect(computeContractLineSubtotal({ quantity: "0.1", pricingMode: "unit_price", unitPrice: "3", totalAmount: "" })).toBe(30n);
    expect(computeContractLineSubtotal({ quantity: "1.005", pricingMode: "unit_price", unitPrice: "1", totalAmount: "" })).toBe(101n);
  });

  it("detects per-product commercial terms and converts mixed tax-inclusive/tax-exclusive totals accurately", () => {
    expect(hasPerProductCommercialTerms([{ taxBasis: null, tradeTerm: null, priceBasis: null, paymentDays: null }])).toBe(false);
    expect(hasPerProductCommercialTerms([{ taxBasis: "tax_exclusive", tradeTerm: null, priceBasis: null, paymentDays: null }])).toBe(true);
    expect(hasPerProductCommercialTerms([{ taxBasis: null, tradeTerm: null, priceBasis: null, paymentDays: 0 }])).toBe(true);

    const mixedLines = [
      { quantity: "10", pricingMode: "unit_price" as const, unitPrice: "113", totalAmount: "", taxRate: "13", taxBasis: "tax_inclusive" },
      { quantity: "10", pricingMode: "unit_price" as const, unitPrice: "100", totalAmount: "", taxRate: "9", taxBasis: "tax_exclusive" },
    ];
    expect(computeContractLinesTaxSummary(mixedLines, "tax_inclusive", true)).toEqual({
      total: 222000n,
      taxInclusiveTotal: 222000n,
      taxExclusiveTotal: 200000n,
      taxBasis: "mixed",
      missingTaxRateForMixed: false,
      pricedLineCount: 2,
    });
    expect(computeContractLinesTaxSummary(mixedLines, "tax_inclusive", false)).toEqual({
      total: 213000n,
      taxInclusiveTotal: 213000n,
      taxExclusiveTotal: 191743n,
      taxBasis: "tax_inclusive",
      missingTaxRateForMixed: false,
      pricedLineCount: 2,
    });
  });
});
