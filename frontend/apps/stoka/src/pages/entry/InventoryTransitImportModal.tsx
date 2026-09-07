import { HelpTip } from '@trada/ui/surfaces'
import { useEffect, useMemo, useState } from 'react'
import { FileSpreadsheet } from 'lucide-react'
import { requestJson } from '../../api/client'
import { DateInput, FormSummary, ImportForm, Modal, SelectField } from '../../components/Primitives'
import { useConfirmDialog } from '@trada/ui/surfaces'
import { useXlsxImport } from '../../hooks/useXlsxImport'
import { ton } from '../../utils/format'
import { defaultInventoryEffectiveDate } from './inventoryEffectiveDate'
import './InventoryTransitImportModal.css'

type ImportTemplate = { id: string; name: string; isDefault: boolean }

type ImportPreview = {
  summary: {
    totalRows: number
    updateRows: number
    arrivalRows: number
    zeroRows: number
    zeroCells: number
    errorRows: number
    replacedRows: number
    totalInventoryTon: string | number
    totalTransitTon: string | number
  }
  errors: Array<{ sheetName?: string; rowNumber: number; column?: string; message: string; dataType: 'inventory' | 'transit' }>
  confirmationToken?: string
}

type ConfirmResult = {
  inventory: { summary?: { updateRows?: number; zeroRows?: number } }
  transit: { importedRows: number; totalQuantityTon: string | number }
}

function templateLabel(template: ImportTemplate) {
  return template.isDefault ? `${template.name}（默认）` : template.name
}

