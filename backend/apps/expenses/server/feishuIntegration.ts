import { createCipheriv, createDecipheriv, createHash, createHmac, randomBytes, randomUUID, timingSafeEqual } from 'node:crypto'
import { constants as fsConstants } from 'node:fs'
import { copyFile, lstat, mkdir, readFile, realpath, rm } from 'node:fs/promises'
import { isAbsolute, relative, resolve } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { IdentityBridge, IdentityConnection } from '@trada/feishu-identity'

import type { ExpensesActor } from './auth.js'
import { assertBatchInformationConfirmed, assertNoDuplicateInvoices, assertNoOpenBatchExceptions, buildExpenseWorkbook, buildFeishuExpensePdf, exportRows, reimbursementDate } from './createApp.js'
import { HttpError } from './httpError.js'
import type { BatchItemForExport, PdfExportSettings, Repository } from './repository.js'

const MAX_ATTACHMENT_BYTES = 50 * 1024 * 1024
const MAX_INSTANCE_QUERY_CACHE_ENTRIES = 100
const FEISHU_INSTANCE_CREATE_TIMEOUT_MS = 120_000
const FEISHU_INSTANCE_RECOVERY_BUDGET_MS = 30_000
const MAX_INSTANCE_RECOVERY_CANDIDATES = 500
const CONNECTION_ID = 'primary'
const UNSUPPORTED_NATIVE_ACCOUNT_MESSAGE = '飞书创建审批实例 API 不支持原生“收款账户（account）”控件。请在飞书审批定义中改用多行文本控件“报销款收款账户”，然后在 Expenses 重新读取、保存并校验审批定义；否则会导致账户及其他表单内容在详情或打印中缺失。'
export const RECEIPT_ACCOUNT_TEMPLATE = '户名：\n收款人账号：\n收款人账号开户行：'

export interface FeishuFieldMapping {
  company?: string
  reason: string
  details: string
  detailType: string
  detailContent: string
  detailDate: string
  detailAmount: string
  account: string
  attachments: string
}

export interface FeishuConnectionInput {
  id?: string
  name: string
  approvalName?: string
  appId: string
  appSecret?: string
  verificationToken?: string
  tenantKey?: string
  approvalCode: string
  approvalDefinitionId?: string
  oauthRedirectUrl: string
  enabled: boolean
  submitMode: 'review' | 'automatic'
  fields: FeishuFieldMapping
  categoryOptions: Record<string, string>
}

export interface FeishuConnection extends Omit<FeishuConnectionInput, 'appSecret'> {
  id: string
  appSecret: string
  hasAppSecret: boolean
  verificationToken: string
  hasVerificationToken: boolean
  revision: number
  updatedAt: string
}

export interface FeishuConnectionDraft extends Omit<FeishuConnectionInput, 'appSecret'> {
  id: string
  appSecretConfigured: boolean
  verificationTokenConfigured: boolean
  updatedAt: string
}

export interface FeishuIdentityLink {
  connectionId: string
  authUserId: string
  feishuUserId: string
  feishuUserName: string
  accountOptionId: string
  adminManaged: boolean
  updatedAt: string
}

export interface FeishuApprovalRecord {
  id: string
  connectionId: string
  connectionName: string
  batchId: string
  batchTitle: string
  submittedBy: { displayName: string; username: string }
  isOwn: boolean
  canOpenDetail: boolean
  status: 'pending' | 'returned' | 'approved' | 'rejected' | 'canceled'
  serialNumber?: string
  returnReason?: string
  canRevise?: boolean
  totalAmountCents: number
  invoiceCount: number
  submittedAt: string
  statusUpdatedAt: string
}

export interface FeishuWorkflowField {
  widgetId: string
  selectionKey: string
  name: string
  type: 'radio' | 'radioV2' | 'number' | 'amount' | 'input' | 'textarea' | 'date'
  required: boolean
  placement: 'topLevel' | 'detailRow'
  categories: string[]
  options: Array<{ value: string; label: string }>
  visibleWhen?: { selectionKey: string; values: string[] }
}

export interface FeishuReceiptAccountRequirement {
  name: string
  required: boolean
  configured: boolean
  visibleWhen?: { selectionKey: string; values: string[] }
}

interface FeishuApi {
  getApprovalDefinition(connection: FeishuConnection): Promise<Record<string, unknown>>
  getApprovalInstance(connection: FeishuConnection, instanceCode: string): Promise<Record<string, unknown>>
  queryApprovalInstances(connection: FeishuConnection, userId: string): Promise<Record<string, unknown>[]>
  subscribeApproval(connection: FeishuConnection): Promise<void>
  exchangeOauthCode(connection: FeishuConnection, code: string): Promise<string>
  getUserInfo(accessToken: string): Promise<Record<string, unknown>>
  uploadFile(connection: FeishuConnection, name: string, content: Buffer, mimeType: string): Promise<string>
  recoverInstance(connection: FeishuConnection, input: { userId: string; uuid: string; createdAt?: string }): Promise<string>
  createInstance(connection: FeishuConnection, input: { userId: string; uuid: string; createdAt?: string; form: unknown[] }): Promise<string>
  resubmitTask(connection: FeishuConnection, input: { approvalCode: string; instanceCode: string; userId: string; taskId: string; form: unknown[]; comment?: string }): Promise<void>
}

export interface FeishuStateRefreshSource {
  resumeQueuedEvents(): Promise<void>
  refreshSubmittedStatuses(): Promise<void>
}

export function createFeishuStateRefresher(source: FeishuStateRefreshSource, onError: (error: unknown) => void) {
  let inFlight: Promise<void> | null = null
  return function refreshFeishuState() {
    if (inFlight) return inFlight
    inFlight = Promise.all([
      Promise.resolve().then(() => source.resumeQueuedEvents()),
      Promise.resolve().then(() => source.refreshSubmittedStatuses()),
    ]).then(() => undefined).catch(onError).finally(() => { inFlight = null })
    return inFlight
  }
}

function text(value: unknown) { return typeof value === 'string' ? value.trim() : '' }
function stableConnectionId(value: unknown, allowLegacyPrimary = true) {
  const id = text(value) || (allowLegacyPrimary ? CONNECTION_ID : '')
  if (!id || !/^[a-z][a-z0-9_-]{0,63}$/u.test(id)) throw new HttpError(400, '飞书连接 ID 必须以小写字母开头，且只能包含小写字母、数字、下划线或连字符')
  return id
}
function object(value: unknown): value is Record<string, unknown> { return Boolean(value) && typeof value === 'object' && !Array.isArray(value) }
function normalizedReceiptAccount(value: unknown) {
  if (typeof value !== 'string') throw new HttpError(400, '请按指定格式填写收款账户')
  const normalized = value.replace(/\r\n?/gu, '\n').trim()
  if (normalized.length > 1_000) throw new HttpError(400, '收款账户信息过长')
  const lines = normalized.split('\n')
  const labels = ['户名', '收款人账号', '收款人账号开户行'] as const
  if (lines.length !== labels.length) throw new HttpError(400, '收款账户必须恰好填写三行：户名、收款人账号、收款人账号开户行')
  const values = labels.map((label, index) => {
    const match = lines[index]?.match(new RegExp(`^${label}[：:]\\s*(.+)$`, 'u'))
    const result = match?.[1]?.trim() ?? ''
    if (!result) throw new HttpError(400, `请填写${label}`)
    if (result.length > 300) throw new HttpError(400, `${label}过长`)
    return result
  })
  return labels.map((label, index) => `${label}：${values[index]}`).join('\n')
}
function connectionDraftInput(value: unknown): FeishuConnectionInput {
  if (!object(value) || !object(value.fields) || !object(value.categoryOptions)) throw new HttpError(400, '飞书连接草稿格式无效')
  const bounded = (field: unknown, label: string, maximum = 2_000) => {
    const result = text(field)
    if (result.length > maximum) throw new HttpError(400, `${label}过长`)
    return result
  }
  const fields = {} as FeishuFieldMapping
  for (const key of ['company', 'reason', 'details', 'detailType', 'detailContent', 'detailDate', 'detailAmount', 'account', 'attachments'] as const) fields[key] = bounded(value.fields[key], '审批控件 ID', 500)
  const categoryEntries = Object.entries(value.categoryOptions)
  if (categoryEntries.length > 200) throw new HttpError(400, '报销类型映射过多')
  const categoryOptions = Object.fromEntries(categoryEntries.map(([category, optionId]) => [bounded(category, 'Expenses 分类', 200), bounded(optionId, '报销类型选项 ID', 500)]))
  return {
    id: bounded(value.id, '连接 ID', 64) || CONNECTION_ID,
    name: bounded(value.name, '连接名称', 200), approvalName: bounded(value.approvalName, '审批流程名称', 200), appId: bounded(value.appId, 'App ID', 500), appSecret: bounded(value.appSecret, 'App Secret', 10_000), verificationToken: bounded(value.verificationToken, 'Verification Token', 10_000),
    tenantKey: bounded(value.tenantKey, 'Tenant Key', 500), approvalCode: bounded(value.approvalCode, 'Approval Code', 500), approvalDefinitionId: bounded(value.approvalDefinitionId, '审批定义 ID', 500), oauthRedirectUrl: bounded(value.oauthRedirectUrl, 'OAuth 回调地址'),
    enabled: value.enabled !== false, submitMode: value.submitMode === 'automatic' ? 'automatic' : 'review', fields, categoryOptions,
  }
}
function safeEqual(left: string, right: string) { const a = Buffer.from(left); const b = Buffer.from(right); return a.length === b.length && timingSafeEqual(a, b) }
function errorText(error: unknown) { return error instanceof Error ? error.message.slice(0, 500) : '飞书请求失败' }
function timeoutError(error: unknown) { return error instanceof Error && (error.name === 'TimeoutError' || /aborted due to timeout|timed out/iu.test(error.message)) }
function recordList(value: unknown): Record<string, unknown>[] { return Array.isArray(value) ? value.filter(object) : [] }
function returnedTaskSnapshot(instance: Record<string, unknown>, expectedUserId: string) {
  if (text(instance.status).toUpperCase() !== 'PENDING') return null
  const applicantUserId = text(instance.user_id || instance.open_id)
  if (!applicantUserId || applicantUserId !== expectedUserId) return null
  const timelines = recordList(instance.timeline || instance.timeline_list)
  const rollbackEvents = timelines.filter((entry) => text(entry.type || entry.timeline_type).toUpperCase().includes('ROLLBACK'))
  if (!rollbackEvents.length) return null
  const tasks = recordList(instance.task_list || instance.tasks)
  const applicantTasks = tasks.filter((task) => {
    if (text(task.status).toUpperCase() !== 'PENDING') return false
    if (text(task.user_id || task.open_id) !== expectedUserId) return false
    const nodeName = text(task.node_name || task.name)
    const nodeType = text(task.type || task.node_type || task.node_id).toUpperCase()
    return nodeName === '发起' || nodeName.includes('发起人') || nodeType === 'START' || nodeType === 'START_NODE'
  })
  if (applicantTasks.length !== 1) return null
  const rollback = rollbackEvents.at(-1)!
  const rawReason = rollback.comment || rollback.opinion || rollback.content || rollback.remark
  const returnReason = typeof rawReason === 'string'
    ? rawReason.trim()
    : object(rawReason)
      ? text(rawReason.text || rawReason.content || rawReason.value)
      : ''
  return {
    taskId: text(applicantTasks[0]!.id || applicantTasks[0]!.task_id),
    serialNumber: text(instance.serial_id || instance.serial_number),
    returnReason,
  }
}
function canonicalJson(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalJson)
  if (!object(value)) return value
  return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonicalJson(value[key])]))
}
function formFingerprint(value: unknown) {
  let parsed = value
  if (typeof parsed === 'string') {
    try { parsed = JSON.parse(parsed) as unknown } catch { return '' }
  }
  if (!Array.isArray(parsed)) return ''
  return createHash('sha256').update(JSON.stringify(canonicalJson(parsed))).digest('hex')
}
function definitionObjects(value: unknown): Record<string, unknown>[] {
  if (typeof value === 'string') { try { return definitionObjects(JSON.parse(value) as unknown) } catch { return [] } }
  if (Array.isArray(value)) return value.flatMap(definitionObjects)
  if (!object(value)) return []
  return [value, ...Object.values(value).flatMap(definitionObjects)]
}
function definitionFormWidgets(value: unknown) {
  let form: unknown = object(value) ? value.form : value
  if (typeof form === 'string') { try { form = JSON.parse(form) as unknown } catch { return [] } }
  return Array.isArray(form) ? form.filter(object) : []
}
function approvalDefinitionName(value: Record<string, unknown>) {
  return text(value.approval_name) || text(value.name)
}
function widgetById(value: unknown, id: string) { return definitionObjects(value).find((entry) => text(entry.id) === id) }
function uniqueWidgets(value: unknown) {
  const seen = new Set<string>()
  return definitionObjects(value).filter((entry) => {
    const id = text(entry.id)
    if (!id || seen.has(id)) return false
    seen.add(id)
    return true
  })
}
function widgetLabel(widget: Record<string, unknown>) {
  return text(widget.name || widget.label || widget.title || widget.text || widget.placeholder)
}
function selectWidget(candidates: Record<string, unknown>[], terms: string[], label: string) {
  const scored = candidates.map((entry) => ({ entry, score: terms.reduce((score, term) => score + (widgetLabel(entry).includes(term) ? term.length : 0), 0) }))
  const highest = Math.max(...scored.map(({ score }) => score), 0)
  const matches = scored.filter(({ score }) => score === highest && (highest > 0 || candidates.length === 1))
  if (matches.length !== 1) throw new HttpError(409, `无法自动识别${label}控件，请在飞书审批定义中确认控件名称和类型`)
  return matches[0]!.entry
}
function pickWidget(value: unknown, types: string[], terms: string[], label: string, exactLabels: string[] = []) {
  const candidates = uniqueWidgets(value).filter((entry) => types.includes(text(entry.type)))
  const exact = candidates.filter((entry) => exactLabels.includes(widgetLabel(entry).trim()))
  if (exact.length === 1) return exact[0]!
  return selectWidget(candidates, terms, label)
}
function pickTopLevelWidget(value: unknown, types: string[], terms: string[], label: string) {
  return selectWidget(definitionFormWidgets(value).filter((entry) => types.includes(text(entry.type))), terms, label)
}
function hasWidgetType(value: unknown, id: string, types: string[]) {
  return Boolean(id && uniqueWidgets(value).some((entry) => text(entry.id) === id && types.includes(text(entry.type))))
}
function hasTopLevelWidgetType(value: unknown, id: string, types: string[]) {
  return Boolean(id && definitionFormWidgets(value).some((entry) => text(entry.id) === id && types.includes(text(entry.type))))
}
function categoryOptionMap(categories: string[], choices: Array<{ value: string; label: string }>, existing: Record<string, string>) {
  const byLabel = new Map(choices.map((choice) => [choice.label.trim(), choice.value]))
  return Object.fromEntries(categories.flatMap((category) => {
    const existingValue = existing[category]
    if (existingValue && choices.some((choice) => choice.value === existingValue)) return [[category, existingValue]]
    const exact = byLabel.get(category.trim())
    return exact ? [[category, exact]] : []
  }))
}
function assertOneToOneCategoryOptions(categoryOptions: Record<string, string>) {
  const categoriesByOption = new Map<string, string[]>()
  for (const [category, optionId] of Object.entries(categoryOptions)) {
    const categories = categoriesByOption.get(optionId) ?? []
    categories.push(category)
    categoriesByOption.set(optionId, categories)
  }
  const duplicateMappings = [...categoriesByOption.entries()].filter(([, categories]) => categories.length > 1)
  if (duplicateMappings.length) {
    const categories = duplicateMappings.flatMap(([, mappedCategories]) => mappedCategories)
    throw new HttpError(400, `Expenses 分类必须与飞书报销类型一一对应，以下分类不能共用同一个选项：${categories.join('、')}`)
  }
}
function assertCompleteCategoryOptions(categoryOptions: Record<string, string>, categories: string[]) {
  const missing = categories.filter((category) => !categoryOptions[category])
  if (missing.length) throw new HttpError(400, `请为以下 Expenses 分类配置飞书报销类型：${missing.join('、')}`)
}
function widgetOptionChoices(widget: Record<string, unknown> | undefined) {
  if (!widget) return []
  const choices = new Map<string, string>()
  for (const entry of definitionObjects(widget)) {
    if (text(entry.type)) continue
    const id = text(entry.id || entry.value)
    const label = text(entry.name || entry.text || entry.label || entry.value)
    if (id && label && id !== text(widget.id)) choices.set(id, label)
  }
  return [...choices].map(([value, label]) => ({ value, label }))
}
function widgetDisplayCondition(widget: Record<string, unknown>) {
  const condition = object(widget.display_condition) ? widget.display_condition : undefined
  if (!condition) return undefined
  for (const entry of definitionObjects(condition)) {
    const sourceWidget = object(entry.source_widget) ? entry.source_widget : undefined
    const sourceWidgetId = text(sourceWidget?.id)
    if (!sourceWidgetId || text(entry.compare_type) !== 'is') continue
    const rawValues = Array.isArray(entry.standard_value) ? entry.standard_value : [entry.standard_value]
    const values = rawValues.map(text).filter(Boolean)
    if (values.length) return { sourceWidgetId, values }
  }
  return undefined
}

function supportedReceiptAccountDisplayCondition(widget: Record<string, unknown>): { sourceWidgetId: string; values: string[] } | undefined {
  if (widget.display_condition == null) return undefined
  if (!object(widget.display_condition)) throw new HttpError(409, '收款账户的显示条件不受支持，请在飞书审批中使用单个“等于”条件后重新预览')
  const unsupported = (): never => { throw new HttpError(409, '收款账户的显示条件不受支持，请在飞书审批中使用单个“等于”条件后重新预览') }
  const assertNoUnsupportedOperator = (node: Record<string, unknown>) => {
    if (['type', 'operator', 'condition_type'].some((key) => text(node[key]))) unsupported()
  }
  const onlyExpression = (node: Record<string, unknown>, key: 'conditions' | 'expressions'): Record<string, unknown> => {
    const value = node[key]
    if (!Array.isArray(value)) unsupported()
    const entries = value as unknown[]
    if (entries.length !== 1 || !object(entries[0])) unsupported()
    return entries[0] as Record<string, unknown>
  }
  const expressionFromActualShape = (root: Record<string, unknown>) => {
    assertNoUnsupportedOperator(root)
    if (text(root.conditional) !== 'OR' || root.expressions != null) unsupported()
    const group = onlyExpression(root, 'conditions')
    assertNoUnsupportedOperator(group)
    if (text(group.conditional) !== 'AND' || group.conditions != null) unsupported()
    return onlyExpression(group, 'expressions')
  }
  const expressionFromLegacyWrapper = (root: Record<string, unknown>) => {
    assertNoUnsupportedOperator(root)
    if (root.conditional != null || root.conditions != null) unsupported()
    return onlyExpression(root, 'expressions')
  }
  const root = widget.display_condition
  const expression = text(root.conditional) === 'OR'
    ? expressionFromActualShape(root)
    : expressionFromLegacyWrapper(root)
  assertNoUnsupportedOperator(expression)
  if (!object(expression.source_widget) || (expression.conditional != null && text(expression.conditional)) || expression.conditions != null || expression.expressions != null) unsupported()
  const sourceWidget = object(expression.source_widget) ? expression.source_widget : undefined
  const sourceWidgetId = text(sourceWidget?.id)
  const rawValues = Array.isArray(expression.standard_value) ? expression.standard_value : [expression.standard_value]
  const values = rawValues.map(text).filter(Boolean)
  if (!sourceWidgetId || text(expression.compare_type) !== 'is' || !values.length) {
    throw new HttpError(409, '收款账户的显示条件不受支持，请在飞书审批中使用单个“等于”条件后重新预览')
  }
  return { sourceWidgetId, values }
}

function receiptAccountRequirement(accountWidget: Record<string, unknown> | undefined, workflow: FeishuWorkflowField[], topLevelWidgets: Record<string, unknown>[]): Omit<FeishuReceiptAccountRequirement, 'configured'> {
  if (!accountWidget) throw new HttpError(409, '审批定义中找不到收款账户控件')
  const condition = supportedReceiptAccountDisplayCondition(accountWidget)
  if (!condition) return { name: widgetLabel(accountWidget) || '收款账户', required: accountWidget.required === true }
  const source = workflow.find((field) => field.placement === 'topLevel' && field.selectionKey === condition.sourceWidgetId)
  const sourceWidget = topLevelWidgets.find((candidate) => text(candidate.id) === condition.sourceWidgetId)
  if (!source || !sourceWidget || sourceWidget.display_condition != null || !['radio', 'radioV2'].includes(source.type) || !condition.values.every((value) => source.options.some((option) => option.value === value))) {
    throw new HttpError(409, '收款账户的显示条件不受支持：条件来源必须是当前窗口可填写的顶层单选字段')
  }
  return {
    name: widgetLabel(accountWidget) || '收款账户',
    required: accountWidget.required === true,
    visibleWhen: { selectionKey: source.selectionKey, values: condition.values },
  }
}

function receiptAccountIsVisible(requirement: Pick<FeishuReceiptAccountRequirement, 'visibleWhen'> | undefined, workflowValues: Record<string, string>) {
  return !requirement?.visibleWhen || requirement.visibleWhen.values.includes(text(workflowValues[requirement.visibleWhen.selectionKey]))
}

function approvalDefinitionFingerprint(definition: unknown) {
  const canonical = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(canonical)
    if (object(value)) return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]))
    return value == null || ['string', 'number', 'boolean'].includes(typeof value) ? value : null
  }
  return createHash('sha256').update(JSON.stringify(canonical(definitionFormWidgets(definition)))).digest('hex')
}

