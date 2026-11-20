import { CapabilityPermissionEditor } from './CapabilityPermissionEditor'
import { useId } from 'react'
import { RadioGroup } from "@trada/ui/radio"
import { ScrollArea } from '@trada/ui/scrollArea'
import { type ModuleKey } from '@trada/shared/moduleAccess'
import { getTradaApp } from '@trada/shared/appManifest'
import { Button } from '@trada/ui/controls'
import { Checkbox } from '@trada/ui/checkbox'
import { SelectField } from '@trada/ui/form'
import { EmptyState, ErrorState, LoadingState } from '@trada/ui/states'
import { type AppRolePermissionDefault, type BusinessPermissions, type RicherLocalStatus, type SealLocalStatus, type StokaLocalStatus } from '../api'
import { ToastMessage } from '../components/Toast'
import { MODULE_OPTIONS, moduleDefaultRoleLabel } from './accountPermissionModel'
import { STOKA_ROLE_OPTIONS, FORMDESK_ROLE_OPTIONS, SEAL_ROLE_OPTIONS, RICHER_ROLE_OPTIONS, stokaLocalStatusLabel, richerLocalStatusLabel, stokaRoleDescription } from './businessPermissionPresentation'
import { FixedCapabilityConditions, ModuleUnavailableState } from './businessPermissionStatus'
import { moduleAccessFollowUp, moduleAccessPillClass, moduleAccessPillLabel, moduleAccessReason, moduleDataScopeSummary } from './businessPermissionAccess'
import { moduleErrorMessage } from './businessPermissionUtils'
import { InlineModuleMessage, PagePermissionEditor } from './BusinessPermissionEditors'
import { useBusinessPermissionPanel, type BusinessPermissionPanelProps } from './useBusinessPermissionPanel'

const RICHER_BRAND = getTradaApp('richer').label
const FOLIO_BRAND = getTradaApp('folio').label
const BUTTERCHECK_BRAND = getTradaApp('buttercheck').label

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

export function BusinessPermissionPanel({ account, selectedModule, onBusyChange, onDirtyChange, onDirtyModulesChange, onRegisterDiscardHandler, onRegisterSaveHandler, onRoleSnapshot }: BusinessPermissionPanelProps) {
  const {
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
  } = useBusinessPermissionPanel({ account, selectedModule, onBusyChange, onDirtyChange, onDirtyModulesChange, onRegisterDiscardHandler, onRegisterSaveHandler, onRoleSnapshot })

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
                    className="passauth-text-input"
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
                    className="passauth-text-input"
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
                    className="passauth-text-input"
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
                    className="passauth-text-input"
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
