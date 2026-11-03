import { CapabilityPermissionEditor, type CapabilityEditorHandle } from './CapabilityPermissionEditor'
import type { CapabilityApp } from '../api'
import { ScrollArea } from '@trada/ui/scrollArea'
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react"
import { type ModuleKey } from "@trada/shared/moduleAccess"
import { getTradaApp } from "@trada/shared/appManifest"
import { Button } from "@trada/ui/controls"
import { Checkbox } from "@trada/ui/checkbox"
import { SelectField } from "@trada/ui/form"
import { RadioGroup } from "@trada/ui/radio"
import { EmptyState, ErrorState, LoadingState, SuccessState } from "@trada/ui/states"
import { getBusinessPermissions, getModuleAccessStatus, PassAuthApiError, setFormDeskCustomerPermissions, setFormDeskPagePermissions, setFormDeskRole, setStokaBusinessRole, setStokaCustomerScope, setStokaDefaultManagedCustomers, setStokaPagePermissions, setSealPagePermissions, setSealRole, setSealStatus, setRicherPagePermissions, setRicherRole, type AppPagePermissionState, type AppRolePermissionDefault, type BusinessPermissionCatalogItem, type BusinessPermissionOverride, type AccountWithGrants, type BusinessPermissions, type FormDeskRole, type FormDeskBusinessPermissions, type ModuleAccessStatusResponse, type RicherBusinessPermissions, type RicherLocalStatus, type RicherRole, type SealBusinessPermissions, type SealLocalStatus, type StokaBusinessPermissions, type StokaLocalStatus, type StokaRole, type StokaRolePermissionItem } from "../api"
import { ToastMessage } from "../components/Toast"
import { saveDirtyModulePermissions } from "./modulePermissionSavePlan"
import { useModulePermissionDraft } from "./useModulePermissionDraft"
import { MODULE_OPTIONS, moduleDefaultRoleLabel } from "./accountPermissionModel"
import { STOKA_ROLE_OPTIONS, FORMDESK_ROLE_OPTIONS, SEAL_ROLE_OPTIONS, RICHER_ROLE_OPTIONS, stokaLocalStatusLabel, richerLocalStatusLabel, richerRoleLabel, stokaRoleLabel, formDeskRoleLabel, sealRoleLabel, stokaRoleDescription } from "./businessPermissionPresentation"
import { FixedCapabilityConditions, ModuleUnavailableState } from "./businessPermissionStatus"
import { canEditBusinessModule, moduleAccessFollowUp, moduleAccessPillClass, moduleAccessPillLabel, moduleAccessReason, moduleData, moduleDataScopeSummary } from "./businessPermissionAccess"
const RICHER_BRAND = getTradaApp('richer').label
const FOLIO_BRAND = getTradaApp('folio').label
const BUTTERCHECK_BRAND = getTradaApp('buttercheck').label
function sameStringSet(left: string[], right: string[]) {
  if (left.length !== right.length) return false
  const normalizedLeft = [...left].sort()
  const normalizedRight = [...right].sort()

  return normalizedLeft.every((value, index) => value === normalizedRight[index])
}

function emptyPermissionOverride(): BusinessPermissionOverride {
  return { allow: [], deny: [] }
}

function normalizeOverride(overrides: BusinessPermissionOverride | null | undefined): BusinessPermissionOverride {
  return {
    allow: [...new Set(overrides?.allow ?? [])],
    deny: [...new Set(overrides?.deny ?? [])],
  }
}

function samePermissionOverride(left: BusinessPermissionOverride, right: BusinessPermissionOverride) {
  return sameStringSet(left.allow, right.allow) && sameStringSet(left.deny, right.deny)
}

function orderedPermissionItems(
  catalog: BusinessPermissionCatalogItem[],
  keys: string[],
): BusinessPermissionCatalogItem[] {
  const keySet = new Set(keys)
  const fromCatalog = catalog.filter((item) => keySet.has(item.key))
  const catalogKeys = new Set(fromCatalog.map((item) => item.key))
  const missingItems = keys
    .filter((key) => !catalogKeys.has(key))
    .map((key) => ({ key, label: key, group: '其它' }))

  return [...fromCatalog, ...missingItems]
}

function effectivePermissionKeys(
  pagePermissions: AppPagePermissionState | null | undefined,
  overrides: BusinessPermissionOverride,
) {
  if (!pagePermissions) return []
  if (pagePermissions.locked) return pagePermissions.effectivePermissionKeys

  const denyKeys = new Set(overrides.deny)
  const effective = new Set(pagePermissions.roleDefaultPermissionKeys)

  for (const key of overrides.allow) {
    effective.add(key)
  }

  for (const key of denyKeys) {
    effective.delete(key)
  }

  return orderedPermissionItems(pagePermissions.catalog, [...effective]).map((item) => item.key)
}

function pagePermissionEffectiveLabels(
  pagePermissions: AppPagePermissionState | null | undefined,
  overrides: BusinessPermissionOverride,
) {
  if (!pagePermissions) return '未返回'

  const labels = orderedPermissionItems(
    pagePermissions.catalog,
    effectivePermissionKeys(pagePermissions, overrides),
  ).map((item) => item.label)

  return labels.length > 0 ? labels.join('、') : '无'
}

function pagePermissionGroupEntries(catalog: BusinessPermissionCatalogItem[]) {
  const groups = new Map<string, BusinessPermissionCatalogItem[]>()

  for (const item of catalog) {
    const group = item.group || '未分组'
    groups.set(group, [...(groups.get(group) ?? []), item])
  }

  return [...groups.entries()]
}

