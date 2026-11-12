import { useEffect, useMemo, useState } from 'react'
import { Button, TextAction } from '@trada/ui/controls'
import { ChoiceSelectField } from '@trada/ui/choiceSelect'
import { DisplayField, Field, FileInput, SelectField } from '@trada/ui/form'
import { Modal, ModalActions, useConfirmDialog } from '@trada/ui/surfaces'
import { EmptyState, ErrorState, LoadingState, PermissionGate, SuccessState } from '@trada/ui/states'
import { requestErrorMessage, requestErrorStatus } from '../api/client'
import {
  loadFolioBootstrap,
  readFolioSource,
  updateFolioRecord,
  uploadFolioAttachment,
  type FolioAttachment,
  type FolioBootstrap,
  type FolioCatalog,
  type FolioCatalogField,
  type FolioRecord,
} from './folioSessionApi'

type Draft = Record<string, unknown>

const DECIMAL = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/
const ATTACHMENT_ACCEPT = 'application/pdf,image/jpeg,image/png,image/webp'

function initialDraft(record: FolioRecord): Draft {
  return structuredClone(record.fields)
}

function recordLabel(record: FolioRecord, catalog: FolioCatalog | undefined) {
  const name = catalog ? record.fields[catalog.nameField] : null
  const displayName = typeof name === 'string' && name.trim() ? name.trim() : '未命名资料'
  return record.code?.trim() ? `${record.code} ${displayName}` : displayName
}

function attachmentValues(value: unknown): FolioAttachment[] {
  return Array.isArray(value) ? value.filter((entry): entry is FolioAttachment => (
    Boolean(entry) && typeof entry === 'object' && typeof (entry as FolioAttachment).fileToken === 'string' && typeof (entry as FolioAttachment).name === 'string'
  )) : []
}

function selectedValues(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === 'string') : []
}

function normalizeFields(catalog: FolioCatalog, draft: Draft) {
  const errors: Record<string, string> = {}
  const fields = Object.fromEntries(catalog.fields.filter((field) => !field.derived).map((field) => {
    const value = draft[field.name]
    if (field.type === 'attachment' || field.type === 'link' || field.type === 'multiSelect') {
      const normalized = selectedValues(value)
      const attachments = attachmentValues(value)
      const result = field.type === 'attachment' ? attachments : normalized
      if (field.required && result.length === 0) errors[field.name] = `${field.name}为必填项。`
      return [field.name, result]
    }
    if (field.type === 'number') {
      const raw = String(value ?? '').trim()
      if (!raw) return [field.name, null]
      if (!DECIMAL.test(raw) || !Number.isFinite(Number(raw)) || Number(raw) < 0) {
        errors[field.name] = `${field.name}必须是非负数字。`
        return [field.name, null]
      }
      return [field.name, Number(raw)]
    }
    const normalized = typeof value === 'string' ? value.trim() : value
    if (field.required && !normalized) errors[field.name] = `${field.name}为必填项。`
    return [field.name, normalized || null]
  }))
  return { fields, errors }
}

function InlineError({ message }: { message?: string }) {
  return message ? <ErrorState className="folio-record-modal__field-error" message={message} /> : null
}

