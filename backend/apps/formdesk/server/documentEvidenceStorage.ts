import type { DatabaseSync } from 'node:sqlite'
import type { DocumentExportEvidence, DocumentEvidenceAccess } from './repository.js'
import { decodeDocumentImages, encodeDocumentImages, evidenceDigest } from './documentEvidenceCodec.js'
import { HttpError } from './httpError.js'

export function ensureDocumentEvidenceStorage(db: DatabaseSync): void {
  const columns = new Set((db.prepare('pragma table_info(document_export_evidence)').all() as Array<{ name: string }>).map(row => row.name))
  // Additive and repeatable: existing evidence remains format 0, with its JSON
  // and file evidence untouched. No backfill or image rewrite runs at startup.
  if (!columns.has('storage_format')) {
    db.exec('alter table document_export_evidence add column storage_format integer not null default 0 check(storage_format in (0, 1))')
  }
  if (!columns.has('image_refs_json')) db.exec('alter table document_export_evidence add column image_refs_json text')
  if (!columns.has('decoded_sha')) db.exec('alter table document_export_evidence add column decoded_sha text')
  db.exec(`
    create table if not exists document_export_image_assets (
      digest text primary key, data_url text not null
    );
    create table if not exists document_export_image_links (
      export_id text not null references document_export_evidence(export_id) on delete cascade,
      digest text not null references document_export_image_assets(digest),
      primary key(export_id, digest)
    );
  `)
  db.exec(`
    create trigger if not exists document_export_images_immutable
      before update on document_export_image_assets
      begin select raise(abort, 'IMMUTABLE_DOCUMENT_IMAGE'); end;
  `)
}

export function fullDigest(evidence: DocumentExportEvidence): string {
  return evidenceDigest(JSON.stringify({
    exportId: evidence.exportId,
    actorUserId: evidence.actorUserId,
    requestFingerprint: evidence.requestFingerprint,
    draft: evidence.draft,
    signatureLayers: evidence.signatureLayers,
    resolved: evidence.resolved,
    folioSnapshots: evidence.folioSnapshots,
    serviceCompanyLabels: evidence.serviceCompanyLabels,
    createdAt: evidence.createdAt,
  }))
}

