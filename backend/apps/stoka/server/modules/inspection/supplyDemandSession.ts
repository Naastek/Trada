import { randomBytes } from 'node:crypto'
import { HttpError, badRequest } from '../../shared/errors.js'
import type { SupplyDemandDataset, SupplyDemandField, SupplyDemandGroup, SupplyDemandItem, SupplyDemandQuery, SupplyDemandResponse, SupplyDemandSummary } from './supplyDemandTypes.js'
import { materializeSupplyDemandItem, organizeSupplyDemand, summarizeSupplyDemand, supplyDemandBaseKey, supplyDemandFields, supplyDemandItems } from './supplyDemandQuery.js'

export type SupplyDemandSession = {
  id: string; ownerKey: string; expiresAt: number; dataset: SupplyDemandDataset; query: SupplyDemandQuery
  fields: SupplyDemandField[]; items: SupplyDemandItem[]; groups: SupplyDemandGroup[]; summary: SupplyDemandSummary
}

/** Short-lived, permission-bound read results. Nothing is persisted in business tables. */
export class SupplyDemandSessions {
  private readonly results = new Map<string, SupplyDemandSession>()
  constructor(private readonly clock: () => number = Date.now, private readonly maxCells = 2_000_000) {}

  private prune() {
    for (const [id, session] of this.results) if (session.expiresAt <= this.clock()) this.results.delete(id)
  }

  get(id: string, ownerKey: string): SupplyDemandSession {
    this.prune()
    const session = this.results.get(id)
    if (!session || session.ownerKey !== ownerKey) throw new HttpError(410, '表格结果已失效，请刷新后重试', { code: 'STOKA_TABLE_RESULT_EXPIRED' })
    return session
  }

  create(dataset: SupplyDemandDataset, query: SupplyDemandQuery, ownerKey: string, inheritedExpiry?: number): SupplyDemandSession {
    this.prune()
    const cost = dataset.rows.length * dataset.periods.length
    if (cost > this.maxCells) throw new HttpError(413, '匹配组合与日期段过多，请缩小观察范围或改按周、月查看；当前未截断任何结果')
    // Bound each account's result history and total retained projection sizes.
    const owned = [...this.results.values()].filter((session) => session.ownerKey === ownerKey)
    while (owned.length >= 3) this.results.delete(owned.shift()!.id)
    const used = () => [...new Set([...this.results.values()].map((entry) => entry.dataset))].reduce((sum, entry) => sum + entry.rows.length * entry.periods.length, 0)
    while (this.results.size >= 12 || (used() + (Array.from(this.results.values()).some((entry) => entry.dataset === dataset) ? 0 : cost) > this.maxCells * 2 && this.results.size)) {
      this.results.delete(this.results.keys().next().value!)
    }
    const fields = supplyDemandFields(dataset, query.layout)
    const items = supplyDemandItems(dataset, query, fields)
    const groups = organizeSupplyDemand(items, dataset, query, fields)
    const summary = summarizeSupplyDemand(items, dataset, fields)
    const id = randomBytes(24).toString('base64url')
    const midnight = Date.parse(`${dataset.businessDate}T00:00:00+08:00`) + 86_400_000
    const expiresAt = inheritedExpiry ?? Math.min(this.clock() + 5 * 60_000, midnight)
    const session: SupplyDemandSession = { id, ownerKey, expiresAt, dataset, query: { ...query, queryId: undefined, cursor: undefined }, fields, items, groups, summary }
    this.results.set(id, session)
    return session
  }

  reuse(previous: SupplyDemandSession, query: SupplyDemandQuery, ownerKey: string): SupplyDemandSession {
    if (supplyDemandBaseKey(previous.query) !== supplyDemandBaseKey(query)) badRequest('日期或数据范围已改变，请刷新查询')
    const viewKey = (value: SupplyDemandQuery) => JSON.stringify([value.layout, value.filter, value.periodFilter, value.sort, value.groupBy, value.groupSort, value.pageSize])
    return viewKey(previous.query) === viewKey(query) ? previous : this.create(previous.dataset, query, ownerKey, previous.expiresAt)
  }
}

export function supplyDemandCursor(session: SupplyDemandSession, offset: number): string {
  return Buffer.from(`${session.id}:${offset}`).toString('base64url')
}

export function supplyDemandOffset(session: SupplyDemandSession, cursor?: string): number {
  if (!cursor) return 0
  const decoded = Buffer.from(cursor, 'base64url').toString('utf8')
  const match = /^([\w-]{16,100}):(\d+)$/.exec(decoded)
  if (!match || match[1] !== session.id) badRequest('分页位置已失效，请返回第一页')
  const offset = Number(match[2])
  if (!Number.isSafeInteger(offset) || offset < 0 || offset % session.query.pageSize !== 0 || (offset >= session.items.length && offset !== 0)) badRequest('分页位置不正确')
  return offset
}

export function supplyDemandResponse(session: SupplyDemandSession, cursor?: string): SupplyDemandResponse {
  const offset = supplyDemandOffset(session, cursor)
  const size = session.query.pageSize
  const pageItems = session.items.slice(offset, offset + size)
  // Only include groups represented on this page, but each group's statistics cover every match.
  const pageGroups = new Set(pageItems.flatMap((item) => item.groupPath))
  return {
    queryId: session.id, expiresAt: new Date(session.expiresAt).toISOString(),
    businessDate: session.dataset.businessDate, readAt: session.dataset.readAt, planModel: session.dataset.planModel,
    isPersonalView: session.dataset.isPersonalView ?? false, readOnly: session.dataset.readOnly ?? false,
    calculationFreshness: session.dataset.calculationFreshness, calculationRunId: session.dataset.calculationRunId, calculatedAt: session.dataset.calculatedAt,
    query: { ...session.query, queryId: session.id, cursor }, periods: session.dataset.periods, fields: session.fields,
    items: pageItems.map((item) => materializeSupplyDemandItem(item, session.fields)), groups: session.groups.filter((group) => pageGroups.has(group.key)), summary: session.summary,
    totalRecords: session.items.length, page: Math.floor(offset / size) + 1, pageCount: Math.max(1, Math.ceil(session.items.length / size)),
    nextCursor: offset + size < session.items.length ? supplyDemandCursor(session, offset + size) : null,
    previousCursor: offset > 0 ? supplyDemandCursor(session, Math.max(0, offset - size)) : null,
  }
}
