import { randomUUID } from 'node:crypto'
import type { Pool, PoolClient, QueryResultRow } from 'pg'

import { HttpError } from './httpError.js'
import {
  MAX_ACTIVE_INPUT_DRAFTS_PER_OWNER,
  MAX_INPUT_DRAFT_ATTACHMENT_BYTES_PER_OWNER,
  type InputDraft,
  type InputDraftAttachmentRole,
  type InputDraftFormKind,
  type InputDraftStatus,
  type StoredInputDraftAttachment,
  publicInputDraftAttachment,
} from './inputDrafts.js'

type Queryable = Pick<Pool, 'query'> | Pick<PoolClient, 'query'>
type DraftWriteResult = { draft: InputDraft; replayed: boolean; discardedStorageKeys?: string[] }
type AttachmentWriteResult = DraftWriteResult & { attachment: StoredInputDraftAttachment }
type SubmissionResult = DraftWriteResult & { completedResourceType: string; completedResourceId: string }

export type CreateInputDraftRecord = {
  formKind: InputDraftFormKind
  dealId: string | null
  targetId: string | null
  schemaVersion: number
  baseVersion: string | null
  fields: Record<string, unknown>
  idempotencyKey: string
  requestFingerprint: string
}
export type UpdateInputDraftRecord = Omit<CreateInputDraftRecord, 'formKind' | 'schemaVersion'> & { expectedVersion: number }
export type ArchiveInputDraftRecord = { expectedVersion: number; idempotencyKey: string; requestFingerprint: string }
export type AddInputDraftAttachmentRecord = {
  expectedVersion: number
  idempotencyKey: string
  requestFingerprint: string
  fileName: string
  mimeType: StoredInputDraftAttachment['mimeType']
  byteSize: number
  sha256: string
  storageKey: string
  role: InputDraftAttachmentRole
  replacesAttachmentId: string | null
}
export type RemoveInputDraftAttachmentRecord = ArchiveInputDraftRecord & { attachmentId: string }
export type SubmitInputDraftRecord = ArchiveInputDraftRecord & { action: string; consumedAttachmentIds: string[] }
export type InputDraftListFilters = {
  formKind?: InputDraftFormKind
  dealId?: string
  includeCompleted?: boolean
}

const MAX_VISIBLE_INPUT_DRAFTS_PER_OWNER = 50

function assertAllCurrentAttachmentsConsumed(attachments: StoredInputDraftAttachment[], consumedAttachmentIds: string[]) {
  const currentIds = new Set(attachments.map(attachment => attachment.id))
  const consumedIds = new Set(consumedAttachmentIds)
  if (currentIds.size !== consumedIds.size || currentIds.size !== consumedAttachmentIds.length || [...currentIds].some(id => !consumedIds.has(id))) {
    throw new HttpError(409, '提交必须关联全部当前附件，请重新加载后完成附件处理')
  }
}

export interface InputDraftRepository {
  list(ownerAuthUserId: string, filters?: InputDraftListFilters): Promise<InputDraft[]>
  get(id: string, ownerAuthUserId: string, options?: { includeArchived?: boolean }): Promise<InputDraft | null>
  getAttachment(draftId: string, attachmentId: string, ownerAuthUserId: string): Promise<StoredInputDraftAttachment | null>
  create(input: CreateInputDraftRecord, ownerAuthUserId: string): Promise<DraftWriteResult>
  update(id: string, input: UpdateInputDraftRecord, ownerAuthUserId: string): Promise<DraftWriteResult>
  archive(id: string, input: ArchiveInputDraftRecord, ownerAuthUserId: string): Promise<DraftWriteResult>
  addAttachment(id: string, input: AddInputDraftAttachmentRecord, ownerAuthUserId: string): Promise<AttachmentWriteResult>
  removeAttachment(id: string, input: RemoveInputDraftAttachmentRecord, ownerAuthUserId: string): Promise<DraftWriteResult>
  submit(
    id: string,
    input: SubmitInputDraftRecord,
    ownerAuthUserId: string,
    operation: (context: { draft: InputDraft; attachments: StoredInputDraftAttachment[]; transactionClient?: PoolClient }) => Promise<{ resourceType: string; resourceId: string }>,
  ): Promise<SubmissionResult>
}

