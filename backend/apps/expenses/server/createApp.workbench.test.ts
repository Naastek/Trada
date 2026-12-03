import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import ExcelJS from 'exceljs'
import { PDFDocument } from 'pdf-lib'
import { PDFParse } from 'pdf-parse'
import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRepository, type Repository } from './repository.js'
import { createExpensesApiTestFixture } from '../tests/fixtures/createAppTestFixture.js'

describe('Expenses API', { timeout: 30_000 }, () => {
  let directory = ''; let repository: Repository
  const { testServers, app, pdf, pdfPages, chinesePdf } = createExpensesApiTestFixture(() => ({ directory, repository }))
  beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), 'expenses-')); repository = createRepository({ sqlitePath: join(directory, 'rules.sqlite') }) })
  afterEach(async () => { await testServers.closeAll(); vi.restoreAllMocks(); vi.unstubAllGlobals(); repository.close(); await rm(directory, { force: true, recursive: true }) })

  it('reclassifies existing unclassified invoices immediately after a rule is added', async () => {
    const api = request(await testServers.listen(app()))
    const batchId = (await api.post('/api/batches').send({ title: '规则实时更新' }).expect(201)).body.batch.id as string
    const uploaded = await api.post(`/api/batches/${batchId}/items`)
      .attach('files', await chinesePdf('ZZLIVEPAIR 价税合计 ¥48.00'), 'invoice.pdf')
      .expect(201)
    const item = uploaded.body.items[0]
    expect(item).toMatchObject({ classification_category: '待人工确认', classification_status: 'exception' })

    const saved = await api.put('/api/rules/item-types').send({ key: '实时出租车', default_category: '交通费', keywords: ['ZZLIVEPAIR'] }).expect(200)
    expect(saved.body.reclassified_items).toBe(1)

    const detail = await api.get(`/api/batches/${batchId}`).expect(200)
    expect(detail.body.items).toContainEqual(expect.objectContaining({ id: item.id, matched_item_type_keys: ['实时出租车'], classification_category: '交通费', classification_status: 'auto' }))
    expect(detail.body.exceptions).not.toContainEqual(expect.objectContaining({ batch_item_id: item.id, status: 'open' }))
  })

  it('reclassifies existing toll invoices from their PDF field structure after a custom rule is added', async () => {
    const api = request(await testServers.listen(app()))
    await api.delete(`/api/rules/item-types/${encodeURIComponent('高速费')}`).expect(200)
    const batchId = (await api.post('/api/batches').send({ title: '通行费结构重算' }).expect(201)).body.batch.id as string
    const uploaded = await api.post(`/api/batches/${batchId}/items`)
      .attach('files', await chinesePdf('车牌号\n车辆类型\n通行日期起\n通行日期止'), 'invoice.pdf')
      .expect(201)
    const item = uploaded.body.items[0]
    expect(item).toMatchObject({ classification_category: '车辆费', classification_status: 'auto' })

    const saved = await api.put('/api/rules/item-types').send({ key: '高速费', default_category: '交通费', keywords: ['通行费'] }).expect(200)
    expect(saved.body.reclassified_items).toBe(1)

    const detail = await api.get(`/api/batches/${batchId}`).expect(200)
    expect(detail.body.items).toContainEqual(expect.objectContaining({ id: item.id, matched_item_type_keys: ['高速费'], classification_category: '交通费', classification_status: 'auto' }))
    expect(detail.body.exceptions).not.toContainEqual(expect.objectContaining({ batch_item_id: item.id, status: 'open' }))
  })

  it('reports an honest partial failure when a rule saves but pending-item reclassification fails', async () => {
    const api = request(await testServers.listen(app()))
    const batchId = (await api.post('/api/batches').send({ title: '待重算门禁' }).expect(201)).body.batch.id as string
    vi.spyOn(repository, 'reclassifyRuleAffectedInvoices').mockImplementationOnce(() => { throw new Error('sqlite unavailable') })

    await api.put('/api/rules/item-types').send({ key: '已保存规则', default_category: '其他', keywords: ['PERSISTED_RULE'] }).expect(503, {
      message: '规则已保存，但待确认项目自动重算失败；请稍后再次保存任一规则以重试。',
    })
    expect((await api.get('/api/rules/state').expect(200)).body.item_types).toContainEqual(expect.objectContaining({ key: '已保存规则', keywords: ['PERSISTED_RULE'] }))
    await api.get(`/api/batches/${batchId}/export.xlsx`).expect(503, { message: '规则变更后的批次自动重算尚未完成，请稍后重试。' })
  })

  it('retains full-text item-type evidence for exception defaults beyond the stored text excerpt', async () => {
    const api = request(await testServers.listen(app()))
    await api.put('/api/rules/item-types').send({ key: 'Late evidence A', default_category: '快递费', keywords: ['LATE_EVIDENCE_A'] }).expect(200)
    await api.put('/api/rules/item-types').send({ key: 'Late evidence B', default_category: '交通费', keywords: ['LATE_EVIDENCE_B'] }).expect(200)
    const batchId = (await api.post('/api/batches').send({ title: '长文本开票项目' }).expect(201)).body.batch.id as string
    const uploaded = await api.post(`/api/batches/${batchId}/items`).attach('files', await pdfPages([...Array.from({ length: 30 }, () => 'f'.repeat(80)), 'LATE_EVIDENCE_A LATE_EVIDENCE_B']), 'long.pdf').expect(201)
    const exception = uploaded.body.exceptions[0]
    expect(exception.item_type_candidates).toEqual(expect.arrayContaining([
      { key: 'Late evidence A', default_category: '快递费' },
      { key: 'Late evidence B', default_category: '交通费' },
    ]))

    await api.post(`/api/batches/${batchId}/exceptions/${exception.id}/resolve`).send({ category: '交通费', applyAsDefault: true, itemTypeKey: 'Late evidence A' }).expect(200)
    expect((await api.get('/api/rules/state').expect(200)).body.item_types).toContainEqual(expect.objectContaining({ key: 'Late evidence A', default_category: '交通费' }))
    expect(repository.listRuleBackups()[0]).toEqual(expect.objectContaining({ reason: '从报销批次调整规则：Late evidence A → 交通费' }))
  })

  it('blocks exports with open exceptions and returns the exception resolved by manual reclassification', async () => {
    const api = request(await testServers.listen(app()))
    const batchId = (await api.post('/api/batches').send({ title: '待审核导出' }).expect(201)).body.batch.id as string
    const uploaded = await api.post(`/api/batches/${batchId}/items`).attach('files', await pdf(), 'unreadable.pdf').expect(201)
    const item = uploaded.body.items[0]
    const exception = uploaded.body.exceptions[0]
    const exportError = { message: '还有 1 项未处理，请先在分类审核中处理完所有异常再导出。' }
    await api.get(`/api/batches/${batchId}/export.xlsx`).expect(400, exportError)
    await api.get(`/api/batches/${batchId}/export.pdf`).expect(400, exportError)

    const reclassified = await api.patch(`/api/batches/${batchId}/items/${item.id}`).send({ classification_category: '快递费' }).expect(200)
    expect(reclassified.body).toMatchObject({ item: { id: item.id, classification_status: 'confirmed' }, resolvedException: { id: exception.id, status: 'resolved', batch_item_id: item.id, resolved_category: '快递费' } })
    expect((await api.patch(`/api/batches/${batchId}/items/${item.id}`).send({ classification_category: '快递费' }).expect(200)).body.resolvedException).toBeNull()
  })

  it('rejects pairing an invoice exception so the invoice remains present for export', async () => {
    const api = request(await testServers.listen(app()))
    await api.put('/api/rules/item-types').send({ key: 'Taxi pairing test', default_category: '交通费', keywords: ['TAXI'] }).expect(200)
    const batchId = (await api.post('/api/batches').send({ title: '发票不可配对' }).expect(201)).body.batch.id as string
    const uploaded = await api.post(`/api/batches/${batchId}/items`)
      .attach('files', await pdf(), 'unreadable.pdf')
      .attach('files', await pdf('TAXI'), 'taxi.pdf')
      .expect(201)
    const unreadable = uploaded.body.items.find((item: { original_filename: string }) => item.original_filename === 'unreadable.pdf')
    const invoice = uploaded.body.items.find((item: { original_filename: string }) => item.original_filename === 'taxi.pdf')
    const exception = uploaded.body.exceptions.find((entry: { batch_item_id: string }) => entry.batch_item_id === unreadable.id)
    await api.post(`/api/batches/${batchId}/exceptions/${exception.id}/resolve`).send({ pairWithItemId: invoice.id }).expect(400, { message: '行程单合并功能已停用，请删除该行程单' })

    const detail = await api.get(`/api/batches/${batchId}`).expect(200)
    expect(detail.body.items).toContainEqual(expect.objectContaining({ id: unreadable.id, kind: 'invoice', paired_item_id: null }))
    expect(detail.body.exceptions).toContainEqual(expect.objectContaining({ id: exception.id, status: 'open' }))
  })

  it('runs the reimbursement workbench upload, exclusion, exception, reorder, export, and ownership flows', async () => {
    const api = request(await testServers.listen(app()))
    await api.put('/api/rules/item-types').send({ key: 'Taxi test item', default_category: '交通费', keywords: ['TAXI'] }).expect(200)
    const created = await api.post('/api/batches').send({ title: '七月报销' }).expect(201)
    const batchId = created.body.batch.id as string
    const initialUpload = await api.post(`/api/batches/${batchId}/items`)
      .attach('files', await pdf('TAXI', 2), 'taxi.pdf')
      .attach('files', await chinesePdf('航空运输电子客票行程单'), 'taxi-行程单.pdf')
      .expect(201)
    const invoice = initialUpload.body.items[0]
    expect(invoice).toMatchObject({ classification_category: '交通费', classification_status: 'auto' })
    expect(initialUpload.body).toMatchObject({ excluded_itineraries: [], exceptions: [], attachments: [{ original_filename: 'taxi-行程单.pdf' }] })

    const scanPdfDoc = await PDFDocument.create()
    scanPdfDoc.addPage([200, 200]).drawRectangle({ x: 20, y: 40, width: 160, height: 120 })
    const unreadableUpload = await api.post(`/api/batches/${batchId}/items`).attach('files', Buffer.from(await scanPdfDoc.save()), 'scan.pdf').expect(201)
    const unreadable = unreadableUpload.body.items[0]
    const unreadableException = unreadableUpload.body.exceptions[0]
    expect(unreadable).toMatchObject({ classification_status: 'exception', classification_category: '无法读取-待处理' })
    expect(unreadableException).toMatchObject({ batch_item_id: unreadable.id, status: 'open' })

    const orphanUpload = await api.post(`/api/batches/${batchId}/items`).attach('files', await chinesePdf('航空运输电子客票行程单'), 'orphan-行程单.pdf').expect(201)
    expect(orphanUpload.body).toMatchObject({ items: [], exceptions: [], excluded_itineraries: [], attachments: [{ original_filename: 'orphan-行程单.pdf' }] })

    const detail = await api.get(`/api/batches/${batchId}`).expect(200)
    expect(detail.body.items).toHaveLength(2)
    await request(await testServers.listen(app('a-2'))).get(`/api/batches/${batchId}`).expect(404, { message: '未找到该批次' })
    await api.get(`/api/batches/${batchId}/items/${invoice.id}/file`).expect(200).expect('content-type', /application\/pdf/)
    await request(await testServers.listen(app('a-2'))).get(`/api/batches/${batchId}/items/${invoice.id}/file`).expect(404, { message: '未找到该发票文件' })
    await request(await testServers.listen(app('a-2'))).get(`/api/batches/${batchId}/export.xlsx`).expect(404, { message: '未找到该批次' })
    await request(await testServers.listen(app('a-2'))).get(`/api/batches/${batchId}/export.pdf`).expect(404, { message: '未找到该批次' })
    await request(await testServers.listen(app('a-2'))).patch(`/api/batches/${batchId}/items/${unreadable.id}`).send({ classification_category: '快递费' }).expect(404, { message: '未找到该批次' })
    await request(await testServers.listen(app('a-2'))).patch(`/api/batches/${batchId}/items/reorder`).send({ order: detail.body.items.map((item: { id: string }) => item.id) }).expect(404, { message: '未找到该批次' })

    await api.patch(`/api/batches/${batchId}/items/${unreadable.id}`).send({ amount: 0.009 }).expect(400, { message: '金额最多只能保留两位小数' })
    await api.patch(`/api/batches/${batchId}/items/${unreadable.id}`).send({ classification_category: '快递费', amount: 321.45, note: '客户资料寄送', confirm_information: true }).expect(200)
    await api.patch(`/api/batches/${batchId}/items/${invoice.id}`).send({ classification_category: '交通费', amount: 48, note: '', confirm_information: true }).expect(200)
    const reordered = [unreadable.id, invoice.id]
    await api.patch(`/api/batches/${batchId}/items/reorder`).send({ order: reordered }).expect(200)
    const afterReorder = await api.get(`/api/batches/${batchId}`).expect(200)
    expect(afterReorder.body.items.map((item: { id: string }) => item.id)).toEqual(reordered)

    const xlsx = await api.get(`/api/batches/${batchId}/export.xlsx`).buffer(true).parse((response, callback) => {
      const chunks: Buffer[] = []
      response.on('data', (chunk: Buffer) => chunks.push(chunk))
      response.on('end', () => callback(null, Buffer.concat(chunks)))
    }).expect(200)
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(xlsx.body)
    const sheet = workbook.getWorksheet('报销台账')!
    expect(sheet.getRow(1).values).toEqual([
      undefined,
      '序号',
      '开票日期',
      '发票名称',
      '归属的报销类目',
      '金额',
      '发票类型',
      '税额',
      '备注',
      '发票附件',
    ])
    expect(sheet.getRow(2).values).toEqual([
      undefined,
      1,
      undefined,
      'scan.pdf',
      '快递费',
      321.45,
      '普通发票',
      undefined,
      '客户资料寄送',
      '',
    ])
    const rows = sheet.getColumn(3).values.slice(2)
    expect(rows).toEqual(['scan.pdf', 'taxi.pdf'])
    repository.updatePdfExportSettings({
      separator: '-',
      fields: ['sequence', 'reimbursement_date', 'filename', 'category', 'amount'],
    }, { authUserId: 'admin-1', displayName: 'Administrator' })
    const exportedPdf = await api.get(`/api/batches/${batchId}/export.pdf`).buffer(true).parse((response, callback) => {
      const chunks: Buffer[] = []
      response.on('data', (chunk: Buffer) => chunks.push(chunk))
      response.on('end', () => callback(null, Buffer.concat(chunks)))
    }).expect(200)
    expect((await PDFDocument.load(exportedPdf.body)).getPageCount()).toBe(3)
    const exportedParser = new PDFParse({ data: exportedPdf.body })
    const exportedText = (await exportedParser.getText()).text
    await exportedParser.destroy()
    expect(exportedText).toMatch(/序号\s+1\s*-\s*报销日期\s+2026-07-17/u)
    expect(exportedText).not.toContain('报销人')
    expect(exportedText).toMatch(/文件\s+scan\.pdf\s*-\s*类目\s+快递费/u)
    expect(exportedText).toContain('金额 ¥321.45')
  }, 15_000)

  it('requires an explicit item type before changing an ambiguous invoice default and records the audit', async () => {
    const api = request(await testServers.listen(app()))
    await api.put('/api/rules/item-types').send({ key: 'Defaultable test item', default_category: '快递费', keywords: ['TARGET'] }).expect(200)
    await api.put('/api/rules/item-types').send({ key: 'Competing test item', default_category: '交通费', keywords: ['OTHERR'] }).expect(200)
    const defaultsBatch = (await api.post('/api/batches').send({ title: '默认分类' }).expect(201)).body.batch.id as string
    const defaultsUpload = await api.post(`/api/batches/${defaultsBatch}/items`).attach('files', await pdf('TARGET OTHERR'), 'default.pdf').expect(201)
    const defaultsException = defaultsUpload.body.exceptions[0]
    expect(defaultsException.item_type_candidates).toEqual(expect.arrayContaining([
      { key: 'Defaultable test item', default_category: '快递费' },
      { key: 'Competing test item', default_category: '交通费' },
    ]))
    const defaultsDetail = await api.get(`/api/batches/${defaultsBatch}`).expect(200)
    expect(defaultsDetail.body.exceptions[0].item_type_candidates).toEqual(expect.arrayContaining([
      { key: 'Defaultable test item', default_category: '快递费' },
      { key: 'Competing test item', default_category: '交通费' },
    ]))
    await api.post(`/api/batches/${defaultsBatch}/exceptions/${defaultsException.id}/resolve`).send({ category: '交通费', applyAsDefault: true }).expect(400, { message: '该票据同时命中多个开票项目，请明确指定 itemTypeKey 后再设为默认分类。' })
    expect((await api.get('/api/rules/state').expect(200)).body.item_types).toContainEqual(expect.objectContaining({ key: 'Defaultable test item', default_category: '快递费' }))
    await api.post(`/api/batches/${defaultsBatch}/exceptions/${defaultsException.id}/resolve`).send({ category: '交通费', applyAsDefault: false }).expect(200)

    const explicitBatch = (await api.post('/api/batches').send({ title: '明确项目默认分类' }).expect(201)).body.batch.id as string
    const explicitUpload = await api.post(`/api/batches/${explicitBatch}/items`).attach('files', await pdf('TARGET OTHERR'), 'explicit.pdf').expect(201)
    const explicitException = explicitUpload.body.exceptions[0]
    await api.post(`/api/batches/${explicitBatch}/exceptions/${explicitException.id}/resolve`).send({ category: '交通费', applyAsDefault: true, itemTypeKey: 'Defaultable test item' }).expect(200)
    expect((await api.get('/api/rules/state').expect(200)).body.item_types).toContainEqual(expect.objectContaining({ key: 'Defaultable test item', default_category: '交通费' }))
    expect((await api.get('/api/audit').expect(200)).body.audit).toContainEqual(expect.objectContaining({ action: 'item_type_moved', categoryName: 'Defaultable test item', summary: '异常处理设为默认分类：Defaultable test item → 交通费' }))
  }, 15_000)

  it('protects its internal health endpoint', async () => {
    await request(await testServers.listen(app())).get('/internal/platform/health').expect(401)
    await request(await testServers.listen(app())).get('/internal/platform/health').set('x-trada-internal-token', 'dev-internal-token').expect(200, { ok: true })
  })

  it('derives the reimbursement person from the authenticated owner instead of accepting a per-invoice override', async () => {
    const api = request(await testServers.listen(app()))
    const batchId = (await api.post('/api/batches').send({ title: '报销人边界' }).expect(201)).body.batch.id as string
    const uploaded = await api.post(`/api/batches/${batchId}/items`).attach('files', await pdf('courier'), 'owner.pdf').expect(201)
    const itemId = uploaded.body.items[0].id as string

    await api.patch(`/api/batches/${batchId}/items/${itemId}`)
      .send({ reimbursement_person: '冒充的报销人' })
      .expect(400, { message: '报销人由当前登录身份确定，不能在发票上修改' })

    const detail = await api.get(`/api/batches/${batchId}`).expect(200)
    expect(detail.body.items[0]).not.toHaveProperty('reimbursement_person')
  })

  it('uploads per-invoice attachments in multiple formats, enforces safe download headers, and aligns exported PDF page numbers with Excel', async () => {
    const api = request(await testServers.listen(app()))
    const batchId = (await api.post('/api/batches').send({ title: '发票附件导出' }).expect(201)).body.batch.id as string
    const uploaded = await api.post(`/api/batches/${batchId}/items`)
      .attach('files', await pdf('courier'), 'invoice-1.pdf')
      .expect(201)
    const itemId = uploaded.body.items[0].id as string
    await api.patch(`/api/batches/${batchId}/items/${itemId}`).send({ classification_category: '快递费', amount: 88 }).expect(200)

    const pngBuffer = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a,
      0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
      0x00, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x01,
      0x08, 0x02, 0x00, 0x00, 0x00, 0x90, 0x77, 0x53, 0xde,
      0x00, 0x00, 0x00, 0x0c, 0x49, 0x44, 0x41, 0x54,
      0x08, 0xd7, 0x63, 0xf8, 0xcf, 0xc0, 0x00, 0x00,
      0x03, 0x01, 0x01, 0x00, 0x18, 0xdd, 0x8d, 0xb0,
      0x00, 0x00, 0x00, 0x00, 0x49, 0x45, 0x4e, 0x44,
      0xae, 0x42, 0x60, 0x82,
    ])
    const docxBuffer = Buffer.from([0x50, 0x4b, 0x03, 0x04, 0x14, 0x00])
    const extraPdf = await pdf('EXTRA PROOF PDF')

    await api.post(`/api/batches/${batchId}/items/${itemId}/attachments`)
      .attach('files', Buffer.from('not-zip'), 'spoof.docx')
      .expect(400)

    const attachResponse = await api.post(`/api/batches/${batchId}/items/${itemId}/attachments`)
      .attach('files', pngBuffer, 'pay.png')
      .attach('files', extraPdf, 'proof.pdf')
      .attach('files', docxBuffer, 'memo.docx')
      .expect(201)
    expect(attachResponse.body.attachments).toHaveLength(3)
    expect(attachResponse.body.attachments.every((entry: { batch_item_id: string | null }) => entry.batch_item_id === itemId)).toBe(true)

    const pngAtt = attachResponse.body.attachments.find((entry: { original_filename: string }) => entry.original_filename === 'pay.png')
    const docxAtt = attachResponse.body.attachments.find((entry: { original_filename: string }) => entry.original_filename === 'memo.docx')
    const pngDownload = await api.get(`/api/batches/${batchId}/attachments/${pngAtt.id}/file`).expect(200)
    expect(pngDownload.headers['content-disposition']).toMatch(/^inline;/u)
    expect(pngDownload.headers['x-content-type-options']).toBe('nosniff')
    const docxDownload = await api.get(`/api/batches/${batchId}/attachments/${docxAtt.id}/file`).expect(200)
    expect(docxDownload.headers['content-disposition']).toMatch(/^attachment;/u)
    expect(docxDownload.headers['x-content-type-options']).toBe('nosniff')

    const xlsxRes = await api.get(`/api/batches/${batchId}/export.xlsx`).buffer(true).parse((response, callback) => {
      const chunks: Buffer[] = []
      response.on('data', (chunk: Buffer) => chunks.push(chunk))
      response.on('end', () => callback(null, Buffer.concat(chunks)))
    }).expect(200)
    const workbook = new ExcelJS.Workbook()
    await workbook.xlsx.load(xlsxRes.body)
    const sheet = workbook.getWorksheet('报销台账')!
    expect(sheet.getRow(2).getCell(9).value).toBe('PDF第2页（pay.png）；PDF第3页（proof.pdf）；独立附件：序号01-memo.docx')

    const pdfRes = await api.get(`/api/batches/${batchId}/export.pdf`).buffer(true).parse((response, callback) => {
      const chunks: Buffer[] = []
      response.on('data', (chunk: Buffer) => chunks.push(chunk))
      response.on('end', () => callback(null, Buffer.concat(chunks)))
    }).expect(200)
    const mergedPdf = await PDFDocument.load(pdfRes.body)
    expect(mergedPdf.getPageCount()).toBe(3)
  }, 15_000)
})
