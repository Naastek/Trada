import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { FolioRecordModal } from './FolioRecordModal'

const record = {
  id: 'folio-group-1',
  kind: 'groups',
  code: 'G-001',
  version: 2,
  availability: 'available',
  fields: { 集团名称: '原集团', 集团类型: '集团', 简称: null, 往来角色: ['客户'], 资料状态: '使用中' },
}

describe('FolioRecordModal', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('edits a mapped Folio record in place and notifies its FormDesk caller', async () => {
    const onSaved = vi.fn()
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ record, managedFields: [] })))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        actor: { canEdit: true },
        catalogs: [{ key: 'groups', label: '往来集团', nameField: '集团名称', fields: [
          { name: '集团名称', type: 'text', required: true },
          { name: '集团类型', type: 'select', options: ['集团', '品牌'] },
          { name: '简称', type: 'text' },
          { name: '往来角色', type: 'multiSelect', options: ['客户', '供应商'] },
          { name: '资料状态', type: 'select', options: ['使用中', '停用'] },
        ] }],
        records: [record],
      })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ record: { ...record, version: 3, fields: { ...record.fields, 集团名称: '更新集团' } }, projection: { status: 'succeeded', errors: 0, conflicts: 0 } })))
    vi.stubGlobal('fetch', fetch)

    render(<FolioRecordModal open sourceMapped sourceId="customer-1" table="customers" onClose={() => {}} onSaved={onSaved} />)
    const name = await screen.findByRole('textbox', { name: '集团名称' })
    await userEvent.clear(name)
    await userEvent.type(name, '更新集团')
    await userEvent.click(screen.getByRole('button', { name: '保存' }))

    expect(await screen.findByText('资料已保存。')).toBeInTheDocument()
    expect(onSaved).toHaveBeenCalledTimes(1)
    expect(fetch).toHaveBeenLastCalledWith(
      '/trada/folio/api/records/groups/folio-group-1',
      expect.objectContaining({ method: 'PUT', credentials: 'include' }),
    )
  })

  it('explains a version conflict without replacing the current draft', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ record, managedFields: [] })))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        actor: { canEdit: true },
        catalogs: [{ key: 'groups', label: '往来集团', nameField: '集团名称', fields: [{ name: '集团名称', type: 'text', required: true }] }],
        records: [record],
      })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ message: '版本已变化' }), { status: 409 }))
    vi.stubGlobal('fetch', fetch)

    render(<FolioRecordModal open sourceMapped sourceId="customer-1" table="customers" onClose={() => {}} />)
    const name = await screen.findByRole('textbox', { name: '集团名称' })
    await userEvent.clear(name)
    await userEvent.type(name, '本地草稿')
    await userEvent.click(screen.getByRole('button', { name: '保存' }))

    expect(await screen.findByRole('alert')).toHaveTextContent('资料已变化，请关闭后重新打开。')
    expect(name).toHaveValue('本地草稿')
  })

  it('keeps the Folio save result when FormDesk refresh fails', async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ record, managedFields: [] })))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        actor: { canEdit: true },
        catalogs: [{ key: 'groups', label: '往来集团', nameField: '集团名称', fields: [{ name: '集团名称', type: 'text', required: true }] }],
        records: [record],
      })))
      .mockResolvedValueOnce(new Response(JSON.stringify({ record: { ...record, version: 3 }, projection: { status: 'succeeded', errors: 0, conflicts: 0 } })))
    vi.stubGlobal('fetch', fetch)
    const onSaved = vi.fn(async () => { throw new Error('刷新失败') })

    render(<FolioRecordModal open sourceMapped sourceId="customer-1" table="customers" onClose={() => {}} onSaved={onSaved} />)
    await screen.findByRole('textbox', { name: '集团名称' })
    await userEvent.click(screen.getByRole('button', { name: '保存' }))

    expect(await screen.findByText('资料已保存，FormDesk 刷新失败，请关闭后重新打开。')).toBeInTheDocument()
    expect(onSaved).toHaveBeenCalledTimes(1)
  })
})

