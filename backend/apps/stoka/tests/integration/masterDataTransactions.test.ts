// @vitest-environment node
import { describe, expect, it } from 'vitest'
import type { QueryResult, QueryResultRow } from 'pg'
import type { Queryable, TransactionCapable, TransactionClient } from '../../server/shared/types'
import {
  deleteProductCustomerBinding,
  replaceCustomerAcceptedProducts,
  updateProductCustomerBinding,
} from '../../server/modules/masterData/masterDataService'
import { createTestPool } from '../fixtures/testDb'

const bindingId = 'PCB-SKU-TXN-PRIMARY-CUST-TXN'

async function createBindingFixture(pool: Queryable) {
  await pool.query(
    `insert into products
       (id, product_code, product_name, product_family, box_conversion_rate)
     values
       ('SKU-TXN-PRIMARY', 'SKU-TXN-PRIMARY', '事务主要产品', '事务测试系列', 100),
       ('SKU-TXN-OLD-SUB', 'SKU-TXN-OLD-SUB', '事务旧备选产品', '事务测试系列', 100),
       ('SKU-TXN-NEW-SUB', 'SKU-TXN-NEW-SUB', '事务新备选产品', '事务测试系列', 100)`,
  )
  await pool.query(
    `insert into customers (id, customer_code, customer_name)
     values ('CUST-TXN', 'CUST-TXN', '事务测试客户')`,
  )
  await pool.query(
    `insert into product_customer_bindings (id, product_id, customer_id)
     values ($1, 'SKU-TXN-PRIMARY', 'CUST-TXN')`,
    [bindingId],
  )
  await pool.query(
    `insert into product_customer_substitutions
       (id, customer_id, product_id, substitute_product_id, substitution_priority)
     values
       ('PCS-TXN-OLD', 'CUST-TXN', 'SKU-TXN-PRIMARY', 'SKU-TXN-OLD-SUB', 1)`,
  )
}

async function readBindingState(pool: Queryable) {
  const [bindings, substitutions, logs] = await Promise.all([
    pool.query<{ id: string; product_id: string; customer_id: string }>(
      `select id, product_id, customer_id
       from product_customer_bindings
       where id = $1`,
      [bindingId],
    ),
    pool.query<{ substitute_product_id: string; substitution_priority: number }>(
      `select substitute_product_id, substitution_priority
       from product_customer_substitutions
       where customer_id = 'CUST-TXN' and product_id = 'SKU-TXN-PRIMARY'
       order by substitution_priority`,
    ),
    pool.query<{ action_type: string }>(
      `select action_type
       from operation_logs
       where object_type = 'product_customer_binding' and object_id = $1
       order by created_at`,
      [bindingId],
    ),
  ])
  return {
    bindings: bindings.rows,
    substitutions: substitutions.rows,
    logs: logs.rows,
  }
}

function injectTransactionFailure(
  pool: Queryable,
  shouldFail: (normalizedSql: string) => boolean,
  message: string,
  rowCountForWrite: (normalizedSql: string) => number = () => 1,
): { events: string[]; pool: TransactionCapable } {
  const events: string[] = []
  const writes: Array<{ text: string; values?: unknown[] }> = []
  const emptyResult = <T extends QueryResultRow>(rowCount = 0) => ({
    rows: [],
    rowCount,
    command: '',
    oid: 0,
    fields: [],
  }) as QueryResult<T>
  const transactionalPool: TransactionCapable = {
    query: async <T extends QueryResultRow = QueryResultRow>(text: string, values?: unknown[]) => {
      events.push(`pool:${text.replace(/\s+/g, ' ').trim()}`)
      return pool.query<T>(text, values)
    },
    connect: async (): Promise<TransactionClient> => {
      return {
        query: async <T extends QueryResultRow = QueryResultRow>(text: string, values?: unknown[]) => {
          const normalized = text.replace(/\s+/g, ' ').trim()
          events.push(`client:${normalized}`)
          if (normalized === 'begin') return emptyResult<T>()
          if (normalized === 'rollback') {
            writes.length = 0
            return emptyResult<T>()
          }
          if (normalized === 'commit') {
            for (const write of writes) {
              await pool.query(write.text, write.values)
            }
            writes.length = 0
            return emptyResult<T>()
          }
          if (shouldFail(normalized)) {
            throw new Error(message)
          }
          if (/^(insert|update|delete)\b/.test(normalized)) {
            const rowCount = rowCountForWrite(normalized)
            if (rowCount > 0) {
              writes.push({ text, values })
            }
            return emptyResult<T>(rowCount)
          }
          return pool.query<T>(text, values)
        },
        release: () => {
          events.push('client:release')
        },
      }
    },
  }
  return { events, pool: transactionalPool }
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise
  })
  return { promise, resolve }
}

