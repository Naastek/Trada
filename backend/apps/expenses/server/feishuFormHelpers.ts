import { createHash } from 'node:crypto'
import { HttpError } from './httpError.js'
import { text, object, definitionObjects, definitionFormWidgets, uniqueWidgets, widgetLabel, widgetOptionChoices } from './feishuDefinitionModel.js'
import type { FeishuConnectionInput, FeishuFieldMapping, FeishuWorkflowField, FeishuReceiptAccountRequirement } from './feishuIntegration.js'

const CONNECTION_ID = 'primary'
const UNSUPPORTED_NATIVE_ACCOUNT_MESSAGE = '飞书创建审批实例 API 不支持原生“收款账户（account）”控件。请在飞书审批定义中改用多行文本控件“报销款收款账户”，然后在 Expenses 重新读取、保存并校验审批定义；否则会导致账户及其他表单内容在详情或打印中缺失。'

export function stableConnectionId(value: unknown, allowLegacyPrimary = true) {
  const id = text(value) || (allowLegacyPrimary ? CONNECTION_ID : '')
  if (!id || !/^[a-z][a-z0-9_-]{0,63}$/u.test(id)) throw new HttpError(400, '飞书连接 ID 必须以小写字母开头，且只能包含小写字母、数字、下划线或连字符')
  return id
}
export function normalizedReceiptAccount(value: unknown) {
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
export function connectionDraftInput(value: unknown): FeishuConnectionInput {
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
function recordList(value: unknown): Record<string, unknown>[] { return Array.isArray(value) ? value.filter(object) : [] }
export function returnedTaskSnapshot(instance: Record<string, unknown>, expectedUserId: string) {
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
export function formFingerprint(value: unknown) {
  let parsed = value
  if (typeof parsed === 'string') {
    try { parsed = JSON.parse(parsed) as unknown } catch { return '' }
  }
  if (!Array.isArray(parsed)) return ''
  return createHash('sha256').update(JSON.stringify(canonicalJson(parsed))).digest('hex')
}
function selectWidget(candidates: Record<string, unknown>[], terms: string[], label: string) {
  const scored = candidates.map((entry) => ({ entry, score: terms.reduce((score, term) => score + (widgetLabel(entry).includes(term) ? term.length : 0), 0) }))
  const highest = Math.max(...scored.map(({ score }) => score), 0)
  const matches = scored.filter(({ score }) => score === highest && (highest > 0 || candidates.length === 1))
  if (matches.length !== 1) throw new HttpError(409, `无法自动识别${label}控件，请在飞书审批定义中确认控件名称和类型`)
  return matches[0]!.entry
}
export function pickWidget(value: unknown, types: string[], terms: string[], label: string, exactLabels: string[] = []) {
  const candidates = uniqueWidgets(value).filter((entry) => types.includes(text(entry.type)))
  const exact = candidates.filter((entry) => exactLabels.includes(widgetLabel(entry).trim()))
  if (exact.length === 1) return exact[0]!
  return selectWidget(candidates, terms, label)
}
export function pickTopLevelWidget(value: unknown, types: string[], terms: string[], label: string) {
  return selectWidget(definitionFormWidgets(value).filter((entry) => types.includes(text(entry.type))), terms, label)
}
export function assertOneToOneCategoryOptions(categoryOptions: Record<string, string>) {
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

export function receiptAccountRequirement(accountWidget: Record<string, unknown> | undefined, workflow: FeishuWorkflowField[], topLevelWidgets: Record<string, unknown>[]): Omit<FeishuReceiptAccountRequirement, 'configured'> {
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

export function receiptAccountIsVisible(requirement: Pick<FeishuReceiptAccountRequirement, 'visibleWhen'> | undefined, workflowValues: Record<string, string>) {
  return !requirement?.visibleWhen || requirement.visibleWhen.values.includes(text(workflowValues[requirement.visibleWhen.selectionKey]))
}

export function approvalDefinitionFingerprint(definition: unknown) {
  const canonical = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map(canonical)
    if (object(value)) return Object.fromEntries(Object.keys(value).sort().map((key) => [key, canonical(value[key])]))
    return value == null || ['string', 'number', 'boolean'].includes(typeof value) ? value : null
  }
  return createHash('sha256').update(JSON.stringify(canonical(definitionFormWidgets(definition)))).digest('hex')
}

export function assertSupportedAccountWidget(widget: Record<string, unknown> | undefined) {
  if (text(widget?.type) === 'account') throw new HttpError(409, UNSUPPORTED_NATIVE_ACCOUNT_MESSAGE)
}
export function workflowFieldValue(field: FeishuWorkflowField, rawValue: unknown) {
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

export interface ConnectRequirement {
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

export function connectRequirements(definition: Record<string, unknown>, detailsWidgetId: string, detailTypeWidgetId: string) {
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

export function detailRowConnectCapability(
  requirements: ConnectRequirement[],
  optionId: string,
): { hasDetailConnect: boolean; detailConnectRequired: boolean; detailConnectLabel?: string } {
  const matched = requirements.filter(
    (requirement) =>
      requirement.placement === 'detailRow'
      && (requirement.categoryOptionIds.length === 0 || requirement.categoryOptionIds.includes(optionId)),
  )
  const labels = [...new Set(matched.map((requirement) => requirement.name.trim()).filter(Boolean))]
  return {
    hasDetailConnect: matched.length > 0,
    detailConnectRequired: matched.some((requirement) => requirement.required),
    ...(labels.length ? { detailConnectLabel: labels.join(' / ') } : {}),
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

export function activityMetadata(instance: Record<string, unknown>) {
  const tripGroup = tripGroupMetadata(instance)
  return {
    activityType: instanceNamedFieldValue(instance, '活动经费类型'),
    activityDescription: instanceNamedFieldValue(instance, '活动说明'),
    travelReason: instanceNamedFieldValue(instance, '出差事由') || instanceNamedFieldValue(instance, '差旅事由') || tripGroup.travelReason,
    travelItinerary: instanceNamedFieldValue(instance, '出差行程') || instanceNamedFieldValue(instance, '差旅行程') || tripGroup.travelItinerary,
  }
}

export function activityTypeCategory(value: string) {
  const normalized = value.replace(/\s+/g, '')
  if (normalized.includes('团建') || normalized.includes('团队建设') || normalized.includes('团队活动') || normalized.includes('员工活动')) return '团建费'
  if (normalized.includes('招待') || normalized.includes('接待') || normalized.includes('交际') || normalized.includes('应酬')) return '招待费'
  return normalized
}

export function activityTypeMatchesCategory(activityType: string, category: string) {
  return activityTypeCategory(activityType) === activityTypeCategory(category)
}

