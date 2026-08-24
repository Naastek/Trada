import { randomUUID } from 'node:crypto'

import type { Pool, PoolClient } from 'pg'

import {
  normalizeRicherPermissionOverrides,
  type RicherPermissionOverrides,
} from './permissions.js'
import type { RicherProfile, RicherProfileStatus, RicherRole } from './profile.js'

export type ProfileActor = {
  authUserId: string
  displayName?: string
}

export type ProfileAuditEvent = {
  id: string
  action: 'profile.provisioned' | 'profile.updated' | 'profile.role_changed' | 'profile.permissions_changed'
  actorAuthUserId: string
  targetAuthUserId: string
  reason: string
  createdAt: string
}

export interface ProfileRepository {
  getByAuthUserId(authUserId: string): Promise<RicherProfile | null>
  listActive(): Promise<RicherProfile[]>
  provision(input: {
    authUserId: string
    displayName: string
    defaultRole: RicherRole
    targetIsPlatformAdmin: boolean
    actor: ProfileActor
  }): Promise<RicherProfile>
  updateRole(input: {
    authUserId: string
    role: RicherRole
    status: RicherProfileStatus
    targetIsPlatformAdmin: boolean
    actor: ProfileActor
    reason: string
  }): Promise<RicherProfile | null>
  updatePermissions(input: {
    authUserId: string
    overrides: RicherPermissionOverrides
    targetIsPlatformAdmin: boolean
    actor: ProfileActor
    reason: string
  }): Promise<RicherProfile | null>
}

export class MemoryProfileRepository implements ProfileRepository {
  private readonly profiles = new Map<string, RicherProfile>()
  readonly auditEvents: ProfileAuditEvent[] = []

  async getByAuthUserId(authUserId: string) {
    return this.profiles.get(authUserId) ?? null
  }

  async listActive() {
    return [...this.profiles.values()]
      .filter((profile) => profile.status === 'active')
      .sort((left, right) => left.displayName.localeCompare(right.displayName, 'zh-CN'))
  }

  async provision(input: {
    authUserId: string
    displayName: string
    defaultRole: RicherRole
    targetIsPlatformAdmin: boolean
    actor: ProfileActor
  }) {
    const existing = this.profiles.get(input.authUserId)
    const now = new Date().toISOString()
    const role = input.targetIsPlatformAdmin ? 'admin' : (existing?.role ?? input.defaultRole)
    const profile: RicherProfile = {
      id: existing?.id ?? randomUUID(),
      authUserId: input.authUserId,
      displayName: input.displayName,
      role,
      status: existing?.status ?? 'active',
      permissionOverrides: existing?.permissionOverrides ?? { allow: [], deny: [] },
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    }
    this.profiles.set(input.authUserId, profile)
    this.auditEvents.push({
      id: randomUUID(),
      action: existing ? 'profile.updated' : 'profile.provisioned',
      actorAuthUserId: input.actor.authUserId,
      targetAuthUserId: input.authUserId,
      reason: existing ? 'PassAuth profile synchronization' : 'PassAuth profile provisioning',
      createdAt: now,
    })
    return profile
  }

  async updateRole(input: {
    authUserId: string
    role: RicherRole
    status: RicherProfileStatus
    targetIsPlatformAdmin: boolean
    actor: ProfileActor
    reason: string
  }) {
    const existing = this.profiles.get(input.authUserId)
    if (!existing) return null
    const now = new Date().toISOString()
    const profile = {
      ...existing,
      role: input.targetIsPlatformAdmin ? 'admin' : input.role,
      status: input.status,
      updatedAt: now,
    }
    this.profiles.set(input.authUserId, profile)
    this.auditEvents.push({
      id: randomUUID(),
      action: 'profile.role_changed',
      actorAuthUserId: input.actor.authUserId,
      targetAuthUserId: input.authUserId,
      reason: 'Richer role updated by platform administrator',
      createdAt: now,
    })
    return profile
  }

  async updatePermissions(input: {
    authUserId: string
    overrides: RicherPermissionOverrides
    targetIsPlatformAdmin: boolean
    actor: ProfileActor
    reason: string
  }) {
    const existing = this.profiles.get(input.authUserId)
    if (!existing) return null
    const now = new Date().toISOString()
    const profile = {
      ...existing,
      permissionOverrides: input.targetIsPlatformAdmin
        ? { allow: [], deny: [] }
        : normalizeRicherPermissionOverrides(input.overrides),
      updatedAt: now,
    }
    this.profiles.set(input.authUserId, profile)
    this.auditEvents.push({
      id: randomUUID(),
      action: 'profile.permissions_changed',
      actorAuthUserId: input.actor.authUserId,
      targetAuthUserId: input.authUserId,
      reason: 'Richer permissions updated by platform administrator',
      createdAt: now,
    })
    return profile
  }
}

type ProfileRow = {
  id: string
  auth_user_id: string
  display_name: string
  role: RicherRole
  status: RicherProfileStatus
  permission_overrides: unknown
  created_at: Date
  updated_at: Date
}

