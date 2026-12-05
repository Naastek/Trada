import { createHash, randomUUID, timingSafeEqual } from 'node:crypto'
import express from 'express'
import type { QueryResultRow } from 'pg'
import { folioGroupName, isFolioRecordActive } from '@trada/core-db/folio-read'
import { getTradaApp } from '@trada/shared/appManifest'
import type { PactaRole } from './auth.js'
import { HttpError } from './httpError.js'
import type { PactaStore } from './pactaStore.js'
import {
  computePactaOverridesForEffectiveKeys,
  defaultPactaPermissionKeysForRole,
  isPactaPermissionKey,
  normalizePactaPermissionOverrides,
  PACTA_PERMISSION_CATALOG,
  PACTA_ROLE_PERMISSION_DEFAULTS,
  pactaPagePermissionState,
  type PactaPermissionKey,
  type PactaPermissionOverrides,
} from './permissions.js'

const INTERNAL_PLATFORM_TOKEN_HEADER = 'x-trada-internal-token'
const appDefinition = getTradaApp('pacta')

const PACTA_ROLE_OPTIONS: Array<{ role: PactaRole; label: string }> = [
  { role: 'admin', label: '管理员' },
  { role: 'dispatcher', label: '履约制单员' },
]

const PACTA_PERMISSION_NOTE =
  '未指定客户集团范围时默认可查看全部集团；平台管理员始终为 Pacta 管理员且拥有全部集团权限。'

export interface PactaCustomerGroupOption {
  id: string
  code: string | null
  name: string
}

export interface PactaInternalProfile {
  authUserId: string
  username: string
  displayName: string
  role: PactaRole
  customerGroupIds: string[]
  permissionOverrides?: PactaPermissionOverrides
  phone: string
  updatedAt: string
}

function sha256Buffer(value: string): Buffer {
  return createHash('sha256').update(value).digest()
}

function tokensMatch(expected: string, provided: string): boolean {
  return timingSafeEqual(sha256Buffer(expected), sha256Buffer(provided))
}

function booleanQueryOrBody(value: unknown): boolean {
  return value === true || value === 'true' || value === '1'
}

function toIso(value: unknown): string {
  if (value instanceof Date) return value.toISOString()
  if (typeof value === 'string') return value
  return new Date().toISOString()
}

function parsePactaRole(value: unknown): PactaRole {
  if (value === 'admin' || value === 'dispatcher') return value
  throw new HttpError(400, 'Pacta 角色无效')
}

function parseCustomerGroupIds(value: unknown): string[] {
  if (!Array.isArray(value)) {
    throw new HttpError(400, '客户集团范围必须是字符串数组')
  }
  const seen = new Set<string>()
  const result: string[] = []
  for (const item of value) {
    if (typeof item !== 'string') {
      throw new HttpError(400, '客户集团范围必须是字符串数组')
    }
    const trimmed = item.trim()
    if (trimmed && !seen.has(trimmed)) {
      seen.add(trimmed)
      result.push(trimmed)
    }
  }
  return result
}

function mapProfileRow(row: Record<string, unknown>): PactaInternalProfile {
  return {
    authUserId: String(row.auth_user_id),
    username: String(row.username ?? ''),
    displayName: String(row.display_name ?? row.username ?? ''),
    role: row.role === 'admin' ? 'admin' : 'dispatcher',
    customerGroupIds: Array.isArray(row.customer_group_ids)
      ? (row.customer_group_ids as unknown[]).filter((item): item is string => typeof item === 'string')
      : [],
    permissionOverrides: normalizePactaPermissionOverrides(row.permission_overrides_json),
    phone: String(row.phone ?? ''),
    updatedAt: toIso(row.updated_at),
  }
}

