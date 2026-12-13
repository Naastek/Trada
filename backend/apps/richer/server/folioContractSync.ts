import { randomUUID } from 'node:crypto'
import type { Pool, PoolClient, QueryResultRow } from 'pg'
import {
  folioTradeTermToPriceBasis,
  type FolioCommercialTermsScope,
  type FolioContractKind,
  type FolioDocumentNature,
  type FolioPriceBasis,
  type FolioPricingMode,
  type FolioTaxBasis,
  type FolioTradeTerm,
} from '@trada/core-db/folio-master'
import { resolveLocalSourceId, safeCoreTableColumns, safeCoreTableExists, toDateOnly } from '@trada/core-db/folio-read'
import type { Currency, LegalContract } from './domain.js'
import { ensureLocalProduct, mappedPartyRoles } from './folioMasterDataSync.js'
import { withTransaction } from './postgresRepositoryHelpers.js'

type FolioSyncCandidateRow = QueryResultRow & {
  fc_id: string
  fc_code: string
  fc_title: string
  fc_contract_kind: FolioContractKind
  fc_document_nature: FolioDocumentNature
  fc_parent_contract_id?: string | null
  fc_addendum_mode?: 'incremental' | 'override' | null
  fc_effective_boundary_date?: string | Date | null
  fc_settlement_cycle?: string | null
  fc_reconciliation_day?: number | string | null
  fc_reconciliation_day_secondary?: number | string | null
  fc_payment_anchor?: string | null
  fc_signed_date: string | Date | null
  fc_effective_date: string | Date | null
  fc_expiry_date: string | Date | null
  fc_currency: Currency | null
  fc_total_amount: string | number | null
  fc_commercial_terms_scope: FolioCommercialTermsScope | null
  fc_tax_basis: FolioTaxBasis | null
  fc_trade_term: FolioTradeTerm | null
  fc_price_basis: FolioPriceBasis | null
  fc_payment_days: number | string | null
  fc_status: 'active' | 'archived'
  fc_created_at: Date | string
  fc_updated_at: Date | string
  lc_id: string | null
  lc_direction: LegalContract['direction'] | null
  lc_folio_contract_kind: FolioContractKind | null
  lc_contract_structure: LegalContract['contractStructure'] | null
  lc_document_nature: FolioDocumentNature | null
  lc_title: string | null
  lc_contract_number: string | null
  lc_folio_code: string | null
  lc_own_entity_id: string | null
  lc_party_id: string | null
  lc_signed_date: string | Date | null
  lc_effective_date: string | Date | null
  lc_expiry_date: string | Date | null
  lc_currency: Currency | null
  lc_total_amount: string | null
  lc_tax_basis: FolioTaxBasis | null
  lc_trade_term: FolioTradeTerm | null
  lc_price_basis: FolioPriceBasis | null
  lc_payment_days: number | null
  lc_status: LegalContract['status'] | null
  lc_current_revision: number | null
  lc_updated_at: Date | string | null
  lc_missing_lines_backfill?: boolean
}

type FolioProductCommercialRow = QueryResultRow & {
  contract_id?: string
  id?: string | null
  product_id: string
  tier_index?: number | string | null
  tier_label?: string | null
  ratio_percent?: string | number | null
  agreed_quantity?: string | number | null
  agreed_unit?: string | null
  unit_weight_kg?: string | number | null
  pricing_mode?: string | null
  unit_price?: string | number | null
  line_total_amount?: string | number | null
  tax_rate?: string | number | null
  tax_basis?: string | null
  trade_term?: string | null
  price_basis?: string | null
  payment_days?: number | string | null
  sort_order?: number | null
}

function toMs(value: Date | string | null | undefined): number {
  if (!value) return 0
  if (value instanceof Date) return value.getTime()
  const parsed = Date.parse(value)
  return Number.isNaN(parsed) ? 0 : parsed
}

function directionFromFolioKind(kind: FolioContractKind): LegalContract['direction'] {
  if (kind === 'purchase') return 'purchase'
  if (kind === 'sale') return 'sale'
  return 'other'
}

function formatDecimal(value: string | number | null | undefined, digits: number): string | null {
  if (value === null || value === undefined || value === '') return null
  const num = typeof value === 'number' ? value : Number(value)
  if (!Number.isFinite(num)) return null
  return num.toFixed(digits)
}

function normalizeInt(value: string | number | null | undefined): number | null {
  if (value === null || value === undefined || value === '') return null
  const num = typeof value === 'number' ? value : Number(value)
  return Number.isInteger(num) ? num : null
}

function normalizeTaxBasis(value: string | null | undefined): FolioTaxBasis | null {
  return value === 'tax_inclusive' || value === 'tax_exclusive' ? value : null
}

function normalizePriceBasis(value: string | null | undefined): FolioPriceBasis | null {
  return value === 'delivered' || value === 'ex_works' ? value : null
}

function needsSync(row: FolioSyncCandidateRow, hasFolioKindCol: boolean): boolean {
  if (!row.lc_id) return true
  if (row.lc_missing_lines_backfill) return true
  if (toMs(row.fc_updated_at) > toMs(row.lc_updated_at)) return true
  if ((row.lc_folio_code ?? null) !== row.fc_code) return true
  if ((row.lc_title ?? null) !== row.fc_title) return true
  if (hasFolioKindCol && (row.lc_folio_contract_kind ?? null) !== row.fc_contract_kind) return true
  if (row.fc_status === 'archived' && row.lc_status !== 'archived' && row.lc_status !== 'terminated') return true
  return false
}

function inPlaceholders(count: number, startIndex = 1): string {
  return Array.from({ length: count }, (_, idx) => `$${startIndex + idx}`).join(', ')
}

export type SyncFolioContractsOptions = {
  targetFolioContractIds?: readonly string[]
}

async function expandTargetFolioContractFamily(
  client: Pick<Pool, 'query'> | Pick<PoolClient, 'query'>,
  targetIds: readonly string[],
): Promise<string[]> {
  const family = new Set(targetIds.map((id) => id.trim()).filter(Boolean))
  if (!family.size) return []

  const fcCols = await safeCoreTableColumns(client, 'folio', 'contracts')
  if (!fcCols.has('parent_contract_id')) return [...family]

  let frontier = [...family]
  for (let depth = 0; depth < 3 && frontier.length > 0; depth++) {
    const ph = inPlaceholders(frontier.length)
    const res = await client.query<{ id: string; parent_contract_id: string | null }>(
      `select id, parent_contract_id
       from folio.contracts
       where id in (${ph}) or parent_contract_id in (${ph})`,
      frontier,
    )
    const nextFrontier: string[] = []
    for (const row of res.rows) {
      if (row.id && !family.has(row.id)) {
        family.add(row.id)
        nextFrontier.push(row.id)
      }
      if (row.parent_contract_id && !family.has(row.parent_contract_id)) {
        family.add(row.parent_contract_id)
        nextFrontier.push(row.parent_contract_id)
      }
    }
    frontier = nextFrontier
  }
  return [...family]
}

