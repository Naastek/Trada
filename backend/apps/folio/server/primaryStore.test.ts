import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it } from 'vitest'
import { createRepository } from './repository.js'
import { normalizeFields } from './catalog.js'

describe('Folio authoritative storage', () => {
  it('assigns codes offline, queues atomically, and resumes after restart without changing IDs', () => {
    const directory = mkdtempSync(join(tmpdir(), 'folio-primary-'))
    const path = join(directory, 'test.sqlite')
    let repository = createRepository(path, { primary: true })
    try {
      const fields = normalizeFields('groups', { 集团名称: '本地客户', 往来角色: ['客户'], 资料状态: '正常' })
      const record = repository.createRecord({ kind: 'groups', fields, actorAuthUserId: 'admin' })
      expect(record.code).toMatch(/^FOL-G-\d{6}$/)
      expect(repository.primary!.jobs()).toEqual(expect.arrayContaining([expect.objectContaining({ recordId: record.id, version: 1, target: 'backup', state: 'pending' })]))
      repository.updateRecord({ kind: 'groups', id: record.id, fields: { ...fields, 集团名称: '新名称' }, expectedVersion: 1, actorAuthUserId: 'admin' })
      repository.close()
      repository = createRepository(path, { primary: true })
      expect(repository.getRecord('groups', record.id)).toMatchObject({ code: record.code, version: 2, fields: { 集团名称: '新名称' } })
      expect(repository.primary!.jobs().find(job => job.recordId === record.id && job.target === 'backup')?.version).toBe(2)
      expect(() => createRepository(path)).toThrow(/正式资料/)
    } finally { repository.close(); rmSync(directory, { recursive: true, force: true }) }
  })
  it('keeps backup errors separate from business availability and persists attachments', async () => {
    const repository = createRepository(':memory:', { primary: true })
    try {
      const record = repository.createRecord({ kind: 'products', fields: normalizeFields('products', { 产品名称: '产品', 资料状态: '正常' }), actorAuthUserId: 'admin' })
      repository.primary!.finish(record.id, 'backup', 1, 'failed', '飞书暂不可用')
      expect(repository.getRecord('products', record.id)).toMatchObject({ availability: 'available', syncStatus: 'pending' })
      const input = { data: Buffer.from('%PDF-1.7\nlocal fixture'), name: '资料.pdf', type: 'application/pdf', actorAuthUserId: 'admin' }
      const saved = repository.primary!.upload(input)
      expect(repository.primary!.download(saved.fileToken).data).toEqual(input.data)
      expect(() => repository.primary!.upload({ ...input, data: Buffer.from('not a pdf') })).toThrow(/附件/)
    } finally { repository.close() }
  })
  it('retires pre-existing contact backup triggers and jobs when reopening a primary database', () => {
    const directory = mkdtempSync(join(tmpdir(), 'folio-primary-retired-backup-'))
    const path = join(directory, 'test.sqlite')
    let repository = createRepository(path, { primary: true })
    try {
      const entity = repository.createRecord({ kind: 'entities', fields: normalizeFields('entities', { 全名: '主体', 主体用途: ['我方主体'], 资料状态: '正常' }), actorAuthUserId: 'admin' })
      const input = { entityId: entity.id, name: '联系人', phone: '00000000', status: '正常' as const, actorAuthUserId: 'admin', actorDisplayName: '管理员' }
      repository.close()
      const db = new DatabaseSync(path)
      try {
        for (const event of ['insert', 'update']) {
          db.exec(`create trigger folio_contacts_primary_${event} after ${event} on folio_contacts begin
            insert or replace into folio_primary_deliveries(record_id,kind,version,target)
            values(new.id,'contacts',new.version,'backup');
          end;`)
        }
        db.exec("insert into folio_primary_deliveries(record_id,kind,version,target,state) values('legacy','contacts',1,'backup','failed')")
      } finally { db.close() }
      repository = createRepository(path, { primary: true })
      const contact = repository.createContact(input)
      const updated = repository.updateContact(contact.id, contact.version, { ...input, name: '新联系人' })
      expect(repository.getContact(contact.id)).toEqual(updated)
      expect(repository.primary!.jobs().map(job => job.recordId)).toEqual([entity.id, entity.id])
      const check = new DatabaseSync(path, { readOnly: true })
      try {
        expect(check.prepare("select record_id, version from folio_primary_deliveries where kind='contacts'").all()).toEqual([{ record_id: 'legacy', version: 1 }])
      } finally { check.close() }
    } finally { repository.close(); rmSync(directory, { recursive: true, force: true }) }
  })
})
