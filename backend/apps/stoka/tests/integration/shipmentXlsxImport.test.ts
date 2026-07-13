// @vitest-environment node
import { TEST_ONLY_PASSWORDS } from '../fixtures/testCredentials'
import ExcelJS from 'exceljs'
import request from 'supertest'
import { describe, expect, it, vi } from 'vitest'
import { confirmShipmentImport } from '../../server/modules/shipment/shipmentXlsxService'
import type { Queryable } from '../../server/shared/types'
import { createSeededTestApp } from '../fixtures/testApp'

async function loginAdmin(app: Parameters<typeof request.agent>[0]) {
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin }).expect(200)
  return agent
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

function visibleHeaders(sheet: ExcelJS.Worksheet) {
  const values: string[] = []
  sheet.getRow(1).eachCell((cell, columnNumber) => {
    if (!sheet.getColumn(columnNumber).hidden) values.push(String(cell.value))
  })
  return values
}

function dbDate(value: string | Date) {
  return value instanceof Date ? value.toISOString().slice(0, 10) : String(value).slice(0, 10)
}

async function shipmentWorkbook(rows: unknown[][]): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('船期安排')
  sheet.addRow(shipmentWorkbookHeaders)
  for (const row of rows) {
    sheet.addRow(row)
  }
  const buffer = await workbook.xlsx.writeBuffer()
  return Buffer.from(buffer)
}

const shipmentWorkbookHeaders = [
  '船期编号',
  '到港港口',
  '目标仓库',
  '产品名称',
  '数量吨',
  '预计到港日期',
  '可能延迟到港天数',
  '海关抽检查验天数',
  '清关时间天数',
  'CIQ 发证过程天数',
  '港口运输入仓天数',
  '备注',
]

async function shipmentWorkbookWithHeaders(headers: string[], rows: unknown[][]): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('船期安排')
  sheet.addRow(headers)
  for (const row of rows) {
    sheet.addRow(row)
  }
  const buffer = await workbook.xlsx.writeBuffer()
  return Buffer.from(buffer)
}

function shipmentWorkbookHeadersWithWeek() {
  return [
    '船期编号',
    '到港港口',
    '目标仓库',
    '产品名称',
    '数量吨',
    '预计到港日期',
    '预计到港周数',
    '可能延迟到港天数',
    '海关抽检查验天数',
    '清关时间天数',
    'CIQ 发证过程天数',
    '港口运输入仓天数',
    '备注',
  ]
}

type TransactionClientLike = Queryable & { connect: () => Promise<never>; release: () => void }

async function productionLikeClient(pool: Queryable) {
  const connectable = pool as Queryable & { connect: () => Promise<Queryable & { release: () => void }> }
  const nestedConnect = vi.fn(async (): Promise<never> => {
    throw new Error('nested connect attempted')
  })
  const client = await connectable.connect()
  return {
    client: new Proxy(client, {
      get(target, prop, receiver) {
        if (prop === 'connect') return nestedConnect
        const value = Reflect.get(target, prop, receiver)
        return typeof value === 'function' ? value.bind(target) : value
      },
    }) as TransactionClientLike,
    nestedConnect,
  }
}

