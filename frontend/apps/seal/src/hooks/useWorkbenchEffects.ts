import { useEffect, type Dispatch, type RefObject, type SetStateAction } from 'react'
import { useUnsavedChangesGuard } from '@trada/ui/sessionGuard'
import type { ManualDefaultTabKey } from '@trada/ui/visualManual'
import { isReadOnlyPreviewActive } from '@trada/shared/browserTransport'
import type { FeishuBatchWorkbench, SealAssetFolder, SealAssetVersion, SealCaseRecord, SealLayer } from '../../shared/types'
import { fetchBootstrap, fetchFeishuBatch, fetchFeishuImportFailures, prepareCaseWorkspace, requestErrorMessage, type BootstrapPayload } from '../api/client'
import { revokeLocalDraftFileUrls, type LocalDraftFiles } from '../appHelpers'
import { selectPreferredAsset } from '../appPresentation'
import { caseFormText } from '../casePresentation'
import { dispatchToast } from '../components/toastEvents'
import type { PageSizeMillimeters } from '../layerGeometry'
import { readCachedSealFeishuBatch, writeCachedSealFeishuBatch } from '../sessionDataCache'
import type { ViewKey } from './useWorkbenchNavigation'

type EffectsOptions = {
  ALL_STAMP_FOLDER_ID: string
  UNFILED_STAMP_FOLDER_ID: string
  activeCase: SealCaseRecord | null
  activeCaseId: string
  activeView: ViewKey
  assetFolders: SealAssetFolder[]
  assetKind: SealAssetVersion['kind']
  bindingPromptedUserRef: RefObject<string>
  bootstrap: BootstrapPayload | null
  canOpenView: (view: ViewKey) => boolean
  canReadNotices: boolean
  currentAuthUserId: string
  enabledAssets: SealAssetVersion[]
  feishuBindings: NonNullable<BootstrapPayload['feishuBindings']>
  importFailureActionRef: RefObject<boolean>
  initialView: () => ViewKey
  integrationEmbed: boolean
  localDraftFiles: LocalDraftFiles
  localDraftFilesRef: RefObject<LocalDraftFiles>
  manualCaseCreationEnabled: boolean
  manualTab: ManualDefaultTabKey
  noticeReadEpochRef: RefObject<number>
  paperPreparationAttempt: number
  paperReady: boolean
  pendingCreatedCaseRef: RefObject<SealCaseRecord | null>
  pendingFeishuBindings: NonNullable<BootstrapPayload['feishuBindings']>
  readCaseIdFromUrl: () => string
  selectedLibraryAssetId: string
  selectedStampFolderId: string
  setActiveCaseId: Dispatch<SetStateAction<string>>
  setActivePreviewPageIndex: Dispatch<SetStateAction<number>>
  setActiveView: Dispatch<SetStateAction<ViewKey>>
  setBootstrap: Dispatch<SetStateAction<BootstrapPayload | null>>
  setCaseForm: Dispatch<SetStateAction<{ sealReason: string }>>
  setError: Dispatch<SetStateAction<string>>
  setFeishuBatch: Dispatch<SetStateAction<FeishuBatchWorkbench | null>>
  setFeishuBindingModalOpen: Dispatch<SetStateAction<boolean>>
  setLayers: Dispatch<SetStateAction<SealLayer[]>>
  setLayersDirty: Dispatch<SetStateAction<boolean>>
  setNoticeRefreshError: Dispatch<SetStateAction<string>>
  setPageSizes: Dispatch<SetStateAction<PageSizeMillimeters[]>>
  setPaperPreparationError: Dispatch<SetStateAction<string>>
  setSelectedAssetId: Dispatch<SetStateAction<string>>
  setSelectedLayerId: Dispatch<SetStateAction<string | null>>
  setSelectedLibraryAssetId: Dispatch<SetStateAction<string>>
  setSelectedStampFolderId: Dispatch<SetStateAction<string>>
  shouldPromptBeforeLeavingDraft: boolean
  showHiddenImportFailures: boolean
  visibleNavItems: Array<{ view: ViewKey }>
  visibleStampLibraryAssets: SealAssetVersion[]
  writeCaseIdToUrl: (id: string) => void
  writeViewToUrl: (view: ViewKey, manualTab: ManualDefaultTabKey) => void
}

