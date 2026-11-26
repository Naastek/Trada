import { randomUUID } from 'node:crypto'
import type { Pool, PoolClient, QueryResultRow } from 'pg'
import { resolveLocalSourceId, toDateOnly, type FolioContractKind, type FolioDocumentNature } from '@trada/core-db'
import type { Currency, LegalContract } from './domain.js'
import { ensureLocalProduct } from './folioMasterDataSync.js'
import { withTransaction } from './postgresRepositoryHelpers.js'

type FolioSyncCandidateRow = QueryResultRow & {
  fc_id: string
  fc_code: string
  fc_title: string
  fc_original_contract_number: string | null
  fc_contract_kind: FolioContractKind
  fc_document_nature: FolioDocumentNature
  fc_signed_date: string | Date | null
  fc_effective_date: string | Date | null
  fc_expiry_date: string | Date | null
  fc_currency: Currency | null
  fc_total_amount: string | number | null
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
  lc_status: LegalContract['status'] | null
  lc_current_revision: number | null
  lc_updated_at: Date | string | null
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

function needsSync(row: FolioSyncCandidateRow, hasFolioKindCol: boolean): boolean {
  if (!row.lc_id) return true
  if (toMs(row.fc_updated_at) > toMs(row.lc_updated_at)) return true
  if ((row.lc_folio_code ?? null) !== row.fc_code) return true
  if ((row.lc_title ?? null) !== row.fc_title) return true
  if (hasFolioKindCol && (row.lc_folio_contract_kind ?? null) !== row.fc_contract_kind) return true
  if (row.fc_status === 'archived' && row.lc_status !== 'archived' && row.lc_status !== 'terminated') return true
  return false
}

async function querySyncCandidates(client: Pick<Pool, 'query'> | Pick<PoolClient, 'query'>, hasFolioKindCol: boolean): Promise<FolioSyncCandidateRow[]> {
  const kindColExpr = hasFolioKindCol ? 'lc.folio_contract_kind' : 'null::text'
  const res = await client.query<FolioSyncCandidateRow>(`
    select
      fc.id as fc_id,
      fc.code as fc_code,
      fc.title as fc_title,
      fc.original_contract_number as fc_original_contract_number,
      fc.contract_kind as fc_contract_kind,
      fc.document_nature as fc_document_nature,
      fc.signed_date as fc_signed_date,
      fc.effective_date as fc_effective_date,
      fc.expiry_date as fc_expiry_date,
      fc.currency as fc_currency,
      fc.total_amount as fc_total_amount,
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
      lc.status as lc_status,
      lc.current_revision as lc_current_revision,
      lc.updated_at as lc_updated_at
    from folio.contracts fc
    left join legal_contracts lc on lc.folio_contract_id = fc.id
    order by fc.created_at asc, fc.code asc
  `)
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
    const rawRoles = Array.isArray(fields['往来角色']) ? fields['往来角色'].map(String) : []
    const roleMap: Record<string, 'customer' | 'supplier' | 'carrier'> = { 客户: 'customer', 供应商: 'supplier', 物流商: 'carrier' }
    const mappedRoles = [...new Set(rawRoles.map((r) => roleMap[r]).filter((r): r is 'customer' | 'supplier' | 'carrier' => Boolean(r)))]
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

  const hasBindings = await client.query('select 1 from folio_source_bindings limit 0').then(() => true, () => false)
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

/**
 * Ensures every contract in `folio.contracts` is mirrored 1:1 into Richer's
 * `public.legal_contracts` and keeps shared metadata (code, title, kind, nature,
 * parties, dates, files, archive status) aligned without clobbering Richer-owned
 * commercial terms, deal assignments, or quote lines.
 */
export async function syncFolioContractsToRicher(pool: Pool | PoolClient): Promise<void> {
  const hasFolioContracts = await pool.query('select 1 from folio.contracts limit 0').then(() => true, () => false)
  if (!hasFolioContracts) return

  const hasLegalContracts = await pool.query('select 1 from legal_contracts limit 0').then(() => true, () => false)
  if (!hasLegalContracts) return

  const hasFolioKindCol = await pool
    .query('select folio_contract_kind from legal_contracts limit 0')
    .then(() => true, () => false)

  const preflight = await querySyncCandidates(pool, hasFolioKindCol)
  const pendingCount = preflight.filter((row) => needsSync(row, hasFolioKindCol)).length
  if (pendingCount === 0) return

  await withTransaction(pool, async (client) => {
    await client.query("select pg_advisory_xact_lock(hashtextextended('richer:folio-contract-sync', 0))")
    const candidates = (await querySyncCandidates(client, hasFolioKindCol)).filter((row) => needsSync(row, hasFolioKindCol))
    if (!candidates.length) return

    const hasRecordChanges = await client.query('select 1 from folio.record_changes limit 0').then(() => true, () => false)

    for (const row of candidates) {
      const folioParties = (
        await client.query<{ entity_id: string; party_side: 'own' | 'counterparty' }>(
          'select entity_id, party_side from folio.contract_parties where contract_id = $1 order by sort_order asc',
          [row.fc_id],
        )
      ).rows
      const firstOwnFolioId = folioParties.find((p) => p.party_side === 'own')?.entity_id ?? null
      const firstCounterpartyFolioId = folioParties.find((p) => p.party_side === 'counterparty')?.entity_id ?? null

      const resolvedOwnEntityId = firstOwnFolioId ? await ensureLocalEntity(client, 'own_entities', firstOwnFolioId) : null
      const resolvedPartyId = firstCounterpartyFolioId ? await ensureLocalEntity(client, 'parties', firstCounterpartyFolioId) : null

      const hasQuotaCols = await client
        .query('select agreed_quantity, agreed_unit from folio.contract_products limit 0')
        .then(() => true, () => false)
      const folioProducts = (
        await client.query<{ product_id: string; agreed_quantity?: string | number | null; agreed_unit?: string | null }>(
          hasQuotaCols
            ? 'select product_id, agreed_quantity, agreed_unit from folio.contract_products where contract_id = $1 order by sort_order asc'
            : 'select product_id from folio.contract_products where contract_id = $1 order by sort_order asc',
          [row.fc_id],
        )
      ).rows
      const resolvedProductIds: string[] = []
      for (const fp of folioProducts) {
        const localProdId = await ensureLocalProduct(client, fp.product_id)
        if (localProdId && !resolvedProductIds.includes(localProdId)) resolvedProductIds.push(localProdId)
      }
      const singleFolioQuota =
        folioProducts.length === 1 && folioProducts[0]?.agreed_quantity != null
          ? {
              quantity: Number(folioProducts[0].agreed_quantity).toFixed(3),
              quantityUnit: folioProducts[0].agreed_unit?.trim() || null,
            }
          : null

      const direction = directionFromFolioKind(row.fc_contract_kind)
      const contractStructure: LegalContract['contractStructure'] = row.fc_document_nature === 'framework' ? 'framework' : 'complete'
      const contractNumber = row.fc_original_contract_number?.trim() || row.fc_code
      const signedDate = toDateOnly(row.fc_signed_date)
      const effectiveDate = toDateOnly(row.fc_effective_date)
      const expiryDate = toDateOnly(row.fc_expiry_date)
      const totalAmount = row.fc_total_amount != null ? Number(row.fc_total_amount).toFixed(2) : null

      if (!row.lc_id) {
        let ownerAuthUserId = 'system'
        if (hasRecordChanges) {
          const creator = (
            await client.query<{ actor_auth_user_id: string | null }>(
              `select actor_auth_user_id from folio.record_changes
               where kind = 'contracts' and record_id = $1 and action = 'created'
               order by detected_at asc limit 1`,
              [row.fc_id],
            )
          ).rows[0]
          if (creator?.actor_auth_user_id?.trim()) ownerAuthUserId = creator.actor_auth_user_id.trim()
        }

        const id = randomUUID()
        const revisionId = randomUUID()
        const status: LegalContract['status'] = row.fc_status === 'archived' ? 'archived' : 'draft'
        const pricingMode = totalAmount !== null ? 'total_amount' : 'unit_price'

        const alreadyExists = await client.query('select 1 from legal_contracts where folio_contract_id = $1 limit 1', [row.fc_id])
        if (alreadyExists.rowCount) continue

        try {
          if (hasFolioKindCol) {
            await client.query(
              `insert into legal_contracts(
                id, deal_id, direction, folio_contract_kind, contract_structure, document_nature, title, contract_number,
                own_entity_id, party_id, currency, quantity, quantity_unit, pricing_mode, total_amount,
                execution_start_date, execution_end_date, signed_date, effective_date, expiry_date,
                status, current_revision, owner_auth_user_id, folio_contract_id, folio_code, created_at, updated_at
              ) values($1, null, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, $20, 1, $21, $22, $23, $24, $25)`,
              [
                id, direction, row.fc_contract_kind, contractStructure, row.fc_document_nature, row.fc_title, contractNumber,
                resolvedOwnEntityId, resolvedPartyId, row.fc_currency, singleFolioQuota?.quantity ?? null, singleFolioQuota?.quantityUnit ?? null, pricingMode, totalAmount,
                effectiveDate, expiryDate, signedDate, effectiveDate, expiryDate,
                status, ownerAuthUserId, row.fc_id, row.fc_code, row.fc_created_at, row.fc_updated_at,
              ],
            )
          } else {
            await client.query(
              `insert into legal_contracts(
                id, deal_id, direction, contract_structure, document_nature, title, contract_number,
                own_entity_id, party_id, currency, quantity, quantity_unit, pricing_mode, total_amount,
                execution_start_date, execution_end_date, signed_date, effective_date, expiry_date,
                status, current_revision, owner_auth_user_id, folio_contract_id, folio_code, created_at, updated_at
              ) values($1, null, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16, $17, $18, $19, 1, $20, $21, $22, $23, $24)`,
              [
                id, direction, contractStructure, row.fc_document_nature, row.fc_title, contractNumber,
                resolvedOwnEntityId, resolvedPartyId, row.fc_currency, singleFolioQuota?.quantity ?? null, singleFolioQuota?.quantityUnit ?? null, pricingMode, totalAmount,
                effectiveDate, expiryDate, signedDate, effectiveDate, expiryDate,
                status, ownerAuthUserId, row.fc_id, row.fc_code, row.fc_created_at, row.fc_updated_at,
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
            own_entity_id, party_id, currency, pricing_mode, total_amount,
            execution_start_date, execution_end_date, signed_date, effective_date, expiry_date,
            status, created_by_auth_user_id
          ) values($1, $2, 1, 'initial', '从 Folio 同步', $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)`,
          [
            revisionId, id, contractNumber,
            resolvedOwnEntityId, resolvedPartyId, row.fc_currency, pricingMode, totalAmount,
            effectiveDate, expiryDate, signedDate, effectiveDate, expiryDate,
            status, ownerAuthUserId,
          ],
        )

        for (const [sortOrder, productId] of resolvedProductIds.entries()) {
          await client.query('insert into legal_contract_products(contract_id, product_id, sort_order) values($1, $2, $3)', [id, productId, sortOrder])
          await client.query('insert into legal_contract_revision_products(contract_revision_id, product_id, sort_order) values($1, $2, $3)', [revisionId, productId, sortOrder])
        }

        await syncContractFiles(client, id, revisionId, row.fc_id, ownerAuthUserId)
      } else {
        const folioNewer = toMs(row.fc_updated_at) > toMs(row.lc_updated_at)
        const isDraft = row.lc_status === 'draft'
        const nextStatus: LegalContract['status'] =
          row.fc_status === 'archived' && row.lc_status !== 'terminated'
            ? 'archived'
            : row.fc_status === 'active' && row.lc_status === 'archived' && folioNewer
              ? 'draft'
              : row.lc_status!
        const nextDirection = isDraft && folioNewer ? direction : row.lc_direction!
        const nextStructure = isDraft && folioNewer && row.fc_document_nature === 'framework'
          ? 'framework'
          : row.lc_contract_structure!
        const nextContractNumber =
          isDraft && folioNewer
            ? contractNumber
            : row.lc_contract_number === row.lc_folio_code && row.fc_original_contract_number?.trim()
              ? row.fc_original_contract_number.trim()
              : row.lc_contract_number!
        const nextOwnEntityId =
          isDraft && folioNewer
            ? (resolvedOwnEntityId ?? row.lc_own_entity_id)
            : (row.lc_own_entity_id ?? resolvedOwnEntityId)
        const nextPartyId =
          isDraft && folioNewer
            ? (resolvedPartyId ?? row.lc_party_id)
            : (row.lc_party_id ?? resolvedPartyId)
        const nextSignedDate = isDraft && folioNewer ? (signedDate ?? toDateOnly(row.lc_signed_date)) : toDateOnly(row.lc_signed_date)
        const nextEffectiveDate = isDraft && folioNewer ? (effectiveDate ?? toDateOnly(row.lc_effective_date)) : toDateOnly(row.lc_effective_date)
        const nextExpiryDate = isDraft && folioNewer ? (expiryDate ?? toDateOnly(row.lc_expiry_date)) : toDateOnly(row.lc_expiry_date)
        const nextCurrency = isDraft && folioNewer ? (row.fc_currency ?? row.lc_currency) : (row.lc_currency ?? row.fc_currency)
        const nextTotalAmount = isDraft && folioNewer ? (totalAmount ?? row.lc_total_amount) : row.lc_total_amount
        const nextUpdatedAt = new Date(Math.max(toMs(row.lc_updated_at), toMs(row.fc_updated_at)))

        if (hasFolioKindCol) {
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
                 status = $16,
                 updated_at = $17
             where id = $1`,
            [
              row.lc_id, row.fc_code, row.fc_title, row.fc_contract_kind, row.fc_document_nature,
              nextDirection, nextStructure, nextContractNumber,
              nextOwnEntityId, nextPartyId, nextSignedDate, nextEffectiveDate, nextExpiryDate,
              nextCurrency, nextTotalAmount, nextStatus, nextUpdatedAt,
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
                 status = $15,
                 updated_at = $16
             where id = $1`,
            [
              row.lc_id, row.fc_code, row.fc_title, row.fc_document_nature,
              nextDirection, nextStructure, nextContractNumber,
              nextOwnEntityId, nextPartyId, nextSignedDate, nextEffectiveDate, nextExpiryDate,
              nextCurrency, nextTotalAmount, nextStatus, nextUpdatedAt,
            ],
          )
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

        const currentRev = (
          await client.query<{ id: string }>(
            'select id from legal_contract_revisions where contract_id = $1 and revision_number = $2 limit 1',
            [row.lc_id, row.lc_current_revision ?? 1],
          )
        ).rows[0]
        await syncContractFiles(client, row.lc_id, currentRev?.id ?? null, row.fc_id, 'system')
      }
    }
  })
}
