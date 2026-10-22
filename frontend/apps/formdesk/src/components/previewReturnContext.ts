import { createContext, useContext } from 'react'

export const PreviewReturnContext = createContext<{ prepare: () => void; restore: () => void }>({ prepare: () => undefined, restore: () => undefined })

export function usePreviewReturn() {
  return useContext(PreviewReturnContext)
}
