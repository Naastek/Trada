import { useState } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Bootstrap, Capabilities } from '../api'
import type { MasterDataSection } from '../workspaceModel'
import { MasterDataView } from './MasterDataView'

const capabilities: Capabilities = {
  manageMasterData: false, createCustomers: false, createParties: false, createProducts: false,
  createDeals: false, assignDealOwners: false, recordExecutions: false, recordFreight: false,
  manageContracts: false, manageApiSettings: false, contractVisionInput: false,
  uploadDocuments: false, settle: false, rebuildReporting: false, viewAudit: false, globalReporting: false,
}
// All records below are synthetic; this view test does not load a database/account.
const masterData = {
  capabilities,
  ownEntities: [
    { id: 'qa-shanghai', name: '上海 QA 主体', shortName: null, taxId: null, status: 'active', createdAt: '', updatedAt: '' },
    { id: 'qa-beijing', name: '北京 QA 主体', shortName: null, taxId: null, status: 'active', createdAt: '', updatedAt: '' },
  ],
  customerGroups: [{ id: 'qa-group', name: 'QA 往来集团', status: 'active', createdAt: '', updatedAt: '' }],
  parties: [{ id: 'qa-party', name: 'QA 往来主体', taxId: null, customerGroupId: null, customerGroupName: null, roles: ['supplier'], contactName: null, contactPhone: null, status: 'active', createdAt: '', updatedAt: '' }],
  categories: [{ id: 'qa-category', name: 'QA 品类', status: 'active' }],
  products: [
    { id: 'qa-copper', code: 'QA-CU', name: 'QA 铜产品', categoryId: 'qa-category', specification: null, status: 'active', createdAt: '', updatedAt: '' },
    { id: 'qa-aluminium', code: 'QA-AL', name: 'QA 铝产品', categoryId: 'qa-category', specification: null, status: 'active', createdAt: '', updatedAt: '' },
  ],
  deals: [],
} satisfies Pick<Bootstrap, 'capabilities' | 'ownEntities' | 'customerGroups' | 'parties' | 'categories' | 'products' | 'deals'>
const boot: Bootstrap = {
  ...masterData,
  actor: { authUserId: 'qa-reader', username: 'qa-reader', displayName: 'QA 只读用户', role: 'sales', isPlatformAdmin: false },
  contractRecognition: null, currencies: ['CNY'], taxBasisRequired: true,
  profiles: [], businessPortfolios: [], businessPortfoliosSupported: true,
  legalContracts: [], contractLinks: [], otherCosts: [], executions: [],
  freightOrders: [], settlementPeriods: [], documents: [], audit: [],
  reporting: {
    scope: 'owner', currency: 'CNY', estimatedRevenueAmount: null,
    estimatedPurchaseCostAmount: null, estimatedFreightCostAmount: null,
    estimatedDirectCostAmount: null, estimatedContributionMarginAmount: null,
    estimatedContributionMarginRate: null, estimatedNetReceivablePosition: null,
    contractAmountSummary: { count: 0, currency: 'CNY', receivableAdjustmentAmount: null, payableAdjustmentAmount: null, contributionMarginImpactAmount: null, items: [] },
    executionCount: 0, generatedAt: '2026-10-22T00:00:00Z',
    portfolio: [], fullCyclePortfolio: [], marginTrend: [],
    estimatedPeakCashOccupation: {
      currency: 'CNY', timezone: 'Asia/Shanghai',
      dateConvention: 'confirmed_settlement_period_end_else_execution_date_then_payment_days_calendar_day_end_netting',
      coverage: 'complete', observationStartDate: null, observationEndDate: null,
      peakAmount: '0.00', peakDate: null, timeline: [], peakComponents: [],
      includedComponents: [], excludedComponents: [], warnings: [],
    },
  },
}
const opened = vi.fn()

function Example({ initialSection = 'products' }: { initialSection?: MasterDataSection }) {
  // Section ownership belongs to the caller; this harness preserves that
  // controlled contract without implementing App navigation or search logic.
  const [section, setSection] = useState<MasterDataSection>(initialSection)
  return <MasterDataView boot={boot} section={section} onSectionChange={setSection} onOpen={opened} onReload={async () => {}} />
}

