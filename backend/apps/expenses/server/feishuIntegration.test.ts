import { existsSync, mkdtempSync, readFileSync } from 'node:fs'
import { mkdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'

import { PDFDocument } from 'pdf-lib'
import sharp from 'sharp'
import request from 'supertest'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ExpensesActor } from './auth.js'
import { createApp } from './createApp.js'
import { FeishuCreateRejected, createExpensesFeishuApi, createFeishuStateRefresher, ExpensesFeishuIntegration, type FeishuConnection } from './feishuIntegration.js'
import { HttpError } from './httpError.js'
import { createRepository, type Repository } from './repository.js'
import { createTestServerRegistry } from './testServer.js'

const actor: ExpensesActor = { authUserId: 'user-1', username: 'user', displayName: '张三', isPlatformAdmin: false }
const admin: ExpensesActor = { ...actor, isPlatformAdmin: true }
const directories: string[] = []
const testServers = createTestServerRegistry()
afterEach(async () => { await testServers.closeAll(); await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true }))) })

function config() {
  return {
    name: '总部飞书', approvalName: '费用报销', appId: 'cli_test', appSecret: 'app-secret', verificationToken: 'verification-token', tenantKey: 'tenant-1', approvalCode: 'approval-1', approvalDefinitionId: '7418928911667068932',
    oauthRedirectUrl: 'https://example.com/trada/expenses/api/feishu/oauth/callback', enabled: true, submitMode: 'review' as const,
    fields: { reason: 'reason', details: 'details', detailType: 'type', detailContent: 'content', detailDate: 'date', detailAmount: 'amount', account: 'account', attachments: 'attachments' },
    categoryOptions: { 差旅费: 'travel-option', 交通费: 'transport-option' },
  }
}

function nativeAccountDefinition() {
  const fields = config().fields
  return { name: '费用报销', form: [
    { id: 'company', name: '所属公司', type: 'radioV2', required: true, option: [
      { value: 'company-1', text: '恒伟实创（上海）食品科技有限公司' },
      { value: 'company-2', text: '上海实创食品科技有限公司' },
    ] },
    { id: fields.reason, name: '报销事由', type: 'textarea' },
    { id: fields.details, name: '费用明细', type: 'fieldList', children: [
      { id: fields.detailType, name: '报销类型', type: 'radioV2', option: [{ value: 'travel-option', text: '差旅费' }, { value: 'transport-option', text: '交通费' }] },
      { id: fields.detailContent, name: '内容', type: 'input' }, { id: fields.detailDate, name: '日期（年-月-日）', type: 'date' }, { id: fields.detailAmount, name: '金额', type: 'amount' },
    ] },
    { id: fields.account, name: '收款账户', type: 'account', option: {} },
    { id: fields.attachments, name: '附件', type: 'attachmentV2' },
  ] }
}

function textAccountDefinition() {
  const definition = nativeAccountDefinition()
  const account = definition.form.find((widget) => widget.id === config().fields.account)!
  account.name = '报销款收款账户'
  account.type = 'textarea'
  account.option = {}
  return definition
}

function conditionalTextAccountDefinition() {
  const definition = textAccountDefinition()
  const account = definition.form.find((widget) => widget.id === config().fields.account)!
  account.name = '收款账户'
  account.required = true
  account.display_condition = { conditional: 'OR', conditions: [{ conditional: 'AND', conditions: null, expressions: [{ source_widget: { id: 'reimbursement-method', custom_id: '' }, compare_type: 'is', standard_value: 'bank-transfer' }] }], expressions: null }
  definition.form.unshift({ id: 'reimbursement-method', name: '报销方式', type: 'radioV2', required: true, option: [{ value: 'bank-transfer', text: '银行转账' }, { value: 'advance-offset', text: '冲备用金' }] })
  return definition
}

function choiceAccountDefinition() {
  const definition = nativeAccountDefinition()
  const account = definition.form.find((widget) => widget.id === config().fields.account)!
  account.type = 'radioV2'
  account.option = [{ value: 'bank-option-1', text: '工资卡' }]
  return definition
}

describe('Expenses Feishu state refresher', () => {
  it('coalesces overlapping refresh rounds and allows the next scheduled round', async () => {
    let release!: () => void
    const pending = new Promise<void>((resolvePending) => { release = resolvePending })
    const source = {
      resumeQueuedEvents: vi.fn(() => pending),
      refreshSubmittedStatuses: vi.fn(() => pending),
    }
    const onError = vi.fn()
    const refresh = createFeishuStateRefresher(source, onError)

    const first = refresh()
    const overlapping = refresh()

    expect(overlapping).toBe(first)
    await vi.waitFor(() => {
      expect(source.resumeQueuedEvents).toHaveBeenCalledTimes(1)
      expect(source.refreshSubmittedStatuses).toHaveBeenCalledTimes(1)
    })
    release()
    await first
    await refresh()

    expect(source.resumeQueuedEvents).toHaveBeenCalledTimes(2)
    expect(source.refreshSubmittedStatuses).toHaveBeenCalledTimes(2)
    expect(onError).not.toHaveBeenCalled()
  })
})

function connectDefinition() {
  const definition = choiceAccountDefinition()
  const details = definition.form.find((widget) => widget.id === config().fields.details) as { children: unknown[] }
  details.children.push(
    { id: 'travel-connect', name: '出差申请', type: 'connect', required: true, option: { definitionIds: ['travel-definition'] }, display_condition: { expressions: [{ source_widget: { id: config().fields.detailType }, compare_type: 'is', standard_value: 'travel-option' }] } } as never,
    { id: 'transport-connect', name: '外出申请', type: 'connect', required: true, option: { definitionIds: ['transport-definition'] }, display_condition: { expressions: [{ source_widget: { id: config().fields.detailType }, compare_type: 'is', standard_value: 'transport-option' }] } } as never,
  )
  return definition
}

function mixedExpenseConnectDefinition() {
  const definition = choiceAccountDefinition()
  const details = definition.form.find((widget) => widget.id === config().fields.details) as { children: Array<Record<string, unknown>> }
  const detailType = details.children.find((widget) => widget.id === config().fields.detailType)!
  detailType.option = [
    { value: 'travel-option', text: '差旅费' },
    { value: 'entertainment-option', text: '招待费' },
    { value: 'team-building-option', text: '团建费' },
  ]
  details.children.push(
    { id: 'travel-connect', name: '出差申请', type: 'connect', required: true, option: { definitionIds: ['travel-definition', 'travel-application-definition'] }, display_condition: { expressions: [{ source_widget: { id: config().fields.detailType }, compare_type: 'is', standard_value: 'travel-option' }] } },
    { id: 'activity-connect', name: '关联审批', type: 'connect', required: true, option: { definitionIds: ['activity-definition'] }, display_condition: { expressions: [{ source_widget: { id: config().fields.detailType }, compare_type: 'is', standard_value: ['entertainment-option', 'team-building-option'] }] } },
  )
  return definition
}

function guanghuiDefinition() {
  const definition = choiceAccountDefinition()
  definition.form = definition.form.filter((widget) => widget.id !== 'company')
  const details = definition.form.find((widget) => widget.id === config().fields.details) as { children: Array<Record<string, unknown>> }
  const amount = details.children.find((widget) => widget.id === config().fields.detailAmount)!
  amount.id = 'guanghui-total-amount'
  amount.name = '金额'
  details.children.splice(details.children.indexOf(amount), 0,
    { id: 'guanghui-vat-special', name: '是否增值税专票', type: 'radioV2', required: true, option: [{ value: 'vat-yes', text: '是' }, { value: 'vat-no', text: '否' }] },
    { id: 'guanghui-net-amount', name: '不含税金额', type: 'number', required: true, display_condition: { expressions: [{ source_widget: { id: 'guanghui-vat-special' }, compare_type: 'is', standard_value: 'vat-yes' }] } },
    { id: 'guanghui-tax-rate', name: '税率', type: 'radioV2', required: true, option: [{ value: 'tax-6', text: '6%' }, { value: 'tax-13', text: '13%' }], display_condition: { expressions: [{ source_widget: { id: 'guanghui-vat-special' }, compare_type: 'is', standard_value: 'vat-yes' }] } },
    { id: 'guanghui-tax-amount', name: '税额', type: 'number', required: true, display_condition: { expressions: [{ source_widget: { id: 'guanghui-vat-special' }, compare_type: 'is', standard_value: 'vat-yes' }] } },
  )
  definition.form.unshift(
    { id: 'guanghui-company', name: '公司名称', type: 'radioV2', required: true, option: [{ value: 'guanghui-food', text: '广荟食品' }] },
    { id: 'guanghui-business-type', name: '业务类型', type: 'radioV2', required: true, option: [{ value: 'daily-expense', text: '日常费用' }] },
    { id: 'guanghui-reimbursement-method', name: '报销方式', type: 'radioV2', required: true, option: [{ value: 'employee', text: '员工报销' }] },
  )
  return definition
}

function activityInstance(activityType: string, description: string) {
  return {
    approval_code: 'activity-approval',
    user_id: 'feishu-user-1',
    status: 'APPROVED',
    form: JSON.stringify([
      { id: 'activity-type', name: '活动经费类型', type: 'radioV2', value: 'selected-activity-type', option: [{ value: 'selected-activity-type', text: activityType }] },
      { id: 'activity-description', name: '活动说明', type: 'textarea', value: description },
    ]),
  }
}

function travelInstance(reason: string, applicationName = '出差') {
  return {
    approval_code: 'travel-approval',
    user_id: 'feishu-user-1',
    status: 'APPROVED',
    form: JSON.stringify([
      { id: 'travel-reason', name: `${applicationName}事由`, type: 'textarea', value: reason },
      {
        id: 'travel-itinerary',
        name: `${applicationName}行程`,
        type: 'fieldList',
        value: [[
          { id: 'departure', name: '出发地', type: 'input', value: '上海' },
          { id: 'destination', name: '目的地', type: 'input', value: '深圳' },
          { id: 'departure-date', name: '出发日期', type: 'date', value: '2026-07-25' },
        ]],
      },
    ]),
  }
}

function tripGroupTravelInstance(reason: string) {
  return {
    approval_code: 'travel-approval',
    user_id: 'feishu-user-1',
    status: 'APPROVED',
    form: JSON.stringify([
      {
        id: 'widgetTripGroup',
        name: '出差控件组',
        type: 'tripGroup',
        value: {
          interval: 2,
          reason,
          schedule: [
            {
              departure: '上海',
              destination: '深圳',
              start: '2026-07-25T00:00:00+08:00',
              end: '2026-07-27T00:00:00+08:00',
              transport: '飞机',
              remark: '拜访客户',
              oneRound: '单程',
              timezoneOffset: 480,
            },
          ],
        },
      },
    ]),
  }
}

function approvalEvent(instanceCode: string, approvalCode = 'approval-1') {
  return {
    header: { token: 'verification-token', app_id: 'cli_test', tenant_key: 'tenant-1', event_type: 'approval_instance' },
    event: { approval_code: approvalCode, instance_code: instanceCode, user_id: 'feishu-user-1', status: 'PENDING' },
  }
}

async function fixture(
  now: () => Date = () => new Date('2026-07-19T08:00:00+08:00'),
  options: { connectMetadataBudgetMs?: number; storageDir?: string } = {},
) {
  const directory = mkdtempSync(join(tmpdir(), 'expenses-feishu-'))
  directories.push(directory)
  const source = await PDFDocument.create(); source.addPage([100, 100])
  const sourcePath = join(directory, 'invoice.pdf'); await writeFile(sourcePath, await source.save())
  const batch = { id: 'batch-1', owner_auth_user_id: actor.authUserId, title: '报销', status: 'draft', pdf_corner_config: { top_left: 'sequence', top_right: 'filename', bottom_left: 'category', bottom_right: 'amount' }, created_at: '2026-07-19T00:00:00.000Z', updated_at: '2026-07-19T01:00:00.000Z' }
  const items = [
    { id: 'i1', batch_id: batch.id, kind: 'invoice', original_filename: '差旅.pdf', stored_path: sourcePath, stored_size_bytes: 100, extracted_text_excerpt: '', matched_item_type_keys: [], classification_category: '差旅费', classification_status: 'confirmed', amount_cents: 12345, amount_verification_status: 'manual', information_confirmed: true, media_type: 'application/pdf', recognition_method: 'pdf_text', requires_manual_review: false, reimbursement_person: '', note: '', paired_item_id: null, sort_order: 0, upload_sequence: 1, duplicate_warning: null, created_at: batch.created_at, updated_at: batch.updated_at },
    { id: 'i2', batch_id: batch.id, kind: 'invoice', original_filename: '交通.pdf', stored_path: sourcePath, stored_size_bytes: 100, extracted_text_excerpt: '', matched_item_type_keys: [], classification_category: '交通费', classification_status: 'confirmed', amount_cents: 500, amount_verification_status: 'manual', information_confirmed: true, media_type: 'application/pdf', recognition_method: 'pdf_text', requires_manual_review: false, reimbursement_person: '', note: '', paired_item_id: null, sort_order: 1, upload_sequence: 1, duplicate_warning: null, created_at: batch.created_at, updated_at: batch.updated_at },
  ] as never[]
  const detail = { batch, items, attachments: [], exceptions: [] }
  const repository = {
    getBatch: vi.fn(() => batch), getBatchExportDetail: vi.fn(() => detail), beginBatchExport: vi.fn(() => detail), releaseBatchExport: vi.fn(), markBatchSubmitted: vi.fn(), markBatchSubmissionUnknown: vi.fn(), releaseBatchSubmissionUnknown: vi.fn(),
    effectiveRules: vi.fn(() => ({ categories: [{ name: '差旅费' }, { name: '交通费' }] })),
    getPdfExportSettings: vi.fn(() => ({ separator: '/', fields: ['sequence', 'filename', 'category', 'amount'] })),
    recordBatchExport: vi.fn(), recordBatchFeishuSubmission: vi.fn(), recordBatchFeishuResubmission: vi.fn(), markBatchResubmissionUnknown: vi.fn(),
  } as unknown as Repository
  const f = config().fields
  const api = { getApprovalDefinition: vi.fn(async () => ({ name: '费用报销', form: [
    { id: f.reason, name: '报销事由', type: 'textarea' },
    { id: f.details, name: '费用明细', type: 'fieldList', children: [
      { id: f.detailType, name: '报销类型', type: 'radioV2', option: [{ value: 'travel-option', text: '差旅费' }, { value: 'transport-option', text: '交通费' }] },
      { id: f.detailContent, name: '内容', type: 'input' }, { id: f.detailDate, name: '日期', type: 'date' }, { id: f.detailAmount, name: '金额', type: 'amount' },
    ] },
    { id: f.account, name: '收款账户', type: 'radioV2', option: [{ value: 'bank-option-1', text: '工资卡' }] },
    { id: f.attachments, name: '附件', type: 'attachmentV2' },
  ] })), getApprovalInstance: vi.fn(), queryApprovalInstances: vi.fn(async () => []), subscribeApproval: vi.fn(), exchangeOauthCode: vi.fn(), getUserInfo: vi.fn(), uploadFile: vi.fn(async (_c, name) => `${name}-code`), recoverInstance: vi.fn(async () => ''), createInstance: vi.fn(async () => 'instance-1'), resubmitTask: vi.fn(async () => undefined) }
  const sqlitePath = join(directory, 'expenses.sqlite')
  const setupDb = new DatabaseSync(sqlitePath)
  setupDb.exec('create table expenses_audit_logs (id text primary key, actor_auth_user_id text not null, actor_display_name text not null, action text not null, category_name text, summary text not null, created_at text not null)')
  setupDb.close()
  const integration = new ExpensesFeishuIntegration(sqlitePath, repository, 'test-encryption-key', api, { now, pdfFontPath: resolve('server/assets/NotoSansCJKsc-Regular.otf'), ...options })
  return { api, integration, repository, sqlitePath, directory, sourcePath }
}

function returnedApproval(form?: unknown) {
  return {
    approval_code: 'approval-1', instance_code: 'instance-returned', user_id: 'feishu-user-1', status: 'PENDING', serial_id: '202609020007',
    timeline: [{ type: 'ROLLBACK', comment: '请修正发票类别、金额和匹配流程' }],
    task_list: [{ id: 'returned-task-1', status: 'PENDING', user_id: 'feishu-user-1', node_name: '发起人' }],
    ...(form === undefined ? {} : { form }),
  }
}

function seedDraftRevision(integration: ExpensesFeishuIntegration, repository: Repository) {
  const detail = repository.getBatchExportDetail('batch-1', actor.authUserId)!
  const revisionDetail = {
    ...detail,
    batch: {
      ...detail.batch,
      feishuRevision: {
        sourceSubmissionId: 'source-submission-1', connectionId: 'primary', serialNumber: '202609020007',
        returnReason: '请修正发票类别、金额和匹配流程',
      },
    },
  }
  vi.mocked(repository.getBatchExportDetail).mockReturnValue(revisionDetail)
  vi.mocked(repository.beginBatchExport).mockReturnValue(revisionDetail)
  const db = (integration as unknown as { db: DatabaseSync }).db
  db.prepare(`insert into expenses_feishu_submissions(
    id,batch_id,batch_updated_at,owner_auth_user_id,actor_username,actor_display_name,batch_title,total_amount_cents,invoice_count,
    connection_id,connection_revision,connection_name,feishu_user_id,uuid,status,instance_code,audit_status,error_message,created_at,updated_at
  ) values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    'source-submission-1', 'source-batch-1', '2026-09-02T00:00:00.000Z', actor.authUserId, actor.username, actor.displayName,
    '原始报销', 1, 1, 'primary', 1, '总部飞书', 'feishu-user-1', 'source-uuid-1', 'submitted', 'instance-returned',
    'complete', '', '2026-09-02T00:00:00.000Z', '2026-09-02T00:00:00.000Z',
  )
  db.prepare(`insert into expenses_feishu_revisions(
    id,source_submission_id,source_batch_id,batch_id,owner_auth_user_id,connection_id,approval_code,instance_code,task_id,
    feishu_user_id,serial_number,return_reason,batch_updated_at,form_sha256,batch_title,total_amount_cents,invoice_count,submitted_at,
    status,error_message,created_at,updated_at
  ) values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
    'revision-1', 'source-submission-1', 'source-batch-1', 'batch-1', actor.authUserId, 'primary', 'approval-1',
    'instance-returned', 'returned-task-1', 'feishu-user-1', '202609020007', '请修正发票类别、金额和匹配流程',
    '', '', '', 0, 0, '', 'draft', '', '2026-09-02T01:00:00.000Z', '2026-09-02T01:00:00.000Z',
  )
  return { db, revisionDetail }
}

