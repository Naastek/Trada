import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { openTradaSqlite } from './sqlite.js'

describe('openTradaSqlite', () => {
  it('enables WAL, busy_timeout=5000, and foreign_keys=ON by default for file databases', () => {
    const dir = mkdtempSync(join(tmpdir(), 'trada-sqlite-test-'))
    const file = join(dir, 'app.sqlite')
    const db = openTradaSqlite(file)
    try {
      const journal = db.prepare('pragma journal_mode').get() as { journal_mode: string }
      const timeout = db.prepare('pragma busy_timeout').get() as { timeout: number }
      const fk = db.prepare('pragma foreign_keys').get() as { foreign_keys: number }
      expect(journal.journal_mode.toLowerCase()).toBe('wal')
      expect(timeout.timeout).toBe(5000)
      expect(fk.foreign_keys).toBe(1)
    } finally {
      db.close()
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('supports overriding busyTimeoutMs and foreignKeys', () => {
    const db = openTradaSqlite(':memory:', { busyTimeoutMs: 0, foreignKeys: false })
    try {
      const timeout = db.prepare('pragma busy_timeout').get() as { timeout: number }
      const fk = db.prepare('pragma foreign_keys').get() as { foreign_keys: number }
      expect(timeout.timeout).toBe(0)
      expect(fk.foreign_keys).toBe(0)
    } finally {
      db.close()
    }
  })
})
