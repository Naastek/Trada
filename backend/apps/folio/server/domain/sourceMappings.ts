/**
 * App-owned source identity mappings.
 *
 * This module deliberately knows neither names nor callers.  A mapping is
 * created only from an explicit, decision-backed source ID assertion.
 */

export const targetKinds = ['customer_group', 'legal_entity', 'product', 'sku', 'location'] as const

export type TargetKind = (typeof targetKinds)[number]
export type ApplicationSystem = 'formdesk' | 'stoka' | 'richer'

export type SourceReference =
  | {
    scope: 'application'
    system: ApplicationSystem
    collection: string
    recordId: string
  }
  | {
    scope: 'feishu'
    connectionId: string
    baseId: string
    tableId: string
    recordId: string
  }

export interface SourceTarget {
  kind: TargetKind
  id: string
}

export interface ConfirmedSourceMappingInput {
  /** Every new mapping must be traceable to a durable business decision. */
  decisionId: string
  /** Cross-kind mappings require an explicit type-correction confirmation. */
  confirmation: 'confirmed' | 'confirmed_type_correction'
  source: SourceReference
  /** The source system's original classification, retained as evidence. */
  originalKind: TargetKind
  target: SourceTarget
}

export type ConfirmedSourceMapping = Readonly<Omit<ConfirmedSourceMappingInput, 'source' | 'target'>> & {
  readonly source: Readonly<SourceReference>
  readonly target: Readonly<SourceTarget>
}

export type SourceMappingResolution =
  | {
    status: 'resolved'
    sourceKey: string
    mapping: ConfirmedSourceMapping
  }
  | {
    status: 'unmapped'
    sourceKey: string
  }
  | {
    status: 'unavailable_for_expected_target_kind'
    sourceKey: string
    expectedTargetKind: TargetKind
    actualTargetKind: TargetKind
    mapping: ConfirmedSourceMapping
  }

export class SourceMappingValidationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SourceMappingValidationError'
  }
}

export class SourceMappingConflictError extends Error {
  constructor(readonly sourceKey: string) {
    super(`Source ${sourceKey} already has a different confirmed mapping`)
    this.name = 'SourceMappingConflictError'
  }
}

const MAX_SOURCE_COMPONENT_LENGTH = 512
const MAX_DECISION_ID_LENGTH = 256

function assertText(value: unknown, field: string, maximumLength = MAX_SOURCE_COMPONENT_LENGTH): string {
  if (typeof value !== 'string' || value.trim().length === 0) {
    throw new SourceMappingValidationError(`${field} must be a non-blank string`)
  }
  if (value.length > maximumLength) {
    throw new SourceMappingValidationError(`${field} must be at most ${maximumLength} characters`)
  }
  return value
}

function assertTargetKind(value: unknown, field: string): asserts value is TargetKind {
  if (!targetKinds.includes(value as TargetKind)) {
    throw new SourceMappingValidationError(`${field} must be a supported target kind`)
  }
}

function assertSourceReference(source: unknown): asserts source is SourceReference {
  if (source === null || typeof source !== 'object') {
    throw new SourceMappingValidationError('source must be an application or Feishu record reference')
  }

  const candidate = source as Record<string, unknown>
  if (candidate.scope === 'application') {
    if (candidate.system !== 'formdesk' && candidate.system !== 'stoka' && candidate.system !== 'richer') {
      throw new SourceMappingValidationError('source.system must be formdesk, stoka, or richer')
    }
    assertText(candidate.collection, 'source.collection')
    assertText(candidate.recordId, 'source.recordId')
    return
  }

  if (candidate.scope === 'feishu') {
    assertText(candidate.connectionId, 'source.connectionId')
    assertText(candidate.baseId, 'source.baseId')
    assertText(candidate.tableId, 'source.tableId')
    assertText(candidate.recordId, 'source.recordId')
    return
  }

  throw new SourceMappingValidationError('source.scope must be application or feishu')
}

function sourcePart(value: string): string {
  return `${value.length}:${value}`
}

/**
 * A length-prefixed key keeps embedded separators in external IDs unambiguous.
 */
export function sourceReferenceKey(source: SourceReference): string {
  assertSourceReference(source)
  if (source.scope === 'application') {
    return `v1/application/${sourcePart(source.system)}/${sourcePart(source.collection)}/${sourcePart(source.recordId)}`
  }
  return `v1/feishu/${sourcePart(source.connectionId)}/${sourcePart(source.baseId)}/${sourcePart(source.tableId)}/${sourcePart(source.recordId)}`
}

