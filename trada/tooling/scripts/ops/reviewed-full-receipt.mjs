import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, readlinkSync } from 'node:fs'
import path from 'node:path'
import { validateInventory } from './frontend-release-plan.mjs'

const sha = value => createHash('sha256').update(value).digest('hex')
const allowed = path => path === 'trada/README.md' || path === 'trada/tooling/file-size-baseline.json' || /^packages\/[^/]+\/README\.md$/.test(path)
// Match deploy-production.sh's rsync exclusions; these archived files never
// arrive in the candidate and therefore cannot be validated on the host.
const excludedFromTransfer = sourcePath => {
  const parts = sourcePath.split('/')
  return parts.slice(0, -1).some(part => part === 'node_modules' || part === 'dist' || part === 'dist-server')
    || parts.some(part => part === '.env' || part.startsWith('.env.') || /\.(?:tsbuildinfo|log|sqlite|sqlite3|db|db-shm|db-wal)$/.test(part))
    || /^(?:\.private|\.codex-local|\.superpowers|coverage|tmp|output|outputs|\.playwright-cli|data|backups|uploads)\//.test(sourcePath)
    || /^apps\/[^/]+\/(?:coverage|data)\//.test(sourcePath)
}

export function inventoryDigest(value) {
  const inventory = validateInventory(value)
  return sha(JSON.stringify({ schemaVersion: inventory.schemaVersion, commit: inventory.commit, nginxHash: inventory.nginxHash, files: Object.fromEntries(Object.entries(inventory.files).sort(([a], [b]) => a.localeCompare(b))) }))
}

function createReceipt(runtimeCommit, baselineValue, candidateValue, reviewedPaths, primary = false) {
  const baseline = validateInventory(baselineValue)
  const candidate = validateInventory(candidateValue)
  if (!/^[a-f0-9]{40}$/.test(runtimeCommit) || !Array.isArray(reviewedPaths) || new Set(reviewedPaths).size !== reviewedPaths.length) throw new Error('Invalid reviewed release identity')
  const inputs = reviewedPaths.slice().sort().map(path => {
    if (!(primary ? ['backend/apps/folio/.env.example', 'trada/tooling/file-size-baseline.json'].includes(path) : allowed(path)) || baseline.files[path] === candidate.files[path]) throw new Error(`Invalid reviewed non-runtime path: ${path}`)
    if (baseline.files[path]?.startsWith('120000:') || candidate.files[path]?.startsWith('120000:')) throw new Error(`Reviewed path is a symbolic link: ${path}`)
    return { path, before: baseline.files[path] ?? null, after: candidate.files[path] ?? null }
  })
  return { schemaVersion: primary ? 2 : 1, ...(primary ? { purpose: 'folio-primary' } : {}), runtimeCommit, candidateCommit: candidate.commit, effectiveSourceSha256: inventoryDigest(baseline), candidateSourceSha256: inventoryDigest(candidate), inputs }
}

export function createReviewedReceipt(runtimeCommit, baseline, candidate, reviewedPaths) {
  return createReceipt(runtimeCommit, baseline, candidate, reviewedPaths)
}
export function createPrimaryReviewedReceipt(runtimeCommit, baseline, candidate, reviewedPaths) {
  return createReceipt(runtimeCommit, baseline, candidate, reviewedPaths, true)
}

export function validateReviewedReceipt(receipt, runtimeCommit, baseline, candidate) {
  const primary = receipt?.schemaVersion === 2 && receipt?.purpose === 'folio-primary'
  const keys = primary ? 'candidateCommit,candidateSourceSha256,effectiveSourceSha256,inputs,purpose,runtimeCommit,schemaVersion' : 'candidateCommit,candidateSourceSha256,effectiveSourceSha256,inputs,runtimeCommit,schemaVersion'
  if (!receipt || typeof receipt !== 'object' || Array.isArray(receipt) || Object.keys(receipt).sort().join(',') !== keys || (!primary && receipt.schemaVersion !== 1) || !Array.isArray(receipt.inputs)) throw new Error('Invalid reviewed release receipt')
  const expected = createReceipt(runtimeCommit, baseline, candidate, receipt.inputs.map(input => input?.path), primary)
  if (JSON.stringify(receipt) !== JSON.stringify(expected)) throw new Error('Reviewed release receipt does not match current production and candidate')
  return expected.inputs.map(input => input.path)
}

export function readReviewedReceipt(file) {
  const stat = lstatSync(file)
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size > 100000) throw new Error('Invalid reviewed release receipt file')
  return JSON.parse(readFileSync(file, 'utf8'))
}

// The deploy launcher substitutes its separately reviewed Nginx config into the
// archived tree, so that one path is checked against nginxHash rather than Git.
export function verifyCandidateFiles(root, value) {
  const inventory = validateInventory(value)
  for (const [sourcePath, entry] of Object.entries(inventory.files)) {
    if (excludedFromTransfer(sourcePath)) continue
    let current = root
    const parts = sourcePath.split('/')
    for (const part of parts.slice(0, -1)) {
      current = path.join(current, part)
      const stat = lstatSync(current)
      if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error(`Invalid candidate directory: ${sourcePath}`)
    }
    const file = path.join(current, parts.at(-1))
    const stat = lstatSync(file)
    if (sourcePath === 'docs/ops/nginx-trada-dual-app.conf') {
      if (!stat.isFile() || `sha256:${sha(readFileSync(file))}` !== inventory.nginxHash) throw new Error('Candidate Nginx config differs from its inventory')
      continue
    }
    const [mode, expected] = entry.split(':')
    const bytes = mode === '120000' ? (stat.isSymbolicLink() ? Buffer.from(readlinkSync(file)) : null) : (stat.isFile() && !stat.isSymbolicLink() ? readFileSync(file) : null)
    if (!bytes || (mode !== '120000' && ((stat.mode & 0o111) !== 0) !== (mode === '100755'))) throw new Error(`Candidate file type or mode differs: ${sourcePath}`)
    const actual = createHash('sha1').update(`blob ${bytes.length}\0`).update(bytes).digest('hex')
    if (actual !== expected) throw new Error(`Candidate file differs from inventory: ${sourcePath}`)
  }
}
