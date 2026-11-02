import { useEffect, useMemo, useState } from 'react'
import { Button, ButtonLink } from '@trada/ui/controls'
import { SelectField } from '@trada/ui/form'
import { Modal, ModalActions } from '@trada/ui/surfaces'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import type { BootstrapPayload } from '../../shared/types'
import { requestErrorMessage, requestJson } from '../api/client'
import { observeFolioCatalog } from './observeFolioCatalog'
import { directFolioId, directFolioProductOptions } from './folioSelectionOptions'
import { folioCreateKind, folioFieldText, folioViewLabels, folioWorkspaceHref, type FolioCatalogPayload, type FolioViewResource } from './folioCatalog'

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
  useEffect(() => selectedSaved ? undefined : observeFolioCatalog(resource, value => { setCatalog(value); setError('') }, cause => { setCatalog(null); setError(requestErrorMessage(cause, '资料加载失败，请重试。')) }), [resource, refresh, selectedSaved])
  const options = useMemo(() => {
    if (!catalog) return []
    const selfPending = new Set(catalog.pendingBindings?.filter(row => row.sourceRecordId === existing?.sourceId).map(row => row.folioRecordId) ?? [])
    const selectableCatalog = { ...catalog, boundRecordIds: catalog.boundRecordIds.filter(id => !selfPending.has(id)) }
    if (resource === 'products') return directFolioProductOptions(selectableCatalog).map(option => ({ ...option, value: directFolioId('products', option.value)! }))
    return catalog.records.filter(record => record.kind === folioCreateKind[resource] && record.availability === 'available' && record.fields['资料状态'] !== '停用' && !selectableCatalog.boundRecordIds.includes(record.id)
      && (resource !== 'customers' || Array.isArray(record.fields['往来角色']) && record.fields['往来角色'].includes('客户'))
      && (!['serviceCompanies', 'upstreamCompanies'].includes(resource) || Array.isArray(record.fields['主体用途']) && record.fields['主体用途'].includes(resource === 'serviceCompanies' ? '我方主体' : '往来主体')))
      .map(record => ({ value: record.id, label: `${record.code || '待补号'}，${folioFieldText(record, resource === 'customers' ? '集团名称' : resource === 'warehouses' ? '仓库名称' : '全名')}` }))
  }, [catalog, resource, existing?.sourceId])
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
  const createSearch = new URLSearchParams({ view: folioCreateKind[resource], action: 'create', ...(resource === 'customers' ? { role: '客户' } : resource === 'serviceCompanies' ? { usage: '我方主体' } : resource === 'upstreamCompanies' ? { usage: '往来主体' } : {}) })
  return <Modal open title={`${existing ? '关联已有' : '添加'}${folioViewLabels[resource]}`} onClose={() => { if (!saving) onClose() }} hideCloseButton={saving} closeOnEscape={!saving}>
    {existing ? <p>当前资料：{existing.name}。确认后公共字段采用所选 Folio 档案，原业务编号、业务配置及历史记录保留。</p> : null}
    {error ? <ErrorState message={error} action={<Button disabled={saving} onClick={() => setRefresh(value => value + 1)}>重试加载</Button>} /> : null}
    {!catalog && !error ? <LoadingState message="正在加载 Folio 资料…" /> : null}
    {catalog && !options.length ? <EmptyState message="暂无可选用的资料，可在 Folio 新增后返回刷新。" /> : null}
    {catalog && options.length ? <SelectField label={`Folio ${folioViewLabels[resource]}`} ariaLabel={`Folio ${folioViewLabels[resource]}`} emptyLabel="请选择" value={selectedId} onChange={setSelectedId} options={options} disabled={saving} /> : null}
    {resource === 'warehouses' && !existing ? <SelectField label="服务客户" emptyLabel="请选择" value={customerId} onChange={setCustomerId} disabled={saving} options={bootstrap.masterData.customers.map(customer => ({ value: customer.id, label: customer.name }))} /> : null}
    <ModalActions align="end">
      <Button disabled={saving} onClick={() => setRefresh(value => value + 1)}>刷新资料</Button>
      <ButtonLink href={folioWorkspaceHref(createSearch)} target="_blank" rel="noopener noreferrer">在 Folio 新增{folioViewLabels[resource]}</ButtonLink>
      <Button onClick={onClose} disabled={saving}>取消</Button>
      <Button variant="primary" loading={saving} disabled={!selectedSaved && (!options.some(option => option.value === selectedId) || !existing && resource === 'warehouses' && !customerId)} onClick={() => void submit()}>{selectedSaved ? '刷新列表' : existing ? '确认关联' : '选用资料'}</Button>
    </ModalActions>
  </Modal>
}
