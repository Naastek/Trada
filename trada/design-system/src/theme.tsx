import { createContext, useContext, useLayoutEffect, type ReactNode } from 'react'
import { Check } from 'lucide-react'

export const THEME_PRESETS = [
  { id: 'turquoise', label: '松石绿' },
  { id: 'indigo', label: '靛蓝' },
  { id: 'terracotta', label: '赭石' },
  { id: 'graphite', label: '石墨' },
] as const
export type ThemeId = (typeof THEME_PRESETS)[number]['id']
export type ThemeScheme = 'light' | 'dark'
export const DEFAULT_THEME: ThemeId = 'turquoise'

/** Resolved brand status-bar colors matching `--color-sidebar-bg` in tokens.css. */
export const THEME_STATUS_BAR_COLORS: Record<ThemeScheme, Record<ThemeId, string>> = {
  light: {
    turquoise: '#15241f',
    indigo: '#1a2f47',
    terracotta: '#5b2e1c',
    graphite: '#262b27',
  },
  dark: {
    turquoise: '#14241c',
    indigo: '#172435',
    terracotta: '#2a1d17',
    graphite: '#1b241d',
  },
}

export function getThemeStatusBarColor(theme: ThemeId, scheme: ThemeScheme = 'light'): string {
  const palette = THEME_STATUS_BAR_COLORS[scheme] ?? THEME_STATUS_BAR_COLORS.light
  return palette[theme] ?? THEME_STATUS_BAR_COLORS.light[DEFAULT_THEME]
}

function syncThemeColorMeta(color: string) {
  if (typeof document === 'undefined' || !document.head) return
  let meta = document.head.querySelector<HTMLMetaElement>('meta[name="theme-color"]:not([media])')
    ?? document.head.querySelector<HTMLMetaElement>('meta[name="theme-color"]')
  if (!meta) {
    meta = document.createElement('meta')
    meta.name = 'theme-color'
    document.head.appendChild(meta)
  }
  meta.content = color
}

export function isThemeId(value: unknown): value is ThemeId {
  return THEME_PRESETS.some((preset) => preset.id === value)
}

export interface ThemeProviderProps {
  theme: ThemeId
  /** Controlled appearance only; does not change the account's stored brand preference. */
  scheme?: ThemeScheme
  onThemeChange: (theme: ThemeId) => void
  saving?: boolean
  readOnly?: boolean
  readOnlyReason?: string
  error?: string | null
  onRetry?: () => void
  children: ReactNode
}
interface ThemeContextValue extends Omit<ThemeProviderProps, 'children'> { available: boolean }
const ThemeContext = createContext<ThemeContextValue>({
  theme: DEFAULT_THEME, onThemeChange: () => undefined, readOnly: true, available: false,
})

/** Controlled rendering only. Account, persistence and request ordering belong to the product root. */
export function ThemeProvider({ children, ...value }: ThemeProviderProps) {
  useLayoutEffect(() => {
    const scheme = value.scheme ?? 'light'
    document.documentElement.dataset.theme = value.theme
    document.documentElement.dataset.themeScheme = scheme
    syncThemeColorMeta(getThemeStatusBarColor(value.theme, scheme))
    return () => {
      document.documentElement.dataset.theme = DEFAULT_THEME
      delete document.documentElement.dataset.themeScheme
      syncThemeColorMeta(getThemeStatusBarColor(DEFAULT_THEME, 'light'))
    }
  }, [value.theme, value.scheme])
  return <ThemeContext.Provider value={{ ...value, available: true }}>{children}</ThemeContext.Provider>
}

export function useTheme() { return useContext(ThemeContext) }

/** Shared desktop and mobile choices. The enclosing disclosure owns close and focus restoration. */
export function ThemeSelector({ onSelect, withinMenu = false }: { onSelect?: () => void; withinMenu?: boolean }) {
  const { available, theme, onThemeChange, saving, readOnly, readOnlyReason, error, onRetry } = useTheme()
  if (!available) return null
  return <div className="theme-selector" role={withinMenu ? 'group' : 'menu'} aria-label="外观主题">
    <div className="theme-selector__heading">外观主题{saving ? <span role="status">保存中</span> : null}</div>
    <div className="theme-selector__choices" role="group" aria-label="选择外观主题" onKeyDown={(event) => {
      if (withinMenu || !['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(event.key)) return
      const items = Array.from(event.currentTarget.querySelectorAll<HTMLButtonElement>('button:not(:disabled)'))
      if (!items.length) return
      event.preventDefault()
      const current = items.indexOf(document.activeElement as HTMLButtonElement)
      const next = event.key === 'Home' ? 0 : event.key === 'End' ? items.length - 1
        : ['ArrowDown', 'ArrowRight'].includes(event.key) ? (current + 1) % items.length : (current <= 0 ? items.length : current) - 1
      items[next]?.focus({ preventScroll: true })
    }}>
      {THEME_PRESETS.map((preset) => <button type="button" role="menuitemradio" aria-checked={theme === preset.id}
        className="theme-selector__choice" disabled={readOnly} key={preset.id}
        onClick={() => { onThemeChange(preset.id); onSelect?.() }}>
        <span className="theme-selector__swatch" data-theme-swatch={preset.id} aria-hidden="true" />
        <span>{preset.label}</span>{theme === preset.id ? <Check size={14} aria-hidden="true" /> : null}
      </button>)}
    </div>
    {readOnly ? <p className="theme-selector__status">{readOnlyReason ?? '只读模拟中不可修改'}</p> : null}
    {error ? <p role="alert" className="theme-selector__error">{error}</p> : null}
    {error && onRetry ? <button type="button" role="menuitem" className="theme-selector__retry" onClick={onRetry}>{readOnly ? '重新读取' : '重试外观主题设置'}</button> : null}
  </div>
}
