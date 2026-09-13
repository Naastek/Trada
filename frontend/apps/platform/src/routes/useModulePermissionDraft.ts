import { useCallback, useRef, useState, type SetStateAction } from 'react'

/** Each owning App keeps an independent editable draft and saved baseline. */
export function useModulePermissionDraft<T>(initial: T) {
  const initialRef = useRef(initial)
  const [draft, setDraft] = useState<T>(initial)
  const [saved, setSaved] = useState<T>(initial)

  const replace = useCallback((next: T) => {
    setDraft(next)
    setSaved(next)
  }, [])

  const update = useCallback((next: SetStateAction<T>) => {
    setDraft(next)
  }, [])

  const reset = useCallback(() => {
    setDraft(initialRef.current)
    setSaved(initialRef.current)
  }, [])

  return { draft, saved, replace, reset, update }
}
