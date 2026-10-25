import { existsSync, lstatSync, readFileSync, realpathSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { inspectFeishuIdentityStorage } from './feishu-identity-storage.mjs'
import { readJournal, releaseIdentity } from './folio-read-model-cutover.mjs'
import { LINUX_PATHS } from './feishu-unification-linux-fs.mjs'
import { runCommand } from './feishu-unification-linux-commands.mjs'

const APPS = ['passauth', 'seal', 'expenses']
const FLAG = 'TRADA_FEISHU_IDENTITY_ENABLED'

export function environmentValue(filename, key) {
  const stat = lstatSync(filename)
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.mode & 0o022) throw new Error('unsafe service environment file')
  const lines = readFileSync(filename, 'utf8').split(/\r?\n/)
  const values = lines.filter((line) => line.trim() && !line.trim().startsWith('#'))
    .filter((line) => line.startsWith(`${key}=`) || line.startsWith(`export ${key}=`))
  if (values.length > 1) throw new Error(`duplicate ${key} in service environment`)
  if (!values.length) return undefined
  let value = values[0].slice(values[0].indexOf('=') + 1).trim()
  if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1)
  return value
}

export async function serviceMainPid(name, command = runCommand) {
  const active = await command('systemctl', ['is-active', name])
  if (active.trim() !== 'active') throw new Error(`${name} is not active`)
  const pid = (await command('systemctl', ['show', '-p', 'MainPID', '--value', name])).trim()
  if (!/^[1-9][0-9]*$/.test(pid)) throw new Error(`${name} MainPID is unavailable`)
  return pid
}

export async function runtimeFlag(name, { command = runCommand, readFile = readFileSync } = {}) {
  const pid = await serviceMainPid(name, command)
  const env = readFile(`/proc/${pid}/environ`).toString('utf8').split('\0')
  const flags = env.filter((line) => line.startsWith(`${FLAG}=`))
  if (flags.length > 1) throw new Error(`${name} has duplicate runtime identity flags`)
  const again = (await command('systemctl', ['show', '-p', 'MainPID', '--value', name])).trim()
  if (again !== pid) throw new Error(`${name} restarted during runtime attestation`)
  return flags[0]?.slice(FLAG.length + 1) ?? '0'
}

async function probeHealth(app, paths, fetcher) {
  const port = { passauth: 5176, seal: 8792, expenses: 8794 }[app]
  const endpoint = app === 'passauth' ? '/api/auth/me' : '/internal/platform/health'
  const headers = app === 'passauth' ? {} : {
    'x-trada-internal-token': environmentValue(paths.env.passauth, 'TRADA_INTERNAL_TOKEN'),
  }
  if (app !== 'passauth' && !headers['x-trada-internal-token']) throw new Error('internal token missing from PassAuth environment')
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 5000)
  try {
    const response = await fetcher(`http://127.0.0.1:${port}${endpoint}`, { headers, signal: controller.signal, redirect: 'error' })
    if (response.status !== 200) throw new Error(`${app} health endpoint did not meet expected status`)
    if (app === 'passauth') {
      const body = await response.json()
      if (body?.account !== null) throw new Error('PassAuth anonymous health probe returned an account')
    }
    return true
  } finally { clearTimeout(timer) }
}

export async function attestLinuxSnapshot({ paths = LINUX_PATHS, command = runCommand, readFile = readFileSync, fetcher = fetch } = {}) {
  const currentStat = lstatSync(paths.current)
  if (!currentStat.isSymbolicLink()) throw new Error('current release is not a symlink')
  const currentRoot = realpathSync(paths.current)
  if (!currentRoot.startsWith(`${path.join(paths.deploy, 'releases')}/`)) throw new Error('current release escaped releases root')
  const release = releaseIdentity(currentRoot)
  if (!existsSync(path.join(currentRoot, '.trada-force-full'))) throw new Error('current release is not an explicit full release')
  const journal = readJournal('/var/lib/trada-folio-cutover/pending.json')
  if (journal.phase !== 'active' || journal.releasePath !== currentRoot || journal.commit !== release.commit) {
    throw new Error('Folio read-model journal is not active at current release')
  }
  const folioPid = await serviceMainPid('trada-folio', command)
  const folioEnv = readFile(`/proc/${folioPid}/environ`).toString('utf8').split('\0')
  const folioTokens = folioEnv.filter((line) => line.startsWith('TRADA_INTERNAL_TOKEN='))
  const expectedToken = environmentValue(paths.env.passauth, 'TRADA_INTERNAL_TOKEN')
  if (folioTokens.length !== 1 || !expectedToken || folioTokens[0].slice('TRADA_INTERNAL_TOKEN='.length) !== expectedToken) {
    throw new Error('Folio authenticated probe token differs from PassAuth')
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 5000)
  try {
    const response = await fetcher('http://127.0.0.1:8797/internal/read-model/status', {
      headers: { 'x-trada-internal-token': expectedToken }, redirect: 'error', signal: controller.signal,
    })
    if (response.status !== 200 || (await response.json())?.ready !== true) throw new Error('Folio read-model runtime is not ready')
  } finally { clearTimeout(timer) }
  const serviceUid = Number((await command('id', ['-u', 'ubuntu'])).trim())
  if (!Number.isSafeInteger(serviceUid) || serviceUid < 1) throw new Error('invalid service UID')
  const flags = {}
  for (const app of APPS) {
    const env = environmentValue(paths.env[app], FLAG) ?? '0'
    const runtime = await runtimeFlag(app, { command, readFile })
    const healthy = await probeHealth(app, paths, fetcher)
    flags[app] = { env, runtime, healthy }
  }
  const identity = inspectFeishuIdentityStorage({
    enabled: false, passauthSqlitePath: paths.db.passauth, expectedUid: serviceUid,
  })
  const lifecycleLock = path.join(path.dirname(paths.db.passauth), '.feishu-identity-lifecycle.lock')
  const pending = existsSync(paths.pendingRoot) && readdirSync(paths.pendingRoot).some((name) => {
    const entry = path.join(paths.pendingRoot, name)
    return lstatSync(entry).isDirectory() || lstatSync(entry).isSymbolicLink()
  })
  const releaseAfter = releaseIdentity(realpathSync(paths.current))
  if (releaseAfter.root !== release.root || releaseAfter.commit !== release.commit) throw new Error('current release changed during attestation')
  return {
    activeCurrent: { sha: release.commit, kind: 'full', complete: true },
    folioJournal: { sha: journal.commit, phase: journal.phase, healthy: true },
    identity: { storageState: identity.state, lifecycleLockAbsent: !existsSync(lifecycleLock), flags },
    pending,
  }
}
