import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type DragEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
} from 'react'
import {
  Archive,
  CircleAlert,
  CircleX,
  CheckCircle2,
  Crop,
  FileSignature,
  FileText,
  FolderPlus,
  Inbox,
  Link2,
  LogOut,
  PanelLeft,
  Pencil,
  PenLine,
  Plus,
  RotateCw,
  Save,
  Stamp,
  Trash2,
  Upload,
} from 'lucide-react'
import { appSwitchOptionsFor } from '@trada/ui/appSwitch'
import { ChoiceSelectControl } from '@trada/ui/choiceSelect'
import { getAppReleaseVersion } from '@trada/shared/releaseVersions'
import { TRADA_DEPLOY_BASE_PATHS, TRADA_LOGIN_PATH } from '@trada/shared/runtimeTopology'
import { readAllowedSearchParam, replaceSearchParams } from '@trada/shared/navigationState'
import {
  AccessDeniedScreen as SharedAccessDeniedScreen,
  PassAuthRedirectScreen as SharedPassAuthRedirectScreen,
  SessionExpiredDialog,
} from '@trada/ui/authScreens'
import { Button, ButtonLink, IconButton, TextAction, TextActionLink } from '@trada/ui/controls'
import { CheckboxField, FileInput, SearchField, SelectField } from '@trada/ui/form'
import { HelpTip, Modal, ModalActions, Page, Panel, useConfirmDialog } from '@trada/ui/surfaces'
import { EmptyState, FullscreenState, LoadingState } from '@trada/ui/states'
import { TableEmptyState } from '@trada/ui/table'
import { ErrorState } from '@trada/ui/states'
import { AppShell, MobileMenuLogoutAction } from '@trada/ui/shell'
import { notifySessionRevoked, useIdleSessionGuard } from '@trada/ui/sessionGuard'
import { ToastMessage } from '@trada/ui/toast'

import {
  acknowledgeFeishuImportFailure,
  caseApprovalProofUrl,
  assetImageUrl,
  casePdfUrl,
  closeInboxCase,
  createCase,
  createAssetFolder,
  deleteCase,
  deleteAsset,
  deleteCaseFile,
  fetchBootstrap,
  fetchFeishuBindUrl,
  skipFeishuBinding,
  fetchFeishuAdminConfiguration,
  fetchFeishuApprovalOptions,
  fetchFeishuBatch,
  completeFeishuBatchItem,
  finalizeFeishuBatch,
  finalizeCase,
  previewContractPdf,
  refreshPassAuthSession,
  replaceAssetImage,
  restoreAssetImageCrop,
  revokePassAuthSession,
  sealedPdfUrl,
  saveLayers,
  saveFeishuConnectionMapping,
  saveFeishuConnection,
  saveFeishuConnectionDraft,
  saveFeishuIdentityLink,
  deleteFeishuIdentityLink,
  SESSION_EXPIRED_EVENT,
  transferInboxCase,
  updateCaseInfo,
  updateAssetFolder,
  updateAsset,
  updateAssetImageSettings,
  uploadAsset,
  uploadCaseFile,
  type BootstrapPayload,
  type FeishuAdminConfiguration,
} from './api/client'
import { PdfWorkspace, type PdfWorkspaceDropInput, type PdfWorkspaceDropTool } from './components/PdfWorkspace'
import { FeishuBatchAttachmentSelector } from './components/FeishuBatchAttachmentSelector'
import { dispatchToast } from './components/toastEvents'
import type { FeishuApprovalFieldMapping, FeishuApprovalOptionControl, FeishuBatchFinalizeFile, FeishuBatchWorkbench, FeishuImportFailure, SealAssetFolder, SealAssetVersion, SealCaseRecord, SealLayer } from '../shared/types'
import {
  createConsecutiveSealLayers,
  createDateLayer,
  createNormalStampLayer,
  layerWidthMillimeters,
  synchronizeConsecutiveSealLayers,
  type PageSizeMillimeters,
} from './layerGeometry'

type ViewKey = 'workbench' | 'drafts' | 'archive' | 'assets' | 'feishu'
type SealPermissionKey =
  | 'page.workbench'
  | 'page.drafts'
  | 'page.archive'
  | 'page.assets'
  | 'page.feishu.manage'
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

type CropCorner = 'bottom-left' | 'bottom-right' | 'top-left' | 'top-right'