function validateMapping(input: ConfirmedSourceMappingInput): void {
  if (input === null || typeof input !== 'object') {
    throw new SourceMappingValidationError('mapping input must be an object')
  }
  assertText(input.decisionId, 'decisionId', MAX_DECISION_ID_LENGTH)
  if (input.confirmation !== 'confirmed' && input.confirmation !== 'confirmed_type_correction') {
    throw new SourceMappingValidationError('confirmation must be confirmed or confirmed_type_correction')
  }
  assertSourceReference(input.source)
  assertTargetKind(input.originalKind, 'originalKind')
  if (input.target === null || typeof input.target !== 'object') {
    throw new SourceMappingValidationError('target must be an object')
  }
  assertTargetKind(input.target.kind, 'target.kind')
  assertText(input.target.id, 'target.id')
  if (input.originalKind !== input.target.kind && input.confirmation !== 'confirmed_type_correction') {
    throw new SourceMappingValidationError('a target kind correction requires confirmed_type_correction')
  }
}

function copyMapping(mapping: ConfirmedSourceMappingInput): ConfirmedSourceMapping {
  const source = mapping.source.scope === 'application'
    ? { scope: 'application' as const, system: mapping.source.system, collection: mapping.source.collection, recordId: mapping.source.recordId }
    : { scope: 'feishu' as const, connectionId: mapping.source.connectionId, baseId: mapping.source.baseId, tableId: mapping.source.tableId, recordId: mapping.source.recordId }
  return Object.freeze({
    decisionId: mapping.decisionId,
    confirmation: mapping.confirmation,
    source: Object.freeze(source),
    originalKind: mapping.originalKind,
    target: Object.freeze({ kind: mapping.target.kind, id: mapping.target.id }),
  })
}

function hasSameMapping(left: ConfirmedSourceMapping, right: ConfirmedSourceMappingInput): boolean {
  return left.originalKind === right.originalKind
    && left.target.kind === right.target.kind
    && left.target.id === right.target.id
}

/** Reject malformed or ambiguous snapshots instead of trusting array order. */
function findConfirmedMapping(
  mappings: readonly ConfirmedSourceMapping[],
  sourceKey: string,
): ConfirmedSourceMapping | undefined {
  const sources = new Set<string>()
  let found: ConfirmedSourceMapping | undefined
  for (const mapping of mappings) {
    validateMapping(mapping)
    const key = sourceReferenceKey(mapping.source)
    if (sources.has(key)) throw new SourceMappingConflictError(key)
    sources.add(key)
    if (key === sourceKey) found = mapping
  }
  return found
}

/**
 * Returns a new mapping list. Existing source assertions are never overwritten.
 */
export function registerConfirmedSourceMapping(
  mappings: readonly ConfirmedSourceMapping[],
  input: ConfirmedSourceMappingInput,
): { mappings: readonly ConfirmedSourceMapping[]; mapping: ConfirmedSourceMapping; created: boolean } {
  validateMapping(input)
  const key = sourceReferenceKey(input.source)
  const existing = findConfirmedMapping(mappings, key)
  if (existing !== undefined) {
    if (hasSameMapping(existing, input)) {
      return { mappings, mapping: existing, created: false }
    }
    throw new SourceMappingConflictError(key)
  }

  const mapping = copyMapping(input)
  return { mappings: [...mappings, mapping], mapping, created: true }
}

/**
 * Resolve by source ID only. There is intentionally no name-based fallback.
 */
export function resolveConfirmedSourceMapping(
  mappings: readonly ConfirmedSourceMapping[],
  source: SourceReference,
  expectedTargetKind: TargetKind,
): SourceMappingResolution {
  assertTargetKind(expectedTargetKind, 'expectedTargetKind')
  const sourceKey = sourceReferenceKey(source)
  const mapping = findConfirmedMapping(mappings, sourceKey)
  if (mapping === undefined) {
    return { status: 'unmapped', sourceKey }
  }
  if (mapping.target.kind !== expectedTargetKind) {
    return {
      status: 'unavailable_for_expected_target_kind',
      sourceKey,
      expectedTargetKind,
      actualTargetKind: mapping.target.kind,
      mapping,
    }
  }
  return { status: 'resolved', sourceKey, mapping }
}
