import { badRequest } from '../../shared/errors.js'
import type { Queryable } from '../../shared/types.js'
import { normalizeFieldLabel, parseFeishuBitableLocator, parseFieldMapping } from './feishuBitableContract.js'
import { unwrapFeishuText } from './feishuBitableMapping.js'
import { credentialsConfigured, loadSettingsRow, resolveFeishuBitableClient, runtimeWithStoredCredentials, type FeishuBitableRuntime } from './feishuBitableSettings.js'

export type ProductMappingDetection = {
  tableId: string | null
  productField: string | null
  sourceProducts: string[]
  pendingProducts: Array<{ sourceValue: string; reason: 'unmapped' | 'target_unavailable' }>
  recordsRead: number | null
  error: string | null
}

// Reads saved connection configuration, every source record, and current SKU identities.
// Detection never saves mappings, touches probe/sync state, or creates business records.
export async function detectFeishuProductMappings(pool: Queryable, runtime: FeishuBitableRuntime) {
  const settings = await loadSettingsRow(pool)
  if (!settings) badRequest('请先保存飞书连接和产品列映射')
  const resolved = runtimeWithStoredCredentials(runtime, settings)
  if (!credentialsConfigured(resolved)) badRequest('请先配置 Stoka 飞书应用凭据')
  const client = resolveFeishuBitableClient(resolved)
  const locator = parseFeishuBitableLocator(settings.bitable_app_token)
  const appToken = locator.kind === 'wiki'
    ? await client.resolveWikiBitableAppToken(locator.wikiNodeToken!)
    : locator.appToken
  if (!appToken) badRequest('请先保存飞书多维表格链接')
  const mapping = parseFieldMapping(settings.field_mapping_json)
  const products = await pool.query<{ id: string }>("select id from products where status = 'active'")
  const activeProductIds = new Set(products.rows.map(row => row.id))
  const inspectTable = async (table: 'plans' | 'orders'): Promise<ProductMappingDetection> => {
    const tableId = (table === 'plans' ? settings.plan_table_id : settings.order_table_id) || null
    const productField = normalizeFieldLabel(mapping[table].product) || null
    const result: ProductMappingDetection = { tableId, productField, sourceProducts: [], pendingProducts: [], recordsRead: null, error: null }
    if (!tableId) return { ...result, error: '尚未选择数据表' }
    if (!productField) return { ...result, error: '请先手动选择并保存产品列' }
    try {
      const fields = await client.listFields(appToken, tableId)
      const field = fields.find(item => normalizeFieldLabel(item.fieldName) === productField)
      if (!field) return { ...result, error: '原产品列已不存在，请重新选择产品列' }
      const records = await client.listRecords(appToken, tableId)
      const values = new Set((field.options ?? []).map(value => value.trim()).filter(Boolean))
      for (const record of records) {
        const raw = Object.entries(record.fields).find(([key]) => normalizeFieldLabel(key) === productField)?.[1]
        const value = unwrapFeishuText(raw)
        if (value) values.add(value)
      }
      result.recordsRead = records.length
      result.sourceProducts = [...values].sort((a, b) => a.localeCompare(b, 'zh-CN'))
      result.pendingProducts = result.sourceProducts.flatMap<ProductMappingDetection['pendingProducts'][number]>(sourceValue => {
        const target = mapping[table].productMapping?.[sourceValue]
        if (!target || typeof target !== 'string') return [{ sourceValue, reason: 'unmapped' as const }]
        if (!activeProductIds.has(target)) return [{ sourceValue, reason: 'target_unavailable' as const }]
        return []
      })
      return result
    } catch (error) {
      return { ...result, error: error instanceof Error ? error.message : '读取飞书产品失败，请重试' }
    }
  }
  const plans = await inspectTable('plans')
  const orders = await inspectTable('orders')
  return { tables: { plans, orders } }
}
