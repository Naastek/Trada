import { useState } from 'react'
import { Button, ButtonLink } from '@trada/ui/controls'
import { CheckboxField, DisplayField, SelectField } from '@trada/ui/form'
import { ErrorState, EmptyState } from '@trada/ui/states'
import { Modal, ModalActions } from '@trada/ui/surfaces'
import type { CustomerRecord } from '../../shared/types'
import { requestErrorMessage, requestJson } from '../api/client'
import { folioFieldText, folioPurposeMatches, folioWorkspaceHref, type FolioCatalogPayload, type FolioCatalogRecord } from './folioCatalog'

export function FolioCustomerReviewDialog({ group, customer, catalog, onClose, onReviewed }: {
  group: FolioCatalogRecord; customer: CustomerRecord; catalog: FolioCatalogPayload
  onClose: () => void; onReviewed: (record: CustomerRecord) => void
}) {
  const [selectedId, setSelectedId] = useState('')
  const [confirmationKey, setConfirmationKey] = useState('')
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState('')
  const pending = catalog.pendingBindings?.find(item => item.sourceRecordId === customer.id && item.legacyGroupId === group.id)
  const targetId = pending?.folioRecordId || selectedId
  const candidates = catalog.records.filter(item => item.kind === 'entities' && item.availability === 'available' && !['停用', '归档'].includes(String(item.fields['资料状态'])) && folioPurposeMatches('customers', item) &&
    (!catalog.boundRecordIds.includes(item.id) || pending?.folioRecordId === item.id) &&
    !catalog.pendingBindings?.some(binding => binding.folioRecordId === item.id && binding.sourceRecordId !== customer.id) &&
    (!pending || item.id === pending.folioRecordId))
  const selected = candidates.find(item => item.id === targetId)
  const currentKey = selected ? JSON.stringify([customer.id, customer.name, customer.shortName, group.id, selected.id, selected.version]) : ''
  const confirmed = Boolean(currentKey && confirmationKey === currentKey)
  async function save() {
    if (!selected || !confirmed || saving) return
    setSaving(true); setError('')
    try {
      const result = await requestJson<{ record: CustomerRecord }>('/api/folio-customer-reviews', { method: 'POST', body: JSON.stringify({ sourceRecordId: customer.id, legacyGroupId: group.id, folioRecordId: selected.id, recordVersion: selected.version, expectedSource: { name: customer.name, shortName: customer.shortName ?? '' }, confirmed: true }) })
      onReviewed(result.record)
      onClose()
    } catch (cause) { setError(requestErrorMessage(cause, '无法确认保存结果，请保留当前选择并重试。')) }
    finally { setSaving(false) }
  }
  return <Modal open title="核对往来主体" onClose={() => { if (!saving) onClose() }}>
    <DisplayField label="当前集团" value={`${group.code || '待补号'}，${folioFieldText(group, '集团名称')}`} />
    <p>请根据合同或开票资料，确认这条客户记录对应的具体公司。</p>
    {error ? <ErrorState message={error} /> : null}
    {pending ? <p role="status">上次核对尚未完成，请继续确认所选公司。</p> : null}
    {candidates.length ? <SelectField showEmptyOption={false} label="对应公司" ariaLabel="对应公司" emptyLabel="请选择公司主体" value={targetId} disabled={saving || Boolean(pending)} options={candidates.map(item => ({ value: item.id, label: `${folioFieldText(item, '全名')}（${item.code || '待补号'}）` }))} onChange={value => { setSelectedId(value); setConfirmationKey('') }} /> : <EmptyState title={null} message="暂无可选公司。请先在 Folio 补充往来主体，并设置客户标签。" />}
    {selected ? <DisplayField label="税号" value={folioFieldText(selected, '税号') || '未填写，请按公司全名核对'} /> : null}
    <p>确认后仅后续制单使用所选公司；旧单据、仓库关系和客户权限保留。</p>
    {confirmationKey && !confirmed ? <p role="status">资料已更新，请重新核对公司信息并确认。</p> : null}
    <CheckboxField label="已核对合同或开票资料，这条客户记录对应所选公司" checked={confirmed} disabled={saving || !selected} onCheckedChange={checked => setConfirmationKey(checked ? currentKey : '')} />
    <p className="muted">若这条客户记录混用了多家公司，请暂不确认。</p>
    <ModalActions align="end">
      <ButtonLink href={folioWorkspaceHref(new URLSearchParams({ view: 'entities' }))} target="_blank" rel="noopener noreferrer">查看往来主体</ButtonLink>
      <Button disabled={saving} onClick={onClose}>关闭</Button>
      <Button variant="primary" disabled={!confirmed || !selected || saving} loading={saving} onClick={() => void save()}>确认关联</Button>
    </ModalActions>
  </Modal>
}
