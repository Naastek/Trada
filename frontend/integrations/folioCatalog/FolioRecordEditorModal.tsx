import { useCallback, useEffect, useId, useMemo, useState } from 'react'
import { Tab, TabList, TabPanel, Tabs } from 'react-aria-components'
import { Save } from 'lucide-react'
import { isReadOnlyPreviewActive } from '@trada/shared/browserTransport'
import { ChoiceSelectField } from '@trada/ui/choiceSelect'
import { Button, TextAction } from '@trada/ui/controls'
import { formatDateTime } from '@trada/ui/format'
import { DisplayField, Field, FileInput, FormGrid, SelectField } from '@trada/ui/form'
import { Stack } from '@trada/ui/layout'
import { ErrorState, LoadingState } from '@trada/ui/states'
import { Modal, ModalActions, useConfirmDialog } from '@trada/ui/surfaces'
import { createToastDispatcher } from '@trada/ui/toast'
import {
  ApiError,
  folioApi,
  folioBootstrapCache,
  type Attachment,
  type Bootstrap,
  type Catalog,
  type CatalogField,
  type FolioRecord,
} from './api'
import { clearFolioCatalogWorkspaceCache } from './FolioCatalogWorkspace'
import { EntityContacts } from './EntityContacts'
import { CatalogEditorFields } from './EntityEditorFields'
import {
  FOLIO_ROLE_FIELD,
  FOLIO_SUPPLIER_SUBTYPE_FIELD,
  applyEntityRoleLinkage,
  entityFieldDescription,
  isEntityRoleRequired,
  shouldClearEntityRoleError,
  validateEntityUsageAndRoles,
} from './entityRoleRules'
import { EntityStampsPanel, isOwnEntityRecord } from './EntityStampsPanel'
import { FolioGroupComboBox } from './FolioGroupComboBox'
import { FolioHistory } from './FolioHistory'
import { SupplierSubtypeCreateModal } from './SupplierSubtypeCreateModal'
import { canonicalFolioStatus, folioRecordStatus } from './folioTable'
import type { FolioCatalogKey } from './FolioCatalogWorkspace'
import './styles.css'

export interface FolioRecordEditorModalProps {
  open: boolean
  catalogKey: FolioCatalogKey
  /** Pass recordId to edit/view an existing Folio record; omit to create a new record. */
  recordId?: string | null
  /** Optional initial field values when creating a new record (e.g. `{ 角色: ['客户'] }`). */
  initialFields?: Record<string, unknown>
  /** Optional initial detail tab when editing an entity ('details' | 'contacts' | 'stamps' | 'history'). */
  initialTab?: 'details' | 'contacts' | 'stamps' | 'history'
  toastEventName?: string
  onClose: () => void
  onSaved?: (record: FolioRecord) => void
}

const DECIMAL = /^[+-]?(?:\d+(?:\.\d+)?|\.\d+)$/

const emptyFor = (field: CatalogField): unknown =>
  field.type === 'attachment' || field.type === 'link' || field.type === 'multiSelect' ? [] : null

function recordLabel(record: FolioRecord, catalog?: Catalog) {
  const value = record.fields[catalog?.nameField ?? '']
  return typeof value === 'string' && value.trim() ? value : '未命名资料'
}

function isUsableFolioBootstrap(value: Bootstrap | null | undefined): value is Bootstrap {
  return Boolean(value && Array.isArray(value.catalogs) && Array.isArray(value.records) && value.actor)
}

