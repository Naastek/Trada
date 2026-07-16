import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { RuleWorkspace } from './RuleWorkspace'

const api = vi.hoisted(() => ({ deleteItemType: vi.fn(), resetItemTypeOverride: vi.fn(), saveItemType: vi.fn() }))
vi.mock('../api/client', () => api)

const categories = [
  { name: '交通费', form: '费用报销', required_attachments: [], note: '', is_custom: false, overridden: false },
  { name: '办公费', form: '费用报销', required_attachments: [], note: '', is_custom: true, overridden: false },
]
const itemTypes = [{ key: '出租车', default_category: '交通费', keywords: ['出租车', '网约车'], context_sensitive: false, context_categories: [], note: '', is_custom: false, overridden: false }]

describe('RuleWorkspace', () => {
  beforeEach(() => { vi.clearAllMocks(); api.saveItemType.mockResolvedValue({}); api.deleteItemType.mockResolvedValue({}); api.resetItemTypeOverride.mockResolvedValue({}) })

  it('creates an invoice item directly in the selected category', async () => {
    const onRefresh = vi.fn().mockResolvedValue(undefined)
    render(<RuleWorkspace categories={categories} itemTypes={itemTypes} onCreateCategory={vi.fn()} onDeleteCategory={vi.fn()} onEditCategory={vi.fn()} onRefresh={onRefresh} onResetCategory={vi.fn()} />)

    fireEvent.click(screen.getByRole('button', { name: '办公费' }))
    fireEvent.click(screen.getByRole('button', { name: '新建开票条目' }))
    fireEvent.change(screen.getByLabelText('开票项目名称 *'), { target: { value: '打印服务' } })
    fireEvent.change(screen.getByLabelText(/识别关键词/), { target: { value: '打印\n复印' } })
    fireEvent.click(screen.getByRole('button', { name: '保存开票项目' }))

    await waitFor(() => expect(api.saveItemType).toHaveBeenCalledWith(expect.objectContaining({ key: '打印服务', default_category: '办公费', keywords: '打印\n复印' })))
    expect(onRefresh).toHaveBeenCalled()
  })

  it('keeps a new item draft open when the selected category already has items', async () => {
    render(<RuleWorkspace categories={categories} itemTypes={itemTypes} onCreateCategory={vi.fn()} onDeleteCategory={vi.fn()} onEditCategory={vi.fn()} onRefresh={vi.fn().mockResolvedValue(undefined)} onResetCategory={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: '新建开票条目' }))
    expect(screen.getByRole('heading', { name: '新建开票条目' })).toBeInTheDocument()
    expect(screen.getByLabelText('开票项目名称 *')).toHaveValue('')
  })

  it('opens the category editor from the graphical canvas', () => {
    const onEditCategory = vi.fn()
    render(<RuleWorkspace categories={categories} itemTypes={itemTypes} onCreateCategory={vi.fn()} onDeleteCategory={vi.fn()} onEditCategory={onEditCategory} onRefresh={vi.fn().mockResolvedValue(undefined)} onResetCategory={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: '编辑类目' }))
    expect(onEditCategory).toHaveBeenCalledWith(categories[0])
  })

  it('deletes a built-in rule after confirmation', async () => {
    const onRefresh = vi.fn().mockResolvedValue(undefined)
    render(<RuleWorkspace categories={categories} itemTypes={itemTypes} onCreateCategory={vi.fn()} onDeleteCategory={vi.fn()} onEditCategory={vi.fn()} onRefresh={onRefresh} onResetCategory={vi.fn()} />)

    fireEvent.click(await screen.findByRole('button', { name: '删除开票项目' }))
    const dialog = await screen.findByRole('dialog', { name: '删除开票项目' })
    fireEvent.click(within(dialog).getByRole('button', { name: '删除' }))

    await waitFor(() => expect(api.deleteItemType).toHaveBeenCalledWith('出租车'))
    expect(onRefresh).toHaveBeenCalledTimes(1)
  })
})
