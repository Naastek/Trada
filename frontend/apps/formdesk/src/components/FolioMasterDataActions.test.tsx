import { render, screen, waitFor, within } from '@testing-library/react'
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

  it('keeps the create entry visible but disabled for a read-only preview', async () => {
    render(
      <FolioMasterDataActions
        bootstrap={bootstrap}
        disabled
        onBootstrapChange={vi.fn()}
        onToast={vi.fn()}
        resource="customers"
      />,
    )

    const create = screen.getByRole('button', { name: '新建客户' })
    expect(create).toBeDisabled()
    await userEvent.click(create)
    expect(screen.queryByRole('dialog', { name: '新建客户' })).not.toBeInTheDocument()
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

  it('keeps customer counterpart-role checkboxes in one cluster instead of splitting them across the grid', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ records: [], boundRecordIds: [], bindings: [] })))
    render(
      <FolioMasterDataActions
        bootstrap={bootstrap}
        onBootstrapChange={vi.fn()}
        onToast={vi.fn()}
        resource="customers"
      />,
    )
    await userEvent.click(screen.getByRole('button', { name: '新建客户' }))
    const dialog = await screen.findByRole('dialog', { name: '新建客户' })
    const cluster = await within(dialog).findByRole('group', { name: '往来角色' })
    expect(cluster).toHaveClass('form-checkbox-cluster')
    expect(cluster.parentElement).toHaveClass('form-grid')
    expect(within(cluster).getByRole('checkbox', { name: '客户' })).toBeChecked()
    expect(within(cluster).getByRole('checkbox', { name: '供应商' })).not.toBeChecked()
    expect(cluster).not.toContainElement(within(dialog).getByLabelText('简称'))
    expect(within(dialog).queryByRole('checkbox', { name: '往来角色：客户' })).not.toBeInTheDocument()
  })

  it('keeps subject-purpose checkboxes clustered for 主体 and 上游 create dialogs', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ records: [], boundRecordIds: [], bindings: [] })))
    const onBootstrapChange = vi.fn()
    const onToast = vi.fn()
    const subjectView = render(
      <FolioMasterDataActions
        bootstrap={bootstrap}
        onBootstrapChange={onBootstrapChange}
        onToast={onToast}
        resource="serviceCompanies"
      />,
    )
    await userEvent.click(screen.getByRole('button', { name: '新建主体' }))
    const subjectDialog = await screen.findByRole('dialog', { name: '新建主体' })
    const subjectCluster = await within(subjectDialog).findByRole('group', { name: '主体用途' })
    expect(within(subjectCluster).getByRole('checkbox', { name: '我方主体' })).toBeChecked()
    expect(within(subjectCluster).getByRole('checkbox', { name: '往来主体' })).not.toBeChecked()
    expect(subjectCluster).not.toContainElement(within(subjectDialog).getByLabelText('简称'))
    subjectView.unmount()

    render(
      <FolioMasterDataActions
        bootstrap={bootstrap}
        onBootstrapChange={onBootstrapChange}
        onToast={onToast}
        resource="upstreamCompanies"
      />,
    )
    await userEvent.click(screen.getByRole('button', { name: '新建上游' }))
    const upstreamDialog = await screen.findByRole('dialog', { name: '新建上游' })
    const upstreamCluster = await within(upstreamDialog).findByRole('group', { name: '主体用途' })
    expect(within(upstreamCluster).getByRole('checkbox', { name: '往来主体' })).toBeChecked()
    expect(within(upstreamCluster).getByRole('checkbox', { name: '我方主体' })).not.toBeChecked()
    expect(upstreamCluster).not.toContainElement(within(upstreamDialog).getByLabelText('简称'))
  })

  it('keeps product amount and unit fields paired and does not split warehouse create fields around checkboxes', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json({ records: [], boundRecordIds: [], bindings: [] })))
    const onBootstrapChange = vi.fn()
    const onToast = vi.fn()
    const productView = render(
      <FolioMasterDataActions
        bootstrap={bootstrap}
        onBootstrapChange={onBootstrapChange}
        onToast={onToast}
        resource="products"
      />,
    )
    await userEvent.click(screen.getByRole('button', { name: '新建产品' }))
    const productDialog = await screen.findByRole('dialog', { name: '新建产品' })
    expect((await within(productDialog).findByLabelText('每包装净含量')).closest('.form-field-pair')).toHaveTextContent('计量单位')
    expect(within(productDialog).getByLabelText('每包装净重').closest('.form-field-pair')).toHaveTextContent('净重单位')
    expect(within(productDialog).queryByRole('group', { name: '往来角色' })).not.toBeInTheDocument()
    productView.unmount()

    render(
      <FolioMasterDataActions
        bootstrap={bootstrap}
        onBootstrapChange={onBootstrapChange}
        onToast={onToast}
        resource="warehouses"
      />,
    )
    await userEvent.click(screen.getByRole('button', { name: '新建仓库' }))
    const warehouseDialog = await screen.findByRole('dialog', { name: '新建仓库' })
    expect((await within(warehouseDialog).findByLabelText('联系人')).closest('.form-checkbox-cluster')).toBeNull()
    expect(within(warehouseDialog).getByLabelText('联系电话').closest('.form-checkbox-cluster')).toBeNull()
    expect(within(warehouseDialog).queryByRole('group', { name: '往来角色' })).not.toBeInTheDocument()
    expect(within(warehouseDialog).queryByRole('group', { name: '主体用途' })).not.toBeInTheDocument()
  })
})