function updateEffectivePermission(
  currentOverride: BusinessPermissionOverride,
  key: string,
  enabled: boolean,
  enabledByRole: boolean,
) {
  const next = normalizeOverride(currentOverride)

  next.allow = next.allow.filter((currentKey) => currentKey !== key)
  next.deny = next.deny.filter((currentKey) => currentKey !== key)

  if (enabled !== enabledByRole) {
    const effect = enabled ? 'allow' : 'deny'
    next[effect] = [...next[effect], key]
  }

  return next
}

function pagePermissionsForRole<Role extends string>(
  pagePermissions: AppPagePermissionState<Role> | null | undefined,
  role: Role,
  rolePermissionDefaults: AppRolePermissionDefault<Role>[] | null | undefined,
) {
  if (!pagePermissions || pagePermissions.locked || pagePermissions.role === role) {
    return pagePermissions
  }

  const roleDefaults = rolePermissionDefaults?.find((item) => item.role === role)
  if (!roleDefaults) {
    return undefined
  }

  return {
    ...pagePermissions,
    role,
    roleLabel: roleDefaults.label,
    roleDefaultPermissionKeys: roleDefaults.defaultPermissionKeys,
  }
}

function rolePermissionDetails(
  permissions: StokaBusinessPermissions | null,
  role: StokaRole,
): StokaRolePermissionItem[] {
  const roleSet = (permissions?.rolePermissions ?? []).find((permissionSet) => permissionSet.role === role)

  if (roleSet) {
    return roleSet.permissions
  }

  const profile = permissions?.profile
  return profile?.modulePermissions.role === role ? profile.modulePermissions.permissions : []
}

function moduleErrorMessage(result: BusinessPermissions[keyof BusinessPermissions] | null | undefined) {
  return result && !result.ok ? result.error.message : ''
}

