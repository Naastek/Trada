import { randomUUID } from 'node:crypto'
import { ensurePactaCoreSchema, nextPactaCode, type Queryable as CoreDbQueryable } from '@trada/core-db'
import { dateOnly, stokaBusinessDate } from '../../shared/dates.js'
import { toNumber } from '../../shared/numbers.js'
import { isTransactionCapablePool } from '../../shared/transactions.js'
import type { Queryable } from '../../shared/types.js'

export interface LegacyPickupMigrationSummary {
  dryRun: boolean
  scanned: number
  migrated: number
  skippedAlreadyMigrated: number
  skippedMissingFolioBinding: number
  missingBindings: Array<{ pickupId: string; reason: string }>
}

const LEGACY_EXPORT_KEY_PREFIX = 'stoka-legacy-pickup:'

async function withTransaction<T>(pool: Queryable, work: (client: Queryable) => Promise<T>) {
  if (!isTransactionCapablePool(pool)) return work(pool)
  const client = await pool.connect()
  try {
    await client.query('begin')
    const result = await work(client)
    await client.query('commit')
    return result
  } catch (error) {
    await client.query('rollback')
    throw error
  } finally {
    client.release()
  }
}

/**
 * Idempotently migrates active posted rows from `stoka.actual_pickups` into
 * Core PostgreSQL `pacta.dispatch_batches` + `pacta.fulfillment_lines`.
 *
 * Uses `source_export_key = 'stoka-legacy-pickup:' || actual_pickups.id` so
 * re-running is a complete no-op and never double-counts orders.
 */
