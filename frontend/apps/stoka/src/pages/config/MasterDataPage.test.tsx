import { render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { emptyData, type AppData } from "../../types";
import { requestJson } from "../../api/client";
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
    render(<ProductPage data={data} reload={vi.fn(async () => undefined)} />);
    expect(screen.getAllByText("棕榈液油").length).toBeGreaterThan(0);
    expect(
      screen.queryByRole("button", { name: "编辑" }),
    ).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "删除" }),
    ).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '选用共同资料' })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: '去 Folio 新增' })).toBeInTheDocument();
    expect(await screen.findByText(/暂无待配置资料/)).toBeInTheDocument();
  });

  it('shows automatically received incomplete SKUs without asking readers to activate them', async () => {
    vi.mocked(requestJson).mockResolvedValue({ records: [{ sourceId: 'qa-stage', resource: 'products', fields: { productName: 'QA 容积规格' }, missingFields: ['每包装净重'], registrationStatus: 'active' }] });
    render(<ProductPage data={data} canManage={false} reload={vi.fn(async () => undefined)} />);
    expect(await screen.findByText(/QA 容积规格.*每包装净重/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '保存业务配置' })).not.toBeInTheDocument();
  });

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
