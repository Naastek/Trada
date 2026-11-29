import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { ModuleKey } from '@trada/shared/moduleAccess'
import type { CapabilityEditorHandle } from './CapabilityPermissionEditor'
import { requestErrorMessage, getBusinessPermissions, getModuleAccessStatus, PassAuthApiError, setFormDeskCustomerPermissions, setFormDeskPagePermissions, setFormDeskRole, setStokaBusinessRole, setStokaCustomerScope, setStokaDefaultManagedCustomers, setStokaPagePermissions, setSealPagePermissions, setSealRole, setSealStatus, setRicherPagePermissions, setRicherRole, type CapabilityApp, type AccountWithGrants, type BusinessPermissions, type BusinessPermissionOverride, type FormDeskRole, type FormDeskBusinessPermissions, type ModuleAccessStatusResponse, type RicherBusinessPermissions, type RicherLocalStatus, type RicherRole, type SealBusinessPermissions, type SealLocalStatus, type StokaBusinessPermissions, type StokaLocalStatus, type StokaRole } from '../api'
import { saveDirtyModulePermissions } from './modulePermissionSavePlan'
import { useModulePermissionDraft } from './useModulePermissionDraft'
import type { ToastNotice } from '../components/toastEvents'
import { MODULE_OPTIONS } from './accountPermissionModel'
import { stokaLocalStatusLabel, richerLocalStatusLabel, richerRoleLabel, stokaRoleLabel, formDeskRoleLabel, sealRoleLabel } from './businessPermissionPresentation'
import { canEditBusinessModule, moduleData } from './businessPermissionAccess'
import { emptyPermissionOverride, normalizeOverride, pagePermissionsForRole, rolePermissionDetails, samePermissionOverride, sameStringSet } from './businessPermissionUtils'

export interface BusinessPermissionPanelProps {
  selectedModule?: ModuleKey

  account: AccountWithGrants
  onBusyChange: (busy: boolean) => void
  onDirtyChange: (dirty: boolean) => void
  onDirtyModulesChange?: (modules: ReadonlySet<ModuleKey>) => void
  onRegisterDiscardHandler?: (handler: ((key: ModuleKey) => boolean) | null) => void
  onRegisterSaveHandler: (handler: (() => Promise<boolean>) | null) => void
  onRoleSnapshot: (accountId: string, permissions: BusinessPermissions) => void
}

interface FormDeskPermissionDraft {
  customerIds: string[]
  role: FormDeskRole
  pageOverride: BusinessPermissionOverride
}

interface StokaPermissionDraft {
  role: StokaRole
  status: StokaLocalStatus
  customerScopeIds: string[]
  defaultManagedCustomerIds: string[]
  pageOverride: BusinessPermissionOverride
}

interface SealPermissionDraft {
  role: string
  status: SealLocalStatus
  pageOverride: BusinessPermissionOverride
}

interface RicherPermissionDraft {
  role: RicherRole
  status: RicherLocalStatus
  pageOverride: BusinessPermissionOverride
}

