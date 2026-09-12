/** Pure three-way reconciliation of one mapped Folio record's shared fields. */

export type JsonValue = null | string | number | boolean | JsonValue[] | { [key: string]: JsonValue }
export type JsonObject = Record<string, JsonValue>

export type FieldState = { present: false } | { present: true; value: JsonValue }
export type FieldOutcome = 'unchanged' | 'center' | 'external' | 'converged' | 'conflict'

export interface FieldDecision {
  field: string
  outcome: FieldOutcome
  base: FieldState
  center: FieldState
  external: FieldState
}

export type ReconciliationResult =
  | { status: 'ready'; candidate: Readonly<JsonObject>; decisions: readonly FieldDecision[] }
  | { status: 'conflict' | 'source_missing'; candidate: null; decisions: readonly FieldDecision[] }

export interface ReconciliationInput {
  /** The last value accepted by both sides; omission means no prior value. */
  base: Readonly<Record<string, unknown>>
  /** Only supplied fields are proposed changes; omission never clears a field. */
  center: Readonly<Record<string, unknown>>
  /** null means the mapped source record disappeared, not an empty record. */
  external: Readonly<Record<string, unknown>> | null
  /** An explicit per-entity field allowlist, excluding application-owned fields. */
  allowedFields: readonly string[]
  /** Required whole-object business validation after conflict-free reconciliation. */
  validateCandidate: (candidate: Readonly<JsonObject>) => boolean
}

export class FieldReconciliationError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'FieldReconciliationError'
  }
}

const MAX_JSON_DEPTH = 32
const MAX_JSON_COLLECTION_ITEMS = 10_000
const forbiddenKeys = new Set(['__proto__', 'constructor', 'prototype'])

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false
  const prototype: unknown = Object.getPrototypeOf(value)
  return prototype === Object.prototype || prototype === null
}

function dataProperty(value: object, key: string | symbol, path: string, allowArrayLength = false): unknown {
  const descriptor = Object.getOwnPropertyDescriptor(value, key)
  if (!descriptor || !Object.hasOwn(descriptor, 'value') || (!descriptor.enumerable && !allowArrayLength)) {
    throw new FieldReconciliationError(`${path} must be an enumerable data property`)
  }
  return descriptor.value as unknown
}

function ownStringKeys(value: object, path: string): string[] {
  const keys = Reflect.ownKeys(value)
  if (keys.length > MAX_JSON_COLLECTION_ITEMS + (Array.isArray(value) ? 1 : 0)) {
    throw new FieldReconciliationError(`${path} has too many fields`)
  }
  if (keys.some((key) => typeof key !== 'string')) {
    throw new FieldReconciliationError(`${path} contains a symbol key`)
  }
  return keys as string[]
}

function freezeDeep<T>(value: T): T {
  if (value !== null && typeof value === 'object' && !Object.isFrozen(value)) {
    for (const child of Object.values(value)) freezeDeep(child)
    Object.freeze(value)
  }
  return value
}

function copyJson(value: unknown, path: string, seen: Set<object>, depth = 0): JsonValue {
  if (depth > MAX_JSON_DEPTH) throw new FieldReconciliationError(`${path} exceeds JSON nesting limit`)
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number' && Number.isFinite(value)) return value
  if (typeof value !== 'object') throw new FieldReconciliationError(`${path} is not a finite JSON value`)
  if (!Array.isArray(value) && !isPlainObject(value)) throw new FieldReconciliationError(`${path} is not a plain JSON value`)
  if (seen.has(value)) throw new FieldReconciliationError(`${path} contains a cycle`)

  seen.add(value)
  try {
    if (Array.isArray(value)) {
      const keys = ownStringKeys(value, path)
      const length = dataProperty(value, 'length', `${path}.length`, true) as number
      if (length > MAX_JSON_COLLECTION_ITEMS) throw new FieldReconciliationError(`${path} has too many items`)
      for (const key of keys) {
        if (key === 'length') continue
        const index = Number(key)
        if (!Number.isInteger(index) || index < 0 || index >= length || String(index) !== key) {
          throw new FieldReconciliationError(`${path} contains a non-index property`)
        }
        dataProperty(value, key, `${path}[${key}]`)
      }
      const copy: JsonValue[] = []
      for (let index = 0; index < length; index += 1) {
        if (!Object.hasOwn(value, index)) throw new FieldReconciliationError(`${path} contains an array hole`)
        copy.push(copyJson(dataProperty(value, String(index), `${path}[${index}]`), `${path}[${index}]`, seen, depth + 1))
      }
      return copy
    }
    const copy = Object.create(null) as JsonObject
    for (const key of ownStringKeys(value, path).sort()) {
      if (forbiddenKeys.has(key)) throw new FieldReconciliationError(`${path} contains an unsafe key`)
      copy[key] = copyJson(dataProperty(value, key, `${path}.${key}`), `${path}.${key}`, seen, depth + 1)
    }
    return copy
  } finally {
    seen.delete(value)
  }
}