it('labels a missing status honestly and preserves it when saving other fields', async () => {
  const emptyStatus = { ...record, fields: { ...record.fields, 资料状态: null } }
  const mockFetch = vi.fn()
    .mockResolvedValueOnce(new Response(JSON.stringify({ record: emptyStatus, managedFields: [] })))
    .mockResolvedValueOnce(new Response(JSON.stringify({ actor: { canEdit: true }, records: [emptyStatus], catalogs: [{
      key: 'groups', label: '往来集团', nameField: '集团名称', fields: [
        {name:'集团名称',type:'text',required:true}, {name:'资料状态',type:'select',options:['使用中','停用']},
        {name:'所属集团',type:'link',target:'groups',single:true},
      ],
    }] })))
    .mockResolvedValueOnce(new Response(JSON.stringify({ record: emptyStatus })))
  vi.stubGlobal('fetch', mockFetch)
  render(<FolioRecordModal open sourceMapped sourceId="customer-1" table="customers" onClose={() => {}} />)
  expect(await screen.findByRole('combobox', {name:'资料状态'})).toHaveTextContent('未填写')
  expect(screen.getByRole('combobox', {name:'所属集团'})).toHaveTextContent('未关联')
  await userEvent.click(screen.getByRole('button', {name:'保存'}))
  await screen.findByText('资料已保存。')
  const request = mockFetch.mock.calls.at(-1)![1]
  expect(JSON.parse(request.body).fields.资料状态).toBeNull()
  expect(JSON.parse(request.body).fields.所属集团).toEqual([])
})


describe('Folio draft close protection', () => {
  function setup(saveFails = false) {
    const onClose = vi.fn()
    vi.stubGlobal('fetch', vi.fn(async (input, init) => {
      if (init?.method === 'PUT') return new Response(JSON.stringify(saveFails ? { message: '保存失败' } : { record: { ...record, fields: { ...record.fields, 集团名称: '待保存集团' }, version: 3 } }), { status: saveFails ? 500 : 200 })
      return new Response(JSON.stringify(String(input).includes('/bootstrap') ? {
        actor: { canEdit: true }, records: [record],
        catalogs: [{ key: 'groups', label: '往来集团', nameField: '集团名称', fields: [{ name: '集团名称', type: 'text' }] }],
      } : { record, managedFields: [] }))
    }))
    render(<FolioRecordModal open sourceMapped sourceId="customer-1" table="customers" onClose={onClose} />)
    return onClose
  }

  afterEach(() => vi.unstubAllGlobals())

  it.each(['close', 'escape', 'backdrop'])('asks before discarding edits via %s and preserves them when cancelled', async (action) => {
    const onClose = setup()
    const field = await screen.findByRole('textbox', { name: '集团名称' })
    fireEvent.change(field, { target: { value: '待保存集团' } })
    if (action === 'close') await userEvent.click(screen.getByRole('button', { name: '关闭' }))
    if (action === 'escape') { field.focus(); await userEvent.keyboard('{Escape}') }
    if (action === 'backdrop') fireEvent.click(screen.getByRole('dialog').closest('.modal-backdrop')!)
    expect(await screen.findByRole('dialog', { name: '放弃未保存修改' })).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: '继续编辑' }))
    expect(field).toHaveValue('待保存集团')
    expect(onClose).not.toHaveBeenCalled()
    await userEvent.click(screen.getByRole('button', { name: '关闭' }))
    await userEvent.click(await screen.findByRole('button', { name: '放弃修改' }))
    expect(onClose).toHaveBeenCalledTimes(1)
  })

  it('closes without confirmation after a successful save', async () => {
    const onClose = setup()
    fireEvent.change(await screen.findByRole('textbox', { name: '集团名称' }), { target: { value: '待保存集团' } })
    await userEvent.click(screen.getByRole('button', { name: '保存' }))
    await screen.findByText('资料已保存。')
    await userEvent.click(screen.getByRole('button', { name: '关闭' }))
    expect(onClose).toHaveBeenCalledTimes(1)
    expect(screen.queryByRole('dialog', { name: '放弃未保存修改' })).not.toBeInTheDocument()
  })

  it('keeps close protection after a failed save and warns before leaving the document', async () => {
    const onClose = setup(true)
    fireEvent.change(await screen.findByRole('textbox', { name: '集团名称' }), { target: { value: '待保存集团' } })
    const leaving = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(leaving)
    expect(leaving.defaultPrevented).toBe(true)
    await userEvent.click(screen.getByRole('button', { name: '保存' }))
    await screen.findByRole('alert')
    await waitFor(() => expect(screen.getByRole('button', { name: '关闭' })).toBeEnabled())
    await userEvent.click(screen.getByRole('button', { name: '关闭' }))
    expect(await screen.findByRole('dialog', { name: '放弃未保存修改' })).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
  })
})
