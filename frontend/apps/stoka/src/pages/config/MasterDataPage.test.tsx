import { render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";
import { emptyData, type AppData } from "../../types";
import { postJson, requestJson } from "../../api/client";
import { ProductPage, WarehousePage } from "./MasterDataPage";

vi.mock("../../api/client", () => ({
  patchJson: vi.fn(),
  postJson: vi.fn(),
  requestErrorStatus: vi.fn(() => null),
  requestJson: vi.fn(async () => ({ records: [], mappings: [] })),
}));

const data: AppData = {
  ...emptyData,
  products: [
    {
      id: "SKU-001",
      product_code: "SKU-001",
      product_name: "棕榈液油",
      product_family: "棕榈油",
      specification: "16 kg/箱",
      box_weight_kg: "16",
      box_conversion_rate: "62.5",
      shelf_life_days: null,
      min_production_qty: null,
      status: "active",
    },
  ],
  warehouses: [
    {
      id: "WH-001",
      warehouse_code: "WH-001",
      warehouse_name: "上海仓",
      port_name: "上海港",
      region: "华东",
      warehouse_type: "普通仓库",
      status: "active",
    },
  ],
};

describe("MasterDataPage", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it("keeps shared product data view-only and exposes Folio configuration", async () => {
    const user = userEvent.setup();
    render(<ProductPage data={data} reload={vi.fn(async () => undefined)} />);
    expect(screen.getAllByText("棕榈液油").length).toBeGreaterThan(0);
    expect(
      screen.queryByRole("button", { name: "编辑" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "删除" }),
    ).not.toBeInTheDocument();
    await user.click(screen.getByRole("button", { name: "选用共同资料" }));
    expect(
      screen.getByRole("dialog", { name: "选用 Folio 产品规格" }),
    ).toBeInTheDocument();
  });

  it("excludes Folio candidates marked as stopped", async () => {
    vi.mocked(requestJson).mockResolvedValue({
      records: [
        {
          id: "folio-live",
          kind: "products",
          availability: "available",
          fields: { 产品名称: "可选产品" },
        },
        {
          id: "folio-stopped",
          kind: "products",
          availability: "available",
          fields: { 产品名称: "停用产品", 资料状态: "停用" },
        },
      ],
      mappings: [],
    });
    const user = userEvent.setup();
    render(<ProductPage data={data} reload={vi.fn(async () => undefined)} />);
    await user.click(screen.getByRole("button", { name: "选用共同资料" }));
    const source = screen.getByRole("combobox", { name: "选择Folio 资料" });
    await user.click(source);
    expect(
      await screen.findByRole("option", { name: "待补号，可选产品" }),
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("option", { name: "待补号，停用产品" }),
    ).not.toBeInTheDocument();
  });

  it('selects a Folio SKU without collecting local configuration', async () => {
    vi.mocked(requestJson).mockResolvedValue({
      records: [
        { id: 'folio-product', kind: 'products', availability: 'available', fields: { 产品名称: '共同产品' } },
        { id: 'folio-sku', kind: 'skus', availability: 'available', fields: { 所属产品: ['folio-product'], 规格名称: '10 kg/箱' } },
      ],
      mappings: [],
    })
    vi.mocked(postJson).mockResolvedValue({ sourceId: 'SKU-NEW' })
    const user = userEvent.setup()
    const reload = vi.fn(async () => undefined)
    render(<ProductPage data={data} reload={reload} />)

    await user.click(screen.getByRole('button', { name: '选用共同资料' }))
    await user.click(screen.getByRole('combobox', { name: '选择Folio 资料' }))
    await user.click(await screen.findByRole('option', { name: '待补号，共同产品' }))
    await user.click(screen.getByRole('combobox', { name: '选择Folio 产品规格' }))
    await user.click(await screen.findByRole('option', { name: '待补号，10 kg/箱' }))
    await user.click(within(screen.getByRole('dialog', { name: '选用 Folio 产品规格' })).getByRole('button', { name: '选用共同资料' }))

    expect(postJson).toHaveBeenCalledWith('/api/folio-bindings', {
      sourceTable: 'products', folioRecordId: 'folio-product', folioSkuRecordId: 'folio-sku',
    })
    expect(reload).toHaveBeenCalledOnce()
  })

  it("keeps common warehouse data read-only while retaining its local configuration", () => {
    render(<WarehousePage data={data} reload={vi.fn(async () => undefined)} />);
    expect(screen.getByText("上海仓")).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: /新增仓库|删除/ }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "编辑业务资料" }),
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "去 Folio 新增" }),
    ).toBeInTheDocument();
  });
});
