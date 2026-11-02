import { useState } from 'react'
import { TextAction } from '@trada/ui/controls'
import type { BootstrapPayload } from '../../shared/types'
import { FolioSelectionDialog } from './FolioSelectionDialog'
import type { FolioViewResource } from './folioCatalog'

export function FolioExistingBinding({ resource, record, bootstrap, onSaved, disabled }: {
  resource: FolioViewResource; record: { id: string } & Record<string, unknown>; bootstrap: BootstrapPayload;
  onSaved: (boot: BootstrapPayload) => void; disabled?: boolean;
}) {
  const [open, setOpen] = useState(false)
  const names = resource === 'products' ? ['officialName', 'specification'] : resource === 'warehouses' ? ['warehouseName', 'receiverName', 'receiverPhone', 'receiverAddress'] : ['name', 'shortName']
  const existing = { sourceId: record.id, name: String(record.name ?? record.officialName ?? record.warehouseName ?? '旧资料'), fields: Object.fromEntries(names.map(name => [name, record[name] ?? ''])) }
  return <><TextAction disabled={disabled} onClick={() => setOpen(true)}>关联 Folio</TextAction>{open ? <FolioSelectionDialog resource={resource} existing={existing} bootstrap={bootstrap} onClose={() => setOpen(false)} onSaved={onSaved} /> : null}</>
}
