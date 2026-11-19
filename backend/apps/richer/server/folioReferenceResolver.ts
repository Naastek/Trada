import { HttpError } from './httpError.js'
import type { FolioReferenceSnapshot } from './domain.js'

export type FolioSourceTable = FolioReferenceSnapshot['sourceTable']
export type FolioSourceRequest = { sourceTable: FolioSourceTable; sourceRecordId: string }

type FolioRevision = FolioReferenceSnapshot['revisions'][number]
type FolioSourceResponse = {
  sourceTable: FolioSourceTable
  sourceRecordId: string
  managed: boolean
  selectable: boolean
  fields: Record<string, string | null>
  revisions: FolioRevision[]
}

const sourceTables = ['customer_groups', 'own_entities', 'parties', 'products'] as const
const sourceKey = (source: FolioSourceRequest) => `${source.sourceTable}:${source.sourceRecordId}`
const plainObject = (value: unknown): Record<string, unknown> | null => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null
const validFieldValue = (value: unknown): value is string | number | string[] | null => value === null || typeof value === 'string' || typeof value === 'number' || (Array.isArray(value) && value.every(item => typeof item === 'string'))

function baseUrl(value: string | undefined) {
  if (!value?.trim()) return null
  let parsed: URL
  try { parsed = new URL(value) } catch { throw new Error('FOLIO_API_BASE_URL 无效') }
  if ((parsed.protocol !== 'https:' && !(parsed.protocol === 'http:' && ['127.0.0.1', 'localhost', 'host.docker.internal'].includes(parsed.hostname))) || parsed.username || parsed.password || parsed.search || parsed.hash) throw new Error('FOLIO_API_BASE_URL 必须是无认证、无查询参数的 HTTPS 地址，或明确本地 HTTP 地址')
  return parsed.toString().replace(/\/$/, '')
}

function invalidResponse(): never { throw new HttpError(503, 'Folio 资料版本响应无效') }
function text(value: unknown): value is string { return typeof value === 'string' && Boolean(value.trim()) }
function parseFields(value: unknown, scalarOnly: boolean) {
  const fields = plainObject(value)
  if (!fields || Object.values(fields).some(item => scalarOnly ? !(item === null || typeof item === 'string') : !validFieldValue(item))) invalidResponse()
  return fields as Record<string, never>
}
function expectedKinds(sourceTable: FolioSourceTable, revisionCount: number) {
  if (sourceTable === 'customer_groups') return ['groups']
  if (sourceTable === 'products') return revisionCount === 1 ? ['products'] : ['products', 'skus']
  return ['entities']
}
function parseRow(value: unknown, requested: Set<string>): FolioSourceResponse {
  const raw = plainObject(value)
  if (!raw || !sourceTables.includes(raw.sourceTable as FolioSourceTable) || !text(raw.sourceRecordId) || typeof raw.managed !== 'boolean' || typeof raw.selectable !== 'boolean' || !Array.isArray(raw.revisions)) invalidResponse()
  const sourceTable = raw.sourceTable as FolioSourceTable
  const sourceRecordId = raw.sourceRecordId.trim()
  if (!requested.has(sourceKey({ sourceTable, sourceRecordId }))) invalidResponse()
  const fields = parseFields(raw.fields, true) as Record<string, string | null>
  const revisions = raw.revisions.map((entry): FolioRevision => {
    const revision = plainObject(entry)
    if (!revision || !text(revision.recordId) || !text(revision.kind) || !Number.isSafeInteger(revision.version) || (revision.version as number) < 1 || !text(revision.evidenceAt) || Number.isNaN(Date.parse(revision.evidenceAt as string)) || !text(revision.source) || !['current', 'full', 'legacy-partial'].includes(revision.metadataCompleteness as string) || !(revision.code === null || typeof revision.code === 'string') || !([null, 'available', 'archived'].includes(revision.availability as null | 'available' | 'archived')) || !plainObject(revision.fields)) invalidResponse()
    return {
      recordId: revision.recordId.trim(), kind: revision.kind.trim(), version: revision.version as number,
      evidenceAt: revision.evidenceAt as string, source: revision.source.trim(),
      metadataCompleteness: revision.metadataCompleteness as FolioRevision['metadataCompleteness'],
      code: revision.code as string | null, availability: revision.availability as FolioRevision['availability'],
      fields: parseFields(revision.fields, false) as FolioRevision['fields'],
    }
  })
  const requiredKinds = expectedKinds(sourceTable, revisions.length)
  const kinds = revisions.map(item => item.kind)
  if (raw.managed && sourceTable === 'products' && revisions.length === 1 &&
      (!text(revisions[0]?.fields['产品全名']) || !text(revisions[0]?.fields['规格名称']))) invalidResponse()
  if ((raw.managed && (revisions.length !== requiredKinds.length || new Set(kinds).size !== kinds.length || requiredKinds.some(kind => kinds.filter(item => item === kind).length !== 1) || new Set(revisions.map(item => item.recordId)).size !== revisions.length)) || (!raw.managed && (revisions.length || Object.keys(fields).length))) invalidResponse()
  return { sourceTable, sourceRecordId, managed: raw.managed, selectable: raw.selectable, fields, revisions }
}

