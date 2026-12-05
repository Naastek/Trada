import { describe, expect, it } from 'vitest';
import type { Bootstrap, ContractLink, Execution, LegalContract } from './api';
import { contractPairProfit } from './contractPairProfit';
const link = { id: 'l1', dealId: 'd1', purchaseContractId: 'p1', saleContractId: 's1' } as ContractLink;
function contract(id: string, direction: 'purchase' | 'sale'): LegalContract {
  return { id, direction, dealId: 'd1', currency: 'USD', revisions: [{ id: `${id}-v1`, currency: 'CNY' }], executionBases: [], amountItems: [] } as unknown as LegalContract;
}
function execution(id = 'e1', overrides: Partial<Execution> = {}): Execution {
  return { id, dealId: 'd1', purchaseContractId: 'p1', saleContractId: 's1', purchaseContractRevisionId: 'p1-v1', saleContractRevisionId: 's1-v1', executionDate: '2026-09-06', profitSnapshot: { revenueAmount: '1000.10', purchaseCostAmount: '700.05', freightCostAmount: '50.01', allocatedDirectCostAmount: '10.00', contributionMarginAmount: '240.04', taxBasis: 'tax_inclusive' }, ...overrides } as Execution;
}
function fixture(): Bootstrap {
  return { legalContracts: [contract('p1', 'purchase'), contract('s1', 'sale')], contractLinks: [link], executions: [execution()], otherCosts: [{ contractLinkId: 'l1', dealId: 'd1', purchaseContractId: 'p1', saleContractId: 's1', currency: 'CNY', effectiveAmount: '20.03' }], reporting: { fullCyclePortfolio: [{ dealId: 'd1' }] } } as unknown as Bootstrap;
}
describe('paired contract profit evidence', () => {
  it('uses frozen currency, exact cents, and only costs/executions of this pair', () => {
    const boot = fixture();
    boot.executions.push(execution('e2', { saleContractId: 's2' }), execution('e3', { dealId: 'other' }));
    boot.otherCosts.push({ ...boot.otherCosts[0], contractLinkId: 'l2', effectiveAmount: '9000' });
    const result = contractPairProfit(boot, link);
    expect(result.rows).toEqual([expect.objectContaining({ currency: 'CNY', revenue: '1000.10', snapshotMargin: '240.04', otherCosts: '20.03', margin: '220.01', executionCount: 1 })]);
    expect(result.fullCycle).toHaveLength(1);
  });
  it('never reuses whole-deal forecasts when a contract serves more than one relationship', () => {
    const boot = fixture(); boot.legalContracts.push(contract('s2', 'sale'));
    boot.contractLinks.push({ ...link, id: 'l2', saleContractId: 's2' });
    expect(contractPairProfit(boot, link)).toMatchObject({ solePair: false, fullCycle: [] });
  });
  it('does not fall back to current contract currency for missing frozen evidence', () => {
    const boot = fixture(); boot.executions.push(execution('missing', { purchaseContractRevisionId: null }));
    const result = contractPairProfit(boot, link);
    expect(result.unresolvedCount).toBe(1); expect(result.rows[0].margin).toBeNull();
  });
  it('rejects cross-currency execution and keeps separate matching currency buckets', () => {
    const boot = fixture();
    boot.legalContracts[0].revisions.push({ ...boot.legalContracts[0].revisions[0], id: 'p-usd', currency: 'USD' });
    boot.legalContracts[1].revisions.push({ ...boot.legalContracts[1].revisions[0], id: 's-usd', currency: 'USD' });
    boot.executions.push(execution('usd', { purchaseContractRevisionId: 'p-usd', saleContractRevisionId: 's-usd' }));
    expect(contractPairProfit(boot, link).rows.map(row => [row.currency, row.margin])).toEqual([['CNY', '220.01'], ['USD', '240.04']]);
    boot.executions.push(execution('mixed', { purchaseContractRevisionId: 'p-usd' }));
    expect(contractPairProfit(boot, link).unresolvedCount).toBe(1);
    expect(contractPairProfit(boot, link).rows.every(row => row.margin === null)).toBe(true);
  });
  it('fails closed on missing costs, invalid money, inconsistent snapshot, or mixed tax basis', () => {
    for (const value of [undefined, '', '1.001', 'NaN']) {
      const boot = fixture(); boot.otherCosts[0].effectiveAmount = value as string;
      expect(contractPairProfit(boot, link).rows[0].margin).toBeNull();
    }
    const boot = fixture(); boot.executions[0].profitSnapshot.contributionMarginAmount = '999';
    expect(contractPairProfit(boot, link).rows[0].margin).toBeNull();
    const mixed = fixture(); const second = execution('e2'); second.profitSnapshot.taxBasis = 'tax_exclusive'; mixed.executions.push(second);
    expect(contractPairProfit(mixed, link).rows[0].margin).toBeNull();
  });
  it('keeps zero and loss values, avoids double-deducting company freight already in snapshots', () => {
    const boot = fixture(); boot.otherCosts[0].effectiveAmount = '240.04';
    expect(contractPairProfit(boot, link).rows[0].margin).toBe('0.00');
    boot.otherCosts[0].effectiveAmount = '300';
    expect(contractPairProfit(boot, link).rows[0].margin).toBe('-59.96');
  });
  it('withholds relationship margin when known contract adjustments are not incorporated', () => {
    const boot = fixture(); boot.legalContracts[0].amountItems = [{ id: 'adjustment' }] as LegalContract['amountItems'];
    const result = contractPairProfit(boot, link);
    expect(result.hasAdjustments).toBe(true); expect(result.rows[0].margin).toBeNull();
    expect(result.rows[0].snapshotMargin).toBe('240.04');
  });
  it('does not manufacture profit without executions even if there are recorded costs', () => {
    const boot = fixture(); boot.executions = [];
    expect(contractPairProfit(boot, link)).toMatchObject({ rows: [], costOnlyCurrencies: ['CNY'] });
  });
  it('excludes order_allocated and non-company expenses, and buckets foreign-currency contract_only costs separately', () => {
    const boot = fixture();
    boot.otherCosts.push(
      {
        ...boot.otherCosts[0],
        id: 'oc-order-alloc',
        allocationScope: 'order_allocated',
        borneBy: 'company',
        currency: 'CNY',
        effectiveAmount: '99.00',
      },
      {
        ...boot.otherCosts[0],
        id: 'oc-supplier',
        allocationScope: 'contract_only',
        borneBy: 'supplier',
        currency: 'CNY',
        effectiveAmount: '88.00',
      },
      {
        ...boot.otherCosts[0],
        id: 'oc-usd',
        allocationScope: 'contract_only',
        borneBy: 'company',
        currency: 'USD',
        effectiveAmount: '15.50',
      },
    );
    const result = contractPairProfit(boot, link);
    expect(result.rows).toEqual([
      expect.objectContaining({
        currency: 'CNY',
        otherCosts: '20.03',
        margin: '220.01',
        foreignCosts: [{ currency: 'USD', amount: '15.50', count: 1 }],
      }),
    ]);
  });
});