export function FolioRecordEditorModal({
  open,
  catalogKey,
  recordId,
  initialFields,
  initialTab = 'details',
  toastEventName = 'folio:toast',
  onClose,
  onSaved,
}: FolioRecordEditorModalProps) {
  const toast = useMemo(() => createToastDispatcher(toastEventName), [toastEventName])
  const formId = useId()
  const readonlyPreview = isReadOnlyPreviewActive()
  const { confirm, confirmDialog } = useConfirmDialog()
  const [subtypeModalOpen, setSubtypeModalOpen] = useState(false)

  const resolveEffectiveBoot = useCallback(
    (data: Bootstrap): Bootstrap => (readonlyPreview ? { ...data, actor: { ...data.actor, canEdit: false } } : data),
    [readonlyPreview],
  )
  const buildDraftFromBoot = useCallback(
    (effective: Bootstrap): { draft: Record<string, unknown>; error: string } => {
      const cat = effective.catalogs.find((item) => item.key === catalogKey)
      if (recordId) {
        const existing = effective.records.find((item) => item.id === recordId && item.kind === catalogKey) ?? null
        if (existing) {
          const fields = structuredClone(existing.fields)
          fields['资料状态'] = folioRecordStatus(existing)
          return { draft: fields, error: '' }
        }
        return { draft: {}, error: '未找到指定的 Folio 资料记录。' }
      }
      if (cat) {
        const fields = Object.fromEntries(cat.fields.map((field) => [field.name, emptyFor(field)]))
        if (Object.hasOwn(fields, '资料状态')) fields['资料状态'] = '正常'
        return { draft: { ...fields, ...(initialFields ?? {}) }, error: '' }
      }
      return { draft: {}, error: '' }
    },
    [catalogKey, initialFields, recordId],
  )

  const [boot, setBoot] = useState<Bootstrap | null>(() => {
    const cached = folioBootstrapCache.read()
    return isUsableFolioBootstrap(cached) ? resolveEffectiveBoot(cached) : null
  })
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState('')
  const [draft, setDraft] = useState<Record<string, unknown>>(() => {
    const cached = folioBootstrapCache.read()
    return isUsableFolioBootstrap(cached) ? buildDraftFromBoot(resolveEffectiveBoot(cached)).draft : {}
  })
  const [fieldErrors, setFieldErrors] = useState<Record<string, string>>({})
  const [dirty, setDirty] = useState(false)
  const [contactsDirty, setContactsDirty] = useState(false)
  const [contactBusy, setContactBusy] = useState(false)
  const [saving, setSaving] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [detailTab, setDetailTab] = useState<string>(initialTab)

  const load = useCallback(async () => {
    if (!open) return
    const cached = folioBootstrapCache.read()
    let hydratedFromCache = false
    if (isUsableFolioBootstrap(cached)) {
      const effectiveCached = resolveEffectiveBoot(cached)
      const hydrated = buildDraftFromBoot(effectiveCached)
      if (!hydrated.error) {
        hydratedFromCache = true
        setBoot(effectiveCached)
        setDraft(hydrated.draft)
        setError('')
        setFieldErrors({})
        setDirty(false)
        setDetailTab(recordId ? initialTab : 'details')
      }
    }
    if (!hydratedFromCache) {
      setLoading(true)
      setError('')
    }
    try {
      const data = await folioApi.bootstrap()
      const effective = resolveEffectiveBoot(data)
      setBoot(effective)
      const next = buildDraftFromBoot(effective)
      if (next.error) {
        setError(next.error)
      } else {
        setDraft((current) => (hydratedFromCache && Object.keys(current).length > 0 ? current : next.draft))
        if (!hydratedFromCache) {
          setFieldErrors({})
          setDirty(false)
          setDetailTab(recordId ? initialTab : 'details')
        }
      }
    } catch (cause) {
      if (!hydratedFromCache) {
        setError(cause instanceof ApiError && cause.status === 403 ? '当前账号暂无 Folio 资料访问权限。' : 'Folio 资料加载失败，请重试。')
      }
    } finally {
      setLoading(false)
    }
  }, [open, recordId, initialTab, resolveEffectiveBoot, buildDraftFromBoot])

  useEffect(() => {
    if (open) void load()
  }, [open, load])

  if (!open) return null

  const catalog = boot?.catalogs.find((item) => item.key === catalogKey)
  const selected = recordId ? boot?.records.find((item) => item.id === recordId && item.kind === catalogKey) ?? null : null
  const availableRecords = boot?.records.filter((record) => record.availability !== 'archived') ?? []
  const readModelMode = boot?.masterDataMode === 'read-model' || boot?.masterDataMode === 'read-model-preview'
  const hasCapability = (key: string) => boot?.actor.permissionKeys?.includes(key) ?? true
  const canEdit = Boolean(boot?.actor.canEdit && !readModelMode && !readonlyPreview && hasCapability(selected ? 'records.edit' : 'records.create'))
  const showContacts = selected?.kind === 'entities' && hasCapability('contacts.view')
  const showStamps = isOwnEntityRecord(selected)
  const showHistory = Boolean(selected) && hasCapability('history.view')

  async function addFiles(field: CatalogField, files: File[]) {
    if (!canEdit || !hasCapability('attachments.upload') || uploading) return
    const uploaded: Attachment[] = []
    setUploading(true)
    const id = toast('正在上传附件', 'loading', { durationMs: null })
    try {
      for (const file of files) uploaded.push((await folioApi.upload(file)).attachment)
      setDraft((current) => ({ ...current, [field.name]: [...((current[field.name] as Attachment[]) ?? []), ...uploaded] }))
      setFieldErrors((current) => Object.fromEntries(Object.entries(current).filter(([name]) => name !== field.name)))
      setDirty(true)
      if (id) toast.update(id, '附件已上传', 'success')
    } catch {
      if (id) toast.update(id, '附件上传失败，请重试。', 'error')
    } finally {
      setUploading(false)
    }
  }

  async function downloadAttachment(attachment: Attachment) {
    let url: string | undefined
    try {
      const blob = await folioApi.download(attachment.fileToken)
      url = URL.createObjectURL(blob)
      const link = document.createElement('a')
      link.href = url
      link.download = attachment.name
      link.click()
    } catch {
      toast('附件下载失败，请重试。', 'error')
    } finally {
      if (url) URL.revokeObjectURL(url)
    }
  }

  async function handleClose() {
    if (saving || uploading || contactBusy) return
    if (
      (dirty || contactsDirty) &&
      !(await confirm({
        title: '放弃未保存修改',
        message: '当前修改尚未保存。',
        impact: ['放弃后，本次修改不会保留。'],
        confirmLabel: '放弃修改',
      }))
    ) {
      return
    }
    onClose()
  }

  async function handleSave() {
    if (!canEdit || !catalog || saving || contactsDirty || contactBusy) return
    const errors: Record<string, string> = {}
    const fields = Object.fromEntries(
      catalog.fields
        .filter((field) => !field.derived)
        .map((field) => {
          const value = draft[field.name]
          if (field.required && (value == null || (typeof value === 'string' && !value.trim()) || (Array.isArray(value) && !value.length))) {
            errors[field.name] = `请完善${field.name}。`
          }
          if (field.type === 'attachment' || field.type === 'link' || field.type === 'multiSelect') {
            return [field.name, Array.isArray(value) ? value : []]
          }
          if (field.type === 'number') {
            const raw = String(value ?? '').trim()
            if (!raw) return [field.name, null]
            if (!DECIMAL.test(raw) || !Number.isFinite(Number(raw))) {
              errors[field.name] = '请输入有效数字。'
              return [field.name, null]
            }
            return [field.name, Number(raw)]
          }
          if (typeof value === 'string') return [field.name, value.trim() || null]
          return [field.name, value ?? null]
        }),
    )
    Object.assign(errors, validateEntityUsageAndRoles(catalog.key, fields))
    setFieldErrors(errors)
    if (Object.keys(errors).length > 0) return

    setSaving(true)
    setError('')
    try {
      const result = selected
        ? await folioApi.update(catalog.key, selected.id, fields, selected.version, false)
        : await folioApi.create(catalog.key, fields)
      clearFolioCatalogWorkspaceCache()
      setDirty(false)
      toast('资料已保存', 'success')
      onSaved?.(result.record)
      onClose()
    } catch (cause) {
      setError(cause instanceof ApiError ? cause.message : '保存失败，请重试。')
    } finally {
      setSaving(false)
    }
  }

  function renderField(field: CatalogField) {
    const value = draft[field.name]
    const disabled = !canEdit || saving || Boolean(selected?.readonlyFields.includes(field.name))
    const err = fieldErrors[field.name]
    const onChange = (next: unknown) => {
      setDraft((current) => applyEntityRoleLinkage(catalog?.key, current, field.name, next))
      setFieldErrors((current) => {
        const clearRole = shouldClearEntityRoleError(catalog?.key, field.name, next)
        if (!current[field.name] && (!clearRole || !current[FOLIO_SUPPLIER_SUBTYPE_FIELD])) return current
        const copy = { ...current }
        delete copy[field.name]
        if (clearRole) delete copy[FOLIO_SUPPLIER_SUBTYPE_FIELD]
        return copy
      })
      setDirty(true)
    }

    if (field.type === 'select') {
      const isStatus = field.name === '资料状态'
      const values = isStatus ? [...new Set((field.options ?? []).map((o) => String(canonicalFolioStatus(o))))] : field.options ?? []
      return (
        <SelectField
          key={field.name}
          label={field.name}
          value={typeof value === 'string' ? value : ''}
          options={values.map((item) => ({ value: item, label: item }))}
          emptyLabel={field.required ? '请选择' : '未选择'}
          required={field.required || isStatus}
          disabled={disabled}
          error={err}
          sortOptions={false}
          onChange={onChange}
        />
      )
    }

    if (field.type === 'multiSelect' || field.type === 'link') {
      const selectedValues = Array.isArray(value) ? value.map(String) : []
      const targetCatalog = boot?.catalogs.find((item) => item.key === field.target)
      const choices =
        field.type === 'link'
          ? availableRecords
              .filter((item) => item.kind === field.target)
              .map((item) => ({ value: item.id, label: recordLabel(item, targetCatalog) }))
          : (field.options ?? []).map((item) => ({ value: item, label: item }))

      if (catalog?.key === 'locations' && field.type === 'link' && field.single && field.target === 'groups') {
        return (
          <FolioGroupComboBox
            key={field.name}
            options={choices.map((c) => ({ id: c.value, label: c.label }))}
            value={value}
            disabled={disabled}
            error={err}
            onChange={onChange}
          />
        )
      }

      const isRoleMultiField = field.name === FOLIO_ROLE_FIELD || field.name === FOLIO_SUPPLIER_SUBTYPE_FIELD
      const isSupplierSubtype = catalog?.key === 'entities' && field.name === FOLIO_SUPPLIER_SUBTYPE_FIELD
      return (
        <ChoiceSelectField
          key={field.name}
          label={field.name}
          description={entityFieldDescription(catalog?.key, field.name)}
          allLabel={field.type === 'link' && !field.required ? '不关联' : '未选择'}
          allowMultiSelect={field.type === 'multiSelect' || !field.single}
          defaultMultiSelect={isRoleMultiField}
          options={choices}
          selectedValues={selectedValues}
          required={field.required || isEntityRoleRequired(catalog?.key, field.name, draft)}
          disabled={disabled}
          error={err}
          sortOptions={false}
          createAction={
            isSupplierSubtype && !disabled
              ? { label: '新增供应商细分', onSelect: () => setSubtypeModalOpen(true) }
              : undefined
          }
          onSelectedValuesChange={onChange}
        />
      )
    }

    if (field.type === 'attachment' && readonlyPreview) {
      return <DisplayField key={field.name} label={field.name} value="附件不可在模拟中查看" />
    }

    if (field.type === 'attachment') {
      const attachments = Array.isArray(value)
        ? value.filter((item): item is Attachment => Boolean(item && typeof item === 'object' && 'fileToken' in item))
        : []
      return (
        <div className="folio-attachments" key={field.name}>
          <FileInput
            accept="image/*,.pdf"
            disabled={disabled || uploading || !hasCapability('attachments.upload')}
            error={err}
            formats={['图片', 'PDF']}
            label={field.name}
            multiple
            placeholder="未选择文件"
            onFilesSelect={(files) => void addFiles(field, files)}
          />
          {attachments.map((item) => (
            <div key={item.fileToken}>
              <TextAction className="folio-attachment-name" title={item.name} onClick={() => void downloadAttachment(item)}>
                <span>{item.name}</span>
              </TextAction>
              {!disabled ? (
                <TextAction danger aria-label={`移除 ${item.name}`} onClick={() => onChange(attachments.filter((current) => current.fileToken !== item.fileToken))}>
                  移除
                </TextAction>
              ) : null}
            </div>
          ))}
        </div>
      )
    }

    if (field.type === 'number') {
      return (
        <Field
          key={field.name}
          label={field.name}
          inputMode="decimal"
          value={value == null ? '' : String(value)}
          required={field.required}
          disabled={disabled}
          error={err}
          onChange={onChange}
        />
      )
    }

    return (
      <Field
        key={field.name}
        label={field.name}
        type={field.type === 'date' ? 'date' : 'text'}
        value={typeof value === 'string' ? value : ''}
        required={field.required}
        disabled={disabled}
        error={err}
        onChange={onChange}
      />
    )
  }

  const label = catalog?.label ?? '资料'
  const modalTitle = selected ? `${canEdit ? '编辑' : '查看'}${label}` : `新建${label}`

  return (
    <>
      <Modal
        className={selected ? 'folio-editor folio-editor--detail' : catalogKey === 'entities' ? 'folio-editor folio-editor--entity-create' : 'folio-editor'}
        mobilePresentation="sheet"
        open={open}
        title={modalTitle}
        onClose={() => void handleClose()}
      >
        {loading && !boot ? (
          <LoadingState message="正在加载 Folio 资料…" />
        ) : !boot || !catalog ? (
          <ErrorState message={error || 'Folio 资料目录暂不可用。'} />
        ) : (
          <>
            {selected ? (
              <p className="folio-editor__identity">
                <span>编号：<span>{selected.code?.trim() || '待编号'}</span></span>
                <span>{recordLabel(selected, catalog)}</span>
              </p>
            ) : null}
            <Tabs selectedKey={selected ? detailTab : 'details'} onSelectionChange={(k) => setDetailTab(String(k))} keyboardActivation="manual" isDisabled={saving || contactBusy}>
              <TabList className="folio-detail-tabs" aria-label="资料详情" hidden={!selected}>
                <Tab id="details">资料详情</Tab>
                {showContacts ? <Tab id="contacts">联系人</Tab> : null}
                {showStamps ? <Tab id="stamps">印章</Tab> : null}
                {showHistory ? <Tab id="history">变更记录</Tab> : null}
              </TabList>
              <TabPanel id="details" className="folio-detail-panel" shouldForceMount>
                <Stack>
                  {error ? <ErrorState message={error} action={<Button onClick={() => setError('')}>关闭</Button>} /> : null}
                  <FormGrid id={formId} noValidate onSubmit={(e) => { e.preventDefault(); void handleSave() }}>
                    {catalog.key === 'entities' || catalog.key === 'locations' || catalog.key === 'contracts' ? (
                      <CatalogEditorFields catalog={catalog} draft={draft} renderField={renderField} />
                    ) : (
                      catalog.fields.filter((f) => !f.derived).map(renderField)
                    )}
                    {selected?.kind === 'contracts' ? (
                      <>
                        <DisplayField label="添加时间" value={formatDateTime(selected.createdAt, { timeZone: 'Asia/Shanghai' })} />
                        <DisplayField label="添加用户" value={selected.createdByDisplayName?.trim() || '—'} />
                      </>
                    ) : null}
                  </FormGrid>
                </Stack>
              </TabPanel>
              {selected && showContacts ? (
                <TabPanel id="contacts" className="folio-detail-panel" shouldForceMount>
                  <EntityContacts
                    key={selected.id}
                    entity={selected}
                    initialContactId=""
                    actor={boot.actor}
                    onDirtyChange={setContactsDirty}
                    onBusyChange={setContactBusy}
                    onSaved={() => toast('联系人已保存', 'success')}
                  />
                </TabPanel>
              ) : null}
              {selected && showStamps ? (
                <TabPanel id="stamps" className="folio-detail-panel" shouldForceMount>
                  <EntityStampsPanel key={selected.id} entity={selected} onSaved={(msg) => toast(msg, 'success')} />
                </TabPanel>
              ) : null}
              {selected && showHistory ? (
                <TabPanel id="history" className="folio-detail-panel" shouldForceMount>
                  <FolioHistory key={`${selected.id}:${selected.version}`} active={detailTab === 'history'} record={selected} catalog={catalog} catalogs={boot.catalogs} records={boot.records} actor={boot.actor} />
                </TabPanel>
              ) : null}
            </Tabs>
            <ModalActions align="end">
              {selected && detailTab !== 'details' ? (
                <Button disabled={saving || contactBusy} onClick={() => void handleClose()}>关闭</Button>
              ) : !canEdit ? (
                <Button disabled={saving} onClick={() => void handleClose()}>关闭</Button>
              ) : (
                <>
                  <Button type="submit" form={formId} variant="primary" icon={<Save size={15} />} loading={saving} loadingLabel="正在保存…" disabled={contactsDirty || contactBusy}>
                    保存资料
                  </Button>
                  <Button disabled={saving} onClick={() => void handleClose()}>取消</Button>
                </>
              )}
            </ModalActions>
          </>
        )}
      </Modal>
      {confirmDialog}
      <SupplierSubtypeCreateModal
        open={subtypeModalOpen}
        onClose={() => setSubtypeModalOpen(false)}
        onCreated={({ option, options }) => {
          setBoot((prev) =>
            prev
              ? {
                  ...prev,
                  catalogs: prev.catalogs.map((cat) =>
                    cat.key !== 'entities'
                      ? cat
                      : {
                          ...cat,
                          fields: cat.fields.map((f) =>
                            f.name === FOLIO_SUPPLIER_SUBTYPE_FIELD ? { ...f, options } : f,
                          ),
                        },
                  ),
                }
              : prev,
          )
          setDraft((current) => {
            const existing = Array.isArray(current[FOLIO_SUPPLIER_SUBTYPE_FIELD])
              ? current[FOLIO_SUPPLIER_SUBTYPE_FIELD].map(String)
              : []
            const nextSubtypes = existing.includes(option) ? existing : [...existing, option]
            return applyEntityRoleLinkage(catalog?.key, current, FOLIO_SUPPLIER_SUBTYPE_FIELD, nextSubtypes)
          })
          setFieldErrors((current) => {
            if (!current[FOLIO_SUPPLIER_SUBTYPE_FIELD]) return current
            const copy = { ...current }
            delete copy[FOLIO_SUPPLIER_SUBTYPE_FIELD]
            return copy
          })
          setDirty(true)
          toast(`已新增供应商细分「${option}」`, 'success')
        }}
      />
    </>
  )
}
