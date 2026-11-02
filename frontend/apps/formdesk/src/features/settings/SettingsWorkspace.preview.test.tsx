import { render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BootstrapPayload } from '../../../shared/types'
import { MasterDataPreferencesContext, emptyHiddenKeys } from '../../components/masterDataPreferences'
import { SettingsWorkspace } from './SettingsWorkspace'

vi.mock('../../components/FolioSourceLink', () => ({
  FolioSourceLink: () => <span>共同资料</span>,
}))

const bootstrap = {
  currentUser: {
    id: 'admin-1',
    username: 'admin',
    role: 'admin',
    name: '管理员',
    phone: '',
    createdAt: '',
    updatedAt: '',
  },
  masterData: {
    customers: [{ id: 'customer-1', name: '示例客户', shortName: '示例' }],
    serviceCompanies: [{ id: 'service-1', name: '示例主体', shortName: '主体' }],
    upstreamCompanies: [],
    products: [],
    contracts: [],
    warehouses: [],
  },
  documentDefaults: { operatorName: '', operatorPhone: '' },
  signingPresets: [],
} as BootstrapPayload

describe('SettingsWorkspace preview mode', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('keeps customer mutations visible and disabled when preference preview is read-only', async () => {
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.includes('/api/customer-assignments')) {
        return new Response(JSON.stringify({
          users: [{ id: 'user-1', name: '普通用户', username: 'user' }],
          assignments: { 'customer-1': ['user-1'] },
        }))
      }
      if (url.includes('/api/folio-catalog')) {
        return new Response(JSON.stringify({ records: [], boundRecordIds: [], bindings: [], unmappedSourceIds: ['customer-1'] }))
      }
      return new Response(JSON.stringify({ message: 'unexpected request' }), { status: 500 })
    }))

    render(
      <MasterDataPreferencesContext.Provider value={{
        hiddenKeys: emptyHiddenKeys(),
        loading: false,
        error: '',
        saving: false,
        showAll: false,
        readOnly: true,
        setShowAll: vi.fn(),
        reload: vi.fn(),
        setVisible: vi.fn(),
      }}>
        <SettingsWorkspace activePanel="customers" bootstrap={bootstrap} onBootstrapChange={vi.fn()} onToast={vi.fn()} />
      </MasterDataPreferencesContext.Provider>,
    )

    expect(screen.getByRole('button', { name: '查看往来主体资料' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '编辑往来主体自定义 示例客户' })).toBeDisabled()
    expect(await screen.findByText('未关联 Folio')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('checkbox', { name: '普通用户' })).toBeDisabled())
  })
})

it('separates known legacy groups from the counterparty-entity table', async () => {
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL) => new Response(JSON.stringify(String(input).includes('folio-catalog') ? {
    records: [{ id: 'group', kind: 'groups', code: 'FG-001', version: 1, availability: 'available', fields: { 集团名称: '旧集团', 资料状态: '使用中' } }],
    bindings: [{ sourceRecordId: 'customer-1', folioRecordId: 'group' }], boundRecordIds: ['group'],
  } : { users: [], assignments: {} }))))
  render(<SettingsWorkspace activePanel="customers" bootstrap={bootstrap} onBootstrapChange={vi.fn()} onToast={vi.fn()} />)
  const review = await screen.findByRole('region', { name: '旧集团关联待核对' })
  expect(review).toHaveTextContent('FG-001')
  expect(review).toHaveTextContent('旧集团')
  expect(within(screen.getByRole('table')).queryByText('示例客户')).not.toBeInTheDocument()
  expect(within(review).getByRole('button', { name: '核对主体' })).toBeInTheDocument()
})
