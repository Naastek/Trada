import type { QueryResultRow } from 'pg'
import { isMissingRelationOrSchemaError } from './allocationPairing.js'
import { safeCoreTableColumns, safeCoreTableExists } from './businessCosts.js'
import type { Queryable } from './sequences.js'

/**
 * Strictly price-free read helpers for cross-schema lineage traversal from Pacta
 * into Richer's `public.*` link/metadata tables.
 *
 * SECURITY INVARIANT:
 * NEVER select amount, currency, gross_amount, allocated_amount, external_shared_amount,
 * unit_price, tax_rate, total_amount, profit, margin, or commission columns here!
 */

export interface LineagePublicTablesAvailability {
  hasOtherCostItems: boolean
  hasOtherCostEntries: boolean
  hasOtherCostAllocs: boolean
  hasOtherCostContracts: boolean
  hasLegalContracts: boolean
  hasTradeDeals: boolean
}

export interface LineageOtherCostRootResult {
  item: {
    id: string
    code: string | null
    label: string | null
    dealId: string | null
    contractId: string | null
    dealCustomerGroupId: string | null
  } | null
  allocRows: Array<{
    dispatchBatchId: string | null
    fulfillmentLineId: string | null
    resolvedBatchId: string | null
    customerGroupId: string | null
    batchDeletedAt: unknown
  }>
  contractRows: Array<{
    folioContractId: string | null
    legalContractId: string | null
    resolvedContractId: string | null
    customerGroupId: string | null
    contractKind: string | null
  }>
}

export interface LineageOtherCostDetailItem {
  id: string
  code: string | null
  costType: string
  label: string
  allocationScope: string
  allocationBasis: string | null
  borneBy: string
  legacyVehicleGroupId: string | null
  dealId: string | null
  contractId: string | null
  dealCode: string | null
  dealName: string | null
  dealCustomerGroupId: string | null
}

export interface LineageOtherCostAllocDetail {
  costItemId: string
  dispatchBatchId: string | null
  fulfillmentLineId: string | null
  weightTon: unknown
  weightSource: string | null
  isManualOverride: boolean
  resolvedBatchId: string | null
  batchCode: string | null
  customerGroupId: string | null
  batchDeletedAt: unknown
}

export interface LineageOtherCostContractDetail {
  costItemId: string
  resolvedContractId: string | null
  customerGroupId: string | null
  contractKind: string | null
}

export interface LineageContractDealLink {
  folioContractId: string
  dealId: string
  dealCode: string | null
  dealName: string | null
  dealCustomerGroupId: string | null
}

export async function checkLineagePublicTableAvailability(
  client: Queryable,
): Promise<LineagePublicTablesAvailability> {
  const [
    hasOtherCostItems,
    hasOtherCostEntries,
    hasOtherCostAllocs,
    hasOtherCostContracts,
    hasLegalContracts,
    hasTradeDeals,
  ] = await Promise.all([
    safeCoreTableExists(client, 'public', 'other_cost_items'),
    safeCoreTableExists(client, 'public', 'other_cost_entries'),
    safeCoreTableExists(client, 'public', 'other_cost_order_allocations'),
    safeCoreTableExists(client, 'public', 'other_cost_contracts'),
    safeCoreTableExists(client, 'public', 'legal_contracts'),
    safeCoreTableExists(client, 'public', 'trade_deals'),
  ])
  return {
    hasOtherCostItems,
    hasOtherCostEntries,
    hasOtherCostAllocs,
    hasOtherCostContracts,
    hasLegalContracts,
    hasTradeDeals,
  }
}

export async function loadRicherToFolioCustomerGroupMap(
  client: Queryable,
  sourceIds: ReadonlyArray<string>,
): Promise<Map<string, string>> {
  const map = new Map<string, string>()
  const unique = [...new Set(sourceIds.map((id) => id.trim()).filter(Boolean))]
  if (unique.length === 0) return map
  if (!(await safeCoreTableExists(client, 'public', 'folio_source_bindings'))) return map
  const ph = unique.map((_, i) => `$${i + 1}`).join(', ')
  const rows = (
    await client.query<QueryResultRow & { source_id: string; folio_record_id: string }>(
      `SELECT source_id, folio_record_id
       FROM public.folio_source_bindings
       WHERE source_table = 'customer_groups'
         AND source_id IN (${ph})`,
      unique,
    )
  ).rows
  for (const r of rows) map.set(String(r.source_id), String(r.folio_record_id))
  return map
}

