import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { PDFDocument } from 'pdf-lib'
import request from 'supertest'
import sharp from 'sharp'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createApp, extractInvoiceAmountCents, extractInvoiceIdentity, recognizeInvoiceAmount } from './createApp.js'
import { createRepository, type Repository } from './repository.js'
import { createExpensesApiTestFixture } from '../tests/fixtures/createAppTestFixture.js'

describe('Expenses API', { timeout: 30_000 }, () => {
  let directory = ''; let repository: Repository
  const { testServers, app, pdf, chinesePdf, gbkRailwayOverlayPdf } = createExpensesApiTestFixture(() => ({ directory, repository }))
  beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), 'expenses-')); repository = createRepository({ sqlitePath: join(directory, 'rules.sqlite') }) })
  afterEach(async () => { await testServers.closeAll(); vi.restoreAllMocks(); vi.unstubAllGlobals(); repository.close(); await rm(directory, { force: true, recursive: true }) })

  it('only accepts the lowercase total when it matches the uppercase total on the 价税合计 line', () => {
    expect(extractInvoiceAmountCents('价税合计（大写）壹佰零肆元整（小写）￥104.00')).toBe(10400)
    expect(extractInvoiceAmountCents('价税合计（大写）柒佰零贰元整 （小写）¥702.00 税额 ￥39.74')).toBe(70200)
    expect(extractInvoiceAmountCents('价税合计（大写）壹仟贰佰叁拾肆元伍角陆分（小写）￥1,234.56')).toBe(123456)
    expect(extractInvoiceAmountCents('价 税 合 计（大 写）伍拾玖元壹角贰分（小 写）¥ 59.12')).toBe(5912)
    expect(extractInvoiceAmountCents('价税合计（大写）壹佰零伍元整（小写）￥104.00')).toBeNull()
    expect(extractInvoiceAmountCents('价税合计（小写）￥104.00 项目金额￥99.00 税额￥5.00')).toBeNull()
    expect(extractInvoiceAmountCents('金额 702.00 税额 ￥39.74')).toBeNull()
    expect(extractInvoiceAmountCents('总额: 1,234.56')).toBeNull()
    expect(extractInvoiceAmountCents('没有金额字段')).toBeNull()
    expect(recognizeInvoiceAmount('12306 客服提醒 票价 261.00')).toEqual({ amountCents: null, status: 'missing' })
    expect(recognizeInvoiceAmount('12306 出行提醒 G6102 票价 261.00')).toEqual({ amountCents: null, status: 'missing' })
    const sparseRailwayText = `12306 G6102 ${'铁路购票服务说明'.repeat(12)} 261.00`
    expect(recognizeInvoiceAmount(sparseRailwayText)).toEqual({ amountCents: null, status: 'missing' })
    expect(recognizeInvoiceAmount(`${sparseRailwayText} 48.00`)).toEqual({ amountCents: null, status: 'missing' })
    expect(recognizeInvoiceAmount(`12306 G6102 ${'铁路购票服务说明'.repeat(12)} 2026.07`)).toEqual({ amountCents: null, status: 'missing' })
    expect(recognizeInvoiceAmount(`12306 G6102 ${'铁路购票服务说明'.repeat(12)} 1.23`)).toEqual({ amountCents: null, status: 'missing' })
    expect(recognizeInvoiceAmount(`12306 G6102 ${'铁路购票服务说明'.repeat(12)} 20000.50`)).toEqual({ amountCents: null, status: 'missing' })
    const sparseDownloadedRailwayText = '12306 95306 :26319166100009690312 Shanghaihongqiao G1822 Shangqiu 2026 07 18 15:32 16 05C :373.00 5001021995****4073 :6610074086071995850862026 :91310112MACXFTQ993 :2026 07 25'
    expect(recognizeInvoiceAmount(sparseDownloadedRailwayText)).toEqual({ amountCents: 37_300, status: 'verified' })
    const foxitObjectOrderRailwayText = '电子发票（铁路电子客票） 发票号码26429121050003452375 汉口 G1042 长沙南 06车16C号 二等座 票价: 电子客票号2105074086072492475092026 买票请到12306 发货请到95306 212.00'
    expect(recognizeInvoiceAmount(foxitObjectOrderRailwayText)).toEqual({ amountCents: 21_200, status: 'verified' })
  })

  it.each([
    ['26000000000000000001.pdf', '12306 95306 :26000000000000000001 Shanghaihongqiao G1822 Shangqiu 16 05C :373.00 :6600000000000000000000001', 37_300],
    ['26000000000000000002.pdf', '12306 95306 :26000000000000000002 Shangqiu G861 Zhengzhoudong 03 09C :89.00 :6600000000000000000000002', 8_900],
    ['26000000000000000003.pdf', '12306 95306 :26000000000000000003 Changshanan G232 Nanchangxi 03 03C :37.50 :6600000000000000000000003', 3_750],
    ['26000000000000000004.pdf', '电子发票（铁路电子客票） 发票号码26000000000000000004 汉口 G1042 长沙南 06车16C号 二等座 票价: 电子客票号6600000000000000000000004 买票请到12306 发货请到95306 212.00', 21_200],
    ['26000000000000000005.pdf', '电子发票（铁路电子客票） 发票号码26000000000000000005 郑州东 G317 长沙南 16车12B号 二等座 票价: 电子客票号6600000000000000000000005 买票请到12306 发货请到95306 448.00', 44_800],
    ['26000000000000000006 2.pdf', '电子发票（铁路电子客票） 发票号码26000000000000000006 长沙南 G1370 上海虹桥 15车08D号 二等座 票价: 电子客票号6600000000000000000000006 买票请到12306 发货请到95306 570.00', 57_000],
    ['26000000000000000007.pdf', '电子发票（铁路电子客票） 发票号码26000000000000000007 长沙南 G1156 汉口 14车16D号 二等座 票价: 电子客票号6600000000000000000000007 买票请到12306 发货请到95306 202.00', 20_200],
  ])('recognizes the exact fare from downloaded railway variant %s', (_filename, text, expectedAmountCents) => {
    expect(recognizeInvoiceAmount(text)).toEqual({ amountCents: expectedAmountCents, status: 'verified' })
  })

  it('recognizes invoice totals below one yuan from financial-uppercase jiao and fen', () => {
    expect(extractInvoiceAmountCents('价税合计（大写）壹角贰分（小写）￥0.12')).toBe(12)
    expect(extractInvoiceAmountCents('价税合计（大写）贰分（小写）￥0.02')).toBe(2)
    expect(extractInvoiceAmountCents('价税合计（大写）壹角贰分（小写）￥.12')).toBe(12)
    expect(extractInvoiceAmountCents('价税合计（大写）壹角贰分（小写）￥0.13')).toBeNull()
  })

  it('recognizes totals when electronic invoice PDFs emit both labels before their values', () => {
    const extractedInPdfObjectOrder = [
      '价税合计（大写）',
      '（小写）',
      '备注 开票人：',
      '26442000006351521206',
      '¥548.90 ¥32.93',
      '伍佰捌拾壹圆捌角叁分',
      '¥581.83',
      '丁宁',
    ].join('\n')

    expect(extractInvoiceAmountCents(extractedInPdfObjectOrder)).toBe(58183)
    expect(extractInvoiceAmountCents(extractedInPdfObjectOrder.replace('¥581.83', '¥581.84'))).toBeNull()
    expect(extractInvoiceAmountCents('价税合计（大写）（小写） 66.73¥513.27¥66.73¥580.00 伍佰捌拾圆整')).toBe(58000)
    expect(extractInvoiceAmountCents('价税合计（大写）（小写） 846.93¥ 捌佰肆拾陆圆玖角叁分 838.54¥')).toBe(84693)
    expect(extractInvoiceAmountCents('价税合计（大写）（小写） 0.11¥0.01¥ 壹角贰分 0.12¥')).toBe(12)
  })

  it('uses the unique uppercase total when toll invoice PDFs omit the lowercase total', () => {
    const tollPdfObjectOrder = [
      '项目名称 车牌号 车辆类型 通行日期起 通行日期止 金额 税率/征收率 税额',
      '合计',
      '价税合计（大写）（小写）',
      '备注 开票人：',
      '20260701000123456789',
      '叁圆捌角整',
    ].join('\n')

    expect(extractInvoiceAmountCents(tollPdfObjectOrder)).toBe(380)
    expect(recognizeInvoiceAmount(tollPdfObjectOrder)).toEqual({ amountCents: 380, status: 'uppercase_verified' })
    expect(extractInvoiceAmountCents(tollPdfObjectOrder.replace('叁圆捌角整', '叁圆捌角整 肆圆整'))).toBeNull()
    expect(extractInvoiceAmountCents(tollPdfObjectOrder.replace('通行日期止', '开票日期'))).toBeNull()
    expect(extractInvoiceAmountCents(tollPdfObjectOrder.replace('叁圆捌角整', '壹亿零壹元整'))).toBeNull()
  })

  it('recovers toll totals from the constrained OCR table when the uppercase total is unreadable', () => {
    const taxExempt = [
      '电子发票（普通发票） 通行费',
      '项目名称 车牌号 车辆类型 通行日期起 通行日期止 金额 税率/征收率 税额',
      '*生产生活服务*代收通行费 沪ACM6892 客车 20260731 20260731 27. 55 不征税',
      '合计 妇7.55',
    ].join('\n')
    const taxed = [
      '电子发票（普通发票） 通行费',
      '项目名称 车牌号 车辆类型 通行日期起 通行日期止 金额 税率/征收率 税额',
      '*生产生活服务*通行费 沪ACM5892 客车 20260727 20260727 6. 08 3% 0. 18',
      '合计 6. 08 ¥0. 18',
    ].join('\n')
    const taxExemptWithReadableTotal = [
      '电子发票（普通发票） 通行费',
      '项目名称 车牌号 车辆类型 通行日期起 通行日期止 金额 税率/征收率 税额',
      '*生产生活服务*代收通行费 沪ACM6892 客车 20260802 20260803 19.41 不征税',
      '合计 #19.41',
    ].join('\n')
    const mergedTaxExemptOcr = [
      '电子发票（普通发票） 通行费',
      '项目名称 车牌号 车辆类型 通行日期起 通行日期止 金额 税率/征收率 税额',
      '价税合计（大写） （小写）',
      '*生产生活服务*代收通行费 沪ACM6892 客车 20260802 20260803 19.41 不征税目合计 #19.41 +',
    ].join('\n')
    const spacedTaxedOcr = [
      '电子发票（普通发票） 通行费',
      '项目名称 车牌号 车辆类型 通行日期起 通行日期止 金额 税率/征收率 税额',
      '价税合计（大写） （小写）',
      '合 计',
      '*生产生活服务*通行费 沪ACM5892 客车 20260727 20260727 6. 08 3% 0. 18',
      '合计 6. 08 y0. 18',
    ].join('\n')

    expect(recognizeInvoiceAmount(taxExempt)).toEqual({ amountCents: 2755, status: 'verified' })
    expect(recognizeInvoiceAmount(taxed)).toEqual({ amountCents: 626, status: 'verified' })
    expect(recognizeInvoiceAmount(taxExemptWithReadableTotal)).toEqual({ amountCents: 1941, status: 'verified' })
    expect(recognizeInvoiceAmount(mergedTaxExemptOcr)).toEqual({ amountCents: 1941, status: 'verified' })
    expect(recognizeInvoiceAmount(spacedTaxedOcr)).toEqual({ amountCents: 626, status: 'verified' })
    expect(extractInvoiceAmountCents(taxExempt.replace('27. 55 不征税', '27. 55 19. 41 不征税'))).toBeNull()
    expect(extractInvoiceAmountCents(taxExempt.replace('合计 妇7.55', '*生产生活服务*代收通行费 沪ACM6892 客车 20260802 20260803 19.41 不征税\n合计 46.96'))).toBeNull()
    expect(extractInvoiceAmountCents(taxed.replace('合计 6. 08 ¥0. 18', '合计 6. 08'))).toBeNull()
    expect(extractInvoiceAmountCents(taxed.replace('合计 6. 08 ¥0. 18', '合计 6. 08 ¥0. 18 ¥9.99'))).toBeNull()
    expect(extractInvoiceAmountCents(taxed.replace('合计 6. 08 ¥0. 18', '合计 6.08 2026.07'))).toBeNull()
    expect(extractInvoiceAmountCents(taxed.replace('电子发票', '车辆费用台账'))).toBeNull()
  })

  it('cross-checks a legacy tax PDF whose text layer omits the total labels', () => {
    const legacyTaxPdfText = 'https://shenzhen.chinatax.gov.cn/ 144032609110 12781947 *生产生活服务*餐费 ¥417.92 ¥25.08 ¥443.00 肆佰肆拾叁圆整'
    expect(extractInvoiceAmountCents(legacyTaxPdfText)).toBe(44300)
    expect(extractInvoiceAmountCents(legacyTaxPdfText.replace('chinatax.gov.cn', 'example.com'))).toBeNull()
  })

  it('extracts a stable invoice identity from clean and spaced OCR text', () => {
    expect(extractInvoiceIdentity('发票代码：131002261015\n发票号码：14922234')).toBe('131002261015:14922234')
    expect(extractInvoiceIdentity('发祭代矾 _“13100 2261015\n发票号码 : 1492 2 234')).toBe('131002261015:14922234')
    expect(extractInvoiceIdentity('只有发票号码：14922234')).toBeNull()
  })

  it('re-recognizes legacy electronic PDFs without overwriting a manually maintained amount', async () => {
    const api = request(await testServers.listen(app()))
    const batchId = (await api.post('/api/batches').send({ title: '旧批次' }).expect(201)).body.batch.id as string
    const uploaded = await api.post(`/api/batches/${batchId}/items`)
      .attach('files', await chinesePdf('交通运输服务 价税合计（大写） 伍拾玖元壹角贰分 （小写）¥59.12'), '享道电子发票.pdf')
      .expect(201)
    const itemId = uploaded.body.items[0].id as string
    const db = new DatabaseSync(join(directory, 'rules.sqlite'))
    db.prepare("update expenses_batch_items set recognition_method = 'none', amount_cents = 8888, amount_verification_status = 'manual', information_confirmed = 1 where id = ?").run(itemId)
    db.close()

    const refreshed = await api.post(`/api/batches/${batchId}/recognize-missing`).expect(200)
    expect(refreshed.body.items[0]).toMatchObject({
      recognition_method: 'pdf_text',
      requires_manual_review: false,
      information_confirmed: true,
      amount_cents: 8888,
      amount_verification_status: 'manual',
    })
  })

  it('re-runs file recognition with the module selected during visual review', async () => {
    const recognizedText = '电子发票 项目名称 *餐饮服务*餐费 价税合计（大写）柒佰零贰圆整（小写）¥702.00'
    const reviewApp = createApp(repository, {
      storageDir: join(directory, 'uploads'),
      authOverride: { authUserId: 'a-1', username: 'operator', displayName: 'Operator', isPlatformAdmin: true },
      ocrPage: async () => recognizedText,
    })
    const api = request(await testServers.listen(reviewApp))
    const batchId = (await api.post('/api/batches').send({ title: '提交前复核' }).expect(201)).body.batch.id as string
    const invoiceImage = await sharp({ create: { width: 1200, height: 800, channels: 3, background: '#fff' } }).png().toBuffer()
    const uploaded = await api.post(`/api/batches/${batchId}/items`)
      .attach('files', invoiceImage, '待复核发票.png')
      .expect(201)
    const itemId = uploaded.body.items[0].id as string
    const db = new DatabaseSync(join(directory, 'rules.sqlite'))
    db.prepare("update expenses_batch_items set extracted_text = '', extracted_text_excerpt = '', matched_item_type_keys_json = '[]', classification_category = '办公费', amount_cents = 100, amount_verification_status = 'manual' where id = ?").run(itemId)
    db.close()

    const recognized = await api.post(`/api/batches/${batchId}/items/${itemId}/recognize`)
      .send({ category: '招待费' })
      .expect(200)

    expect(recognized.body.item).toMatchObject({
      recognition_method: 'ocr',
      classification_category: '招待费',
      classification_status: 'confirmed',
      amount_cents: 70200,
      amount_verification_status: 'verified',
      information_confirmed: true,
    })
    expect(recognized.body.item.extracted_text_excerpt).toContain('餐饮服务')
    await api.post(`/api/batches/${batchId}/items/${itemId}/recognize`).send({ category: '不存在的模块' }).expect(400, { message: '请选择有效的识别模块' })
  })

  it('exposes the system PDF export setting only to platform administrators', async () => {
    const normalApi = request(await testServers.listen(app('a-1', false)))
    await normalApi.get('/api/settings/pdf-export').expect(403, { message: '仅平台管理员可以查看 PDF 导出设置' })
    await normalApi.patch('/api/settings/pdf-export').send({}).expect(403, { message: '仅平台管理员可以修改 PDF 导出设置' })

    const adminApi = request(await testServers.listen(createApp(repository, {
      storageDir: join(directory, 'uploads'),
      authOverride: { authUserId: 'admin-1', username: 'admin', displayName: 'Administrator', isPlatformAdmin: true },
      ocrPage: async () => '',
    })))
    await adminApi.get('/api/settings/pdf-export').expect(200, {
      can_manage: true,
      config: { separator: '/', fields: ['sequence', 'filename', 'category', 'amount'] },
    })

    const legacyDb = new DatabaseSync(join(directory, 'rules.sqlite'))
    legacyDb.prepare('update expenses_settings set value_json = ? where key = ?').run(JSON.stringify({
      top_left: { fields: ['sequence', 'reimbursement_date'], separator: '-' },
      top_right: { fields: ['filename'], separator: '/' },
      bottom_left: { fields: ['category'], separator: '/' },
      bottom_right: { fields: ['amount'], separator: '/' },
    }), 'pdf_export')
    legacyDb.close()
    await adminApi.get('/api/settings/pdf-export').expect(200, {
      can_manage: true,
      config: { separator: '-', fields: ['sequence', 'reimbursement_date', 'filename', 'category', 'amount'] },
    })
    const config = {
      separator: '-' as const,
      fields: ['sequence', 'reimbursement_date', 'filename', 'amount', 'category'] as const,
    }
    await adminApi.patch('/api/settings/pdf-export').send(config).expect(200, { can_manage: true, config })
    await normalApi.get('/api/settings/pdf-export').expect(403, { message: '仅平台管理员可以查看 PDF 导出设置' })
    await adminApi.patch('/api/settings/pdf-export').send({ ...config, fields: ['sequence', 'sequence'] }).expect(400, { message: 'PDF 信息栏不能重复选择相同信息' })
    await adminApi.patch('/api/settings/pdf-export').send({ ...config, fields: ['sequence', 'reimbursement_date', 'category', 'amount', 'filename', 'note', 'sequence'] }).expect(400, { message: 'PDF 信息栏最多选择 6 项信息' })
  })

  it('allows ordinary users to use their own workbench but denies shared rule administration', async () => {
    const ordinaryApi = request(await testServers.listen(app('ordinary-1', false)))

    await ordinaryApi.post('/api/batches').send({ title: '本人报销' }).expect(201)
    await ordinaryApi.get('/api/rules/state').expect(200)
    await ordinaryApi.put('/api/rules/categories').send({ name: '越权分类', form: '费用报销' }).expect(403)
    await ordinaryApi.delete('/api/rules/categories/交通费').expect(403)
    await ordinaryApi.put('/api/rules/item-types').send({ key: '越权项目', default_category: '交通费' }).expect(403)
    await ordinaryApi.patch('/api/rules/item-types/出租车/category').send({ default_category: '办公费' }).expect(403)
    await ordinaryApi.delete('/api/rules/item-types/出租车').expect(403)
    await ordinaryApi.post('/api/rules/import').attach('file', Buffer.from('{"categories":[],"item_types":[]}'), 'rules.json').expect(403)
    await ordinaryApi.post('/api/rules/test').attach('file', await pdf('invoice text'), 'invoice.pdf').expect(403)
    expect(await readdir(join(directory, 'uploads', '.rule-tests')).catch(() => [])).toEqual([])
    await ordinaryApi.get('/api/rules/backups').expect(403)
    await ordinaryApi.get('/api/rules/backups/missing/download').expect(403)
    await ordinaryApi.get('/api/rules/export/current').expect(403)
    await ordinaryApi.get('/api/rules/export/effective').expect(403)
    await ordinaryApi.get('/api/audit').expect(403)
  })

  it('recognizes taxi receipt images, warns about same-batch duplicates, previews images, and merges them into PDF', async () => {
    const storageDir = join(directory, 'uploads')
    const ocrText = '车费发票\n发票代码：131002261015\n发票号码：14922234\n金额 48.00元'
    const imageApp = createApp(repository, {
      storageDir,
      authOverride: { authUserId: 'a-1', username: 'operator', displayName: 'Operator', isPlatformAdmin: false },
      ocrPage: async () => ocrText,
    })
    const api = request(await testServers.listen(imageApp))
    const batchId = (await api.post('/api/batches').send({ title: '出租车票图片' }).expect(201)).body.batch.id as string
    const firstImage = await sharp({ create: { width: 640, height: 320, channels: 3, background: '#ffffff' } }).withMetadata({ orientation: 6 }).jpeg().toBuffer()
    const secondImage = await sharp({ create: { width: 320, height: 640, channels: 3, background: '#eeeeee' } }).png().toBuffer()

    const first = await api.post(`/api/batches/${batchId}/items`).attach('files', firstImage, '出租车票.jpg').expect(201)
    expect(first.body.items[0]).toMatchObject({ classification_category: '交通费', amount_cents: null, information_confirmed: false, amount_verification_status: 'missing', duplicate_warning: null })
    const firstItemId = first.body.items[0].id as string

    const exactDuplicate = await api.post(`/api/batches/${batchId}/items`).attach('files', firstImage, '出租车票-重复照片.jpg').expect(201)
    expect(exactDuplicate.body.items[0].duplicate_warning).toEqual({ duplicate_of_item_id: firstItemId, reason: '发票代码和号码相同' })
    const duplicateItemId = exactDuplicate.body.items[0].id as string
    const updatedDuplicate = await api.patch(`/api/batches/${batchId}/items/${duplicateItemId}`).send({ amount: 48 }).expect(200)
    expect(updatedDuplicate.body.item.duplicate_warning).toEqual({ duplicate_of_item_id: firstItemId, reason: '发票代码和号码相同' })

    const sameNumber = await api.post(`/api/batches/${batchId}/items`).attach('files', secondImage, '出租车票-另一张照片.png').expect(201)
    expect(sameNumber.body.items[0].duplicate_warning).toEqual({ duplicate_of_item_id: firstItemId, reason: '发票代码和号码相同' })

    await api.get(`/api/batches/${batchId}/items/${firstItemId}/file`).expect('Content-Type', /image\/jpeg/).expect(200)
    const duplicateExportError = { message: '还有 1 组疑似重复票据，请在分类审核中每组只保留一张后再导出。' }
    await api.get(`/api/batches/${batchId}/export.pdf`).expect(400, duplicateExportError)
    for (const itemId of [firstItemId, duplicateItemId, sameNumber.body.items[0].id as string]) {
      await api.patch(`/api/batches/${batchId}/items/${itemId}`).send({ classification_category: '交通费', amount: 48, note: '', confirm_information: true }).expect(200)
    }
    await api.get(`/api/batches/${batchId}/export.xlsx`).expect(400, duplicateExportError)
    await api.get(`/api/batches/${batchId}/export.pdf`).expect(400, duplicateExportError)
    await api.delete(`/api/batches/${batchId}/items/${duplicateItemId}`).expect(200)
    await api.delete(`/api/batches/${batchId}/items/${sameNumber.body.items[0].id as string}`).expect(200)
    const exported = await api.get(`/api/batches/${batchId}/export.pdf`).expect('Content-Type', /application\/pdf/).expect(200)
    const exportedPdf = await PDFDocument.load(exported.body as Buffer)
    expect(exportedPdf.getPageCount()).toBe(1)
    expect(exportedPdf.getPage(0).getWidth()).toBeLessThan(exportedPdf.getPage(0).getHeight())
    expect(exportedPdf.getPage(0).getHeight()).toBeGreaterThan(841)
    const changedAfterConfirmation = await api.patch(`/api/batches/${batchId}/items/${firstItemId}`).send({ note: '补充说明' }).expect(200)
    expect(changedAfterConfirmation.body.item.information_confirmed).toBe(false)
    await api.get(`/api/batches/${batchId}/export.pdf`).expect(400, { message: '还有 1 张图片票据未人工确认，请核对分类和金额后再导出。' })

    const hashOnlyApp = createApp(repository, {
      storageDir,
      authOverride: { authUserId: 'a-1', username: 'operator', displayName: 'Operator', isPlatformAdmin: false },
      ocrPage: async () => '车费发票',
    })
    const hashApi = request(await testServers.listen(hashOnlyApp))
    const hashBatchId = (await hashApi.post('/api/batches').send({ title: '文件哈希查重' }).expect(201)).body.batch.id as string
    const hashOriginal = await hashApi.post(`/api/batches/${hashBatchId}/items`).attach('files', firstImage, '纸票原件.jpg').expect(201)
    const hashDuplicate = await hashApi.post(`/api/batches/${hashBatchId}/items`).attach('files', firstImage, '纸票副本.jpg').expect(201)
    expect(hashDuplicate.body.items[0].duplicate_warning).toEqual({ duplicate_of_item_id: hashOriginal.body.items[0].id, reason: '文件内容完全相同' })
  })

  it('recognizes a 12306 railway electronic ticket from stable OCR structure and its labeled fare', async () => {
    const railwayOcrText = [
      '电子发票（铁路电子客票）',
      '发票号码：26449123471000331072 开票日期：2026年07月24日',
      '广州北 G6102 郴州西',
      '2026年07月21日 11:41开 02车04D号 一等座',
      '票价：芳 261.00',
      '电子客票号：2347173086071697756502026',
      '买票请到12306 发货请到95306',
    ].join('\n').replace('铁路电子客票', '硐荣略了宣票')
    const railwayApp = createApp(repository, {
      storageDir: join(directory, 'uploads'),
      authOverride: { authUserId: 'a-1', username: 'operator', displayName: 'Operator', isPlatformAdmin: false },
      ocrPage: async () => railwayOcrText,
    })
    const api = request(await testServers.listen(railwayApp))
    const batchId = (await api.post('/api/batches').send({ title: '12306 铁路客票' }).expect(201)).body.batch.id as string
    const ticketImage = await sharp({ create: { width: 1566, height: 1030, channels: 3, background: '#d8f5fb' } }).png().toBuffer()

    const uploaded = await api.post(`/api/batches/${batchId}/items`)
      .attach('files', ticketImage, '12306-铁路电子客票.png')
      .expect(201)

    expect(uploaded.body.excluded_itineraries).toEqual([])
    expect(uploaded.body.exceptions).toEqual([])
    expect(uploaded.body.items).toHaveLength(1)
    expect(uploaded.body.items[0]).toMatchObject({
      kind: 'invoice',
      original_filename: '12306-铁路电子客票.png',
      classification_category: '差旅费',
      classification_status: 'auto',
      amount_cents: 26_100,
      amount_verification_status: 'verified',
      requires_manual_review: true,
      information_confirmed: false,
    })
  })

  it('uploads a Foxit GBK railway PDF as travel with its exact fare', async () => {
    const api = request(await testServers.listen(app()))
    const batchId = (await api.post('/api/batches').send({ title: 'Foxit 铁路客票' }).expect(201)).body.batch.id as string

    const uploaded = await api.post(`/api/batches/${batchId}/items`)
      .attach('files', await gbkRailwayOverlayPdf(), '26429121050003452375.pdf')
      .expect(201)

    expect(uploaded.body.exceptions).toEqual([])
    expect(uploaded.body.items).toHaveLength(1)
    expect(uploaded.body.items[0]).toMatchObject({
      original_filename: '26429121050003452375.pdf',
      classification_category: '差旅费',
      classification_status: 'auto',
      amount_cents: 21_200,
      amount_verification_status: 'verified',
      recognition_method: 'pdf_text',
    })
  })

  it('serves a server-rendered readable preview for any PDF invoice', async () => {
    const renderPdfPreview = vi.fn(async () => Buffer.from([0x89, 0x50, 0x4e, 0x47]))
    const railwayApp = createApp(repository, {
      storageDir: join(directory, 'uploads'),
      authOverride: { authUserId: 'a-1', username: 'operator', displayName: 'Operator', isPlatformAdmin: false },
      ocrPage: async () => '',
      renderPdfPreview,
    })
    const api = request(await testServers.listen(railwayApp))
    const batchId = (await api.post('/api/batches').send({ title: '铁路票据预览' }).expect(201)).body.batch.id as string
    const uploaded = await api.post(`/api/batches/${batchId}/items`)
      .attach('files', await chinesePdf('办公用品 价税合计 261.00'), '普通电子发票.pdf')
      .expect(201)
    const itemId = uploaded.body.items[0].id as string

    const preview = await api.get(`/api/batches/${batchId}/items/${itemId}/readable-preview`).expect(200)
    await api.get(`/api/batches/${batchId}/items/${itemId}/readable-preview?page=2`).expect(200)
    await api.get(`/api/batches/${batchId}/items/${itemId}/readable-preview?page=0`).expect(400)

    expect(preview.headers['content-type']).toMatch(/^image\/png/u)
    expect(preview.headers['cache-control']).toBe('private, max-age=3600')
    expect(renderPdfPreview).toHaveBeenCalledTimes(2)
    expect(renderPdfPreview).toHaveBeenNthCalledWith(1, expect.stringContaining(itemId), 1)
    expect(renderPdfPreview).toHaveBeenNthCalledWith(2, expect.stringContaining(itemId), 2)
  })

  it('retains automatically detected itineraries as separate batch attachments', async () => {
    const storageDir = join(directory, 'uploads')
    const api = request(await testServers.listen(createApp(repository, {
      storageDir,
      authOverride: { authUserId: 'a-1', username: 'operator', displayName: 'Operator', isPlatformAdmin: false },
      ocrPage: async () => '',
    })))
    const batchId = (await api.post('/api/batches').send({ title: '自动剔除行程单' }).expect(201)).body.batch.id as string

    const mixed = await api.post(`/api/batches/${batchId}/items`)
      .attach('files', await chinesePdf('出租车发票 金额 ¥48.00'), '出租车发票.pdf')
      .attach('files', await chinesePdf('航空运输电子客票行程单'), '航空行程单.pdf')
      .expect(201)

    expect(mixed.body.excluded_itineraries).toEqual([])
    expect(mixed.body.items).toHaveLength(1)
    expect(mixed.body.items[0]).toMatchObject({ kind: 'invoice', original_filename: '出租车发票.pdf' })
    expect(mixed.body.attachments).toEqual([
      expect.objectContaining({ kind: 'itinerary', original_filename: '航空行程单.pdf', media_type: 'application/pdf', status: 'active' }),
    ])
    expect(mixed.body.attachments[0]).not.toHaveProperty('stored_path')
    expect(mixed.body.exceptions).toEqual([])
    const mixedDetail = (await api.get(`/api/batches/${batchId}`).expect(200)).body
    expect(mixedDetail.items).toHaveLength(1)
    expect(mixedDetail.attachments).toHaveLength(1)
    expect((await readdir(join(storageDir, batchId))).filter((name) => name !== '.incoming')).toHaveLength(2)

    const itineraryOnly = await api.post(`/api/batches/${batchId}/items`)
      .attach('files', await chinesePdf('出租车行程单'), '单独行程单.pdf')
      .expect(201)

    expect(itineraryOnly.body).toMatchObject({ items: [], exceptions: [], excluded_itineraries: [], attachments: [{ original_filename: '单独行程单.pdf' }] })

    const railwayItinerary = await api.post(`/api/batches/${batchId}/items`)
      .attach('files', await chinesePdf('电子发票 发票号码26449123471000331072 铁路行程信息提示 行程单 电子客票号2347173086071697756502026 12306 G6102 02车04D号 一等座 票价261.00'), '26449123471000331072-电子发票-铁路行程单.pdf')
      .expect(201)

    expect(railwayItinerary.body).toMatchObject({
      items: [expect.objectContaining({ original_filename: '26449123471000331072-电子发票-铁路行程单.pdf', classification_status: 'exception' })],
      exceptions: [expect.objectContaining({ reason: '未命中任何开票项目关键词' })],
      excluded_itineraries: [],
      attachments: [],
    })

    const unreadableItinerary = await api.post(`/api/batches/${batchId}/items`)
      .attach('files', await pdf(), '扫描件-行 程 单.pdf')
      .expect(201)

    expect(unreadableItinerary.body).toMatchObject({
      items: [expect.objectContaining({ original_filename: '扫描件-行 程 单.pdf', classification_status: 'exception' })],
      exceptions: [expect.objectContaining({ reason: expect.stringContaining('无法按票面内容自动分类') })],
      excluded_itineraries: [],
      attachments: [],
    })
    const detail = (await api.get(`/api/batches/${batchId}`).expect(200)).body
    expect(detail.items).toHaveLength(3)
    expect(detail.attachments).toHaveLength(2)
    expect((await readdir(join(storageDir, batchId))).filter((name) => name !== '.incoming')).toHaveLength(5)
  })

  it('uploads, serves, isolates, and recoverably deletes standalone itinerary attachments', async () => {
    const storageDir = join(directory, 'uploads')
    const removeStoredBatchFiles = vi.fn().mockRejectedValueOnce(new Error('storage unavailable')).mockImplementation(async (storedPaths: string[]) => {
      await Promise.all(storedPaths.map((storedPath) => rm(storedPath, { force: true })))
    })
    const attachmentApp = createApp(repository, {
      storageDir,
      removeStoredBatchFiles,
      authOverride: { authUserId: 'a-1', username: 'operator', displayName: 'Operator', isPlatformAdmin: false },
    })
    const api = request(await testServers.listen(attachmentApp))
    const batchId = (await api.post('/api/batches').send({ title: '独立行程单附件' }).expect(201)).body.batch.id as string
    const uploaded = await api.post(`/api/batches/${batchId}/attachments`)
      .attach('files', await chinesePdf('出租车票行程单'), '出租车票行程单.pdf')
      .expect(201)
    const attachment = uploaded.body.attachments[0] as { id: string; original_filename: string }

    expect(uploaded.body.attachments).toEqual([
      expect.objectContaining({ kind: 'itinerary', original_filename: '出租车票行程单.pdf', media_type: 'application/pdf', status: 'active' }),
    ])
    expect(uploaded.body.attachments[0]).not.toHaveProperty('stored_path')
    await api.get(`/api/batches/${batchId}/attachments/${attachment.id}/file`).expect('content-type', /application\/pdf/).expect(200)
    await request(await testServers.listen(app('a-2'))).get(`/api/batches/${batchId}/attachments/${attachment.id}/file`).expect(404, { message: '未找到该行程单附件' })
    await request(await testServers.listen(app('a-2'))).delete(`/api/batches/${batchId}/attachments/${attachment.id}`).expect(404, { message: '未找到该批次' })

    await api.delete(`/api/batches/${batchId}/attachments/${attachment.id}`).expect(500)
    expect((await api.get(`/api/batches/${batchId}`).expect(200)).body.attachments).toContainEqual(expect.objectContaining({ id: attachment.id, status: 'deleting' }))
    await api.delete(`/api/batches/${batchId}/attachments/${attachment.id}`).expect(200, { deleted: attachment.id })
    expect((await api.get(`/api/batches/${batchId}`).expect(200)).body.attachments).toEqual([])
  })

  it('assigns one upload to an explicitly selected active category without affecting later uploads', async () => {
    const api = request(await testServers.listen(app()))
    await api.put('/api/rules/item-types').send({ key: 'Upload category test', default_category: '快递费', keywords: ['UPLOAD-CATEGORY-TEST'] }).expect(200)
    const batchId = (await api.post('/api/batches').send({ title: '指定本次上传分类' }).expect(201)).body.batch.id as string

    const assigned = await api.post(`/api/batches/${batchId}/items`)
      .field('category', '招待费')
      .attach('files', await pdf('UPLOAD-CATEGORY-TEST hospitality'), '招待发票.pdf')
      .attach('files', await chinesePdf('客户拜访 行程单'), '客户拜访-行程单.pdf')
      .expect(201)

    expect(assigned.body.excluded_itineraries).toEqual([])
    expect(assigned.body.attachments).toEqual([expect.objectContaining({ original_filename: '客户拜访-行程单.pdf' })])
    expect(assigned.body.items).toHaveLength(1)
    expect(assigned.body.items[0]).toMatchObject({
      original_filename: '招待发票.pdf',
      classification_category: '招待费',
      classification_status: 'confirmed',
    })
    expect(assigned.body.exceptions).toEqual([])

    const automatic = await api.post(`/api/batches/${batchId}/items`)
      .attach('files', await pdf('UPLOAD-CATEGORY-TEST courier'), '快递发票.pdf')
      .expect(201)
    expect(automatic.body.items[0]).toMatchObject({
      original_filename: '快递发票.pdf',
      classification_category: '快递费',
      classification_status: 'auto',
    })

    await api.post(`/api/batches/${batchId}/items`)
      .field('category', '已删除分类')
      .attach('files', await pdf('UPLOAD-CATEGORY-TEST invalid'), '无效分类.pdf')
      .expect(400, { message: '所选本次文件分类不存在，请刷新后重新选择' })
    expect((await api.get(`/api/batches/${batchId}`).expect(200)).body.items).toHaveLength(2)
  })
})
