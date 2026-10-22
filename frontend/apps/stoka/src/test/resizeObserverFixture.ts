import { vi } from 'vitest'

// Track subscriptions without inventing layout measurements in jsdom.
export function installResizeObserverFixture() {
  const targets = new Map<object, Set<Element>>()
  class Observer {
    observe(target: Element) {
      const observed = targets.get(this) ?? new Set<Element>()
      observed.add(target)
      targets.set(this, observed)
    }

    unobserve(target: Element) {
      const observed = targets.get(this)
      observed?.delete(target)
      if (observed?.size === 0) targets.delete(this)
    }

    disconnect() {
      targets.delete(this)
    }
  }

  vi.stubGlobal('ResizeObserver', Observer)
  return { activeTargets: () => [...targets.values()].flatMap(observed => [...observed]) }
}