export async function loadLineageOtherCostRoot(
  client: Queryable,
  costItemId: string,
  tables: Pick<
    LineagePublicTablesAvailability,
    'hasOtherCostItems' | 'hasOtherCostAllocs' | 'hasOtherCostContracts' | 'hasLegalContracts' | 'hasTradeDeals'
  >,
): Promise<LineageOtherCostRootResult> {
  if (!tables.hasOtherCostItems) {
    return { item: null, allocRows: [], contractRows: [] }
  }
  const itemCols = await safeCoreTableColumns(client, 'public', 'other_cost_items')
  const hasDeletedCol = itemCols.has('deleted_at')
  const itemRow = (
    await client.query<QueryResultRow>(
      `SELECT oci.id, oci.code, oci.label, oci.deal_id, oci.contract_id,
              ${tables.hasTradeDeals ? 'td.customer_group_id AS deal_customer_group_id' : 'NULL::text AS deal_customer_group_id'}
       FROM public.other_cost_items oci
       ${tables.hasTradeDeals ? 'LEFT JOIN public.trade_deals td ON td.id = oci.deal_id' : ''}
       WHERE oci.id = $1 ${hasDeletedCol ? 'AND oci.deleted_at IS NULL' : ''}`,
      [costItemId],
    )
  ).rows[0]
  if (!itemRow) {
    return { item: null, allocRows: [], contractRows: [] }
  }

  const rawAllocRows = tables.hasOtherCostAllocs
    ? (
        await client.query<QueryResultRow>(
          `SELECT a.dispatch_batch_id, a.fulfillment_line_id,
                  COALESCE(db1.id, db2.id) AS resolved_batch_id,
                  COALESCE(db1.customer_group_id, db2.customer_group_id) AS customer_group_id,
                  COALESCE(db1.deleted_at, db2.deleted_at) AS batch_deleted_at
           FROM public.other_cost_order_allocations a
           LEFT JOIN pacta.dispatch_batches db1 ON db1.id = a.dispatch_batch_id
           LEFT JOIN pacta.fulfillment_lines fl ON fl.id = a.fulfillment_line_id
           LEFT JOIN pacta.dispatch_batches db2 ON db2.id = fl.dispatch_batch_id
           WHERE a.cost_item_id = $1`,
          [costItemId],
        )
      ).rows
    : []

  const rawContractRows = tables.hasOtherCostContracts
    ? (
        await client.query<QueryResultRow>(
          tables.hasLegalContracts
            ? `SELECT occ.folio_contract_id, occ.legal_contract_id,
                      COALESCE(fc1.id, fc2.id) AS resolved_contract_id,
                      COALESCE(fc1.customer_group_id, fc2.customer_group_id) AS customer_group_id,
                      COALESCE(fc1.contract_kind, fc2.contract_kind) AS contract_kind
               FROM public.other_cost_contracts occ
               LEFT JOIN folio.contracts fc1 ON fc1.id = occ.folio_contract_id
               LEFT JOIN public.legal_contracts lc ON lc.id = occ.legal_contract_id
               LEFT JOIN folio.contracts fc2 ON fc2.id = lc.folio_contract_id
               WHERE occ.cost_item_id = $1`
            : `SELECT occ.folio_contract_id, occ.legal_contract_id,
                      fc1.id AS resolved_contract_id,
                      fc1.customer_group_id AS customer_group_id,
                      fc1.contract_kind AS contract_kind
               FROM public.other_cost_contracts occ
               LEFT JOIN folio.contracts fc1 ON fc1.id = occ.folio_contract_id
               WHERE occ.cost_item_id = $1`,
          [costItemId],
        )
      ).rows
    : []

  if (rawContractRows.length === 0 && itemRow.contract_id && tables.hasLegalContracts) {
    const fallback = (
      await client.query<QueryResultRow>(
        `SELECT lc.folio_contract_id AS resolved_contract_id, fc.customer_group_id, fc.contract_kind
         FROM public.legal_contracts lc
         LEFT JOIN folio.contracts fc ON fc.id = lc.folio_contract_id
         WHERE lc.id = $1`,
        [itemRow.contract_id],
      )
    ).rows
    rawContractRows.push(...fallback)
  }

  return {
    item: {
      id: String(itemRow.id),
      code: itemRow.code ? String(itemRow.code) : null,
      label: itemRow.label ? String(itemRow.label) : null,
      dealId: itemRow.deal_id ? String(itemRow.deal_id) : null,
      contractId: itemRow.contract_id ? String(itemRow.contract_id) : null,
      dealCustomerGroupId: itemRow.deal_customer_group_id ? String(itemRow.deal_customer_group_id) : null,
    },
    allocRows: rawAllocRows.map((a) => ({
      dispatchBatchId: a.dispatch_batch_id ? String(a.dispatch_batch_id) : null,
      fulfillmentLineId: a.fulfillment_line_id ? String(a.fulfillment_line_id) : null,
      resolvedBatchId: a.resolved_batch_id ? String(a.resolved_batch_id) : null,
      customerGroupId: a.customer_group_id ? String(a.customer_group_id) : null,
      batchDeletedAt: a.batch_deleted_at ?? null,
    })),
    contractRows: rawContractRows.map((c) => ({
      folioContractId: c.folio_contract_id ? String(c.folio_contract_id) : null,
      legalContractId: c.legal_contract_id ? String(c.legal_contract_id) : null,
      resolvedContractId: c.resolved_contract_id ? String(c.resolved_contract_id) : null,
      customerGroupId: c.customer_group_id ? String(c.customer_group_id) : null,
      contractKind: c.contract_kind ? String(c.contract_kind) : null,
    })),
  }
}

