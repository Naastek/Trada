import { act, fireEvent, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'
import { useMemo, useState } from 'react'
import { DocumentPreview, type PreviewFieldValues } from './components/DocumentPreview'
import { createBlankDraftValues } from '../shared/draftModel'
import { resolveDocument } from '../shared/documentResolver'
import { applyAutomaticSigningLayers } from '../shared/signingLayers'
import { type BootstrapPayload, type SignatureLayer, type SignatureLayerState } from '../shared/types'
import { selectChoice } from './testChoice'
import { render, createBootstrap, installAppTestMocks, appStyles, sharedComponentStyles } from '../tests/fixtures/appTestFixtures'

describe('App', () => {
  let bootstrap: BootstrapPayload

  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  beforeEach(() => {
    bootstrap = createBootstrap()
    bootstrap.currentUser.customerIds = ['customer-tastient']
    installAppTestMocks(bootstrap)
  })

type PreviewLayerSelection = { side: keyof SignatureLayerState; id: string }

function createPreviewFixture(signatureLayers?: SignatureLayerState) {
  const draftValues = createBlankDraftValues(bootstrap, new Date('2026-04-29T00:00:00+08:00'))
  const resolvedSignatureLayers =
    signatureLayers ?? applyAutomaticSigningLayers(bootstrap, draftValues)

  return {
    draftValues,
    signatureLayers: resolvedSignatureLayers,
    resolved: resolveDocument(bootstrap, draftValues, resolvedSignatureLayers),
  }
}

function SigningPreviewHarness() {
  const { draftValues, signatureLayers: initialSignatureLayers } = useMemo(
    () => createPreviewFixture(),
    [],
  )
  const [signatureLayers, setSignatureLayers] = useState<SignatureLayerState>(initialSignatureLayers)
  const [selectedLayer, setSelectedLayer] = useState<PreviewLayerSelection | null>(null)
  const resolved = useMemo(
    () => resolveDocument(bootstrap, draftValues, signatureLayers),
    [draftValues, signatureLayers],
  )

  function updateSignatureLayer(
    side: keyof SignatureLayerState,
    id: string,
    patch: Partial<Pick<SignatureLayer, 'x' | 'y' | 'width' | 'height' | 'rotation'>>,
  ) {
    setSignatureLayers((current) => ({
      ...current,
      [side]: current[side].map((layer) => (layer.id === id ? { ...layer, ...patch } : layer)),
    }))
  }

  return (
    <DocumentPreview
      draft={resolved}
      editableField={null}
      fieldOptions={{}}
      fieldValues={{} as PreviewFieldValues}
      selectedSignatureLayer={selectedLayer}
      zoom="fit"
      onActivateField={() => undefined}
      onChangeField={() => undefined}
      onChangeSignatureLayer={updateSignatureLayer}
      onSelectSignatureLayer={setSelectedLayer}
    />
  )
}

  it('routes shared-data maintenance to Folio and keeps contracts local', async () => {
    const { container } = render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('button', { name: '产品' }))
    expect(screen.getByRole('link', { name: '查看产品资料' })).toHaveAttribute('href', expect.stringContaining('/trada/folio/?view=products'))
    expect(screen.queryByRole('button', { name: '新建产品' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '选用 Folio 产品' })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: '在 Folio 新建产品' })).not.toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: '产品名称' })).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: '我的常用' })).toBeInTheDocument()
    expect(screen.queryByRole('columnheader', { name: '可见用户' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /删除产品/ })).not.toBeInTheDocument()
    expect(container.querySelector('.settings-form-panel')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '合同' }))
    expect(screen.getByLabelText('合同编号')).toBeInTheDocument()
    expect(vi.mocked(fetch).mock.calls.some((call) => String(call[0]).includes('/trada/richer'))).toBe(false)
  })

  it('defaults product selection to personal favourites and can show all products', async () => {
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/api/bootstrap')) {
        return new Response(JSON.stringify({
          ...bootstrap,
          currentUser: { ...bootstrap.currentUser, favoriteProductIds: ['product-butter'] },
          masterData: {
            ...bootstrap.masterData,
            products: [
              ...bootstrap.masterData.products,
              { id: 'product-oil', officialName: '特级食用油', aliasName: '食用油', specification: '20kg/箱', unit: '箱', requiresContract: false },
            ],
          },
        }), { status: 200 })
      }
      return new Response('{}', { status: 200 })
    })
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('combobox', { name: '产品' }))
    expect(await screen.findByRole('option', { name: '起酥油（维艺起酥油）' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: '食用油（特级食用油）' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('combobox', { name: '产品' }))
    expect(screen.getByRole('button', { name: '显示全部产品' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '显示全部产品' }))
    expect(screen.getByRole('button', { name: '仅看常用产品' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('combobox', { name: '产品' }))
    expect(await screen.findByRole('option', { name: '食用油（特级食用油）' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('option', { name: '食用油（特级食用油）' }))
    await userEvent.click(screen.getByRole('button', { name: '仅看常用产品' }))
    expect(screen.getByRole('combobox', { name: '产品' })).toHaveTextContent('食用油（特级食用油）')
  })

  it('lets a user select an unbound Folio product from the document flow and binds its stable ID once', async () => {
    const folioProduct = {
      id: 'folio-product-direct',
      kind: 'products',
      version: 7,
      availability: 'available',
      fields: { 产品名称: '共同资料起酥油', 资料状态: '使用中' },
    }
    const boundProduct = {
      id: 'product-folio-direct',
      officialName: '共同资料起酥油',
      aliasName: '',
      specification: '',
      unit: '',
      requiresContract: true,
    }
    const refreshed = {
      ...bootstrap,
      masterData: { ...bootstrap.masterData, products: [...bootstrap.masterData.products, boundProduct] },
    }
    const fetchMock = vi.mocked(fetch)
    fetchMock.mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/folio-catalog?resource=products')) {
        return new Response(JSON.stringify({ records: [folioProduct], boundRecordIds: [], bindings: [] }), { status: 200 })
      }
      if (url.endsWith('/api/folio-bindings/products') && init?.method === 'POST') {
        return new Response(JSON.stringify({ record: boundProduct }), { status: 201 })
      }
      if (url.endsWith('/api/bootstrap')) {
        return new Response(JSON.stringify(refreshed), { status: 200 })
      }
      if (url.includes('/api/folio-catalog')) {
        return new Response(JSON.stringify({ records: [], boundRecordIds: [], bindings: [] }), { status: 200 })
      }
      return new Response('{}', { status: 200 })
    })

    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('combobox', { name: '产品' }))
    await userEvent.click(await screen.findByRole('option', { name: '共同资料起酥油（共同资料）' }))

    await waitFor(() => expect(screen.getByRole('combobox', { name: '产品' })).toHaveTextContent('共同资料起酥油'))
    expect(fetchMock).toHaveBeenCalledWith(
      '/trada/formdesk/api/folio-bindings/products',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({ folioRecordId: folioProduct.id, recordVersion: folioProduct.version }),
      }),
    )
  })

  it('does not load or show unbound Folio products when product write permission is absent', async () => {
    const limitedBootstrap: BootstrapPayload = {
      ...bootstrap,
      currentUser: {
        ...bootstrap.currentUser,
        modulePermissions: {
          mode: 'role-defaults-plus-overrides', role: 'admin', locked: false,
          defaultPermissionKeys: [], overrides: { allow: [], deny: [] },
          effectivePermissionKeys: ['formdesk.page.draft', 'formdesk.masterData.products.read'],
        },
      },
    }
    const folioProduct = { id: 'folio-product-read-only', kind: 'products', version: 1, availability: 'available', fields: { 产品名称: '不可接入产品', 资料状态: '使用中' } }
    const fetchMock = vi.mocked(fetch)
    fetchMock.mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)
      if (url.endsWith('/api/bootstrap')) return new Response(JSON.stringify(limitedBootstrap), { status: 200 })
      if (url.includes('/api/folio-catalog?resource=products')) return new Response(JSON.stringify({ records: [folioProduct], boundRecordIds: [], bindings: [] }), { status: 200 })
      return new Response('{}', { status: 200 })
    })

    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('combobox', { name: '产品' }))

    expect(screen.queryByRole('option', { name: '不可接入产品（共同资料）' })).not.toBeInTheDocument()
    expect(fetchMock.mock.calls.some(([input]) => String(input).includes('/api/folio-catalog?resource=products'))).toBe(false)
  })

  it('offers an unbound SKU separately from its already-bound sibling', async () => {
    const product = {
      id: 'folio-product-sku',
      kind: 'products',
      version: 2,
      availability: 'available',
      fields: { 产品名称: '共同资料起酥油', 资料状态: '使用中' },
    }
    const skuA = {
      id: 'folio-sku-a',
      kind: 'skus',
      version: 3,
      availability: 'available',
      fields: { 所属产品: [product.id], 规格名称: '16kg/箱', 资料状态: '使用中' },
    }
    const skuB = {
      id: 'folio-sku-b',
      kind: 'skus',
      version: 4,
      availability: 'available',
      fields: { 所属产品: [product.id], 规格名称: '8kg/箱', 资料状态: '使用中' },
    }
    const boundProduct = { id: 'product-folio-sku-b', officialName: '共同资料起酥油', aliasName: '', specification: '8kg/箱', unit: '', requiresContract: true }
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/folio-catalog?resource=products')) {
        return new Response(JSON.stringify({ records: [product, skuA, skuB], boundRecordIds: [skuA.id], bindings: [] }), { status: 200 })
      }
      if (url.includes('/api/folio-catalog?resource=customers')) return new Response('{}', { status: 403 })
      if (url.endsWith('/api/folio-bindings/products') && init?.method === 'POST') {
        return new Response(JSON.stringify({ record: boundProduct }), { status: 201 })
      }
      if (url.endsWith('/api/bootstrap')) {
        return new Response(JSON.stringify({ ...bootstrap, masterData: { ...bootstrap.masterData, products: [...bootstrap.masterData.products, boundProduct] } }), { status: 200 })
      }
      if (url.includes('/api/folio-catalog')) return new Response(JSON.stringify({ records: [], boundRecordIds: [], bindings: [] }), { status: 200 })
      return new Response('{}', { status: 200 })
    })

    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('combobox', { name: '产品' }))
    expect(await screen.findByRole('option', { name: '共同资料起酥油（8kg/箱，共同资料）' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: '共同资料起酥油（16kg/箱，共同资料）' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('option', { name: '共同资料起酥油（8kg/箱，共同资料）' }))

    await waitFor(() => expect(screen.getByRole('combobox', { name: '产品' })).toHaveTextContent('共同资料起酥油'))
    expect(vi.mocked(fetch)).toHaveBeenCalledWith(
      '/trada/formdesk/api/folio-bindings/products',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ folioRecordId: skuB.id, recordVersion: skuB.version }) }),
    )
  })

  it('selects a single canonical product and shows its complete name after binding', async () => {
    const product = { id: 'folio-product-8', kind: 'products', version: 3, availability: 'available', legacySkuRecordIds: ['old-sku-8'],
      fields: { 产品名称: '共同资料起酥油', 产品全名: '共同资料起酥油 8KG/箱', 规格名称: '8KG/箱' } }
    const sibling = { ...product, id: 'folio-product-16', legacySkuRecordIds: ['old-sku-16'],
      fields: { ...product.fields, 产品全名: '共同资料起酥油 16KG/箱', 规格名称: '16KG/箱' } }
    const boundProduct = { id: 'local-product-8', officialName: '共同资料起酥油', aliasName: '', specification: '8KG/箱', unit: '箱', requiresContract: true }
    let bound = false
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/folio-catalog?resource=products')) return Response.json({
        records: [product, sibling],
        boundRecordIds: bound ? [product.id] : [],
        bindings: bound ? [{ folioRecordId: product.id, sourceRecordId: boundProduct.id }] : [],
      })
      if (url.endsWith('/api/folio-bindings/products') && init?.method === 'POST') {
        bound = true
        return Response.json({ record: boundProduct }, { status: 201 })
      }
      if (url.endsWith('/api/bootstrap')) return Response.json({
        ...bootstrap,
        masterData: { ...bootstrap.masterData, products: [...bootstrap.masterData.products, ...(bound ? [boundProduct] : [])] },
      })
      if (url.includes('/api/folio-catalog')) return Response.json({ records: [], boundRecordIds: [], bindings: [] })
      return Response.json({})
    })

    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('combobox', { name: '产品' }))
    expect(await screen.findByRole('option', { name: '共同资料起酥油 16KG/箱（共同资料）' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('option', { name: '共同资料起酥油 8KG/箱（共同资料）' }))

    await waitFor(() => expect(screen.getByRole('combobox', { name: '产品' })).toHaveTextContent('共同资料起酥油 8KG/箱'))
    expect(vi.mocked(fetch)).toHaveBeenCalledWith(
      '/trada/formdesk/api/folio-bindings/products',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ folioRecordId: product.id, recordVersion: product.version }) }),
    )
  })

  it('retains a hidden SKU preference when binding creates a local product', async () => {
    const product = {
      id: 'folio-product-sku',
      kind: 'products',
      version: 2,
      availability: 'available',
      fields: { 产品名称: '共同资料起酥油', 资料状态: '使用中' },
    }
    const skuA = {
      id: 'folio-sku-a',
      kind: 'skus',
      version: 3,
      availability: 'available',
      fields: { 所属产品: [product.id], 规格名称: '16kg/箱', 资料状态: '使用中' },
    }
    const skuB = {
      id: 'folio-sku-b',
      kind: 'skus',
      version: 4,
      availability: 'available',
      fields: { 所属产品: [product.id], 规格名称: '8kg/箱', 资料状态: '使用中' },
    }
    const boundProduct = { id: 'product-folio-sku-b', officialName: '共同资料起酥油', aliasName: '', specification: '8kg/箱', unit: '', requiresContract: true }
    let newlyBound = false
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/api/master-data-preferences')) return new Response(JSON.stringify({ hiddenKeys: { customers: [], serviceCompanies: [], upstreamCompanies: [], products: ['folio:folio-sku-b'], contracts: [], warehouses: [] } }))
      if (url.includes('/api/folio-catalog?resource=products')) {
        return new Response(JSON.stringify({ records: [product, skuA, skuB], boundRecordIds: [skuA.id, ...(newlyBound ? [skuB.id] : [])], bindings: newlyBound ? [{ folioRecordId: skuB.id, sourceRecordId: boundProduct.id }] : [] }), { status: 200 })
      }
      if (url.includes('/api/folio-catalog?resource=customers')) return new Response('{}', { status: 403 })
      if (url.endsWith('/api/folio-bindings/products') && init?.method === 'POST') {
        newlyBound = true
        return new Response(JSON.stringify({ record: boundProduct }), { status: 201 })
      }
      if (url.endsWith('/api/bootstrap')) {
        return new Response(JSON.stringify({ ...bootstrap, masterData: { ...bootstrap.masterData, products: [...bootstrap.masterData.products, boundProduct] } }), { status: 200 })
      }
      if (url.includes('/api/folio-catalog')) return new Response(JSON.stringify({ records: [], boundRecordIds: [], bindings: [] }), { status: 200 })
      return new Response('{}', { status: 200 })
    })

    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('button', { name: '产品' }))
    await userEvent.click(screen.getByRole('checkbox', { name: '显示全部资料' }))
    await userEvent.click(screen.getByRole('button', { name: '制单台' }))
    await userEvent.click(screen.getByRole('combobox', { name: '产品' }))
    expect(await screen.findByRole('option', { name: '共同资料起酥油（8kg/箱，共同资料）' })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: '共同资料起酥油（16kg/箱，共同资料）' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('option', { name: '共同资料起酥油（8kg/箱，共同资料）' }))

    await waitFor(() => expect(screen.getByRole('combobox', { name: '产品' })).toHaveTextContent('共同资料起酥油'))
    expect(vi.mocked(fetch)).toHaveBeenCalledWith(
      '/trada/formdesk/api/folio-bindings/products',
      expect.objectContaining({ method: 'POST', body: JSON.stringify({ folioRecordId: skuB.id, recordVersion: skuB.version }) }),
    )
    await userEvent.click(screen.getByRole('button', { name: '产品' }))
    await userEvent.click(screen.getByRole('button', { name: '放弃并继续' }))
    await userEvent.click(screen.getByRole('button', { name: '显示偏好' }))
    expect(within(screen.getByRole('dialog', { name: '显示偏好' })).getByRole('checkbox', { name: '共同资料起酥油，8kg/箱' })).not.toBeChecked()
  })

  it('keeps a later tonnage edit when an in-flight Folio product binding completes', async () => {
    const folioProduct = {
      id: 'folio-product-deferred',
      kind: 'products',
      version: 1,
      availability: 'available',
      fields: { 产品名称: '共同资料延迟产品', 资料状态: '使用中' },
    }
    const boundProduct = { id: 'product-folio-deferred', officialName: '共同资料延迟产品', aliasName: '', specification: '', unit: '', requiresContract: true }
    let resolveBinding: ((response: Response) => void) | undefined
    const binding = new Promise<Response>((resolve) => { resolveBinding = resolve })
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)
      if (url.includes('/api/folio-catalog?resource=products')) return new Response(JSON.stringify({ records: [folioProduct], boundRecordIds: [], bindings: [] }), { status: 200 })
      if (url.endsWith('/api/folio-bindings/products') && init?.method === 'POST') return binding
      if (url.endsWith('/api/bootstrap')) return new Response(JSON.stringify({ ...bootstrap, masterData: { ...bootstrap.masterData, products: [...bootstrap.masterData.products, boundProduct] } }), { status: 200 })
      if (url.includes('/api/folio-catalog')) return new Response(JSON.stringify({ records: [], boundRecordIds: [], bindings: [] }), { status: 200 })
      return new Response('{}', { status: 200 })
    })

    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('button', { name: '多车模式' }))
    await userEvent.click(screen.getByLabelText('第1车货物1产品'))
    await userEvent.click(await screen.findByRole('option', { name: '共同资料延迟产品（共同资料）' }))
    await waitFor(() => expect(resolveBinding).toBeTypeOf('function'))
    expect(screen.getByRole('combobox', { name: '客户' })).toBeDisabled()
    fireEvent.change(screen.getByLabelText('第1车货物1提货吨数'), { target: { value: '12.5吨' } })
    await waitFor(() => expect(screen.getByLabelText('第1车货物1提货吨数')).toHaveValue('12.5吨'))

    await act(async () => { resolveBinding?.(new Response(JSON.stringify({ record: boundProduct }), { status: 201 })) })

    await waitFor(() => expect(screen.getByLabelText('第1车货物1产品')).toHaveTextContent('共同资料延迟产品'))
    expect(screen.getByLabelText('第1车货物1提货吨数')).toHaveValue('12.5吨')
  })

  it('keeps the product scope switch available in multi-vehicle mode', async () => {
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
      if (String(input).endsWith('/api/bootstrap')) {
        return new Response(JSON.stringify({
          ...bootstrap,
          currentUser: { ...bootstrap.currentUser, favoriteProductIds: ['product-butter'] },
        }), { status: 200 })
      }
      return new Response('{}', { status: 200 })
    })
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.click(screen.getByRole('button', { name: '多车模式' }))
    await userEvent.click(screen.getByRole('button', { name: '显示全部产品' }))

    expect(screen.getByRole('button', { name: '仅看常用产品' })).toBeInTheDocument()
  })

  it('lets admins adjust customer assignees directly on the customer page', async () => {
    const fetchMock = vi.mocked(fetch)
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.click(screen.getByRole('button', { name: '往来主体' }))

    const tastientRow = (await screen.findByText('塔斯汀餐饮管理有限公司')).closest('tr')
    expect(tastientRow).not.toBeNull()
    expect(within(tastientRow!).getByRole('checkbox', { name: 'Jessie' })).toBeChecked()
    expect(within(tastientRow!).getByRole('checkbox', { name: '李子钊' })).not.toBeChecked()

    await userEvent.click(within(tastientRow!).getByRole('checkbox', { name: '李子钊' }))

    expect(fetchMock).toHaveBeenCalledWith(
      '/trada/formdesk/api/customer-assignments/customer-tastient',
      expect.objectContaining({
        method: 'PUT',
        body: JSON.stringify({ userIds: ['user-jessie', 'user-lizizhao'] }),
      }),
    )
    expect(await screen.findByText('客户权限已更新。')).toBeInTheDocument()
  })

  it('keeps subject visibility administration and product favourites separate', async () => {
    const fetchMock = vi.mocked(fetch)
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('button', { name: '我方主体' }))
    const subjectRow = (await screen.findByText('吉维尼（上海）实业发展有限公司')).closest('tr')!
    expect(within(subjectRow).queryByRole('checkbox', { name: '李子钊' })).not.toBeInTheDocument()
    expect(fetchMock).not.toHaveBeenCalledWith(expect.stringContaining('/api/master-data-visibility/serviceCompanies/'), expect.objectContaining({ method: 'PUT' }))
    await userEvent.click(screen.getByRole('button', { name: '产品' }))
    const favorite = screen.getAllByRole('checkbox', { name: '设为常用产品' })[0]!
    await userEvent.click(favorite)
    expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('/api/product-preferences/'), expect.objectContaining({ method: 'PUT', body: JSON.stringify({ favorite: true }) }))
  })
  it('does not offer local deletion for Folio-managed customer records', async () => {
    const customer = bootstrap.masterData.customers.find(row => row.name === '塔斯汀餐饮管理有限公司')!
    const fetchMock = vi.mocked(fetch)
    const original = fetchMock.getMockImplementation()!
    fetchMock.mockImplementation((input, init) => String(input).includes('/api/folio-catalog?resource=customers')
      ? Promise.resolve(Response.json({
        records: [{ id: 'managed-entity', kind: 'entities', code: 'FOL-E-000001', version: 1, availability: 'available', fields: { 全名: customer.name, 主体用途: ['往来主体'], 往来角色: ['客户'] } }],
        bindings: [{ sourceRecordId: customer.id, folioRecordId: 'managed-entity' }], boundRecordIds: ['managed-entity'],
      }))
      : original(input, init))
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('button', { name: '往来主体' }))
    expect(screen.queryByRole('button', { name: '删除客户 塔斯汀餐饮管理有限公司' })).not.toBeInTheDocument()
    expect(screen.getByRole('link', { name: '查看往来主体资料' })).toHaveAttribute('href', expect.stringContaining('/trada/folio/?view=entities'))
    expect(screen.queryByRole('button', { name: '选用 Folio 往来主体' })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: '在 Folio 新建客户' })).not.toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: '主体名称' })).toBeInTheDocument()
    expect(await screen.findByRole('link', { name: 'Folio' })).toHaveAttribute('href', expect.stringContaining('record=managed-entity'))
  })
  it('uses the shared confirmation Modal and preserves signing assets when deletion fails', async () => {
    const fetchMock = vi.mocked(fetch)
    const baseImplementation = fetchMock.getMockImplementation()!
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input).endsWith('/api/signing-presets/preset-stamp') && init?.method === 'DELETE') {
        return new Response(JSON.stringify({ message: '签章删除失败：素材正在使用' }), { status: 409 })
      }
      return baseImplementation(input, init)
    })

    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('button', { name: '签章' }))
    await userEvent.click(screen.getByRole('button', { name: '删除签章素材 默认图章' }))

    const dialog = await screen.findByRole('dialog', { name: '确认删除签章素材' })
    expect(window.confirm).not.toHaveBeenCalled()
    await userEvent.click(within(dialog).getByRole('button', { name: '删除' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('签章删除失败：素材正在使用')
    expect(screen.getByRole('button', { name: '删除签章素材 默认图章' })).toBeInTheDocument()
    expect(screen.queryByText('签章素材已删除。')).not.toBeInTheDocument()
  })

  it('keeps the signing form intact and reports rejected signing saves', async () => {
    const fetchMock = vi.mocked(fetch)
    const baseImplementation = fetchMock.getMockImplementation()!
    fetchMock.mockImplementation(async (input, init) => {
      if (String(input).endsWith('/api/signing-presets/preset-stamp') && init?.method === 'PUT') {
        return new Response(JSON.stringify({ message: '签章保存失败：后端拒绝' }), { status: 422 })
      }
      return baseImplementation(input, init)
    })

    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('button', { name: '签章' }))
    await userEvent.click(screen.getByRole('button', { name: '编辑签章素材 默认图章' }))
    await userEvent.clear(screen.getByLabelText('素材名称'))
    await userEvent.type(screen.getByLabelText('素材名称'), '未保存的新名称')
    await userEvent.click(screen.getByRole('button', { name: '保存签章' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('签章保存失败：后端拒绝')
    expect(screen.getByLabelText('素材名称')).toHaveValue('未保存的新名称')
    expect(screen.queryByText('签章素材已保存。')).not.toBeInTheDocument()
  })

  it('keeps dense desktop tables from squeezing phone and action columns', async () => {
    const { container } = render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.click(screen.getByRole('button', { name: '仓库' }))

    const warehouseTable = container.querySelector('.settings-data-table--warehouses')
    expect(warehouseTable).toBeInTheDocument()
    expect(warehouseTable?.querySelectorAll('col')).toHaveLength(10)
    expect(screen.getByRole('columnheader', { name: '仓库名称' })).toBeInTheDocument()
    expect(screen.getByRole('columnheader', { name: '服务客户' })).toBeInTheDocument()
    expect(warehouseTable?.querySelector('.settings-data-table__col--phone')).toBeInTheDocument()
    const phoneCell = screen.getByText('19306220816').closest('td')
    expect(phoneCell).toHaveClass('data-table__cell--nowrap')
    expect(phoneCell).toHaveAttribute('data-label', '联系电话')
    expect(warehouseTable?.querySelector('.settings-data-table__col--actions')).toBeInTheDocument()
    expect(container.querySelector('td[data-label="详细地址"]')).not.toHaveClass('data-table__cell--nowrap')

    expect(warehouseTable?.parentElement).toHaveClass('table-viewport', 'settings-table-viewport')
    expect(sharedComponentStyles).toMatch(/\.table-viewport\s*\{[^}]*overflow:\s*auto/s)
    expect(sharedComponentStyles).toMatch(/\.table-viewport\s*>\s*table\s*\{[^}]*width:\s*max-content/s)
    expect(appStyles).toMatch(/\.data-table th,\s*\.data-table td\s*\{[^}]*word-break:\s*normal/s)
    expect(appStyles).not.toMatch(/\.data-table th,\s*\.data-table td\s*\{[^}]*word-break:\s*(?:break-all|break-word)/s)
    expect(appStyles).toContain('.data-table__cell--nowrap')
    expect(appStyles).toContain('word-break: keep-all')
    expect(appStyles).toContain('.settings-data-table--warehouses')
    expect(appStyles).toMatch(/\.settings-data-table--warehouses\s*\{[^}]*min-width:\s*1280px/s)

    await userEvent.click(screen.getByRole('button', { name: '账号' }))

    expect(screen.getByRole('heading', { name: '当前账号' })).toBeInTheDocument()
    expect(container.querySelector('.accounts-table')).not.toBeInTheDocument()
    expect(appStyles).toContain('.account-profile-list')
  })

  it('exports only FormDesk contracts, business settings and signing data from app settings', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.click(screen.getByRole('button', { name: '设置' }))

    expect(screen.getByRole('heading', { name: '设置' })).toBeInTheDocument()
    expect(screen.queryByText('应用设置')).not.toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '数据导出' })).toBeInTheDocument()
    expect(screen.getByText('客户配置 2')).toBeInTheDocument()
    expect(screen.getByText('签章 3')).toBeInTheDocument()

    await userEvent.click(screen.getByRole('button', { name: '导出合同、业务配置与签章' }))

    expect(URL.createObjectURL).toHaveBeenCalledWith(expect.any(Blob))
    const exported = JSON.parse(await (URL.createObjectURL as ReturnType<typeof vi.fn>).mock.calls[0][0].text())
    expect(exported).toMatchObject({
      formdeskData: {
        contracts: expect.any(Array),
        customerSettings: expect.any(Array),
        productSettings: expect.any(Array),
        warehouseSettings: expect.any(Array),
      },
      signingPresets: expect.any(Array),
      exportedBy: { signatureImage: expect.any(String) },
    })
    expect(exported).not.toHaveProperty('masterData')
    expect(JSON.stringify(exported)).not.toContain('serviceCompanies')
    expect(JSON.stringify(exported)).not.toContain('upstreamCompanies')
    expect(screen.getByText('数据已导出。')).toBeInTheDocument()

    expect(screen.queryByRole('group', { name: '主题' })).not.toBeInTheDocument()
    expect(screen.queryByText('主题会按当前账号保存。')).not.toBeInTheDocument()
    expect(appStyles).not.toContain('data-theme')
  })

  it('adds signature and stamp layers from presets to the document preview', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('button', { name: '签章设置' }))

    expect(screen.getByRole('dialog', { name: '签章设置' })).toBeInTheDocument()
    expect(screen.getAllByRole('img', { name: '吉维尼业务章' })).toHaveLength(2)

    await userEvent.click(screen.getByRole('button', { name: '加入图章' }))

    expect(screen.getAllByText('吉维尼业务章，提货单')).toHaveLength(2)
    expect(screen.getAllByRole('img', { name: '吉维尼业务章' })).toHaveLength(3)

    selectChoice(screen.getByLabelText('目标单据'), 'delivery')
    await userEvent.click(screen.getByRole('button', { name: '加入签名' }))

    expect(screen.getByText('默认签名，送货单')).toBeInTheDocument()
    expect(screen.getAllByRole('img', { name: '默认签名' }).length).toBeGreaterThan(0)
  })

  it('edits signing preset defaults on a blank shared document preview', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.click(screen.getByRole('button', { name: '签章' }))
    await userEvent.click(screen.getByRole('button', { name: '编辑签章素材 默认图章' }))

    expect(screen.getByRole('heading', { name: '签章' })).toBeInTheDocument()
    expect(screen.getByLabelText('素材名称')).toHaveValue('默认图章')
    expect(screen.getByText('提货委托书（汽车自提）')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '调整提货单签章图层 默认图章' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '调整送货单签章图层 默认图章' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('combobox', { name: '选择预览单据' }))
    await userEvent.click(screen.getByRole('option', { name: /^送货单$/ }))
    expect(screen.getByRole('button', { name: '调整送货单签章图层 默认图章' })).toBeInTheDocument()
    expect(screen.getByLabelText('提货单宽度')).toHaveValue(252)
    expect(screen.getByLabelText('提货单角度')).toHaveValue(-6)

    await userEvent.clear(screen.getByLabelText('素材名称'))
    await userEvent.type(screen.getByLabelText('素材名称'), '默认图章新版')
    await userEvent.clear(screen.getByLabelText('提货单宽度'))
    await userEvent.type(screen.getByLabelText('提货单宽度'), '280')
    await userEvent.click(screen.getByRole('button', { name: '保存签章' }))

    expect(fetch).toHaveBeenCalledWith(
      '/trada/formdesk/api/signing-presets/preset-stamp',
      expect.objectContaining({
        method: 'PUT',
        body: expect.stringContaining('"name":"默认图章新版"'),
      }),
    )
    expect(fetch).toHaveBeenCalledWith(
      '/trada/formdesk/api/signing-presets/preset-stamp',
      expect.objectContaining({
        body: expect.stringContaining('"width":280'),
      }),
    )
  })

  it('uses a vertical signing preset list and keeps preview actions visible', async () => {
    const { container } = render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.click(screen.getByRole('button', { name: '签章' }))

    expect(screen.getByRole('list', { name: '签章素材列表' })).toBeInTheDocument()
    expect(screen.queryByLabelText('素材名称')).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '新增签章' }))
    expect(screen.getByLabelText('素材名称')).toHaveValue('')
    expect(screen.getByRole('heading', { name: '新增签章' })).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '取消新增' }))
    expect(screen.queryByLabelText('素材名称')).not.toBeInTheDocument()
    expect(container.querySelector('.settings-data-table')).not.toBeInTheDocument()
    expect(await screen.findByText(/归属：陈经理/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: '编辑签章素材 默认签名' }))
    expect(screen.getByLabelText('关联用户')).toHaveValue('user-1')
    expect(screen.getByLabelText('关联用户')).toBeDisabled()
    expect(screen.getByRole('button', { name: '保存签章' }).closest('.form-actions')).toHaveClass(
      'form-actions--sticky',
    )
    expect(container.querySelector('.settings-form-panel--signing')).toBeInTheDocument()
  })

  it('hides other users signature presets from non-admin signing settings', async () => {
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input)

      if (url.endsWith('/api/bootstrap')) {
        return new Response(
          JSON.stringify({
            ...bootstrap,
            currentUser: {
              id: 'user-jessie',
              username: 'jessie',
              role: 'user',
              name: 'Jessie',
              phone: '',
              signatureImage: 'data:image/png;base64,jessie-signature',
              customerIds: ['customer-tastient'],
              createdAt: '',
              updatedAt: '',
            },
            signingPresets: [
              {
                ...bootstrap.signingPresets[0],
                id: 'preset-jessie-signature',
                name: 'Jessie签名',
                userId: 'user-jessie',
              },
              {
                ...bootstrap.signingPresets[0],
                id: 'preset-lizizhao-signature',
                name: '李子钊签名',
                userId: 'user-lizizhao',
              },
              bootstrap.signingPresets[1],
            ],
          }),
          { status: 200 },
        )
      }

      return new Response('{}', { status: init?.method === 'GET' ? 403 : 200 })
    })

    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })

    await userEvent.click(screen.getByRole('button', { name: '签章' }))

    expect(screen.getByText('Jessie签名')).toBeInTheDocument()
    expect(screen.queryByText('李子钊签名')).not.toBeInTheDocument()
  })

  it('automatically applies stamp presets linked to the selected service company', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('button', { name: '签章设置' }))

    expect(screen.getByText('吉维尼业务章，提货单')).toBeInTheDocument()
    expect(screen.getByText('吉维尼业务章，送货单')).toBeInTheDocument()
    expect(screen.getAllByRole('img', { name: '吉维尼业务章' })).toHaveLength(2)
    const stampTrigger = screen.getByLabelText('图章素材')
    await waitFor(() => expect(stampTrigger).toHaveTextContent('吉维尼业务章'))
    fireEvent.click(stampTrigger)
    expect(screen.queryByRole('option', { name: '默认图章（默认）' })).not.toBeInTheDocument()
  })

  it('keeps one-time stamp choices in the workbench while subjects open in Folio', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('button', { name: '签章设置' }))
    expect(screen.getByRole('checkbox', { name: '提货单使用主体用章' })).toBeChecked()
    await userEvent.click(screen.getByRole('button', { name: '我方主体' }))
    expect(screen.getByRole('link', { name: '查看我方主体资料' })).toHaveAttribute('href', expect.stringContaining('/trada/folio/?view=entities'))
    expect(screen.queryByRole('button', { name: '新建主体' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '选用 Folio 主体' })).not.toBeInTheDocument()
    expect(screen.queryByRole('link', { name: '在 Folio 新建主体' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /编辑主体/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '用章图片上传区' })).not.toBeInTheDocument()
  })
  it('preserves one-time stamp choices when recognizing pasted text', async () => {
    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('button', { name: '签章设置' }))

    const pickupStampCheckbox = screen.getByRole('checkbox', { name: '提货单使用主体用章' })
    await userEvent.click(pickupStampCheckbox)
    await userEvent.type(screen.getByLabelText('原文识别'), '日期：7月20日')
    await userEvent.click(screen.getByRole('button', { name: '识别填入' }))

    expect(pickupStampCheckbox).not.toBeChecked()
    expect(screen.getByRole('checkbox', { name: '送货单使用主体用章' })).toBeChecked()
  })

  it('adjusts selected signing layers directly from the preview with a rotation handle', async () => {
    const originalGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect
    const originalOffsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')
    const originalOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
      configurable: true,
      get() {
        if ((this as HTMLElement).classList.contains('signature-canvas')) return 1080
        if ((this as HTMLElement).classList.contains('signature-layer')) return 252
        return 0
      },
    })
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get() {
        if ((this as HTMLElement).classList.contains('signature-canvas')) return 160
        if ((this as HTMLElement).classList.contains('signature-layer')) return 156
        return 0
      },
    })
    HTMLElement.prototype.getBoundingClientRect = function getBoundingClientRect() {
      if (this.classList.contains('signature-canvas')) {
        return { x: 0, y: 0, left: 0, top: 0, right: 1080, bottom: 160, width: 1080, height: 160, toJSON: () => ({}) }
      }
      if (this.classList.contains('signature-layer')) {
        return { x: 307, y: -21, left: 307, top: -21, right: 559, bottom: 135, width: 252, height: 156, toJSON: () => ({}) }
      }

      return originalGetBoundingClientRect.call(this)
    }

    try {
      render(<App />)
      await screen.findByRole('heading', { name: '制单台' })
      await userEvent.click(screen.getByRole('button', { name: '签章设置' }))

      await userEvent.click(screen.getByText('吉维尼业务章，提货单'))

      expect(screen.getByLabelText('角度')).toHaveValue(-6)
      expect(screen.getByRole('button', { name: '旋转提货单签章图层 吉维尼业务章' })).toBeInTheDocument()
      expect(screen.getByLabelText('纵向位置')).toHaveValue(-21)

      fireEvent.pointerDown(screen.getByRole('button', { name: '调整提货单签章图层 吉维尼业务章' }), {
        clientX: 317,
        clientY: 0,
        pointerId: 1,
      })
      fireEvent.pointerMove(window, { clientX: 317, clientY: 20, pointerId: 1 })
      fireEvent.pointerUp(window, { clientX: 317, clientY: 20, pointerId: 1 })

      expect(screen.getByLabelText('纵向位置')).toHaveValue(-1)
      expect(screen.getByRole('button', { name: '缩放提货单签章图层 吉维尼业务章 右下角' })).toBeInTheDocument()

      fireEvent.pointerDown(screen.getByRole('button', { name: '缩放提货单签章图层 吉维尼业务章 右下角' }), {
        clientX: 559,
        clientY: 135,
        pointerId: 1,
      })
      fireEvent.pointerMove(window, { clientX: 579, clientY: 145, pointerId: 1 })
      fireEvent.pointerUp(window, { clientX: 579, clientY: 145, pointerId: 1 })

      expect(screen.getByLabelText('宽度')).toHaveValue(272)
      expect(screen.getByLabelText('高度')).toHaveValue(166)
    } finally {
      HTMLElement.prototype.getBoundingClientRect = originalGetBoundingClientRect
      if (originalOffsetWidth) {
        Object.defineProperty(HTMLElement.prototype, 'offsetWidth', originalOffsetWidth)
      }
      if (originalOffsetHeight) {
        Object.defineProperty(HTMLElement.prototype, 'offsetHeight', originalOffsetHeight)
      }
    }
  })

  it('adjusts selected signing layers from the enlarged preview', async () => {
    const originalGetBoundingClientRect = HTMLElement.prototype.getBoundingClientRect
    const originalOffsetWidth = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetWidth')
    const originalOffsetHeight = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'offsetHeight')
    Object.defineProperty(HTMLElement.prototype, 'offsetWidth', {
      configurable: true,
      get() {
        if ((this as HTMLElement).classList.contains('signature-canvas')) return 1080
        if ((this as HTMLElement).classList.contains('signature-layer')) return 252
        return 0
      },
    })
    Object.defineProperty(HTMLElement.prototype, 'offsetHeight', {
      configurable: true,
      get() {
        if ((this as HTMLElement).classList.contains('signature-canvas')) return 160
        if ((this as HTMLElement).classList.contains('signature-layer')) return 156
        return 0
      },
    })
    HTMLElement.prototype.getBoundingClientRect = function getBoundingClientRect() {
      if (this.classList.contains('signature-canvas')) {
        return { x: 0, y: 0, left: 0, top: 0, right: 1080, bottom: 160, width: 1080, height: 160, toJSON: () => ({}) }
      }
      if (this.classList.contains('signature-layer')) {
        return { x: 307, y: -21, left: 307, top: -21, right: 559, bottom: 135, width: 252, height: 156, toJSON: () => ({}) }
      }

      return originalGetBoundingClientRect.call(this)
    }

    try {
      const { container } = render(<SigningPreviewHarness />)

      await userEvent.click(container.querySelector('.paper-sheet.pickup-sheet') as HTMLElement)

      const dialog = screen.getByRole('dialog', { name: '提货单放大审阅' })
      const layerSurface = within(dialog).getByRole('button', {
        name: '调整提货单签章图层 吉维尼业务章',
      })

      await userEvent.click(layerSurface)

      expect(
        within(dialog).getByRole('button', { name: '缩放提货单签章图层 吉维尼业务章 右下角' }),
      ).toBeInTheDocument()

      fireEvent.pointerDown(layerSurface, { clientX: 317, clientY: 0, pointerId: 1 })
      fireEvent.pointerMove(window, { clientX: 337, clientY: 20, pointerId: 1 })
      fireEvent.pointerUp(window, { clientX: 337, clientY: 20, pointerId: 1 })

      const resizeHandle = within(dialog).getByRole('button', {
        name: '缩放提货单签章图层 吉维尼业务章 右下角',
      })
      fireEvent.pointerDown(resizeHandle, { clientX: 559, clientY: 135, pointerId: 1 })
      fireEvent.pointerMove(window, { clientX: 579, clientY: 145, pointerId: 1 })
      fireEvent.pointerUp(window, { clientX: 579, clientY: 145, pointerId: 1 })

      const rotateHandle = within(dialog).getByRole('button', {
        name: '旋转提货单签章图层 吉维尼业务章',
      })
      fireEvent.pointerDown(rotateHandle, { clientX: 463, clientY: 82, pointerId: 1 })
      fireEvent.pointerMove(window, { clientX: 463, clientY: -18, pointerId: 1 })
      fireEvent.pointerUp(window, { clientX: 463, clientY: -18, pointerId: 1 })

      const adjustedLayer = within(dialog)
        .getByRole('button', { name: '调整提货单签章图层 吉维尼业务章' })
        .closest('.signature-layer') as HTMLElement

      expect(adjustedLayer.style.left).toBe('327px')
      expect(adjustedLayer.style.top).toBe('-1px')
      expect(adjustedLayer.style.width).toBe('272px')
      expect(adjustedLayer.style.height).toBe('166px')
      expect(adjustedLayer.style.transform).toBe('rotate(0deg)')
    } finally {
      HTMLElement.prototype.getBoundingClientRect = originalGetBoundingClientRect
      if (originalOffsetWidth) {
        Object.defineProperty(HTMLElement.prototype, 'offsetWidth', originalOffsetWidth)
      }
      if (originalOffsetHeight) {
        Object.defineProperty(HTMLElement.prototype, 'offsetHeight', originalOffsetHeight)
      }
    }
  })

  it('keeps preview signing layers above the signature grid', () => {
    const signatureLayerRule = appStyles.match(/\.signature-layer\s*\{(?<body>[\s\S]*?)\}/)?.groups?.body ?? ''
    const signatureCanvasRule = appStyles.match(/\.signature-canvas\s*\{(?<body>[\s\S]*?)\}/)?.groups?.body ?? ''
    const pickupGridRule = appStyles.match(/\.pickup-sheet__signature-grid\s*\{(?<body>[\s\S]*?)\}/)?.groups?.body ?? ''
    const deliveryGridRule = appStyles.match(/\.delivery-sheet__signature-grid\s*\{(?<body>[\s\S]*?)\}/)?.groups?.body ?? ''

    expect(signatureLayerRule).toContain('z-index: 20')
    expect(signatureCanvasRule).toContain('overflow: visible')
    expect(pickupGridRule).toContain('z-index: 1')
    expect(deliveryGridRule).toContain('z-index: 1')
  })

  it('renders stamp layers above signature layers regardless of insertion order', async () => {
    const { container } = render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('button', { name: '签章设置' }))

    await userEvent.click(screen.getByRole('button', { name: '加入图章' }))
    await userEvent.click(screen.getByRole('button', { name: '加入签名' }))

    const manualStampLayer = screen
      .getAllByRole('button', { name: '调整提货单签章图层 吉维尼业务章' })
      .at(-1)!
      .closest('.signature-layer') as HTMLElement
    const manualSignatureLayer = screen
      .getAllByRole('button', { name: '调整提货单签章图层 默认签名' })
      .at(-1)
      ?.closest('.signature-layer') as HTMLElement
    const renderedLayers = Array.from(container.querySelectorAll('.pickup-sheet .signature-layer'))

    expect(manualStampLayer.style.zIndex).toBe('30')
    expect(manualSignatureLayer.style.zIndex).toBe('20')
    expect(container.querySelectorAll('.signature-layer').length).toBeGreaterThanOrEqual(4)
    expect(renderedLayers.at(-1)?.querySelector('img')?.getAttribute('alt')).toBe('吉维尼业务章')
  })

  it('automatically applies the logged-in account signature', async () => {
    vi.mocked(fetch).mockImplementation(async (input: RequestInfo | URL) => {
      const url = String(input)

      if (url.endsWith('/api/bootstrap')) {
        return new Response(
          JSON.stringify({
            ...bootstrap,
            currentUser: {
              ...bootstrap.currentUser,
              id: 'user-jessie',
              username: 'jessie',
              role: 'user',
              name: 'Jessie',
              signatureImage: 'data:image/png;base64,jessie-signature',
              customerIds: ['customer-tastient'],
            },
            documentDefaults: {
              ...bootstrap.documentDefaults,
              operatorName: 'Jessie',
              operatorPhone: '',
            },
            signingPresets: [
              {
                ...bootstrap.signingPresets[0],
                id: 'preset-jessie-signature',
                name: 'Jessie签名',
                imageData: 'data:image/png;base64,jessie-signature',
                userId: 'user-jessie',
              },
              bootstrap.signingPresets[1],
              bootstrap.signingPresets[2],
            ],
          }),
          { status: 200 },
        )
      }

      return new Response('{}', { status: 200 })
    })

    render(<App />)
    await screen.findByRole('heading', { name: '制单台' })
    await userEvent.click(screen.getByRole('button', { name: '签章设置' }))

    expect(screen.getByText('Jessie签名，提货单')).toBeInTheDocument()
    expect(screen.getByRole('img', { name: 'Jessie签名' })).toBeInTheDocument()
  })


})
