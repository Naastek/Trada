import { describe, expect, it } from "vitest";
import type { ContractRecognition } from "../api";
import {
  CONTRACT_RECOGNITION_COMMERCIAL_FIELDS,
  CONTRACT_RECOGNITION_FORM_FIELDS,
  ORDER_RECOGNITION_FORM_FIELDS,
  contractRecognitionFieldLabel,
  emptyWorkflowForm,
  folioOptionSelection,
  folioOptionValue,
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
    const recognition = { fields: { contractNumber: field("PO-1"), orderReference: field(null), quantity: field("10"), unitPrice: field("") } } as unknown as ContractRecognition;
    expect(recognizedContractEntries(recognition).map(([name]) => name)).toEqual(["contractNumber", "quantity"]);
  });
});
