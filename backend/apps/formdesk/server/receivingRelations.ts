import type { BootstrapPayload } from '../shared/types.js'
import type { FolioConsumerCatalog } from './coreFolioReader.js'

/** Identity-only join. It does not grant customer, contract, or export access. */
export function receivingRelations(bootstrap: BootstrapPayload, catalog: FolioConsumerCatalog) {
  const availableById = new Map<string, FolioConsumerCatalog['records'][number]>()
  const groupIds = new Set<string>()
  for (const row of catalog.records) {
    if (row.availability !== 'available' || ['停用', '归档'].includes(String(row.fields['资料状态']))) continue
    availableById.set(row.id, row)
    if (row.kind === 'groups') groupIds.add(row.id)
  }

  const mappingIndex = new Map<string, Set<string>>()
  for (const row of catalog.mappings) {
    if (row.sourceSystem !== 'formdesk') continue
    const key = `${row.sourceTable}:${row.sourceRecordId}`
    let ids = mappingIndex.get(key)
    if (!ids) {
      ids = new Set<string>()
      mappingIndex.set(key, ids)
    }
    ids.add(row.recordId)
  }

  const groups = (id: string) => {
    const ids = availableById.get(id)?.fields['所属集团']
    return Array.isArray(ids) ? ids.filter((value): value is string => typeof value === 'string' && groupIds.has(value)) : []
  }

  const identity = (table: string, id: string, kind: string) => {
    const ids = mappingIndex.get(`${table}:${id}`)
    if (!ids || ids.size !== 1) return undefined
    const [recordId] = ids
    return availableById.get(recordId)?.kind === kind ? recordId : undefined
  }

  const warehousesByGroupId = new Map<string, string[]>()
  for (const warehouse of bootstrap.masterData.warehouses) {
    const locationId = identity('warehouses', warehouse.id, 'locations')
    if (!locationId) continue
    for (const groupId of groups(locationId)) {
      const list = warehousesByGroupId.get(groupId)
      if (list) list.push(warehouse.id)
      else warehousesByGroupId.set(groupId, [warehouse.id])
    }
  }

  const hasScopeAll = bootstrap.currentUser.modulePermissions
    ? bootstrap.currentUser.modulePermissions.effectivePermissionKeys.includes('formdesk.customers.scopeAll')
    : bootstrap.currentUser.role === 'admin'
  const permitted = new Set(hasScopeAll ? bootstrap.masterData.customers.map(row => row.id) : bootstrap.currentUser.customerIds ?? [])
  return bootstrap.masterData.customers.flatMap(customer => {
    const entityId = identity('customers', customer.id, 'entities')
    const entity = entityId ? availableById.get(entityId) : undefined
    if (!entityId || !permitted.has(customer.id) || !Array.isArray(entity?.fields['主体用途']) || !entity.fields['主体用途'].includes('往来主体') || !Array.isArray(entity.fields['往来角色']) || !entity.fields['往来角色'].includes('客户')) return []
    const parents = groups(entityId)
    const warehouseIdSet = new Set<string>()
    for (const parentId of parents) {
      for (const wid of warehousesByGroupId.get(parentId) ?? []) {
        warehouseIdSet.add(wid)
      }
    }
    return [{
      customerId: customer.id,
      groupNames: parents.map(id => String(availableById.get(id)?.fields['集团名称'] ?? '')),
      warehouseIds: [...warehouseIdSet],
    }]
  })
}
