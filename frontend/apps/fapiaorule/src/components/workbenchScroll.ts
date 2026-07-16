type SidePanelOffsetInput = {
  flowTop: number
  flowHeight: number
  panelHeight: number
  stickyTop: number
}

export function calculateSidePanelOffset({ flowTop, flowHeight, panelHeight, stickyTop }: SidePanelOffsetInput) {
  const desiredOffset = stickyTop - flowTop
  const maximumOffset = Math.max(0, flowHeight - panelHeight)
  return Math.min(maximumOffset, Math.max(0, desiredOffset))
}

export function bindWorkbenchSidePanelScroll(flow: HTMLElement) {
  const scrollContainer = flow.closest<HTMLElement>('.main-content')
  const queue = flow.querySelector<HTMLElement>('.workbench-queue')
  const detail = flow.querySelector<HTMLElement>('.workbench-detail')
  if (!scrollContainer || !queue || !detail) return () => {}

  const desktopQuery = typeof window.matchMedia === 'function' ? window.matchMedia('(min-width: 1181px)') : null
  let frame = 0

  const update = () => {
    frame = 0
    const desktop = desktopQuery?.matches ?? scrollContainer.clientWidth >= 1181
    if (!desktop) {
      flow.style.removeProperty('--workbench-side-offset')
      return
    }
    const stickyTop = Number.parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--page-padding-y')) || 24
    const offset = calculateSidePanelOffset({
      flowTop: flow.getBoundingClientRect().top,
      flowHeight: flow.offsetHeight,
      panelHeight: Math.max(queue.offsetHeight, detail.offsetHeight),
      stickyTop,
    })
    flow.style.setProperty('--workbench-side-offset', `${Math.round(offset)}px`)
  }
  const schedule = () => {
    if (frame) return
    frame = window.requestAnimationFrame(update)
  }

  scrollContainer.addEventListener('scroll', schedule, { passive: true })
  window.addEventListener('resize', schedule)
  desktopQuery?.addEventListener('change', schedule)
  const resizeObserver = typeof ResizeObserver === 'function' ? new ResizeObserver(schedule) : null
  resizeObserver?.observe(flow)
  resizeObserver?.observe(queue)
  resizeObserver?.observe(detail)
  schedule()

  return () => {
    if (frame) window.cancelAnimationFrame(frame)
    scrollContainer.removeEventListener('scroll', schedule)
    window.removeEventListener('resize', schedule)
    desktopQuery?.removeEventListener('change', schedule)
    resizeObserver?.disconnect()
    flow.style.removeProperty('--workbench-side-offset')
  }
}