export async function migrateStokaActualPickupsToPacta(
  pool: Queryable,
  options: { dryRun?: boolean; actorAuthUserId?: string; today?: string } = {},
): Promise<LegacyPickupMigrationSummary> {
  const dryRun = options.dryRun === true
  const today = options.today ?? stokaBusinessDate()

  return withTransaction(pool, async (client) => {
    if (!dryRun) {
      await ensurePactaCoreSchema(client as unknown as CoreDbQueryable)
    }

    const pickups = (
      await client.query<{
        id: string
        customer_id: string
        warehouse_id: string
        product_id: string
        arrival_date: unknown
        qty_ton: string
        box_qty: number
        remark: string | null
        warehouse_name: string | null
        package_unit: string | null
        box_weight_kg: string | null
      }>(
        `select ap.id, ap.customer_id, ap.warehouse_id, ap.product_id,
                to_char(ap.arrival_date, 'YYYY-MM-DD') as arrival_date,
                ap.qty_ton, ap.box_qty, ap.remark,
                w.warehouse_name, p.package_unit, p.box_weight_kg
         from actual_pickups ap
         left join warehouses w on w.id = ap.warehouse_id
         left join products p on p.id = ap.product_id
         where ap.status = 'posted'
         order by ap.arrival_date asc nulls last, ap.id asc`,
      )
    ).rows

    const [bindingsRes, folioRecordsRes, existingBatchesRes] = await Promise.all([
      client
        .query<{ source_table: string; source_id: string; folio_record_id: string }>(
          `select source_table, source_id, folio_record_id
           from folio_source_bindings
           where source_table in ('customers', 'products', 'warehouses')`,
        )
        .catch(() => ({ rows: [] as Array<{ source_table: string; source_id: string; folio_record_id: string }> })),
      client
        .query<{ id: string; kind: string }>(`select id, kind from folio.records where kind in ('groups', 'products', 'locations')`)
        .catch(() => ({ rows: [] as Array<{ id: string; kind: string }> })),
      client
        .query<{ source_export_key: string }>(
          `select source_export_key from pacta.dispatch_batches where source_export_key like $1`,
          [`${LEGACY_EXPORT_KEY_PREFIX}%`],
        )
        .catch(() => ({ rows: [] as Array<{ source_export_key: string }> })),
    ])

    const folioByKind = {
      groups: new Set<string>(),
      products: new Set<string>(),
      locations: new Set<string>(),
    }
    for (const r of folioRecordsRes.rows) {
      if (r.kind === 'groups') folioByKind.groups.add(r.id)
      else if (r.kind === 'products') folioByKind.products.add(r.id)
      else if (r.kind === 'locations') folioByKind.locations.add(r.id)
    }

    const customerToFolio = new Map<string, string>()
    const productToFolio = new Map<string, string>()
    const warehouseToFolio = new Map<string, string>()
    for (const b of bindingsRes.rows) {
      if (b.source_table === 'customers') customerToFolio.set(b.source_id, b.folio_record_id)
      else if (b.source_table === 'products') productToFolio.set(b.source_id, b.folio_record_id)
      else if (b.source_table === 'warehouses') warehouseToFolio.set(b.source_id, b.folio_record_id)
    }

    const existingKeys = new Set(existingBatchesRes.rows.map((r) => r.source_export_key))
    const summary: LegacyPickupMigrationSummary = {
      dryRun,
      scanned: pickups.length,
      migrated: 0,
      skippedAlreadyMigrated: 0,
      skippedMissingFolioBinding: 0,
      missingBindings: [],
    }

    for (const pickup of pickups) {
      const exportKey = `${LEGACY_EXPORT_KEY_PREFIX}${pickup.id}`
      if (existingKeys.has(exportKey)) {
        summary.skippedAlreadyMigrated += 1
        continue
      }

      const folioCustomerGroupId =
        customerToFolio.get(pickup.customer_id) ??
        (folioByKind.groups.has(pickup.customer_id) ? pickup.customer_id : null)
      const folioProductId =
        productToFolio.get(pickup.product_id) ??
        (folioByKind.products.has(pickup.product_id) ? pickup.product_id : null)
      const folioWarehouseId =
        warehouseToFolio.get(pickup.warehouse_id) ??
        (folioByKind.locations.has(pickup.warehouse_id) ? pickup.warehouse_id : null)

      const missingParts: string[] = []
      if (!folioCustomerGroupId) missingParts.push(`customer:${pickup.customer_id}`)
      if (!folioProductId) missingParts.push(`product:${pickup.product_id}`)
      if (!folioWarehouseId) missingParts.push(`warehouse:${pickup.warehouse_id}`)

      if (missingParts.length > 0) {
        summary.skippedMissingFolioBinding += 1
        summary.missingBindings.push({ pickupId: pickup.id, reason: missingParts.join(', ') })
        continue
      }

      if (!dryRun) {
        const arrivalDate = pickup.arrival_date == null ? null : dateOnly(pickup.arrival_date)
        const isHistorical = arrivalDate !== null && arrivalDate < today
        const batchId = randomUUID()
        const batchCode = await nextPactaCode(client as unknown as CoreDbQueryable, 'batches')
        const qtyTon = toNumber(pickup.qty_ton)
        const boxQty = Number(pickup.box_qty)
        const unitWeightKg = pickup.box_weight_kg == null ? null : toNumber(pickup.box_weight_kg)

        await client.query(
          `insert into pacta.dispatch_batches (
            id, code, source_kind, source_export_key, export_revision,
            business_type, attribution_status, attribution_reason, fulfillment_status,
            customer_group_id, ship_from_warehouse_id, ship_from_warehouse_kind, ship_from_warehouse_raw,
            order_date, pickup_date, shipping_date, arrival_date, actual_received_date,
            notes, created_by_auth_user_id, updated_by_auth_user_id
          ) values (
            $1, $2, 'historical_import', $3, 1,
            'normal_trade', 'uncontracted_confirmed', '从 Stoka 历史订单幂等迁入', $4,
            $5, $6, 'xsy_port_warehouse', $7,
            $8, $8, $8, $8, $9,
            $10, $11, $11
          )`,
          [
            batchId,
            batchCode,
            exportKey,
            isHistorical ? 'received' : 'dispatched',
            folioCustomerGroupId,
            folioWarehouseId,
            pickup.warehouse_name ?? null,
            arrivalDate,
            isHistorical ? arrivalDate : null,
            pickup.remark ?? null,
            options.actorAuthUserId ?? null,
          ],
        )

        await client.query(
          `insert into pacta.fulfillment_lines (
            id, dispatch_batch_id, vehicle_group_id, line_no, product_id, package_unit, unit_weight_kg,
            ordered_box_qty, ordered_qty_ton, pickup_box_qty, pickup_qty_ton, pickup_status,
            received_box_qty, received_qty_ton, receipt_status
          ) values (
            $1, $2, null, 1, $3, $4, $5,
            $6, $7, $6, $7, 'picked_up',
            $8, $9, $10
          )`,
          [
            randomUUID(),
            batchId,
            folioProductId,
            pickup.package_unit || '箱',
            unitWeightKg,
            boxQty,
            qtyTon,
            isHistorical ? boxQty : null,
            isHistorical ? qtyTon : null,
            isHistorical ? 'received' : 'pending_receipt',
          ],
        )
      }

      existingKeys.add(exportKey)
      summary.migrated += 1
    }

    return summary
  })
}
