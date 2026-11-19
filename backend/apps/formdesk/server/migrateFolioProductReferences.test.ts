import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it } from 'vitest'

import { createBlankDraftValues } from '../shared/draftModel.js'
import type { BootstrapPayload, FolioDocumentSnapshotReference } from '../shared/types.js'
import { createDocumentFolioSnapshotResolver } from './documentFolioSnapshots.js'
import { migrateFolioProductReferences, readFolioProductAliases } from './migrateFolioProductReferences.js'
import { createRepository } from './repository.js'

const cleanup: Array<() => void> = []
afterEach(() => cleanup.splice(0).reverse().forEach(fn => fn()))

function fixture() {
  const directory = mkdtempSync(join(tmpdir(), 'formdesk-product-cutover-'))
  cleanup.push(() => rmSync(directory, { recursive: true, force: true }))
  const sqlitePath = join(directory, 'test.sqlite')
  const repository = createRepository({ sqlitePath })
  const db = new DatabaseSync(sqlitePath)
  cleanup.push(() => { db.close(); repository.close() })
  const user = repository.createUser({ username: 'product-test', name: '测试', role: 'admin' })
  const legacy = { officialName: 'product-main', specification: 'sku-old' }
  const local = repository.provisionFolioRecord('products', legacy.specification, {
    officialName: '合成产品', specification: '16KG/箱', aliasName: '本地别名', unit: '箱', requiresContract: false,
  }, legacy).record
  repository.activateFolioRecord('products', local.id)
  repository.setFolioAvailability('products', local.id, 'active', legacy)
  const aliases = readFolioProductAliases({ records: [{ id: legacy.officialName, kind: 'products', legacySkuRecordIds: [legacy.specification] }] })
  return { repository, db, user, local, legacy, aliases }
}

it('migrates current references atomically and preserves an exact historical revision in a saved draft', async () => {
  const f = fixture()
  const apply = () => migrateFolioProductReferences(f.db, f.aliases, true)
  expect(migrateFolioProductReferences(f.db, f.aliases, false)).toEqual({ bindings: 1, availability: 1 })
  expect(f.repository.findFolioBindingSource('products', f.legacy.specification)).toBe(f.local.id)
  expect(apply()).toEqual({ bindings: 1, availability: 1 })
  expect(apply()).toEqual({ bindings: 0, availability: 0 })
  expect(f.repository.findFolioBindingSource('products', f.legacy.officialName)).toBe(f.local.id)
  expect(f.repository.getFolioBindingMetadata('products', f.local.id)).toMatchObject({
    status: 'active',
    fieldRecords: { officialName: f.legacy.officialName, specification: f.legacy.officialName },
    legacyProductFieldRecords: f.legacy,
  })
  expect(f.repository.getFolioSourceRecord('products', f.local.id)).toEqual(f.local)

  const oldReference: FolioDocumentSnapshotReference = { sourceTable: 'products', sourceRecordId: f.local.id, fieldRefs: {
    officialName: { recordId: f.legacy.officialName, kind: 'products', version: 1, fieldName: '产品名称' },
    specification: { recordId: f.legacy.specification, kind: 'skus', version: 2, fieldName: '规格名称' },
  } }
  const fieldRefs = {
    officialName: { ...oldReference.fieldRefs.officialName, version: 3 },
    specification: { recordId: f.legacy.officialName, kind: 'products', version: 3, fieldName: '规格名称' },
  }
  const resolver = createDocumentFolioSnapshotResolver(f.repository, {
    sourceSnapshots: async () => [{
      sourceTable: 'products', sourceRecordId: f.local.id, managed: true, selectable: true, fieldRefs,
      fields: { officialName: '当前产品', specification: '16KG/箱' }, selectionIssues: [], revisions: [], resolvedAt: '2026-11-19T00:00:00Z',
    }],
    exactRevision: async (kind, recordId, version) => ({
      recordId, kind, version, fields: kind === 'skus' ? { 规格名称: '冻结规格' } : { 产品名称: '冻结品名' },
    }),
  })
  const draft = { ...createBlankDraftValues({ currentUser: f.user, masterData: f.repository.listMasterData(f.user) } as BootstrapPayload), productId: f.local.id }
  const current = await resolver.resolve(draft, f.user, undefined)
  expect(current.folioSnapshots[0]?.fieldRefs).toEqual(fieldRefs)
  expect(current.masterData.products.find(row => row.id === f.local.id)).toMatchObject({ officialName: '当前产品', specification: '16KG/箱' })
  const saved = await resolver.resolve(draft, f.user, [oldReference])
  expect(saved.folioSnapshots).toEqual([oldReference])
  expect(saved.masterData.products.find(row => row.id === f.local.id)).toMatchObject({ officialName: '冻结品名', specification: '冻结规格' })
  await expect(resolver.resolve(draft, f.user, [{ ...oldReference, fieldRefs: {
    ...oldReference.fieldRefs, specification: { ...oldReference.fieldRefs.specification, recordId: 'another-sku' },
  } }])).rejects.toMatchObject({ status: 409 })
})

it('rejects absent aliases and a second local row claiming the same canonical product', () => {
  const f = fixture()
  expect(() => migrateFolioProductReferences(f.db, [], true)).toThrow('历史规格缺少有效 Folio 关联')
  const competing = f.repository.provisionFolioRecord('products', f.legacy.officialName, {
    officialName: '另一合成产品', specification: '16KG/箱', aliasName: '', unit: '箱', requiresContract: false,
  }, { officialName: f.legacy.officialName, specification: f.legacy.officialName }).record
  f.repository.activateFolioRecord('products', competing.id)
  expect(() => migrateFolioProductReferences(f.db, f.aliases, true)).toThrow('未完成或冲突')
  expect(f.repository.getFolioBindingMetadata('products', f.local.id)).toMatchObject({ fieldRecords: f.legacy })
  expect(f.repository.findFolioBindingSource('products', f.legacy.officialName)).toBe(competing.id)
})

it('rejects a legacy catalog or duplicate canonical product IDs', () => {
  const record = { id: 'product', kind: 'products', legacySkuRecordIds: [] }
  expect(() => readFolioProductAliases({ records: [{ ...record, legacySkuRecordIds: undefined }] })).toThrow('Folio 产品编号或历史规格身份无效')
  expect(() => readFolioProductAliases({ records: [record, record] })).toThrow('Folio 产品编号或历史规格身份无效')
})
