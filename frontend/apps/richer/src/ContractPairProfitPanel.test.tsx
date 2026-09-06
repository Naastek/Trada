import { render, screen } from '@testing-library/react';
import { expect, it } from 'vitest';
import type { Bootstrap, ContractLink } from './api';
import { ContractPairProfit } from './ContractPairProfitPanel';
it('shows an available full-cycle estimate despite missing cash timing and retains its warning', () => {
  const link = { id: 'l', dealId: 'd', purchaseContractId: 'p', saleContractId: 's' } as ContractLink;
  const boot = { executions: [], otherCosts: [], contractLinks: [link], legalContracts: [{ id: 'p', dealId: 'd', direction: 'purchase', amountItems: [] }, { id: 's', dealId: 'd', direction: 'sale', amountItems: [] }], reporting: { fullCyclePortfolio: [{ dealId: 'd', currency: 'CNY', quantityUnit: '箱', revenueAmount: '10000.00', purchaseCostAmount: '8150.00', contributionMarginAmount: '1850.00', coverage: 'partial', notes: [], warnings: ['缺少预计执行日期，无法测算现金峰值'] }] } } as unknown as Bootstrap;
  render(<ContractPairProfit boot={boot} link={link} />);
  expect(screen.getByText('1,850.00 CNY')).toBeInTheDocument();
  expect(screen.getByText('缺少预计执行日期，无法测算现金峰值')).toBeInTheDocument();
});

it('does not label a full-cycle subtotal as margin when known monetary adjustments are missing', () => {
  const link = { id: 'l', dealId: 'd', purchaseContractId: 'p', saleContractId: 's' } as ContractLink;
  const boot = { executions: [], otherCosts: [], contractLinks: [link], legalContracts: [{ id: 'p', dealId: 'd', direction: 'purchase', amountItems: [{ id: 'adjustment' }] }, { id: 's', dealId: 'd', direction: 'sale', amountItems: [] }], reporting: { fullCyclePortfolio: [{ dealId: 'd', currency: 'CNY', quantityUnit: '箱', revenueAmount: '10000.00', purchaseCostAmount: '8150.00', contributionMarginAmount: '1850.00', coverage: 'partial', notes: [], warnings: [] }] } } as unknown as Bootstrap;
  render(<ContractPairProfit boot={boot} link={link} />);
  expect(screen.getByText('待纳入合同金额事项')).toBeInTheDocument();
  expect(screen.queryByText('1,850.00 CNY')).not.toBeInTheDocument();
});
