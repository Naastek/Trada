// @vitest-environment node
import path from 'node:path'
import { pathToFileURL } from 'node:url'

import { describe, expect, it } from 'vitest'

import { resolveClientDistPath } from '../../server/createApp'

describe('Stoka static client path', () => {
  const appRoot = process.cwd()
  const repoRoot = path.resolve(appRoot, '../../..')

  it('serves the Vite dist directory from TypeScript source and compiled server entrypoints', () => {
    const sourceUrl = pathToFileURL(path.join(appRoot, 'server/createApp.ts')).href
    const compiledUrl = pathToFileURL(path.join(appRoot, 'dist-server/server/createApp.js')).href
    const frontendDistPath = path.join(repoRoot, 'frontend/apps/stoka/dist')

    expect(resolveClientDistPath(sourceUrl)).toBe(frontendDistPath)
    expect(resolveClientDistPath(compiledUrl)).toBe(frontendDistPath)
    expect(resolveClientDistPath(sourceUrl, '/tmp/stoka-client-dist')).toBe('/tmp/stoka-client-dist')
  })
})
