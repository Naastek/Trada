import { SidebarUserMenu, SidebarUserMenuAction } from '@trada/ui/shell'
import { isReadOnlyPreviewActive } from '@trada/shared/browserTransport'
import { readAllowedSearchParam, replaceSearchParams } from '@trada/shared/navigationState'
import { getAppReleaseVersion } from '@trada/shared/releaseVersions'
import { TRADA_DEPLOY_BASE_PATHS, TRADA_LOGIN_PATH } from '@trada/shared/runtimeTopology'
import { appSwitchOptionsFor } from '@trada/ui/appSwitch'
import { SessionExpiredDialog, AccessDeniedScreen as SharedAccessDeniedScreen, PassAuthRedirectScreen as SharedPassAuthRedirectScreen, } from '@trada/ui/authScreens'
import { ChoiceSelectControl } from '@trada/ui/choiceSelect'
import { Button, ButtonLink, TextAction, TextActionLink } from '@trada/ui/controls'
import { displayRemark } from '@trada/ui/displayRemark'
import { FileInput, SearchField, SelectField } from '@trada/ui/form'
import { TableActions } from '@trada/ui/layout'
import { notifySessionRevoked, useIdleSessionGuard } from '@trada/ui/sessionGuard'
import { AppShell, MobileMenuLogoutAction } from '@trada/ui/shell'
import { EmptyState, ErrorState, FullscreenState, LoadingState } from '@trada/ui/states'
import { HelpTip, Modal, ModalActions, Page, Panel, useConfirmDialog } from '@trada/ui/surfaces'
import { TableEmptyState } from '@trada/ui/table'
import { PendingCountBadge } from '@trada/ui/pendingCount'
import { ToastMessage } from '@trada/ui/toast'
import { Archive, CheckCircle2, CircleAlert, CircleX, Crop, FileSignature, FileText, FolderPlus, Inbox, Link2, LogOut, PanelLeft, Pencil, PenLine, Plus, Save, Stamp, Trash2, Upload, } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, } from 'react'
import { FeishuAdminWorkspace, type FeishuAdminWorkspaceHandle } from './workspaces/FeishuAdminWorkspace'

import type { FeishuBatchFinalizeFile, FeishuBatchWorkbench, FeishuImportFailure, SealAssetFolder, SealAssetVersion, SealCaseRecord, SealLayer } from '../shared/types'
import { acknowledgeFeishuImportFailure, assetImageUrl, caseApprovalProofUrl, casePdfUrl, closeInboxCase, completeFeishuBatchItem, createAssetFolder, createCase, deleteAsset, deleteCase, deleteCaseFile, dismissCompletedInboxCase, fetchBootstrap, fetchFeishuBatch, fetchFeishuBindUrl, fetchFeishuImportFailures, finalizeCase, finalizeFeishuBatch, previewContractPdf, refreshPassAuthSession, retryFeishuImportFailure, replaceAssetImage, requestErrorMessage, revokePassAuthSession, saveLayers, sealedPdfUrl, SESSION_EXPIRED_EVENT, skipFeishuBinding, transferInboxCase, updateAsset, updateAssetFolder, updateCaseInfo, uploadAsset, uploadCaseFile, verifyCaseStampRequirements, type BootstrapPayload } from './api/client'
import { FeishuBatchAttachmentSelector } from './components/FeishuBatchAttachmentSelector'
import { TaskAttachmentNames } from './components/TaskAttachmentNames'
import { PdfWorkspace, type PdfWorkspaceDropInput, type PdfWorkspaceDropTool } from './components/PdfWorkspace'
import { dispatchToast } from './components/toastEvents'
import { createConsecutiveSealLayers, createDateLayer, createNormalStampLayer, layerWidthMillimeters, synchronizeConsecutiveSealLayers, type PageSizeMillimeters, } from './layerGeometry'
import { AssetImageSettingsDialog } from './workspaces/AssetImageSettingsDialog'
import { prepareCaseWorkspace } from './api/client'

const WORKING_PAPER_VERSION = 'Trada Seal A4 working paper v1'
const CLOSE_TASK_REASON_OPTIONS = [
  { value: '实体印章已用印', label: '实体印章已用印' },
  { value: '不需要了', label: '不需要了' },
  { value: '文件上传错误，重新走流程', label: '文件上传错误，重新走流程' },
]

type ViewKey = 'workbench' | 'drafts' | 'archive' | 'assets' | 'feishu'
type SealPermissionKey =
  | 'page.workbench'
  | 'page.drafts'
  | 'page.archive'
  | 'page.assets'
  | 'page.feishu.manage'
  | 'case.read'
  | 'case.create'
  | 'case.update'
  | 'case.delete_draft'
  | 'case.finalize'
  | 'case.download_pdf'
  | 'asset.read'
  | 'asset.stamp.manage'
  | 'asset.folder.manage'
  | 'asset.signature.manage'

type LeaveIntent =
  | { type: 'logout' }
  | { type: 'new-draft' }
  | { type: 'view'; view: ViewKey }

interface LocalDraftFiles {
  approvalProofFile: File | null
  approvalProofFileName: string
  approvalProofPreviewUrl: string
  approvalProofRemoved: boolean
  sourceFile: File | null
  sourceFileName: string
  sourcePreviewUrl: string
  sourceRemoved: boolean
}

const APP_SWITCH_OPTIONS = appSwitchOptionsFor('seal')
const SEAL_NAV_ITEMS: Array<{ view: ViewKey; label: string; icon: typeof FileSignature; permissionKey: SealPermissionKey }> = [
  { view: 'workbench', label: '工作台', icon: FileSignature, permissionKey: 'page.workbench' },
  { view: 'drafts', label: '草稿箱', icon: Inbox, permissionKey: 'page.drafts' },
  { view: 'archive', label: '操作日志', icon: Archive, permissionKey: 'page.archive' },
  { view: 'assets', label: '印章库', icon: Stamp, permissionKey: 'page.assets' },
  { view: 'feishu', label: '飞书集成', icon: Link2, permissionKey: 'page.feishu.manage' },
]
const ADMIN_ONLY_VIEWS = new Set<ViewKey>(['assets', 'feishu'])
const DEFAULT_PAGE_SIZE: PageSizeMillimeters = { widthMm: 210, heightMm: 297 }
const ALL_STAMP_FOLDER_ID = 'all-stamps'
const UNFILED_STAMP_FOLDER_ID = 'unfiled-stamps'
const PENDING_CASE_TITLE = '未填写用印标题'
const PENDING_CASE_REASON = '未填写用印事由'
const PENDING_CASE_INPUT = { title: PENDING_CASE_TITLE, sealReason: PENDING_CASE_REASON }
const EMPTY_LOCAL_DRAFT_FILES: LocalDraftFiles = {
  approvalProofFile: null,
  approvalProofFileName: '',
  approvalProofPreviewUrl: '',
  approvalProofRemoved: false,
  sourceFile: null,
  sourceFileName: '',
  sourcePreviewUrl: '',
  sourceRemoved: false,
}
const SEAL_DATE_TIME_FORMATTER = new Intl.DateTimeFormat('zh-CN', {
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})

function formatSealDateTime(value: string | null | undefined) {
  if (!value) return '-'
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '-' : SEAL_DATE_TIME_FORMATTER.format(date)
}

function formatFeishuFailureIdentity(failure: FeishuImportFailure) {
  const identities: string[] = []
  if (failure.tradaUsername) identities.push(`Trada：${failure.tradaUsername}`)
  if (failure.feishuUserName) {
    identities.push(`飞书：${failure.feishuUserName}`)
  } else if (failure.applicantFeishuUserId) {
    identities.push(`飞书 ID：${failure.applicantFeishuUserId}`)
  }
  return identities.join('；') || '未识别飞书用户'
}


function canCreateObjectUrl() {
  return typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function'
}

function createObjectUrl(blob: Blob) {
  return canCreateObjectUrl() ? URL.createObjectURL(blob) : ''
}

function revokeObjectUrl(url: string) {
  if (url && typeof URL !== 'undefined' && typeof URL.revokeObjectURL === 'function') {
    URL.revokeObjectURL(url)
  }
}

function revokeLocalDraftFileUrls(files: LocalDraftFiles) {
  revokeObjectUrl(files.approvalProofPreviewUrl)
  revokeObjectUrl(files.sourcePreviewUrl)
}

function todayText() {
  const date = new Date()
  return `${date.getFullYear()}/${String(date.getMonth() + 1).padStart(2, '0')}/${String(date.getDate()).padStart(2, '0')}`
}

function statusLabel(status: SealCaseRecord['status']) {
  if (status === 'archived') return '已归档'
  if (status === 'closed') return '已关闭'
  if (status === 'ready') return '待盖章'
  return '草稿'
}

function caseDisplayTitle(record: SealCaseRecord | null) {
  return record?.title.trim() || PENDING_CASE_TITLE
}

function caseDisplayReason(record: SealCaseRecord) {
  return record.sealReason
}

function hasPendingCaseInfo(record: SealCaseRecord) {
  return record.title.trim() === PENDING_CASE_TITLE && record.sealReason.trim() === PENDING_CASE_REASON
}

function caseFormText(record: SealCaseRecord) {
  if (hasPendingCaseInfo(record)) return ''

  const title = record.title.trim()
  const reason = record.sealReason.trim()

  if (!title) return reason
  if (!reason || reason === title || reason.startsWith(`${title}\n`)) return reason || title

  return `${title}\n${reason}`
}

function selectedPageSize(pageSizes: PageSizeMillimeters[], layer: SealLayer | null) {
  return pageSizes[layer?.pageIndex ?? 0] ?? DEFAULT_PAGE_SIZE
}

