import { badRequest, notFound } from '../../shared/errors.js'
import { createId } from '../../shared/ids.js'
import type { Queryable } from '../../shared/types.js'
import { logOperation } from '../operationLog/operationLogService.js'
import { assertNoBlockingBinding } from './folioExistingBinding.js'
import { purgeLegacySoftDeletedOperationalRows, statusValue, warehouseText, withTransaction } from './masterDataShared.js'

const ownedWarehouseType = '普通仓库'

const internalUnpartitionedRegion = '未分区'

function warehouseNameFromPort(portName: unknown): string {
  const port = String(portName ?? '').trim().replace(/港口$/, '')
  if (!port) return '未设置仓'
  return port.endsWith('仓') ? port : `${port}仓`
}

export async function assertWarehouseActive(pool: Queryable, warehouseId: string): Promise<void> {
  if ((await pool.query('select 1 from folio_intake_sources where source_table=$1 and source_id=$2 and business_ready=false', ['warehouses', warehouseId])).rowCount) badRequest('该共同资料尚缺业务配置，不能用于新业务')
  const availability = await pool.query<{ availability: string }>('select availability from folio_source_availability where source_table=$1 and source_id=$2', ['warehouses', warehouseId])
  if (availability.rows[0]?.availability === 'archived') badRequest('该仓库已在 Folio 归档，不能用于新业务')
  await assertNoBlockingBinding(pool, 'warehouses', warehouseId, '该仓库正在登记 Folio 资料，完成前不能用于业务')
  const result = await pool.query("select 1 from warehouses where id = $1 and status = 'active'", [warehouseId])
  if (result.rowCount === 0) {
    badRequest('仓库已停用')
  }
}

export async function createWarehouse(pool: Queryable, userId: string | undefined, input: Record<string, unknown>) {
  const id = String(input.id || createId('WH'))
  const portName = input.portName == null ? '' : String(input.portName)
  const warehouseName = warehouseText(input.warehouseName ?? (portName.trim() ? warehouseNameFromPort(portName) : ''), '仓库名称')
  const payload = {
    id,
    warehouseCode: warehouseText(input.warehouseCode || id, '仓库编号'),
    warehouseName,
    portName,
    region: String(input.region ?? internalUnpartitionedRegion),
    // Folio selection may establish a stable warehouse identity before a
    // Stoka-only warehouse type has been decided. An explicit empty value is
    // preserved; old callers that omit it retain the historical default.
    warehouseType: input.warehouseType === '' ? '' : warehouseText(input.warehouseType ?? ownedWarehouseType, '仓库类型', 50),
    status: statusValue(input.status),
  }
  await pool.query(
    `insert into warehouses
      (id, warehouse_code, warehouse_name, port_name, region, warehouse_type, status)
     values ($1, $2, $3, $4, $5, $6, $7)`,
    [
      payload.id,
      payload.warehouseCode,
      payload.warehouseName,
      payload.portName,
      payload.region,
      payload.warehouseType,
      payload.status,
    ],
  )
  await logOperation(pool, { userId, actionType: 'create', objectType: 'warehouse', objectId: id, newValue: payload })
  return payload
}

export async function updateWarehouse(
  pool: Queryable,
  userId: string | undefined,
  id: string,
  input: Record<string, unknown>,
  folioAudit?: { service: 'folio'; sourceId: string; fieldRecords: Record<string, string> },
) {
  const current = await pool.query<Record<string, string>>('select * from warehouses where id = $1 for update', [id])
  const oldValue = current.rows[0]
  if (!oldValue) notFound('仓库不存在')
  const portName = String(input.portName ?? oldValue.port_name)
  const payload = {
    id,
    warehouseCode: warehouseText(input.warehouseCode ?? oldValue.warehouse_code, '仓库编号'),
    warehouseName: warehouseText(input.warehouseName ?? oldValue.warehouse_name, '仓库名称'),
    portName,
    region: String(input.region ?? oldValue.region ?? internalUnpartitionedRegion),
    warehouseType: warehouseText(input.warehouseType ?? oldValue.warehouse_type, '仓库类型', 50),
    status: statusValue(input.status, String(oldValue.status)),
  }
  await pool.query(
    `update warehouses
     set warehouse_code = $2,
         warehouse_name = $3,
         port_name = $4,
         region = $5,
         warehouse_type = $6,
         status = $7,
         updated_at = now()
     where id = $1`,
    [
      payload.id,
      payload.warehouseCode,
      payload.warehouseName,
      payload.portName,
      payload.region,
      payload.warehouseType,
      payload.status,
    ],
  )
  await logOperation(pool, folioAudit ? {
    userId, actionType: 'folio_projection', objectType: 'warehouse', objectId: id,
    newValue: folioAudit, reason: 'Folio 共同资料投影',
  } : {
    userId,
    actionType: 'update',
    objectType: 'warehouse',
    objectId: id,
    oldValue,
    newValue: payload,
  })
  return payload
}


