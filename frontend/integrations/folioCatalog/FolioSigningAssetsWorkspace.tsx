import { createSessionSwrCache } from './sessionDataCache'
import './signingAssets.css'
import { useCallback, useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react'
import { LayoutGrid, Pencil, Plus, RefreshCw, Signature, Stamp, Table2, Trash2 } from 'lucide-react'
import { Checkbox } from '@trada/ui/checkbox'
import { Button, SegmentedControl, TextAction } from '@trada/ui/controls'
import { Field, FileInput, SearchField, SelectField } from '@trada/ui/form'
import { TableActions } from '@trada/ui/layout'
import { ScrollArea } from '@trada/ui/scrollArea'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import { Modal, ModalActions, Page, Panel, useConfirmDialog } from '@trada/ui/surfaces'
import {
  DataTableColumnGroup,
  TableEmptyState,
  TableFilterHeader,
  TableFilterOptions,
  type DataTableColumnSpec,
} from '@trada/ui/table'
import { createToastDispatcher } from '@trada/ui/toast'
import { ApiError, FOLIO_SESSION_EXPIRED_EVENT, folioApi, type FolioRecord } from './api'
import {
  effectiveStampType,
  folioSigningAssetsApi,
  folioSigningAssetsPayloadCache,
  inferStampTypeFromName,
  signingAssetImageUrl,
  STAMP_TYPE_OPTIONS,
  stampTypeLabel,
  type FolioSigningAsset,
  type FolioSigningAssetOwner,
  type FolioSigningAssetsPayload,
  type SigningAssetKind,
  type SigningDocumentSide,
  type SigningStampType,
} from './signingAssetsApi'

export interface FolioSigningAssetsWorkspaceProps {
  title?: string
  defaultTab?: SigningAssetKind
  sourceApp?: 'folio' | 'formdesk' | 'seal' | 'pacta'
  headerActions?: ReactNode
  toastEventName?: string
  onAssetMutated?: () => void
}

type ViewMode = 'table' | 'cards'
type StampScopeFilter = '' | 'both' | 'seal-only'
type SignatureBindFilter = '' | 'bound' | 'unbound'

const UNBOUND_ENTITY_FILTER = '__unbound__'
const ROTATION_OPTIONS = [
  { value: '0', label: '0°（默认）' },
  { value: '90', label: '90°' },
  { value: '180', label: '180°' },
  { value: '270', label: '270°' },
]

const STAMP_TABLE_COLUMNS: readonly DataTableColumnSpec[] = [
  { key: 'preview', width: 'status' },
  { key: 'name', width: 'identity' },
  { key: 'entity', width: 'identity' },
  { key: 'stamp-type', width: 'status' },
  { key: 'scope', width: 'content' },
  { key: 'actions', width: 'wide-actions' },
]

const SIGNATURE_TABLE_COLUMNS: readonly DataTableColumnSpec[] = [
  { key: 'owner', width: 'identity' },
  { key: 'bind-status', width: 'status' },
  { key: 'preview', width: 'status' },
  { key: 'name', width: 'identity' },
  { key: 'actions', width: 'wide-actions' },
]

const SIGNING_TABLE_STYLE = {
  '--trada-data-table-min-width': '48rem',
} as CSSProperties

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

function stampScopeLabel(asset: FolioSigningAsset): { text: string; isFormDeskEnabled: boolean } {
  const type = effectiveStampType(asset)
  if (type === 'shipping' && asset.entityId && asset.documentSides.length > 0) {
    const sides = asset.documentSides.map((s) => (s === 'pickup' ? '提货单' : '送货单')).join(' / ')
    return { text: `用印 + 制单（${sides}）`, isFormDeskEnabled: true }
  }
  return { text: '仅用印（Seal）', isFormDeskEnabled: false }
}

interface SignatureOverviewRow {
  rowKey: string
  ownerId: string
  ownerName: string
  isPlatformAdmin: boolean
  asset: FolioSigningAsset | null
}

const signingAssetsCache = createSessionSwrCache<{
  payload: FolioSigningAssetsPayload
  ownEntities: Array<{ id: string; label: string }>
}>({
  key: 'folioCatalog.signingAssets.v2',
})
let signingCacheListenerBound = false

export function clearFolioSigningAssetsCache() {
  signingAssetsCache.clear()
  folioSigningAssetsPayloadCache.clear()
}

function readCachedSigningAssets() {
  return signingAssetsCache.read()
}

function bindSigningCacheInvalidation() {
  if (signingCacheListenerBound || typeof window === 'undefined') return
  signingCacheListenerBound = true
  window.addEventListener(FOLIO_SESSION_EXPIRED_EVENT, clearFolioSigningAssetsCache)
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
  const [payload, setPayload] = useState<FolioSigningAssetsPayload | null>(() => readCachedSigningAssets()?.payload ?? null)
  const [ownEntities, setOwnEntities] = useState<Array<{ id: string; label: string }>>(
    () => readCachedSigningAssets()?.ownEntities ?? [],
  )
  const [loading, setLoading] = useState(() => !readCachedSigningAssets())
  const [error, setError] = useState('')
  const [saving, setSaving] = useState(false)

  const [activeTab, setActiveTab] = useState<SigningAssetKind>(defaultTab)
  const [viewMode, setViewMode] = useState<ViewMode>('table')
  const [query, setQuery] = useState('')

  // Column filters
  const [entityFilter, setEntityFilter] = useState('')
  const [stampTypeFilter, setStampTypeFilter] = useState('')
  const [scopeFilter, setScopeFilter] = useState<StampScopeFilter>('')
  const [signatureBindFilter, setSignatureBindFilter] = useState<SignatureBindFilter>('')

  // Asset create/edit modal
  const [assetModalOpen, setAssetModalOpen] = useState(false)
  const [editingAsset, setEditingAsset] = useState<FolioSigningAsset | null>(null)
  const [draftKind, setDraftKind] = useState<SigningAssetKind>('stamp')
  const [draftStampType, setDraftStampType] = useState<Exclude<SigningStampType, ''>>('shipping')
  const [draftName, setDraftName] = useState('')
  const [draftEntityId, setDraftEntityId] = useState('')
  const [draftOwnerId, setDraftOwnerId] = useState('')
  const [draftRotation, setDraftRotation] = useState('0')
  const [draftSides, setDraftSides] = useState<SigningDocumentSide[]>(['pickup', 'delivery'])
  const [draftIsDefault, setDraftIsDefault] = useState(false)
  const [draftImageData, setDraftImageData] = useState('')
  const [draftFile, setDraftFile] = useState<File | null>(null)
  const [modalError, setModalError] = useState('')

  const load = useCallback(async (options?: { background?: boolean }) => {
    const existingCache = readCachedSigningAssets()
    const background = Boolean(options?.background && existingCache)
    if (!background) {
      setLoading(true)
      setError('')
    }
    try {
      const [signingData, folioBoot] = await Promise.all([
        folioSigningAssetsApi.list(),
        folioApi.bootstrap().catch(() => null),
      ])
      const nextOwnEntities = folioBoot
        ? folioBoot.records
            .filter(isOwnEntity)
            .map((record) => ({ id: record.id, label: entityDisplayName(record) }))
            .sort((a, b) => a.label.localeCompare(b.label, 'zh-Hans-CN'))
        : existingCache?.ownEntities ?? []
      signingAssetsCache.write(
        { payload: signingData, ownEntities: nextOwnEntities },
        signingData.actor?.authUserId ?? '',
      )
      setError('')
      setPayload(signingData)
      if (folioBoot || nextOwnEntities.length > 0) {
        setOwnEntities(nextOwnEntities)
      }
    } catch (cause) {
      if (cause instanceof ApiError && (cause.status === 401 || cause.status === 403)) {
        clearFolioSigningAssetsCache()
        setPayload(null)
        setError(cause.message)
      } else if (!background) {
        setError(cause instanceof Error ? cause.message : '签章库加载失败，请稍后重试。')
      }
    } finally {
      if (!background) setLoading(false)
    }
  }, [])

  useEffect(() => {
    bindSigningCacheInvalidation()
    void load({ background: Boolean(readCachedSigningAssets()) })
  }, [load])

  const assets = useMemo(() => payload?.assets ?? [], [payload?.assets])
  const owners = useMemo(() => payload?.owners ?? [], [payload?.owners])
  const actor = payload?.actor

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

  // Per-entity stamp summary for quick coverage overview
  const entityCoverage = useMemo(() => {
    const byEntity = new Map<string, { total: number; shippingCount: number }>()
    let unboundCount = 0
    for (const stamp of stamps) {
      if (!stamp.entityId || !entityNameById.has(stamp.entityId)) {
        unboundCount++
        continue
      }
      const stat = byEntity.get(stamp.entityId) ?? { total: 0, shippingCount: 0 }
      stat.total++
      if (effectiveStampType(stamp) === 'shipping') stat.shippingCount++
      byEntity.set(stamp.entityId, stat)
    }
    const items = ownEntities.map((entity) => {
      const stat = byEntity.get(entity.id) ?? { total: 0, shippingCount: 0 }
      return {
        id: entity.id,
        label: entity.label,
        total: stat.total,
        shippingCount: stat.shippingCount,
      }
    })
    return { items, unboundCount }
  }, [ownEntities, stamps, entityNameById])

  const normalizedQuery = query.trim().toLowerCase()

  const visibleStamps = useMemo(
    () =>
      stamps.filter((stamp) => {
        const type = effectiveStampType(stamp)
        const scope = stampScopeLabel(stamp)
        if (entityFilter === UNBOUND_ENTITY_FILTER) {
          if (stamp.entityId && entityNameById.has(stamp.entityId)) return false
        } else if (entityFilter && stamp.entityId !== entityFilter) {
          return false
        }
        if (stampTypeFilter && type !== stampTypeFilter) return false
        if (scopeFilter === 'both' && !scope.isFormDeskEnabled) return false
        if (scopeFilter === 'seal-only' && scope.isFormDeskEnabled) return false
        if (!normalizedQuery) return true
        const entityLabel = entityNameById.get(stamp.entityId) ?? ''
        return `${stamp.name} ${entityLabel} ${stampTypeLabel(type)} ${scope.text}`
          .toLowerCase()
          .includes(normalizedQuery)
      }),
    [stamps, entityFilter, stampTypeFilter, scopeFilter, entityNameById, normalizedQuery],
  )

  // Admin full-team signature overview rows (every PassAuth account + bound/unbound state)
  const signatureOverviewRows = useMemo<SignatureOverviewRow[]>(() => {
    if (actor?.readonlyPreview) return []
    const sigsByOwner = new Map<string, FolioSigningAsset[]>()
    for (const sig of signatures) {
      const list = sigsByOwner.get(sig.ownerAuthUserId) ?? []
      list.push(sig)
      sigsByOwner.set(sig.ownerAuthUserId, list)
    }

    if (!actor?.isPlatformAdmin) {
      if (signatures.length === 0) {
        return actor
          ? [{
              rowKey: `unbound-${actor.authUserId}`,
              ownerId: actor.authUserId,
              ownerName: actor.displayName,
              isPlatformAdmin: false,
              asset: null,
            }]
          : []
      }
      return signatures.map((sig) => ({
        rowKey: sig.id,
        ownerId: sig.ownerAuthUserId || actor?.authUserId || '',
        ownerName: ownerNameById.get(sig.ownerAuthUserId) ?? actor?.displayName ?? '本人',
        isPlatformAdmin: false,
        asset: sig,
      }))
    }

    const directory: FolioSigningAssetOwner[] = (() => {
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
      return Array.from(unique.values()).sort((a, b) =>
        a.displayName.localeCompare(b.displayName, 'zh-Hans-CN'),
      )
    })()

    const rows: SignatureOverviewRow[] = []
    for (const member of directory) {
      const memberSigs = sigsByOwner.get(member.id) ?? []
      if (memberSigs.length === 0) {
        rows.push({
          rowKey: `unbound-${member.id}`,
          ownerId: member.id,
          ownerName: member.displayName,
          isPlatformAdmin: Boolean(member.isPlatformAdmin),
          asset: null,
        })
      } else {
        for (const sig of memberSigs) {
          rows.push({
            rowKey: sig.id,
            ownerId: member.id,
            ownerName: member.displayName,
            isPlatformAdmin: Boolean(member.isPlatformAdmin),
            asset: sig,
          })
        }
      }
    }
    return rows
  }, [actor, owners, signatures, ownerNameById])

  const visibleSignatureRows = useMemo(
    () =>
      signatureOverviewRows.filter((row) => {
        if (signatureBindFilter === 'bound' && !row.asset) return false
        if (signatureBindFilter === 'unbound' && row.asset) return false
        if (!normalizedQuery) return true
        return `${row.ownerName} ${row.asset?.name ?? ''} ${row.asset ? '已绑定' : '未绑定'}`
          .toLowerCase()
          .includes(normalizedQuery)
      }),
    [signatureOverviewRows, signatureBindFilter, normalizedQuery],
  )

  const boundMemberCount = useMemo(() => {
    const ids = new Set(signatures.map((s) => s.ownerAuthUserId).filter(Boolean))
    return ids.size
  }, [signatures])

  const canManageAsset = useCallback(
    (asset: FolioSigningAsset): boolean => {
      if (!actor || actor.readonlyPreview) return false
      if (asset.kind === 'stamp') return actor.canEditStamps
      return actor.isPlatformAdmin || asset.ownerAuthUserId === actor.authUserId
    },
    [actor],
  )

  function openCreateAssetModal(
    kind: SigningAssetKind,
    preset?: { entityId?: string; stampType?: Exclude<SigningStampType, ''>; ownerAuthUserId?: string; name?: string },
  ) {
    setEditingAsset(null)
    setDraftKind(kind)
    const initialStampType = preset?.stampType ?? 'shipping'
    setDraftStampType(initialStampType)
    setDraftName(preset?.name ?? '')
    setDraftEntityId(
      kind === 'stamp'
        ? (preset?.entityId ?? (entityFilter && entityFilter !== UNBOUND_ENTITY_FILTER ? entityFilter : ''))
        : '',
    )
    setDraftOwnerId(kind === 'signature' ? (preset?.ownerAuthUserId ?? actor?.authUserId ?? '') : '')
    setDraftRotation('0')
    setDraftSides(kind === 'stamp' && initialStampType !== 'shipping' ? [] : ['pickup', 'delivery'])
    setDraftIsDefault(false)
    setDraftImageData('')
    setDraftFile(null)
    setModalError('')
    setAssetModalOpen(true)
  }

  function openEditAssetModal(asset: FolioSigningAsset) {
    const resolvedType = effectiveStampType(asset)
    setEditingAsset(asset)
    setDraftKind(asset.kind)
    setDraftStampType(resolvedType)
    setDraftName(asset.name)
    setDraftEntityId(asset.entityId)
    setDraftOwnerId(asset.ownerAuthUserId)
    setDraftRotation(String(asset.defaultRotation ?? 0))
    setDraftSides(
      asset.kind === 'stamp' && resolvedType !== 'shipping'
        ? []
        : (asset.documentSides.length > 0 ? asset.documentSides : ['pickup', 'delivery']),
    )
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
        const inferred = file.name.replace(/\.[^.]+$/, '')
        setDraftName(inferred)
        if (draftKind === 'stamp') {
          const inferredType = inferStampTypeFromName(inferred)
          setDraftStampType(inferredType)
          setDraftSides(inferredType === 'shipping' ? ['pickup', 'delivery'] : [])
        }
      }
      setModalError('')
    } catch (cause) {
      setModalError(cause instanceof Error ? cause.message : '读取图片失败')
    }
  }

  function handleDraftStampTypeChange(next: string) {
    const nextType = (next || 'other') as Exclude<SigningStampType, ''>
    setDraftStampType(nextType)
    if (nextType === 'shipping') {
      setDraftSides((current) => (current.length > 0 ? current : ['pickup', 'delivery']))
    } else {
      setDraftSides([])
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
      const effectiveSides: SigningDocumentSide[] =
        draftKind === 'stamp' && draftStampType !== 'shipping' ? [] : draftSides
      if (editingAsset) {
        await folioSigningAssetsApi.updateAsset(editingAsset.id, {
          name: draftName.trim(),
          stampType: draftKind === 'stamp' ? draftStampType : undefined,
          entityId: draftKind === 'stamp' ? draftEntityId : '',
          ownerAuthUserId: draftKind === 'signature' && actor?.isPlatformAdmin ? draftOwnerId : undefined,
          defaultRotation: Number(draftRotation) || 0,
          documentSides: effectiveSides,
          isDefault: draftIsDefault,
        })
        notify(draftKind === 'signature' ? '签名信息已更新' : '印章信息已更新')
      } else {
        await folioSigningAssetsApi.createAsset({
          kind: draftKind,
          stampType: draftKind === 'stamp' ? draftStampType : undefined,
          name: draftName.trim(),
          imageData: draftImageData,
          entityId: draftKind === 'stamp' ? draftEntityId : '',
          ownerAuthUserId: draftKind === 'signature' ? draftOwnerId : '',
          defaultRotation: Number(draftRotation) || 0,
          documentSides: effectiveSides,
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

  const entityFilterOptions = useMemo(
    () => [
      ...ownEntities.map((entity) => ({ value: entity.id, label: entity.label })),
      ...(entityCoverage.unboundCount > 0 ? [{ value: UNBOUND_ENTITY_FILTER, label: '未绑定主体' }] : []),
    ],
    [ownEntities, entityCoverage.unboundCount],
  )

  if (loading && !payload) {
    return (
      <Page title={title} action={headerActions}>
        <LoadingState variant="page" message="正在加载 Folio 签章库…" />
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
            <Button disabled={saving} icon={<Stamp size={14} />} onClick={() => openCreateAssetModal('stamp')}>
              新增印章
            </Button>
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
          <div className="folio-signing-toolbar__left">
            <SegmentedControl
              ariaLabel="签章分类"
              options={[
                {
                  value: 'stamp',
                  label: <>
                    <Stamp size={14} aria-hidden="true" />
                    <span>公共印章（{stamps.length}）</span>
                  </>,
                },
                {
                  value: 'signature',
                  label: <>
                    <Signature size={14} aria-hidden="true" />
                    <span>
                      {actor?.isPlatformAdmin
                        ? `全员签名（${boundMemberCount}/${owners.length || boundMemberCount}）`
                        : `我的签名（${signatures.length}）`}
                    </span>
                  </>,
                },
              ]}
              value={activeTab}
              onChange={(value) => setActiveTab(value)}
            />

            <SegmentedControl
              ariaLabel="视图切换"
              mode="group"
              options={[
                {
                  value: 'table',
                  label: <>
                    <Table2 size={14} aria-hidden="true" />
                    <span>表格视图</span>
                  </>,
                },
                {
                  value: 'cards',
                  label: <>
                    <LayoutGrid size={14} aria-hidden="true" />
                    <span>卡片视图</span>
                  </>,
                },
              ]}
              value={viewMode}
              onChange={(value) => setViewMode(value)}
            />
          </div>

          <div className="folio-signing-toolbar__controls">
            <SearchField
              ariaLabel="搜索印章或签名"
              clearable
              placeholder={activeTab === 'stamp' ? '搜索印章名称、主体或类型…' : '搜索成员或签名名称…'}
              size="compact"
              value={query}
              onValueChange={setQuery}
            />
          </div>
        </div>

        {activeTab === 'stamp' ? (
          <Panel title="公共印章总览（按我方主体归属 · 用印与制单共用）">
            {ownEntities.length > 0 ? (
              <div className="folio-signing-coverage" role="group" aria-label="我方主体印章覆盖">
                <button
                  className={`folio-signing-coverage__pill ${entityFilter === '' ? 'folio-signing-coverage__pill--active' : ''}`}
                  type="button"
                  onClick={() => setEntityFilter('')}
                >
                  <span>全部主体</span>
                  <span>{stamps.length}</span>
                </button>
                {entityCoverage.items.map((item) => (
                  <button
                    className={`folio-signing-coverage__pill ${entityFilter === item.id ? 'folio-signing-coverage__pill--active' : ''} ${item.shippingCount === 0 ? 'folio-signing-coverage__pill--warn' : ''}`}
                    key={item.id}
                    title={item.shippingCount === 0 ? `${item.label} 尚未绑定发货专用章` : `${item.label}：共 ${item.total} 枚印章（含 ${item.shippingCount} 枚发货专用章）`}
                    type="button"
                    onClick={() => setEntityFilter((current) => (current === item.id ? '' : item.id))}
                  >
                    <span>{item.label}</span>
                    <span>{item.total}{item.shippingCount === 0 ? ' · 缺发货章' : ''}</span>
                  </button>
                ))}
                {entityCoverage.unboundCount > 0 ? (
                  <button
                    className={`folio-signing-coverage__pill folio-signing-coverage__pill--warn ${entityFilter === UNBOUND_ENTITY_FILTER ? 'folio-signing-coverage__pill--active' : ''}`}
                    type="button"
                    onClick={() =>
                      setEntityFilter((current) => (current === UNBOUND_ENTITY_FILTER ? '' : UNBOUND_ENTITY_FILTER))
                    }
                  >
                    <span>未绑定主体</span>
                    <span>{entityCoverage.unboundCount}</span>
                  </button>
                ) : null}
              </div>
            ) : null}

            {viewMode === 'table' ? (
              <ScrollArea className="trada-table-scroll-area" viewportClassName="table-wrap table-viewport">
                <table className="trada-data-table folio-signing-table" aria-label="公共印章绑定总览" style={SIGNING_TABLE_STYLE}>
                  <DataTableColumnGroup columns={STAMP_TABLE_COLUMNS} stickyFirstColumn />
                  <thead>
                    <tr>
                      <th scope="col">预览</th>
                      <th scope="col">印章名称</th>
                      <th scope="col">
                        <TableFilterHeader
                          active={Boolean(entityFilter)}
                          filter={
                            <TableFilterOptions
                              allLabel="全部主体"
                              label="绑定我方主体"
                              options={entityFilterOptions}
                              sortOptions={false}
                              value={entityFilter}
                              onChange={setEntityFilter}
                            />
                          }
                          label="绑定我方主体"
                        />
                      </th>
                      <th scope="col">
                        <TableFilterHeader
                          active={Boolean(stampTypeFilter)}
                          filter={
                            <TableFilterOptions
                              allLabel="全部类型"
                              label="印章类型"
                              options={STAMP_TYPE_OPTIONS}
                              sortOptions={false}
                              value={stampTypeFilter}
                              onChange={setStampTypeFilter}
                            />
                          }
                          label="印章类型"
                        />
                      </th>
                      <th scope="col">
                        <TableFilterHeader
                          active={Boolean(scopeFilter)}
                          filter={
                            <TableFilterOptions
                              allLabel="全部范围"
                              label="调用范围"
                              options={[
                                { value: 'both', label: '用印 + 制单' },
                                { value: 'seal-only', label: '仅用印（Seal）' },
                              ]}
                              sortOptions={false}
                              value={scopeFilter}
                              onChange={(val) => setScopeFilter(val as StampScopeFilter)}
                            />
                          }
                          label="调用范围"
                        />
                      </th>
                      <th scope="col">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleStamps.length === 0 ? (
                      <TableEmptyState
                        colSpan={STAMP_TABLE_COLUMNS.length}
                        message="没有符合当前筛选条件的印章。"
                        title="暂无匹配印章"
                      />
                    ) : (
                      visibleStamps.map((asset) => {
                        const editable = canManageAsset(asset)
                        const type = effectiveStampType(asset)
                        const scope = stampScopeLabel(asset)
                        const entityLabel = asset.entityId ? entityNameById.get(asset.entityId) : ''
                        return (
                          <tr key={asset.id}>
                            <td>
                              <div className="folio-signing-table-thumb">
                                <img
                                  alt={asset.name}
                                  src={signingAssetImageUrl(asset.id, asset.imageHash)}
                                  style={asset.defaultRotation ? { transform: `rotate(${asset.defaultRotation}deg)` } : undefined}
                                />
                              </div>
                            </td>
                            <td>
                              <div className="folio-signing-table-name">
                                <span>{asset.name}</span>
                                {asset.isDefault ? <span className="folio-signing-badge folio-signing-badge--default">默认</span> : null}
                              </div>
                            </td>
                            <td>
                              {entityLabel ? (
                                <span>{entityLabel}</span>
                              ) : (
                                <span className="folio-signing-badge folio-signing-badge--warn">未绑定主体</span>
                              )}
                            </td>
                            <td>
                              <span className={`folio-signing-badge ${type === 'shipping' ? 'folio-signing-badge--shipping' : ''}`}>
                                {stampTypeLabel(type)}
                              </span>
                            </td>
                            <td>
                              <span className="folio-signing-scope-text">{scope.text}</span>
                            </td>
                            <td>
                              {editable ? (
                                <TableActions>
                                  <TextAction onClick={() => openEditAssetModal(asset)}>编辑</TextAction>
                                  <FileInput
                                    accept="image/png,image/jpeg,image/webp"
                                    buttonLabel="更换图片"
                                    className="folio-signing-replace-inline"
                                    disabled={saving}
                                    label={`替换 ${asset.name} 图片`}
                                    placeholder=""
                                    onFileSelect={(file) => void handleReplaceAssetFile(asset, file)}
                                  />
                                  <TextAction danger onClick={() => void handleDeleteAsset(asset)}>删除</TextAction>
                                </TableActions>
                              ) : (
                                <span className="muted">只读</span>
                              )}
                            </td>
                          </tr>
                        )
                      })
                    )}
                  </tbody>
                </table>
              </ScrollArea>
            ) : visibleStamps.length === 0 ? (
              <EmptyState
                title="暂无印章"
                message="公共印章在 Folio 核心库按我方主体统一维护，制单与用印工作台将同步调用。"
              />
            ) : (
              <div className="folio-signing-grid">
                {visibleStamps.map((asset) => {
                  const editable = canManageAsset(asset)
                  const type = effectiveStampType(asset)
                  const scope = stampScopeLabel(asset)
                  const entityLabel = asset.entityId ? entityNameById.get(asset.entityId) : ''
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
                        <span className={`folio-signing-badge ${entityLabel ? '' : 'folio-signing-badge--warn'}`}>
                          {entityLabel ? `我方主体：${entityLabel}` : '未绑定主体'}
                        </span>
                        <span className={`folio-signing-badge ${type === 'shipping' ? 'folio-signing-badge--shipping' : ''}`}>
                          {stampTypeLabel(type)}
                        </span>
                        <span className="folio-signing-badge">{scope.text}</span>
                      </div>
                      {editable ? (
                        <div className="folio-signing-card-actions">
                          <Button disabled={saving} icon={<Pencil size={12} />} onClick={() => openEditAssetModal(asset)}>
                            编辑
                          </Button>
                          <FileInput
                            accept="image/png,image/jpeg,image/webp"
                            buttonLabel="更换图片"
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
        ) : (
          <Panel title={actor?.isPlatformAdmin ? '全员个人签名绑定总览（按 PassAuth 账号归属）' : '我的个人签名（制单与用印共用）'}>
            {actor?.readonlyPreview ? (
              <EmptyState title="只读模拟受限" message="私人签名不可在模拟中查看。" />
            ) : viewMode === 'table' ? (
              <ScrollArea className="trada-table-scroll-area" viewportClassName="table-wrap table-viewport">
                <table className="trada-data-table folio-signing-table" aria-label="个人签名绑定总览" style={SIGNING_TABLE_STYLE}>
                  <DataTableColumnGroup columns={SIGNATURE_TABLE_COLUMNS} stickyFirstColumn />
                  <thead>
                    <tr>
                      <th scope="col">成员</th>
                      <th scope="col">
                        <TableFilterHeader
                          active={Boolean(signatureBindFilter)}
                          filter={
                            <TableFilterOptions
                              allLabel="全部状态"
                              label="绑定状态"
                              options={[
                                { value: 'bound', label: '已绑定' },
                                { value: 'unbound', label: '未绑定' },
                              ]}
                              sortOptions={false}
                              value={signatureBindFilter}
                              onChange={(val) => setSignatureBindFilter(val as SignatureBindFilter)}
                            />
                          }
                          label="绑定状态"
                        />
                      </th>
                      <th scope="col">签名预览</th>
                      <th scope="col">签名名称</th>
                      <th scope="col">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleSignatureRows.length === 0 ? (
                      <TableEmptyState
                        colSpan={SIGNATURE_TABLE_COLUMNS.length}
                        message="没有符合当前筛选条件的签名记录。"
                        title="暂无匹配记录"
                      />
                    ) : (
                      visibleSignatureRows.map((row) => {
                        const asset = row.asset
                        const editable = asset ? canManageAsset(asset) : Boolean(actor?.isPlatformAdmin || row.ownerId === actor?.authUserId)
                        return (
                          <tr key={row.rowKey}>
                            <td>
                              <div className="folio-signing-table-name">
                                <span>{row.ownerName}</span>
                                {row.isPlatformAdmin ? <span className="folio-signing-badge">系统管理员</span> : null}
                              </div>
                            </td>
                            <td>
                              {asset ? (
                                <span className="folio-signing-badge folio-signing-badge--shipping">已绑定</span>
                              ) : (
                                <span className="folio-signing-badge folio-signing-badge--warn">未绑定</span>
                              )}
                            </td>
                            <td>
                              {asset ? (
                                <div className="folio-signing-table-thumb folio-signing-table-thumb--wide">
                                  <img
                                    alt={asset.name}
                                    src={signingAssetImageUrl(asset.id, asset.imageHash)}
                                    style={asset.defaultRotation ? { transform: `rotate(${asset.defaultRotation}deg)` } : undefined}
                                  />
                                </div>
                              ) : (
                                <span className="muted">未上传</span>
                              )}
                            </td>
                            <td>
                              {asset ? (
                                <div className="folio-signing-table-name">
                                  <span>{asset.name}</span>
                                  {asset.isDefault ? <span className="folio-signing-badge folio-signing-badge--default">默认</span> : null}
                                </div>
                              ) : (
                                <span className="muted">—</span>
                              )}
                            </td>
                            <td>
                              {asset && editable ? (
                                <TableActions>
                                  <TextAction onClick={() => openEditAssetModal(asset)}>编辑</TextAction>
                                  <FileInput
                                    accept="image/png,image/jpeg,image/webp"
                                    buttonLabel="更换图片"
                                    className="folio-signing-replace-inline"
                                    disabled={saving}
                                    label={`替换 ${asset.name} 图片`}
                                    placeholder=""
                                    onFileSelect={(file) => void handleReplaceAssetFile(asset, file)}
                                  />
                                  <TextAction danger onClick={() => void handleDeleteAsset(asset)}>删除</TextAction>
                                </TableActions>
                              ) : !asset && editable ? (
                                <TableActions>
                                  <Button
                                    disabled={saving}
                                    icon={<Plus size={12} />}
                                    onClick={() =>
                                      openCreateAssetModal('signature', {
                                        ownerAuthUserId: row.ownerId,
                                        name: `${row.ownerName}签名`,
                                      })
                                    }
                                  >
                                    上传签名
                                  </Button>
                                </TableActions>
                              ) : (
                                <span className="muted">只读</span>
                              )}
                            </td>
                          </tr>
                        )
                      })
                    )}
                  </tbody>
                </table>
              </ScrollArea>
            ) : visibleSignatureRows.filter((r) => r.asset).length === 0 ? (
              <EmptyState
                title="暂无个人签名"
                message="上传个人签名后，制单台与用印工作台将自动同步显示。"
              />
            ) : (
              <div className="folio-signing-grid">
                {visibleSignatureRows
                  .filter((row): row is SignatureOverviewRow & { asset: FolioSigningAsset } => Boolean(row.asset))
                  .map(({ asset, ownerName }) => {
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
                          <span className="folio-signing-badge">归属：{ownerName || '本人'}</span>
                        </div>
                        {editable ? (
                          <div className="folio-signing-card-actions">
                            <Button disabled={saving} icon={<Pencil size={12} />} onClick={() => openEditAssetModal(asset)}>
                              编辑
                            </Button>
                            <FileInput
                              accept="image/png,image/jpeg,image/webp"
                              buttonLabel="更换图片"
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
        mobilePresentation="sheet"
        open={assetModalOpen}
        title={editingAsset
          ? (draftKind === 'signature' ? '编辑个人签名' : '编辑企业印章')
          : (draftKind === 'signature' ? '新建个人签名' : '新建企业印章')}
        onClose={() => { if (!saving) setAssetModalOpen(false) }}
      >
        <div className="folio-signing-form">
          <Field
            label={draftKind === 'signature' ? '签名名称' : '印章名称'}
            placeholder={draftKind === 'signature' ? '例如：张三签名' : '例如：恒伟实创 发货专用章'}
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

          {draftKind === 'stamp' ? (
            <>
              {ownEntities.length > 0 ? (
                <SelectField
                  ariaLabel="绑定我方主体"
                  emptyLabel="未绑定主体"
                  label="绑定我方主体"
                  options={ownEntities.map((entity) => ({ value: entity.id, label: entity.label }))}
                  value={draftEntityId}
                  onChange={setDraftEntityId}
                />
              ) : null}
              <SelectField
                ariaLabel="印章类型"
                label="印章类型"
                options={STAMP_TYPE_OPTIONS}
                showEmptyOption={false}
                sortOptions={false}
                value={draftStampType}
                onChange={handleDraftStampTypeChange}
              />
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

          {draftKind === 'stamp' && draftStampType !== 'shipping' ? (
            <p className="muted" style={{ margin: 0, fontSize: 12 }}>
              非发货专用章仅在 Seal 用印归档调用，不会出现在 FormDesk 制单台。
            </p>
          ) : (
            <div className="folio-signing-sides">
              {draftKind === 'stamp' ? (
                <>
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
                </>
              ) : null}
              <Checkbox
                ariaLabel="设为默认签章"
                checked={draftIsDefault}
                size="compact"
                onCheckedChange={(checked) => setDraftIsDefault(Boolean(checked))}
              >
                设为默认
              </Checkbox>
            </div>
          )}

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
