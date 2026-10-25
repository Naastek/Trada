import { existsSync, lstatSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { inspectFeishuIdentityStorage } from './feishu-identity-storage.mjs'
import { verifyFeishuIdentityDatabase } from './feishu-identity-storage.mjs'
import { runCommand } from './feishu-unification-linux-commands.mjs'
import { environmentValue, runtimeFlag, serviceMainPid } from './feishu-unification-linux-state.mjs'
import { LINUX_PATHS } from './feishu-unification-linux-fs.mjs'
import { attestPassauthListener, proveChallenge } from './feishu-unification-linux-proof.mjs'

const ORDER = ['seal', 'expenses', 'passauth']

async function healthJson(fetcher, url, headers = {}) {
  const response = await fetcher(url, { headers, redirect: 'error', signal: AbortSignal.timeout(5000) })
  if (response.status !== 200) throw new Error('local service health route failed')
  return response.json()
}

async function waitHealth(action, label, timeoutMs = 30000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try { return await action() }
    catch { await new Promise((resolve) => setTimeout(resolve, 500)) }
  }
  throw new Error(`${label} health deadline exceeded`)
}

export async function stopAndProveServices(requested, { command = runCommand } = {}) {
  if (JSON.stringify(requested) !== JSON.stringify(ORDER)) throw new Error('service stop order differs')
  for (const name of requested) {
    await command('systemctl', ['stop', name], { timeoutMs: 60000 })
    const active = (await command('systemctl', ['show', '-p', 'ActiveState', '--value', name])).trim()
    const pid = (await command('systemctl', ['show', '-p', 'MainPID', '--value', name])).trim()
    if (active !== 'inactive' || pid !== '0') throw new Error(`${name} still has a writer process`)
  }
  return { stopped: [...requested], writersDrained: true }
}

export async function serviceUidGid(command = runCommand) {
  const uid = Number((await command('id', ['-u', 'ubuntu'])).trim())
  const gid = Number((await command('id', ['-g', 'ubuntu'])).trim())
  if (!Number.isSafeInteger(uid) || uid < 1 || !Number.isSafeInteger(gid) || gid < 1) throw new Error('invalid service owner')
  return { uid, gid }
}

export async function bootstrapDisabledIdentity({ releaseRoot, paths = LINUX_PATHS, command = runCommand }) {
  const script = `${releaseRoot}/trada/tooling/scripts/ops/bootstrap-feishu-identity.mjs`
  const source = lstatSync(script)
  if (!source.isFile() || source.isSymbolicLink()) throw new Error('identity bootstrap helper is unsafe')
  const response = await command('runuser', ['-u', 'ubuntu', '--', '/usr/bin/node', script,
    '--passauth-sqlite', paths.db.passauth, '--confirm-create-empty-identity-store'], { timeoutMs: 60000 })
  const result = JSON.parse(response)
  const owner = await serviceUidGid(command)
  const storage = inspectFeishuIdentityStorage({ enabled: false, passauthSqlitePath: paths.db.passauth, expectedUid: owner.uid })
  if (result.state !== 'disabled-existing' || storage.state !== 'disabled-existing' ||
      !result.created || !result.initializationMarker ||
      existsSync(path.join(path.dirname(paths.db.passauth), '.feishu-identity-lifecycle.lock'))) {
    throw new Error('identity bootstrap result or released lifecycle lock differs')
  }
  return { state: storage.state, markerVerified: true, ownerVerified: true,
    ranAsServiceOwner: true, helperReleasedOwnLock: true }
}

export async function startDisabledServices({ paths = LINUX_PATHS, command = runCommand, fetcher = fetch }) {
  for (const name of ['passauth', 'seal', 'expenses']) {
    if ((environmentValue(paths.env[name], 'TRADA_FEISHU_IDENTITY_ENABLED') ?? '0') !== '0') {
      throw new Error(`${name} disabled env flag changed`)
    }
    await command('systemctl', ['start', name], { timeoutMs: 60000 })
    await serviceMainPid(name, command)
    if (await runtimeFlag(name, { command }) !== '0') throw new Error(`${name} runtime identity flag is enabled early`)
    if (name === 'passauth') {
      await waitHealth(async () => {
        const passauth = await healthJson(fetcher, 'http://127.0.0.1:5176/api/auth/me')
        if (passauth?.account !== null) throw new Error('PassAuth disabled health failed')
      }, 'PassAuth disabled')
    }
  }
  const token = environmentValue(paths.env.passauth, 'TRADA_INTERNAL_TOKEN')
  if (!token) throw new Error('internal token unavailable')
  for (const [name, port] of [['seal', 8792], ['expenses', 8794]]) {
    await waitHealth(async () => {
      const response = await healthJson(fetcher, `http://127.0.0.1:${port}/internal/platform/health`,
        { 'x-trada-internal-token': token })
      if (response?.ok !== true) throw new Error(`${name} disabled health failed`)
    }, `${name} disabled`)
  }
  return { actualFlag: '0', passauthHealthy: true, sealHealthy: true, expensesHealthy: true }
}

