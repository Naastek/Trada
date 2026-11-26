import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { ScrollArea } from './scrollArea'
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
  const pillRef = useRef<HTMLSpanElement>(null)
  const lineRef = useRef<HTMLSpanElement>(null)
  const prevIndexRef = useRef<number | null>(null)
  const hasMeasuredRef = useRef(false)
  const [gliderReady, setGliderReady] = useState(false)
  const [slideState, setSlideState] = useState<{ dir: 'left' | 'right' | null; pulse: number }>({ dir: null, pulse: 0 })
  const selectedIndex = options.findIndex((option) => option.value === value)

  useEffect(() => {
    if (prevIndexRef.current !== null && selectedIndex >= 0 && prevIndexRef.current !== selectedIndex) {
      const dir = selectedIndex > prevIndexRef.current ? 'right' : 'left'
      setSlideState((current) => ({ dir, pulse: current.pulse + 1 }))
    }
    if (selectedIndex >= 0) {
      prevIndexRef.current = selectedIndex
    }
  }, [selectedIndex])

  useLayoutEffect(() => {
    const list = listRef.current
    if (!list) return
    const selected = list.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')
    const pill = pillRef.current
    const line = lineRef.current
    if (!selected || !pill || !line || selected.offsetWidth <= 0) return
    if (!hasMeasuredRef.current) {
      pill.dataset.instant = 'true'
      line.dataset.instant = 'true'
    }
    pill.style.width = `${selected.offsetWidth}px`
    pill.style.transform = `translate3d(${selected.offsetLeft}px, 0, 0)`
    line.style.width = `${Math.max(16, selected.offsetWidth - 16)}px`
    line.style.transform = `translate3d(${selected.offsetLeft + 8}px, 0, 0)`
    if (!hasMeasuredRef.current) {
      hasMeasuredRef.current = true
      setGliderReady(true)
      window.requestAnimationFrame(() => {
        if (pillRef.current) delete pillRef.current.dataset.instant
        if (lineRef.current) delete lineRef.current.dataset.instant
      })
    }
  }, [value, selectedIndex, options.length])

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
      const pill = pillRef.current
      const line = lineRef.current
      if (pill && line && selected.offsetWidth > 0) {
        pill.style.width = `${selected.offsetWidth}px`
        pill.style.transform = `translate3d(${selected.offsetLeft}px, 0, 0)`
        line.style.width = `${Math.max(16, selected.offsetWidth - 16)}px`
        line.style.transform = `translate3d(${selected.offsetLeft + 8}px, 0, 0)`
      }
    }
    revealSelection()
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(revealSelection)
    observer?.observe(list)
    return () => observer?.disconnect()
  }, [value, selectedIndex])

  const panelDirClass = slideState.dir
    ? `trada-workspace-tabs__panel--enter-${slideState.dir} trada-workspace-tabs__panel--pulse-${slideState.pulse % 2 === 0 ? 'a' : 'b'}`
    : ''

  return (
    <Page title={title} className="trada-workspace-tabs-page">
      {beforeTabs}
      <div className="trada-workspace-tabs__bar" role="toolbar" aria-label={`${label}切换`}>
        <ScrollArea
          className="trada-workspace-tabs__scroll"
          ref={listRef}
          viewportClassName={['trada-workspace-tabs__list', gliderReady ? 'trada-workspace-tabs__list--gliding' : ''].filter(Boolean).join(' ')}
          viewportProps={{ role: 'tablist', 'aria-label': label, 'aria-orientation': 'horizontal' }}
        >
          <span aria-hidden="true" className="trada-workspace-tabs__pill" ref={pillRef} />
          <span aria-hidden="true" className="trada-workspace-tabs__indicator" ref={lineRef} />
          {options.map((option, index) => (
            <button
              key={option.value}
              id={`${id}-tab-${index}`}
              className={['trada-workspace-tabs__tab', option.value === value ? 'trada-workspace-tabs__tab--active' : ''].filter(Boolean).join(' ')}
              role="tab"
              type="button"
              aria-selected={option.value === value}
              aria-controls={`${id}-panel`}
              tabIndex={index === selectedIndex ? 0 : -1}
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
              {option.icon}
              <span>{option.label}</span>
            </button>
          ))}
        </ScrollArea>
        {actions ? <div className="trada-workspace-tabs__actions">{actions}</div> : null}
      </div>
      <div
        id={`${id}-panel`}
        className={['trada-workspace-tabs__panel', panelDirClass].filter(Boolean).join(' ')}
        role="tabpanel"
        aria-labelledby={selectedIndex < 0 ? undefined : `${id}-tab-${selectedIndex}`}
        tabIndex={0}
      >
        {children}
      </div>
    </Page>
  )
}
