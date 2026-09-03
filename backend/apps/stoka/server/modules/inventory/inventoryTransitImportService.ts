import { createHash, createHmac, timingSafeEqual } from 'node:crypto'
import { env } from '../../env.js'
import { badRequest, badRequestWithDetails } from '../../shared/errors.js'
import type { Queryable } from '../../shared/types.js'
import { logOperation } from '../operationLog/operationLogService.js'
import { previewWeeklyShipmentSchedule, confirmWeeklyShipmentSchedule } from '../shipment/shipmentWeeklyScheduleService.js'
import { getInventoryImportTemplate, normalizeWarehouseSourceValue } from './inventoryImportTemplateService.js'
import { previewInventoryImport, confirmInventoryImport } from './inventoryXlsxService.js'
import { lockInventoryBucket } from './inventoryService.js'

type Options = { templateId?: unknown; snapshotDate?: unknown; scheduleYear?: unknown; confirmationToken?: unknown }
type StockKey = { warehouseId: string; productId: string }
type Receipt = { stockToken: string; transitToken: string; revisionDigest: string; keys: StockKey[] }

function receiptSignature(payload: string) {
  return createHmac('sha256', env.SESSION_SECRET).update(`stoka.inventory-transit.v1:${payload}`).digest('base64url')
}

function encodeReceipt(receipt: Receipt) {
  const payload = Buffer.from(JSON.stringify(receipt)).toString('base64url')
  return `${payload}.${receiptSignature(payload)}`
}

function decodeReceipt(value: unknown): Receipt {
  if (typeof value !== 'string') badRequest('请先完成库存与在途统一预检，再确认同时更新')
  const [payload, signature, extra] = value.split('.')
  if (!payload || !signature || extra || signature.length !== 43) badRequest('统一导入预检已失效，请重新预检')
  const expected = Buffer.from(receiptSignature(payload))
  const supplied = Buffer.from(signature)
  if (supplied.length !== expected.length || !timingSafeEqual(expected, supplied)) badRequest('统一导入预检已失效，请重新预检')
  try { return JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Receipt } catch { badRequest('统一导入预检格式不正确') }
}

async function stockRevision(pool: Queryable, keys: StockKey[], snapshotDate: string) {
  const states: unknown[] = []
  for (const key of keys) {
    const result = await pool.query<Record<string, unknown>>(
      `select id, warehouse_id, product_id, on_hand_qty_ton, allocated_qty_ton, frozen_qty_ton,
              safety_stock_qty_ton, status, update_time, to_char(balance_date, 'YYYY-MM-DD') as balance_date
       from inventories where warehouse_id = $1 and product_id = $2 order by id`,
      [key.warehouseId, key.productId],
    )
    if (result.rows.some((row) => typeof row.balance_date === 'string' && row.balance_date > snapshotDate)) {
      badRequest('部分库存已有更新日期的数据，不能用较早报表覆盖，请核对更新日期')
    }
    states.push({ ...key, rows: result.rows })
  }
  return createHash('sha256').update(JSON.stringify(states)).digest('hex')
}

async function jointTemplate(pool: Queryable, options: Options) {
  if (typeof options.templateId !== 'string' || !options.templateId.trim()) badRequest('请选择库存与在途模板')
  const template = await getInventoryImportTemplate(pool, options.templateId.trim())
  if (template.warehouseColumn !== 'B' || template.quantityColumn !== 'C' || template.dataStartRow !== 3
    || template.quantityUnit !== 'ton' || template.totalRowPolicy !== 'ignore') {
    badRequest('库存与在途统一导入要求 B 列仓库、C 列库存、D 列起周数、第 3 行开始、单位吨并忽略合计行，请选择对应模板')
  }
  return template
}

export async function previewInventoryTransitImport(pool: Queryable, actorId: string | undefined, file: Buffer, options: Options) {
  const template = await jointTemplate(pool, options)
  // The weekly parser validates the shared date/year before either receipt can
  // authorize a mutation. Both receipts bind the same actor, file and template.
  const transit = await previewWeeklyShipmentSchedule(pool, actorId, file, options)
  const inventory = await previewInventoryImport(pool, actorId, file, {
    templateId: template.id, balanceDate: options.snapshotDate,
  })
  const errors = [
    ...inventory.errors.map((error) => ({ ...error, dataType: 'inventory' as const, column: 'C' })),
    ...transit.errors.map((error) => ({ ...error, dataType: 'transit' as const })),
  ]
  const inventoryMillis = inventory.rows.reduce((sum, row) => sum + Math.round(Number(row.quantityTon ?? 0) * 1000), 0)
  const keys = inventory.rows.map((row): StockKey => ({
    warehouseId: template.warehouseMappings[normalizeWarehouseSourceValue(row.sourceWarehouseValue)]!,
    productId: template.sheetProductMappings[row.sheetName!],
  })).sort((a, b) => a.warehouseId.localeCompare(b.warehouseId, 'en') || a.productId.localeCompare(b.productId, 'en'))
  const revisionDigest = errors.length ? '' : await stockRevision(pool, keys, transit.snapshotDate)
  return {
    summary: {
      totalRows: inventory.summary.totalRows, updateRows: inventory.summary.updateRows,
      arrivalRows: transit.summary.arrivalRows, zeroRows: inventory.summary.zeroRows,
      zeroCells: transit.summary.zeroCells, errorRows: errors.length, replacedRows: transit.summary.replacedRows,
      totalInventoryTon: (inventoryMillis / 1000).toFixed(3), totalTransitTon: transit.summary.totalQuantityTon,
    },
    inventoryRows: inventory.rows, transitRows: transit.rows, errors,
    snapshotDate: transit.snapshotDate, scheduleYear: transit.scheduleYear, templateName: template.name,
    ...(!errors.length && inventory.confirmationToken && 'confirmationToken' in transit && transit.confirmationToken
      ? { confirmationToken: encodeReceipt({ stockToken: inventory.confirmationToken, transitToken: transit.confirmationToken, revisionDigest, keys }) } : {}),
  }
}

/** Called inside withAutomaticCalculation: stock, future supply, receipts, audit
 * and calculation either commit together or are all rolled back. */
export async function confirmInventoryTransitImport(client: Queryable, actorId: string | undefined, file: Buffer, options: Options) {
  await jointTemplate(client, options)
  const receipt = decodeReceipt(options.confirmationToken)
  for (const key of receipt.keys) await lockInventoryBucket(client, key.warehouseId, key.productId)
  const revisionDigest = await stockRevision(client, receipt.keys, String(options.snapshotDate))
  if (revisionDigest !== receipt.revisionDigest) badRequest('预检后库存已更新，请重新预检库存与在途文件')
  // Confirm future supply first; a stale snapshot or invalid year cannot advance
  // the stock balance. A later stock failure rolls back this snapshot as well.
  const transit = await confirmWeeklyShipmentSchedule(client, actorId, file, {
    ...options, confirmationToken: receipt.transitToken,
  })
  const inventory = await confirmInventoryImport(client, actorId, file, {
    templateId: options.templateId, balanceDate: options.snapshotDate, confirmationToken: receipt.stockToken,
  })
  if (!inventory.rows.length) badRequestWithDetails('库存与在途文件没有可更新的库存行', {})
  await logOperation(client, {
    userId: actorId, actionType: 'inventory_transit_import', objectType: 'shipment_schedule_snapshot', objectId: transit.snapshotId,
    newValue: { snapshotId: transit.snapshotId, inventoryRows: inventory.rows.length, transitRows: transit.importedRows,
      snapshotDate: options.snapshotDate, templateId: options.templateId },
  })
  return { inventory, transit }
}
