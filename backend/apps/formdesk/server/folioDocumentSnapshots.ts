import type { FolioDocumentSnapshotReference } from '../shared/types.js'

import { HttpError } from './httpError.js'

type FolioRevision = {
  recordId: string
  kind: string
  version: number
  evidenceAt: string
  source: string
  metadataCompleteness: 'current' | 'full' | 'legacy-partial'
  code: string | null
  availability: 'available' | 'archived' | null
  fields: Record<string, unknown>
}

export type FolioSourceSnapshot = {
  sourceTable: string
  sourceRecordId: string
  managed: boolean
  selectable: boolean
  fields: Record<string, string | null>
  revisions: FolioRevision[]
  resolvedAt: string
  fieldRefs: FolioDocumentSnapshotReference['fieldRefs']
  selectionIssues: Array<{ recordId: string; reason: 'archived' | 'inactive' | 'needs-review' | 'ineligible-purpose' }>
}

type Options = {
  baseUrl?: string
  token?: string
  fetcher?: typeof fetch
}

function object(value: unknown, message = 'Folio 资料返回不完整'): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(503, message)
  return value as Record<string, unknown>
}

function text(value: unknown, message = 'Folio 资料返回不完整') {
  if (typeof value !== 'string' || !value.trim() || value !== value.trim() || value.length > 200) throw new HttpError(503, message)
  return value
}

function revision(value: unknown): FolioRevision {
  const item = object(value)
  const version = item.version
  if (!Number.isSafeInteger(version) || (version as number) < 1 || typeof item.kind !== 'string' || typeof item.evidenceAt !== 'string' || typeof item.source !== 'string' || !['current', 'full', 'legacy-partial'].includes(String(item.metadataCompleteness))) {
    throw new HttpError(503, 'Folio 资料版本返回不完整')
  }
  return {
    recordId: text(item.recordId, 'Folio 资料版本返回不完整'),
    kind: item.kind,
    version: version as number,
    evidenceAt: item.evidenceAt,
    source: item.source,
    metadataCompleteness: item.metadataCompleteness as FolioRevision['metadataCompleteness'],
    code: item.code === null || typeof item.code === 'string' ? item.code : null,
    availability: item.availability === null || item.availability === 'available' || item.availability === 'archived' ? item.availability : null,
    fields: object(item.fields, 'Folio 资料版本返回不完整'),
  }
}

function referenceFields(value: unknown): FolioDocumentSnapshotReference['fieldRefs'] {
  const fields = object(value)
  const result: FolioDocumentSnapshotReference['fieldRefs'] = {}
  for (const [name, raw] of Object.entries(fields)) {
    const field = object(raw)
    const version = field.version
    if (!name.trim() || !Number.isSafeInteger(version) || (version as number) < 1 || typeof field.kind !== 'string' || typeof field.fieldName !== 'string') {
      throw new HttpError(503, 'Folio 字段版本返回不完整')
    }
    result[name] = {
      recordId: text(field.recordId, 'Folio 字段版本返回不完整'),
      kind: field.kind,
      version: version as number,
      fieldName: field.fieldName,
    }
  }
  return result
}

function snapshot(value: unknown): FolioSourceSnapshot {
  const item = object(value)
  if (typeof item.managed !== 'boolean' || typeof item.selectable !== 'boolean' || typeof item.resolvedAt !== 'string' || !Array.isArray(item.revisions) || !Array.isArray(item.selectionIssues)) {
    throw new HttpError(503, 'Folio 资料返回不完整')
  }
  const fields = object(item.fields)
  if (Object.values(fields).some(value => value !== null && typeof value !== 'string')) throw new HttpError(503, 'Folio 资料返回不完整')
  return {
    sourceTable: text(item.sourceTable),
    sourceRecordId: text(item.sourceRecordId),
    managed: item.managed,
    selectable: item.selectable,
    fields: fields as Record<string, string | null>,
    revisions: item.revisions.map(revision),
    resolvedAt: item.resolvedAt,
    fieldRefs: referenceFields(item.fieldRefs),
    selectionIssues: item.selectionIssues.map(value => {
      const issue = object(value)
      if (!['archived', 'inactive', 'needs-review', 'ineligible-purpose'].includes(String(issue.reason))) throw new HttpError(503, 'Folio 资料返回不完整')
      return { recordId: text(issue.recordId), reason: issue.reason as FolioSourceSnapshot['selectionIssues'][number]['reason'] }
    }),
  }
}

export function createFolioDocumentSnapshotClient(options: Options) {
  const fetcher = options.fetcher ?? fetch
  async function request(path: string, body?: unknown): Promise<unknown> {
    if (!options.baseUrl || !options.token) throw new HttpError(503, 'Folio 资料连接尚未配置')
    let base: URL
    try { base = new URL(options.baseUrl) } catch { throw new HttpError(503, 'Folio 资料连接配置无效') }
    if (base.username || base.password || base.search || base.hash || (base.protocol !== 'https:' && !(base.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(base.hostname)))) {
      throw new HttpError(503, 'Folio 资料连接配置无效')
    }
    let response: Response
    try {
      response = await fetcher(`${base.toString().replace(/\/$/, '')}/internal/consumers/formdesk/${path}`, {
        method: body === undefined ? 'GET' : 'POST',
        headers: { 'x-folio-service-token': options.token, ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
      })
    } catch {
      throw new HttpError(503, 'Folio 连接失败，请重试')
    }
    if (!response.ok) {
      if (response.status === 409) throw new HttpError(409, '共同资料需要核对，请刷新后重试')
      if (response.status === 404) throw new HttpError(409, '共同资料版本不存在，请重新选用')
      throw new HttpError(503, 'Folio 资料核对失败，请重试')
    }
    return response.json()
  }

  return {
    async sourceSnapshots(sources: Array<{ sourceTable: string; sourceRecordId: string }>) {
      const value = object(await request('source-snapshots', { sources }))
      if (!Array.isArray(value.snapshots) || value.snapshots.length !== sources.length) throw new HttpError(503, 'Folio 资料返回不完整')
      const snapshots = value.snapshots.map(snapshot)
      const requested = new Set(sources.map(source => `${source.sourceTable}:${source.sourceRecordId}`))
      const returned = new Set(snapshots.map(item => `${item.sourceTable}:${item.sourceRecordId}`))
      if (requested.size !== sources.length || returned.size !== snapshots.length || returned.size !== requested.size || [...requested].some(key => !returned.has(key))) {
        throw new HttpError(503, 'Folio 资料身份核对失败，请重试')
      }
      return snapshots
    },
    async exactRevision(kind: string, recordId: string, version: number) {
      if (!kind || !recordId || !Number.isSafeInteger(version) || version < 1) throw new HttpError(409, '共同资料版本无效')
      return revision(await request(`records/${encodeURIComponent(kind)}/${encodeURIComponent(recordId)}/revisions/${version}`))
    },
  }
}
