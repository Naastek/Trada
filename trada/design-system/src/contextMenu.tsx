import type { ReactNode, RefObject } from 'react'
import { Button } from './controls'
import { FloatingPopover, type FloatingPoint } from './floating'

export interface ContextMenuItem {
  key: string
  label: ReactNode
  icon?: ReactNode
  variant?: 'secondary' | 'danger'
  disabled?: boolean
  onSelect: () => void
}

export interface ContextMenuProps {
  open: boolean
  anchorPoint?: FloatingPoint
  anchorRef?: RefObject<HTMLElement | null>
  id?: string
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

/** Shared vertical context menu built on FloatingPopover for tables, trees and list rows. */
export function ContextMenu({
  open,
  anchorPoint,
  anchorRef,
  id,
  label = '操作菜单',
  title,
  subtitle,
  items,
  width = 236,
  exclusiveGroup,
  initialFocus = false,
  returnFocusRef,
  mobileSheet = true,
  className,
  onClose,
}: ContextMenuProps) {
  return (
    <FloatingPopover
      anchorPoint={anchorPoint ?? (anchorRef ? undefined : { x: 0, y: 0 })}
      anchorRef={anchorRef}
      className={['trada-context-menu', className].filter(Boolean).join(' ')}
      exclusiveGroup={exclusiveGroup}
      id={id}
      initialFocus={initialFocus}
      label={label}
      mobileSheet={mobileSheet}
      onClose={() => onClose(true)}
      open={open}
      returnFocusRef={returnFocusRef}
      role="menu"
      width={width}
    >
      {open ? (
        <>
          {title || subtitle ? (
            <div className="trada-context-menu__header">
              {title ? <strong>{title}</strong> : null}
              {subtitle ? <span>{subtitle}</span> : null}
            </div>
          ) : null}
          <div className="trada-context-menu__actions">
            {items.map((item) => (
              <Button
                disabled={item.disabled}
                icon={item.icon}
                key={item.key}
                onClick={() => {
                  onClose(false)
                  item.onSelect()
                }}
                role="menuitem"
                variant={item.variant === 'danger' ? 'danger' : 'secondary'}
              >
                {item.label}
              </Button>
            ))}
          </div>
        </>
      ) : null}
    </FloatingPopover>
  )
}