async function listActiveCustomerGroups(store: PactaStore): Promise<PactaCustomerGroupOption[]> {
  const res = await store.pool.query<
    QueryResultRow & {
      id: string
      code: string | null
      availability: string | null
      fields: Record<string, unknown> | null
    }
  >(
    `SELECT id, code, availability, fields
     FROM folio.records
     WHERE kind = 'groups'
     ORDER BY code ASC NULLS LAST, id ASC`,
  )

  const groups: PactaCustomerGroupOption[] = []
  for (const row of res.rows) {
    const fields = row.fields ?? {}
    if (!isFolioRecordActive({ availability: row.availability ?? 'available', fields })) continue
    const name = folioGroupName(fields) || row.code || row.id
    groups.push({ id: row.id, code: row.code ?? null, name })
  }
  return groups
}

async function getProfileByAuthUserId(store: PactaStore, authUserId: string): Promise<PactaInternalProfile | null> {
  const res = await store.pool.query<QueryResultRow & Record<string, unknown>>(
    `SELECT auth_user_id, username, display_name, role, phone, customer_group_ids, permission_overrides_json, updated_at
     FROM pacta.user_profiles
     WHERE auth_user_id = $1`,
    [authUserId],
  )
  const row = res.rows[0]
  return row ? mapProfileRow(row) : null
}

function parsePermissionKeyList(value: unknown, fieldName: string): PactaPermissionKey[] {
  if (!Array.isArray(value) || value.some((item) => !isPactaPermissionKey(item))) {
    throw new HttpError(400, `${fieldName} 包含无效的 Pacta 权限`)
  }
  return [...new Set(value)]
}

function buildBusinessPermissionsPayload(
  profile: PactaInternalProfile | null,
  customerGroups: PactaCustomerGroupOption[],
  targetIsPlatformAdmin: boolean,
) {
  const effectiveRole: PactaRole = targetIsPlatformAdmin ? 'admin' : (profile?.role ?? 'dispatcher')
  const customerGroupIds = targetIsPlatformAdmin ? [] : (profile?.customerGroupIds ?? [])
  const overrides = profile?.permissionOverrides ?? { allow: [], deny: [] }
  return {
    profile,
    effectiveRole,
    customerGroups,
    customerScope: {
      customerGroupIds,
      locked: targetIsPlatformAdmin,
    },
    roles: PACTA_ROLE_OPTIONS,
    pagePermissions: pactaPagePermissionState({
      role: profile?.role ?? 'dispatcher',
      overrides,
      targetIsPlatformAdmin,
    }),
    rolePermissionDefaults: PACTA_ROLE_PERMISSION_DEFAULTS,
    note: PACTA_PERMISSION_NOTE,
  }
}

