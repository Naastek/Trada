// @vitest-environment node
import ExcelJS from 'exceljs'
import request from 'supertest'
import { describe, expect, it } from 'vitest'
import { createApp } from '../../server/createApp'
import type { Queryable, TransactionCapable, TransactionClient } from '../../server/shared/types'
import { createTestPool } from '../fixtures/testDb'
import { TEST_ONLY_PASSWORDS } from '../fixtures/testCredentials'
import { createListeningTestServer } from '../fixtures/testApp'

async function loginScopedUser(app: Parameters<typeof request.agent>[0]) {
  const agent = request.agent(app)
  await agent.post('/api/auth/login').send({ username: 'johnson', password: TEST_ONLY_PASSWORDS.compatibleUser }).expect(200)
  return agent
}

async function scopedPool(onBegin: (client: TransactionClient) => Promise<void>) {
  const base = await createTestPool(true) as Queryable & TransactionCapable
  await base.query(
    `insert into user_customer_scopes (id, user_id, customer_id)
     values ('SCOPE-PLAN-JOHNSON-TXN', 'USER-JOHNSON', 'CUST-001')`,
  )
  let racePending = true
  const pool: TransactionCapable = {
    query: (text, values) => base.query(text, values),
    connect: async () => {
      const client = await base.connect()
      return {
        query: async (text, values) => {
          const result = await client.query(text, values)
          if (racePending && text.replace(/\s+/g, ' ').trim().toLowerCase() === 'begin') {
            racePending = false
            await onBegin(client)
          }
          return result
        },
        release: (error) => client.release(error),
      }
    },
  }
  return { base, pool }
}

function planPayload(id: string) {
  return {
    id,
    customerId: 'CUST-001',
    productId: 'SKU-001',
    planStartDate: '2026-06-20',
    planEndDate: '2026-06-20',
    totalQtyTon: '16.000',
    planningBufferPct: '100.00',
    splits: [{ warehouseId: 'WH-001', splitQtyTon: '16.000' }],
  }
}

async function insertPlan(pool: Queryable, id: string) {
  await pool.query(
    `insert into customer_plans
      (id, customer_id, product_id, plan_start_date, plan_end_date, total_qty_ton, total_box_qty,
       planning_buffer_pct, total_buffered_qty_ton, total_buffer_extra_qty_ton, source, status)
     values ($1, 'CUST-001', 'SKU-001', '2026-06-20', '2026-06-20', 16.000, 1000,
       120.00, 19.200, 3.200, 'manual', 'active')`,
    [id],
  )
  await pool.query(
    `insert into customer_plan_splits
      (id, plan_id, customer_id, warehouse_id, product_id, split_qty_ton, split_box_qty,
       buffered_qty_ton, buffered_box_qty, buffer_extra_qty_ton)
     values ($1, $2, 'CUST-001', 'WH-001', 'SKU-001', 16.000, 1000, 19.200, 1200, 3.200)`,
    [`${id}-SPLIT`, id],
  )
}

async function splitTemplateWorkbook(): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('客户计划分摊模板')
  sheet.addRow(['模板名称', '仓库名称', '分摊比例%'])
  sheet.addRow(['事务范围模板', '上海仓', 100])
  return Buffer.from(await workbook.xlsx.writeBuffer())
}

describe('customer-plan transactional customer scope', () => {
  it('rejects legacy plan creation without opening a write transaction', async () => {
    const { base, pool } = await scopedPool(async (client) => {
      await client.query("update user_customer_scopes set customer_id = 'CUST-002' where user_id = 'USER-JOHNSON'")
    })
    const agent = await loginScopedUser(await createListeningTestServer(createApp({ pool, useMemorySession: true })))

    await agent.post('/api/customer-plans').send(planPayload('PLAN-SCOPE-CREATE-RACE')).expect(410)
    expect((await base.query("select 1 from customer_plans where id = 'PLAN-SCOPE-CREATE-RACE'")).rowCount).toBe(0)
  })

  it.each(['patch', 'bulk-update'] as const)('rejects legacy plan %s without entering a business transaction', async (operation) => {
    const id = `PLAN-SCOPE-${operation.toUpperCase()}-RACE`
    const { base, pool } = await scopedPool(async (client) => {
      await client.query("update customer_plans set customer_id = 'CUST-002' where id = $1", [id])
    })
    await insertPlan(base, id)
    const agent = await loginScopedUser(await createListeningTestServer(createApp({ pool, useMemorySession: true })))

    const response = operation === 'patch'
      ? agent.patch(`/api/customer-plans/${id}`).send({ planEndDate: '2026-06-21' })
      : agent.post('/api/customer-plans/bulk-update').send({ ids: [id], patch: { planEndDate: '2026-06-21' } })
    await response.expect(410)
    const row = (await base.query<{ customer_id: string; plan_end_date: unknown; status: string }>(
      'select customer_id, plan_end_date, status from customer_plans where id = $1',
      [id],
    )).rows[0]
    expect(row.customer_id).toBe('CUST-001')
    expect(row.plan_end_date instanceof Date
      ? row.plan_end_date.toISOString().slice(0, 10)
      : String(row.plan_end_date).slice(0, 10)).toBe('2026-06-20')
    expect(row.status).toBe('active')
  })

  it('rejects the retired plan-delete route before opening a business transaction', async () => {
    const id = 'PLAN-SCOPE-RETIRED-DELETE'
    const { base, pool } = await scopedPool(async (client) => {
      await client.query("update customer_plans set customer_id = 'CUST-002' where id = $1", [id])
    })
    await insertPlan(base, id)
    const agent = await loginScopedUser(await createListeningTestServer(createApp({ pool, useMemorySession: true })))
    await agent.delete(`/api/customer-plans/${id}`).expect(410)
    expect((await base.query('select customer_id, status from customer_plans where id = $1', [id])).rows[0])
      .toMatchObject({ customer_id: 'CUST-001', status: 'active' })
  })

  it('rejects the retired split-template confirm without entering a transaction', async () => {
    const { base, pool } = await scopedPool(async (client) => {
      await client.query("update user_customer_scopes set customer_id = 'CUST-002' where user_id = 'USER-JOHNSON'")
    })
    const agent = await loginScopedUser(await createListeningTestServer(createApp({ pool, useMemorySession: true })))

    await agent
      .post('/api/customer-plan-split-templates/import/confirm?customerId=CUST-001')
      .attach('file', await splitTemplateWorkbook(), 'templates.xlsx')
      .expect(410)
    expect((await base.query(
      "select 1 from customer_plan_split_templates where template_name = '事务范围模板'",
    )).rowCount).toBe(0)
  })

  it('keeps a legacy split template unchanged when the retired delete endpoint is called', async () => {
    const templateId = 'TPL-SCOPE-DELETE-RACE'
    const { base, pool } = await scopedPool(async (client) => {
      await client.query("update customer_plan_split_templates set customer_id = 'CUST-002' where id = $1", [templateId])
    })
    await base.query(
      `insert into customer_plan_split_templates
        (id, customer_id, template_name, status, created_by)
       values ($1, 'CUST-001', '待删除事务模板', 'active', 'USER-JOHNSON')`,
      [templateId],
    )
    const agent = await loginScopedUser(await createListeningTestServer(createApp({ pool, useMemorySession: true })))

    await agent.delete(`/api/customer-plan-split-templates/${templateId}`).expect(410)
    expect((await base.query('select 1 from customer_plan_split_templates where id = $1', [templateId])).rowCount).toBe(1)
  })
})
