import { randomUUID } from 'node:crypto'
import { DatabaseSync } from 'node:sqlite'

import type { CalculationInput, CalculationResult } from './calculation.js'
import { HttpError } from './httpError.js'
import { createCapabilityPermissions, type CapabilityPermissions } from './capabilityPermissions.js'

export interface SavedCalculation { id: string; name: string; input: CalculationInput; result: CalculationResult; createdAt: string; updatedAt: string; version: number }
export interface Repository {
  permissions: CapabilityPermissions
  close(): void
  list(ownerAuthUserId: string): SavedCalculation[]
  create(ownerAuthUserId: string, name: unknown, input: CalculationInput, result: CalculationResult): SavedCalculation
  update(ownerAuthUserId: string, id: string, expectedVersion: number, name: unknown, input: CalculationInput, result: CalculationResult): SavedCalculation
  remove(ownerAuthUserId: string, id: string): void
}

function cleanName(value: unknown) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > 100) throw new HttpError(400, '记录名称必须为 1 到 100 个字符')
  return value.trim()
}
function row(row: Record<string, unknown>): SavedCalculation {
  return { id: String(row.id), name: String(row.name), input: JSON.parse(String(row.input_json)) as CalculationInput, result: JSON.parse(String(row.result_json)) as CalculationResult, createdAt: String(row.created_at), updatedAt: String(row.updated_at), version: Number(row.version) }
}

export function createRepository(sqlitePath: string): Repository {
  const db = new DatabaseSync(sqlitePath)
  db.exec(`
    pragma journal_mode = WAL;
    pragma foreign_keys = on;
    create table if not exists calculator_saved_calculations (
      id text primary key, owner_auth_user_id text not null, name text not null,
      input_json text not null, result_json text not null, created_at text not null, updated_at text not null
    );
    create index if not exists idx_calculator_owner_updated on calculator_saved_calculations(owner_auth_user_id, updated_at desc, id desc);
  `)
  if (!db.prepare("select 1 from pragma_table_info('calculator_saved_calculations') where name = 'version'").get()) {
    db.exec('alter table calculator_saved_calculations add column version integer not null default 1')
  }
  const owned = 'select * from calculator_saved_calculations where id = ? and owner_auth_user_id = ?'
  return {
    permissions: createCapabilityPermissions(db),
    close: () => db.close(),
    list: (owner) => (db.prepare('select * from calculator_saved_calculations where owner_auth_user_id = ? order by updated_at desc, id desc').all(owner) as Record<string, unknown>[]).map(row),
    create(owner, name, input, result) {
      const timestamp = new Date().toISOString(); const id = randomUUID(); const normalized = cleanName(name)
      db.prepare('insert into calculator_saved_calculations(id,owner_auth_user_id,name,input_json,result_json,created_at,updated_at) values(?,?,?,?,?,?,?)').run(id, owner, normalized, JSON.stringify(input), JSON.stringify(result), timestamp, timestamp)
      return row(db.prepare(owned).get(id, owner) as Record<string, unknown>)
    },
    update(owner, id, expectedVersion, name, input, result) {
      const updatedAt = new Date().toISOString(); const normalized = cleanName(name)
      const updated = db.prepare(`update calculator_saved_calculations
        set name=?, input_json=?, result_json=?, updated_at=?, version=version+1
        where id=? and owner_auth_user_id=? and version=? returning *`)
        .get(normalized, JSON.stringify(input), JSON.stringify(result), updatedAt, id, owner, expectedVersion)
      if (updated) return row(updated)
      if (!db.prepare(owned).get(id, owner)) throw new HttpError(404, '保存记录不存在')
      throw new HttpError(409, '此记录已在其他页面更新。当前输入已保留，请另开页面核对最新记录后再修改。')
    },
    remove(owner, id) { if (db.prepare('delete from calculator_saved_calculations where id=? and owner_auth_user_id=?').run(id, owner).changes !== 1) throw new HttpError(404, '保存记录不存在') },
  }
}
