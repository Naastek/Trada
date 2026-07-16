import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import App from './App'

const state = {
  policy: { name: '费用报销管理办法' },
  categories: [
    { name: '交通费', form: '费用报销', required_attachments: [], note: '日常外出', is_custom: false, overridden: true },
    { name: '办公费', form: '费用报销', required_attachments: [], note: '', is_custom: false, overridden: false },
  ],
  item_types: [{ key: '出租车', default_category: '交通费', keywords: ['出租车', '网约车'], context_sensitive: true, context_categories: [], note: '需结合用途', is_custom: false, overridden: false }],
  context_resolvers: [{ keywords: ['外出单'], category: '交通费' }],
}
const audit = { audit: [{ id: 'audit-1', when: '2026-07-13T08:00:00.000Z', who: { authUserId: 'u-1', displayName: '操作员' }, action: 'category_saved', categoryName: '交通费', summary: '保存规则分类：交通费' }] }
const persistedBatch = { id: 'batch-1', owner_auth_user_id: 'u-1', title: '七月报销', status: 'open', created_at: '2026-07-13T00:00:00.000Z', updated_at: '2026-07-13T01:00:00.000Z', item_count: 1 }
const persistedBatchDetail = { batch: persistedBatch, items: [{ id: 'item-1', batch_id: persistedBatch.id, kind: 'invoice', original_filename: '七月交通发票.pdf', extracted_text_excerpt: '出租车', classification_category: '交通费', classification_status: 'confirmed', paired_item_id: null, sort_order: 0, created_at: persistedBatch.created_at, updated_at: persistedBatch.updated_at }], exceptions: [] }
function response(body: unknown, status = 200) { return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } }) }

