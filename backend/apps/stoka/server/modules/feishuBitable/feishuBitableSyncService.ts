import { HttpError, badRequest } from '../../shared/errors.js'
import { createId } from '../../shared/ids.js'
import type { CurrentUser, Queryable } from '../../shared/types.js'
import { getCustomerScope } from '../auth/permissions.js'
import { createCustomerOrder, deleteCustomerOrder, updateCustomerOrder } from '../actualPickup/actualPickupService.js'
import { createCustomerPlan, deleteCustomerPlan, updateCustomerPlan } from '../customerPlan/customerPlanService.js'
import { logOperation } from '../operationLog/operationLogService.js'
import {
  FEISHU_BITABLE_SOURCE,
  unmappedRequiredOrderFieldLabels,
  unmappedRequiredPlanFieldLabels,
  type FeishuBitableSyncSummary,
  type MappingIssue,
  parseFieldMapping,
} from './feishuBitableContract.js'
import { discoverTable } from './feishuBitableDiscovery.js'
import type { FeishuBitableClient } from './feishuBitableClient.js'
import { mapOrderRecords, mapPlanRecords } from './feishuBitableMapping.js'
import {
  type FeishuBitableRuntime,
  credentialsConfigured,
  ensureSettingsRow,
  getPublicStatus,
  lockSettingsRowForSync,
  pruneExpiredBitableMappings,
  recordProbeResult,
  recordSyncResult,
  resolveFeishuBitableClient,
  resolveStoredBitableAppToken,
  runtimeWithStoredCredentials,
  withLockedBitableSettings,
} from './feishuBitableSettings.js'

type Scope = { restricted: boolean; customerIds: string[] }

function canAccessCustomer(scope: Scope, customerId: string): boolean {
  return !scope.restricted || scope.customerIds.includes(customerId)
}

function configuredTables(settings: Awaited<ReturnType<typeof ensureSettingsRow>>, appToken: string) {
  if (!appToken) badRequest('请先粘贴飞书表格链接')
  const planTableId = settings.plan_table_id?.trim() || null
  const orderTableId = settings.order_table_id?.trim() || null
  if (!planTableId && !orderTableId) badRequest('请先选择计划表或订单表')
  return {
    appToken,
    planTableId,
    orderTableId,
    mapping: parseFieldMapping(settings.field_mapping_json),
  }
}

export async function probeFeishuBitable(pool: Queryable, runtime: FeishuBitableRuntime, userId?: string) {
  try {
    await withLockedBitableSettings(pool, async (clientPool, settings) => {
      const resolved = runtimeWithStoredCredentials(runtime, settings)
      if (!credentialsConfigured(resolved)) {
        badRequest('未配置 Stoka 飞书应用凭据。请在系统设置「连接飞书多维表格」填写 App ID 和 App Secret。')
      }
      const appToken = settings.bitable_app_token?.trim() ?? ''
      if (!appToken) badRequest('请先粘贴飞书表格链接')
      const client = resolveFeishuBitableClient(resolved)
      const resolvedAppToken = await resolveStoredBitableAppToken(clientPool, resolved, settings)
      const tables = await client.listTables(resolvedAppToken)
      const discovered = []
      const mapping = parseFieldMapping(settings.field_mapping_json)
      let plansRead = false
      let ordersRead = false
      for (const table of tables) {
        const fields = await client.listFields(resolvedAppToken, table.tableId)
        const records = await client.listRecords(resolvedAppToken, table.tableId)
        const valueFieldNames = [
          ...(table.tableId === settings.plan_table_id ? [mapping.plans.customer, mapping.plans.product, mapping.plans.warehouse] : []),
          ...(table.tableId === settings.order_table_id ? [mapping.orders.customer, mapping.orders.product, mapping.orders.warehouse] : []),
        ]
        discovered.push(discoverTable(table, fields, records, valueFieldNames))
        if (table.tableId === settings.plan_table_id) plansRead = true
        if (table.tableId === settings.order_table_id) ordersRead = true
      }
      await pruneExpiredBitableMappings(clientPool, userId, settings, discovered, { plans: plansRead, orders: ordersRead })
      await recordProbeResult(clientPool, {
        status: resolved.mode === 'mock' ? 'pending_verification' : 'connected',
        tables: discovered,
      })
    })
  } catch (error) {
    if (error instanceof HttpError && error.details?.code === 'STOKA_COMMIT_OUTCOME_UNKNOWN') {
      throw error
    }
    const message = error instanceof Error ? error.message : '飞书多维表格探测失败'
    await recordProbeResult(pool, { status: 'failed', error: message })
    throw error
  }
}

