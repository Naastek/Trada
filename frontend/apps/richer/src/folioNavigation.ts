import { defaultFrontendDevOrigin } from "@trada/shared/runtimeTopology";

export type RicherBindingTable = "customer_groups" | "own_entities" | "parties" | "products";

const folioKinds: Record<RicherBindingTable, string> = { customer_groups: "groups", own_entities: "entities", parties: "entities", products: "products" };

export function folioOrigin() {
  return import.meta.env.DEV ? (import.meta.env.VITE_FOLIO_WEB_ORIGIN || defaultFrontendDevOrigin("folio")) : window.location.origin;
}

export function folioUrl(table: RicherBindingTable, action?: "create") {
  return `${folioOrigin()}/trada/folio/?kind=${folioKinds[table]}${action ? `&action=${action}` : ""}${table === "customer_groups" ? "&role=客户" : table === "own_entities" ? "&usage=我方主体" : table === "parties" ? "&usage=往来主体" : ""}`;
}

export function folioHomeUrl() {
  return `${folioOrigin()}/trada/folio/`;
}

export function folioContractUrl(codeOrQuery?: string | null) {
  const params = new URLSearchParams({ view: "contracts" });
  if (codeOrQuery?.trim()) params.set("q", codeOrQuery.trim());
  return `${folioOrigin()}/trada/folio/?${params.toString()}`;
}

export function folioEmbedCreateUrl(
  table: RicherBindingTable,
  options: { hostTicket: string; role?: "客户" | "供应商" | "物流商" },
) {
  const params = new URLSearchParams({
    embed: "1",
    kind: folioKinds[table],
    action: "create",
    hostOrigin: window.location.origin,
    hostTicket: options.hostTicket,
  });
  if (table === "customer_groups") params.set("role", "客户");
  else if (table === "own_entities") params.set("usage", "我方主体");
  else if (table === "parties") {
    params.set("usage", "往来主体");
    if (options.role) params.set("role", options.role);
  }
  return `${folioOrigin()}/trada/folio/?${params.toString()}`;
}

export function openFolioCreate(table: RicherBindingTable) {
  window.open(folioUrl(table, "create"), "_blank", "noopener,noreferrer");
}

export function openFolioDirectory(table: RicherBindingTable) {
  window.open(folioUrl(table), "_blank", "noopener,noreferrer");
}
