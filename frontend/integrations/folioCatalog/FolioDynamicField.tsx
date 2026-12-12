import { Button as PopoverButton, Dialog, DialogTrigger, Popover } from 'react-aria-components'
import { Paperclip } from 'lucide-react'
import { isReadOnlyPreviewActive } from '@trada/shared/browserTransport'
import { ChoiceSelectField } from '@trada/ui/choiceSelect'
import { TextAction } from '@trada/ui/controls'
import { DisplayField, Field, FileInput, SelectField } from '@trada/ui/form'
import type { Attachment, Catalog, CatalogField, FolioRecord } from './api'
import {
  downloadFolioAttachment,
  editorFieldLabel,
  isGeneratedSkuName,
  isUnifiedProduct,
  linkOptionLabel,
  type FolioDraft,
} from './catalogUtils'
import { FOLIO_ROLE_FIELD, FOLIO_SUPPLIER_SUBTYPE_FIELD } from './entityRoleRules'
import { FolioGroupComboBox } from './FolioGroupComboBox'
import { canonicalFolioStatus, usesDerivedNetWeight } from './folioTable'

export interface FolioSkuEditorFieldsProps {
  catalog: Catalog
  draft: FolioDraft
  records: FolioRecord[]
  catalogs: Catalog[]
  disabled: boolean
  readonlyFields: string[]
  errors: Record<string, string>
  onChange: (name: string, value: unknown) => void
  onFiles: (field: CatalogField, files: File[]) => void
  onDownloadError: () => void
}

export function FolioSkuEditorFields({
  catalog,
  draft,
  records,
  catalogs,
  disabled,
  readonlyFields,
  errors,
  onChange,
  onFiles,
  onDownloadError,
}: FolioSkuEditorFieldsProps) {
  const fields = new Map(catalog.fields.map((field) => [field.name, field]))
  const rendered = new Set<string>()
  const field = (name: string) => fields.get(name)
  const input = (name: string) => {
    const current = field(name)
    if (!current) return null
    rendered.add(name)
    if (isGeneratedSkuName(catalog, current) || current.derived) {
      const generatedName = draft[current.name]
      return (
        <DisplayField
          key={name}
          label={isUnifiedProduct(catalog) && name === '规格名称' ? '原规格描述' : current.name}
          value={typeof generatedName === 'string' ? generatedName : ''}
          emptyText="保存后自动生成"
        />
      )
    }
    return (
      <FolioDynamicField
        catalogs={catalogs}
        disabled={disabled || readonlyFields.includes(current.name)}
        error={errors[current.name]}
        field={current}
        label={editorFieldLabel(catalog, name)}
        key={current.name}
        records={records}
        value={draft[current.name]}
        onChange={(value) => onChange(name, value)}
        onFiles={(files) => onFiles(current, files)}
        onDownloadError={onDownloadError}
      />
    )
  }
  const basicFields = [input('产品名称'), input('品牌'), input('所属产品'), input('产品全名')].filter(Boolean)
  const netContentPair =
    field('每包装净含量') || field('计量单位') ? (
      <div key="net-content" className="folio-sku-field-pair">
        {input('每包装净含量')}
        {input('计量单位')}
      </div>
    ) : null
  const netWeightPair =
    !usesDerivedNetWeight(catalog, draft['计量单位']) && (field('每包装净重') || field('净重单位')) ? (
      <div key="net-weight" className="folio-sku-field-pair">
        {input('每包装净重')}
        {input('净重单位')}
      </div>
    ) : null
  const specFields = [netContentPair, netWeightPair, input('规格名称')].filter(Boolean)
  const packagingStatusFields = [input('包装单位'), input('资料状态')].filter(Boolean)
  const extraFields = catalog.fields
    .filter((item) => !rendered.has(item.name) && !(isUnifiedProduct(catalog) && ['规格名称', '每包装净重', '净重单位'].includes(item.name)))
    .map((item) => input(item.name))
    .filter(Boolean)
  const sections = [
    { title: '基本信息', items: basicFields },
    { title: '重量规格', items: specFields },
    { title: '包装与状态', items: packagingStatusFields },
    { title: '其他资料', items: extraFields },
  ].filter((section) => section.items.length > 0)

  return (
    <div className="folio-entity-editor">
      {sections.map((section) => (
        <section key={section.title} aria-label={section.title}>
          <h3>{section.title}</h3>
          <div className="folio-entity-editor__fields">{section.items}</div>
        </section>
      ))}
    </div>
  )
}

export interface FolioDynamicFieldProps {
  field: CatalogField
  label?: string
  value: unknown
  records: FolioRecord[]
  catalogs: Catalog[]
  disabled: boolean
  description?: string
  error?: string
  inline?: boolean
  groupCombo?: boolean
  openGroup?: boolean
  requiredOverride?: boolean
  onCreateSupplierSubtype?: () => void
  onChange: (value: unknown) => void
  onFiles: (files: File[]) => void
  onDownloadError: () => void
}

