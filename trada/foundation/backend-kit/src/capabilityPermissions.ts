import { randomUUID } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import express from 'express'
import { HttpError } from './httpError.js'
import { hasValidInternalPlatformToken, INTERNAL_PLATFORM_TOKEN_HEADER } from './internalToken.js'

export interface CapabilityItem {
  key: string
  label: string
  group: string
  requires?: string[]
  adminOnly?: boolean
}

export interface CapabilityState {
  catalog: CapabilityItem[]
  defaultPermissionKeys: string[]
  effectivePermissionKeys: string[]
  deniedKeys: string[]
  version: number
  locked: boolean
}

export interface CapabilityActor {
  authUserId: string
  isPlatformAdmin: boolean
}

export interface CapabilityPermissions {
  get(authUserId: string, isPlatformAdmin?: boolean): CapabilityState
  set(authUserId: string, input: unknown): CapabilityState
  assert(actor: CapabilityActor, key: string): void
  allows(actor: CapabilityActor, key: string): boolean
}

export function computeEffectiveCapabilityKeys(
  catalog: readonly CapabilityItem[],
  denied: readonly string[],
  admin = false,
): string[] {
  if (admin) return catalog.map((item) => item.key)
  const editable = catalog.filter((item) => !item.adminOnly).map((item) => item.key)
  const keys = new Set(editable.filter((key) => !denied.includes(key)))
  for (let pass = 0; pass < catalog.length; pass += 1) {
    for (const item of catalog) {
      if (item.requires?.some((key) => !keys.has(key))) keys.delete(item.key)
    }
  }
  return [...keys]
}

const VALID_PREFIX = /^[a-z][a-z0-9_]*$/

export interface CreateSqliteCapabilityPermissionsOptions {
  db: DatabaseSync
  tablePrefix: string
  catalog: readonly CapabilityItem[]
}

