import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from './createApp.js'
import { createRepository, type Repository } from './repository.js'
import { createExpensesApiTestFixture } from '../tests/fixtures/createAppTestFixture.js'

describe('Expenses API', { timeout: 30_000 }, () => {
  let directory = ''; let repository: Repository
  const { testServers, app, pdf, chinesePdf, directOverlayPdf } = createExpensesApiTestFixture(() => ({ directory, repository }))
  beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), 'expenses-')); repository = createRepository({ sqlitePath: join(directory, 'rules.sqlite') }) })
  afterEach(async () => { await testServers.closeAll(); vi.restoreAllMocks(); vi.unstubAllGlobals(); repository.close(); await rm(directory, { force: true, recursive: true }) })

  it('requires PassAuth and recovers browser navigation', async () => {
    await request(await testServers.listen(createApp(repository, { platformAuthMode: 'required' }))).get('/api/rules/state').expect(401, { message: '请先登录 PassAuth' })
    const response = await request(await testServers.listen(createApp(repository, { platformAuthMode: 'required' }))).get('/api/rules/state').set('Accept', 'text/html').expect(302)
    expect(response.headers.location).toBe('/trada/login?next=%2Ftrada%2Fexpenses%2F')
  })

  it('returns the standard unauthenticated JSON for an invalid PassAuth session cookie', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ message: '请先登录 PassAuth' }), { status: 401 })))
    const response = await request(await testServers.listen(createApp(repository, {
      platformAuthMode: 'required',
      platformAuthVerifyUrl: 'http://passauth.test',
      internalPlatformToken: 'internal-token',
      platformSessionCookieName: 'passauth_test',
    })))
      .get('/api/rules/state')
      .set('Cookie', 'passauth_test=deadbeef')
      .expect(401, { message: '请先登录 PassAuth' })

    expect(response.body).toEqual({ message: '请先登录 PassAuth' })
  })

  it('rejects a PassAuth session without a Expenses grant', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ message: '请先修改临时密码' }), { status: 403 })))
    await request(await testServers.listen(createApp(repository, {
      platformAuthMode: 'required',
      platformAuthVerifyUrl: 'http://passauth.test',
      internalPlatformToken: 'internal-token',
      platformSessionCookieName: 'passauth_test',
    })))
      .get('/api/rules/state')
      .set('Cookie', 'passauth_test=temporary-password-session')
      .expect(403, { message: '当前账号无权访问该模块' })
  })

  it('verifies the explicit Expenses module grant before attaching the actor', async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({
      access: {
        accountId: 'a-1',
        username: 'operator',
        displayName: 'Operator',
        isPlatformAdmin: false,
        moduleKey: 'expenses',
      },
    }), { status: 200, headers: { 'content-type': 'application/json' } }))
    vi.stubGlobal('fetch', fetchMock)

    await request(await testServers.listen(createApp(repository, {
      platformAuthMode: 'required',
      platformAuthVerifyUrl: 'http://passauth.test',
      platformSessionCookieName: 'passauth_test',
      storageDir: join(directory, 'uploads'),
    })))
      .get('/api/rules/state')
      .set('Cookie', 'passauth_test=granted-session')
      .expect(200)

    expect(String(fetchMock.mock.calls[0]?.[0])).toBe('http://passauth.test/internal/passauth/module-access/expenses')
  })

  it('returns Seal-compatible gateway failure and logs verifier infrastructure failures', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => {
      throw new Error('upstream unavailable')
    }))
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined)
    await request(await testServers.listen(createApp(repository, {
      platformAuthMode: 'required',
      platformAuthVerifyUrl: 'http://passauth.test',
      internalPlatformToken: 'internal-token',
      platformSessionCookieName: 'passauth_test',
    })))
      .get('/api/rules/state')
      .set('Cookie', 'passauth_test=session-token')
      .expect(502, { message: 'PassAuth 模块访问校验失败' })

    expect(log).toHaveBeenCalledWith(expect.stringContaining('expenses.passauth_session_verification_failed'))
  })

  it('saves keyword-free categories, validates, exports/imports, tests, and audits custom rules', async () => {
    const api = request(await testServers.listen(app()))
    await api.put('/api/rules/categories').send({ name: '自定义费用', form: '费用报销', note: 'note' }).expect(200)
    const state = await api.get('/api/rules/state').expect(200)
    expect(state.body.categories).toContainEqual(expect.objectContaining({ name: '自定义费用', is_custom: true }))
    expect(state.body.categories.find((category: { name: string }) => category.name === '自定义费用')).not.toHaveProperty('keywords')
    expect(state.body).not.toHaveProperty('ambiguous_item_rules')
    await api.put('/api/rules/categories').send({ name: '待人工确认' }).expect(400)
    await api.put('/api/rules/categories').send({ name: 'bad/name' }).expect(400)
    await api.put('/api/rules/categories').send({ name: '通讯费', original_name: '通讯费', form: '付款申请' }).expect(200)
    await api.delete(`/api/rules/categories/${encodeURIComponent('通讯费')}`).expect(400)
    const custom = await api.get('/api/rules/export/current').expect(200)
    expect(custom.headers['content-disposition']).toContain('attachment')
    expect(JSON.parse(custom.text)).toMatchObject({
      categories: expect.arrayContaining([expect.objectContaining({ name: '自定义费用' })]),
      item_types: expect.arrayContaining([expect.objectContaining({ key: '高速费', default_category: '交通费', keywords: ['通行费'] })]),
    })
    await api.post('/api/rules/import').send(JSON.parse(custom.text)).expect(200)
    const result = await api.post('/api/rules/test').attach('file', await chinesePdf('快递服务'), 'x.pdf').expect(200)
    expect(result.body.result.category).toBe('快递费')
    const audit = await api.get('/api/audit').expect(200)
    expect(audit.body.audit).toEqual(expect.arrayContaining([expect.objectContaining({ action: 'category_saved', actorAuthUserId: 'a-1' }), expect.objectContaining({ action: 'rules_backup_imported' })]))
    await api.delete('/api/rules/categories/自定义费用').expect(200)
  })

  it('tests rules from PDF contents instead of trusting the uploaded filename', async () => {
    const ocrPage = vi.fn(async () => 'OCR should not run')
    const api = request(await testServers.listen(createApp(repository, {
      storageDir: join(directory, 'uploads'),
      authOverride: { authUserId: 'a-1', username: 'operator', displayName: 'Operator', isPlatformAdmin: true },
      ocrPage,
    })))
    const tested = await api.post('/api/rules/test')
      .attach('file', await chinesePdf('电子发票 项目名称 餐饮服务'), '乱码_9f0a7b.pdf')
      .expect(200)

    expect(tested.body).toMatchObject({
      extraction: { method: 'pdf_text' },
      result: { category: '招待费', matched_keywords: ['餐饮服务'] },
    })
    expect(ocrPage).not.toHaveBeenCalled()
    expect(tested.body.extracted_text_preview).toContain('餐饮服务')
  })

  it('classifies invoice item text recovered from a direct Unicode overlay', async () => {
    const ocrPage = vi.fn(async () => 'OCR should not run')
    const overlayApp = createApp(repository, {
      storageDir: join(directory, 'uploads'),
      authOverride: { authUserId: 'a-1', username: 'operator', displayName: 'Operator', isPlatformAdmin: true },
      ocrPage,
    })
    const tested = await request(await testServers.listen(overlayApp)).post('/api/rules/test')
      .attach('file', await directOverlayPdf('电子发票 项目名称 *餐饮服务*餐费 662.26 价税合计 ￥702.00'), '覆盖流发票.pdf')
      .expect(200)

    expect(ocrPage).not.toHaveBeenCalled()
    expect(tested.body).toMatchObject({
      extraction: { method: 'pdf_text' },
      result: { category: '招待费', matched_keywords: expect.arrayContaining(['餐饮服务']) },
    })
  })

  it('falls back to OCR when embedded invoice text contains headers but loses the item row', async () => {
    const ocrPage = vi.fn(async () => '项目名称 *餐饮服务*餐费 662.26 价税合计 ￥702.00')
    const ocrApp = createApp(repository, {
      storageDir: join(directory, 'uploads'),
      authOverride: { authUserId: 'a-1', username: 'operator', displayName: 'Operator', isPlatformAdmin: true },
      ocrPage,
    })
    const headerOnly = [
      '电子发票（普通发票）',
      '项目名称 规格型号 单位 数量 单价 金额 税率/征收率 税额',
      '发票号码：',
      '开票日期：',
      '购买方 统一社会信用代码/纳税人识别号：',
      '销售方 统一社会信用代码/纳税人识别号：',
      '合计',
      '价税合计（大写）（小写）',
      '开票人：',
    ].join('\n')

    const tested = await request(await testServers.listen(ocrApp)).post('/api/rules/test')
      .attach('file', await chinesePdf(headerOnly), '明细文本丢失.pdf')
      .expect(200)

    expect(ocrPage).toHaveBeenCalledOnce()
    expect(tested.body).toMatchObject({
      extraction: { method: 'ocr' },
      result: { category: '招待费', matched_keywords: expect.arrayContaining(['餐饮服务']) },
    })
  })

  it('falls back to OCR for an image-only PDF in both rule testing and batch upload', async () => {
    const ocrPage = vi.fn(async () => '电子发票 项目名称 餐饮服务')
    const ocrApp = createApp(repository, {
      storageDir: join(directory, 'uploads'),
      authOverride: { authUserId: 'a-1', username: 'operator', displayName: 'Operator', isPlatformAdmin: true },
      ocrPage,
    })
    const api = request(await testServers.listen(ocrApp))
    const imageOnlyPdf = await pdf()

    const tested = await api.post('/api/rules/test').attach('file', imageOnlyPdf, '随机乱码.pdf').expect(200)
    expect(tested.body).toMatchObject({ extraction: { method: 'ocr' }, result: { category: '招待费' } })

    const truncatedTest = await api.post('/api/rules/test').attach('file', await pdf('', 4), '多页扫描.pdf').expect(200)
    expect(truncatedTest.body).toMatchObject({
      extraction: { method: 'ocr', pages_processed: 3, pages_total: 4, truncated: true },
      result: { category: '待人工确认', status: '待确认', confidence: '低', candidates: ['招待费'], reason: '扫描 PDF 共 4 页，仅识别前 3 页，需要人工确认' },
    })

    const batchId = (await api.post('/api/batches').send({ title: 'OCR 回退' }).expect(201)).body.batch.id as string
    const uploaded = await api.post(`/api/batches/${batchId}/items`).attach('files', imageOnlyPdf, '随机乱码.pdf').expect(201)
    expect(uploaded.body.items[0]).toMatchObject({ classification_category: '招待费', classification_status: 'auto' })

    const truncated = await api.post(`/api/batches/${batchId}/items`).attach('files', await pdf('', 4), '多页扫描.pdf').expect(201)
    expect(truncated.body.items[0]).toMatchObject({ classification_category: '待人工确认', classification_status: 'exception' })
    expect(truncated.body.exceptions[0].reason).toBe('扫描 PDF 共 4 页，仅识别前 3 页，需要人工确认')
    await api.put('/api/rules/item-types').send({ key: '扫描餐饮', default_category: '招待费', keywords: ['餐饮服务'] }).expect(200)
    const afterRuleChange = await api.get(`/api/batches/${batchId}`).expect(200)
    expect(afterRuleChange.body.items).toContainEqual(expect.objectContaining({ id: truncated.body.items[0].id, classification_category: '待人工确认', classification_status: 'exception' }))
    expect(afterRuleChange.body.exceptions).toContainEqual(expect.objectContaining({ id: truncated.body.exceptions[0].id, reason: '扫描 PDF 共 4 页，仅识别前 3 页，需要人工确认', status: 'open' }))
    expect(ocrPage).toHaveBeenCalled()
  })

  it('validates rule-test PDF uploads and reports OCR service failures honestly', async () => {
    const api = request(await testServers.listen(app()))
    await api.post('/api/rules/test').expect(400, { message: '请选择一个 PDF 文件' })
    await api.post('/api/rules/test').attach('file', Buffer.from('not a pdf'), 'bad.pdf').expect(400, { message: '文件不是有效 PDF：bad.pdf' })
    await api.post('/api/rules/test').attach('file', await pdf('invoice text'), 'one.pdf').attach('file', await pdf('invoice text'), 'two.pdf').expect(400, { message: '上传文件超过限制或格式无效' })
    await api.post('/api/rules/test').attach('file', Buffer.alloc(15 * 1024 * 1024 + 1), 'large.pdf').expect(400, { message: '上传文件超过限制或格式无效' })

    const failingApi = request(await testServers.listen(createApp(repository, {
      storageDir: join(directory, 'uploads'),
      authOverride: { authUserId: 'a-1', username: 'operator', displayName: 'Operator', isPlatformAdmin: true },
      ocrPage: async () => { throw new Error('worker failed') },
    })))
    await failingApi.post('/api/rules/test').attach('file', await pdf(), 'scan.pdf').expect(503, { message: 'OCR 服务暂时不可用，请稍后重试。' })
  })

  it('automatically classifies into a user-created category folder', async () => {
    const api = request(await testServers.listen(app()))
    await api.put('/api/rules/categories').send({ name: '客户活动', form: '费用报销' }).expect(200)

    const tested = await api.post('/api/rules/test').attach('file', await chinesePdf('客户活动'), 'activity.pdf').expect(200)
    expect(tested.body.result).toMatchObject({ category: '客户活动', reason: '匹配用户创建的分类文件夹：客户活动' })

    await api.put('/api/rules/categories').send({ name: '接待费', form: '费用报销' }).expect(400, { message: '“接待费”是已停用的旧分类，请使用“招待费”。' })

    await api.put('/api/rules/categories').send({ name: 'hospitality', form: '费用报销' }).expect(200)
    const batchId = (await api.post('/api/batches').send({ title: '自动文件夹分类' }).expect(201)).body.batch.id as string
    const uploaded = await api.post(`/api/batches/${batchId}/items`).attach('files', await pdf('hospitality invoice'), 'random.pdf').expect(201)
    expect(uploaded.body.items[0]).toMatchObject({ classification_category: 'hospitality', classification_status: 'auto' })
  })

  it('keeps a renamed built-in category in the existing rule flow instead of treating it as a user folder', async () => {
    const api = request(await testServers.listen(app()))
    await api.put('/api/rules/categories').send({ original_name: '招待费', name: '业务接待', form: '费用报销' }).expect(200)

    const tested = await api.post('/api/rules/test').attach('file', await chinesePdf('客户接待 住宿'), 'hotel.pdf').expect(200)
    expect(tested.body.result).toMatchObject({ category: '业务接待', reason: '业务用途关键词已确定分类：客户、接待' })
  })

  it('does not treat a superseded built-in category override as a user folder', async () => {
    repository.close()
    const sqlitePath = join(directory, 'rules.sqlite')
    const legacy = new DatabaseSync(sqlitePath)
    legacy.prepare('insert into custom_rule_categories (name, original_name, form, keywords_json, required_attachments_json, note, updated_at) values (?, ?, ?, ?, ?, ?, ?)').run('旧商务接待', '接待费', '费用报销', '[]', '[]', '', '2026-07-13T00:00:00.000Z')
    legacy.close()
    repository = createRepository({ sqlitePath })

    const tested = await request(await testServers.listen(app())).post('/api/rules/test').attach('file', await chinesePdf('客户接待 住宿 旧商务接待'), 'hotel.pdf').expect(200)
    expect(tested.body.result).toMatchObject({ category: '招待费', reason: '业务用途关键词已确定分类：客户、接待' })
  })

  it('imports legacy category keywords as custom item types', async () => {
    const api = request(await testServers.listen(app()))
    await api.post('/api/rules/import').send({
      categories: [{ name: '旧版分类', form: '费用报销', keywords: ['旧版关键词'], required_attachments: [] }],
    }).expect(200)
    expect((await api.get('/api/rules/state').expect(200)).body.item_types).toContainEqual(expect.objectContaining({
      key: '旧版分类', default_category: '旧版分类', keywords: ['旧版关键词'],
    }))
  })

  it('rejects imports with an excessive number of custom category folders', async () => {
    const categories = Array.from({ length: 501 }, (_, index) => ({ name: `自定义分类-${index}`, form: '费用报销' }))
    await request(await testServers.listen(app())).post('/api/rules/import').send({ categories }).expect(400, { message: '规则分类最多 500 个。' })
  })

  it('round-trips exported bundled keyword-suppression overrides', async () => {
    const api = request(await testServers.listen(app()))
    await api.post('/api/rules/import').send({
      categories: [{ name: '快递费', original_name: '快递费', form: '费用报销', keywords: ['内部快递专用'], required_attachments: [] }],
    }).expect(200)
    const exported = JSON.parse((await api.get('/api/rules/export/current').expect(200)).text)
    expect(exported.item_types).toContainEqual(expect.objectContaining({ key: '快递费', original_key: '快递费', keywords: [] }))

    await api.post('/api/rules/import').send(exported).expect(200)
    expect((await api.get('/api/rules/state').expect(200)).body.item_types).toContainEqual(expect.objectContaining({ key: '快递费', keywords: [] }))
  })

  it('never exposes stored PDF paths in batch API responses', async () => {
    const api = request(await testServers.listen(app()))
    const batchId = (await api.post('/api/batches').send({ title: '路径隔离' }).expect(201)).body.batch.id as string
    const uploaded = await api.post(`/api/batches/${batchId}/items`).attach('files', await pdf('courier'), 'courier.pdf').expect(201)
    const itemId = uploaded.body.items[0].id as string
    expect(uploaded.body.items[0]).not.toHaveProperty('stored_path')

    const detail = await api.get(`/api/batches/${batchId}`).expect(200)
    expect(detail.body.items[0]).not.toHaveProperty('stored_path')

    const reclassified = await api.patch(`/api/batches/${batchId}/items/${itemId}`).send({ classification_category: '快递费' }).expect(200)
    expect(reclassified.body.item).not.toHaveProperty('stored_path')

    const reordered = await api.patch(`/api/batches/${batchId}/items/reorder`).send({ order: [itemId] }).expect(200)
    expect(reordered.body.items[0]).not.toHaveProperty('stored_path')
  })

  it('bulk reclassifies automatic and pending invoices in one owned-batch transaction', async () => {
    const api = request(await testServers.listen(app()))
    await api.put('/api/rules/item-types').send({ key: 'Bulk taxi item', default_category: '交通费', keywords: ['BULKTAXI'] }).expect(200)
    const batchId = (await api.post('/api/batches').send({ title: '批量归类' }).expect(201)).body.batch.id as string
    const uploaded = await api.post(`/api/batches/${batchId}/items`)
      .attach('files', await pdf('BULKTAXI'), '交通发票.pdf')
      .attach('files', await pdf(), '待确认发票.pdf')
      .expect(201)
    const itemIds = uploaded.body.items.map((item: { id: string }) => item.id)
    expect(uploaded.body.items.map((item: { classification_status: string }) => item.classification_status).sort()).toEqual(['auto', 'exception'])

    const response = await api.patch(`/api/batches/${batchId}/items/category`).send({ item_ids: itemIds, category: '快递费' }).expect(200)
    expect(response.body.items).toEqual(expect.arrayContaining(itemIds.map((id: string) => expect.objectContaining({ id, classification_category: '快递费', classification_status: 'confirmed' }))))
    expect(response.body.exceptions).toContainEqual(expect.objectContaining({ batch_item_id: expect.any(String), status: 'resolved', resolved_category: '快递费' }))
    expect(response.body.items.every((item: Record<string, unknown>) => !('stored_path' in item))).toBe(true)
    expect(repository.listAudit()).toContainEqual(expect.objectContaining({ action: 'batch_items_reclassified', categoryName: '快递费', summary: expect.stringContaining(`报销批次 ${batchId}`) }))
    expect(repository.listAudit()).toContainEqual(expect.objectContaining({ summary: expect.stringContaining(itemIds[0]) }))

    const alreadyConfirmedId = itemIds[0] as string
    const db = new DatabaseSync(join(directory, 'rules.sqlite'))
    db.prepare('update expenses_batch_items set information_confirmed = 1 where id = ?').run(alreadyConfirmedId)
    db.close()
    const noOp = await api.patch(`/api/batches/${batchId}/items/category`).send({ item_ids: [alreadyConfirmedId], category: '快递费' }).expect(200)
    expect(noOp.body.items).toContainEqual(expect.objectContaining({ id: alreadyConfirmedId, classification_category: '快递费', information_confirmed: true }))

    await api.patch(`/api/batches/${batchId}/items/category`).send({ item_ids: [itemIds[0], 'not-in-this-batch'], category: '交通费' }).expect(404)
    const unchanged = await api.get(`/api/batches/${batchId}`).expect(200)
    expect(unchanged.body.items).toEqual(expect.arrayContaining(itemIds.map((id: string) => expect.objectContaining({ id, classification_category: '快递费' }))))

    const batchNoted = await api.patch(`/api/batches/${batchId}/items/note`).send({ item_ids: itemIds, note: '统一办公采购' }).expect(200)
    expect(batchNoted.body.items).toEqual(expect.arrayContaining(itemIds.map((id: string) => expect.objectContaining({ id, note: '统一办公采购' }))))
    expect(repository.listAudit()).toContainEqual(expect.objectContaining({ action: 'batch_items_note_updated', summary: expect.stringContaining(`报销批次 ${batchId}`) }))
    await api.patch(`/api/batches/${batchId}/items/note`).send({ item_ids: [itemIds[0], 'not-in-this-batch'], note: '不会写入' }).expect(404)
    await api.patch(`/api/batches/${batchId}/items/note`).send({ item_ids: itemIds, note: '超'.repeat(501) }).expect(400)
  })

  it('does not expose restore-default rule endpoints', async () => {
    const api = request(await testServers.listen(app()))
    await api.put('/api/rules/categories').send({
      name: '通讯费',
      original_name: '通讯费',
      form: '付款申请',
      note: '临时覆盖',
    }).expect(200)
    expect((await api.get('/api/rules/state').expect(200)).body.categories).toContainEqual(
      expect.objectContaining({ name: '通讯费', overridden: true }),
    )
    await api.post('/api/rules/categories/通讯费/reset').expect(404)
    await api.post(`/api/rules/item-types/${encodeURIComponent('快递费')}/reset`).expect(404)
  })
})
