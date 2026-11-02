import { expect, it } from 'vitest'
import { isDirectFolioRecord, localFolioCustomerOptions } from './folioSelectionOptions'
import type { FolioCatalogRecord } from './folioCatalog'

it('requires a customer counterparty entity for a new FormDesk customer choice', () => {
  const base: FolioCatalogRecord = { id: 'entity', kind: 'entities', version: 1, availability: 'available', fields: { 主体用途: ['往来主体'], 往来角色: ['客户', '供应商'] } }
  expect(isDirectFolioRecord('customers', base)).toBe(true)
  expect(isDirectFolioRecord('customers', { ...base, kind: 'groups' })).toBe(false)
  expect(isDirectFolioRecord('customers', { ...base, fields: { 主体用途: ['往来主体'], 往来角色: ['供应商'] } })).toBe(false)
  expect(isDirectFolioRecord('customers', { ...base, fields: { 主体用途: ['我方主体'], 往来角色: ['客户'] } })).toBe(false)
  expect(isDirectFolioRecord('upstreamCompanies', base)).toBe(true)
})

it('keeps legacy group references visible only for an already selected draft, without replacing its identity', () => {
  const customers = [{ id: 'old', name: '旧集团', shortName: '旧' }, { id: 'existing-fe', name: '既有往来公司', shortName: '公司' }]
  const catalog = { records: [{ id: 'group', kind: 'groups', code: 'FG-001', version: 1, availability: 'available', fields: { 集团名称: '旧集团' } }], bindings: [{ sourceRecordId: 'old', folioRecordId: 'group' }], boundRecordIds: ['group'] }
  expect(localFolioCustomerOptions(customers, catalog, '')).toEqual([{ value: 'existing-fe', label: '公司（既有往来公司）' }])
  expect(localFolioCustomerOptions(customers, catalog, 'old')).toContainEqual({ value: 'old', label: '旧（旧集团）（集团关联待核对）' })
  expect(customers[0].id).toBe('old')
})
