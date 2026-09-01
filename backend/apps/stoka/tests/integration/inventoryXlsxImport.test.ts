// @vitest-environment node
import { TEST_ONLY_PASSWORDS } from '../fixtures/testCredentials'
import ExcelJS from 'exceljs'
import request from 'supertest'
import { describe, expect, it, vi } from 'vitest'
import { createSeededTestApp } from '../fixtures/testApp'
import { confirmInventoryImport } from '../../server/modules/inventory/inventoryXlsxService'
import type { Queryable } from '../../server/shared/types'

const aaStarRules = {
  totalRowPolicy: 'ignore',
  sheetProductMappings: {
    土维艺: 'SKU-001',
    紫维艺: 'SKU-002',
  },
  warehouseColumn: 'B',
  quantityColumn: 'C',
  dataStartRow: 3,
  quantityUnit: 'ton',
  ignoredSheetNames: [],
  warehouseMappings: {
    CHONGQING: 'WH-007',
    DALIAN: 'WH-009',
    QINGDAO: 'WH-005',
    SHANGHAI: 'WH-001',
    WUHAN: 'WH-002',
    XIAMEN: 'WH-006',
    XINGANG: 'WH-004',
    HUANGPU: 'WH-003',
    SHEKOU: 'WH-008',
    'HUANGPU\nSHEKOU': null,
  },
} as const

async function loginAdmin(app: Parameters<typeof request.agent>[0]) {
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin }).expect(200)
  return agent
}

async function loginInventoryUpdater(app: Parameters<typeof request.agent>[0]) {
  const agent = request.agent(app)
  await agent
    .post('/api/auth/login')
    .send({ username: 'AAstar', password: TEST_ONLY_PASSWORDS.compatibleUser })
    .expect(200)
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

async function aaStarWorkbook(): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook()
  const soil = workbook.addWorksheet('土维艺')
  soil.addRow(['产品', '仓库', '库存', '在途'])
  soil.addRow(['产品', '仓库', '库存', 36])
  soil.addRow(['黄维艺\n塔斯汀', ' chongqing ', 450])
  soil.addRow([null, 'HUANGPU\nSHEKOU', 501])
  soil.addRow([null, 'QINGDAO', 1855])
  soil.addRow([null, '合计：', 2806])

  const purple = workbook.addWorksheet('紫维艺')
  purple.addRow(['产品', '仓库', '库存', '在途'])
  purple.addRow(['产品', '仓库', '库存', 36])
  purple.addRow(['紫维艺', 'DALIAN', 6.672])
  purple.addRow([null, 'SHEKOU\r\nHUANGPU', 120])
  purple.addRow([null, 'XIAMEN', 90])
  purple.addRow([null, '总计:', 216.672])
  const buffer = await workbook.xlsx.writeBuffer()
  return Buffer.from(buffer)
}


async function selectedPreview(
  agent: Awaited<ReturnType<typeof loginAdmin>>,
  buffer: Buffer,
  templateId: string,
  balanceDate = '2026-09-01',
) {
  return agent
    .post('/api/inventories/import/preview')
    .query({ templateId, balanceDate })
    .attach('file', buffer, 'inventory.xlsx')
    .expect(200)
}

async function singleSheetWorkbook(
  quantityTon = 12,
  options: { warehouse?: string; noteCell?: string; extraSheet?: string } = {},
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('土维艺')
  sheet.addRow(['说明', '仓库', '库存'])
  sheet.addRow(['说明', '仓库', '库存'])
  sheet.addRow([options.noteCell ?? null, options.warehouse ?? 'SHANGHAI', quantityTon])
  if (options.extraSheet) workbook.addWorksheet(options.extraSheet).addRow(['非空内容'])
  return Buffer.from(await workbook.xlsx.writeBuffer())
}

