import { logOperation } from '../operationLog/operationLogService.js'
import { upsertInventory } from '../inventory/inventoryService.js'
import { createHash, randomBytes } from 'node:crypto'
import type { Queryable } from '../../shared/types.js'
import { isTransactionCapablePool } from '../../shared/transactions.js'
import { badRequest, badRequestWithDetails } from '../../shared/errors.js'
import { toFixedTon } from '../../shared/numbers.js'
import type { InventoryImportTemplate } from '../inventory/inventoryImportTemplateService.js'
import { lockInventoryBucket } from '../inventory/inventoryService.js'
import { parseInventoryTemplateWorkbook, persistParsedInventory } from '../inventory/inventoryXlsxService.js'
import { currentSnapshotId, lockWeeklySnapshot, parseShipmentWorkbook, persistShipmentWorkbook } from '../shipment/shipmentWeeklyScheduleService.js'
import { olderShipmentSources, shipmentDateText } from '../shipment/shipmentSnapshotDates.js'
import { feishuWorkbookDigest, prepareFeishuInventoryWorkbook } from './feishuInventoryWorkbook.js'
import {
  feishuInventorySourceRulesDigest,
  getFeishuInventorySettings,
  loadFeishuInventoryContext,
  type FeishuInventoryRuntime,
} from './feishuInventorySettings.js'
import type { FeishuSheetsWorkbook } from './feishuSheetsClient.js'

