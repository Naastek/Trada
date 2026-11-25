import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { backup, DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createBlankDraftValues } from '../shared/draftModel'
import { resolveDocument } from '../shared/documentResolver'
import type { BootstrapPayload, SignatureLayerState } from '../shared/types'
import { HttpError } from './httpError'
import { createRepository, type DocumentEvidenceAccess, type DocumentExportEvidence, type Repository } from './repository'

const image = 'data:image/png;base64,aW1hZ2U='
const allow = () => {}
let directory: string
let sqlitePath: string
let db: DatabaseSync
let repository: Repository
const extraRepositories: Repository[] = []

function open(enabled = true, path = sqlitePath) {
  return createRepository({ sqlitePath: path, evidenceDeduplicationEnabled: enabled, initialPasswordProvider: name => `TestOnly-${name}-Password!` })
}

function evidence(exportId = 'evidence-test-batch-0001', imageUrl = image): DocumentExportEvidence {
  const user = repository.getUserByUsername('evidence-fixture')!
  const bootstrap: BootstrapPayload = {
    currentUser: user,
    masterData: { customers: [], serviceCompanies: [], upstreamCompanies: [], products: [], contracts: [], warehouses: [] },
    documentDefaults: { operatorName: user.name, operatorPhone: '' },
    signingPresets: [],
  }
  const draft = createBlankDraftValues(bootstrap, new Date('2026-10-15T00:00:00Z'))
  const signatureLayers: SignatureLayerState = {
    pickup: [{ id: 'image-fixture', kind: 'stamp', name: 'Synthetic stamp', imageUrl, x: 12.5, y: -3, width: 48, height: 48, rotation: 17 }],
    delivery: [],
  }
  return {
    exportId, actorUserId: user.id, requestFingerprint: 'fixture-request-fingerprint', draft, signatureLayers,
    resolved: resolveDocument(bootstrap, draft, signatureLayers), folioSnapshots: [], serviceCompanyLabels: {},
    createdAt: '2026-10-15T00:00:00.000Z',
  }
}

function access(input: DocumentExportEvidence, assertCurrentAccess = allow): DocumentEvidenceAccess {
  return { actorUserId: input.actorUserId, requestFingerprint: input.requestFingerprint, assertCurrentAccess }
}

function counts() {
  return ['document_export_evidence', 'document_export_image_assets', 'document_export_image_links', 'document_export_file_evidence']
    .map(table => Number((db.prepare(`select count(*) as total from ${table}`).get() as { total: number }).total))
}

beforeEach(async () => {
  directory = await mkdtemp(join(tmpdir(), 'formdesk-evidence-'))
  sqlitePath = join(directory, 'fixture.sqlite')
  repository = open()
  repository.createUser({ username: 'evidence-fixture', name: 'Synthetic evidence user', role: 'admin' })
  db = new DatabaseSync(sqlitePath)
})

afterEach(async () => {
  vi.restoreAllMocks()
  for (const extra of extraRepositories.splice(0)) extra.close()
  db.close()
  repository.close()
  await rm(directory, { recursive: true, force: true })
})

