// @vitest-environment node
import ExcelJS from 'exceljs'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { createSeededTestApp } from '../fixtures/testApp'

async function loginAdmin(app: Parameters<typeof request.agent>[0]) {
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username: 'admin', password: 'Admin123!' }).expect(200)
  return agent
}

async function inventoryWorkbook(rows: unknown[][]): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('当前库存')
  sheet.addRow(['仓库名称', '产品名称', 'SKU 名称', '当前库存余量', '余量日期', '备注'])
  for (const row of rows) {
    sheet.addRow(row)
  }
  const buffer = await workbook.xlsx.writeBuffer()
  return Buffer.from(buffer)
}

function parseBinary(response: request.Response, callback: (error: Error | null, body: Buffer) => void) {
  response.setEncoding('binary')
  let data = ''
  response.on('data', (chunk: string) => {
    data += chunk
  })
  response.on('end', () => {
    callback(null, Buffer.from(data, 'binary'))
  })
}

function dateText(value: unknown): string {
  return value instanceof Date ? value.toISOString().slice(0, 10) : String(value)
}

describe('inventory xlsx import', () => {
  it('downloads a fixed template expanded by every active warehouse and SKU', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    const response = await agent.get('/api/inventories/template').buffer(true).parse(parseBinary).expect(200)
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(response.body)

    const sheet = workbook.worksheets[0]
    expect(sheet.getRow(1).values).toEqual([
      undefined,
      '仓库名称',
      '产品名称',
      'SKU 名称',
      '当前库存余量',
      '余量日期',
      '备注',
    ])
    expect(sheet.rowCount).toBe(21)
    expect(
      sheet
        .getRows(2, 20)
        ?.some((row) => row.getCell(1).value === '上海仓' && row.getCell(2).value === '土维艺起酥油' && row.getCell(3).value === 'SKU-001'),
    ).toBe(true)
  })

  it('imports filled rows while preserving omitted inventory records and balance dates', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/inventories')
      .send({
        id: 'INV-KEEP',
        warehouseId: 'WH-003',
        productId: 'SKU-001',
        onHandQtyTon: 88,
        balanceDate: '2026-05-01',
      })
      .expect(201)

    const keepSnapshotCountBefore = await pool.query<{ count: string }>(
      "select count(*) as count from inventory_snapshots where warehouse_id = 'WH-003' and product_id = 'SKU-001'",
    )
    const workbook = await inventoryWorkbook([['上海仓', '土维艺起酥油', 'SKU-001', 0, '2026-05-06', '盘库清零']])

    const preview = await agent
      .post('/api/inventories/import/preview')
      .attach('file', workbook, 'inventory.xlsx')
      .expect(200)
    expect(preview.body.summary).toMatchObject({
      totalRows: 1,
      updateRows: 1,
      zeroRows: 1,
      skippedRows: 0,
      missingSystemRows: 19,
      errorRows: 0,
    })

    await agent.post('/api/inventories/import/confirm').attach('file', workbook, 'inventory.xlsx').expect(200)

    const updated = await pool.query<{
      on_hand_qty_ton: string
      balance_date: string
      update_source: string
    }>(
      `select on_hand_qty_ton, balance_date, update_source
       from inventories
       where warehouse_id = 'WH-001' and product_id = 'SKU-001'
       order by update_time desc
       limit 1`,
    )
    expect(Number(updated.rows[0].on_hand_qty_ton)).toBe(0)
    expect(updated.rows[0].update_source).toBe('xlsx_import')
    expect(dateText(updated.rows[0].balance_date)).toBe('2026-05-06')

    const preserved = await pool.query<{
      on_hand_qty_ton: string
      balance_date: string
    }>(
      `select on_hand_qty_ton, balance_date
       from inventories
       where warehouse_id = 'WH-003' and product_id = 'SKU-001'`,
    )
    expect(Number(preserved.rows[0].on_hand_qty_ton)).toBe(88)
    expect(dateText(preserved.rows[0].balance_date)).toBe('2026-05-01')

    const keepSnapshotCountAfter = await pool.query<{ count: string }>(
      "select count(*) as count from inventory_snapshots where warehouse_id = 'WH-003' and product_id = 'SKU-001'",
    )
    expect(keepSnapshotCountAfter.rows[0].count).toBe(keepSnapshotCountBefore.rows[0].count)

    const importedSnapshot = await pool.query<{ balance_date: string; source: string }>(
      `select balance_date, source
       from inventory_snapshots
       where warehouse_id = 'WH-001' and product_id = 'SKU-001'
       order by snapshot_at desc
       limit 1`,
    )
    expect(dateText(importedSnapshot.rows[0].balance_date)).toBe('2026-05-06')
    expect(importedSnapshot.rows[0].source).toBe('xlsx_import')
  })

  it('rejects impossible balance dates during preview', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const workbook = await inventoryWorkbook([['上海仓', '土维艺起酥油', 'SKU-001', 100, '2026-02-31', '非法日期']])

    const preview = await agent
      .post('/api/inventories/import/preview')
      .attach('file', workbook, 'inventory.xlsx')
      .expect(200)

    expect(preview.body.summary.errorRows).toBe(1)
    expect(preview.body.errors[0]).toMatchObject({
      rowNumber: 2,
      message: '填写库存余量时余量日期必填且格式必须正确',
    })
  })

  it('preserves existing expiry dates when importing stock balances', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/inventories')
      .send({
        id: 'INV-EXPIRY',
        warehouseId: 'WH-001',
        productId: 'SKU-001',
        onHandQtyTon: 88,
        balanceDate: '2026-05-01',
        expiryDate: '2026-12-31',
      })
      .expect(201)
    const workbook = await inventoryWorkbook([['上海仓', '土维艺起酥油', 'SKU-001', 99, '2026-05-06', '保留到期日']])

    await agent.post('/api/inventories/import/confirm').attach('file', workbook, 'inventory.xlsx').expect(200)

    const row = await pool.query<{ expiry_date: string | Date }>(
      `select expiry_date
       from inventories
       where id = 'INV-EXPIRY'`,
    )
    expect(dateText(row.rows[0].expiry_date)).toBe('2026-12-31')
  })
})
