import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { FolioCreateModal } from "./FolioCreateModal";

const FOLIO_BOOTSTRAP = {
  actor: { authUserId: "u-1", displayName: "林可", canEdit: true, isAdmin: true },
  masterDataMode: "core-db",
  catalogs: [
    {
      key: "products",
      label: "产品",
      nameField: "产品全名",
      fields: [
        { name: "产品全名", type: "text", required: true },
        { name: "资料状态", type: "select", options: ["正常", "归档"] },
      ],
    },
    {
      key: "entities",
      label: "主体",
      nameField: "全名",
      fields: [
        { name: "全名", type: "text", required: true },
        { name: "主体用途", type: "multiSelect", options: ["我方主体", "往来主体"] },
        { name: "往来角色", type: "multiSelect", options: ["客户", "供应商", "物流商"] },
        { name: "资料状态", type: "select", options: ["正常", "归档"] },
      ],
    },
  ],
  records: [],
};

describe("FolioCreateModal", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("renders native FolioRecordEditorModal without iframe, ensures created record, and calls onCreated with sourceRecordId", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const url = String(input);
      if (url === "/trada/folio/api/bootstrap") {
        return new Response(JSON.stringify(FOLIO_BOOTSTRAP), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url === "/trada/folio/api/records/products" && init?.method === "POST") {
        return new Response(JSON.stringify({
          record: { id: "rec-prd-1", kind: "products", version: 1, code: "PRD-001", fields: { 产品全名: "新测试产品", 资料状态: "正常" } },
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url === "/trada/richer/api/folio-intake/ensure" && init?.method === "POST") {
        return new Response(JSON.stringify({
          app: "richer",
          resource: "products",
          sourceTable: "products",
          sourceRecordId: "FOLIO-prd-1",
          folioRecordId: "rec-prd-1",
          recordVersion: 1,
          state: "active",
          businessReady: true,
          missingFields: [],
        }), { status: 200, headers: { "content-type": "application/json" } });
      }
      return new Response(JSON.stringify({ message: `unexpected ${url}` }), { status: 404 });
    });

    const onCreated = vi.fn(async () => undefined);
    const onClose = vi.fn();
    render(<FolioCreateModal table="products" onClose={onClose} onCreated={onCreated} />);

    const dialog = await screen.findByRole("dialog");
    expect(dialog.querySelector("iframe")).toBeNull();
    const nameInput = await screen.findByLabelText(/产品全名/);
    fireEvent.change(nameInput, { target: { value: "新测试产品" } });
    fireEvent.click(screen.getByRole("button", { name: "保存资料" }));

    await waitFor(() => expect(onCreated).toHaveBeenCalledWith("FOLIO-prd-1"));
    expect(onClose).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      "/trada/richer/api/folio-intake/ensure",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ resource: "products", folioRecordId: "rec-prd-1", recordVersion: 1 }),
      }),
    );
  });

  it("closes native FolioRecordEditorModal when cancelled", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify(FOLIO_BOOTSTRAP), { status: 200, headers: { "content-type": "application/json" } }),
    );
    const onClose = vi.fn();
    render(<FolioCreateModal table="parties" role="客户" onClose={onClose} onCreated={vi.fn()} />);

    await screen.findByLabelText(/全名/);
    fireEvent.click(screen.getByRole("button", { name: "取消" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });
});
