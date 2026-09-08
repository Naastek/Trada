// @vitest-environment node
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
     values ('SCOPE-JOHNSON-TXN', 'USER-JOHNSON', 'CUST-001')`,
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

async function insertOrder(pool: Queryable, id: string) {
  await pool.query(
    `insert into actual_pickups
      (id, customer_id, warehouse_id, product_id, outbound_date, qty_ton, box_qty, status, source, remark)
     values ($1, 'CUST-001', 'WH-001', 'SKU-001', '2026-05-08', 1.600, 100, 'posted', 'manual', '原始')`,
    [id],
  )
}

describe('customer-order transactional customer scope', () => {
  it('does not open a write transaction for the retired manual create endpoint', async () => {
    const { base, pool } = await scopedPool(async (client) => {
      await client.query("update user_customer_scopes set customer_id = 'CUST-002' where user_id = 'USER-JOHNSON'")
    })
    const agent = await loginScopedUser(await createListeningTestServer(createApp({ pool, useMemorySession: true })))

    await agent.post('/api/customer-orders').send({
      id: 'ORDER-SCOPE-CREATE-RACE', customerId: 'CUST-001', warehouseId: 'WH-001', productId: 'SKU-001',
      outboundDate: '2026-05-08', qtyTon: '1.600',
    }).expect(410)

    expect((await base.query("select 1 from actual_pickups where id = 'ORDER-SCOPE-CREATE-RACE'")).rowCount).toBe(0)
  })

  it('does not import customer orders through the retired XLSX confirm endpoint', async () => {
    const { base, pool } = await scopedPool(async (client) => {
      await client.query("update user_customer_scopes set customer_id = 'CUST-002' where user_id = 'USER-JOHNSON'")
    })
    const agent = await loginScopedUser(await createListeningTestServer(createApp({ pool, useMemorySession: true })))

    await agent
      .post('/api/customer-orders/import/confirm?customerId=CUST-001')
      .attach('file', Buffer.from('not processed'), 'orders.xlsx')
      .expect(410)

    expect((await base.query("select 1 from actual_pickups where remark = '事务内校验'")).rowCount).toBe(0)
  })

  it('rejects legacy order updates without entering a business transaction', async () => {
    const { base, pool } = await scopedPool(async (client) => {
      await client.query(
        "update actual_pickups set customer_id = 'CUST-002', product_id = 'SKU-002' where id = 'ORDER-SCOPE-UPDATE-RACE'",
      )
    })
    await insertOrder(base, 'ORDER-SCOPE-UPDATE-RACE')
    const agent = await loginScopedUser(await createListeningTestServer(createApp({ pool, useMemorySession: true })))

    await agent.patch('/api/customer-orders/ORDER-SCOPE-UPDATE-RACE').send({ remark: '越权修改' }).expect(410)

    const row = await base.query<{ customer_id: string; remark: string }>(
      "select customer_id, remark from actual_pickups where id = 'ORDER-SCOPE-UPDATE-RACE'",
    )
    expect(row.rows[0]).toEqual({ customer_id: 'CUST-001', remark: '原始' })
  })

  it('rejects legacy order bulk updates before scope or source data can change', async () => {
    const { base, pool } = await scopedPool(async (client) => {
      await client.query(
        "update actual_pickups set customer_id = 'CUST-002' where id = 'ORDER-SCOPE-BULK-UPDATE-RACE'",
      )
    })
    await insertOrder(base, 'ORDER-SCOPE-BULK-UPDATE-RACE')
    const agent = await loginScopedUser(await createListeningTestServer(createApp({ pool, useMemorySession: true })))

    await agent.post('/api/customer-orders/bulk-update').send({
      ids: ['ORDER-SCOPE-BULK-UPDATE-RACE'],
      patch: { remark: '越权批量修改' },
    }).expect(410)

    const row = await base.query<{ customer_id: string; remark: string }>(
      "select customer_id, remark from actual_pickups where id = 'ORDER-SCOPE-BULK-UPDATE-RACE'",
    )
    expect(row.rows[0]).toEqual({ customer_id: 'CUST-001', remark: '原始' })
  })

  it.each([
    ['single delete', (agent: request.SuperAgentTest) => agent.delete('/api/customer-orders/ORDER-SCOPE-DELETE-RACE')],
    ['bulk delete', (agent: request.SuperAgentTest) => agent.post('/api/customer-orders/bulk-delete').send({ ids: ['ORDER-SCOPE-DELETE-RACE'] })],
  ])('rejects retired %s before a business transaction starts', async (_label, requestDelete) => {
    const { base, pool } = await scopedPool(async (client) => {
      await client.query("update actual_pickups set customer_id = 'CUST-002' where id = 'ORDER-SCOPE-DELETE-RACE'")
    })
    await insertOrder(base, 'ORDER-SCOPE-DELETE-RACE')
    const agent = await loginScopedUser(await createListeningTestServer(createApp({ pool, useMemorySession: true })))

    await requestDelete(agent).expect(410)

    const row = await base.query<{ customer_id: string; status: string }>(
      "select customer_id, status from actual_pickups where id = 'ORDER-SCOPE-DELETE-RACE'",
    )
    expect(row.rows[0]).toEqual({ customer_id: 'CUST-001', status: 'posted' })
  })
})
