import { createHash } from 'node:crypto'

export interface BootstrapEtagInput {
  userId: string
  roleLabel?: string
  lockedPermissions?: boolean
  dataVersion: number
  coreVersion?: string
}

export function createBootstrapEtag(input: BootstrapEtagInput): string {
  const hash = createHash('sha256')
    .update(JSON.stringify({
      userId: input.userId,
      roleLabel: input.roleLabel?.trim() ?? '',
      lockedPermissions: input.lockedPermissions === true,
      dataVersion: input.dataVersion,
      ...(input.coreVersion !== undefined ? { coreVersion: input.coreVersion } : {}),
    }))
    .digest('hex')

  return `"bootstrap-${hash}"`
}
