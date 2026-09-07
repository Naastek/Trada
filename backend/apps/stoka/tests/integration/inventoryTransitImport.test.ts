import ExcelJS from 'exceljs'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { TEST_ONLY_PASSWORDS } from '../fixtures/testCredentials'
import { createSeededTestApp } from '../fixtures/testApp'

async function setup() {
  const { app, pool } = await createSeededTestApp()
  const admin = request.agent(app)
  await admin.post('/api/auth/login').send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin }).expect(200)
  const template = await admin.post('/api/inventory-import-templates').send({
    name: '库存与在途回归模板', totalRowPolicy: 'ignore', sheetProductMappings: { 产品A: 'SKU-001' },
    ignoredSheetNames: [], warehouseColumn: 'B', quantityColumn: 'C', dataStartRow: 3, quantityUnit: 'ton',
    warehouseMappings: { SHANGHAI: 'WH-001' },
  }).expect(201)
  return { admin, app, pool, templateId: template.body.row.id }
}

async function workbook(stock: unknown = 10, transit: unknown = 5) {
  const book = new ExcelJS.Workbook()
  const sheet = book.addWorksheet('产品A')
  sheet.addRow(['产品', '仓库', '库存', '在途'])
  sheet.addRow(['', '', '', 36])
  sheet.addRow(['', 'SHANGHAI', stock, transit])
  sheet.addRow(['合计', '', 9999, 9999])
  return Buffer.from(await book.xlsx.writeBuffer())
}

function preview(agent: ReturnType<typeof request.agent>, file: Buffer, templateId: string) {
  return agent.post('/api/inventory-transit/import/preview').field('templateId', templateId)
    .field('snapshotDate', '2026-09-01').field('scheduleYear', '2026').attach('file', file, 'combined.xlsx')
}

describe('unified inventory and transit import', () => {
  it.each([
    { SHANGHAI: 'WH-001', shanghai: 'WH-002' },
    { shanghai: 'WH-002', SHANGHAI: 'WH-001' },
    { SHANGHAI: 'WH-001', 'ＳＨＡＮＧＨＡＩ': null },
  ])('rejects conflicting legacy aliases before preview and keeps the original available for repair (%j)', async (mappings) => {
    const { admin, pool, templateId } = await setup()
    // Simulate an old stored definition; the current creation API already rejects conflicts.
    await pool.query('update inventory_import_templates set warehouse_mappings = $1::jsonb where id = $2', [JSON.stringify(mappings), templateId])
    const listed = await admin.get('/api/inventory-import-templates').expect(200)
    expect(listed.body.rows.find((row: { id: string }) => row.id === templateId).warehouseMappings).toEqual(mappings)
    const result = await preview(admin, await workbook(), templateId).expect(400)
    expect(result.body.message).toContain('冲突映射')
    expect(result.body.confirmationToken).toBeUndefined()
    await admin.post(`/api/inventory-import-templates/${templateId}/default`).expect(400)
    expect((await pool.query('select id from inventories')).rows).toEqual([])
    expect((await pool.query('select id from shipment_schedule_snapshots')).rows).toEqual([])
    expect((await pool.query('select warehouse_mappings from inventory_import_templates where id = $1', [templateId])).rows[0].warehouse_mappings).toEqual(mappings)
    // A broken definition must remain manageable after a replacement is saved.
    await admin.delete(`/api/inventory-import-templates/${templateId}`).expect(200)
    expect((await pool.query('select id from inventory_import_templates where id = $1', [templateId])).rows).toEqual([])
  })

  it('previews both sources and confirms both once without adding transit to stock', async () => {
    const { admin, pool, templateId } = await setup()
    const file = await workbook()
    const checked = await preview(admin, file, templateId).expect(200)
    expect(checked.body.summary).toMatchObject({ updateRows: 1, arrivalRows: 1, totalInventoryTon: '10.000', totalTransitTon: '5.000' })
    expect(checked.body.transitRows[0].availableDate).toBe('2026-09-06')
    const result = await admin.post('/api/inventory-transit/import/confirm')
      .set('X-Import-Preview-Token', checked.body.confirmationToken).field('templateId', templateId)
      .field('snapshotDate', '2026-09-01').field('scheduleYear', '2026').attach('file', file, 'combined.xlsx').expect(200)
    expect(result.body.transit.importedRows).toBe(1)
    expect((await pool.query("select on_hand_qty_ton from inventories where product_id = 'SKU-001' and warehouse_id = 'WH-001'")).rows.map((r) => Number(r.on_hand_qty_ton))).toEqual([10])
    expect((await pool.query('select quantity_ton from shipment_schedule_lines')).rows.map((r) => Number(r.quantity_ton))).toEqual([5])
    const replay = await admin.post('/api/inventory-transit/import/confirm')
      .set('X-Import-Preview-Token', checked.body.confirmationToken).field('templateId', templateId)
      .field('snapshotDate', '2026-09-01').field('scheduleYear', '2026').attach('file', file, 'combined.xlsx').expect(400)
    expect(replay.body.message).toContain('预检')
  })

  it.each([[-1, 5, 'inventory'], [10, -1, 'transit']])('blocks both datasets when either part is invalid (%s/%s)', async (stock, transit, dataType) => {
    const { admin, pool, templateId } = await setup()
    const result = await preview(admin, await workbook(stock, transit), templateId).expect(200)
    expect(result.body.errors.some((error: { dataType: string }) => error.dataType === dataType)).toBe(true)
    expect(result.body.confirmationToken).toBeUndefined()
    expect((await pool.query('select id from inventories')).rows).toEqual([])
    expect((await pool.query('select id from shipment_schedule_snapshots')).rows).toEqual([])
  })

  it('requires both write permissions for the combined import', async () => {
    const { app, pool, templateId } = await setup()
    const user = request.agent(app)
    await user.post('/api/auth/login').send({ username: 'jessie', password: TEST_ONLY_PASSWORDS.compatibleUser }).expect(200)
    const file = await workbook()
    for (const role of ['upstream_china', 'upstream_singapore', 'key_account']) {
      await pool.query("update users set role = $1 where username = 'jessie'", [role])
      await preview(user, file, templateId).expect(403)
      await user.get('/api/inventory-transit/import/templates').expect(403)
    }
    await pool.query("update users set role = 'sales_assistant' where username = 'jessie'")
    await preview(user, file, templateId).expect(200)
  })

  it.each(['2026-09-01', '2026-09-02'])('rejects a stock change after preview before touching either dataset (%s)', async (balanceDate) => {
    const { admin, pool, templateId } = await setup()
    const file = await workbook()
    const checked = await preview(admin, file, templateId).expect(200)
    await admin.post('/api/inventories').send({
      warehouseId: 'WH-001', productId: 'SKU-001', onHandQtyTon: 20, balanceDate,
    }).expect(201)
    await admin.post('/api/inventory-transit/import/confirm')
      .set('X-Import-Preview-Token', checked.body.confirmationToken).field('templateId', templateId)
      .field('snapshotDate', '2026-09-01').field('scheduleYear', '2026').attach('file', file, 'combined.xlsx').expect(400)
    expect((await pool.query('select on_hand_qty_ton from inventories')).rows.map((row) => Number(row.on_hand_qty_ton))).toEqual([20])
    expect((await pool.query('select id from shipment_schedule_snapshots')).rows).toEqual([])
  })
})
