import { loadFolioNumbers } from './feishuBitableFolio.js'
import { HttpError, badRequest } from '../../shared/errors.js'
import { createId } from '../../shared/ids.js'
import type { CurrentUser, Queryable } from '../../shared/types.js'
import { getCustomerScope } from '../auth/permissions.js'
import { createCustomerOrder, deleteCustomerOrder, updateCustomerOrder } from '../actualPickup/actualPickupService.js'
import { createCustomerPlan, deleteCustomerPlan, updateArchivedPlanWeight, updateCustomerPlan } from '../customerPlan/customerPlanService.js'
import { logOperation } from '../operationLog/operationLogService.js'
import {
  refreshFuturePlanAnalysisBaselineCandidates,
  sealEligiblePlanAnalysisBaselines,
} from '../planAnalysis/planAnalysisBaselineService.js'
import {
  FEISHU_BITABLE_SETTING_ID,
  FEISHU_BITABLE_SOURCE,
  FEISHU_BITABLE_SOURCE_PATTERN,
  feishuBitableSourceKey,
  unmappedRequiredOrderFieldLabels,
  unmappedRequiredPlanFieldLabels,
  type FeishuBitableSyncSummary,
  type MappingIssue,
  type PlanWritebackFailure,
  parseFieldMapping,
} from './feishuBitableContract.js'
import { discoverTable } from './feishuBitableDiscovery.js'
import type { FeishuBitableClient } from './feishuBitableClient.js'
import { assertArchivedPlanUnchanged, feishuNumber, mapOrderRecords, mapPlanRecords, resolveOrderLinks, resolvePlanWeightFields, samePlanSourceValues } from './feishuBitableMapping.js'
import {
  type FeishuBitableRuntime,
  credentialsConfigured,
  ensureSettingsRow,
  getPublicStatus,
  lockSettingsRowForSync,
  pruneExpiredBitableMappings,
  planSourceForTable,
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
        badRequest('未配置 Stoka 飞书应用凭据。请在系统设置「计划与订单飞书连接」填写 App ID 和 App Secret。')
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
  sourceKey: string,
  draft: Awaited<ReturnType<typeof mapPlanRecords>>['drafts'][number],
): Promise<'created' | 'updated'> {
  if (draft.weightUpdate?.archived) {
    const id = await assertArchivedPlanUnchanged(pool, sourceKey, draft, true)
    await updateArchivedPlanWeight(pool, userId, id, draft.packageWeightKg, draft.totalQtyTon!)
    return 'updated'
  }
  const existing = await pool.query<{ id: string }>(
    `select id
     from customer_plans
     where feishu_record_id = $1
       and (source = $2 or ($4 = false and source like $3))
       and status <> 'deleted'
     for update`,
    [draft.recordId, draft.weightUpdate ? sourceKey : FEISHU_BITABLE_SOURCE, FEISHU_BITABLE_SOURCE_PATTERN, Boolean(draft.weightUpdate)],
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
    source: sourceKey,
    feishuRecordId: draft.recordId,
  }
  if (existing.rows[0]) {
    await updateCustomerPlan(pool, userId, existing.rows[0].id, payload, draft.weightUpdate ? draft.packageWeightKg : undefined)
    return 'updated'
  }
  await createCustomerPlan(pool, userId, payload, draft.weightUpdate ? draft.packageWeightKg : undefined)
  return 'created'
}

