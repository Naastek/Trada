export type ThemeMode = 'sage' | 'blue' | 'mono'

export const THEME_MODES: readonly ThemeMode[] = ['sage', 'blue', 'mono']

export const DEFAULT_THEME_MODE: ThemeMode = 'sage'

export const TRADA_THEME_OPTIONS: ReadonlyArray<{ mode: ThemeMode; label: string }> = [
  { mode: 'sage', label: '松石绿' },
  { mode: 'blue', label: '海港蓝' },
  { mode: 'mono', label: '黑白' },
]

export function isTradaThemeMode(value: string | null): value is ThemeMode {
  return THEME_MODES.includes(value as ThemeMode)
}
