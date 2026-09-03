// @vitest-environment node
import ExcelJS from 'exceljs'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { TEST_ONLY_PASSWORDS } from '../fixtures/testCredentials'
import { createSeededTestApp } from '../fixtures/testApp'

async function loginAdmin(app: Parameters<typeof request.agent>[0]) {
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin }).expect(200)
  return agent
}

async function loginCompatibleUser(app: Parameters<typeof request.agent>[0], username: string) {
  const agent = request.agent(app)
  await agent
    .post('/api/auth/login')
    .send({ username, password: TEST_ONLY_PASSWORDS.compatibleUser })
    .expect(200)
  return agent
}

const importRoutes = [
  {
    path: '/api/inventories/import',
    missingFileMessage: '请上传已填写库存数据文件',
  },
  {
    path: '/api/shipments/import',
    missingFileMessage: '请上传每周在途快照文件',
  },
  {
    path: '/api/customer-orders/import?customerId=CUST-001',
    missingFileMessage: '请上传已填写客户订单数据文件',
  },
  {
    path: '/api/customer-plan-split-templates/import?customerId=CUST-001',
    missingFileMessage: '请上传客户计划分摊模板文件',
  },
] as const

function operationPath(path: string, operation: 'preview' | 'confirm') {
  const [basePath, query = ''] = path.split('?')
  return `${basePath}/${operation}${query ? `?${query}` : ''}`
}

async function workbookBuffer(sheetName: string, headers: string[], rows: unknown[][]) {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet(sheetName)
  sheet.addRow(headers)
  rows.forEach((row) => sheet.addRow(row))
  return Buffer.from(await workbook.xlsx.writeBuffer())
}

async function aaStarInventoryWorkbook() {
  const workbook = new ExcelJS.Workbook()
  const soil = workbook.addWorksheet('土维艺')
  soil.addRow(['说明', '仓库', '库存'])
  soil.addRow(['说明', '仓库', '库存'])
  soil.addRow(['库存', 'CHONGQING', 1])
  const purple = workbook.addWorksheet('紫维艺')
  purple.addRow(['说明', '仓库', '库存'])
  purple.addRow(['说明', '仓库', '库存'])
  purple.addRow(['库存', 'DALIAN', 1])
  return Buffer.from(await workbook.xlsx.writeBuffer())
}

async function weeklyShipmentWorkbook() {
  const workbook = new ExcelJS.Workbook()
  const warehouses = ['CHONGQING', 'DALIAN', 'QINGDAO', 'SHANGHAI', 'WUHAN', 'XIAMEN', 'XINGANG', 'HUANGPU\nSHEKOU']
  for (const sheetName of ['土维艺', '紫维艺']) {
    const sheet = workbook.addWorksheet(sheetName)
    sheet.addRow(['产品', '仓库', '库存（忽略）', '在途'])
    sheet.addRow(['产品', '仓库', '库存（忽略）', 36])
    warehouses.forEach((warehouse, index) => sheet.addRow([null, warehouse, 999, index === 0 ? 20 : 0]))
  }
  return Buffer.from(await workbook.xlsx.writeBuffer())
}

function expectConfirmed(response: request.Response) {
  expect(response.body.summary.errorRows).toBe(0)
  expect(response.body.calculation.calculationRunId).toEqual(expect.any(String))
}

