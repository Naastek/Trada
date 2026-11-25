import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { describe, expect, it } from 'vitest'

import { resolveFolioStorageDir } from './storagePath.js'

describe('resolveFolioStorageDir', () => {
  it('resolves relative and default storage dirs against the folio package root regardless of process.cwd()', () => {
    const tempRoot = mkdtempSync(join(tmpdir(), 'folio-storage-path-'))
    const originalCwd = process.cwd()
    try {
      const pkgRoot = join(tempRoot, 'backend/apps/folio')
      const sourceEntry = join(pkgRoot, 'server/index.ts')
      const compiledEntry = join(pkgRoot, 'dist-server/server/index.js')
      mkdirSync(join(pkgRoot, 'server'), { recursive: true })
      mkdirSync(join(pkgRoot, 'dist-server/server'), { recursive: true })
      writeFileSync(join(pkgRoot, 'package.json'), '{"name":"@trada/folio-api"}\n')
      writeFileSync(sourceEntry, '')
      writeFileSync(compiledEntry, '')

      // Simulate legacy npm workspace startup (cwd = backend/apps/folio) writing an attachment
      process.chdir(pkgRoot)
      const legacyDir = resolveFolioStorageDir({}, pathToFileURL(sourceEntry).href)
      mkdirSync(legacyDir, { recursive: true })
      writeFileSync(join(legacyDir, 'att-001.bin'), 'legacy-attachment-bytes')

      // Simulate direct node startup (cwd = repo root) reading the same storage_key
      process.chdir(tempRoot)
      const directDir = resolveFolioStorageDir({}, pathToFileURL(compiledEntry).href)
      expect(directDir).toBe(legacyDir)
      expect(readFileSync(join(directDir, 'att-001.bin'), 'utf8')).toBe('legacy-attachment-bytes')

      // Relative FOLIO_STORAGE_DIR / STORAGE_DIR keep the same package-relative semantics
      expect(resolveFolioStorageDir({ FOLIO_STORAGE_DIR: 'var/uploads' }, pathToFileURL(compiledEntry).href))
        .toBe(join(pkgRoot, 'var/uploads'))
      expect(resolveFolioStorageDir({ STORAGE_DIR: 'custom/files' }, pathToFileURL(compiledEntry).href))
        .toBe(join(pkgRoot, 'custom/files'))
      // Absolute paths are returned as-is
      expect(resolveFolioStorageDir({ FOLIO_STORAGE_DIR: '/var/lib/folio/files' }, pathToFileURL(compiledEntry).href))
        .toBe('/var/lib/folio/files')
    } finally {
      process.chdir(originalCwd)
      rmSync(tempRoot, { recursive: true, force: true })
    }
  })
})
