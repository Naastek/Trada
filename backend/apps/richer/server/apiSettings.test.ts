import { mkdtemp, readFile, rm } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

import { afterEach, describe, expect, it, vi } from 'vitest'

import { EncryptedFileApiSettingsStore } from './apiSettings.js'

const temporaryDirectories: string[] = []

async function settingsPath() {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'richer-api-settings-'))
  temporaryDirectories.push(directory)
  return path.join(directory, 'settings.enc.json')
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })))
  vi.restoreAllMocks()
})

describe('Richer encrypted API settings', () => {
  it('encrypts the key at rest, returns only public status, and preserves a blank replacement key', async () => {
    const filePath = await settingsPath()
    const store = new EncryptedFileApiSettingsStore(filePath, 'E'.repeat(40), null)
    const first = await store.updateDeepSeek({ enabled: true, apiKey: 'deepseek-secret-key-123456', baseUrl: 'https://api.deepseek.com', model: 'deepseek-v4-flash', timeoutMs: 45_000 }, 'admin-1')
    expect(first).toMatchObject({ configured: true, enabled: true, source: 'system_settings', baseUrl: 'https://api.deepseek.com' })
    expect(first).not.toHaveProperty('apiKey')
    const encrypted = await readFile(filePath, 'utf8')
    expect(encrypted).not.toContain('deepseek-secret-key-123456')
    expect(encrypted).not.toContain('admin-1')

    await store.updateDeepSeek({ enabled: true, apiKey: '', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-v4-pro', timeoutMs: 60_000 }, 'admin-2')
    await expect(store.getEffectiveDeepSeek()).resolves.toMatchObject({ apiKey: 'deepseek-secret-key-123456', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-v4-pro' })
  })

  it('tests the configured model through the official model-list endpoint without saving the draft', async () => {
    const filePath = await settingsPath()
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ object: 'list', data: [{ id: 'deepseek-v4-flash', object: 'model', owned_by: 'deepseek' }] }), { status: 200, headers: { 'content-type': 'application/json' } }))
    const store = new EncryptedFileApiSettingsStore(filePath, 'E'.repeat(40), { enabled: true, apiKey: 'environment-secret-123456', baseUrl: 'https://api.deepseek.com', model: 'deepseek-v4-flash', timeoutMs: 45_000 }, fetchImpl)

    await expect(store.testDeepSeek({ enabled: true, apiKey: '', baseUrl: 'https://api.deepseek.com', model: 'deepseek-v4-flash', timeoutMs: 45_000 })).resolves.toMatchObject({ ok: true, provider: 'deepseek', model: 'deepseek-v4-flash' })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    const [url, init] = fetchImpl.mock.calls[0]!
    expect(String(url)).toBe('https://api.deepseek.com/models')
    expect(init).toMatchObject({ method: 'GET', redirect: 'error' })
    expect((init?.headers as Record<string, string>).authorization).toBe('Bearer environment-secret-123456')
    await expect(store.getStatus()).resolves.toMatchObject({ source: 'environment', updatedAt: null })
  })

  it('rejects non-official endpoints, missing keys, and unavailable models', async () => {
    const filePath = await settingsPath()
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ object: 'list', data: [{ id: 'deepseek-v4-flash' }] }), { status: 200 }))
    const store = new EncryptedFileApiSettingsStore(filePath, 'E'.repeat(40), null, fetchImpl)
    const base = { enabled: true, apiKey: 'deepseek-secret-key-123456', model: 'deepseek-v4-flash', timeoutMs: 45_000 }
    await expect(store.updateDeepSeek({ ...base, baseUrl: 'https://127.0.0.1' }, 'admin-1')).rejects.toThrow('DeepSeek 官方 HTTPS')
    await expect(store.testDeepSeek({ ...base, apiKey: '', baseUrl: 'https://api.deepseek.com' })).rejects.toThrow('API Key')
    await expect(store.testDeepSeek({ ...base, baseUrl: 'https://api.deepseek.com', model: 'deepseek-v4-pro' })).rejects.toThrow('不可用模型')
  })
})
