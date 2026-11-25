import { useFeishuConnections } from './hooks/useFeishuConnections'
import { useWorkbenchEffects } from './hooks/useWorkbenchEffects'
import { useWorkbenchNavigation, type ViewKey, type LeaveIntent } from './hooks/useWorkbenchNavigation'
import { useWorkbenchState } from './hooks/useWorkbenchState'
import { useDraftPersistence } from './hooks/useDraftPersistence'
import { useDraftInbox } from './hooks/useDraftInbox'
import { useSealCaseActions } from './hooks/useSealCaseActions'
import { usePdfLayers } from './hooks/usePdfLayers'
import { useFeishuImportFailures } from './hooks/useFeishuImportFailures'
import { useStampLibrary } from './hooks/useStampLibrary'
import { requestErrorStatus } from '@trada/shared/browserTransport'
import { readAllowedSearchParam,replaceSearchParams } from '@trada/shared/navigationState'
import { getAppReleaseVersion } from '@trada/shared/releaseVersions'
import { TRADA_DEPLOY_BASE_PATHS,TRADA_LOGIN_PATH } from '@trada/shared/runtimeTopology'
import { appSwitchOptionsFor } from '@trada/ui/appSwitch'
import { SessionExpiredDialog,AccessDeniedScreen as SharedAccessDeniedScreen,PassAuthRedirectScreen as SharedPassAuthRedirectScreen,} from '@trada/ui/authScreens'
import { ChoiceSelectControl } from '@trada/ui/choiceSelect'
import { Button,TextAction } from '@trada/ui/controls'
import { displayRemark } from '@trada/ui/displayRemark'
import { SelectField } from '@trada/ui/form'
import { PendingCountBadge } from '@trada/ui/pendingCount'
import { useIdleSessionGuard } from '@trada/ui/sessionGuard'
import { checkPassAuthSession } from '../../../integrations/passAuthSession'
import { AppShell,MobileMenuLogoutAction,SidebarFolioGroup,SidebarUserMenu,SidebarUserMenuAction } from '@trada/ui/shell'
import { FolioSigningAssetsWorkspace } from '../../../integrations/folioCatalog'
import { ContentRefreshTransition } from '@trada/ui/motion'
import { EmptyState,ErrorState,FullscreenState,LoadingState } from '@trada/ui/states'
import { Modal,ModalActions,Page,useConfirmDialog } from '@trada/ui/surfaces'
import { ToastMessage } from '@trada/ui/toast'
import { Archive,CheckCircle2,FileSignature,Inbox,Link2,LogOut,Plus,Save,Stamp } from 'lucide-react'
import { useCallback,useEffect,useMemo,useRef,useState,} from 'react'
import { FeishuSettingsMobileAction,FeishuSettingsProvider,FeishuSettingsSidebarAction,useFeishuSettings } from '../../../integrations/feishuIdentity'
import { feishuIntegrationHref } from '../../../integrations/feishuIdentity/navigation'
import { useFeishuIntegrationEmbed } from '../../../integrations/feishuIdentity/useFeishuIntegrationEmbed'
import { AccountThemeProvider } from '../../../integrations/themePreference'
import type { FeishuBatchFinalizeFile,FeishuBatchWorkbench,SealAssetVersion,SealCaseRecord,SealLayer } from '../shared/types'
import { caseApprovalProofUrl,casePdfUrl,fetchBootstrap,refreshPassAuthSession,requestErrorMessage,SESSION_EXPIRED_EVENT,type BootstrapPayload } from './api/client'
import { approvedTaskStampAssets,hasSealPermission,latestAssetRecords,missingRequiredStampAssetIds,permissionSummary,requiresPassAuthLogin,taskStampRequirementsNeedReview,type LocalDraftFiles,type SealPermissionKey } from './appHelpers'
import { caseAssetUsage,caseDisplayReason,caseDisplayTitle,selectPreferredAsset } from './appPresentation'
import { statusLabel } from './casePresentation'
import { ArchiveResultDialogs } from './components/ArchiveResultDialogs'
import { TaskAttachmentNames } from './components/TaskAttachmentNames'
import { dispatchToast } from './components/toastEvents'
import { FeishuSettingsBridge } from './FeishuSettingsBridge'
import { type PageSizeMillimeters,} from './layerGeometry'
import { ArchiveView } from './views/ArchiveView'
import { AssetsView } from './views/AssetsView'
import { DraftsView } from './views/DraftsView'
import { FeishuView } from './views/FeishuView'
import { WorkbenchView } from './views/WorkbenchView'
import { type FeishuAdminWorkspaceHandle } from './workspaces/FeishuAdminWorkspace'