export function FolioDynamicField({
  field,
  label = field.name,
  value,
  records,
  catalogs,
  disabled,
  description,
  error,
  inline,
  groupCombo,
  openGroup,
  requiredOverride,
  onCreateSupplierSubtype,
  onChange,
  onFiles,
  onDownloadError,
}: FolioDynamicFieldProps) {
  const string = typeof value === 'string' ? value : ''
  if (field.type === 'select') {
    const isStatus = field.name === '资料状态'
    const values = isStatus ? [...new Set((field.options ?? []).map((option) => String(canonicalFolioStatus(option))))] : field.options ?? []
    return (
      <SelectField
        error={error}
        disabled={disabled}
        emptyLabel={field.required ? '请选择' : '未选择'}
        label={label}
        options={values.map((item) => ({ value: item, label: item }))}
        required={field.required || isStatus}
        sortOptions={false}
        value={string}
        onChange={onChange}
      />
    )
  }
  if (field.type === 'multiSelect' || field.type === 'link') {
    const selectedValues = Array.isArray(value) ? value.map(String) : []
    const target = catalogs.find((item) => item.key === field.target)
    const choices =
      field.type === 'link'
        ? (() => {
            const active = records
              .filter((item) => item.kind === field.target)
              .map((item) => ({ value: item.id, label: linkOptionLabel(item, target, catalogs, records) }))
            const activeIds = new Set(active.map((item) => item.value))
            return [...active, ...selectedValues.filter((id) => !activeIds.has(id)).map((id) => ({ value: id, label: '关联资料已失效', disabled: true }))]
          })()
        : (field.options ?? []).map((item) => ({ value: item, label: item }))
    if (groupCombo && field.type === 'link' && field.single && field.target === 'groups') {
      return (
        <FolioGroupComboBox
          options={choices.map((choice) => ({ id: choice.value, label: choice.label, disabled: 'disabled' in choice && choice.disabled === true }))}
          value={value}
          disabled={disabled}
          error={error}
          openOnMount={openGroup}
          onChange={onChange}
        />
      )
    }
    const isRoleMultiField = field.name === FOLIO_ROLE_FIELD || field.name === FOLIO_SUPPLIER_SUBTYPE_FIELD
    return (
      <ChoiceSelectField
        description={!inline ? description : undefined}
        error={error}
        allLabel={field.type === 'link' && !field.required ? '不关联' : '未选择'}
        allowMultiSelect={field.type === 'multiSelect' || !field.single}
        defaultMultiSelect={isRoleMultiField}
        disabled={disabled}
        label={field.name}
        options={choices}
        required={field.required || Boolean(requiredOverride)}
        selectedValues={selectedValues}
        sortOptions={false}
        createAction={
          onCreateSupplierSubtype && !disabled
            ? { label: '新增供应商细分', onSelect: onCreateSupplierSubtype }
            : undefined
        }
        onSelectedValuesChange={onChange}
      />
    )
  }
  if (field.type === 'attachment' && isReadOnlyPreviewActive()) return <DisplayField label={field.name} value="附件不可在模拟中查看" />
  if (field.type === 'attachment') {
    const attachments = Array.isArray(value)
      ? value.filter((item): item is Attachment => Boolean(item && typeof item === 'object' && 'fileToken' in item))
      : []
    const attachmentEditor = (
      <div className="folio-attachments">
        <FileInput
          accept="image/*,.pdf"
          disabled={disabled}
          error={error}
          formats={['图片', 'PDF']}
          label={field.name}
          multiple
          placeholder="未选择文件"
          onFilesSelect={onFiles}
        />
        {attachments.map((item) => (
          <div key={item.fileToken}>
            <TextAction className="folio-attachment-name" title={item.name} onClick={() => void downloadFolioAttachment(item, onDownloadError)}>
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
    return inline ? (
      <DialogTrigger>
        <PopoverButton className="folio-attachment-trigger text-action" aria-label={`${field.name}附件，${attachments.length} 个`} aria-invalid={Boolean(error) || undefined}>
          <Paperclip size={14} />
          {attachments.length ? `${attachments.length} 个附件` : '添加附件'}
        </PopoverButton>
        <Popover className="folio-table-popover folio-attachment-popover" placement="bottom start">
          <Dialog aria-label={field.name} className="folio-attachment-dialog">
            {attachmentEditor}
            <PopoverButton className="text-action" slot="close">
              关闭
            </PopoverButton>
          </Dialog>
        </Popover>
      </DialogTrigger>
    ) : (
      attachmentEditor
    )
  }
  if (field.type === 'number') {
    return (
      <Field disabled={disabled} error={error} inputMode="decimal" label={field.name} required={field.required} value={value == null ? '' : String(value)} onChange={onChange} />
    )
  }
  return <Field error={error} disabled={disabled} label={label} required={field.required} type={field.type === 'date' ? 'date' : 'text'} value={string} onChange={onChange} />
}