const tokenTtlMs = 15 * 60 * 1000
function canonical(value: unknown): unknown {
  if (value instanceof Date) return value.toISOString()
  if (Array.isArray(value)) return value.map(canonical)
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b, 'en')).map(([k, v]) => [k, canonical(v)]))
  return value
}
function digest(value: unknown) { return createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex') }
function tokenHash(token: string) { return createHash('sha256').update(token).digest('hex') }
type Context = Awaited<ReturnType<typeof loadFeishuInventoryContext>>
type PreviewError = { sheetName: string; rowNumber?: number; dataType: 'inventory' | 'transit' | 'mapping' | 'date' | 'source'; message: string; sourceWarehouse?: string }

async function transaction<T>(pool: Queryable, work: (client: Queryable) => Promise<T>) {
  if (!isTransactionCapablePool(pool)) return work(pool)
  const client = await pool.connect()
  try {
    await client.query('begin')
    const result = await work(client)
    await client.query('commit')
    return result
  } catch (error) { await client.query('rollback'); throw error } finally { client.release() }
}

function assertJointTemplate(template: InventoryImportTemplate) {
  if (template.warehouseColumn !== 'B' || template.quantityColumn !== 'C' || template.dataStartRow !== 3 || template.quantityUnit !== 'ton' || !['ignore', 'include'].includes(template.totalRowPolicy)) {
    badRequest('飞书库存来源规则必须使用 B 列仓库、C 列库存、第 3 行开始和吨单位')
  }
}
function sameContext(a: Context, b: Context) {
  return a.settings.revision === b.settings.revision
    && a.settings.source_url === b.settings.source_url
    && feishuInventorySourceRulesDigest(a.sourceRules) === feishuInventorySourceRulesDigest(b.sourceRules)
    && a.credentialsDigest === b.credentialsDigest
}

/** Match the existing joint import's lock order: inventory buckets, then current
 * shipment snapshot. Include empty buckets so concurrent first inserts are safe. */
async function lockContext(client: Queryable, context: Context, runtime: FeishuInventoryRuntime) {
  const productIds = [...new Set(Object.values(context.template.sheetProductMappings))].sort()
  const activeWarehouses = await client.query("select id from warehouses where status = 'active' order by id")
  const warehouseIds = [...new Set(activeWarehouses.rows.map((row) => String(row.id)))].sort()
  const existing = await client.query('select warehouse_id, product_id from inventories order by warehouse_id, product_id')
  const bucketKeys = new Set(existing.rows.map((row) => `${row.warehouse_id}|${row.product_id}`))
  for (const warehouseId of warehouseIds) for (const productId of productIds) bucketKeys.add(`${warehouseId}|${productId}`)
  for (const key of [...bucketKeys].sort()) {
    const [warehouseId, productId] = key.split('|')
    await lockInventoryBucket(client, warehouseId, productId)
  }
  await lockWeeklySnapshot(client)
  await client.query('select id from feishu_inventory_settings where id = $1 for update', [context.settings.id])
  if (context.legacyTemplateId) {
    await client.query('select id from inventory_import_templates where id = $1 for update', [context.legacyTemplateId])
  }
  // Stored credentials can be changed independently of the inventory settings.
  await client.query('select id from feishu_bitable_settings for update')
  const latest = await loadFeishuInventoryContext(client, runtime)
  if (!sameContext(context, latest)) badRequest('读取期间来源或匹配设置已变化，请重新读取')
  for (const id of productIds) await client.query('select id from products where id = $1 for update', [id])
  for (const id of warehouseIds) await client.query('select id from warehouses where id = $1 for update', [id])
}

async function stockState(pool: Queryable) {
  // Missing/obsolete mappings participate in preview consistency too.
  const rows = await pool.query('select * from inventories order by id')
  const warehouses = await pool.query("select id from warehouses where status = 'active' order by id")
  return digest({ rows: rows.rows, warehouses: warehouses.rows })
}

async function readWorkbook(pool: Queryable, runtime: FeishuInventoryRuntime) {
  const context = await loadFeishuInventoryContext(pool, runtime)
  assertJointTemplate(context.template)
  try {
    const workbook = await context.client.readWorkbook(context.settings.source_url)
    const readAt = new Date().toISOString()
    await pool.query("update feishu_inventory_settings set document_title = $1, last_read_at = $2, last_read_status = 'success', last_read_error = null where id = $3 and revision = $4", [workbook.title, readAt, context.settings.id, context.settings.revision])
    return { context, workbook, readAt }
  } catch (error) {
    await pool.query("update feishu_inventory_settings set last_read_status = 'failed', last_read_error = $1 where id = $2 and revision = $3", ['飞书读取失败，请检查应用权限、来源链接后重试', context.settings.id, context.settings.revision])
    throw error
  }
}

async function parsePreview(pool: Queryable, context: Context, workbook: FeishuSheetsWorkbook, readAt: string) {
  const prepared = await prepareFeishuInventoryWorkbook(workbook, context.template)
  const errors: PreviewError[] = [...prepared.errors]
  const sources = prepared.sheetSources
  // Invalid source dates are reported as errors; placeholders are only parser
  // inputs for collecting additional errors and can never authorize a token.
  const minDate = sources.map((s) => s.transitDate).sort()[0] ?? '2000-01-01'
  const inventory = await parseInventoryTemplateWorkbook(pool, prepared.buffer, {
    templateId: context.template.id, balanceDate: minDate, sourceOnly: true,
    sheetDates: Object.fromEntries(sources.map((s) => [s.sheetName, s.inventoryDate!])),
  }, context.template)
  const transit = await parseShipmentWorkbook(pool, prepared.buffer, {
    templateId: context.template.id, snapshotDate: minDate, scheduleYear: sources[0]?.scheduleYear ?? 2000,
  }, sources, context.template)
  errors.push(...inventory.errors.map((e) => ({ sheetName: e.sheetName ?? '', rowNumber: e.rowNumber, dataType: 'inventory' as const, message: e.message, sourceWarehouse: e.sourceWarehouseValue })))
  errors.push(...transit.errors.map((e) => ({ sheetName: e.sheetName, rowNumber: e.rowNumber, dataType: 'transit' as const, message: e.message })))
  if (!inventory.parsedRows.length) errors.push({ sheetName: '', dataType: 'inventory', message: '没有可更新的库存行，请核对工作表和匹配设置' })
  const current = await currentSnapshotId(pool, true)
  for (const source of olderShipmentSources(sources, current?.id === context.settings.last_snapshot_id ? current : null)) errors.push({ sheetName: source.sheetName, dataType: 'date', message: '船期更新日期早于该产品当前生效日期，不能回退预测' })
  const inventoryRows = inventory.parsedRows.map((row) => {
    const previousDate = shipmentDateText(row.master.balance_date)
    if (previousDate && row.balanceDate && previousDate > row.balanceDate && row.master.update_source === 'feishu_sheets' && row.master.source_snapshot_id === context.settings.last_snapshot_id) errors.push({ sheetName: row.sheetName ?? '', rowNumber: row.rowNumber, dataType: 'date', message: '库存日期早于该仓库产品现有库存日期，不能覆盖较新库存' })
    const quantity = row.quantityTon ?? 0
    const previous = row.master.on_hand_qty_ton === null ? null : Number(row.master.on_hand_qty_ton)
    return { sheetName: row.sheetName ?? '', rowNumber: row.rowNumber, warehouseName: row.master.warehouse_name, productName: row.master.product_name,
      previousQuantityTon: previous === null ? null : toFixedTon(previous), quantityTon: toFixedTon(quantity), balanceDate: row.balanceDate!, previousBalanceDate: previousDate,
      changeTon: toFixedTon(quantity - (previous ?? 0)), status: previous === null ? 'new' as const : previous !== quantity || previousDate !== row.balanceDate ? 'changed' as const : 'unchanged' as const }
  })
  const presentKeys = new Set(inventory.parsedRows.map((row) => `${row.master.warehouse_id}|${row.master.product_id}`))
  const oldStock = await pool.query(`select i.*, w.warehouse_name, p.product_name from inventories i
    join warehouses w on w.id = i.warehouse_id join products p on p.id = i.product_id
    where i.status = 'normal' order by i.warehouse_id, i.product_id, i.id`)
  const removedInventoryRows = oldStock.rows.filter((row) => !presentKeys.has(`${row.warehouse_id}|${row.product_id}`) && row.update_source !== 'feishu_sheets_absent').map((row) => ({
    id: String(row.id), warehouseId: String(row.warehouse_id), productId: String(row.product_id),
    warehouseName: String(row.warehouse_name), productName: String(row.product_name),
    previousQuantityTon: toFixedTon(Number(row.on_hand_qty_ton)), previousBalanceDate: shipmentDateText(row.balance_date),
  }))
  const previousLines = await pool.query(`select line.*, p.product_name, w.warehouse_name from shipment_schedule_lines line
    join products p on p.id = line.product_id join warehouses w on w.id = line.target_warehouse_id where line.snapshot_id = $1`, [current?.id ?? null])
  function lineKey(p: string, w: string, y: number, week: number) { return `${p}|${w}|${y}|${week}` }
  const previousByKey = new Map(previousLines.rows.map((r) => [lineKey(r.product_id, r.target_warehouse_id, r.schedule_year, r.schedule_week), r]))
  const transitRows = transit.rows.map((row) => {
    const key = lineKey(row.productId, row.warehouseId, row.scheduleYear, row.scheduleWeek)
    const old = previousByKey.get(key)
    previousByKey.delete(key)
    const quantity = Number(row.quantityTon)
    return { sheetName: row.sheetName, rowNumber: row.rowNumber, warehouseName: row.warehouseName, productName: row.productName,
      scheduleYear: row.scheduleYear, scheduleWeek: row.scheduleWeek, availableDate: row.availableDate, quantityTon: row.quantityTon,
      previousQuantityTon: old ? toFixedTon(Number(old.quantity_ton)) : null, changeTon: toFixedTon(quantity - Number(old?.quantity_ton ?? 0)), status: !old ? 'new' as const : Number(old.quantity_ton) === quantity ? 'unchanged' as const : 'changed' as const }
  })
  const removedTransitRows = [...previousByKey.values()].map((row) => ({ sheetName: String(row.sheet_name), rowNumber: Number(row.row_number), warehouseName: String(row.warehouse_name), productName: String(row.product_name),
    scheduleYear: Number(row.schedule_year), scheduleWeek: Number(row.schedule_week), availableDate: shipmentDateText(row.available_date)!, quantityTon: '0.000', previousQuantityTon: toFixedTon(Number(row.quantity_ton)), changeTon: toFixedTon(-Number(row.quantity_ton)), status: 'changed' as const }))
  const sum = (rows: {quantityTon: string}[]) => toFixedTon(rows.reduce((n, row) => n + Math.round(Number(row.quantityTon) * 1000), 0) / 1000)
  const sheets = prepared.inspection.sheets.filter((sheet) => context.template.sheetProductMappings[sheet.sheetName]).map((sheet) => {
    const stockRows = inventoryRows.filter((row) => row.sheetName === sheet.sheetName)
    const arrivalRows = transitRows.filter((row) => row.sheetName === sheet.sheetName)
    const controls = prepared.transitControls.filter((control) => control.sheetName === sheet.sheetName)
    const control = controls[0]
    const importedTotalTon = sum(arrivalRows)
    const transitReconciliation = control ? {
      rowNumber: control.rowNumber, sourceTotalTon: control.sourceTotalTon, importedTotalTon,
      matches: controls.length === 1 && !errors.some((error) => error.sheetName === sheet.sheetName)
        && control.sourceTotalTon !== null && control.sourceTotalTon === importedTotalTon,
    } : null
    if (transitReconciliation && !transitReconciliation.matches) errors.push({
      sheetName: sheet.sheetName, rowNumber: control.rowNumber, dataType: 'transit',
      message: `在途复核未通过：源表 ${control.sourceTotalTon ?? '无效'} 吨，已识别明细 ${importedTotalTon} 吨；请核对复核量和全部在途明细后重新读取`,
    })
    return { sheetName: sheet.sheetName, productId: context.template.sheetProductMappings[sheet.sheetName], productName: stockRows[0]?.productName ?? arrivalRows[0]?.productName ?? sheet.sheetName,
      inventoryDate: sheet.inventoryDate, transitDate: sheet.transitDate, scheduleYear: sheet.scheduleYear,
      inventoryTotalTon: sum(stockRows), transitTotalTon: importedTotalTon, inventoryRows: stockRows.length, transitRows: arrivalRows.length, transitReconciliation }
  })
  const summary = { inventoryRows: inventoryRows.length, inventoryChangedRows: inventoryRows.filter((r) => r.status !== 'unchanged').length, inventoryZeroRows: inventoryRows.filter((r) => Number(r.quantityTon) === 0).length,
    transitRows: transitRows.length, transitTotalTon: sum(transitRows), inventoryTotalTon: sum(inventoryRows), removedTransitRows: removedTransitRows.length, removedInventoryRows: removedInventoryRows.length, errorCount: errors.length }
  const response = { sourceTitle: workbook.title, sourceUrl: workbook.sourceUrl, readAt, expiresAt: null as string | null, sourceRevision: workbook.revision, templateName: context.template.name,
    summary, sheets, inventoryRows, transitRows, removedTransitRows, removedInventoryRows, errors }
  return { response, inventory, transit, adapterFileSha256: createHash('sha256').update(prepared.buffer).digest('hex'), currentId: current?.id ?? null, inventoryDigest: await stockState(pool) }
}

export async function previewFeishuInventory(pool: Queryable, actorId: string | undefined, runtime: FeishuInventoryRuntime) {
  if (!actorId) badRequest('请重新登录后读取飞书数据')
  const { context, workbook, readAt } = await readWorkbook(pool, runtime)
  return transaction(pool, async (client) => {
    await lockContext(client, context, runtime)
    const parsed = await parsePreview(client, context, workbook, readAt)
    if (parsed.response.errors.length) return parsed.response
    const token = randomBytes(32).toString('base64url')
    const expiresAt = new Date(Date.now() + tokenTtlMs).toISOString()
    await client.query('delete from feishu_inventory_source_previews where expires_at <= now()')
    await client.query(`insert into feishu_inventory_source_previews
      (token_hash, actor_id, settings_revision, credentials_digest, source_sha256, source_revision,
       source_rules_digest, current_snapshot_id, inventory_digest, expires_at)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [tokenHash(token), actorId, context.settings.revision, context.credentialsDigest, feishuWorkbookDigest(workbook), workbook.revision,
      feishuInventorySourceRulesDigest(context.sourceRules), parsed.currentId, parsed.inventoryDigest, expiresAt])
    return { ...parsed.response, expiresAt, confirmationToken: token }
  })
}

/** Perform network I/O before opening the business mutation transaction. */
export async function prepareFeishuInventoryConfirmation(pool: Queryable, actorId: string | undefined, token: unknown, runtime: FeishuInventoryRuntime) {
  if (!actorId || typeof token !== 'string' || !/^[\w-]{43}$/.test(token)) badRequest('请先读取并预览本次飞书数据')
  const receipt = await pool.query('select * from feishu_inventory_source_previews where token_hash = $1 and actor_id = $2 and expires_at > now()', [tokenHash(token), actorId])
  if (!receipt.rows[0]) badRequest('预览已过期或已使用，请重新读取飞书数据')
  const read = await readWorkbook(pool, runtime)
  if (read.context.settings.revision !== receipt.rows[0].settings_revision
    || read.context.credentialsDigest !== receipt.rows[0].credentials_digest
    || feishuInventorySourceRulesDigest(read.context.sourceRules) !== receipt.rows[0].source_rules_digest
    || read.workbook.revision !== receipt.rows[0].source_revision
    || feishuWorkbookDigest(read.workbook) !== receipt.rows[0].source_sha256) {
    badRequest('预览后飞书数据或匹配设置已变化，请重新读取并确认变化')
  }
  return { ...read, actorId, token, runtime }
}

/**
 * The daily job deliberately uses the same read, lock, validation and write
 * path as an operator confirmation.  It has no browser preview token because
 * there is no human approval interval to protect; all source and local-state
 * checks still run inside the mutation transaction before any data is written.
 */
export async function prepareScheduledFeishuInventorySync(pool: Queryable, runtime: FeishuInventoryRuntime) {
  return { ...await readWorkbook(pool, runtime), runtime }
}

async function persistConfirmedFeishuInventory(
  client: Queryable,
  actorId: string | undefined,
  prepared: Pick<Awaited<ReturnType<typeof prepareFeishuInventoryConfirmation>>, 'context' | 'workbook' | 'readAt' | 'runtime'>,
  parsed: Awaited<ReturnType<typeof parsePreview>>,
) {
  const { context, workbook, readAt, runtime } = prepared
  // Keep the legacy file hash tied to the actual XLSX adapter bytes. The original
  // Feishu source and its canonical digest remain in sourceDocument and receipts.
  const snapshotId = await persistShipmentWorkbook(client, actorId, parsed.transit, parsed.currentId, { fileSha256: parsed.adapterFileSha256, dateBaselineSnapshotId: context.settings.last_snapshot_id,
    sourceDocument: { kind: 'feishu_sheets', title: workbook.title, spreadsheetToken: workbook.spreadsheetToken, sourceUrl: workbook.sourceUrl, revision: workbook.revision, readAt, sha256: feishuWorkbookDigest(workbook) } })
  // Keep old evidence, but retire every old active balance before writing this
  // full batch. Source rows reuse their stable inventory IDs via parsed masters.
  const priorRows = await client.query("select id, warehouse_id, product_id from inventories where status = 'normal' order by id")
  const priorIds = new Map(priorRows.rows.map((row) => [`${row.warehouse_id}|${row.product_id}`, row.id]))
  await client.query("update inventories set status = 'retired', updated_at = now() where status = 'normal'")
  for (const row of parsed.inventory.parsedRows) row.master.status = 'normal'
  await persistParsedInventory(client, actorId, parsed.inventory, 'feishu_sheets', snapshotId)
  const presentKeys = new Set(parsed.inventory.parsedRows.map((row) => `${row.master.warehouse_id}|${row.master.product_id}`))
  const warehouses = await client.query("select id from warehouses where status = 'active' order by id")
  // A complete mapped SKU sheet is also evidence of absent warehouses. Record
  // that explicit zero with the sheet's date, never with an old local date.
  for (const source of parsed.response.sheets) {
    if (!source.inventoryDate) continue
    for (const warehouse of warehouses.rows) {
      if (presentKeys.has(`${warehouse.id}|${source.productId}`)) continue
      await upsertInventory(client, actorId, {
        id: priorIds.get(`${warehouse.id}|${source.productId}`),
        warehouseId: warehouse.id, productId: source.productId, onHandQtyTon: 0,
        allocatedQtyTon: 0, frozenQtyTon: 0, safetyStockQtyTon: 0,
        balanceDate: source.inventoryDate, updateSource: 'feishu_sheets_absent', sourceSnapshotId: snapshotId,
        snapshotReason: '本次完整飞书工作表中没有该仓库',
      }, { skipOperationLog: true, assumeInventoryBucketLocked: true })
    }
  }
  await logOperation(client, { userId: actorId, actionType: 'feishu_inventory_replace', objectType: 'shipment_schedule_snapshot', objectId: snapshotId,
    newValue: { sourceSnapshotId: snapshotId, inventoryRows: parsed.response.summary.inventoryRows, retiredInventoryIds: parsed.response.removedInventoryRows.map((row) => row.id) } })
  await client.query("update feishu_inventory_settings set last_sync_at = now(), last_sync_status = 'success', last_sync_error = null, last_snapshot_id = $1 where id = $2 and revision = $3", [snapshotId, context.settings.id, context.settings.revision])
  return { summary: parsed.response.summary, snapshotId, status: await getFeishuInventorySettings(client, runtime) }
}

/** Must run inside withAutomaticCalculation: token, stock, arrivals, audit,
 * success status and derived calculation commit or roll back together. */
export async function confirmFeishuInventory(client: Queryable, actorId: string | undefined, prepared: Awaited<ReturnType<typeof prepareFeishuInventoryConfirmation>>) {
  if (actorId !== prepared.actorId) badRequest('预览账号不匹配，请重新读取')
  const { context, workbook, readAt, runtime } = prepared
  await lockContext(client, context, runtime)
  const parsed = await parsePreview(client, context, workbook, readAt)
  if (parsed.response.errors.length) badRequestWithDetails('飞书数据存在错误，尚未更新库存与在途', { errors: parsed.response.errors })
  const receipt = await client.query(`delete from feishu_inventory_source_previews where token_hash = $1 and actor_id = $2
    and settings_revision = $3 and credentials_digest = $4 and source_sha256 = $5 and source_revision = $6
    and source_rules_digest = $7 and inventory_digest = $8
    and (current_snapshot_id = $9::text or (current_snapshot_id is null and $9::text is null)) and expires_at > now() returning token_hash`,
  [tokenHash(prepared.token), actorId, context.settings.revision, context.credentialsDigest, feishuWorkbookDigest(workbook), workbook.revision,
    feishuInventorySourceRulesDigest(context.sourceRules), parsed.inventoryDigest, parsed.currentId])
  if (!receipt.rows[0]) badRequest('预览后库存或在途已变化，或预览已过期，请重新读取')
  return persistConfirmedFeishuInventory(client, actorId, prepared, parsed)
}

/** Must run inside the scheduler's calculation transaction. */
export async function confirmScheduledFeishuInventorySync(
  client: Queryable,
  prepared: Awaited<ReturnType<typeof prepareScheduledFeishuInventorySync>>,
) {
  const { context, workbook, readAt, runtime } = prepared
  await lockContext(client, context, runtime)
  const parsed = await parsePreview(client, context, workbook, readAt)
  if (parsed.response.errors.length) {
    badRequestWithDetails('飞书数据存在错误，尚未更新库存与在途', { errors: parsed.response.errors })
  }
  return persistConfirmedFeishuInventory(client, undefined, prepared, parsed)
}
