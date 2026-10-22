import type { FeishuFieldMapping, FeishuWorkflowField } from './feishuIntegration.js'

export function text(value: unknown) { return typeof value === 'string' ? value.trim() : '' }

export function object(value: unknown): value is Record<string, unknown> { return Boolean(value) && typeof value === 'object' && !Array.isArray(value) }

export function definitionObjects(value: unknown): Record<string, unknown>[] {
  if (typeof value === 'string') { try { return definitionObjects(JSON.parse(value) as unknown) } catch { return [] } }
  if (Array.isArray(value)) return value.flatMap(definitionObjects)
  if (!object(value)) return []
  return [value, ...Object.values(value).flatMap(definitionObjects)]
}

export function definitionFormWidgets(value: unknown) {
  let form: unknown = object(value) ? value.form : value
  if (typeof form === 'string') { try { form = JSON.parse(form) as unknown } catch { return [] } }
  return Array.isArray(form) ? form.filter(object) : []
}

export function approvalDefinitionName(value: Record<string, unknown>) {
  return text(value.approval_name) || text(value.name)
}

export function widgetById(value: unknown, id: string) { return definitionObjects(value).find((entry) => text(entry.id) === id) }

export function uniqueWidgets(value: unknown) {
  const seen = new Set<string>()
  return definitionObjects(value).filter((entry) => {
    const id = text(entry.id)
    if (!id || seen.has(id)) return false
    seen.add(id)
    return true
  })
}

export function widgetLabel(widget: Record<string, unknown>) {
  return text(widget.name || widget.label || widget.title || widget.text || widget.placeholder)
}

export function hasWidgetType(value: unknown, id: string, types: string[]) {
  return Boolean(id && uniqueWidgets(value).some((entry) => text(entry.id) === id && types.includes(text(entry.type))))
}

export function hasTopLevelWidgetType(value: unknown, id: string, types: string[]) {
  return Boolean(id && definitionFormWidgets(value).some((entry) => text(entry.id) === id && types.includes(text(entry.type))))
}

export function categoryOptionMap(categories: string[], choices: Array<{ value: string; label: string }>, existing: Record<string, string>) {
  const byLabel = new Map(choices.map((choice) => [choice.label.trim(), choice.value]))
  return Object.fromEntries(categories.flatMap((category) => {
    const existingValue = existing[category]
    if (existingValue && choices.some((choice) => choice.value === existingValue)) return [[category, existingValue]]
    const exact = byLabel.get(category.trim())
    return exact ? [[category, exact]] : []
  }))
}

export function widgetOptionChoices(widget: Record<string, unknown> | undefined) {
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

export function widgetDisplayCondition(widget: Record<string, unknown>) {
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

export function workflowFields(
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

export function activeWorkflowFields(fields: FeishuWorkflowField[], values: Record<string, string>) {
  return fields.filter((field) => !field.visibleWhen || field.visibleWhen.values.includes(text(values[field.visibleWhen.selectionKey])))
}
