import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { createTestPool } from '../../../tests/fixtures/testDb.js'
import { captureFolioBusinessSnapshot, folioBusinessSnapshotFields } from './folioBusinessSnapshotService.js'
import { migrateFolioProductBindings, parseFolioProductIdentities } from './folioProductBindings.js'

const source = { customerId: 'C-1', productId: 'P-1', warehouseId: 'W-1' }

type Snapshot = {
  sourceTable: string
  sourceRecordId: string
  managed: boolean
  selectable: boolean
  fields: Record<string, unknown>
  revisions: unknown
}

async function fixture() {
  const pool = await createTestPool(false)
  await pool.query("insert into customers(id,customer_code,customer_name) values ('C-1','C001','本地客户')")
  await pool.query("insert into products(id,product_code,product_name,product_family,box_conversion_rate) values ('P-1','P001','本地产品','',1)")
  await pool.query("insert into warehouses(id,warehouse_code,warehouse_name,port_name,region) values ('W-1','W001','本地仓库','上海','华东')")
  return pool
}

async function activeBinding(pool: Awaited<ReturnType<typeof createTestPool>>, sourceTable: 'customers' | 'products' | 'warehouses', sourceId: string, folioRecordId: string, recordVersions: unknown = [{ recordId: folioRecordId, version: 9 }]) {
  await pool.query("insert into folio_source_bindings(id,source_table,source_id,folio_record_id,field_bindings,record_versions,status) values($1,$2,$3,$4,'{}'::jsonb,$5::jsonb,'active')", [`BIND-${sourceTable}-${sourceId}`, sourceTable, sourceId, folioRecordId, JSON.stringify(recordVersions)])
}

function managedProduct(overrides: Partial<Snapshot> = {}): Snapshot {
  return {
    sourceTable: 'products', sourceRecordId: 'P-1', managed: true, selectable: true,
    fields: { productName: 'Folio 产品' },
    revisions: [
      { recordId: 'folio-product-1', kind: 'products', version: 3, evidenceAt: '2026-09-20T00:00:00.000Z', fields: { 产品名称: 'Folio 产品' } },
      { recordId: 'folio-sku-1', kind: 'skus', version: 5, evidenceAt: '2026-09-20T00:00:00.000Z', fields: { 所属产品: ['folio-product-1'], 每包装净重: 2, 净重单位: 'kg', 包装单位: '箱' } },
    ],
    ...overrides,
  }
}

function mockSnapshots(snapshots: Snapshot[]) {
  const mock = vi.fn(async () => new Response(JSON.stringify({ snapshots }), { status: 200, headers: { 'content-type': 'application/json' } }))
  vi.stubGlobal('fetch', mock)
  return mock
}

function configureFolio() {
  vi.stubEnv('FOLIO_API_BASE_URL', 'https://folio.test')
  vi.stubEnv('FOLIO_SERVICE_TOKEN', 'folio-test-token')
  vi.stubEnv('FOLIO_MANAGED_SOURCES_PATH', '')
}

