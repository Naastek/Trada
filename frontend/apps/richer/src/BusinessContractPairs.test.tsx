import { fireEvent, render, screen, within, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { richerApi, type Bootstrap, type LegalContract } from './api';
import { notify } from './toast';
vi.mock('./toast', () => ({ notify: vi.fn() }));
import { BusinessContractPairs, groupContractPairs } from './BusinessContractPairs';
function contract(id: string, direction: 'purchase' | 'sale'): LegalContract {
  return { id, dealId: 'd', direction, contractNumber: id.toUpperCase(), productIds: [], partyId: 'party', ownEntityId: null, status: 'draft', entryStatus: 'draft', dateStatus: 'pending', executionStatus: 'no_basis', contractStructure: 'framework', quantity: null, quantityUnit: null, paymentDays: null, amountItems: [], revisions: [], executionBases: [], updatedAt: '' } as unknown as LegalContract;
}
function fixture(): Bootstrap {
  return { legalContracts: [contract('p1', 'purchase'), contract('s1', 'sale'), contract('s2', 'sale'), contract('p-unlinked', 'purchase')], contractLinks: [{ id: 'l1', dealId: 'd', purchaseContractId: 'p1', saleContractId: 's1' }, { id: 'l2', dealId: 'd', purchaseContractId: 'p1', saleContractId: 's2' }], deals: [{ id: 'd', status: 'active' }], capabilities: { manageContracts: true }, parties: [], ownEntities: [], products: [], documents: [], settlementPeriods: [], executions: [], otherCosts: [], reporting: { fullCyclePortfolio: [] } } as unknown as Bootstrap;
}
function mount(boot: Bootstrap, contracts = boot.legalContracts, canOpenActions = true) {
  const onOpen = vi.fn(); const onOpenActions = vi.fn();
  render(<BusinessContractPairs boot={boot} contracts={contracts} canOpenActions={canOpenActions} onOpen={onOpen} onOpenActions={onOpenActions} />);
  return { onOpen, onOpenActions };
}
describe('business contract pair table', () => {
  afterEach(() => vi.restoreAllMocks());
  it('keeps many-to-many relations separate and unlinked contracts last', () => {
    const boot = fixture(); mount(boot);
    expect(screen.getByRole('table', { name: 'P1与S1背靠背关系' })).toBeInTheDocument();
    expect(screen.getByRole('table', { name: 'P1与S2背靠背关系' })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: '打开合同 P1 操作' })).toHaveLength(2);
    expect(groupContractPairs(boot, boot.legalContracts).map(group => group.key)).toEqual(['link:l1', 'link:l2', 'unlinked']);
    expect(screen.getByRole('table', { name: '尚未关联的合同' })).toHaveTextContent('P-UNLINKED');
  });
  it('preserves counterpart context when only one side matches a filter', () => {
    const boot = fixture(); mount(boot, [boot.legalContracts[1]]);
    const table = screen.getByRole('table', { name: 'P1与S1背靠背关系' });
    expect(table).toHaveTextContent('P1'); expect(table).toHaveTextContent('S1');
    expect(screen.queryByRole('table', { name: 'P1与S2背靠背关系' })).not.toBeInTheDocument();
    expect(screen.getByText('关联对向合同')).toBeInTheDocument();
  });
  it('opens the existing contract workflow with keyboard and scopes cost actions to the exact pair', () => {
    const boot = fixture(); const { onOpen, onOpenActions } = mount(boot);
    fireEvent.keyDown(screen.getByRole('button', { name: '打开合同 S1 操作' }), { key: 'Enter' });
    expect(onOpenActions).toHaveBeenCalledWith(boot.legalContracts[1], expect.anything(), undefined, true);
    const section = screen.getByRole('region', { name: 'P1 S1' });
    fireEvent.click(within(section).getByRole('button', { name: '追加其他成本' }));
    expect(onOpen).toHaveBeenCalledWith({ kind: 'otherCost', contractLink: boot.contractLinks[0] });
  });
  it('renders read-only contracts and disables costs for closed businesses or restricted roles', () => {
    const boot = fixture(); boot.deals[0].status = 'closed'; mount(boot, boot.legalContracts, false);
    expect(screen.queryByRole('button', { name: /打开合同/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: '追加其他成本' })).not.toBeInTheDocument();
    expect(screen.getAllByText('录入草稿').length).toBeGreaterThan(0);
  });
  it('keeps historical cost reconciliation available when only the contract is archived', () => {
    const boot = fixture(); boot.legalContracts[0].status = 'archived';
    boot.otherCosts = [{ id: 'c', dealId: 'd', contractLinkId: 'l1', purchaseContractId: 'p1', saleContractId: 's1', label: '仓储', currency: 'CNY', costType: 'warehousing', estimatedAmount: '20', effectiveAmount: '20', status: 'estimated', entries: [], periodStart: null, periodEnd: null, expectedPaymentDate: null, notes: '', actualAmount: '0', offsetAmount: '0', varianceAmount: null, createdByAuthUserId: 'u', createdAt: '', updatedAt: '' }];
    const { onOpen } = mount(boot);
    fireEvent.click(screen.getByRole('button', { name: '登记实际并冲抵' }));
    expect(onOpen).toHaveBeenCalledWith(expect.objectContaining({ kind: 'otherCostReconcile', contractLink: boot.contractLinks[0] }));
  });
  it('shows contract monetary facts and uses execution-basis units for prices', () => {
    const boot = fixture(); const purchase = boot.legalContracts[0]; purchase.quantityUnit = '吨';
    purchase.amountItems = [{ id: 'a', occurredOn: '2026-09-06', financialEffect: 'decrease_payable', amount: '100', currency: 'CNY', status: 'confirmed', reason: '采购折让' }] as LegalContract['amountItems'];
    purchase.executionBases = [{ id: 'b', basisNumber: '报价001', sourceType: 'quotation', quantityUnit: '箱', entryStatus: 'completed', remainingQuantity: '10', priceIntervals: [{ id: 'price', startDate: '2026-09-01', endDate: '2026-09-30', pricingMode: 'unit_price', unitPrice: '12', currency: 'CNY', entryStatus: 'completed' }] }] as LegalContract['executionBases'];
    mount(boot, [boot.legalContracts[1]]);
    expect(screen.getByText(/减少应付 100\.00 CNY，已确认，采购折让/)).toBeInTheDocument();
    expect(screen.getByText(/单价 12\.00 CNY \/ 箱/)).toBeInTheDocument();
    expect(screen.queryByText(/单价 12\.00 CNY \/ 吨/)).not.toBeInTheDocument();
  });
  it('rejects malformed cross-business links and never renders their counterpart', () => {
    const boot = fixture(); boot.legalContracts[1].dealId = 'other';
    const groups = groupContractPairs(boot, [boot.legalContracts[0]]);
    expect(groups.filter(group => group.kind === 'linked').map(group => group.key)).toEqual(['link:l2']);
    boot.contractLinks = [boot.contractLinks[0]];
    mount(boot, [boot.legalContracts[0]]);
    expect(screen.queryByRole('table', { name: 'P1与S1背靠背关系' })).not.toBeInTheDocument();
    expect(screen.getByRole('table', { name: '尚未关联的合同' })).toHaveTextContent('P1');
  });
  it('downloads the selected evidence and reports download failures without opening an edit menu', async () => {
    const boot = fixture(); boot.documents = [{ id: 'doc-p', linkedType: 'legal_contract', linkedId: 'p1', fileName: '证据.pdf', documentKind: 'main_contract', isCurrent: true, version: 1 }] as Bootstrap['documents'];
    const download = vi.spyOn(richerApi, 'downloadDocument').mockRejectedValue(new Error('资料下载失败'));
    const { onOpenActions } = mount(boot, [boot.legalContracts[1]]);
    fireEvent.click(screen.getByRole('button', { name: '证据.pdf（当前）' }));
    await waitFor(() => expect(notify).toHaveBeenCalledWith('资料下载失败', 'error'));
    expect(download).toHaveBeenCalledWith('doc-p'); expect(onOpenActions).not.toHaveBeenCalled();
  });
  it('shows relation-specific orders and never repeats a sibling relation order', () => {
    const boot = fixture(); boot.executions = [{ id: 'e', dealId: 'd', purchaseContractId: 'p1', saleContractId: 's1', reference: 'ORDER-A', quantity: '1', executionDate: '2026-09-06' }] as Bootstrap['executions'];
    mount(boot);
    expect(within(screen.getByRole('region', { name: 'P1 S1' })).getByText('ORDER-A')).toBeInTheDocument();
    expect(within(screen.getByRole('region', { name: 'P1 S2' })).queryByText('ORDER-A')).not.toBeInTheDocument();
    expect(screen.getByText(/1 笔订单缺少冻结币种依据/)).toBeInTheDocument();
  });
});
