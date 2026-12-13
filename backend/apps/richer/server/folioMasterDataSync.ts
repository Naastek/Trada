import { randomUUID } from 'node:crypto'
import type { Pool, PoolClient, QueryResultRow } from 'pg'
import {
  extractFolioProductSpecification,
  folioEntityName,
  folioEntityRoles,
  folioEntityShortName,
  folioEntitySupplierSubtypes,
  folioGroupName,
  folioLinkedGroupIds,
  folioProductName,
  folioProductShortOrFullName,
  folioText,
  isFolioCounterpartyEntity as isCoreFolioCounterpartyEntity,
  isFolioCustomerGroup,
  isFolioOwnEntity,
  isFolioRecordActive,
  resolveLocalSourceId,
  safeCoreTableColumns,
  safeCoreTableExists,
} from '@trada/core-db/folio-read'
import type { Party } from './domain.js'
import { withTransaction, type Queryable } from './postgresRepositoryHelpers.js'
import { nextProductCode } from './productCode.js'

type FolioMasterRow = QueryResultRow & {
  id: string
  kind: 'groups' | 'entities' | 'products'
  code: string | null
  fields: Record<string, unknown> | null
  availability: string
  version: number
  updated_at?: Date | string | null
}

export type SyncFolioMasterDataOptions = {
  forceFullRepair?: boolean
}

type BindingRow = QueryResultRow & {
  id: string
  source_table: 'customer_groups' | 'own_entities' | 'parties' | 'products'
  source_id: string
  folio_record_id: string
  record_versions: Record<string, unknown> | null
  status: string
}

export function isFolioCounterpartyEntity(row: Pick<FolioMasterRow, 'kind' | 'fields'>): boolean {
  if (row.kind !== 'entities') return false
  const fields = row.fields ?? {}
  const roles = folioEntityRoles(fields)
  // Entities with no roles specified yet are treated as counterparties unless explicitly pure 我方
  if (roles.length === 0) return true
  return isCoreFolioCounterpartyEntity({ kind: 'entities', fields })
}

export function mappedPartyRoles(fields: Record<string, unknown>): Party['roles'] {
  const roles = folioEntityRoles(fields)
  const subtypes = folioEntitySupplierSubtypes(fields)
  const out = new Set<Party['roles'][number]>()
  if (roles.includes('客户')) out.add('customer')
  if (roles.includes('供应商')) {
    if (subtypes.includes('物流')) out.add('carrier')
    if (subtypes.length === 0 || subtypes.some((s) => s !== '物流')) out.add('supplier')
  }
  return [...out]
}

function recordedVersion(binding: BindingRow | undefined, folioId: string): number | null {
  if (!binding?.record_versions || typeof binding.record_versions !== 'object') return null
  const value = binding.record_versions[folioId]
  return typeof value === 'number' && Number.isFinite(value) ? value : null
}

async function tableExists(client: Queryable, tableSql: string): Promise<boolean> {
  const dotIdx = tableSql.indexOf('.')
  if (dotIdx > 0) {
    return safeCoreTableExists(client, tableSql.slice(0, dotIdx), tableSql.slice(dotIdx + 1))
  }
  return safeCoreTableExists(client, 'public', tableSql)
}

async function hasAnyPartyReference(client: Queryable, partyId: string): Promise<boolean> {
  const checks: Array<{ table: string; column?: string; sql: string; params: unknown[] }> = [
    { table: 'deal_leg_terms', sql: 'select 1 from deal_leg_terms where party_id=$1 limit 1', params: [partyId] },
    { table: 'trade_deals', sql: 'select 1 from trade_deals where customer_party_id=$1 limit 1', params: [partyId] },
    { table: 'legal_contracts', sql: 'select 1 from legal_contracts where party_id=$1 limit 1', params: [partyId] },
    { table: 'legal_contract_revisions', sql: 'select 1 from legal_contract_revisions where party_id=$1 limit 1', params: [partyId] },
    { table: 'freight_orders', sql: 'select 1 from freight_orders where carrier_party_id=$1 limit 1', params: [partyId] },
    { table: 'settlement_periods', sql: 'select 1 from settlement_periods where party_id=$1 limit 1', params: [partyId] },
    { table: 'customer_titles', sql: 'select 1 from customer_titles where customer_party_id=$1 limit 1', params: [partyId] },
    { table: 'document_links', sql: "select 1 from document_links where linked_type='party' and linked_id=$1 limit 1", params: [partyId] },
    { table: 'folio_reference_snapshots', sql: "select 1 from folio_reference_snapshots where source_table='parties' and source_record_id=$1 limit 1", params: [partyId] },
    { table: 'ar_ap_statements', column: 'party_id', sql: 'select 1 from ar_ap_statements where party_id=$1 limit 1', params: [partyId] },
    { table: 'ar_ap_invoices', column: 'party_id', sql: 'select 1 from ar_ap_invoices where party_id=$1 limit 1', params: [partyId] },
    { table: 'ar_ap_payments', column: 'party_id', sql: 'select 1 from ar_ap_payments where party_id=$1 limit 1', params: [partyId] },
    { table: 'other_cost_items', column: 'payee_party_id', sql: 'select 1 from other_cost_items where payee_party_id=$1 limit 1', params: [partyId] },
  ]
  for (const check of checks) {
    if (check.column) {
      const cols = await safeCoreTableColumns(client, 'public', check.table)
      if (!cols.has(check.column)) continue
    } else if (!(await tableExists(client, check.table))) {
      continue
    }
    const res = await client.query(check.sql, check.params)
    if (res.rowCount) return true
  }
  return false
}

