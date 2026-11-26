const refreshThreshold = 80
const indicatorOffset = 48
const maxPullOffset = 84
const settleTime = 340

type Refresh = () => void | boolean | Promise<void | boolean>

function rubberBandPullOffset(distance: number) {
  if (distance <= 0) return 0
  const scaled = distance * 0.68
  return Math.round((scaled * maxPullOffset) / (scaled + maxPullOffset * 0.45))
}

function triggerPullReadyHaptic() {
  if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') return
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) return
  try {
    navigator.vibrate(14)
  } catch {
    // Silent fallback on unsupported browsers.
  }
}

// Chrome's native reload is disabled by the shared base stylesheet.
export function installMobileRefresh(refresh: Refresh = reloadPage) {
  const body = document.body
  let pull: { target: Element; clientX: number; clientY: number; ready: boolean } | undefined
  let indicator: HTMLDivElement | undefined
  let busy = false
  let timer: number | undefined

  const clear = () => {
    window.clearTimeout(timer)
    pull = undefined
    busy = false
    indicator?.remove()
    indicator = undefined
    delete body.dataset.tradaPull
    delete body.dataset.tradaPullReady
    body.style.removeProperty('--trada-pull-offset')
    body.style.removeProperty('--trada-pull-progress')
  }
  const show = (state: string, message: string, offset: number, progress = 0, ready = false) => {
    if (!indicator) {
      indicator = document.createElement('div')
      indicator.className = 'trada-pull-refresh'
      indicator.setAttribute('role', 'status')
      body.prepend(indicator)
    }
    body.dataset.tradaPull = state
    body.dataset.tradaPullReady = ready ? 'true' : 'false'
    body.style.setProperty('--trada-pull-offset', `${offset}px`)
    body.style.setProperty('--trada-pull-progress', `${Math.max(0, Math.min(1, progress)).toFixed(3)}`)
    if (indicator.textContent !== message) indicator.textContent = message
  }
  const settle = () => {
    pull = undefined
    if (!indicator) return
    body.dataset.tradaPull = 'settling'
    body.dataset.tradaPullReady = 'false'
    body.style.setProperty('--trada-pull-offset', '0px')
    body.style.setProperty('--trada-pull-progress', '0')
    timer = window.setTimeout(clear, settleTime)
  }
  const fail = (message: string) => {
    show('feedback', message, indicatorOffset, 0, false)
    timer = window.setTimeout(settle, 1600)
  }
  const applyRefresh = async () => {
    busy = true
    if (!window.dispatchEvent(new window.Event('trada:before-page-refresh', { cancelable: true }))) {
      fail('请先保存或取消草稿，再刷新本页')
      return
    }
    show('loading', '正在刷新…', indicatorOffset, 1, true)
    const currentIndicator = indicator
    try {
      // A document reload needs a chance to paint before navigation starts.
      if (refresh === reloadPage) {
        await new Promise(resolve => window.setTimeout(resolve, 200))
        if (indicator !== currentIndicator) return
      }
      const refreshed = await refresh()
      if (indicator !== currentIndicator) return
      if (refreshed === false) fail('刷新失败，请重试')
      else settle()
    } catch {
      if (indicator === currentIndicator) fail('刷新失败，请重试')
    }
  }
  const atTop = (element: Element) => {
    if (!element.isConnected || window.scrollY > 0 || (window.visualViewport?.scale ?? 1) > 1.01) return false
    for (let node: Element | null = element; node; node = node.parentElement) {
      if (node.scrollTop > 0) return false
    }
    return true
  }

  document.addEventListener('touchstart', event => {
    if (busy) return
    if (pull) settle()
    const target = event.target
    if (event.touches.length !== 1 || !(target instanceof Element) ||
        target.closest('input, textarea, select, button, a, [contenteditable], [draggable="true"]') ||
        document.querySelector('dialog[open], [role="dialog"][aria-modal="true"]') ||
        window.getSelection()?.isCollapsed === false || !atTop(target)) return
    if (body.dataset.tradaPull === 'settling') clear()
    const { clientX, clientY } = event.touches[0]
    pull = { target, clientX, clientY, ready: false }
  }, { passive: true })

  document.addEventListener('touchmove', event => {
    if (!pull) return
    if (event.touches.length !== 1 || event.defaultPrevented || !atTop(pull.target)) return settle()
    const touch = event.touches[0]
    const distance = touch.clientY - pull.clientY
    const sideways = Math.abs(touch.clientX - pull.clientX)
    const dragging = body.dataset.tradaPull === 'dragging'
    if (distance < -8 || sideways > Math.max(10, distance * 0.6)) return settle()
    if (distance < 12 && !dragging) return
    if (!event.cancelable) return settle()
    event.preventDefault()
    window.clearTimeout(timer)
    const wasReady = pull.ready
    pull.ready = distance >= refreshThreshold
    if (!wasReady && pull.ready) triggerPullReadyHaptic()
    const progress = Math.min(1, Math.max(0, distance / refreshThreshold))
    const offset = rubberBandPullOffset(distance)
    show('dragging', pull.ready ? '松开刷新' : '继续下拉刷新', offset, progress, pull.ready)
  }, { passive: false })

  document.addEventListener('touchend', event => {
    if (!pull) return
    const ready = pull.ready && !event.touches.length && atTop(pull.target)
    pull = undefined
    if (ready) void applyRefresh()
    else settle()
  }, { passive: true })
  document.addEventListener('touchcancel', () => { if (pull) settle() }, { passive: true })
  window.addEventListener('pagehide', clear)
}

function reloadPage() {
  if (!window.navigator.onLine) return false
  window.location.reload()
}
