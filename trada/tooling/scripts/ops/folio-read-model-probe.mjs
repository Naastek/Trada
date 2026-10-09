import { execFileSync } from 'node:child_process'
import { lstatSync, readFileSync } from 'node:fs'
import { timingSafeEqual } from 'node:crypto'
import { isAbsolute } from 'node:path'
import { pathToFileURL } from 'node:url'

const fail = () => { throw new Error('Folio internal probe configuration is missing, duplicated, weak or inconsistent') }
export function readProbeToken(filename) {
  if (!isAbsolute(filename)) fail()
  const stat = lstatSync(filename)
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1) fail()
  const contents = readFileSync(filename, 'utf8')
  if ((contents.match(/^\s*(?:export\s+)?TRADA_INTERNAL_TOKEN\s*=/gm) ?? []).length !== 1) fail()
  let token
  try {
    token = execFileSync('bash', ['-c', 'set -euo pipefail; unset TRADA_INTERNAL_TOKEN; source "$1"; printf %s "${TRADA_INTERNAL_TOKEN:-}"', 'probe', filename], {
      env: { PATH: process.env.PATH }, timeout: 5000, maxBuffer: 4096, stdio: ['ignore', 'pipe', 'pipe'],
    }).toString().trim()
  } catch { fail() }
  if (token.length < 32 || token.length > 512 || /[\s\x00-\x1f]/.test(token) || /example|placeholder|change.?me|synthetic|default/i.test(token)) fail()
  return token
}
export function verifyProbeTokens(platformEnv, folioEnv) {
  const left = Buffer.from(readProbeToken(platformEnv)), right = Buffer.from(readProbeToken(folioEnv))
  if (left.length !== right.length || !timingSafeEqual(left, right)) fail()
  return { verified: true, credentialWritten: false }
}
export async function waitForReadiness(token, seconds = 180, { url = 'http://127.0.0.1:8797/internal/read-model/status', fetcher = fetch } = {}) {
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 600) throw new Error('Invalid readiness deadline')
  const deadline = performance.now() + seconds * 1000
  while (performance.now() < deadline) {
    const remaining = Math.max(1, Math.ceil(deadline - performance.now()))
    try {
      const response = await fetcher(url, { headers: { 'x-trada-internal-token': token }, redirect: 'error', signal: AbortSignal.timeout(Math.min(5000, remaining)) })
      if (response.ok && (await response.json()).ready === true && performance.now() <= deadline) return { ready: true }
    } catch { /* Retry within the same bounded deadline; never print credential-bearing requests. */ }
    const pause = Math.min(1000, deadline - performance.now())
    if (pause > 0) await new Promise(resolve => setTimeout(resolve, pause))
  }
  throw new Error('Folio authenticated readiness deadline exceeded; retain maintenance')
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [mode, first, second, ...extra] = process.argv.slice(2)
    if (extra.length || !first || !second || !['preflight', 'wait'].includes(mode)) throw new Error('Invalid probe command')
    console.log(JSON.stringify(mode === 'preflight' ? verifyProbeTokens(first, second) : await waitForReadiness(readProbeToken(first), Number(second))))
  } catch { console.error('Folio internal probe failed; check private configuration or authenticated readiness without opening traffic'); process.exitCode = 1 }
}
