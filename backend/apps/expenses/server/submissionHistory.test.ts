import ExcelJS from 'exceljs'
import { lstat, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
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
  })

  it('enforces strict per-user IDOR isolation even for platform admins, ignores ownerAuthUserId filter, and keeps readonlyPreview write-free', async () => {
    const ctx = await setupFixture()
    const sub1 = await createAndSubmitBatch(ctx, ctx.user1, '甲的报销')
    const sub2 = await createAndSubmitBatch(ctx, ctx.user2, '乙的报销')
    const subAdmin = await createAndSubmitBatch(ctx, ctx.admin, '管理员自己的报销')

    // User 2 cannot access User 1's submission or files -> always 404
    const listU2 = await request(ctx.app).get('/api/history/submissions?ownerAuthUserId=user-1').set('Cookie', ctx.asUser('user2')).expect(200)
    expect(listU2.body.submissions).toHaveLength(1)
    expect(listU2.body.submissions[0].id).toBe(sub2.submissionId)

    await request(ctx.app).get(`/api/history/submissions/${sub1.submissionId}`).set('Cookie', ctx.asUser('user2')).expect(404)
    await request(ctx.app).get(`/api/history/submissions/${sub1.submissionId}/approval-form.pdf`).set('Cookie', ctx.asUser('user2')).expect(404)
    await request(ctx.app).get(`/api/history/submissions/${sub1.submissionId}/print.pdf`).set('Cookie', ctx.asUser('user2')).expect(404)
    await request(ctx.app).get(`/api/history/submissions/${sub1.submissionId}/files/artifact/merged_pdf`).set('Cookie', ctx.asUser('user2')).expect(404)

    // Platform admin ALSO sees only own submissions; ownerAuthUserId query & cross-user endpoints return 404
    const adminList = await request(ctx.app).get('/api/history/submissions?ownerAuthUserId=user-1').set('Cookie', ctx.asUser('admin')).expect(200)
    expect(adminList.body.submissions).toHaveLength(1)
    expect(adminList.body.submissions[0].id).toBe(subAdmin.submissionId)
    expect(adminList.body.submitters).toBeUndefined()
    await request(ctx.app).get(`/api/history/submissions/${sub1.submissionId}`).set('Cookie', ctx.asUser('admin')).expect(404)
    await request(ctx.app).get(`/api/history/submissions/${sub1.submissionId}/approval-form.pdf`).set('Cookie', ctx.asUser('admin')).expect(404)
    await request(ctx.app).get(`/api/history/submissions/${sub1.submissionId}/print.pdf`).set('Cookie', ctx.asUser('admin')).expect(404)
    await request(ctx.app).get(`/api/history/submissions/${sub1.submissionId}/files/artifact/merged_pdf`).set('Cookie', ctx.asUser('admin')).expect(404)

    // Delete archived snapshot rows for sub1 to simulate a legacy submission before this feature,
    // then verify readonlyPreview serves print.pdf without writing SQLite or disk!
    const db = new DatabaseSync(ctx.sqlitePath)
    const oldRows = db.prepare('select stored_path from expenses_submission_files where submission_id = ?').all(sub1.submissionId) as Array<{ stored_path: string }>
    db.prepare('delete from expenses_submission_files where submission_id = ?').run(sub1.submissionId)
    db.close()
    for (const r of oldRows) await rm(r.stored_path, { force: true })

    await request(ctx.app)
      .get(`/api/history/submissions/${sub1.submissionId}/print.pdf`)
      .set('Cookie', ctx.asUser('user1', true))
      .set('x-trada-preview-id', 'preview-1')
      .expect(200)

    const verifyDb = new DatabaseSync(ctx.sqlitePath, { readOnly: true })
    const afterCount = (verifyDb.prepare('select count(*) as cnt from expenses_submission_files where submission_id = ?').get(sub1.submissionId) as { cnt: number }).cnt
    verifyDb.close()
    expect(afterCount).toBe(0)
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
})
