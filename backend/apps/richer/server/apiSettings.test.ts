import { createCipheriv, createHash, randomBytes } from 'node:crypto'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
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

async function writeLegacyDeepSeekSettings(filePath: string, encryptionSecret: string) {
  const aad = Buffer.from('richer-api-settings:v1', 'utf8')
  const key = createHash('sha256').update(aad).update('\0').update(encryptionSecret).digest()
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', key, iv)
  cipher.setAAD(aad)
  const legacy = { version: 1, deepSeek: { enabled: true, apiKey: 'legacy-deepseek-secret', baseUrl: 'https://api.deepseek.com', model: 'deepseek-v4-flash', timeoutMs: 45_000 }, updatedAt: '2026-08-12T00:00:00.000Z', updatedByAuthUserId: 'legacy-admin' }
  const ciphertext = Buffer.concat([cipher.update(JSON.stringify(legacy), 'utf8'), cipher.final()])
  await writeFile(filePath, JSON.stringify({ version: 1, iv: iv.toString('base64url'), tag: cipher.getAuthTag().toString('base64url'), ciphertext: ciphertext.toString('base64url') }))
}

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((directory) => rm(directory, { recursive: true, force: true })))
  vi.restoreAllMocks()
})

describe('Richer encrypted API settings', () => {
  it('retires an existing DeepSeek envelope and allows an administrator to replace it with Qwen', async () => {
    const filePath = await settingsPath()
    const encryptionSecret = 'E'.repeat(40)
    await writeLegacyDeepSeekSettings(filePath, encryptionSecret)
    const store = new EncryptedFileApiSettingsStore(filePath, encryptionSecret, null)

    await expect(store.getStatus()).resolves.toMatchObject({ provider: 'qwen', configured: false, source: 'none', model: 'qwen3.8-max', models: expect.arrayContaining([expect.objectContaining({ id: 'qwen3-vl-flash' }), expect.objectContaining({ id: 'qwen2.5-vl-32b-instruct' })]) })
    await expect(store.getEffectiveQwen()).resolves.toBeNull()
    await expect(store.updateQwen({ enabled: true, apiKey: 'qwen-replacement-key-1234', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen3.7-flash', timeoutMs: 45_000 }, 'admin-1')).resolves.toMatchObject({ provider: 'qwen', configured: true, model: 'qwen3.7-flash' })
    await expect(store.getEffectiveQwen()).resolves.toMatchObject({ apiKey: 'qwen-replacement-key-1234', model: 'qwen3.7-flash' })
  })

  it('encrypts the key at rest, returns only public status, and preserves a blank replacement key', async () => {
    const filePath = await settingsPath()
    const store = new EncryptedFileApiSettingsStore(filePath, 'E'.repeat(40), null)
    const first = await store.updateQwen({ enabled: true, apiKey: 'qwen-secret-key-123456', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen3.7-plus', timeoutMs: 45_000 }, 'admin-1')
    expect(first).toMatchObject({ configured: true, enabled: true, source: 'system_settings', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1' })
    expect(first).not.toHaveProperty('apiKey')
    const encrypted = await readFile(filePath, 'utf8')
    expect(encrypted).not.toContain('qwen-secret-key-123456')
    expect(encrypted).not.toContain('admin-1')

    await store.updateQwen({ enabled: true, apiKey: '', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen3.8-max', timeoutMs: 60_000 }, 'admin-2')
    await expect(store.getEffectiveQwen()).resolves.toMatchObject({ apiKey: 'qwen-secret-key-123456', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen3.8-max' })
  })

  it('tests the selected model through the official chat endpoint without saving the draft', async () => {
    const filePath = await settingsPath()
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: 'OK' }, finish_reason: 'stop' }] }), { status: 200, headers: { 'content-type': 'application/json' } }))
    const store = new EncryptedFileApiSettingsStore(filePath, 'E'.repeat(40), { enabled: true, apiKey: 'environment-secret-123456', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen3.7-plus', timeoutMs: 45_000 }, fetchImpl)

    await expect(store.testQwen({ enabled: true, apiKey: '', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen3.7-plus', timeoutMs: 45_000 })).resolves.toMatchObject({ ok: true, provider: 'qwen', model: 'qwen3.7-plus' })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    const [url, init] = fetchImpl.mock.calls[0]!
    expect(String(url)).toBe('https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions')
    expect(init).toMatchObject({ method: 'POST', redirect: 'error' })
    expect((init?.headers as Record<string, string>).authorization).toBe('Bearer environment-secret-123456')
    expect(JSON.parse(String(init?.body))).toMatchObject({ model: 'qwen3.7-plus', enable_thinking: false, max_tokens: 8 })
    await expect(store.getStatus()).resolves.toMatchObject({ source: 'environment', updatedAt: null })
  })

  it('rejects non-official endpoints, missing keys, and unsupported models', async () => {
    const filePath = await settingsPath()
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify({ choices: [{ message: { content: 'OK' } }] }), { status: 200 }))
    const store = new EncryptedFileApiSettingsStore(filePath, 'E'.repeat(40), null, fetchImpl)
    const base = { enabled: true, apiKey: 'qwen-secret-key-123456', model: 'qwen3.7-plus', timeoutMs: 45_000 }
    await expect(store.updateQwen({ ...base, baseUrl: 'https://127.0.0.1' }, 'admin-1')).rejects.toThrow('千问官方 OpenAI 兼容 HTTPS')
    await expect(store.testQwen({ ...base, apiKey: '', baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1' })).rejects.toThrow('API Key')
    await expect(store.testQwen({ ...base, baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', model: 'qwen3-coder-plus' })).rejects.toThrow('支持视觉输入和结构化输出')
  })
})
