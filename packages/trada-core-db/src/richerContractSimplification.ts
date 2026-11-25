import { randomUUID } from 'node:crypto'
import type { Pool, PoolClient, QueryResultRow } from 'pg'
import {
  getFolioContract,
  resolveFolioRecordId,
  toDateOnly,
  upsertFolioContractFromRicher,
  upsertFolioFile,
} from './contracts.js'
import { ensureCoreSchema } from './sequences.js'

export interface RicherSimplificationOptions {
  pool: Pool
  /** When true, executes full reconciliation inside a rolled-back transaction and returns the report. */
  dryRun?: boolean
  actorAuthUserId?: string
}

export interface FolioContractRepairItem {
  folioContractId: string
  folioCode: string
  dateFixes: Array<{ field: 'signedDate' | 'effectiveDate' | 'expiryDate'; before: string | null; after: string | null }>
  addedOwnEntityIds: string[]
  addedCounterpartyEntityIds: string[]
  addedProductIds: string[]
  customerGroupIdSet: string | null
  attachedFiles: string[]
}

export interface ProjectMergeItem {
  keptDealId: string
  keptDealCode: string
  projectName: string
  mergedDealIds: string[]
  mergedDealCodes: string[]
}

export interface ContractMergeItem {
  folioContractId: string
  folioCode: string | null
  keptContractId: string
  contractNumberBefore: string
  contractNumberAfter: string
  removedContractIds: string[]
  productIds: string[]
  contractLinesCreated: number
}

export interface RicherSimplificationReport {
  dryRun: boolean
  folioContractsRepaired: FolioContractRepairItem[]
  projectsNamed: number
  projectsMerged: ProjectMergeItem[]
  contractsMerged: ContractMergeItem[]
  contractLinesCreated: number
  duplicateLinksRemoved: number
  duplicateDocumentsRemoved: number
  draftsRebound: number
  beforeCounts: {
    tradeDeals: number
    legalContracts: number
    folioContracts: number
    contractLinks: number
    documents: number
    contractLines: number
  }
  afterCounts: {
    tradeDeals: number
    legalContracts: number
    folioContracts: number
    contractLinks: number
    documents: number
    contractLines: number
  }
}

function isPlaceholderContractNumber(value: string | null | undefined): boolean {
  if (!value) return true
  const trimmed = value.trim()
  return trimmed === '' || trimmed === '0' || trimmed === '1'
}

function shiftCalendarDays(isoDate: string, deltaDays: number): string {
  const [y, m, d] = isoDate.split('-').map(Number)
  const dt = new Date(Date.UTC(y!, m! - 1, d! + deltaDays))
  return `${dt.getUTCFullYear().toString().padStart(4, '0')}-${(dt.getUTCMonth() + 1).toString().padStart(2, '0')}-${dt.getUTCDate().toString().padStart(2, '0')}`
}

