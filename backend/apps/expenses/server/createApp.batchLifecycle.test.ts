import { mkdtemp, readFile, readdir, stat, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import express from 'express'
import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { assertBatchUploadTotalSize, createApp, createBatchUpload, MAX_REQUEST_UPLOAD_BYTES } from './createApp.js'
import { createRepository, type Repository } from './repository.js'
import { createExpensesApiTestFixture } from '../tests/fixtures/createAppTestFixture.js'

describe('Expenses API', { timeout: 30_000 }, () => {
  let directory = ''; let repository: Repository
  const { testServers, app, pdf, chinesePdf } = createExpensesApiTestFixture(() => ({ directory, repository }))
  beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), 'expenses-')); repository = createRepository({ sqlitePath: join(directory, 'rules.sqlite') }) })
  afterEach(async () => { await testServers.closeAll(); vi.restoreAllMocks(); vi.unstubAllGlobals(); repository.close(); await rm(directory, { force: true, recursive: true }) })

  it('keeps batch audit entries out of the shared audit history for every actor', async () => {
    const firstActor = request(await testServers.listen(app('a-1')))
    const secondActor = request(await testServers.listen(app('a-2')))
    await firstActor.put('/api/rules/categories').send({ name: '共享规则分类', form: '费用报销' }).expect(200)
    await firstActor.post('/api/batches').send({ title: '甲方私有批次' }).expect(201)
    await secondActor.post('/api/batches').send({ title: '乙方私有批次' }).expect(201)

    for (const api of [firstActor, secondActor]) {
      const audit = await api.get('/api/audit').expect(200)
      expect(audit.body.audit).toEqual(expect.arrayContaining([expect.objectContaining({ action: 'category_saved', categoryName: '共享规则分类' })]))
      expect(audit.body.audit.every((entry: { action: string }) => !entry.action.startsWith('batch_'))).toBe(true)
      expect(JSON.stringify(audit.body.audit)).not.toContain('甲方私有批次')
      expect(JSON.stringify(audit.body.audit)).not.toContain('乙方私有批次')
    }
  })

  it('returns actionable guidance when an account already retains six batches', async () => {
    const api = request(await testServers.listen(app('limited-account')))
    for (let index = 0; index < 6; index += 1) await api.post('/api/batches').send({ title: `批次 ${index + 1}` }).expect(201)

    await api.post('/api/batches').send({ title: '第 7 个批次' }).expect(409, {
      message: '每个账号最多保留 6 个报销批次。请在报销工作台顶部的批次标签页中关闭旧批次后再试。',
    })
    await request(await testServers.listen(app('another-account'))).post('/api/batches').send({ title: '另一个账号的批次' }).expect(201)
  })

  it('applies the shared audit action filter before its row limit', async () => {
    const api = request(await testServers.listen(app()))
    await api.put('/api/rules/categories').send({ name: '不会被批次淹没的规则', form: '费用报销' }).expect(200)
    for (let index = 0; index < 205; index += 1) repository.createBatch(`批次 ${index}`, { authUserId: `batch-audit-${index}`, displayName: 'Operator' })
    expect((await api.get('/api/audit').expect(200)).body.audit).toContainEqual(expect.objectContaining({ action: 'category_saved', categoryName: '不会被批次淹没的规则' }))
  })

  it('rejects a request whose aggregate upload size exceeds 48 MiB even when every file is individually allowed', () => {
    const allowedIndividualFileSize = 15 * 1024 * 1024
    expect(() => assertBatchUploadTotalSize(Array.from({ length: 4 }, () => ({ size: allowedIndividualFileSize })))).toThrow('本次上传总大小超过 48 MiB，请拆分为多次上传。')
    expect(() => assertBatchUploadTotalSize([{ size: MAX_REQUEST_UPLOAD_BYTES }])).not.toThrow()
  })

  it('rejects an oversized batch file without leaving a disk-upload temporary file', async () => {
    const api = request(await testServers.listen(app()))
    const batchId = (await api.post('/api/batches').send({ title: '超大文件' }).expect(201)).body.batch.id as string

    await api.post(`/api/batches/${batchId}/items`)
      .attach('files', Buffer.alloc(15 * 1024 * 1024 + 1), 'too-large.pdf')
      .expect(400, { message: '上传文件超过限制或格式无效' })

    expect((await api.get(`/api/batches/${batchId}`).expect(200)).body.items).toEqual([])
    expect(await readdir(join(directory, 'uploads', batchId, '.incoming'))).toEqual([])
  })

  it('stops aggregate-limit streams before all bytes are persisted', async () => {
    const upload = createBatchUpload(join(directory, 'streaming'), 1024)
    const streamingApp = express()
    streamingApp.post('/api/batches/:id/items', (request, response, next) => upload.array('files', 100)(request, response, (error) => error ? next(error) : response.status(201).end()))
    streamingApp.use((error: unknown, _request: express.Request, response: express.Response, next: express.NextFunction) => { void next; response.status(error instanceof Error ? 400 : 500).json({ message: error instanceof Error ? error.message : '失败' }) })

    await request(await testServers.listen(streamingApp)).post('/api/batches/test/items')
      .attach('files', Buffer.alloc(700), 'first.pdf')
      .attach('files', Buffer.alloc(700), 'second.pdf')
      .expect(400, { message: '本次上传总大小超过 48 MiB，请拆分为多次上传。' })

    const incoming = join(directory, 'streaming', 'test', '.incoming')
    const persistedBytes = (await Promise.all((await readdir(incoming)).map(async (name) => (await stat(join(incoming, name))).size))).reduce((total, size) => total + size, 0)
    expect(persistedBytes).toBeLessThan(1_400)
  })

  it('rejects invalid PDFs before persisting batch items', async () => {
    const api = request(await testServers.listen(app()))
    const batchId = (await api.post('/api/batches').send({ title: '无效 PDF' }).expect(201)).body.batch.id as string
    await api.post(`/api/batches/${batchId}/items`).attach('files', Buffer.from('not a pdf'), 'broken.pdf').expect(400, { message: '文件不是有效 PDF：broken.pdf' })
    expect((await api.get(`/api/batches/${batchId}`).expect(200)).body).toMatchObject({ items: [], exceptions: [] })
    expect(await readdir(join(directory, 'uploads', batchId, '.incoming'))).toEqual([])
  })

  it('lists only the caller-owned batch summaries and returns their full detail', async () => {
    const first = request(await testServers.listen(app('a-1')))
    const second = request(await testServers.listen(app('a-2')))
    const batchId = (await first.post('/api/batches').send({ title: '我的批次' }).expect(201)).body.batch.id as string
    const listed = await first.get('/api/batches').expect(200)
    expect(listed.body).toEqual({ batches: [expect.objectContaining({ id: batchId, title: '我的批次', status: 'draft', item_count: 0 })] })
    expect((await first.get(`/api/batches/${batchId}`).expect(200)).body).toMatchObject({ batch: { id: batchId, title: '我的批次' }, items: [], exceptions: [] })
    await second.get('/api/batches').expect(200, { batches: [] })
    await second.get(`/api/batches/${batchId}`).expect(404, { message: '未找到该批次' })
  })

  it('lets only the owner delete a batch, removes its stored files, and records a redacted audit entry', async () => {
    const owner = request(await testServers.listen(app('a-1')))
    const other = request(await testServers.listen(app('a-2')))
    const batchId = (await owner.post('/api/batches').send({ title: '敏感批次名称' }).expect(201)).body.batch.id as string
    await owner.post(`/api/batches/${batchId}/items`).attach('files', await pdf('courier'), 'courier.pdf').expect(201)
    const batchDir = join(directory, 'uploads', batchId)
    expect((await readdir(batchDir)).some((name) => name.endsWith('.pdf'))).toBe(true)

    await other.delete(`/api/batches/${batchId}`).expect(404, { message: '未找到该批次' })
    await owner.delete(`/api/batches/${batchId}`).expect(200, { deleted: batchId })
    await owner.get(`/api/batches/${batchId}`).expect(404, { message: '未找到该批次' })
    expect((await readdir(batchDir)).some((name) => name.endsWith('.pdf'))).toBe(false)
    expect(repository.listAudit().find((entry) => entry.action === 'batch_deleted')).toMatchObject({ actorAuthUserId: 'a-1', categoryName: null, summary: `删除报销批次：${batchId}` })
  })

  it('lets only the owner delete one invoice and removes its stored PDF', async () => {
    const owner = request(await testServers.listen(app('a-1')))
    const other = request(await testServers.listen(app('a-2')))
    await owner.put('/api/rules/item-types').send({ key: 'Delete invoice taxi', default_category: '交通费', keywords: ['DELETE_TAXI'] }).expect(200)
    const batchId = (await owner.post('/api/batches').send({ title: '单票删除' }).expect(201)).body.batch.id as string
    const uploaded = await owner.post(`/api/batches/${batchId}/items`)
      .attach('files', await pdf('DELETE_TAXI'), 'same.pdf')
      .expect(201)
    const invoice = uploaded.body.items[0]

    await other.delete(`/api/batches/${batchId}/items/${invoice.id}`).expect(404, { message: '未找到该批次' })
    await owner.delete(`/api/batches/${batchId}/items/${invoice.id}`).expect(200, { deleted: invoice.id })
    await owner.get(`/api/batches/${batchId}/items/${invoice.id}/file`).expect(404, { message: '未找到该发票文件' })

    const detail = await owner.get(`/api/batches/${batchId}`).expect(200)
    expect(detail.body.items).toEqual([])
    expect(detail.body.exceptions).toEqual([])
    expect((await readdir(join(directory, 'uploads', batchId))).filter((name) => name.endsWith('.pdf'))).toHaveLength(0)
    expect(repository.listAudit().find((entry) => entry.action === 'batch_item_deleted')).toMatchObject({ actorAuthUserId: 'a-1', categoryName: null, summary: `删除报销项目：${invoice.id}` })
  })

  it('keeps a failed item deletion retryable and blocks concurrent batch mutations', async () => {
    const api = request(await testServers.listen(app()))
    const batchId = (await api.post('/api/batches').send({ title: '单票删除重试' }).expect(201)).body.batch.id as string
    const uploaded = await api.post(`/api/batches/${batchId}/items`).attach('files', await pdf('courier'), 'retry-item.pdf').expect(201)
    const itemId = uploaded.body.items[0].id as string
    const failingApp = createApp(repository, {
      storageDir: join(directory, 'uploads'),
      authOverride: { authUserId: 'a-1', username: 'operator', displayName: 'Operator', isPlatformAdmin: false },
      removeStoredBatchFiles: async () => { throw new Error('disk unavailable') },
    })

    await request(await testServers.listen(failingApp)).delete(`/api/batches/${batchId}/items/${itemId}`).expect(500, { message: '服务器内部错误' })
    expect((await api.get(`/api/batches/${batchId}`).expect(200)).body.items).toContainEqual(expect.objectContaining({ id: itemId, classification_status: 'deleting' }))
    await api.patch(`/api/batches/${batchId}/items/${itemId}`).send({ classification_category: '快递费' }).expect(409, { message: '该报销批次有发票正在删除，请稍后重试。' })
    await api.post(`/api/batches/${batchId}/items`).attach('files', await pdf('courier'), 'racing.pdf').expect(409, { message: '该报销批次有发票正在删除，请稍后重试。' })
    await api.post(`/api/batches/${batchId}/items`).attach('files', await chinesePdf('航空运输电子客票行程单'), 'racing-行程单.pdf').expect(409, { message: '该报销批次有发票正在删除，请稍后重试。' })
    await api.get(`/api/batches/${batchId}/export.pdf`).expect(409, { message: '该报销批次有发票正在删除，请稍后重试。' })
    await api.delete(`/api/batches/${batchId}/items/${itemId}`).expect(200, { deleted: itemId })
    expect((await api.get(`/api/batches/${batchId}`).expect(200)).body.items).toEqual([])
  })

  it('keeps a failed deletion locked, rejects mutations, and resumes it after a partial cleanup failure', async () => {
    const api = request(await testServers.listen(app()))
    const batchId = (await api.post('/api/batches').send({ title: '待重试删除' }).expect(201)).body.batch.id as string
    const uploaded = await api.post(`/api/batches/${batchId}/items`).attach('files', await pdf('courier'), 'retry.pdf').expect(201)
    const failingApp = createApp(repository, {
      storageDir: join(directory, 'uploads'),
      authOverride: { authUserId: 'a-1', username: 'operator', displayName: 'Operator', isPlatformAdmin: false },
      removeStoredBatchFiles: async (paths) => {
        await rm(paths[0]!, { force: true })
        throw new Error('disk unavailable')
      },
    })

    await request(await testServers.listen(failingApp)).delete(`/api/batches/${batchId}`).expect(500, { message: '服务器内部错误' })

    expect((await api.get(`/api/batches/${batchId}`).expect(200)).body).toMatchObject({ batch: { status: 'deleting' }, items: [expect.objectContaining({ id: uploaded.body.items[0].id })] })
    await api.patch(`/api/batches/${batchId}/items/${uploaded.body.items[0].id}`).send({ classification_category: '快递费' }).expect(409, { message: '该报销批次正在删除，请稍后重试。' })
    await api.delete(`/api/batches/${batchId}`).expect(200, { deleted: batchId })
  })

  it('keeps a batch resumably locked when an existing PDF is outside the current storage root', async () => {
    const originalStorageDir = join(directory, 'uploads')
    const api = request(await testServers.listen(app()))
    const batchId = (await api.post('/api/batches').send({ title: '旧存储目录' }).expect(201)).body.batch.id as string
    await api.post(`/api/batches/${batchId}/items`).attach('files', await pdf('courier'), 'legacy.pdf').expect(201)

    const movedStorageApp = request(await testServers.listen(createApp(repository, {
      storageDir: join(directory, 'new-uploads'),
      authOverride: { authUserId: 'a-1', username: 'operator', displayName: 'Operator', isPlatformAdmin: false },
    })))
    await movedStorageApp.delete(`/api/batches/${batchId}`).expect(409, { message: '该报销批次包含当前存储目录外的文件，无法安全删除；请恢复原存储目录后重试。' })
    expect((await api.get(`/api/batches/${batchId}`).expect(200)).body).toMatchObject({ batch: { status: 'deleting' }, items: [expect.objectContaining({ original_filename: 'legacy.pdf' })] })
    expect((await readdir(join(originalStorageDir, batchId))).some((name) => name.endsWith('legacy.pdf'))).toBe(true)

    await api.delete(`/api/batches/${batchId}`).expect(200, { deleted: batchId })
  })

  it('rejects an upload racing a persisted batch-deletion lock without leaving an orphan PDF', async () => {
    const owner = request(await testServers.listen(app()))
    const batchId = (await owner.post('/api/batches').send({ title: '并发删除' }).expect(201)).body.batch.id as string
    await owner.post(`/api/batches/${batchId}/items`).attach('files', await pdf('courier'), 'existing.pdf').expect(201)
    const batchDir = join(directory, 'uploads', batchId)
    let beginCleanup!: () => void
    let releaseCleanup!: () => void
    const cleanupStarted = new Promise<void>((resolve) => { beginCleanup = resolve })
    const cleanupReleased = new Promise<void>((resolve) => { releaseCleanup = resolve })
    const deletingApp = createApp(repository, {
      storageDir: join(directory, 'uploads'),
      authOverride: { authUserId: 'a-1', username: 'operator', displayName: 'Operator', isPlatformAdmin: false },
      removeStoredBatchFiles: async (paths) => {
        beginCleanup()
        await cleanupReleased
        await Promise.all(paths.map((path) => rm(path, { force: true })))
      },
    })

    const deletion = request(await testServers.listen(deletingApp)).delete(`/api/batches/${batchId}`).then((response) => response)
    await cleanupStarted
    await owner.post(`/api/batches/${batchId}/items`).attach('files', await pdf('courier'), 'racing.pdf').expect(409, { message: '该报销批次正在删除，请稍后重试。' })
    const storedFilesWhileDeleting = (await readdir(batchDir)).filter((name) => name.endsWith('.pdf'))
    expect(storedFilesWhileDeleting).toHaveLength(1)
    expect(storedFilesWhileDeleting[0]).toContain('existing.pdf')

    releaseCleanup()
    await deletion.then((response) => expect(response).toMatchObject({ status: 200, body: { deleted: batchId } }))
    expect((await readdir(batchDir)).some((name) => name.endsWith('.pdf'))).toBe(false)
  })

  it('records batch audit summaries using IDs instead of user-controlled titles or filenames', async () => {
    const api = request(await testServers.listen(app()))
    const title = '客户甲七月发票'
    const filename = '客户甲-专票-123456.pdf'
    const batchId = (await api.post('/api/batches').send({ title }).expect(201)).body.batch.id as string
    const uploaded = await api.post(`/api/batches/${batchId}/items`).attach('files', await pdf('courier'), filename).expect(201)
    const itemId = uploaded.body.items[0].id as string
    await api.patch(`/api/batches/${batchId}/items/${itemId}`).send({ classification_category: '快递费' }).expect(200)
    await api.patch(`/api/batches/${batchId}/items/${itemId}`).send({ amount: 12.34, note: '', confirm_information: true }).expect(200)
    await api.get(`/api/batches/${batchId}/export.xlsx`).expect(200)

    const batchAudit = repository.listAudit().filter((entry) => entry.action.startsWith('batch_'))
    expect(JSON.stringify(batchAudit)).not.toContain(title)
    expect(JSON.stringify(batchAudit)).not.toContain(filename)
    expect(batchAudit).toEqual(expect.arrayContaining([
      expect.objectContaining({ action: 'batch_created', summary: `创建报销批次：${batchId}` }),
      expect.objectContaining({ action: 'batch_items_uploaded', summary: `向报销批次 ${batchId} 上传 1 个发票文件` }),
      expect.objectContaining({ action: 'batch_item_reclassified', summary: `手动调整报销项目分类：${itemId} → 快递费` }),
      expect.objectContaining({ action: 'batch_exported_xlsx', summary: `导出报销批次XLSX：${batchId}` }),
    ]))
  })

  it('holds an export reservation until the PDF response finishes so deletion cannot race its snapshot', async () => {
    const api = request(await testServers.listen(app()))
    const batchId = (await api.post('/api/batches').send({ title: '导出删除互斥' }).expect(201)).body.batch.id as string
    const uploaded = await api.post(`/api/batches/${batchId}/items`).attach('files', await pdf('courier'), 'export-race.pdf').expect(201)
    const itemId = uploaded.body.items[0].id as string
    await api.patch(`/api/batches/${batchId}/items/${itemId}`).send({ classification_category: '快递费' }).expect(200)
    await api.patch(`/api/batches/${batchId}/items/${itemId}`).send({ amount: 12.34, note: '', confirm_information: true }).expect(200)
    let markSourceRead!: () => void
    let releaseSourceRead!: () => void
    const sourceRead = new Promise<void>((resolve) => { markSourceRead = resolve })
    const sourceReleased = new Promise<void>((resolve) => { releaseSourceRead = resolve })
    const racingApp = createApp(repository, {
      storageDir: join(directory, 'uploads'),
      authOverride: { authUserId: 'a-1', username: 'operator', displayName: 'Operator', isPlatformAdmin: false },
      readPdfFile: async (path) => {
        if (path.endsWith('export-race.pdf')) { markSourceRead(); await sourceReleased }
        return readFile(path)
      },
    })

    const exporting = request(await testServers.listen(racingApp)).get(`/api/batches/${batchId}/export.pdf`).then((response) => response)
    await sourceRead
    await api.delete(`/api/batches/${batchId}/items/${itemId}`).expect(409, { message: '该报销批次正在导出，请稍后重试。' })
    releaseSourceRead()
    expect((await exporting).status).toBe(200)
    await api.delete(`/api/batches/${batchId}/items/${itemId}`).expect(200, { deleted: itemId })
  })

  it('truncates only the stored PDF filename component, preserving the original filename in the batch item', async () => {
    const api = request(await testServers.listen(app()))
    const batchId = (await api.post('/api/batches').send({ title: '超长文件名' }).expect(201)).body.batch.id as string
    const originalFilename = `${'测'.repeat(100)}.pdf`
    const upload = await api.post(`/api/batches/${batchId}/items`).attach('files', await pdf('courier'), originalFilename).expect(201)
    expect(upload.body.items[0]).toMatchObject({ original_filename: originalFilename })
    const storedName = (await readdir(join(directory, 'uploads', batchId))).find((name) => name.endsWith('.pdf'))
    expect(storedName).toBeDefined()
    expect(Buffer.byteLength(storedName!)).toBeLessThan(255)
    expect(storedName!.endsWith('.pdf')).toBe(true)
  })

  it('renames a mutable draft batch for its owner, rejects invalid or locked updates, and keeps audit redacted', async () => {
    const owner = request(await testServers.listen(app('a-1')))
    const other = request(await testServers.listen(app('a-2')))
    const batchId = (await owner.post('/api/batches').send({ title: '2026-11-18 13:15' }).expect(201)).body.batch.id as string

    await other.patch(`/api/batches/${batchId}`).send({ title: '越权修改' }).expect(404, { message: '未找到该批次' })
    await owner.patch(`/api/batches/${batchId}`).send({ title: '   ' }).expect(400, { message: '批次名称不能为空且不能超过 120 字' })
    await owner.patch(`/api/batches/${batchId}`).send({ title: '长'.repeat(121) }).expect(400, { message: '批次名称不能为空且不能超过 120 字' })
    await owner.patch(`/api/batches/${batchId}`).send({}).expect(400, { message: 'title 必须是文本' })

    const renamed = await owner.patch(`/api/batches/${batchId}`).send({ title: '  11月杭州出差报销  ' }).expect(200)
    expect(renamed.body.batch).toMatchObject({ id: batchId, title: '11月杭州出差报销' })
    expect((await owner.get('/api/batches').expect(200)).body.batches[0]).toMatchObject({ id: batchId, title: '11月杭州出差报销' })
    expect((await owner.get(`/api/batches/${batchId}`).expect(200)).body.batch).toMatchObject({ id: batchId, title: '11月杭州出差报销' })

    const auditEntry = repository.listAudit().find((entry) => entry.action === 'batch_renamed')
    expect(auditEntry).toMatchObject({ actorAuthUserId: 'a-1', categoryName: null, summary: `重命名报销批次：${batchId}` })
    expect(auditEntry?.summary).not.toContain('杭州出差')

    repository.markBatchSubmissionUnknown(batchId, 'a-1')
    repository.markBatchSubmitted(batchId, 'a-1')
    await owner.patch(`/api/batches/${batchId}`).send({ title: '提交后重命名' }).expect(409, { message: '该报销审批已提交，只能从审批进展中查看。' })
  })
})
