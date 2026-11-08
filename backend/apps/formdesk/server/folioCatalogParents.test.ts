import { expect, it } from 'vitest'
import { folioCatalogForUser, type CenterRecord } from './folioConsumerRoutes.js'
import type { Repository } from './repository.js'
import type { UserRecord } from '../shared/types.js'

it('keeps only referenced group labels after customer filtering without binding groups as customers', () => {
  const repository = {
    listSharedCatalog: () => ({ customers: [{ id: 'local-company' }] }),
    getFolioBindingMetadata: () => undefined,
  } as unknown as Repository
  const user = { role: 'user' } as UserRecord
  const record = (id: string, kind: string, fields: Record<string, unknown>): CenterRecord => ({ id, kind, fields, version: 1, availability: 'available', code: null })
  const result = folioCatalogForUser(repository, 'customers', user, {
    records: [
      record('company', 'entities', { 全名: '示例公司', 主体用途: ['往来主体'], 往来角色: ['客户'], 所属集团: ['group'] }),
      record('group', 'groups', { 集团名称: '示例集团', 简称: '示例', privateField: 'excluded' }),
      record('unrelated', 'groups', { 集团名称: '无关集团' }),
    ],
    mappings: [{ sourceSystem: 'formdesk', sourceTable: 'customers', sourceRecordId: 'local-company', recordId: 'company' }],
  })
  expect(result.records.map(row => row.id)).toEqual(['company', 'group'])
  expect(result.records[1].fields).toEqual({ 集团名称: '示例集团', 简称: '示例' })
  expect(result.boundRecordIds).toEqual(['company'])
  expect(result.bindings).toEqual([{ folioRecordId: 'company', sourceRecordId: 'local-company' }])
})
