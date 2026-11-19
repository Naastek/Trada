import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  FolioBindingDialog,
  RicherBusinessSettingsDialog,
} from "./FolioBindingDialog";
import { richerApi, type Bootstrap, type PartyRole } from "./api";

const boot = { categories: [], customerGroups: [] } as unknown as Bootstrap;

describe("FolioBindingDialog", () => {
  afterEach(() => vi.restoreAllMocks());

  it("loads the scoped Folio catalog and keeps an incomplete product binding disabled", async () => {
    const catalog = vi.spyOn(richerApi, "folioCatalog").mockResolvedValue({
      records: [
        {
          id: "folio-product",
          kind: "products",
          availability: "available",
          fields: { 产品名称: "棕榈液油" },
          version: 1,
        },
      ],
      mappings: [],
    });
    render(
      <FolioBindingDialog
        boot={boot}
        table="products"
        onClose={vi.fn()}
        onSaved={vi.fn(async () => undefined)}
      />,
    );
    await waitFor(() => expect(catalog).toHaveBeenCalledWith("products"));
    expect(screen.getByRole("button", { name: "选用并继续" })).toBeDisabled();

  });

  it("binds the selected complete product without a separate SKU", async () => {
    vi.spyOn(richerApi, "folioCatalog").mockResolvedValue({
      records: [
        { id: "product-16", kind: "products", availability: "available", version: 2, fields: { 产品名称: "黄维艺", 产品全名: "黄维艺 16KG/箱", 规格名称: "16KG/箱" } },
        { id: "product-20", kind: "products", availability: "available", version: 3, fields: { 产品名称: "黄维艺", 产品全名: "黄维艺 20KG/桶", 规格名称: "20KG/桶" } },
      ],
      mappings: [],
    });
    const bind = vi.spyOn(richerApi, "createFolioBinding").mockResolvedValue({ sourceTable: "products", sourceId: "richer-20", status: "active" });
    render(<FolioBindingDialog
      boot={{ ...boot, categories: [{ id: "cat-1", name: "原料", status: "active" }] }}
      table="products"
      onClose={vi.fn()}
      onSaved={vi.fn(async () => undefined)}
    />);
    fireEvent.click(await screen.findByRole("combobox", { name: "选择Folio 资料" }));
    expect(screen.getByRole("option", { name: "待补号，黄维艺 16KG/箱" })).toBeInTheDocument();
    fireEvent.click(screen.getByRole("option", { name: "待补号，黄维艺 20KG/桶" }));
    expect(screen.queryByRole("combobox", { name: "选择Folio 产品规格" })).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole("combobox", { name: "选择Richer 品类" }));
    fireEvent.click(screen.getByRole("option", { name: "原料" }));
    fireEvent.click(screen.getByRole("button", { name: "选用并继续" }));
    await waitFor(() => expect(bind).toHaveBeenCalledWith({ sourceTable: "products", folioRecordId: "product-20", configuration: { categoryId: "cat-1" } }));
  });

  it("returns the stable Richer source id after a Folio record is selected", async () => {
    vi.spyOn(richerApi, "folioCatalog").mockResolvedValue({
      records: [{
        id: "folio-group-1",
        kind: "groups",
        availability: "available",
        fields: { 集团名称: "华南往来集团", 往来角色: ["客户"] },
        version: 1,
      }],
      mappings: [],
    });
    const bind = vi.spyOn(richerApi, "createFolioBinding").mockResolvedValue({
      sourceTable: "customer_groups",
      sourceId: "richer-group-1",
      status: "active",
    });
    const onBound = vi.fn(async () => undefined);
    render(
      <FolioBindingDialog
        boot={boot}
        table="customer_groups"
        onClose={vi.fn()}
        onSaved={vi.fn(async () => undefined)}
        onBound={onBound}
      />,
    );
    const select = await screen.findByRole("combobox", { name: "选择Folio 资料" });
    fireEvent.click(select);
    fireEvent.click(screen.getByRole("option", { name: "待补号，华南往来集团" }));
    fireEvent.click(screen.getByRole("button", { name: "选用并继续" }));
    await waitFor(() => expect(bind).toHaveBeenCalledWith({
      sourceTable: "customer_groups",
      folioRecordId: "folio-group-1",
      configuration: {},
    }));
    expect(onBound).toHaveBeenCalledWith("richer-group-1");
  });

  it("uses the role fixed by the current business operation when selecting a party", async () => {
    vi.spyOn(richerApi, "folioCatalog").mockResolvedValue({
      records: [{
        id: "folio-party-1",
        kind: "entities",
        availability: "available",
        fields: { 全名: "华东供应商", 主体用途: ["往来主体"] },
        version: 1,
      }],
      mappings: [],
    });
    const bind = vi.spyOn(richerApi, "createFolioBinding").mockResolvedValue({
      sourceTable: "parties",
      sourceId: "richer-party-1",
      status: "active",
    });
    render(
      <FolioBindingDialog
        boot={boot}
        table="parties"
        fixedConfiguration={{ roles: ["supplier"] }}
        onClose={vi.fn()}
        onSaved={vi.fn(async () => undefined)}
      />,
    );
    const select = await screen.findByRole("combobox", { name: "选择Folio 资料" });
    fireEvent.click(select);
    fireEvent.click(screen.getByRole("option", { name: "待补号，华东供应商" }));
    fireEvent.click(screen.getByRole("button", { name: "选用并继续" }));
    await waitFor(() => expect(bind).toHaveBeenCalledWith({
      sourceTable: "parties",
      folioRecordId: "folio-party-1",
      configuration: { roles: ["supplier"], customerGroupId: undefined, contactName: undefined, contactPhone: undefined },
    }));
    expect(screen.queryByRole("combobox", { name: "选择往来角色" })).not.toBeInTheDocument();
  });

  it("keeps the Folio dialog open and non-dismissible while a binding is pending", async () => {
    vi.spyOn(richerApi, "folioCatalog").mockResolvedValue({
      records: [{ id: "folio-group-pending", kind: "groups", availability: "available", fields: { 集团名称: "待登记往来集团", 往来角色: ["客户"] }, version: 1 }],
      mappings: [],
    });
    let resolveBinding!: (value: { sourceTable: string; sourceId: string; status: "active" }) => void;
    vi.spyOn(richerApi, "createFolioBinding").mockReturnValue(new Promise((resolve) => { resolveBinding = resolve; }));
    const onClose = vi.fn();
    render(<FolioBindingDialog boot={boot} table="customer_groups" onClose={onClose} onSaved={vi.fn(async () => undefined)} />);

    fireEvent.click(await screen.findByRole("combobox", { name: "选择Folio 资料" }));
    fireEvent.click(screen.getByRole("option", { name: "待补号，待登记往来集团" }));
    fireEvent.click(screen.getByRole("button", { name: "选用并继续" }));
    await waitFor(() => expect(screen.getByRole("button", { name: "正在选用…" })).toBeDisabled());
    expect(screen.queryByRole("button", { name: "关闭弹窗" })).not.toBeInTheDocument();
    fireEvent.keyDown(screen.getByRole("dialog", { name: "从 Folio 选用往来集团" }), { key: "Escape" });
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByRole("dialog", { name: "从 Folio 选用往来集团" })).toBeInTheDocument();

    resolveBinding({ sourceTable: "customer_groups", sourceId: "richer-group-pending", status: "active" });
    await waitFor(() => expect(onClose).toHaveBeenCalledOnce());
  });

  it("excludes Folio records marked as stopped", async () => {
    vi.spyOn(richerApi, "folioCatalog").mockResolvedValue({
      records: [
        {
          id: "folio-product-live",
          kind: "products",
          availability: "available",
          fields: { 产品名称: "可选产品" },
          version: 1,
        },
        {
          id: "folio-product-stopped",
          kind: "products",
          availability: "available",
          fields: { 产品名称: "停用产品", 资料状态: "停用" },
          version: 1,
        },
      ],
      mappings: [],
    });
    render(
      <FolioBindingDialog
        boot={boot}
        table="products"
        onClose={vi.fn()}
        onSaved={vi.fn(async () => undefined)}
      />,
    );
    await screen.findByRole("combobox", { name: "选择Folio 资料" });
    fireEvent.click(screen.getByRole("combobox", { name: "选择Folio 资料" }));
    expect(
      screen.getByRole("option", { name: "待补号，可选产品" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("option", { name: "待补号，停用产品" }),
    ).not.toBeInTheDocument();
  });

  it("saves only a product's Richer business settings", async () => {
    const save = vi
      .spyOn(richerApi, "updateProductBusinessSettings")
      .mockResolvedValue({} as never);
    const onSaved = vi.fn(async () => undefined);
    render(
      <RicherBusinessSettingsDialog
        boot={
          {
            ...boot,
            categories: [{ id: "cat-1", name: "油脂", status: "active" }],
          } as Bootstrap
        }
        target={{
          table: "products",
          row: {
            id: "product-1",
            code: "P-1",
            name: "棕榈液油",
            categoryId: "cat-1",
            specification: null,
            status: "active",
            createdAt: "",
            updatedAt: "",
          },
        }}
        onClose={vi.fn()}
        onSaved={onSaved}
      />,
    );
    screen.getByRole("button", { name: "保存业务资料" }).click();
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith("product-1", {
        categoryId: "cat-1",
        status: "active",
      }),
    );
    expect(onSaved).toHaveBeenCalledOnce();
  });

  it("clears a party's customer group with null and retains its selected non-customer role", async () => {
    const save = vi
      .spyOn(richerApi, "updatePartyBusinessSettings")
      .mockResolvedValue({} as never);
    const party = {
      id: "party-1",
      name: "承运商",
      taxId: null,
      customerGroupId: "group-1",
      customerGroupName: "原往来集团",
      roles: ["customer", "carrier"] as PartyRole[],
      contactName: "王经理",
      contactPhone: "13800000000",
      status: "active" as const,
      createdAt: "",
      updatedAt: "",
    };
    render(
      <RicherBusinessSettingsDialog
        boot={
          {
            ...boot,
            customerGroups: [
              { id: "group-1", name: "原往来集团", status: "active" },
            ],
          } as Bootstrap
        }
        target={{ table: "parties", row: party }}
        onClose={vi.fn()}
        onSaved={vi.fn(async () => undefined)}
      />,
    );
    fireEvent.click(screen.getByRole("combobox", { name: "选择往来角色" }));
    fireEvent.click(
      screen.getByRole("checkbox", { name: "选择往来角色 客户" }),
    );
    fireEvent.click(screen.getByRole("combobox", { name: "选择归属往来集团" }));
    fireEvent.click(screen.getByRole("option", { name: "不归组" }));
    fireEvent.change(screen.getByRole("textbox", { name: "联系人" }), {
      target: { value: "" },
    });
    fireEvent.change(screen.getByRole("textbox", { name: "联系电话" }), {
      target: { value: "" },
    });
    fireEvent.click(screen.getByRole("button", { name: "保存业务资料" }));
    await waitFor(() =>
      expect(save).toHaveBeenCalledWith("party-1", {
        roles: ["carrier"],
        customerGroupId: null,
        contactName: null,
        contactPhone: null,
        status: "active",
      }),
    );
  });
});
