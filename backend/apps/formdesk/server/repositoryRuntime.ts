import { DatabaseSync } from 'node:sqlite'
import type { InitialPasswordProvider } from './repository.js'
import { BOOTSTRAP_FINGERPRINT_METADATA_KEY } from './repository.js'

import { RepositoryRuntimeAccess } from './repositoryRuntimeAccess.js'
import { RepositoryRuntimeSigningAccounts } from './repositoryRuntimeSigningAccounts.js'
import { RepositoryRuntimeVisibility } from './repositoryRuntimeVisibility.js'
import { RepositoryRuntimeMasterData } from './repositoryRuntimeMasterData.js'
import { RepositoryRuntimeRecords } from './repositoryRuntimeRecords.js'

export type FormDeskRuntimeRepository = RepositoryRuntimeCore & RepositoryRuntimeAccess & RepositoryRuntimeVisibility & RepositoryRuntimeMasterData & RepositoryRuntimeSigningAccounts & RepositoryRuntimeRecords

class RepositoryRuntimeCore {
  public dataVersion: number
  public bootstrapFingerprint: string | null

  constructor(public readonly db: DatabaseSync, public readonly initialPasswordForUsername: InitialPasswordProvider, public readonly evidenceDeduplicationEnabled = false) {
    // The method descriptors below are installed before the constructor can run.
    const runtime = this as unknown as FormDeskRuntimeRepository
    this.dataVersion = runtime.readDataVersion()
    this.bootstrapFingerprint = runtime.readMetadata(BOOTSTRAP_FINGERPRINT_METADATA_KEY)
    runtime.refreshBootstrapFingerprint()
  }
}

export const FormDeskRuntimeRepository = RepositoryRuntimeCore as new (
  db: DatabaseSync,
  initialPasswordForUsername: InitialPasswordProvider,
  evidenceDeduplicationEnabled?: boolean,
) => FormDeskRuntimeRepository

for (const part of [RepositoryRuntimeAccess, RepositoryRuntimeVisibility, RepositoryRuntimeMasterData, RepositoryRuntimeSigningAccounts, RepositoryRuntimeRecords]) {
  for (const name of Object.getOwnPropertyNames(part.prototype)) {
    if (name !== 'constructor') {
      Object.defineProperty(FormDeskRuntimeRepository.prototype, name, Object.getOwnPropertyDescriptor(part.prototype, name) ?? {})
    }
  }
}
