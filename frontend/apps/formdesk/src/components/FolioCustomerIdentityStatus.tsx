import { useState } from 'react'
import { Button, ButtonLink, TextAction, TextActionLink } from '@trada/ui/controls'
import { Modal, ModalActions } from '@trada/ui/surfaces'
import type { CustomerRecord } from '../../shared/types'
import { folioRecordForLocalId, folioFieldText, folioPurposeMatches, folioWorkspaceHref, type FolioCatalogPayload, type FolioCatalogRecord } from './folioCatalog'

export function FolioCustomerIdentityStatus({ record, disabled = false }: { record: FolioCatalogRecord | undefined; disabled?: boolean }) {
  const [open, setOpen] = useState(false)
  if (!record) return null
  if (record.kind === 'entities') {
    if (folioPurposeMatches('customers', record)) return null
    return <>
      <span>主体用途或客户标签待核对</span>
      {!disabled ? <TextActionLink href={folioWorkspaceHref(new URLSearchParams({ view: 'entities', record: record.id }))} target="_blank" rel="noopener noreferrer">在 Folio 核对</TextActionLink> : null}
    </>
  }
  if (record.kind !== 'groups') return null
  return <>
    {!disabled ? <TextAction onClick={() => setOpen(true)}>核对主体</TextAction> : null}
    {open ? <Modal open title="核对往来主体" onClose={() => setOpen(false)}>
      <p>当前关联：{record.code || '待补号'}，{folioFieldText(record, '集团名称')}。</p>
      <p>当前关联为集团，具体制单主体尚待核对。旧单据和仓库关联保持原样。</p>
      <ModalActions align="end">
        <ButtonLink href={folioWorkspaceHref(new URLSearchParams({ view: 'entities' }))} target="_blank" rel="noopener noreferrer">查看往来主体</ButtonLink>
        <Button onClick={() => setOpen(false)}>关闭</Button>
      </ModalActions>
    </Modal> : null}
  </>
}

export function FolioLegacyCustomerReview({ customers, catalog, disabled }: { customers: CustomerRecord[]; catalog: FolioCatalogPayload | null; disabled?: boolean }) {
  const records = customers.flatMap(customer => {
    const record = folioRecordForLocalId(catalog, customer.id, 'entities')
    return record?.kind === 'groups' ? [{ customer, record }] : []
  })
  if (!records.length) return null
  return <section className="panel" aria-label="旧集团关联待核对">
    <div className="panel-heading"><h2>旧集团关联待核对</h2></div>
    {records.map(({ customer, record }) => <div className="data-table__actions" key={customer.id}>
      <span>{record.code || '待补号'}</span>
      <span>{folioFieldText(record, '集团名称') || customer.name}</span>
      <FolioCustomerIdentityStatus record={record} disabled={disabled} />
    </div>)}
  </section>
}