async function querySyncCandidates(
  client: Pick<Pool, 'query'> | Pick<PoolClient, 'query'>,
  flags: {
    hasFolioKindCol: boolean
    hasFolioCommercialCols: boolean
    hasLcTradeTermCol: boolean
    hasFolioHierarchyCols?: boolean
    hasFolioParentCol?: boolean
  },
  targetFolioContractIds?: readonly string[],
): Promise<FolioSyncCandidateRow[]> {
  const kindColExpr = flags.hasFolioKindCol ? 'lc.folio_contract_kind' : 'null::text'
  const parentExpr = flags.hasFolioParentCol !== false ? 'fc.parent_contract_id' : 'null::text'
  const fcHierarchyExpr = flags.hasFolioHierarchyCols
    ? `${parentExpr} as fc_parent_contract_id,
       fc.addendum_mode as fc_addendum_mode,
       fc.effective_boundary_date as fc_effective_boundary_date,
       fc.settlement_cycle as fc_settlement_cycle,
       fc.reconciliation_day as fc_reconciliation_day,
       fc.reconciliation_day_secondary as fc_reconciliation_day_secondary,
       fc.payment_anchor as fc_payment_anchor`
    : `${parentExpr} as fc_parent_contract_id,
       null::text as fc_addendum_mode,
       null::date as fc_effective_boundary_date,
       null::text as fc_settlement_cycle,
       null::smallint as fc_reconciliation_day,
       null::smallint as fc_reconciliation_day_secondary,
       null::text as fc_payment_anchor`
  const fcCommercialExpr = flags.hasFolioCommercialCols
    ? `fc.commercial_terms_scope as fc_commercial_terms_scope,
       fc.tax_basis as fc_tax_basis,
       fc.trade_term as fc_trade_term,
       fc.price_basis as fc_price_basis,
       fc.payment_days as fc_payment_days`
    : `null::text as fc_commercial_terms_scope,
       null::text as fc_tax_basis,
       null::text as fc_trade_term,
       null::text as fc_price_basis,
       null::integer as fc_payment_days`
  const lcTradeTermExpr = flags.hasLcTradeTermCol ? 'lc.trade_term' : 'null::text'
  const filterIds = targetFolioContractIds?.filter(Boolean) ?? []
  const hasFilter = filterIds.length > 0
  const whereClause = hasFilter
    ? `where fc.status <> 'deleted' and fc.id in (${inPlaceholders(filterIds.length)})`
    : `where fc.status <> 'deleted'`

  const res = await client.query<FolioSyncCandidateRow>(
    `select
      fc.id as fc_id,
      fc.code as fc_code,
      fc.title as fc_title,
      fc.contract_kind as fc_contract_kind,
      fc.document_nature as fc_document_nature,
      ${fcHierarchyExpr},
      fc.signed_date as fc_signed_date,
      fc.effective_date as fc_effective_date,
      fc.expiry_date as fc_expiry_date,
      fc.currency as fc_currency,
      fc.total_amount as fc_total_amount,
      ${fcCommercialExpr},
      fc.status as fc_status,
      fc.created_at as fc_created_at,
      fc.updated_at as fc_updated_at,
      lc.id as lc_id,
      lc.direction as lc_direction,
      ${kindColExpr} as lc_folio_contract_kind,
      lc.contract_structure as lc_contract_structure,
      lc.document_nature as lc_document_nature,
      lc.title as lc_title,
      lc.contract_number as lc_contract_number,
      lc.folio_code as lc_folio_code,
      lc.own_entity_id as lc_own_entity_id,
      lc.party_id as lc_party_id,
      lc.signed_date as lc_signed_date,
      lc.effective_date as lc_effective_date,
      lc.expiry_date as lc_expiry_date,
      lc.currency as lc_currency,
      lc.total_amount as lc_total_amount,
      lc.tax_basis as lc_tax_basis,
      ${lcTradeTermExpr} as lc_trade_term,
      lc.price_basis as lc_price_basis,
      lc.payment_days as lc_payment_days,
      lc.status as lc_status,
      lc.current_revision as lc_current_revision,
      lc.updated_at as lc_updated_at
    from folio.contracts fc
    left join legal_contracts lc on lc.folio_contract_id = fc.id
    ${whereClause}
    order by fc.created_at asc, fc.code asc`,
    hasFilter ? filterIds : undefined,
  )
  return res.rows
}

async function ensureLocalEntity(
  client: PoolClient,
  table: 'own_entities' | 'parties',
  folioEntityId: string,
): Promise<string | null> {
  const resolved = await resolveLocalSourceId(client, table, folioEntityId)
  if (resolved) return resolved

  const folioRow = (
    await client.query<{
      id: string
      code: string | null
      fields: Record<string, unknown> | null
      version: number | null
      availability: string | null
    }>(`select id, code, fields, version, availability from folio.records where id = $1 and kind = 'entities' limit 1`, [folioEntityId])
  ).rows[0]
  if (!folioRow) return null

  const fields = (folioRow.fields ?? {}) as Record<string, unknown>
  const name =
    (typeof fields['全名'] === 'string' && fields['全名'].trim()) ||
    (typeof fields['简称'] === 'string' && fields['简称'].trim()) ||
    folioRow.code?.trim() ||
    folioRow.id
  const shortName = typeof fields['简称'] === 'string' && fields['简称'].trim() ? fields['简称'].trim() : null
  const taxId = typeof fields['税号'] === 'string' && fields['税号'].trim() ? fields['税号'].trim() : null
  const status = fields['资料状态'] === '归档' || folioRow.availability === 'archived' ? 'inactive' : 'active'

  let localId: string
  if (table === 'own_entities') {
    const byName = (await client.query<{ id: string }>('select id from own_entities where name = $1 limit 1', [name])).rows[0]
    localId = byName?.id ?? folioRow.id
    if (!byName) {
      await client.query(
        `insert into own_entities(id, name, short_name, tax_id, status)
         values($1, $2, $3, $4, $5)
         on conflict(id) do nothing`,
        [localId, name, shortName, taxId, status],
      )
    }
  } else {
    const mappedRoles = mappedPartyRoles(fields)
    const folioGroupIds = Array.isArray(fields['所属集团']) ? fields['所属集团'].map(String).filter(Boolean) : []
    const localGroupId = folioGroupIds[0] ? await resolveLocalSourceId(client, 'customer_groups', folioGroupIds[0]) : null

    const byName = (await client.query<{ id: string }>('select id from parties where name = $1 limit 1', [name])).rows[0]
    localId = byName?.id ?? folioRow.id
    if (!byName) {
      await client.query(
        `insert into parties(id, name, tax_id, customer_group_id, status)
         values($1, $2, $3, $4, $5)
         on conflict(id) do nothing`,
        [localId, name, taxId, mappedRoles.includes('customer') ? localGroupId : null, status],
      )
    }
    for (const role of mappedRoles) {
      const hasRole = (await client.query('select 1 from party_roles where party_id = $1 and role = $2 limit 1', [localId, role])).rowCount
      if (!hasRole) {
        await client.query('insert into party_roles(id, party_id, role) values($1, $2, $3)', [randomUUID(), localId, role])
      }
    }
  }

  const hasBindings = await safeCoreTableExists(client, 'public', 'folio_source_bindings')
  if (hasBindings) {
    const existingBinding = (
      await client.query<{ id: string }>(
        'select id from folio_source_bindings where source_table = $1 and (folio_record_id = $2 or source_id = $3) limit 1',
        [table, folioRow.id, localId],
      )
    ).rows[0]
    if (!existingBinding) {
      await client.query(
        `insert into folio_source_bindings(id, source_table, source_id, folio_record_id, field_bindings, record_versions, status)
         values($1, $2, $3, $4, '{}'::jsonb, $5::jsonb, 'active')`,
        [randomUUID(), table, localId, folioRow.id, JSON.stringify({ [folioRow.id]: folioRow.version ?? 1 })],
      )
    }
  }
  return localId
}

