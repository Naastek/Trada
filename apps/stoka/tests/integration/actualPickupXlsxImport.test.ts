// @vitest-environment node
import ExcelJS from 'exceljs'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { confirmActualPickupImport } from '../../server/modules/actualPickup/actualPickupXlsxService'
import type { Queryable } from '../../server/shared/types'
import { createSeededTestApp } from '../fixtures/testApp'

async function loginAdmin(app: Parameters<typeof request.agent>[0]) {
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username: 'admin', password: 'Admin123!' }).expect(200)
  return agent
}

async function actualPickupWorkbook(): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('实际提货')
  sheet.addRow(['仓库名称', '产品名称', '发货日期', '提货吨数', '备注'])
  sheet.addRow(['上海仓', '土维艺起酥油', '20260508', 1.6, '批量导入'])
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

async function loadWorkbook(buffer: Buffer) {
  const workbook = new ExcelJS.Workbook()
  await workbook.xlsx.load(buffer as unknown as Parameters<typeof workbook.xlsx.load>[0])
  return workbook
}

type TransactionClientLike = Queryable & { connect: () => Promise<never>; release: () => void }
type ProductionLikePool = Queryable & { connect: () => Promise<TransactionClientLike> }

function productionLikePool(pool: Queryable): ProductionLikePool {
  const connectable = pool as Queryable & { connect: () => Promise<Queryable & { release: () => void }> }
  return {
    query: connectable.query.bind(connectable),
    connect: async () => {
      const client = await connectable.connect()
      return new Proxy(client, {
        get(target, prop, receiver) {
          if (prop === 'connect') {
            return async () => {
              throw new Error('nested connect attempted')
            }
          }
          const value = Reflect.get(target, prop, receiver)
          return typeof value === 'function' ? value.bind(target) : value
        },
      }) as TransactionClientLike
    },
  }
}

describe('actual pickup xlsx import', () => {
  it('does not reconnect a transaction client while confirming filled pickup data', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/inventories')
      .send({
        id: 'INV-PICKUP-XLSX',
        warehouseId: 'WH-001',
        productId: 'SKU-001',
        onHandQtyTon: 10,
        balanceDate: '2026-05-08',
      })
      .expect(201)

    const result = await confirmActualPickupImport(productionLikePool(pool), 'USER-ADMIN', 'CUST-001', await actualPickupWorkbook())

    expect(result.summary).toMatchObject({
      importRows: 1,
      errorRows: 0,
    })
  })

  it('round-trips downloaded pickup data by hidden product id when product names duplicate', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    await pool.query(
      `insert into products
        (id, product_code, product_name, product_family, specification, box_weight_kg, box_conversion_rate)
       values ('SKU-DUP-PICKUP', 'SKU-DUP-PICKUP', '土维艺起酥油', '起酥油系列', '16kg/箱', '16.000', '62.500')`,
    )
    await pool.query(
      `insert into product_customer_bindings (id, product_id, customer_id)
       values ('PCB-SKU-DUP-PICKUP-CUST-001', 'SKU-DUP-PICKUP', 'CUST-001')`,
    )
    await agent
      .post('/api/inventories')
      .send({
        id: 'INV-PICKUP-DUP',
        warehouseId: 'WH-001',
        productId: 'SKU-DUP-PICKUP',
        onHandQtyTon: 10,
        balanceDate: '2026-05-08',
      })
      .expect(201)

    const response = await agent
      .get('/api/actual-pickups/template?customerId=CUST-001')
      .buffer(true)
      .parse(parseBinary)
      .expect(200)
    const workbook = await loadWorkbook(response.body)
    const sheet = workbook.worksheets[0]
    expect(sheet.getColumn(6).hidden).toBe(true)
    expect(sheet.getRow(1).getCell(6).value).toBe('产品系统ID')
    let foundDuplicateProductRow = false
    for (let rowNumber = 2; rowNumber <= sheet.rowCount; rowNumber += 1) {
      const row = sheet.getRow(rowNumber)
      if (row.getCell(1).value === '上海仓' && row.getCell(6).value === 'SKU-DUP-PICKUP') {
        row.getCell(3).value = '20260508'
        row.getCell(4).value = 2
        row.getCell(5).value = '隐藏 ID 回传'
        foundDuplicateProductRow = true
        break
      }
    }
    expect(foundDuplicateProductRow).toBe(true)
    const buffer = Buffer.from(await workbook.xlsx.writeBuffer())

    await agent
      .post('/api/actual-pickups/import/confirm?customerId=CUST-001')
      .attach('file', buffer, 'pickups.xlsx')
      .expect(200)

    const imported = await pool.query<{ count: string }>(
      `select count(*)::text as count
       from actual_pickups
       where product_id = 'SKU-DUP-PICKUP'
         and warehouse_id = 'WH-001'
         and outbound_date = '2026-05-08'`,
    )
    expect(imported.rows[0].count).toBe('1')
  })
})