function buildScopedBatchAuthSqlPredicate(
  allowedCustomerGroupIds: ReadonlyArray<string> | null,
  batchAlias: string,
  params: unknown[],
): string {
  if (allowedCustomerGroupIds === null) {
    return 'TRUE'
  }
  if (allowedCustomerGroupIds.length === 0) {
    return 'FALSE'
  }
  const startIdx = params.length + 1
  const gPh = allowedCustomerGroupIds
    .map((gid, i) => {
      params.push(gid)
      return `$${startIdx + i}`
    })
    .join(', ')
  return `(
    (${batchAlias}.customer_group_id IS NULL OR ${batchAlias}.customer_group_id IN (${gPh}))
    AND ${batchAlias}.id NOT IN (
      SELECT fl_u.dispatch_batch_id
      FROM pacta.contract_allocations ca_u
      JOIN pacta.fulfillment_lines fl_u ON fl_u.id = ca_u.fulfillment_line_id
      JOIN folio.contracts fc_u ON fc_u.id = ca_u.folio_contract_id
      WHERE fl_u.dispatch_batch_id IS NOT NULL
        AND ca_u.contract_direction = 'sale'
        AND ca_u.allocation_status <> 'cancelled'
        AND fc_u.status <> 'deleted'
        AND fc_u.customer_group_id IS NOT NULL
        AND fc_u.customer_group_id NOT IN (${gPh})
    )
    AND (
      ${batchAlias}.customer_group_id IS NOT NULL
      OR ${batchAlias}.id IN (
        SELECT fl_s.dispatch_batch_id
        FROM pacta.contract_allocations ca_s
        JOIN pacta.fulfillment_lines fl_s ON fl_s.id = ca_s.fulfillment_line_id
        JOIN folio.contracts fc_s ON fc_s.id = ca_s.folio_contract_id
        WHERE ca_s.contract_direction = 'sale'
          AND ca_s.allocation_status <> 'cancelled'
          AND fc_s.status <> 'deleted'
          AND fc_s.customer_group_id IN (${gPh})
      )
    )
  )`
}

