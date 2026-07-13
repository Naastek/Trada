// @vitest-environment node
import { TEST_ONLY_PASSWORDS } from '../fixtures/testCredentials'
import ExcelJS from 'exceljs'
import request from 'supertest'
import { describe, expect, it, vi } from 'vitest'
import { confirmActualPickupImport, previewActualPickupImport } from '../../server/modules/actualPickup/actualPickupXlsxService'
import type { Queryable } from '../../server/shared/types'
import { createSeededTestApp } from '../fixtures/testApp'

async function loginAdmin(app: Parameters<typeof request.agent>[0]) {
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin }).expect(200)
  return agent
}

async function customerOrderWorkbook(): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('客户订单')
  sheet.addRow(['客户', '仓库名称', 'SKU 名称', '出货日期', '订单吨数', '备注'])
  sheet.addRow(['塔斯汀', '上海仓', '土维艺起酥油', '20260508', 1.6, '批量导入'])
  const buffer = await workbook.xlsx.writeBuffer()
  return Buffer.from(buffer)
}

async function invalidNumericCustomerOrderWorkbook(): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('客户订单')
  sheet.addRow(['客户', '仓库名称', 'SKU 名称', '出货日期', '订单吨数', '备注'])
  sheet.addRow(['塔斯汀', '上海仓', '土维艺起酥油', '20260508', '1.0001', '精度超限'])
  sheet.addRow(['塔斯汀', '上海仓', '土维艺起酥油', '20260509', '1000000000', '范围超限'])
  sheet.addRow(['塔斯汀', '上海仓', '土维艺起酥油', '20260510', '1.001', '非整箱'])
  sheet.addRow(['塔斯汀', '上海仓', '土维艺起酥油', '20260511', '999999999.984', '箱数超限'])
  return Buffer.from(await workbook.xlsx.writeBuffer())
}

async function twelveKgCustomerOrderWorkbook(): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('客户订单')
  sheet.addRow(['客户', '仓库名称', 'SKU 名称', '出库日期', '到货日期', '订单箱数', '订单吨数', '备注'])
  sheet.addRow(['塔斯汀', '上海仓', '十二公斤导入产品', '', '2026-05-10', 1, '0.012', '十二公斤精确导入'])
  sheet.addRow(['塔斯汀', '上海仓', '十六点五公斤导入产品', '', '2026-05-11', 1, '0.017', '小数箱重四舍五入导入'])
  sheet.addRow(['塔斯汀', '上海仓', '十六点五公斤导入产品', '', '2026-05-12', '', '0.017', '小数箱重仅吨数导入'])
  return Buffer.from(await workbook.xlsx.writeBuffer())
}

async function legacyCustomerOrderWorkbookWithoutCustomer(): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('客户订单')
  sheet.addRow(['仓库名称', 'SKU 名称', '出货日期', '订单吨数', '备注'])
  sheet.addRow(['上海仓', '土维艺起酥油', '20260508', 1.6, '旧模板'])
  const buffer = await workbook.xlsx.writeBuffer()
  return Buffer.from(buffer)
}

async function mismatchedCustomerOrderWorkbook(): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('客户订单')
  sheet.addRow(['客户', '仓库名称', 'SKU 名称', '出货日期', '订单吨数', '备注'])
  sheet.addRow(['正新鸡排', '上海仓', '土维艺起酥油', '20260508', 1.6, '客户不匹配'])
  const buffer = await workbook.xlsx.writeBuffer()
  return Buffer.from(buffer)
}

async function shorthandCustomerOrderWorkbook(): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('客户订单')
  sheet.addRow(['客户', '仓库名称', 'SKU 名称', '出库日期', '到货日期', '订单箱数', '订单吨数', '备注'])
  sheet.addRow(['正新', '福建厦门仓', '紫维艺起酥油', { formula: 'E2-1', result: new Date('2026-06-03') }, '2026-06-04', 1000, { formula: 'F2*0.016', result: 16 }, '按简称导入'])
  const buffer = await workbook.xlsx.writeBuffer()
  return Buffer.from(buffer)
}