function assertSupportedAccountWidget(widget: Record<string, unknown> | undefined) {
  if (text(widget?.type) === 'account') throw new HttpError(409, UNSUPPORTED_NATIVE_ACCOUNT_MESSAGE)
}
function workflowFields(
  definition: unknown,
  fields: FeishuFieldMapping,
  previewDetails: Array<{ category: string }>,
  categoryOptions: Record<string, string>,
): FeishuWorkflowField[] {
  const supportedTypes = ['radio', 'radioV2', 'number', 'amount', 'input', 'textarea', 'date'] as const
  const standardTopLevelIds = new Set([fields.company, fields.reason, fields.details, fields.account, fields.attachments].filter(Boolean))
  const standardDetailIds = new Set([fields.detailType, fields.detailContent, fields.detailDate, fields.detailAmount].filter(Boolean))
  const topLevel = definitionFormWidgets(definition)
    .filter((widget) => widget.required === true && widgetLabel(widget) !== '所属公司' && !standardTopLevelIds.has(text(widget.id)) && supportedTypes.includes(text(widget.type) as typeof supportedTypes[number]))
    .map((widget): FeishuWorkflowField => {
      const condition = widgetDisplayCondition(widget)
      return {
        widgetId: text(widget.id),
        selectionKey: text(widget.id),
        name: widgetLabel(widget),
        type: text(widget.type) as FeishuWorkflowField['type'],
        required: true,
        placement: 'topLevel',
        categories: [],
        options: widgetOptionChoices(widget),
        ...(condition ? { visibleWhen: { selectionKey: condition.sourceWidgetId, values: condition.values } } : {}),
      }
    })
  const detailWidget = widgetById(definition, fields.details)
  const children = Array.isArray(detailWidget?.children) ? detailWidget.children.filter(object) : []
  const detailFields = previewDetails.flatMap((row) => {
    const categoryOptionId = categoryOptions[row.category]
    return children
      .filter((widget) => widget.required === true && !standardDetailIds.has(text(widget.id)) && supportedTypes.includes(text(widget.type) as typeof supportedTypes[number]))
      .flatMap((widget): FeishuWorkflowField[] => {
        const condition = widgetDisplayCondition(widget)
        if (condition?.sourceWidgetId === fields.detailType && !condition.values.includes(categoryOptionId)) return []
        const suffix = categoryOptionId
        return [{
          widgetId: text(widget.id),
          selectionKey: `${text(widget.id)}:${suffix}`,
          name: widgetLabel(widget),
          type: text(widget.type) as FeishuWorkflowField['type'],
          required: true,
          placement: 'detailRow',
          categories: [row.category],
          options: widgetOptionChoices(widget),
          ...(condition && condition.sourceWidgetId !== fields.detailType ? { visibleWhen: { selectionKey: `${condition.sourceWidgetId}:${suffix}`, values: condition.values } } : {}),
        }]
      })
  })
  return [...topLevel, ...detailFields]
}
function activeWorkflowFields(fields: FeishuWorkflowField[], values: Record<string, string>) {
  return fields.filter((field) => !field.visibleWhen || field.visibleWhen.values.includes(text(values[field.visibleWhen.selectionKey])))
}
function workflowFieldValue(field: FeishuWorkflowField, rawValue: unknown) {
  const value = text(rawValue)
  if (field.options.length) {
    if (!field.options.some((option) => option.value === value)) throw new HttpError(409, `${field.name}的可选项已变化，请重新预览后选择`)
    return value
  }
  if (field.type === 'number' || field.type === 'amount') {
    const number = Number(value)
    if (!value || !Number.isFinite(number) || number < 0 || number > 1_000_000_000) throw new HttpError(400, `请填写有效的${field.name}`)
    return number
  }
  if (field.type === 'date') {
    if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) throw new HttpError(400, `请填写有效的${field.name}`)
    return `${value}T00:00:00+08:00`
  }
  if (value.length > 2_000) throw new HttpError(400, `${field.name}内容过长`)
  return value
}

interface ConnectRequirement {
  widgetId: string
  name: string
  required: boolean
  placement: 'topLevel' | 'detailRow'
  definitionIds: string[]
  notLimitScope: boolean
  categoryOptionIds: string[]
}

function stringValues(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(stringValues)
  const result = text(value)
  return result ? [result] : []
}

function connectRequirements(definition: Record<string, unknown>, detailsWidgetId: string, detailTypeWidgetId: string) {
  const topLevelWidgets = definitionFormWidgets(definition)
  const detailsWidget = topLevelWidgets.find((widget) => text(widget.id) === detailsWidgetId)
  const detailConnectWidgets = detailsWidget ? uniqueWidgets(detailsWidget).filter((widget) => text(widget.type) === 'connect') : []
  const nestedIds = new Set(detailConnectWidgets.map((widget) => text(widget.id)))
  const widgets = [
    ...topLevelWidgets.filter((widget) => text(widget.type) === 'connect' && !nestedIds.has(text(widget.id))).map((widget) => ({ widget, placement: 'topLevel' as const })),
    ...detailConnectWidgets.map((widget) => ({ widget, placement: 'detailRow' as const })),
  ]
  return widgets.flatMap(({ widget, placement }): ConnectRequirement[] => {
    const widgetId = text(widget.id)
    if (!widgetId) return []
    const option = object(widget.option) ? widget.option : {}
    const definitionIds = stringValues(option.definitionIds)
    const categoryOptionIds = definitionObjects(widget.display_condition).flatMap((entry) => {
      const source = object(entry.source_widget) ? entry.source_widget : {}
      return text(source.id) === detailTypeWidgetId && text(entry.compare_type) === 'is' ? stringValues(entry.standard_value) : []
    })
    return [{ widgetId, name: widgetLabel(widget) || '关联审批', required: widget.required === true, placement, notLimitScope: option.notLimitScope === true, definitionIds: [...new Set(definitionIds)], categoryOptionIds: [...new Set(categoryOptionIds)] }]
  })
}

function queryInstanceCandidate(value: Record<string, unknown>) {
  const approval = object(value.approval) ? value.approval : {}
  const instance = object(value.instance) ? value.instance : {}
  return {
    definitionId: text(approval.approval_id),
    approvalCode: text(approval.code),
    approvalName: text(approval.name),
    instanceCode: text(instance.code),
    title: text(instance.title),
    serialId: text(instance.serial_id),
    status: text(instance.status),
    startTime: text(instance.start_time),
    endTime: text(instance.end_time),
    userId: text(instance.user_id),
    activityType: '',
    activityDescription: '',
    travelReason: '',
    travelItinerary: '',
  }
}

function displayWidgetValue(widget: Record<string, unknown>) {
  const choices = new Map(widgetOptionChoices(widget).map((choice) => [choice.value, choice.label]))
  const render = (value: unknown, depth = 0): string => {
    if (depth > 4 || value === null || value === undefined) return ''
    if (typeof value === 'string') {
      const normalized = value.trim()
      if (!normalized) return ''
      if ((normalized.startsWith('{') && normalized.endsWith('}')) || (normalized.startsWith('[') && normalized.endsWith(']'))) {
        try { return render(JSON.parse(normalized) as unknown, depth + 1) } catch { /* Treat the value as display text. */ }
      }
      return choices.get(normalized) ?? normalized
    }
    if (typeof value === 'number' || typeof value === 'boolean') return String(value)
    if (Array.isArray(value)) return [...new Set(value.map((entry) => render(entry, depth + 1)).filter(Boolean))].join('、')
    if (!object(value)) return ''
    if (Object.hasOwn(value, 'id') && Object.hasOwn(value, 'type') && Object.hasOwn(value, 'value')) return render(value.value, depth + 1)
    for (const key of ['text', 'name', 'label', 'display_name', 'value']) {
      const rendered = render(value[key], depth + 1)
      if (rendered) return rendered
    }
    const values = Object.values(value).map((entry) => render(entry, depth + 1)).filter(Boolean)
    return values.length === 1 ? values[0]! : ''
  }
  return render(widget.value).slice(0, 500)
}

function instanceNamedFieldValue(instance: Record<string, unknown>, name: string) {
  const candidates = definitionObjects(instance).filter((entry) => Object.hasOwn(entry, 'value') && widgetLabel(entry).includes(name))
  const widget = candidates.find((entry) => widgetLabel(entry) === name) ?? candidates[0]
  return widget ? displayWidgetValue(widget) : ''
}

function parsedStructuredValue(value: unknown): unknown {
  if (typeof value !== 'string') return value
  try { return JSON.parse(value) as unknown } catch { return value }
}

function boundedTripText(value: unknown, maximum = 200) {
  return text(value).slice(0, maximum)
}

function tripDate(value: unknown) {
  return boundedTripText(value, 50).match(/^\d{4}-\d{2}-\d{2}/u)?.[0] ?? ''
}

function tripGroupMetadata(instance: Record<string, unknown>) {
  const widget = definitionObjects(instance).find((entry) => text(entry.type) === 'tripGroup')
  const value = parsedStructuredValue(widget?.value)
  if (!object(value)) return { travelReason: '', travelItinerary: '' }
  const scheduleValue = parsedStructuredValue(value.schedule)
  const schedules = Array.isArray(scheduleValue) ? scheduleValue.slice(0, 50).map(parsedStructuredValue).filter(object) : []
  const travelItinerary = schedules.map((schedule) => {
    const departure = boundedTripText(schedule.departure)
    const destination = boundedTripText(schedule.destination)
    const route = departure && destination ? `${departure} → ${destination}` : departure || destination
    const start = tripDate(schedule.start)
    const end = tripDate(schedule.end)
    const dateRange = start && end && start !== end ? `${start} 至 ${end}` : start || end
    const details = [dateRange, boundedTripText(schedule.transport, 100), boundedTripText(schedule.remark)].filter(Boolean)
    if (!details.length) return route
    return route ? `${route}（${details.join('，')}）` : details.join('，')
  }).filter(Boolean).join('；')
  return { travelReason: boundedTripText(value.reason, 500), travelItinerary: travelItinerary.slice(0, 500) }
}

function activityMetadata(instance: Record<string, unknown>) {
  const tripGroup = tripGroupMetadata(instance)
  return {
    activityType: instanceNamedFieldValue(instance, '活动经费类型'),
    activityDescription: instanceNamedFieldValue(instance, '活动说明'),
    travelReason: instanceNamedFieldValue(instance, '出差事由') || instanceNamedFieldValue(instance, '差旅事由') || tripGroup.travelReason,
    travelItinerary: instanceNamedFieldValue(instance, '出差行程') || instanceNamedFieldValue(instance, '差旅行程') || tripGroup.travelItinerary,
  }
}

function activityTypeCategory(value: string) {
  const normalized = value.replace(/\s+/g, '')
  if (normalized.includes('团建') || normalized.includes('团队建设') || normalized.includes('团队活动') || normalized.includes('员工活动')) return '团建费'
  if (normalized.includes('招待') || normalized.includes('接待') || normalized.includes('交际') || normalized.includes('应酬')) return '招待费'
  return normalized
}

function activityTypeMatchesCategory(activityType: string, category: string) {
  if (activityType.replace(/\s+/g, '') === '其他' && activityTypeCategory(category) === '招待费') return true
  return activityTypeCategory(activityType) === activityTypeCategory(category)
}

async function responseJson(response: Response, fallback: string) {
  const body = await response.json().catch(() => null) as Record<string, unknown> | null
  if (!response.ok || !body || (typeof body.code === 'number' && body.code !== 0)) {
    const message = text(body?.msg) || fallback
    throw new HttpError(response.status >= 400 ? response.status : 502, message)
  }
  return body
}

export class FeishuCreateRejected extends HttpError {}