export function readDocumentEvidence(db: DatabaseSync, exportId: string, access: DocumentEvidenceAccess): DocumentExportEvidence | undefined {
  const header = db.prepare(`select actor_user_id as actorUserId, request_fingerprint as requestFingerprint,
    draft_json as draft, storage_format as format from document_export_evidence where export_id = ?`).get(exportId) as {
      actorUserId: string; requestFingerprint: string; draft: string; format: number
    } | undefined
  if (!header) return undefined
  if (header.actorUserId !== access.actorUserId || header.requestFingerprint !== access.requestFingerprint) {
    throw new HttpError(409, '导出批次已用于其它制单内容，请重新导出')
  }
  let draft: DocumentExportEvidence['draft']
  try {
    draft = JSON.parse(header.draft)
    if (!draft || typeof draft !== 'object' || Array.isArray(draft)
      || (['customerId', 'serviceCompanyId', 'productId'] as const).some(key => typeof draft[key] !== 'string')
      || (['pickupServiceCompanyId', 'deliveryServiceCompanyId'] as const).some(key => draft[key] !== undefined && typeof draft[key] !== 'string')
      || !Array.isArray(draft.lineItems)
      || draft.lineItems.some(item => !item || typeof item !== 'object' || Array.isArray(item) || typeof item.productId !== 'string')) {
      throw new Error('Invalid authorization draft')
    }
    if (header.format !== 0 && header.format !== 1) throw new Error('Unsupported evidence format')
  } catch {
    throw new HttpError(409, '导出证据不完整，请重新导出')
  }
  access.assertCurrentAccess(draft)
  // No rendering payload or assets are read until all access checks above pass.
  const row = db.prepare(`select signature_layers_json as signatureLayers, resolved_json as resolved,
    folio_snapshots_json as folioSnapshots, service_company_labels_json as serviceCompanyLabels,
    created_at as createdAt, image_refs_json as refs, decoded_sha as decodedSha
    from document_export_evidence where export_id = ?`).get(exportId) as {
      signatureLayers: string; resolved: string; folioSnapshots: string; serviceCompanyLabels: string
      createdAt: string; refs: string | null; decodedSha: string | null
    }
  try {
    let payload = { signatureLayers: JSON.parse(row.signatureLayers), resolved: JSON.parse(row.resolved) }
    if (header.format === 0 && (row.refs !== null || row.decodedSha !== null
      || db.prepare('select 1 from document_export_image_links where export_id = ? limit 1').get(exportId))) {
      throw new Error('Inconsistent legacy evidence format')
    }
    if (header.format === 1) {
      if (!row.refs || !row.decodedSha || !/^[a-f0-9]{64}$/.test(row.decodedSha)) throw new Error('Missing evidence metadata')
      const refs: unknown = JSON.parse(row.refs)
      const assets = db.prepare(`select links.digest, assets.data_url as dataUrl
        from document_export_image_links links left join document_export_image_assets assets using(digest)
        where links.export_id = ?`).all(exportId) as Array<{ digest: string; dataUrl: string | null }>
      const images = new Map(assets.map(asset => [asset.digest, asset.dataUrl]))
      if (!Array.isArray(refs) || new Set(refs.map(ref => ref?.digest)).size !== images.size) throw new Error('Invalid evidence asset links')
      payload = decodeDocumentImages(payload, refs, digest => images.get(digest) ?? undefined)
    }
    const evidence: DocumentExportEvidence = {
      exportId, actorUserId: header.actorUserId, requestFingerprint: header.requestFingerprint,
      draft, ...payload, folioSnapshots: JSON.parse(row.folioSnapshots),
      serviceCompanyLabels: JSON.parse(row.serviceCompanyLabels), createdAt: row.createdAt,
    }
    if (header.format === 1 && fullDigest(evidence) !== row.decodedSha) throw new Error('Evidence integrity failure')
    return evidence
  } catch {
    throw new HttpError(409, '导出证据不完整，请重新导出')
  }
}

export function insertDocumentEvidence(db: DatabaseSync, input: DocumentExportEvidence, deduplicate: boolean): void {
  // Caller owns BEGIN IMMEDIATE and rollback, including all assets and links.
  const encoded = deduplicate ? encodeDocumentImages({ signatureLayers: input.signatureLayers, resolved: input.resolved }) : undefined
  for (const [digest, dataUrl] of encoded?.images ?? []) {
    db.prepare('insert into document_export_image_assets(digest, data_url) values(?, ?) on conflict do nothing').run(digest, dataUrl)
    const stored = db.prepare('select data_url as dataUrl from document_export_image_assets where digest = ?').get(digest) as { dataUrl: string }
    if (stored.dataUrl !== dataUrl) throw new HttpError(409, '导出证据不完整，请重新导出')
  }
  db.prepare(`insert into document_export_evidence(
    export_id, actor_user_id, request_fingerprint, draft_json, signature_layers_json, resolved_json,
    folio_snapshots_json, service_company_labels_json, created_at, storage_format, image_refs_json, decoded_sha
  ) values(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(
    input.exportId, input.actorUserId, input.requestFingerprint, JSON.stringify(input.draft),
    JSON.stringify(encoded?.value.signatureLayers ?? input.signatureLayers), JSON.stringify(encoded?.value.resolved ?? input.resolved),
    JSON.stringify(input.folioSnapshots), JSON.stringify(input.serviceCompanyLabels), input.createdAt,
    encoded ? 1 : 0, encoded ? JSON.stringify(encoded.refs) : null, encoded ? fullDigest(input) : null,
  )
  for (const digest of encoded?.images.keys() ?? []) {
    db.prepare('insert into document_export_image_links(export_id, digest) values(?, ?)').run(input.exportId, digest)
  }
}
