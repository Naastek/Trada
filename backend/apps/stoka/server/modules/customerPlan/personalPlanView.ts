import { AsyncLocalStorage } from 'node:async_hooks'
import { createHash, randomBytes } from 'node:crypto'
import type { NextFunction, Request, Response } from 'express'
import { HttpError } from '../../shared/errors.js'
import type { Queryable } from '../../shared/types.js'
import { loadCurrentFeishuSourceKeys } from '../feishuBitable/feishuBitableSettings.js'
import { planAmplificationPercent } from '../shared/inputValidation.js'

export const PERSONAL_PLAN_VIEW_HEADER = 'X-Stoka-Plan-View'
export const PERSONAL_PLAN_VIEW_TTL_MS = 30 * 60_000

type PersonalPlanView = {
  identity: string
  ownerId: string
  sessionFingerprint: string
  planSource: string | null
  expectedRevisions: ReadonlyMap<string, number>
  amplificationOverrides: ReadonlyMap<string, string>
}

type StoredPersonalPlanView = PersonalPlanView & {
  token: string
  expiresAt: number
}

const personalPlanViewStorage = new AsyncLocalStorage<PersonalPlanView | undefined>()

export class PersonalPlanViewStore {
  private readonly views = new Map<string, StoredPersonalPlanView>()

  constructor(
    private readonly clock: () => number = Date.now,
    private readonly ttlMs = PERSONAL_PLAN_VIEW_TTL_MS,
    private readonly maxViews = 200,
    private readonly maxViewsPerOwner = 5,
  ) {}

  private prune() {
    const now = this.clock()
    for (const [token, view] of this.views) {
      if (view.expiresAt <= now) this.views.delete(token)
    }
  }

  create(input: {
    ownerId: string
    sessionFingerprint: string
    planSource: string | null
    expectedRevisions: ReadonlyMap<string, number>
    amplificationOverrides: ReadonlyMap<string, string>
  }) {
    this.prune()
    const owned = [...this.views.entries()].filter(([, view]) => view.ownerId === input.ownerId)
    while (owned.length >= this.maxViewsPerOwner) {
      this.views.delete(owned.shift()![0])
    }
    while (this.views.size >= this.maxViews) {
      this.views.delete(this.views.keys().next().value!)
    }
    const token = randomBytes(32).toString('base64url')
    const expiresAt = this.clock() + this.ttlMs
    const view: StoredPersonalPlanView = {
      token,
      expiresAt,
      ownerId: input.ownerId,
      sessionFingerprint: input.sessionFingerprint,
      planSource: input.planSource,
      expectedRevisions: new Map(input.expectedRevisions),
      identity: createHash('sha256').update(token).digest('base64url'),
      amplificationOverrides: new Map(input.amplificationOverrides),
    }
    this.views.set(token, view)
    return { token, expiresAt }
  }

  get(token: string, ownerId: string, sessionFingerprint: string): StoredPersonalPlanView {
    this.prune()
    const view = this.views.get(token)
    if (!view) {
      throw new HttpError(410, '个人计划视图已过期，请重新设置', {
        code: 'STOKA_PLAN_VIEW_EXPIRED',
      })
    }
    if (view.ownerId !== ownerId || view.sessionFingerprint !== sessionFingerprint) {
      throw new HttpError(403, '该个人计划视图不属于当前用户', {
        code: 'STOKA_PLAN_VIEW_FORBIDDEN',
      })
    }
    return view
  }
}

export const personalPlanViewStore = new PersonalPlanViewStore()

const allowedPersonalPlanRead = new Set([
  'GET /plan-amplifications',
  'GET /customer-plans',
  'GET /inventories',
  'GET /inspection/full-matrix',
  'GET /inspection/risk-badges',
  'GET /inspection/full-matrix-detail',
  'GET /inspection/sku-trend',
  'GET /inspection/dynamic-inventory',
  'GET /coverage/overview',
  'GET /coverage/period-detail',
  'GET /coverage/drill',
  'GET /shortage-worklist',
  'POST /inspection/supply-demand-table/query',
  'GET /inspection/supply-demand-table/detail',
  'POST /inspection/supply-demand-table/export',
  'GET /warehouse-inventory/overview',
  'GET /warehouses/:id/inventory-history',
])

function personalPlanRouteKey(request: Request): string {
  let pathname = request.originalUrl.split('?')[0] ?? ''
  for (const prefix of ['/trada/stoka/api', '/api']) {
    if (pathname.startsWith(prefix)) {
      pathname = pathname.slice(prefix.length) || '/'
      break
    }
  }
  if (/^\/warehouses\/[^/]+\/inventory-history$/.test(pathname)) {
    pathname = '/warehouses/:id/inventory-history'
  }
  return `${request.method.toUpperCase()} ${pathname}`
}

/**
 * Must be mounted after authentication has populated request.currentUser and
 * before every Stoka business router that may read plan demand.
 */