function createControllableBindingPool(pool: Queryable) {
  const firstMutationReached = deferred<void>()
  const resumeFirstMutation = deferred<void>()
  const secondBindingRead = deferred<boolean>()
  const secondUnprotectedMutationReached = deferred<void>()
  const resumeSecondUnprotectedMutation = deferred<void>()
  let nextClientId = 0
  let lockHolder: number | undefined
  const lockWaiters: Array<{ clientId: number; resolve: () => void }> = []

  const emptyResult = <T extends QueryResultRow>() => ({
    rows: [],
    rowCount: 0,
    command: '',
    oid: 0,
    fields: [],
  }) as QueryResult<T>

  async function acquireBindingLock(clientId: number) {
    if (lockHolder === clientId) return
    if (lockHolder === undefined) {
      lockHolder = clientId
      return
    }
    await new Promise<void>((resolve) => {
      lockWaiters.push({ clientId, resolve })
    })
  }

  function releaseBindingLock(clientId: number) {
    if (lockHolder !== clientId) return
    const next = lockWaiters.shift()
    if (!next) {
      lockHolder = undefined
      return
    }
    lockHolder = next.clientId
    next.resolve()
  }

  const controllablePool: TransactionCapable = {
    query: <T extends QueryResultRow = QueryResultRow>(text: string, values?: unknown[]) => pool.query<T>(text, values),
    connect: async (): Promise<TransactionClient> => {
      const clientId = ++nextClientId
      let firstMutationPaused = false
      let secondReadClassified = false
      return {
        query: async <T extends QueryResultRow = QueryResultRow>(text: string, values?: unknown[]) => {
          const normalized = text.replace(/\s+/g, ' ').trim().toLowerCase()
          if (normalized === 'begin') return emptyResult<T>()
          if (normalized === 'commit' || normalized === 'rollback') {
            releaseBindingLock(clientId)
            return emptyResult<T>()
          }

          const readsBinding = normalized.startsWith('select') && normalized.includes('from product_customer_bindings')
          const usesRowLock = readsBinding && normalized.endsWith('for update')
          if (clientId === 2 && readsBinding && !secondReadClassified) {
            secondReadClassified = true
            secondBindingRead.resolve(usesRowLock)
          }
          if (usesRowLock) {
            await acquireBindingLock(clientId)
          }

          const mutatesBinding = normalized.startsWith('update product_customer_bindings') ||
            normalized.startsWith('delete from product_customer_bindings')
          if (clientId === 1 && mutatesBinding && !firstMutationPaused) {
            firstMutationPaused = true
            firstMutationReached.resolve()
            await resumeFirstMutation.promise
          }
          if (clientId === 2 && mutatesBinding && lockHolder !== clientId) {
            secondUnprotectedMutationReached.resolve()
            await resumeSecondUnprotectedMutation.promise
          }
          return pool.query<T>(text, values)
        },
        release: () => {
          releaseBindingLock(clientId)
        },
      }
    },
  }

  return {
    pool: controllablePool,
    firstMutationReached: firstMutationReached.promise,
    resumeFirstMutation: () => resumeFirstMutation.resolve(),
    secondBindingRead: secondBindingRead.promise,
    secondUnprotectedMutationReached: secondUnprotectedMutationReached.promise,
    resumeSecondUnprotectedMutation: () => resumeSecondUnprotectedMutation.resolve(),
  }
}

