import { DatabaseSync } from 'node:sqlite'
import { PDFDocument } from 'pdf-lib'
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp } from './createApp.js'
import { createRepository, type Repository } from './repository.js'
import { createTestServerRegistry } from './testServer.js'
import type { ReadOnlyPreviewContext } from '@trada/shared/moduleAccess'
import type { FeishuApprovalImporter } from './feishuIntegration.js'

const servers = createTestServerRegistry()
let directory: string
let repository: Repository
const admin = { authUserId: 'preview-admin', username: 'admin', displayName: '管理员', isPlatformAdmin: true }
const target = { authUserId: 'preview-target', username: 'target', displayName: '目标用户' }
const cookie = 'passauth_session=synthetic; passauth_readonly_preview=synthetic'
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAQCAYAAAAf8/9hAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAHUlEQVQ4jWM4IiLynxLMMGrA/9EwEBkNA5FhEQYAPfvrEFFuGbUAAAAASUVORK5CYII=', 'base64')
function context(): ReadOnlyPreviewContext { return { id: 'preview-id', readOnly: true, expiresAt: new Date(Date.now() + 900000).toISOString(), actor: { accountId: admin.authUserId, username: admin.username, displayName: admin.displayName, isPlatformAdmin: true }, target: { accountId: target.authUserId, username: target.username, displayName: target.displayName } } }
async function server(extra: Partial<NonNullable<Parameters<typeof createApp>[1]>> = {}) {
  return servers.listen(createApp(repository, { listTransferUsers: async () => [{ ...target, isPlatformAdmin: false }], platformAuthMode: 'required', verifyPlatformAccess: async () => ({ moduleKey: 'seal', accountId: target.authUserId, username: target.username, displayName: target.displayName, isPlatformAdmin: false, readonlyPreview: context() }), ...extra }))
}
beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), 'seal-readonly-preview-')); repository = createRepository({ sqlitePath: join(directory, 'seal.sqlite'), storageDir: join(directory, 'files') }); repository.provisionPlatformUserProfile(target.authUserId, target) })
afterEach(async () => { await servers.closeAll(); repository.close(); await rm(directory, { force: true, recursive: true }) })
describe('Seal preview through real HTTP authentication and repository', () => {
  it('serves an existing Feishu PDF without upgrading preview files during simulation', async () => {
    repository.provisionPlatformUserProfile(admin.authUserId, admin)
    const record = repository.createCase({ title: '合成 PDF 验收', sealReason: '只读读取' }, target)
    const pdf = await PDFDocument.create(); pdf.addPage()
    const bytes = Buffer.from(await pdf.save())
    const normalized = join(directory, 'original.pdf'), preview = join(directory, 'preview.pdf')
    await writeFile(normalized, bytes); await writeFile(preview, bytes)
    const db = new DatabaseSync(join(directory, 'seal.sqlite'))
    db.prepare("update seal_cases set source='feishu',normalized_pdf_path=?,preview_pdf_path=? where id=?").run(normalized, preview, record.id); db.close()
    const render = vi.fn(async () => Buffer.from('must not render'))
    const app = await server({ previewPdfRenderer: render })
    await request(app).get(`/api/cases/${record.id}/pdf`).set('Cookie', cookie).set('x-trada-preview-id', 'preview-id').expect(200).expect('Content-Type', /application\/pdf/)
    expect(render).not.toHaveBeenCalled()
    expect(await readFile(preview)).toEqual(bytes)
    expect(await readFile(normalized)).toEqual(bytes)
  })

  it('requires the real administrator existing profile and never provisions one while previewing', async () => {
    const app = await server()
    const provision = vi.spyOn(repository, 'provisionPlatformUserProfile')
    await request(app).get('/api/bootstrap').set('Cookie', cookie).set('x-trada-preview-id', 'preview-id').expect(403)
    expect(provision).not.toHaveBeenCalled()
    repository.provisionPlatformUserProfile(admin.authUserId, admin)
    provision.mockClear()
    const response = await request(app).get('/api/bootstrap').set('Cookie', cookie).set('x-trada-preview-id', 'preview-id').expect(200)
    expect(response.body.currentUser.authUserId).toBe(target.authUserId)
    expect(response.body.restrictedContent).toContain('私人签名')
    expect(provision).not.toHaveBeenCalled()
  })
  it('omits private signature assets and denies their images, write routes, OAuth, unknown and stale-ID requests', async () => {
    repository.provisionPlatformUserProfile(admin.authUserId, admin)
    const signature = await repository.createAsset({ buffer: png, originalName: 'synthetic.png', mimeType: 'image/png', kind: 'signature', name: 'PRIVATE-SENTINEL' }, target)
    const app = await server()
    const create = vi.spyOn(repository, 'createCase')
    const response = await request(app).get('/api/bootstrap').set('Cookie', cookie).set('x-trada-preview-id', 'preview-id').expect(200)
    expect(JSON.stringify(response.body)).not.toContain('PRIVATE-SENTINEL')
    expect(response.body.feishuIdentityLinks).toEqual([])
    expect(response.body.feishuBindings).toEqual([])
    await request(app).get(`/api/assets/${signature.id}/image`).set('Cookie', cookie).set('x-trada-preview-id', 'preview-id').expect(403)
    for (const path of ['/api/feishu/admin/configuration', '/api/unknown-read']) await request(app).get(path).set('Cookie', cookie).set('x-trada-preview-id', 'preview-id').expect(403)
    const completeBinding = vi.fn()
    const oauthApp = await server({ feishuImporter: { completeBinding } as unknown as FeishuApprovalImporter })
    await request(oauthApp).get('/api/integrations/feishu/test/oauth/callback?code=synthetic&state=synthetic').set('Cookie', cookie).set('x-trada-preview-id', 'preview-id').expect(403)
    expect(completeBinding).not.toHaveBeenCalled()
    await request(app).post('/api/cases').set('Cookie', cookie).set('x-trada-preview-id', 'preview-id').send({ title: 'must not create', sealReason: 'synthetic' }).expect(403)
    await request(app).get('/api/bootstrap').set('Cookie', cookie).set('x-trada-preview-id', 'old-preview').expect(403)
    expect(create).not.toHaveBeenCalled()
  })
})
