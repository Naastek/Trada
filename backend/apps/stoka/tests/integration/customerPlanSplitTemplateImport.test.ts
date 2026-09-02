// @vitest-environment node
import { TEST_ONLY_PASSWORDS } from '../fixtures/testCredentials'
import ExcelJS from 'exceljs'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { createSeededTestApp } from '../fixtures/testApp'

async function loginAdmin(app: Parameters<typeof request.agent>[0]) {
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin }).expect(200)
  return agent
}

async function percentFormattedSplitTemplate(): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('客户计划分摊模板')
  sheet.addRow(['模板名称', '仓库名称', '分摊比例%'])
  for (const [warehouseName, ratioPct] of [
    ['上海仓', 19.05],
    ['重庆仓', 4.76],
    ['湖北武汉仓', 23.81],
    ['天津新港仓', 33.33],
    ['山东青岛仓', 14.29],
    ['广州黄埔/深圳蛇口仓', 4.76],
  ] as const) {
    const row = sheet.addRow(['百分比格式模板', warehouseName, ratioPct / 100])
    row.getCell(3).numFmt = '0.00%'
  }
  const buffer = await workbook.xlsx.writeBuffer()
  return Buffer.from(buffer)
}

async function splitTemplateWorkbook(rows: unknown[][]): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('客户计划分摊模板')
  sheet.addRow(['模板名称', '仓库名称', '分摊比例%'])
  rows.forEach((row) => sheet.addRow(row))
  return Buffer.from(await workbook.xlsx.writeBuffer())
}

describe('customer plan split template xlsx import', () => {
  it('lists and deletes managed split templates', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    const list = await agent.get('/api/customer-plan-split-templates?customerId=CUST-001').expect(200)
    expect(list.body.rows.length).toBeGreaterThan(0)
    const templateId = list.body.rows[0].id

    await agent.delete(`/api/customer-plan-split-templates/${templateId}`).expect(200)

    const remaining = await pool.query<{ count: string }>(
      `select count(*)::text as count
       from customer_plan_split_templates
       where id = $1`,
      [templateId],
    )
    const remainingLines = await pool.query<{ count: string }>(
      `select count(*)::text as count
       from customer_plan_split_template_lines
       where template_id = $1`,
      [templateId],
    )
    expect(remaining.rows[0].count).toBe('0')
    expect(remainingLines.rows[0].count).toBe('0')
  })

  it('accepts Excel-native percentage cells as 0-100 split ratios', async () => {
    const { app, pool } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const workbook = await percentFormattedSplitTemplate()

    const preview = await agent
      .post('/api/customer-plan-split-templates/import/preview?customerId=CUST-001')
      .attach('file', workbook, 'split-template.xlsx')
      .expect(200)

    expect(preview.body.summary).toMatchObject({
      totalRows: 6,
      templateRows: 6,
      templateCount: 1,
      errorRows: 0,
    })
    expect(preview.body.rows[0]).toMatchObject({
      templateName: '百分比格式模板',
      warehouseName: '上海仓',
      ratioPct: '19.05',
    })

    await agent
      .post('/api/customer-plan-split-templates/import/confirm?customerId=CUST-001')
      .attach('file', workbook, 'split-template.xlsx')
      .expect(200)

    const stored = await pool.query<{ total: string }>(
      `select coalesce(sum(l.split_ratio_pct), 0)::text as total
       from customer_plan_split_templates t
       join customer_plan_split_template_lines l on l.template_id = t.id
       where t.customer_id = 'CUST-001'
         and t.template_name = '百分比格式模板'`,
    )
    expect(Number(stored.rows[0].total)).toBeCloseTo(100, 2)
  })

  it('reports a non-empty template row whose split ratio is blank', async () => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const workbook = await splitTemplateWorkbook([
      ['比例缺失模板', '上海仓', 100],
      ['比例缺失模板', '广州黄埔/深圳蛇口仓', ''],
    ])

    const preview = await agent
      .post('/api/customer-plan-split-templates/import/preview?customerId=CUST-001')
      .attach('file', workbook, 'split-template.xlsx')
      .expect(200)

    expect(preview.body.summary).toMatchObject({ totalRows: 2, templateRows: 1, errorRows: 1 })
    expect(preview.body.errors).toContainEqual({ rowNumber: 3, message: '分摊比例必填' })

    await agent
      .post('/api/customer-plan-split-templates/import/confirm?customerId=CUST-001')
      .attach('file', workbook, 'split-template.xlsx')
      .expect(400)
  })

  it.each([
    {
      name: 'scientific notation',
      rows: [['科学记数模板', '上海仓', '1e2']],
      errorRows: [2],
    },
    {
      name: 'ratios with more than two decimal places',
      rows: [
        ['精度漂移模板', '上海仓', 50.004],
        ['精度漂移模板', '广州黄埔/深圳蛇口仓', 49.991],
      ],
      errorRows: [2, 3],
    },
  ])('rejects $name instead of rounding it into a template', async ({ rows, errorRows }) => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)
    const workbook = await splitTemplateWorkbook(rows)

    const preview = await agent
      .post('/api/customer-plan-split-templates/import/preview?customerId=CUST-001')
      .attach('file', workbook, 'split-template.xlsx')
      .expect(200)

    expect(preview.body.summary.errorRows).toBe(errorRows.length)
    expect(preview.body.errors).toEqual(errorRows.map((rowNumber) => ({
      rowNumber,
      message: '分摊比例必须是大于 0 且最多 2 位小数的普通十进制数字',
    })))
  })

  it.each([
    {
      name: '99.99%',
      rows: [
        ['比例不足模板', '上海仓', '50.00'],
        ['比例不足模板', '广州黄埔/深圳蛇口仓', '49.99'],
      ],
    },
    {
      name: '100.01%',
      rows: [
        ['比例超额模板', '上海仓', '50.01'],
        ['比例超额模板', '广州黄埔/深圳蛇口仓', '50.00'],
      ],
    },
  ])('requires the normalized split-ratio basis-point total to equal 10000 for $name', async ({ name, rows }) => {
    const { app } = await createSeededTestApp()
    const agent = await loginAdmin(app)

    const preview = await agent
      .post('/api/customer-plan-split-templates/import/preview?customerId=CUST-001')
      .attach('file', await splitTemplateWorkbook(rows), 'split-template.xlsx')
      .expect(200)

    expect(preview.body.summary.errorRows).toBe(1)
    expect(preview.body.errors).toContainEqual({
      rowNumber: 2,
      message: `同一模板的大仓比例合计必须等于 100%，当前为 ${name}`,
    })
  })
})