export async function discoverLineageOtherCostIds(
  client: Queryable,
  input: {
    seedExpenseIds: ReadonlySet<string>
    directBatchIds: ReadonlyArray<string>
    visibleContractIds: ReadonlyArray<string>
    includeBeyondPageContractBatches: boolean
    allowedCustomerGroupIds: ReadonlyArray<string> | null
    maxExpenseNodes: number
    maxContractNodes: number
    tables: Pick<LineagePublicTablesAvailability, 'hasOtherCostAllocs' | 'hasOtherCostContracts' | 'hasLegalContracts'>
  },
): Promise<Set<string>> {
  const expenseTargetIds = new Set<string>(input.seedExpenseIds)
  const { maxExpenseNodes, maxContractNodes, tables } = input

  if (input.directBatchIds.length > 0 && tables.hasOtherCostAllocs) {
    const bPh = input.directBatchIds.map((_, i) => `$${i + 1}`).join(', ')
    const [directAllocCostRows, lineAllocCostRows] = await Promise.all([
      client
        .query<QueryResultRow & { cost_item_id: string }>(
          `SELECT cost_item_id FROM public.other_cost_order_allocations WHERE dispatch_batch_id IN (${bPh}) LIMIT ${maxExpenseNodes}`,
          [...input.directBatchIds],
        )
        .then((r) => r.rows),
      client
        .query<QueryResultRow & { cost_item_id: string }>(
          `SELECT a.cost_item_id
           FROM public.other_cost_order_allocations a
           JOIN pacta.fulfillment_lines fl ON fl.id = a.fulfillment_line_id
           WHERE fl.dispatch_batch_id IN (${bPh})
           LIMIT ${maxExpenseNodes}`,
          [...input.directBatchIds],
        )
        .then((r) => r.rows),
    ])
    for (const r of [...directAllocCostRows, ...lineAllocCostRows]) {
      if (expenseTargetIds.size >= maxExpenseNodes) break
      expenseTargetIds.add(String(r.cost_item_id))
    }
  }

  if (input.visibleContractIds.length > 0 && tables.hasOtherCostAllocs && input.includeBeyondPageContractBatches) {
    const expDiscoverParams: unknown[] = [...input.visibleContractIds.slice(0, maxContractNodes)]
    const cPh = expDiscoverParams.map((_, i) => `$${i + 1}`).join(', ')
    const expAuthPred = buildScopedBatchAuthSqlPredicate(input.allowedCustomerGroupIds, 'db', expDiscoverParams)
    const [contractBatchCostRows, contractLineCostRows] = await Promise.all([
      client
        .query<QueryResultRow & { cost_item_id: string }>(
          `SELECT a.cost_item_id
           FROM public.other_cost_order_allocations a
           JOIN pacta.dispatch_batches db ON db.id = a.dispatch_batch_id
           JOIN pacta.fulfillment_lines fl ON fl.dispatch_batch_id = db.id
           JOIN pacta.contract_allocations ca ON ca.fulfillment_line_id = fl.id
           WHERE ca.folio_contract_id IN (${cPh})
             AND ca.allocation_status <> 'cancelled'
             AND db.deleted_at IS NULL
             AND db.fulfillment_status <> 'cancelled'
             AND ${expAuthPred}
           LIMIT ${maxExpenseNodes}`,
          expDiscoverParams,
        )
        .then((r) => r.rows),
      client
        .query<QueryResultRow & { cost_item_id: string }>(
          `SELECT a.cost_item_id
           FROM public.other_cost_order_allocations a
           JOIN pacta.fulfillment_lines fl ON fl.id = a.fulfillment_line_id
           JOIN pacta.dispatch_batches db ON db.id = fl.dispatch_batch_id
           JOIN pacta.contract_allocations ca ON ca.fulfillment_line_id = fl.id
           WHERE ca.folio_contract_id IN (${cPh})
             AND ca.allocation_status <> 'cancelled'
             AND db.deleted_at IS NULL
             AND db.fulfillment_status <> 'cancelled'
             AND ${expAuthPred}
           LIMIT ${maxExpenseNodes}`,
          expDiscoverParams,
        )
        .then((r) => r.rows),
    ])
    for (const r of [...contractBatchCostRows, ...contractLineCostRows]) {
      if (expenseTargetIds.size >= maxExpenseNodes) break
      expenseTargetIds.add(String(r.cost_item_id))
    }
  }

  if (input.visibleContractIds.length > 0 && tables.hasOtherCostContracts) {
    const cIds = input.visibleContractIds.slice(0, maxContractNodes)
    const cPh = cIds.map((_, i) => `$${i + 1}`).join(', ')
    const directContractCostRows = (
      await client.query<QueryResultRow & { cost_item_id: string }>(
        `SELECT cost_item_id FROM public.other_cost_contracts WHERE folio_contract_id IN (${cPh}) LIMIT ${maxExpenseNodes}`,
        cIds,
      )
    ).rows
    const legalContractCostRows = tables.hasLegalContracts
      ? (
          await client.query<QueryResultRow & { cost_item_id: string }>(
            `SELECT occ.cost_item_id
             FROM public.other_cost_contracts occ
             JOIN public.legal_contracts lc ON lc.id = occ.legal_contract_id
             WHERE lc.folio_contract_id IN (${cPh})
             LIMIT ${maxExpenseNodes}`,
            cIds,
          )
        ).rows
      : []
    for (const r of [...directContractCostRows, ...legalContractCostRows]) {
      if (expenseTargetIds.size >= maxExpenseNodes) break
      expenseTargetIds.add(String(r.cost_item_id))
    }
  }

  return expenseTargetIds
}

