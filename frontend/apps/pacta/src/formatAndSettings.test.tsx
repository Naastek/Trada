import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  ContractEntryPage,
  createEmptyContractForm,
  type ContractEditorBootstrap,
  type ContractEditorContract,
  type ContractEditorDraft,
} from '../../../integrations/contractEntry'
import {
  computeContractLinesTaxSummary,
  computeContractLineSubtotal,
  formatMoneyAmount,
} from '../../../integrations/contractEntry/model'
import { ContractDetailTabPanel } from './components/ContractDetailTabPanel'
import { PactaSettingsPage } from './components/PactaSettingsPage'
import { PreferencesPage } from './components/PreferencesPage'
import type { PactaCatalog, PactaUserProfile } from './types'
import {
  computeSplitFreightPreview,
  formatPactaDate,
  formatPactaDateTime,
  formatPactaMoney,
  formatQtyPair,
} from './utils/format'

function jsonResponse(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  })
}

const emptyCatalog: PactaCatalog = {
  groups: [],
  entities: [],
  serviceCompanies: [],
  customers: [],
  upstreamCompanies: [],
  products: [],
  locations: [],
  shipFromWarehouses: [],
  receivingWarehouses: [],
}

const mockBootstrap: ContractEditorBootstrap = {
  nextCode: 'FC-000099',
  nextSequence: 99,
  currencies: ['CNY', 'USD', 'HKD', 'EUR'],
  recognition: { available: false, visionReady: false, provider: 'qwen', model: null },
  permissions: { canCreate: true, canEdit: true, canUpload: true },
  groups: [],
  entities: [],
  products: [],
}

