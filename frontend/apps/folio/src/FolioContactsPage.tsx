import { ScrollArea } from '@trada/ui/scrollArea'
import { type KeyboardEvent, useEffect, useMemo, useState } from 'react'
import { ChoiceSelectField } from '@trada/ui/choiceSelect'
import { Button, TextAction } from '@trada/ui/controls'
import { Field, FormGrid, SearchField, SelectField } from '@trada/ui/form'
import { TableActions } from '@trada/ui/layout'
import { Modal, ModalActions, Page, useConfirmDialog } from '@trada/ui/surfaces'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import { ApiError, folioApi, type Bootstrap, type ContactRevision, type FolioContact } from './api'

type Draft = Pick<FolioContact, 'entityId' | 'name' | 'phone' | 'status'>
const emptyDraft: Draft = { entityId: '', name: '', phone: '', status: '使用中' }
const nameOf = (record: Bootstrap['records'][number]) => String(record.fields['全名'] ?? '未命名主体')

export function FolioContactsPage({ boot, onDirtyChange, onSaved }: { boot: Bootstrap; onDirtyChange: (dirty: boolean) => void; onSaved: () => void }) {
  const [contacts, setContacts] = useState<FolioContact[] | null>(null)
  const [selected, setSelected] = useState<FolioContact | null>(null)
  const canCreate = boot.actor.canEdit && (boot.actor.permissionKeys?.includes('contacts.create') ?? true)
  const canEditExisting = boot.actor.canEdit && (boot.actor.permissionKeys?.includes('contacts.edit') ?? true)
  const canWrite = boot.actor.canEdit && (boot.actor.permissionKeys?.includes(selected ? 'contacts.edit' : 'contacts.create') ?? true)
  const [draft, setDraft] = useState<Draft>(emptyDraft)
  const [open, setOpen] = useState(false)
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [query, setQuery] = useState('')
  const [revisions, setRevisions] = useState<ContactRevision[] | null>(null)
  const [revisionError, setRevisionError] = useState('')
  const { confirm, confirmDialog } = useConfirmDialog()
  const entities = useMemo(() => boot.records.filter((record) => record.kind === 'entities' && record.availability === 'available' && record.fields['资料状态'] === '使用中'), [boot.records])
  const entityName = (id: string) => { const entity = boot.records.find((record) => record.kind === 'entities' && record.id === id); return entity ? nameOf(entity) : '所属主体已失效' }
  const visible = (contacts ?? []).filter((contact) => [contact.name, contact.phone, entityName(contact.entityId)].some((value) => value.toLocaleLowerCase('zh-CN').includes(query.trim().toLocaleLowerCase('zh-CN'))))

  async function load() {
    setError('')
    try {
      const result = await folioApi.contacts()
      setContacts(result.contacts)
      const id = new URLSearchParams(window.location.search).get('record')
      if (id) {
        const contact = result.contacts.find((item) => item.id === id)
        if (contact) show(contact)
        else updateRecordLocation(null)
      }
    } catch (cause) { setError(cause instanceof ApiError ? cause.message : '联系人加载失败，请重试。') }
  }
  useEffect(() => { void load() }, []) // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { onDirtyChange(dirty); return () => onDirtyChange(false) }, [dirty, onDirtyChange])
  useEffect(() => {
    if (!contacts) return
    const restore = async () => {
      const params = new URLSearchParams(window.location.search)
      if (params.get('view') !== 'contacts') return
      const id = params.get('record')
      if (id === selected?.id && Boolean(id) === open) return
      if (dirty && open && !(await confirm({ title: '放弃未保存修改', message: '当前修改尚未保存。', impact: ['放弃后，本次修改不会保留。'], confirmLabel: '放弃修改' }))) { updateRecordLocation(selected?.id ?? null); return }
      const contact = contacts.find((item) => item.id === id) ?? null
      setSelected(contact)
      setDraft(contact ? { entityId: contact.entityId, name: contact.name, phone: contact.phone, status: contact.status } : emptyDraft)
      setOpen(Boolean(contact)); setDirty(false); setRevisions(null); setRevisionError('')
      if (id && !contact) updateRecordLocation(null)
    }
    window.addEventListener('popstate', restore)
    return () => window.removeEventListener('popstate', restore)
  }, [contacts, selected?.id, open, dirty, confirm])
  function updateRecordLocation(id: string | null) {
    const params = new URLSearchParams(window.location.search)
    params.set('view', 'contacts')
    if (id) params.set('record', id); else params.delete('record')
    window.history.replaceState(window.history.state, '', `${window.location.pathname}?${params}${window.location.hash}`)
  }
  function show(contact: FolioContact | null) {
    setSelected(contact); setDraft(contact ? { entityId: contact.entityId, name: contact.name, phone: contact.phone, status: contact.status } : emptyDraft)
    setOpen(true); setDirty(false); setRevisions(null); setRevisionError(''); updateRecordLocation(contact?.id ?? null)
  }
  async function close() {
    if (busy) return
    if (dirty && !(await confirm({ title: '放弃未保存修改', message: '当前修改尚未保存。', impact: ['放弃后，本次修改不会保留。'], confirmLabel: '放弃修改' }))) return
    setOpen(false); setDirty(false); updateRecordLocation(null)
  }
  async function save() {
    if (busy || !canWrite) return
    let confirmDeactivate = false
    if (selected?.status === '使用中' && draft.status === '停用') {
      if (!(await confirm({ title: '确认停用联系人', message: '停用后将不再供 Label 选择；已保存标签需重新选择联系人才能打印。', confirmLabel: '确认停用' }))) return
      confirmDeactivate = true
    }
    setBusy(true); setError('')
    try {
      const result = selected ? await folioApi.updateContact(selected.id, selected.version, draft, confirmDeactivate) : await folioApi.createContact(draft)
      setContacts((current) => [result.contact, ...(current ?? []).filter((item) => item.id !== result.contact.id)])
      if ('recovered' in result && result.recovered) { setSelected(result.contact); setError('上次新增已保存。当前填写内容已保留，请再次保存以更新联系人。'); return }
      setSelected(result.contact); setDraft({ entityId: result.contact.entityId, name: result.contact.name, phone: result.contact.phone, status: result.contact.status }); setDirty(false); setOpen(false); updateRecordLocation(null)
      onSaved()
    } catch (cause) { setError(cause instanceof ApiError ? cause.message : '联系人保存失败，请重试。') }
    finally { setBusy(false) }
  }
  async function loadRevisions() {
    if (!selected) return
    setRevisionError('')
    try { setRevisions((await folioApi.contactRevisions(selected.id)).revisions) }
    catch { setRevisionError('版本记录加载失败，请重试。') }
  }
  const entityOptions = entities.map((record) => ({ value: record.id, label: nameOf(record) }))
  if (selected && !entityOptions.some((option) => option.value === selected.entityId)) entityOptions.push({ value: selected.entityId, label: '所属主体已失效' })
  function activateRow(event: KeyboardEvent<HTMLTableRowElement>, contact: FolioContact) {
    if (event.key !== 'Enter' && event.key !== ' ') return
    event.preventDefault()
    show(contact)
  }

  return <Page title="联系人">
    <div className="folio-contacts__toolbar"><SearchField ariaLabel="搜索联系人" placeholder="搜索姓名、电话或主体" size="compact" value={query} onValueChange={setQuery} />{canCreate ? <Button variant="primary" onClick={() => show(null)}>新建联系人</Button> : null}</div>
    {error && !open ? <ErrorState message={error} action={<Button onClick={() => void load()}>重试</Button>} /> : null}
    {!contacts && !error ? <LoadingState message="正在加载联系人" /> : null}
    {contacts && !visible.length ? <EmptyState message={query ? '没有匹配的联系人' : '暂无联系人'} /> : null}
    {visible.length ? <ScrollArea className="trada-table-scroll-area" viewportClassName="table-viewport folio-table-wrap" ><table className="folio-table folio-contacts__table"><thead><tr><th scope="col">姓名</th><th scope="col">联系电话</th><th scope="col">所属主体</th><th scope="col">资料状态</th>{canEditExisting ? <th scope="col">操作</th> : null}</tr></thead><tbody>{visible.map((contact) => <tr className="folio-table__row" key={contact.id} tabIndex={0} onClick={() => show(contact)} onKeyDown={(event) => activateRow(event, contact)}><td>{contact.name}</td><td>{contact.phone}</td><td>{entityName(contact.entityId)}</td><td>{contact.status}</td>{canEditExisting ? <td><TableActions><TextAction onClick={(event) => { event.stopPropagation(); show(contact) }}>编辑</TextAction></TableActions></td> : null}</tr>)}</tbody></table></ScrollArea> : null}
    <Modal open={open} title={selected ? '联系人' : '新建联系人'} onClose={() => void close()}>
      <FormGrid onSubmit={(event) => { event.preventDefault(); void save() }}>
        <SelectField disabled={!canWrite || busy} label="所属主体" options={entityOptions} required sortOptions={false} value={draft.entityId} onChange={(entityId) => { setDraft((current) => ({ ...current, entityId })); setDirty(true) }} />
        <Field disabled={!canWrite || busy} label="姓名" required value={draft.name} onChange={(name) => { setDraft((current) => ({ ...current, name })); setDirty(true) }} />
        <Field disabled={!canWrite || busy} label="联系电话" required type="tel" value={draft.phone} onChange={(phone) => { setDraft((current) => ({ ...current, phone })); setDirty(true) }} />
        <ChoiceSelectField disabled={!canWrite || busy} label="资料状态" options={[{ value: '使用中', label: '使用中' }, { value: '停用', label: '停用' }]} selectedValues={[draft.status]} sortOptions={false} onSelectedValuesChange={(values) => { setDraft((current) => ({ ...current, status: values[0] === '停用' ? '停用' : '使用中' })); setDirty(true) }} />
      </FormGrid>
      {error ? <ErrorState message={error} /> : null}
      {selected ? <section className="folio-history"><TextAction onClick={() => void loadRevisions()}>{revisions ? '刷新资料版本' : '资料版本'}</TextAction>{revisionError ? <ErrorState message={revisionError} /> : null}{revisions ? <ScrollArea viewportClassName="folio-contacts__revisions-viewport"><ul className="folio-contacts__revisions">{revisions.map((revision) => <li key={revision.contact.version}>版本 {revision.contact.version}，{revision.contact.name}，{revision.contact.phone}，{entityName(revision.contact.entityId)}（当前名称），{revision.contact.status}，{revision.actorDisplayName ?? '未记录操作人'}，{new Date(revision.recordedAt).toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai', hour12: false })}</li>)}</ul></ScrollArea> : null}</section> : null}
      <ModalActions align="end">{canWrite ? <Button loading={busy} loadingLabel="正在保存…" variant="primary" onClick={() => void save()}>保存资料</Button> : null}<Button disabled={busy} onClick={() => void close()}>关闭</Button></ModalActions>
    </Modal>
    {confirmDialog}
  </Page>
}
