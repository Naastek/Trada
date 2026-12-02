import { ScrollArea } from '@trada/ui/scrollArea'
import { useEffect, useMemo, useRef, useState } from 'react'
import { ChoiceSelectField } from '@trada/ui/choiceSelect'
import { Button, TextAction } from '@trada/ui/controls'
import { Field, FormGrid } from '@trada/ui/form'
import { TableActions } from '@trada/ui/layout'
import { ModalActions, useConfirmDialog } from '@trada/ui/surfaces'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import { formatDateTime } from '@trada/ui/format'
import { DataTable, type DataTableColumn } from '@trada/ui/table'
import { ApiError, folioApi, folioContactsCache, type Bootstrap, type ContactRevision, type ContactRolePhone, type FolioContact, type FolioRecord } from './api'

type Draft = Pick<FolioContact, 'entityId' | 'name' | 'phone' | 'status'> & { rolePhones: ContactRolePhone[] }
function contactDraft(entityId: string, contact: FolioContact | null): Draft {
  return { entityId, name: contact?.name ?? '', phone: contact?.phone ?? '', rolePhones: contact ? contact.rolePhones ?? [] : [{ role: '', phone: '' }], status: contact?.status ?? '正常' }
}
function phoneSummary(contact: FolioContact) {
  return [contact.phone, ...(contact.rolePhones ?? []).map(({ role, phone }) => `${role}：${phone}`)].filter(Boolean).join('、')
}

