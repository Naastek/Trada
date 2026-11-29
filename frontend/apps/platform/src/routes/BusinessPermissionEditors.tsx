import { useId } from 'react'
import { Button } from '@trada/ui/controls'
import { Checkbox } from '@trada/ui/checkbox'
import { EmptyState, ErrorState, SuccessState } from '@trada/ui/states'
import type { AppPagePermissionState, BusinessPermissionOverride } from '../api'
import type { ToastNotice } from '../components/toastEvents'
import { effectivePermissionKeys, emptyPermissionOverride, normalizeOverride, pagePermissionEffectiveLabels, pagePermissionGroupEntries, updateEffectivePermission } from './businessPermissionUtils'

interface PagePermissionEditorProps {
  moduleLabel: string
  pagePermissions: AppPagePermissionState | null | undefined
  overrideDraft: BusinessPermissionOverride
  disabled?: boolean
  locked?: boolean
  onOverrideChange: (nextOverride: BusinessPermissionOverride) => void
}

export function PagePermissionEditor({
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

export function InlineModuleMessage({ notice }: { notice: ToastNotice | null }) {
  if (!notice) return null

  return notice.tone === 'error' ? <ErrorState message={notice.message} /> : <SuccessState message={notice.message} />
}