describe('shipment xlsx import', () => {
  it('does not reconnect a real pg-style transaction client while confirming shipment data', async () => {
    const { pool } = await createSeededTestApp()
    const productionLike = await productionLikeClient(pool)
    const workbook = await shipmentWorkbook([[
      '',
      '上海',
      '上海仓',
      '土维艺起酥油',
      16,
      '20260903',
      0,
      0,
      1,
      1,
      1,
      '真实客户端导入',
    ]])
    await productionLike.client.query('begin')

    const result = await confirmShipmentImport(productionLike.client, 'USER-ADMIN', workbook)
    await productionLike.client.query('commit')
    productionLike.client.release()

    expect(result.summary).toMatchObject({ importRows: 1, errorRows: 0 })
    expect(productionLike.nestedConnect).not.toHaveBeenCalled()
  })

  it('downloads parseable xlsx templates with stable attachment headers', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    for (const [path, filename] of [
      ['/api/customer-plan-split-templates/template?customerId=CUST-001', 'stoka-customer-plan-split-template.xlsx'],
      ['/api/customer-orders/template?customerId=CUST-001', 'stoka-customer-order-template-CUST-001.xlsx'],
      ['/api/inventories/template', 'stoka-inventory-template.xlsx'],
      ['/api/shipments/template', 'stoka-shipment-template.xlsx'],
    ] as const) {
      const response = await agent.get(path).buffer(true).parse(parseBinary).expect(200)
      const workbook = await loadWorkbook(response.body)

      expect(response.headers['content-type']).toContain('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
      expect(response.headers['content-disposition']).toContain(`filename="${filename}"`)
      expect(Number(response.headers['content-length'])).toBe(response.body.length)
      expect(workbook.worksheets[0]?.rowCount).toBeGreaterThan(0)
    }
  })

  it('downloads ship schedule templates without removed date or status fields', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    const response = await agent.get('/api/shipments/template').buffer(true).parse(parseBinary).expect(200)
    const workbook = await loadWorkbook(response.body)

    expect(visibleHeaders(workbook.worksheets[0]!)).toEqual([
      '船期编号',
      '到港港口',
      '目标仓库',
      '产品名称',
      '数量吨',
      '预计到港日期',
      '预计到港周数',
      '可能延迟到港天数',
      '海关抽检查验天数',
      '清关时间天数',
      'CIQ 发证过程天数',
      '港口运输入仓天数',
      '备注',
    ])
  })

  it('downloads ship schedule templates with port, warehouse and product dropdowns plus port-driven warehouse formulas', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/shipments')
      .send({
        id: 'SHIP-DROPDOWN-001',
        shipmentCode: 'SHIP-DROPDOWN-001',
        targetWarehouseId: 'WH-001',
        productId: 'SKU-001',
        quantityTon: '8.000',
        eta: '2026-08-20',
      })
      .expect(201)

    const response = await agent.get('/api/shipments/template').buffer(true).parse(parseBinary).expect(200)
    const workbook = await loadWorkbook(response.body)
    const sheet = workbook.worksheets[0]!
    const optionsSheet = workbook.getWorksheet('船期安排选项')

    expect(optionsSheet).toBeDefined()
    if (!optionsSheet) throw new Error('船期安排选项工作表不存在')
    expect(optionsSheet?.state).toBe('veryHidden')
    expect([optionsSheet.getCell('A1').value, optionsSheet.getCell('B1').value, optionsSheet.getCell('C1').value]).toEqual(['到港港口', '目标仓库', '产品名称'])
    const optionPorts = Array.from({ length: optionsSheet.rowCount }, (_, index) => optionsSheet.getCell(index + 1, 1).value)
    const optionWarehouses = Array.from({ length: optionsSheet.rowCount }, (_, index) => optionsSheet.getCell(index + 1, 2).value)
    const optionProducts = Array.from({ length: optionsSheet.rowCount }, (_, index) => optionsSheet.getCell(index + 1, 3).value)
    expect(optionPorts).toContain('上海')
    expect(optionWarehouses).toContain('上海仓')
    expect(optionProducts).toContain('土维艺起酥油')
    expect(sheet.getCell('B2').dataValidation).toMatchObject({ type: 'list', allowBlank: true })
    expect(String(sheet.getCell('B2').dataValidation?.formulae?.[0])).toContain("'船期安排选项'!$A$2:$A$")
    expect(sheet.getCell('C2').dataValidation).toMatchObject({ type: 'list', allowBlank: true })
    expect(String(sheet.getCell('C2').dataValidation?.formulae?.[0])).toContain("'船期安排选项'!$B$2:$B$")
    expect(sheet.getCell('D2').dataValidation).toMatchObject({ type: 'list', allowBlank: true })
    expect(String(sheet.getCell('D2').dataValidation?.formulae?.[0])).toContain("'船期安排选项'!$C$2:$C$")
    expect(sheet.getCell('C2').value).toMatchObject({
      formula: expect.stringContaining('VLOOKUP(B2'),
      result: '上海仓',
    })
    expect(sheet.getCell('B200').dataValidation).toMatchObject({ type: 'list', allowBlank: true })
    expect(sheet.getCell('D200').dataValidation).toMatchObject({ type: 'list', allowBlank: true })
    expect(sheet.getCell('C200').value).toMatchObject({
      formula: expect.stringContaining('VLOOKUP(B200'),
    })
    const shipmentRow = sheet.getRows(2, sheet.rowCount - 1)?.find((row) => row.getCell(1).value === 'SHIP-DROPDOWN-001')
    expect(shipmentRow?.getCell(9).value).toBe(0)
    expect(shipmentRow?.getCell(10).value).toBe(7)
  })

  it('downloads customer-scoped planning and order templates without internal columns', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    const splitResponse = await agent
      .get('/api/customer-plan-split-templates/template?customerId=CUST-001')
      .buffer(true)
      .parse(parseBinary)
      .expect(200)
    const splitWorkbook = await loadWorkbook(splitResponse.body)
    expect(visibleHeaders(splitWorkbook.worksheets[0]!)).toEqual([
      '模板名称',
      '仓库名称',
      '分摊比例%',
    ])

    const pickupResponse = await agent
      .get('/api/customer-orders/template?customerId=CUST-002')
      .buffer(true)
      .parse(parseBinary)
      .expect(200)
    const pickupWorkbook = await loadWorkbook(pickupResponse.body)
    const pickupSheet = pickupWorkbook.worksheets[0]!
    expect(visibleHeaders(pickupSheet)).toEqual([
      '客户',
      '仓库名称',
      'SKU 名称',
      '出库日期',
      '到货日期',
      '订单箱数',
      '订单吨数',
      '备注',
    ])
    expect(pickupSheet?.getColumn(1).values.slice(2)).toEqual(Array(140).fill('正新鸡排'))
    expect(pickupSheet?.getColumn(3).values.slice(2)).toEqual(Array(140).fill('紫维艺起酥油'))
  })

  it('downloads one canonical split template version when old seasonal rows exist', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    await pool.query(
      `insert into customer_plan_split_templates (id, customer_id, template_name, season_label, status)
       values ('SPLIT-TPL-CUST-001-SUMMER', 'CUST-001', '默认模板', '夏季', 'active')`,
    )
    await pool.query(
      `insert into customer_plan_split_template_lines (id, template_id, customer_id, warehouse_id, split_ratio_pct)
       values
         ('SPLIT-TPL-CUST-001-SUMMER-LINE-1', 'SPLIT-TPL-CUST-001-SUMMER', 'CUST-001', 'WH-001', '60.00'),
         ('SPLIT-TPL-CUST-001-SUMMER-LINE-2', 'SPLIT-TPL-CUST-001-SUMMER', 'CUST-001', 'WH-003', '40.00')`,
    )

    const response = await agent
      .get('/api/customer-plan-split-templates/template?customerId=CUST-001')
      .buffer(true)
      .parse(parseBinary)
      .expect(200)
    const workbook = await loadWorkbook(response.body)
    const sheet = workbook.worksheets[0]
    const duplicateRows = sheet.getRows(2, sheet.rowCount - 1)
      ?.filter((row) => row.getCell(1).value === '默认模板' && row.getCell(2).value === '上海仓')

    expect(duplicateRows).toHaveLength(1)
  })

  it('creates and updates ship schedule rows from the unified xlsx template', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/shipments')
      .send({
        shipmentCode: 'SUP-XLSX-ID',
        origin: '印尼',
        targetWarehouseId: 'WH-001',
        productId: 'SKU-001',
        quantityTon: '8.000',
        eta: '2026-08-01',
        customsDays: 1,
        ciqDays: 1,
        portToWarehouseDays: 1,
      })
      .expect(201)

    const workbook = await shipmentWorkbook([
      [
        'SUP-XLSX-ID',
        '上海',
        '上海仓',
        '土维艺起酥油',
        12,
        '2026-08-01',
        0,
        0,
        1,
        1,
        1,
        '按编号更新',
      ],
      [
        '',
        '上海',
        '上海仓',
        '土维艺起酥油',
        20,
        '2026-08-10',
        0,
        0,
        1,
        1,
        1,
        '新增',
      ],
    ])

    const preview = await agent.post('/api/shipments/import/preview').attach('file', workbook, 'shipments.xlsx').expect(200)
    expect(preview.body.summary).toMatchObject({
      totalRows: 2,
      importRows: 2,
      createRows: 1,
      updateRows: 1,
      errorRows: 0,
    })

    await agent.post('/api/shipments/import/confirm').attach('file', workbook, 'shipments.xlsx').expect(200)

    const rows = await pool.query<{ shipment_code: string; quantity_ton: string; customs_days: number; customs_inspection_days: number; remark: string | null }>(
      `select shipment_code, quantity_ton, customs_days, customs_inspection_days, remark
       from shipments
       where shipment_code = 'SUP-XLSX-ID'
          or remark = '新增'
       order by eta`,
    )
    expect(rows.rows).toHaveLength(2)
    expect(rows.rows[0].shipment_code).toBe('SUP-XLSX-ID')
    expect(Number(rows.rows[0].quantity_ton)).toBe(12)
    expect(rows.rows[0].customs_inspection_days).toBe(0)
    expect(rows.rows[0].customs_days).toBe(1)
    expect(rows.rows[0].remark).toBe('按编号更新')
    expect(rows.rows[1].shipment_code).toMatch(/^SUP-\d{8}-\d{3}$/)
    expect(Number(rows.rows[1].quantity_ton)).toBe(20)
    expect(rows.rows[1].customs_inspection_days).toBe(0)
    expect(rows.rows[1].customs_days).toBe(1)
    expect(rows.rows[1].remark).toBe('新增')
  })

  it('uses the same exact quantity and 0-365 day validation for shipment preview and confirm', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const workbook = await shipmentWorkbook([
      ['', '上海', '上海仓', '土维艺起酥油', '1.0001', '2026-08-10', 0, 0, 1, 1, 1, '小数超限'],
      ['', '上海', '上海仓', '土维艺起酥油', '1000000000', '2026-08-11', 0, 0, 1, 1, 1, '整数超限'],
      ['', '上海', '上海仓', '土维艺起酥油', '1.000', '2026-08-12', 366, 0, 1, 1, 1, '天数超限'],
    ])

    const preview = await agent.post('/api/shipments/import/preview').attach('file', workbook, 'shipments.xlsx').expect(200)
    expect(preview.body.summary).toMatchObject({ importRows: 0, errorRows: 3 })
    expect(preview.body.errors.map((row: { message: string }) => row.message)).toEqual([
      '数量吨最多支持 3 位小数',
      '数量吨不能超过 999999999.999',
      '周期天数必须是 0-365 的整数',
    ])

    await agent.post('/api/shipments/import/confirm').attach('file', workbook, 'shipments.xlsx').expect(400)
    const persisted = await pool.query<{ count: number }>(
      "select count(*)::int as count from shipments where remark in ('小数超限', '整数超限', '天数超限')",
    )
    expect(persisted.rows[0]?.count).toBe(0)
  })

  it('imports ship schedule rows by arrival week and stores the ISO week Sunday as eta', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    const workbook = await shipmentWorkbookWithHeaders(shipmentWorkbookHeadersWithWeek(), [
      [
        '',
        '上海',
        '上海仓',
        '土维艺起酥油',
        20,
        '',
        '2026W30',
        0,
        0,
        1,
        1,
        1,
        '按周数到港',
      ],
    ])

    const preview = await agent.post('/api/shipments/import/preview').attach('file', workbook, 'shipments.xlsx').expect(200)
    expect(preview.body.summary).toMatchObject({
      createRows: 1,
      updateRows: 0,
      errorRows: 0,
    })
    expect(preview.body.rows[0]).toMatchObject({
      eta: '2026-07-26',
      productName: '土维艺起酥油',
      warehouseName: '上海仓',
    })

    await agent.post('/api/shipments/import/confirm').attach('file', workbook, 'shipments.xlsx').expect(200)

    const rows = await pool.query<{ eta: string | Date; expected_available_date: string | Date; remark: string | null }>(
      `select eta, expected_available_date, remark
       from shipments
       where remark = '按周数到港'`,
    )
    expect(rows.rows).toHaveLength(1)
    expect(dbDate(rows.rows[0].eta)).toBe('2026-07-26')
    expect(dbDate(rows.rows[0].expected_available_date)).toBe('2026-07-29')
    expect(rows.rows[0].remark).toBe('按周数到港')
  })

  it('requires exactly one of arrival date or arrival week when the week column is present', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    const workbook = await shipmentWorkbookWithHeaders(shipmentWorkbookHeadersWithWeek(), [
      [
        '',
        '上海',
        '上海仓',
        '土维艺起酥油',
        20,
        '',
        '',
        0,
        0,
        1,
        1,
        1,
        '缺少日期和周数',
      ],
      [
        '',
        '上海',
        '上海仓',
        '土维艺起酥油',
        20,
        '2026-07-20',
        '2026W30',
        0,
        0,
        1,
        1,
        1,
        '同时填写日期和周数',
      ],
    ])

    const preview = await agent.post('/api/shipments/import/preview').attach('file', workbook, 'shipments.xlsx').expect(200)
    expect(preview.body.summary).toMatchObject({
      totalRows: 2,
      importRows: 0,
      errorRows: 2,
    })
    expect(preview.body.errors).toEqual([
      { rowNumber: 2, message: '预计到港日期和预计到港周数必须二选一填写' },
      { rowNumber: 3, message: '预计到港日期和预计到港周数只能填写一个' },
    ])
  })

  it('round-trips downloaded ship schedule data by hidden product id when product names duplicate', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    await pool.query(
      `insert into products
        (id, product_code, product_name, product_family, specification, box_weight_kg, box_conversion_rate)
       values ('SKU-DUP-SHIPMENT', 'SKU-DUP-SHIPMENT', '土维艺起酥油', '起酥油系列', '16kg/箱', '16.000', '62.500')`,
    )
    await agent
      .post('/api/shipments')
      .send({
        shipmentCode: 'SUP-DUP-SHIPMENT',
        origin: '印尼',
        targetWarehouseId: 'WH-001',
        productId: 'SKU-DUP-SHIPMENT',
        quantityTon: '8.000',
        eta: '2026-10-01',
        customsDays: 1,
        ciqDays: 1,
        portToWarehouseDays: 1,
      })
      .expect(201)

    const response = await agent.get('/api/shipments/template').buffer(true).parse(parseBinary).expect(200)
    const workbook = await loadWorkbook(response.body)
    const sheet = workbook.worksheets[0]
    expect(sheet.getColumn(14).hidden).toBe(true)
    expect(sheet.getRow(1).getCell(14).value).toBe('产品系统ID')
    let foundDuplicateProductRow = false
    for (let rowNumber = 2; rowNumber <= sheet.rowCount; rowNumber += 1) {
      const row = sheet.getRow(rowNumber)
      if (row.getCell(1).value === 'SUP-DUP-SHIPMENT' && row.getCell(14).value === 'SKU-DUP-SHIPMENT') {
        row.getCell(5).value = 14
        row.getCell(13).value = '隐藏 ID 回传'
        foundDuplicateProductRow = true
        break
      }
    }
    expect(foundDuplicateProductRow).toBe(true)
    const buffer = Buffer.from(await workbook.xlsx.writeBuffer())

    await agent.post('/api/shipments/import/confirm').attach('file', buffer, 'shipments.xlsx').expect(200)

    const updated = await pool.query<{ quantity_ton: string; remark: string | null }>(
      `select quantity_ton, remark
       from shipments
       where product_id = 'SKU-DUP-SHIPMENT'
         and shipment_code = 'SUP-DUP-SHIPMENT'`,
    )
    expect(Number(updated.rows[0].quantity_ton)).toBe(14)
    expect(updated.rows[0].remark).toBe('隐藏 ID 回传')
  })

  it('creates separate ship schedule rows for repeated product, warehouse, and eta combinations', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    const workbook = await shipmentWorkbook([
      [
        '',
        '上海',
        '上海仓',
        '土维艺起酥油',
        10,
        '2026-09-01',
        0,
        0,
        1,
        1,
        1,
        '同日多次到港-1',
      ],
      [
        '',
        '上海',
        '上海仓',
        '土维艺起酥油',
        12,
        '2026-09-01',
        0,
        0,
        1,
        1,
        1,
        '同日多次到港-2',
      ],
      [
        '',
        '上海',
        '上海仓',
        '土维艺起酥油',
        14,
        '2026-09-01',
        0,
        0,
        1,
        1,
        1,
        '同日多次到港-3',
      ],
    ])

    const preview = await agent.post('/api/shipments/import/preview').attach('file', workbook, 'shipments.xlsx').expect(200)
    expect(preview.body.summary).toMatchObject({
      totalRows: 3,
      importRows: 3,
      createRows: 3,
      updateRows: 0,
      errorRows: 0,
    })

    await agent.post('/api/shipments/import/confirm').attach('file', workbook, 'shipments.xlsx').expect(200)

    const rows = await pool.query<{ shipment_code: string; quantity_ton: string; remark: string | null }>(
      `select shipment_code, quantity_ton, remark
       from shipments
       where product_id = 'SKU-001'
         and target_warehouse_id = 'WH-001'
         and eta = '2026-09-01'
         and remark like '同日多次到港-%'
       order by quantity_ton`,
    )
    expect(rows.rows).toHaveLength(3)
    expect(new Set(rows.rows.map((row) => row.shipment_code)).size).toBe(3)
    expect(rows.rows.map((row) => Number(row.quantity_ton))).toEqual([10, 12, 14])
    expect(rows.rows.map((row) => row.remark)).toEqual(['同日多次到港-1', '同日多次到港-2', '同日多次到港-3'])
  })

  it('creates a new ship schedule row when supply id is blank even if the product, warehouse, and eta match an existing row', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/shipments')
      .send({
        shipmentCode: 'SUP-XLSX-BKEY',
        origin: '印尼',
        targetWarehouseId: 'WH-001',
        productId: 'SKU-001',
        quantityTon: '8.000',
        eta: '2026-09-01',
        customsDays: 1,
        ciqDays: 1,
        portToWarehouseDays: 1,
      })
      .expect(201)

    const workbook = await shipmentWorkbook([
      [
        '',
        '上海',
        '上海仓',
        '土维艺起酥油',
        16,
        '20260901',
        0,
        0,
        1,
        1,
        1,
        '按业务键覆盖',
      ],
    ])

    const preview = await agent.post('/api/shipments/import/preview').attach('file', workbook, 'shipments.xlsx').expect(200)
    expect(preview.body.summary).toMatchObject({
      createRows: 1,
      updateRows: 0,
      errorRows: 0,
    })

    await agent.post('/api/shipments/import/confirm').attach('file', workbook, 'shipments.xlsx').expect(200)

    const rows = await pool.query<{ shipment_code: string; quantity_ton: string; remark: string | null }>(
      `select shipment_code, quantity_ton, remark
       from shipments
       where product_id = 'SKU-001'
         and target_warehouse_id = 'WH-001'
         and eta = '2026-09-01'
       order by shipment_code`,
    )
    expect(rows.rows).toHaveLength(2)
    const original = rows.rows.find((row) => row.shipment_code === 'SUP-XLSX-BKEY')
    const imported = rows.rows.find((row) => row.remark === '按业务键覆盖')
    expect(original).toMatchObject({ shipment_code: 'SUP-XLSX-BKEY', remark: null })
    expect(Number(original?.quantity_ton)).toBe(8)
    expect(imported?.shipment_code).not.toBe('SUP-XLSX-BKEY')
    expect(Number(imported?.quantity_ton)).toBe(16)
  })

  it('imports ship schedule rows when a unique port is selected and warehouse is left for formula fill', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    const workbook = await shipmentWorkbook([
      [
        '',
        '上海',
        '',
        '土维艺起酥油',
        16,
        '20260903',
        0,
        0,
        1,
        1,
        1,
        '按港口选择',
      ],
    ])

    const preview = await agent.post('/api/shipments/import/preview').attach('file', workbook, 'shipments.xlsx').expect(200)
    expect(preview.body.summary).toMatchObject({
      createRows: 1,
      updateRows: 0,
      errorRows: 0,
    })

    await agent.post('/api/shipments/import/confirm').attach('file', workbook, 'shipments.xlsx').expect(200)

    const rows = await pool.query<{ destination_port: string; target_warehouse_id: string }>(
      `select destination_port, target_warehouse_id
       from shipments
       where remark = '按港口选择'`,
    )
    expect(rows.rows).toEqual([{ destination_port: '上海', target_warehouse_id: 'WH-001' }])
  })

  it('creates a new ship schedule row when a new supply id reuses an existing product, warehouse, and eta', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/shipments')
      .send({
        shipmentCode: 'SUP-XLSX-OLD-CODE',
        origin: '印尼',
        targetWarehouseId: 'WH-001',
        productId: 'SKU-001',
        quantityTon: '8.000',
        eta: '2026-09-10',
        customsDays: 1,
        ciqDays: 1,
        portToWarehouseDays: 1,
      })
      .expect(201)

    const workbook = await shipmentWorkbook([
      [
        'SUP-XLSX-NEW-CODE',
        '上海',
        '上海仓',
        '土维艺起酥油',
        18,
        '20260910',
        0,
        0,
        1,
        1,
        1,
        '按业务键改编号覆盖',
      ],
    ])

    const preview = await agent.post('/api/shipments/import/preview').attach('file', workbook, 'shipments.xlsx').expect(200)
    expect(preview.body.summary).toMatchObject({
      createRows: 1,
      updateRows: 0,
      errorRows: 0,
    })

    await agent.post('/api/shipments/import/confirm').attach('file', workbook, 'shipments.xlsx').expect(200)

    const rows = await pool.query<{ shipment_code: string; qty: string; remark: string | null }>(
      `select shipment_code,
              quantity_ton::text as qty,
              remark
       from shipments
       where product_id = 'SKU-001'
         and target_warehouse_id = 'WH-001'
         and eta = '2026-09-10'
       order by shipment_code`,
    )
    expect(rows.rows).toHaveLength(2)
    expect(rows.rows.map((row) => row.shipment_code)).toEqual(['SUP-XLSX-NEW-CODE', 'SUP-XLSX-OLD-CODE'])
    expect(rows.rows.map((row) => Number(row.qty))).toEqual([18, 8])
    expect(rows.rows.map((row) => row.remark)).toEqual(['按业务键改编号覆盖', null])
  })
})