export function useWorkbenchEffects({ ALL_STAMP_FOLDER_ID, UNFILED_STAMP_FOLDER_ID, activeCase, activeCaseId, activeView, assetFolders, assetKind, bindingPromptedUserRef, bootstrap, canOpenView, canReadNotices, currentAuthUserId, enabledAssets, feishuBindings, importFailureActionRef, initialView, integrationEmbed, localDraftFiles, localDraftFilesRef, manualCaseCreationEnabled, manualTab, noticeReadEpochRef, paperPreparationAttempt, paperReady, pendingCreatedCaseRef, pendingFeishuBindings, readCaseIdFromUrl, selectedLibraryAssetId, selectedStampFolderId, setActiveCaseId, setActivePreviewPageIndex, setActiveView, setBootstrap, setCaseForm, setError, setFeishuBatch, setFeishuBindingModalOpen, setLayers, setLayersDirty, setNoticeRefreshError, setPageSizes, setPaperPreparationError, setSelectedAssetId, setSelectedLayerId, setSelectedLibraryAssetId, setSelectedStampFolderId, shouldPromptBeforeLeavingDraft, showHiddenImportFailures, visibleNavItems, visibleStampLibraryAssets, writeCaseIdToUrl, writeViewToUrl }: EffectsOptions) {
  const currentNotices = bootstrap?.feishuImportFailures
  useEffect(() => {
    if (!currentAuthUserId || !canReadNotices || isReadOnlyPreviewActive()) return
    const pending = currentNotices?.some(({ status }) => status === 'queued' || status === 'processing')
    let disposed = false
    let loading = false
    async function refreshNotices() {
      if (loading || importFailureActionRef.current || document.visibilityState === 'hidden') return
      loading = true
      const epoch = noticeReadEpochRef.current
      try {
        const { failures } = await fetchFeishuImportFailures(showHiddenImportFailures)
        if (disposed || epoch !== noticeReadEpochRef.current) return
        const completedCandidates = new Set(currentNotices?.filter(notice =>
          (notice.status === 'queued' || notice.status === 'processing' || (notice.retryCount ?? 0) > 0)
          && !failures.some(failure => failure.id === notice.id),
        ).map(notice => notice.instanceCode))
        const next = completedCandidates.size ? await fetchBootstrap() : null
        if (disposed || epoch !== noticeReadEpochRef.current) return
        if (next && next.currentUser.authUserId !== currentAuthUserId) return
        setBootstrap(current => {
          if (current?.currentUser.authUserId !== currentAuthUserId) return current
          if (!next) return { ...current, feishuImportFailures: failures, feishuImportFailuresIncomplete: false }
          // Add only cases for the approvals that left the feed. Other case edits
          // may have happened while the refresh request was in flight.
          const existingIds = new Set(current.cases.map(record => record.id))
          const importedCases = next.cases.filter(record => record.source === 'feishu'
            && completedCandidates.has(record.feishuInstanceCode ?? '') && !existingIds.has(record.id))
          return {
            ...current,
            cases: importedCases.length ? [...importedCases, ...current.cases] : current.cases,
            feishuImportFailures: failures,
            feishuImportFailuresIncomplete: false,
          }
        })
        setNoticeRefreshError('')
      } catch {
        if (!disposed && epoch === noticeReadEpochRef.current) setNoticeRefreshError('审批通知暂未更新，请稍后检查状态。')
      }
      finally { loading = false }
    }
    const timer = window.setInterval(() => void refreshNotices(), pending ? 3_000 : 60_000)
    const onFocus = () => { void refreshNotices() }
    window.addEventListener('focus', onFocus)
    return () => { disposed = true; window.clearInterval(timer); window.removeEventListener('focus', onFocus) }
  }, [currentAuthUserId, canReadNotices, showHiddenImportFailures, currentNotices, importFailureActionRef, noticeReadEpochRef, setBootstrap, setNoticeRefreshError])

  useEffect(() => {
    if (integrationEmbed || !bootstrap || bindingPromptedUserRef.current === currentAuthUserId) return
    bindingPromptedUserRef.current = currentAuthUserId
    if (pendingFeishuBindings.length > 0) setFeishuBindingModalOpen(true)
  }, [bootstrap, currentAuthUserId, integrationEmbed, pendingFeishuBindings])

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
    const canResumeArchived = Boolean(
      requestedCase
      && requestedCase.status === 'archived'
      && requestedCase.canReeditArchived === true
      && requestedCase.operatorAuthUserId === currentAuthUserId,
    )
    if (!requestedCase || requestedCase.status === 'closed' || (requestedCase.status === 'archived' && !canResumeArchived)) {
      writeCaseIdToUrl('')
      return
    }
    setActiveCaseId(requestedCase.id)
    setActiveView('workbench')
  }, [bootstrap, currentAuthUserId])

  useEffect(() => {
    if (!bootstrap) return
    if (activeView === 'feishu' || activeView === 'manual') return
    if (!manualCaseCreationEnabled && activeView === 'workbench' && activeCase) return
    if (!manualCaseCreationEnabled && activeView === 'workbench' && bootstrap.cases.some((record) => record.id === readCaseIdFromUrl() && (
      (record.source === 'feishu' && record.status !== 'archived' && record.status !== 'closed')
      || (record.status === 'archived' && record.canReeditArchived === true && record.operatorAuthUserId === currentAuthUserId)
    ))) return
    if (visibleNavItems.some((item) => item.view === activeView && canOpenView(item.view))) return

    setActiveView(visibleNavItems.find((item) => canOpenView(item.view))?.view ?? 'drafts')
  }, [activeCase, activeView, bootstrap, canOpenView, currentAuthUserId, manualCaseCreationEnabled, visibleNavItems])

  useEffect(() => {
    writeViewToUrl(activeView, manualTab)
  }, [activeView, manualTab])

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
    if (activeView !== 'workbench' || !activeCase || activeCase.status === 'archived' || !activeCase.sourceFileName || paperReady) return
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
    const batchId = activeCase?.source === 'feishu' && activeCase.status !== 'archived' ? activeCase.feishuBatchId : ''
    if (!batchId) {
      setFeishuBatch(null)
      return
    }
    const cached = readCachedSealFeishuBatch(batchId)
    setFeishuBatch((current) => (cached ?? (current?.batchId === batchId ? current : null)))
    let cancelled = false
    void fetchFeishuBatch(batchId).then(({ batch }) => {
      writeCachedSealFeishuBatch(batch.batchId, batch)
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

  useUnsavedChangesGuard(shouldPromptBeforeLeavingDraft)

}
