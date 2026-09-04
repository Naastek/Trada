import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { createRepository, type Repository } from './repository.js'

describe('Expenses rule backups', () => {
  let directory = ''
  let repository: Repository | undefined

  afterEach(async () => {
    repository?.close()
    repository = undefined
    if (directory) await rm(directory, { force: true, recursive: true })
    directory = ''
  })

  it('stores a downloadable snapshot of the current adjustments after a rule change', async () => {
    directory = await mkdtemp(join(tmpdir(), 'expenses-backups-'))
    repository = createRepository({ sqlitePath: join(directory, 'rules.sqlite') })
    const actor = { authUserId: 'operator-1', displayName: 'Operator' }
    repository.saveItemType({ key: '出租车', original_key: '出租车', default_category: '交通费', keywords: ['出租车', '网约车', '客运'] }, actor)

    const created = repository.listRuleBackups()[0]!
    const listed = repository.listRuleBackups()
    const downloaded = repository.getRuleBackup(created.id)

    expect(listed).toEqual([expect.objectContaining({ id: created.id, reason: '保存开票项目：出租车', actorDisplayName: 'Operator' })])
    expect(downloaded?.snapshot.item_types).toContainEqual(expect.objectContaining({ key: '出租车', keywords: ['出租车', '网约车', '客运'] }))
    expect(downloaded?.snapshot.effective_rules.categories.length).toBeGreaterThan(0)
  })

  it('creates one backup in the same transaction for every rule write path', async () => {
    directory = await mkdtemp(join(tmpdir(), 'expenses-backups-'))
    repository = createRepository({ sqlitePath: join(directory, 'rules.sqlite') })
    const actor = { authUserId: 'operator-1', displayName: 'Operator' }

    repository.saveCategory({ name: '临时分类', form: '费用报销' }, actor)
    repository.saveItemType({ key: '临时项目', default_category: '临时分类', keywords: ['临时'] }, actor)
    repository.saveItemType({ key: '临时项目', default_category: '交通费', keywords: ['临时'] }, actor)
    repository.deleteItemType('临时项目', actor)
    repository.deleteCategory('临时分类', actor)
    repository.replaceCustomRules({ categories: [], item_types: [] }, actor)

    expect(repository.listRuleBackups().map((backup) => backup.reason)).toEqual([
      '导入前自动备份',
      '删除分类：临时分类',
      '删除开票项目：临时项目',
      '保存开票项目：临时项目',
      '保存开票项目：临时项目',
      '保存分类：临时分类',
    ])
  })

  it('captures the previous rules before an import replaces them', async () => {
    directory = await mkdtemp(join(tmpdir(), 'expenses-backups-'))
    repository = createRepository({ sqlitePath: join(directory, 'rules.sqlite') })
    const actor = { authUserId: 'operator-1', displayName: 'Operator' }
    repository.saveItemType({ key: '导入前项目', default_category: '交通费', keywords: ['旧规则'] }, actor)

    repository.replaceCustomRules({
      categories: [],
      item_types: [{ key: '导入后项目', default_category: '交通费', keywords: ['新规则'] }],
    }, actor)

    const importBackup = repository.getRuleBackup(repository.listRuleBackups()[0]!.id)
    expect(importBackup).toEqual(expect.objectContaining({ reason: '导入前自动备份' }))
    expect(importBackup?.snapshot.item_types).toContainEqual(expect.objectContaining({ key: '导入前项目', keywords: ['旧规则'] }))
    expect(importBackup?.snapshot.item_types).not.toContainEqual(expect.objectContaining({ key: '导入后项目' }))
    expect(repository.itemTypes()).toContainEqual(expect.objectContaining({ key: '导入后项目', keywords: ['新规则'] }))
    expect(repository.itemTypes()).not.toContainEqual(expect.objectContaining({ key: '导入前项目' }))
  })

  it('rolls back the rule write when its backup cannot be stored', async () => {
    directory = await mkdtemp(join(tmpdir(), 'expenses-backups-'))
    const sqlitePath = join(directory, 'rules.sqlite')
    repository = createRepository({ sqlitePath })
    const db = new DatabaseSync(sqlitePath)
    db.exec("create trigger reject_rule_backup before insert on expenses_rule_backups begin select raise(abort, 'backup failed'); end")
    db.close()

    expect(() => repository!.saveItemType({ key: '原子项目', default_category: '交通费', keywords: ['原子'] }, { authUserId: 'operator-1', displayName: 'Operator' })).toThrow('backup failed')
    expect(repository.itemTypes()).not.toContainEqual(expect.objectContaining({ key: '原子项目' }))
    expect(repository.listRuleBackups()).toEqual([])
  })
})
