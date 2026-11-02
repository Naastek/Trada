export type StokaFolioBindingTable = "products" | "customers" | "warehouses";

const folioKinds: Record<StokaFolioBindingTable, string> = {
  products: "products",
  customers: "groups",
  warehouses: "locations",
};

function folioOrigin() {
  return import.meta.env.DEV
    ? import.meta.env.VITE_FOLIO_WEB_ORIGIN || "http://127.0.0.1:5182"
    : window.location.origin;
}

export function folioCreateUrl(table: StokaFolioBindingTable) {
  return `${folioOrigin()}/trada/folio/?kind=${folioKinds[table]}&action=create${table === "customers" ? "&role=客户" : ""}`;
}

export function goToFolioCreate(table: StokaFolioBindingTable) {
  window.open(folioCreateUrl(table), "_blank", "noopener,noreferrer");
}
