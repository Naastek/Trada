export const shortageStatusOptions = [
  { value: 'open', label: '待处理' },
  { value: 'in_progress', label: '处理中' },
  { value: 'waiting', label: '等待中' },
  { value: 'resolved', label: '已解决' },
  { value: 'dismissed', label: '已忽略' },
] as const

export type ShortageStatus = typeof shortageStatusOptions[number]['value']

const shortageStatusLabels = new Map<string, string>(
  shortageStatusOptions.map((option) => [option.value, option.label]),
)

export function normalizeShortageStatus(value: string | null | undefined): ShortageStatus {
  return shortageStatusOptions.some((option) => option.value === value) ? value as ShortageStatus : 'open'
}

export function shortageStatusLabel(value: string | null | undefined) {
  return shortageStatusLabels.get(value ?? '') ?? '待处理'
}

export function shortageStatusBadgeClass(value: string | null | undefined) {
  const status = normalizeShortageStatus(value)
  if (status === 'in_progress') return 'badge badge--plan-in_progress'
  if (status === 'waiting') return 'badge badge--pending'
  if (status === 'resolved') return 'badge badge--success'
  if (status === 'dismissed') return 'badge badge--inactive'
  return 'badge badge--open'
}
