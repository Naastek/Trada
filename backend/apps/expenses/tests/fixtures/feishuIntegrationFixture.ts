import { mkdtempSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { PDFDocument } from 'pdf-lib'
import { vi } from 'vitest'
import type { ExpensesActor } from '../../server/auth.js'
import { ExpensesFeishuIntegration } from '../../server/feishuIntegration.js'
import type { Repository } from '../../server/repository.js'
import { createTestServerRegistry } from '../../server/testServer.js'

export function createFeishuIntegrationFixture() {
const actor: ExpensesActor = { authUserId: 'user-1', username: 'user', displayName: '张三', isPlatformAdmin: false }

const admin: ExpensesActor = { ...actor, isPlatformAdmin: true }

const directories: string[] = []

const testServers = createTestServerRegistry()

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
  const source = await PDFDocument.create(); const sourcePage = source.addPage([120, 120]); sourcePage.drawRectangle({ x: 15, y: 20, width: 90, height: 80 })
  const sourcePath = join(directory, 'invoice.pdf'); await writeFile(sourcePath, await source.save())
  const batch = { id: 'batch-1', owner_auth_user_id: actor.authUserId, title: '报销', status: 'draft', pdf_corner_config: { top_left: 'sequence', top_right: 'filename', bottom_left: 'category', bottom_right: 'amount' }, feishu_target_connection_id: 'primary', feishu_target_approval_code: 'approval-1', created_at: '2026-07-19T00:00:00.000Z', updated_at: '2026-07-19T01:00:00.000Z' }
  const items = [
    { id: 'i1', batch_id: batch.id, kind: 'invoice', original_filename: '差旅.pdf', stored_path: sourcePath, stored_size_bytes: 100, extracted_text_excerpt: '', matched_item_type_keys: [], classification_category: '差旅费', classification_status: 'confirmed', amount_cents: 12345, amount_verification_status: 'manual', information_confirmed: true, media_type: 'application/pdf', recognition_method: 'pdf_text', requires_manual_review: false, reimbursement_person: '', note: '', paired_item_id: null, sort_order: 0, upload_sequence: 1, duplicate_warning: null, created_at: batch.created_at, updated_at: batch.updated_at },
    { id: 'i2', batch_id: batch.id, kind: 'invoice', original_filename: '交通.pdf', stored_path: sourcePath, stored_size_bytes: 100, extracted_text_excerpt: '', matched_item_type_keys: [], classification_category: '交通费', classification_status: 'confirmed', amount_cents: 500, amount_verification_status: 'manual', information_confirmed: true, media_type: 'application/pdf', recognition_method: 'pdf_text', requires_manual_review: false, reimbursement_person: '', note: '', paired_item_id: null, sort_order: 1, upload_sequence: 1, duplicate_warning: null, created_at: batch.created_at, updated_at: batch.updated_at },
  ] as never[]
  const detail = { batch, items, attachments: [], exceptions: [] }
  const repository = {
    getBatch: vi.fn(() => batch), getBatchExportDetail: vi.fn(() => detail), beginBatchExport: vi.fn(() => detail), releaseBatchExport: vi.fn(), markBatchSubmitted: vi.fn(), markBatchSubmissionUnknown: vi.fn(), releaseBatchSubmissionUnknown: vi.fn(),
    setBatchFeishuTarget: vi.fn((_batchId, target: { connectionId: string; approvalCode: string }, expectedUpdatedAt: string) => {
      if (expectedUpdatedAt !== batch.updated_at) throw new Error('报销批次已变化，请刷新后重试')
      batch.feishu_target_connection_id = target.connectionId
      batch.feishu_target_approval_code = target.approvalCode
      batch.updated_at = new Date(new Date(batch.updated_at).getTime() + 1).toISOString()
      return batch
    }),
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

  return { actor, admin, directories, testServers, config, nativeAccountDefinition, textAccountDefinition, conditionalTextAccountDefinition, choiceAccountDefinition, connectDefinition, mixedExpenseConnectDefinition, guanghuiDefinition, activityInstance, travelInstance, tripGroupTravelInstance, approvalEvent, fixture, returnedApproval, seedDraftRevision }
}
