import type { ReactNode } from 'react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@trada/ui/controls'
import { SearchField } from '@trada/ui/form'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import { Page } from '@trada/ui/surfaces'
import { TableColumnFilter, TableFilterDateRange, TableFilterOptions, TableFilterText, TableToolbar, type TableActiveFilter } from '@trada/ui/table'
import { folioApi, type Bootstrap, type HistoryChange } from './api'
import { FolioChangeList } from './FolioChangeList'
import { historyModule, historyModules } from './historyValue'
import { folioHistoryDefaultCache } from './pageCaches'

type Filters = { q: string; kind: string; actor: string; source: string; from: string; to: string }
const empty: Filters = { q: '', kind: '', actor: '', source: '', from: '', to: '' }
const keys = Object.keys(empty) as Array<keyof Filters>
function fromLocation(): Filters {
  const params = new URLSearchParams(window.location.search)
  return Object.fromEntries(keys.map(key => [key, params.get(`history_${key}`) ?? ''])) as Filters
}
function requestFilters(filters: Filters) {
  return {
    q: filters.q.trim(), actor: filters.actor.trim(), source: filters.source,
    from: filters.from ? `${filters.from}T00:00:00+08:00` : '',
    to: filters.to ? `${filters.to}T23:59:59.999+08:00` : '',
  }
}
export function FolioHistoryPage({ active = true, header, boot, onOpenRecord }: { active?: boolean; header?: ReactNode; boot: Bootstrap; onOpenRecord: (id: string) => void }) {
  const [draft, setDraft] = useState(fromLocation)
  const [applied, setApplied] = useState(fromLocation)
  const isDefaultFilters = (filters: Filters) => keys.every((key) => !filters[key])
  const [initialCached] = useState(() => (isDefaultFilters(applied) ? folioHistoryDefaultCache.read(boot.actor.authUserId) : null))
  const [changes, setChanges] = useState<HistoryChange[]>(() => initialCached?.changes ?? [])
  const [cursor, setCursor] = useState<string | undefined>(() => initialCached?.nextCursor)
  const [loading, setLoading] = useState(() => !initialCached)
  const [error, setError] = useState('')
  const requestId = useRef(0)
  const inFlight = useRef(false)
  const recordsRef = useRef(boot.records)
  useEffect(() => {
    recordsRef.current = boot.records
  }, [boot.records])
  const load = useCallback(async (filters: Filters, next?: string) => {
    const id = ++requestId.current
    const cached = !next && isDefaultFilters(filters) ? folioHistoryDefaultCache.read(boot.actor.authUserId) : null
    const background = Boolean(cached)
    inFlight.current = true
    if (!background) {
      setLoading(true)
      setError('')
      if (!next) { setCursor(undefined) }
    }
    try {
      let page = next
      let nextCursor: string | undefined
      let matching: HistoryChange[]
      do {
        const result = await folioApi.allHistory({ ...requestFilters(filters), ...(page ? { cursor: page } : {}) })
        if (requestId.current !== id) return
        if (!Array.isArray(result.changes)) throw new Error('Invalid history response')
        matching = filters.kind ? result.changes.filter(change => (historyModule(change, recordsRef.current) || 'unknown') === filters.kind) : result.changes
        nextCursor = result.nextCursor === page ? undefined : result.nextCursor
        page = nextCursor
      } while (!matching.length && page)
      if (!next && isDefaultFilters(filters)) {
        folioHistoryDefaultCache.write({ changes: matching, nextCursor }, boot.actor.authUserId)
      }
      setChanges(previous => next ? [...new Map([...previous, ...matching].map(change => [change.id, change])).values()] : matching)
      setCursor(nextCursor)
    } catch { if (requestId.current === id && !background) setError('变更记录加载失败，请重试。') }
    finally { if (requestId.current === id) { setLoading(false); inFlight.current = false } }
  }, [boot.actor.authUserId])
  useEffect(() => {
    if (!active) return
    void load(applied)
    const sequence = requestId
    return () => { sequence.current++ }
  }, [active, applied, load])
  useEffect(() => {
    const restore = () => { const filters = fromLocation(); setDraft(filters); setApplied(filters) }
    window.addEventListener('popstate', restore)
    return () => window.removeEventListener('popstate', restore)
  }, [])
  function apply(filters: Filters) {
    if (filters.from && filters.to && filters.from > filters.to) { setError('结束日期不能早于开始日期。'); return }
    setError('')
    const params = new URLSearchParams(window.location.search)
    keys.forEach(key => { if (filters[key]) params.set(`history_${key}`, filters[key]); else params.delete(`history_${key}`) })
    window.history.replaceState(window.history.state, '', `${window.location.pathname}?${params}${window.location.hash}`)
    setApplied({ ...filters })
  }
  const updateFilter = (patch: Partial<Filters>) => {
    const next = { ...draft, ...patch }
    setDraft(next)
    apply(next)
  }
  const hasFilters = keys.some(key => Boolean(draft[key] || applied[key]))
  const dateError = draft.from && draft.to && draft.from > draft.to ? '结束日期不能早于开始日期。' : ''
  const activeFilterChips: TableActiveFilter[] = []
  if (applied.from || applied.to) {
    activeFilterChips.push({
      key: 'date',
      label: '时间',
      value: `${applied.from || '不限'} 至 ${applied.to || '不限'}`,
      onRemove: () => updateFilter({ from: '', to: '' }),
    })
  }
  if (applied.kind) {
    activeFilterChips.push({
      key: 'kind',
      label: '资料模块',
      value: historyModules.get(applied.kind) ?? '模块未记录',
      onRemove: () => updateFilter({ kind: '' }),
    })
  }
  if (applied.source) {
    const sourceNames: Record<string, string> = { folio: 'Folio', feishu: '飞书', application: '业务应用', system: '系统' }
    activeFilterChips.push({
      key: 'source',
      label: '修改来源',
      value: sourceNames[applied.source] ?? applied.source,
      onRemove: () => updateFilter({ source: '' }),
    })
  }
  if (applied.actor) {
    activeFilterChips.push({
      key: 'actor',
      label: '操作者',
      value: applied.actor,
      onRemove: () => updateFilter({ actor: '' }),
    })
  }
  return <Page title="变更记录">
    {header}
    <TableToolbar
      activeFilters={activeFilterChips}
      label="筛选变更记录"
      summary={loading ? '正在加载…' : `当前 ${changes.length} 条`}
      onReset={hasFilters ? () => { setDraft(empty); apply(empty) } : undefined}
      actions={<Button disabled={loading} onClick={() => void load(applied)}>刷新</Button>}
    >
      <SearchField
        ariaLabel="搜索资料或字段"
        clearable
        placeholder="搜索资料或字段"
        size="compact"
        value={draft.q}
        onValueChange={value => updateFilter({ q: value })}
      />
    </TableToolbar>
    {error ? <ErrorState message={error} action={<Button onClick={() => void load(applied)}>重试</Button>} /> : null}
    {loading && changes.length === 0 ? <LoadingState message="正在加载变更记录…" /> : null}
    <FolioChangeList
      changes={changes}
      catalogs={boot.catalogs}
      records={boot.records}
      actor={boot.actor}
      showRecord
      showHeadWhenEmpty
      columnFilters={{
        when: (
          <TableColumnFilter active={Boolean(applied.from || applied.to)} label="时间">
            <TableFilterDateRange
              error={dateError}
              fromLabel="记录开始日期"
              toLabel="记录结束日期"
              value={{ from: draft.from, to: draft.to }}
              onChange={(next) => updateFilter({ from: next?.from ?? '', to: next?.to ?? '' })}
              onClear={() => updateFilter({ from: '', to: '' })}
            />
          </TableColumnFilter>
        ),
        module: (
          <TableColumnFilter active={Boolean(applied.kind)} label="资料模块">
            <TableFilterOptions
              allLabel="全部模块"
              label="资料模块"
              options={[...Array.from(historyModules, ([value, label]) => ({ value, label })), { value: 'unknown', label: '模块未记录' }]}
              sortOptions={false}
              value={applied.kind}
              onChange={(value) => updateFilter({ kind: value })}
            />
          </TableColumnFilter>
        ),
        change: (
          <TableColumnFilter active={Boolean(applied.source)} label="修改来源">
            <TableFilterOptions
              allLabel="全部来源"
              label="修改来源"
              options={[{ value: 'folio', label: 'Folio' }, { value: 'feishu', label: '飞书' }, { value: 'application', label: '业务应用' }, { value: 'system', label: '系统' }]}
              sortOptions={false}
              value={applied.source}
              onChange={(value) => updateFilter({ source: value })}
            />
          </TableColumnFilter>
        ),
        actor: (
          <TableColumnFilter active={Boolean(applied.actor)} label="操作者">
            <TableFilterText
              ariaLabel="操作者"
              label="操作者"
              placeholder="筛选操作者"
              value={draft.actor}
              onChange={(value) => updateFilter({ actor: value })}
            />
          </TableColumnFilter>
        ),
      }}
      onOpenRecord={onOpenRecord}
    />
    {!loading && !error && !changes.length ? <EmptyState message="没有匹配的变更记录。" /> : null}
    {cursor ? <Button disabled={loading} onClick={() => { if (!inFlight.current) void load(applied, cursor) }}>加载更早记录</Button> : null}
  </Page>
}
