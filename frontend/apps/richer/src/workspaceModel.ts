import { richerApi,type Bootstrap,type BusinessDocument,type BusinessHealth,type Currency,type Execution,type LegalContract,type OwnEntity,type Party,type Product,type SettlementPeriod,type TradeDeal } from "./api";
import { errorMessage } from "./errorMessage";
import { notify } from "./toast";

export type View =
  | "entry"
  | "analysis"
  | "finance"
  | "business"
  | "globalLedger"
  | "fulfillmentCosting"
  | "folioGroups"
  | "folioCounterparties"
  | "folioOwnEntities"
  | "folioProducts"
  | "folioContracts"
  | "access"
  | "settings";

export const TRADE_TYPE_PRESETS = ["内贸", "进口", "出口", "转口"] as const;

export const OTHER_COST_TYPE_LABELS: Record<import("./api").OtherCostType, string> = {
  freight: "运费",
  warehousing: "仓储费",
  sample: "样品费",
  handling: "装卸费",
  customs: "报关费",
  inspection: "检验费",
  insurance: "保险费",
  commission: "佣金",
  other: "其他费用",
};

export const FOLIO_CATALOG_VIEWS = new Set<View>([
  "folioGroups",
  "folioCounterparties",
  "folioOwnEntities",
  "folioProducts",
  "folioContracts",
]);

export type BusinessLedgerView = "current" | "full_cycle";

export type BusinessMapTab = "overview" | "next" | "outcome" | "contracts" | "orders" | "settlements" | "documents";

export type GlobalLedgerTab = "contracts" | "orders" | "reconciliation";

export type ContractViewMode = "calendar" | "ledger";

export type MasterDataSection = "entities" | "customerGroups" | "parties" | "categories" | "products";

export function productDisplayName(product: Pick<Product, "name" | "specification">) {
  const specification = product.specification?.trim();
  return specification && !product.name.endsWith(` ${specification}`) ? `${product.name} ${specification}` : product.name;
}

const BUSINESS_MAP_TABS = new Set<BusinessMapTab>(["overview", "next", "outcome", "contracts", "orders", "settlements", "documents"]);

export type BusinessMapLocation = {
  customerGroupId: string;
  businessPortfolioId: string;
  dealId: string;
  tab: BusinessMapTab;
  layout?: "list" | "tree";
  highlightDealId?: string;
  highlightContractId?: string;
  fromView?: string;
};

export function readBusinessMapLocation(): BusinessMapLocation {
  const params = new URLSearchParams(window.location.search);
  const tab = params.get("tab");
  const layout = params.get("layout");
  return {
    customerGroupId: params.get("customerGroup") ?? "",
    businessPortfolioId: params.get("businessPortfolio") ?? "",
    dealId: params.get("deal") ?? "",
    tab: BUSINESS_MAP_TABS.has(tab as BusinessMapTab) ? tab as BusinessMapTab : "overview",
    layout: layout === "tree" ? "tree" : "list",
    highlightDealId: params.get("highlightDeal") ?? "",
    highlightContractId: params.get("highlightContract") ?? "",
    fromView: params.get("from") ?? "",
  };
}

export function replaceBusinessMapLocation(location: Partial<BusinessMapLocation>) {
  const params = new URLSearchParams(window.location.search);
  params.set("view", "business");
  const fields: Array<[keyof Omit<BusinessMapLocation, "tab" | "layout">, string]> = [
    ["customerGroupId", "customerGroup"],
    ["businessPortfolioId", "businessPortfolio"],
    ["dealId", "deal"],
    ["highlightDealId", "highlightDeal"],
    ["highlightContractId", "highlightContract"],
    ["fromView", "from"],
  ];
  for (const [field, queryName] of fields) {
    const value = location[field];
    if (value === undefined) continue;
    if (value) params.set(queryName, value); else params.delete(queryName);
  }
  if (location.layout) params.set("layout", location.layout);
  if (location.tab) params.set("tab", location.tab);
  const query = params.toString();
  window.history.replaceState(window.history.state, "", `${window.location.pathname}${query ? `?${query}` : ""}${window.location.hash}`);
}

export const SETTLEMENT_STATUS_LABELS: Record<SettlementPeriod["status"], string> = {
  open: "待核对",
  under_review: "核对中",
  confirmed: "已确认",
  reopened: "已重开",
};

