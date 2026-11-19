// @vitest-environment node
import { randomUUID } from 'node:crypto'
import http from 'node:http'
import { Pool, type QueryResult, type QueryResultRow } from 'pg'
import request from 'supertest'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { createApp } from '../../server/createApp'
import { schemaSql } from '../../server/db/schemaSql'
import { hashPassword } from '../../server/modules/auth/password'
import {
  createMockFeishuBitableClient,
  MOCK_BITABLE_APP_TOKEN,
  MOCK_FIELD_MAPPING,
  MOCK_ORDER_TABLE_ID,
  MOCK_ORDER_RECORD_ID,
  MOCK_PLAN_TABLE_ID,
} from '../../server/modules/feishuBitable/feishuBitableMockFixture'
import { feishuBitableSourceKey } from '../../server/modules/feishuBitable/feishuBitableContract'
import type { Queryable, TransactionCapable, TransactionClient } from '../../server/shared/types'
import { TEST_ONLY_PASSWORDS } from '../fixtures/testCredentials'

// Opt-in only; the test creates and removes a private schema in the dedicated local audit database.
const databaseUrl = process.env.STOKA_PRODUCT_UNITS_TEST_DATABASE_URL
if (databaseUrl) {
  const url = new URL(databaseUrl)
  if (!['development', 'test'].includes(process.env.NODE_ENV ?? '')
    || !['127.0.0.1', 'localhost'].includes(url.hostname)
    || url.port !== '15466' || url.pathname !== '/stoka_product_units_v2_demo') {
    throw new Error('Feishu sync concurrency regression requires dedicated local 15466/stoka_product_units_v2_demo')
  }
}

function delay(milliseconds: number) {
  return new Promise<void>((resolve) => setTimeout(resolve, milliseconds))
}

async function waitForFirstIdentityRead(firstSync: Promise<void>, firstReadReached: Promise<void>) {
  let timeout: NodeJS.Timeout | undefined
  try {
    await Promise.race([
      firstReadReached,
      firstSync.then(() => { throw new Error('同步在读取飞书订单身份前结束') }),
      new Promise<never>((_resolve, reject) => {
        timeout = setTimeout(() => reject(new Error('等待飞书订单身份读取超时')), 5_000)
      }),
    ])
  } finally {
    if (timeout) clearTimeout(timeout)
  }
}

async function listen(server: http.Server) {
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      server.off('error', reject)
      resolve()
    })
  })
}

async function close(server: http.Server) {
  if (!server.listening) return
  await new Promise<void>((resolve, reject) => {
    server.close((error) => error ? reject(error) : resolve())
  })
}

function delayFirstOrderIdentityRead(pool: Pool) {
  let firstIdentityRead: (() => void) | undefined
  let releaseFirstIdentityRead: (() => void) | undefined
  const firstReadReached = new Promise<void>((resolve) => { firstIdentityRead = resolve })
  const secondReadReached = new Promise<void>((resolve) => { releaseFirstIdentityRead = resolve })
  let identityReads = 0
  const delayedPool: Queryable & TransactionCapable = {
    query: pool.query.bind(pool),
    connect: async (): Promise<TransactionClient> => {
      const client = await pool.connect()
      return {
        release: client.release.bind(client),
        query: async <T extends QueryResultRow = QueryResultRow>(sql: string, params?: unknown[]): Promise<QueryResult<T>> => {
          const result = await client.query<T>(sql, params)
          if (sql.includes('from actual_pickups') && sql.includes('feishu_record_id = $1') && sql.includes('for update')) {
            identityReads += 1
            if (identityReads === 1) {
              firstIdentityRead?.()
              await Promise.race([secondReadReached, delay(300)])
            } else if (identityReads === 2) {
              releaseFirstIdentityRead?.()
            }
          }
          return result
        },
      }
    },
  }
  return { pool: delayedPool, firstReadReached }
}

