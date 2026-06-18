import type { ReactNode } from 'react'
import type { ImportRowError } from '../hooks/useXlsxImport'
import { Button } from '@trada/ui/controls'
import { FormActions, FormGrid, FormSummary } from '@trada/ui/form'

export function ImportForm({
  fileLabel,
  filePlaceholder,
  file,
  onFileSelect,
  summary,
  notes,
  errors,
  busy = false,
  previewLabel,
  onPreview,
  previewIcon,
  confirmLabel = '确认同步',
  confirmDisabled,
  onConfirm,
  cancelLabel = '取消',
  onCancel,
  utilityActions,
}: {
  fileLabel: string
  filePlaceholder: string
  file: File | null
  onFileSelect: (file: File | null) => void
  summary?: Array<{ label: string; value: ReactNode }> | null
  notes?: ReactNode
  errors?: ImportRowError[] | null
  busy?: boolean
  previewLabel: string
  onPreview: (event: React.FormEvent) => void
  previewIcon?: ReactNode
  confirmLabel?: string
  confirmDisabled: boolean
  onConfirm: () => void
  cancelLabel?: string
  onCancel: () => void
  utilityActions?: ReactNode
}) {
  return (
    <FormGrid onSubmit={onPreview}>
      <label className="field">
        <span>{fileLabel}</span>
        <input
          accept=".xlsx"
          type="file"
          onChange={(event) => onFileSelect(event.target.files?.[0] ?? null)}
        />
      </label>
      {utilityActions ? <FormActions inline>{utilityActions}</FormActions> : null}
      <FormSummary>{file ? file.name : filePlaceholder}</FormSummary>
      {summary?.length ? (
        <FormSummary tone="stats">
          {summary.map((item) => (
            <span key={item.label}>
              {item.label}：<strong>{item.value}</strong>
            </span>
          ))}
        </FormSummary>
      ) : null}
      {notes ? <FormSummary>{notes}</FormSummary> : null}
      {errors?.length ? (
        <FormSummary tone="errors">
          {errors.slice(0, 5).map((error) => (
            <span key={`${error.rowNumber}-${error.message}`}>
              第 {error.rowNumber} 行：{error.message}
            </span>
          ))}
        </FormSummary>
      ) : null}
      <FormActions>
        <Button disabled={!file || busy} icon={previewIcon} type="submit">
          {previewLabel}
        </Button>
        <Button disabled={confirmDisabled || busy} variant="primary" onClick={onConfirm}>
          {confirmLabel}
        </Button>
        <Button onClick={onCancel}>{cancelLabel}</Button>
      </FormActions>
    </FormGrid>
  )
}
