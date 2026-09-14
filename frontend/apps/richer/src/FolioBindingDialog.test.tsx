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
    expect(screen.getByRole("button", { name: "配置业务资料" })).toBeDisabled();
    expect(
      screen.getByText(
        "共同字段由 Folio 管理；请选择已有资料，并填写 Richer 必需的业务配置。",
      ),
    ).toBeInTheDocument();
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
      screen.getByRole("option", { name: "可选产品" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("option", { name: "停用产品" }),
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
      customerGroupName: "原客户集团",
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
              { id: "group-1", name: "原客户集团", status: "active" },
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
    fireEvent.click(screen.getByRole("combobox", { name: "选择归属客户集团" }));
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
