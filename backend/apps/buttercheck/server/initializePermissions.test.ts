import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { initializePermissionDatabase } from './initializePermissions.js'
import { createRepository } from './repository.js'
afterEach(() => vi.unstubAllEnvs())
it('requires explicit first initialization, preserves denials across restart and rejects an empty production database', () => {
  const directory = mkdtempSync(join(tmpdir(), 'buttercheck-permissions-'))
  const filename = join(directory, 'permissions.sqlite')
  try {
    initializePermissionDatabase(filename)
    expect(() => initializePermissionDatabase(filename)).toThrow()
    vi.stubEnv('NODE_ENV', 'production')
    let repository = createRepository({ permissionSqlitePath: filename })
    const key = repository.permissions.get('member').catalog.find(item => !item.adminOnly)!.key
    repository.permissions.set('member', { version: 0, deniedKeys: [key], targetIsPlatformAdmin: false, actorAuthUserId: 'admin' })
    repository.close()
    repository = createRepository({ permissionSqlitePath: filename })
    expect(repository.permissions.get('member').effectivePermissionKeys).not.toContain(key)
    repository.close()
    const empty = join(directory, 'empty.sqlite'); writeFileSync(empty, '')
    expect(() => createRepository({ permissionSqlitePath: empty })).toThrow('identity mismatch')
  } finally { rmSync(directory, { recursive: true, force: true }) }
})
