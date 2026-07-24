import { useEffect, useState } from 'react'
import { replaceSearchParams } from '@trada/shared/navigationState'

export function useViewState<T extends string>(initialValue: T) {
  const [value, setValue] = useState<T>(initialValue)

  useEffect(() => {
    replaceSearchParams({ view: value })
  }, [value])

  return [value, setValue] as const
}
