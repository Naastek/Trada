import type { ReactNode } from 'react'
import type { ImportRowError } from '../hooks/useXlsxImport'
import { Button } from '@trada/ui/controls'
import { FileInput, FormActions, FormGrid, FormSummary } from '@trada/ui/form'

function importErrorText(error: ImportRowError) {
  const sheet = error.sheetName ? `工作表「${error.sheetName}」` : ''
  const row = error.rowNumber > 0 ? `第 ${error.rowNumber} 行` : ''
  const sourceWarehouse = error.sourceWarehouseValue
    ? `（来源仓库：${error.sourceWarehouseValue}）`
    : ''
  const location = `${sheet}${row}${sourceWarehouse}`
  return location ? `${location}：${error.message}` : error.message
}

export function ImportForm({
  fileLabel,
  filePlaceholder,
  file,
  onFileSelect,
  summary,
  notes,
  errors,
  busy = false,
  busyLabel = '正在预检文件…',
  previewLabel = '重新预检',
  onPreview,
  previewIcon,
  showPreviewAction = false,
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
  busyLabel?: string
  previewLabel?: string
  onPreview?: (event: React.FormEvent) => void
  previewIcon?: ReactNode
  showPreviewAction?: boolean
  confirmLabel?: string
  confirmDisabled: boolean
  onConfirm: () => void
  cancelLabel?: string
  onCancel: () => void
  utilityActions?: ReactNode
}) {
  return (
    <FormGrid
      onSubmit={(event) => {
        event.preventDefault()
        if (showPreviewAction) onPreview?.(event)
      }}
    >
      <FileInput
        accept=".xlsx"
        file={file}
        label={fileLabel}
        placeholder={filePlaceholder}
        onFileSelect={onFileSelect}
      />
      {utilityActions ? <FormActions inline>{utilityActions}</FormActions> : null}
      {busy ? <FormSummary>{busyLabel}</FormSummary> : null}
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
            <span key={`${error.sheetName ?? ''}-${error.rowNumber}-${error.sourceWarehouseValue ?? ''}-${error.message}`}>
              {importErrorText(error)}
            </span>
          ))}
        </FormSummary>
      ) : null}
      <FormActions>
        {showPreviewAction ? (
          <Button disabled={!file || busy} icon={previewIcon} type="submit">
            {previewLabel}
          </Button>
        ) : null}
        <Button disabled={confirmDisabled || busy} variant="primary" onClick={onConfirm}>
          {confirmLabel}
        </Button>
        <Button onClick={onCancel}>{cancelLabel}</Button>
      </FormActions>
    </FormGrid>
  )
}
