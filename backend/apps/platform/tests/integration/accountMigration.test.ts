import { describe, expect, it } from 'vitest'

import { createAccountMigrationDryRun, applyAccountMigrationDryRun } from '../../server/migration/accountMigration'
import { createDiscoveredModuleAccount } from '../../server/migration/accountDiscovery'
import { createRequiredCutoverPlan } from '../../server/migration/requiredCutover'

describe('PassAuth account migration dry-run', () => {
  it('maps the same username with a compatible password hash to one shared account', () => {
    const dryRun = createAccountMigrationDryRun({
      formdeskProfiles: [
        createDiscoveredModuleAccount({
          profileId: 'fd-1',
          username: 'alice',
          passwordHash: 'hash-compatible',
        }),
      ],
      stokaProfiles: [
        createDiscoveredModuleAccount({
          profileId: 'sk-1',
          username: 'alice',
          passwordHash: 'hash-compatible',
        }),
      ],
    })

    expect(dryRun.createAccounts).toEqual([{ username: 'alice', sources: ['formdesk', 'stoka'] }])
    expect(dryRun.linkProfiles).toEqual([
      { username: 'alice', module: 'formdesk', profileId: 'fd-1' },
      { username: 'alice', module: 'stoka', profileId: 'sk-1' },
    ])
    expect(dryRun.passwordConflicts).toEqual([])
    expect(dryRun.unlinkedProfiles).toEqual([])
  })

  it('reports the same username with conflicting password hashes as a conflict', () => {
    const dryRun = createAccountMigrationDryRun({
      formdeskProfiles: [
        createDiscoveredModuleAccount({
          profileId: 'fd-1',
          username: 'alice',
          passwordHash: 'formdesk-hash',
        }),
      ],
      stokaProfiles: [
        createDiscoveredModuleAccount({
          profileId: 'sk-1',
          username: 'alice',
          passwordHash: 'stoka-hash',
        }),
      ],
    })

    expect(dryRun.createAccounts).toEqual([])
    expect(dryRun.linkProfiles).toEqual([])
    expect(dryRun.passwordConflicts).toEqual([{ username: 'alice', sources: ['formdesk', 'stoka'] }])
    expect(dryRun.unlinkedProfiles).toEqual([
      { module: 'formdesk', profileId: 'fd-1', reason: 'password-conflict' },
      { module: 'stoka', profileId: 'sk-1', reason: 'password-conflict' },
    ])
  })

  it('reports an existing shared username with a mismatched module hash as a conflict', () => {
    const dryRun = createAccountMigrationDryRun({
      existingAccounts: [{ username: 'alice', passwordHash: 'platform-hash' }],
      formdeskProfiles: [
        createDiscoveredModuleAccount({
          profileId: 'fd-1',
          username: 'alice',
          passwordHash: 'formdesk-hash',
        }),
      ],
      stokaProfiles: [
        createDiscoveredModuleAccount({
          profileId: 'sk-1',
          username: 'alice',
          passwordHash: 'platform-hash',
        }),
      ],
    })

    expect(dryRun.createAccounts).toEqual([])
    expect(dryRun.linkProfiles).toEqual([])
    expect(dryRun.passwordConflicts).toEqual([{ username: 'alice', sources: ['platform', 'formdesk', 'stoka'] }])
    expect(dryRun.unlinkedProfiles).toEqual([
      { module: 'formdesk', profileId: 'fd-1', reason: 'password-conflict' },
      { module: 'stoka', profileId: 'sk-1', reason: 'password-conflict' },
    ])
  })

  it('reports a FormDesk-only user as a create candidate', () => {
    const dryRun = createAccountMigrationDryRun({
      formdeskProfiles: [
        createDiscoveredModuleAccount({
          profileId: 'fd-1',
          username: 'formdesk-only',
          passwordHash: 'formdesk-hash',
        }),
      ],
      stokaProfiles: [],
    })

    expect(dryRun.createAccounts).toEqual([{ username: 'formdesk-only', sources: ['formdesk'] }])
    expect(dryRun.linkProfiles).toEqual([{ username: 'formdesk-only', module: 'formdesk', profileId: 'fd-1' }])
    expect(dryRun.passwordConflicts).toEqual([])
    expect(dryRun.unlinkedProfiles).toEqual([])
  })

  it('reports a Stoka-only user as a create candidate', () => {
    const dryRun = createAccountMigrationDryRun({
      formdeskProfiles: [],
      stokaProfiles: [
        createDiscoveredModuleAccount({
          profileId: 'sk-1',
          username: 'stoka-only',
          passwordHash: 'stoka-hash',
        }),
      ],
    })

    expect(dryRun.createAccounts).toEqual([{ username: 'stoka-only', sources: ['stoka'] }])
    expect(dryRun.linkProfiles).toEqual([{ username: 'stoka-only', module: 'stoka', profileId: 'sk-1' }])
    expect(dryRun.passwordConflicts).toEqual([])
    expect(dryRun.unlinkedProfiles).toEqual([])
  })

  it('sorts invalid unlinked profiles by module, profile id, and reason', () => {
    const dryRun = createAccountMigrationDryRun({
      formdeskProfiles: [
        createDiscoveredModuleAccount({
          profileId: 'fd-b',
          username: '',
          passwordHash: 'formdesk-hash',
        }),
        createDiscoveredModuleAccount({
          profileId: '',
          username: 'missing-id',
          passwordHash: 'formdesk-hash',
        }),
      ],
      stokaProfiles: [
        createDiscoveredModuleAccount({
          profileId: 'sk-z',
          username: 'missing-password',
          passwordHash: '',
        }),
        createDiscoveredModuleAccount({
          profileId: 'sk-a',
          username: '',
          passwordHash: 'stoka-hash',
        }),
      ],
    })

    expect(dryRun.unlinkedProfiles).toEqual([
      { module: 'formdesk', profileId: '', reason: 'missing-profile-id' },
      { module: 'formdesk', profileId: 'fd-b', reason: 'missing-username' },
      { module: 'stoka', profileId: 'sk-a', reason: 'missing-username' },
      { module: 'stoka', profileId: 'sk-z', reason: 'missing-password-hash' },
    ])
  })

  it('refuses apply unless the latest dry-run has no unresolved conflicts', () => {
    const conflictingDryRun = createAccountMigrationDryRun({
      formdeskProfiles: [
        createDiscoveredModuleAccount({
          profileId: 'fd-1',
          username: 'alice',
          passwordHash: 'formdesk-hash',
        }),
      ],
      stokaProfiles: [
        createDiscoveredModuleAccount({
          profileId: 'sk-1',
          username: 'alice',
          passwordHash: 'stoka-hash',
        }),
      ],
    })

    expect(() =>
      applyAccountMigrationDryRun({
        latestDryRun: conflictingDryRun,
        operatorConfirmation: '确认迁移',
        formdeskSqliteBackupPath: '/backups/formdesk.sqlite',
        stokaPostgresBackupIdentifier: 'stoka-2026-05-01T10-00-00Z',
      }),
    ).toThrow(/password conflicts/)

    const cleanDryRun = createAccountMigrationDryRun({
      formdeskProfiles: [
        createDiscoveredModuleAccount({
          profileId: 'fd-1',
          username: 'alice',
          passwordHash: 'same-hash',
        }),
      ],
      stokaProfiles: [
        createDiscoveredModuleAccount({
          profileId: 'sk-1',
          username: 'alice',
          passwordHash: 'same-hash',
        }),
      ],
    })

    expect(() =>
      applyAccountMigrationDryRun({
        latestDryRun: cleanDryRun,
        operatorConfirmation: 'migrate',
        formdeskSqliteBackupPath: '/backups/formdesk.sqlite',
        stokaPostgresBackupIdentifier: 'stoka-2026-05-01T10-00-00Z',
      }),
    ).toThrow(/确认迁移/)

    expect(() =>
      applyAccountMigrationDryRun({
        latestDryRun: cleanDryRun,
        operatorConfirmation: '确认迁移',
        formdeskSqliteBackupPath: '',
        stokaPostgresBackupIdentifier: 'stoka-2026-05-01T10-00-00Z',
      }),
    ).toThrow(/FormDesk SQLite backup/)

    expect(() =>
      applyAccountMigrationDryRun({
        latestDryRun: cleanDryRun,
        operatorConfirmation: '确认迁移',
        formdeskSqliteBackupPath: '/backups/formdesk.sqlite',
        stokaPostgresBackupIdentifier: '',
      }),
    ).toThrow(/Stoka PostgreSQL backup/)

    expect(
      applyAccountMigrationDryRun({
        latestDryRun: cleanDryRun,
        operatorConfirmation: '确认迁移',
        formdeskSqliteBackupPath: '/backups/formdesk.sqlite',
        stokaPostgresBackupIdentifier: 'stoka-2026-05-01T10-00-00Z',
      }),
    ).toMatchObject({
      ok: true,
      createAccounts: [{ username: 'alice', sources: ['formdesk', 'stoka'] }],
      linkProfiles: [
        { username: 'alice', module: 'formdesk', profileId: 'fd-1' },
        { username: 'alice', module: 'stoka', profileId: 'sk-1' },
      ],
    })
  })
})

