import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import request from 'supertest'
import type { PoolClient } from 'pg'
import { expect, it } from 'vitest'

import { createApp } from './createApp.js'
import { MemoryRicherBusinessRepository } from './businessRepository.js'
import { MemoryProfileRepository } from './profileRepository.js'
import { MemoryDocumentStorage } from './documentStorage.js'
import type { RicherActor } from './domain.js'

const actor: RicherActor = { authUserId: 'qa-admin', username: 'qa-admin', displayName: 'QA管理员', role: 'admin', isPlatformAdmin: false }

it('protects bound party names while preserving local roles and contacts through the real HTTP app', async () => {
  const directory = mkdtempSync(join(tmpdir(), 'richer-folio-http-'))
  try {
    const repository = new MemoryRicherBusinessRepository()
    const party = await repository.createParty({ name: 'QA合成供应商', roles: ['supplier'], contactName: '原联系人' }, actor)
    const path = join(directory, 'managed.json')
    writeFileSync(path, JSON.stringify({ parties: { [party.id]: { name: 'folio-party-QA' } } }))
    const audit: unknown[][] = []
    const client = { query: async (sql: string, args?: unknown[]) => {
      if (sql.startsWith('select * from parties')) {
        const current = (await repository.listParties(actor)).find((row) => row.id === party.id)
        return { rows: current ? [{ id: current.id, name: current.name, tax_id: current.taxId }] : [] }
      }
      if (sql.startsWith('insert into audit_events')) audit.push(args ?? [])
      return { rows: [] }
    }, release: () => undefined } as unknown as PoolClient
    const app = createApp({
      folioServiceToken: 'synthetic-folio-service-token', folioManagedSourcesPath: path,
      folioProjectionPool: { connect: async () => client }, createBusinessRepositoryForTransaction: () => repository,
      profileRepository: new MemoryProfileRepository(), businessRepository: repository, documentStorage: new MemoryDocumentStorage(),
      auth: { authOverride: actor },
    })
    const server = app.listen(0, '127.0.0.1')
    try {
    const url = `/internal/folio/projections/parties/${party.id}`
    const payload = { app: 'richer', folioRecordId: 'folio-party-QA', expected: { name: 'QA合成供应商' }, fields: { name: 'QA供应商新名' }, fieldRecords: { name: 'folio-party-QA' } }
    await request(server).get(url).expect(401)
    await request(server).get(url).set('x-folio-service-token', 'synthetic-folio-service-token').expect(200)
    await request(server).put(url).set('x-folio-service-token', 'synthetic-folio-service-token').send({ ...payload, fieldRecords: { name: 'wrong' } }).expect(409)
    await request(server).put(url).set('x-folio-service-token', 'synthetic-folio-service-token').send({ ...payload, expected: { name: 'stale' } }).expect(409)
    await request(server).put(url).set('x-folio-service-token', 'synthetic-folio-service-token').send(payload).expect(200)
    await request(server).patch(`/api/parties/${party.id}`).send({ name: '绕过 Folio', roles: ['supplier'], contactName: '新联系人', status: 'active' }).expect(409)
    await request(server).patch(`/api/parties/${party.id}/business-settings`).send({ roles: ['supplier'], contactName: '新联系人', status: 'active' }).expect(200)
    expect((await repository.listParties(actor)).find((row) => row.id === party.id)).toMatchObject({ name: 'QA供应商新名', roles: ['supplier'], contactName: '新联系人' })
    expect(audit).toHaveLength(1)
    expect(audit[0]?.[4]).toBe(party.id)
    expect(JSON.parse(String(audit[0]?.[5]))).toMatchObject({ service: 'folio', fieldRecords: { name: 'folio-party-QA' } })
    } finally { await new Promise<void>((resolve) => server.close(() => resolve())) }
  } finally { rmSync(directory, { recursive: true, force: true }) }
})
