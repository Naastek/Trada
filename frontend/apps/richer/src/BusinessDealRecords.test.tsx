import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { richerApi, type Bootstrap, type TradeDeal } from "./api";
import { BusinessDealDocuments, BusinessDealOrders, BusinessDealSettlements } from "./BusinessDealRecords";

const deal = { id: "deal-1", code: "TD-001", currency: "CNY", status: "active" } as TradeDeal;
function boot(overrides: Partial<Bootstrap> = {}) {
  return {
    capabilities: { recordExecutions: true, recordFreight: true, manageContracts: true, settle: true, uploadDocuments: true },
    executions: [{ id: "execution-1", dealId: "deal-1", purchaseContractId: "purchase-1", saleContractId: "sale-1", executionDate: "2026-09-01", quantity: "10", reference: "SO-001", profitSnapshot: { revenueAmount: "1000", purchaseCostAmount: "700" } }, { id: "execution-2", dealId: "deal-2", executionDate: "2026-09-02", quantity: "5", reference: "SO-OTHER", profitSnapshot: { revenueAmount: "500", purchaseCostAmount: "300" } }],
    freightOrders: [{ id: "freight-1", reference: "F-001", borneBy: "supplier", allocations: [{ id: "allocation-1", executionId: "execution-1", amount: "80" }, { id: "allocation-2", executionId: "execution-2", amount: "120" }] }],
    contractLinks: [{ id: "link-1", dealId: "deal-1", purchaseContractId: "purchase-1", saleContractId: "sale-1" }],
    legalContracts: [{ id: "purchase-1", dealId: "deal-1", contractNumber: "PC-001", quantityUnit: "件", currency: "CNY", executionBases: [] }, { id: "sale-1", dealId: "deal-1", contractNumber: "SC-001", quantityUnit: "件", currency: "CNY", executionBases: [] }],
    otherCosts: [{ id: "cost-1", dealId: "deal-1", contractLinkId: "link-1", purchaseContractId: "purchase-1", saleContractId: "sale-1", costType: "warehousing", label: "仓储", currency: "CNY", entries: [], effectiveAmount: "20", estimatedAmount: "20", actualAmount: "0", status: "estimated" }],
    settlementPeriods: [{ id: "period-1", dealId: "deal-1", contractId: "sale-1", direction: "receivable", periodStart: "2026-09-01", periodEnd: "2026-09-30", status: "open", revisions: [], adjustments: [] }],
    documents: [{ id: "document-1", fileName: "业务资料.pdf", mimeType: "application/pdf", linkedType: "trade_deal", linkedId: "deal-1", documentKind: "supporting", version: 1, isCurrent: true }, { id: "document-other", fileName: "其他业务.pdf", mimeType: "application/pdf", linkedType: "trade_deal", linkedId: "deal-2", documentKind: "supporting", version: 1, isCurrent: true }],
    ...overrides,
  } as unknown as Bootstrap;
}