/** Updates Stoka-only warehouse configuration without replaying Folio fields. */
export async function updateWarehouseBusinessSettings(pool: Queryable, userId: string | undefined, id: string, input: Record<string, unknown>) {
  const current = await pool.query<Record<string, unknown>>('select port_name,warehouse_type from warehouses where id=$1 for update', [id])
  const row = current.rows[0]
  if (!row) notFound('仓库不存在')
  const portName = input.portName === undefined ? warehouseText(row.port_name, '港口', 120) : warehouseText(input.portName, '港口', 120)
  const warehouseType = input.warehouseType === undefined ? String(row.warehouse_type) : warehouseText(input.warehouseType, '仓库类型', 50)
  await pool.query('update warehouses set port_name=$2,warehouse_type=$3,updated_at=now() where id=$1', [id, portName, warehouseType])
  const result = { id, portName, warehouseType }
  await logOperation(pool, { userId, actionType: 'update_business_settings', objectType: 'warehouse', objectId: id, oldValue: row, newValue: result })
  return result
}

export async function deleteWarehouse(pool: Queryable, userId: string | undefined, id: string) {
  return withTransaction(pool, async (client) => {
    await purgeLegacySoftDeletedOperationalRows(client)
    const current = await client.query<Record<string, unknown>>('select * from warehouses where id = $1', [id])
    const oldValue = current.rows[0]
    if (!oldValue) notFound('仓库不存在')

    const usage = await client.query<{
      customer_plan_count: number
      actual_pickup_count: number
      inventory_count: number
      shipment_count: number
    }>(
      `select
         (select count(*)::int from customer_plan_splits where warehouse_id = $1) as customer_plan_count,
         (select count(*)::int from actual_pickups where warehouse_id = $1 and status not in ('cancelled', 'deleted')) as actual_pickup_count,
         (select count(*)::int from inventories where warehouse_id = $1) as inventory_count,
         ((select count(*)::int from shipments where target_warehouse_id = $1 and status not in ('cancelled', 'deleted')) + (select count(*)::int from shipment_schedule_lines where target_warehouse_id = $1)) as shipment_count`,
      [id],
    )
    const counts = usage.rows[0]
    const blockers = [
      ['客户计划', counts.customer_plan_count],
      ['客户订单', counts.actual_pickup_count],
      ['库存', counts.inventory_count],
      ['船期安排', counts.shipment_count],
    ].filter(([, count]) => Number(count) > 0)
    if (blockers.length > 0) {
      badRequest(`仓库已有业务记录，不能彻底删除：${blockers.map(([label, count]) => `${label}${count}条`).join('、')}`)
    }

    const removed = {
      coverageCells: (await client.query('delete from coverage_period_cells where warehouse_id = $1', [id])).rowCount ?? 0,
      warehouseReplenishmentRequirements: (await client.query(
        'delete from warehouse_replenishment_requirements where warehouse_id = $1',
        [id],
      )).rowCount ?? 0,
      inventorySnapshots: (await client.query('delete from inventory_snapshots where warehouse_id = $1', [id])).rowCount ?? 0,
      alerts: (await client.query('delete from alerts where warehouse_id = $1', [id])).rowCount ?? 0,
      allocations: (await client.query('delete from allocations where source_warehouse_id = $1', [id])).rowCount ?? 0,
      shortages: (await client.query('delete from shortages where affected_warehouse_id = $1 or warehouse_id = $1', [id])).rowCount ?? 0,
      splitTemplateLines: (await client.query('delete from customer_plan_split_template_lines where warehouse_id = $1', [id])).rowCount ?? 0,
      warehouses: (await client.query('delete from warehouses where id = $1', [id])).rowCount ?? 0,
    }

    await logOperation(client, {
      userId,
      actionType: 'delete',
      objectType: 'warehouse',
      objectId: id,
      newValue: { id, deleted: true, removed },
    })
    return { id, deleted: true, removed }
  })
}
