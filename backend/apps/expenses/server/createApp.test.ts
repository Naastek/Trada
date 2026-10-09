import { createHash } from 'node:crypto'
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import fontkit from '@pdf-lib/fontkit'
import ExcelJS from 'exceljs'
import express from 'express'
import { PDFDict, PDFDocument, PDFName, PDFString, StandardFonts } from 'pdf-lib'
import { PDFParse } from 'pdf-parse'
import request from 'supertest'
import sharp from 'sharp'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { assertBatchUploadTotalSize, createApp, createBatchUpload, extractInvoiceAmountCents, extractInvoiceIdentity, MAX_REQUEST_UPLOAD_BYTES, recognizeInvoiceAmount, validateFeishuMappingTarget } from './createApp.js'
import { HttpError } from './httpError.js'
import { createRepository, type Repository } from './repository.js'
import { createTestServerRegistry } from './testServer.js'

describe('Expenses API', { timeout: 30_000 }, () => {
  const testServers = createTestServerRegistry()
  let directory = ''; let repository: Repository
  beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), 'expenses-')); repository = createRepository({ sqlitePath: join(directory, 'rules.sqlite') }) })
  afterEach(async () => { await testServers.closeAll(); vi.restoreAllMocks(); vi.unstubAllGlobals(); repository.close(); await rm(directory, { force: true, recursive: true }) })
  const app = (authUserId = 'a-1', isPlatformAdmin = true) => createApp(repository, { storageDir: join(directory, 'uploads'), authOverride: { authUserId, username: 'operator', displayName: 'Operator', isPlatformAdmin }, ocrPage: async () => '', now: () => new Date('2026-07-16T16:30:00.000Z') })
  async function pdf(text = '', pages = 1) {
    const document = await PDFDocument.create()
    const font = text ? await document.embedFont(StandardFonts.Helvetica) : undefined
    for (let index = 0; index < pages; index += 1) {
      const page = document.addPage()
      if (text) page.drawText(text, { x: 30, y: 700, font })
    }
    return Buffer.from(await document.save())
  }
  async function pdfPages(texts: string[]) {
    const document = await PDFDocument.create()
    const font = await document.embedFont(StandardFonts.Helvetica)
    for (const text of texts) {
      const page = document.addPage()
      page.drawText(text, { x: 30, y: 700, font })
    }
    return Buffer.from(await document.save())
  }
  async function chinesePdf(text: string) {
    const document = await PDFDocument.create()
    document.registerFontkit(fontkit)
    const font = await document.embedFont(await readFile(join(import.meta.dirname, 'assets/NotoSansCJKsc-Regular.otf')), { subset: true })
    document.addPage().drawText(text, { x: 30, y: 700, font })
    return Buffer.from(await document.save())
  }
  async function directOverlayPdf(text: string) {
    const source = await PDFDocument.create()
    source.registerFontkit(fontkit)
    const sourcePage = source.addPage()
    const font = await source.embedFont(await readFile(join(import.meta.dirname, 'assets/NotoSansCJKsc-Regular.otf')), { subset: true })
    sourcePage.drawText('电子发票 项目名称 规格型号 单位 数量 单价 金额 税率/征收率 税额', { x: 30, y: 700, font })
    const document = await PDFDocument.load(await source.save())
    const page = document.getPages()[0]!
    const fonts = document.context.lookup(page.node.Resources().get(PDFName.of('Font')), PDFDict)
    const fontName = fonts.keys()[0]!.decodeText()
    const utf16 = Buffer.alloc(text.length * 2)
    Array.from(text).forEach((character, index) => utf16.writeUInt16BE(character.charCodeAt(0), index * 2))
    const stream = document.context.flateStream(Buffer.concat([Buffer.from(`BT /${fontName} 10 Tf (`), utf16, Buffer.from(') Tj ET')]))
    page.node.addContentStream(document.context.register(stream))
    return Buffer.from(await document.save())
  }
  async function gbkRailwayOverlayPdf() {
    const document = await PDFDocument.create()
    const page = document.addPage([595, 397])
    const descriptor = document.context.register(document.context.obj({ Type: PDFName.of('FontDescriptor'), FontName: PDFName.of('SimSun'), Flags: 4, FontBBox: [0, -200, 1000, 900], ItalicAngle: 0, Ascent: 859, Descent: -141, CapHeight: 859, StemV: 80 }))
    const cidSystemInfo = document.context.obj({ Registry: PDFString.of('Adobe'), Ordering: PDFString.of('GB1'), Supplement: 5 })
    const descendant = document.context.register(document.context.obj({ Type: PDFName.of('Font'), Subtype: PDFName.of('CIDFontType2'), BaseFont: PDFName.of('SimSun'), CIDSystemInfo: cidSystemInfo, FontDescriptor: descriptor, DW: 1000 }))
    const font = document.context.register(document.context.obj({ Type: PDFName.of('Font'), Subtype: PDFName.of('Type0'), BaseFont: PDFName.of('SimSun'), Encoding: PDFName.of('GBK-EUC-H'), DescendantFonts: [descendant] }))
    page.node.set(PDFName.of('Resources'), document.context.obj({ Font: document.context.obj({ FoxitGbk: font }) }))
    const lines = [
      [350, 'b5e7d7d3b7a2c6b1a3a8ccfac2b7b5e7d7d3bfcdc6b1a3a9'],
      [320, 'b7a2c6b1bac5c2eb3a3236343239313231303530303033343532333735'],
      [280, 'bababfda20473130343220b3a4c9b3c4cf203036b3b5313643bac520b6feb5c8d7f9'],
      [240, 'c6b1bcdb3a3231322e3030'],
      [180, 'b5e7d7d3bfcdc6b1bac53a32313035303734303836303732343932343735303932303236'],
      [120, 'c2f2c6b1c7ebb5bd313233303620b7a2bbf5c7ebb5bd3935333036'],
    ] as const
    const stream = document.context.flateStream(Buffer.concat(lines.flatMap(([y, hex]) => [Buffer.from(`BT /FoxitGbk 14 Tf 0 Tr 1 0 0 1 30 ${y} Tm [`), Buffer.from('('), Buffer.from(hex, 'hex'), Buffer.from(')] TJ ET\n')])) )
    page.node.addContentStream(document.context.register(stream))
    return Buffer.from(await document.save())
  }

  it('accepts authenticated Feishu event challenges before PassAuth middleware', async () => {
    const integration = {
      verifyEvent: vi.fn((body: unknown) => body as Record<string, unknown>),
      queueEvent: vi.fn(),
      processQueuedEvent: vi.fn(),
      refreshSubmittedStatuses: vi.fn(),
      listInbox: vi.fn(() => [{ id: 'submission-1', batchId: 'batch-1', status: 'pending' }]),
    }
    const eventApp = createApp(repository, { storageDir: join(directory, 'uploads'), feishuIntegration: integration as never, authOverride: { authUserId: 'unused', username: 'unused', displayName: 'Unused', isPlatformAdmin: false } })

    await request(await testServers.listen(eventApp)).post('/api/integrations/feishu/events').send({ token: 'valid', challenge: 'challenge-value' }).expect(200, { challenge: 'challenge-value' })
    expect(integration.queueEvent).not.toHaveBeenCalled()

    const queued = { id: 'event-1' }
    integration.queueEvent.mockReturnValueOnce(queued)
    await request(await testServers.listen(eventApp)).post('/api/integrations/feishu/events').send({ token: 'valid', event: { instance_code: 'instance-1' } }).expect(200, { code: 0 })
    expect(integration.queueEvent).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(integration.processQueuedEvent).toHaveBeenCalledWith(queued))

    await request(await testServers.listen(eventApp)).get('/api/feishu/inbox').expect(200, { approvals: [{ id: 'submission-1', batchId: 'batch-1', status: 'pending' }] })
    expect(integration.listInbox).toHaveBeenCalledWith(expect.objectContaining({ authUserId: 'unused' }))
  })


  it('routes receipt reconciliation through the authenticated actor without a new submit payload', async () => {
    const reconcileSubmission = vi.fn(async () => ({ status: 'unknown', duplicate: true }))
    const receiptApp = createApp(repository, { storageDir: join(directory, 'uploads'), feishuIntegration: { reconcileSubmission } as never, authOverride: { authUserId: 'owner', username: 'owner', displayName: 'Owner', isPlatformAdmin: false } })
    await request(await testServers.listen(receiptApp)).post('/api/batches/pending/feishu/reconcile').send({ authUserId: 'foreign' }).expect(200, { status: 'unknown', duplicate: true })
    expect(reconcileSubmission).toHaveBeenCalledWith('pending', expect.objectContaining({ authUserId: 'owner' }))
  })

  it('creates an editable revision only through the authenticated approval route', async () => {
    const createRevision = vi.fn(async () => ({ batchId: 'revision-batch-1' }))
    const revisionApp = createApp(repository, {
      storageDir: join(directory, 'uploads'),
      feishuIntegration: { createRevision } as never,
      authOverride: { authUserId: 'user-1', username: 'user', displayName: '张三', isPlatformAdmin: false },
    })

    await request(await testServers.listen(revisionApp)).post('/api/feishu/approvals/submission-1/revision').expect(200, { batchId: 'revision-batch-1' })
    expect(createRevision).toHaveBeenCalledWith('submission-1', expect.objectContaining({ authUserId: 'user-1' }))
  })

  it('forwards an explicit Feishu event connection to verification and queueing', async () => {
    const queued = { id: 'north-event-1' }
    const integration = {
      verifyEvent: vi.fn((body: unknown) => body as Record<string, unknown>),
      queueEvent: vi.fn(() => queued),
      processQueuedEvent: vi.fn(),
    }
    const eventApp = createApp(repository, {
      storageDir: join(directory, 'uploads'),
      feishuIntegration: integration as never,
      authOverride: { authUserId: 'unused', username: 'unused', displayName: 'Unused', isPlatformAdmin: false },
    })
    const payload = { token: 'north-token', event: { instance_code: 'north-instance-1' } }

    await request(await testServers.listen(eventApp)).post('/api/integrations/feishu/events/north').send(payload).expect(200, { code: 0 })

    expect(integration.verifyEvent).toHaveBeenCalledWith(payload, 'north')
    expect(integration.queueEvent).toHaveBeenCalledWith(payload, 'north')
    await vi.waitFor(() => expect(integration.processQueuedEvent).toHaveBeenCalledWith(queued))
  })

  it('rejects a token for another Feishu connection instead of falling back to primary', async () => {
    const integration = {
      verifyEvent: vi.fn((body: unknown, connectionId: string) => {
        const token = typeof body === 'object' && body && 'token' in body ? body.token : undefined
        const expectedToken = connectionId === 'north' ? 'north-token' : 'primary-token'
        if (token !== expectedToken) throw new HttpError(401, '飞书事件校验失败')
        return body as Record<string, unknown>
      }),
      queueEvent: vi.fn(),
      processQueuedEvent: vi.fn(),
    }
    const eventApp = createApp(repository, {
      storageDir: join(directory, 'uploads'),
      feishuIntegration: integration as never,
      authOverride: { authUserId: 'unused', username: 'unused', displayName: 'Unused', isPlatformAdmin: false },
    })
    const payload = { token: 'primary-token', event: { instance_code: 'wrong-connection-instance' } }

    await request(await testServers.listen(eventApp)).post('/api/integrations/feishu/events/north').send(payload).expect(401, { message: '飞书事件校验失败' })

    expect(integration.verifyEvent).toHaveBeenCalledWith(payload, 'north')
    expect(integration.queueEvent).not.toHaveBeenCalled()
  })

  it('does not automatically remove submitted approval details when the inbox is opened', async () => {
    const actor = { authUserId: 'retention-user', username: 'retention-user', displayName: 'Retention user', isPlatformAdmin: false }
    const oldBatch = repository.createBatch('待清理的旧审批', actor)
    repository.beginBatchExport(oldBatch.id, actor.authUserId)
    repository.recordBatchFeishuSubmission(oldBatch.id, actor.authUserId, 'old-instance', actor)
    const removeStoredBatchFiles = vi.fn()
    const integration = {
      refreshSubmittedStatuses: vi.fn(),
      listInbox: vi.fn(() => []),
    }
    const retentionApp = createApp(repository, {
      storageDir: join(directory, 'uploads'),
      removeStoredBatchFiles,
      feishuIntegration: integration as never,
      authOverride: actor,
    })

    await request(await testServers.listen(retentionApp)).get('/api/feishu/inbox').expect(200, { approvals: [] })

    expect(repository.getBatch(oldBatch.id, actor.authUserId)).toBeDefined()
    expect(removeStoredBatchFiles).not.toHaveBeenCalled()
  })

  it('keeps every draft recoverable when bulk workbench file cleanup fails', async () => {
    const actor = { authUserId: 'bulk-user', username: 'bulk-user', displayName: 'Bulk user', isPlatformAdmin: false }
    const first = repository.createBatch('草稿一', actor)
    const second = repository.createBatch('草稿二', actor)
    const removeStoredBatchFiles = vi.fn().mockRejectedValueOnce(new Error('storage unavailable')).mockResolvedValueOnce(undefined)
    const bulkApp = createApp(repository, { storageDir: join(directory, 'uploads'), removeStoredBatchFiles, authOverride: actor })

    await request(await testServers.listen(bulkApp)).delete('/api/batches').expect(500)
    expect(repository.getBatch(first.id, actor.authUserId)?.status).toBe('deleting')
    expect(repository.getBatch(second.id, actor.authUserId)?.status).toBe('deleting')

    const response = await request(await testServers.listen(bulkApp)).delete('/api/batches').expect(200)
    expect(response.body.deleted).toHaveLength(2)
    expect(new Set(response.body.deleted)).toEqual(new Set([first.id, second.id]))
    expect(repository.getBatch(first.id, actor.authUserId)).toBeUndefined()
    expect(repository.getBatch(second.id, actor.authUserId)).toBeUndefined()
  })

  it('validates and forwards a Feishu OpenAPI submission', async () => {
    const submit = vi.fn().mockResolvedValue({ status: 'submitted', instanceCode: 'instance-1', duplicate: false, localAuditPending: false })
    vi.spyOn(repository, 'getBatchExportDetail').mockReturnValue({ batch: {} as never, items: [{ id: 'item-1', kind: 'invoice', paired_item_id: null } as never], attachments: [], exceptions: [] })
    const submitApp = createApp(repository, {
      storageDir: join(directory, 'uploads'),
      feishuIntegration: { submit } as never,
      authOverride: { authUserId: 'a-1', username: 'operator', displayName: 'Operator', isPlatformAdmin: false },
      now: () => new Date('2026-07-24T08:30:00.000Z'),
    })

    const pdfExportSettingsRevision = createHash('sha256').update(JSON.stringify(repository.getPdfExportSettings())).digest('hex')
    const definitionFingerprint = 'a'.repeat(64)
    await request(await testServers.listen(submitApp)).post('/api/batches/batch-1/feishu/submit').send({ connectionId: 'primary', batchUpdatedAt: 'v1', connectionRevision: 2, definitionFingerprint, feishuUserId: 'feishu-1', accountOptionId: '', accountBindingKey: 'account-v1', reimbursementPurpose: '  用于客户拜访  ', companyOptionId: 'company-1', pdfExportSettingsRevision, exportDate: '2026-07-24', reviewedItemIds: ['item-1'], connectSelections: { connect1: 'instance-approved' }, workflowValues: { businessType: 'daily-expense' } }).expect(200, { status: 'submitted', instanceCode: 'instance-1', duplicate: false, localAuditPending: false })
    expect(submit).toHaveBeenCalledWith('batch-1', expect.objectContaining({ authUserId: 'a-1' }), {
      batchUpdatedAt: 'v1',
      connectionId: 'primary',
      connectionRevision: 2,
      definitionFingerprint,
      feishuUserId: 'feishu-1',
      accountOptionId: '',
      accountBindingKey: 'account-v1',
      reimbursementPurpose: '用于客户拜访',
      companyOptionId: 'company-1',
      exportDate: '2026-07-24',
      pdfExportSettings: repository.getPdfExportSettings(),
      connectSelections: { connect1: 'instance-approved' },
      workflowValues: { businessType: 'daily-expense' },
    })
    await request(await testServers.listen(submitApp)).post('/api/batches/batch-1/feishu/submit').send({ connectionId: 'primary', batchUpdatedAt: 'v1', connectionRevision: 2, feishuUserId: 'feishu-1', accountOptionId: '', accountBindingKey: 'account-v1', reimbursementPurpose: '用'.repeat(501), pdfExportSettingsRevision, exportDate: '2026-07-24', reviewedItemIds: ['item-1'] }).expect(400, { message: '报销用途说明不能超过 500 字' })
    await request(await testServers.listen(submitApp)).post('/api/batches/batch-1/feishu/submit').send({ connectionId: 'primary', batchUpdatedAt: 'v1', connectionRevision: 2, feishuUserId: 'feishu-1', accountOptionId: '', accountBindingKey: 'account-v1', pdfExportSettingsRevision, exportDate: '2026-07-24', reviewedItemIds: [] }).expect(400, { message: '提交前必须逐张目视复核当前批次的全部发票' })
    await request(await testServers.listen(submitApp)).post('/api/batches/batch-1/feishu/submit').send({ connectionId: 'primary', batchUpdatedAt: 'v1', connectionRevision: 2, feishuUserId: 'feishu-1', accountOptionId: '', accountBindingKey: 'account-v1', pdfExportSettingsRevision: 'stale', exportDate: '2026-07-24' }).expect(409, { message: 'PDF 信息栏设置已变化，请重新预览后提交' })
    await request(await testServers.listen(submitApp)).post('/api/batches/batch-1/feishu/submit').send({ connectionId: 'primary', batchUpdatedAt: 'v1', connectionRevision: 2, feishuUserId: 'feishu-1', accountOptionId: '', accountBindingKey: 'account-v1', pdfExportSettingsRevision, exportDate: '2026-07-23' }).expect(409, { message: '报销导出日期已变化，请重新预览后提交' })
  })

  it('adds the effective PDF corner settings to the submission review preview', async () => {
    const preview = vi.fn().mockResolvedValue({ batchId: 'batch-1', batchUpdatedAt: 'v1', connectFields: [] })
    const previewApp = createApp(repository, {
      storageDir: join(directory, 'uploads'),
      feishuIntegration: { preview } as never,
      authOverride: { authUserId: 'a-1', username: 'operator', displayName: 'Operator', isPlatformAdmin: false },
      now: () => new Date('2026-07-24T08:30:00.000Z'),
    })

    const response = await request(await testServers.listen(previewApp)).get('/api/batches/batch-1/feishu/preview?connectionId=primary').expect(200)

    expect(response.body).toMatchObject({
      batchId: 'batch-1',
      exportDate: '2026-07-24',
      pdfExportSettingsRevision: expect.stringMatching(/^[a-f0-9]{64}$/u),
      pdfExportSettings: {
        separator: '/',
        fields: ['sequence', 'filename', 'category', 'amount'],
      },
    })
    expect(preview).toHaveBeenCalledWith('batch-1', expect.objectContaining({ authUserId: 'a-1' }), 'primary')
  })

  it('returns a clear retirement response for the former native-account sync endpoint', async () => {
    const syncApp = createApp(repository, {
      storageDir: join(directory, 'uploads'),
      authOverride: { authUserId: 'a-1', username: 'operator', displayName: 'Operator', isPlatformAdmin: false },
    })

    await request(await testServers.listen(syncApp)).post('/api/feishu/identity/native-account/sync').send({ connectionId: 'primary', serialId: '202607200008' }).expect(410, { message: '飞书原生收款账户同步已退役。请把审批控件改为“报销款收款账户”多行文本，并在报销工作台维护收款账户。' })
  })

  it('reads and updates only the current actor receipt account setting', async () => {
    const receiptAccountSetting = vi.fn().mockReturnValue({ value: '户名：\n收款人账号：\n收款人账号开户行：', configured: false, updatedAt: '' })
    const updateReceiptAccountSetting = vi.fn().mockReturnValue({ value: '户名：张三\n收款人账号：622200\n收款人账号开户行：中国工商银行', configured: true, updatedAt: '2026-07-24T08:00:00.000Z' })
    const settingApp = createApp(repository, {
      storageDir: join(directory, 'uploads'),
      feishuIntegration: { receiptAccountSetting, updateReceiptAccountSetting } as never,
      authOverride: { authUserId: 'a-1', username: 'operator', displayName: 'Operator', isPlatformAdmin: false },
    })

    await request(await testServers.listen(settingApp)).get('/api/feishu/receipt-account').expect(200, { setting: { value: '户名：\n收款人账号：\n收款人账号开户行：', configured: false, updatedAt: '' } })
    const value = '户名：张三\n收款人账号：622200\n收款人账号开户行：中国工商银行'
    await request(await testServers.listen(settingApp)).patch('/api/feishu/receipt-account').send({ value }).expect(200)

    expect(receiptAccountSetting).toHaveBeenCalledWith(expect.objectContaining({ authUserId: 'a-1' }))
    expect(updateReceiptAccountSetting).toHaveBeenCalledWith(value, expect.objectContaining({ authUserId: 'a-1' }))
  })

  it('reports setup readiness and blocks batch APIs until both user prerequisites are complete', async () => {
    const setupStatus = vi.fn().mockReturnValue({ ready: false, connectionConfigured: true, identityConfigured: false, receiptAccountConfigured: false, identity: null, receiptAccountUpdatedAt: '' })
    const assertUserSetupReady = vi.fn(() => { throw new HttpError(409, '请先绑定飞书账号后再使用报销工作台') })
    const setupApp = createApp(repository, {
      storageDir: join(directory, 'uploads'),
      feishuIntegration: { setupStatus, assertUserSetupReady } as never,
      authOverride: { authUserId: 'a-1', username: 'operator', displayName: 'Operator', isPlatformAdmin: false },
    })

    await request(await testServers.listen(setupApp)).get('/api/feishu/setup-status').expect(200, { ready: false, connectionConfigured: true, identityConfigured: false, receiptAccountConfigured: false, identity: null, receiptAccountUpdatedAt: '' })
    await request(await testServers.listen(setupApp)).get('/api/batches').expect(409, { message: '请先绑定飞书账号后再使用报销工作台' })
    expect(setupStatus).toHaveBeenCalledWith(expect.objectContaining({ authUserId: 'a-1' }))
    expect(assertUserSetupReady).toHaveBeenCalledWith(expect.objectContaining({ authUserId: 'a-1' }))
  })

  it('validates an administrator-selected Feishu mapping target against PassAuth access', async () => {
    const accounts = [
      { id: 'enabled-user', status: 'active', isPlatformAdmin: false, grants: [{ moduleKey: 'expenses', enabled: true }] },
      { id: 'closed-user', status: 'active', isPlatformAdmin: false, grants: [{ moduleKey: 'expenses', enabled: false }] },
      { id: 'disabled-user', status: 'disabled', isPlatformAdmin: true, grants: [] },
    ]
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ accounts }), { status: 200 })) as unknown as typeof fetch

    await expect(validateFeishuMappingTarget('enabled-user', { platformAuthBaseUrl: 'http://passauth.test', cookieHeader: 'passauth_session=test', fetchImpl })).resolves.toBeUndefined()
    await expect(validateFeishuMappingTarget('closed-user', { platformAuthBaseUrl: 'http://passauth.test', fetchImpl })).rejects.toThrow('尚未开通 Expenses')
    await expect(validateFeishuMappingTarget('disabled-user', { platformAuthBaseUrl: 'http://passauth.test', fetchImpl })).rejects.toThrow('有效的 Trada 用户')
    await expect(validateFeishuMappingTarget('missing-user', { platformAuthBaseUrl: 'http://passauth.test', fetchImpl })).rejects.toThrow('有效的 Trada 用户')
    expect(fetchImpl).toHaveBeenCalledWith(new URL('http://passauth.test/api/passauth/accounts'), expect.objectContaining({ headers: expect.objectContaining({ cookie: 'passauth_session=test' }) }))
  })

  it('only accepts the lowercase total when it matches the uppercase total on the 价税合计 line', () => {
    expect(extractInvoiceAmountCents('价税合计（大写）壹佰零肆元整（小写）￥104.00')).toBe(10400)
    expect(extractInvoiceAmountCents('价税合计（大写）柒佰零贰元整 （小写）¥702.00 税额 ￥39.74')).toBe(70200)
    expect(extractInvoiceAmountCents('价税合计（大写）壹仟贰佰叁拾肆元伍角陆分（小写）￥1,234.56')).toBe(123456)
    expect(extractInvoiceAmountCents('价 税 合 计（大 写）伍拾玖元壹角贰分（小 写）¥ 59.12')).toBe(5912)
    expect(extractInvoiceAmountCents('价税合计（大写）壹佰零伍元整（小写）￥104.00')).toBeNull()
    expect(extractInvoiceAmountCents('价税合计（小写）￥104.00 项目金额￥99.00 税额￥5.00')).toBeNull()
    expect(extractInvoiceAmountCents('金额 702.00 税额 ￥39.74')).toBeNull()
    expect(extractInvoiceAmountCents('总额: 1,234.56')).toBeNull()
    expect(extractInvoiceAmountCents('没有金额字段')).toBeNull()
    expect(recognizeInvoiceAmount('12306 客服提醒 票价 261.00')).toEqual({ amountCents: null, status: 'missing' })
    expect(recognizeInvoiceAmount('12306 出行提醒 G6102 票价 261.00')).toEqual({ amountCents: null, status: 'missing' })
    const sparseRailwayText = `12306 G6102 ${'铁路购票服务说明'.repeat(12)} 261.00`
    expect(recognizeInvoiceAmount(sparseRailwayText)).toEqual({ amountCents: null, status: 'missing' })
    expect(recognizeInvoiceAmount(`${sparseRailwayText} 48.00`)).toEqual({ amountCents: null, status: 'missing' })
    expect(recognizeInvoiceAmount(`12306 G6102 ${'铁路购票服务说明'.repeat(12)} 2026.07`)).toEqual({ amountCents: null, status: 'missing' })
    expect(recognizeInvoiceAmount(`12306 G6102 ${'铁路购票服务说明'.repeat(12)} 1.23`)).toEqual({ amountCents: null, status: 'missing' })
    expect(recognizeInvoiceAmount(`12306 G6102 ${'铁路购票服务说明'.repeat(12)} 20000.50`)).toEqual({ amountCents: null, status: 'missing' })
    const sparseDownloadedRailwayText = '12306 95306 :26319166100009690312 Shanghaihongqiao G1822 Shangqiu 2026 07 18 15:32 16 05C :373.00 5001021995****4073 :6610074086071995850862026 :91310112MACXFTQ993 :2026 07 25'
    expect(recognizeInvoiceAmount(sparseDownloadedRailwayText)).toEqual({ amountCents: 37_300, status: 'verified' })
    const foxitObjectOrderRailwayText = '电子发票（铁路电子客票） 发票号码26429121050003452375 汉口 G1042 长沙南 06车16C号 二等座 票价: 电子客票号2105074086072492475092026 买票请到12306 发货请到95306 212.00'
    expect(recognizeInvoiceAmount(foxitObjectOrderRailwayText)).toEqual({ amountCents: 21_200, status: 'verified' })
  })

  it.each([
    ['26000000000000000001.pdf', '12306 95306 :26000000000000000001 Shanghaihongqiao G1822 Shangqiu 16 05C :373.00 :6600000000000000000000001', 37_300],
    ['26000000000000000002.pdf', '12306 95306 :26000000000000000002 Shangqiu G861 Zhengzhoudong 03 09C :89.00 :6600000000000000000000002', 8_900],
    ['26000000000000000003.pdf', '12306 95306 :26000000000000000003 Changshanan G232 Nanchangxi 03 03C :37.50 :6600000000000000000000003', 3_750],
    ['26000000000000000004.pdf', '电子发票（铁路电子客票） 发票号码26000000000000000004 汉口 G1042 长沙南 06车16C号 二等座 票价: 电子客票号6600000000000000000000004 买票请到12306 发货请到95306 212.00', 21_200],
    ['26000000000000000005.pdf', '电子发票（铁路电子客票） 发票号码26000000000000000005 郑州东 G317 长沙南 16车12B号 二等座 票价: 电子客票号6600000000000000000000005 买票请到12306 发货请到95306 448.00', 44_800],
    ['26000000000000000006 2.pdf', '电子发票（铁路电子客票） 发票号码26000000000000000006 长沙南 G1370 上海虹桥 15车08D号 二等座 票价: 电子客票号6600000000000000000000006 买票请到12306 发货请到95306 570.00', 57_000],
    ['26000000000000000007.pdf', '电子发票（铁路电子客票） 发票号码26000000000000000007 长沙南 G1156 汉口 14车16D号 二等座 票价: 电子客票号6600000000000000000000007 买票请到12306 发货请到95306 202.00', 20_200],
  ])('recognizes the exact fare from downloaded railway variant %s', (_filename, text, expectedAmountCents) => {
    expect(recognizeInvoiceAmount(text)).toEqual({ amountCents: expectedAmountCents, status: 'verified' })
  })

  it('recognizes invoice totals below one yuan from financial-uppercase jiao and fen', () => {
    expect(extractInvoiceAmountCents('价税合计（大写）壹角贰分（小写）￥0.12')).toBe(12)
    expect(extractInvoiceAmountCents('价税合计（大写）贰分（小写）￥0.02')).toBe(2)
    expect(extractInvoiceAmountCents('价税合计（大写）壹角贰分（小写）￥.12')).toBe(12)
    expect(extractInvoiceAmountCents('价税合计（大写）壹角贰分（小写）￥0.13')).toBeNull()
  })

  it('recognizes totals when electronic invoice PDFs emit both labels before their values', () => {
    const extractedInPdfObjectOrder = [
      '价税合计（大写）',
      '（小写）',
      '备注 开票人：',
      '26442000006351521206',
      '¥548.90 ¥32.93',
      '伍佰捌拾壹圆捌角叁分',
      '¥581.83',
      '丁宁',
    ].join('\n')

    expect(extractInvoiceAmountCents(extractedInPdfObjectOrder)).toBe(58183)
    expect(extractInvoiceAmountCents(extractedInPdfObjectOrder.replace('¥581.83', '¥581.84'))).toBeNull()
    expect(extractInvoiceAmountCents('价税合计（大写）（小写） 66.73¥513.27¥66.73¥580.00 伍佰捌拾圆整')).toBe(58000)
    expect(extractInvoiceAmountCents('价税合计（大写）（小写） 846.93¥ 捌佰肆拾陆圆玖角叁分 838.54¥')).toBe(84693)
    expect(extractInvoiceAmountCents('价税合计（大写）（小写） 0.11¥0.01¥ 壹角贰分 0.12¥')).toBe(12)
  })

  it('uses the unique uppercase total when toll invoice PDFs omit the lowercase total', () => {
    const tollPdfObjectOrder = [
      '项目名称 车牌号 车辆类型 通行日期起 通行日期止 金额 税率/征收率 税额',
      '合计',
      '价税合计（大写）（小写）',
      '备注 开票人：',
      '20260701000123456789',
      '叁圆捌角整',
    ].join('\n')

    expect(extractInvoiceAmountCents(tollPdfObjectOrder)).toBe(380)
    expect(recognizeInvoiceAmount(tollPdfObjectOrder)).toEqual({ amountCents: 380, status: 'uppercase_verified' })
    expect(extractInvoiceAmountCents(tollPdfObjectOrder.replace('叁圆捌角整', '叁圆捌角整 肆圆整'))).toBeNull()
    expect(extractInvoiceAmountCents(tollPdfObjectOrder.replace('通行日期止', '开票日期'))).toBeNull()
    expect(extractInvoiceAmountCents(tollPdfObjectOrder.replace('叁圆捌角整', '壹亿零壹元整'))).toBeNull()
  })

  it('recovers toll totals from the constrained OCR table when the uppercase total is unreadable', () => {
    const taxExempt = [
      '电子发票（普通发票） 通行费',
      '项目名称 车牌号 车辆类型 通行日期起 通行日期止 金额 税率/征收率 税额',
      '*生产生活服务*代收通行费 沪ACM6892 客车 20260731 20260731 27. 55 不征税',
      '合计 妇7.55',
    ].join('\n')
    const taxed = [
      '电子发票（普通发票） 通行费',
      '项目名称 车牌号 车辆类型 通行日期起 通行日期止 金额 税率/征收率 税额',
      '*生产生活服务*通行费 沪ACM5892 客车 20260727 20260727 6. 08 3% 0. 18',
      '合计 6. 08 ¥0. 18',
    ].join('\n')
    const taxExemptWithReadableTotal = [
      '电子发票（普通发票） 通行费',
      '项目名称 车牌号 车辆类型 通行日期起 通行日期止 金额 税率/征收率 税额',
      '*生产生活服务*代收通行费 沪ACM6892 客车 20260802 20260803 19.41 不征税',
      '合计 #19.41',
    ].join('\n')
    const mergedTaxExemptOcr = [
      '电子发票（普通发票） 通行费',
      '项目名称 车牌号 车辆类型 通行日期起 通行日期止 金额 税率/征收率 税额',
      '价税合计（大写） （小写）',
      '*生产生活服务*代收通行费 沪ACM6892 客车 20260802 20260803 19.41 不征税目合计 #19.41 +',
    ].join('\n')
    const spacedTaxedOcr = [
      '电子发票（普通发票） 通行费',
      '项目名称 车牌号 车辆类型 通行日期起 通行日期止 金额 税率/征收率 税额',
      '价税合计（大写） （小写）',
      '合 计',
      '*生产生活服务*通行费 沪ACM5892 客车 20260727 20260727 6. 08 3% 0. 18',
      '合计 6. 08 y0. 18',
    ].join('\n')

    expect(recognizeInvoiceAmount(taxExempt)).toEqual({ amountCents: 2755, status: 'verified' })
    expect(recognizeInvoiceAmount(taxed)).toEqual({ amountCents: 626, status: 'verified' })
    expect(recognizeInvoiceAmount(taxExemptWithReadableTotal)).toEqual({ amountCents: 1941, status: 'verified' })
    expect(recognizeInvoiceAmount(mergedTaxExemptOcr)).toEqual({ amountCents: 1941, status: 'verified' })
    expect(recognizeInvoiceAmount(spacedTaxedOcr)).toEqual({ amountCents: 626, status: 'verified' })
    expect(extractInvoiceAmountCents(taxExempt.replace('27. 55 不征税', '27. 55 19. 41 不征税'))).toBeNull()
    expect(extractInvoiceAmountCents(taxExempt.replace('合计 妇7.55', '*生产生活服务*代收通行费 沪ACM6892 客车 20260802 20260803 19.41 不征税\n合计 46.96'))).toBeNull()
    expect(extractInvoiceAmountCents(taxed.replace('合计 6. 08 ¥0. 18', '合计 6. 08'))).toBeNull()
    expect(extractInvoiceAmountCents(taxed.replace('合计 6. 08 ¥0. 18', '合计 6. 08 ¥0. 18 ¥9.99'))).toBeNull()
    expect(extractInvoiceAmountCents(taxed.replace('合计 6. 08 ¥0. 18', '合计 6.08 2026.07'))).toBeNull()
    expect(extractInvoiceAmountCents(taxed.replace('电子发票', '车辆费用台账'))).toBeNull()
  })

  it('cross-checks a legacy tax PDF whose text layer omits the total labels', () => {
    const legacyTaxPdfText = 'https://shenzhen.chinatax.gov.cn/ 144032609110 12781947 *生产生活服务*餐费 ¥417.92 ¥25.08 ¥443.00 肆佰肆拾叁圆整'
    expect(extractInvoiceAmountCents(legacyTaxPdfText)).toBe(44300)
    expect(extractInvoiceAmountCents(legacyTaxPdfText.replace('chinatax.gov.cn', 'example.com'))).toBeNull()
  })

  it('extracts a stable invoice identity from clean and spaced OCR text', () => {
    expect(extractInvoiceIdentity('发票代码：131002261015\n发票号码：14922234')).toBe('131002261015:14922234')
    expect(extractInvoiceIdentity('发祭代矾 _“13100 2261015\n发票号码 : 1492 2 234')).toBe('131002261015:14922234')
    expect(extractInvoiceIdentity('只有发票号码：14922234')).toBeNull()
  })

  it('re-recognizes legacy electronic PDFs without overwriting a manually maintained amount', async () => {
    const api = request(await testServers.listen(app()))
    const batchId = (await api.post('/api/batches').send({ title: '旧批次' }).expect(201)).body.batch.id as string
    const uploaded = await api.post(`/api/batches/${batchId}/items`)
      .attach('files', await chinesePdf('交通运输服务 价税合计（大写） 伍拾玖元壹角贰分 （小写）¥59.12'), '享道电子发票.pdf')
      .expect(201)
    const itemId = uploaded.body.items[0].id as string
    const db = new DatabaseSync(join(directory, 'rules.sqlite'))
    db.prepare("update expenses_batch_items set recognition_method = 'none', amount_cents = 8888, amount_verification_status = 'manual', information_confirmed = 1 where id = ?").run(itemId)
    db.close()

    const refreshed = await api.post(`/api/batches/${batchId}/recognize-missing`).expect(200)
    expect(refreshed.body.items[0]).toMatchObject({
      recognition_method: 'pdf_text',
      requires_manual_review: false,
      information_confirmed: true,
      amount_cents: 8888,
      amount_verification_status: 'manual',
    })
  })

  it('re-runs file recognition with the module selected during visual review', async () => {
    const recognizedText = '电子发票 项目名称 *餐饮服务*餐费 价税合计（大写）柒佰零贰圆整（小写）¥702.00'
    const reviewApp = createApp(repository, {
      storageDir: join(directory, 'uploads'),
      authOverride: { authUserId: 'a-1', username: 'operator', displayName: 'Operator', isPlatformAdmin: true },
      ocrPage: async () => recognizedText,
    })
    const api = request(await testServers.listen(reviewApp))
    const batchId = (await api.post('/api/batches').send({ title: '提交前复核' }).expect(201)).body.batch.id as string
    const invoiceImage = await sharp({ create: { width: 1200, height: 800, channels: 3, background: '#fff' } }).png().toBuffer()
    const uploaded = await api.post(`/api/batches/${batchId}/items`)
      .attach('files', invoiceImage, '待复核发票.png')
      .expect(201)
    const itemId = uploaded.body.items[0].id as string
    const db = new DatabaseSync(join(directory, 'rules.sqlite'))
    db.prepare("update expenses_batch_items set extracted_text = '', extracted_text_excerpt = '', matched_item_type_keys_json = '[]', classification_category = '办公费', amount_cents = 100, amount_verification_status = 'manual' where id = ?").run(itemId)
    db.close()

    const recognized = await api.post(`/api/batches/${batchId}/items/${itemId}/recognize`)
      .send({ category: '招待费' })
      .expect(200)

    expect(recognized.body.item).toMatchObject({
      recognition_method: 'ocr',
      classification_category: '招待费',
      classification_status: 'confirmed',
      amount_cents: 70200,
      amount_verification_status: 'verified',
      information_confirmed: true,
    })
    expect(recognized.body.item.extracted_text_excerpt).toContain('餐饮服务')
    await api.post(`/api/batches/${batchId}/items/${itemId}/recognize`).send({ category: '不存在的模块' }).expect(400, { message: '请选择有效的识别模块' })
  })

  it('exposes the system PDF export setting only to platform administrators', async () => {
    const normalApi = request(await testServers.listen(app('a-1', false)))
    await normalApi.get('/api/settings/pdf-export').expect(403, { message: '仅平台管理员可以查看 PDF 导出设置' })
    await normalApi.patch('/api/settings/pdf-export').send({}).expect(403, { message: '仅平台管理员可以修改 PDF 导出设置' })

    const adminApi = request(await testServers.listen(createApp(repository, {
      storageDir: join(directory, 'uploads'),
      authOverride: { authUserId: 'admin-1', username: 'admin', displayName: 'Administrator', isPlatformAdmin: true },
      ocrPage: async () => '',
    })))
    await adminApi.get('/api/settings/pdf-export').expect(200, {
      can_manage: true,
      config: { separator: '/', fields: ['sequence', 'filename', 'category', 'amount'] },
    })

    const legacyDb = new DatabaseSync(join(directory, 'rules.sqlite'))
    legacyDb.prepare('update expenses_settings set value_json = ? where key = ?').run(JSON.stringify({
      top_left: { fields: ['sequence', 'reimbursement_date'], separator: '-' },
      top_right: { fields: ['filename'], separator: '/' },
      bottom_left: { fields: ['category'], separator: '/' },
      bottom_right: { fields: ['amount'], separator: '/' },
    }), 'pdf_export')
    legacyDb.close()
    await adminApi.get('/api/settings/pdf-export').expect(200, {
      can_manage: true,
      config: { separator: '-', fields: ['sequence', 'reimbursement_date', 'filename', 'category', 'amount'] },
    })
    const config = {
      separator: '-' as const,
      fields: ['sequence', 'reimbursement_date', 'filename', 'amount', 'category'] as const,
    }
    await adminApi.patch('/api/settings/pdf-export').send(config).expect(200, { can_manage: true, config })
    await normalApi.get('/api/settings/pdf-export').expect(403, { message: '仅平台管理员可以查看 PDF 导出设置' })
    await adminApi.patch('/api/settings/pdf-export').send({ ...config, fields: ['sequence', 'sequence'] }).expect(400, { message: 'PDF 信息栏不能重复选择相同信息' })
    await adminApi.patch('/api/settings/pdf-export').send({ ...config, fields: ['sequence', 'reimbursement_date', 'category', 'amount', 'filename', 'note', 'sequence'] }).expect(400, { message: 'PDF 信息栏最多选择 6 项信息' })
  })

  it('allows ordinary users to use their own workbench but denies shared rule administration', async () => {
    const ordinaryApi = request(await testServers.listen(app('ordinary-1', false)))

    await ordinaryApi.post('/api/batches').send({ title: '本人报销' }).expect(201)
    await ordinaryApi.get('/api/rules/state').expect(200)
    await ordinaryApi.put('/api/rules/categories').send({ name: '越权分类', form: '费用报销' }).expect(403)
    await ordinaryApi.delete('/api/rules/categories/交通费').expect(403)
    await ordinaryApi.put('/api/rules/item-types').send({ key: '越权项目', default_category: '交通费' }).expect(403)
    await ordinaryApi.patch('/api/rules/item-types/出租车/category').send({ default_category: '办公费' }).expect(403)
    await ordinaryApi.delete('/api/rules/item-types/出租车').expect(403)
    await ordinaryApi.post('/api/rules/import').attach('file', Buffer.from('{"categories":[],"item_types":[]}'), 'rules.json').expect(403)
    await ordinaryApi.post('/api/rules/test').attach('file', await pdf('invoice text'), 'invoice.pdf').expect(403)
    expect(await readdir(join(directory, 'uploads', '.rule-tests')).catch(() => [])).toEqual([])
    await ordinaryApi.get('/api/rules/backups').expect(403)
    await ordinaryApi.get('/api/rules/backups/missing/download').expect(403)
    await ordinaryApi.get('/api/rules/export/current').expect(403)
    await ordinaryApi.get('/api/rules/export/effective').expect(403)
    await ordinaryApi.get('/api/audit').expect(403)
  })

  it('recognizes taxi receipt images, warns about same-batch duplicates, previews images, and merges them into PDF', async () => {
    const storageDir = join(directory, 'uploads')
    const ocrText = '车费发票\n发票代码：131002261015\n发票号码：14922234\n金额 48.00元'
    const imageApp = createApp(repository, {
      storageDir,
      authOverride: { authUserId: 'a-1', username: 'operator', displayName: 'Operator', isPlatformAdmin: false },
      ocrPage: async () => ocrText,
    })
    const api = request(await testServers.listen(imageApp))
    const batchId = (await api.post('/api/batches').send({ title: '出租车票图片' }).expect(201)).body.batch.id as string
    const firstImage = await sharp({ create: { width: 640, height: 320, channels: 3, background: '#ffffff' } }).withMetadata({ orientation: 6 }).jpeg().toBuffer()
    const secondImage = await sharp({ create: { width: 320, height: 640, channels: 3, background: '#eeeeee' } }).png().toBuffer()

    const first = await api.post(`/api/batches/${batchId}/items`).attach('files', firstImage, '出租车票.jpg').expect(201)
    expect(first.body.items[0]).toMatchObject({ classification_category: '交通费', amount_cents: null, information_confirmed: false, amount_verification_status: 'missing', duplicate_warning: null })
    const firstItemId = first.body.items[0].id as string

    const exactDuplicate = await api.post(`/api/batches/${batchId}/items`).attach('files', firstImage, '出租车票-重复照片.jpg').expect(201)
    expect(exactDuplicate.body.items[0].duplicate_warning).toEqual({ duplicate_of_item_id: firstItemId, reason: '发票代码和号码相同' })
    const duplicateItemId = exactDuplicate.body.items[0].id as string
    const updatedDuplicate = await api.patch(`/api/batches/${batchId}/items/${duplicateItemId}`).send({ amount: 48 }).expect(200)
    expect(updatedDuplicate.body.item.duplicate_warning).toEqual({ duplicate_of_item_id: firstItemId, reason: '发票代码和号码相同' })

    const sameNumber = await api.post(`/api/batches/${batchId}/items`).attach('files', secondImage, '出租车票-另一张照片.png').expect(201)
    expect(sameNumber.body.items[0].duplicate_warning).toEqual({ duplicate_of_item_id: firstItemId, reason: '发票代码和号码相同' })

    await api.get(`/api/batches/${batchId}/items/${firstItemId}/file`).expect('Content-Type', /image\/jpeg/).expect(200)
    const duplicateExportError = { message: '还有 1 组疑似重复票据，请在分类审核中每组只保留一张后再导出。' }
    await api.get(`/api/batches/${batchId}/export.pdf`).expect(400, duplicateExportError)
    for (const itemId of [firstItemId, duplicateItemId, sameNumber.body.items[0].id as string]) {
      await api.patch(`/api/batches/${batchId}/items/${itemId}`).send({ classification_category: '交通费', amount: 48, note: '', confirm_information: true }).expect(200)
    }
    await api.get(`/api/batches/${batchId}/export.xlsx`).expect(400, duplicateExportError)
    await api.get(`/api/batches/${batchId}/export.pdf`).expect(400, duplicateExportError)
    await api.delete(`/api/batches/${batchId}/items/${duplicateItemId}`).expect(200)
    await api.delete(`/api/batches/${batchId}/items/${sameNumber.body.items[0].id as string}`).expect(200)
    const exported = await api.get(`/api/batches/${batchId}/export.pdf`).expect('Content-Type', /application\/pdf/).expect(200)
    const exportedPdf = await PDFDocument.load(exported.body as Buffer)
    expect(exportedPdf.getPageCount()).toBe(1)
    expect(exportedPdf.getPage(0).getWidth()).toBeLessThan(exportedPdf.getPage(0).getHeight())
    expect(exportedPdf.getPage(0).getHeight()).toBeGreaterThan(841)
    const changedAfterConfirmation = await api.patch(`/api/batches/${batchId}/items/${firstItemId}`).send({ note: '补充说明' }).expect(200)
    expect(changedAfterConfirmation.body.item.information_confirmed).toBe(false)
    await api.get(`/api/batches/${batchId}/export.pdf`).expect(400, { message: '还有 1 张图片票据未人工确认，请核对分类和金额后再导出。' })

    const hashOnlyApp = createApp(repository, {
      storageDir,
      authOverride: { authUserId: 'a-1', username: 'operator', displayName: 'Operator', isPlatformAdmin: false },
      ocrPage: async () => '车费发票',
    })
    const hashApi = request(await testServers.listen(hashOnlyApp))
    const hashBatchId = (await hashApi.post('/api/batches').send({ title: '文件哈希查重' }).expect(201)).body.batch.id as string
    const hashOriginal = await hashApi.post(`/api/batches/${hashBatchId}/items`).attach('files', firstImage, '纸票原件.jpg').expect(201)
    const hashDuplicate = await hashApi.post(`/api/batches/${hashBatchId}/items`).attach('files', firstImage, '纸票副本.jpg').expect(201)
    expect(hashDuplicate.body.items[0].duplicate_warning).toEqual({ duplicate_of_item_id: hashOriginal.body.items[0].id, reason: '文件内容完全相同' })
  })

  it('recognizes a 12306 railway electronic ticket from stable OCR structure and its labeled fare', async () => {
    const railwayOcrText = [
      '电子发票（铁路电子客票）',
      '发票号码：26449123471000331072 开票日期：2026年07月24日',
      '广州北 G6102 郴州西',
      '2026年07月21日 11:41开 02车04D号 一等座',
      '票价：芳 261.00',
      '电子客票号：2347173086071697756502026',
      '买票请到12306 发货请到95306',
    ].join('\n').replace('铁路电子客票', '硐荣略了宣票')
    const railwayApp = createApp(repository, {
      storageDir: join(directory, 'uploads'),
      authOverride: { authUserId: 'a-1', username: 'operator', displayName: 'Operator', isPlatformAdmin: false },
      ocrPage: async () => railwayOcrText,
    })
    const api = request(await testServers.listen(railwayApp))
    const batchId = (await api.post('/api/batches').send({ title: '12306 铁路客票' }).expect(201)).body.batch.id as string
    const ticketImage = await sharp({ create: { width: 1566, height: 1030, channels: 3, background: '#d8f5fb' } }).png().toBuffer()

    const uploaded = await api.post(`/api/batches/${batchId}/items`)
      .attach('files', ticketImage, '12306-铁路电子客票.png')
      .expect(201)

    expect(uploaded.body.excluded_itineraries).toEqual([])
    expect(uploaded.body.exceptions).toEqual([])
    expect(uploaded.body.items).toHaveLength(1)
    expect(uploaded.body.items[0]).toMatchObject({
      kind: 'invoice',
      original_filename: '12306-铁路电子客票.png',
      classification_category: '差旅费',
      classification_status: 'auto',
      amount_cents: 26_100,
      amount_verification_status: 'verified',
      requires_manual_review: true,
      information_confirmed: false,
    })
  })

  it('uploads a Foxit GBK railway PDF as travel with its exact fare', async () => {
    const api = request(await testServers.listen(app()))
    const batchId = (await api.post('/api/batches').send({ title: 'Foxit 铁路客票' }).expect(201)).body.batch.id as string

    const uploaded = await api.post(`/api/batches/${batchId}/items`)
      .attach('files', await gbkRailwayOverlayPdf(), '26429121050003452375.pdf')
      .expect(201)

    expect(uploaded.body.exceptions).toEqual([])
    expect(uploaded.body.items).toHaveLength(1)
    expect(uploaded.body.items[0]).toMatchObject({
      original_filename: '26429121050003452375.pdf',
      classification_category: '差旅费',
      classification_status: 'auto',
      amount_cents: 21_200,
      amount_verification_status: 'verified',
      recognition_method: 'pdf_text',
    })
  })

  it('serves a server-rendered readable preview for any PDF invoice', async () => {
    const renderPdfPreview = vi.fn(async () => Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    const railwayApp = createApp(repository, {
      storageDir: join(directory, 'uploads'),
      authOverride: { authUserId: 'a-1', username: 'operator', displayName: 'Operator', isPlatformAdmin: false },
      ocrPage: async () => '',
      renderPdfPreview,
    })
    const api = request(await testServers.listen(railwayApp))
    const batchId = (await api.post('/api/batches').send({ title: '铁路票据预览' }).expect(201)).body.batch.id as string
    const uploaded = await api.post(`/api/batches/${batchId}/items`)
      .attach('files', await chinesePdf('办公用品 价税合计 261.00'), '普通电子发票.pdf')
      .expect(201)
    const itemId = uploaded.body.items[0].id as string

    const preview = await api.get(`/api/batches/${batchId}/items/${itemId}/readable-preview`).expect(200)
    await api.get(`/api/batches/${batchId}/items/${itemId}/readable-preview?page=2`).expect(200)
    await api.get(`/api/batches/${batchId}/items/${itemId}/readable-preview?page=0`).expect(400)

    expect(preview.headers['content-type']).toMatch(/^image\/png/u)
    expect(preview.headers['cache-control']).toBe('private, max-age=3600')
    expect(renderPdfPreview).toHaveBeenCalledTimes(2)
    expect(renderPdfPreview).toHaveBeenNthCalledWith(1, expect.stringContaining(itemId), 1)
    expect(renderPdfPreview).toHaveBeenNthCalledWith(2, expect.stringContaining(itemId), 2)
  })

  it('retains automatically detected itineraries as separate batch attachments', async () => {
    const storageDir = join(directory, 'uploads')
    const api = request(await testServers.listen(createApp(repository, {
      storageDir,
      authOverride: { authUserId: 'a-1', username: 'operator', displayName: 'Operator', isPlatformAdmin: false },
      ocrPage: async () => '',
    })))
    const batchId = (await api.post('/api/batches').send({ title: '自动剔除行程单' }).expect(201)).body.batch.id as string

    const mixed = await api.post(`/api/batches/${batchId}/items`)
      .attach('files', await chinesePdf('出租车发票 金额 ¥48.00'), '出租车发票.pdf')
      .attach('files', await chinesePdf('航空运输电子客票行程单'), '航空行程单.pdf')
      .expect(201)

    expect(mixed.body.excluded_itineraries).toEqual([])
    expect(mixed.body.items).toHaveLength(1)
    expect(mixed.body.items[0]).toMatchObject({ kind: 'invoice', original_filename: '出租车发票.pdf' })
    expect(mixed.body.attachments).toEqual([
      expect.objectContaining({ kind: 'itinerary', original_filename: '航空行程单.pdf', media_type: 'application/pdf', status: 'active' }),
    ])
    expect(mixed.body.attachments[0]).not.toHaveProperty('stored_path')
    expect(mixed.body.exceptions).toEqual([])
    const mixedDetail = (await api.get(`/api/batches/${batchId}`).expect(200)).body
    expect(mixedDetail.items).toHaveLength(1)
    expect(mixedDetail.attachments).toHaveLength(1)
    expect((await readdir(join(storageDir, batchId))).filter((name) => name !== '.incoming')).toHaveLength(2)

    const itineraryOnly = await api.post(`/api/batches/${batchId}/items`)
      .attach('files', await chinesePdf('出租车行程单'), '单独行程单.pdf')
      .expect(201)

    expect(itineraryOnly.body).toMatchObject({ items: [], exceptions: [], excluded_itineraries: [], attachments: [{ original_filename: '单独行程单.pdf' }] })

    const railwayItinerary = await api.post(`/api/batches/${batchId}/items`)
      .attach('files', await chinesePdf('电子发票 发票号码26449123471000331072 铁路行程信息提示 行程单 电子客票号2347173086071697756502026 12306 G6102 02车04D号 一等座 票价261.00'), '26449123471000331072-电子发票-铁路行程单.pdf')
      .expect(201)

    expect(railwayItinerary.body).toMatchObject({
      items: [expect.objectContaining({ original_filename: '26449123471000331072-电子发票-铁路行程单.pdf', classification_status: 'exception' })],
      exceptions: [expect.objectContaining({ reason: '未命中任何开票项目关键词' })],
      excluded_itineraries: [],
      attachments: [],
    })

    const unreadableItinerary = await api.post(`/api/batches/${batchId}/items`)
      .attach('files', await pdf(), '扫描件-行 程 单.pdf')
      .expect(201)

    expect(unreadableItinerary.body).toMatchObject({
      items: [expect.objectContaining({ original_filename: '扫描件-行 程 单.pdf', classification_status: 'exception' })],
      exceptions: [expect.objectContaining({ reason: expect.stringContaining('无法按票面内容自动分类') })],
      excluded_itineraries: [],
      attachments: [],
    })
    const detail = (await api.get(`/api/batches/${batchId}`).expect(200)).body
    expect(detail.items).toHaveLength(3)
    expect(detail.attachments).toHaveLength(2)
    expect((await readdir(join(storageDir, batchId))).filter((name) => name !== '.incoming')).toHaveLength(5)
  })

  it('uploads, serves, isolates, and recoverably deletes standalone itinerary attachments', async () => {
    const storageDir = join(directory, 'uploads')
    const removeStoredBatchFiles = vi.fn().mockRejectedValueOnce(new Error('storage unavailable')).mockImplementation(async (storedPaths: string[]) => {
      await Promise.all(storedPaths.map((storedPath) => rm(storedPath, { force: true })))
    })
    const attachmentApp = createApp(repository, {
      storageDir,
      removeStoredBatchFiles,
      authOverride: { authUserId: 'a-1', username: 'operator', displayName: 'Operator', isPlatformAdmin: false },
    })
    const api = request(await testServers.listen(attachmentApp))
    const batchId = (await api.post('/api/batches').send({ title: '独立行程单附件' }).expect(201)).body.batch.id as string
    const uploaded = await api.post(`/api/batches/${batchId}/attachments`)
      .attach('files', await chinesePdf('出租车票行程单'), '出租车票行程单.pdf')
      .expect(201)
    const attachment = uploaded.body.attachments[0] as { id: string; original_filename: string }

    expect(uploaded.body.attachments).toEqual([
      expect.objectContaining({ kind: 'itinerary', original_filename: '出租车票行程单.pdf', media_type: 'application/pdf', status: 'active' }),
    ])
    expect(uploaded.body.attachments[0]).not.toHaveProperty('stored_path')
    await api.get(`/api/batches/${batchId}/attachments/${attachment.id}/file`).expect('content-type', /application\/pdf/).expect(200)
    await request(await testServers.listen(app('a-2'))).get(`/api/batches/${batchId}/attachments/${attachment.id}/file`).expect(404, { message: '未找到该行程单附件' })
    await request(await testServers.listen(app('a-2'))).delete(`/api/batches/${batchId}/attachments/${attachment.id}`).expect(404, { message: '未找到该批次' })

    await api.delete(`/api/batches/${batchId}/attachments/${attachment.id}`).expect(500)
    expect((await api.get(`/api/batches/${batchId}`).expect(200)).body.attachments).toContainEqual(expect.objectContaining({ id: attachment.id, status: 'deleting' }))
    await api.delete(`/api/batches/${batchId}/attachments/${attachment.id}`).expect(200, { deleted: attachment.id })
    expect((await api.get(`/api/batches/${batchId}`).expect(200)).body.attachments).toEqual([])
  })

  it('assigns one upload to an explicitly selected active category without affecting later uploads', async () => {
    const api = request(await testServers.listen(app()))
    await api.put('/api/rules/item-types').send({ key: 'Upload category test', default_category: '快递费', keywords: ['UPLOAD-CATEGORY-TEST'] }).expect(200)
    const batchId = (await api.post('/api/batches').send({ title: '指定本次上传分类' }).expect(201)).body.batch.id as string

    const assigned = await api.post(`/api/batches/${batchId}/items`)
      .field('category', '招待费')
      .attach('files', await pdf('UPLOAD-CATEGORY-TEST hospitality'), '招待发票.pdf')
      .attach('files', await chinesePdf('客户拜访 行程单'), '客户拜访-行程单.pdf')
      .expect(201)

    expect(assigned.body.excluded_itineraries).toEqual([])
    expect(assigned.body.attachments).toEqual([expect.objectContaining({ original_filename: '客户拜访-行程单.pdf' })])
    expect(assigned.body.items).toHaveLength(1)
    expect(assigned.body.items[0]).toMatchObject({
      original_filename: '招待发票.pdf',
      classification_category: '招待费',
      classification_status: 'confirmed',
    })
    expect(assigned.body.exceptions).toEqual([])

    const automatic = await api.post(`/api/batches/${batchId}/items`)
      .attach('files', await pdf('UPLOAD-CATEGORY-TEST courier'), '快递发票.pdf')
      .expect(201)
    expect(automatic.body.items[0]).toMatchObject({
      original_filename: '快递发票.pdf',
      classification_category: '快递费',
      classification_status: 'auto',
    })

    await api.post(`/api/batches/${batchId}/items`)
      .field('category', '已删除分类')
      .attach('files', await pdf('UPLOAD-CATEGORY-TEST invalid'), '无效分类.pdf')
      .expect(400, { message: '所选本次文件分类不存在，请刷新后重新选择' })
    expect((await api.get(`/api/batches/${batchId}`).expect(200)).body.items).toHaveLength(2)
  })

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

  it('returns a clear retirement response for the former item-type move endpoint', async () => {
    const api = request(await testServers.listen(app()))
    await api.patch(`/api/rules/item-types/${encodeURIComponent('快递费')}/category`).send({ default_category: '交通费' }).expect(410, { message: '开票项目拖拽移动已退役，请在规则工作区编辑并保存默认分类。' })
  })

  it('creates, moves, deletes, and protects item types', async () => {
    const api = request(await testServers.listen(app()))
    const created = await api.put('/api/rules/item-types').send({ key: '自定义开票项目', default_category: '其他', keywords: '甲，乙、甲\n 丙', context_sensitive: true, note: 'note' }).expect(200)
    expect(created.body.item_type).toMatchObject({ key: '自定义开票项目', default_category: '其他', keywords: ['甲', '乙', '丙'], context_sensitive: true })
    expect((await api.get('/api/rules/state').expect(200)).body.item_types).toContainEqual(expect.objectContaining({ key: '自定义开票项目', is_custom: true, overridden: false }))

    const courier = (await api.get('/api/rules/state').expect(200)).body.item_types.find((itemType: { key: string }) => itemType.key === '快递费')
    const moved = await api.put('/api/rules/item-types').send({ ...courier, default_category: '交通费' }).expect(200)
    expect(moved.body.item_type).toMatchObject({ key: '快递费', default_category: '交通费' })
    expect((await api.get('/api/rules/state').expect(200)).body.item_types).toContainEqual(expect.objectContaining({ key: '快递费', default_category: '交通费', overridden: true }))

    await api.delete(`/api/rules/item-types/${encodeURIComponent('自定义开票项目')}`).expect(200, { deleted: '自定义开票项目' })
    await api.delete(`/api/rules/item-types/${encodeURIComponent('快递费')}`).expect(200, { deleted: '快递费' })
    const afterBuiltInDelete = await api.get('/api/rules/state').expect(200)
    expect(afterBuiltInDelete.body.item_types).not.toContainEqual(expect.objectContaining({ key: '快递费' }))

    expect((await api.get('/api/audit').expect(200)).body.audit).toEqual(expect.arrayContaining([
      expect.objectContaining({ action: 'item_type_saved', categoryName: '自定义开票项目' }),
      expect.objectContaining({ action: 'item_type_saved', categoryName: '快递费' }),
      expect.objectContaining({ action: 'item_type_deleted', categoryName: '自定义开票项目' }),
    ]))
  })

  it('edits and re-imports a bundled item type whose key contains a slash', async () => {
    const api = request(await testServers.listen(app()))
    const key = '市内出行/网约车'
    const bundled = (await api.get('/api/rules/state').expect(200)).body.item_types.find((itemType: { key: string }) => itemType.key === key)
    expect(bundled).toBeDefined()

    await api.put('/api/rules/item-types').send({
      original_key: key,
      key,
      default_category: bundled.default_category,
      keywords: ['用户网约车关键词'],
      context_sensitive: bundled.context_sensitive,
      context_categories: bundled.context_categories,
      note: '用户覆盖',
    }).expect(200)

    const exported = JSON.parse((await api.get('/api/rules/export/current').expect(200)).text)
    expect(exported.item_types).toContainEqual(expect.objectContaining({ original_key: key, key, keywords: ['用户网约车关键词'] }))
    await api.post('/api/rules/import').send(exported).expect(200)
    expect((await api.get('/api/rules/state').expect(200)).body.item_types).toContainEqual(expect.objectContaining({ key, keywords: ['用户网约车关键词'], overridden: true }))
  })

  it.each(['100%费用', 'A%20B'])('deletes a custom category containing literal percent text: %s', async (name) => {
    const api = request(await testServers.listen(app()))
    await api.put('/api/rules/categories').send({ name, form: '费用报销' }).expect(200)
    await api.delete(`/api/rules/categories/${encodeURIComponent(name)}`).expect(200, { deleted: name })
    const state = await api.get('/api/rules/state').expect(200)
    expect(state.body.categories).not.toContainEqual(expect.objectContaining({ name }))
  })

  it('blocks category deletion while effective item types still use it', async () => {
    const api = request(await testServers.listen(app()))
    await api.put('/api/rules/categories').send({ name: '待删分类', form: '费用报销' }).expect(200)
    await api.put('/api/rules/item-types').send({ key: '待删项目', default_category: '待删分类', keywords: ['待删关键词'] }).expect(200)
    await api.delete(`/api/rules/categories/${encodeURIComponent('待删分类')}`).expect(400, { message: '该分类下还有 1 个开票项目，请先将它们拖到其他分类后再删除。' })
  })

  it('cascades category renames to custom and built-in item types', async () => {
    const api = request(await testServers.listen(app()))
    await api.put('/api/rules/categories').send({ name: '旧分类', form: '费用报销' }).expect(200)
    await api.put('/api/rules/item-types').send({ key: '自定义项目', default_category: '旧分类', keywords: ['自定义关键词'] }).expect(200)
    const courier = (await api.get('/api/rules/state').expect(200)).body.item_types.find((itemType: { key: string }) => itemType.key === '快递费')
    await api.put('/api/rules/item-types').send({ ...courier, default_category: '旧分类' }).expect(200)
    await api.put('/api/rules/categories').send({ original_name: '旧分类', name: '新分类', form: '费用报销' }).expect(200)
    await api.put('/api/rules/categories').send({ original_name: '旧分类', name: '再新分类', form: '费用报销' }).expect(200)
    const state = await api.get('/api/rules/state').expect(200)
    expect(state.body.item_types).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: '自定义项目', default_category: '再新分类' }),
      expect.objectContaining({ key: '快递费', default_category: '再新分类', overridden: true }),
    ]))
  })

  it('creates an item type override when directly renaming an existing category', async () => {
    const api = request(await testServers.listen(app()))
    await api.put('/api/rules/categories').send({ original_name: '快递费', name: '物流费', form: '费用报销' }).expect(200)
    const state = await api.get('/api/rules/state').expect(200)
    expect(state.body.categories).toContainEqual(expect.objectContaining({ name: '物流费', is_custom: false, overridden: true }))
    expect(state.body.item_types).toContainEqual(expect.objectContaining({ key: '快递费', default_category: '物流费', overridden: true }))
  })

  it('exports one legacy-migrated item type after two renames and repository restarts', async () => {
    repository.close()
    const sqlitePath = join(directory, 'rules.sqlite')
    const legacy = new DatabaseSync(sqlitePath)
    legacy.prepare('insert into custom_rule_categories (name, original_name, form, keywords_json, required_attachments_json, note, updated_at) values (?, ?, ?, ?, ?, ?, ?)').run('历史分类', null, '费用报销', JSON.stringify(['历史关键词']), '[]', '', '2026-07-13T00:00:00.000Z')
    legacy.close()
    repository = createRepository({ sqlitePath })

    let api = request(await testServers.listen(app()))
    await api.put('/api/rules/item-types').send({ original_key: '历史分类', key: '第一次改名', default_category: '历史分类', keywords: ['历史关键词'] }).expect(200)
    repository.close(); repository = createRepository({ sqlitePath })

    api = request(await testServers.listen(app()))
    await api.put('/api/rules/item-types').send({ original_key: '第一次改名', key: '第二次改名', default_category: '历史分类', keywords: ['历史关键词'] }).expect(200)
    repository.close(); repository = createRepository({ sqlitePath })

    api = request(await testServers.listen(app()))
    const custom = JSON.parse((await api.get('/api/rules/export/current').expect(200)).text)
    const effective = JSON.parse((await api.get('/api/rules/export/effective').expect(200)).text)
    expect(custom.item_types.filter((itemType: { key: string }) => itemType.key === '第二次改名')).toEqual([expect.objectContaining({ key: '第二次改名', default_category: '历史分类' })])
    expect(effective.item_types.filter((itemType: { key: string }) => itemType.key === '第二次改名')).toHaveLength(1)
  })

  it('rejects an import that would orphan an item type and round-trips custom item types', async () => {
    const api = request(await testServers.listen(app()))
    await api.put('/api/rules/categories').send({ name: '导入分类', form: '费用报销' }).expect(200)
    await api.put('/api/rules/item-types').send({ key: '导入项目', default_category: '导入分类', keywords: ['导入关键词'], note: '备份' }).expect(200)
    await api.post('/api/rules/import').send({ categories: [], item_types: [{ key: '导入项目', default_category: '导入分类', keywords: ['导入关键词'], context_sensitive: false, note: '备份' }] }).expect(400, { message: '导入后以下开票项目没有有效默认分类：导入项目（导入分类）' })

    const custom = JSON.parse((await api.get('/api/rules/export/current').expect(200)).text)
    expect(custom.item_types.filter((itemType: { key: string }) => itemType.key === '导入项目')).toEqual([expect.objectContaining({ key: '导入项目', default_category: '导入分类' })])
    const effective = JSON.parse((await api.get('/api/rules/export/effective').expect(200)).text)
    expect(effective.item_types).toEqual(expect.arrayContaining([expect.objectContaining({ key: '导入项目', default_category: '导入分类' })]))
    await api.put('/api/rules/item-types').send({ key: '导入项目', default_category: '其他', keywords: ['导入关键词'], note: '备份' }).expect(200)
    await api.post('/api/rules/import').send(custom).expect(200)
    expect((await api.get('/api/rules/state').expect(200)).body.item_types).toEqual(expect.arrayContaining([expect.objectContaining({ key: '导入项目', default_category: '导入分类' })]))
  })

  it('persists validated context targets for custom item types, including updates and category renames', async () => {
    const api = request(await testServers.listen(app()))
    const saved = await api.put('/api/rules/item-types').send({
      key: '自定义用途项目',
      default_category: '招待费',
      keywords: ['自定义用途关键词'],
      context_sensitive: true,
      context_categories: ['产品测试'],
    }).expect(200)
    expect(saved.body.item_type).toMatchObject({ context_sensitive: true, context_categories: ['产品测试'] })
    await api.put('/api/rules/item-types').send({
      key: '无效用途项目',
      default_category: '招待费',
      keywords: ['无效用途关键词'],
      context_sensitive: true,
      context_categories: ['不存在的分类'],
    }).expect(400, { message: 'context_categories 只能包含当前有效费用类别。' })
    expect((await api.post('/api/rules/test').attach('file', await chinesePdf('自定义用途关键词 产品测试'), 'test.pdf').expect(200)).body.result.category).toBe('产品测试')

    const updated = await api.put('/api/rules/item-types').send({
      original_key: '自定义用途项目',
      key: '自定义用途项目',
      default_category: '招待费',
      keywords: ['自定义用途关键词'],
      context_sensitive: true,
      context_categories: ['团建费'],
    }).expect(200)
    expect(updated.body.item_type).toMatchObject({ context_categories: ['团建费'] })
    expect((await api.post('/api/rules/test').attach('file', await chinesePdf('自定义用途关键词 员工活动'), 'test.pdf').expect(200)).body.result.category).toBe('团建费')

    await api.put('/api/rules/categories').send({ original_name: '团建费', name: '员工活动支出', form: '费用报销' }).expect(200)
    expect((await api.get('/api/rules/state').expect(200)).body.item_types).toContainEqual(expect.objectContaining({ key: '自定义用途项目', context_categories: ['员工活动支出'] }))
    expect((await api.post('/api/rules/test').attach('file', await chinesePdf('自定义用途关键词 员工活动'), 'test.pdf').expect(200)).body.result.category).toBe('员工活动支出')
  })

  it('keeps batch audit entries out of the shared audit history for every actor', async () => {
    const firstActor = request(await testServers.listen(app('a-1')))
    const secondActor = request(await testServers.listen(app('a-2')))
    await firstActor.put('/api/rules/categories').send({ name: '共享规则分类', form: '费用报销' }).expect(200)
    await firstActor.post('/api/batches').send({ title: '甲方私有批次' }).expect(201)
    await secondActor.post('/api/batches').send({ title: '乙方私有批次' }).expect(201)

    for (const api of [firstActor, secondActor]) {
      const audit = await api.get('/api/audit').expect(200)
      expect(audit.body.audit).toEqual(expect.arrayContaining([expect.objectContaining({ action: 'category_saved', categoryName: '共享规则分类' })]))
      expect(audit.body.audit.every((entry: { action: string }) => !entry.action.startsWith('batch_'))).toBe(true)
      expect(JSON.stringify(audit.body.audit)).not.toContain('甲方私有批次')
      expect(JSON.stringify(audit.body.audit)).not.toContain('乙方私有批次')
    }
  })

  it('returns actionable guidance when an account already retains three batches', async () => {
    const api = request(await testServers.listen(app('limited-account')))
    for (let index = 0; index < 3; index += 1) await api.post('/api/batches').send({ title: `批次 ${index + 1}` }).expect(201)

    await api.post('/api/batches').send({ title: '第 4 个批次' }).expect(409, {
      message: '每个账号最多保留 3 个报销批次。请在报销工作台左侧的“切换报销批次”中删除旧批次后再试。',
    })
    await request(await testServers.listen(app('another-account'))).post('/api/batches').send({ title: '另一个账号的批次' }).expect(201)
  })

  it('applies the shared audit action filter before its row limit', async () => {
    const api = request(await testServers.listen(app()))
    await api.put('/api/rules/categories').send({ name: '不会被批次淹没的规则', form: '费用报销' }).expect(200)
    for (let index = 0; index < 205; index += 1) repository.createBatch(`批次 ${index}`, { authUserId: `batch-audit-${index}`, displayName: 'Operator' })
    expect((await api.get('/api/audit').expect(200)).body.audit).toContainEqual(expect.objectContaining({ action: 'category_saved', categoryName: '不会被批次淹没的规则' }))
  })

  it('rejects a request whose aggregate upload size exceeds 48 MiB even when every file is individually allowed', () => {
    const allowedIndividualFileSize = 15 * 1024 * 1024
    expect(() => assertBatchUploadTotalSize(Array.from({ length: 4 }, () => ({ size: allowedIndividualFileSize })))).toThrow('本次上传总大小超过 48 MiB，请拆分为多次上传。')
    expect(() => assertBatchUploadTotalSize([{ size: MAX_REQUEST_UPLOAD_BYTES }])).not.toThrow()
  })

  it('rejects an oversized batch file without leaving a disk-upload temporary file', async () => {
    const api = request(await testServers.listen(app()))
    const batchId = (await api.post('/api/batches').send({ title: '超大文件' }).expect(201)).body.batch.id as string

    await api.post(`/api/batches/${batchId}/items`)
      .attach('files', Buffer.alloc(15 * 1024 * 1024 + 1), 'too-large.pdf')
      .expect(400, { message: '上传文件超过限制或格式无效' })

    expect((await api.get(`/api/batches/${batchId}`).expect(200)).body.items).toEqual([])
    expect(await readdir(join(directory, 'uploads', batchId, '.incoming'))).toEqual([])
  })

  it('stops aggregate-limit streams before all bytes are persisted', async () => {
    const upload = createBatchUpload(join(directory, 'streaming'), 1024)
    const streamingApp = express()
    streamingApp.post('/api/batches/:id/items', (request, response, next) => upload.array('files', 100)(request, response, (error) => error ? next(error) : response.status(201).end()))
    streamingApp.use((error: unknown, _request: express.Request, response: express.Response, next: express.NextFunction) => { void next; response.status(error instanceof Error ? 400 : 500).json({ message: error instanceof Error ? error.message : '失败' }) })

    await request(await testServers.listen(streamingApp)).post('/api/batches/test/items')
      .attach('files', Buffer.alloc(700), 'first.pdf')
      .attach('files', Buffer.alloc(700), 'second.pdf')
      .expect(400, { message: '本次上传总大小超过 48 MiB，请拆分为多次上传。' })

    const incoming = join(directory, 'streaming', 'test', '.incoming')
    const persistedBytes = (await Promise.all((await readdir(incoming)).map(async (name) => (await stat(join(incoming, name))).size))).reduce((total, size) => total + size, 0)
    expect(persistedBytes).toBeLessThan(1_400)
  })

  it('rejects invalid PDFs before persisting batch items', async () => {
    const api = request(await testServers.listen(app()))
    const batchId = (await api.post('/api/batches').send({ title: '无效 PDF' }).expect(201)).body.batch.id as string
    await api.post(`/api/batches/${batchId}/items`).attach('files', Buffer.from('not a pdf'), 'broken.pdf').expect(400, { message: '文件不是有效 PDF：broken.pdf' })
    expect((await api.get(`/api/batches/${batchId}`).expect(200)).body).toMatchObject({ items: [], exceptions: [] })
    expect(await readdir(join(directory, 'uploads', batchId, '.incoming'))).toEqual([])
  })

  it('lists only the caller-owned batch summaries and returns their full detail', async () => {
    const first = request(await testServers.listen(app('a-1')))
    const second = request(await testServers.listen(app('a-2')))
    const batchId = (await first.post('/api/batches').send({ title: '我的批次' }).expect(201)).body.batch.id as string
    const listed = await first.get('/api/batches').expect(200)
    expect(listed.body).toEqual({ batches: [expect.objectContaining({ id: batchId, title: '我的批次', status: 'draft', item_count: 0 })] })
    expect((await first.get(`/api/batches/${batchId}`).expect(200)).body).toMatchObject({ batch: { id: batchId, title: '我的批次' }, items: [], exceptions: [] })
    await second.get('/api/batches').expect(200, { batches: [] })
    await second.get(`/api/batches/${batchId}`).expect(404, { message: '未找到该批次' })
  })

  it('lets only the owner delete a batch, removes its stored files, and records a redacted audit entry', async () => {
    const owner = request(await testServers.listen(app('a-1')))
    const other = request(await testServers.listen(app('a-2')))
    const batchId = (await owner.post('/api/batches').send({ title: '敏感批次名称' }).expect(201)).body.batch.id as string
    await owner.post(`/api/batches/${batchId}/items`).attach('files', await pdf('courier'), 'courier.pdf').expect(201)
    const batchDir = join(directory, 'uploads', batchId)
    expect((await readdir(batchDir)).some((name) => name.endsWith('.pdf'))).toBe(true)

    await other.delete(`/api/batches/${batchId}`).expect(404, { message: '未找到该批次' })
    await owner.delete(`/api/batches/${batchId}`).expect(200, { deleted: batchId })
    await owner.get(`/api/batches/${batchId}`).expect(404, { message: '未找到该批次' })
    expect((await readdir(batchDir)).some((name) => name.endsWith('.pdf'))).toBe(false)
    expect(repository.listAudit().find((entry) => entry.action === 'batch_deleted')).toMatchObject({ actorAuthUserId: 'a-1', categoryName: null, summary: `删除报销批次：${batchId}` })
  })

  it('lets only the owner delete one invoice and removes its stored PDF', async () => {
    const owner = request(await testServers.listen(app('a-1')))
    const other = request(await testServers.listen(app('a-2')))
    await owner.put('/api/rules/item-types').send({ key: 'Delete invoice taxi', default_category: '交通费', keywords: ['DELETE_TAXI'] }).expect(200)
    const batchId = (await owner.post('/api/batches').send({ title: '单票删除' }).expect(201)).body.batch.id as string
    const uploaded = await owner.post(`/api/batches/${batchId}/items`)
      .attach('files', await pdf('DELETE_TAXI'), 'same.pdf')
      .expect(201)
    const invoice = uploaded.body.items[0]

    await other.delete(`/api/batches/${batchId}/items/${invoice.id}`).expect(404, { message: '未找到该批次' })
    await owner.delete(`/api/batches/${batchId}/items/${invoice.id}`).expect(200, { deleted: invoice.id })
    await owner.get(`/api/batches/${batchId}/items/${invoice.id}/file`).expect(404, { message: '未找到该发票文件' })

    const detail = await owner.get(`/api/batches/${batchId}`).expect(200)
    expect(detail.body.items).toEqual([])
    expect(detail.body.exceptions).toEqual([])
    expect((await readdir(join(directory, 'uploads', batchId))).filter((name) => name.endsWith('.pdf'))).toHaveLength(0)
    expect(repository.listAudit().find((entry) => entry.action === 'batch_item_deleted')).toMatchObject({ actorAuthUserId: 'a-1', categoryName: null, summary: `删除报销项目：${invoice.id}` })
  })

  it('keeps a failed item deletion retryable and blocks concurrent batch mutations', async () => {
    const api = request(await testServers.listen(app()))
    const batchId = (await api.post('/api/batches').send({ title: '单票删除重试' }).expect(201)).body.batch.id as string
    const uploaded = await api.post(`/api/batches/${batchId}/items`).attach('files', await pdf('courier'), 'retry-item.pdf').expect(201)
    const itemId = uploaded.body.items[0].id as string
    const failingApp = createApp(repository, {
      storageDir: join(directory, 'uploads'),
      authOverride: { authUserId: 'a-1', username: 'operator', displayName: 'Operator', isPlatformAdmin: false },
      removeStoredBatchFiles: async () => { throw new Error('disk unavailable') },
    })

    await request(await testServers.listen(failingApp)).delete(`/api/batches/${batchId}/items/${itemId}`).expect(500, { message: '服务器内部错误' })
    expect((await api.get(`/api/batches/${batchId}`).expect(200)).body.items).toContainEqual(expect.objectContaining({ id: itemId, classification_status: 'deleting' }))
    await api.patch(`/api/batches/${batchId}/items/${itemId}`).send({ classification_category: '快递费' }).expect(409, { message: '该报销批次有发票正在删除，请稍后重试。' })
    await api.post(`/api/batches/${batchId}/items`).attach('files', await pdf('courier'), 'racing.pdf').expect(409, { message: '该报销批次有发票正在删除，请稍后重试。' })
    await api.post(`/api/batches/${batchId}/items`).attach('files', await chinesePdf('航空运输电子客票行程单'), 'racing-行程单.pdf').expect(409, { message: '该报销批次有发票正在删除，请稍后重试。' })
    await api.get(`/api/batches/${batchId}/export.pdf`).expect(409, { message: '该报销批次有发票正在删除，请稍后重试。' })
    await api.delete(`/api/batches/${batchId}/items/${itemId}`).expect(200, { deleted: itemId })
    expect((await api.get(`/api/batches/${batchId}`).expect(200)).body.items).toEqual([])
  })

  it('keeps a failed deletion locked, rejects mutations, and resumes it after a partial cleanup failure', async () => {
    const api = request(await testServers.listen(app()))
    const batchId = (await api.post('/api/batches').send({ title: '待重试删除' }).expect(201)).body.batch.id as string
    const uploaded = await api.post(`/api/batches/${batchId}/items`).attach('files', await pdf('courier'), 'retry.pdf').expect(201)
    const failingApp = createApp(repository, {
      storageDir: join(directory, 'uploads'),
      authOverride: { authUserId: 'a-1', username: 'operator', displayName: 'Operator', isPlatformAdmin: false },
      removeStoredBatchFiles: async (paths) => {
        await rm(paths[0]!, { force: true })
        throw new Error('disk unavailable')
      },
    })

    await request(await testServers.listen(failingApp)).delete(`/api/batches/${batchId}`).expect(500, { message: '服务器内部错误' })

    expect((await api.get(`/api/batches/${batchId}`).expect(200)).body).toMatchObject({ batch: { status: 'deleting' }, items: [expect.objectContaining({ id: uploaded.body.items[0].id })] })
    await api.patch(`/api/batches/${batchId}/items/${uploaded.body.items[0].id}`).send({ classification_category: '快递费' }).expect(409, { message: '该报销批次正在删除，请稍后重试。' })
    await api.delete(`/api/batches/${batchId}`).expect(200, { deleted: batchId })
  })

  it('keeps a batch resumably locked when an existing PDF is outside the current storage root', async () => {
    const originalStorageDir = join(directory, 'uploads')
    const api = request(await testServers.listen(app()))
    const batchId = (await api.post('/api/batches').send({ title: '旧存储目录' }).expect(201)).body.batch.id as string
    await api.post(`/api/batches/${batchId}/items`).attach('files', await pdf('courier'), 'legacy.pdf').expect(201)

    const movedStorageApp = request(await testServers.listen(createApp(repository, {
      storageDir: join(directory, 'new-uploads'),
      authOverride: { authUserId: 'a-1', username: 'operator', displayName: 'Operator', isPlatformAdmin: false },
    })))
    await movedStorageApp.delete(`/api/batches/${batchId}`).expect(409, { message: '该报销批次包含当前存储目录外的文件，无法安全删除；请恢复原存储目录后重试。' })
    expect((await api.get(`/api/batches/${batchId}`).expect(200)).body).toMatchObject({ batch: { status: 'deleting' }, items: [expect.objectContaining({ original_filename: 'legacy.pdf' })] })
    expect((await readdir(join(originalStorageDir, batchId))).some((name) => name.endsWith('legacy.pdf'))).toBe(true)

    await api.delete(`/api/batches/${batchId}`).expect(200, { deleted: batchId })
  })

  it('rejects an upload racing a persisted batch-deletion lock without leaving an orphan PDF', async () => {
    const owner = request(await testServers.listen(app()))
    const batchId = (await owner.post('/api/batches').send({ title: '并发删除' }).expect(201)).body.batch.id as string
    await owner.post(`/api/batches/${batchId}/items`).attach('files', await pdf('courier'), 'existing.pdf').expect(201)
    const batchDir = join(directory, 'uploads', batchId)
    let beginCleanup!: () => void
    let releaseCleanup!: () => void
    const cleanupStarted = new Promise<void>((resolve) => { beginCleanup = resolve })
    const cleanupReleased = new Promise<void>((resolve) => { releaseCleanup = resolve })
    const deletingApp = createApp(repository, {
      storageDir: join(directory, 'uploads'),
      authOverride: { authUserId: 'a-1', username: 'operator', displayName: 'Operator', isPlatformAdmin: false },
      removeStoredBatchFiles: async (paths) => {
        beginCleanup()
        await cleanupReleased
        await Promise.all(paths.map((path) => rm(path, { force: true })))
      },
    })

    const deletion = request(await testServers.listen(deletingApp)).delete(`/api/batches/${batchId}`).then((response) => response)
    await cleanupStarted
    await owner.post(`/api/batches/${batchId}/items`).attach('files', await pdf('courier'), 'racing.pdf').expect(409, { message: '该报销批次正在删除，请稍后重试。' })
    const storedFilesWhileDeleting = (await readdir(batchDir)).filter((name) => name.endsWith('.pdf'))
    expect(storedFilesWhileDeleting).toHaveLength(1)
    expect(storedFilesWhileDeleting[0]).toContain('existing.pdf')

    releaseCleanup()
    await deletion.then((response) => expect(response).toMatchObject({ status: 200, body: { deleted: batchId } }))
    expect((await readdir(batchDir)).some((name) => name.endsWith('.pdf'))).toBe(false)
  })

  it('records batch audit summaries using IDs instead of user-controlled titles or filenames', async () => {
    const api = request(await testServers.listen(app()))
    const title = '客户甲七月发票'
    const filename = '客户甲-专票-123456.pdf'
    const batchId = (await api.post('/api/batches').send({ title }).expect(201)).body.batch.id as string
    const uploaded = await api.post(`/api/batches/${batchId}/items`).attach('files', await pdf('courier'), filename).expect(201)
    const itemId = uploaded.body.items[0].id as string
    await api.patch(`/api/batches/${batchId}/items/${itemId}`).send({ classification_category: '快递费' }).expect(200)
    await api.patch(`/api/batches/${batchId}/items/${itemId}`).send({ amount: 12.34, note: '', confirm_information: true }).expect(200)
    await api.get(`/api/batches/${batchId}/export.xlsx`).expect(200)

    const batchAudit = repository.listAudit().filter((entry) => entry.action.startsWith('batch_'))
    expect(JSON.stringify(batchAudit)).not.toContain(title)
    expect(JSON.stringify(batchAudit)).not.toContain(filename)
    expect(batchAudit).toEqual(expect.arrayContaining([
      expect.objectContaining({ action: 'batch_created', summary: `创建报销批次：${batchId}` }),
      expect.objectContaining({ action: 'batch_items_uploaded', summary: `向报销批次 ${batchId} 上传 1 个发票文件` }),
      expect.objectContaining({ action: 'batch_item_reclassified', summary: `手动调整报销项目分类：${itemId} → 快递费` }),
      expect.objectContaining({ action: 'batch_exported_xlsx', summary: `导出报销批次XLSX：${batchId}` }),
    ]))
  })

  it('holds an export reservation until the PDF response finishes so deletion cannot race its snapshot', async () => {
    const api = request(await testServers.listen(app()))
    const batchId = (await api.post('/api/batches').send({ title: '导出删除互斥' }).expect(201)).body.batch.id as string
    const uploaded = await api.post(`/api/batches/${batchId}/items`).attach('files', await pdf('courier'), 'export-race.pdf').expect(201)
    const itemId = uploaded.body.items[0].id as string
    await api.patch(`/api/batches/${batchId}/items/${itemId}`).send({ classification_category: '快递费' }).expect(200)
    await api.patch(`/api/batches/${batchId}/items/${itemId}`).send({ amount: 12.34, note: '', confirm_information: true }).expect(200)
    let markSourceRead!: () => void
    let releaseSourceRead!: () => void
    const sourceRead = new Promise<void>((resolve) => { markSourceRead = resolve })
    const sourceReleased = new Promise<void>((resolve) => { releaseSourceRead = resolve })
    const racingApp = createApp(repository, {
      storageDir: join(directory, 'uploads'),
      authOverride: { authUserId: 'a-1', username: 'operator', displayName: 'Operator', isPlatformAdmin: false },
      readPdfFile: async (path) => {
        if (path.endsWith('export-race.pdf')) { markSourceRead(); await sourceReleased }
        return readFile(path)
      },
    })

    const exporting = request(await testServers.listen(racingApp)).get(`/api/batches/${batchId}/export.pdf`).then((response) => response)
    await sourceRead
    await api.delete(`/api/batches/${batchId}/items/${itemId}`).expect(409, { message: '该报销批次正在导出，请稍后重试。' })
    releaseSourceRead()
    expect((await exporting).status).toBe(200)
    await api.delete(`/api/batches/${batchId}/items/${itemId}`).expect(200, { deleted: itemId })
  })

  it('truncates only the stored PDF filename component, preserving the original filename in the batch item', async () => {
    const api = request(await testServers.listen(app()))
    const batchId = (await api.post('/api/batches').send({ title: '超长文件名' }).expect(201)).body.batch.id as string
    const originalFilename = `${'测'.repeat(100)}.pdf`
    const upload = await api.post(`/api/batches/${batchId}/items`).attach('files', await pdf('courier'), originalFilename).expect(201)
    expect(upload.body.items[0]).toMatchObject({ original_filename: originalFilename })
    const storedName = (await readdir(join(directory, 'uploads', batchId))).find((name) => name.endsWith('.pdf'))
    expect(storedName).toBeDefined()
    expect(Buffer.byteLength(storedName!)).toBeLessThan(255)
    expect(storedName!.endsWith('.pdf')).toBe(true)
  })

  it('reclassifies existing unclassified invoices immediately after a rule is added', async () => {
    const api = request(await testServers.listen(app()))
    const batchId = (await api.post('/api/batches').send({ title: '规则实时更新' }).expect(201)).body.batch.id as string
    const uploaded = await api.post(`/api/batches/${batchId}/items`)
      .attach('files', await chinesePdf('ZZLIVEPAIR 价税合计 ¥48.00'), 'invoice.pdf')
      .expect(201)
    const item = uploaded.body.items[0]
    expect(item).toMatchObject({ classification_category: '待人工确认', classification_status: 'exception' })

    const saved = await api.put('/api/rules/item-types').send({ key: '实时出租车', default_category: '交通费', keywords: ['ZZLIVEPAIR'] }).expect(200)
    expect(saved.body.reclassified_items).toBe(1)

    const detail = await api.get(`/api/batches/${batchId}`).expect(200)
    expect(detail.body.items).toContainEqual(expect.objectContaining({ id: item.id, matched_item_type_keys: ['实时出租车'], classification_category: '交通费', classification_status: 'auto' }))
    expect(detail.body.exceptions).not.toContainEqual(expect.objectContaining({ batch_item_id: item.id, status: 'open' }))
  })

  it('reclassifies existing toll invoices from their PDF field structure after a custom rule is added', async () => {
    const api = request(await testServers.listen(app()))
    await api.delete(`/api/rules/item-types/${encodeURIComponent('高速费')}`).expect(200)
    const batchId = (await api.post('/api/batches').send({ title: '通行费结构重算' }).expect(201)).body.batch.id as string
    const uploaded = await api.post(`/api/batches/${batchId}/items`)
      .attach('files', await chinesePdf('车牌号\n车辆类型\n通行日期起\n通行日期止'), 'invoice.pdf')
      .expect(201)
    const item = uploaded.body.items[0]
    expect(item).toMatchObject({ classification_category: '车辆费', classification_status: 'auto' })

    const saved = await api.put('/api/rules/item-types').send({ key: '高速费', default_category: '交通费', keywords: ['通行费'] }).expect(200)
    expect(saved.body.reclassified_items).toBe(1)

    const detail = await api.get(`/api/batches/${batchId}`).expect(200)
    expect(detail.body.items).toContainEqual(expect.objectContaining({ id: item.id, matched_item_type_keys: ['高速费'], classification_category: '交通费', classification_status: 'auto' }))
    expect(detail.body.exceptions).not.toContainEqual(expect.objectContaining({ batch_item_id: item.id, status: 'open' }))
  })

  it('reports an honest partial failure when a rule saves but pending-item reclassification fails', async () => {
    const api = request(await testServers.listen(app()))
    const batchId = (await api.post('/api/batches').send({ title: '待重算门禁' }).expect(201)).body.batch.id as string
    vi.spyOn(repository, 'reclassifyRuleAffectedInvoices').mockImplementationOnce(() => { throw new Error('sqlite unavailable') })

    await api.put('/api/rules/item-types').send({ key: '已保存规则', default_category: '其他', keywords: ['PERSISTED_RULE'] }).expect(503, {
      message: '规则已保存，但待确认项目自动重算失败；请稍后再次保存任一规则以重试。',
    })
    expect((await api.get('/api/rules/state').expect(200)).body.item_types).toContainEqual(expect.objectContaining({ key: '已保存规则', keywords: ['PERSISTED_RULE'] }))
    await api.get(`/api/batches/${batchId}/export.xlsx`).expect(503, { message: '规则变更后的批次自动重算尚未完成，请稍后重试。' })
  })

  it('retains full-text item-type evidence for exception defaults beyond the stored text excerpt', async () => {
    const api = request(await testServers.listen(app()))
    await api.put('/api/rules/item-types').send({ key: 'Late evidence A', default_category: '快递费', keywords: ['LATE_EVIDENCE_A'] }).expect(200)
    await api.put('/api/rules/item-types').send({ key: 'Late evidence B', default_category: '交通费', keywords: ['LATE_EVIDENCE_B'] }).expect(200)
    const batchId = (await api.post('/api/batches').send({ title: '长文本开票项目' }).expect(201)).body.batch.id as string
    const uploaded = await api.post(`/api/batches/${batchId}/items`).attach('files', await pdfPages([...Array.from({ length: 30 }, () => 'f'.repeat(80)), 'LATE_EVIDENCE_A LATE_EVIDENCE_B']), 'long.pdf').expect(201)
    const exception = uploaded.body.exceptions[0]
    expect(exception.item_type_candidates).toEqual(expect.arrayContaining([
      { key: 'Late evidence A', default_category: '快递费' },
      { key: 'Late evidence B', default_category: '交通费' },
    ]))

    await api.post(`/api/batches/${batchId}/exceptions/${exception.id}/resolve`).send({ category: '交通费', applyAsDefault: true, itemTypeKey: 'Late evidence A' }).expect(200)
    expect((await api.get('/api/rules/state').expect(200)).body.item_types).toContainEqual(expect.objectContaining({ key: 'Late evidence A', default_category: '交通费' }))
    expect(repository.listRuleBackups()[0]).toEqual(expect.objectContaining({ reason: '从报销批次调整规则：Late evidence A → 交通费' }))
  })

  it('blocks exports with open exceptions and returns the exception resolved by manual reclassification', async () => {
    const api = request(await testServers.listen(app()))
    const batchId = (await api.post('/api/batches').send({ title: '待审核导出' }).expect(201)).body.batch.id as string
    const uploaded = await api.post(`/api/batches/${batchId}/items`).attach('files', await pdf(), 'unreadable.pdf').expect(201)
    const item = uploaded.body.items[0]
    const exception = uploaded.body.exceptions[0]
    const exportError = { message: '还有 1 项未处理，请先在分类审核中处理完所有异常再导出。' }
    await api.get(`/api/batches/${batchId}/export.xlsx`).expect(400, exportError)
    await api.get(`/api/batches/${batchId}/export.pdf`).expect(400, exportError)

    const reclassified = await api.patch(`/api/batches/${batchId}/items/${item.id}`).send({ classification_category: '快递费' }).expect(200)
    expect(reclassified.body).toMatchObject({ item: { id: item.id, classification_status: 'confirmed' }, resolvedException: { id: exception.id, status: 'resolved', batch_item_id: item.id, resolved_category: '快递费' } })
    expect((await api.patch(`/api/batches/${batchId}/items/${item.id}`).send({ classification_category: '快递费' }).expect(200)).body.resolvedException).toBeNull()
  })

  it('rejects pairing an invoice exception so the invoice remains present for export', async () => {
    const api = request(await testServers.listen(app()))
    await api.put('/api/rules/item-types').send({ key: 'Taxi pairing test', default_category: '交通费', keywords: ['TAXI'] }).expect(200)
    const batchId = (await api.post('/api/batches').send({ title: '发票不可配对' }).expect(201)).body.batch.id as string
    const uploaded = await api.post(`/api/batches/${batchId}/items`)
      .attach('files', await pdf(), 'unreadable.pdf')
      .attach('files', await pdf('TAXI'), 'taxi.pdf')
      .expect(201)
    const unreadable = uploaded.body.items.find((item: { original_filename: string }) => item.original_filename === 'unreadable.pdf')
    const invoice = uploaded.body.items.find((item: { original_filename: string }) => item.original_filename === 'taxi.pdf')
    const exception = uploaded.body.exceptions.find((entry: { batch_item_id: string }) => entry.batch_item_id === unreadable.id)
    await api.post(`/api/batches/${batchId}/exceptions/${exception.id}/resolve`).send({ pairWithItemId: invoice.id }).expect(400, { message: '行程单合并功能已停用，请删除该行程单' })

    const detail = await api.get(`/api/batches/${batchId}`).expect(200)
    expect(detail.body.items).toContainEqual(expect.objectContaining({ id: unreadable.id, kind: 'invoice', paired_item_id: null }))
    expect(detail.body.exceptions).toContainEqual(expect.objectContaining({ id: exception.id, status: 'open' }))
  })

  it('runs the reimbursement workbench upload, exclusion, exception, reorder, export, and ownership flows', async () => {
    const api = request(await testServers.listen(app()))
    await api.put('/api/rules/item-types').send({ key: 'Taxi test item', default_category: '交通费', keywords: ['TAXI'] }).expect(200)
    const created = await api.post('/api/batches').send({ title: '七月报销' }).expect(201)
    const batchId = created.body.batch.id as string
    const initialUpload = await api.post(`/api/batches/${batchId}/items`)
      .attach('files', await pdf('TAXI', 2), 'taxi.pdf')
      .attach('files', await chinesePdf('航空运输电子客票行程单'), 'taxi-行程单.pdf')
      .expect(201)
    const invoice = initialUpload.body.items[0]
    expect(invoice).toMatchObject({ classification_category: '交通费', classification_status: 'auto' })
    expect(initialUpload.body).toMatchObject({ excluded_itineraries: [], exceptions: [], attachments: [{ original_filename: 'taxi-行程单.pdf' }] })

    const unreadableUpload = await api.post(`/api/batches/${batchId}/items`).attach('files', await pdf(), 'scan.pdf').expect(201)
    const unreadable = unreadableUpload.body.items[0]
    const unreadableException = unreadableUpload.body.exceptions[0]
    expect(unreadable).toMatchObject({ classification_status: 'exception', classification_category: '无法读取-待处理' })
    expect(unreadableException).toMatchObject({ batch_item_id: unreadable.id, status: 'open' })

    const orphanUpload = await api.post(`/api/batches/${batchId}/items`).attach('files', await chinesePdf('航空运输电子客票行程单'), 'orphan-行程单.pdf').expect(201)
    expect(orphanUpload.body).toMatchObject({ items: [], exceptions: [], excluded_itineraries: [], attachments: [{ original_filename: 'orphan-行程单.pdf' }] })

    const detail = await api.get(`/api/batches/${batchId}`).expect(200)
    expect(detail.body.items).toHaveLength(2)
    await request(await testServers.listen(app('a-2'))).get(`/api/batches/${batchId}`).expect(404, { message: '未找到该批次' })
    await api.get(`/api/batches/${batchId}/items/${invoice.id}/file`).expect(200).expect('content-type', /application\/pdf/)
    await request(await testServers.listen(app('a-2'))).get(`/api/batches/${batchId}/items/${invoice.id}/file`).expect(404, { message: '未找到该发票文件' })
    await request(await testServers.listen(app('a-2'))).get(`/api/batches/${batchId}/export.xlsx`).expect(404, { message: '未找到该批次' })
    await request(await testServers.listen(app('a-2'))).get(`/api/batches/${batchId}/export.pdf`).expect(404, { message: '未找到该批次' })
    await request(await testServers.listen(app('a-2'))).patch(`/api/batches/${batchId}/items/${unreadable.id}`).send({ classification_category: '快递费' }).expect(404, { message: '未找到该批次' })
    await request(await testServers.listen(app('a-2'))).patch(`/api/batches/${batchId}/items/reorder`).send({ order: detail.body.items.map((item: { id: string }) => item.id) }).expect(404, { message: '未找到该批次' })

    await api.patch(`/api/batches/${batchId}/items/${unreadable.id}`).send({ amount: 0.009 }).expect(400, { message: '金额最多只能保留两位小数' })
    await api.patch(`/api/batches/${batchId}/items/${unreadable.id}`).send({ classification_category: '快递费', amount: 321.45, note: '客户资料寄送', confirm_information: true }).expect(200)
    await api.patch(`/api/batches/${batchId}/items/${invoice.id}`).send({ classification_category: '交通费', amount: 48, note: '', confirm_information: true }).expect(200)
    const reordered = [unreadable.id, invoice.id]
    await api.patch(`/api/batches/${batchId}/items/reorder`).send({ order: reordered }).expect(200)
    const afterReorder = await api.get(`/api/batches/${batchId}`).expect(200)
    expect(afterReorder.body.items.map((item: { id: string }) => item.id)).toEqual(reordered)

    const xlsx = await api.get(`/api/batches/${batchId}/export.xlsx`).buffer(true).parse((response, callback) => {
      const chunks: Buffer[] = []
      response.on('data', (chunk: Buffer) => chunks.push(chunk))
      response.on('end', () => callback(null, Buffer.concat(chunks)))
    }).expect(200)
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(xlsx.body)
    const sheet = workbook.getWorksheet('报销台账')!
    expect(sheet.getRow(1).values).toEqual([
      undefined,
      '序号',
      '开票日期',
      '发票名称',
      '归属的报销类目',
      '金额',
      '发票类型',
      '税额',
      '备注',
    ])
    expect(sheet.getRow(2).values).toEqual([
      undefined,
      1,
      undefined,
      'scan.pdf',
      '快递费',
      321.45,
      '普通发票',
      undefined,
      '客户资料寄送',
    ])
    const rows = sheet.getColumn(3).values.slice(2)
    expect(rows).toEqual(['scan.pdf', 'taxi.pdf'])
    repository.updatePdfExportSettings({
      separator: '-',
      fields: ['sequence', 'reimbursement_date', 'filename', 'category', 'amount'],
    }, { authUserId: 'admin-1', displayName: 'Administrator' })
    const exportedPdf = await api.get(`/api/batches/${batchId}/export.pdf`).buffer(true).parse((response, callback) => {
      const chunks: Buffer[] = []
      response.on('data', (chunk: Buffer) => chunks.push(chunk))
      response.on('end', () => callback(null, Buffer.concat(chunks)))
    }).expect(200)
    expect((await PDFDocument.load(exportedPdf.body)).getPageCount()).toBe(3)
    const exportedParser = new PDFParse({ data: exportedPdf.body })
    const exportedText = (await exportedParser.getText()).text
    await exportedParser.destroy()
    expect(exportedText).toMatch(/序号\s+1\s*-\s*报销日期\s+2026-07-17/u)
    expect(exportedText).not.toContain('报销人')
    expect(exportedText).toMatch(/文件\s+scan\.pdf\s*-\s*类目\s+快递费/u)
    expect(exportedText).toContain('金额 ¥321.45')

    await api.put('/api/rules/item-types').send({ key: 'Defaultable test item', default_category: '快递费', keywords: ['TARGET'] }).expect(200)
    await api.put('/api/rules/item-types').send({ key: 'Competing test item', default_category: '交通费', keywords: ['OTHERR'] }).expect(200)
    const defaultsBatch = (await api.post('/api/batches').send({ title: '默认分类' }).expect(201)).body.batch.id as string
    const defaultsUpload = await api.post(`/api/batches/${defaultsBatch}/items`).attach('files', await pdf('TARGET OTHERR'), 'default.pdf').expect(201)
    const defaultsException = defaultsUpload.body.exceptions[0]
    expect(defaultsException.item_type_candidates).toEqual(expect.arrayContaining([
      { key: 'Defaultable test item', default_category: '快递费' },
      { key: 'Competing test item', default_category: '交通费' },
    ]))
    const defaultsDetail = await api.get(`/api/batches/${defaultsBatch}`).expect(200)
    expect(defaultsDetail.body.exceptions[0].item_type_candidates).toEqual(expect.arrayContaining([
      { key: 'Defaultable test item', default_category: '快递费' },
      { key: 'Competing test item', default_category: '交通费' },
    ]))
    await api.post(`/api/batches/${defaultsBatch}/exceptions/${defaultsException.id}/resolve`).send({ category: '交通费', applyAsDefault: true }).expect(400, { message: '该票据同时命中多个开票项目，请明确指定 itemTypeKey 后再设为默认分类。' })
    expect((await api.get('/api/rules/state').expect(200)).body.item_types).toContainEqual(expect.objectContaining({ key: 'Defaultable test item', default_category: '快递费' }))
    await api.post(`/api/batches/${defaultsBatch}/exceptions/${defaultsException.id}/resolve`).send({ category: '交通费', applyAsDefault: false }).expect(200)

    const explicitBatch = (await api.post('/api/batches').send({ title: '明确项目默认分类' }).expect(201)).body.batch.id as string
    const explicitUpload = await api.post(`/api/batches/${explicitBatch}/items`).attach('files', await pdf('TARGET OTHERR'), 'explicit.pdf').expect(201)
    const explicitException = explicitUpload.body.exceptions[0]
    await api.post(`/api/batches/${explicitBatch}/exceptions/${explicitException.id}/resolve`).send({ category: '交通费', applyAsDefault: true, itemTypeKey: 'Defaultable test item' }).expect(200)
    expect((await api.get('/api/rules/state').expect(200)).body.item_types).toContainEqual(expect.objectContaining({ key: 'Defaultable test item', default_category: '交通费' }))
    expect((await api.get('/api/audit').expect(200)).body.audit).toContainEqual(expect.objectContaining({ action: 'item_type_moved', categoryName: 'Defaultable test item', summary: '异常处理设为默认分类：Defaultable test item → 交通费' }))
  }, 15_000)

  it('protects its internal health endpoint', async () => {
    await request(await testServers.listen(app())).get('/internal/platform/health').expect(401)
    await request(await testServers.listen(app())).get('/internal/platform/health').set('x-trada-internal-token', 'dev-internal-token').expect(200, { ok: true })
  })

  it('derives the reimbursement person from the authenticated owner instead of accepting a per-invoice override', async () => {
    const api = request(await testServers.listen(app()))
    const batchId = (await api.post('/api/batches').send({ title: '报销人边界' }).expect(201)).body.batch.id as string
    const uploaded = await api.post(`/api/batches/${batchId}/items`).attach('files', await pdf('courier'), 'owner.pdf').expect(201)
    const itemId = uploaded.body.items[0].id as string

    await api.patch(`/api/batches/${batchId}/items/${itemId}`)
      .send({ reimbursement_person: '冒充的报销人' })
      .expect(400, { message: '报销人由当前登录身份确定，不能在发票上修改' })

    const detail = await api.get(`/api/batches/${batchId}`).expect(200)
    expect(detail.body.items[0]).not.toHaveProperty('reimbursement_person')
  })
})
