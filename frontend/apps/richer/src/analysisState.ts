export function analysisResultsAreCurrent({
  loading,
  loadError,
  appliedFilterKey,
  filterKey,
}: {
  loading: boolean
  loadError: string
  appliedFilterKey: string
  filterKey: string
}) {
  return !loading && !loadError && appliedFilterKey === filterKey
}
