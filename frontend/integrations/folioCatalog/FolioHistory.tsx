import { useCallback, useEffect, useRef, useState } from 'react'
import { Button, TextAction } from '@trada/ui/controls'
import { FolioChangeList } from './FolioChangeList'
import { FolioVersions, FolioVersionSnapshot } from './FolioVersions'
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

export function FolioHistory({ active, record, catalog, catalogs, records, actor }: {
  active: boolean; record: FolioRecord; catalog: Catalog; catalogs: Catalog[]; records: FolioRecord[]; actor: Actor
}) {
  const [history, setHistory] = useState<RecordHistory | null>(null)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [showVersions, setShowVersions] = useState(false)
  const [selectedVersion, setSelectedVersion] = useState('')
  const started = useRef(false)
  const pending = useRef(false)

  const load = useCallback(async (cursor?: string) => {
    if (pending.current) return
    pending.current = true
    setLoading(true)
    setError('')
    try {
      const result = await folioApi.history(record.kind, record.id, cursor)
      const incoming = result.changes ?? legacyChanges(result, record, catalog)
      setHistory(previous => ({
        ...result,
        changes: cursor ? [...new Map([...(previous?.changes ?? []), ...incoming].map(item => [item.id, item])).values()] : incoming,
        revisions: cursor ? [...new Map([...(previous?.revisions ?? []), ...(result.revisions ?? [])].map(item => [item.version, item])).values()] : result.revisions ?? [],
      }))
    } catch {
      setError('变更记录加载失败，请重试。')
    } finally {
      pending.current = false
      setLoading(false)
    }
  }, [record, catalog])

  useEffect(() => {
    if (!active || started.current) return
    started.current = true
    void load()
  }, [active, load])

  const { changes = [], revisions = [], nextCursor } = history ?? {}
  const snapshots = new Map(revisions.map(revision => [revision.version, revision]))
  return <section className="folio-history" aria-label="变更记录">
    <div className="folio-history__toolbar">
      <Button aria-pressed={!showVersions} onClick={() => setShowVersions(false)}>修改时间线</Button>
      <Button aria-pressed={showVersions} onClick={() => setShowVersions(true)}>按版本号查快照</Button>
      <TextAction disabled={loading} onClick={() => void load()}>刷新</TextAction>
    </div>
    {loading ? <LoadingState message="正在加载变更记录…" /> : null}
    {error ? <ErrorState message={error} action={<Button onClick={() => void load()}>重试</Button>} /> : null}
    {showVersions && history ? <FolioVersions revisions={revisions} value={selectedVersion} onChange={setSelectedVersion} catalog={catalog} catalogs={catalogs} records={records} /> : null}
    <div hidden={showVersions}>
      {history && !changes.length ? <EmptyState message="暂无变更记录" /> : null}
      {changes.length ? <FolioChangeList changes={changes} catalogs={catalogs} records={records} actor={actor}
        renderSnapshot={version => {
          const revision = snapshots.get(version)
          return revision ? <FolioVersionSnapshot revision={revision} catalog={catalog} catalogs={catalogs} records={records} /> : null
        }} /> : null}
      {nextCursor ? <Button disabled={loading} onClick={() => void load(nextCursor)}>加载更早记录</Button> : null}
    </div>
  </section>
}
