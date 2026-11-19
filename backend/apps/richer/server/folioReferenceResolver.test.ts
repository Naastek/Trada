import { afterEach, describe, expect, it, vi } from 'vitest'
import { HttpError } from './httpError.js'
import { FolioReferenceResolver, mergeFolioReferenceSnapshots } from './folioReferenceResolver.js'

const revision = (kind: string, recordId: string) => ({ recordId, kind, version: 1, evidenceAt: '2026-09-20T00:00:00.000Z', source: 'folio', metadataCompleteness: 'current' as const, code: null, availability: 'available' as const, fields: { name: `${kind} 名称` } })
const row = (sourceTable: 'customer_groups' | 'own_entities' | 'parties' | 'products', sourceRecordId: string) => ({ sourceTable, sourceRecordId, managed: true, selectable: true, fields: { name: `${sourceTable} 名称` }, revisions: sourceTable === 'products' ? [revision('products', `${sourceRecordId}-product`), revision('skus', `${sourceRecordId}-sku`)] : [revision(sourceTable === 'customer_groups' ? 'groups' : 'entities', sourceRecordId)] })
const response = (snapshots: unknown[]) => new Response(JSON.stringify({ snapshots }), { status: 200, headers: { 'content-type': 'application/json' } })

afterEach(() => vi.unstubAllGlobals())
describe('FolioReferenceResolver', () => {
  it('rejects duplicate, extra and malformed revision responses', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response([row('products', 'p1'), row('products', 'p1')])))
    const resolver = new FolioReferenceResolver({ baseUrl: 'http://127.0.0.1:19077', token: 'test' })
    await expect(resolver.resolve([{ sourceTable: 'products', sourceRecordId: 'p1' }], 'initial')).rejects.toMatchObject({ status: 503 } satisfies Partial<HttpError>)
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response([{ ...row('products', 'p1'), revisions: [revision('products', 'p1'), revision('products', 'p1')] }])))
    await expect(resolver.resolve([{ sourceTable: 'products', sourceRecordId: 'p1' }], 'initial')).rejects.toMatchObject({ status: 503 } satisfies Partial<HttpError>)
  })
  it('pins one unified product revision while keeping original two-record evidence', async () => {
    const resolver = new FolioReferenceResolver({ baseUrl: 'http://127.0.0.1:19077', token: 'test' })
    const old = row('products', 'old-local')
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response([old])))
    const frozen = await resolver.resolve([{ sourceTable: 'products', sourceRecordId: 'old-local' }], 'initial')
    const product = { ...revision('products', 'p1'), version: 4, fields: { 产品全名: '黄维艺 16KG/箱', 规格名称: '16KG/箱' } }
    const current = { ...row('products', 'new-local'), revisions: [product] }
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response([current])))
    const merged = await mergeFolioReferenceSnapshots(resolver, frozen, [
      { sourceTable: 'products', sourceRecordId: 'old-local' },
      { sourceTable: 'products', sourceRecordId: 'new-local' },
    ], 'reselect')
    expect(merged[0]).toEqual(frozen[0])
    expect(merged[1]).toMatchObject({ sourceRecordId: 'new-local', revisions: [product] })
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(response([{ ...current, revisions: [revision('products', 'p1')] }])))
    await expect(resolver.resolve([{ sourceTable: 'products', sourceRecordId: 'new-local' }], 'initial')).rejects.toMatchObject({ status: 503 })
  })
  it('times out a stalled Folio request', async () => {
    vi.stubGlobal('fetch', vi.fn((_url: string, init: RequestInit) => new Promise((_resolve, reject) => init.signal?.addEventListener('abort', () => reject(new DOMException('aborted', 'AbortError'))))))
    const resolver = new FolioReferenceResolver({ baseUrl: 'http://127.0.0.1:19077', token: 'test', timeoutMs: 1 })
    await expect(resolver.resolve([{ sourceTable: 'parties', sourceRecordId: 'party-1' }], 'initial')).rejects.toMatchObject({ status: 503 } satisfies Partial<HttpError>)
  })
  it('preserves unchanged evidence and resolves only newly selected source', async () => {
    const fetch = vi.fn().mockResolvedValue(response([row('products', 'p2')]))
    vi.stubGlobal('fetch', fetch)
    const resolver = new FolioReferenceResolver({ baseUrl: 'http://127.0.0.1:19077', token: 'test' })
    const frozen = [{ sourceTable: 'customer_groups' as const, sourceRecordId: 'g1', selectedAt: '2026-09-01T00:00:00.000Z', selectionMode: 'initial' as const, fields: { name: '集团 v1' }, revisions: [revision('groups', 'g1')] }]
    const merged = await mergeFolioReferenceSnapshots(resolver, frozen, [{ sourceTable: 'customer_groups', sourceRecordId: 'g1' }, { sourceTable: 'products', sourceRecordId: 'p2' }], 'reselect')
    expect(merged[0]).toEqual(frozen[0]); expect(fetch).toHaveBeenCalledTimes(1)
  })
})