describe.skipIf(!databaseUrl)('Feishu Bitable sync real PostgreSQL concurrency barrier', () => {
  const schemaName = `feishu_sync_race_${randomUUID().replaceAll('-', '')}`
  let control: Pool
  let pool: Pool

  beforeAll(async () => {
    control = new Pool({ connectionString: databaseUrl })
    await control.query(`create schema "${schemaName}"`)
    pool = new Pool({ connectionString: databaseUrl, options: `-c search_path=${schemaName}` })
    await pool.query(schemaSql)
    const passwordHash = await hashPassword(TEST_ONLY_PASSWORDS.admin)
    await pool.query(
      `insert into users (id, username, display_name, role, password_hash)
       values ('USER-ADMIN', 'admin', '管理员', 'admin', $1)`,
      [passwordHash],
    )
    await pool.query(
      `insert into products (id, product_code, product_name, product_family, box_weight_kg, box_conversion_rate)
       values ('SKU-001', 'SKU-001', '土维艺起酥油', '起酥油', 16, 0.016)`,
    )
    await pool.query(
      `insert into customers (id, customer_code, customer_name)
       values ('CUST-001', 'CUST-001', '塔斯汀')`,
    )
    await pool.query(
      `insert into warehouses (id, warehouse_code, warehouse_name, port_name, region)
       values ('WH-001', 'WH-001', '上海仓', '上海', '华东')`,
    )
    await pool.query(
      `insert into product_customer_bindings (id, product_id, customer_id)
       values ('BIND-001', 'SKU-001', 'CUST-001')`,
    )
  })

  afterAll(async () => {
    await pool?.end()
    if (control) {
      await control.query(`drop schema if exists "${schemaName}" cascade`)
      await control.end()
    }
  })

  it('keeps the settings row locked until an in-flight plan sync commits', async () => {
    const mock = createMockFeishuBitableClient()
    let reachRead!: () => void
    let releaseRead!: () => void
    const reached = new Promise<void>(resolve => { reachRead = resolve })
    const release = new Promise<void>(resolve => { releaseRead = resolve })
    const app = createApp({ pool, useMemorySession: true,
      backupScheduler: { schedule: () => ({ stop: () => undefined }) },
      feishuBitableRuntime: { mode: 'mock', client: { ...mock,
        async listRecords(token, table) {
          if (table === MOCK_PLAN_TABLE_ID) { reachRead(); await release }
          return mock.listRecords(token, table)
        },
      } },
    })
    const server = http.createServer(app)
    try {
      await listen(server)
      const first = request.agent(server)
      const second = request.agent(server)
      await Promise.all([first, second].map(agent => agent.post('/api/auth/login')
        .send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin }).expect(200)))
      await first.put('/api/feishu-bitable/settings').send({
        bitableAppToken: MOCK_BITABLE_APP_TOKEN, planTableId: MOCK_PLAN_TABLE_ID, mapping: MOCK_FIELD_MAPPING,
      }).expect(200)
      const sync = first.post('/api/feishu-bitable/sync').send({ table: 'plans' }).expect(200).then(() => undefined)
      await waitForFirstIdentityRead(sync, reached)
      const save = second.put('/api/feishu-bitable/settings').send({
        mapping: { ...MOCK_FIELD_MAPPING, plans: { ...MOCK_FIELD_MAPPING.plans, quantity: '新箱数列' } },
      }).expect(200).then(() => 'saved')
      try {
        await expect(Promise.race([save, delay(150).then(() => 'waiting')])).resolves.toBe('waiting')
      } finally {
        releaseRead()
        await Promise.all([sync, save])
      }
      const settings = await pool.query("select field_mapping_json from feishu_bitable_settings where id = 'default'")
      expect(settings.rows[0].field_mapping_json.plans.quantity).toBe('新箱数列')
    } finally {
      releaseRead()
      await close(server)
    }
  })

  it('serializes two same-source-order syncs before either can decide to create', async () => {
    const race = delayFirstOrderIdentityRead(pool)
    const app = createApp({
      pool: race.pool,
      useMemorySession: true,
      backupScheduler: { schedule: () => ({ stop: () => undefined }) },
      feishuBitableRuntime: { mode: 'mock', client: createMockFeishuBitableClient() },
    })
    const server = http.createServer(app)
    try {
      await listen(server)
      const first = request.agent(server)
      const second = request.agent(server)
      await Promise.all([
        first.post('/api/auth/login').send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin }).expect(200),
        second.post('/api/auth/login').send({ username: 'admin', password: TEST_ONLY_PASSWORDS.admin }).expect(200),
      ])
      await first.put('/api/feishu-bitable/settings').send({
        bitableAppToken: MOCK_BITABLE_APP_TOKEN,
        orderTableId: MOCK_ORDER_TABLE_ID,
        mapping: MOCK_FIELD_MAPPING,
      }).expect(200)

      const firstSync = first.post('/api/feishu-bitable/sync').send({ table: 'orders' }).expect(200).then(response => {
        expect(response.body.summary.mappingIssues).toEqual([])
        expect(response.body.summary.ordersUpserted).toBe(1)
      })
      await waitForFirstIdentityRead(firstSync, race.firstReadReached)
      const secondSync = second.post('/api/feishu-bitable/sync').send({ table: 'orders' }).expect(200).then(response => {
        expect(response.body.summary.mappingIssues).toEqual([])
        expect(response.body.summary.ordersUpserted).toBe(1)
      })
      await Promise.all([firstSync, secondSync])

      const synced = await pool.query<{ id: string; source: string; feishu_record_id: string }>(
        "select id, source, feishu_record_id from actual_pickups where status = 'posted'",
      )
      expect(synced.rows).toHaveLength(1)
      expect(synced.rows[0]).toMatchObject({
        source: feishuBitableSourceKey(MOCK_BITABLE_APP_TOKEN, MOCK_ORDER_TABLE_ID, MOCK_FIELD_MAPPING.orders),
        feishu_record_id: MOCK_ORDER_RECORD_ID,
      })
    } finally {
      await close(server)
    }
  }, 10_000)
})
