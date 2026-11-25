import type { FolioReferenceSnapshot } from './domain.js'

export type FolioSourceTable = FolioReferenceSnapshot['sourceTable']
export type FolioSourceRequest = { sourceTable: FolioSourceTable; sourceRecordId: string }

const sourceKey = (source: FolioSourceRequest) => `${source.sourceTable}:${source.sourceRecordId}`

/**
 * Keeps existing historical snapshots for unchanged sources.
 * Legacy HTTP `/internal/consumers/richer/source-snapshots` resolution was retired
 * when Richer and Folio consolidated onto Core PostgreSQL.
 */
export async function mergeFolioReferenceSnapshots(
  resolver: FolioReferenceResolver | undefined,
  current: FolioReferenceSnapshot[] | undefined,
  sources: FolioSourceRequest[],
  mode: FolioReferenceSnapshot['selectionMode'],
  preservedLegacySources: FolioSourceRequest[] = [],
): Promise<FolioReferenceSnapshot[]> {
  const unique = [
    ...new Map(
      sources
        .filter((source) => source.sourceRecordId.trim())
        .map((source) => {
          const trimmed = { ...source, sourceRecordId: source.sourceRecordId.trim() }
          return [sourceKey(trimmed), trimmed] as const
        }),
    ).values(),
  ]
  const existing = new Map((current ?? []).map((snapshot) => [sourceKey(snapshot), snapshot]))
  const legacy = new Set(preservedLegacySources.map(sourceKey))
  const needed = unique.filter((source) => !existing.has(sourceKey(source)) && !legacy.has(sourceKey(source)))
  const fetched = needed.length && resolver ? await resolver.resolve(needed, mode) : []
  const fresh = new Map(fetched.map((snapshot) => [sourceKey(snapshot), snapshot]))
  return unique
    .map((source) => existing.get(sourceKey(source)) ?? fresh.get(sourceKey(source)))
    .filter((snapshot): snapshot is FolioReferenceSnapshot => Boolean(snapshot))
}

/**
 * Compatibility stub retained for historical snapshot merging after Core PG consolidation.
 * Does not call the retired `/internal/consumers/richer/source-snapshots` HTTP endpoint.
 */
export class FolioReferenceResolver {
  async resolve(
    sources: FolioSourceRequest[],
    selectionMode: FolioReferenceSnapshot['selectionMode'],
  ): Promise<FolioReferenceSnapshot[]> {
    void sources
    void selectionMode
    return []
  }
}
