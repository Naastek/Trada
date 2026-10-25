import { createCipheriv, createHash, randomBytes, randomUUID } from 'node:crypto'
import { readFileSync, realpathSync, lstatSync } from 'node:fs'
import path from 'node:path'
import { runCommand } from './feishu-unification-linux-commands.mjs'

const MAX_NGINX_DUMP = 2 * 1024 * 1024
const PASSAUTH_ENTRY = 'dist-server/server/index.js'

function processValue(pid, name, readFile) {
  return readFile(`/proc/${pid}/${name}`).toString('utf8')
}

function environment(pid, key, readFile) {
  const entries = processValue(pid, 'environ', readFile).split('\0').filter((line) => line.startsWith(`${key}=`))
  if (entries.length !== 1) throw new Error(`PassAuth process has missing or duplicate ${key}`)
  return entries[0].slice(key.length + 1)
}

function parentPid(pid, readFile) {
  const raw = processValue(pid, 'stat', readFile)
  const tail = raw.slice(raw.lastIndexOf(')') + 2).trim().split(/\s+/)
  const parent = Number(tail[1])
  if (!Number.isSafeInteger(parent) || parent < 0) throw new Error('invalid PassAuth process ancestry')
  return parent
}

function childOf(listener, main, readFile) {
  let cursor = listener
  for (let depth = 0; depth < 12 && cursor > 1; depth++) {
    if (cursor === main) return true
    cursor = parentPid(cursor, readFile)
  }
  return false
}

/** Bind the HTTP listener to the current SHA's backend entry, not just an active unit. */
export async function attestPassauthListener({ releaseRoot, ingressConfigPath, identityPath,
  command = runCommand, readFile = readFileSync, realpath = realpathSync } = {}) {
  const rawMain = (await command('systemctl', ['show', '-p', 'MainPID', '--value', 'passauth'])).trim()
  if (!/^[1-9][0-9]*$/.test(rawMain)) throw new Error('PassAuth MainPID unavailable')
  const main = Number(rawMain)
  const working = (await command('systemctl', ['show', '-p', 'WorkingDirectory', '--value', 'passauth'])).trim()
  const exec = (await command('systemctl', ['show', '-p', 'ExecStart', '--value', 'passauth'])).trim()
  if (working !== releaseRoot || !exec.includes('/usr/bin/npm --workspace ./backend/apps/platform run start')) {
    throw new Error('PassAuth systemd unit does not execute the current release')
  }
  const packageRoot = path.join(releaseRoot, 'backend/apps/platform')
  const entry = path.join(packageRoot, PASSAUTH_ENTRY)
  const entryStat = lstatSync(entry)
  if (!entryStat.isFile() || entryStat.isSymbolicLink() || entryStat.size === 0) throw new Error('PassAuth current backend entry is missing')
  const mainCwd = realpath(`/proc/${main}/cwd`)
  if (mainCwd !== releaseRoot && mainCwd !== packageRoot) throw new Error('PassAuth MainPID cwd differs from current release')
  const listen = await command('ss', ['-H', '-ltnp', 'sport = :5176'])
  const found = [...listen.matchAll(/pid=(\d+)/g)].map((match) => Number(match[1]))
  const listeners = [...new Set(found)]
  if (listeners.length !== 1 || !Number.isSafeInteger(listeners[0])) throw new Error('PassAuth listener PID is ambiguous')
  const listener = listeners[0]
  if (!childOf(listener, main, readFile)) throw new Error('PassAuth listener is not a child of the active service')
  const listenerCwd = realpath(`/proc/${listener}/cwd`)
  const arguments_ = processValue(listener, 'cmdline', readFile).split('\0').filter(Boolean)
  if (listenerCwd !== packageRoot || !arguments_.some((value) => value === PASSAUTH_ENTRY || value === entry)) {
    throw new Error('PassAuth listener is not the current backend dist entry')
  }
  for (const pid of new Set([main, listener])) {
    if (environment(pid, 'TRADA_FEISHU_IDENTITY_ENABLED', readFile) !== '1' ||
        environment(pid, 'FEISHU_IDENTITY_SQLITE_PATH', readFile) !== identityPath ||
        environment(pid, 'TRADA_FEISHU_INGRESS_CONFIG_PATH', readFile) !== ingressConfigPath) {
      throw new Error('PassAuth process environment differs from activated config')
    }
  }
  const afterMain = (await command('systemctl', ['show', '-p', 'MainPID', '--value', 'passauth'])).trim()
  if (afterMain !== rawMain) throw new Error('PassAuth restarted during process attestation')
  return { mainPid: main, listenerPid: listener, entry }
}

export function createSignedChallenge(credentials, tenantKey, { random = randomBytes, now = Date.now } = {}) {
  const challenge = randomUUID()
  const payload = JSON.stringify({ type: 'url_verification', token: credentials.verificationToken,
    challenge, app_id: credentials.appId, tenant_key: tenantKey })
  const iv = random(16)
  const cipher = createCipheriv('aes-256-cbc', createHash('sha256').update(credentials.encryptKey).digest(), iv)
  const encrypted = Buffer.concat([iv, cipher.update(payload, 'utf8'), cipher.final()]).toString('base64')
  const body = Buffer.from(JSON.stringify({ encrypt: encrypted }))
  const timestamp = String(Math.floor(now() / 1000))
  const nonce = random(16).toString('hex')
  const signature = createHash('sha256').update(timestamp).update(nonce).update(credentials.encryptKey).update(body).digest('hex')
  return { challenge, body, headers: { 'content-type': 'application/json',
    'x-lark-request-timestamp': timestamp, 'x-lark-request-nonce': nonce, 'x-lark-signature': signature } }
}

export async function proveChallenge(url, credentials, tenantKey, { fetcher = fetch } = {}) {
  const probe = createSignedChallenge(credentials, tenantKey)
  const response = await fetcher(url, { method: 'POST', headers: probe.headers, body: probe.body,
    redirect: 'error', signal: AbortSignal.timeout(5000) })
  if (response.status !== 200) throw new Error(`Feishu challenge route returned HTTP ${response.status}`)
  const contents = await response.text()
  if (contents.length > 4096) throw new Error('Feishu challenge response too large')
  let parsed
  try { parsed = JSON.parse(contents) } catch { throw new Error('Feishu challenge response is not JSON') }
  if (!parsed || Object.keys(parsed).sort().join(',') !== 'challenge' || parsed.challenge !== probe.challenge) {
    throw new Error('Feishu challenge reflection differs')
  }
  return { reflected: true }
}

export async function nginxDump({ command = runCommand } = {}) {
  return command('nginx', ['-T'], { timeoutMs: 10000, maxOutputBytes: MAX_NGINX_DUMP })
}

export function loadedNginxSiteMatches(dump, site, originalBytes, { realpath = realpathSync } = {}) {
  const marker = /^# configuration file (\/etc\/nginx\/[^\n:]+):\r?\n/gm
  const entries = [...dump.matchAll(marker)]
  const targets = []
  for (let index = 0; index < entries.length; index++) {
    const begin = entries[index].index + entries[index][0].length
    const end = entries[index + 1]?.index ?? dump.length
    const filename = entries[index][1]
    let resolved
    try { resolved = realpath(filename) } catch { continue }
    if (resolved === site) targets.push(dump.slice(begin, end))
  }
  if (targets.length !== 1) return false
  const source = originalBytes.toString('utf8')
  return targets[0] === source || targets[0] === `${source}\n`
}
