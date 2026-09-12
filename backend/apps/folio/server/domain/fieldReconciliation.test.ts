import { describe, expect, it } from 'vitest'

import { FieldReconciliationError, reconcileFields, type ReconciliationInput } from './fieldReconciliation.js'

const fields = ['name', 'taxId', 'weightKg'] as const
const accept = () => true
type TestInput = Omit<ReconciliationInput, 'validateCandidate'> & Partial<Pick<ReconciliationInput, 'validateCandidate'>>

function reconcile(input: TestInput) {
  return reconcileFields({ ...input, validateCandidate: input.validateCandidate ?? accept })
}

describe('Folio shared-field reconciliation', () => {
  it('combines independent changes against the same baseline without using time order', () => {
    const result = reconcile({
      allowedFields: fields,
      base: { name: '原名', taxId: 'T-1' },
      center: { name: '中心新名' },
      external: { taxId: 'T-2' },
    })

    expect(result).toMatchObject({
      status: 'ready',
      candidate: { name: '中心新名', taxId: 'T-2' },
      decisions: [
        { field: 'name', outcome: 'center' },
        { field: 'taxId', outcome: 'external' },
        { field: 'weightKg', outcome: 'unchanged' },
      ],
    })
  })

  it('distinguishes an omitted field from an explicit clear and converges equal clears', () => {
    const oneClear = reconcile({ allowedFields: fields, base: { taxId: 'T-1' }, center: {}, external: { taxId: null } })
    const bothClear = reconcile({ allowedFields: fields, base: { taxId: 'T-1' }, center: { taxId: null }, external: { taxId: null } })

    expect(oneClear).toMatchObject({ status: 'ready', candidate: { taxId: null } })
    expect(oneClear.decisions.find(({ field }) => field === 'taxId')).toMatchObject({
      outcome: 'external', center: { present: false }, external: { present: true, value: null },
    })
    expect(bothClear.decisions.find(({ field }) => field === 'taxId')).toMatchObject({ outcome: 'converged' })
  })

  it('does not turn a missing baseline field into a clear when neither side submits it', () => {
    const result = reconcile({ allowedFields: fields, base: {}, center: {}, external: {} })
    expect(result).toMatchObject({ status: 'ready', candidate: {} })
    expect(result.decisions.every(({ outcome, base }) => outcome === 'unchanged' && !base.present)).toBe(true)
  })

  it('blocks a same-field divergence and retains both submitted values for resolution', () => {
    const result = reconcile({
      allowedFields: fields,
      base: { name: '原名', taxId: 'T-1' },
      center: { name: '中心名称', taxId: 'T-2' },
      external: { name: '飞书名称', taxId: 'T-2' },
    })

    expect(result.status).toBe('conflict')
    expect(result.candidate).toBeNull()
    expect(result.decisions.find(({ field }) => field === 'name')).toMatchObject({
      outcome: 'conflict', base: { present: true, value: '原名' },
      center: { present: true, value: '中心名称' }, external: { present: true, value: '飞书名称' },
    })
    expect(result.decisions.find(({ field }) => field === 'taxId')).toMatchObject({ outcome: 'converged' })
  })

  it('does not treat a missing mapped external record as an empty record or deletion', () => {
    const result = reconcile({ allowedFields: fields, base: { name: '有效资料' }, center: { name: '中心更新' }, external: null })
    expect(result).toEqual({ status: 'source_missing', candidate: null, decisions: [] })
  })

  it('rejects private or unknown fields on every side, including apparently unchanged fields', () => {
    for (const side of ['base', 'center', 'external'] as const) {
      const input = { allowedFields: fields, base: {}, center: {}, external: {}, [side]: { permissionIds: ['user-a'] } }
      expect(() => reconcile(input)).toThrow(FieldReconciliationError)
    }
    expect(() => reconcile({ allowedFields: ['name', 'name'], base: {}, center: {}, external: {} })).toThrow(FieldReconciliationError)
  })

  it('runs a typed whole-object validator only on a conflict-free candidate', () => {
    const requiredName = (candidate: Readonly<Record<string, unknown>>) => typeof candidate.name === 'string' && candidate.name.length > 0

    expect(() => reconcile({ allowedFields: fields, base: {}, center: {}, external: { weightKg: null }, validateCandidate: requiredName })).toThrow('whole-object validation')
    expect(reconcile({ allowedFields: fields, base: { name: '已核实' }, center: {}, external: { weightKg: null }, validateCandidate: requiredName })).toMatchObject({
      status: 'ready', candidate: { name: '已核实', weightKg: null },
    })
  })

  it('requires a real validator and accepts only a literal true result', () => {
    const input = { allowedFields: fields, base: {}, center: {}, external: {} }
    expect(() => reconcileFields(input as ReconciliationInput)).toThrow('validateCandidate must be a function')
    expect(() => reconcileFields({ ...input, validateCandidate: 1 } as unknown as ReconciliationInput)).toThrow('validateCandidate must be a function')
    for (const result of [false, undefined, 1, 'yes']) {
      expect(() => reconcileFields({ ...input, validateCandidate: (() => result) as ReconciliationInput['validateCandidate'] })).toThrow('whole-object validation')
    }
    expect(reconcileFields({ ...input, validateCandidate: accept }).status).toBe('ready')
  })

  it('does not let inherited prototype values satisfy a missing required field', () => {
    const previous = Object.getOwnPropertyDescriptor(Object.prototype, 'name')
    Object.defineProperty(Object.prototype, 'name', { value: 'polluted-name', configurable: true })
    try {
      expect(() => reconcileFields({
        allowedFields: ['name'], base: {}, center: {}, external: {},
        validateCandidate: (candidate) => typeof candidate.name === 'string',
      })).toThrow('whole-object validation')

      const result = reconcileFields({
        allowedFields: ['details'], base: { details: { nested: { label: 'known' } } }, center: {}, external: {},
        validateCandidate: accept,
      })
      expect(result.status).toBe('ready')
      expect(Object.getPrototypeOf(result.candidate)).toBeNull()
      if (result.status === 'ready') {
        expect(Object.getPrototypeOf(result.candidate.details)).toBeNull()
        expect(Object.getPrototypeOf((result.candidate.details as Record<string, unknown>).nested)).toBeNull()
      }
    } finally {
      if (previous) Object.defineProperty(Object.prototype, 'name', previous)
      else Reflect.deleteProperty(Object.prototype, 'name')
    }
  })

  it('isolates and freezes the validator copy and returned audit values', () => {
    let seenByValidator: Readonly<Record<string, unknown>> | undefined
    const result = reconcileFields({
      allowedFields: ['aliases'],
      base: { aliases: [{ name: '旧' }] },
      center: { aliases: [{ name: '新' }] },
      external: {},
      validateCandidate: (candidate) => {
        seenByValidator = candidate
        expect(Object.isFrozen(candidate)).toBe(true)
        expect(Object.isFrozen(candidate.aliases)).toBe(true)
        expect(Object.isFrozen((candidate.aliases as Array<unknown>)[0])).toBe(true)
        expect(() => (candidate.aliases as Array<unknown>).push({ name: '篡改' })).toThrow()
        return true
      },
    })

    expect(result).toMatchObject({ status: 'ready', candidate: { aliases: [{ name: '新' }] } })
    expect(seenByValidator).not.toBe(result.candidate)
    expect(Object.isFrozen(result.candidate)).toBe(true)
    expect(Object.isFrozen(result.decisions)).toBe(true)
    const decision = result.decisions[0]
    expect(Object.isFrozen(decision.center)).toBe(true)
    if (decision.center.present) {
      expect(Object.isFrozen(decision.center.value)).toBe(true)
      expect(() => (decision.center.value as Array<unknown>).push({ name: '篡改' })).toThrow()
    }
    expect(result.candidate).toEqual({ aliases: [{ name: '新' }] })
  })

  it('keeps inputs unchanged and gives stable results across repeated calls and key orders', () => {
    const base = Object.freeze({ name: '原名', taxId: 'T-1' })
    const center = Object.freeze({ taxId: 'T-2', name: '中心名称' })
    const external = Object.freeze({ name: '中心名称' })
    const input = Object.freeze({ allowedFields: Object.freeze([...fields].reverse()), base, center, external })
    const first = reconcile(input)

    expect(reconcile(input)).toEqual(first)
    expect(reconcile({ ...input, allowedFields: fields, center: { name: '中心名称', taxId: 'T-2' } })).toEqual(first)
    expect(base).toEqual({ name: '原名', taxId: 'T-1' })
    expect(center).toEqual({ taxId: 'T-2', name: '中心名称' })
    expect(external).toEqual({ name: '中心名称' })
    expect(first.candidate).not.toBe(base)
  })

  it('compares nested JSON structurally and rejects values that cannot be persisted as JSON', () => {
    expect(reconcile({
      allowedFields: ['aliases'], base: { aliases: [{ name: '旧' }] },
      center: { aliases: [{ name: '新', source: 'center' }] },
      external: { aliases: [{ source: 'center', name: '新' }] },
    })).toMatchObject({ status: 'ready', decisions: [{ field: 'aliases', outcome: 'converged' }] })

    for (const invalid of [undefined, Number.NaN, Number.POSITIVE_INFINITY, new Date(), () => 1, BigInt(1)]) {
      expect(() => reconcile({ allowedFields: ['name'], base: {}, center: { name: invalid }, external: {} })).toThrow(FieldReconciliationError)
    }
    const cycle: { self?: unknown } = {}
    cycle.self = cycle
    expect(() => reconcile({ allowedFields: ['name'], base: {}, center: { name: cycle }, external: {} })).toThrow(FieldReconciliationError)
    const sparse = Array<string>(2)
    sparse[1] = 'known'
    expect(() => reconcile({ allowedFields: ['name'], base: {}, center: { name: sparse }, external: {} })).toThrow(FieldReconciliationError)
  })

  it('rejects accessors, hidden fields and symbols without invoking getters', () => {
    let getterCalls = 0
    const accessor = Object.defineProperty({}, 'name', { enumerable: true, get() { getterCalls += 1; return 'unsafe' } })
    const hidden = Object.defineProperty({ name: 'visible' }, 'permissionIds', { value: ['user-a'], enumerable: false })
    const symbol = { name: 'visible', [Symbol('private')]: 'secret' }
    const arrayAccessor = Object.defineProperty(['safe'], '0', { enumerable: true, get() { getterCalls += 1; return 'unsafe' } })
    const nestedHidden = Object.defineProperty({}, 'hidden', { value: 'secret', enumerable: false })

    for (const value of [accessor, hidden, symbol]) {
      expect(() => reconcile({ allowedFields: ['name'], base: {}, center: value, external: {} })).toThrow(FieldReconciliationError)
    }
    expect(() => reconcile({ allowedFields: ['name'], base: {}, center: { name: arrayAccessor }, external: {} })).toThrow(FieldReconciliationError)
    expect(() => reconcile({ allowedFields: ['name'], base: {}, center: { name: nestedHidden }, external: {} })).toThrow(FieldReconciliationError)
    expect(getterCalls).toBe(0)
  })
})
