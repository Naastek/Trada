// @vitest-environment node
import { randomUUID } from 'node:crypto'
import { Pool, type QueryResult, type QueryResultRow } from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { schemaSql } from '../../server/db/schemaSql'
import { createProduct, updateProduct } from '../../server/modules/masterData/masterDataService'
import type { Queryable, TransactionCapable, TransactionClient } from '../../server/shared/types'

// Opt-in only; an isolated schema is created and removed inside the dedicated demo DB.
const databaseUrl = process.env.STOKA_PRODUCT_UNITS_TEST_DATABASE_URL
if (databaseUrl) {
  const url = new URL(databaseUrl)
  if (!['development', 'test'].includes(process.env.NODE_ENV ?? '')
    || !['127.0.0.1', 'localhost'].includes(url.hostname)
    || url.port !== '15466' || url.pathname !== '/stoka_product_units_v2_demo') {
    throw new Error('PostgreSQL product unit regression requires dedicated local 15466/stoka_product_units_v2_demo')
  }
}

describe.skipIf(!databaseUrl)('product catalog real PostgreSQL transaction barriers', () => {
  const schemaName = `product_units_test_${randomUUID().replaceAll('-', '')}`
  let control: Pool
  let pool: Pool

  beforeAll(async () => {
    control = new Pool({ connectionString: databaseUrl })
    await control.query(`create schema "${schemaName}"`)
    pool = new Pool({ connectionString: databaseUrl, options: `-c search_path=${schemaName}` })
    await pool.query(schemaSql)
  })
  afterAll(async () => {
    await pool?.end()
    if (control) {
      // Generated schema belongs exclusively to this test run, never public.
      await control.query(`drop schema if exists "${schemaName}" cascade`)
      await control.end()
    }
  })

  it('serializes same-code and same-id creations across the ready and pending stores', async () => {
    for (const mode of ['code', 'id']) {
      const base = { productName: '并发验证', packageQuantity: 2, packageUnit: '瓶' }
      const outcomes = await Promise.allSettled([
        createProduct(pool, undefined, { ...base, id: `RACE-${mode}-A`, productCode: `RACE-${mode}`, measureUnit: 'kg' }),
        createProduct(pool, undefined, { ...base, id: mode === 'id' ? `RACE-${mode}-A` : `RACE-${mode}-B`, productCode: mode === 'code' ? `RACE-${mode}` : `RACE-${mode}-B`, measureUnit: 'L' }),
      ])
      expect(outcomes.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
      const failed = outcomes.find((result) => result.status === 'rejected') as PromiseRejectedResult
      expect(failed.reason.message).toContain('已被现有产品或待配置规格占用')
    }
  })

  it('rolls back actual insertion, dictionary and promotion state if the final audit fails', async () => {
    await createProduct(pool, undefined, { id: 'PG-PROMOTE', productName: '转正回滚', packageQuantity: 500, measureUnit: 'mL', packageUnit: '瓶' })
    const failurePool: Queryable & TransactionCapable = {
      query: pool.query.bind(pool),
      connect: async (): Promise<TransactionClient> => {
        const client = await pool.connect()
        return {
          release: client.release.bind(client),
          query: async <T extends QueryResultRow = QueryResultRow>(sql: string, params?: unknown[]): Promise<QueryResult<T>> => {
            if (sql.includes('insert into operation_logs') && params?.[2] === 'promote') throw new Error('PG promotion audit fault')
            return client.query<T>(sql, params)
          },
        }
      },
    }
    await expect(updateProduct(failurePool, undefined, 'PG-PROMOTE', { measureUnit: 'g' })).rejects.toThrow('PG promotion audit fault')
    expect((await pool.query("select id from products where id = 'PG-PROMOTE'")).rows).toEqual([])
    expect((await pool.query("select lifecycle, measure_unit from pending_product_specifications where id = 'PG-PROMOTE'")).rows[0])
      .toEqual({ lifecycle: 'pending', measure_unit: 'mL' })
    const result = await updateProduct(pool, undefined, 'PG-PROMOTE', { measureUnit: 'g' })
    expect(result).toMatchObject({ storageState: 'ready', boxWeightKg: '0.500' })
    expect((await pool.query("select lifecycle from pending_product_specifications where id = 'PG-PROMOTE'")).rows[0]).toEqual({ lifecycle: 'promoted' })
  })

  it('reports an uncertain commit without issuing rollback or claiming the product was not saved', async () => {
    const commands: string[] = []
    const failurePool: Queryable & TransactionCapable = {
      query: pool.query.bind(pool),
      connect: async (): Promise<TransactionClient> => {
        const client = await pool.connect()
        return {
          release: client.release.bind(client),
          query: async <T extends QueryResultRow = QueryResultRow>(sql: string, params?: unknown[]): Promise<QueryResult<T>> => {
            commands.push(sql)
            const result = await client.query<T>(sql, params)
            if (sql === 'commit') throw new Error('lost commit acknowledgement')
            return result
          },
        }
      },
    }
    await expect(createProduct(failurePool, undefined, { id: 'PG-UNCERTAIN', productName: '提交不确定', packageQuantity: 2, measureUnit: 'L', packageUnit: '瓶' }))
      .rejects.toMatchObject({ status: 500, details: { code: 'STOKA_COMMIT_OUTCOME_UNKNOWN', retryable: false } })
    expect(commands).not.toContain('rollback')
    expect((await pool.query("select lifecycle from pending_product_specifications where id = 'PG-UNCERTAIN'")).rows[0]).toEqual({ lifecycle: 'pending' })
  })
})
