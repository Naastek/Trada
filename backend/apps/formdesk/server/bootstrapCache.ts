import { createHash } from 'node:crypto'

export interface BootstrapEtagInput {
  userId: string
  roleLabel?: string
  lockedPermissions?: boolean
  dataVersion: number
}

export function createBootstrapEtag(input: BootstrapEtagInput): string {
  const hash = createHash('sha256')
    .update(JSON.stringify({
      userId: input.userId,
      roleLabel: input.roleLabel?.trim() ?? '',
      lockedPermissions: input.lockedPermissions === true,
      dataVersion: input.dataVersion,
    }))
    .digest('hex')

  return `"bootstrap-${hash}"`
}
