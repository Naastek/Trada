// @vitest-environment node
import { TEST_ONLY_PASSWORDS } from '../fixtures/testCredentials'
import ExcelJS from 'exceljs'
import request from 'supertest'
import { describe, expect, it, vi } from 'vitest'
import { createSeededTestApp } from '../fixtures/testApp'
import { confirmInventoryImport } from '../../server/modules/inventory/inventoryXlsxService'
import type { Queryable } from '../../server/shared/types'

async function loginAdmin(app: Parameters<typeof request.agent>[0]) {
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin }).expect(200)
  return agent
}

async function inventoryWorkbook(rows: unknown[][]): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('当前库存')
  sheet.addRow(['仓库名称', '产品名称', '当前库存余量', '余量日期', '备注'])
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

async function completedInventoryTemplate(
  agent: Awaited<ReturnType<typeof loginAdmin>>,
  customize?: (sheet: ExcelJS.Worksheet) => void,
): Promise<Buffer> {
  const response = await agent.get('/api/inventories/template').buffer(true).parse(parseBinary).expect(200)
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(response.body)
  const sheet = workbook.worksheets[0]
  for (let rowNumber = 2; rowNumber <= sheet.rowCount; rowNumber += 1) {
    const row = sheet.getRow(rowNumber)
    row.getCell(3).value = 1
    row.getCell(4).value = '20260506'
  }
  customize?.(sheet)
  const buffer = await workbook.xlsx.writeBuffer()
  return Buffer.from(buffer)
}

function findTemplateRow(sheet: ExcelJS.Worksheet, warehouseName: string, productName: string): ExcelJS.Row {
  for (let rowNumber = 2; rowNumber <= sheet.rowCount; rowNumber += 1) {
    const row = sheet.getRow(rowNumber)
    if (row.getCell(1).value === warehouseName && row.getCell(2).value === productName) return row
  }
  throw new Error(`Missing template row for ${warehouseName}/${productName}`)
}

function dateText(value: unknown): string {
  return value instanceof Date ? value.toISOString().slice(0, 10) : String(value)
}

function visibleHeaders(sheet: ExcelJS.Worksheet) {
  const values: string[] = []
  sheet.getRow(1).eachCell((cell, columnNumber) => {
    if (!sheet.getColumn(columnNumber).hidden) values.push(String(cell.value))
  })
  return values
}

type TransactionClientLike = Queryable & { connect: () => Promise<never>; release: () => void }
type ProductionLikePool = Queryable & { connect: () => Promise<TransactionClientLike> }

function productionLikePool(pool: Queryable): {
  nestedConnect: ReturnType<typeof vi.fn>
  pool: ProductionLikePool
} {
  const connectable = pool as Queryable & { connect: () => Promise<Queryable & { release: () => void }> }
  const nestedConnect = vi.fn(async () => {
    throw new Error('nested connect attempted')
  })
  return { nestedConnect, pool: {
    query: connectable.query.bind(connectable),
    connect: async () => {
      const client = await connectable.connect()
      return new Proxy(client, {
        get(target, prop, receiver) {
          if (prop === 'connect') return nestedConnect
          const value = Reflect.get(target, prop, receiver)
          return typeof value === 'function' ? value.bind(target) : value
        },
      }) as TransactionClientLike
    },
  } }
}

