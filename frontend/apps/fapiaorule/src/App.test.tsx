import { fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'

const state = {
  policy: { name: '费用报销管理办法' },
  categories: [
    { name: '交通费', form: '费用报销', keywords: ['出租车', '地铁'], required_attachments: [], note: '日常外出', is_custom: false, overridden: true },
    { name: '办公费', form: '费用报销', keywords: ['文具'], required_attachments: [], note: '', is_custom: false, overridden: false },
  ],
  ambiguous_item_rules: [{ keywords: ['出租车'], candidates: ['差旅费（境内）', '交通费'], reason: '需结合用途' }],
  context_resolvers: [{ keywords: ['外出单'], category: '交通费' }],
}
const audit = { audit: [{ id: 'audit-1', when: '2026-07-13T08:00:00.000Z', who: { authUserId: 'u-1', displayName: '操作员' }, action: 'category_saved', categoryName: '交通费', summary: '保存规则分类：交通费' }] }
function response(body: unknown, status = 200) { return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }) }

describe('FapiaoRule app', () => {
  beforeEach(() => { vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    if (url.includes('/rules/state')) return response(state)
    if (url.includes('/audit')) return response(audit)
    if (url.includes('/rules/categories') && init?.method === 'PUT') return response({ message: '请至少填写一个分类关键词。' }, 400)
    if (url.includes('/auth/logout')) return response({})
    return response({})
  })) })
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

  it('renders navigation and loads effective rules', async () => {
    render(<App />)
    expect(await screen.findByRole('button', { name: '规则维护' })).toBeInTheDocument()
    expect(screen.getByText('交通费')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '规则测试' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '变更记录' })).toBeInTheDocument()
  })

  it('surfaces category save validation errors beside the editor form', async () => {
    render(<App />)
    await screen.findByText('交通费')
    fireEvent.click(screen.getByRole('button', { name: '新建自定义分类' }))
    fireEvent.change(screen.getByLabelText('分类名称'), { target: { value: '测试分类' } })
    fireEvent.click(screen.getByRole('button', { name: '保存规则' }))
    expect(await screen.findByText('请至少填写一个分类关键词。')).toBeInTheDocument()
  })

  it('renders audit entries newest first', async () => {
    render(<App />)
    await screen.findByText('交通费')
    fireEvent.click(screen.getByRole('button', { name: '变更记录' }))
    await waitFor(() => expect(screen.getByText('保存规则分类：交通费')).toBeInTheDocument())
    expect(screen.getByText('操作员')).toBeInTheDocument()
  })

  it('shows an honest audit error with retry instead of an empty result', async () => {
    vi.mocked(fetch).mockImplementation(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.includes('/rules/state')) return response(state)
      if (url.includes('/audit')) return response({ message: '审计服务暂不可用' }, 503)
      return response({})
    })

    render(<App />)
    await screen.findByText('交通费')
    fireEvent.click(screen.getByRole('button', { name: '变更记录' }))

    expect(await screen.findByText('审计服务暂不可用')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument()
    expect(screen.queryByText('暂无变更记录。')).not.toBeInTheDocument()
  })

  it('clears an imported file so the same named file can be selected again', async () => {
    render(<App />)
    await screen.findByText('交通费')
    const input = screen.getByLabelText('导入自定义规则') as HTMLInputElement
    const file = new File(['{"categories":[]}'], 'rules.json', { type: 'application/json' })

    fireEvent.change(input, { target: { files: [file] } })
    expect(screen.getByText('rules.json')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '确认导入' }))
    await screen.findByRole('heading', { name: '导入自定义规则' })
    fireEvent.click(screen.getAllByRole('button', { name: '确认导入' }).at(-1)!)

    await waitFor(() => expect(screen.getByText('尚未选择 JSON 文件')).toBeInTheDocument())
    expect(input.value).toBe('')

    fireEvent.change(input, { target: { files: [file] } })
    expect(screen.getByText('rules.json')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '确认导入' })).toBeEnabled()
  })

  it('offers reset only for overridden built-ins and calls the reset API after confirmation', async () => {
    render(<App />)
    await screen.findByText('交通费')
    expect(screen.getByRole('button', { name: '恢复制度默认' })).toBeInTheDocument()
    expect(screen.queryAllByRole('button', { name: '恢复制度默认' })).toHaveLength(1)

    fireEvent.click(screen.getByRole('button', { name: '恢复制度默认' }))
    expect(await screen.findByRole('heading', { name: '恢复制度默认' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '恢复默认' }))

    await waitFor(() => expect(fetch).toHaveBeenCalledWith(
      expect.stringContaining('/rules/categories/%E4%BA%A4%E9%80%9A%E8%B4%B9/reset'),
      expect.objectContaining({ method: 'POST' }),
    ))
  })
})