async function syncContractFiles(
  client: PoolClient,
  contractId: string,
  revisionId: string | null,
  folioContractId: string,
  ownerAuthUserId: string,
) {
  const folioFiles = (
    await client.query<{
      file_name: string
      mime_type: string
      byte_size: number
      sha256: string
      storage_key: string
      owner_auth_user_id: string
    }>(
      `select f.file_name, f.mime_type, f.byte_size, f.sha256, f.storage_key, f.owner_auth_user_id
       from folio.contract_files cf
       join folio.files f on f.id = cf.file_id
       where cf.contract_id = $1
       order by cf.sort_order asc, f.created_at asc`,
      [folioContractId],
    )
  ).rows
  if (!folioFiles.length) return

  const existingDocs = (
    await client.query<{ sha256: string }>(
      `select d.sha256
       from documents d
       join document_links dl on dl.document_id = d.id
       where dl.linked_type = 'legal_contract' and dl.linked_id = $1`,
      [contractId],
    )
  ).rows
  const existingSha = new Set(existingDocs.map((row) => row.sha256))
  let hasMainHead = Boolean((await client.query('select 1 from contract_document_heads where contract_id = $1 limit 1', [contractId])).rowCount)

  for (const file of folioFiles) {
    if (existingSha.has(file.sha256)) continue
    const docId = randomUUID()
    const kind = !hasMainHead ? 'main_contract' : 'supporting'
    await client.query(
      `insert into documents(id, file_name, mime_type, byte_size, sha256, storage_key, owner_auth_user_id, root_document_id, version, is_current, document_kind, change_reason, contract_revision_id)
       values($1, $2, $3, $4, $5, $6, $7, $1, 1, 1, $8, '从 Folio 同步', $9)`,
      [docId, file.file_name.slice(0, 255), file.mime_type, Number(file.byte_size), file.sha256, file.storage_key, file.owner_auth_user_id || ownerAuthUserId, kind, revisionId],
    )
    await client.query(
      `insert into document_links(id, document_id, linked_type, linked_id) values($1, $2, 'legal_contract', $3)`,
      [randomUUID(), docId, contractId],
    )
    if (!hasMainHead) {
      await client.query(
        `insert into contract_document_heads(contract_id, document_id, updated_at) values($1, $2, now())
         on conflict(contract_id) do nothing`,
        [contractId, docId],
      )
      hasMainHead = true
    }
    existingSha.add(file.sha256)
  }
}

interface NormalizedLineForSync {
  folioContractProductId: string | null
  localProductId: string
  tierIndex: number
  tierLabel: string | null
  ratioPercent: string | null
  quantity: string | null
  quantityUnit: string | null
  unitWeightKg: string | null
  pricingMode: FolioPricingMode
  unitPrice: string | null
  totalAmount: string | null
  taxRate: string | null
  taxBasis: FolioTaxBasis | null
  tradeTerm: FolioTradeTerm | null
  priceBasis: FolioPriceBasis | null
  paymentDays: number | null
  sortOrder: number
}

export const FOLIO_LINE_REMOVED_FK_RETAINED = 'folio_line_removed_fk_retained'

async function syncContractLinesFromFolio(
  client: PoolClient,
  contractId: string,
  lines: NormalizedLineForSync[],
  options: { isNew: boolean; hasLineCommercialCols: boolean; hasLineTierCols?: boolean; hasFolioProductIdCol?: boolean },
) {
  if (!lines.length && options.isNew) return

  if (!options.isNew) {
    // Protect Richer's multi-period quote_update history: never overwrite lines that carry valid_from/valid_to.
    const existingLines = (
      await client.query<{
        id: string
        product_id: string
        folio_contract_product_id?: string | null
        tier_index?: number | null
        valid_from: string | null
        valid_to: string | null
        change_reason: string | null
      }>(
        options.hasLineTierCols
          ? 'select id, product_id, folio_contract_product_id, tier_index, valid_from, valid_to, change_reason from contract_lines where contract_id = $1 order by sort_order asc, id asc'
          : 'select id, product_id, valid_from, valid_to, change_reason from contract_lines where contract_id = $1 order by sort_order asc, id asc',
        [contractId],
      )
    ).rows

    // Ignore historical lines already archived strictly to satisfy historical execution FKs
    const activeExistingLines = existingLines.filter(
      (row) => row.change_reason !== FOLIO_LINE_REMOVED_FK_RETAINED,
    )

    let hasStageHistory = false
    for (const row of activeExistingLines) {
      if (row.valid_from || row.valid_to) {
        hasStageHistory = true
        break
      }
    }
    if (hasStageHistory) return

    const existingByFolioId = new Map<string, (typeof activeExistingLines)[number]>()
    const existingByKey = new Map<string, (typeof activeExistingLines)[number]>()
    for (const row of activeExistingLines) {
      if (row.folio_contract_product_id) existingByFolioId.set(row.folio_contract_product_id, row)
      existingByKey.set(`${row.product_id}::${row.tier_index ?? 0}`, row)
    }

    const keptIds = new Set<string>()
    for (const line of lines) {
      const existing =
        (line.folioContractProductId ? existingByFolioId.get(line.folioContractProductId) : undefined) ??
        existingByKey.get(`${line.localProductId}::${line.tierIndex}`)
      if (existing) {
        keptIds.add(existing.id)
        if (options.hasLineCommercialCols && options.hasLineTierCols) {
          await client.query(
            `update contract_lines
             set folio_contract_product_id = $2, tier_index = $3, tier_label = $4, ratio_percent = $5,
                 quantity = $6, quantity_unit = $7, unit_weight_kg = $8, pricing_mode = $9,
                 unit_price = $10, total_amount = $11, tax_rate = $12, tax_basis = $13,
                 trade_term = $14, price_basis = $15, payment_days = $16, sort_order = $17, updated_at = now()
             where id = $1`,
            [
              existing.id,
              line.folioContractProductId,
              line.tierIndex,
              line.tierLabel,
              line.ratioPercent,
              line.quantity,
              line.quantityUnit,
              line.unitWeightKg,
              line.pricingMode,
              line.unitPrice,
              line.totalAmount,
              line.taxRate,
              line.taxBasis,
              line.tradeTerm,
              line.priceBasis,
              line.paymentDays,
              line.sortOrder,
            ],
          )
        } else if (options.hasLineCommercialCols) {
          await client.query(
            `update contract_lines
             set quantity = $2, quantity_unit = $3, unit_weight_kg = $4, pricing_mode = $5,
                 unit_price = $6, total_amount = $7, tax_rate = $8, tax_basis = $9,
                 trade_term = $10, price_basis = $11, payment_days = $12, sort_order = $13, updated_at = now()
             where id = $1`,
            [
              existing.id,
              line.quantity,
              line.quantityUnit,
              line.unitWeightKg,
              line.pricingMode,
              line.unitPrice,
              line.totalAmount,
              line.taxRate,
              line.taxBasis,
              line.tradeTerm,
              line.priceBasis,
              line.paymentDays,
              line.sortOrder,
            ],
          )
        } else {
          await client.query(
            `update contract_lines
             set quantity = $2, quantity_unit = $3, unit_weight_kg = $4, pricing_mode = $5,
                 unit_price = $6, total_amount = $7, tax_rate = $8, sort_order = $9, updated_at = now()
             where id = $1`,
            [
              existing.id,
              line.quantity,
              line.quantityUnit,
              line.unitWeightKg,
              line.pricingMode,
              line.unitPrice,
              line.totalAmount,
              line.taxRate,
              line.sortOrder,
            ],
          )
        }
      } else {
        await insertSyncedContractLine(client, contractId, line, options.hasLineCommercialCols, Boolean(options.hasLineTierCols))
      }
    }
    const unkeptIds = activeExistingLines
      .filter((existing) => !keptIds.has(existing.id))
      .map((existing) => existing.id)
    if (unkeptIds.length > 0) {
      const referencedLineIds = new Set<string>()
      const execCols = await safeCoreTableColumns(client, 'public', 'executions')
      const hasPurchaseLineFk = execCols.has('purchase_contract_line_id')
      const hasSaleLineFk = execCols.has('sale_contract_line_id')
      if (hasPurchaseLineFk || hasSaleLineFk) {
        const unkeptPh = inPlaceholders(unkeptIds.length)
        const whereParts: string[] = []
        if (hasPurchaseLineFk) whereParts.push(`purchase_contract_line_id in (${unkeptPh})`)
        if (hasSaleLineFk) whereParts.push(`sale_contract_line_id in (${unkeptPh})`)
        const refRes = await client.query<{ p_id?: string | null; s_id?: string | null }>(
          `select ${hasPurchaseLineFk ? 'purchase_contract_line_id as p_id' : 'null::text as p_id'},
                  ${hasSaleLineFk ? 'sale_contract_line_id as s_id' : 'null::text as s_id'}
           from executions
           where ${whereParts.join(' or ')}`,
          unkeptIds,
        )
        for (const r of refRes.rows) {
          if (r.p_id) referencedLineIds.add(String(r.p_id))
          if (r.s_id) referencedLineIds.add(String(r.s_id))
        }
      }
      const retainedIds = unkeptIds.filter((id) => referencedLineIds.has(id))
      const deletableIds = unkeptIds.filter((id) => !referencedLineIds.has(id))
      if (deletableIds.length > 0) {
        for (const id of deletableIds) {
          const sp = `sp_del_cl_${id.replace(/[^a-zA-Z0-9_]/g, '').slice(0, 24)}`
          const hasSavepoint = await client
            .query(`savepoint ${sp}`)
            .then(() => true)
            .catch(() => false)
          try {
            await client.query('delete from contract_lines where id = $1', [id])
            if (hasSavepoint) {
              await client.query(`release savepoint ${sp}`).catch(() => {})
            }
          } catch (error) {
            if ((error as { code?: string })?.code === '23503') {
              if (hasSavepoint) {
                await client.query(`rollback to savepoint ${sp}`).catch(() => {})
              }
              retainedIds.push(id)
            } else {
              throw error
            }
          }
        }
      }
      if (retainedIds.length > 0) {
        const setFolioIdNull = options.hasFolioProductIdCol ? ', folio_contract_product_id = null' : ''
        await client.query(
          `update contract_lines
           set change_reason = $1${setFolioIdNull}, updated_at = now()
           where id in (${inPlaceholders(retainedIds.length, 2)})`,
          [FOLIO_LINE_REMOVED_FK_RETAINED, ...retainedIds],
        )
      }
    }
    return
  }

  for (const line of lines) {
    await insertSyncedContractLine(client, contractId, line, options.hasLineCommercialCols, Boolean(options.hasLineTierCols))
  }
}