function FolioField({
  field,
  draft,
  bootstrap,
  disabled,
  error,
  onChange,
  onUpload,
}: {
  field: FolioCatalogField
  draft: Draft
  bootstrap: FolioBootstrap
  disabled: boolean
  error?: string
  onChange: (name: string, value: unknown) => void
  onUpload: (name: string, files: File[]) => void
}) {
  const value = draft[field.name]
  if (field.derived) return <DisplayField label={field.name} value={typeof value === 'string' ? value : '自动生成'} />
  if (field.type === 'select') {
    const options = (field.options ?? []).map((option) => ({ value: option, label: option }))
    return (
      <div>
        <SelectField showEmptyOption={false}
          ariaLabel={field.name}
          disabled={disabled}
          emptyLabel={field.name === '资料状态' ? '未填写' : field.required ? '请选择' : '不指定'}
          highlight={Boolean(error)}
          label={field.name}
          options={options}
          required={field.required}
          sortOptions={false}
          value={typeof value === 'string' ? value : ''}
          onChange={(next) => onChange(field.name, next)}
        />
        <InlineError message={error} />
      </div>
    )
  }
  if (field.type === 'multiSelect') {
    const options = (field.options ?? []).map((option) => ({ value: option, label: option }))
    return (
      <div>
        <ChoiceSelectField
          ariaLabel={field.name}
          allowMultiSelect
          disabled={disabled}
          invalid={Boolean(error)}
          label={field.name}
          options={options}
          required={field.required}
          selectedValues={selectedValues(value)}
          sortOptions={false}
          onSelectedValuesChange={(values) => onChange(field.name, values)}
        />
        <InlineError message={error} />
      </div>
    )
  }
  if (field.type === 'link') {
    const targetCatalog = bootstrap.catalogs.find((catalog) => catalog.key === field.target)
    const options = bootstrap.records
      .filter((record) => record.kind === field.target && record.availability !== 'archived')
      .map((record) => ({ value: record.id, label: recordLabel(record, targetCatalog) }))
    if (field.single) return (
      <div>
        <SelectField showEmptyOption={false} ariaLabel={field.name} label={field.name} disabled={disabled}
          emptyLabel={field.required ? '请选择' : '未关联'} required={field.required}
          options={options} sortOptions={false} highlight={Boolean(error)}
          value={selectedValues(value)[0] ?? ''} onChange={next => onChange(field.name, next ? [next] : [])} />
        <InlineError message={error} />
      </div>
    )
    return (
      <div>
        <ChoiceSelectField
          ariaLabel={field.name}
          allowMultiSelect={!field.single}
          disabled={disabled}
          invalid={Boolean(error)}
          label={field.name}
          options={options}
          required={field.required}
          selectedValues={selectedValues(value)}
          sortOptions={false}
          onSelectedValuesChange={(values) => onChange(field.name, field.single ? values.slice(0, 1) : values)}
        />
        <InlineError message={error} />
      </div>
    )
  }
  if (field.type === 'attachment') {
    const attachments = attachmentValues(value)
    return (
      <div>
        <FileInput
          accept={ATTACHMENT_ACCEPT}
          buttonLabel="选择、拖拽或粘贴文件"
          disabled={disabled}
          formats={['PDF', 'JPG', 'PNG', 'WEBP']}
          instruction="选择、拖拽或粘贴文件"
          label={field.name}
          multiple
          placeholder="尚未选择文件"
          onFilesSelect={(files) => onUpload(field.name, files)}
        />
        {attachments.length ? (
          <div aria-label={`${field.name}已上传文件`}>
            {attachments.map((attachment) => (
              <TextAction danger disabled={disabled} key={attachment.fileToken} onClick={() => onChange(field.name, attachments.filter((entry) => entry.fileToken !== attachment.fileToken))}>
                移除 {attachment.name}
              </TextAction>
            ))}
          </div>
        ) : null}
        <InlineError message={error} />
      </div>
    )
  }
  return (
    <div>
      <Field
        disabled={disabled}
        highlight={Boolean(error)}
        inputMode={field.type === 'number' ? 'decimal' : undefined}
        label={field.name}
        required={field.required}
        type={field.type === 'date' ? 'date' : 'text'}
        value={value === null || value === undefined ? '' : String(value)}
        onChange={(next) => onChange(field.name, next)}
      />
      <InlineError message={error} />
    </div>
  )
}

