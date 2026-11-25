import { describe, expect, it } from 'vitest'
import { FolioReferenceResolver, mergeFolioReferenceSnapshots } from './folioReferenceResolver.js'

const revision = (kind: string, recordId: string) => ({
  recordId,
  kind,
  version: 1,
  evidenceAt: '2026-09-20T00:00:00.000Z',
  source: 'folio',
  metadataCompleteness: 'current' as const,
  code: null,
  availability: 'available' as const,
  fields: { name: `${kind} 名称` },
})

describe('mergeFolioReferenceSnapshots', () => {
  it('preserves existing historical snapshots without calling retired HTTP endpoints', async () => {
    const resolver = new FolioReferenceResolver()
    const frozen = [
      {
        sourceTable: 'customer_groups' as const,
        sourceRecordId: 'g1',
        selectedAt: '2026-09-01T00:00:00.000Z',
        selectionMode: 'initial' as const,
        fields: { name: '集团 v1' },
        revisions: [revision('groups', 'g1')],
      },
    ]
    const merged = await mergeFolioReferenceSnapshots(
      resolver,
      frozen,
      [
        { sourceTable: 'customer_groups', sourceRecordId: 'g1' },
        { sourceTable: 'products', sourceRecordId: 'p2' },
      ],
      'reselect',
    )
    expect(merged).toEqual(frozen)
  })
})