export function createExpensesFeishuApi(fetchImpl: typeof fetch = fetch, options: { instanceRecoveryBudgetMs?: number } = {}): FeishuApi {
  const tokens = new Map<string, { token: string; expiresAt: number; hash: string }>()
  const instanceQueries = new Map<string, { instances: Record<string, unknown>[]; expiresAt: number }>()
  const instanceRecoveryBudgetMs = Math.max(1, Math.min(options.instanceRecoveryBudgetMs ?? FEISHU_INSTANCE_RECOVERY_BUDGET_MS, FEISHU_INSTANCE_RECOVERY_BUDGET_MS))
  async function tenantToken(connection: FeishuConnection) {
    const hash = createHmac('sha256', connection.appSecret).update(connection.appId).digest('base64url')
    const cached = tokens.get(connection.id)
    if (cached && cached.hash === hash && cached.expiresAt > Date.now() + 60_000) return cached.token
    const response = await fetchImpl('https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal', {
      method: 'POST', signal: AbortSignal.timeout(15_000), headers: { 'content-type': 'application/json' }, body: JSON.stringify({ app_id: connection.appId, app_secret: connection.appSecret }),
    })
    const body = await responseJson(response, '获取飞书 tenant_access_token 失败')
    const token = text(body.tenant_access_token)
    if (!token) throw new HttpError(502, '飞书未返回 tenant_access_token')
    tokens.set(connection.id, { token, expiresAt: Date.now() + (typeof body.expire === 'number' ? body.expire : 3600) * 1000, hash })
    return token
  }
  async function recoverInstanceCode(connection: FeishuConnection, token: string, input: { userId: string; uuid: string; createdAt?: string }) {
    const createdAt = Date.parse(input.createdAt ?? '')
    const deadline = Date.now() + instanceRecoveryBudgetMs
    const remainingTimeout = (maximum: number) => Math.max(1, Math.min(maximum, deadline - Date.now()))
    let pageToken = ''
    let candidateCount = 0
    do {
      if (Date.now() >= deadline) return ''
      const url = new URL('https://open.feishu.cn/open-apis/approval/v4/instances/query')
      url.searchParams.set('page_size', '100')
      url.searchParams.set('user_id_type', 'user_id')
      if (pageToken) url.searchParams.set('page_token', pageToken)
      const response = await fetchImpl(url, {
        method: 'POST', signal: AbortSignal.timeout(remainingTimeout(10_000)), headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json; charset=utf-8' },
        body: JSON.stringify({ user_id: input.userId, approval_code: connection.approvalCode, locale: 'zh-CN' }),
      })
      const body = await responseJson(response, '查询飞书审批实例以恢复提交回执失败')
      const data = object(body.data) ? body.data : {}
      const instances = Array.isArray(data.instance_list) ? data.instance_list.filter(object) : []
      candidateCount += instances.length
      const candidates = instances.map(queryInstanceCandidate)
        .filter((candidate) => candidate.instanceCode && (!candidate.userId || candidate.userId === input.userId))
        .sort((left, right) => {
          if (!Number.isFinite(createdAt)) return 0
          const leftTime = Number.parseInt(left.startTime, 10)
          const rightTime = Number.parseInt(right.startTime, 10)
          const leftDistance = Number.isFinite(leftTime) ? Math.abs(leftTime - createdAt) : Number.POSITIVE_INFINITY
          const rightDistance = Number.isFinite(rightTime) ? Math.abs(rightTime - createdAt) : Number.POSITIVE_INFINITY
          return leftDistance - rightDistance
        })
      for (const candidate of candidates) {
        if (Date.now() >= deadline) return ''
        try {
          const detailResponse = await fetchImpl(`https://open.feishu.cn/open-apis/approval/v4/instances/${encodeURIComponent(candidate.instanceCode)}?user_id_type=user_id`, { signal: AbortSignal.timeout(remainingTimeout(10_000)), headers: { authorization: `Bearer ${token}` } })
          const detailBody = await responseJson(detailResponse, '读取飞书审批实例以恢复提交回执失败')
          const detail = object(detailBody.data) ? detailBody.data : {}
          if (text(detail.uuid) === input.uuid && text(detail.approval_code) === connection.approvalCode && text(detail.user_id || detail.open_id) === input.userId) return text(detail.instance_code) || candidate.instanceCode
        } catch { /* A stale candidate must not hide a later matching instance. */ }
      }
      pageToken = data.has_more === true ? text(data.page_token) : ''
    } while (pageToken && candidateCount < MAX_INSTANCE_RECOVERY_CANDIDATES)
    return ''
  }
  return {
    async getApprovalDefinition(connection) {
      const token = await tenantToken(connection)
      const response = await fetchImpl(`https://open.feishu.cn/open-apis/approval/v4/approvals/${encodeURIComponent(connection.approvalCode)}`, { signal: AbortSignal.timeout(15_000), headers: { authorization: `Bearer ${token}` } })
      const body = await responseJson(response, '读取飞书审批定义失败')
      if (!object(body.data)) throw new HttpError(502, '飞书审批定义响应缺少 data')
      return body.data
    },
    async getApprovalInstance(connection, instanceCode) {
      const token = await tenantToken(connection)
      const response = await fetchImpl(`https://open.feishu.cn/open-apis/approval/v4/instances/${encodeURIComponent(instanceCode)}?user_id_type=user_id`, { signal: AbortSignal.timeout(15_000), headers: { authorization: `Bearer ${token}` } })
      const body = await responseJson(response, '读取飞书审批实例失败')
      if (!object(body.data)) throw new HttpError(502, '飞书审批实例响应缺少 data')
      return body.data
    },
    async queryApprovalInstances(connection, userId) {
      const cacheKey = `${connection.id}:${connection.revision}:${userId}`
      const now = Date.now()
      for (const [key, entry] of instanceQueries) if (entry.expiresAt <= now) instanceQueries.delete(key)
      const cached = instanceQueries.get(cacheKey)
      if (cached) {
        instanceQueries.delete(cacheKey)
        instanceQueries.set(cacheKey, cached)
        return cached.instances
      }
      const token = await tenantToken(connection)
      const instances: Record<string, unknown>[] = []
      let pageToken = ''
      do {
        const url = new URL('https://open.feishu.cn/open-apis/approval/v4/instances/query')
        url.searchParams.set('page_size', '100')
        url.searchParams.set('user_id_type', 'user_id')
        if (pageToken) url.searchParams.set('page_token', pageToken)
        const response = await fetchImpl(url, {
          method: 'POST', signal: AbortSignal.timeout(30_000), headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json; charset=utf-8' },
          body: JSON.stringify({ user_id: userId, instance_status: 'APPROVED', locale: 'zh-CN' }),
        })
        const body = await responseJson(response, '查询飞书关联审批实例失败')
        const data = object(body.data) ? body.data : {}
        if (Array.isArray(data.instance_list)) instances.push(...data.instance_list.filter(object))
        pageToken = data.has_more === true ? text(data.page_token) : ''
      } while (pageToken && instances.length < 500)
      instanceQueries.set(cacheKey, { instances, expiresAt: Date.now() + 30_000 })
      while (instanceQueries.size > MAX_INSTANCE_QUERY_CACHE_ENTRIES) {
        const oldestKey = instanceQueries.keys().next().value
        if (typeof oldestKey !== 'string') break
        instanceQueries.delete(oldestKey)
      }
      return instances
    },
    async subscribeApproval(connection) {
      const token = await tenantToken(connection)
      const response = await fetchImpl(`https://open.feishu.cn/open-apis/approval/v4/approvals/${encodeURIComponent(connection.approvalCode)}/subscribe`, { method: 'POST', signal: AbortSignal.timeout(15_000), headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json; charset=utf-8' } })
      await responseJson(response, '订阅飞书审批事件失败')
    },
    async exchangeOauthCode(connection, code) {
      const response = await fetchImpl('https://open.feishu.cn/open-apis/authen/v2/oauth/token', {
        method: 'POST', signal: AbortSignal.timeout(15_000), headers: { 'content-type': 'application/json' }, body: JSON.stringify({ grant_type: 'authorization_code', client_id: connection.appId, client_secret: connection.appSecret, code, redirect_uri: connection.oauthRedirectUrl }),
      })
      const body = await responseJson(response, '飞书用户授权失败')
      const token = text(body.access_token)
      if (!token) throw new HttpError(502, '飞书未返回 user_access_token')
      return token
    },
    async getUserInfo(accessToken) {
      const response = await fetchImpl('https://open.feishu.cn/open-apis/authen/v1/user_info', { signal: AbortSignal.timeout(15_000), headers: { authorization: `Bearer ${accessToken}` } })
      const body = await responseJson(response, '获取飞书用户信息失败')
      if (!object(body.data)) throw new HttpError(502, '飞书用户信息响应缺少 data')
      return body.data
    },
    async uploadFile(connection, name, content, mimeType) {
      if (content.byteLength > MAX_ATTACHMENT_BYTES) throw new HttpError(413, `附件 ${name} 超过飞书 50 MB 限制`)
      try {
        const token = await tenantToken(connection)
        const form = new FormData()
        form.append('name', name)
        form.append('type', 'attachment')
        form.append('content', new Blob([content], { type: mimeType }), name)
        const response = await fetchImpl('https://www.feishu.cn/approval/openapi/v2/file/upload', { method: 'POST', signal: AbortSignal.timeout(60_000), headers: { authorization: `Bearer ${token}` }, body: form })
        const body = await responseJson(response, `上传飞书附件 ${name} 失败`)
        const code = object(body.data) ? text(body.data.code) : ''
        if (!code) throw new HttpError(502, `飞书未返回附件 ${name} 的 code`)
        return code
      } catch (error) {
        if (timeoutError(error) || (error instanceof HttpError && error.status === 504)) throw new HttpError(504, '飞书附件上传超时，请稍后重试')
        throw error
      }
    },
    async recoverInstance(connection, input) {
      return recoverInstanceCode(connection, await tenantToken(connection), input)
    },
    async createInstance(connection, input) {
      let token: string
      try { token = await tenantToken(connection) }
      catch (error) { throw new FeishuCreateRejected(409, `提交前获取飞书凭证失败：${errorText(error)}`) }
      try {
        const response = await fetchImpl('https://open.feishu.cn/open-apis/approval/v4/instances?user_id_type=user_id', {
          method: 'POST', signal: AbortSignal.timeout(FEISHU_INSTANCE_CREATE_TIMEOUT_MS), headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json; charset=utf-8' },
          body: JSON.stringify({ approval_code: connection.approvalCode, user_id: input.userId, uuid: input.uuid, form: JSON.stringify(input.form) }),
        })
        const raw = await response.json().catch(() => null) as Record<string, unknown> | null
        // A non-zero or malformed create response is not proof that no side
        // effect occurred. Only failures known to precede this request unlock.
        if (!response.ok || !raw || raw.code !== 0) throw new HttpError(504, '飞书提交结果待确认，请核对回执')
        const instanceCode = object(raw.data) ? text(raw.data.instance_code) : ''
        if (!instanceCode) throw new HttpError(502, '飞书未返回审批 instance_code')
        return instanceCode
      } catch (error) {
        if (error instanceof FeishuCreateRejected) throw error
        try { const recovered = await recoverInstanceCode(connection, token, input); if (recovered) return recovered } catch { /* Preserve the original creation error. */ }
        throw new HttpError(504, '飞书提交结果待确认，请核对回执')
      }
    },
    async resubmitTask(connection, input) {
      let token: string
      try { token = await tenantToken(connection) }
      catch (error) { throw new HttpError(409, `重新提交前获取飞书凭证失败：${errorText(error)}`) }
      try {
        const response = await fetchImpl('https://open.feishu.cn/open-apis/approval/v4/tasks/resubmit?user_id_type=user_id', {
          method: 'POST',
          signal: AbortSignal.timeout(FEISHU_INSTANCE_CREATE_TIMEOUT_MS),
          headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json; charset=utf-8' },
          body: JSON.stringify({
            approval_code: input.approvalCode,
            instance_code: input.instanceCode,
            user_id: input.userId,
            task_id: input.taskId,
            form: JSON.stringify(input.form),
            ...(input.comment ? { comment: input.comment } : {}),
          }),
        })
        const body = await response.json().catch(() => null) as Record<string, unknown> | null
        if (response.ok && body?.code === 0) return
        // A structured non-zero Feishu response means the API rejected the
        // operation. Network failures, 5xx responses, and malformed responses
        // may happen after Feishu accepted it, so callers must reconcile them
        // instead of sending the same task again.
        if (response.status < 500 && body && typeof body.code === 'number' && body.code !== 0) {
          throw new HttpError(409, text(body.msg) || '飞书拒绝重新提交审批任务')
        }
        throw new HttpError(504, '飞书重新提交结果待确认，请稍后刷新审批状态；为避免重复重提，当前修订暂不能再次提交')
      } catch (error) {
        if (error instanceof HttpError && error.status === 409) throw error
        throw new HttpError(504, '飞书重新提交结果待确认，请稍后刷新审批状态；为避免重复重提，当前修订暂不能再次提交')
      }
    },
  }
}

interface ConnectionRow { id: string; name: string; approval_name: string; app_id: string; encrypted_app_secret: string; encrypted_verification_token: string; tenant_key: string; approval_code: string; approval_definition_id: string; oauth_redirect_url: string; enabled: number; submit_mode: 'review' | 'automatic'; fields_json: string; category_options_json: string; revision: number; updated_at: string }
interface ConnectionDraftRow { connection_id: string; auth_user_id: string; name: string; approval_name: string; app_id: string; encrypted_app_secret: string; encrypted_verification_token: string; tenant_key: string; approval_code: string; approval_definition_id: string; oauth_redirect_url: string; enabled: number; submit_mode: 'review' | 'automatic'; fields_json: string; category_options_json: string; updated_at: string }
interface IdentityRow { connection_id: string; auth_user_id: string; feishu_user_id: string; feishu_user_name: string; account_option_id: string; encrypted_native_account_value: string; native_account_source_instance_code: string; native_account_sync_pending: number; admin_managed: number; updated_at: string }
interface ReceiptAccountRow { auth_user_id: string; encrypted_value: string; updated_at: string }
interface EventRow { id: string; connection_id: string; instance_code: string; applicant_feishu_user_id: string; event_status: string; status: string; attempts: number; error_message: string; created_at: string; updated_at: string }
interface SubmissionRow { approval_code: string; app_id: string; tenant_key: string; id: string; batch_id: string; batch_updated_at: string; owner_auth_user_id: string; actor_username: string; actor_display_name: string; batch_title: string; total_amount_cents: number; invoice_count: number; connection_id: string; connection_revision: number; connection_name: string; feishu_user_id: string; serial_number: string; return_task_id: string; return_reason: string; uuid: string; status: string; instance_code: string; audit_status: string; error_message: string; created_at: string; updated_at: string }
interface RevisionRow { id: string; source_submission_id: string; source_batch_id: string; batch_id: string; owner_auth_user_id: string; connection_id: string; approval_code: string; instance_code: string; task_id: string; feishu_user_id: string; serial_number: string; return_reason: string; batch_updated_at: string; form_sha256: string; batch_title: string; total_amount_cents: number; invoice_count: number; submitted_at: string; status: string; error_message: string; created_at: string; updated_at: string }
interface InboxRow { id: string; batch_id: string; owner_auth_user_id: string; actor_username: string; actor_display_name: string; batch_title: string; total_amount_cents: number; invoice_count: number; connection_id: string; connection_name: string; feishu_user_id: string; serial_number: string; return_task_id: string; return_reason: string; detail_pruned_at: string; submitted_at: string; event_status: string | null; event_updated_at: string | null }

export class ExpensesFeishuIntegration {
  private sharedProjectionReady = false
  private sharedIdentityValidated = false
  private readonly db: DatabaseSync
  private readonly encryptionKey: Buffer
  private readonly activityMetadataCache = new Map<string, { expiresAt: number; value?: ReturnType<typeof activityMetadata>; inFlight?: Promise<ReturnType<typeof activityMetadata>> }>()
  constructor(
    sqlitePath: string,
    private readonly repository: Repository,
    encryptionSecret: string,
    private readonly api: FeishuApi = createExpensesFeishuApi(),
    private readonly options: { now?: () => Date; pdfFontPath?: string; readPdfFile?: (path: string) => Promise<Buffer>; connectMetadataBudgetMs?: number; storageDir?: string } = {},
  ) {
    this.db = new DatabaseSync(sqlitePath)
    this.sharedProjectionReady = Boolean(this.db.prepare("select 1 from sqlite_master where name='expenses_shared_identity_projection' and type='table'").get())
    this.encryptionKey = createHash('sha256').update(encryptionSecret).digest()
    this.db.exec(`
      pragma journal_mode = WAL;
      create table if not exists expenses_feishu_connections (
        id text primary key, name text not null, approval_name text not null default '', app_id text not null, encrypted_app_secret text not null,
        encrypted_verification_token text not null default '',
        tenant_key text not null default '', approval_code text not null, approval_definition_id text not null default '', oauth_redirect_url text not null,
        enabled integer not null default 1, submit_mode text not null default 'review', fields_json text not null,
        category_options_json text not null default '{}', revision integer not null default 1, updated_at text not null
      );
      create table if not exists expenses_feishu_identity_links (
        connection_id text not null, auth_user_id text not null, feishu_user_id text not null,
        feishu_user_name text not null default '', account_option_id text not null default '',
        encrypted_native_account_value text not null default '', native_account_source_instance_code text not null default '',
        native_account_sync_pending integer not null default 1,
        admin_managed integer not null default 0, updated_at text not null,
        primary key(connection_id, auth_user_id), unique(connection_id, feishu_user_id)
      );
      create table if not exists expenses_feishu_connection_drafts (
        auth_user_id text primary key, name text not null, approval_name text not null default '', app_id text not null,
        encrypted_app_secret text not null default '', encrypted_verification_token text not null default '', tenant_key text not null default '',
        approval_code text not null, approval_definition_id text not null default '', oauth_redirect_url text not null, enabled integer not null default 1,
        submit_mode text not null default 'review', fields_json text not null,
        category_options_json text not null default '{}', updated_at text not null
      );
      create table if not exists expenses_feishu_connection_drafts_v2 (
        connection_id text not null, auth_user_id text not null, name text not null, approval_name text not null default '', app_id text not null,
        encrypted_app_secret text not null default '', encrypted_verification_token text not null default '', tenant_key text not null default '',
        approval_code text not null, approval_definition_id text not null default '', oauth_redirect_url text not null, enabled integer not null default 1,
        submit_mode text not null default 'review', fields_json text not null,
        category_options_json text not null default '{}', updated_at text not null,
        primary key(connection_id, auth_user_id)
      );
      create table if not exists expenses_feishu_user_defaults (
        auth_user_id text primary key, connection_id text not null, updated_at text not null
      );
      create table if not exists expenses_feishu_integration_migrations (
        key text primary key, applied_at text not null
      );
      create table if not exists expenses_feishu_receipt_accounts (
        auth_user_id text primary key, encrypted_value text not null, updated_at text not null
      );
      create table if not exists expenses_feishu_submissions (
        id text primary key, batch_id text not null, batch_updated_at text not null, owner_auth_user_id text not null,
        actor_username text not null default '', actor_display_name text not null default '',
        batch_title text not null default '', total_amount_cents integer not null default 0, invoice_count integer not null default 0,
        uuid text not null unique, status text not null, instance_code text not null default '', error_message text not null default '',
        audit_status text not null default 'pending', detail_pruned_at text not null default '',
        created_at text not null, updated_at text not null, unique(batch_id, batch_updated_at, owner_auth_user_id)
      );
      create index if not exists idx_expenses_feishu_submissions_owner on expenses_feishu_submissions(owner_auth_user_id, created_at desc);
      create table if not exists expenses_feishu_revisions (
        id text primary key, source_submission_id text not null, source_batch_id text not null default '', batch_id text not null unique, owner_auth_user_id text not null,
        connection_id text not null, approval_code text not null, instance_code text not null, task_id text not null,
        feishu_user_id text not null, serial_number text not null default '', return_reason text not null default '',
        batch_updated_at text not null default '', form_sha256 text not null default '', batch_title text not null default '', total_amount_cents integer not null default 0,
        invoice_count integer not null default 0, submitted_at text not null default '', status text not null, error_message text not null default '',
        created_at text not null, updated_at text not null, unique(source_submission_id, task_id)
      );
      create index if not exists idx_expenses_feishu_revisions_owner on expenses_feishu_revisions(owner_auth_user_id, created_at desc);
      create table if not exists expenses_feishu_events (
        id text primary key, instance_code text not null unique, applicant_feishu_user_id text not null default '',
        event_status text not null default '', status text not null, attempts integer not null default 0,
        error_message text not null default '', created_at text not null, updated_at text not null
      );
      create index if not exists idx_expenses_feishu_events_retry on expenses_feishu_events(status, updated_at);
      create table if not exists expenses_feishu_events_v2 (
        id text primary key, connection_id text not null, instance_code text not null,
        applicant_feishu_user_id text not null default '', event_status text not null default '',
        status text not null, attempts integer not null default 0, error_message text not null default '',
        created_at text not null, updated_at text not null,
        unique(connection_id, instance_code)
      );
      create index if not exists idx_expenses_feishu_events_v2_retry on expenses_feishu_events_v2(status, updated_at);
    `)
    const connectionColumns = this.db.prepare('pragma table_info(expenses_feishu_connections)').all() as Array<{ name: string }>
    if (!connectionColumns.some((column) => column.name === 'revision')) this.db.exec('alter table expenses_feishu_connections add column revision integer not null default 1')
    if (!connectionColumns.some((column) => column.name === 'encrypted_verification_token')) this.db.exec("alter table expenses_feishu_connections add column encrypted_verification_token text not null default ''")
    if (!connectionColumns.some((column) => column.name === 'approval_definition_id')) this.db.exec("alter table expenses_feishu_connections add column approval_definition_id text not null default ''")
    if (!connectionColumns.some((column) => column.name === 'approval_name')) this.db.exec("alter table expenses_feishu_connections add column approval_name text not null default ''")
    const identityColumns = this.db.prepare('pragma table_info(expenses_feishu_identity_links)').all() as Array<{ name: string }>
    if (!identityColumns.some((column) => column.name === 'admin_managed')) this.db.exec('alter table expenses_feishu_identity_links add column admin_managed integer not null default 0')
    if (!identityColumns.some((column) => column.name === 'encrypted_native_account_value')) this.db.exec("alter table expenses_feishu_identity_links add column encrypted_native_account_value text not null default ''")
    if (!identityColumns.some((column) => column.name === 'native_account_source_instance_code')) this.db.exec("alter table expenses_feishu_identity_links add column native_account_source_instance_code text not null default ''")
    if (!identityColumns.some((column) => column.name === 'native_account_sync_pending')) this.db.exec('alter table expenses_feishu_identity_links add column native_account_sync_pending integer not null default 1')
    const draftColumns = this.db.prepare('pragma table_info(expenses_feishu_connection_drafts)').all() as Array<{ name: string }>
    if (!draftColumns.some((column) => column.name === 'encrypted_verification_token')) this.db.exec("alter table expenses_feishu_connection_drafts add column encrypted_verification_token text not null default ''")
    if (!draftColumns.some((column) => column.name === 'approval_definition_id')) this.db.exec("alter table expenses_feishu_connection_drafts add column approval_definition_id text not null default ''")
    if (!draftColumns.some((column) => column.name === 'approval_name')) this.db.exec("alter table expenses_feishu_connection_drafts add column approval_name text not null default ''")
    const draftV2Columns = this.db.prepare('pragma table_info(expenses_feishu_connection_drafts_v2)').all() as Array<{ name: string }>
    if (!draftV2Columns.some((column) => column.name === 'approval_name')) this.db.exec("alter table expenses_feishu_connection_drafts_v2 add column approval_name text not null default ''")
    const submissionColumns = this.db.prepare('pragma table_info(expenses_feishu_submissions)').all() as Array<{ name: string }>
    for (const column of ['approval_code', 'app_id', 'tenant_key']) {
      if (!submissionColumns.some((entry) => entry.name === column)) this.db.exec(`alter table expenses_feishu_submissions add column ${column} text not null default ''`)
    }
    if (!submissionColumns.some((column) => column.name === 'actor_username')) this.db.exec("alter table expenses_feishu_submissions add column actor_username text not null default ''")
    if (!submissionColumns.some((column) => column.name === 'actor_display_name')) this.db.exec("alter table expenses_feishu_submissions add column actor_display_name text not null default ''")
    if (!submissionColumns.some((column) => column.name === 'audit_status')) this.db.exec("alter table expenses_feishu_submissions add column audit_status text not null default 'pending'")
    if (!submissionColumns.some((column) => column.name === 'batch_title')) this.db.exec("alter table expenses_feishu_submissions add column batch_title text not null default ''")
    if (!submissionColumns.some((column) => column.name === 'total_amount_cents')) this.db.exec('alter table expenses_feishu_submissions add column total_amount_cents integer not null default 0')
    if (!submissionColumns.some((column) => column.name === 'invoice_count')) this.db.exec('alter table expenses_feishu_submissions add column invoice_count integer not null default 0')
    if (!submissionColumns.some((column) => column.name === 'connection_id')) this.db.exec("alter table expenses_feishu_submissions add column connection_id text not null default 'primary'")
    if (!submissionColumns.some((column) => column.name === 'connection_revision')) this.db.exec('alter table expenses_feishu_submissions add column connection_revision integer not null default 1')
    if (!submissionColumns.some((column) => column.name === 'connection_name')) this.db.exec("alter table expenses_feishu_submissions add column connection_name text not null default ''")
    if (!submissionColumns.some((column) => column.name === 'detail_pruned_at')) this.db.exec("alter table expenses_feishu_submissions add column detail_pruned_at text not null default ''")
    if (!submissionColumns.some((column) => column.name === 'feishu_user_id')) this.db.exec("alter table expenses_feishu_submissions add column feishu_user_id text not null default ''")
    if (!submissionColumns.some((column) => column.name === 'serial_number')) this.db.exec("alter table expenses_feishu_submissions add column serial_number text not null default ''")
    if (!submissionColumns.some((column) => column.name === 'return_task_id')) this.db.exec("alter table expenses_feishu_submissions add column return_task_id text not null default ''")
    if (!submissionColumns.some((column) => column.name === 'return_reason')) this.db.exec("alter table expenses_feishu_submissions add column return_reason text not null default ''")
    const revisionColumns = this.db.prepare('pragma table_info(expenses_feishu_revisions)').all() as Array<{ name: string }>
    if (!revisionColumns.some((column) => column.name === 'source_batch_id')) this.db.exec("alter table expenses_feishu_revisions add column source_batch_id text not null default ''")
    if (!revisionColumns.some((column) => column.name === 'batch_title')) this.db.exec("alter table expenses_feishu_revisions add column batch_title text not null default ''")
    if (!revisionColumns.some((column) => column.name === 'total_amount_cents')) this.db.exec('alter table expenses_feishu_revisions add column total_amount_cents integer not null default 0')
    if (!revisionColumns.some((column) => column.name === 'invoice_count')) this.db.exec('alter table expenses_feishu_revisions add column invoice_count integer not null default 0')
    if (!revisionColumns.some((column) => column.name === 'submitted_at')) this.db.exec("alter table expenses_feishu_revisions add column submitted_at text not null default ''")
    if (!revisionColumns.some((column) => column.name === 'form_sha256')) this.db.exec("alter table expenses_feishu_revisions add column form_sha256 text not null default ''")
    this.db.exec(`
      insert or ignore into expenses_feishu_connection_drafts_v2(
        connection_id,auth_user_id,name,approval_name,app_id,encrypted_app_secret,encrypted_verification_token,tenant_key,
        approval_code,approval_definition_id,oauth_redirect_url,enabled,submit_mode,fields_json,category_options_json,updated_at
      )
      select 'primary',auth_user_id,name,approval_name,app_id,encrypted_app_secret,encrypted_verification_token,tenant_key,
        approval_code,approval_definition_id,oauth_redirect_url,enabled,submit_mode,fields_json,category_options_json,updated_at
      from expenses_feishu_connection_drafts
      where not exists (select 1 from expenses_feishu_integration_migrations where key='connection-drafts-v2');
      insert or ignore into expenses_feishu_integration_migrations(key,applied_at)
      values('connection-drafts-v2',datetime('now'));
      insert or ignore into expenses_feishu_events_v2(
        id,connection_id,instance_code,applicant_feishu_user_id,event_status,status,attempts,error_message,created_at,updated_at
      )
      select id,'primary',instance_code,applicant_feishu_user_id,event_status,status,attempts,error_message,created_at,updated_at
      from expenses_feishu_events
      where not exists (select 1 from expenses_feishu_integration_migrations where key='events-v2');
      insert or ignore into expenses_feishu_integration_migrations(key,applied_at)
      values('events-v2',datetime('now'));
      update expenses_feishu_submissions
      set connection_name=coalesce((select name from expenses_feishu_connections where id=expenses_feishu_submissions.connection_id),'')
      where connection_name='';
    `)
    this.db.prepare("update expenses_feishu_submissions set status='failed', error_message='提交方式已切换为 OpenAPI，请重新提交', updated_at=? where status='awaiting_feishu'").run(this.timestamp())
    // New preparing rows cannot have crossed the remote-create boundary. Legacy
    // processing rows have no such proof and must remain conservatively locked.
    const preparing = this.db.prepare("select batch_id,owner_auth_user_id from expenses_feishu_submissions where status='preparing'").all() as Array<{ batch_id: string; owner_auth_user_id: string }>
    for (const submission of preparing) {
      this.repository.releaseBatchSubmissionUnknown(submission.batch_id, submission.owner_auth_user_id)
      this.repository.releaseBatchExport(submission.batch_id, submission.owner_auth_user_id)
    }
    this.db.prepare("update expenses_feishu_submissions set status='failed',error_message='提交准备已中断，请重新预览后提交',updated_at=? where status='preparing'").run(this.timestamp())
    this.db.prepare("update expenses_feishu_submissions set status='unknown', error_message='飞书提交结果待确认，请核对回执', updated_at=? where status='processing'").run(this.timestamp())
    this.db.prepare("update expenses_feishu_revisions set status='failed', error_message='服务重启时修订准备尚未完成，请重新进入退回审批', updated_at=? where status='copying'").run(this.timestamp())
    this.db.prepare("update expenses_feishu_revisions set status='unknown', error_message='服务重启时飞书重提结果尚未确认，为避免重复重提已锁定修改稿', updated_at=? where status='processing'").run(this.timestamp())
    const initialRecoveryRows = this.db.prepare("select * from expenses_feishu_submissions where status in ('unknown','submitted')").all() as unknown as SubmissionRow[]
    for (const submission of initialRecoveryRows) {
      const actor: ExpensesActor = { authUserId: submission.owner_auth_user_id, username: submission.actor_username, displayName: submission.actor_display_name, isPlatformAdmin: false }
      try {
        if (submission.status === 'unknown') this.repository.markBatchSubmissionUnknown(submission.batch_id, submission.owner_auth_user_id)
        else if (submission.audit_status !== 'complete') this.completeSubmissionAudit(submission, actor)
      } catch (error) { console.error('expenses.feishu_submission_startup_recovery_pending', errorText(error)) }
    }
    const recoveryRows = this.db.prepare(`select r.*,s.actor_username,s.actor_display_name
      from expenses_feishu_revisions r join expenses_feishu_submissions s on s.id=r.source_submission_id
      where r.status in ('unknown','submitted')`).all() as unknown as Array<RevisionRow & { actor_username: string; actor_display_name: string }>
    for (const revision of recoveryRows) {
      const actor: ExpensesActor = {
        authUserId: revision.owner_auth_user_id,
        username: revision.actor_username,
        displayName: revision.actor_display_name || revision.actor_username,
        isPlatformAdmin: false,
      }
      try {
        if (revision.status === 'submitted') {
          this.repository.recordBatchFeishuResubmission(
            revision.batch_id, revision.owner_auth_user_id, revision.source_submission_id,
            revision.instance_code, revision.task_id, actor, revision.connection_id,
          )
        } else this.repository.markBatchResubmissionUnknown(revision.batch_id, revision.owner_auth_user_id, actor)
      } catch (error) {
        console.error('expenses.feishu_revision_startup_recovery_pending', { revisionId: revision.id, message: errorText(error) })
      }
    }
    this.db.prepare("update expenses_feishu_events_v2 set status='failed', error_message='服务重启后等待安全重试', updated_at=? where status='processing'").run(this.timestamp())
  }

  close() { this.db.close() }
  private timestamp() { return (this.options.now?.() ?? new Date()).toISOString() }
  private writeAudit(actor: ExpensesActor, action: string, summary: string) {
    this.db.prepare('insert into expenses_audit_logs (id, actor_auth_user_id, actor_display_name, action, category_name, summary, created_at) values (?, ?, ?, ?, null, ?, ?)')
      .run(randomUUID(), actor.authUserId, actor.displayName, action, summary, this.timestamp())
  }
  private revisionForBatch(batchId: string, actor: ExpensesActor) {
    return this.db.prepare('select * from expenses_feishu_revisions where batch_id = ? and owner_auth_user_id = ?').get(batchId, actor.authUserId) as unknown as RevisionRow | undefined
  }
  private assertReturnedRevision(instance: Record<string, unknown>, revision: Pick<RevisionRow, 'approval_code' | 'instance_code' | 'task_id' | 'feishu_user_id'>) {
    if (text(instance.instance_code) && text(instance.instance_code) !== revision.instance_code) throw new HttpError(409, '飞书返回的审批实例不匹配')
    if (text(instance.approval_code) && text(instance.approval_code) !== revision.approval_code) throw new HttpError(409, '飞书审批定义不匹配')
    const returned = returnedTaskSnapshot(instance, revision.feishu_user_id)
    if (!returned || !returned.taskId || returned.taskId !== revision.task_id) throw new HttpError(409, '该审批已不处于退回本人修改状态，请刷新审批进展')
    return returned
  }
  private async revisionDirectory(batchId: string) {
    const storageRoot = resolve(this.options.storageDir ?? resolve(process.cwd(), 'data/uploads'))
    await mkdir(storageRoot, { recursive: true })
    const realRoot = await realpath(storageRoot)
    const directory = resolve(realRoot, batchId)
    const relativePath = relative(realRoot, directory)
    if (!relativePath || relativePath.startsWith('..') || isAbsolute(relativePath)) throw new HttpError(409, '退回修订存储目录无效')
    return { storageRoot: realRoot, directory }
  }
  private async assertRevisionSourceFile(storageRoot: string, sourcePath: string) {
    const info = await lstat(sourcePath).catch(() => undefined)
    if (!info?.isFile()) throw new HttpError(409, '原报销附件已缺失，无法创建可编辑修订')
    const realSource = await realpath(sourcePath)
    const relativePath = relative(storageRoot, realSource)
    if (!relativePath || relativePath.startsWith('..') || isAbsolute(relativePath)) throw new HttpError(409, '原报销附件不在当前存储目录，无法安全创建修订')
    return realSource
  }
  private async failRevisionPreparation(revision: RevisionRow, actor: ExpensesActor, error: unknown, createdDirectory?: string) {
    let removeCreatedDirectory = false
    try {
      const batch = this.repository.getBatch(revision.batch_id, actor.authUserId)
      if (!batch) removeCreatedDirectory = true
      else if (batch.status === 'copying') {
        this.repository.abortBatchRevision(revision.batch_id, actor)
        removeCreatedDirectory = true
      }
    } catch { /* Keep the directory when batch cleanup cannot prove it is safe. */ }
    if (createdDirectory && removeCreatedDirectory) await rm(createdDirectory, { recursive: true, force: true }).catch(() => undefined)
    this.db.exec('begin immediate')
    try {
      this.db.prepare("update expenses_feishu_revisions set status='failed',error_message=?,updated_at=? where id=?").run(errorText(error), this.timestamp(), revision.id)
      this.writeAudit(actor, 'feishu_revision_failed', `退回审批修订准备失败：${revision.id}`)
      this.db.exec('commit')
    } catch (auditError) {
      this.db.exec('rollback')
      console.error('expenses.feishu_revision_failure_audit_failed', errorText(auditError))
    }
  }
  async createRevision(sourceSubmissionId: string, actor: ExpensesActor): Promise<{ batchId: string }> {
    const submission = this.db.prepare("select * from expenses_feishu_submissions where id = ? and owner_auth_user_id = ? and status = 'submitted' and instance_code <> ''").get(sourceSubmissionId, actor.authUserId) as unknown as SubmissionRow | undefined
    if (!submission) throw new HttpError(404, '未找到本人可修改的飞书审批')
    const connection = this.connection(submission.connection_id, false)
    if (!connection || !connection.enabled) throw new HttpError(409, '原飞书连接已停用，不能重新提交')
    const identity = this.identity(actor.authUserId, connection.id)
    if (!identity) throw new HttpError(409, '请先恢复原飞书连接下的本人身份绑定')
    const instance = await this.api.getApprovalInstance(connection, submission.instance_code)
    if (text(instance.approval_code) && text(instance.approval_code) !== connection.approvalCode) throw new HttpError(409, '原审批流程与当前连接不匹配')
    const returned = returnedTaskSnapshot(instance, identity.feishuUserId)
    if (!returned?.taskId) throw new HttpError(409, '该审批没有退回到本人发起节点，不能创建修改稿')

    let revision = this.db.prepare('select * from expenses_feishu_revisions where source_submission_id = ? and task_id = ?').get(submission.id, returned.taskId) as unknown as RevisionRow | undefined
    if (revision?.owner_auth_user_id !== undefined && revision.owner_auth_user_id !== actor.authUserId) throw new HttpError(403, '不能修改其他人的退回审批')
    if (revision?.status === 'processing' || revision?.status === 'unknown' || revision?.status === 'submitted') throw new HttpError(409, '该退回审批已经重提或正在确认结果')
    const existingBatch = revision ? this.repository.getBatch(revision.batch_id, actor.authUserId) : undefined
    if (existingBatch?.status === 'draft') {
      if (revision!.status !== 'draft') this.db.prepare("update expenses_feishu_revisions set status='draft',error_message='',updated_at=? where id=?").run(this.timestamp(), revision!.id)
      return { batchId: revision!.batch_id }
    }
    if (revision?.status === 'copying') throw new HttpError(409, '该退回审批修订正在准备，请勿重复操作')

    let preparationStarted = false
    let createdDirectory: string | undefined
    try {
      if (revision) {
        if (existingBatch?.status === 'copying') this.repository.abortBatchRevision(revision.batch_id, actor)
        const retryBatchId = randomUUID()
        this.db.exec('begin immediate')
        try {
          this.db.prepare("update expenses_feishu_revisions set batch_id=?,status='copying',error_message='',serial_number=?,return_reason=?,updated_at=? where id=?").run(retryBatchId, returned.serialNumber, returned.returnReason, this.timestamp(), revision.id)
          this.writeAudit(actor, 'feishu_revision_retried', `重新准备退回审批修订：${revision.id}`)
          this.db.exec('commit')
        } catch (error) { this.db.exec('rollback'); throw error }
        preparationStarted = true
        revision = this.db.prepare('select * from expenses_feishu_revisions where id = ?').get(revision.id) as unknown as RevisionRow
      } else {
        const timestamp = this.timestamp()
        revision = {
          id: randomUUID(), source_submission_id: submission.id, source_batch_id: '', batch_id: randomUUID(), owner_auth_user_id: actor.authUserId,
          connection_id: connection.id, approval_code: connection.approvalCode, instance_code: submission.instance_code,
          task_id: returned.taskId, feishu_user_id: identity.feishuUserId, serial_number: returned.serialNumber,
          return_reason: returned.returnReason, batch_updated_at: '', form_sha256: '', batch_title: '', total_amount_cents: 0, invoice_count: 0,
          submitted_at: '', status: 'copying', error_message: '', created_at: timestamp, updated_at: timestamp,
        }
        this.db.exec('begin immediate')
        try {
          this.db.prepare(`insert into expenses_feishu_revisions(
            id,source_submission_id,source_batch_id,batch_id,owner_auth_user_id,connection_id,approval_code,instance_code,task_id,
            feishu_user_id,serial_number,return_reason,batch_updated_at,form_sha256,batch_title,total_amount_cents,invoice_count,submitted_at,
            status,error_message,created_at,updated_at
          ) values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
            revision.id, revision.source_submission_id, '', revision.batch_id, revision.owner_auth_user_id,
            revision.connection_id, revision.approval_code, revision.instance_code, revision.task_id,
            revision.feishu_user_id, revision.serial_number, revision.return_reason, '', '', '', 0, 0, '', revision.status, '', timestamp, timestamp,
          )
          this.writeAudit(actor, 'feishu_revision_reserved', `登记退回审批修订：${revision.id}`)
          this.db.exec('commit')
        } catch (error) {
          this.db.exec('rollback')
          const existing = this.db.prepare('select * from expenses_feishu_revisions where source_submission_id = ? and task_id = ?').get(submission.id, returned.taskId) as unknown as RevisionRow | undefined
          if (existing) return this.createRevision(sourceSubmissionId, actor)
          throw error
        }
        preparationStarted = true
      }

      const activeRevision = revision!
      const previousRevision = this.db.prepare("select batch_id from expenses_feishu_revisions where source_submission_id = ? and status = 'submitted' and id <> ? order by updated_at desc, id desc limit 1").get(submission.id, activeRevision.id) as { batch_id: string } | undefined
      const sourceBatchId = previousRevision?.batch_id || submission.batch_id
      this.db.prepare('update expenses_feishu_revisions set source_batch_id=? where id=?').run(sourceBatchId, activeRevision.id)
      activeRevision.source_batch_id = sourceBatchId
      const paths = await this.revisionDirectory(activeRevision.batch_id)
      await mkdir(paths.directory, { recursive: false })
      createdDirectory = paths.directory
      const prepared = this.repository.prepareBatchRevision(sourceBatchId, activeRevision.batch_id, paths.directory, {
        sourceSubmissionId: submission.id,
        connectionId: connection.id,
        serialNumber: returned.serialNumber,
        returnReason: returned.returnReason,
      }, actor)
      for (const copy of prepared.copies) {
        const sourcePath = await this.assertRevisionSourceFile(paths.storageRoot, copy.sourcePath)
        await copyFile(sourcePath, copy.destinationPath, fsConstants.COPYFILE_EXCL)
      }
      const batch = this.repository.finalizeBatchRevision(activeRevision.batch_id, actor)
      createdDirectory = undefined
      this.db.exec('begin immediate')
      try {
        this.db.prepare("update expenses_feishu_revisions set status='draft',batch_updated_at=?,error_message='',updated_at=? where id=?").run(batch.updated_at, this.timestamp(), activeRevision.id)
        this.writeAudit(actor, 'feishu_revision_created', `完成退回审批修订：${activeRevision.id}`)
        this.db.exec('commit')
      } catch (error) { this.db.exec('rollback'); throw error }
      return { batchId: activeRevision.batch_id }
    } catch (error) {
      if (preparationStarted && revision) await this.failRevisionPreparation(revision, actor, error, createdDirectory)
      throw error
    }
  }
  private activityMetadataFor(connection: FeishuConnection, instanceCode: string) {
    const now = Date.now()
    for (const [key, entry] of this.activityMetadataCache) if (entry.expiresAt <= now) this.activityMetadataCache.delete(key)
    const key = `${connection.id}:${connection.revision}:${instanceCode}`
    const cached = this.activityMetadataCache.get(key)
    if (cached?.value) return Promise.resolve(cached.value)
    if (cached?.inFlight) return cached.inFlight
    const inFlight = this.api.getApprovalInstance(connection, instanceCode).then(activityMetadata)
    this.activityMetadataCache.set(key, { expiresAt: now + 30_000, inFlight })
    while (this.activityMetadataCache.size > 300) {
      const oldestKey = this.activityMetadataCache.keys().next().value
      if (typeof oldestKey !== 'string') break
      this.activityMetadataCache.delete(oldestKey)
    }
    return inFlight.then((value) => {
      this.activityMetadataCache.delete(key)
      this.activityMetadataCache.set(key, { expiresAt: Date.now() + 30_000, value })
      return value
    }).catch((error: unknown) => {
      this.activityMetadataCache.delete(key)
      throw error
    })
  }
  private releaseSubmittedBatch(batchId: string, ownerAuthUserId: string, attempt = 0) {
    try { this.repository.releaseBatchExport(batchId, ownerAuthUserId) }
    catch (error) {
      if (attempt < 2) { const retry = setTimeout(() => this.releaseSubmittedBatch(batchId, ownerAuthUserId, attempt + 1), 250 * (attempt + 1)); retry.unref(); return }
      console.error('expenses.feishu_batch_release_failed', errorText(error))
    }
  }
  private completeSubmissionAudit(submission: SubmissionRow, actor: ExpensesActor) {
    try {
      this.repository.recordBatchFeishuSubmission(submission.batch_id, submission.owner_auth_user_id, submission.instance_code, actor, submission.connection_id)
      if (submission.audit_status !== 'complete') {
        this.db.prepare("update expenses_feishu_submissions set audit_status='complete', updated_at=? where id=?").run(this.timestamp(), submission.id)
        submission.audit_status = 'complete'
      }
      return true
    } catch (error) {
      console.error('expenses.feishu_submission_audit_pending', errorText(error))
      return false
    }
  }
  private encrypt(value: string) { const iv = randomBytes(12); const cipher = createCipheriv('aes-256-gcm', this.encryptionKey, iv); const encrypted = Buffer.concat([cipher.update(value, 'utf8'), cipher.final()]); return [iv.toString('base64url'), cipher.getAuthTag().toString('base64url'), encrypted.toString('base64url')].join('.') }
  private decrypt(value: string) { const [iv, tag, encrypted] = value.split('.'); if (!iv || !tag || !encrypted) throw new Error('飞书密钥数据损坏'); const decipher = createDecipheriv('aes-256-gcm', this.encryptionKey, Buffer.from(iv, 'base64url')); decipher.setAuthTag(Buffer.from(tag, 'base64url')); return Buffer.concat([decipher.update(Buffer.from(encrypted, 'base64url')), decipher.final()]).toString('utf8') }
  private requireAdmin(actor: ExpensesActor) { if (!actor.isPlatformAdmin) throw new HttpError(403, '仅平台管理员可以配置飞书集成') }
  private connectionRow(connectionId = CONNECTION_ID) { return this.db.prepare('select * from expenses_feishu_connections where id = ?').get(connectionId) as unknown as ConnectionRow | undefined }
  private connection(connectionId = CONNECTION_ID, required = true): FeishuConnection | null {
    const row = this.connectionRow(connectionId)
    if (!row) { if (required) throw new HttpError(409, '尚未配置飞书集成'); return null }
    const storedCategoryOptions = JSON.parse(row.category_options_json) as Record<string, string>
    const currentCategories = new Set(this.repository.effectiveRules().categories.map((category) => category.name))
    const categoryOptions = Object.fromEntries(Object.entries(storedCategoryOptions).filter(([category]) => currentCategories.has(category)))
    return { id: row.id, name: row.name, approvalName: row.approval_name, appId: row.app_id, appSecret: this.decrypt(row.encrypted_app_secret), hasAppSecret: true, verificationToken: row.encrypted_verification_token ? this.decrypt(row.encrypted_verification_token) : '', hasVerificationToken: Boolean(row.encrypted_verification_token), tenantKey: row.tenant_key, approvalCode: row.approval_code, approvalDefinitionId: row.approval_definition_id, oauthRedirectUrl: row.oauth_redirect_url, enabled: Boolean(row.enabled), submitMode: row.submit_mode, fields: JSON.parse(row.fields_json) as FeishuFieldMapping, categoryOptions, revision: row.revision, updatedAt: row.updated_at }
  }
  private connections() {
    return (this.db.prepare('select id from expenses_feishu_connections order by case when id=? then 0 else 1 end, updated_at desc, id').all(CONNECTION_ID) as Array<{ id: string }>).map((row) => this.connection(row.id)!)
  }
  private publicConnection(connection: FeishuConnection | null) { if (!connection) return null; return { id: connection.id, name: connection.name, approvalName: connection.approvalName, appId: connection.appId, hasAppSecret: connection.hasAppSecret, hasVerificationToken: connection.hasVerificationToken, tenantKey: connection.tenantKey, approvalCode: connection.approvalCode, approvalDefinitionId: connection.approvalDefinitionId, oauthRedirectUrl: connection.oauthRedirectUrl, enabled: connection.enabled, submitMode: connection.submitMode, fields: connection.fields, categoryOptions: connection.categoryOptions, revision: connection.revision, updatedAt: connection.updatedAt } }
  private connectionDraft(actor: ExpensesActor, connectionId = CONNECTION_ID): FeishuConnectionDraft | null {
    this.requireAdmin(actor)
    const row = this.db.prepare('select * from expenses_feishu_connection_drafts_v2 where connection_id = ? and auth_user_id = ?').get(connectionId, actor.authUserId) as unknown as ConnectionDraftRow | undefined
    if (!row) return null
    return {
      id: row.connection_id,
      name: row.name, approvalName: row.approval_name, appId: row.app_id, appSecretConfigured: Boolean(row.encrypted_app_secret), verificationTokenConfigured: Boolean(row.encrypted_verification_token), tenantKey: row.tenant_key,
      approvalCode: row.approval_code, approvalDefinitionId: row.approval_definition_id, oauthRedirectUrl: row.oauth_redirect_url, enabled: Boolean(row.enabled), submitMode: row.submit_mode,
      fields: JSON.parse(row.fields_json) as FeishuFieldMapping,
      categoryOptions: JSON.parse(row.category_options_json) as Record<string, string>, updatedAt: row.updated_at,
    }
  }
  private connectionDrafts(actor: ExpensesActor) {
    this.requireAdmin(actor)
    return (this.db.prepare('select connection_id from expenses_feishu_connection_drafts_v2 where auth_user_id = ? order by updated_at desc, connection_id').all(actor.authUserId) as Array<{ connection_id: string }>).map((row) => this.connectionDraft(actor, row.connection_id)!)
  }
  private definitionConnection(actor: ExpensesActor, connectionId = CONNECTION_ID) {
    this.requireAdmin(actor)
    const existing = this.connection(connectionId, false)
    const draft = this.connectionDraft(actor, connectionId)
    if (!draft && !existing) throw new HttpError(409, '请先填写 App ID、App Secret 和 Approval Code')
    const draftSecretRow = this.db.prepare('select encrypted_app_secret, encrypted_verification_token from expenses_feishu_connection_drafts_v2 where connection_id = ? and auth_user_id = ?').get(connectionId, actor.authUserId) as { encrypted_app_secret: string; encrypted_verification_token: string } | undefined
    const appSecret = draftSecretRow?.encrypted_app_secret ? this.decrypt(draftSecretRow.encrypted_app_secret) : existing?.appSecret ?? ''
    const verificationToken = draftSecretRow?.encrypted_verification_token ? this.decrypt(draftSecretRow.encrypted_verification_token) : existing?.verificationToken ?? ''
    if (!appSecret) throw new HttpError(400, '请先填写 App Secret')
    if (draft) return { ...draft, id: connectionId, appSecret, hasAppSecret: true, verificationToken, hasVerificationToken: Boolean(verificationToken), revision: existing?.revision ?? 1, updatedAt: draft.updatedAt }
    return existing!
  }
  private resolveDefaultConnection(authUserId: string) {
    const saved = this.db.prepare('select connection_id from expenses_feishu_user_defaults where auth_user_id=?').get(authUserId) as { connection_id: string } | undefined
    if (saved) {
      const usable = this.db.prepare(`select 1 from expenses_feishu_connections c
        join expenses_feishu_identity_links i on i.connection_id=c.id and i.auth_user_id=?
        where c.id=? and c.enabled=1`).get(authUserId, saved.connection_id)
      if (usable) return { connectionId: saved.connection_id, resolution: 'saved' as const }
    }
    const eligible = this.db.prepare(`select c.id from expenses_feishu_connections c
      join expenses_feishu_identity_links i on i.connection_id=c.id and i.auth_user_id=?
      where c.enabled=1 order by c.id`).all(authUserId) as Array<{ id: string }>
    if (eligible.length !== 1) {
      return {
        connectionId: '',
        resolution: eligible.length ? 'selection_required' as const : 'unavailable' as const,
      }
    }
    const connectionId = eligible[0]!.id
    this.db.prepare(`insert into expenses_feishu_user_defaults(auth_user_id,connection_id,updated_at) values(?,?,?)
      on conflict(auth_user_id) do update set connection_id=excluded.connection_id,updated_at=excluded.updated_at`
    ).run(authUserId, connectionId, this.timestamp())
    return {
      connectionId,
      resolution: saved ? 'auto_repaired' as const : 'auto_assigned' as const,
    }
  }
  setDefaultConnection(connectionIdInput: unknown, actor: ExpensesActor) {
    const connectionId = stableConnectionId(connectionIdInput, false)
    const usable = this.db.prepare(`select 1 from expenses_feishu_connections c
      join expenses_feishu_identity_links i on i.connection_id=c.id and i.auth_user_id=?
      where c.id=? and c.enabled=1`).get(actor.authUserId, connectionId)
    if (!usable) throw new HttpError(409, '只能把已启用且已绑定身份的飞书连接设为默认')
    this.db.prepare(`insert into expenses_feishu_user_defaults(auth_user_id,connection_id,updated_at) values(?,?,?)
      on conflict(auth_user_id) do update set connection_id=excluded.connection_id,updated_at=excluded.updated_at`
    ).run(actor.authUserId, connectionId, this.timestamp())
    return { defaultConnectionId: connectionId }
  }
  getStatus(actor: ExpensesActor) {
    const connections = this.connections()
    const identities = connections.flatMap((connection) => {
      const identity = this.identity(actor.authUserId, connection.id)
      return identity ? [identity] : []
    })
    const eventSync = actor.isPlatformAdmin && connections.length ? this.db.prepare(`select
      sum(case when status in ('pending','preparing','processing','unknown','failed') then 1 else 0 end) as pending,
      sum(case when status='dead_letter' then 1 else 0 end) as failed
      from expenses_feishu_events_v2`).get() as { pending: number | null; failed: number | null } : null
    const safeConnections = actor.isPlatformAdmin
      ? connections.map((connection) => this.publicConnection(connection))
      : connections.filter((connection) => connection.enabled).map((connection) => ({ id: connection.id, name: connection.name, approvalName: connection.approvalName, submitMode: connection.submitMode, enabled: true }))
    const eligibleConnections = connections.filter((connection) => connection.enabled && identities.some((identity) => identity.connectionId === connection.id))
      .map((connection) => ({ id: connection.id, name: connection.name, submitMode: connection.submitMode }))
    const defaultConnection = this.resolveDefaultConnection(actor.authUserId)
    return {
      connections: safeConnections,
      connectionDrafts: actor.isPlatformAdmin ? this.connectionDrafts(actor) : undefined,
      identities,
      defaultConnectionId: defaultConnection.connectionId,
      defaultConnectionResolution: defaultConnection.resolution,
      eligibleConnections,
      eventSync: eventSync ? { pending: eventSync.pending ?? 0, failed: eventSync.failed ?? 0 } : undefined,
    }
  }
  setupStatus(actor: ExpensesActor) {
    const defaultConnection = this.resolveDefaultConnection(actor.authUserId)
    const defaultConnectionId = defaultConnection.connectionId
    const connection = defaultConnectionId ? this.connection(defaultConnectionId, false) : null
    const identity = connection ? this.identity(actor.authUserId, connection.id) : null
    const eligibleConnections = this.connections().flatMap((candidate) => {
      if (!candidate.enabled || !this.identity(actor.authUserId, candidate.id)) return []
      return [{ id: candidate.id, name: candidate.name, submitMode: candidate.submitMode }]
    })
    const receiptAccount = this.db.prepare('select encrypted_value, updated_at from expenses_feishu_receipt_accounts where auth_user_id = ?').get(actor.authUserId) as { encrypted_value: string; updated_at: string } | undefined
    let receiptAccountConfigured = false
    if (receiptAccount?.encrypted_value) {
      try {
        receiptAccountConfigured = Boolean(this.decrypt(receiptAccount.encrypted_value).trim())
      } catch {
        receiptAccountConfigured = false
      }
    }
    const connectionConfigured = Boolean(connection?.enabled)
    const identityConfigured = Boolean(identity)
    return {
      ready: eligibleConnections.length > 0,
      defaultConnectionId,
      defaultConnectionResolution: defaultConnection.resolution,
      eligibleConnections,
      connectionConfigured,
      identityConfigured,
      receiptAccountConfigured,
      identity: identity ? {
        feishuUserName: identity.feishuUserName,
        adminManaged: identity.adminManaged,
      } : null,
      receiptAccountUpdatedAt: receiptAccountConfigured ? receiptAccount?.updated_at ?? '' : '',
    }
  }
  assertUserSetupReady(actor: ExpensesActor) {
    const status = this.setupStatus(actor)
    if (!status.ready) {
      if (!this.connections().some((connection) => connection.enabled)) throw new HttpError(409, 'Expenses 飞书报销流程尚未配置或已停用，请联系管理员')
      throw new HttpError(409, '请先绑定飞书账号后再使用报销工作台')
    }
    return status
  }

  saveConnectionDraft(value: unknown, actor: ExpensesActor) {
    this.requireAdmin(actor)
    const input = connectionDraftInput(value)
    const connectionId = stableConnectionId(input.id)
    const current = this.connectionDraft(actor, connectionId)
    const appSecret = text(input.appSecret) || (current?.appSecretConfigured
      ? this.decrypt((this.db.prepare('select encrypted_app_secret from expenses_feishu_connection_drafts_v2 where connection_id = ? and auth_user_id = ?').get(connectionId, actor.authUserId) as { encrypted_app_secret: string }).encrypted_app_secret)
      : '')
    const verificationToken = text(input.verificationToken) || (current?.verificationTokenConfigured
      ? this.decrypt((this.db.prepare('select encrypted_verification_token from expenses_feishu_connection_drafts_v2 where connection_id = ? and auth_user_id = ?').get(connectionId, actor.authUserId) as { encrypted_verification_token: string }).encrypted_verification_token)
      : '')
    const timestamp = this.timestamp()
    this.db.prepare(`insert into expenses_feishu_connection_drafts_v2(connection_id,auth_user_id,name,approval_name,app_id,encrypted_app_secret,encrypted_verification_token,tenant_key,approval_code,approval_definition_id,oauth_redirect_url,enabled,submit_mode,fields_json,category_options_json,updated_at)
      values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) on conflict(connection_id,auth_user_id) do update set name=excluded.name,approval_name=excluded.approval_name,app_id=excluded.app_id,encrypted_app_secret=excluded.encrypted_app_secret,encrypted_verification_token=excluded.encrypted_verification_token,tenant_key=excluded.tenant_key,approval_code=excluded.approval_code,approval_definition_id=excluded.approval_definition_id,oauth_redirect_url=excluded.oauth_redirect_url,enabled=excluded.enabled,submit_mode=excluded.submit_mode,fields_json=excluded.fields_json,category_options_json=excluded.category_options_json,updated_at=excluded.updated_at`
    ).run(connectionId, actor.authUserId, text(input.name), text(input.approvalName), text(input.appId), appSecret ? this.encrypt(appSecret) : '', verificationToken ? this.encrypt(verificationToken) : '', text(input.tenantKey), text(input.approvalCode), text(input.approvalDefinitionId), text(input.oauthRedirectUrl), input.enabled === false ? 0 : 1, input.submitMode === 'automatic' ? 'automatic' : 'review', JSON.stringify(input.fields ?? {}), JSON.stringify(input.categoryOptions ?? {}), timestamp)
    return this.connectionDraft(actor, connectionId)!
  }
  deleteConnectionDraft(connectionIdInput: unknown, actor: ExpensesActor) {
    this.requireAdmin(actor)
    const connectionId = stableConnectionId(connectionIdInput, false)
    const result = this.db.prepare('delete from expenses_feishu_connection_drafts_v2 where connection_id = ? and auth_user_id = ?').run(connectionId, actor.authUserId)
    if (!result.changes) throw new HttpError(404, '飞书主体草稿不存在或已删除')
    if (connectionId === CONNECTION_ID) this.db.prepare('delete from expenses_feishu_connection_drafts where auth_user_id = ?').run(actor.authUserId)
    return { deleted: connectionId }
  }
  saveConnection(input: FeishuConnectionInput, actor: ExpensesActor) {
    this.requireAdmin(actor)
    const connectionId = stableConnectionId(input.id)
    const existing = this.connection(connectionId, false)
    const draftSecretRow = this.db.prepare('select encrypted_app_secret, encrypted_verification_token from expenses_feishu_connection_drafts_v2 where connection_id = ? and auth_user_id = ?').get(connectionId, actor.authUserId) as { encrypted_app_secret: string; encrypted_verification_token: string } | undefined
    const appSecret = text(input.appSecret) || (draftSecretRow?.encrypted_app_secret ? this.decrypt(draftSecretRow.encrypted_app_secret) : '') || existing?.appSecret || ''
    const verificationToken = text(input.verificationToken) || (draftSecretRow?.encrypted_verification_token ? this.decrypt(draftSecretRow.encrypted_verification_token) : '') || existing?.verificationToken || ''
    const fields = input.fields
    if (!text(input.name) || !text(input.appId) || !appSecret || !text(input.approvalCode) || !text(input.oauthRedirectUrl)) throw new HttpError(400, '请完整填写飞书连接信息')
    const requiredFields: Array<Exclude<keyof FeishuFieldMapping, 'company'>> = ['reason', 'details', 'detailType', 'detailContent', 'detailDate', 'detailAmount', 'account', 'attachments']
    if (!fields || requiredFields.some((key) => !text(fields[key]))) throw new HttpError(400, '请完整填写飞书审批控件 ID')
    let redirect: URL
    try { redirect = new URL(input.oauthRedirectUrl) } catch { throw new HttpError(400, 'OAuth 回调地址无效') }
    if (redirect.protocol !== 'https:' && !['127.0.0.1', 'localhost'].includes(redirect.hostname)) throw new HttpError(400, 'OAuth 回调地址必须使用 HTTPS')
    const currentCategories = new Set(this.repository.effectiveRules().categories.map((category) => category.name))
    const categoryOptions: Record<string, string> = {}
    for (const [rawCategory, rawOptionId] of Object.entries(input.categoryOptions ?? {})) {
      const category = rawCategory.trim()
      const optionId = text(rawOptionId)
      if (currentCategories.has(category) && optionId) categoryOptions[category] = optionId
    }
    assertOneToOneCategoryOptions(categoryOptions)
    assertCompleteCategoryOptions(categoryOptions, [...currentCategories])
    const timestamp = this.timestamp()
    this.db.exec('begin immediate')
    try {
      this.db.prepare(`insert into expenses_feishu_connections(id,name,approval_name,app_id,encrypted_app_secret,encrypted_verification_token,tenant_key,approval_code,approval_definition_id,oauth_redirect_url,enabled,submit_mode,fields_json,category_options_json,revision,updated_at)
        values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) on conflict(id) do update set name=excluded.name,approval_name=excluded.approval_name,app_id=excluded.app_id,encrypted_app_secret=excluded.encrypted_app_secret,encrypted_verification_token=excluded.encrypted_verification_token,tenant_key=excluded.tenant_key,approval_code=excluded.approval_code,approval_definition_id=excluded.approval_definition_id,oauth_redirect_url=excluded.oauth_redirect_url,enabled=excluded.enabled,submit_mode=excluded.submit_mode,fields_json=excluded.fields_json,category_options_json=excluded.category_options_json,revision=expenses_feishu_connections.revision+1,updated_at=excluded.updated_at`
      ).run(connectionId, text(input.name), text(input.approvalName), text(input.appId), this.encrypt(appSecret), verificationToken ? this.encrypt(verificationToken) : '', text(input.tenantKey), text(input.approvalCode), text(input.approvalDefinitionId), text(input.oauthRedirectUrl), input.enabled === false ? 0 : 1, input.submitMode === 'automatic' ? 'automatic' : 'review', JSON.stringify(fields), JSON.stringify(categoryOptions), 1, timestamp)
      this.db.prepare('delete from expenses_feishu_connection_drafts_v2 where connection_id = ? and auth_user_id = ?').run(connectionId, actor.authUserId)
      if (connectionId === CONNECTION_ID) this.db.prepare('delete from expenses_feishu_connection_drafts where auth_user_id = ?').run(actor.authUserId)
      this.db.exec('commit')
    } catch (error) { this.db.exec('rollback'); throw error }
    return this.publicConnection(this.connection(connectionId))
  }
  private validateDefinition(connection: FeishuConnection, definition: Record<string, unknown>, accountOptionId = '') {
    assertOneToOneCategoryOptions(connection.categoryOptions)
    assertCompleteCategoryOptions(connection.categoryOptions, this.repository.effectiveRules().categories.map((category) => category.name))
    const widgets = definitionObjects(definition)
    const byId = new Map<string, Record<string, unknown>>()
    for (const widget of widgets) { const id = text(widget.id); if (id && text(widget.type) && !byId.has(id)) byId.set(id, widget) }
    const fields = { ...connection.fields }
    if (!byId.has(fields.account)) {
      const replacementAccounts = definitionFormWidgets(definition).filter((widget) =>
        text(widget.type) === 'textarea' && text(widget.name) === '报销款收款账户'
      )
      if (replacementAccounts.length === 1) fields.account = text(replacementAccounts[0]!.id)
    }
    assertSupportedAccountWidget(byId.get(fields.account))
    const expected: Array<[keyof FeishuFieldMapping, string[]]> = [
      ['reason', ['textarea', 'input']], ['details', ['fieldList']], ['detailType', ['radio', 'radioV2']],
      ['detailContent', ['input', 'textarea']], ['detailDate', ['date']], ['detailAmount', ['amount', 'number']],
      ['account', ['textarea', 'input', 'radio', 'radioV2']], ['attachments', ['attachment', 'attachmentV2']],
    ]
    const missing: string[] = []; const wrongType: string[] = []
    const widgetTypes = {} as Record<keyof FeishuFieldMapping, string>
    for (const [key, types] of expected) { const widget = byId.get(text(fields[key])); const actual = text(widget?.type); if (!widget) missing.push(key); else if (!types.includes(actual)) wrongType.push(`${key}=${actual || '未知'}`); else widgetTypes[key] = actual }
    if (text(fields.company)) {
      const namedCompanyWidgets = definitionFormWidgets(definition).filter((widget) => text(widget.name) === '所属公司')
      if (namedCompanyWidgets.length > 1) throw new HttpError(409, '审批定义中存在多个“所属公司”控件，请确认流程定义')
      const companyWidget = definitionFormWidgets(definition).find((widget) => text(widget.id) === fields.company)
      const companyType = text(companyWidget?.type)
      if (!companyWidget) missing.push('company')
      else if (text(companyWidget.name) !== '所属公司') wrongType.push(`company=名称“${text(companyWidget.name) || '未知'}”`)
      else if (!['radio', 'radioV2'].includes(companyType)) wrongType.push(`company=${companyType || '未知'}`)
      else widgetTypes.company = companyType
    }
    if (missing.length) throw new HttpError(409, `审批定义中找不到以下控件：${missing.join('、')}`)
    if (wrongType.length) throw new HttpError(409, `审批控件类型不匹配：${wrongType.join('、')}`)
    const detailWidget = byId.get(fields.details)!
    const detailSerialized = JSON.stringify(detailWidget)
    const misplacedDetails = (['detailType', 'detailContent', 'detailDate', 'detailAmount'] as const).filter((key) => !detailSerialized.includes(fields[key]))
    if (misplacedDetails.length) throw new HttpError(409, `以下控件不属于已配置的费用明细：${misplacedDetails.join('、')}`)
    const detailTypeOptions = new Map(widgetOptionChoices(byId.get(fields.detailType)).map((option) => [option.value, option.label]))
    const missingCategoryOptions = Object.entries(connection.categoryOptions).filter(([, optionId]) => !detailTypeOptions.has(optionId)).map(([category]) => category)
    if (missingCategoryOptions.length) throw new HttpError(409, `审批定义中找不到以下报销类型选项：${missingCategoryOptions.join('、')}`)
    if (accountOptionId && ['radio', 'radioV2'].includes(widgetTypes.account) && !widgetOptionChoices(byId.get(fields.account)).some((option) => option.value === accountOptionId)) throw new HttpError(409, '审批定义中找不到当前用户配置的收款账户选项')
    const categoryOptionLabels = Object.fromEntries(Object.entries(connection.categoryOptions).map(([category, optionId]) => [category, detailTypeOptions.get(optionId)!]))
    return { fields, widgetTypes, categoryOptionLabels, connectRequirements: connectRequirements(definition, fields.details, fields.detailType) }
  }
  async verifyConnection(actor: ExpensesActor, connectionIdInput: unknown = CONNECTION_ID) {
    this.requireAdmin(actor)
    const connection = this.connection(stableConnectionId(connectionIdInput))!
    const definition = await this.api.getApprovalDefinition(connection)
    this.validateDefinition(connection, definition)
    return { ok: true, approvalCode: connection.approvalCode, definitionName: approvalDefinitionName(definition), checkedFields: Object.keys(connection.fields).length, checkedCategoryOptions: Object.keys(connection.categoryOptions).length }
  }
  async readDefinition(actor: ExpensesActor, connectionIdInput: unknown = CONNECTION_ID) {
    const connection = this.definitionConnection(actor, stableConnectionId(connectionIdInput))
    const definition = await this.api.getApprovalDefinition(connection)
    const detailWidget = hasTopLevelWidgetType(definition, connection.fields.details, ['fieldList'])
      ? widgetById(definition, connection.fields.details)!
      : pickTopLevelWidget(definition, ['fieldList'], ['费用明细', '明细'], '费用明细')
    const namedCompanyWidgets = definitionFormWidgets(definition).filter((widget) => text(widget.name) === '所属公司')
    if (namedCompanyWidgets.length > 1) throw new HttpError(409, '审批定义中存在多个“所属公司”控件，请确认流程定义')
    const companyWidget = namedCompanyWidgets[0]
    if (companyWidget && !['radio', 'radioV2'].includes(text(companyWidget.type))) throw new HttpError(409, `“所属公司”控件类型暂不支持自动选择：${text(companyWidget.type) || '未知'}`)
    const fields: FeishuFieldMapping = {
      company: companyWidget ? text(companyWidget.id) : '',
      reason: hasTopLevelWidgetType(definition, connection.fields.reason, ['textarea', 'input']) ? connection.fields.reason : pickTopLevelWidget(definition, ['textarea', 'input'], ['报销事由', '事由', '费用原因', '原因'], '报销事由').id as string,
      details: detailWidget.id as string,
      detailType: hasWidgetType(detailWidget, connection.fields.detailType, ['radio', 'radioV2']) ? connection.fields.detailType : pickWidget(detailWidget, ['radio', 'radioV2'], ['报销类型', '费用类型', '类型'], '明细 / 报销类型').id as string,
      detailContent: hasWidgetType(detailWidget, connection.fields.detailContent, ['input', 'textarea']) ? connection.fields.detailContent : pickWidget(detailWidget, ['input', 'textarea'], ['内容', '项目', '说明'], '明细 / 内容').id as string,
      detailDate: hasWidgetType(detailWidget, connection.fields.detailDate, ['date']) ? connection.fields.detailDate : pickWidget(detailWidget, ['date'], ['日期', '时间'], '明细 / 日期').id as string,
      detailAmount: hasWidgetType(detailWidget, connection.fields.detailAmount, ['amount', 'number']) ? connection.fields.detailAmount : pickWidget(detailWidget, ['amount', 'number'], ['金额', '费用'], '明细 / 金额', ['金额']).id as string,
      account: hasTopLevelWidgetType(definition, connection.fields.account, ['textarea', 'input', 'account', 'radio', 'radioV2']) ? connection.fields.account : pickTopLevelWidget(definition, ['textarea', 'input', 'account', 'radio', 'radioV2'], ['报销款收款账户', '收款账户', '收款账号', '收款信息', '收款方式', '银行卡', '银行', '卡号', '账号', '账户'], '报销款收款账户').id as string,
      attachments: hasTopLevelWidgetType(definition, connection.fields.attachments, ['attachment', 'attachmentV2']) ? connection.fields.attachments : pickTopLevelWidget(definition, ['attachment', 'attachmentV2'], ['附件', '发票', '凭证'], '附件').id as string,
    }
    const categoryChoices = widgetOptionChoices(widgetById(detailWidget, fields.detailType))
    const accountWidget = widgetById(definition, fields.account)
    assertSupportedAccountWidget(accountWidget)
    const accountChoices = widgetOptionChoices(accountWidget)
    const companyChoices = widgetOptionChoices(companyWidget)
    const categories = this.repository.effectiveRules().categories.map((category) => category.name)
    return { ok: true, approvalCode: connection.approvalCode, definitionName: approvalDefinitionName(definition), fields, categoryOptions: categoryOptionMap(categories, categoryChoices, connection.categoryOptions), categoryChoices, accountChoices, accountWidgetType: text(accountWidget?.type), companyChoices, companyWidgetType: text(companyWidget?.type) }
  }
  async subscribeApproval(actor: ExpensesActor, connectionIdInput: unknown = CONNECTION_ID) { this.requireAdmin(actor); const connection = this.connection(stableConnectionId(connectionIdInput))!; if (!connection.verificationToken) throw new HttpError(400, '请先填写并保存飞书 Verification Token'); await this.api.subscribeApproval(connection); return { ok: true, approvalCode: connection.approvalCode } }
  async availableOptions(actor: ExpensesActor, connectionIdInput: unknown = CONNECTION_ID) { const connection = this.connection(stableConnectionId(connectionIdInput))!; if (!connection.enabled) throw new HttpError(409, '飞书集成已停用'); const definition = await this.api.getApprovalDefinition(connection); const accountWidget = widgetById(definition, connection.fields.account); return { connectionId: connection.id, accountOptions: widgetOptionChoices(accountWidget), accountWidgetType: text(accountWidget?.type), categoryOptions: widgetOptionChoices(widgetById(definition, connection.fields.detailType)), actorAuthUserId: actor.authUserId } }
  private identityFromRow(row: IdentityRow): FeishuIdentityLink { return { connectionId: row.connection_id, authUserId: row.auth_user_id, feishuUserId: row.feishu_user_id, feishuUserName: row.feishu_user_name, accountOptionId: row.account_option_id, adminManaged: Boolean(row.admin_managed), updatedAt: row.updated_at } }
  identity(authUserId: string, connectionId = CONNECTION_ID) {
    const row = this.db.prepare('select * from expenses_feishu_identity_links where connection_id = ? and auth_user_id = ?').get(connectionId, authUserId) as unknown as IdentityRow | undefined
    if (this.sharedProjectionReady) {
      const shared=this.db.prepare('select * from expenses_shared_identity_projection where connection_id=? and auth_user_id=?').get(connectionId,authUserId) as {tenant_key:string;app_id:string;user_id:string;status:string}|undefined
      const current=this.connectionRow(connectionId)
      if (shared && (!this.sharedIdentityValidated || shared.status!=='active' || shared.tenant_key!==current?.tenant_key || shared.app_id!==current?.app_id || shared.user_id!==row?.feishu_user_id)) return null
    }
    return row ? this.identityFromRow(row) : null
  }
  sharedIdentityConnections(): IdentityConnection[] {
    return this.connections().filter(c=>Boolean(c.tenantKey)).map(c=>({module:'expenses',connectionId:c.id,tenantKey:c.tenantKey!,appId:c.appId,name:c.name,enabled:c.enabled}))
  }
  selfBindingCapability(authUserId: string, connectionId: string) {
    const connection = this.connectionRow(connectionId)
    if (!connection?.enabled) return { selfBindAllowed: false, reason: 'unavailable' as const }
    // The shared projection can hide a legacy row after revocation. Ownership remains
    // authoritative even then: a user must not replace an administrator's mapping.
    return this.isAdminManagedIdentity(authUserId, connectionId) ? { selfBindAllowed: false, reason: 'admin_managed' as const } : { selfBindAllowed: true as const }
  }
  private isAdminManagedIdentity(authUserId: string, connectionId: string) {
    const row = this.db.prepare('select admin_managed from expenses_feishu_identity_links where connection_id = ? and auth_user_id = ?').get(connectionId, authUserId) as { admin_managed: number } | undefined
    return Boolean(row?.admin_managed)
  }
  async synchronizeSharedIdentity(actor: ExpensesActor, cookie: string, bridge: IdentityBridge) {
    const connections=this.sharedIdentityConnections(), resolved=await bridge.resolve(cookie,connections)
    this.sharedIdentityValidated=true
    if (!this.sharedProjectionReady) {
      this.db.exec(`create table if not exists expenses_shared_identity_projection (
        connection_id text not null,auth_user_id text not null,tenant_key text not null,app_id text not null,
        user_id text not null,status text not null,version integer not null,primary key(connection_id,auth_user_id))`)
      this.sharedProjectionReady=true
    }
    this.db.exec('begin immediate')
    try {
      for (const c of connections) {
        const result=resolved.find(r=>r.connectionId===c.connectionId)
        if (!result) throw new HttpError(503,'共享身份响应不完整，请重试')
        const global=result.identity
        const prior=this.db.prepare('select 1 from expenses_shared_identity_projection where connection_id=? and auth_user_id=?').get(c.connectionId,actor.authUserId)
        if (!global && !prior) continue
        if (global && (global.authUserId!==actor.authUserId || global.tenantKey!==c.tenantKey)) throw new HttpError(409,'共享身份组织或账号不匹配')
        let status=global?.status==='active'&&c.enabled?'active':'blocked'
        const local=this.db.prepare('select * from expenses_feishu_identity_links where connection_id=? and auth_user_id=?').get(c.connectionId,actor.authUserId) as unknown as IdentityRow|undefined
        const claimed=global?this.db.prepare('select auth_user_id from expenses_feishu_identity_links where connection_id=? and feishu_user_id=?').get(c.connectionId,global.userId) as {auth_user_id:string}|undefined:undefined
        if (global && ((local && local.feishu_user_id!==global.userId) || (claimed && claimed.auth_user_id!==actor.authUserId))) status='blocked'
        this.db.prepare(`insert into expenses_shared_identity_projection values(?,?,?,?,?,?,?) on conflict(connection_id,auth_user_id) do update set
          tenant_key=excluded.tenant_key,app_id=excluded.app_id,user_id=excluded.user_id,status=excluded.status,version=excluded.version`).run(c.connectionId,actor.authUserId,c.tenantKey,c.appId,global?.userId??'',status,global?.version??0)
        if (status==='active' && global && !local) {
          this.db.prepare(`insert into expenses_feishu_identity_links(connection_id,auth_user_id,feishu_user_id,feishu_user_name,account_option_id,updated_at) values(?,?,?,?,?,?)`).run(c.connectionId,actor.authUserId,global.userId,global.displayName,'',this.timestamp())
          this.db.prepare('insert into expenses_audit_logs(id,actor_auth_user_id,actor_display_name,action,category_name,summary,created_at) values(?,?,?,?,?,?,?)').run(randomUUID(),actor.authUserId,actor.displayName,'shared_feishu_identity_applied',c.connectionId,'使用已验证的共享飞书身份',this.timestamp())
        }
      }
      this.db.exec('commit')
    } catch(error) {this.db.exec('rollback');throw error}
  }
  receiptAccountSetting(actor: ExpensesActor) {
    const row = this.db.prepare('select * from expenses_feishu_receipt_accounts where auth_user_id = ?').get(actor.authUserId) as unknown as ReceiptAccountRow | undefined
    if (!row) return { value: RECEIPT_ACCOUNT_TEMPLATE, configured: false, updatedAt: '' }
    try { return { value: this.decrypt(row.encrypted_value), configured: true, updatedAt: row.updated_at } }
    catch { throw new HttpError(409, '已保存的收款账户无法解密，请重新填写') }
  }
  updateReceiptAccountSetting(value: unknown, actor: ExpensesActor) {
    const normalized = normalizedReceiptAccount(value)
    const timestamp = this.timestamp()
    this.db.exec('begin immediate')
    try {
      this.db.prepare(`insert into expenses_feishu_receipt_accounts(auth_user_id,encrypted_value,updated_at) values(?,?,?)
        on conflict(auth_user_id) do update set encrypted_value=excluded.encrypted_value,updated_at=excluded.updated_at`
      ).run(actor.authUserId, this.encrypt(normalized), timestamp)
      this.db.prepare('insert into expenses_audit_logs (id, actor_auth_user_id, actor_display_name, action, category_name, summary, created_at) values (?, ?, ?, ?, ?, ?, ?)').run(randomUUID(), actor.authUserId, actor.displayName, 'feishu_receipt_account_updated', null, '更新本人飞书报销收款账户设置', timestamp)
      this.db.exec('commit')
    } catch (error) { this.db.exec('rollback'); throw error }
    return { value: normalized, configured: true, updatedAt: timestamp }
  }
  private receiptAccountSnapshot(authUserId: string) {
    const row = this.db.prepare('select * from expenses_feishu_receipt_accounts where auth_user_id = ?').get(authUserId) as unknown as ReceiptAccountRow | undefined
    if (!row) throw new HttpError(409, '请先点击报销工作台右上角“收款账户设置”，完整填写户名、收款人账号和开户行')
    try { return { value: this.decrypt(row.encrypted_value), bindingKey: row.updated_at } }
    catch { throw new HttpError(409, '已保存的收款账户无法解密，请重新填写') }
  }
  private receiptAccountState(authUserId: string) {
    const row = this.db.prepare('select encrypted_value, updated_at from expenses_feishu_receipt_accounts where auth_user_id = ?').get(authUserId) as { encrypted_value: string; updated_at: string } | undefined
    if (!row) return { configured: false, bindingKey: '' }
    try { return { configured: Boolean(this.decrypt(row.encrypted_value).trim()), bindingKey: row.updated_at } }
    catch { return { configured: false, bindingKey: row.updated_at } }
  }
  verifyEvent(body: unknown, connectionIdInput: unknown = CONNECTION_ID) {
    const connection = this.connection(stableConnectionId(connectionIdInput))!
    if (!connection.verificationToken) throw new HttpError(409, '飞书事件 Verification Token 尚未配置')
    if (!object(body)) throw new HttpError(400, '飞书事件格式无效')
    if (text(body.encrypt)) throw new HttpError(400, 'Expenses 尚未启用飞书加密事件，请在开放平台保持 Encrypt Key 为空')
    const header = object(body.header) ? body.header : {}
    const token = text(header.token || body.token)
    if (!safeEqual(token, connection.verificationToken)) throw new HttpError(401, '飞书事件校验失败')
    if (!text(body.challenge)) {
      if (text(header.event_type) !== 'approval_instance') throw new HttpError(400, '飞书事件类型不受支持')
      if (text(header.app_id) !== connection.appId) throw new HttpError(401, '飞书事件应用不匹配')
      if (connection.tenantKey && text(header.tenant_key) !== connection.tenantKey) throw new HttpError(401, '飞书事件租户不匹配')
    }
    return body
  }
  queueEvent(body: unknown, connectionIdInput: unknown = CONNECTION_ID) {
    const connection = this.connection(stableConnectionId(connectionIdInput))!
    const payload = this.verifyEvent(body, connection.id)
    const event = object(payload.event) ? payload.event : payload
    const approvalCode = text(event.approval_code)
    const instanceCode = text(event.instance_code)
    if (approvalCode !== connection.approvalCode || !instanceCode) return null
    const timestamp = this.timestamp()
    this.db.prepare(`insert into expenses_feishu_events_v2(id,connection_id,instance_code,applicant_feishu_user_id,event_status,status,attempts,error_message,created_at,updated_at)
      values(?,?,?,?,?, 'pending',0,'',?,?) on conflict(connection_id,instance_code) do update set
      applicant_feishu_user_id=excluded.applicant_feishu_user_id,
      event_status=case when upper(expenses_feishu_events_v2.event_status) in ('APPROVED','REJECTED','CANCELED','DELETED') then expenses_feishu_events_v2.event_status else excluded.event_status end,
      status=case when expenses_feishu_events_v2.status in ('complete','dead_letter') then expenses_feishu_events_v2.status else 'pending' end,
      error_message=case when expenses_feishu_events_v2.status in ('complete','dead_letter') then expenses_feishu_events_v2.error_message else '' end,
      updated_at=case
        when upper(expenses_feishu_events_v2.event_status) in ('APPROVED','REJECTED','CANCELED','DELETED') then expenses_feishu_events_v2.updated_at
        when upper(expenses_feishu_events_v2.event_status)<>upper(excluded.event_status) then excluded.updated_at
        else expenses_feishu_events_v2.updated_at end`
    ).run(randomUUID(), connection.id, instanceCode, text(event.user_id || event.open_id), text(event.status), timestamp, timestamp)
    return this.db.prepare('select * from expenses_feishu_events_v2 where connection_id = ? and instance_code = ?').get(connection.id, instanceCode) as unknown as EventRow
  }
  async processQueuedEvent(event: EventRow) {
    const claimed = this.db.prepare("update expenses_feishu_events_v2 set status='processing',attempts=attempts+1,updated_at=? where id=? and connection_id=? and attempts < 5 and status in ('pending','failed')").run(this.timestamp(), event.id, event.connection_id)
    if (claimed.changes !== 1) return null
    try {
      const connection = this.connection(event.connection_id)!
      const instance = await this.api.getApprovalInstance(connection, event.instance_code)
      if (text(instance.approval_code) && text(instance.approval_code) !== connection.approvalCode) throw new HttpError(409, '飞书审批定义不匹配')
      const timestamp = this.timestamp()
      this.db.prepare("update expenses_feishu_events_v2 set status='complete',error_message='',updated_at=? where id=? and connection_id=?").run(timestamp, event.id, event.connection_id)
      return null
    } catch (error) {
      this.db.prepare("update expenses_feishu_events_v2 set status=case when attempts >= 5 then 'dead_letter' else 'failed' end,error_message=?,updated_at=? where id=? and connection_id=?").run(errorText(error), this.timestamp(), event.id, event.connection_id)
      throw error
    }
  }
  async resumeQueuedEvents() {
    const retryBefore = new Date((this.options.now?.() ?? new Date()).getTime() - 60_000).toISOString()
    const events = this.db.prepare("select * from expenses_feishu_events_v2 where status='pending' or (status='failed' and attempts < 5 and updated_at <= ?) order by updated_at asc limit 20").all(retryBefore) as unknown as EventRow[]
    for (const event of events) await this.processQueuedEvent(event).catch(() => undefined)
  }
  async refreshSubmittedStatuses() {
    const submissions = this.db.prepare(`select s.* from expenses_feishu_submissions s
      left join expenses_feishu_events_v2 e on e.connection_id=s.connection_id and e.instance_code=s.instance_code
      where s.status='submitted' and s.instance_code<>''
        and upper(coalesce(e.event_status,'')) not in ('APPROVED','REJECTED','CANCELED','DELETED')
      order by case when e.instance_code is null then 0 else 1 end, e.updated_at asc, s.updated_at asc limit 20`).all() as unknown as SubmissionRow[]
    for (const submission of submissions) {
      try {
        // Disabled connections reject new work but retain credentials for
        // reconciling submissions that were already created through them.
        const connection = this.connection(submission.connection_id, false)
        if (!connection) continue
        const instance = await this.api.getApprovalInstance(connection, submission.instance_code)
        if (text(instance.approval_code) && text(instance.approval_code) !== connection.approvalCode) continue
        const eventStatus = text(instance.status).toUpperCase()
        if (!eventStatus) continue
        const applicantFeishuUserId = text(instance.user_id || instance.open_id) || submission.feishu_user_id
        const returned = applicantFeishuUserId ? returnedTaskSnapshot(instance, applicantFeishuUserId) : null
        const timestamp = this.timestamp()
        this.db.prepare(`insert into expenses_feishu_events_v2(id,connection_id,instance_code,applicant_feishu_user_id,event_status,status,attempts,error_message,created_at,updated_at)
          values(?,?,?,?,?, 'complete',0,'',?,?) on conflict(connection_id,instance_code) do update set
          applicant_feishu_user_id=case when excluded.applicant_feishu_user_id<>'' then excluded.applicant_feishu_user_id else expenses_feishu_events_v2.applicant_feishu_user_id end,
          event_status=case when upper(expenses_feishu_events_v2.event_status) in ('APPROVED','REJECTED','CANCELED','DELETED') then expenses_feishu_events_v2.event_status else excluded.event_status end,
          updated_at=case when upper(expenses_feishu_events_v2.event_status) in ('APPROVED','REJECTED','CANCELED','DELETED') then expenses_feishu_events_v2.updated_at else excluded.updated_at end`
        ).run(randomUUID(), connection.id, submission.instance_code, applicantFeishuUserId, eventStatus, timestamp, timestamp)
        this.db.prepare(`update expenses_feishu_submissions set
          feishu_user_id=case when ?<>'' then ? else feishu_user_id end,
          serial_number=case when ?<>'' then ? else serial_number end,
          return_task_id=?,return_reason=? where id=?`
        ).run(
          applicantFeishuUserId, applicantFeishuUserId,
          returned?.serialNumber ?? text(instance.serial_id || instance.serial_number), returned?.serialNumber ?? text(instance.serial_id || instance.serial_number),
          returned?.taskId ?? '', returned?.returnReason ?? '', submission.id,
        )
      } catch (error) {
        console.error('expenses.feishu_status_refresh_failed', { connectionId: submission.connection_id, instanceCode: submission.instance_code, message: errorText(error) })
      }
    }
  }
  listInbox(actor: ExpensesActor): FeishuApprovalRecord[] {
    const baseQuery = `select s.id,
      coalesce(nullif(r.batch_id,''),s.batch_id) as batch_id,
      s.owner_auth_user_id,s.actor_username,s.actor_display_name,
      coalesce(nullif(r.batch_title,''),s.batch_title) as batch_title,
      case when r.id is not null then r.total_amount_cents else s.total_amount_cents end as total_amount_cents,
      case when r.id is not null then r.invoice_count else s.invoice_count end as invoice_count,
      s.connection_id,s.connection_name,s.feishu_user_id,s.serial_number,s.return_task_id,s.return_reason,s.detail_pruned_at,
      coalesce(nullif(r.submitted_at,''),s.updated_at) as submitted_at, e.event_status,e.updated_at as event_updated_at
      from expenses_feishu_submissions s
      left join expenses_feishu_revisions r on r.id=(
        select latest.id from expenses_feishu_revisions latest
        where latest.source_submission_id=s.id and latest.status='submitted'
        order by latest.submitted_at desc,latest.updated_at desc,latest.id desc limit 1
      )
      left join (
        select connection_id,instance_code,event_status,updated_at from expenses_feishu_events_v2
        union all
        select 'primary' as connection_id,legacy.instance_code,legacy.event_status,legacy.updated_at
        from expenses_feishu_events legacy
        where not exists (
          select 1 from expenses_feishu_events_v2 current
          where current.connection_id='primary' and current.instance_code=legacy.instance_code
        )
      ) e on e.connection_id=s.connection_id and e.instance_code=s.instance_code
      where (?=1 or s.owner_auth_user_id=?) and s.status='submitted' and s.instance_code<>''
      order by coalesce(nullif(r.submitted_at,''),s.updated_at) desc, s.id desc`
    const rows = this.db.prepare(baseQuery).all(
      actor.isPlatformAdmin ? 1 : 0,
      actor.authUserId,
    ) as unknown as InboxRow[]
    return rows.map((row) => {
      const legacyDetail = (!row.batch_title || row.invoice_count === 0)
        && row.owner_auth_user_id === actor.authUserId
        && typeof (this.repository as Partial<Repository>).getBatchDetail === 'function'
        ? this.repository.getBatchDetail(row.batch_id, actor.authUserId)
        : undefined
      const legacyInvoices = legacyDetail?.items.filter((item) => item.kind === 'invoice' && item.classification_status !== 'deleting') ?? []
      const eventStatus = text(row.event_status).toUpperCase()
      const isOwn = row.owner_auth_user_id === actor.authUserId
      const currentIdentity = isOwn ? this.identity(actor.authUserId, row.connection_id) : null
      const isReturned = eventStatus === 'PENDING' && Boolean(row.return_task_id)
      const status: FeishuApprovalRecord['status'] = eventStatus === 'APPROVED'
        ? 'approved'
        : eventStatus === 'REJECTED'
          ? 'rejected'
          : eventStatus === 'CANCELED' || eventStatus === 'DELETED'
            ? 'canceled'
            : isReturned
              ? 'returned'
              : 'pending'
      return {
        id: row.id,
        connectionId: row.connection_id,
        connectionName: row.connection_name,
        batchId: row.batch_id,
        batchTitle: row.batch_title || legacyDetail?.batch.title || '',
        submittedBy: {
          displayName: row.actor_display_name || row.actor_username,
          username: row.actor_username,
        },
        isOwn,
        canOpenDetail: isOwn && !row.detail_pruned_at,
        status,
        ...(row.serial_number ? { serialNumber: row.serial_number } : {}),
        ...(isReturned && row.return_reason ? { returnReason: row.return_reason } : {}),
        ...(isReturned ? { canRevise: isOwn && !row.detail_pruned_at && currentIdentity?.feishuUserId === row.feishu_user_id } : {}),
        totalAmountCents: row.total_amount_cents || legacyInvoices.reduce((sum, item) => sum + (item.amount_cents ?? 0), 0),
        invoiceCount: row.invoice_count || legacyInvoices.length,
        submittedAt: row.submitted_at,
        statusUpdatedAt: row.event_updated_at || row.submitted_at,
      }
    })
  }
  listIdentityLinks(actor: ExpensesActor, connectionIdInput: unknown = CONNECTION_ID) {
    this.requireAdmin(actor)
    const connectionId = stableConnectionId(connectionIdInput)
    return (this.db.prepare('select * from expenses_feishu_identity_links where connection_id = ? order by updated_at desc, auth_user_id').all(connectionId) as unknown as IdentityRow[]).map((row) => this.identityFromRow(row))
  }
  async upsertIdentityLink(input: Partial<FeishuIdentityLink>, actor: ExpensesActor) {
    this.requireAdmin(actor)
    const connectionId = stableConnectionId(input.connectionId)
    const connection = this.connection(connectionId)!
    if (!connection.enabled) throw new HttpError(409, '飞书集成已停用')
    const authUserId = text(input.authUserId)
    const feishuUserId = text(input.feishuUserId)
    const feishuUserName = text(input.feishuUserName)
    const accountOptionId = text(input.accountOptionId)
    if (!authUserId || !feishuUserId) throw new HttpError(400, 'Trada 用户和飞书用户 ID 不能为空')
    if (authUserId.length > 200 || feishuUserId.length > 200 || feishuUserName.length > 200 || accountOptionId.length > 500) throw new HttpError(400, '飞书账号绑定字段过长')
    const definition = await this.api.getApprovalDefinition(connection)
    const accountWidget = widgetById(definition, connection.fields.account)
    assertSupportedAccountWidget(accountWidget)
    const accountWidgetType = text(accountWidget?.type)
    const accountManagedByUser = ['textarea', 'input'].includes(accountWidgetType)
    if (!accountManagedByUser && !accountOptionId) throw new HttpError(400, '请选择飞书收款账户选项')
    if (!accountManagedByUser && !widgetOptionChoices(accountWidget).some((option) => option.value === accountOptionId)) throw new HttpError(400, '所选飞书收款账户不存在，请刷新后重试')
    const timestamp = this.timestamp()
    this.db.exec('begin immediate')
    try {
      const existingFeishu = this.db.prepare('select auth_user_id from expenses_feishu_identity_links where connection_id = ? and feishu_user_id = ?').get(connectionId, feishuUserId) as { auth_user_id: string } | undefined
      if (existingFeishu && existingFeishu.auth_user_id !== authUserId) throw new HttpError(409, '该飞书用户已匹配其他 Trada 用户')
      this.db.prepare(`insert into expenses_feishu_identity_links(connection_id,auth_user_id,feishu_user_id,feishu_user_name,account_option_id,admin_managed,updated_at) values(?,?,?,?,?,?,?)
        on conflict(connection_id,auth_user_id) do update set
        feishu_user_id=excluded.feishu_user_id,feishu_user_name=excluded.feishu_user_name,account_option_id=excluded.account_option_id,admin_managed=1,updated_at=excluded.updated_at`
      ).run(connectionId, authUserId, feishuUserId, feishuUserName, accountOptionId, 1, timestamp)
      this.db.prepare('insert into expenses_audit_logs (id, actor_auth_user_id, actor_display_name, action, category_name, summary, created_at) values (?, ?, ?, ?, ?, ?, ?)').run(randomUUID(), actor.authUserId, actor.displayName, 'feishu_identity_mapping_updated', authUserId, `更新飞书审批身份匹配：${authUserId}`, timestamp)
      this.db.exec('commit')
    } catch (error) { this.db.exec('rollback'); throw error }
    return this.identity(authUserId, connectionId)!
  }
  updateAccountOption(accountOptionId: unknown, actor: ExpensesActor, connectionIdInput: unknown = CONNECTION_ID) { const connectionId = stableConnectionId(connectionIdInput); const identity = this.identity(actor.authUserId, connectionId); if (!identity) throw new HttpError(409, '请先绑定飞书账号'); if (identity.adminManaged) throw new HttpError(409, '当前飞书审批身份和收款账户由管理员配置，不能自行修改'); const value = text(accountOptionId); if (!value) throw new HttpError(400, '请选择飞书收款账户选项'); const timestamp = this.timestamp(); this.db.prepare('update expenses_feishu_identity_links set account_option_id = ?, updated_at = ? where connection_id = ? and auth_user_id = ?').run(value, timestamp, connectionId, actor.authUserId); return this.identity(actor.authUserId, connectionId) }
  authorizeUrl(actor: ExpensesActor, connectionIdInput: unknown = CONNECTION_ID) { const connection = this.connection(stableConnectionId(connectionIdInput))!; if (!connection.enabled) throw new HttpError(409, '飞书集成已停用'); if (this.isAdminManagedIdentity(actor.authUserId, connection.id)) throw new HttpError(409, '当前飞书审批身份由管理员配置，不能自行重新绑定'); const payload = Buffer.from(JSON.stringify({ authUserId: actor.authUserId, connectionId: connection.id, exp: Date.now() + 10 * 60_000 })).toString('base64url'); const signature = createHmac('sha256', connection.appSecret).update(payload).digest('base64url'); const url = new URL('https://accounts.feishu.cn/open-apis/authen/v1/authorize'); url.searchParams.set('client_id', connection.appId); url.searchParams.set('redirect_uri', connection.oauthRedirectUrl); url.searchParams.set('state', `${payload}.${signature}`); return url.toString() }
  async completeBinding(code: unknown, state: unknown, actor: ExpensesActor, shared?: {bridge:IdentityBridge;cookie:string}) {
    const [payload, signature] = text(state).split('.')
    let parsed: { authUserId?: unknown; connectionId?: unknown; exp?: unknown }; try { parsed = JSON.parse(Buffer.from(payload ?? '', 'base64url').toString('utf8')) as typeof parsed } catch { throw new HttpError(401, '飞书绑定状态无效') }
    const connection = this.connection(stableConnectionId(parsed.connectionId, false))!
    const expected = createHmac('sha256', connection.appSecret).update(payload ?? '').digest('base64url')
    if (!payload || !signature || !safeEqual(signature, expected)) throw new HttpError(401, '飞书绑定状态校验失败')
    if (text(parsed.authUserId) !== actor.authUserId || typeof parsed.exp !== 'number' || parsed.exp < Date.now()) throw new HttpError(401, '飞书绑定已过期或与当前用户不匹配')
    if (!connection.enabled) throw new HttpError(409, '飞书集成已停用')
    if (this.isAdminManagedIdentity(actor.authUserId, connection.id)) throw new HttpError(409, '当前飞书审批身份由管理员配置，不能自行重新绑定')
    const accessToken = await this.api.exchangeOauthCode(connection, text(code)); const user = await this.api.getUserInfo(accessToken)
    if (connection.tenantKey && text(user.tenant_key) !== connection.tenantKey) throw new HttpError(409, '飞书用户不属于当前连接的租户')
    const feishuUserId = text(user.user_id); if (!feishuUserId) throw new HttpError(409, '飞书未返回 user_id，请为企业自建应用开通“获取用户 user ID”字段权限后重新绑定')
    if (this.isAdminManagedIdentity(actor.authUserId, connection.id)) throw new HttpError(409, '当前飞书审批身份由管理员配置，不能自行重新绑定')
    if (shared && connection.tenantKey && text(user.tenant_key)===connection.tenantKey) {
      await shared.bridge.record(shared.cookie,{module:'expenses',connectionId:connection.id,appId:connection.appId,tenantKey:connection.tenantKey,name:connection.name,enabled:true,idType:'user_id',userId:feishuUserId,displayName:text(user.name)||'飞书用户',verification:'oauth-user-info'})
    }
    const timestamp = this.timestamp()
    this.db.exec('begin immediate')
    try {
      const currentIdentity = this.identity(actor.authUserId, connection.id)
      if (this.isAdminManagedIdentity(actor.authUserId, connection.id)) throw new HttpError(409, '当前飞书审批身份由管理员配置，不能自行重新绑定')
      this.db.prepare(`insert into expenses_feishu_identity_links(connection_id,auth_user_id,feishu_user_id,feishu_user_name,account_option_id,updated_at) values(?,?,?,?,?,?)
        on conflict(connection_id,auth_user_id) do update set
        feishu_user_id=excluded.feishu_user_id,feishu_user_name=excluded.feishu_user_name,updated_at=excluded.updated_at`
      ).run(connection.id, actor.authUserId, feishuUserId, text(user.name), currentIdentity?.accountOptionId ?? '', timestamp)
      this.db.prepare('insert or ignore into expenses_feishu_user_defaults(auth_user_id,connection_id,updated_at) values(?,?,?)').run(actor.authUserId, connection.id, timestamp)
      this.db.exec('commit')
    } catch (error) { this.db.exec('rollback'); throw error }
    if (shared) await this.synchronizeSharedIdentity(actor,shared.cookie,shared.bridge)
    return this.identity(actor.authUserId, connection.id)
  }
  private previewFromItems(items: BatchItemForExport[], actor: ExpensesActor) {
    const invoices = exportRows(items); const groups = new Map<string, { category: string; amountCents: number; invoiceCount: number }>()
    for (const item of invoices) { const category = text(item.classification_category); const current = groups.get(category) ?? { category, amountCents: 0, invoiceCount: 0 }; current.amountCents += item.amount_cents ?? 0; current.invoiceCount += 1; groups.set(category, current) }
    const details = [...groups.values()]; const totalAmountCents = details.reduce((sum, row) => sum + row.amountCents, 0)
    const summary = [`报销人：${actor.displayName}`, `报销总金额：¥${(totalAmountCents / 100).toFixed(2)}`, '', '分类明细：', ...details.map((row) => `${row.category}：¥${(row.amountCents / 100).toFixed(2)}，共 ${row.invoiceCount} 张发票`)].join('\n')
    return { reimbursementPerson: actor.displayName, totalAmountCents, invoiceCount: invoices.length, summary, details }
  }
  async preview(batchId: string, actor: ExpensesActor, connectionIdInput: unknown = CONNECTION_ID) {
    const detail = this.repository.getBatchExportDetail(batchId, actor.authUserId)
    if (!detail) throw new HttpError(404, '未找到该报销批次')
    const connectionId = stableConnectionId(connectionIdInput)
    if (detail.batch.feishuRevision && detail.batch.feishuRevision.connectionId !== connectionId) throw new HttpError(409, '退回修订必须使用原飞书连接和审批流程')
    const connection = this.connection(connectionId)!
    if (!connection.enabled) throw new HttpError(409, '飞书集成已停用')
    const revision = this.revisionForBatch(batchId, actor)
    if (revision && connection.approvalCode !== revision.approval_code) throw new HttpError(409, '原审批流程配置已变化，不能切换流程重提')
    const approvalDefinition = await this.api.getApprovalDefinition(connection)
    const identity = this.identity(actor.authUserId, connection.id)
    if (!identity) throw new HttpError(409, '请先绑定飞书账号')
    const definition = this.validateDefinition(connection, approvalDefinition, identity.accountOptionId)
    const companyWidget = text(definition.fields.company) ? widgetById(approvalDefinition, text(definition.fields.company)) : undefined
    const companyField = companyWidget ? {
      widgetId: text(companyWidget.id),
      name: text(companyWidget.name) || '所属公司',
      required: true,
      options: widgetOptionChoices(companyWidget),
    } : undefined
    assertNoOpenBatchExceptions(detail.exceptions); assertNoDuplicateInvoices(detail.items); assertBatchInformationConfirmed(detail.items)
    const preview = this.previewFromItems(detail.items, actor)
    const unmapped = preview.details.filter((row) => !connection.categoryOptions[row.category]).map((row) => row.category)
    if (unmapped.length) throw new HttpError(409, `以下报销类型尚未映射到飞书选项：${unmapped.join('、')}`)
    const usedCategoryOptionIds = new Set(preview.details.map((row) => connection.categoryOptions[row.category]).filter(Boolean))
    const requiredConnectFields = definition.connectRequirements.filter((requirement) => requirement.categoryOptionIds.length === 0 || requirement.categoryOptionIds.some((optionId) => usedCategoryOptionIds.has(optionId)))
    const queriedInstances = requiredConnectFields.length ? await this.api.queryApprovalInstances(connection, identity.feishuUserId) : []
    let candidates = queriedInstances.map(queryInstanceCandidate).filter((candidate) => candidate.instanceCode && candidate.userId === identity.feishuUserId && candidate.status.toUpperCase() === 'APPROVED')
    const activityCategoryOptionIds = new Set(Object.entries(connection.categoryOptions).filter(([category]) => ['招待费', '团建费'].includes(activityTypeCategory(category))).map(([, optionId]) => optionId))
    const travelCategoryOptionIds = new Set(Object.entries(connection.categoryOptions).filter(([category]) => category.replace(/\s+/g, '') === '差旅费').map(([, optionId]) => optionId))
    const isActivityRequirement = (requirement: ConnectRequirement) => requirement.categoryOptionIds.some((optionId) => activityCategoryOptionIds.has(optionId))
    const isTravelRequirement = (requirement: ConnectRequirement) => requirement.categoryOptionIds.some((optionId) => travelCategoryOptionIds.has(optionId))
    const metadataCandidatesByInstance = new Map<string, ReturnType<typeof queryInstanceCandidate>>()
    for (const requirement of requiredConnectFields.filter((entry) => isActivityRequirement(entry) || isTravelRequirement(entry))) {
      candidates
        .filter((candidate) => (requirement.notLimitScope || requirement.definitionIds.includes(candidate.definitionId)))
        .sort((left, right) => right.startTime.localeCompare(left.startTime))
        .slice(0, 100)
        .forEach((candidate) => metadataCandidatesByInstance.set(candidate.instanceCode, candidate))
    }
    const metadataCandidates = [...metadataCandidatesByInstance.values()]
    const activityMetadataByInstance = new Map<string, ReturnType<typeof activityMetadata>>()
    const metadataLoadFailuresByDefinition = new Map<string, number>()
    const metadataDeadline = Date.now() + Math.max(1, this.options.connectMetadataBudgetMs ?? 10_000)
    const recordMetadataFailures = (failedCandidates: typeof metadataCandidates) => {
      for (const candidate of failedCandidates) {
        metadataLoadFailuresByDefinition.set(candidate.definitionId, (metadataLoadFailuresByDefinition.get(candidate.definitionId) ?? 0) + 1)
      }
    }
    for (let index = 0; index < metadataCandidates.length; index += 5) {
      const chunk = metadataCandidates.slice(index, index + 5)
      const remainingBudgetMs = metadataDeadline - Date.now()
      if (remainingBudgetMs <= 0) {
        recordMetadataFailures(metadataCandidates.slice(index))
        break
      }
      const pendingDetails = Promise.allSettled(chunk.map(async (candidate) => [candidate.instanceCode, await this.activityMetadataFor(connection, candidate.instanceCode)] as const))
      let timeout: ReturnType<typeof setTimeout> | undefined
      const details = await Promise.race([
        pendingDetails,
        new Promise<null>((resolve) => { timeout = setTimeout(() => resolve(null), remainingBudgetMs) }),
      ]).finally(() => { if (timeout) clearTimeout(timeout) })
      if (!details) {
        recordMetadataFailures(metadataCandidates.slice(index))
        break
      }
      for (const [detailIndex, detail] of details.entries()) {
        if (detail.status === 'fulfilled') activityMetadataByInstance.set(detail.value[0], detail.value[1])
        else {
          const definitionId = chunk[detailIndex]?.definitionId ?? ''
          metadataLoadFailuresByDefinition.set(definitionId, (metadataLoadFailuresByDefinition.get(definitionId) ?? 0) + 1)
        }
      }
    }
    candidates = candidates.map((candidate) => ({ ...candidate, ...activityMetadataByInstance.get(candidate.instanceCode) }))
    const connectFields = requiredConnectFields.flatMap((requirement) => {
      const categories = preview.details.filter((row) => requirement.categoryOptionIds.length === 0 || requirement.categoryOptionIds.includes(connection.categoryOptions[row.category])).map((row) => row.category)
      const activityRequirement = isActivityRequirement(requirement)
      const travelRequirement = isTravelRequirement(requirement)
      const optionsFor = (category = '') => candidates
        .filter((candidate) => (requirement.notLimitScope || requirement.definitionIds.includes(candidate.definitionId)))
        .filter((candidate) => !activityRequirement || Boolean(candidate.activityType) && (!category || activityTypeMatchesCategory(candidate.activityType, category)))
        .sort((left, right) => right.startTime.localeCompare(left.startTime))
        .slice(0, 100)
        .map((candidate) => ({
          instanceCode: candidate.instanceCode, approvalCode: candidate.approvalCode, approvalName: candidate.approvalName || requirement.name,
          title: candidate.title, serialId: candidate.serialId, status: candidate.status, startTime: candidate.startTime, endTime: candidate.endTime,
          activityType: candidate.activityType, activityDescription: candidate.activityDescription,
          travelReason: candidate.travelReason, travelItinerary: candidate.travelItinerary,
        }))
      const options = optionsFor()
      const metadataLoadFailures = (requirement.notLimitScope ? [...metadataLoadFailuresByDefinition.keys()] : requirement.definitionIds).reduce((sum, definitionId) => sum + (metadataLoadFailuresByDefinition.get(definitionId) ?? 0), 0)
      const loadWarning = activityRequirement && metadataLoadFailures
        ? `有 ${metadataLoadFailures} 条活动经费申请暂时无法读取，已隐藏；请稍后重新打开本窗口。`
        : travelRequirement && metadataLoadFailures
          ? `有 ${metadataLoadFailures} 条差旅/出差申请详情暂时无法读取，已保留审批编号；请稍后重新打开本窗口。`
          : ''
      if (requirement.placement === 'topLevel') return [{ widgetId: requirement.widgetId, selectionKey: requirement.widgetId, name: requirement.name, required: requirement.required, placement: requirement.placement, categories, options, loadWarning }]
      return categories.map((category) => {
        const categoryOptions = optionsFor(category)
        const approvalName = [...new Set(categoryOptions.map((option) => option.approvalName).filter(Boolean))].sort((left, right) => left.localeCompare(right, 'zh-CN')).join(' / ') || requirement.name
        return { widgetId: requirement.widgetId, selectionKey: `${requirement.widgetId}:${connection.categoryOptions[category]}`, name: `${category} → ${approvalName}`, required: requirement.required, placement: requirement.placement, categories: [category], options: categoryOptions, loadWarning }
      })
    })
    const itineraryAttachments = (detail.attachments ?? []).filter((attachment) => attachment.status === 'active').map((attachment) => ({
      id: attachment.id,
      original_filename: attachment.original_filename,
      media_type: attachment.media_type,
      stored_size_bytes: attachment.stored_size_bytes,
    }))
    const normalizedDetails = preview.details.map((row) => ({ ...row, reimbursementType: definition.categoryOptionLabels[row.category] }))
    const workflow = workflowFields(approvalDefinition, definition.fields, normalizedDetails, connection.categoryOptions)
    const accountWidget = widgetById(approvalDefinition, definition.fields.account)
    const topLevelWidgets = definitionFormWidgets(approvalDefinition)
    const accountRequirement = ['textarea', 'input'].includes(definition.widgetTypes.account)
      ? receiptAccountRequirement(accountWidget, workflow, topLevelWidgets)
      : undefined
    const receiptAccountState = accountRequirement ? this.receiptAccountState(actor.authUserId) : null
    const receiptAccount = accountRequirement && !accountRequirement.visibleWhen
      ? this.receiptAccountSnapshot(actor.authUserId)
      : null
    if (!accountRequirement && !identity.accountOptionId) throw new HttpError(409, '请先配置飞书收款账户选项')
    return { ...preview, details: normalizedDetails, batchId, batchUpdatedAt: detail.batch.updated_at, connectionId: connection.id, connectionName: connection.name, connectionRevision: connection.revision, definitionFingerprint: approvalDefinitionFingerprint(approvalDefinition), submitMode: connection.submitMode, accountOptionId: identity.accountOptionId, accountBindingKey: receiptAccount?.bindingKey ?? receiptAccountState?.bindingKey ?? identity.updatedAt, ...(accountRequirement ? { receiptAccount: { ...accountRequirement, configured: receiptAccountState!.configured } } : {}), feishuUserId: identity.feishuUserId, feishuUserName: identity.feishuUserName, attachments: ['报销明细.xlsx', '报销附件.pdf', ...itineraryAttachments.map((attachment) => attachment.original_filename)], itineraryAttachments, fields: definition.fields, widgetTypes: definition.widgetTypes, companyField, workflowFields: workflow, connectFields, exportDate: reimbursementDate(this.options.now?.() ?? new Date()) }
  }
  private async reconcileRevision(revision: RevisionRow, actor: ExpensesActor) {
    const connection = this.connection(revision.connection_id)!
    if (connection.approvalCode !== revision.approval_code) throw new HttpError(409, '原飞书审批流程已变化，暂不能核对回执')
    const current = await this.api.getApprovalInstance(connection, revision.instance_code)
    if (text(current.approval_code) && text(current.approval_code) !== revision.approval_code) throw new HttpError(409, '飞书审批定义不匹配')
    if (text(current.user_id || current.open_id) !== revision.feishu_user_id) throw new HttpError(409, '飞书审批发起人不匹配')
    const stillReturned = returnedTaskSnapshot(current, revision.feishu_user_id)?.taskId === revision.task_id
    if (stillReturned) throw new HttpError(409, '上次重新提交结果仍无法确认；为避免重复重提，请刷新飞书审批后再处理')
    const remoteFormFingerprint = formFingerprint(current.form)
    if (!revision.form_sha256 || remoteFormFingerprint !== revision.form_sha256) {
      throw new HttpError(409, '飞书当前表单与本次修改稿不一致，无法确认上次重提成功；为避免覆盖或重复重提，修改稿保持锁定')
    }
    const revisionDetail = this.repository.getBatchExportDetail(revision.batch_id, actor.authUserId)
    if (!revisionDetail) throw new HttpError(409, '退回修订批次已缺失，无法确认重提结果')
    const revisionPreview = this.previewFromItems(revisionDetail.items, actor)
    const timestamp = this.timestamp()
    this.db.exec('begin immediate')
    try {
      this.db.prepare(`update expenses_feishu_revisions set
        status='submitted',batch_title=?,total_amount_cents=?,invoice_count=?,submitted_at=case when submitted_at='' then ? else submitted_at end,
        error_message='',updated_at=? where id=? and status='unknown'`
      ).run(revisionDetail.batch.title, revisionPreview.totalAmountCents, revisionPreview.invoiceCount, timestamp, timestamp, revision.id)
      this.db.prepare("update expenses_feishu_submissions set return_task_id='',return_reason='' where id=? and owner_auth_user_id=? and instance_code=?").run(revision.source_submission_id, actor.authUserId, revision.instance_code)
      this.writeAudit(actor, 'feishu_revision_reconciled', `确认退回审批已完成重新提交：${revision.id}`)
      this.db.exec('commit')
    } catch (error) { this.db.exec('rollback'); throw error }
    revision.status = 'submitted'
    let audited = true
    try { this.repository.recordBatchFeishuResubmission(revision.batch_id, actor.authUserId, revision.source_submission_id, revision.instance_code, revision.task_id, actor, connection.id) }
    catch { audited = false }
    return { instanceCode: revision.instance_code, status: 'submitted', duplicate: true, localAuditPending: !audited }
  }
  async reconcileSubmission(batchId: string, actor: ExpensesActor) {
    const revision = this.revisionForBatch(batchId, actor)
    if (revision?.status === 'unknown') return this.reconcileRevision(revision, actor)
    if (revision?.status === 'processing') return { status: 'unknown' as const, duplicate: true }
    if (revision?.status === 'submitted') {
      this.repository.recordBatchFeishuResubmission(batchId, actor.authUserId, revision.source_submission_id, revision.instance_code, revision.task_id, actor, revision.connection_id)
      return { status: 'submitted' as const, duplicate: true, instanceCode: revision.instance_code, localAuditPending: false }
    }
    const submission = this.db.prepare("select * from expenses_feishu_submissions where batch_id=? and owner_auth_user_id=? and status in ('preparing','processing','unknown','submitted') order by created_at desc limit 1").get(batchId, actor.authUserId) as unknown as SubmissionRow | undefined
    if (!submission) throw new HttpError(404, '未找到待核对的飞书提交')
    if (submission.status === 'preparing' || submission.status === 'processing') return { status: 'unknown' as const, duplicate: true }
    if (submission.status === 'unknown') {
      const currentConnection = this.connection(submission.connection_id)!
      if (!submission.app_id || !submission.approval_code || currentConnection.appId !== submission.app_id || (currentConnection.tenantKey ?? '') !== submission.tenant_key) {
        throw new HttpError(409, '原飞书连接身份已变化，暂不能核对回执')
      }
      const connection = { ...currentConnection, approvalCode: submission.approval_code }
      const instanceCode = await this.api.recoverInstance(connection, { userId: submission.feishu_user_id, uuid: submission.uuid, createdAt: submission.created_at })
      if (!instanceCode) return { status: 'unknown' as const, duplicate: true }
      this.db.prepare("update expenses_feishu_submissions set status='submitted',instance_code=?,error_message='',updated_at=? where id=? and status='unknown'").run(instanceCode, this.timestamp(), submission.id)
      submission.status = 'submitted'
      submission.instance_code = instanceCode
    }
    const audited = this.completeSubmissionAudit(submission, actor)
    return { status: 'submitted' as const, duplicate: true, instanceCode: submission.instance_code, localAuditPending: !audited }
  }
  async submit(batchId: string, actor: ExpensesActor, expected: { connectionId: string; batchUpdatedAt: string; connectionRevision: number; definitionFingerprint: string; feishuUserId: string; accountOptionId: string; accountBindingKey: string; reimbursementPurpose?: string; companyOptionId?: string; exportDate: string; pdfExportSettings?: PdfExportSettings; connectSelections?: Record<string, string>; workflowValues?: Record<string, string> }) {
    const unresolved = this.db.prepare("select id from expenses_feishu_submissions where batch_id=? and owner_auth_user_id=? and status in ('preparing','processing','unknown') limit 1").get(batchId, actor.authUserId)
    if (unresolved) throw new HttpError(409, '飞书提交结果待确认，请核对回执')
    const connectionId = stableConnectionId(expected.connectionId, false)
    const pinned = expected.batchUpdatedAt
      ? this.db.prepare('select * from expenses_feishu_submissions where batch_id = ? and batch_updated_at = ? and owner_auth_user_id = ?').get(batchId, expected.batchUpdatedAt, actor.authUserId) as unknown as SubmissionRow | undefined
      : undefined
    if (pinned && pinned.connection_id !== connectionId) throw new HttpError(409, '该批次提交已锁定到另一飞书连接，请使用原连接重试')
    const preview = await this.preview(batchId, actor, connectionId); const connection = this.connection(connectionId)!; const identity = this.identity(actor.authUserId, connectionId)!
    if (!expected.batchUpdatedAt || !Number.isInteger(expected.connectionRevision)) throw new HttpError(400, '缺少飞书审批预览版本，请重新预览后提交')
    if (!expected.definitionFingerprint || expected.definitionFingerprint !== preview.definitionFingerprint) throw new HttpError(409, '飞书审批定义已变化，请重新预览后提交')
    if (expected.batchUpdatedAt !== preview.batchUpdatedAt) throw new HttpError(409, '报销批次已变化，请重新预览后提交')
    if (expected.connectionRevision !== preview.connectionRevision) throw new HttpError(409, '飞书审批配置已变化，请重新预览后提交')
    if (expected.feishuUserId !== preview.feishuUserId || expected.accountOptionId !== preview.accountOptionId || expected.accountBindingKey !== preview.accountBindingKey) throw new HttpError(409, '飞书审批身份或收款账户已变化，请重新预览后提交')
    if (connection.revision !== preview.connectionRevision) throw new HttpError(409, '飞书审批配置已变化，请重新预览后提交')
    const companyOptionId = text(expected.companyOptionId)
    if (preview.companyField) {
      if (!companyOptionId) throw new HttpError(400, `请选择${preview.companyField.name}`)
      if (!preview.companyField.options.some((option) => option.value === companyOptionId)) throw new HttpError(409, `${preview.companyField.name}的可选项已变化，请重新预览后选择`)
    } else if (companyOptionId) {
      throw new HttpError(409, '当前飞书主体未配置所属公司字段，请重新预览后提交')
    }
    const workflowValues = expected.workflowValues ?? {}
    const selectedWorkflowFields = activeWorkflowFields(preview.workflowFields, workflowValues).map((field) => {
      const value = text(workflowValues[field.selectionKey])
      if (field.required && !value) throw new HttpError(400, `${field.options.length ? '请选择' : '请填写'}${field.name}`)
      return value ? { field, value: workflowFieldValue(field, value) } : null
    }).filter((entry): entry is { field: FeishuWorkflowField; value: string | number } => Boolean(entry))
    const receiptAccountVisible = receiptAccountIsVisible(preview.receiptAccount, workflowValues)
    const receiptAccount = ['textarea', 'input'].includes(preview.widgetTypes.account) && receiptAccountVisible && (!preview.receiptAccount?.visibleWhen || preview.receiptAccount.required || preview.receiptAccount.configured)
      ? this.receiptAccountSnapshot(actor.authUserId)
      : null
    if (receiptAccount && receiptAccount.bindingKey !== preview.accountBindingKey) throw new HttpError(409, '收款账户设置已变化，请重新预览后提交')
    const connectSelections = expected.connectSelections ?? {}
    const selectedConnectFields: Array<{ widgetId: string; instanceCode: string; placement: 'topLevel' | 'detailRow'; categories: string[] }> = []
    for (const field of preview.connectFields) {
      const instanceCode = text(connectSelections[field.selectionKey])
      if (field.required && !instanceCode) throw new HttpError(400, `请选择${field.name}`)
      if (!instanceCode) continue
      const option = field.options.find((candidate) => candidate.instanceCode === instanceCode)
      if (!option) throw new HttpError(409, `${field.name}的可选审批已变化，请重新预览后选择`)
      const instance = await this.api.getApprovalInstance(connection, instanceCode)
      if (text(instance.user_id || instance.open_id) !== identity.feishuUserId) throw new HttpError(409, `${field.name}不属于当前飞书审批发起人`)
      if (text(instance.status).toUpperCase() !== 'APPROVED') throw new HttpError(409, `${field.name}尚未审批通过，请重新选择`)
      if (!option.approvalCode || text(instance.approval_code) !== option.approvalCode) throw new HttpError(409, `${field.name}所属审批流程不匹配`)
      if (option.activityType) {
        const currentActivityType = activityMetadata(instance).activityType
        if (!currentActivityType || field.categories.some((category) => !activityTypeMatchesCategory(currentActivityType, category))) throw new HttpError(409, `${field.name}的活动经费类型与费用明细不匹配`)
      }
      selectedConnectFields.push({ widgetId: field.widgetId, instanceCode, placement: field.placement, categories: field.categories })
    }
    const revision = this.revisionForBatch(batchId, actor)
    let submission: SubmissionRow | undefined
    if (revision) {
      if (revision.connection_id !== connection.id || revision.approval_code !== connection.approvalCode) throw new HttpError(409, '退回修订必须使用原飞书连接和审批流程')
      if (revision.feishu_user_id !== identity.feishuUserId) throw new HttpError(409, '原飞书审批身份已变化，不能由其他身份重提')
      if (revision.status === 'submitted') {
        let audited = true
        try { this.repository.recordBatchFeishuResubmission(batchId, actor.authUserId, revision.source_submission_id, revision.instance_code, revision.task_id, actor, connection.id) }
        catch { audited = false }
        return { instanceCode: revision.instance_code, status: 'submitted', duplicate: true, localAuditPending: !audited }
      }
      if (revision.status === 'unknown') return this.reconcileRevision(revision, actor)
      if (revision.status === 'processing' || revision.status === 'copying') throw new HttpError(409, '该退回修订正在处理，请勿重复操作')
      const current = await this.api.getApprovalInstance(connection, revision.instance_code)
      this.assertReturnedRevision(current, revision)
      const claimed = this.db.prepare("update expenses_feishu_revisions set status='processing',error_message='',batch_updated_at=?,updated_at=? where id=? and status in ('draft','failed')").run(preview.batchUpdatedAt, this.timestamp(), revision.id)
      if (claimed.changes !== 1) throw new HttpError(409, '该退回修订正在提交飞书，请勿重复操作')
    } else {
      submission = this.db.prepare('select * from expenses_feishu_submissions where batch_id = ? and batch_updated_at = ? and owner_auth_user_id = ?').get(batchId, preview.batchUpdatedAt, actor.authUserId) as unknown as SubmissionRow | undefined
      if (submission && submission.connection_id !== connection.id) throw new HttpError(409, '该批次提交已锁定到另一飞书连接，请使用原连接重试')
      if (submission && submission.connection_revision !== connection.revision) throw new HttpError(409, '飞书审批配置已变化，请重新预览后提交')
      if (submission?.status === 'submitted') { const audited = this.completeSubmissionAudit(submission, actor); if (audited) this.releaseSubmittedBatch(batchId, actor.authUserId); return { instanceCode: submission.instance_code, status: submission.status, duplicate: true, localAuditPending: !audited } }
      if (!submission) {
        const timestamp = this.timestamp()
        submission = {
          approval_code: connection.approvalCode, app_id: connection.appId, tenant_key: connection.tenantKey ?? '',
          id: randomUUID(), batch_id: batchId, batch_updated_at: preview.batchUpdatedAt, owner_auth_user_id: actor.authUserId,
          actor_username: actor.username, actor_display_name: actor.displayName, batch_title: this.repository.getBatch(batchId, actor.authUserId)?.title ?? '', total_amount_cents: preview.totalAmountCents,
          invoice_count: preview.invoiceCount, connection_id: connection.id, connection_revision: connection.revision,
          connection_name: connection.name, feishu_user_id: identity.feishuUserId, serial_number: '', return_task_id: '', return_reason: '',
          uuid: randomUUID(), status: 'pending', instance_code: '', audit_status: 'pending', error_message: '', created_at: timestamp, updated_at: timestamp,
        }
        try {
          this.db.prepare(`insert into expenses_feishu_submissions(
            id,batch_id,batch_updated_at,owner_auth_user_id,actor_username,actor_display_name,batch_title,total_amount_cents,
            invoice_count,connection_id,connection_revision,connection_name,feishu_user_id,uuid,status,instance_code,audit_status,error_message,created_at,updated_at,approval_code,app_id,tenant_key
          ) values(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`).run(
            submission.id, submission.batch_id, submission.batch_updated_at, submission.owner_auth_user_id,
            submission.actor_username, submission.actor_display_name, submission.batch_title, submission.total_amount_cents,
            submission.invoice_count, submission.connection_id, submission.connection_revision, submission.connection_name,
            submission.feishu_user_id, submission.uuid, submission.status, '', submission.audit_status, '', timestamp, timestamp, submission.approval_code, submission.app_id, submission.tenant_key,
          )
        } catch {
          submission = this.db.prepare('select * from expenses_feishu_submissions where batch_id = ? and batch_updated_at = ? and owner_auth_user_id = ?').get(batchId, preview.batchUpdatedAt, actor.authUserId) as unknown as SubmissionRow
          if (submission.connection_id !== connection.id) throw new HttpError(409, '该批次提交已锁定到另一飞书连接，请使用原连接重试')
        }
      }
      const claimed = this.db.prepare("update expenses_feishu_submissions set status='preparing', error_message='', updated_at=? where id=? and status in ('pending','failed')").run(this.timestamp(), submission.id)
      if (claimed.changes !== 1) throw new HttpError(409, '该批次正在提交飞书，请勿重复操作')
    }
    let detail: ReturnType<Repository['beginBatchExport']>
    try { detail = this.repository.beginBatchExport(batchId, actor.authUserId) }
    catch (error) {
      if (revision) this.db.prepare("update expenses_feishu_revisions set status='failed',error_message=?,updated_at=? where id=?").run(errorText(error), this.timestamp(), revision.id)
      else this.db.prepare("update expenses_feishu_submissions set status='failed', error_message=?, updated_at=? where id=?").run(errorText(error), this.timestamp(), submission!.id)
      throw error
    }
    let createCallStarted = false
    let createAccepted = false
    let resubmitCallStarted = false
    let resubmitAccepted = false
    try {
      if (detail.batch.updated_at !== preview.batchUpdatedAt) throw new HttpError(409, '报销批次已变化，请重新预览后提交')
      const exportDate = expected.exportDate
      const [xlsx, pdf] = await Promise.all([buildExpenseWorkbook(detail), buildFeishuExpensePdf(detail, { exportDate, pdfExportSettings: expected.pdfExportSettings ?? this.repository.getPdfExportSettings(), pdfFontPath: this.options.pdfFontPath ?? resolve(process.cwd(), 'server/assets/NotoSansCJKsc-Regular.otf'), readPdfFile: this.options.readPdfFile ?? readFile })])
      const [xlsxCode, pdfCode, ...itineraryCodes] = await Promise.all([
        this.api.uploadFile(connection, '报销明细.xlsx', xlsx, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'),
        this.api.uploadFile(connection, '报销附件.pdf', pdf, 'application/pdf'),
        ...(detail.attachments ?? []).filter((attachment) => attachment.status === 'active').map(async (attachment) => {
          const content = await (this.options.readPdfFile ?? readFile)(attachment.stored_path)
          return this.api.uploadFile(connection, attachment.original_filename, content, attachment.media_type)
        }),
      ])
      const f = preview.fields
      const reimbursementPurpose = text(expected.reimbursementPurpose)
      const reimbursementReason = reimbursementPurpose ? `报销用途：${reimbursementPurpose}\n\n${preview.summary}` : preview.summary
      const form = [
        ...(preview.companyField ? [{ id: preview.companyField.widgetId, type: preview.widgetTypes.company, value: companyOptionId }] : []),
        ...selectedWorkflowFields.filter(({ field }) => field.placement === 'topLevel').map(({ field, value }) => ({ id: field.widgetId, type: field.type, value })),
        { id: f.reason, type: preview.widgetTypes.reason, value: reimbursementReason },
        { id: f.details, type: 'fieldList', value: preview.details.map((row) => [
          { id: f.detailType, type: preview.widgetTypes.detailType, value: connection.categoryOptions[row.category] },
          { id: f.detailContent, type: preview.widgetTypes.detailContent, value: row.reimbursementType },
          { id: f.detailDate, type: 'date', value: `${exportDate}T00:00:00+08:00` },
          { id: f.detailAmount, type: preview.widgetTypes.detailAmount, value: row.amountCents / 100 },
          ...selectedWorkflowFields.filter(({ field }) => field.placement === 'detailRow' && field.categories.includes(row.category)).map(({ field, value }) => ({ id: field.widgetId, type: field.type, value })),
          ...selectedConnectFields.filter((field) => field.placement === 'detailRow' && field.categories.includes(row.category)).map(({ widgetId, instanceCode }) => ({ id: widgetId, type: 'connect', value: [instanceCode] })),
        ]) },
        ...(receiptAccount || !['textarea', 'input'].includes(preview.widgetTypes.account) ? [{ id: f.account, type: preview.widgetTypes.account, value: receiptAccount?.value ?? identity.accountOptionId }] : []),
        { id: f.attachments, type: preview.widgetTypes.attachments, value: [xlsxCode, pdfCode, ...itineraryCodes] },
        ...selectedConnectFields.filter((field) => field.placement === 'topLevel').map(({ widgetId, instanceCode }) => ({ id: widgetId, type: 'connect', value: [instanceCode] })),
      ]
      if (revision) {
        const formSha256 = formFingerprint(form)
        if (!formSha256) throw new HttpError(500, '无法生成退回审批表单校验值')
        const fingerprintStored = this.db.prepare("update expenses_feishu_revisions set form_sha256=?,updated_at=? where id=? and status='processing'")
          .run(formSha256, this.timestamp(), revision.id)
        if (fingerprintStored.changes !== 1) throw new HttpError(409, '该退回修订状态已变化，请刷新后重试')
        const current = await this.api.getApprovalInstance(connection, revision.instance_code)
        this.assertReturnedRevision(current, revision)
        resubmitCallStarted = true
        await this.api.resubmitTask(connection, {
          approvalCode: revision.approval_code,
          instanceCode: revision.instance_code,
          userId: revision.feishu_user_id,
          taskId: revision.task_id,
          form,
        })
        resubmitAccepted = true
        const timestamp = this.timestamp()
        this.db.exec('begin immediate')
        try {
          this.db.prepare(`update expenses_feishu_revisions set
            status='submitted',batch_updated_at=?,batch_title=?,total_amount_cents=?,invoice_count=?,submitted_at=?,error_message='',updated_at=?
            where id=?`
          ).run(preview.batchUpdatedAt, detail.batch.title, preview.totalAmountCents, preview.invoiceCount, timestamp, timestamp, revision.id)
          this.db.prepare(`update expenses_feishu_submissions set
            serial_number=case when ?<>'' then ? else serial_number end,return_task_id='',return_reason=''
            where id=? and owner_auth_user_id=? and instance_code=?`
          ).run(revision.serial_number, revision.serial_number, revision.source_submission_id, actor.authUserId, revision.instance_code)
          this.writeAudit(actor, 'feishu_revision_resubmitted', `沿原审批任务重新提交退回修订：${revision.id}`)
          this.db.exec('commit')
        } catch (error) { this.db.exec('rollback'); throw error }
        let audited = true
        try { this.repository.recordBatchFeishuResubmission(batchId, actor.authUserId, revision.source_submission_id, revision.instance_code, revision.task_id, actor, connection.id) }
        catch (error) { audited = false; console.error('expenses.feishu_revision_audit_pending', errorText(error)) }
        if (audited) this.releaseSubmittedBatch(batchId, actor.authUserId)
        return { instanceCode: revision.instance_code, status: 'submitted', duplicate: false, localAuditPending: !audited }
      }
      // Persist the uncertainty boundary before sending any create request.
      const currentConnection = this.connection(connection.id)!
      if (currentConnection.revision !== connection.revision || this.identity(actor.authUserId, connection.id)?.feishuUserId !== identity.feishuUserId) throw new HttpError(409, '飞书审批配置或身份已变化，请重新预览后提交')
      this.repository.markBatchSubmissionUnknown(batchId, actor.authUserId)
      const started = this.db.prepare("update expenses_feishu_submissions set status='unknown',approval_code=?,app_id=?,tenant_key=?,feishu_user_id=?,batch_title=?,updated_at=? where id=? and status='preparing'").run(connection.approvalCode, connection.appId, connection.tenantKey ?? '', identity.feishuUserId, detail.batch.title, this.timestamp(), submission!.id)
      if (started.changes !== 1) throw new HttpError(409, '飞书提交状态已变化，请刷新后重试')
      createCallStarted = true
      const instanceCode = await this.api.createInstance(connection, { userId: identity.feishuUserId, uuid: submission!.uuid, createdAt: submission!.created_at, form })
      createAccepted = true
      this.db.prepare("update expenses_feishu_submissions set status='submitted', instance_code=?, batch_title=?, total_amount_cents=?, invoice_count=?, feishu_user_id=?, error_message='', updated_at=? where id=?").run(instanceCode, detail.batch.title, preview.totalAmountCents, preview.invoiceCount, identity.feishuUserId, this.timestamp(), submission!.id)
      submission!.status = 'submitted'; submission!.instance_code = instanceCode
      try { this.repository.markBatchSubmitted(batchId, actor.authUserId) }
      catch (error) { console.error('expenses.feishu_batch_archive_pending', errorText(error)) }
      const audited = this.completeSubmissionAudit(submission!, actor)
      if (audited) this.releaseSubmittedBatch(batchId, actor.authUserId)
      return { instanceCode, status: 'submitted', duplicate: false, localAuditPending: !audited }
    } catch (error) {
      if (revision) {
        const definitelyRejected = error instanceof HttpError && error.status === 409
        const status = resubmitCallStarted && (resubmitAccepted || !definitelyRejected) ? 'unknown' : 'failed'
        this.db.prepare('update expenses_feishu_revisions set status=?,error_message=?,updated_at=? where id=? and status=\'processing\'').run(status, errorText(error), this.timestamp(), revision.id)
        if (status === 'unknown') {
          try { this.repository.markBatchResubmissionUnknown(batchId, actor.authUserId, actor) }
          catch (lockError) { console.error('expenses.feishu_revision_unknown_lock_failed', errorText(lockError)) }
        } else this.repository.releaseBatchExport(batchId, actor.authUserId)
      } else {
        if (createCallStarted && (createAccepted || !(error instanceof FeishuCreateRejected))) {
          this.db.prepare("update expenses_feishu_submissions set error_message=?,updated_at=? where id=? and status='unknown'").run(errorText(error), this.timestamp(), submission!.id)
          throw new HttpError(504, '飞书提交结果待确认，请核对回执')
        }
        this.db.prepare("update expenses_feishu_submissions set status='failed', error_message=?, updated_at=? where id=? and status<>'submitted'").run(errorText(error), this.timestamp(), submission!.id)
        this.repository.releaseBatchSubmissionUnknown(batchId, actor.authUserId)
        this.repository.releaseBatchExport(batchId, actor.authUserId)
      }
      throw error
    }
  }
}