async function hasAnyProductReference(client: Queryable, productId: string): Promise<boolean> {
  const checks: Array<{ table: string; column?: string; sql: string; params: unknown[] }> = [
    { table: 'trade_deals', sql: 'select 1 from trade_deals where product_id=$1 limit 1', params: [productId] },
    { table: 'legal_contract_products', sql: 'select 1 from legal_contract_products where product_id=$1 limit 1', params: [productId] },
    { table: 'legal_contract_revision_products', sql: 'select 1 from legal_contract_revision_products where product_id=$1 limit 1', params: [productId] },
    { table: 'contract_lines', sql: 'select 1 from contract_lines where product_id=$1 limit 1', params: [productId] },
    { table: 'executions', column: 'product_id', sql: 'select 1 from executions where product_id=$1 limit 1', params: [productId] },
    { table: 'warehouse_pool_cost_ledgers', column: 'product_id', sql: 'select 1 from warehouse_pool_cost_ledgers where product_id=$1 limit 1', params: [productId] },
    { table: 'folio_reference_snapshots', sql: "select 1 from folio_reference_snapshots where source_table='products' and source_record_id=$1 limit 1", params: [productId] },
  ]
  for (const check of checks) {
    if (check.column) {
      const cols = await safeCoreTableColumns(client, 'public', check.table)
      if (!cols.has(check.column)) continue
    } else if (!(await tableExists(client, check.table))) {
      continue
    }
    const res = await client.query(check.sql, check.params)
    if (res.rowCount) return true
  }
  return false
}

async function ensureDefaultCategoryId(client: PoolClient): Promise<string> {
  const existing = (
    await client.query<{ id: string }>(
      `select id from categories order by case when id = 'cat-default' then 0 when status = 'active' then 1 else 2 end, created_at asc limit 1`,
    )
  ).rows[0]
  if (existing?.id) return existing.id
  await client.query(
    `insert into categories(id, name, status) values('cat-default', '未分类', 'active') on conflict(id) do nothing`,
  )
  return 'cat-default'
}

async function upsertBinding(
  client: PoolClient,
  sourceTable: BindingRow['source_table'],
  sourceId: string,
  folioRecordId: string,
  version: number,
  hasBindingsTable: boolean,
) {
  if (!hasBindingsTable) return
  const existing = (
    await client.query<{ id: string; source_id: string; folio_record_id: string }>(
      `select id, source_id, folio_record_id from folio_source_bindings where source_table = $1 and (folio_record_id = $2 or source_id = $3) limit 1`,
      [sourceTable, folioRecordId, sourceId],
    )
  ).rows[0]
  const versionJson = JSON.stringify({ [folioRecordId]: version })
  if (existing) {
    await client.query(
      `update folio_source_bindings
       set source_id = $2, folio_record_id = $3, record_versions = $4::jsonb, status = 'active', updated_at = now()
       where id = $1`,
      [existing.id, sourceId, folioRecordId, versionJson],
    )
    return
  }
  await client.query(
    `insert into folio_source_bindings(id, source_table, source_id, folio_record_id, field_bindings, record_versions, status)
     values($1, $2, $3, $4, '{}'::jsonb, $5::jsonb, 'active')`,
    [randomUUID(), sourceTable, sourceId, folioRecordId, versionJson],
  )
}

/**
 * Ensures a single Folio product exists in Richer's `public.products` and is bound
 * in `public.folio_source_bindings`. Used by `folioContractSync.ts` so contract
 * product lines are never silently dropped when a Folio product hasn't been synced yet.
 */
export async function ensureLocalProduct(client: PoolClient, folioProductId: string): Promise<string | null> {
  const resolved = await resolveLocalSourceId(client, 'products', folioProductId)
  if (resolved) return resolved

  const folioRow = (
    await client.query<FolioMasterRow>(
      `select id, kind, code, fields, availability, version from folio.records where id = $1 and kind = 'products' limit 1`,
      [folioProductId],
    )
  ).rows[0]
  if (!folioRow) return null

  const fields = (folioRow.fields ?? {}) as Record<string, unknown>
  const name = folioProductShortOrFullName(fields) || folioProductName(fields) || folioRow.code?.trim() || folioRow.id
  const specification = extractFolioProductSpecification(fields) || null
  const status: 'active' | 'inactive' = isFolioRecordActive({ availability: folioRow.availability, fields }) ? 'active' : 'inactive'
  const hasBindingsTable = await tableExists(client, 'folio_source_bindings')

  const nameMatches = (
    await client.query<{ id: string; code: string; name: string; created_at: Date }>(
      `select id, code, name, created_at from products order by created_at asc, code asc`,
    )
  ).rows.filter((row) => row.name.trim() === name.trim())

  let localId: string | null = null
  if (nameMatches.length === 1) {
    localId = nameMatches[0]!.id
  } else if (nameMatches.length > 1) {
    for (const candidate of nameMatches) {
      if (await hasAnyProductReference(client, candidate.id)) {
        localId = candidate.id
        break
      }
    }
    localId ??= nameMatches[0]!.id
  }

  if (!localId) {
    const categoryId = await ensureDefaultCategoryId(client)
    const existingCodes = new Set(
      (await client.query<{ code: string }>('select code from products')).rows.map((r) => r.code),
    )
    const preferredCode = folioRow.code?.trim()
    const code = preferredCode && !existingCodes.has(preferredCode)
      ? preferredCode
      : nextProductCode([...existingCodes].filter((c) => /^PRD-[0-9]+$/.test(c)))
    localId = folioRow.id
    await client.query(
      `insert into products(id, code, name, category_id, specification, status)
       values($1, $2, $3, $4, $5, $6)
       on conflict do nothing`,
      [localId, code, name, categoryId, specification, status],
    )
  }

  await upsertBinding(client, 'products', localId, folioRow.id, folioRow.version ?? 1, hasBindingsTable)
  return localId
}