// Each App owns its grants and audit tables. Missing overrides preserve the existing
// ordinary-user capabilities; reads never create profiles or rewrite grants.
export function createSqliteCapabilityPermissions(
  options: CreateSqliteCapabilityPermissionsOptions,
): CapabilityPermissions {
  const { db, tablePrefix } = options
  if (!VALID_PREFIX.test(tablePrefix)) {
    throw new Error(`Invalid capability tablePrefix: ${tablePrefix}`)
  }
  const catalog = [...options.catalog]
  const editable = catalog.filter((item) => !item.adminOnly).map((item) => item.key)
  const overridesTable = `${tablePrefix}_capability_overrides`
  const auditTable = `${tablePrefix}_capability_audit`

  function validId(value: unknown): string {
    if (typeof value !== 'string' || !value.trim() || value.length > 200) {
      throw new HttpError(400, '账号标识无效')
    }
    return value.trim()
  }

  function parseDeniedKeys(value: unknown): string[] {
    if (
      !Array.isArray(value) ||
      value.length > editable.length ||
      value.some((key) => typeof key !== 'string' || !editable.includes(key)) ||
      new Set(value).size !== value.length
    ) {
      throw new HttpError(400, '权限选项无效')
    }
    return editable.filter((key) => value.includes(key))
  }

  db.exec(`
    create table if not exists ${overridesTable} (
      auth_user_id text primary key, denied_keys_json text not null,
      version integer not null check(version > 0), updated_at text not null
    );
    create table if not exists ${auditTable} (
      id text primary key, actor_auth_user_id text not null, target_auth_user_id text not null,
      action text not null, version integer not null, created_at text not null
    );
  `)

  function get(authUserId: string, admin = false): CapabilityState {
    validId(authUserId)
    const row = db
      .prepare(`select denied_keys_json, version from ${overridesTable} where auth_user_id=?`)
      .get(authUserId) as { denied_keys_json: string; version: number } | undefined
    let denied: string[] = []
    if (row) {
      try {
        denied = parseDeniedKeys(JSON.parse(row.denied_keys_json))
      } catch {
        throw new HttpError(503, '权限设置暂时无法读取')
      }
      if (!Number.isSafeInteger(row.version) || row.version < 1) {
        throw new HttpError(503, '权限版本无效')
      }
    }
    return {
      catalog,
      defaultPermissionKeys: admin ? catalog.map((item) => item.key) : editable,
      effectivePermissionKeys: computeEffectiveCapabilityKeys(catalog, denied, admin),
      deniedKeys: denied,
      version: row?.version ?? 0,
      locked: admin,
    }
  }

  return {
    get,
    set(authUserId, value) {
      const targetId = validId(authUserId)
      if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new HttpError(400, '权限设置格式无效')
      }
      const input = value as Record<string, unknown>
      if (
        Object.keys(input).some(
          (key) => !['deniedKeys', 'version', 'actorAuthUserId', 'targetIsPlatformAdmin'].includes(key),
        ) ||
        typeof input.targetIsPlatformAdmin !== 'boolean'
      ) {
        throw new HttpError(400, '权限设置字段无效')
      }
      if (input.targetIsPlatformAdmin) {
        throw new HttpError(409, '平台管理员权限不能单独取消')
      }
      const actorId = validId(input.actorAuthUserId)
      const denied = parseDeniedKeys(input.deniedKeys)
      if (
        !Number.isSafeInteger(input.version) ||
        Number(input.version) < 0 ||
        Number(input.version) >= Number.MAX_SAFE_INTEGER
      ) {
        throw new HttpError(400, '权限版本无效')
      }
      db.exec('begin immediate')
      try {
        const current = get(targetId)
        if (current.version !== input.version) {
          throw new HttpError(409, '权限已被其他管理员修改，请重新读取后再保存')
        }
        const version = current.version + 1
        const timestamp = new Date().toISOString()
        db.prepare(
          `insert into ${overridesTable}(auth_user_id,denied_keys_json,version,updated_at) values(?,?,?,?)
           on conflict(auth_user_id) do update set denied_keys_json=excluded.denied_keys_json,version=excluded.version,updated_at=excluded.updated_at`,
        ).run(targetId, JSON.stringify(denied), version, timestamp)
        db.prepare(
          `insert into ${auditTable}(id,actor_auth_user_id,target_auth_user_id,action,version,created_at) values(?,?,?,?,?,?)`,
        ).run(randomUUID(), actorId, targetId, 'update_capabilities', version, timestamp)
        const saved = get(targetId)
        db.exec('commit')
        return saved
      } catch (error) {
        if (db.isTransaction) db.exec('rollback')
        throw error
      }
    },
    allows(actor, key) {
      return get(actor.authUserId, actor.isPlatformAdmin).effectivePermissionKeys.includes(key)
    },
    assert(actor, key) {
      if (!get(actor.authUserId, actor.isPlatformAdmin).effectivePermissionKeys.includes(key)) {
        throw new HttpError(403, '当前账号没有此操作权限')
      }
    },
  }
}

// Only PassAuth's authenticated administration channel may access this router.
export function registerCapabilityRoutes(
  app: express.Express,
  permissions: CapabilityPermissions,
  internalToken?: string,
) {
  const router = express.Router()
  router.use('/users/:authUserId/capabilities', (request, _response, next) => {
    if (!hasValidInternalPlatformToken(request.get(INTERNAL_PLATFORM_TOKEN_HEADER), internalToken ?? '')) {
      next(new HttpError(401, '内部管理认证失败'))
      return
    }
    next()
  })
  router.use(express.json({ limit: '16kb' }))
  router.get('/users/:authUserId/capabilities', (request, response) => {
    if (request.query.targetIsPlatformAdmin !== 'true' && request.query.targetIsPlatformAdmin !== 'false') {
      throw new HttpError(400, '账号类型无效')
    }
    response.json(
      permissions.get(String(request.params.authUserId), request.query.targetIsPlatformAdmin === 'true'),
    )
  })
  router.put('/users/:authUserId/capabilities', (request, response) => {
    response.json(permissions.set(String(request.params.authUserId), request.body))
  })
  app.use('/internal/platform', router)
}
