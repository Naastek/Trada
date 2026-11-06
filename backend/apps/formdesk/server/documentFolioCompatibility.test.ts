import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { BootstrapPayload, FolioDocumentSnapshotReference } from '../shared/types.js'
import { createBlankDraftValues } from '../shared/draftModel.js'
import { createRepository } from './repository.js'
import { createDocumentFolioSnapshotResolver } from './documentFolioSnapshots.js'

const cleanup: Array<() => void> = []
afterEach(() => cleanup.splice(0).reverse().forEach(fn => fn()))
function fixture(kind: 'groups' | 'entities', staticOnly = false, automatic = false) {
  const directory = mkdtempSync(join(tmpdir(), 'formdesk-entity-snapshot-'))
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }))
  const repository = createRepository({ sqlitePath: join(directory, 'fixture.sqlite') })
  cleanup.push(() => repository.close())
  const user = repository.createUser({ username: 'compat-reader', name: 'Synthetic reader', role: 'admin' })
  const customer = staticOnly
    ? repository.createRecord('customers', { name: '当前本地名称', shortName: '当前', pickupServiceCompanyId: '', deliveryServiceCompanyId: '' })
    : repository.provisionFolioRecord('customers', 'folio-customer', { name: '当前本地名称', shortName: '当前' }, { name: 'folio-customer', shortName: 'folio-customer' }, undefined, automatic).record
  if (!staticOnly) repository.activateFolioRecord('customers', customer.id)
  const fieldName = kind === 'groups' ? '集团名称' : '全名'
  const reference: FolioDocumentSnapshotReference = { sourceTable: 'customers', sourceRecordId: customer.id, fieldRefs: {
    name: { recordId: 'folio-customer', kind, version: 2, fieldName },
    shortName: { recordId: 'folio-customer', kind, version: 2, fieldName: '简称' },
  } }
  const snapshot = { sourceTable: 'customers', sourceRecordId: customer.id, managed: true, selectable: true, fields: { name: '当前共同资料名称', shortName: '当前' }, fieldRefs: reference.fieldRefs, revisions: [], selectionIssues: [], resolvedAt: '2026-11-02T00:00:00Z' }
  const client = { sourceSnapshots: vi.fn(async () => [snapshot]), exactRevision: vi.fn(async () => ({ recordId: 'folio-customer', kind, version: 2, fields: { [fieldName]: '历史冻结名称', 简称: '历史' } })) }
  const bootstrap = { currentUser: user, masterData: repository.listMasterData(user), documentDefaults: { operatorName: user.name, operatorPhone: '' }, signingPresets: [] } as BootstrapPayload
  const draft = { ...createBlankDraftValues(bootstrap), customerId: customer.id }
  return { repository, user, customer, draft, client, reference, resolver: createDocumentFolioSnapshotResolver(repository, client, staticOnly ? new Map([[customer.id, { name: 'folio-customer', shortName: 'folio-customer' }]]) : undefined) }
}

it('reads explicit historical group references but rejects new capture and new export selection', async () => {
  const f = fixture('groups')
  await expect(f.resolver.capture(f.draft, f.user, [{ sourceTable: 'customers', sourceRecordId: f.customer.id }])).rejects.toThrow('集团关联待核对')
  await expect(f.resolver.resolve(f.draft, f.user, undefined)).rejects.toThrow('集团关联待核对')
  const historical = await f.resolver.resolve(f.draft, f.user, [f.reference])
  expect(historical.masterData.customers.find(row => row.id === f.customer.id)?.name).toBe('历史冻结名称')
  expect(historical.folioSnapshots).toEqual([f.reference])
  await expect(f.resolver.resolve(f.draft, f.user, [f.reference], { allowLegacyGroupReferences: false })).rejects.toThrow('集团关联待核对')
})

it('continues existing entity business and frozen snapshots without requiring inferred role tags', async () => {
  const f = fixture('entities')
  const captured = await f.resolver.capture(f.draft, f.user, [{ sourceTable: 'customers', sourceRecordId: f.customer.id }])
  expect(captured[0]?.fieldRefs.name?.fieldName).toBe('全名')
  const current = await f.resolver.resolve(f.draft, f.user, undefined)
  expect(current.masterData.customers.find(row => row.id === f.customer.id)?.name).toBe('当前共同资料名称')
  const frozen = await f.resolver.resolve(f.draft, f.user, [f.reference], { allowLegacyGroupReferences: false })
  expect(frozen.masterData.customers.find(row => row.id === f.customer.id)?.name).toBe('历史冻结名称')
})


it('rejects new use of an existing static group mapping without creating a dynamic binding', async () => {
  const f = fixture('groups', true)
  await expect(f.resolver.capture(f.draft, f.user, [{ sourceTable: 'customers', sourceRecordId: f.customer.id }])).rejects.toThrow('集团关联待核对')
  await expect(f.resolver.resolve(f.draft, f.user, undefined)).rejects.toThrow('集团关联待核对')
  expect(f.repository.getFolioBindingMetadata('customers', f.customer.id)).toBeUndefined()
})

