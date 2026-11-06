import { badRequest, HttpError } from '../../shared/errors.js'
import { isTransactionCapablePool } from '../../shared/transactions.js'
import type { Queryable } from '../../shared/types.js'
import { assertProductWeightConfigured } from '../shared/productPackaging.js'
import { assertNoBlockingBinding } from './folioExistingBinding.js'

export function warehouseText(value: unknown, label: string, maxLength = 100): string {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > maxLength) {
    badRequest(`${label}须为 1–${maxLength} 个字符`)
  }
  return (value as string).trim()
}

export function statusValue(value: unknown, fallback = 'active'): string {
  const status = String(value ?? fallback)
  if (!['active', 'inactive'].includes(status)) {
    badRequest('状态只能是 active 或 inactive')
  }
  return status
}

export function rejectRetiredSubstitutionFields(input: unknown): void {
  const record = input && typeof input === 'object' && !Array.isArray(input) ? input as Record<string, unknown> : {}
  if (
    record.isSubstitutable !== undefined ||
    record.is_substitutable !== undefined ||
    record.substitutionPriority !== undefined ||
    record.substitution_priority !== undefined
  ) {
    badRequest('替代 SKU 请使用 substituteProductIds；旧替代字段已退役')
  }
}

export async function withTransaction<T>(pool: Queryable, work: (client: Queryable) => Promise<T>) {
  if (!isTransactionCapablePool(pool)) return work(pool)
  const client = await pool.connect()
  try {
    await client.query('begin')
  } catch (beginError) {
    client.release(beginError instanceof Error ? beginError : new Error('Failed to begin transaction'))
    throw beginError
  }
  let result: T
  try {
    result = await work(client)
  } catch (error) {
    try { await client.query('rollback') } catch (rollbackError) {
      const failed = new AggregateError([error, rollbackError], 'Product transaction rollback failed')
      client.release(failed)
      throw failed
    }
    client.release()
    throw error
  }
  try { await client.query('commit') } catch (commitError) {
    client.release(commitError instanceof Error ? commitError : new Error('Transaction commit outcome unknown'))
    throw new HttpError(500, '提交结果状态不确定，请勿重复提交，请刷新页面确认', { code: 'STOKA_COMMIT_OUTCOME_UNKNOWN', retryable: false })
  }
  client.release()
  return result
}

export async function purgeLegacySoftDeletedOperationalRows(pool: Queryable): Promise<void> {
  await pool.query(
    `delete from customer_plan_splits
     where plan_id in (
       select id from customer_plans where status in ('cancelled', 'deleted')
     )`,
  )
  await pool.query("delete from customer_plans where status in ('cancelled', 'deleted')")
  await pool.query("delete from actual_pickups where status in ('cancelled', 'deleted')")
  await pool.query(
    `delete from allocations
     where source_type = 'shipment'
       and source_id in (
         select id from shipments where status in ('cancelled', 'deleted')
       )`,
  )
  await pool.query("delete from shipments where status in ('cancelled', 'deleted')")
}

export async function assertProductActive(pool: Queryable, productId: string): Promise<void> {
  if ((await pool.query('select 1 from folio_intake_sources where source_table=$1 and source_id=$2 and business_ready=false', ['products', productId])).rowCount) badRequest('该共同资料尚缺业务配置，不能用于新业务')
  const availability = await pool.query<{ availability: string }>('select availability from folio_source_availability where source_table=$1 and source_id=$2', ['products', productId])
  if (availability.rows[0]?.availability === 'archived') badRequest('该产品已在 Folio 归档，不能用于新业务')
  await assertNoBlockingBinding(pool, 'products', productId, '该产品正在登记 Folio 资料，完成前不能用于业务')
  const result = await pool.query<{box_weight_kg: unknown}>("select box_weight_kg from products where id = $1 and status = 'active' for share", [productId])
  if (result.rowCount === 0) {
    const pending = await pool.query("select id from pending_product_specifications where id = $1 and lifecycle = 'pending'", [productId])
    if (pending.rows[0]) badRequest('产品重量换算待配置，暂不能参与库存、计划或订单计算')
    badRequest('产品已停用')
  }
  assertProductWeightConfigured(result.rows[0])
}