export function hasCompleteCommercialTerms(contract: LegalContract) {
  const hasDates = Boolean((contract.executionStartDate || contract.effectiveDate) && (contract.executionEndDate || contract.expiryDate));
  if (contract.lines?.length) {
    const allLinesComplete = contract.lines.every((line) => {
      const hasPrice = line.pricingMode === "total_amount"
        ? line.totalAmount !== null
        : Boolean(line.quantity && line.quantityUnit && line.unitPrice !== null);
      const effectiveTaxBasis = line.taxBasis ?? contract.taxBasis;
      const effectiveTaxRate = line.taxRate ?? contract.taxRate;
      const effectivePriceBasis = line.priceBasis ?? contract.priceBasis;
      const effectivePaymentDays = line.paymentDays ?? contract.paymentDays;
      return Boolean(hasPrice && effectiveTaxBasis && effectiveTaxRate !== null && effectivePriceBasis && effectivePaymentDays !== null);
    });
    return Boolean(contract.currency && hasDates && allLinesComplete);
  }
  return Boolean(
    contract.currency &&
    contract.quantity &&
    contract.quantityUnit &&
    (contract.pricingMode === "unit_price" ? contract.unitPrice !== null : contract.totalAmount !== null) &&
    contract.taxBasis &&
    contract.taxRate !== null &&
    contract.priceBasis &&
    contract.paymentDays !== null &&
    hasDates,
  );
}

export function formatAmount(value?: string | null, currency: Currency | 'MIXED' | null = 'CNY') {
  if (!value || !/^-?\d+(\.\d+)?$/.test(value)) return "—";
  const negative = value.startsWith("-");
  const [whole, fraction = ""] = (negative ? value.slice(1) : value).split(".");
  const formatted =
    whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",") +
    (fraction ? `.${fraction.slice(0, 2)}` : "");
  const symbols: Record<Currency, string> = { CNY: '¥', USD: '$', HKD: 'HK$', EUR: '€' };
  const effectiveCurrency = currency ?? 'CNY';
  return `${negative ? "-" : ""}${effectiveCurrency === 'MIXED' ? '' : symbols[effectiveCurrency]}${formatted}`;
}

export function formatQuantity(value?: string, scale = 3) {
  if (!value || !/^-?\d+(\.\d+)?$/.test(value)) return "—";
  const negative = value.startsWith("-");
  const [whole, fraction = ""] = (negative ? value.slice(1) : value).split(".");
  const formatted = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
  return `${negative ? "-" : ""}${formatted}${
    scale ? `.${fraction.padEnd(scale, "0").slice(0, scale)}` : ""
  }`;
}

export function formatBusinessDate(value?: string) {
  return value && /^\d{4}-\d{2}-\d{2}/.test(value)
    ? value.slice(0, 10)
    : value || "—";
}

export function formatPercent(value?: string | null) {
  if (!value || !/^-?\d+(\.\d+)?$/.test(value)) return "—";
  return `${Number(value).toLocaleString("zh-CN", {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })}%`;
}

export function labelOfParty(parties: Party[], id: string | null | undefined) {
  if (!id) return "未填写";
  return parties.find((row) => row.id === id)?.name ?? "—";
}

export function labelOfProduct(products: Product[], id: string) {
  const product = products.find(row => row.id === id);
  return product ? productDisplayName(product) : undefined;
}

export function labelOfOwnEntity(entities: OwnEntity[], id: string | null | undefined) {
  if (!id) return "未填写";
  const row = entities.find((entity) => entity.id === id);
  return row ? (row.shortName || row.name) : "未填写";
}

export function contractDirectionLabel(contract: Pick<LegalContract, "direction" | "folioContractKind">) {
  if (contract.direction === "purchase") return "采购合同";
  if (contract.direction === "sale") return "销售合同";
  if (contract.folioContractKind === "transport") return "运输合同";
  if (contract.folioContractKind === "tripartite") return "三方协议";
  return "其他协议";
}

export function contractDocumentNatureLabel(contract: Pick<LegalContract, "documentNature" | "contractStructure">) {
  if (contract.documentNature === "framework" || (!contract.documentNature && contract.contractStructure === "framework")) return "框架合同";
  if (contract.documentNature === "addendum") return "补充协议";
  if (contract.documentNature === "quotation") return "报价单";
  if (contract.documentNature === "other") return "其他";
  return "正式合同";
}

export function dealProjectName(row: TradeDeal) {
  return row.name?.trim() || row.businessPortfolioName?.trim() || row.productName?.trim() || row.code;
}