async function upsertPlan(
  pool: Queryable,
  userId: string | undefined,
  draft: Awaited<ReturnType<typeof mapPlanRecords>>['drafts'][number],
): Promise<'created' | 'updated'> {
  const existing = await pool.query<{ id: string }>(
    `select id
     from customer_plans
     where feishu_record_id = $1
       and status <> 'deleted'
     for update`,
    [draft.recordId],
  )
  if (existing.rows.length > 1) {
    throw new Error(`飞书计划记录 ${draft.recordId} 对应多条本地计划，已停止同步以免覆盖错误行`)
  }
  const payload = {
    customerId: draft.customerId,
    productId: draft.productId,
    planStartDate: draft.planStartDate,
    planEndDate: draft.planEndDate,
    totalQtyTon: draft.totalQtyTon,
    totalBoxQty: draft.totalBoxQty,
    expectedPackageUnit: draft.packageUnit,
    expectedPackageWeightKg: draft.packageWeightKg,
    splits: draft.splits,
    source: FEISHU_BITABLE_SOURCE,
    feishuRecordId: draft.recordId,
  }
  if (existing.rows[0]) {
    await updateCustomerPlan(pool, userId, existing.rows[0].id, payload)
    return 'updated'
  }
  await createCustomerPlan(pool, userId, payload)
  return 'created'
}

async function upsertOrder(
  pool: Queryable,
  userId: string | undefined,
  draft: Awaited<ReturnType<typeof mapOrderRecords>>['drafts'][number],
): Promise<'created' | 'updated'> {
  const existingByFeishu = await pool.query<{ id: string }>(
    `select id
     from actual_pickups
     where feishu_record_id = $1
       and status <> 'deleted'
     for update`,
    [draft.recordId],
  )
  if (existingByFeishu.rows.length > 1) {
    throw new Error(`飞书订单记录 ${draft.recordId} 对应多条本地订单，已停止同步以免覆盖错误行`)
  }
  if (existingByFeishu.rows[0]) {
    await updateCustomerOrder(pool, userId, existingByFeishu.rows[0].id, {
      customerId: draft.customerId,
      warehouseId: draft.warehouseId,
      productId: draft.productId,
      outboundDate: draft.outboundDate,
      qtyTon: draft.qtyTon,
      boxQty: draft.boxQty,
      expectedPackageUnit: draft.packageUnit,
      expectedPackageWeightKg: draft.packageWeightKg,
      remark: draft.remark,
      source: FEISHU_BITABLE_SOURCE,
      feishuRecordId: draft.recordId,
    })
    return 'updated'
  }
  // Customer/warehouse/product/date are aggregation dimensions, not identity.
  // A distinct source record is a separate order, including alongside manual or
  // Excel orders; only the record-ID branch above may update an existing row.
  await createCustomerOrder(pool, userId, {
    customerId: draft.customerId,
    warehouseId: draft.warehouseId,
    productId: draft.productId,
    outboundDate: draft.outboundDate,
    qtyTon: draft.qtyTon,
    boxQty: draft.boxQty,
    expectedPackageUnit: draft.packageUnit,
    expectedPackageWeightKg: draft.packageWeightKg,
    remark: draft.remark,
    source: FEISHU_BITABLE_SOURCE,
    feishuRecordId: draft.recordId,
  })
  return 'created'
}

