import { useEffect, useMemo, useState } from 'react'
import { Save } from 'lucide-react'
import { Button, TextAction } from '@trada/ui/controls'
import { Field, SelectField, TextAreaField } from '@trada/ui/form'
import { ErrorState } from '@trada/ui/states'
import { Modal, ModalActions } from '@trada/ui/surfaces'
import type { FeishuCompanyField, FeishuWorkflowField } from '../api/client'
import {
  filterVisibleWorkflowFields,
  normalizeWorkflowValuesForFields,
  workflowValuesEqual,
} from './workflowDefaultsHelpers'

export function WorkflowDefaultsFields({
  companyField,
  workflowFields,
  companyOptionId,
  workflowValues,
  disabled = false,
  idPrefix = 'workflow-default',
  onCompanyOptionChange,
  onWorkflowValueChange,
}: {
  companyField?: FeishuCompanyField
  workflowFields: FeishuWorkflowField[]
  companyOptionId: string
  workflowValues: Record<string, string>
  disabled?: boolean
  idPrefix?: string
  onCompanyOptionChange: (value: string) => void
  onWorkflowValueChange: (selectionKey: string, value: string) => void
}) {
  const visibleFields = useMemo(
    () => filterVisibleWorkflowFields(workflowFields, workflowValues),
    [workflowFields, workflowValues],
  )

  return (
    <div className="workflow-defaults-fields">
      {companyField ? (
        <SelectField
          ariaLabel={companyField.name}
          disabled={disabled}
          emptyLabel="不设默认"
          label={companyField.name}
          options={companyField.options}
          sortOptions={false}
          value={companyOptionId}
          wrapOptionLabels
          onChange={onCompanyOptionChange}
        />
      ) : null}
      {visibleFields.map((field) => {
        const value = workflowValues[field.selectionKey] ?? ''
        const fieldId = `${idPrefix}-${field.selectionKey}`
        if (field.options.length) {
          return (
            <SelectField
              ariaLabel={field.name}
              disabled={disabled}
              emptyLabel="不设默认"
              key={field.selectionKey}
              label={field.name}
              options={field.options}
              sortOptions={false}
              value={value}
              wrapOptionLabels
              onChange={(nextValue) => onWorkflowValueChange(field.selectionKey, nextValue)}
            />
          )
        }
        if (field.type === 'textarea') {
          return (
            <TextAreaField
              disabled={disabled}
              id={fieldId}
              key={field.selectionKey}
              label={field.name}
              maxLength={2000}
              placeholder="留空表示不设默认"
              rows={3}
              value={value}
              onChange={(nextValue) => onWorkflowValueChange(field.selectionKey, nextValue)}
            />
          )
        }
        return (
          <Field
            disabled={disabled}
            id={fieldId}
            inputMode={field.type === 'number' || field.type === 'amount' ? 'decimal' : undefined}
            key={field.selectionKey}
            label={field.name}
            placeholder="留空表示不设默认"
            type={field.type === 'date' ? 'date' : field.type === 'number' || field.type === 'amount' ? 'number' : 'text'}
            value={value}
            onChange={(nextValue) => onWorkflowValueChange(field.selectionKey, nextValue)}
          />
        )
      })}
    </div>
  )
}

export function WorkflowDefaultsModal({
  open,
  connectionName,
  companyField,
  workflowFields,
  savedCompanyOptionId,
  savedWorkflowValues,
  currentCompanyOptionId,
  currentWorkflowValues,
  saving,
  error,
  onClose,
  onSave,
}: {
  open: boolean
  connectionName: string
  companyField?: FeishuCompanyField
  workflowFields: FeishuWorkflowField[]
  savedCompanyOptionId: string
  savedWorkflowValues: Record<string, string>
  currentCompanyOptionId: string
  currentWorkflowValues: Record<string, string>
  saving: boolean
  error: string
  onClose: () => void
  onSave: (input: { companyOptionId: string; workflowValues: Record<string, string> }) => Promise<void>
}) {
  const [draftCompanyOptionId, setDraftCompanyOptionId] = useState('')
  const [draftWorkflowValues, setDraftWorkflowValues] = useState<Record<string, string>>({})

  const normalizedSavedValues = useMemo(
    () => normalizeWorkflowValuesForFields(workflowFields, savedWorkflowValues),
    [savedWorkflowValues, workflowFields],
  )
  const normalizedCurrentValues = useMemo(
    () => normalizeWorkflowValuesForFields(workflowFields, currentWorkflowValues),
    [currentWorkflowValues, workflowFields],
  )

  useEffect(() => {
    if (!open) return
    const hasSaved = Boolean(savedCompanyOptionId) || Object.keys(normalizedSavedValues).length > 0
    const hasCurrent = Boolean(currentCompanyOptionId) || Object.keys(normalizedCurrentValues).length > 0
    if (!hasSaved && hasCurrent) {
      setDraftCompanyOptionId(currentCompanyOptionId)
      setDraftWorkflowValues(normalizedCurrentValues)
    } else {
      setDraftCompanyOptionId(savedCompanyOptionId)
      setDraftWorkflowValues(normalizedSavedValues)
    }
  }, [currentCompanyOptionId, normalizedCurrentValues, normalizedSavedValues, open, savedCompanyOptionId])

  const normalizedDraftValues = useMemo(
    () => normalizeWorkflowValuesForFields(workflowFields, draftWorkflowValues),
    [draftWorkflowValues, workflowFields],
  )
  const dirty = draftCompanyOptionId !== savedCompanyOptionId || !workflowValuesEqual(normalizedDraftValues, normalizedSavedValues)
  const hasDifferentCurrent = (Boolean(currentCompanyOptionId) || Object.keys(normalizedCurrentValues).length > 0)
    && (currentCompanyOptionId !== draftCompanyOptionId || !workflowValuesEqual(normalizedCurrentValues, normalizedDraftValues))

  function applyCurrentSelections() {
    setDraftCompanyOptionId(currentCompanyOptionId)
    setDraftWorkflowValues(normalizedCurrentValues)
  }

  return (
    <Modal
      className="workflow-defaults-modal"
      mobilePresentation="sheet"
      open={open}
      title={`${connectionName}默认审批信息`}
      onClose={() => { if (!saving) onClose() }}
    >
      <p className="receipt-account-modal__hint">
        该设置仅属于当前用户（也可在侧栏「偏好设置」中维护）。下次打开提交流程预览时会自动填入所选默认值。
      </p>
      {error ? <ErrorState message={error} /> : null}
      <WorkflowDefaultsFields
        companyField={companyField}
        companyOptionId={draftCompanyOptionId}
        disabled={saving}
        idPrefix="modal-workflow-default"
        workflowFields={workflowFields}
        workflowValues={draftWorkflowValues}
        onCompanyOptionChange={setDraftCompanyOptionId}
        onWorkflowValueChange={(selectionKey, value) => setDraftWorkflowValues((current) => ({ ...current, [selectionKey]: value }))}
      />
      <ModalActions align="end" className="workflow-defaults-modal__actions">
        {hasDifferentCurrent ? (
          <TextAction className="workflow-defaults-modal__fill-current" disabled={saving} onClick={applyCurrentSelections}>填入本次选择</TextAction>
        ) : null}
        <Button disabled={saving} onClick={onClose}>取消</Button>
        <Button
          disabled={saving || !dirty}
          icon={<Save size={15} />}
          loading={saving}
          variant="primary"
          onClick={() => void onSave({ companyOptionId: draftCompanyOptionId, workflowValues: normalizedDraftValues })}
        >
          保存默认设置
        </Button>
      </ModalActions>
    </Modal>
  )
}
