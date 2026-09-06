import { useState } from 'react'
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { DeleteResolutionProvider } from './DeleteResolution'
import { useDeleteResolution } from './deleteContext'
import { deletionPlan, type DeleteTarget } from './deletionPlan'
import { richerApi, type Bootstrap } from './api'

function fixture(): Bootstrap {
  return { actor: { role: 'admin', authUserId: 'admin' }, capabilities: { manageMasterData: true, manageBusinessPortfolios: true, createDeals: true, manageContracts: true }, customerGroups: [{ id: 'g', name: '待清理集团' }], businessPortfolios: [{ id: 'p', customerGroupId: 'g', name: '空业务组' }], parties: [{ id: 'c', customerGroupId: 'g', name: '客户主体' }], categories: [], products: [], deals: [], legalContracts: [], contractLinks: [], otherCosts: [], executions: [], freightOrders: [], settlementPeriods: [], documents: [] } as unknown as Bootstrap
}
const group: DeleteTarget = { kind: 'customerGroups', id: 'g', name: '待清理集团' }
function Trigger({ target = group }: { target?: DeleteTarget }) { const open = useDeleteResolution(); return <button onClick={() => open(target)}>开始删除</button> }
function harness(initial: Bootstrap, refresh: () => Promise<Bootstrap>) {
  function Harness() { const [boot, setBoot] = useState(initial); return <DeleteResolutionProvider boot={boot} onBeforeOpen={() => {}} onInspect={() => {}} onRefresh={async () => { const next = await refresh(); setBoot(next); return next }}><Trigger /></DeleteResolutionProvider> }
  render(<Harness />)
}
async function remove(label: string) {
  const button = screen.getByRole('button', { name: `删除当前${label}` })
  await waitFor(() => expect(button).toBeEnabled())
  fireEvent.click(button)
  fireEvent.click(within(await screen.findByRole('dialog', { name: `确认删除${label}` })).getByRole('button', { name: '确认永久删除' }))
}
afterEach(() => { cleanup(); vi.restoreAllMocks() })