export function FolioRecordModal({
  table,
  sourceId,
  kind,
  open,
  sourceMapped,
  onClose,
  onSaved,
}: {
  table: string
  sourceId: string
  kind?: string
  open: boolean
  sourceMapped: boolean
  onClose: () => void
  onSaved?: () => void | Promise<void>
}) {
  const [bootstrap, setBootstrap] = useState<FolioBootstrap | null>(null)
  const [record, setRecord] = useState<FolioRecord | null>(null)
  const [draft, setDraft] = useState<Draft>({})
  const [loading, setLoading] = useState(false)
  const [saving, setSaving] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [error, setError] = useState('')
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [saveNotice, setSaveNotice] = useState('')
  const { confirm, confirmDialog } = useConfirmDialog()
  const dirty = Boolean(record && JSON.stringify(draft) !== JSON.stringify(record.fields))

  useEffect(() => {
    if (!open || !dirty) return
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = '' }
    window.addEventListener('beforeunload', warn)
    return () => window.removeEventListener('beforeunload', warn)
  }, [open, dirty])

  async function requestClose() {
    if (saving || uploading) return
    if (dirty && !(await confirm({
      title: '放弃未保存修改',
      message: '当前修改尚未保存。',
      impact: ['放弃后，本次修改不会保留。'],
      confirmLabel: '放弃修改',
      cancelLabel: '继续编辑',
    }))) return
    onClose()
  }

  useEffect(() => {
    if (!open) return
    setError('')
    setFieldErrors({})
    setSaveNotice('')
    setBootstrap(null)
    setRecord(null)
    if (!sourceMapped) return
    let active = true
    setLoading(true)
    void Promise.all([readFolioSource(table, sourceId, kind), loadFolioBootstrap()])
      .then(([source, nextBootstrap]) => {
        if (!active) return
        setRecord(source.record)
        setDraft(initialDraft(source.record))
        setBootstrap(nextBootstrap)
      })
      .catch((cause: unknown) => {
        if (!active) return
        const status = requestErrorStatus(cause)
        setError(status === 403 ? '共同资料需开通 Folio 权限。' : status === 404 ? '当前资料尚未映射到 Folio。' : requestErrorMessage(cause, 'Folio 资料暂不可用，请稍后重试。'))
      })
      .finally(() => { if (active) setLoading(false) })
    return () => { active = false }
  }, [kind, open, sourceId, sourceMapped, table])

  const catalog = useMemo(() => bootstrap?.catalogs.find((item) => item.key === record?.kind) ?? null, [bootstrap, record?.kind])
  const canEdit = Boolean(bootstrap?.actor.canEdit && !bootstrap.masterDataMode?.startsWith('read-model'))
  const disabled = saving || uploading || !canEdit

  function changeField(name: string, value: unknown) {
    setDraft((current) => ({ ...current, [name]: value }))
    setFieldErrors((current) => ({ ...current, [name]: '' }))
  }

  async function upload(name: string, files: File[]) {
    if (disabled) return
    setUploading(true)
    setError('')
    try {
      const additions = await Promise.all(files.map(uploadFolioAttachment))
      setDraft((current) => ({ ...current, [name]: [...attachmentValues(current[name]), ...additions] }))
    } catch (cause) {
      setError(requestErrorMessage(cause, '附件上传失败，请重试。'))
    } finally {
      setUploading(false)
    }
  }

  async function save() {
    if (!record || !catalog || disabled) return
    const normalized = normalizeFields(catalog, draft)
    setFieldErrors(normalized.errors)
    if (Object.keys(normalized.errors).length) return
    setSaving(true)
    setError('')
    setSaveNotice('')
    try {
      const result = await updateFolioRecord(record.kind, record.id, normalized.fields, record.version)
      setRecord(result.record)
      setDraft(initialDraft(result.record))
      try {
        await onSaved?.()
      } catch {
        setSaveNotice('资料已保存，FormDesk 刷新失败，请关闭后重新打开。')
        return
      }
      if (result.projection && (result.projection.status !== 'succeeded' || result.projection.conflicts > 0 || result.projection.errors > 0)) {
        setSaveNotice('资料已保存，FormDesk 同步未完成。')
      } else {
        setSaveNotice('资料已保存。')
      }
    } catch (cause) {
      setError(requestErrorStatus(cause) === 409 ? '资料已变化，请关闭后重新打开。' : requestErrorMessage(cause, '保存失败，请检查输入后重试。'))
    } finally {
      setSaving(false)
    }
  }

  function renderField(field: FolioCatalogField) {
    if (!bootstrap || !catalog || !record) return null
    return (
      <div key={field.name} className={[
        'folio-record-modal__field',
        field.name === catalog.nameField || ['登记地址', '详细地址'].includes(field.name) ? 'folio-record-modal__field--wide' : '',
        field.type === 'attachment' ? 'folio-record-modal__field--attachment' : '',
      ].filter(Boolean).join(' ')}>
        <FolioField
          bootstrap={bootstrap}
          disabled={disabled || Boolean(record.readonlyFields?.includes(field.name))}
          draft={draft}
          error={fieldErrors[field.name]}
          field={field}
          onChange={changeField}
          onUpload={(name, files) => void upload(name, files)}
        />
      </div>
    )
  }

  const title = catalog && record ? `Folio，${catalog.label}` : 'Folio 资料'
  return (
    <>
    <Modal className="folio-record-modal" open={open} title={title} onClose={() => void requestClose()}>
      {!sourceMapped ? <EmptyState message="完成资料同步后可在这里查看和编辑。" title="当前资料尚未映射到 Folio" /> : null}
      {loading ? <LoadingState message="正在加载 Folio 资料…" /> : null}
      {error ? <ErrorState message={error} /> : null}
      {saveNotice ? <SuccessState message={saveNotice} /> : null}
      {catalog && record && bootstrap ? (
        <>
          {record.code ? <div className="folio-record-modal__code"><DisplayField label="编号" value={record.code} /></div> : null}
          <div className="folio-record-modal__fields">
            {catalog.fields.filter(field => field.type !== 'attachment').map(renderField)}
            {catalog.fields.some(field => field.type === 'attachment') ? (
              <div className="folio-record-modal__attachments">
                {catalog.fields.filter(field => field.type === 'attachment').map(renderField)}
              </div>
            ) : null}
          </div>
          <PermissionGate allowed={canEdit} fallback={<EmptyState message="当前账号仅可查看资料。" title={null} />}>
            {record.readonlyFields?.length ? <EmptyState message="部分字段受已使用资料保护，不能修改。" title={null} /> : null}
          </PermissionGate>
        </>
      ) : null}
      <ModalActions align="end">
        <Button disabled={saving || uploading} onClick={() => void requestClose()}>关闭</Button>
        {catalog && record && canEdit ? <Button disabled={disabled} variant="primary" onClick={() => void save()}>{saving ? '正在保存…' : '保存'}</Button> : null}
      </ModalActions>
    </Modal>
    {confirmDialog}
    </>
  )
}