function copyFields(value: Readonly<Record<string, unknown>>, label: string, allowed: Set<string>): JsonObject {
  if (!isPlainObject(value)) throw new FieldReconciliationError(`${label} must be a plain object`)
  const copy = Object.create(null) as JsonObject
  for (const key of ownStringKeys(value, label).sort()) {
    if (!allowed.has(key)) throw new FieldReconciliationError(`${label}.${key} is not an allowed shared field`)
    copy[key] = copyJson(dataProperty(value, key, `${label}.${key}`), `${label}.${key}`, new Set())
  }
  return copy
}

function fieldState(record: JsonObject, field: string): FieldState {
  return Object.hasOwn(record, field) ? { present: true, value: record[field] } : { present: false }
}

function sameJson(left: JsonValue, right: JsonValue): boolean {
  if (left === right) return true
  if (Array.isArray(left) && Array.isArray(right)) {
    return left.length === right.length && left.every((item, index) => sameJson(item, right[index]))
  }
  if (isPlainObject(left) && isPlainObject(right)) {
    const leftKeys = Object.keys(left)
    const rightKeys = Object.keys(right)
    return leftKeys.length === rightKeys.length && leftKeys.every((key) => Object.hasOwn(right, key) && sameJson(left[key] as JsonValue, right[key] as JsonValue))
  }
  return false
}

function sameState(left: FieldState, right: FieldState): boolean {
  return left.present === right.present && (!left.present || (right.present && sameJson(left.value, right.value)))
}

/**
 * Returns no candidate when an external record is missing or any shared field
 * conflicts. Callers must persist their own baseline, version, and decisions.
 * This function does not authorize actors or write either system.
 */
export function reconcileFields(input: ReconciliationInput): ReconciliationResult {
  if (!isPlainObject(input)) throw new FieldReconciliationError('input must be a plain object')
  if (!Object.hasOwn(input, 'validateCandidate')) {
    throw new FieldReconciliationError('validateCandidate must be a function')
  }
  const validator = dataProperty(input, 'validateCandidate', 'validateCandidate')
  if (typeof validator !== 'function') {
    throw new FieldReconciliationError('validateCandidate must be a function')
  }
  const rawAllowed = dataProperty(input, 'allowedFields', 'allowedFields')
  const allowedFields = copyJson(rawAllowed, 'allowedFields', new Set())
  if (!Array.isArray(allowedFields) || allowedFields.length === 0) {
    throw new FieldReconciliationError('allowedFields must be a non-empty field list')
  }
  const allowed = new Set<string>()
  for (const field of allowedFields) {
    if (typeof field !== 'string' || !field.trim() || forbiddenKeys.has(field) || allowed.has(field)) {
      throw new FieldReconciliationError('allowedFields contains an invalid or duplicate field')
    }
    allowed.add(field)
  }

  const base = copyFields(dataProperty(input, 'base', 'base') as Readonly<Record<string, unknown>>, 'base', allowed)
  const center = copyFields(dataProperty(input, 'center', 'center') as Readonly<Record<string, unknown>>, 'center', allowed)
  const externalValue = dataProperty(input, 'external', 'external')
  if (externalValue === null) return Object.freeze({ status: 'source_missing', candidate: null, decisions: Object.freeze([]) })
  const external = copyFields(externalValue as Readonly<Record<string, unknown>>, 'external', allowed)
  const candidate = Object.assign(Object.create(null) as JsonObject, base)
  const decisions: FieldDecision[] = []
  let conflicted = false

  for (const field of [...allowed].sort()) {
    const baseState = fieldState(base, field)
    const centerState = fieldState(center, field)
    const externalState = fieldState(external, field)
    const centerChanged = centerState.present && !sameState(baseState, centerState)
    const externalChanged = externalState.present && !sameState(baseState, externalState)
    let outcome: FieldOutcome = 'unchanged'

    if (centerChanged && externalChanged) {
      if (sameState(centerState, externalState)) {
        outcome = 'converged'
        candidate[field] = centerState.value
      } else {
        outcome = 'conflict'
        conflicted = true
      }
    } else if (centerChanged) {
      outcome = 'center'
      candidate[field] = centerState.value
    } else if (externalChanged) {
      outcome = 'external'
      candidate[field] = externalState.value
    }
    decisions.push({ field, outcome, base: baseState, center: centerState, external: externalState })
  }

  freezeDeep(decisions)
  if (conflicted) return Object.freeze({ status: 'conflict', candidate: null, decisions })
  const validationCopy = freezeDeep(copyJson(candidate, 'validationCandidate', new Set()) as JsonObject)
  if (validator(validationCopy) !== true) {
    throw new FieldReconciliationError('reconciled candidate failed whole-object validation')
  }
  return Object.freeze({ status: 'ready', candidate: freezeDeep(candidate), decisions })
}
