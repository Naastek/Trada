import { createHash } from 'node:crypto'

export interface BootstrapEtagInput {
  userId: string
  dataVersion: number
}

export function createBootstrapEtag(input: BootstrapEtagInput): string {
  const hash = createHash('sha256')
    .update(JSON.stringify({
      userId: input.userId,
      dataVersion: input.dataVersion,
    }))
    .digest('hex')

  return `"bootstrap-${hash}"`
}
