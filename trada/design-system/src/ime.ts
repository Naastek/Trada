export type KeyboardLikeEvent = {
  isComposing?: boolean
  key?: string
  keyCode?: number
  nativeEvent?: {
    isComposing?: boolean
    key?: string
    keyCode?: number
  }
}

/**
 * Stateless IME composition guard covering standard `isComposing` / `key === 'Process'`
 * and the macOS Safari / WebKit `compositionend` trailing `keydown` frame where `isComposing`
 * has already flipped to `false` while `keyCode` remains `229`.
 */
export function isComposingEvent(event: KeyboardLikeEvent | null | undefined): boolean {
  if (!event) return false
  const native = event.nativeEvent ?? event
  return Boolean(
    native.isComposing
    || event.isComposing
    || native.key === 'Process'
    || event.key === 'Process'
    || native.keyCode === 229
    || event.keyCode === 229,
  )
}
