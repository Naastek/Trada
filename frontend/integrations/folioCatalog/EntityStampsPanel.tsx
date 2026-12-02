import './signingAssets.css'
import { useCallback, useEffect, useMemo, useState } from 'react'
import { Pencil, Plus, Stamp, Trash2 } from 'lucide-react'
import { isReadOnlyPreviewActive } from '@trada/shared/browserTransport'
import { Checkbox } from '@trada/ui/checkbox'
import { Button } from '@trada/ui/controls'
import { Field, FileInput, SelectField } from '@trada/ui/form'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import { Modal, ModalActions, useConfirmDialog } from '@trada/ui/surfaces'
import type { FolioRecord } from './api'
import { isOwnEntityFields } from './entityRoleRules'
import {
  effectiveStampType,
  folioSigningAssetsApi,
  folioSigningAssetsPayloadCache,
  inferStampTypeFromName,
  signingAssetImageUrl,
  STAMP_TYPE_OPTIONS,
  stampTypeLabel,
  type FolioSigningAsset,
  type FolioSigningAssetsPayload,
  type SigningDocumentSide,
  type SigningStampType,
} from './signingAssetsApi'

const ROTATION_OPTIONS = [
  { value: '0', label: '0°（默认）' },
  { value: '90', label: '90°' },
  { value: '180', label: '180°' },
  { value: '270', label: '270°' },
]

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () => resolve(String(reader.result ?? ''))
    reader.onerror = () => reject(new Error('读取图片失败'))
    reader.readAsDataURL(file)
  })
}

export function isOwnEntityRecord(record: FolioRecord | null | undefined): boolean {
  if (!record || record.kind !== 'entities') return false
  return isOwnEntityFields(record.fields)
}

