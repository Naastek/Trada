import { definitionFormWidgets,definitionObjects,text,widgetOptionChoices } from './feishuDefinitionModel.js'
import { assertCompleteCategoryOptions,assertOneToOneCategoryOptions,assertSupportedAccountWidget,connectRequirements } from './feishuFormHelpers.js'
import type { FeishuConnection,FeishuFieldMapping } from './feishuTypes.js'
import { HttpError } from './httpError.js'

export function validateDefinition(connection: FeishuConnection, definition: Record<string, unknown>, categories: () => string[], accountOptionId = '') {
  assertOneToOneCategoryOptions(connection.categoryOptions)
  assertCompleteCategoryOptions(connection.categoryOptions, categories())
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
