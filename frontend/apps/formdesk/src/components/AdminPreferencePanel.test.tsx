import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AdminPreferencePanel } from './AdminPreferencePanel'
import { emptyHiddenKeys } from './masterDataPreferences'

describe('administrator preference selections', () => {
  afterEach(() => vi.unstubAllGlobals())
  function fixture(fail = false) {
    const details = (id: string) => ({ hiddenKeys: { ...emptyHiddenKeys(), products: id === 'a' ? ['local:shared'] : [] }, options: {
      customers: [], serviceCompanies: [], upstreamCompanies: [], contracts: [], warehouses: [],
      products: [{ keys: ['local:shared', 'folio:sku-shared'], label: '共同产品' }, ...(id === 'a' ? [{ keys: ['local:private'], label: '甲专属产品' }] : [])],
    } })
    const fetch = vi.fn(async (url: string, init?: RequestInit) => {
      if (init?.method === 'PUT') return new Response(JSON.stringify(fail ? { message: '资料范围已变化，请刷新后重试。' } : { updatedUserIds: ['a', 'b'] }), { status: fail ? 409 : 200 })
      if (url.endsWith('/users')) return new Response(JSON.stringify({ users: [{ id: 'a', name: '甲', username: 'a' }, { id: 'b', name: '乙', username: 'b' }] }))
      return new Response(JSON.stringify(details(url.endsWith('/a') ? 'a' : 'b')))
    })
    vi.stubGlobal('fetch', fetch)
    return fetch
  }
  it('shows each user state and limits batch selection to common accessible records', async () => {
    const fetch = fixture()
    const saved = vi.fn()
    render(<AdminPreferencePanel resource="products" onSaved={saved} />)
    expect(await screen.findByRole('checkbox', { name: '甲 · 共同产品' })).not.toBeChecked()
    expect(screen.getByRole('checkbox', { name: '乙 · 共同产品' })).toBeChecked()
    await userEvent.click(screen.getByRole('button', { name: '全选用户' }))
    expect(screen.getByRole('checkbox', { name: '甲专属产品' })).toBeDisabled()
    await userEvent.click(screen.getByRole('checkbox', { name: '共同产品' }))
    await userEvent.click(screen.getByRole('button', { name: '批量显示' }))
    await waitFor(() => expect(saved).toHaveBeenCalledOnce())
    expect(fetch).toHaveBeenCalledWith('/trada/formdesk/api/master-data-preferences/batch', expect.objectContaining({
      method: 'PUT', body: JSON.stringify({ userIds: ['a', 'b'], resource: 'products', keys: ['local:shared', 'folio:sku-shared'], visible: true }),
    }))
  })
  it('preserves checked state and exposes save failure without false success', async () => {
    fixture(true)
    const saved = vi.fn()
    render(<AdminPreferencePanel resource="products" onSaved={saved} />)
    await userEvent.click(await screen.findByRole('checkbox', { name: '甲 · 共同产品' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('资料范围已变化')
    expect(screen.getByRole('checkbox', { name: '甲 · 共同产品' })).not.toBeChecked()
    expect(saved).not.toHaveBeenCalled()
  })
})
