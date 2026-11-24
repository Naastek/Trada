import type { FolioCatalogPayload, FolioViewResource } from './folioCatalog'

/** Core PG mode: all authorized Folio records are served directly in /api/bootstrap masterData. */
export function observeFolioCatalog(
  _resource: FolioViewResource,
  onValue: (value: FolioCatalogPayload) => void,
  _onError: (error: unknown) => void,
  _path?: string,
) {
  void _resource
  void _onError
  void _path
  onValue({ records: [], boundRecordIds: [], bindings: [] })
  return () => {}
}
