import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, realpathSync, statSync, symlinkSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createBlankDraftValues } from '../../shared/draftModel.js'
import { resolveDocument } from '../../shared/documentResolver.js'
import type { BootstrapPayload, SignatureLayerState } from '../../shared/types.js'
import { fullDigest, insertDocumentEvidence, readDocumentEvidence } from '../documentEvidenceStorage.js'
import { createRepository, type DocumentExportEvidence, type Repository } from '../repository.js'
import { applyDocumentEvidenceBackfill, planDocumentEvidenceBackfill } from './documentEvidenceBackfill.js'
import { runEvidenceBackfillCli } from './documentEvidenceBackfillCli.js'

let directory: string, path: string, db: DatabaseSync, repository: Repository
const image = `data:image/PNG;base64,${'Aa/+'.repeat(12_000)}==`
const allow = () => {}

function evidence(exportId: string): DocumentExportEvidence {
  const user = repository.getUserByUsername('backfill-fixture')!
  const bootstrap: BootstrapPayload = {
    currentUser: user, masterData: { customers: [], serviceCompanies: [], upstreamCompanies: [], products: [], contracts: [], warehouses: [] },
    documentDefaults: { operatorName: user.name, operatorPhone: '' }, signingPresets: [],
  }
  const draft = createBlankDraftValues(bootstrap, new Date('2026-10-15T00:00:00Z'))
  const signatureLayers: SignatureLayerState = {
    pickup: [{ id: 'layer-unchanged', kind: 'stamp', name: 'Fixture stamp', imageUrl: image, x: 12.5, y: -3, width: 48, height: 48, rotation: 17 }],
    delivery: [],
  }
  return { exportId, actorUserId: user.id, requestFingerprint: `fixture-${exportId}`, draft, signatureLayers,
    resolved: resolveDocument(bootstrap, draft, signatureLayers), folioSnapshots: [], serviceCompanyLabels: { unchanged: 'Exact label 中文' },
    createdAt: '2026-10-15T00:00:00.000Z' }
}

function seed(id: string, deduplicate = false) {
  const value = evidence(id)
  db.exec('begin immediate')
  try { insertDocumentEvidence(db, value, deduplicate); db.exec('commit') } catch (error) { db.exec('rollback'); throw error }
  repository.recordDocumentExportFile({ exportId: id, side: 'pickup', deliveryIndex: null, filename: `${id}.pdf`, byteLength: 123,
    sha256: `frozen-raw-pdf-${id}`, createdAt: value.createdAt })
  return value
}

function read(value: DocumentExportEvidence, connection = db) {
  return readDocumentEvidence(connection, value.exportId, { actorUserId: value.actorUserId, requestFingerprint: value.requestFingerprint, assertCurrentAccess: allow })
}

beforeEach(async () => {
  directory = realpathSync(await mkdtemp(join(tmpdir(), 'formdesk-backfill-')))
  path = join(directory, 'formdesk.sqlite')
  repository = createRepository({ sqlitePath: path, evidenceDeduplicationEnabled: false, initialPasswordProvider: name => `FixtureOnly-${name}-Password!` })
  repository.createUser({ username: 'backfill-fixture', name: 'Local backfill fixture', role: 'admin' })
  db = new DatabaseSync(path)
})

afterEach(async () => {
  vi.restoreAllMocks()
  db.close()
  repository.close()
  await rm(directory, { recursive: true, force: true })
})