export async function loadLineageOtherCostDetails(
  client: Queryable,
  costItemIds: ReadonlyArray<string>,
  tables: Pick<
    LineagePublicTablesAvailability,
    'hasOtherCostEntries' | 'hasOtherCostAllocs' | 'hasOtherCostContracts' | 'hasLegalContracts' | 'hasTradeDeals'
  >,
): Promise<{
  items: LineageOtherCostDetailItem[]
  entryTypes: Array<{ costItemId: string; entryType: string }>
  allocs: LineageOtherCostAllocDetail[]
  contracts: LineageOtherCostContractDetail[]
}> {
  if (costItemIds.length === 0) {
    return { items: [], entryTypes: [], allocs: [], contracts: [] }
  }
  const itemCols = await safeCoreTableColumns(client, 'public', 'other_cost_items')
  const hasDeletedCol = itemCols.has('deleted_at')
  const eIds = [...costItemIds]
  const ePh = eIds.map((_, i) => `$${i + 1}`).join(', ')

  // Strictly zero-amount SQL projection: NEVER select currency, gross_amount, external_shared_amount, or allocated_amount!
  const [expRows, entryTypeRows, expAllocRows, expContractRows] = await Promise.all([
    client
      .query<QueryResultRow>(
        `SELECT oci.id,
                ${itemCols.has('code') ? 'oci.code' : 'NULL::text AS code'},
                oci.cost_type, oci.label,
                ${itemCols.has('allocation_scope') ? 'oci.allocation_scope' : `'contract_only'::text AS allocation_scope`},
                ${itemCols.has('allocation_basis') ? 'oci.allocation_basis' : 'NULL::text AS allocation_basis'},
                ${itemCols.has('borne_by') ? 'oci.borne_by' : `'company'::text AS borne_by`},
                ${itemCols.has('legacy_vehicle_group_id') ? 'oci.legacy_vehicle_group_id' : 'NULL::text AS legacy_vehicle_group_id'},
                oci.deal_id, oci.contract_id,
                ${tables.hasTradeDeals ? 'td.code AS deal_code, td.name AS deal_name, td.customer_group_id AS deal_customer_group_id' : 'NULL::text AS deal_code, NULL::text AS deal_name, NULL::text AS deal_customer_group_id'}
         FROM public.other_cost_items oci
         ${tables.hasTradeDeals ? 'LEFT JOIN public.trade_deals td ON td.id = oci.deal_id' : ''}
         WHERE oci.id IN (${ePh}) ${hasDeletedCol ? 'AND oci.deleted_at IS NULL' : ''}
         ORDER BY oci.created_at DESC`,
        eIds,
      )
      .then((r) => r.rows),
    tables.hasOtherCostEntries
      ? client
          .query<QueryResultRow & { cost_item_id: string; entry_type: string }>(
            `SELECT DISTINCT cost_item_id, entry_type FROM public.other_cost_entries WHERE cost_item_id IN (${ePh})`,
            eIds,
          )
          .then((r) => r.rows)
      : Promise.resolve([]),
    tables.hasOtherCostAllocs
      ? client
          .query<QueryResultRow>(
            `SELECT a.cost_item_id, a.dispatch_batch_id, a.fulfillment_line_id,
                    a.weight_ton, a.weight_source, a.is_manual_override,
                    COALESCE(db1.id, db2.id) AS resolved_batch_id,
                    COALESCE(db1.code, db2.code) AS batch_code,
                    COALESCE(db1.customer_group_id, db2.customer_group_id) AS customer_group_id,
                    COALESCE(db1.deleted_at, db2.deleted_at) AS batch_deleted_at
             FROM public.other_cost_order_allocations a
             LEFT JOIN pacta.dispatch_batches db1 ON db1.id = a.dispatch_batch_id
             LEFT JOIN pacta.fulfillment_lines fl ON fl.id = a.fulfillment_line_id
             LEFT JOIN pacta.dispatch_batches db2 ON db2.id = fl.dispatch_batch_id
             WHERE a.cost_item_id IN (${ePh})
             ORDER BY a.id ASC`,
            eIds,
          )
          .then((r) => r.rows)
      : Promise.resolve([]),
    tables.hasOtherCostContracts
      ? client
          .query<QueryResultRow>(
            tables.hasLegalContracts
              ? `SELECT occ.cost_item_id,
                        COALESCE(occ.folio_contract_id, lc.folio_contract_id) AS resolved_contract_id,
                        fc.customer_group_id, fc.contract_kind
                 FROM public.other_cost_contracts occ
                 LEFT JOIN public.legal_contracts lc ON lc.id = occ.legal_contract_id
                 LEFT JOIN folio.contracts fc ON fc.id = COALESCE(occ.folio_contract_id, lc.folio_contract_id)
                 WHERE occ.cost_item_id IN (${ePh})`
              : `SELECT occ.cost_item_id,
                        occ.folio_contract_id AS resolved_contract_id,
                        fc.customer_group_id, fc.contract_kind
                 FROM public.other_cost_contracts occ
                 LEFT JOIN folio.contracts fc ON fc.id = occ.folio_contract_id
                 WHERE occ.cost_item_id IN (${ePh})`,
            eIds,
          )
          .then((r) => r.rows)
      : Promise.resolve([]),
  ])

  return {
    items: expRows.map((row) => ({
      id: String(row.id),
      code: row.code ? String(row.code) : null,
      costType: String(row.cost_type ?? 'other'),
      label: String(row.label ?? ''),
      allocationScope: String(row.allocation_scope ?? 'contract_only'),
      allocationBasis: row.allocation_basis ? String(row.allocation_basis) : null,
      borneBy: String(row.borne_by ?? 'company'),
      legacyVehicleGroupId: row.legacy_vehicle_group_id ? String(row.legacy_vehicle_group_id) : null,
      dealId: row.deal_id ? String(row.deal_id) : null,
      contractId: row.contract_id ? String(row.contract_id) : null,
      dealCode: row.deal_code ? String(row.deal_code) : null,
      dealName: row.deal_name ? String(row.deal_name) : null,
      dealCustomerGroupId: row.deal_customer_group_id ? String(row.deal_customer_group_id) : null,
    })),
    entryTypes: entryTypeRows.map((et) => ({
      costItemId: String(et.cost_item_id),
      entryType: String(et.entry_type),
    })),
    allocs: expAllocRows.map((a) => ({
      costItemId: String(a.cost_item_id),
      dispatchBatchId: a.dispatch_batch_id ? String(a.dispatch_batch_id) : null,
      fulfillmentLineId: a.fulfillment_line_id ? String(a.fulfillment_line_id) : null,
      weightTon: a.weight_ton ?? null,
      weightSource: a.weight_source ? String(a.weight_source) : null,
      isManualOverride: Boolean(a.is_manual_override),
      resolvedBatchId: a.resolved_batch_id ? String(a.resolved_batch_id) : null,
      batchCode: a.batch_code ? String(a.batch_code) : null,
      customerGroupId: a.customer_group_id ? String(a.customer_group_id) : null,
      batchDeletedAt: a.batch_deleted_at ?? null,
    })),
    contracts: expContractRows.map((c) => ({
      costItemId: String(c.cost_item_id),
      resolvedContractId: c.resolved_contract_id ? String(c.resolved_contract_id) : null,
      customerGroupId: c.customer_group_id ? String(c.customer_group_id) : null,
      contractKind: c.contract_kind ? String(c.contract_kind) : null,
    })),
  }
}

