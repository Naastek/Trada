export const TRADA_PAGE_CASCADE_DURATION_MS = 180
export const TRADA_TAB_CASCADE_DURATION_MS = 160
export const TRADA_PAGE_SETTLE_DURATION_MS = 160

const MAX_CASCADE_SLOTS = 8
const MAX_UNWRAP_DEPTH = 4

const NON_VISUAL_TAGS = new Set([
  'SCRIPT',
  'STYLE',
  'TEMPLATE',
  'NOSCRIPT',
  'LINK',
  'META',
])

const LEAF_BLOCK_TAGS = new Set([
  'HEADER',
  'FORM',
  'TABLE',
  'ARTICLE',
  'NAV',
  'ASIDE',
  'FOOTER',
  'UL',
  'OL',
  'FIGURE',
  'CANVAS',
  'SVG',
  'BUTTON',
  'INPUT',
  'SELECT',
  'TEXTAREA',
  'P',
  'H1',
  'H2',
  'H3',
  'H4',
])

const SEMANTIC_SURFACE_CLASSES = [
  'panel',
  'card',
  'trada-panel',
  'trada-section',
  'workspace-header',
  'trada-workspace-tabs__bar',
  'trada-dynamic-summary',
  'table-toolbar',
  'table-viewport',
  'trada-data-table-shell',
  'trada-page-skeleton__toolbar',
  'trada-page-skeleton__summary',
  'trada-page-skeleton__surface',
  'empty-state',
  'error-message',
  'success-message',
]

const ALWAYS_UNWRAP_CLASSES = [
  'workspace',
  'stoka-page',
  'workspace-content',
  'trada-workspace-tabs-page',
  'trada-workspace-tabs__panel',
  'stack',
  'trada-section__body',
  'trada-page-skeleton',
  'expenses-keepalive-workbench',
]

export interface CascadeTiming {
  delayMs: number
  durationMs: number
}

export function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches
}

export function isVisibleCascadeElement(node: Element): node is HTMLElement {
  if (node.nodeType !== 1) return false
  const el = node as HTMLElement
  if (NON_VISUAL_TAGS.has(el.tagName)) return false
  if (el.hidden) return false
  if (el.style?.display === 'none') return false
  if (el.getAttribute('aria-hidden') === 'true') return false
  if (el.classList?.contains('sr-only')) return false
  return true
}

function hasAnyClass(el: HTMLElement, classes: readonly string[]): boolean {
  for (let i = 0; i < classes.length; i += 1) {
    if (el.classList.contains(classes[i])) return true
  }
  return false
}

function visibleChildrenOf(el: HTMLElement): HTMLElement[] {
  const result: HTMLElement[] = []
  for (let i = 0; i < el.children.length; i += 1) {
    const child = el.children.item(i)
    if (child && isVisibleCascadeElement(child)) {
      result.push(child)
    }
  }
  return result
}

function shouldUnwrapContainer(el: HTMLElement, visibleChildren: HTMLElement[]): boolean {
  if (visibleChildren.length === 0) return false
  if (el.hasAttribute('data-trada-cascade-unit')) return false
  if (hasAnyClass(el, ALWAYS_UNWRAP_CLASSES)) return true
  if (LEAF_BLOCK_TAGS.has(el.tagName)) return false
  if (hasAnyClass(el, SEMANTIC_SURFACE_CLASSES)) return false
  if (el.classList.contains('loading-state') && !el.classList.contains('trada-page-skeleton')) return false

  // Plain structural wrapper (e.g. keep-alive <div>, <main>, or view wrapper)
  if (el.tagName === 'DIV' || el.tagName === 'MAIN') {
    if (visibleChildren.length === 1) return true
    // Unwrap wrapper divs whose children are block sections/panels/containers
    const hasBlockChild = visibleChildren.some(
      (child) =>
        hasAnyClass(child, SEMANTIC_SURFACE_CLASSES) ||
        hasAnyClass(child, ALWAYS_UNWRAP_CLASSES) ||
        child.tagName === 'SECTION' ||
        child.tagName === 'HEADER' ||
        child.tagName === 'DIV' ||
        child.tagName === 'FORM' ||
        child.tagName === 'ARTICLE',
    )
    if (hasBlockChild) return true
  }
  return false
}

export function collectCascadeTargets(container: HTMLElement | null): HTMLElement[] {
  if (!container) return []

  const collect = (parent: HTMLElement, depth: number): HTMLElement[] => {
    const children = visibleChildrenOf(parent)
    if (children.length === 0) return []
    const targets: HTMLElement[] = []
    for (let i = 0; i < children.length; i += 1) {
      const child = children[i]
      if (depth < MAX_UNWRAP_DEPTH) {
        const grandChildren = visibleChildrenOf(child)
        if (shouldUnwrapContainer(child, grandChildren)) {
          const nested = collect(child, depth + 1)
          if (nested.length > 0) {
            targets.push(...nested)
            continue
          }
        }
      }
      targets.push(child)
    }
    return targets
  }

  return collect(container, 0)
}

export function computeCascadeTimings(count: number, totalDurationMs: number): CascadeTiming[] {
  if (count <= 0) return []
  const total = Math.max(120, Math.round(totalDurationMs))
  if (count === 1) {
    return [{ delayMs: 0, durationMs: total }]
  }
  const slotCount = Math.min(count, MAX_CASCADE_SLOTS)
  const maxDelay = Math.min(Math.round(total * 0.28), (slotCount - 1) * 16)
  const itemDuration = Math.max(96, total - maxDelay)
  const normalizedMaxDelay = Math.max(0, total - itemDuration)
  return Array.from({ length: count }, (_, index) => {
    const slot = Math.min(index, slotCount - 1)
    const delayMs = slotCount <= 1 ? 0 : Math.round((slot / (slotCount - 1)) * normalizedMaxDelay)
    return { delayMs, durationMs: itemDuration }
  })
}

export function clearCascadeTargets(nodes: HTMLElement[]): void {
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes[i]
    node.removeAttribute('data-trada-cascade')
    node.style.removeProperty('--trada-cascade-delay')
    node.style.removeProperty('--trada-cascade-duration')
  }
  nodes.length = 0
}

export function applyTopDownCascade(
  container: HTMLElement | null,
  previousNodes: HTMLElement[],
  options: {
    durationMs: number
    pulse: 0 | 1
    settled?: boolean
  },
): HTMLElement[] {
  clearCascadeTargets(previousNodes)
  if (!container || prefersReducedMotion()) return []

  const targets = collectCascadeTargets(container)
  if (targets.length === 0) return []

  const timings = computeCascadeTimings(targets.length, options.durationMs)
  const token = `${options.settled ? 'settled-' : ''}${options.pulse === 0 ? 'a' : 'b'}`

  for (let i = 0; i < targets.length; i += 1) {
    const target = targets[i]
    const timing = timings[i]
    target.style.setProperty('--trada-cascade-delay', `${timing.delayMs}ms`)
    target.style.setProperty('--trada-cascade-duration', `${timing.durationMs}ms`)
    target.setAttribute('data-trada-cascade', token)
  }

  previousNodes.push(...targets)
  return targets
}
