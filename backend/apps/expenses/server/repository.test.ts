import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { createRepository, MAX_BATCH_ITEM_COUNT, MAX_BATCH_STORED_BYTES, MAX_USER_BATCH_COUNT, MAX_USER_STORED_BYTES, type Repository, type UploadBatchItem } from './repository.js'

describe('Expenses rule repository', () => {
  let directory = ''; let repository: Repository | undefined
  afterEach(async () => { repository?.close(); repository = undefined; if (directory) await rm(directory, { force: true, recursive: true }); directory = '' })

  it('persists a selected workflow, rejects IDOR and locked writes, and keeps it on migration rerun', async () => {
    directory = await mkdtemp(join(tmpdir(), 'expenses-repository-'))
    const sqlitePath = join(directory, 'rules.sqlite')
    repository = createRepository({ sqlitePath })
    const owner = { authUserId: 'owner', displayName: 'Owner' }
    const other = { authUserId: 'other', displayName: 'Other' }
    const batch = repository.createBatch('多组织报销', owner)
    const target = { connectionId: 'north', approvalCode: 'approval-north' }
    expect(() => repository!.setBatchFeishuTarget(batch.id, target, batch.updated_at, other)).toThrow('未找到该批次')
    const selected = repository.setBatchFeishuTarget(batch.id, target, batch.updated_at, owner)
    expect(selected).toMatchObject({ feishu_target_connection_id: 'north', feishu_target_approval_code: 'approval-north' })
    expect(selected.updated_at).not.toBe(batch.updated_at)
    expect(() => repository!.setBatchFeishuTarget(batch.id, { connectionId: 'primary', approvalCode: 'approval-1' }, batch.updated_at, owner)).toThrow('报销批次已变化')
    const db = new DatabaseSync(sqlitePath)
    db.prepare("update expenses_batches set status='submit_unknown' where id=?").run(batch.id)
    db.close()
    expect(() => repository!.setBatchFeishuTarget(batch.id, target, selected.updated_at, owner)).toThrow('核对回执')
    repository.close(); repository = createRepository({ sqlitePath })
    expect(repository.getBatch(batch.id, owner.authUserId)).toMatchObject({ feishu_target_connection_id: 'north', feishu_target_approval_code: 'approval-north', updated_at: selected.updated_at })
    repository.close(); repository = createRepository({ sqlitePath })
    expect(repository.getBatch(batch.id, owner.authUserId)).toMatchObject({ feishu_target_connection_id: 'north', feishu_target_approval_code: 'approval-north', updated_at: selected.updated_at })
  })

  it.each(['processing', 'unknown', 'submitted'])('preserves exporting reservations for durable %s submissions before integration startup', async (status) => {
    directory = await mkdtemp(join(tmpdir(), 'expenses-repository-'))
    const sqlitePath = join(directory, 'rules.sqlite')
    repository = createRepository({ sqlitePath })
    const actor = { authUserId: 'owner', displayName: 'Owner' }
    const batch = repository.createBatch('reserved', actor)
    const db = new DatabaseSync(sqlitePath)
    db.exec('create table expenses_feishu_submissions (batch_id text, status text)')
    db.prepare('insert into expenses_feishu_submissions values (?,?)').run(batch.id, status)
    db.prepare("update expenses_batches set status='exporting' where id=?").run(batch.id)
    db.close(); repository.close()
    repository = createRepository({ sqlitePath })
    repository.releaseBatchExport(batch.id, actor.authUserId)
    expect(repository.getBatch(batch.id, actor.authUserId)?.status).toBe('exporting')
    expect(() => repository.checkMutableBatch(batch.id, actor.authUserId)).toThrow('正在导出')
    expect(() => repository.beginBatchDeletion(batch.id, actor)).toThrow()
  })

  it('copies the production rule snapshot once without restoring later user edits', async () => {
    directory = await mkdtemp(join(tmpdir(), 'expenses-repository-'))
    const sqlitePath = join(directory, 'rules.sqlite')
    repository = createRepository({ sqlitePath })
    expect(repository.itemTypes()).toHaveLength(13)
    expect(repository.itemTypes()).toContainEqual(expect.objectContaining({ key: '高速费', default_category: '交通费', keywords: ['通行费'] }))
    repository.deleteItemType('高速费', { authUserId: 'operator-1', displayName: 'Operator' })
    repository.close(); repository = undefined

    repository = createRepository({ sqlitePath })
    expect(repository.itemTypes().some((itemType) => itemType.key === '高速费')).toBe(false)
    const db = new DatabaseSync(sqlitePath, { readOnly: true })
    expect(db.prepare('select version from expenses_initial_rule_snapshots').all()).toEqual([{ version: 'expenses-production-2026-07-19' }])
    db.close()
  })

  it('does not reintroduce superseded built-in categories from existing overrides', async () => {
    directory = await mkdtemp(join(tmpdir(), 'expenses-repository-'))
    const sqlitePath = join(directory, 'rules.sqlite')
    repository = createRepository({ sqlitePath })
    repository.close(); repository = undefined

    const db = new DatabaseSync(sqlitePath)
    db.prepare('insert into custom_rule_categories (name, original_name, form, keywords_json, required_attachments_json, note, updated_at) values (?, ?, ?, ?, ?, ?, ?)').run('商务接待', '接待费', '费用报销', JSON.stringify(['旧接待关键词']), '[]', '旧制度覆盖', '2026-07-13T00:00:00.000Z')
    db.prepare('insert into custom_item_types (key, original_key, default_category, keywords_json, context_sensitive, context_categories_json, note, updated_at) values (?, ?, ?, ?, ?, ?, ?, ?)').run('住宿', '住宿', '商务接待', JSON.stringify(['住宿专用关键词']), 1, JSON.stringify(['团建费用']), '用户维护的关键词', '2026-07-13T00:00:00.000Z')
    db.close()

    repository = createRepository({ sqlitePath })
    const effective = repository.effectiveRules()
    expect(effective.categories.map((category) => category.name)).not.toEqual(expect.arrayContaining(['商务接待', '接待费']))
    expect(effective.item_types).toContainEqual(expect.objectContaining({ key: '住宿', default_category: '招待费', context_categories: ['团建费'], keywords: ['住宿专用关键词'] }))
    expect(effective.item_types).toContainEqual(expect.objectContaining({ key: '商务接待', default_category: '招待费', keywords: ['旧接待关键词'] }))

    const exported = { categories: repository.customCategories(), item_types: repository.itemTypes() }
    expect(() => repository?.replaceCustomRules(exported, { authUserId: 'operator-1', displayName: 'Operator' })).not.toThrow()
    expect(repository.itemTypes()).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: '住宿', default_category: '招待费', context_categories: ['团建费'] }),
      expect.objectContaining({ key: '商务接待', default_category: '招待费' }),
    ]))
  })

  it('adds reimbursement metadata columns to an existing batch item table without losing rows', async () => {
    directory = await mkdtemp(join(tmpdir(), 'expenses-repository-'))
    const sqlitePath = join(directory, 'rules.sqlite')
    const db = new DatabaseSync(sqlitePath)
    db.exec(`
      create table expenses_batches (id text primary key, owner_auth_user_id text not null, title text not null, status text not null, created_at text not null, updated_at text not null);
      create table expenses_batch_items (id text primary key, batch_id text not null, kind text not null, original_filename text not null, stored_path text not null, extracted_text_excerpt text not null, classification_category text, classification_status text not null, paired_item_id text, sort_order integer not null, created_at text not null, updated_at text not null);
      create table expenses_exceptions (id text primary key, batch_id text not null, batch_item_id text not null, reason text not null, candidates_json text not null, matched_keywords_json text not null, status text not null default 'open', resolved_category text, apply_as_default integer, resolved_by text, resolved_at text, created_at text not null);
      insert into expenses_batches values ('batch-1', 'user-1', '历史批次', 'draft', '2026-01-01', '2026-01-01');
      insert into expenses_batches values ('batch-2', 'user-1', '删除重试批次', 'draft', '2026-01-01', '2026-01-01');
      insert into expenses_batch_items values ('item-1', 'batch-1', 'invoice', '历史发票.pdf', '/tmp/legacy.pdf', '', '办公费', 'confirmed', null, 0, '2026-01-01', '2026-01-01');
      insert into expenses_batch_items values ('item-2', 'batch-1', 'itinerary', '历史行程单.pdf', '/tmp/legacy-trip.pdf', '行程单', '交通费', 'confirmed', 'item-1', 1, '2026-01-01', '2026-01-01');
      insert into expenses_batch_items values ('item-3', 'batch-1', 'itinerary', '待删除行程单.pdf', '/tmp/orphan-trip.pdf', '行程单', '待人工确认', 'exception', null, 2, '2026-01-01', '2026-01-01');
      insert into expenses_batch_items values ('item-4', 'batch-1', 'itinerary', '待确认历史关联.pdf', '/tmp/suggested-trip.pdf', '行程单', '交通费', 'exception', 'item-1', 3, '2026-01-01', '2026-01-01');
      insert into expenses_batch_items values ('item-5', 'batch-2', 'itinerary', '删除重试行程单.pdf', '/tmp/deleting-trip.pdf', '行程单', '待人工确认', 'deleting', null, 0, '2026-01-01', '2026-01-01');
      insert into expenses_exceptions values ('exception-1', 'batch-1', 'item-4', '系统已匹配到发票，请人工确认是否为同一笔行程', '[]', '[]', 'open', null, null, null, null, '2026-01-01');
    `)
    db.close()

    repository = createRepository({ sqlitePath })
    expect(repository.getBatch('batch-1', 'user-1')).toMatchObject({ feishu_target_connection_id: '', feishu_target_approval_code: '', title: '历史批次' })
    expect(repository.getBatchDetail('batch-1', 'user-1')?.items[0]).toMatchObject({ id: 'item-1', amount_cents: null, note: '', upload_sequence: 1 })
    expect(repository.getBatchDetail('batch-1', 'user-1')?.items[0]).not.toHaveProperty('reimbursement_person')
    expect(repository.getBatchDetail('batch-1', 'user-1')?.items[0]).not.toHaveProperty('extracted_text')
    expect(repository.getBatchDetail('batch-1', 'user-1')?.items[1]).toMatchObject({ id: 'item-2', paired_item_id: 'item-1', classification_status: 'confirmed' })
    expect(repository.getBatchDetail('batch-1', 'user-1')?.items[2]).toMatchObject({ id: 'item-3', paired_item_id: null, classification_status: 'exception' })
    expect(repository.getBatchDetail('batch-1', 'user-1')?.exceptions).toContainEqual(expect.objectContaining({ batch_item_id: 'item-3', reason: '行程单合并功能已停用，请从当前批次删除该行程单', status: 'open' }))
    expect(repository.getBatchDetail('batch-1', 'user-1')?.items[3]).toMatchObject({ id: 'item-4', paired_item_id: 'item-1', classification_status: 'exception' })
    expect(repository.getBatchDetail('batch-1', 'user-1')?.exceptions).toContainEqual(expect.objectContaining({ id: 'exception-1', batch_item_id: 'item-4', reason: '系统已匹配到发票，请人工确认是否为同一笔行程', status: 'open' }))
    expect(repository.getBatchDetail('batch-2', 'user-1')?.items[0]).toMatchObject({ id: 'item-5', paired_item_id: null, classification_status: 'deleting' })
    repository.addBatchItems('batch-1', 'user-1', [{
      id: 'item-6',
      kind: 'invoice',
      originalFilename: '待删除.pdf',
      storedPath: '/tmp/new-invoice.pdf',
      storedSizeBytes: 1,
      mediaType: 'application/pdf',
      contentSha256: 'new-invoice',
      invoiceIdentity: null,
      extractedText: 'LEGACY_PAIR_RULE',
      extractedTextExcerpt: 'LEGACY_PAIR_RULE',
      classificationCategory: '待人工确认',
      classificationStatus: 'exception',
      reimbursementPerson: 'Operator',
      exception: { reason: '未命中任何开票项目关键词', candidates: [], matchedKeywords: [] },
    }], { authUserId: 'user-1', displayName: 'Operator' })
    repository.saveItemType({ key: '历史配对保护', default_category: '交通费', keywords: ['LEGACY_PAIR_RULE'] }, { authUserId: 'user-1', displayName: 'Operator' })
    expect(repository.reclassifyRuleAffectedInvoices({ authUserId: 'user-1', displayName: 'Operator' })).toBe(1)
    expect(repository.getBatchDetail('batch-1', 'user-1')?.items.find((item) => item.id === 'item-6')).toMatchObject({ classification_category: '交通费', classification_status: 'auto' })
    expect(repository.getBatchDetail('batch-1', 'user-1')?.items.find((item) => item.id === 'item-3')).toMatchObject({ paired_item_id: null })
    expect(() => repository!.addBatchItems('batch-1', 'user-1', [{
      id: 'item-7',
      kind: 'itinerary',
      originalFilename: '新增行程单.pdf',
      storedPath: '/tmp/new-trip.pdf',
      storedSizeBytes: 1,
      mediaType: 'application/pdf',
      contentSha256: 'new-trip',
      invoiceIdentity: null,
      extractedTextExcerpt: '行程单',
      classificationCategory: '待人工确认',
      classificationStatus: 'exception',
      reimbursementPerson: 'Operator',
    }], { authUserId: 'user-1', displayName: 'Operator' })).toThrow('行程单不再进入报销队列，请仅上传发票文件')
  })

  it('migrates legacy category keywords once even when the resulting item type is renamed or deleted later', async () => {
    directory = await mkdtemp(join(tmpdir(), 'expenses-repository-'))
    const sqlitePath = join(directory, 'rules.sqlite')
    const db = new DatabaseSync(sqlitePath)
    db.exec('create table custom_rule_categories (name text primary key, original_name text, form text not null, keywords_json text not null, required_attachments_json text not null, note text not null, updated_at text not null)')
    db.prepare('insert into custom_rule_categories (name, original_name, form, keywords_json, required_attachments_json, note, updated_at) values (?, ?, ?, ?, ?, ?, ?)').run('历史分类', null, '费用报销', JSON.stringify(['历史关键词']), '[]', '', '2026-07-13T00:00:00.000Z')
    db.close()

    repository = createRepository({ sqlitePath })
    expect(repository.itemTypes()).toContainEqual(expect.objectContaining({ key: '历史分类', default_category: '历史分类', keywords: ['历史关键词'] }))
    repository.close(); repository = undefined

    const edited = new DatabaseSync(sqlitePath)
    edited.prepare('update custom_item_types set key = ?, keywords_json = ? where key = ?').run('已改名项目', JSON.stringify(['用户编辑']), '历史分类')
    edited.close()
    repository = createRepository({ sqlitePath })
    expect(repository.itemTypes().filter((itemType) => itemType.key === '已改名项目')).toEqual([expect.objectContaining({ key: '已改名项目', keywords: ['用户编辑'] })])
    repository.close(); repository = undefined

    const deleted = new DatabaseSync(sqlitePath)
    deleted.prepare('delete from custom_item_types where key = ?').run('已改名项目')
    deleted.close()
    repository = createRepository({ sqlitePath })
    expect(repository.itemTypes().some((itemType) => itemType.key === '已改名项目')).toBe(false)
    repository.close(); repository = undefined

    const ledger = new DatabaseSync(sqlitePath)
    expect(ledger.prepare('select category_name, item_type_key from expenses_category_keyword_backfills where category_name = ?').all('历史分类')).toEqual([{ category_name: '历史分类', item_type_key: '历史分类' }])
    ledger.close()
  })

  it('preserves legacy built-in category keyword replacement by suppressing bundled item types', async () => {
    directory = await mkdtemp(join(tmpdir(), 'expenses-repository-'))
    const sqlitePath = join(directory, 'rules.sqlite')
    const db = new DatabaseSync(sqlitePath)
    db.exec('create table custom_rule_categories (name text primary key, original_name text, form text not null, keywords_json text not null, required_attachments_json text not null, note text not null, updated_at text not null)')
    db.prepare('insert into custom_rule_categories (name, original_name, form, keywords_json, required_attachments_json, note, updated_at) values (?, ?, ?, ?, ?, ?, ?)').run('固定资产', '固定资产', '费用报销', JSON.stringify(['内部资产专用']), '[]', '', '2026-07-13T00:00:00.000Z')
    db.close()

    repository = createRepository({ sqlitePath })
    const effective = repository.effectiveRules()
    expect(effective.item_types).toContainEqual(expect.objectContaining({ key: '固定资产', keywords: [] }))
    expect(effective.item_types).toContainEqual(expect.objectContaining({ key: '固定资产-迁移关键词', default_category: '固定资产', keywords: ['内部资产专用'] }))
  })

  it('suppresses bundled item types during legacy imports before the next restart', async () => {
    directory = await mkdtemp(join(tmpdir(), 'expenses-repository-'))
    repository = createRepository({ sqlitePath: join(directory, 'rules.sqlite') })
    repository.replaceCustomRules({
      categories: [{ name: '固定资产', original_name: '固定资产', form: '费用报销', keywords: ['内部资产专用'], required_attachments: [] }],
    }, { authUserId: 'operator-1', displayName: 'Operator' })

    const effective = repository.effectiveRules()
    expect(effective.item_types).toContainEqual(expect.objectContaining({ key: '固定资产', keywords: [] }))
    expect(effective.item_types).toContainEqual(expect.objectContaining({ key: '固定资产-迁移关键词', default_category: '固定资产', keywords: ['内部资产专用'] }))
  })

  it('caps cumulative item count and stored bytes for each reimbursement batch', async () => {
    directory = await mkdtemp(join(tmpdir(), 'expenses-repository-'))
    repository = createRepository({ sqlitePath: join(directory, 'rules.sqlite') })
    const actor = { authUserId: 'operator-1', displayName: 'Operator' }
    const makeItem = (id: string, storedSizeBytes: number): UploadBatchItem => ({
      id,
      kind: 'invoice',
      originalFilename: `${id}.pdf`,
      storedPath: `/tmp/${id}.pdf`,
      storedSizeBytes,
      extractedTextExcerpt: '',
      classificationCategory: '快递费',
      classificationStatus: 'auto',
    })

    const countBatch = repository.createBatch('数量上限', actor)
    repository.addBatchItems(countBatch.id, actor.authUserId, Array.from({ length: MAX_BATCH_ITEM_COUNT }, (_, index) => makeItem(`count-${index}`, 0)), actor)
    expect(() => repository.addBatchItems(countBatch.id, actor.authUserId, [makeItem('count-overflow', 0)], actor)).toThrow(`该报销批次最多只能保存 ${MAX_BATCH_ITEM_COUNT} 个文件`)

    const sizeBatch = repository.createBatch('大小上限', actor)
    repository.addBatchItems(sizeBatch.id, actor.authUserId, [makeItem('size-first', MAX_BATCH_STORED_BYTES - 1)], actor)
    expect(() => repository.addBatchItems(sizeBatch.id, actor.authUserId, [makeItem('size-overflow', 2)], actor)).toThrow('该报销批次文件总大小不能超过 80 MiB')
    expect(repository.getBatchDetail(sizeBatch.id, actor.authUserId)?.items).toHaveLength(1)
    expect(repository.getBatchDetail(sizeBatch.id, actor.authUserId)?.items[0]).not.toHaveProperty('stored_path')
  })

  it('re-derives a missing special-invoice tax for batches saved by an older release', async () => {
    directory = await mkdtemp(join(tmpdir(), 'expenses-repository-'))
    const sqlitePath = join(directory, 'rules.sqlite')
    repository = createRepository({ sqlitePath })
    const actor = { authUserId: 'operator-1', displayName: 'Operator' }
    const batch = repository.createBatch('历史专票', actor)
    const extractedText = [
      '电子发票（增值税专用发票）',
      '合计',
      '价税合计（大写）（小写）',
      '服务费 项 1 283.02 283.02 6% 16.98',
      '283.02 ¥ 16.98 ¥',
      '叁佰元整 ¥300.00',
    ].join('\n')

    repository.addBatchItems(batch.id, actor.authUserId, [{
      id: 'legacy-special',
      kind: 'invoice',
      originalFilename: '小程序认证.pdf',
      storedPath: '/tmp/special.pdf',
      storedSizeBytes: 1,
      mediaType: 'application/pdf',
      contentSha256: 'legacy-special',
      invoiceIdentity: null,
      extractedText,
      extractedTextExcerpt: extractedText,
      classificationCategory: '通讯费',
      classificationStatus: 'confirmed',
      amountCents: 30_000,
      amountVerificationStatus: 'verified',
      invoiceType: '增值税专用发票',
      taxAmountCents: null,
      reimbursementPerson: actor.displayName,
    }], actor)
    repository.close()
    repository = undefined
    const legacy = new DatabaseSync(sqlitePath)
    legacy.prepare("update expenses_batch_items set invoice_type = '增值税专用发票', tax_amount_cents = null where id = 'legacy-special'").run()
    legacy.close()
    repository = createRepository({ sqlitePath })

    expect(repository.getBatchDetail(batch.id, actor.authUserId)?.items[0]).toMatchObject({
      invoice_type: '增值税专用发票',
      tax_amount_cents: 1_698,
    })
    expect(repository.getBatchExportDetail(batch.id, actor.authUserId)?.items[0]).toMatchObject({
      invoice_type: '增值税专用发票',
      tax_amount_cents: 1_698,
    })
  })

  it('assigns one stable sequence to each upload request without reusing deleted sequences', async () => {
    directory = await mkdtemp(join(tmpdir(), 'expenses-repository-'))
    repository = createRepository({ sqlitePath: join(directory, 'rules.sqlite') })
    const actor = { authUserId: 'operator-1', displayName: 'Operator' }
    const batch = repository.createBatch('分次导入', actor)
    const makeItem = (id: string): UploadBatchItem => ({
      id,
      kind: 'invoice',
      originalFilename: `${id}.pdf`,
      storedPath: `/tmp/${id}.pdf`,
      storedSizeBytes: 1,
      extractedTextExcerpt: '',
      classificationCategory: '快递费',
      classificationStatus: 'auto',
    })

    repository.addBatchItems(batch.id, actor.authUserId, [makeItem('first-a'), makeItem('first-b')], actor)
    repository.addBatchItems(batch.id, actor.authUserId, [makeItem('second')], actor)
    expect(repository.getBatchDetail(batch.id, actor.authUserId)?.items.map((item) => item.upload_sequence)).toEqual([1, 1, 2])

    repository.beginBatchItemDeletion(batch.id, 'second', actor)
    repository.deleteMarkedBatchItem(batch.id, 'second', actor)
    repository.addBatchItems(batch.id, actor.authUserId, [makeItem('third')], actor)
    expect(repository.getBatchDetail(batch.id, actor.authUserId)?.items.map((item) => [item.id, item.upload_sequence])).toEqual([
      ['first-a', 1],
      ['first-b', 1],
      ['third', 3],
    ])
  })

  it('caps total stored reimbursement files across all batches owned by one account', async () => {
    directory = await mkdtemp(join(tmpdir(), 'expenses-repository-'))
    const sqlitePath = join(directory, 'rules.sqlite')
    repository = createRepository({ sqlitePath })
    const actor = { authUserId: 'operator-1', displayName: 'Operator' }
    const makeItem = (id: string, storedSizeBytes: number): UploadBatchItem => ({
      id,
      kind: 'invoice',
      originalFilename: `${id}.pdf`,
      storedPath: `/tmp/${id}.pdf`,
      storedSizeBytes,
      extractedTextExcerpt: '',
      classificationCategory: '快递费',
      classificationStatus: 'auto',
    })

    const fullBatchCount = MAX_USER_STORED_BYTES / MAX_BATCH_STORED_BYTES
    for (let index = 0; index < MAX_USER_BATCH_COUNT; index += 1) {
      const batch = repository.createBatch(`批次 ${index}`, actor)
      repository.addBatchItems(batch.id, actor.authUserId, [makeItem(`item-${index}`, MAX_BATCH_STORED_BYTES)], actor)
    }
    const legacy = new DatabaseSync(sqlitePath)
    const insertLegacyBatch = legacy.prepare("insert into expenses_batches (id, owner_auth_user_id, title, status, created_at, updated_at) values (?, ?, ?, 'draft', ?, ?)")
    for (let index = MAX_USER_BATCH_COUNT; index <= fullBatchCount; index += 1) insertLegacyBatch.run(`legacy-${index}`, actor.authUserId, `历史批次 ${index}`, '2026-07-01T00:00:00.000Z', '2026-07-01T00:00:00.000Z')
    legacy.close()
    for (let index = MAX_USER_BATCH_COUNT; index < fullBatchCount; index += 1) repository.addBatchItems(`legacy-${index}`, actor.authUserId, [makeItem(`item-${index}`, MAX_BATCH_STORED_BYTES)], actor)
    const overflowBatch = repository.getBatch(`legacy-${fullBatchCount}`, actor.authUserId)!
    expect(() => repository.addBatchItems(overflowBatch.id, actor.authUserId, [makeItem('overflow', 1)], actor)).toThrow(`当前账号的报销文件总大小不能超过 ${Math.floor(MAX_USER_STORED_BYTES / 1024 / 1024)} MiB`)

    const otherActor = { authUserId: 'operator-2', displayName: 'Other operator' }
    const otherBatch = repository.createBatch('其他账号批次', otherActor)
    expect(() => repository.addBatchItems(otherBatch.id, otherActor.authUserId, [makeItem('other-account', MAX_BATCH_STORED_BYTES)], otherActor)).not.toThrow()
  })

  it('caps each account at six retained batches and frees a slot after deletion', async () => {
    directory = await mkdtemp(join(tmpdir(), 'expenses-repository-'))
    repository = createRepository({ sqlitePath: join(directory, 'rules.sqlite') })
    const actor = { authUserId: 'operator-1', displayName: 'Operator' }
    const fullBatches = Array.from({ length: MAX_USER_BATCH_COUNT }, (_, index) => repository!.createBatch(`批次 ${index}`, actor))
    expect(MAX_USER_BATCH_COUNT).toBe(6)
    expect(() => repository!.createBatch('超额批次', actor)).toThrow(`每个账号最多保留 ${MAX_USER_BATCH_COUNT} 个报销批次。请在报销工作台顶部的批次标签页中关闭旧批次后再试。`)
    expect(() => repository!.createBatch('其他账号批次', { authUserId: 'operator-2', displayName: 'Other operator' })).not.toThrow()

    expect(repository.deleteBatch(fullBatches[0]!.id, actor)).toEqual({ storedPaths: [] })
    expect(repository.getBatch(fullBatches[0]!.id, actor.authUserId)).toBeUndefined()
    expect(() => repository!.createBatch('释放后新批次', actor)).not.toThrow()
  })

  it('archives submitted batches outside the workbench and frees a draft slot', async () => {
    directory = await mkdtemp(join(tmpdir(), 'expenses-repository-'))
    repository = createRepository({ sqlitePath: join(directory, 'rules.sqlite') })
    const actor = { authUserId: 'operator-1', displayName: 'Operator' }
    const submitted = repository.createBatch('已提交报销', actor)
    repository.addBatchItems(submitted.id, actor.authUserId, [{
      id: 'submitted-item',
      kind: 'invoice',
      originalFilename: 'submitted.pdf',
      storedPath: '/tmp/submitted.pdf',
      storedSizeBytes: 1,
      mediaType: 'application/pdf',
      contentSha256: 'submitted-item',
      invoiceIdentity: null,
      extractedTextExcerpt: '',
      classificationCategory: '交通费',
      classificationStatus: 'confirmed',
      reimbursementPerson: actor.displayName,
    }], actor)
    repository.beginBatchExport(submitted.id, actor.authUserId)
    repository.recordBatchFeishuSubmission(submitted.id, actor.authUserId, 'instance-1', actor)

    expect(repository.listBatches(actor.authUserId)).toEqual([])
    expect(repository.getBatch(submitted.id, actor.authUserId)?.status).toBe('submitted')
    expect(() => repository.updateBatchItem(submitted.id, 'missing-item', {}, actor)).toThrow('该报销审批已提交，只能从审批进展中查看。')
    expect(() => repository.beginBatchItemDeletion(submitted.id, 'submitted-item', actor)).toThrow('该报销审批已提交，只能从审批进展中查看。')
    expect(() => repository.createBatch('新工作台批次', actor)).not.toThrow()
  })

  it('copies a submitted batch into independent editable revision rows and preserves the source', async () => {
    directory = await mkdtemp(join(tmpdir(), 'expenses-repository-'))
    repository = createRepository({ sqlitePath: join(directory, 'rules.sqlite') })
    const actor = { authUserId: 'operator-1', displayName: 'Operator' }
    const source = repository.createBatch('原始报销', actor)
    repository.addBatchUpload(source.id, actor.authUserId, [{
      id: 'source-item', kind: 'invoice', originalFilename: 'invoice.pdf', storedPath: '/tmp/source/invoice.pdf', storedSizeBytes: 321,
      mediaType: 'application/pdf', recognitionMethod: 'pdf_text', contentSha256: 'invoice-hash', invoiceIdentity: 'invoice-identity',
      extractedText: '价税合计 ¥12.34', extractedTextExcerpt: '价税合计 ¥12.34', matchedItemTypeKeys: ['住宿'],
      classificationCategory: '差旅费', classificationStatus: 'confirmed', amountCents: 1234, amountVerificationStatus: 'manual',
      invoiceType: 'vat_electronic_normal', taxAmountCents: 100, reimbursementPerson: actor.displayName,
    }], [{
      id: 'source-trip', kind: 'itinerary', originalFilename: 'trip.png', storedPath: '/tmp/source/trip.png', storedSizeBytes: 45,
      mediaType: 'image/png', contentSha256: 'trip-hash',
    }], actor)
    repository.beginBatchExport(source.id, actor.authUserId)
    repository.recordBatchFeishuSubmission(source.id, actor.authUserId, 'instance-returned', actor)

    const prepared = repository.prepareBatchRevision(source.id, 'revision-batch', '/tmp/revision-batch', {
      sourceSubmissionId: 'source-submission', connectionId: 'primary', approvalCode: 'approval-1', serialNumber: '202609020007', returnReason: '请修正费用信息',
    }, actor)
    expect(prepared.copies).toHaveLength(2)
    expect(prepared.copies.every((copy) => copy.destinationPath.startsWith('/tmp/revision-batch/'))).toBe(true)
    const copying = repository.getBatchDetail('revision-batch', actor.authUserId)!
    expect(copying.batch).toMatchObject({
      status: 'copying', title: '原始报销', feishuRevision: {
        sourceSubmissionId: 'source-submission', connectionId: 'primary', serialNumber: '202609020007', returnReason: '请修正费用信息',
      },
    })
    expect(copying.items[0]).toMatchObject({
      classification_category: '差旅费', amount_cents: 1234, amount_verification_status: 'manual', invoice_type: 'vat_electronic_normal',
    })
    expect(copying.items[0]?.id).not.toBe('source-item')
    expect(copying.attachments[0]?.id).not.toBe('source-trip')

    repository.finalizeBatchRevision('revision-batch', actor)
    const revisionItemId = repository.getBatchDetail('revision-batch', actor.authUserId)!.items[0]!.id
    repository.updateBatchItem('revision-batch', revisionItemId, { classification_category: '交通费', amount: 99.99, note: '修订后' }, actor)
    expect(repository.getBatchDetail('revision-batch', actor.authUserId)!.items[0]).toMatchObject({ classification_category: '交通费', amount_cents: 9999, note: '修订后' })
    expect(repository.getBatchDetail(source.id, actor.authUserId)!.items[0]).toMatchObject({ classification_category: '差旅费', amount_cents: 1234, note: '' })
    expect(() => repository.beginBatchDeletion(source.id, actor)).toThrow('必须保留原始批次')

    repository.markBatchResubmissionUnknown('revision-batch', actor.authUserId, actor)
    expect(() => repository.updateBatchItem('revision-batch', revisionItemId, { amount: 1 }, actor)).toThrow('重提结果仍在确认中')
    expect(() => repository.beginBatchDeletion('revision-batch', actor)).toThrow('正在处理或等待重提确认')
  })

  it('rejects a revision that would exceed the owner workbench draft storage limit while ignoring submitted archives', async () => {
    directory = await mkdtemp(join(tmpdir(), 'expenses-repository-'))
    repository = createRepository({ sqlitePath: join(directory, 'rules.sqlite') })
    const actor = { authUserId: 'operator-1', displayName: 'Operator' }
    const makeItem = (id: string, storedSizeBytes: number): UploadBatchItem => ({
      id, kind: 'invoice', originalFilename: `${id}.pdf`, storedPath: `/tmp/${id}.pdf`, storedSizeBytes,
      mediaType: 'application/pdf', contentSha256: id, invoiceIdentity: null, extractedTextExcerpt: '',
      classificationCategory: '交通费', classificationStatus: 'confirmed', reimbursementPerson: actor.displayName,
    })
    // Submitted archives must NOT consume workbench draft quota.
    for (let index = 0; index < 6; index += 1) {
      const submitted = repository.createBatch(`已提交批次 ${index}`, actor)
      repository.addBatchItems(submitted.id, actor.authUserId, [makeItem(`sub-${index}`, MAX_BATCH_STORED_BYTES)], actor)
      repository.beginBatchExport(submitted.id, actor.authUserId)
      repository.recordBatchFeishuSubmission(submitted.id, actor.authUserId, `instance-sub-${index}`, actor)
    }

    const source = repository.createBatch('含行程单的原始报销', actor)
    repository.addBatchUpload(source.id, actor.authUserId, [makeItem('source-item', 1024 * 1024)], [{
      id: 'source-trip', kind: 'itinerary', originalFilename: 'trip.pdf', storedPath: '/tmp/source-trip.pdf', storedSizeBytes: 1024 * 1024,
      mediaType: 'application/pdf', contentSha256: 'source-trip',
    }], actor)
    repository.beginBatchExport(source.id, actor.authUserId)
    repository.recordBatchFeishuSubmission(source.id, actor.authUserId, 'source-instance', actor)

    // Keep draft count (< 6) under MAX_USER_BATCH_COUNT while pushing draft bytes near MAX_USER_STORED_BYTES.
    const fullBatchCount = MAX_USER_STORED_BYTES / MAX_BATCH_STORED_BYTES
    const legacy = new DatabaseSync(join(directory, 'rules.sqlite'))
    const insertLegacyDraft = legacy.prepare("insert into expenses_batches (id, owner_auth_user_id, title, status, created_at, updated_at) values (?, ?, ?, 'draft', ?, ?)")
    const insertLegacyItem = legacy.prepare("insert into expenses_batch_items (id, batch_id, kind, original_filename, stored_path, stored_size_bytes, extracted_text, extracted_text_excerpt, matched_item_type_keys_json, classification_category, classification_status, paired_item_id, sort_order, created_at, updated_at) values (?, ?, 'invoice', 'draft.pdf', '/tmp/draft.pdf', ?, '', '', '[]', '交通费', 'confirmed', null, 0, ?, ?)")
    for (let index = 0; index < 5; index += 1) {
      insertLegacyDraft.run(`draft-${index}`, actor.authUserId, `草稿 ${index}`, '2026-07-01T00:00:00.000Z', '2026-07-01T00:00:00.000Z')
    }
    for (let index = 0; index < fullBatchCount - 1; index += 1) {
      insertLegacyItem.run(`draft-item-${index}`, `draft-${index % 5}`, MAX_BATCH_STORED_BYTES, '2026-07-01T00:00:00.000Z', '2026-07-01T00:00:00.000Z')
    }
    insertLegacyItem.run('draft-near-item', 'draft-4', MAX_BATCH_STORED_BYTES - 1024 * 1024, '2026-07-01T00:00:00.000Z', '2026-07-01T00:00:00.000Z')
    legacy.close()

    expect(() => repository.prepareBatchRevision(source.id, 'over-limit-revision', '/tmp/over-limit-revision', {
      sourceSubmissionId: 'source-submission', connectionId: 'primary', approvalCode: 'approval-code', serialNumber: '202609020008', returnReason: '请补充材料',
    }, actor)).toThrow('当前账号的报销文件总大小不能超过 480 MiB')
    expect(repository.getBatch('over-limit-revision', actor.authUserId)).toBeUndefined()
    expect(repository.getBatchDetail(source.id, actor.authUserId)?.attachments).toHaveLength(1)
  })

  it('keeps automatic amount verification when a full-form save resends the unchanged amount', async () => {
    directory = await mkdtemp(join(tmpdir(), 'expenses-repository-'))
    repository = createRepository({ sqlitePath: join(directory, 'rules.sqlite') })
    const actor = { authUserId: 'operator-1', displayName: 'Operator' }
    const batch = repository.createBatch('自动金额状态', actor)
    repository.addBatchItems(batch.id, actor.authUserId, [{
      id: 'verified-item', kind: 'invoice', originalFilename: 'verified.pdf', storedPath: '/tmp/verified.pdf', storedSizeBytes: 1,
      mediaType: 'application/pdf', recognitionMethod: 'pdf_text', contentSha256: 'verified-item', invoiceIdentity: null,
      extractedText: '价税合计（大写）贰拾玖圆陆角捌分（小写）¥29.68', extractedTextExcerpt: '价税合计 ¥29.68',
      classificationCategory: '其他', classificationStatus: 'auto', amountCents: 2968, amountVerificationStatus: 'verified', reimbursementPerson: actor.displayName,
    }], actor)

    expect(repository.updateBatchItem(batch.id, 'verified-item', { classification_category: '交通费', amount: 29.68 }, actor).item)
      .toMatchObject({ classification_category: '交通费', amount_cents: 2968, amount_verification_status: 'verified' })
    expect(repository.updateBatchItem(batch.id, 'verified-item', { amount: 29.69 }, actor).item)
      .toMatchObject({ amount_cents: 2969, amount_verification_status: 'manual' })
  })

  it('marks and deletes all workbench drafts together without touching submitted approvals', async () => {
    directory = await mkdtemp(join(tmpdir(), 'expenses-repository-'))
    repository = createRepository({ sqlitePath: join(directory, 'rules.sqlite') })
    const actor = { authUserId: 'operator-1', displayName: 'Operator' }
    const first = repository.createBatch('草稿一', actor)
    const second = repository.createBatch('草稿二', actor)
    const submitted = repository.createBatch('已提交报销', actor)
    repository.beginBatchExport(submitted.id, actor.authUserId)
    repository.recordBatchFeishuSubmission(submitted.id, actor.authUserId, 'instance-1', actor)

    const deletion = repository.beginWorkbenchDeletion(actor)
    expect(deletion.batchIds).toHaveLength(2)
    expect(new Set(deletion.batchIds)).toEqual(new Set([first.id, second.id]))
    expect(repository.getBatch(first.id, actor.authUserId)?.status).toBe('deleting')
    expect(repository.getBatch(second.id, actor.authUserId)?.status).toBe('deleting')

    repository.deleteMarkedWorkbench(deletion.batchIds, actor)
    expect(repository.getBatch(first.id, actor.authUserId)).toBeUndefined()
    expect(repository.getBatch(second.id, actor.authUserId)).toBeUndefined()
    expect(repository.getBatch(submitted.id, actor.authUserId)?.status).toBe('submitted')
  })

  it('reclassifies automatic draft items after rule changes without overwriting confirmed items', async () => {
    directory = await mkdtemp(join(tmpdir(), 'expenses-repository-'))
    repository = createRepository({ sqlitePath: join(directory, 'rules.sqlite') })
    const actor = { authUserId: 'operator-1', displayName: 'Operator' }
    const batch = repository.createBatch('现有批次', actor)
    const item = (id: string, classificationStatus: 'auto' | 'confirmed') => ({
      id,
      kind: 'invoice' as const,
      originalFilename: `${id}.pdf`,
      storedPath: `/tmp/${id}.pdf`,
      storedSizeBytes: 1,
      mediaType: 'application/pdf' as const,
      contentSha256: id,
      invoiceIdentity: null,
      extractedText: '独有代驾测试词',
      extractedTextExcerpt: '独有代驾测试词',
      classificationCategory: '交通费',
      classificationStatus,
      reimbursementPerson: actor.displayName,
    })
    repository.addBatchItems(batch.id, actor.authUserId, [item('automatic-item', 'auto'), item('confirmed-item', 'confirmed')], actor)

    repository.saveItemType({ key: '代驾新规则', default_category: '车辆费', keywords: ['独有代驾测试词'] }, actor)
    expect(repository.reclassifyRuleAffectedInvoices(actor)).toBe(1)
    expect(repository.getBatchDetail(batch.id, actor.authUserId)?.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'automatic-item', classification_category: '车辆费', classification_status: 'auto' }),
      expect.objectContaining({ id: 'confirmed-item', classification_category: '交通费', classification_status: 'confirmed' }),
    ]))
  })

  it('opens a review exception when a rule change makes an automatic draft item unclassifiable', async () => {
    directory = await mkdtemp(join(tmpdir(), 'expenses-repository-'))
    repository = createRepository({ sqlitePath: join(directory, 'rules.sqlite') })
    const actor = { authUserId: 'operator-1', displayName: 'Operator' }
    repository.saveItemType({ key: '临时规则', default_category: '交通费', keywords: ['临时关键词'] }, actor)
    const batch = repository.createBatch('规则删除批次', actor)
    repository.addBatchItems(batch.id, actor.authUserId, [{
      id: 'rule-removed-item',
      kind: 'invoice',
      originalFilename: '临时发票.pdf',
      storedPath: '/tmp/rule-removed-item.pdf',
      storedSizeBytes: 1,
      mediaType: 'application/pdf',
      contentSha256: 'rule-removed-item',
      invoiceIdentity: null,
      extractedText: '临时关键词',
      extractedTextExcerpt: '临时关键词',
      classificationCategory: '交通费',
      classificationStatus: 'auto',
      reimbursementPerson: actor.displayName,
    }], actor)

    repository.deleteItemType('临时规则', actor)
    expect(repository.reclassifyRuleAffectedInvoices(actor)).toBe(1)
    expect(repository.getBatchDetail(batch.id, actor.authUserId)).toMatchObject({
      items: [expect.objectContaining({ id: 'rule-removed-item', classification_category: '待人工确认', classification_status: 'exception' })],
      exceptions: [expect.objectContaining({ batch_item_id: 'rule-removed-item', status: 'open', reason: '未命中任何开票项目关键词' })],
    })
  })

  it('does not reclassify an existing ambiguous invoice from meal allowance wording in its filename', async () => {
    directory = await mkdtemp(join(tmpdir(), 'expenses-repository-'))
    repository = createRepository({ sqlitePath: join(directory, 'rules.sqlite') })
    const actor = { authUserId: 'operator-1', displayName: 'Operator' }
    const batch = repository.createBatch('餐补重算', actor)
    repository.addBatchItems(batch.id, actor.authUserId, [{
      id: 'meal-allowance-item',
      kind: 'invoice',
      originalFilename: '餐补2.pdf',
      storedPath: '/tmp/meal-allowance.pdf',
      storedSizeBytes: 1,
      mediaType: 'application/pdf',
      contentSha256: 'meal-allowance',
      invoiceIdentity: null,
      extractedTextExcerpt: '餐饮服务 物流辅助服务',
      classificationCategory: '待人工确认',
      classificationStatus: 'exception',
      reimbursementPerson: actor.displayName,
      exception: { reason: '多个费用类别得分相同，需要结合业务用途确认', candidates: ['快递费', '招待费'], matchedKeywords: ['物流', '餐饮服务'] },
    }], actor)

    expect(repository.reclassifyRuleAffectedInvoices({ authUserId: 'expenses-system', displayName: 'Expenses System' }, 'startup')).toBe(0)
    expect(repository.getBatchDetail(batch.id, actor.authUserId)).toMatchObject({
      items: [expect.objectContaining({ id: 'meal-allowance-item', classification_category: '待人工确认', classification_status: 'exception' })],
      exceptions: [expect.objectContaining({ batch_item_id: 'meal-allowance-item', status: 'open' })],
    })
  })

  it('reclassifies an existing railway invoice from strong PDF text regardless of filename', async () => {
    directory = await mkdtemp(join(tmpdir(), 'expenses-repository-'))
    repository = createRepository({ sqlitePath: join(directory, 'rules.sqlite') })
    const actor = { authUserId: 'operator-1', displayName: 'Operator' }
    const batch = repository.createBatch('铁路客票重算', actor)
    const sparseRailwayText = '12306 95306 :26319166100009690312 Shanghaihongqiao G1822 Shangqiu 2026 07 18 15:32 16 05C :373.00 :6610074086071995850862026'
    repository.addBatchItems(batch.id, actor.authUserId, [{
      id: 'railway-pdf-item',
      kind: 'invoice',
      originalFilename: '普通文件.pdf',
      storedPath: '/tmp/railway-pdf-item.pdf',
      storedSizeBytes: 1,
      mediaType: 'application/pdf',
      recognitionMethod: 'pdf_text',
      contentSha256: 'railway-pdf-item',
      invoiceIdentity: null,
      extractedText: sparseRailwayText,
      extractedTextExcerpt: sparseRailwayText,
      classificationCategory: '待人工确认',
      classificationStatus: 'exception',
      reimbursementPerson: actor.displayName,
      exception: { reason: '未命中任何开票项目关键词', candidates: [], matchedKeywords: [] },
    }], actor)

    expect(repository.reclassifyRuleAffectedInvoices({ authUserId: 'expenses-system', displayName: 'Expenses System' }, 'startup')).toBe(1)
    expect(repository.recalculateOpenBatchAmounts((text) => text.includes('26319166100009690312')
      ? { amountCents: 37_300, status: 'verified' }
      : { amountCents: null, status: 'missing' }, { authUserId: 'expenses-system', displayName: 'Expenses System' })).toBe(1)
    expect(repository.getBatchDetail(batch.id, actor.authUserId)).toMatchObject({
      items: [expect.objectContaining({
        id: 'railway-pdf-item',
        classification_category: '差旅费',
        classification_status: 'auto',
        amount_cents: 37_300,
        amount_verification_status: 'verified',
      })],
      exceptions: [],
    })
  })

  it('backfills electronic PDF and railway-ticket OCR amounts without touching other OCR or manual amounts', async () => {
    directory = await mkdtemp(join(tmpdir(), 'expenses-repository-'))
    repository = createRepository({ sqlitePath: join(directory, 'rules.sqlite') })
    const actor = { authUserId: 'operator-1', displayName: 'Operator' }
    const batch = repository.createBatch('金额重算', actor)
    const item = (id: string) => ({
      id, kind: 'invoice' as const, originalFilename: '数电票.pdf', storedPath: `/tmp/${id}.pdf`, storedSizeBytes: 1,
      mediaType: 'application/pdf' as const, recognitionMethod: 'pdf_text' as const, contentSha256: id, invoiceIdentity: null,
      extractedText: '价税合计（大写）（小写） 伍佰捌拾壹圆捌角叁分 ¥581.83', extractedTextExcerpt: '价税合计',
      classificationCategory: '差旅费', classificationStatus: 'auto' as const, reimbursementPerson: actor.displayName,
    })
    const railwayOcrItem = {
      id: 'railway-ocr-item', kind: 'invoice' as const, originalFilename: '12306.png', storedPath: '/tmp/12306.png', storedSizeBytes: 1,
      mediaType: 'image/png' as const, recognitionMethod: 'ocr' as const, contentSha256: 'railway-ocr', invoiceIdentity: null,
      extractedText: '发票号码26449123471000331072 广州北 G6102 郴州西 02车04D号 一等座 票价芳261.00 电子客票号2347173086071697756502026 买票请到12306',
      extractedTextExcerpt: '12306 铁路客票', classificationCategory: '差旅费', classificationStatus: 'auto' as const, reimbursementPerson: actor.displayName,
    }
    const ordinaryOcrItem = {
      ...railwayOcrItem,
      id: 'ordinary-ocr-item',
      originalFilename: '普通图片.png',
      storedPath: '/tmp/ordinary.png',
      contentSha256: 'ordinary-ocr',
      extractedText: '普通图片票据 金额581.83',
      extractedTextExcerpt: '普通图片票据',
    }
    repository.addBatchItems(batch.id, actor.authUserId, [item('amount-backfill-item'), item('second-item'), railwayOcrItem, ordinaryOcrItem], actor)
    const db = new DatabaseSync(join(directory, 'rules.sqlite'))
    db.prepare("update expenses_batch_items set amount_cents = 8888, amount_verification_status = 'manual' where id = ?").run('amount-backfill-item')
    db.close()

    const system = { authUserId: 'expenses-system', displayName: 'Expenses System' }
    expect(repository.recalculateOpenBatchAmounts((text) => text.includes('电子客票号') ? { amountCents: 26100, status: 'verified' } : { amountCents: 58183, status: 'uppercase_verified' }, system)).toBe(2)
    expect(repository.getBatchDetail(batch.id, actor.authUserId)?.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'amount-backfill-item', amount_cents: 8888, amount_verification_status: 'manual' }),
      expect.objectContaining({ id: 'second-item', amount_cents: 58183, amount_verification_status: 'uppercase_verified' }),
      expect.objectContaining({ id: 'railway-ocr-item', amount_cents: 26100, amount_verification_status: 'verified', information_confirmed: false }),
      expect.objectContaining({ id: 'ordinary-ocr-item', amount_cents: null, amount_verification_status: 'missing' }),
    ]))
    expect(repository.listAudit().find((entry) => entry.action === 'pending_amounts_recognized')).toMatchObject({ actorAuthUserId: 'expenses-system', summary: '服务启动后自动补齐 2 张电子发票金额' })
  })

  it('stores itinerary attachments outside the invoice queue and commits mixed uploads atomically', async () => {
    directory = await mkdtemp(join(tmpdir(), 'expenses-repository-'))
    repository = createRepository({ sqlitePath: join(directory, 'rules.sqlite') })
    const actor = { authUserId: 'operator-1', displayName: 'Operator' }
    const batch = repository.createBatch('行程单附件', actor)
    const originalUpdatedAt = batch.updated_at
    const result = repository.addBatchUpload(batch.id, actor.authUserId, [{
      id: 'invoice-1', kind: 'invoice', originalFilename: '发票.pdf', storedPath: '/tmp/invoice-1.pdf', storedSizeBytes: 10,
      mediaType: 'application/pdf', recognitionMethod: 'pdf_text', contentSha256: 'invoice-hash', invoiceIdentity: null,
      extractedText: '交通运输服务', extractedTextExcerpt: '交通运输服务', classificationCategory: '交通费',
      classificationStatus: 'auto', amountCents: 1_000, amountVerificationStatus: 'verified', reimbursementPerson: actor.displayName,
    }, {
      id: 'invoice-2', kind: 'invoice', originalFilename: '发票-2.pdf', storedPath: '/tmp/invoice-2.pdf', storedSizeBytes: 10,
      mediaType: 'application/pdf', recognitionMethod: 'pdf_text', contentSha256: 'invoice-hash-2', invoiceIdentity: null,
      extractedText: '交通运输服务', extractedTextExcerpt: '交通运输服务', classificationCategory: '交通费',
      classificationStatus: 'auto', amountCents: 2_000, amountVerificationStatus: 'verified', reimbursementPerson: actor.displayName,
    }], [{
      id: 'itinerary-1', kind: 'itinerary', originalFilename: '出租车票行程单.pdf', storedPath: '/tmp/itinerary-1.pdf',
      storedSizeBytes: 20, mediaType: 'application/pdf', contentSha256: 'itinerary-hash',
    }], actor)

    expect(result.items).toHaveLength(2)
    expect(result.attachments).toEqual([expect.objectContaining({ id: 'itinerary-1', kind: 'itinerary', original_filename: '出租车票行程单.pdf', status: 'active' })])
    expect(result.attachments[0]).not.toHaveProperty('stored_path')
    expect(repository.getBatchDetail(batch.id, actor.authUserId)).toMatchObject({
      batch: { item_count: 2, attachment_count: 1 },
      items: [
        expect.objectContaining({ id: 'invoice-1', kind: 'invoice' }),
        expect.objectContaining({ id: 'invoice-2', kind: 'invoice' }),
      ],
      attachments: [expect.objectContaining({ id: 'itinerary-1', kind: 'itinerary' })],
    })
    expect(repository.listBatches(actor.authUserId)).toEqual([
      expect.objectContaining({ id: batch.id, item_count: 2, attachment_count: 1 }),
    ])
    expect(repository.getBatchDetail(batch.id, 'another-user')).toBeUndefined()
    expect(repository.getBatchExportDetail(batch.id, actor.authUserId)?.attachments).toEqual([
      expect.objectContaining({ id: 'itinerary-1', stored_path: '/tmp/itinerary-1.pdf' }),
    ])
    expect(repository.getBatch(batch.id, actor.authUserId)!.updated_at > originalUpdatedAt).toBe(true)

    const deletion = repository.beginBatchDeletion(batch.id, actor)
    expect(deletion.storedPaths).toEqual(expect.arrayContaining(['/tmp/invoice-1.pdf', '/tmp/invoice-2.pdf', '/tmp/itinerary-1.pdf']))
  })

  it('rolls back invoice rows when a mixed upload exceeds the attachment count', async () => {
    directory = await mkdtemp(join(tmpdir(), 'expenses-repository-'))
    repository = createRepository({ sqlitePath: join(directory, 'rules.sqlite') })
    const actor = { authUserId: 'operator-1', displayName: 'Operator' }
    const batch = repository.createBatch('原子上传', actor)
    repository.addBatchAttachments(batch.id, actor.authUserId, Array.from({ length: 20 }, (_, index) => ({
      id: `existing-itinerary-${index}`, kind: 'itinerary' as const, originalFilename: `行程单-${index}.pdf`,
      storedPath: `/tmp/itinerary-${index}.pdf`, storedSizeBytes: 1, mediaType: 'application/pdf' as const, contentSha256: `hash-${index}`,
    })), actor)

    expect(() => repository!.addBatchUpload(batch.id, actor.authUserId, [{
      id: 'must-rollback', kind: 'invoice', originalFilename: '不应保留.pdf', storedPath: '/tmp/must-rollback.pdf', storedSizeBytes: 1,
      mediaType: 'application/pdf', recognitionMethod: 'pdf_text', contentSha256: 'must-rollback', invoiceIdentity: null,
      extractedText: '交通运输服务', extractedTextExcerpt: '交通运输服务', classificationCategory: '交通费',
      classificationStatus: 'auto', reimbursementPerson: actor.displayName,
    }], [{
      id: 'too-many', kind: 'itinerary', originalFilename: '超额行程单.pdf', storedPath: '/tmp/too-many.pdf',
      storedSizeBytes: 1, mediaType: 'application/pdf', contentSha256: 'too-many',
    }], actor)).toThrow('最多只能保存 20 个整单附件')
    expect(repository.getBatchDetail(batch.id, actor.authUserId)?.items).toEqual([])
    expect(repository.getBatchDetail(batch.id, actor.authUserId)?.attachments).toHaveLength(20)
  })

  it('clears incompatible matched item types on manual category changes while keeping compatible and railway markers', async () => {
    directory = await mkdtemp(join(tmpdir(), 'expenses-repository-'))
    repository = createRepository({ sqlitePath: join(directory, 'rules.sqlite') })
    const actor = { authUserId: 'operator-1', displayName: 'Operator' }
    const batch = repository.createBatch('改类目清理旧标签', actor)
    repository.addBatchItems(batch.id, actor.authUserId, [
      {
        id: 'swap-single', kind: 'invoice', originalFilename: '换电1.pdf', storedPath: '/tmp/swap-single.pdf', storedSizeBytes: 1,
        mediaType: 'application/pdf', contentSha256: 'swap-single', invoiceIdentity: null,
        extractedText: '*供电*扫码换电-电费', extractedTextExcerpt: '*供电*扫码换电-电费',
        matchedItemTypeKeys: ['租赁物业'], classificationCategory: '其他', classificationStatus: 'auto', reimbursementPerson: actor.displayName,
      },
      {
        id: 'swap-bulk', kind: 'invoice', originalFilename: '换电2.pdf', storedPath: '/tmp/swap-bulk.pdf', storedSizeBytes: 1,
        mediaType: 'application/pdf', contentSha256: 'swap-bulk', invoiceIdentity: null,
        extractedText: '*供电*扫码换电-电费', extractedTextExcerpt: '*供电*扫码换电-电费',
        matchedItemTypeKeys: ['租赁物业'], classificationCategory: '其他', classificationStatus: 'auto', reimbursementPerson: actor.displayName,
      },
      {
        id: 'toll-keep', kind: 'invoice', originalFilename: '高速.pdf', storedPath: '/tmp/toll-keep.pdf', storedSizeBytes: 1,
        mediaType: 'application/pdf', contentSha256: 'toll-keep', invoiceIdentity: null,
        extractedText: '*生产生活服务*通行费', extractedTextExcerpt: '*生产生活服务*通行费',
        matchedItemTypeKeys: ['高速费'], classificationCategory: '其他', classificationStatus: 'auto', reimbursementPerson: actor.displayName,
      },
      {
        id: 'railway-marker', kind: 'invoice', originalFilename: '火车票.pdf', storedPath: '/tmp/railway-marker.pdf', storedSizeBytes: 1,
        mediaType: 'application/pdf', contentSha256: 'railway-marker', invoiceIdentity: null,
        extractedText: '铁路电子客票', extractedTextExcerpt: '铁路电子客票',
        matchedItemTypeKeys: ['租赁物业', '铁路电子客票'], classificationCategory: '其他', classificationStatus: 'auto', reimbursementPerson: actor.displayName,
      },
    ], actor)

    const single = repository.updateBatchItem(batch.id, 'swap-single', { classification_category: '市内交通费' }, actor, new Set(['市内交通费', '交通费', '其他']))
    expect(single.item).toMatchObject({ id: 'swap-single', classification_category: '市内交通费', classification_status: 'confirmed', matched_item_type_keys: [] })

    const bulk = repository.reclassifyBatchItems(batch.id, { item_ids: ['swap-bulk', 'toll-keep', 'railway-marker'], category: '交通费' }, actor, new Set(['市内交通费', '交通费', '其他']))
    expect(bulk.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'swap-bulk', classification_category: '交通费', matched_item_type_keys: [] }),
      expect.objectContaining({ id: 'toll-keep', classification_category: '交通费', matched_item_type_keys: ['高速费'] }),
      expect.objectContaining({ id: 'railway-marker', classification_category: '交通费', matched_item_type_keys: ['铁路电子客票'] }),
    ]))
  })

  it('refreshes stale matched item types on confirmed draft items during rule reclassification without overwriting their category', async () => {
    directory = await mkdtemp(join(tmpdir(), 'expenses-repository-'))
    repository = createRepository({ sqlitePath: join(directory, 'rules.sqlite') })
    const actor = { authUserId: 'operator-1', displayName: 'Operator' }
    const batch = repository.createBatch('规则刷新确认项标签', actor)
    repository.addBatchItems(batch.id, actor.authUserId, [
      {
        id: 'confirmed-stale', kind: 'invoice', originalFilename: '换电旧标签.pdf', storedPath: '/tmp/confirmed-stale.pdf', storedSizeBytes: 1,
        mediaType: 'application/pdf', contentSha256: 'confirmed-stale', invoiceIdentity: null,
        extractedText: '*供电*扫码换电-电费度 69', extractedTextExcerpt: '*供电*扫码换电-电费度 69',
        matchedItemTypeKeys: ['租赁物业'], classificationCategory: '市内交通费', classificationStatus: 'confirmed', reimbursementPerson: actor.displayName,
      },
      {
        id: 'confirmed-cleared', kind: 'invoice', originalFilename: '手动清空标签.pdf', storedPath: '/tmp/confirmed-cleared.pdf', storedSizeBytes: 1,
        mediaType: 'application/pdf', contentSha256: 'confirmed-cleared', invoiceIdentity: null,
        extractedText: '*供电*扫码换电-电费度 69', extractedTextExcerpt: '*供电*扫码换电-电费度 69',
        matchedItemTypeKeys: [], classificationCategory: '市内交通费', classificationStatus: 'confirmed', reimbursementPerson: actor.displayName,
      },
    ], actor)

    expect(repository.reclassifyRuleAffectedInvoices(actor, 'startup')).toBe(0)
    expect(repository.getBatchDetail(batch.id, actor.authUserId)?.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ id: 'confirmed-stale', classification_category: '市内交通费', classification_status: 'confirmed', matched_item_type_keys: ['车辆相关费用'] }),
      expect.objectContaining({ id: 'confirmed-cleared', classification_category: '市内交通费', classification_status: 'confirmed', matched_item_type_keys: [] }),
    ]))
  })

  it('stores per-invoice attachments, cascades cleanup on invoice deletion, and remaps batch_item_id on revision copy', async () => {
    directory = await mkdtemp(join(tmpdir(), 'expenses-repository-'))
    repository = createRepository({ sqlitePath: join(directory, 'rules.sqlite') })
    const actor = { authUserId: 'operator-1', displayName: 'Operator' }
    const batch = repository.createBatch('单票附件测试', actor)
    repository.addBatchItems(batch.id, actor.authUserId, [
      {
        id: 'inv-1', kind: 'invoice', originalFilename: '发票1.pdf', storedPath: join(directory, 'inv-1.pdf'), storedSizeBytes: 100,
        mediaType: 'application/pdf', contentSha256: 'hash-inv-1', invoiceIdentity: null,
        extractedText: '餐饮服务', extractedTextExcerpt: '餐饮服务', classificationCategory: '招待费', classificationStatus: 'confirmed', reimbursementPerson: actor.displayName,
      },
      {
        id: 'inv-2', kind: 'invoice', originalFilename: '发票2.pdf', storedPath: join(directory, 'inv-2.pdf'), storedSizeBytes: 100,
        mediaType: 'application/pdf', contentSha256: 'hash-inv-2', invoiceIdentity: null,
        extractedText: '交通费', extractedTextExcerpt: '交通费', classificationCategory: '交通费', classificationStatus: 'confirmed', reimbursementPerson: actor.displayName,
      },
    ], actor)

    const savedItemAtts = repository.addBatchItemAttachments(batch.id, 'inv-1', actor.authUserId, [
      { id: 'att-i1', kind: 'itinerary', originalFilename: '截图.png', storedPath: join(directory, 'att-i1.png'), storedSizeBytes: 50, mediaType: 'image/png', contentSha256: 'h1' },
      { id: 'att-i2', kind: 'itinerary', originalFilename: '清单.xlsx', storedPath: join(directory, 'att-i2.xlsx'), storedSizeBytes: 60, mediaType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', contentSha256: 'h2' },
    ], actor)
    expect(savedItemAtts).toEqual([
      expect.objectContaining({ id: 'att-i1', batch_item_id: 'inv-1' }),
      expect.objectContaining({ id: 'att-i2', batch_item_id: 'inv-1' }),
    ])
    const savedBatchAtts = repository.addBatchAttachments(batch.id, actor.authUserId, [
      { id: 'att-b1', kind: 'itinerary', originalFilename: '整单说明.docx', storedPath: join(directory, 'att-b1.docx'), storedSizeBytes: 70, mediaType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', contentSha256: 'h3' },
    ], actor)
    expect(savedBatchAtts[0]).toMatchObject({ id: 'att-b1', batch_item_id: null })

    // Deleting inv-2 does not touch inv-1's attachments, while deleting inv-1 cascades its attachments.
    repository.addBatchItemAttachments(batch.id, 'inv-2', actor.authUserId, [
      { id: 'att-i3', kind: 'itinerary', originalFilename: '票2附件.txt', storedPath: join(directory, 'att-i3.txt'), storedSizeBytes: 20, mediaType: 'text/plain', contentSha256: 'h4' },
    ], actor)
    const deletion = repository.beginBatchItemDeletion(batch.id, 'inv-2', actor)
    expect(deletion.storedPaths).toEqual([join(directory, 'inv-2.pdf'), join(directory, 'att-i3.txt')])
    repository.deleteMarkedBatchItem(batch.id, 'inv-2', actor)
    expect(repository.getBatchDetail(batch.id, actor.authUserId)?.attachments.map((entry) => entry.id)).toHaveLength(3)
    expect(repository.getBatchDetail(batch.id, actor.authUserId)?.attachments.map((entry) => entry.id)).toEqual(expect.arrayContaining(['att-i1', 'att-i2', 'att-b1']))

    // Revision copy remaps per-invoice attachments to the new invoice ID while keeping batch-level attachments null.
    repository.beginBatchExport(batch.id, actor.authUserId)
    repository.markBatchSubmitted(batch.id, actor.authUserId)
    repository.prepareBatchRevision(batch.id, 'rev-batch', join(directory, 'rev'), {
      sourceSubmissionId: 'sub-1', connectionId: 'conn-1', approvalCode: 'code-1', serialNumber: 'SN-1', returnReason: '补材料',
    }, actor)
    repository.finalizeBatchRevision('rev-batch', actor)
    const revised = repository.getBatchDetail('rev-batch', actor.authUserId)!
    expect(revised.items).toHaveLength(1)
    const revisedInvoiceId = revised.items[0]!.id
    expect(revisedInvoiceId).not.toBe('inv-1')
    expect(revised.attachments).toEqual(expect.arrayContaining([
      expect.objectContaining({ original_filename: '截图.png', batch_item_id: revisedInvoiceId }),
      expect.objectContaining({ original_filename: '清单.xlsx', batch_item_id: revisedInvoiceId }),
      expect.objectContaining({ original_filename: '整单说明.docx', batch_item_id: null }),
    ]))
  })
})
