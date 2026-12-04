import type { Bootstrap } from './api'

export type DeleteKind = 'contractLinks' | 'customerTitles' | 'entities' | 'customerGroups' | 'parties' | 'categories' | 'products' | 'portfolios' | 'deals' | 'contracts'
export type DeleteTarget = { kind: DeleteKind; id: string; name: string }
export type DeleteReference = { key: string; name: string; label: string; target?: DeleteTarget; dealId?: string; tab?: 'overview' | 'contracts' | 'orders' | 'settlements' | 'documents'; documentId?: string }
export const deleteLabels: Record<DeleteKind, string> = { contractLinks: '背靠背关系', customerTitles: '历史客户抬头', entities: '我方主体', customerGroups: '往来集团', parties: '往来主体', categories: '品类', products: '产品', portfolios: '业务组', deals: '业务', contracts: '合同' }

// This is a navigation aid over the actor-scoped snapshot. DELETE remains the
// authoritative reference/permission check, including hidden and historical data.
export function deletionPlan(boot: Bootstrap, target: DeleteTarget) {
  const { kind, id } = target
  const references: DeleteReference[] = []
  const link = kind === 'contractLinks' ? boot.contractLinks.find(l => l.id === id) : undefined
  const add = (type: DeleteKind, rows: Array<{ id: string; name?: string | null; code?: string; contractNumber?: string }>) => {
    for (const row of rows) references.push({ key: `${type}:${row.id}`, label: deleteLabels[type], name: row.name ?? row.contractNumber ?? row.code ?? '未命名记录', target: { kind: type, id: row.id, name: row.name ?? row.contractNumber ?? row.code ?? '未命名记录' } })
  }
  const contracts = boot.legalContracts.filter(c => kind === 'customerTitles' ? c.customerTitleId === id || c.revisions.some(r => r.customerTitleId === id) : kind === 'deals' ? c.dealId === id : kind === 'parties' ? c.partyId === id || c.revisions.some(r => r.partyId === id) : kind === 'entities' ? c.ownEntityId === id || c.revisions.some(r => r.ownEntityId === id) : kind === 'products' ? c.productIds.includes(id) || c.revisions.some(r => r.productIds.includes(id)) : false)
  if (kind === 'customerGroups') {
    add('portfolios', boot.businessPortfolios.filter(p => p.customerGroupId === id))
    add('parties', boot.parties.filter(p => p.customerGroupId === id))
  }
  if (kind === 'parties') add('customerTitles', (boot.customerTitles ?? []).filter(t => t.customerPartyId === id))
  if (kind === 'categories') add('products', boot.products.filter(p => p.categoryId === id))
  add('deals', boot.deals.filter(d => kind === 'customerGroups' ? d.customerGroupId === id : kind === 'portfolios' ? d.businessPortfolioId === id : kind === 'products' ? d.productId === id : kind === 'categories' ? d.category === boot.categories.find(c => c.id === id)?.name : kind === 'parties' ? d.customerPartyId === id || d.terms.some(t => t.purchasePartyId === id || t.salePartyId === id) : false))
  add('contracts', contracts)
  for (const e of boot.executions.filter(e => link ? e.purchaseContractId === link.purchaseContractId && e.saleContractId === link.saleContractId : kind === 'deals' ? e.dealId === id : kind === 'contracts' ? e.purchaseContractId === id || e.saleContractId === id : false)) references.push({ key: `execution:${e.id}`, label: '订单（保留履约证据）', name: e.reference || e.executionDate, dealId: e.dealId ?? undefined, tab: 'orders' })
  for (const s of boot.settlementPeriods.filter(s => kind === 'deals' ? s.dealId === id : kind === 'contracts' ? s.contractId === id : kind === 'parties' ? s.partyId === id : false)) references.push({ key: `settlement:${s.id}`, label: '对账（保留财务证据）', name: `${s.periodStart} 至 ${s.periodEnd}`, dealId: s.dealId ?? undefined, tab: 'settlements' })
  for (const f of boot.freightOrders.filter(f => kind === 'parties' && f.carrierPartyId === id)) references.push({ key: `freight:${f.id}`, label: '运费（保留财务证据）', name: f.reference || '运费单', dealId: boot.executions.find(e => e.id === f.allocations[0]?.executionId)?.dealId ?? undefined, tab: 'orders' })
  for (const c of boot.otherCosts.filter(c => link ? c.contractLinkId === id : kind === 'deals' ? c.dealId === id : kind === 'contracts' && (c.contractId === id || c.purchaseContractId === id || c.saleContractId === id))) references.push({ key: `cost:${c.id}`, label: '其他成本（保留财务证据）', name: c.label, dealId: c.dealId ?? undefined, tab: kind === 'deals' ? 'documents' : 'contracts' })
  for (const d of boot.documents.filter(d => (kind === 'deals' && d.linkedType === 'trade_deal' || kind === 'parties' && d.linkedType === 'party') && d.linkedId === id)) references.push({ key: `document:${d.id}`, label: '资料（保留原始文件）', name: d.fileName, documentId: d.id })
  const deal = kind === 'deals' ? boot.deals.find(d => d.id === id) : undefined
  const contract = kind === 'contracts' ? boot.legalContracts.find(c => c.id === id) : undefined
  const reasons: string[] = []
  if (link && boot.deals.find(d => d.id === link.dealId)?.status !== 'active') reasons.push('所属业务已归档，不能解除背靠背关系。')
  if (deal && deal.status !== 'active') reasons.push('业务已关闭，需保留历史，不能删除。')
  if (deal?.terms.length) reasons.push('业务已有历史条款，不能通过删除清除；请改用归档业务。')
  if (contract) {
    if (boot.deals.find(d => d.id === contract.dealId)?.status !== 'active') reasons.push('所属业务已归档，合同保持只读。')
    if (!['draft', 'effective', 'archived'].includes(contract.status)) reasons.push('终止、解约或其他受保护状态的合同需保留法律历史。')
    for (const event of contract.legalEvents ?? []) reasons.push(`法律事件：${event.eventType === 'termination' ? '终止' : '解约'}，最后可执行日 ${event.lastExecutableDate}；需保留证据。`)
    for (const amount of contract.amountItems ?? []) reasons.push(`合同额外金额记录：${amount.occurredOn}；需保留财务证据。`)
  }
  const hasPermission = kind === 'portfolios' ? Boolean(boot.capabilities.manageBusinessPortfolios) : kind === 'deals' ? boot.capabilities.createDeals : kind === 'contracts' || kind === 'contractLinks' ? boot.capabilities.manageContracts : boot.capabilities.manageMasterData
  if (!hasPermission) reasons.push('当前账号没有删除此类记录的权限，请联系有权限的管理员处理。')
  return { references, reasons, hasPermission }
}
