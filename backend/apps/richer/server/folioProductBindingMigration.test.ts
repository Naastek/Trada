import { expect, it } from 'vitest'
import { createAutomaticFolioTestPool } from '../tests/fixtures/automaticFolioDb.js'
import { migrateFolioProductBindings, readProductIdentities } from './folioProductBindingMigration.js'

const identities = readProductIdentities({ records: [
  { kind: 'products', id: 'folio-product', version: 7, legacySkuRecordIds: ['folio-sku'] },
  { kind: 'entities', id: 'not-a-product', version: 1 },
] })
const metadata = {
  origin: 'automatic',
  fields: {
    name: { recordId: 'folio-product', fieldName: '产品名称' },
    specification: { recordId: 'folio-sku', fieldName: '规格名称' },
  },
  recordLinks: [{ kind: 'skus', recordId: 'folio-sku' }],
  automaticSnapshot: { fields: { name: '黄维艺', specification: '16KG/箱' }, configuration: { categoryId: 'cat' }, code: 'PRD-000001' },
}
const insertBinding = "insert into folio_source_bindings(id,source_table,source_id,folio_record_id,field_bindings,record_versions,status) values($1,'products',$2,$3,$4::jsonb,$5::jsonb,$6)"

it('repoints only the active product binding while preserving the original Richer identity and settings', async () => {
  const pool = createAutomaticFolioTestPool()
  const client = await pool.connect()
  try {
    await client.query("insert into categories(id,name) values('cat','Local category')")
    await client.query("insert into products(id,code,name,category_id,specification,unit) values('richer-product','PRD-000001','黄维艺','cat','16KG/箱','')")
    await client.query("insert into folio_source_availability(source_table,source_id,availability) values('products','richer-product','archived')")
    await client.query(insertBinding, ['binding', 'richer-product', 'folio-sku', JSON.stringify(metadata), '{"folio-product":5,"folio-sku":3}', 'active'])
    await expect(migrateFolioProductBindings(client, identities, false)).resolves.toEqual({ bindings: 1, applied: false })
    expect((await client.query('select folio_record_id from folio_source_bindings')).rows).toEqual([{ folio_record_id: 'folio-sku' }])
    await expect(migrateFolioProductBindings(client, identities, true)).resolves.toEqual({ bindings: 1, applied: true })
    expect((await client.query('select source_id,folio_record_id,field_bindings,record_versions,status from folio_source_bindings')).rows).toEqual([{
      source_id: 'richer-product',
      folio_record_id: 'folio-product',
      field_bindings: { ...metadata, fields: { ...metadata.fields, specification: { recordId: 'folio-product', fieldName: '规格名称' } }, recordLinks: [] },
      record_versions: { 'folio-product': 7 },
      status: 'active',
    }])
    expect((await client.query('select id,code,name,category_id,specification from products')).rows).toEqual([
      { id: 'richer-product', code: 'PRD-000001', name: '黄维艺', category_id: 'cat', specification: '16KG/箱' },
    ])
    expect((await client.query('select source_id,availability from folio_source_availability')).rows).toEqual([{ source_id: 'richer-product', availability: 'archived' }])
    await expect(migrateFolioProductBindings(client, identities, true)).resolves.toEqual({ bindings: 0, applied: true })
  } finally {
    client.release()
    await pool.end()
  }
})

it.each(['pending', 'conflict', 'wrong-parent', 'unknown-alias', 'missing-SKU-version'])('blocks a %s binding before touching local rows', async condition => {
  const pool = createAutomaticFolioTestPool()
  const client = await pool.connect()
  try {
    const fields = condition === 'wrong-parent' ? { ...metadata.fields, name: { recordId: 'other-parent', fieldName: '产品名称' } } : metadata.fields
    await client.query(insertBinding, ['binding', 'richer-product', condition === 'unknown-alias' ? 'unknown-sku' : 'folio-sku', JSON.stringify({ ...metadata, fields }), condition === 'missing-SKU-version' ? '{"folio-product":5}' : '{"folio-product":5,"folio-sku":3}', condition === 'pending' ? 'pending' : 'active'])
    if (condition === 'conflict') await client.query(insertBinding, ['other', 'other-product', 'folio-product', '{}', '{}', 'active'])
    await expect(migrateFolioProductBindings(client, identities, true)).rejects.toThrow('旧产品绑定需要核对')
    expect((await client.query("select folio_record_id from folio_source_bindings where id='binding'")).rows).toEqual([{ folio_record_id: condition === 'unknown-alias' ? 'unknown-sku' : 'folio-sku' }])
  } finally {
    client.release()
    await pool.end()
  }
})