describe('guided deletion', () => {
  it('deletes each child only after confirmation, refreshes, and returns to the parent', async () => {
    let data = fixture()
    data.customerTitles = [{ id: 'title', name: '旧客户抬头', customerPartyId: 'c', status: 'active' }]
    data.deals = [{ id: 'd', code: '待清理业务', businessPortfolioId: 'p', customerGroupId: 'g', status: 'active', terms: [] }] as unknown as Bootstrap['deals']
    data.legalContracts = [{ id: 'lc', dealId: 'd', contractNumber: '草稿合同', status: 'draft', productIds: [], revisions: [] }] as unknown as Bootstrap['legalContracts']
    const calls: string[] = []
    vi.spyOn(richerApi, 'deleteLegalContract').mockImplementation(async id => { calls.push(`contract:${id}`); data = { ...data, legalContracts: [] } })
    vi.spyOn(richerApi, 'deleteDeal').mockImplementation(async id => { calls.push(`deal:${id}`); data = { ...data, deals: [] } })
    vi.spyOn(richerApi, 'deleteCustomerTitle').mockImplementation(async id => { calls.push(`title:${id}`); data = { ...data, customerTitles: [] } })
    vi.spyOn(richerApi, 'deleteBusinessPortfolio').mockImplementation(async id => { calls.push(`portfolio:${id}`); data = { ...data, businessPortfolios: [] } })
    vi.spyOn(richerApi, 'deleteParty').mockImplementation(async id => { calls.push(`party:${id}`); data = { ...data, parties: [] } })
    vi.spyOn(richerApi, 'deleteCustomerGroup').mockImplementation(async id => { calls.push(`group:${id}`); data = { ...data, customerGroups: [] } })
    harness(data, async () => data)
    fireEvent.click(screen.getByRole('button', { name: '开始删除' }))
    await waitFor(() => expect(screen.queryByText('正在核对关联记录')).not.toBeInTheDocument())
    expect(screen.getByRole('button', { name: '删除当前客户集团' })).toBeDisabled()
    fireEvent.click(within(screen.getByText('业务组：空业务组').closest('li')!).getByRole('button', { name: '处理关联' }))
    expect(calls).toEqual([])
    fireEvent.click(within(screen.getByText('业务：待清理业务').closest('li')!).getByRole('button', { name: '处理关联' }))
    fireEvent.click(within(screen.getByText('合同：草稿合同').closest('li')!).getByRole('button', { name: '处理关联' }))
    await remove('合同')
    await waitFor(() => expect(screen.getByRole('button', { name: '删除当前业务' })).toBeEnabled())
    await remove('业务')
    await waitFor(() => expect(screen.getByRole('button', { name: '删除当前业务组' })).toBeEnabled())
    await remove('业务组')
    await waitFor(() => expect(screen.getByRole('button', { name: '删除当前客户集团' })).toBeDisabled())
    expect(calls).toEqual(['contract:lc', 'deal:d', 'portfolio:p'])
    fireEvent.click(within(screen.getByText('往来单位：客户主体').closest('li')!).getByRole('button', { name: '处理关联' }))
    expect(screen.getByRole('button', { name: '删除当前往来单位' })).toBeDisabled()
    fireEvent.click(within(screen.getByText('历史客户抬头：旧客户抬头').closest('li')!).getByRole('button', { name: '处理关联' }))
    await remove('历史客户抬头')
    await waitFor(() => expect(screen.getByRole('button', { name: '删除当前往来单位' })).toBeEnabled())
    await remove('往来单位')
    await waitFor(() => expect(screen.getByRole('button', { name: '删除当前客户集团' })).toBeEnabled())
    await remove('客户集团')
    expect(await screen.findByText('“待清理集团”已删除。关闭后可继续维护其他资料。')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '删除当前客户集团' })).toBeDisabled()
    expect(calls).toEqual(['contract:lc', 'deal:d', 'portfolio:p', 'title:title', 'party:c', 'group:g'])
  })

  it('retains the parent after a server-side hidden-reference conflict and requires refresh', async () => {
    const data = { ...fixture(), parties: [], businessPortfolios: [] }
    const removeGroup = vi.spyOn(richerApi, 'deleteCustomerGroup').mockRejectedValue(new Error('客户集团已有引用，不能删除'))
    harness(data, async () => data)
    fireEvent.click(screen.getByRole('button', { name: '开始删除' }))
    await remove('客户集团')
    expect(await screen.findByText(/未列出的历史引用需由管理员核查/)).toBeInTheDocument()
    expect(screen.getByRole('dialog', { name: '删除前处理' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '删除当前客户集团' })).toBeDisabled()
    expect(removeGroup).toHaveBeenCalledTimes(1)
  })

  it('fails closed when refreshing references fails', async () => {
    harness({ ...fixture(), parties: [], businessPortfolios: [] }, async () => { throw new Error('无法加载资料') })
    fireEvent.click(screen.getByRole('button', { name: '开始删除' }))
    expect(await screen.findByText('无法加载资料')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '删除当前客户集团' })).toBeDisabled()
  })

  it('supports cancel without deleting any record', async () => {
    const removeGroup = vi.spyOn(richerApi, 'deleteCustomerGroup')
    harness({ ...fixture(), parties: [], businessPortfolios: [] }, async () => ({ ...fixture(), parties: [], businessPortfolios: [] }))
    fireEvent.click(screen.getByRole('button', { name: '开始删除' }))
    await waitFor(() => expect(screen.getByRole('button', { name: '删除当前客户集团' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: '删除当前客户集团' }))
    fireEvent.click(within(await screen.findByRole('dialog', { name: '确认删除客户集团' })).getByRole('button', { name: '取消' }))
    expect(removeGroup).not.toHaveBeenCalled()
    expect(screen.getByRole('dialog', { name: '删除前处理' })).toBeInTheDocument()
  })
})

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