async function insertSyncedContractLine(
  client: PoolClient,
  contractId: string,
  line: NormalizedLineForSync,
  hasLineCommercialCols: boolean,
  hasLineTierCols = false,
) {
  if (hasLineCommercialCols && hasLineTierCols) {
    await client.query(
      `insert into contract_lines(
        id, contract_id, product_id, folio_contract_product_id, tier_index, tier_label, ratio_percent,
        quantity, quantity_unit, unit_weight_kg, pricing_mode,
        unit_price, total_amount, tax_rate, tax_basis, trade_term, price_basis, payment_days,
        valid_from, valid_to, source_file_id, change_reason, sort_order
      ) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,null,null,null,'从 Folio 同步',$19)`,
      [
        randomUUID(),
        contractId,
        line.localProductId,
        line.folioContractProductId,
        line.tierIndex,
        line.tierLabel,
        line.ratioPercent,
        line.quantity,
        line.quantityUnit,
        line.unitWeightKg,
        line.pricingMode,
        line.unitPrice,
        line.totalAmount,
        line.taxRate,
        line.taxBasis,
        line.tradeTerm,
        line.priceBasis,
        line.paymentDays,
        line.sortOrder,
      ],
    )
  } else if (hasLineCommercialCols) {
    await client.query(
      `insert into contract_lines(
        id, contract_id, product_id, quantity, quantity_unit, unit_weight_kg, pricing_mode,
        unit_price, total_amount, tax_rate, tax_basis, trade_term, price_basis, payment_days,
        valid_from, valid_to, source_file_id, change_reason, sort_order
      ) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,null,null,null,'从 Folio 同步',$15)`,
      [
        randomUUID(),
        contractId,
        line.localProductId,
        line.quantity,
        line.quantityUnit,
        line.unitWeightKg,
        line.pricingMode,
        line.unitPrice,
        line.totalAmount,
        line.taxRate,
        line.taxBasis,
        line.tradeTerm,
        line.priceBasis,
        line.paymentDays,
        line.sortOrder,
      ],
    )
  } else {
    await client.query(
      `insert into contract_lines(
        id, contract_id, product_id, quantity, quantity_unit, unit_weight_kg, pricing_mode,
        unit_price, total_amount, tax_rate, valid_from, valid_to, source_file_id, change_reason, sort_order
      ) values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,null,null,null,'从 Folio 同步',$11)`,
      [
        randomUUID(),
        contractId,
        line.localProductId,
        line.quantity,
        line.quantityUnit,
        line.unitWeightKg,
        line.pricingMode,
        line.unitPrice,
        line.totalAmount,
        line.taxRate,
        line.sortOrder,
      ],
    )
  }
}

/**
 * Ensures every contract in `folio.contracts` is mirrored 1:1 into Richer's
 * `public.legal_contracts` and `public.contract_lines` with commercial terms,
 * while preserving Richer-owned business grouping (`deal_id`), stage-price-adjustment
 * history (`quote_update` intervals), and confirmed settlement locks.
 */
async function annotateMissingLinesBackfill(
  client: Pick<Pool, 'query'> | Pick<PoolClient, 'query'>,
  rows: FolioSyncCandidateRow[],
  hasContractLinesTable: boolean,
): Promise<void> {
  if (!hasContractLinesTable || !rows.length) return
  const syncedRows = rows.filter((row) => Boolean(row.lc_id))
  if (!syncedRows.length) return

  const fcIds = syncedRows.map((row) => row.fc_id)
  const lcIds = syncedRows.map((row) => row.lc_id!)
  const [fpRes, clRes] = await Promise.all([
    client.query<{ contract_id: string }>(
      `select distinct contract_id from folio.contract_products where contract_id in (${inPlaceholders(fcIds.length)})`,
      fcIds,
    ),
    client.query<{ contract_id: string }>(
      `select distinct contract_id from contract_lines where contract_id in (${inPlaceholders(lcIds.length)})`,
      lcIds,
    ),
  ])
  const folioIdsWithProducts = new Set(fpRes.rows.map((r) => String(r.contract_id)))
  const lcIdsWithLines = new Set(clRes.rows.map((r) => String(r.contract_id)))
  for (const row of syncedRows) {
    if (folioIdsWithProducts.has(row.fc_id) && !lcIdsWithLines.has(row.lc_id!)) {
      row.lc_missing_lines_backfill = true
    }
  }
}

