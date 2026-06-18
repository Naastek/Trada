import {
  useCallback,
  useEffect,
  useMemo,
  useState,
  type ChangeEvent,
  type ClipboardEvent as ReactClipboardEvent,
  type DragEvent,
} from 'react'
import {
  Archive,
  CheckCircle2,
  ClipboardPaste,
  FileSignature,
  FileText,
  Inbox,
  LogOut,
  PanelLeft,
  Pencil,
  PenLine,
  Plus,
  Save,
  Search,
  Stamp,
  Trash2,
  Upload,
} from 'lucide-react'
import { appSwitchOptionsFor } from '@trada/ui/appSwitch'
import { Button, IconButton, TextAction } from '@trada/ui/controls'
import { AppSwitchMenu, SidebarCollapseButton } from '@trada/ui/shell'

import {
  caseApprovalProofUrl,
  assetImageUrl,
  casePdfUrl,
  createCase,
  deleteAsset,
  deleteCaseFile,
  fetchBootstrap,
  finalizeCase,
  replaceAssetImage,
  sealedPdfUrl,
  saveLayers,
  updateAsset,
  uploadAsset,
  uploadCaseFile,
  type BootstrapPayload,
} from './api/client'
import { PdfWorkspace, type PdfWorkspaceDropInput, type PdfWorkspaceDropTool } from './components/PdfWorkspace'
import type { SealAssetVersion, SealCaseRecord, SealLayer } from '../shared/types'
import {
  createConsecutiveSealLayers,
  createDateLayer,
  createNormalStampLayer,
  layerWidthMillimeters,
  type PageSizeMillimeters,
} from './layerGeometry'

type ViewKey = 'workbench' | 'drafts' | 'archive' | 'assets'

const APP_SWITCH_OPTIONS = appSwitchOptionsFor('seal')
const DEFAULT_PAGE_SIZE: PageSizeMillimeters = { widthMm: 210, heightMm: 297 }
const DEFAULT_DRAFT_REASON = '待填写用印事由'
const DEFAULT_DRAFT_TITLE = '未命名用印草稿'

function todayText() {
  const date = new Date()
  return `${date.getFullYear()}/${String(date.getMonth() + 1).padStart(2, '0')}/${String(date.getDate()).padStart(2, '0')}`
}

function statusLabel(status: SealCaseRecord['status']) {
  if (status === 'archived') return '已归档'
  if (status === 'ready') return '待盖章'
  return '草稿'
}

function fileStem(fileName: string) {
  return fileName.replace(/\.[^.]+$/, '').trim()
}

function isUploadNamedDraft(record: SealCaseRecord) {
  const sourceStem = record.sourceFileName ? fileStem(record.sourceFileName) : ''

  return record.status !== 'archived' && Boolean(sourceStem) && record.title.trim() === sourceStem
}

function caseDisplayTitle(record: SealCaseRecord | null) {
  if (record && isUploadNamedDraft(record)) return DEFAULT_DRAFT_TITLE
  return record?.title.trim() || '新建用印单'
}

function caseDisplayReason(record: SealCaseRecord) {
  if (isUploadNamedDraft(record) && record.sealReason.trim() === record.title.trim()) return DEFAULT_DRAFT_REASON

  return record.sealReason
}

function selectedPageSize(pageSizes: PageSizeMillimeters[], layer: SealLayer | null) {
  return pageSizes[layer?.pageIndex ?? 0] ?? DEFAULT_PAGE_SIZE
}

function clampLayerPosition(value: number, sizeRatio: number) {
  return Math.max(0, Math.min(0.98 - sizeRatio, value - sizeRatio / 2))
}

function selectPreferredAsset(assets: SealAssetVersion[], kind: SealAssetVersion['kind']) {
  return assets.find((asset) => asset.kind === kind && asset.enabled) ?? null
}

function titleFromReason(value: string) {
  const normalized = value.trim()
  const firstLine = normalized.split(/\r?\n/).find((line) => line.trim())?.trim()

  return firstLine?.slice(0, 60) || normalized.slice(0, 60)
}

function draftCaseInputFromReason(typedReason: string) {
  const value = typedReason.trim()
  if (value) return { title: titleFromReason(value), sealReason: value }

  return { title: DEFAULT_DRAFT_TITLE, sealReason: DEFAULT_DRAFT_REASON }
}

function imageFileFromClipboardData(clipboardData: DataTransfer | null) {
  const items = Array.from(clipboardData?.items ?? [])
  const imageItem = items.find((item) => item.kind === 'file' && item.type.startsWith('image/'))

  return imageItem?.getAsFile() ?? undefined
}

function proofFileFromClipboard(event: ReactClipboardEvent<HTMLElement>) {
  return imageFileFromClipboardData(event.clipboardData)
}

function fileFromInput(event: ChangeEvent<HTMLInputElement>) {
  const file = event.currentTarget.files?.[0]
  event.currentTarget.value = ''

  return file
}

function assetTypeLabel(asset: Pick<SealAssetVersion, 'kind'>) {
  return asset.kind === 'stamp' ? '印章' : '签名'
}

function assetVersionTime(asset: SealAssetVersion) {
  return new Date(asset.createdAt).getTime() || 0
}

function latestAssetRecords(assets: SealAssetVersion[]) {
  const byAssetId = new Map<string, SealAssetVersion>()

  for (const asset of assets) {
    const current = byAssetId.get(asset.assetId)
    if (
      !current ||
      (asset.enabled && !current.enabled) ||
      (asset.enabled === current.enabled && assetVersionTime(asset) > assetVersionTime(current))
    ) {
      byAssetId.set(asset.assetId, asset)
    }
  }

  return Array.from(byAssetId.values()).sort((left, right) => {
    if (left.kind !== right.kind) return left.kind === 'stamp' ? -1 : 1
    if (left.enabled !== right.enabled) return left.enabled ? -1 : 1

    return left.name.localeCompare(right.name, 'zh-Hans-CN')
  })
}

