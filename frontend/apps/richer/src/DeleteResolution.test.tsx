import { describe, expect, it } from 'vitest'
import { deletionPlan, type DeleteTarget } from './deletionPlan'
import { type Bootstrap } from './api'

function fixture(): Bootstrap {
  return { actor: { role: 'admin', authUserId: 'admin' }, capabilities: { manageMasterData: true, manageBusinessPortfolios: true, createDeals: true, manageContracts: true }, customerGroups: [{ id: 'g', name: '待清理集团' }], businessPortfolios: [{ id: 'p', customerGroupId: 'g', name: '空业务组' }], parties: [{ id: 'c', customerGroupId: 'g', name: '客户主体' }], categories: [], products: [], deals: [], legalContracts: [], contractLinks: [], otherCosts: [], executions: [], freightOrders: [], settlementPeriods: [], documents: [] } as unknown as Bootstrap
}
const group: DeleteTarget = { kind: 'customerGroups', id: 'g', name: '待清理集团' }
describe('deletion reference navigation', () => {
  it('includes closed children and historical contract references across master-data types', () => {
    const boot = fixture()
    boot.deals = [{ id: 'd', code: '关闭业务', businessPortfolioId: 'p', customerGroupId: 'g', status: 'closed', terms: [], productId: 'prod', category: '品类' }] as unknown as Bootstrap['deals']
    boot.categories = [{ id: 'cat', name: '品类', status: 'active' }]
    boot.products = [{ id: 'prod', name: '产品', categoryId: 'cat' }] as Bootstrap['products']
    boot.legalContracts = [{ id: 'lc', contractNumber: '历史引用合同', dealId: 'd', productIds: [], revisions: [{ customerTitleId: 'title', partyId: 'c', ownEntityId: 'own', productIds: ['prod'] }] }] as unknown as Bootstrap['legalContracts']
    for (const target of [{ kind: 'customerTitles', id: 'title' }, { kind: 'parties', id: 'c' }, { kind: 'entities', id: 'own' }, { kind: 'products', id: 'prod' }] as DeleteTarget[]) expect(deletionPlan(boot, target).references.some(r => r.target?.id === 'lc')).toBe(true)
    expect(deletionPlan(boot, { kind: 'portfolios', id: 'p', name: '' }).references.some(r => r.target?.id === 'd')).toBe(true)
    expect(deletionPlan(boot, { kind: 'categories', id: 'cat', name: '' }).references.map(r => r.target?.id)).toEqual(['prod', 'd'])
    expect(deletionPlan(boot, { kind: 'deals', id: 'd', name: '' }).reasons).toContain('业务已关闭，需保留历史，不能删除。')
  })
  it('does not enable deletion through missing permissions or retained financial evidence', () => {
    const boot = fixture()
    boot.capabilities.manageMasterData = false
    expect(deletionPlan(boot, group).hasPermission).toBe(false)
    boot.deals = [{ id: 'd', status: 'active' }] as Bootstrap['deals']
    boot.legalContracts = [{ id: 'lc', dealId: 'd', status: 'effective', legalEvents: [{ eventType: 'termination', lastExecutableDate: '2026-09-01' }], amountItems: [{ occurredOn: '2026-09-02' }] }] as Bootstrap['legalContracts']
    boot.executions = [{ id: 'e', purchaseContractId: 'lc', dealId: 'd', reference: '订单一' }] as Bootstrap['executions']
    const plan = deletionPlan(boot, { kind: 'contracts', id: 'lc', name: '' })
    expect(plan.references[0]?.name).toBe('订单一')
    expect(plan.references[0]?.target).toBeUndefined()
    expect(plan.reasons).toHaveLength(2)
  })
})