export async function startEnabledPassauth({ paths = LINUX_PATHS, command = runCommand, fetcher = fetch,
  releaseRoot, credentials, tenantKey, orgAlias, processProof = attestPassauthListener, challengeProof = proveChallenge }) {
  if (environmentValue(paths.env.passauth, 'TRADA_FEISHU_IDENTITY_ENABLED') !== '1' ||
      environmentValue(paths.env.passauth, 'FEISHU_IDENTITY_SQLITE_PATH') !== paths.db.identity ||
      environmentValue(paths.env.passauth, 'TRADA_FEISHU_INGRESS_CONFIG_PATH') !== paths.ingress) {
    throw new Error('PassAuth enabled environment differs')
  }
  await command('systemctl', ['start', 'passauth'], { timeoutMs: 60000 })
  await serviceMainPid('passauth', command)
  if (await runtimeFlag('passauth', { command }) !== '1') throw new Error('PassAuth actual flag is disabled')
  const owner = await serviceUidGid(command)
  const storage = inspectFeishuIdentityStorage({ enabled: true, passauthSqlitePath: paths.db.passauth,
    sqlitePath: paths.db.identity, expectedUid: owner.uid })
  verifyFeishuIdentityDatabase(storage.path)
  const ingress = lstatSync(paths.ingress)
  if (!ingress.isFile() || ingress.isSymbolicLink() || ingress.uid !== owner.uid || (ingress.mode & 0o777) !== 0o600) {
    throw new Error('PassAuth ingress private config missing')
  }
  const raw = JSON.parse(readFileSync(paths.ingress, 'utf8'))
  if (raw?.schemaVersion !== 1 || !Array.isArray(raw.organizations) || raw.organizations.length !== 1) {
    throw new Error('PassAuth ingress private config invalid')
  }
  await waitHealth(async () => {
    const response = await healthJson(fetcher, 'http://127.0.0.1:5176/api/auth/me')
    if (response?.account !== null) throw new Error('PassAuth enabled health failed')
  }, 'PassAuth enabled')
  if (!credentials?.appId || !credentials?.verificationToken || !credentials?.encryptKey ||
      !tenantKey || !/^[a-z][a-z0-9-]{1,63}$/.test(orgAlias ?? '')) {
    throw new Error('PassAuth ingress challenge inputs are missing')
  }
  const binding = { releaseRoot, ingressConfigPath: paths.ingress, identityPath: paths.db.identity, command }
  const before = await processProof(binding)
  await challengeProof(`http://127.0.0.1:5176/api/passauth/integrations/feishu/events/${orgAlias}`,
    credentials, tenantKey, { fetcher })
  const after = await processProof(binding)
  if (before.mainPid !== after.mainPid || before.listenerPid !== after.listenerPid || before.entry !== after.entry) {
    throw new Error('PassAuth process changed during ingress challenge')
  }
  return { healthy: true, actualFlag: '1', identitySchemaValid: true, ingressLoaded: true }
}

export async function startEnabledConsumers({ paths = LINUX_PATHS, command = runCommand, fetcher = fetch }) {
  const token = environmentValue(paths.env.passauth, 'TRADA_INTERNAL_TOKEN')
  if (!token) throw new Error('internal token unavailable')
  for (const [name, port] of [['seal', 8792], ['expenses', 8794]]) {
    if (environmentValue(paths.env[name], 'TRADA_FEISHU_IDENTITY_ENABLED') !== '1') throw new Error(`${name} enabled env flag differs`)
    await command('systemctl', ['start', name], { timeoutMs: 60000 })
    await serviceMainPid(name, command)
    if (await runtimeFlag(name, { command }) !== '1') throw new Error(`${name} actual flag is disabled`)
    await waitHealth(async () => {
      const response = await healthJson(fetcher, `http://127.0.0.1:${port}/internal/platform/health`,
        { 'x-trada-internal-token': token })
      if (response?.ok !== true) throw new Error(`${name} enabled health failed`)
    }, `${name} enabled`)
  }
  return { sealHealthy: true, expensesHealthy: true, sealActualFlag: '1', expensesActualFlag: '1' }
}
