import { timingSafeEqual } from 'node:crypto'
import { createMutationAwareRouter } from '../../shared/mutationHandlerCompletion.js'
import { HttpError } from '../../shared/errors.js'
import { withTransaction } from '../calculation/autoCalculation.js'
import { updateCustomer, updateProduct, updateWarehouse } from './masterDataService.js'
import { loadFolioManagedSources } from './folioManagedSources.js'

const columns = {
  customers: { customerName: 'customer_name' },
  products: { productName: 'product_name' },
  warehouses: { warehouseName: 'warehouse_name', region: 'region' },
} as const
type Collection = keyof typeof columns

function validToken(provided: string | undefined, expected: string | undefined) {
  if (!provided || !expected) return false
  const left = Buffer.from(provided)
  const right = Buffer.from(expected)
  return left.length === right.length && timingSafeEqual(left, right)
}

function parseBody(body: unknown, collection: Collection) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new HttpError(400, 'Folio 投影请求无效')
  const value = body as Record<string, unknown>
  if (value.app !== 'stoka' || typeof value.folioRecordId !== 'string' || !value.folioRecordId.trim()) throw new HttpError(400, 'Folio 来源身份无效')
  if (Object.keys(value).some((key) => !['app', 'folioRecordId', 'expected', 'fields', 'fieldRecords'].includes(key))) throw new HttpError(400, 'Folio 投影请求含未知字段')
  if (!value.fields || typeof value.fields !== 'object' || Array.isArray(value.fields) || !value.expected || typeof value.expected !== 'object' || Array.isArray(value.expected)) throw new HttpError(400, 'Folio 投影字段无效')
  const fields = value.fields as Record<string, unknown>
  const expected = value.expected as Record<string, unknown>
  const fieldRecords = value.fieldRecords as Record<string, unknown> | undefined
  const names = Object.keys(fields)
  if (!names.length || names.some((name) => !Object.hasOwn(columns[collection], name)) || Object.keys(expected).length !== names.length || names.some((name) => !Object.hasOwn(expected, name)) || !fieldRecords || typeof fieldRecords !== 'object' || Array.isArray(fieldRecords) || Object.keys(fieldRecords).length !== names.length || names.some((name) => typeof fieldRecords[name] !== 'string' || !String(fieldRecords[name]).trim())) throw new HttpError(400, 'Folio 只能修改已允许的共同字段')
  if (names.some((name) => typeof fields[name] !== 'string' || typeof expected[name] !== 'string')) throw new HttpError(400, 'Folio 共同字段类型无效')
  if (names.some((name) => ['customerName', 'productName', 'warehouseName'].includes(name) && !String(fields[name]).trim())) throw new HttpError(400, '共同名称不能为空')
  return { fields, expected, names, folioRecordId: value.folioRecordId, fieldRecords }
}

export function createFolioProjectionRoutes(token: string | undefined, managedPath: string | undefined) {
  const managed = loadFolioManagedSources(managedPath)
  const router = createMutationAwareRouter()
  router.get('/projections/:collection/:sourceId', async (request, response, next) => {
    try {
      if (!validToken(request.get('x-folio-service-token'), token)) throw new HttpError(401, 'Folio 服务认证失败')
      const collection = String(request.params.collection) as Collection
      if (!Object.hasOwn(columns, collection)) throw new HttpError(404, 'Folio 来源类型不存在')
      const sourceId = String(request.params.sourceId ?? '').trim()
      if (!sourceId) throw new HttpError(400, 'Folio 来源 ID 不能为空')
      const sql = collection === 'products'
        ? "select product_name from products where id = $1 union all select product_name from pending_product_specifications where id = $1 and lifecycle = 'pending'"
        : `select * from ${collection} where id = $1`
      const current = await request.pool.query<Record<string, string>>(sql, [sourceId])
      const row = current.rows[0]
      if (!row) throw new HttpError(404, 'Folio 来源记录不存在')
      response.json({ app: 'stoka', collection, sourceId, fields: Object.fromEntries(Object.entries(columns[collection]).map(([name, column]) => [name, row[column]])) })
    } catch (error) { next(error) }
  })
  router.put('/projections/:collection/:sourceId', async (request, response, next) => {
    try {
      if (!validToken(request.get('x-folio-service-token'), token)) throw new HttpError(401, 'Folio 服务认证失败')
      const collection = String(request.params.collection) as Collection
      if (!Object.hasOwn(columns, collection)) throw new HttpError(404, 'Folio 来源类型不存在')
      const sourceId = String(request.params.sourceId ?? '').trim()
      if (!sourceId) throw new HttpError(400, 'Folio 来源 ID 不能为空')
      const { fields, expected, names, folioRecordId, fieldRecords } = parseBody(request.body, collection)
      const bindings = managed.get(collection)?.get(sourceId)
      if (!bindings) throw new HttpError(403, 'Folio 来源未受管')
      if (names.some((name) => bindings[name] !== fieldRecords[name])) throw new HttpError(409, 'Folio 字段绑定不匹配')
      await withTransaction(request.pool, async (client) => {
        const current = await client.query<Record<string, string>>(`select * from ${collection} where id = $1 for update`, [sourceId])
        const pending = collection === 'products' && !current.rows[0]
          ? await client.query<Record<string, string>>("select * from pending_product_specifications where id = $1 and lifecycle = 'pending' for update", [sourceId])
          : undefined
        const row = current.rows[0] ?? pending?.rows[0]
        if (!row) throw new HttpError(404, 'Folio 来源记录不存在')
        const mapping = columns[collection] as Record<string, string>
        if (names.some((name) => row[mapping[name]!] !== expected[name])) throw new HttpError(409, '来源资料已变化，请重新核对')
        const audit = { service: 'folio' as const, sourceId, fieldRecords: Object.fromEntries(names.map((name) => [name, String(fieldRecords[name])])) }
        const result = collection === 'customers' ? await updateCustomer(client, undefined, sourceId, fields, audit)
          : collection === 'products' ? await updateProduct(client, undefined, sourceId, fields, audit)
            : await updateWarehouse(client, undefined, sourceId, fields, audit)
        return { row: result }
      })
      response.json({ app: 'stoka', collection, sourceId, folioRecordId })
    } catch (error) { next(error) }
  })
  return router
}
