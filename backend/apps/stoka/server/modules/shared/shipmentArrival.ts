const sqlAliasPattern = /^[a-z_][a-z0-9_]*$/i

function qualifiedColumn(alias: string, column: string) {
  if (!sqlAliasPattern.test(alias)) {
    throw new Error('Invalid internal SQL alias')
  }
  return `${alias}.${column}`
}

export function pendingShipmentArrivalPredicate(alias = 'shipments') {
  const enteredAt = qualifiedColumn(alias, 'inventory_entered_at')
  const snapshotId = qualifiedColumn(alias, 'inventory_entry_snapshot_id')
  return `(${enteredAt} is null and ${snapshotId} is null)`
}

export function enteredShipmentArrivalPredicate(alias = 'shipments') {
  const enteredAt = qualifiedColumn(alias, 'inventory_entered_at')
  const snapshotId = qualifiedColumn(alias, 'inventory_entry_snapshot_id')
  return `(${enteredAt} is not null or ${snapshotId} is not null)`
}

export function isShipmentInventoryEntered(row: Record<string, unknown> | undefined) {
  return Boolean(row?.inventory_entered_at || row?.inventory_entry_snapshot_id)
}
