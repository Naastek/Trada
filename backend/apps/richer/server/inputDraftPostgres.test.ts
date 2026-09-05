import { fileURLToPath } from 'node:url'
import { randomUUID } from 'node:crypto'

import { drizzle } from 'drizzle-orm/node-postgres'
import { migrate } from 'drizzle-orm/node-postgres/migrator'
import pg from 'pg'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { inputDraftFingerprint } from './inputDrafts.js'
import { PostgresInputDraftRepository } from './inputDraftRepository.js'

const databaseUrl = process.env.RICHER_TEST_DATABASE_URL?.trim()
const testDatabaseName = databaseUrl ? new URL(databaseUrl).pathname.replace(/^\//, '') : ''
const enabled = Boolean(databaseUrl && testDatabaseName.toLowerCase().includes('richer_test'))

describe.skipIf(!enabled)('Richer PostgreSQL input drafts', () => {
  const pool = new pg.Pool({ connectionString: databaseUrl })
  beforeAll(async () => {
    await migrate(drizzle(pool), { migrationsFolder: fileURLToPath(new URL('../drizzle', import.meta.url)) })
  })
  afterAll(async () => { await pool.end() })

  it('persists drafts and attachment generations across repository instances with optimistic conflicts', async () => {
    const owner = `draft-pg-${randomUUID()}`
    const repository = new PostgresInputDraftRepository(pool)
    const createInput = {
      formKind: 'legal_contract' as const, dealId: null, targetId: null, schemaVersion: 1, baseVersion: null,
      fields: { workflowKind: 'legalContract', contractNumber: '' }, idempotencyKey: randomUUID(), requestFingerprint: inputDraftFingerprint({ request: 'create' }),
    }
    const created = await repository.create(createInput, owner)
    expect((await new PostgresInputDraftRepository(pool).get(created.draft.id, owner))?.fields).toEqual(createInput.fields)

    const firstStorageKey = `test/${randomUUID()}`
    const attachment = await repository.addAttachment(created.draft.id, {
      expectedVersion: 1, idempotencyKey: randomUUID(), requestFingerprint: inputDraftFingerprint({ request: 'attachment-1' }),
      fileName: '合同.pdf', mimeType: 'application/pdf', byteSize: 8, sha256: 'a'.repeat(64), storageKey: firstStorageKey,
      role: 'main_contract', replacesAttachmentId: null,
    }, owner)
    expect(attachment).toMatchObject({ draft: { version: 2 }, attachment: { generation: 1 } })

    const secondStorageKey = `test/${randomUUID()}`
    const replaced = await repository.addAttachment(created.draft.id, {
      expectedVersion: 2, idempotencyKey: randomUUID(), requestFingerprint: inputDraftFingerprint({ request: 'attachment-2' }),
      fileName: '合同-v2.pdf', mimeType: 'application/pdf', byteSize: 9, sha256: 'b'.repeat(64), storageKey: secondStorageKey,
      role: 'main_contract', replacesAttachmentId: attachment.attachment.id,
    }, owner)
    expect(replaced.attachment).toMatchObject({ rootAttachmentId: attachment.attachment.rootAttachmentId, generation: 2 })
    expect((await new PostgresInputDraftRepository(pool).get(created.draft.id, owner))?.attachments).toEqual([
      expect.objectContaining({ id: replaced.attachment.id, generation: 2 }),
    ])
    expect((await pool.query<{ storage_key: string }>('select storage_key from document_cleanup_jobs where storage_key=$1', [firstStorageKey])).rows).toEqual([{ storage_key: firstStorageKey }])

    await expect(repository.update(created.draft.id, {
      expectedVersion: 2, dealId: null, targetId: null, baseVersion: null, fields: {}, idempotencyKey: randomUUID(), requestFingerprint: inputDraftFingerprint({ request: 'stale' }),
    }, owner)).rejects.toMatchObject({ status: 409 })

    const archiveInput = { expectedVersion: 3, idempotencyKey: randomUUID(), requestFingerprint: inputDraftFingerprint({ request: 'archive' }) }
    const archived = await repository.archive(created.draft.id, archiveInput, owner)
    const replayedArchive = await repository.archive(created.draft.id, archiveInput, owner)
    expect(archived).toMatchObject({ draft: { status: 'archived', attachments: [] }, discardedStorageKeys: [secondStorageKey] })
    expect(replayedArchive).toMatchObject({ replayed: true, draft: { status: 'archived' } })
    expect((await pool.query<{ storage_key: string }>('select storage_key from document_cleanup_jobs where storage_key=any($1::text[]) order by storage_key', [[firstStorageKey, secondStorageKey]])).rows.map(row => row.storage_key).sort()).toEqual([firstStorageKey, secondStorageKey].sort())
  })

  it('commits result and completion together, replays once, and rolls back a failed callback', async () => {
    const owner = `draft-submit-pg-${randomUUID()}`
    const repository = new PostgresInputDraftRepository(pool)
    const create = async (suffix: string) => repository.create({
      formKind: 'trade_deal', dealId: null, targetId: null, schemaVersion: 1, baseVersion: null,
      fields: { workflowKind: 'deal' }, idempotencyKey: randomUUID(), requestFingerprint: inputDraftFingerprint({ suffix }),
    }, owner)
    const successful = await create('success')
    const key = randomUUID()
    let calls = 0
    const operation = async ({ transactionClient }: { transactionClient?: pg.PoolClient }) => {
      calls += 1
      expect(transactionClient).toBeDefined()
      return { resourceType: 'test_resource', resourceId: randomUUID() }
    }
    const input = { expectedVersion: 1, action: 'test', consumedAttachmentIds: [], idempotencyKey: key, requestFingerprint: inputDraftFingerprint({ key }) }
    const completed = await repository.submit(successful.draft.id, input, owner, operation)
    const replayed = await new PostgresInputDraftRepository(pool).submit(successful.draft.id, input, owner, operation)
    expect(completed).toMatchObject({ draft: { status: 'completed', version: 2 }, replayed: false })
    expect(replayed).toMatchObject({ draft: { status: 'completed', version: 2 }, replayed: true, completedResourceId: completed.completedResourceId })
    expect(calls).toBe(1)

    const failing = await create('failure')
    await expect(repository.submit(failing.draft.id, {
      expectedVersion: 1, action: 'test', consumedAttachmentIds: [], idempotencyKey: randomUUID(), requestFingerprint: inputDraftFingerprint({ failing: true }),
    }, owner, async ({ transactionClient }) => {
      await transactionClient!.query('insert into audit_events(id,action,actor_auth_user_id,target_type,target_id,reason) values($1,$2,$3,$4,$5,$6)', [randomUUID(), 'draft.test.rollback', owner, 'draft', failing.draft.id, 'controlled'])
      throw new Error('expected rollback')
    })).rejects.toThrow('expected rollback')
    expect(await new PostgresInputDraftRepository(pool).get(failing.draft.id, owner)).toMatchObject({ status: 'editing', version: 1 })
    expect(Number((await pool.query<{ count: string }>("select count(*) count from audit_events where action='draft.test.rollback' and target_id=$1", [failing.draft.id])).rows[0]?.count)).toBe(0)
  })

  it('retries concurrent serialization failures into one idempotent update and submit result', async () => {
    const owner = `draft-concurrent-pg-${randomUUID()}`
    const firstRepository = new PostgresInputDraftRepository(pool)
    const secondRepository = new PostgresInputDraftRepository(pool)
    const updateDraft = await firstRepository.create({
      formKind: 'trade_deal', dealId: null, targetId: null, schemaVersion: 1, baseVersion: null,
      fields: { workflowKind: 'deal' }, idempotencyKey: randomUUID(), requestFingerprint: inputDraftFingerprint({ request: 'concurrent-update-create' }),
    }, owner)
    const updateInput = {
      expectedVersion: 1, dealId: null, targetId: null, baseVersion: null, fields: { workflowKind: 'deal', notes: '并发保存' },
      idempotencyKey: randomUUID(), requestFingerprint: inputDraftFingerprint({ request: 'concurrent-update' }),
    }
    const updates = await Promise.all([
      firstRepository.update(updateDraft.draft.id, updateInput, owner),
      secondRepository.update(updateDraft.draft.id, updateInput, owner),
    ])
    expect(updates.map(result => result.replayed).sort()).toEqual([false, true])
    expect(updates.every(result => result.draft.version === 2)).toBe(true)

    const submitDraft = await firstRepository.create({
      formKind: 'trade_deal', dealId: null, targetId: null, schemaVersion: 1, baseVersion: null,
      fields: { workflowKind: 'deal' }, idempotencyKey: randomUUID(), requestFingerprint: inputDraftFingerprint({ request: 'concurrent-submit-create' }),
    }, owner)
    const submitInput = {
      expectedVersion: 1, action: 'test', consumedAttachmentIds: [], idempotencyKey: randomUUID(), requestFingerprint: inputDraftFingerprint({ request: 'concurrent-submit' }),
    }
    const resourceId = randomUUID()
    const operation = async ({ transactionClient }: { transactionClient?: pg.PoolClient }) => {
      await transactionClient!.query(
        'insert into audit_events(id,action,actor_auth_user_id,target_type,target_id,reason) values($1,$2,$3,$4,$5,$6)',
        [randomUUID(), 'draft.test.concurrent_submit', owner, 'draft', submitDraft.draft.id, 'controlled'],
      )
      return { resourceType: 'test_resource', resourceId }
    }
    const submissions = await Promise.all([
      firstRepository.submit(submitDraft.draft.id, submitInput, owner, operation),
      secondRepository.submit(submitDraft.draft.id, submitInput, owner, operation),
    ])
    expect(submissions.map(result => result.replayed).sort()).toEqual([false, true])
    expect(new Set(submissions.map(result => result.completedResourceId))).toEqual(new Set([resourceId]))
    expect(Number((await pool.query<{ count: string }>("select count(*) count from audit_events where action='draft.test.concurrent_submit' and target_id=$1", [submitDraft.draft.id])).rows[0]?.count)).toBe(1)
  })

  it('transfers a consumed attachment only after its formal document is present in the same transaction', async () => {
    const owner = `draft-transfer-pg-${randomUUID()}`
    const repository = new PostgresInputDraftRepository(pool)
    const created = await repository.create({
      formKind: 'attachment_note', dealId: null, targetId: null, schemaVersion: 1, baseVersion: null,
      fields: {}, idempotencyKey: randomUUID(), requestFingerprint: inputDraftFingerprint({ request: 'transfer-create' }),
    }, owner)
    const storageKey = `test/${randomUUID()}`
    const attached = await repository.addAttachment(created.draft.id, {
      expectedVersion: 1, idempotencyKey: randomUUID(), requestFingerprint: inputDraftFingerprint({ request: 'transfer-attachment' }),
      fileName: '正式资料.pdf', mimeType: 'application/pdf', byteSize: 8, sha256: 'c'.repeat(64), storageKey,
      role: 'supporting', replacesAttachmentId: null,
    }, owner)
    const result = await repository.submit(created.draft.id, {
      expectedVersion: 2, action: 'attach_documents', consumedAttachmentIds: [attached.attachment.id],
      idempotencyKey: randomUUID(), requestFingerprint: inputDraftFingerprint({ request: 'transfer-submit' }),
    }, owner, async ({ transactionClient }) => {
      const documentId = randomUUID()
      await transactionClient!.query(
        'insert into documents(id,file_name,mime_type,byte_size,sha256,storage_key,owner_auth_user_id) values($1,$2,$3,$4,$5,$6,$7)',
        [documentId, '正式资料.pdf', 'application/pdf', 8, 'c'.repeat(64), storageKey, owner],
      )
      return { resourceType: 'document', resourceId: documentId }
    })
    expect(result).toMatchObject({ draft: { status: 'completed', attachments: [] } })
    expect(await repository.getAttachment(created.draft.id, attached.attachment.id, owner)).toBeNull()
    expect(Number((await pool.query<{ count: string }>('select count(*) count from document_cleanup_jobs where storage_key=$1', [storageKey])).rows[0]?.count)).toBe(0)

    const unlinked = await repository.create({
      formKind: 'attachment_note', dealId: null, targetId: null, schemaVersion: 1, baseVersion: null,
      fields: {}, idempotencyKey: randomUUID(), requestFingerprint: inputDraftFingerprint({ request: 'unlinked-create' }),
    }, owner)
    const unlinkedAttachment = await repository.addAttachment(unlinked.draft.id, {
      expectedVersion: 1, idempotencyKey: randomUUID(), requestFingerprint: inputDraftFingerprint({ request: 'unlinked-attachment' }),
      fileName: '未关联.pdf', mimeType: 'application/pdf', byteSize: 8, sha256: 'd'.repeat(64), storageKey: `test/${randomUUID()}`,
      role: 'supporting', replacesAttachmentId: null,
    }, owner)
    await expect(repository.submit(unlinked.draft.id, {
      expectedVersion: 2, action: 'attach_documents', consumedAttachmentIds: [unlinkedAttachment.attachment.id],
      idempotencyKey: randomUUID(), requestFingerprint: inputDraftFingerprint({ request: 'unlinked-submit' }),
    }, owner, async () => ({ resourceType: 'document', resourceId: randomUUID() }))).rejects.toMatchObject({ status: 409 })
    expect(await repository.get(unlinked.draft.id, owner)).toMatchObject({ status: 'editing', version: 2, attachments: [expect.objectContaining({ id: unlinkedAttachment.attachment.id })] })
  })
})
