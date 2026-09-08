import { randomUUID } from 'node:crypto'
import type { CurrentUser, Queryable } from '../../shared/types.js'
import { badRequest, HttpError, notFound } from '../../shared/errors.js'
import { assertCanAccessCustomer, getCustomerScope, getEffectivePermissionKeys } from '../auth/permissions.js'
import { loadCurrentFeishuSourceKeys } from '../feishuBitable/feishuBitableSettings.js'
import { logOperation } from '../operationLog/operationLogService.js'
import { assertPlanRevisionCanAdvance } from './customerPlanService.js'
import type { PlanAmplificationChange } from './planAmplificationService.js'

type PublicationRow = {
  version: number; revision: string; published_by: string; publisher_name: string
  published_at: unknown; source_key: string; settings_json: Record<string, string>
}
export async function getPlanPublication(pool: Queryable, user: CurrentUser) {
  const result = await pool.query<PublicationRow>('select * from plan_amplification_publications where id = 1')
  const row = result.rows[0]
  if (!row || Number(row.version) === 0) return { version: 0, publication: null }
  const currentSource = (await loadCurrentFeishuSourceKeys(pool)).plans
  if (row.source_key !== currentSource) return { version: Number(row.version), publication: null }
  const receipt = await pool.query<{ seen_revision: string }>('select seen_revision from plan_amplification_receipts where user_id = $1', [user.id])
  const permissions = await getEffectivePermissionKeys(pool, user)
  const canReadPlans = permissions.includes('entry.demands.read') || permissions.includes('workbench.full_matrix.read')
  let items: Array<{ planId: string; customerName: string; productName: string; start: unknown; end: unknown; amplificationPct: string }> = []
  if (canReadPlans) {
    const scope = await getCustomerScope(pool, user)
    if (!scope.restricted || scope.customerIds.length) {
      const { plans: source } = await loadCurrentFeishuSourceKeys(pool)
      const params: unknown[] = [source]
      const scopeClause = scope.restricted ? `and p.customer_id in (${scope.customerIds.map((id) => { params.push(id); return `$${params.length}` }).join(',')})` : ''
      const plans = await pool.query<{ id: string; customer_name: string; product_name: string; plan_start_date: unknown; plan_end_date: unknown }>(
        `select p.id, c.customer_name, product.product_name, p.plan_start_date, p.plan_end_date
         from customer_plans p join customers c on c.id = p.customer_id join products product on product.id = p.product_id
         where p.status = 'active' and p.source = $1 and p.feishu_record_id is not null ${scopeClause}
         order by c.customer_name, p.plan_start_date, p.id`, params)
      items = (row.source_key === source ? plans.rows : []).filter((plan) => Object.hasOwn(row.settings_json, plan.id)).map((plan) => ({
        planId: plan.id, customerName: plan.customer_name, productName: plan.product_name,
        start: plan.plan_start_date, end: plan.plan_end_date, amplificationPct: row.settings_json[plan.id],
      }))
    }
  }
  return { version: Number(row.version), publication: {
    revision: row.revision, publisherName: row.publisher_name, publishedAt: row.published_at,
    unread: row.published_by !== user.id && receipt.rows[0]?.seen_revision !== row.revision,
    items,
  } }
}

export function parsePublicationVersion(value: unknown) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0 || value >= 2_147_483_647) badRequest('全员设置版本不正确，请重新读取')
  return value
}

// Caller owns transaction + calculation + COMMIT. Raw Feishu quantities never change.
export async function publishPlanAmplifications(client: Queryable, user: CurrentUser, changes: PlanAmplificationChange[], expectedVersion: number) {
  await client.query(`insert into plan_amplification_publications
    (id, version, revision, published_by, publisher_name, settings_json)
    values (1, 0, $1, $2, $3, '{}'::jsonb) on conflict (id) do nothing`, [randomUUID(), user.id, user.displayName])
  const publication = (await client.query<PublicationRow>('select * from plan_amplification_publications where id = 1 for update')).rows[0]
  if (Number(publication.version) !== expectedVersion) {
    throw new HttpError(409, '全员计划放大已被更新，请重新读取后再推送。', { code: 'STOKA_PLAN_PUBLICATION_CONFLICT' })
  }
  const { plans: source } = await loadCurrentFeishuSourceKeys(client)
  const locked = []
  for (const change of changes) {
    const row = (await client.query<{ customer_id: string; amplification_revision: number }>(
      `select customer_id, amplification_revision from customer_plans
       where id = $1 and status = 'active' and source = $2 and feishu_record_id is not null for update`, [change.planId, source])).rows[0]
    if (!row) notFound('计划已失效或已从飞书删除，请重新读取')
    await assertCanAccessCustomer(client, user, row.customer_id)
    if (Number(row.amplification_revision) !== change.expectedRevision) {
      throw new HttpError(409, '计划已被其他人或飞书同步更新，请重新读取后再推送。', { code: 'STOKA_PLAN_AMPLIFICATION_CONFLICT' })
    }
    locked.push({ change, row })
  }
  const settings: Record<string, string> = publication.source_key === source ? { ...publication.settings_json } : {}
  const changed = locked.filter(({ change }) => Number(settings[change.planId] ?? 100) !== Number(change.amplificationPct))
  if (!changed.length) return { updatedCount: 0 }
  for (const { change, row } of changed) {
    assertPlanRevisionCanAdvance(Number(row.amplification_revision))
    const oldPct = settings[change.planId] ?? '100.00'
    settings[change.planId] = change.amplificationPct
    await client.query(`update customer_plans set amplification_pct = $2, amplification_revision = amplification_revision + 1,
      updated_at = now() where id = $1`, [change.planId, change.amplificationPct])
    await logOperation(client, { userId: user.id, actionType: 'update', objectType: 'customer_plan', objectId: change.planId,
      oldValue: { amplificationPct: oldPct }, newValue: { amplificationPct: change.amplificationPct }, reason: '推送计划放大给所有人' })
  }
  const revision = randomUUID()
  await client.query(`update plan_amplification_publications set version = version + 1, revision = $1,
    published_by = $2, publisher_name = $3, published_at = now(), settings_json = $4::jsonb, source_key = $5 where id = 1`,
  [revision, user.id, user.displayName, JSON.stringify(settings), source])
  await logOperation(client, { userId: user.id, actionType: 'publish', objectType: 'plan_amplification_publication', objectId: revision,
    newValue: { version: expectedVersion + 1, updatedCount: changed.length } })
  return { updatedCount: changed.length }
}

export async function acknowledgePlanPublication(pool: Queryable, user: CurrentUser, revision: unknown) {
  if (typeof revision !== 'string' || !/^[0-9a-f-]{36}$/i.test(revision)) badRequest('计划放大通知版本不正确')
  const row = (await pool.query<{ revision: string }>('select revision from plan_amplification_publications where id = 1 for update')).rows[0]
  if (row?.revision !== revision) throw new HttpError(409, '又有新的全员计划放大设置，请重新查看。', { code: 'STOKA_PLAN_PUBLICATION_CONFLICT' })
  await pool.query(`insert into plan_amplification_receipts (user_id, seen_revision) values ($1, $2)
    on conflict (user_id) do update set seen_revision = excluded.seen_revision, seen_at = now()`, [user.id, revision])
  return { acknowledged: true }
}
