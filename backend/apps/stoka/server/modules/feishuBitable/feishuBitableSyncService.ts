import { badRequest } from '../../shared/errors.js'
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
import { mapOrderRecords, mapPlanRecords, unwrapFeishuText } from './feishuBitableMapping.js'
import {
  type FeishuBitableRuntime,
  credentialsConfigured,
  ensureSettingsRow,
  recordProbeResult,
  recordSyncResult,
  resolveFeishuBitableClient,
  resolveStoredBitableAppToken,
  runtimeWithStoredCredentials,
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

export async function probeFeishuBitable(pool: Queryable, runtime: FeishuBitableRuntime) {
  const settings = await ensureSettingsRow(pool)
  const resolved = runtimeWithStoredCredentials(runtime, settings)
  if (!credentialsConfigured(resolved)) {
    badRequest('未配置 Stoka 飞书应用凭据。请在系统设置「连接飞书多维表格」填写 App ID 和 App Secret。')
  }
  const appToken = settings.bitable_app_token?.trim() ?? ''
  if (!appToken) badRequest('请先粘贴飞书表格链接')
  const client = resolveFeishuBitableClient(resolved)
  try {
    const resolvedAppToken = await resolveStoredBitableAppToken(pool, resolved, settings)
    const tables = await client.listTables(resolvedAppToken)
    const discovered = []
    for (const table of tables) {
      const fields = await client.listFields(resolvedAppToken, table.tableId)
      const fieldOptionMap = new Map<string, Set<string>>()
      for (const field of fields) {
        fieldOptionMap.set(field.fieldName, new Set(field.options ?? []))
      }
      try {
        const sampleRecords = await client.listRecords(resolvedAppToken, table.tableId)
        for (const record of sampleRecords.slice(0, 100)) {
          for (const [key, val] of Object.entries(record.fields)) {
            const str = unwrapFeishuText(val)
            if (str && str.length < 50 && fieldOptionMap.has(key)) {
              fieldOptionMap.get(key)!.add(str)
            }
          }
        }
      } catch {
        // Sample records are optional
      }

      discovered.push({
        tableId: table.tableId,
        tableName: table.tableName,
        fieldNames: fields.map((field) => field.fieldName),
        fields: fields.map((field) => ({
          fieldId: field.fieldId,
          fieldName: field.fieldName,
          type: field.type,
          options: Array.from(fieldOptionMap.get(field.fieldName) ?? []),
        })),
      })
    }
    await recordProbeResult(pool, {
      status: resolved.mode === 'mock' ? 'pending_verification' : 'connected',
      tables: discovered,
    })
  } catch (error) {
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
  const existing = await pool.query<{ id: string; planning_buffer_pct: string }>(
    `select id, planning_buffer_pct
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
    await updateCustomerPlan(pool, userId, existing.rows[0].id, {
      ...payload,
      planningBufferPct: existing.rows[0].planning_buffer_pct,
    })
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
  const colliding = await pool.query<{ id: string; source: string }>(
    `select id, source
     from actual_pickups
     where customer_id = $1
       and warehouse_id = $2
       and product_id = $3
       and outbound_date = $4
       and status = 'posted'
     for update`,
    [draft.customerId, draft.warehouseId, draft.productId, draft.outboundDate],
  )
  if (colliding.rows[0]) {
    throw new Error(`已存在来源为 ${colliding.rows[0].source} 的同键订单，飞书同步不会覆盖手工或 Excel 记录`)
  }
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
  options: { syncPlans?: boolean; syncOrders?: boolean } = {},
): Promise<FeishuBitableSyncSummary> {
  const settings = await ensureSettingsRow(pool)
  const resolved = runtimeWithStoredCredentials(runtime, settings)
  if (!credentialsConfigured(resolved)) {
    badRequest('未配置 Stoka 飞书应用凭据。请在系统设置「连接飞书多维表格」填写 App ID 和 App Secret。')
  }
  const client = resolveFeishuBitableClient(resolved)
  const appToken = await resolveStoredBitableAppToken(pool, resolved, settings)
  const configured = configuredTables(settings, appToken)
  const scope = user ? await getCustomerScope(pool, user) : { restricted: false, customerIds: [] }
  const userId = user?.id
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
  if (syncPlans && unmappedRequiredPlanFieldLabels(configured.mapping.plans, null).length > 0) {
    badRequest('请先试连接，再在「计划列映射」中用下拉选择飞书列')
  }
  if (syncOrders && unmappedRequiredOrderFieldLabels(configured.mapping.orders, null).length > 0) {
    badRequest('请先试连接，再在「订单列映射」中用下拉选择飞书列')
  }

  try {
    if (syncPlans && configured.planTableId) {
      const records = await client.listRecords(configured.appToken, configured.planTableId)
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

      const existingPlans = await pool.query<{ id: string; feishu_record_id: string }>(
        `select id, feishu_record_id
         from customer_plans
         where source = $1
           and status <> 'deleted'
           and feishu_record_id is not null`,
        [FEISHU_BITABLE_SOURCE],
      )
      for (const row of existingPlans.rows) {
        if (seenPlanIds.has(row.feishu_record_id)) continue
        await deleteCustomerPlan(pool, userId, row.id)
        plansRemoved += 1
      }
    }

    if (syncOrders && configured.orderTableId) {
      const records = await client.listRecords(configured.appToken, configured.orderTableId)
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

      const existingOrders = await pool.query<{ id: string; feishu_record_id: string }>(
        `select id, feishu_record_id
         from actual_pickups
         where source = $1
           and status = 'posted'
           and feishu_record_id is not null`,
        [FEISHU_BITABLE_SOURCE],
      )
      for (const row of existingOrders.rows) {
        if (seenOrderIds.has(row.feishu_record_id)) continue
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
      newValue: { status: 'failed' },
      reason: message,
    })
    throw error
  }
}
