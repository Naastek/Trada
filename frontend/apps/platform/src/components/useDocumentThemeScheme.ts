import { useEffect, useState } from 'react'
import type { CharWaveScheme } from '@trada/ui/motion'
import { useTheme } from '@trada/ui/theme'

function readDocumentScheme(): CharWaveScheme {
  if (typeof document === 'undefined') return 'light'
  return document.documentElement.dataset.themeScheme === 'dark' ? 'dark' : 'light'
}

export function useDocumentThemeScheme(): CharWaveScheme {
  const { available, scheme: contextScheme } = useTheme()
  const [domScheme, setDomScheme] = useState<CharWaveScheme>(() => readDocumentScheme())

  useEffect(() => {
    if (typeof document === 'undefined' || typeof MutationObserver === 'undefined') return undefined
    const root = document.documentElement
    const sync = () => setDomScheme(readDocumentScheme())
    sync()
    const observer = new MutationObserver(sync)
    observer.observe(root, { attributes: true, attributeFilter: ['data-theme-scheme'] })
    return () => observer.disconnect()
  }, [])

  if (available && contextScheme) return contextScheme
  return domScheme
}
