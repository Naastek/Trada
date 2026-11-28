import { requestErrorMessage } from '../errorMessage'
import { useCallback, useEffect, useState } from 'react'
import { Button } from '@trada/ui/controls'
import { Checkbox } from '@trada/ui/checkbox'
import { ChoiceSelectControl } from '@trada/ui/choiceSelect'
import { Panel } from '@trada/ui/surfaces'
import { ErrorState, LoadingState } from '@trada/ui/states'
import { fetchPdfExportSettings, savePdfExportSettings, type PdfCornerSeparator, type PdfExportField, type PdfExportSettings } from '../api/client'
import { dispatchExpensesToast } from './toastEvents'

const DEFAULT_SETTINGS: PdfExportSettings = { separator: '/', fields: ['sequence', 'filename', 'category', 'amount'] }
const OPTIONS: Array<{ value: PdfExportField; label: string }> = [
  { value: 'sequence', label: '序号' }, { value: 'reimbursement_date', label: '报销日期' }, { value: 'category', label: '报销类目' },
  { value: 'amount', label: '金额' }, { value: 'filename', label: '文件名' }, { value: 'note', label: '备注' },
]
function sameSettings(left: PdfExportSettings, right: PdfExportSettings) { return JSON.stringify(left) === JSON.stringify(right) }
function message(value: unknown, fallback: string) { return requestErrorMessage(value, fallback) }

export function PdfExportSettingsPage({ onDirtyChange }: { onDirtyChange?: (dirty: boolean) => void }) {
  const [draft, setDraft] = useState(DEFAULT_SETTINGS)
  const [baseline, setBaseline] = useState(DEFAULT_SETTINGS)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [loadError, setLoadError] = useState('')
  const dirty = !sameSettings(draft, baseline)
  const load = useCallback(async () => {
    setLoading(true); setLoadError('')
    try {
      const response = await fetchPdfExportSettings()
      if (!response.can_manage) throw new Error('仅系统管理员可以查看导出单据信息栏设置')
      setDraft(response.config); setBaseline(response.config)
    } catch (cause) { setLoadError(message(cause, '导出单据信息栏加载失败')) }
    finally { setLoading(false) }
  }, [])
  useEffect(() => { void load() }, [load])
  useEffect(() => { onDirtyChange?.(dirty) }, [dirty, onDirtyChange])
  function toggle(field: PdfExportField) {
    setDraft((current) => {
      const fields = current.fields.includes(field)
        ? current.fields.filter((entry) => entry !== field)
        : OPTIONS.map((option) => option.value).filter((entry) => entry === field || current.fields.includes(entry))
      return { ...current, fields }
    })
  }
  async function save() {
    if (!dirty || saving) return
    setSaving(true)
    try {
      const response = await savePdfExportSettings(draft)
      setDraft(response.config); setBaseline(response.config)
      dispatchExpensesToast('导出单据信息栏设置已保存，所有用户后续导出都会使用该配置。', 'success')
    } catch (cause) { dispatchExpensesToast(message(cause, '保存导出单据信息栏失败'), 'error') }
    finally { setSaving(false) }
  }
  return <div className="pdf-export-settings-page"><Panel title="导出单据信息栏" titleHint="统一设置发票下方信息栏中显示的内容；所选信息会按界面顺序写在每张发票下方。">
    {loading ? <LoadingState motif="document" message="正在加载导出单据信息栏…" /> : loadError ? <ErrorState message={loadError} action={<Button onClick={() => void load()}>重试</Button>} /> : <>
      <div className="pdf-export-settings__toolbar"><span className="pdf-export-settings__toolbar-label">统一分隔符</span><ChoiceSelectControl ariaLabel="统一分隔符" disabled={saving} label="统一分隔符" options={[{ value: '/', label: '斜杠 /' }, { value: '-', label: '横杠 -' }]} rootClassName="pdf-export-settings__separator" selectedValues={[draft.separator]} showEmptyOption={false} sortOptions={false} onSelectedValuesChange={(values) => { const separator = values[0]; if (separator) setDraft((current) => ({ ...current, separator: separator as PdfCornerSeparator })) }} /></div>
      <fieldset className="pdf-export-settings__fields"><legend>信息栏内容<span>{draft.fields.length} / {OPTIONS.length}</span></legend><div className="workbench-export-settings__checks">{OPTIONS.map((option) => { const checked = draft.fields.includes(option.value); return <Checkbox ariaLabel={`信息栏 ${option.label}`} checked={checked} disabled={saving} key={option.value} size="compact" onCheckedChange={() => toggle(option.value)}>{option.label}</Checkbox> })}</div></fieldset>
      <div className="pdf-export-settings__footer"><div>{dirty ? <span>有未保存修改</span> : null}</div><Button disabled={saving || !dirty} variant="primary" onClick={() => void save()} loading={saving}>{'保存信息栏设置'}</Button></div>
    </>}
  </Panel></div>
}
