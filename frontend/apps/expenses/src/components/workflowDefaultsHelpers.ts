import type { FeishuPreview, FeishuWorkflowField } from '../api/client'

export function filterVisibleWorkflowFields(fields: FeishuWorkflowField[], values: Record<string, string>) {
  return fields.filter((field) => !field.visibleWhen || field.visibleWhen.values.includes(values[field.visibleWhen.selectionKey] ?? ''))
}

export function normalizeWorkflowValuesForFields(
  fields: FeishuWorkflowField[],
  values: Record<string, string>,
): Record<string, string> {
  const visible = filterVisibleWorkflowFields(fields, values)
  return Object.fromEntries(visible.flatMap((field) => {
    const raw = (values[field.selectionKey] ?? '').trim()
    if (!raw) return []
    if (field.options.length && !field.options.some((option) => option.value === raw)) return []
    return [[field.selectionKey, raw]]
  }))
}

export function workflowValuesEqual(left: Record<string, string>, right: Record<string, string>) {
  const leftKeys = Object.keys(left).filter((key) => Boolean(left[key]?.trim()))
  const rightKeys = Object.keys(right).filter((key) => Boolean(right[key]?.trim()))
  if (leftKeys.length !== rightKeys.length) return false
  return leftKeys.every((key) => (left[key] ?? '').trim() === (right[key] ?? '').trim())
}

export function resolvePreviewWorkflowState(
  preview: FeishuPreview,
  currentCompanyOptionId: string,
  currentWorkflowValues: Record<string, string>,
) {
  const companyOptions = preview.companyField?.options ?? []
  const companyOptionId = preview.companyField
    ? (companyOptions.some((option) => option.value === currentCompanyOptionId)
      ? currentCompanyOptionId
      : preview.defaultCompanyOptionId && companyOptions.some((option) => option.value === preview.defaultCompanyOptionId)
        ? preview.defaultCompanyOptionId
        : '')
    : ''

  const workflowValues = Object.fromEntries((preview.workflowFields ?? []).flatMap((field) => {
    const current = currentWorkflowValues[field.selectionKey] ?? ''
    const currentValid = Boolean(current) && (!field.options.length || field.options.some((option) => option.value === current))
    if (currentValid) return [[field.selectionKey, current]]
    const fallback = preview.defaultWorkflowValues?.[field.selectionKey] ?? ''
    const fallbackValid = Boolean(fallback) && (!field.options.length || field.options.some((option) => option.value === fallback))
    return fallbackValid ? [[field.selectionKey, fallback]] : []
  }))

  return { companyOptionId, workflowValues }
}
