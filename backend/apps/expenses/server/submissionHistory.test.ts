import ExcelJS from 'exceljs'
import { lstat, mkdir, mkdtemp, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { PDFDocument } from 'pdf-lib'
import request from 'supertest'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createApp } from './createApp.js'
import type { FeishuApi } from './feishuApi.js'
import { ExpensesFeishuIntegration } from './feishuIntegration.js'
import { createRepository, type Repository } from './repository.js'

const fontPath = resolve(process.cwd(), 'server/assets/NotoSansSC-Regular.ttf')

async function makeSimplePdfBuffer(textLabel = 'test'): Promise<Buffer> {
  const doc = await PDFDocument.create()
  const page = doc.addPage([400, 300])
  const safeAscii = textLabel.replace(/[^\x20-\x7e]/gu, '_') || 'invoice'
  page.drawText(safeAscii, { x: 20, y: 150, size: 12 })
  return Buffer.from(await doc.save())
}

async function makeValidXlsxBuffer(): Promise<Buffer> {
  const wb = new ExcelJS.Workbook()
  const sheet = wb.addWorksheet('附加明细')
  sheet.columns = [
    { header: '序号', key: 'no', width: 10 },
    { header: '说明', key: 'desc', width: 30 },
    { header: '金额', key: 'amt', width: 16, style: { numFmt: '¥#,##0.00' } },
  ]
  sheet.addRow({ no: 1, desc: '会务物料采买清单', amt: 280 })
  return Buffer.from(await wb.xlsx.writeBuffer())
}

function makeFakeApi(overrides: Partial<FeishuApi> = {}): FeishuApi & { instanceCounter: number } {
  const state = { instanceCounter: 0 }
  const instanceOwners = new Map<string, string>()
  const definition = {
    approval_name: '费用报销',
    form: JSON.stringify([
      { id: 'w-reason', name: '报销事由', type: 'textarea', required: true },
      {
        id: 'w-details', name: '费用明细', type: 'fieldList', required: true,
        children: [
          { id: 'w-type', name: '报销类型', type: 'radioV2', required: true, option: [{ value: 'opt-travel', text: '差旅费' }] },
          { id: 'w-content', name: '费用内容', type: 'input', required: true },
          { id: 'w-date', name: '发生日期', type: 'date', required: true },
          { id: 'w-amount', name: '金额', type: 'amount', required: true },
        ],
      },
      { id: 'w-account', name: '收款账户', type: 'textarea', required: true },
      { id: 'w-attach', name: '附件', type: 'attachmentV2', required: false },
    ]),
  }

  return {
    get instanceCounter() { return state.instanceCounter },
    getApprovalDefinition: vi.fn().mockResolvedValue(definition),
    getApprovalInstance: vi.fn().mockImplementation(async (_conn, code: string) => {
      const owner = instanceOwners.get(code) ?? 'feishu-user-1'
      return {
        approval_code: 'approval-code',
        approval_name: '费用报销',
        instance_code: code,
        serial_number: `SN-${code}`,
        user_id: owner,
        department_id: 'dept-1',
        start_time: String(new Date('2026-12-01T09:00:00+08:00').getTime()),
        status: 'APPROVED',
        form: JSON.stringify([
          { id: 'w-reason', name: '报销事由', type: 'textarea', value: '差旅报销' },
        ]),
        timeline: [
          { type: 'START', user_id: owner, create_time: String(new Date('2026-12-01T09:00:00+08:00').getTime()) },
          { type: 'PASS', user_id: 'feishu-approver-9', task_id: 't-1', create_time: String(new Date('2026-12-02T10:00:00+08:00').getTime()), comment: '同意' },
        ],
        task_list: [{ id: 't-1', node_name: '财务审批', user_id: 'feishu-approver-9', status: 'APPROVED' }],
      }
    }),
    queryApprovalInstances: vi.fn().mockResolvedValue([]),
    getContactUser: vi.fn().mockResolvedValue({ data: null, permissionDenied: true }),
    getContactDepartment: vi.fn().mockResolvedValue({ data: null, permissionDenied: true }),
    subscribeApproval: vi.fn().mockResolvedValue(undefined),
    exchangeOauthCode: vi.fn().mockResolvedValue('oauth-token'),
    getUserInfo: vi.fn().mockResolvedValue({ user_id: 'feishu-user-1', name: '员工甲' }),
    uploadFile: vi.fn().mockImplementation(async (_c, name: string) => `${name}-code`),
    recoverInstance: vi.fn().mockResolvedValue(''),
    createInstance: vi.fn().mockImplementation(async (_conn, input: { userId: string }) => {
      state.instanceCounter += 1
      const code = `instance-${state.instanceCounter}`
      instanceOwners.set(code, input.userId)
      return code
    }),
    resubmitTask: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  }
}