export function EntityStampsPanel({
  entity,
  onSaved,
}: {
  entity: FolioRecord
  onSaved?: (message: string) => void
}) {
  const readonlyPreview = isReadOnlyPreviewActive()
  const { confirm, confirmDialog } = useConfirmDialog()
  const readUsablePayload = () => {
    const cached = folioSigningAssetsPayloadCache.read()
    return cached && Array.isArray(cached.assets) ? cached : null
  }
  const [payload, setPayload] = useState<FolioSigningAssetsPayload | null>(() => readUsablePayload())
  const [loading, setLoading] = useState(() => !readUsablePayload())
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  const [modalOpen, setModalOpen] = useState(false)
  const [editing, setEditing] = useState<FolioSigningAsset | null>(null)
  const [draftName, setDraftName] = useState('')
  const [draftStampType, setDraftStampType] = useState<Exclude<SigningStampType, ''>>('shipping')
  const [draftRotation, setDraftRotation] = useState('0')
  const [draftSides, setDraftSides] = useState<SigningDocumentSide[]>(['pickup', 'delivery'])
  const [draftIsDefault, setDraftIsDefault] = useState(false)
  const [draftImageData, setDraftImageData] = useState('')
  const [draftFile, setDraftFile] = useState<File | null>(null)
  const [modalError, setModalError] = useState('')

  const entityShortName =
    (typeof entity.fields['简称'] === 'string' && entity.fields['简称'].trim()) ||
    (typeof entity.fields['全名'] === 'string' && entity.fields['全名'].trim()) ||
    entity.code ||
    entity.id

  const load = useCallback(async () => {
    const cached = folioSigningAssetsPayloadCache.read()
    const hasCached = Boolean(cached && Array.isArray(cached.assets))
    if (!hasCached) setLoading(true)
    setError('')
    try {
      const data = await folioSigningAssetsApi.list()
      setPayload(data)
    } catch (cause) {
      if (!hasCached) setError(cause instanceof Error ? cause.message : '主体印章加载失败，请重试。')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load, entity.id])

  const stamps = useMemo(
    () => (payload?.assets ?? []).filter((asset) => asset.kind === 'stamp' && asset.entityId === entity.id),
    [payload?.assets, entity.id],
  )
  const canEdit = Boolean(payload?.actor.canEditStamps && !payload?.actor.readonlyPreview && !readonlyPreview)

  function openCreate() {
    setEditing(null)
    setDraftName(`${entityShortName} 发货专用章`)
    setDraftStampType('shipping')
    setDraftRotation('0')
    setDraftSides(['pickup', 'delivery'])
    setDraftIsDefault(false)
    setDraftImageData('')
    setDraftFile(null)
    setModalError('')
    setModalOpen(true)
  }

  function openEdit(asset: FolioSigningAsset) {
    const resolvedType = effectiveStampType(asset)
    setEditing(asset)
    setDraftName(asset.name)
    setDraftStampType(resolvedType)
    setDraftRotation(String(asset.defaultRotation ?? 0))
    setDraftSides(
      resolvedType === 'shipping'
        ? (asset.documentSides.length > 0 ? asset.documentSides : ['pickup', 'delivery'])
        : [],
    )
    setDraftIsDefault(asset.isDefault)
    setDraftImageData('')
    setDraftFile(null)
    setModalError('')
    setModalOpen(true)
  }

  async function handleFileSelect(file: File | null | undefined) {
    if (!file) {
      setDraftFile(null)
      setDraftImageData('')
      return
    }
    if (!['image/png', 'image/jpeg', 'image/webp'].includes(file.type)) {
      setModalError('仅支持 PNG、JPG、WEBP 图片。')
      return
    }
    try {
      const dataUrl = await readFileAsDataUrl(file)
      setDraftFile(file)
      setDraftImageData(dataUrl)
      if (!draftName.trim()) {
        const inferredName = file.name.replace(/\.[^.]+$/, '')
        setDraftName(inferredName)
        const inferredType = inferStampTypeFromName(inferredName)
        setDraftStampType(inferredType)
        setDraftSides(inferredType === 'shipping' ? ['pickup', 'delivery'] : [])
      }
      setModalError('')
    } catch (cause) {
      setModalError(cause instanceof Error ? cause.message : '读取图片失败')
    }
  }

  function handleStampTypeChange(next: string) {
    const nextType = (next || 'other') as Exclude<SigningStampType, ''>
    setDraftStampType(nextType)
    if (nextType === 'shipping') {
      setDraftSides((current) => (current.length > 0 ? current : ['pickup', 'delivery']))
    } else {
      setDraftSides([])
    }
  }

  function toggleSide(side: SigningDocumentSide) {
    setDraftSides((current) => {
      if (current.includes(side)) {
        const next = current.filter((item) => item !== side)
        return next.length > 0 ? next : current
      }
      return [...current, side]
    })
  }

  async function handleSave() {
    if (!draftName.trim()) {
      setModalError('请输入印章名称。')
      return
    }
    if (!editing && !draftImageData) {
      setModalError('请上传印章图片。')
      return
    }
    setSaving(true)
    setModalError('')
    try {
      const sides: SigningDocumentSide[] = draftStampType === 'shipping' ? draftSides : []
      if (editing) {
        await folioSigningAssetsApi.updateAsset(editing.id, {
          name: draftName.trim(),
          stampType: draftStampType,
          entityId: entity.id,
          defaultRotation: Number(draftRotation) || 0,
          documentSides: sides,
          isDefault: draftIsDefault,
        })
        onSaved?.('印章信息已更新')
      } else {
        await folioSigningAssetsApi.createAsset({
          kind: 'stamp',
          stampType: draftStampType,
          name: draftName.trim(),
          entityId: entity.id,
          imageData: draftImageData,
          defaultRotation: Number(draftRotation) || 0,
          documentSides: sides,
          isDefault: draftIsDefault,
          sourceApp: 'folio',
        })
        onSaved?.('印章已添加到主体名下')
      }
      setModalOpen(false)
      await load()
    } catch (cause) {
      setModalError(cause instanceof Error ? cause.message : '印章保存失败，请重试。')
    } finally {
      setSaving(false)
    }
  }

  async function handleReplaceFile(asset: FolioSigningAsset, file: File | null | undefined) {
    if (!file) return
    setSaving(true)
    try {
      const imageData = await readFileAsDataUrl(file)
      await folioSigningAssetsApi.replaceAssetImage(asset.id, { imageData })
      onSaved?.('印章图片已更新')
      await load()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '换图失败，请重试。')
    } finally {
      setSaving(false)
    }
  }

  async function handleDelete(asset: FolioSigningAsset) {
    const ok = await confirm({
      title: '删除印章',
      message: `确定要删除「${asset.name}」吗？`,
      impact: ['删除后，用印与制单工作台将不再显示该印章。'],
      confirmLabel: '确认删除',
    })
    if (!ok) return
    setSaving(true)
    try {
      await folioSigningAssetsApi.deleteAsset(asset.id)
      onSaved?.('印章已删除')
      await load()
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '删除失败，请重试。')
    } finally {
      setSaving(false)
    }
  }

  if (loading && !payload) {
    return <LoadingState message="正在加载主体名下印章…" />
  }

  return (
    <div className="folio-entity-stamps">
      <div className="folio-entity-stamps__header">
        <div>
          <strong>{entityShortName} 名下印章（{stamps.length}）</strong>
          <p className="muted">此处维护的所有印章统一供 Seal 用印与 FormDesk 制单调用；制单台仅自动匹配「发货专用章」。</p>
        </div>
        {canEdit ? (
          <Button disabled={saving} icon={<Plus size={14} />} variant="primary" onClick={openCreate}>
            新增印章
          </Button>
        ) : null}
      </div>

      {error ? <ErrorState message={error} action={<Button onClick={() => void load()}>重试</Button>} /> : null}

      {stamps.length === 0 ? (
        <EmptyState
          title="该主体暂未绑定印章"
          message="点击「新增印章」上传该主体的发货专用章、公章或合同专用章。"
        />
      ) : (
        <div className="folio-signing-grid">
          {stamps.map((asset) => {
            const stampType = effectiveStampType(asset)
            return (
              <article className="folio-signing-card" key={asset.id}>
                <div className="folio-signing-preview">
                  <img
                    alt={asset.name}
                    src={signingAssetImageUrl(asset.id, asset.imageHash)}
                    style={asset.defaultRotation ? { transform: `rotate(${asset.defaultRotation}deg)` } : undefined}
                  />
                </div>
                <div className="folio-signing-card-title">
                  <span>{asset.name}</span>
                  {asset.isDefault ? <span className="folio-signing-badge folio-signing-badge--default">默认</span> : null}
                </div>
                <div className="folio-signing-meta">
                  <span className={`folio-signing-badge ${stampType === 'shipping' ? 'folio-signing-badge--shipping' : ''}`}>
                    {stampTypeLabel(stampType)}
                  </span>
                  <span className="folio-signing-badge">
                    {stampType === 'shipping' && asset.documentSides.length > 0
                      ? `用印 + 制单（${asset.documentSides.map((s) => (s === 'pickup' ? '提货单' : '送货单')).join(' / ')}）`
                      : '仅用印'}
                  </span>
                </div>
                {canEdit ? (
                  <div className="folio-signing-card-actions">
                    <Button disabled={saving} icon={<Pencil size={12} />} onClick={() => openEdit(asset)}>
                      编辑
                    </Button>
                    <FileInput
                      accept="image/png,image/jpeg,image/webp"
                      buttonLabel="更换图片"
                      className="folio-signing-replace-file-input"
                      disabled={saving}
                      label={`替换 ${asset.name} 图片`}
                      placeholder=""
                      onFileSelect={(file) => void handleReplaceFile(asset, file)}
                    />
                    <Button
                      disabled={saving}
                      icon={<Trash2 size={12} />}
                      variant="danger"
                      onClick={() => void handleDelete(asset)}
                    >
                      删除
                    </Button>
                  </div>
                ) : null}
              </article>
            )
          })}
        </div>
      )}

      <Modal
        open={modalOpen}
        title={editing ? '编辑主体印章' : `为「${entityShortName}」新增印章`}
        onClose={() => { if (!saving) setModalOpen(false) }}
      >
        <div className="folio-signing-form">
          <Field
            label="印章名称"
            placeholder={`例如：${entityShortName} 发货专用章`}
            required
            value={draftName}
            onChange={setDraftName}
          />
          <SelectField
            ariaLabel="印章类型"
            label="印章类型"
            options={STAMP_TYPE_OPTIONS}
            showEmptyOption={false}
            sortOptions={false}
            value={draftStampType}
            onChange={handleStampTypeChange}
          />
          {!editing ? (
            <div>
              <FileInput
                accept="image/png,image/jpeg,image/webp"
                disabled={saving}
                file={draftFile}
                formats={['PNG', 'JPG', 'WEBP']}
                instruction="选择、拖拽或粘贴图片"
                label="印章图片"
                placeholder="未选择图片"
                onFileSelect={(file) => void handleFileSelect(file)}
              />
              {draftImageData ? (
                <div className="folio-signing-upload-preview" style={{ marginTop: 10 }}>
                  <img alt="预览" src={draftImageData} />
                </div>
              ) : null}
            </div>
          ) : null}
          <SelectField
            ariaLabel="默认旋转角度"
            label="默认旋转角度"
            options={ROTATION_OPTIONS}
            showEmptyOption={false}
            sortOptions={false}
            value={draftRotation}
            onChange={setDraftRotation}
          />
          {draftStampType === 'shipping' ? (
            <div className="folio-signing-sides">
              <span>制单适用单据：</span>
              <Checkbox
                ariaLabel="适用提货单"
                checked={draftSides.includes('pickup')}
                size="compact"
                onCheckedChange={() => toggleSide('pickup')}
              >
                提货单
              </Checkbox>
              <Checkbox
                ariaLabel="适用送货单"
                checked={draftSides.includes('delivery')}
                size="compact"
                onCheckedChange={() => toggleSide('delivery')}
              >
                送货单
              </Checkbox>
              <Checkbox
                ariaLabel="设为默认发货章"
                checked={draftIsDefault}
                size="compact"
                onCheckedChange={(checked) => setDraftIsDefault(Boolean(checked))}
              >
                设为默认
              </Checkbox>
            </div>
          ) : (
            <p className="muted" style={{ margin: 0, fontSize: 12 }}>
              <Stamp size={12} style={{ verticalAlign: '-2px', marginRight: 4 }} />
              非发货专用章仅在 Seal 用印调用，不会出现在 FormDesk 制单台。
            </p>
          )}
          {modalError ? <ErrorState message={modalError} /> : null}
          <ModalActions align="end">
            <Button disabled={saving} onClick={() => setModalOpen(false)}>取消</Button>
            <Button disabled={saving} loading={saving} variant="primary" onClick={() => void handleSave()}>
              保存
            </Button>
          </ModalActions>
        </div>
      </Modal>
      {confirmDialog}
    </div>
  )
}
