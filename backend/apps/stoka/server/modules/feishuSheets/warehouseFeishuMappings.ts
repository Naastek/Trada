import { randomUUID } from 'node:crypto'
import { badRequest, HttpError } from '../../shared/errors.js'
import type { Queryable } from '../../shared/types.js'
import { withTransaction } from '../calculation/autoCalculation.js'
import { loadFeishuInventorySettingsRow, loadFeishuInventoryReader, type FeishuInventoryRuntime, type FeishuInventorySourceRules } from './feishuInventorySettings.js'
import { logOperation } from '../operationLog/operationLogService.js'
import { inspectFeishuInventoryWorkbook } from './feishuInventoryWorkbook.js'

export type WarehouseMappingSource = 'inventory'

async function context(pool: Queryable) {
  const row = await loadFeishuInventorySettingsRow(pool)
  if (!row?.source_url || !row.source_rules) badRequest('请先在飞书接入中配置库存与在途读取规则')
  const rules = (typeof row.source_rules === 'string' ? JSON.parse(row.source_rules) : row.source_rules) as FeishuInventorySourceRules
  return { revision: row.revision, mappings: rules.warehouseMappings, inventory: { row, rules } }
}

async function assertWarehouse(pool: Queryable, id: string) {
  const result = await pool.query('select id, status from warehouses where id = $1', [id])
  if (!result.rows.length) badRequest('仓库不存在')
  return result.rows[0].status === 'active'
}

export async function inspectWarehouseMappings(pool: Queryable, runtime: FeishuInventoryRuntime, id: string, source: WarehouseMappingSource = 'inventory') {
  if (source !== 'inventory') badRequest('不支持的飞书仓库映射来源')
  const active = await assertWarehouse(pool, id)
  const current = await context(pool)
  const values = new Set<string>()
  const reader = await loadFeishuInventoryReader(pool, runtime)
  const inspection = inspectFeishuInventoryWorkbook(await reader.client.readWorkbook(current.inventory.row.source_url), undefined, current.inventory.rules.totalRowPolicy)
  for (const sheet of inspection.sheets) {
    if (current.inventory.rules.ignoredSheetNames.includes(sheet.sheetName)) continue
    for (const value of sheet.sourceWarehouses) values.add(value)
  }
  // Keep saved aliases visible so removing/renaming a source can be handled explicitly.
  const selected = Object.entries(current.mappings).filter(([, target]) => target === id).map(([value]) => value)
  const options = [...new Set([...values, ...selected])].sort().map(value => ({ value, warehouseId: current.mappings[value] ?? null, present: values.has(value) }))
  return { revision: current.revision, selected, options, active }
}

export async function saveWarehouseMappings(pool: Queryable, runtime: FeishuInventoryRuntime, id: string, source: WarehouseMappingSource, userId: string | undefined, input: { revision?: unknown; selected?: unknown }) {
  if (!Array.isArray(input.selected) || input.selected.some(value => typeof value !== 'string' || !value.trim()) || new Set(input.selected).size !== input.selected.length) badRequest('请选择有效的飞书仓库值')
  const selected = input.selected as string[]
  // Read external candidates before acquiring database locks. Recheck the source version under lock.
  const inspected = await inspectWarehouseMappings(pool, runtime, id, source)
  if (input.revision !== inspected.revision) throw new HttpError(409, '飞书匹配已变化，请刷新后重新设置')
  for (const value of selected) {
    const option = inspected.options.find(item => item.value === value)
    if (!option) badRequest('所选仓库值已不在飞书来源中，请刷新后重试')
    if (option.warehouseId && option.warehouseId !== id) badRequest('该飞书仓库值已匹配其他仓库，请先解除原匹配')
  }
  await withTransaction(pool, async client => {
    await client.query('select id from feishu_inventory_settings where id = $1 for update', ['default'])
    const active = await assertWarehouse(client, id)
    const current = await context(client)
    if (current.revision !== input.revision) throw new HttpError(409, '飞书匹配已变化，请刷新后重新设置')
    if (!active && selected.some(value => current.mappings[value] !== id)) badRequest('停用仓库只能解除已有匹配，不能新增匹配')
    const mappings = Object.fromEntries(Object.entries(current.mappings).flatMap(([value, target]) => target !== id ? [[value, target]] : [[value, null]]))
    for (const value of selected) mappings[value] = id
    // This is a targeted edit: stale mappings of other warehouses must remain
    // visible and must not prevent cleaning up this warehouse's own aliases.
    const rules = { ...current.inventory.rules, warehouseMappings: mappings }
    const revision = randomUUID()
    await client.query(`update feishu_inventory_settings set source_rules = $2::jsonb,
      revision = $3, updated_by = $4, updated_at = now(),
      last_read_at = null, last_read_status = null, last_read_error = null,
      last_sync_at = null, last_sync_status = null, last_sync_error = null, last_snapshot_id = null
      where id = $1`, ['default', JSON.stringify(rules), revision, userId ?? null])
    await client.query('delete from feishu_inventory_source_previews')
    await logOperation(client, { userId, actionType: 'update', objectType: 'feishu_warehouse_mapping', objectId: id,
      newValue: { source, selected, revision } })
  })
  return { saved: true }
}
