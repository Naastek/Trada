export function toggleSelection(selectedIds: string[], id: string): string[] {
  if (selectedIds.includes(id)) {
    return selectedIds.filter((selectedId) => selectedId !== id)
  }
  return [...selectedIds, id]
}

export function toggleAllSelection(selectedIds: string[], visibleIds: string[]): string[] {
  const visibleSet = new Set(visibleIds)
  const allVisibleSelected = visibleIds.length > 0 && visibleIds.every((id) => selectedIds.includes(id))
  if (allVisibleSelected) {
    return selectedIds.filter((id) => !visibleSet.has(id))
  }
  const hiddenSelectedIds = selectedIds.filter((id) => !visibleSet.has(id))
  return [...hiddenSelectedIds, ...visibleIds]
}

export function pruneSelection(selectedIds: string[], availableIds: string[]): string[] {
  const availableSet = new Set(availableIds)
  return selectedIds.filter((id) => availableSet.has(id))
}
