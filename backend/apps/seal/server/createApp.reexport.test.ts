import { readFile } from 'node:fs/promises'
import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { PDFDocument } from 'pdf-lib'
import { createSealApiFixture } from '../tests/fixtures/createAppTestFixture.js'

type SealApiFixture = ReturnType<typeof createSealApiFixture>
let fixture: SealApiFixture
let repository: SealApiFixture['repository']
let pngBytes: SealApiFixture['pngBytes']
let createTestApp: SealApiFixture['createTestApp']

async function makePdf(labelBytes: string) {
  const pdf = await PDFDocument.create()
  const page = pdf.addPage([595.28, 841.89])
  page.drawText(labelBytes, { x: 40, y: 760, size: 12 })
  return Buffer.from(await pdf.save())
}

describe('Seal archived case re-edit and re-export', () => {
  beforeEach(async () => {
    fixture = createSealApiFixture()
    await fixture.setup()
    repository = fixture.repository
    pngBytes = fixture.pngBytes
    createTestApp = fixture.createTestApp
  })

  afterEach(async () => {
    await fixture.cleanup()
  })

  async function createArchivedManualCase(
    agent: ReturnType<typeof request.agent>,
    title: string,
    pdfBytes: Buffer,
    archivedAt?: string,
  ) {
    const created = await agent
      .post('/api/cases')
      .send({ title, sealReason: `${title}事由` })
      .expect(201)
    const caseId = created.body.case.id as string

    await agent
      .post(`/api/cases/${caseId}/approval-proof`)
      .attach('file', pngBytes, { contentType: 'image/png', filename: 'oa.png' })
      .expect(200)

    await agent
      .post(`/api/cases/${caseId}/source-file`)
      .attach('file', pdfBytes, { contentType: 'application/pdf', filename: `${title}.pdf` })
      .expect(200)

    const current = repository.getCase(caseId)!
    await agent
      .put(`/api/cases/${caseId}/layers`)
      .send({
        expectedLayersRevision: current.layersRevision,
        layers: [
          {
            id: `date-${caseId}`,
            type: 'date',
            pageIndex: 0,
            text: '2026/11/28',
            xRatio: 0.2,
            yRatio: 0.2,
            widthRatio: 0.18,
            heightRatio: 0.04,
            rotation: 0,
          },
        ],
      })
      .expect(200)

    const finalized = await agent.post(`/api/cases/${caseId}/finalize`).expect(200)
    if (archivedAt) {
      repository.sqliteDb!
        .prepare('update seal_cases set archived_at = ?, updated_at = ? where id = ?')
        .run(archivedAt, archivedAt, caseId)
    }
    return finalized.body.case.id as string
  }

  it('allows only the owner to re-edit and re-export their latest 3 archived cases from original working PDF and blocks file replacement', async () => {
    repository.provisionPlatformUserProfile('auth-user-2', {
      username: 'other',
      displayName: 'Other User',
    })
    repository.provisionPlatformUserProfile('auth-admin-1', {
      username: 'admin',
      displayName: 'Seal Admin',
    })

    const renderedInputs: Array<{ inputLength: number; firstLayerX: number }> = []
    let renderCount = 0
    const pdfRenderer = async ({ pdfBytes, layers }: { pdfBytes: Buffer; layers: Array<{ xRatio: number }> }) => {
      renderCount += 1
      renderedInputs.push({ inputLength: pdfBytes.length, firstLayerX: layers[0]?.xRatio ?? 0 })
      return Buffer.from(`%PDF-1.4 sealed-v${renderCount}-x=${layers[0]?.xRatio ?? 0}`)
    }

    const ownerApp = await createTestApp(repository, {
      authOverride: { authUserId: 'auth-user-1', username: 'operator', displayName: 'Operator' },
      pdfConverter: async (input) => input,
      pdfRenderer,
    })
    const otherApp = await createTestApp(repository, {
      authOverride: { authUserId: 'auth-user-2', username: 'other', displayName: 'Other User' },
      pdfConverter: async (input) => input,
      pdfRenderer,
    })
    const adminApp = await createTestApp(repository, {
      authOverride: { authUserId: 'auth-admin-1', username: 'admin', displayName: 'Seal Admin', isPlatformAdmin: true },
      pdfConverter: async (input) => input,
      pdfRenderer,
    })

    const owner = request.agent(ownerApp)
    const other = request.agent(otherApp)
    const admin = request.agent(adminApp)

    const originalPdf = await makePdf('ORIGINAL-CONTRACT-SOURCE')
    const c1 = await createArchivedManualCase(owner, '合同1-最早', originalPdf, '2026-11-01T08:00:00.000Z')
    const c2 = await createArchivedManualCase(owner, '合同2', originalPdf, '2026-11-02T08:00:00.000Z')
    const c3 = await createArchivedManualCase(owner, '合同3', originalPdf, '2026-11-03T08:00:00.000Z')
    const c4 = await createArchivedManualCase(owner, '合同4-最新', originalPdf, '2026-11-04T08:00:00.000Z')
    const otherCaseId = await createArchivedManualCase(other, '他人合同', originalPdf, '2026-11-05T08:00:00.000Z')

    // Owner sees only latest 3 (c4, c3, c2) as re-editable; c1 (4th) is not.
    const ownerCases = await owner.get('/api/cases').expect(200)
    const ownerById = new Map<string, { canReeditArchived?: boolean }>(
      ownerCases.body.cases.map((item: { id: string; canReeditArchived?: boolean }) => [item.id, item]),
    )
    expect(ownerById.get(c4)?.canReeditArchived).toBe(true)
    expect(ownerById.get(c3)?.canReeditArchived).toBe(true)
    expect(ownerById.get(c2)?.canReeditArchived).toBe(true)
    expect(ownerById.get(c1)?.canReeditArchived).toBe(false)

    // Admin sees all cases, but cannot re-edit anyone else's archived record.
    const adminCases = await admin.get('/api/cases').expect(200)
    const adminById = new Map<string, { canReeditArchived?: boolean }>(
      adminCases.body.cases.map((item: { id: string; canReeditArchived?: boolean }) => [item.id, item]),
    )
    expect(adminById.get(c4)?.canReeditArchived).toBe(false)
    expect(adminById.get(otherCaseId)?.canReeditArchived).toBe(false)

    await admin
      .post(`/api/cases/${c4}/reexport`)
      .send({
        expectedLayersRevision: repository.getCase(c4)!.layersRevision,
        layers: [{ id: 'l1', type: 'date', pageIndex: 0, text: '2026/11/28', xRatio: 0.5, yRatio: 0.5, widthRatio: 0.18, heightRatio: 0.04, rotation: 0 }],
      })
      .expect(403)

    // 4th oldest archived case for owner is rejected by backend.
    await owner
      .post(`/api/cases/${c1}/reexport`)
      .send({
        expectedLayersRevision: repository.getCase(c1)!.layersRevision,
        layers: [{ id: 'l1', type: 'date', pageIndex: 0, text: '2026/11/28', xRatio: 0.5, yRatio: 0.5, widthRatio: 0.18, heightRatio: 0.04, rotation: 0 }],
      })
      .expect(403, { message: '仅支持编辑本人最近 3 条已完结的用印记录' })

    // Re-exporting c2 (3rd latest) succeeds using the original unsealed working PDF, preserving archivedAt.
    const beforeC2 = repository.getCase(c2)!
    const originalWorkingBytes = await readFile(beforeC2.normalizedPdfPath)
    const reexported = await owner
      .post(`/api/cases/${c2}/reexport`)
      .send({
        expectedLayersRevision: beforeC2.layersRevision,
        layers: [{
          id: `date-${c2}`,
          type: 'date',
          pageIndex: 0,
          text: '2026/11/28',
          xRatio: 0.72,
          yRatio: 0.68,
          widthRatio: 0.18,
          heightRatio: 0.04,
          rotation: 0,
        }],
      })
      .expect(200)

    expect(reexported.body.case.archivedAt).toBe(beforeC2.archivedAt)
    expect(reexported.body.case.layersRevision).toBe(beforeC2.layersRevision + 1)
    expect(reexported.body.case.layers[0].xRatio).toBe(0.72)
    expect(reexported.body.case.canReeditArchived).toBe(true)
    expect(renderedInputs.at(-1)).toEqual({
      inputLength: originalWorkingBytes.length,
      firstLayerX: 0.72,
    })

    const downloaded = await owner.get(`/api/cases/${c2}/sealed-pdf`).expect(200)
    expect(Buffer.from(downloaded.body).toString('utf8')).toContain('x=0.72')

    // Replacing/removing source file, approval proof, or editing metadata on archived case stays strictly forbidden.
    await owner
      .post(`/api/cases/${c2}/source-file`)
      .attach('file', await makePdf('FORGED-NEW-CONTRACT'), { contentType: 'application/pdf', filename: 'forged.pdf' })
      .expect(403)
    await owner.delete(`/api/cases/${c2}/source-file`).expect(403)
    await owner
      .post(`/api/cases/${c2}/approval-proof`)
      .attach('file', pngBytes, { contentType: 'image/png', filename: 'forged-oa.png' })
      .expect(403)
    await owner.delete(`/api/cases/${c2}/approval-proof`).expect(403)
    await owner.patch(`/api/cases/${c2}`).send({ title: '篡改标题', sealReason: '篡改事由' }).expect(403)
    await owner
      .put(`/api/cases/${c2}/layers`)
      .send({
        expectedLayersRevision: reexported.body.case.layersRevision,
        layers: reexported.body.case.layers,
      })
      .expect(403)

    expect(repository.listAuditLogs()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ caseId: c2, action: 'case_reexported', actorAuthUserId: 'auth-user-1' }),
      ]),
    )
  })

  it('supports re-exporting own archived Feishu cases in feishu-only mode while enforcing approved stamp restrictions', async () => {
    repository.provisionPlatformUserProfile('admin', { username: 'admin', displayName: 'Admin' })
    const folder = repository.createAssetFolder({ name: '测试公司' }, { authUserId: 'admin', username: 'admin', displayName: 'Admin', isPlatformAdmin: true })
    const approvedStamp = await repository.createAsset(
      { kind: 'stamp', name: '合同专用章', folderId: folder.id, buffer: pngBytes, originalName: 'stamp.png', mimeType: 'image/png' },
      { authUserId: 'admin', username: 'admin', displayName: 'Admin', isPlatformAdmin: true },
    )
    const otherStamp = await repository.createAsset(
      { kind: 'stamp', name: '财务专用章', folderId: folder.id, buffer: pngBytes, originalName: 'other.png', mimeType: 'image/png' },
      { authUserId: 'admin', username: 'admin', displayName: 'Admin', isPlatformAdmin: true },
    )

    const pdfBytes = await makePdf('FEISHU-CONTRACT')
    const app = await createTestApp(repository, {
      allowManualCases: false,
      authOverride: { authUserId: 'auth-user-1', username: 'operator', displayName: 'Operator' },
      pdfRenderer: async ({ layers }) => Buffer.from(`%PDF-1.4 feishu-sealed-x=${layers[0]?.xRatio ?? 0}`),
    })
    const agent = request.agent(app)

    const normalizedPath = await repository.writeStoredFile('normalized', {
      buffer: pdfBytes,
      originalName: 'feishu.pdf',
      mimeType: 'application/pdf',
    })
    const archivedPath = await repository.writeStoredFile('archive', {
      buffer: Buffer.from('%PDF-1.4 old-archived'),
      originalName: 'feishu-old.pdf',
      mimeType: 'application/pdf',
    })

    repository.sqliteDb!.prepare(
      `insert into seal_cases(
         id, title, seal_reason, status, operator_auth_user_id, operator_username, operator_display_name,
         source_file_path, source_file_name, normalized_pdf_path, preview_pdf_path, archived_pdf_path,
         page_count, layers_json, summary_json, created_at, updated_at, archived_at,
         source, company_name, company_folder_id, allowed_stamp_asset_ids_json, layers_revision
       ) values(?, ?, ?, 'archived', 'auth-user-1', 'operator', 'Operator', ?, '飞书合同.pdf', ?, '', ?, 1, ?, ?, ?, ?, ?, 'feishu', '测试公司', ?, ?, 2)`,
    ).run(
      'feishu-archived-1',
      '飞书采购合同',
      '飞书采购合同用印',
      normalizedPath,
      normalizedPath,
      archivedPath,
      JSON.stringify([{
        id: 'layer-1',
        type: 'stamp',
        pageIndex: 0,
        assetId: approvedStamp.assetId,
        assetVersionId: approvedStamp.id,
        assetName: approvedStamp.name,
        xRatio: 0.25,
        yRatio: 0.3,
        widthRatio: 0.2,
        heightRatio: 0.14,
        rotation: 0,
      }]),
      JSON.stringify({ workingPaperVersion: 'Trada Seal A4 working paper v1' }),
      '2026-11-10T08:00:00.000Z',
      '2026-11-10T08:00:00.000Z',
      '2026-11-10T08:00:00.000Z',
      folder.id,
      JSON.stringify([approvedStamp.assetId]),
    )

    // Unapproved stamp is rejected even during re-export.
    await agent
      .post('/api/cases/feishu-archived-1/reexport')
      .send({
        expectedLayersRevision: 2,
        layers: [{
          id: 'layer-bad',
          type: 'stamp',
          pageIndex: 0,
          assetId: otherStamp.assetId,
          assetVersionId: otherStamp.id,
          assetName: otherStamp.name,
          xRatio: 0.5,
          yRatio: 0.5,
          widthRatio: 0.2,
          heightRatio: 0.14,
          rotation: 0,
        }],
      })
      .expect(403, { message: '只能使用飞书审批流程指定的印章' })

    // Approved stamp with adjusted position succeeds.
    const ok = await agent
      .post('/api/cases/feishu-archived-1/reexport')
      .send({
        expectedLayersRevision: 2,
        layers: [{
          id: 'layer-1',
          type: 'stamp',
          pageIndex: 0,
          assetId: approvedStamp.assetId,
          assetVersionId: approvedStamp.id,
          assetName: approvedStamp.name,
          xRatio: 0.65,
          yRatio: 0.75,
          widthRatio: 0.2,
          heightRatio: 0.14,
          rotation: 15,
        }],
      })
      .expect(200)

    expect(ok.body.case.layersRevision).toBe(3)
    expect(ok.body.case.layers[0].xRatio).toBe(0.65)
    expect(ok.body.case.layers[0].rotation).toBe(15)

    // Original preview PDF is readable via /pdf even when previewPdfPath is empty on archived Feishu record.
    await agent.get('/api/cases/feishu-archived-1/pdf').expect('content-type', /application\/pdf/).expect(200)
  })
})
