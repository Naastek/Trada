import { spawn } from 'node:child_process'
import { readFileSync } from 'node:fs'

const MAX_OUTPUT = 64 * 1024

async function waitSystemdJob(unit) {
  const expected = unit.endsWith('.service') ? unit : `${unit}.service`
  const deadline = Date.now() + 10000
  while (Date.now() < deadline) {
    const jobs = await runCommand('systemctl', ['list-jobs', '--no-legend', '--plain'], { timeoutMs: 3000 })
    if (!jobs.split(/\r?\n/).some((line) => line.split(/\s+/).includes(expected))) return
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error(`systemd job for ${unit} did not settle`)
}

/** Bounded command execution. Callers never pass secrets as argv or shell source. */
export async function runCommand(command, args = [], { timeoutMs = 30000, input, spawnProcess = spawn,
  maxOutputBytes = MAX_OUTPUT } = {}) {
  const child = spawnProcess(command, args, { stdio: ['pipe', 'pipe', 'pipe'], shell: false, detached: true })
  let stdout = Buffer.alloc(0)
  let stderr = Buffer.alloc(0)
  return await new Promise((resolve, reject) => {
    let reason = null
    let killTimer
    let spawnError
    const signalGroup = (signal) => {
      if (!Number.isSafeInteger(child.pid) || child.pid < 2) return
      try { process.kill(-child.pid, signal) }
      catch (error) { if (error.code !== 'ESRCH') reason = 'owned command group could not be terminated' }
    }
    const abort = (message) => {
      if (reason) return
      reason = message
      signalGroup('SIGTERM')
      killTimer = setTimeout(() => signalGroup('SIGKILL'), 1500)
    }
    const timer = setTimeout(() => abort('command timed out'), timeoutMs)
    child.stdout.on('data', (chunk) => {
      if (stdout.length + stderr.length + chunk.length > maxOutputBytes) abort('command output limit exceeded')
      else if (!reason) stdout = Buffer.concat([stdout, chunk])
    })
    child.stderr.on('data', (chunk) => {
      if (stdout.length + stderr.length + chunk.length > maxOutputBytes) abort('command output limit exceeded')
      else if (!reason) stderr = Buffer.concat([stderr, chunk])
    })
    child.once('error', (error) => { spawnError = error })
    child.once('close', (code) => { void (async () => {
      clearTimeout(timer)
      if (killTimer) clearTimeout(killTimer)
      if (reason) {
        signalGroup('SIGKILL')
        const deadline = Date.now() + 5000
        if (Number.isSafeInteger(child.pid) && child.pid > 1) {
          let gone = false
          while (Date.now() < deadline) {
            try { process.kill(-child.pid, 0) }
            catch (error) { if (error.code === 'ESRCH') { gone = true; break } throw error }
            await new Promise((resolve) => setTimeout(resolve, 100))
          }
          if (!gone) reason = 'owned command process group did not exit'
        }
      }
      if (command === 'systemctl' && ['start', 'stop', 'restart'].includes(args[0]) && args[1]) {
        try { await waitSystemdJob(args[1]) }
        catch (error) { reject(error); return }
      }
      if (spawnError) { reject(spawnError); return }
      if (reason) { reject(new Error(reason)); return }
      if (code !== 0) { reject(new Error(`${command} failed with status ${code}`)); return }
      resolve(stdout.toString('utf8'))
    })().catch(reject) })
    if (input === undefined) child.stdin.end()
    else child.stdin.end(input)
  })
}

export function parseStrictEnvironment(bytes, names) {
  const text = Buffer.isBuffer(bytes) ? bytes.toString('utf8') : String(bytes)
  const result = Object.create(null)
  for (const line of text.split(text.includes('\0') ? '\0' : /\r?\n/)) {
    if (!line || line.startsWith('#')) continue
    const split = line.indexOf('=')
    if (split < 1) throw new Error('invalid environment line')
    const key = line.slice(0, split)
    if (names.includes(key)) {
      if (Object.hasOwn(result, key)) throw new Error(`duplicate environment key ${key}`)
      result[key] = line.slice(split + 1)
    }
  }
  for (const key of names) if (!Object.hasOwn(result, key) || !result[key]) throw new Error(`missing environment key ${key}`)
  return result
}

export async function readLiveFolioCredentials({ command = runCommand, readFile = readFileSync } = {}) {
  const rawPid = (await command('systemctl', ['show', '-p', 'MainPID', '--value', 'trada-folio'])).trim()
  if (!/^[1-9][0-9]*$/.test(rawPid)) throw new Error('Folio has no live MainPID')
  const pid = Number(rawPid)
  if (!Number.isSafeInteger(pid)) throw new Error('invalid Folio MainPID')
  const names = ['FOLIO_FEISHU_APP_ID', 'FOLIO_FEISHU_APP_SECRET', 'FOLIO_FEISHU_EVENT_VERIFICATION_TOKEN', 'FOLIO_FEISHU_EVENT_ENCRYPT_KEY']
  const values = parseStrictEnvironment(readFile(`/proc/${pid}/environ`), names)
  const after = (await command('systemctl', ['show', '-p', 'MainPID', '--value', 'trada-folio'])).trim()
  if (after !== rawPid) throw new Error('Folio process changed during credential read')
  return Object.freeze({
    appId: values.FOLIO_FEISHU_APP_ID,
    appSecret: values.FOLIO_FEISHU_APP_SECRET,
    verificationToken: values.FOLIO_FEISHU_EVENT_VERIFICATION_TOKEN,
    encryptKey: values.FOLIO_FEISHU_EVENT_ENCRYPT_KEY,
  })
}

async function providerJson(url, { method = 'GET', body, token, fetcher = fetch } = {}) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 8000)
  try {
    const response = await fetcher(url, {
      method,
      headers: {
        ...(body ? { 'content-type': 'application/json' } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal,
      redirect: 'error',
    })
    if (!response.ok) throw new Error(`Feishu read-only API HTTP ${response.status}`)
    const text = await response.text()
    if (text.length > MAX_OUTPUT) throw new Error('Feishu response too large')
    const value = JSON.parse(text)
    if (value.code !== 0) throw new Error(`Feishu read-only API rejected request: code ${value.code}`)
    return value
  } finally { clearTimeout(timer) }
}

/** Native tenant read only: no approval or subscription API is called. */
export async function verifyNativeTenant(credentials, expected, { fetcher = fetch } = {}) {
  const token = await providerJson('https://open.feishu.cn/open-apis/auth/v3/tenant_access_token/internal', {
    method: 'POST', body: { app_id: credentials.appId, app_secret: credentials.appSecret }, fetcher,
  })
  if (typeof token.tenant_access_token !== 'string' || !token.tenant_access_token) throw new Error('Feishu tenant token missing')
  const tenant = await providerJson('https://open.feishu.cn/open-apis/tenant/v2/tenant/query', {
    token: token.tenant_access_token, fetcher,
  })
  const key = tenant.data?.tenant?.tenant_key
  const name = tenant.data?.tenant?.name
  if (key !== expected.tenantKey || name !== expected.tenantName || credentials.appId !== expected.appId) {
    throw new Error('Feishu native tenant identity differs from reviewed plan')
  }
  return { method: 'native-tenant-query', appId: credentials.appId, tenantKey: key,
    tenantName: name, verifiedAt: new Date().toISOString() }
}

export async function internalJson(origin, endpoint, token, { method = 'GET', body, fetcher = fetch } = {}) {
  if (!/^http:\/\/127\.0\.0\.1:[0-9]+$/.test(origin) || !endpoint.startsWith('/internal/feishu/')) {
    throw new Error('invalid fixed internal route')
  }
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 5000)
  try {
    const response = await fetcher(`${origin}${endpoint}`, {
      method,
      headers: { 'x-trada-internal-token': token, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      redirect: 'error', signal: controller.signal,
    })
    if (!response.ok) throw new Error(`internal route failed with HTTP ${response.status}`)
    const text = await response.text()
    if (text.length > MAX_OUTPUT) throw new Error('internal response too large')
    return JSON.parse(text)
  } finally { clearTimeout(timer) }
}