async function createSingleSheetTemplate(
  agent: Awaited<ReturnType<typeof loginAdmin>>,
  name: string,
  ignoredSheetNames: string[] = [],
) {
  return agent
    .post('/api/inventory-import-templates')
    .send({
      name,
      isDefault: false,
      totalRowPolicy: 'ignore',
      sheetProductMappings: { 土维艺: 'SKU-001' },
      ignoredSheetNames,
      warehouseColumn: 'B',
      quantityColumn: 'C',
      dataStartRow: 3,
      quantityUnit: 'ton',
      warehouseMappings: { SHANGHAI: 'WH-001' },
    })
    .expect(201)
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
  it('lists the immutable default AAStar freight-forwarder template', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    const response = await agent.get('/api/inventory-import-templates').expect(200)

    expect(response.body.rows).toHaveLength(1)
    expect(response.body.rows[0]).toMatchObject({
      id: 'INV-IMPORT-TPL-AASTAR',
      name: 'AAStar 货代模板',
      isDefault: true,
      ...aaStarRules,
    })
  })

  it('creates an immutable template, switches the default atomically, and audits the definition', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    const created = await agent
      .post('/api/inventory-import-templates')
      .send({
        name: '公斤库存模板',
        isDefault: true,
        ...aaStarRules,
        quantityUnit: 'kilogram',
      })
      .expect(201)

    expect(created.body.row).toMatchObject({
      name: '公斤库存模板',
      isDefault: true,
      quantityUnit: 'kilogram',
    })
    const listed = await agent.get('/api/inventory-import-templates').expect(200)
    expect(listed.body.rows.filter((row: { isDefault: boolean }) => row.isDefault)).toHaveLength(1)
    expect(listed.body.rows.find((row: { id: string }) => row.id === 'INV-IMPORT-TPL-AASTAR')).toMatchObject({
      isDefault: false,
    })

    const audit = await pool.query<{ new_value: Record<string, unknown> }>(
      `select new_value
       from operation_logs
       where action_type = 'create_inventory_import_template'
       order by created_at desc
       limit 1`,
    )
    expect(audit.rows[0].new_value).toMatchObject({
      id: created.body.row.id,
      name: '公斤库存模板',
      quantityUnit: 'kilogram',
    })

    const resetDefault = await agent
      .post('/api/inventory-import-templates/INV-IMPORT-TPL-AASTAR/default')
      .send({})
      .expect(200)
    expect(resetDefault.body.row).toMatchObject({ id: 'INV-IMPORT-TPL-AASTAR', isDefault: true })
    const resetList = await agent.get('/api/inventory-import-templates').expect(200)
    expect(resetList.body.rows.filter((row: { isDefault: boolean }) => row.isDefault)).toEqual([
      expect.objectContaining({ id: 'INV-IMPORT-TPL-AASTAR' }),
    ])
    expect(resetList.body.rows.find((row: { id: string }) => row.id === created.body.row.id)).toMatchObject({
      isDefault: false,
    })
    const defaultAudit = await pool.query<{ old_value: Record<string, unknown>; new_value: Record<string, unknown> }>(
      `select old_value, new_value
       from operation_logs
       where action_type = 'set_default_inventory_import_template'
       order by created_at desc
       limit 1`,
    )
    expect(defaultAudit.rows[0]).toMatchObject({
      old_value: { isDefault: false },
      new_value: { isDefault: true },
    })

    await agent.patch(`/api/inventory-import-templates/${created.body.row.id}`).send({ name: '不允许修改' }).expect(404)
    await agent.delete(`/api/inventory-import-templates/${created.body.row.id}`).expect(404)
  })

  it('inspects every sheet column and its distinct source values before template selection', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    const response = await agent
      .post('/api/inventories/import/inspect')
      .query({ dataStartRow: 3 })
      .attach('file', await aaStarWorkbook(), 'inventory.xlsx')
      .expect(200)

    expect(response.body.sheets.map((sheet: { sheetName: string }) => sheet.sheetName)).toEqual(['土维艺', '紫维艺'])
    expect(response.body.sheets[0]).toMatchObject({ sheetName: '土维艺', rowCount: 6 })
    expect(response.body.sheets[0].columns).toEqual(expect.arrayContaining([
      expect.objectContaining({ column: 'B', header: '仓库', distinctValues: expect.arrayContaining(['chongqing', 'HUANGPU\nSHEKOU', 'QINGDAO']) }),
      expect.objectContaining({ column: 'C', header: '库存', distinctValues: expect.arrayContaining(['450', '501', '1855', '2806']) }),
    ]))
    expect(response.body.sheets[0].columns.find((column: { column: string }) => column.column === 'B').distinctValues)
      .not.toContain('仓库')
  })

  it('previews the AAStar workbook by exact sheet/product mappings and ignores total rows', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    const response = await agent
      .post('/api/inventories/import/preview')
      .query({ templateId: 'INV-IMPORT-TPL-AASTAR', balanceDate: '2026-09-01' })
      .attach('file', await aaStarWorkbook(), 'inventory.xlsx')
      .expect(200)

    expect(response.body.summary).toMatchObject({
      totalRows: 6,
      updateRows: 4,
      zeroRows: 0,
      skippedRows: 2,
      missingSystemRows: 0,
      errorRows: 2,
    })
    expect(response.body.rows).toEqual(expect.arrayContaining([
      expect.objectContaining({
        sheetName: '土维艺',
        sourceWarehouseValue: 'chongqing',
        warehouseName: '重庆仓',
        productName: '土维艺起酥油',
        quantityTon: '450.000',
        balanceDate: '2026-09-01',
      }),
      expect.objectContaining({
        sheetName: '紫维艺',
        warehouseName: '辽宁大连仓',
        productName: '紫维艺起酥油',
        quantityTon: '6.672',
      }),
    ]))
    expect(response.body.errors).toEqual([
      expect.objectContaining({ sheetName: '土维艺', rowNumber: 4, message: '源仓库值未映射到系统仓库' }),
      expect.objectContaining({ sheetName: '紫维艺', rowNumber: 4, message: '源仓库值未映射到系统仓库' }),
    ])
  })

  it('skips explicitly ignored note sheets and fails closed on every other nonempty unexpected sheet', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const created = await agent
      .post('/api/inventory-import-templates')
      .send({
        name: '单 Sheet 严格模板',
        isDefault: false,
        totalRowPolicy: 'ignore',
        sheetProductMappings: { 土维艺: 'SKU-001' },
        warehouseColumn: 'B',
        quantityColumn: 'C',
        dataStartRow: 3,
        quantityUnit: 'ton',
        ignoredSheetNames: ['说明'],
        warehouseMappings: { SHANGHAI: 'WH-001' },
      })
      .expect(201)
    const workbook = new ExcelJS.Workbook()
    const mapped = workbook.addWorksheet('土维艺')
    mapped.addRow(['产品', '仓库', '库存'])
    mapped.addRow(['产品', '仓库', '库存'])
    mapped.addRow([null, 'SHANGHAI', 12])
    const note = workbook.addWorksheet('说明')
    note.addRow(['说明'])
    note.addRow([])
    note.addRow(['这张表明确配置为忽略'])
    const unexpected = workbook.addWorksheet('额外库存')
    unexpected.addRow(['仅标题也属于未配置的非空 Sheet'])
    const buffer = Buffer.from(await workbook.xlsx.writeBuffer())

    const preview = await agent
      .post('/api/inventories/import/preview')
      .query({ templateId: created.body.row.id, balanceDate: '2026-09-01' })
      .attach('file', buffer, 'unexpected-sheet.xlsx')
      .expect(200)

    expect(preview.body.rows).toEqual([
      expect.objectContaining({ sheetName: '土维艺', warehouseName: '上海仓', quantityTon: '12.000' }),
    ])
    expect(preview.body.errors).toEqual([
      expect.objectContaining({
        sheetName: '额外库存',
        rowNumber: 1,
        message: '数据文件包含模板未配置的 Sheet',
      }),
    ])
    expect(preview.body.errors).not.toEqual(expect.arrayContaining([
      expect.objectContaining({ sheetName: '说明' }),
    ]))

    await agent
      .post('/api/inventories/import/confirm')
      .query({ templateId: created.body.row.id, balanceDate: '2026-09-01' })
      .attach('file', buffer, 'unexpected-sheet.xlsx')
      .expect(400)
    const persisted = await pool.query(
      `select id from inventories
       where warehouse_id = 'WH-001' and product_id = 'SKU-001'`,
    )
    expect(persisted.rowCount).toBe(0)
  })

  it('converts integer kilograms exactly and rejects sub-kilogram precision', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const created = await agent
      .post('/api/inventory-import-templates')
      .send({
        name: '公斤精度模板',
        isDefault: false,
        totalRowPolicy: 'ignore',
        sheetProductMappings: { 公斤表: 'SKU-001' },
        warehouseColumn: 'B',
        quantityColumn: 'C',
        dataStartRow: 2,
        quantityUnit: 'kilogram',
        warehouseMappings: { SHANGHAI: 'WH-001', QINGDAO: 'WH-005' },
      })
      .expect(201)
    const workbook = new ExcelJS.Workbook()
    const sheet = workbook.addWorksheet('公斤表')
    sheet.addRow(['产品', '仓库', '库存'])
    sheet.addRow([null, 'SHANGHAI', 1234])
    sheet.addRow([null, 'QINGDAO', 1.5])
    const buffer = Buffer.from(await workbook.xlsx.writeBuffer())

    const preview = await agent
      .post('/api/inventories/import/preview')
      .query({ templateId: created.body.row.id, balanceDate: '2026-09-01' })
      .attach('file', buffer, 'kilogram.xlsx')
      .expect(200)

    expect(preview.body.rows).toEqual([
      expect.objectContaining({ warehouseName: '上海仓', quantityTon: '1.234' }),
    ])
    expect(preview.body.errors).toEqual([
      expect.objectContaining({ rowNumber: 3, message: '公斤库存换算为吨后最多支持 3 位小数' }),
    ])
  })

  it('rejects duplicate warehouse/product rows after normalization and validates included totals', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const created = await agent
      .post('/api/inventory-import-templates')
      .send({
        name: '合计校验模板',
        isDefault: false,
        totalRowPolicy: 'include',
        sheetProductMappings: { 土维艺: 'SKU-001' },
        warehouseColumn: 'B',
        quantityColumn: 'C',
        dataStartRow: 3,
        quantityUnit: 'ton',
        warehouseMappings: {
          CHONGQING: 'WH-007',
          QINGDAO: 'WH-005',
          'SHEKOU\nHUANGPU': 'WH-003',
        },
      })
      .expect(201)
    const workbook = new ExcelJS.Workbook()
    const sheet = workbook.addWorksheet('土维艺')
    sheet.addRow(['产品', '仓库', '库存'])
    sheet.addRow([])
    sheet.addRow([null, 'chongqing', 1])
    sheet.addRow([null, 'ＣＨＯＮＧＱＩＮＧ', 2])
    sheet.addRow(['合计', null, 3])
    const buffer = Buffer.from(await workbook.xlsx.writeBuffer())

    const preview = await agent
      .post('/api/inventories/import/preview')
      .query({ templateId: created.body.row.id, balanceDate: '2026-09-01' })
      .attach('file', buffer, 'included-total.xlsx')
      .expect(200)

    expect(preview.body.summary).toMatchObject({ totalRows: 3, updateRows: 1, skippedRows: 0, errorRows: 2 })
    expect(preview.body.errors.map((row: { message: string }) => row.message)).toEqual([
      '同一个仓库和产品在数据文件中重复出现',
      '源仓库值未映射到系统仓库',
    ])
  })

  it('confirms a selected immutable template and persists its rule snapshot with the chosen balance date', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const created = await agent
      .post('/api/inventory-import-templates')
      .send({
        name: 'AAStar 手工组合确认模板',
        isDefault: false,
        ...aaStarRules,
        warehouseMappings: {
          ...aaStarRules.warehouseMappings,
          'HUANGPU\nSHEKOU': 'WH-003',
        },
      })
      .expect(201)

    const buffer = await aaStarWorkbook()
    const preview = await selectedPreview(agent, buffer, created.body.row.id)
    expect(preview.body.confirmationToken).toMatch(/^[A-Za-z0-9_-]+$/)

    await agent
      .post('/api/inventories/import/confirm')
      .query({ templateId: created.body.row.id, balanceDate: '2026-09-01' })
      .set('X-Import-Preview-Token', preview.body.confirmationToken)
      .attach('file', buffer, 'inventory.xlsx')
      .expect(200)

    const inventory = await pool.query<{ on_hand_qty_ton: string; balance_date: string }>(
      `select on_hand_qty_ton, balance_date
       from inventories
       where warehouse_id = 'WH-007' and product_id = 'SKU-001'`,
    )
    expect(Number(inventory.rows[0].on_hand_qty_ton)).toBe(450)
    expect(dateText(inventory.rows[0].balance_date)).toBe('2026-09-01')

    const snapshot = await pool.query<{ on_hand_qty_ton: string; balance_date: string; source: string }>(
      `select on_hand_qty_ton, balance_date, source
       from inventory_snapshots
       where warehouse_id = 'WH-007' and product_id = 'SKU-001'
       order by snapshot_at desc
       limit 1`,
    )
    expect(Number(snapshot.rows[0].on_hand_qty_ton)).toBe(450)
    expect(snapshot.rows[0].source).toBe('alignment')
    expect(dateText(snapshot.rows[0].balance_date)).toBe('2026-09-01')

    const logs = await pool.query<{ new_value: Record<string, unknown> }>(
      `select new_value
       from operation_logs
       where action_type = 'inventory_xlsx_import'
       order by created_at desc`,
    )
    expect(logs.rows).not.toHaveLength(0)
    expect(logs.rows[0].new_value).toMatchObject({
      templateId: created.body.row.id,
      templateName: 'AAStar 手工组合确认模板',
      balanceDate: '2026-09-01',
      ruleSnapshot: expect.objectContaining({
        totalRowPolicy: 'ignore',
        quantityUnit: 'ton',
        warehouseMappings: expect.objectContaining({ 'HUANGPU\nSHEKOU': 'WH-003' }),
      }),
    })
  })

  it('requires a bound preview token and rejects actor, file, date, and rule mismatches', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const otherActor = await loginInventoryUpdater(app)
    const created = await createSingleSheetTemplate(agent, '预览绑定模板')
    const buffer = await singleSheetWorkbook()

    await agent
      .post('/api/inventories/import/confirm')
      .query({ templateId: created.body.row.id, balanceDate: '2026-09-01' })
      .attach('file', buffer, 'inventory.xlsx')
      .expect(400)

    const actorPreview = await selectedPreview(agent, buffer, created.body.row.id)
    await otherActor
      .post('/api/inventories/import/confirm')
      .query({ templateId: created.body.row.id, balanceDate: '2026-09-01' })
      .set('X-Import-Preview-Token', actorPreview.body.confirmationToken)
      .attach('file', buffer, 'inventory.xlsx')
      .expect(400)

    const filePreview = await selectedPreview(agent, buffer, created.body.row.id)
    await agent
      .post('/api/inventories/import/confirm')
      .query({ templateId: created.body.row.id, balanceDate: '2026-09-01' })
      .set('X-Import-Preview-Token', filePreview.body.confirmationToken)
      .attach('file', await singleSheetWorkbook(13), 'changed-inventory.xlsx')
      .expect(400)

    const datePreview = await selectedPreview(agent, buffer, created.body.row.id)
    await agent
      .post('/api/inventories/import/confirm')
      .query({ templateId: created.body.row.id, balanceDate: '2026-09-02' })
      .set('X-Import-Preview-Token', datePreview.body.confirmationToken)
      .attach('file', buffer, 'inventory.xlsx')
      .expect(400)

    const rulePreview = await selectedPreview(agent, buffer, created.body.row.id)
    await pool.query(
      `update inventory_import_templates
       set ignored_sheet_names = '["说明"]'::jsonb
       where id = $1`,
      [created.body.row.id],
    )
    await agent
      .post('/api/inventories/import/confirm')
      .query({ templateId: created.body.row.id, balanceDate: '2026-09-01' })
      .set('X-Import-Preview-Token', rulePreview.body.confirmationToken)
      .attach('file', buffer, 'inventory.xlsx')
      .expect(400)

    const persistedTokens = await pool.query<{ token_hash: string; created_at: Date; expires_at: Date }>(
      'select token_hash, created_at, expires_at from inventory_import_previews order by created_at',
    )
    expect(persistedTokens.rows).not.toHaveLength(0)
    expect(persistedTokens.rows.every((row) => /^[a-f0-9]{64}$/.test(row.token_hash))).toBe(true)
    expect(persistedTokens.rows.map((row) => row.token_hash)).not.toContain(actorPreview.body.confirmationToken)
    expect(persistedTokens.rows.every((row) => {
      const lifetimeMs = new Date(row.expires_at).getTime() - new Date(row.created_at).getTime()
      return lifetimeMs >= 14 * 60 * 1_000 && lifetimeMs <= 15 * 60 * 1_000
    })).toBe(true)
  })

  it('expires preview tokens and consumes each token only once under replay and concurrency', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const created = await createSingleSheetTemplate(agent, '一次性预览模板')
    const buffer = await singleSheetWorkbook()

    const expired = await selectedPreview(agent, buffer, created.body.row.id)
    await pool.query("update inventory_import_previews set expires_at = now() - interval '1 minute'")
    await agent
      .post('/api/inventories/import/confirm')
      .query({ templateId: created.body.row.id, balanceDate: '2026-09-01' })
      .set('X-Import-Preview-Token', expired.body.confirmationToken)
      .attach('file', buffer, 'inventory.xlsx')
      .expect(400)

    const replay = await selectedPreview(agent, buffer, created.body.row.id)
    const replayRequest = () => agent
      .post('/api/inventories/import/confirm')
      .query({ templateId: created.body.row.id, balanceDate: '2026-09-01' })
      .set('X-Import-Preview-Token', replay.body.confirmationToken)
      .attach('file', buffer, 'inventory.xlsx')
    await replayRequest().expect(200)
    await replayRequest().expect(400)

    const concurrent = await selectedPreview(agent, buffer, created.body.row.id)
    const statuses = await Promise.all([
      agent
        .post('/api/inventories/import/confirm')
        .query({ templateId: created.body.row.id, balanceDate: '2026-09-01' })
        .set('X-Import-Preview-Token', concurrent.body.confirmationToken)
        .attach('file', buffer, 'inventory.xlsx'),
      agent
        .post('/api/inventories/import/confirm')
        .query({ templateId: created.body.row.id, balanceDate: '2026-09-01' })
        .set('X-Import-Preview-Token', concurrent.body.confirmationToken)
        .attach('file', buffer, 'inventory.xlsx'),
    ])
    expect(statuses.map((response) => response.status).sort()).toEqual([200, 400])
  })

  it('does not treat 合计 text outside the configured warehouse column as a total row', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const created = await createSingleSheetTemplate(agent, '精确合计行模板')
    const preview = await selectedPreview(
      agent,
      await singleSheetWorkbook(12, { noteCell: '本行备注包含合计但仍是库存事实' }),
      created.body.row.id,
    )

    expect(preview.body.summary).toMatchObject({ updateRows: 1, skippedRows: 0, errorRows: 0 })
    expect(preview.body.rows).toEqual([
      expect.objectContaining({ warehouseName: '上海仓', quantityTon: '12.000' }),
    ])
    expect(preview.body.confirmationToken).toBeTruthy()
  })

  it('validates ignored sheet names as unique, nonblank, and disjoint from mapped sheets', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const base = {
      name: '非法忽略 Sheet 模板',
      isDefault: false,
      totalRowPolicy: 'ignore',
      sheetProductMappings: { 土维艺: 'SKU-001' },
      warehouseColumn: 'B',
      quantityColumn: 'C',
      dataStartRow: 3,
      quantityUnit: 'ton',
      warehouseMappings: { SHANGHAI: 'WH-001' },
    }

    await agent.post('/api/inventory-import-templates').send({ ...base, ignoredSheetNames: ['说明', '说明'] }).expect(400)
    await agent.post('/api/inventory-import-templates').send({ ...base, ignoredSheetNames: [' '] }).expect(400)
    await agent.post('/api/inventory-import-templates').send({ ...base, ignoredSheetNames: ['土维艺'] }).expect(400)
  })

  it('rejects on-hand below allocated plus frozen at preview and revalidates after inventory locks', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const created = await createSingleSheetTemplate(agent, '库存占用校验模板')
    await agent
      .post('/api/inventories')
      .send({
        id: 'INV-IMPORT-COMMITMENT',
        warehouseId: 'WH-001',
        productId: 'SKU-001',
        onHandQtyTon: 20,
        allocatedQtyTon: 5,
        frozenQtyTon: 4,
        balanceDate: '2026-08-31',
      })
      .expect(201)

    const invalidPreview = await selectedPreview(agent, await singleSheetWorkbook(8), created.body.row.id)
    expect(invalidPreview.body.errors).toEqual([
      expect.objectContaining({ message: '当前库存余量不能小于已分配库存与冻结库存之和' }),
    ])
    expect(invalidPreview.body.confirmationToken).toBeUndefined()

    await pool.query(
      `update inventories
       set allocated_qty_ton = 0, frozen_qty_ton = 0, available_qty_ton = on_hand_qty_ton
       where id = 'INV-IMPORT-COMMITMENT'`,
    )
    const validBuffer = await singleSheetWorkbook(10)
    const validPreview = await selectedPreview(agent, validBuffer, created.body.row.id)
    const connectable = pool as Queryable & { connect: () => Promise<Queryable & { release: () => void }> }
    const transactionEvents: string[] = []
    const failAfterLockPool = {
      query: connectable.query.bind(connectable),
      connect: async () => {
        const client = await connectable.connect()
        let injected = false
        return new Proxy(client, {
          get(target, prop, receiver) {
            if (prop === 'query') {
              return async (sql: string, values?: unknown[]) => {
                const normalized = sql.trim().toLowerCase()
                if (normalized === 'begin' || normalized === 'rollback' || normalized === 'commit') {
                  transactionEvents.push(normalized)
                }
                if (normalized.startsWith('delete from inventory_import_previews')) {
                  transactionEvents.push('consume-preview-token')
                }
                if (!injected && sql.includes('from inventories') && sql.includes('for update')) {
                  injected = true
                  transactionEvents.push('locked-inventory-revalidation')
                  await target.query(
                    `update inventories
                     set allocated_qty_ton = 11, available_qty_ton = -1
                     where id = 'INV-IMPORT-COMMITMENT'`,
                  )
                }
                return target.query(sql, values)
              }
            }
            const value = Reflect.get(target, prop, receiver)
            return typeof value === 'function' ? value.bind(target) : value
          },
        })
      },
    } as Queryable & { connect: () => Promise<Queryable & { release: () => void }> }

    await expect(confirmInventoryImport(failAfterLockPool, 'USER-ADMIN', validBuffer, {
      templateId: created.body.row.id,
      balanceDate: '2026-09-01',
      confirmationToken: validPreview.body.confirmationToken,
    })).rejects.toThrow('当前库存余量不能小于已分配库存与冻结库存之和')

    expect(transactionEvents).toEqual([
      'begin',
      'consume-preview-token',
      'locked-inventory-revalidation',
      'rollback',
    ])
  })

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

  it('locks template inventory buckets in a stable warehouse and product order', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const created = await agent
      .post('/api/inventory-import-templates')
      .send({
        name: '锁顺序模板',
        isDefault: false,
        totalRowPolicy: 'ignore',
        sheetProductMappings: { 土维艺: 'SKU-001' },
        warehouseColumn: 'B',
        quantityColumn: 'C',
        dataStartRow: 3,
        quantityUnit: 'ton',
        warehouseMappings: { CHONGQING: 'WH-007', SHANGHAI: 'WH-001' },
      })
      .expect(201)
    const workbook = new ExcelJS.Workbook()
    const sheet = workbook.addWorksheet('土维艺')
    sheet.addRow(['产品', '仓库', '库存'])
    sheet.addRow(['产品', '仓库', '库存'])
    sheet.addRow([null, 'CHONGQING', 7])
    sheet.addRow([null, 'SHANGHAI', 1])
    const buffer = Buffer.from(await workbook.xlsx.writeBuffer())
    const preview = await selectedPreview(agent, buffer, created.body.row.id)

    const connectable = pool as Queryable & {
      connect: () => Promise<Queryable & { release: () => void }>
    }
    const rawClient = await connectable.connect()
    const lockKeys: Array<[string, string]> = []
    const client = new Proxy(rawClient, {
      get(target, prop, receiver) {
        if (prop === 'query') {
          return async (sql: string, values?: unknown[]) => {
            if (sql.startsWith('select pg_advisory_xact_lock')) {
              lockKeys.push([String(values?.[0]), String(values?.[1])])
            }
            return target.query(sql, values)
          }
        }
        const value = Reflect.get(target, prop, receiver)
        return typeof value === 'function' ? value.bind(target) : value
      },
    }) as Queryable & { release: () => void }

    await client.query('begin')
    try {
      await confirmInventoryImport(client, 'USER-ADMIN', buffer, {
        templateId: created.body.row.id,
        balanceDate: '2026-09-01',
        confirmationToken: preview.body.confirmationToken,
      })
      await client.query('commit')
    } catch (error) {
      await client.query('rollback')
      throw error
    } finally {
      client.release()
    }

    expect(lockKeys).toEqual([
      ['WH-001', 'SKU-001'],
      ['WH-007', 'SKU-001'],
    ])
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
