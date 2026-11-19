import { isDeepStrictEqual } from 'node:util'
import { HttpError } from '../../shared/errors.js'
import type { Queryable } from '../../shared/types.js'

type ProductIdentity = { id: string; version: number; legacySkuRecordIds?: string[] }
type Metadata = {
  origin?: string
  fields?: { productName?: { recordId?: string; fieldName?: string } }
  recordLinks?: Array<{ recordId?: string; kind?: string }>
}
type SeenBinding = {
  source_id: string
  folio_record_id: string
  status: string
  field_bindings: Metadata
  record_versions: Record<string, number>
  binding_fingerprint: string | null
}

function canonicalBinding(row: SeenBinding, product: ProductIdentity) {
  const { fields, recordLinks } = row.field_bindings
  const productName = fields?.productName
  const expectedLinks = [{ kind: 'skus', recordId: row.folio_record_id }]
  const oldVersions = row.record_versions
  const recordVersions = { [product.id]: product.version }
  if (!productName || productName.recordId !== product.id || productName.fieldName !== '产品名称'
    || !isDeepStrictEqual(recordLinks, expectedLinks)
    || Object.keys(oldVersions).length !== 2 || !Number.isSafeInteger(oldVersions[product.id])
    || oldVersions[product.id]! < 1 || oldVersions[product.id]! > product.version
    || !Number.isSafeInteger(oldVersions[row.folio_record_id]) || oldVersions[row.folio_record_id]! < 1) {
    throw new HttpError(409, 'Stoka 旧产品绑定与 Folio 产品归属不一致，请先核对')
  }
  const metadata = { ...row.field_bindings, recordLinks: [] }
  let fingerprint = row.binding_fingerprint
  if (fingerprint !== null) {
    let saved
    try { saved = JSON.parse(fingerprint) } catch { throw new HttpError(409, 'Stoka 旧产品登记信息无效，请先核对') }
    if (!saved || typeof saved !== 'object' || Array.isArray(saved)) throw new HttpError(409, 'Stoka 旧产品登记信息无效，请先核对')
    // The three flows use different fingerprints. Only rebase identity and leave
    // the settings and compare-and-set baseline intact.
    if (metadata.origin === 'automatic') {
      fingerprint = JSON.stringify({ ...saved, metadata: { ...saved.metadata, recordLinks: [] }, versions: recordVersions })
    } else if (metadata.origin === 'existing') {
      fingerprint = JSON.stringify({ ...saved, metadata: { ...saved.metadata, recordLinks: [] }, recordVersions })
    } else {
      if (!isDeepStrictEqual(saved.fieldBindings, fields) || !isDeepStrictEqual(saved.recordLinks, expectedLinks)) throw new HttpError(409, 'Stoka 旧产品登记身份无效，请先核对')
      fingerprint = JSON.stringify({ ...saved, recordLinks: [], recordVersions })
    }
  }
  return { row, product, metadata, recordVersions, fingerprint }
}

async function writeCanonicalBinding(client: Queryable, change: ReturnType<typeof canonicalBinding>) {
  const { row, product, metadata, recordVersions, fingerprint } = change
  const result = await client.query(
    `update folio_source_bindings set folio_record_id=$3, field_bindings=$4::jsonb, record_versions=$5::jsonb, binding_fingerprint=$6, updated_at=now()
     where source_table='products' and source_id=$1 and folio_record_id=$2 returning source_id`,
    [row.source_id, row.folio_record_id, product.id, JSON.stringify(metadata), JSON.stringify(recordVersions), fingerprint],
  )
  if (result.rows.length !== 1) throw new HttpError(409, 'Stoka 产品登记期间发生变化，请重试')
}

/** Caller holds a transaction. The local product remains independent of the Folio identity. */
export async function reconcileFolioProductBinding(client: Queryable, product: ProductIdentity, sourceId?: string) {
  const aliases = product.legacySkuRecordIds
  if (!aliases?.length) return
  const ids = [product.id, ...aliases]
  const { rows } = await client.query<SeenBinding>(
    `select * from folio_source_bindings where source_table='products' and folio_record_id in (${ids.map((_, index) => `$${index + 1}`).join(',')}) for update`,
    ids,
  )
  const row = rows[0]
  if (rows.length > 1 || row && sourceId !== undefined && row.source_id !== sourceId) throw new HttpError(409, '同一 Folio 产品已有多个 Stoka 资料来源，请先核对')
  if (row && row.folio_record_id !== product.id) await writeCanonicalBinding(client, canonicalBinding(row, product))
}

export function parseFolioProductIdentities(value: unknown): ProductIdentity[] {
  if (!value || typeof value !== 'object' || !('records' in value) || !Array.isArray(value.records)) throw new Error('需要包含 records 的 Folio 产品映射')
  const products = value.records.filter(product => product?.kind === 'products')
  const seen = new Set<string>()
  for (const product of products) {
    if (!product || typeof product.id !== 'string' || !Number.isSafeInteger(product.version) || product.version < 1 || !Array.isArray(product.legacySkuRecordIds)) throw new Error('Folio 产品映射格式无效')
    for (const id of [product.id, ...product.legacySkuRecordIds]) {
      if (typeof id !== 'string' || !id.trim() || seen.has(id)) throw new Error('Folio 产品映射包含空标识或重复归属')
      seen.add(id)
    }
  }
  return products
}

/** The cutover can also reconcile archived products that will never run automatic intake. */
export async function migrateFolioProductBindings(client: Queryable, products: ProductIdentity[], apply: boolean) {
  const byRecord = new Map(products.flatMap(product => [product.id, ...(product.legacySkuRecordIds ?? [])].map(id => [id, product] as const)))
  const { rows } = await client.query<SeenBinding>(`select * from folio_source_bindings where source_table='products' order by source_id${apply ? ' for update' : ''}`)
  const seen = new Set<string>()
  const changes: Array<ReturnType<typeof canonicalBinding>> = []
  for (const row of rows) {
    const product = byRecord.get(row.folio_record_id)
    if (!product) throw new HttpError(409, 'Stoka 有产品关联未出现在 Folio 迁移映射中，请先核对')
    if (seen.has(product.id)) throw new HttpError(409, '同一 Folio 产品已有多个 Stoka 资料来源，请先核对')
    seen.add(product.id)
    if (row.folio_record_id !== product.id) changes.push(canonicalBinding(row, product))
    else if (row.field_bindings.recordLinks?.length) throw new HttpError(409, 'Stoka 产品关联仍包含已退役的规格链接，请先核对')
  }
  if (apply) for (const change of changes) await writeCanonicalBinding(client, change)
  return { checked: rows.length, changed: changes.length, applied: apply }
}