type DraftRow = QueryResultRow & {
  id: string
  owner_auth_user_id: string
  form_kind: InputDraftFormKind
  deal_id: string | null
  target_id: string | null
  schema_version: number
  version: number
  base_version: string | null
  status: InputDraft['status']
  fields: Record<string, unknown>
  completed_resource_type: string | null
  completed_resource_id: string | null
  created_at: Date | string
  updated_at: Date | string
}
type AttachmentRow = QueryResultRow & {
  id: string
  draft_id: string
  owner_auth_user_id: string
  root_attachment_id: string
  generation: number
  role: InputDraftAttachmentRole
  file_name: string
  mime_type: StoredInputDraftAttachment['mimeType']
  byte_size: number
  sha256: string
  storage_key: string
  is_current: number
  removed_at: Date | string | null
  created_at: Date | string
}
type RequestRow = QueryResultRow & {
  actor_auth_user_id: string
  request_fingerprint: string
  draft_id: string
  result_version: number
  attachment_id: string | null
  completed_resource_type: string | null
  completed_resource_id: string | null
}

const iso = (value: Date | string) => value instanceof Date ? value.toISOString() : new Date(value).toISOString()
const attachmentFromRow = (row: AttachmentRow): StoredInputDraftAttachment => ({
  id: row.id,
  draftId: row.draft_id,
  ownerAuthUserId: row.owner_auth_user_id,
  rootAttachmentId: row.root_attachment_id,
  generation: row.generation,
  role: row.role,
  fileName: row.file_name,
  mimeType: row.mime_type,
  byteSize: row.byte_size,
  sha256: row.sha256,
  storageKey: row.storage_key,
  isCurrent: row.is_current === 1,
  removedAt: row.removed_at ? iso(row.removed_at) : null,
  createdAt: iso(row.created_at),
})

async function loadDraft(queryable: Queryable, id: string, ownerAuthUserId: string, lock = false) {
  const row = (await queryable.query<DraftRow>(
    `select * from input_drafts where id=$1 and owner_auth_user_id=$2${lock ? ' for update' : ''}`,
    [id, ownerAuthUserId],
  )).rows[0]
  if (!row) return null
  const attachmentRows = (await queryable.query<AttachmentRow>(
    `select * from input_draft_attachments where draft_id=$1 and owner_auth_user_id=$2 and is_current=1 and removed_at is null order by created_at,id`,
    [id, ownerAuthUserId],
  )).rows
  return draftFromRow(row, attachmentRows.map(attachmentFromRow))
}

function draftFromRow(row: DraftRow, storedAttachments: StoredInputDraftAttachment[]): InputDraft {
  return {
    id: row.id,
    ownerAuthUserId: row.owner_auth_user_id,
    formKind: row.form_kind,
    dealId: row.deal_id,
    targetId: row.target_id,
    schemaVersion: row.schema_version,
    version: row.version,
    baseVersion: row.base_version,
    status: row.status,
    fields: structuredClone(row.fields),
    attachments: storedAttachments.map(publicInputDraftAttachment),
    completedResourceType: row.completed_resource_type,
    completedResourceId: row.completed_resource_id,
    createdAt: iso(row.created_at),
    updatedAt: iso(row.updated_at),
  }
}

function isRetryableTransactionError(error: unknown) {
  return Boolean(error && typeof error === 'object' && 'code' in error && (error.code === '40001' || error.code === '40P01'))
}

async function transaction<T>(pool: Pool, operation: (client: PoolClient) => Promise<T>) {
  const maxAttempts = 3
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    const client = await pool.connect()
    try {
      await client.query('begin')
      await client.query('set local transaction isolation level serializable')
      await client.query("set local statement_timeout='10s'")
      const result = await operation(client)
      await client.query('commit')
      return result
    } catch (error) {
      await client.query('rollback').catch(() => undefined)
      if (!isRetryableTransactionError(error) || attempt === maxAttempts) throw error
    } finally {
      client.release()
    }
  }
  throw new Error('事务重试次数已耗尽')
}

function assertEditable(draft: InputDraft, expectedVersion: number) {
  if (draft.status !== 'editing') throw new HttpError(409, draft.status === 'completed' ? '草稿已完成' : '草稿当前不可编辑')
  if (draft.version !== expectedVersion) throw new HttpError(409, '草稿版本冲突，请重新加载后比较修改')
}

function requestOperation(action: string) { return `input_draft.${action}` }

