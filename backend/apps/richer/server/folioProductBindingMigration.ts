import { isDeepStrictEqual } from 'node:util'
import type { PoolClient } from 'pg'

type ProductIdentity = { id: string; legacySkuRecordIds: string[]; version: number }
const isId = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.trim() === value

export function readProductIdentities(value: unknown): ProductIdentity[] {
  const records = value && typeof value === 'object' && 'records' in value ? value.records : null
  if (!Array.isArray(records)) throw new Error('产品身份清单必须包含 records 数组')
  const identities = records.flatMap(row => {
    if (!row || typeof row.kind !== 'string') throw new Error('产品身份清单格式无效')
    if (row.kind !== 'products') return []
    if (!isId(row.id) || !Array.isArray(row.legacySkuRecordIds) || row.legacySkuRecordIds.some((id: unknown) => !isId(id)) ||
        !Number.isSafeInteger(row.version) || row.version < 1) throw new Error('产品身份清单格式无效')
    return [row as ProductIdentity]
  })
  const allIds = identities.flatMap(row => [row.id, ...row.legacySkuRecordIds])
  if (new Set(allIds).size !== allIds.length) throw new Error('产品身份清单含重复标识')
  return identities
}

type Binding = {
  source_id: string
  folio_record_id: string
  status: string
  field_bindings: { fields?: unknown; recordLinks?: unknown }
  record_versions: Record<string, number>
}

function validVersion(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1
}

export async function migrateFolioProductBindings(client: Pick<PoolClient, 'query'>, identities: ProductIdentity[], apply: boolean) {
  // The local product, intake configuration, active onboarding receipt and
  // document history already belong to this source ID and remain intact.
  const result = await client.query<Binding>("select source_id,folio_record_id,status,field_bindings,record_versions from folio_source_bindings where source_table='products' for update")
  const productByIdentity = new Map(identities.flatMap(product => [product.id, ...product.legacySkuRecordIds].map(id => [id, product] as const)))
  const seenProducts = new Set<string>()
  const changes = result.rows.flatMap(row => {
    const product = productByIdentity.get(row.folio_record_id)
    function needsReview(): never { throw new Error(`Richer 旧产品绑定需要核对（${row.source_id}）`) }
    if (!product || seenProducts.has(product.id)) return needsReview()
    seenProducts.add(product.id)

    const isLegacy = row.folio_record_id !== product.id
    const fieldBindings = {
      name: { recordId: product.id, fieldName: '产品名称' },
      specification: { recordId: row.folio_record_id, fieldName: '规格名称' },
    }
    const expectedLinks = isLegacy ? [{ recordId: row.folio_record_id, kind: 'skus' }] : []
    const versions = row.record_versions
    const parentVersion = versions?.[product.id]
    if (!isDeepStrictEqual(row.field_bindings?.fields, fieldBindings) ||
        !isDeepStrictEqual(row.field_bindings?.recordLinks, expectedLinks) ||
        !validVersion(parentVersion) || parentVersion > product.version ||
        Object.keys(versions).length !== (isLegacy ? 2 : 1) ||
        isLegacy && (row.status !== 'active' || !validVersion(versions[row.folio_record_id]))) return needsReview()
    if (!isLegacy) return []

    return [{
      sourceId: row.source_id,
      productId: product.id,
      metadata: {
        ...row.field_bindings,
        fields: { ...fieldBindings, specification: { ...fieldBindings.specification, recordId: product.id } },
        recordLinks: [],
      },
      versions: { [product.id]: product.version },
    }]
  })
  if (apply) for (const change of changes) {
    const updated = await client.query("update folio_source_bindings set folio_record_id=$2,field_bindings=$3::jsonb,record_versions=$4::jsonb,updated_at=now() where source_table='products' and source_id=$1",
      [change.sourceId, change.productId, JSON.stringify(change.metadata), JSON.stringify(change.versions)])
    if (updated.rowCount !== 1) throw new Error('Richer 产品绑定更新数量异常')
  }
  return { bindings: changes.length, applied: apply }
}