export function InventoryTransitImportModal({
  open,
  onClose,
  onCompleted,
  reload,
}: {
  open: boolean
  onClose: () => void
  onCompleted: (message: string) => void
  reload: () => Promise<void>
}) {
  const [templates, setTemplates] = useState<ImportTemplate[]>([])
  const [templateId, setTemplateId] = useState('')
  const [snapshotDate, setSnapshotDate] = useState(defaultInventoryEffectiveDate)
  const [scheduleYear, setScheduleYear] = useState(() => defaultInventoryEffectiveDate().slice(0, 4))
  const [message, setMessage] = useState('')
  const { confirm, confirmDialog } = useConfirmDialog()
  const bindingKey = `${templateId}:${snapshotDate}:${scheduleYear}`
  const importFlow = useXlsxImport<ImportPreview['summary']>({
    previewEndpoint: () => '/api/inventory-transit/import/preview',
    confirmEndpoint: () => '/api/inventory-transit/import/confirm',
    previewErrorFallback: '库存与在途数据预检失败',
    confirmErrorFallback: '库存与在途数据同步失败，请重新预检。',
    onMessage: setMessage,
    bindingKey,
    canPreview: Boolean(templateId && snapshotDate && /^\d{4}$/.test(scheduleYear)),
    buildFormData: (file) => {
      const body = new FormData()
      body.append('file', file)
      body.append('templateId', templateId)
      body.append('snapshotDate', snapshotDate)
      body.append('scheduleYear', scheduleYear)
      return body
    },
  })
  const preview = importFlow.preview as (ImportPreview & { summary: ImportPreview['summary'] }) | null
  const templateOptions = useMemo(
    () => templates.map((template) => ({ value: template.id, label: templateLabel(template) })),
    [templates],
  )

  useEffect(() => {
    if (!open) return
    let active = true
    setMessage('')
    const defaultDate = defaultInventoryEffectiveDate()
    setSnapshotDate(defaultDate)
    setScheduleYear(defaultDate.slice(0, 4))
    importFlow.reset()
    requestJson<{ rows?: ImportTemplate[] }>('/api/inventory-transit/import/templates')
      .then((response) => {
        if (!active) return
        const rows = Array.isArray(response.rows) ? response.rows : []
        setTemplates(rows)
        setTemplateId((current) => current || rows.find((template) => template.isDefault)?.id || rows[0]?.id || '')
      })
      .catch((error) => {
        if (active) setMessage(error instanceof Error ? error.message : '导入模板加载失败')
      })
    return () => { active = false }
    // The flow is reset whenever a new upload session opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open])

  function changeSnapshotDate(value: string) {
    setSnapshotDate(value)
    if (/^\d{4}-\d{2}-\d{2}$/.test(value)) setScheduleYear(value.slice(0, 4))
  }

  async function confirmImport() {
    if (!preview || preview.summary.errorRows > 0 || !preview.confirmationToken) return
    const confirmed = await confirm({
      title: '确认同步库存与在途快照',
      message: `确认更新 ${preview.summary.updateRows} 条库存，并导入 ${preview.summary.arrivalRows} 条周度到港记录？`,
      impact: [
        `库存有效日期：${snapshotDate}（当天结束时）。`,
        `库存将按本次文件同步：${preview.summary.zeroRows} 条库存会清零。`,
        `在途将整体替换当前快照的 ${preview.summary.replacedRows} 条旧记录；本次 ${preview.summary.zeroCells} 个零值单元格也参与替换。`,
        '这是全量同步，不会在旧库存或旧在途记录上追加数据。',
      ],
      confirmLabel: '确认同步',
    })
    if (!confirmed) return
    const result = await importFlow.runConfirm<ConfirmResult>()
    if (!result) return
    try {
      await reload()
      onCompleted(`库存与在途已同步：库存更新 ${result.inventory.summary?.updateRows ?? preview.summary.updateRows} 条；到港 ${result.transit.importedRows} 条，共 ${ton(result.transit.totalQuantityTon)} 吨`)
      importFlow.reset()
      onClose()
    } catch (error) {
      setMessage(error instanceof Error ? error.message : '数据已同步，但刷新当前页面失败。')
    }
  }

  return (
    <>
      <Modal className="inventory-transit-import-modal" title="上传库存与在途数据" open={open} onClose={onClose}>
        <>
          <HelpTip label="库存与在途导入说明" content="每周二上传完整文件，选择后自动预检，确认后才更新库存与本期在途。计划年份用于计算到港周，对应周日可入仓发货。" />
          {message ? <FormSummary tone="errors">{message}</FormSummary> : null}
          <ImportForm
            file={importFlow.file}
            fileLabel="已填写库存与在途数据文件"
            filePlaceholder="选择、拖拽或粘贴 Excel 文件"
            onFileSelect={importFlow.selectFile}
            busy={importFlow.busy}
            busyLabel="正在核对库存与在途数据…"
            previewLabel="重新预检"
            previewIcon={<FileSpreadsheet size={15} />}
            showPreviewAction={Boolean(importFlow.file && importFlow.previewStatus === 'error')}
            onPreview={() => void importFlow.runPreview()}
            confirmLabel="确认同步库存与在途"
            confirmDisabled={!preview || preview.summary.errorRows > 0 || !preview.confirmationToken}
            onConfirm={() => void confirmImport()}
            onCancel={onClose}
            utilityActions={(
              <>
                <SelectField ariaLabel="导入模板" label="导入模板" value={templateId} onChange={setTemplateId} options={templateOptions} required disabled={importFlow.busy || !templates.length} sortOptions={false} />
                <div className="field">
                  <div className="inventory-import-date-label">
                    <span>库存有效日期</span>
                    <HelpTip label="库存有效日期填写说明" content={(
                      <div className="inventory-import-date-help">
                        <span>表示该日结束时的盘点库存，默认选择北京时间昨天。</span>
                        <span>例如 <strong>9 月 2 日晚</strong>盘点请填 <strong>9 月 2 日</strong>；上传旧报表请改为实际盘点日期。</span>
                        <span>同批在途将沿用此报表日期，系统会另行记录上传时间。</span>
                      </div>
                    )} />
                  </div>
                  <DateInput ariaLabel="库存有效日期" value={snapshotDate} onChange={changeSnapshotDate} required disabled={importFlow.busy} />
                </div>
                <label className="field"><span>计划年份</span><input aria-label="计划年份" disabled={importFlow.busy} inputMode="numeric" max={9999} min={2000} required type="number" value={scheduleYear} onChange={(event) => setScheduleYear(event.target.value)} /></label>
              </>
            )}
            summary={preview ? [
              { label: '库存更新', value: preview.summary.updateRows },
              { label: '库存总量', value: `${ton(preview.summary.totalInventoryTon)} 吨` },
              { label: '到港记录', value: preview.summary.arrivalRows },
              { label: '到港总量', value: `${ton(preview.summary.totalTransitTon)} 吨` },
              { label: '零值', value: preview.summary.zeroCells },
              { label: '替换旧在途', value: preview.summary.replacedRows },
            ] : null}
            errors={preview?.errors.map((issue) => ({
              sheetName: issue.sheetName,
              rowNumber: issue.rowNumber,
              message: `${issue.dataType === 'inventory' ? '库存' : '在途'}：${issue.message.replaceAll('Sheet', '工作表')}`,
            })) ?? null}
            notes={preview && !preview.summary.errorRows ? '核对通过。确认后会同时同步库存与整期在途快照，零值也会参与替换。' : null}
          />
        </>
      </Modal>
      {confirmDialog}
    </>
  )
}