it('keeps a static entity without role tags on its existing local business and snapshot behavior', async () => {
  const f = fixture('entities', true)
  await expect(f.resolver.capture(f.draft, f.user, [{ sourceTable: 'customers', sourceRecordId: f.customer.id }])).resolves.toEqual([])
  const result = await f.resolver.resolve(f.draft, f.user, undefined)
  expect(result.masterData.customers.find(row => row.id === f.customer.id)?.name).toBe('当前本地名称')
  expect(result.folioSnapshots).toEqual([])
  expect(f.repository.getFolioBindingMetadata('customers', f.customer.id)).toBeUndefined()
})

it('does not introduce Folio reads for an unmanaged local customer', async () => {
  const f = fixture('entities', true)
  const resolver = createDocumentFolioSnapshotResolver(f.repository, f.client)
  await expect(resolver.capture(f.draft, f.user, [{ sourceTable: 'customers', sourceRecordId: f.customer.id }])).resolves.toEqual([])
  const resolved = await resolver.resolve(f.draft, f.user, undefined)
  expect(resolved.masterData.customers.find(row => row.id === f.customer.id)?.name).toBe('当前本地名称')
  expect(f.client.sourceSnapshots).not.toHaveBeenCalled()
})

it('keeps exact historical group snapshots readable during and after a reviewed company replacement', async () => {
  const f = fixture('groups')
  const newFields = { name: '核对后的具体公司', shortName: '新公司' }
  f.repository.provisionExistingFolioRecord('customers', f.customer.id, 'reviewed-entity', newFields, { name: f.customer.name, shortName: f.customer.shortName }, { name: 'reviewed-entity', shortName: 'reviewed-entity' }, f.user, 'folio-customer')
  const during = await f.resolver.resolve(f.draft, f.user, [f.reference])
  expect(during.masterData.customers.find(row => row.id === f.customer.id)?.name).toBe('历史冻结名称')
  f.repository.activateFolioRecord('customers', f.customer.id, f.user, newFields)
  const after = await f.resolver.resolve(f.draft, f.user, [f.reference])
  expect(after.masterData.customers.find(row => row.id === f.customer.id)?.name).toBe('历史冻结名称')
  expect(after.folioSnapshots).toEqual([f.reference])
  expect(f.repository.getFolioSourceRecord('customers', f.customer.id)?.name).toBe(newFields.name)
  await expect(f.resolver.resolve(f.draft, f.user, [f.reference], { allowLegacyGroupReferences: false })).rejects.toThrow('集团关联待核对')
  const forged = { ...f.reference, fieldRefs: Object.fromEntries(Object.entries(f.reference.fieldRefs).map(([name, value]) => [name, { ...value, recordId: 'unrelated-group' }])) }
  await expect(f.resolver.resolve(f.draft, f.user, [forged])).rejects.toThrow('共同资料版本关联需要核对')
})

it('preserves a name-only historical group snapshot when the reviewed entity also binds shortName', async () => {
  const f = fixture('groups', true)
  f.repository.provisionExistingFolioRecord('customers', f.customer.id, 'folio-customer', { name: f.customer.name }, { name: f.customer.name }, { name: 'folio-customer' }, f.user)
  f.repository.activateFolioRecord('customers', f.customer.id, f.user)
  const historical = { ...f.reference, fieldRefs: { name: f.reference.fieldRefs.name } }
  const newFields = { name: '核对后的具体公司', shortName: '新公司' }
  f.repository.provisionExistingFolioRecord('customers', f.customer.id, 'reviewed-entity', newFields, { name: f.customer.name, shortName: f.customer.shortName }, { name: 'reviewed-entity', shortName: 'reviewed-entity' }, f.user, 'folio-customer')
  f.repository.activateFolioRecord('customers', f.customer.id, f.user, newFields)
  const result = await f.resolver.resolve(f.draft, f.user, [historical])
  expect(result.masterData.customers.find(row => row.id === f.customer.id)?.name).toBe('历史冻结名称')
  expect(result.folioSnapshots).toEqual([historical])
})

it('rejects automatic customer capture without current role evidence even when an older Folio response claims it selectable', async () => {
  const f = fixture('entities', false, true)
  await expect(f.resolver.capture(f.draft, f.user, [{ sourceTable: 'customers', sourceRecordId: f.customer.id }])).rejects.toMatchObject({ status: 409 })
  const frozen = await f.resolver.resolve(f.draft, f.user, [f.reference])
  expect(frozen.masterData.customers.find(row => row.id === f.customer.id)?.name).toBe('历史冻结名称')
})
