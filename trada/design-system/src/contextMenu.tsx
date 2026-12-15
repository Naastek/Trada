import { Fragment, useId, type ReactNode, type RefObject } from 'react'
import { FloatingPopover, type FloatingPoint } from './floating'

export interface ContextMenuItem {
  key: string
  label: ReactNode
  icon?: ReactNode
  variant?: 'secondary' | 'danger'
  disabled?: boolean
  /** Optional section title; consecutive items sharing a group render inside one ARIA group. */
  group?: string
  /** Render a hairline separator immediately before this item when preceded by another visible item. */
  dividerBefore?: boolean
  onSelect: () => void
}

export interface ContextMenuProps {
  open: boolean
  anchorPoint?: FloatingPoint
  anchorRef?: RefObject<HTMLElement | null>
  id?: string
  /** Accessible `aria-label` for `role="menu"` (takes precedence over `label`; defaults to `'操作菜单'`). */
  ariaLabel?: string
  label?: string
  title?: ReactNode
  subtitle?: ReactNode
  items: readonly ContextMenuItem[]
  width?: number | 'auto'
  exclusiveGroup?: string
  initialFocus?: boolean
  returnFocusRef?: RefObject<HTMLElement | null>
  mobileSheet?: boolean
  className?: string
  /** Called when the menu should close. `restoreFocus` is false when closing due to selecting an item. */
  onClose: (restoreFocus: boolean) => void
}

type ContextMenuSection =
  | { kind: 'group'; group: string; items: ContextMenuItem[] }
  | { kind: 'ungrouped'; items: ContextMenuItem[] }

function partitionMenuItems(items: readonly ContextMenuItem[]): ContextMenuSection[] {
  const sections: ContextMenuSection[] = []
  for (const item of items) {
    const group = item.group?.trim() || undefined
    const previous = sections.at(-1)
    if (group) {
      if (previous && previous.kind === 'group' && previous.group === group) {
        previous.items.push(item)
      } else {
        sections.push({ kind: 'group', group, items: [item] })
      }
    } else if (previous && previous.kind === 'ungrouped') {
      previous.items.push(item)
    } else {
      sections.push({ kind: 'ungrouped', items: [item] })
    }
  }
  return sections
}

/** Shared vertical context menu built on FloatingPopover for tables, trees and list rows. */
export function ContextMenu({
  open,
  anchorPoint,
  anchorRef,
  id,
  ariaLabel,
  label = '操作菜单',
  title,
  subtitle,
  items,
  width = 212,
  exclusiveGroup,
  initialFocus = false,
  returnFocusRef,
  mobileSheet = true,
  className,
  onClose,
}: ContextMenuProps) {
  const generatedId = useId()
  const sections = partitionMenuItems(items)
  const resolvedTitle = typeof title === 'string' ? title.trim() : title
  const resolvedSubtitle = typeof subtitle === 'string' ? subtitle.trim() : subtitle
  const hasHeader = Boolean(resolvedTitle || resolvedSubtitle)
  const accessibleLabel = ariaLabel?.trim() || label?.trim() || '操作菜单'

  const renderItem = (item: ContextMenuItem, showDividerBefore: boolean) => (
    <Fragment key={item.key}>
      {showDividerBefore ? <div className="trada-context-menu__separator" role="separator" /> : null}
      <button
        className={[
          'trada-context-menu__item',
          item.variant === 'danger' ? 'trada-context-menu__item--danger' : '',
        ].filter(Boolean).join(' ')}
        disabled={item.disabled}
        onClick={() => {
          if (item.disabled) return
          onClose(false)
          item.onSelect()
        }}
        role="menuitem"
        type="button"
      >
        {item.icon ? <span aria-hidden="true" className="trada-context-menu__icon">{item.icon}</span> : null}
        <span className="trada-context-menu__label">{item.label}</span>
      </button>
    </Fragment>
  )

  return (
    <FloatingPopover
      anchorPoint={anchorPoint ?? (anchorRef ? undefined : { x: 0, y: 0 })}
      anchorRef={anchorRef}
      className={['trada-context-menu', className].filter(Boolean).join(' ')}
      exclusiveGroup={exclusiveGroup}
      id={id}
      initialFocus={initialFocus}
      label={accessibleLabel}
      mobileSheet={mobileSheet}
      onClose={() => onClose(true)}
      open={open}
      returnFocusRef={returnFocusRef}
      role="menu"
      width={width}
    >
      {open ? (
        <>
          {hasHeader ? (
            <div className="trada-context-menu__header">
              {resolvedTitle ? <strong>{resolvedTitle}</strong> : null}
              {resolvedSubtitle ? <span>{resolvedSubtitle}</span> : null}
            </div>
          ) : null}
          <div className="trada-context-menu__actions">
            {sections.map((section, sectionIndex) => {
              const needsSectionDivider = sectionIndex > 0
              if (section.kind === 'group') {
                const groupLabelId = `${generatedId}-group-${sectionIndex}`
                return (
                  <Fragment key={`group-${sectionIndex}-${section.group}`}>
                    {needsSectionDivider ? <div className="trada-context-menu__separator" role="separator" /> : null}
                    <div
                      aria-labelledby={groupLabelId}
                      className="trada-context-menu__group"
                      role="group"
                    >
                      <div className="trada-context-menu__group-label" id={groupLabelId}>
                        {section.group}
                      </div>
                      {section.items.map((item, itemIndex) =>
                        renderItem(item, itemIndex > 0 && Boolean(item.dividerBefore)),
                      )}
                    </div>
                  </Fragment>
                )
              }
              return (
                <Fragment key={`ungrouped-${sectionIndex}`}>
                  {needsSectionDivider ? <div className="trada-context-menu__separator" role="separator" /> : null}
                  {section.items.map((item, itemIndex) =>
                    renderItem(item, itemIndex > 0 && Boolean(item.dividerBefore)),
                  )}
                </Fragment>
              )
            })}
          </div>
        </>
      ) : null}
    </FloatingPopover>
  )
}