export async function syncFeishuBitable(
  pool: Queryable,
  runtime: FeishuBitableRuntime,
  user: CurrentUser | undefined,
  options: {
    syncPlans?: boolean
    syncOrders?: boolean
    scope?: 'operator' | 'system'
    trigger?: 'manual' | 'login'
  } = {},
): Promise<FeishuBitableSyncSummary> {
  // Serializes every full connector run, regardless of whether it was started
  // manually or while a user entered Stoka.  The lock lasts until the caller's
  // automatic-calculation transaction commits or rolls back.
  const settings = await lockSettingsRowForSync(pool)
  const resolved = runtimeWithStoredCredentials(runtime, settings)
  if (!credentialsConfigured(resolved)) {
    badRequest('未配置 Stoka 飞书应用凭据。请在系统设置「连接飞书多维表格」填写 App ID 和 App Secret。')
  }
  const client = resolveFeishuBitableClient(resolved)
  const appToken = await resolveStoredBitableAppToken(pool, resolved, settings)
  const configured = configuredTables(settings, appToken)
  const scope = options.scope === 'system' || !user
    ? { restricted: false, customerIds: [] }
    : await getCustomerScope(pool, user)
  const userId = user?.id
  const trigger = options.trigger ?? 'manual'
  const issues: MappingIssue[] = []
  let plansRead = 0
  let ordersRead = 0
  let plansUpserted = 0
  let ordersUpserted = 0
  let plansRemoved = 0
  let ordersRemoved = 0
  const seenPlanIds = new Set<string>()
  const seenOrderIds = new Set<string>()
  const syncPlans = options.syncPlans !== false && Boolean(configured.planTableId)
  const syncOrders = options.syncOrders !== false && Boolean(configured.orderTableId)
  try {
    // Read the current schema and records once, before any business writes.
    // Only inspect authorized/requested tables so plan and order sync stay independent.
    const discovered = (await getPublicStatus(pool, runtime)).discoveredTables
    const recordsByTable = new Map<string, Awaited<ReturnType<FeishuBitableClient['listRecords']>>>()
    const blockedTables = new Set<'plans' | 'orders'>()
    const configuredKindsByTableId = new Map<string, Array<'plans' | 'orders'>>()
    for (const table of ['plans', 'orders'] as const) {
      const tableId = table === 'plans' ? configured.planTableId : configured.orderTableId
      if (!tableId) continue
      configuredKindsByTableId.set(tableId, [...(configuredKindsByTableId.get(tableId) ?? []), table])
    }
    for (const [tableId, configuredKinds] of configuredKindsByTableId) {
      const syncedKinds = configuredKinds.filter(table => table === 'plans' ? syncPlans : syncOrders)
      if (syncedKinds.length === 0) continue
      const fields = await client.listFields(configured.appToken, tableId)
      const records = await client.listRecords(configured.appToken, tableId)
      recordsByTable.set(tableId, records)
      for (const table of syncedKinds) {
        if (table === 'plans') plansRead = records.length
        else ordersRead = records.length
      }
      const index = discovered.findIndex(item => item.tableId === tableId)
      const refreshed = discoverTable(
        { tableId, tableName: discovered[index]?.tableName ?? tableId },
        fields,
        records,
        configuredKinds.flatMap(table => [
          configured.mapping[table].customer,
          configured.mapping[table].product,
          configured.mapping[table].warehouse,
        ]),
      )
      if (index < 0) discovered.push(refreshed)
      else discovered[index] = refreshed
      for (const table of syncedKinds) {
        const missing = table === 'plans'
          ? unmappedRequiredPlanFieldLabels(configured.mapping.plans, refreshed.fieldNames)
          : unmappedRequiredOrderFieldLabels(configured.mapping.orders, refreshed.fieldNames)
        if (missing.length) {
          blockedTables.add(table)
          issues.push({ table, message: `已刷新飞书字段与选项，请在${table === 'plans' ? '计划' : '订单'}列映射中重新选择：${missing.join('、')}` })
        }
      }
    }
    await recordProbeResult(pool, {
      status: resolved.mode === 'mock' ? 'pending_verification' : 'connected',
      tables: discovered,
    })
    const pruned = await pruneExpiredBitableMappings(pool, userId, settings, discovered, {
      plans: Boolean(syncPlans && configured.planTableId),
      orders: Boolean(syncOrders && configured.orderTableId),
    })
    configured.mapping = pruned.mapping
    if (syncPlans && configured.planTableId && !blockedTables.has('plans')) {
      const records = recordsByTable.get(configured.planTableId)!
      plansRead = records.length
      for (const record of records) seenPlanIds.add(record.recordId)
      const mapped = await mapPlanRecords(pool, records, configured.mapping.plans)
      issues.push(...mapped.issues)
      for (const draft of mapped.drafts) {
        if (!canAccessCustomer(scope, draft.customerId)) {
          issues.push({ table: 'plans', recordId: draft.recordId, message: '当前账号无权同步该客户的计划' })
          continue
        }
        try {
          await upsertPlan(pool, userId, draft)
          plansUpserted += 1
        } catch (error) {
          const message = error instanceof Error ? error.message : '计划同步失败'
          issues.push({ table: 'plans', recordId: draft.recordId, message })
        }
      }

      const existingPlans = await pool.query<{ id: string; feishu_record_id: string; customer_id: string }>(
        `select id, feishu_record_id, customer_id
         from customer_plans
         where source = $1
           and status <> 'deleted'
           and feishu_record_id is not null`,
        [FEISHU_BITABLE_SOURCE],
      )
      for (const row of existingPlans.rows) {
        if (seenPlanIds.has(row.feishu_record_id) || !canAccessCustomer(scope, row.customer_id)) continue
        await deleteCustomerPlan(pool, userId, row.id)
        plansRemoved += 1
      }
    }

    if (syncOrders && configured.orderTableId && !blockedTables.has('orders')) {
      const records = recordsByTable.get(configured.orderTableId)!
      ordersRead = records.length
      for (const record of records) seenOrderIds.add(record.recordId)
      const mapped = await mapOrderRecords(pool, records, configured.mapping.orders)
      issues.push(...mapped.issues)
      for (const draft of mapped.drafts) {
        if (!canAccessCustomer(scope, draft.customerId)) {
          issues.push({ table: 'orders', recordId: draft.recordId, message: '当前账号无权同步该客户的订单' })
          continue
        }
        try {
          await upsertOrder(pool, userId, draft)
          ordersUpserted += 1
        } catch (error) {
          const message = error instanceof Error ? error.message : '订单同步失败'
          issues.push({ table: 'orders', recordId: draft.recordId, message })
        }
      }

      const existingOrders = await pool.query<{ id: string; feishu_record_id: string; customer_id: string }>(
        `select id, feishu_record_id, customer_id
         from actual_pickups
         where source = $1
           and status = 'posted'
           and feishu_record_id is not null`,
        [FEISHU_BITABLE_SOURCE],
      )
      for (const row of existingOrders.rows) {
        if (seenOrderIds.has(row.feishu_record_id) || !canAccessCustomer(scope, row.customer_id)) continue
        await deleteCustomerOrder(pool, userId, row.id)
        ordersRemoved += 1
      }
    }

    const summary: FeishuBitableSyncSummary = {
      plansRead,
      plansUpserted,
      plansRemoved,
      ordersRead,
      ordersUpserted,
      ordersRemoved,
      mappingIssues: issues,
    }
    const status = issues.length === 0 ? 'success' : (plansUpserted + ordersUpserted > 0 ? 'partial' : 'failed')
    await recordSyncResult(pool, {
      status,
      error: issues.length ? `${issues.length} 条记录未能写入` : null,
      summary,
      userId,
    })
    await logOperation(pool, {
      userId,
      actionType: 'feishu_bitable_sync',
      objectType: 'feishu_bitable',
      objectId: createId('FEISHU-SYNC'),
      newValue: {
        status,
        plansRead,
        plansUpserted,
        plansRemoved,
        ordersRead,
        ordersUpserted,
        ordersRemoved,
        issueCount: issues.length,
        trigger,
      },
    })
    return summary
  } catch (error) {
    const message = error instanceof Error ? error.message : '飞书同步失败'
    await recordSyncResult(pool, { status: 'failed', error: message, userId })
    await logOperation(pool, {
      userId,
      actionType: 'feishu_bitable_sync',
      objectType: 'feishu_bitable',
      objectId: createId('FEISHU-SYNC'),
      newValue: { status: 'failed', trigger },
      reason: message,
    })
    throw error
  }
}