async function replay(
  queryable: Queryable,
  action: string,
  idempotencyKey: string,
  actorAuthUserId: string,
  requestFingerprint: string,
) {
  const row = (await queryable.query<RequestRow>(
    'select * from input_draft_requests where operation=$1 and idempotency_key=$2',
    [requestOperation(action), idempotencyKey],
  )).rows[0]
  if (!row) return null
  if (row.actor_auth_user_id !== actorAuthUserId || row.request_fingerprint !== requestFingerprint) throw new HttpError(409, '幂等键已用于不同的草稿请求')
  const draft = await loadDraft(queryable, row.draft_id, actorAuthUserId)
  if (!draft) throw new HttpError(409, '幂等请求结果不可恢复')
  const attachment = row.attachment_id
    ? (await queryable.query<AttachmentRow>('select * from input_draft_attachments where id=$1 and owner_auth_user_id=$2', [row.attachment_id, actorAuthUserId])).rows[0]
    : null
  return { row, draft, attachment: attachment ? attachmentFromRow(attachment) : null }
}

async function recordRequest(queryable: Queryable, input: {
  action: string
  idempotencyKey: string
  actorAuthUserId: string
  requestFingerprint: string
  draftId: string
  resultVersion: number
  attachmentId?: string | null
  completedResourceType?: string | null
  completedResourceId?: string | null
}) {
  await queryable.query(
    `insert into input_draft_requests(id,operation,idempotency_key,actor_auth_user_id,request_fingerprint,draft_id,result_version,attachment_id,completed_resource_type,completed_resource_id)
     values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
    [randomUUID(), requestOperation(input.action), input.idempotencyKey, input.actorAuthUserId, input.requestFingerprint, input.draftId, input.resultVersion, input.attachmentId ?? null, input.completedResourceType ?? null, input.completedResourceId ?? null],
  )
}

async function queueStorageCleanup(queryable: Queryable, storageKeys: string[]) {
  for (const storageKey of storageKeys) {
    await queryable.query(
      'insert into document_cleanup_jobs(id,storage_key) values($1,$2) on conflict(storage_key) do nothing',
      [randomUUID(), storageKey],
    )
  }
}

export class PostgresInputDraftRepository implements InputDraftRepository {
  constructor(private readonly pool: Pool) {}

  async list(ownerAuthUserId: string, filters: InputDraftListFilters = {}) {
    const values: unknown[] = [ownerAuthUserId]
    const conditions = ['owner_auth_user_id=$1']
    if (filters.formKind) { values.push(filters.formKind); conditions.push(`form_kind=$${values.length}`) }
    if (filters.dealId) { values.push(filters.dealId); conditions.push(`deal_id=$${values.length}`) }
    values.push(MAX_VISIBLE_INPUT_DRAFTS_PER_OWNER)
    const base = conditions.join(' and ')
    const active = `(select * from input_drafts where ${base} and status in ('editing','submitting') order by updated_at desc,id limit $${values.length})`
    const query = filters.includeCompleted
      ? (() => {
          values.push(MAX_VISIBLE_INPUT_DRAFTS_PER_OWNER)
          return `select * from (${active} union all (select * from input_drafts where ${base} and status='completed' order by updated_at desc,id limit $${values.length})) visible order by updated_at desc,id`
        })()
      : `select * from ${active} visible order by updated_at desc,id`
    const rows = (await this.pool.query<DraftRow>(query, values)).rows
    return Promise.all(rows.map(async row => (await loadDraft(this.pool, row.id, ownerAuthUserId))!))
  }

  async get(id: string, ownerAuthUserId: string, options: { includeArchived?: boolean } = {}) {
    const draft = await loadDraft(this.pool, id, ownerAuthUserId)
    return draft && (options.includeArchived || draft.status !== 'archived') ? draft : null
  }

  async getAttachment(draftId: string, attachmentId: string, ownerAuthUserId: string) {
    const row = (await this.pool.query<AttachmentRow>(
      'select * from input_draft_attachments where id=$1 and draft_id=$2 and owner_auth_user_id=$3 and is_current=1 and removed_at is null',
      [attachmentId, draftId, ownerAuthUserId],
    )).rows[0]
    return row ? attachmentFromRow(row) : null
  }

  async create(input: CreateInputDraftRecord, ownerAuthUserId: string) {
    return transaction(this.pool, async client => {
      const previous = await replay(client, 'create', input.idempotencyKey, ownerAuthUserId, input.requestFingerprint)
      if (previous) return { draft: previous.draft, replayed: true }
      const count = Number((await client.query<{ count: string }>("select count(*) count from input_drafts where owner_auth_user_id=$1 and status in ('editing','submitting')", [ownerAuthUserId])).rows[0]?.count ?? 0)
      if (count >= MAX_ACTIVE_INPUT_DRAFTS_PER_OWNER) throw new HttpError(409, `每位用户最多保留 ${MAX_ACTIVE_INPUT_DRAFTS_PER_OWNER} 份进行中草稿`)
      const id = randomUUID()
      await client.query(
        `insert into input_drafts(id,owner_auth_user_id,form_kind,deal_id,target_id,schema_version,version,base_version,status,fields)
         values($1,$2,$3,$4,$5,$6,1,$7,'editing',$8)`,
        [id, ownerAuthUserId, input.formKind, input.dealId, input.targetId, input.schemaVersion, input.baseVersion, input.fields],
      )
      await recordRequest(client, { action: 'create', idempotencyKey: input.idempotencyKey, actorAuthUserId: ownerAuthUserId, requestFingerprint: input.requestFingerprint, draftId: id, resultVersion: 1 })
      return { draft: (await loadDraft(client, id, ownerAuthUserId))!, replayed: false }
    })
  }

  async update(id: string, input: UpdateInputDraftRecord, ownerAuthUserId: string) {
    return transaction(this.pool, async client => {
      const previous = await replay(client, `update:${id}`, input.idempotencyKey, ownerAuthUserId, input.requestFingerprint)
      if (previous) return { draft: previous.draft, replayed: true }
      const draft = await loadDraft(client, id, ownerAuthUserId, true)
      if (!draft) throw new HttpError(404, '草稿不存在或无权访问')
      assertEditable(draft, input.expectedVersion)
      const version = draft.version + 1
      await client.query('update input_drafts set deal_id=$2,target_id=$3,base_version=$4,fields=$5,version=$6,updated_at=now() where id=$1', [id, input.dealId, input.targetId, input.baseVersion, input.fields, version])
      await recordRequest(client, { action: `update:${id}`, idempotencyKey: input.idempotencyKey, actorAuthUserId: ownerAuthUserId, requestFingerprint: input.requestFingerprint, draftId: id, resultVersion: version })
      return { draft: (await loadDraft(client, id, ownerAuthUserId))!, replayed: false }
    })
  }

  async archive(id: string, input: ArchiveInputDraftRecord, ownerAuthUserId: string) {
    return transaction(this.pool, async client => {
      const action = `archive:${id}`
      const previous = await replay(client, action, input.idempotencyKey, ownerAuthUserId, input.requestFingerprint)
      if (previous) return { draft: previous.draft, replayed: true }
      const draft = await loadDraft(client, id, ownerAuthUserId, true)
      if (!draft) throw new HttpError(404, '草稿不存在或无权访问')
      assertEditable(draft, input.expectedVersion)
      const discardedStorageKeys = (await client.query<{ storage_key: string }>(
        'select storage_key from input_draft_attachments where draft_id=$1 and owner_auth_user_id=$2 and is_current=1 and removed_at is null for update',
        [id, ownerAuthUserId],
      )).rows.map(row => row.storage_key)
      const version = draft.version + 1
      await client.query("update input_drafts set status='archived',version=$2,updated_at=now() where id=$1", [id, version])
      await client.query(
        'update input_draft_attachments set is_current=0,removed_at=now() where draft_id=$1 and owner_auth_user_id=$2 and is_current=1 and removed_at is null',
        [id, ownerAuthUserId],
      )
      await queueStorageCleanup(client, discardedStorageKeys)
      await recordRequest(client, { action, idempotencyKey: input.idempotencyKey, actorAuthUserId: ownerAuthUserId, requestFingerprint: input.requestFingerprint, draftId: id, resultVersion: version })
      return { draft: (await loadDraft(client, id, ownerAuthUserId))!, replayed: false, discardedStorageKeys }
    })
  }

  async addAttachment(id: string, input: AddInputDraftAttachmentRecord, ownerAuthUserId: string) {
    return transaction(this.pool, async client => {
      const action = `attachment.add:${id}`
      const previous = await replay(client, action, input.idempotencyKey, ownerAuthUserId, input.requestFingerprint)
      if (previous?.attachment) return { draft: previous.draft, attachment: previous.attachment, replayed: true }
      const draft = await loadDraft(client, id, ownerAuthUserId, true)
      if (!draft) throw new HttpError(404, '草稿不存在或无权访问')
      assertEditable(draft, input.expectedVersion)
      const total = Number((await client.query<{ total: string }>(
        `select coalesce(sum(byte_size),0) total from input_draft_attachments where owner_auth_user_id=$1 and is_current=1 and removed_at is null`,
        [ownerAuthUserId],
      )).rows[0]?.total ?? 0)
      if (total + input.byteSize > MAX_INPUT_DRAFT_ATTACHMENT_BYTES_PER_OWNER) throw new HttpError(413, '草稿附件总量不能超过 250 MiB')
      let rootAttachmentId: string | null = null
      let generation = 1
      const discardedStorageKeys: string[] = []
      if (input.replacesAttachmentId) {
        const replaced = (await client.query<AttachmentRow>(
          'select * from input_draft_attachments where id=$1 and draft_id=$2 and owner_auth_user_id=$3 and is_current=1 and removed_at is null for update',
          [input.replacesAttachmentId, id, ownerAuthUserId],
        )).rows[0]
        if (!replaced) throw new HttpError(409, '被替换的附件已变化，请重新加载')
        rootAttachmentId = replaced.root_attachment_id
        generation = replaced.generation + 1
        discardedStorageKeys.push(replaced.storage_key)
        await client.query('update input_draft_attachments set is_current=0,removed_at=now() where id=$1', [replaced.id])
        await queueStorageCleanup(client, discardedStorageKeys)
      }
      const attachmentId = randomUUID()
      rootAttachmentId ??= attachmentId
      await client.query(
        `insert into input_draft_attachments(id,draft_id,owner_auth_user_id,root_attachment_id,generation,role,file_name,mime_type,byte_size,sha256,storage_key,is_current)
         values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,1)`,
        [attachmentId, id, ownerAuthUserId, rootAttachmentId, generation, input.role, input.fileName, input.mimeType, input.byteSize, input.sha256, input.storageKey],
      )
      const version = draft.version + 1
      await client.query('update input_drafts set version=$2,updated_at=now() where id=$1', [id, version])
      await recordRequest(client, { action, idempotencyKey: input.idempotencyKey, actorAuthUserId: ownerAuthUserId, requestFingerprint: input.requestFingerprint, draftId: id, resultVersion: version, attachmentId })
      const attachment = attachmentFromRow((await client.query<AttachmentRow>('select * from input_draft_attachments where id=$1', [attachmentId])).rows[0]!)
      return { draft: (await loadDraft(client, id, ownerAuthUserId))!, attachment, replayed: false, discardedStorageKeys }
    })
  }

  async removeAttachment(id: string, input: RemoveInputDraftAttachmentRecord, ownerAuthUserId: string) {
    return transaction(this.pool, async client => {
      const action = `attachment.remove:${id}:${input.attachmentId}`
      const previous = await replay(client, action, input.idempotencyKey, ownerAuthUserId, input.requestFingerprint)
      if (previous) return { draft: previous.draft, replayed: true }
      const draft = await loadDraft(client, id, ownerAuthUserId, true)
      if (!draft) throw new HttpError(404, '草稿不存在或无权访问')
      assertEditable(draft, input.expectedVersion)
      const result = await client.query<{ storage_key: string }>(
        'update input_draft_attachments set is_current=0,removed_at=now() where id=$1 and draft_id=$2 and owner_auth_user_id=$3 and is_current=1 and removed_at is null returning storage_key',
        [input.attachmentId, id, ownerAuthUserId],
      )
      if (!result.rowCount) throw new HttpError(409, '附件已变化，请重新加载')
      const discardedStorageKeys = result.rows.map(row => row.storage_key)
      await queueStorageCleanup(client, discardedStorageKeys)
      const version = draft.version + 1
      await client.query('update input_drafts set version=$2,updated_at=now() where id=$1', [id, version])
      await recordRequest(client, { action, idempotencyKey: input.idempotencyKey, actorAuthUserId: ownerAuthUserId, requestFingerprint: input.requestFingerprint, draftId: id, resultVersion: version })
      return { draft: (await loadDraft(client, id, ownerAuthUserId))!, replayed: false, discardedStorageKeys }
    })
  }

  async submit(id: string, input: SubmitInputDraftRecord, ownerAuthUserId: string, operation: Parameters<InputDraftRepository['submit']>[3]) {
    return transaction(this.pool, async client => {
      const action = `submit:${id}:${input.action}`
      const previous = await replay(client, action, input.idempotencyKey, ownerAuthUserId, input.requestFingerprint)
      if (previous?.row.completed_resource_type && previous.row.completed_resource_id) return {
        draft: previous.draft, replayed: true,
        completedResourceType: previous.row.completed_resource_type,
        completedResourceId: previous.row.completed_resource_id,
      }
      const draft = await loadDraft(client, id, ownerAuthUserId, true)
      if (!draft) throw new HttpError(404, '草稿不存在或无权访问')
      assertEditable(draft, input.expectedVersion)
      const attachments = (await client.query<AttachmentRow>(
        'select * from input_draft_attachments where draft_id=$1 and owner_auth_user_id=$2 and is_current=1 and removed_at is null order by created_at,id for update',
        [id, ownerAuthUserId],
      )).rows.map(attachmentFromRow)
      assertAllCurrentAttachmentsConsumed(attachments, input.consumedAttachmentIds)
      await client.query("update input_drafts set status='submitting',updated_at=now() where id=$1", [id])
      const result = await operation({ draft, attachments, transactionClient: client })
      if (input.consumedAttachmentIds.length) {
        const consumed = attachments.filter(attachment => input.consumedAttachmentIds.includes(attachment.id))
        const formalizedKeys = new Set((await client.query<{ storage_key: string }>(
          'select storage_key from documents where storage_key=any($1::text[])',
          [consumed.map(attachment => attachment.storageKey)],
        )).rows.map(row => row.storage_key))
        if (consumed.length !== input.consumedAttachmentIds.length || consumed.some(attachment => !formalizedKeys.has(attachment.storageKey))) {
          throw new HttpError(409, '正式附件关联未完成，草稿保持可重试状态')
        }
        await client.query(
          'update input_draft_attachments set is_current=0,removed_at=now() where draft_id=$1 and owner_auth_user_id=$2 and id=any($3::text[]) and is_current=1 and removed_at is null',
          [id, ownerAuthUserId, input.consumedAttachmentIds],
        )
      }
      const version = draft.version + 1
      await client.query(
        "update input_drafts set status='completed',version=$2,completed_resource_type=$3,completed_resource_id=$4,updated_at=now() where id=$1",
        [id, version, result.resourceType, result.resourceId],
      )
      await recordRequest(client, { action, idempotencyKey: input.idempotencyKey, actorAuthUserId: ownerAuthUserId, requestFingerprint: input.requestFingerprint, draftId: id, resultVersion: version, completedResourceType: result.resourceType, completedResourceId: result.resourceId })
      return { draft: (await loadDraft(client, id, ownerAuthUserId))!, replayed: false, completedResourceType: result.resourceType, completedResourceId: result.resourceId }
    })
  }
}

type MemoryRequest = { actorAuthUserId: string; fingerprint: string; draftId: string; attachmentId?: string; resourceType?: string; resourceId?: string }

export class MemoryInputDraftRepository implements InputDraftRepository {
  readonly drafts = new Map<string, InputDraft>()
  readonly attachments = new Map<string, StoredInputDraftAttachment>()
  private readonly requests = new Map<string, MemoryRequest>()

  private clone(draft: InputDraft) { return structuredClone(draft) }
  private publicAttachments(draftId: string) {
    return [...this.attachments.values()]
      .filter(item => item.draftId === draftId && item.isCurrent && !item.removedAt)
      .sort((left, right) => left.createdAt.localeCompare(right.createdAt) || left.id.localeCompare(right.id))
      .map(publicInputDraftAttachment)
  }
  private current(id: string, owner: string) {
    const draft = this.drafts.get(id)
    if (!draft || draft.ownerAuthUserId !== owner) return null
    draft.attachments = this.publicAttachments(id)
    return draft
  }
  private replay(action: string, key: string, owner: string, fingerprint: string) {
    const request = this.requests.get(`${action}:${key}`)
    if (!request) return null
    if (request.actorAuthUserId !== owner || request.fingerprint !== fingerprint) throw new HttpError(409, '幂等键已用于不同的草稿请求')
    const draft = this.current(request.draftId, owner)
    if (!draft) throw new HttpError(409, '幂等请求结果不可恢复')
    return { request, draft }
  }
  private record(action: string, key: string, actorAuthUserId: string, fingerprint: string, draftId: string, extra: Partial<MemoryRequest> = {}) {
    this.requests.set(`${action}:${key}`, { actorAuthUserId, fingerprint, draftId, ...extra })
  }

  async list(owner: string, filters: InputDraftListFilters = {}) {
    const matching = [...this.drafts.values()].filter(draft => draft.ownerAuthUserId === owner && (!filters.formKind || draft.formKind === filters.formKind) && (!filters.dealId || draft.dealId === filters.dealId))
    const recent = (statuses: InputDraftStatus[]) => matching
      .filter(draft => statuses.includes(draft.status))
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
      .slice(0, MAX_VISIBLE_INPUT_DRAFTS_PER_OWNER)
    return [...recent(['editing', 'submitting']), ...(filters.includeCompleted ? recent(['completed']) : [])]
      .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt))
      .map(draft => this.clone(this.current(draft.id, owner)!))
  }
  async get(id: string, owner: string, options: { includeArchived?: boolean } = {}) {
    const draft = this.current(id, owner)
    return draft && (options.includeArchived || draft.status !== 'archived') ? this.clone(draft) : null
  }
  async getAttachment(draftId: string, attachmentId: string, owner: string) {
    const item = this.attachments.get(attachmentId)
    return item && item.draftId === draftId && item.ownerAuthUserId === owner && item.isCurrent && !item.removedAt ? structuredClone(item) : null
  }
  async create(input: CreateInputDraftRecord, owner: string) {
    const previous = this.replay('create', input.idempotencyKey, owner, input.requestFingerprint)
    if (previous) return { draft: this.clone(previous.draft), replayed: true }
    const count = [...this.drafts.values()].filter(draft => draft.ownerAuthUserId === owner && ['editing', 'submitting'].includes(draft.status)).length
    if (count >= MAX_ACTIVE_INPUT_DRAFTS_PER_OWNER) throw new HttpError(409, `每位用户最多保留 ${MAX_ACTIVE_INPUT_DRAFTS_PER_OWNER} 份进行中草稿`)
    const now = new Date().toISOString()
    const draft: InputDraft = { id: randomUUID(), ownerAuthUserId: owner, formKind: input.formKind, dealId: input.dealId, targetId: input.targetId, schemaVersion: input.schemaVersion, version: 1, baseVersion: input.baseVersion, status: 'editing', fields: structuredClone(input.fields), attachments: [], completedResourceType: null, completedResourceId: null, createdAt: now, updatedAt: now }
    this.drafts.set(draft.id, draft)
    this.record('create', input.idempotencyKey, owner, input.requestFingerprint, draft.id)
    return { draft: this.clone(draft), replayed: false }
  }
  async update(id: string, input: UpdateInputDraftRecord, owner: string) {
    const action = `update:${id}`
    const previous = this.replay(action, input.idempotencyKey, owner, input.requestFingerprint)
    if (previous) return { draft: this.clone(previous.draft), replayed: true }
    const draft = this.current(id, owner)
    if (!draft) throw new HttpError(404, '草稿不存在或无权访问')
    assertEditable(draft, input.expectedVersion)
    Object.assign(draft, { dealId: input.dealId, targetId: input.targetId, baseVersion: input.baseVersion, fields: structuredClone(input.fields), version: draft.version + 1, updatedAt: new Date().toISOString() })
    this.record(action, input.idempotencyKey, owner, input.requestFingerprint, id)
    return { draft: this.clone(draft), replayed: false }
  }
  async archive(id: string, input: ArchiveInputDraftRecord, owner: string) {
    const action = `archive:${id}`
    const previous = this.replay(action, input.idempotencyKey, owner, input.requestFingerprint)
    if (previous) return { draft: this.clone(previous.draft), replayed: true }
    const draft = this.current(id, owner)
    if (!draft) throw new HttpError(404, '草稿不存在或无权访问')
    assertEditable(draft, input.expectedVersion)
    const discardedStorageKeys = [...this.attachments.values()]
      .filter(item => item.draftId === id && item.ownerAuthUserId === owner && item.isCurrent && !item.removedAt)
      .map(item => item.storageKey)
    for (const attachment of this.attachments.values()) {
      if (attachment.draftId === id && attachment.ownerAuthUserId === owner && attachment.isCurrent && !attachment.removedAt) {
        attachment.isCurrent = false
        attachment.removedAt = new Date().toISOString()
      }
    }
    Object.assign(draft, { status: 'archived' as const, version: draft.version + 1, updatedAt: new Date().toISOString() })
    draft.attachments = []
    this.record(action, input.idempotencyKey, owner, input.requestFingerprint, id)
    return { draft: this.clone(draft), replayed: false, discardedStorageKeys }
  }
  async addAttachment(id: string, input: AddInputDraftAttachmentRecord, owner: string) {
    const action = `attachment.add:${id}`
    const previous = this.replay(action, input.idempotencyKey, owner, input.requestFingerprint)
    if (previous?.request.attachmentId) return { draft: this.clone(previous.draft), attachment: structuredClone(this.attachments.get(previous.request.attachmentId)!), replayed: true }
    const draft = this.current(id, owner)
    if (!draft) throw new HttpError(404, '草稿不存在或无权访问')
    assertEditable(draft, input.expectedVersion)
    const total = [...this.attachments.values()].filter(item => item.ownerAuthUserId === owner && item.isCurrent && !item.removedAt).reduce((sum, item) => sum + item.byteSize, 0)
    if (total + input.byteSize > MAX_INPUT_DRAFT_ATTACHMENT_BYTES_PER_OWNER) throw new HttpError(413, '草稿附件总量不能超过 250 MiB')
    let rootAttachmentId: string | null = null
    let generation = 1
    const discardedStorageKeys: string[] = []
    if (input.replacesAttachmentId) {
      const replaced = this.attachments.get(input.replacesAttachmentId)
      if (!replaced || replaced.draftId !== id || replaced.ownerAuthUserId !== owner || !replaced.isCurrent || replaced.removedAt) throw new HttpError(409, '被替换的附件已变化，请重新加载')
      replaced.isCurrent = false
      replaced.removedAt = new Date().toISOString()
      discardedStorageKeys.push(replaced.storageKey)
      rootAttachmentId = replaced.rootAttachmentId
      generation = replaced.generation + 1
    }
    const attachmentId = randomUUID()
    const now = new Date().toISOString()
    const attachment: StoredInputDraftAttachment = { id: attachmentId, draftId: id, ownerAuthUserId: owner, rootAttachmentId: rootAttachmentId ?? attachmentId, generation, role: input.role, fileName: input.fileName, mimeType: input.mimeType, byteSize: input.byteSize, sha256: input.sha256, storageKey: input.storageKey, isCurrent: true, removedAt: null, createdAt: now }
    this.attachments.set(attachment.id, attachment)
    draft.version += 1
    draft.updatedAt = now
    draft.attachments = this.publicAttachments(id)
    this.record(action, input.idempotencyKey, owner, input.requestFingerprint, id, { attachmentId })
    return { draft: this.clone(draft), attachment: structuredClone(attachment), replayed: false, discardedStorageKeys }
  }
  async removeAttachment(id: string, input: RemoveInputDraftAttachmentRecord, owner: string) {
    const action = `attachment.remove:${id}:${input.attachmentId}`
    const previous = this.replay(action, input.idempotencyKey, owner, input.requestFingerprint)
    if (previous) return { draft: this.clone(previous.draft), replayed: true }
    const draft = this.current(id, owner)
    if (!draft) throw new HttpError(404, '草稿不存在或无权访问')
    assertEditable(draft, input.expectedVersion)
    const attachment = this.attachments.get(input.attachmentId)
    if (!attachment || attachment.draftId !== id || attachment.ownerAuthUserId !== owner || !attachment.isCurrent || attachment.removedAt) throw new HttpError(409, '附件已变化，请重新加载')
    attachment.isCurrent = false
    attachment.removedAt = new Date().toISOString()
    draft.version += 1
    draft.updatedAt = attachment.removedAt
    draft.attachments = this.publicAttachments(id)
    this.record(action, input.idempotencyKey, owner, input.requestFingerprint, id)
    return { draft: this.clone(draft), replayed: false, discardedStorageKeys: [attachment.storageKey] }
  }
  async submit(id: string, input: SubmitInputDraftRecord, owner: string, operation: Parameters<InputDraftRepository['submit']>[3]) {
    const action = `submit:${id}:${input.action}`
    const previous = this.replay(action, input.idempotencyKey, owner, input.requestFingerprint)
    if (previous?.request.resourceType && previous.request.resourceId) return { draft: this.clone(previous.draft), replayed: true, completedResourceType: previous.request.resourceType, completedResourceId: previous.request.resourceId }
    const draft = this.current(id, owner)
    if (!draft) throw new HttpError(404, '草稿不存在或无权访问')
    assertEditable(draft, input.expectedVersion)
    try {
      const attachments = [...this.attachments.values()].filter(item => item.draftId === id && item.ownerAuthUserId === owner && item.isCurrent && !item.removedAt).map(item => structuredClone(item))
      assertAllCurrentAttachmentsConsumed(attachments, input.consumedAttachmentIds)
      draft.status = 'submitting'
      const result = await operation({ draft: this.clone(draft), attachments })
      for (const attachmentId of input.consumedAttachmentIds) {
        const attachment = this.attachments.get(attachmentId)
        if (attachment?.draftId === id && attachment.ownerAuthUserId === owner && attachment.isCurrent && !attachment.removedAt) {
          attachment.isCurrent = false
          attachment.removedAt = new Date().toISOString()
        }
      }
      draft.status = 'completed'
      draft.version += 1
      draft.completedResourceType = result.resourceType
      draft.completedResourceId = result.resourceId
      draft.updatedAt = new Date().toISOString()
      draft.attachments = this.publicAttachments(id)
      this.record(action, input.idempotencyKey, owner, input.requestFingerprint, id, { resourceType: result.resourceType, resourceId: result.resourceId })
      return { draft: this.clone(draft), replayed: false, completedResourceType: result.resourceType, completedResourceId: result.resourceId }
    } catch (error) {
      draft.status = 'editing'
      throw error
    }
  }
}