interface CropSelection {
  bottom: number
  left: number
  right: number
  top: number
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
const FULL_IMAGE_CROP: CropSelection = { bottom: 100, left: 0, right: 100, top: 0 }
const MIN_CROP_SIZE_PERCENT = 5
const EMPTY_FEISHU_FIELDS: FeishuApprovalFieldMapping = {
  company: '', stampTypes: '', reason: '', attachments: '', title: '',
}

function clampCropCoordinate(value: number) {
  return Math.max(0, Math.min(100, Math.round(value * 100) / 100))
}

function resizeCropSelection(current: CropSelection, corner: CropCorner, x: number, y: number): CropSelection {
  const next = { ...current }
  const horizontal = clampCropCoordinate(x)
  const vertical = clampCropCoordinate(y)

  if (corner.endsWith('left')) next.left = Math.min(horizontal, current.right - MIN_CROP_SIZE_PERCENT)
  if (corner.endsWith('right')) next.right = Math.max(horizontal, current.left + MIN_CROP_SIZE_PERCENT)
  if (corner.startsWith('top')) next.top = Math.min(vertical, current.bottom - MIN_CROP_SIZE_PERCENT)
  if (corner.startsWith('bottom')) next.bottom = Math.max(vertical, current.top + MIN_CROP_SIZE_PERCENT)

  return next
}

interface FeishuCompanyRow {
  rowId: string
  optionId: string
  companyName: string
  folderId: string
}

interface FeishuStampRow {
  rowId: string
  companyOptionId: string
  optionId: string
  stampName: string
  assetId: string
}

interface FeishuConnectionForm {
  id: string
  expectedUpdatedAt: string
  name: string
  appId: string
  appSecret: string
  verificationToken: string
  tenantKey: string
  approvalCode: string
  oauthRedirectUrl: string
  enabled: boolean
}

const EMPTY_FEISHU_CONNECTION_FORM: FeishuConnectionForm = {
  id: '', expectedUpdatedAt: '', name: '', appId: '', appSecret: '', verificationToken: '', tenantKey: '',
  approvalCode: '', oauthRedirectUrl: '', enabled: true,
}

type FeishuDraftSaveStatus = 'idle' | 'pending' | 'saving' | 'saved' | 'restored' | 'error'

function feishuConnectionDraftSignature(form: FeishuConnectionForm) {
  return JSON.stringify({
    id: form.id.trim(),
    name: form.name.trim(),
    appId: form.appId.trim(),
    appSecret: form.appSecret,
    verificationToken: form.verificationToken,
    tenantKey: form.tenantKey.trim(),
    approvalCode: form.approvalCode.trim(),
    oauthRedirectUrl: form.oauthRedirectUrl.trim(),
    enabled: form.enabled,
  })
}

function hasFeishuConnectionDraftContent(form: FeishuConnectionForm) {
  return Object.entries(form).some(([key, value]) => key !== 'enabled' && key !== 'expectedUpdatedAt' && String(value).trim())
}

function mappingRowId() {
  return `mapping-${Date.now()}-${Math.random().toString(16).slice(2)}`
}

function feishuMappingSignature(fields: FeishuApprovalFieldMapping, companies: FeishuCompanyRow[], stamps: FeishuStampRow[]) {
  return JSON.stringify({
    fields: {
      company: fields.company?.trim() ?? '', stampTypes: fields.stampTypes?.trim() ?? '', reason: fields.reason?.trim() ?? '',
      attachments: fields.attachments?.trim() ?? '', title: fields.title?.trim() ?? '',
    },
    companies: companies.map(({ optionId, companyName, folderId }) => ({
      optionId: optionId.trim(), companyName: companyName.trim(), folderId,
    })).sort((left, right) => left.optionId.localeCompare(right.optionId)),
    stamps: stamps.map(({ companyOptionId, optionId, stampName, assetId }) => ({
      companyOptionId: companyOptionId.trim(), optionId: optionId.trim(), stampName: stampName.trim(), assetId,
    })).sort((left, right) => `${left.companyOptionId}:${left.optionId}`.localeCompare(`${right.companyOptionId}:${right.optionId}`)),
  })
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

function formatDraftSavedTime(value: string) {
  if (!value) return ''
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? '' : date.toLocaleTimeString('zh-CN', { hour12: false })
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
  if (status === 'closed') return '已关闭（仅文字）'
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
  admin: ['page.workbench', 'page.drafts', 'page.archive', 'page.assets', 'page.feishu.manage', 'case.create', 'case.update', 'case.finalize', 'case.download_pdf', 'asset.read', 'asset.stamp.manage', 'asset.folder.manage', 'asset.signature.manage'],
  operator: ['page.workbench', 'page.drafts', 'page.archive', 'page.assets', 'case.create', 'case.update', 'case.finalize', 'case.download_pdf', 'asset.read', 'asset.signature.manage'],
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

  const roleLabel = currentUser.roleLabel?.trim()
  if (roleLabel) return roleLabel

  if (hasSealPermission(currentUser, 'asset.stamp.manage') || hasSealPermission(currentUser, 'asset.folder.manage')) {
    return 'Seal 管理员 · 公共印章维护'
  }
  if (hasSealPermission(currentUser, 'case.create') || hasSealPermission(currentUser, 'case.finalize')) {
    return 'Seal 经办 · 用印流程'
  }
  return 'Seal 用户 · 归档查看'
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
  const cropPreviewRef = useRef<HTMLDivElement>(null)
  const activeCropDragRef = useRef<{ corner: CropCorner; pointerId: number } | null>(null)
  const [bootstrap, setBootstrap] = useState<BootstrapPayload | null>(null)
  const [feishuAdmin, setFeishuAdmin] = useState<FeishuAdminConfiguration | null>(null)
  const [feishuFields, setFeishuFields] = useState<FeishuApprovalFieldMapping>(EMPTY_FEISHU_FIELDS)
  const [feishuCompanyRows, setFeishuCompanyRows] = useState<FeishuCompanyRow[]>([])
  const [feishuStampRows, setFeishuStampRows] = useState<FeishuStampRow[]>([])
  const [feishuApprovalControls, setFeishuApprovalControls] = useState<FeishuApprovalOptionControl[]>([])
  const [feishuApprovalOptionsLoading, setFeishuApprovalOptionsLoading] = useState(false)
  const [selectedFeishuConnectionId, setSelectedFeishuConnectionId] = useState('')
  const [feishuIdentityForm, setFeishuIdentityForm] = useState({ connectionId: '', feishuUserId: '', feishuUserName: '', authUserId: '' })
  const [feishuConnectionForm, setFeishuConnectionForm] = useState<FeishuConnectionForm>(EMPTY_FEISHU_CONNECTION_FORM)
  const [creatingFeishuConnection, setCreatingFeishuConnection] = useState(false)
  const [feishuConfigModalOpen, setFeishuConfigModalOpen] = useState(false)
  const [feishuBindingModalOpen, setFeishuBindingModalOpen] = useState(false)
  const [finalizedCase, setFinalizedCase] = useState<SealCaseRecord | null>(null)
  const [finalizedBatchFiles, setFinalizedBatchFiles] = useState<FeishuBatchFinalizeFile[] | null>(null)
  const [feishuBatch, setFeishuBatch] = useState<FeishuBatchWorkbench | null>(null)
  const [feishuDraftSaveStatus, setFeishuDraftSaveStatus] = useState<FeishuDraftSaveStatus>('idle')
  const [feishuDraftSavedAt, setFeishuDraftSavedAt] = useState('')
  const [feishuDraftSecrets, setFeishuDraftSecrets] = useState({ appSecretConfigured: false, verificationTokenConfigured: false })
  const [activeView, setActiveView] = useState<ViewKey>(initialView)
  const [activeCaseId, setActiveCaseId] = useState('')
  const [assetDialog, setAssetDialog] = useState<'folder' | 'image' | 'stamp' | ''>('')
  const [assetKind, setAssetKind] = useState<SealAssetVersion['kind']>('stamp')
  const [caseForm, setCaseForm] = useState({ sealReason: '' })
  const [editingAssetFolderId, setEditingAssetFolderId] = useState('')
  const [editingAssetId, setEditingAssetId] = useState('')
  const [editingAssetName, setEditingAssetName] = useState('')
  const [editingImageAssetId, setEditingImageAssetId] = useState('')
  const [editingImageCrop, setEditingImageCrop] = useState<CropSelection>(FULL_IMAGE_CROP)
  const [editingImageDefaultRotation, setEditingImageDefaultRotation] = useState(0)
  const [editingFolderId, setEditingFolderId] = useState('')
  const [error, setError] = useState('')
  const [failureAcknowledgeError, setFailureAcknowledgeError] = useState('')
  const [acknowledgingImportFailureId, setAcknowledgingImportFailureId] = useState('')
  const [isLoading, setIsLoading] = useState(true)
  const [needsLogin, setNeedsLogin] = useState(false)
  const [isSaving, setIsSaving] = useState(false)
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
  const [selectedAssetId, setSelectedAssetId] = useState('')
  const [selectedLibraryAssetId, setSelectedLibraryAssetId] = useState('')
  const [selectedStampFolderId, setSelectedStampFolderId] = useState(ALL_STAMP_FOLDER_ID)
  const [selectedLayerId, setSelectedLayerId] = useState<string | null>(null)
  const [sidebarCollapsed, setSidebarCollapsed] = useState(false)
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false)
  const [loggingOut, setLoggingOut] = useState(false)
  const [logoutError, setLogoutError] = useState('')
  const localDraftFilesRef = useRef(localDraftFiles)
  const feishuConnectionFormRef = useRef(feishuConnectionForm)
  const lastSavedFeishuDraftSignatureRef = useRef('')
  const feishuDraftSaveInFlightRef = useRef<Promise<boolean> | null>(null)
  const feishuConnectionValidationInFlightRef = useRef(false)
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
    return visible.filter((record) => {
      if (!record.feishuBatchId) return true
      if (representedBatchIds.has(record.feishuBatchId)) return false
      representedBatchIds.add(record.feishuBatchId)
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
  const selectedFeishuConnection = feishuAdmin?.connections.find((item) => item.id === selectedFeishuConnectionId)
  const feishuCompanyControl = feishuApprovalControls.find((control) => control.id === feishuFields.company)
  const feishuCompanyOptions = feishuCompanyControl?.options ?? []
  const feishuStampControl = feishuApprovalControls.find((control) => control.id === feishuFields.stampTypes)
  const feishuStampOptions = feishuStampControl?.options ?? []
  const feishuConnectionDirty = useMemo(() => {
    if (creatingFeishuConnection) {
      return hasFeishuConnectionDraftContent(feishuConnectionForm)
    }
    if (!selectedFeishuConnection) return false
    return Boolean(
      feishuConnectionForm.appSecret.trim() ||
      feishuConnectionForm.verificationToken.trim() ||
      feishuConnectionForm.name.trim() !== selectedFeishuConnection.name ||
      feishuConnectionForm.appId.trim() !== selectedFeishuConnection.appId ||
      feishuConnectionForm.tenantKey.trim() !== selectedFeishuConnection.tenantKey ||
      feishuConnectionForm.approvalCode.trim() !== selectedFeishuConnection.approvalCode ||
      feishuConnectionForm.oauthRedirectUrl.trim() !== selectedFeishuConnection.oauthRedirectUrl ||
      feishuConnectionForm.enabled !== selectedFeishuConnection.enabled
    )
  }, [creatingFeishuConnection, feishuConnectionForm, selectedFeishuConnection])
  const feishuMappingDirty = useMemo(() => {
    if (!selectedFeishuConnection) return false
    const persistedCompanies = Object.entries(selectedFeishuConnection.companyOptions).map(([optionId, mapping]) => ({
      rowId: optionId, optionId, companyName: mapping.companyName, folderId: mapping.folderId,
    }))
    const persistedStamps = Object.entries(selectedFeishuConnection.stampMappings).flatMap(([companyOptionId, mappings]) =>
      Object.entries(mappings).map(([optionId, mapping]) => ({
        rowId: `${companyOptionId}:${optionId}`, companyOptionId, optionId,
        stampName: mapping.stampName ?? '', assetId: mapping.assetId,
      })),
    )
    return feishuMappingSignature(feishuFields, feishuCompanyRows, feishuStampRows) !==
      feishuMappingSignature(selectedFeishuConnection.fields, persistedCompanies, persistedStamps)
  }, [feishuCompanyRows, feishuFields, feishuStampRows, selectedFeishuConnection])
  const activeCase = cases.find((record) => record.id === activeCaseId) ?? null
  const activeFeishuBatch = activeCase?.source === 'feishu' && activeCase.feishuBatchId && feishuBatch?.batchId === activeCase.feishuBatchId
    ? feishuBatch
    : null
  const enabledAssets = useMemo(() => {
    const enabled = assets.filter((asset) => asset.enabled)
    if (activeCase?.source !== 'feishu') return enabled
    const allowed = new Set(activeCase.allowedStampAssetIds ?? [])
    return enabled.filter((asset) =>
      asset.kind === 'stamp' &&
      allowed.has(asset.assetId) &&
      asset.folderId === activeCase.companyFolderId,
    )
  }, [activeCase, assets])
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
  const editingImageAsset = libraryAssets.find((asset) => asset.id === editingImageAssetId) ?? null
  const pdfUrl = localDraftFiles.sourcePreviewUrl || (activeCase?.sourceFileName && !localDraftFiles.sourceRemoved ? casePdfUrl(activeCase.id, activeCase.updatedAt) : '')
  const documentPageCount = Math.max(1, pageSizes.length || (localDraftFiles.sourcePreviewUrl ? 1 : activeCase?.pageCount) || 1)
  const approvalProofUrl =
    localDraftFiles.approvalProofPreviewUrl ||
    (activeCase?.approvalProofFileName && !localDraftFiles.approvalProofRemoved ? caseApprovalProofUrl(activeCase.id, activeCase.updatedAt) : '')
  const recordMatchesQuery = useCallback((record: SealCaseRecord) => {
    const usedAssets = caseAssetUsage(record).map((asset) => asset.label).join(' ')
    const value = `${caseDisplayTitle(record)} ${caseDisplayReason(record)} ${record.operatorDisplayName} ${record.sourceFileName} ${usedAssets}`.toLowerCase()
    return value.includes(query.trim().toLowerCase())
  }, [query])
  const filteredDraftCases = inboxCases.filter(recordMatchesQuery)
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
  const canCreateCases = bootstrap
    ? bootstrap.manualCaseCreationEnabled !== false && hasSealPermission(bootstrap.currentUser, 'page.workbench') && hasSealPermission(bootstrap.currentUser, 'case.create')
    : false
  const canFinalizeCases = bootstrap
    ? hasSealPermission(bootstrap.currentUser, 'page.workbench') && hasSealPermission(bootstrap.currentUser, 'case.finalize')
    : false
  const canDeleteCases = bootstrap
    ? hasSealPermission(bootstrap.currentUser, 'case.delete_draft')
    : false
  const canTransferCases = bootstrap
    ? hasSealPermission(bootstrap.currentUser, 'case.update')
    : false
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
      const message = loadError instanceof Error ? loadError.message : 'Seal 加载失败'
      const loginRequired = requiresPassAuthLogin(message)
      setBootstrap(null)
      setNeedsLogin(loginRequired)
      setError(loginRequired ? '' : message)
    } finally {
      setIsLoading(false)
    }
  }, [])

  useEffect(() => {
    void loadBootstrap()
  }, [loadBootstrap])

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

  const loadFeishuAdmin = useCallback(async () => {
    setIsSaving(true)
    setError('')
    try {
      const configuration = await fetchFeishuAdminConfiguration()
      setFeishuAdmin(configuration)
      setSelectedFeishuConnectionId((current) => current || configuration.connections[0]?.id || '')
      setFeishuIdentityForm((current) => ({
        ...current,
        connectionId: current.connectionId || configuration.connections[0]?.id || '',
        authUserId: current.authUserId || configuration.profiles.find((profile) => profile.feishuCaseEligible)?.authUserId || '',
      }))
    } catch (loadError) {
      setError(loadError instanceof Error ? loadError.message : '飞书集成配置加载失败')
    } finally {
      setIsSaving(false)
    }
  }, [])

