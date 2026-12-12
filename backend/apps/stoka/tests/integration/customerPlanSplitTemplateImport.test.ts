// @vitest-environment node
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { createSeededTestApp } from '../fixtures/testApp'
import { TEST_ONLY_PASSWORDS } from '../fixtures/testCredentials'

const retiredRoutes = [
  ['get', '/customer-plan-split-templates?customerId=CUST-001'],
  ['get', '/customer-plan-split-templates/template?customerId=CUST-001'],
  ['post', '/customer-plan-split-templates/import/preview?customerId=CUST-001'],
  ['post', '/customer-plan-split-templates/import/confirm?customerId=CUST-001'],
  ['delete', '/customer-plan-split-templates/TPL-CUST-001-DEFAULT'],
] as const

async function login(
  app: Parameters<typeof request.agent>[0],
  username: string,
  password: string,
) {
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username, password }).expect(200)
  return agent
}

async function storedTemplateState(pool: {
  query: (sql: string) => Promise<{ rows: unknown[] }>
}) {
  const [templates, lines, audits] = await Promise.all([
    pool.query('select * from customer_plan_split_templates order by id'),
    pool.query('select * from customer_plan_split_template_lines order by template_id, warehouse_id'),
    pool.query('select * from operation_logs order by id'),
  ])
  return {
    templates: templates.rows,
    lines: lines.rows,
    audits: audits.rows,
  }
}

describe('retired customer plan split template namespace', () => {
  it('checks authentication and plan-write permission before exposing retirement', async () => {
    const { app, pool } = await createSeededTestApp()
    await pool.query("update users set role = 'dashboard_viewer' where username = 'johnson'")
    const viewer = await login(app, 'johnson', TEST_ONLY_PASSWORDS.compatibleUser)

    for (const [method, path] of retiredRoutes) {
      await request(app)[method](`/api${path}`).expect(401)
      await viewer[method](`/api${path}`).expect(403)
    }
  })

  it('returns 410 before parsing imports and keeps historical templates unchanged', async () => {
    const { app, pool } = await createSeededTestApp()
    // Retired defaults are no longer seeded; explicitly model retained history.
    await pool.query(`insert into customer_plan_split_templates (id, customer_id, template_name, status)
      values ('TPL-CUST-001-DEFAULT', 'CUST-001', '历史测试模板', 'inactive')`)
    await pool.query(`insert into customer_plan_split_template_lines (id, template_id, customer_id, warehouse_id, split_ratio_pct)
      values ('HISTORICAL-LINE', 'TPL-CUST-001-DEFAULT', 'CUST-001', 'WH-001', 100)`)
    const admin = await login(app, 'admin', TEST_ONLY_PASSWORDS.admin)
    const before = await storedTemplateState(pool)

    expect(before.templates.length).toBeGreaterThan(0)
    expect(before.lines.length).toBeGreaterThan(0)

    for (const [method, path] of retiredRoutes) {
      const call = admin[method](`/api${path}`)
      if (method === 'post') {
        call
          .set('Content-Type', 'multipart/form-data; boundary=Unfinished')
          .send('--Unfinished\r\ninvalid workbook')
      }
      const response = await call.expect(410)
      expect(response.body).toEqual({
        message: '客户计划分摊模板及 Excel 导入已退役；请在网页端自然月矩阵中维护每条计划的港口大仓',
      })
    }

    expect(await storedTemplateState(pool)).toEqual(before)
  })
})
