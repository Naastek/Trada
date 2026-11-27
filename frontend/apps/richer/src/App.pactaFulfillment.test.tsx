import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { API, createRicherFixtures, setViewport } from './appTestFixtures'

type RicherFixtures = ReturnType<typeof createRicherFixtures>
let mockApi: RicherFixtures['mockApi']
let effectivePurchaseContract: RicherFixtures['effectivePurchaseContract']
let effectiveSaleContract: RicherFixtures['effectiveSaleContract']

beforeEach(() => {
  const fixtures = createRicherFixtures()
  mockApi = fixtures.mockApi
  effectivePurchaseContract = fixtures.effectivePurchaseContract
  effectiveSaleContract = fixtures.effectiveSaleContract
})

afterEach(() => {
  cleanup()
  setViewport(1024)
  window.history.replaceState({}, '', '/trada/richer/')
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

describe('Richer read-only cockpit, finance reminder settlement toggle, and Pacta deep links', () => {
  it('hides 合同录入 from sidebar, allows settling/unsettling payment reminders, and provides 去 Pacta 补全 links', async () => {
    const missingTermContract = {
      ...effectivePurchaseContract,
      id: 'lc-missing-days',
      contractNumber: 'PO-MISSING-01',
      folioContractId: 'fc-missing-01',
      paymentDays: null,
      lines: [],
    }
    const scheduledPayableContract = {
      ...effectivePurchaseContract,
      id: 'lc-pay-01',
      contractNumber: 'PO-PAY-01',
      folioContractId: 'fc-pay-01',
      paymentDays: 10,
      effectiveDate: '2026-06-01',
      executionStartDate: '2026-06-01',
      quantity: '100',
      unitPrice: '50',
      currency: 'CNY' as const,
      taxBasis: 'tax_inclusive' as const,
      lines: [],
    }

    const fetchSpy = mockApi({
      [`${API}/legal-contracts`]: { legalContracts: [scheduledPayableContract, missingTermContract, effectiveSaleContract] },
      [`POST ${API}/finance-reminders/settle`]: {
        settlement: {
          reminderKey: 'contract:lc-pay-01',
          direction: 'payable',
          settledAt: '2026-11-27T04:00:00Z',
          settledByAuthUserId: 'u-1',
          note: '',
        },
      },
      [`POST ${API}/finance-reminders/unsettle`]: {},
    })

    render(<App />)

    await screen.findByText('经营透视摘要')
    expect(screen.queryByRole('button', { name: '合同录入' })).not.toBeInTheDocument()

    // Navigate to 收付款提醒
    fireEvent.click(screen.getAllByRole('button', { name: '收付款提醒' })[0]!)
    const payableTable = await screen.findByRole('table', { name: '应付打款提醒表' })
    expect(within(payableTable).getByText('PO-PAY-01')).toBeInTheDocument()

    // Mark as paid
    fireEvent.click(within(payableTable).getByRole('button', { name: '标记已付' }))
    await waitFor(() =>
      expect(fetchSpy).toHaveBeenCalledWith(
        `${API}/finance-reminders/settle`,
        expect.objectContaining({ method: 'POST' }),
      ),
    )

    // Switch to 待补账期/日期 tab and verify 去 Pacta 补全 deep link
    fireEvent.click(screen.getByRole('tab', { name: /待补账期\/日期/ }))
    const missingTable = await screen.findByRole('table', { name: '待补账期与日期提醒表' })
    expect(within(missingTable).getByText('PO-MISSING-01')).toBeInTheDocument()
    const pactaLink = within(missingTable).getByRole('link', { name: /去 Pacta 补全/ })
    expect(pactaLink).toHaveAttribute('href', '/trada/pacta/?view=contracts&editContractId=fc-missing-01')
  })
})
