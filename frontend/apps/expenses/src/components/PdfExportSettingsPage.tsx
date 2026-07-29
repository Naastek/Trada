import { useCallback, useEffect, useState } from 'react'
import { Button } from '@trada/ui/controls'
import { SelectField } from '@trada/ui/form'
import { Panel } from '@trada/ui/surfaces'
import { ErrorState, LoadingState } from '@trada/ui/states'
import { fetchPdfExportSettings, savePdfExportSettings, type PdfCornerSeparator, type PdfExportField, type PdfExportSettings } from '../api/client'

const DEFAULT_SETTINGS: PdfExportSettings = { separator: '/', top_left: { fields: ['sequence'] }, top_right: { fields: ['filename'] }, bottom_left: { fields: ['category'] }, bottom_right: { fields: ['amount'] } }
const CORNERS = [['top_left', '左上角'], ['top_right', '右上角'], ['bottom_left', '左下角'], ['bottom_right', '右下角']] as const
const OPTIONS: Array<{ value: PdfExportField; label: string }> = [
  { value: 'sequence', label: '序号' }, { value: 'reimbursement_date', label: '报销日期' }, { value: 'category', label: '报销类目' },
  { value: 'amount', label: '金额' }, { value: 'filename', label: '文件名' }, { value: 'note', label: '备注' },
]
type CornerKey = typeof CORNERS[number][0]
function sameSettings(left: PdfExportSettings, right: PdfExportSettings) { return JSON.stringify(left) === JSON.stringify(right) }
function message(value: unknown, fallback: string) { return value instanceof Error ? value.message : fallback }

export function PdfExportSettingsPage({ onDirtyChange }: { onDirtyChange?: (dirty: boolean) => void }) {
  const [draft, setDraft] = useState(DEFAULT_SETTINGS)
  const [baseline, setBaseline] = useState(DEFAULT_SETTINGS)
  const [loading, setLoading] = useState(true)
  const [saving, setSaving] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [saveError, setSaveError] = useState('')
  const [success, setSuccess] = useState('')
  const dirty = !sameSettings(draft, baseline)
  const load = useCallback(async () => {
    setLoading(true); setLoadError('')
    try {
      const response = await fetchPdfExportSettings()
      if (!response.can_manage) throw new Error('仅平台管理员可以查看 PDF 导出设置')
      setDraft(response.config); setBaseline(response.config)
    } catch (cause) { setLoadError(message(cause, '导出设置加载失败')) }
    finally { setLoading(false) }
  }, [])
  useEffect(() => { void load() }, [load])
  useEffect(() => { onDirtyChange?.(dirty) }, [dirty, onDirtyChange])
  function toggle(key: CornerKey, field: PdfExportField) {
    setSuccess(''); setSaveError('')
    setDraft((current) => {
      const selected = current[key].fields
      const fields = selected.includes(field) ? selected.filter((entry) => entry !== field) : selected.length >= 3 ? selected : OPTIONS.map((option) => option.value).filter((entry) => entry === field || selected.includes(entry))
      return { ...current, [key]: { fields } }
    })
  }
  async function save() {
    if (!dirty || saving) return
    setSaving(true); setSaveError(''); setSuccess('')
    try {
      const response = await savePdfExportSettings(draft)
      setDraft(response.config); setBaseline(response.config); setSuccess('系统导出设置已保存，所有用户后续导出都会使用该配置。')
    } catch (cause) { setSaveError(message(cause, '保存 PDF 四角信息失败')) }
    finally { setSaving(false) }
  }
  return <div className="pdf-export-settings-page"><Panel title="四角导出设置" hint="统一设置导出 PDF 票面外留白中的信息。">
    {loading ? <LoadingState message="正在加载导出设置..." /> : loadError ? <ErrorState message={loadError} action={<Button onClick={() => void load()}>重试</Button>} /> : <>
      <div className="pdf-export-settings__toolbar"><SelectField ariaLabel="统一分隔符" disabled={saving} fieldClassName="workbench-export-settings__separator" label="统一分隔符" options={[{ value: '/', label: '斜杠 /' }, { value: '-', label: '横杠 -' }]} sortOptions={false} value={draft.separator} onChange={(separator) => { setSuccess(''); setSaveError(''); setDraft((current) => ({ ...current, separator: separator as PdfCornerSeparator })) }} /><p>每个角最多选择 3 项；未选择的字段不会写入导出 PDF。</p></div>
      <div className="pdf-export-settings__corners">
        {CORNERS.map(([key, label]) => <fieldset data-corner={key} key={key}><legend>{label}<span>{draft[key].fields.length} / 3</span></legend><div className="workbench-export-settings__checks">{OPTIONS.map((option) => { const checked = draft[key].fields.includes(option.value); return <label key={option.value}><input aria-label={`${label} ${option.label}`} checked={checked} disabled={saving || (!checked && draft[key].fields.length >= 3)} type="checkbox" onChange={() => toggle(key, option.value)} /><span>{option.label}</span></label> })}</div></fieldset>)}
      </div>
      <div className="pdf-export-settings__footer"><div>{saveError ? <p className="workbench-recognition-warning" role="alert">{saveError}</p> : null}{success ? <p className="workbench-success" role="status">{success}</p> : null}{!saveError && !success && dirty ? <span>有未保存修改</span> : null}</div><Button disabled={saving || !dirty} variant="primary" onClick={() => void save()}>{saving ? '正在保存…' : '保存导出设置'}</Button></div>
    </>}
  </Panel></div>
}