describe('Fapiao app', () => {
  const storage = new Map<string, string>()
  let currentAccount: { id: string; displayName?: string } | null
  beforeEach(() => { storage.clear(); currentAccount = { id: 'u-1', displayName: '王小明' }; Object.defineProperty(window, 'localStorage', { configurable: true, value: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) } }); vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    if (url.endsWith('/auth/me')) return response({ account: currentAccount })
    if (url.endsWith('/batches')) return response({ batches: [persistedBatch] })
    if (url.endsWith(`/batches/${persistedBatch.id}`)) return response(persistedBatchDetail)
    if (url.includes('/rules/state')) return response(state)
    if (url.includes('/audit')) return response(audit)
    if (url.includes('/rules/test') && init?.method === 'POST') return response({ result: { category: '接待费', status: '已分类', confidence: '中', matched_keywords: ['餐饮服务'], candidates: ['接待费'], reason: '命中开票项目默认规则' }, extraction: { method: 'pdf_text', text_chars: 24, pages_processed: 1, pages_total: 1, truncated: false }, extracted_text_preview: '项目名称 餐饮服务' })
    if (url.includes('/rules/categories') && init?.method === 'PUT') return response({ message: '请填写分类名称。' }, 400)
    if (url.includes('/auth/logout')) return response({})
    return response({})
  })) })
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

  it('renders navigation and loads effective rules', async () => {
    render(<App />)
    expect(await screen.findByRole('heading', { name: '1. 上传发票（行程单自动剔除）' })).toBeInTheDocument()
    expect(screen.getByText('王小明')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '报销工作台' })).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: '规则维护' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '规则维护' }))
    expect(screen.getByRole('button', { name: '交通费' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '规则测试' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '变更记录' })).toBeInTheDocument()
  })

  it('keeps a reopened batch selected across view switches and reloads', async () => {
    const first = render(<App />)
    const reopen = await screen.findByRole('button', { name: /打开：七月报销/ })
    fireEvent.click(reopen)
    expect(await screen.findByRole('button', { name: '拖动 七月交通发票.pdf 以调整分类' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '规则维护' }))
    fireEvent.click(screen.getByRole('button', { name: '报销工作台' }))
    expect(await screen.findByRole('button', { name: '拖动 七月交通发票.pdf 以调整分类' })).toBeInTheDocument()

    first.unmount()
    render(<App />)
    expect(await screen.findByRole('button', { name: '拖动 七月交通发票.pdf 以调整分类' })).toBeInTheDocument()
  })

  it('retries the full bootstrap to restore the account-specific active batch', async () => {
    storage.set('fapiaorule:active-batch-id:u-1', persistedBatch.id)
    let accountRequests = 0
    vi.mocked(fetch).mockImplementation(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.endsWith('/auth/me')) {
        accountRequests += 1
        return accountRequests === 1
          ? response({ message: 'PassAuth 暂不可用' }, 503)
          : response({ account: currentAccount })
      }
      if (url.endsWith('/batches')) return response({ batches: [persistedBatch] })
      if (url.endsWith(`/batches/${persistedBatch.id}`)) return response(persistedBatchDetail)
      if (url.includes('/rules/state')) return response(state)
      return response({})
    })

    render(<App />)
    expect(await screen.findByText('PassAuth 暂不可用')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '重试' }))

    expect(await screen.findByRole('button', { name: '拖动 七月交通发票.pdf 以调整分类' })).toBeInTheDocument()
    expect(accountRequests).toBe(2)
    expect(storage.get('fapiaorule:active-batch-id:u-1')).toBe(persistedBatch.id)

    fireEvent.click(screen.getByRole('button', { name: '新建批次' }))
    expect(storage.has('fapiaorule:active-batch-id:u-1')).toBe(false)
  })

  it('clears the persisted active batch when starting a new batch', async () => {
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: /打开：七月报销/ }))
    await screen.findByRole('button', { name: '拖动 七月交通发票.pdf 以调整分类' })
    expect(storage.get('fapiaorule:active-batch-id:u-1')).toBe(persistedBatch.id)

    fireEvent.click(screen.getByRole('button', { name: '新建批次' }))

    expect(storage.has('fapiaorule:active-batch-id:u-1')).toBe(false)
    expect(screen.getByRole('button', { name: '创建批次并自动分类' })).toBeInTheDocument()
  })

  it('ignores a batch selection saved by a different account', async () => {
    currentAccount = { id: 'u-2' }
    storage.set('fapiaorule:active-batch-id:u-1', persistedBatch.id)
    storage.set('fapiaorule:active-batch-id', persistedBatch.id)

    render(<App />)

    expect(await screen.findByRole('heading', { name: '1. 上传发票（行程单自动剔除）' })).toBeInTheDocument()
    expect(screen.queryByText(/未找到该批次/)).not.toBeInTheDocument()
    expect(vi.mocked(fetch).mock.calls.some(([input]) => String(input).endsWith(`/batches/${persistedBatch.id}`))).toBe(false)
    expect(storage.has('fapiaorule:active-batch-id')).toBe(false)
  })

  it('surfaces category save validation errors beside the editor form', async () => {
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: '规则维护' }))
    await screen.findByRole('button', { name: '交通费' })
    fireEvent.click(screen.getByRole('button', { name: '新建分类文件夹' }))
    fireEvent.change(screen.getByLabelText('分类名称'), { target: { value: '测试分类' } })
    fireEvent.click(screen.getByRole('button', { name: '保存规则' }))
    expect(await screen.findByText('请填写分类名称。')).toBeInTheDocument()
  })

  it('renders audit entries newest first', async () => {
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: '变更记录' }))
    await waitFor(() => expect(screen.getByText('保存规则分类：交通费')).toBeInTheDocument())
    expect(screen.getByText('操作员')).toBeInTheDocument()
  })

  it('shows an honest audit error with retry instead of an empty result', async () => {
    vi.mocked(fetch).mockImplementation(async (input: string | URL | Request) => {
      const url = String(input)
      if (url.endsWith('/auth/me')) return response({ account: currentAccount })
      if (url.includes('/rules/state')) return response(state)
      if (url.includes('/audit')) return response({ message: '审计服务暂不可用' }, 503)
      return response({})
    })

    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: '变更记录' }))

    expect(await screen.findByText('审计服务暂不可用')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '重试' })).toBeInTheDocument()
    expect(screen.queryByText('暂无变更记录。')).not.toBeInTheDocument()
  })

  it('clears an imported file so the same named file can be selected again', async () => {
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: '规则维护' }))
    await screen.findByRole('button', { name: '交通费' })
    expect(screen.queryByText('导入自定义规则')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '导入/导出' }))
    const input = screen.getByLabelText('规则文件') as HTMLInputElement
    const file = new File(['{"categories":[]}'], 'rules.json', { type: 'application/json' })

    fireEvent.change(input, { target: { files: [file] } })
    expect(screen.getByText('rules.json')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '确认导入' }))
    await screen.findByRole('heading', { name: '导入自定义规则' })
    fireEvent.click(screen.getAllByRole('button', { name: '确认导入' }).at(-1)!)

    await waitFor(() => expect(screen.queryByRole('heading', { name: '导入/导出规则' })).not.toBeInTheDocument())

    fireEvent.click(screen.getByRole('button', { name: '导入/导出' }))
    const nextInput = screen.getByLabelText('规则文件') as HTMLInputElement
    expect(screen.getByText('尚未选择文件')).toBeInTheDocument()
    expect(nextInput.value).toBe('')
    fireEvent.change(nextInput, { target: { files: [file] } })
    expect(screen.getByText('rules.json')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '确认导入' })).toBeEnabled()
  })

  it('offers reset only for overridden built-ins and calls the reset API after confirmation', async () => {
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: '规则维护' }))
    await screen.findByRole('button', { name: '交通费' })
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

  it('tests rules by uploading the actual PDF instead of asking for filename or pasted text', async () => {
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: '规则测试' }))

    expect(screen.getByRole('heading', { name: '用真实发票验证分类结果' })).toBeInTheDocument()
    expect(screen.getByText('PDF 发票')).toBeInTheDocument()
    expect(screen.queryByText('文件名（可选）')).not.toBeInTheDocument()
    expect(screen.queryByText('发票文本')).not.toBeInTheDocument()

    const file = new File(['pdf'], '乱码.pdf', { type: 'application/pdf' })
    fireEvent.change(screen.getByLabelText('PDF 发票'), { target: { files: [file] } })
    fireEvent.click(screen.getByRole('button', { name: '识别并测试规则' }))

    expect(await screen.findByText('建议归类')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '接待费' })).toBeInTheDocument()
    expect(screen.getAllByText('PDF 原文')).toHaveLength(2)
    expect(screen.getByText('项目名称 餐饮服务')).toBeInTheDocument()
    expect(screen.getByRole('status')).not.toHaveTextContent('项目名称 餐饮服务')
    expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/rules/test'), expect.objectContaining({ method: 'POST', body: expect.any(FormData) }))
  })

  it('locks file selection while a rule test is in flight', async () => {
    const baseFetch = vi.mocked(fetch).getMockImplementation()!
    let resolveTest!: (value: Response) => void
    const pendingTest = new Promise<Response>((resolve) => { resolveTest = resolve })
    vi.mocked(fetch).mockImplementation(async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).includes('/rules/test') && init?.method === 'POST') return pendingTest
      return baseFetch(input, init)
    })

    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: '规则测试' }))
    fireEvent.change(screen.getByLabelText('PDF 发票'), { target: { files: [new File(['pdf'], '第一张.pdf', { type: 'application/pdf' })] } })
    fireEvent.click(screen.getByRole('button', { name: '识别并测试规则' }))

    expect(screen.getByLabelText('PDF 发票')).toBeDisabled()
    expect(screen.getByRole('button', { name: '正在识别票面…' })).toBeDisabled()

    await act(async () => { resolveTest(response({ result: { category: '接待费', status: '已分类', confidence: '中', matched_keywords: ['餐饮服务'], candidates: ['接待费'], reason: '命中规则' }, extraction: { method: 'pdf_text', text_chars: 8, pages_processed: 1, pages_total: 1, truncated: false }, extracted_text_preview: '餐饮服务' })) })
    expect(await screen.findByRole('heading', { name: '接待费' })).toBeInTheDocument()
    expect(screen.getByLabelText('PDF 发票')).toBeEnabled()
  })

  it('renders truncated OCR results as attention instead of success', async () => {
    const baseFetch = vi.mocked(fetch).getMockImplementation()!
    vi.mocked(fetch).mockImplementation(async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).includes('/rules/test') && init?.method === 'POST') return response({ result: { category: '待人工确认', status: '待确认', confidence: '低', matched_keywords: ['餐饮服务'], candidates: ['接待费'], reason: '扫描 PDF 共 4 页，仅识别前 3 页，需要人工确认' }, extraction: { method: 'ocr', text_chars: 8, pages_processed: 3, pages_total: 4, truncated: true }, extracted_text_preview: '餐饮服务' })
      return baseFetch(input, init)
    })

    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: '规则测试' }))
    fireEvent.change(screen.getByLabelText('PDF 发票'), { target: { files: [new File(['pdf'], '多页扫描.pdf', { type: 'application/pdf' })] } })
    fireEvent.click(screen.getByRole('button', { name: '识别并测试规则' }))

    expect(await screen.findByText('需要人工核对')).toBeInTheDocument()
    expect(screen.getByRole('status').closest('article')).toHaveClass('rule-test-result--attention')
    expect(screen.getByText('3/4 页 · 8 字（仅处理前 3 页）')).toBeInTheDocument()
  })
})
