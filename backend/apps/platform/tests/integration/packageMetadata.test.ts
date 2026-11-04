import { readFile } from 'node:fs/promises'

import { describe, expect, it } from 'vitest'

const rootPackage = JSON.parse(await readFile(new URL('../../../../../package.json', import.meta.url), 'utf8')) as {
  engines?: { node?: string }
  scripts?: Record<string, string>
}

const platformPackage = JSON.parse(await readFile(new URL('../../package.json', import.meta.url), 'utf8')) as {
  engines?: { node?: string }
  scripts?: Record<string, string>
}

describe('PassAuth package metadata', () => {
  it('declares a Node version with node:sqlite support at root and platform package levels', () => {
    expect(rootPackage.engines?.node).toBe('>=22.16.0')
    expect(platformPackage.engines?.node).toBe('>=22.16.0')
  })

})
