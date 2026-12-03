import type { CatalogFields, RecordKind } from './catalog.js'

export type SyncStatus = 'pending' | 'synced' | 'conflict' | 'error' | 'missing' | 'uncertain'
export type Availability = 'available' | 'archived' | 'deleted'
export type ReadModelState = { status: 'available' | 'archived' | 'missing' }

export interface FolioRecord {
  id: string
  kind: RecordKind
  code: string | null
  fields: CatalogFields
  version: number
  createdAt: string
  updatedAt: string
  syncStatus: SyncStatus
  availability: Availability
  deletedAt?: string | null
  purgeAt?: string | null
  deletedByDisplayName?: string | null
  preDeleteStatus?: 'active' | 'archived' | null
  createdByAuthUserId?: string | null
  createdByDisplayName?: string | null
  readonlyFields: string[]
  legacySkuRecordIds?: string[]
  readModelState?: ReadModelState
}

export interface ContactRolePhone {
  role: string
  phone: string
}

export interface FolioContact {
  id: string
  entityId: string
  name: string
  phone: string
  rolePhones?: ContactRolePhone[]
  status: '正常' | '归档'
  version: number
  createdAt: string
  updatedAt: string
}

export interface ContactRevision {
  contact: FolioContact
  actorAuthUserId: string
  actorDisplayName: string | null
  recordedAt: string
}

export interface ContactInput {
  entityId: string
  name: string
  phone?: string
  rolePhones?: unknown
  status: '正常' | '归档'
  actorAuthUserId: string
  actorDisplayName: string | null
  confirmDeactivate?: boolean
}

export interface RecordRevision {
  recordId: string
  version: number
  fields: CatalogFields
  externalId: string | null
  code?: string | null
  availability?: Availability
  source: string
  actorAuthUserId: string
  createdAt: string
}

export type RecordChangeAction = 'created' | 'updated' | 'synced_from_feishu' | 'deleted' | 'restored' | 'conflict_resolved'
export type RecordChangeOrigin = 'folio' | 'feishu' | 'application' | 'system'
export type RecordChangeEvidence = 'event' | 'snapshot' | 'resolution' | 'local'

export interface RecordChange {
  id: string
  recordId: string
  kind: RecordKind
  record: { id: string; kind: RecordKind; code: string | null; label: string }
  version?: number
  action: RecordChangeAction
  origin: { system: RecordChangeOrigin; app?: string }
  actor: {
    authUserId?: string
    externalUserId?: { openId?: string; userId?: string; unionId?: string }
    displayName: string | null
    displayNameSource?: 'directory'
  }
  occurredAt: string | null
  detectedAt: string
  fieldChanges: Array<{ field: string; label: string; before: unknown; after: unknown; beforeKnown: boolean; afterKnown: boolean }>
  evidence: { kind: RecordChangeEvidence; eventId?: string; actionIndex?: number; exactFieldEvidence: boolean; note?: string }
}

export interface RecordChangePage {
  changes: RecordChange[]
  nextCursor?: string
}

export interface RecordChangeQuery {
  kind?: RecordKind
  recordId?: string
  actor?: string
  actorAuthUserIds?: string[]
  source?: RecordChangeOrigin
  from?: string
  to?: string
  q?: string
  cursor?: string
  limit?: number
}

export interface CreateRecordInput {
  kind: RecordKind
  fields: CatalogFields
  actorAuthUserId: string
  actorDisplayName?: string | null
  code?: string | null
}

export interface UpdateRecordInput {
  kind: RecordKind
  id: string
  fields: CatalogFields
  expectedVersion: number
  actorAuthUserId: string
  actorDisplayName?: string | null
  confirmDeactivate?: boolean
  history?: {
    action: RecordChangeAction
    origin: RecordChangeOrigin
    app?: string
    evidence: RecordChangeEvidence
    note?: string
  }
}
