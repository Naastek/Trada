import type { Dispatch, RefObject, SetStateAction } from 'react'
import { TRADA_DEPLOY_BASE_PATHS, TRADA_LOGIN_PATH } from '@trada/shared/runtimeTopology'
import { notifySessionRevoked } from '@trada/ui/sessionGuard'
import type { SealCaseRecord, SealLayer } from '../../shared/types'
import { requestErrorMessage, revokePassAuthSession } from '../api/client'
import { clearSealSessionCache } from '../sessionDataCache'
import { clearShellSessionSnapshot } from '../../../../integrations/passAuthSession'
import { caseFormText } from '../casePresentation'
import type { PageSizeMillimeters } from '../layerGeometry'
import type { FeishuAdminWorkspaceHandle } from '../workspaces/FeishuAdminWorkspace'

export type ViewKey = 'workbench' | 'drafts' | 'archive' | 'assets' | 'feishu' | 'manual'
export type LeaveIntent = { type: 'logout' } | { type: 'new-draft' } | { type: 'view'; view: ViewKey }
type NavigationOptions = {
  activeCase: SealCaseRecord | null
  activeView: ViewKey
  canOpenView: (view: ViewKey) => boolean
  canReeditCase: (record: SealCaseRecord) => boolean
  clearLocalDraftFiles: () => void
  feishuWorkspaceRef: RefObject<FeishuAdminWorkspaceHandle | null>
  loggingOut: boolean
  manualCaseCreationEnabled: boolean
  pendingCreatedCaseRef: RefObject<SealCaseRecord | null>
  pendingLeaveIntent: LeaveIntent | null
  resetWorkbenchLocalState: () => void
  setActiveCaseId: Dispatch<SetStateAction<string>>
  setActiveView: Dispatch<SetStateAction<ViewKey>>
  setCaseForm: Dispatch<SetStateAction<{ sealReason: string }>>
  setError: Dispatch<SetStateAction<string>>
  setHasPendingCreatedCase: Dispatch<SetStateAction<boolean>>
  setLayers: Dispatch<SetStateAction<SealLayer[]>>
  setLayersDirty: Dispatch<SetStateAction<boolean>>
  setLoggingOut: Dispatch<SetStateAction<boolean>>
  setLogoutError: Dispatch<SetStateAction<string>>
  setMobileMenuOpen: Dispatch<SetStateAction<boolean>>
  setPageSizes: Dispatch<SetStateAction<PageSizeMillimeters[]>>
  setPendingLeaveIntent: Dispatch<SetStateAction<LeaveIntent | null>>
  setSelectedLayerId: Dispatch<SetStateAction<string | null>>
  shouldPromptBeforeLeavingDraft: boolean
  writeCaseIdToUrl: (id: string) => void
}

export function useWorkbenchNavigation({ activeCase, activeView, canOpenView, canReeditCase, clearLocalDraftFiles, feishuWorkspaceRef, loggingOut, manualCaseCreationEnabled, pendingCreatedCaseRef, pendingLeaveIntent, resetWorkbenchLocalState, setActiveCaseId, setActiveView, setCaseForm, setError, setHasPendingCreatedCase, setLayers, setLayersDirty, setLoggingOut, setLogoutError, setMobileMenuOpen, setPageSizes, setPendingLeaveIntent, setSelectedLayerId, shouldPromptBeforeLeavingDraft, writeCaseIdToUrl }: NavigationOptions) {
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
    resetWorkbenchLocalState()
    setActiveView('workbench')
  }

  function startNewDraft() {
    requestLeave({ type: 'new-draft' })
  }

  function openCaseInWorkbench(record: SealCaseRecord) {
    if (record.status === 'archived') {
      if (!canReeditCase(record)) {
        setError('仅支持编辑本人最近 3 条已完结的用印记录')
        return
      }
    } else if (!manualCaseCreationEnabled && record.source !== 'feishu') {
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
    writeCaseIdToUrl(record.source === 'feishu' || record.status === 'archived' ? record.id : '')
  }

  async function logoutToLoginImmediately() {
    if (loggingOut) return
    setLoggingOut(true)
    setLogoutError('')
    try {
      await revokePassAuthSession()
      clearShellSessionSnapshot()
      clearSealSessionCache()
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

  return { logoutToLoginImmediately, startNewDraft, openCaseInWorkbench, logoutToLogin, applyLeaveIntent, requestLeave, handleMobileNavigate, cancelDraftLeavePrompt, discardDraftAndLeave }
}