export async function syncFolioContractsToRicher(
  pool: Pool | PoolClient,
  options?: SyncFolioContractsOptions,
): Promise<boolean> {
  const [folioContractCols, lcCols, fpCols, clCols] = await Promise.all([
    safeCoreTableColumns(pool, 'folio', 'contracts'),
    safeCoreTableColumns(pool, 'public', 'legal_contracts'),
    safeCoreTableColumns(pool, 'folio', 'contract_products'),
    safeCoreTableColumns(pool, 'public', 'contract_lines'),
  ])
  if (folioContractCols.size === 0 || lcCols.size === 0 || fpCols.size === 0) return false

  const hasContractLinesTable =
    clCols.has('quantity') &&
    clCols.has('quantity_unit') &&
    clCols.has('unit_weight_kg') &&
    clCols.has('pricing_mode') &&
    clCols.has('unit_price') &&
    clCols.has('total_amount') &&
    clCols.has('tax_rate') &&
    clCols.has('valid_from') &&
    clCols.has('valid_to') &&
    clCols.has('sort_order')

  const hasFolioKindCol = lcCols.has('folio_contract_kind')
  const hasFolioCommercialCols =
    folioContractCols.has('commercial_terms_scope') &&
    folioContractCols.has('tax_basis') &&
    folioContractCols.has('trade_term') &&
    folioContractCols.has('price_basis') &&
    folioContractCols.has('payment_days')
  const hasLcTradeTermCol = lcCols.has('trade_term')
  const hasFolioParentCol = folioContractCols.has('parent_contract_id')
  const hasFolioHierarchyCols =
    folioContractCols.has('addendum_mode') &&
    folioContractCols.has('settlement_cycle') &&
    folioContractCols.has('reconciliation_day') &&
    folioContractCols.has('payment_anchor')
  const hasLcHierarchyCols =
    lcCols.has('parent_contract_id') &&
    lcCols.has('addendum_mode') &&
    lcCols.has('settlement_cycle') &&
    lcCols.has('reconciliation_day') &&
    lcCols.has('payment_anchor')

  const requestedTargets = options?.targetFolioContractIds?.filter(Boolean)
  const targetFamilyIds =
    requestedTargets && requestedTargets.length > 0
      ? await expandTargetFolioContractFamily(pool, requestedTargets)
      : undefined

  const flags = {
    hasFolioKindCol,
    hasFolioCommercialCols,
    hasLcTradeTermCol,
    hasFolioHierarchyCols,
    hasFolioParentCol,
  }
  const preflight = await querySyncCandidates(pool, flags, targetFamilyIds)
  await annotateMissingLinesBackfill(pool, preflight, hasContractLinesTable)
  const pendingCount = preflight.filter((row) => needsSync(row, hasFolioKindCol)).length
  if (pendingCount === 0) {
    if (!hasContractLinesTable && preflight.length > 0) {
      const preflightFcIds = preflight.map((row) => row.fc_id)
      const hasAnyProducts = Boolean(
        (
          await pool.query(
            `select 1 from folio.contract_products where contract_id in (${inPlaceholders(preflightFcIds.length)}) limit 1`,
            preflightFcIds,
          )
        ).rowCount,
      )
      if (hasAnyProducts) return false
    }
    return true
  }

  let skippedLineSyncDueToMissingTable = false

  await withTransaction(pool, async (client) => {
    await client.query("select pg_advisory_xact_lock(hashtextextended('richer:folio-contract-sync', 0))")
    const txTargetFamilyIds =
      requestedTargets && requestedTargets.length > 0
        ? await expandTargetFolioContractFamily(client, requestedTargets)
        : undefined
    const txAllRows = await querySyncCandidates(client, flags, txTargetFamilyIds)
    await annotateMissingLinesBackfill(client, txAllRows, hasContractLinesTable)
    const candidates = txAllRows.filter((row) => needsSync(row, hasFolioKindCol))
    if (!candidates.length) {
      if (!hasContractLinesTable && txAllRows.length > 0) {
        const allFcIds = txAllRows.map((row) => row.fc_id)
        const hasAnyProducts = Boolean(
          (
            await client.query(
              `select 1 from folio.contract_products where contract_id in (${inPlaceholders(allFcIds.length)}) limit 1`,
              allFcIds,
            )
          ).rowCount,
        )
        if (hasAnyProducts) skippedLineSyncDueToMissingTable = true
      }
      return
    }

    const [hasRecordChanges, spCols] = await Promise.all([
      safeCoreTableExists(client, 'folio', 'record_changes'),
      safeCoreTableColumns(client, 'public', 'settlement_periods'),
    ])
    const hasQuotaCols = fpCols.has('agreed_quantity') && fpCols.has('agreed_unit') && fpCols.has('unit_weight_kg')
    const hasProductCommercialCols =
      fpCols.has('pricing_mode') &&
      fpCols.has('unit_price') &&
      fpCols.has('line_total_amount') &&
      fpCols.has('tax_rate') &&
      fpCols.has('tax_basis') &&
      fpCols.has('trade_term') &&
      fpCols.has('price_basis') &&
      fpCols.has('payment_days')
    const hasSettlementTable = spCols.has('legal_contract_id') && spCols.has('status')
    const hasLineCommercialCols =
      hasContractLinesTable &&
      clCols.has('tax_basis') &&
      clCols.has('trade_term') &&
      clCols.has('price_basis') &&
      clCols.has('payment_days')
    const hasLineTierCols =
      hasContractLinesTable &&
      clCols.has('folio_contract_product_id') &&
      clCols.has('tier_index') &&
      clCols.has('tier_label') &&
      clCols.has('ratio_percent')
    const hasFolioProductIdCol = hasContractLinesTable && clCols.has('folio_contract_product_id')
    const hasFolioProductTierCols =
      fpCols.has('id') && fpCols.has('tier_index') && fpCols.has('tier_label') && fpCols.has('ratio_percent')

    // Batch-load folio.contract_parties, folio.contract_products, creator history, settlement locks, and stage-price flags (2N -> constant)
    const candidateFolioIds = candidates.map((row) => row.fc_id)
    const newCandidateFolioIds = candidates.filter((row) => !row.lc_id).map((row) => row.fc_id)
    const existingLocalContractIds = candidates
      .map((row) => row.lc_id)
      .filter((id): id is string => Boolean(id))

    const candidatePh = inPlaceholders(candidateFolioIds.length)
    const tierColsExpr = hasFolioProductTierCols ? 'id, tier_index, tier_label, ratio_percent, ' : ''
    const productBatchSql = hasProductCommercialCols
      ? `select contract_id, ${tierColsExpr}product_id, agreed_quantity, agreed_unit, unit_weight_kg, pricing_mode, unit_price, line_total_amount, tax_rate, tax_basis, trade_term, price_basis, payment_days, sort_order
         from folio.contract_products where contract_id in (${candidatePh}) order by sort_order asc, product_id asc`
      : hasQuotaCols
        ? `select contract_id, ${tierColsExpr}product_id, agreed_quantity, agreed_unit, unit_weight_kg, sort_order
           from folio.contract_products where contract_id in (${candidatePh}) order by sort_order asc, product_id asc`
        : `select contract_id, ${tierColsExpr}product_id, sort_order
           from folio.contract_products where contract_id in (${candidatePh}) order by sort_order asc, product_id asc`

    const [partiesBatchRes, productsBatchRes, creatorsBatchRes, confirmedSettlementsRes, stageHistoryRes] =
      await Promise.all([
        client.query<{ contract_id: string; entity_id: string; party_side: 'own' | 'counterparty' }>(
          `select contract_id, entity_id, party_side from folio.contract_parties where contract_id in (${candidatePh}) order by sort_order asc`,
          candidateFolioIds,
        ),
        client.query<FolioProductCommercialRow>(productBatchSql, candidateFolioIds),
        hasRecordChanges && newCandidateFolioIds.length > 0
          ? client.query<{ record_id: string; actor_auth_user_id: string | null }>(
              `select record_id, actor_auth_user_id
               from folio.record_changes
               where kind = 'contracts' and record_id in (${inPlaceholders(newCandidateFolioIds.length)}) and action = 'created'
               order by detected_at asc`,
              newCandidateFolioIds,
            )
          : Promise.resolve({ rows: [] as Array<{ record_id: string; actor_auth_user_id: string | null }> }),
        hasSettlementTable && existingLocalContractIds.length > 0
          ? client.query<{ legal_contract_id: string }>(
              `select distinct legal_contract_id
               from settlement_periods
               where legal_contract_id in (${inPlaceholders(existingLocalContractIds.length)}) and status = 'confirmed'`,
              existingLocalContractIds,
            )
          : Promise.resolve({ rows: [] as Array<{ legal_contract_id: string }> }),
        hasContractLinesTable && existingLocalContractIds.length > 0
          ? client.query<{ contract_id: string }>(
              `select distinct contract_id
               from contract_lines
               where contract_id in (${inPlaceholders(existingLocalContractIds.length)})
                 and coalesce(change_reason, '') <> '${FOLIO_LINE_REMOVED_FK_RETAINED}'
                 and (valid_from is not null or valid_to is not null)`,
              existingLocalContractIds,
            )
          : Promise.resolve({ rows: [] as Array<{ contract_id: string }> }),
      ])

    const folioPartiesByContractId = new Map<string, Array<{ entity_id: string; party_side: 'own' | 'counterparty' }>>()
    for (const p of partiesBatchRes.rows) {
      const list = folioPartiesByContractId.get(p.contract_id) ?? []
      list.push({ entity_id: p.entity_id, party_side: p.party_side })
      folioPartiesByContractId.set(p.contract_id, list)
    }

    const folioProductsByContractId = new Map<string, FolioProductCommercialRow[]>()
    for (const fp of productsBatchRes.rows) {
      const cid = fp.contract_id ? String(fp.contract_id) : ''
      if (!cid) continue
      const list = folioProductsByContractId.get(cid) ?? []
      list.push(fp)
      folioProductsByContractId.set(cid, list)
    }

    const creatorByFolioId = new Map<string, string>()
    for (const c of creatorsBatchRes.rows) {
      if (!creatorByFolioId.has(c.record_id) && c.actor_auth_user_id?.trim()) {
        creatorByFolioId.set(c.record_id, c.actor_auth_user_id.trim())
      }
    }

    const confirmedSettlementContractIds = new Set(confirmedSettlementsRes.rows.map((r) => r.legal_contract_id))
    const stagePriceHistoryContractIds = new Set(stageHistoryRes.rows.map((r) => r.contract_id))

    for (const row of candidates) {
      const folioParties = folioPartiesByContractId.get(row.fc_id) ?? []
      const firstOwnFolioId = folioParties.find((p) => p.party_side === 'own')?.entity_id ?? null
      const firstCounterpartyFolioId = folioParties.find((p) => p.party_side === 'counterparty')?.entity_id ?? null

      const resolvedOwnEntityId = firstOwnFolioId ? await ensureLocalEntity(client, 'own_entities', firstOwnFolioId) : null
      const resolvedPartyId = firstCounterpartyFolioId ? await ensureLocalEntity(client, 'parties', firstCounterpartyFolioId) : null

      const folioProducts = folioProductsByContractId.get(row.fc_id) ?? []

      const resolvedProductIds: string[] = []
      const syncedLines: NormalizedLineForSync[] = []
      const headerTaxBasis = normalizeTaxBasis(row.fc_tax_basis)
      const headerTradeTerm = row.fc_trade_term ?? null
      const headerPriceBasis = normalizePriceBasis(row.fc_price_basis) ?? folioTradeTermToPriceBasis(headerTradeTerm)
      const headerPaymentDays = normalizeInt(row.fc_payment_days)
      const isPerProduct = row.fc_commercial_terms_scope === 'per_product'

      for (const [idx, fp] of folioProducts.entries()) {
        const localProdId = await ensureLocalProduct(client, fp.product_id)
        if (!localProdId) continue
        if (!resolvedProductIds.includes(localProdId)) resolvedProductIds.push(localProdId)

        const pricingMode: FolioPricingMode = fp.pricing_mode === 'total_amount' ? 'total_amount' : 'unit_price'
        const lineTradeTerm = isPerProduct ? ((fp.trade_term as FolioTradeTerm | null) ?? null) : headerTradeTerm
        const lineTaxBasis = isPerProduct ? (normalizeTaxBasis(fp.tax_basis) ?? headerTaxBasis) : headerTaxBasis
        const linePriceBasis = isPerProduct
          ? (normalizePriceBasis(fp.price_basis) ?? folioTradeTermToPriceBasis(lineTradeTerm) ?? headerPriceBasis)
          : headerPriceBasis
        const linePaymentDays = isPerProduct ? normalizeInt(fp.payment_days) : headerPaymentDays

        syncedLines.push({
          folioContractProductId: fp.id ? String(fp.id) : null,
          localProductId: localProdId,
          tierIndex: normalizeInt(fp.tier_index) ?? 0,
          tierLabel: fp.tier_label ?? null,
          ratioPercent: formatDecimal(fp.ratio_percent, 4),
          quantity: formatDecimal(fp.agreed_quantity, 3),
          quantityUnit: fp.agreed_unit?.trim() || null,
          unitWeightKg: formatDecimal(fp.unit_weight_kg, 4),
          pricingMode,
          unitPrice: pricingMode === 'unit_price' ? formatDecimal(fp.unit_price, 6) : null,
          totalAmount: pricingMode === 'total_amount' ? formatDecimal(fp.line_total_amount, 2) : null,
          taxRate: formatDecimal(fp.tax_rate, 2),
          taxBasis: lineTaxBasis,
          tradeTerm: lineTradeTerm,
          priceBasis: linePriceBasis,
          paymentDays: linePaymentDays,
          sortOrder: Number(fp.sort_order ?? idx),
        })
      }

      const singleLine = syncedLines.length === 1 ? syncedLines[0]! : null
      const hasAnyPricedLine = syncedLines.some((line) => line.unitPrice !== null || line.totalAmount !== null)
      const totalAmount = formatDecimal(row.fc_total_amount, 2)
      const direction = directionFromFolioKind(row.fc_contract_kind)
      const contractStructure: LegalContract['contractStructure'] =
        row.fc_document_nature === 'framework'
          ? 'framework'
          : hasAnyPricedLine || totalAmount !== null
            ? 'complete'
            : 'framework'
      const contractNumber = row.fc_title?.trim() || row.fc_code
      const signedDate = toDateOnly(row.fc_signed_date)
      const effectiveDate = toDateOnly(row.fc_effective_date)
      const expiryDate = toDateOnly(row.fc_expiry_date)
      const headerPricingMode: FolioPricingMode =
        singleLine?.pricingMode ?? (totalAmount !== null ? 'total_amount' : 'unit_price')
      const headerQuantity = singleLine?.quantity ?? null
      const headerQuantityUnit = singleLine?.quantityUnit ?? null
      const headerUnitPrice = singleLine?.pricingMode === 'unit_price' ? singleLine.unitPrice : null
      const headerTaxRate = singleLine?.taxRate ?? null

      const missingLinesTableForRow = !hasContractLinesTable && (folioProducts.length > 0 || syncedLines.length > 0)
      if (missingLinesTableForRow) {
        skippedLineSyncDueToMissingTable = true
      }

      if (!row.lc_id) {
        const ownerAuthUserId = creatorByFolioId.get(row.fc_id) ?? 'system'

        const id = randomUUID()
        const revisionId = randomUUID()
        const status: LegalContract['status'] = row.fc_status === 'archived' ? 'archived' : 'draft'
        const initialUpdatedAt = missingLinesTableForRow
          ? new Date(Math.max(0, toMs(row.fc_updated_at) - 1))
          : row.fc_updated_at

        const alreadyExists = await client.query('select 1 from legal_contracts where folio_contract_id = $1 limit 1', [row.fc_id])
        if (alreadyExists.rowCount) continue

        try {
          if (hasFolioKindCol && hasLcTradeTermCol) {
            await client.query(
              `insert into legal_contracts(
                id, deal_id, direction, folio_contract_kind, contract_structure, document_nature, title, contract_number,
                own_entity_id, party_id, currency, quantity, quantity_unit, pricing_mode, unit_price, total_amount,
                tax_basis, tax_rate, price_basis, trade_term, payment_days,
                execution_start_date, execution_end_date, signed_date, effective_date, expiry_date,
                status, current_revision, owner_auth_user_id, folio_contract_id, folio_code, created_at, updated_at
              ) values($1, null, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, $26, 1, $27, $28, $29, $30, $31)`,
              [
                id, direction, row.fc_contract_kind, contractStructure, row.fc_document_nature, row.fc_title, contractNumber,
                resolvedOwnEntityId, resolvedPartyId, row.fc_currency, headerQuantity, headerQuantityUnit, headerPricingMode, headerUnitPrice, totalAmount,
                headerTaxBasis, headerTaxRate, headerPriceBasis, headerTradeTerm, headerPaymentDays,
                effectiveDate, expiryDate, signedDate, effectiveDate, expiryDate,
                status, ownerAuthUserId, row.fc_id, row.fc_code, row.fc_created_at, initialUpdatedAt,
              ],
            )
          } else if (hasFolioKindCol) {
            await client.query(
              `insert into legal_contracts(
                id, deal_id, direction, folio_contract_kind, contract_structure, document_nature, title, contract_number,
                own_entity_id, party_id, currency, quantity, quantity_unit, pricing_mode, unit_price, total_amount,
                tax_basis, tax_rate, price_basis, payment_days,
                execution_start_date, execution_end_date, signed_date, effective_date, expiry_date,
                status, current_revision, owner_auth_user_id, folio_contract_id, folio_code, created_at, updated_at
              ) values($1, null, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, $25, 1, $26, $27, $28, $29, $30)`,
              [
                id, direction, row.fc_contract_kind, contractStructure, row.fc_document_nature, row.fc_title, contractNumber,
                resolvedOwnEntityId, resolvedPartyId, row.fc_currency, headerQuantity, headerQuantityUnit, headerPricingMode, headerUnitPrice, totalAmount,
                headerTaxBasis, headerTaxRate, headerPriceBasis, headerPaymentDays,
                effectiveDate, expiryDate, signedDate, effectiveDate, expiryDate,
                status, ownerAuthUserId, row.fc_id, row.fc_code, row.fc_created_at, initialUpdatedAt,
              ],
            )
          } else {
            await client.query(
              `insert into legal_contracts(
                id, deal_id, direction, contract_structure, document_nature, title, contract_number,
                own_entity_id, party_id, currency, quantity, quantity_unit, pricing_mode, unit_price, total_amount,
                tax_basis, tax_rate, price_basis, payment_days,
                execution_start_date, execution_end_date, signed_date, effective_date, expiry_date,
                status, current_revision, owner_auth_user_id, folio_contract_id, folio_code, created_at, updated_at
              ) values($1, null, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22, $23, $24, 1, $25, $26, $27, $28, $29)`,
              [
                id, direction, contractStructure, row.fc_document_nature, row.fc_title, contractNumber,
                resolvedOwnEntityId, resolvedPartyId, row.fc_currency, headerQuantity, headerQuantityUnit, headerPricingMode, headerUnitPrice, totalAmount,
                headerTaxBasis, headerTaxRate, headerPriceBasis, headerPaymentDays,
                effectiveDate, expiryDate, signedDate, effectiveDate, expiryDate,
                status, ownerAuthUserId, row.fc_id, row.fc_code, row.fc_created_at, initialUpdatedAt,
              ],
            )
          }
        } catch (err) {
          if ((err as { code?: string }).code === '23505') continue
          throw err
        }

        await client.query(
          `insert into legal_contract_revisions(
            id, contract_id, revision_number, amendment_type, change_reason, contract_number,
            own_entity_id, party_id, currency, quantity, quantity_unit, pricing_mode, unit_price, total_amount,
            tax_basis, tax_rate, price_basis, payment_days,
            execution_start_date, execution_end_date, signed_date, effective_date, expiry_date,
            status, created_by_auth_user_id
          ) values($1, $2, 1, 'initial', '从 Folio 同步', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, $21, $22)`,
          [
            revisionId, id, contractNumber,
            resolvedOwnEntityId, resolvedPartyId, row.fc_currency, headerQuantity, headerQuantityUnit, headerPricingMode, headerUnitPrice, totalAmount,
            headerTaxBasis, headerTaxRate, headerPriceBasis, headerPaymentDays,
            effectiveDate, expiryDate, signedDate, effectiveDate, expiryDate,
            status, ownerAuthUserId,
          ],
        )

        for (const [sortOrder, productId] of resolvedProductIds.entries()) {
          await client.query('insert into legal_contract_products(contract_id, product_id, sort_order) values($1, $2, $3)', [id, productId, sortOrder])
          await client.query('insert into legal_contract_revision_products(contract_revision_id, product_id, sort_order) values($1, $2, $3)', [revisionId, productId, sortOrder])
        }

        if (hasContractLinesTable && syncedLines.length > 0) {
          await syncContractLinesFromFolio(client, id, syncedLines, { isNew: true, hasLineCommercialCols, hasLineTierCols, hasFolioProductIdCol })
        }

        await syncContractFiles(client, id, revisionId, row.fc_id, ownerAuthUserId)
      } else {
        const folioNewer = toMs(row.fc_updated_at) > toMs(row.lc_updated_at)
        const isDraft = row.lc_status === 'draft'
        const hasConfirmedSettlement = confirmedSettlementContractIds.has(row.lc_id)
        const canBackfillMissingLines =
          Boolean(row.lc_missing_lines_backfill) && !hasConfirmedSettlement && row.lc_status !== 'terminated'
        const canSyncCommercial = folioNewer && !hasConfirmedSettlement && row.lc_status !== 'terminated'

        const hasStagePriceHistory = (canSyncCommercial || canBackfillMissingLines) && stagePriceHistoryContractIds.has(row.lc_id)
        const canSyncHeaderLineSummary = (canSyncCommercial || canBackfillMissingLines) && !hasStagePriceHistory

        const nextStatus: LegalContract['status'] =
          row.fc_status === 'archived' && row.lc_status !== 'terminated'
            ? 'archived'
            : row.fc_status === 'active' && row.lc_status === 'archived' && folioNewer
              ? 'draft'
              : row.lc_status!
        const nextDirection = isDraft && folioNewer ? direction : row.lc_direction!
        const nextStructure = canSyncCommercial ? contractStructure : row.lc_contract_structure!
        const nextContractNumber =
          canSyncCommercial
            ? contractNumber
            : row.lc_contract_number === row.lc_folio_code && row.fc_title?.trim()
              ? row.fc_title.trim()
              : row.lc_contract_number!
        const nextOwnEntityId =
          canSyncCommercial
            ? (resolvedOwnEntityId ?? row.lc_own_entity_id)
            : (row.lc_own_entity_id ?? resolvedOwnEntityId)
        const nextPartyId =
          canSyncCommercial
            ? (resolvedPartyId ?? row.lc_party_id)
            : (row.lc_party_id ?? resolvedPartyId)
        const nextSignedDate = canSyncCommercial ? (signedDate ?? toDateOnly(row.lc_signed_date)) : toDateOnly(row.lc_signed_date)
        const nextEffectiveDate = canSyncCommercial ? (effectiveDate ?? toDateOnly(row.lc_effective_date)) : toDateOnly(row.lc_effective_date)
        const nextExpiryDate = canSyncCommercial ? (expiryDate ?? toDateOnly(row.lc_expiry_date)) : toDateOnly(row.lc_expiry_date)
        const nextCurrency = canSyncCommercial ? (row.fc_currency ?? row.lc_currency) : (row.lc_currency ?? row.fc_currency)
        const nextTotalAmount = canSyncCommercial ? totalAmount : row.lc_total_amount
        const nextTaxBasis = canSyncCommercial ? (headerTaxBasis ?? row.lc_tax_basis) : row.lc_tax_basis
        const nextTradeTerm = canSyncCommercial ? (headerTradeTerm ?? row.lc_trade_term) : row.lc_trade_term
        const nextPriceBasis = canSyncCommercial ? (headerPriceBasis ?? row.lc_price_basis) : row.lc_price_basis
        const nextPaymentDays = canSyncCommercial ? (headerPaymentDays ?? row.lc_payment_days) : row.lc_payment_days
        const nextUpdatedAt = missingLinesTableForRow
          ? (row.lc_updated_at ? new Date(toMs(row.lc_updated_at)) : new Date(Math.max(0, toMs(row.fc_updated_at) - 1)))
          : new Date(Math.max(toMs(row.lc_updated_at), toMs(row.fc_updated_at)))

        if (hasFolioKindCol && hasLcTradeTermCol) {
          await client.query(
            `update legal_contracts
             set folio_code = $2,
                 title = $3,
                 folio_contract_kind = $4,
                 document_nature = $5,
                 direction = $6,
                 contract_structure = $7,
                 contract_number = $8,
                 own_entity_id = $9,
                 party_id = $10,
                 signed_date = $11,
                 effective_date = $12,
                 expiry_date = $13,
                 currency = $14,
                 total_amount = $15,
                 tax_basis = $16,
                 trade_term = $17,
                 price_basis = $18,
                 payment_days = $19,
                 status = $20,
                 updated_at = $21
             where id = $1`,
            [
              row.lc_id, row.fc_code, row.fc_title, row.fc_contract_kind, row.fc_document_nature,
              nextDirection, nextStructure, nextContractNumber,
              nextOwnEntityId, nextPartyId, nextSignedDate, nextEffectiveDate, nextExpiryDate,
              nextCurrency, nextTotalAmount, nextTaxBasis, nextTradeTerm, nextPriceBasis, nextPaymentDays,
              nextStatus, nextUpdatedAt,
            ],
          )
        } else if (hasFolioKindCol) {
          await client.query(
            `update legal_contracts
             set folio_code = $2,
                 title = $3,
                 folio_contract_kind = $4,
                 document_nature = $5,
                 direction = $6,
                 contract_structure = $7,
                 contract_number = $8,
                 own_entity_id = $9,
                 party_id = $10,
                 signed_date = $11,
                 effective_date = $12,
                 expiry_date = $13,
                 currency = $14,
                 total_amount = $15,
                 tax_basis = $16,
                 price_basis = $17,
                 payment_days = $18,
                 status = $19,
                 updated_at = $20
             where id = $1`,
            [
              row.lc_id, row.fc_code, row.fc_title, row.fc_contract_kind, row.fc_document_nature,
              nextDirection, nextStructure, nextContractNumber,
              nextOwnEntityId, nextPartyId, nextSignedDate, nextEffectiveDate, nextExpiryDate,
              nextCurrency, nextTotalAmount, nextTaxBasis, nextPriceBasis, nextPaymentDays,
              nextStatus, nextUpdatedAt,
            ],
          )
        } else {
          await client.query(
            `update legal_contracts
             set folio_code = $2,
                 title = $3,
                 document_nature = $4,
                 direction = $5,
                 contract_structure = $6,
                 contract_number = $7,
                 own_entity_id = $8,
                 party_id = $9,
                 signed_date = $10,
                 effective_date = $11,
                 expiry_date = $12,
                 currency = $13,
                 total_amount = $14,
                 tax_basis = $15,
                 price_basis = $16,
                 payment_days = $17,
                 status = $18,
                 updated_at = $19
             where id = $1`,
            [
              row.lc_id, row.fc_code, row.fc_title, row.fc_document_nature,
              nextDirection, nextStructure, nextContractNumber,
              nextOwnEntityId, nextPartyId, nextSignedDate, nextEffectiveDate, nextExpiryDate,
              nextCurrency, nextTotalAmount, nextTaxBasis, nextPriceBasis, nextPaymentDays,
              nextStatus, nextUpdatedAt,
            ],
          )
        }

        if (canSyncHeaderLineSummary) {
          await client.query(
            `update legal_contracts
             set quantity = $2,
                 quantity_unit = $3,
                 pricing_mode = $4,
                 unit_price = $5,
                 tax_rate = $6
             where id = $1`,
            [row.lc_id, headerQuantity, headerQuantityUnit, headerPricingMode, headerUnitPrice, headerTaxRate],
          )
          if ((row.lc_current_revision ?? 1) === 1) {
            await client.query(
              `update legal_contract_revisions
               set quantity = $2,
                   quantity_unit = $3,
                   pricing_mode = $4,
                   unit_price = $5,
                   total_amount = $6,
                   tax_basis = $7,
                   tax_rate = $8,
                   price_basis = $9,
                   payment_days = $10
               where contract_id = $1 and revision_number = 1`,
              [
                row.lc_id,
                headerQuantity,
                headerQuantityUnit,
                headerPricingMode,
                headerUnitPrice,
                nextTotalAmount,
                nextTaxBasis,
                headerTaxRate,
                nextPriceBasis,
                nextPaymentDays,
              ],
            )
          }
        }

        if (resolvedProductIds.length) {
          const existingProds = (
            await client.query<{ product_id: string; sort_order: number }>(
              'select product_id, sort_order from legal_contract_products where contract_id = $1 order by sort_order asc',
              [row.lc_id],
            )
          ).rows
          const existingProdSet = new Set(existingProds.map((p) => p.product_id))
          let nextOrder = existingProds.length ? Math.max(...existingProds.map((p) => Number(p.sort_order))) + 1 : 0
          for (const productId of resolvedProductIds) {
            if (existingProdSet.has(productId)) continue
            await client.query('insert into legal_contract_products(contract_id, product_id, sort_order) values($1, $2, $3)', [row.lc_id, productId, nextOrder])
            nextOrder += 1
          }
        }

        if ((canSyncCommercial || canBackfillMissingLines) && hasContractLinesTable) {
          await syncContractLinesFromFolio(client, row.lc_id, syncedLines, { isNew: false, hasLineCommercialCols, hasLineTierCols, hasFolioProductIdCol })
        }

        const currentRev = (
          await client.query<{ id: string }>(
            'select id from legal_contract_revisions where contract_id = $1 and revision_number = $2 limit 1',
            [row.lc_id, row.lc_current_revision ?? 1],
          )
        ).rows[0]
        await syncContractFiles(client, row.lc_id, currentRev?.id ?? null, row.fc_id, 'system')
      }
    }

    // Two-pass sync of parent_contract_id, addendum_mode, and structured reconciliation fields onto legal_contracts
    if (hasLcHierarchyCols && candidates.length > 0) {
      const relevantFolioIds = [
        ...new Set(
          candidates
            .flatMap((row) => [row.fc_id, row.fc_parent_contract_id ?? null])
            .filter((id): id is string => Boolean(id)),
        ),
      ]
      const lcIdByFolioIdRows = (
        await client.query<{ id: string; folio_contract_id: string }>(
          `select id, folio_contract_id from legal_contracts where folio_contract_id in (${inPlaceholders(relevantFolioIds.length)})`,
          relevantFolioIds,
        )
      ).rows
      const lcIdByFolioId = new Map(lcIdByFolioIdRows.map((r) => [r.folio_contract_id, r.id]))
      for (const row of candidates) {
        const localId = lcIdByFolioId.get(row.fc_id)
        if (!localId) continue
        const localParentId = row.fc_parent_contract_id ? (lcIdByFolioId.get(row.fc_parent_contract_id) ?? null) : null
        await client.query(
          `update legal_contracts
           set parent_contract_id = $2,
               addendum_mode = $3,
               effective_boundary_date = $4,
               settlement_cycle = $5,
               reconciliation_day = $6,
               reconciliation_day_secondary = $7,
               payment_anchor = $8
           where id = $1`,
          [
            localId,
            localParentId,
            row.fc_addendum_mode ?? null,
            toDateOnly(row.fc_effective_boundary_date),
            row.fc_settlement_cycle ?? null,
            normalizeInt(row.fc_reconciliation_day),
            normalizeInt(row.fc_reconciliation_day_secondary),
            row.fc_payment_anchor ?? null,
          ],
        )
      }
    }
  })
  return !skippedLineSyncDueToMissingTable
}
