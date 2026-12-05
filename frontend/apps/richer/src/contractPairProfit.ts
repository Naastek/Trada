import { contributionCents, contributionMoney } from './contributionModel';
import type { Bootstrap, ContractLink, Currency, Execution } from './api';

// Sum immutable money evidence in whole cents, without rounding missing/invalid inputs.
function cents(value: unknown): bigint | null {
  if (typeof value !== 'string' || !/^-?\d+(\.\d{1,2})?$/.test(value)) return null;
  return contributionCents(value);
}
const decimal = contributionMoney;
function sum(values: unknown[]): string | null {
  const amounts = values.map(cents);
  return amounts.some(value => value === null) ? null : decimal(amounts.reduce<bigint>((total, value) => total + value!, 0n));
}
function frozenCurrency(boot: Bootstrap, execution: Execution, direction: 'purchase' | 'sale'): Currency | null {
  const contract = boot.legalContracts.find(row => row.id === execution[`${direction}ContractId`] && row.dealId === execution.dealId);
  if (!contract) return null;
  const intervalId = execution[`${direction}PriceIntervalId`];
  if (intervalId) return contract.executionBases.find(row => row.id === execution[`${direction}ExecutionBasisId`])?.priceIntervals.find(row => row.id === intervalId)?.currency ?? null;
  return contract.revisions.find(row => row.id === execution[`${direction}ContractRevisionId`])?.currency ?? null;
}
export type PairProfitRow = {
  currency: Currency; executionCount: number; revenue: string | null; purchase: string | null;
  freight: string | null; direct: string | null; snapshotMargin: string | null; otherCosts: string | null;
  margin: string | null; warning: string | null;
  foreignCosts: Array<{ currency: Currency; amount: string; count: number }>;
};
export function contractPairProfit(boot: Bootstrap, link: ContractLink) {
  const executions = boot.executions.filter(row => row.dealId === link.dealId && row.purchaseContractId === link.purchaseContractId && row.saleContractId === link.saleContractId);
  const executionIds = new Set(executions.map(row => row.id));
  const buckets = new Map<Currency, Execution[]>();
  let unresolvedCount = 0;
  for (const execution of executions) {
    const purchase = frozenCurrency(boot, execution, 'purchase');
    const sale = frozenCurrency(boot, execution, 'sale');
    if (!purchase || !sale || purchase !== sale) { unresolvedCount += 1; continue; }
    buckets.set(sale, [...(buckets.get(sale) ?? []), execution]);
  }
  const companyCosts = boot.otherCosts.filter(row => !row.borneBy || row.borneBy === 'company');
  const costs = companyCosts.filter(row =>
    (row.allocationScope ?? 'contract_only') === 'contract_only'
    && row.contractLinkId === link.id
    && row.dealId === link.dealId
    && row.purchaseContractId === link.purchaseContractId
    && row.saleContractId === link.saleContractId,
  );
  const orderAllocatedForExecs = companyCosts.filter(row =>
    row.allocationScope === 'order_allocated'
    && (row.orderAllocations ?? []).some(a => Boolean(a.legacyExecutionId && executionIds.has(a.legacyExecutionId))),
  );
  const hasAdjustments = boot.legalContracts.filter(row => row.dealId === link.dealId && (row.id === link.purchaseContractId || row.id === link.saleContractId)).some(row => (row.amountItems ?? []).length > 0);
  const rows: PairProfitRow[] = [...buckets].map(([currency, records]) => {
    const bucketExecIds = new Set(records.map(r => r.id));
    const snapshots = records.map(row => row.profitSnapshot);
    const revenue = sum(snapshots.map(row => row?.revenueAmount));
    const purchase = sum(snapshots.map(row => row?.purchaseCostAmount));
    const freight = sum(snapshots.map(row => row?.freightCostAmount));
    const direct = sum(snapshots.map(row => row?.allocatedDirectCostAmount));
    const snapshotMargin = sum(snapshots.map(row => row?.contributionMarginAmount));
    const otherCosts = sum(costs.filter(row => row.currency === currency).map(row => row.effectiveAmount));

    // Foreign-currency costs strictly isolated side-by-side (never FX-guessed into same-currency margin)
    const foreignByCurrency = new Map<Currency, { cents: bigint; count: number }>();
    for (const row of costs) {
      if (row.currency === currency) continue;
      const c = cents(row.effectiveAmount);
      if (c === null || c === 0n) continue;
      const prev = foreignByCurrency.get(row.currency);
      foreignByCurrency.set(row.currency, { cents: (prev?.cents ?? 0n) + c, count: (prev?.count ?? 0) + 1 });
    }
    for (const row of orderAllocatedForExecs) {
      if (row.currency === currency) continue;
      const matched = (row.orderAllocations ?? []).filter(a => Boolean(a.legacyExecutionId && bucketExecIds.has(a.legacyExecutionId)));
      let sub = 0n;
      let valid = matched.length > 0;
      for (const a of matched) {
        const c = cents(a.allocatedAmount);
        if (c === null) { valid = false; break; }
        sub += c;
      }
      if (valid && sub !== 0n) {
        const prev = foreignByCurrency.get(row.currency);
        foreignByCurrency.set(row.currency, { cents: (prev?.cents ?? 0n) + sub, count: (prev?.count ?? 0) + 1 });
      }
    }
    const foreignCosts = [...foreignByCurrency.entries()]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([fc, info]) => ({ currency: fc, amount: decimal(info.cents), count: info.count }));

    const consistent = snapshots.every(row => {
      if (!row) return false;
      const values = [row.revenueAmount, row.purchaseCostAmount, row.freightCostAmount, row.allocatedDirectCostAmount, row.contributionMarginAmount].map(cents);
      return values.every(value => value !== null) && values[0]! - values[1]! - values[2]! - values[3]! === values[4]!;
    });
    const mixedTax = new Set(snapshots.map(row => row?.taxBasis)).size !== 1 || !snapshots[0]?.taxBasis;
    const warning = hasAdjustments ? '合同另有折让、赔偿等金额事项，尚未合并到本组，经营毛利待核对。' : unresolvedCount ? '部分订单缺少冻结币种依据或采销币种不同，暂不汇总关系毛利。' : mixedTax ? '订单税口径不一致或缺失，暂不汇总关系毛利。' : !consistent || otherCosts === null ? '金额证据不完整或不一致，暂不汇总关系毛利。' : null;
    return { currency, executionCount: records.length, revenue, purchase, freight, direct, snapshotMargin, otherCosts, foreignCosts,
      margin: warning || snapshotMargin === null || otherCosts === null ? null : decimal(cents(snapshotMargin)! - cents(otherCosts)!), warning };
  });
  const contracts = boot.legalContracts.filter(row => row.dealId === link.dealId);
  const dealLinks = boot.contractLinks.filter(row => row.dealId === link.dealId);
  // A deal projection is also a pair projection only if the entire deal is precisely this pair.
  const solePair = contracts.length === 2 && contracts.some(row => row.id === link.purchaseContractId && row.direction === 'purchase') && contracts.some(row => row.id === link.saleContractId && row.direction === 'sale') && dealLinks.length === 1 && dealLinks[0].id === link.id;
  const fullCycle = solePair ? (boot.reporting.fullCyclePortfolio ?? []).filter(row => row.dealId === link.dealId) : [];
  const dates = executions.map(row => row.executionDate).sort();
  return { rows, executions, unresolvedCount, fullCycle, solePair, hasAdjustments, start: dates[0], end: dates.at(-1), costOnlyCurrencies: [...new Set(costs.map(row => row.currency))].filter(currency => !buckets.has(currency)) };
}
