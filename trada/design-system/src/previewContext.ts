import { createContext, useContext, type ReactNode } from 'react'

export const PreviewChromeContext = createContext<{ action: ReactNode; banner: ReactNode; onOpenPreview?: () => void; previewBusy?: boolean; refreshIdentity?: () => Promise<void> } | null>(null)
export function usePreviewChrome() { return useContext(PreviewChromeContext) }