const WORKING_PAPER_VERSION = 'Trada Seal A4 working paper v1'
const CLOSE_TASK_REASON_OPTIONS = [
  { value: '实体印章已用印', label: '实体印章已用印' },
  { value: '不需要了', label: '不需要了' },
  { value: '文件上传错误，重新走流程', label: '文件上传错误，重新走流程' },
]

const APP_SWITCH_OPTIONS = appSwitchOptionsFor('seal')
const SEAL_NAV_ITEMS: Array<{ view: ViewKey; label: string; icon: typeof FileSignature; permissionKey: SealPermissionKey }> = [
  { view: 'workbench', label: '工作台', icon: FileSignature, permissionKey: 'page.workbench' },
  { view: 'drafts', label: '草稿箱', icon: Inbox, permissionKey: 'page.drafts' },
  { view: 'archive', label: '操作日志', icon: Archive, permissionKey: 'page.archive' },
  { view: 'assets', label: '印章库', icon: Stamp, permissionKey: 'page.assets' },
  { view: 'feishu', label: '飞书集成', icon: Link2, permissionKey: 'page.feishu.manage' },
]
const ADMIN_ONLY_VIEWS = new Set<ViewKey>(['assets', 'feishu'])
const ALL_STAMP_FOLDER_ID = 'all-stamps'
const UNFILED_STAMP_FOLDER_ID = 'unfiled-stamps'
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
  const integrationEmbed = new URLSearchParams(window.location.search).get('integrationEmbed') === '1'
  const feishuSettingsRef = useRef<ReturnType<typeof useFeishuSettings>>(null)
  const bindingPromptedUserRef = useRef('')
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
    checkSession: checkPassAuthSession,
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
      ? SEAL_NAV_ITEMS.filter((item) => item.view !== 'feishu').filter((item) => ADMIN_ONLY_VIEWS.has(item.view) || hasSealPermission(bootstrap.currentUser, item.permissionKey))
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

  const loadBootstrap = useCallback(async (background = false) => {
    if (!background) setIsLoading(true)
    setError('')
    try {
      const next = await fetchBootstrap(); setBootstrap(next)
      if (!next.feishuImportFailuresIncomplete) setNoticeRefreshError('')
      setNeedsLogin(false)
    } catch (loadError) {
      const message = requestErrorMessage(loadError, 'Seal 加载失败')
      const loginRequired = requiresPassAuthLogin(message)
      if (!background || loginRequired || requestErrorStatus(loadError) === 403) setBootstrap(null)
      setNeedsLogin(loginRequired)
      setError(loginRequired ? '' : message)
    } finally {
      if (!background) setIsLoading(false)
    }
  }, [setError])

  useEffect(() => {
    void loadBootstrap()
  }, [loadBootstrap])
  // Shared identity updates can change this module's local binding projection.
  useEffect(() => { const refresh = () => { void loadBootstrap(true) }; window.addEventListener('trada:feishu-identity-changed', refresh); return () => window.removeEventListener('trada:feishu-identity-changed', refresh) }, [loadBootstrap])
  const canReadNotices = Boolean(bootstrap && hasSealPermission(bootstrap.currentUser, 'page.drafts'))
  useWorkbenchEffects({ ALL_STAMP_FOLDER_ID, UNFILED_STAMP_FOLDER_ID, activeCase, activeCaseId, activeView, assetFolders, assetKind, bindingPromptedUserRef, bootstrap, canOpenView, canReadNotices, currentAuthUserId, enabledAssets, feishuBindings, importFailureActionRef, initialView, integrationEmbed, localDraftFiles, localDraftFilesRef, manualCaseCreationEnabled, noticeReadEpochRef, paperPreparationAttempt, paperReady, pendingCreatedCaseRef, pendingFeishuBindings, readCaseIdFromUrl, selectedLibraryAssetId, selectedStampFolderId, setActiveCaseId, setActivePreviewPageIndex, setActiveView, setBootstrap, setCaseForm, setError, setFeishuBatch, setFeishuBindingModalOpen, setLayers, setLayersDirty, setNoticeRefreshError, setPageSizes, setPaperPreparationError, setSelectedAssetId, setSelectedLayerId, setSelectedLibraryAssetId, setSelectedStampFolderId, shouldPromptBeforeLeavingDraft, showHiddenImportFailures, visibleNavItems, visibleStampLibraryAssets, writeCaseIdToUrl, writeViewToUrl })

  const { replaceCase, applyFeishuBatch, removeCase, clearLocalDraftFiles, resetWorkbenchLocalState } = useWorkbenchState({ activeCaseId, emptyLocalDraftFiles: EMPTY_LOCAL_DRAFT_FILES, pendingCreatedCaseRef, setActiveCaseId, setBootstrap, setCaseForm, setError, setFeishuBatch, setHasPendingCreatedCase, setLayers, setLayersDirty, setLocalDraftFiles, setPageSizes, setSelectedLayerId })

  const { toggleHiddenImportFailures, actOnImportFailure, acknowledgeImportFailure } = useFeishuImportFailures({ importFailureActionRef, noticeReadEpochRef, setAcknowledgingImportFailureId, setBootstrap, setFailureAcknowledgeError, setImportFailureAction, setImportFailureErrors, setImportFailureHistoryError, setNoticeRefreshError, setShowHiddenImportFailures, showHiddenImportFailures })

  const { logoutToLoginImmediately, startNewDraft, openCaseInWorkbench, logoutToLogin, applyLeaveIntent, requestLeave, handleMobileNavigate, cancelDraftLeavePrompt, discardDraftAndLeave } = useWorkbenchNavigation({ activeCase, activeView, canOpenView, clearLocalDraftFiles, feishuWorkspaceRef, loggingOut, manualCaseCreationEnabled, pendingCreatedCaseRef, pendingLeaveIntent, resetWorkbenchLocalState, setActiveCaseId, setActiveView, setCaseForm, setEditingAssetFolderId, setEditingAssetId, setEditingAssetName, setError, setHasPendingCreatedCase, setLayers, setLayersDirty, setLoggingOut, setLogoutError, setMobileMenuOpen, setPageSizes, setPendingLeaveIntent, setSelectedLayerId, shouldPromptBeforeLeavingDraft, writeCaseIdToUrl })

  const { persistCurrentDraft } = useDraftPersistence({ activeCase, bootstrap, caseForm, clearLocalDraftFiles, layers, layersDirty, localDraftFiles, paperReady, pendingCreatedCaseRef, replaceCase, setHasPendingCreatedCase, setLayersDirty })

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

  const { uploadProofFile, previewSourceFile, deleteCurrentUpload, deleteDraftCase, startClosingTask, closeFeishuTask, dismissCompletedTask, transferCase } = useSealCaseActions({ activeCase, activeCaseId, activeSealUsers, closeReason, closingTask, confirm, feishuBatchAttachmentCounts, isMultiAttachmentFeishuBatch, layers, layersDirty, persistCurrentDraft, removeCase, resetWorkbenchLocalState, setActiveCaseId, setActiveView, setBootstrap, setCloseReason, setCloseTaskError, setClosingTask, setDraggedInboxCaseId, setError, setIsSaving, setLayers, setLayersDirty, setLocalDraftFiles, setPageSizes, setSelectedLayerId, setTransferTargets, transferTargets })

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

  const { finalizeCurrentCase, saveCurrentFeishuAttachmentFromFooter, switchFeishuBatchAttachment, verifyCurrentStampRequirements, completeCurrentFeishuAttachment, finalizeCurrentFeishuBatch } = useDraftInbox({ activeCase, activeFeishuBatch, applyFeishuBatch, approvedStampsBlocked, batchStampRequirementsBlocked, canFinalizeCases, canOpenView, canTransferCases, caseForm, clearLocalDraftFiles, currentAuthUserId, hasEffectiveApprovalProof, hasEffectiveSourceFile, isSaving, isSealAdmin, layers, layersDirty, persistCurrentDraft, replaceCase, resetWorkbenchLocalState, setActiveCaseId, setActiveView, setBootstrap, setCaseForm, setError, setFeishuBatch, setFinalizedBatchFiles, setFinalizedCase, setIsSaving, setLayers, setLayersDirty, setPageSizes, setSelectedLayerId, setStampVerificationError, setVerifyingStampCaseId, stampRequirementsNeedReview, stampVerificationRef, writeCaseIdToUrl })

  const { bindFeishuConnection, skipCurrentFeishuBinding } = useFeishuConnections({ feishuBindings, feishuSettingsRef, pendingFeishuBindings, setBootstrap, setError, setFeishuBindingModalOpen, setIsSaving })

  const { closeAssetDialog, openEditFolderDialog, submitAssetFolder, submitStampAsset, startEditingAsset, saveAssetMetadata, openAssetImageSettings, deleteAssetFromLibrary, replaceAssetImageFromLibrary, pasteAssetImageFromLibrary } = useStampLibrary({ ALL_STAMP_FOLDER_ID, UNFILED_STAMP_FOLDER_ID, activeView, assetFolders, bootstrap, confirm, editingAssetFolderId, editingAssetName, editingFolderId, isSaving, newFolderName, newStampDefaultRotation, newStampFile, newStampFolderId, newStampName, replaceAsset, replaceAssetVersion, selectedAssetId, selectedLibraryAsset, selectedStampFolderId, setAssetDialog, setBootstrap, setEditingAssetFolderId, setEditingAssetId, setEditingAssetName, setEditingFolderId, setEditingImageAssetId, setError, setIsSaving, setNewFolderName, setNewStampDefaultRotation, setNewStampFile, setNewStampFolderId, setNewStampName, setSelectedAssetId, setSelectedLibraryAssetId, setSelectedStampFolderId })

  const { addNormalLayer, addSignatureLayer, addConsecutiveLayerGroup, addDate, placeDroppedTool, dragTool, updateLayer, selectAssetForTool, removeSelectedLayer, selectedLayerWidth } = usePdfLayers({ activeCase, activePreviewPageIndex, canPlaceTools, documentPageCount, enabledAssets, layers, pageSizes, selectedAsset, selectedLayer, selectedLayerId, setLayers, setLayersDirty, setSelectedAssetId, setSelectedLayerId })

  useEffect(() => {
    if (activeView === 'feishu' && !integrationEmbed) window.location.replace(feishuIntegrationHref('seal'))
  }, [activeView, integrationEmbed])
  useFeishuIntegrationEmbed({ enabled: integrationEmbed, sessionExpired: sessionExpired || needsLogin, sessionExpiredEvent: SESSION_EXPIRED_EVENT, prepareLeave: () => feishuWorkspaceRef.current?.prepareLeave() ?? Promise.resolve(true) })

  if (isLoading) {
    return <FullscreenState loading><LoadingState message="Seal 正在加载..." /></FullscreenState>
  }

  if (needsLogin) {
    if (integrationEmbed) return <SessionExpiredDialog open loginHref={`${TRADA_LOGIN_PATH}?next=${encodeURIComponent(feishuIntegrationHref('seal'))}`} />
    return <PassAuthRedirectPage />
  }

  if (!bootstrap) {
    return <AccessDeniedPage message={error || '请确认 Seal 模块访问已开通。'} />
  }

  if (activeView === 'feishu' && !integrationEmbed) return <FullscreenState loading><LoadingState message="正在打开飞书集成" /></FullscreenState>
  const integrationContent = activeView === 'feishu' ? (
    <FeishuView
      canOpenFeishu={canOpenView('feishu')}
      bootstrap={bootstrap}
      isSaving={isSaving}
      feishuWorkspaceRef={feishuWorkspaceRef}
      assetFolders={assetFolders}
      stampLibraryAssets={stampLibraryAssets}
      setIsSaving={setIsSaving}
      setError={setError}
      loadBootstrap={loadBootstrap}
      confirm={confirm}
      error={error}
      confirmDialog={confirmDialog}
      sessionExpired={sessionExpired}
    />
  ) : null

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
            : '印章库'

  return (
    <AccountThemeProvider toastEventName="seal:toast" authUserId={bootstrap.currentUser.authUserId}><FeishuSettingsProvider key={bootstrap.currentUser.username} disabled={sessionExpired}><FeishuSettingsBridge actionRef={feishuSettingsRef} />{integrationContent ?? <AppShell
      collapsed={sidebarCollapsed}
      onToggleCollapsed={() => setSidebarCollapsed((value) => !value)}
      brand={{ title: 'Seal', subtitle: '用印归档' }}
      appSwitchOptions={APP_SWITCH_OPTIONS}
      version={getAppReleaseVersion('seal')}
      nav={
        <nav className="nav-list sidebar-main-nav" aria-label="Seal 导航">
          {visibleNavItems.filter((item) => item.view !== 'assets' && item.view !== 'feishu').map(({ view, label, icon: Icon }) => {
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
          {visibleNavItems.some((item) => item.view === 'assets') ? (
            <SidebarFolioGroup label="Folio">
              {visibleNavItems.filter((item) => item.view === 'assets').map(({ view, label, icon: Icon }) => {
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
            </SidebarFolioGroup>
          ) : null}
          {visibleNavItems.filter((item) => item.view === 'feishu').map(({ view, label, icon: Icon }) => {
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
        <SidebarUserMenu productActions={<FeishuSettingsSidebarAction />} userIdentity={(() => {
              const user = bootstrap.currentUser
              const label = permissionSummary(user)
              const remark = displayRemark(user.roleLabel, [user.isPlatformAdmin ? 'admin' : user.role ?? '', label, `Seal ${label}`, ...(user.isPlatformAdmin ? ['平台管理员'] : [])])
              return { displayName: user.displayName || user.username, role: label, note: remark }
            })()}>
<SidebarUserMenuAction disabled={loggingOut} label="退出到登录页" icon={<LogOut size={15} />} onClick={logoutToLogin} />
</SidebarUserMenu>
      }
      mobile={{ productActions: <FeishuSettingsMobileAction />,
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
      <ContentRefreshTransition preserveScroll={false} transitionKey={activeView}>
        {activeView === 'assets' && activeViewAccessible ? (
          <FolioSigningAssetsWorkspace
            title="印章与签名"
            sourceApp="seal"
            toastEventName="seal:toast"
            onAssetMutated={() => void loadBootstrap(true)}
          />
        ) : (
        <Page
          title={activeViewTitle}
          action={!activeViewAccessible ? null : activeView === 'workbench' ? (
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
                 loading={isSaving}>
                  正式提交并归档
                </Button>
              ) : null}
            </>
          ) : undefined}
        >
          {bootstrap?.restrictedContent?.length ? <p role="status">{bootstrap.restrictedContent.join('、')}不可在模拟中查看</p> : null}
          {!activeViewAccessible ? (
            <EmptyState title="暂无可进入的页面" message="飞书集成和印章库仅 Seal 管理员可以进入。" />
          ) : null}

          {activeView === 'workbench' && activeViewAccessible ? <WorkbenchView
            activeCase={activeCase}
            activeFeishuBatch={activeFeishuBatch}
            layersDirty={layersDirty}
            isSaving={isSaving}
            switchFeishuBatchAttachment={switchFeishuBatchAttachment}
            paperGeometryReady={paperGeometryReady}
            pageSizes={pageSizes}
            activePreviewPageIndex={activePreviewPageIndex}
            activeSourceFileName={activeSourceFileName}
            canCreateCases={canCreateCases}
            localDraftFiles={localDraftFiles}
            previewSourceFile={previewSourceFile}
            setError={setError}
            deleteCurrentUpload={deleteCurrentUpload}
            paperReady={paperReady}
            paperPreparationError={paperPreparationError}
            setPaperPreparationAttempt={setPaperPreparationAttempt}
            enabledAssets={enabledAssets}
            layers={layers}
            pdfUrl={pdfUrl}
            selectedLayer={selectedLayer}
            selectedLayerId={selectedLayerId}
            selectedLayerWidth={selectedLayerWidth}
            updateLayer={updateLayer}
            removeSelectedLayer={removeSelectedLayer}
            placeDroppedTool={placeDroppedTool}
            setActivePreviewPageIndex={setActivePreviewPageIndex}
            setPageSizes={setPageSizes}
            setSelectedLayerId={setSelectedLayerId}
            taskAttachments={taskAttachments}
            caseForm={caseForm}
            setCaseForm={setCaseForm}
            uploadProofFile={uploadProofFile}
            approvalProofUrl={approvalProofUrl}
            activeApprovalProofFileName={activeApprovalProofFileName}
            stampRequirementsNeedReview={stampRequirementsNeedReview}
            missingRequiredStamps={missingRequiredStamps}
            requiredStampNames={requiredStampNames}
            canVerifyStampRequirements={canVerifyStampRequirements}
            verifyingStampCaseId={verifyingStampCaseId}
            verifyCurrentStampRequirements={verifyCurrentStampRequirements}
            stampVerificationError={stampVerificationError}
            addNormalLayer={addNormalLayer}
            addConsecutiveLayerGroup={addConsecutiveLayerGroup}
            assetKind={assetKind}
            setAssetKind={setAssetKind}
            selectedAssetId={selectedAssetId}
            selectAssetForTool={selectAssetForTool}
            canPlaceTools={canPlaceTools}
            dragTool={dragTool}
            addSignatureLayer={addSignatureLayer}
            addDate={addDate}
            batchStampRequirementsBlocked={batchStampRequirementsBlocked}
            canCloseTask={canCloseTask}
            startClosingTask={startClosingTask}
            saveCurrentFeishuAttachmentFromFooter={saveCurrentFeishuAttachmentFromFooter}
            canFinalizeCases={canFinalizeCases}
            approvedStampsBlocked={approvedStampsBlocked}
            completeCurrentFeishuAttachment={completeCurrentFeishuAttachment}
            finalizeCurrentFeishuBatch={finalizeCurrentFeishuBatch}
          /> : null}

        {activeView === 'drafts' && activeViewAccessible ? <DraftsView
            feishuOnly={feishuOnly}
            isSealAdmin={isSealAdmin}
            showAllAdminInboxes={showAllAdminInboxes}
            setShowAllAdminInboxes={setShowAllAdminInboxes}
            importFailureAction={importFailureAction}
            toggleHiddenImportFailures={toggleHiddenImportFailures}
            showHiddenImportFailures={showHiddenImportFailures}
            importFailureHistoryError={importFailureHistoryError}
            noticeRefreshError={noticeRefreshError}
            bootstrap={bootstrap}
            visibleFeishuImportFailures={visibleFeishuImportFailures}
            acknowledgingImportFailureId={acknowledgingImportFailureId}
            importFailureErrors={importFailureErrors}
            actOnImportFailure={actOnImportFailure}
            acknowledgeImportFailure={acknowledgeImportFailure}
            failureAcknowledgeError={failureAcknowledgeError}
            query={query}
            setQuery={setQuery}
            adminInboxGroups={adminInboxGroups}
            draggedInboxCaseId={draggedInboxCaseId}
            inboxCases={inboxCases}
            transferCase={transferCase}
            isSaving={isSaving}
            setDraggedInboxCaseId={setDraggedInboxCaseId}
            taskAttachments={taskAttachments}
            inboxTaskStatus={inboxTaskStatus}
            currentAuthUserId={currentAuthUserId}
            openCaseInWorkbench={openCaseInWorkbench}
            transferControls={transferControls}
            canCloseTask={canCloseTask}
            taskIsCompleted={taskIsCompleted}
            dismissCompletedTask={dismissCompletedTask}
            startClosingTask={startClosingTask}
            visibleDraftCases={visibleDraftCases}
            canDeleteCases={canDeleteCases}
            deleteDraftCase={deleteDraftCase}
          /> : null}

        {activeView === 'archive' && activeViewAccessible ? <ArchiveView
            query={query}
            setQuery={setQuery}
            feishuOnly={feishuOnly}
            filteredArchivedCases={filteredArchivedCases}
            canDownloadArchivedPdfs={canDownloadArchivedPdfs}
            bootstrap={bootstrap}
          /> : null}



        {activeView === 'assets' && activeViewAccessible ? <AssetsView
            canMaintainStampLibrary={canMaintainStampLibrary}
            selectedStampFolderId={selectedStampFolderId}
            ALL_STAMP_FOLDER_ID={ALL_STAMP_FOLDER_ID}
            setSelectedStampFolderId={setSelectedStampFolderId}
            stampLibraryAssets={stampLibraryAssets}
            assetFolders={assetFolders}
            stampFolderCounts={stampFolderCounts}
            canManageAssetFolders={canManageAssetFolders}
            isSaving={isSaving}
            openEditFolderDialog={openEditFolderDialog}
            UNFILED_STAMP_FOLDER_ID={UNFILED_STAMP_FOLDER_ID}
            visibleStampLibraryAssets={visibleStampLibraryAssets}
            selectedLibraryAssetId={selectedLibraryAssetId}
            editingAssetId={editingAssetId}
            bootstrap={bootstrap}
            saveAssetMetadata={saveAssetMetadata}
            editingAssetName={editingAssetName}
            setEditingAssetName={setEditingAssetName}
            editingAssetFolderId={editingAssetFolderId}
            setEditingAssetFolderId={setEditingAssetFolderId}
            setEditingAssetId={setEditingAssetId}
            setSelectedLibraryAssetId={setSelectedLibraryAssetId}
            pasteAssetImageFromLibrary={pasteAssetImageFromLibrary}
            startEditingAsset={startEditingAsset}
            openAssetImageSettings={openAssetImageSettings}
            replaceAssetImageFromLibrary={replaceAssetImageFromLibrary}
            deleteAssetFromLibrary={deleteAssetFromLibrary}
            setError={setError}
            assetDialog={assetDialog}
            editingFolderId={editingFolderId}
            closeAssetDialog={closeAssetDialog}
            submitAssetFolder={submitAssetFolder}
            newFolderName={newFolderName}
            setNewFolderName={setNewFolderName}
            submitStampAsset={submitStampAsset}
            newStampName={newStampName}
            setNewStampName={setNewStampName}
            newStampFolderId={newStampFolderId}
            setNewStampFolderId={setNewStampFolderId}
            newStampFile={newStampFile}
            setNewStampFile={setNewStampFile}
            newStampDefaultRotation={newStampDefaultRotation}
            setNewStampDefaultRotation={setNewStampDefaultRotation}
            editingImageAsset={editingImageAsset}
            onAssetImageSaved={onAssetImageSaved}
            setIsSaving={setIsSaving}
          /> : null}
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
        <ArchiveResultDialogs
          finalizedCase={finalizedCase}
          finalizedBatchFiles={finalizedBatchFiles}
          canDownloadArchivedPdfs={canDownloadArchivedPdfs}
          canOpenArchive={canOpenView('archive')}
          onCloseCase={() => setFinalizedCase(null)}
          onCloseBatch={() => setFinalizedBatchFiles(null)}
        />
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
            <Button disabled={isSaving} icon={<Save size={14} />} variant="primary" onClick={() => void saveDraftAndLeave()} loading={isSaving}>
              保存并离开
            </Button>
          </ModalActions>
        </Modal>
        </Page>
        )}
      </ContentRefreshTransition>
    </AppShell>}</FeishuSettingsProvider></AccountThemeProvider>
  )
}
