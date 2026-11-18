import { afterEach, describe, expect, it, vi } from 'vitest'

afterEach(() => { vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.resetModules() })

describe('Expenses API client', () => {
  it('checks a receipt without sending another submission payload', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({ status: 'unknown', duplicate: true }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const { reconcileFeishuSubmission } = await import('./client')
    await expect(reconcileFeishuSubmission('batch/1')).resolves.toEqual({ status: 'unknown', duplicate: true })
    expect(fetchMock).toHaveBeenCalledWith('/trada/expenses/api/batches/batch%2F1/feishu/reconcile', expect.objectContaining({ method: 'POST', credentials: 'include' }))
    expect(fetchMock.mock.calls[0]?.[1]).not.toHaveProperty('body')
  })

  it('maps /api requests to the Trada Expenses API base', async () => {
    vi.stubEnv('VITE_API_BASE_PATH', '')
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const { requestJson } = await import('./client')
    await expect(requestJson('/api/rules/state')).resolves.toEqual({ ok: true })
    expect(fetchMock).toHaveBeenCalledWith('/trada/expenses/api/rules/state', expect.objectContaining({ credentials: 'include' }))
  })

  it('dispatches the session-expiry event for 401 API responses', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ message: '请先登录 PassAuth' }), { status: 401 })))
    const listener = vi.fn()
    const { requestJson, SESSION_EXPIRED_EVENT } = await import('./client')
    window.addEventListener(SESSION_EXPIRED_EVENT, listener)
    try { await expect(requestJson('/api/rules/state')).rejects.toMatchObject({ message: '请先登录 PassAuth', status: 401 }) }
    finally { window.removeEventListener(SESSION_EXPIRED_EVENT, listener) }
    expect(listener).toHaveBeenCalledTimes(1)
  })

  it('keeps connection-draft writes alive while the page is unloading', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ draft: { updatedAt: 'now' } }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const { deleteFeishuConnectionDraft, saveFeishuConnectionDraft } = await import('./client')
    const fields = { reason: '', details: '', detailType: '', detailContent: '', detailDate: '', detailAmount: '', account: '', attachments: '' }

    await saveFeishuConnectionDraft({ name: '未提交', appId: '', approvalCode: '', oauthRedirectUrl: '', enabled: true, submitMode: 'review', fields, categoryOptions: {} })
    await deleteFeishuConnectionDraft('south-draft')

    expect(fetchMock).toHaveBeenCalledWith('/trada/expenses/api/feishu/connection-draft', expect.objectContaining({ method: 'PUT', keepalive: true }))
    expect(fetchMock).toHaveBeenCalledWith('/trada/expenses/api/feishu/connection-draft/south-draft', expect.objectContaining({ method: 'DELETE' }))
  })

  it('sends item-type save and delete writes to their dedicated endpoints', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ item_type: { key: '餐饮', default_category: '接待费', keywords: ['餐饮'], context_sensitive: false } }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const { deleteItemType, saveItemType } = await import('./client')

    await saveItemType({ key: '餐饮', default_category: '接待费', keywords: '餐饮', context_sensitive: true, context_categories: ['差旅费'], note: '测试' })
    await deleteItemType('餐饮')

    expect(fetchMock).toHaveBeenNthCalledWith(1, '/trada/expenses/api/rules/item-types', expect.objectContaining({ method: 'PUT', body: JSON.stringify({ key: '餐饮', default_category: '接待费', keywords: '餐饮', context_sensitive: true, context_categories: ['差旅费'], note: '测试' }) }))
    expect(fetchMock).toHaveBeenNthCalledWith(2, expect.stringContaining('/rules/item-types/%E9%A4%90%E9%A5%AE'), expect.objectContaining({ method: 'DELETE' }))
  })

  it('uses the batch API contract for upload, review, changes, and exception resolution', async () => {
    let uploadBody: FormData | undefined
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => { if (String(input).endsWith('/items')) uploadBody = init?.body as FormData; return new Response(JSON.stringify({ items: [] }), { status: 200 }) })
    vi.stubGlobal('fetch', fetchMock)
    const { createBatch, deleteBatch, fetchBatch, reorderItems, resolveException, updateBatchItem, uploadBatchItems } = await import('./client')
    const file = new File(['invoice'], 'invoice.pdf', { type: 'application/pdf' })

    await createBatch('七月报销')
    await uploadBatchItems('batch-1', [file], '招待费')
    await fetchBatch('batch-1')
    await updateBatchItem('batch-1', 'item-1', { classification_category: '交通费', amount: 48, confirm_information: true })
    await reorderItems('batch-1', ['item-1', 'item-2'])
    await resolveException('batch-1', 'exception-1', { category: '交通费', applyAsDefault: true, itemTypeKey: '交通服务' })
    await deleteBatch('batch-1')

    expect(fetchMock).toHaveBeenNthCalledWith(1, '/trada/expenses/api/batches', expect.objectContaining({ method: 'POST', body: JSON.stringify({ title: '七月报销', useDefaultFeishuTarget: false }) }))
    expect(fetchMock.mock.calls[1][0]).toBe('/trada/expenses/api/batches/batch-1/items')
    expect(fetchMock.mock.calls[1][1]?.method).toBe('POST')
    expect(uploadBody).toBeInstanceOf(FormData)
    expect(uploadBody?.getAll('files')).toEqual([file])
    expect(uploadBody?.get('category')).toBe('招待费')
    expect(fetchMock).toHaveBeenNthCalledWith(3, '/trada/expenses/api/batches/batch-1', expect.objectContaining({ credentials: 'include' }))
    expect(fetchMock).toHaveBeenNthCalledWith(4, '/trada/expenses/api/batches/batch-1/items/item-1', expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ classification_category: '交通费', amount: 48, confirm_information: true }) }))
    expect(fetchMock).toHaveBeenNthCalledWith(5, '/trada/expenses/api/batches/batch-1/items/reorder', expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ order: ['item-1', 'item-2'] }) }))
    expect(fetchMock).toHaveBeenNthCalledWith(6, '/trada/expenses/api/batches/batch-1/exceptions/exception-1/resolve', expect.objectContaining({ method: 'POST', body: JSON.stringify({ category: '交通费', applyAsDefault: true, itemTypeKey: '交通服务' }) }))
    expect(fetchMock).toHaveBeenNthCalledWith(7, '/trada/expenses/api/batches/batch-1', expect.objectContaining({ method: 'DELETE' }))
  })

  it('uploads, serves, and deletes standalone itinerary attachments through their dedicated contract', async () => {
    let attachmentBody: FormData | undefined
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/attachments')) attachmentBody = init?.body as FormData
      return new Response(JSON.stringify({ attachments: [], deleted: 'attachment-1' }), { status: 200 })
    })
    vi.stubGlobal('fetch', fetchMock)
    const { batchAttachmentFileUrl, deleteBatchAttachment, uploadBatchAttachments } = await import('./client')
    const itinerary = new File(['taxi trip'], '出租车行程单.pdf', { type: 'application/pdf' })

    await uploadBatchAttachments('batch-1', [itinerary])
    await deleteBatchAttachment('batch-1', 'attachment-1')

    expect(fetchMock.mock.calls[0]?.[0]).toBe('/trada/expenses/api/batches/batch-1/attachments')
    expect(fetchMock.mock.calls[0]?.[1]).toEqual(expect.objectContaining({ method: 'POST' }))
    expect(attachmentBody?.getAll('files')).toEqual([itinerary])
    expect(batchAttachmentFileUrl('batch-1', 'attachment-1')).toBe('/trada/expenses/api/batches/batch-1/attachments/attachment-1/file')
    expect(fetchMock).toHaveBeenNthCalledWith(2, '/trada/expenses/api/batches/batch-1/attachments/attachment-1', expect.objectContaining({ method: 'DELETE' }))
  })

  it('persists and applies the selected Feishu connection to preview and submission', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({}), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const { fetchFeishuOptions, previewFeishuSubmission, saveDefaultFeishuConnection, submitFeishuApproval } = await import('./client')

    await saveDefaultFeishuConnection('finance-team')
    await fetchFeishuOptions('finance-team')
    await previewFeishuSubmission('batch-1', 'finance-team')
    await submitFeishuApproval('batch-1', {
      connectionId: 'finance-team', batchUpdatedAt: '2026-07-25T00:00:00.000Z', connectionRevision: 2,
      feishuUserId: 'feishu-user', accountOptionId: 'account-1', reimbursementPurpose: '用于客户拜访', companyOptionId: 'company-1', pdfExportSettingsRevision: 'pdf-v1', exportDate: '2026-07-25', reviewedItemIds: ['item-1'],
    })

    expect(fetchMock).toHaveBeenNthCalledWith(1, '/trada/expenses/api/feishu/default-connection', expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ connectionId: 'finance-team' }) }))
    expect(fetchMock).toHaveBeenNthCalledWith(2, '/trada/expenses/api/feishu/options?connectionId=finance-team', expect.objectContaining({ credentials: 'include' }))
    expect(fetchMock).toHaveBeenNthCalledWith(3, '/trada/expenses/api/batches/batch-1/feishu/preview?connectionId=finance-team', expect.objectContaining({ credentials: 'include' }))
    expect(fetchMock).toHaveBeenNthCalledWith(4, '/trada/expenses/api/batches/batch-1/feishu/submit', expect.objectContaining({ method: 'POST', body: expect.stringContaining('"connectionId":"finance-team"') }))
    expect(fetchMock).toHaveBeenNthCalledWith(4, '/trada/expenses/api/batches/batch-1/feishu/submit', expect.objectContaining({ body: expect.stringContaining('"companyOptionId":"company-1"') }))
    expect(fetchMock).toHaveBeenNthCalledWith(4, '/trada/expenses/api/batches/batch-1/feishu/submit', expect.objectContaining({ body: expect.stringContaining('"reimbursementPurpose":"用于客户拜访"') }))
  })

  it('creates a revision draft only through the returned approval endpoint', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ batchId: 'revision-batch-1' }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const { createFeishuApprovalRevision } = await import('./client')

    await expect(createFeishuApprovalRevision('approval/returned')).resolves.toEqual({ batchId: 'revision-batch-1' })
    expect(fetchMock).toHaveBeenCalledWith('/trada/expenses/api/feishu/approvals/approval%2Freturned/revision', expect.objectContaining({ method: 'POST' }))
  })

  it('does not invent a default Feishu connection when the server has not saved one', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ connections: [{ id: 'connection-1', name: '飞书一', enabled: true, submitMode: 'review' }], identities: [] }), { status: 200 })))
    const { fetchFeishuStatus } = await import('./client')

    await expect(fetchFeishuStatus()).resolves.toMatchObject({ defaultConnectionId: '', connections: [expect.objectContaining({ id: 'connection-1' })] })
  })

  it('keeps multipart upload boundaries browser-managed and accepts no-content responses', async () => {
    const fetchMock = vi.fn<(input: RequestInfo | URL, init?: RequestInit) => Promise<Response>>()
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }))
    vi.stubGlobal('fetch', fetchMock)
    const { testRules } = await import('./client')

    await expect(testRules(new File(['invoice'], 'invoice.pdf', { type: 'application/pdf' }))).resolves.toBeUndefined()

    const init = fetchMock.mock.calls[0]?.[1] as RequestInit
    expect(init.body).toBeInstanceOf(FormData)
    expect(new Headers(init.headers).get('content-type')).toBeNull()
  })

  it('loads and saves the system PDF export setting through its dedicated endpoint', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ can_manage: true, config: {} }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const { fetchPdfExportSettings, savePdfExportSettings } = await import('./client')
    const config = {
      separator: '-',
      fields: ['sequence', 'reimbursement_date', 'filename', 'amount'],
    } satisfies import('./client').PdfExportSettings

    await fetchPdfExportSettings()
    await savePdfExportSettings(config)

    expect(fetchMock).toHaveBeenNthCalledWith(1, '/trada/expenses/api/settings/pdf-export', expect.objectContaining({ credentials: 'include' }))
    expect(fetchMock).toHaveBeenNthCalledWith(2, '/trada/expenses/api/settings/pdf-export', expect.objectContaining({ method: 'PATCH', body: JSON.stringify(config) }))
  })

  it('lists persisted batches before reopening a batch detail', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ batches: [] }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const { fetchBatches } = await import('./client')

    await expect(fetchBatches()).resolves.toEqual({ batches: [] })
    expect(fetchMock).toHaveBeenCalledWith('/trada/expenses/api/batches', expect.objectContaining({ credentials: 'include' }))
  })

  it('preserves exceptions returned by upload and resolved exceptions returned by reclassification', async () => {
    const uploadedException = { id: 'exception-1', batch_id: 'batch-1', batch_item_id: 'item-1', reason: '待确认', candidates: [], matched_keywords: [], item_type_candidates: [], status: 'open', resolved_category: null, resolved_by: null, resolved_at: null, created_at: '2026-07-13T00:00:00.000Z' }
    const item = { id: 'item-1', batch_id: 'batch-1', kind: 'invoice' as const, original_filename: 'invoice.pdf', extracted_text_excerpt: '', classification_category: '交通费', classification_status: 'confirmed' as const, paired_item_id: null, sort_order: 0, created_at: '2026-07-13T00:00:00.000Z', updated_at: '2026-07-13T00:00:00.000Z' }
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => new Response(JSON.stringify(String(input).endsWith('/items') ? { items: [item], exceptions: [uploadedException] } : { item, resolvedException: { ...uploadedException, status: 'resolved', resolved_category: '交通费' } }), { status: 200 }))
    vi.stubGlobal('fetch', fetchMock)
    const { reclassifyItem, uploadBatchItems } = await import('./client')

    await expect(uploadBatchItems('batch-1', [new File(['invoice'], 'invoice.pdf', { type: 'application/pdf' })])).resolves.toMatchObject({ items: [item], exceptions: [uploadedException] })
    await expect(reclassifyItem('batch-1', 'item-1', '交通费')).resolves.toMatchObject({ item, resolvedException: { id: uploadedException.id, status: 'resolved' } })
  })

  it('downloads batch exports and expires the session on a 401', async () => {
    const fetchMock = vi.fn(async () => new Response(new TextEncoder().encode('spreadsheet'), {
      status: 200,
      headers: { 'Content-Type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' },
    }))
    vi.stubGlobal('fetch', fetchMock)
    const { downloadBatchExport, SESSION_EXPIRED_EVENT } = await import('./client')
    const download = await downloadBatchExport('batch-1', 'xlsx')
    expect(download.type).toBe('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    await expect(download.text()).resolves.toBe('spreadsheet')
    expect(fetchMock).toHaveBeenCalledWith('/trada/expenses/api/batches/batch-1/export.xlsx', expect.objectContaining({ credentials: 'include' }))
    const listener = vi.fn()
    window.addEventListener(SESSION_EXPIRED_EVENT, listener)
    try { fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ message: '请先登录 PassAuth' }), { status: 401 })); await expect(downloadBatchExport('batch-1', 'pdf')).rejects.toMatchObject({ status: 401 }) }
    finally { window.removeEventListener(SESSION_EXPIRED_EVENT, listener) }
    expect(listener).toHaveBeenCalledTimes(1)
  })
})