const inFlightMasterSync = new WeakMap<Pool | PoolClient, Promise<boolean>>()
const lastSyncedMasterDigests = new WeakMap<Pool | PoolClient, Map<string, string>>()

function formatMasterRecordDigest(row: FolioMasterRow): string {
  const updated =
    row.updated_at instanceof Date
      ? row.updated_at.toISOString()
      : row.updated_at != null
        ? String(row.updated_at)
        : ''
  return `${row.version ?? 0}:${updated}:${row.availability ?? ''}`
}

function bindingAlreadyUpToDate(
  binding: BindingRow | undefined,
  localId: string,
  folioId: string,
  version: number,
  forceFullRepair: boolean,
): boolean {
  if (forceFullRepair || !binding) return false
  return (
    binding.source_id === localId &&
    binding.folio_record_id === folioId &&
    binding.status === 'active' &&
    recordedVersion(binding, folioId) === version
  )
}

/**
 * Idempotently aligns Richer's four local master-data tables (`customer_groups`,
 * `own_entities`, `parties`, `products`) and `folio_source_bindings` with
 * authoritative `folio.records`:
 *  - Self-heals dangling bindings (where local row or folio record no longer exists)
 *  - Backfills missing active Folio records and binds pre-existing unbound local rows
 *  - Propagates Folio renames, short names, tax IDs, specifications, group links,
 *    roles, and archive transitions without clobbering Richer-owned local settings
 *  - Safely removes 0-reference duplicate products and 0-reference ghost parties
 *    that mirror a Folio group name
 */
export async function syncFolioMasterDataToRicher(
  pool: Pool | PoolClient,
  options?: SyncFolioMasterDataOptions,
): Promise<boolean> {
  const forceFullRepair = Boolean(options?.forceFullRepair)
  const existing = inFlightMasterSync.get(pool)
  if (existing && !forceFullRepair) return existing
  if (existing && forceFullRepair) {
    await existing
  }
  const promise = runSyncFolioMasterDataToRicher(pool, { forceFullRepair }).finally(() => {
    if (inFlightMasterSync.get(pool) === promise) inFlightMasterSync.delete(pool)
  })
  inFlightMasterSync.set(pool, promise)
  return promise
}

