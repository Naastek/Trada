import crypto from 'node:crypto'
import type { Pool, PoolClient } from 'pg'
import {
  FOLIO_CORE_SUPPLIER_SUBTYPES,
  FOLIO_ROLE_FIELD,
  FOLIO_SUPPLIER_SUBTYPE_FIELD,
  folioEntityRoles,
  folioEntitySupplierSubtypes,
  folioGroupRoles,
  folioStringArray,
} from './folioFields.js'
import type { Queryable } from './sequences.js'
import { clearCoreSchemaCache } from './schemaCache.js'

const ROLE_MIGRATION_ADVISORY_LOCK_KEY = 4870202601

export interface FolioRoleMigrationPreviewRow {
  id: string
  kind: 'groups' | 'entities'
  code: string | null
  name: string
  before: Record<string, unknown>
  after: Record<string, unknown>
  changed: boolean
}

export interface FolioRoleMigrationSummary {
  scannedGroups: number
  migratedGroups: number
  scannedEntities: number
  migratedEntities: number
  updatedGroupings: number
}

function isPoolLike(client: Queryable): client is Pool {
  return typeof (client as Partial<Pool>).connect === 'function'
}

async function supportsAdvisoryXactLock(client: Queryable): Promise<boolean> {
  return client
    .query(`SELECT 1 FROM pg_proc WHERE proname = 'pg_advisory_xact_lock' LIMIT 1`)
    .then((res) => Boolean(res.rowCount))
    .catch(() => false)
}

async function tableExists(client: Queryable, schemaName: string, tableName: string): Promise<boolean> {
  return client
    .query(`SELECT 1 FROM ${schemaName}.${tableName} LIMIT 0`)
    .then(() => true)
    .catch(() => false)
}

async function runInExplicitTransaction<T>(
  client: Queryable,
  fn: (tx: Queryable) => Promise<T>,
): Promise<T> {
  if (isPoolLike(client)) {
    const conn: PoolClient = await client.connect()
    try {
      await conn.query('BEGIN')
      const result = await fn(conn)
      await conn.query('COMMIT')
      return result
    } catch (error) {
      await conn.query('ROLLBACK').catch(() => {})
      throw error
    } finally {
      conn.release()
    }
  }
  return fn(client)
}

function sortedStrings(values: readonly string[]): string[] {
  return [...new Set(values)].sort((left, right) => left.localeCompare(right))
}

function needsGroupMigration(fields: Record<string, unknown>): boolean {
  if (Object.prototype.hasOwnProperty.call(fields, '往来角色')) return true
  if (Object.prototype.hasOwnProperty.call(fields, '集团类型')) return true
  const rawRoles = folioStringArray(fields[FOLIO_ROLE_FIELD])
  return rawRoles.includes('我方主体') || rawRoles.includes('物流商')
}

function needsEntityMigration(fields: Record<string, unknown>): boolean {
  if (Object.prototype.hasOwnProperty.call(fields, '主体用途')) return true
  if (Object.prototype.hasOwnProperty.call(fields, '往来角色')) return true
  const rawRoles = folioStringArray(fields[FOLIO_ROLE_FIELD])
  return rawRoles.includes('我方主体') || rawRoles.includes('物流商')
}

function buildMigratedGroupFields(fields: Record<string, unknown>): Record<string, unknown> {
  const next: Record<string, unknown> = { ...fields }
  const roles = sortedStrings(folioGroupRoles(fields))
  delete next['往来角色']
  delete next['集团类型']
  next[FOLIO_ROLE_FIELD] = roles
  return next
}

function buildMigratedEntityFields(fields: Record<string, unknown>): Record<string, unknown> {
  const next: Record<string, unknown> = { ...fields }
  const roles = sortedStrings(folioEntityRoles(fields))
  const subtypes = roles.includes('供应商')
    ? sortedStrings(
        (() => {
          const derived = folioEntitySupplierSubtypes(fields)
          return derived.length > 0 ? derived : ['货品']
        })(),
      )
    : []
  delete next['主体用途']
  delete next['往来角色']
  next[FOLIO_ROLE_FIELD] = roles
  next[FOLIO_SUPPLIER_SUBTYPE_FIELD] = subtypes
  return next
}

