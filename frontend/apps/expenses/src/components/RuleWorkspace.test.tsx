import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { RuleWorkspace } from './RuleWorkspace'

const api = vi.hoisted(() => ({ deleteItemType: vi.fn(), saveItemType: vi.fn() }))
vi.mock('../api/client', () => api)

const categories = [
  { name: '交通费', form: '费用报销', required_attachments: [], note: '', is_custom: false, overridden: false },
  { name: '办公费', form: '费用报销', required_attachments: [], note: '', is_custom: true, overridden: false },
]
const itemTypes = [{ key: '出租车', default_category: '交通费', keywords: ['出租车', '网约车'], context_sensitive: false, context_categories: [], note: '', is_custom: false, overridden: false }]
const customItem = { key: '打印服务', default_category: '交通费', keywords: ['打印'], context_sensitive: false, context_categories: [], note: '', is_custom: true, overridden: false }

describe('RuleWorkspace', () => {
  beforeEach(() => { vi.clearAllMocks(); api.saveItemType.mockResolvedValue({}); api.deleteItemType.mockResolvedValue({}) })

  it('shows every entry as a current rule without source labels or restore actions', () => {
    render(<RuleWorkspace categories={categories} itemTypes={[{ ...itemTypes[0], overridden: true }]} onDeleteCategory={vi.fn()} onEditCategory={vi.fn()} onRefresh={vi.fn().mockResolvedValue(undefined)} />)

    const workspace = screen.getByRole('heading', { name: '分类文件夹' }).closest<HTMLElement>('.rule-workspace')!
    expect(within(workspace).queryByText(/制度|自定义|来源/)).not.toBeInTheDocument()
    expect(within(workspace).queryByRole('button', { name: /恢复/ })).not.toBeInTheDocument()
  })

  it('creates an invoice item directly in the selected category', async () => {
    const onRefresh = vi.fn().mockResolvedValue(undefined)
    render(<RuleWorkspace categories={categories} itemTypes={itemTypes} onDeleteCategory={vi.fn()} onEditCategory={vi.fn()} onRefresh={onRefresh} />)

    fireEvent.click(screen.getByRole('button', { name: '办公费' }))
    fireEvent.click(screen.getByRole('button', { name: '新建开票项目' }))
    fireEvent.change(screen.getByLabelText('开票项目名称 *'), { target: { value: '打印服务' } })
    fireEvent.change(screen.getByLabelText(/识别关键词/), { target: { value: '打印\n复印' } })
    fireEvent.click(screen.getByRole('button', { name: '保存开票项目' }))

    await waitFor(() => expect(api.saveItemType).toHaveBeenCalledWith(expect.objectContaining({ key: '打印服务', default_category: '办公费', keywords: '打印\n复印' })))
    expect(onRefresh).toHaveBeenCalled()
  })

  it('keeps a new item draft open when the selected category already has items', async () => {
    render(<RuleWorkspace categories={categories} itemTypes={itemTypes} onDeleteCategory={vi.fn()} onEditCategory={vi.fn()} onRefresh={vi.fn().mockResolvedValue(undefined)} />)
    fireEvent.click(screen.getByRole('button', { name: '新建开票项目' }))
    expect(screen.getByRole('heading', { name: '新建开票项目' })).toBeInTheDocument()
    expect(screen.getByLabelText('开票项目名称 *')).toHaveValue('')
  })

  it('keeps the edited rule selected after a renamed rule refreshes', async () => {
    const workspace = { rerender: undefined as ReturnType<typeof render>['rerender'] | undefined }
    const props = { categories, onDeleteCategory: vi.fn(), onEditCategory: vi.fn() }
    const onRefresh = vi.fn(async () => {
      workspace.rerender?.(<RuleWorkspace {...props} itemTypes={[itemTypes[0], { ...customItem, key: '打印与复印服务', keywords: ['打印', '复印'] }]} onRefresh={onRefresh} />)
    })
    const rendered = render(<RuleWorkspace {...props} itemTypes={[itemTypes[0], customItem]} onRefresh={onRefresh} />)
    workspace.rerender = rendered.rerender

    fireEvent.click(screen.getByRole('button', { name: '查看开票项目 打印服务' }))
    fireEvent.change(screen.getByLabelText('开票项目名称 *'), { target: { value: '打印与复印服务' } })
    fireEvent.change(screen.getByLabelText(/识别关键词/), { target: { value: '打印\n复印' } })
    fireEvent.click(screen.getByRole('button', { name: '保存开票项目' }))

    await waitFor(() => expect(onRefresh).toHaveBeenCalledTimes(1))
    expect(screen.getByLabelText('开票项目名称 *')).toHaveValue('打印与复印服务')
    expect(screen.getByRole('button', { name: '查看开票项目 打印与复印服务' }).closest('article')).toHaveClass('rule-item-card--active')
    expect(screen.getByRole('button', { name: '查看开票项目 出租车' }).closest('article')).not.toHaveClass('rule-item-card--active')
  })

  it('opens the category editor from the graphical canvas', () => {
    const onEditCategory = vi.fn()
    render(<RuleWorkspace categories={categories} itemTypes={itemTypes} onDeleteCategory={vi.fn()} onEditCategory={onEditCategory} onRefresh={vi.fn().mockResolvedValue(undefined)} />)
    fireEvent.click(screen.getByRole('button', { name: '编辑类目' }))
    expect(onEditCategory).toHaveBeenCalledWith(categories[0])
  })

  it('deletes a built-in rule after confirmation', async () => {
    const onRefresh = vi.fn().mockResolvedValue(undefined)
    render(<RuleWorkspace categories={categories} itemTypes={itemTypes} onDeleteCategory={vi.fn()} onEditCategory={vi.fn()} onRefresh={onRefresh} />)

    fireEvent.click(await screen.findByRole('button', { name: '删除开票项目' }))
    const dialog = await screen.findByRole('dialog', { name: '删除开票项目' })
    fireEvent.click(within(dialog).getByRole('button', { name: '删除' }))

    await waitFor(() => expect(api.deleteItemType).toHaveBeenCalledWith('出租车'))
    expect(onRefresh).toHaveBeenCalledTimes(1)
  })

  it('asks before discarding an edited rule and keeps the draft when cancelled', async () => {
    render(<RuleWorkspace categories={categories} itemTypes={itemTypes} onDeleteCategory={vi.fn()} onEditCategory={vi.fn()} onRefresh={vi.fn().mockResolvedValue(undefined)} />)

    fireEvent.change(screen.getByLabelText(/识别关键词/), { target: { value: '出租车\n网约车\n客运' } })
    expect(screen.getByText('有未保存修改')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '办公费' }))

    const dialog = await screen.findByRole('dialog', { name: '放弃未保存的规则修改？' })
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))
    expect(screen.getByLabelText(/识别关键词/)).toHaveValue('出租车\n网约车\n客运')
    expect(screen.getByRole('button', { name: '交通费' })).toHaveClass('rule-category--active')
  })

  it('does not enable save until the current rule changes', () => {
    render(<RuleWorkspace categories={categories} itemTypes={itemTypes} onDeleteCategory={vi.fn()} onEditCategory={vi.fn()} onRefresh={vi.fn().mockResolvedValue(undefined)} />)
    expect(screen.getByRole('button', { name: '保存开票项目' })).toBeDisabled()
    fireEvent.change(screen.getByLabelText(/识别关键词/), { target: { value: '出租车\n网约车\n客运' } })
    expect(screen.getByRole('button', { name: '保存开票项目' })).toBeEnabled()
  })
})