export function labelOfDeal(deals: TradeDeal[], id: string) {
  const row = deals.find((deal) => deal.id === id);
  return row ? dealDisplayName(row) : "—";
}

function controlledRecordNumber(id: string, peerIds: string[]) {
  const compact = id.replaceAll("-", "").toUpperCase();
  const prefix = compact.slice(0, 4);
  for (let suffixLength = 2; suffixLength <= compact.length; suffixLength += 1) {
    const candidate = `${prefix}-${compact.slice(-suffixLength)}`;
    const conflicts = peerIds.some((peerId) => peerId !== id && `${peerId.replaceAll("-", "").toUpperCase().slice(0, 4)}-${peerId.replaceAll("-", "").toUpperCase().slice(-suffixLength)}` === candidate);
    if (!conflicts) return candidate;
  }
  return compact;
}

function executionPrimaryLabel(row: Execution, deals: TradeDeal[]) {
  if (row.reference.trim()) return row.reference.trim();
  const businessCode = deals.find((deal) => deal.id === row.dealId)?.code;
  return ["未填写订单参考号", formatBusinessDate(row.executionDate), formatQuantity(row.quantity), businessCode ? `业务 ${businessCode}` : null]
    .filter((value): value is string => Boolean(value))
    .join("，");
}

export function labelOfExecution(executions: Execution[], id: string, deals: TradeDeal[] = []) {
  const row = executions.find((execution) => execution.id === id);
  if (!row) return "订单已不可见";
  const primary = executionPrimaryLabel(row, deals);
  const peers = executions.filter((execution) => executionPrimaryLabel(execution, deals) === primary);
  return peers.length > 1 ? `${primary}，记录号 ${controlledRecordNumber(row.id, peers.map((execution) => execution.id))}` : primary;
}

export function labelOfSettlementPeriod(periods: SettlementPeriod[], id: string) {
  const row = periods.find((period) => period.id === id);
  return row ? `${row.periodStart} 至 ${row.periodEnd}` : "对账期已不可见";
}

export function dealDisplayName(row: TradeDeal) {
  const group = row.customerGroupName ?? row.customerName ?? "未绑定集团";
  const project = dealProjectName(row);
  if (row.name?.trim() || row.businessPortfolioName?.trim()) return `${group} · ${project}`;
  return `${group}，${row.category}，${row.productName ?? project}`;
}

export function dealBusinessPath(boot: Bootstrap, deal: TradeDeal) {
  const group = boot.customerGroups.find((item) => item.id === deal.customerGroupId)?.name ?? deal.customerGroupName ?? "未归类集团";
  const project = dealProjectName(deal);
  return `${group} / ${project}`;
}

export function dealProjectFilterOptions(boot: Bootstrap) {
  return boot.deals.map((deal) => ({
    value: deal.id,
    label: `${dealBusinessPath(boot, deal)}（${deal.code}）`,
  }));
}

export function businessPortfolioFilterOptions(boot: Bootstrap) {
  const groupsById = new Map(boot.customerGroups.map((group) => [group.id, group.name]));
  return boot.businessPortfolios.map((portfolio) => ({
    value: portfolio.id,
    label: `${groupsById.get(portfolio.customerGroupId) ?? "未归类往来集团"} / ${portfolio.name}`,
  }));
}

export function labelOfOwner(boot: Bootstrap, authUserId: string) {
  if (authUserId === boot.actor.authUserId) return boot.actor.displayName;
  return (
    boot.profiles.find((profile) => profile.authUserId === authUserId)
      ?.displayName ?? "已停用账号"
  );
}

export { errorMessage };

export async function downloadDocument(row: BusinessDocument) {
  try {
    const blob = await richerApi.downloadDocument(row.id);
    const url = URL.createObjectURL(blob);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = row.fileName;
    anchor.click();
    URL.revokeObjectURL(url);
  } catch (cause) {
    notify(errorMessage(cause), "error");
  }
}

export function businessHealthByDeal(portfolio: Array<{ dealId: string; health: BusinessHealth | null }>) {
  const severity: Record<BusinessHealth, number> = { healthy: 0, thin: 1, loss: 2 };
  const healthByDeal = new Map<string, BusinessHealth>();
  for (const item of portfolio) {
    if (!item.health) continue;
    const current = healthByDeal.get(item.dealId);
    if (!current || severity[item.health] > severity[current]) healthByDeal.set(item.dealId, item.health);
  }
  return healthByDeal;
}