export function useBusinessPermissionPanel({
  account,
  selectedModule,
  onBusyChange,
  onDirtyChange,
  onDirtyModulesChange,
  onRegisterDiscardHandler,
  onRegisterSaveHandler,
  onRoleSnapshot,
}: BusinessPermissionPanelProps) {
  const [capabilityEditors, setCapabilityEditors] = useState<Partial<Record<CapabilityApp, CapabilityEditorHandle>>>({})
  const updateCapabilityEditor = useCallback((key: CapabilityApp, handle: CapabilityEditorHandle | null) => {
    setCapabilityEditors(current => { const next = { ...current }; if (handle) next[key] = handle; else delete next[key]; return next })
  }, [])
  const capabilityDirty = Object.values(capabilityEditors).some(editor => editor.dirty)
  const capabilityBusy = Object.values(capabilityEditors).some(editor => editor.busy)
  const [permissions, setPermissions] = useState<BusinessPermissions | null>(null)
  const [moduleAccessStatus, setModuleAccessStatus] = useState<ModuleAccessStatusResponse | null>(null)
  const [failedReads, setFailedReads] = useState(new Set<keyof BusinessPermissions>())
  const failedReadsRef = useRef(new Set<keyof BusinessPermissions>())
  const [moduleAccessMessage, setModuleAccessMessage] = useState('')
  const formDeskDraft = useModulePermissionDraft<FormDeskPermissionDraft>({ customerIds: [], role: 'user', pageOverride: emptyPermissionOverride() })
  const [formDeskConfirmation, setFormDeskConfirmation] = useState('')
  const [formDeskMessage, setFormDeskMessage] = useState<ToastNotice | null>(null)
  const stokaDraft = useModulePermissionDraft<StokaPermissionDraft>({ role: 'planner', status: 'active', customerScopeIds: [], defaultManagedCustomerIds: [], pageOverride: emptyPermissionOverride() })
  const [stokaConfirmation, setStokaConfirmation] = useState('')
  const [stokaMessage, setStokaMessage] = useState<ToastNotice | null>(null)
  const sealDraft = useModulePermissionDraft<SealPermissionDraft>({ role: 'operator', status: 'active', pageOverride: emptyPermissionOverride() })
  const [sealConfirmation, setSealConfirmation] = useState('')
  const [sealMessage, setSealMessage] = useState<ToastNotice | null>(null)
  const richerDraft = useModulePermissionDraft<RicherPermissionDraft>({ role: 'sales', status: 'active', pageOverride: emptyPermissionOverride() })
  const { replace: replaceFormDeskDraft, mergeSaved: mergeFormDeskSaved, reset: resetFormDeskDraft } = formDeskDraft
  const { replace: replaceStokaDraft, mergeSaved: mergeStokaSaved, reset: resetStokaDraft } = stokaDraft
  const { replace: replaceSealDraft, mergeSaved: mergeSealSaved, reset: resetSealDraft } = sealDraft
  const { replace: replaceRicherDraft, mergeSaved: mergeRicherSaved, reset: resetRicherDraft } = richerDraft
  const [richerConfirmation, setRicherConfirmation] = useState('')
  const [richerMessage, setRicherMessage] = useState<ToastNotice | null>(null)
  const [isLoading, setIsLoading] = useState(false)
  const [isSavingFormDesk, setIsSavingFormDesk] = useState(false)
  const [isSavingStoka, setIsSavingStoka] = useState(false)
  const [isSavingSeal, setIsSavingSeal] = useState(false)
  const [isSavingRicher, setIsSavingRicher] = useState(false)
  const [isReloadingPermissions, setIsReloadingPermissions] = useState(false)
  const [pendingVerification, setPendingVerification] = useState<ReadonlySet<ModuleKey>>(() => new Set())
  const pendingVerificationRef = useRef<Set<ModuleKey>>(new Set())
  const permissionSaveInFlightRef = useRef(false)
  const grantSnapshotRef = useRef({ accountId: account.id, fingerprint: '' })
  const selectedCustomerIds = formDeskDraft.draft.customerIds
  const savedCustomerIds = formDeskDraft.saved.customerIds
  const formDeskRole = formDeskDraft.draft.role
  const savedFormDeskRole = formDeskDraft.saved.role
  const formDeskPageOverride = formDeskDraft.draft.pageOverride
  const savedFormDeskPageOverride = formDeskDraft.saved.pageOverride
  const stokaRole = stokaDraft.draft.role
  const savedStokaRole = stokaDraft.saved.role
  const stokaStatus = stokaDraft.draft.status
  const savedStokaStatus = stokaDraft.saved.status
  const selectedStokaCustomerScopeIds = stokaDraft.draft.customerScopeIds
  const savedStokaCustomerScopeIds = stokaDraft.saved.customerScopeIds
  const selectedStokaDefaultManagedCustomerIds = stokaDraft.draft.defaultManagedCustomerIds
  const savedStokaDefaultManagedCustomerIds = stokaDraft.saved.defaultManagedCustomerIds
  const stokaPageOverride = stokaDraft.draft.pageOverride
  const savedStokaPageOverride = stokaDraft.saved.pageOverride
  const sealRole = sealDraft.draft.role
  const savedSealRole = sealDraft.saved.role
  const sealStatus = sealDraft.draft.status
  const savedSealStatus = sealDraft.saved.status
  const sealPageOverride = sealDraft.draft.pageOverride
  const savedSealPageOverride = sealDraft.saved.pageOverride
  const richerRole = richerDraft.draft.role
  const savedRicherRole = richerDraft.saved.role
  const richerStatus = richerDraft.draft.status
  const savedRicherStatus = richerDraft.saved.status
  const richerPageOverride = richerDraft.draft.pageOverride
  const savedRicherPageOverride = richerDraft.saved.pageOverride
  const setSelectedCustomerIds = (next: string[] | ((current: string[]) => string[])) => formDeskDraft.update((current) => ({ ...current, customerIds: typeof next === 'function' ? next(current.customerIds) : next }))
  const setFormDeskRoleDraft = (role: FormDeskRole) => formDeskDraft.update((current) => ({ ...current, role }))
  const setFormDeskPageOverride = (pageOverride: BusinessPermissionOverride) => formDeskDraft.update((current) => ({ ...current, pageOverride }))
  const setStokaRole = (role: StokaRole) => stokaDraft.update((current) => ({ ...current, role }))
  const setStokaStatus = (status: StokaLocalStatus) => stokaDraft.update((current) => ({ ...current, status }))
  const setSelectedStokaCustomerScopeIds = (next: string[] | ((current: string[]) => string[])) => stokaDraft.update((current) => ({ ...current, customerScopeIds: typeof next === 'function' ? next(current.customerScopeIds) : next }))
  const setSelectedStokaDefaultManagedCustomerIds = (next: string[] | ((current: string[]) => string[])) => stokaDraft.update((current) => ({ ...current, defaultManagedCustomerIds: typeof next === 'function' ? next(current.defaultManagedCustomerIds) : next }))
  const setStokaPageOverride = (pageOverride: BusinessPermissionOverride) => stokaDraft.update((current) => ({ ...current, pageOverride }))
  const setSealRoleDraft = (role: string) => sealDraft.update((current) => ({ ...current, role }))
  const setSealStatusDraft = (status: SealLocalStatus) => sealDraft.update((current) => ({ ...current, status }))
  const setSealPageOverride = (pageOverride: BusinessPermissionOverride) => sealDraft.update((current) => ({ ...current, pageOverride }))
  const setRicherRoleDraft = (role: RicherRole) => richerDraft.update((current) => ({ ...current, role }))
  const setRicherStatus = (status: RicherLocalStatus) => richerDraft.update((current) => ({ ...current, status }))
  const setRicherPageOverride = (pageOverride: BusinessPermissionOverride) => richerDraft.update((current) => ({ ...current, pageOverride }))
  const isSavingPermissions = isSavingFormDesk || isSavingStoka || isSavingSeal || isSavingRicher || isReloadingPermissions
  useEffect(() => {
    onBusyChange(isSavingPermissions || capabilityBusy)
    return () => onBusyChange(false)
  }, [isSavingPermissions, capabilityBusy, onBusyChange])
  const moduleGrantFingerprint = useMemo(
    () => account.grants.map((grant) => `${grant.moduleKey}:${grant.enabled}`).sort().join('|'),
    [account.grants],
  )

  const applyPermissionSnapshot = useCallback((
    response: BusinessPermissions,
    accessStatusResponse: ModuleAccessStatusResponse,
    savedModule?: keyof BusinessPermissions,
    preserveDrafts = false,
  ) => {
    for (const key of savedModule ? [savedModule] : ['formdesk', 'stoka', 'seal', 'richer'] as const) failedReadsRef.current.delete(key)
    setFailedReads(new Set(failedReadsRef.current))
    // Saving one app must leave other apps' drafts and comparison baselines intact.
    setPermissions((current) => savedModule && current ? { ...current, [savedModule]: response[savedModule] } : response)
    setModuleAccessStatus(current => ({ ...current, ...accessStatusResponse }))

    const formdesk = moduleData<FormDeskBusinessPermissions>(response.formdesk)
    const stoka = moduleData<StokaBusinessPermissions>(response.stoka)
    const seal = moduleData<SealBusinessPermissions>(response.seal)
    const richer = moduleData<RicherBusinessPermissions>(response.richer)

    const nextCustomerIds = formdesk?.profile?.customerIds ?? []
    const nextFormDeskRole: FormDeskRole = account.isPlatformAdmin ? 'admin' : formdesk?.pagePermissions?.role ?? formdesk?.profile?.role ?? 'user'
    const nextFormDeskPageOverride = normalizeOverride(formdesk?.pagePermissions?.overrides)
    const nextStokaRole: StokaRole = account.isPlatformAdmin ? 'admin' : stoka?.pagePermissions?.role ?? stoka?.profile?.role ?? 'planner'
    const nextStokaStatus = !account.isPlatformAdmin && stoka?.profile?.status === 'inactive' ? 'inactive' : 'active'
    const nextStokaCustomerScopeIds = stoka?.customerScope?.customerIds ?? stoka?.profile?.customerScope?.customerIds ?? []
    const nextStokaDefaultManagedCustomerIds = stoka?.profile?.defaultManagedCustomerIds ?? []
    const nextStokaPageOverride = normalizeOverride(stoka?.pagePermissions?.overrides ?? stoka?.profile?.modulePermissions.overrides)
    const nextSealRole = account.isPlatformAdmin ? 'admin' : seal?.pagePermissions?.role ?? seal?.profile?.role ?? 'operator'
    const nextSealStatus = account.isPlatformAdmin ? 'active' : seal?.profile?.status ?? 'active'
    const nextSealPageOverride = normalizeOverride(seal?.pagePermissions?.overrides)
    const nextRicherRole: RicherRole = account.isPlatformAdmin ? 'admin' : richer?.pagePermissions?.role ?? richer?.effectiveRole ?? richer?.profile?.role ?? 'sales'
    const nextRicherStatus = !account.isPlatformAdmin && richer?.profile?.status === 'inactive' ? 'inactive' : 'active'
    const nextRicherPageOverride = normalizeOverride(richer?.pagePermissions?.overrides)

    onRoleSnapshot(account.id, response)

    if (!savedModule || savedModule === 'formdesk') {
      (preserveDrafts ? mergeFormDeskSaved : replaceFormDeskDraft)({ customerIds: nextCustomerIds, role: nextFormDeskRole, pageOverride: nextFormDeskPageOverride })
    }
    if (!savedModule || savedModule === 'stoka') {
      (preserveDrafts ? mergeStokaSaved : replaceStokaDraft)({ role: nextStokaRole, status: nextStokaStatus, customerScopeIds: nextStokaCustomerScopeIds, defaultManagedCustomerIds: nextStokaDefaultManagedCustomerIds, pageOverride: nextStokaPageOverride })
    }
    if (!savedModule || savedModule === 'seal') {
      (preserveDrafts ? mergeSealSaved : replaceSealDraft)({ role: nextSealRole, status: nextSealStatus, pageOverride: nextSealPageOverride })
    }
    if (!savedModule || savedModule === 'richer') {
      (preserveDrafts ? mergeRicherSaved : replaceRicherDraft)({ role: nextRicherRole, status: nextRicherStatus, pageOverride: nextRicherPageOverride })
    }
  }, [account.id, account.isPlatformAdmin, mergeFormDeskSaved, mergeRicherSaved, mergeSealSaved, mergeStokaSaved, onRoleSnapshot, replaceFormDeskDraft, replaceRicherDraft, replaceSealDraft, replaceStokaDraft])

  const refreshPermissionSnapshot = useCallback(async (savedModule: keyof BusinessPermissions) => {
    const [response, accessStatusResponse] = await Promise.all([
      getBusinessPermissions(account.id, savedModule),
      getModuleAccessStatus(account.id, savedModule),
    ])

    const savedResult = response[savedModule]
    if (!savedResult || !savedResult.ok) {
      throw new PassAuthApiError(503, { message: '暂时无法核对该 App 的实际权限，请重新读取后确认。' }, false)
    }
    applyPermissionSnapshot(response, accessStatusResponse, savedModule)
    setModuleAccessMessage('')
  }, [account.id, applyPermissionSnapshot])

  async function reloadSavedModule(moduleKey: keyof BusinessPermissions, onMessage: (notice: ToastNotice) => void) {
    if (permissionSaveInFlightRef.current) return
    permissionSaveInFlightRef.current = true
    setIsReloadingPermissions(true)
    try {
      await refreshPermissionSnapshot(moduleKey)
      pendingVerificationRef.current.delete(moduleKey as ModuleKey)
      setPendingVerification(new Set(pendingVerificationRef.current))
      onMessage({ message: '已重新读取该 App 的实际权限', tone: 'success' })
    } catch (error) {
      onMessage({ message: requestErrorMessage(error, '无法读取该 App 的实际权限'), tone: 'error' })
    } finally {
      permissionSaveInFlightRef.current = false
      setIsReloadingPermissions(false)
    }
  }

  const markPendingVerification = useCallback((key: ModuleKey, error: unknown, completedWrite: boolean) => {
    if (!completedWrite && error instanceof PassAuthApiError && error.committed === false && error.retryable === true) return
    pendingVerificationRef.current.add(key)
    setPendingVerification(new Set(pendingVerificationRef.current))
  }, [])

  useEffect(() => {
    failedReadsRef.current.clear(); setFailedReads(new Set())
    setPermissions(null); setModuleAccessStatus(null); setModuleAccessMessage('')
    resetFormDeskDraft(); resetStokaDraft(); resetSealDraft(); resetRicherDraft()
    setFormDeskConfirmation(''); setStokaConfirmation(''); setSealConfirmation(''); setRicherConfirmation('')
    setFormDeskMessage(null); setStokaMessage(null); setSealMessage(null); setRicherMessage(null)
    pendingVerificationRef.current.clear(); setPendingVerification(new Set())
  }, [account.id, resetFormDeskDraft, resetRicherDraft, resetSealDraft, resetStokaDraft])

  useEffect(() => {
    let current = true
    const key = selectedModule && ['formdesk', 'stoka', 'seal', 'richer'].includes(selectedModule) ? selectedModule as keyof BusinessPermissions : undefined
    setModuleAccessMessage('')
    if (selectedModule && !key) { setIsLoading(false); return }
    setIsLoading(true)
    void Promise.all([getBusinessPermissions(account.id, key), getModuleAccessStatus(account.id, key)]).then(([response, status]) => {
      if (current) applyPermissionSnapshot(response, status, key, true)
    }).catch((error: unknown) => {
      if (current) { for (const failed of key ? [key] : ['formdesk', 'stoka', 'seal', 'richer'] as const) failedReadsRef.current.add(failed); setFailedReads(new Set(failedReadsRef.current)); setModuleAccessMessage(requestErrorMessage(error, '业务权限暂不可用')) }
    }).finally(() => { if (current) setIsLoading(false) })
    return () => { current = false }
  }, [account.id, account.status, selectedModule, applyPermissionSnapshot])

  useEffect(() => {
    const previous = grantSnapshotRef.current
    grantSnapshotRef.current = { accountId: account.id, fingerprint: moduleGrantFingerprint }
    if (previous.accountId !== account.id || !previous.fingerprint || previous.fingerprint === moduleGrantFingerprint) return
    const key = selectedModule && ['formdesk', 'stoka', 'seal', 'richer'].includes(selectedModule) ? selectedModule as keyof BusinessPermissions : undefined
    if (selectedModule && !key) return
    let current = true
    void Promise.all([getBusinessPermissions(account.id, key), getModuleAccessStatus(account.id, key)]).then(([response, status]) => {
      if (current) applyPermissionSnapshot(response, status, key, true)
    }).catch((error: unknown) => {
      if (current) { for (const failed of key ? [key] : ['formdesk', 'stoka', 'seal', 'richer'] as const) failedReadsRef.current.add(failed); setFailedReads(new Set(failedReadsRef.current)); setModuleAccessMessage(requestErrorMessage(error, '业务权限暂不可用')) }
    })
    return () => { current = false }
  }, [account.id, applyPermissionSnapshot, moduleGrantFingerprint, selectedModule])

  function toggleCustomer(customerId: string, enabled: boolean) {
    setSelectedCustomerIds((currentIds) => {
      if (enabled) {
        return currentIds.includes(customerId) ? currentIds : [...currentIds, customerId]
      }

      return currentIds.filter((currentId) => currentId !== customerId)
    })
  }

  function toggleStokaDefaultManagedCustomer(customerId: string, enabled: boolean) {
    setSelectedStokaDefaultManagedCustomerIds((currentIds) => {
      if (enabled) {
        return currentIds.includes(customerId) ? currentIds : [...currentIds, customerId]
      }

      return currentIds.filter((currentId) => currentId !== customerId)
    })
  }

  function toggleStokaCustomerScope(customerId: string, enabled: boolean) {
    setSelectedStokaCustomerScopeIds((currentIds) => {
      if (enabled) {
        return currentIds.includes(customerId) ? currentIds : [...currentIds, customerId]
      }

      return currentIds.filter((currentId) => currentId !== customerId)
    })
  }

  const saveFormDeskCustomerAccess = useCallback(async () => {
    if (failedReadsRef.current.has('formdesk') || pendingVerificationRef.current.has('formdesk')) return false
    if (formDeskConfirmation !== account.username) {
      setFormDeskMessage({ message: `请输入 ${account.username} 确认`, tone: 'error' })
      return false
    }

    if (permissionSaveInFlightRef.current) return false
    permissionSaveInFlightRef.current = true
    setIsSavingFormDesk(true)
    setFormDeskMessage(null)
    let completedWrite = false

    try {
      const formdesk = moduleData<FormDeskBusinessPermissions>(permissions?.formdesk)
      const pagePermissions = formdesk?.pagePermissions
      const roleChanged = formDeskRole !== savedFormDeskRole
      const customersChanged = !sameStringSet(selectedCustomerIds, savedCustomerIds)
      const pagePermissionsChanged = Boolean(pagePermissions) && !samePermissionOverride(formDeskPageOverride, savedFormDeskPageOverride)

      if (!roleChanged && !customersChanged && !pagePermissionsChanged) {
        setFormDeskConfirmation('')
        setFormDeskMessage({ message: 'FormDesk 权限没有变化', tone: 'info' })
        return true
      }

      if (roleChanged) {
        await setFormDeskRole(account.id, formDeskRole, formDeskConfirmation)
        completedWrite = true
      }

      if (customersChanged) {
        await setFormDeskCustomerPermissions(account.id, selectedCustomerIds, formDeskConfirmation)
        completedWrite = true
      }

      if (pagePermissionsChanged) {
        await setFormDeskPagePermissions(
          account.id,
          formDeskPageOverride.allow,
          formDeskPageOverride.deny,
          formDeskConfirmation,
        )
        completedWrite = true
      }

      await refreshPermissionSnapshot('formdesk')
      setFormDeskConfirmation('')
      setFormDeskMessage({ message: 'FormDesk 权限已保存', tone: 'success' })
      return true
    } catch (error) {
      markPendingVerification('formdesk', error, completedWrite)
      setFormDeskMessage({ message: requestErrorMessage(error, 'FormDesk 权限更新失败'), tone: 'error' })
      return false
    } finally {
      permissionSaveInFlightRef.current = false
      setIsSavingFormDesk(false)
    }
  }, [
    account.id,
    account.username,
    formDeskConfirmation,
    formDeskPageOverride,
    formDeskRole,
    markPendingVerification,
    permissions,
    refreshPermissionSnapshot,
    savedCustomerIds,
    savedFormDeskPageOverride,
    savedFormDeskRole,
    selectedCustomerIds,
  ])

  const saveStokaBusinessPermissions = useCallback(async () => {
    if (failedReadsRef.current.has('stoka') || pendingVerificationRef.current.has('stoka')) return false
    if (stokaConfirmation !== account.username) {
      setStokaMessage({ message: `请输入 ${account.username} 确认`, tone: 'error' })
      return false
    }

    if (permissionSaveInFlightRef.current) return false
    permissionSaveInFlightRef.current = true
    setIsSavingStoka(true)
    setStokaMessage(null)
    let completedWrite = false

    try {
      const stoka = moduleData<StokaBusinessPermissions>(permissions?.stoka)
      const pagePermissions = stoka?.pagePermissions
      const roleChanged = stokaRole !== savedStokaRole || stokaStatus !== savedStokaStatus
      const customerScopeChanged = !sameStringSet(selectedStokaCustomerScopeIds, savedStokaCustomerScopeIds)
      const defaultManagedChanged = !sameStringSet(
        selectedStokaDefaultManagedCustomerIds,
        savedStokaDefaultManagedCustomerIds,
      )
      const pagePermissionsChanged = Boolean(pagePermissions) && !samePermissionOverride(stokaPageOverride, savedStokaPageOverride)

      if (!roleChanged && !customerScopeChanged && !defaultManagedChanged && !pagePermissionsChanged) {
        setStokaConfirmation('')
        setStokaMessage({ message: 'Stoka 权限没有变化', tone: 'info' })
        return true
      }

      if (roleChanged) {
        await setStokaBusinessRole(account.id, stokaRole, stokaStatus, stokaConfirmation)
        completedWrite = true
      }

      if (customerScopeChanged) {
        await setStokaCustomerScope(account.id, selectedStokaCustomerScopeIds, stokaConfirmation)
        completedWrite = true
      }

      if (defaultManagedChanged) {
        await setStokaDefaultManagedCustomers(
          account.id,
          selectedStokaDefaultManagedCustomerIds,
          stokaConfirmation,
        )
        completedWrite = true
      }

      if (pagePermissionsChanged) {
        await setStokaPagePermissions(
          account.id,
          stokaPageOverride.allow,
          stokaPageOverride.deny,
          stokaConfirmation,
        )
        completedWrite = true
      }

      await refreshPermissionSnapshot('stoka')
      setStokaConfirmation('')
      setStokaMessage({ message: 'Stoka 权限已保存', tone: 'success' })
      return true
    } catch (error) {
      markPendingVerification('stoka', error, completedWrite)
      setStokaMessage({ message: requestErrorMessage(error, 'Stoka 权限更新失败'), tone: 'error' })
      return false
    } finally {
      permissionSaveInFlightRef.current = false
      setIsSavingStoka(false)
    }
  }, [
    account.id,
    account.username,
    markPendingVerification,
    permissions,
    refreshPermissionSnapshot,
    savedStokaDefaultManagedCustomerIds,
    savedStokaCustomerScopeIds,
    savedStokaPageOverride,
    savedStokaRole,
    savedStokaStatus,
    selectedStokaDefaultManagedCustomerIds,
    selectedStokaCustomerScopeIds,
    stokaPageOverride,
    stokaConfirmation,
    stokaRole,
    stokaStatus,
  ])

  const saveSealBusinessPermissions = useCallback(async () => {
    if (failedReadsRef.current.has('seal') || pendingVerificationRef.current.has('seal')) return false
    if (sealConfirmation !== account.username) {
      setSealMessage({ message: `请输入 ${account.username} 确认`, tone: 'error' })
      return false
    }

    if (permissionSaveInFlightRef.current) return false
    permissionSaveInFlightRef.current = true
    setIsSavingSeal(true)
    setSealMessage(null)
    let completedWrite = false

    try {
      const seal = moduleData<SealBusinessPermissions>(permissions?.seal)
      const pagePermissions = seal?.pagePermissions
      const roleChanged = sealRole !== savedSealRole
      const statusChanged = sealStatus !== savedSealStatus
      const pagePermissionsChanged = Boolean(pagePermissions) && !samePermissionOverride(sealPageOverride, savedSealPageOverride)

      if (!roleChanged && !statusChanged && !pagePermissionsChanged) {
        setSealConfirmation('')
        setSealMessage({ message: 'Seal 权限没有变化', tone: 'info' })
        return true
      }

      if (roleChanged) {
        await setSealRole(account.id, sealRole, sealConfirmation)
        completedWrite = true
      }

      if (statusChanged) {
        await setSealStatus(account.id, sealStatus, sealConfirmation)
        completedWrite = true
      }

      if (pagePermissionsChanged) {
        await setSealPagePermissions(
          account.id,
          sealPageOverride.allow,
          sealPageOverride.deny,
          sealConfirmation,
        )
        completedWrite = true
      }

      await refreshPermissionSnapshot('seal')
      setSealConfirmation('')
      setSealMessage({ message: 'Seal 权限已保存', tone: 'success' })
      return true
    } catch (error) {
      markPendingVerification('seal', error, completedWrite)
      setSealMessage({ message: requestErrorMessage(error, 'Seal 权限更新失败'), tone: 'error' })
      return false
    } finally {
      permissionSaveInFlightRef.current = false
      setIsSavingSeal(false)
    }
  }, [
    account.id,
    account.username,
    markPendingVerification,
    permissions,
    refreshPermissionSnapshot,
    savedSealPageOverride,
    savedSealRole,
    savedSealStatus,
    sealConfirmation,
    sealPageOverride,
    sealRole,
    sealStatus,
  ])

  const saveRicherBusinessPermissions = useCallback(async () => {
    if (failedReadsRef.current.has('richer') || pendingVerificationRef.current.has('richer')) return false
    if (richerConfirmation !== account.username) {
      setRicherMessage({ message: `请输入 ${account.username} 确认`, tone: 'error' })
      return false
    }

    if (permissionSaveInFlightRef.current) return false
    permissionSaveInFlightRef.current = true
    setIsSavingRicher(true)
    setRicherMessage(null)
    let completedWrite = false

    try {
      const richer = moduleData<RicherBusinessPermissions>(permissions?.richer)
      const roleChanged = richerRole !== savedRicherRole || richerStatus !== savedRicherStatus
      const pagePermissionsChanged = Boolean(richer?.pagePermissions)
        && !samePermissionOverride(richerPageOverride, savedRicherPageOverride)

      if (!roleChanged && !pagePermissionsChanged) {
        setRicherConfirmation('')
        setRicherMessage({ message: '管理会计权限没有变化', tone: 'info' })
        return true
      }

      if (roleChanged) {
        await setRicherRole(account.id, richerRole, richerStatus, richerConfirmation)
        completedWrite = true
      }

      if (pagePermissionsChanged) {
        await setRicherPagePermissions(
          account.id,
          richerPageOverride.allow,
          richerPageOverride.deny,
          richerConfirmation,
        )
        completedWrite = true
      }

      await refreshPermissionSnapshot('richer')
      setRicherConfirmation('')
      setRicherMessage({ message: '管理会计权限已保存', tone: 'success' })
      return true
    } catch (error) {
      markPendingVerification('richer', error, completedWrite)
      setRicherMessage({ message: requestErrorMessage(error, '管理会计权限更新失败'), tone: 'error' })
      return false
    } finally {
      permissionSaveInFlightRef.current = false
      setIsSavingRicher(false)
    }
  }, [
    account.id,
    account.username,
    markPendingVerification,
    permissions,
    refreshPermissionSnapshot,
    richerConfirmation,
    richerPageOverride,
    richerRole,
    richerStatus,
    savedRicherPageOverride,
    savedRicherRole,
    savedRicherStatus,
  ])

  const formDeskPermissions = moduleData<FormDeskBusinessPermissions>(permissions?.formdesk)
  const stokaPermissions = moduleData<StokaBusinessPermissions>(permissions?.stoka)
  const sealPermissions = moduleData<SealBusinessPermissions>(permissions?.seal)
  const richerPermissions = moduleData<RicherBusinessPermissions>(permissions?.richer)
  const formDeskProfile = formDeskPermissions?.profile ?? null
  const stokaProfile = stokaPermissions?.profile ?? null
  const sealProfile = sealPermissions?.profile ?? null
  const richerProfile = richerPermissions?.profile ?? null
  const formDeskPagePermissions = pagePermissionsForRole(
    formDeskPermissions?.pagePermissions,
    account.isPlatformAdmin ? 'admin' : formDeskRole,
    formDeskPermissions?.rolePermissionDefaults,
  ) ?? null
  const stokaPagePermissions = pagePermissionsForRole(
    stokaPermissions?.pagePermissions,
    account.isPlatformAdmin ? 'admin' : stokaRole,
    stokaPermissions?.rolePermissionDefaults,
  ) ?? null
  const sealPagePermissions = pagePermissionsForRole(
    sealPermissions?.pagePermissions,
    account.isPlatformAdmin ? 'admin' : sealRole,
    sealPermissions?.rolePermissionDefaults,
  ) ?? null
  const richerPagePermissions = pagePermissionsForRole(
    richerPermissions?.pagePermissions,
    account.isPlatformAdmin ? 'admin' : richerRole,
    richerPermissions?.rolePermissionDefaults,
  ) ?? null
  const stokaCustomerScope = stokaPermissions?.customerScope ?? stokaProfile?.customerScope ?? null
  const formDeskLocked = pendingVerification.has('formdesk') || !canEditBusinessModule(account, 'formdesk', formDeskProfile) || formDeskPagePermissions?.locked === true
  const stokaLocked = pendingVerification.has('stoka') || !canEditBusinessModule(account, 'stoka', stokaProfile) || stokaPagePermissions?.locked === true || stokaCustomerScope?.locked === true
  const sealLocked = pendingVerification.has('seal') || !canEditBusinessModule(account, 'seal', sealProfile) || sealPagePermissions?.locked === true
  const richerLocked = pendingVerification.has('richer') || !canEditBusinessModule(account, 'richer', richerProfile)
  const stokaRolePermissionDetails = rolePermissionDetails(stokaPermissions, stokaRole)
  const formDeskDirty = pendingVerification.has('formdesk') || !formDeskLocked && Boolean(formDeskProfile || formDeskPagePermissions) && (
    (Boolean(formDeskProfile) && (formDeskRole !== savedFormDeskRole || !sameStringSet(selectedCustomerIds, savedCustomerIds))) ||
    (Boolean(formDeskPagePermissions) && !samePermissionOverride(formDeskPageOverride, savedFormDeskPageOverride))
  )
  const stokaDirty = pendingVerification.has('stoka') || !stokaLocked && Boolean(stokaProfile || stokaPagePermissions || stokaCustomerScope) && (
    (Boolean(stokaProfile) && (
      stokaRole !== savedStokaRole ||
      stokaStatus !== savedStokaStatus ||
      !sameStringSet(selectedStokaDefaultManagedCustomerIds, savedStokaDefaultManagedCustomerIds)
    )) ||
    (Boolean(stokaCustomerScope) && !sameStringSet(selectedStokaCustomerScopeIds, savedStokaCustomerScopeIds)) ||
    (Boolean(stokaPagePermissions) && !samePermissionOverride(stokaPageOverride, savedStokaPageOverride))
  )
  const sealDirty = pendingVerification.has('seal') || !sealLocked && Boolean(sealProfile || sealPagePermissions) && (
    (Boolean(sealProfile) && (sealRole !== savedSealRole || sealStatus !== savedSealStatus)) ||
    (Boolean(sealPagePermissions) && !samePermissionOverride(sealPageOverride, savedSealPageOverride))
  )
  const richerDirty = pendingVerification.has('richer') || !richerLocked && Boolean(richerProfile || richerPagePermissions) && (
    (Boolean(richerProfile) && (richerRole !== savedRicherRole || richerStatus !== savedRicherStatus)) ||
    (Boolean(richerPagePermissions) && !samePermissionOverride(richerPageOverride, savedRicherPageOverride))
  )
  const formDeskAccessStatus = moduleAccessStatus?.formdesk
  const stokaAccessStatus = moduleAccessStatus?.stoka
  const sealAccessStatus = moduleAccessStatus?.seal
  const richerAccessStatus = moduleAccessStatus?.richer
  const openModuleCount = moduleAccessStatus
    ? MODULE_OPTIONS.filter((module) => moduleAccessStatus[module.key]?.canOpen).length
    : null
  const formDeskCustomerTotal = (formDeskPermissions?.customers ?? []).length
  const stokaCustomerTotal = (stokaPermissions?.customers ?? []).length
  const formDeskCustomerSummary = formDeskProfile ? `${selectedCustomerIds.length}/${formDeskCustomerTotal}` : '未初始化'
  const currentFormDeskRoleLabel = formDeskPagePermissions?.roleLabel ?? formDeskRoleLabel(formDeskRole)
  const currentStokaRoleLabel = stokaPagePermissions?.roleLabel ?? stokaRoleLabel(stokaRole)
  const currentSealRoleLabel = sealPagePermissions?.roleLabel ?? sealRoleLabel(sealRole)
  const currentRicherRoleLabel = richerPagePermissions?.roleLabel ?? richerRoleLabel(richerRole)
  const stokaSummary = stokaProfile ? `${currentStokaRoleLabel}（${stokaLocalStatusLabel(stokaStatus)}）` : '未初始化'
  const stokaCustomerScopeSummary = stokaCustomerScope
    ? (selectedStokaCustomerScopeIds.length > 0 ? `${selectedStokaCustomerScopeIds.length}/${stokaCustomerTotal}` : '全部客户')
    : '未初始化'
  const stokaDefaultCustomerSummary = stokaProfile
    ? `${selectedStokaDefaultManagedCustomerIds.length}/${stokaCustomerTotal}`
    : '未初始化'
  const sealSummary = sealProfile ? `${currentSealRoleLabel}（${sealStatus === 'inactive' ? '本地停用' : '启用'}）` : '未初始化'
  const richerSummary = richerProfile ? `${currentRicherRoleLabel}（${richerLocalStatusLabel(richerStatus)}）` : '未初始化'

  useEffect(() => {
    onDirtyChange(formDeskDirty || stokaDirty || sealDirty || richerDirty || capabilityDirty)
  }, [formDeskDirty, onDirtyChange, richerDirty, sealDirty, stokaDirty, capabilityDirty])

  useEffect(() => {
    onDirtyModulesChange?.(new Set<ModuleKey>([
      ...(formDeskDirty ? ['formdesk' as const] : []),
      ...(stokaDirty ? ['stoka' as const] : []),
      ...(sealDirty ? ['seal' as const] : []),
      ...(richerDirty ? ['richer' as const] : []),
      ...Object.entries(capabilityEditors).filter(([, editor]) => editor.dirty).map(([key]) => key as ModuleKey),
    ]))
  }, [formDeskDirty, onDirtyModulesChange, richerDirty, sealDirty, stokaDirty, capabilityEditors])

  useEffect(() => {
    onRegisterDiscardHandler?.((key) => {
      if (pendingVerificationRef.current.has(key)) return false
      const capability = capabilityEditors[key as CapabilityApp]
      if (capability) return capability.discard()
      if (key === 'formdesk') replaceFormDeskDraft(formDeskDraft.saved)
      if (key === 'stoka') replaceStokaDraft(stokaDraft.saved)
      if (key === 'seal') replaceSealDraft(sealDraft.saved)
      if (key === 'richer') replaceRicherDraft(richerDraft.saved)
      return true
    })
    return () => onRegisterDiscardHandler?.(null)
  }, [capabilityEditors, formDeskDraft.saved, onRegisterDiscardHandler, replaceFormDeskDraft, replaceRicherDraft, replaceSealDraft, replaceStokaDraft, richerDraft.saved, sealDraft.saved, stokaDraft.saved])

  useEffect(() => {
    onRegisterSaveHandler(async () => {
      if (pendingVerificationRef.current.size > 0) return false
      return saveDirtyModulePermissions([
        { dirty: formDeskDirty, save: saveFormDeskCustomerAccess },
        { dirty: stokaDirty, save: saveStokaBusinessPermissions },
        { dirty: sealDirty, save: saveSealBusinessPermissions },
        { dirty: richerDirty, save: saveRicherBusinessPermissions },
        ...Object.values(capabilityEditors).map(editor => ({ dirty: editor.dirty, save: editor.save })),
      ])
    })

    return () => onRegisterSaveHandler(null)
  }, [
    formDeskDirty,
    onRegisterSaveHandler,
    capabilityEditors,
    saveFormDeskCustomerAccess,
    saveSealBusinessPermissions,
    saveRicherBusinessPermissions,
    saveStokaBusinessPermissions,
    sealDirty,
    stokaDirty,
    richerDirty,
  ])

  return {
    currentFormDeskRoleLabel,
    currentRicherRoleLabel,
    currentSealRoleLabel,
    currentStokaRoleLabel,
    failedReads,
    formDeskAccessStatus,
    formDeskConfirmation,
    formDeskCustomerSummary,
    formDeskDirty,
    formDeskDraft,
    formDeskLocked,
    formDeskMessage,
    formDeskPageOverride,
    formDeskPagePermissions,
    formDeskPermissions,
    formDeskProfile,
    formDeskRole,
    isLoading,
    isSavingFormDesk,
    isSavingPermissions,
    isSavingRicher,
    isSavingSeal,
    isSavingStoka,
    moduleAccessMessage,
    moduleAccessStatus,
    openModuleCount,
    pendingVerification,
    permissions,
    reloadSavedModule,
    replaceFormDeskDraft,
    replaceRicherDraft,
    replaceSealDraft,
    replaceStokaDraft,
    richerAccessStatus,
    richerConfirmation,
    richerDirty,
    richerDraft,
    richerLocked,
    richerMessage,
    richerPageOverride,
    richerPagePermissions,
    richerPermissions,
    richerProfile,
    richerRole,
    richerStatus,
    richerSummary,
    saveFormDeskCustomerAccess,
    saveRicherBusinessPermissions,
    saveSealBusinessPermissions,
    saveStokaBusinessPermissions,
    sealAccessStatus,
    sealConfirmation,
    sealDirty,
    sealDraft,
    sealLocked,
    sealMessage,
    sealPageOverride,
    sealPagePermissions,
    sealPermissions,
    sealProfile,
    sealRole,
    sealStatus,
    sealSummary,
    selectedCustomerIds,
    selectedStokaCustomerScopeIds,
    selectedStokaDefaultManagedCustomerIds,
    setFormDeskConfirmation,
    setFormDeskMessage,
    setFormDeskPageOverride,
    setFormDeskRoleDraft,
    setRicherConfirmation,
    setRicherMessage,
    setRicherPageOverride,
    setRicherRoleDraft,
    setRicherStatus,
    setSealConfirmation,
    setSealMessage,
    setSealPageOverride,
    setSealRoleDraft,
    setSealStatusDraft,
    setStokaConfirmation,
    setStokaMessage,
    setStokaPageOverride,
    setStokaRole,
    setStokaStatus,
    stokaAccessStatus,
    stokaConfirmation,
    stokaCustomerScope,
    stokaCustomerScopeSummary,
    stokaDefaultCustomerSummary,
    stokaDirty,
    stokaDraft,
    stokaLocked,
    stokaMessage,
    stokaPageOverride,
    stokaPagePermissions,
    stokaPermissions,
    stokaProfile,
    stokaRole,
    stokaRolePermissionDetails,
    stokaStatus,
    stokaSummary,
    toggleCustomer,
    toggleStokaCustomerScope,
    toggleStokaDefaultManagedCustomer,
    updateCapabilityEditor,
  }
}
