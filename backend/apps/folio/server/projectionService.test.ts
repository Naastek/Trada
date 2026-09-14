import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { normalizeFields } from './catalog.js'
import { loadProjectionConfig, prepareProjectionService, type BaselineInput, type ProjectionConfig } from './projectionService.js'
import { createRepository } from './repository.js'

const config: ProjectionConfig = { formdesk: { baseUrl: 'http://127.0.0.1:9999', token: 'synthetic-only' } }
const sourceResponse = (collection: string, fields: Record<string, unknown>, status = 200) => new Response(JSON.stringify(status === 200 ? { app: 'formdesk', collection, sourceId: 'source-1', fields } : { message: 'synthetic error' }), { status, headers: { 'content-type': 'application/json' } })
const response = (fields: Record<string, unknown>, status = 200) => sourceResponse('customers', fields, status)
const group = (name: string) => normalizeFields('groups', { 集团名称: name, 资料状态: '使用中' })

type Fixture = ReturnType<typeof setup>
const fixtures: Fixture[] = []
afterEach(() => { for (const fixture of fixtures.splice(0)) { fixture.service.close(); fixture.repository.close(); rmSync(fixture.directory, { recursive: true, force: true }) } })

function setup(fetcher: typeof fetch) {
  const directory = mkdtempSync(join(tmpdir(), 'folio-projection-test-'))
  const sqlitePath = join(directory, 'folio.sqlite')
  const repository = createRepository(sqlitePath)
  const record = repository.upsertSyncRecord({ kind: 'groups', externalId: 'rec_group_1', fields: group('旧名'), baseline: group('旧名'), actorAuthUserId: 'system:feishu' })
  repository.registerSourceMapping({ kind: 'groups', sourceSystem: 'formdesk', sourceTable: 'customers', sourceRecordId: 'source-1', recordId: record.id, externalId: 'rec_group_1' })
  const service = prepareProjectionService(sqlitePath, repository, config, fetcher)
  const baseline: BaselineInput = { sourceSystem: 'formdesk', sourceTable: 'customers', sourceRecordId: 'source-1', fields: { name: '旧名', shortName: '' }, fieldBindings: { name: { recordId: record.id, fieldName: '集团名称' } } }
  const fixture = { directory, sqlitePath, repository, service, record, baseline }
  fixtures.push(fixture)
  return fixture
}
function setupOptionalSource(fetcher: typeof fetch, sourceTable: 'service_companies' | 'upstream_companies' | 'warehouses', warehouseField: 'receiverAddress' | 'receiverName' | 'receiverPhone' = 'receiverAddress') {
  const directory = mkdtempSync(join(tmpdir(), 'folio-optional-projection-test-'))
  const sqlitePath = join(directory, 'folio.sqlite')
  const repository = createRepository(sqlitePath)
  const kind = sourceTable === 'warehouses' ? 'locations' : 'entities'
  const fields = kind === 'locations'
    ? normalizeFields(kind, { 仓库名称: 'QA仓', 详细地址: null })
    : normalizeFields(kind, { 全名: 'QA主体', 简称: null })
  const record = repository.upsertSyncRecord({ kind, externalId: 'rec_optional_1', fields, baseline: fields, actorAuthUserId: 'system:feishu' })
  repository.registerSourceMapping({ kind, sourceSystem: 'formdesk', sourceTable, sourceRecordId: 'source-1', recordId: record.id, externalId: 'rec_optional_1' })
  const service = prepareProjectionService(sqlitePath, repository, config, fetcher)
  const fieldName = sourceTable === 'warehouses' ? warehouseField : 'shortName'
  const folioField = sourceTable === 'warehouses' ? { receiverAddress: '详细地址', receiverName: '联系人', receiverPhone: '联系电话' }[warehouseField] : '简称'
  const baseline: BaselineInput = { sourceSystem: 'formdesk', sourceTable, sourceRecordId: 'source-1', fields: { [fieldName]: '旧值' }, fieldBindings: { [fieldName]: { recordId: record.id, fieldName: folioField } } }
  const fixture = { directory, sqlitePath, repository, service, record, baseline }
  fixtures.push(fixture)
  return fixture
}
function setupSkuProjection(fetcher: typeof fetch) {
  const directory = mkdtempSync(join(tmpdir(), 'folio-sku-projection-test-'))
  const sqlitePath = join(directory, 'folio.sqlite')
  const repository = createRepository(sqlitePath)
  const product = repository.createRecord({ kind: 'products', actorAuthUserId: 'admin', fields: { 产品名称: 'QA 产品', 品牌: null, 资料状态: null } })
  const fields = normalizeFields('skus', { 所属产品: [product.id], 每包装净含量: 500, 计量单位: 'mL', 包装单位: '瓶', 每包装净重: null, 净重单位: null, 资料状态: '使用中' })
  const record = repository.upsertSyncRecord({ kind: 'skus', externalId: 'rec_sku_1', fields, baseline: fields, actorAuthUserId: 'system:feishu' })
  repository.registerSourceMapping({ kind: 'skus', sourceSystem: 'formdesk', sourceTable: 'products', sourceRecordId: 'source-1', recordId: record.id, externalId: 'rec_sku_1' })
  const service = prepareProjectionService(sqlitePath, repository, config, fetcher)
  const baseline: BaselineInput = {
    sourceSystem: 'formdesk', sourceTable: 'products', sourceRecordId: 'source-1', fields: { specification: '旧规格' },
    fieldBindings: { specification: { recordId: record.id, fieldName: '规格名称', publishAfterVersion: record.version } },
  }
  const fixture = { directory, sqlitePath, repository, service, record, fields, baseline }
  fixtures.push(fixture)
  return fixture
}
function edit(fixture: Fixture, name: string) {
  const current = fixture.repository.getSyncRecord('groups', fixture.record.id)
  fixture.repository.updateRecord({ kind: 'groups', id: current.id, fields: group(name), expectedVersion: current.version, actorAuthUserId: 'admin' })
}
function storedBaseline(sqlitePath: string) {
  const db = new DatabaseSync(sqlitePath)
  try { const row = db.prepare('select fields_json from folio_projection_baselines').get() as { fields_json: string }; return JSON.parse(row.fields_json) as Record<string, unknown> }
  finally { db.close() }
}
function storedResolutionAudit(sqlitePath: string) {
  const db = new DatabaseSync(sqlitePath)
  try { return db.prepare('select actor_auth_user_id,choice from folio_projection_conflict_audit').all() }
  finally { db.close() }
}

