import { MicroStatus, type StatusBadgeTone } from '@trada/ui/states'
import { optionLabel, productSupplyStatusOptions, statusLabels } from '../utils/format'

function toneForBadgeValue(value: string): StatusBadgeTone {
  const key = value.toLowerCase()
  if (key === 'active' || key === 'default' || key === 'completed' || key === 'normal' || key === 'confirmed' || key === 'suggested' || key === 'stored' || key === 'p3') return 'ok'
  if (key === 'in_transit' || key === 'plan-superseded') return 'info'
  if (key === 'customs' || key === 'inspection' || key === 'p1') return 'warning'
  if (key === 'inactive' || key === 'cancelled' || key === 'open' || key === 'exception' || key === 'stale' || key === 'risk' || key === 'p0') return 'danger'
  return 'neutral'
}

export function Badge({ value }: { value: string | null | undefined }) {
  const text = value ?? '-'
  return <MicroStatus tone={toneForBadgeValue(text)}>{statusLabels[text] ?? text}</MicroStatus>
}

export function SupplyBadge({ value }: { value: string | null | undefined }) {
  const text = value ?? '-'
  return <MicroStatus tone={toneForBadgeValue(text)}>{optionLabel(productSupplyStatusOptions, text)}</MicroStatus>
}

