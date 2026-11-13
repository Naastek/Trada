import { useCallback, useEffect, useRef, useState } from 'react'
import { Button } from '@trada/ui/controls'
import { Field } from '@trada/ui/form'
import { Panel } from '@trada/ui/surfaces'
import { ErrorState } from '@trada/ui/states'
import { requestJson, postJson } from '../api/client'

type Intake = { sourceId: string; resource: string; folioRecordId: string; fields: Record<string, string | null>; missingFields: string[]; registrationStatus: string; availability?: string }
export function FolioIntakePanel({ resource, canConfigure }: { resource: string; canConfigure: boolean }) {
  const [records, setRecords] = useState<Intake[]>([])
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [drafts, setDrafts] = useState<Record<string, Record<string, string>>>({})
  const [expanded, setExpanded] = useState(false)
  const [saving, setSaving] = useState(false)
  const lifecycle = useRef<AbortController | null>(null)
  const load = useCallback(async (signal: AbortSignal) => {
    try {
      const payload = await requestJson<{ records: Intake[] }>('/api/folio-intake', { signal })
      if (signal?.aborted) return
      if (!Array.isArray(payload.records)) throw new Error('共同资料目录格式无效')
      setRecords(payload.records); setError('')
    } catch (cause) { if (!signal?.aborted) setError(cause instanceof Error ? cause.message : '共同资料目录读取失败') }
  }, [])
  useEffect(() => {
    const controller = new AbortController()
    lifecycle.current = controller
    let inFlight = false
    const refresh = async () => {
      if (inFlight || document.visibilityState === 'hidden') return
      inFlight = true
      try { await load(controller.signal) } finally { inFlight = false }
    }
    void refresh()
    const timer = window.setInterval(() => { void refresh() }, 30000)
    window.addEventListener('focus', refresh)
    return () => { controller.abort(); lifecycle.current = null; window.clearInterval(timer); window.removeEventListener('focus', refresh) }
  }, [load])
  const edit = (id: string, key: string, value: string) => setDrafts(current => ({ ...current, [id]: { ...current[id], [key]: value } }))
  async function save(row: Intake) {
    const signal = lifecycle.current?.signal
    if (!signal || signal.aborted) return
    setSaving(true); setError(''); setMessage('')
    try {
      await postJson(`/api/folio-intake/${row.resource}/${encodeURIComponent(row.sourceId)}/configuration`, drafts[row.sourceId] ?? {})
      if (signal.aborted) return
      setMessage('业务配置已保存，应用同步后生效')
      await load(signal)
    } catch (cause) { if (!signal.aborted) setError(cause instanceof Error ? cause.message : '业务配置保存失败') }
    finally { if (!signal.aborted) setSaving(false) }
  }
  const visible = records.filter(row => resource === 'all' || row.resource === resource)
  if (resource === 'all' && !visible.length && !error) return null
  return <Panel title="共同资料 · 待配置">
    {error ? <ErrorState title="共同资料读取或保存失败" message={error} /> : null}
    {message ? <p role="status">{message}</p> : null}
    {resource === 'all' && visible.length > 0 ? <><p>待配置产品 {visible.filter(row => row.resource === 'products').length} 项、库存仓 {visible.filter(row => row.resource === 'warehouses').length} 项、客户 {visible.filter(row => row.resource === 'customers').length} 项；完成前不可用于业务。</p><Button onClick={() => setExpanded(value => !value)}>{expanded ? '收起详情' : '查看待配置详情'}</Button></> : null}
    {resource === 'all' && !expanded ? null : !visible.length ? <p>暂无待配置资料。Folio 有效资料会自动加入，业务配置仍在本应用维护。</p> : visible.map(row => <div key={row.sourceId}>
      <p>{Object.values(row.fields).filter(Boolean).join(' / ')} · {row.availability === 'archived' ? 'Folio 已归档' : row.registrationStatus === 'active' && row.availability !== 'archived' ? '已接入' : '登记未完成'} · 待配置：{row.missingFields.join('、')}</p>
      {canConfigure && resource === 'warehouses' ? <><Field label="港口" value={drafts[row.sourceId]?.portName ?? ''} onChange={value => edit(row.sourceId, 'portName', value)} /><Field label="仓库类型" value={drafts[row.sourceId]?.warehouseType ?? ''} onChange={value => edit(row.sourceId, 'warehouseType', value)} /></> : null}
      {canConfigure && resource === 'warehouses' && row.registrationStatus === 'active' && row.availability !== 'archived' ? <Button disabled={saving} onClick={() => void save(row)}>保存业务配置</Button> : <p>请在 Folio 补齐共同资料，或由有权限的维护人补齐本地业务配置；完成前不可用于业务。</p>}
    </div>)}
  </Panel>
}