describe('Folio application projections', () => {
  it('projects missing-record archival and restoration without rewriting source fields', async () => {
    const fetcher = vi.fn<typeof fetch>(async (url, init) => {
      if (String(url).endsWith('/availability')) {
        const body = JSON.parse(String(init?.body))
        return new Response(JSON.stringify({ app: 'formdesk', collection: 'customers', sourceId: 'source-1', availability: body.availability }))
      }
      return response({ name: '旧名', shortName: '' })
    })
    const f = setup(fetcher)
    f.service.registerBaseline(f.baseline)
    f.repository.markSyncStatus(f.record.id, { status: 'missing' })
    const missing = f.repository.getRecord('groups', f.record.id)
    f.repository.archiveMissingRecord({ id: missing.id, expectedVersion: missing.version, actorAuthUserId: 'admin' })
    expect(await f.service.run()).toMatchObject({ status: 'succeeded' })
    expect(fetcher.mock.calls).toHaveLength(1)
    expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body))).toMatchObject({ availability: 'archived', fieldRecords: { name: f.record.id } })
    const archived = f.repository.getSyncRecord('groups', f.record.id)
    f.repository.upsertSyncRecord({ kind: 'groups', id: archived.id, externalId: archived.externalId!, fields: archived.fields, baseline: archived.fields, expectedVersion: archived.version, actorAuthUserId: 'system:feishu' })
    expect(await f.service.run()).toMatchObject({ status: 'succeeded' })
    expect(fetcher.mock.calls.filter(([url]) => String(url).endsWith('/availability')).map(([, init]) => JSON.parse(String(init?.body)).availability)).toEqual(['archived', 'available'])
  })

  it('propagates explicit deactivation and does not claim success after an invalid availability receipt', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ app: 'wrong' })))
    const f = setup(fetcher)
    f.service.registerBaseline(f.baseline)
    f.repository.updateRecord({ kind: 'groups', id: f.record.id, expectedVersion: f.record.version, fields: normalizeFields('groups', { 集团名称: '旧名', 资料状态: '停用' }), actorAuthUserId: 'admin', confirmDeactivate: true })
    expect(await f.service.run()).toMatchObject({ status: 'failed', errors: 1 })
    expect(JSON.parse(String(fetcher.mock.calls[0][1]?.body)).availability).toBe('archived')
    expect(storedBaseline(f.sqlitePath).name).toBe('旧名')
  })
  it('initializes once and patches only a bound changed field after compare-and-swap', async () => {
    let remote = '旧名'; const writes: Array<Record<string, unknown>> = []
    const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
      if (init?.method === 'PUT') { const body = JSON.parse(String(init.body)) as Record<string, unknown>; writes.push(body); remote = String((body.fields as Record<string, unknown>).name); return response({ name: remote, shortName: '' }) }
      return response({ name: remote, shortName: '' })
    })
    const fixture = setup(fetcher)
    expect(fixture.service.registerBaseline(fixture.baseline)).toEqual({ created: true })
    expect(fixture.service.getManagedFields('formdesk', 'customers', 'source-1')).toEqual(['name'])
    expect(fixture.service.getManagedFields('formdesk', 'customers', 'unknown')).toEqual([])
    expect(fixture.service.registerBaseline({ ...fixture.baseline, fields: { name: '不可覆盖', shortName: '' } })).toEqual({ created: false })
    edit(fixture, '新名')
    expect(await fixture.service.run()).toMatchObject({ status: 'succeeded', updated: 1 })
    expect(writes).toEqual([{ app: 'formdesk', folioRecordId: fixture.record.id, fieldRecords: { name: fixture.record.id }, expected: { name: '旧名' }, fields: { name: '新名' } }])
    expect(storedBaseline(fixture.sqlitePath)).toEqual({ name: '新名', shortName: '' })
    expect(fetcher.mock.calls.every(([, init]) => new Headers(init?.headers).get('x-folio-service-token') === 'synthetic-only')).toBe(true)
  })

  it('persists source drift as a conflict and never writes over it', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => response({ name: '来源新名', shortName: '' }))
    const fixture = setup(fetcher)
    fixture.service.registerBaseline(fixture.baseline); edit(fixture, 'Folio新名')
    expect(await fixture.service.run()).toMatchObject({ status: 'failed', conflicts: 1 })
    expect(fixture.service.status().conflicts).toMatchObject([{ fieldName: 'name', expected: '旧名', current: '来源新名', desired: 'Folio新名' }])
    expect(fetcher.mock.calls.every(([, init]) => init?.method !== 'PUT')).toBe(true)
    expect(storedBaseline(fixture.sqlitePath).name).toBe('旧名')
  })

  it('checks source drift even when Folio has no local delta', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => response({ name: '来源新名', shortName: '' }))
    const fixture = setup(fetcher)
    fixture.service.registerBaseline(fixture.baseline)
    expect(await fixture.service.run()).toMatchObject({ status: 'failed', conflicts: 1, updated: 0 })
    const conflict = fixture.service.status().conflicts[0]!
    expect(conflict).toMatchObject({ expected: '旧名', current: '来源新名', desired: '旧名', reason: '来源资料已变化' })
    await fixture.service.run()
    expect(fixture.service.status().conflicts[0]?.version).toBe(conflict.version)
    expect(fetcher.mock.calls.every(([, init]) => init?.method !== 'PUT')).toBe(true)
  })

  it('resolves a conflict with the Folio value after fresh source and version CAS checks', async () => {
    let remote = '来源新名'; const writes: Array<Record<string, unknown>> = []
    const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
      if (init?.method === 'PUT') { const body = JSON.parse(String(init.body)) as Record<string, unknown>; writes.push(body); remote = String((body.fields as Record<string, unknown>).name) }
      return response({ name: remote, shortName: '' })
    })
    const fixture = setup(fetcher)
    fixture.service.registerBaseline(fixture.baseline); edit(fixture, 'Folio新名')
    await fixture.service.run()
    const conflict = fixture.service.status().conflicts[0]!
    await expect(fixture.service.resolveConflict({ sourceSystem: conflict.sourceSystem, sourceTable: conflict.sourceTable, sourceRecordId: conflict.sourceRecordId, fieldName: conflict.fieldName, version: conflict.version, baselineVersion: conflict.baselineVersion, recordVersion: conflict.recordVersion, choice: 'folio', actorAuthUserId: 'admin' })).resolves.toMatchObject({ recordId: fixture.record.id, recordVersion: conflict.recordVersion, choice: 'folio' })
    expect(writes).toEqual([{ app: 'formdesk', folioRecordId: fixture.record.id, fieldRecords: { name: fixture.record.id }, expected: { name: '来源新名' }, fields: { name: 'Folio新名' } }])
    expect(fixture.service.status().conflicts).toEqual([])
    expect(storedBaseline(fixture.sqlitePath).name).toBe('Folio新名')
    expect(storedResolutionAudit(fixture.sqlitePath)).toEqual([{ actor_auth_user_id: 'admin', choice: 'folio' }])
  })

  it('resolves a conflict with the source value through the repository and marks it pending', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => response({ name: '来源新名', shortName: '' }))
    const fixture = setup(fetcher)
    fixture.service.registerBaseline(fixture.baseline); edit(fixture, 'Folio新名')
    await fixture.service.run()
    const conflict = fixture.service.status().conflicts[0]!
    const result = await fixture.service.resolveConflict({ sourceSystem: conflict.sourceSystem, sourceTable: conflict.sourceTable, sourceRecordId: conflict.sourceRecordId, fieldName: conflict.fieldName, version: conflict.version, baselineVersion: conflict.baselineVersion, recordVersion: conflict.recordVersion, choice: 'source', actorAuthUserId: 'admin' })
    expect(result).toMatchObject({ recordId: fixture.record.id, recordVersion: conflict.recordVersion + 1, choice: 'source' })
    expect(fixture.repository.getSyncRecord('groups', fixture.record.id)).toMatchObject({ syncStatus: 'pending', fields: { '集团名称': '来源新名' } })
    expect(fixture.service.status().conflicts).toEqual([])
    expect(storedBaseline(fixture.sqlitePath).name).toBe('来源新名')
    expect(fetcher.mock.calls.every(([, init]) => init?.method !== 'PUT')).toBe(true)
  })

  it('rejects a source resolution made against an obsolete Folio version', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => response({ name: '来源新名', shortName: '' }))
    const fixture = setup(fetcher)
    fixture.service.registerBaseline(fixture.baseline); edit(fixture, 'Folio新名')
    await fixture.service.run()
    const conflict = fixture.service.status().conflicts[0]!
    edit(fixture, '之后的本地修改')
    await expect(fixture.service.resolveConflict({ sourceSystem: conflict.sourceSystem, sourceTable: conflict.sourceTable, sourceRecordId: conflict.sourceRecordId, fieldName: conflict.fieldName, version: conflict.version, baselineVersion: conflict.baselineVersion, recordVersion: conflict.recordVersion, choice: 'source', actorAuthUserId: 'admin' })).rejects.toMatchObject({ status: 409 })
    expect(fetcher).toHaveBeenCalledTimes(1)
    expect(fixture.service.status().conflicts).toHaveLength(1)
  })

  it('rejects a manual resolution while a scheduled projection owns the baseline', async () => {
    let release!: () => void; let entered!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const sawRead = new Promise<void>((resolve) => { entered = resolve })
    const fetcher = vi.fn<typeof fetch>(async () => { entered(); await gate; return response({ name: '旧名', shortName: '' }) })
    const fixture = setup(fetcher)
    fixture.service.registerBaseline(fixture.baseline)
    const running = fixture.service.run()
    await sawRead
    expect(() => fixture.service.resolveConflict({ sourceSystem: 'formdesk', sourceTable: 'customers', sourceRecordId: 'source-1', fieldName: 'name', version: 1, baselineVersion: 1, recordVersion: fixture.record.version, choice: 'source', actorAuthUserId: 'admin' })).toThrow('投影正在执行')
    release()
    await running
  })

  it('waits for a manual resolution before starting the next scheduled projection', async () => {
    const remote = '来源新名'; let block = false; let release!: () => void; let entered!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const sawRead = new Promise<void>((resolve) => { entered = resolve })
    const fetcher = vi.fn<typeof fetch>(async () => { if (block) { entered(); await gate } return response({ name: remote, shortName: '' }) })
    const fixture = setup(fetcher)
    fixture.service.registerBaseline(fixture.baseline); edit(fixture, 'Folio新名')
    await fixture.service.run()
    const conflict = fixture.service.status().conflicts[0]!
    block = true
    const resolving = fixture.service.resolveConflict({ sourceSystem: conflict.sourceSystem, sourceTable: conflict.sourceTable, sourceRecordId: conflict.sourceRecordId, fieldName: conflict.fieldName, version: conflict.version, baselineVersion: conflict.baselineVersion, recordVersion: conflict.recordVersion, choice: 'source', actorAuthUserId: 'admin' })
    await sawRead
    const queued = fixture.service.run()
    expect(fetcher).toHaveBeenCalledTimes(2)
    release()
    await resolving
    await queued
    expect(fetcher).toHaveBeenCalledTimes(3)
  })

  it('recovers a lost PUT response when GET confirms the desired value', async () => {
    let remote = '旧名'; let writes = 0
    const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
      if (init?.method === 'PUT') { remote = '新名'; writes++; throw new TypeError('synthetic connection lost') }
      return response({ name: remote, shortName: '' })
    })
    const fixture = setup(fetcher)
    fixture.service.registerBaseline(fixture.baseline); edit(fixture, '新名')
    expect(await fixture.service.run()).toMatchObject({ status: 'succeeded', updated: 1 })
    expect(await fixture.service.run()).toMatchObject({ status: 'succeeded', updated: 0 })
    expect(writes).toBe(1)
    expect(storedBaseline(fixture.sqlitePath).name).toBe('新名')
  })

  it('clears a FormDesk optional short name to its stored empty string and stays converged on repeat sync', async () => {
    let remote = '旧简称'; const writes: Array<Record<string, unknown>> = []
    const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
      if (init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>
        writes.push(body)
        remote = String((body.fields as Record<string, unknown>).shortName)
      }
      return response({ name: '旧名', shortName: remote })
    })
    const fixture = setup(fetcher)
    fixture.service.registerBaseline({ ...fixture.baseline, fields: { name: '旧名', shortName: '旧简称' }, fieldBindings: { shortName: { recordId: fixture.record.id, fieldName: '简称' } } })
    expect(await fixture.service.run()).toMatchObject({ status: 'succeeded', updated: 1, conflicts: 0 })
    expect(writes).toEqual([{ app: 'formdesk', folioRecordId: fixture.record.id, fieldRecords: { shortName: fixture.record.id }, expected: { shortName: '旧简称' }, fields: { shortName: '' } }])
    expect(storedBaseline(fixture.sqlitePath).shortName).toBe('')
    expect(await fixture.service.run()).toMatchObject({ status: 'succeeded', updated: 0, conflicts: 0 })
    expect(writes).toHaveLength(1)
  })

  it.each(['service_companies', 'upstream_companies', 'warehouses'] as const)('clears optional FormDesk %s text without changing other fields', async (table) => {
    const fieldName = table === 'warehouses' ? 'receiverAddress' : 'shortName'
    let remote = '旧值'; const writes: Array<Record<string, unknown>> = []
    const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
      if (init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>
        writes.push(body)
        remote = String((body.fields as Record<string, unknown>)[fieldName])
      }
      return sourceResponse(table, { [fieldName]: remote })
    })
    const fixture = setupOptionalSource(fetcher, table)
    fixture.service.registerBaseline(fixture.baseline)
    expect(await fixture.service.run()).toMatchObject({ status: 'succeeded', updated: 1, conflicts: 0 })
    expect(writes).toEqual([{ app: 'formdesk', folioRecordId: fixture.record.id, fieldRecords: { [fieldName]: fixture.record.id }, expected: { [fieldName]: '旧值' }, fields: { [fieldName]: '' } }])
    expect(storedBaseline(fixture.sqlitePath)[fieldName]).toBe('')
    expect(await fixture.service.run()).toMatchObject({ status: 'succeeded', updated: 0, conflicts: 0 })
    expect(writes).toHaveLength(1)
  })

  it.each(['receiverName', 'receiverPhone'] as const)('clears optional warehouse %s with a CAS and empty-string source value', async (fieldName) => {
    let remote = '旧值'; const writes: Array<Record<string, unknown>> = []
    const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
      if (init?.method === 'PUT') { const body = JSON.parse(String(init.body)) as Record<string, unknown>; writes.push(body); remote = String((body.fields as Record<string, unknown>)[fieldName]) }
      return sourceResponse('warehouses', { [fieldName]: remote })
    })
    const fixture = setupOptionalSource(fetcher, 'warehouses', fieldName)
    fixture.service.registerBaseline(fixture.baseline)
    expect(await fixture.service.run()).toMatchObject({ status: 'succeeded', updated: 1, conflicts: 0 })
    expect(writes).toEqual([{ app: 'formdesk', folioRecordId: fixture.record.id, fieldRecords: { [fieldName]: fixture.record.id }, expected: { [fieldName]: '旧值' }, fields: { [fieldName]: '' } }])
    expect(storedBaseline(fixture.sqlitePath)[fieldName]).toBe('')
  })

  it('projects a changed warehouse contact name without touching the phone or address', async () => {
    let remote = '旧值'; const writes: Array<Record<string, unknown>> = []
    const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
      if (init?.method === 'PUT') { const body = JSON.parse(String(init.body)) as Record<string, unknown>; writes.push(body); remote = String((body.fields as Record<string, unknown>).receiverName) }
      return sourceResponse('warehouses', { receiverName: remote, receiverPhone: '保留电话', receiverAddress: '保留地址' })
    })
    const fixture = setupOptionalSource(fetcher, 'warehouses', 'receiverName')
    fixture.service.registerBaseline(fixture.baseline)
    const current = fixture.repository.getSyncRecord('locations', fixture.record.id)
    fixture.repository.updateRecord({ kind: 'locations', id: current.id, expectedVersion: current.version, actorAuthUserId: 'admin', fields: { ...current.fields, 联系人: '新联系人' } })
    expect(await fixture.service.run()).toMatchObject({ status: 'succeeded', updated: 1, conflicts: 0 })
    expect(writes).toEqual([{ app: 'formdesk', folioRecordId: fixture.record.id, fieldRecords: { receiverName: fixture.record.id }, expected: { receiverName: '旧值' }, fields: { receiverName: '新联系人' } }])
    expect(storedBaseline(fixture.sqlitePath).receiverName).toBe('新联系人')
  })

  it('adopts the Folio warehouse phone after an independently changed source value', async () => {
    let remote = '人工改号'; const writes: Array<Record<string, unknown>> = []
    const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
      if (init?.method === 'PUT') { const body = JSON.parse(String(init.body)) as Record<string, unknown>; writes.push(body); remote = String((body.fields as Record<string, unknown>).receiverPhone) }
      return sourceResponse('warehouses', { receiverPhone: remote })
    })
    const fixture = setupOptionalSource(fetcher, 'warehouses', 'receiverPhone')
    fixture.service.registerBaseline(fixture.baseline)
    expect(await fixture.service.run()).toMatchObject({ status: 'failed', conflicts: 1, updated: 0 })
    const conflict = fixture.service.status().conflicts[0]!
    expect(conflict).toMatchObject({ fieldName: 'receiverPhone', expected: '旧值', current: '人工改号', desired: null })
    await fixture.service.resolveConflict({ sourceSystem: conflict.sourceSystem, sourceTable: conflict.sourceTable, sourceRecordId: conflict.sourceRecordId, fieldName: conflict.fieldName, version: conflict.version, baselineVersion: conflict.baselineVersion, recordVersion: conflict.recordVersion, choice: 'folio', actorAuthUserId: 'admin' })
    expect(writes).toEqual([{ app: 'formdesk', folioRecordId: fixture.record.id, fieldRecords: { receiverPhone: fixture.record.id }, expected: { receiverPhone: '人工改号' }, fields: { receiverPhone: '' } }])
    expect(storedBaseline(fixture.sqlitePath).receiverPhone).toBe('')
  })

  it('does not overwrite an independently changed FormDesk optional field while clearing it', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => response({ name: '旧名', shortName: '人工改名' }))
    const fixture = setup(fetcher)
    fixture.service.registerBaseline({ ...fixture.baseline, fields: { name: '旧名', shortName: '旧简称' }, fieldBindings: { shortName: { recordId: fixture.record.id, fieldName: '简称' } } })
    expect(await fixture.service.run()).toMatchObject({ status: 'failed', updated: 0, conflicts: 1 })
    expect(fixture.service.status().conflicts[0]).toMatchObject({ fieldName: 'shortName', expected: '旧简称', current: '人工改名', desired: null, reason: '来源资料已变化' })
    expect(fetcher.mock.calls.every(([, init]) => init?.method !== 'PUT')).toBe(true)
    expect(storedBaseline(fixture.sqlitePath).shortName).toBe('旧简称')
  })

  it('resolves a FormDesk optional clear with Folio choice using the fresh source value as CAS', async () => {
    let remote = '人工改名'; const writes: Array<Record<string, unknown>> = []
    const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
      if (init?.method === 'PUT') {
        const body = JSON.parse(String(init.body)) as Record<string, unknown>
        writes.push(body)
        remote = String((body.fields as Record<string, unknown>).shortName)
      }
      return response({ name: '旧名', shortName: remote })
    })
    const fixture = setup(fetcher)
    fixture.service.registerBaseline({ ...fixture.baseline, fields: { name: '旧名', shortName: '旧简称' }, fieldBindings: { shortName: { recordId: fixture.record.id, fieldName: '简称' } } })
    await fixture.service.run()
    const conflict = fixture.service.status().conflicts[0]!
    await expect(fixture.service.resolveConflict({ sourceSystem: conflict.sourceSystem, sourceTable: conflict.sourceTable, sourceRecordId: conflict.sourceRecordId, fieldName: conflict.fieldName, version: conflict.version, baselineVersion: conflict.baselineVersion, recordVersion: conflict.recordVersion, choice: 'folio', actorAuthUserId: 'admin' })).resolves.toMatchObject({ choice: 'folio' })
    expect(writes).toEqual([{ app: 'formdesk', folioRecordId: fixture.record.id, fieldRecords: { shortName: fixture.record.id }, expected: { shortName: '人工改名' }, fields: { shortName: '' } }])
    expect(fixture.service.status().conflicts).toEqual([])
    expect(storedBaseline(fixture.sqlitePath).shortName).toBe('')
    expect(await fixture.service.run()).toMatchObject({ status: 'succeeded', updated: 0, conflicts: 0 })
    expect(writes).toHaveLength(1)
  })

  it('does not send null to a required FormDesk name', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => response({ name: '旧名', shortName: '' }))
    const fixture = setup(fetcher)
    const binding = { ...fixture.baseline, fieldBindings: { name: { recordId: fixture.record.id, fieldName: '简称' } } }
    fixture.service.registerBaseline(binding)
    expect(await fixture.service.run()).toMatchObject({ status: 'failed', conflicts: 1 })
    expect(fetcher.mock.calls.every(([, init]) => init?.method !== 'PUT')).toBe(true)
    expect(storedBaseline(fixture.sqlitePath).name).toBe('旧名')
  })

  it('keeps a failed authentication visible without changing the baseline', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => response({}, 401))
    const fixture = setup(fetcher)
    fixture.service.registerBaseline(fixture.baseline); edit(fixture, '新名')
    expect(await fixture.service.run()).toMatchObject({ status: 'failed', errors: 1 })
    expect(fixture.service.status().lastRun?.status).toBe('failed')
    expect(fixture.service.status().lastRun?.error).toBe('应用资料同步失败，请重试')
    expect(storedBaseline(fixture.sqlitePath).name).toBe('旧名')
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('does not send a stale Folio value when the record changes during source verification', async () => {
    let release!: () => void; let entered!: () => void
    const gate = new Promise<void>((resolve) => { release = resolve })
    const sawRead = new Promise<void>((resolve) => { entered = resolve })
    const fetcher = vi.fn<typeof fetch>(async () => { entered(); await gate; return response({ name: '旧名', shortName: '' }) })
    const fixture = setup(fetcher)
    fixture.service.registerBaseline(fixture.baseline); edit(fixture, '第一版')
    const running = fixture.service.run()
    await sawRead
    edit(fixture, '第二版')
    release()
    expect(await running).toMatchObject({ status: 'failed', errors: 1 })
    expect(fetcher.mock.calls.every(([, init]) => init?.method !== 'PUT')).toBe(true)
    expect(storedBaseline(fixture.sqlitePath).name).toBe('旧名')
  })

  it('runs a fresh projection after an in-flight read when local fields change', async () => {
    let release!: () => void; let entered!: () => void; let first = true; let remote = '旧名'
    const gate = new Promise<void>((resolve) => { release = resolve })
    const sawRead = new Promise<void>((resolve) => { entered = resolve })
    const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
      if (first) { first = false; entered(); await gate }
      if (init?.method === 'PUT') remote = JSON.parse(String(init.body)).fields.name
      return response({ name: remote, shortName: '' })
    })
    const fixture = setup(fetcher); fixture.service.registerBaseline(fixture.baseline)
    edit(fixture, '第一版')
    const running = fixture.service.run(); await sawRead
    edit(fixture, '第二版')
    const queued = fixture.service.runAfterChanges(); release()
    expect(await running).toMatchObject({ status: 'failed', errors: 1 })
    expect(await queued).toMatchObject({ status: 'succeeded', updated: 1 })
    expect(remote).toBe('第二版')
    expect(storedBaseline(fixture.sqlitePath).name).toBe('第二版')
  })

  it('keeps a migrated generated specification out of its source until a local packaging edit', async () => {
    let remote = '旧规格'; const writes: Array<Record<string, unknown>> = []
    const fetcher = vi.fn<typeof fetch>(async (_url, init) => {
      if (init?.method === 'PUT') { const body = JSON.parse(String(init.body)) as Record<string, unknown>; writes.push(body); remote = String((body.fields as Record<string, unknown>).specification) }
      return sourceResponse('products', { officialName: 'QA 产品', specification: remote })
    })
    const fixture = setupSkuProjection(fetcher)
    fixture.service.registerBaseline(fixture.baseline)
    // A Feishu revision may change other Folio metadata, but must not release
    // the old raw source specification through the migration guard.
    const synced = fixture.repository.upsertSyncRecord({ kind: 'skus', id: fixture.record.id, expectedVersion: fixture.record.version, externalId: 'rec_sku_1', actorAuthUserId: 'system:feishu', fields: { ...fixture.fields, 资料状态: null } })
    expect(synced.version).toBeGreaterThan(fixture.record.version)
    expect(await fixture.service.run()).toMatchObject({ status: 'succeeded', updated: 0 })
    expect(writes).toEqual([])
    expect(storedBaseline(fixture.sqlitePath).specification).toBe('旧规格')

    const updated = fixture.repository.updateRecord({ kind: 'skus', id: synced.id, expectedVersion: synced.version, actorAuthUserId: 'admin', fields: { ...synced.fields, 每包装净含量: 600 } })
    expect(await fixture.service.run()).toMatchObject({ status: 'succeeded', updated: 1 })
    expect(writes).toEqual([{ app: 'formdesk', folioRecordId: updated.id, fieldRecords: { specification: updated.id }, expected: { specification: '旧规格' }, fields: { specification: '600 mL/瓶' } }])
    expect(storedBaseline(fixture.sqlitePath).specification).toBe('600 mL/瓶')
  })

  it('rejects selecting the legacy source text for a derived specification without changing the baseline', async () => {
    const fetcher = vi.fn<typeof fetch>(async () => sourceResponse('products', { officialName: 'QA 产品', specification: '来源规格' }))
    const fixture = setupSkuProjection(fetcher)
    fixture.service.registerBaseline(fixture.baseline)
    const updated = fixture.repository.updateRecord({ kind: 'skus', id: fixture.record.id, expectedVersion: fixture.record.version, actorAuthUserId: 'admin', fields: { ...fixture.fields, 每包装净含量: 600 } })
    expect(await fixture.service.run()).toMatchObject({ status: 'failed', conflicts: 1 })
    const conflict = fixture.service.status().conflicts[0]!
    await expect(fixture.service.resolveConflict({ sourceSystem: conflict.sourceSystem, sourceTable: conflict.sourceTable, sourceRecordId: conflict.sourceRecordId, fieldName: conflict.fieldName, version: conflict.version, baselineVersion: conflict.baselineVersion, recordVersion: conflict.recordVersion, choice: 'source', actorAuthUserId: 'admin' })).rejects.toMatchObject({ status: 409 })
    expect(fixture.repository.getSyncRecord('skus', updated.id).fields['规格名称']).toBe('600 mL/瓶')
    expect(storedBaseline(fixture.sqlitePath).specification).toBe('旧规格')
    expect(fetcher.mock.calls.every(([, init]) => init?.method !== 'PUT')).toBe(true)
  })

  it('requires an absolute configuration path and non-placeholder token in production', () => {
    const directory = mkdtempSync(join(tmpdir(), 'folio-projection-config-'))
    const path = join(directory, 'projection.json')
    try {
      writeFileSync(path, JSON.stringify({ formdesk: { baseUrl: 'https://formdesk.example.test', token: 'test-token-is-not-allowed-in-production' } }))
      expect(() => loadProjectionConfig({ NODE_ENV: 'production', FOLIO_PROJECTION_CONFIG_PATH: path })).toThrow('Folio 投影配置无效')
      expect(() => loadProjectionConfig({ NODE_ENV: 'production', FOLIO_PROJECTION_CONFIG_PATH: 'projection.json' })).toThrow('绝对路径')
      writeFileSync(path, JSON.stringify({ formdesk: { baseUrl: 'https://formdesk.example.test', token: 'production-only-projection-token-0123456789' } }))
      expect(loadProjectionConfig({ NODE_ENV: 'production', FOLIO_PROJECTION_CONFIG_PATH: path })).toEqual({ formdesk: { baseUrl: 'https://formdesk.example.test', token: 'production-only-projection-token-0123456789' } })
    } finally { rmSync(directory, { recursive: true, force: true }) }
  })
})
