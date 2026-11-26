import {
  resolveDocument as resolveDomainDocument,
  VehicleGroupConflictError,
  type ResolveDocumentOptions,
} from '@trada/formdesk-domain/documentResolver'
import type { DocumentBootstrapLike, DraftFormValues, ResolvedDocumentDraft, SignatureLayerState } from '@trada/formdesk-domain/types'

export { VehicleGroupConflictError, type ResolveDocumentOptions }

export function resolveDocument(
  bootstrap: DocumentBootstrapLike,
  draft: DraftFormValues,
  signatureLayers?: SignatureLayerState,
  options?: ResolveDocumentOptions,
): ResolvedDocumentDraft {
  return resolveDomainDocument(bootstrap, draft, signatureLayers, {
    validateVehicleGroupConsistency: false,
    includeVehicleKeyOnlyLines: true,
    ...options,
  })
}
