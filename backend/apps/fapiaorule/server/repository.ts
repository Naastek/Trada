import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

import { HttpError } from './httpError.js'
import { builtInRuleSet, effectiveRules, RESERVED_CATEGORY_NAMES, type CustomCategory, type RuleSet } from './ruleEngine.js'

export interface AuditActor { authUserId: string; displayName: string }
export interface AuditEntry { id: string; actorAuthUserId: string; actorDisplayName: string; action: string; categoryName: string | null; summary: string; createdAt: string }
export interface Repository { close(): void; checkHealth(): void; customCategories(): CustomCategory[]; effectiveRules(): RuleSet; saveCategory(input: unknown, actor: AuditActor): CustomCategory; deleteCategory(name: string, actor: AuditActor): void; resetBuiltInOverride(name: string, actor: AuditActor): void; replaceCustomCategories(input: unknown, actor: AuditActor): CustomCategory[]; listAudit(): AuditEntry[] }

interface CustomCategoryRow { name: string; original_name: string | null; form: string; keywords_json: string; required_attachments_json: string; note: string; updated_at: string }
interface AuditRow { id: string; actor_auth_user_id: string; actor_display_name: string; action: string; category_name: string | null; summary: string; created_at: string }
const forbiddenName = /[\\/:]/
const baseRules = builtInRuleSet()
const baseByName = new Map(baseRules.categories.map((category) => [category.name, category]))

