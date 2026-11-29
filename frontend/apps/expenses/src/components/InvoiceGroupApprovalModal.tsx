import { useEffect, useState } from 'react'
import { SelectField } from '@trada/ui/form'
import { Button } from '@trada/ui/controls'
import { Modal } from '@trada/ui/surfaces'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import { fetchInvoiceGroupOptions, type Batch, type FeishuConnectField, type InvoiceApprovalGroup, type InvoiceGroupsChange } from '../api/client'
import { connectOptionLabel } from './connectOptionLabel'
import { errorMessage } from './workbenchHelpers'

export function InvoiceGroupApprovalModal({ batch, group, title, disabled, saving, onChange, onClose }: {
  batch: Batch
  group: InvoiceApprovalGroup
  title: string
  disabled: boolean
  saving: boolean
  onChange: (change: InvoiceGroupsChange) => Promise<void>
  onClose: () => void
}) {
  const [fields, setFields] = useState<FeishuConnectField[] | null>(null)
  const [loadError, setLoadError] = useState('')
  const [saveError, setSaveError] = useState('')
  const [attempt, setAttempt] = useState(0)
  const connectionId = batch.feishu_target_connection_id
  useEffect(() => {
    if (!connectionId) return
    const controller = new AbortController()
    void fetchInvoiceGroupOptions(batch.id, connectionId, group.id, controller.signal)
      .then((result) => { if (!controller.signal.aborted) setFields(result.connectFields) })
      .catch((cause) => { if (!controller.signal.aborted) setLoadError(errorMessage(cause, '关联审批加载失败')) })
    return () => controller.abort()
  }, [attempt, batch.id, connectionId, group.id])

  return <Modal mobilePresentation="sheet" open title={title} onClose={() => { if (!saving) onClose() }}>
    {saveError ? <ErrorState message={saveError} /> : null}
    {!connectionId ? <EmptyState message="请先选择本次报销的飞书组织和流程。" />
      : loadError ? <ErrorState message={loadError} action={<Button onClick={() => { setLoadError(''); setAttempt((value) => value + 1) }}>重试</Button>} />
      : !fields ? <LoadingState motif="sync" message="正在加载可关联的飞书审批…" />
      : !fields.length ? <EmptyState message="当前报销流程无法为此组绑定单张审批。" />
      : fields.map((field) => {
        const saved = group.bindings[field.widgetId]
        const available = field.options.some((option) => option.instanceCode === saved?.instanceCode)
        return <div key={field.widgetId}>
          <SelectField disabled={disabled} label={field.name} emptyLabel={field.options.length ? '请选择审批' : '暂无符合条件的已通过审批'}
            options={field.options.map((option) => ({ value: option.instanceCode, label: connectOptionLabel(option) }))}
            sortOptions={false} value={available ? saved!.instanceCode : ''} wrapOptionLabels
            onChange={(instanceCode) => {
              setSaveError('')
              void onChange({ selection: { groupId: group.id, widgetId: field.widgetId, instanceCode } })
                .catch((cause) => setSaveError(errorMessage(cause, '保存关联审批失败')))
            }} />
          {saved && !available ? <p>已绑定的 {saved.label} 当前无法选用，请重新选择。</p> : null}
          {field.loadWarning ? <p>{field.loadWarning}</p> : null}
        </div>
      })}
  </Modal>
}