async function mismatchedReservedRowWorkbook(): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('客户订单')
  sheet.addRow(['客户', '仓库名称', 'SKU 名称', '出库日期', '到货日期', '订单箱数', '订单吨数', '备注'])
  sheet.addRow(['塔斯汀', '上海仓', '土维艺起酥油', '', '2026-05-10', 10, '', '有效订单'])
  sheet.addRow(['正新鸡排', '上海仓', '土维艺起酥油', '', '', '', '', ''])
  const buffer = await workbook.xlsx.writeBuffer()
  return Buffer.from(buffer)
}

async function multiDateCustomerOrderWorkbook(): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('客户订单')
  sheet.addRow(['客户', '仓库名称', 'SKU 名称', '出货日期', '订单吨数', '备注'])
  sheet.addRow(['塔斯汀', '上海仓', '土维艺起酥油', '20260508', 1.6, '第一天订单'])
  sheet.addRow(['塔斯汀', '上海仓', '土维艺起酥油', '20260509', 2.4, '第二天订单'])
  const buffer = await workbook.xlsx.writeBuffer()
  return Buffer.from(buffer)
}

async function arrivalDateCustomerOrderWorkbook(): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('客户订单')
  sheet.addRow(['客户', '仓库名称', 'SKU 名称', '出库日期', '到货日期', '订单箱数', '订单吨数', '备注'])
  sheet.addRow(['塔斯汀', '上海仓', '土维艺起酥油', '1999-01-01', 46150, 999, 1.6, '按吨数优先'])
  sheet.addRow([
    '塔斯汀',
    '上海仓',
    '土维艺起酥油',
    { formula: 'E3-1', result: '#VALUE!' },
    '',
    '',
    { formula: 'F3/62.5', result: '#VALUE!' },
    '',
  ])
  sheet.addRow(['塔斯汀', '上海仓', '土维艺起酥油', '', '2026-05-10', 10, '', '按箱数换算'])
  const buffer = await workbook.xlsx.writeBuffer()
  return Buffer.from(buffer)
}

async function duplicateBusinessKeyCustomerOrderWorkbook(): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('客户订单')
  sheet.addRow(['客户', '仓库名称', 'SKU 名称', '出库日期', '到货日期', '订单箱数', '订单吨数', '备注'])
  sheet.addRow(['塔斯汀', '上海仓', '土维艺起酥油', '', '2026-05-08', 1000, 16, '第一批'])
  sheet.addRow(['塔斯汀', '上海仓', '土维艺起酥油', '', '2026-05-08', 20, 0.32, '补充批'])
  const buffer = await workbook.xlsx.writeBuffer()
  return Buffer.from(buffer)
}

async function fractionalDuplicateBusinessKeyCustomerOrderWorkbook(): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('客户订单')
  sheet.addRow(['客户', '仓库名称', 'SKU 名称', '出库日期', '到货日期', '订单箱数', '订单吨数', '备注'])
  sheet.addRow(['塔斯汀', '上海仓', '土维艺起酥油', '', '2026-05-08', 1, 0.016, '第一箱'])
  sheet.addRow(['塔斯汀', '上海仓', '土维艺起酥油', '', '2026-05-08', 8, 0.128, '后八箱'])
  const buffer = await workbook.xlsx.writeBuffer()
  return Buffer.from(buffer)
}

async function oldArrivalDcCustomerOrderWorkbook(): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('客户订单')
  sheet.addRow(['客户', '仓库名称', 'SKU 名称', '到货DC', '出库日期', '到货日期', '订单箱数', '订单吨数', '备注'])
  sheet.addRow(['塔斯汀', '上海仓', '土维艺起酥油', '杭州库', '', '2026-05-08', 1000, 16, '旧 DC 列'])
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

function productionLikePool(
  pool: Queryable,
  nestedConnect: () => Promise<never> = async () => {
    throw new Error('nested connect attempted')
  },
): ProductionLikePool {
  const connectable = pool as Queryable & { connect: () => Promise<Queryable & { release: () => void }> }
  return {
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
  }
}

