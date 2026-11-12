import { useEffect, useMemo, useRef, useState } from 'react'
import { Button, ButtonLink } from '@trada/ui/controls'
import { SelectField } from '@trada/ui/form'
import { Modal, ModalActions } from '@trada/ui/surfaces'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import type { BootstrapPayload } from '../../shared/types'
import { requestErrorMessage, requestJson } from '../api/client'
import { observeFolioCatalog } from './observeFolioCatalog'
import { directFolioId, directFolioProductOptions } from './folioSelectionOptions'
import { folioCreateSearch, folioPurposeMatches, folioCreateKind, folioFieldText, folioViewLabels, folioWorkspaceHref, type FolioCatalogPayload, type FolioViewResource } from './folioCatalog'

export function FolioSelectionDialog({ resource, bootstrap, onClose, onSaved, existing }: {
  existing?: { sourceId: string; name: string; fields: Record<string, unknown> };
  resource: FolioViewResource; bootstrap: BootstrapPayload; onClose: () => void; onSaved: (boot: BootstrapPayload) => void
}) {
  const [catalog, setCatalog] = useState<FolioCatalogPayload | null>(null)
  const [selectedId, setSelectedId] = useState('')
  const [customerId, setCustomerId] = useState('')
  const [error, setError] = useState('')
  const [selectedSaved, setSelectedSaved] = useState(false)
  const [saving, setSaving] = useState(false)
  const [refresh, setRefresh] = useState(0)
  const creation = useRef<{ tab: Window; origin: string; ticket: string } | null>(null)
  const [returnedId, setReturnedId] = useState('')
  const name = existing?.name
  const shortName = typeof existing?.fields.shortName === 'string' ? existing.fields.shortName : ''
  const guidedCreate = Boolean(existing) && folioCreateKind[resource] === 'entities'
  useEffect(() => {
    if (!guidedCreate) return
    const receive = (event: MessageEvent) => {
      const pending = creation.current
      if (!pending || event.source !== pending.tab || event.origin !== pending.origin || event.data?.ticket !== pending.ticket) return
      if (event.data.type === 'folio:entity-draft') pending.tab.postMessage({ type: 'formdesk:entity-draft', ticket: pending.ticket, name, shortName }, pending.origin)
      if (event.data.type === 'folio:entity-saved' && typeof event.data.id === 'string') {
        creation.current = null
        setSelectedId('')
        setReturnedId(event.data.id)
        setRefresh(value => value + 1)
      }
    }
    window.addEventListener('message', receive)
    return () => window.removeEventListener('message', receive)
  }, [guidedCreate, name, shortName])
  useEffect(() => selectedSaved ? undefined : observeFolioCatalog(resource, value => { setCatalog(value); setError('') }, cause => { setCatalog(null); setError(requestErrorMessage(cause, '资料加载失败，请重试。')) }), [resource, refresh, selectedSaved])
  const options = useMemo(() => {
    if (!catalog) return []
    const selfPending = new Set(catalog.pendingBindings?.filter(row => row.sourceRecordId === existing?.sourceId).map(row => row.folioRecordId) ?? [])
    const selectableCatalog = { ...catalog, boundRecordIds: catalog.boundRecordIds.filter(id => !selfPending.has(id)) }
    if (resource === 'products') return directFolioProductOptions(selectableCatalog).map(option => ({ ...option, value: directFolioId('products', option.value)! }))
    return catalog.records.filter(record => record.kind === folioCreateKind[resource] && record.availability === 'available' && !['停用', '归档'].includes(String(record.fields['资料状态'])) && !selectableCatalog.boundRecordIds.includes(record.id)
      && folioPurposeMatches(resource, record))
      .map(record => ({ value: record.id, label: `${record.code || '编号异常'}，${folioFieldText(record, resource === 'warehouses' ? '仓库名称' : '全名')}` }))
  }, [catalog, resource, existing?.sourceId])
  useEffect(() => {
    if (!returnedId || !options.some(option => option.value === returnedId)) return
    setSelectedId(returnedId)
    setReturnedId('')
  }, [options, returnedId])
  const selected = catalog?.records.find(record => record.id === selectedId)
  const submit = async () => {
    if (saving || !selectedSaved && (!selected || !options.some(option => option.value === selectedId))) return
    setSaving(true); setError('')
    let committed = selectedSaved
    try {
      if (!selectedSaved) { await requestJson(`/api/${existing ? 'folio-existing-bindings' : 'folio-bindings'}/${resource}`, { method: 'POST', body: JSON.stringify({ folioRecordId: selected!.id, recordVersion: selected!.version, ...(existing ? { sourceRecordId: existing.sourceId, expectedSource: existing.fields, recordVersions: Object.fromEntries((catalog?.records ?? []).filter(row => row.id === selected!.id || selected!.kind === 'skus' && Array.isArray(selected!.fields['所属产品']) && selected!.fields['所属产品'].includes(row.id)).map(row => [row.id, row.version])) } : resource === 'warehouses' ? { settings: { customerId } } : {}) }) }); setSelectedSaved(true); committed = true }
      const next = await requestJson<BootstrapPayload>('/api/bootstrap')
      onSaved(next); onClose()
    } catch (cause) { setError(committed ? '资料已选用，但列表刷新失败，请重试刷新列表。' : requestErrorMessage(cause, '资料选用未完成，请核对后重试。')) }
    finally { setSaving(false) }
  }
  const createSearch = folioCreateSearch(resource)
  const startCreate = () => {
    const ticket = crypto.randomUUID()
    createSearch.set('formdeskTicket', ticket)
    createSearch.set('formdeskOrigin', window.location.origin)
    const url = folioWorkspaceHref(createSearch)
    const tab = window.open(url, '_blank')
    if (tab) { creation.current = { tab, origin: new URL(url).origin, ticket }; setReturnedId('') }
    else setError('无法打开 Folio，请允许弹出窗口后重试。')
  }
  const empty = Boolean(catalog && !options.length && !selectedSaved)
  const createLabel = guidedCreate ? '在 Folio 新建主体' : `在 Folio 新增${folioViewLabels[resource]}`
  return <Modal open title={`${existing ? '关联' : '添加'}${folioViewLabels[resource]}`} onClose={() => { if (!saving) onClose() }} hideCloseButton={saving} closeOnEscape={!saving}>
    {existing ? <p>当前资料：<strong>{existing.name}</strong></p> : null}
    {returnedId ? <p role="status">主体已保存，正在核对是否可关联。若未出现，请刷新资料。</p> : null}
    {error ? <ErrorState message={error} action={<Button disabled={saving} onClick={() => setRefresh(value => value + 1)}>重试加载</Button>} /> : null}
    {!catalog && !error ? <LoadingState message="正在加载 Folio 资料…" /> : null}
    {catalog && !options.length ? <EmptyState title={null} message="暂无可选用的资料。" /> : null}
    {catalog && options.length ? <SelectField showEmptyOption={false} label={`Folio ${folioViewLabels[resource]}`} ariaLabel={`Folio ${folioViewLabels[resource]}`} emptyLabel="请选择" value={selectedId} onChange={setSelectedId} options={options} disabled={saving} /> : null}
    {existing && selected && !selectedSaved ? <p>关联后使用 Folio 共同资料，原业务配置与历史记录保留。</p> : null}
    {resource === 'warehouses' && !existing ? <SelectField showEmptyOption={false} label="服务客户" emptyLabel="请选择" value={customerId} onChange={setCustomerId} disabled={saving} options={bootstrap.masterData.customers.map(customer => ({ value: customer.id, label: customer.name }))} /> : null}
    <ModalActions align="end">
      <Button disabled={saving} onClick={() => setRefresh(value => value + 1)}>刷新资料</Button>
      {guidedCreate ? <Button variant={empty ? 'primary' : 'secondary'} disabled={saving || selectedSaved} onClick={startCreate}>{createLabel}</Button> : <ButtonLink variant={empty ? 'primary' : 'secondary'} href={folioWorkspaceHref(createSearch)} target="_blank" rel="noopener noreferrer">{createLabel}</ButtonLink>}
      <Button onClick={onClose} disabled={saving}>取消</Button>
      {!empty ? <Button variant="primary" loading={saving} disabled={!selectedSaved && (!options.some(option => option.value === selectedId) || !existing && resource === 'warehouses' && !customerId)} onClick={() => void submit()}>{selectedSaved ? '刷新列表' : existing ? '确认关联' : '选用资料'}</Button> : null}
    </ModalActions>
  </Modal>
}
