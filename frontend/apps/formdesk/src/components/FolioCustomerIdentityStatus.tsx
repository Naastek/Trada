import { FolioCustomerReviewDialog } from './FolioCustomerReviewDialog'
import { useState } from 'react'
import { Button, ButtonLink, TextAction } from '@trada/ui/controls'
import { Modal, ModalActions } from '@trada/ui/surfaces'
import type { CustomerRecord } from '../../shared/types'
import { folioRecordForLocalId, folioFieldText, folioWorkspaceHref, type FolioCatalogPayload, type FolioCatalogRecord } from './folioCatalog'

export function FolioCustomerIdentityStatus({ record, disabled = false, customer, catalog, onReviewed }: { record: FolioCatalogRecord | undefined; disabled?: boolean; customer?: CustomerRecord; catalog?: FolioCatalogPayload; onReviewed?: (record: CustomerRecord) => void }) {
  const [open, setOpen] = useState(false)
  if (!record) return null
  if (record.kind !== 'groups') return null
  return <>
    {!disabled ? <TextAction onClick={() => setOpen(true)}>核对主体</TextAction> : null}
    {open && customer && catalog && onReviewed ? <FolioCustomerReviewDialog group={record} customer={customer} catalog={catalog} onReviewed={onReviewed} onClose={() => setOpen(false)} /> : open ? <Modal open title="核对往来主体" onClose={() => setOpen(false)}>
      <p>当前关联：{record.code || '待补号'}，{folioFieldText(record, '集团名称')}。</p>
      <p>请由管理员根据合同或开票资料，选择具体公司并确认关联。</p>
      <ModalActions align="end">
        <ButtonLink href={folioWorkspaceHref(new URLSearchParams({ view: 'entities' }))} target="_blank" rel="noopener noreferrer">查看往来主体</ButtonLink>
        <Button onClick={() => setOpen(false)}>关闭</Button>
      </ModalActions>
    </Modal> : null}
  </>
}

export function FolioLegacyCustomerReview({ customers, catalog, disabled, onReviewed }: { customers: CustomerRecord[]; catalog: FolioCatalogPayload | null; disabled?: boolean; onReviewed?: (record: CustomerRecord) => void }) {
  const records = customers.flatMap(customer => {
    const record = folioRecordForLocalId(catalog, customer.id, 'entities')
    return record?.kind === 'groups' ? [{ customer, record }] : []
  })
  if (!records.length) return null
  return <section className="panel" aria-label="历史关联"><details>
    <summary>历史关联（{records.length}）</summary>
    <div className="panel-heading"><h2>历史集团客户</h2></div>
    <p>以下是旧版按集团记录的客户，仅用于历史引用。新制单请选择具体公司；公司的所属集团在主体资料中显示，无需将集团改成公司。</p>
    {records.map(({ customer, record }) => <div className="data-table__actions" key={customer.id}>
      <span>{record.code || '待补号'}</span>
      <span>{folioFieldText(record, '集团名称') || customer.name}</span>
      {catalog?.pendingBindings?.some(binding => binding.sourceRecordId === customer.id && binding.legacyGroupId === record.id) ? <FolioCustomerIdentityStatus record={record} customer={customer} catalog={catalog} onReviewed={onReviewed} disabled={disabled} /> : null}
    </div>)}
  </details></section>
}