function layerAssetTypeLabel(layer: SealLayer) {
  return layer.type === 'signature' ? '签名' : '印章'
}

function caseAssetUsage(record: SealCaseRecord) {
  const usage = new Map<string, { count: number; id: string; label: string; type: string }>()
  for (const layer of record.layers) {
    if (!layer.assetVersionId) continue
    const key = `${layer.type}:${layer.assetVersionId}:${layer.assetName ?? ''}`
    const current = usage.get(key)
    if (current) {
      current.count += 1
    } else {
      usage.set(key, {
        count: 1,
        id: layer.assetVersionId,
        label: layer.assetName || '未命名资产',
        type: layerAssetTypeLabel(layer),
      })
    }
  }

  return Array.from(usage.values())
}

function canManageAsset(asset: SealAssetVersion, currentUser: BootstrapPayload['currentUser']) {
  if (asset.kind === 'stamp') return Boolean(currentUser.isPlatformAdmin)

  return asset.ownerAuthUserId === currentUser.authUserId
}

function permissionSummary(currentUser: BootstrapPayload['currentUser']) {
  return currentUser.isPlatformAdmin ? '平台管理员 · 公共印章维护' : 'Seal 用户 · 签名维护'
}

export default function App() {
  const [bootstrap, setBootstrap] = useState<BootstrapPayload | null>(null)
  const [activeView, setActiveView] = useState<ViewKey>('workbench')
  const [activeCaseId, setActiveCaseId] = useState('')
  const [assetKind, setAssetKind] = useState<SealAssetVersion['kind']>('stamp')
  const [assetName, setAssetName] = useState('')
  const [caseForm, setCaseForm] = useState({ sealReason: '' })
  const [editingAssetId, setEditingAssetId] = useState('')
  const [editingAssetName, setEditingAssetName] = useState('')
  const [error, setError] = useState('')
  const [isNewDraftMode, setIsNewDraftMode] = useState(false)
  const [isLoading, setIsLoading] = useState(true)
  const [isSaving, setIsSaving] = useState(false)
  const [layers, setLayers] = useState<SealLayer[]>([])
  const [pageSizes, setPageSizes] = useState<PageSizeMillimeters[]>([])
  const [query, setQuery] = useState('')
  const [selectedAssetId, setSelectedAssetId] = useState('')
  const [selectedLibraryAssetId, setSelectedLibraryAssetId] = useState('')
  const [selectedLayerId, setSelectedLayerId] = useState<string | null>(null)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)

  const cases = useMemo(() => bootstrap?.cases ?? [], [bootstrap?.cases])
  const draftCases = useMemo(() => cases.filter((record) => record.status !== 'archived'), [cases])
  const archivedCases = useMemo(() => cases.filter((record) => record.status === 'archived'), [cases])
  const assets = useMemo(() => bootstrap?.assets ?? [], [bootstrap?.assets])
  const libraryAssets = useMemo(() => latestAssetRecords(assets), [assets])
  const enabledAssets = useMemo(() => assets.filter((asset) => asset.enabled), [assets])
  const activeCase = cases.find((record) => record.id === activeCaseId) ?? null
  const selectedLayer = layers.find((layer) => layer.id === selectedLayerId) ?? null
  const selectedAsset = enabledAssets.find((asset) => asset.id === selectedAssetId) ?? selectPreferredAsset(enabledAssets, assetKind)
  const selectedLibraryAsset = libraryAssets.find((asset) => asset.id === selectedLibraryAssetId) ?? null
  const pdfUrl = activeCase?.sourceFileName ? casePdfUrl(activeCase.id, activeCase.updatedAt) : ''
  const approvalProofUrl = activeCase?.approvalProofFileName ? caseApprovalProofUrl(activeCase.id, activeCase.updatedAt) : ''
  const recordMatchesQuery = useCallback((record: SealCaseRecord) => {
    const usedAssets = caseAssetUsage(record).map((asset) => asset.label).join(' ')
    const value = `${caseDisplayTitle(record)} ${caseDisplayReason(record)} ${record.operatorDisplayName} ${record.sourceFileName} ${usedAssets}`.toLowerCase()
    return value.includes(query.trim().toLowerCase())
  }, [query])
  const filteredDraftCases = draftCases.filter(recordMatchesQuery)
  const filteredArchivedCases = archivedCases.filter(recordMatchesQuery)

  const loadBootstrap = useCallback(async () => {
    setIsLoading(true)
    setError('')
    try {
      setBootstrap(await fetchBootstrap())
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : 'Seal 加载失败')
    } finally {
      setIsLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadBootstrap()
  }, [loadBootstrap])

  useEffect(() => {
    if (isNewDraftMode) return
    if (!activeCaseId && cases[0]) {
      setActiveCaseId(cases[0].id)
    }
  }, [activeCaseId, cases, isNewDraftMode])

  useEffect(() => {
    setLayers(activeCase?.layers ?? [])
    setSelectedLayerId(null)
  }, [activeCase?.id, activeCase?.layers])

  useEffect(() => {
    const preferred = selectPreferredAsset(enabledAssets, assetKind)
    setSelectedAssetId(preferred?.id ?? '')
  }, [assetKind, enabledAssets])

  useEffect(() => {
    if (activeView !== 'assets') return
    if (!libraryAssets[0]) {
      setSelectedLibraryAssetId('')
      return
    }
    if (!selectedLibraryAssetId || !libraryAssets.some((asset) => asset.id === selectedLibraryAssetId)) {
      setSelectedLibraryAssetId(libraryAssets[0].id)
    }
  }, [activeView, libraryAssets, selectedLibraryAssetId])

  function replaceCase(record: SealCaseRecord) {
    setBootstrap((current) =>
      current
        ? {
            ...current,
            cases: [record, ...current.cases.filter((item) => item.id !== record.id)],
          }
        : current,
    )
    setIsNewDraftMode(false)
    setActiveCaseId(record.id)
  }

  function startNewDraft() {
    setActiveCaseId('')
    setCaseForm({ sealReason: '' })
    setEditingAssetId('')
    setEditingAssetName('')
    setError('')
    setIsNewDraftMode(true)
    setLayers([])
    setPageSizes([])
    setSelectedLayerId(null)
    setActiveView('workbench')
  }

  function openCaseInWorkbench(record: SealCaseRecord) {
    setActiveCaseId(record.id)
    setError('')
    setIsNewDraftMode(false)
    setActiveView('workbench')
  }

  function logoutToLogin() {
    const shouldLogout = window.confirm('即将退出 Seal。退出会清除本次页面提示，未正式提交的用印单仍保留在草稿箱。')
    if (!shouldLogout) return

    setError('')
    setCaseForm({ sealReason: '' })
    setSelectedLayerId(null)
    setQuery('')
    try {
      window.sessionStorage.setItem('seal:lastLogoutNotice', '已退出 Seal，本次页面提示已清除；未正式提交的用印单仍保留在草稿箱。')
    } catch {
      // Session storage can be unavailable in restricted browser modes.
    }
    window.location.href = '/login'
  }

  function replaceAsset(record: SealAssetVersion) {
    setBootstrap((current) =>
      current
        ? {
            ...current,
            assets: current.assets.map((asset) => (asset.id === record.id ? record : asset)),
          }
        : current,
    )
  }

  const replaceAssetVersion = useCallback((previousAssetVersionId: string, record: SealAssetVersion) => {
    setBootstrap((current) =>
      current
        ? {
            ...current,
            assets: [
              record,
              ...current.assets
                .map((asset) => (asset.id === previousAssetVersionId ? { ...asset, enabled: false } : asset))
                .filter((asset) => asset.id !== record.id),
            ],
          }
        : current,
    )
  }, [])

  async function submitCase() {
    setIsSaving(true)
    setError('')
    try {
      const sealReason = caseForm.sealReason.trim()
      if (!sealReason) {
        setError('请先填写用印标题与事由；如果只是先上传合同，可以直接上传并生成未命名草稿。')
        return
      }
      const response = await createCase({
        title: titleFromReason(sealReason),
        sealReason,
      })
      replaceCase(response.case)
      setCaseForm({ sealReason: '' })
      setActiveView('workbench')
    } catch (submitError) {
      setError(submitError instanceof Error ? submitError.message : '用印单创建失败')
    } finally {
      setIsSaving(false)
    }
  }

  async function uploadProofFile(file: File | undefined) {
    if (!file) return
    await uploadForCase('approval-proof', file)
  }

  function uploadProofFromPaste(event: ReactClipboardEvent<HTMLElement>) {
    const file = proofFileFromClipboard(event)
    if (!file) return
    event.preventDefault()
    void uploadProofFile(file)
  }

  function uploadProofFromDrop(event: DragEvent<HTMLElement>) {
    event.preventDefault()
    const file = Array.from(event.dataTransfer.files).find((item) => item.type.startsWith('image/')) ?? event.dataTransfer.files[0]
    void uploadProofFile(file)
  }

  async function ensureCaseForUpload() {
    if (activeCase) return activeCase

    const response = await createCase(draftCaseInputFromReason(caseForm.sealReason))
    replaceCase(response.case)
    setCaseForm({ sealReason: '' })
    setActiveView('workbench')

    return response.case
  }

  async function uploadForCase(endpoint: 'approval-proof' | 'source-file', file: File | undefined) {
    if (!file) return
    setIsSaving(true)
    setError('')
    try {
      const targetCase = await ensureCaseForUpload()
      const response = await uploadCaseFile(targetCase.id, endpoint, file)
      replaceCase(response.case)
    } catch (uploadError) {
      setError(uploadError instanceof Error ? uploadError.message : '上传失败')
    } finally {
      setIsSaving(false)
    }
  }

  async function deleteCurrentUpload(endpoint: 'approval-proof' | 'source-file') {
    if (!activeCase) return
    setIsSaving(true)
    setError('')
    try {
      const response = await deleteCaseFile(activeCase.id, endpoint)
      replaceCase(response.case)
      if (endpoint === 'source-file') {
        setLayers([])
        setSelectedLayerId(null)
        setPageSizes([])
      }
    } catch (deleteError) {
      setError(
        deleteError instanceof Error
          ? deleteError.message
          : endpoint === 'approval-proof'
            ? 'OA 审批截图删除失败'
            : '合同文件删除失败',
      )
    } finally {
      setIsSaving(false)
    }
  }

  async function saveCurrentLayers() {
    if (!activeCase) return
    setIsSaving(true)
    setError('')
    try {
      const response = await saveLayers(activeCase.id, layers)
      replaceCase(response.case)
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : '图层保存失败')
    } finally {
      setIsSaving(false)
    }
  }

  async function finalizeCurrentCase() {
    if (!activeCase) return
    setIsSaving(true)
    setError('')
    try {
      await saveLayers(activeCase.id, layers)
      const response = await finalizeCase(activeCase.id)
      replaceCase(response.case)
      setActiveView('archive')
    } catch (finalizeError) {
      setError(finalizeError instanceof Error ? finalizeError.message : '归档失败')
    } finally {
      setIsSaving(false)
    }
  }

  async function submitAsset(file: File | undefined) {
    if (!file) return
    if (assetKind === 'stamp' && !bootstrap?.currentUser.isPlatformAdmin) {
      setError('公共印章只能由管理员添加')
      return
    }
    setIsSaving(true)
    setError('')
    try {
      const response = await uploadAsset({ file, kind: assetKind, name: assetName || file.name })
      setBootstrap((current) =>
        current
          ? {
              ...current,
              assets: [response.asset, ...current.assets.filter((asset) => asset.id !== response.asset.id)],
            }
          : current,
      )
      setAssetName('')
      setSelectedAssetId(response.asset.id)
    } catch (assetError) {
      setError(assetError instanceof Error ? assetError.message : '素材上传失败')
    } finally {
      setIsSaving(false)
    }
  }

  function startEditingAsset(asset: SealAssetVersion) {
    setEditingAssetId(asset.id)
    setEditingAssetName(asset.name)
  }

  async function saveAssetName(asset: SealAssetVersion) {
    const name = editingAssetName.trim()
    if (!name) {
      setError(asset.kind === 'stamp' ? '印章名称不能为空' : '签名名称不能为空')
      return
    }
    setIsSaving(true)
    setError('')
    try {
      const response = await updateAsset(asset.id, { name })
      replaceAsset(response.asset)
      setEditingAssetId('')
      setEditingAssetName('')
    } catch (assetError) {
      setError(assetError instanceof Error ? assetError.message : '素材编辑失败')
    } finally {
      setIsSaving(false)
    }
  }

  async function deleteAssetFromLibrary(asset: SealAssetVersion) {
    if (!window.confirm(`删除「${asset.name}」当前图片后，该印章会保留在素材管理中，可选中后粘贴新图片继续使用。历史归档记录会继续保留旧版本信息。`)) {
      return
    }
    setIsSaving(true)
    setError('')
    try {
      const response = await deleteAsset(asset.id)
      replaceAsset(response.asset)
      setSelectedLibraryAssetId(response.asset.id)
      if (selectedAssetId === asset.id) {
        setSelectedAssetId('')
      }
    } catch (assetError) {
      setError(assetError instanceof Error ? assetError.message : '素材删除失败')
    } finally {
      setIsSaving(false)
    }
  }

  const replaceAssetImageFromLibrary = useCallback(async (asset: SealAssetVersion, file: File | undefined) => {
    if (!file) return
    setIsSaving(true)
    setError('')
    try {
      const response = await replaceAssetImage(asset.id, file)
      replaceAssetVersion(asset.id, response.asset)
      setSelectedLibraryAssetId(response.asset.id)
      if (selectedAssetId === asset.id) {
        setSelectedAssetId(response.asset.id)
      }
    } catch (assetError) {
      setError(assetError instanceof Error ? assetError.message : '素材图片替换失败')
    } finally {
      setIsSaving(false)
    }
  }, [replaceAssetVersion, selectedAssetId])

  const pasteAssetImageFromLibrary = useCallback((asset: SealAssetVersion, clipboardData: DataTransfer | null) => {
    const file = imageFileFromClipboardData(clipboardData)
    if (!file || !bootstrap || !canManageAsset(asset, bootstrap.currentUser)) return false
    void replaceAssetImageFromLibrary(asset, file)

    return true
  }, [bootstrap, replaceAssetImageFromLibrary])

  useEffect(() => {
    if (activeView !== 'assets' || !selectedLibraryAsset || !bootstrap) return undefined
    const pasteTarget = selectedLibraryAsset
    if (!canManageAsset(pasteTarget, bootstrap.currentUser)) return undefined

    function handlePaste(event: globalThis.ClipboardEvent) {
      if (isSaving) return
      if (!pasteAssetImageFromLibrary(pasteTarget, event.clipboardData)) return
      event.preventDefault()
    }

    window.addEventListener('paste', handlePaste)

    return () => window.removeEventListener('paste', handlePaste)
  }, [activeView, bootstrap, isSaving, pasteAssetImageFromLibrary, selectedLibraryAsset])

  function addAssetLayer(
    asset: SealAssetVersion | null,
    placement: SealLayer['placement'] = 'normal',
    placementTarget?: { pageIndex: number; xRatio: number; yRatio: number },
  ) {
    if (!asset) return
    const pageIndex = placementTarget?.pageIndex ?? (placement === 'final-page' ? Math.max(0, (activeCase?.pageCount ?? 1) - 1) : 0)
    const pageSize = pageSizes[pageIndex] ?? DEFAULT_PAGE_SIZE
    const layer = createNormalStampLayer({
      assetId: asset.assetId,
      assetVersionId: asset.id,
      assetName: asset.name,
      kind: asset.kind,
      pageIndex,
      pageSize,
      placement,
    })
    const nextLayer = placementTarget
      ? {
          ...layer,
          xRatio: clampLayerPosition(placementTarget.xRatio, layer.widthRatio),
          yRatio: clampLayerPosition(placementTarget.yRatio, layer.heightRatio),
        }
      : layer
    setLayers((current) => [...current, nextLayer])
    setSelectedLayerId(nextLayer.id)
  }

  function addNormalLayer() {
    const stampAsset = selectedAsset?.kind === 'stamp' ? selectedAsset : selectPreferredAsset(enabledAssets, 'stamp')
    addAssetLayer(stampAsset, 'normal')
  }

  function addFinalStampLayer() {
    const stampAsset = selectedAsset?.kind === 'stamp' ? selectedAsset : selectPreferredAsset(enabledAssets, 'stamp')
    addAssetLayer(stampAsset, 'final-page')
  }

  function addSignatureLayer() {
    const signatureAsset = selectedAsset?.kind === 'signature' ? selectedAsset : selectPreferredAsset(enabledAssets, 'signature')
    addAssetLayer(signatureAsset, 'final-page')
  }

  function addConsecutiveLayerGroup() {
    const stampAsset = selectedAsset?.kind === 'stamp' ? selectedAsset : selectPreferredAsset(enabledAssets, 'stamp')
    if (!stampAsset || !activeCase) return
    const next = createConsecutiveSealLayers({
      assetId: stampAsset.assetId,
      assetVersionId: stampAsset.id,
      assetName: stampAsset.name,
      pageCount: Math.max(1, activeCase.pageCount),
      pageSize: pageSizes[0] ?? DEFAULT_PAGE_SIZE,
      yRatio: 0.38,
    })
    setLayers((current) => [...current.filter((layer) => layer.placement !== 'consecutive'), ...next])
    setSelectedLayerId(next[0]?.id ?? null)
  }

  function addDate() {
    const pageIndex = Math.max(0, (activeCase?.pageCount ?? 1) - 1)
    const layer = createDateLayer({ pageIndex, text: todayText() })
    setLayers((current) => [...current, layer])
    setSelectedLayerId(layer.id)
  }

  function addDateAt(target: { pageIndex: number; xRatio: number; yRatio: number }) {
    const layer = createDateLayer({ pageIndex: target.pageIndex, text: todayText() })
    const nextLayer = {
      ...layer,
      xRatio: clampLayerPosition(target.xRatio, layer.widthRatio),
      yRatio: clampLayerPosition(target.yRatio, layer.heightRatio),
    }
    setLayers((current) => [...current, nextLayer])
    setSelectedLayerId(nextLayer.id)
  }

  function placeDroppedTool(input: PdfWorkspaceDropInput) {
    if (input.tool === 'date') {
      addDateAt(input)
      return
    }

    if (input.tool === 'signature') {
      const signatureAsset = selectedAsset?.kind === 'signature' ? selectedAsset : selectPreferredAsset(enabledAssets, 'signature')
      addAssetLayer(signatureAsset, 'final-page', input)
      return
    }

    const stampAsset = selectedAsset?.kind === 'stamp' ? selectedAsset : selectPreferredAsset(enabledAssets, 'stamp')
    addAssetLayer(stampAsset, input.tool === 'final-stamp' ? 'final-page' : 'normal', input)
  }

  function dragTool(tool: PdfWorkspaceDropTool, event: DragEvent<HTMLButtonElement>) {
    event.dataTransfer.setData('application/x-seal-tool', tool)
    event.dataTransfer.effectAllowed = 'copy'
  }

  function updateLayer(id: string, patch: Partial<SealLayer>, groupPatch = false) {
    setLayers((current) => {
      const source = current.find((layer) => layer.id === id)
      const groupId = source?.groupId
      return current.map((layer) => {
        if (groupPatch && groupId && layer.groupId === groupId) {
          const widthRatio = patch.widthRatio ?? layer.widthRatio
          return {
            ...layer,
            yRatio: patch.yRatio ?? layer.yRatio,
            widthRatio,
            heightRatio: patch.heightRatio ?? layer.heightRatio,
            rotation: patch.rotation ?? layer.rotation,
            xRatio: patch.widthRatio === undefined ? layer.xRatio : Math.max(0, 1 - widthRatio),
          }
        }
        return layer.id === id ? { ...layer, ...patch } : layer
      })
    })
  }

  function removeSelectedLayer() {
    if (!selectedLayerId) return
    const selected = layers.find((layer) => layer.id === selectedLayerId)
    setLayers((current) =>
      selected?.placement === 'consecutive' && selected.groupId
        ? current.filter((layer) => layer.groupId !== selected.groupId)
        : current.filter((layer) => layer.id !== selectedLayerId),
    )
    setSelectedLayerId(null)
  }

  const selectedLayerWidth = useMemo(() => {
    if (!selectedLayer) return 0
    return layerWidthMillimeters(selectedLayer, selectedPageSize(pageSizes, selectedLayer))
  }, [pageSizes, selectedLayer])

  if (isLoading) {
    return <main className="loading-screen">Seal 正在加载...</main>
  }

  if (!bootstrap) {
    return (
      <main className="login-shell">
        <section className="login-panel">
          <h1>Seal 无法打开</h1>
          <p>{error || '请先登录 PassAuth 并确认 Seal 模块访问已开通。'}</p>
          <Button variant="primary" onClick={() => { window.location.href = '/login?next=/seal/' }}>
            前往登录
          </Button>
        </section>
      </main>
    )
  }

  return (
    <div className={sidebarCollapsed ? 'app-shell app-shell--sidebar-collapsed' : 'app-shell'}>
      <aside className="sidebar">
        <div className="sidebar-top">
          <div className="brand-block">
            <strong>Seal</strong>
            <span>用印归档</span>
          </div>
          <SidebarCollapseButton collapsed={sidebarCollapsed} onToggle={() => setSidebarCollapsed((value) => !value)} />
        </div>
        <nav className="nav-list sidebar-main-nav" aria-label="Seal 导航">
          <button className={activeView === 'workbench' ? 'nav-item active' : 'nav-item'} type="button" onClick={() => setActiveView('workbench')}>
            <FileSignature size={16} />
            <span className="nav-item__label">工作台</span>
          </button>
          <button className={activeView === 'drafts' ? 'nav-item active' : 'nav-item'} type="button" onClick={() => setActiveView('drafts')}>
            <Inbox size={16} />
            <span className="nav-item__label">草稿箱</span>
          </button>
          <button className={activeView === 'archive' ? 'nav-item active' : 'nav-item'} type="button" onClick={() => setActiveView('archive')}>
            <Archive size={16} />
            <span className="nav-item__label">用印记录</span>
          </button>
          <button className={activeView === 'assets' ? 'nav-item active' : 'nav-item'} type="button" onClick={() => setActiveView('assets')}>
            <Stamp size={16} />
            <span className="nav-item__label">印章库</span>
          </button>
        </nav>
        <AppSwitchMenu options={APP_SWITCH_OPTIONS} collapsed={sidebarCollapsed} />
        <div className="sidebar-footer">
          <div title={bootstrap.currentUser.username}>
            <strong>{bootstrap.currentUser.displayName || bootstrap.currentUser.username}</strong>
            <span>{permissionSummary(bootstrap.currentUser)}</span>
          </div>
          <IconButton label="退出到登录页" icon={<LogOut size={15} />} light={false} onClick={logoutToLogin} />
        </div>
      </aside>

      <main className="main-content">
        <header className="workspace-header">
          <div>
            <p className="eyebrow">Seal workspace</p>
            <h1>
              {activeView === 'workbench'
                ? caseDisplayTitle(activeCase)
                : activeView === 'drafts'
                  ? '草稿箱'
                  : activeView === 'archive'
                    ? '正式用印归档'
                    : '印章与签名库'}
            </h1>
          </div>
          <div className="page-actions">
            <Button icon={<Plus size={15} />} onClick={startNewDraft}>新建用印</Button>
            <Button
              disabled={activeView !== 'workbench' || !activeCase || isSaving}
              icon={<CheckCircle2 size={15} />}
              variant="primary"
              onClick={() => void finalizeCurrentCase()}
            >
              正式提交并归档 / 导出 PDF
            </Button>
          </div>
        </header>
        {error ? <p className="error-banner">{error}</p> : null}
        {activeView === 'workbench' ? (
          <section aria-label="Seal 工作台" className="seal-workbench">
            <section className="pdf-panel panel" aria-label="PDF 预览用印">
              <div className="panel-heading">
                <div>
                  <h2>PDF 预览用印</h2>
                  <span className="muted">所有印章、签名、日期和骑缝章都在预览页内操作。</span>
                </div>
                <div className="panel-tools">
                  <Button disabled={!activeCase || isSaving} icon={<Save size={14} />} onClick={() => void saveCurrentLayers()}>
                    保存图层
                  </Button>
                </div>
              </div>
              <div className="upload-strip">
                <label className="upload-button">
                  <FileText size={14} />
                  上传合同 PDF/Word
                  <input
                    accept=".pdf,.doc,.docx,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document"
                    aria-label="上传合同 PDF/Word"
                    type="file"
                    onChange={(event) => void uploadForCase('source-file', fileFromInput(event))}
                  />
                </label>
                <span className="upload-strip__filename">{activeCase?.sourceFileName || '未上传合同'}</span>
                {activeCase?.sourceFileName ? (
                  <button
                    aria-label="删除当前合同"
                    className="inline-danger-button"
                    disabled={isSaving}
                    type="button"
                    onClick={() => void deleteCurrentUpload('source-file')}
                  >
                    <Trash2 size={13} />
                    <span>删除当前合同</span>
                  </button>
                ) : null}
              </div>
              <PdfWorkspace
                assets={enabledAssets}
                layers={layers}
                pdfUrl={pdfUrl}
                selectedLayer={selectedLayer}
                selectedLayerId={selectedLayerId}
                selectedLayerWidth={selectedLayerWidth}
                onChangeLayer={updateLayer}
                onChangeSelectedLayerText={(text) => {
                  if (selectedLayer) updateLayer(selectedLayer.id, { text })
                }}
                onDeleteSelectedLayer={removeSelectedLayer}
                onDropTool={placeDroppedTool}
                onPageSizesChange={setPageSizes}
                onSelectLayer={setSelectedLayerId}
              />
            </section>

            <aside aria-label="操作细节" className="workspace-side-panel panel">
              <section className="side-panel-section">
                <div className="panel-heading panel-heading--compact">
                  <h2>新建用印</h2>
                </div>
                <form className="case-create-form" onSubmit={(event) => { event.preventDefault(); void submitCase() }}>
                  <label>
                    用印标题与事由
                    <textarea
                      aria-label="用印标题与事由"
                      placeholder="例如：客户年度采购协议，审批完成后需加盖合同章"
                      rows={3}
                      value={caseForm.sealReason}
                      onChange={(event) => setCaseForm({ sealReason: event.target.value })}
                    />
                  </label>
                  <Button disabled={isSaving} icon={<Plus size={14} />} type="submit" variant="primary">创建用印单</Button>
                </form>
              </section>

              <section className="side-panel-section">
                <div className="panel-heading panel-heading--compact">
                  <h2>OA 审批截图</h2>
                </div>
                <div
                  aria-label="OA 审批截图粘贴或上传"
                  className="proof-dropzone"
                  role="group"
                  tabIndex={0}
                  onDragOver={(event) => event.preventDefault()}
                  onDrop={uploadProofFromDrop}
                  onPaste={uploadProofFromPaste}
                >
                  <ClipboardPaste size={18} />
                  <strong>粘贴或上传审批截图</strong>
                  <span>截图内容应包含整个审批流程以及上传附件文档的截图。</span>
                  <label className="upload-button">
                    <Upload size={14} />
                    选择 OA 审批截图
                    <input
                      aria-label="选择 OA 审批截图"
                      accept="image/png,image/jpeg,image/webp"
                      type="file"
                      onChange={(event) => void uploadProofFile(fileFromInput(event))}
                    />
                  </label>
                  {approvalProofUrl ? (
                    <figure className="proof-preview">
                      <img alt="OA 审批截图预览" src={approvalProofUrl} />
                      <div className="proof-preview__meta">
                        <figcaption>{activeCase?.approvalProofFileName}</figcaption>
                        <button
                          aria-label="删除 OA 审批截图"
                          className="inline-danger-button"
                          disabled={isSaving}
                          type="button"
                          onClick={() => void deleteCurrentUpload('approval-proof')}
                        >
                          <Trash2 size={13} />
                          <span>删除</span>
                        </button>
                      </div>
                    </figure>
                  ) : (
                    <span className="file-status">尚未上传 OA 截图</span>
                  )}
                </div>
              </section>

              <section className="side-panel-section">
                <div className="panel-heading panel-heading--compact">
                  <h2>用印工具</h2>
                </div>
                <div className="tool-section">
                  <label>
                    素材类型
                    <select value={assetKind} onChange={(event) => setAssetKind(event.target.value as SealAssetVersion['kind'])}>
                      <option value="stamp">印章</option>
                      <option value="signature">签名</option>
                    </select>
                  </label>
                  <label>
                    选择素材
                    <select value={selectedAssetId} onChange={(event) => setSelectedAssetId(event.target.value)}>
                      {enabledAssets.filter((asset) => asset.kind === assetKind).map((asset) => (
                        <option key={asset.id} value={asset.id}>{asset.name}</option>
                      ))}
                    </select>
                  </label>
                  <div className="button-grid">
                    <Button
                      draggable
                      disabled={!selectPreferredAsset(enabledAssets, 'stamp')}
                      icon={<Stamp size={14} />}
                      title="拖到 PDF 或点击放置"
                      onClick={addNormalLayer}
                      onDragStart={(event) => dragTool('normal-stamp', event)}
                    >
                      普通盖章
                    </Button>
                    <Button disabled={!selectPreferredAsset(enabledAssets, 'stamp')} icon={<PanelLeft size={14} />} onClick={addConsecutiveLayerGroup}>
                      骑缝章
                    </Button>
                    <Button
                      draggable
                      disabled={!selectPreferredAsset(enabledAssets, 'stamp')}
                      icon={<Stamp size={14} />}
                      title="拖到 PDF 或点击放置"
                      onClick={addFinalStampLayer}
                      onDragStart={(event) => dragTool('final-stamp', event)}
                    >
                      末页盖章
                    </Button>
                    <Button
                      draggable
                      disabled={!selectPreferredAsset(enabledAssets, 'signature')}
                      icon={<PenLine size={14} />}
                      title="拖到 PDF 或点击放置"
                      onClick={addSignatureLayer}
                      onDragStart={(event) => dragTool('signature', event)}
                    >
                      放置签名
                    </Button>
                    <Button draggable icon={<FileText size={14} />} title="拖到 PDF 或点击放置" onClick={addDate} onDragStart={(event) => dragTool('date', event)}>
                      日期
                    </Button>
                  </div>
                </div>
              </section>
            </aside>
          </section>
        ) : null}

        {activeView === 'drafts' ? (
          <section className="archive-view panel" aria-label="草稿箱">
            <div className="archive-toolbar archive-toolbar--split">
              <label className="search-box">
                <Search size={15} />
                <input placeholder="搜索草稿标题、事由、操作人、文件名" value={query} onChange={(event) => setQuery(event.target.value)} />
              </label>
              <span className="muted">未正式提交并导出的用印单会保留在草稿箱。</span>
            </div>
            <div className="archive-table-wrap">
              <table className="archive-table">
                <thead>
                  <tr>
                    <th>标题</th>
                    <th>状态</th>
                    <th>操作人</th>
                    <th>用印事由</th>
                    <th>文件</th>
                    <th>更新时间</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredDraftCases.length > 0 ? (
                    filteredDraftCases.map((record) => (
                      <tr key={record.id}>
                        <td>{caseDisplayTitle(record)}</td>
                        <td>{statusLabel(record.status)}</td>
                        <td>{record.operatorDisplayName}</td>
                        <td>{caseDisplayReason(record)}</td>
                        <td>{record.sourceFileName || '-'}</td>
                        <td>{record.updatedAt}</td>
                        <td>
                          <TextAction aria-label={`继续编辑 ${caseDisplayTitle(record)}`} onClick={() => openCaseInWorkbench(record)}>
                            继续编辑
                          </TextAction>
                        </td>
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td colSpan={7}>暂无草稿</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
        ) : null}

        {activeView === 'archive' ? (
          <section className="archive-view panel">
            <div className="archive-toolbar">
              <label className="search-box">
                <Search size={15} />
                <input placeholder="搜索标题、事由、操作人、文件名" value={query} onChange={(event) => setQuery(event.target.value)} />
              </label>
            </div>
            <div className="archive-table-wrap">
              <table className="archive-table">
                <thead>
                  <tr>
                    <th>标题</th>
                    <th>状态</th>
                    <th>操作人</th>
                    <th>用印事由</th>
                    <th>调用资产</th>
                    <th>文件</th>
                    <th>归档时间</th>
                    <th>操作</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredArchivedCases.length > 0 ? (
                    filteredArchivedCases.map((record) => (
                      <tr key={record.id}>
                        <td>{caseDisplayTitle(record)}</td>
                        <td>{statusLabel(record.status)}</td>
                        <td>{record.operatorDisplayName}</td>
                        <td>{caseDisplayReason(record)}</td>
                        <td>
                          {caseAssetUsage(record).length > 0 ? (
                            <div className="usage-list">
                              {caseAssetUsage(record).map((asset) => (
                                <span className="usage-pill" key={asset.id}>
                                  {asset.type}：{asset.label}{asset.count > 1 ? ` ×${asset.count}` : ''}
                                </span>
                              ))}
                            </div>
                          ) : (
                            '-'
                          )}
                        </td>
                        <td>{record.sourceFileName || '-'}</td>
                        <td>{record.archivedAt || '-'}</td>
                        <td>
                          <a className="text-action" href={sealedPdfUrl(record.id)}>下载 PDF</a>
                        </td>
                      </tr>
                    ))
                  ) : (
                    <tr>
                      <td colSpan={8}>暂无正式用印记录</td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </section>
        ) : null}

        {activeView === 'assets' ? (
          <section className="assets-view">
            <form className="asset-upload panel" onSubmit={(event) => event.preventDefault()}>
              <div className="panel-heading">
                <div>
                  <h2>上传素材</h2>
                  <span className="muted">公共印章由管理员维护，签名由本人维护。</span>
                </div>
              </div>
              <label className="asset-upload__field">
                素材类型
                <select value={assetKind} onChange={(event) => setAssetKind(event.target.value as SealAssetVersion['kind'])}>
                  <option value="stamp">公共印章</option>
                  <option value="signature">我的签名</option>
                </select>
              </label>
              <label className="asset-upload__field">
                素材名称
                <input
                  disabled={assetKind === 'stamp' && !bootstrap.currentUser.isPlatformAdmin}
                  placeholder="素材名称"
                  value={assetName}
                  onChange={(event) => setAssetName(event.target.value)}
                />
              </label>
              {assetKind === 'stamp' && !bootstrap.currentUser.isPlatformAdmin ? (
                <p className="permission-note">公共印章只能由管理员添加、编辑和删除。</p>
              ) : (
                <div className="asset-file-field">
                  <label className="upload-button upload-button--full">
                    <Upload size={14} />
                    上传图片
                    <input
                      accept="image/png,image/jpeg"
                      aria-label={assetKind === 'stamp' ? '上传公共印章图片' : '上传签名图片'}
                      type="file"
                      onChange={(event) => void submitAsset(fileFromInput(event))}
                    />
                  </label>
                  <span>支持 PNG、JPG、JPEG。上传后会生成新的素材版本。</span>
                </div>
              )}
            </form>
            <section className="asset-list-panel panel">
              <div className="panel-heading">
                <div>
                  <h2>素材管理</h2>
                  <span className="muted">删除或替换会停止旧版本继续用印；历史归档仍保留调用版本。</span>
                </div>
              </div>
              <div className="asset-list">
              {libraryAssets.length === 0 ? (
                <p className="asset-list-empty">暂无可用素材。</p>
              ) : null}
              {libraryAssets.map((asset) => {
                const canManageCurrentAsset = canManageAsset(asset, bootstrap.currentUser)
                const isSelectedAsset = selectedLibraryAssetId === asset.id

                return (
                <article
                  aria-label={`${asset.name} 素材卡片`}
                  className={[
                    asset.enabled ? 'asset-card' : 'asset-card asset-card--disabled',
                    isSelectedAsset ? 'asset-card--selected' : '',
                  ].filter(Boolean).join(' ')}
                  key={asset.id}
                  tabIndex={0}
                  onClick={() => setSelectedLibraryAssetId(asset.id)}
                  onFocus={() => setSelectedLibraryAssetId(asset.id)}
                  onPaste={(event) => {
                    if (!pasteAssetImageFromLibrary(asset, event.clipboardData)) return
                    event.preventDefault()
                  }}
                >
                  {asset.enabled ? (
                    <img alt={asset.name} src={assetImageUrl(asset.id)} />
                  ) : (
                    <div aria-label={`${asset.name} 图片已删除`} className="asset-card__image-empty">
                      <Upload size={16} />
                      <span>粘贴新图片</span>
                    </div>
                  )}
                  <div className="asset-card__body">
                    {editingAssetId === asset.id ? (
                      <form
                        className="asset-edit-form"
                        onSubmit={(event) => {
                          event.preventDefault()
                          void saveAssetName(asset)
                        }}
                      >
                        <input
                          aria-label={`编辑 ${asset.name} 名称`}
                          value={editingAssetName}
                          onChange={(event) => setEditingAssetName(event.target.value)}
                        />
                        <Button disabled={isSaving} icon={<Save size={13} />} type="submit">保存</Button>
                        <Button
                          disabled={isSaving}
                          onClick={() => {
                            setEditingAssetId('')
                            setEditingAssetName('')
                          }}
                        >
                          取消
                        </Button>
                      </form>
                    ) : (
                      <>
                        <strong>{asset.name}</strong>
                        <span>
                          {assetTypeLabel(asset)} · {asset.enabled ? '启用' : '图片已删除'} · 版本 {asset.id.slice(-6)}
                        </span>
                        <span className="asset-card__hint">
                          {isSelectedAsset ? '已选中，可直接粘贴新图片' : '点击选中后可粘贴新图片'}
                        </span>
                      </>
                    )}
                  </div>
                  <div className="asset-card__actions">
                    {canManageCurrentAsset ? (
                      <>
                        <button
                          aria-label={`编辑 ${asset.name}`}
                          className="asset-action-button"
                          disabled={isSaving || editingAssetId === asset.id}
                          type="button"
                          onClick={() => startEditingAsset(asset)}
                        >
                          <Pencil size={13} />
                          <span>编辑</span>
                          </button>
                        <label
                          aria-label={`替换 ${asset.name} 图片`}
                          className={isSaving ? 'asset-action-button asset-action-button--disabled' : 'asset-action-button'}
                        >
                          <Upload size={13} />
                          <span>{asset.enabled ? '替换图片' : '上传图片'}</span>
                          <input
                            accept="image/png,image/jpeg"
                            aria-label={`替换 ${asset.name} 图片文件`}
                            disabled={isSaving}
                            type="file"
                            onChange={(event) => void replaceAssetImageFromLibrary(asset, fileFromInput(event))}
                          />
                        </label>
                        {asset.enabled ? (
                          <button
                            aria-label={`删除 ${asset.name} 图片`}
                            className="asset-action-button asset-action-button--danger"
                            disabled={isSaving}
                            type="button"
                            onClick={() => void deleteAssetFromLibrary(asset)}
                          >
                            <Trash2 size={13} />
                            <span>删除图片</span>
                          </button>
                        ) : null}
                      </>
                    ) : (
                      <span className="asset-card__locked">仅管理员可管理</span>
                    )}
                  </div>
                </article>
                )
              })}
              </div>
            </section>
          </section>
        ) : null}
      </main>
    </div>
  )
}
