import { badRequest } from '../../shared/errors.js'
import type { Queryable } from '../../shared/types.js'
import { parseFeishuBitableLocator, parseFieldMapping, type MappingIssue } from './feishuBitableContract.js'
import { mapOrderRecords, mapPlanRecords, unwrapFeishuText } from './feishuBitableMapping.js'
import { credentialsConfigured, loadSettingsRow, resolveFeishuBitableClient, runtimeWithStoredCredentials, type FeishuBitableRuntime } from './feishuBitableSettings.js'

export type FeishuPreviewRow = {
  recordId: string
  sourceQuantity: string
  sourceUnit: string
  customerId: string
  productId: string
  warehouseId: string
  qtyTon: string
  boxQty: number
  packageUnit: string
  packageWeightKg: string
  planStartDate?: string
  planEndDate?: string
  outboundDate?: string
}

// A conversion preview deliberately performs no settings, business or calculation writes.
// It is not a reservation or a guarantee that a later sync passes all write-time checks.
export async function previewFeishuBitable(pool: Queryable, runtime: FeishuBitableRuntime, table: 'plans' | 'orders') {
  const settings = await loadSettingsRow(pool)
  if (!settings) badRequest('请先保存飞书连接和列映射')
  const resolved = runtimeWithStoredCredentials(runtime, settings)
  if (!credentialsConfigured(resolved)) badRequest('请先配置 Stoka 飞书应用凭据')
  const tableId = table === 'plans' ? settings.plan_table_id : settings.order_table_id
  if (!tableId) badRequest('请先选择要预览的飞书数据表')
  const locator = parseFeishuBitableLocator(settings.bitable_app_token)
  const client = resolveFeishuBitableClient(resolved)
  const appToken = locator.kind === 'wiki'
    ? await client.resolveWikiBitableAppToken(locator.wikiNodeToken!)
    : locator.appToken
  if (!appToken) badRequest('请先保存飞书多维表格链接')
  const mapping = parseFieldMapping(settings.field_mapping_json)
  const selected = mapping[table]
  if (!selected.quantity?.trim() || !selected.unit?.trim()) badRequest('请先手动选择并保存数量列和单位列，再预览换算')
  const records = await client.listRecords(appToken, tableId)
  const recordById = new Map(records.map(record => [record.recordId, record]))
  const rows: FeishuPreviewRow[] = []
  let issues: MappingIssue[]
  const source = (recordId: string) => {
    const fields = recordById.get(recordId)?.fields ?? {}
    return {
      sourceQuantity: unwrapFeishuText(fields[selected.quantity!]),
      sourceUnit: unwrapFeishuText(fields[selected.unit!]),
    }
  }
  if (table === 'plans') {
    const mapped = await mapPlanRecords(pool, records, mapping.plans)
    issues = mapped.issues
    for (const draft of mapped.drafts) {
      rows.push({ recordId: draft.recordId, ...source(draft.recordId), customerId: draft.customerId,
        productId: draft.productId, warehouseId: draft.splits[0]?.warehouseId ?? '',
        qtyTon: draft.totalQtyTon!, boxQty: draft.totalBoxQty!, packageUnit: draft.packageUnit,
        packageWeightKg: draft.packageWeightKg, planStartDate: draft.planStartDate, planEndDate: draft.planEndDate })
    }
  } else {
    const mapped = await mapOrderRecords(pool, records, mapping.orders)
    issues = mapped.issues
    for (const draft of mapped.drafts) {
      rows.push({ recordId: draft.recordId, ...source(draft.recordId), customerId: draft.customerId,
        productId: draft.productId, warehouseId: draft.warehouseId, qtyTon: draft.qtyTon!, boxQty: draft.boxQty!,
        packageUnit: draft.packageUnit, packageWeightKg: draft.packageWeightKg, outboundDate: draft.outboundDate })
    }
  }
  return { table, mode: resolved.mode, recordsRead: records.length, validCount: rows.length,
    rows: rows.slice(0, 100), issues, truncated: rows.length > 100 }
}