describe('Pacta formatting, precision, Asia/Shanghai timezone, and audit actor masking', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('formats multi-currency amounts with explicit ISO codes and never silently defaults missing currency to CNY', async () => {
    expect(formatPactaMoney('1234.5', 'USD')).toBe('1,234.50 USD')
    expect(formatPactaMoney('1234.5', 'CNY')).toBe('1,234.50 CNY')
    expect(formatPactaMoney('1234.5', null)).toBe('—')
    expect(formatPactaMoney('1234.5', '')).toBe('—')
    expect(formatMoneyAmount(1234.5, 'USD')).toBe('1,234.50 USD')
    expect(formatMoneyAmount(1234.5, null)).toBe('—')
    expect(formatQtyPair(1200, 19.2, '箱')).toBe('1,200 箱 / 19.2 吨')

    const missingCurrencyContract: ContractEditorContract = {
      id: 'c-missing-ccy',
      code: 'FC-000099',
      title: '外贸采购合同',
      originalContractNumber: 'PO-USD-01',
      contractKind: 'purchase',
      documentNature: 'formal',
      ownEntityIds: [],
      counterpartyEntityIds: [],
      customerGroupId: null,
      productIds: [],
      productQuotas: [],
      parentContractId: null,
      signedDate: '2026-06-10',
      effectiveDate: '2026-06-10',
      expiryDate: '2026-12-31',
      currency: null,
      totalAmount: 18800,
      commercialTermsScope: 'unified',
      taxBasis: 'tax_inclusive',
      tradeTerm: null,
      priceBasis: 'delivered',
      paymentDays: 30,
      status: 'active',
      partyRolesSummary: null,
      notes: '用于验证缺失币种不回退人民币',
      files: [],
      version: 1,
      createdAt: '2026-06-10T10:00:00Z',
      updatedAt: '2026-06-10T10:00:00Z',
    }

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.includes('/contract-editor/bootstrap')) return jsonResponse(mockBootstrap)
      if (url.includes('/contract-editor/contracts/c-missing-ccy')) {
        return jsonResponse({ contract: missingCurrencyContract })
      }
      return jsonResponse({})
    })

    render(
      <ContractDetailTabPanel
        contractId="c-missing-ccy"
        summary={null}
        onOpenDispatchBatch={() => {}}
        onLaunchOrderEntry={() => {}}
        onOpenContractTab={() => {}}
        onCancelBatch={async () => {}}
        onDataChanged={() => {}}
      />,
    )

    expect(await screen.findByText('用于验证缺失币种不回退人民币')).toBeInTheDocument()
    const totalTerm = screen.getByText('合同总额')
    const totalCell = totalTerm.parentElement?.querySelector('dd')
    expect(totalCell).toHaveTextContent('—')
    expect(totalCell?.textContent).not.toContain('CNY')
    expect(totalCell?.textContent).not.toContain('¥')
  })

  it('computes contract line subtotals, tax summaries, and split freight allocations without binary float drift', () => {
    // In IEEE-754 binary float, Math.round(1 * 1.005 * 100) / 100 === 1 instead of 1.01
    expect(
      computeContractLineSubtotal({
        pricingMode: 'unit_price',
        quantity: '1',
        unitPrice: '1.005',
        totalAmount: '',
      }),
    ).toBe(1.01)

    const taxSummary = computeContractLinesTaxSummary(
      [
        { pricingMode: 'total_amount', quantity: '', unitPrice: '', totalAmount: '0.1', taxRate: '13' },
        { pricingMode: 'total_amount', quantity: '', unitPrice: '', totalAmount: '0.2', taxRate: '13' },
      ],
      'tax_inclusive',
      false,
    )
    expect(taxSummary.total).toBe(0.3)

    // 1000.00 split between 10t business and 20t external must reconcile to exact 100000 minor units
    const split = computeSplitFreightPreview('1000', '10', '20', true)
    expect(split).not.toBeNull()
    expect(split!.extMinor).toBe(66667n)
    expect(split!.bizMinor).toBe(33333n)
    expect(split!.bizMinor + split!.extMinor).toBe(100000n)
    expect(formatPactaMoney(split!.bizMinor, 'CNY')).toBe('333.33 CNY')
    expect(formatPactaMoney(split!.extMinor, 'CNY')).toBe('666.67 CNY')
  })

  it('converts UTC timestamps to Asia/Shanghai across Preferences, ContractEntry drafts, and PactaSettings audit logs while masking raw actorAuthUserId', async () => {
    const utcCrossDay = '2026-06-10T18:30:05Z'
    expect(formatPactaDate(utcCrossDay)).toBe('2026-06-11')
    expect(formatPactaDateTime(utcCrossDay, { seconds: true })).toBe('2026-06-11 02:30:05')

    const userProfile: PactaUserProfile = {
      authUserId: 'u-known-1',
      username: 'chendiaodu',
      displayName: '陈调度',
      role: 'admin',
      customerGroupIds: [],
      phone: '',
      defaultCustomerGroupId: null,
      customerHeaderDefaults: {},
      favoriteWarehouseIds: [],
      updatedAt: utcCrossDay,
    }

    const user = userEvent.setup()

    // 1. PreferencesPage personal signature date uses Asia/Shanghai (2026-06-11 instead of UTC 2026-06-10)
    const { unmount: unmountPrefs } = render(
      <PreferencesPage
        catalog={emptyCatalog}
        preferences={userProfile}
        signatures={[
          {
            id: 'sig-1',
            name: '陈调度签名',
            isDefault: true,
            imageUrl: 'data:image/png;base64,iVBORw0KGgo=',
            updatedAt: utcCrossDay,
          },
        ]}
        onUpdated={() => {}}
      />,
    )
    await user.click(screen.getByRole('tab', { name: '个人签名' }))
    expect(await screen.findByText('更新于 2026-06-11')).toBeInTheDocument()
    unmountPrefs()

    // 2. ContractEntryPage draft modal uses Asia/Shanghai
    const drafts: ContractEditorDraft[] = [
      {
        id: 'draft-utc',
        ownerAuthUserId: 'u-known-1',
        originApp: 'pacta',
        title: '跨日草稿测试',
        contractKind: 'sale',
        status: 'editing',
        payload: createEmptyContractForm('sale') as unknown as Record<string, unknown>,
        completedContractId: null,
        version: 1,
        createdAt: utcCrossDay,
        updatedAt: utcCrossDay,
      },
    ]

    vi.spyOn(globalThis, 'fetch').mockImplementation(async (input) => {
      const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url
      if (url.includes('/contract-editor/bootstrap')) return jsonResponse(mockBootstrap)
      if (url.includes('/contract-editor/drafts')) return jsonResponse({ drafts })
      if (url.includes('/admin/users')) {
        return jsonResponse({ users: [userProfile] })
      }
      if (url.includes('/admin/sync-status')) {
        return jsonResponse({
          status: {
            totalBatches: 3,
            pactaNativeBatches: 2,
            formdeskSyncBatches: 1,
            pendingAttributionCount: 0,
            revisionAlertCount: 0,
            recentFormdeskBatches: [],
          },
          auditLogs: [
            {
              id: 'log-known',
              actorAuthUserId: 'u-known-1',
              action: 'dispatch.create',
              targetType: 'batch',
              targetId: 'batch-0001',
              detail: {},
              createdAt: utcCrossDay,
            },
            {
              id: 'log-unknown',
              actorAuthUserId: 'u-raw-uuid-9999-secret',
              action: 'sync.rematch',
              targetType: 'batch',
              targetId: 'batch-0002',
              detail: {},
              createdAt: utcCrossDay,
            },
          ],
        })
      }
      return jsonResponse({})
    })

    const { unmount: unmountEntry } = render(<ContractEntryPage apiBasePath="/trada/pacta/api" />)
    await user.click(await screen.findByRole('button', { name: /^草稿/ }))
    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByText(/2026-06-11 02:30/)).toBeInTheDocument()
    unmountEntry()

    // 3. PactaSettingsPage audit log converts UTC -> Asia/Shanghai and masks raw actorAuthUserId
    render(<PactaSettingsPage catalog={emptyCatalog} onDataChanged={() => {}} />)
    await user.click(await screen.findByRole('tab', { name: '同步与审计' }))

    const auditTable = await screen.findByRole('table', { name: '同步与审计日志' })
    expect(within(auditTable).getAllByText('2026-06-11 02:30:05')).toHaveLength(2)
    expect(within(auditTable).getByText('陈调度')).toBeInTheDocument()
    expect(within(auditTable).getByText('未知操作人')).toBeInTheDocument()
    expect(within(auditTable).queryByText('u-known-1')).toBeNull()
    expect(within(auditTable).queryByText('u-raw-uuid-9999-secret')).toBeNull()
  })
})