/**
 * Ensures `folio.field_options` exists and seeds the core immutable supplier subtypes (`货品`, `物流`, `仓储`).
 * Idempotent and compatible with both PostgreSQL 16+ and pg-mem.
 */
export async function ensureFolioFieldOptionsSchema(client: Queryable): Promise<void> {
  if (!(await tableExists(client, 'folio', 'field_options'))) {
    await client.query(`
      CREATE TABLE IF NOT EXISTS folio.field_options (
        kind text NOT NULL,
        field_name text NOT NULL,
        option_value text NOT NULL,
        normalized_value text NOT NULL,
        is_core boolean NOT NULL DEFAULT false,
        sort_order integer NOT NULL DEFAULT 100,
        created_by_auth_user_id text,
        created_by_display_name text,
        created_at timestamptz NOT NULL DEFAULT now(),
        PRIMARY KEY (kind, field_name, normalized_value)
      )
    `)
    await client.query(
      `CREATE INDEX IF NOT EXISTS idx_folio_field_options_lookup ON folio.field_options (kind, field_name, sort_order, created_at)`,
    )
  } else {
    const hasNormalizedCol = await client
      .query(`SELECT normalized_value FROM folio.field_options LIMIT 0`)
      .then(() => true)
      .catch(() => false)
    if (!hasNormalizedCol) {
      await client.query(`ALTER TABLE folio.field_options ADD COLUMN normalized_value text`)
      await client.query(`UPDATE folio.field_options SET normalized_value = lower(btrim(option_value)) WHERE normalized_value IS NULL`)
      await client.query(`ALTER TABLE folio.field_options ALTER COLUMN normalized_value SET NOT NULL`)
      await client.query(
        `CREATE UNIQUE INDEX IF NOT EXISTS uq_folio_field_options_norm ON folio.field_options (kind, field_name, normalized_value)`,
      )
    }
  }

  const coreEntries: Array<{ value: string; sortOrder: number }> = [
    { value: FOLIO_CORE_SUPPLIER_SUBTYPES[0], sortOrder: 10 },
    { value: FOLIO_CORE_SUPPLIER_SUBTYPES[1], sortOrder: 20 },
    { value: FOLIO_CORE_SUPPLIER_SUBTYPES[2], sortOrder: 30 },
  ]
  for (const entry of coreEntries) {
    await client.query(
      `INSERT INTO folio.field_options (kind, field_name, option_value, normalized_value, is_core, sort_order)
       VALUES ('entities', $1, $2, $3, true, $4)
       ON CONFLICT (kind, field_name, normalized_value) DO UPDATE
       SET is_core = true, sort_order = EXCLUDED.sort_order`,
      [FOLIO_SUPPLIER_SUBTYPE_FIELD, entry.value, entry.value.toLocaleLowerCase(), entry.sortOrder],
    )
  }
  clearCoreSchemaCache(client)
}

/**
 * Read-only preview of all `groups` and `entities` rows in `folio.records` that would be migrated
 * to the unified two-layer role model (`角色` + `供应商细分`).
 */
export async function previewFolioRoleModelMigration(client: Queryable): Promise<FolioRoleMigrationPreviewRow[]> {
  if (!(await tableExists(client, 'folio', 'records'))) return []
  const res = await client.query<{
    id: string
    kind: 'groups' | 'entities'
    code: string | null
    fields: Record<string, unknown>
  }>(
    `SELECT id, kind, code, fields
     FROM folio.records
     WHERE kind IN ('groups', 'entities')
     ORDER BY kind ASC, code ASC NULLS LAST, id ASC`,
  )
  return res.rows.map((row) => {
    const fields = row.fields ?? {}
    const changed = row.kind === 'groups' ? needsGroupMigration(fields) : needsEntityMigration(fields)
    const after = changed
      ? row.kind === 'groups'
        ? buildMigratedGroupFields(fields)
        : buildMigratedEntityFields(fields)
      : fields
    const name =
      row.kind === 'groups'
        ? String(fields['集团名称'] ?? row.code ?? row.id)
        : String(fields['全名'] ?? row.code ?? row.id)
    return {
      id: row.id,
      kind: row.kind,
      code: row.code,
      name,
      before: fields,
      after,
      changed,
    }
  })
}

