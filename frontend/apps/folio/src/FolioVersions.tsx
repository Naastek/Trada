import { ScrollArea } from '@trada/ui/scrollArea'
import { useEffect, useMemo, useRef, useState } from 'react'
import { Button, TextAction } from '@trada/ui/controls'
import { SelectField } from '@trada/ui/form'
import { HelpTip } from '@trada/ui/surfaces'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import { folioApi, type Actor, type Catalog, type FolioRecord, type RecordRevision } from './api'
import { valueText } from './historyValue'

type VersionSource = 'manual' | 'system-sync-status' | 'feishu' | 'projection' | string

function sourceLabel(source: VersionSource) {
  if (source === 'system-sync-status') return '同步状态更新'
  if (source.includes('feishu')) return '飞书同步'
  if (source.includes('projection')) return '应用资料更新'
  return 'Folio 版本记录'
}

function availabilityText(value: RecordRevision['availability'] | undefined) {
  if (value === undefined) return '当时可用状态未记录'
  return value === 'available' ? '可用' : '已归档'
}

function codeText(value: RecordRevision['code'] | undefined) {
  if (value === undefined) return '当时编号未记录'
  return value || '空'
}

export function FolioVersions({ record, catalog, catalogs, records }: {
  record: FolioRecord
  catalog: Catalog
  catalogs: Catalog[]
  records: FolioRecord[]
  actor: Actor
}) {
  const [revisions, setRevisions] = useState<RecordRevision[] | null>(null)
  const [selectedVersion, setSelectedVersion] = useState('')
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const requestId = useRef(0)

  useEffect(() => {
    requestId.current += 1
    setRevisions(null)
    setSelectedVersion('')
    setError('')
    setLoading(false)
    return () => { requestId.current += 1 }
  }, [record.id])

  const ordered = useMemo(() => [...(revisions ?? [])].sort((left, right) => right.version - left.version), [revisions])
  const selected = ordered.find(item => String(item.version) === selectedVersion) ?? ordered[0]

  async function load() {
    if (loading) return
    const id = ++requestId.current
    setLoading(true)
    setError('')
    try {
      const history = await folioApi.history(record.kind, record.id)
      if (requestId.current !== id) return
      const next = history.revisions ?? []
      setRevisions(next)
      setSelectedVersion(current => next.some(item => String(item.version) === current) ? current : String([...next].sort((left, right) => right.version - left.version)[0]?.version ?? ''))
    } catch {
      if (requestId.current === id) setError('资料版本加载失败，请重试。')
    } finally {
      if (requestId.current === id) setLoading(false)
    }
  }

  return <section className="folio-history" aria-label="资料版本">
    <TextAction disabled={loading} onClick={() => void load()}>{revisions ? '刷新资料版本' : '资料版本'}</TextAction>
    {loading ? <LoadingState message="正在加载资料版本" /> : null}
    {error ? <ErrorState message={error} action={<Button onClick={() => void load()}>重试</Button>} /> : null}
    {revisions && !loading && !error && !ordered.length ? <EmptyState message="暂无资料版本" /> : null}
    {selected ? <div className="folio-history__details">
      <SelectField description={<HelpTip label="版本记录说明" content="版本也会记录同步状态变化，不代表每次都修改了资料字段。" />} label="查看版本" options={ordered.map(item => ({ value: String(item.version), label: `版本 ${item.version}，${sourceLabel(item.source)}` }))} sortOptions={false} value={String(selected.version)} onChange={setSelectedVersion} />
      {selected.source === 'system-sync-status' ? <p className="folio-history__evidence">此版本记录同步状态更新。</p> : null}
      <p>记录时间：{Number.isFinite(Date.parse(selected.createdAt)) ? new Date(selected.createdAt).toLocaleString('zh-CN', {timeZone:'Asia/Shanghai',hour12:false}) : '未记录'}</p><ScrollArea className="trada-table-scroll-area" viewportClassName="table-viewport folio-history__table-wrap" ><table className="folio-history__table" aria-label="版本资料快照"><thead><tr><th scope="col">字段</th><th scope="col">版本值</th></tr></thead><tbody>
        <tr><th scope="row">编号</th><td>{codeText(selected.code === null && selected.availability === undefined ? undefined : selected.code)}</td></tr>
        <tr><th scope="row">可用状态</th><td>{availabilityText(selected.availability)}</td></tr>
        {catalog.fields.map(field => <tr key={field.name}><th scope="row">{field.name}</th><td>{Object.hasOwn(selected.fields, field.name) ? valueText(selected.fields[field.name], true, field.name, catalog, catalogs, records) : '当时字段未记录'}</td></tr>)}
      </tbody></table></ScrollArea>
    </div> : null}
  </section>
}