describe('Expenses Feishu integration', () => {
  it.each(['network', 'local-receipt-write'])('preserves initial submission locks across a real repository restart after %s failure', async (failure) => {
    const mock = await fixture()
    mock.integration.close()
    const sqlitePath = join(mock.directory, 'durable.sqlite')
    let repository = createRepository({ sqlitePath })
    vi.spyOn(repository, 'effectiveRules').mockReturnValue({ categories: [{ name: '差旅费' }, { name: '交通费' }] } as never)
    const batch = repository.createBatch('持久提交', actor)
    repository.addBatchItems(batch.id, actor.authUserId, [{
      id: 'durable-item', kind: 'invoice', originalFilename: 'invoice.pdf', storedPath: mock.sourcePath,
      storedSizeBytes: 100, mediaType: 'application/pdf', recognitionMethod: 'pdf_text', contentSha256: 'durable-hash', invoiceIdentity: null,
      extractedText: '价税合计 ¥12.34', extractedTextExcerpt: '价税合计 ¥12.34', classificationCategory: '差旅费', classificationStatus: 'confirmed', amountCents: 1234, amountVerificationStatus: 'manual',
    }], actor)
    let integration = new ExpensesFeishuIntegration(sqlitePath, repository, 'test-encryption-key', mock.api, { pdfFontPath: resolve('server/assets/NotoSansCJKsc-Regular.otf') })
    integration.saveConnection(config(), admin)
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)
    const preview = await integration.preview(batch.id, actor)
    const db = (integration as unknown as { db: DatabaseSync }).db
    if (failure === 'network') mock.api.createInstance.mockRejectedValueOnce(new Error('network disconnected'))
    else db.exec("create trigger receipt_write_failure before update of status on expenses_feishu_submissions when new.status='submitted' begin select raise(abort,'receipt disk failure'); end")
    await expect(integration.submit(batch.id, actor, preview)).rejects.toMatchObject({ status: 504 })
    const before = db.prepare('select uuid,batch_updated_at from expenses_feishu_submissions').get()
    expect(repository.getBatch(batch.id, actor.authUserId)?.status).toBe('submit_unknown')
    if (failure === 'local-receipt-write') db.exec('drop trigger receipt_write_failure')
    integration.close(); repository.close()
    repository = createRepository({ sqlitePath })
    expect(repository.getBatch(batch.id, actor.authUserId)?.status).toBe('submit_unknown')
    expect(() => repository.updateBatchItem(batch.id, 'durable-item', { amount: 99 }, actor)).toThrow('核对回执')
    expect(() => repository.beginBatchItemDeletion(batch.id, 'durable-item', actor)).toThrow('核对回执')
    expect(() => repository.beginBatchAttachmentDeletion(batch.id, 'attachment', actor)).toThrow('核对回执')
    expect(() => repository.beginBatchDeletion(batch.id, actor)).toThrow()
    expect(() => repository.beginWorkbenchDeletion(actor)).toThrow()
    expect(() => repository.beginBatchExport(batch.id, actor.authUserId)).toThrow('核对回执')
    repository.releaseBatchExport(batch.id, actor.authUserId)
    expect(repository.getBatch(batch.id, actor.authUserId)?.status).toBe('submit_unknown')
    integration = new ExpensesFeishuIntegration(sqlitePath, repository, 'test-encryption-key', mock.api)
    await expect(integration.submit(batch.id, actor, { ...preview, batchUpdatedAt: 'changed', connectionId: 'north' })).rejects.toThrow('核对回执')
    mock.api.recoverInstance.mockResolvedValueOnce('')
    await expect(integration.reconcileSubmission(batch.id, actor)).resolves.toMatchObject({ status: 'unknown' })
    mock.api.recoverInstance.mockResolvedValueOnce('durable-receipt')
    await expect(integration.reconcileSubmission(batch.id, actor)).resolves.toMatchObject({ status: 'submitted', localAuditPending: false })
    await integration.reconcileSubmission(batch.id, actor)
    expect(repository.getBatch(batch.id, actor.authUserId)?.status).toBe('submitted')
    expect(repository.listAudit().filter((entry) => entry.action === 'batch_feishu_submitted')).toHaveLength(1)
    expect((integration as unknown as { db: DatabaseSync }).db.prepare('select uuid,batch_updated_at from expenses_feishu_submissions').get()).toEqual(before)
    expect(mock.api.createInstance).toHaveBeenCalledTimes(1)
    integration.close(); repository.close()
  })

  it('recovers an interrupted processing row conservatively and refuses a changed tenant/app', async () => {
    const { api, integration, repository, sqlitePath } = await fixture()
    integration.saveConnection(config(), admin)
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)
    const preview = await integration.preview('batch-1', actor)
    api.createInstance.mockRejectedValueOnce(new Error('network'))
    await expect(integration.submit('batch-1', actor, preview)).rejects.toThrow()
    const db = (integration as unknown as { db: DatabaseSync }).db
    db.prepare("update expenses_feishu_submissions set status='processing'").run()
    integration.close()
    const restarted = new ExpensesFeishuIntegration(sqlitePath, repository, 'test-encryption-key', api)
    expect((restarted as unknown as { db: DatabaseSync }).db.prepare('select status from expenses_feishu_submissions').get()).toEqual({ status: 'unknown' })
    expect(repository.markBatchSubmissionUnknown).toHaveBeenCalled()
    restarted.saveConnection({ ...config(), appId: 'other-app', tenantKey: 'other-tenant' }, admin)
    await expect(restarted.reconcileSubmission('batch-1', actor)).rejects.toThrow('连接身份已变化')
    expect(api.recoverInstance).not.toHaveBeenCalled()
    restarted.close()
  })

  it('releases a crashed pre-create preparation while retaining its UUID', async () => {
    const { api, integration, repository, sqlitePath } = await fixture()
    integration.saveConnection(config(), admin)
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)
    const preview = await integration.preview('batch-1', actor)
    api.uploadFile.mockRejectedValueOnce(new Error('pre-create upload interruption'))
    await expect(integration.submit('batch-1', actor, preview)).rejects.toThrow()
    const db = (integration as unknown as { db: DatabaseSync }).db
    db.prepare("update expenses_feishu_submissions set status='preparing'").run()
    const uuid = db.prepare('select uuid from expenses_feishu_submissions').get()
    integration.close()
    const restarted = new ExpensesFeishuIntegration(sqlitePath, repository, 'test-encryption-key', api)
    expect((restarted as unknown as { db: DatabaseSync }).db.prepare('select status from expenses_feishu_submissions').get()).toEqual({ status: 'failed' })
    expect((restarted as unknown as { db: DatabaseSync }).db.prepare('select uuid from expenses_feishu_submissions').get()).toEqual(uuid)
    expect(repository.releaseBatchSubmissionUnknown).toHaveBeenCalled()
    expect(api.createInstance).not.toHaveBeenCalled()
    restarted.close()
  })

  it.each(['upload', 'rejection'])('allows retry only after a definite %s failure', async (failure) => {
    const { api, integration, repository } = await fixture()
    integration.saveConnection(config(), admin)
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)
    const preview = await integration.preview('batch-1', actor)
    if (failure === 'upload') api.uploadFile.mockRejectedValueOnce(new Error('upload failed'))
    else api.createInstance.mockRejectedValueOnce(new FeishuCreateRejected(409, 'rejected input'))
    await expect(integration.submit('batch-1', actor, preview)).rejects.toThrow()
    expect((integration as unknown as { db: DatabaseSync }).db.prepare('select status from expenses_feishu_submissions').get()).toEqual({ status: 'failed' })
    expect(repository.releaseBatchExport).toHaveBeenCalled()
    await expect(integration.submit('batch-1', actor, preview)).resolves.toMatchObject({ status: 'submitted' })
    integration.close()
  })

  it('offers unrestricted optional connect candidates with metadata only for current-user approved approvals', async () => {
    const { api, integration } = await fixture()
    integration.saveConnection(config(), admin)
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)
    const definition = connectDefinition()
    const details = definition.form.find((widget) => widget.id === 'details')!
    const widget = details.children!.find((entry) => entry.id === 'travel-connect')!
    Object.assign(widget, { required: false, option: { definitionIds: [], notLimitScope: true } })
    api.getApprovalDefinition.mockResolvedValue(definition)
    api.queryApprovalInstances.mockResolvedValue([
      ...['first', 'second'].map((id) => ({ approval: { approval_id: id, code: 'travel-approval' }, instance: { code: id, user_id: 'feishu-user-1', status: 'APPROVED' } })),
      { approval: { approval_id: 'other' }, instance: { code: 'foreign', user_id: 'other-user', status: 'APPROVED' } },
      { approval: { approval_id: 'first' }, instance: { code: 'pending', user_id: 'feishu-user-1', status: 'PENDING' } },
    ] as never)
    api.getApprovalInstance.mockResolvedValue(travelInstance('客户拜访'))
    const preview = await integration.preview('batch-1', actor)
    expect(preview.connectFields[0]).toMatchObject({ required: false, options: [expect.objectContaining({ instanceCode: 'first', travelReason: '客户拜访' }), expect.objectContaining({ instanceCode: 'second', travelReason: '客户拜访' })] })
    expect(api.getApprovalInstance.mock.calls.map((call) => call[1])).toEqual(['first', 'second'])
    const transport = details.children!.find((entry) => entry.id === 'transport-connect')!
    transport.required = false
    const current = await integration.preview('batch-1', actor)
    for (const invalid of [{ ...travelInstance('客户拜访'), user_id: 'other' }, { ...travelInstance('客户拜访'), status: 'PENDING' }, { ...travelInstance('客户拜访'), approval_code: 'other-flow' }]) {
      api.getApprovalInstance.mockResolvedValue(invalid)
      await expect(integration.submit('batch-1', actor, { ...current, connectSelections: { 'travel-connect:travel-option': 'first' } })).rejects.toMatchObject({ status: 409 })
    }
    expect(api.createInstance).not.toHaveBeenCalled()
    api.getApprovalInstance.mockResolvedValue(travelInstance('客户拜访'))
    await expect(integration.submit('batch-1', actor, { ...current, connectSelections: { 'travel-connect:travel-option': 'second' } })).resolves.toMatchObject({ status: 'submitted' })
    integration.close()
  })

  it.each([false, undefined])('keeps empty explicit definition scope closed when notLimitScope is %s and optional selection blank is allowed', async (notLimitScope) => {
    const { api, integration } = await fixture()
    integration.saveConnection(config(), admin)
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)
    const definition = connectDefinition()
    const details = definition.form.find((widget) => widget.id === 'details')!
    for (const widget of details.children!.filter((entry) => entry.type === 'connect')) Object.assign(widget, { required: false, option: { definitionIds: [], notLimitScope } })
    api.getApprovalDefinition.mockResolvedValue(definition)
    api.queryApprovalInstances.mockResolvedValue([{ approval: { approval_id: 'unlisted', code: 'other-flow' }, instance: { code: 'other', user_id: 'feishu-user-1', status: 'APPROVED' } }] as never)
    const preview = await integration.preview('batch-1', actor)
    expect(preview.connectFields.every((field) => field.options.length === 0)).toBe(true)
    await expect(integration.submit('batch-1', actor, { ...preview })).resolves.toMatchObject({ status: 'submitted' })
    integration.close()
  })

  it('durably locks ambiguous initial creation and reconciles the original uuid without another create', async () => {
    const { api, integration, repository } = await fixture()
    integration.saveConnection(config(), admin)
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)
    const preview = await integration.preview('batch-1', actor)
    api.createInstance.mockRejectedValueOnce(new TypeError('socket disconnected'))
    await expect(integration.submit('batch-1', actor, preview)).rejects.toThrow()
    const db = (integration as unknown as { db: DatabaseSync }).db
    expect(db.prepare('select status from expenses_feishu_submissions').get()).toEqual({ status: 'unknown' })
    expect(repository.releaseBatchExport).not.toHaveBeenCalled()
    await expect(integration.submit('batch-1', actor, { ...preview, batchUpdatedAt: 'another-version' })).rejects.toThrow('核对回执')
    api.recoverInstance.mockResolvedValueOnce('')
    await expect(integration.reconcileSubmission('batch-1', actor)).resolves.toMatchObject({ status: 'unknown' })
    await expect(integration.reconcileSubmission('batch-1', { ...admin, authUserId: 'other' })).rejects.toMatchObject({ status: 404 })
    const row = db.prepare('select uuid from expenses_feishu_submissions').get() as { uuid: string }
    integration.saveConnection({ ...config(), approvalCode: 'changed-flow' }, admin)
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'changed-user', feishuUserName: '新绑定', accountOptionId: 'bank-option-1' }, admin)
    api.recoverInstance.mockResolvedValueOnce('receipt-1')
    await expect(integration.reconcileSubmission('batch-1', actor)).resolves.toMatchObject({ status: 'submitted', instanceCode: 'receipt-1' })
    await expect(integration.reconcileSubmission('batch-1', actor)).resolves.toMatchObject({ status: 'submitted' })
    expect(api.recoverInstance).toHaveBeenLastCalledWith(expect.objectContaining({ id: 'primary', approvalCode: 'approval-1' }), expect.objectContaining({ uuid: row.uuid, userId: 'feishu-user-1' }))
    expect(api.createInstance).toHaveBeenCalledTimes(1)
    integration.close()
  })

  it.each(['primary', 'guanghui'])('allows a new transition submission through explicitly selected %s while both connections stay enabled', async (selectedConnectionId) => {
    const { api, integration } = await fixture()
    integration.saveConnection({ ...config(), name: '上海实创' }, admin)
    integration.saveConnection({ ...config(), id: 'guanghui', name: '广荟食品', appId: 'cli_guanghui', approvalCode: 'guanghui-approval' }, admin)
    for (const id of ['primary', 'guanghui']) {
      await integration.upsertIdentityLink({ connectionId: id, authUserId: actor.authUserId, feishuUserId: `${id}-applicant`, feishuUserName: id, accountOptionId: 'bank-option-1' }, admin)
    }
    integration.setDefaultConnection('primary', actor)
    expect(integration.setupStatus(actor).eligibleConnections).toEqual([
      expect.objectContaining({ id: 'primary', name: '上海实创' }),
      expect.objectContaining({ id: 'guanghui', name: '广荟食品' }),
    ])
    const otherConnectionId = selectedConnectionId === 'primary' ? 'guanghui' : 'primary'
    const previousPreview = await integration.preview('batch-1', actor, otherConnectionId)
    await expect(integration.submit('batch-1', actor, { ...previousPreview, connectionId: selectedConnectionId })).rejects.toThrow('飞书审批身份或收款账户已变化')
    const selectedPreview = await integration.preview('batch-1', actor, selectedConnectionId)
    expect(selectedPreview).toMatchObject({ connectionId: selectedConnectionId, connectionName: selectedConnectionId === 'primary' ? '上海实创' : '广荟食品', feishuUserId: `${selectedConnectionId}-applicant` })
    await expect(integration.submit('batch-1', actor, selectedPreview)).resolves.toMatchObject({ status: 'submitted' })
    expect(api.createInstance).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: selectedConnectionId, enabled: true, approvalCode: selectedConnectionId === 'primary' ? 'approval-1' : 'guanghui-approval' }), expect.objectContaining({ userId: `${selectedConnectionId}-applicant` }))
    expect(integration.getStatus(actor)).toMatchObject({ defaultConnectionId: 'primary', connections: [expect.objectContaining({ enabled: true }), expect.objectContaining({ enabled: true })] })
    integration.close()
  })

  it('keeps a returned transition approval on its original connection even when Guanghui is enabled and selected as default', async () => {
    const { api, integration, repository } = await fixture()
    integration.saveConnection({ ...config(), name: '上海实创' }, admin)
    integration.saveConnection({ ...config(), id: 'guanghui', name: '广荟食品', appId: 'cli_guanghui', approvalCode: 'guanghui-approval' }, admin)
    await integration.upsertIdentityLink({ connectionId: 'primary', authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)
    await integration.upsertIdentityLink({ connectionId: 'guanghui', authUserId: actor.authUserId, feishuUserId: 'guanghui-user', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)
    seedDraftRevision(integration, repository)
    integration.setDefaultConnection('guanghui', actor)
    api.getApprovalInstance.mockResolvedValue(returnedApproval())
    await expect(integration.preview('batch-1', actor, 'guanghui')).rejects.toThrow('退回修订必须使用原飞书连接和审批流程')
    const originalPreview = await integration.preview('batch-1', actor, 'primary')
    await expect(integration.submit('batch-1', actor, { ...originalPreview, connectionId: 'guanghui' })).rejects.toThrow('退回修订必须使用原飞书连接和审批流程')
    expect(api.createInstance).not.toHaveBeenCalled()
    expect(api.resubmitTask).not.toHaveBeenCalled()
    await expect(integration.submit('batch-1', actor, originalPreview)).resolves.toMatchObject({ status: 'submitted', instanceCode: 'instance-returned' })
    expect(api.resubmitTask).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ id: 'primary', approvalCode: 'approval-1' }), expect.objectContaining({ instanceCode: 'instance-returned', taskId: 'returned-task-1', userId: 'feishu-user-1' }))
    expect(api.createInstance).not.toHaveBeenCalled()
    integration.close()
  })

  it('keeps connections, identities, defaults, and safe status separate per Feishu app', async () => {
    const { integration } = await fixture()
    integration.saveConnection(config(), admin)
    integration.saveConnection({ ...config(), id: 'north', name: '北区飞书', appId: 'cli_north', appSecret: 'north-secret' }, admin)
    await integration.upsertIdentityLink({ connectionId: 'primary', authUserId: actor.authUserId, feishuUserId: 'primary-user', feishuUserName: '主飞书', accountOptionId: 'bank-option-1' }, admin)
    await integration.upsertIdentityLink({ connectionId: 'north', authUserId: actor.authUserId, feishuUserId: 'north-user', feishuUserName: '北区飞书', accountOptionId: 'bank-option-1' }, admin)
    integration.setDefaultConnection('primary', actor)

    const status = integration.getStatus(admin)
    expect(status.connections).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'primary', name: '总部飞书', approvalName: '费用报销', hasAppSecret: true }),
      expect.objectContaining({ id: 'north', name: '北区飞书', hasAppSecret: true }),
    ]))
    expect(status.connections.some((connection) => connection && ('appSecret' in connection || 'verificationToken' in connection))).toBe(false)
    expect(integration.getStatus(actor).connections).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'primary', name: '总部飞书', approvalName: '费用报销' }),
      expect.objectContaining({ id: 'north', name: '北区飞书', approvalName: '费用报销' }),
    ]))
    expect(status.identities).toEqual(expect.arrayContaining([
      expect.objectContaining({ connectionId: 'primary', feishuUserId: 'primary-user' }),
      expect.objectContaining({ connectionId: 'north', feishuUserId: 'north-user' }),
    ]))
    expect(status.defaultConnectionId).toBe('primary')
    expect(integration.setDefaultConnection('north', actor)).toEqual({ defaultConnectionId: 'north' })
    expect(integration.getStatus(actor).defaultConnectionId).toBe('north')

    integration.saveConnection({ ...config(), id: 'north', name: '北区飞书', appId: 'cli_north', appSecret: 'north-secret', enabled: false }, admin)
    expect(() => integration.setDefaultConnection('north', actor)).toThrow('只能把已启用且已绑定身份的飞书连接设为默认')
    integration.close()
  })

  it('keeps the company field mapping isolated to the Feishu connection that read it', async () => {
    const { api, integration } = await fixture()
    const shanghaiDefinition = nativeAccountDefinition()
    const shanghaiAccount = shanghaiDefinition.form.find((widget) => widget.id === config().fields.account)!
    shanghaiAccount.type = 'radioV2'
    shanghaiAccount.option = [{ value: 'bank-option-1', text: '工资卡' }]
    const northDefinition = structuredClone(shanghaiDefinition)
    northDefinition.form = northDefinition.form.filter((widget) => widget.id !== 'company')
    api.getApprovalDefinition.mockImplementation(async (connection) => connection.id === 'north' ? northDefinition : shanghaiDefinition)
    integration.saveConnection({ ...config(), name: '上海实创', fields: { ...config().fields, company: 'company' } }, admin)
    integration.saveConnection({ ...config(), id: 'north', name: '北区飞书', appId: 'cli_north', appSecret: 'north-secret' }, admin)
    await integration.upsertIdentityLink({ connectionId: 'primary', authUserId: actor.authUserId, feishuUserId: 'shanghai-user', feishuUserName: '上海用户', accountOptionId: 'bank-option-1' }, admin)
    await integration.upsertIdentityLink({ connectionId: 'north', authUserId: actor.authUserId, feishuUserId: 'north-user', feishuUserName: '北区用户', accountOptionId: 'bank-option-1' }, admin)

    await expect(integration.preview('batch-1', actor, 'primary')).resolves.toMatchObject({ connectionName: '上海实创', companyField: { widgetId: 'company' } })
    await expect(integration.preview('batch-1', actor, 'north')).resolves.toMatchObject({ connectionName: '北区飞书', companyField: undefined })
    integration.close()
  })

  it('allows the workbench without changing a missing default when several bound organizations are eligible', async () => {
    const { integration } = await fixture()
    integration.saveConnection({ ...config(), id: 'north', name: '北区飞书', appId: 'cli_north', appSecret: 'north-secret' }, admin)
    integration.saveConnection({ ...config(), id: 'south', name: '南区飞书', appId: 'cli_south', appSecret: 'south-secret' }, admin)
    await integration.upsertIdentityLink({ connectionId: 'north', authUserId: actor.authUserId, feishuUserId: 'north-user', feishuUserName: '北区用户', accountOptionId: 'bank-option-1' }, admin)
    await integration.upsertIdentityLink({ connectionId: 'south', authUserId: actor.authUserId, feishuUserId: 'south-user', feishuUserName: '南区用户', accountOptionId: 'bank-option-1' }, admin)

    expect(integration.getStatus(actor)).toMatchObject({
      defaultConnectionId: '',
      defaultConnectionResolution: 'selection_required',
      eligibleConnections: [
        { id: 'north', name: '北区飞书', submitMode: 'review' },
        { id: 'south', name: '南区飞书', submitMode: 'review' },
      ],
    })
    expect(integration.setupStatus(actor)).toMatchObject({ ready: true, defaultConnectionId: '', defaultConnectionResolution: 'selection_required' })
    expect(integration.assertUserSetupReady(actor)).toMatchObject({ ready: true, defaultConnectionId: '' })
    expect(integration.getStatus(actor).defaultConnectionId).toBe('')
    integration.close()
  })

  it('automatically assigns the only eligible non-primary connection as the user default', async () => {
    const { integration } = await fixture()
    integration.saveConnection({ ...config(), id: 'north', name: '北区飞书', appId: 'cli_north', appSecret: 'north-secret' }, admin)
    await integration.upsertIdentityLink({ connectionId: 'north', authUserId: actor.authUserId, feishuUserId: 'north-user', feishuUserName: '北区用户', accountOptionId: 'bank-option-1' }, admin)

    expect(integration.getStatus(actor)).toMatchObject({
      defaultConnectionId: 'north',
      defaultConnectionResolution: 'auto_assigned',
      eligibleConnections: [{ id: 'north', name: '北区飞书', submitMode: 'review' }],
    })
    expect(integration.getStatus(actor)).toMatchObject({
      defaultConnectionId: 'north',
      defaultConnectionResolution: 'saved',
    })
    integration.close()
  })

  it('repairs an unusable saved default when exactly one eligible connection remains', async () => {
    const { integration } = await fixture()
    integration.saveConnection(config(), admin)
    integration.saveConnection({ ...config(), id: 'north', name: '北区飞书', appId: 'cli_north', appSecret: 'north-secret' }, admin)
    await integration.upsertIdentityLink({ connectionId: 'primary', authUserId: actor.authUserId, feishuUserId: 'primary-user', feishuUserName: '主飞书', accountOptionId: 'bank-option-1' }, admin)
    await integration.upsertIdentityLink({ connectionId: 'north', authUserId: actor.authUserId, feishuUserId: 'north-user', feishuUserName: '北区飞书', accountOptionId: 'bank-option-1' }, admin)
    integration.setDefaultConnection('north', actor)

    integration.saveConnection({ ...config(), id: 'north', name: '北区飞书', appId: 'cli_north', appSecret: 'north-secret', enabled: false }, admin)
    expect(integration.getStatus(actor)).toMatchObject({
      defaultConnectionId: 'primary',
      defaultConnectionResolution: 'auto_repaired',
      eligibleConnections: [{ id: 'primary', name: '总部飞书', submitMode: 'review' }],
    })
    expect(integration.setupStatus(actor)).toMatchObject({
      defaultConnectionId: 'primary',
      defaultConnectionResolution: 'saved',
      connectionConfigured: true,
      identityConfigured: true,
      eligibleConnections: [{ id: 'primary', name: '总部飞书', submitMode: 'review' }],
    })
    const db = (integration as unknown as { db: DatabaseSync }).db
    expect(db.prepare('select connection_id from expenses_feishu_user_defaults where auth_user_id=?').get(actor.authUserId)).toEqual({ connection_id: 'primary' })
    integration.close()
  })

  it('scopes callback events by connection even when Feishu instance codes collide', async () => {
    const { integration } = await fixture()
    integration.saveConnection(config(), admin)
    integration.saveConnection({ ...config(), id: 'north', name: '北区飞书', appId: 'cli_north', appSecret: 'north-secret', verificationToken: 'north-token' }, admin)
    const primaryEvent = approvalEvent('same-instance')
    const northEvent = {
      header: { token: 'north-token', app_id: 'cli_north', tenant_key: 'tenant-1', event_type: 'approval_instance' },
      event: { approval_code: 'approval-1', instance_code: 'same-instance', user_id: 'north-user', status: 'PENDING' },
    }

    expect(integration.queueEvent(primaryEvent, 'primary')).toMatchObject({ connection_id: 'primary', instance_code: 'same-instance' })
    expect(integration.queueEvent(northEvent, 'north')).toMatchObject({ connection_id: 'north', instance_code: 'same-instance' })
    const rows = (integration as unknown as { db: { prepare(sql: string): { all(): Array<{ connection_id: string; instance_code: string }> } } }).db
      .prepare('select connection_id,instance_code from expenses_feishu_events_v2 order by connection_id').all()
    expect(rows).toEqual([
      { connection_id: 'north', instance_code: 'same-instance' },
      { connection_id: 'primary', instance_code: 'same-instance' },
    ])
    integration.close()
  })

  it('migrates legacy primary drafts and events once without resurrecting consumed history', async () => {
    const { api, integration, repository, sqlitePath } = await fixture()
    integration.close()
    const legacy = new DatabaseSync(sqlitePath)
    legacy.prepare("delete from expenses_feishu_integration_migrations where key in ('connection-drafts-v2','events-v2')").run()
    legacy.prepare(`insert into expenses_feishu_connection_drafts(
      auth_user_id,name,app_id,encrypted_app_secret,encrypted_verification_token,tenant_key,approval_code,approval_definition_id,
      oauth_redirect_url,enabled,submit_mode,fields_json,category_options_json,updated_at
    ) values(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      admin.authUserId, '旧草稿', 'legacy-app', '', '', '', 'legacy-approval', '',
      'https://example.com/callback', 1, 'review', JSON.stringify(config().fields), JSON.stringify(config().categoryOptions), '2026-07-19T00:00:00.000Z',
    )
    legacy.prepare(`insert into expenses_feishu_events(
      id,instance_code,applicant_feishu_user_id,event_status,status,attempts,error_message,created_at,updated_at
    ) values(?,?,?,?,?,?,?,?,?)`).run('legacy-event', 'legacy-instance', 'legacy-user', 'PENDING', 'complete', 0, '', '2026-07-19T00:00:00.000Z', '2026-07-19T00:00:00.000Z')
    legacy.close()

    const migrated = new ExpensesFeishuIntegration(sqlitePath, repository, 'test-encryption-key', api)
    const migratedDb = (migrated as unknown as { db: { prepare(sql: string): { get(): { count: number }; run(): void } } }).db
    expect(migratedDb.prepare('select count(*) as count from expenses_feishu_connection_drafts_v2').get().count).toBe(1)
    expect(migratedDb.prepare('select count(*) as count from expenses_feishu_events_v2').get().count).toBe(1)
    migratedDb.prepare('delete from expenses_feishu_connection_drafts_v2').run()
    migratedDb.prepare('delete from expenses_feishu_events_v2').run()
    migrated.close()

    const reopened = new ExpensesFeishuIntegration(sqlitePath, repository, 'test-encryption-key', api)
    const reopenedDb = (reopened as unknown as { db: { prepare(sql: string): { get(): { count: number } } } }).db
    expect(reopenedDb.prepare('select count(*) as count from expenses_feishu_connection_drafts_v2').get().count).toBe(0)
    expect(reopenedDb.prepare('select count(*) as count from expenses_feishu_events_v2').get().count).toBe(0)
    reopened.close()
  })

  it('pins a failed batch submission to its first connection before another remote call', async () => {
    const { api, integration } = await fixture()
    integration.saveConnection(config(), admin)
    integration.saveConnection({ ...config(), id: 'north', name: '北区飞书', appId: 'cli_north', appSecret: 'north-secret' }, admin)
    await integration.upsertIdentityLink({ connectionId: 'primary', authUserId: actor.authUserId, feishuUserId: 'primary-user', feishuUserName: '主飞书', accountOptionId: 'bank-option-1' }, admin)
    await integration.upsertIdentityLink({ connectionId: 'north', authUserId: actor.authUserId, feishuUserId: 'north-user', feishuUserName: '北区飞书', accountOptionId: 'bank-option-1' }, admin)
    const preview = await integration.preview('batch-1', actor, 'north')
    api.uploadFile.mockRejectedValueOnce(new Error('upload failed'))
    await expect(integration.submit('batch-1', actor, preview)).rejects.toThrow('upload failed')

    api.getApprovalDefinition.mockClear()
    await expect(integration.submit('batch-1', actor, { ...preview, connectionId: 'primary' })).rejects.toThrow('已锁定到另一飞书连接')
    expect(api.getApprovalDefinition).not.toHaveBeenCalled()
    integration.close()
  })

  it('lists and uploads every raw itinerary alongside the generated workbook and PDF', async () => {
    const { api, integration, repository } = await fixture()
    integration.saveConnection(config(), admin)
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)
    const itineraryPath = join(directories.at(-1)!, '出租车票行程单.png')
    await writeFile(itineraryPath, Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    const baseDetail = repository.getBatchExportDetail('batch-1', actor.authUserId)!
    const detail = {
      ...baseDetail,
      attachments: [{
        id: 'itinerary-1', batch_id: 'batch-1', kind: 'itinerary' as const, original_filename: '出租车票行程单.png',
        stored_path: itineraryPath, stored_size_bytes: 4, media_type: 'image/png' as const, content_sha256: 'trip-hash',
        status: 'active' as const, created_at: '2026-07-19T00:00:00.000Z', updated_at: '2026-07-19T00:00:00.000Z',
      }],
    }
    vi.mocked(repository.getBatchExportDetail).mockReturnValue(detail)
    vi.mocked(repository.beginBatchExport).mockReturnValue({ ...detail, batch: { ...detail.batch, status: 'exporting' } })

    const preview = await integration.preview('batch-1', actor, 'primary')
    expect(preview.itineraryAttachments).toEqual([expect.objectContaining({
      id: 'itinerary-1', original_filename: '出租车票行程单.png', media_type: 'image/png', stored_size_bytes: 4,
    })])
    expect(preview.attachments).toEqual(['报销明细.xlsx', '报销附件.pdf', '出租车票行程单.png'])
    await integration.submit('batch-1', actor, preview)
    expect(api.uploadFile).toHaveBeenCalledWith(expect.objectContaining({ id: 'primary' }), '出租车票行程单.png', expect.any(Buffer), 'image/png')
    const form = api.createInstance.mock.calls[0]![1].form as Array<{ id: string; value: unknown }>
    expect(form.find((field) => field.id === config().fields.attachments)?.value).toEqual([
      '报销明细.xlsx-code', '报销附件.pdf-code', '出租车票行程单.png-code',
    ])
    integration.close()
  })

  it('converts legacy AppLink handoffs into retryable OpenAPI submissions on startup', async () => {
    const { api, integration, repository, sqlitePath } = await fixture()
    integration.saveConnection(config(), admin)
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)
    ;(integration as unknown as { db: { prepare(sql: string): { run(...args: unknown[]): void } } }).db.prepare('insert into expenses_feishu_submissions(id,batch_id,batch_updated_at,owner_auth_user_id,actor_username,actor_display_name,uuid,status,instance_code,audit_status,error_message,created_at,updated_at) values(?,?,?,?,?,?,?,?,?,?,?,?,?)').run('legacy-handoff', 'batch-1', '2026-07-19T01:00:00.000Z', actor.authUserId, actor.username, actor.displayName, 'legacy-uuid', 'awaiting_feishu', '', 'pending', '', '2026-07-19T01:00:00.000Z', '2026-07-19T01:00:00.000Z')
    integration.close()

    const reopened = new ExpensesFeishuIntegration(sqlitePath, repository, 'test-encryption-key', api, { now: () => new Date('2026-07-19T08:00:00+08:00'), pdfFontPath: resolve('server/assets/NotoSansCJKsc-Regular.otf') })
    const migrated = (reopened as unknown as { db: { prepare(sql: string): { get(...args: unknown[]): { status: string; error_message: string } } } }).db.prepare('select status,error_message from expenses_feishu_submissions where id=?').get('legacy-handoff')
    expect(migrated).toEqual({ status: 'failed', error_message: '提交方式已切换为 OpenAPI，请重新提交' })
    const preview = await reopened.preview('batch-1', actor)
    await expect(reopened.submit('batch-1', actor, preview)).resolves.toMatchObject({ status: 'submitted', instanceCode: 'instance-1' })
    reopened.close()
  })

  it('keeps encrypted connection drafts per administrator and consumes them on formal save', async () => {
    const { integration } = await fixture()
    const draft = integration.saveConnectionDraft({ ...config(), name: '未提交连接', appSecret: 'draft-app-secret' }, admin)

    expect(draft).toMatchObject({ name: '未提交连接', approvalName: '费用报销', appSecretConfigured: true })
    expect(draft).not.toHaveProperty('appSecret')
    expect(integration.getStatus(admin).connectionDrafts).toEqual([expect.objectContaining({ name: '未提交连接', appSecretConfigured: true })])
    expect(integration.getStatus({ ...admin, authUserId: 'another-admin' }).connectionDrafts).toEqual([])
    expect(() => integration.saveConnectionDraft(config(), actor)).toThrow('仅平台管理员')
    expect(() => integration.saveConnectionDraft(null, admin)).toThrow('草稿格式无效')
    expect(() => integration.saveConnectionDraft({ ...config(), fields: null }, admin)).toThrow('草稿格式无效')
    expect(() => integration.saveConnectionDraft({ ...config(), categoryOptions: [] }, admin)).toThrow('草稿格式无效')
    expect(readFileSync(join(directories[0]!, 'expenses.sqlite')).includes(Buffer.from('draft-app-secret'))).toBe(false)
    expect(readFileSync(join(directories[0]!, 'expenses.sqlite')).includes(Buffer.from('verification-token'))).toBe(false)

    integration.saveConnection({ ...config(), name: '正式连接', appSecret: '' }, admin)
    expect(integration.getStatus(admin).connections).toEqual(expect.arrayContaining([expect.objectContaining({ name: '正式连接', hasAppSecret: true })]))
    expect(integration.getStatus(admin).connectionDrafts).toEqual([])
    integration.close()
  })

  it('deletes only the current administrator connection draft', async () => {
    const { integration } = await fixture()
    const anotherAdmin = { ...admin, authUserId: 'another-admin' }
    integration.saveConnectionDraft({ ...config(), id: 'south', name: '华南飞书' }, admin)
    integration.saveConnectionDraft({ ...config(), id: 'south', name: '另一管理员草稿' }, anotherAdmin)

    expect(integration.deleteConnectionDraft('south', admin)).toEqual({ deleted: 'south' })
    expect(integration.getStatus(admin).connectionDrafts).toEqual([])
    expect(integration.getStatus(anotherAdmin).connectionDrafts).toEqual([
      expect.objectContaining({ id: 'south', name: '另一管理员草稿' }),
    ])
    expect(() => integration.deleteConnectionDraft('south', admin)).toThrow('不存在或已删除')
    expect(() => integration.deleteConnectionDraft('south', actor)).toThrow('仅平台管理员')
    integration.close()
  })

  it('lets only platform administrators manage the Trada-to-Feishu identity list', async () => {
    const { integration } = await fixture()
    integration.saveConnection(config(), admin)

    expect(() => integration.listIdentityLinks(actor)).toThrow('仅平台管理员')
    await expect(integration.upsertIdentityLink({
      authUserId: 'trada-user-2',
      feishuUserId: 'feishu-user-2',
      feishuUserName: '李四',
      accountOptionId: 'bank-option-1',
    }, actor)).rejects.toThrow('仅平台管理员')

    const saved = await integration.upsertIdentityLink({
      authUserId: 'trada-user-2',
      feishuUserId: 'feishu-user-2',
      feishuUserName: '李四',
      accountOptionId: 'bank-option-1',
    }, admin)

    expect(saved).toMatchObject({ authUserId: 'trada-user-2', feishuUserId: 'feishu-user-2', feishuUserName: '李四', accountOptionId: 'bank-option-1' })
    expect(integration.listIdentityLinks(admin)).toEqual([saved])
    integration.close()
  })

  it('keeps the Trada-to-Feishu identity mapping one-to-one', async () => {
    const { integration } = await fixture()
    integration.saveConnection(config(), admin)
    await integration.upsertIdentityLink({ authUserId: 'trada-user-1', feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)

    await expect(integration.upsertIdentityLink({
      authUserId: 'trada-user-2',
      feishuUserId: 'feishu-user-1',
      feishuUserName: '张三',
      accountOptionId: 'bank-option-1',
    }, admin)).rejects.toThrow('已匹配其他 Trada 用户')
    expect(integration.listIdentityLinks(admin)).toHaveLength(1)
    integration.close()
  })

  it('does not let self-service OAuth overwrite an administrator-managed identity', async () => {
    const { api, integration } = await fixture()
    integration.saveConnection(config(), admin)
    expect(integration.selfBindingCapability(actor.authUserId, 'primary')).toEqual({selfBindAllowed:true})
    const authorizeUrl = new URL(integration.authorizeUrl(actor))
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'admin-selected-user', feishuUserName: '管理员指定身份', accountOptionId: 'bank-option-1' }, admin)

    expect(integration.selfBindingCapability(actor.authUserId, 'primary')).toEqual({selfBindAllowed:false,reason:'admin_managed'})
    expect(integration.selfBindingCapability('another-user', 'primary')).toEqual({selfBindAllowed:true})
    expect(() => integration.authorizeUrl(actor)).toThrow('由管理员配置')
    await expect(integration.completeBinding('oauth-code', authorizeUrl.searchParams.get('state'), actor)).rejects.toThrow('由管理员配置')
    expect(api.exchangeOauthCode).not.toHaveBeenCalled()
    expect(integration.identity(actor.authUserId)).toMatchObject({ feishuUserId: 'admin-selected-user', adminManaged: true })
    expect(() => integration.updateAccountOption('bank-option-1', actor)).toThrow('由管理员配置')
    integration.close()
  })

  it('rechecks the administrator lock after the OAuth exchange completes', async () => {
    const { api, integration } = await fixture()
    integration.saveConnection(config(), admin)
    const authorizeUrl = new URL(integration.authorizeUrl(actor))
    api.exchangeOauthCode.mockImplementationOnce(async () => {
      await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'admin-selected-user', feishuUserName: '管理员指定身份', accountOptionId: 'bank-option-1' }, admin)
      return 'user-access-token'
    })
    api.getUserInfo.mockResolvedValueOnce({ user_id: 'oauth-user', name: 'OAuth 用户', tenant_key: 'tenant-1' })

    await expect(integration.completeBinding('oauth-code', authorizeUrl.searchParams.get('state'), actor)).rejects.toThrow('由管理员配置')
    expect(integration.identity(actor.authUserId)).toMatchObject({ feishuUserId: 'admin-selected-user', adminManaged: true })
    integration.close()
  })

  it('encrypts the app secret, verifies widget ids, and never returns the secret', async () => {
    const { api, integration } = await fixture()
    const saved = integration.saveConnection(config(), admin)
    expect(saved).not.toHaveProperty('appSecret')
    expect(integration.getStatus(admin).connections[0]).not.toHaveProperty('appSecret')
    expect(await integration.verifyConnection(admin)).toMatchObject({ ok: true, checkedFields: 8 })
    await expect(integration.subscribeApproval(admin)).resolves.toMatchObject({ ok: true, approvalCode: 'approval-1' })
    expect(api.subscribeApproval).toHaveBeenCalledTimes(1)
    await expect(integration.subscribeApproval(actor)).rejects.toThrow('仅平台管理员')
    expect(await integration.availableOptions(actor)).toMatchObject({ accountOptions: [{ value: 'bank-option-1', label: '工资卡' }] })
    const sqliteBytes = readFileSync((integration as unknown as { db: object }).db ? directories[0] + '/expenses.sqlite' : '')
    expect(sqliteBytes.includes(Buffer.from('app-secret'))).toBe(false)
    expect(sqliteBytes.includes(Buffer.from('verification-token'))).toBe(false)
    integration.close()
  })

  it('blocks unsupported native account controls before they can create incomplete detail and print views', async () => {
    const { api, integration } = await fixture()
    integration.saveConnection(config(), admin)
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)
    api.getApprovalDefinition.mockResolvedValue(nativeAccountDefinition())

    await expect(integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: '' }, admin)).rejects.toThrow('创建审批实例 API 不支持原生“收款账户（account）”控件')
    await expect(integration.verifyConnection(admin)).rejects.toThrow('创建审批实例 API 不支持原生“收款账户（account）”控件')
    await expect(integration.readDefinition(admin)).rejects.toThrow('请在飞书审批定义中改用多行文本控件')
    await expect(integration.preview('batch-1', actor)).rejects.toThrow('否则会导致账户及其他表单内容在详情或打印中缺失')
    expect(api.createInstance).not.toHaveBeenCalled()
    integration.close()
  })

  it('reads and infers widget and option ids from an unsaved encrypted draft', async () => {
    const { api, integration } = await fixture()
    api.getApprovalDefinition.mockResolvedValueOnce(textAccountDefinition())
    integration.saveConnectionDraft({ ...config(), fields: { reason: '', details: '', detailType: '', detailContent: '', detailDate: '', detailAmount: '', account: '', attachments: '' }, categoryOptions: {} }, admin)

    const result = await integration.readDefinition(admin)

    expect(result).toMatchObject({
      definitionName: '费用报销',
      fields: { ...config().fields, company: 'company' },
      categoryOptions: { 差旅费: 'travel-option', 交通费: 'transport-option' },
      categoryChoices: [{ value: 'travel-option', label: '差旅费' }, { value: 'transport-option', label: '交通费' }],
      accountChoices: [],
      accountWidgetType: 'textarea',
      companyChoices: [
        { value: 'company-1', label: '恒伟实创（上海）食品科技有限公司' },
        { value: 'company-2', label: '上海实创食品科技有限公司' },
      ],
      companyWidgetType: 'radioV2',
    })
    expect(api.getApprovalDefinition).toHaveBeenCalledWith(expect.objectContaining({ appId: 'cli_test', approvalCode: 'approval-1' }))
    integration.close()
  })

  it('recognizes Guanghui total amount without changing the Shanghai workflow mapping', async () => {
    const { api, integration } = await fixture()
    api.getApprovalDefinition.mockResolvedValueOnce(guanghuiDefinition())
    integration.saveConnectionDraft({
      ...config(),
      id: 'guanghui',
      name: '广荟食品',
      appId: 'cli_guanghui',
      appSecret: 'guanghui-secret',
      fields: { reason: '', details: '', detailType: '', detailContent: '', detailDate: '', detailAmount: '', account: '', attachments: '' },
      categoryOptions: {},
    }, admin)

    await expect(integration.readDefinition(admin, 'guanghui')).resolves.toMatchObject({
      fields: { detailAmount: 'guanghui-total-amount' },
    })
    integration.close()
  })

  it('exposes Guanghui-only required fields without adding them to the Shanghai preview', async () => {
    const { api, integration } = await fixture()
    const definition = guanghuiDefinition()
    const account = definition.form.find((widget) => widget.id === config().fields.account)!
    account.type = 'radioV2'
    account.option = [{ value: 'bank-option-1', text: '工资卡' }]
    const shanghaiDefinition = nativeAccountDefinition()
    const shanghaiAccount = shanghaiDefinition.form.find((widget) => widget.id === config().fields.account)!
    shanghaiAccount.type = 'radioV2'
    shanghaiAccount.option = [{ value: 'bank-option-1', text: '工资卡' }]
    api.getApprovalDefinition.mockImplementation(async (connection) => connection.id === 'guanghui' ? definition : shanghaiDefinition)
    integration.saveConnection({ ...config(), name: '上海实创', fields: { ...config().fields, company: 'company' } }, admin)
    integration.saveConnection({
      ...config(),
      id: 'guanghui',
      name: '广荟食品',
      appId: 'cli_guanghui',
      appSecret: 'guanghui-secret',
      fields: { ...config().fields, company: '', detailAmount: 'guanghui-total-amount' },
    }, admin)
    await integration.upsertIdentityLink({ connectionId: 'primary', authUserId: actor.authUserId, feishuUserId: 'shanghai-user', feishuUserName: '上海用户', accountOptionId: 'bank-option-1' }, admin)
    await integration.upsertIdentityLink({ connectionId: 'guanghui', authUserId: actor.authUserId, feishuUserId: 'guanghui-user', feishuUserName: '广荟用户', accountOptionId: 'bank-option-1' }, admin)

    const guanghui = await integration.preview('batch-1', actor, 'guanghui')
    expect(guanghui.workflowFields).toEqual(expect.arrayContaining([
      expect.objectContaining({ widgetId: 'guanghui-company', selectionKey: 'guanghui-company', name: '公司名称', type: 'radioV2', placement: 'topLevel' }),
      expect.objectContaining({ widgetId: 'guanghui-business-type', name: '业务类型', placement: 'topLevel' }),
      expect.objectContaining({ widgetId: 'guanghui-reimbursement-method', name: '报销方式', placement: 'topLevel' }),
      expect.objectContaining({ widgetId: 'guanghui-vat-special', selectionKey: 'guanghui-vat-special:travel-option', name: '是否增值税专票', placement: 'detailRow', categories: ['差旅费'] }),
      expect.objectContaining({ widgetId: 'guanghui-tax-rate', selectionKey: 'guanghui-tax-rate:transport-option', name: '税率', placement: 'detailRow', categories: ['交通费'], visibleWhen: { selectionKey: 'guanghui-vat-special:transport-option', values: ['vat-yes'] } }),
    ]))
    await expect(integration.preview('batch-1', actor, 'primary')).resolves.toMatchObject({ workflowFields: [] })
    integration.close()
  })

  it('validates and submits Guanghui workflow values only on the Guanghui connection', async () => {
    const { api, integration } = await fixture()
    const definition = guanghuiDefinition()
    const account = definition.form.find((widget) => widget.id === config().fields.account)!
    account.type = 'radioV2'
    account.option = [{ value: 'bank-option-1', text: '工资卡' }]
    api.getApprovalDefinition.mockResolvedValue(definition)
    integration.saveConnection({
      ...config(),
      id: 'guanghui',
      name: '广荟食品',
      appId: 'cli_guanghui',
      appSecret: 'guanghui-secret',
      fields: { ...config().fields, company: '', detailAmount: 'guanghui-total-amount' },
    }, admin)
    await integration.upsertIdentityLink({ connectionId: 'guanghui', authUserId: actor.authUserId, feishuUserId: 'guanghui-user', feishuUserName: '广荟用户', accountOptionId: 'bank-option-1' }, admin)
    const preview = await integration.preview('batch-1', actor, 'guanghui')
    const workflowValues = {
      'guanghui-company': 'guanghui-food',
      'guanghui-business-type': 'daily-expense',
      'guanghui-reimbursement-method': 'employee',
      'guanghui-vat-special:travel-option': 'vat-yes',
      'guanghui-net-amount:travel-option': '100',
      'guanghui-tax-rate:travel-option': 'tax-6',
      'guanghui-tax-amount:travel-option': '6',
      'guanghui-vat-special:transport-option': 'vat-no',
    }

    await expect(integration.submit('batch-1', actor, { ...preview, workflowValues: {} })).rejects.toThrow('请选择公司名称')
    await integration.submit('batch-1', actor, { ...preview, workflowValues })

    const form = api.createInstance.mock.calls[0]![1].form as Array<{ id: string; type: string; value: unknown }>
    expect(form).toEqual(expect.arrayContaining([
      { id: 'guanghui-company', type: 'radioV2', value: 'guanghui-food' },
      { id: 'guanghui-business-type', type: 'radioV2', value: 'daily-expense' },
      { id: 'guanghui-reimbursement-method', type: 'radioV2', value: 'employee' },
    ]))
    const detailRows = form.find((field) => field.id === config().fields.details)!.value as Array<Array<{ id: string; type: string; value: unknown }>>
    expect(detailRows[0]).toEqual(expect.arrayContaining([
      { id: 'guanghui-vat-special', type: 'radioV2', value: 'vat-yes' },
      { id: 'guanghui-net-amount', type: 'number', value: 100 },
      { id: 'guanghui-tax-rate', type: 'radioV2', value: 'tax-6' },
      { id: 'guanghui-tax-amount', type: 'number', value: 6 },
    ]))
    expect(detailRows[1]).toContainEqual({ id: 'guanghui-vat-special', type: 'radioV2', value: 'vat-no' })
    expect(detailRows[1]).not.toEqual(expect.arrayContaining([expect.objectContaining({ id: 'guanghui-tax-amount' })]))
    integration.close()
  })

  it('replaces a stale company mapping only with the unique exact top-level field', async () => {
    const { api, integration } = await fixture()
    const changedDefinition = nativeAccountDefinition()
    const oldCompany = changedDefinition.form.find((widget) => widget.id === 'company')!
    oldCompany.id = 'company-old'
    oldCompany.name = '原所属主体'
    const account = changedDefinition.form.find((widget) => widget.id === config().fields.account)!
    account.type = 'radioV2'
    account.option = [{ value: 'bank-option-1', text: '工资卡' }]
    changedDefinition.form.unshift({
      id: 'company-current',
      name: '所属公司',
      type: 'radioV2',
      required: true,
      option: [{ value: 'company-current-1', text: '上海实创食品科技有限公司' }],
    })
    api.getApprovalDefinition.mockResolvedValue(changedDefinition)
    integration.saveConnection({ ...config(), fields: { ...config().fields, company: 'company-old' } }, admin)
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)

    await expect(integration.verifyConnection(admin)).rejects.toThrow('company=名称“原所属主体”')
    await expect(integration.preview('batch-1', actor)).rejects.toThrow('company=名称“原所属主体”')
    await expect(integration.readDefinition(admin)).resolves.toMatchObject({
      fields: { company: 'company-current' },
      companyChoices: [{ value: 'company-current-1', label: '上海实创食品科技有限公司' }],
    })

    integration.saveConnection({ ...config(), fields: { ...config().fields, company: 'company-current' } }, admin)
    changedDefinition.form.unshift({
      id: 'company-duplicate',
      name: '所属公司',
      type: 'radioV2',
      required: true,
      option: [{ value: 'company-duplicate-1', text: '重复公司选项' }],
    })
    await expect(integration.verifyConnection(admin)).rejects.toThrow('存在多个“所属公司”控件')
    await expect(integration.preview('batch-1', actor)).rejects.toThrow('存在多个“所属公司”控件')
    integration.close()
  })

  it('reloads the mapped company choices for every preview and rejects a stale company selection', async () => {
    const { api, integration } = await fixture()
    const initialDefinition = nativeAccountDefinition()
    const account = initialDefinition.form.find((widget) => widget.id === config().fields.account)!
    account.type = 'radioV2'
    account.option = [{ value: 'bank-option-1', text: '工资卡' }]
    api.getApprovalDefinition.mockResolvedValue(initialDefinition)
    integration.saveConnectionDraft({ ...config(), fields: { reason: '', details: '', detailType: '', detailContent: '', detailDate: '', detailAmount: '', account: '', attachments: '' }, categoryOptions: {} }, admin)
    const read = await integration.readDefinition(admin)
    integration.saveConnection({ ...config(), fields: read.fields }, admin)
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)

    const initialPreview = await integration.preview('batch-1', actor)
    expect(initialPreview.companyField).toEqual({
      widgetId: 'company',
      name: '所属公司',
      required: true,
      options: [
        { value: 'company-1', label: '恒伟实创（上海）食品科技有限公司' },
        { value: 'company-2', label: '上海实创食品科技有限公司' },
      ],
    })
    await expect(integration.submit('batch-1', actor, initialPreview)).rejects.toThrow('请选择所属公司')

    const changedDefinition = structuredClone(initialDefinition)
    const changedCompany = changedDefinition.form.find((widget) => widget.id === 'company')!
    changedCompany.option = [{ value: 'company-3', text: '上海实创新主体' }]
    api.getApprovalDefinition.mockResolvedValue(changedDefinition)
    await expect(integration.submit('batch-1', actor, { ...initialPreview, companyOptionId: 'company-1' })).rejects.toThrow('飞书审批定义已变化，请重新预览后提交')

    const refreshedPreview = await integration.preview('batch-1', actor)
    await integration.submit('batch-1', actor, { ...refreshedPreview, companyOptionId: 'company-3' })
    expect(api.createInstance.mock.calls[0]?.[1].form).toContainEqual({ id: 'company', type: 'radioV2', value: 'company-3' })
    expect(api.getApprovalDefinition.mock.calls.length).toBeGreaterThanOrEqual(5)
    integration.close()
  })

  it('reads the approval workflow name from the official approval_name response field', async () => {
    const { api, integration } = await fixture()
    api.getApprovalDefinition.mockResolvedValueOnce({ ...textAccountDefinition(), name: undefined, approval_name: '费用报销' })
    integration.saveConnectionDraft({ ...config(), approvalName: '' }, admin)

    await expect(integration.readDefinition(admin)).resolves.toMatchObject({ definitionName: '费用报销' })
    integration.close()
  })

  it('loads category-specific connect choices and validates them before submission', async () => {
    const { api, integration } = await fixture()
    integration.saveConnection(config(), admin)
    api.getApprovalDefinition.mockResolvedValue(connectDefinition())
    api.queryApprovalInstances.mockResolvedValue([
      { approval: { approval_id: 'travel-definition', code: 'travel-approval', name: '出差申请' }, instance: { code: 'travel-instance', user_id: 'feishu-user-1', status: 'approved', title: '上海出差', serial_id: '20260719001', start_time: '1784419200000' } },
      { approval: { approval_id: 'transport-definition', code: 'transport-approval', name: '外出申请' }, instance: { code: 'transport-instance', user_id: 'feishu-user-1', status: 'approved', title: '客户拜访', serial_id: '20260719002', start_time: '1784505600000' } },
      { approval: { approval_id: 'travel-definition', code: 'travel-approval', name: '出差申请' }, instance: { code: 'other-user-instance', user_id: 'another-user', status: 'approved', title: '他人出差' } },
    ])
    api.getApprovalInstance.mockImplementation(async (_connection, instanceCode) => ({ approval_code: instanceCode === 'travel-instance' ? 'travel-approval' : 'transport-approval', user_id: 'feishu-user-1', status: 'APPROVED' }))
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)

    const preview = await integration.preview('batch-1', actor)

    expect(api.queryApprovalInstances).toHaveBeenCalledWith(expect.anything(), 'feishu-user-1')
    expect(preview.connectFields).toEqual([
      expect.objectContaining({ widgetId: 'travel-connect', selectionKey: 'travel-connect:travel-option', name: '差旅费 → 出差申请', categories: ['差旅费'], options: [expect.objectContaining({ instanceCode: 'travel-instance', title: '上海出差' })] }),
      expect.objectContaining({ widgetId: 'transport-connect', selectionKey: 'transport-connect:transport-option', name: '交通费 → 外出申请', categories: ['交通费'], options: [expect.objectContaining({ instanceCode: 'transport-instance', title: '客户拜访' })] }),
    ])
    await expect(integration.submit('batch-1', actor, preview)).rejects.toThrow('请选择差旅费 → 出差申请')
    await integration.submit('batch-1', actor, { ...preview, connectSelections: { 'travel-connect:travel-option': 'travel-instance', 'transport-connect:transport-option': 'transport-instance' } })
    const submittedForm = api.createInstance.mock.calls[0]?.[1].form as Array<{ id: string; value?: unknown[][] }>
    const submittedDetails = submittedForm.find((widget) => widget.id === config().fields.details)
    expect(submittedDetails?.value).toEqual([
      expect.arrayContaining([{ id: 'travel-connect', type: 'connect', value: ['travel-instance'] }]),
      expect.arrayContaining([{ id: 'transport-connect', type: 'connect', value: ['transport-instance'] }]),
    ])
    expect(submittedForm).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'travel-connect' }),
      expect.objectContaining({ id: 'transport-connect' }),
    ]))
    integration.close()
  })

  it('rejects a connect instance whose current applicant no longer matches', async () => {
    const { api, integration } = await fixture()
    integration.saveConnection(config(), admin)
    api.getApprovalDefinition.mockResolvedValue(connectDefinition())
    api.queryApprovalInstances.mockResolvedValue([{ approval: { approval_id: 'travel-definition', code: 'travel-approval', name: '出差申请' }, instance: { code: 'travel-instance', user_id: 'feishu-user-1', status: 'approved' } }])
    api.getApprovalInstance.mockResolvedValue({ approval_code: 'travel-approval', user_id: 'another-user', status: 'APPROVED' })
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)
    const preview = await integration.preview('batch-1', actor)

    await expect(integration.submit('batch-1', actor, { ...preview, connectSelections: { 'travel-connect:travel-option': 'travel-instance' } })).rejects.toThrow('不属于当前飞书审批发起人')
    expect(api.uploadFile).not.toHaveBeenCalled()
    integration.close()
  })

  it('keeps a nested required connect visible and blocks submission when no approved instance exists', async () => {
    const { api, integration } = await fixture()
    integration.saveConnection(config(), admin)
    api.getApprovalDefinition.mockResolvedValue(connectDefinition())
    api.queryApprovalInstances.mockResolvedValue([])
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)

    const preview = await integration.preview('batch-1', actor)

    expect(preview.connectFields).toEqual([
      expect.objectContaining({ widgetId: 'travel-connect', selectionKey: 'travel-connect:travel-option', name: '差旅费 → 出差申请', required: true, placement: 'detailRow', categories: ['差旅费'], options: [] }),
      expect.objectContaining({ widgetId: 'transport-connect', selectionKey: 'transport-connect:transport-option', name: '交通费 → 外出申请', required: true, placement: 'detailRow', categories: ['交通费'], options: [] }),
    ])
    await expect(integration.submit('batch-1', actor, preview)).rejects.toThrow('请选择差旅费 → 出差申请')
    expect(api.uploadFile).not.toHaveBeenCalled()
    expect(api.createInstance).not.toHaveBeenCalled()
    integration.close()
  })

  it.each(['交际应酬', '其他'])('maps travel, entertainment (%s), and team-building details to separate matching approvals', async (allowedEntertainmentType) => {
    const { api, integration, repository } = await fixture()
    const currentDetail = repository.getBatchExportDetail('batch-1', actor.authUserId)!
    const firstItem = currentDetail.items[0]!
    const mixedDetail = {
      ...currentDetail,
      items: [
        { ...firstItem, id: 'travel-item', classification_category: '差旅费', amount_cents: 10_000, sort_order: 0 },
        { ...firstItem, id: 'entertainment-item', classification_category: '招待费', amount_cents: 20_000, sort_order: 1 },
        { ...firstItem, id: 'team-building-item', classification_category: '团建费', amount_cents: 30_000, sort_order: 2 },
        { ...firstItem, id: 'other-item', classification_category: '其他', amount_cents: 1_000, sort_order: 3 },
      ],
    }
    vi.mocked(repository.effectiveRules).mockReturnValue({ categories: [{ name: '差旅费' }, { name: '招待费' }, { name: '团建费' }, { name: '其他' }] } as never)
    vi.mocked(repository.getBatchExportDetail).mockReturnValue(mixedDetail)
    vi.mocked(repository.beginBatchExport).mockReturnValue(mixedDetail as never)
    integration.saveConnection({
      ...config(),
      categoryOptions: { 差旅费: 'travel-option', 招待费: 'entertainment-option', 团建费: 'team-building-option', 其他: 'other-option' },
    }, admin)
    const definition = mixedExpenseConnectDefinition()
    const detailsWidget = definition.form.find((widget) => widget.id === config().fields.details)!
    detailsWidget.children!.find((widget) => widget.id === config().fields.detailType)!.option!.push({ value: 'other-option', text: '其他' })
    api.getApprovalDefinition.mockResolvedValue(definition)
    api.queryApprovalInstances.mockResolvedValue([
      { approval: { approval_id: 'travel-definition', code: 'travel-approval', name: '出差申请' }, instance: { code: 'travel-instance', user_id: 'feishu-user-1', status: 'approved', title: '上海出差', serial_id: '202607230001', start_time: '1784764800000' } },
      { approval: { approval_id: 'travel-application-definition', code: 'travel-application-approval', name: '差旅申请' }, instance: { code: 'travel-application-instance', user_id: 'feishu-user-1', status: 'approved', title: '深圳差旅', serial_id: '202607230006', start_time: '1784764800002' } },
      { approval: { approval_id: 'travel-definition', code: 'travel-approval', name: '出差申请' }, instance: { code: 'travel-unavailable-instance', user_id: 'feishu-user-1', status: 'approved', title: '北京出差', serial_id: '202607230005', start_time: '1784764800001' } },
      { approval: { approval_id: 'activity-definition', code: 'activity-approval', name: '活动经费申请' }, instance: { code: 'entertainment-instance', user_id: 'feishu-user-1', status: 'approved', serial_id: '202607230002', start_time: '1784851200000' } },
      { approval: { approval_id: 'activity-definition', code: 'activity-approval', name: '活动经费申请' }, instance: { code: 'team-building-instance', user_id: 'feishu-user-1', status: 'approved', serial_id: '202607230003', start_time: '1784937600000' } },
      { approval: { approval_id: 'activity-definition', code: 'activity-approval', name: '活动经费申请' }, instance: { code: 'temporarily-unavailable-instance', user_id: 'feishu-user-1', status: 'approved', serial_id: '202607230004', start_time: '1785024000000' } },
      ...Array.from({ length: 200 }, (_, index) => ({
        approval: { approval_id: 'activity-definition', code: 'activity-approval', name: '活动经费申请' },
        instance: { code: `activity-overflow-${index}`, user_id: 'feishu-user-1', status: 'approved', serial_id: `overflow-${index}`, start_time: String(1_784_800_000_000 + index) },
      })),
    ])
    let entertainmentType = allowedEntertainmentType
    api.getApprovalInstance.mockImplementation(async (_connection, instanceCode) => {
      if (instanceCode === 'temporarily-unavailable-instance' || instanceCode === 'travel-unavailable-instance') throw new Error('飞书详情暂时不可用')
      if (instanceCode === 'entertainment-instance') return activityInstance(entertainmentType, '客户晚宴')
      if (instanceCode === 'team-building-instance') return activityInstance('团建费', '研发团队拓展')
      if (instanceCode === 'travel-application-instance') return { ...travelInstance('供应商现场沟通', '差旅'), approval_code: 'travel-application-approval' }
      if (instanceCode.startsWith('activity-overflow-')) return activityInstance('', '')
      return travelInstance('客户项目现场沟通')
    })
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)

    const preview = await integration.preview('batch-1', actor)

    expect(preview.connectFields).toEqual([
      expect.objectContaining({
        selectionKey: 'travel-connect:travel-option',
        name: '差旅费 → 差旅申请 / 出差申请',
        categories: ['差旅费'],
        options: expect.arrayContaining([expect.objectContaining({
          instanceCode: 'travel-instance',
          travelReason: '客户项目现场沟通',
          travelItinerary: '上海、深圳、2026-07-25',
        }), expect.objectContaining({
          instanceCode: 'travel-application-instance',
          approvalName: '差旅申请',
          travelReason: '供应商现场沟通',
          travelItinerary: '上海、深圳、2026-07-25',
        }), expect.objectContaining({
          instanceCode: 'travel-unavailable-instance',
          travelReason: '',
          travelItinerary: '',
        })]),
        loadWarning: '有 1 条差旅/出差申请详情暂时无法读取，已保留审批编号；请稍后重新打开本窗口。',
      }),
      expect.objectContaining({
        selectionKey: 'activity-connect:entertainment-option',
        name: '招待费 → 活动经费申请',
        categories: ['招待费'],
        options: [expect.objectContaining({ instanceCode: 'entertainment-instance', activityType: allowedEntertainmentType, activityDescription: '客户晚宴' })],
        loadWarning: '有 1 条活动经费申请暂时无法读取，已隐藏；请稍后重新打开本窗口。',
      }),
      expect.objectContaining({
        selectionKey: 'activity-connect:team-building-option',
        name: '团建费 → 活动经费申请',
        categories: ['团建费'],
        options: [expect.objectContaining({ instanceCode: 'team-building-instance', activityType: '团建费', activityDescription: '研发团队拓展' })],
        loadWarning: '有 1 条活动经费申请暂时无法读取，已隐藏；请稍后重新打开本窗口。',
      }),
    ])

    for (const rejectedType of ['团建费', '', '未知类型', '其他活动']) {
      entertainmentType = rejectedType
      await expect(integration.submit('batch-1', actor, {
        ...preview,
        connectSelections: {
          'travel-connect:travel-option': 'travel-instance',
          'activity-connect:entertainment-option': 'entertainment-instance',
          'activity-connect:team-building-option': 'team-building-instance',
        },
      })).rejects.toThrow('招待费 → 活动经费申请的活动经费类型与费用明细不匹配')
      expect(api.createInstance).not.toHaveBeenCalled()
    }

    entertainmentType = allowedEntertainmentType
    await integration.submit('batch-1', actor, {
      ...preview,
      connectSelections: {
        'travel-connect:travel-option': 'travel-instance',
        'activity-connect:entertainment-option': 'entertainment-instance',
        'activity-connect:team-building-option': 'team-building-instance',
      },
    })
    const submittedForm = api.createInstance.mock.calls[0]?.[1].form as Array<{ id: string; value?: unknown[][] }>
    const submittedDetails = submittedForm.find((widget) => widget.id === config().fields.details)
    expect(submittedDetails?.value).toEqual([
      expect.arrayContaining([{ id: 'travel-connect', type: 'connect', value: ['travel-instance'] }]),
      expect.arrayContaining([{ id: 'activity-connect', type: 'connect', value: ['entertainment-instance'] }]),
      expect.arrayContaining([{ id: 'activity-connect', type: 'connect', value: ['team-building-instance'] }]),
      expect.not.arrayContaining([expect.objectContaining({ type: 'connect' })]),
    ])
    integration.close()
  })

  it('does not associate Guanghui “其他（请说明）” activity funding with entertainment reimbursement', async () => {
    const { api, integration, repository } = await fixture()
    const detail = repository.getBatchExportDetail('batch-1', actor.authUserId)!
    const entertainmentDetail = { ...detail, items: [{ ...detail.items[0]!, classification_category: '招待费' }] }
    vi.mocked(repository.effectiveRules).mockReturnValue({ categories: [{ name: '招待费' }] } as never)
    vi.mocked(repository.getBatchExportDetail).mockReturnValue(entertainmentDetail as never)
    integration.saveConnection({ ...config(), id: 'guanghui', name: '广荟食品', appId: 'cli_guanghui', appSecret: 'guanghui-secret', categoryOptions: { 招待费: 'entertainment-option' } }, admin)
    api.getApprovalDefinition.mockResolvedValue(mixedExpenseConnectDefinition())
    api.queryApprovalInstances.mockResolvedValue([
      { approval: { approval_id: 'activity-definition', code: 'activity-approval', name: '活动经费申请' }, instance: { code: 'other-activity', user_id: 'guanghui-user', status: 'approved', serial_id: '202609290001', start_time: '1784937600000' } },
    ])
    api.getApprovalInstance.mockResolvedValue(activityInstance('其他（请说明）', '独立活动'))
    await integration.upsertIdentityLink({ connectionId: 'guanghui', authUserId: actor.authUserId, feishuUserId: 'guanghui-user', feishuUserName: '广荟用户', accountOptionId: 'bank-option-1' }, admin)

    const preview = await integration.preview('batch-1', actor, 'guanghui')

    expect(preview.connectFields).toContainEqual(expect.objectContaining({
      selectionKey: 'activity-connect:entertainment-option',
      options: [],
    }))
    integration.close()
  })

  it('returns approval candidates with a warning when Feishu metadata exceeds the preview budget', async () => {
    const { api, integration } = await fixture(undefined, { connectMetadataBudgetMs: 10 })
    integration.saveConnection(config(), admin)
    const definition = connectDefinition()
    const account = definition.form.find((widget) => widget.id === config().fields.account)!
    account.type = 'radioV2'
    account.option = [{ value: 'bank-option-1', text: '工资卡' }]
    api.getApprovalDefinition.mockResolvedValue(definition)
    api.queryApprovalInstances.mockResolvedValue([
      { approval: { approval_id: 'travel-definition', code: 'travel-approval', name: '出差申请' }, instance: { code: 'slow-travel-instance', user_id: 'feishu-user-1', status: 'approved', serial_id: '202607240001', start_time: '1784937600000' } },
    ])
    api.getApprovalInstance.mockImplementation(() => new Promise(() => undefined))
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)

    const preview = await integration.preview('batch-1', actor)

    expect(preview.connectFields).toContainEqual(expect.objectContaining({
      selectionKey: 'travel-connect:travel-option',
      options: [expect.objectContaining({ instanceCode: 'slow-travel-instance', travelReason: '', travelItinerary: '' })],
      loadWarning: '有 1 条差旅/出差申请详情暂时无法读取，已保留审批编号；请稍后重新打开本窗口。',
    }))
    integration.close()
  })

  it('reads the reason and itinerary from Feishu native tripGroup approvals', async () => {
    const { api, integration } = await fixture()
    integration.saveConnection(config(), admin)
    const definition = connectDefinition()
    const account = definition.form.find((widget) => widget.id === config().fields.account)!
    account.type = 'radioV2'
    account.option = [{ value: 'bank-option-1', text: '工资卡' }]
    api.getApprovalDefinition.mockResolvedValue(definition)
    api.queryApprovalInstances.mockResolvedValue([
      { approval: { approval_id: 'travel-definition', code: 'travel-approval', name: '出差申请' }, instance: { code: 'trip-group-instance', user_id: 'feishu-user-1', status: 'approved', serial_id: '202607240004', start_time: '1784937600000' } },
    ])
    api.getApprovalInstance.mockResolvedValue(tripGroupTravelInstance('客户项目现场沟通'))
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)

    const preview = await integration.preview('batch-1', actor)

    expect(preview.connectFields).toContainEqual(expect.objectContaining({
      selectionKey: 'travel-connect:travel-option',
      options: [expect.objectContaining({
        instanceCode: 'trip-group-instance',
        travelReason: '客户项目现场沟通',
        travelItinerary: '上海 → 深圳（2026-07-25 至 2026-07-27，飞机，拜访客户）',
      })],
    }))
    integration.close()
  })

  it('encrypts each user receipt account setting and fills the Feishu text control', async () => {
    const { api, integration } = await fixture()
    integration.saveConnection(config(), admin)
    api.getApprovalDefinition.mockResolvedValue(textAccountDefinition())
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: '' }, admin)

    expect(integration.receiptAccountSetting(actor)).toEqual({
      value: '户名：\n收款人账号：\n收款人账号开户行：',
      configured: false,
      updatedAt: '',
    })
    const incompleteSetup = integration.setupStatus(actor)
    expect(incompleteSetup).toMatchObject({
      ready: true,
      connectionConfigured: true,
      identityConfigured: true,
      receiptAccountConfigured: false,
    })
    expect(incompleteSetup.identity).toEqual({ feishuUserName: '张三', adminManaged: true })
    expect(incompleteSetup.identity).not.toHaveProperty('feishuUserId')
    expect(integration.assertUserSetupReady(actor)).toMatchObject({ ready: true })
    await expect(integration.preview('batch-1', actor)).rejects.toThrow('收款账户设置')
    expect(() => integration.updateReceiptAccountSetting('户名：张三\n收款人账号：\n收款人账号开户行：中国工商银行', actor)).toThrow('请填写收款人账号')

    const value = '户名：张三\n收款人账号：6222 0000 0000 1234\n收款人账号开户行：中国工商银行徐汇支行'
    expect(integration.updateReceiptAccountSetting(value, actor)).toMatchObject({ value, configured: true })
    expect(integration.setupStatus(actor)).toMatchObject({
      ready: true,
      connectionConfigured: true,
      identityConfigured: true,
      receiptAccountConfigured: true,
    })
    expect(integration.assertUserSetupReady(actor)).toMatchObject({ ready: true })
    const stored = (integration as unknown as { db: { prepare(sql: string): { get(...args: unknown[]): { encrypted_value: string } } } }).db.prepare('select encrypted_value from expenses_feishu_receipt_accounts where auth_user_id = ?').get(actor.authUserId)
    expect(stored.encrypted_value).not.toContain('6222')
    expect(integration.receiptAccountSetting({ ...actor, authUserId: 'another-user' })).toMatchObject({ configured: false })

    const preview = await integration.preview('batch-1', actor)
    await integration.submit('batch-1', actor, preview)
    const submittedForm = api.createInstance.mock.calls[0]?.[1].form
    expect(submittedForm).toContainEqual({
      id: config().fields.account,
      type: 'textarea',
      value,
    })
    expect(submittedForm).toContainEqual(expect.objectContaining({
      id: config().fields.reason,
      type: 'textarea',
      value: expect.stringContaining('报销总金额：¥128.45'),
    }))
    expect(submittedForm).toContainEqual(expect.objectContaining({
      id: config().fields.details,
      type: 'fieldList',
      value: expect.arrayContaining([
        expect.arrayContaining([{ id: config().fields.detailAmount, type: 'amount', value: 123.45 }]),
        expect.arrayContaining([{ id: config().fields.detailAmount, type: 'amount', value: 5 }]),
      ]),
    }))
    expect(submittedForm).toContainEqual(expect.objectContaining({ id: config().fields.attachments, type: 'attachmentV2' }))
    expect(submittedForm).not.toEqual(expect.arrayContaining([expect.objectContaining({ type: 'account' })]))
    integration.close()
  })

  it('only requires and sends Guanghui text receipt accounts when the selected reimbursement method makes the field visible', async () => {
    const { api, integration } = await fixture()
    integration.saveConnection({ ...config(), id: 'guanghui', name: '广荟食品', appId: 'cli_guanghui', appSecret: 'guanghui-secret' }, admin)
    api.getApprovalDefinition.mockResolvedValue(conditionalTextAccountDefinition())
    await integration.upsertIdentityLink({ connectionId: 'guanghui', authUserId: actor.authUserId, feishuUserId: 'guanghui-user', feishuUserName: '广荟用户', accountOptionId: '' }, admin)

    const preview = await integration.preview('batch-1', actor, 'guanghui')
    expect(preview.receiptAccount).toEqual({
      name: '收款账户', required: true, configured: false,
      visibleWhen: { selectionKey: 'reimbursement-method', values: ['bank-transfer'] },
    })
    await expect(integration.submit('batch-1', actor, { ...preview, workflowValues: { 'reimbursement-method': 'bank-transfer' } })).rejects.toThrow('收款账户设置')
    expect(api.uploadFile).not.toHaveBeenCalled()

    integration.updateReceiptAccountSetting('户名：广荟用户\n收款人账号：622200\n收款人账号开户行：中国工商银行', actor)
    const configuredPreview = await integration.preview('batch-1', actor, 'guanghui')
    expect(configuredPreview.receiptAccount).toEqual(expect.objectContaining({ configured: true }))
    expect(configuredPreview.receiptAccount).not.toHaveProperty('value')
    await integration.submit('batch-1', actor, { ...configuredPreview, workflowValues: { 'reimbursement-method': 'advance-offset' } })
    const form = api.createInstance.mock.calls[0]?.[1].form as Array<{ id: string; value: unknown }>
    expect(form).toContainEqual({ id: 'reimbursement-method', type: 'radioV2', value: 'advance-offset' })
    expect(form).not.toEqual(expect.arrayContaining([expect.objectContaining({ id: config().fields.account })]))
    integration.close()
  })

  it('rejects an unsupported conditional receipt account instead of guessing whether it is visible', async () => {
    const { api, integration } = await fixture()
    integration.saveConnection({ ...config(), id: 'guanghui', name: '广荟食品', appId: 'cli_guanghui', appSecret: 'guanghui-secret' }, admin)
    const definition = conditionalTextAccountDefinition()
    definition.form.find((widget) => widget.id === config().fields.account)!.display_condition = { conditional: 'OR', conditions: [{ conditional: 'AND', conditions: null, expressions: [{ source_widget: { id: 'reimbursement-method', custom_id: '' }, compare_type: 'contains', standard_value: 'bank-transfer' }] }], expressions: null }
    api.getApprovalDefinition.mockResolvedValue(definition)
    await integration.upsertIdentityLink({ connectionId: 'guanghui', authUserId: actor.authUserId, feishuUserId: 'guanghui-user', feishuUserName: '广荟用户', accountOptionId: '' }, admin)

    await expect(integration.preview('batch-1', actor, 'guanghui')).rejects.toThrow('收款账户的显示条件不受支持')
    integration.close()
  })

  it('rejects a negated receipt-account condition instead of treating it as an equality condition', async () => {
    const { api, integration } = await fixture()
    integration.saveConnection({ ...config(), id: 'guanghui', name: '广荟食品', appId: 'cli_guanghui', appSecret: 'guanghui-secret' }, admin)
    const definition = conditionalTextAccountDefinition()
    definition.form.find((widget) => widget.id === config().fields.account)!.display_condition = { conditional: 'NOT', conditions: [{ conditional: 'AND', conditions: null, expressions: [{ source_widget: { id: 'reimbursement-method', custom_id: '' }, compare_type: 'is', standard_value: 'bank-transfer' }] }], expressions: null }
    api.getApprovalDefinition.mockResolvedValue(definition)
    await integration.upsertIdentityLink({ connectionId: 'guanghui', authUserId: actor.authUserId, feishuUserId: 'guanghui-user', feishuUserName: '广荟用户', accountOptionId: '' }, admin)

    await expect(integration.preview('batch-1', actor, 'guanghui')).rejects.toThrow('收款账户的显示条件不受支持')
    integration.close()
  })

  it('rejects a receipt-account condition whose equality expression contains another subtree', async () => {
    const { api, integration } = await fixture()
    integration.saveConnection({ ...config(), id: 'guanghui', name: '广荟食品', appId: 'cli_guanghui', appSecret: 'guanghui-secret' }, admin)
    const definition = conditionalTextAccountDefinition()
    definition.form.find((widget) => widget.id === config().fields.account)!.display_condition = { conditional: 'OR', conditions: [{ conditional: 'AND', conditions: null, expressions: [{ source_widget: { id: 'reimbursement-method', custom_id: '' }, compare_type: 'is', standard_value: 'bank-transfer', expressions: [{ source_widget: { id: 'another-method', custom_id: '' }, compare_type: 'is', standard_value: 'other' }] }] }], expressions: null }
    api.getApprovalDefinition.mockResolvedValue(definition)
    await integration.upsertIdentityLink({ connectionId: 'guanghui', authUserId: actor.authUserId, feishuUserId: 'guanghui-user', feishuUserName: '广荟用户', accountOptionId: '' }, admin)

    await expect(integration.preview('batch-1', actor, 'guanghui')).rejects.toThrow('收款账户的显示条件不受支持')
    integration.close()
  })

  it('rejects a receipt-account source field with any display condition', async () => {
    const { api, integration } = await fixture()
    integration.saveConnection({ ...config(), id: 'guanghui', name: '广荟食品', appId: 'cli_guanghui', appSecret: 'guanghui-secret' }, admin)
    const definition = conditionalTextAccountDefinition()
    definition.form.find((widget) => widget.id === 'reimbursement-method')!.display_condition = { conditional: 'NOT', conditions: null, expressions: null }
    api.getApprovalDefinition.mockResolvedValue(definition)
    await integration.upsertIdentityLink({ connectionId: 'guanghui', authUserId: actor.authUserId, feishuUserId: 'guanghui-user', feishuUserName: '广荟用户', accountOptionId: '' }, admin)

    await expect(integration.preview('batch-1', actor, 'guanghui')).rejects.toThrow('条件来源必须是当前窗口可填写的顶层单选字段')
    integration.close()
  })

  it('requires a new preview before a remote receipt-account condition can change submission behavior', async () => {
    const { api, integration } = await fixture()
    integration.saveConnection({ ...config(), id: 'guanghui', name: '广荟食品', appId: 'cli_guanghui', appSecret: 'guanghui-secret' }, admin)
    const definition = conditionalTextAccountDefinition()
    api.getApprovalDefinition.mockResolvedValue(definition)
    await integration.upsertIdentityLink({ connectionId: 'guanghui', authUserId: actor.authUserId, feishuUserId: 'guanghui-user', feishuUserName: '广荟用户', accountOptionId: '' }, admin)
    integration.updateReceiptAccountSetting('户名：广荟用户\n收款人账号：622200\n收款人账号开户行：中国工商银行', actor)

    const preview = await integration.preview('batch-1', actor, 'guanghui')
    delete definition.form.find((widget) => widget.id === config().fields.account)!.display_condition

    await expect(integration.submit('batch-1', actor, { ...preview, workflowValues: { 'reimbursement-method': 'advance-offset' } })).rejects.toThrow('飞书审批定义已变化，请重新预览后提交')
    expect(api.uploadFile).not.toHaveBeenCalled()
    expect(api.createInstance).not.toHaveBeenCalled()
    integration.close()
  })

  it('recovers the replacement receipt account text control when the saved widget id is stale', async () => {
    const { api, integration } = await fixture()
    integration.saveConnection(config(), admin)
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)

    const definition = textAccountDefinition()
    definition.form.find((widget) => widget.id === config().fields.account)!.id = 'replacement-account-field'
    api.getApprovalDefinition.mockResolvedValue(definition)
    integration.updateReceiptAccountSetting('户名：张三\n收款人账号：622200\n收款人账号开户行：中国工商银行', actor)

    const preview = await integration.preview('batch-1', actor)
    await integration.submit('batch-1', actor, preview)
    expect(api.createInstance.mock.calls[0]?.[1].form).toContainEqual({
      id: 'replacement-account-field',
      type: 'textarea',
      value: '户名：张三\n收款人账号：622200\n收款人账号开户行：中国工商银行',
    })
    integration.close()
  })

  it('does not recover a stale receipt account id from an unrelated matching placeholder', async () => {
    const { api, integration } = await fixture()
    integration.saveConnection(config(), admin)
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)

    const definition = textAccountDefinition()
    const replacement = definition.form.find((widget) => widget.id === config().fields.account)!
    replacement.id = 'unrelated-textarea'
    replacement.name = '其他说明'
    definition.form.push({ id: 'placeholder-decoy', name: '备用字段', type: 'input', placeholder: '报销款收款账户' } as never)
    api.getApprovalDefinition.mockResolvedValue(definition)

    await expect(integration.preview('batch-1', actor)).rejects.toThrow('审批定义中找不到以下控件：account')
    integration.close()
  })

  it('lists one amount-first approval record only for the submission owner', async () => {
    const { integration } = await fixture()
    integration.saveConnection(config(), admin)
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)
    const preview = await integration.preview('batch-1', actor)

    await integration.submit('batch-1', actor, preview)
    expect(integration.listInbox(actor)).toEqual([
      expect.objectContaining({ batchId: 'batch-1', batchTitle: '报销', status: 'pending', totalAmountCents: 12845, invoiceCount: 2 }),
    ])
    expect(integration.listInbox({ ...actor, authUserId: 'another-user' })).toEqual([])

    integration.queueEvent({ ...approvalEvent('instance-1'), event: { ...approvalEvent('instance-1').event, status: 'PENDING' } })
    integration.queueEvent({ ...approvalEvent('instance-1'), event: { ...approvalEvent('instance-1').event, status: 'APPROVED' } })

    expect(integration.listInbox(actor)).toEqual([
      expect.objectContaining({ batchId: 'batch-1', status: 'approved', totalAmountCents: 12845 }),
    ])
    integration.close()
  })

  it('exposes a revision action only when the approval is strictly returned to the current applicant', async () => {
    const { api, integration } = await fixture()
    integration.saveConnection(config(), admin)
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)
    const preview = await integration.preview('batch-1', actor)
    await integration.submit('batch-1', actor, preview)

    api.getApprovalInstance.mockResolvedValue({ ...returnedApproval(), instance_code: 'instance-1' })
    await integration.refreshSubmittedStatuses()
    expect(integration.listInbox(actor)).toEqual([
      expect.objectContaining({
        id: expect.any(String), batchId: 'batch-1', status: 'returned', serialNumber: '202609020007',
        returnReason: '请修正发票类别、金额和匹配流程', canRevise: true,
      }),
    ])

    api.getApprovalInstance.mockResolvedValue({
      ...returnedApproval(), instance_code: 'instance-1',
      task_list: [{ id: 'approver-task', status: 'PENDING', user_id: 'approver-1', node_name: '主管审批' }],
    })
    await integration.refreshSubmittedStatuses()
    expect(integration.listInbox(actor)[0]).toMatchObject({ status: 'pending' })
    expect(integration.listInbox(actor)[0]).not.toHaveProperty('canRevise')
    integration.close()
  })

  it('refreshes final approval notifications for Expenses submissions when callbacks are missing', async () => {
    const { api, integration } = await fixture()
    integration.saveConnection(config(), admin)
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)
    const preview = await integration.preview('batch-1', actor)
    await integration.submit('batch-1', actor, preview)
    api.getApprovalInstance.mockResolvedValueOnce({ approval_code: 'approval-1', user_id: 'feishu-user-1', status: 'APPROVED' })

    await integration.refreshSubmittedStatuses()

    expect(integration.listInbox(actor)).toEqual(expect.arrayContaining([
      expect.objectContaining({ batchId: 'batch-1', status: 'approved', totalAmountCents: 12845 }),
    ]))
    expect(api.getApprovalInstance).toHaveBeenCalledWith(expect.objectContaining({ approvalCode: 'approval-1' }), 'instance-1')
    integration.close()
  })

  it('maps rejected approvals while retaining every submitted record regardless of count', async () => {
    const { integration } = await fixture()
    const db = (integration as unknown as { db: DatabaseSync }).db
    const insert = db.prepare(`insert into expenses_feishu_submissions
      (id,batch_id,batch_updated_at,owner_auth_user_id,actor_username,actor_display_name,batch_title,total_amount_cents,invoice_count,uuid,status,instance_code,audit_status,error_message,created_at,updated_at)
      values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    for (let index = 0; index < 4; index += 1) {
      const timestamp = `2026-07-2${index}T01:00:00.000Z`
      insert.run(`s-${index}`, `b-${index}`, timestamp, actor.authUserId, actor.username, actor.displayName, `报销 ${index}`, (index + 1) * 10_000, index + 1, `uuid-${index}`, 'submitted', `instance-${index}`, 'complete', '', timestamp, timestamp)
    }
    db.prepare(`insert into expenses_feishu_events(id,instance_code,applicant_feishu_user_id,event_status,status,attempts,error_message,created_at,updated_at)
      values(?,?,?,?, 'complete',0,'',?,?)`).run('event-3', 'instance-3', 'feishu-user-1', 'REJECTED', '2026-07-23T02:00:00.000Z', '2026-07-23T02:00:00.000Z')

    expect(integration.listInbox(actor)).toHaveLength(4)
    expect(integration.listInbox(actor)[0]).toMatchObject({ batchId: 'b-3', status: 'rejected', totalAmountCents: 40_000 })
    expect(integration.listInbox(actor)).toEqual(expect.arrayContaining([
      expect.objectContaining({ batchId: 'b-0', canOpenDetail: true }),
    ]))
    integration.close()
  })

  it('lets platform administrators see who submitted retained approval records without opening another users files', async () => {
    const { integration } = await fixture()
    const db = (integration as unknown as { db: DatabaseSync }).db
    const insert = db.prepare(`insert into expenses_feishu_submissions
      (id,batch_id,batch_updated_at,owner_auth_user_id,actor_username,actor_display_name,batch_title,total_amount_cents,invoice_count,uuid,status,instance_code,audit_status,error_message,created_at,updated_at)
      values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    insert.run('own-submission', 'own-batch', '2026-07-22T01:00:00.000Z', actor.authUserId, actor.username, actor.displayName, '本人报销', 10_000, 1, 'own-uuid', 'submitted', 'own-instance', 'complete', '', '2026-07-22T01:00:00.000Z', '2026-07-22T01:00:00.000Z')
    insert.run('other-submission', 'other-batch', '2026-07-23T01:00:00.000Z', 'user-2', 'li-si', '李四', '他人报销', 20_000, 2, 'other-uuid', 'submitted', 'other-instance', 'complete', '', '2026-07-23T01:00:00.000Z', '2026-07-23T01:00:00.000Z')

    expect(integration.listInbox(actor)).toEqual([
      expect.objectContaining({
        batchId: 'own-batch',
        submittedBy: { displayName: '张三', username: 'user' },
        canOpenDetail: true,
      }),
    ])
    expect(integration.listInbox(admin)).toEqual([
      expect.objectContaining({
        batchId: 'other-batch',
        submittedBy: { displayName: '李四', username: 'li-si' },
        isOwn: false,
        canOpenDetail: false,
      }),
      expect.objectContaining({
        batchId: 'own-batch',
        submittedBy: { displayName: '张三', username: 'user' },
        isOwn: true,
        canOpenDetail: true,
      }),
    ])
    integration.close()
  })

  it('keeps terminal approval status when an older callback arrives later', async () => {
    const { integration } = await fixture()
    integration.saveConnection(config(), admin)
    const approved = { ...approvalEvent('out-of-order'), event: { ...approvalEvent('out-of-order').event, status: 'APPROVED' } }
    integration.queueEvent(approved)

    const stale = integration.queueEvent(approvalEvent('out-of-order'))!

    expect(stale.event_status).toBe('APPROVED')
    integration.close()
  })

  it('rotates status polling beyond the first twenty pending submissions', async () => {
    let tick = 0
    const { api, integration } = await fixture(() => new Date(Date.UTC(2026, 6, 19, 0, tick++)))
    integration.saveConnection(config(), admin)
    const db = (integration as unknown as { db: DatabaseSync }).db
    const insert = db.prepare(`insert into expenses_feishu_submissions
      (id,batch_id,batch_updated_at,owner_auth_user_id,actor_username,actor_display_name,uuid,status,instance_code,audit_status,error_message,created_at,updated_at)
      values(?,?,?,?,?,?,?,?,?,?,?,?,?)`)
    for (let index = 0; index < 21; index += 1) {
      const timestamp = new Date(Date.UTC(2026, 6, 18, 0, index)).toISOString()
      insert.run(`s-${index}`, `b-${index}`, timestamp, actor.authUserId, actor.username, actor.displayName, `uuid-${index}`, 'submitted', `instance-${index}`, 'complete', '', timestamp, timestamp)
    }
    api.getApprovalInstance.mockImplementation(async (_connection, instanceCode) => ({ approval_code: 'approval-1', status: 'PENDING', instance_code: instanceCode }))

    await integration.refreshSubmittedStatuses()
    await integration.refreshSubmittedStatuses()

    expect(new Set(api.getApprovalInstance.mock.calls.map((call) => call[1])).size).toBe(21)
    integration.close()
  })

  it('stops retrying failed approval events after five attempts', async () => {
    const { api, integration } = await fixture()
    integration.saveConnection(config(), admin)
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)
    api.getApprovalInstance.mockRejectedValue(new Error('temporary failure'))
    const event = integration.queueEvent(approvalEvent('always-fails'))!

    for (let attempt = 0; attempt < 5; attempt += 1) await integration.processQueuedEvent(event).catch(() => undefined)

    expect(integration.getStatus(admin).eventSync).toEqual({ pending: 0, failed: 1 })
    expect(await integration.processQueuedEvent(event)).toBeNull()
    expect(api.getApprovalInstance).toHaveBeenCalledTimes(5)
    integration.close()
  })

  it('completes approval events for supported static account controls without native account synchronization', async () => {
    const { api, integration } = await fixture()
    integration.saveConnection(config(), admin)
    api.getApprovalInstance.mockResolvedValueOnce({ approval_code: 'approval-1', user_id: 'feishu-user-1', status: 'PENDING', form: JSON.stringify([
      { id: config().fields.account, name: '收款账户', type: 'radioV2', value: 'bank-option-1' },
    ]) })

    await expect(integration.processQueuedEvent(integration.queueEvent(approvalEvent('static-account-instance'))!)).resolves.toBeNull()

    expect(integration.getStatus(admin).eventSync).toEqual({ pending: 0, failed: 0 })
    integration.close()
  })

  it.each(['textarea', 'input'] as const)('completes approval events for current %s receipt-account controls', async (accountType) => {
    const { api, integration } = await fixture()
    integration.saveConnection(config(), admin)
    api.getApprovalInstance.mockResolvedValueOnce({ approval_code: 'approval-1', user_id: 'feishu-user-1', status: 'PENDING', form: JSON.stringify([
      { id: config().fields.account, name: '报销款收款账户', type: accountType, value: '张三\n6222 8888\n开户行' },
    ]) })

    await expect(integration.processQueuedEvent(integration.queueEvent(approvalEvent(`${accountType}-account-instance`))!)).resolves.toBeNull()

    expect(integration.getStatus(admin).eventSync).toEqual({ pending: 0, failed: 0 })
    integration.close()
  })

  it('keeps a historical native-account event as approval status only', async () => {
    const { api, integration } = await fixture()
    integration.saveConnection(config(), admin)
    api.getApprovalInstance.mockResolvedValueOnce({ approval_code: 'approval-1', user_id: 'legacy-user', status: 'APPROVED', form: JSON.stringify([
      { id: config().fields.account, name: '收款账户', type: 'account', value: { account_id: 'historical-only' } },
    ]) })

    await expect(integration.processQueuedEvent(integration.queueEvent(approvalEvent('legacy-account-instance'))!)).resolves.toBeNull()

    expect(integration.identity(actor.authUserId)).toBeNull()
    expect(integration.getStatus(admin).eventSync).toEqual({ pending: 0, failed: 0 })
    integration.close()
  })

  it('requires a one-to-one mapping between Expenses categories and Feishu reimbursement types', async () => {
    const { integration } = await fixture()
    expect(() => integration.saveConnection({
      ...config(),
      categoryOptions: { 差旅费: 'shared-option', 交通费: 'shared-option' },
    }, admin)).toThrow('一一对应')
    expect(integration.getStatus(admin).connections).toEqual([])
    integration.close()
  })

  it('does not require the legacy AppLink definition id for OpenAPI submission', async () => {
    const { integration } = await fixture()

    expect(() => integration.saveConnection({ ...config(), approvalDefinitionId: '' }, admin)).not.toThrow()
    expect(integration.getStatus(admin).connections).toEqual([expect.objectContaining({ enabled: true })])
    integration.close()
  })

  it('requires every current Expenses category to have a Feishu reimbursement type', async () => {
    const { integration } = await fixture()
    expect(() => integration.saveConnection({
      ...config(),
      categoryOptions: { 差旅费: 'travel-option' },
    }, admin)).toThrow('交通费')
    expect(integration.getStatus(admin).connections).toEqual([])
    integration.close()
  })

  it('rejects a legacy stored connection whose category mapping is not one-to-one', async () => {
    const { integration } = await fixture()
    integration.saveConnection(config(), admin)
    ;(integration as unknown as { db: { prepare(sql: string): { run(...args: unknown[]): void } } }).db
      .prepare('update expenses_feishu_connections set category_options_json = ? where id = ?')
      .run(JSON.stringify({ 差旅费: 'travel-option', 交通费: 'travel-option' }), 'primary')

    await expect(integration.verifyConnection(admin)).rejects.toThrow('一一对应')
    integration.close()
  })

  it('drops obsolete category mappings so a renamed category can reuse the Feishu option', async () => {
    const { integration, repository } = await fixture()
    integration.saveConnection(config(), admin)
    vi.mocked(repository.effectiveRules).mockReturnValue({ categories: [{ name: '差旅费' }, { name: '市内交通' }] } as never)

    expect(integration.getStatus(admin).connections[0]?.categoryOptions).toEqual({ 差旅费: 'travel-option' })
    expect(() => integration.saveConnection({
      ...config(),
      categoryOptions: { 差旅费: 'travel-option', 交通费: 'transport-option', 市内交通: 'transport-option' },
    }, admin)).not.toThrow()
    expect(integration.getStatus(admin).connections[0]?.categoryOptions).toEqual({ 差旅费: 'travel-option', 市内交通: 'transport-option' })
    integration.close()
  })

  it('prepends the submitted purpose to the exact reimbursement summary and submits one idempotent approval instance', async () => {
    const { api, integration } = await fixture()
    integration.saveConnection(config(), admin)
    ;(integration as unknown as { db: { prepare(sql: string): { run(...args: unknown[]): void } } }).db.prepare('insert into expenses_feishu_identity_links(connection_id,auth_user_id,feishu_user_id,feishu_user_name,account_option_id,updated_at) values(?,?,?,?,?,?)').run('primary', actor.authUserId, 'feishu-user-1', '张三', 'bank-option-1', '2026-07-19')
    const preview = await integration.preview('batch-1', actor)
    expect(preview.summary).toBe('报销人：张三\n报销总金额：¥128.45\n\n分类明细：\n差旅费：¥123.45，共 1 张发票\n交通费：¥5.00，共 1 张发票')
    const expected = { ...preview, reimbursementPurpose: '用于客户项目现场沟通产生的差旅费用' }
    const first = await integration.submit('batch-1', actor, expected)
    const second = await integration.submit('batch-1', actor, expected)
    expect(first).toMatchObject({ instanceCode: 'instance-1', duplicate: false })
    expect(second).toMatchObject({ instanceCode: 'instance-1', duplicate: true })
    expect(api.createInstance).toHaveBeenCalledTimes(1)
    expect(api.createInstance.mock.calls[0]?.[1].userId).toBe('feishu-user-1')
    expect(api.createInstance.mock.calls[0]?.[1].form).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'reason', type: 'textarea', value: `报销用途：用于客户项目现场沟通产生的差旅费用\n\n${preview.summary}` }),
      expect.objectContaining({ id: 'account', value: 'bank-option-1' }),
      expect.objectContaining({ id: 'attachments', value: ['报销明细.xlsx-code', '报销附件.pdf-code'] }),
    ]))
    expect(api.createInstance.mock.calls[0]?.[1].form).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'details', value: expect.arrayContaining([
        expect.arrayContaining([expect.objectContaining({ id: 'content', value: '差旅费' })]),
        expect.arrayContaining([expect.objectContaining({ id: 'content', value: '交通费' })]),
      ]) }),
    ]))
    integration.close()
  })

  it('resubmits an editable returned batch on the original Feishu task without creating another instance', async () => {
    const { api, integration, repository } = await fixture()
    integration.saveConnection(config(), admin)
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)
    const { revisionDetail } = seedDraftRevision(integration, repository)
    revisionDetail.items[0] = { ...revisionDetail.items[0]!, classification_category: '交通费', amount_cents: 7777 }
    api.getApprovalInstance.mockResolvedValue(returnedApproval())

    const preview = await integration.preview('batch-1', actor)
    const result = await integration.submit('batch-1', actor, { ...preview, reimbursementPurpose: '修正后的客户拜访费用' })

    expect(result).toMatchObject({ instanceCode: 'instance-returned', status: 'submitted', duplicate: false })
    expect(api.createInstance).not.toHaveBeenCalled()
    expect(api.resubmitTask).toHaveBeenCalledTimes(1)
    expect(api.resubmitTask).toHaveBeenCalledWith(expect.objectContaining({ id: 'primary' }), expect.objectContaining({
      approvalCode: 'approval-1', instanceCode: 'instance-returned', userId: 'feishu-user-1', taskId: 'returned-task-1',
    }))
    const form = api.resubmitTask.mock.calls[0]![1].form as Array<{ id: string; value: unknown }>
    expect(form).toContainEqual(expect.objectContaining({ id: 'reason', value: expect.stringContaining('修正后的客户拜访费用') }))
    expect(form.find((field) => field.id === 'details')?.value).toEqual([
      expect.arrayContaining([
        expect.objectContaining({ id: 'type', value: 'transport-option' }),
        expect.objectContaining({ id: 'amount', value: 82.77 }),
      ]),
    ])
    expect(repository.recordBatchFeishuResubmission).toHaveBeenCalledWith(
      'batch-1', actor.authUserId, 'source-submission-1', 'instance-returned', 'returned-task-1', actor, 'primary',
    )
    integration.close()
  })

  it('requires the original owner and one pending applicant start task before reusing a revision', async () => {
    const { api, integration, repository } = await fixture()
    integration.saveConnection(config(), admin)
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)
    seedDraftRevision(integration, repository)

    api.getApprovalInstance.mockResolvedValue(returnedApproval())
    await expect(integration.createRevision('source-submission-1', actor)).resolves.toEqual({ batchId: 'batch-1' })
    await expect(integration.createRevision('source-submission-1', { ...actor, authUserId: 'other-user' })).rejects.toThrow('未找到本人可修改')

    api.getApprovalInstance.mockResolvedValue({
      ...returnedApproval(),
      task_list: [
        { id: 'returned-task-1', status: 'PENDING', user_id: 'feishu-user-1', node_name: '发起人' },
        { id: 'returned-task-2', status: 'PENDING', user_id: 'feishu-user-1', node_name: '发起人' },
      ],
    })
    await expect(integration.createRevision('source-submission-1', actor)).rejects.toThrow('没有退回到本人发起节点')

    api.getApprovalInstance.mockResolvedValue({ ...returnedApproval(), status: 'REJECTED' })
    await expect(integration.createRevision('source-submission-1', actor)).rejects.toThrow('没有退回到本人发起节点')
    integration.close()
  })

  it('marks a directory-setup failure as retryable and preserves the original files for the next revision attempt', async () => {
    const mockFixture = await fixture()
    mockFixture.integration.close()
    const directory = mkdtempSync(join(tmpdir(), 'expenses-feishu-revision-directory-failure-'))
    directories.push(directory)
    const storageDir = join(directory, 'uploads')
    const sourceDirectory = join(storageDir, 'source')
    await mkdir(sourceDirectory, { recursive: true })
    const sourceDocument = await PDFDocument.create(); sourceDocument.addPage([100, 100])
    const sourceBytes = await sourceDocument.save()
    const sourcePath = join(sourceDirectory, 'invoice.pdf')
    await writeFile(sourcePath, sourceBytes)
    const sqlitePath = join(directory, 'expenses.sqlite')
    const actualRepository = createRepository({ sqlitePath })
    vi.spyOn(actualRepository, 'effectiveRules').mockReturnValue({ categories: [{ name: '差旅费' }, { name: '交通费' }] } as never)
    const sourceBatch = actualRepository.createBatch('原始已提交报销', actor)
    actualRepository.addBatchItems(sourceBatch.id, actor.authUserId, [{
      id: 'source-item-1', kind: 'invoice', originalFilename: 'invoice.pdf', storedPath: sourcePath,
      storedSizeBytes: sourceBytes.length, mediaType: 'application/pdf', recognitionMethod: 'pdf_text', contentSha256: 'source-hash', invoiceIdentity: null,
      extractedText: '价税合计 ¥12.34', extractedTextExcerpt: '价税合计 ¥12.34', classificationCategory: '差旅费', classificationStatus: 'confirmed',
      amountCents: 1234, amountVerificationStatus: 'manual', reimbursementPerson: actor.displayName,
    }], actor)
    actualRepository.beginBatchExport(sourceBatch.id, actor.authUserId)
    actualRepository.recordBatchFeishuSubmission(sourceBatch.id, actor.authUserId, 'instance-returned', actor)
    const api = mockFixture.api
    api.getApprovalInstance.mockResolvedValue(returnedApproval())
    const actualIntegration = new ExpensesFeishuIntegration(sqlitePath, actualRepository, 'test-encryption-key', api, {
      now: () => new Date('2026-09-02T08:00:00+08:00'), pdfFontPath: resolve('server/assets/NotoSansCJKsc-Regular.otf'), storageDir,
    })
    actualIntegration.saveConnection(config(), admin)
    await actualIntegration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)
    ;(actualIntegration as unknown as { db: DatabaseSync }).db.prepare(`insert into expenses_feishu_submissions(
      id,batch_id,batch_updated_at,owner_auth_user_id,actor_username,actor_display_name,batch_title,total_amount_cents,invoice_count,
      connection_id,connection_revision,connection_name,feishu_user_id,uuid,status,instance_code,audit_status,error_message,created_at,updated_at
    ) values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      'source-submission-directory-failure', sourceBatch.id, sourceBatch.updated_at, actor.authUserId, actor.username, actor.displayName,
      sourceBatch.title, 1234, 1, 'primary', 1, '总部飞书', 'feishu-user-1', 'source-directory-failure-uuid', 'submitted',
      'instance-returned', 'complete', '', '2026-09-02T00:00:00.000Z', '2026-09-02T00:00:00.000Z',
    )
    vi.spyOn(actualIntegration as unknown as { revisionDirectory(batchId: string): Promise<unknown> }, 'revisionDirectory')
      .mockRejectedValueOnce(new Error('injected revision directory failure'))

    await expect(actualIntegration.createRevision('source-submission-directory-failure', actor)).rejects.toThrow('injected revision directory failure')
    const db = (actualIntegration as unknown as { db: DatabaseSync }).db
    const failedRevision = db.prepare('select batch_id,status from expenses_feishu_revisions where source_submission_id=?').get('source-submission-directory-failure') as { batch_id: string; status: string }
    expect(failedRevision.status).toBe('failed')
    expect(actualRepository.getBatch(failedRevision.batch_id, actor.authUserId)).toBeUndefined()
    expect(readFileSync(sourcePath)).toEqual(Buffer.from(sourceBytes))

    const retry = await actualIntegration.createRevision('source-submission-directory-failure', actor)
    expect(retry.batchId).not.toBe(failedRevision.batch_id)
    expect(actualRepository.getBatch(retry.batchId, actor.authUserId)?.status).toBe('draft')
    expect(readFileSync(sourcePath)).toEqual(Buffer.from(sourceBytes))
    actualIntegration.close()
    actualRepository.close()
  })

  it('keeps copied files when finalization committed the draft before its lookup failed', async () => {
    const storageDir = join(mkdtempSync(join(tmpdir(), 'expenses-feishu-revision-finalize-failure-')), 'uploads')
    directories.push(resolve(storageDir, '..'))
    const { api, directory, integration, repository, sourcePath } = await fixture(undefined, { storageDir })
    const sourceBytes = readFileSync(sourcePath)
    await mkdir(storageDir, { recursive: true })
    const safeSourcePath = join(storageDir, 'source.pdf')
    await writeFile(safeSourcePath, sourceBytes)
    integration.saveConnection(config(), admin)
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)
    const db = (integration as unknown as { db: DatabaseSync }).db
    db.prepare(`insert into expenses_feishu_submissions(
      id,batch_id,batch_updated_at,owner_auth_user_id,actor_username,actor_display_name,batch_title,total_amount_cents,invoice_count,
      connection_id,connection_revision,connection_name,feishu_user_id,uuid,status,instance_code,audit_status,error_message,created_at,updated_at
    ) values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      'source-submission-finalize-failure', 'source-batch-finalize-failure', '2026-09-02T00:00:00.000Z', actor.authUserId, actor.username, actor.displayName,
      '原始报销', 1234, 1, 'primary', 1, '总部飞书', 'feishu-user-1', 'source-finalize-failure-uuid', 'submitted',
      'instance-returned', 'complete', '', '2026-09-02T00:00:00.000Z', '2026-09-02T00:00:00.000Z',
    )
    const revisionRepository = repository as unknown as {
      prepareBatchRevision: ReturnType<typeof vi.fn>
      finalizeBatchRevision: ReturnType<typeof vi.fn>
    }
    let copiedPath = ''
    let finalizedBatchId = ''
    vi.mocked(repository.getBatch).mockImplementation((batchId, ownerAuthUserId) => batchId === finalizedBatchId && ownerAuthUserId === actor.authUserId
      ? {
          id: batchId, owner_auth_user_id: actor.authUserId, title: '修订稿', status: 'draft',
          pdf_corner_config: { top_left: 'sequence', top_right: 'filename', bottom_left: 'category', bottom_right: 'amount' },
          created_at: '2026-09-02T00:00:00.000Z', updated_at: '2026-09-02T00:00:01.000Z',
        }
      : undefined)
    revisionRepository.prepareBatchRevision = vi.fn((_sourceBatchId: string, batchId: string, destinationDirectory: string) => {
      copiedPath = join(destinationDirectory, 'copied-invoice.pdf')
      return { batchId, copies: [{ sourcePath: safeSourcePath, destinationPath: copiedPath }] }
    })
    revisionRepository.finalizeBatchRevision = vi.fn((batchId: string) => {
      finalizedBatchId = batchId
      throw new Error('injected finalization lookup failure')
    })
    api.getApprovalInstance.mockResolvedValue(returnedApproval())

    await expect(integration.createRevision('source-submission-finalize-failure', actor)).rejects.toThrow('injected finalization lookup failure')
    const failedRevision = db.prepare('select batch_id,status from expenses_feishu_revisions where source_submission_id=?').get('source-submission-finalize-failure') as { batch_id: string; status: string }
    expect(failedRevision.status).toBe('failed')
    expect(readFileSync(copiedPath)).toEqual(sourceBytes)

    await expect(integration.createRevision('source-submission-finalize-failure', actor)).resolves.toEqual({ batchId: failedRevision.batch_id })
    expect(readFileSync(copiedPath)).toEqual(sourceBytes)
    expect(directory).toBeTruthy()
    integration.close()
  })

  it('retries a restart-interrupted revision with a new directory without deleting the stale directory', async () => {
    const mockFixture = await fixture()
    mockFixture.integration.close()
    const directory = mkdtempSync(join(tmpdir(), 'expenses-feishu-revision-restart-copying-'))
    directories.push(directory)
    const storageDir = join(directory, 'uploads')
    const sourceDirectory = join(storageDir, 'source')
    await mkdir(sourceDirectory, { recursive: true })
    const sourceDocument = await PDFDocument.create(); sourceDocument.addPage([100, 100])
    const sourceBytes = await sourceDocument.save()
    const sourcePath = join(sourceDirectory, 'invoice.pdf')
    await writeFile(sourcePath, sourceBytes)
    const sqlitePath = join(directory, 'expenses.sqlite')
    const actualRepository = createRepository({ sqlitePath })
    vi.spyOn(actualRepository, 'effectiveRules').mockReturnValue({ categories: [{ name: '差旅费' }, { name: '交通费' }] } as never)
    const sourceBatch = actualRepository.createBatch('原始已提交报销', actor)
    actualRepository.addBatchItems(sourceBatch.id, actor.authUserId, [{
      id: 'source-item-restart', kind: 'invoice', originalFilename: 'invoice.pdf', storedPath: sourcePath,
      storedSizeBytes: sourceBytes.length, mediaType: 'application/pdf', recognitionMethod: 'pdf_text', contentSha256: 'source-restart-hash', invoiceIdentity: null,
      extractedText: '价税合计 ¥12.34', extractedTextExcerpt: '价税合计 ¥12.34', classificationCategory: '差旅费', classificationStatus: 'confirmed',
      amountCents: 1234, amountVerificationStatus: 'manual', reimbursementPerson: actor.displayName,
    }], actor)
    actualRepository.beginBatchExport(sourceBatch.id, actor.authUserId)
    actualRepository.recordBatchFeishuSubmission(sourceBatch.id, actor.authUserId, 'instance-returned', actor)
    const api = mockFixture.api
    api.getApprovalInstance.mockResolvedValue(returnedApproval())
    let actualIntegration = new ExpensesFeishuIntegration(sqlitePath, actualRepository, 'test-encryption-key', api, {
      now: () => new Date('2026-09-02T08:00:00+08:00'), pdfFontPath: resolve('server/assets/NotoSansCJKsc-Regular.otf'), storageDir,
    })
    actualIntegration.saveConnection(config(), admin)
    await actualIntegration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)
    const db = (actualIntegration as unknown as { db: DatabaseSync }).db
    db.prepare(`insert into expenses_feishu_submissions(
      id,batch_id,batch_updated_at,owner_auth_user_id,actor_username,actor_display_name,batch_title,total_amount_cents,invoice_count,
      connection_id,connection_revision,connection_name,feishu_user_id,uuid,status,instance_code,audit_status,error_message,created_at,updated_at
    ) values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      'source-submission-restart-copying', sourceBatch.id, sourceBatch.updated_at, actor.authUserId, actor.username, actor.displayName,
      sourceBatch.title, 1234, 1, 'primary', 1, '总部飞书', 'feishu-user-1', 'source-restart-copying-uuid', 'submitted',
      'instance-returned', 'complete', '', '2026-09-02T00:00:00.000Z', '2026-09-02T00:00:00.000Z',
    )
    const staleBatchId = 'stale-revision-batch'
    const staleDirectory = join(storageDir, staleBatchId)
    await mkdir(staleDirectory, { recursive: true })
    await writeFile(join(staleDirectory, 'unmanaged-marker.txt'), 'preserve until an explicit cleanup flow owns it')
    actualRepository.prepareBatchRevision(sourceBatch.id, staleBatchId, staleDirectory, {
      sourceSubmissionId: 'source-submission-restart-copying', connectionId: 'primary', serialNumber: '202609020007', returnReason: '请修正费用信息',
    }, actor)
    db.prepare(`insert into expenses_feishu_revisions(
      id,source_submission_id,source_batch_id,batch_id,owner_auth_user_id,connection_id,approval_code,instance_code,task_id,
      feishu_user_id,serial_number,return_reason,batch_updated_at,form_sha256,batch_title,total_amount_cents,invoice_count,submitted_at,
      status,error_message,created_at,updated_at
    ) values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      'restart-copying-revision', 'source-submission-restart-copying', sourceBatch.id, staleBatchId, actor.authUserId, 'primary', 'approval-1',
      'instance-returned', 'returned-task-1', 'feishu-user-1', '202609020007', '请修正费用信息', '', '', '', 0, 0, '',
      'copying', '', '2026-09-02T01:00:00.000Z', '2026-09-02T01:00:00.000Z',
    )
    actualIntegration.close()

    actualIntegration = new ExpensesFeishuIntegration(sqlitePath, actualRepository, 'test-encryption-key', api, {
      now: () => new Date('2026-09-02T08:01:00+08:00'), pdfFontPath: resolve('server/assets/NotoSansCJKsc-Regular.otf'), storageDir,
    })
    expect((actualIntegration as unknown as { db: DatabaseSync }).db.prepare('select status from expenses_feishu_revisions where id=?').get('restart-copying-revision')).toEqual({ status: 'failed' })
    expect(actualRepository.getBatch(staleBatchId, actor.authUserId)?.status).toBe('copying')

    const retry = await actualIntegration.createRevision('source-submission-restart-copying', actor)
    expect(retry.batchId).not.toBe(staleBatchId)
    expect(actualRepository.getBatch(retry.batchId, actor.authUserId)?.status).toBe('draft')
    expect(actualRepository.getBatch(staleBatchId, actor.authUserId)).toBeUndefined()
    expect(existsSync(join(staleDirectory, 'unmanaged-marker.txt'))).toBe(true)
    expect(readFileSync(sourcePath)).toEqual(Buffer.from(sourceBytes))
    actualIntegration.close()
    actualRepository.close()
  })

  it('locks an ambiguous resubmit and reconciles it only when the remote form is exactly the sent revision', async () => {
    const { api, integration, repository } = await fixture()
    integration.saveConnection(config(), admin)
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)
    const { db } = seedDraftRevision(integration, repository)
    api.getApprovalInstance.mockResolvedValue(returnedApproval())
    api.resubmitTask.mockRejectedValueOnce(new TypeError('socket disconnected after request write'))
    const preview = await integration.preview('batch-1', actor)

    await expect(integration.submit('batch-1', actor, preview)).rejects.toThrow('socket disconnected')
    expect(repository.markBatchResubmissionUnknown).toHaveBeenCalledWith('batch-1', actor.authUserId, actor)
    expect(db.prepare('select status from expenses_feishu_revisions where id=?').get('revision-1')).toEqual({ status: 'unknown' })
    const sentForm = api.resubmitTask.mock.calls[0]![1].form

    api.getApprovalInstance.mockResolvedValue({
      ...returnedApproval(JSON.stringify([{ id: 'reason', type: 'textarea', value: '另一份表单' }])),
      task_list: [{ id: 'next-approver-task', status: 'PENDING', user_id: 'approver-1', node_name: '部门审批' }],
    })
    await expect(integration.submit('batch-1', actor, preview)).rejects.toThrow('飞书当前表单与本次修改稿不一致')
    expect(api.resubmitTask).toHaveBeenCalledTimes(1)
    expect(db.prepare('select status from expenses_feishu_revisions where id=?').get('revision-1')).toEqual({ status: 'unknown' })

    api.getApprovalInstance.mockResolvedValue({
      ...returnedApproval(JSON.stringify(sentForm)),
      task_list: [{ id: 'next-approver-task', status: 'PENDING', user_id: 'approver-1', node_name: '部门审批' }],
    })
    api.getApprovalDefinition.mockRejectedValue(new Error('definition unavailable'))
    await expect(integration.reconcileSubmission('batch-1', actor)).resolves.toMatchObject({ instanceCode: 'instance-returned', duplicate: true })
    expect(api.resubmitTask).toHaveBeenCalledTimes(1)
    expect(db.prepare('select status from expenses_feishu_revisions where id=?').get('revision-1')).toEqual({ status: 'submitted' })
    integration.close()
  })

  it('releases a returned revision for retry only after a structured Feishu rejection', async () => {
    const { api, integration, repository } = await fixture()
    integration.saveConnection(config(), admin)
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)
    const { db } = seedDraftRevision(integration, repository)
    api.getApprovalInstance.mockResolvedValue(returnedApproval())
    api.resubmitTask.mockRejectedValueOnce(new HttpError(409, '飞书拒绝：审批任务状态不允许重新提交'))
    const preview = await integration.preview('batch-1', actor)

    await expect(integration.submit('batch-1', actor, preview)).rejects.toThrow('审批任务状态不允许')
    expect(repository.releaseBatchExport).toHaveBeenCalledWith('batch-1', actor.authUserId)
    expect(repository.markBatchResubmissionUnknown).not.toHaveBeenCalled()
    expect(db.prepare('select status from expenses_feishu_revisions where id=?').get('revision-1')).toEqual({ status: 'failed' })

    await expect(integration.submit('batch-1', actor, preview)).resolves.toMatchObject({ status: 'submitted' })
    expect(api.resubmitTask).toHaveBeenCalledTimes(2)
    integration.close()
  })

  it('keeps a remotely accepted revision immutable across restart and completes its local archive recovery', async () => {
    const mockFixture = await fixture()
    mockFixture.integration.close()
    const directory = mkdtempSync(join(tmpdir(), 'expenses-feishu-revision-restart-'))
    directories.push(directory)
    const storageDir = join(directory, 'uploads')
    const sourceDirectory = join(storageDir, 'source')
    await mkdir(sourceDirectory, { recursive: true })
    const sourceDocument = await PDFDocument.create(); sourceDocument.addPage([100, 100])
    const sourcePath = join(sourceDirectory, 'invoice.pdf')
    await writeFile(sourcePath, await sourceDocument.save())
    const sqlitePath = join(directory, 'expenses.sqlite')
    let actualRepository = createRepository({ sqlitePath })
    vi.spyOn(actualRepository, 'effectiveRules').mockReturnValue({ categories: [{ name: '差旅费' }, { name: '交通费' }] } as never)
    const sourceBatch = actualRepository.createBatch('原始已提交报销', actor)
    actualRepository.addBatchItems(sourceBatch.id, actor.authUserId, [{
      id: 'source-item-1', kind: 'invoice', originalFilename: 'invoice.pdf', storedPath: sourcePath,
      storedSizeBytes: 100, mediaType: 'application/pdf', recognitionMethod: 'pdf_text', contentSha256: 'source-hash', invoiceIdentity: null,
      extractedText: '价税合计 ¥12.34', extractedTextExcerpt: '价税合计 ¥12.34', classificationCategory: '差旅费', classificationStatus: 'confirmed',
      amountCents: 1234, amountVerificationStatus: 'manual', reimbursementPerson: actor.displayName,
    }], actor)
    actualRepository.beginBatchExport(sourceBatch.id, actor.authUserId)
    actualRepository.recordBatchFeishuSubmission(sourceBatch.id, actor.authUserId, 'instance-returned', actor)
    const api = mockFixture.api
    api.getApprovalInstance.mockResolvedValue(returnedApproval())
    let actualIntegration = new ExpensesFeishuIntegration(sqlitePath, actualRepository, 'test-encryption-key', api, {
      now: () => new Date('2026-09-02T08:00:00+08:00'), pdfFontPath: resolve('server/assets/NotoSansCJKsc-Regular.otf'), storageDir,
    })
    actualIntegration.saveConnection(config(), admin)
    await actualIntegration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)
    ;(actualIntegration as unknown as { db: DatabaseSync }).db.prepare(`insert into expenses_feishu_submissions(
      id,batch_id,batch_updated_at,owner_auth_user_id,actor_username,actor_display_name,batch_title,total_amount_cents,invoice_count,
      connection_id,connection_revision,connection_name,feishu_user_id,uuid,status,instance_code,audit_status,error_message,created_at,updated_at
    ) values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
      'source-submission-restart', sourceBatch.id, sourceBatch.updated_at, actor.authUserId, actor.username, actor.displayName,
      sourceBatch.title, 1234, 1, 'primary', 1, '总部飞书', 'feishu-user-1', 'source-restart-uuid', 'submitted',
      'instance-returned', 'complete', '', '2026-09-02T00:00:00.000Z', '2026-09-02T00:00:00.000Z',
    )
    const { batchId: revisionBatchId } = await actualIntegration.createRevision('source-submission-restart', actor)
    const preview = await actualIntegration.preview(revisionBatchId, actor)
    vi.spyOn(actualRepository, 'recordBatchFeishuResubmission').mockImplementationOnce(() => { throw new Error('simulated sqlite busy after remote acceptance') })

    await expect(actualIntegration.submit(revisionBatchId, actor, preview)).resolves.toMatchObject({
      instanceCode: 'instance-returned', status: 'submitted', localAuditPending: true,
    })
    expect(actualRepository.getBatch(revisionBatchId, actor.authUserId)?.status).toBe('exporting')
    actualIntegration.close()
    actualRepository.close()

    actualRepository = createRepository({ sqlitePath })
    expect(actualRepository.getBatch(revisionBatchId, actor.authUserId)?.status).toBe('exporting')
    expect(() => actualRepository.updateBatchItem(revisionBatchId, 'source-item-1', { amount: 99 }, actor)).toThrow('正在导出')
    expect(() => actualRepository.beginBatchDeletion(revisionBatchId, actor)).toThrow('正在处理或等待重提确认')

    actualIntegration = new ExpensesFeishuIntegration(sqlitePath, actualRepository, 'test-encryption-key', api, {
      now: () => new Date('2026-09-02T08:01:00+08:00'), pdfFontPath: resolve('server/assets/NotoSansCJKsc-Regular.otf'), storageDir,
    })
    expect(actualRepository.getBatch(revisionBatchId, actor.authUserId)?.status).toBe('submitted')
    expect(() => actualRepository.updateBatchItem(revisionBatchId, 'missing', { amount: 99 }, actor)).toThrow('审批已提交')
    expect(() => actualRepository.beginBatchDeletion(revisionBatchId, actor)).toThrow('必须保留原始批次')
    actualIntegration.close()
    actualRepository.close()
  })

  it('uploads a size-optimized PDF when the reimbursement contains a large scanned image', async () => {
    const { api, integration, repository } = await fixture()
    integration.saveConnection(config(), admin)
    ;(integration as unknown as { db: { prepare(sql: string): { run(...args: unknown[]): void } } }).db.prepare('insert into expenses_feishu_identity_links(connection_id,auth_user_id,feishu_user_id,feishu_user_name,account_option_id,updated_at) values(?,?,?,?,?,?)').run('primary', actor.authUserId, 'feishu-user-1', '张三', 'bank-option-1', '2026-07-19')
    const width = 2800
    const height = 3600
    const pixels = Buffer.alloc(width * height * 3)
    for (let offset = 0; offset < pixels.length; offset += 3) {
      const pixel = offset / 3
      const x = pixel % width
      const y = Math.floor(pixel / width)
      pixels[offset] = (x * 17 + y * 13) % 256
      pixels[offset + 1] = (x * 7 + y * 29) % 256
      pixels[offset + 2] = (x * 31 + y * 5) % 256
    }
    const sourcePath = join(directories.at(-1)!, 'large-scan.jpg')
    await writeFile(sourcePath, await sharp(pixels, { raw: { width, height, channels: 3 } }).jpeg({ quality: 96 }).toBuffer())
    const baseDetail = repository.getBatchExportDetail('batch-1', actor.authUserId)!
    const detail = { ...baseDetail, items: [{ ...baseDetail.items[0]!, original_filename: '高清扫描发票.jpg', stored_path: sourcePath, media_type: 'image/jpeg' as const }] }
    vi.mocked(repository.getBatchExportDetail).mockReturnValue(detail)
    vi.mocked(repository.beginBatchExport).mockReturnValue(detail)

    const preview = await integration.preview('batch-1', actor)
    await integration.submit('batch-1', actor, preview)
    const pdfUpload = api.uploadFile.mock.calls.find(([, name]) => name === '报销附件.pdf')

    expect(pdfUpload?.[2].byteLength).toBeLessThan(18 * 1024 * 1024)
    integration.close()
  })

  it('rejects a concurrent second submission while the first request owns the batch snapshot', async () => {
    const { api, integration } = await fixture()
    integration.saveConnection(config(), admin)
    ;(integration as unknown as { db: { prepare(sql: string): { run(...args: unknown[]): void } } }).db.prepare('insert into expenses_feishu_identity_links(connection_id,auth_user_id,feishu_user_id,feishu_user_name,account_option_id,updated_at) values(?,?,?,?,?,?)').run('primary', actor.authUserId, 'feishu-user-1', '张三', 'bank-option-1', '2026-07-19')
    let finish!: (value: string) => void
    api.createInstance.mockImplementationOnce(() => new Promise<string>((resolve) => { finish = resolve }))
    const preview = await integration.preview('batch-1', actor)
    const first = integration.submit('batch-1', actor, preview)
    await vi.waitFor(() => expect(api.createInstance).toHaveBeenCalledTimes(1))
    await expect(integration.submit('batch-1', actor, preview)).rejects.toThrow('核对回执')
    finish('instance-1')
    await expect(first).resolves.toMatchObject({ instanceCode: 'instance-1' })
    integration.close()
  })

  it('keeps the Feishu success receipt even when releasing the local batch lock fails', async () => {
    const { integration, repository } = await fixture()
    integration.saveConnection(config(), admin)
    ;(integration as unknown as { db: { prepare(sql: string): { run(...args: unknown[]): void } } }).db.prepare('insert into expenses_feishu_identity_links(connection_id,auth_user_id,feishu_user_id,feishu_user_name,account_option_id,updated_at) values(?,?,?,?,?,?)').run('primary', actor.authUserId, 'feishu-user-1', '张三', 'bank-option-1', '2026-07-19')
    vi.mocked(repository.releaseBatchExport).mockImplementationOnce(() => { throw new Error('sqlite busy') })
    const preview = await integration.preview('batch-1', actor)
    await expect(integration.submit('batch-1', actor, preview)).resolves.toMatchObject({ instanceCode: 'instance-1', status: 'submitted' })
    await expect(integration.submit('batch-1', actor, preview)).resolves.toMatchObject({ instanceCode: 'instance-1', duplicate: true })
    expect(repository.releaseBatchExport).toHaveBeenCalledTimes(2)
    integration.close()
  })

  it('persists a retryable audit-pending receipt instead of releasing the batch when local audit fails', async () => {
    const { integration, repository } = await fixture()
    integration.saveConnection(config(), admin)
    ;(integration as unknown as { db: { prepare(sql: string): { run(...args: unknown[]): void } } }).db.prepare('insert into expenses_feishu_identity_links(connection_id,auth_user_id,feishu_user_id,feishu_user_name,account_option_id,updated_at) values(?,?,?,?,?,?)').run('primary', actor.authUserId, 'feishu-user-1', '张三', 'bank-option-1', '2026-07-19')
    vi.mocked(repository.recordBatchFeishuSubmission).mockImplementationOnce(() => { throw new Error('sqlite busy') })
    const preview = await integration.preview('batch-1', actor)
    await expect(integration.submit('batch-1', actor, preview)).resolves.toMatchObject({ instanceCode: 'instance-1', localAuditPending: true })
    expect(repository.markBatchSubmitted).toHaveBeenCalledWith('batch-1', actor.authUserId)
    expect(repository.releaseBatchExport).not.toHaveBeenCalled()
    await expect(integration.submit('batch-1', actor, preview)).resolves.toMatchObject({ duplicate: true, localAuditPending: false })
    expect(repository.recordBatchFeishuSubmission).toHaveBeenCalledTimes(2)
    expect(repository.releaseBatchExport).toHaveBeenCalledTimes(1)
    integration.close()
  })

  it('rejects a confirmation created before the Feishu mapping changes', async () => {
    const { api, integration } = await fixture()
    integration.saveConnection(config(), admin)
    ;(integration as unknown as { db: { prepare(sql: string): { run(...args: unknown[]): void } } }).db.prepare('insert into expenses_feishu_identity_links(connection_id,auth_user_id,feishu_user_id,feishu_user_name,account_option_id,updated_at) values(?,?,?,?,?,?)').run('primary', actor.authUserId, 'feishu-user-1', '张三', 'bank-option-1', '2026-07-19')
    const preview = await integration.preview('batch-1', actor)
    integration.saveConnection({ ...config(), name: '费用报销（新配置）' }, admin)
    await expect(integration.submit('batch-1', actor, preview)).rejects.toThrow('飞书审批配置已变化')
    expect(api.uploadFile).not.toHaveBeenCalled()
    expect(api.createInstance).not.toHaveBeenCalled()
    integration.close()
  })

  it('rejects a confirmation after the administrator changes the approval identity', async () => {
    const { api, integration } = await fixture()
    integration.saveConnection(config(), admin)
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-1', feishuUserName: '张三', accountOptionId: 'bank-option-1' }, admin)
    const preview = await integration.preview('batch-1', actor)
    await integration.upsertIdentityLink({ authUserId: actor.authUserId, feishuUserId: 'feishu-user-2', feishuUserName: '李四', accountOptionId: 'bank-option-1' }, admin)

    await expect(integration.submit('batch-1', actor, preview)).rejects.toThrow('飞书审批身份或收款账户已变化')
    expect(api.createInstance).not.toHaveBeenCalled()
    integration.close()
  })
})

