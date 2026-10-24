import { render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { AccountsWorkspace } from '../features/accounts/AccountsWorkspace'
import { AppSettingsWorkspace } from '../features/settings/AppSettingsWorkspace'
import { emptyHiddenKeys, MasterDataPreferencesContext } from './masterDataPreferences'
import type { BootstrapPayload } from '../../shared/types'

const payload: BootstrapPayload = {
  currentUser: { id: 'target', username: 'target', name: '预览目标', role: 'user', phone: '', createdAt: '', updatedAt: '' },
  authenticatedUser: { id: 'admin', username: 'administrator', name: '真实管理员', role: 'admin', phone: '', createdAt: '', updatedAt: '' },
  masterData: { customers: [], serviceCompanies: [], upstreamCompanies: [], products: [], contracts: [], warehouses: [] },
  signingPresets: [],
  documentDefaults: { operatorName: '预览目标', operatorPhone: '' },
}
const state = { hiddenKeys: emptyHiddenKeys(), loading: false, error: '', saving: false, showAll: false, readOnly: true,
  setShowAll: vi.fn(), reload: vi.fn(), setVisible: vi.fn() }

describe('read-only user workspace', () => {
  it('shows the target account and disables signature writes', () => {
    render(<MasterDataPreferencesContext.Provider value={state}><AccountsWorkspace bootstrap={payload} onBootstrapChange={vi.fn()} onToast={vi.fn()} /></MasterDataPreferencesContext.Provider>)
    expect(screen.getByText('预览目标')).toBeInTheDocument()
    expect(screen.queryByText('真实管理员')).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '保存签名' })).toBeDisabled()
  })
  it('keeps the user export entry visible but disables exporting while previewing', () => {
    render(<MasterDataPreferencesContext.Provider value={state}><AppSettingsWorkspace bootstrap={payload} onToast={vi.fn()} /></MasterDataPreferencesContext.Provider>)
    expect(screen.getByRole('button', { name: '导出合同、业务配置与签章' })).toBeDisabled()
  })
})