  useEffect(() => {
    if (activeView !== 'feishu' || feishuAdmin) return
    void loadFeishuAdmin()
  }, [activeView, feishuAdmin, loadFeishuAdmin])

  const loadFeishuApprovalOptions = useCallback(async (connectionId: string) => {
    if (!connectionId) {
      setFeishuApprovalControls([])
      return
    }
    setFeishuApprovalOptionsLoading(true)
    setError('')
    try {
      const response = await fetchFeishuApprovalOptions(connectionId)
      setFeishuApprovalControls(Array.isArray(response.controls) ? response.controls : [])
    } catch (loadError) {
      setFeishuApprovalControls([])
      setError(loadError instanceof Error ? loadError.message : '获取飞书审批选项失败')
    } finally {
      setFeishuApprovalOptionsLoading(false)
    }
  }, [])

  useEffect(() => {
    if (!feishuConfigModalOpen || !selectedFeishuConnectionId) return
    void loadFeishuApprovalOptions(selectedFeishuConnectionId)
  }, [feishuConfigModalOpen, loadFeishuApprovalOptions, selectedFeishuConnectionId])

  const resetFeishuEditor = useCallback((connection?: FeishuAdminConfiguration['connections'][number]) => {
    if (!connection) {
      setFeishuConnectionForm({ ...EMPTY_FEISHU_CONNECTION_FORM })
      setFeishuFields({ ...EMPTY_FEISHU_FIELDS })
      setFeishuCompanyRows([])
      setFeishuStampRows([])
      return
    }
    setCreatingFeishuConnection(false)
    setFeishuConnectionForm({
      id: connection.id,
      expectedUpdatedAt: connection.connectionUpdatedAt,
      name: connection.name,
      appId: connection.appId,
      appSecret: '',
      verificationToken: '',
      tenantKey: connection.tenantKey,
      approvalCode: connection.approvalCode,
      oauthRedirectUrl: connection.oauthRedirectUrl,
      enabled: connection.enabled,
    })
    setFeishuFields({ ...EMPTY_FEISHU_FIELDS, ...connection.fields })
    setFeishuCompanyRows(Object.entries(connection.companyOptions).map(([optionId, mapping]) => ({
      rowId: mappingRowId(), optionId, companyName: mapping.companyName, folderId: mapping.folderId,
    })))
    setFeishuStampRows(Object.entries(connection.stampMappings).flatMap(([companyOptionId, mappings]) =>
      Object.entries(mappings).map(([optionId, mapping]) => ({
        rowId: mappingRowId(), companyOptionId, optionId, stampName: mapping.stampName ?? '', assetId: mapping.assetId,
      })),
    ))
  }, [])

  const persistFeishuConnectionDraft = useCallback(async (form: FeishuConnectionForm) => {
    if (!hasFeishuConnectionDraftContent(form)) return true
    const signature = feishuConnectionDraftSignature(form)
    if (signature === lastSavedFeishuDraftSignatureRef.current) return true
    if (feishuDraftSaveInFlightRef.current) {
      const saved = await feishuDraftSaveInFlightRef.current
      if (!saved) return false
      if (signature === lastSavedFeishuDraftSignatureRef.current) return true
    }
    setFeishuDraftSaveStatus('saving')
    setError('')
    const request = saveFeishuConnectionDraft(form).then(({ draft }) => {
      lastSavedFeishuDraftSignatureRef.current = signature
      setFeishuDraftSavedAt(draft.updatedAt)
      setFeishuDraftSecrets({
        appSecretConfigured: draft.appSecretConfigured,
        verificationTokenConfigured: draft.verificationTokenConfigured,
      })
      setFeishuAdmin((current) => current ? { ...current, connectionDraft: draft } : current)
      setFeishuDraftSaveStatus('saved')
      return true
    }).catch((saveError) => {
      setFeishuDraftSaveStatus('error')
      setError(saveError instanceof Error ? saveError.message : '飞书连接草稿保存失败')
      return false
    }).finally(() => {
      feishuDraftSaveInFlightRef.current = null
    })
    feishuDraftSaveInFlightRef.current = request
    return request
  }, [])

  useEffect(() => {
    const connection = feishuAdmin?.connections.find((item) => item.id === selectedFeishuConnectionId)
    if (!connection) return
    resetFeishuEditor(connection)
  }, [feishuAdmin, resetFeishuEditor, selectedFeishuConnectionId])

  useEffect(() => {
    if (!bootstrap) return
    if (!manualCaseCreationEnabled && activeView === 'workbench' && activeCase) return
    if (visibleNavItems.some((item) => item.view === activeView && canOpenView(item.view))) return

    setActiveView(visibleNavItems.find((item) => canOpenView(item.view))?.view ?? 'drafts')
  }, [activeCase, activeView, bootstrap, canOpenView, manualCaseCreationEnabled, visibleNavItems])

  useEffect(() => {
    writeViewToUrl(activeView)
  }, [activeView])

  useEffect(() => {
    localDraftFilesRef.current = localDraftFiles
  }, [localDraftFiles])

  useEffect(() => {
    feishuConnectionFormRef.current = feishuConnectionForm
    if (!creatingFeishuConnection || !hasFeishuConnectionDraftContent(feishuConnectionForm)) return
    if (feishuConnectionDraftSignature(feishuConnectionForm) !== lastSavedFeishuDraftSignatureRef.current) {
      setFeishuDraftSaveStatus('pending')
    }
  }, [creatingFeishuConnection, feishuConnectionForm])

  useEffect(() => {
    if (!creatingFeishuConnection || !feishuConfigModalOpen) return
    const intervalId = window.setInterval(() => {
      const form = feishuConnectionFormRef.current
      const signature = feishuConnectionDraftSignature(form)
      if (feishuConnectionValidationInFlightRef.current || !hasFeishuConnectionDraftContent(form) || signature === lastSavedFeishuDraftSignatureRef.current) return
      void persistFeishuConnectionDraft(form)
    }, 10_000)
    return () => window.clearInterval(intervalId)
  }, [creatingFeishuConnection, feishuConfigModalOpen, persistFeishuConnectionDraft])

  useEffect(() => () => revokeLocalDraftFileUrls(localDraftFilesRef.current), [])

