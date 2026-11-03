import { createHash } from 'node:crypto'
import { closeSync, lstatSync, mkdirSync, openSync, realpathSync, statSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { backup, DatabaseSync } from 'node:sqlite'
import { isDeepStrictEqual } from 'node:util'
import { decodeDocumentImages, encodeDocumentImages, evidenceDigest } from '../documentEvidenceCodec.js'
import { fullDigest, readDocumentEvidence } from '../documentEvidenceStorage.js'
import type { DocumentExportEvidence } from '../repositoryContracts.js'

export class EvidenceBackfillError extends Error {
  constructor(public readonly code: string) { super(code) }
}

function fail(code: string): never { throw new EvidenceBackfillError(code) }
const quote = (name: string) => `"${name.replaceAll('"', '""')}"`
const transformedTables = new Set(['document_export_evidence', 'document_export_image_assets', 'document_export_image_links'])

export interface BackfillExpectation {
  databaseId: string
  snapshotSha256: string
  totalEvidence: number
  legacyEvidence: number
}

type Header = { export_id: string; actor_user_id: string; request_fingerprint: string; storage_format: number }

function databaseIdentity(path: string) {
  if (!isAbsolute(path) || resolve(path) !== path || realpathSync(path) !== path || !lstatSync(path).isFile()) fail('DATABASE_MUST_BE_CANONICAL_REGULAR_FILE')
  const info = statSync(path, { bigint: true })
  return evidenceDigest(JSON.stringify({ path, device: String(info.dev), inode: String(info.ino) }))
}

function openDatabase(path: string, readOnly: boolean) {
  databaseIdentity(path) // Never let DatabaseSync create a missing database.
  const db = new DatabaseSync(path, { readOnly })
  db.exec('pragma foreign_keys = on; pragma busy_timeout = 5000')
  return db
}

function validateDatabase(db: DatabaseSync) {
  try {
    // Do not import createRepository: this operator-only tool must not migrate,
    // seed, enable new writes or otherwise initialize an arbitrary database.
    for (const table of [...transformedTables, 'document_export_file_evidence', 'users']) {
      if (db.prepare('select type from sqlite_schema where name = ?').get(table)?.type !== 'table') fail('FORMDESK_SCHEMA_NOT_READY')
    }
    db.prepare(`select export_id, actor_user_id, request_fingerprint, draft_json, signature_layers_json,
      resolved_json, folio_snapshots_json, service_company_labels_json, created_at,
      storage_format, image_refs_json, decoded_sha from document_export_evidence limit 0`).all()
    if (db.prepare('pragma integrity_check').get()?.integrity_check !== 'ok' || db.prepare('pragma foreign_key_check').all().length !== 0) fail('DATABASE_INTEGRITY_FAILED')
  } catch (error) {
    if (error instanceof EvidenceBackfillError) throw error
    fail('FORMDESK_SCHEMA_NOT_READY')
  }
}

function headers(db: DatabaseSync): Header[] {
  return db.prepare(`select export_id, actor_user_id, request_fingerprint, storage_format
    from document_export_evidence order by export_id`).all() as Header[]
}

function readEvidence(db: DatabaseSync, row: Header): DocumentExportEvidence {
  try {
    const evidence = readDocumentEvidence(db, row.export_id, {
      actorUserId: row.actor_user_id, requestFingerprint: row.request_fingerprint,
      // Explicit local database operator, not an HTTP/user access bypass.
      assertCurrentAccess: () => {},
    })
    if (!evidence) fail('EVIDENCE_MISSING')
    return evidence
  } catch { fail('EVIDENCE_INVALID') }
}

function databaseDigest(db: DatabaseSync, protectedOnly = false) {
  const hash = createHash('sha256')
  const schema = db.prepare('select type, name, tbl_name, sql from sqlite_schema order by type, name').all()
  hash.update(JSON.stringify(schema))
  const tables = db.prepare("select name from sqlite_schema where type = 'table' order by name").all() as Array<{ name: string }>
  for (const { name } of tables) {
    if (protectedOnly && transformedTables.has(name)) continue
    hash.update(JSON.stringify(name))
    // Full table scans have deterministic row order within the pinned SQLite
    // snapshot. Stream rows so historical image JSON is not retained as a batch.
    for (const row of db.prepare(`select * from ${quote(name)}`).iterate()) hash.update(`${JSON.stringify(row)}\n`)
  }
  if (protectedOnly) {
    const changed = new Set(['signature_layers_json', 'resolved_json', 'storage_format', 'image_refs_json', 'decoded_sha'])
    const columns = (db.prepare('pragma table_info(document_export_evidence)').all() as Array<{ name: string }>)
      .map(column => column.name).filter(name => !changed.has(name)).map(quote)
    for (const row of db.prepare(`select ${columns.join(', ')} from document_export_evidence order by export_id`).iterate()) hash.update(`${JSON.stringify(row)}\n`)
  }
  return hash.digest('hex')
}

function storageStats(db: DatabaseSync, path: string) {
  const scalar = (pragma: string) => Number(Object.values(db.prepare(`pragma ${pragma}`).get()!)[0])
  const pageSize = scalar('page_size'), pageCount = scalar('page_count'), freePages = scalar('freelist_count')
  let walFileBytes = 0
  try { walFileBytes = statSync(`${path}-wal`).size } catch { /* A non-WAL database has no WAL file. */ }
  return { pageSize, pageCount, freePages, reusableBytes: freePages * pageSize, mainFileBytes: statSync(path).size, walFileBytes }
}

function inspect(db: DatabaseSync, path: string) {
  validateDatabase(db)
  const rows = headers(db)
  const semantic = createHash('sha256')
  const images = new Map<string, number>()
  let imageReferences = 0, referencedImageBytes = 0
  for (const row of rows) {
    const evidence = readEvidence(db, row) // Also validates every existing format 1 row.
    semantic.update(`${fullDigest(evidence)}\n`)
    const encoded = encodeDocumentImages({ signatureLayers: evidence.signatureLayers, resolved: evidence.resolved })
    const decoded = decodeDocumentImages(encoded.value, encoded.refs, digest => encoded.images.get(digest))
    if (!isDeepStrictEqual(decoded, { signatureLayers: evidence.signatureLayers, resolved: evidence.resolved })) fail('ROUND_TRIP_MISMATCH')
    for (const [digest, dataUrl] of encoded.images) images.set(digest, Buffer.byteLength(dataUrl))
    imageReferences += encoded.refs.length
    for (const ref of encoded.refs) referencedImageBytes += images.get(ref.digest)!
  }
  // Validate even unreferenced existing assets; do not silently retain collisions.
  for (const asset of db.prepare('select digest, data_url from document_export_image_assets').iterate()) {
    if (typeof asset.data_url !== 'string' || !asset.data_url.startsWith('data:image/') || evidenceDigest(asset.data_url) !== asset.digest) fail('IMAGE_ASSET_INVALID')
  }
  return {
    database: path, databaseId: databaseIdentity(path),
    snapshotSha256: databaseDigest(db), protectedSha256: databaseDigest(db, true),
    semanticSha256: semantic.digest('hex'), totalEvidence: rows.length,
    legacyEvidence: rows.filter(row => row.storage_format === 0).length,
    format1Evidence: rows.filter(row => row.storage_format === 1).length,
    imageReferences, uniqueImages: images.size, referencedImageBytes,
    uniqueImageBytes: [...images.values()].reduce((sum, value) => sum + value, 0),
    storage: storageStats(db, path),
  }
}

export function planDocumentEvidenceBackfill(path: string) {
  const db = openDatabase(path, true)
  try {
    db.exec('begin')
    const result = inspect(db, path)
    db.exec('commit')
    return { mode: 'dry-run' as const, ...result }
  } finally { db.close() }
}

function requireExpected(actual: ReturnType<typeof inspect>, expected: BackfillExpectation, identity = true) {
  if ((identity && actual.databaseId !== expected.databaseId)
    || actual.snapshotSha256 !== expected.snapshotSha256 || actual.totalEvidence !== expected.totalEvidence
    || actual.legacyEvidence !== expected.legacyEvidence) fail('DATABASE_DRIFT')
}

function backupTarget(directory: string) {
  if (!isAbsolute(directory) || resolve(directory) !== directory || realpathSync(dirname(directory)) !== dirname(directory)) fail('BACKUP_DIRECTORY_MUST_BE_CANONICAL')
  // Exclusive directory creation also rejects existing directories and symlinks.
  mkdirSync(directory, { mode: 0o700 })
  const path = join(directory, 'before.sqlite')
  closeSync(openSync(path, 'wx', 0o600))
  return path
}

export async function applyDocumentEvidenceBackfill(path: string, expected: BackfillExpectation, backupDirectory: string) {
  if (!/^[a-f0-9]{64}$/.test(expected.databaseId) || !/^[a-f0-9]{64}$/.test(expected.snapshotSha256)
    || !Number.isSafeInteger(expected.totalEvidence) || expected.totalEvidence < 0
    || !Number.isSafeInteger(expected.legacyEvidence) || expected.legacyEvidence < 0) fail('INVALID_EXPECTATION')
  const before = planDocumentEvidenceBackfill(path)
  requireExpected(before, expected)
  const backupPath = backupTarget(backupDirectory)
  const source = openDatabase(path, true)
  try { await backup(source, backupPath) } finally { source.close() }
  const saved = planDocumentEvidenceBackfill(backupPath)
  requireExpected(saved, expected, false)
  if (saved.semanticSha256 !== before.semanticSha256 || saved.protectedSha256 !== before.protectedSha256) fail('BACKUP_VERIFICATION_FAILED')

  const db = openDatabase(path, false)
  try {
    db.exec('begin immediate')
    let after: ReturnType<typeof inspect>
    try {
      const locked = inspect(db, path)
      requireExpected(locked, expected)
      const existingRows = new Map<string, string>()
      for (const row of db.prepare('select * from document_export_evidence where storage_format = 1').iterate()) {
        existingRows.set(String(row.export_id), evidenceDigest(JSON.stringify(row)))
      }
      const existingAssets = db.prepare('select digest from document_export_image_assets').all() as Array<{ digest: string }>
      for (const row of headers(db).filter(row => row.storage_format === 0)) {
        const original = readEvidence(db, row)
        const encoded = encodeDocumentImages({ signatureLayers: original.signatureLayers, resolved: original.resolved })
        for (const [digest, dataUrl] of encoded.images) {
          db.prepare('insert into document_export_image_assets(digest, data_url) values (?, ?) on conflict do nothing').run(digest, dataUrl)
          if (db.prepare('select data_url from document_export_image_assets where digest = ?').get(digest)?.data_url !== dataUrl) fail('IMAGE_ASSET_CONFLICT')
          db.prepare('insert into document_export_image_links(export_id, digest) values (?, ?)').run(row.export_id, digest)
        }
        const updated = db.prepare(`update document_export_evidence set signature_layers_json = ?, resolved_json = ?,
          storage_format = 1, image_refs_json = ?, decoded_sha = ? where export_id = ? and storage_format = 0`).run(
          JSON.stringify(encoded.value.signatureLayers), JSON.stringify(encoded.value.resolved), JSON.stringify(encoded.refs), fullDigest(original), row.export_id)
        if (updated.changes !== 1) fail('EVIDENCE_WRITE_CONFLICT')
        const decoded = readEvidence(db, { ...row, storage_format: 1 })
        if (!isDeepStrictEqual(original, decoded) || fullDigest(original) !== fullDigest(decoded)) fail('ROUND_TRIP_MISMATCH')
      }
      after = inspect(db, path)
      if (after.totalEvidence !== before.totalEvidence || after.legacyEvidence !== 0
        || after.semanticSha256 !== before.semanticSha256 || after.protectedSha256 !== before.protectedSha256
        || after.databaseId !== expected.databaseId) fail('POST_BACKFILL_VERIFICATION_FAILED')
      for (const [id, digest] of existingRows) {
        if (evidenceDigest(JSON.stringify(db.prepare('select * from document_export_evidence where export_id = ?').get(id))) !== digest) fail('EXISTING_FORMAT1_CHANGED')
      }
      for (const { digest } of existingAssets) {
        if (!db.prepare('select 1 from document_export_image_assets where digest = ?').get(digest)) fail('EXISTING_IMAGE_REMOVED')
      }
      db.exec('commit')
    } catch (error) {
      try { db.exec('rollback') } catch { /* Some SQLite failures already roll back the transaction. */ }
      throw error
    }
    // Commit has succeeded. A reporting failure must not pretend rollback ran.
    try { after.storage = storageStats(db, path) } catch { fail('COMMITTED_STORAGE_STATS_UNAVAILABLE') }
    return { mode: 'apply' as const, converted: before.legacyEvidence, backupPath,
      backupSnapshotSha256: saved.snapshotSha256, before, after }
  } finally { db.close() }
}