describe('PassAuth required-mode cutover plan', () => {
  it('promotes junyu, disables legacy admin, and grants module access when source hashes match', () => {
    const plan = createRequiredCutoverPlan({
      primaryAdminUsername: 'junyu',
      legacyAdminUsername: 'admin',
      existingPlatformAccounts: [
        { id: 'auth-admin', username: 'admin', passwordHash: 'old-admin-hash' },
      ],
      formdeskUsers: [
        { id: 'fd-junyu', username: 'junyu', passwordHash: 'fd-junyu-hash' },
        { id: 'fd-jessie', username: 'jessie', passwordHash: 'fd-jessie-hash' },
        { id: 'fd-guest', username: 'guest', passwordHash: 'fd-guest-hash' },
      ],
      stokaUsers: [
        { id: 'sk-junyu', username: 'junyu', passwordHash: 'fd-junyu-hash', status: 'active' },
        { id: 'sk-jessie', username: 'jessie', passwordHash: 'fd-jessie-hash', status: 'active' },
        { id: 'sk-upstream', username: 'AAstar', passwordHash: 'sk-upstream-bcrypt', status: 'active' },
        { id: 'sk-admin', username: 'admin', passwordHash: 'sk-admin-bcrypt', status: 'active' },
      ],
    })

    expect(plan.accountsToUpsert).toEqual([
      {
        username: 'AAstar',
        passwordHash: 'sk-upstream-bcrypt',
        status: 'active',
        isPlatformAdmin: false,
        sources: ['stoka'],
      },
      {
        username: 'guest',
        passwordHash: 'fd-guest-hash',
        status: 'active',
        isPlatformAdmin: false,
        sources: ['formdesk'],
      },
      {
        username: 'jessie',
        passwordHash: 'fd-jessie-hash',
        status: 'active',
        isPlatformAdmin: false,
        sources: ['formdesk', 'stoka'],
      },
      {
        username: 'junyu',
        passwordHash: 'fd-junyu-hash',
        status: 'active',
        isPlatformAdmin: true,
        sources: ['formdesk', 'stoka'],
      },
    ])
    expect(plan.platformAccountsToDisable).toEqual(['admin'])
    expect(plan.moduleGrants).toEqual([
      { username: 'AAstar', moduleKey: 'formdesk', enabled: false },
      { username: 'AAstar', moduleKey: 'stoka', enabled: true },
      { username: 'guest', moduleKey: 'formdesk', enabled: true },
      { username: 'guest', moduleKey: 'stoka', enabled: false },
      { username: 'jessie', moduleKey: 'formdesk', enabled: true },
      { username: 'jessie', moduleKey: 'stoka', enabled: true },
      { username: 'junyu', moduleKey: 'formdesk', enabled: true },
      { username: 'junyu', moduleKey: 'stoka', enabled: true },
    ])
    expect(plan.profileLinks).toEqual([
      { username: 'AAstar', module: 'stoka', profileId: 'sk-upstream' },
      { username: 'guest', module: 'formdesk', profileId: 'fd-guest' },
      { username: 'jessie', module: 'formdesk', profileId: 'fd-jessie' },
      { username: 'jessie', module: 'stoka', profileId: 'sk-jessie' },
      { username: 'junyu', module: 'formdesk', profileId: 'fd-junyu' },
      { username: 'junyu', module: 'stoka', profileId: 'sk-junyu' },
    ])
    expect(plan.passwordConflicts).toEqual([])
  })

  it('reports source password conflicts instead of creating compatibility aliases', () => {
    const plan = createRequiredCutoverPlan({
      primaryAdminUsername: 'junyu',
      legacyAdminUsername: 'admin',
      existingPlatformAccounts: [
        { id: 'auth-admin', username: 'admin', passwordHash: 'old-admin-hash' },
      ],
      formdeskUsers: [
        { id: 'fd-junyu', username: 'junyu', passwordHash: 'fd-junyu-hash' },
        { id: 'fd-jessie', username: 'jessie', passwordHash: 'fd-jessie-hash' },
      ],
      stokaUsers: [
        { id: 'sk-junyu', username: 'junyu', passwordHash: 'sk-junyu-bcrypt', status: 'active' },
        { id: 'sk-jessie', username: 'jessie', passwordHash: 'sk-jessie-bcrypt', status: 'active' },
      ],
    })

    expect(plan.accountsToUpsert).toEqual([])
    expect(plan.moduleGrants).toEqual([])
    expect(plan.profileLinks).toEqual([])
    expect(plan.passwordConflicts).toEqual([
      { username: 'jessie', sources: ['formdesk', 'stoka'] },
      { username: 'junyu', sources: ['formdesk', 'stoka'] },
    ])
  })
})