describe('product customer binding transactions', () => {
  it('allows an unclassified primary SKU when it has no substitutes', async () => {
    const pool = await createTestPool(false)
    await pool.query(`insert into products (id, product_code, product_name, product_family, box_conversion_rate)
      values ('SKU-TXN-UNCLASSIFIED', 'SKU-TXN-UNCLASSIFIED', '待分类主产品', '', 100)`)
    await pool.query(`insert into customers (id, customer_code, customer_name)
      values ('CUST-TXN-UNCLASSIFIED', 'CUST-TXN-UNCLASSIFIED', '待分类客户')`)

    await expect(replaceCustomerAcceptedProducts(pool, undefined, 'CUST-TXN-UNCLASSIFIED', {
      acceptedProducts: [{ productId: 'SKU-TXN-UNCLASSIFIED', substituteProductIds: [] }],
    })).resolves.toMatchObject({ customerId: 'CUST-TXN-UNCLASSIFIED' })
    await expect(pool.query(`select product_id from product_customer_bindings
      where customer_id = 'CUST-TXN-UNCLASSIFIED'`)).resolves.toMatchObject({
      rows: [{ product_id: 'SKU-TXN-UNCLASSIFIED' }],
    })
  })

  it('rolls back the binding, substitutions and audit when substitute replacement fails', async () => {
    const pool = await createTestPool(false)
    await createBindingFixture(pool)
    const before = await readBindingState(pool)
    const failure = injectTransactionFailure(
      pool,
      (sql) => sql.startsWith('insert into product_customer_substitutions'),
      'simulated substitute replacement failure',
    )

    await expect(updateProductCustomerBinding(failure.pool, undefined, bindingId, {
      substituteProductIds: ['SKU-TXN-NEW-SUB'],
    })).rejects.toThrow('simulated substitute replacement failure')

    expect(await readBindingState(pool)).toEqual(before)
    expect(failure.events).toContain('client:begin')
    expect(failure.events).toContain('client:rollback')
    expect(failure.events).not.toContain('client:commit')
  })

  it('rolls back the binding, substitutions and audit when delete audit logging fails', async () => {
    const pool = await createTestPool(false)
    await createBindingFixture(pool)
    const before = await readBindingState(pool)
    const failure = injectTransactionFailure(
      pool,
      (sql) => sql.startsWith('insert into operation_logs'),
      'simulated binding audit failure',
    )

    await expect(deleteProductCustomerBinding(failure.pool, undefined, bindingId))
      .rejects.toThrow('simulated binding audit failure')

    expect(await readBindingState(pool)).toEqual(before)
    expect(failure.events).toContain('client:begin')
    expect(failure.events).toContain('client:rollback')
    expect(failure.events).not.toContain('client:commit')
  })

  it('commits successful binding updates and deletion together with their audit records', async () => {
    const pool = await createTestPool(false)
    await createBindingFixture(pool)

    await expect(updateProductCustomerBinding(pool, undefined, bindingId, {
      substituteProductIds: ['SKU-TXN-NEW-SUB'],
    })).resolves.toEqual({
      id: bindingId,
      productId: 'SKU-TXN-PRIMARY',
      customerId: 'CUST-TXN',
      substituteProductIds: ['SKU-TXN-NEW-SUB'],
    })
    expect(await readBindingState(pool)).toEqual({
      bindings: [{ id: bindingId, product_id: 'SKU-TXN-PRIMARY', customer_id: 'CUST-TXN' }],
      substitutions: [{ substitute_product_id: 'SKU-TXN-NEW-SUB', substitution_priority: 1 }],
      logs: [{ action_type: 'update' }],
    })

    await expect(deleteProductCustomerBinding(pool, undefined, bindingId)).resolves.toEqual({
      id: bindingId,
      deleted: true,
    })
    expect(await readBindingState(pool)).toEqual({
      bindings: [],
      substitutions: [],
      logs: [{ action_type: 'update' }, { action_type: 'delete' }],
    })
  })

  it('serializes a binding update with a concurrent delete and leaves no orphan substitutions', async () => {
    const pool = await createTestPool(false)
    await createBindingFixture(pool)
    const controlled = createControllableBindingPool(pool)

    const update = updateProductCustomerBinding(controlled.pool, undefined, bindingId, {
      substituteProductIds: ['SKU-TXN-NEW-SUB'],
    })
    await controlled.firstMutationReached
    const deletion = deleteProductCustomerBinding(controlled.pool, undefined, bindingId)
    const secondReadWasProtected = await controlled.secondBindingRead
    if (!secondReadWasProtected) {
      await controlled.secondUnprotectedMutationReached
      controlled.resumeSecondUnprotectedMutation()
      await deletion
    }
    controlled.resumeFirstMutation()

    await expect(update).resolves.toMatchObject({ id: bindingId })
    await expect(deletion).resolves.toEqual({ id: bindingId, deleted: true })
    expect(secondReadWasProtected).toBe(true)
    expect(await readBindingState(pool)).toEqual({
      bindings: [],
      substitutions: [],
      logs: [{ action_type: 'update' }, { action_type: 'delete' }],
    })
  })

  it('serializes concurrent deletes so only the winning delete is audited', async () => {
    const pool = await createTestPool(false)
    await createBindingFixture(pool)
    const controlled = createControllableBindingPool(pool)

    const firstDelete = deleteProductCustomerBinding(controlled.pool, undefined, bindingId)
    await controlled.firstMutationReached
    const secondDelete = deleteProductCustomerBinding(controlled.pool, undefined, bindingId)
    const secondReadWasProtected = await controlled.secondBindingRead
    if (!secondReadWasProtected) {
      await controlled.secondUnprotectedMutationReached
      controlled.resumeSecondUnprotectedMutation()
      await secondDelete
    }
    controlled.resumeFirstMutation()

    await expect(firstDelete).resolves.toEqual({ id: bindingId, deleted: true })
    await expect(secondDelete).rejects.toThrow('供应关系不存在')
    expect(secondReadWasProtected).toBe(true)
    expect(await readBindingState(pool)).toEqual({
      bindings: [],
      substitutions: [],
      logs: [{ action_type: 'delete' }],
    })
  })

  it('fails closed without an audit when a locked binding update affects no row', async () => {
    const pool = await createTestPool(false)
    await createBindingFixture(pool)
    const before = await readBindingState(pool)
    const zeroRowUpdate = injectTransactionFailure(
      pool,
      () => false,
      'unused',
      (sql) => sql.startsWith('update product_customer_bindings') ? 0 : 1,
    )

    await expect(updateProductCustomerBinding(zeroRowUpdate.pool, undefined, bindingId, {}))
      .rejects.toThrow('供应关系不存在')
    expect(await readBindingState(pool)).toEqual(before)
    expect(zeroRowUpdate.events).toContain('client:rollback')
    expect(zeroRowUpdate.events.some((event) => event.includes('insert into operation_logs'))).toBe(false)
  })

  it('fails closed and rolls back substitutions when a locked binding delete affects no row', async () => {
    const pool = await createTestPool(false)
    await createBindingFixture(pool)
    const before = await readBindingState(pool)
    const zeroRowDelete = injectTransactionFailure(
      pool,
      () => false,
      'unused',
      (sql) => sql === 'delete from product_customer_bindings where id = $1' ? 0 : 1,
    )

    await expect(deleteProductCustomerBinding(zeroRowDelete.pool, undefined, bindingId))
      .rejects.toThrow('供应关系不存在')
    expect(await readBindingState(pool)).toEqual(before)
    expect(zeroRowDelete.events).toContain('client:rollback')
    expect(zeroRowDelete.events.some((event) => event.includes('insert into operation_logs'))).toBe(false)
  })
})
