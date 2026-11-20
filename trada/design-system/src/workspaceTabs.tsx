import { useEffect, useId, useRef, type ReactNode } from 'react'
import { ScrollArea } from './scrollArea'
import { Button } from './controls'
import { Page } from './surfaces'

export interface WorkspaceTab<Value extends string> {
  value: Value
  label: string
  icon?: ReactNode
}

export interface WorkspaceTabsPageProps<Value extends string> {
  title: string
  label: string
  options: readonly WorkspaceTab<Value>[]
  value: Value
  onChange: (value: Value) => void
  actions?: ReactNode
  beforeTabs?: ReactNode
  children: ReactNode
}

/** Callers own URL validation, permissions and panel lifetimes. */
export function WorkspaceTabsPage<Value extends string>({
  title, label, options, value, onChange, actions, beforeTabs, children,
}: WorkspaceTabsPageProps<Value>) {
  const id = useId()
  const listRef = useRef<HTMLDivElement>(null)
  const selectedIndex = options.findIndex((option) => option.value === value)


  useEffect(() => {
    const list = listRef.current
    if (!list) return
    const revealSelection = () => {
      const selected = list.querySelector<HTMLElement>('[aria-selected="true"]')
      if (!selected) return
      const tabRect = selected.getBoundingClientRect()
      const listRect = list.getBoundingClientRect()
      if (tabRect.left < listRect.left) list.scrollLeft -= listRect.left - tabRect.left
      else if (tabRect.right > listRect.right) list.scrollLeft += tabRect.right - listRect.right
    }
    revealSelection()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(revealSelection)
    observer?.observe(list)
    return () => observer?.disconnect()
  }, [value, selectedIndex])

  return (
    <Page title={title} className="trada-workspace-tabs-page">
      {beforeTabs}
      <div className="trada-workspace-tabs__bar" role="toolbar" aria-label={`${label}切换`}>
        <ScrollArea className="trada-workspace-tabs__scroll" ref={listRef} viewportClassName="trada-workspace-tabs__list" viewportProps={{ role: 'tablist', 'aria-label': label, 'aria-orientation': 'horizontal' }}>
          {options.map((option, index) => (
            <Button
              key={option.value}
              id={`${id}-tab-${index}`}
              className="trada-workspace-tabs__tab"
              role="tab"
              variant={option.value === value ? 'primary' : 'secondary'}
              aria-selected={option.value === value}
              aria-controls={`${id}-panel`}
              tabIndex={index === selectedIndex ? 0 : -1}
              icon={option.icon}
              onClick={() => onChange(option.value)}
              onKeyDown={(event) => {
                const next = event.key === 'ArrowRight' ? (index + 1) % options.length
                  : event.key === 'ArrowLeft' ? (index - 1 + options.length) % options.length
                    : event.key === 'Home' ? 0
                      : event.key === 'End' ? options.length - 1 : null
                if (next === null) return
                event.preventDefault()
                onChange(options[next].value)
                listRef.current?.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus({ preventScroll: true })
              }}
            >
              {option.label}
            </Button>
          ))}
        </ScrollArea>
        {actions ? <div className="trada-workspace-tabs__actions">{actions}</div> : null}
      </div>
      <div id={`${id}-panel`} className="trada-workspace-tabs__panel" role="tabpanel" aria-labelledby={selectedIndex < 0 ? undefined : `${id}-tab-${selectedIndex}`} tabIndex={0}>
        {children}
      </div>
    </Page>
  )
}