function now() { return new Date().toISOString() }
function plainObject(value: unknown): value is Record<string, unknown> { return Boolean(value) && typeof value === 'object' && !Array.isArray(value) }
function stableKeywords(value: unknown): string[] {
  const raw = typeof value === 'string' ? value.split(/[，,、\n]+/) : Array.isArray(value) ? value : []
  const result: string[] = []
  for (const word of raw) { if (typeof word === 'string' && word.trim() && !result.includes(word.trim())) result.push(word.trim()) }
  return result
}
function stringList(value: unknown): string[] { return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string').map((item) => item.trim()).filter(Boolean) : [] }
function rowToCustom(row: CustomCategoryRow): CustomCategory { return { ...(row.original_name ? { original_name: row.original_name } : {}), name: row.name, form: row.form, keywords: JSON.parse(row.keywords_json) as string[], required_attachments: JSON.parse(row.required_attachments_json) as string[], note: row.note } }

export function createRepository({ sqlitePath }: { sqlitePath: string }): Repository {
  const db = new DatabaseSync(sqlitePath)
  db.exec(`
    pragma journal_mode = WAL;
    create table if not exists custom_rule_categories (name text primary key, original_name text, form text not null, keywords_json text not null, required_attachments_json text not null, note text not null, updated_at text not null);
    create unique index if not exists idx_custom_rule_categories_original on custom_rule_categories(original_name) where original_name is not null;
    create table if not exists fapiaorule_audit_logs (id text primary key, actor_auth_user_id text not null, actor_display_name text not null, action text not null, category_name text, summary text not null, created_at text not null);
    create index if not exists idx_fapiaorule_audit_logs_created on fapiaorule_audit_logs(created_at desc, id desc);
  `)
  const readCustom = () => (db.prepare('select * from custom_rule_categories order by rowid').all() as unknown as CustomCategoryRow[]).map(rowToCustom)
  const writeAudit = (actor: AuditActor, action: string, categoryName: string | null, summary: string) => db.prepare('insert into fapiaorule_audit_logs (id, actor_auth_user_id, actor_display_name, action, category_name, summary, created_at) values (?, ?, ?, ?, ?, ?, ?)').run(randomUUID(), actor.authUserId, actor.displayName, action, categoryName, summary, now())

  function validateCategory(input: unknown, existing: CustomCategory[], forImport = false): CustomCategory {
    if (!plainObject(input)) throw new HttpError(400, '规则数据无效')
    const originalInput = typeof input.original_name === 'string' ? input.original_name.trim() : ''
    const name = typeof input.name === 'string' ? input.name.trim() : ''
    if (!name || name.length > 60 || forbiddenName.test(name)) throw new HttpError(400, '分类名称不能为空、不能超过 60 字，也不能包含 / \\ :。')
    if (RESERVED_CATEGORY_NAMES.has(name)) throw new HttpError(400, '该名称是程序保留目录名，请使用其他分类名称。')
    if (originalInput && baseByName.has(originalInput) && name !== originalInput) throw new HttpError(400, '公司制度基础分类不能改名；可以修改关键词或新建自定义分类。')
    const original = originalInput || name
    const currentEffective = effectiveRules(existing).categories.map((category) => category.name)
    if (currentEffective.includes(name) && name !== original) throw new HttpError(400, '分类名称已存在。')
    const keywords = stableKeywords(input.keywords)
    if (!keywords.length) throw new HttpError(400, '请至少填写一个分类关键词。')
    const base = baseByName.get(original)
    const form = typeof input.form === 'string' && input.form.trim() ? input.form.trim() : base?.form || '费用报销'
    const required = forImport ? stringList(input.required_attachments) : base?.required_attachments || []
    return { original_name: base || originalInput ? original : name, name, form, keywords, required_attachments: required, note: typeof input.note === 'string' ? input.note.trim() : '' }
  }

  return {
    close() { db.close() },
    checkHealth() { db.prepare('select 1').get() },
    customCategories: readCustom,
    effectiveRules() { return effectiveRules(readCustom()) },
    saveCategory(input, actor) {
      const current = readCustom()
      const entry = validateCategory(input, current)
      const matchKey = plainObject(input) && typeof input.original_name === 'string' && input.original_name.trim() ? input.original_name.trim() : entry.name
      db.exec('begin immediate')
      try {
        db.prepare('delete from custom_rule_categories where name = ? or coalesce(original_name, name) = ?').run(matchKey, matchKey)
        db.prepare('insert into custom_rule_categories (name, original_name, form, keywords_json, required_attachments_json, note, updated_at) values (?, ?, ?, ?, ?, ?, ?)').run(entry.name, entry.original_name ?? null, entry.form, JSON.stringify(entry.keywords), JSON.stringify(entry.required_attachments), entry.note ?? '', now())
        writeAudit(actor, 'category_saved', entry.name, `保存规则分类：${entry.name}`)
        db.exec('commit')
      } catch (error) { db.exec('rollback'); throw error }
      return entry
    },
    deleteCategory(name, actor) {
      if (baseByName.has(name)) throw new HttpError(400, '公司制度基础分类不能删除。')
      db.exec('begin immediate')
      try {
        const result = db.prepare('delete from custom_rule_categories where name = ?').run(name)
        if (!result.changes) throw new HttpError(404, '未找到该自定义分类。')
        writeAudit(actor, 'category_deleted', name, `删除自定义规则分类：${name}`)
        db.exec('commit')
      } catch (error) { db.exec('rollback'); throw error }
    },
    resetBuiltInOverride(name, actor) {
      if (!baseByName.has(name)) throw new HttpError(400, '只能恢复公司制度基础分类。')
      db.exec('begin immediate')
      try {
        const result = db.prepare('delete from custom_rule_categories where original_name = ?').run(name)
        if (!result.changes) throw new HttpError(400, '该制度基础分类没有可恢复的覆盖。')
        writeAudit(actor, 'category_override_reset', name, `恢复制度默认规则分类：${name}`)
        db.exec('commit')
      } catch (error) { db.exec('rollback'); throw error }
    },
    replaceCustomCategories(input, actor) {
      if (!plainObject(input) || !Array.isArray(input.categories)) throw new HttpError(400, '自定义规则.json 必须包含 categories 数组')
      const entries: CustomCategory[] = []
      for (const item of input.categories) entries.push(validateCategory(item, entries, true))
      const names = entries.map((entry) => entry.name)
      if (new Set(names).size !== names.length) throw new HttpError(400, '分类名称已存在。')
      db.exec('begin immediate')
      try {
        db.prepare('delete from custom_rule_categories').run()
        const insert = db.prepare('insert into custom_rule_categories (name, original_name, form, keywords_json, required_attachments_json, note, updated_at) values (?, ?, ?, ?, ?, ?, ?)')
        for (const entry of entries) insert.run(entry.name, entry.original_name ?? null, entry.form, JSON.stringify(entry.keywords), JSON.stringify(entry.required_attachments), entry.note ?? '', now())
        writeAudit(actor, 'custom_rules_imported', null, `导入并替换 ${entries.length} 条自定义规则`)
        db.exec('commit')
      } catch (error) { db.exec('rollback'); throw error }
      return entries
    },
    listAudit() { return (db.prepare('select * from fapiaorule_audit_logs order by created_at desc, id desc limit 200').all() as unknown as AuditRow[]).map((row) => ({ id: row.id, actorAuthUserId: row.actor_auth_user_id, actorDisplayName: row.actor_display_name, action: row.action, categoryName: row.category_name, summary: row.summary, createdAt: row.created_at })) },
  }
}
