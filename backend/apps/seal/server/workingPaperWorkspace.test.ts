import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { basename, dirname, join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { PDFDocument } from 'pdf-lib'
import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from './createApp.js'
import { createRepository, type Repository, type SealActor } from './repository.js'
import { createTestServerRegistry } from './testServer.js'
import { isA4WorkingPaper, WORKING_PAPER_VERSION } from './workingPaper.js'

describe('Seal A4 workspace preparation', () => {
  const servers = createTestServerRegistry()
  const actor: SealActor = { authUserId: 'operator', username: 'operator', displayName: 'Operator' }
  let dir: string
  let repository: Repository
  let source: Buffer
  let caseId: string
  const oldWidth = 2092
  const oldHeight = 3358
  const size = 40 * 72 / 25.4

  function database(change: (db: DatabaseSync) => void) {
    const db = new DatabaseSync(join(dir, 'seal.sqlite'))
    try { change(db) } finally { db.close() }
  }

  function attachBatch(archiveStatus = 'active') {
    database((db) => {
      db.prepare(`insert into seal_feishu_approval_batches (id, connection_id, approval_code, instance_code, applicant_feishu_user_id, operator_auth_user_id, company_name, seal_reason, status, created_at, updated_at, archive_status) values ('batch', 'test', 'approval', 'instance', 'applicant', ?, 'Company', 'Fixture', 'imported', '', '', ?)`).run(actor.authUserId, archiveStatus)
      db.prepare(`update seal_cases set source = 'feishu', feishu_batch_id = 'batch' where id = ?`).run(caseId)
      db.prepare(`insert into seal_feishu_batch_items (batch_id, case_id, attachment_index, completion_status, completed_layers_revision, completed_at) values ('batch', ?, 0, 'completed', ?, '2026-09-30')`).run(caseId, repository.getCase(caseId)!.layersRevision)
    })
  }

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'seal-working-paper-'))
    repository = createRepository({ sqlitePath: join(dir, 'seal.sqlite'), storageDir: join(dir, 'files') })
    repository.provisionPlatformUserProfile(actor.authUserId, { username: actor.username, displayName: actor.displayName })
    const pdf = await PDFDocument.create()
    pdf.addPage([oldWidth, oldHeight])
    source = Buffer.from(await pdf.save())
    const draft = repository.createCase({ title: 'A4 test', sealReason: 'Synthetic fixture' }, actor)
    caseId = draft.id
    const path = repository.storagePath('normalized', '.pending-legacy.pdf')
    await mkdir(dirname(path), { recursive: true })
    await writeFile(path, source)
    repository.setSourceFile(caseId, { originalName: 'original.pdf', mimeType: 'application/pdf', buffer: source }, path, 1, actor)
    repository.setLayers(caseId, [{ id: 'legacy-date', type: 'date', pageIndex: 0, text: '2026-09-30', xRatio: 0.5, yRatio: 0.5, widthRatio: size / oldWidth, heightRatio: size / oldHeight, rotation: 0 }], actor)
    database((db) => db.prepare('update seal_cases set summary_json = ? where id = ?').run(JSON.stringify({ retained: 'business metadata' }), caseId))
  })

  afterEach(async () => {
    await servers.closeAll()
    repository.close()
    await rm(dir, { recursive: true, force: true })
  })

  it('prepares atomically, preserves original and prior working files, and is idempotent', async () => {
    const old = repository.getCase(caseId)!
    const app = await servers.listen(createApp(repository, { authOverride: actor }))
    const response = await request(app).post(`/api/cases/${caseId}/workspace`).expect(200)
    const prepared = repository.getCase(caseId)!
    expect(response.body.case.layersRevision).toBe(old.layersRevision + 1)
    expect(prepared.summaryJson).toEqual({ retained: 'business metadata', workingPaperVersion: WORKING_PAPER_VERSION, workingPaperResizedLayerIds: [] })
    expect(prepared.normalizedPdfPath).not.toBe(old.normalizedPdfPath)
    expect(await readFile(old.normalizedPdfPath)).toEqual(source)
    expect(await readFile(old.sourceFilePath)).toEqual(source)
    expect(await isA4WorkingPaper(await readFile(prepared.normalizedPdfPath))).toBe(true)
    const page = (await PDFDocument.load(await readFile(prepared.normalizedPdfPath))).getPage(0)
    expect(prepared.layers[0].widthRatio * page.getWidth()).toBeCloseTo(size, 7)
    expect(prepared.layers[0].heightRatio * page.getHeight()).toBeCloseTo(size, 7)
    await request(app).post(`/api/cases/${caseId}/workspace`).expect(200)
    expect(repository.getCase(caseId)).toEqual(prepared)
    expect(repository.listAuditLogs().filter((entry) => entry.action === 'a4_working_paper_prepared')).toHaveLength(1)
  })

  it('requires the prepared revision and rejects stale writes without replacing layers', async () => {
    const old = repository.getCase(caseId)!
    const prepared = await repository.prepareA4WorkingPaper(caseId, actor)
    const app = await servers.listen(createApp(repository, { authOverride: actor }))
    const path = `/api/cases/${caseId}/layers`
    await request(app).put(path).send({ layers: old.layers }).expect(409)
    await request(app).put(path).send({ layers: old.layers, expectedLayersRevision: old.layersRevision }).expect(409)
    const layers = prepared.layers.map((layer) => ({ ...layer, xRatio: 0.3 }))
    await request(app).put(path).send({ layers, expectedLayersRevision: prepared.layersRevision }).expect(200)
    await request(app).put(path).send({ layers: old.layers, expectedLayersRevision: prepared.layersRevision }).expect(409)
    await request(app).put(path).send({ layers, expectedLayersRevision: '2' }).expect(400)
    expect(repository.getCase(caseId)!.layers).toEqual(layers)
  })

  it('rolls back failed preview generation and leaves prior files and state intact', async () => {
    database((db) => db.prepare("update seal_cases set source = 'feishu' where id = ?").run(caseId))
    const old = repository.getCase(caseId)!
    await expect(repository.prepareA4WorkingPaper(caseId, actor, async () => { throw new Error('preview failure') })).rejects.toThrow('preview failure')
    expect(repository.getCase(caseId)).toEqual(old)
    expect(await readdir(repository.storagePath('normalized'))).toEqual([basename(repository.getCase(caseId)!.normalizedPdfPath)])
    expect(await readFile(old.normalizedPdfPath)).toEqual(source)
  })

  it('detects concurrent layer changes before publication and removes only new files', async () => {
    database((db) => db.prepare("update seal_cases set source = 'feishu' where id = ?").run(caseId))
    const old = repository.getCase(caseId)!
    let signal!: () => void
    let resume!: () => void
    const started = new Promise<void>((resolve) => { signal = resolve })
    const paused = new Promise<void>((resolve) => { resume = resolve })
    const preparation = repository.prepareA4WorkingPaper(caseId, actor, async (bytes) => { signal(); await paused; return bytes })
    await started
    database((db) => db.prepare('update seal_cases set layers_revision = layers_revision + 1 where id = ?').run(caseId))
    resume()
    await expect(preparation).rejects.toMatchObject({ status: 409 })
    expect(repository.getCase(caseId)!.normalizedPdfPath).toBe(old.normalizedPdfPath)
    expect(await readdir(repository.storagePath('normalized'))).toEqual([basename(repository.getCase(caseId)!.normalizedPdfPath)])
    expect(await readdir(repository.storagePath('preview'))).toEqual([])
  })

  it('serializes preparation of the same case and publishes once', async () => {
    database((db) => db.prepare("update seal_cases set source = 'feishu' where id = ?").run(caseId))
    const render = vi.fn(async (bytes: Buffer) => bytes)
    const [first, second] = await Promise.all([repository.prepareA4WorkingPaper(caseId, actor, render), repository.prepareA4WorkingPaper(caseId, actor, render)])
    expect(first).toEqual(second)
    expect(render).toHaveBeenCalledOnce()
  })

  it('invalidates completed attachments in the same publication transaction', async () => {
    attachBatch()
    const prepared = await repository.prepareA4WorkingPaper(caseId, actor, async (bytes) => bytes)
    database((db) => {
      expect(db.prepare('select completion_status, completed_layers_revision, completed_at from seal_feishu_batch_items where case_id = ?').get(caseId)).toMatchObject({ completion_status: 'pending', completed_layers_revision: 0, completed_at: '' })
    })
    expect(prepared.layersRevision).toBe(3)
  })

  it.each(['finalizing', 'archived'])('rejects preparation while batch is %s', async (status) => {
    attachBatch(status)
    const before = repository.getCase(caseId)!
    await expect(repository.prepareA4WorkingPaper(caseId, actor, async (bytes) => bytes)).rejects.toMatchObject({ status: 409 })
    expect(repository.getCase(caseId)).toEqual(before)
    expect(await readdir(repository.storagePath('normalized'))).toEqual([basename(repository.getCase(caseId)!.normalizedPdfPath)])
  })

  it('rejects completion and batch finalization of unprepared legacy layers', () => {
    attachBatch()
    const before = repository.getCase(caseId)!
    expect(() => repository.completeFeishuBatchItem('batch', caseId, before.layersRevision, actor)).toThrow('A4')
    expect(() => repository.claimFeishuBatchForFinalization('batch', actor)).toThrow('A4')
    expect(repository.getCase(caseId)).toEqual(before)
  })

  it('does not migrate a working document during PDF download', async () => {
    const before = repository.getCase(caseId)!
    const app = await servers.listen(createApp(repository, { authOverride: actor }))
    await request(app).get(`/api/cases/${caseId}/pdf`).expect(200)
    expect(repository.getCase(caseId)).toEqual(before)
    expect(await readFile(before.normalizedPdfPath)).toEqual(source)
  })

  it('does not reuse an old preview render after the workspace file switches', async () => {
    const oldPreview = repository.storagePath('preview', 'legacy-preview.pdf')
    await mkdir(dirname(oldPreview), { recursive: true })
    await writeFile(oldPreview, source)
    database((db) => db.prepare("update seal_cases set source = 'feishu', preview_pdf_path = ? where id = ?").run(oldPreview, caseId))
    let signal!: () => void
    let resume!: () => void
    const started = new Promise<void>((resolve) => { signal = resolve })
    const paused = new Promise<void>((resolve) => { resume = resolve })
    let renders = 0
    const app = await servers.listen(createApp(repository, {
      authOverride: actor,
      previewPdfRenderer: async (bytes) => {
        renders += 1
        if (renders === 1) { signal(); await paused }
        return bytes
      },
    }))
    const oldRequest = request(app).get(`/api/cases/${caseId}/pdf`).then((response) => response)
    await started
    await repository.prepareA4WorkingPaper(caseId, actor, async (bytes) => bytes)
    try {
      const response = await request(app).get(`/api/cases/${caseId}/pdf`).expect(200)
      expect(await isA4WorkingPaper(Buffer.from(response.body))).toBe(true)
      expect(renders).toBe(2)
    } finally {
      resume()
      await oldRequest
    }
    expect(await readFile(oldPreview)).toEqual(source)
  })

  it('rejects manual archive publication after layers change while rendering', async () => {
    const prepared = await repository.prepareA4WorkingPaper(caseId, actor)
    database((db) => db.prepare("update seal_cases set approval_proof_path = 'fixture-proof', status = 'ready' where id = ?").run(caseId))
    const app = await servers.listen(createApp(repository, {
      authOverride: actor,
      pdfRenderer: async () => {
        repository.setLayers(caseId, prepared.layers.map((layer) => ({ ...layer, xRatio: 0.3 })), actor, prepared.layersRevision)
        return Buffer.from('synthetic archive')
      },
    }))
    await request(app).post(`/api/cases/${caseId}/finalize`).expect(409)
    expect(repository.getCase(caseId)!.archivedPdfPath).toBe('')
    expect(await readdir(repository.storagePath('archive'))).toEqual([])
  })

  it.each([
    ['CAS skipped update', `create trigger reject_archive before update of status on seal_cases when new.status = 'archived' begin select raise(ignore); end`, 409],
    ['audit insert failure', `create trigger reject_archive_audit before insert on seal_audit_logs when new.action = 'case_finalized' begin select raise(abort, 'fixture audit failure'); end`, 500],
  ] as const)('rolls back archive status, index, audit and new files on %s', async (_name, trigger, status) => {
    await repository.prepareA4WorkingPaper(caseId, actor)
    database((db) => db.prepare("update seal_cases set approval_proof_path = 'fixture-proof', status = 'ready' where id = ?").run(caseId))
    const before = repository.getCase(caseId)!
    const audits = repository.listAuditLogs()
    let indexBefore: unknown
    database((db) => {
      indexBefore = db.prepare('select * from seal_cases_fts where case_id = ?').get(caseId)
      db.exec(trigger)
    })
    const app = await servers.listen(createApp(repository, { authOverride: actor, pdfRenderer: async () => Buffer.from('synthetic archive') }))
    await request(app).post(`/api/cases/${caseId}/finalize`).expect(status)
    expect(repository.getCase(caseId)).toEqual(before)
    expect(repository.listAuditLogs()).toEqual(audits)
    database((db) => expect(db.prepare('select * from seal_cases_fts where case_id = ?').get(caseId)).toEqual(indexBefore))
    expect(await readdir(repository.storagePath('archive'))).toEqual([])
  })

  it('publishes one archive when two requests render the same version concurrently', async () => {
    await repository.prepareA4WorkingPaper(caseId, actor)
    database((db) => db.prepare("update seal_cases set approval_proof_path = 'fixture-proof', status = 'ready' where id = ?").run(caseId))
    let signal!: () => void
    let resume!: () => void
    const started = new Promise<void>((resolve) => { signal = resolve })
    const paused = new Promise<void>((resolve) => { resume = resolve })
    let renders = 0
    const app = await servers.listen(createApp(repository, {
      authOverride: actor,
      pdfRenderer: async () => {
        const index = ++renders
        if (index === 1) { signal(); await paused }
        return Buffer.from(`synthetic archive ${index}`)
      },
    }))
    const first = request(app).post(`/api/cases/${caseId}/finalize`).then((response) => response)
    await started
    try {
      await request(app).post(`/api/cases/${caseId}/finalize`).expect(200)
    } finally { resume() }
    expect((await first).status).toBe(403)
    const archived = repository.getCase(caseId)!
    expect(archived.status).toBe('archived')
    expect(await readFile(archived.archivedPdfPath)).toEqual(Buffer.from('synthetic archive 2'))
    expect(await readdir(repository.storagePath('archive'))).toEqual([basename(archived.archivedPdfPath)])
    expect(repository.listAuditLogs().filter((entry) => entry.action === 'case_finalized')).toHaveLength(1)
  })

  it.each([[842, 595, 2], [595, 842, 3]])('replaces with %sx%s, %s pages and saves/reopens/exports only new layers', async (width, height, pageCount) => {
    const old = await repository.prepareA4WorkingPaper(caseId, actor)
    const oldWorkingBytes = await readFile(old.normalizedPdfPath)
    const oldPreview = repository.storagePath('preview', 'retained-preview.pdf')
    await mkdir(dirname(oldPreview), { recursive: true })
    await writeFile(oldPreview, source)
    database((db) => db.prepare("update seal_cases set approval_proof_path = 'fixture-proof', preview_pdf_path = ? where id = ?").run(oldPreview, caseId))
    const replacement = await PDFDocument.create()
    for (let index = 0; index < pageCount; index += 1) replacement.addPage([width, height])
    const replacementBytes = Buffer.from(await replacement.save())
    const app = await servers.listen(createApp(repository, { authOverride: actor }))
    const upload = await request(app).post(`/api/cases/${caseId}/source-file`).attach('file', replacementBytes, { filename: 'original.pdf', contentType: 'application/pdf' }).expect(200)
    const uploaded = repository.getCase(caseId)!
    expect(upload.body.case.layersRevision).toBe(old.layersRevision + 1)
    expect(upload.body.case.layers).toEqual([])
    expect(uploaded.pageCount).toBe(pageCount)
    expect(uploaded.previewPdfPath).toBe('')
    expect(uploaded.sourceFilePath).not.toBe(old.sourceFilePath)
    expect(uploaded.normalizedPdfPath).not.toBe(old.normalizedPdfPath)
    expect(await readFile(old.sourceFilePath)).toEqual(source)
    expect(await readFile(old.normalizedPdfPath)).toEqual(oldWorkingBytes)
    expect(await readFile(oldPreview)).toEqual(source)
    const pdf = await PDFDocument.load(await readFile(uploaded.normalizedPdfPath))
    const page = pdf.getPage(pageCount - 1)
    expect(page.getWidth() > page.getHeight()).toBe(width > height)
    await request(app).put(`/api/cases/${caseId}/layers`).send({ layers: old.layers, expectedLayersRevision: old.layersRevision }).expect(409)
    const layers = [{ ...old.layers[0], id: 'replacement-date', pageIndex: pageCount - 1, xRatio: 0.4, yRatio: 0.4, widthRatio: size / page.getWidth(), heightRatio: 20 / page.getHeight() }]
    await request(app).put(`/api/cases/${caseId}/layers`).send({ layers, expectedLayersRevision: upload.body.case.layersRevision }).expect(200)
    const reopened = await request(app).post(`/api/cases/${caseId}/workspace`).expect(200)
    expect(reopened.body.case.layers).toEqual(layers)
    expect(reopened.body.case.layers[0].widthRatio * page.getWidth()).toBeCloseTo(size, 7)
    await request(app).post(`/api/cases/${caseId}/finalize`).expect(200)
    const exported = await request(app).get(`/api/cases/${caseId}/sealed-pdf`).expect(200)
    const archive = await PDFDocument.load(Buffer.from(exported.body))
    expect(archive.getPageCount()).toBe(pageCount)
    expect(archive.getPage(pageCount - 1).getSize()).toEqual(page.getSize())
    expect(await readFile(old.normalizedPdfPath)).toEqual(oldWorkingBytes)
  })

  it('preserves layers on the first upload and returns its new revision for saving', async () => {
    const draft = repository.createCase({ title: 'New workflow', sealReason: 'Synthetic fixture' }, actor)
    const layers = [{ ...repository.getCase(caseId)!.layers[0], widthRatio: 0.2, heightRatio: 0.04 }]
    const placed = repository.setLayers(draft.id, layers, actor)
    const app = await servers.listen(createApp(repository, { authOverride: actor }))
    const upload = await request(app).post(`/api/cases/${draft.id}/source-file`).attach('file', source, { filename: 'new.pdf', contentType: 'application/pdf' }).expect(200)
    expect(upload.body.case.layers).toEqual(placed.layers)
    expect(upload.body.case.layersRevision).toBe(placed.layersRevision + 1)
    await request(app).put(`/api/cases/${draft.id}/layers`).send({ layers: placed.layers, expectedLayersRevision: upload.body.case.layersRevision }).expect(200)
  })

  it('records only physical size reductions in the workspace summary and audit', async () => {
    const old = repository.getCase(caseId)!
    repository.setLayers(caseId, [...old.layers, { ...old.layers[0], id: 'oversized', xRatio: 0.1, yRatio: 0.1, widthRatio: 0.8, heightRatio: 0.7 }], actor)
    const prepared = await repository.prepareA4WorkingPaper(caseId, actor)
    expect(prepared.summaryJson.workingPaperResizedLayerIds).toEqual(['oversized'])
    expect(repository.listAuditLogs().find((entry) => entry.action === 'a4_working_paper_prepared')!.detail).toMatchObject({ workingPaperResizedLayerIds: ['oversized'] })
    expect((await repository.prepareA4WorkingPaper(caseId, actor)).summaryJson.workingPaperResizedLayerIds).toEqual(['oversized'])
  })

  it('rolls back replacement publication and removes only its new files on a database failure', async () => {
    const old = repository.getCase(caseId)!
    const oldSource = await readFile(old.sourceFilePath)
    const normalizedBefore = await readdir(repository.storagePath('normalized'))
    const sourceBefore = await readdir(repository.storagePath('source'))
    database((db) => db.exec(`create trigger reject_replacement before update of source_file_path on seal_cases begin select raise(abort, 'fixture publication failure'); end`))
    const app = await servers.listen(createApp(repository, { authOverride: actor }))
    await request(app).post(`/api/cases/${caseId}/source-file`).attach('file', source, { filename: 'original.pdf', contentType: 'application/pdf' }).expect(500)
    expect(repository.getCase(caseId)).toEqual(old)
    expect(await readFile(old.sourceFilePath)).toEqual(oldSource)
    expect(await readdir(repository.storagePath('normalized'))).toEqual(normalizedBefore)
    expect(await readdir(repository.storagePath('source'))).toEqual(sourceBefore)
  })

  it('rejects source publication when layers changed while converting the upload', async () => {
    const old = repository.getCase(caseId)!
    const normalizedBefore = await readdir(repository.storagePath('normalized'))
    const sourceBefore = await readdir(repository.storagePath('source'))
    const changedLayers = old.layers.map((layer) => ({ ...layer, xRatio: 0.4 }))
    const app = await servers.listen(createApp(repository, {
      authOverride: actor,
      pdfConverter: async (bytes) => {
        repository.setLayers(caseId, changedLayers, actor, old.layersRevision)
        return bytes
      },
    }))
    await request(app).post(`/api/cases/${caseId}/source-file`).attach('file', source, { filename: 'replacement.pdf', contentType: 'application/pdf' }).expect(409)
    expect(repository.getCase(caseId)!.normalizedPdfPath).toBe(old.normalizedPdfPath)
    expect(repository.getCase(caseId)!.layers).toEqual(changedLayers)
    expect(await readdir(repository.storagePath('normalized'))).toEqual(normalizedBefore)
    expect(await readdir(repository.storagePath('source'))).toEqual(sourceBefore)
  })

  it.each(['archived', 'closed'])('never rewrites a %s case', async (status) => {
    database((db) => db.prepare('update seal_cases set status = ? where id = ?').run(status, caseId))
    const before = repository.getCase(caseId)!
    const app = await servers.listen(createApp(repository, { authOverride: actor }))
    await request(app).post(`/api/cases/${caseId}/workspace`).expect(403)
    expect(repository.getCase(caseId)).toEqual(before)
    expect(await readFile(before.normalizedPdfPath)).toEqual(source)
  })

  it('rejects unauthorized preparation', async () => {
    repository.provisionPlatformUserProfile('other', { username: 'other', displayName: 'Other' })
    const app = await servers.listen(createApp(repository, { authOverride: { authUserId: 'other', username: 'other', displayName: 'Other' } }))
    await request(app).post(`/api/cases/${caseId}/workspace`).expect(403)
  })
})
