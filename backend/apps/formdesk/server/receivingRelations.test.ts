import { expect, it } from 'vitest'
import type { BootstrapPayload } from '../shared/types.js'
import { receivingRelations } from './receivingRelations.js'
import type { FolioConsumerCatalog } from './folioConsumerRoutes.js'

it('joins identities through the same available group without expanding customer grants', () => {
  const bootstrap = { currentUser: { role: 'user', customerIds: ['company'] }, masterData: { customers: [{ id: 'company' }, { id: 'other' }], warehouses: [{ id: 'local-warehouse' }, { id: 'unrelated' }] } } as BootstrapPayload
  const catalog: FolioConsumerCatalog = {
    records: [
      { id: 'group', kind: 'groups', fields: { 集团名称: '示例集团' } },
      { id: 'entity', kind: 'entities', fields: { 所属集团: ['group'], 主体用途: ['往来主体'], 往来角色: ['客户'] } },
      { id: 'location', kind: 'locations', fields: { 所属集团: ['group'] } },
      { id: 'elsewhere', kind: 'locations', fields: { 所属集团: ['unrelated-group'] } },
    ].map(row => ({ ...row, version: 1, availability: 'available', code: null })),
    mappings: [['customers', 'company', 'entity'], ['customers', 'other', 'entity'], ['warehouses', 'local-warehouse', 'location'], ['warehouses', 'unrelated', 'elsewhere']].map(([sourceTable, sourceRecordId, recordId]) => ({ sourceSystem: 'formdesk', sourceTable, sourceRecordId, recordId })),
  }
  expect(receivingRelations(bootstrap, catalog)).toEqual([{ customerId: 'company', groupNames: ['示例集团'], warehouseIds: ['local-warehouse'] }])
  catalog.records[2].availability = 'archived'
  expect(receivingRelations(bootstrap, catalog)[0].warehouseIds).toEqual([])
  catalog.records[0].availability = 'archived'
  expect(receivingRelations(bootstrap, catalog)[0].groupNames).toEqual([])
  catalog.mappings.push({ ...catalog.mappings[0], recordId: 'elsewhere' })
  expect(receivingRelations(bootstrap, catalog)).toEqual([])
})
