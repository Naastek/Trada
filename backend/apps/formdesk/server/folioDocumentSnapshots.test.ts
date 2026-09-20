import { describe, expect, it } from 'vitest'

import { createFolioDocumentSnapshotClient } from './folioDocumentSnapshots.js'

function snapshot(sourceTable: string, sourceRecordId: string) {
  return {
    sourceTable,
    sourceRecordId,
    managed: true,
    selectable: true,
    fields: {},
    revisions: [],
    fieldRefs: {},
    selectionIssues: [],
    resolvedAt: '2026-09-20T00:00:00.000Z',
  }
}

describe('Folio document snapshot client', () => {
  it('rejects a same-length source response with a different stable identity', async () => {
    const client = createFolioDocumentSnapshotClient({
      baseUrl: 'http://127.0.0.1:9999',
      token: 'test-token',
      fetcher: async () => new Response(JSON.stringify({
        snapshots: [snapshot('products', 'another-local-product')],
      }), { status: 200, headers: { 'content-type': 'application/json' } }),
    })

    await expect(client.sourceSnapshots([{ sourceTable: 'products', sourceRecordId: 'local-product' }]))
      .rejects.toThrow('Folio 资料身份核对失败')
  })

  it('rejects duplicate identities in a multi-source response', async () => {
    const client = createFolioDocumentSnapshotClient({
      baseUrl: 'http://127.0.0.1:9999',
      token: 'test-token',
      fetcher: async () => new Response(JSON.stringify({
        snapshots: [snapshot('products', 'local-product'), snapshot('products', 'local-product')],
      }), { status: 200, headers: { 'content-type': 'application/json' } }),
    })

    await expect(client.sourceSnapshots([
      { sourceTable: 'products', sourceRecordId: 'local-product' },
      { sourceTable: 'customers', sourceRecordId: 'local-customer' },
    ])).rejects.toThrow('Folio 资料身份核对失败')
  })
})
