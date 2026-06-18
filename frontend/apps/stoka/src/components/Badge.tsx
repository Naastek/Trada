import { optionLabel, productSupplyStatusOptions, statusLabels } from '../utils/format'

export function Badge({ value }: { value: string | null | undefined }) {
  const text = value ?? '-'
  return <span className={`badge badge--${text.toLowerCase()}`}>{statusLabels[text] ?? text}</span>
}

export function SupplyBadge({ value }: { value: string | null | undefined }) {
  const text = value ?? '-'
  return <span className={`badge badge--${text.toLowerCase()}`}>{optionLabel(productSupplyStatusOptions, text)}</span>
}