describe('inventory xlsx import', () => {
  it('downloads a fixed template expanded by every active warehouse and product without SKU columns', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    const response = await agent.get('/api/inventories/template').buffer(true).parse(parseBinary).expect(200)
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(response.body)

    const sheet = workbook.worksheets[0]
    expect(visibleHeaders(sheet)).toEqual([
      '仓库名称',
      '产品名称',
      '当前库存余量',
      '余量日期',
      '备注',
    ])
    expect(sheet.getColumn(6).hidden).toBe(true)
    expect(sheet.getRow(1).getCell(6).value).toBe('产品系统ID')
    expect(sheet.rowCount).toBe(21)
    expect(
      sheet
        .getRows(2, 20)
        ?.some((row) => row.getCell(1).value === '上海仓' && row.getCell(2).value === '土维艺起酥油'),
    ).toBe(true)
  })

  it('round-trips downloaded inventory data by hidden product id when product names duplicate', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    await pool.query(
      `insert into products
        (id, product_code, product_name, product_family, specification, box_weight_kg, box_conversion_rate)
       values ('SKU-DUP-INVENTORY', 'SKU-DUP-INVENTORY', '土维艺起酥油', '起酥油系列', '16kg/箱', '16.000', '62.500')`,
    )

    const workbook = await completedInventoryTemplate(agent)
    const preview = await agent
      .post('/api/inventories/import/preview')
      .attach('file', workbook, 'inventory.xlsx')
      .expect(200)

    expect(preview.body.summary).toMatchObject({
      totalRows: 30,
      updateRows: 30,
      missingSystemRows: 0,
      errorRows: 0,
    })

    await agent.post('/api/inventories/import/confirm').attach('file', workbook, 'inventory.xlsx').expect(200)

    const imported = await pool.query<{ count: string }>(
      `select count(*)::text as count
       from inventories
       where product_id = 'SKU-DUP-INVENTORY'`,
    )
    expect(imported.rows[0].count).toBe('10')
  })

  it('rejects workbooks that omit enabled warehouse and product rows', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const workbook = await inventoryWorkbook([['上海仓', '土维艺起酥油', 0, '2026-05-06', '盘库清零']])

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
      errorRows: 1,
    })
    expect(preview.body.errors[0]).toMatchObject({
      rowNumber: 1,
      message: '库存模板缺少 19 个系统仓库和产品组合，请从当前模板完整上传',
    })

    await agent.post('/api/inventories/import/confirm').attach('file', workbook, 'inventory.xlsx').expect(400)
  })

  it('imports a complete inventory template as a full stock sync and accepts compact dates', async () => {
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

    const workbook = await completedInventoryTemplate(agent, (sheet) => {
      const shanghaiSku = findTemplateRow(sheet, '上海仓', '土维艺起酥油')
      shanghaiSku.getCell(3).value = 0
      shanghaiSku.getCell(5).value = '盘库清零'
    })

    const preview = await agent
      .post('/api/inventories/import/preview')
      .attach('file', workbook, 'inventory.xlsx')
      .expect(200)
    expect(preview.body.summary).toMatchObject({
      totalRows: 20,
      updateRows: 20,
      zeroRows: 1,
      skippedRows: 0,
      missingSystemRows: 0,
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
    expect(updated.rows[0].update_source).toBe('alignment')
    expect(dateText(updated.rows[0].balance_date)).toBe('2026-05-06')

    const synced = await pool.query<{
      on_hand_qty_ton: string
      balance_date: string
    }>(
      `select on_hand_qty_ton, balance_date
       from inventories
       where warehouse_id = 'WH-003' and product_id = 'SKU-001'`,
    )
    expect(Number(synced.rows[0].on_hand_qty_ton)).toBe(1)
    expect(dateText(synced.rows[0].balance_date)).toBe('2026-05-06')

    const importedSnapshot = await pool.query<{ balance_date: string; source: string }>(
      `select balance_date, source
       from inventory_snapshots
       where warehouse_id = 'WH-001' and product_id = 'SKU-001'
       order by snapshot_at desc
       limit 1`,
    )
    expect(dateText(importedSnapshot.rows[0].balance_date)).toBe('2026-05-06')
    expect(importedSnapshot.rows[0].source).toBe('alignment')
  })

  it('does not reconnect a transaction client while confirming a filled inventory data file', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const workbook = await completedInventoryTemplate(agent)

    const productionLike = productionLikePool(pool)
    const client = await productionLike.pool.connect()
    await client.query('begin')
    const result = await confirmInventoryImport(client, 'USER-ADMIN', workbook)
    await client.query('commit')
    client.release()

    expect(result.summary).toMatchObject({
      updateRows: 20,
      errorRows: 0,
    })
    expect(productionLike.nestedConnect).not.toHaveBeenCalled()
  })

  it('rejects impossible balance dates during preview', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const workbook = await completedInventoryTemplate(agent, (sheet) => {
      const shanghaiSku = findTemplateRow(sheet, '上海仓', '土维艺起酥油')
      shanghaiSku.getCell(3).value = 100
      shanghaiSku.getCell(4).value = '2026-02-31'
      shanghaiSku.getCell(5).value = '非法日期'
    })

    const preview = await agent
      .post('/api/inventories/import/preview')
      .attach('file', workbook, 'inventory.xlsx')
      .expect(200)

    expect(preview.body.summary.errorRows).toBe(1)
    expect(preview.body.errors).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          message: '填写库存余量时余量日期必填且格式必须正确',
        }),
      ]),
    )
  })

  it('rejects precision and range overflow identically during inventory preview and confirm', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const workbook = await completedInventoryTemplate(agent, (sheet) => {
      findTemplateRow(sheet, '上海仓', '土维艺起酥油').getCell(3).value = '1.0001'
      findTemplateRow(sheet, '上海仓', '紫维艺起酥油').getCell(3).value = '1000000000'
    })

    const preview = await agent
      .post('/api/inventories/import/preview')
      .attach('file', workbook, 'inventory.xlsx')
      .expect(200)
    expect(preview.body.summary.errorRows).toBe(2)
    expect(preview.body.errors.map((row: { message: string }) => row.message)).toEqual([
      '当前库存余量最多支持 3 位小数',
      '当前库存余量不能超过 999999999.999',
    ])

    await agent.post('/api/inventories/import/confirm').attach('file', workbook, 'inventory.xlsx').expect(400)
    const persisted = await pool.query<{ count: number }>(
      "select count(*)::int as count from inventories where on_hand_qty_ton in (1.0001, 1000000000)",
    )
    expect(persisted.rows[0]?.count).toBe(0)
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
    const workbook = await completedInventoryTemplate(agent, (sheet) => {
      const shanghaiSku = findTemplateRow(sheet, '上海仓', '土维艺起酥油')
      shanghaiSku.getCell(3).value = 99
      shanghaiSku.getCell(5).value = '保留到期日'
    })

    await agent.post('/api/inventories/import/confirm').attach('file', workbook, 'inventory.xlsx').expect(200)

    const row = await pool.query<{ expiry_date: string | Date }>(
      `select expiry_date
       from inventories
       where id = 'INV-EXPIRY'`,
    )
    expect(dateText(row.rows[0].expiry_date)).toBe('2026-12-31')
  })

  it('records manual inventory alignments with alignment snapshots and operation logs', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/inventories')
      .send({
        id: 'INV-MANUAL-ALIGN',
        warehouseId: 'WH-001',
        productId: 'SKU-001',
        onHandQtyTon: '10.000',
        balanceDate: '2026-06-01',
      })
      .expect(201)

    const aligned = await agent
      .post('/api/inventories/align')
      .send({
        id: 'INV-MANUAL-ALIGN',
        warehouseId: 'WH-001',
        productId: 'SKU-001',
        onHandQtyTon: '18.500',
        balanceDate: '2026-06-02',
        reason: '盘点差异对齐',
      })
      .expect(200)

    expect(aligned.body.row).toMatchObject({
      id: 'INV-MANUAL-ALIGN',
      onHandQtyTon: '18.500',
      updateSource: 'manual_alignment',
    })

    const snapshot = await pool.query<{ source: string; on_hand_qty_ton: string; balance_date: string }>(
      `select source, on_hand_qty_ton, balance_date
       from inventory_snapshots
       where warehouse_id = 'WH-001' and product_id = 'SKU-001'
       order by snapshot_at desc
       limit 1`,
    )
    expect(snapshot.rows[0].source).toBe('manual_alignment')
    expect(Number(snapshot.rows[0].on_hand_qty_ton)).toBe(18.5)
    expect(dateText(snapshot.rows[0].balance_date)).toBe('2026-06-02')

    const logs = await pool.query<{ action_type: string; object_type: string; object_id: string; reason: string | null }>(
      `select action_type, object_type, object_id, reason
       from operation_logs
       where object_id = 'INV-MANUAL-ALIGN'
       order by created_at desc
       limit 1`,
    )
    expect(logs.rows[0]).toMatchObject({
      action_type: 'inventory_manual_alignment',
      object_type: 'inventory',
      object_id: 'INV-MANUAL-ALIGN',
      reason: '盘点差异对齐',
    })
  })
})
