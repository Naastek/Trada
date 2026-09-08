import { Settings2 } from 'lucide-react'
import { Button } from './Primitives'

export function SettingsEditorRow({
  title,
  summary,
  actionLabel,
  hasDraft = false,
  onOpen,
}: {
  title: string
  summary: string
  actionLabel?: string
  hasDraft?: boolean
  onOpen?: () => void
}) {
  return <section className="setting-row setting-row--wide">
    <span>
      <strong>{title}</strong>
      <small>{summary}{hasDraft ? ' · 有未完成草稿' : ''}</small>
    </span>
    {actionLabel && onOpen ? <Button icon={<Settings2 size={15} />} onClick={onOpen}>{actionLabel}</Button> : null}
  </section>
}
