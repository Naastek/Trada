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
  integrity: string
}

export type VersionBumpLevel = 'major' | 'minor' | 'patch'
export const RELEASE_METADATA_FILENAME: '.trada-release.json'
export const RELEASE_METADATA_SCHEMA_VERSION: 1
export function classifyReleasePaths(paths: string[], context: { apps: unknown[]; policy: Record<string, unknown> }): string[]
export function classifyCommitBump(messages: string[]): VersionBumpLevel
export function bumpVersion(version: string, level?: VersionBumpLevel): string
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