describe('Feishu API client', () => {
  it.each([99999999, '0', undefined, 60012])('keeps unproven create response code %s ambiguous after an empty receipt lookup', async (code) => {
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const target = String(url)
      if (target.includes('tenant_access_token')) return new Response(JSON.stringify({ code: 0, tenant_access_token: 'token', expire: 3600 }))
      if (target.includes('/instances/query')) return new Response(JSON.stringify({ code: 0, data: { instance_list: [] } }))
      return new Response(JSON.stringify({ code, msg: 'internal error', data: { instance_code: 'untrusted' } }))
    })
    const connection = { id: 'primary', ...config(), appSecret: 'secret', hasAppSecret: true, revision: 1, updatedAt: 'now' } satisfies FeishuConnection
    await expect(createExpensesFeishuApi(fetchMock).createInstance(connection, { userId: 'u1', uuid: 'original-uuid', form: [] })).rejects.toMatchObject({ status: 504 })
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('/instances?'))).toHaveLength(1)
  })

  it('recognizes tenant-token failure as definitely before the create boundary', async () => {
    const fetchMock = vi.fn(async () => { throw new Error('credential endpoint unavailable') })
    const connection = { id: 'primary', ...config(), appSecret: 'secret', hasAppSecret: true, revision: 1, updatedAt: 'now' } satisfies FeishuConnection
    await expect(createExpensesFeishuApi(fetchMock).createInstance(connection, { userId: 'u1', uuid: 'original-uuid', form: [] })).rejects.toBeInstanceOf(FeishuCreateRejected)
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it.each(['user', 'approval', 'missing'])('rejects matching UUID receipts with %s scope mismatch without creating', async (mismatch) => {
    const fetchMock = vi.fn(async (url: string | URL | Request) => {
      const target = String(url)
      if (target.includes('tenant_access_token')) return new Response(JSON.stringify({ code: 0, tenant_access_token: 'token', expire: 3600 }))
      if (target.includes('/instances/query')) return new Response(JSON.stringify({ code: 0, data: { instance_list: [{ approval: { code: 'approval-1' }, instance: { code: 'candidate', user_id: 'u1' } }] } }))
      const detail = { uuid: 'original-uuid', user_id: mismatch === 'user' ? 'foreign' : 'u1', approval_code: mismatch === 'approval' ? 'foreign' : 'approval-1' }
      return new Response(JSON.stringify({ code: 0, data: mismatch === 'missing' ? { uuid: 'original-uuid' } : detail }))
    })
    const connection = { id: 'primary', ...config(), appSecret: 'secret', hasAppSecret: true, revision: 1, updatedAt: 'now' } satisfies FeishuConnection
    await expect(createExpensesFeishuApi(fetchMock).recoverInstance(connection, { userId: 'u1', uuid: 'original-uuid' })).resolves.toBe('')
    expect(fetchMock.mock.calls.every(([url]) => !String(url).includes('/instances?'))).toBe(true)
  })

  it('queries approved instances for the current Feishu user with pagination', async () => {
    const fetchMock = vi.fn(async (...args: [url: string | URL | Request, init?: RequestInit]) => {
      const [url] = args
      const target = String(url)
      if (target.includes('tenant_access_token')) return new Response(JSON.stringify({ code: 0, tenant_access_token: 'tenant-token', expire: 3600 }), { status: 200 })
      const secondPage = target.includes('page_token=next-page')
      return new Response(JSON.stringify({ code: 0, data: { instance_list: [{ instance: { code: secondPage ? 'instance-2' : 'instance-1' } }], has_more: !secondPage, page_token: secondPage ? '' : 'next-page' } }), { status: 200 })
    })
    const api = createExpensesFeishuApi(fetchMock as typeof fetch)
    const connection = { id: 'primary', ...config(), appSecret: 'app-secret', hasAppSecret: true, revision: 1, updatedAt: 'now' } satisfies FeishuConnection

    await expect(api.queryApprovalInstances(connection, 'feishu-user-1')).resolves.toEqual([
      { instance: { code: 'instance-1' } }, { instance: { code: 'instance-2' } },
    ])
    const queries = fetchMock.mock.calls.filter(([url]) => String(url).includes('/instances/query'))
    expect(queries).toHaveLength(2)
    expect(JSON.parse(String(queries[0]?.[1]?.body))).toEqual({ user_id: 'feishu-user-1', instance_status: 'APPROVED', locale: 'zh-CN' })
  })

  it('bounds cached instance queries while retaining recently used users', async () => {
    const fetchMock = vi.fn(async (...args: [url: string | URL | Request, init?: RequestInit]) => {
      const [url] = args
      if (String(url).includes('tenant_access_token')) return new Response(JSON.stringify({ code: 0, tenant_access_token: 'tenant-token', expire: 3600 }), { status: 200 })
      return new Response(JSON.stringify({ code: 0, data: { instance_list: [], has_more: false } }), { status: 200 })
    })
    const api = createExpensesFeishuApi(fetchMock as typeof fetch)
    const connection = { id: 'primary', ...config(), appSecret: 'app-secret', hasAppSecret: true, revision: 1, updatedAt: 'now' } satisfies FeishuConnection

    for (let index = 0; index <= 100; index += 1) await api.queryApprovalInstances(connection, `feishu-user-${index}`)
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('/instances/query'))).toHaveLength(101)

    await api.queryApprovalInstances(connection, 'feishu-user-100')
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('/instances/query'))).toHaveLength(101)

    await api.queryApprovalInstances(connection, 'feishu-user-0')
    expect(fetchMock.mock.calls.filter(([url]) => String(url).includes('/instances/query'))).toHaveLength(102)
  })

  it('uses multipart approval uploads and a uuid when creating the instance', async () => {
    const fetchMock = vi.fn(async (...args: [url: string | URL | Request, init?: RequestInit]) => {
      const [url] = args
      const target = String(url)
      if (target.includes('tenant_access_token')) return new Response(JSON.stringify({ code: 0, tenant_access_token: 'tenant-token', expire: 3600 }), { status: 200 })
      if (target.includes('/file/upload')) return new Response(JSON.stringify({ code: 0, data: { code: 'file-code' } }), { status: 200 })
      return new Response(JSON.stringify({ code: 0, data: { instance_code: 'instance-code' } }), { status: 200 })
    })
    const api = createExpensesFeishuApi(fetchMock as typeof fetch)
    const connection = { id: 'primary', ...config(), appSecret: 'app-secret', hasAppSecret: true, revision: 1, updatedAt: 'now' } satisfies FeishuConnection
    expect(await api.uploadFile(connection, '报销明细.xlsx', Buffer.from('xlsx'), 'application/octet-stream')).toBe('file-code')
    await expect(api.getApprovalInstance(connection, 'manual-instance')).resolves.toMatchObject({ instance_code: 'instance-code' })
    await expect(api.subscribeApproval(connection)).resolves.toBeUndefined()
    expect(await api.createInstance(connection, { userId: 'u1', uuid: 'uuid-1', form: [] })).toBe('instance-code')
    const upload = fetchMock.mock.calls.find(([url]) => String(url).includes('/file/upload'))
    expect(upload?.[1]?.body).toBeInstanceOf(FormData)
    const create = fetchMock.mock.calls.find(([url]) => String(url).includes('/approval/v4/instances?user_id_type=user_id'))
    expect(JSON.parse(String(create?.[1]?.body))).toMatchObject({ user_id: 'u1', uuid: 'uuid-1', form: '[]' })
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/approval/v4/instances/manual-instance?user_id_type=user_id'))).toBe(true)
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/approval/v4/approvals/approval-1/subscribe'))).toBe(true)
  })

  it('serializes returned-task resubmission with the official identifiers and nested form JSON', async () => {
    const fetchMock = vi.fn(async (...args: [url: string | URL | Request, init?: RequestInit]) => {
      const [url] = args
      if (String(url).includes('tenant_access_token')) return new Response(JSON.stringify({ code: 0, tenant_access_token: 'tenant-token', expire: 3600 }), { status: 200 })
      return new Response(JSON.stringify({ code: 0, msg: 'success' }), { status: 200 })
    })
    const api = createExpensesFeishuApi(fetchMock as typeof fetch)
    const connection = { id: 'primary', ...config(), appSecret: 'app-secret', hasAppSecret: true, revision: 1, updatedAt: 'now' } satisfies FeishuConnection
    const form = [{ id: 'reason', type: 'textarea', value: '修正后的报销事由' }]

    await expect(api.resubmitTask(connection, {
      approvalCode: 'approval-1', instanceCode: 'instance-returned', userId: 'feishu-user-1', taskId: 'returned-task-1', form, comment: '已按退回意见修正',
    })).resolves.toBeUndefined()

    const call = fetchMock.mock.calls.find(([url]) => String(url).includes('/approval/v4/tasks/resubmit?user_id_type=user_id'))
    expect(call?.[1]?.method).toBe('POST')
    expect(JSON.parse(String(call?.[1]?.body))).toEqual({
      approval_code: 'approval-1', instance_code: 'instance-returned', user_id: 'feishu-user-1', task_id: 'returned-task-1',
      form: JSON.stringify(form), comment: '已按退回意见修正',
    })
  })

  it('distinguishes a structured Feishu resubmit rejection from an ambiguous gateway response', async () => {
    const connection = { id: 'primary', ...config(), appSecret: 'app-secret', hasAppSecret: true, revision: 1, updatedAt: 'now' } satisfies FeishuConnection
    const input = { approvalCode: 'approval-1', instanceCode: 'instance-returned', userId: 'feishu-user-1', taskId: 'returned-task-1', form: [] }
    const rejectedFetch = vi.fn(async (...args: [url: string | URL | Request, init?: RequestInit]) => {
      if (String(args[0]).includes('tenant_access_token')) return new Response(JSON.stringify({ code: 0, tenant_access_token: 'tenant-token', expire: 3600 }), { status: 200 })
      return new Response(JSON.stringify({ code: 1390003, msg: 'task status is invalid' }), { status: 400 })
    })
    await expect(createExpensesFeishuApi(rejectedFetch as typeof fetch).resubmitTask(connection, input))
      .rejects.toMatchObject({ status: 409, message: 'task status is invalid' })

    const ambiguousFetch = vi.fn(async (...args: [url: string | URL | Request, init?: RequestInit]) => {
      if (String(args[0]).includes('tenant_access_token')) return new Response(JSON.stringify({ code: 0, tenant_access_token: 'tenant-token', expire: 3600 }), { status: 200 })
      return new Response('upstream disconnected', { status: 502 })
    })
    await expect(createExpensesFeishuApi(ambiguousFetch as typeof fetch).resubmitTask(connection, input))
      .rejects.toMatchObject({ status: 504, message: expect.stringContaining('重新提交结果待确认') })
  })

  it('returns an actionable gateway timeout when a Feishu attachment upload times out', async () => {
    const fetchMock = vi.fn(async (...args: [url: string | URL | Request, init?: RequestInit]) => {
      const [url] = args
      if (String(url).includes('tenant_access_token')) return new Response(JSON.stringify({ code: 0, tenant_access_token: 'tenant-token', expire: 3600 }), { status: 200 })
      throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' })
    })
    const api = createExpensesFeishuApi(fetchMock as typeof fetch)
    const connection = { id: 'primary', ...config(), appSecret: 'app-secret', hasAppSecret: true, revision: 1, updatedAt: 'now' } satisfies FeishuConnection

    await expect(api.uploadFile(connection, '报销附件.pdf', Buffer.from('pdf'), 'application/pdf'))
      .rejects.toMatchObject({ status: 504, message: '飞书附件上传超时，请稍后重试' })
  })

  it('returns the same actionable timeout when the Feishu upload gateway responds with HTTP 504', async () => {
    const fetchMock = vi.fn(async (...args: [url: string | URL | Request, init?: RequestInit]) => {
      const [url] = args
      if (String(url).includes('tenant_access_token')) return new Response(JSON.stringify({ code: 0, tenant_access_token: 'tenant-token', expire: 3600 }), { status: 200 })
      return new Response('Gateway Timeout', { status: 504, headers: { 'content-type': 'text/plain' } })
    })
    const api = createExpensesFeishuApi(fetchMock as typeof fetch)
    const connection = { id: 'primary', ...config(), appSecret: 'app-secret', hasAppSecret: true, revision: 1, updatedAt: 'now' } satisfies FeishuConnection

    await expect(api.uploadFile(connection, '报销附件.pdf', Buffer.from('pdf'), 'application/pdf'))
      .rejects.toMatchObject({ status: 504, message: '飞书附件上传超时，请稍后重试' })
  })

  it('recovers an already-created approval by listing real instance codes after Feishu reports an idempotency conflict', async () => {
    const fetchMock = vi.fn(async (...args: [url: string | URL | Request, init?: RequestInit]) => {
      const [url, init] = args; const target = String(url)
      if (target.includes('tenant_access_token')) return new Response(JSON.stringify({ code: 0, tenant_access_token: 'tenant-token', expire: 3600 }), { status: 200 })
      if (target.includes('/instances/query')) return new Response(JSON.stringify({ code: 0, data: { instance_list: [{ approval: { code: 'approval-1' }, instance: { code: 'real-instance-code', start_time: '1784509200000', user_id: 'u1' } }], has_more: false } }), { status: 200 })
      if (init?.method === 'POST') return new Response(JSON.stringify({ code: 60012, msg: 'uuid conflict' }), { status: 200 })
      if (target.includes('/instances/real-instance-code?')) return new Response(JSON.stringify({ code: 0, data: { instance_code: 'real-instance-code', uuid: 'uuid-1', approval_code: 'approval-1', user_id: 'u1' } }), { status: 200 })
      return new Response(JSON.stringify({ code: 1390003, msg: 'instance code not found' }), { status: 400 })
    })
    const api = createExpensesFeishuApi(fetchMock as typeof fetch)
    const connection = { id: 'primary', ...config(), appSecret: 'app-secret', hasAppSecret: true, revision: 1, updatedAt: 'now' } satisfies FeishuConnection
    await expect(api.createInstance(connection, { userId: 'u1', uuid: 'uuid-1', createdAt: '2026-07-19T01:00:00.000Z', form: [] })).resolves.toBe('real-instance-code')
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/instances/query'))).toBe(true)
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/instances/real-instance-code?user_id_type=user_id'))).toBe(true)
    expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/instances/uuid-1?user_id_type=user_id'))).toBe(false)
  })

  it('returns an actionable gateway timeout when Feishu neither completes creation nor exposes a matching uuid', async () => {
    const fetchMock = vi.fn(async (...args: [url: string | URL | Request, init?: RequestInit]) => {
      const [url, init] = args; const target = String(url)
      if (target.includes('tenant_access_token')) return new Response(JSON.stringify({ code: 0, tenant_access_token: 'tenant-token', expire: 3600 }), { status: 200 })
      if (target.includes('/instances/query')) return new Response(JSON.stringify({ code: 0, data: { instance_list: [{ approval: { code: 'approval-1' }, instance: { code: 'stalled-instance', start_time: '1784422800000', user_id: 'u1' } }], has_more: false } }), { status: 200 })
      if (target.includes('/instances/stalled-instance?')) return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(init.signal?.reason), { once: true })
      })
      if (init?.method === 'POST') throw Object.assign(new Error('The operation was aborted due to timeout'), { name: 'TimeoutError' })
      throw new Error(`unexpected Feishu request: ${target}`)
    })
    const api = createExpensesFeishuApi(fetchMock as typeof fetch, { instanceRecoveryBudgetMs: 25 })
    const connection = { id: 'primary', ...config(), appSecret: 'app-secret', hasAppSecret: true, revision: 1, updatedAt: 'now' } satisfies FeishuConnection

    await expect(api.createInstance(connection, { userId: 'u1', uuid: 'uuid-timeout', createdAt: '2026-07-19T01:00:00.000Z', form: [] }))
      .rejects.toMatchObject({ status: 504, message: '飞书提交结果待确认，请核对回执' })
  })
})

