import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
import { createRepository, createBootstrapDataFingerprint } from './repository.js'

it('preserves warehouse reads and cache fingerprints when a legacy database retains additional columns', () => {
  const directory = mkdtempSync(join(tmpdir(), 'formdesk-auto-legacy-'))
  const path = join(directory, 'test.sqlite')
  const repository = createRepository({ sqlitePath: path })
  const warehouses = repository.listRecords('warehouses')
  const db = new DatabaseSync(path)
  try {
    db.exec("alter table warehouses add column legacy_note text not null default ''")
    expect(() => createBootstrapDataFingerprint(db)).not.toThrow()
    expect(repository.listRecords('warehouses')).toEqual(warehouses)
  } finally { db.close(); repository.close(); rmSync(directory, { recursive: true, force: true }) }
})
