import { useMemo, useState } from 'react'
import { Button } from '@trada/ui/controls'
import { SelectField } from '@trada/ui/form'
import { EmptyState } from '@trada/ui/states'
import { Modal, ModalActions } from '@trada/ui/surfaces'
import type { ToastTone } from '@trada/ui/toast'
import type { CustomerRecord } from '../../shared/types'
import { requestErrorMessage, requestJson } from '../api/client'
import { folioPurposeMatches, folioFieldText, type FolioCatalogPayload } from './folioCatalog'

export function FolioExistingCustomerBinding({
  customer,
  catalog,
  disabled = false,
  onBound,
  onToast,
}: {
  customer: CustomerRecord
  catalog: FolioCatalogPayload
  disabled?: boolean
  onBound: () => void | Promise<void>
  onToast: (text: string, tone?: ToastTone) => void
}) {
  const [open, setOpen] = useState(false)
  const [selectedId, setSelectedId] = useState('')
  const [saving, setSaving] = useState(false)
  const candidates = useMemo(() => {
    const boundIds = new Set(catalog.boundRecordIds)
    const pendingIds = new Set(catalog.pendingBindings
      ?.filter((binding) => binding.sourceRecordId === customer.id)
      .map((binding) => binding.folioRecordId) ?? [])
    const pendingForOtherCustomers = new Set(catalog.pendingBindings
      ?.filter((binding) => binding.sourceRecordId !== customer.id)
      .map((binding) => binding.folioRecordId) ?? [])
    return catalog.records.filter((record) => (
      record.kind === 'entities' &&
      record.availability === 'available' &&
      !['停用', '归档'].includes(String(record.fields['资料状态'])) &&
      folioPurposeMatches('customers', record) &&
      !boundIds.has(record.id) &&
      !pendingForOtherCustomers.has(record.id) &&
      (pendingIds.size === 0 || pendingIds.has(record.id))
    )).map((record) => ({
      value: record.id,
      label: `${record.code?.trim() || '待编号'}，${folioFieldText(record, '全名') || folioFieldText(record, '简称') || '未命名客户'}`,
    }))
  }, [catalog.boundRecordIds, catalog.pendingBindings, catalog.records, customer.id])

  function close() {
    if (!saving) {
      setOpen(false)
      setSelectedId('')
    }
  }

  async function bind() {
    const selected = catalog.records.find((record) => record.id === selectedId)
    if (!selected || saving) return
    setSaving(true)
    try {
      await requestJson('/api/folio-bindings/customers', {
        method: 'POST',
        body: JSON.stringify({
          sourceRecordId: customer.id,
          folioRecordId: selected.id,
          recordVersion: selected.version,
        }),
      })
      await onBound()
      setOpen(false)
      setSelectedId('')
      onToast('客户共同资料已关联。', 'success')
    } catch (error) {
      onToast(requestErrorMessage(error, '客户资料关联失败，请核对后重试。'), 'error')
    } finally {
      setSaving(false)
    }
  }

  return (
    <>
      <Button disabled={disabled} onClick={() => setOpen(true)}>关联 Folio</Button>
      <Modal open={open} title="关联已有 Folio 往来主体" onClose={close}>
        <p>FormDesk 往来主体：{customer.name}</p>
        <p className="muted">请选择已经核对的 Folio 往来主体。系统只按所选资料的稳定 ID 关联，不会根据名称自动匹配，也不会新建资料。</p>
        <p className="muted">关联后，主体名称和简称采用 Folio 当前值；默认抬头与客户权限保持不变。</p>
        {candidates.length ? (
          <SelectField showEmptyOption={false}
            ariaLabel="Folio 往来主体"
            disabled={saving}
            emptyLabel="请选择"
            label="Folio 往来主体"
            options={candidates}
            sortOptions={false}
            value={selectedId}
            onChange={setSelectedId}
          />
        ) : <EmptyState title={null} message="暂无可关联的 Folio 往来主体。" />}
        <ModalActions align="end">
          <Button disabled={saving} onClick={close}>取消</Button>
          <Button disabled={saving || !selectedId} variant="primary" onClick={() => void bind()} loading={saving}>{'确认关联'}</Button>
        </ModalActions>
      </Modal>
    </>
  )
}