afterEach(() => {
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

describe('Folio business fact snapshots', () => {
  it('captures static managed source fields and immutable Folio revision evidence', async () => {
    const pool = await fixture(); const client = pool
    const directory = mkdtempSync(join(tmpdir(), 'stoka-folio-static-'))
    const path = join(directory, 'managed.json')
    writeFileSync(path, JSON.stringify({ stoka: { products: { 'P-1': { productName: 'folio-product-1' } } } }))
    vi.stubEnv('FOLIO_MANAGED_SOURCES_PATH', path)
    vi.stubEnv('FOLIO_API_BASE_URL', 'https://folio.test')
    vi.stubEnv('FOLIO_SERVICE_TOKEN', 'folio-test-token')
    const fetchMock = mockSnapshots([managedProduct()])
    try {
      const id = await captureFolioBusinessSnapshot(client, { sourceTable: 'customer_plans', sourceRecordId: 'PLAN-1', ...source })
      const stored = await pool.query<{ id: string; fields: Record<string, unknown>; references: unknown }>('select id,fields,"references" from folio_business_snapshots where id=$1', [id])
      expect(stored.rows[0]).toMatchObject({ fields: { customerName: '本地客户', productName: 'Folio 产品', warehouseName: '本地仓库', region: '华东' }, references: [{ sourceTable: 'products', sourceRecordId: 'P-1', revisions: expect.any(Array) }] })
      expect(fetchMock).toHaveBeenCalledWith('https://folio.test/internal/consumers/stoka/source-snapshots', expect.objectContaining({ headers: expect.objectContaining({ 'x-folio-service-token': 'folio-test-token' }) }))
    } finally { rmSync(directory, { recursive: true, force: true }); await pool.end() }
  })

  it('uses an active dynamic Folio binding as managed even without a static file', async () => {
    const pool = await fixture(); const client = pool; configureFolio(); await activeBinding(pool, 'products', 'P-1', 'folio-product-1')
    mockSnapshots([managedProduct()])
    try {
      await captureFolioBusinessSnapshot(client, { sourceTable: 'inventory_snapshots', sourceRecordId: 'INV-1', productId: 'P-1', warehouseId: 'W-1' })
      expect((await folioBusinessSnapshotFields(pool, 'inventory_snapshots', ['INV-1'])).get('INV-1')).toMatchObject({ productName: 'Folio 产品', warehouseName: '本地仓库' })
    } finally { await pool.end() }
  })

  it('fails closed when a managed source lacks Folio version-service configuration', async () => {
    const pool = await fixture(); const client = pool; await activeBinding(pool, 'products', 'P-1', 'folio-product-1')
    vi.stubEnv('FOLIO_API_BASE_URL', ''); vi.stubEnv('FOLIO_SERVICE_TOKEN', ''); vi.stubEnv('FOLIO_MANAGED_SOURCES_PATH', '')
    try {
      await expect(captureFolioBusinessSnapshot(client, { sourceTable: 'customer_plans', sourceRecordId: 'PLAN-NO-CONFIG', productId: 'P-1', warehouseId: 'W-1' })).rejects.toMatchObject({ status: 503 })
      expect((await pool.query("select * from folio_business_snapshots where source_record_id='PLAN-NO-CONFIG'")).rows).toEqual([])
    } finally { await pool.end() }
  })

  it('keeps local source labels while replacing only managed source fields', async () => {
    const pool = await fixture(); const client = pool; configureFolio(); await activeBinding(pool, 'products', 'P-1', 'folio-product-1')
    mockSnapshots([managedProduct()])
    try {
      const id = await captureFolioBusinessSnapshot(client, { sourceTable: 'actual_pickups', sourceRecordId: 'PICKUP-1', ...source })
      const row = (await pool.query<{ fields: Record<string, unknown>; references: Array<{ sourceTable: string }> }>('select fields,"references" from folio_business_snapshots where id=$1', [id])).rows[0]!
      expect(row.fields).toMatchObject({ customerName: '本地客户', productName: 'Folio 产品', warehouseName: '本地仓库' })
      expect(row.references).toEqual([expect.objectContaining({ sourceTable: 'products' })])
    } finally { await pool.end() }
  })

  it.each([
    ['missing mapping', [] as Snapshot[]],
    ['not selectable', [managedProduct({ selectable: false })]],
  ])('rejects a dynamic managed source with %s', async (_label, snapshots) => {
    const pool = await fixture(); const client = pool; configureFolio(); await activeBinding(pool, 'products', 'P-1', 'folio-product-1'); mockSnapshots(snapshots)
    try {
      await expect(captureFolioBusinessSnapshot(client, { sourceTable: 'customer_plans', sourceRecordId: `PLAN-${_label}`, productId: 'P-1', warehouseId: 'W-1' })).rejects.toMatchObject({ status: 409 })
      expect((await pool.query('select * from folio_business_snapshots')).rows).toEqual([])
    } finally { await pool.end() }
  })

  it('requires a calculable SKU revision when a managed product is selected', async () => {
    const pool = await fixture(); const client = pool; configureFolio(); await activeBinding(pool, 'products', 'P-1', 'folio-product-1')
    mockSnapshots([managedProduct({ revisions: [{ recordId: 'folio-product-1', kind: 'products', version: 3, evidenceAt: '2026-09-20T00:00:00.000Z', fields: { 产品名称: 'Folio 产品' } }] })])
    try {
      await expect(captureFolioBusinessSnapshot(client, { sourceTable: 'customer_plans', sourceRecordId: 'PLAN-NO-SKU', productId: 'P-1', warehouseId: 'W-1' })).rejects.toMatchObject({ status: 409 })
    } finally { await pool.end() }
  })

  it('pins the first Folio result and does not replace it when Folio later changes', async () => {
    const pool = await fixture(); const client = pool; configureFolio(); await activeBinding(pool, 'products', 'P-1', 'folio-product-1')
    const fetchMock = mockSnapshots([managedProduct()])
    try {
      const first = await captureFolioBusinessSnapshot(client, { sourceTable: 'customer_plans', sourceRecordId: 'PLAN-PINNED', productId: 'P-1', warehouseId: 'W-1' })
      fetchMock.mockResolvedValueOnce(new Response(JSON.stringify({ snapshots: [managedProduct({ fields: { productName: 'Folio 已变更', region: '不应写入' }, revisions: [{ recordId: 'folio-product-1', kind: 'products', version: 4, evidenceAt: '2026-09-21T00:00:00.000Z', fields: { 产品名称: 'Folio 已变更' } }, { recordId: 'folio-sku-1', kind: 'skus', version: 99, evidenceAt: '2026-09-21T00:00:00.000Z', fields: { 所属产品: ['folio-product-1'], 每包装净重: 3, 净重单位: 'kg', 包装单位: '桶' } }] })] }), { status: 200, headers: { 'content-type': 'application/json' } }))
      const repeat = await captureFolioBusinessSnapshot(client, { sourceTable: 'customer_plans', sourceRecordId: 'PLAN-PINNED', productId: 'P-1', warehouseId: 'W-1' })
      expect(repeat).toBe(first)
      const stored = (await pool.query<{ fields: Record<string, unknown> }>('select fields from folio_business_snapshots where id=$1', [first])).rows[0]!
      expect(stored.fields).toMatchObject({ productName: 'Folio 产品' })
      expect(fetchMock).toHaveBeenCalledTimes(1)
    } finally { await pool.end() }
  })

  it('keeps an old plan and its SKU evidence when the same local product receives a new single-record snapshot', async () => {
    const pool = await fixture()
    configureFolio()
    try {
      const fieldBindings = { productName: { recordId: 'folio-product-1', fieldName: '产品名称' } }
      const recordLinks = [{ recordId: 'folio-sku-1', kind: 'skus' }]
      const recordVersions = { 'folio-product-1': 3, 'folio-sku-1': 5 }
      const fingerprint = { fields: { productName: 'Folio 产品' }, fieldBindings, recordLinks, configuration: { packageQuantity: '2', measureUnit: 'kg', packageUnit: '箱' }, recordVersions }
      await pool.query(`insert into folio_source_bindings (id,source_table,source_id,folio_record_id,status,field_bindings,record_versions,binding_fingerprint)
        values ('OLD-BIND','products','P-1','folio-sku-1','active',$1::jsonb,$2::jsonb,$3)`,
      [JSON.stringify({ fields: fieldBindings, recordLinks }), JSON.stringify(recordVersions), JSON.stringify(fingerprint)])
      await pool.query("update products set box_weight_kg=2, box_conversion_rate=500 where id='P-1'")
      await pool.query(`insert into customer_plans (id,customer_id,product_id,plan_start_date,plan_end_date,total_qty_ton,total_box_qty,source,status)
        values ('PLAN-OLD-SKU','C-1','P-1','2026-09-20','2026-09-20',2,1000,'manual','active')`)
      const readPlan = async () => (await pool.query("select * from customer_plans where id='PLAN-OLD-SKU'")).rows[0]
      const readProduct = async () => (await pool.query("select * from products where id='P-1'")).rows[0]
      const plan = await readPlan()
      const product = await readProduct()
      mockSnapshots([managedProduct()])
      const oldId = await captureFolioBusinessSnapshot(pool, { sourceTable: 'customer_plans', sourceRecordId: 'PLAN-OLD-SKU', ...source })
      const readSnapshot = async (id: string) => (await pool.query('select fields,"references" from folio_business_snapshots where id=$1', [id])).rows[0]
      const oldEvidence = await readSnapshot(oldId)
      const manifest = parseFolioProductIdentities({ records: [{ kind: 'products', id: 'folio-product-1', version: 4, legacySkuRecordIds: ['folio-sku-1'] }] })

      await expect(migrateFolioProductBindings(pool, manifest, false)).resolves.toMatchObject({ checked: 1, changed: 1, applied: false })
      expect((await pool.query('select folio_record_id from folio_source_bindings')).rows).toEqual([{ folio_record_id: 'folio-sku-1' }])
      await expect(migrateFolioProductBindings(pool, manifest, true)).resolves.toMatchObject({ checked: 1, changed: 1, applied: true })
      await expect(migrateFolioProductBindings(pool, manifest, true)).resolves.toMatchObject({ changed: 0 })

      const revisions = [{ recordId: 'folio-product-1', kind: 'products', version: 4, evidenceAt: '2026-11-19T00:00:00.000Z', fields: { 产品名称: 'Folio 产品', 产品全名: 'Folio 产品 2KG/箱', 每包装净重: 2, 净重单位: 'kg', 包装单位: '箱' } }]
      mockSnapshots([managedProduct({ revisions })])
      const newId = await captureFolioBusinessSnapshot(pool, { sourceTable: 'customer_plans', sourceRecordId: 'PLAN-NEW-PRODUCT', ...source })
      expect(await readSnapshot(newId)).toMatchObject({ fields: { productName: 'Folio 产品 2KG/箱', productId: 'P-1' }, references: [{ sourceRecordId: 'P-1', revisions }] })
      expect(await readSnapshot(oldId)).toEqual(oldEvidence)
      expect(await readPlan()).toEqual(plan)
      expect(await readProduct()).toEqual(product)
    } finally { await pool.end() }
  })

  it('rejects a different SKU under the same parent product instead of freezing the wrong stable identity', async () => {
    const pool = await fixture(); configureFolio()
    await activeBinding(pool, 'products', 'P-1', 'folio-sku-original')
    mockSnapshots([managedProduct()])
    try {
      await expect(captureFolioBusinessSnapshot(pool, { sourceTable: 'customer_plans', sourceRecordId: 'PLAN-WRONG-SKU', productId: 'P-1' })).rejects.toMatchObject({ status: 409 })
      expect((await pool.query('select id from folio_business_snapshots')).rows).toEqual([])
    } finally { await pool.end() }
  })

  it('does not backfill a legacy business fact from later binding record_versions', async () => {
    const pool = await fixture(); const client = pool
    await pool.query("insert into folio_business_snapshots(id,source_table,source_record_id,\"references\",fields) values('FOLIOFACT-OLD','customer_plans','PLAN-OLD','[]'::jsonb,'{\"productName\":\"旧本地产品\"}'::jsonb)")
    await activeBinding(pool, 'products', 'P-1', 'folio-product-1', [{ recordId: 'folio-product-1', version: 1 }, { recordId: 'folio-sku-old', version: 2 }])
    vi.stubEnv('FOLIO_API_BASE_URL', ''); vi.stubEnv('FOLIO_SERVICE_TOKEN', ''); vi.stubEnv('FOLIO_MANAGED_SOURCES_PATH', '')
    try {
      await expect(captureFolioBusinessSnapshot(client, { sourceTable: 'customer_plans', sourceRecordId: 'PLAN-OLD', productId: 'P-1' })).resolves.toBe('FOLIOFACT-OLD')
      const stored = (await pool.query<{ fields: Record<string, unknown>; references: unknown }>("select fields,\"references\" from folio_business_snapshots where id='FOLIOFACT-OLD'")) .rows[0]!
      expect(stored).toEqual({ fields: { productName: '旧本地产品' }, references: [] })
    } finally { await pool.end() }
  })
})
