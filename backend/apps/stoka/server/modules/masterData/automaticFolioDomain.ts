import { isDeepStrictEqual } from 'node:util'
import type { Queryable } from '../../shared/types.js'
import { HttpError } from '../../shared/errors.js'
import { createCustomer, createProduct, createWarehouse, updateProduct } from './masterDataService.js'
import { normalizeProductMeasureUnit } from '../shared/productPackaging.js'
import { logOperation } from '../operationLog/operationLogService.js'
import { folioProductPackaging } from './folioProduct.js'

export type SourceRecord = { id: string; kind: string; version: number; availability: string; fields: Record<string, unknown>; legacySkuRecordIds?: string[] }
export type SourcePlan = { fields: Record<string, string>; fieldBindings: Record<string, { recordId: string; fieldName: string }>; recordLinks: Array<{ recordId: string; kind: string }>; recordVersions: Record<string, number>; missingFields: string[]; configuration: Record<string, unknown> }
export async function describeSource(_client: Queryable, records: SourceRecord[], resource: string, record: SourceRecord, configuration: Record<string, unknown>): Promise<SourcePlan> {
  const fields: Record<string, string> = {}, fieldBindings: SourcePlan['fieldBindings'] = {}, recordVersions = { [record.id]: record.version }, recordLinks: SourcePlan['recordLinks'] = [], missingFields: string[] = []
  const bind = (name: string, source: SourceRecord, fieldName: string) => { fields[name] = String(source.fields[fieldName] ?? ''); fieldBindings[name] = { recordId: source.id, fieldName }; recordVersions[source.id] = source.version }
  if (resource === 'customers' && record.kind === 'groups' && (record.fields['往来角色'] as string[])?.includes('客户')) bind('customerName', record, '集团名称')
  else if (resource === 'warehouses' && record.kind === 'locations') {
    bind('warehouseName', record, '仓库名称'); bind('region', record, '所在地区')
    if (typeof configuration.portName !== 'string' || !configuration.portName.trim()) missingFields.push('港口')
    if (typeof configuration.warehouseType !== 'string' || !configuration.warehouseType.trim()) missingFields.push('仓库类型')
  } else if (resource === 'products' && (record.kind === 'skus' || record.kind === 'products')) {
    if (record.kind === 'products') {
      if (typeof record.fields['产品全名'] !== 'string' || !record.fields['产品全名'].trim()) throw new HttpError(409, 'Folio 产品全名不可用')
      bind('productName', record, '产品名称')
    } else {
      const parents = record.fields['所属产品']
      const parent = Array.isArray(parents) && parents.length === 1 && records.find(row => row.id === parents[0] && row.kind === 'products' && row.availability === 'available' && !['停用', '归档'].includes(String(row.fields['资料状态'])))
      if (!parent) throw new HttpError(409, 'Folio 规格所属产品不可用')
      bind('productName', parent, '产品名称')
      recordLinks.push({ recordId: record.id, kind: 'skus' })
    }
    const packaging = folioProductPackaging(record.fields)
    missingFields.push(...packaging.missingFields)
    configuration = { ...configuration, ...packaging.configuration }
  } else throw new HttpError(409, 'Folio 类型或用途角色不符合 Stoka 契约')
  return { fields, fieldBindings, recordVersions, recordLinks, missingFields, configuration }
}
export async function materializeSource(client: Queryable, resource: string, id: string, plan: SourcePlan) {
  if (resource === 'customers') await createCustomer(client, undefined, { id, customerName: plan.fields.customerName })
  else if (resource === 'products') await createProduct(client, undefined, { id, ...plan.fields, ...plan.configuration, productFamily: '', specificationNotes: '', status: 'active' })
  else await createWarehouse(client, undefined, { id, ...plan.fields, ...plan.configuration, status: 'active' })
  await logOperation(client, { actionType: 'folio_automatic_intake', objectType: resource, objectId: id, newValue: { service: 'folio', recordVersions: plan.recordVersions } })
}

/** Only an automatic, never-activated source can refresh its shared facts during recovery. */
export async function refreshPendingSource(client: Queryable, resource: string, id: string, plan: SourcePlan, snapshot: { fields: Record<string, string | null>; configuration: Record<string, unknown> }) {
  const columns: Record<string, Record<string, string>> = { customers: { customerName: 'customer_name' }, products: { productName: 'product_name' }, warehouses: { warehouseName: 'warehouse_name', region: 'region' } }
  const mapping = columns[resource]
  const row = (await client.query(`select * from ${resource} where id=$1 for update`, [id])).rows[0]
  if (!row || Object.entries(snapshot.fields).some(([name, value]) => !isDeepStrictEqual(row[mapping[name]], value))) throw new HttpError(409, '自动待登记共同字段已在本地变化，请核对')
  if (resource === 'products') {
    const old = snapshot.configuration
    if (Number(row.package_quantity) !== Number(old.packageQuantity) || row.measure_unit !== normalizeProductMeasureUnit(old.measureUnit) || row.package_unit !== old.packageUnit) throw new HttpError(409, '自动待登记包装事实已变化，请核对')
    await updateProduct(client, undefined, id, { productName: plan.fields.productName, packageQuantity: plan.configuration.packageQuantity, measureUnit: plan.configuration.measureUnit, packageUnit: plan.configuration.packageUnit }, { service: 'folio', sourceId: id, fieldRecords: Object.fromEntries(Object.entries(plan.fieldBindings).map(([field, binding]) => [field, binding.recordId])) })
  } else {
    const names = Object.keys(plan.fields)
    await client.query(`update ${resource} set ${names.map((name, index) => `${mapping[name]}=$${index + 2}`).join(',')},updated_at=now() where id=$1`, [id, ...names.map(name => plan.fields[name])])
    await logOperation(client, { actionType: 'folio_automatic_intake', objectType: resource, objectId: id, newValue: { service: 'folio', recovery: true } })
  }
}