  useEffect(() => {
    if (activeCaseId && pendingCreatedCaseRef.current?.id === activeCaseId) return
    setLayers(activeCase?.layers ?? [])
    setLayersDirty(false)
    setSelectedLayerId(null)
  }, [activeCaseId, activeCase?.layers])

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
      if (!cancelled) setError(loadError instanceof Error ? loadError.message : '飞书附件批次加载失败')
    })
    return () => { cancelled = true }
  }, [activeCase?.feishuBatchId, activeCase?.id, activeCase?.source])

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

  async function acknowledgeImportFailure(failureId: string) {
    if (!failureId || acknowledgingImportFailureId) return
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
        acknowledgeError instanceof Error ? acknowledgeError.message : '确认通知失败，请稍后重试',
      )
    } finally {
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
      const detail = logoutFailure instanceof Error ? logoutFailure.message : ''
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
    setFeishuConfigModalOpen(false)
    if (activeView === 'workbench' && intent.view !== 'workbench') writeCaseIdToUrl('')
    setActiveView(intent.view)
  }

  function requestLeave(intent: LeaveIntent) {
    if (intent.type === 'view' && intent.view === activeView) return
    if (intent.type === 'view' && !canOpenView(intent.view)) return
    if (activeView === 'feishu' && creatingFeishuConnection) {
      void saveCurrentFeishuConnectionDraftIfNeeded().then((saved) => {
        if (saved) applyLeaveIntent(intent)
      })
      return
    }
    if (activeView === 'feishu' && (feishuConnectionDirty || feishuMappingDirty)) {
      void confirm({
        title: '放弃未保存的飞书配置',
        message: '当前连接信息或流程映射尚未保存。离开后，这些修改不会生效。',
        confirmLabel: '放弃修改并离开',
      }).then((confirmed) => {
        if (!confirmed) return
        resetFeishuEditor(selectedFeishuConnection)
        applyLeaveIntent(intent)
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

    const response = await saveLayers(targetCase.id, layers)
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
      setError(saveError instanceof Error ? saveError.message : '草稿保存失败')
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
      setPageSizes([])
    } catch (uploadError) {
      setError(uploadError instanceof Error ? uploadError.message : '合同预览生成失败')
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
      setError(deleteError instanceof Error ? deleteError.message : `${itemLabel}删除失败`)
    } finally {
      setIsSaving(false)
    }
  }

  async function closeFeishuTask(record: SealCaseRecord) {
    if (isMultiAttachmentFeishuBatch(record)) {
      setError('多附件飞书批次不能单独关闭，请完成或转交整个附件批次。')
      return
    }
    const confirmed = await confirm({
      title: '关闭待办并仅保留文字',
      message: `确认关闭待办「${caseDisplayTitle(record)}」？`,
      impact: [
        '该待办会从收件箱移除，原附件、PDF 预览和已放置的用印图层都会被删除。',
        '标题、用印事由、公司主体、审批编号和负责人会作为文字记录保留在操作日志中。',
      ],
      confirmLabel: '关闭待办',
    })
    if (!confirmed) return
    setIsSaving(true)
    setError('')
    try {
      const response = await closeInboxCase(record.id)
      setBootstrap((current) => current ? {
        ...current,
        cases: current.cases.map((item) => item.id === response.case.id ? response.case : item),
      } : current)
      dispatchToast('待办已关闭，仅保留审批文字记录。', 'success')
    } catch (closeError) {
      setError(closeError instanceof Error ? closeError.message : '待办关闭失败')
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
          const detail = refreshError instanceof Error ? refreshError.message : '收件箱刷新失败'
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
      setError(transferError instanceof Error ? transferError.message : '待办转交失败')
    } finally {
      setDraggedInboxCaseId('')
      setIsSaving(false)
    }
  }

  function transferControls(record: SealCaseRecord) {
    if (!canTransferCases) return null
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
      setError(finalizeError instanceof Error ? finalizeError.message : '归档失败')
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
      const detail = refreshError instanceof Error ? refreshError.message : '批次状态刷新失败'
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
      setError(saveError instanceof Error ? saveError.message : '保存当前附件失败')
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
      setError(switchError instanceof Error ? switchError.message : '附件切换前保存失败')
    } finally {
      setIsSaving(false)
    }
  }

  async function completeCurrentFeishuAttachment() {
    if (!activeCase?.feishuBatchId || !activeFeishuBatch || !canFinalizeCases) return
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
      setError(completeError instanceof Error ? completeError.message : '完成当前附件失败')
    } finally {
      setIsSaving(false)
    }
  }

  async function finalizeCurrentFeishuBatch() {
    if (!activeCase?.feishuBatchId || !activeFeishuBatch || layersDirty || !activeFeishuBatch.allCompleted || !activeFeishuBatch.canFinalize || !canFinalizeCases) return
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
      setError(finalizeError instanceof Error ? finalizeError.message : '批量归档失败')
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
      setError(bindError instanceof Error ? bindError.message : '飞书账号绑定失败')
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
      setError(skipError instanceof Error ? skipError.message : '保存飞书绑定选择失败')
    } finally {
      setIsSaving(false)
    }
  }

  async function saveCurrentFeishuMapping() {
    if (!selectedFeishuConnectionId) return
    const companyOptionIds = feishuCompanyRows.map((row) => row.optionId.trim())
    const stampKeys = feishuStampRows.map((row) => `${row.companyOptionId.trim()}::${row.optionId.trim()}`)
    if (new Set(companyOptionIds).size !== companyOptionIds.length || new Set(stampKeys).size !== stampKeys.length) {
      setError('飞书公司选项 ID 或公司内印章选项 ID 不能重复')
      return
    }
    const companyOptions = Object.fromEntries(feishuCompanyRows.map((row) => [row.optionId.trim(), {
      companyName: feishuCompanyOptions.find((option) => option.id === row.optionId.trim())?.label ?? row.companyName.trim(),
      folderId: row.folderId,
    }]))
    const stampMappings: Record<string, Record<string, { assetId: string; stampName?: string }>> = {}
    for (const row of feishuStampRows) {
      const companyOptionId = row.companyOptionId.trim()
      stampMappings[companyOptionId] ??= {}
      stampMappings[companyOptionId][row.optionId.trim()] = { assetId: row.assetId, stampName: row.stampName.trim() || undefined }
    }
    setIsSaving(true)
    setError('')
    try {
      const response = await saveFeishuConnectionMapping(selectedFeishuConnectionId, {
        expectedUpdatedAt: selectedFeishuConnection?.updatedAt ?? '', fields: feishuFields, companyOptions, stampMappings,
      })
      setFeishuAdmin((current) => current ? {
        ...current,
        connections: current.connections.map((connection) => connection.id === response.connection.id ? response.connection : connection),
      } : current)
      dispatchToast('飞书审批字段及印章映射已保存。', 'success')
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : '飞书流程映射保存失败')
    } finally {
      setIsSaving(false)
    }
  }

  async function startNewFeishuConnection() {
    if (feishuMappingDirty) {
      const confirmed = await confirm({
        title: '新增飞书连接',
        message: '当前流程映射尚未保存。继续后，这些修改不会保留。',
        confirmLabel: '放弃修改并新增',
      })
      if (!confirmed) return
    }
    setError('')
    const draft = feishuAdmin?.connectionDraft
    const draftForm: FeishuConnectionForm = draft ? {
      id: draft.id,
      expectedUpdatedAt: '',
      name: draft.name,
      appId: draft.appId,
      appSecret: '',
      verificationToken: '',
      tenantKey: draft.tenantKey,
      approvalCode: draft.approvalCode,
      oauthRedirectUrl: draft.oauthRedirectUrl,
      enabled: draft.enabled,
    } : { ...EMPTY_FEISHU_CONNECTION_FORM }
    setCreatingFeishuConnection(true)
    setSelectedFeishuConnectionId('')
    setFeishuConnectionForm(draftForm)
    feishuConnectionFormRef.current = draftForm
    lastSavedFeishuDraftSignatureRef.current = draft ? feishuConnectionDraftSignature(draftForm) : ''
    setFeishuDraftSecrets({
      appSecretConfigured: draft?.appSecretConfigured ?? false,
      verificationTokenConfigured: draft?.verificationTokenConfigured ?? false,
    })
    setFeishuDraftSavedAt(draft?.updatedAt ?? '')
    setFeishuDraftSaveStatus(draft ? 'restored' : 'idle')
    setFeishuFields({ ...EMPTY_FEISHU_FIELDS })
    setFeishuCompanyRows([])
    setFeishuStampRows([])
    setFeishuApprovalControls([])
    setFeishuIdentityForm((current) => ({ ...current, connectionId: '', feishuUserId: '', feishuUserName: '' }))
    setFeishuConfigModalOpen(true)
  }

  async function saveCurrentFeishuConnection() {
    const connectionId = feishuConnectionForm.id.trim()
    if (!connectionId) {
      setError('请先填写连接 ID')
      return
    }
    if (feishuDraftSaveInFlightRef.current && !await feishuDraftSaveInFlightRef.current) return
    feishuConnectionValidationInFlightRef.current = true
    setIsSaving(true)
    setError('')
    try {
      const response = await saveFeishuConnection(connectionId, feishuConnectionForm)
      setFeishuAdmin((current) => current ? {
        ...current,
        connectionDraft: null,
        connections: [...current.connections.filter((connection) => connection.id !== response.connection.id), response.connection]
          .sort((left, right) => left.name.localeCompare(right.name, 'zh-Hans-CN')),
      } : current)
      setSelectedFeishuConnectionId(response.connection.id)
      setFeishuIdentityForm((current) => ({ ...current, connectionId: response.connection.id }))
      setCreatingFeishuConnection(false)
      lastSavedFeishuDraftSignatureRef.current = ''
      setFeishuDraftSaveStatus('idle')
      setFeishuConnectionForm((current) => ({
        ...current,
        expectedUpdatedAt: response.connection.connectionUpdatedAt,
        appSecret: '',
        verificationToken: '',
      }))
      if (response.connection.id === selectedFeishuConnectionId) {
        await loadFeishuApprovalOptions(response.connection.id)
      }
      await loadBootstrap()
      dispatchToast('飞书连接已验证并保存。', 'success')
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : '飞书连接验证或保存失败')
    } finally {
      feishuConnectionValidationInFlightRef.current = false
      setIsSaving(false)
    }
  }

  async function selectFeishuConnection(connectionId: string) {
    if (connectionId === selectedFeishuConnectionId) return true
    if (feishuMappingDirty) {
      const confirmed = await confirm({
        title: '切换飞书连接',
        message: '当前连接的流程映射尚未保存。切换后，这些修改不会保留。',
        confirmLabel: '放弃修改并切换',
      })
      if (!confirmed) return false
    }
    setSelectedFeishuConnectionId(connectionId)
    setFeishuIdentityForm((current) => ({ ...current, connectionId }))
    return true
  }

  async function openFeishuConnectionConfig(connectionId: string) {
    if (!await selectFeishuConnection(connectionId)) return
    setError('')
    setCreatingFeishuConnection(false)
    setFeishuConfigModalOpen(true)
  }

  async function closeFeishuConnectionConfig() {
    if (creatingFeishuConnection) {
      if (!await saveCurrentFeishuConnectionDraftIfNeeded()) return
      setFeishuConfigModalOpen(false)
      return
    }
    if (feishuConnectionDirty || feishuMappingDirty) {
      const confirmed = await confirm({
        title: '关闭飞书配置',
        message: '当前连接信息或流程映射尚未保存。关闭后，这些修改不会保留。',
        confirmLabel: '放弃修改并关闭',
      })
      if (!confirmed) return
      resetFeishuEditor(selectedFeishuConnection)
    }
    setFeishuConfigModalOpen(false)
  }

  async function saveCurrentFeishuConnectionDraftIfNeeded() {
    return persistFeishuConnectionDraft(feishuConnectionFormRef.current)
  }

  async function saveCurrentFeishuIdentity() {
    setIsSaving(true)
    setError('')
    try {
      const response = await saveFeishuIdentityLink(feishuIdentityForm)
      setFeishuAdmin((current) => current ? {
        ...current,
        identityLinks: [...current.identityLinks.filter((link) => link.id !== response.link.id && !(
          link.connectionId === response.link.connectionId && (link.feishuUserId === response.link.feishuUserId || link.authUserId === response.link.authUserId)
        )), response.link],
      } : current)
      setFeishuIdentityForm((current) => ({ ...current, feishuUserId: '', feishuUserName: '' }))
      dispatchToast('飞书用户匹配已保存。', 'success')
    } catch (saveError) {
      setError(saveError instanceof Error ? saveError.message : '飞书用户匹配保存失败')
    } finally {
      setIsSaving(false)
    }
  }

  async function removeFeishuIdentity(id: string) {
    const confirmed = await confirm({
      title: '解除飞书用户匹配',
      message: '解除后，新通过的飞书审批将无法推送给该 Trada 用户，直到重新匹配。',
      confirmLabel: '解除匹配',
    })
    if (!confirmed) return
    setIsSaving(true)
    setError('')
    try {
      await deleteFeishuIdentityLink(id)
      setFeishuAdmin((current) => current ? { ...current, identityLinks: current.identityLinks.filter((link) => link.id !== id) } : current)
    } catch (deleteError) {
      setError(deleteError instanceof Error ? deleteError.message : '飞书用户匹配解除失败')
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
    activeCropDragRef.current = null
    setEditingImageCrop(FULL_IMAGE_CROP)
    setEditingImageDefaultRotation(0)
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
      setError(folderError instanceof Error ? folderError.message : fallbackMessage)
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
      setError(assetError instanceof Error ? assetError.message : '印章新增失败')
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
      setError(assetError instanceof Error ? assetError.message : '素材编辑失败')
    } finally {
      setIsSaving(false)
    }
  }

  function openAssetImageSettings(asset: SealAssetVersion) {
    setError('')
    setEditingImageAssetId(asset.id)
    activeCropDragRef.current = null
    setEditingImageCrop(FULL_IMAGE_CROP)
    setEditingImageDefaultRotation(asset.defaultRotation)
    setAssetDialog('image')
  }

  function updateCropFromPointer(event: ReactPointerEvent<HTMLDivElement>) {
    const activeDrag = activeCropDragRef.current
    const preview = cropPreviewRef.current
    if (!activeDrag || activeDrag.pointerId !== event.pointerId || !preview) return
    const bounds = preview.getBoundingClientRect()
    if (bounds.width <= 0 || bounds.height <= 0) return
    const x = ((event.clientX - bounds.left) / bounds.width) * 100
    const y = ((event.clientY - bounds.top) / bounds.height) * 100
    setEditingImageCrop((current) => resizeCropSelection(current, activeDrag.corner, x, y))
  }

  function startCropCornerDrag(event: ReactPointerEvent<HTMLButtonElement>, corner: CropCorner) {
    event.preventDefault()
    activeCropDragRef.current = { corner, pointerId: event.pointerId }
    event.currentTarget.setPointerCapture?.(event.pointerId)
  }

  function stopCropCornerDrag(event: ReactPointerEvent<HTMLElement>) {
    if (activeCropDragRef.current?.pointerId !== event.pointerId) return
    activeCropDragRef.current = null
    const target = event.target
    if (target instanceof Element && 'releasePointerCapture' in target) {
      const pointerTarget = target as Element & { hasPointerCapture?: (pointerId: number) => boolean; releasePointerCapture: (pointerId: number) => void }
      if (pointerTarget.hasPointerCapture?.(event.pointerId)) pointerTarget.releasePointerCapture(event.pointerId)
    }
  }

  function nudgeCropCorner(event: ReactKeyboardEvent<HTMLButtonElement>, corner: CropCorner) {
    const delta = event.shiftKey ? 5 : 1
    const isArrow = ['ArrowDown', 'ArrowLeft', 'ArrowRight', 'ArrowUp'].includes(event.key)
    if (!isArrow) return
    event.preventDefault()
    setEditingImageCrop((current) => resizeCropSelection(
      current,
      corner,
      (corner.endsWith('left') ? current.left : current.right) + (event.key === 'ArrowLeft' ? -delta : event.key === 'ArrowRight' ? delta : 0),
      (corner.startsWith('top') ? current.top : current.bottom) + (event.key === 'ArrowUp' ? -delta : event.key === 'ArrowDown' ? delta : 0),
    ))
  }

  async function saveAssetImageSettings() {
    if (!editingImageAsset) return
    setIsSaving(true)
    setError('')
    try {
      const { bottom, left, right, top } = editingImageCrop
      const hasCrop = left > 0 || right < 100 || top > 0 || bottom < 100
      const response = await updateAssetImageSettings(editingImageAsset.id, {
        crop: hasCrop
          ? {
              xRatio: left / 100,
              yRatio: top / 100,
              widthRatio: (right - left) / 100,
              heightRatio: (bottom - top) / 100,
            }
          : undefined,
        defaultRotation: editingImageDefaultRotation,
      })
      if (response.asset.id === editingImageAsset.id) {
        replaceAsset(response.asset)
      } else {
        replaceAssetVersion(editingImageAsset.id, response.asset)
        if (selectedAssetId === editingImageAsset.id) setSelectedAssetId(response.asset.id)
      }
      setSelectedLibraryAssetId(response.asset.id)
      closeAssetDialog()
    } catch (assetError) {
      setError(assetError instanceof Error ? assetError.message : '印章图片设置保存失败')
    } finally {
      setIsSaving(false)
    }
  }

  async function restoreAssetCrop() {
    if (!editingImageAsset) return
    setIsSaving(true)
    setError('')
    try {
      const response = await restoreAssetImageCrop(editingImageAsset.id)
      replaceAssetVersion(editingImageAsset.id, response.asset)
      if (selectedAssetId === editingImageAsset.id) setSelectedAssetId(response.asset.id)
      setSelectedLibraryAssetId(response.asset.id)
      closeAssetDialog()
    } catch (assetError) {
      setError(assetError instanceof Error ? assetError.message : '裁切前图片恢复失败')
    } finally {
      setIsSaving(false)
    }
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
      setError(assetError instanceof Error ? assetError.message : '印章删除失败')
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
    if (!asset) return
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
    if (!stampAsset || !pdfUrl) return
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
    const pageIndex = Math.max(0, documentPageCount - 1)
    const layer = createDateLayer({ pageIndex, text: todayText() })
    setLayers((current) => [...current, layer])
    setLayersDirty(true)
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
            </button>
            )
          })}
        </nav>
      }
      footer={
        <>
          <div title={bootstrap.currentUser.username}>
            <strong>{bootstrap.currentUser.displayName || bootstrap.currentUser.username}</strong>
            <span>{permissionSummary(bootstrap.currentUser)}</span>
          </div>
          {feishuBindings.length > 0 ? (
            <IconButton disabled={loggingOut} label="飞书账号" icon={<Link2 size={15} />} light={false} onClick={() => setFeishuBindingModalOpen(true)} />
          ) : null}
          <IconButton disabled={loggingOut} label="退出到登录页" icon={<LogOut size={15} />} light={false} onClick={logoutToLogin} />
        </>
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
            <Button disabled={isSaving} icon={<Plus size={15} />} variant="primary" onClick={() => void startNewFeishuConnection()}>新建连接</Button>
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
                  disabled={activeView !== 'workbench' || !hasDraftWorkbenchContent || isSaving}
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
                onActivePageChange={setActivePreviewPageIndex}
                onPageSizesChange={setPageSizes}
                onSelectLayer={setSelectedLayerId}
              />
            </section>

            <aside aria-label="操作细节" className="workspace-side-panel panel">
              {activeCase?.source === 'feishu' ? (
                <section className="side-panel-section">
                  <div className="panel-heading"><h2>飞书审批信息</h2><HelpTip content="申请信息和附件来自已通过的飞书审批，仅供核对。" label="飞书审批信息说明" /></div>
                  <dl className="feishu-approval-summary">
                    <div><dt>用印标题</dt><dd>{activeCase.title || '-'}</dd></div>
                    <div><dt>用印事由</dt><dd>{activeCase.sealReason || '-'}</dd></div>
                    <div><dt>公司主体</dt><dd>{activeCase.companyName || '-'}</dd></div>
                    <div><dt>审批附件</dt><dd>{activeCase.sourceFileName || '-'}</dd></div>
                    <div><dt>审批编号</dt><dd>{activeCase.feishuInstanceCode || '-'}</dd></div>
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
                    {enabledAssets.length > 0 ? enabledAssets.map((asset) => (
                      <div className="approved-stamp-tool" key={asset.id}>
                        <strong>{asset.name}</strong>
                        <div className="button-grid">
                          <Button
                            aria-label={`添加普通章 ${asset.name}`}
                            disabled={!pdfUrl}
                            icon={<Stamp size={14} />}
                            onClick={() => addNormalLayer(asset)}
                          >
                            普通盖章
                          </Button>
                          <Button
                            aria-label={`添加骑缝章 ${asset.name}`}
                            disabled={!pdfUrl}
                            icon={<PanelLeft size={14} />}
                            onClick={() => addConsecutiveLayerGroup(asset)}
                          >
                            骑缝章
                          </Button>
                        </div>
                      </div>
                    )) : <p className="muted">审批指定的印章当前不可用，请联系管理员检查印章映射。</p>}
                  </div>
                ) : (
                <div className="tool-section">
                  <SelectField ariaLabel="素材类型" label="素材类型" options={[{ value: 'stamp', label: '印章' }, { value: 'signature', label: '签名' }]} sortOptions={false} value={assetKind} onChange={(value) => setAssetKind(value as SealAssetVersion['kind'])} />
                  <SelectField ariaLabel="选择素材" label="选择素材" options={enabledAssets.filter((asset) => asset.kind === assetKind).map((asset) => ({ value: asset.id, label: asset.name }))} sortOptions={false} value={selectedAssetId} onChange={selectAssetForTool} />
                  <div className="button-grid">
                    <Button
                      draggable
                      disabled={!selectPreferredAsset(enabledAssets, 'stamp')}
                      icon={<Stamp size={14} />}
                      title="拖到 PDF 或点击放置"
                      onClick={() => addNormalLayer()}
                      onDragStart={(event) => dragTool('normal-stamp', event)}
                    >
                      普通盖章
                    </Button>
                    <Button disabled={!selectPreferredAsset(enabledAssets, 'stamp')} icon={<PanelLeft size={14} />} onClick={() => addConsecutiveLayerGroup()}>
                      骑缝章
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
                )}
              </section>
            </aside>
            {activeCase?.source === 'feishu' && activeFeishuBatch ? (
              <section className="feishu-batch-footer" aria-label="飞书附件批量操作">
                <div>
                  <strong>已完成 {activeFeishuBatch.completedCount} / {activeFeishuBatch.totalCount} 个附件</strong>
                  <span>{activeFeishuBatch.allCompleted ? '全部确认后统一归档' : '请逐份确认用印位置'}</span>
                </div>
                <div className="feishu-batch-footer__actions">
                  <Button disabled={isSaving || !layersDirty} icon={<Save size={15} />} onClick={() => void saveCurrentFeishuAttachmentFromFooter()}>
                    保存当前附件
                  </Button>
                  <Button
                    disabled={isSaving || activeCase.status === 'archived' || layers.length === 0 || !canFinalizeCases}
                    icon={<CheckCircle2 size={15} />}
                    onClick={() => void completeCurrentFeishuAttachment()}
                  >
                    完成当前附件并继续
                  </Button>
                  <Button
                    disabled={isSaving || layersDirty || !activeFeishuBatch.allCompleted || !activeFeishuBatch.canFinalize || !canFinalizeCases}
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
            {feishuOnly && isSealAdmin ? (
              <div className="inbox-scope-toolbar">
                <span className="muted">
                  {showAllAdminInboxes ? '当前显示所有人的收件箱。' : '当前只显示你自己的收件箱。'}
                </span>
                <Button onClick={() => setShowAllAdminInboxes((current) => !current)}>
                  {showAllAdminInboxes ? '返回我的收件箱' : '查看其他人的收件箱'}
                </Button>
              </div>
            ) : null}
            {feishuOnly && visibleFeishuImportFailures.length > 0 ? (
              <div className="feishu-import-failures">
                <Panel
                  title={`失败推送（${visibleFeishuImportFailures.length}）`}
                  hint={isSealAdmin && showAllAdminInboxes ? '当前显示全员终止导入任务；确认只会隐藏你自己的这条提醒。' : '这些飞书审批在连续导入失败后已停止重试。'}
                >
                <div className="feishu-import-failure-list">
                  {visibleFeishuImportFailures.map((failure) => {
                    const acknowledging = acknowledgingImportFailureId === failure.id
                    return (
                      <article className="feishu-import-failure-card" key={failure.id}>
                        <div className="feishu-import-failure-card__heading">
                          <span><CircleAlert aria-hidden="true" size={17} /></span>
                          <div>
                            <strong>飞书审批导入失败</strong>
                            <small>审批编号 {failure.instanceCode}</small>
                          </div>
                        </div>
                        <p>{failure.errorMessage}</p>
                        <dl className="feishu-import-failure-details">
                          {isSealAdmin ? <div><dt>对应用户</dt><dd>{formatFeishuFailureIdentity(failure)}</dd></div> : null}
                          <div><dt>公司主体</dt><dd>{failure.companyName || '未识别'}</dd></div>
                          <div><dt>用印事由</dt><dd>{failure.sealReason || '未读取'}</dd></div>
                          <div><dt>尝试次数</dt><dd>{failure.attempts || 1} 次</dd></div>
                          <div><dt>失败时间</dt><dd>{formatSealDateTime(failure.updatedAt)}</dd></div>
                        </dl>
                        <div className="feishu-import-failure-card__actions">
                          <Button disabled={Boolean(acknowledgingImportFailureId)} onClick={() => void acknowledgeImportFailure(failure.id)}>
                            {acknowledging ? '正在确认…' : '已知道，隐藏提醒'}
                          </Button>
                        </div>
                      </article>
                    )
                  })}
                </div>
                {failureAcknowledgeError ? (
                  <ErrorState title="未能隐藏失败提醒" message={failureAcknowledgeError} />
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
                              <strong>{caseDisplayTitle(record)}</strong>
                              <span>{caseDisplayReason(record)}</span>
                              <span>{record.sourceFileName || '无附件名'} · {formatSealDateTime(record.updatedAt)}</span>
                            </div>
                            <div className="inbox-task-card__actions">
                              {record.operatorAuthUserId === currentAuthUserId ? (
                                <TextAction aria-label={`开始用印 ${caseDisplayTitle(record)}`} disabled={isSaving} onClick={() => openCaseInWorkbench(record)}>开始用印</TextAction>
                              ) : null}
                              {transferControls(record)}
                              {canDeleteCases && !isMultiAttachmentFeishuBatch(record) && (isSealAdmin || record.operatorAuthUserId === currentAuthUserId) ? (
                                <TextAction aria-label={`关闭待办 ${caseDisplayTitle(record)}`} disabled={isSaving} icon={<CircleX size={12} />} onClick={() => void closeFeishuTask(record)}>关闭</TextAction>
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
                    {visibleDraftCases.length > 0 ? (
                      visibleDraftCases.map((record) => (
                        <tr key={record.id}>
                          <td>{caseDisplayTitle(record)}</td>
                          <td>{statusLabel(record.status)}</td>
                          <td>{record.operatorDisplayName}</td>
                          <td>{caseDisplayReason(record)}</td>
                          <td>{record.sourceFileName || '-'}</td>
                          <td>{formatSealDateTime(record.updatedAt)}</td>
                          <td>
                            <span className="table-actions">
                              <TextAction aria-label={`${feishuOnly || record.source === 'feishu' ? '开始用印' : '继续编辑'} ${caseDisplayTitle(record)}`} disabled={isSaving} onClick={() => openCaseInWorkbench(record)}>
                                {feishuOnly || record.source === 'feishu' ? '开始用印' : '继续编辑'}
                              </TextAction>
                              {record.source === 'feishu' ? transferControls(record) : null}
                              {canDeleteCases && record.source === 'feishu' && !isMultiAttachmentFeishuBatch(record) && (isSealAdmin || record.operatorAuthUserId === currentAuthUserId) ? <TextAction aria-label={`关闭待办 ${caseDisplayTitle(record)}`} disabled={isSaving} icon={<CircleX size={12} />} onClick={() => void closeFeishuTask(record)}>关闭</TextAction> : null}
                              {canDeleteCases && record.source !== 'feishu' ? <TextAction aria-label={`删除草稿 ${caseDisplayTitle(record)}`} danger disabled={isSaving} icon={<Trash2 size={12} />} onClick={() => void deleteDraftCase(record)}>删除</TextAction> : null}
                            </span>
                          </td>
                        </tr>
                      ))
                    ) : (
                      <TableEmptyState colSpan={7} title={feishuOnly ? '暂无待办用印任务' : '暂无草稿'} />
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
                      <th>归档时间</th>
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
                                <strong>{caseDisplayTitle(record)}</strong>
                                <span>{caseDisplayReason(record)}</span>
                                <small>{record.companyName || '未记录公司主体'} · 审批编号 {record.feishuInstanceCode || '-'}</small>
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
                          <td>{record.sourceFileName || '-'}</td>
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
                              : <span className="muted">{record.status === 'archived' ? '无下载权限' : record.status === 'closed' ? '仅文字记录' : '仅供查阅'}</span>}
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

        {activeView === 'feishu' && activeViewAccessible ? (
          <section className="feishu-admin-view" aria-label="飞书集成配置">
            {!feishuAdmin ? (
              <LoadingState message="正在加载飞书集成配置..." />
            ) : (
              <>
                <Panel title="飞书连接" titleHint="一个 Seal 可以连接多个飞书租户；每个连接分别维护审批字段、公司印章和用户匹配。">
                  <div className="feishu-connection-summary">
                    <div className="feishu-connection-count" aria-label={`已配置 ${feishuAdmin.connections.length} 个飞书连接`}>
                      <strong>{feishuAdmin.connections.length}</strong>
                      <span>个连接</span>
                    </div>
                  </div>
                  {feishuAdmin.connections.length === 0 ? (
                    <div className="feishu-empty-state">
                      <EmptyState title="尚未配置飞书连接" message="新建后可继续设置附件等审批字段、公司印章，以及飞书用户 ID 与 Trada 用户匹配。" />
                    </div>
                  ) : (
                    <div className="feishu-connection-list">
                      {feishuAdmin.connections.map((connection) => {
                        const identityCount = feishuAdmin.identityLinks.filter((link) => link.connectionId === connection.id).length
                        const fieldCount = [connection.fields.company, connection.fields.stampTypes, connection.fields.reason, connection.fields.attachments].filter(Boolean).length
                        return (
                          <article className="feishu-connection-card" key={connection.id}>
                            <div>
                              <strong>{connection.name}</strong>
                              <span>{connection.id}</span>
                            </div>
                            <dl>
                              <div><dt>状态</dt><dd>{connection.enabled ? '已启用' : '已停用'}</dd></div>
                              <div><dt>必填字段</dt><dd>{fieldCount}/4</dd></div>
                              <div><dt>用户匹配</dt><dd>{identityCount}</dd></div>
                            </dl>
                            <Button disabled={isSaving} onClick={() => void openFeishuConnectionConfig(connection.id)}>配置</Button>
                          </article>
                        )
                      })}
                    </div>
                  )}
                </Panel>

                <Modal
                  className="feishu-config-modal"
                  closeOnEscape={!isSaving}
                  hideCloseButton={isSaving}
                  open={feishuConfigModalOpen}
                  title={creatingFeishuConnection ? '新建飞书连接' : `配置飞书连接 · ${selectedFeishuConnection?.name ?? ''}`}
                  onClose={isSaving ? () => undefined : () => void closeFeishuConnectionConfig()}
                >
                  <div className="feishu-config-modal__body">
                  <Panel title="1. 基础连接" titleHint="填写企业自建应用信息并验证。密钥只会加密保存，不会回显。">
                  <form className="feishu-connection-form" onSubmit={(event) => { event.preventDefault(); void saveCurrentFeishuConnection() }}>
                  <div className="feishu-field-grid feishu-connection-fields">
                    <label>连接 ID<input disabled={!creatingFeishuConnection && Boolean(selectedFeishuConnectionId)} placeholder="tenant-a" value={feishuConnectionForm.id} onChange={(event) => setFeishuConnectionForm((current) => ({ ...current, id: event.target.value }))} /></label>
                    <label>连接名称<input placeholder="主体 A 飞书" value={feishuConnectionForm.name} onChange={(event) => setFeishuConnectionForm((current) => ({ ...current, name: event.target.value }))} /></label>
                    <label>App ID<input placeholder="cli_xxx" value={feishuConnectionForm.appId} onChange={(event) => setFeishuConnectionForm((current) => ({ ...current, appId: event.target.value }))} /></label>
                    <label>App Secret<input autoComplete="new-password" placeholder={selectedFeishuConnection?.appSecretConfigured || feishuDraftSecrets.appSecretConfigured ? '已安全保存；留空保持不变' : '必填'} type="password" value={feishuConnectionForm.appSecret} onChange={(event) => setFeishuConnectionForm((current) => ({ ...current, appSecret: event.target.value }))} /></label>
                    <label>Verification Token<input autoComplete="new-password" placeholder={selectedFeishuConnection?.verificationTokenConfigured || feishuDraftSecrets.verificationTokenConfigured ? '已安全保存；留空保持不变' : '必填'} type="password" value={feishuConnectionForm.verificationToken} onChange={(event) => setFeishuConnectionForm((current) => ({ ...current, verificationToken: event.target.value }))} /></label>
                    <label>Tenant Key（可选）<input value={feishuConnectionForm.tenantKey} onChange={(event) => setFeishuConnectionForm((current) => ({ ...current, tenantKey: event.target.value }))} /></label>
                    <label>审批定义 Code<input value={feishuConnectionForm.approvalCode} onChange={(event) => setFeishuConnectionForm((current) => ({ ...current, approvalCode: event.target.value }))} /></label>
                    <label>OAuth 回调地址<input placeholder="https://.../oauth/callback" value={feishuConnectionForm.oauthRedirectUrl} onChange={(event) => setFeishuConnectionForm((current) => ({ ...current, oauthRedirectUrl: event.target.value }))} /></label>
                    <CheckboxField
                      checked={feishuConnectionForm.enabled}
                      className="feishu-enabled-field"
                      label="启用该连接"
                      onCheckedChange={(enabled) => setFeishuConnectionForm((current) => ({ ...current, enabled }))}
                    />
                  </div>
                  {feishuConnectionForm.id.trim() ? (
                    <p className="muted">飞书事件回调地址：{window.location.origin}/trada/seal/api/integrations/feishu/{encodeURIComponent(feishuConnectionForm.id.trim())}/events</p>
                  ) : null}
                  {creatingFeishuConnection ? (
                    <p aria-live="polite" className={`feishu-draft-status feishu-draft-status--${feishuDraftSaveStatus}`}>
                      {feishuDraftSaveStatus === 'saving' ? '正在自动保存草稿…' : null}
                      {feishuDraftSaveStatus === 'pending' ? '已修改，将在 10 秒内自动保存草稿。' : null}
                      {feishuDraftSaveStatus === 'saved' ? `草稿已自动保存${formatDraftSavedTime(feishuDraftSavedAt) ? ` · ${formatDraftSavedTime(feishuDraftSavedAt)}` : ''}` : null}
                      {feishuDraftSaveStatus === 'restored' ? `已恢复上次草稿${formatDraftSavedTime(feishuDraftSavedAt) ? ` · 保存于 ${formatDraftSavedTime(feishuDraftSavedAt)}` : ''}` : null}
                      {feishuDraftSaveStatus === 'error' ? '草稿保存失败，请检查提示后重试。' : null}
                      {feishuDraftSaveStatus === 'idle' ? '开始填写后，系统每 10 秒自动保存草稿。' : null}
                    </p>
                  ) : null}
                  <div className="feishu-connection-actions">
                    <Button disabled={isSaving} icon={<Save size={14} />} type="submit" variant="primary">
                      {creatingFeishuConnection ? '验证并继续配置' : '验证并保存连接'}
                    </Button>
                  </div>
                  </form>
                </Panel>

                {selectedFeishuConnection ? <>
                <Panel title="2. 审批字段匹配" titleHint="从当前飞书审批定义中选择控件，流程调整后可刷新并重新匹配。">
                  <div className="feishu-option-source">
                    <span>{feishuApprovalOptionsLoading
                      ? '正在从飞书读取审批定义…'
                      : `已从飞书读取 ${feishuApprovalControls.length} 个审批控件`}</span>
                    <Button disabled={feishuApprovalOptionsLoading || isSaving} onClick={() => void loadFeishuApprovalOptions(selectedFeishuConnectionId)}>
                      刷新飞书选项
                    </Button>
                  </div>
                  <div className="feishu-field-grid">
                    {([
                      ['company', '公司主体控件'],
                      ['stampTypes', '印章类型控件'],
                      ['reason', '用印事由控件'],
                      ['attachments', '附件控件'],
                      ['title', '用印标题控件（可选）'],
                    ] as const).map(([key, label]) => (
                      <SelectField
                        ariaLabel={label}
                        emptyLabel={key === 'title' ? '不匹配用印标题' : '请选择飞书控件'}
                        key={key}
                        label={label}
                        options={feishuApprovalControls.map((control) => ({ value: control.id, label: control.name || control.id }))}
                        sortOptions={false}
                        value={feishuFields[key] ?? ''}
                        onChange={(value) => setFeishuFields((current) => ({ ...current, [key]: value }))}
                      />
                    ))}
                  </div>
                </Panel>

                <Panel title="3. 公司主体匹配" titleHint="飞书公司主体选项对应 Seal 印章文件夹；名称直接采用飞书选项，不再重复填写。">
                  <p className="muted">{feishuCompanyControl
                    ? `已读取“${feishuCompanyControl.name || feishuCompanyControl.id}”的 ${feishuCompanyOptions.length} 个公司主体选项`
                    : '当前公司主体控件没有可用飞书选项，请先在第 2 步选择控件。'}</p>
                  <div className="archive-table-wrap table-viewport">
                    <table className="archive-table feishu-mapping-table">
                      <thead><tr><th>飞书公司主体</th><th>Seal 公司文件夹</th><th>操作</th></tr></thead>
                      <tbody>
                        {feishuCompanyRows.map((row) => {
                          const currentOption = feishuCompanyOptions.find((option) => option.id === row.optionId)
                          const optionChoices = currentOption || !row.optionId
                            ? feishuCompanyOptions
                            : [...feishuCompanyOptions, { id: row.optionId, label: `${row.companyName || row.optionId}（飞书已移除）` }]
                          return <tr key={row.rowId}>
                            <td><ChoiceSelectControl ariaLabel="飞书公司主体" label="飞书公司主体" selectedValues={row.optionId ? [row.optionId] : []} onSelectedValuesChange={(values) => {
                              const previous = row.optionId
                              const next = values[0] ?? ''
                              const companyName = feishuCompanyOptions.find((option) => option.id === next)?.label ?? ''
                              setFeishuStampRows((current) => current.map((item) => item.companyOptionId === previous ? { ...item, companyOptionId: next } : item))
                              setFeishuCompanyRows((current) => current.map((item) => item.rowId === row.rowId ? { ...item, optionId: next, companyName } : item))
                            }} options={optionChoices.map((option) => ({ value: option.id, label: option.label }))} allLabel="请选择" sortOptions={false} /></td>
                            <td><ChoiceSelectControl ariaLabel="Seal 公司文件夹" label="Seal 公司文件夹" selectedValues={row.folderId ? [row.folderId] : []} onSelectedValuesChange={(values) => setFeishuCompanyRows((current) => current.map((item) => item.rowId === row.rowId ? { ...item, folderId: values[0] ?? '' } : item))} options={assetFolders.map((folder) => ({ value: folder.id, label: folder.name }))} allLabel="请选择" sortOptions={false} /></td>
                            <td><TextAction disabled={isSaving} onClick={() => {
                              setFeishuCompanyRows((current) => current.filter((item) => item.rowId !== row.rowId))
                              setFeishuStampRows((current) => current.filter((item) => item.companyOptionId !== row.optionId))
                            }}>删除</TextAction></td>
                          </tr>
                        })}
                      </tbody>
                    </table>
                  </div>
                  <Button disabled={isSaving || feishuCompanyOptions.length === 0} icon={<Plus size={14} />} onClick={() => setFeishuCompanyRows((current) => {
                    const option = feishuCompanyOptions.find((candidate) => !current.some((row) => row.optionId === candidate.id)) ?? feishuCompanyOptions[0]
                    return [...current, { rowId: mappingRowId(), optionId: option?.id ?? '', companyName: option?.label ?? '', folderId: assetFolders[0]?.id ?? '' }]
                  })}>添加公司主体</Button>
                </Panel>

                <Panel title="4. 公司 × 印章匹配" titleHint="飞书印章选项从当前审批定义实时读取，不再手填选项 ID。">
                  <div className="feishu-option-source">
                    <span>{feishuApprovalOptionsLoading
                      ? '正在从飞书读取审批选项…'
                      : feishuStampControl
                        ? `已读取“${feishuStampControl.name || feishuStampControl.id}”的 ${feishuStampOptions.length} 个选项`
                        : '当前印章类型控件没有可用飞书选项，请先检查第 2 步的控件 ID。'}</span>
                  </div>
                  <div className="archive-table-wrap table-viewport">
                    <table className="archive-table feishu-mapping-table">
                      <thead><tr><th>公司主体</th><th>飞书印章选项</th><th>Seal 印章</th><th>操作</th></tr></thead>
                      <tbody>
                        {feishuStampRows.map((row) => {
                          const company = feishuCompanyRows.find((item) => item.optionId === row.companyOptionId)
                          const availableStamps = stampLibraryAssets.filter((asset) => asset.enabled && asset.folderId === company?.folderId)
                          const currentOption = feishuStampOptions.find((option) => option.id === row.optionId)
                          const optionChoices = currentOption || !row.optionId
                            ? feishuStampOptions
                            : [...feishuStampOptions, { id: row.optionId, label: `${row.stampName || row.optionId}（飞书已移除）` }]
                          return <tr key={row.rowId}>
                            <td><ChoiceSelectControl ariaLabel="印章所属公司" label="印章所属公司" selectedValues={row.companyOptionId ? [row.companyOptionId] : []} onSelectedValuesChange={(values) => setFeishuStampRows((current) => current.map((item) => item.rowId === row.rowId ? { ...item, companyOptionId: values[0] ?? '', assetId: '' } : item))} options={feishuCompanyRows.filter((item) => item.optionId.trim()).map((item) => ({ value: item.optionId, label: item.companyName || item.optionId }))} allLabel="请选择" sortOptions={false} /></td>
                            <td><ChoiceSelectControl ariaLabel="飞书印章选项" label="飞书印章选项" selectedValues={row.optionId ? [row.optionId] : []} onSelectedValuesChange={(values) => {
                              const optionId = values[0] ?? ''
                              const stampName = feishuStampOptions.find((option) => option.id === optionId)?.label ?? ''
                              setFeishuStampRows((current) => current.map((item) => item.rowId === row.rowId ? { ...item, optionId, stampName } : item))
                            }} options={optionChoices.map((option) => ({ value: option.id, label: option.label }))} allLabel="请选择" sortOptions={false} /></td>
                            <td><ChoiceSelectControl ariaLabel="Seal 印章" label="Seal 印章" selectedValues={row.assetId ? [row.assetId] : []} onSelectedValuesChange={(values) => setFeishuStampRows((current) => current.map((item) => item.rowId === row.rowId ? { ...item, assetId: values[0] ?? '' } : item))} options={availableStamps.map((asset) => ({ value: asset.assetId, label: asset.name }))} allLabel="请选择" sortOptions={false} /></td>
                            <td><TextAction disabled={isSaving} onClick={() => setFeishuStampRows((current) => current.filter((item) => item.rowId !== row.rowId))}>删除</TextAction></td>
                          </tr>
                        })}
                      </tbody>
                    </table>
                  </div>
                  <Button disabled={isSaving || feishuCompanyRows.length === 0 || feishuStampOptions.length === 0} icon={<Plus size={14} />} onClick={() => setFeishuStampRows((current) => {
                    const companyOptionId = feishuCompanyRows[0]?.optionId ?? ''
                    const option = feishuStampOptions.find((candidate) => !current.some((item) => item.companyOptionId === companyOptionId && item.optionId === candidate.id)) ?? feishuStampOptions[0]
                    return [...current, {
                      rowId: mappingRowId(), companyOptionId, optionId: option?.id ?? '', stampName: option?.label ?? '', assetId: '',
                    }]
                  })}>添加公司印章</Button>
                </Panel>

                <Panel title="5. 账号绑定纠错（管理员）" titleHint="用户默认通过飞书授权页面自助绑定；这里只用于管理员纠错或特殊情况兜底。">
                  <div className="archive-table-wrap table-viewport">
                    <table className="archive-table feishu-mapping-table">
                      <thead><tr><th>飞书连接</th><th>飞书用户</th><th>飞书用户 ID</th><th>Trada 用户</th><th>操作</th></tr></thead>
                      <tbody>
                        {feishuAdmin.identityLinks.filter((link) => link.connectionId === selectedFeishuConnectionId).map((link) => {
                          const connection = feishuAdmin.connections.find((item) => item.id === link.connectionId)
                          const profile = feishuAdmin.profiles.find((item) => item.authUserId === link.authUserId)
                          return <tr key={link.id}>
                            <td>{connection?.name ?? link.connectionId}</td><td>{link.feishuUserName || '未填写'}</td><td>{link.feishuUserId}</td>
                            <td>{profile ? `${profile.displayName}（${profile.username}）` : link.authUserId}</td>
                            <td><TextAction onClick={() => setFeishuIdentityForm({ connectionId: link.connectionId, feishuUserId: link.feishuUserId, feishuUserName: link.feishuUserName, authUserId: link.authUserId })}>编辑</TextAction><TextAction disabled={isSaving} onClick={() => void removeFeishuIdentity(link.id)}>解除</TextAction></td>
                          </tr>
                        })}
                        {feishuAdmin.identityLinks.filter((link) => link.connectionId === selectedFeishuConnectionId).length === 0 ? (
                          <TableEmptyState
                            colSpan={5}
                            message="请优先让用户从 Seal 的“飞书账号”窗口自助绑定；特殊情况可在下方手动纠错。"
                            title="当前连接暂无绑定"
                          />
                        ) : null}
                      </tbody>
                    </table>
                  </div>
                  <div className="feishu-identity-form">
                    <label>当前飞书连接<input disabled value={selectedFeishuConnection?.name ?? selectedFeishuConnectionId} /></label>
                    <label>飞书用户 ID<input value={feishuIdentityForm.feishuUserId} onChange={(event) => setFeishuIdentityForm((current) => ({ ...current, feishuUserId: event.target.value }))} /></label>
                    <label>飞书用户名称<input value={feishuIdentityForm.feishuUserName} onChange={(event) => setFeishuIdentityForm((current) => ({ ...current, feishuUserName: event.target.value }))} /></label>
                    <SelectField ariaLabel="Trada 用户" emptyLabel="请选择" label="Trada 用户" options={feishuAdmin.profiles.map((profile) => ({ value: profile.authUserId, label: `${profile.displayName}（${profile.username}）${profile.status !== 'active' ? ' · 已停用' : !profile.feishuCaseEligible ? ' · 缺少用印权限' : ''}`, disabled: !profile.feishuCaseEligible }))} sortOptions={false} value={feishuIdentityForm.authUserId} onChange={(authUserId) => setFeishuIdentityForm((current) => ({ ...current, authUserId }))} />
                    <Button disabled={isSaving || !feishuIdentityForm.connectionId || !feishuIdentityForm.feishuUserId || !feishuAdmin.profiles.some((profile) => profile.authUserId === feishuIdentityForm.authUserId && profile.feishuCaseEligible)} icon={<Link2 size={14} />} variant="primary" onClick={() => void saveCurrentFeishuIdentity()}>保存用户匹配</Button>
                  </div>
                </Panel>
                </> : <EmptyState title="先验证基础连接" message="验证成功后，弹窗会继续显示附件等审批字段、公司印章和用户 ID 匹配设置。" />}
                  </div>
                  <ModalActions align="end" className="feishu-config-modal__actions">
                    <Button disabled={isSaving} onClick={() => void closeFeishuConnectionConfig()}>关闭</Button>
                    {selectedFeishuConnection ? (
                      <Button disabled={isSaving} icon={<Save size={14} />} variant="primary" onClick={() => void saveCurrentFeishuMapping()}>
                        保存字段及印章映射
                      </Button>
                    ) : null}
                  </ModalActions>
                </Modal>
              </>
            )}
          </section>
        ) : null}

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
                            <span>{asset.enabled ? '启用' : '图片已删除'}</span>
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
            <Modal
              className="asset-image-settings-modal"
              closeOnEscape={!isSaving}
              hideCloseButton={isSaving}
              open={assetDialog === 'image' && Boolean(editingImageAsset)}
              title={editingImageAsset ? `管理图片 · ${editingImageAsset.name}` : '管理印章图片'}
              onClose={isSaving ? () => undefined : closeAssetDialog}
            >
              {editingImageAsset ? (
                <form
                  className="asset-image-settings"
                  onSubmit={(event) => {
                    event.preventDefault()
                    void saveAssetImageSettings()
                  }}
                >
                  <p className="muted">在图片上拖动裁剪框的四个角，明亮区域会被保留。裁剪会生成新版本，历史归档不受影响。</p>
                  <div className="asset-crop-preview-frame">
                    <div
                      aria-label="裁剪图片区域"
                      className="asset-crop-preview"
                      ref={cropPreviewRef}
                      style={{
                        aspectRatio: `${editingImageAsset.widthPx} / ${editingImageAsset.heightPx}`,
                        width: `min(100%, ${Math.min(420, 300 * editingImageAsset.widthPx / editingImageAsset.heightPx)}px)`,
                      }}
                      onPointerCancel={stopCropCornerDrag}
                      onPointerMove={updateCropFromPointer}
                      onPointerUp={stopCropCornerDrag}
                    >
                      <img alt={`${editingImageAsset.name} 裁剪预览`} src={assetImageUrl(editingImageAsset.id)} />
                      <span className="asset-crop-mask asset-crop-mask--top" style={{ height: `${editingImageCrop.top}%` }} />
                      <span className="asset-crop-mask asset-crop-mask--bottom" style={{ height: `${100 - editingImageCrop.bottom}%` }} />
                      <span
                        className="asset-crop-mask asset-crop-mask--left"
                        style={{
                          height: `${editingImageCrop.bottom - editingImageCrop.top}%`,
                          top: `${editingImageCrop.top}%`,
                          width: `${editingImageCrop.left}%`,
                        }}
                      />
                      <span
                        className="asset-crop-mask asset-crop-mask--right"
                        style={{
                          height: `${editingImageCrop.bottom - editingImageCrop.top}%`,
                          top: `${editingImageCrop.top}%`,
                          width: `${100 - editingImageCrop.right}%`,
                        }}
                      />
                      <div
                        aria-label="裁剪保留区域"
                        className="asset-crop-preview__selection"
                        style={{
                          height: `${editingImageCrop.bottom - editingImageCrop.top}%`,
                          left: `${editingImageCrop.left}%`,
                          top: `${editingImageCrop.top}%`,
                          width: `${editingImageCrop.right - editingImageCrop.left}%`,
                        }}
                      >
                        {([
                          ['top-left', '左上'],
                          ['top-right', '右上'],
                          ['bottom-left', '左下'],
                          ['bottom-right', '右下'],
                        ] as const).map(([corner, label]) => (
                          <button
                            aria-label={`${label}裁剪手柄`}
                            className={`asset-crop-handle asset-crop-handle--${corner}`}
                            key={corner}
                            type="button"
                            onKeyDown={(event) => nudgeCropCorner(event, corner)}
                            onLostPointerCapture={stopCropCornerDrag}
                            onPointerDown={(event) => startCropCornerDrag(event, corner)}
                          />
                        ))}
                      </div>
                    </div>
                  </div>
                  <div aria-live="polite" className="asset-crop-summary">
                    保留区域 {Math.round(editingImageCrop.right - editingImageCrop.left)}% × {Math.round(editingImageCrop.bottom - editingImageCrop.top)}%
                  </div>
                  <div className="asset-crop-actions">
                    <Button
                      disabled={isSaving}
                      onClick={() => setEditingImageCrop(FULL_IMAGE_CROP)}
                    >
                      重置选框
                    </Button>
                    <Button disabled={isSaving || !editingImageAsset.canRestoreCrop} onClick={() => void restoreAssetCrop()}>
                      恢复上次裁切
                    </Button>
                  </div>
                  {!editingImageAsset.canRestoreCrop ? <p className="muted asset-crop-restore-hint">尚无已保存的裁切可恢复</p> : null}
                  <label className="asset-rotation-field">
                    <span>用印时默认旋转角度</span>
                    <span className="asset-rotation-field__control">
                      <RotateCw size={14} />
                      <input
                        aria-label="用印时默认旋转角度"
                        max="180"
                        min="-180"
                        step="1"
                        type="number"
                        value={editingImageDefaultRotation}
                        onChange={(event) => setEditingImageDefaultRotation(Number(event.target.value))}
                      />
                      <span>度</span>
                    </span>
                  </label>
                  <div className="asset-rotation-presets" aria-label="常用旋转角度">
                    {[-90, 0, 90, 180].map((angle) => (
                      <Button disabled={isSaving} key={angle} onClick={() => setEditingImageDefaultRotation(angle)}>
                        {angle}°
                      </Button>
                    ))}
                  </div>
                  <ModalActions align="end">
                    <Button disabled={isSaving} onClick={closeAssetDialog}>取消</Button>
                    <Button disabled={isSaving} icon={<Save size={14} />} type="submit" variant="primary">保存图片设置</Button>
                  </ModalActions>
                </form>
              ) : null}
            </Modal>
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