export async function loadLineageContractDeals(
  client: Queryable,
  folioContractIds: ReadonlyArray<string>,
  tables: Pick<LineagePublicTablesAvailability, 'hasLegalContracts' | 'hasTradeDeals'>,
): Promise<LineageContractDealLink[]> {
  if (!tables.hasLegalContracts || !tables.hasTradeDeals || folioContractIds.length === 0) {
    return []
  }
  const unique = [...new Set(folioContractIds.filter((id) => id.trim().length > 0))]
  if (unique.length === 0) return []
  const ph = unique.map((_, i) => `$${i + 1}`).join(', ')
  const rows = await client
    .query<QueryResultRow>(
      `SELECT lc.folio_contract_id, td.id AS deal_id, td.code AS deal_code, td.name AS deal_name, td.customer_group_id AS deal_customer_group_id
       FROM public.legal_contracts lc
       JOIN public.trade_deals td ON td.id = lc.deal_id
       WHERE lc.folio_contract_id IN (${ph})
         AND lc.deal_id IS NOT NULL`,
      unique,
    )
    .then((r) => r.rows)
    .catch((err) => {
      if (isMissingRelationOrSchemaError(err)) return []
      throw err
    })
  return rows.map((r) => ({
    folioContractId: String(r.folio_contract_id),
    dealId: String(r.deal_id),
    dealCode: r.deal_code ? String(r.deal_code) : null,
    dealName: r.deal_name ? String(r.deal_name) : null,
    dealCustomerGroupId: r.deal_customer_group_id ? String(r.deal_customer_group_id) : null,
  }))
}
