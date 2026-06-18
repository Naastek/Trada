import { useEffect, useState } from 'react'

export function useViewState<T extends string>(initialValue: T) {
  const [value, setValue] = useState<T>(initialValue)

  useEffect(() => {
    const url = new URL(window.location.href)
    url.searchParams.set('view', value)
    window.history.replaceState(null, '', `${url.pathname}?${url.searchParams.toString()}${url.hash}`)
  }, [value])

  return [value, setValue] as const
}