interface BusinessPermissionPanelProps {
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

interface RoleChecklistOption<Role extends string> {
  value: Role
  label: string
  description: string
}

interface RoleChecklistProps<Role extends string> {
  moduleLabel: string
  value: Role
  options: RoleChecklistOption<Role>[]
  rolePermissionDefaults?: AppRolePermissionDefault<Role>[]
  disabled?: boolean
  onChange: (role: Role) => void
}

function RoleChecklist<Role extends string>({
  moduleLabel,
  value,
  options,
  rolePermissionDefaults = [],
  disabled = false,
  onChange,
}: RoleChecklistProps<Role>) {
  const noteId = useId()
  return (
    <section className="role-checklist" aria-describedby={noteId} aria-label={`${moduleLabel} 角色`}>
      <RadioGroup
        ariaLabel={`${moduleLabel} 角色`}
        ariaDescribedBy={noteId}
        columns={2}
        disabled={disabled}
        options={options.map((option) => ({
          value: option.value,
          label: rolePermissionDefaults.find((item) => item.role === option.value)?.label || option.label,
          description: option.description,
          meta: (() => {
            const role = rolePermissionDefaults.find((item) => item.role === option.value)
            return role ? `默认 ${role.defaultPermissionKeys.length} 项` : undefined
          })(),
        }))}
        value={value}
        onChange={(nextValue) => onChange(nextValue as Role)}
      />
      <p className="role-checklist-note" id={noteId}>每个 App 只能选择一个角色；勾选新角色会替换当前角色。</p>
    </section>
  )
}

interface PagePermissionEditorProps {
  moduleLabel: string
  pagePermissions: AppPagePermissionState | null | undefined
  overrideDraft: BusinessPermissionOverride
  disabled?: boolean
  locked?: boolean
  onOverrideChange: (nextOverride: BusinessPermissionOverride) => void
}

function PagePermissionEditor({
  moduleLabel,
  pagePermissions,
  overrideDraft,
  disabled = false,
  locked = false,
  onOverrideChange,
}: PagePermissionEditorProps) {
  const protectedReasonIdPrefix = useId()

  if (!pagePermissions) {
    return <EmptyState title={null} message="模块暂未返回页面/功能权限目录。" />
  }

  const normalizedDraft = normalizeOverride(overrideDraft)
  const defaultKeys = new Set(pagePermissions.roleDefaultPermissionKeys)
  const effectiveKeys = new Set(effectivePermissionKeys(pagePermissions, normalizedDraft))
  const editorDisabled = disabled || locked || pagePermissions.locked

  return (
    <section className="page-permission-editor" aria-label={`${moduleLabel} 页面/功能权限`}>
      {locked || pagePermissions.locked ? (
        <p className="permission-lock-note">模块返回锁定权限，不可修改</p>
      ) : null}
      <div className="page-permission-role-summary">
        <span>角色默认值：{pagePermissions.roleLabel}</span>
        <strong>当前勾选 {effectiveKeys.size}/{pagePermissions.catalog.length}</strong>
        <Button disabled={editorDisabled || (normalizedDraft.allow.length === 0 && normalizedDraft.deny.length === 0)} onClick={() => onOverrideChange(emptyPermissionOverride())}>恢复角色默认</Button>
      </div>
      <div className="page-permission-groups">
        {pagePermissionGroupEntries(pagePermissions.catalog).map(([group, items]) => (
          <fieldset className="page-permission-group" aria-label={`${moduleLabel} ${group} 页面权限`} key={group}>
            <legend>{group}</legend>
            {items.map((item) => {
              const isDefault = defaultKeys.has(item.key)
              const isEffective = effectiveKeys.has(item.key)
              const isOverridden = normalizedDraft.allow.includes(item.key) || normalizedDraft.deny.includes(item.key)
              const isOverrideable = item.overrideable !== false
              const protectedReasonId = isOverrideable
                ? undefined
                : `${protectedReasonIdPrefix}-${item.key.replace(/[^a-zA-Z0-9_-]/g, '-')}`

              return (
                <Checkbox
                  ariaDescribedBy={protectedReasonId}
                  ariaLabel={`${moduleLabel} 权限：${item.label}`}
                  checked={isEffective}
                  className={`page-permission-row ${isEffective ? 'is-enabled' : ''}`}
                  disabled={editorDisabled || !isOverrideable}
                  key={item.key}
                  onCheckedChange={(checked) =>
                      onOverrideChange(updateEffectivePermission(
                        normalizedDraft,
                        item.key,
                        checked,
                        isDefault,
                      ))
                  }
                >
                  <span className="page-permission-main">
                    <strong>{item.label}</strong>
                  </span>
                  <span className={isDefault ? 'permission-state-chip permission-state-chip--default' : 'permission-state-chip'}>
                    {isDefault ? '角色默认开启' : '角色默认关闭'}
                  </span>
                  {!isOverrideable ? (
                    <span className="permission-protected-chip" id={protectedReasonId}>
                      {item.overrideReason || '仅随角色控制'}
                    </span>
                  ) : isOverridden ? (
                    <span className="permission-override-chip">用户调整</span>
                  ) : null}
                </Checkbox>
              )
            })}
          </fieldset>
        ))}
      </div>
      <p className="page-permission-effective">当前勾选权限：{pagePermissionEffectiveLabels(pagePermissions, normalizedDraft)}</p>
    </section>
  )
}

function InlineModuleMessage({ value }: { value: string }) {
  if (!value) return null

  const isError = /失败|错误|请输入|请先|不可|无法|未能|待核对|failed|error/i.test(value)

  return isError ? <ErrorState message={value} /> : <SuccessState message={value} />
}

export function BusinessPermissionPanel({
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
  const [formDeskMessage, setFormDeskMessage] = useState('')
  const stokaDraft = useModulePermissionDraft<StokaPermissionDraft>({ role: 'planner', status: 'active', customerScopeIds: [], defaultManagedCustomerIds: [], pageOverride: emptyPermissionOverride() })
  const [stokaConfirmation, setStokaConfirmation] = useState('')
  const [stokaMessage, setStokaMessage] = useState('')
  const sealDraft = useModulePermissionDraft<SealPermissionDraft>({ role: 'operator', status: 'active', pageOverride: emptyPermissionOverride() })
  const [sealConfirmation, setSealConfirmation] = useState('')
  const [sealMessage, setSealMessage] = useState('')
  const richerDraft = useModulePermissionDraft<RicherPermissionDraft>({ role: 'sales', status: 'active', pageOverride: emptyPermissionOverride() })
  const { replace: replaceFormDeskDraft, mergeSaved: mergeFormDeskSaved, reset: resetFormDeskDraft } = formDeskDraft
  const { replace: replaceStokaDraft, mergeSaved: mergeStokaSaved, reset: resetStokaDraft } = stokaDraft
  const { replace: replaceSealDraft, mergeSaved: mergeSealSaved, reset: resetSealDraft } = sealDraft
  const { replace: replaceRicherDraft, mergeSaved: mergeRicherSaved, reset: resetRicherDraft } = richerDraft
  const [richerConfirmation, setRicherConfirmation] = useState('')
  const [richerMessage, setRicherMessage] = useState('')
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

    if (!response[savedModule].ok) {
      throw new Error('修改请求已提交，但暂时无法核对该 App 的实际权限，请重新读取后确认。')
    }
    applyPermissionSnapshot(response, accessStatusResponse, savedModule)
    setModuleAccessMessage('')
  }, [account.id, applyPermissionSnapshot])

