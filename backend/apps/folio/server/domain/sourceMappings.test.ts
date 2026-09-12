import { describe, expect, it } from 'vitest'

import {
  SourceMappingConflictError,
  SourceMappingValidationError,
  registerConfirmedSourceMapping,
  resolveConfirmedSourceMapping,
  sourceReferenceKey,
  type ConfirmedSourceMapping,
  type ConfirmedSourceMappingInput,
} from './sourceMappings.js'

const legalEntity = (id: string) => ({ kind: 'legal_entity' as const, id })
const customerGroup = (id: string) => ({ kind: 'customer_group' as const, id })

function applicationMapping(overrides: Partial<ConfirmedSourceMappingInput> = {}): ConfirmedSourceMappingInput {
  return {
    decisionId: 'decision-legal-02',
    confirmation: 'confirmed',
    source: { scope: 'application', system: 'formdesk', collection: 'customers', recordId: 'customer-188' },
    originalKind: 'legal_entity',
    target: legalEntity('legal-alpha'),
    ...overrides,
  }
}

describe('confirmed source mappings', () => {
  it('keeps same-name customer groups and legal entities as separate ID mappings', () => {
    const group = applicationMapping({
      decisionId: 'decision-group-01',
      source: { scope: 'application', system: 'stoka', collection: 'customers', recordId: 'synthetic-customer-002' },
      originalKind: 'customer_group',
      target: customerGroup('group-beta'),
    })
    const company = applicationMapping({
      decisionId: 'decision-legal-02',
      source: { scope: 'application', system: 'formdesk', collection: 'customers', recordId: 'company-beta' },
      target: legalEntity('legal-beta'),
    })
    const afterGroup = registerConfirmedSourceMapping([], group)
    const afterCompany = registerConfirmedSourceMapping(afterGroup.mappings, company)

    expect(resolveConfirmedSourceMapping(afterCompany.mappings, group.source, 'customer_group')).toMatchObject({
      status: 'resolved',
      mapping: { target: customerGroup('group-beta') },
    })
    expect(resolveConfirmedSourceMapping(afterCompany.mappings, company.source, 'legal_entity')).toMatchObject({
      status: 'resolved',
      mapping: { target: legalEntity('legal-beta') },
    })
  })

  it('makes a confirmed type correction unavailable to legal-entity callers', () => {
    const correction = applicationMapping({
      decisionId: 'decision-group-01',
      confirmation: 'confirmed_type_correction',
      source: { scope: 'application', system: 'richer', collection: 'parties', recordId: 'legacy-party-beta' },
      originalKind: 'legal_entity',
      target: customerGroup('group-beta'),
    })
    const mappings = registerConfirmedSourceMapping([], correction).mappings

    expect(resolveConfirmedSourceMapping(mappings, correction.source, 'legal_entity')).toMatchObject({
      status: 'unavailable_for_expected_target_kind',
      expectedTargetKind: 'legal_entity',
      actualTargetKind: 'customer_group',
      mapping: { originalKind: 'legal_entity', target: customerGroup('group-beta') },
    })
    expect(resolveConfirmedSourceMapping(mappings, correction.source, 'customer_group')).toMatchObject({ status: 'resolved' })
  })

  it('uses length-prefixed keys so source IDs containing separators cannot collide', () => {
    const left = { scope: 'application' as const, system: 'formdesk' as const, collection: 'a/b', recordId: 'c' }
    const right = { scope: 'application' as const, system: 'formdesk' as const, collection: 'a', recordId: 'b/c' }

    expect(sourceReferenceKey(left)).not.toBe(sourceReferenceKey(right))
  })

  it('treats different Feishu connections and Bases as separate source scopes', () => {
    const first = applicationMapping({
      source: { scope: 'feishu', connectionId: 'conn-a', baseId: 'base-a', tableId: 'table-1', recordId: 'rec-1' },
    })
    const mappings = registerConfirmedSourceMapping([], first).mappings
    const otherConnection = { ...first.source, connectionId: 'conn-b' }
    const otherBase = { ...first.source, baseId: 'base-b' }

    expect(resolveConfirmedSourceMapping(mappings, otherConnection, 'legal_entity')).toMatchObject({ status: 'unmapped' })
    expect(resolveConfirmedSourceMapping(mappings, otherBase, 'legal_entity')).toMatchObject({ status: 'unmapped' })
  })

  it('is idempotent for the same source assertion and rejects a conflicting remap without changing state', () => {
    const mapping = applicationMapping()
    const first = registerConfirmedSourceMapping([], mapping)
    const repeated = registerConfirmedSourceMapping(first.mappings, { ...mapping, decisionId: 'decision-legal-02-reconfirmed' })

    expect(repeated).toEqual({ mappings: first.mappings, mapping: first.mapping, created: false })
    expect(() => registerConfirmedSourceMapping(first.mappings, applicationMapping({ target: legalEntity('legal-other') }))).toThrow(SourceMappingConflictError)
    expect(first.mappings).toEqual([first.mapping])
  })

  it('returns unmapped rather than falling back to an untracked same-name record', () => {
    const mapped = applicationMapping({ source: { scope: 'application', system: 'formdesk', collection: 'customers', recordId: 'company-alpha' } })
    const mappings = registerConfirmedSourceMapping([], mapped).mappings
    const sameNameDifferentId = { scope: 'application' as const, system: 'formdesk' as const, collection: 'customers', recordId: 'company-alpha-untracked' }

    expect(resolveConfirmedSourceMapping(mappings, sameNameDifferentId, 'legal_entity')).toMatchObject({ status: 'unmapped' })
  })

  it('rejects ambiguous source snapshots in either order for reads and registration', () => {
    const legal = applicationMapping()
    const group = applicationMapping({ confirmation: 'confirmed_type_correction', target: customerGroup('group-alpha') })
    for (const snapshot of [[legal, group], [group, legal], [legal, legal]]) {
      expect(() => resolveConfirmedSourceMapping(snapshot, legal.source, 'legal_entity')).toThrow(SourceMappingConflictError)
      expect(() => registerConfirmedSourceMapping(snapshot, legal)).toThrow(SourceMappingConflictError)
    }
  })

  it('validates persisted assertions before returning an existing mapping', () => {
    const unconfirmedCorrection = applicationMapping({ target: customerGroup('group-alpha') })
    expect(() => resolveConfirmedSourceMapping([unconfirmedCorrection], unconfirmedCorrection.source, 'customer_group')).toThrow(SourceMappingValidationError)
    expect(() => registerConfirmedSourceMapping([unconfirmedCorrection], applicationMapping())).toThrow(SourceMappingValidationError)
  })

  it('does not mutate supplied mappings or an explicitly frozen input', () => {
    const source = Object.freeze({ scope: 'application' as const, system: 'formdesk' as const, collection: 'customers', recordId: 'company-alpha' })
    const target = Object.freeze(legalEntity('legal-alpha'))
    const input = Object.freeze({ decisionId: 'decision-legal-02', confirmation: 'confirmed' as const, source, originalKind: 'legal_entity' as const, target })
    const existing: readonly ConfirmedSourceMapping[] = Object.freeze([])

    const result = registerConfirmedSourceMapping(existing, input)

    expect(existing).toEqual([])
    expect(input.source).toBe(source)
    expect(input.target).toBe(target)
    expect(result.mappings).not.toBe(existing)
    expect(result.mapping.source).not.toBe(source)
    expect(result.mapping.target).not.toBe(target)
  })

  it('requires an explicit type-correction confirmation and validates bounded source components', () => {
    expect(() => registerConfirmedSourceMapping([], applicationMapping({ target: customerGroup('group-alpha') }))).toThrow(SourceMappingValidationError)
    expect(() => registerConfirmedSourceMapping([], applicationMapping({
      source: { scope: 'application', system: 'formdesk', collection: ' ', recordId: 'company-alpha' },
    }))).toThrow(SourceMappingValidationError)
    expect(() => sourceReferenceKey({ scope: 'feishu', connectionId: 'connection', baseId: 'base', tableId: 'table', recordId: 'x'.repeat(513) })).toThrow(SourceMappingValidationError)
  })
})
