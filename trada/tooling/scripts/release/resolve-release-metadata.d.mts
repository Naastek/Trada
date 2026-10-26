export type ReleaseBump = 'patch' | 'minor' | 'major'
export type ReleaseHistoryKind = 'numbered' | 'unnumbered' | 'development'

export interface ReleaseHistoryEntry {
  kind: ReleaseHistoryKind
  commit: string | null
  shortCommit: string | null
  committedAt: string | null
  subject: string
  /** Original Git title retained for traceability; absent in older archives. */
  originalSubject?: string | null
  apps: string[]
  bump: ReleaseBump | null
  tradaVersion: string | null
  appVersions: Record<string, string>
  appSubjects?: Partial<Record<string, string | null>>
}

export interface ReleaseMetadata {
  schemaVersion: 1
  generatedAt: string
  source: {
    kind: 'git' | 'development'
    commit: string
    shortCommit: string
    committedAt: string
    dirty: boolean
    workingTreeHash: string | null
  }
  trada: { version: string }
  apps: Record<string, { version: string; lastChangedCommit: string; lastChangedAt: string }>
  history: ReleaseHistoryEntry[]
  integrity: string
}

export const RELEASE_METADATA_FILENAME: '.trada-release.json'
export const RELEASE_METADATA_SCHEMA_VERSION: 1
export function classifyReleasePaths(paths: string[], context: { apps: unknown[]; policy: Record<string, unknown> }): string[]
export function inferReleaseBump(message: string): ReleaseBump
export function validateAppReleaseNotes(message: string, paths: string[], context: { apps: unknown[]; policy: Record<string, unknown> }): Record<string, string>
export function resolveReleaseMetadata(options?: {
  repoRoot?: string
  revision?: string
  includeWorkingTree?: boolean
  expectedRevision?: string
  metadataPath?: string
}): ReleaseMetadata
export function loadArchivedReleaseMetadata(options?: {
  repoRoot?: string
  expectedRevision?: string
  metadataPath?: string
}): ReleaseMetadata
export function validateReleaseMetadata(metadata: unknown, options?: { repoRoot?: string; expectedRevision?: string }): ReleaseMetadata
export function serializeReleaseMetadata(metadata: ReleaseMetadata): string
