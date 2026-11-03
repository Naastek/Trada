import { createCapabilityPermissions, type CapabilityPermissions } from './capabilityPermissions.js'
import { DatabaseSync } from 'node:sqlite'

import { HttpError } from './httpError.js'
import type { LabelTemplate } from './template.js'

export interface SavedTemplate { template: LabelTemplate | null; version: number }
export interface Repository {
  permissions: CapabilityPermissions
  close(): void
  get(ownerAuthUserId: string): SavedTemplate
  put(ownerAuthUserId: string, expectedVersion: number, template: LabelTemplate): SavedTemplate
}

export function createRepository(sqlitePath: string): Repository {
  const db = new DatabaseSync(sqlitePath)
  db.exec(`
    pragma journal_mode = WAL;
    create table if not exists label_user_templates (
      owner_auth_user_id text primary key,
      template_json text not null,
      version integer not null check(version > 0),
      updated_at text not null
    );
  `)
  const select = db.prepare('select template_json, version from label_user_templates where owner_auth_user_id = ?')
  function get(owner: string): SavedTemplate {
    const row = select.get(owner) as { template_json: string; version: number } | undefined
    return row ? { template: JSON.parse(row.template_json) as LabelTemplate, version: row.version } : { template: null, version: 0 }
  }
  return {
    permissions: createCapabilityPermissions(db),
    close: () => db.close(),
    get,
    put(owner, expectedVersion, template) {
      const serialized = JSON.stringify(template)
      const timestamp = new Date().toISOString()
      if (expectedVersion === 0) {
        const result = db.prepare('insert or ignore into label_user_templates(owner_auth_user_id,template_json,version,updated_at) values(?,?,1,?)').run(owner, serialized, timestamp)
        if (result.changes !== 1) throw new HttpError(409, '标签模板已在其他页面更新，请刷新后重试')
      } else {
        const result = db.prepare('update label_user_templates set template_json=?, version=version+1, updated_at=? where owner_auth_user_id=? and version=?').run(serialized, timestamp, owner, expectedVersion)
        if (result.changes !== 1) throw new HttpError(409, '标签模板已在其他页面更新，请刷新后重试')
      }
      return get(owner)
    },
  }
}