async function upsertOrder(
  pool: Queryable,
  userId: string | undefined,
  sourceKey: string,
  draft: Awaited<ReturnType<typeof mapOrderRecords>>['drafts'][number],
): Promise<'created' | 'updated'> {
  const existingByFeishu = await pool.query<{ id: string }>(
    `select id
     from actual_pickups
     where feishu_record_id = $1
       and (source = $2 or source like $3)
       and status <> 'deleted'
     for update`,
    [draft.recordId, FEISHU_BITABLE_SOURCE, FEISHU_BITABLE_SOURCE_PATTERN],
  )
  if (existingByFeishu.rows.length > 1) {
    throw new Error(`飞书订单记录 ${draft.recordId} 对应多条本地订单，已停止同步以免覆盖错误行`)
  }
  if (existingByFeishu.rows[0]) {
    await updateCustomerOrder(pool, userId, existingByFeishu.rows[0].id, {
      customerId: draft.customerId,
      warehouseId: draft.warehouseId,
      productId: draft.productId,
      arrivalDate: draft.arrivalDate,
      qtyTon: draft.qtyTon,
      boxQty: draft.boxQty,
      expectedPackageUnit: draft.packageUnit,
      expectedPackageWeightKg: draft.packageWeightKg,
      remark: draft.remark,
      source: sourceKey,
      feishuRecordId: draft.recordId,
    })
    return 'updated'
  }
  // Customer/warehouse/product/date are aggregation dimensions, not identity.
  // A distinct record in the currently configured source is a separate order;
  // only the record-ID branch above may update a previously synchronized row.
  await createCustomerOrder(pool, userId, {
    customerId: draft.customerId,
    warehouseId: draft.warehouseId,
    productId: draft.productId,
    arrivalDate: draft.arrivalDate,
    qtyTon: draft.qtyTon,
    boxQty: draft.boxQty,
    expectedPackageUnit: draft.packageUnit,
    expectedPackageWeightKg: draft.packageWeightKg,
    remark: draft.remark,
    source: sourceKey,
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
    trigger?: 'manual' | 'scheduled'
  } = {},
): Promise<FeishuBitableSyncSummary> {
  // Serializes every full connector run, regardless of whether it was started
  // manually or while a user entered Stoka.  The lock lasts until the caller's
  // automatic-calculation transaction commits or rolls back.
  const settings = await lockSettingsRowForSync(pool)
  const resolved = runtimeWithStoredCredentials(runtime, settings)
  if (!credentialsConfigured(resolved)) {
    badRequest('未配置 Stoka 飞书应用凭据。请在系统设置「计划与订单飞书连接」填写 App ID 和 App Secret。')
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
    let weightFields: Awaited<ReturnType<typeof resolvePlanWeightFields>>
    let writebackFailure: PlanWritebackFailure | undefined
    if (syncPlans && configured.planTableId && !blockedTables.has('plans')) {
      try {
        weightFields = await resolvePlanWeightFields(client, appToken, configured.planTableId, configured.mapping.plans,
          discovered.find(table => table.tableId === configured.planTableId)?.fields)
        if (weightFields && (!client.getRecord || !client.updateRecordWeight)) badRequest('当前飞书连接不支持计划净重写回')
        if (!weightFields && settings.plan_source_state_json) badRequest('请恢复计划净重映射后再同步')
      } catch (error) {
        blockedTables.add('plans')
        issues.push({ table: 'plans', message: error instanceof Error ? error.message : '计划净重配置无效' })
      }
    }
    const planSource = weightFields && configured.planTableId ? planSourceForTable(settings, appToken, configured.planTableId) : null
    if (planSource && configured.planTableId) {
      const rows = await pool.query<{ source: string; feishu_record_id: string }>(
        `select source, feishu_record_id from customer_plans where source like $1 and status <> 'deleted'`,
        [`${FEISHU_BITABLE_SOURCE}%`],
      )
      const knownSources = new Set(Object.values(planSource.state.tables))
      const incomingIds = new Set(recordsByTable.get(configured.planTableId)?.map(record => record.recordId))
      const unresolved = rows.rows.find(row => !knownSources.has(row.source) && incomingIds.has(row.feishu_record_id))
      if (unresolved) issues.push({ table: 'plans', recordId: unresolved.feishu_record_id, message: '已有计划的来源无法确认，请核对原表和映射后再同步' })
    }
    const planSourceKey = planSource?.key ?? feishuBitableSourceKey(configured.appToken, configured.planTableId, configured.mapping.plans)
    const orderSourceKey = feishuBitableSourceKey(configured.appToken, configured.orderTableId, configured.mapping.orders)
    const folio = await loadFolioNumbers(resolved.readFolioCatalog,
      ...(['plans', 'orders'] as const)
        .filter(table => (table === 'plans' ? syncPlans : syncOrders) && !blockedTables.has(table))
        .map(table => configured.mapping[table]))
    let planDrafts: Awaited<ReturnType<typeof mapPlanRecords>>['drafts'] = []
    let orderDrafts: Awaited<ReturnType<typeof mapOrderRecords>>['drafts'] = []

    // Validate and authorize the complete source batch before the first business
    // write. Any invalid source record keeps the previous synchronized snapshot
    // intact instead of committing a misleading partial refresh.
    if (syncPlans && configured.planTableId && !blockedTables.has('plans')) {
      const records = recordsByTable.get(configured.planTableId)!
      plansRead = records.length
      for (const record of records) {
        if (seenPlanIds.has(record.recordId)) issues.push({ table: 'plans', recordId: record.recordId, message: '飞书计划记录 ID 重复' })
        seenPlanIds.add(record.recordId)
      }
      const mapped = await mapPlanRecords(pool, records, configured.mapping.plans, weightFields && planSource
        ? { fields: weightFields, source: planSource.key, getProduct: id => client.getRecord!(appToken, weightFields!.productTable, id) }
        : undefined, folio)
      planDrafts = mapped.drafts
      issues.push(...mapped.issues)
      for (const draft of planDrafts) {
        if (!canAccessCustomer(scope, draft.customerId)) {
          issues.push({ table: 'plans', recordId: draft.recordId, message: '当前账号无权同步该客户的计划' })
        }
      }
    }

    if (syncOrders && configured.orderTableId && !blockedTables.has('orders')) {
      const records = recordsByTable.get(configured.orderTableId)!
      ordersRead = records.length
      for (const record of records) {
        // Pending quantities still own their source IDs so existing orders retain their last synced values.
        if (seenOrderIds.has(record.recordId)) issues.push({ table: 'orders', recordId: record.recordId, message: '飞书订单记录 ID 重复' })
        seenOrderIds.add(record.recordId)
      }
      const readLink = await resolveOrderLinks(client, appToken, configured.orderTableId, configured.mapping.orders,
        discovered.find(table => table.tableId === configured.orderTableId)?.fields)
      const mapped = await mapOrderRecords(pool, records, configured.mapping.orders, folio, readLink)
      orderDrafts = mapped.drafts
      issues.push(...mapped.issues)
      for (const draft of orderDrafts) {
        if (!canAccessCustomer(scope, draft.customerId)) {
          issues.push({ table: 'orders', recordId: draft.recordId, message: '当前账号无权同步该客户的订单' })
        }
      }
    }

    if (issues.length === 0 && weightFields && configured.planTableId) {
      const originals = new Map(recordsByTable.get(configured.planTableId)!.map(record => [record.recordId, record]))
      const confirmedRecordIds: string[] = []
      for (const draft of planDrafts) {
        const weight = Number(draft.packageWeightKg)
        let stage: PlanWritebackFailure['stage'] = 'readback'
        try {
          const original = originals.get(draft.recordId)!
          const current = await client.getRecord!(appToken, configured.planTableId, draft.recordId)
          if (!samePlanSourceValues(original, current, configured.mapping.plans, weightFields.link)) throw new Error('飞书计划在同步期间已修改')
          if (feishuNumber(current.fields[weightFields.weight]) !== weight) {
            stage = 'write'
            await client.updateRecordWeight!(appToken, configured.planTableId, draft.recordId, weightFields.weight, weight)
            stage = 'readback'
            const saved = await client.getRecord!(appToken, configured.planTableId, draft.recordId)
            if (feishuNumber(saved.fields[weightFields.weight]) !== weight
              || !samePlanSourceValues(original, saved, configured.mapping.plans, weightFields.link)) throw new Error('飞书计划净重或业务字段读回不一致')
            confirmedRecordIds.push(draft.recordId)
          }
        } catch (error) {
          writebackFailure = { stage, message: error instanceof Error ? error.message : '飞书计划净重同步失败',
            recordId: draft.recordId, confirmedRecordIds }
          break
        }
      }
    }

    if (issues.length === 0 && !writebackFailure) {
      await sealEligiblePlanAnalysisBaselines(pool, userId)
      if (syncPlans && configured.planTableId) {
        if (!planSourceKey) badRequest('当前飞书计划来源配置不完整')
        for (const draft of planDrafts) {
          await upsertPlan(pool, userId, planSourceKey, draft)
          plansUpserted += 1
        }
        const existingPlans = await pool.query<{
          id: string; feishu_record_id: string; customer_id: string; source: string
        }>(
          `select id, feishu_record_id, customer_id, source
           from customer_plans
           where (source = $1 or source like $2)
             and status <> 'deleted'
             and feishu_record_id is not null`,
          [FEISHU_BITABLE_SOURCE, FEISHU_BITABLE_SOURCE_PATTERN],
        )
        for (const row of existingPlans.rows) {
          if (!canAccessCustomer(scope, row.customer_id) || (planSource && row.source !== planSourceKey)) continue
          if (row.source === planSourceKey && seenPlanIds.has(row.feishu_record_id)) continue
          await deleteCustomerPlan(pool, userId, row.id)
          plansRemoved += 1
        }
        if (planSource) await pool.query(
          'update feishu_bitable_settings set plan_source_state_json = $1::jsonb where id = $2',
          [JSON.stringify(planSource.state), FEISHU_BITABLE_SETTING_ID],
        )
        await refreshFuturePlanAnalysisBaselineCandidates(pool, planSourceKey)
      }

      if (syncOrders && configured.orderTableId) {
        if (!orderSourceKey) badRequest('当前飞书订单来源配置不完整')
        for (const draft of orderDrafts) {
          await upsertOrder(pool, userId, orderSourceKey, draft)
          ordersUpserted += 1
        }
        const existingOrders = await pool.query<{
          id: string; feishu_record_id: string; customer_id: string; source: string
        }>(
          `select id, feishu_record_id, customer_id, source
           from actual_pickups
           where (source = $1 or source like $2)
             and status = 'posted'
             and feishu_record_id is not null`,
          [FEISHU_BITABLE_SOURCE, FEISHU_BITABLE_SOURCE_PATTERN],
        )
        for (const row of existingOrders.rows) {
          if (!canAccessCustomer(scope, row.customer_id)) continue
          if (row.source === orderSourceKey && seenOrderIds.has(row.feishu_record_id)) continue
          await deleteCustomerOrder(pool, userId, row.id)
          ordersRemoved += 1
        }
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
      ...(writebackFailure ? { writebackFailure } : {}),
    }
    const status = issues.length === 0 && !writebackFailure ? 'success' : 'failed'
    await recordSyncResult(pool, {
      status,
      error: writebackFailure?.message ?? (issues.length ? `${issues.length} 条记录未能写入` : null),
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
        ...(writebackFailure ? { writebackFailure } : {}),
        trigger,
      },
    })
  return summary
}
