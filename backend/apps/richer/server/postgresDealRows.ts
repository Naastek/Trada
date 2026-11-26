import type { QueryResultRow } from 'pg'
import type { Currency, FolioReferenceSnapshot, TradeDeal } from './domain.js'

export const nowIso = (value: Date | string) => (value instanceof Date ? value.toISOString() : new Date(value).toISOString())

function frozenReferenceField(references: FolioReferenceSnapshot[] | undefined, sourceTable: FolioReferenceSnapshot['sourceTable'], sourceRecordId: string | null, field: string) {
  const reference = references?.find(item => item.sourceTable === sourceTable && item.sourceRecordId === sourceRecordId)
  const productName = sourceTable === 'products' && field === 'name' && reference?.revisions?.length === 1 && reference.revisions[0]?.kind === 'products'
    ? reference.revisions[0].fields['产品全名'] : null
  if (typeof productName === 'string' && productName.trim()) return productName
  return reference ? reference.fields[field] ?? '当时名称未记录' : null
}
export type DealRow = QueryResultRow & {
  id: string
  code: string
  name?: string | null
  trade_type?: string | null
  product_id: string | null
  product_name: string | null
  category: string | null
  customer_group_id: string | null
  customer_group_name: string | null
  business_portfolio_id: string | null
  business_portfolio_name: string | null
  customer_party_id: string | null
  customer_name: string | null
  owner_auth_user_id: string
  committed_quantity: string | null
  execution_start_date: string | null
  execution_end_date: string | null
  currency: Currency | null
  status: TradeDeal['status']
  current_terms_version: number
  created_at: Date
  updated_at: Date
}
export type TermsRow = QueryResultRow & {
  id: string
  deal_id: string
  version: number
  tax_basis: 'tax_inclusive' | 'tax_exclusive'
  created_at: Date
}
export type LegRow = QueryResultRow & {
  terms_version_id: string
  direction: 'purchase' | 'sale'
  party_id: string
  unit_price: string
  tax_rate: string | null
  price_basis: 'delivered' | 'ex_works'
  payment_days: number
}
export type CostRow = QueryResultRow & {
  id: string
  terms_version_id: string
  label: string
  amount: string
}

export function mapDealRows(
  deals: DealRow[],
  terms: TermsRow[],
  legs: LegRow[],
  costs: CostRow[],
  folioReferences: Map<string, FolioReferenceSnapshot[]>,
): TradeDeal[] {
  const termsByDeal = new Map<string, TermsRow[]>()
  const legsByTerm = new Map<string, Partial<Record<LegRow['direction'], LegRow>>>()
  const costsByTerm = new Map<string, CostRow[]>()
  for (const term of terms) {
    const group = termsByDeal.get(term.deal_id) ?? []
    group.push(term)
    termsByDeal.set(term.deal_id, group)
  }
  for (const leg of legs) {
    const group = legsByTerm.get(leg.terms_version_id) ?? {}
    group[leg.direction] ??= leg
    legsByTerm.set(leg.terms_version_id, group)
  }
  for (const cost of costs) {
    const group = costsByTerm.get(cost.terms_version_id) ?? []
    group.push(cost)
    costsByTerm.set(cost.terms_version_id, group)
  }
  return deals.map(
    (deal): TradeDeal => {
      const references = folioReferences.get(deal.id)
      return ({
      id: deal.id,
      code: deal.code,
      name: deal.name ?? null,
      tradeType: deal.trade_type ?? null,
      productId: deal.product_id,
      productName: frozenReferenceField(references, 'products', deal.product_id, 'name') ?? deal.product_name,
      category: deal.category ?? '未分类',
      customerGroupId: deal.customer_group_id,
      customerGroupName: frozenReferenceField(references, 'customer_groups', deal.customer_group_id, 'name') ?? deal.customer_group_name,
      businessPortfolioId: deal.business_portfolio_id,
      businessPortfolioName: deal.business_portfolio_name,
      customerPartyId: deal.customer_party_id,
      customerName: frozenReferenceField(references, 'parties', deal.customer_party_id, 'name') ?? deal.customer_name,
      ownerAuthUserId: deal.owner_auth_user_id,
      committedQuantity: deal.committed_quantity,
      executionStartDate: deal.execution_start_date,
      executionEndDate: deal.execution_end_date,
      currency: deal.currency,
      status: deal.status,
      currentTermsVersion: deal.current_terms_version,
      ...(references?.length ? { folioReferences: references } : {}),
      createdAt: nowIso(deal.created_at),
      updatedAt: nowIso(deal.updated_at),
      terms: (termsByDeal.get(deal.id) ?? [])
        .map(term => {
          const purchase = legsByTerm.get(term.id)!.purchase!
          const sale = legsByTerm.get(term.id)!.sale!
          return {
            version: term.version,
            taxBasis: term.tax_basis,
            purchasePartyId: purchase.party_id,
            salePartyId: sale.party_id,
            purchaseUnitPrice: purchase.unit_price,
            saleUnitPrice: sale.unit_price,
            purchaseTaxRate: purchase.tax_rate,
            saleTaxRate: sale.tax_rate,
            purchasePriceBasis: purchase.price_basis,
            salePriceBasis: sale.price_basis,
            purchasePaymentDays: purchase.payment_days,
            salePaymentDays: sale.payment_days,
            directCosts: (costsByTerm.get(term.id) ?? [])
              .map(cost => ({
                id: cost.id,
                label: cost.label,
                amount: cost.amount,
                allocationPolicy: 'quantity' as const
              })),
            createdAt: nowIso(term.created_at)
          }
        })
    })
    }
  )
}
