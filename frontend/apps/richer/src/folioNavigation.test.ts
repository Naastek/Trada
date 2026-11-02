import { describe, expect, it } from "vitest";
import { folioUrl } from "./folioNavigation";

describe("folio navigation", () => {
  it("uses the configured local Folio origin and stable catalog kinds", () => {
    expect(folioUrl("customer_groups", "create")).toBe(
      "http://127.0.0.1:5182/trada/folio/?kind=groups&action=create&role=客户",
    );
    expect(folioUrl("own_entities", "create")).toBe(
      "http://127.0.0.1:5182/trada/folio/?kind=entities&action=create&usage=我方主体",
    );
    expect(folioUrl("products", "create")).toBe(
      "http://127.0.0.1:5182/trada/folio/?kind=products&action=create",
    );
  });
});