export function EntityContacts({ entity, initialContactId, actor, onDirtyChange, onBusyChange, onSaved }: { entity: FolioRecord; initialContactId: string; actor: Bootstrap['actor']; onDirtyChange: (dirty: boolean) => void; onBusyChange: (busy: boolean) => void; onSaved: () => void }) {
  const [contacts, setContacts] = useState<FolioContact[] | null>(() => {
    const cached = folioContactsCache.read()?.contacts
    return Array.isArray(cached) ? cached.filter((contact) => contact.entityId === entity.id) : null
  })
  const [selected, setSelected] = useState<FolioContact | null>(null)
  const canCreate = entity.availability === 'available' && entity.fields['资料状态'] === '正常' && actor.canEdit && (actor.permissionKeys?.includes('contacts.create') ?? true)
  const canEditExisting = actor.canEdit && (actor.permissionKeys?.includes('contacts.edit') ?? true)
  const canWrite = selected ? canEditExisting : canCreate
  const [draft, setDraft] = useState<Draft>(() => contactDraft(entity.id, null))
  const [open, setOpen] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [revisions, setRevisions] = useState<ContactRevision[] | null>(null)
  const [revisionsOpen, setRevisionsOpen] = useState(false)
  const [revisionsLoading, setRevisionsLoading] = useState(false)
  const [revisionError, setRevisionError] = useState('')
  const { confirm, confirmDialog } = useConfirmDialog()
  const consumedInitialContact = useRef(false)
  const revisionRequest = useRef(0)
  async function load() {
    setError('')
    try {
      const result = await folioApi.contacts(entity.id)
      const visible = result.contacts.filter((contact) => contact.entityId === entity.id)
      setContacts(visible)
      if (initialContactId && !consumedInitialContact.current) {
        consumedInitialContact.current = true
        const contact = visible.find((item) => item.id === initialContactId)
        if (contact) show(contact)
      }
    } catch (cause) { setError(cause instanceof ApiError ? cause.message : '联系人加载失败，请重试。') }
  }
  useEffect(() => { void load() }, []) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { onDirtyChange(dirty); return () => onDirtyChange(false) }, [dirty, onDirtyChange])
  useEffect(() => { onBusyChange(busy); return () => onBusyChange(false) }, [busy, onBusyChange])
  function show(contact: FolioContact | null) {
    revisionRequest.current++
    setSelected(contact); setDraft(contactDraft(entity.id, contact))
    setOpen(true); setDirty(false); setRevisions(null); setRevisionsOpen(false); setRevisionsLoading(false); setRevisionError(''); setError('')
  }
  async function close() {
    if (busy) return
    if (dirty && !(await confirm({ title: '放弃未保存修改', message: '当前修改尚未保存。', impact: ['放弃后，本次修改不会保留。'], confirmLabel: '放弃修改' }))) return
    setOpen(false); setDirty(false)
  }
  async function save() {
    if (busy || !canWrite) return
    let confirmDeactivate = false
    if (selected?.status === '正常' && draft.status === '归档') {
      if (!(await confirm({ title: '确认归档联系人', message: '归档后将不再供 Label 选择；已保存标签需重新选择联系人才能打印。', confirmLabel: '确认归档' }))) return
      confirmDeactivate = true
    }
    setBusy(true); setError('')
    try {
      const result = selected ? await folioApi.updateContact(selected.id, selected.version, draft, confirmDeactivate) : await folioApi.createContact(draft)
      setContacts((current) => [result.contact, ...(current ?? []).filter((item) => item.id !== result.contact.id)])
      if ('recovered' in result && result.recovered) { setSelected(result.contact); setError('上次新增已保存。当前填写内容已保留，请再次保存以更新联系人。'); return }
      setSelected(result.contact); setDraft(contactDraft(entity.id, result.contact)); setDirty(false); setOpen(false)
      onSaved()
    } catch (cause) { setError(cause instanceof ApiError ? cause.message : '联系人保存失败，请重试。') }
    finally { setBusy(false) }
  }
  async function loadRevisions() {
    if (!selected) return
    const request = ++revisionRequest.current
    setRevisionError('')
    setRevisionsLoading(true)
    try {
      const result = await folioApi.contactRevisions(selected.id)
      if (request === revisionRequest.current) setRevisions(result.revisions)
    } catch {
      if (request === revisionRequest.current) setRevisionError('版本记录加载失败，请重试。')
    } finally {
      if (request === revisionRequest.current) setRevisionsLoading(false)
    }
  }
  function changeRolePhone(index: number, field: keyof ContactRolePhone, value: string) {
    setDraft((current) => ({ ...current, rolePhones: current.rolePhones.map((row, i) => i === index ? { ...row, [field]: value } : row) }))
    setDirty(true)
  }
  const contactColumns = useMemo<DataTableColumn<FolioContact>[]>(() => [
    { key: 'name', title: '姓名', width: 'identity', render: (contact) => contact.name },
    { key: 'phone', title: '电话', width: 'wide-content', render: (contact) => phoneSummary(contact) },
    { key: 'status', title: '资料状态', width: 'status', render: (contact) => contact.status },
    ...(canEditExisting ? [{
      key: 'actions',
      title: '操作',
      width: 'actions' as const,
      render: (contact: FolioContact) => (
        <TableActions>
          <TextAction onClick={(event) => { event.stopPropagation(); show(contact) }}>编辑</TextAction>
        </TableActions>
      ),
    }] : []),
  ], [canEditExisting])

  return <section aria-label="联系人">
    <div className="folio-contacts__toolbar"><h3>联系人</h3>{canCreate && !open && contacts ? <Button onClick={() => show(null)}>新建联系人</Button> : null}</div>
    {error && !open ? <ErrorState message={error} action={<Button onClick={() => void load()}>重试</Button>} /> : null}
    {!contacts && !error ? <LoadingState message="正在加载联系人" /> : null}
    {contacts && !contacts.length && !open ? <EmptyState message="暂无联系人" /> : null}
    {!open && Boolean(contacts?.length) ? (
      <DataTable
        tableId="folio.entity_contacts"
        viewMode="compact"
        ariaLabel="联系人"
        columns={contactColumns}
        rowClassName={() => 'folio-table__row'}
        rowKey={(contact) => contact.id}
        rows={contacts ?? []}
        stickyFirstColumn
        tableClassName="folio-table folio-contacts__table"
        viewportClassName="folio-table-wrap"
        onRowClick={(contact) => show(contact)}
      />
    ) : null}
    {open ? <div>
      <h4>{selected ? selected.name : '新建联系人'}</h4>
      <FormGrid onSubmit={(event) => { event.preventDefault(); void save() }}>
        <Field disabled={!canWrite || busy} label="姓名" required value={draft.name} onChange={(name) => { setDraft((current) => ({ ...current, name })); setDirty(true) }} />
        {draft.phone || selected?.phone ? <Field disabled={!canWrite || busy} label="原联系电话" type="tel" value={draft.phone} onChange={(phone) => { setDraft((current) => ({ ...current, phone })); setDirty(true) }} /> : null}
        {draft.rolePhones.map(({ role, phone }, index) => <div key={index} className="folio-contact-role">
          <Field disabled={!canWrite || busy} label={`角色 ${index + 1}`} required maxLength={40} value={role} onChange={(value) => changeRolePhone(index, 'role', value)} />
          <Field disabled={!canWrite || busy} label={`角色电话 ${index + 1}`} required type="tel" value={phone} onChange={(value) => changeRolePhone(index, 'phone', value)} />
          {canWrite ? <Button variant="danger-subtle" disabled={busy} onClick={() => { setDraft((current) => ({ ...current, rolePhones: current.rolePhones.filter((_, i) => i !== index) })); setDirty(true) }} aria-label={`移除角色 ${index + 1}`}>移除</Button> : null}
        </div>)}
        {canWrite && draft.rolePhones.length < 10 ? <div><Button disabled={busy} onClick={() => { setDraft((current) => ({ ...current, rolePhones: [...current.rolePhones, { role: '', phone: '' }] })); setDirty(true) }}>添加角色电话</Button></div> : null}
        <ChoiceSelectField disabled={!canWrite || busy} label="资料状态" options={[{ value: '正常', label: '正常' }, { value: '归档', label: '归档' }]} selectedValues={[draft.status]} sortOptions={false} onSelectedValuesChange={(values) => { setDraft((current) => ({ ...current, status: values[0] === '归档' ? '归档' : '正常' })); setDirty(true) }} />
      </FormGrid>
      {error ? <ErrorState message={error} /> : null}
      {selected ? <section className="folio-history">
        <TextAction aria-expanded={revisionsOpen} onClick={() => {
          setRevisionsOpen(!revisionsOpen)
          if (!revisionsOpen && !revisions && !revisionsLoading) void loadRevisions()
        }}>资料版本</TextAction>
        {revisionsOpen ? <>
          {revisionsLoading ? <LoadingState message="正在加载联系人版本" /> : null}
          {revisionError ? <ErrorState message={revisionError} action={<Button onClick={() => void loadRevisions()}>重试</Button>} /> : null}
          {revisions?.length ? <ScrollArea viewportClassName="folio-contacts__revisions-viewport"><ul className="folio-contacts__revisions">{revisions.map((revision) => <li key={revision.contact.version}>版本 {revision.contact.version}，{revision.contact.name}，{phoneSummary(revision.contact)}，{revision.contact.status}，{revision.actorDisplayName ?? '未记录操作人'}，{formatDateTime(revision.recordedAt, { timeZone: 'Asia/Shanghai' })}</li>)}</ul></ScrollArea> : revisions ? <EmptyState message="暂无资料版本" /> : null}
        </> : null}
      </section> : null}
      <ModalActions align="end">{canWrite ? <Button loading={busy} loadingLabel="正在保存…" variant="primary" onClick={() => void save()}>保存联系人</Button> : null}<Button disabled={busy} onClick={() => void close()}>关闭</Button></ModalActions>
    </div> : null}
    {confirmDialog}
  </section>
}
