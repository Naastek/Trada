import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import express from 'express'

import { createApp } from '../server/createApp.js'
import { createRepository } from '../server/repository.js'

if (process.env.NODE_ENV !== 'development') throw new Error('Label QA fixture requires NODE_ENV=development')
if (resolve(process.cwd()) !== resolve(import.meta.dirname, '../../../..')) throw new Error('Run Label QA fixture from the Trada repository root')

const directory = resolve(process.cwd(), '.codex-local/label-qa')
const database = join(directory, 'folio.sqlite')
const marker = join(directory, 'fixture.json')
const token = process.env.FOLIO_LABEL_QA_TOKEN?.trim() || 'label-qa-local-token'
if (token.length < 12) throw new Error('FOLIO_LABEL_QA_TOKEN is too short')
if (existsSync(database) !== existsSync(marker)) throw new Error('Label QA database and marker must both be present or absent; inspect the fixture before proceeding')
mkdirSync(directory, { recursive: true })
const repository = createRepository(database)
let ids: { ownEntityId: string; manufacturerId: string; contactId: string }
if (existsSync(marker)) {
  ids = JSON.parse(readFileSync(marker, 'utf8')) as typeof ids
  repository.getRecord('entities', ids.ownEntityId)
  repository.getRecord('entities', ids.manufacturerId)
  repository.getContact(ids.contactId)
} else {
  const actorAuthUserId = 'qa:label'
  const actorDisplayName = 'Label 验收'
  const entity = (name: string, usage: string[]) => repository.createRecord({ kind: 'entities', fields: { 全名: name, 简称: null, 主体用途: usage, 所属集团: [], 税号: null, 登记地址: null, 营业执照: [], 其他资质: [], 资料状态: '正常' }, actorAuthUserId, actorDisplayName })
  const own = entity('样品公司（验收）', ['我方主体'])
  const manufacturer = entity('样品生产商（验收）', ['往来主体'])
  const contact = repository.createContact({ entityId: own.id, name: '样品联系人', phone: '13800000000', status: '正常', actorAuthUserId, actorDisplayName })
  ids = { ownEntityId: own.id, manufacturerId: manufacturer.id, contactId: contact.id }
  writeFileSync(marker, JSON.stringify(ids, null, 2), { flag: 'wx', mode: 0o600 })
}

const actor = { authUserId: 'qa:label', username: 'qa-label', displayName: 'Label 验收', isPlatformAdmin: true, canEdit: true }
const fixture = express()
fixture.get('/api/passauth/readonly-preview', (_request, response) => {
  response.json({ actor: { accountId: actor.authUserId, username: actor.username, displayName: actor.displayName }, canStart: false, invalid: false, context: null, accounts: [], modules: ['folio', 'label'] })
})
fixture.get('/api/auth/preferences/theme', (_request, response) => {
  response.json({ theme: 'turquoise', revision: 0 })
})
fixture.use(createApp(repository, { labelToken: token, authOverride: actor }))
const server = fixture.listen(18897, '127.0.0.1', () => {
  console.log(JSON.stringify({ url: 'http://127.0.0.1:18897', database, ids }))
})
function shutdown() { server.close(() => { repository.close(); process.exit(0) }) }
process.on('SIGINT', shutdown)
process.on('SIGTERM', shutdown)