async function runSyncFolioMasterDataToRicher(
  pool: Pool | PoolClient,
  options: { forceFullRepair: boolean },
): Promise<boolean> {
  const forceFullRepair = options.forceFullRepair
  const folioRecordCols = await safeCoreTableColumns(pool, 'folio', 'records')
  if (folioRecordCols.size === 0) return false
  if (!(await tableExists(pool, 'customer_groups'))) return false
  if (!(await tableExists(pool, 'own_entities'))) return false
  if (!(await tableExists(pool, 'parties'))) return false
  if (!(await tableExists(pool, 'products'))) return false

  const hasUpdatedAtCol = folioRecordCols.has('updated_at')
  const folioSelectSql = `select id, kind, code, fields, availability, version${hasUpdatedAtCol ? ', updated_at' : ''}
       from folio.records
       where kind in ('groups', 'entities', 'products')
       order by kind asc, code asc nulls last, id asc`

  const hasBindingsTable = await tableExists(pool, 'folio_source_bindings')

  const [folioRes, bindingsRes, groupsRes, ownRes, partiesRes, partyRolesRes, productsRes] = await Promise.all([
    pool.query<FolioMasterRow>(folioSelectSql),
    hasBindingsTable
      ? pool.query<BindingRow>(
          `select id, source_table, source_id, folio_record_id, record_versions, status
           from folio_source_bindings
           where source_table in ('customer_groups', 'own_entities', 'parties', 'products')`,
        )
      : Promise.resolve({ rows: [] as BindingRow[] }),
    pool.query<{ id: string; name: string; status: 'active' | 'inactive' }>(
      `select id, name, status from customer_groups`,
    ),
    pool.query<{ id: string; name: string; short_name: string | null; tax_id: string | null; status: 'active' | 'inactive' }>(
      `select id, name, short_name, tax_id, status from own_entities`,
    ),
    pool.query<{ id: string; name: string; tax_id: string | null; customer_group_id: string | null; status: 'active' | 'inactive' }>(
      `select id, name, tax_id, customer_group_id, status from parties`,
    ),
    pool.query<{ party_id: string; role: string }>(`select party_id, role from party_roles`),
    pool.query<{ id: string; code: string; name: string; specification: string | null; status: 'active' | 'inactive'; created_at: Date }>(
      `select id, code, name, specification, status, created_at from products`,
    ),
  ])

  const folioRows = folioRes.rows
  if (!folioRows.length && !bindingsRes.rows.length) return true

  const folioById = new Map(folioRows.map((r) => [r.id, r]))
  const localIdsByTable: Record<BindingRow['source_table'], Set<string>> = {
    customer_groups: new Set(groupsRes.rows.map((r) => r.id)),
    own_entities: new Set(ownRes.rows.map((r) => r.id)),
    parties: new Set(partiesRes.rows.map((r) => r.id)),
    products: new Set(productsRes.rows.map((r) => r.id)),
  }

  // Fast preflight check: determine if any write is needed
  const hasDanglingBinding = bindingsRes.rows.some(
    (b) => !localIdsByTable[b.source_table].has(b.source_id) || !folioById.has(b.folio_record_id),
  )

  const bindingByTableAndFolio = new Map<string, BindingRow>()
  const boundSourceIdsByTable: Record<BindingRow['source_table'], Set<string>> = {
    customer_groups: new Set(),
    own_entities: new Set(),
    parties: new Set(),
    products: new Set(),
  }
  for (const b of bindingsRes.rows) {
    if (!localIdsByTable[b.source_table].has(b.source_id) || !folioById.has(b.folio_record_id)) continue
    bindingByTableAndFolio.set(`${b.source_table}:${b.folio_record_id}`, b)
    boundSourceIdsByTable[b.source_table].add(b.source_id)
  }

  const groupById = new Map(groupsRes.rows.map((r) => [r.id, r]))
  const ownById = new Map(ownRes.rows.map((r) => [r.id, r]))
  const partyById = new Map(partiesRes.rows.map((r) => [r.id, r]))
  const productById = new Map(productsRes.rows.map((r) => [r.id, r]))
  const rolesByPartyId = new Map<string, Set<string>>()
  for (const row of partyRolesRes.rows) {
    const set = rolesByPartyId.get(row.party_id) ?? new Set<string>()
    set.add(row.role)
    rolesByPartyId.set(row.party_id, set)
  }

  const folioGroups = folioRows.filter((r) => isFolioCustomerGroup({ kind: r.kind, fields: r.fields ?? {} }))
  const folioAllGroupNames = new Set(
    folioRows.filter((r) => r.kind === 'groups').map((r) => folioGroupName(r.fields ?? {}).trim()).filter(Boolean),
  )
  const folioOwnEntities = folioRows.filter((r) => isFolioOwnEntity({ kind: r.kind, fields: r.fields ?? {} }))
  const folioCounterparties = folioRows.filter((r) => isFolioCounterpartyEntity(r))
  const folioCounterpartyNames = new Set(
    folioCounterparties
      .map((r) => (folioEntityName(r.fields ?? {}) || folioEntityShortName(r.fields ?? {})).trim())
      .filter(Boolean),
  )
  const folioProducts = folioRows.filter((r) => r.kind === 'products')
  const folioProductNames = new Set(
    folioProducts
      .map((r) => (folioProductShortOrFullName(r.fields ?? {}) || folioProductName(r.fields ?? {})).trim())
      .filter(Boolean),
  )

  let needsWrite = hasDanglingBinding

  if (!needsWrite) {
    for (const row of folioGroups) {
      const fields = (row.fields ?? {}) as Record<string, unknown>
      const active = isFolioRecordActive({ availability: row.availability, fields })
      const name = folioGroupName(fields) || row.code?.trim() || row.id
      const binding = bindingByTableAndFolio.get(`customer_groups:${row.id}`)
      if (!binding) {
        if (active || groupsRes.rows.some((g) => g.id === row.id || g.name.trim() === name.trim())) {
          needsWrite = true
          break
        }
        continue
      }
      const local = groupById.get(binding.source_id)!
      const verChanged = recordedVersion(binding, row.id) !== row.version
      if (local.name !== name || (!active && local.status !== 'inactive') || (active && verChanged && local.status !== 'active') || verChanged) {
        needsWrite = true
        break
      }
    }
  }

  if (!needsWrite) {
    for (const row of folioOwnEntities) {
      const fields = (row.fields ?? {}) as Record<string, unknown>
      const active = isFolioRecordActive({ availability: row.availability, fields })
      const name = folioEntityName(fields) || folioEntityShortName(fields) || row.code?.trim() || row.id
      const shortName = folioText(fields['简称']) || null
      const taxId = folioText(fields['税号']) || null
      const binding = bindingByTableAndFolio.get(`own_entities:${row.id}`)
      if (!binding) {
        if (active || ownRes.rows.some((o) => o.id === row.id || o.name.trim() === name.trim())) {
          needsWrite = true
          break
        }
        continue
      }
      const local = ownById.get(binding.source_id)!
      const verChanged = recordedVersion(binding, row.id) !== row.version
      if (
        local.name !== name ||
        (local.short_name ?? null) !== shortName ||
        (taxId !== null && (local.tax_id ?? null) !== taxId) ||
        (!active && local.status !== 'inactive') ||
        (active && verChanged && local.status !== 'active') ||
        verChanged
      ) {
        needsWrite = true
        break
      }
    }
  }

  if (!needsWrite) {
    for (const row of folioCounterparties) {
      const fields = (row.fields ?? {}) as Record<string, unknown>
      const active = isFolioRecordActive({ availability: row.availability, fields })
      const name = folioEntityName(fields) || folioEntityShortName(fields) || row.code?.trim() || row.id
      const taxId = folioText(fields['税号']) || null
      const roles = mappedPartyRoles(fields)
      const binding = bindingByTableAndFolio.get(`parties:${row.id}`)
      if (!binding) {
        if (active || partiesRes.rows.some((p) => p.id === row.id || p.name.trim() === name.trim())) {
          needsWrite = true
          break
        }
        continue
      }
      const local = partyById.get(binding.source_id)!
      const localRoles = rolesByPartyId.get(local.id) ?? new Set<string>()
      const verChanged = recordedVersion(binding, row.id) !== row.version
      const missingRole = roles.some((role) => !localRoles.has(role))
      const linkedGroupFolioId = folioLinkedGroupIds(fields)[0]
      const expectedGroupId = roles.includes('customer') && linkedGroupFolioId
        ? (bindingByTableAndFolio.get(`customer_groups:${linkedGroupFolioId}`)?.source_id ?? null)
        : null
      const groupNeedsFill = Boolean(expectedGroupId && !local.customer_group_id)
      if (
        local.name !== name ||
        (taxId !== null && (local.tax_id ?? null) !== taxId) ||
        missingRole ||
        groupNeedsFill ||
        (!active && local.status !== 'inactive') ||
        (active && verChanged && local.status !== 'active') ||
        verChanged
      ) {
        needsWrite = true
        break
      }
    }
  }

  if (!needsWrite) {
    for (const row of folioProducts) {
      const fields = (row.fields ?? {}) as Record<string, unknown>
      const active = isFolioRecordActive({ availability: row.availability, fields })
      const name = folioProductShortOrFullName(fields) || folioProductName(fields) || row.code?.trim() || row.id
      const specification = extractFolioProductSpecification(fields) || null
      const binding = bindingByTableAndFolio.get(`products:${row.id}`)
      if (!binding) {
        if (active || productsRes.rows.some((p) => p.id === row.id || p.name.trim() === name.trim())) {
          needsWrite = true
          break
        }
        continue
      }
      const local = productById.get(binding.source_id)!
      const verChanged = recordedVersion(binding, row.id) !== row.version
      if (
        local.name !== name ||
        (specification !== null && (local.specification ?? null) !== specification) ||
        (!active && local.status !== 'inactive') ||
        (active && verChanged && local.status !== 'active') ||
        verChanged
      ) {
        needsWrite = true
        break
      }
    }
  }

  // Check if any unbound duplicate products or ghost parties might be cleanable
  if (!needsWrite) {
    const hasUnboundDupProduct = productsRes.rows.some(
      (p) => !boundSourceIdsByTable.products.has(p.id) && folioProductNames.has(p.name.trim()),
    )
    const hasUnboundGhostParty = partiesRes.rows.some(
      (p) =>
        !boundSourceIdsByTable.parties.has(p.id) &&
        folioAllGroupNames.has(p.name.trim()) &&
        !folioCounterpartyNames.has(p.name.trim()),
    )
    if (hasUnboundDupProduct || hasUnboundGhostParty) {
      // Only trigger write if at least one candidate truly has 0 references
      for (const p of productsRes.rows) {
        if (!boundSourceIdsByTable.products.has(p.id) && folioProductNames.has(p.name.trim())) {
          if (!(await hasAnyProductReference(pool, p.id))) {
            needsWrite = true
            break
          }
        }
      }
      if (!needsWrite) {
        for (const p of partiesRes.rows) {
          if (
            !boundSourceIdsByTable.parties.has(p.id) &&
            folioAllGroupNames.has(p.name.trim()) &&
            !folioCounterpartyNames.has(p.name.trim())
          ) {
            if (!(await hasAnyPartyReference(pool, p.id))) {
              needsWrite = true
              break
            }
          }
        }
      }
    }
  }

  if (!needsWrite && !forceFullRepair) {
    lastSyncedMasterDigests.set(pool, new Map(folioRows.map((r) => [r.id, formatMasterRecordDigest(r)])))
    return true
  }

  const prevDigestMap = forceFullRepair ? undefined : lastSyncedMasterDigests.get(pool)
  let committedDigestMap: Map<string, string> | null = null

  await withTransaction(pool, async (client) => {
    await client.query("select pg_advisory_xact_lock(hashtextextended('richer:folio-master-data-sync', 0))")

    const txFolioRows = (await client.query<FolioMasterRow>(folioSelectSql)).rows
    const txFolioById = new Map(txFolioRows.map((r) => [r.id, r]))
    const txDigestMap = new Map(txFolioRows.map((r) => [r.id, formatMasterRecordDigest(r)]))

    // 1. Self-heal dangling bindings
    if (hasBindingsTable) {
      const txBindings = (
        await client.query<BindingRow>(
          `select id, source_table, source_id, folio_record_id, record_versions, status
           from folio_source_bindings
           where source_table in ('customer_groups', 'own_entities', 'parties', 'products')`,
        )
      ).rows
      const [cgIds, oeIds, ptIds, prIds] = await Promise.all([
        client.query<{ id: string }>('select id from customer_groups'),
        client.query<{ id: string }>('select id from own_entities'),
        client.query<{ id: string }>('select id from parties'),
        client.query<{ id: string }>('select id from products'),
      ])
      const existingByTable: Record<BindingRow['source_table'], Set<string>> = {
        customer_groups: new Set(cgIds.rows.map((r) => r.id)),
        own_entities: new Set(oeIds.rows.map((r) => r.id)),
        parties: new Set(ptIds.rows.map((r) => r.id)),
        products: new Set(prIds.rows.map((r) => r.id)),
      }
      for (const b of txBindings) {
        if (!existingByTable[b.source_table].has(b.source_id) || !txFolioById.has(b.folio_record_id)) {
          await client.query('delete from folio_source_bindings where id = $1', [b.id])
        }
      }
    }

    const loadBindings = async (sourceTable: BindingRow['source_table']) => {
      if (!hasBindingsTable) return new Map<string, BindingRow>()
      const rows = (
        await client.query<BindingRow>(
          `select id, source_table, source_id, folio_record_id, record_versions, status
           from folio_source_bindings
           where source_table = $1`,
          [sourceTable],
        )
      ).rows
      return new Map(rows.map((r) => [r.folio_record_id, r]))
    }

    // 2. Sync customer_groups
    const groupBindings = await loadBindings('customer_groups')
    const localGroups = (
      await client.query<{ id: string; name: string; status: 'active' | 'inactive' }>(
        'select id, name, status from customer_groups',
      )
    ).rows
    const groupByFolioId = new Map<string, string>()

    for (const row of txFolioRows.filter((r) => isFolioCustomerGroup({ kind: r.kind, fields: r.fields ?? {} }))) {
      const fields = (row.fields ?? {}) as Record<string, unknown>
      const name = folioGroupName(fields) || row.code?.trim() || row.id
      const active = isFolioRecordActive({ availability: row.availability, fields })
      const binding = groupBindings.get(row.id)
      let local = binding
        ? localGroups.find((g) => g.id === binding.source_id)
        : localGroups.find((g) => g.id === row.id || g.name.trim() === name.trim())

      if (!local) {
        if (!active) continue
        const status: 'active' | 'inactive' = 'active'
        await client.query(
          `insert into customer_groups(id, name, status) values($1, $2, $3) on conflict do nothing`,
          [row.id, name, status],
        )
        const inserted = (
          await client.query<{ id: string; name: string; status: 'active' | 'inactive' }>(
            'select id, name, status from customer_groups where id = $1 or name = $2 limit 1',
            [row.id, name],
          )
        ).rows[0]
        if (!inserted) continue
        local = inserted
        localGroups.push(local)
      } else {
        const verChanged = recordedVersion(binding, row.id) !== row.version
        const nameConflict = local.name !== name && localGroups.some((g) => g.id !== local!.id && g.name === name)
        const nextName = nameConflict ? local.name : name
        const nextStatus: 'active' | 'inactive' = !active
          ? 'inactive'
          : verChanged
            ? 'active'
            : local.status
        if (nextName !== local.name || nextStatus !== local.status) {
          await client.query(
            `update customer_groups set name = $2, status = $3, updated_at = now() where id = $1`,
            [local.id, nextName, nextStatus],
          )
          local.name = nextName
          local.status = nextStatus
        }
      }

      if (
        !bindingAlreadyUpToDate(binding, local.id, row.id, row.version ?? 1, forceFullRepair) ||
        (prevDigestMap !== undefined && prevDigestMap.get(row.id) !== txDigestMap.get(row.id))
      ) {
        await upsertBinding(client, 'customer_groups', local.id, row.id, row.version ?? 1, hasBindingsTable)
      }
      groupByFolioId.set(row.id, local.id)
    }

    // 3. Sync own_entities
    const ownBindings = await loadBindings('own_entities')
    const localOwn = (
      await client.query<{ id: string; name: string; short_name: string | null; tax_id: string | null; status: 'active' | 'inactive' }>(
        'select id, name, short_name, tax_id, status from own_entities',
      )
    ).rows

    for (const row of txFolioRows.filter((r) => isFolioOwnEntity({ kind: r.kind, fields: r.fields ?? {} }))) {
      const fields = (row.fields ?? {}) as Record<string, unknown>
      const name = folioEntityName(fields) || folioEntityShortName(fields) || row.code?.trim() || row.id
      const shortName = folioText(fields['简称']) || null
      const taxId = folioText(fields['税号']) || null
      const active = isFolioRecordActive({ availability: row.availability, fields })
      const binding = ownBindings.get(row.id)
      let local = binding
        ? localOwn.find((o) => o.id === binding.source_id)
        : localOwn.find((o) => o.id === row.id || o.name.trim() === name.trim())

      if (!local) {
        if (!active) continue
        const taxConflict = Boolean(taxId && localOwn.some((o) => o.tax_id === taxId))
        const safeTaxId = taxConflict ? null : taxId
        await client.query(
          `insert into own_entities(id, name, short_name, tax_id, status) values($1, $2, $3, $4, 'active') on conflict do nothing`,
          [row.id, name, shortName, safeTaxId],
        )
        const inserted = (
          await client.query<{ id: string; name: string; short_name: string | null; tax_id: string | null; status: 'active' | 'inactive' }>(
            'select id, name, short_name, tax_id, status from own_entities where id = $1 or name = $2 limit 1',
            [row.id, name],
          )
        ).rows[0]
        if (!inserted) continue
        local = inserted
        localOwn.push(local)
      } else {
        const verChanged = recordedVersion(binding, row.id) !== row.version
        const nameConflict = local.name !== name && localOwn.some((o) => o.id !== local!.id && o.name === name)
        const taxConflict = Boolean(taxId && local.tax_id !== taxId && localOwn.some((o) => o.id !== local!.id && o.tax_id === taxId))
        const nextName = nameConflict ? local.name : name
        const nextShortName = shortName
        const nextTaxId = taxId === null ? local.tax_id : (taxConflict ? local.tax_id : taxId)
        const nextStatus: 'active' | 'inactive' = !active
          ? 'inactive'
          : verChanged
            ? 'active'
            : local.status
        if (
          nextName !== local.name ||
          (local.short_name ?? null) !== nextShortName ||
          (local.tax_id ?? null) !== nextTaxId ||
          nextStatus !== local.status
        ) {
          await client.query(
            `update own_entities set name = $2, short_name = $3, tax_id = $4, status = $5, updated_at = now() where id = $1`,
            [local.id, nextName, nextShortName, nextTaxId, nextStatus],
          )
          local.name = nextName
          local.short_name = nextShortName
          local.tax_id = nextTaxId
          local.status = nextStatus
        }
      }

      if (
        !bindingAlreadyUpToDate(binding, local.id, row.id, row.version ?? 1, forceFullRepair) ||
        (prevDigestMap !== undefined && prevDigestMap.get(row.id) !== txDigestMap.get(row.id))
      ) {
        await upsertBinding(client, 'own_entities', local.id, row.id, row.version ?? 1, hasBindingsTable)
      }
    }

    // 4. Sync parties
    const partyBindings = await loadBindings('parties')
    const localParties = (
      await client.query<{ id: string; name: string; tax_id: string | null; customer_group_id: string | null; status: 'active' | 'inactive' }>(
        'select id, name, tax_id, customer_group_id, status from parties',
      )
    ).rows
    const txPartyRoles = (await client.query<{ party_id: string; role: string }>('select party_id, role from party_roles')).rows
    const txRolesByParty = new Map<string, Set<string>>()
    for (const r of txPartyRoles) {
      const set = txRolesByParty.get(r.party_id) ?? new Set<string>()
      set.add(r.role)
      txRolesByParty.set(r.party_id, set)
    }

    const boundPartyIds = new Set<string>()
    const txCounterparties = txFolioRows.filter((r) => isFolioCounterpartyEntity(r))

    for (const row of txCounterparties) {
      const fields = (row.fields ?? {}) as Record<string, unknown>
      const name = folioEntityName(fields) || folioEntityShortName(fields) || row.code?.trim() || row.id
      const taxId = folioText(fields['税号']) || null
      const roles = mappedPartyRoles(fields)
      const active = isFolioRecordActive({ availability: row.availability, fields })
      const linkedFolioGroupId = folioLinkedGroupIds(fields)[0]
      const resolvedGroupId = roles.includes('customer') && linkedFolioGroupId
        ? (groupByFolioId.get(linkedFolioGroupId) ?? null)
        : null

      const binding = partyBindings.get(row.id)
      let local = binding
        ? localParties.find((p) => p.id === binding.source_id)
        : localParties.find((p) => p.id === row.id || p.name.trim() === name.trim())

      if (!local) {
        if (!active) continue
        const taxConflict = Boolean(taxId && localParties.some((p) => p.tax_id === taxId))
        const safeTaxId = taxConflict ? null : taxId
        await client.query(
          `insert into parties(id, name, tax_id, customer_group_id, status) values($1, $2, $3, $4, 'active') on conflict do nothing`,
          [row.id, name, safeTaxId, resolvedGroupId],
        )
        const inserted = (
          await client.query<{ id: string; name: string; tax_id: string | null; customer_group_id: string | null; status: 'active' | 'inactive' }>(
            'select id, name, tax_id, customer_group_id, status from parties where id = $1 or name = $2 limit 1',
            [row.id, name],
          )
        ).rows[0]
        if (!inserted) continue
        local = inserted
        localParties.push(local)
      } else {
        const verChanged = recordedVersion(binding, row.id) !== row.version
        const nameConflict = local.name !== name && localParties.some((p) => p.id !== local!.id && p.name === name)
        const taxConflict = Boolean(taxId && local.tax_id !== taxId && localParties.some((p) => p.id !== local!.id && p.tax_id === taxId))
        const nextName = nameConflict ? local.name : name
        const nextTaxId = taxId === null ? local.tax_id : (taxConflict ? local.tax_id : taxId)
        let nextGroupId = local.customer_group_id
        if (resolvedGroupId) {
          if (!local.customer_group_id) {
            nextGroupId = resolvedGroupId
          } else if (verChanged && local.customer_group_id !== resolvedGroupId) {
            const hasSaleContract = await tableExists(client, 'legal_contracts')
              ? Boolean((await client.query("select 1 from legal_contracts where party_id=$1 and direction='sale' limit 1", [local.id])).rowCount)
              : false
            if (!hasSaleContract) nextGroupId = resolvedGroupId
          }
        }
        const nextStatus: 'active' | 'inactive' = !active
          ? 'inactive'
          : verChanged
            ? 'active'
            : local.status

        if (
          nextName !== local.name ||
          (local.tax_id ?? null) !== nextTaxId ||
          (local.customer_group_id ?? null) !== nextGroupId ||
          nextStatus !== local.status
        ) {
          await client.query(
            `update parties set name = $2, tax_id = $3, customer_group_id = $4, status = $5, updated_at = now() where id = $1`,
            [local.id, nextName, nextTaxId, nextGroupId, nextStatus],
          )
          local.name = nextName
          local.tax_id = nextTaxId
          local.customer_group_id = nextGroupId
          local.status = nextStatus
        }
      }

      const existingRoles = txRolesByParty.get(local.id) ?? new Set<string>()
      for (const role of roles) {
        if (!existingRoles.has(role)) {
          await client.query('insert into party_roles(id, party_id, role) values($1, $2, $3)', [randomUUID(), local.id, role])
          existingRoles.add(role)
        }
      }
      txRolesByParty.set(local.id, existingRoles)

      if (
        !bindingAlreadyUpToDate(binding, local.id, row.id, row.version ?? 1, forceFullRepair) ||
        (prevDigestMap !== undefined && prevDigestMap.get(row.id) !== txDigestMap.get(row.id))
      ) {
        await upsertBinding(client, 'parties', local.id, row.id, row.version ?? 1, hasBindingsTable)
      }
      boundPartyIds.add(local.id)
    }

    // Safe cleanup of 0-reference ghost parties whose name is a Folio group (not an entity)
    const txAllGroupNames = new Set(
      txFolioRows.filter((r) => r.kind === 'groups').map((r) => folioGroupName(r.fields ?? {}).trim()).filter(Boolean),
    )
    const txCounterpartyNameSet = new Set(
      txCounterparties
        .map((r) => (folioEntityName(r.fields ?? {}) || folioEntityShortName(r.fields ?? {})).trim())
        .filter(Boolean),
    )
    for (const party of localParties) {
      if (boundPartyIds.has(party.id)) continue
      const trimmed = party.name.trim()
      if (!txAllGroupNames.has(trimmed) || txCounterpartyNameSet.has(trimmed)) continue
      if (await hasAnyPartyReference(client, party.id)) continue
      await client.query('delete from party_contacts where party_id = $1', [party.id])
      await client.query('delete from party_roles where party_id = $1', [party.id])
      await client.query('delete from parties where id = $1', [party.id])
    }

    // 5. Sync products
    const productBindings = await loadBindings('products')
    const localProducts = (
      await client.query<{ id: string; code: string; name: string; specification: string | null; status: 'active' | 'inactive'; created_at: Date }>(
        'select id, code, name, specification, status, created_at from products order by created_at asc, code asc',
      )
    ).rows
    const existingCodes = new Set(localProducts.map((p) => p.code))
    const boundProductIds = new Set<string>()
    const boundProductNames = new Set<string>()

    for (const row of txFolioRows.filter((r) => r.kind === 'products')) {
      const fields = (row.fields ?? {}) as Record<string, unknown>
      const name = folioProductShortOrFullName(fields) || folioProductName(fields) || row.code?.trim() || row.id
      const specification = extractFolioProductSpecification(fields) || null
      const active = isFolioRecordActive({ availability: row.availability, fields })
      const binding = productBindings.get(row.id)

      let local = binding ? localProducts.find((p) => p.id === binding.source_id) : undefined
      if (!local) {
        const byId = localProducts.find((p) => p.id === row.id)
        if (byId) {
          local = byId
        } else {
          const sameName = localProducts.filter((p) => !boundProductIds.has(p.id) && p.name.trim() === name.trim())
          if (sameName.length === 1) {
            local = sameName[0]
          } else if (sameName.length > 1) {
            for (const candidate of sameName) {
              if (await hasAnyProductReference(client, candidate.id)) {
                local = candidate
                break
              }
            }
            local ??= sameName[0]
          }
        }
      }

      if (!local) {
        if (!active) continue
        const categoryId = await ensureDefaultCategoryId(client)
        const preferredCode = row.code?.trim()
        const code = preferredCode && !existingCodes.has(preferredCode)
          ? preferredCode
          : nextProductCode([...existingCodes].filter((c) => /^PRD-[0-9]+$/.test(c)))
        await client.query(
          `insert into products(id, code, name, category_id, specification, status)
           values($1, $2, $3, $4, $5, 'active')
           on conflict do nothing`,
          [row.id, code, name, categoryId, specification],
        )
        const inserted = (
          await client.query<{ id: string; code: string; name: string; specification: string | null; status: 'active' | 'inactive'; created_at: Date }>(
            'select id, code, name, specification, status, created_at from products where id = $1 or code = $2 limit 1',
            [row.id, code],
          )
        ).rows[0]
        if (!inserted) continue
        local = inserted
        localProducts.push(local)
        existingCodes.add(local.code)
      } else {
        const verChanged = recordedVersion(binding, row.id) !== row.version
        const nextSpec = specification === null ? local.specification : specification
        const nextStatus: 'active' | 'inactive' = !active
          ? 'inactive'
          : verChanged
            ? 'active'
            : local.status
        if (local.name !== name || (local.specification ?? null) !== nextSpec || local.status !== nextStatus) {
          await client.query(
            `update products set name = $2, specification = $3, status = $4, updated_at = now() where id = $1`,
            [local.id, name, nextSpec, nextStatus],
          )
          local.name = name
          local.specification = nextSpec
          local.status = nextStatus
        }
      }

      if (
        !bindingAlreadyUpToDate(binding, local.id, row.id, row.version ?? 1, forceFullRepair) ||
        (prevDigestMap !== undefined && prevDigestMap.get(row.id) !== txDigestMap.get(row.id))
      ) {
        await upsertBinding(client, 'products', local.id, row.id, row.version ?? 1, hasBindingsTable)
      }
      boundProductIds.add(local.id)
      boundProductNames.add(local.name.trim())
    }

    // Safe cleanup of 0-reference duplicate products with identical trimmed name to a bound product
    for (const product of localProducts) {
      if (boundProductIds.has(product.id)) continue
      if (!boundProductNames.has(product.name.trim())) continue
      if (await hasAnyProductReference(client, product.id)) continue
      if (hasBindingsTable) {
        const stillBound = await client.query(
          "select 1 from folio_source_bindings where source_table = 'products' and source_id = $1 limit 1",
          [product.id],
        )
        if (stillBound.rowCount) continue
      }
      await client.query('delete from products where id = $1', [product.id])
    }
    committedDigestMap = txDigestMap
  })

  if (committedDigestMap) {
    lastSyncedMasterDigests.set(pool, committedDigestMap)
  }
  return true
}