describe("business deal records", () => {
  afterEach(() => vi.restoreAllMocks());
  it("keeps orders and freight allocation scoped to the selected deal and carries the deal into new actions", () => {
    const onOpen = vi.fn();
    render(<BusinessDealOrders boot={boot()} deal={deal} onOpen={onOpen} onReload={vi.fn()} />);
    expect(screen.getAllByText("SO-001")).not.toHaveLength(0);
    expect(screen.queryByText("SO-OTHER")).not.toBeInTheDocument();
    expect(screen.getByText("¥80")).toBeInTheDocument();
    expect(screen.queryByText("¥120")).not.toBeInTheDocument();
    expect(screen.getByText("10 件")).toBeInTheDocument();
    expect(screen.getByText(/供应商承担/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "登记订单" }));
    expect(onOpen).toHaveBeenCalledWith({ kind: "execution", deal });
    fireEvent.click(screen.getByRole("button", { name: "核实实际并冲抵" }));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ kind: "otherCostReconcile", contractLink: expect.objectContaining({ id: "link-1" }) }));
  });

  it("uses a business-facing missing-reference label instead of exposing execution UUID fragments", () => {
    const anonymousExecutionId = "12345678-1234-4234-8234-123456789abc";
    const current = boot({
      executions: [{
        id: anonymousExecutionId,
        dealId: "deal-1",
        purchaseContractId: "purchase-1",
        saleContractId: "sale-1",
        executionDate: "2026-09-01",
        quantity: "10",
        reference: "",
        profitSnapshot: { revenueAmount: "1000", purchaseCostAmount: "700" },
      }] as Bootstrap["executions"],
      freightOrders: [{
        id: "freight-1",
        reference: "F-001",
        borneBy: "company",
        allocations: [{ id: "allocation-1", executionId: anonymousExecutionId, amount: "80" }],
      }] as Bootstrap["freightOrders"],
    });

    render(<BusinessDealOrders boot={current} deal={deal} onOpen={vi.fn()} onReload={vi.fn()} />);

    expect(screen.getAllByText("未填写订单参考号 · 2026-09-01 · 10 · 业务 TD-001")).not.toHaveLength(0);
    expect(screen.queryByText(/12345678/)).not.toBeInTheDocument();
  });

  it("adds distinct controlled record numbers when blank references otherwise collide", () => {
    const firstId = "12345678-1234-4234-8234-123456789aca";
    const secondId = "12345678-1234-4234-8234-123456789acb";
    const current = boot({
      executions: [firstId, secondId].map((id) => ({
        id,
        dealId: "deal-1",
        purchaseContractId: "purchase-1",
        saleContractId: "sale-1",
        executionDate: "2026-09-01",
        quantity: "10",
        reference: "",
        profitSnapshot: { revenueAmount: "1000", purchaseCostAmount: "700" },
      })) as Bootstrap["executions"],
      freightOrders: [],
    });

    render(<BusinessDealOrders boot={current} deal={deal} onOpen={vi.fn()} onReload={vi.fn()} />);

    expect(screen.getByText("未填写订单参考号 · 2026-09-01 · 10 · 业务 TD-001 · 记录号 1234-CA")).toBeInTheDocument();
    expect(screen.getByText("未填写订单参考号 · 2026-09-01 · 10 · 业务 TD-001 · 记录号 1234-CB")).toBeInTheDocument();
  });

  it("gates settlement writes, submits only this period, and shows a retryable service error", async () => {
    const submit = vi.spyOn(richerApi, "markSettlementUnderReview").mockRejectedValueOnce(new Error("服务暂不可用")).mockResolvedValueOnce({} as never);
    const onReload = vi.fn();
    render(<BusinessDealSettlements boot={boot()} deal={deal} onOpen={vi.fn()} onReload={onReload} />);
    fireEvent.click(screen.getByRole("button", { name: "提交核对" }));
    await screen.findByRole("alert");
    expect(screen.getByRole("alert")).toHaveTextContent("服务暂不可用");
    fireEvent.click(screen.getByRole("button", { name: "重试提交核对" }));
    await waitFor(() => expect(onReload).toHaveBeenCalledTimes(1));
    expect(submit).toHaveBeenNthCalledWith(1, "period-1");
  });

  it("hides write actions when the current role lacks the matching capability", () => {
    render(<BusinessDealSettlements boot={boot({ capabilities: { settle: false, uploadDocuments: false } as Bootstrap["capabilities"] })} deal={deal} onOpen={vi.fn()} onReload={vi.fn()} />);
    expect(screen.queryByRole("button", { name: "创建对账" })).not.toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "提交核对" })).not.toBeInTheDocument();
  });

  it("submits a settlement period once while the first request is still pending", async () => {
    let resolveRequest: () => void = () => {};
    const pending = new Promise<void>((resolve) => { resolveRequest = resolve; });
    const submit = vi.spyOn(richerApi, "markSettlementUnderReview").mockImplementation(async () => { await pending; return {} as never; });
    const onReload = vi.fn();
    render(<BusinessDealSettlements boot={boot()} deal={deal} onOpen={vi.fn()} onReload={onReload} />);
    const submitButton = screen.getByRole("button", { name: "提交核对" });
    fireEvent.click(submitButton); fireEvent.click(submitButton);
    expect(submit).toHaveBeenCalledTimes(1);
    expect(submitButton).toBeDisabled();
    resolveRequest();
    await waitFor(() => expect(onReload).toHaveBeenCalledTimes(1));
  });

  it("uses the binary document API for selected-deal files and excludes unrelated documents", async () => {
    const download = vi.spyOn(richerApi, "downloadDocument").mockResolvedValue(new Blob(["pdf"], { type: "application/pdf" }));
    const objectUrl = vi.spyOn(URL, "createObjectURL").mockReturnValue("blob:record");
    const revoke = vi.spyOn(URL, "revokeObjectURL").mockImplementation(() => undefined);
    render(<BusinessDealDocuments boot={boot()} deal={deal} onOpen={vi.fn()} onReload={vi.fn()} />);
    expect(screen.getByText("业务资料.pdf")).toBeInTheDocument();
    expect(screen.queryByText("其他业务.pdf")).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("button", { name: "预览" }));
    await waitFor(() => expect(download).toHaveBeenCalledWith("document-1"));
    expect(objectUrl).toHaveBeenCalled();
    expect(screen.getByTitle("原件预览：业务资料.pdf")).toHaveAttribute("src", "blob:record");
    fireEvent.click(screen.getByRole("button", { name: "关闭弹窗" }));
    await waitFor(() => expect(revoke).toHaveBeenCalledWith("blob:record"));
  });
});
