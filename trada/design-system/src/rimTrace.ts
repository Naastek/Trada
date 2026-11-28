/* Hairline Specular Rim-Trace Engine (v9)
 * Single delegated pointermove + requestAnimationFrame controller that illuminates
 * only the hairline border ring of nearby .trada-specular-card / .specular-card elements
 * with zero internal light orbs.
 */

export interface RimTraceOptions {
  root?: ParentNode | null
  selector?: string
  proximityRadius?: number
}

export interface RimTraceController {
  simulatePointer: (clientX: number, clientY: number) => void
  clear: () => void
  destroy: () => void
}

const DEFAULT_SELECTOR = '.trada-specular-card, .specular-card'
const DEFAULT_PROXIMITY_RADIUS = 165

export function createRimTraceController(options: RimTraceOptions = {}): RimTraceController {
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return { simulatePointer() {}, clear() {}, destroy() {} }
  }

  const scope = options.root ?? document
  const selector = options.selector ?? DEFAULT_SELECTOR
  const proximityRadius = options.proximityRadius ?? DEFAULT_PROXIMITY_RADIUS
  let rafId: number | null = null
  let pendingPoint: { x: number; y: number } | null = null
  let activeCards = new Set<HTMLElement>()

  function applyPoint(clientX: number, clientY: number) {
    const cards = scope.querySelectorAll<HTMLElement>(selector)
    const nextActive = new Set<HTMLElement>()

    cards.forEach((card) => {
      const rect = card.getBoundingClientRect()
      if (rect.width === 0 || rect.height === 0) return

      const dx = Math.max(rect.left - clientX, 0, clientX - rect.right)
      const dy = Math.max(rect.top - clientY, 0, clientY - rect.bottom)
      const dist = Math.hypot(dx, dy)

      if (dist < proximityRadius) {
        const localX = clientX - rect.left
        const localY = clientY - rect.top
        const falloff = dist === 0 ? 1 : Math.pow(1 - dist / proximityRadius, 1.35) * 0.88
        card.style.setProperty('--rim-x', `${localX.toFixed(1)}px`)
        card.style.setProperty('--rim-y', `${localY.toFixed(1)}px`)
        card.style.setProperty('--rim-opacity', falloff.toFixed(3))
        card.classList.add('is-rim-lit')
        nextActive.add(card)
      } else if (activeCards.has(card) || card.classList.contains('is-rim-lit')) {
        card.style.setProperty('--rim-opacity', '0')
        card.classList.remove('is-rim-lit')
      }
    })

    activeCards = nextActive
  }

  function clearAll() {
    activeCards.forEach((card) => {
      card.style.setProperty('--rim-opacity', '0')
      card.classList.remove('is-rim-lit')
    })
    activeCards.clear()
  }

  function schedulePoint(x: number, y: number) {
    pendingPoint = { x, y }
    if (rafId !== null) return
    rafId = window.requestAnimationFrame(() => {
      rafId = null
      if (pendingPoint) {
        const { x: px, y: py } = pendingPoint
        pendingPoint = null
        applyPoint(px, py)
      }
    })
  }

  function onPointerMove(e: PointerEvent) {
    if (e.pointerType === 'touch') return
    schedulePoint(e.clientX, e.clientY)
  }

  function onPointerLeave() {
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId)
      rafId = null
    }
    pendingPoint = null
    clearAll()
  }

  window.addEventListener('pointermove', onPointerMove, { passive: true })
  document.addEventListener('pointerleave', onPointerLeave, { passive: true })
  window.addEventListener('blur', onPointerLeave, { passive: true })

  return {
    simulatePointer(clientX: number, clientY: number) {
      applyPoint(clientX, clientY)
    },
    clear: clearAll,
    destroy() {
      window.removeEventListener('pointermove', onPointerMove)
      document.removeEventListener('pointerleave', onPointerLeave)
      window.removeEventListener('blur', onPointerLeave)
      if (rafId !== null) window.cancelAnimationFrame(rafId)
      clearAll()
    },
  }
}
