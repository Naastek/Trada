import type { ReactNode } from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@trada/ui/controls'
import { Field, FilterGrid, SelectField } from '@trada/ui/form'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import { Page } from '@trada/ui/surfaces'
import { folioApi, type Bootstrap, type HistoryChange } from './api'
import { FolioChangeList } from './FolioChangeList'

type Filters = { q: string; kind: string; actor: string; source: string; from: string; to: string }
const empty: Filters = { q: '', kind: '', actor: '', source: '', from: '', to: '' }
const keys = Object.keys(empty) as Array<keyof Filters>
function fromLocation(): Filters {
  const params = new URLSearchParams(window.location.search)
  return Object.fromEntries(keys.map(key => [key, params.get(`history_${key}`) ?? ''])) as Filters
}
function requestFilters(filters: Filters) {
  return {
    q: filters.q.trim(), kind: filters.kind, actor: filters.actor.trim(), source: filters.source,
    from: filters.from ? `${filters.from}T00:00:00+08:00` : '',
    to: filters.to ? `${filters.to}T23:59:59.999+08:00` : '',
  }
}
export function FolioHistoryPage({ header, boot, onOpenRecord }: { header?: ReactNode; boot: Bootstrap; onOpenRecord: (id: string) => void }) {
  const [draft, setDraft] = useState(fromLocation)
  const [applied, setApplied] = useState(fromLocation)
  const [changes, setChanges] = useState<HistoryChange[]>([])
  const [cursor, setCursor] = useState<string>()
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const requestId = useRef(0)
  const inFlight = useRef(false)
  const load = useCallback(async (filters: Filters, next?: string) => {
    const id = ++requestId.current
    inFlight.current = true; setLoading(true); setError('')
    if (!next) { setChanges([]); setCursor(undefined) }
    try {
      const result = await folioApi.allHistory({ ...requestFilters(filters), ...(next ? { cursor: next } : {}) })
      if (requestId.current !== id) return
      if (!Array.isArray(result.changes)) throw new Error('Invalid history response')
      setChanges(previous => next ? [...new Map([...previous, ...result.changes].map(change => [change.id, change])).values()] : result.changes)
      setCursor(result.nextCursor)
    } catch { if (requestId.current === id) setError('修改记录加载失败，请重试。') }
    finally { if (requestId.current === id) { setLoading(false); inFlight.current = false } }
  }, [])
  useEffect(() => { void load(applied); const sequence = requestId; return () => { sequence.current++ } }, [applied, load])
  useEffect(() => {
    const restore = () => { const filters = fromLocation(); setDraft(filters); setApplied(filters) }
    window.addEventListener('popstate', restore)
    return () => window.removeEventListener('popstate', restore)
  }, [])
  function apply(filters: Filters) {
    if (filters.from && filters.to && filters.from > filters.to) { setError('结束日期不能早于开始日期。'); return }
    const params = new URLSearchParams(window.location.search)
    keys.forEach(key => { if (filters[key]) params.set(`history_${key}`, filters[key]); else params.delete(`history_${key}`) })
    window.history.replaceState(window.history.state, '', `${window.location.pathname}?${params}${window.location.hash}`)
    setApplied({ ...filters })
  }
  const change = (key: keyof Filters, value: string) => setDraft(previous => ({ ...previous, [key]: value }))
  return <Page title="修改记录">
    {header}
    <form className="folio-activity-filters" onSubmit={event => { event.preventDefault(); apply(draft) }}>
      <FilterGrid>
        <Field label="搜索资料或字段" type="search" value={draft.q} onChange={value => change('q', value)} />
        <SelectField emptyLabel="全部类别" label="资料类别" value={draft.kind} onChange={value => change('kind', value)} options={[{ value: '', label: '全部类别' }, ...boot.catalogs.map(item => ({ value: item.key, label: item.label }))]} />
        <Field label="操作者" value={draft.actor} onChange={value => change('actor', value)} />
        <SelectField emptyLabel="全部来源" label="修改来源" value={draft.source} onChange={value => change('source', value)} options={[{ value: '', label: '全部来源' }, { value: 'folio', label: 'Folio' }, { value: 'feishu', label: '飞书' }, { value: 'application', label: '业务应用' }, { value: 'system', label: '系统' }]} />
        <Field label="记录开始日期" type="date" value={draft.from} onChange={value => change('from', value)} />
        <Field label="记录结束日期" type="date" value={draft.to} onChange={value => change('to', value)} />
      </FilterGrid>
      <div className="folio-activity-actions"><Button type="submit" disabled={loading}>筛选</Button><Button disabled={loading} onClick={() => { setDraft(empty); apply(empty) }}>重置</Button><Button disabled={loading} onClick={() => void load(applied)}>刷新</Button></div>
    </form>
    {error ? <ErrorState message={error} action={<Button onClick={() => void load(applied)}>重试</Button>} /> : null}
    {loading ? <LoadingState message="正在加载修改记录" /> : null}
    {!loading && !error && !changes.length ? <EmptyState message="没有匹配的修改记录。" /> : null}
    <FolioChangeList changes={changes} catalogs={boot.catalogs} records={boot.records} actor={boot.actor} showRecord onOpenRecord={onOpenRecord} />
    {cursor ? <Button disabled={loading} onClick={() => { if (!inFlight.current) void load(applied, cursor) }}>加载更早记录</Button> : null}
  </Page>
}
