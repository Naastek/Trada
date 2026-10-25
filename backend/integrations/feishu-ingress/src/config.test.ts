import { randomBytes } from 'node:crypto'
import { chmod, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import { realpathSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'

import { loadIngressConfig } from './config.js'

const roots: string[] = []
afterEach(async () => {
  for (const root of roots.splice(0)) await rm(root, { recursive: true, force: true })
})

function strong() { return randomBytes(32).toString('hex') }
function validJson() {
  return {
    schemaVersion: 1,
    organizations: [{
      orgAlias: 'guanghui', appId: 'cli_aa13f15511781bdf', tenantKey: 'tenant-guanghui',
      verificationToken: strong(), encryptKey: strong(),
    }],
  }
}
async function fixture(data: unknown = validJson()) {
  const root = await mkdtemp(path.join(realpathSync(os.tmpdir()), 'trada-feishu-ingress-config-'))
  roots.push(root)
  const filename = path.join(root, 'ingress.json')
  await writeFile(filename, `${JSON.stringify(data)}\n`, { mode: 0o600 })
  await chmod(filename, 0o600)
  return { root, filename, env: { TRADA_FEISHU_INGRESS_CONFIG_PATH: filename, TRADA_INTERNAL_TOKEN: strong() } }
}

describe('private ingress configuration', () => {
  it('does not mount by default and loads only minimal organization event credentials', async () => {
    expect(loadIngressConfig({})).toBeNull()
    const { filename, env } = await fixture()
    const loaded = loadIngressConfig(env)
    expect(loaded?.organizations).toHaveLength(1)
    expect(loaded?.organizations[0]).toMatchObject({ orgAlias: 'guanghui', appId: 'cli_aa13f15511781bdf' })
    expect(await readFile(filename, 'utf8')).not.toContain('approvalCode')
  })

  it('rejects relative paths, symlinks, loose file/parent permissions and weak keys', async () => {
    const { root, filename, env } = await fixture()
    expect(() => loadIngressConfig({ ...env, TRADA_FEISHU_INGRESS_CONFIG_PATH: 'relative.json' })).toThrow(/normalized and absolute/)
    const link = path.join(root, 'link.json')
    await symlink(filename, link)
    expect(() => loadIngressConfig({ ...env, TRADA_FEISHU_INGRESS_CONFIG_PATH: link })).toThrow(/owner, type, size or permissions/)
    await chmod(filename, 0o644)
    expect(() => loadIngressConfig(env)).toThrow(/permissions are unsafe/)
    await chmod(filename, 0o600)
    await chmod(root, 0o770)
    expect(() => loadIngressConfig(env)).toThrow(/parent owner or permissions/)
    await chmod(root, 0o700)
    const weak = validJson()
    weak.organizations[0].encryptKey = 'change-me'
    await writeFile(filename, JSON.stringify(weak), { mode: 0o600 })
    expect(() => loadIngressConfig(env)).toThrow(/empty, oversized or a placeholder/)
    await writeFile(filename, JSON.stringify(validJson()), { mode: 0o600 })
    expect(() => loadIngressConfig({ ...env, TRADA_INTERNAL_TOKEN: 'placeholder' })).toThrow(/weak or a placeholder/)
    expect(() => loadIngressConfig({ ...env, TRADA_FEISHU_INGRESS_CONFIG_PATH: '' })).toThrow(/normalized and absolute/)
  })

  it('accepts provider-compatible 26-character values without weakening the internal token', async () => {
    const data = validJson()
    data.organizations[0].verificationToken = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
    data.organizations[0].encryptKey = 'abcdefghijklmnopqrstuvwxyz'
    const { filename, env } = await fixture(data)
    expect(loadIngressConfig(env)?.organizations[0]).toMatchObject({
      verificationToken: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ', encryptKey: 'abcdefghijklmnopqrstuvwxyz',
    })
    expect(() => loadIngressConfig({ ...env, TRADA_INTERNAL_TOKEN: 'short-token' })).toThrow(/weak or a placeholder/)

    data.organizations[0].verificationToken = ''
    await writeFile(filename, JSON.stringify(data), { mode: 0o600 })
    expect(() => loadIngressConfig(env)).toThrow(/empty, oversized or a placeholder/)
    data.organizations[0].verificationToken = 'x'
    await writeFile(filename, JSON.stringify(data), { mode: 0o600 })
    expect(() => loadIngressConfig(env)).toThrow(/Verification Token is too weak/)
    data.organizations[0].verificationToken = 'A'.repeat(513)
    await writeFile(filename, JSON.stringify(data), { mode: 0o600 })
    expect(() => loadIngressConfig(env)).toThrow(/empty, oversized or a placeholder/)
    data.organizations[0].verificationToken = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ'
    data.organizations[0].encryptKey = 'B'.repeat(513)
    await writeFile(filename, JSON.stringify(data), { mode: 0o600 })
    expect(() => loadIngressConfig(env)).toThrow(/empty, oversized or a placeholder/)
  })

  it('rejects short Encrypt Keys while accepting a 26-character provider value', async () => {
    const data = validJson()
    data.organizations[0].encryptKey = 'x'
    const { filename, env } = await fixture(data)
    expect(() => loadIngressConfig(env)).toThrow(/Encrypt Key is too weak/)
    data.organizations[0].encryptKey = 'abcdefghijklmno'
    await writeFile(filename, JSON.stringify(data), { mode: 0o600 })
    expect(() => loadIngressConfig(env)).toThrow(/Encrypt Key is too weak/)
    data.organizations[0].encryptKey = 'abcdefghijklmnopqrstuvwxyz'
    await writeFile(filename, JSON.stringify(data), { mode: 0o600 })
    expect(loadIngressConfig(env)?.organizations[0].encryptKey).toBe('abcdefghijklmnopqrstuvwxyz')
  })

  it('rejects business routing fields in the secret file and duplicate identities', async () => {
    const extra = validJson() as ReturnType<typeof validJson> & { approvalCode?: string }
    extra.approvalCode = 'forbidden-persistent-business-route'
    const first = await fixture(extra)
    expect(() => loadIngressConfig(first.env)).toThrow(/unexpected or missing fields/)

    const duplicate = validJson()
    duplicate.organizations.push({ ...duplicate.organizations[0], orgAlias: 'shanghai' })
    const second = await fixture(duplicate)
    expect(() => loadIngressConfig(second.env)).toThrow(/duplicated/)
  })
})