describe('Expenses submission history, 6-archive FIFO pruning, IDOR isolation, and merged print', () => {
  const dirs: string[] = []
  let repo: Repository | undefined
  let integration: ExpensesFeishuIntegration | undefined

  afterEach(async () => {
    integration?.close()
    repo?.close()
    integration = undefined
    repo = undefined
    while (dirs.length) await rm(dirs.pop()!, { recursive: true, force: true })
  })

  async function setupFixture(apiOverrides: Partial<FeishuApi> = {}) {
    const dir = await mkdtemp(join(tmpdir(), 'expenses-history-'))
    dirs.push(dir)
    const sqlitePath = join(dir, 'expenses.sqlite')
    const storageDir = join(dir, 'uploads')
    await mkdir(storageDir, { recursive: true })
    let tick = new Date('2026-12-01T08:00:00Z').getTime()
    const now = () => {
      tick += 1000
      return new Date(tick)
    }
    repo = createRepository({ sqlitePath, now })
    const api = makeFakeApi(apiOverrides)
    integration = new ExpensesFeishuIntegration(sqlitePath, repo, 'test-key', api, { now, storageDir, pdfFontPath: fontPath })
    const admin = { authUserId: 'admin-1', username: 'admin', displayName: '管理员', isPlatformAdmin: true }
    const user1 = { authUserId: 'user-1', username: 'u1', displayName: '员工甲', isPlatformAdmin: false }
    const user2 = { authUserId: 'user-2', username: 'u2', displayName: '员工乙', isPlatformAdmin: false }

    integration.saveConnection({
      id: 'primary',
      name: '广荟飞书',
      appId: 'app-id',
      appSecret: 'app-secret',
      approvalCode: 'approval-code',
      oauthRedirectUrl: 'http://localhost/cb',
      enabled: true,
      submitMode: 'automatic',
      fields: {
        reason: 'w-reason',
        details: 'w-details',
        detailType: 'w-type',
        detailContent: 'w-content',
        detailDate: 'w-date',
        detailAmount: 'w-amount',
        account: 'w-account',
        attachments: 'w-attach',
      },
      categoryOptions: { 差旅费: 'opt-travel' },
    }, admin)

    await integration.upsertIdentityLink({ connectionId: 'primary', authUserId: admin.authUserId, feishuUserId: 'feishu-admin-1', feishuUserName: '管理员', accountOptionId: '' }, admin)
    await integration.upsertIdentityLink({ connectionId: 'primary', authUserId: user1.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '员工甲', accountOptionId: '' }, admin)
    await integration.upsertIdentityLink({ connectionId: 'primary', authUserId: user2.authUserId, feishuUserId: 'feishu-user-2', feishuUserName: '员工乙', accountOptionId: '' }, admin)
    integration.updateReceiptAccountSetting('户名：管理员\n收款人账号：6221\n收款人账号开户行：中行', admin)
    integration.updateReceiptAccountSetting('户名：员工甲\n收款人账号：6222\n收款人账号开户行：工行', user1)
    integration.updateReceiptAccountSetting('户名：员工乙\n收款人账号：6223\n收款人账号开户行：招行', user2)

    const app = createApp(repo, {
      storageDir,
      pdfFontPath: fontPath,
      feishuIntegration: integration,
      now,
      platformAuthMode: 'required',
      verifyPlatformAccess: async ({ sessionToken, previewToken }) => {
        const actor = sessionToken === 'admin' ? admin : sessionToken === 'user2' ? user2 : user1
        return {
          accountId: actor.authUserId,
          username: actor.username,
          displayName: actor.displayName,
          isPlatformAdmin: actor.isPlatformAdmin,
          moduleKey: 'expenses',
          ...(previewToken ? {
            readonlyPreview: {
              id: 'preview-1',
              actor: { accountId: 'admin-1', username: 'admin', displayName: '管理员', isPlatformAdmin: true as const },
              target: { accountId: actor.authUserId, username: actor.username, displayName: actor.displayName },
              readOnly: true as const,
              expiresAt: '2026-12-31T00:00:00.000Z',
            },
          } : {}),
        }
      },
    })

    const asUser = (who: 'admin' | 'user1' | 'user2', readonly = false) =>
      readonly
        ? `passauth_session=${who}; passauth_readonly_preview=preview-token`
        : `passauth_session=${who}`

    return { dir, sqlitePath, storageDir, app, api, repo: repo!, integration: integration!, admin, user1, user2, asUser }
  }

  async function createAndSubmitBatch(
    ctx: Awaited<ReturnType<typeof setupFixture>>,
    actor: { authUserId: string; username: string; displayName: string; isPlatformAdmin: boolean },
    title: string,
    opts: { withAttachments?: boolean; nullAmount?: boolean } = {},
  ) {
    const batch = ctx.repo.createBatch(title, actor, { connectionId: 'primary', approvalCode: 'approval-code' })
    const batchDir = join(ctx.storageDir, batch.id)
    await mkdir(batchDir, { recursive: true })
    const pdfBuf = await makeSimplePdfBuffer(title)
    const itemId = `item-${batch.id}`
    const itemPath = join(batchDir, `${itemId}.pdf`)
    await writeFile(itemPath, pdfBuf)
    const attachments = []
    if (opts.withAttachments) {
      const attPdfPath = join(batchDir, `att-pdf-${batch.id}.pdf`)
      const attXlsxPath = join(batchDir, `att-xlsx-${batch.id}.xlsx`)
      const attBadXlsxPath = join(batchDir, `att-bad-${batch.id}.xlsx`)
      const attDocxPath = join(batchDir, `att-docx-${batch.id}.docx`)
      await writeFile(attPdfPath, await makeSimplePdfBuffer('batch-pdf'))
      await writeFile(attXlsxPath, await makeValidXlsxBuffer())
      await writeFile(attBadXlsxPath, Buffer.from('corrupt-xlsx-bytes'))
      await writeFile(attDocxPath, Buffer.from('PK\x03\x04fake-docx'))
      attachments.push(
        { id: `att-pdf-${batch.id}`, kind: 'itinerary' as const, originalFilename: '整单行程.pdf', storedPath: attPdfPath, storedSizeBytes: 100, mediaType: 'application/pdf' as const, contentSha256: `sha-pdf-${batch.id}` },
        { id: `att-xlsx-${batch.id}`, kind: 'itinerary' as const, originalFilename: '附加台账.xlsx', storedPath: attXlsxPath, storedSizeBytes: 200, mediaType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' as const, contentSha256: `sha-xlsx-${batch.id}` },
        { id: `att-bad-${batch.id}`, kind: 'itinerary' as const, originalFilename: '加密明细.xlsx', storedPath: attBadXlsxPath, storedSizeBytes: 50, mediaType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' as const, contentSha256: `sha-bad-${batch.id}` },
        { id: `att-docx-${batch.id}`, kind: 'itinerary' as const, originalFilename: '说明文档.docx', storedPath: attDocxPath, storedSizeBytes: 60, mediaType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' as const, contentSha256: `sha-docx-${batch.id}` },
      )
    }

    ctx.repo.addBatchUpload(batch.id, actor.authUserId, [{
      id: itemId,
      kind: 'invoice',
      originalFilename: `${title}.pdf`,
      storedPath: itemPath,
      storedSizeBytes: pdfBuf.byteLength,
      mediaType: 'application/pdf',
      recognitionMethod: 'pdf_text',
      contentSha256: `sha-${batch.id}`,
      invoiceIdentity: null,
      extractedTextExcerpt: '差旅费',
      classificationCategory: '差旅费',
      classificationStatus: 'confirmed',
      amountCents: opts.nullAmount ? null : 12345,
      amountVerificationStatus: 'verified',
      invoiceType: '普通发票',
      taxAmountCents: null,
    }], attachments, actor)

    const preview = await ctx.integration.preview(batch.id, actor, 'primary')
    const submitted = await ctx.integration.submit(batch.id, actor, { ...preview, reimbursementPurpose: title })
    const row = new DatabaseSync(ctx.sqlitePath, { readOnly: true })
      .prepare('select id from expenses_feishu_submissions where instance_code = ?')
      .get(submitted.instanceCode) as { id: string }
    expect(submitted.submissionId).toBe(row.id)
    return { batchId: batch.id, submissionId: row.id, instanceCode: submitted.instanceCode, itemPath }
  }

  it('retains 6 full submission archives with FIFO pruning on the 7th, preserves returned submissions, and isolates workbench drafts', async () => {
    const ctx = await setupFixture()

    const first = await createAndSubmitBatch(ctx, ctx.user1, '报销-1', { withAttachments: true })
    // Mark the 2nd submission as returned so it is exempt from FIFO pruning
    const second = await createAndSubmitBatch(ctx, ctx.user1, '报销-2-退回中')
    const db = new DatabaseSync(ctx.sqlitePath)
    db.prepare("update expenses_feishu_submissions set return_task_id='task-ret', return_reason='补材料' where id=?").run(second.submissionId)
    db.prepare("insert into expenses_feishu_events_v2 (id, connection_id, instance_code, applicant_feishu_user_id, event_status, status, attempts, error_message, created_at, updated_at) values ('ev-ret', 'primary', ?, 'feishu-user-1', 'PENDING', 'done', 1, '', '2026-12-01T09:00:00Z', '2026-12-01T09:00:00Z')").run(second.instanceCode)
    db.close()

    const third = await createAndSubmitBatch(ctx, ctx.user1, '报销-3')
    const fourth = await createAndSubmitBatch(ctx, ctx.user1, '报销-4')
    const fifth = await createAndSubmitBatch(ctx, ctx.user1, '报销-5')
    const sixth = await createAndSubmitBatch(ctx, ctx.user1, '报销-6')

    // Create a workbench draft and clear workbench -> archived submissions must remain intact
    const draft = ctx.repo.createBatch('工作台未提交草稿', ctx.user1)
    expect(ctx.repo.listBatches(ctx.user1.authUserId)).toHaveLength(1)
    await request(ctx.app).delete('/api/batches').set('Cookie', ctx.asUser('user1')).expect(200)
    expect((await lstat(join(ctx.storageDir, sixth.batchId))).isDirectory()).toBe(true)
    expect(draft.id).toBeTruthy()

    // Submit 7th -> first (oldest non-returned) gets pruned, second (returned) is exempt
    const seventh = await createAndSubmitBatch(ctx, ctx.user1, '报销-7', { withAttachments: true })

    await expect(stat(first.itemPath)).rejects.toThrow()
    expect((await stat(join(ctx.storageDir, second.batchId))).isDirectory()).toBe(true)
    expect((await stat(join(ctx.storageDir, seventh.batchId))).isDirectory()).toBe(true)

    const listRes = await request(ctx.app).get('/api/history/submissions').set('Cookie', ctx.asUser('user1')).expect(200)
    expect(listRes.body.submissions).toHaveLength(7)
    const prunedEntry = listRes.body.submissions.find((s: { id: string }) => s.id === first.submissionId)
    const returnedEntry = listRes.body.submissions.find((s: { id: string }) => s.id === second.submissionId)
    expect(prunedEntry.archiveStatus).toBe('pruned')
    expect(returnedEntry.archiveStatus).toBe('retained')
    expect(returnedEntry.status).toBe('returned')
    expect(returnedEntry.returnReason).toBe('补材料')
    expect(returnedEntry.canRevise).toBe(true)
    expect(listRes.body.submissions.find((s: { id: string }) => s.id === third.submissionId).archiveStatus).toBe('retained')
    expect(listRes.body.submissions.find((s: { id: string }) => s.id === fourth.submissionId).archiveStatus).toBe('retained')
    expect(listRes.body.submissions.find((s: { id: string }) => s.id === fifth.submissionId).archiveStatus).toBe('retained')
    expect(listRes.body.submissions.find((s: { id: string }) => s.id === sixth.submissionId).archiveStatus).toBe('retained')

    // Pruned record still keeps text invoice & attachment summary (without zero-filling null)
    const prunedDetail = await request(ctx.app).get(`/api/history/submissions/${first.submissionId}`).set('Cookie', ctx.asUser('user1')).expect(200)
    expect(prunedDetail.body.invoices).toHaveLength(1)
    expect(prunedDetail.body.invoices[0].taxAmountCents).toBeNull()
    expect(prunedDetail.body.standaloneFiles.some((f: { filename: string; available: boolean }) => f.filename === '说明文档.docx' && !f.available)).toBe(true)
    await request(ctx.app).get(`/api/history/submissions/${first.submissionId}/print.pdf?includeApprovalForm=0`).set('Cookie', ctx.asUser('user1')).expect(409)

    // Retained 7th submission includes valid xlsx in printableFiles and corrupt xlsx + docx in standaloneFiles
    const seventhDetail = await request(ctx.app).get(`/api/history/submissions/${seventh.submissionId}`).set('Cookie', ctx.asUser('user1')).expect(200)
    expect(seventhDetail.body.printableFiles.map((f: { filename: string }) => f.filename)).toEqual([
      '费用报销审批单.pdf',
      '报销明细.xlsx',
      '报销附件.pdf',
      '整单行程.pdf',
      '附加台账.xlsx',
    ])
    expect(seventhDetail.body.standaloneFiles.map((f: { filename: string }) => f.filename)).toEqual([
      '加密明细.xlsx',
      '说明文档.docx',
    ])
    expect(seventhDetail.body.printWarnings.some((w: string) => w.includes('通讯录'))).toBe(true)

    // Merged print succeeds without blocking on corrupt xlsx or missing contact permission
    const mergedPdfRes = await request(ctx.app)
      .get(`/api/history/submissions/${seventh.submissionId}/print.pdf`)
      .set('Cookie', ctx.asUser('user1'))
      .expect(200)
    const mergedDoc = await PDFDocument.load(mergedPdfRes.body)
    expect(mergedDoc.getPageCount()).toBeGreaterThanOrEqual(5)
    const headerWarnings = JSON.parse(decodeURIComponent(String(mergedPdfRes.headers['x-expenses-print-warnings'])))
    expect(headerWarnings.some((w: string) => w.includes('通讯录'))).toBe(true)
    expect(headerWarnings.some((w: string) => w.includes('加密明细.xlsx'))).toBe(true)
    expect(headerWarnings.some((w: string) => w.includes('说明文档.docx'))).toBe(true)
  })

  it('enforces strict per-user IDOR isolation (404 on cross-user list/detail queries), skips unverified approval forms, and keeps readonlyPreview 100% in-memory with zero temp files', async () => {
    const ctx = await setupFixture()
    const sub1 = await createAndSubmitBatch(ctx, ctx.user1, '甲的报销', { withAttachments: true })
    const sub2 = await createAndSubmitBatch(ctx, ctx.user2, '乙的报销')
    const subAdmin = await createAndSubmitBatch(ctx, ctx.admin, '管理员自己的报销')

    // User 2 cannot pass another ownerAuthUserId or access User 1's submission/files -> always 404
    const listOwnU2 = await request(ctx.app).get('/api/history/submissions').set('Cookie', ctx.asUser('user2')).expect(200)
    expect(listOwnU2.body.submissions).toHaveLength(1)
    expect(listOwnU2.body.submissions[0].id).toBe(sub2.submissionId)

    await request(ctx.app).get('/api/history/submissions?ownerAuthUserId=user-1').set('Cookie', ctx.asUser('user2')).expect(404)
    await request(ctx.app).get('/api/feishu/inbox?ownerAuthUserId=user-1').set('Cookie', ctx.asUser('user2')).expect(404)
    await request(ctx.app).get(`/api/history/submissions/${sub1.submissionId}`).set('Cookie', ctx.asUser('user2')).expect(404)
    await request(ctx.app).get(`/api/history/submissions/${sub1.submissionId}/approval-form.pdf`).set('Cookie', ctx.asUser('user2')).expect(404)
    await request(ctx.app).get(`/api/history/submissions/${sub1.submissionId}/print.pdf`).set('Cookie', ctx.asUser('user2')).expect(404)
    await request(ctx.app).get(`/api/history/submissions/${sub1.submissionId}/files/artifact/merged_pdf`).set('Cookie', ctx.asUser('user2')).expect(404)

    // Platform admin ALSO gets 404 on cross-user ownerAuthUserId query & cross-user endpoints
    const adminList = await request(ctx.app).get('/api/history/submissions').set('Cookie', ctx.asUser('admin')).expect(200)
    expect(adminList.body.submissions).toHaveLength(1)
    expect(adminList.body.submissions[0].id).toBe(subAdmin.submissionId)
    expect(adminList.body.submitters).toBeUndefined()
    await request(ctx.app).get('/api/history/submissions?ownerAuthUserId=user-1').set('Cookie', ctx.asUser('admin')).expect(404)
    await request(ctx.app).get('/api/feishu/inbox?ownerAuthUserId=user-1').set('Cookie', ctx.asUser('admin')).expect(404)
    await request(ctx.app).get(`/api/history/submissions/${sub1.submissionId}`).set('Cookie', ctx.asUser('admin')).expect(404)
    await request(ctx.app).get(`/api/history/submissions/${sub1.submissionId}/approval-form.pdf`).set('Cookie', ctx.asUser('admin')).expect(404)
    await request(ctx.app).get(`/api/history/submissions/${sub1.submissionId}/print.pdf`).set('Cookie', ctx.asUser('admin')).expect(404)
    await request(ctx.app).get(`/api/history/submissions/${sub1.submissionId}/files/artifact/merged_pdf`).set('Cookie', ctx.asUser('admin')).expect(404)

    // Delete archived snapshot rows for sub1 to force full in-memory rebuild on readonlyPreview,
    // and isolate TMPDIR to assert ZERO temporary files are written anywhere on disk!
    const db = new DatabaseSync(ctx.sqlitePath)
    const oldRows = db.prepare('select stored_path from expenses_submission_files where submission_id = ?').all(sub1.submissionId) as Array<{ stored_path: string }>
    db.prepare('delete from expenses_submission_files where submission_id = ?').run(sub1.submissionId)
    db.close()
    for (const r of oldRows) await rm(r.stored_path, { force: true })

    const isolatedTmp = await mkdtemp(join(tmpdir(), 'expenses-readonly-tmp-'))
    dirs.push(isolatedTmp)
    const prevTmpdir = process.env.TMPDIR
    process.env.TMPDIR = isolatedTmp
    try {
      await request(ctx.app)
        .get(`/api/history/submissions/${sub1.submissionId}/print.pdf`)
        .set('Cookie', ctx.asUser('user1', true))
        .set('x-trada-preview-id', 'preview-1')
        .expect(200)
      await request(ctx.app)
        .get(`/api/history/submissions/${sub1.submissionId}/approval-form.pdf`)
        .set('Cookie', ctx.asUser('user1', true))
        .set('x-trada-preview-id', 'preview-1')
        .expect(200)
      expect(await readdir(isolatedTmp)).toEqual([])
    } finally {
      if (prevTmpdir === undefined) delete process.env.TMPDIR
      else process.env.TMPDIR = prevTmpdir
    }

    const verifyDb = new DatabaseSync(ctx.sqlitePath, { readOnly: true })
    const afterCount = (verifyDb.prepare('select count(*) as cnt from expenses_submission_files where submission_id = ?').get(sub1.submissionId) as { cnt: number }).cnt
    verifyDb.close()
    expect(afterCount).toBe(0)

    // Strict ownership verification: when Feishu instance omits approval_code or mismatches user_id,
    // /approval-form.pdf rejects with 409, while /print.pdf omits approval form and prints local attachments with warning!
    ctx.api.getApprovalInstance = vi.fn().mockResolvedValue({
      instance_code: sub1.instanceCode,
      approval_code: '',
      user_id: 'another-feishu-user',
      status: 'APPROVED',
    })
    await request(ctx.app).get(`/api/history/submissions/${sub1.submissionId}/approval-form.pdf`).set('Cookie', ctx.asUser('user1')).expect(409)
    const detailFallback = await request(ctx.app).get(`/api/history/submissions/${sub1.submissionId}`).set('Cookie', ctx.asUser('user1')).expect(200)
    expect(detailFallback.body.printableFiles.some((f: { category: string }) => f.category === 'approval_form')).toBe(false)
    expect(detailFallback.body.printWarnings.some((w: string) => w.includes('归属与实例绑定证据'))).toBe(true)

    const fallbackPrint = await request(ctx.app).get(`/api/history/submissions/${sub1.submissionId}/print.pdf`).set('Cookie', ctx.asUser('user1')).expect(200)
    const fallbackWarnings = JSON.parse(decodeURIComponent(String(fallbackPrint.headers['x-expenses-print-warnings'])))
    expect(fallbackWarnings.some((w: string) => w.includes('跳过审批单正文'))).toBe(true)
    const fallbackDoc = await PDFDocument.load(fallbackPrint.body)
    expect(fallbackDoc.getPageCount()).toBeGreaterThanOrEqual(2)
  })

  it('fails explicitly instead of returning an incomplete PDF when Feishu approval instance fetch fails', async () => {
    const ctx = await setupFixture({
      getApprovalInstance: vi.fn().mockRejectedValue(new Error('Feishu timeout')),
    })
    const sub1 = await createAndSubmitBatch(ctx, ctx.user1, '审批单拉取失败测试')
    await request(ctx.app)
      .get(`/api/history/submissions/${sub1.submissionId}/print.pdf?includeApprovalForm=1`)
      .set('Cookie', ctx.asUser('user1'))
      .expect(502)

    // Unchecking includeApprovalForm allows printing local attachments cleanly
    await request(ctx.app)
      .get(`/api/history/submissions/${sub1.submissionId}/print.pdf?includeApprovalForm=0`)
      .set('Cookie', ctx.asUser('user1'))
      .expect(200)
  })

  it('replaces archived snapshot on returned-approval resubmission without consuming extra 6-slot quota', async () => {
    let resubmitted = false
    const ctx = await setupFixture({
      resubmitTask: vi.fn().mockImplementation(async () => {
        resubmitted = true
      }),
      getApprovalInstance: vi.fn().mockImplementation(async (_conn, code: string) => ({
        approval_code: 'approval-code',
        approval_name: '费用报销',
        instance_code: code,
        serial_number: `SN-${code}`,
        user_id: 'feishu-user-1',
        start_time: String(new Date('2026-12-01T09:00:00+08:00').getTime()),
        status: resubmitted ? 'APPROVED' : 'PENDING',
        form: JSON.stringify([{ id: 'w-reason', name: '报销事由', type: 'textarea', value: '修订测试' }]),
        timeline: [
          { type: 'START', user_id: 'feishu-user-1', create_time: String(new Date('2026-12-01T09:00:00+08:00').getTime()) },
          { type: 'ROLLBACK', user_id: 'feishu-approver-9', comment: '请补充说明', create_time: String(new Date('2026-12-01T10:00:00+08:00').getTime()) },
        ],
        task_list: resubmitted
          ? [{ id: 'task-return-1', node_id: 'START', type: 'START', node_name: '发起申请', user_id: 'feishu-user-1', status: 'DONE' }]
          : [{ id: 'task-return-1', node_id: 'START', type: 'START', node_name: '发起申请', user_id: 'feishu-user-1', status: 'PENDING' }],
      })),
    })
    const original = await createAndSubmitBatch(ctx, ctx.user1, '退回重提测试单')
    const revRes = await request(ctx.app)
      .post(`/api/feishu/approvals/${original.submissionId}/revision`)
      .set('Cookie', ctx.asUser('user1'))
      .expect(200)
    const revBatchId = revRes.body.batchId as string
    const preview = await ctx.integration.preview(revBatchId, ctx.user1, 'primary')
    await ctx.integration.submit(revBatchId, ctx.user1, { ...preview, reimbursementPurpose: '修订后用途' })

    // Original source batch should be cleaned up while revision batch owns the latest snapshot
    await expect(stat(original.itemPath)).rejects.toThrow()
    const listRes = await request(ctx.app).get('/api/history/submissions').set('Cookie', ctx.asUser('user1')).expect(200)
    expect(listRes.body.submissions).toHaveLength(1)
    expect(listRes.body.submissions[0].batchId).toBe(revBatchId)
    expect(listRes.body.submissions[0].archiveStatus).toBe('retained')
    await request(ctx.app).get(`/api/history/submissions/${original.submissionId}/print.pdf`).set('Cookie', ctx.asUser('user1')).expect(200)
  })

  it('recovers legacy default-0 sums/counts from snapshots or batch details and returns null when unrecoverable', async () => {
    const ctx = await setupFixture()
    const recoverable = await createAndSubmitBatch(ctx, ctx.user1, '存量可恢复旧单')
    const unrecoverable = await createAndSubmitBatch(ctx, ctx.user1, '存量已清理旧单')

    const db = new DatabaseSync(ctx.sqlitePath)
    db.prepare("update expenses_feishu_submissions set total_amount_cents = 0, invoice_count = 0, archive_summary_json = '' where id = ?").run(recoverable.submissionId)
    db.prepare("update expenses_feishu_submissions set total_amount_cents = 0, invoice_count = 0, archive_summary_json = '', detail_pruned_at = '2026-12-02T00:00:00.000Z' where id = ?").run(unrecoverable.submissionId)
    db.close()

    const listRes = await request(ctx.app).get('/api/history/submissions').set('Cookie', ctx.asUser('user1')).expect(200)
    const entryRecoverable = listRes.body.submissions.find((s: { id: string }) => s.id === recoverable.submissionId)
    const entryUnrecoverable = listRes.body.submissions.find((s: { id: string }) => s.id === unrecoverable.submissionId)
    expect(entryRecoverable.totalAmountCents).toBe(12345)
    expect(entryRecoverable.invoiceCount).toBe(1)
    expect(entryUnrecoverable.totalAmountCents).toBeNull()
    expect(entryUnrecoverable.invoiceCount).toBeNull()
  })

  it('re-checks live Feishu return status before 7th-submission pruning and keeps archive files if returned or unverified', async () => {
    const ctx = await setupFixture()
    const first = await createAndSubmitBatch(ctx, ctx.user1, '待确认第1笔')
    const returnedLiveIds = new Set<string>([first.instanceCode])
    const failingIds = new Set<string>()
    ctx.api.getApprovalInstance = vi.fn().mockImplementation(async (_conn, code: string) => {
      if (failingIds.has(code)) throw new Error('Feishu unavailable')
      if (returnedLiveIds.has(code)) {
        return {
          approval_code: 'approval-code',
          instance_code: code,
          serial_number: `SN-${code}`,
          user_id: 'feishu-user-1',
          status: 'PENDING',
          timeline: [{ type: 'ROLLBACK', user_id: 'approver-1', comment: '线上已退回未回调', create_time: String(Date.now()) }],
          task_list: [{ id: 'task-live-ret', node_id: 'START', type: 'START', status: 'PENDING', user_id: 'feishu-user-1' }],
        }
      }
      return {
        approval_code: 'approval-code',
        instance_code: code,
        serial_number: `SN-${code}`,
        user_id: 'feishu-user-1',
        status: 'APPROVED',
        timeline: [],
        task_list: [],
      }
    })

    const second = await createAndSubmitBatch(ctx, ctx.user1, '第2笔-待定')
    failingIds.add(second.instanceCode)
    for (let i = 3; i <= 7; i += 1) {
      await createAndSubmitBatch(ctx, ctx.user1, `第${i}笔`)
    }

    // Both first (live returned without local callback) and second (Feishu API unavailable) must retain originals
    expect((await stat(first.itemPath)).isFile()).toBe(true)
    expect((await stat(second.itemPath)).isFile()).toBe(true)

    const listRes = await request(ctx.app).get('/api/history/submissions').set('Cookie', ctx.asUser('user1')).expect(200)
    const syncedFirst = listRes.body.submissions.find((s: { id: string }) => s.id === first.submissionId)
    expect(syncedFirst.status).toBe('returned')
    expect(syncedFirst.archiveStatus).toBe('retained')
  })

  it('keeps archived PDF byte-identical on duplicate reconcileSubmission even after export settings and date change', async () => {
    const ctx = await setupFixture()
    const sub = await createAndSubmitBatch(ctx, ctx.user1, '回执幂等测试单')

    const dbBefore = new DatabaseSync(ctx.sqlitePath, { readOnly: true })
    const fileBefore = dbBefore.prepare("select id, stored_path, content_sha256, created_at from expenses_submission_files where submission_id = ? and role = 'merged_pdf'").get(sub.submissionId) as { id: string; stored_path: string; content_sha256: string; created_at: string }
    dbBefore.close()

    ctx.repo.updatePdfExportSettings({ separator: '-', fields: ['sequence', 'amount'] }, ctx.admin)
    await request(ctx.app).post(`/api/batches/${sub.batchId}/feishu/reconcile`).set('Cookie', ctx.asUser('user1')).expect(200)

    const dbAfter = new DatabaseSync(ctx.sqlitePath, { readOnly: true })
    const fileAfter = dbAfter.prepare("select id, stored_path, content_sha256, created_at from expenses_submission_files where submission_id = ? and role = 'merged_pdf'").get(sub.submissionId) as { id: string; stored_path: string; content_sha256: string; created_at: string }
    dbAfter.close()
    expect(fileAfter).toEqual(fileBefore)
  })

  it('scopes manual refresh to the authenticated user beyond 20 global rows and reports failure/partial status explicitly', async () => {
    const ctx = await setupFixture()
    // Seed 22 older pending submissions for user2 before user1 submits
    for (let i = 0; i < 22; i += 1) {
      await createAndSubmitBatch(ctx, ctx.user2, `他人待审-${i}`)
    }
    const ownSub = await createAndSubmitBatch(ctx, ctx.user1, '本人第23笔待审')
    ctx.api.getApprovalInstance = vi.fn().mockImplementation(async (_conn, code: string) => ({
      approval_code: 'approval-code',
      instance_code: code,
      serial_number: `SN-${code}`,
      user_id: code === ownSub.instanceCode ? 'feishu-user-1' : 'feishu-user-2',
      status: 'APPROVED',
    }))

    const refreshed = await request(ctx.app).get('/api/history/submissions?refresh=1').set('Cookie', ctx.asUser('user1')).expect(200)
    expect(refreshed.body.refreshStatus).toMatchObject({ ok: true, status: 'ok', checkedCount: 1, updatedCount: 1 })
    expect(refreshed.body.submissions[0].status).toBe('approved')

    // Now test explicit failure reporting on a pending submission when Feishu read fails
    const ownPending2 = await createAndSubmitBatch(ctx, ctx.user1, '本人刷新失败测试')
    ctx.api.getApprovalInstance = vi.fn().mockRejectedValue(new Error('Feishu 503'))
    const failedRefresh = await request(ctx.app).get('/api/history/submissions?refresh=1').set('Cookie', ctx.asUser('user1')).expect(200)
    expect(failedRefresh.body.refreshStatus).toMatchObject({ ok: false, status: 'failed', failedCount: 1 })
    expect(failedRefresh.body.refreshStatus.message).toContain('上次同步结果')
    expect(failedRefresh.body.submissions.find((s: { id: string }) => s.id === ownPending2.submissionId).status).toBe('pending')
  })

  it('resolves approver names via open_id fallback and surfaces exact missing Feishu scopes in printWarnings', async () => {
    const ctx = await setupFixture({
      getApprovalInstance: vi.fn().mockImplementation(async (_conn, code: string) => ({
        approval_code: 'approval-code',
        approval_name: '费用报销',
        instance_code: code,
        serial_number: `SN-${code}`,
        user_id: 'feishu-user-1',
        department_id: 'dept-1',
        start_time: String(new Date('2026-12-01T09:00:00+08:00').getTime()),
        status: 'APPROVED',
        form: JSON.stringify([{ id: 'w-reason', name: '报销事由', type: 'textarea', value: '审批人测试' }]),
        timeline: [
          { type: 'START', user_id: 'feishu-user-1', create_time: String(new Date('2026-12-01T09:00:00+08:00').getTime()) },
          { type: 'PASS', user_id: 'u-boss-1', open_id: 'ou_boss_1', task_id: 't-1', create_time: String(new Date('2026-12-02T10:00:00+08:00').getTime()), comment: '同意' },
          { type: 'PASS', user_id: 'u-fin-2', task_id: 't-2', create_time: String(new Date('2026-12-02T11:00:00+08:00').getTime()), comment: '财务复核通过' },
        ],
        task_list: [
          { id: 't-1', node_name: '主管审批', user_id: 'u-boss-1', open_id: 'ou_boss_1', status: 'APPROVED' },
          { id: 't-2', node_name: '财务审批', user_id: 'u-fin-2', status: 'APPROVED' },
        ],
      })),
      getContactUser: vi.fn().mockImplementation(async (_conn, userId: string) => {
        if (userId === 'ou_boss_1') return { data: { user_id: 'u-boss-1', open_id: 'ou_boss_1', name: '李主管' }, permissionDenied: false }
        if (userId === 'u-boss-1') return { data: null, permissionDenied: false }
        return { data: null, permissionDenied: true, missingScopes: ['contact:contact.base:readonly'] }
      }),
      getContactDepartment: vi.fn().mockResolvedValue({ data: null, permissionDenied: true, missingScopes: ['contact:contact.base:readonly'] }),
    })

    const sub = await createAndSubmitBatch(ctx, ctx.user1, '审批人解析测试')
    const detailRes = await request(ctx.app).get(`/api/history/submissions/${sub.submissionId}`).set('Cookie', ctx.asUser('user1')).expect(200)
    expect(detailRes.body.printWarnings.some((w: string) => w.includes('contact:contact.base:readonly'))).toBe(true)

    const approvalPdfRes = await request(ctx.app).get(`/api/history/submissions/${sub.submissionId}/approval-form.pdf`).set('Cookie', ctx.asUser('user1')).expect(200)
    const { PDFParse } = await import('pdf-parse')
    const parser = new PDFParse({ data: approvalPdfRes.body })
    const text = (await parser.getText()).text
    await parser.destroy()
    expect(text).toContain('李主管')
    expect(text).toContain('飞书用户 (u-fin-2)')
  })

  it('auto-rebuilds legacy non-A4 archived merged_pdf to full-bleed standard A4 on print and preserves readonlyPreview immutability', async () => {
    const ctx = await setupFixture()
    const sub = await createAndSubmitBatch(ctx, ctx.user1, '旧版历史归档重建测试')

    // Overwrite archived merged_pdf on disk with a legacy 595x420pt PDF and legacy filename (without v2-a4 prefix)
    const legacyDoc = await PDFDocument.create()
    const legacyPage = legacyDoc.addPage([595, 420])
    legacyPage.drawText('Legacy 595x420 invoice', { x: 24, y: 220, size: 14 })
    const legacyBytes = Buffer.from(await legacyDoc.save())
    const legacyPath = join(ctx.storageDir, sub.batchId, 'archived-legacy-报销附件.pdf')
    await writeFile(legacyPath, legacyBytes)

    const db = new DatabaseSync(ctx.sqlitePath)
    const prevRow = db.prepare("select stored_path from expenses_submission_files where batch_id = ? and role = 'merged_pdf'").get(sub.batchId) as { stored_path: string }
    db.prepare("update expenses_submission_files set stored_path = ?, stored_size_bytes = ?, content_sha256 = 'legacy-sha' where batch_id = ? and role = 'merged_pdf'")
      .run(legacyPath, legacyBytes.byteLength, sub.batchId)
    db.close()
    await rm(prevRow.stored_path, { force: true })

    // 1. readonlyPreview must rebuild into standard A4 purely in-memory without touching DB or disk
    const readonlyRes = await request(ctx.app)
      .get(`/api/history/submissions/${sub.submissionId}/print.pdf?includeApprovalForm=0`)
      .set('Cookie', ctx.asUser('user1', true))
      .set('x-trada-preview-id', 'preview-1')
      .expect(200)
    const readonlyDoc = await PDFDocument.load(readonlyRes.body)
    expect(readonlyDoc.getPageCount()).toBeGreaterThanOrEqual(2)
    for (const page of readonlyDoc.getPages()) {
      const { width, height } = page.getSize()
      const isA4Portrait = Math.abs(width - 595.28) <= 2 && Math.abs(height - 841.89) <= 2
      const isA4Landscape = Math.abs(width - 841.89) <= 2 && Math.abs(height - 595.28) <= 2
      expect(isA4Portrait || isA4Landscape).toBe(true)
    }
    const dbAfterReadonly = new DatabaseSync(ctx.sqlitePath, { readOnly: true })
    const rowAfterReadonly = dbAfterReadonly.prepare("select stored_path, content_sha256 from expenses_submission_files where batch_id = ? and role = 'merged_pdf'").get(sub.batchId) as { stored_path: string; content_sha256: string }
    dbAfterReadonly.close()
    expect(rowAfterReadonly.stored_path).toBe(legacyPath)
    expect(rowAfterReadonly.content_sha256).toBe('legacy-sha')

    // 2. Normal print must rebuild to standard A4, stamp ViewerPreferences, and upgrade the persisted archive
    const printRes = await request(ctx.app)
      .get(`/api/history/submissions/${sub.submissionId}/print.pdf?includeApprovalForm=0`)
      .set('Cookie', ctx.asUser('user1'))
      .expect(200)
    const printDoc = await PDFDocument.load(printRes.body)
    expect(printDoc.getPageCount()).toBeGreaterThanOrEqual(2)
    for (const page of printDoc.getPages()) {
      const { width, height } = page.getSize()
      const isA4Portrait = Math.abs(width - 595.28) <= 2 && Math.abs(height - 841.89) <= 2
      const isA4Landscape = Math.abs(width - 841.89) <= 2 && Math.abs(height - 595.28) <= 2
      expect(isA4Portrait || isA4Landscape).toBe(true)
    }
    const { PDFName, PDFDict } = await import('pdf-lib')
    const viewerPrefs = printDoc.catalog.lookupMaybe(PDFName.of('ViewerPreferences'), PDFDict)
    expect(viewerPrefs?.get(PDFName.of('PrintScaling'))?.toString()).toBe('/AppDefault')
    expect(viewerPrefs?.get(PDFName.of('PickTrayByPDFSize'))?.toString()).toBe('true')

    const dbAfterUpgrade = new DatabaseSync(ctx.sqlitePath, { readOnly: true })
    const rowAfterUpgrade = dbAfterUpgrade.prepare("select stored_path, content_sha256 from expenses_submission_files where batch_id = ? and role = 'merged_pdf'").get(sub.batchId) as { stored_path: string; content_sha256: string }
    dbAfterUpgrade.close()
    expect(rowAfterUpgrade.stored_path).toContain('archived-v2-a4-')
    expect(rowAfterUpgrade.content_sha256).not.toBe('legacy-sha')
    await expect(stat(legacyPath)).rejects.toThrow()
  })

  it('falls back to lossless A4 centering when legacy merged_pdf cannot be rebuilt because original invoices are missing', async () => {
    const ctx = await setupFixture()
    const sub = await createAndSubmitBatch(ctx, ctx.user1, '散票缺失降级铺满测试')

    const legacyDoc = await PDFDocument.create()
    const legacyPage = legacyDoc.addPage([595, 420])
    legacyPage.drawText('Legacy orphan invoice', { x: 24, y: 200, size: 14 })
    const legacyBytes = Buffer.from(await legacyDoc.save())
    const legacyPath = join(ctx.storageDir, sub.batchId, 'archived-legacy-orphan-报销附件.pdf')
    await writeFile(legacyPath, legacyBytes)

    const db = new DatabaseSync(ctx.sqlitePath)
    const prevRow = db.prepare("select stored_path from expenses_submission_files where batch_id = ? and role = 'merged_pdf'").get(sub.batchId) as { stored_path: string }
    db.prepare("update expenses_submission_files set stored_path = ?, stored_size_bytes = ?, content_sha256 = 'orphan-legacy-sha' where batch_id = ? and role = 'merged_pdf'")
      .run(legacyPath, legacyBytes.byteLength, sub.batchId)
    db.close()
    await rm(prevRow.stored_path, { force: true })
    // Remove the original invoice file so rebuilding from source items fails and triggers fallback normalization
    await rm(sub.itemPath, { force: true })

    const artifactRes = await request(ctx.app)
      .get(`/api/history/submissions/${sub.submissionId}/files/artifact/merged_pdf`)
      .set('Cookie', ctx.asUser('user1'))
      .expect(200)
    const normalizedDoc = await PDFDocument.load(artifactRes.body)
    expect(normalizedDoc.getPageCount()).toBe(1)
    const pageSize = normalizedDoc.getPage(0).getSize()
    expect(pageSize.width).toBeCloseTo(841.89, 1)
    expect(pageSize.height).toBeCloseTo(595.28, 1)
  })
})
