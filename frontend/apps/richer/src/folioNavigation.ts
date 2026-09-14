export type RicherBindingTable = "customer_groups" | "own_entities" | "parties" | "products";

const folioKinds: Record<RicherBindingTable, string> = { customer_groups: "groups", own_entities: "entities", parties: "entities", products: "products" };

function folioOrigin() {
  return import.meta.env.DEV ? (import.meta.env.VITE_FOLIO_WEB_ORIGIN || "http://127.0.0.1:5173") : window.location.origin;
}

export function folioUrl(table: RicherBindingTable, action?: "create") {
  return `${folioOrigin()}/trada/folio/?kind=${folioKinds[table]}${action ? `&action=${action}` : ""}`;
}

export function openFolioCreate(table: RicherBindingTable) {
  window.location.assign(folioUrl(table, "create"));
}

export function openFolioDirectory(table: RicherBindingTable) {
  window.location.assign(folioUrl(table));
}
