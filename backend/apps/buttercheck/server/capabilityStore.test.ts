import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { expect, it } from 'vitest'
import { CAPABILITY_CATALOG, createCapabilityPermissions } from './capabilityPermissions.js'
it('persists per-account denials, preserves defaults, rejects stale/invalid writes and locks administrators', () => {
  const directory = mkdtempSync(join(tmpdir(), 'capability-store-'))
  const file = join(directory, 'permissions.sqlite')
  let db = new DatabaseSync(file)
  try {
    let permissions = createCapabilityPermissions(db)
    const key = CAPABILITY_CATALOG.find(item => !item.adminOnly)!.key
    const input = { version: 0, deniedKeys: [key], actorAuthUserId: 'test-admin', targetIsPlatformAdmin: false }
    expect(permissions.get('member').effectivePermissionKeys).toContain(key)
    permissions.set('member', input)
    expect(() => permissions.set('member', input)).toThrow('其他管理员')
    expect(() => permissions.set('member', { ...input, version: 1, deniedKeys: ['unknown'] })).toThrow('权限选项')
    expect(() => permissions.set('member', { ...input, version: 1, targetIsPlatformAdmin: true })).toThrow('平台管理员')
    expect(permissions.get('other').effectivePermissionKeys).toContain(key)
    expect(permissions.get('member', true).effectivePermissionKeys).toContain(key)
    db.close(); db = new DatabaseSync(file); permissions = createCapabilityPermissions(db)
    expect(permissions.get('member').effectivePermissionKeys).not.toContain(key)
    const dependent = CAPABILITY_CATALOG.find(item => item.requires?.includes(key))
    if (dependent) expect(permissions.get('member').effectivePermissionKeys).not.toContain(dependent.key)
    expect(permissions.get('member').version).toBe(1)
    permissions.set('member', { ...input, version: 1, deniedKeys: [] })
    expect(permissions.get('member').effectivePermissionKeys).toContain(key)
  } finally { db.close(); rmSync(directory, { recursive: true, force: true }) }
})