describe('customer order xlsx import', () => {
  it('uses exact numeric(12,3) validation during both order preview and confirm', async () => {
    const { pool } = await createSeededTestApp()
    const workbook = await invalidNumericCustomerOrderWorkbook()

    const preview = await previewActualPickupImport(productionLikePool(pool), 'CUST-001', workbook)
    expect(preview.summary).toMatchObject({ importRows: 0, errorRows: 4 })
    expect(preview.errors).toEqual([
      { rowNumber: 2, message: '订单吨数最多支持 3 位小数' },
      { rowNumber: 3, message: '订单吨数不能超过 999999999.999' },
      { rowNumber: 4, message: '订单吨数必须符合整箱，不能出现小数箱' },
      { rowNumber: 5, message: '订单箱数不能超过 2147483647' },
    ])
    await expect(confirmActualPickupImport(
      productionLikePool(pool),
      'USER-ADMIN',
      'CUST-001',
      workbook,
    )).rejects.toMatchObject({ status: 400, message: '客户订单数据文件存在错误' })
    expect((await pool.query("select 1 from actual_pickups where remark in ('精度超限', '范围超限', '非整箱', '箱数超限')")).rowCount).toBe(0)
  })

  it('uses exact 12kg weight in preview, confirm, and ROUNDed template formulas', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    await pool.query(
      `insert into products
        (id, product_code, product_name, product_family, specification, box_weight_kg, box_conversion_rate)
       values
         ('SKU-12KG-XLSX', 'SKU-12KG-XLSX', '十二公斤导入产品', '精确箱重系列', '12kg/箱', 12.000, 83.333),
         ('SKU-16-5KG-XLSX', 'SKU-16-5KG-XLSX', '十六点五公斤导入产品', '精确箱重系列', '16.5kg/箱', 16.500, 60.606)`,
    )
    await pool.query(
      `insert into product_customer_bindings (id, product_id, customer_id)
       values
         ('PCB-12KG-XLSX', 'SKU-12KG-XLSX', 'CUST-001'),
         ('PCB-16-5KG-XLSX', 'SKU-16-5KG-XLSX', 'CUST-001')`,
    )
    const workbook = await twelveKgCustomerOrderWorkbook()
    const preview = await previewActualPickupImport(productionLikePool(pool), 'CUST-001', workbook)
    expect(preview).toMatchObject({
      summary: { importRows: 3, errorRows: 0 },
      rows: [{ qtyTon: '0.012' }, { qtyTon: '0.017' }, { qtyTon: '0.017' }],
    })
    await confirmActualPickupImport(productionLikePool(pool), 'USER-ADMIN', 'CUST-001', workbook)
    const imported = (await pool.query<{ qty_ton: string | number; box_qty: number }>(
      "select qty_ton, box_qty from actual_pickups where remark = '十二公斤精确导入'",
    )).rows[0]
    expect(Number(imported?.qty_ton)).toBe(0.012)
    expect(Number(imported?.box_qty)).toBe(1)
    const roundedImport = (await pool.query<{ qty_ton: string | number; box_qty: number }>(
      "select qty_ton, box_qty from actual_pickups where remark = '小数箱重四舍五入导入'",
    )).rows[0]
    expect(Number(roundedImport?.qty_ton)).toBe(0.017)
    expect(Number(roundedImport?.box_qty)).toBe(1)
    const tonOnlyImport = (await pool.query<{ qty_ton: string | number; box_qty: number }>(
      "select qty_ton, box_qty from actual_pickups where remark = '小数箱重仅吨数导入'",
    )).rows[0]
    expect(Number(tonOnlyImport?.qty_ton)).toBe(0.017)
    expect(Number(tonOnlyImport?.box_qty)).toBe(1)

    const response = await agent.get('/api/customer-orders/template?customerId=CUST-001').buffer(true).parse(parseBinary).expect(200)
    const template = await loadWorkbook(response.body)
    const sheet = template.worksheets[0]
    let formula = ''
    for (let rowNumber = 2; rowNumber <= sheet.rowCount; rowNumber += 1) {
      if (sheet.getCell(rowNumber, 3).value === '十二公斤导入产品') {
        formula = String((sheet.getCell(rowNumber, 7).value as { formula?: string } | null)?.formula ?? '')
        break
      }
    }
    expect(formula).toMatch(/^IF\(F\d+="","",ROUND\(F\d+\*12\/1000,3\)\)$/)
  })

  it('does not reconnect a transaction client while confirming filled order data', async () => {
    const { pool } = await createSeededTestApp()
    const nestedConnect = vi.fn(async (): Promise<never> => {
      throw new Error('nested connect attempted')
    })
    const client = await productionLikePool(pool, nestedConnect).connect()
    await client.query('begin')

    const result = await confirmActualPickupImport(client, 'USER-ADMIN', 'CUST-001', await customerOrderWorkbook())
    await client.query('commit')
    client.release()

    expect(result.summary).toMatchObject({
      importRows: 1,
      errorRows: 0,
    })
    expect(nestedConnect).not.toHaveBeenCalled()
  })

  it('imports multiple outbound dates for the same warehouse and SKU from separate rows', async () => {
    const { pool } = await createSeededTestApp()

    const result = await confirmActualPickupImport(productionLikePool(pool), 'USER-ADMIN', 'CUST-001', await multiDateCustomerOrderWorkbook())

    expect(result.summary).toMatchObject({
      importRows: 2,
      errorRows: 0,
    })
    const rows = await pool.query<{ outbound_date: Date | string; qty_ton: string; remark: string | null }>(
      `select outbound_date, qty_ton::text, remark
       from actual_pickups
       where customer_id = 'CUST-001'
         and warehouse_id = 'WH-001'
         and product_id = 'SKU-001'
         and outbound_date in ('2026-05-08', '2026-05-09')
       order by outbound_date`,
    )
    expect(rows.rows.map((row) => ({
      outbound_date: row.outbound_date instanceof Date ? row.outbound_date.toISOString().slice(0, 10) : String(row.outbound_date).slice(0, 10),
      qty_ton: Number(row.qty_ton),
      remark: row.remark,
    }))).toEqual([
      { outbound_date: '2026-05-08', qty_ton: 1.6, remark: '第一天订单' },
      { outbound_date: '2026-05-09', qty_ton: 2.4, remark: '第二天订单' },
    ])
  })

  it('rejects customer order workbooks without a customer column', async () => {
    const { pool } = await createSeededTestApp()

    await expect(confirmActualPickupImport(
      productionLikePool(pool),
      'USER-ADMIN',
      'CUST-001',
      await legacyCustomerOrderWorkbookWithoutCustomer(),
    )).rejects.toMatchObject({
      status: 400,
      message: '客户订单模板列名不正确',
      details: { missingHeaders: ['客户'] },
    })
  })

  it('rejects customer order rows whose customer does not match the selected customer', async () => {
    const { pool } = await createSeededTestApp()
    const workbook = await mismatchedCustomerOrderWorkbook()

    const preview = await previewActualPickupImport(productionLikePool(pool), 'CUST-001', workbook)

    expect(preview.summary).toMatchObject({
      importRows: 0,
      errorRows: 1,
    })
    expect(preview.errors).toEqual([
      { rowNumber: 2, message: '客户与当前选择客户不匹配' },
    ])
    await expect(confirmActualPickupImport(
      productionLikePool(pool),
      'USER-ADMIN',
      'CUST-001',
      workbook,
    )).rejects.toMatchObject({
      status: 400,
      message: '客户订单数据文件存在错误',
    })
    const rows = await pool.query(
      "select 1 from actual_pickups where remark = '客户不匹配'",
    )
    expect(rows.rowCount).toBe(0)
  })

  it('rejects customer shorthand that does not exactly match the selected customer', async () => {
    const { pool } = await createSeededTestApp()
    const workbook = await shorthandCustomerOrderWorkbook()

    const preview = await previewActualPickupImport(productionLikePool(pool), 'CUST-002', workbook)

    expect(preview.summary).toMatchObject({
      importRows: 0,
      errorRows: 1,
    })
    expect(preview.errors).toEqual([
      { rowNumber: 2, message: '客户与当前选择客户不匹配' },
    ])
    await expect(confirmActualPickupImport(
      productionLikePool(pool),
      'USER-ADMIN',
      'CUST-002',
      workbook,
    )).rejects.toMatchObject({
      status: 400,
      message: '客户订单数据文件存在错误',
    })
  })

  it('rejects mismatched customer values before treating rows as reserved template rows', async () => {
    const { pool } = await createSeededTestApp()
    const workbook = await mismatchedReservedRowWorkbook()

    const preview = await previewActualPickupImport(productionLikePool(pool), 'CUST-001', workbook)

    expect(preview.summary).toMatchObject({
      importRows: 1,
      errorRows: 1,
    })
    expect(preview.errors).toEqual([
      { rowNumber: 3, message: '客户与当前选择客户不匹配' },
    ])
    await expect(confirmActualPickupImport(
      productionLikePool(pool),
      'USER-ADMIN',
      'CUST-001',
      workbook,
    )).rejects.toMatchObject({
      status: 400,
      message: '客户订单数据文件存在错误',
    })
    const rows = await pool.query(
      "select 1 from actual_pickups where remark = '有效订单'",
    )
    expect(rows.rowCount).toBe(0)
  })

  it('imports the arrival-date order template, skips reserved rows, and reads added rows', async () => {
    const { pool } = await createSeededTestApp()

    const result = await confirmActualPickupImport(productionLikePool(pool), 'USER-ADMIN', 'CUST-001', await arrivalDateCustomerOrderWorkbook())

    expect(result.summary).toMatchObject({
      importRows: 2,
      errorRows: 0,
    })
    const rows = await pool.query<{ outbound_date: Date | string; qty_ton: string; box_qty: number; remark: string | null }>(
      `select outbound_date, qty_ton::text, box_qty, remark
       from actual_pickups
       where customer_id = 'CUST-001'
         and warehouse_id = 'WH-001'
         and product_id = 'SKU-001'
         and outbound_date in ('2026-05-07', '2026-05-09')
       order by outbound_date`,
    )
    expect(rows.rows.map((row) => ({
      outbound_date: row.outbound_date instanceof Date ? row.outbound_date.toISOString().slice(0, 10) : String(row.outbound_date).slice(0, 10),
      qty_ton: Number(row.qty_ton),
      box_qty: Number(row.box_qty),
      remark: row.remark,
    }))).toEqual([
      { outbound_date: '2026-05-07', qty_ton: 1.6, box_qty: 100, remark: '按吨数优先' },
      { outbound_date: '2026-05-09', qty_ton: 0.16, box_qty: 10, remark: '按箱数换算' },
    ])
  })

  it('merges duplicate warehouse SKU outbound-date rows without DC as part of the key', async () => {
    const { pool } = await createSeededTestApp()

    const result = await confirmActualPickupImport(
      productionLikePool(pool),
      'USER-ADMIN',
      'CUST-001',
      await duplicateBusinessKeyCustomerOrderWorkbook(),
    )

    expect(result.summary).toMatchObject({
      totalRows: 2,
      importRows: 1,
      errorRows: 0,
    })
    const rows = await pool.query<{ outbound_date: Date | string; qty_ton: string; box_qty: number; remark: string | null }>(
      `select outbound_date, qty_ton::text, box_qty, remark
       from actual_pickups
       where customer_id = 'CUST-001'
         and warehouse_id = 'WH-001'
         and product_id = 'SKU-001'
         and outbound_date = '2026-05-07'`,
    )
    expect(rows.rows.map((row) => ({
      outbound_date: row.outbound_date instanceof Date ? row.outbound_date.toISOString().slice(0, 10) : String(row.outbound_date).slice(0, 10),
      qty_ton: Number(row.qty_ton),
      box_qty: Number(row.box_qty),
      remark: row.remark,
    }))).toEqual([
      { outbound_date: '2026-05-07', qty_ton: 16.32, box_qty: 1020, remark: '第一批；补充批' },
    ])
  })

  it('merges valid three-decimal duplicate rows without floating-point scale drift', async () => {
    const { pool } = await createSeededTestApp()

    const result = await confirmActualPickupImport(
      productionLikePool(pool),
      'USER-ADMIN',
      'CUST-001',
      await fractionalDuplicateBusinessKeyCustomerOrderWorkbook(),
    )

    expect(result.summary).toMatchObject({ totalRows: 2, importRows: 1, errorRows: 0 })
    const rows = await pool.query<{ qty_ton: string; box_qty: number; remark: string | null }>(
      `select qty_ton::text, box_qty, remark
       from actual_pickups
       where customer_id = 'CUST-001'
         and warehouse_id = 'WH-001'
         and product_id = 'SKU-001'
         and outbound_date = '2026-05-07'`,
    )
    expect(rows.rows.map((row) => ({
      qty_ton: Number(row.qty_ton),
      box_qty: Number(row.box_qty),
      remark: row.remark,
    }))).toEqual([{ qty_ton: 0.144, box_qty: 9, remark: '第一箱；后八箱' }])
  })

  it('rejects old customer order templates that still contain an arrival DC column', async () => {
    const { pool } = await createSeededTestApp()

    await expect(previewActualPickupImport(
      productionLikePool(pool),
      'CUST-001',
      await oldArrivalDcCustomerOrderWorkbook(),
    )).rejects.toMatchObject({
      status: 400,
      message: '客户订单模板列名不正确',
      details: { unknownHeaders: ['到货DC'] },
    })
  })

  it('downloads order templates with SKU names and no hidden product id column', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    await pool.query(
      `insert into products
        (id, product_code, product_name, product_family, specification, box_weight_kg, box_conversion_rate)
       values ('SKU-EXTRA-PICKUP', 'SKU-EXTRA-PICKUP', '额外测试起酥油', '起酥油系列', '16kg/箱', '16.000', '62.500')`,
    )
    await pool.query(
      `insert into product_customer_bindings (id, product_id, customer_id)
       values ('PCB-SKU-EXTRA-PICKUP-CUST-001', 'SKU-EXTRA-PICKUP', 'CUST-001')`,
    )
    await agent
      .post('/api/inventories')
      .send({
        id: 'INV-PICKUP-EXTRA',
        warehouseId: 'WH-001',
        productId: 'SKU-EXTRA-PICKUP',
        onHandQtyTon: 10,
        balanceDate: '2026-05-08',
      })
      .expect(201)

    const response = await agent
      .get('/api/customer-orders/template?customerId=CUST-001')
      .buffer(true)
      .parse(parseBinary)
      .expect(200)
    const workbook = await loadWorkbook(response.body)
    const sheet = workbook.worksheets[0]
    expect(sheet.getRow(1).values).toEqual([undefined, '客户', '仓库名称', 'SKU 名称', '出库日期', '到货日期', '订单箱数', '订单吨数', '备注'])
    expect(sheet.getRow(1).getCell(9).value).toBeNull()
    expect(sheet.getColumn(9).hidden).toBe(false)

    let foundProductRow = false
    let firstWarehouseRows = 0
    for (let rowNumber = 2; rowNumber <= sheet.rowCount; rowNumber += 1) {
      const row = sheet.getRow(rowNumber)
      if (row.getCell(1).value === '塔斯汀' && row.getCell(2).value === '上海仓' && row.getCell(3).value === '土维艺起酥油') {
        firstWarehouseRows += 1
      }
      if (row.getCell(1).value === '塔斯汀' && row.getCell(2).value === '上海仓' && row.getCell(3).value === '额外测试起酥油') {
        foundProductRow = true
      }
    }
    expect(foundProductRow).toBe(true)
    expect(firstWarehouseRows).toBe(14)
  })
})
