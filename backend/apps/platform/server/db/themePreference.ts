import type { DatabaseSync } from 'node:sqlite'

export const THEME_PREFERENCES = ['turquoise', 'indigo', 'terracotta', 'graphite'] as const
export type ThemePreference = typeof THEME_PREFERENCES[number]
export interface ThemePreferenceSnapshot {
  theme: ThemePreference
  revision: number
}

export function isThemePreference(value: unknown): value is ThemePreference {
  return typeof value === 'string' && THEME_PREFERENCES.some((theme) => theme === value)
}

export function createThemePreferenceStore(db: DatabaseSync) {
  return {
    getThemePreference(accountId: string): ThemePreferenceSnapshot {
      const row = db.prepare('select theme_preference, theme_revision from shared_accounts where id = ?')
        .get(accountId) as { theme_preference: string; theme_revision: number } | undefined
      if (!row || !isThemePreference(row.theme_preference) || !Number.isSafeInteger(row.theme_revision) || row.theme_revision < 0) {
        throw new Error('Platform theme preference unavailable')
      }
      return { theme: row.theme_preference, revision: row.theme_revision }
    },
    setThemePreference(accountId: string, theme: ThemePreference, expectedRevision: number): ThemePreferenceSnapshot | null {
      const row = db.prepare(`update shared_accounts
        set theme_preference = ?, theme_revision = theme_revision + 1
        where id = ? and status = 'active' and theme_revision = ? and theme_revision < ?
        returning theme_preference, theme_revision`)
        .get(theme, accountId, expectedRevision, Number.MAX_SAFE_INTEGER) as { theme_preference: string; theme_revision: number } | undefined
      return row ? { theme: row.theme_preference as ThemePreference, revision: row.theme_revision } : null
    },
  }
}
