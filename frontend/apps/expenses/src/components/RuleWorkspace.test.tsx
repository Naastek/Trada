import { fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { RuleWorkspace } from './RuleWorkspace'
import { selectChoice } from '../testChoice'

const api = vi.hoisted(() => ({ deleteItemType: vi.fn(), saveItemType: vi.fn() }))
vi.mock('../api/client', () => api)

const categories = [
  { name: '交通费', form: '费用报销', required_attachments: [], note: '', is_custom: false, overridden: false },
  { name: '办公费', form: '费用报销', required_attachments: [], note: '', is_custom: true, overridden: false },
]
const itemTypes = [{ key: '出租车', default_category: '交通费', keywords: ['出租车', '网约车'], context_sensitive: false, context_categories: [], note: '', is_custom: false, overridden: false }]
const customItem = { key: '打印服务', default_category: '交通费', keywords: ['打印'], context_sensitive: false, context_categories: [], note: '', is_custom: true, overridden: false }

describe('RuleWorkspace', () => {
  beforeEach(() => { window.history.replaceState(null, '', '/trada/expenses?view=rules&unrelated=keep#section'); vi.clearAllMocks(); api.saveItemType.mockResolvedValue({}); api.deleteItemType.mockResolvedValue({}) })

  it('shows every entry as a current rule without source labels or restore actions', () => {
    render(<RuleWorkspace categories={categories} itemTypes={[{ ...itemTypes[0], overridden: true }]} onDeleteCategory={vi.fn()} onEditCategory={vi.fn()} onRefresh={vi.fn().mockResolvedValue(undefined)} />)

    expect(screen.queryByText(/制度|来源/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /恢复/ })).not.toBeInTheDocument()
  })

  it('creates an invoice item directly in the selected category', async () => {
    const onRefresh = vi.fn().mockResolvedValue(undefined)
    render(<RuleWorkspace categories={categories} itemTypes={itemTypes} onDeleteCategory={vi.fn()} onEditCategory={vi.fn()} onRefresh={onRefresh} />)

    fireEvent.click(screen.getByRole('tab', { name: '办公费' }))
    fireEvent.click(screen.getByRole('button', { name: '新建开票项目' }))
    fireEvent.change(screen.getByLabelText('开票项目名称'), { target: { value: '打印服务' } })
    fireEvent.change(screen.getByLabelText(/识别关键词/), { target: { value: '打印\n复印' } })
    fireEvent.click(screen.getByRole('button', { name: '保存开票项目' }))

    await waitFor(() => expect(api.saveItemType).toHaveBeenCalledWith(expect.objectContaining({ key: '打印服务', default_category: '办公费', keywords: '打印\n复印' })))
    expect(onRefresh).toHaveBeenCalled()
  })

  it('keeps a new item draft open when the selected category already has items', async () => {
    render(<RuleWorkspace categories={categories} itemTypes={itemTypes} onDeleteCategory={vi.fn()} onEditCategory={vi.fn()} onRefresh={vi.fn().mockResolvedValue(undefined)} />)
    fireEvent.click(screen.getByRole('button', { name: '新建开票项目' }))
    expect(screen.getByLabelText('开票项目名称')).toHaveValue('')
  })

  it('keeps the edited rule selected after a renamed rule refreshes', async () => {
    const workspace = { rerender: undefined as ReturnType<typeof render>['rerender'] | undefined }
    const props = { categories, onDeleteCategory: vi.fn(), onEditCategory: vi.fn() }
    const onRefresh = vi.fn(async () => {
      workspace.rerender?.(<RuleWorkspace {...props} itemTypes={[itemTypes[0], { ...customItem, key: '打印与复印服务', keywords: ['打印', '复印'] }]} onRefresh={onRefresh} />)
    })
    const rendered = render(<RuleWorkspace {...props} itemTypes={[itemTypes[0], customItem]} onRefresh={onRefresh} />)
    workspace.rerender = rendered.rerender

    selectChoice(screen.getByRole('combobox', { name: '选择开票项目' }), '打印服务')
    fireEvent.change(screen.getByLabelText('开票项目名称'), { target: { value: '打印与复印服务' } })
    fireEvent.change(screen.getByLabelText(/识别关键词/), { target: { value: '打印\n复印' } })
    fireEvent.click(screen.getByRole('button', { name: '保存开票项目' }))

    await waitFor(() => expect(onRefresh).toHaveBeenCalledTimes(1))
    expect(screen.getByLabelText('开票项目名称')).toHaveValue('打印与复印服务')
    expect(screen.getByRole('combobox', { name: '选择开票项目' })).toHaveAttribute('data-choice-value', '打印与复印服务')
  })

  it('opens the category editor from the active tab workspace', () => {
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
    fireEvent.click(screen.getByRole('tab', { name: '办公费' }))

    const dialog = await screen.findByRole('dialog', { name: '放弃未保存的规则修改？' })
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))
    expect(screen.getByLabelText(/识别关键词/)).toHaveValue('出租车\n网约车\n客运')
    expect(screen.getByRole('tab', { name: '交通费' })).toHaveAttribute('aria-selected', 'true')
  })

  it('does not enable save until the current rule changes', () => {
    render(<RuleWorkspace categories={categories} itemTypes={itemTypes} onDeleteCategory={vi.fn()} onEditCategory={vi.fn()} onRefresh={vi.fn().mockResolvedValue(undefined)} />)
    expect(screen.getByRole('button', { name: '保存开票项目' })).toBeDisabled()
    fireEvent.change(screen.getByLabelText(/识别关键词/), { target: { value: '出租车\n网约车\n客运' } })
    expect(screen.getByRole('button', { name: '保存开票项目' })).toBeEnabled()
  })

  it('writes the active category and record to the URL without dropping unrelated state', () => {
    render(<RuleWorkspace categories={categories} itemTypes={itemTypes} onDeleteCategory={vi.fn()} onEditCategory={vi.fn()} onRefresh={vi.fn().mockResolvedValue(undefined)} />)
    fireEvent.click(screen.getByRole('tab', { name: '办公费' }))
    expect(window.location.search).toContain('ruleCategory=%E5%8A%9E%E5%85%AC%E8%B4%B9')
    expect(window.location.search).toContain('unrelated=keep')
    expect(window.location.hash).toBe('#section')
  })

  it('replaces invalid saved rule focus with the first accessible category and record', () => {
    window.history.replaceState(null, '', '/trada/expenses?view=rules&ruleCategory=%E4%B8%8D%E5%AD%98%E5%9C%A8&ruleItem=missing&unrelated=keep#section')
    render(<RuleWorkspace categories={categories} itemTypes={itemTypes} onDeleteCategory={vi.fn()} onEditCategory={vi.fn()} onRefresh={vi.fn().mockResolvedValue(undefined)} />)
    expect(screen.getByRole('tab', { name: '交通费' })).toHaveAttribute('aria-selected', 'true')
    expect(window.location.search).toContain('ruleCategory=%E4%BA%A4%E9%80%9A%E8%B4%B9')
    expect(window.location.search).toContain('ruleItem=%E5%87%BA%E7%A7%9F%E8%BD%A6')
    expect(window.location.search).toContain('unrelated=keep')
    expect(window.location.hash).toBe('#section')
  })

  it('shows an empty state instead of an invalid tab list when no categories are available', () => {
    render(<RuleWorkspace categories={[]} itemTypes={[]} onDeleteCategory={vi.fn()} onEditCategory={vi.fn()} onRefresh={vi.fn().mockResolvedValue(undefined)} />)
    expect(screen.getByText('暂时没有可维护的报销类目。')).toBeInTheDocument()
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument()
  })
})
