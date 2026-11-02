import { expect, it } from 'vitest'
import { createTestPool } from '../../../tests/fixtures/testDb.js'
import { activateExistingBinding, stageExistingBinding } from './folioExistingBinding.js'
import { assertProductActive } from './masterDataService.js'

it('keeps the old customer usable while registration is pending, then adopts only shared fields on the same identity', async () => {
  const pool = await createTestPool(true)
  try {
    const old = (await pool.query<Record<string, unknown>>('select * from customers limit 1')).rows[0]!
    const sourceId = String(old.id)
    const binding = { folioRecordId: 'numbering-group', fields: { customerName: 'Folio核对后名称' }, fieldBindings: { customerName: { recordId: 'numbering-group', fieldName: '集团名称' } }, recordVersions: { 'numbering-group': 1 } }
    const input = { expectedSource: { customerName: old.customer_name }, recordVersions: binding.recordVersions }
    const staged = await stageExistingBinding(pool, 'customers', sourceId, binding, input, 'admin')
    expect((await pool.query('select * from customers where id=$1', [sourceId])).rows[0]).toEqual(old)
    await expect(stageExistingBinding(pool, 'customers', sourceId, binding, input, 'other')).rejects.toThrow('其他操作')
    await activateExistingBinding(pool, 'customers', sourceId, staged.fingerprint)
    expect((await pool.query('select * from customers where id=$1', [sourceId])).rows[0]).toEqual({ ...old, customer_name: binding.fields.customerName })
    expect((await stageExistingBinding(pool, 'customers', sourceId, binding, input, 'admin')).active).toBe(true)
    await expect(stageExistingBinding(pool, 'customers', sourceId, { ...binding, folioRecordId: 'different' }, input, 'admin')).rejects.toThrow('其他 Folio')
  } finally { await pool.end() }
})

it('rejects stale confirmation, packaging mismatch and source drift without rewriting old products or business codes', async () => {
  const pool = await createTestPool(true)
  try {
    const old = (await pool.query<Record<string, unknown>>("select * from products where status='active' limit 1")).rows[0]!
    const sourceId = String(old.id)
    const binding = { folioRecordId: 'numbering-sku', fields: { productName: 'Folio产品名称' }, fieldBindings: { productName: { recordId: 'numbering-product', fieldName: '产品名称' } }, recordLinks: [{ recordId: 'numbering-sku', kind: 'skus' }], recordVersions: { 'numbering-product': 1, 'numbering-sku': 2 }, configuration: { packageQuantity: old.box_weight_kg, measureUnit: 'kg', packageUnit: old.package_unit } }
    const input = { expectedSource: { productName: old.product_name }, recordVersions: binding.recordVersions }
    await expect(stageExistingBinding(pool, 'products', sourceId, binding, { ...input, recordVersions: {} }, 'admin')).rejects.toThrow('Folio 资料已变化')
    await expect(stageExistingBinding(pool, 'products', sourceId, { ...binding, configuration: { ...binding.configuration, packageQuantity: 99999 } }, input, 'admin')).rejects.toThrow('包装不一致')
    const staged = await stageExistingBinding(pool, 'products', sourceId, binding, input, 'admin')
    await expect(assertProductActive(pool, sourceId)).resolves.toBeUndefined()
    await pool.query('update products set product_name=$2 where id=$1', [sourceId, '关联期间的另一次修改'])
    await expect(activateExistingBinding(pool, 'products', sourceId, staged.fingerprint)).rejects.toThrow('关联期间发生变化')
    const current = (await pool.query('select * from products where id=$1', [sourceId])).rows[0]
    expect(current).toEqual({ ...old, product_name: '关联期间的另一次修改' })
    expect((await pool.query('select status from folio_source_bindings where source_table=$1 and source_id=$2', ['products', sourceId])).rows[0]?.status).toBe('pending')
  } finally { await pool.end() }
})
