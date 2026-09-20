import { useEffect, useRef, useState } from 'react'
import { Button, TextAction } from '@trada/ui/controls'
import { FolioChangeList } from './FolioChangeList'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import { folioApi, type Actor, type Catalog, type FolioRecord, type HistoryChange, type RecordHistory } from './api'

// Old servers/revisions retain only snapshots. Never invent an editor or a
// before-value for a version whose predecessor is absent.
function legacyChanges(history: RecordHistory, record: FolioRecord, catalog: Catalog): HistoryChange[] {
  const revisions = [...(history.revisions ?? [])].sort((a, b) => b.version - a.version)
  return revisions.map((revision, index) => {
    const previous = revisions[index + 1]
    const hasPrevious = previous?.version === revision.version - 1
    const feishu = revision.actorAuthUserId === 'system:feishu' || revision.source.includes('feishu')
    return {
      id: `revision:${revision.version}`, version: revision.version,
      record: { id: record.id, kind: record.kind, code: record.code, label: String(record.fields[catalog.nameField] ?? '未命名资料') },
      action: feishu ? 'synced_from_feishu' : revision.version === 1 ? 'created' : 'updated',
      origin: { system: feishu ? 'feishu' : revision.source.includes('projection') ? 'application' : 'folio' },
      actor: { ...(!revision.actorAuthUserId.startsWith('system:') ? { authUserId: revision.actorAuthUserId } : {}), displayName: null },
      occurredAt: feishu ? null : revision.createdAt, detectedAt: revision.createdAt,
      fieldChanges: catalog.fields.filter(field => !hasPrevious || JSON.stringify(previous.fields[field.name]) !== JSON.stringify(revision.fields[field.name])).map(field => ({
        field: field.name, label: field.name, before: hasPrevious ? previous.fields[field.name] : null,
        after: revision.fields[field.name], beforeKnown: hasPrevious && Object.hasOwn(previous.fields, field.name), afterKnown: Object.hasOwn(revision.fields, field.name),
      })),
      evidence: { kind: 'snapshot', exactFieldEvidence: false },
    }
  })
}

export function FolioHistory({ record, catalog, catalogs, records, actor }: {
  record: FolioRecord; catalog: Catalog; catalogs: Catalog[]; records: FolioRecord[]; actor: Actor
}) {
  const [changes, setChanges] = useState<HistoryChange[] | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [cursor, setCursor] = useState<string | undefined>()
  const requestVersion = useRef(0)
  useEffect(() => () => { requestVersion.current++ }, [])
  async function load(more = false) {
    if (loading) return
    const version = ++requestVersion.current
    setLoading(true); setError('')
    try {
      const result = await folioApi.history(record.kind, record.id, more ? cursor : undefined)
      if (version !== requestVersion.current) return
      const incoming = result.changes ?? legacyChanges(result, record, catalog)
      setChanges(previous => more ? [...new Map([...(previous ?? []), ...incoming].map(item => [item.id, item])).values()] : incoming)
      setCursor(result.nextCursor)
    } catch {
      if (version === requestVersion.current) setError('修改记录加载失败，请重试。')
    } finally { if (version === requestVersion.current) setLoading(false) }
  }
  return <section className="folio-history" aria-label="修改记录">
    <TextAction disabled={loading} onClick={() => void load()}>{changes ? '刷新修改记录' : '修改记录'}</TextAction>
    {loading ? <LoadingState message="正在加载修改记录" /> : null}
    {error ? <ErrorState message={error} action={<Button onClick={() => void load()}>重试</Button>} /> : null}
    {changes?.length === 0 ? <EmptyState message="暂无修改记录" /> : null}
    {changes?.length ? <FolioChangeList changes={changes} catalogs={catalogs} records={records} actor={actor} /> : null}
    {cursor ? <Button disabled={loading} onClick={() => void load(true)}>加载更早记录</Button> : null}
  </section>
}
