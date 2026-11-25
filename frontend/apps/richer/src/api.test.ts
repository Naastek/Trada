import { afterEach, describe, expect, it, vi } from 'vitest'

function json(body: unknown, status = 200) { return Promise.resolve(new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } })) }
afterEach(() => { vi.unstubAllGlobals(); vi.unstubAllEnvs(); vi.resetModules() })

describe('Richer API adapter', () => {
  it('keeps the HTTP status for callers and hides technical response details from users', async () => {
    const fetch = vi.fn()
      .mockImplementationOnce(() => json({ message: '查询失败：SQLSTATE 08006' }, 503))
      .mockImplementationOnce(() => json({ message: '业务资料版本已更新，请刷新后重试' }, 409))
    vi.stubGlobal('fetch', fetch)
    const { richerApi } = await import('./api')

    await expect(richerApi.parties()).rejects.toMatchObject({ status: 503, message: '请求失败，请稍后重试。' })
    await expect(richerApi.parties()).rejects.toMatchObject({ status: 409, message: '业务资料版本已更新，请刷新后重试' })
  })

  it('broadcasts a session-expired event when a business request returns 401', async () => {
    vi.stubGlobal('fetch', vi.fn(() => json({ message: '请先登录 PassAuth' }, 401)))
    const listener = vi.fn()
    const { richerApi, RICHER_SESSION_EXPIRED_EVENT } = await import('./api')
    window.addEventListener(RICHER_SESSION_EXPIRED_EVENT, listener)

    await expect(richerApi.parties()).rejects.toMatchObject({ status: 401 })
    expect(listener).toHaveBeenCalledOnce()

    window.removeEventListener(RICHER_SESSION_EXPIRED_EVENT, listener)
  })
  it('uses the shared production API root when no local override exists', async () => {
    vi.stubGlobal('fetch', vi.fn(() => json({ parties: [] }))); const { richerApi, RICHER_API_ROOT } = await import('./api')
    expect(RICHER_API_ROOT).toBe('/trada/richer/api'); await richerApi.parties()
  })
  it('uses the production build API root and exact execution payload/header', async () => {
    vi.stubEnv('VITE_API_BASE_PATH', '/trada/richer/api'); const fetch = vi.fn(() => json({ execution: { id: 'e-1' } }, 201)); vi.stubGlobal('fetch', fetch)
    const { richerApi, RICHER_API_ROOT } = await import('./api'); expect(RICHER_API_ROOT).toBe('/trada/richer/api')
    await richerApi.createExecution({ dealId: 'd-1', purchaseContractId: 'pc-1', saleContractId: 'sc-1', executionDate: '2026-08-01', quantity: '1.000', reference: 'EX-1' }, 'idem-execution')
    expect(fetch).toHaveBeenCalledWith('/trada/richer/api/executions', expect.objectContaining({ method: 'POST', headers: expect.objectContaining({ 'Idempotency-Key': 'idem-execution' }), body: JSON.stringify({ dealId: 'd-1', purchaseContractId: 'pc-1', saleContractId: 'sc-1', executionDate: '2026-08-01', quantity: '1.000', reference: 'EX-1', idempotencyKey: 'idem-execution' }) }))
    const executionRequest = fetch.mock.calls[0] as unknown as [RequestInfo | URL, RequestInit]
    expect(new Headers(executionRequest[1].headers).get('Idempotency-Key')).toBe('idem-execution')
  })
  it('creates a customer-bound business with a product id instead of a client-supplied category', async () => {
    const fetch = vi.fn(() => json({ tradeDeal: { id: 'd-1' } }, 201)); vi.stubGlobal('fetch', fetch)
    const { richerApi } = await import('./api')
    await richerApi.createDeal({ customerGroupId: 'group-1', productId: 'prod-1' })
    expect(fetch).toHaveBeenCalledWith('/trada/richer/api/trade-deals', expect.objectContaining({ method: 'POST', body: expect.stringContaining('"productId":"prod-1"') }))
    expect((fetch.mock.calls[0] as unknown as [RequestInfo | URL, RequestInit])[1].body).not.toContain('"category"')
  })
  it('creates and updates business portfolios and includes the portfolio when creating a child business', async () => {
    const fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => init?.method === 'PATCH'
      ? json({ businessPortfolio: { id: 'bp-1', name: '华南现货', status: 'archived' } })
      : String(input).endsWith('/trade-deals') ? json({ tradeDeal: { id: 'd-1' } }, 201) : json({ businessPortfolio: { id: 'bp-1', name: '华南现货', status: 'active' } }, 201))
    vi.stubGlobal('fetch', fetch)
    const { richerApi } = await import('./api')
    await richerApi.createBusinessPortfolio({ customerGroupId: 'group-1', name: '华南现货' })
    await richerApi.updateBusinessPortfolio('bp-1', { name: '华南现货', status: 'archived' })
    await richerApi.createDeal({ customerGroupId: 'group-1', businessPortfolioId: 'bp-1', productId: 'prod-1' })
    expect(fetch).toHaveBeenNthCalledWith(1, '/trada/richer/api/business-portfolios', expect.objectContaining({ method: 'POST', body: JSON.stringify({ customerGroupId: 'group-1', name: '华南现货' }) }))
    expect(fetch).toHaveBeenNthCalledWith(2, '/trada/richer/api/business-portfolios/bp-1', expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ name: '华南现货', status: 'archived' }) }))
    expect(fetch).toHaveBeenNthCalledWith(3, '/trada/richer/api/trade-deals', expect.objectContaining({ method: 'POST', body: JSON.stringify({ customerGroupId: 'group-1', businessPortfolioId: 'bp-1', productId: 'prod-1' }) }))
  })
  it('serializes customer, product and month reporting filters', async () => {
    const fetch = vi.fn(() => json({ summary: { scope: 'global' } })); vi.stubGlobal('fetch', fetch)
    const { richerApi } = await import('./api')
    await richerApi.reporting({ customerPartyId: 'customer-1', productId: 'prod-1', month: '2026-08' })
    expect(fetch).toHaveBeenCalledWith('/trada/richer/api/reporting/summary?customerPartyId=customer-1&productId=prod-1&month=2026-08', expect.any(Object))
  })
  it('updates only the editable active-business fields', async () => {
    const fetch = vi.fn(() => json({ tradeDeal: { id: 'd-1' } })); vi.stubGlobal('fetch', fetch)
    const { richerApi } = await import('./api')
    await richerApi.updateDeal('d-1', { productId: 'prod-2', ownerAuthUserId: 'u-sales' })
    expect(fetch).toHaveBeenCalledWith('/trada/richer/api/trade-deals/d-1', expect.objectContaining({ method: 'PATCH', body: JSON.stringify({ productId: 'prod-2', ownerAuthUserId: 'u-sales' }) }))
  })
  it('deletes a business through the dedicated endpoint', async () => {
    const fetch = vi.fn(() => Promise.resolve(new Response(null, { status: 204 }))); vi.stubGlobal('fetch', fetch)
    const { richerApi } = await import('./api')
    await expect(richerApi.deleteDeal('d-1')).resolves.toBeUndefined()
    expect(fetch).toHaveBeenCalledWith('/trada/richer/api/trade-deals/d-1', expect.objectContaining({ method: 'DELETE' }))
  })
  it('reads, tests, and updates Qwen settings without inventing a client-side secret response', async () => {
    const fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => String(input).endsWith('/test')
      ? json({ connection: { ok: true, provider: 'qwen', model: 'qwen3.7-plus', checkedAt: '2026-08-12T00:00:00.000Z' } })
      : init?.method === 'PATCH'
        ? json({ apiSettings: { provider: 'qwen', configured: true, enabled: true, baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen3.7-plus', timeoutMs: 45000, source: 'system_settings', updatedAt: '2026-08-12T00:00:00.000Z', models: [{ id: 'qwen3-vl-flash', label: 'Qwen3-VL Flash', family: 'Qwen3-VL' }] } })
        : json({ apiSettings: { provider: 'qwen', configured: false, enabled: false, baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen3.8-max', timeoutMs: 45000, source: 'none', updatedAt: null, models: [{ id: 'qwen3-vl-flash', label: 'Qwen3-VL Flash', family: 'Qwen3-VL' }] } }))
    vi.stubGlobal('fetch', fetch)
    const { richerApi } = await import('./api')
    const payload = { enabled: true, apiKey: 'draft-secret-value', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen3.7-plus', timeoutMs: 45_000 }
    await expect(richerApi.apiSettings()).resolves.toMatchObject({ configured: false, models: [expect.objectContaining({ id: 'qwen3-vl-flash' })] })
    await expect(richerApi.testQwenSettings(payload)).resolves.toMatchObject({ ok: true })
    const updated = await richerApi.updateQwenSettings(payload)
    expect(updated).not.toHaveProperty('apiKey')
    expect(fetch).toHaveBeenNthCalledWith(1, '/trada/richer/api/settings/api', expect.any(Object))
    expect(fetch).toHaveBeenNthCalledWith(2, '/trada/richer/api/settings/api/qwen/test', expect.objectContaining({ method: 'POST', body: JSON.stringify(payload) }))
    expect(fetch).toHaveBeenNthCalledWith(3, '/trada/richer/api/settings/api/qwen', expect.objectContaining({ method: 'PATCH', body: JSON.stringify(payload) }))
  })
  it('uses the legal-contract envelope and purchase/sale contract payload', async () => {
    const fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => String(input).endsWith('/contract-recognitions')
      ? json({ recognition: { dealId: 'd-1', direction: 'purchase', fields: {}, directCosts: [], warnings: [], provider: 'qwen', model: 'qwen3.7-plus', matches: { ownEntityId: null, partyId: null, partyMatchStatus: 'unresolved' } } })
      : init?.method === 'POST'
        ? json({ legalContract: { id: 'lc-1' } }, 201)
        : json({ legalContracts: [{ id: 'lc-1', dealId: 'd-1', direction: 'purchase', partyId: 'p-s', contractNumber: 'PO-001', signedDate: null, createdAt: '2026-08-01T00:00:00Z' }] }))
    vi.stubGlobal('fetch', fetch); const { richerApi } = await import('./api')
    await expect(richerApi.legalContracts()).resolves.toHaveLength(1)
    const commercial = { ownEntityId: 'entity-1', partyId: 'customer-1', customerTitleId: 'title-1', currency: 'CNY' as const, quantity: '10.000', unitPrice: '100.000000', taxBasis: 'tax_inclusive' as const, taxRate: '13', priceBasis: 'delivered' as const, paymentDays: 30, executionStartDate: '2026-08-01', executionEndDate: '2026-08-31', directCosts: [{ label: '仓储费', amount: '100.00' }] }
    await richerApi.createLegalContract({ dealId: 'd-1', direction: 'sale', contractStructure: 'complete', contractNumber: 'SO-001', signedDate: '2026-08-02', ...commercial })
    expect(fetch).toHaveBeenNthCalledWith(1, '/trada/richer/api/legal-contracts', expect.any(Object))
    expect(fetch).toHaveBeenNthCalledWith(2, '/trada/richer/api/legal-contracts', expect.objectContaining({ method: 'POST', body: JSON.stringify({ dealId: 'd-1', direction: 'sale', contractStructure: 'complete', contractNumber: 'SO-001', signedDate: '2026-08-02', ...commercial }) }))
    await expect(richerApi.recognizeContract({ dealId: 'd-1', direction: 'purchase', documentType: 'quotation', contractText: '合同原文' })).resolves.toMatchObject({ provider: 'qwen' })
    expect(fetch).toHaveBeenNthCalledWith(3, '/trada/richer/api/contract-recognitions', expect.objectContaining({ method: 'POST', body: JSON.stringify({ dealId: 'd-1', direction: 'purchase', documentType: 'quotation', contractText: '合同原文' }) }))
    const contractFile = new File([new TextEncoder().encode('%PDF-contract')], '采购合同.pdf', { type: 'application/pdf' })
    await richerApi.recognizeContract({ dealId: 'd-1', direction: 'purchase', documentType: 'contract', file: contractFile })
    expect(fetch).toHaveBeenNthCalledWith(4, '/trada/richer/api/contract-recognitions', expect.objectContaining({ method: 'POST', body: expect.stringContaining('"mimeType":"application/pdf"') }))
    await richerApi.deleteLegalContract('lc-1')
    expect(fetch).toHaveBeenNthCalledWith(5, '/trada/richer/api/legal-contracts/lc-1', expect.objectContaining({ method: 'DELETE' }))
  })
  it('updates an editable contract draft through the dedicated PATCH endpoint', async () => {
    const fetch = vi.fn(() => json({ legalContract: { id: 'lc-1', contractNumber: 'PO-001-A', status: 'draft' } }))
    vi.stubGlobal('fetch', fetch)
    const { richerApi } = await import('./api')
    const payload = { contractNumber: 'PO-001-A', ownEntityId: 'entity-1', partyId: 'supplier-1', currency: 'CNY' as const, quantity: '100.000', quantityUnit: '吨', pricingMode: 'unit_price' as const, unitPrice: '100.000000', taxBasis: 'tax_inclusive' as const, taxRate: '13.00', priceBasis: 'delivered' as const, paymentDays: 30, executionStartDate: '2026-08-01', executionEndDate: '2026-08-31' }
    await expect(richerApi.updateDraftLegalContract('lc-1', payload)).resolves.toMatchObject({ contractNumber: 'PO-001-A', status: 'draft' })
    expect(fetch).toHaveBeenCalledWith('/trada/richer/api/legal-contracts/lc-1', expect.objectContaining({ method: 'PATCH', body: JSON.stringify(payload) }))
  })
  it('lists, creates, and deletes explicit back-to-back contract relationships', async () => {
    const fetch = vi.fn((_input: RequestInfo | URL, init?: RequestInit) => {
      if (init?.method === 'POST') return json({ contractLink: { id: 'cl-1', dealId: 'd-1', purchaseContractId: 'pc-1', saleContractId: 'sc-1' } }, 201)
      if (init?.method === 'DELETE') return Promise.resolve(new Response(null, { status: 204 }))
      return json({ contractLinks: [{ id: 'cl-1', dealId: 'd-1', purchaseContractId: 'pc-1', saleContractId: 'sc-1' }] })
    })
    vi.stubGlobal('fetch', fetch)
    const { richerApi } = await import('./api')
    await expect(richerApi.contractLinks()).resolves.toHaveLength(1)
    await richerApi.createContractLink({ purchaseContractId: 'pc-1', saleContractId: 'sc-1' })
    await richerApi.deleteContractLink('cl-1')
    expect(fetch).toHaveBeenNthCalledWith(1, '/trada/richer/api/contract-links', expect.any(Object))
    expect(fetch).toHaveBeenNthCalledWith(2, '/trada/richer/api/contract-links', expect.objectContaining({ method: 'POST', body: JSON.stringify({ purchaseContractId: 'pc-1', saleContractId: 'sc-1' }) }))
    expect(fetch).toHaveBeenNthCalledWith(3, '/trada/richer/api/contract-links/cl-1', expect.objectContaining({ method: 'DELETE' }))
  })
  it('appends relationship other costs and reconciles them with evidence', async () => {
    const fetch = vi.fn((input: RequestInfo | URL) => String(input).endsWith('/reconcile') ? json({ otherCost: { id: 'cost-1', status: 'reconciled' } }) : json({ otherCost: { id: 'cost-1', status: 'estimated' } }, 201))
    vi.stubGlobal('fetch', fetch)
    const { richerApi } = await import('./api')
    await richerApi.createOtherCost('link-1', { costType: 'freight', label: '8 月干线运费', currency: 'CNY', entryType: 'estimate', amount: '28000', occurredOn: '2026-08-05' }, 'estimate-1')
    await richerApi.reconcileOtherCost('cost-1', { actualAmount: '26480', occurredOn: '2026-09-02', fileName: '运费对账单.pdf', mimeType: 'application/pdf', base64: 'YWJj' }, 'actual-1')
    expect(fetch).toHaveBeenNthCalledWith(1, '/trada/richer/api/contract-links/link-1/other-costs', expect.objectContaining({ method: 'POST', headers: expect.objectContaining({ 'Idempotency-Key': 'estimate-1' }), body: JSON.stringify({ costType: 'freight', label: '8 月干线运费', currency: 'CNY', entryType: 'estimate', amount: '28000', occurredOn: '2026-08-05', idempotencyKey: 'estimate-1' }) }))
    expect(fetch).toHaveBeenNthCalledWith(2, '/trada/richer/api/other-costs/cost-1/reconcile', expect.objectContaining({ method: 'POST', headers: expect.objectContaining({ 'Idempotency-Key': 'actual-1' }), body: JSON.stringify({ actualAmount: '26480', occurredOn: '2026-09-02', fileName: '运费对账单.pdf', mimeType: 'application/pdf', base64: 'YWJj', idempotencyKey: 'actual-1' }) }))
  })
it('uses the exact freight, settlement and base64 document contracts', async () => {
    const fetch = vi.fn((input: RequestInfo | URL) => {
      if (String(input).endsWith('/freight-orders')) return json({ freightOrder: { id: 'f-1' } }, 201)
      if (String(input).includes('/confirm')) return json({ settlementPeriod: { id: 's-1' } })
      if (String(input).includes('/reopen')) return json({ settlementPeriod: { id: 's-1', status: 'reopened' } })
      if (String(input).includes('/adjustments')) return json({ settlementPeriod: { id: 's-1', adjustments: [] } }, 201)
      return json({ document: { id: 'doc-1' } }, 201)
    }); vi.stubGlobal('fetch', fetch); const { richerApi } = await import('./api')
    await richerApi.createFreightOrder({ carrierPartyId: 'p-t', reference: 'F-1', amount: '20.00', executionIds: ['e-1'] }, 'idem-freight')
    await richerApi.confirmSettlement('s-1', [{ executionId: 'e-1', confirmedAmount: '100.00' }], 'idem-settlement')
    await richerApi.reopenSettlement('s-1', '补充对账单')
    await richerApi.addAdjustment('s-1', { executionId: 'e-1', amount: '5.00', reason: '尾差' })
    await richerApi.uploadDocument({ fileName: 'contract.pdf', mimeType: 'application/pdf', base64: 'YWJj', linkedType: 'trade_deal', linkedId: 'd-1' })
    expect(fetch).toHaveBeenNthCalledWith(1, '/trada/richer/api/freight-orders', expect.objectContaining({ headers: expect.objectContaining({ 'Idempotency-Key': 'idem-freight' }), body: JSON.stringify({ carrierPartyId: 'p-t', reference: 'F-1', amount: '20.00', executionIds: ['e-1'], idempotencyKey: 'idem-freight' }) }))
    expect(fetch).toHaveBeenNthCalledWith(2, '/trada/richer/api/settlement-periods/s-1/confirm', expect.objectContaining({ headers: expect.objectContaining({ 'Idempotency-Key': 'idem-settlement' }), body: JSON.stringify({ lines: [{ executionId: 'e-1', confirmedAmount: '100.00' }], idempotencyKey: 'idem-settlement' }) }))
    expect(fetch).toHaveBeenNthCalledWith(3, '/trada/richer/api/settlement-periods/s-1/reopen', expect.objectContaining({ body: JSON.stringify({ reason: '补充对账单' }) }))
    expect(fetch).toHaveBeenNthCalledWith(4, '/trada/richer/api/settlement-periods/s-1/adjustments', expect.objectContaining({ body: JSON.stringify({ executionId: 'e-1', amount: '5.00', reason: '尾差' }) }))
    expect(fetch).toHaveBeenNthCalledWith(5, '/trada/richer/api/documents', expect.objectContaining({ body: JSON.stringify({ fileName: 'contract.pdf', mimeType: 'application/pdf', base64: 'YWJj', linkedType: 'trade_deal', linkedId: 'd-1' }) }))
    const freightRequest = fetch.mock.calls[0] as unknown as [RequestInfo | URL, RequestInit]
    const settlementRequest = fetch.mock.calls[1] as unknown as [RequestInfo | URL, RequestInit]
    expect(new Headers(freightRequest[1].headers).get('Idempotency-Key')).toBe('idem-freight')
    expect(new Headers(settlementRequest[1].headers).get('Idempotency-Key')).toBe('idem-settlement')
  })
  it('fails closed when an envelope is invalid', async () => {
    vi.stubGlobal('fetch', vi.fn(() => json({ parties: {} }))); const { richerApi, ApiError } = await import('./api')
    await expect(richerApi.parties()).rejects.toBeInstanceOf(ApiError)
  })
})

it('cancels sibling bootstrap reads on failure and propagates caller cancellation', async () => {
  const signals: AbortSignal[] = []
  const fetch = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).endsWith('/bootstrap')) return json({ actor: {}, capabilities: {}, businessPortfolios: [], currencies: [], taxBasisRequired: true })
    if (init?.signal) signals.push(init.signal)
    if (String(input).endsWith('/reporting/summary')) return json({ message: 'Unavailable' }, 503)
    return new Promise<Response>((_resolve, reject) => init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')), { once: true }))
  })
  vi.stubGlobal('fetch', fetch)
  const { richerApi } = await import('./api')
  await expect(richerApi.bootstrap()).rejects.toMatchObject({ status: 503 })
  expect(signals.length).toBeGreaterThan(10)
  expect(signals.every(signal => signal.aborted)).toBe(true)
  const controller = new AbortController(); controller.abort()
  const count = fetch.mock.calls.length
  await expect(richerApi.bootstrap(controller.signal)).rejects.toMatchObject({ name: 'AbortError' })
  expect(fetch).toHaveBeenCalledTimes(count)
})
