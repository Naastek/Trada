import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ItemTypeBoard } from './ItemTypeBoard'
import { persistItemTypeMove } from './itemTypeMove'
import type { ItemType, RuleCategory } from '../api/client'

const categories: RuleCategory[] = [
  { name: '差旅费', form: '费用报销', required_attachments: [], note: '', is_custom: false, overridden: false },
  { name: '接待费', form: '费用报销', required_attachments: [], note: '', is_custom: false, overridden: false },
]
const itemTypes: ItemType[] = [
  { key: '住宿', default_category: '差旅费', keywords: ['酒店', '住宿', '房费'], context_sensitive: false, context_categories: [], note: '', is_custom: false, overridden: false },
  { key: '餐饮', default_category: '接待费', keywords: ['餐饮'], context_sensitive: true, context_categories: ['差旅费'], note: '', is_custom: true, overridden: false },
]
function response(body: unknown, status = 200) { return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }) }

describe('ItemTypeBoard', () => {
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

  it('groups item-type cards into category columns', () => {
    render(<ItemTypeBoard categories={categories} itemTypes={itemTypes} onItemTypesChange={vi.fn()} onRefresh={vi.fn(async () => {})} />)
    const travelColumn = screen.getByRole('region', { name: '差旅费 默认分类' })
    const hospitalityColumn = screen.getByRole('region', { name: '接待费 默认分类' })
    expect(within(travelColumn).getByRole('button', { name: '拖动开票项目 住宿 以调整默认分类' })).toBeInTheDocument()
    expect(within(hospitalityColumn).getByRole('button', { name: '拖动开票项目 餐饮 以调整默认分类' })).toBeInTheDocument()
  })

  it('optimistically moves a card and calls the category endpoint', async () => {
    const onChange = vi.fn()
    const onError = vi.fn()
    const onRefresh = vi.fn(async () => {})
    const request = vi.fn(async () => ({}))

    await expect(persistItemTypeMove({ key: '住宿', previousDefaultCategory: '差旅费', defaultCategory: '接待费', onChange, onError, onSuccess: onRefresh, request })).resolves.toBe(true)

    expect(request).toHaveBeenCalledWith('住宿', '接待费')
    expect(onRefresh).toHaveBeenCalledTimes(1)
    expect(onChange).toHaveBeenCalledWith(expect.any(Function))
    expect(onError).not.toHaveBeenCalled()
  })

  it('does not let an earlier failed move that settles after a later success roll back the card', async () => {
    let itemTypeState = itemTypes
    const onChange = (update: (current: ItemType[]) => ItemType[]) => { itemTypeState = update(itemTypeState) }
    let rejectFirst!: (reason?: unknown) => void
    let resolveSecond!: (value?: unknown) => void
    const first = new Promise<unknown>((_resolve, reject) => { rejectFirst = reject })
    const second = new Promise<unknown>((resolve) => { resolveSecond = resolve })
    const firstMove = persistItemTypeMove({ key: '住宿', previousDefaultCategory: '差旅费', defaultCategory: '接待费', onChange, onError: vi.fn(), request: () => first })
    const secondMove = persistItemTypeMove({ key: '住宿', previousDefaultCategory: '接待费', defaultCategory: '培训费', onChange, onError: vi.fn(), request: () => second })
    resolveSecond()
    await expect(secondMove).resolves.toBe(true)
    rejectFirst(new Error('first failed'))
    await expect(firstMove).resolves.toBe(false)
    expect(itemTypeState.find((itemType) => itemType.key === '住宿')?.default_category).toBe('培训费')
  })

  it('keeps a persisted move and refreshes when only automatic reclassification fails', async () => {
    let itemTypeState = itemTypes
    const onChange = (update: (current: ItemType[]) => ItemType[]) => { itemTypeState = update(itemTypeState) }
    const onError = vi.fn()
    const onRefresh = vi.fn().mockResolvedValue(undefined)
    const partialFailure = Object.assign(new Error('规则已保存，但待确认项目自动重算失败；请稍后重试。'), { status: 503 })

    await expect(persistItemTypeMove({ key: '住宿', previousDefaultCategory: '差旅费', defaultCategory: '接待费', onChange, onError, onSuccess: onRefresh, request: vi.fn().mockRejectedValue(partialFailure) })).resolves.toBe(true)

    expect(itemTypeState.find((itemType) => itemType.key === '住宿')?.default_category).toBe('接待费')
    expect(onRefresh).toHaveBeenCalledTimes(1)
    expect(onError).toHaveBeenCalledWith(partialFailure.message)
  })

  it('creates a new item type from a category column', async () => {
    const fetchMock = vi.fn(async () => response({ item_type: { key: '市内出行', default_category: '差旅费', keywords: ['网约车'], context_sensitive: false, note: '' } }))
    vi.stubGlobal('fetch', fetchMock)
    const onRefresh = vi.fn(async () => {})
    render(<ItemTypeBoard categories={categories} itemTypes={itemTypes} onItemTypesChange={vi.fn()} onRefresh={onRefresh} />)

    fireEvent.click(within(screen.getByRole('region', { name: '差旅费 默认分类' })).getByRole('button', { name: '新建' }))
    fireEvent.change(screen.getByLabelText('项目名称'), { target: { value: '市内出行' } })
    fireEvent.change(screen.getByLabelText('关键词'), { target: { value: '网约车\n出租车' } })
    fireEvent.click(screen.getByLabelText('根据业务用途调整分类'))
    fireEvent.click(screen.getByRole('checkbox', { name: '差旅费' }))
    fireEvent.change(screen.getByLabelText('备注'), { target: { value: '市内交通' } })
    fireEvent.click(screen.getByRole('button', { name: '保存开票项目' }))

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/trada/expenses/api/rules/item-types', expect.objectContaining({ method: 'PUT', body: JSON.stringify({ key: '市内出行', default_category: '差旅费', keywords: '网约车\n出租车', context_sensitive: true, context_categories: ['差旅费'], note: '市内交通' }) })))
    expect(onRefresh).toHaveBeenCalledTimes(1)
  })

  it('restores and saves context categories when editing a custom item type', async () => {
    const fetchMock = vi.fn(async () => response({ item_type: itemTypes[1] }))
    vi.stubGlobal('fetch', fetchMock)
    render(<ItemTypeBoard categories={categories} itemTypes={itemTypes} onItemTypesChange={vi.fn()} onRefresh={vi.fn(async () => {})} />)

    fireEvent.click(within(screen.getByRole('region', { name: '接待费 默认分类' })).getByRole('button', { name: '编辑' }))
    expect(screen.getByRole('checkbox', { name: '差旅费' })).toBeChecked()
    expect(screen.getByRole('checkbox', { name: '接待费' })).not.toBeChecked()
    fireEvent.click(screen.getByRole('checkbox', { name: '接待费' }))
    fireEvent.click(screen.getByRole('button', { name: '保存开票项目' }))

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/trada/expenses/api/rules/item-types', expect.objectContaining({ method: 'PUT', body: JSON.stringify({ key: '餐饮', original_key: '餐饮', default_category: '接待费', keywords: '餐饮', context_sensitive: true, context_categories: ['差旅费', '接待费'], note: '' }) })))
  })

  it('requires selected context categories when enabling context matching for a built-in item type', async () => {
    const fetchMock = vi.fn(async () => response({ item_type: itemTypes[0] }))
    vi.stubGlobal('fetch', fetchMock)
    render(<ItemTypeBoard categories={categories} itemTypes={itemTypes} onItemTypesChange={vi.fn()} onRefresh={vi.fn(async () => {})} />)

    fireEvent.click(within(screen.getByRole('region', { name: '差旅费 默认分类' })).getByRole('button', { name: '编辑' }))
    fireEvent.click(screen.getByLabelText('根据业务用途调整分类'))
    expect(screen.getByRole('checkbox', { name: '差旅费' })).not.toBeChecked()
    expect(screen.getByRole('checkbox', { name: '接待费' })).not.toBeChecked()
    fireEvent.click(screen.getByRole('button', { name: '保存开票项目' }))
    expect(await screen.findByText('请至少选择一个业务用途对应分类。')).toBeInTheDocument()
    expect(fetchMock).not.toHaveBeenCalled()

    fireEvent.click(screen.getByRole('checkbox', { name: '接待费' }))
    fireEvent.click(screen.getByRole('button', { name: '保存开票项目' }))

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith('/trada/expenses/api/rules/item-types', expect.objectContaining({ method: 'PUT', body: JSON.stringify({ key: '住宿', original_key: '住宿', default_category: '差旅费', keywords: '酒店\n住宿\n房费', context_sensitive: true, context_categories: ['接待费'], note: '' }) })))
  })

  it('uses empty context categories for a bundled type that omits them', () => {
    const bundledItemType = { ...itemTypes[0], key: '快递费', context_categories: undefined }
    render(<ItemTypeBoard categories={categories} itemTypes={[bundledItemType]} onItemTypesChange={vi.fn()} onRefresh={vi.fn(async () => {})} />)

    fireEvent.click(within(screen.getByRole('region', { name: '差旅费 默认分类' })).getByRole('button', { name: '编辑' }))
    fireEvent.click(screen.getByLabelText('根据业务用途调整分类'))

    expect(screen.getByRole('group', { name: '业务用途对应分类' })).toBeInTheDocument()
    expect(screen.getByRole('checkbox', { name: '差旅费' })).not.toBeChecked()
  })

  it('pre-fills context categories when editing a context-sensitive built-in item type', () => {
    const builtInWithContext = { ...itemTypes[0], context_sensitive: true, context_categories: ['接待费'] }
    render(<ItemTypeBoard categories={categories} itemTypes={[builtInWithContext]} onItemTypesChange={vi.fn()} onRefresh={vi.fn(async () => {})} />)

    fireEvent.click(within(screen.getByRole('region', { name: '差旅费 默认分类' })).getByRole('button', { name: '编辑' }))
    expect(screen.getByRole('checkbox', { name: '接待费' })).toBeChecked()
  })

  it('keeps item-type save failures visible inside the editor modal', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response({ message: '项目名称已存在。' }, 409)))
    render(<ItemTypeBoard categories={categories} itemTypes={itemTypes} onItemTypesChange={vi.fn()} onRefresh={vi.fn(async () => {})} />)

    fireEvent.click(within(screen.getByRole('region', { name: '差旅费 默认分类' })).getByRole('button', { name: '新建' }))
    fireEvent.change(screen.getByLabelText('项目名称'), { target: { value: '重复项目' } })
    fireEvent.click(screen.getByRole('button', { name: '保存开票项目' }))

    const dialog = await screen.findByRole('dialog', { name: '新建开票项目' })
    expect(within(dialog).getByText('项目名称已存在。')).toBeInTheDocument()
    expect(screen.getByLabelText('项目名称')).toHaveValue('重复项目')
  })

  it('deletes a custom item type after confirmation', async () => {
    const fetchMock = vi.fn(async () => response({ deleted: '餐饮' }))
    vi.stubGlobal('fetch', fetchMock)
    const onRefresh = vi.fn(async () => {})
    render(<ItemTypeBoard categories={categories} itemTypes={itemTypes} onItemTypesChange={vi.fn()} onRefresh={onRefresh} />)

    fireEvent.click(within(screen.getByRole('region', { name: '接待费 默认分类' })).getByRole('button', { name: '删除' }))
    expect(await screen.findByRole('heading', { name: '删除开票项目' })).toBeInTheDocument()
    fireEvent.click(within(screen.getByRole('dialog', { name: '删除开票项目' })).getByRole('button', { name: '删除' }))

    await waitFor(() => expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining('/rules/item-types/%E9%A4%90%E9%A5%AE'), expect.objectContaining({ method: 'DELETE' })))
    expect(onRefresh).toHaveBeenCalledTimes(1)
  })
})
