import { useMemo } from 'react'
import { Checkbox } from '@trada/ui/checkbox'
import { TextAction } from '@trada/ui/controls'

export interface GranularPermissionItem {
  key: string
  label: string
  group: string
  adminOnly?: boolean
  overrideable?: boolean
  requires?: string[]
}

interface GranularPermissionChecklistProps {
  catalog: ReadonlyArray<GranularPermissionItem>
  selectedKeys: ReadonlyArray<string>
  disabled?: boolean
  isPlatformAdmin?: boolean
  compact?: boolean
  headerLabel?: string
  onResetDefault?: () => void
  onChange: (nextKeys: string[]) => void
}

export function GranularPermissionChecklist({
  catalog,
  selectedKeys,
  disabled = false,
  isPlatformAdmin = false,
  compact = false,
  headerLabel = '细分权限',
  onResetDefault,
  onChange,
}: GranularPermissionChecklistProps) {
  const selectedSet = useMemo(() => new Set(selectedKeys), [selectedKeys])

  const groups = useMemo(() => {
    const order: string[] = []
    const byGroup = new Map<string, GranularPermissionItem[]>()
    for (const item of catalog) {
      const groupName = item.group?.trim() || '功能权限'
      const existing = byGroup.get(groupName)
      if (existing) {
        existing.push(item)
      } else {
        order.push(groupName)
        byGroup.set(groupName, [item])
      }
    }
    return order.map((name) => ({ name, items: byGroup.get(name)! }))
  }, [catalog])

  const selectableItems = useMemo(
    () =>
      catalog.filter(
        (item) => !(item.adminOnly && !isPlatformAdmin) && item.overrideable !== false,
      ),
    [catalog, isPlatformAdmin],
  )

  const selectedCount = useMemo(
    () => catalog.filter((item) => selectedSet.has(item.key)).length,
    [catalog, selectedSet],
  )

  if (catalog.length === 0) {
    return <span className="pa-muted-note">暂无可配置细分权限</span>
  }

  function handleToggle(item: GranularPermissionItem, checked: boolean) {
    const next = new Set(selectedSet)
    if (checked) {
      next.add(item.key)
      for (const req of item.requires ?? []) {
        next.add(req)
      }
    } else {
      next.delete(item.key)
      for (const candidate of catalog) {
        if (candidate.requires?.includes(item.key)) {
          next.delete(candidate.key)
        }
      }
    }
    const ordered = catalog.filter((entry) => next.has(entry.key)).map((entry) => entry.key)
    onChange(ordered)
  }

  function handleSelectAll() {
    const next = new Set(selectedSet)
    for (const item of selectableItems) {
      next.add(item.key)
    }
    onChange(catalog.filter((entry) => next.has(entry.key)).map((entry) => entry.key))
  }

  function handleClearAll() {
    const removable = new Set(selectableItems.map((item) => item.key))
    onChange(catalog.filter((entry) => selectedSet.has(entry.key) && !removable.has(entry.key)).map((entry) => entry.key))
  }

  return (
    <div className={`pa-granular-checklist${compact ? ' pa-granular-checklist--compact' : ''}`}>
      <div className="pa-drawer-subpanel__head">
        <span className="pa-drawer-subpanel__label">
          {headerLabel}（已选 {selectedCount}/{catalog.length}）
        </span>
        {!disabled && selectableItems.length > 0 ? (
          <span className="pa-drawer-subpanel__quick">
            <TextAction onClick={handleSelectAll}>全选</TextAction>
            {onResetDefault ? <TextAction onClick={onResetDefault}>默认</TextAction> : null}
            <TextAction onClick={handleClearAll}>清空</TextAction>
          </span>
        ) : null}
      </div>

      <div className="pa-granular-groups">
        {groups.map((group) => (
          <div key={group.name} className="pa-granular-group">
            {groups.length > 1 ? <div className="pa-granular-group__title">{group.name}</div> : null}
            <div className={compact ? 'pa-granular-group__list' : 'pa-check-grid'}>
              {group.items.map((item) => {
                const checked = selectedSet.has(item.key)
                const itemLocked = disabled || Boolean(item.adminOnly && !isPlatformAdmin) || item.overrideable === false
                return (
                  <Checkbox
                    key={item.key}
                    checked={checked}
                    disabled={itemLocked}
                    size="compact"
                    onCheckedChange={(next) => handleToggle(item, next)}
                  >
                    <span>
                      {item.label}
                      {item.adminOnly && !isPlatformAdmin ? '（仅系统管理员）' : ''}
                    </span>
                  </Checkbox>
                )
              })}
            </div>
          </div>
        ))}
      </div>
    </div>
  )
}
