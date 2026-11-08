import type { BootstrapPayload } from '../shared/types.js'
import type { FolioConsumerCatalog } from './folioConsumerRoutes.js'

/** Identity-only join. It does not grant customer, contract, or export access. */
export function receivingRelations(bootstrap: BootstrapPayload, catalog: FolioConsumerCatalog) {
  const available = catalog.records.filter(row => row.availability === 'available' && !['停用', '归档'].includes(String(row.fields['资料状态'])))
  const groupIds = new Set(available.filter(row => row.kind === 'groups').map(row => row.id))
  const groups = (id: string) => {
    const ids = available.find(row => row.id === id)?.fields['所属集团']
    return Array.isArray(ids) ? ids.filter((value): value is string => typeof value === 'string' && groupIds.has(value)) : []
  }
  const identity = (table: string, id: string, kind: string) => {
    const matches = catalog.mappings.filter(row => row.sourceSystem === 'formdesk' && row.sourceTable === table && row.sourceRecordId === id)
    const ids = [...new Set(matches.map(row => row.recordId))]
    return ids.length === 1 && available.some(row => row.id === ids[0] && row.kind === kind) ? ids[0] : undefined
  }
  const permitted = new Set(bootstrap.currentUser.role === 'admin' ? bootstrap.masterData.customers.map(row => row.id) : bootstrap.currentUser.customerIds ?? [])
  return bootstrap.masterData.customers.flatMap(customer => {
    const entityId = identity('customers', customer.id, 'entities')
    const entity = available.find(row => row.id === entityId)
    if (!entityId || !permitted.has(customer.id) || !Array.isArray(entity?.fields['主体用途']) || !entity.fields['主体用途'].includes('往来主体') || !Array.isArray(entity.fields['往来角色']) || !entity.fields['往来角色'].includes('客户')) return []
    const parents = groups(entityId)
    return [{ customerId: customer.id, groupNames: parents.map(id => String(available.find(row => row.id === id)?.fields['集团名称'] ?? '')), warehouseIds: bootstrap.masterData.warehouses.flatMap(warehouse => {
      const locationId = identity('warehouses', warehouse.id, 'locations')
      return locationId && groups(locationId).some(id => parents.includes(id)) ? [warehouse.id] : []
    }) }]
  })
}
