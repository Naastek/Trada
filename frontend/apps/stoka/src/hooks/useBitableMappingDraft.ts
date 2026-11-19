import { useMemo, useState } from 'react'
import { constrainMappingToFieldNames, PLAN_WEIGHT_FIELDS } from '../feishuBitable'

type Mapping = Record<string, string>
type Entity = 'product' | 'customer' | 'warehouse'
const entityKey = {
  product: 'productMapping', customer: 'customerMapping', warehouse: 'warehouseMapping',
} as const

export type BitableMappingDraft = {
  tableId: string
  mapping: Mapping
  productMapping: Mapping
  customerMapping: Mapping
  warehouseMapping: Mapping
}

const emptyDraft = (): BitableMappingDraft => ({
  tableId: '', mapping: {}, productMapping: {}, customerMapping: {}, warehouseMapping: {},
})

/** One source table owns its field selections and the identities tied to them.
 * Persistence and credentials belong to the surrounding connection workflow.
 */
export function useBitableMappingDraft(fields: readonly { key: string; title: string }[], hasPlanWeight = false) {
  const [draft, setDraft] = useState<BitableMappingDraft>(emptyDraft)
  const actions = useMemo(() => ({
    restore(snapshot: BitableMappingDraft, fieldNames: string[]) {
      setDraft({
        ...snapshot,
        mapping: fieldNames.length
          ? { ...constrainMappingToFieldNames(snapshot.mapping, fieldNames, fields),
            ...(hasPlanWeight ? Object.fromEntries(PLAN_WEIGHT_FIELDS.flatMap(({ key }) => snapshot.mapping[key] ? [[key, snapshot.mapping[key]]] : [])) : {}) }
          : { ...snapshot.mapping },
        productMapping: { ...snapshot.productMapping },
        customerMapping: { ...snapshot.customerMapping },
        warehouseMapping: { ...snapshot.warehouseMapping },
      })
    },
    // Restoring the locator section must leave unsaved mapping sections intact.
    restoreTableId(tableId: string) {
      setDraft(current => ({ ...current, tableId }))
    },
    suggestTableId(tableId: string) {
      setDraft(current => current.tableId ? current : { ...current, tableId })
    },
    selectTable(tableId: string, fieldNames?: string[]) {
      setDraft(current => ({
        ...current,
        tableId,
        mapping: fieldNames === undefined && (!hasPlanWeight || current.tableId === tableId) ? current.mapping
          : constrainMappingToFieldNames(current.mapping, fieldNames ?? [], fields),
        productMapping: {}, customerMapping: {}, warehouseMapping: {},
      }))
    },
    selectField(field: string, value: string) {
      setDraft(current => ({
        ...current,
        mapping: { ...current.mapping,
          ...(field === 'productLink' && current.mapping.productLink !== value
            ? Object.fromEntries(PLAN_WEIGHT_FIELDS.filter(item => item.target).map(item => [item.key, ''])) : {}),
          [field]: value },
        ...(Object.hasOwn(entityKey, field) ? { [entityKey[field as Entity]]: {} } : {}),
      }))
    },
    mapEntity(entity: Entity, source: string, targetId: string) {
      const key = entityKey[entity]
      setDraft(current => ({ ...current, [key]: { ...current[key], [source]: targetId } }))
    },
    inheritEntities(entity: Entity, mappings: Mapping) {
      const key = entityKey[entity]
      setDraft(current => ({ ...current, [key]: { ...mappings, ...current[key] } }))
    },
  }), [fields, hasPlanWeight])

  return [draft, actions] as const
}