/**
 * Idempotently migrates legacy `groups` (`往来角色` -> `角色`) and `entities` (`主体用途` + `往来角色` -> `角色` + `供应商细分`),
 * bumps `version` and `updated_at` so downstream caches/ETags/Richer sync watermarks refresh automatically,
 * records revision + change history, and updates `folio.catalog_groupings`.
 */
export async function ensureFolioRoleModelMigrated(client: Queryable): Promise<FolioRoleMigrationSummary> {
  const summary: FolioRoleMigrationSummary = {
    scannedGroups: 0,
    migratedGroups: 0,
    scannedEntities: 0,
    migratedEntities: 0,
    updatedGroupings: 0,
  }
  if (!(await tableExists(client, 'folio', 'records'))) return summary

  const hasRevisions = await tableExists(client, 'folio', 'record_revisions')
  const hasChanges = await tableExists(client, 'folio', 'record_changes')
  const hasGroupings = await tableExists(client, 'folio', 'catalog_groupings')

  // Fast read-only preflight: skip opening a write transaction when nothing needs migrating.
  const preflightRecords = await client.query<{ kind: 'groups' | 'entities'; fields: Record<string, unknown> }>(
    `SELECT kind, fields FROM folio.records WHERE kind IN ('groups', 'entities')`,
  )
  let anyRecordNeedsMigration = false
  for (const row of preflightRecords.rows) {
    const fields = row.fields ?? {}
    if (row.kind === 'groups') {
      summary.scannedGroups += 1
      if (needsGroupMigration(fields)) anyRecordNeedsMigration = true
    } else {
      summary.scannedEntities += 1
      if (needsEntityMigration(fields)) anyRecordNeedsMigration = true
    }
  }
  let anyGroupingNeedsMigration = false
  if (hasGroupings) {
    const grpCheck = await client.query(
      `SELECT 1 FROM folio.catalog_groupings
       WHERE (kind = 'groups' AND field = '往来角色')
          OR (kind = 'entities' AND field IN ('主体用途', '往来角色'))
       LIMIT 1`,
    )
    anyGroupingNeedsMigration = Boolean(grpCheck.rowCount)
  }
  if (!anyRecordNeedsMigration && !anyGroupingNeedsMigration) {
    return summary
  }
  summary.scannedGroups = 0
  summary.scannedEntities = 0

  const canLock = await supportsAdvisoryXactLock(client)

  return runInExplicitTransaction(client, async (tx) => {
    if (canLock) {
      await tx.query(`SELECT pg_advisory_xact_lock($1)`, [ROLE_MIGRATION_ADVISORY_LOCK_KEY])
    }

    const candidateRes = await tx.query<{ id: string; kind: 'groups' | 'entities' }>(
      `SELECT id, kind
       FROM folio.records
       WHERE kind IN ('groups', 'entities')
       ORDER BY kind ASC, id ASC`,
    )

    for (const candidate of candidateRes.rows) {
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const lockedRow = (
          await tx.query<{
            id: string
            kind: 'groups' | 'entities'
            code: string | null
            fields: Record<string, unknown>
            version: number
            availability: string
          }>(
            `SELECT id, kind, code, fields, version, availability
             FROM folio.records
             WHERE id = $1
             FOR UPDATE`,
            [candidate.id],
          )
        ).rows[0]
        if (!lockedRow) break

        const fields = lockedRow.fields ?? {}
        if (lockedRow.kind === 'groups') {
          if (attempt === 0) summary.scannedGroups += 1
          if (!needsGroupMigration(fields)) break
          const expectedVersion = Number(lockedRow.version ?? 1)
          const nextFields = buildMigratedGroupFields(fields)
          const nextVersion = expectedVersion + 1
          const updateRes = await tx.query(
            `UPDATE folio.records
             SET fields = $2::jsonb, version = $3, updated_at = now()
             WHERE id = $1 AND version = $4`,
            [lockedRow.id, JSON.stringify(nextFields), nextVersion, expectedVersion],
          )
          if (!updateRes.rowCount) continue

          if (hasRevisions) {
            await tx.query(
              `INSERT INTO folio.record_revisions (id, record_id, version, fields, code, availability, source, actor_auth_user_id)
               VALUES ($1, $2, $3, $4::jsonb, $5, $6, 'system', 'system')
               ON CONFLICT (record_id, version) DO NOTHING`,
              [crypto.randomUUID(), lockedRow.id, nextVersion, JSON.stringify(nextFields), lockedRow.code, lockedRow.availability],
            )
          }
          if (hasChanges) {
            const label = typeof nextFields['集团名称'] === 'string' && nextFields['集团名称'].trim()
              ? nextFields['集团名称'].trim()
              : lockedRow.code ?? lockedRow.id
            await tx.query(
              `INSERT INTO folio.record_changes (
                 id, record_id, kind, code, label, version, action, origin_system, actor_auth_user_id, actor_display_name, field_changes, evidence
               ) VALUES ($1, $2, 'groups', $3, $4, $5, 'updated', 'system', 'system', '系统迁移', $6::jsonb, $7::jsonb)`,
              [
                crypto.randomUUID(),
                lockedRow.id,
                lockedRow.code,
                label,
                nextVersion,
                JSON.stringify([{ field: FOLIO_ROLE_FIELD, before: fields['往来角色'] ?? fields[FOLIO_ROLE_FIELD] ?? [], after: nextFields[FOLIO_ROLE_FIELD] }]),
                JSON.stringify({ migration: 'folio_role_two_layer_v1' }),
              ],
            )
          }
          summary.migratedGroups += 1
          break
        } else {
          if (attempt === 0) summary.scannedEntities += 1
          if (!needsEntityMigration(fields)) break
          const expectedVersion = Number(lockedRow.version ?? 1)
          const nextFields = buildMigratedEntityFields(fields)
          const nextVersion = expectedVersion + 1
          const updateRes = await tx.query(
            `UPDATE folio.records
             SET fields = $2::jsonb, version = $3, updated_at = now()
             WHERE id = $1 AND version = $4`,
            [lockedRow.id, JSON.stringify(nextFields), nextVersion, expectedVersion],
          )
          if (!updateRes.rowCount) continue

          if (hasRevisions) {
            await tx.query(
              `INSERT INTO folio.record_revisions (id, record_id, version, fields, code, availability, source, actor_auth_user_id)
               VALUES ($1, $2, $3, $4::jsonb, $5, $6, 'system', 'system')
               ON CONFLICT (record_id, version) DO NOTHING`,
              [crypto.randomUUID(), lockedRow.id, nextVersion, JSON.stringify(nextFields), lockedRow.code, lockedRow.availability],
            )
          }
          if (hasChanges) {
            const label = typeof nextFields['全名'] === 'string' && nextFields['全名'].trim()
              ? nextFields['全名'].trim()
              : lockedRow.code ?? lockedRow.id
            await tx.query(
              `INSERT INTO folio.record_changes (
                 id, record_id, kind, code, label, version, action, origin_system, actor_auth_user_id, actor_display_name, field_changes, evidence
               ) VALUES ($1, $2, 'entities', $3, $4, $5, 'updated', 'system', 'system', '系统迁移', $6::jsonb, $7::jsonb)`,
              [
                crypto.randomUUID(),
                lockedRow.id,
                lockedRow.code,
                label,
                nextVersion,
                JSON.stringify([
                  { field: FOLIO_ROLE_FIELD, before: { 主体用途: fields['主体用途'] ?? [], 往来角色: fields['往来角色'] ?? [] }, after: nextFields[FOLIO_ROLE_FIELD] },
                  { field: FOLIO_SUPPLIER_SUBTYPE_FIELD, before: [], after: nextFields[FOLIO_SUPPLIER_SUBTYPE_FIELD] },
                ]),
                JSON.stringify({ migration: 'folio_role_two_layer_v1' }),
              ],
            )
          }
          summary.migratedEntities += 1
          break
        }
      }
    }

    if (hasGroupings) {
      const grpRes = await tx.query(
        `UPDATE folio.catalog_groupings
         SET field = $1, updated_at = now()
         WHERE (kind = 'groups' AND field = '往来角色')
            OR (kind = 'entities' AND field IN ('主体用途', '往来角色'))`,
        [FOLIO_ROLE_FIELD],
      )
      summary.updatedGroupings = grpRes.rowCount ?? 0
    }

    return summary
  })
}
