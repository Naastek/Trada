import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { BootstrapPayload } from '../../shared/types'
import { FolioMasterDataActions } from './FolioMasterDataActions'

const bootstrap = {
  currentUser: {
    id: 'user-1',
    username: 'junyu',
    role: 'admin',
    name: '陈经理',
    phone: '',
    createdAt: '',
    updatedAt: '',
  },
  masterData: {
    customers: [{ id: 'customer-tastient', name: '塔斯汀餐饮管理有限公司', shortName: '塔斯汀' }],
    upstreamCompanies: [],
    serviceCompanies: [],
    products: [],
    contracts: [],
    warehouses: [],
  },
  documentDefaults: { operatorName: '', operatorPhone: '' },
  signingPresets: [],
} as BootstrapPayload

function json(body: unknown, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })
}

describe('FolioMasterDataActions', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('saves a new customer into Folio groups then binds FormDesk, without a parallel Feishu or Richer push', async () => {
    const onBootstrapChange = vi.fn()
    const onToast = vi.fn()
    const created = {
      id: 'folio-group-1',
      kind: 'groups',
      version: 1,
      availability: 'available',
      code: null,
      fields: { 集团名称: '合成客户集团', 往来角色: ['客户'], 资料状态: '使用中' },
    }
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      if (url.includes('/api/folio-catalog') && method === 'GET') {
        return json({ records: [], boundRecordIds: [], bindings: [] })
      }
      if (url === '/trada/folio/api/records/groups' && method === 'POST') {
        return json({ record: created }, 201)
      }
      if (url === '/trada/formdesk/api/folio-bindings/customers' && method === 'POST') {
        return json({ record: { id: 'customer-new', name: '合成客户集团', shortName: '' } }, 201)
      }
      if (url.endsWith('/api/bootstrap') && method === 'GET') {
        return json({
          ...bootstrap,
          masterData: {
            ...bootstrap.masterData,
            customers: [...bootstrap.masterData.customers, { id: 'customer-new', name: '合成客户集团', shortName: '' }],
          },
        })
      }
      return json({ message: `unhandled ${method} ${url}` }, 500)
    }))

    render(
      <FolioMasterDataActions
        bootstrap={bootstrap}
        onBootstrapChange={onBootstrapChange}
        onToast={onToast}
        resource="customers"
      />,
    )
    await userEvent.click(screen.getByRole('button', { name: '新建客户' }))
    expect(await screen.findByRole('dialog', { name: '新建客户' })).toBeInTheDocument()
    await userEvent.type(await screen.findByLabelText('集团名称'), '合成客户集团')
    await userEvent.click(screen.getByRole('button', { name: '保存' }))

    await waitFor(() => expect(onBootstrapChange).toHaveBeenCalled())
    const fetchMock = vi.mocked(fetch)
    const recordCall = fetchMock.mock.calls.find(([url, init]) => String(url) === '/trada/folio/api/records/groups' && init?.method === 'POST')
    expect(JSON.parse(String(recordCall?.[1]?.body))).toMatchObject({
      fields: { 集团名称: '合成客户集团', 往来角色: ['客户'] },
    })
    expect(fetchMock.mock.calls.some(([url, init]) => String(url) === '/trada/formdesk/api/folio-bindings/customers' && init?.method === 'POST')).toBe(true)
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/sync/run'))).toBe(false)
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/trada/richer'))).toBe(false)
    expect(onToast).toHaveBeenCalledWith('客户已保存。', 'success')
  })

  it('reports a Folio save failure and does not bind a FormDesk record', async () => {
    const onBootstrapChange = vi.fn()
    const onToast = vi.fn()
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      const method = init?.method ?? 'GET'
      if (url.includes('/api/folio-catalog') && method === 'GET') {
        return json({ records: [], boundRecordIds: [], bindings: [] })
      }
      if (url === '/trada/folio/api/records/groups' && method === 'POST') {
        return json({ message: 'Folio 暂时无法保存。' }, 503)
      }
      return json({ message: `unhandled ${method} ${url}` }, 500)
    }))

    render(
      <FolioMasterDataActions
        bootstrap={bootstrap}
        onBootstrapChange={onBootstrapChange}
        onToast={onToast}
        resource="customers"
      />,
    )
    await userEvent.click(screen.getByRole('button', { name: '新建客户' }))
    await userEvent.type(await screen.findByLabelText('集团名称'), '失败客户')
    await userEvent.click(screen.getByRole('button', { name: '保存' }))

    await waitFor(() => expect(onToast).toHaveBeenCalledWith('Folio 暂时无法保存。', 'error'))
    expect(onBootstrapChange).not.toHaveBeenCalled()
    expect(vi.mocked(fetch).mock.calls.some(([url]) => String(url).includes('/folio-bindings/'))).toBe(false)
  })
})
