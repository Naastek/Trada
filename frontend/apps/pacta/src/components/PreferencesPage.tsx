import { useState } from 'react'
import { PenTool, Save, SlidersHorizontal, Trash2 } from 'lucide-react'
import { ChoiceSelectControl } from '@trada/ui/choiceSelect'
import { Button, TextAction } from '@trada/ui/controls'
import { Field, FileInput, FormActions, FormGrid, SelectField } from '@trada/ui/form'
import { InlineStatus } from '@trada/ui/states'
import { Panel } from '@trada/ui/surfaces'
import { WorkspaceTabsPage, type WorkspaceTab } from '@trada/ui/workspaceTabs'
import { api, ApiError, toast } from '../api'
import { formatPactaDate } from '../utils/format'
import type { PactaCatalog, PactaUserProfile, PersonalSignatureSummary } from '../types'

type PrefTab = 'defaults' | 'signature'

const TABS: readonly WorkspaceTab<PrefTab>[] = [
  { value: 'defaults', label: '常用默认', icon: <SlidersHorizontal size={14} aria-hidden="true" /> },
  { value: 'signature', label: '个人签名', icon: <PenTool size={14} aria-hidden="true" /> },
]

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result || ''))
    reader.onerror = () => reject(new Error('读取图片失败'))
    reader.readAsDataURL(file)
  })
}

export function PreferencesPage({
  catalog,
  preferences,
  signatures,
  onUpdated,
}: {
  catalog: PactaCatalog
  preferences: PactaUserProfile
  signatures: PersonalSignatureSummary[]
  onUpdated: () => void
}) {
  const [tab, setTab] = useState<PrefTab>('defaults')
  const [phone, setPhone] = useState(preferences.phone || '')
  const [defaultGroupId, setDefaultGroupId] = useState(preferences.defaultCustomerGroupId || '')
  const [favoriteWarehouses, setFavoriteWarehouses] = useState<string[]>(preferences.favoriteWarehouseIds || [])
  const [savingDefaults, setSavingDefaults] = useState(false)

  const [sigName, setSigName] = useState(signatures[0]?.name || `${preferences.displayName} 个人签名`)
  const [sigFile, setSigFile] = useState<File | null>(null)
  const [uploadingSig, setUploadingSig] = useState(false)
  const [sigError, setSigError] = useState('')

  const handleSaveDefaults = async () => {
    setSavingDefaults(true)
    try {
      await api.updatePreferences({
        phone: phone.trim(),
        defaultCustomerGroupId: defaultGroupId || null,
        favoriteWarehouseIds: favoriteWarehouses,
      })
      toast('偏好设置已保存')
      onUpdated()
    } catch (cause) {
      toast(cause instanceof ApiError ? cause.message : '保存偏好设置失败', 'error')
    } finally {
      setSavingDefaults(false)
    }
  }

  const handleUploadSignature = async () => {
    if (!sigFile) {
      setSigError('请先选择签名图片文件')
      return
    }
    setUploadingSig(true)
    setSigError('')
    try {
      const imageData = await readFileAsDataUrl(sigFile)
      await api.uploadPersonalSignature({ name: sigName.trim() || undefined, imageData })
      setSigFile(null)
      toast('个人签名已保存并同步至 Folio 印章与签名')
      onUpdated()
    } catch (cause) {
      setSigError(cause instanceof ApiError ? cause.message : '上传签名失败')
    } finally {
      setUploadingSig(false)
    }
  }

  const handleDeleteSignature = async (id: string) => {
    try {
      await api.deletePersonalSignature(id)
      toast('已删除个人签名')
      onUpdated()
    } catch (cause) {
      toast(cause instanceof ApiError ? cause.message : '删除签名失败', 'error')
    }
  }

  return (
    <WorkspaceTabsPage title="偏好设置" label="偏好设置分类" options={TABS} value={tab} onChange={setTab}>
      {tab === 'defaults' ? (
        <Panel title="常用默认偏好">
          <div className="pacta-form-stack">
            <FormGrid>
              <Field
                label="制单经办人电话"
                value={phone}
                onChange={setPhone}
                placeholder="用于《提货委托书》右下角经办人联系电话"
              />
              <SelectField
                label="默认往来集团"
                value={defaultGroupId}
                onChange={setDefaultGroupId}
                options={catalog.groups.map((g) => ({ value: g.id, label: g.name }))}
                emptyLabel="不限默认集团"
              />
            </FormGrid>
            <div className="field">
              <span>常用发货大仓</span>
              <ChoiceSelectControl
                label="常用发货大仓"
                options={catalog.shipFromWarehouses.map((w) => ({ value: w.id, label: w.name }))}
                selectedValues={favoriteWarehouses}
                onSelectedValuesChange={setFavoriteWarehouses}
                allowMultiSelect
                defaultMultiSelect
                allLabel="不限定"
              />
            </div>
            <FormActions>
              <Button
                variant="primary"
                icon={<Save size={14} aria-hidden="true" />}
                loading={savingDefaults}
                onClick={() => void handleSaveDefaults()}
              >
                保存偏好
              </Button>
            </FormActions>
          </div>
        </Panel>
      ) : (
        <Panel title="个人签名">
          <div className="pacta-form-stack">
            {sigError ? <InlineStatus status="error" message={sigError} /> : null}
            {signatures.length > 0 ? (
              <div className="pacta-signature-preview">
                <img src={signatures[0]!.imageUrl} alt={signatures[0]!.name} />
                <div className="pacta-cell-stack">
                  <span className="pacta-cell-primary">{signatures[0]!.name}</span>
                  <span className="pacta-cell-secondary">更新于 {formatPactaDate(signatures[0]!.updatedAt)}</span>
                </div>
                <TextAction
                  danger
                  icon={<Trash2 size={13} aria-hidden="true" />}
                  onClick={() => void handleDeleteSignature(signatures[0]!.id)}
                >
                  移除签名
                </TextAction>
              </div>
            ) : (
              <InlineStatus status="idle" message="尚未上传个人签名" />
            )}
            <FormGrid>
              <Field label="签名名称" value={sigName} onChange={setSigName} />
              <FileInput
                label="上传透明底签名图片"
                file={sigFile}
                placeholder="支持 PNG / WebP / SVG"
                accept="image/png,image/webp,image/svg+xml,image/jpeg"
                onFileSelect={setSigFile}
              />
            </FormGrid>
            <FormActions>
              <Button
                variant="primary"
                loading={uploadingSig}
                onClick={() => void handleUploadSignature()}
              >
                {signatures.length > 0 ? '替换签名' : '保存签名'}
              </Button>
            </FormActions>
          </div>
        </Panel>
      )}
    </WorkspaceTabsPage>
  )
}
