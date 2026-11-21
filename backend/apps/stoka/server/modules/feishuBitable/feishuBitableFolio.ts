import { HttpError } from '../../shared/errors.js'
import { usesFolioNumber, type OrderFieldMapping, type PlanFieldMapping } from './feishuBitableContract.js'

const resources = {
  customer: { table: 'customers', kinds: ['groups'] },
  product: { table: 'products', kinds: ['products', 'skus'] },
  warehouse: { table: 'warehouses', kinds: ['locations'] },
}
type Dimension = keyof typeof resources
type CatalogRecord = { id: string; code: string; kind: string; availability: string; previousProductCode?: string; previousGroupCode?: string }
type CatalogMapping = { recordId: string; sourceTable: string; sourceRecordId: string }
export type FolioNumberResolver = (dimension: Dimension, number: string, allowArchived?: boolean) => string

export const warehouseNumber = (code: string) => code.replace(/^FOL-L-(\d{6,})$/, 'FL-$1')

export async function loadFolioNumbers(
  readCatalog: (() => Promise<Record<string, unknown>>) | undefined,
  ...mappings: Array<PlanFieldMapping | OrderFieldMapping>
): Promise<FolioNumberResolver | undefined> {
  const dimensions = Object.keys(resources) as Dimension[]
  if (!mappings.some(mapping => dimensions.some(dimension => usesFolioNumber(dimension, mapping[dimension], 'arrivalDate' in mapping)))) return
  if (!readCatalog) throw new HttpError(503, 'Folio 目录连接尚未配置')
  const catalog = await readCatalog()
  if (!Array.isArray(catalog.records) || !Array.isArray(catalog.mappings)) throw new HttpError(503, 'Folio 目录响应无效')
  const recordsByCode = new Map<string, CatalogRecord[]>()
  for (const record of catalog.records as CatalogRecord[]) {
    if (typeof record?.code !== 'string' || !record.code) continue
    const codes = new Set([record.code])
    if (record.kind === 'products' && record.previousProductCode) codes.add(record.previousProductCode)
    if (record.kind === 'groups' && record.previousGroupCode) codes.add(record.previousGroupCode)
    for (const code of codes) {
      const records = recordsByCode.get(code) ?? []
      records.push(record)
      recordsByCode.set(code, records)
    }
  }
  const sourceMappings = catalog.mappings as CatalogMapping[]
  return (dimension, number, allowArchived = false) => {
    if (!number) throw new Error('缺少 Folio 编号')
    const code = dimension === 'warehouse' ? warehouseNumber(number) : number
    const legacy = dimension === 'warehouse' ? /^FL-(\d{6,})$/.exec(code) : null
    const records = legacy
      ? [...(recordsByCode.get(code) ?? []), ...(recordsByCode.get(`FOL-L-${legacy[1]}`) ?? [])]
      : recordsByCode.get(code) ?? []
    const resource = resources[dimension]
    const record = records[0]
    if (records.length !== 1 || !resource.kinds.includes(String(record?.kind))) {
      throw new Error(`Folio 编号“${number}”不存在、重复或资料类型不符`)
    }
    if (record.availability !== 'available' && !(allowArchived && record.availability === 'archived')) {
      throw new Error(`Folio 编号“${number}”已停用或归档`)
    }
    const ids = new Set(sourceMappings.filter(row => row?.recordId === record.id && row.sourceTable === resource.table)
      .map(row => row.sourceRecordId).filter(Boolean))
    if (ids.size !== 1) throw new Error(`Folio 编号“${number}”没有唯一的 Stoka 业务绑定`)
    return [...ids][0]
  }
}