async function assertViewStillCurrent(request: Request, view: StoredPersonalPlanView) {
  const { plans: currentPlanSource } = await loadCurrentFeishuSourceKeys(request.pool)
  if (currentPlanSource !== view.planSource) {
    throw new HttpError(410, '计划来源已更新，个人计划视图已失效，请重新设置', {
      code: 'STOKA_PLAN_VIEW_STALE',
    })
  }
  const ids = [...view.expectedRevisions.keys()]
  const placeholders = ids.map((_, index) => `$${index + 1}`).join(', ')
  const result = await request.pool.query<{ id: string; amplification_revision: number }>(
    `select id, amplification_revision
     from customer_plans
     where id in (${placeholders})
       and status = 'active'
       and source = $${ids.length + 1}
       and feishu_record_id is not null`,
    [...ids, view.planSource],
  )
  if (result.rows.length !== ids.length || result.rows.some((row) => (
    view.expectedRevisions.get(row.id) !== Number(row.amplification_revision)
  ))) {
    throw new HttpError(410, '计划已更新，个人计划视图已失效，请重新设置', {
      code: 'STOKA_PLAN_VIEW_STALE',
    })
  }
}

export async function withPersonalPlanView(request: Request, _response: Response, next: NextFunction) {
  const rawHeader = request.headers['x-stoka-plan-view']
  if (rawHeader === undefined) {
    next()
    return
  }
  if (typeof rawHeader !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(rawHeader)) {
    next(new HttpError(400, '个人计划视图标识不正确，请重新设置', {
      code: 'STOKA_PLAN_VIEW_TOKEN_INVALID',
    }))
    return
  }
  if (!allowedPersonalPlanRead.has(personalPlanRouteKey(request))) {
    next(new HttpError(400, '个人计划视图只能用于计划与库存的只读查询', {
      code: 'STOKA_PLAN_VIEW_NOT_ALLOWED',
    }))
    return
  }
  if (!request.currentUser) {
    next(new HttpError(401, '请先登录'))
    return
  }
  try {
    const sessionFingerprint = request.platformAuth?.sessionFingerprint ?? request.sessionID
    const view = personalPlanViewStore.get(rawHeader, request.currentUser.id, sessionFingerprint)
    await assertViewStillCurrent(request, view)
    personalPlanViewStorage.run(view, next)
  } catch (error) {
    next(error)
  }
}

export function personalPlanViewIdentity(): string | null {
  return personalPlanViewStorage.getStore()?.identity ?? null
}

export function runWithPersonalPlanViewForTest<T>(view: {
  identity: string
  ownerId: string
  sessionFingerprint: string
  planSource: string | null
  expectedRevisions: ReadonlyMap<string, number>
  amplificationOverrides: ReadonlyMap<string, string>
}, work: () => T): T {
  return personalPlanViewStorage.run(view, work)
}

export function runWithoutPersonalPlanView<T>(work: () => T): T {
  return personalPlanViewStorage.run(undefined, work)
}

function publishedSettings(value: unknown): ReadonlyMap<string, string> {
  if (typeof value === 'string') {
    try { value = JSON.parse(value) } catch {
      throw new HttpError(500, '全员计划放大设置异常，请联系管理员核对', {
        code: 'STOKA_PLAN_AMPLIFICATION_PUBLICATION_INVALID',
      })
    }
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new HttpError(500, '全员计划放大设置异常，请联系管理员核对', {
      code: 'STOKA_PLAN_AMPLIFICATION_PUBLICATION_INVALID',
    })
  }
  const settings = new Map<string, string>()
  for (const [planId, percentage] of Object.entries(value as Record<string, unknown>)) {
    if (!planId || planId.length > 128) {
      throw new HttpError(500, '全员计划放大设置异常，请联系管理员核对', {
        code: 'STOKA_PLAN_AMPLIFICATION_PUBLICATION_INVALID',
      })
    }
    try {
      settings.set(planId, planAmplificationPercent(percentage, '已推送的计划放大比例'))
    } catch {
      throw new HttpError(500, '全员计划放大设置异常，请联系管理员核对', {
        code: 'STOKA_PLAN_AMPLIFICATION_PUBLICATION_INVALID',
      })
    }
  }
  return settings
}

export async function loadEffectivePlanAmplifications(
  pool: Queryable,
  knownCurrentPlanSource?: string | null,
): Promise<ReadonlyMap<string, string>> {
  const currentPlanSource = knownCurrentPlanSource === undefined
    ? (await loadCurrentFeishuSourceKeys(pool)).plans
    : knownCurrentPlanSource
  const result = await pool.query<{ settings_json: unknown; source_key: string }>(
    'select settings_json, source_key from plan_amplification_publications where id = 1',
  )
  const publication = result.rows[0]
  const effective = new Map(publication?.source_key === currentPlanSource
    ? publishedSettings(publication.settings_json)
    : [])
  const personal = personalPlanViewStorage.getStore()
  if (personal) {
    for (const [planId, percentage] of personal.amplificationOverrides) {
      effective.set(planId, percentage)
    }
  }
  return effective
}

export function effectivePlanAmplification(
  planId: string,
  settings: ReadonlyMap<string, string>,
): string {
  return settings.get(planId) ?? '100.00'
}