/** Keeps an existing exact snapshot for each unchanged source. Only newly selected sources are resolved. */
export async function mergeFolioReferenceSnapshots(resolver: FolioReferenceResolver | undefined, current: FolioReferenceSnapshot[] | undefined, sources: FolioSourceRequest[], mode: FolioReferenceSnapshot['selectionMode'], preservedLegacySources: FolioSourceRequest[] = []) {
  const unique = [...new Map(sources.filter(source => source.sourceRecordId.trim()).map(source => [sourceKey({ ...source, sourceRecordId: source.sourceRecordId.trim() }), { ...source, sourceRecordId: source.sourceRecordId.trim() }] as const)).values()]
  const existing = new Map((current ?? []).map(snapshot => [sourceKey(snapshot), snapshot]))
  const legacy = new Set(preservedLegacySources.map(sourceKey))
  const needed = unique.filter(source => !existing.has(sourceKey(source)) && !legacy.has(sourceKey(source)))
  const fetched = needed.length ? await resolver?.resolve(needed, mode) ?? [] : []
  const fresh = new Map(fetched.map(snapshot => [sourceKey(snapshot), snapshot]))
  return unique.map(source => existing.get(sourceKey(source)) ?? fresh.get(sourceKey(source))).filter((snapshot): snapshot is FolioReferenceSnapshot => Boolean(snapshot))
}

export class FolioReferenceResolver {
  readonly url: string | null
  constructor(private readonly options: { token?: string; baseUrl?: string; timeoutMs?: number; isKnownManaged?: (source: FolioSourceRequest) => Promise<boolean> }) { this.url = baseUrl(options.baseUrl) }

  async resolve(sources: FolioSourceRequest[], selectionMode: FolioReferenceSnapshot['selectionMode']): Promise<FolioReferenceSnapshot[]> {
    const unique = [...new Map(sources.filter(source => source.sourceRecordId.trim()).map(source => [sourceKey(source), { ...source, sourceRecordId: source.sourceRecordId.trim() }] as const)).values()]
    if (!unique.length) return []
    const knownManaged = new Map<string, boolean>()
    for (const source of unique) knownManaged.set(sourceKey(source), await this.options.isKnownManaged?.(source) ?? false)
    if (!this.url || !this.options.token) {
      if ([...knownManaged.values()].some(Boolean)) throw new HttpError(503, 'Folio 资料中心尚未配置，不能固定共同资料版本')
      return []
    }
    const controller = new AbortController()
    const timeout = setTimeout(() => controller.abort(), this.options.timeoutMs ?? 10_000)
    let response: Response
    try {
      response = await fetch(`${this.url}/internal/consumers/richer/source-snapshots`, {
        method: 'POST', redirect: 'error', signal: controller.signal,
        headers: { accept: 'application/json', 'content-type': 'application/json', 'x-folio-service-token': this.options.token },
        body: JSON.stringify({ sources: unique }),
      })
    } catch { throw new HttpError(503, 'Folio 资料中心暂不可用，不能固定共同资料版本') }
    finally { clearTimeout(timeout) }
    const payload: unknown = await response.json().catch(() => null)
    const body = plainObject(payload)
    if (!response.ok || !body || !Array.isArray(body.snapshots)) {
      const message = body?.message ? String(body.message) : 'Folio 资料版本读取失败'
      throw new HttpError(response.status === 401 || response.status === 403 ? 503 : response.status || 503, message)
    }
    if (body.snapshots.length !== unique.length) invalidResponse()
    const requested = new Set(unique.map(sourceKey))
    const rows = new Map<string, FolioSourceResponse>()
    for (const value of body.snapshots) {
      const row = parseRow(value, requested)
      const key = sourceKey(row)
      if (rows.has(key)) invalidResponse()
      rows.set(key, row)
    }
    const result: FolioReferenceSnapshot[] = []
    for (const source of unique) {
      const row = rows.get(sourceKey(source))
      if (!row) invalidResponse()
      if (!row.managed) {
        if (knownManaged.get(sourceKey(source))) throw new HttpError(409, '共同资料绑定状态不完整，不能降级使用本地副本')
        continue
      }
      if (!row.selectable || !row.revisions.length) throw new HttpError(409, '所选共同资料当前不可用于新建或重新选用')
      result.push({ sourceTable: source.sourceTable, sourceRecordId: source.sourceRecordId, selectedAt: new Date().toISOString(), selectionMode, fields: structuredClone(row.fields), revisions: structuredClone(row.revisions) })
    }
    return result
  }
}
