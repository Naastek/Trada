import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import fontkit from '@pdf-lib/fontkit'
import { PDFDocument } from 'pdf-lib'
import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { createApp } from './createApp.js'
import { createRepository, type Repository } from './repository.js'
import { createTestServerRegistry } from './testServer.js'

async function invoice(number: string, suffix: string, mismatch = false) {
  const document = await PDFDocument.create()
  document.registerFontkit(fontkit)
  const font = await document.embedFont(await readFile(new URL('./assets/NotoSansCJKsc-Regular.otf', import.meta.url)), { subset: true })
  const page = document.addPage([595, 420])
  for (const [text, y] of [
    ['电子发票（普通发票）', 380], [`发票号码：${number}`, 350],
    ['项目名称 单价 数量 金额 税率 税额', 310], ['*交通运输服务*客运服务费 161.78 1 161.78 3% 4.85', 280],
    ['合计 ¥161.78 ¥4.85', 240], [`价税合计（大写）壹佰陆拾陆圆陆角叁分（小写）¥${mismatch ? '166.62' : '166.63'}`, 200],
    [`备注：本地合成验收 ${suffix}`, 140],
  ] as const) page.drawText(text, { x: 20, y, size: 10, font })
  return Buffer.from(await document.save())
}

describe('invoice recognition and same-batch identity', () => {
  const servers = createTestServerRegistry()
  let directory: string
  let repository: Repository
  beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), 'expenses-recognition-test-')); repository = createRepository({ sqlitePath: join(directory, 'test.sqlite') }) })
  afterEach(async () => { await servers.closeAll(); repository.close(); await rm(directory, { recursive: true, force: true }) })
  const app = (id: string) => createApp(repository, { storageDir: join(directory, 'uploads'), authOverride: { authUserId: id, username: id, displayName: '合成验收', isPlatformAdmin: true } })

  it('recognizes strict totals, detects separately generated copies by digital number, and keeps scope within the owned batch', async () => {
    const api = request(await servers.listen(app('layout-user')))
    const batch = (await api.post('/api/batches').send({ title: '合成识别验收' }).expect(201)).body.batch.id
    const number = '26990000000000000001'
    const a = await api.post(`/api/batches/${batch}/items`).attach('files', await invoice(number, 'A'), 'A.pdf').expect(201)
    const b = await api.post(`/api/batches/${batch}/items`).attach('files', await invoice(number, 'B'), 'B.pdf').expect(201)
    expect(a.body.items[0]).toMatchObject({ amount_cents: 16663, amount_verification_status: 'verified', recognition_method: 'pdf_text', duplicate_warning: null })
    expect(b.body.items[0].duplicate_warning).toEqual({ duplicate_of_item_id: a.body.items[0].id, reason: '发票号码相同' })
    const otherNumber = await api.post(`/api/batches/${batch}/items`).attach('files', await invoice('26990000000000000002', 'C'), 'C.pdf').expect(201)
    expect(otherNumber.body.items[0].duplicate_warning).toBeNull()
    const otherBatch = (await api.post('/api/batches').send({ title: '另一批次' }).expect(201)).body.batch.id
    const otherCopy = await api.post(`/api/batches/${otherBatch}/items`).attach('files', await invoice(number, 'D'), 'D.pdf').expect(201)
    expect(otherCopy.body.items[0].duplicate_warning).toBeNull()
    const outsider = request(await servers.listen(app('other-user')))
    await outsider.get(`/api/batches/${batch}`).expect(404)
    await outsider.post(`/api/batches/${batch}/items/${a.body.items[0].id}/recognize`).send({ category: '差旅费' }).expect(404)

    const db = new DatabaseSync(join(directory, 'test.sqlite'))
    db.prepare('update expenses_batch_items set invoice_identity = ? where id = ?').run('digital:26990000000000000003', b.body.items[0].id)
    db.prepare('update expenses_batch_items set invoice_identity = null where id = ?').run(b.body.items[0].id)
    expect(repository.getBatchDetail(batch, 'layout-user')?.items.find((item) => item.id === b.body.items[0].id)?.duplicate_warning).toBeNull()
    db.prepare('update expenses_batch_items set invoice_identity = ? where id = ?').run('digital:26990000000000000003', b.body.items[0].id)
    db.close()
    const reread = await api.post(`/api/batches/${batch}/items/${b.body.items[0].id}/recognize`).send({ category: '差旅费' }).expect(200)
    expect(reread.body.item.duplicate_warning).toEqual({ duplicate_of_item_id: a.body.items[0].id, reason: '发票号码相同' })
  })

  it('leaves conflicting totals null through upload, rerecognition and persistence', async () => {
    const api = request(await servers.listen(app('layout-user')))
    const batch = (await api.post('/api/batches').send({ title: '冲突验收' }).expect(201)).body.batch.id
    const uploaded = await api.post(`/api/batches/${batch}/items`).attach('files', await invoice('26990000000000000004', '一分钱冲突', true), 'conflict.pdf').expect(201)
    const id = uploaded.body.items[0].id
    expect(uploaded.body.items[0]).toMatchObject({ amount_cents: null, amount_verification_status: 'mismatch' })
    const reread = await api.post(`/api/batches/${batch}/items/${id}/recognize`).send({ category: '差旅费' }).expect(200)
    expect(reread.body.item).toMatchObject({ amount_cents: null, amount_verification_status: 'mismatch' })
    const detail = await api.get(`/api/batches/${batch}`).expect(200)
    expect(detail.body.items[0]).toMatchObject({ amount_cents: null, amount_verification_status: 'mismatch' })
  })
})