async function tableExists(client: PoolClient, tableName: string, schemaName = 'public'): Promise<boolean> {
  const res = await client.query<QueryResultRow & { exists: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM information_schema.tables
       WHERE table_schema = $1 AND table_name = $2
     ) AS exists`,
    [schemaName, tableName],
  )
  return Boolean(res.rows[0]?.exists)
}

async function columnExists(client: PoolClient, tableName: string, columnName: string, schemaName = 'public'): Promise<boolean> {
  const res = await client.query<QueryResultRow & { exists: boolean }>(
    `SELECT EXISTS (
       SELECT 1 FROM information_schema.columns
       WHERE table_schema = $1 AND table_name = $2 AND column_name = $3
     ) AS exists`,
    [schemaName, tableName, columnName],
  )
  return Boolean(res.rows[0]?.exists)
}

async function countRows(client: PoolClient, tableSql: string): Promise<number> {
  try {
    const res = await client.query<QueryResultRow & { cnt: string | number }>(`SELECT count(*) AS cnt FROM ${tableSql}`)
    return Number(res.rows[0]?.cnt ?? 0)
  } catch {
    return 0
  }
}

const COMPOSITE_DEAL_CONTRACT_FKS: ReadonlyArray<{ table: string; constraint: string }> = [
  { table: 'contract_links', constraint: 'fk_contract_links_purchase_deal' },
  { table: 'contract_links', constraint: 'fk_contract_links_sale_deal' },
  { table: 'executions', constraint: 'fk_executions_purchase_contract_deal' },
  { table: 'executions', constraint: 'fk_executions_sale_contract_deal' },
]

/**
 * Pure read-only probe (called before BEGIN) to find composite `(deal_id, *_contract_id) -> legal_contracts(deal_id, id)`
 * foreign keys that are currently `NOT DEFERRABLE` in PostgreSQL. Returns `[]` on test engines (e.g. pg-mem).
 */
async function findNonDeferrableCompositeDealContractFks(
  client: PoolClient,
): Promise<Array<{ table: string; constraint: string }>> {
  try {
    const names = COMPOSITE_DEAL_CONTRACT_FKS.map((item) => item.constraint)
    const rows = (
      await client.query<QueryResultRow & { table_name: string; conname: string; condeferrable: boolean }>(
        `SELECT c.relname AS table_name, con.conname, con.condeferrable
         FROM pg_constraint con
         JOIN pg_class c ON c.oid = con.conrelid
         JOIN pg_namespace n ON n.oid = c.relnamespace
         WHERE n.nspname = 'public'
           AND con.contype = 'f'
           AND con.conname = ANY($1::text[])`,
        [names],
      )
    ).rows
    return COMPOSITE_DEAL_CONTRACT_FKS.filter((item) => {
      const found = rows.find((r) => r.table_name === item.table && r.conname === item.constraint)
      return Boolean(found && !found.condeferrable)
    })
  } catch {
    return []
  }
}

async function deferCompositeDealContractFks(
  client: PoolClient,
  targets: ReadonlyArray<{ table: string; constraint: string }>,
): Promise<void> {
  for (const item of targets) {
    await client.query(
      `ALTER TABLE "${item.table}" ALTER CONSTRAINT "${item.constraint}" DEFERRABLE INITIALLY DEFERRED`,
    )
  }
}

async function restoreCompositeDealContractFks(
  client: PoolClient,
  targets: ReadonlyArray<{ table: string; constraint: string }>,
): Promise<void> {
  if (targets.length === 0) return
  await client.query('SET CONSTRAINTS ALL IMMEDIATE')
  for (const item of targets) {
    await client.query(`ALTER TABLE "${item.table}" ALTER CONSTRAINT "${item.constraint}" NOT DEFERRABLE`)
  }
}

/**
 * Ensures schema additions required for the 1:1 contract & business project model exist idempotently.
 * Must be called inside the migration transaction so `--dry-run` exercises full DDL/DML and rolls back cleanly.
 */
async function ensureSimplificationSchema(client: PoolClient) {
  if (await tableExists(client, 'trade_deals')) {
    if (!(await columnExists(client, 'trade_deals', 'name'))) {
      await client.query(`ALTER TABLE trade_deals ADD COLUMN name text`)
    }
    if (await columnExists(client, 'trade_deals', 'category_id')) {
      const catNullable = await client.query<QueryResultRow & { is_nullable: string }>(
        `SELECT is_nullable FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = 'trade_deals' AND column_name = 'category_id'`,
      )
      if (catNullable.rows[0]?.is_nullable === 'NO') {
        await client.query(`ALTER TABLE trade_deals ALTER COLUMN category_id DROP NOT NULL`)
      }
    }
  }
  if (await tableExists(client, 'legal_contracts')) {
    if (!(await columnExists(client, 'legal_contracts', 'folio_contract_id'))) {
      await client.query(`ALTER TABLE legal_contracts ADD COLUMN folio_contract_id text`)
    }
    if (!(await columnExists(client, 'legal_contracts', 'folio_code'))) {
      await client.query(`ALTER TABLE legal_contracts ADD COLUMN folio_code text`)
    }
    await client.query(`DROP INDEX IF EXISTS uq_legal_contracts_identity`)
  }
  if (await tableExists(client, 'other_cost_items')) {
    if (!(await columnExists(client, 'other_cost_items', 'deal_id'))) {
      await client.query(`ALTER TABLE other_cost_items ADD COLUMN deal_id text REFERENCES trade_deals(id)`)
    }
    const nullable = await client.query<QueryResultRow & { is_nullable: string }>(
      `SELECT is_nullable FROM information_schema.columns
       WHERE table_schema = 'public' AND table_name = 'other_cost_items' AND column_name = 'contract_link_id'`,
    )
    if (nullable.rows[0]?.is_nullable === 'NO') {
      await client.query(`ALTER TABLE other_cost_items ALTER COLUMN contract_link_id DROP NOT NULL`)
    }
    await client.query(`CREATE INDEX IF NOT EXISTS idx_other_cost_items_deal ON other_cost_items (deal_id)`)
  }
  if ((await tableExists(client, 'legal_contracts')) && !(await tableExists(client, 'contract_lines'))) {
    const hasProducts = await tableExists(client, 'products')
    const productCol = hasProducts
      ? `product_id text NOT NULL REFERENCES products(id)`
      : `product_id text NOT NULL`
    await client.query(`
      CREATE TABLE contract_lines (
        id text PRIMARY KEY,
        contract_id text NOT NULL REFERENCES legal_contracts(id) ON DELETE CASCADE,
        ${productCol},
        quantity numeric(18, 3),
        quantity_unit text,
        unit_weight_kg numeric(18, 4),
        pricing_mode text NOT NULL DEFAULT 'unit_price',
        unit_price numeric(18, 6),
        total_amount numeric(18, 2),
        valid_from date,
        valid_to date,
        source_file_id text,
        change_reason text NOT NULL DEFAULT '',
        sort_order integer NOT NULL DEFAULT 0,
        created_at timestamptz NOT NULL DEFAULT now(),
        updated_at timestamptz NOT NULL DEFAULT now(),
        CONSTRAINT chk_contract_lines_pricing_mode CHECK (pricing_mode in ('unit_price', 'total_amount')),
        CONSTRAINT chk_contract_lines_quantity CHECK (quantity is null or quantity > 0),
        CONSTRAINT chk_contract_lines_unit_weight CHECK (unit_weight_kg is null or unit_weight_kg > 0),
        CONSTRAINT chk_contract_lines_unit_price CHECK (unit_price is null or unit_price >= 0),
        CONSTRAINT chk_contract_lines_total_amount CHECK (total_amount is null or total_amount >= 0),
        CONSTRAINT chk_contract_lines_dates CHECK (valid_from is null or valid_to is null or valid_to >= valid_from)
      )
    `)
    await client.query(`CREATE INDEX IF NOT EXISTS idx_contract_lines_contract ON contract_lines (contract_id, sort_order)`)
    await client.query(`CREATE INDEX IF NOT EXISTS idx_contract_lines_product ON contract_lines (product_id)`)
  }
}

/**
 * Idempotently cleans & migrates Richer + Folio contract and business-project data into strict 1:1 alignment:
 * 1. Repairs `folio.contracts` dates shifted -1 day by historical UTC `.toISOString()` bug,
 *    backfills missing `contract_parties`, `contract_products`, `customer_group_id` via `folio_source_bindings`,
 *    and attaches missing supporting/quotation PDFs (e.g. quotation sheets) into `folio.contract_files`.
 * 2. Merges duplicate single-product `trade_deals` under the same `(customer_group_id, business_portfolio_id)`
 *    into one unified business project (`trade_deals.name = "<group> · <portfolio>"`).
 * 3. Deduplicates duplicate `legal_contracts` sharing the same `folio_contract_id` into strict 1:1 rows,
 *    replaces placeholder numbers `"0"`/`"1"` with `folio_code`, populates multi-product `contract_lines`,
 *    deduplicates `contract_links` and `documents`, rebinds `input_drafts`, and enforces `UNIQUE(folio_contract_id)`.
 */
export async function runRicherContractSimplification(
  options: RicherSimplificationOptions,
): Promise<RicherSimplificationReport> {
  const dryRun = Boolean(options.dryRun)
  const actorAuthUserId = options.actorAuthUserId ?? 'system:migration-1to1'

  const client = await options.pool.connect()
  try {
    // Pure read-only probes before BEGIN so missing schema or test engines cannot abort the transaction
    const hadFolioContractsBefore = await client
      .query(`SELECT 1 FROM folio.contracts LIMIT 0`)
      .then(() => true, () => false)
    const deferredCompositeFks = await findNonDeferrableCompositeDealContractFks(client)

    await client.query('BEGIN')

    const hadDealsBefore = await tableExists(client, 'trade_deals')
    const hadContractsBefore = await tableExists(client, 'legal_contracts')
    const hadContractLinksBefore = await tableExists(client, 'contract_links')
    const hadDocumentsBefore = await tableExists(client, 'documents')
    const hadContractLinesBefore = await tableExists(client, 'contract_lines')

    const beforeCounts = {
      tradeDeals: hadDealsBefore ? await countRows(client, 'trade_deals') : 0,
      legalContracts: hadContractsBefore ? await countRows(client, 'legal_contracts') : 0,
      folioContracts: hadFolioContractsBefore ? await countRows(client, 'folio.contracts') : 0,
      contractLinks: hadContractLinksBefore ? await countRows(client, 'contract_links') : 0,
      documents: hadDocumentsBefore ? await countRows(client, 'documents') : 0,
      contractLines: hadContractLinesBefore ? await countRows(client, 'contract_lines') : 0,
    }

    await ensureCoreSchema(client)
    await ensureSimplificationSchema(client)
    await deferCompositeDealContractFks(client, deferredCompositeFks)

    const hasFolioContracts = true
    const hasDeals = await tableExists(client, 'trade_deals')
    const hasDealName = hasDeals && (await columnExists(client, 'trade_deals', 'name'))
    const hasContracts = await tableExists(client, 'legal_contracts')
    const hasContractLines = await tableExists(client, 'contract_lines')
    const hasPortfolios = await tableExists(client, 'business_portfolios')
    const hasCustomerGroups = await tableExists(client, 'customer_groups')
    const hasContractProducts = await tableExists(client, 'legal_contract_products')
    const hasRevisionProducts = await tableExists(client, 'legal_contract_revision_products')
    const hasRevisions = await tableExists(client, 'legal_contract_revisions')
    const hasDocuments = await tableExists(client, 'documents')
    const hasDocumentLinks = await tableExists(client, 'document_links')
    const hasDocHeads = await tableExists(client, 'contract_document_heads')
    const hasContractLinks = await tableExists(client, 'contract_links')
    const hasOtherCosts = await tableExists(client, 'other_cost_items')
    const hasOtherCostDealId = hasOtherCosts && (await columnExists(client, 'other_cost_items', 'deal_id'))
    const hasDrafts = await tableExists(client, 'input_drafts')
    const hasExecutions = await tableExists(client, 'executions')
    const hasSettlements = await tableExists(client, 'settlement_periods')
    const hasExecBases = await tableExists(client, 'execution_bases')
    const hasLegalEvents = await tableExists(client, 'contract_legal_events')
    const hasAmountItems = await tableExists(client, 'contract_amount_items')
    const hasDirectCosts = await tableExists(client, 'direct_costs')
    const hasVerifiedProfit = await tableExists(client, 'verified_profit_declarations')
    const hasDealTerms = await tableExists(client, 'deal_terms_versions')

    const folioContractsRepaired: FolioContractRepairItem[] = []
    let projectsNamed = 0
    const projectsMerged: ProjectMergeItem[] = []
    const contractsMerged: ContractMergeItem[] = []
    let contractLinesCreated = 0
    let duplicateLinksRemoved = 0
    let duplicateDocumentsRemoved = 0
    let draftsRebound = 0

    // -----------------------------------------------------------------------
    // STEP 1: Bind any unbound legal_contracts into folio.contracts, then
    //         repair folio.contracts dates, parties, products, customer_group,
    //         and attach supporting/quotation files.
    // -----------------------------------------------------------------------
    if (hasContracts) {
      // 1a. Bind any unbound legal_contracts into folio.contracts first
      const unboundRows = (
        await client.query<QueryResultRow & {
          id: string
          deal_id: string
          direction: 'purchase' | 'sale'
          contract_structure: 'complete' | 'framework'
          own_entity_id: string | null
          party_id: string
          contract_number: string
          signed_date: string | Date | null
          effective_date: string | Date | null
          expiry_date: string | Date | null
          currency: 'CNY' | 'USD' | 'HKD' | 'EUR' | null
          total_amount: string | number | null
          customer_group_id: string | null
          deal_product_id: string | null
          doc_file_name: string | null
          doc_mime_type: string | null
          doc_byte_size: number | null
          doc_sha256: string | null
          doc_storage_key: string | null
        }>(`
          SELECT
            lc.id, lc.deal_id, lc.direction, lc.contract_structure, lc.own_entity_id, lc.party_id,
            lc.contract_number, lc.signed_date, lc.effective_date, lc.expiry_date, lc.currency, lc.total_amount,
            ${hasDeals ? 'td.customer_group_id, td.product_id AS deal_product_id,' : 'NULL::text AS customer_group_id, NULL::text AS deal_product_id,'}
            ${hasDocHeads && hasDocuments ? 'd.file_name AS doc_file_name, d.mime_type AS doc_mime_type, d.byte_size AS doc_byte_size, d.sha256 AS doc_sha256, d.storage_key AS doc_storage_key' : 'NULL::text AS doc_file_name, NULL::text AS doc_mime_type, NULL::int AS doc_byte_size, NULL::text AS doc_sha256, NULL::text AS doc_storage_key'}
          FROM legal_contracts lc
          ${hasDeals ? 'LEFT JOIN trade_deals td ON td.id = lc.deal_id' : ''}
          ${hasDocHeads && hasDocuments ? 'LEFT JOIN contract_document_heads cdh ON cdh.contract_id = lc.id LEFT JOIN documents d ON d.id = cdh.document_id' : ''}
          WHERE lc.folio_contract_id IS NULL
          ORDER BY lc.created_at ASC, lc.id ASC
        `)
      ).rows

      if (unboundRows.length > 0) {
        const groupedUnbound = new Map<string, typeof unboundRows>()
        for (const row of unboundRows) {
          const key = [
            row.direction,
            row.contract_structure,
            row.own_entity_id ?? '',
            row.party_id,
            row.doc_sha256 ? `sha:${row.doc_sha256}` : `num:${row.contract_number}`,
          ].join('|')
          const list = groupedUnbound.get(key) ?? []
          list.push(row)
          groupedUnbound.set(key, list)
        }
        for (const group of groupedUnbound.values()) {
          const primary = group[0]!
          const ownFolioId = await resolveFolioRecordId(client, 'own_entities', primary.own_entity_id)
          const partyFolioId = await resolveFolioRecordId(client, 'parties', primary.party_id)
          const groupFolioId = await resolveFolioRecordId(client, 'customer_groups', primary.customer_group_id)
          if (!ownFolioId || !partyFolioId) continue
          const productFolioIds: string[] = []
          for (const row of group) {
            if (row.deal_product_id) {
              const resolved = await resolveFolioRecordId(client, 'products', row.deal_product_id)
              if (resolved && !productFolioIds.includes(resolved)) productFolioIds.push(resolved)
            }
          }
          const origNum =
            primary.contract_structure === 'framework' && isPlaceholderContractNumber(primary.contract_number)
              ? null
              : primary.contract_number.trim() || null
          const title = primary.doc_file_name
            ? primary.doc_file_name.replace(/\.[^.]+$/, '')
            : `${primary.direction === 'purchase' ? '采购' : '销售'}${primary.contract_structure === 'framework' ? '框架' : '正式'}合同${origNum ? ` ${origNum}` : ''}`
          const created = await upsertFolioContractFromRicher(client, {
            direction: primary.direction,
            contractStructure: primary.contract_structure,
            title,
            originalContractNumber: origNum,
            ownEntityId: ownFolioId,
            counterpartyEntityId: partyFolioId,
            customerGroupId: groupFolioId,
            productIds: productFolioIds,
            signedDate: toDateOnly(primary.signed_date),
            effectiveDate: toDateOnly(primary.effective_date),
            expiryDate: toDateOnly(primary.expiry_date),
            currency: primary.currency,
            totalAmount: primary.total_amount == null ? null : Number(primary.total_amount),
            mainFile:
              primary.doc_sha256 && primary.doc_file_name && primary.doc_storage_key && primary.doc_byte_size
                ? {
                    fileName: primary.doc_file_name,
                    mimeType: primary.doc_mime_type ?? 'application/pdf',
                    byteSize: Number(primary.doc_byte_size),
                    sha256: primary.doc_sha256,
                    storageKey: primary.doc_storage_key,
                    ownerAuthUserId: actorAuthUserId,
                  }
                : null,
            actorAuthUserId,
          })
          for (const row of group) {
            await client.query(`UPDATE legal_contracts SET folio_contract_id = $2, folio_code = $3 WHERE id = $1`, [
              row.id,
              created.id,
              created.code,
            ])
          }
        }
      }

      // 1b. Repair existing bound folio.contracts (dates -1 day bug, empty parties/products/group, missing files)
      const boundContracts = (
        await client.query<QueryResultRow & {
          id: string
          deal_id: string
          direction: 'purchase' | 'sale'
          contract_structure: 'complete' | 'framework'
          own_entity_id: string | null
          party_id: string
          contract_number: string
          signed_date: string | Date | null
          effective_date: string | Date | null
          expiry_date: string | Date | null
          folio_contract_id: string
          folio_code: string | null
          customer_group_id: string | null
          deal_product_id: string | null
        }>(`
          SELECT
            lc.id, lc.deal_id, lc.direction, lc.contract_structure, lc.own_entity_id, lc.party_id,
            lc.contract_number, lc.signed_date, lc.effective_date, lc.expiry_date,
            lc.folio_contract_id, lc.folio_code,
            ${hasDeals ? 'td.customer_group_id, td.product_id AS deal_product_id' : 'NULL::text AS customer_group_id, NULL::text AS deal_product_id'}
          FROM legal_contracts lc
          ${hasDeals ? 'LEFT JOIN trade_deals td ON td.id = lc.deal_id' : ''}
          WHERE lc.folio_contract_id IS NOT NULL
          ORDER BY lc.created_at ASC, lc.id ASC
        `)
      ).rows

      const boundByFolioId = new Map<string, typeof boundContracts>()
      for (const row of boundContracts) {
        const list = boundByFolioId.get(row.folio_contract_id) ?? []
        list.push(row)
        boundByFolioId.set(row.folio_contract_id, list)
      }

      for (const [folioContractId, group] of boundByFolioId.entries()) {
        const folioContract = await getFolioContract(client, folioContractId)
        if (!folioContract) continue

        const dateFixes: FolioContractRepairItem['dateFixes'] = []
        const primary = group[0]!
        const richerSigned = toDateOnly(primary.signed_date)
        const richerEffective = toDateOnly(primary.effective_date)
        const richerExpiry = toDateOnly(primary.expiry_date)

        let nextSigned = folioContract.signedDate
        let nextEffective = folioContract.effectiveDate
        let nextExpiry = folioContract.expiryDate

        const shouldRepairDate = (folioVal: string | null, richerVal: string | null): boolean => {
          if (!richerVal) return false
          if (!folioVal) return true
          return shiftCalendarDays(richerVal, -1) === folioVal
        }

        if (shouldRepairDate(folioContract.signedDate, richerSigned)) {
          dateFixes.push({ field: 'signedDate', before: folioContract.signedDate, after: richerSigned })
          nextSigned = richerSigned
        }
        if (shouldRepairDate(folioContract.effectiveDate, richerEffective)) {
          dateFixes.push({ field: 'effectiveDate', before: folioContract.effectiveDate, after: richerEffective })
          nextEffective = richerEffective
        }
        if (shouldRepairDate(folioContract.expiryDate, richerExpiry)) {
          dateFixes.push({ field: 'expiryDate', before: folioContract.expiryDate, after: richerExpiry })
          nextExpiry = richerExpiry
        }

        const resolvedGroupId = await resolveFolioRecordId(client, 'customer_groups', primary.customer_group_id)
        const customerGroupIdSet = !folioContract.customerGroupId && resolvedGroupId ? resolvedGroupId : null

        if (dateFixes.length > 0 || customerGroupIdSet) {
          await client.query(
            `UPDATE folio.contracts
             SET signed_date = $2,
                 effective_date = $3,
                 expiry_date = $4,
                 customer_group_id = COALESCE(customer_group_id, $5),
                 updated_at = now()
             WHERE id = $1`,
            [folioContractId, nextSigned, nextEffective, nextExpiry, customerGroupIdSet],
          )
        }

        const addedOwnEntityIds: string[] = []
        const ownCandidates = [...new Set(group.map((r) => r.own_entity_id).filter((v): v is string => Boolean(v)))]
        for (const ownId of ownCandidates) {
          const resolved = await resolveFolioRecordId(client, 'own_entities', ownId)
          if (resolved && !folioContract.ownEntityIds.includes(resolved) && !addedOwnEntityIds.includes(resolved)) {
            await client.query(
              `INSERT INTO folio.contract_parties (id, contract_id, entity_id, party_side, role_label, sort_order)
               VALUES ($1, $2, $3, 'own', NULL, $4)`,
              [randomUUID(), folioContractId, resolved, folioContract.ownEntityIds.length + addedOwnEntityIds.length],
            )
            addedOwnEntityIds.push(resolved)
          }
        }

        const addedCounterpartyEntityIds: string[] = []
        const partyCandidates = [...new Set(group.map((r) => r.party_id).filter(Boolean))]
        for (const partyId of partyCandidates) {
          const resolved = await resolveFolioRecordId(client, 'parties', partyId)
          if (
            resolved &&
            !folioContract.counterpartyEntityIds.includes(resolved) &&
            !addedCounterpartyEntityIds.includes(resolved)
          ) {
            await client.query(
              `INSERT INTO folio.contract_parties (id, contract_id, entity_id, party_side, role_label, sort_order)
               VALUES ($1, $2, $3, 'counterparty', NULL, $4)`,
              [
                randomUUID(),
                folioContractId,
                resolved,
                folioContract.counterpartyEntityIds.length + addedCounterpartyEntityIds.length,
              ],
            )
            addedCounterpartyEntityIds.push(resolved)
          }
        }

        const groupContractIds = group.map((r) => r.id)
        const localProductIds = new Set<string>()
        for (const r of group) {
          if (r.deal_product_id) localProductIds.add(r.deal_product_id)
        }
        if (hasContractProducts) {
          const cpRows = (
            await client.query<QueryResultRow & { product_id: string }>(
              `SELECT product_id FROM legal_contract_products WHERE contract_id = ANY($1::text[]) ORDER BY sort_order ASC`,
              [groupContractIds],
            )
          ).rows
          for (const cp of cpRows) localProductIds.add(cp.product_id)
        }

        const addedProductIds: string[] = []
        for (const pid of localProductIds) {
          const resolved = await resolveFolioRecordId(client, 'products', pid)
          if (resolved && !folioContract.productIds.includes(resolved) && !addedProductIds.includes(resolved)) {
            await client.query(
              `INSERT INTO folio.contract_products (contract_id, product_id, sort_order)
               VALUES ($1, $2, $3)
               ON CONFLICT (contract_id, product_id) DO NOTHING`,
              [folioContractId, resolved, folioContract.productIds.length + addedProductIds.length],
            )
            addedProductIds.push(resolved)
          }
        }

        const attachedFiles: string[] = []
        if (hasDocuments && hasDocumentLinks) {
          const existingShas = new Set(folioContract.files.map((f) => f.sha256))
          const linkedDocs = (
            await client.query<QueryResultRow & {
              file_name: string
              mime_type: string
              byte_size: number
              sha256: string
              storage_key: string
              document_kind: string
            }>(
              `SELECT d.file_name, d.mime_type, d.byte_size, d.sha256, d.storage_key, d.document_kind
               FROM document_links dl
               JOIN documents d ON d.id = dl.document_id
               WHERE dl.linked_type = 'legal_contract' AND dl.linked_id = ANY($1::text[])
                 AND d.is_current = 1
               ORDER BY CASE WHEN d.document_kind = 'main_contract' THEN 0 ELSE 1 END, d.created_at ASC`,
              [groupContractIds],
            )
          ).rows
          let fileSort = folioContract.files.length
          for (const doc of linkedDocs) {
            if (!doc.sha256 || existingShas.has(doc.sha256)) continue
            const folioFile = await upsertFolioFile(client, {
              fileName: doc.file_name,
              mimeType: doc.mime_type || 'application/pdf',
              byteSize: Number(doc.byte_size),
              sha256: doc.sha256,
              storageKey: doc.storage_key,
              ownerAuthUserId: actorAuthUserId,
            })
            await client.query(
              `INSERT INTO folio.contract_files (contract_id, file_id, sort_order)
               VALUES ($1, $2, $3)
               ON CONFLICT (contract_id, file_id) DO NOTHING`,
              [folioContractId, folioFile.id, fileSort++],
            )
            existingShas.add(doc.sha256)
            attachedFiles.push(doc.file_name)
          }
        }

        if (
          dateFixes.length > 0 ||
          addedOwnEntityIds.length > 0 ||
          addedCounterpartyEntityIds.length > 0 ||
          addedProductIds.length > 0 ||
          customerGroupIdSet ||
          attachedFiles.length > 0
        ) {
          folioContractsRepaired.push({
            folioContractId,
            folioCode: folioContract.code,
            dateFixes,
            addedOwnEntityIds,
            addedCounterpartyEntityIds,
            addedProductIds,
            customerGroupIdSet,
            attachedFiles,
          })
        }
      }
    }

    // -----------------------------------------------------------------------
    // STEP 2: Merge duplicate single-product trade_deals into unified
    //         business projects (1 project per customer_group × portfolio)
    // -----------------------------------------------------------------------
    if (hasDeals) {
      const deals = (
        await client.query<QueryResultRow & {
          id: string
          code: string
          name: string | null
          customer_group_id: string | null
          business_portfolio_id: string | null
          product_id: string | null
          status: string
          customer_group_name: string | null
          portfolio_name: string | null
        }>(`
          SELECT
            td.id, td.code, ${hasDealName ? 'td.name,' : 'NULL::text AS name,'} td.customer_group_id, td.business_portfolio_id, td.product_id, td.status,
            ${hasCustomerGroups ? 'cg.name AS customer_group_name,' : 'NULL::text AS customer_group_name,'}
            ${hasPortfolios ? 'bp.name AS portfolio_name' : 'NULL::text AS portfolio_name'}
          FROM trade_deals td
          ${hasCustomerGroups ? 'LEFT JOIN customer_groups cg ON cg.id = td.customer_group_id' : ''}
          ${hasPortfolios ? 'LEFT JOIN business_portfolios bp ON bp.id = td.business_portfolio_id' : ''}
          ORDER BY td.created_at ASC, td.code ASC, td.id ASC
        `)
      ).rows

      // Group deals sharing the same non-null (customer_group_id, business_portfolio_id)
      const dealsByPortfolioKey = new Map<string, typeof deals>()
      for (const deal of deals) {
        if (!deal.customer_group_id || !deal.business_portfolio_id) {
          if (!deal.name && deal.customer_group_name) {
            const fallbackName = deal.customer_group_name
            if (hasDealName) {
              await client.query(`UPDATE trade_deals SET name = $2 WHERE id = $1`, [deal.id, fallbackName])
            }
            projectsNamed++
          }
          continue
        }
        const key = `${deal.customer_group_id}::${deal.business_portfolio_id}`
        const list = dealsByPortfolioKey.get(key) ?? []
        list.push(deal)
        dealsByPortfolioKey.set(key, list)
      }

      for (const group of dealsByPortfolioKey.values()) {
        const primary = group[0]!
        const targetName =
          primary.name?.trim() ||
          [primary.customer_group_name, primary.portfolio_name].filter(Boolean).join(' · ') ||
          primary.code

        if (primary.name !== targetName) {
          if (hasDealName) {
            await client.query(`UPDATE trade_deals SET name = $2 WHERE id = $1`, [primary.id, targetName])
          }
          projectsNamed++
        }

        const duplicates = group.slice(1)
        if (!duplicates.length) continue

        const mergedDealIds: string[] = []
        const mergedDealCodes: string[] = []

        for (const dup of duplicates) {
          if (hasContracts) {
            await client.query(`UPDATE legal_contracts SET deal_id = $2 WHERE deal_id = $1`, [dup.id, primary.id])
          }
          if (hasContractLinks) {
            await client.query(`UPDATE contract_links SET deal_id = $2 WHERE deal_id = $1`, [dup.id, primary.id])
          }
          if (hasExecutions) {
            await client.query(`UPDATE executions SET deal_id = $2 WHERE deal_id = $1`, [dup.id, primary.id])
          }
          if (hasSettlements) {
            await client.query(`UPDATE settlement_periods SET deal_id = $2 WHERE deal_id = $1`, [dup.id, primary.id])
          }
          if (hasOtherCostDealId) {
            await client.query(`UPDATE other_cost_items SET deal_id = $2 WHERE deal_id = $1`, [dup.id, primary.id])
          }
          if (hasVerifiedProfit) {
            await client.query(`UPDATE verified_profit_declarations SET deal_id = $2 WHERE deal_id = $1`, [
              dup.id,
              primary.id,
            ])
          }
          if (hasDocumentLinks) {
            // Avoid duplicate (document_id, 'trade_deal', primary.id)
            const dupDocLinks = (
              await client.query<QueryResultRow & { id: string; document_id: string }>(
                `SELECT id, document_id FROM document_links WHERE linked_type = 'trade_deal' AND linked_id = $1`,
                [dup.id],
              )
            ).rows
            for (const dl of dupDocLinks) {
              const exists = (
                await client.query(
                  `SELECT 1 FROM document_links WHERE document_id = $1 AND linked_type = 'trade_deal' AND linked_id = $2`,
                  [dl.document_id, primary.id],
                )
              ).rowCount
              if (exists) {
                await client.query(`DELETE FROM document_links WHERE id = $1`, [dl.id])
              } else {
                await client.query(`UPDATE document_links SET linked_id = $2 WHERE id = $1`, [dl.id, primary.id])
              }
            }
          }
          if (hasDrafts) {
            const draftRows = (
              await client.query<QueryResultRow & { id: string; fields: Record<string, unknown> }>(
                `SELECT id, fields FROM input_drafts WHERE deal_id = $1`,
                [dup.id],
              )
            ).rows
            for (const draft of draftRows) {
              const nextFields =
                draft.fields && typeof draft.fields === 'object' ? { ...draft.fields } : ({} as Record<string, unknown>)
              if (nextFields.dealId === dup.id) nextFields.dealId = primary.id
              await client.query(`UPDATE input_drafts SET deal_id = $2, fields = $3::jsonb WHERE id = $1`, [
                draft.id,
                primary.id,
                JSON.stringify(nextFields),
              ])
              draftsRebound++
            }
          }
          if (hasDealTerms) {
            const hasTerms = (await client.query(`SELECT 1 FROM deal_terms_versions WHERE deal_id = $1 LIMIT 1`, [dup.id]))
              .rowCount
            if (hasTerms) {
              // Keep deal archived if legacy deal terms exist so historical snapshots stay intact
              await client.query(`UPDATE trade_deals SET status = 'closed' WHERE id = $1`, [dup.id])
              continue
            }
          }
          await client.query(`DELETE FROM trade_deals WHERE id = $1`, [dup.id])
          mergedDealIds.push(dup.id)
          mergedDealCodes.push(dup.code)
        }

        if (mergedDealIds.length > 0) {
          projectsMerged.push({
            keptDealId: primary.id,
            keptDealCode: primary.code,
            projectName: targetName,
            mergedDealIds,
            mergedDealCodes,
          })
        }
      }
    }

    // -----------------------------------------------------------------------
    // STEP 3: Merge duplicate legal_contracts per folio_contract_id (4 -> 2),
    //         clean placeholder numbers '0'/'1', populate contract_lines,
    //         deduplicate contract_links & documents, enforce UNIQUE index.
    // -----------------------------------------------------------------------
    if (hasContracts) {
      const allContracts = (
        await client.query<QueryResultRow & {
          id: string
          deal_id: string
          direction: 'purchase' | 'sale'
          contract_structure: 'complete' | 'framework'
          contract_number: string
          folio_contract_id: string | null
          folio_code: string | null
          status: string
          current_revision: number
          quantity: string | null
          quantity_unit: string | null
          pricing_mode: string
          unit_price: string | null
          total_amount: string | null
          execution_start_date: string | Date | null
          execution_end_date: string | Date | null
          effective_date: string | Date | null
          expiry_date: string | Date | null
        }>(`
          SELECT
            id, deal_id, direction, contract_structure, contract_number, folio_contract_id, folio_code,
            status, current_revision, quantity, quantity_unit, pricing_mode, unit_price, total_amount,
            execution_start_date, execution_end_date, effective_date, expiry_date
          FROM legal_contracts
          ORDER BY
            CASE WHEN status = 'effective' THEN 0 ELSE 1 END,
            CASE WHEN total_amount IS NOT NULL OR unit_price IS NOT NULL THEN 0 ELSE 1 END,
            created_at ASC, id ASC
        `)
      ).rows

      const byFolio = new Map<string, typeof allContracts>()
      for (const row of allContracts) {
        if (!row.folio_contract_id) continue
        const list = byFolio.get(row.folio_contract_id) ?? []
        list.push(row)
        byFolio.set(row.folio_contract_id, list)
      }

      for (const [folioContractId, group] of byFolio.entries()) {
        const primary = group[0]!
        const duplicates = group.slice(1)

        // Collect all products across primary + duplicates
        const productIds: string[] = []
        if (hasContractProducts) {
          const cpRows = (
            await client.query<QueryResultRow & { product_id: string }>(
              `SELECT product_id FROM legal_contract_products
               WHERE contract_id = ANY($1::text[])
               ORDER BY CASE WHEN contract_id = $2 THEN 0 ELSE 1 END, sort_order ASC, product_id ASC`,
              [group.map((c) => c.id), primary.id],
            )
          ).rows
          for (const cp of cpRows) {
            if (cp.product_id && !productIds.includes(cp.product_id)) productIds.push(cp.product_id)
          }
        }

        // Normalize placeholder contract number ('0' / '1') -> folio_code
        const nextContractNumber =
          isPlaceholderContractNumber(primary.contract_number) && primary.folio_code
            ? primary.folio_code
            : primary.contract_number

        if (nextContractNumber !== primary.contract_number) {
          await client.query(`UPDATE legal_contracts SET contract_number = $2, updated_at = now() WHERE id = $1`, [
            primary.id,
            nextContractNumber,
          ])
          if (hasRevisions) {
            await client.query(
              `UPDATE legal_contract_revisions SET contract_number = $2 WHERE contract_id = $1 AND revision_number = $3`,
              [primary.id, nextContractNumber, primary.current_revision],
            )
          }
        }

        // Ensure unioned products on primary contract & current revision
        const primaryRevId = hasRevisions
          ? (
              await client.query<QueryResultRow & { id: string }>(
                `SELECT id FROM legal_contract_revisions WHERE contract_id = $1 AND revision_number = $2 LIMIT 1`,
                [primary.id, primary.current_revision],
              )
            ).rows[0]?.id ?? null
          : null

        if (hasContractProducts && productIds.length > 0) {
          await client.query(`DELETE FROM legal_contract_products WHERE contract_id = $1`, [primary.id])
          for (const [idx, pid] of productIds.entries()) {
            await client.query(
              `INSERT INTO legal_contract_products (contract_id, product_id, sort_order) VALUES ($1, $2, $3)`,
              [primary.id, pid, idx],
            )
          }
        }
        if (hasRevisionProducts && primaryRevId && productIds.length > 0) {
          await client.query(`DELETE FROM legal_contract_revision_products WHERE contract_revision_id = $1`, [primaryRevId])
          for (const [idx, pid] of productIds.entries()) {
            await client.query(
              `INSERT INTO legal_contract_revision_products (contract_revision_id, product_id, sort_order) VALUES ($1, $2, $3)`,
              [primaryRevId, pid, idx],
            )
          }
        }

        // Rebind or deduplicate child records from duplicates onto primary
        const removedContractIds: string[] = []
        for (const dup of duplicates) {
          // 3a. Rebind contract_links and collapse duplicate (purchase, sale) pairs
          if (hasContractLinks) {
            const dupLinks = (
              await client.query<QueryResultRow & {
                id: string
                deal_id: string
                purchase_contract_id: string
                sale_contract_id: string
              }>(
                `SELECT id, deal_id, purchase_contract_id, sale_contract_id
                 FROM contract_links
                 WHERE purchase_contract_id = $1 OR sale_contract_id = $1`,
                [dup.id],
              )
            ).rows

            for (const link of dupLinks) {
              const nextPurchase = link.purchase_contract_id === dup.id ? primary.id : link.purchase_contract_id
              const nextSale = link.sale_contract_id === dup.id ? primary.id : link.sale_contract_id
              const existingPair = (
                await client.query<QueryResultRow & { id: string }>(
                  `SELECT id FROM contract_links WHERE purchase_contract_id = $1 AND sale_contract_id = $2 AND id <> $3 LIMIT 1`,
                  [nextPurchase, nextSale, link.id],
                )
              ).rows[0]
              if (existingPair) {
                if (hasOtherCosts) {
                  await client.query(`UPDATE other_cost_items SET contract_link_id = $2 WHERE contract_link_id = $1`, [
                    link.id,
                    existingPair.id,
                  ])
                }
                await client.query(`DELETE FROM contract_links WHERE id = $1`, [link.id])
                duplicateLinksRemoved++
              } else {
                await client.query(
                  `UPDATE contract_links SET deal_id = $2, purchase_contract_id = $3, sale_contract_id = $4 WHERE id = $1`,
                  [link.id, primary.deal_id, nextPurchase, nextSale],
                )
              }
            }
          }

          // 3b. Deduplicate documents by SHA-256
          if (hasDocuments && hasDocumentLinks) {
            const primaryShas = new Set(
              (
                await client.query<QueryResultRow & { sha256: string }>(
                  `SELECT d.sha256 FROM document_links dl JOIN documents d ON d.id = dl.document_id
                   WHERE dl.linked_type = 'legal_contract' AND dl.linked_id = $1`,
                  [primary.id],
                )
              ).rows.map((r) => r.sha256),
            )

            const dupDocs = (
              await client.query<QueryResultRow & { link_id: string; document_id: string; sha256: string }>(
                `SELECT dl.id AS link_id, d.id AS document_id, d.sha256
                 FROM document_links dl JOIN documents d ON d.id = dl.document_id
                 WHERE dl.linked_type = 'legal_contract' AND dl.linked_id = $1`,
                [dup.id],
              )
            ).rows

            if (hasDocHeads) {
              await client.query(`DELETE FROM contract_document_heads WHERE contract_id = $1`, [dup.id])
            }

            for (const d of dupDocs) {
              if (primaryShas.has(d.sha256)) {
                await client.query(`DELETE FROM document_links WHERE id = $1`, [d.link_id])
                const stillLinked = (
                  await client.query(`SELECT 1 FROM document_links WHERE document_id = $1 LIMIT 1`, [d.document_id])
                ).rowCount
                if (!stillLinked) {
                  await client.query(`DELETE FROM documents WHERE id = $1`, [d.document_id])
                  duplicateDocumentsRemoved++
                }
              } else {
                await client.query(`UPDATE document_links SET linked_id = $2 WHERE id = $1`, [d.link_id, primary.id])
                await client.query(`UPDATE documents SET contract_revision_id = $2 WHERE id = $1`, [
                  d.document_id,
                  primaryRevId,
                ])
                primaryShas.add(d.sha256)
              }
            }
          }

          // 3c. Rebind remaining foreign references
          if (hasExecBases) {
            await client.query(`UPDATE execution_bases SET contract_id = $2 WHERE contract_id = $1`, [dup.id, primary.id])
          }
          if (hasLegalEvents) {
            await client.query(`UPDATE contract_legal_events SET contract_id = $2 WHERE contract_id = $1`, [
              dup.id,
              primary.id,
            ])
          }
          if (hasAmountItems) {
            await client.query(`UPDATE contract_amount_items SET contract_id = $2 WHERE contract_id = $1`, [
              dup.id,
              primary.id,
            ])
          }
          if (hasExecutions) {
            await client.query(
              `UPDATE executions SET purchase_contract_id = $2, purchase_contract_revision_id = COALESCE($3, purchase_contract_revision_id) WHERE purchase_contract_id = $1`,
              [dup.id, primary.id, primaryRevId],
            )
            await client.query(
              `UPDATE executions SET sale_contract_id = $2, sale_contract_revision_id = COALESCE($3, sale_contract_revision_id) WHERE sale_contract_id = $1`,
              [dup.id, primary.id, primaryRevId],
            )
          }
          if (hasSettlements) {
            await client.query(`UPDATE settlement_periods SET legal_contract_id = $2 WHERE legal_contract_id = $1`, [
              dup.id,
              primary.id,
            ])
          }
          if (hasDrafts) {
            const res = await client.query(`UPDATE input_drafts SET target_id = $2 WHERE target_id = $1`, [
              dup.id,
              primary.id,
            ])
            draftsRebound += res.rowCount ?? 0
          }

          // 3d. Delete duplicate contract rows
          if (hasContractProducts) {
            await client.query(`DELETE FROM legal_contract_products WHERE contract_id = $1`, [dup.id])
          }
          if (hasRevisions) {
            const dupRevIds = (
              await client.query<QueryResultRow & { id: string }>(
                `SELECT id FROM legal_contract_revisions WHERE contract_id = $1`,
                [dup.id],
              )
            ).rows.map((r) => r.id)
            if (dupRevIds.length > 0) {
              if (hasRevisionProducts) {
                await client.query(
                  `DELETE FROM legal_contract_revision_products WHERE contract_revision_id = ANY($1::text[])`,
                  [dupRevIds],
                )
              }
              if (hasDirectCosts) {
                await client.query(`DELETE FROM direct_costs WHERE contract_revision_id = ANY($1::text[])`, [dupRevIds])
              }
              if (hasDocuments) {
                await client.query(
                  `UPDATE documents SET contract_revision_id = $2 WHERE contract_revision_id = ANY($1::text[])`,
                  [dupRevIds, primaryRevId],
                )
              }
              await client.query(`DELETE FROM legal_contract_revisions WHERE contract_id = $1`, [dup.id])
            }
          }
          await client.query(`DELETE FROM legal_contracts WHERE id = $1`, [dup.id])
          removedContractIds.push(dup.id)
        }

        // 3e. Ensure contract_lines exist for every product on primary contract
        const existingLineProducts = hasContractLines
          ? new Set(
              (
                await client.query<QueryResultRow & { product_id: string }>(
                  `SELECT product_id FROM contract_lines WHERE contract_id = $1`,
                  [primary.id],
                )
              ).rows.map((r) => r.product_id),
            )
          : new Set<string>()
        let linesCreatedForContract = 0
        const validFrom = toDateOnly(primary.execution_start_date) ?? toDateOnly(primary.effective_date)
        const validTo = toDateOnly(primary.execution_end_date) ?? toDateOnly(primary.expiry_date)
        const singleProduct = productIds.length === 1
        for (const [idx, pid] of productIds.entries()) {
          if (existingLineProducts.has(pid)) continue
          if (hasContractLines) {
            await client.query(
              `INSERT INTO contract_lines (
                 id, contract_id, product_id, quantity, quantity_unit, pricing_mode, unit_price, total_amount,
                 valid_from, valid_to, change_reason, sort_order
               ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
              [
                randomUUID(),
                primary.id,
                pid,
                singleProduct ? primary.quantity : null,
                primary.quantity_unit,
                primary.pricing_mode || 'unit_price',
                singleProduct ? primary.unit_price : null,
                singleProduct ? primary.total_amount : null,
                validFrom,
                validTo,
                '迁移自原合同产品关联',
                idx,
              ],
            )
          }
          linesCreatedForContract++
          contractLinesCreated++
        }

        if (
          removedContractIds.length > 0 ||
          nextContractNumber !== primary.contract_number ||
          linesCreatedForContract > 0
        ) {
          contractsMerged.push({
            folioContractId,
            folioCode: primary.folio_code,
            keptContractId: primary.id,
            contractNumberBefore: primary.contract_number,
            contractNumberAfter: nextContractNumber,
            removedContractIds,
            productIds,
            contractLinesCreated: linesCreatedForContract,
          })
        }
      }

      // 3f. Backfill other_cost_items.deal_id from contract_links if null
      if (hasOtherCostDealId && hasContractLinks) {
        await client.query(`
          UPDATE other_cost_items oci
          SET deal_id = cl.deal_id
          FROM contract_links cl
          WHERE oci.contract_link_id = cl.id AND oci.deal_id IS NULL
        `)
      }
    }

    const afterCounts = {
      tradeDeals: hasDeals ? await countRows(client, 'trade_deals') : 0,
      legalContracts: hasContracts ? await countRows(client, 'legal_contracts') : 0,
      folioContracts: hasFolioContracts ? await countRows(client, 'folio.contracts') : 0,
      contractLinks: hasContractLinks ? await countRows(client, 'contract_links') : 0,
      documents: hasDocuments ? await countRows(client, 'documents') : 0,
      contractLines: hasContractLines
        ? await countRows(client, 'contract_lines')
        : beforeCounts.contractLines + contractLinesCreated,
    }

    // Flush deferred composite FK triggers and restore NOT DEFERRABLE before CREATE UNIQUE INDEX on legal_contracts
    await restoreCompositeDealContractFks(client, deferredCompositeFks)

    if (hasContracts) {
      // Enforce strict 1:1 unique index inside the transaction so rollback / dry-run stays atomic
      await client.query(`
        CREATE UNIQUE INDEX IF NOT EXISTS uq_legal_contracts_folio_contract_id
        ON legal_contracts (folio_contract_id)
        WHERE folio_contract_id IS NOT NULL
      `)
    }

    if (dryRun) {
      await client.query('ROLLBACK')
    } else {
      await client.query('COMMIT')
    }

    return {
      dryRun,
      folioContractsRepaired,
      projectsNamed,
      projectsMerged,
      contractsMerged,
      contractLinesCreated,
      duplicateLinksRemoved,
      duplicateDocumentsRemoved,
      draftsRebound,
      beforeCounts,
      afterCounts,
    }
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {})
    throw error
  } finally {
    client.release()
  }
}
