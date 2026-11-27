import { createSessionSwrCache, type SessionSwrCache } from '../../../integrations/folioCatalog/sessionDataCache'
import type {
  AuditEvent,
  Bootstrap,
  BusinessDocument,
  BusinessPortfolio,
  Category,
  ContractLink,
  CustomerGroup,
  CustomerTitleReference,
  Execution,
  FreightOrder,
  LegalContract,
  OtherCostItem,
  OwnEntity,
  OwnerProfile,
  Party,
  Product,
  ReportingSummary,
  RicherFulfillmentOverview,
  SettlementPeriod,
  TradeDeal,
} from './api'

export const richerBootstrapCache: SessionSwrCache<Bootstrap> = createSessionSwrCache({
  key: 'richer.bootstrap.v2',
  maxBytes: 3_000_000,
})

export const richerRawBootstrapCache = createSessionSwrCache<Record<string, unknown>>({
  key: 'richer.api.bootstrap.v2',
})

export const richerProfilesCache = createSessionSwrCache<OwnerProfile[]>({
  key: 'richer.api.profiles.v2',
})

export const richerCustomerGroupsCache = createSessionSwrCache<CustomerGroup[]>({
  key: 'richer.api.customerGroups.v2',
})

export const richerBusinessPortfoliosCache = createSessionSwrCache<BusinessPortfolio[]>({
  key: 'richer.api.businessPortfolios.v2',
})

export const richerCustomerTitlesCache = createSessionSwrCache<CustomerTitleReference[]>({
  key: 'richer.api.customerTitles.v2',
})

export const richerPartiesCache = createSessionSwrCache<Party[]>({
  key: 'richer.api.parties.v2',
})

export const richerCategoriesCache = createSessionSwrCache<Category[]>({
  key: 'richer.api.categories.v2',
})

export const richerOwnEntitiesCache = createSessionSwrCache<OwnEntity[]>({
  key: 'richer.api.ownEntities.v2',
})

export const richerProductsCache = createSessionSwrCache<Product[]>({
  key: 'richer.api.products.v2',
})

export const richerDealsCache = createSessionSwrCache<TradeDeal[]>({
  key: 'richer.api.deals.v2',
})

export const richerLegalContractsCache = createSessionSwrCache<LegalContract[]>({
  key: 'richer.api.legalContracts.v2',
})

export const richerContractLinksCache = createSessionSwrCache<ContractLink[]>({
  key: 'richer.api.contractLinks.v2',
})

export const richerOtherCostsCache = createSessionSwrCache<OtherCostItem[]>({
  key: 'richer.api.otherCosts.v2',
})

export const richerExecutionsCache = createSessionSwrCache<Execution[]>({
  key: 'richer.api.executions.v2',
})

export const richerFreightOrdersCache = createSessionSwrCache<FreightOrder[]>({
  key: 'richer.api.freightOrders.v2',
})

export const richerFulfillmentOverviewCache = createSessionSwrCache<RicherFulfillmentOverview>({
  key: 'richer.api.fulfillmentOverview.v2',
})

export const richerSettlementPeriodsCache = createSessionSwrCache<SettlementPeriod[]>({
  key: 'richer.api.settlementPeriods.v2',
})

export const richerDocumentsCache = createSessionSwrCache<BusinessDocument[]>({
  key: 'richer.api.documents.v2',
})

export const richerReportingSummaryDefaultCache = createSessionSwrCache<ReportingSummary>({
  key: 'richer.api.reportingSummary.default.v2',
})

export const richerAuditCache = createSessionSwrCache<AuditEvent[]>({
  key: 'richer.api.audit.v2',
})

export function clearRicherEndpointCaches(): void {
  richerRawBootstrapCache.clear()
  richerProfilesCache.clear()
  richerCustomerGroupsCache.clear()
  richerBusinessPortfoliosCache.clear()
  richerCustomerTitlesCache.clear()
  richerPartiesCache.clear()
  richerCategoriesCache.clear()
  richerOwnEntitiesCache.clear()
  richerProductsCache.clear()
  richerDealsCache.clear()
  richerLegalContractsCache.clear()
  richerContractLinksCache.clear()
  richerOtherCostsCache.clear()
  richerExecutionsCache.clear()
  richerFreightOrdersCache.clear()
  richerFulfillmentOverviewCache.clear()
  richerSettlementPeriodsCache.clear()
  richerDocumentsCache.clear()
  richerReportingSummaryDefaultCache.clear()
  richerAuditCache.clear()
}

export function clearAllRicherCaches(): void {
  richerBootstrapCache.clear()
  clearRicherEndpointCaches()
}