  async function reloadSavedModule(moduleKey: keyof BusinessPermissions, onMessage: (message: string) => void) {
    if (permissionSaveInFlightRef.current) return
    permissionSaveInFlightRef.current = true
    setIsReloadingPermissions(true)
    try {
      await refreshPermissionSnapshot(moduleKey)
      pendingVerificationRef.current.delete(moduleKey as ModuleKey)
      setPendingVerification(new Set(pendingVerificationRef.current))
      onMessage('已重新读取该 App 的实际权限')
    } catch (error) {
      onMessage(error instanceof Error ? error.message : '无法读取该 App 的实际权限')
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
    setFormDeskMessage(''); setStokaMessage(''); setSealMessage(''); setRicherMessage('')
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
      if (current) { for (const failed of key ? [key] : ['formdesk', 'stoka', 'seal', 'richer'] as const) failedReadsRef.current.add(failed); setFailedReads(new Set(failedReadsRef.current)); setModuleAccessMessage(error instanceof Error ? error.message : '业务权限暂不可用') }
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
      if (current) { for (const failed of key ? [key] : ['formdesk', 'stoka', 'seal', 'richer'] as const) failedReadsRef.current.add(failed); setFailedReads(new Set(failedReadsRef.current)); setModuleAccessMessage(error instanceof Error ? error.message : '业务权限暂不可用') }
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
      setFormDeskMessage(`请输入 ${account.username} 确认`)
      return false
    }

    if (permissionSaveInFlightRef.current) return false
    permissionSaveInFlightRef.current = true
    setIsSavingFormDesk(true)
    setFormDeskMessage('')
    let completedWrite = false

    try {
      const formdesk = moduleData<FormDeskBusinessPermissions>(permissions?.formdesk)
      const pagePermissions = formdesk?.pagePermissions
      const roleChanged = formDeskRole !== savedFormDeskRole
      const customersChanged = !sameStringSet(selectedCustomerIds, savedCustomerIds)
      const pagePermissionsChanged = Boolean(pagePermissions) && !samePermissionOverride(formDeskPageOverride, savedFormDeskPageOverride)

      if (!roleChanged && !customersChanged && !pagePermissionsChanged) {
        setFormDeskConfirmation('')
        setFormDeskMessage('FormDesk 权限没有变化')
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
      setFormDeskMessage('FormDesk 权限已保存')
      return true
    } catch (error) {
      markPendingVerification('formdesk', error, completedWrite)
      setFormDeskMessage(error instanceof Error ? error.message : 'FormDesk 权限更新失败')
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
      setStokaMessage(`请输入 ${account.username} 确认`)
      return false
    }

    if (permissionSaveInFlightRef.current) return false
    permissionSaveInFlightRef.current = true
    setIsSavingStoka(true)
    setStokaMessage('')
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
        setStokaMessage('Stoka 权限没有变化')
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
      setStokaMessage('Stoka 权限已保存')
      return true
    } catch (error) {
      markPendingVerification('stoka', error, completedWrite)
      setStokaMessage(error instanceof Error ? error.message : 'Stoka 权限更新失败')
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
      setSealMessage(`请输入 ${account.username} 确认`)
      return false
    }

    if (permissionSaveInFlightRef.current) return false
    permissionSaveInFlightRef.current = true
    setIsSavingSeal(true)
    setSealMessage('')
    let completedWrite = false

    try {
      const seal = moduleData<SealBusinessPermissions>(permissions?.seal)
      const pagePermissions = seal?.pagePermissions
      const roleChanged = sealRole !== savedSealRole
      const statusChanged = sealStatus !== savedSealStatus
      const pagePermissionsChanged = Boolean(pagePermissions) && !samePermissionOverride(sealPageOverride, savedSealPageOverride)

      if (!roleChanged && !statusChanged && !pagePermissionsChanged) {
        setSealConfirmation('')
        setSealMessage('Seal 权限没有变化')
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
      setSealMessage('Seal 权限已保存')
      return true
    } catch (error) {
      markPendingVerification('seal', error, completedWrite)
      setSealMessage(error instanceof Error ? error.message : 'Seal 权限更新失败')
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
      setRicherMessage(`请输入 ${account.username} 确认`)
      return false
    }

    if (permissionSaveInFlightRef.current) return false
    permissionSaveInFlightRef.current = true
    setIsSavingRicher(true)
    setRicherMessage('')
    let completedWrite = false

    try {
      const richer = moduleData<RicherBusinessPermissions>(permissions?.richer)
      const roleChanged = richerRole !== savedRicherRole || richerStatus !== savedRicherStatus
      const pagePermissionsChanged = Boolean(richer?.pagePermissions)
        && !samePermissionOverride(richerPageOverride, savedRicherPageOverride)

      if (!roleChanged && !pagePermissionsChanged) {
        setRicherConfirmation('')
        setRicherMessage('管理会计权限没有变化')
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
      setRicherMessage('管理会计权限已保存')
      return true
    } catch (error) {
      markPendingVerification('richer', error, completedWrite)
      setRicherMessage(error instanceof Error ? error.message : '管理会计权限更新失败')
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

  return (
    <section className="detail-section business-permission-section" aria-labelledby="business-permissions-title">
      <div className="panel-heading">
        <div className="panel-title-row">
          <h3 id="business-permissions-title">业务权限</h3>
        </div>
        {(selectedModule ? ({ formdesk: formDeskDirty, stoka: stokaDirty, seal: sealDirty, richer: richerDirty } as Partial<Record<ModuleKey, boolean>>)[selectedModule] : formDeskDirty || stokaDirty || sealDirty || richerDirty) && pendingVerification.size === 0 ? <Button onClick={() => {
          if (!selectedModule || selectedModule === 'formdesk') replaceFormDeskDraft(formDeskDraft.saved)
          if (!selectedModule || selectedModule === 'stoka') replaceStokaDraft(stokaDraft.saved)
          if (!selectedModule || selectedModule === 'seal') replaceSealDraft(sealDraft.saved)
          if (!selectedModule || selectedModule === 'richer') replaceRicherDraft(richerDraft.saved)
        }}>放弃业务权限修改</Button> : null}
      </div>

      {isLoading ? <LoadingState message="正在加载业务权限..." /> : null}
      {account.isPlatformAdmin ? <p className="permission-lock-note">平台管理员在全部 App 按管理员生效，角色和功能权限不可单独降级。账号停用和密码修改要求仍然生效。</p> : null}

      {selectedModule && moduleAccessMessage ? <ErrorState message={moduleAccessMessage} /> : null}
      <section hidden={Boolean(selectedModule)} className="permission-overview-card" aria-labelledby="business-permission-overview-title">
        <div className="permission-overview-header">
          <h4 id="business-permission-overview-title">权限总览</h4>
        </div>
        <div className="permission-overview-grid">
          <div className="permission-overview-item">
            <span>可进入模块</span>
            <strong>{openModuleCount === null ? '加载中' : `${openModuleCount}/${MODULE_OPTIONS.length}`}</strong>
          </div>
          <div className="permission-overview-item">
            <span>FormDesk 客户</span>
            <strong>{formDeskCustomerSummary}</strong>
          </div>
          <div className="permission-overview-item">
            <span>Stoka</span>
            <strong>{stokaSummary}</strong>
            <small>默认客户 {stokaDefaultCustomerSummary}</small>
          </div>
          <div className="permission-overview-item">
            <span>Seal</span>
            <strong>{sealSummary}</strong>
            <small>用印权限由 Seal 管理</small>
          </div>
          <div className="permission-overview-item">
            <span>{RICHER_BRAND}</span>
            <strong>{richerSummary}</strong>
            <small>业务权限由管理会计管理</small>
          </div>
        </div>

        <section className="module-entry-status" aria-labelledby="module-entry-status-title">
          <h4 id="module-entry-status-title">模块可进入状态</h4>
          {moduleAccessStatus ? (
            <div className="module-entry-status-list">
              {MODULE_OPTIONS.map((module) => {
                const status = moduleAccessStatus[module.key]
                const followUp = moduleAccessFollowUp(status)

                return (
                  <div className="module-entry-status-item" key={module.key}>
                  <div>
                    <strong>{module.label}</strong>
                      <span>{moduleAccessReason(status)}</span>
                      <span>当前已保存角色：{moduleDefaultRoleLabel(account, module.key, { permissions: permissions ?? undefined, isLoading })}</span>
                      <span>数据范围：{moduleDataScopeSummary(account, module.key, permissions)}</span>
                      {followUp ? <span>{followUp}</span> : null}
                    </div>
                    <span className={moduleAccessPillClass(status)}>
                      {moduleAccessPillLabel(status)}
                    </span>
                  </div>
                )
              })}
            </div>
          ) : isLoading ? (
            <LoadingState message="正在加载模块可进入状态..." />
          ) : moduleAccessMessage ? (
            <ErrorState message={moduleAccessMessage} />
          ) : (
            <EmptyState title={null} message="模块暂未返回可进入状态。" />
          )}
        </section>
        <ToastMessage value={moduleAccessMessage} />
      </section>

      <fieldset className="permission-module-stack" disabled={isLoading || isSavingPermissions || (selectedModule ? failedReads.has(selectedModule as keyof BusinessPermissions) : failedReads.size > 0)}>
        <section hidden={Boolean(selectedModule && selectedModule !== 'formdesk')} className="permission-module-card" aria-label="FormDesk 模块">
          <div className="permission-module-card-header">
            <h4 id="formdesk-module-title">FormDesk 模块{formDeskDirty ? <small className="permission-draft-label">待保存</small> : null}</h4>
            <span className={moduleAccessPillClass(formDeskAccessStatus)}>
              {moduleAccessPillLabel(formDeskAccessStatus)}
            </span>
          </div>
          <dl className="permission-module-meta">
            <div>
              <dt>进入</dt>
              <dd>{moduleAccessReason(formDeskAccessStatus)}</dd>
            </div>
            <div>
              <dt>角色</dt>
              <dd>{formDeskProfile || formDeskPagePermissions ? currentFormDeskRoleLabel : '未初始化'}</dd>
            </div>
            <div>
              <dt>客户</dt>
              <dd>{formDeskCustomerSummary}</dd>
            </div>
          </dl>

          <section className="permission-section permission-module-section" aria-labelledby="formdesk-customer-access-title">
            <h3 id="formdesk-customer-access-title">FormDesk 客户权限</h3>
            {formDeskProfile || formDeskPagePermissions ? (
              <>
                <RoleChecklist
                  disabled={formDeskLocked || !formDeskProfile}
                  moduleLabel="FormDesk"
                  options={FORMDESK_ROLE_OPTIONS}
                  rolePermissionDefaults={formDeskPermissions?.rolePermissionDefaults}
                  value={formDeskRole}
                  onChange={setFormDeskRoleDraft}
                />
                {formDeskProfile ? (
                  <section className="role-permission-summary" aria-labelledby="formdesk-customer-list-title">
                    <h4 id="formdesk-customer-list-title">客户权限</h4>
                    <ScrollArea className="checkbox-grid-scroll-area" viewportClassName="checkbox-grid" >
                      {(formDeskPermissions?.customers ?? []).map((customer) => (
                        <Checkbox
                            ariaLabel={customer.name}
                            checked={selectedCustomerIds.includes(customer.id)}
                            className="checkbox-row"
                            disabled={formDeskLocked}
                            key={customer.id}
                            onCheckedChange={(checked) => toggleCustomer(customer.id, checked)}
                        >
                          <span>
                            {customer.name}
                            {customer.shortName && customer.shortName !== customer.name ? ` (${customer.shortName})` : ''}
                          </span>
                        </Checkbox>
                      ))}
                    </ScrollArea>
                  </section>
                ) : (
                  <p className="summary-copy">这个账号的 FormDesk 模块资料正在初始化，页面权限仍可查看。</p>
                )}
                <PagePermissionEditor
                  disabled={isSavingFormDesk}
                  locked={formDeskLocked}
                  moduleLabel="FormDesk"
                  overrideDraft={formDeskPageOverride}
                  pagePermissions={formDeskPagePermissions}
                  onOverrideChange={setFormDeskPageOverride}
                />
                <div className="permission-save-row">
                  <input
                    aria-label={`输入 ${account.username} 确认 FormDesk`}
                    disabled={formDeskLocked || isSavingFormDesk}
                    placeholder={`输入 ${account.username} 确认`}
                    value={formDeskConfirmation}
                    onChange={(event) => setFormDeskConfirmation(event.target.value)}
                  />
                  <Button
                    disabled={formDeskLocked || formDeskConfirmation !== account.username || isSavingFormDesk}
                    onClick={() => void saveFormDeskCustomerAccess()}
                   loading={isSavingFormDesk}>
                    保存 FormDesk
                  </Button>
                </div>
              </>
            ) : (
              <ModuleUnavailableState
                error={moduleErrorMessage(permissions?.formdesk)}
                message="这个账号的 FormDesk 模块资料正在初始化或未返回。"
              />
            )}
            {formDeskMessage ? <Button disabled={isSavingPermissions} title="将用已保存权限替换此 App 的草稿" onClick={() => void reloadSavedModule('formdesk', setFormDeskMessage)}>重新读取实际权限</Button> : null}
            <InlineModuleMessage value={formDeskMessage} />
            <ToastMessage value={formDeskMessage} />
          </section>
        </section>

        <section hidden={Boolean(selectedModule && selectedModule !== 'stoka')} className="permission-module-card" aria-label="Stoka 模块">
          <div className="permission-module-card-header">
            <h4 id="stoka-module-title">Stoka 模块{stokaDirty ? <small className="permission-draft-label">待保存</small> : null}</h4>
            <span className={moduleAccessPillClass(stokaAccessStatus)}>
              {moduleAccessPillLabel(stokaAccessStatus)}
            </span>
          </div>
          <dl className="permission-module-meta">
            <div>
              <dt>进入</dt>
              <dd>{moduleAccessReason(stokaAccessStatus)}</dd>
            </div>
            <div>
              <dt>角色</dt>
              <dd>{stokaProfile ? currentStokaRoleLabel : '未初始化'}</dd>
            </div>
            <div>
              <dt>状态</dt>
              <dd>{stokaProfile ? stokaLocalStatusLabel(stokaStatus) : '未初始化'}</dd>
            </div>
            <div>
              <dt>客户范围</dt>
              <dd>{stokaCustomerScopeSummary}</dd>
            </div>
          </dl>

          <section className="permission-section permission-module-section" aria-labelledby="stoka-role-title">
            <h3 id="stoka-role-title">Stoka 角色权限</h3>
            {stokaProfile || stokaPagePermissions || stokaCustomerScope ? (
              <div className="confirm-stack">
                <RoleChecklist
                  disabled={stokaLocked || !stokaProfile}
                  moduleLabel="Stoka"
                  options={STOKA_ROLE_OPTIONS.map((option) => ({
                    ...option,
                    description: stokaRoleDescription(option.value),
                  }))}
                  rolePermissionDefaults={stokaPermissions?.rolePermissionDefaults}
                  value={stokaRole}
                  onChange={setStokaRole}
                />
                <div className="stoka-control-grid">
                  <SelectField ariaLabel="Stoka 本地状态" disabled={stokaLocked || !stokaProfile} label="Stoka 本地状态" options={[{ value: 'active', label: stokaLocalStatusLabel('active') }, { value: 'inactive', label: stokaLocalStatusLabel('inactive') }]} sortOptions={false} value={stokaStatus} onChange={(value) => setStokaStatus(value as StokaLocalStatus)} />
                </div>
                <section className="role-permission-summary" aria-labelledby="stoka-customer-scope-title">
                  <h4 id="stoka-customer-scope-title">Stoka 客户范围</h4>
                  {stokaCustomerScope ? (
                    <ScrollArea as="fieldset" className="checkbox-grid-scroll-area" viewportClassName="checkbox-grid checkbox-grid--fieldset" aria-label="Stoka 客户范围">
                      {(stokaPermissions?.customers ?? []).map((customer) => (
                        <Checkbox
                            ariaLabel={`客户范围：${customer.name}`}
                            checked={selectedStokaCustomerScopeIds.includes(customer.id)}
                            className="checkbox-row"
                            disabled={stokaLocked || stokaCustomerScope.locked}
                            key={customer.id}
                            onCheckedChange={(checked) => toggleStokaCustomerScope(customer.id, checked)}
                        >
                          <span>客户范围：{customer.name}</span>
                        </Checkbox>
                      ))}
                    </ScrollArea>
                  ) : (
                    <EmptyState title={null} message="Stoka 暂未返回客户范围；未限制时视为全部客户。" />
                  )}
                </section>
                <section className="role-permission-summary" aria-labelledby="stoka-default-managed-customers-title">
                  <h4 id="stoka-default-managed-customers-title">默认管理客户</h4>
                  {(stokaPermissions?.customers ?? []).length > 0 ? (
                    <ScrollArea className="checkbox-grid-scroll-area" viewportClassName="checkbox-grid" >
                      {(stokaPermissions?.customers ?? []).map((customer) => (
                        <Checkbox
                            ariaLabel={`默认管理客户：${customer.name}`}
                            checked={selectedStokaDefaultManagedCustomerIds.includes(customer.id)}
                            className="checkbox-row"
                            disabled={stokaLocked || !stokaProfile}
                            key={customer.id}
                            onCheckedChange={(checked) => toggleStokaDefaultManagedCustomer(customer.id, checked)}
                        >
                          <span>默认管理客户：{customer.name}</span>
                        </Checkbox>
                      ))}
                    </ScrollArea>
                  ) : (
                    <EmptyState title={null} message="Stoka 暂未返回客户列表。" />
                  )}
                </section>
                <PagePermissionEditor
                  disabled={isSavingStoka}
                  locked={stokaLocked}
                  moduleLabel="Stoka"
                  overrideDraft={stokaPageOverride}
                  pagePermissions={stokaPagePermissions}
                  onOverrideChange={setStokaPageOverride}
                />
                <div className="permission-save-row">
                  <input
                    aria-label={`输入 ${account.username} 确认 Stoka`}
                    disabled={stokaLocked || isSavingStoka}
                    placeholder={`输入 ${account.username} 确认`}
                    value={stokaConfirmation}
                    onChange={(event) => setStokaConfirmation(event.target.value)}
                  />
                  <Button
                    disabled={stokaLocked || stokaConfirmation !== account.username || isSavingStoka}
                    onClick={() => void saveStokaBusinessPermissions()}
                   loading={isSavingStoka}>
                    保存 Stoka
                  </Button>
                </div>
                <section
                  className="role-permission-summary"
                  aria-labelledby="stoka-role-permission-detail-title"
                >
                  <h4 id="stoka-role-permission-detail-title">角色权限明细</h4>
                  {stokaRolePermissionDetails.length > 0 ? (
                    <div className="role-permission-list">
                      {stokaRolePermissionDetails.map((permission) => (
                        <div
                          className="role-permission-item"
                          key={`${permission.label}-${permission.access}`}
                        >
                          <span>{permission.label}</span>
                          <strong>{permission.access}</strong>
                        </div>
                      ))}
                    </div>
                  ) : (
                    <EmptyState title={null} message="Stoka 暂未返回这个角色的权限明细。" />
                  )}
                </section>
              </div>
            ) : (
              <ModuleUnavailableState
                error={moduleErrorMessage(permissions?.stoka)}
                message="这个账号的 Stoka 模块资料正在初始化或未返回。"
              />
            )}
            {stokaMessage ? <Button disabled={isSavingPermissions} title="将用已保存权限替换此 App 的草稿" onClick={() => void reloadSavedModule('stoka', setStokaMessage)}>重新读取实际权限</Button> : null}
            <InlineModuleMessage value={stokaMessage} />
            <ToastMessage value={stokaMessage} />
          </section>
        </section>

        <section hidden={Boolean(selectedModule && selectedModule !== 'seal')} className="permission-module-card" aria-label="Seal 模块">
          <div className="permission-module-card-header">
            <h4 id="seal-module-title">Seal 模块{sealDirty ? <small className="permission-draft-label">待保存</small> : null}</h4>
            <span className={moduleAccessPillClass(sealAccessStatus)}>
              {moduleAccessPillLabel(sealAccessStatus)}
            </span>
          </div>
          <dl className="permission-module-meta">
            <div>
              <dt>进入</dt>
              <dd>{moduleAccessReason(sealAccessStatus)}</dd>
            </div>
            <div>
              <dt>模块账号</dt>
              <dd>{sealProfile ? sealProfile.displayName || sealProfile.username : '未初始化'}</dd>
            </div>
            <div>
              <dt>角色</dt>
              <dd>{sealProfile || sealPagePermissions ? currentSealRoleLabel : '未初始化'}</dd>
            </div>
          </dl>
          <section className="permission-section permission-module-section" aria-labelledby="seal-permission-title">
            <h3 id="seal-permission-title">Seal 角色与页面权限</h3>
            {sealProfile || sealPagePermissions ? (
              <div className="confirm-stack">
                <RoleChecklist
                  disabled={sealLocked || !sealProfile}
                  moduleLabel="Seal"
                  options={SEAL_ROLE_OPTIONS}
                  rolePermissionDefaults={sealPermissions?.rolePermissionDefaults}
                  value={sealRole}
                  onChange={setSealRoleDraft}
                />
                <SelectField
                  ariaLabel="Seal 本地状态"
                  disabled={sealLocked || !sealProfile || isSavingSeal}
                  label="Seal 本地状态"
                  options={[{ value: 'active', label: '启用' }, { value: 'inactive', label: '停用' }]}
                  sortOptions={false}
                  value={sealStatus}
                  onChange={(value) => setSealStatusDraft(value as SealLocalStatus)}
                />
                <PagePermissionEditor
                  disabled={isSavingSeal}
                  locked={sealLocked}
                  moduleLabel="Seal"
                  overrideDraft={sealPageOverride}
                  pagePermissions={sealPagePermissions}
                  onOverrideChange={setSealPageOverride}
                />
                <p className="summary-copy">
                  {sealPermissions?.note || 'Seal 的用印权限、印章库、签名库、归档和审计记录由 Seal 模块独立管理。'}
                </p>
                <div className="permission-save-row">
                  <input
                    aria-label={`输入 ${account.username} 确认 Seal`}
                    disabled={sealLocked || isSavingSeal}
                    placeholder={`输入 ${account.username} 确认`}
                    value={sealConfirmation}
                    onChange={(event) => setSealConfirmation(event.target.value)}
                  />
                  <Button
                    disabled={sealLocked || sealConfirmation !== account.username || isSavingSeal}
                    onClick={() => void saveSealBusinessPermissions()}
                   loading={isSavingSeal}>
                    保存 Seal
                  </Button>
                </div>
              </div>
            ) : (
              <ModuleUnavailableState
                error={moduleErrorMessage(permissions?.seal)}
                message="这个账号的 Seal 模块资料正在初始化或未返回。"
              />
            )}
            {sealMessage ? <Button disabled={isSavingPermissions} title="将用已保存权限替换此 App 的草稿" onClick={() => void reloadSavedModule('seal', setSealMessage)}>重新读取实际权限</Button> : null}
            <InlineModuleMessage value={sealMessage} />
            <ToastMessage value={sealMessage} />
          </section>
        </section>

        <section hidden={Boolean(selectedModule && selectedModule !== 'richer')} className="permission-module-card" aria-label={`${RICHER_BRAND} 模块`}>
          <div className="permission-module-card-header">
            <h4 id="richer-module-title">{RICHER_BRAND} 模块{richerDirty ? <small className="permission-draft-label">待保存</small> : null}</h4>
            <span className={moduleAccessPillClass(richerAccessStatus)}>
              {moduleAccessPillLabel(richerAccessStatus)}
            </span>
          </div>
          <dl className="permission-module-meta">
            <div>
              <dt>进入</dt>
              <dd>{moduleAccessReason(richerAccessStatus)}</dd>
            </div>
            <div>
              <dt>角色</dt>
              <dd>{richerProfile ? currentRicherRoleLabel : '未初始化'}</dd>
            </div>
            <div>
              <dt>本地状态</dt>
              <dd>{richerProfile ? richerLocalStatusLabel(richerStatus) : '未初始化'}</dd>
            </div>
          </dl>
          <section className="permission-section permission-module-section" aria-labelledby="richer-permission-title">
            <h3 id="richer-permission-title">{RICHER_BRAND} 角色与业务权限</h3>
            {richerProfile ? (
              <div className="confirm-stack">
                <RoleChecklist
                  disabled={richerLocked || isSavingRicher}
                  moduleLabel={RICHER_BRAND}
                  options={RICHER_ROLE_OPTIONS}
                  rolePermissionDefaults={richerPermissions?.rolePermissionDefaults}
                  value={richerRole}
                  onChange={setRicherRoleDraft}
                />
                <section className="role-permission-summary" aria-label="管理会计角色固定能力">
                  <h4>随角色固定的范围与管理权限{richerDirty ? <small className="permission-draft-label">待保存预览</small> : null}</h4>
                  <dl className="permission-module-meta">
                    <div><dt>业务范围</dt><dd>{richerRole === 'sales' ? '仅本人负责的业务' : '全局业务'}</dd></div>
                    <div><dt>分配业务负责人</dt><dd>{richerRole === 'sales' ? '不可分配' : '可分配'}</dd></div>
                    <div><dt>审计、权限与 API 设置</dt><dd>{richerRole === 'admin' ? '可管理' : '仅管理员可管理'}</dd></div>
                  </dl>
                  <p className="summary-copy">下方功能勾选不改变这些范围和管理权限。</p>
                </section>
                <div className="stoka-control-grid">
                  <SelectField
                    ariaLabel="管理会计本地状态"
                    disabled={richerLocked || isSavingRicher}
                    label="管理会计本地状态"
                    options={[
                      { value: 'active', label: richerLocalStatusLabel('active') },
                      { value: 'inactive', label: richerLocalStatusLabel('inactive') },
                    ]}
                    sortOptions={false}
                    value={richerStatus}
                    onChange={(value) => setRicherStatus(value as RicherLocalStatus)}
                  />
                </div>
                <p className="summary-copy">
                  {richerLocked
                    ? '平台管理员在管理会计中始终是管理员，不能在此降级或停用。'
                    : RICHER_ROLE_OPTIONS.find((option) => option.value === richerRole)?.description}
                </p>
                <PagePermissionEditor
                  disabled={isSavingRicher}
                  locked={richerLocked}
                  moduleLabel={RICHER_BRAND}
                  overrideDraft={richerPageOverride}
                  pagePermissions={richerPagePermissions}
                  onOverrideChange={setRicherPageOverride}
                />
                <p className="summary-copy">
                  {richerPermissions?.note ?? '数据范围随角色固定：业务员仅本人业务，财务和管理员为全局范围；审计、权限和 API 密钥只允许管理员。'}
                </p>
                <div className="permission-save-row">
                  <input
                    aria-label={`输入 ${account.username} 确认管理会计`}
                    disabled={richerLocked || isSavingRicher}
                    placeholder={`输入 ${account.username} 确认`}
                    value={richerConfirmation}
                    onChange={(event) => setRicherConfirmation(event.target.value)}
                  />
                  <Button
                    disabled={richerLocked || richerConfirmation !== account.username || isSavingRicher}
                    onClick={() => void saveRicherBusinessPermissions()}
                   loading={isSavingRicher}>
                    保存管理会计
                  </Button>
                </div>
              </div>
            ) : (
              <ModuleUnavailableState
                error={moduleErrorMessage(permissions?.richer)}
                message="这个账号的管理会计模块资料正在初始化或未返回。"
              />
            )}
            {richerMessage ? <Button disabled={isSavingPermissions} title="将用已保存权限替换此 App 的草稿" onClick={() => void reloadSavedModule('richer', setRicherMessage)}>重新读取实际权限</Button> : null}
            <InlineModuleMessage value={richerMessage} />
            <ToastMessage value={richerMessage} />
          </section>
        </section>

        <FixedCapabilityConditions selectedModule={selectedModule} />
      </fieldset>
      {([
        ['expenses', 'Expenses'], ['calculator', 'Calculator'], ['folio', FOLIO_BRAND],
        ['buttercheck', BUTTERCHECK_BRAND], ['label', 'Label'],
      ] as const).map(([key, label]) => <CapabilityPermissionEditor key={`${account.id}:${account.isPlatformAdmin}:${key}`} account={account} app={key} label={label}
        active={!selectedModule || selectedModule === key} onChange={updateCapabilityEditor} />)}
    </section>
  )
}
