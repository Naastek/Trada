import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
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

describe('Expenses app', () => {
  const storage = new Map<string, string>()
  let currentAccount: { id: string; displayName?: string; isPlatformAdmin: boolean } | null
  let setupStatus: { ready: boolean; connectionConfigured: boolean; identityConfigured: boolean; receiptAccountConfigured: boolean; identity: { feishuUserName: string; adminManaged: boolean } | null; receiptAccountUpdatedAt: string; defaultConnectionId?: string; defaultConnectionResolution?: string; eligibleConnections?: Array<{ id: string; name: string }> }
  beforeEach(() => { storage.clear(); window.history.replaceState(null, '', '/trada/expenses/'); currentAccount = { id: 'u-1', displayName: '王小明', isPlatformAdmin: true }; setupStatus = { ready: true, connectionConfigured: true, identityConfigured: true, receiptAccountConfigured: true, identity: { feishuUserName: '王小明', adminManaged: false }, receiptAccountUpdatedAt: '2026-07-24T08:00:00.000Z' }; Object.defineProperty(window, 'localStorage', { configurable: true, value: { getItem: (key: string) => storage.get(key) ?? null, setItem: (key: string, value: string) => storage.set(key, value), removeItem: (key: string) => storage.delete(key) } }); vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    if (url.endsWith('/auth/me')) return response({ account: currentAccount })
    if (url.endsWith('/feishu/setup-status')) return response(setupStatus)
    if (url.endsWith('/feishu/targets')) return response({ targets: [], defaultConnectionId: '', defaultConnectionResolution: 'selection_required' })
    if (url.endsWith('/feishu/status')) return response({ connections: [{ id: 'primary', name: '流程公司飞书', enabled: true, submitMode: 'review' }, { id: 'secondary', name: '备用公司飞书', enabled: true, submitMode: 'review' }], identities: [], defaultConnectionId: 'primary' })
    if (url.includes('/passauth/accounts')) return response({ accounts: [] })
    if (url.includes('/feishu/identity-links')) return response({ identityLinks: [] })
    if (url.includes('/feishu/options')) return response({ accountOptions: [], accountWidgetType: 'textarea', categoryOptions: [] })
    if (url.endsWith('/feishu/receipt-account')) return response({ setting: { value: '户名：\n收款人账号：\n收款人账号开户行：', configured: false, updatedAt: '' } })
    if (url.endsWith('/batches') && init?.method === 'DELETE') return response({ deleted: [persistedBatch.id] })
    if (url.endsWith('/batches')) return response({ batches: [persistedBatch] })
    if (url.endsWith(`/batches/${persistedBatch.id}`)) return response(persistedBatchDetail)
    if (url.includes('/rules/state')) return response(state)
    if (url.endsWith('/rules/backups')) return response({ backups: [{ id: 'backup-1', reason: '保存开票项目：出租车', actorAuthUserId: 'u-1', actorDisplayName: '王小明', createdAt: '2026-07-17T03:00:00.000Z' }] })
    if (url.includes('/audit')) return response(audit)
    if (url.includes('/settings/pdf-export')) return response({ can_manage: true, config: { separator: '/', fields: ['sequence', 'filename', 'category', 'amount'] } })
    if (url.endsWith('/history/submissions') || url.includes('/history/submissions?')) return response({ submissions: [{ id: 's1', connectionId: 'primary', connectionName: '广荟飞书', batchId: 'batch-1', batchTitle: '七月报销', submittedBy: { authUserId: 'u-2', displayName: '普通用户', username: 'user2' }, isOwn: true, status: 'pending', archiveStatus: 'retained', serialNumber: '202607220001', totalAmountCents: 123450, invoiceCount: 2, submittedAt: '2026-07-22T01:00:00.000Z', statusUpdatedAt: '2026-07-22T01:00:00.000Z' }] })
    if (url.endsWith('/history/submissions/s1')) return response({ submission: { id: 's1', connectionId: 'primary', connectionName: '广荟飞书', batchId: 'batch-1', batchTitle: '七月报销', submittedBy: { authUserId: 'u-2', displayName: '普通用户', username: 'user2' }, isOwn: true, status: 'pending', archiveStatus: 'retained', serialNumber: '202607220001', totalAmountCents: 123450, invoiceCount: 2, submittedAt: '2026-07-22T01:00:00.000Z', statusUpdatedAt: '2026-07-22T01:00:00.000Z' }, printableFiles: [{ id: 'approval_form', category: 'approval_form', role: 'approval_form', batchItemId: null, filename: '费用报销审批单.pdf', mediaType: 'application/pdf', sizeBytes: 0, printable: true, available: true, downloadPath: '/api/history/submissions/s1/approval-form.pdf' }], standaloneFiles: [], invoiceFiles: [], invoices: [], printWarnings: [] })
    if (url.includes('/rules/test') && init?.method === 'POST') return response({ result: { category: '接待费', status: '已分类', confidence: '中', matched_keywords: ['餐饮服务'], candidates: ['接待费'], reason: '命中开票项目默认规则' }, extraction: { method: 'pdf_text', text_chars: 24, pages_processed: 1, pages_total: 1, truncated: false }, extracted_text_preview: '项目名称 餐饮服务' })
    if (url.includes('/rules/categories') && init?.method === 'PUT') return response({ message: '请填写分类名称。' }, 400)
    if (url.includes('/auth/logout')) return response({})
    return response({})
  })) })
  afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

  it('allows invoice work before authorization while Feishu submission stays blocked', async () => {
    currentAccount = { id: 'u-2', displayName: '普通用户', isPlatformAdmin: false }
    setupStatus = { ready: false, connectionConfigured: true, identityConfigured: false, receiptAccountConfigured: false, identity: null, receiptAccountUpdatedAt: '' }
    render(<App />)
    expect(await screen.findByRole('heading', { name: '上传发票与其他附件' })).toBeInTheDocument()
    expect(screen.queryByRole('dialog', { name: '完成报销设置' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '上传发票并自动分类' })).not.toHaveAttribute('aria-disabled', 'true')
    expect(screen.getByRole('button', { name: '核对并提交飞书报销' })).toBeDisabled()
  })

  it('renders navigation and loads effective rules', async () => {
    render(<App />)
    expect(await screen.findByRole('heading', { name: '上传发票与其他附件' })).toBeInTheDocument()
    expect(screen.getByText('王小明')).toBeInTheDocument()
    const userMenuButton = screen.getByRole('button', { name: '用户菜单' })
    fireEvent.click(userMenuButton)
    expect(within(screen.getByRole('menu', { name: '用户菜单' })).getByText('系统管理员')).toBeInTheDocument()
    fireEvent.click(userMenuButton)
    expect(screen.queryByRole('group', { name: '批次摘要' })).not.toBeInTheDocument()
    expect(screen.getByRole('group', { name: '报销类目' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '报销工作台' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '审批进展' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '报销历史' })).toBeInTheDocument()
    const primaryNavigation = screen.getByRole('navigation', { name: 'Expenses 主导航' })
    expect(within(primaryNavigation).getByText('报销处理')).toBeInTheDocument()
    expect(within(primaryNavigation).queryByText('飞书集成')).not.toBeInTheDocument()
    expect(within(primaryNavigation).queryByRole('button', { name: '我的飞书' })).not.toBeInTheDocument()
    expect(within(primaryNavigation).getByText('设置与管理')).toBeInTheDocument()
    expect(within(primaryNavigation).getByRole('button', { name: '偏好设置' })).toBeInTheDocument()
    expect(await screen.findByRole('button', { name: '规则维护' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '规则维护' }))
    expect(await screen.findByRole('group', { name: '规则摘要' })).toBeInTheDocument()
    expect(screen.getByRole('tab', { name: '交通费' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '规则测试' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '变更记录' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Expenses 设置' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '飞书用户匹配' })).not.toBeInTheDocument()
  })

  it('does not claim a stale default has silently changed the batch target', async () => {
    setupStatus = {
      ready: true,
      connectionConfigured: true,
      identityConfigured: true,
      receiptAccountConfigured: true,
      identity: { feishuUserName: '王小明', adminManaged: false },
      receiptAccountUpdatedAt: '2026-07-24T08:00:00.000Z',
      defaultConnectionId: 'backup',
      defaultConnectionResolution: 'auto_repaired',
      eligibleConnections: [{ id: 'backup', name: '备用飞书' }],
    }

    render(<App />)

    expect(await screen.findByRole('heading', { name: '上传发票与其他附件' })).toBeInTheDocument()
    expect(screen.queryByText(/已自动切换到/)).not.toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: '选择报销审批流程' })).not.toBeInTheDocument()
    expect(screen.queryByRole('region', { name: '本次报销流程' })).not.toBeInTheDocument()
    expect(screen.queryByText('备用飞书')).not.toBeInTheDocument()
  })

  it('keeps account binding out of navigation while allowing the contextual administrator route', async () => {
    window.history.replaceState(null, '', '/trada/expenses/?view=feishu-identities&connection=secondary&integrationEmbed=1')
    render(<App />)

    expect(await screen.findByRole('heading', { name: '账号绑定管理' })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '返回飞书集成' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '飞书用户匹配' })).not.toBeInTheDocument()
    expect(screen.queryByRole('combobox', { name: '飞书连接' })).not.toBeInTheDocument()
    expect(window.location.search).toBe('?view=feishu-identities&connection=secondary&integrationEmbed=1')
  })

  it('rejects the hidden account-binding route for ordinary users without losing unrelated URL state', async () => {
    currentAccount = { id: 'u-2', displayName: '普通用户', isPlatformAdmin: false }
    window.history.replaceState(null, '', '/trada/expenses/?view=feishu-identities&connection=secondary&filter=mine#latest')
    render(<App />)

    expect(await screen.findByRole('heading', { name: '上传发票与其他附件' })).toBeInTheDocument()
    await waitFor(() => expect(window.location.search).toBe('?view=workbench&filter=mine'))
    expect(window.location.hash).toBe('#latest')
    expect(screen.queryByText('账号绑定管理')).not.toBeInTheDocument()
  })

  it('maps legacy ?view=feishu-inbox links directly to reimbursement history without blank screen', async () => {
    currentAccount = { id: 'u-2', displayName: '普通用户', isPlatformAdmin: false }
    window.history.replaceState(null, '', '/trada/expenses/?view=feishu-inbox&filter=mine')
    render(<App />)
    expect(await screen.findByText('审批中')).toBeInTheDocument()
    expect(await screen.findByText('¥1,234.50')).toBeInTheDocument()
    expect(screen.queryByText(/INSTANCE/)).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: '报销历史' })).toHaveAttribute('aria-current', 'page')
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('view')).toBe('history'))
    expect(new URLSearchParams(window.location.search).get('filter')).toBe('mine')
  })

  it('opens reimbursement history detail directly without clearing workbench drafts', async () => {
    currentAccount = { id: 'u-2', displayName: '普通用户', isPlatformAdmin: false }
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: '报销历史' }))
    fireEvent.click(await screen.findByRole('button', { name: '查看详情/附件' }))

    expect(await screen.findByRole('dialog', { name: '七月报销 · 归档与打印' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '报销历史' })).toHaveAttribute('aria-current', 'page')
    expect(vi.mocked(fetch)).not.toHaveBeenCalledWith(expect.stringContaining('/api/batches'), expect.objectContaining({ method: 'DELETE' }))
  })

  it('auto-opens the newly submitted reimbursement detail when clicking the guidance modal primary button', async () => {
    currentAccount = { id: 'u-1', displayName: '王小明', isPlatformAdmin: true }
    const baseFetch = vi.mocked(fetch).getMockImplementation()!
    const readyItem = { ...persistedBatchDetail.items[0], amount_cents: 12000, amount_verification_status: 'verified' as const, invoice_type: '普通发票' as const, information_confirmed: true, media_type: 'image/jpeg' }
    const readyBatch = { ...persistedBatch, feishu_target_connection_id: 'primary', feishu_target_approval_code: 'approval-primary' }
    vi.mocked(fetch).mockImplementation(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/feishu/status')) return response({ connections: [{ id: 'primary', name: '流程公司飞书', enabled: true, submitMode: 'review' }], identities: [{ connectionId: 'primary', authUserId: 'u-1', feishuUserId: 'fs-1', feishuUserName: '王小明', accountOptionId: 'opt-1', updatedAt: 'now' }], defaultConnectionId: 'primary' })
      if (url.endsWith('/feishu/targets')) return response({ targets: [{ connectionId: 'primary', connectionName: '流程公司飞书', tenantKey: 'tenant-1', approvalName: '费用报销', approvalCode: 'approval-primary', approvalDefinitionId: 'def-1', connectionRevision: 2, enabled: true, bound: true, selfBindAllowed: true }], defaultConnectionId: 'primary', defaultConnectionResolution: 'saved' })
      if (url.endsWith('/feishu/receipt-account')) return response({ setting: { value: '户名：王小明\n收款人账号：6222\n收款人账号开户行：工行', configured: true, updatedAt: '2026-07-24T08:00:00.000Z' } })
      if (url.includes('/feishu/options')) return response({ accountOptions: [], accountWidgetType: 'textarea', categoryOptions: [{ value: '交通费', label: '交通费' }] })
      if (url.endsWith('/batches')) return response({ batches: [readyBatch] })
      if (url.endsWith(`/batches/${persistedBatch.id}`)) return response({ batch: readyBatch, items: [readyItem], attachments: [], exceptions: [] })
      if (url.includes('/expense-types')) return response({ categoryOptions: [{ value: '交通费', label: '交通费' }] })
      if (url.includes('/feishu/preview')) return response({ batchId: readyBatch.id, batchUpdatedAt: readyBatch.updated_at, connectionId: 'primary', connectionName: '流程公司飞书', connectionRevision: 2, reimbursementPerson: '王小明', totalAmountCents: 12000, invoiceCount: 1, summary: '报销人：王小明', details: [{ category: '交通费', reimbursementType: '市内交通', amountCents: 12000, invoiceCount: 1 }], submitMode: 'review', accountOptionId: 'opt-1', accountBindingKey: 'key-1', feishuUserId: 'fs-1', feishuUserName: '王小明', attachments: ['报销明细.xlsx'], itineraryAttachments: [], connectFields: [], pdfExportSettings: { separator: '/', fields: ['sequence', 'filename', 'category', 'amount'] }, pdfExportSettingsRevision: 'rev-1', exportDate: '2026-07-24' })
      if (url.endsWith('/feishu/submit') && init?.method === 'POST') return response({ instanceCode: 'inst-1', submissionId: 's1', status: 'submitted', duplicate: false, localAuditPending: false })
      return baseFetch(input, init)
    })

    render(<App />)
    fireEvent.click(await screen.findByRole('tab', { name: /^七月报销/ }))
    await waitFor(() => expect(screen.getByRole('button', { name: '核对并提交飞书报销' })).toBeEnabled())
    fireEvent.click(screen.getByRole('button', { name: '核对并提交飞书报销' }))
    await screen.findByRole('heading', { name: '流程信息与发票核对' })
    fireEvent.load(screen.getByRole('img', { name: /发票预览：/ }))
    fireEvent.click(screen.getByRole('button', { name: '确认本张无误' }))
    fireEvent.click(screen.getByRole('button', { name: '提交至「费用报销」' }))

    const guideModal = await screen.findByRole('dialog', { name: '报销已提交至飞书审批' })
    fireEvent.click(within(guideModal).getByRole('button', { name: '前往报销历史' }))

    expect(await screen.findByRole('dialog', { name: '七月报销 · 归档与打印' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '报销历史' })).toHaveAttribute('aria-current', 'page')
  })

  it('creates a returned approval revision from history (and legacy ?view=feishu-inbox) and keeps its batch selection in the URL', async () => {
    const baseFetch = vi.mocked(fetch).getMockImplementation()!
    const revisionBatch = { ...persistedBatch, id: 'revision-batch', feishuRevision: { sourceSubmissionId: 'submitted-1', connectionId: 'original-connection', serialNumber: '202601010001', returnReason: '请拆分招待费' } }
    const revisionDetail = { batch: revisionBatch, items: [], attachments: [], exceptions: [] }
    window.history.replaceState(null, '', '/trada/expenses/?view=feishu-inbox&filter=mine')
    vi.mocked(fetch).mockImplementation(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/history/submissions') || url.includes('/history/submissions?')) return response({ submissions: [{ id: 'returned-1', connectionId: 'primary', connectionName: '广荟飞书', batchId: persistedBatch.id, batchTitle: '八月报销', submittedBy: { authUserId: 'u-1', displayName: '王小明', username: 'user1' }, isOwn: true, status: 'returned', archiveStatus: 'retained', serialNumber: '202601010001', returnReason: '请拆分招待费', canRevise: true, totalAmountCents: 422851, invoiceCount: 10, submittedAt: '2026-08-01T01:00:00.000Z', statusUpdatedAt: '2026-08-01T02:00:00.000Z' }] })
      if (url.endsWith('/feishu/approvals/returned-1/revision') && init?.method === 'POST') return response({ batchId: revisionBatch.id })
      if (url.endsWith(`/batches/${revisionBatch.id}`)) return response(revisionDetail)
      if (url.endsWith('/batches')) return response({ batches: [revisionBatch] })
      return baseFetch(input, init)
    })

    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: '修改后重新提交' }))

    expect(await screen.findByText('退回意见')).toBeInTheDocument()
    expect(screen.getByText('请拆分招待费')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '重新提交原飞书审批' })).toBeInTheDocument()
    await waitFor(() => expect(new URLSearchParams(window.location.search).get('view')).toBe('workbench'))
    expect(new URLSearchParams(window.location.search).get('batch')).toBe(revisionBatch.id)
    expect(new URLSearchParams(window.location.search).get('filter')).toBe('mine')
    expect(vi.mocked(fetch)).toHaveBeenCalledWith(expect.stringContaining('/feishu/approvals/returned-1/revision'), expect.objectContaining({ method: 'POST' }))
  })

  it('keeps the returned approval available in history when revision creation fails', async () => {
    const baseFetch = vi.mocked(fetch).getMockImplementation()!
    window.history.replaceState(null, '', '/trada/expenses/?view=feishu-inbox')
    vi.mocked(fetch).mockImplementation(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/history/submissions') || url.includes('/history/submissions?')) return response({ submissions: [{ id: 'returned-1', connectionId: 'primary', connectionName: '广荟飞书', batchId: persistedBatch.id, batchTitle: '八月报销', submittedBy: { authUserId: 'u-1', displayName: '王小明', username: 'user1' }, isOwn: true, status: 'returned', archiveStatus: 'retained', serialNumber: '202601010001', returnReason: '请拆分招待费', canRevise: true, totalAmountCents: 422851, invoiceCount: 10, submittedAt: '2026-08-01T01:00:00.000Z', statusUpdatedAt: '2026-08-01T02:00:00.000Z' }] })
      if (url.endsWith('/feishu/approvals/returned-1/revision') && init?.method === 'POST') return response({ message: '该审批已不再处于退回待修改状态' }, 409)
      return baseFetch(input, init)
    })

    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: '修改后重新提交' }))

    expect(await screen.findByText('该审批已不再处于退回待修改状态')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '修改后重新提交' })).toBeInTheDocument()
    expect(new URLSearchParams(window.location.search).get('view')).toBe('history')
  })

  it('keeps the URL batch ahead of a saved batch while bootstrap is still loading and after remounting', async () => {
    const baseFetch = vi.mocked(fetch).getMockImplementation()!
    const urlBatch = { ...persistedBatch, id: 'url-batch', title: 'URL 批次' }
    const urlBatchDetail = { ...persistedBatchDetail, batch: urlBatch, items: persistedBatchDetail.items.map((item) => ({ ...item, batch_id: urlBatch.id, original_filename: 'URL 批次发票.pdf' })) }
    let resolveFirstAccount!: (value: Response) => void
    const firstAccount = new Promise<Response>((resolve) => { resolveFirstAccount = resolve })
    let accountRequests = 0
    storage.set('expenses:active-batch-id:u-1', persistedBatch.id)
    window.history.replaceState(null, '', '/trada/expenses/?view=workbench&batch=url-batch&filter=mine')
    vi.mocked(fetch).mockImplementation(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/auth/me')) {
        accountRequests += 1
        return accountRequests === 1 ? firstAccount : response({ account: currentAccount })
      }
      if (url.endsWith(`/batches/${urlBatch.id}`)) return response(urlBatchDetail)
      if (url.endsWith('/batches')) return response({ batches: [urlBatch] })
      return baseFetch(input, init)
    })

    const rendered = render(<App />)
    await act(async () => { await Promise.resolve() })
    expect(new URLSearchParams(window.location.search).get('batch')).toBe(urlBatch.id)

    await act(async () => { resolveFirstAccount(response({ account: currentAccount })) })
    expect(await screen.findByRole('button', { name: '拖动 URL 批次发票.pdf 以调整分类' })).toBeInTheDocument()
    expect(new URLSearchParams(window.location.search).get('batch')).toBe(urlBatch.id)
    expect(storage.get('expenses:active-batch-id:u-1')).toBe(persistedBatch.id)

    rendered.unmount()
    render(<App />)
    expect(await screen.findByRole('button', { name: '拖动 URL 批次发票.pdf 以调整分类' })).toBeInTheDocument()
    expect(new URLSearchParams(window.location.search).get('batch')).toBe(urlBatch.id)
  })

  it('keeps the current page selected when the app reloads', async () => {
    window.history.replaceState(null, '', '/trada/expenses/?view=audit&filter=recent#latest')

    render(<App />)

    expect(await screen.findByRole('button', { name: '变更记录' })).toHaveAttribute('aria-current', 'page')
    expect(await screen.findByLabelText('搜索表格')).toBeInTheDocument()
    expect(window.location.search).toBe('?view=audit&filter=recent')
    expect(window.location.hash).toBe('#latest')
  })

  it('keeps shared administration out of ordinary-user navigation', async () => {
    currentAccount = { id: 'u-2', displayName: '普通用户', isPlatformAdmin: false }
    render(<App />)
    expect(await screen.findByRole('heading', { name: '上传发票与其他附件' })).toBeInTheDocument()
    expect(screen.getAllByText('普通用户').length).toBeGreaterThan(0)
    expect(screen.queryByRole('button', { name: 'Expenses 设置' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '飞书用户匹配' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '规则维护' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '规则测试' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '变更记录' })).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: '我的飞书' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '打开导航菜单' }))
    expect(within(screen.getByRole('navigation', { name: '手机导航' })).queryByRole('button', { name: 'Expenses 设置' })).not.toBeInTheDocument()
  })

  it('falls back from an inaccessible refreshed page without losing other URL state', async () => {
    currentAccount = { id: 'u-2', displayName: '普通用户', isPlatformAdmin: false }
    window.history.replaceState(null, '', '/trada/expenses/?view=audit&filter=mine#latest')
    const workbenchSelectionUrls: string[] = []
    const setAttribute = Element.prototype.setAttribute
    vi.spyOn(Element.prototype, 'setAttribute').mockImplementation(function (this: Element, name, value) {
      if (name === 'aria-current' && value === 'page' && this.textContent?.includes('报销工作台')) {
        workbenchSelectionUrls.push(window.location.search)
      }
      setAttribute.call(this, name, value)
    })

    render(<App />)

    await waitFor(() => expect(screen.getByRole('button', { name: '报销工作台' })).toHaveAttribute('aria-current', 'page'))
    expect(window.location.search).toBe('?view=workbench&filter=mine')
    expect(window.location.hash).toBe('#latest')
    expect(workbenchSelectionUrls).not.toContain('?view=audit&filter=mine')
    expect(workbenchSelectionUrls).toContain('?view=workbench&filter=mine')
  })

  it('opens the admin settings page and protects an unsaved system setting', async () => {
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: 'Expenses 设置' }))
    const reimbursementDate = await screen.findByRole('checkbox', { name: '信息栏 报销日期' })
    fireEvent.click(reimbursementDate)

    fireEvent.click(screen.getByRole('button', { name: '规则维护' }))
    const dialog = await screen.findByRole('dialog', { name: '放弃未保存的导出单据信息栏修改？' })
    fireEvent.click(within(dialog).getByRole('button', { name: '取消' }))
    expect(screen.getByRole('checkbox', { name: '信息栏 报销日期' })).toBeChecked()
    expect(screen.getByRole('button', { name: 'Expenses 设置' })).toHaveAttribute('aria-current', 'page')

    fireEvent.click(screen.getByRole('button', { name: '打开导航菜单' }))
    expect(within(screen.getByRole('navigation', { name: '手机导航' })).getByRole('button', { name: 'Expenses 设置' })).toHaveAttribute('aria-current', 'page')
  })

  it('keeps a reopened batch selected across view switches and reloads', async () => {
    const first = render(<App />)
    const reopen = await screen.findByRole('tab', { name: /^七月报销/ })
    fireEvent.click(reopen)
    expect(await screen.findByRole('button', { name: '拖动 七月交通发票.pdf 以调整分类' })).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '规则维护' }))
    fireEvent.click(screen.getByRole('button', { name: '报销工作台' }))
    expect(await screen.findByRole('button', { name: '拖动 七月交通发票.pdf 以调整分类' })).toBeInTheDocument()

    first.unmount()
    render(<App />)
    expect(await screen.findByRole('button', { name: '拖动 七月交通发票.pdf 以调整分类' })).toBeInTheDocument()
  })

  it('protects unsaved invoice details during desktop navigation and page unload', async () => {
    render(<App />)
    fireEvent.click(await screen.findByRole('tab', { name: /^七月报销/ }))
    const board = await screen.findByRole('region', { name: '分类审核看板' })
    fireEvent.click(within(board).getByText('七月交通发票.pdf').closest('button')!)
    fireEvent.change(screen.getByLabelText('金额（元）*'), { target: { value: '123.00' } })

    const event = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: '规则测试' }))
    fireEvent.click(within(await screen.findByRole('dialog', { name: '放弃未保存的发票信息？' })).getByRole('button', { name: '取消' }))
    expect(screen.getByLabelText('金额（元）*')).toHaveValue('123.00')
    expect(screen.getByRole('button', { name: '报销工作台' })).toHaveAttribute('aria-current', 'page')
  })

  it('asks before desktop navigation discards an edited rule', async () => {
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: '规则维护' }))
    fireEvent.change(screen.getByLabelText(/识别关键词/), { target: { value: '出租车\n网约车\n客运' } })

    fireEvent.click(screen.getByRole('button', { name: '规则测试' }))
    fireEvent.click(within(await screen.findByRole('dialog', { name: '放弃未保存的规则修改？' })).getByRole('button', { name: '取消' }))
    expect(screen.getByLabelText(/识别关键词/)).toHaveValue('出租车\n网约车\n客运')

    fireEvent.click(screen.getByRole('button', { name: '规则测试' }))
    fireEvent.click(within(await screen.findByRole('dialog', { name: '放弃未保存的规则修改？' })).getByRole('button', { name: '放弃并继续' }))
    expect(await screen.findByRole('heading', { name: '用真实发票验证分类结果' })).toBeInTheDocument()
  })

  it('keeps the mobile menu and rule draft open when discarding is cancelled', async () => {
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: '规则维护' }))
    fireEvent.change(screen.getByLabelText(/识别关键词/), { target: { value: '出租车\n网约车\n客运' } })
    fireEvent.click(screen.getByRole('button', { name: '打开导航菜单' }))

    const mobileNav = screen.getByRole('navigation', { name: '手机导航' })
    fireEvent.click(within(mobileNav).getByRole('button', { name: '报销工作台' }))
    fireEvent.click(within(await screen.findByRole('dialog', { name: '放弃未保存的规则修改？' })).getByRole('button', { name: '取消' }))

    expect(screen.getByRole('navigation', { name: '手机导航' })).toBeInTheDocument()
    expect(screen.getByLabelText(/识别关键词/)).toHaveValue('出租车\n网约车\n客运')
  })

  it('warns before a page unload can discard an edited rule', async () => {
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: '规则维护' }))
    fireEvent.change(screen.getByLabelText(/识别关键词/), { target: { value: '出租车\n网约车\n客运' } })

    const event = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(event)

    expect(event.defaultPrevented).toBe(true)
  })

  it('keeps the session active when logout would discard an edited rule and is cancelled', async () => {
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: '规则维护' }))
    fireEvent.change(screen.getByLabelText(/识别关键词/), { target: { value: '出租车\n网约车\n客运' } })

    fireEvent.click(screen.getByRole('button', { name: '用户菜单' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '退出登录' }))
    fireEvent.click(within(await screen.findByRole('dialog', { name: '放弃未保存的规则修改？' })).getByRole('button', { name: '取消' }))

    expect(vi.mocked(fetch).mock.calls.some(([input]) => String(input).includes('/auth/logout'))).toBe(false)
    expect(screen.getByLabelText(/识别关键词/)).toHaveValue('出租车\n网约车\n客运')
  })

  it('keeps the mobile menu and session active when mobile logout discarding is cancelled', async () => {
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: '规则维护' }))
    fireEvent.change(screen.getByLabelText(/识别关键词/), { target: { value: '出租车\n网约车\n客运' } })
    fireEvent.click(screen.getByRole('button', { name: '打开导航菜单' }))

    const mobileNav = screen.getByRole('navigation', { name: '手机导航' })
    fireEvent.click(within(mobileNav).getByRole('button', { name: '退出登录' }))
    fireEvent.click(within(await screen.findByRole('dialog', { name: '放弃未保存的规则修改？' })).getByRole('button', { name: '取消' }))

    expect(screen.getByRole('navigation', { name: '手机导航' })).toBeInTheDocument()
    expect(vi.mocked(fetch).mock.calls.some(([input]) => String(input).includes('/auth/logout'))).toBe(false)
    expect(screen.getByLabelText(/识别关键词/)).toHaveValue('出租车\n网约车\n客运')
  })

  it('keeps an edited rule protected when the confirmed logout request fails', async () => {
    const defaultFetch = vi.mocked(fetch).getMockImplementation()!
    let logoutAttempts = 0
    vi.mocked(fetch).mockImplementation(async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).includes('/auth/logout')) {
        logoutAttempts += 1
        return response({ message: 'PassAuth 暂不可用' }, 503)
      }
      return defaultFetch(input, init)
    })

    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: '规则维护' }))
    fireEvent.change(screen.getByLabelText(/识别关键词/), { target: { value: '出租车\n网约车\n客运' } })

    fireEvent.click(screen.getByRole('button', { name: '用户菜单' }))
    fireEvent.click(screen.getByRole('menuitem', { name: '退出登录' }))
    fireEvent.click(within(await screen.findByRole('dialog', { name: '放弃未保存的规则修改？' })).getByRole('button', { name: '放弃并继续' }))
    expect(await screen.findByText(/退出失败：PassAuth 暂不可用/)).toBeInTheDocument()

    const event = new Event('beforeunload', { cancelable: true })
    window.dispatchEvent(event)
    expect(event.defaultPrevented).toBe(true)

    fireEvent.click(screen.getByRole('button', { name: '重试退出' }))
    expect(await screen.findByRole('dialog', { name: '放弃未保存的规则修改？' })).toBeInTheDocument()
    expect(logoutAttempts).toBe(1)
  })

  it('retries the full bootstrap to restore the account-specific active batch', async () => {
    storage.set('expenses:active-batch-id:u-1', persistedBatch.id)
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
      if (url.endsWith('/feishu/setup-status')) return response(setupStatus)
    if (url.endsWith('/feishu/targets')) return response({ targets: [], defaultConnectionId: '', defaultConnectionResolution: 'selection_required' })
      if (url.includes('/rules/state')) return response(state)
      return response({})
    })

    render(<App />)
    expect(await screen.findByText('PassAuth 暂不可用')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '重试' }))

    expect(await screen.findByRole('button', { name: '拖动 七月交通发票.pdf 以调整分类' })).toBeInTheDocument()
    expect(accountRequests).toBe(2)
    expect(storage.get('expenses:active-batch-id:u-1')).toBe(persistedBatch.id)

    fireEvent.click(screen.getByRole('button', { name: '新建报销批次' }))
    expect(storage.has('expenses:active-batch-id:u-1')).toBe(false)
  })

  it('clears the persisted active batch when starting a new batch', async () => {
    render(<App />)
    fireEvent.click(await screen.findByRole('tab', { name: /^七月报销/ }))
    await screen.findByRole('button', { name: '拖动 七月交通发票.pdf 以调整分类' })
    expect(storage.get('expenses:active-batch-id:u-1')).toBe(persistedBatch.id)

    fireEvent.click(screen.getByRole('button', { name: '新建报销批次' }))

    expect(storage.has('expenses:active-batch-id:u-1')).toBe(false)
    expect(screen.getByRole('heading', { name: '新报销批次' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '上传发票并自动分类' })).toBeInTheDocument()
  })

  it('ignores a batch selection saved by a different account', async () => {
    currentAccount = { id: 'u-2', isPlatformAdmin: false }
    storage.set('expenses:active-batch-id:u-1', persistedBatch.id)
    storage.set('expenses:active-batch-id', persistedBatch.id)

    render(<App />)

    expect(await screen.findByRole('heading', { name: '上传发票与其他附件' })).toBeInTheDocument()
    expect(screen.queryByText(/未找到该批次/)).not.toBeInTheDocument()
    expect(vi.mocked(fetch).mock.calls.some(([input]) => String(input).endsWith(`/batches/${persistedBatch.id}`))).toBe(false)
    expect(storage.has('expenses:active-batch-id')).toBe(false)
  })

  it('surfaces category save validation errors beside the editor form', async () => {
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: '规则维护' }))
    await screen.findByRole('tab', { name: '交通费' })
    fireEvent.click(screen.getByRole('button', { name: '新建报销类目' }))
    fireEvent.change(screen.getByLabelText('类目名称'), { target: { value: '测试分类' } })
    fireEvent.click(screen.getByRole('button', { name: '保存类目' }))
    expect(await screen.findByText('请填写分类名称。')).toBeInTheDocument()
  })

  it('renders audit entries newest first', async () => {
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: '变更记录' }))
    await waitFor(() => expect(screen.getByText('保存规则分类：交通费')).toBeInTheDocument())
    expect(screen.getByText('操作员')).toBeInTheDocument()
    expect(screen.getAllByText('保存分类')).toHaveLength(1)
    fireEvent.change(screen.getByLabelText('搜索表格'), { target: { value: '不存在' } })
    expect(screen.getByText('无匹配记录')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '清空条件' }))
    fireEvent.click(screen.getByRole('button', { name: '交通费' }))
    expect(screen.getByRole('tab', { name: '交通费' })).toHaveAttribute('aria-selected', 'true')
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
    await screen.findByRole('tab', { name: '交通费' })
    expect(screen.queryByText('导入规则备份')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '备份/导入' }))
    const input = screen.getByLabelText('规则文件') as HTMLInputElement
    const file = new File(['{"categories":[]}'], 'rules.json', { type: 'application/json' })

    fireEvent.change(input, { target: { files: [file] } })
    expect(screen.getByText('rules.json')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '确认导入' }))
    await screen.findByRole('heading', { name: '导入规则备份' })
    vi.useFakeTimers({ shouldAdvanceTime: true })
    fireEvent.pointerDown(screen.getAllByRole('button', { name: '确认导入' }).at(-1)!, { button: 0, pointerId: 1 })
    await act(async () => { await vi.advanceTimersByTimeAsync(950) })
    vi.useRealTimers()

    await waitFor(() => expect(screen.queryByRole('heading', { name: '规则备份与导入' })).not.toBeInTheDocument())

    fireEvent.click(screen.getByRole('button', { name: '备份/导入' }))
    const nextInput = screen.getByLabelText('规则文件') as HTMLInputElement
    expect(screen.getByText('选择、拖拽或粘贴文件')).toBeInTheDocument()
    expect(nextInput.value).toBe('')
    fireEvent.change(nextInput, { target: { files: [file] } })
    expect(screen.getByText('rules.json')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '确认导入' })).toBeEnabled()
  })

  it('shows automatic downloadable backups without rule sources or restore actions', async () => {
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: '规则维护' }))
    await screen.findByRole('tab', { name: '交通费' })
    expect(screen.queryByText(/制度规则|自定义规则/)).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /恢复/ })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: '备份/导入' }))
    expect(await screen.findByText('保存开票项目：出租车')).toBeInTheDocument()
    expect(screen.getByText(/导入前会先备份当前规则/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '下载当前规则' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: '下载' })).toBeInTheDocument()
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
    expect(screen.queryByRole('button', { name: '识别并测试规则' })).not.toBeInTheDocument()

    expect(await screen.findByText('建议归类')).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: '接待费' })).toBeInTheDocument()
    expect(screen.getAllByText('PDF 原文')).toHaveLength(2)
    expect(screen.getByText('项目名称 餐饮服务')).toBeInTheDocument()
    expect(screen.getByRole('status')).not.toHaveTextContent('项目名称 餐饮服务')
    expect(fetch).toHaveBeenCalledWith(expect.stringContaining('/rules/test'), expect.objectContaining({ method: 'POST', body: expect.any(FormData) }))
  })

  it('accepts a PDF dropped onto the rule test upload area', async () => {
    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: '规则测试' }))

    const file = new File(['pdf'], '拖入测试发票.pdf', { type: 'application/pdf' })
    fireEvent.drop(screen.getByRole('button', { name: 'PDF 发票上传区' }), { dataTransfer: { files: [file] } })

    expect(await screen.findByText('建议归类')).toBeInTheDocument()
    expect(screen.getAllByText('拖入测试发票.pdf')).toHaveLength(2)
  })

  it('keeps the tested file available for rerun and opens the matched category for editing', async () => {
    const baseFetch = vi.mocked(fetch).getMockImplementation()!
    vi.mocked(fetch).mockImplementation(async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).includes('/rules/test') && init?.method === 'POST') return response({ result: { category: '办公费', status: '已分类', confidence: '高', matched_keywords: ['办公用品'], candidates: ['办公费'], reason: '命中开票项目默认规则' }, extraction: { method: 'pdf_text', text_chars: 12, pages_processed: 1, pages_total: 1, truncated: false }, extracted_text_preview: '办公用品' })
      return baseFetch(input, init)
    })

    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: '规则测试' }))
    fireEvent.change(screen.getByLabelText('PDF 发票'), { target: { files: [new File(['pdf'], '办公用品.pdf', { type: 'application/pdf' })] } })

    expect(await screen.findByRole('heading', { name: '办公费' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: '使用当前文件重新测试' }))
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.filter(([input]) => String(input).includes('/rules/test'))).toHaveLength(2))
    fireEvent.click(await screen.findByRole('button', { name: '调整此分类规则' }))
    await waitFor(() => expect(screen.getByRole('tab', { name: '办公费' })).toHaveAttribute('aria-selected', 'true'))
    fireEvent.click(screen.getByRole('button', { name: '新建开票项目' }))
    fireEvent.change(screen.getByLabelText('开票项目名称'), { target: { value: '办公用品' } })
    fireEvent.change(screen.getByLabelText(/识别关键词/), { target: { value: '办公用品' } })
    fireEvent.click(screen.getByRole('button', { name: '保存开票项目' }))
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([input, init]) => String(input).includes('/rules/item-types') && init?.method === 'PUT')).toBe(true))
    fireEvent.click(screen.getByRole('button', { name: '返回规则测试' }))
    const discardDialog = await screen.findByRole('dialog', { name: '放弃未保存的规则修改？' })
    fireEvent.click(within(discardDialog).getByRole('button', { name: '放弃并继续' }))
    const rerunButton = await screen.findByRole('button', { name: '使用当前文件重新测试' })
    fireEvent.click(rerunButton)
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.filter(([input]) => String(input).includes('/rules/test'))).toHaveLength(3))
  })

  it('replaces the file while a rule test is in flight and discards the stale result', async () => {
    const baseFetch = vi.mocked(fetch).getMockImplementation()!
    let resolveFirst!: (value: Response) => void
    const firstTest = new Promise<Response>((resolve) => { resolveFirst = resolve })
    let testCalls = 0
    vi.mocked(fetch).mockImplementation(async (input: string | URL | Request, init?: RequestInit) => {
      if (String(input).includes('/rules/test') && init?.method === 'POST') {
        testCalls += 1
        if (testCalls === 1) return firstTest
        return response({ result: { category: '办公费', status: '已分类', confidence: '高', matched_keywords: ['办公用品'], candidates: ['办公费'], reason: '命中开票项目默认规则' }, extraction: { method: 'pdf_text', text_chars: 12, pages_processed: 1, pages_total: 1, truncated: false }, extracted_text_preview: '办公用品' })
      }
      return baseFetch(input, init)
    })

    render(<App />)
    fireEvent.click(await screen.findByRole('button', { name: '规则测试' }))
    fireEvent.change(screen.getByLabelText('PDF 发票'), { target: { files: [new File(['pdf'], '第一张.pdf', { type: 'application/pdf' })] } })

    expect(screen.getByText('正在识别票面')).toBeInTheDocument()
    expect(screen.getByLabelText('PDF 发票')).toBeEnabled()

    fireEvent.change(screen.getByLabelText('PDF 发票'), { target: { files: [new File(['pdf'], '第二张.pdf', { type: 'application/pdf' })] } })
    await act(async () => {
      resolveFirst(response({ result: { category: '接待费', status: '已分类', confidence: '中', matched_keywords: ['餐饮服务'], candidates: ['接待费'], reason: '命中规则' }, extraction: { method: 'pdf_text', text_chars: 8, pages_processed: 1, pages_total: 1, truncated: false }, extracted_text_preview: '餐饮服务' }))
    })

    expect(await screen.findByRole('heading', { name: '办公费' })).toBeInTheDocument()
    expect(screen.queryByRole('heading', { name: '接待费' })).not.toBeInTheDocument()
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

    expect(await screen.findByText('需要人工核对')).toBeInTheDocument()
    expect(screen.getByRole('status').closest('article')).toHaveClass('rule-test-result--attention')
    expect(screen.getByText('3/4 页，8 字（仅处理前 3 页）')).toBeInTheDocument()
  })

  it('keeps Workbench mounted across sidebar view switches and reopens subpages from cache without loading flicker', async () => {
    const baseFetch = vi.mocked(fetch).getMockImplementation()!
    let pendingHistoryResolve: ((value: Response) => void) | null = null
    let historyCalls = 0
    vi.mocked(fetch).mockImplementation((input: string | URL | Request, init?: RequestInit) => {
      const url = String(input)
      if (url.endsWith('/history/submissions') || url.includes('/history/submissions?')) {
        historyCalls += 1
        if (historyCalls === 1) {
          return Promise.resolve(response({ submissions: [{ id: 'a1', connectionId: 'primary', connectionName: '广荟飞书', batchId: 'b1', batchTitle: '七月差旅报销', submittedBy: { authUserId: 'u-1', displayName: '王小明', username: 'user1' }, isOwn: true, status: 'pending', archiveStatus: 'retained', totalAmountCents: 32000, invoiceCount: 2, submittedAt: '2026-07-18T03:00:00.000Z', statusUpdatedAt: '2026-07-18T03:00:00.000Z' }] }))
        }
        return new Promise<Response>((resolve) => { pendingHistoryResolve = resolve })
      }
      return baseFetch(input, init)
    })

    render(<App />)
    expect(await screen.findByRole('heading', { name: '上传发票与其他附件' })).toBeInTheDocument()
    const workbenchContainer = document.querySelector('.expenses-keepalive-workbench')
    expect(workbenchContainer).not.toBeNull()
    expect(workbenchContainer).not.toHaveAttribute('hidden')

    fireEvent.click(screen.getByRole('button', { name: '报销历史' }))
    expect(await screen.findByText('七月差旅报销')).toBeInTheDocument()
    expect(workbenchContainer).toHaveAttribute('hidden')

    fireEvent.click(screen.getByRole('button', { name: '报销工作台' }))
    expect(workbenchContainer).not.toHaveAttribute('hidden')
    expect(screen.queryByText('正在恢复报销批次...')).not.toBeInTheDocument()
    expect(screen.queryByText('正在加载批次…')).not.toBeInTheDocument()

    // Reopening 报销历史 renders cached rows immediately while revalidating in background.
    fireEvent.click(screen.getByRole('button', { name: '报销历史' }))
    expect(screen.getByText('七月差旅报销')).toBeInTheDocument()
    expect(screen.queryByText('正在加载报销历史…')).not.toBeInTheDocument()
    await waitFor(() => expect(pendingHistoryResolve).not.toBeNull())
    await act(async () => {
      pendingHistoryResolve?.(response({ submissions: [{ id: 'a1', connectionId: 'primary', connectionName: '广荟飞书', batchId: 'b1', batchTitle: '七月差旅报销', submittedBy: { authUserId: 'u-1', displayName: '王小明', username: 'user1' }, isOwn: true, status: 'approved', archiveStatus: 'retained', totalAmountCents: 32000, invoiceCount: 2, submittedAt: '2026-07-18T03:00:00.000Z', statusUpdatedAt: '2026-07-18T03:05:00.000Z' }] }))
    })
  })
})