function profileFromRow(row: ProfileRow): RicherProfile {
  return {
    id: row.id,
    authUserId: row.auth_user_id,
    displayName: row.display_name,
    role: row.role,
    status: row.status,
    permissionOverrides: normalizeRicherPermissionOverrides(row.permission_overrides),
    createdAt: row.created_at.toISOString(),
    updatedAt: row.updated_at.toISOString(),
  }
}

async function insertAudit(
  client: PoolClient,
  input: Omit<ProfileAuditEvent, 'id' | 'createdAt'>,
) {
  await client.query(
    `insert into audit_events (id, action, actor_auth_user_id, target_type, target_id, reason)
     values ($1, $2, $3, 'richer_profile', $4, $5)`,
    [randomUUID(), input.action, input.actorAuthUserId, input.targetAuthUserId, input.reason],
  )
}

export class PostgresProfileRepository implements ProfileRepository {
  constructor(private readonly pool: Pool) {}

  async getByAuthUserId(authUserId: string) {
    const result = await this.pool.query<ProfileRow>(
      'select * from richer_profiles where auth_user_id = $1',
      [authUserId],
    )
    return result.rows[0] ? profileFromRow(result.rows[0]) : null
  }

  async listActive() {
    const result = await this.pool.query<ProfileRow>(
      "select * from richer_profiles where status = 'active' order by display_name, auth_user_id",
    )
    return result.rows.map(profileFromRow)
  }

  async provision(input: {
    authUserId: string
    displayName: string
    defaultRole: RicherRole
    targetIsPlatformAdmin: boolean
    actor: ProfileActor
  }) {
    const client = await this.pool.connect()
    try {
      await client.query('begin')
      const existing = await client.query<ProfileRow>(
        'select * from richer_profiles where auth_user_id = $1 for update',
        [input.authUserId],
      )
      const role = input.targetIsPlatformAdmin ? 'admin' : (existing.rows[0]?.role ?? input.defaultRole)
      const result = await client.query<ProfileRow>(
        `insert into richer_profiles (id, auth_user_id, display_name, role, status)
         values ($1, $2, $3, $4, 'active')
         on conflict (auth_user_id) do update
         set display_name = excluded.display_name,
             role = case when $5 then 'admin' else richer_profiles.role end,
             updated_at = now()
         returning *`,
        [randomUUID(), input.authUserId, input.displayName, role, input.targetIsPlatformAdmin],
      )
      await insertAudit(client, {
        action: existing.rows[0] ? 'profile.updated' : 'profile.provisioned',
        actorAuthUserId: input.actor.authUserId,
        targetAuthUserId: input.authUserId,
        reason: existing.rows[0] ? 'PassAuth profile synchronization' : 'PassAuth profile provisioning',
      })
      await client.query('commit')
      return profileFromRow(result.rows[0]!)
    } catch (error) {
      await client.query('rollback')
      throw error
    } finally {
      client.release()
    }
  }

  async updateRole(input: {
    authUserId: string
    role: RicherRole
    status: RicherProfileStatus
    targetIsPlatformAdmin: boolean
    actor: ProfileActor
    reason: string
  }) {
    const client = await this.pool.connect()
    try {
      await client.query('begin')
      const result = await client.query<ProfileRow>(
        `update richer_profiles
         set role = $2, status = $3, updated_at = now()
         where auth_user_id = $1
         returning *`,
        [input.authUserId, input.targetIsPlatformAdmin ? 'admin' : input.role, input.status],
      )
      if (!result.rows[0]) {
        await client.query('rollback')
        return null
      }
      await insertAudit(client, {
        action: 'profile.role_changed',
        actorAuthUserId: input.actor.authUserId,
        targetAuthUserId: input.authUserId,
        reason: 'Richer role updated by platform administrator',
      })
      await client.query('commit')
      return profileFromRow(result.rows[0])
    } catch (error) {
      await client.query('rollback')
      throw error
    } finally {
      client.release()
    }
  }

  async updatePermissions(input: {
    authUserId: string
    overrides: RicherPermissionOverrides
    targetIsPlatformAdmin: boolean
    actor: ProfileActor
    reason: string
  }) {
    const client = await this.pool.connect()
    try {
      await client.query('begin')
      const overrides = input.targetIsPlatformAdmin
        ? { allow: [], deny: [] }
        : normalizeRicherPermissionOverrides(input.overrides)
      const result = await client.query<ProfileRow>(
        `update richer_profiles
         set permission_overrides = $2::jsonb, updated_at = now()
         where auth_user_id = $1
         returning *`,
        [input.authUserId, JSON.stringify(overrides)],
      )
      if (!result.rows[0]) {
        await client.query('rollback')
        return null
      }
      await insertAudit(client, {
        action: 'profile.permissions_changed',
        actorAuthUserId: input.actor.authUserId,
        targetAuthUserId: input.authUserId,
        reason: 'Richer permissions updated by platform administrator',
      })
      await client.query('commit')
      return profileFromRow(result.rows[0])
    } catch (error) {
      await client.query('rollback')
      throw error
    } finally {
      client.release()
    }
  }
}
