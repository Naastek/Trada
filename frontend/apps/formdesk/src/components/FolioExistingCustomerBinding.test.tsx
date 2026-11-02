import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FolioExistingCustomerBinding } from './FolioExistingCustomerBinding'

describe('FolioExistingCustomerBinding', () => {
  afterEach(() => vi.unstubAllGlobals())

  it('associates an explicitly selected stable Folio identity with the existing customer', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ record: { id: 'customer-legacy' } }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const onBound = vi.fn()
    const onToast = vi.fn()
    render(<FolioExistingCustomerBinding
      customer={{ id: 'customer-legacy', name: '历史客户', shortName: '历史' }}
      catalog={{
        records: [
          { id: 'group-customer', kind: 'entities', version: 7, availability: 'available', code: 'GRP-007', fields: { 主体用途: ['往来主体'], 全名: '已核对客户', 往来角色: ['客户'], 资料状态: '使用中' } },
          { id: 'group-other-customer', kind: 'entities', version: 3, availability: 'available', code: 'GRP-008', fields: { 主体用途: ['往来主体'], 全名: '其他客户', 往来角色: ['客户'], 资料状态: '使用中' } },
          { id: 'group-supplier', kind: 'entities', version: 2, availability: 'available', code: 'GRP-009', fields: { 主体用途: ['往来主体'], 全名: '供应商', 往来角色: ['供应商'], 资料状态: '使用中' } },
        ],
        boundRecordIds: [],
        bindings: [],
        pendingBindings: [{ folioRecordId: 'group-customer', sourceRecordId: 'customer-legacy' }],
        unmappedSourceIds: ['customer-legacy'],
      }}
      onBound={onBound}
      onToast={onToast}
    />)

    await userEvent.click(screen.getByRole('button', { name: '关联 Folio' }))
    expect(screen.getByText(/不会根据名称自动匹配/)).toBeInTheDocument()
    await userEvent.click(screen.getByRole('combobox', { name: 'Folio 往来主体' }))
    expect(screen.queryByRole('option', { name: /供应商/ })).not.toBeInTheDocument()
    expect(screen.queryByRole('option', { name: /其他客户/ })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('option', { name: 'GRP-007，已核对客户' }))
    await userEvent.click(screen.getByRole('button', { name: '确认关联' }))

    expect(fetchMock).toHaveBeenCalledWith('/trada/formdesk/api/folio-bindings/customers', expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ sourceRecordId: 'customer-legacy', folioRecordId: 'group-customer', recordVersion: 7 }),
    }))
    expect(onBound).toHaveBeenCalledOnce()
    expect(onToast).toHaveBeenCalledWith('客户共同资料已关联。', 'success')
  })

  it('reserves a pending Folio customer for its own FormDesk customer while leaving other records selectable', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ record: { id: 'customer' } }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const catalog = {
      records: [
        { id: 'folio-1', kind: 'entities', version: 2, availability: 'available', code: 'GRP-001', fields: { 主体用途: ['往来主体'], 全名: '共同客户一', 往来角色: ['客户'], 资料状态: '使用中' } },
        { id: 'folio-2', kind: 'entities', version: 3, availability: 'available', code: 'GRP-002', fields: { 主体用途: ['往来主体'], 全名: '共同客户二', 往来角色: ['客户'], 资料状态: '使用中' } },
      ],
      boundRecordIds: [],
      pendingBindings: [{ sourceRecordId: 'customer-a', folioRecordId: 'folio-1' }],
    }
    const onBound = vi.fn()
    const onToast = vi.fn()
    const customerB = render(<FolioExistingCustomerBinding
      customer={{ id: 'customer-b', name: '本地客户乙', shortName: '乙' }}
      catalog={catalog}
      onBound={onBound}
      onToast={onToast}
    />)

    await userEvent.click(screen.getByRole('button', { name: '关联 Folio' }))
    await userEvent.click(screen.getByRole('combobox', { name: 'Folio 往来主体' }))
    expect(screen.queryByRole('option', { name: 'GRP-001，共同客户一' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('option', { name: 'GRP-002，共同客户二' }))
    await userEvent.click(screen.getByRole('button', { name: '确认关联' }))
    expect(fetchMock).toHaveBeenNthCalledWith(1, '/trada/formdesk/api/folio-bindings/customers', expect.objectContaining({
      body: JSON.stringify({ sourceRecordId: 'customer-b', folioRecordId: 'folio-2', recordVersion: 3 }),
    }))
    customerB.unmount()

    render(<FolioExistingCustomerBinding
      customer={{ id: 'customer-a', name: '本地客户甲', shortName: '甲' }}
      catalog={catalog}
      onBound={onBound}
      onToast={onToast}
    />)
    await userEvent.click(screen.getByRole('button', { name: '关联 Folio' }))
    await userEvent.click(screen.getByRole('combobox', { name: 'Folio 往来主体' }))
    expect(screen.queryByRole('option', { name: 'GRP-002，共同客户二' })).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('option', { name: 'GRP-001，共同客户一' }))
    await userEvent.click(screen.getByRole('button', { name: '确认关联' }))
    expect(fetchMock).toHaveBeenNthCalledWith(2, '/trada/formdesk/api/folio-bindings/customers', expect.objectContaining({
      body: JSON.stringify({ sourceRecordId: 'customer-a', folioRecordId: 'folio-1', recordVersion: 2 }),
    }))
  })
})