function layerDisplayWidthMillimeters(layer: SealLayer, pageSize: PageSizeMillimeters) {
  const layerWidth = layerWidthMillimeters(layer, pageSize)
  if (layer.placement === 'consecutive' && layer.clip) {
    return layerWidth / layer.clip.widthRatio
  }
  return layerWidth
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

function caseInfoInputFromReason(typedReason: string) {
  const value = typedReason.trim()
  if (!value) return null

  return { title: titleFromReason(value), sealReason: value }
}

function caseInfoMatchesRecord(record: SealCaseRecord, input: { title: string; sealReason: string; oaExternalRef?: string }) {
  return (
    record.title.trim() === input.title &&
    (record.sealReason.trim() === input.sealReason || caseFormText(record) === input.sealReason) &&
    (record.oaExternalRef || '') === (input.oaExternalRef ?? '')
  )
}

function imageFileFromClipboardData(clipboardData: DataTransfer | null) {
  const items = Array.from(clipboardData?.items ?? [])
  const imageItem = items.find((item) => item.kind === 'file' && item.type.startsWith('image/'))

  return imageItem?.getAsFile() ?? undefined
}

function assetFolderLabel(asset: Pick<SealAssetVersion, 'folderId'>, folders: SealAssetFolder[]) {
  if (!asset.folderId) return '未分类'

  return folders.find((folder) => folder.id === asset.folderId)?.name ?? '未知文件夹'
}

function assetVersionTime(asset: SealAssetVersion) {
  return new Date(asset.createdAt).getTime() || 0
}

function approvedTaskStampAssets(record: SealCaseRecord, assets: SealAssetVersion[]) {
  if (!record.companyFolderId?.trim()) return []
  const allowed = new Set(record.allowedStampAssetIds ?? [])
  const latest = new Map<string, SealAssetVersion>()
  for (const asset of assets) {
    const current = latest.get(asset.assetId)
    if (!current || assetVersionTime(asset) > assetVersionTime(current)) latest.set(asset.assetId, asset)
  }
  return Array.from(latest.values()).filter((asset) => asset.enabled && asset.kind === 'stamp'
    && allowed.has(asset.assetId) && asset.folderId === record.companyFolderId)
}

function taskStampRequirementsNeedReview(record: SealCaseRecord) {
  return record.source === 'feishu' && (record.stampRequirementStatus === 'needs_review'
    || (!record.stampRequirementStatus && new Set(record.allowedStampAssetIds ?? []).size > 1))
}

function missingRequiredStampAssetIds(record: SealCaseRecord, layers: SealLayer[], assets: SealAssetVersion[]) {
  if (record.source !== 'feishu' || taskStampRequirementsNeedReview(record)) return []
  const approved = new Map(approvedTaskStampAssets(record, assets).map((asset) => [asset.id, asset.assetId]))
  const covered = new Set(layers.filter((layer) => layer.type === 'stamp'
    && layer.assetVersionId && approved.get(layer.assetVersionId) === layer.assetId).map((layer) => layer.assetId))
  return [...new Set(record.requiredStampAssetIds ?? [])].filter((id) => !covered.has(id))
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
  const usage = new Map<string, {
    consecutiveGroups: Map<string, Set<number>>
    id: string
    label: string
    normalCount: number
    type: string
  }>()
  for (const layer of record.layers) {
    if (!layer.assetVersionId) continue
    const key = `${layer.type}:${layer.assetVersionId}:${layer.assetName ?? ''}`
    let current = usage.get(key)
    if (!current) {
      current = {
        consecutiveGroups: new Map(),
        id: key,
        label: layer.assetName || '未命名资产',
        normalCount: 0,
        type: layerAssetTypeLabel(layer),
      }
      usage.set(key, current)
    }

    if (layer.placement === 'consecutive') {
      const groupId = layer.groupId || `legacy:${key}`
      const pages = current.consecutiveGroups.get(groupId) ?? new Set<number>()
      pages.add(layer.pageIndex)
      current.consecutiveGroups.set(groupId, pages)
    } else {
      current.normalCount += 1
    }
  }

  return Array.from(usage.values()).map((asset) => {
    const consecutiveGroupCount = asset.consecutiveGroups.size
    const consecutivePageCount = Array.from(asset.consecutiveGroups.values())
      .reduce((count, pages) => count + pages.size, 0)
    const details: string[] = []

    if (asset.type === '印章' && asset.normalCount > 0) {
      details.push(`普通章 ${asset.normalCount}处`)
    } else if (asset.type === '签名' && asset.normalCount > 0) {
      details.push(`${asset.normalCount}处`)
    }
    if (consecutiveGroupCount > 0) {
      const pageLabel = consecutiveGroupCount === 1 ? `${consecutivePageCount}页` : `共${consecutivePageCount}页`
      details.push(`骑缝章 ${consecutiveGroupCount}组（${pageLabel}）`)
    }

    return {
      id: asset.id,
      label: asset.label,
      summary: `${asset.type}：${asset.label}${details.length > 0 ? ` · ${details.join(' · ')}` : ''}`,
    }
  })
}

const SEAL_ROLE_PERMISSION_FALLBACKS: Record<NonNullable<BootstrapPayload['currentUser']['role']>, SealPermissionKey[]> = {
  admin: ['page.workbench', 'page.drafts', 'page.archive', 'page.assets', 'page.feishu.manage', 'case.read', 'case.create', 'case.update', 'case.delete_draft', 'case.finalize', 'case.download_pdf', 'asset.read', 'asset.stamp.manage', 'asset.folder.manage', 'asset.signature.manage'],
  operator: ['page.workbench', 'page.drafts', 'page.archive', 'page.assets', 'case.read', 'case.create', 'case.update', 'case.delete_draft', 'case.finalize', 'case.download_pdf', 'asset.read', 'asset.signature.manage'],
}

function hasSealPermission(currentUser: BootstrapPayload['currentUser'], permissionKey: SealPermissionKey) {
  const effectivePermissionKeys = currentUser.effectivePermissionKeys
  if (Array.isArray(effectivePermissionKeys)) {
    return effectivePermissionKeys.includes(permissionKey)
  }

  return currentUser.role ? SEAL_ROLE_PERMISSION_FALLBACKS[currentUser.role]?.includes(permissionKey) ?? false : false
}

function canManageAsset(asset: SealAssetVersion, currentUser: BootstrapPayload['currentUser']) {
  if (asset.kind === 'stamp') return hasSealPermission(currentUser, 'asset.stamp.manage')

  return asset.ownerAuthUserId === currentUser.authUserId && hasSealPermission(currentUser, 'asset.signature.manage')
}

function permissionSummary(currentUser: BootstrapPayload['currentUser']) {
  if (currentUser.isPlatformAdmin) return '管理员'
  if (currentUser.role === 'admin') return '管理员'
  if (currentUser.role === 'operator') return '用印员'
  return 'Seal 角色待确认'
}

function requiresPassAuthLogin(message: string) {
  return message.includes('请先登录 PassAuth') || message.includes('登录已过期')
}

function PassAuthRedirectPage() {
  return <SharedPassAuthRedirectScreen eyebrow="用印归档" module="seal" />
}

function AccessDeniedPage({ message }: { message: string }) {
  return <SharedAccessDeniedScreen eyebrow="用印归档" heading="Seal 无法打开" message={message} />
}

function viewLabel(view: ViewKey) {
  return SEAL_NAV_ITEMS.find((item) => item.view === view)?.label ?? '工作台'
}

function initialView(): ViewKey {
  return readAllowedSearchParam('view', SEAL_NAV_ITEMS.map((item) => item.view)) ?? 'workbench'
}

function writeViewToUrl(view: ViewKey) {
  replaceSearchParams({ view })
}

function readCaseIdFromUrl() {
  return new URLSearchParams(window.location.search).get('case') ?? ''
}

function writeCaseIdToUrl(caseId: string) {
  replaceSearchParams({ case: caseId || null })
}

export default function App() {
  const feishuWorkspaceRef = useRef<FeishuAdminWorkspaceHandle>(null)
  const [bootstrap, setBootstrap] = useState<BootstrapPayload | null>(null)
  const [feishuBindingModalOpen, setFeishuBindingModalOpen] = useState(false)
  const [finalizedCase, setFinalizedCase] = useState<SealCaseRecord | null>(null)
  const [finalizedBatchFiles, setFinalizedBatchFiles] = useState<FeishuBatchFinalizeFile[] | null>(null)
  const [feishuBatch, setFeishuBatch] = useState<FeishuBatchWorkbench | null>(null)
  const [activeView, setActiveView] = useState<ViewKey>(initialView)
  const [activeCaseId, setActiveCaseId] = useState('')
  const [editingImageAssetId, setEditingImageAssetId] = useState('')
  const [assetDialog, setAssetDialog] = useState<'folder' | 'image' | 'stamp' | ''>('')
  const [assetKind, setAssetKind] = useState<SealAssetVersion['kind']>('stamp')
  const [caseForm, setCaseForm] = useState({ sealReason: '' })
  const [editingAssetFolderId, setEditingAssetFolderId] = useState('')
  const [editingAssetId, setEditingAssetId] = useState('')
  const [editingAssetName, setEditingAssetName] = useState('')
  const [editingFolderId, setEditingFolderId] = useState('')
  const [error, setError] = useState('')
  const [showHiddenImportFailures, setShowHiddenImportFailures] = useState(false)
  const [importFailureHistoryError, setImportFailureHistoryError] = useState('')
  const importFailureActionRef = useRef(false)
  const noticeReadEpochRef = useRef(0)
  const [importFailureAction, setImportFailureAction] = useState<{ id: string; kind: 'retry' | 'check' } | null>(null)
  const [importFailureErrors, setImportFailureErrors] = useState<Record<string, string>>({})
  const [failureAcknowledgeError, setFailureAcknowledgeError] = useState('')
  const [noticeRefreshError, setNoticeRefreshError] = useState('')
  const [acknowledgingImportFailureId, setAcknowledgingImportFailureId] = useState('')
  const [isLoading, setIsLoading] = useState(true)
  const [needsLogin, setNeedsLogin] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
  const stampVerificationRef = useRef(false)
  const [verifyingStampCaseId, setVerifyingStampCaseId] = useState('')
  const [stampVerificationError, setStampVerificationError] = useState<{ caseId: string; message: string } | null>(null)
  const [localDraftFiles, setLocalDraftFiles] = useState<LocalDraftFiles>(EMPTY_LOCAL_DRAFT_FILES)
  const [layers, setLayers] = useState<SealLayer[]>([])
  const [layersDirty, setLayersDirty] = useState(false)
  const [newFolderName, setNewFolderName] = useState('')
  const [newStampFile, setNewStampFile] = useState<File | null>(null)
  const [newStampFolderId, setNewStampFolderId] = useState('')
  const [newStampName, setNewStampName] = useState('')
  const [newStampDefaultRotation, setNewStampDefaultRotation] = useState(0)
  const [pageSizes, setPageSizes] = useState<PageSizeMillimeters[]>([])
  const [activePreviewPageIndex, setActivePreviewPageIndex] = useState(0)
  const [hasPendingCreatedCase, setHasPendingCreatedCase] = useState(false)
  const [pendingLeaveIntent, setPendingLeaveIntent] = useState<LeaveIntent | null>(null)
  const [query, setQuery] = useState('')
  const [showAllAdminInboxes, setShowAllAdminInboxes] = useState(false)
  const [draggedInboxCaseId, setDraggedInboxCaseId] = useState('')
  const [transferTargets, setTransferTargets] = useState<Record<string, string>>({})
  const [closingTask, setClosingTask] = useState<SealCaseRecord | null>(null)
  const [closeReason, setCloseReason] = useState('')
  const [closeTaskError, setCloseTaskError] = useState('')
  const [selectedAssetId, setSelectedAssetId] = useState('')
  const [selectedLibraryAssetId, setSelectedLibraryAssetId] = useState('')
  const [selectedStampFolderId, setSelectedStampFolderId] = useState(ALL_STAMP_FOLDER_ID)
  const [selectedLayerId, setSelectedLayerId] = useState<string | null>(null)
  const [paperPreparationError, setPaperPreparationError] = useState('')
  const [paperPreparationAttempt, setPaperPreparationAttempt] = useState(0)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  const [loggingOut, setLoggingOut] = useState(false)
  const [logoutError, setLogoutError] = useState('')
  const localDraftFilesRef = useRef(localDraftFiles)
  const pendingCreatedCaseRef = useRef<SealCaseRecord | null>(null)
  const { confirm, confirmDialog } = useConfirmDialog()
  const sessionExpired = useIdleSessionGuard({
    enabled: Boolean(bootstrap) && !needsLogin && !loggingOut,
    keepAlive: fetchBootstrap,
    passAuthKeepAlive: refreshPassAuthSession,
    sessionExpiredEventName: SESSION_EXPIRED_EVENT,
  })

  const cases = useMemo(() => bootstrap?.cases ?? [], [bootstrap?.cases])
  const manualCaseCreationEnabled = bootstrap?.manualCaseCreationEnabled !== false
  const currentAuthUserId = bootstrap?.currentUser.authUserId ?? ''
  const isSealAdmin = bootstrap?.currentUser.isPlatformAdmin === true || bootstrap?.currentUser.role === 'admin'
  const sealUsers = useMemo(() => bootstrap?.sealUsers ?? [], [bootstrap?.sealUsers])
  const feishuImportFailures = bootstrap?.feishuImportFailures ?? []
  const feishuBindings = useMemo(() => {
    if (!bootstrap) return []
    if (bootstrap.feishuBindings) return bootstrap.feishuBindings
    return (bootstrap.feishuConnections ?? []).map((connection) => {
      const link = bootstrap.feishuIdentityLinks?.find((item) => item.connectionId === connection.id)
      return {
        connectionId: connection.id,
        connectionName: connection.name,
        status: link ? 'bound' as const : 'pending' as const,
        feishuUserName: link?.feishuUserName ?? '',
        updatedAt: link?.updatedAt ?? '',
      }
    })
  }, [bootstrap])
  const pendingFeishuBindings = useMemo(
    () => feishuBindings.filter((binding) => binding.status === 'pending'),
    [feishuBindings],
  )
  useEffect(() => {
    if (!bootstrap || new URLSearchParams(window.location.search).get('feishuAccount') !== '1') return
    setFeishuBindingModalOpen(true)
    const url = new URL(window.location.href)
    url.searchParams.delete('feishuAccount')
    window.history.replaceState(window.history.state, '', url)
  }, [bootstrap])

  const activeSealUsers = useMemo(
    () => sealUsers.slice()
      .sort((left, right) => left.displayName.localeCompare(right.displayName, 'zh-Hans-CN')),
    [sealUsers],
  )
  const feishuBatchAttachmentCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const record of cases) {
      if (record.source !== 'feishu' || !record.feishuBatchId) continue
      counts.set(record.feishuBatchId, (counts.get(record.feishuBatchId) ?? 0) + 1)
    }
    return counts
  }, [cases])
  const isMultiAttachmentFeishuBatch = useCallback((record: SealCaseRecord) => {
    const batchId = record.feishuBatchId
    return record.source === 'feishu' && Boolean(batchId) && (feishuBatchAttachmentCounts.get(batchId ?? '') ?? 0) > 1
  }, [feishuBatchAttachmentCounts])
  const taskAttachments = useCallback((record: SealCaseRecord) => {
    const attachments = record.source === 'feishu' && record.feishuBatchId
      ? cases.filter((item) => item.source === 'feishu' && item.feishuBatchId === record.feishuBatchId)
      : [record]
    return [...attachments].sort((left, right) => (left.feishuAttachmentIndex ?? 0) - (right.feishuAttachmentIndex ?? 0))
  }, [cases])
  const taskHasPartialOwnership = useCallback((record: SealCaseRecord) => {
    const attachments = taskAttachments(record)
    return record.feishuBatchHasSplitOwners === true
      || attachments.length < (record.feishuBatchAttachmentCount ?? attachments.length)
      || new Set(attachments.map((item) => item.operatorAuthUserId)).size > 1
  }, [taskAttachments])
  const taskIsCompleted = useCallback((record: SealCaseRecord) => {
    const attachments = taskAttachments(record)
    return attachments.length === (record.feishuBatchAttachmentCount ?? attachments.length)
      && attachments.every((item) => item.feishuCompletionStatus === 'completed')
  }, [taskAttachments])
  const inboxCases = useMemo(() => {
    const visible = cases.filter((record) => manualCaseCreationEnabled
      ? record.status !== 'archived' && record.status !== 'closed'
      : record.source === 'feishu'
        && record.status !== 'archived'
        && record.status !== 'closed'
        && (isSealAdmin || record.operatorAuthUserId === currentAuthUserId),
    )
    if (manualCaseCreationEnabled) return visible
    const representedBatchIds = new Set<string>()
    return [...visible].sort((left, right) => (left.feishuAttachmentIndex ?? 0) - (right.feishuAttachmentIndex ?? 0)).filter((record) => {
      if (!record.feishuBatchId) return true
      const ownerBatchKey = `${record.feishuBatchId}:${record.operatorAuthUserId}`
      if (representedBatchIds.has(ownerBatchKey)) return false
      representedBatchIds.add(ownerBatchKey)
      return true
    })
  }, [cases, currentAuthUserId, isSealAdmin, manualCaseCreationEnabled])
  const archivedCases = useMemo(() => cases.filter((record) => manualCaseCreationEnabled
    ? record.status === 'archived' || record.status === 'closed'
    : record.status === 'archived' || record.status === 'closed' || record.source !== 'feishu',
  ), [cases, manualCaseCreationEnabled])
  const assets = useMemo(() => bootstrap?.assets ?? [], [bootstrap?.assets])
  const assetFolders = useMemo(
    () => [...(bootstrap?.assetFolders ?? [])].sort((left, right) => left.name.localeCompare(right.name, 'zh-Hans-CN')),
    [bootstrap?.assetFolders],
  )
  const libraryAssets = useMemo(() => latestAssetRecords(assets), [assets])
  const stampLibraryAssets = useMemo(() => libraryAssets.filter((asset) => asset.kind === 'stamp'), [libraryAssets])
  const visibleStampLibraryAssets = useMemo(() => {
    if (selectedStampFolderId === UNFILED_STAMP_FOLDER_ID) {
      return stampLibraryAssets.filter((asset) => !asset.folderId)
    }
    if (selectedStampFolderId !== ALL_STAMP_FOLDER_ID) {
      return stampLibraryAssets.filter((asset) => asset.folderId === selectedStampFolderId)
    }

    return stampLibraryAssets
  }, [selectedStampFolderId, stampLibraryAssets])
  const stampFolderCounts = useMemo(() => {
    const counts = new Map<string, number>()
    for (const asset of stampLibraryAssets) {
      counts.set(asset.folderId || UNFILED_STAMP_FOLDER_ID, (counts.get(asset.folderId || UNFILED_STAMP_FOLDER_ID) ?? 0) + 1)
    }

    return counts
  }, [stampLibraryAssets])
  const activeCase = cases.find((record) => record.id === activeCaseId) ?? null
  const activeFeishuBatch = activeCase?.source === 'feishu' && activeCase.feishuBatchId && feishuBatch?.batchId === activeCase.feishuBatchId
    ? feishuBatch
    : null
  const enabledAssets = useMemo(() => activeCase?.source === 'feishu'
    ? approvedTaskStampAssets(activeCase, assets)
    : assets.filter((asset) => asset.enabled), [activeCase, assets])
  const missingRequiredStamps = activeCase ? missingRequiredStampAssetIds(activeCase, layers, assets) : []
  const stampRequirementsNeedReview = Boolean(activeCase && taskStampRequirementsNeedReview(activeCase))
  const requiredStampNames = missingRequiredStamps.map((id) => assets.find((asset) => asset.assetId === id)?.name || '审批指定印章')
  const approvedStampsBlocked = activeCase?.source === 'feishu' && (enabledAssets.length === 0 || stampRequirementsNeedReview || missingRequiredStamps.length > 0)
  const batchStampRequirementsBlocked = Boolean(activeFeishuBatch?.attachments.some(({ case: record }) =>
    record.status !== 'archived' && (taskStampRequirementsNeedReview(record) || missingRequiredStampAssetIds(record, record.id === activeCase?.id ? layers : record.layers, assets).length > 0),
  ))
  const activeSourceFileName = localDraftFiles.sourceFileName || (localDraftFiles.sourceRemoved ? '' : activeCase?.sourceFileName ?? '')
  const activeApprovalProofFileName = localDraftFiles.approvalProofFileName || (localDraftFiles.approvalProofRemoved ? '' : activeCase?.approvalProofFileName ?? '')
  const hasEffectiveSourceFile = Boolean(activeSourceFileName)
  const hasEffectiveApprovalProof = Boolean(activeApprovalProofFileName)
  const hasLocalDraftFiles = Boolean(
    localDraftFiles.approvalProofFile ||
      localDraftFiles.approvalProofRemoved ||
      localDraftFiles.sourceFile ||
      localDraftFiles.sourceRemoved,
  )
  const hasDraftWorkbenchContent = Boolean(
    (activeCase && activeCase.status !== 'archived') ||
      caseForm.sealReason.trim() ||
      layers.length > 0 ||
      hasLocalDraftFiles,
  )
  const shouldPromptBeforeLeavingDraft = Boolean(
    activeView === 'workbench' && (activeCase?.source === 'feishu' ? layersDirty : hasDraftWorkbenchContent),
  )
  const selectedLayer = layers.find((layer) => layer.id === selectedLayerId) ?? null
  const selectedAsset = enabledAssets.find((asset) => asset.id === selectedAssetId && asset.kind === assetKind) ?? selectPreferredAsset(enabledAssets, assetKind)
  const selectedLibraryAsset = libraryAssets.find((asset) => asset.id === selectedLibraryAssetId) ?? null
  const paperReady = !activeCase?.sourceFileName || activeCase.summaryJson?.workingPaperVersion === WORKING_PAPER_VERSION
  const pdfUrl = localDraftFiles.sourcePreviewUrl || (paperReady && activeCase?.sourceFileName && !localDraftFiles.sourceRemoved ? casePdfUrl(activeCase.id, activeCase.updatedAt) : '')
  const paperGeometryReady = Boolean(pdfUrl) && pageSizes.length > 0
  const canPlaceTools = paperGeometryReady || (manualCaseCreationEnabled && !hasEffectiveSourceFile)
  const documentPageCount = Math.max(1, pageSizes.length || (localDraftFiles.sourcePreviewUrl ? 1 : activeCase?.pageCount) || 1)
  const approvalProofUrl =
    localDraftFiles.approvalProofPreviewUrl ||
    (activeCase?.approvalProofFileName && !localDraftFiles.approvalProofRemoved ? caseApprovalProofUrl(activeCase.id, activeCase.updatedAt) : '')
  const recordMatchesQuery = useCallback((record: SealCaseRecord) => {
    const usedAssets = caseAssetUsage(record).map((asset) => asset.label).join(' ')
    const value = `${caseDisplayTitle(record)} ${caseDisplayReason(record)} ${record.operatorDisplayName} ${record.sourceFileName} ${usedAssets}`.toLowerCase()
    return value.includes(query.trim().toLowerCase())
  }, [query])
  const filteredDraftCases = inboxCases.filter((record) => taskAttachments(record).some(recordMatchesQuery))
  const visibleDraftCases = isSealAdmin && !showAllAdminInboxes
    ? filteredDraftCases.filter((record) => record.operatorAuthUserId === currentAuthUserId)
    : filteredDraftCases
  const visibleFeishuImportFailures = isSealAdmin && !showAllAdminInboxes
    ? feishuImportFailures.filter((failure) => failure.operatorAuthUserId === currentAuthUserId)
    : feishuImportFailures
  const adminInboxGroups = useMemo(() => {
    if (!isSealAdmin || manualCaseCreationEnabled) return []
    const ownerIds = new Set(filteredDraftCases.map((record) => record.operatorAuthUserId))
    const owners = [
      ...activeSealUsers.map((user) => ({ ...user, eligible: true })),
      ...Array.from(ownerIds)
        .filter((authUserId) => !activeSealUsers.some((user) => user.authUserId === authUserId))
        .map((authUserId) => ({
          authUserId,
          displayName: filteredDraftCases.find((record) => record.operatorAuthUserId === authUserId)?.operatorDisplayName || '未知用户',
          eligible: false,
        })),
    ]
    return owners.map((user) => ({
      user,
      cases: filteredDraftCases.filter((record) => record.operatorAuthUserId === user.authUserId),
    }))
  }, [activeSealUsers, filteredDraftCases, isSealAdmin, manualCaseCreationEnabled])
  const filteredArchivedCases = archivedCases.filter(recordMatchesQuery)
  const visibleNavItems = useMemo(() => {
    const visible = bootstrap
      ? SEAL_NAV_ITEMS.filter((item) => ADMIN_ONLY_VIEWS.has(item.view) || hasSealPermission(bootstrap.currentUser, item.permissionKey))
      : SEAL_NAV_ITEMS
    if (manualCaseCreationEnabled) return visible
    const inboxWorkflowOrder: ViewKey[] = ['drafts', 'assets', 'feishu', 'archive']
    return inboxWorkflowOrder.flatMap((view) => visible.filter((item) => item.view === view))
  }, [bootstrap, manualCaseCreationEnabled])
  const canOpenView = useCallback((view: ViewKey) => {
    if (!bootstrap) return false
    if (ADMIN_ONLY_VIEWS.has(view) && bootstrap.currentUser.role !== 'admin') return false
    const permissionKey = SEAL_NAV_ITEMS.find((item) => item.view === view)?.permissionKey
    return permissionKey ? hasSealPermission(bootstrap.currentUser, permissionKey) : false
  }, [bootstrap])
  const canCreateCases = bootstrap && !bootstrap.restrictedContent
    ? bootstrap.manualCaseCreationEnabled !== false && hasSealPermission(bootstrap.currentUser, 'page.workbench') && hasSealPermission(bootstrap.currentUser, 'case.create')
    : false
  const canFinalizeCases = bootstrap && !bootstrap.restrictedContent
    ? hasSealPermission(bootstrap.currentUser, 'page.workbench') && hasSealPermission(bootstrap.currentUser, 'case.finalize')
    : false
  const canDeleteCases = bootstrap && !bootstrap.restrictedContent
    ? hasSealPermission(bootstrap.currentUser, 'case.delete_draft')
    : false
  const canCloseInboxTasks = Boolean(canDeleteCases && bootstrap && hasSealPermission(bootstrap.currentUser, 'page.drafts'))
  const canCloseTask = (record: SealCaseRecord) => canCloseInboxTasks
    && (isSealAdmin || (record.operatorAuthUserId === currentAuthUserId && !taskHasPartialOwnership(record)))
  const inboxTaskStatus = (record: SealCaseRecord) => taskHasPartialOwnership(record) && !isSealAdmin
    ? '需管理员统一负责人' : taskIsCompleted(record) ? '已完成' : statusLabel(record.status)
  const canTransferCases = bootstrap && !bootstrap.restrictedContent
    ? hasSealPermission(bootstrap.currentUser, 'case.update')
    : false
  const canVerifyStampRequirements = Boolean(activeCase && stampRequirementsNeedReview && canTransferCases
    && (isSealAdmin || activeCase.operatorAuthUserId === currentAuthUserId)
    && activeCase.status !== 'archived' && activeCase.status !== 'closed')
  const canDownloadArchivedPdfs = bootstrap
    ? hasSealPermission(bootstrap.currentUser, 'case.download_pdf')
    : false

  const loadBootstrap = useCallback(async () => {
    setIsLoading(true)
    setError('')
    try {
      setBootstrap(await fetchBootstrap())
      setNeedsLogin(false)
    } catch (loadError) {
      const message = requestErrorMessage(loadError, 'Seal 加载失败')
      const loginRequired = requiresPassAuthLogin(message)
      setBootstrap(null)
      setNeedsLogin(loginRequired)
      setError(loginRequired ? '' : message)
    } finally {
      setIsLoading(false)
    }
  }, [setError])

  useEffect(() => {
    void loadBootstrap()
  }, [loadBootstrap])

  const canReadNotices = Boolean(bootstrap && hasSealPermission(bootstrap.currentUser, 'page.drafts'))
  useEffect(() => {
    if (!currentAuthUserId || !canReadNotices || isReadOnlyPreviewActive()) return
    let disposed = false
    let loading = false
    async function refreshNotices() {
      if (loading || importFailureActionRef.current || document.visibilityState === 'hidden') return
      loading = true
      const epoch = noticeReadEpochRef.current
      try {
        const result = await fetchFeishuImportFailures(showHiddenImportFailures)
        if (!disposed && epoch === noticeReadEpochRef.current) {
          setBootstrap(current => current?.currentUser.authUserId === currentAuthUserId ? { ...current, feishuImportFailures: result.failures } : current)
          setNoticeRefreshError('')
        }
      } catch {
        if (!disposed && epoch === noticeReadEpochRef.current) setNoticeRefreshError('审批通知暂未更新，请稍后检查状态。')
      }
      finally { loading = false }
    }
    const timer = window.setInterval(() => void refreshNotices(), 60_000)
    const onFocus = () => { void refreshNotices() }
    window.addEventListener('focus', onFocus)
    return () => { disposed = true; window.clearInterval(timer); window.removeEventListener('focus', onFocus) }
  }, [currentAuthUserId, canReadNotices, showHiddenImportFailures])

  useEffect(() => {
    if (pendingFeishuBindings.length > 0) setFeishuBindingModalOpen(true)
  }, [pendingFeishuBindings])

  useEffect(() => {
    if (!bootstrap) return
    const searchParams = new URLSearchParams(window.location.search)
    const connectionId = searchParams.get('feishuBound')
    if (!connectionId) return
    if (feishuBindings.some((binding) => binding.connectionId === connectionId && binding.status === 'bound')) {
      dispatchToast('飞书账号已绑定。', 'success')
    }
    searchParams.delete('feishuBound')
    const search = searchParams.toString()
    window.history.replaceState(window.history.state, '', `${window.location.pathname}${search ? `?${search}` : ''}${window.location.hash}`)
  }, [bootstrap, feishuBindings])

  useEffect(() => {
    if (!bootstrap) return
    const requestedCaseId = readCaseIdFromUrl()
    if (!requestedCaseId) return
    if (initialView() !== 'workbench') {
      writeCaseIdToUrl('')
      return
    }
    const requestedCase = bootstrap.cases.find((record) => record.id === requestedCaseId)
    if (!requestedCase || requestedCase.status === 'archived' || requestedCase.status === 'closed') {
      writeCaseIdToUrl('')
      return
    }
    setActiveCaseId(requestedCase.id)
    setActiveView('workbench')
  }, [bootstrap])

  useEffect(() => {
    if (!bootstrap) return
    if (!manualCaseCreationEnabled && activeView === 'workbench' && activeCase) return
    if (!manualCaseCreationEnabled && activeView === 'workbench' && bootstrap.cases.some((record) => record.id === readCaseIdFromUrl() && record.source === 'feishu' && record.status !== 'archived' && record.status !== 'closed')) return
    if (visibleNavItems.some((item) => item.view === activeView && canOpenView(item.view))) return

    setActiveView(visibleNavItems.find((item) => canOpenView(item.view))?.view ?? 'drafts')
  }, [activeCase, activeView, bootstrap, canOpenView, manualCaseCreationEnabled, visibleNavItems])

  useEffect(() => {
    writeViewToUrl(activeView)
  }, [activeView])

  useEffect(() => {
    localDraftFilesRef.current = localDraftFiles
  }, [localDraftFiles])

  useEffect(() => () => revokeLocalDraftFileUrls(localDraftFilesRef.current), [])

  useEffect(() => {
    if (activeCaseId && pendingCreatedCaseRef.current?.id === activeCaseId) return
    setLayers(activeCase?.layers ?? [])
    setLayersDirty(false)
    setSelectedLayerId(null)
  }, [activeCaseId, activeCase?.layers])

  useEffect(() => {
    if (activeView !== 'workbench' || !activeCase || !activeCase.sourceFileName || paperReady) return
    let cancelled = false
    setPaperPreparationError('')
    void prepareCaseWorkspace(activeCase.id).then(({ case: prepared }) => {
      if (cancelled) return
      setBootstrap((current) => current ? { ...current,
        cases: current.cases.map((record) => record.id === prepared.id ? prepared : record),
      } : current)
      setLayers(prepared.layers)
      setLayersDirty(false)
      setPageSizes([])
      setSelectedLayerId(null)
    }).catch((prepareError) => {
      if (!cancelled) setPaperPreparationError(requestErrorMessage(prepareError, '纸张尺寸校准失败，请重新打开附件'))
    })
    return () => { cancelled = true }
  }, [activeCase, activeView, paperReady, paperPreparationAttempt])

  useEffect(() => {
    const batchId = activeCase?.source === 'feishu' ? activeCase.feishuBatchId : ''
    setFeishuBatch(null)
    if (!batchId) {
      return
    }
    let cancelled = false
    void fetchFeishuBatch(batchId).then(({ batch }) => {
      if (!cancelled && batch.batchId === batchId) setFeishuBatch(batch)
    }).catch((loadError) => {
      if (!cancelled) setError(requestErrorMessage(loadError, '飞书附件批次加载失败'))
    })
    return () => { cancelled = true }
  }, [activeCase?.feishuBatchId, activeCase?.id, activeCase?.source, activeCase?.summaryJson?.workingPaperVersion])

  useEffect(() => {
    setCaseForm({ sealReason: activeCase ? caseFormText(activeCase) : '' })
  }, [activeCase])

  useEffect(() => {
    setPageSizes([])
    setActivePreviewPageIndex(0)
  }, [activeCase?.id, activeCase?.sourceFileName])

  useEffect(() => {
    const preferred = selectPreferredAsset(enabledAssets, assetKind)
    setSelectedAssetId(preferred?.id ?? '')
  }, [assetKind, enabledAssets])

  useEffect(() => {
    if (activeView !== 'assets') return
    if (
      selectedStampFolderId !== ALL_STAMP_FOLDER_ID &&
      selectedStampFolderId !== UNFILED_STAMP_FOLDER_ID &&
      !assetFolders.some((folder) => folder.id === selectedStampFolderId)
    ) {
      setSelectedStampFolderId(ALL_STAMP_FOLDER_ID)
      return
    }
    if (!visibleStampLibraryAssets[0]) {
      setSelectedLibraryAssetId('')
      return
    }
    if (!selectedLibraryAssetId || !visibleStampLibraryAssets.some((asset) => asset.id === selectedLibraryAssetId)) {
      setSelectedLibraryAssetId(visibleStampLibraryAssets[0].id)
    }
  }, [activeView, assetFolders, selectedLibraryAssetId, selectedStampFolderId, visibleStampLibraryAssets])

  useEffect(() => {
    if (!shouldPromptBeforeLeavingDraft) return undefined

    const handleBeforeUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault()
      event.returnValue = ''
    }

    window.addEventListener('beforeunload', handleBeforeUnload)
    return () => window.removeEventListener('beforeunload', handleBeforeUnload)
  }, [shouldPromptBeforeLeavingDraft])

  function replaceCase(record: SealCaseRecord) {
    setBootstrap((current) =>
      current
        ? {
            ...current,
            cases: [record, ...current.cases.filter((item) => item.id !== record.id)],
          }
        : current,
    )
    setActiveCaseId(record.id)
  }

  function applyFeishuBatch(batch: FeishuBatchWorkbench) {
    setFeishuBatch(batch)
    setBootstrap((current) => current ? {
      ...current,
      cases: (() => {
        const recordsById = new Map(batch.attachments.map((attachment) => [attachment.case.id, attachment.case]))
        const existingIds = new Set(current.cases.map((record) => record.id))
        return [
          ...current.cases.map((record) => recordsById.get(record.id) ?? record),
          ...batch.attachments.filter((attachment) => !existingIds.has(attachment.case.id)).map((attachment) => attachment.case),
        ]
      })(),
    } : current)
  }

  function removeCase(deletedCaseId: string) {
    setBootstrap((current) => current ? {
      ...current,
      cases: current.cases.filter((record) => record.id !== deletedCaseId),
    } : current)
    if (activeCaseId === deletedCaseId) {
      setActiveCaseId('')
      setLayers([])
      setPageSizes([])
      setSelectedLayerId(null)
    }
  }

  function clearLocalDraftFiles() {
    setLocalDraftFiles((current) => {
      revokeLocalDraftFileUrls(current)
      return EMPTY_LOCAL_DRAFT_FILES
    })
  }

  function resetWorkbenchLocalState() {
    clearLocalDraftFiles()
    pendingCreatedCaseRef.current = null
    setHasPendingCreatedCase(false)
    setCaseForm({ sealReason: '' })
    setError('')
    setLayers([])
    setLayersDirty(false)
    setPageSizes([])
    setSelectedLayerId(null)
  }

  async function toggleHiddenImportFailures() {
    if (importFailureActionRef.current) return
    importFailureActionRef.current = true
    noticeReadEpochRef.current += 1
    setImportFailureAction({ id: 'history', kind: 'check' })
    setImportFailureHistoryError('')
    const includeAcknowledged = !showHiddenImportFailures
    try {
      const result = await fetchFeishuImportFailures(includeAcknowledged)
      setBootstrap((current) => current ? { ...current, feishuImportFailures: result.failures } : current)
      setShowHiddenImportFailures(includeAcknowledged)
    } catch (historyError) {
      setImportFailureHistoryError(requestErrorMessage(historyError, '读取失败记录失败'))
    } finally {
      importFailureActionRef.current = false
      setImportFailureAction(null)
    }
  }

  async function actOnImportFailure(failure: FeishuImportFailure, kind: 'retry' | 'check') {
    if (importFailureActionRef.current || (kind === 'retry' && !failure.canRetry)) return
    importFailureActionRef.current = true
    noticeReadEpochRef.current += 1
    setImportFailureAction({ id: failure.id, kind })
    setImportFailureErrors((current) => ({ ...current, [failure.id]: '' }))
    try {
      if (kind === 'check') {
        const [next, history] = await Promise.all([fetchBootstrap(), showHiddenImportFailures ? fetchFeishuImportFailures(true) : Promise.resolve(null)])
        setBootstrap(history ? { ...next, feishuImportFailures: history.failures } : next)
      } else {
        const result = await retryFeishuImportFailure(failure.id, failure.updatedAt)
        setBootstrap((current) => current ? {
          ...current,
          feishuImportFailures: (current.feishuImportFailures ?? []).map((item) => item.id === failure.id
            ? { ...item, status: result.status, attempts: result.attempts, retryCount: result.retryCount, updatedAt: result.updatedAt, canRetry: false }
            : item),
        } : current)
      }
    } catch (failureError) {
      if (kind === 'retry') setBootstrap((current) => current ? {
        ...current, feishuImportFailures: (current.feishuImportFailures ?? []).map((item) => item.id === failure.id ? { ...item, canRetry: false } : item),
      } : current)
      setImportFailureErrors((current) => ({ ...current, [failure.id]: requestErrorMessage(failureError, kind === 'retry' ? '重新导入失败' : '检查状态失败') }))
    } finally {
      importFailureActionRef.current = false
      setImportFailureAction(null)
    }
  }

  async function acknowledgeImportFailure(failureId: string) {
    if (!failureId || importFailureActionRef.current) return
    importFailureActionRef.current = true
    noticeReadEpochRef.current += 1
    setAcknowledgingImportFailureId(failureId)
    setFailureAcknowledgeError('')
    try {
      await acknowledgeFeishuImportFailure(failureId)
      setBootstrap((current) => current ? {
        ...current,
        feishuImportFailures: (current.feishuImportFailures ?? []).filter(
          (failure) => failure.id !== failureId,
        ),
      } : current)
    } catch (acknowledgeError) {
      setFailureAcknowledgeError(
        requestErrorMessage(acknowledgeError, '确认通知失败，请稍后重试'),
      )
    } finally {
      importFailureActionRef.current = false
      setAcknowledgingImportFailureId('')
    }
  }

  function restorePersistedWorkbenchState() {
    clearLocalDraftFiles()
    pendingCreatedCaseRef.current = null
    setHasPendingCreatedCase(false)
    setCaseForm({ sealReason: activeCase ? caseFormText(activeCase) : '' })
    setLayers(activeCase?.layers ?? [])
    setLayersDirty(false)
    setPageSizes([])
    setSelectedLayerId(null)
  }

  function startNewDraftImmediately() {
    setActiveCaseId('')
    setEditingAssetFolderId('')
    setEditingAssetId('')
    setEditingAssetName('')
    resetWorkbenchLocalState()
    setActiveView('workbench')
  }

  function startNewDraft() {
    requestLeave({ type: 'new-draft' })
  }

  function openCaseInWorkbench(record: SealCaseRecord) {
    if (!manualCaseCreationEnabled && (record.source !== 'feishu' || record.status === 'archived')) {
      setError('只能从收件箱开始待办用印任务')
      return
    }
    clearLocalDraftFiles()
    pendingCreatedCaseRef.current = null
    setHasPendingCreatedCase(false)
    setActiveCaseId(record.id)
    setCaseForm({ sealReason: caseFormText(record) })
    setLayers(record.layers)
    setLayersDirty(false)
    setPageSizes([])
    setSelectedLayerId(null)
    setError('')
    setActiveView('workbench')
    writeCaseIdToUrl(record.source === 'feishu' ? record.id : '')
  }

  async function logoutToLoginImmediately() {
    if (loggingOut) return
    setLoggingOut(true)
    setLogoutError('')
    try {
      await revokePassAuthSession()
      notifySessionRevoked()
      try {
        window.sessionStorage.setItem('seal:lastLogoutNotice', '已退出 Seal；未点击保存并离开的本次用印内容不会保留到草稿箱。')
      } catch {
        // Session storage can be unavailable in restricted browser modes.
      }
      window.location.assign(`${TRADA_LOGIN_PATH}?next=${TRADA_DEPLOY_BASE_PATHS.seal}`)
    } catch (logoutFailure) {
      const detail = requestErrorMessage(logoutFailure, '')
      setLogoutError(detail ? `退出失败：${detail}。请重试。` : '退出失败，请重试。')
    } finally {
      setLoggingOut(false)
    }
  }

  function logoutToLogin() {
    requestLeave({ type: 'logout' })
  }

  function applyLeaveIntent(intent: LeaveIntent) {
    if (intent.type === 'logout') {
      setMobileMenuOpen(false)
      void logoutToLoginImmediately()
      return
    }
    if (intent.type === 'new-draft') {
      startNewDraftImmediately()
      return
    }
    feishuWorkspaceRef.current?.closeForNavigation()
    if (activeView === 'workbench' && intent.view !== 'workbench') writeCaseIdToUrl('')
    setActiveView(intent.view)
  }

  function requestLeave(intent: LeaveIntent) {
    if (intent.type === 'view' && intent.view === activeView) return
    if (intent.type === 'view' && !canOpenView(intent.view)) return
    if (activeView === 'feishu') {
      void feishuWorkspaceRef.current?.prepareLeave().then((allowed) => {
        if (allowed) applyLeaveIntent(intent)
      })
      return
    }
    if (shouldPromptBeforeLeavingDraft) {
      setPendingLeaveIntent(intent)
      return
    }
    applyLeaveIntent(intent)
  }

  function handleMobileNavigate(view: ViewKey) {
    requestLeave({ type: 'view', view })
    setMobileMenuOpen(false)
  }

  function cancelDraftLeavePrompt() {
    setPendingLeaveIntent(null)
  }

  function discardDraftAndLeave() {
    const intent = pendingLeaveIntent
    setPendingLeaveIntent(null)
    restorePersistedWorkbenchState()
    if (intent) applyLeaveIntent(intent)
  }

  async function persistCurrentDraft(options: { requireCaseInfo?: boolean } = {}) {
    if (!paperReady && !localDraftFiles.sourcePreviewUrl) throw new Error('纸张尺寸尚未校准，请重新打开附件')
    const input = caseInfoInputFromReason(caseForm.sealReason)
    if (options.requireCaseInfo && !input) {
      throw new Error('请先填写用印标题与事由')
    }

    const checkpointCreatedCase = (record: SealCaseRecord) => {
      if (!pendingCreatedCaseRef.current) return
      pendingCreatedCaseRef.current = record
      setHasPendingCreatedCase(true)
      replaceCase(record)
    }

    let targetCase = activeCase ?? pendingCreatedCaseRef.current
    if (targetCase) {
      if (targetCase.source !== 'feishu' && input && !caseInfoMatchesRecord(targetCase, input)) {
        const response = await updateCaseInfo(targetCase.id, input)
        targetCase = response.case
        checkpointCreatedCase(targetCase)
      }
    } else {
      if (!bootstrap || !hasSealPermission(bootstrap.currentUser, 'case.create')) {
        throw new Error('无权新建用印')
      }
      const response = await createCase(input ?? PENDING_CASE_INPUT)
      targetCase = response.case
      pendingCreatedCaseRef.current = targetCase
      setHasPendingCreatedCase(true)
      replaceCase(targetCase)
    }

    if (targetCase.source !== 'feishu') {
      if (localDraftFiles.sourceRemoved && targetCase.sourceFileName) {
        const response = await deleteCaseFile(targetCase.id, 'source-file')
        targetCase = response.case
        checkpointCreatedCase(targetCase)
      }
      if (localDraftFiles.sourceFile) {
        const response = await uploadCaseFile(targetCase.id, 'source-file', localDraftFiles.sourceFile)
        targetCase = response.case
        checkpointCreatedCase(targetCase)
      }
      if (localDraftFiles.approvalProofRemoved && targetCase.approvalProofFileName) {
        const response = await deleteCaseFile(targetCase.id, 'approval-proof')
        targetCase = response.case
        checkpointCreatedCase(targetCase)
      }
      if (localDraftFiles.approvalProofFile) {
        const response = await uploadCaseFile(targetCase.id, 'approval-proof', localDraftFiles.approvalProofFile)
        targetCase = response.case
        checkpointCreatedCase(targetCase)
      }
    }

    if (targetCase.source === 'feishu' && !layersDirty) {
      clearLocalDraftFiles()
      return targetCase
    }

    const response = await saveLayers(targetCase.id, layers, targetCase.layersRevision ?? 0)
    pendingCreatedCaseRef.current = null
    setHasPendingCreatedCase(false)
    replaceCase(response.case)
    setLayersDirty(false)
    clearLocalDraftFiles()

    return response.case
  }

  async function saveDraftAndLeave() {
    if (!pendingLeaveIntent) return
    setIsSaving(true)
    setError('')
    try {
      await persistCurrentDraft()
      const intent = pendingLeaveIntent
      setPendingLeaveIntent(null)
      applyLeaveIntent(intent)
    } catch (saveError) {
      setError(requestErrorMessage(saveError, '草稿保存失败'))
    } finally {
      setIsSaving(false)
    }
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

  const editingImageAsset = libraryAssets.find((asset) => asset.id === editingImageAssetId) ?? null

  function onAssetImageSaved(previousId: string, asset: SealAssetVersion) {
    if (asset.id === previousId) replaceAsset(asset)
    else replaceAssetVersion(previousId, asset)
    setSelectedLibraryAssetId(asset.id)
    setSelectedAssetId((current) => current === previousId ? asset.id : current)
  }

  async function uploadProofFile(file: File | undefined) {
    if (!file) return
    const previewUrl = createObjectUrl(file)
    setLocalDraftFiles((current) => {
      revokeObjectUrl(current.approvalProofPreviewUrl)
      return {
        ...current,
        approvalProofFile: file,
        approvalProofFileName: file.name,
        approvalProofPreviewUrl: previewUrl,
        approvalProofRemoved: false,
      }
    })
    setError('')
  }

  async function previewSourceFile(file: File | undefined) {
    if (!file) return
    setIsSaving(true)
    setError('')
    try {
      const pdfBlob = await previewContractPdf(file)
      const previewUrl = createObjectUrl(pdfBlob)
      setLocalDraftFiles((current) => {
        revokeObjectUrl(current.sourcePreviewUrl)
        return {
          ...current,
          sourceFile: file,
          sourceFileName: file.name,
          sourcePreviewUrl: previewUrl,
          sourceRemoved: false,
        }
      })
      setLayers([])
      setLayersDirty(true)
      setSelectedLayerId(null)
      setPageSizes([])
      if (layers.length > 0) dispatchToast('已更换合同，请重新放置印章。', 'info')
    } catch (uploadError) {
      setError(requestErrorMessage(uploadError, '合同预览生成失败'))
    } finally {
      setIsSaving(false)
    }
  }

  async function deleteCurrentUpload(endpoint: 'approval-proof' | 'source-file') {
    setError('')
    if (endpoint === 'source-file') {
      setLocalDraftFiles((current) => {
        revokeObjectUrl(current.sourcePreviewUrl)
        return {
          ...current,
          sourceFile: null,
          sourceFileName: '',
          sourcePreviewUrl: '',
          sourceRemoved: Boolean(activeCase?.sourceFileName),
        }
      })
      setLayers([])
      setSelectedLayerId(null)
      setPageSizes([])
      return
    }

    setLocalDraftFiles((current) => {
      revokeObjectUrl(current.approvalProofPreviewUrl)
      return {
        ...current,
        approvalProofFile: null,
        approvalProofFileName: '',
        approvalProofPreviewUrl: '',
        approvalProofRemoved: Boolean(activeCase?.approvalProofFileName),
      }
    })
  }

  async function deleteDraftCase(record: SealCaseRecord) {
    const isFeishuTask = record.source === 'feishu'
    const itemLabel = isFeishuTask ? '待办' : '草稿'
    const confirmed = await confirm({
      title: `彻底删除${itemLabel}`,
      message: `确认彻底删除${itemLabel}「${caseDisplayTitle(record)}」？`,
      impact: [isFeishuTask
        ? '该飞书待办记录、合同文件和已放置的用印图层都会被清除，且不能恢复。'
        : '该草稿记录、上传文件和图层都会被清除，且不能恢复。'],
      confirmLabel: `删除${itemLabel}`,
    })
    if (!confirmed) return
    setIsSaving(true)
    setError('')
    try {
      const response = await deleteCase(record.id)
      removeCase(response.deletedCaseId)
    } catch (deleteError) {
      setError(requestErrorMessage(deleteError, `${itemLabel}删除失败`))
    } finally {
      setIsSaving(false)
    }
  }

  function startClosingTask(record: SealCaseRecord) {
    setClosingTask(record)
    setCloseReason('')
    setCloseTaskError('')
  }

  function applyClosedCases(records: SealCaseRecord[]) {
    const updated = new Map(records.map((record) => [record.id, record]))
    setBootstrap((current) => current ? {
      ...current,
      cases: current.cases.map((item) => updated.get(item.id) ?? item),
    } : current)
    if (updated.has(activeCaseId)) {
      setActiveCaseId('')
      resetWorkbenchLocalState()
      setActiveView('drafts')
    }
  }

  async function closeFeishuTask() {
    if (!closingTask) return
    if (!closeReason.trim()) {
      setCloseTaskError('请选择关闭原因')
      return
    }
    setIsSaving(true)
    setCloseTaskError('')
    try {
      if (closingTask.id === activeCaseId && layersDirty) await persistCurrentDraft()
      const response = await closeInboxCase(closingTask.id, closeReason.trim())
      applyClosedCases(response.cases)
      setClosingTask(null)
      dispatchToast('任务已关闭。', 'success')
    } catch (closeError) {
      setCloseTaskError(requestErrorMessage(closeError, '任务关闭失败'))
    } finally {
      setIsSaving(false)
    }
  }

  async function dismissCompletedTask(record: SealCaseRecord) {
    const confirmed = await confirm({
      title: '移出收件箱',
      message: caseDisplayReason(record) || caseDisplayTitle(record),
      impact: ['整个任务将从收件箱移除，全部附件和用印记录保留在操作日志中。此操作不生成归档 PDF。'],
      confirmLabel: '移出收件箱',
    })
    if (!confirmed) return
    setIsSaving(true)
    setError('')
    try {
      const response = await dismissCompletedInboxCase(record.id)
      applyClosedCases(response.cases)
      dispatchToast('已移出收件箱。', 'success')
    } catch (dismissError) {
      setError(requestErrorMessage(dismissError, '移出收件箱失败'))
    } finally {
      setIsSaving(false)
    }
  }

  async function transferCase(record: SealCaseRecord, targetAuthUserId?: string) {
    const nextAuthUserId = targetAuthUserId || transferTargets[record.id] || ''
    const target = activeSealUsers.find((user) => user.authUserId === nextAuthUserId)
    if (!target || nextAuthUserId === record.operatorAuthUserId) {
      setError('请选择另一位已开通 Seal 的同事')
      return
    }

    const transferWholeBatch = isMultiAttachmentFeishuBatch(record)
    if (transferWholeBatch) {
      const attachmentCount = feishuBatchAttachmentCounts.get(record.feishuBatchId ?? '') ?? 0
      const confirmed = await confirm({
        title: '转交整个附件批次',
        message: `确认将飞书审批的 ${attachmentCount} 个附件整体转交给${target.displayName}？`,
        impact: ['该批次的全部附件会同步变更负责人，不能只转交其中一份。'],
        confirmLabel: '转交整个批次',
      })
      if (!confirmed) return
    }

    setIsSaving(true)
    setError('')
    try {
      const response = await transferInboxCase(record.id, target.authUserId)
      if (transferWholeBatch) {
        try {
          setBootstrap(await fetchBootstrap())
        } catch (refreshError) {
          setBootstrap((current) => current ? {
            ...current,
            cases: current.cases.map((item) => item.id === response.case.id ? response.case : item),
          } : current)
          const detail = requestErrorMessage(refreshError, '收件箱刷新失败')
          setError(`整个附件批次已转交给${target.displayName}，但${detail}。请刷新后核对负责人。`)
        }
      } else {
        setBootstrap((current) => current ? {
          ...current,
          cases: current.cases.map((item) => item.id === response.case.id ? response.case : item),
        } : current)
      }
      setTransferTargets((current) => {
        const next = { ...current }
        delete next[record.id]
        return next
      })
      dispatchToast(transferWholeBatch ? `整个附件批次已转交给${target.displayName}。` : `待办已转交给${target.displayName}。`, 'success')
    } catch (transferError) {
      setError(requestErrorMessage(transferError, '待办转交失败'))
    } finally {
      setDraggedInboxCaseId('')
      setIsSaving(false)
    }
  }

  function transferControls(record: SealCaseRecord) {
    if (!canTransferCases) return null
    if (!isSealAdmin && taskHasPartialOwnership(record)) return null
    const options = activeSealUsers
      .filter((user) => user.authUserId !== record.operatorAuthUserId)
      .map((user) => ({ value: user.authUserId, label: user.displayName }))
    const selected = transferTargets[record.id] ?? ''
    const transferWholeBatch = isMultiAttachmentFeishuBatch(record)
    const transferLabel = transferWholeBatch ? '转交整个附件批次' : '转交待办'

    return (
      <span
        aria-label={`${transferLabel} ${caseDisplayTitle(record)}`}
        className="inbox-transfer-controls"
        role="group"
      >
        <ChoiceSelectControl
          allLabel="选择同事"
          ariaLabel={transferWholeBatch ? `选择 ${caseDisplayTitle(record)} 整个附件批次的接收同事` : `选择 ${caseDisplayTitle(record)} 的转交同事`}
          disabled={isSaving || options.length === 0}
          label="转交同事"
          options={options}
          selectedValues={selected ? [selected] : []}
          sortOptions={false}
          onSelectedValuesChange={(values) => setTransferTargets((current) => ({ ...current, [record.id]: values[0] ?? '' }))}
        />
        <TextAction
          aria-label={`${transferLabel} ${caseDisplayTitle(record)}`}
          disabled={isSaving || !selected}
          onClick={() => void transferCase(record)}
        >
          {transferWholeBatch ? '转交整个批次' : '转交'}
        </TextAction>
      </span>
    )
  }

  async function finalizeCurrentCase() {
    if (approvedStampsBlocked) return
    if (!canFinalizeCases) {
      setError('无权正式提交归档')
      return
    }

    setIsSaving(true)
    setError('')
    try {
      if (activeCase?.source !== 'feishu' && !caseInfoInputFromReason(caseForm.sealReason)) {
        throw new Error('请先填写用印标题与事由')
      }
      if (activeCase?.source !== 'feishu' && !hasEffectiveApprovalProof) {
        throw new Error('请先上传 OA 审批截图')
      }
      if (!hasEffectiveSourceFile) {
        throw new Error('请先上传合同文件')
      }
      if (layers.length === 0) {
        throw new Error('请先放置至少一个印章、签名或日期')
      }

      const targetCase = await persistCurrentDraft({ requireCaseInfo: true })
      const response = await finalizeCase(targetCase.id)
      replaceCase(response.case)
      if (canOpenView('archive')) {
        setActiveView('archive')
      } else {
        setActiveCaseId('')
        resetWorkbenchLocalState()
      }
      setFinalizedCase(response.case)
    } catch (finalizeError) {
      setError(requestErrorMessage(finalizeError, '归档失败'))
    } finally {
      setIsSaving(false)
    }
  }

  function reopenSavedBatchItem(batch: FeishuBatchWorkbench, savedCase: SealCaseRecord): FeishuBatchWorkbench {
    const attachments = batch.attachments.map((attachment) => attachment.case.id === savedCase.id ? {
      ...attachment,
      case: savedCase,
      completionStatus: 'pending' as const,
      completedAt: '',
      completedLayersRevision: 0,
    } : attachment)
    const completedCount = attachments.filter((attachment) => attachment.completionStatus !== 'pending').length
    return {
      ...batch,
      archiveStatus: batch.archiveStatus === 'archived' ? 'active' : batch.archiveStatus,
      attachments,
      completedCount,
      allCompleted: false,
      canFinalize: false,
    }
  }

  async function saveCurrentFeishuAttachment(options: { announce?: boolean } = {}) {
    if (!activeCase?.feishuBatchId || !activeFeishuBatch) return activeFeishuBatch
    if (!layersDirty) return activeFeishuBatch
    const savedCase = await persistCurrentDraft()
    const safePendingBatch = reopenSavedBatchItem(activeFeishuBatch, savedCase)
    applyFeishuBatch(safePendingBatch)
    setLayersDirty(false)
    try {
      const { batch } = await fetchFeishuBatch(activeCase.feishuBatchId)
      if (batch.batchId !== activeCase.feishuBatchId) {
        setError('附件已保存，但批次状态返回异常。请稍后刷新后再批量归档。')
        return safePendingBatch
      }
      applyFeishuBatch(batch)
      if (options.announce) dispatchToast(`已保存“${savedCase.sourceFileName || savedCase.title}”。`, 'success')
      return batch
    } catch (refreshError) {
      const detail = requestErrorMessage(refreshError, '批次状态刷新失败')
      setError(`附件已保存，但${detail}。请稍后刷新后再批量归档。`)
      return safePendingBatch
    }
  }

  async function saveCurrentFeishuAttachmentFromFooter() {
    if (!layersDirty) return
    setIsSaving(true)
    setError('')
    try {
      await saveCurrentFeishuAttachment({ announce: true })
    } catch (saveError) {
      setError(requestErrorMessage(saveError, '保存当前附件失败'))
    } finally {
      setIsSaving(false)
    }
  }

  async function switchFeishuBatchAttachment(caseId: string) {
    if (!activeCase || !activeFeishuBatch || caseId === activeCase.id || isSaving) return
    const next = activeFeishuBatch.attachments.find((attachment) => attachment.case.id === caseId)?.case
    if (!next) {
      setError('该飞书附件已不可访问')
      return
    }
    setIsSaving(true)
    setError('')
    try {
      const refreshedBatch = layersDirty ? await saveCurrentFeishuAttachment() : activeFeishuBatch
      const refreshedNext = refreshedBatch?.attachments.find((attachment) => attachment.case.id === caseId)?.case ?? next
      clearLocalDraftFiles()
      setActiveCaseId(refreshedNext.id)
      setCaseForm({ sealReason: caseFormText(refreshedNext) })
      setLayers(refreshedNext.layers)
      setLayersDirty(false)
      setPageSizes([])
      setSelectedLayerId(null)
      writeCaseIdToUrl(refreshedNext.id)
    } catch (switchError) {
      setError(requestErrorMessage(switchError, '附件切换前保存失败'))
    } finally {
      setIsSaving(false)
    }
  }

  async function verifyCurrentStampRequirements() {
    if (stampVerificationRef.current || isSaving || !activeCase || !stampRequirementsNeedReview || !canTransferCases
      || (!isSealAdmin && activeCase.operatorAuthUserId !== currentAuthUserId)
      || activeCase.status === 'archived' || activeCase.status === 'closed') return
    const caseId = activeCase.id
    const batchId = activeCase.feishuBatchId
    stampVerificationRef.current = true
    setVerifyingStampCaseId(caseId)
    setStampVerificationError(null)
    setIsSaving(true)
    try {
      const response = await verifyCaseStampRequirements(caseId)
      const records = new Map(response.cases.map((record) => [record.id, record]))
      setBootstrap((current) => current ? {
        ...current,
        cases: current.cases.map((record) => {
          const verified = records.get(record.id)
          // The verification endpoint changes approval evidence only. Keep local unsaved layers intact.
          return verified ? { ...verified, layers: record.layers } : record
        }),
      } : current)
      if (batchId) {
        try {
          const { batch } = await fetchFeishuBatch(batchId)
          setFeishuBatch(batch)
        } catch (refreshError) {
          setStampVerificationError({ caseId, message: requestErrorMessage(refreshError, '审批用章已核验，附件状态刷新失败，请重新打开任务。') })
        }
      }
    } catch (verifyError) {
      setStampVerificationError({ caseId, message: requestErrorMessage(verifyError, '核验审批用章失败') })
    } finally {
      stampVerificationRef.current = false
      setVerifyingStampCaseId('')
      setIsSaving(false)
    }
  }

  async function completeCurrentFeishuAttachment() {
    if (approvedStampsBlocked || !activeCase?.feishuBatchId || !activeFeishuBatch || !canFinalizeCases) return
    if (layers.length === 0) {
      setError('请先放置至少一个印章、签名或日期')
      return
    }
    setIsSaving(true)
    setError('')
    try {
      const targetCase = await persistCurrentDraft()
      const response = await completeFeishuBatchItem(activeCase.feishuBatchId, targetCase.id, targetCase.layersRevision ?? 0)
      applyFeishuBatch(response.batch)
      setLayersDirty(false)
      const ordered = [...response.batch.attachments].sort((left, right) => left.attachmentIndex - right.attachmentIndex)
      const currentIndex = ordered.findIndex((attachment) => attachment.case.id === targetCase.id)
      const next = ordered.slice(currentIndex + 1).find((attachment) => attachment.completionStatus === 'pending')
        ?? ordered.find((attachment) => attachment.completionStatus === 'pending')
      if (next) {
        setActiveCaseId(next.case.id)
        setCaseForm({ sealReason: caseFormText(next.case) })
        setLayers(next.case.layers)
        setPageSizes([])
        setSelectedLayerId(null)
        writeCaseIdToUrl(next.case.id)
      }
    } catch (completeError) {
      setError(requestErrorMessage(completeError, '完成当前附件失败'))
    } finally {
      setIsSaving(false)
    }
  }

  async function finalizeCurrentFeishuBatch() {
    if (batchStampRequirementsBlocked || !activeCase?.feishuBatchId || !activeFeishuBatch || layersDirty || !activeFeishuBatch.allCompleted || !activeFeishuBatch.canFinalize || !canFinalizeCases) return
    setIsSaving(true)
    setError('')
    try {
      const response = await finalizeFeishuBatch(activeCase.feishuBatchId)
      applyFeishuBatch(response.batch)
      setLayersDirty(false)
      setFinalizedBatchFiles(response.files)
      writeCaseIdToUrl('')
      if (canOpenView('archive')) {
        setActiveView('archive')
      } else {
        resetWorkbenchLocalState()
      }
    } catch (finalizeError) {
      setError(requestErrorMessage(finalizeError, '批量归档失败'))
    } finally {
      setIsSaving(false)
    }
  }

  async function bindFeishuConnection(connectionId: string) {
    setIsSaving(true)
    setError('')
    try {
      const response = await fetchFeishuBindUrl(connectionId)
      window.location.assign(response.authorizeUrl)
    } catch (bindError) {
      setError(requestErrorMessage(bindError, '飞书账号绑定失败'))
      setIsSaving(false)
    }
  }

  async function skipCurrentFeishuBinding(connectionId: string) {
    setIsSaving(true)
    setError('')
    try {
      const response = await skipFeishuBinding(connectionId)
      setBootstrap((current) => current ? {
        ...current,
        feishuBindings: (current.feishuBindings ?? feishuBindings).map((binding) => (
          binding.connectionId === connectionId ? response.binding : binding
        )),
      } : current)
      if (pendingFeishuBindings.length <= 1) setFeishuBindingModalOpen(false)
    } catch (skipError) {
      setError(requestErrorMessage(skipError, '保存飞书绑定选择失败'))
    } finally {
      setIsSaving(false)
    }
  }

  function closeAssetDialog() {
    setAssetDialog('')
    setEditingFolderId('')
    setNewFolderName('')
    setNewStampFile(null)
    setNewStampFolderId('')
    setNewStampName('')
    setNewStampDefaultRotation(0)
    setEditingImageAssetId('')
  }

  function openNewFolderDialog() {
    setError('')
    setEditingFolderId('')
    setNewFolderName('')
    setAssetDialog('folder')
  }

  function openEditFolderDialog(folder: SealAssetFolder) {
    setError('')
    setEditingFolderId(folder.id)
    setNewFolderName(folder.name)
    setAssetDialog('folder')
  }

  function openNewStampDialog() {
    setError('')
    setNewStampName('')
    setNewStampFile(null)
    setNewStampDefaultRotation(0)
    setNewStampFolderId(
      selectedStampFolderId !== ALL_STAMP_FOLDER_ID && selectedStampFolderId !== UNFILED_STAMP_FOLDER_ID
        ? selectedStampFolderId
        : assetFolders[0]?.id ?? '',
    )
    setAssetDialog('stamp')
  }

  async function submitAssetFolder() {
    if (!bootstrap || !hasSealPermission(bootstrap.currentUser, 'asset.folder.manage')) {
      setError('仅管理员可维护印章文件夹')
      return
    }
    const name = newFolderName.trim()
    if (!name) {
      setError('文件夹名称不能为空')
      return
    }
    setIsSaving(true)
    setError('')
    try {
      const response = editingFolderId
        ? await updateAssetFolder(editingFolderId, { name })
        : await createAssetFolder({ name })
      setBootstrap((current) =>
        current
          ? {
              ...current,
              assetFolders: editingFolderId
                ? current.assetFolders.map((folder) => (folder.id === response.folder.id ? response.folder : folder))
                : [response.folder, ...current.assetFolders.filter((folder) => folder.id !== response.folder.id)],
            }
          : current,
      )
      if (!editingFolderId) {
        setSelectedStampFolderId(response.folder.id)
      }
      closeAssetDialog()
    } catch (folderError) {
      const fallbackMessage = editingFolderId ? '文件夹编辑失败' : '文件夹创建失败'
      setError(requestErrorMessage(folderError, fallbackMessage))
    } finally {
      setIsSaving(false)
    }
  }

  async function submitStampAsset() {
    if (!bootstrap || !hasSealPermission(bootstrap.currentUser, 'asset.stamp.manage')) {
      setError('仅管理员可维护公共印章')
      return
    }
    const name = newStampName.trim()
    if (!name) {
      setError('印章名称不能为空')
      return
    }
    if (!newStampFile) {
      setError('请先选择印章图片')
      return
    }
    setIsSaving(true)
    setError('')
    try {
      const response = await uploadAsset({ defaultRotation: newStampDefaultRotation, file: newStampFile, folderId: newStampFolderId, kind: 'stamp', name })
      setBootstrap((current) =>
        current
          ? {
              ...current,
              assets: [response.asset, ...current.assets.filter((asset) => asset.id !== response.asset.id)],
            }
          : current,
      )
      setSelectedAssetId(response.asset.id)
      setSelectedLibraryAssetId(response.asset.id)
      setSelectedStampFolderId(ALL_STAMP_FOLDER_ID)
      closeAssetDialog()
    } catch (assetError) {
      setError(requestErrorMessage(assetError, '印章新增失败'))
    } finally {
      setIsSaving(false)
    }
  }

  function startEditingAsset(asset: SealAssetVersion) {
    setEditingAssetFolderId(asset.folderId)
    setEditingAssetId(asset.id)
    setEditingAssetName(asset.name)
  }

  async function saveAssetMetadata(asset: SealAssetVersion) {
    const name = editingAssetName.trim()
    if (!name) {
      setError(asset.kind === 'stamp' ? '印章名称不能为空' : '签名名称不能为空')
      return
    }
    setIsSaving(true)
    setError('')
    try {
      const response = await updateAsset(asset.id, { folderId: editingAssetFolderId, name })
      replaceAsset(response.asset)
      if (response.asset.kind === 'stamp' && selectedStampFolderId !== ALL_STAMP_FOLDER_ID) {
        setSelectedStampFolderId(response.asset.folderId || UNFILED_STAMP_FOLDER_ID)
      }
      setSelectedLibraryAssetId(response.asset.id)
      setEditingAssetFolderId('')
      setEditingAssetId('')
      setEditingAssetName('')
    } catch (assetError) {
      setError(requestErrorMessage(assetError, '素材编辑失败'))
    } finally {
      setIsSaving(false)
    }
  }

  function openAssetImageSettings(asset: SealAssetVersion) {
    setError('')
    setEditingImageAssetId(asset.id)
    setAssetDialog('image')
  }

  async function deleteAssetFromLibrary(asset: SealAssetVersion) {
    const confirmed = await confirm({
      title: '彻底删除印章',
      message: `确认彻底删除「${asset.name}」？`,
      impact: [
        '该印章及其历史素材版本会从印章库移除。',
        '已导出的归档 PDF 不受影响。',
      ],
      confirmLabel: '删除印章',
    })
    if (!confirmed) return
    setIsSaving(true)
    setError('')
    try {
      const response = await deleteAsset(asset.id)
      setBootstrap((current) =>
        current
          ? {
              ...current,
              assets: current.assets.filter(
                (item) => item.assetId !== response.deletedAssetId && !response.deletedVersionIds.includes(item.id),
              ),
            }
          : current,
      )
      setSelectedLibraryAssetId('')
      if (selectedAssetId === asset.id || response.deletedVersionIds.includes(selectedAssetId)) {
        setSelectedAssetId('')
      }
    } catch (assetError) {
      setError(requestErrorMessage(assetError, '印章删除失败'))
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
      setError(requestErrorMessage(assetError, '素材图片替换失败'))
    } finally {
      setIsSaving(false)
    }
  }, [replaceAssetVersion, selectedAssetId, setError, setIsSaving, setSelectedLibraryAssetId])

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
      if (event.defaultPrevented || isSaving) return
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
    if (!asset || !canPlaceTools || (activeCase?.source === 'feishu' && !enabledAssets.some((candidate) => candidate.id === asset.id))) return
    const pageIndex = placementTarget?.pageIndex ?? (
      placement === 'final-page'
        ? Math.max(0, documentPageCount - 1)
        : Math.min(activePreviewPageIndex, documentPageCount - 1)
    )
    const pageSize = pageSizes[pageIndex] ?? DEFAULT_PAGE_SIZE
    const layer = createNormalStampLayer({
      assetId: asset.assetId,
      assetVersionId: asset.id,
      assetName: asset.name,
      kind: asset.kind,
      defaultRotation: asset.defaultRotation,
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
    setLayersDirty(true)
    setSelectedLayerId(nextLayer.id)
  }

  function addNormalLayer(approvedAsset?: SealAssetVersion) {
    const stampAsset = approvedAsset ?? (selectedAsset?.kind === 'stamp' ? selectedAsset : selectPreferredAsset(enabledAssets, 'stamp'))
    addAssetLayer(stampAsset, 'normal')
  }

  function addSignatureLayer() {
    const signatureAsset = selectedAsset?.kind === 'signature' ? selectedAsset : selectPreferredAsset(enabledAssets, 'signature')
    addAssetLayer(signatureAsset, 'final-page')
  }

  function addConsecutiveLayerGroup(approvedAsset?: SealAssetVersion) {
    const stampAsset = approvedAsset ?? (selectedAsset?.kind === 'stamp' ? selectedAsset : selectPreferredAsset(enabledAssets, 'stamp'))
    if (!stampAsset || !canPlaceTools || (activeCase?.source === 'feishu' && !enabledAssets.some((candidate) => candidate.id === stampAsset.id))) return
    const next = createConsecutiveSealLayers({
      assetId: stampAsset.assetId,
      assetVersionId: stampAsset.id,
      assetName: stampAsset.name,
      defaultRotation: stampAsset.defaultRotation,
      pageCount: documentPageCount,
      pageSize: pageSizes[0] ?? DEFAULT_PAGE_SIZE,
      pageSizes,
      yRatio: 0.38,
    })
    const nextGroupId = next[0]?.groupId
    setLayers((current) => [
      ...current.filter((layer) => layer.placement !== 'consecutive' || layer.groupId !== nextGroupId),
      ...next,
    ])
    setLayersDirty(true)
    setSelectedLayerId(next[0]?.id ?? null)
  }

  function addDate() {
    if (!canPlaceTools) return
    const pageIndex = Math.max(0, documentPageCount - 1)
    const layer = createDateLayer({ pageIndex, text: todayText() })
    setLayers((current) => [...current, layer])
    setLayersDirty(true)
    setSelectedLayerId(layer.id)
  }

  function addDateAt(target: { pageIndex: number; xRatio: number; yRatio: number }) {
    if (!canPlaceTools) return
    const layer = createDateLayer({ pageIndex: target.pageIndex, text: todayText() })
    const nextLayer = {
      ...layer,
      xRatio: clampLayerPosition(target.xRatio, layer.widthRatio),
      yRatio: clampLayerPosition(target.yRatio, layer.heightRatio),
    }
    setLayers((current) => [...current, nextLayer])
    setLayersDirty(true)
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
    addAssetLayer(stampAsset, 'normal', input)
  }

  function dragTool(tool: PdfWorkspaceDropTool, event: DragEvent<HTMLButtonElement>) {
    event.dataTransfer.setData('application/x-seal-tool', tool)
    event.dataTransfer.effectAllowed = 'copy'
  }

  function updateLayer(id: string, patch: Partial<SealLayer>, groupPatch = false) {
    setLayers((current) => {
      const source = current.find((layer) => layer.id === id)
      const groupId = source?.groupId
      if (groupPatch && source?.placement === 'consecutive' && groupId) {
        const synchronized = synchronizeConsecutiveSealLayers({
          layers: current.filter((layer) => layer.placement === 'consecutive' && layer.groupId === groupId),
          pageSizes,
          patch,
          sourceLayer: source,
        })
        const byId = new Map(synchronized.map((layer) => [layer.id, layer]))
        return current.map((layer) => byId.get(layer.id) ?? layer)
      }
      return current.map((layer) => (layer.id === id ? { ...layer, ...patch } : layer))
    })
    setLayersDirty(true)
  }

  function replaceSelectedLayerAsset(asset: SealAssetVersion) {
    setLayers((current) => {
      const selected = current.find((layer) => layer.id === selectedLayerId)
      if (!selected || selected.type === 'date' || selected.type !== asset.kind) return current

      return current.map((layer) => {
        const shouldReplaceGroup = selected.placement === 'consecutive' && selected.groupId && layer.groupId === selected.groupId
        if (!shouldReplaceGroup && layer.id !== selected.id) return layer

        return {
          ...layer,
          assetId: asset.assetId,
          assetVersionId: asset.id,
          assetName: asset.name,
        }
      })
    })
    setLayersDirty(true)
  }

  function selectAssetForTool(assetVersionId: string) {
    setSelectedAssetId(assetVersionId)
    const asset = enabledAssets.find((item) => item.id === assetVersionId)
    if (asset) replaceSelectedLayerAsset(asset)
  }

  function removeSelectedLayer() {
    if (!selectedLayerId) return
    const selected = layers.find((layer) => layer.id === selectedLayerId)
    setLayers((current) =>
      selected?.placement === 'consecutive' && selected.groupId
        ? current.filter((layer) => layer.groupId !== selected.groupId)
        : current.filter((layer) => layer.id !== selectedLayerId),
    )
    setLayersDirty(true)
    setSelectedLayerId(null)
  }

  const selectedLayerWidth = useMemo(() => {
    if (!selectedLayer) return 0
    return layerDisplayWidthMillimeters(selectedLayer, selectedPageSize(pageSizes, selectedLayer))
  }, [pageSizes, selectedLayer])

  if (isLoading) {
    return <FullscreenState loading><LoadingState message="Seal 正在加载..." /></FullscreenState>
  }

  if (needsLogin) {
    return <PassAuthRedirectPage />
  }

  if (!bootstrap) {
    return <AccessDeniedPage message={error || '请确认 Seal 模块访问已开通。'} />
  }

  const canManageStampAssets = hasSealPermission(bootstrap.currentUser, 'asset.stamp.manage')
  const canManageAssetFolders = hasSealPermission(bootstrap.currentUser, 'asset.folder.manage')
  const canMaintainStampLibrary = canManageStampAssets || canManageAssetFolders
  const feishuOnly = bootstrap.manualCaseCreationEnabled === false
  const activeViewAccessible = canOpenView(activeView)
  const navigationLabel = (view: ViewKey, label: string) => feishuOnly
    ? view === 'drafts' ? '收件箱' : label
    : label
  const activeViewTitle =
    !activeViewAccessible
      ? '权限受限'
      : activeView === 'workbench'
      ? '工作台'
      : activeView === 'drafts'
        ? feishuOnly ? '收件箱' : '草稿箱'
        : activeView === 'archive'
          ? '操作日志'
          : activeView === 'assets'
            ? '印章库'
            : '飞书集成'

  return (
    <AppShell
      collapsed={sidebarCollapsed}
      onToggleCollapsed={() => setSidebarCollapsed((value) => !value)}
      brand={{ title: 'Seal', subtitle: '用印归档' }}
      appSwitchOptions={APP_SWITCH_OPTIONS}
      version={getAppReleaseVersion('seal')}
      nav={
        <nav className="nav-list sidebar-main-nav" aria-label="Seal 导航">
          {visibleNavItems.map(({ view, label, icon: Icon }) => {
            const allowed = canOpenView(view)
            return (
            <button
              className={activeView === view ? 'nav-item active' : 'nav-item'}
              disabled={!allowed}
              key={view}
              title={allowed ? undefined : ADMIN_ONLY_VIEWS.has(view) ? '仅 Seal 管理员可进入' : '当前账号无进入权限'}
              type="button"
              onClick={() => requestLeave({ type: 'view', view })}
            >
              <Icon size={16} />
              <span className="nav-item__label">{navigationLabel(view, label)}</span>
              {view === 'drafts' ? <PendingCountBadge count={visibleFeishuImportFailures.filter(failure => !failure.acknowledged).length} label="审批通知" /> : null}
            </button>
            )
          })}
        </nav>
      }
      footer={
        <SidebarUserMenu identity={<>
            <strong>{bootstrap.currentUser.displayName || bootstrap.currentUser.username}</strong>
            <span>{(() => {
              const user = bootstrap.currentUser
              const label = permissionSummary(user)
              const remark = displayRemark(user.roleLabel, [user.isPlatformAdmin ? 'admin' : user.role ?? '', label, `Seal ${label}`, ...(user.isPlatformAdmin ? ['平台管理员'] : [])])
              return remark ? `${label} · 备注：${remark}` : label
            })()}</span>
          </>}>
{feishuBindings.length > 0 ? (
            <SidebarUserMenuAction disabled={loggingOut} label="飞书账号" icon={<Link2 size={15} />} onClick={() => setFeishuBindingModalOpen(true)} />
          ) : null}
          <SidebarUserMenuAction disabled={loggingOut} label="退出到登录页" icon={<LogOut size={15} />} onClick={logoutToLogin} />
</SidebarUserMenu>
      }
      mobile={{
        menuOpen: mobileMenuOpen,
        onToggleMenu: () => setMobileMenuOpen((value) => !value),
        subtitle: activeViewAccessible ? navigationLabel(activeView, viewLabel(activeView)) : '权限受限',
        navLabel: '手机导航',
        menu: (
          <>
            {visibleNavItems.map(({ view, label, icon: Icon }) => {
              const allowed = canOpenView(view)
              return (
              <button
                aria-current={activeView === view ? 'page' : undefined}
                className={activeView === view ? 'mobile-menu__item mobile-menu__item--active' : 'mobile-menu__item'}
                disabled={!allowed}
                key={view}
                onClick={() => handleMobileNavigate(view)}
                title={allowed ? undefined : ADMIN_ONLY_VIEWS.has(view) ? '仅 Seal 管理员可进入' : '当前账号无进入权限'}
                type="button"
              >
                <Icon aria-hidden="true" size={16} />
                <span>{navigationLabel(view, label)}</span>
                {view === 'drafts' ? <PendingCountBadge count={visibleFeishuImportFailures.filter(failure => !failure.acknowledged).length} label="审批通知" /> : null}
              </button>
              )
            })}
            {APP_SWITCH_OPTIONS.map((option) => (
              <a
                aria-current={option.current ? 'page' : undefined}
                aria-label={`${option.label} ${option.description}`}
                className="mobile-menu__item"
                href={option.href}
                key={option.label}
                onClick={option.current ? (event) => event.preventDefault() : undefined}
              >
                <span>{option.label}</span>
                <strong>{option.description}</strong>
              </a>
            ))}
            {feishuBindings.length > 0 ? (
              <button
                className="mobile-menu__item"
                type="button"
                onClick={() => {
                  setMobileMenuOpen(false)
                  setFeishuBindingModalOpen(true)
                }}
              >
                <Link2 aria-hidden="true" size={16} />
                <span>飞书账号</span>
              </button>
            ) : null}
            <MobileMenuLogoutAction
              disabled={loggingOut}
              onLogout={logoutToLogin}
            />
          </>
        ),
      }}
      overlay={
        <>
          <ToastMessage dispatch={dispatchToast} message={error} tone="error" />
          {logoutError && !sessionExpired ? (
            <ErrorState
              className="logout-error-banner"
              message={logoutError}
              action={<Button onClick={() => void logoutToLoginImmediately()}>重试退出</Button>}
            />
          ) : null}
          {confirmDialog}
          <SessionExpiredDialog
            open={sessionExpired}
            loginHref={`${TRADA_LOGIN_PATH}?next=${TRADA_DEPLOY_BASE_PATHS.seal}`}
          />
        </>
      }
    >
        <Page
          title={activeViewTitle}
          action={!activeViewAccessible ? null : activeView === 'feishu' ? (
            <Button disabled={isSaving} icon={<Plus size={15} />} variant="primary" onClick={() => void feishuWorkspaceRef.current?.startNewConnection()}>新建连接</Button>
          ) : activeView === 'assets' ? (
            <>
              <Button disabled={!canManageStampAssets || isSaving} icon={<Stamp size={15} />} onClick={openNewStampDialog}>
                新增印章
              </Button>
              <Button disabled={!canManageAssetFolders || isSaving} icon={<FolderPlus size={15} />} variant="primary" onClick={openNewFolderDialog}>
                新增文件夹
              </Button>
            </>
          ) : activeView === 'workbench' ? (
            <>
              {canCreateCases ? (
                <Button icon={<Plus size={15} />} onClick={startNewDraft}>新建用印</Button>
              ) : null}
              {canFinalizeCases && !(activeCase?.source === 'feishu' && activeCase.feishuBatchId) ? (
                <Button
                  disabled={activeView !== 'workbench' || !hasDraftWorkbenchContent || isSaving || approvedStampsBlocked}
                  icon={<CheckCircle2 size={15} />}
                  variant="primary"
                  onClick={() => void finalizeCurrentCase()}
                >
                  正式提交并归档
                </Button>
              ) : null}
            </>
          ) : undefined}
        >
          {activeView === 'feishu' && bootstrap?.restrictedContent ? <p role="status">飞书配置不可在模拟中查看</p> : null}
          {bootstrap?.restrictedContent?.length ? <p role="status">{bootstrap.restrictedContent.join('、')}不可在模拟中查看</p> : null}
          {!activeViewAccessible ? (
            <EmptyState title="暂无可进入的页面" message="飞书集成和印章库仅 Seal 管理员可以进入。" />
          ) : null}

          {activeView === 'workbench' && activeViewAccessible ? (
          <section
            aria-label="Seal 工作台"
            className={`seal-workbench${activeCase?.source === 'feishu' && activeFeishuBatch ? ' seal-workbench--feishu-batch' : ''}`}
          >
            {activeCase?.source === 'feishu' && activeFeishuBatch ? (
              <FeishuBatchAttachmentSelector
                activeCaseId={activeCase.id}
                attachments={activeFeishuBatch.attachments}
                dirty={layersDirty}
                disabled={isSaving}
                onSelect={(caseId) => void switchFeishuBatchAttachment(caseId)}
              />
            ) : null}
            <section aria-label="PDF 预览用印" className="pdf-panel panel" id="seal-pdf-workspace" role="region">
              <div className="panel-heading">
                <div>
                  <h2>PDF 预览用印</h2>
                </div>
                {paperGeometryReady && pageSizes[activePreviewPageIndex] ? (
                  <span aria-label="当前纸张尺寸" className="muted">A4 · {Math.round(pageSizes[activePreviewPageIndex].widthMm)} × {Math.round(pageSizes[activePreviewPageIndex].heightMm)}mm</span>
                ) : null}
              </div>
              {activeCase?.source === 'feishu' ? (
                <div className="upload-strip">
                  <FileText size={14} />
                  <strong>{activeCase.companyName || '未命名公司主体'}</strong>
                  <span className="upload-strip__filename">{activeSourceFileName}</span>
                  <span className="muted">附件来自飞书审批，不能替换</span>
                </div>
              ) : canCreateCases ? (
              <div className="upload-strip">
                <FileInput
                  accept=".pdf,.doc,.docx,.png,.jpg,.jpeg,application/pdf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,image/png,image/jpeg"
                  className="source-file-input"
                  disabled={isSaving}
                  file={localDraftFiles.sourceFile}
                  instruction="选择、拖拽或粘贴合同文件"
                  label="合同文件"
                  placeholder={activeSourceFileName || '尚未选择合同文件'}
                  onFileSelect={(file) => void previewSourceFile(file ?? undefined)}
                  onReject={setError}
                />
                {activeSourceFileName ? (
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
              ) : null}
              {Array.isArray(activeCase?.summaryJson?.workingPaperResizedLayerIds) && activeCase.summaryJson.workingPaperResizedLayerIds.length > 0 ? (
                <p role="status">超出 A4 的旧印章已缩小，请确认尺寸与位置。</p>
              ) : null}
              {!paperReady && !localDraftFiles.sourcePreviewUrl ? paperPreparationError
                ? <ErrorState title="纸张尺寸校准失败" message={paperPreparationError} action={<Button onClick={() => setPaperPreparationAttempt((value) => value + 1)}>重试</Button>} />
                : <LoadingState message="正在校准纸张尺寸" /> : <PdfWorkspace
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
                onActivePageChange={setActivePreviewPageIndex}
                onPageSizesChange={setPageSizes}
                onSelectLayer={setSelectedLayerId}
              />}
            </section>

            <aside aria-label="操作细节" className="workspace-side-panel panel">
              {activeCase?.source === 'feishu' ? (
                <section className="side-panel-section">
                  <div className="panel-heading"><h2>飞书审批信息</h2><HelpTip content="申请信息和附件来自已通过的飞书审批，仅供核对。" label="飞书审批信息说明" /></div>
                  <dl className="feishu-approval-summary">
                    <div><dt>用印事由</dt><dd>{activeCase.sealReason || '-'}</dd></div>
                    <div><dt>公司主体</dt><dd>{activeCase.companyName || '-'}</dd></div>
                    {!activeFeishuBatch ? <div><dt>审批附件</dt><dd><TaskAttachmentNames attachments={taskAttachments(activeCase)} /></dd></div> : null}
                    <div><dt>审批编号</dt><dd>{activeCase.feishuInstanceCode || '-'}</dd></div>
                    {Array.isArray(activeCase.summaryJson?.offlineStampOptionIds) && activeCase.summaryJson.offlineStampOptionIds.length > 0 ? (
                      <div><dt>线下用章</dt><dd>另有 {activeCase.summaryJson.offlineStampOptionIds.length} 项未进入 Seal，仍需按飞书审批在线下办理，不代表已完成。</dd></div>
                    ) : null}
                  </dl>
                  {activeFeishuBatch ? (
                    <div className="feishu-batch-summary">
                      <strong>批次进度</strong>
                      <span>已完成 {activeFeishuBatch.completedCount} / {activeFeishuBatch.totalCount} 个附件</span>
                      <p>{activeFeishuBatch.allCompleted ? '所有附件已确认，可批量归档并输出独立 PDF。' : '完成当前附件后会自动进入下一份待处理文件。'}</p>
                    </div>
                  ) : null}
                </section>
              ) : (
                <section className="side-panel-section">
                  <div className="panel-heading">
                    <h2>用印信息</h2>
                  </div>
                  <div className="case-create-form">
                    <label>
                      用印标题与事由
                      <textarea
                        aria-label="用印标题与事由"
                        placeholder="例如：客户年度采购协议，审批完成后需加盖合同章"
                        required
                        rows={3}
                        value={caseForm.sealReason}
                        onChange={(event) => setCaseForm({ sealReason: event.target.value })}
                      />
                    </label>
                    <HelpTip content="第一行会作为草稿箱和归档记录标题。" label="用印标题与事由说明" />
                  </div>
                </section>
              )}

              {activeCase?.source !== 'feishu' && canCreateCases ? (
              <section className="side-panel-section">
                <div className="panel-heading">
                  <h2>OA 审批截图</h2>
                </div>
                <div className="proof-dropzone">
                  <FileInput
                    accept="image/png,image/jpeg,image/webp"
                    disabled={isSaving}
                    file={localDraftFiles.approvalProofFile}
                    instruction="选择、拖拽或粘贴图片"
                    label="OA 审批截图"
                    placeholder="尚未选择图片"
                    onFileSelect={(file) => void uploadProofFile(file ?? undefined)}
                    onReject={setError}
                  />
                  {approvalProofUrl ? (
                    <figure className="proof-preview">
                      <img alt="OA 审批截图预览" src={approvalProofUrl} />
                      <div className="proof-preview__meta">
                        <figcaption>{activeApprovalProofFileName}</figcaption>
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
              ) : null}

              <section className="side-panel-section">
                  <div className="panel-heading">
                    <h2>用印工具</h2>
                    {activeCase?.source === 'feishu' ? <HelpTip content="选择普通章或骑缝章后，可在文件中移动并调整大小、角度。" label="用印工具说明" /> : null}
                  </div>
                {activeCase?.source === 'feishu' ? (
                  <div className="tool-section approved-stamp-tools">
                    <p className="field-hint">审批指定印章只能用于本任务。</p>
                    {stampRequirementsNeedReview ? <p role="alert">此任务的审批用章要求待核验，暂不能完成或归档。</p>
                      : missingRequiredStamps.length > 0 ? <p role="status">当前附件待盖：{requiredStampNames.join('、')}</p>
                      : (activeCase.requiredStampAssetIds?.length ?? 0) > 0 ? <p role="status">当前附件已盖齐审批要求的电子印章。</p> : null}
                    {canVerifyStampRequirements ? <Button
                      disabled={isSaving || Boolean(verifyingStampCaseId)} onClick={() => void verifyCurrentStampRequirements()}
                    >{verifyingStampCaseId === activeCase.id ? '正在核验…' : '核验审批用章'}</Button> : null}
                    {stampRequirementsNeedReview && !canVerifyStampRequirements ? <p>请联系管理员核验审批用章。</p> : null}
                    {stampVerificationError?.caseId === activeCase.id ? <p role="alert">{stampVerificationError.message}</p> : null}
                    {enabledAssets.length > 0 ? enabledAssets.map((asset) => (
                      <div className="approved-stamp-tool" key={asset.id}>
                        <strong>{asset.name}</strong>
                        <div className="button-grid">
                          <Button
                            aria-label={`添加普通章 ${asset.name}`}
                            disabled={!paperGeometryReady}
                            icon={<Stamp size={14} />}
                            onClick={() => addNormalLayer(asset)}
                          >
                            普通盖章
                          </Button>
                          <Button
                            aria-label={`添加骑缝章 ${asset.name}`}
                            disabled={!paperGeometryReady}
                            icon={<PanelLeft size={14} />}
                            onClick={() => addConsecutiveLayerGroup(asset)}
                          >
                            骑缝章
                          </Button>
                        </div>
                      </div>
                    )) : <p role="alert" className="muted">当前任务没有可用的审批印章，无法继续用印。请联系管理员检查公司与印章映射。</p>}
                  </div>
                ) : (
                <div className="tool-section">
                  <SelectField ariaLabel="素材类型" label="素材类型" options={[{ value: 'stamp', label: '印章' }, { value: 'signature', label: '签名' }]} sortOptions={false} value={assetKind} onChange={(value) => setAssetKind(value as SealAssetVersion['kind'])} />
                  <SelectField ariaLabel="选择素材" label="选择素材" options={enabledAssets.filter((asset) => asset.kind === assetKind).map((asset) => ({ value: asset.id, label: asset.name }))} sortOptions={false} value={selectedAssetId} onChange={selectAssetForTool} />
                  <div className="button-grid">
                    <Button
                      draggable
                      disabled={!canPlaceTools || !selectPreferredAsset(enabledAssets, 'stamp')}
                      icon={<Stamp size={14} />}
                      title="拖到 PDF 或点击放置"
                      onClick={() => addNormalLayer()}
                      onDragStart={(event) => dragTool('normal-stamp', event)}
                    >
                      普通盖章
                    </Button>
                    <Button disabled={!canPlaceTools || !selectPreferredAsset(enabledAssets, 'stamp')} icon={<PanelLeft size={14} />} onClick={() => addConsecutiveLayerGroup()}>
                      骑缝章
                    </Button>
                    <Button
                      draggable
                      disabled={!canPlaceTools || !selectPreferredAsset(enabledAssets, 'signature')}
                      icon={<PenLine size={14} />}
                      title="拖到 PDF 或点击放置"
                      onClick={addSignatureLayer}
                      onDragStart={(event) => dragTool('signature', event)}
                    >
                      放置签名
                    </Button>
                    <Button disabled={!canPlaceTools} draggable icon={<FileText size={14} />} title="拖到 PDF 或点击放置" onClick={addDate} onDragStart={(event) => dragTool('date', event)}>
                      日期
                    </Button>
                  </div>
                </div>
                )}
              </section>
            </aside>
            {activeCase?.source === 'feishu' && activeFeishuBatch ? (
              <section className="feishu-batch-footer" aria-label="飞书附件批量操作">
                <div>
                  <strong>已完成 {activeFeishuBatch.completedCount} / {activeFeishuBatch.totalCount} 个附件</strong>
                  <span>{batchStampRequirementsBlocked ? '仍有附件未满足审批用章要求' : activeFeishuBatch.allCompleted ? '全部确认后统一归档' : '请逐份确认用印位置'}</span>
                </div>
                <div className="feishu-batch-footer__actions">
                  {canCloseTask(activeCase) ? <Button variant="danger" disabled={isSaving} icon={<CircleX size={14} />} onClick={() => startClosingTask(activeCase)}>关闭任务</Button> : null}
                  <Button disabled={isSaving || !layersDirty} icon={<Save size={15} />} onClick={() => void saveCurrentFeishuAttachmentFromFooter()}>
                    保存当前附件
                  </Button>
                  <Button
                    disabled={isSaving || activeCase.status === 'archived' || layers.length === 0 || !canFinalizeCases || approvedStampsBlocked}
                    icon={<CheckCircle2 size={15} />}
                    onClick={() => void completeCurrentFeishuAttachment()}
                  >
                    完成当前附件并继续
                  </Button>
                  <Button
                    disabled={isSaving || batchStampRequirementsBlocked || layersDirty || !activeFeishuBatch.allCompleted || !activeFeishuBatch.canFinalize || !canFinalizeCases}
                    icon={<Archive size={15} />}
                    variant="primary"
                    onClick={() => void finalizeCurrentFeishuBatch()}
                  >
                    批量归档并输出 {activeFeishuBatch.totalCount} 个 PDF
                  </Button>
                </div>
              </section>
            ) : null}
          </section>
        ) : null}

        {activeView === 'drafts' && activeViewAccessible ? (
          <section className="archive-view" aria-label={feishuOnly ? '收件箱' : '草稿箱'}>
            {isSealAdmin ? (
              <div className="inbox-scope-toolbar">
                <span className="muted">
                  {showAllAdminInboxes ? '当前显示所有人的收件箱。' : '当前只显示你自己的收件箱。'}
                </span>
                <Button onClick={() => setShowAllAdminInboxes((current) => !current)}>
                  {showAllAdminInboxes ? '返回我的收件箱' : '查看其他人的收件箱'}
                </Button>
              </div>
            ) : null}
            <div className="inbox-scope-toolbar">
              <Button disabled={Boolean(importFailureAction)} onClick={() => void toggleHiddenImportFailures()}>
                {importFailureAction?.id === 'history' ? '正在读取…' : showHiddenImportFailures ? '只看未隐藏通知' : '查看已隐藏通知'}
              </Button>
              {importFailureHistoryError ? <p role="alert">{importFailureHistoryError}</p> : null}
              {noticeRefreshError ? <p role="alert">{noticeRefreshError}</p> : null}
            </div>
            {visibleFeishuImportFailures.length > 0 ? (
              <div className="feishu-import-failures">
                <Panel
                  title={`审批通知（${visibleFeishuImportFailures.length}）`}
                  hint={isSealAdmin && showAllAdminInboxes ? '当前显示全员审批通知。' : undefined}
                >
                <div className="feishu-import-failure-list">
                  {visibleFeishuImportFailures.map((failure) => {
                    const acknowledging = acknowledgingImportFailureId === failure.id
                    return (
                      <article className={`feishu-import-failure-card${failure.outcomeCode === 'offline_only' ? ' feishu-import-failure-card--offline' : ''}`} key={failure.id}>
                        <div className="feishu-import-failure-card__heading">
                          <span>{failure.outcomeCode === 'offline_only' ? <CheckCircle2 aria-hidden="true" size={17} /> : <CircleAlert aria-hidden="true" size={17} />}</span>
                          <div>
                            <strong>{failure.outcomeCode === 'offline_only' ? '仅线下用章，未创建 Seal 任务' : failure.status === 'queued' ? '已排队，等待导入' : failure.status === 'processing' ? '正在重新导入' : failure.status === 'complete' ? '导入已完成，请检查收件箱' : failure.status === 'failed' && !failure.canRetry ? '导入失败，等待自动重试' : '飞书审批导入失败'}</strong>
                            <small>审批编号 {failure.instanceCode}</small>
                          </div>
                        </div>
                        {failure.outcomeCode === 'offline_only' ? <><p>{failure.offlineStampNames?.length ? `线下章：${failure.offlineStampNames.join('、')}` : '审批仅包含线下用章。'}</p><p>请按已通过的飞书审批线下办理，无需在 Seal 重新导入；如用章方式有误，请先在飞书重新发起正确的审批。</p></> : null}
                        {!failure.status || failure.status === 'terminal' || failure.status === 'failed' ? <p>{failure.errorMessage}</p> : null}
                        <dl className="feishu-import-failure-details">
                          {isSealAdmin ? <div><dt>对应用户</dt><dd>{formatFeishuFailureIdentity(failure)}</dd></div> : null}
                          <div><dt>公司主体</dt><dd>{failure.companyName || '未识别'}</dd></div>
                          <div><dt>用印事由</dt><dd>{failure.sealReason || '未读取'}</dd></div>
                          <div><dt>尝试次数</dt><dd>{failure.attempts ?? 0} 次</dd></div>
                          <div><dt>更新时间</dt><dd>{formatSealDateTime(failure.updatedAt)}</dd></div>
                        </dl>
                        {importFailureErrors[failure.id] ? <p role="alert">{importFailureErrors[failure.id]}</p> : null}
                        <div className="feishu-import-failure-card__actions">
                          {failure.canRetry && !isReadOnlyPreviewActive() ? <Button
                            disabled={Boolean(importFailureAction)}
                            onClick={() => void actOnImportFailure(failure, 'retry')}
                          >{importFailureAction?.id === failure.id && importFailureAction.kind === 'retry' ? '正在提交…' : '重新导入'}</Button> : null}
                          <Button disabled={Boolean(importFailureAction)} onClick={() => void actOnImportFailure(failure, 'check')}>
                            {importFailureAction?.id === failure.id && importFailureAction.kind === 'check' ? '正在检查…' : '检查状态'}
                          </Button>
                          <Button disabled={isReadOnlyPreviewActive() || Boolean(acknowledgingImportFailureId) || Boolean(importFailureAction)} onClick={() => void acknowledgeImportFailure(failure.id)}>
                            {acknowledging ? '正在确认…' : '我知道了，隐藏提醒'}
                          </Button>
                        </div>
                      </article>
                    )
                  })}
                </div>
                {failureAcknowledgeError ? (
                  <ErrorState title="未能隐藏审批提醒" message={failureAcknowledgeError} />
                ) : null}
                </Panel>
              </div>
            ) : null}
            <Panel
              title={feishuOnly ? '待办用印任务' : '草稿列表'}
              hint={feishuOnly && isSealAdmin && showAllAdminInboxes ? '拖动待办卡片到同事列，即可调整实际收件箱归属。' : undefined}
            >
              <div className="archive-toolbar archive-toolbar--split">
                <SearchField
                  ariaLabel={feishuOnly ? '搜索待办标题、事由、操作人、文件名' : '搜索草稿标题、事由、操作人、文件名'}
                  className="search-box"
                  placeholder={feishuOnly ? '搜索待办标题、事由、操作人、文件名' : '搜索草稿标题、事由、操作人、文件名'}
                  value={query}
                  onValueChange={setQuery}
                />
                <span className="muted">{feishuOnly
                  ? isSealAdmin
                    ? showAllAdminInboxes
                      ? '当前显示所有人的收件箱；下拉转交和拖动调配都会立即修改待办归属。'
                      : '只显示你自己的待办任务；需要时可查看其他人的收件箱。'
                    : '只显示飞书审批通过后推送给当前用户的待办任务；可转交给其他已开通 Seal 的同事。'
                  : '只有点击保存并离开的用印单会保留在草稿箱；删除草稿会彻底删除记录和文件。'}</span>
              </div>
              {feishuOnly && isSealAdmin && showAllAdminInboxes ? (
                <div className="inbox-board" aria-label="全员收件箱" role="region">
                  {adminInboxGroups.map(({ user, cases: userCases }) => (
                    <section
                      aria-label={`${user.displayName}的收件箱`}
                      className={[
                        'inbox-column',
                        draggedInboxCaseId && user.eligible ? 'inbox-column--drop-ready' : '',
                        !user.eligible ? 'inbox-column--inactive' : '',
                      ].filter(Boolean).join(' ')}
                      key={user.authUserId}
                      onDragOver={(event) => {
                        if (!user.eligible) return
                        event.preventDefault()
                        event.dataTransfer.dropEffect = 'move'
                      }}
                      onDrop={(event) => {
                        if (!user.eligible) return
                        event.preventDefault()
                        const caseId = event.dataTransfer.getData('text/plain') || draggedInboxCaseId
                        const record = inboxCases.find((item) => item.id === caseId)
                        if (record && record.operatorAuthUserId !== user.authUserId) {
                          void transferCase(record, user.authUserId)
                        }
                      }}
                    >
                      <header className="inbox-column__header">
                        <div>
                          <strong>{user.displayName}</strong>
                          <span>{user.eligible ? 'Seal 已开通' : '当前不可接收'}</span>
                        </div>
                        <b>{userCases.length}</b>
                      </header>
                      <div className="inbox-column__cases">
                        {userCases.length > 0 ? userCases.map((record) => (
                          <article
                            aria-label={`待办 ${caseDisplayTitle(record)}`}
                            className="inbox-task-card"
                            draggable={!isSaving}
                            key={record.id}
                            onDragEnd={() => setDraggedInboxCaseId('')}
                            onDragStart={(event) => {
                              setDraggedInboxCaseId(record.id)
                              event.dataTransfer.effectAllowed = 'move'
                              event.dataTransfer.setData('text/plain', record.id)
                            }}
                          >
                            <div className="inbox-task-card__content">
                              <strong className="inbox-task-reason">{caseDisplayReason(record) || caseDisplayTitle(record)}</strong>
                              <TaskAttachmentNames attachments={taskAttachments(record)} />
                              <span>{inboxTaskStatus(record)} · {formatSealDateTime(record.updatedAt)}</span>
                            </div>
                            <div className="inbox-task-card__actions">
                              {record.operatorAuthUserId === currentAuthUserId ? (
                                <TextAction aria-label={`开始用印 ${caseDisplayTitle(record)}`} disabled={isSaving} onClick={() => openCaseInWorkbench(record)}>开始用印</TextAction>
                              ) : null}
                              {transferControls(record)}
                              {canCloseTask(record) ? (
                                taskIsCompleted(record)
                                  ? <TextAction aria-label={`移出收件箱 ${caseDisplayTitle(record)}`} disabled={isSaving} onClick={() => void dismissCompletedTask(record)}>移出收件箱</TextAction>
                                  : <TextAction danger aria-label={`关闭任务 ${caseDisplayTitle(record)}`} disabled={isSaving} icon={<CircleX size={12} />} onClick={() => startClosingTask(record)}>关闭任务</TextAction>
                              ) : null}
                            </div>
                          </article>
                        )) : <span className="inbox-column__empty">暂无待办</span>}
                      </div>
                    </section>
                  ))}
                </div>
              ) : (
              <div className="archive-table-wrap table-viewport">
                <table className="archive-table">
                  <thead>
                    <tr>
                      <th>{feishuOnly ? '用印事由' : '标题'}</th>
                      <th>状态</th>
                      <th>操作人</th>
                      {feishuOnly ? null : <th>用印事由</th>}
                      <th>文件</th>
                      <th>更新时间</th>
                      <th>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleDraftCases.length > 0 ? (
                      visibleDraftCases.map((record) => (
                        <tr key={record.id}>
                          <td className="inbox-task-reason">{feishuOnly ? caseDisplayReason(record) || caseDisplayTitle(record) : caseDisplayTitle(record)}</td>
                          <td>{inboxTaskStatus(record)}</td>
                          <td>{record.operatorDisplayName}</td>
                          {feishuOnly ? null : <td>{caseDisplayReason(record)}</td>}
                          <td><TaskAttachmentNames attachments={taskAttachments(record)} /></td>
                          <td>{formatSealDateTime(record.updatedAt)}</td>
                          <td>
                            <TableActions>
                              <TextAction aria-label={`${feishuOnly || record.source === 'feishu' ? '开始用印' : '继续编辑'} ${caseDisplayTitle(record)}`} disabled={isSaving} onClick={() => openCaseInWorkbench(record)}>
                                {feishuOnly || record.source === 'feishu' ? '开始用印' : '继续编辑'}
                              </TextAction>
                              {record.source === 'feishu' ? transferControls(record) : null}
                              {record.source === 'feishu' && canCloseTask(record) ? taskIsCompleted(record)
                                ? <TextAction aria-label={`移出收件箱 ${caseDisplayTitle(record)}`} disabled={isSaving} onClick={() => void dismissCompletedTask(record)}>移出收件箱</TextAction>
                                : <TextAction danger aria-label={`关闭任务 ${caseDisplayTitle(record)}`} disabled={isSaving} icon={<CircleX size={12} />} onClick={() => startClosingTask(record)}>关闭任务</TextAction> : null}
                              {canDeleteCases && record.source !== 'feishu' ? <TextAction aria-label={`删除草稿 ${caseDisplayTitle(record)}`} danger disabled={isSaving} icon={<Trash2 size={12} />} onClick={() => void deleteDraftCase(record)}>删除</TextAction> : null}
                            </TableActions>
                          </td>
                        </tr>
                      ))
                    ) : (
                      <TableEmptyState colSpan={feishuOnly ? 6 : 7} title={feishuOnly ? '暂无待办用印任务' : '暂无草稿'} />
                    )}
                  </tbody>
                </table>
              </div>
              )}
            </Panel>
          </section>
        ) : null}

        {activeView === 'archive' && activeViewAccessible ? (
          <section className="archive-view" aria-label="操作日志">
            <Panel title="历史用印文件">
              <div className="archive-toolbar">
                <SearchField
                  ariaLabel="搜索用印事由、操作人、文件名"
                  className="search-box"
                  placeholder="搜索用印事由、操作人、文件名"
                  value={query}
                  onValueChange={setQuery}
                />
              </div>
              <div className="archive-table-wrap table-viewport">
                <table className="archive-table">
                  <thead>
                    <tr>
                      <th>用印事由</th>
                      {feishuOnly ? <th>状态</th> : null}
                      <th>操作人</th>
                      <th>调用资产</th>
                      <th>文件</th>
                      <th>OA 截图</th>
                      <th>处理时间</th>
                      <th>操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredArchivedCases.length > 0 ? (
                      filteredArchivedCases.map((record) => (
                        <tr key={record.id}>
                          <td>
                            {record.status === 'closed' ? (
                              <div className="archive-record-summary">
                                <strong>{caseDisplayReason(record) || caseDisplayTitle(record)}</strong>
                                <small>{record.companyName || '未记录公司主体'} · 审批编号 {record.feishuInstanceCode || '-'}</small>
                                {typeof record.summaryJson?.closeReason === 'string' ? <small>关闭原因：{record.summaryJson.closeReason}</small> : null}
                              </div>
                            ) : caseDisplayReason(record)}
                          </td>
                          {feishuOnly ? <td>{statusLabel(record.status)}</td> : null}
                          <td>{record.operatorDisplayName}</td>
                          <td>
                            {caseAssetUsage(record).length > 0 ? (
                              <div className="usage-list">
                                {caseAssetUsage(record).map((asset) => (
                                  <span className="usage-pill" key={asset.id}>
                                    {asset.summary}
                                  </span>
                                ))}
                              </div>
                            ) : (
                              '-'
                            )}
                          </td>
                          <td className="task-file-name">{record.sourceFileName || '-'}</td>
                          <td>
                            {record.approvalProofFileName ? (
                              <a
                                className="archive-proof-link"
                                href={caseApprovalProofUrl(record.id, record.updatedAt)}
                                rel="noreferrer"
                                target="_blank"
                              >
                                <img alt={`OA 审批截图：${caseDisplayReason(record) || caseDisplayTitle(record)}`} src={caseApprovalProofUrl(record.id, record.updatedAt)} />
                              </a>
                            ) : (
                              '-'
                            )}
                          </td>
                          <td>{formatSealDateTime(record.archivedAt || record.updatedAt)}</td>
                          <td>
                            {record.status === 'archived' && canDownloadArchivedPdfs
                              ? <TextActionLink href={sealedPdfUrl(record.id)}>下载 PDF</TextActionLink>
                              : record.status === 'closed' && record.sourceFileName && bootstrap && hasSealPermission(bootstrap.currentUser, 'case.read')
                                ? <TextActionLink href={casePdfUrl(record.id, record.updatedAt)} target="_blank" rel="noreferrer">查看附件</TextActionLink>
                                : <span className="muted">{record.status === 'archived' ? '无下载权限' : record.status === 'closed' && !record.sourceFileName ? '仅文字记录' : '仅供查阅'}</span>}
                          </td>
                        </tr>
                      ))
                    ) : (
                      <TableEmptyState colSpan={feishuOnly ? 8 : 7} title="暂无历史用印记录" />
                    )}
                  </tbody>
                </table>
              </div>
            </Panel>
          </section>
        ) : null}

        <FeishuAdminWorkspace
          ref={feishuWorkspaceRef}
          active={activeView === 'feishu' && activeViewAccessible && !bootstrap?.restrictedContent}
          assetFolders={assetFolders}
          stampLibraryAssets={stampLibraryAssets}
          isSaving={isSaving}
          setIsSaving={setIsSaving}
          setError={setError}
          loadBootstrap={loadBootstrap}
          confirm={confirm}
        />

        {activeView === 'assets' && activeViewAccessible ? (
          <section className="assets-view">
            <section className="asset-folder-panel" aria-label="印章文件夹">
              <Panel title="印章文件夹">
                {!canMaintainStampLibrary ? (
                  <p className="permission-note">公共印章和印章文件夹只能由管理员添加、编辑和删除。</p>
                ) : null}
                <div className="asset-folder-list">
                  <button
                    className={selectedStampFolderId === ALL_STAMP_FOLDER_ID ? 'asset-folder-item asset-folder-item--active' : 'asset-folder-item'}
                    type="button"
                    onClick={() => setSelectedStampFolderId(ALL_STAMP_FOLDER_ID)}
                  >
                    <span>全部印章</span>
                    <strong>{stampLibraryAssets.length}</strong>
                  </button>
                  {assetFolders.map((folder) => (
                    <span className="asset-folder-control" key={folder.id}>
                      <button
                        className={selectedStampFolderId === folder.id ? 'asset-folder-item asset-folder-item--active' : 'asset-folder-item'}
                        type="button"
                        onClick={() => setSelectedStampFolderId(folder.id)}
                      >
                        <span>{folder.name}</span>
                        <strong>{stampFolderCounts.get(folder.id) ?? 0}</strong>
                      </button>
                      {canManageAssetFolders ? (
                        <button
                          aria-label={`编辑文件夹 ${folder.name}`}
                          className="asset-folder-edit-button"
                          disabled={isSaving}
                          title="编辑文件夹名称"
                          type="button"
                          onClick={() => openEditFolderDialog(folder)}
                        >
                          <Pencil size={12} />
                        </button>
                      ) : null}
                    </span>
                  ))}
                  <button
                    className={selectedStampFolderId === UNFILED_STAMP_FOLDER_ID ? 'asset-folder-item asset-folder-item--active' : 'asset-folder-item'}
                    type="button"
                    onClick={() => setSelectedStampFolderId(UNFILED_STAMP_FOLDER_ID)}
                  >
                    <span>未分类</span>
                    <strong>{stampFolderCounts.get(UNFILED_STAMP_FOLDER_ID) ?? 0}</strong>
                  </button>
                </div>
              </Panel>
            </section>
            <section className="asset-list-panel" aria-label="印章清单">
              <Panel title="印章清单" hint="替换图片会生成新版本；删除会彻底移除该印章。">
                <div className="asset-list">
                {visibleStampLibraryAssets.length === 0 ? (
                  <EmptyState className="asset-list-empty" title={null} message="当前文件夹暂无印章。" />
                ) : null}
                {visibleStampLibraryAssets.map((asset) => {
                  const canManageCurrentAsset = canManageAsset(asset, bootstrap.currentUser)
                  const isSelectedAsset = selectedLibraryAssetId === asset.id

                  return (
                  <article
                    aria-label={`${asset.name} 素材卡片`}
                    className={[
                      asset.enabled ? 'asset-card' : 'asset-card asset-card--disabled',
                      isSelectedAsset ? 'asset-card--selected' : '',
                      editingAssetId === asset.id ? 'asset-card--editing' : '',
                    ].filter(Boolean).join(' ')}
                    key={asset.id}
                    tabIndex={0}
                    onClick={() => setSelectedLibraryAssetId(asset.id)}
                    onFocus={() => setSelectedLibraryAssetId(asset.id)}
                    onPaste={(event) => {
                      if (event.defaultPrevented) return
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
                            void saveAssetMetadata(asset)
                          }}
                        >
                          <label>
                            名称
                            <input
                              aria-label={`编辑 ${asset.name} 名称`}
                              value={editingAssetName}
                              onChange={(event) => setEditingAssetName(event.target.value)}
                            />
                          </label>
                          {asset.kind === 'stamp' ? (
                            <SelectField ariaLabel={`移动 ${asset.name} 到文件夹`} emptyLabel="未分类" label="文件夹" options={assetFolders.map((folder) => ({ value: folder.id, label: folder.name }))} sortOptions={false} value={editingAssetFolderId} onChange={setEditingAssetFolderId} />
                          ) : null}
                          <Button disabled={isSaving} icon={<Save size={13} />} type="submit">保存</Button>
                          <Button
                            disabled={isSaving}
                            onClick={() => {
                              setEditingAssetFolderId('')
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
                          <div className="asset-card__meta">
                            <span className="asset-card__folder">文件夹：{assetFolderLabel(asset, assetFolders)}</span>
                            <span>默认角度 {asset.defaultRotation}°</span>
                            <span>{asset.enabled ? '已启用' : '图片已删除'}</span>
                            <span>版本 {asset.id.slice(-6)}</span>
                          </div>
                          <span className="asset-card__hint">
                            {isSelectedAsset ? '已选中，可直接粘贴新图片' : '点击选中后可粘贴新图片'}
                          </span>
                        </>
                      )}
                    </div>
                    <div className="asset-card__actions">
                      {canManageCurrentAsset && editingAssetId !== asset.id ? (
                        <>
                          <button
                            aria-label={`编辑 ${asset.name}`}
                            className="asset-action-button"
                            disabled={isSaving}
                            type="button"
                            onClick={() => startEditingAsset(asset)}
                          >
                            <Pencil size={13} />
                            <span>编辑</span>
                          </button>
                          <button
                            aria-label={`裁剪并设置 ${asset.name} 默认角度`}
                            className="asset-action-button"
                            disabled={isSaving || !asset.enabled}
                            type="button"
                            onClick={() => openAssetImageSettings(asset)}
                          >
                            <Crop size={13} />
                            <span>裁剪与角度</span>
                          </button>
                          <FileInput
                            accept="image/png,image/jpeg"
                            className="asset-replacement-file-input"
                            disabled={isSaving}
                            instruction={asset.enabled ? '选择、拖拽或粘贴新图片' : '选择、拖拽或粘贴图片'}
                            label={asset.enabled ? `替换 ${asset.name} 图片` : `上传 ${asset.name} 图片`}
                            placeholder={asset.enabled ? '替换会生成新版本' : '上传图片以重新启用'}
                            onFileSelect={(file) => void replaceAssetImageFromLibrary(asset, file ?? undefined)}
                            onReject={setError}
                          />
                          {asset.enabled ? (
                            <button
                              aria-label={`删除 ${asset.name}`}
                              className="asset-action-button asset-action-button--danger"
                              disabled={isSaving}
                              type="button"
                              onClick={() => void deleteAssetFromLibrary(asset)}
                            >
                              <Trash2 size={13} />
                              <span>删除</span>
                            </button>
                          ) : null}
                        </>
                      ) : !canManageCurrentAsset ? (
                        <span className="asset-card__locked">仅管理员可管理</span>
                      ) : null}
                    </div>
                  </article>
                  )
                })}
                </div>
              </Panel>
            </section>
            <Modal className="asset-modal"
              closeOnEscape={!isSaving}
              hideCloseButton={isSaving}
              open={assetDialog === 'folder'}
              title={editingFolderId ? '编辑文件夹' : '新增文件夹'}
              onClose={isSaving ? () => undefined : closeAssetDialog}
            >
              <p className="muted">{editingFolderId ? '修改后会同步显示在印章清单和筛选中。' : '用于按公司整理公共印章。'}</p>
              <form
                className="asset-dialog-form"
                onSubmit={(event) => {
                  event.preventDefault()
                  void submitAssetFolder()
                }}
              >
                <label>
                  文件夹名称
                  <input
                    aria-label="文件夹名称"
                    data-modal-initial-focus="true"
                    placeholder="例如：亚太公司"
                    value={newFolderName}
                    onChange={(event) => setNewFolderName(event.target.value)}
                  />
                </label>
                <div className="asset-dialog-actions">
                  <Button disabled={isSaving} onClick={closeAssetDialog}>取消</Button>
                  <Button disabled={isSaving} icon={editingFolderId ? <Save size={14} /> : <FolderPlus size={14} />} type="submit" variant="primary">
                    {editingFolderId ? '保存名称' : '创建文件夹'}
                  </Button>
                </div>
              </form>
            </Modal>
            <Modal className="asset-modal"
              closeOnEscape={!isSaving}
              hideCloseButton={isSaving}
              open={assetDialog === 'stamp'}
              title="新增印章"
              onClose={isSaving ? () => undefined : closeAssetDialog}
            >
              <p className="muted">支持 PNG、JPG、JPEG，保存后进入所选文件夹。</p>
              <form
                className="asset-dialog-form"
                onSubmit={(event) => {
                  event.preventDefault()
                  void submitStampAsset()
                }}
              >
                <label>
                  印章名称
                  <input
                    aria-label="印章名称"
                    data-modal-initial-focus="true"
                    placeholder="例如：亚太合同章"
                    value={newStampName}
                    onChange={(event) => setNewStampName(event.target.value)}
                  />
                </label>
                <SelectField ariaLabel="所属文件夹" emptyLabel="未分类" label="所属文件夹" options={assetFolders.map((folder) => ({ value: folder.id, label: folder.name }))} sortOptions={false} value={newStampFolderId} onChange={setNewStampFolderId} />
                <FileInput
                  accept="image/png,image/jpeg"
                  disabled={isSaving}
                  file={newStampFile}
                  instruction="选择、拖拽或粘贴图片"
                  label="印章图片"
                  placeholder="尚未选择图片"
                  onFileSelect={setNewStampFile}
                  onReject={setError}
                />
                <label>
                  默认旋转角度（度）
                  <input
                    aria-label="新增印章默认旋转角度"
                    max="180"
                    min="-180"
                    step="1"
                    type="number"
                    value={newStampDefaultRotation}
                    onChange={(event) => setNewStampDefaultRotation(Number(event.target.value))}
                  />
                </label>
                <div className="asset-dialog-actions">
                  <Button disabled={isSaving} onClick={closeAssetDialog}>取消</Button>
                  <Button disabled={isSaving} icon={<Stamp size={14} />} type="submit" variant="primary">保存印章</Button>
                </div>
              </form>
            </Modal>
            {assetDialog === 'image' && editingImageAsset ? (
              <AssetImageSettingsDialog
                key={editingImageAsset.id}
                asset={editingImageAsset}
                onClose={closeAssetDialog}
                onError={setError}
                onSaved={onAssetImageSaved}
                onSavingChange={setIsSaving}
              />
            ) : null}
          </section>
        ) : null}
        <Modal
          className="feishu-binding-modal"
          closeOnEscape={pendingFeishuBindings.length === 0 && !isSaving}
          hideCloseButton={pendingFeishuBindings.length > 0 || isSaving}
          open={feishuBindingModalOpen}
          title={pendingFeishuBindings.length > 0 ? '绑定飞书账号' : '飞书账号'}
          titleIcon={<Link2 aria-hidden="true" size={18} />}
          onClose={pendingFeishuBindings.length > 0 || isSaving ? () => undefined : () => setFeishuBindingModalOpen(false)}
        >
          <p className="muted">
            每个飞书主体独立绑定。你可以只绑定自己使用的主体；选择不绑定后，仍可从这里继续绑定。
          </p>
          <div className="feishu-binding-list">
            {feishuBindings.map((binding) => (
              <article className="feishu-binding-card" key={binding.connectionId}>
                <div>
                  <strong>{binding.connectionName}</strong>
                  <span className={`feishu-binding-status feishu-binding-status--${binding.status}`}>
                    {binding.status === 'bound'
                      ? `已绑定：${binding.feishuUserName || '飞书账号'}`
                      : binding.status === 'skipped'
                        ? '已选择不绑定'
                        : '请选择是否绑定'}
                  </span>
                </div>
                <div className="feishu-binding-actions">
                  {binding.status === 'pending' ? (
                    <Button disabled={isSaving} onClick={() => void skipCurrentFeishuBinding(binding.connectionId)}>不绑定</Button>
                  ) : null}
                  <Button disabled={isSaving} variant={binding.status === 'pending' ? 'primary' : 'secondary'} onClick={() => void bindFeishuConnection(binding.connectionId)}>
                    {binding.status === 'bound' ? '重新绑定' : binding.status === 'skipped' ? '继续绑定' : '绑定飞书'}
                  </Button>
                </div>
              </article>
            ))}
          </div>
          {pendingFeishuBindings.length === 0 ? (
            <ModalActions align="end">
              <Button disabled={isSaving} onClick={() => setFeishuBindingModalOpen(false)}>关闭</Button>
            </ModalActions>
          ) : null}
        </Modal>
        <Modal
          open={Boolean(closingTask)}
          title="关闭任务"
          onClose={() => { if (!isSaving) setClosingTask(null) }}
        >
          {closingTask ? <>
            <p className="inbox-task-reason">{caseDisplayReason(closingTask) || caseDisplayTitle(closingTask)}</p>
            <TaskAttachmentNames attachments={taskAttachments(closingTask)} />
            <p>关闭后整个任务移出收件箱，附件和已保存的用印内容继续保留。可在操作日志查看任务记录和附件，此操作不生成归档 PDF。</p>
            {closingTask.id === activeCaseId && layersDirty ? <p>当前未保存的用印内容会先保存，再关闭任务。</p> : null}
            <SelectField label="关闭原因" ariaLabel="关闭原因" emptyLabel="请选择关闭原因" options={CLOSE_TASK_REASON_OPTIONS} sortOptions={false} wrapOptionLabels value={closeReason} onChange={setCloseReason} disabled={isSaving} required />
            {closeTaskError ? <ErrorState title="任务未关闭" message={closeTaskError} /> : null}
            <ModalActions align="end">
              <Button disabled={isSaving} onClick={() => setClosingTask(null)}>取消</Button>
              <Button disabled={isSaving || !closeReason.trim()} variant="danger" onClick={() => void closeFeishuTask()}>关闭任务</Button>
            </ModalActions>
          </> : null}
        </Modal>
        <Modal
          open={Boolean(finalizedCase)}
          title="正式提交成功"
          titleIcon={<CheckCircle2 aria-hidden="true" size={18} />}
          onClose={() => setFinalizedCase(null)}
        >
          <p>
            {canDownloadArchivedPdfs
              ? canOpenView('archive')
                ? '归档 PDF 已生成。你可以现在下载，也可以稍后在“操作日志”中再次下载。'
                : '归档 PDF 已生成。你可以现在下载。'
              : '归档 PDF 已生成。当前账号没有下载权限。'}
          </p>
          <ModalActions align="end">
            <Button onClick={() => setFinalizedCase(null)}>{canDownloadArchivedPdfs ? '稍后下载' : '知道了'}</Button>
            {finalizedCase && canDownloadArchivedPdfs ? (
              <ButtonLink
                href={sealedPdfUrl(finalizedCase.id)}
                variant="primary"
                onClick={() => setFinalizedCase(null)}
              >
                下载 PDF
              </ButtonLink>
            ) : null}
          </ModalActions>
        </Modal>
        <Modal
          open={Boolean(finalizedBatchFiles)}
          title="批量归档完成"
          titleIcon={<CheckCircle2 aria-hidden="true" size={18} />}
          onClose={() => setFinalizedBatchFiles(null)}
        >
          <p>{canDownloadArchivedPdfs ? '已为每个附件分别生成归档 PDF，可逐个下载。' : '已分别生成归档 PDF；当前账号没有下载权限。'}</p>
          <div className="feishu-batch-output-list">
            {(finalizedBatchFiles ?? []).map((file) => (
              <div key={file.caseId}>
                <span>附件 {file.attachmentIndex}</span>
                <strong>{file.fileName}</strong>
                {canDownloadArchivedPdfs ? <ButtonLink aria-label={`下载 ${file.fileName}`} href={sealedPdfUrl(file.caseId)}>下载 PDF</ButtonLink> : <span className="muted">无下载权限</span>}
              </div>
            ))}
          </div>
          <ModalActions align="end"><Button onClick={() => setFinalizedBatchFiles(null)}>关闭</Button></ModalActions>
        </Modal>
        <Modal
          className="draft-leave-dialog"
          hideCloseButton
          open={Boolean(pendingLeaveIntent)}
          title="离开前保存草稿？"
          onClose={cancelDraftLeavePrompt}
        >
          <p className="muted">当前用印单尚未正式提交归档。</p>
          <div className="draft-leave-dialog__body">
            <span className="draft-leave-dialog__label">用印单</span>
            <strong>{caseDisplayTitle(activeCase)}</strong>
            {hasPendingCreatedCase ? (
              <p>服务器已创建可见草稿。离开会保留该草稿；本次未成功保存的文件或图层仍不会写入。</p>
            ) : (
              <p>保存会写入当前合同、OA 截图、印章、签名、日期和骑缝章图层；不保存会丢弃本次未保存内容。</p>
            )}
          </div>
          <ModalActions align="end" className="draft-leave-dialog__actions">
            <Button disabled={isSaving} onClick={cancelDraftLeavePrompt}>继续编辑</Button>
            <Button
              disabled={isSaving}
              variant={hasPendingCreatedCase ? 'secondary' : 'danger'}
              onClick={discardDraftAndLeave}
            >
              {hasPendingCreatedCase ? '保留已创建草稿并离开' : '不保存离开'}
            </Button>
            <Button disabled={isSaving} icon={<Save size={14} />} variant="primary" onClick={() => void saveDraftAndLeave()}>
              保存并离开
            </Button>
          </ModalActions>
        </Modal>
        </Page>
    </AppShell>
  )
}