beforeEach(() => {
  opened.mockClear()
  window.history.replaceState(null, '', '/trada/richer/?view=masterData&subview=products&masterSearch.products=%E9%93%9C&masterSearch.entities=%E4%B8%8A%E6%B5%B7&source=qa#records')
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ record: { id: 'qa-source', code: 'FOL-QA-001' }, managedFields: [] }), { headers: { 'content-type': 'application/json' } })))
})
afterEach(() => { cleanup(); vi.unstubAllGlobals() })

describe('Richer master-data search recovery', () => {
  it('persists each section search independently and restores it after switching and remounting', async () => {
    const first = render(<Example />)
    const products = screen.getByRole('searchbox', { name: '搜索产品' })
    expect(products).toHaveValue('铜')
    expect(screen.getByText('QA 铜产品')).toBeInTheDocument()
    expect(screen.queryByText('QA 铝产品')).not.toBeInTheDocument()
    fireEvent.change(products, { target: { value: '铝' } })
    await waitFor(() => expect(screen.getByText('QA 铝产品')).toBeInTheDocument())
    expect(new URLSearchParams(window.location.search).get('masterSearch.products')).toBe('铝')
    expect(new URLSearchParams(window.location.search).get('masterSearch.entities')).toBe('上海')

    fireEvent.click(screen.getByRole('tab', { name: /我方主体/ }))
    const entities = screen.getByRole('searchbox', { name: '搜索我方主体' })
    expect(entities).toHaveValue('上海')
    fireEvent.change(entities, { target: { value: '北京' } })
    await waitFor(() => expect(screen.getByText('北京 QA 主体')).toBeInTheDocument())
    expect(new URLSearchParams(window.location.search).get('masterSearch.entities')).toBe('北京')
    expect(new URLSearchParams(window.location.search).get('masterSearch.products')).toBe('铝')
    fireEvent.click(screen.getByRole('tab', { name: /产品/ }))
    expect(screen.getByRole('searchbox', { name: '搜索产品' })).toHaveValue('铝')

    first.unmount()
    render(<Example />)
    expect(screen.getByRole('searchbox', { name: '搜索产品' })).toHaveValue('铝')
    expect(new URLSearchParams(window.location.search).get('source')).toBe('qa')
    expect(window.location.hash).toBe('#records')
    await screen.findAllByRole('link', { name: 'FOL-QA-001' })
  })

  it('clears only the active section query, retaining navigation and other searches and restoring focus', async () => {
    render(<Example />)
    const search = screen.getByRole('searchbox', { name: '搜索产品' })
    const clear = screen.getByRole('button', { name: '清除搜索产品' })
    clear.focus()
    fireEvent.click(clear)
    expect(search).toHaveValue('')
    expect(search).toHaveFocus()
    expect(screen.queryByRole('button', { name: '清除搜索产品' })).not.toBeInTheDocument()
    await waitFor(() => expect(screen.getByText('QA 铝产品')).toBeInTheDocument())
    expect(screen.getByText('QA 铜产品')).toBeInTheDocument()
    const params = new URLSearchParams(window.location.search)
    expect(params.has('masterSearch.products')).toBe(false)
    expect(params.get('masterSearch.entities')).toBe('上海')
    expect(params.get('view')).toBe('masterData')
    expect(params.get('subview')).toBe('products')
    expect(params.get('source')).toBe('qa')
    expect(window.location.pathname).toBe('/trada/richer/')
    expect(window.location.hash).toBe('#records')
    expect(screen.getByRole('tab', { name: /产品/ })).toHaveAttribute('aria-selected', 'true')
    fireEvent.click(screen.getByRole('tab', { name: /我方主体/ }))
    expect(screen.getByRole('searchbox', { name: '搜索我方主体' })).toHaveValue('上海')
    await screen.findAllByRole('link', { name: 'FOL-QA-001' })
  })

  it('keeps all master-data sections free of write actions when capabilities deny writes', async () => {
    render(<Example />)
    for (const label of ['产品', '我方主体', '往来集团', '往来主体', '品类']) {
      fireEvent.click(screen.getByRole('tab', { name: new RegExp(label) }))
      expect(screen.queryByRole('button', { name: /从 Folio 选用|去 Folio 新增|新增品类|编辑业务资料|^编辑$/ })).not.toBeInTheDocument()
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
    }
    expect(screen.getByText('只读')).toBeInTheDocument()
    expect(opened).not.toHaveBeenCalled()
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.length).toBeGreaterThan(0))
    expect(vi.mocked(fetch).mock.calls.every(([, init]) => !init?.method || init.method === 'GET')).toBe(true)
  })
})