describe('shared personal Feishu identity compatibility',()=>{
  const identity={tenantKey:'tenant-1',authUserId:actor.authUserId,userId:'shared-user',displayName:'共享用户',status:'active' as const,version:1}
  function bridge(value:typeof identity|null=identity){return{resolve:vi.fn(async()=>[{connectionId:'primary',identity:value}]),record:vi.fn(async()=>identity)}}
  it('uses an already verified identity without another OAuth or approval call',async()=>{
    const {integration,api}=await fixture()
    try{integration.saveConnection(config(),admin);await integration.synchronizeSharedIdentity(actor,'synthetic-cookie',bridge())
      expect(integration.identity(actor.authUserId)).toMatchObject({feishuUserId:'shared-user',accountOptionId:'',adminManaged:false})
      expect(integration.setupStatus(actor).ready).toBe(true)
      expect(api.exchangeOauthCode).not.toHaveBeenCalled();expect(api.createInstance).not.toHaveBeenCalled();expect(api.uploadFile).not.toHaveBeenCalled()
    }finally{integration.close()}
  })
  it('retains admin-managed account fields and blocks conflicting local identities',async()=>{
    const {integration}=await fixture()
    try{integration.saveConnection(config(),admin)
      await integration.upsertIdentityLink({authUserId:actor.authUserId,feishuUserId:'legacy-user',accountOptionId:'bank-option-1'},admin)
      await integration.synchronizeSharedIdentity(actor,'',bridge())
      expect(integration.identity(actor.authUserId)).toBeNull()
      expect(integration.selfBindingCapability(actor.authUserId,'primary')).toEqual({selfBindAllowed:false,reason:'admin_managed'})
      expect(integration.listIdentityLinks(admin)[0]).toMatchObject({feishuUserId:'legacy-user',accountOptionId:'bank-option-1',adminManaged:true})
    }finally{integration.close()}
  })
  it('rejects direct OAuth after a shared projection hides an administrator-managed binding',async()=>{
    const {integration,api,repository,directory}=await fixture()
    try{integration.saveConnection(config(),admin)
      const state=new URL(integration.authorizeUrl(actor)).searchParams.get('state')
      await integration.upsertIdentityLink({authUserId:actor.authUserId,feishuUserId:'legacy-user',accountOptionId:'bank-option-1'},admin)
      await integration.synchronizeSharedIdentity(actor,'',bridge())
      expect(integration.identity(actor.authUserId)).toBeNull()
      expect(()=>integration.authorizeUrl(actor)).toThrow('由管理员配置')
      await expect(integration.completeBinding('oauth-code',state,actor)).rejects.toThrow('由管理员配置')
      const http=request(await testServers.listen(createApp(repository,{authOverride:actor,feishuIntegration:integration,storageDir:join(directory,'uploads')})))
      const capability=await http.get('/api/identity-connections').expect(200)
      expect(capability.body.connections).toEqual([expect.objectContaining({connectionId:'primary',selfBindAllowed:false,reason:'admin_managed'})])
      await http.get('/api/feishu/oauth/authorize').query({connectionId:'primary'}).expect(409)
      await http.get('/api/feishu/oauth/callback').query({code:'oauth-code',state}).expect(409)
      expect(api.exchangeOauthCode).not.toHaveBeenCalled()
      expect(integration.listIdentityLinks(admin)[0]).toMatchObject({feishuUserId:'legacy-user',accountOptionId:'bank-option-1',adminManaged:true})
    }finally{integration.close()}
  })
  it('rechecks raw administrator ownership inside the OAuth transaction after a projection conflict',async()=>{
    const {integration,api}=await fixture()
    try{integration.saveConnection(config(),admin)
      const state=new URL(integration.authorizeUrl(actor)).searchParams.get('state')
      api.exchangeOauthCode.mockImplementationOnce(async()=>{
        await integration.upsertIdentityLink({authUserId:actor.authUserId,feishuUserId:'legacy-user',accountOptionId:'bank-option-1'},admin)
        await integration.synchronizeSharedIdentity(actor,'',bridge())
        return 'synthetic-access'
      })
      api.getUserInfo.mockResolvedValueOnce({user_id:'oauth-user',name:'OAuth 用户',tenant_key:'tenant-1'})
      await expect(integration.completeBinding('oauth-code',state,actor)).rejects.toThrow('由管理员配置')
      expect(integration.identity(actor.authUserId)).toBeNull()
      expect(integration.listIdentityLinks(admin)[0]).toMatchObject({feishuUserId:'legacy-user',accountOptionId:'bank-option-1',adminManaged:true})
    }finally{integration.close()}
  })
  it('preserves an administrator mapping if it is written while the shared proof is recording',async()=>{
    const {integration,api}=await fixture()
    try{integration.saveConnection(config(),admin)
      const state=new URL(integration.authorizeUrl(actor)).searchParams.get('state')
      api.exchangeOauthCode.mockResolvedValueOnce('synthetic-access')
      api.getUserInfo.mockResolvedValueOnce({user_id:'oauth-user',name:'OAuth 用户',tenant_key:'tenant-1'})
      let releaseRecord!:()=>void
      let recordStarted!:()=>void
      const started=new Promise<void>(resolve=>{recordStarted=resolve})
      const pending=new Promise<typeof identity>(resolve=>{releaseRecord=()=>resolve({...identity,userId:'oauth-user'})})
      const remoteBridge={resolve:vi.fn(async()=>[{connectionId:'primary',identity:{...identity,userId:'oauth-user'}}]),record:vi.fn(async()=>{recordStarted();return pending})}
      const callback=integration.completeBinding('oauth-code',state,actor,{bridge:remoteBridge,cookie:'synthetic-cookie'})
      await started
      await integration.upsertIdentityLink({authUserId:actor.authUserId,feishuUserId:'admin-user',accountOptionId:'bank-option-1'},admin)
      releaseRecord()
      await expect(callback).rejects.toThrow('由管理员配置')
      expect(remoteBridge.record).toHaveBeenCalledTimes(1)
      expect(integration.listIdentityLinks(admin)[0]).toMatchObject({feishuUserId:'admin-user',accountOptionId:'bank-option-1',adminManaged:true})
      await integration.synchronizeSharedIdentity(actor,'',remoteBridge)
      expect(integration.identity(actor.authUserId)).toBeNull()
    }finally{integration.close()}
  })
  it('does not promote an untyped old binding when no verified shared proof exists',async()=>{
    const {integration}=await fixture()
    try{integration.saveConnection(config(),admin);await integration.upsertIdentityLink({authUserId:actor.authUserId,feishuUserId:'legacy-user',accountOptionId:'bank-option-1'},admin)
      await integration.synchronizeSharedIdentity(actor,'',bridge(null))
      expect(integration.identity(actor.authUserId)?.feishuUserId).toBe('legacy-user')
    }finally{integration.close()}
  })
  it('keeps revocation blocked after restarting with shared consumption disabled',async()=>{
    const {integration,sqlitePath,repository,api}=await fixture()
    integration.saveConnection(config(),admin);await integration.synchronizeSharedIdentity(actor,'',bridge())
    await integration.synchronizeSharedIdentity(actor,'',{...bridge(),resolve:vi.fn(async()=>[{connectionId:'primary',identity:{...identity,status:'revoked' as const,version:2}}])})
    expect(integration.identity(actor.authUserId)).toBeNull();integration.close()
    const restored=new ExpensesFeishuIntegration(sqlitePath,repository,'test-encryption-key',api)
    try{expect(restored.identity(actor.authUserId)).toBeNull();expect(restored.listIdentityLinks(admin)[0].feishuUserId).toBe('shared-user')}
    finally{restored.close()}
  })
  it('rejects foreign-account proof responses without overwriting old bindings',async()=>{
    const {integration}=await fixture()
    try{integration.saveConnection(config(),admin)
      await expect(integration.synchronizeSharedIdentity(actor,'',{...bridge(),resolve:vi.fn(async()=>[{connectionId:'primary',identity:{...identity,authUserId:'foreign-account'}}])})).rejects.toThrow('不匹配')
      expect(integration.listIdentityLinks(admin)).toEqual([])
    }finally{integration.close()}
  })
})
