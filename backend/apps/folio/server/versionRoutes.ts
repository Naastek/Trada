import { Router, type Request } from 'express'

import { isRecordKind, type CatalogFields, type RecordKind } from './catalog.js'
import { assertConsumerRequest, consumerCatalogFields } from './consumerRoutes.js'
import { HttpError } from './httpError.js'
import type { FolioRecord, RecordRevision, Repository } from './repository.js'
import type { ProjectionConfig } from './projectionService.js'

export interface ConsumerRecordVersion {
  recordId: string
  kind: RecordKind
  version: number
  /** Time Folio recorded this immutable version, not a claimed edit time. */
  evidenceAt: string
  source: string
  /** `current` is assembled only for the current version; historical gaps stay explicit. */
  metadataCompleteness: 'current' | 'full' | 'legacy-partial'
  code: string | null
  availability: 'available' | 'archived' | null
  fields: CatalogFields
}

function identifier(value: unknown, label: string) {
  if (typeof value !== 'string' || !value.trim() || value.length > 200) throw new HttpError(400, `${label}无效`)
  return value.trim()
}

function revisionNumber(value: unknown) {
  const number = Number(value)
  if (!Number.isSafeInteger(number) || number < 1 || String(value) !== String(number)) throw new HttpError(400, '资料版本无效')
  return number
}

function versionMetadata(revision: RecordRevision) {
  const snapshot = revision as RecordRevision & Partial<Pick<FolioRecord, 'code' | 'availability'>>
  const complete = Object.hasOwn(snapshot, 'code') && Object.hasOwn(snapshot, 'availability')
  return {
    metadataCompleteness: complete ? 'full' as const : 'legacy-partial' as const,
    code: complete ? snapshot.code ?? null : null,
    availability: complete ? snapshot.availability ?? null : null,
  }
}

function allowedFields(revision: RecordRevision, names: readonly string[]) {
  return Object.fromEntries(names.filter((name) => Object.hasOwn(revision.fields, name)).map((name) => [name, revision.fields[name]!])) as CatalogFields
}

function exactPayload(kind: RecordKind, revision: RecordRevision, names: readonly string[]): ConsumerRecordVersion {
  return { recordId: revision.recordId, kind, version: revision.version, evidenceAt: revision.createdAt, source: revision.source, ...versionMetadata(revision), fields: allowedFields(revision, names) }
}

export function latestPayload(current: FolioRecord, revision: RecordRevision, names: readonly string[]): ConsumerRecordVersion {
  // Fields must still come from the immutable revision. Current metadata is
  // safe only here because the route asserts the revision is the current one.
  return {
    recordId: current.id, kind: current.kind, version: current.version, evidenceAt: revision.createdAt, source: revision.source,
    metadataCompleteness: 'current', code: current.code, availability: current.availability,
    fields: allowedFields(revision, names),
  }
}

export function createVersionRoutes(repository: Repository, config: ProjectionConfig | null) {
  const router = Router()
  const resolve = (request: Request, exactVersion?: number) => {
    const app = String(request.params.app)
    assertConsumerRequest(app, request.get('x-folio-service-token'), config)
    const kind = String(request.params.kind)
    if (!isRecordKind(kind) || kind === 'memberships') throw new HttpError(404, '资料类别不存在')
    // This is the same non-attachment catalog allowlist used by /catalog.
    // Application scope is enforced by the service credential above.
    const names = consumerCatalogFields
    const recordId = identifier(request.params.recordId, '资料 ID')
    const revisions = repository.listRecordRevisions(kind, recordId)
    const current = repository.getRecord(kind, recordId)
    const revision = exactVersion === undefined ? revisions.find((item) => item.version === current.version) : revisions.find((item) => item.version === exactVersion)
    if (!revision) throw new HttpError(404, '资料版本不存在')
    if (exactVersion === undefined && revision.version !== current.version) throw new HttpError(409, '当前资料缺少对应版本快照')
    return exactVersion === undefined ? latestPayload(current, revision, names) : exactPayload(kind, revision, names)
  }
  router.get('/:app/records/:kind/:recordId/revisions/latest', (request, response, next) => {
    try { response.json(resolve(request)) } catch (error) { next(error) }
  })
  router.get('/:app/records/:kind/:recordId/revisions/:version', (request, response, next) => {
    try { response.json(resolve(request, revisionNumber(request.params.version))) } catch (error) { next(error) }
  })
  return router
}
