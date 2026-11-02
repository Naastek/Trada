import { render, screen, waitFor } from '@testing-library/react'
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

    expect(screen.getByRole('button', { name: '查看往来集团资料' })).toBeDisabled()
    expect(screen.getByRole('button', { name: '编辑往来集团自定义 示例客户' })).toBeDisabled()
    expect(await screen.findByText('未关联 Folio')).toBeInTheDocument()
    await waitFor(() => expect(screen.getByRole('checkbox', { name: '普通用户' })).toBeDisabled())
  })
})
