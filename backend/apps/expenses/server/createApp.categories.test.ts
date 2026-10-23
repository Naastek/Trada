import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createRepository, type Repository } from './repository.js'
import { createExpensesApiTestFixture } from '../tests/fixtures/createAppTestFixture.js'

describe('Expenses API', { timeout: 30_000 }, () => {
  let directory = ''; let repository: Repository
  const { testServers, app, chinesePdf } = createExpensesApiTestFixture(() => ({ directory, repository }))
  beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), 'expenses-')); repository = createRepository({ sqlitePath: join(directory, 'rules.sqlite') }) })
  afterEach(async () => { await testServers.closeAll(); vi.restoreAllMocks(); vi.unstubAllGlobals(); repository.close(); await rm(directory, { force: true, recursive: true }) })

  it('returns a clear retirement response for the former item-type move endpoint', async () => {
    const api = request(await testServers.listen(app()))
    await api.patch(`/api/rules/item-types/${encodeURIComponent('快递费')}/category`).send({ default_category: '交通费' }).expect(410, { message: '开票项目拖拽移动已退役，请在规则工作区编辑并保存默认分类。' })
  })

  it('creates, moves, deletes, and protects item types', async () => {
    const api = request(await testServers.listen(app()))
    const created = await api.put('/api/rules/item-types').send({ key: '自定义开票项目', default_category: '其他', keywords: '甲，乙、甲\n 丙', context_sensitive: true, note: 'note' }).expect(200)
    expect(created.body.item_type).toMatchObject({ key: '自定义开票项目', default_category: '其他', keywords: ['甲', '乙', '丙'], context_sensitive: true })
    expect((await api.get('/api/rules/state').expect(200)).body.item_types).toContainEqual(expect.objectContaining({ key: '自定义开票项目', is_custom: true, overridden: false }))

    const courier = (await api.get('/api/rules/state').expect(200)).body.item_types.find((itemType: { key: string }) => itemType.key === '快递费')
    const moved = await api.put('/api/rules/item-types').send({ ...courier, default_category: '交通费' }).expect(200)
    expect(moved.body.item_type).toMatchObject({ key: '快递费', default_category: '交通费' })
    expect((await api.get('/api/rules/state').expect(200)).body.item_types).toContainEqual(expect.objectContaining({ key: '快递费', default_category: '交通费', overridden: true }))

    await api.delete(`/api/rules/item-types/${encodeURIComponent('自定义开票项目')}`).expect(200, { deleted: '自定义开票项目' })
    await api.delete(`/api/rules/item-types/${encodeURIComponent('快递费')}`).expect(200, { deleted: '快递费' })
    const afterBuiltInDelete = await api.get('/api/rules/state').expect(200)
    expect(afterBuiltInDelete.body.item_types).not.toContainEqual(expect.objectContaining({ key: '快递费' }))

    expect((await api.get('/api/audit').expect(200)).body.audit).toEqual(expect.arrayContaining([
      expect.objectContaining({ action: 'item_type_saved', categoryName: '自定义开票项目' }),
      expect.objectContaining({ action: 'item_type_saved', categoryName: '快递费' }),
      expect.objectContaining({ action: 'item_type_deleted', categoryName: '自定义开票项目' }),
    ]))
  })

  it('edits and re-imports a bundled item type whose key contains a slash', async () => {
    const api = request(await testServers.listen(app()))
    const key = '市内出行/网约车'
    const bundled = (await api.get('/api/rules/state').expect(200)).body.item_types.find((itemType: { key: string }) => itemType.key === key)
    expect(bundled).toBeDefined()

    await api.put('/api/rules/item-types').send({
      original_key: key,
      key,
      default_category: bundled.default_category,
      keywords: ['用户网约车关键词'],
      context_sensitive: bundled.context_sensitive,
      context_categories: bundled.context_categories,
      note: '用户覆盖',
    }).expect(200)

    const exported = JSON.parse((await api.get('/api/rules/export/current').expect(200)).text)
    expect(exported.item_types).toContainEqual(expect.objectContaining({ original_key: key, key, keywords: ['用户网约车关键词'] }))
    await api.post('/api/rules/import').send(exported).expect(200)
    expect((await api.get('/api/rules/state').expect(200)).body.item_types).toContainEqual(expect.objectContaining({ key, keywords: ['用户网约车关键词'], overridden: true }))
  })

  it.each(['100%费用', 'A%20B'])('deletes a custom category containing literal percent text: %s', async (name) => {
    const api = request(await testServers.listen(app()))
    await api.put('/api/rules/categories').send({ name, form: '费用报销' }).expect(200)
    await api.delete(`/api/rules/categories/${encodeURIComponent(name)}`).expect(200, { deleted: name })
    const state = await api.get('/api/rules/state').expect(200)
    expect(state.body.categories).not.toContainEqual(expect.objectContaining({ name }))
  })

  it('blocks category deletion while effective item types still use it', async () => {
    const api = request(await testServers.listen(app()))
    await api.put('/api/rules/categories').send({ name: '待删分类', form: '费用报销' }).expect(200)
    await api.put('/api/rules/item-types').send({ key: '待删项目', default_category: '待删分类', keywords: ['待删关键词'] }).expect(200)
    await api.delete(`/api/rules/categories/${encodeURIComponent('待删分类')}`).expect(400, { message: '该分类下还有 1 个开票项目，请先将它们拖到其他分类后再删除。' })
  })

  it('cascades category renames to custom and built-in item types', async () => {
    const api = request(await testServers.listen(app()))
    await api.put('/api/rules/categories').send({ name: '旧分类', form: '费用报销' }).expect(200)
    await api.put('/api/rules/item-types').send({ key: '自定义项目', default_category: '旧分类', keywords: ['自定义关键词'] }).expect(200)
    const courier = (await api.get('/api/rules/state').expect(200)).body.item_types.find((itemType: { key: string }) => itemType.key === '快递费')
    await api.put('/api/rules/item-types').send({ ...courier, default_category: '旧分类' }).expect(200)
    await api.put('/api/rules/categories').send({ original_name: '旧分类', name: '新分类', form: '费用报销' }).expect(200)
    await api.put('/api/rules/categories').send({ original_name: '旧分类', name: '再新分类', form: '费用报销' }).expect(200)
    const state = await api.get('/api/rules/state').expect(200)
    expect(state.body.item_types).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: '自定义项目', default_category: '再新分类' }),
      expect.objectContaining({ key: '快递费', default_category: '再新分类', overridden: true }),
    ]))
  })

  it('creates an item type override when directly renaming an existing category', async () => {
    const api = request(await testServers.listen(app()))
    await api.put('/api/rules/categories').send({ original_name: '快递费', name: '物流费', form: '费用报销' }).expect(200)
    const state = await api.get('/api/rules/state').expect(200)
    expect(state.body.categories).toContainEqual(expect.objectContaining({ name: '物流费', is_custom: false, overridden: true }))
    expect(state.body.item_types).toContainEqual(expect.objectContaining({ key: '快递费', default_category: '物流费', overridden: true }))
  })

  it('exports one legacy-migrated item type after two renames and repository restarts', async () => {
    repository.close()
    const sqlitePath = join(directory, 'rules.sqlite')
    const legacy = new DatabaseSync(sqlitePath)
    legacy.prepare('insert into custom_rule_categories (name, original_name, form, keywords_json, required_attachments_json, note, updated_at) values (?, ?, ?, ?, ?, ?, ?)').run('历史分类', null, '费用报销', JSON.stringify(['历史关键词']), '[]', '', '2026-07-13T00:00:00.000Z')
    legacy.close()
    repository = createRepository({ sqlitePath })

    let api = request(await testServers.listen(app()))
    await api.put('/api/rules/item-types').send({ original_key: '历史分类', key: '第一次改名', default_category: '历史分类', keywords: ['历史关键词'] }).expect(200)
    repository.close(); repository = createRepository({ sqlitePath })

    api = request(await testServers.listen(app()))
    await api.put('/api/rules/item-types').send({ original_key: '第一次改名', key: '第二次改名', default_category: '历史分类', keywords: ['历史关键词'] }).expect(200)
    repository.close(); repository = createRepository({ sqlitePath })

    api = request(await testServers.listen(app()))
    const custom = JSON.parse((await api.get('/api/rules/export/current').expect(200)).text)
    const effective = JSON.parse((await api.get('/api/rules/export/effective').expect(200)).text)
    expect(custom.item_types.filter((itemType: { key: string }) => itemType.key === '第二次改名')).toEqual([expect.objectContaining({ key: '第二次改名', default_category: '历史分类' })])
    expect(effective.item_types.filter((itemType: { key: string }) => itemType.key === '第二次改名')).toHaveLength(1)
  })

  it('rejects an import that would orphan an item type and round-trips custom item types', async () => {
    const api = request(await testServers.listen(app()))
    await api.put('/api/rules/categories').send({ name: '导入分类', form: '费用报销' }).expect(200)
    await api.put('/api/rules/item-types').send({ key: '导入项目', default_category: '导入分类', keywords: ['导入关键词'], note: '备份' }).expect(200)
    await api.post('/api/rules/import').send({ categories: [], item_types: [{ key: '导入项目', default_category: '导入分类', keywords: ['导入关键词'], context_sensitive: false, note: '备份' }] }).expect(400, { message: '导入后以下开票项目没有有效默认分类：导入项目（导入分类）' })

    const custom = JSON.parse((await api.get('/api/rules/export/current').expect(200)).text)
    expect(custom.item_types.filter((itemType: { key: string }) => itemType.key === '导入项目')).toEqual([expect.objectContaining({ key: '导入项目', default_category: '导入分类' })])
    const effective = JSON.parse((await api.get('/api/rules/export/effective').expect(200)).text)
    expect(effective.item_types).toEqual(expect.arrayContaining([expect.objectContaining({ key: '导入项目', default_category: '导入分类' })]))
    await api.put('/api/rules/item-types').send({ key: '导入项目', default_category: '其他', keywords: ['导入关键词'], note: '备份' }).expect(200)
    await api.post('/api/rules/import').send(custom).expect(200)
    expect((await api.get('/api/rules/state').expect(200)).body.item_types).toEqual(expect.arrayContaining([expect.objectContaining({ key: '导入项目', default_category: '导入分类' })]))
  })

  it('persists validated context targets for custom item types, including updates and category renames', async () => {
    const api = request(await testServers.listen(app()))
    const saved = await api.put('/api/rules/item-types').send({
      key: '自定义用途项目',
      default_category: '招待费',
      keywords: ['自定义用途关键词'],
      context_sensitive: true,
      context_categories: ['产品测试'],
    }).expect(200)
    expect(saved.body.item_type).toMatchObject({ context_sensitive: true, context_categories: ['产品测试'] })
    await api.put('/api/rules/item-types').send({
      key: '无效用途项目',
      default_category: '招待费',
      keywords: ['无效用途关键词'],
      context_sensitive: true,
      context_categories: ['不存在的分类'],
    }).expect(400, { message: 'context_categories 只能包含当前有效费用类别。' })
    expect((await api.post('/api/rules/test').attach('file', await chinesePdf('自定义用途关键词 产品测试'), 'test.pdf').expect(200)).body.result.category).toBe('产品测试')

    const updated = await api.put('/api/rules/item-types').send({
      original_key: '自定义用途项目',
      key: '自定义用途项目',
      default_category: '招待费',
      keywords: ['自定义用途关键词'],
      context_sensitive: true,
      context_categories: ['团建费'],
    }).expect(200)
    expect(updated.body.item_type).toMatchObject({ context_categories: ['团建费'] })
    expect((await api.post('/api/rules/test').attach('file', await chinesePdf('自定义用途关键词 员工活动'), 'test.pdf').expect(200)).body.result.category).toBe('团建费')

    await api.put('/api/rules/categories').send({ original_name: '团建费', name: '员工活动支出', form: '费用报销' }).expect(200)
    expect((await api.get('/api/rules/state').expect(200)).body.item_types).toContainEqual(expect.objectContaining({ key: '自定义用途项目', context_categories: ['员工活动支出'] }))
    expect((await api.post('/api/rules/test').attach('file', await chinesePdf('自定义用途关键词 员工活动'), 'test.pdf').expect(200)).body.result.category).toBe('员工活动支出')
  })
})
