import './signingAssets.css'
import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { FolderPlus, Pencil, RefreshCw, Signature, Stamp, Trash2 } from 'lucide-react'
import { Checkbox } from '@trada/ui/checkbox'
import { ChoiceSelectControl } from '@trada/ui/choiceSelect'
import { Button } from '@trada/ui/controls'
import { Field, FileInput, SearchField, SelectField } from '@trada/ui/form'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import { Modal, ModalActions, Page, Panel, useConfirmDialog } from '@trada/ui/surfaces'
import { createToastDispatcher } from '@trada/ui/toast'
import { folioApi, type FolioRecord } from './api'
import {
  folioSigningAssetsApi,
  signingAssetImageUrl,
  type FolioSigningAsset,
  type FolioSigningAssetFolder,
  type FolioSigningAssetOwner,
  type FolioSigningAssetsPayload,
  type SigningAssetKind,
  type SigningDocumentSide,
} from './signingAssetsApi'

export interface FolioSigningAssetsWorkspaceProps {
  title?: string
  defaultTab?: SigningAssetKind
  sourceApp?: 'folio' | 'formdesk' | 'seal'
  headerActions?: ReactNode
  toastEventName?: string
  onAssetMutated?: () => void
}

const ALL_FOLDER_ID = '__all__'
const UNFILED_FOLDER_ID = '__unfiled__'
const ALL_OWNERS_ID = '__all_owners__'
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

function isOwnEntity(record: FolioRecord): boolean {
  if (record.kind !== 'entities' || record.availability === 'archived') return false
  const usage = record.fields['主体用途']
  return Array.isArray(usage) && usage.includes('我方主体')
}

function entityDisplayName(record: FolioRecord): string {
  const shortName = typeof record.fields['简称'] === 'string' ? record.fields['简称'].trim() : ''
  const fullName = typeof record.fields['全名'] === 'string' ? record.fields['全名'].trim() : ''
  return shortName || fullName || record.code || record.id
}