describe('document evidence repository', () => {
  it('deduplicates exact images across exports and keeps evidence immutable on retries', () => {
    const first = evidence()
    expect(repository.createDocumentExportEvidence(first, allow)).toEqual({ evidence: first, created: true })
    const retry = { ...first, createdAt: '2026-10-16T00:00:00Z', resolved: { ...first.resolved, deliveryDocuments: [] } }
    expect(repository.createDocumentExportEvidence(retry, allow)).toEqual({ evidence: first, created: false })
    const next = evidence('evidence-test-batch-0002')
    repository.createDocumentExportEvidence(next, allow)
    expect(counts()).toEqual([2, 1, 2, 0])
    const stored = db.prepare('select signature_layers_json, resolved_json, storage_format from document_export_evidence').all()
    expect(stored.every(row => row.storage_format === 1)).toBe(true)
    expect(JSON.stringify(stored)).not.toContain(image)
    expect(repository.getDocumentExportEvidence(first.exportId, access(first))).toEqual(first)
    expect(repository.getDocumentExportEvidence(next.exportId, access(next))).toEqual(next)
    repository.createDocumentExportEvidence(evidence('evidence-test-batch-0003', `${image}new`), allow)
    expect(counts()).toEqual([3, 2, 3, 0])
    expect(() => db.prepare('update document_export_image_assets set data_url = ?').run('changed')).toThrow(/IMMUTABLE/)
  })

  it('adds the schema idempotently without rewriting legacy JSON, then reads both formats with new writes disabled', () => {
    repository.close()
    repository = open(false)
    const legacy = evidence('evidence-legacy-batch-01')
    repository.createDocumentExportEvidence(legacy, allow)
    const legacyColumns = 'export_id, actor_user_id, request_fingerprint, draft_json, signature_layers_json, resolved_json, folio_snapshots_json, service_company_labels_json, created_at'
    const original = db.prepare(`select ${legacyColumns} from document_export_evidence`).get()
    expect(db.prepare('select storage_format from document_export_evidence').get()?.storage_format).toBe(0)
    repository.close()
    // Reconstruct the pre-change schema in this synthetic, task-owned database.
    db.exec(`drop table document_export_image_links; drop table document_export_image_assets;
      alter table document_export_evidence drop column storage_format;
      alter table document_export_evidence drop column image_refs_json;
      alter table document_export_evidence drop column decoded_sha;`)
    repository = open()
    const current = evidence('evidence-current-batch-01')
    repository.createDocumentExportEvidence(current, allow)
    repository.close()
    repository = open(false)
    expect(db.prepare(`select ${legacyColumns} from document_export_evidence where export_id = ?`).get(legacy.exportId)).toEqual(original)
    expect(repository.getDocumentExportEvidence(legacy.exportId, access(legacy))).toEqual(legacy)
    expect(repository.getDocumentExportEvidence(current.exportId, access(current))).toEqual(current)
    const subsequent = evidence('evidence-disabled-batch-01')
    repository.createDocumentExportEvidence(subsequent, allow)
    expect(db.prepare('select storage_format from document_export_evidence where export_id = ?').get(subsequent.exportId)?.storage_format).toBe(0)
    expect(counts()).toEqual([3, 1, 1, 0])
  })

  it.each(['actor', 'fingerprint', 'revoked'] as const)('checks %s before loading payload or assets on both read and duplicate create', reason => {
    const input = evidence()
    repository.createDocumentExportEvidence(input, allow)
    const denied = { ...input, ...(reason === 'actor' ? { actorUserId: 'other-user' } : reason === 'fingerprint' ? { requestFingerprint: 'other-request' } : {}) }
    const authorize = vi.fn(() => { if (reason === 'revoked') throw new HttpError(403, 'revoked') })
    const prepare = vi.spyOn(DatabaseSync.prototype, 'prepare')
    expect(() => repository.getDocumentExportEvidence(input.exportId, access(denied, authorize))).toThrow()
    expect(() => repository.createDocumentExportEvidence(denied, authorize)).toThrow()
    const selects = prepare.mock.calls.map(([sql]) => sql).filter(sql => /^select/i.test(sql.trim()))
    expect(selects).toHaveLength(2)
    expect(selects.every(sql => sql.includes('draft_json') && !sql.includes('resolved_json') && !sql.includes('image_assets'))).toBe(true)
    expect(authorize).toHaveBeenCalledTimes(reason === 'revoked' ? 2 : 0)
  })

  it('rechecks access before creating any new rows', () => {
    expect(() => repository.createDocumentExportEvidence(evidence(), () => { throw new HttpError(403, 'revoked during rendering') })).toThrow(/revoked/)
    expect(counts()).toEqual([0, 0, 0, 0])
  })

  it.each(['document_export_image_assets', 'document_export_evidence', 'document_export_image_links'])('rolls back every inserted row when %s fails', table => {
    db.exec(`create trigger fixture_failure before insert on ${table} begin select raise(abort, 'fixture failure'); end;`)
    expect(() => repository.createDocumentExportEvidence(evidence(), allow)).toThrow(/fixture failure/)
    expect(counts()).toEqual([0, 0, 0, 0])
    db.exec('drop trigger fixture_failure')
    expect(repository.createDocumentExportEvidence(evidence(), allow).created).toBe(true)
  })

  it('rejects an existing digest with different bytes without leaving evidence', () => {
    const first = evidence()
    repository.createDocumentExportEvidence(first, allow)
    db.exec("drop trigger document_export_images_immutable; update document_export_image_assets set data_url = 'changed';")
    expect(() => repository.createDocumentExportEvidence(evidence('evidence-collision-0002'), allow)).toThrow(/证据不完整/)
    expect(counts()).toEqual([1, 1, 1, 0])
  }, 15_000)

  it('handles a second SQLite writer with explicit busy failure and an idempotent retry', () => {
    const second = open()
    extraRepositories.push(second)
    db.exec('begin immediate')
    try {
      expect(() => second.createDocumentExportEvidence(evidence(), allow)).toThrow(/locked|busy/i)
    } finally {
      db.exec('rollback')
    }
    const first = evidence()
    expect(repository.createDocumentExportEvidence(first, allow).created).toBe(true)
    expect(second.createDocumentExportEvidence(first, allow)).toEqual({ evidence: first, created: false })
    expect(counts()).toEqual([1, 1, 1, 0])
  }, 15_000)

  it.each([
    "update document_export_evidence set storage_format = 0",
    "update document_export_evidence set decoded_sha = 'bad'",
    "update document_export_evidence set image_refs_json = '[]'",
    "update document_export_evidence set image_refs_json = 'null'",
    "update document_export_evidence set image_refs_json = '[null]'",
    "update document_export_evidence set folio_snapshots_json = '[{}]'",
    "update document_export_evidence set draft_json = '{}'",
    "delete from document_export_image_links",
    "pragma foreign_keys = off; insert into document_export_image_links select export_id, 'missing-extra' from document_export_evidence",
    "pragma foreign_keys = off; delete from document_export_image_assets",
    "drop trigger document_export_images_immutable; update document_export_image_assets set data_url = 'changed'",
    "pragma ignore_check_constraints = on; update document_export_evidence set storage_format = 99",
    "insert into document_export_image_assets values ('extra', 'data:image/png;base64,extra'); insert into document_export_image_links select export_id, 'extra' from document_export_evidence",
  ])('fails closed for damaged evidence: %s', damage => {
    const input = evidence()
    repository.createDocumentExportEvidence(input, allow)
    db.exec(damage)
    expect(() => repository.getDocumentExportEvidence(input.exportId, access(input))).toThrow(/证据不完整/)
  })

  it('keeps raw PDF hashes, byte lengths and filenames strict', () => {
    const input = evidence()
    repository.createDocumentExportEvidence(input, allow)
    const file = { exportId: input.exportId, side: 'pickup' as const, deliveryIndex: null, filename: 'synthetic.pdf', byteLength: 100, sha256: 'raw-pdf-sha', createdAt: input.createdAt }
    repository.recordDocumentExportFile(file)
    repository.recordDocumentExportFile(file)
    for (const change of [{ sha256: 'other-raw-sha' }, { byteLength: 101 }, { filename: 'changed.pdf' }]) {
      expect(() => repository.recordDocumentExportFile({ ...file, ...change })).toThrow()
    }
    expect(counts()).toEqual([1, 1, 1, 1])
  })

  it('restores a complete online SQLite backup containing old/new evidence and concurrent writes', async () => {
    const legacyWriter = open(false)
    extraRepositories.push(legacyWriter)
    const legacy = evidence('evidence-backup-legacy-01')
    const current = evidence('evidence-backup-current-01')
    legacyWriter.createDocumentExportEvidence(legacy, allow)
    repository.createDocumentExportEvidence(current, allow)
    const file = { exportId: current.exportId, side: 'pickup' as const, deliveryIndex: null, filename: 'backup-fixture.pdf', byteLength: 123, sha256: 'backup-raw-sha', createdAt: current.createdAt }
    repository.recordDocumentExportFile(file)
    const restoredPath = join(directory, 'restored.sqlite')
    // Same online SQLite backup primitive used by create-deploy-backups.mjs.
    const concurrent = evidence('evidence-backup-concurrent-01')
    let concurrentWritten = false
    // Node 22.16 may reject a busy first step before progress is initialized
    // (nodejs/node#66760). Write while an already-started backup still has pages.
    await backup(db, restoredPath, { rate: 1, progress: ({ remainingPages }) => {
      if (!concurrentWritten && remainingPages > 0) {
        concurrentWritten = true
        repository.createDocumentExportEvidence(concurrent, allow)
      }
    } })
    expect(concurrentWritten).toBe(true)
    const restored = open(false, restoredPath)
    extraRepositories.push(restored)
    for (const input of [legacy, current]) expect(restored.getDocumentExportEvidence(input.exportId, access(input))).toEqual(input)
    const maybeConcurrent = restored.getDocumentExportEvidence(concurrent.exportId, access(concurrent))
    if (maybeConcurrent) expect(maybeConcurrent).toEqual(concurrent)
    const check = new DatabaseSync(restoredPath)
    try {
      expect(check.prepare('pragma integrity_check').get()?.integrity_check).toBe('ok')
      expect(check.prepare('pragma foreign_key_check').all()).toEqual([])
      expect(check.prepare('select filename, byte_length, sha256 from document_export_file_evidence').get()).toEqual({ filename: file.filename, byte_length: file.byteLength, sha256: file.sha256 })
      expect(check.prepare('select count(*) as total from document_export_image_links').get()?.total).toBe(maybeConcurrent ? 2 : 1)
      check.exec('pragma foreign_keys = off; delete from document_export_image_assets')
      expect(() => restored.getDocumentExportEvidence(current.exportId, access(current))).toThrow(/证据不完整/)
    } finally {
      check.close()
    }
  })
})