describe('explicit document evidence backfill', () => {
  it('defaults to a read-only plan and never creates a missing database or initializes another schema', async () => {
    seed('legacy-a')
    const raw = db.prepare('select * from document_export_evidence').all()
    const before = planDocumentEvidenceBackfill(path)
    expect(before).toMatchObject({ mode: 'dry-run', totalEvidence: 1, legacyEvidence: 1, format1Evidence: 0, uniqueImages: 1 })
    expect(before.imageReferences).toBeGreaterThan(1)
    expect(await runEvidenceBackfillCli(['--database', path])).toEqual(before)
    expect(db.prepare('select * from document_export_evidence').all()).toEqual(raw)
    expect(() => planDocumentEvidenceBackfill(join(directory, 'missing.sqlite'))).toThrow()
    expect(existsSync(join(directory, 'missing.sqlite'))).toBe(false)
    const foreignPath = join(directory, 'other.sqlite')
    const foreign = new DatabaseSync(foreignPath)
    foreign.exec('create table unrelated (id text)')
    foreign.close()
    expect(() => planDocumentEvidenceBackfill(foreignPath)).toThrow('FORMDESK_SCHEMA_NOT_READY')
    const check = new DatabaseSync(foreignPath, { readOnly: true })
    expect(check.prepare("select name from sqlite_schema where type = 'table'").all()).toEqual([{ name: 'unrelated' }])
    check.close()
  })

  it('backs up the entire WAL database, preserves exact evidence/business/PDF fields, and is idempotent', async () => {
    const a = seed('legacy-a'), b = seed('legacy-b'), current = seed('current-c', true)
    const originalFormat1 = db.prepare('select * from document_export_evidence where export_id = ?').get(current.exportId)
    const rawDraft = ` \n${JSON.stringify(a.draft, null, 2)}\n `
    db.prepare('update document_export_evidence set draft_json = ? where export_id = ?').run(rawDraft, a.exportId)
    const pdfRows = db.prepare('select * from document_export_file_evidence order by export_id').all()
    const before = planDocumentEvidenceBackfill(path)
    const result = await applyDocumentEvidenceBackfill(path, before, join(directory, 'backup'))
    expect(result.converted).toBe(2)
    expect(result.after).toMatchObject({ legacyEvidence: 0, format1Evidence: 3, semanticSha256: before.semanticSha256, protectedSha256: before.protectedSha256 })
    for (const value of [a, b, current]) {
      expect(read(value)).toEqual(value)
      expect(db.prepare('select decoded_sha from document_export_evidence where export_id = ?').get(value.exportId)?.decoded_sha).toBe(fullDigest(value))
    }
    expect(db.prepare('select draft_json from document_export_evidence where export_id = ?').get(a.exportId)?.draft_json).toBe(rawDraft)
    expect(db.prepare('select * from document_export_evidence where export_id = ?').get(current.exportId)).toEqual(originalFormat1)
    expect(db.prepare('select * from document_export_file_evidence order by export_id').all()).toEqual(pdfRows)
    expect(db.prepare('select count(*) as n from document_export_image_assets').get()?.n).toBe(1)
    expect(statSync(join(directory, 'backup')).mode & 0o777).toBe(0o700)
    expect(statSync(result.backupPath).mode & 0o777).toBe(0o600)
    const restored = new DatabaseSync(result.backupPath, { readOnly: true })
    try {
      expect(restored.prepare('pragma integrity_check').get()?.integrity_check).toBe('ok')
      expect(restored.prepare('pragma foreign_key_check').all()).toEqual([])
      for (const value of [a, b, current]) expect(read(value, restored)).toEqual(value)
      expect(restored.prepare('select * from document_export_file_evidence order by export_id').all()).toEqual(pdfRows)
      expect(restored.prepare('select storage_format from document_export_evidence where export_id = ?').get(a.exportId)?.storage_format).toBe(0)
    } finally { restored.close() }
    const secondPlan = planDocumentEvidenceBackfill(path)
    const again = await applyDocumentEvidenceBackfill(path, secondPlan, join(directory, 'second-backup'))
    expect(again.converted).toBe(0)
    expect(again.after.snapshotSha256).toBe(secondPlan.snapshotSha256)
    expect(again.after.storage).toHaveProperty('reusableBytes')
    expect(again.after.storage).toHaveProperty('mainFileBytes')
    // Feature setting remains off: subsequent ordinary writes are still legacy.
    const next = evidence('new-default-off')
    repository.createDocumentExportEvidence(next, allow)
    expect(db.prepare('select storage_format from document_export_evidence where export_id = ?').get(next.exportId)?.storage_format).toBe(0)
  })

  it.each(['totalEvidence', 'legacyEvidence', 'databaseId', 'snapshotSha256'] as const)('rejects a stale or wrong %s before creating a backup or writing', async field => {
    seed('legacy-a')
    const before = planDocumentEvidenceBackfill(path)
    const expected = { ...before, [field]: typeof before[field] === 'number' ? 999 : '0'.repeat(64) }
    await expect(applyDocumentEvidenceBackfill(path, expected, join(directory, 'backup'))).rejects.toThrow('DATABASE_DRIFT')
    expect(existsSync(join(directory, 'backup'))).toBe(false)
    expect(planDocumentEvidenceBackfill(path).snapshotSha256).toBe(before.snapshotSha256)
  })

  it.each(['existing', 'symlink'] as const)('refuses an %s backup directory without touching original data', async kind => {
    seed('legacy-a')
    const before = planDocumentEvidenceBackfill(path)
    const destination = join(directory, 'backup')
    if (kind === 'existing') mkdirSync(destination)
    else symlinkSync(directory, destination)
    await expect(applyDocumentEvidenceBackfill(path, before, destination)).rejects.toThrow()
    expect(planDocumentEvidenceBackfill(path).snapshotSha256).toBe(before.snapshotSha256)
  })

  it.each(['legacy-json', 'format1-digest', 'asset-collision'] as const)('refuses damaged %s before any mutation', async kind => {
    seed('legacy-a')
    if (kind === 'legacy-json') db.exec("pragma ignore_check_constraints = on; update document_export_evidence set resolved_json = '{'")
    if (kind === 'format1-digest') {
      seed('current-b', true)
      db.exec("update document_export_evidence set decoded_sha = 'bad' where storage_format = 1")
    }
    if (kind === 'asset-collision') db.prepare('insert into document_export_image_assets values (?, ?)').run('0'.repeat(64), image)
    expect(() => planDocumentEvidenceBackfill(path)).toThrow()
    expect(db.prepare('select count(*) as n from document_export_evidence where storage_format = 0').get()?.n).toBe(1)
  })

  it.each(['abort', 'decode-change', 'business-change', 'existing-format1-change'] as const)('rolls back the entire batch and inserted assets/links after %s', async fault => {
    const a = seed('legacy-a'), b = seed('legacy-b')
    if (fault === 'existing-format1-change') seed('current-c', true)
    const action = fault === 'abort' ? "select raise(abort, 'fixture failure');"
      : fault === 'decode-change' ? "update document_export_evidence set resolved_json = '{}' where export_id = new.export_id;"
        : fault === 'business-change' ? "update users set name = 'unexpected change' where id = new.actor_user_id;"
          : "update document_export_evidence set image_refs_json = ' ' || image_refs_json where export_id = 'current-c';"
    db.exec(`create trigger fixture_failure after update of storage_format on document_export_evidence
      when new.export_id = 'legacy-b' begin ${action} end`)
    const before = planDocumentEvidenceBackfill(path)
    await expect(applyDocumentEvidenceBackfill(path, before, join(directory, 'backup'))).rejects.toThrow()
    expect(planDocumentEvidenceBackfill(path).snapshotSha256).toBe(before.snapshotSha256)
    expect(read(a)).toEqual(a)
    expect(read(b)).toEqual(b)
    expect(db.prepare('select count(*) as n from document_export_image_assets').get()?.n).toBe(fault === 'existing-format1-change' ? 1 : 0)
    expect(db.prepare('select count(*) as n from document_export_image_links').get()?.n).toBe(fault === 'existing-format1-change' ? 1 : 0)
    expect(planDocumentEvidenceBackfill(join(directory, 'backup/before.sqlite')).snapshotSha256).toBe(before.snapshotSha256)
  })

  it('rejects a real second-connection write between online backup and the locked transaction', async () => {
    const value = seed('legacy-a')
    const before = planDocumentEvidenceBackfill(path)
    const originalExec = DatabaseSync.prototype.exec
    const spy = vi.spyOn(DatabaseSync.prototype, 'exec').mockImplementation(function (this: DatabaseSync, sql: string) {
      if (sql === 'begin immediate') db.prepare('update users set name = ? where id = ?').run('Concurrent operator change', value.actorUserId)
      return originalExec.call(this, sql)
    })
    await expect(applyDocumentEvidenceBackfill(path, before, join(directory, 'backup'))).rejects.toThrow('DATABASE_DRIFT')
    spy.mockRestore()
    expect(read(value)).toEqual(value)
    expect(db.prepare('select storage_format from document_export_evidence').get()?.storage_format).toBe(0)
    expect(planDocumentEvidenceBackfill(join(directory, 'backup/before.sqlite')).snapshotSha256).toBe(before.snapshotSha256)
  })

  it('runs the real CLI with explicit dry-run/apply arguments and emits no evidence or image contents', async () => {
    seed('legacy-a')
    const cli = join(dirname(fileURLToPath(import.meta.url)), 'documentEvidenceBackfillCli.ts')
    const run = (...args: string[]) => JSON.parse(execFileSync(process.execPath, ['--import', 'tsx', cli, ...args], { encoding: 'utf8', timeout: 30_000 }))
    const plan = run('--database', path)
    expect(plan.mode).toBe('dry-run')
    expect(JSON.stringify(plan)).not.toContain(image)
    expect(JSON.stringify(plan)).not.toContain('Local backfill fixture')
    const result = run('--database', path, '--apply', '--expect-database-id', plan.databaseId, '--expect-snapshot', plan.snapshotSha256,
      '--expect-total', String(plan.totalEvidence), '--expect-legacy', String(plan.legacyEvidence), '--backup-directory', join(directory, 'cli-backup'))
    expect(result.converted).toBe(1)
    expect(JSON.stringify(result)).not.toContain(image)
    expect(readFileSync(result.backupPath).subarray(0, 15).toString()).toBe('SQLite format 3')
    await expect(runEvidenceBackfillCli(['--apply', '--database', path])).rejects.toThrow('APPLY_REQUIRES_ALL_EXPECTATIONS_AND_BACKUP')
    await expect(runEvidenceBackfillCli([])).rejects.toThrow('EXPLICIT_DATABASE_REQUIRED')
  })
})