export function registerPactaInternalPlatformRoutes(
  app: express.Express,
  store: PactaStore,
  options: { internalToken?: string },
) {
  const expectedToken = options.internalToken?.trim() ?? ''

  const requireInternalToken: express.RequestHandler = (request, _response, next) => {
    const provided = request.get(INTERNAL_PLATFORM_TOKEN_HEADER)?.trim() ?? ''
    if (!expectedToken || !provided || !tokensMatch(expectedToken, provided)) {
      next(new HttpError(401, '内部接口认证失败'))
      return
    }
    next()
  }

  app.use('/internal/platform', express.json({ limit: '1mb' }), requireInternalToken)

  app.get('/internal/platform/health', (_request, response) => {
    response.json({ status: 'ok', app: appDefinition.key })
  })

  app.get('/internal/platform/permission-catalog', (_request, response) => {
    response.json({
      moduleKey: appDefinition.key,
      catalog: PACTA_PERMISSION_CATALOG,
      defaultPermissionKeys: defaultPactaPermissionKeysForRole('dispatcher'),
    })
  })

  app.get('/internal/platform/customer-groups', async (_request, response, next) => {
    try {
      const customerGroups = await listActiveCustomerGroups(store)
      response.json({ customerGroups })
    } catch (error) {
      next(error)
    }
  })

  app.get('/internal/platform/users', async (_request, response, next) => {
    try {
      const [users, customerGroups] = await Promise.all([
        store.listUsers(),
        listActiveCustomerGroups(store),
      ])
      response.json({
        users: users.map((user) => ({
          authUserId: user.authUserId,
          username: user.username,
          displayName: user.displayName,
          role: user.role,
          customerGroupIds: user.customerGroupIds,
          phone: user.phone,
          updatedAt: user.updatedAt,
        })),
        customerGroups,
      })
    } catch (error) {
      next(error)
    }
  })

  app.get('/internal/platform/users/:authUserId/profile', async (request, response, next) => {
    try {
      const authUserId = String(request.params.authUserId ?? '').trim()
      if (!authUserId) throw new HttpError(400, 'authUserId 不能为空')
      const profile = await getProfileByAuthUserId(store, authUserId)
      if (!profile) throw new HttpError(404, 'Pacta 用户资料不存在')
      const targetIsPlatformAdmin = booleanQueryOrBody(request.query.targetIsPlatformAdmin)
      response.json({
        profile,
        effectiveRole: targetIsPlatformAdmin ? 'admin' : profile.role,
      })
    } catch (error) {
      next(error)
    }
  })

  app.put('/internal/platform/users/:authUserId/profile', async (request, response, next) => {
    try {
      const authUserId = String(request.params.authUserId ?? '').trim()
      if (!authUserId) throw new HttpError(400, 'authUserId 不能为空')
      const body = (request.body ?? {}) as Record<string, unknown>
      const username = typeof body.username === 'string' ? body.username.trim() : ''
      const displayName = typeof body.displayName === 'string' ? body.displayName.trim() : ''
      if (!username || !displayName) {
        throw new HttpError(400, 'username 和 displayName 不能为空')
      }
      const targetIsPlatformAdmin = booleanQueryOrBody(body.targetIsPlatformAdmin)
      const defaultRole: PactaRole = body.defaultRole === 'admin' || targetIsPlatformAdmin ? 'admin' : 'dispatcher'

      await store.pool.query(
        `INSERT INTO pacta.user_profiles (auth_user_id, username, display_name, role, phone, customer_group_ids, updated_at)
         VALUES ($1, $2, $3, $4, '', '[]'::jsonb, now())
         ON CONFLICT (auth_user_id) DO UPDATE
           SET username = EXCLUDED.username,
               display_name = EXCLUDED.display_name,
               updated_at = now()`,
        [authUserId, username, displayName, defaultRole],
      )

      const profile = await getProfileByAuthUserId(store, authUserId)
      response.json({
        profile,
        effectiveRole: targetIsPlatformAdmin ? 'admin' : (profile?.role ?? defaultRole),
      })
    } catch (error) {
      next(error)
    }
  })

  app.get('/internal/platform/users/:authUserId/business-permissions', async (request, response, next) => {
    try {
      const authUserId = String(request.params.authUserId ?? '').trim()
      if (!authUserId) throw new HttpError(400, 'authUserId 不能为空')
      const targetIsPlatformAdmin = booleanQueryOrBody(request.query.targetIsPlatformAdmin)
      const [profile, customerGroups] = await Promise.all([
        getProfileByAuthUserId(store, authUserId),
        listActiveCustomerGroups(store),
      ])
      response.json(buildBusinessPermissionsPayload(profile, customerGroups, targetIsPlatformAdmin))
    } catch (error) {
      next(error)
    }
  })

  app.put('/internal/platform/users/:authUserId/role', async (request, response, next) => {
    try {
      const authUserId = String(request.params.authUserId ?? '').trim()
      if (!authUserId) throw new HttpError(400, 'authUserId 不能为空')
      const body = (request.body ?? {}) as Record<string, unknown>
      if (booleanQueryOrBody(body.targetIsPlatformAdmin)) {
        throw new HttpError(409, '平台管理员在 Pacta 中始终是管理员')
      }
      const role = parsePactaRole(body.role)
      const actorAuthUserId = typeof body.actorAuthUserId === 'string' && body.actorAuthUserId.trim()
        ? body.actorAuthUserId.trim()
        : 'passauth-system'

      await store.withTransaction(async (client) => {
        await client.query(
          `INSERT INTO pacta.user_profiles (auth_user_id, username, display_name, role, customer_group_ids, updated_at)
           VALUES ($1, '', '', $2, '[]'::jsonb, now())
           ON CONFLICT (auth_user_id) DO UPDATE
             SET role = EXCLUDED.role,
                 updated_at = now()`,
          [authUserId, role],
        )
        await client.query(
          `INSERT INTO pacta.audit_logs (id, actor_auth_user_id, action, target_type, target_id, detail_json)
           VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
          [
            randomUUID(),
            actorAuthUserId,
            'platform_update_user_role',
            'user_profile',
            authUserId,
            JSON.stringify({ role }),
          ],
        )
      })

      const [profile, customerGroups] = await Promise.all([
        getProfileByAuthUserId(store, authUserId),
        listActiveCustomerGroups(store),
      ])
      response.json(buildBusinessPermissionsPayload(profile, customerGroups, false))
    } catch (error) {
      next(error)
    }
  })

  app.put('/internal/platform/users/:authUserId/customer-groups', async (request, response, next) => {
    try {
      const authUserId = String(request.params.authUserId ?? '').trim()
      if (!authUserId) throw new HttpError(400, 'authUserId 不能为空')
      const body = (request.body ?? {}) as Record<string, unknown>
      if (booleanQueryOrBody(body.targetIsPlatformAdmin)) {
        throw new HttpError(409, '平台管理员在 Pacta 中始终拥有全部集团权限')
      }
      const customerGroupIds = parseCustomerGroupIds(body.customerGroupIds)
      const actorAuthUserId = typeof body.actorAuthUserId === 'string' && body.actorAuthUserId.trim()
        ? body.actorAuthUserId.trim()
        : 'passauth-system'

      await store.withTransaction(async (client) => {
        await client.query(
          `INSERT INTO pacta.user_profiles (auth_user_id, username, display_name, role, customer_group_ids, updated_at)
           VALUES ($1, '', '', 'dispatcher', $2::jsonb, now())
           ON CONFLICT (auth_user_id) DO UPDATE
             SET customer_group_ids = EXCLUDED.customer_group_ids,
                 updated_at = now()`,
          [authUserId, JSON.stringify(customerGroupIds)],
        )
        await client.query(
          `INSERT INTO pacta.audit_logs (id, actor_auth_user_id, action, target_type, target_id, detail_json)
           VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
          [
            randomUUID(),
            actorAuthUserId,
            'platform_update_user_customer_groups',
            'user_profile',
            authUserId,
            JSON.stringify({ customerGroupIds }),
          ],
        )
      })

      const [profile, customerGroups] = await Promise.all([
        getProfileByAuthUserId(store, authUserId),
        listActiveCustomerGroups(store),
      ])
      response.json(buildBusinessPermissionsPayload(profile, customerGroups, false))
    } catch (error) {
      next(error)
    }
  })

  app.put('/internal/platform/users/:authUserId/permission-overrides', async (request, response, next) => {
    try {
      const authUserId = String(request.params.authUserId ?? '').trim()
      if (!authUserId) throw new HttpError(400, 'authUserId 不能为空')
      const body = (request.body ?? {}) as Record<string, unknown>
      if (booleanQueryOrBody(body.targetIsPlatformAdmin)) {
        throw new HttpError(409, '平台管理员在 Pacta 中始终拥有全部权限')
      }
      const allow = parsePermissionKeyList(body.allow ?? [], 'allow')
      const deny = parsePermissionKeyList(body.deny ?? [], 'deny')
      const overrides = normalizePactaPermissionOverrides({ allow, deny })
      const actorAuthUserId = typeof body.actorAuthUserId === 'string' && body.actorAuthUserId.trim()
        ? body.actorAuthUserId.trim()
        : 'passauth-system'

      await store.withTransaction(async (client) => {
        await client.query(
          `INSERT INTO pacta.user_profiles (auth_user_id, username, display_name, role, customer_group_ids, permission_overrides_json, updated_at)
           VALUES ($1, '', '', 'dispatcher', '[]'::jsonb, $2::jsonb, now())
           ON CONFLICT (auth_user_id) DO UPDATE
             SET permission_overrides_json = EXCLUDED.permission_overrides_json,
                 updated_at = now()`,
          [authUserId, JSON.stringify(overrides)],
        )
        await client.query(
          `INSERT INTO pacta.audit_logs (id, actor_auth_user_id, action, target_type, target_id, detail_json)
           VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
          [
            randomUUID(),
            actorAuthUserId,
            'platform_update_user_permissions',
            'user_profile',
            authUserId,
            JSON.stringify({ overrides }),
          ],
        )
      })

      const [profile, customerGroups] = await Promise.all([
        getProfileByAuthUserId(store, authUserId),
        listActiveCustomerGroups(store),
      ])
      response.json(buildBusinessPermissionsPayload(profile, customerGroups, false))
    } catch (error) {
      next(error)
    }
  })

  app.put('/internal/platform/users/:authUserId/permissions', async (request, response, next) => {
    try {
      const authUserId = String(request.params.authUserId ?? '').trim()
      if (!authUserId) throw new HttpError(400, 'authUserId 不能为空')
      const body = (request.body ?? {}) as Record<string, unknown>
      if (booleanQueryOrBody(body.targetIsPlatformAdmin)) {
        throw new HttpError(409, '平台管理员在 Pacta 中始终拥有全部权限')
      }
      const desiredKeys = parsePermissionKeyList(body.permissionKeys, 'permissionKeys')
      const actorAuthUserId = typeof body.actorAuthUserId === 'string' && body.actorAuthUserId.trim()
        ? body.actorAuthUserId.trim()
        : 'passauth-system'

      await store.withTransaction(async (client) => {
        const existingRow = (
          await client.query<{ role: string }>('SELECT role FROM pacta.user_profiles WHERE auth_user_id = $1', [authUserId])
        ).rows[0]
        const baseRole: PactaRole = existingRow?.role === 'admin' ? 'admin' : 'dispatcher'
        const overrides = computePactaOverridesForEffectiveKeys(baseRole, desiredKeys)
        await client.query(
          `INSERT INTO pacta.user_profiles (auth_user_id, username, display_name, role, customer_group_ids, permission_overrides_json, updated_at)
           VALUES ($1, '', '', $2, '[]'::jsonb, $3::jsonb, now())
           ON CONFLICT (auth_user_id) DO UPDATE
             SET permission_overrides_json = EXCLUDED.permission_overrides_json,
                 updated_at = now()`,
          [authUserId, baseRole, JSON.stringify(overrides)],
        )
        await client.query(
          `INSERT INTO pacta.audit_logs (id, actor_auth_user_id, action, target_type, target_id, detail_json)
           VALUES ($1, $2, $3, $4, $5, $6::jsonb)`,
          [
            randomUUID(),
            actorAuthUserId,
            'platform_set_user_effective_permissions',
            'user_profile',
            authUserId,
            JSON.stringify({ permissionKeys: desiredKeys, overrides }),
          ],
        )
      })

      const [profile, customerGroups] = await Promise.all([
        getProfileByAuthUserId(store, authUserId),
        listActiveCustomerGroups(store),
      ])
      response.json(buildBusinessPermissionsPayload(profile, customerGroups, false))
    } catch (error) {
      next(error)
    }
  })
}