export function FolioSigningAssetsWorkspace({
  title = '印章与签名',
  defaultTab = 'stamp',
  sourceApp = 'folio',
  headerActions,
  toastEventName,
  onAssetMutated,
}: FolioSigningAssetsWorkspaceProps) {
  const toast = useMemo(
    () => (toastEventName ? createToastDispatcher(toastEventName) : null),
    [toastEventName],
  )
  const notify = useCallback(
    (message: string, tone: 'success' | 'error' = 'success') => {
      if (toast) toast(message, tone)
    },
    [toast],
  )

  const { confirm, confirmDialog } = useConfirmDialog()
  const [payload, setPayload] = useState<FolioSigningAssetsPayload | null>(null)
  const [ownEntities, setOwnEntities] = useState<Array<{ id: string; label: string }>>([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  const [activeTab, setActiveTab] = useState<SigningAssetKind>(defaultTab)
  const [query, setQuery] = useState('')
  const [selectedFolderId, setSelectedFolderId] = useState<string>(ALL_FOLDER_ID)
  const [selectedOwnerId, setSelectedOwnerId] = useState<string>(ALL_OWNERS_ID)

  // Folder modal
  const [folderModalOpen, setFolderModalOpen] = useState(false)
  const [editingFolder, setEditingFolder] = useState<FolioSigningAssetFolder | null>(null)
  const [folderName, setFolderName] = useState('')
  const [folderEntityId, setFolderEntityId] = useState('')

  // Asset create/edit modal
  const [assetModalOpen, setAssetModalOpen] = useState(false)
  const [editingAsset, setEditingAsset] = useState<FolioSigningAsset | null>(null)
  const [draftKind, setDraftKind] = useState<SigningAssetKind>('stamp')
  const [draftName, setDraftName] = useState('')
  const [draftFolderId, setDraftFolderId] = useState('')
  const [draftEntityId, setDraftEntityId] = useState('')
  const [draftOwnerId, setDraftOwnerId] = useState('')
  const [draftRotation, setDraftRotation] = useState('0')
  const [draftSides, setDraftSides] = useState<SigningDocumentSide[]>(['pickup', 'delivery'])
  const [draftIsDefault, setDraftIsDefault] = useState(false)
  const [draftImageData, setDraftImageData] = useState('')
  const [draftFile, setDraftFile] = useState<File | null>(null)
  const [modalError, setModalError] = useState('')

  const load = useCallback(async () => {
    setLoading(true)
    setError('')
    try {
      const [signingData, folioBoot] = await Promise.all([
        folioSigningAssetsApi.list(),
        folioApi.bootstrap().catch(() => null),
      ])
      setPayload(signingData)
      if (folioBoot) {
        setOwnEntities(
          folioBoot.records
            .filter(isOwnEntity)
            .map((record) => ({ id: record.id, label: entityDisplayName(record) }))
            .sort((a, b) => a.label.localeCompare(b.label, 'zh-Hans-CN')),
        )
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : '签章库加载失败，请稍后重试。')
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    void load()
  }, [load])

  const assets = useMemo(() => payload?.assets ?? [], [payload?.assets])
  const folders = useMemo(() => payload?.folders ?? [], [payload?.folders])
  const owners = useMemo(() => payload?.owners ?? [], [payload?.owners])
  const actor = payload?.actor

  const folderNameById = useMemo(
    () => new Map(folders.map((folder) => [folder.id, folder.name])),
    [folders],
  )
  const entityNameById = useMemo(
    () => new Map(ownEntities.map((entity) => [entity.id, entity.label])),
    [ownEntities],
  )
  const ownerNameById = useMemo(() => {
    const map = new Map<string, string>()
    for (const owner of owners) map.set(owner.id, owner.displayName)
    if (actor) map.set(actor.authUserId, actor.displayName)
    return map
  }, [owners, actor])

  const stamps = useMemo(() => assets.filter((a) => a.kind === 'stamp'), [assets])
  const signatures = useMemo(() => assets.filter((a) => a.kind === 'signature'), [assets])

  const folderCounts = useMemo(() => {
    const counts = new Map<string, number>()
    let unfiled = 0
    for (const stamp of stamps) {
      if (stamp.folderId && folderNameById.has(stamp.folderId)) {
        counts.set(stamp.folderId, (counts.get(stamp.folderId) ?? 0) + 1)
      } else {
        unfiled++
      }
    }
    counts.set(UNFILED_FOLDER_ID, unfiled)
    return counts
  }, [stamps, folderNameById])

  const normalizedQuery = query.trim().toLowerCase()

  const visibleStamps = useMemo(
    () =>
      stamps.filter((stamp) => {
        if (selectedFolderId === UNFILED_FOLDER_ID && stamp.folderId && folderNameById.has(stamp.folderId)) {
          return false
        }
        if (
          selectedFolderId !== ALL_FOLDER_ID &&
          selectedFolderId !== UNFILED_FOLDER_ID &&
          stamp.folderId !== selectedFolderId
        ) {
          return false
        }
        if (!normalizedQuery) return true
        const folderLabel = folderNameById.get(stamp.folderId) ?? ''
        const entityLabel = entityNameById.get(stamp.entityId) ?? ''
        return `${stamp.name} ${folderLabel} ${entityLabel}`.toLowerCase().includes(normalizedQuery)
      }),
    [stamps, selectedFolderId, folderNameById, entityNameById, normalizedQuery],
  )

  const visibleSignatures = useMemo(
    () =>
      signatures.filter((sig) => {
        if (selectedOwnerId !== ALL_OWNERS_ID && sig.ownerAuthUserId !== selectedOwnerId) {
          return false
        }
        if (!normalizedQuery) return true
        const ownerLabel = ownerNameById.get(sig.ownerAuthUserId) ?? sig.ownerAuthUserId
        return `${sig.name} ${ownerLabel}`.toLowerCase().includes(normalizedQuery)
      }),
    [signatures, selectedOwnerId, ownerNameById, normalizedQuery],
  )

  const canManageAsset = useCallback(
    (asset: FolioSigningAsset): boolean => {
      if (!actor || actor.readonlyPreview) return false
      if (asset.kind === 'stamp') return actor.canEditStamps
      return actor.isPlatformAdmin || asset.ownerAuthUserId === actor.authUserId
    },
    [actor],
  )

  function openNewFolderModal() {
    setEditingFolder(null)
    setFolderName('')
    setFolderEntityId('')
    setModalError('')
    setFolderModalOpen(true)
  }

  function openEditFolderModal(folder: FolioSigningAssetFolder) {
    setEditingFolder(folder)
    setFolderName(folder.name)
    setFolderEntityId(folder.entityId ?? '')
    setModalError('')
    setFolderModalOpen(true)
  }

  async function handleSaveFolder() {
    if (!folderName.trim()) {
      setModalError('请输入文件夹名称。')
      return
    }
    setSaving(true)
    setModalError('')
    try {
      if (editingFolder) {
        await folioSigningAssetsApi.updateFolder(editingFolder.id, {
          name: folderName.trim(),
          entityId: folderEntityId || null,
        })
        notify('文件夹已更新')
      } else {
        await folioSigningAssetsApi.createFolder({
          name: folderName.trim(),
          entityId: folderEntityId || null,
        })
        notify('文件夹已创建')
      }
      setFolderModalOpen(false)
      await load()
      onAssetMutated?.()
    } catch (cause) {
      setModalError(cause instanceof Error ? cause.message : '文件夹保存失败')
    } finally {
      setSaving(false)
    }
  }

  function openCreateAssetModal(kind: SigningAssetKind) {
    setEditingAsset(null)
    setDraftKind(kind)
    setDraftName('')
    setDraftFolderId(
      kind === 'stamp' && selectedFolderId !== ALL_FOLDER_ID && selectedFolderId !== UNFILED_FOLDER_ID
        ? selectedFolderId
        : '',
    )
    setDraftEntityId('')
    setDraftOwnerId(kind === 'signature' ? (actor?.authUserId ?? '') : '')
    setDraftRotation('0')
    setDraftSides(['pickup', 'delivery'])
    setDraftIsDefault(false)
    setDraftImageData('')
    setDraftFile(null)
    setModalError('')
    setAssetModalOpen(true)
  }

  function openEditAssetModal(asset: FolioSigningAsset) {
    setEditingAsset(asset)
    setDraftKind(asset.kind)
    setDraftName(asset.name)
    setDraftFolderId(asset.folderId)
    setDraftEntityId(asset.entityId)
    setDraftOwnerId(asset.ownerAuthUserId)
    setDraftRotation(String(asset.defaultRotation ?? 0))
    setDraftSides(asset.documentSides.length > 0 ? asset.documentSides : ['pickup', 'delivery'])
    setDraftIsDefault(asset.isDefault)
    setDraftImageData('')
    setDraftFile(null)
    setModalError('')
    setAssetModalOpen(true)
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
        setDraftName(file.name.replace(/\.[^.]+$/, ''))
      }
      setModalError('')
    } catch (cause) {
      setModalError(cause instanceof Error ? cause.message : '读取图片失败')
    }
  }

  function toggleDocumentSide(side: SigningDocumentSide) {
    setDraftSides((current) => {
      if (current.includes(side)) {
        const next = current.filter((item) => item !== side)
        return next.length > 0 ? next : current
      }
      return [...current, side]
    })
  }

  async function handleSaveAsset() {
    if (!draftName.trim()) {
      setModalError(draftKind === 'signature' ? '请输入签名名称。' : '请输入印章名称。')
      return
    }
    if (!editingAsset && !draftImageData) {
      setModalError('请上传签章图片。')
      return
    }
    setSaving(true)
    setModalError('')
    try {
      if (editingAsset) {
        await folioSigningAssetsApi.updateAsset(editingAsset.id, {
          name: draftName.trim(),
          folderId: draftKind === 'stamp' ? draftFolderId : '',
          entityId: draftKind === 'stamp' ? draftEntityId : '',
          ownerAuthUserId: draftKind === 'signature' && actor?.isPlatformAdmin ? draftOwnerId : undefined,
          defaultRotation: Number(draftRotation) || 0,
          documentSides: draftSides,
          isDefault: draftIsDefault,
        })
        notify(draftKind === 'signature' ? '签名信息已更新' : '印章信息已更新')
      } else {
        await folioSigningAssetsApi.createAsset({
          kind: draftKind,
          name: draftName.trim(),
          imageData: draftImageData,
          folderId: draftKind === 'stamp' ? draftFolderId : '',
          entityId: draftKind === 'stamp' ? draftEntityId : '',
          ownerAuthUserId: draftKind === 'signature' ? draftOwnerId : '',
          defaultRotation: Number(draftRotation) || 0,
          documentSides: draftSides,
          isDefault: draftIsDefault,
          sourceApp,
        })
        notify(draftKind === 'signature' ? '签名已添加到 Folio 核心库' : '印章已添加到 Folio 核心库')
      }
      setAssetModalOpen(false)
      await load()
      onAssetMutated?.()
    } catch (cause) {
      setModalError(cause instanceof Error ? cause.message : '保存失败，请重试。')
    } finally {
      setSaving(false)
    }
  }

  async function handleReplaceAssetFile(target: FolioSigningAsset, file: File | null | undefined) {
    if (!file) return
    setSaving(true)
    try {
      const imageData = await readFileAsDataUrl(file)
      await folioSigningAssetsApi.replaceAssetImage(target.id, { imageData })
      notify('图片版本已替换')
      await load()
      onAssetMutated?.()
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : '图片替换失败', 'error')
    } finally {
      setSaving(false)
    }
  }

  async function handleDeleteAsset(asset: FolioSigningAsset) {
    const ok = await confirm({
      title: asset.kind === 'signature' ? '删除签名' : '删除印章',
      message: `确定要从 Folio 核心库中删除「${asset.name}」吗？`,
      impact: ['删除后制单与用印工作台将无法再选用该签章。'],
      confirmLabel: '确认删除',
    })
    if (!ok) return
    setSaving(true)
    try {
      await folioSigningAssetsApi.deleteAsset(asset.id)
      notify('已删除')
      await load()
      onAssetMutated?.()
    } catch (cause) {
      notify(cause instanceof Error ? cause.message : '删除失败', 'error')
    } finally {
      setSaving(false)
    }
  }

  const ownerFilterOptions = useMemo(() => {
    const unique = new Map<string, FolioSigningAssetOwner>()
    for (const owner of owners) unique.set(owner.id, owner)
    for (const sig of signatures) {
      if (sig.ownerAuthUserId && !unique.has(sig.ownerAuthUserId)) {
        unique.set(sig.ownerAuthUserId, {
          id: sig.ownerAuthUserId,
          displayName: ownerNameById.get(sig.ownerAuthUserId) ?? sig.ownerAuthUserId,
        })
      }
    }
    return [
      { value: ALL_OWNERS_ID, label: `全部成员（${signatures.length}）` },
      ...Array.from(unique.values())
        .sort((a, b) => a.displayName.localeCompare(b.displayName, 'zh-Hans-CN'))
        .map((owner) => ({ value: owner.id, label: owner.displayName })),
    ]
  }, [owners, signatures, ownerNameById])

  if (loading && !payload) {
    return (
      <Page title={title} action={headerActions}>
        <LoadingState message="正在加载 Folio 签章库…" />
      </Page>
    )
  }

  if (error && !payload) {
    return (
      <Page title={title} action={headerActions}>
        <ErrorState message={error} action={<Button onClick={() => void load()}>重试</Button>} />
      </Page>
    )
  }

  return (
    <Page
      title={title}
      action={
        <>
          {headerActions}
          <Button disabled={loading || saving} icon={<RefreshCw size={14} />} onClick={() => void load()}>
            刷新
          </Button>
          {actor?.canEditStamps && !actor.readonlyPreview ? (
            <>
              <Button disabled={saving} icon={<FolderPlus size={14} />} onClick={openNewFolderModal}>
                新增文件夹
              </Button>
              <Button disabled={saving} icon={<Stamp size={14} />} onClick={() => openCreateAssetModal('stamp')}>
                新增印章
              </Button>
            </>
          ) : null}
          {!actor?.readonlyPreview ? (
            <Button
              disabled={saving}
              icon={<Signature size={14} />}
              variant="primary"
              onClick={() => openCreateAssetModal('signature')}
            >
              新增签名
            </Button>
          ) : null}
        </>
      }
    >
      <div className="folio-signing-workspace">
        <div className="folio-signing-toolbar" role="toolbar" aria-label="签章筛选与切换">
          <div className="folio-signing-tabs" role="tablist" aria-label="签章分类">
            <button
              aria-selected={activeTab === 'stamp'}
              className={`folio-signing-tab ${activeTab === 'stamp' ? 'folio-signing-tab--active' : ''}`}
              role="tab"
              type="button"
              onClick={() => setActiveTab('stamp')}
            >
              <Stamp size={14} />
              <span>公共印章（{stamps.length}）</span>
            </button>
            <button
              aria-selected={activeTab === 'signature'}
              className={`folio-signing-tab ${activeTab === 'signature' ? 'folio-signing-tab--active' : ''}`}
              role="tab"
              type="button"
              onClick={() => setActiveTab('signature')}
            >
              <Signature size={14} />
              <span>{actor?.isPlatformAdmin ? `全员签名（${signatures.length}）` : `我的签名（${signatures.length}）`}</span>
            </button>
          </div>

          <div className="folio-signing-toolbar__controls">
            {activeTab === 'signature' && actor?.isPlatformAdmin ? (
              <ChoiceSelectControl
                ariaLabel="按成员筛选签名"
                label="成员"
                options={ownerFilterOptions}
                rootClassName="folio-signing-owner-filter"
                selectedValues={[selectedOwnerId]}
                showEmptyOption={false}
                sortOptions={false}
                onSelectedValuesChange={(values) => {
                  if (values[0]) setSelectedOwnerId(values[0])
                }}
              />
            ) : null}
            <SearchField
              ariaLabel="搜索印章或签名"
              clearable
              placeholder={activeTab === 'stamp' ? '搜索印章名称、文件夹或主体…' : '搜索签名名称或成员…'}
              size="compact"
              value={query}
              onValueChange={setQuery}
            />
          </div>
        </div>

        {activeTab === 'stamp' ? (
          <div className="folio-signing-layout">
            <Panel title="印章文件夹">
              <div className="folio-signing-folder-list">
                <button
                  className={`folio-signing-folder-btn ${selectedFolderId === ALL_FOLDER_ID ? 'folio-signing-folder-btn--active' : ''}`}
                  type="button"
                  onClick={() => setSelectedFolderId(ALL_FOLDER_ID)}
                >
                  <span>全部印章</span>
                  <span>{stamps.length}</span>
                </button>
                {folders.map((folder) => (
                  <div className="folio-signing-folder-row" key={folder.id}>
                    <button
                      className={`folio-signing-folder-btn ${selectedFolderId === folder.id ? 'folio-signing-folder-btn--active' : ''}`}
                      type="button"
                      onClick={() => setSelectedFolderId(folder.id)}
                    >
                      <span>{folder.name}</span>
                      <span>{folderCounts.get(folder.id) ?? 0}</span>
                    </button>
                    {actor?.canEditStamps && !actor.readonlyPreview ? (
                      <button
                        aria-label={`编辑文件夹 ${folder.name}`}
                        className="folio-signing-folder-edit"
                        type="button"
                        onClick={() => openEditFolderModal(folder)}
                      >
                        <Pencil size={12} />
                      </button>
                    ) : null}
                  </div>
                ))}
                <button
                  className={`folio-signing-folder-btn ${selectedFolderId === UNFILED_FOLDER_ID ? 'folio-signing-folder-btn--active' : ''}`}
                  type="button"
                  onClick={() => setSelectedFolderId(UNFILED_FOLDER_ID)}
                >
                  <span>未分类</span>
                  <span>{folderCounts.get(UNFILED_FOLDER_ID) ?? 0}</span>
                </button>
              </div>
            </Panel>

            <Panel title="公共印章（制单与用印共用）">
              {visibleStamps.length === 0 ? (
                <EmptyState
                  title="暂无印章"
                  message="公共印章在 Folio 核心库统一维护，制单与用印工作台将同步调用。"
                />
              ) : (
                <div className="folio-signing-grid">
                  {visibleStamps.map((asset) => {
                    const editable = canManageAsset(asset)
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
                          {asset.folderId && folderNameById.has(asset.folderId) ? (
                            <span className="folio-signing-badge">{folderNameById.get(asset.folderId)}</span>
                          ) : null}
                          {asset.entityId ? (
                            <span className="folio-signing-badge">
                              我方主体：{entityNameById.get(asset.entityId) ?? asset.entityId}
                            </span>
                          ) : null}
                          <span className="folio-signing-badge">
                            {asset.documentSides.map((s) => (s === 'pickup' ? '提货单' : '送货单')).join(' / ')}
                          </span>
                        </div>
                        {editable ? (
                          <div className="folio-signing-card-actions">
                            <Button disabled={saving} icon={<Pencil size={12} />} onClick={() => openEditAssetModal(asset)}>
                              编辑
                            </Button>
                            <FileInput
                              accept="image/png,image/jpeg,image/webp"
                              buttonLabel="换图"
                              className="folio-signing-replace-file-input"
                              disabled={saving}
                              label={`替换 ${asset.name} 图片`}
                              placeholder=""
                              onFileSelect={(file) => void handleReplaceAssetFile(asset, file)}
                            />
                            <Button
                              disabled={saving}
                              icon={<Trash2 size={12} />}
                              variant="danger"
                              onClick={() => void handleDeleteAsset(asset)}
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
            </Panel>
          </div>
        ) : (
          <Panel title={actor?.isPlatformAdmin ? '全员个人签名（按 PassAuth 账号归属）' : '我的个人签名（制单与用印共用）'}>
            {actor?.readonlyPreview ? (
              <EmptyState title="只读模拟受限" message="私人签名不可在模拟中查看。" />
            ) : visibleSignatures.length === 0 ? (
              <EmptyState
                title="暂无个人签名"
                message="上传你的个人签名后，制单台与用印工作台将自动同步显示。"
              />
            ) : (
              <div className="folio-signing-grid">
                {visibleSignatures.map((asset) => {
                  const editable = canManageAsset(asset)
                  const ownerLabel = ownerNameById.get(asset.ownerAuthUserId) ?? asset.ownerAuthUserId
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
                        <span className="folio-signing-badge">归属：{ownerLabel || '本人'}</span>
                        <span className="folio-signing-badge">
                          {asset.documentSides.map((s) => (s === 'pickup' ? '提货单' : '送货单')).join(' / ')}
                        </span>
                      </div>
                      {editable ? (
                        <div className="folio-signing-card-actions">
                          <Button disabled={saving} icon={<Pencil size={12} />} onClick={() => openEditAssetModal(asset)}>
                            编辑
                          </Button>
                          <FileInput
                            accept="image/png,image/jpeg,image/webp"
                            buttonLabel="换图"
                            className="folio-signing-replace-file-input"
                            disabled={saving}
                            label={`替换 ${asset.name} 图片`}
                            placeholder=""
                            onFileSelect={(file) => void handleReplaceAssetFile(asset, file)}
                          />
                          <Button
                            disabled={saving}
                            icon={<Trash2 size={12} />}
                            variant="danger"
                            onClick={() => void handleDeleteAsset(asset)}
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
          </Panel>
        )}
      </div>

      <Modal
        open={folderModalOpen}
        title={editingFolder ? '编辑印章文件夹' : '新增印章文件夹'}
        onClose={() => { if (!saving) setFolderModalOpen(false) }}
      >
        <div className="folio-signing-form">
          <Field
            label="文件夹名称"
            placeholder="例如：亚太公司"
            required
            value={folderName}
            onChange={setFolderName}
          />
          {ownEntities.length > 0 ? (
            <SelectField
              ariaLabel="关联我方主体（可选）"
              emptyLabel="不绑定主体"
              label="关联我方主体（可选）"
              options={ownEntities.map((e) => ({ value: e.id, label: e.label }))}
              value={folderEntityId}
              onChange={setFolderEntityId}
            />
          ) : null}
          {modalError ? <ErrorState message={modalError} /> : null}
          <ModalActions align="end">
            <Button disabled={saving} onClick={() => setFolderModalOpen(false)}>取消</Button>
            <Button disabled={saving} loading={saving} variant="primary" onClick={() => void handleSaveFolder()}>
              保存
            </Button>
          </ModalActions>
        </div>
      </Modal>

      <Modal
        open={assetModalOpen}
        title={editingAsset
          ? (draftKind === 'signature' ? '编辑个人签名' : '编辑公共印章')
          : (draftKind === 'signature' ? '新增个人签名' : '新增公共印章')}
        onClose={() => { if (!saving) setAssetModalOpen(false) }}
      >
        <div className="folio-signing-form">
          <Field
            label={draftKind === 'signature' ? '签名名称' : '印章名称'}
            placeholder={draftKind === 'signature' ? '例如：张三签名' : '例如：亚太合同章'}
            required
            value={draftName}
            onChange={setDraftName}
          />

          {!editingAsset ? (
            <div>
              <FileInput
                accept="image/png,image/jpeg,image/webp"
                disabled={saving}
                file={draftFile}
                formats={['PNG', 'JPG', 'WEBP']}
                instruction="选择、拖拽或粘贴签章图片"
                label="签章图片"
                placeholder="尚未选择图片"
                onFileSelect={(file) => void handleFileSelect(file)}
              />
              {draftImageData ? (
                <div className="folio-signing-upload-preview" style={{ marginTop: 10 }}>
                  <img alt="预览" src={draftImageData} />
                </div>
              ) : null}
            </div>
          ) : null}

          {draftKind === 'stamp' ? (
            <>
              <SelectField
                ariaLabel="所属文件夹"
                emptyLabel="未分类"
                label="所属文件夹（用印分类）"
                options={folders.map((folder) => ({ value: folder.id, label: folder.name }))}
                value={draftFolderId}
                onChange={setDraftFolderId}
              />
              {ownEntities.length > 0 ? (
                <SelectField
                  ariaLabel="关联我方主体"
                  emptyLabel="不限主体（通用）"
                  label="关联我方主体（制单自动匹配抬头）"
                  options={ownEntities.map((entity) => ({ value: entity.id, label: entity.label }))}
                  value={draftEntityId}
                  onChange={setDraftEntityId}
                />
              ) : null}
            </>
          ) : actor?.isPlatformAdmin && owners.length > 0 ? (
            <SelectField
              ariaLabel="归属成员"
              label="归属成员（PassAuth 账号）"
              options={owners.map((owner) => ({ value: owner.id, label: owner.displayName }))}
              showEmptyOption={false}
              value={draftOwnerId}
              onChange={setDraftOwnerId}
            />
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

          <div className="folio-signing-sides">
            <span>制单适用单据：</span>
            <Checkbox
              ariaLabel="适用提货单"
              checked={draftSides.includes('pickup')}
              size="compact"
              onCheckedChange={() => toggleDocumentSide('pickup')}
            >
              提货单
            </Checkbox>
            <Checkbox
              ariaLabel="适用送货单"
              checked={draftSides.includes('delivery')}
              size="compact"
              onCheckedChange={() => toggleDocumentSide('delivery')}
            >
              送货单
            </Checkbox>
            <Checkbox
              ariaLabel="设为默认签章"
              checked={draftIsDefault}
              size="compact"
              onCheckedChange={(checked) => setDraftIsDefault(Boolean(checked))}
            >
              设为默认
            </Checkbox>
          </div>

          {modalError ? <ErrorState message={modalError} /> : null}
          <ModalActions align="end">
            <Button disabled={saving} onClick={() => setAssetModalOpen(false)}>取消</Button>
            <Button disabled={saving} loading={saving} variant="primary" onClick={() => void handleSaveAsset()}>
              保存
            </Button>
          </ModalActions>
        </div>
      </Modal>

      {confirmDialog}
    </Page>
  )
}
