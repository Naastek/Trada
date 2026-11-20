import { loadFolioNumbers } from './feishuBitableFolio.js'
import { badRequest } from '../../shared/errors.js'
import type { Queryable } from '../../shared/types.js'
import { parseFeishuBitableLocator, parseFieldMapping, unmappedRequiredOrderFieldLabels, type MappingIssue } from './feishuBitableContract.js'
import { mapOrderRecords, mapPlanRecords, resolvePlanWeightFields, resolveOrderLinks, unwrapFeishuText } from './feishuBitableMapping.js'
import { credentialsConfigured, loadSettingsRow, planSourceForTable, resolveFeishuBitableClient, runtimeWithStoredCredentials, type FeishuBitableRuntime } from './feishuBitableSettings.js'

export type FeishuPreviewRow = {
  recordId: string
  sourceBoxQty: string
  customerId: string
  productId: string
  warehouseId: string
  qtyTon: string
  boxQty: number
  packageUnit: string
  packageWeightKg: string
  previousPackageWeightKg?: number | null
  planStartDate?: string
  planEndDate?: string
  arrivalDate?: string | null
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
  const folio = await loadFolioNumbers(resolved.readFolioCatalog, selected)
  if (!selected.quantity?.trim()) badRequest('请先手动选择并保存箱数列，再预览换算')
  const records = await client.listRecords(appToken, tableId)
  const recordById = new Map(records.map(record => [record.recordId, record]))
  const rows: FeishuPreviewRow[] = []
  let issues: MappingIssue[]
  const source = (recordId: string) => {
    const fields = recordById.get(recordId)?.fields ?? {}
    return {
      sourceBoxQty: unwrapFeishuText(fields[selected.quantity]),
    }
  }
  if (table === 'plans') {
    const fields = await resolvePlanWeightFields(client, appToken, tableId, mapping.plans)
    if (fields && !client.getRecord) badRequest('当前飞书连接不支持读取关联产品')
    if (!fields && settings.plan_source_state_json) badRequest('请恢复计划净重映射后再预览')
    const mapped = await mapPlanRecords(pool, records, mapping.plans, fields
      ? { fields, source: planSourceForTable(settings, appToken, tableId).key,
        getProduct: id => client.getRecord!(appToken, fields.productTable, id) } : undefined, folio)
    issues = mapped.issues
    for (const draft of mapped.drafts) {
      rows.push({ recordId: draft.recordId, ...source(draft.recordId), customerId: draft.customerId,
        productId: draft.productId, warehouseId: draft.splits[0]?.warehouseId ?? '',
        qtyTon: draft.totalQtyTon!, boxQty: draft.totalBoxQty!, packageUnit: draft.packageUnit,
        ...(draft.weightUpdate ? { previousPackageWeightKg: typeof draft.weightUpdate.previous === 'number' ? draft.weightUpdate.previous : null } : {}),
        packageWeightKg: draft.packageWeightKg, planStartDate: draft.planStartDate, planEndDate: draft.planEndDate })
    }
  } else {
    const fields = await client.listFields(appToken, tableId)
    const missing = unmappedRequiredOrderFieldLabels(mapping.orders, fields.map(field => field.fieldName))
    if (missing.length) badRequest(`请在订单列映射中选择：${missing.join('、')}`)
    const readLink = await resolveOrderLinks(client, appToken, tableId, mapping.orders, fields)
    const mapped = await mapOrderRecords(pool, records, mapping.orders, folio, readLink)
    issues = mapped.issues
    for (const draft of mapped.drafts) {
      rows.push({ recordId: draft.recordId, ...source(draft.recordId), customerId: draft.customerId,
        productId: draft.productId, warehouseId: draft.warehouseId, qtyTon: draft.qtyTon!, boxQty: draft.boxQty!,
        packageUnit: draft.packageUnit, packageWeightKg: draft.packageWeightKg, arrivalDate: draft.arrivalDate })
    }
  }
  return { table, mode: resolved.mode, recordsRead: records.length, validCount: rows.length,
    rows: rows.slice(0, 100), issues, truncated: rows.length > 100 }
}
