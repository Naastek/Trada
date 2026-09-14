import { describe, expect, it } from "vitest";

import { folioCreateUrl } from "./folioNavigation";

describe("Folio navigation", () => {
  it("uses stable catalog kinds and the local Folio origin in development", () => {
    expect(folioCreateUrl("customers")).toBe(
      "http://127.0.0.1:5173/trada/folio/?kind=groups&action=create",
    );
    expect(folioCreateUrl("products")).toBe(
      "http://127.0.0.1:5173/trada/folio/?kind=products&action=create",
    );
    expect(folioCreateUrl("warehouses")).toBe(
      "http://127.0.0.1:5173/trada/folio/?kind=locations&action=create",
    );
  });
});
