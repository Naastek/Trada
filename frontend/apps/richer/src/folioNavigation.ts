export type RicherBindingTable = "customer_groups" | "own_entities" | "parties" | "products";

const folioKinds: Record<RicherBindingTable, string> = { customer_groups: "groups", own_entities: "entities", parties: "entities", products: "products" };

function folioOrigin() {
  return import.meta.env.DEV ? (import.meta.env.VITE_FOLIO_WEB_ORIGIN || "http://127.0.0.1:5182") : window.location.origin;
}

export function folioUrl(table: RicherBindingTable, action?: "create") {
  return `${folioOrigin()}/trada/folio/?kind=${folioKinds[table]}${action ? `&action=${action}` : ""}${table === "customer_groups" ? "&role=客户" : table === "own_entities" ? "&usage=我方主体" : table === "parties" ? "&usage=往来主体" : ""}`;
}

export function openFolioCreate(table: RicherBindingTable) {
  window.open(folioUrl(table, "create"), "_blank", "noopener,noreferrer");
}

export function openFolioDirectory(table: RicherBindingTable) {
  window.open(folioUrl(table), "_blank", "noopener,noreferrer");
}
