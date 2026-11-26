export type HapticKind = 'selection' | 'confirm' | 'boundary' | 'refresh'

const HAPTIC_PATTERNS: Record<HapticKind, number | number[]> = {
  selection: 8,
  confirm: 12,
  boundary: [10, 28, 10],
  refresh: 14,
}

/**
 * Fires a subtle tactile vibration on supporting touch devices and silently
 * degrades to a no-op when unsupported (iOS Safari, desktop) or when
 * reduced motion is requested.
 */
export function triggerHaptic(kind: HapticKind = 'selection'): boolean {
  if (typeof navigator === 'undefined' || typeof navigator.vibrate !== 'function') return false
  if (typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches) {
    return false
  }
  try {
    return Boolean(navigator.vibrate(HAPTIC_PATTERNS[kind]))
  } catch {
    return false
  }
}
