import { useCallback, useRef, useState, type SetStateAction } from 'react'

/** Each owning App keeps an independent editable draft and saved baseline. */
export function useModulePermissionDraft<T>(initial: T) {
  const initialRef = useRef(initial)
  const savedRef = useRef(initial)
  const [draft, setDraft] = useState<T>(initial)
  const [saved, setSaved] = useState<T>(initial)

  const replace = useCallback((next: T) => {
    savedRef.current = next
    setDraft(next)
    setSaved(next)
  }, [])

  const mergeSaved = useCallback((next: T) => {
    const previous = savedRef.current
    setDraft((current) => JSON.stringify(current) === JSON.stringify(previous) ? next : current)
    savedRef.current = next
    setSaved(next)
  }, [])

  const update = useCallback((next: SetStateAction<T>) => {
    setDraft(next)
  }, [])

  const reset = useCallback(() => {
    savedRef.current = initialRef.current
    setDraft(initialRef.current)
    setSaved(initialRef.current)
  }, [])

  return { draft, saved, replace, mergeSaved, reset, update }
}