describe('xlsx import route transport', () => {
  it('checks authentication before parsing an uploaded file for every import adapter', async () => {
    const { app } = await createSeededTestApp()
    for (const route of importRoutes) {
      await request(app)
        .post(operationPath(route.path, 'preview'))
        .set('Content-Type', 'multipart/form-data; boundary=TradaBoundary')
        .send('--TradaBoundary\r\nContent-Disposition: form-data; name="file"; filename="truncated.xlsx"\r\n')
        .expect(401, { message: '请先登录' })
    }
  })

  it('checks each write permission before parsing an uploaded file', async () => {
    const { app, pool } = await createSeededTestApp()
    await pool.query("update users set role = 'dashboard_viewer' where username = 'johnson'")
    const agent = await loginCompatibleUser(app, 'johnson')

    for (const route of importRoutes) {
      await agent
        .post(operationPath(route.path, 'preview'))
        .set('Content-Type', 'multipart/form-data; boundary=TradaBoundary')
        .send('--TradaBoundary\r\nContent-Disposition: form-data; name="file"; filename="truncated.xlsx"\r\n')
        .expect(403, { message: '无权访问' })
    }
  })

  it('preserves every adapter’s missing-file feedback on preview and confirm', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    for (const route of importRoutes) {
      await agent.post(operationPath(route.path, 'preview')).expect(400, { message: route.missingFileMessage })
      await agent.post(operationPath(route.path, 'confirm')).expect(400, { message: route.missingFileMessage })
    }
  })

  it('rejects an authenticated XLSX upload larger than 10 MB before preview', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    await agent
      .post('/api/inventories/import/preview')
      .attach('file', Buffer.alloc(10 * 1024 * 1024 + 1, 'x'), 'too-large.xlsx')
      .expect(413, { message: 'XLSX 文件不能超过 10MB' })
  })

  it('reaches every domain confirm callback with the uploaded workbook', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    const inventory = await aaStarInventoryWorkbook()
    const inventoryPreview = await agent
      .post('/api/inventories/import/preview')
      .query({ templateId: 'INV-IMPORT-TPL-AASTAR', balanceDate: '2026-09-01' })
      .attach('file', inventory, 'inventory.xlsx')
      .expect(200)
    const inventoryResponse = await agent
      .post('/api/inventories/import/confirm')
      .query({ templateId: 'INV-IMPORT-TPL-AASTAR', balanceDate: '2026-09-01' })
      .set('X-Import-Preview-Token', inventoryPreview.body.confirmationToken)
      .attach('file', inventory, 'inventory.xlsx')
      .expect(200)
    expectConfirmed(inventoryResponse)

    const shipment = await weeklyShipmentWorkbook()
    const shipmentPreview = await agent
      .post('/api/shipments/import/preview')
      .field('templateId', 'INV-IMPORT-TPL-AASTAR')
      .field('snapshotDate', '2026-09-01')
      .field('scheduleYear', '2026')
      .attach('file', shipment, 'shipment.xlsx')
      .expect(200)
    const shipmentResponse = await agent
      .post('/api/shipments/import/confirm')
      .field('templateId', 'INV-IMPORT-TPL-AASTAR')
      .field('snapshotDate', '2026-09-01')
      .field('scheduleYear', '2026')
      .set('X-Import-Preview-Token', shipmentPreview.body.confirmationToken)
      .attach('file', shipment, 'shipment.xlsx')
      .expect(200)
    expect(shipmentResponse.body).toMatchObject({ importedRows: 2, totalQuantityTon: '40.000' })
    expect(shipmentResponse.body.calculation.calculationRunId).toEqual(expect.any(String))

    const customerOrder = await workbookBuffer('客户订单', ['客户', '仓库名称', 'SKU 名称', '出货日期', '订单吨数', '备注'], [[
      '塔斯汀', '上海仓', '土维艺起酥油', '20260508', 1.6, 'transport callback order',
    ]])
    const customerOrderResponse = await agent
      .post('/api/customer-orders/import/confirm?customerId=CUST-001')
      .attach('file', customerOrder, 'customer-order.xlsx')
      .expect(200)
    expectConfirmed(customerOrderResponse)

    const splitTemplate = await workbookBuffer('客户计划分摊模板', ['模板名称', '仓库名称', '分摊比例%'], [[
      'transport callback template', '上海仓', 100,
    ]])
    const splitTemplateResponse = await agent
      .post('/api/customer-plan-split-templates/import/confirm?customerId=CUST-001')
      .attach('file', splitTemplate, 'split-template.xlsx')
      .expect(200)
    expectConfirmed(splitTemplateResponse)
  })
})
