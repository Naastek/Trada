import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import request from 'supertest'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { createApp } from './createApp.js'
import { createListeningTestServer } from '../tests/fixtures/testApp.js'

describe('Stoka production-like SPA fallback', () => {
  let distPath = ''

  beforeEach(async () => {
    distPath = await mkdtemp(join(tmpdir(), 'stoka-production-like-spa-'))
    await writeFile(join(distPath, 'index.html'), '<!doctype html><title>staging deep link</title>', 'utf8')
  })

  afterEach(async () => {
    await rm(distPath, { recursive: true, force: true })
  })

  it.each(['staging', 'qa'])(
    'serves the SPA entry for a deep link in %s',
    async (runtimeEnvironment) => {
      const server = await createListeningTestServer(createApp({
        frontendDistPath: distPath,
        platformAuthMode: 'off',
        pool: {
          query: vi.fn(async () => ({ rows: [], rowCount: 0 })),
        } as never,
        runtimeEnvironment,
        useMemorySession: true,
      }))

      const response = await request(server)
        .get('/workbench/deep-link')
        .set('Accept', 'text/html')
        .expect(200)

      expect(response.text).toContain('staging deep link')
    },
  )

  it('serves release-metadata.json with Cache-Control no-cache', async () => {
    await writeFile(
      join(distPath, 'release-metadata.json'),
      JSON.stringify({ schemaVersion: 1, app: { key: 'stoka', version: '1.0.0' } }),
      'utf8',
    )

    const server = await createListeningTestServer(createApp({
      frontendDistPath: distPath,
      platformAuthMode: 'off',
      pool: {
        query: vi.fn(async () => ({ rows: [], rowCount: 0 })),
      } as never,
      runtimeEnvironment: 'production',
      useMemorySession: true,
    }))

    const response = await request(server)
      .get('/release-metadata.json')
      .expect(200)

    expect(response.headers['cache-control']).toBe('no-cache')
  })
})
