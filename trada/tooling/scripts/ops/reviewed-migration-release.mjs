// A receipt is an explicit review of exact inputs, never permission to bypass
// compatibility analysis. The same proof is rebuilt locally and under flock.
import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { validateInventory } from './frontend-release-plan.mjs'
import { inventoryDigest } from './reviewed-full-receipt.mjs'

const blob = value => createHash('sha1').update(`blob ${value.length}\0`).update(value).digest('hex')
const runtimeFile = file => !/\.(?:md|mdx)$/i.test(file) && !/(?:\.(?:test|spec)\.[cm]?[jt]sx?$|(?:^|\/)tests?\/)/.test(file)
const materialized = file => /^(?:backend\/apps\/|packages\/|trada\/foundation\/)/.test(file) && !/(?:^|\/)(?:node_modules|dist|dist-server)\//.test(file) && /(?:\.[cm]?[jt]sx?|\.sql|\.json|\/Dockerfile)$/.test(file)
const fail = message => { throw new Error(`Reviewed migration: ${message}`) }

export function migrationReviewInputs(baseline, candidate, manifest) {
  return [...new Set([...Object.keys(baseline.files), ...Object.keys(candidate.files)])].sort()
    .filter(file => baseline.files[file] !== candidate.files[file]
      && manifest.apps.some(app => app.runtimeEnabled && file.startsWith(`${app.backend.workspace}/`)))
}

// Read only exact regular-file Git blobs. Check every parent as well, so a
// retained directory symlink cannot redirect the source proof to private data.
export function retainedBlobReader(roots) {
  return (file, entry) => {
    for (const root of roots) {
      try {
        const rootStat = lstatSync(root)
        if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) continue
        let current = root
        for (const part of file.split('/').slice(0, -1)) {
          current = path.join(current, part)
          const stat = lstatSync(current)
          if (!stat.isDirectory() || stat.isSymbolicLink()) throw new Error('not a regular directory')
        }
        const target = path.join(root, file), stat = lstatSync(target)
        if (!stat.isFile() || stat.isSymbolicLink()) continue
        const bytes = readFileSync(target)
        if (entry === `${(stat.mode & 0o111) ? '100755' : '100644'}:${blob(bytes)}`) return bytes
      } catch { /* Try the next immutable source root. */ }
    }
    fail(`effective source bytes unavailable or drifted: ${file}`)
  }
}

export function withMigrationSourceTrees(baselineValue, candidateValue, readers, callback) {
  const baseline = validateInventory(baselineValue), candidate = validateInventory(candidateValue)
  const temporary = mkdtempSync(path.join(tmpdir(), 'trada-reviewed-migration-'))
  try {
    const roots = ['previous', 'candidate'].map(name => path.join(temporary, name))
    for (const [index, inventory] of [baseline, candidate].entries()) {
      mkdirSync(roots[index])
      for (const [file, entry] of Object.entries(inventory.files)) {
        if (!materialized(file) || !runtimeFile(file)) continue
        if (!/^100(?:644|755):[a-f0-9]{40}$/.test(entry)) fail(`non-regular source: ${file}`)
        const bytes = readers[index](file, entry)
        if (blob(bytes) !== entry.split(':')[1]) fail(`source blob differs: ${file}`)
        const target = path.join(roots[index], file)
        mkdirSync(path.dirname(target), { recursive: true })
        writeFileSync(target, bytes)
      }
    }
    return callback(...roots)
  } finally { rmSync(temporary, { recursive: true, force: true }) }
}

export function createMigrationReviewedReceipt(runtimeCommit, baselineValue, candidateValue, manifest, reviewedPaths, readers, typescriptRoot) {
  const baseline = validateInventory(baselineValue), candidate = validateInventory(candidateValue)
  if (!/^[a-f0-9]{40}$/.test(runtimeCommit) || !Array.isArray(reviewedPaths) || new Set(reviewedPaths).size !== reviewedPaths.length) fail('invalid review identity or inputs')
  const paths = migrationReviewInputs(baseline, candidate, manifest)
  if (JSON.stringify(reviewedPaths.slice().sort()) !== JSON.stringify(paths)) fail('review must explicitly include every changed backend runtime input')
  for (const file of paths) for (const [index, inventory] of [baseline, candidate].entries()) {
    const entry = inventory.files[file]
    if (!entry) continue
    if (!/^100(?:644|755):[a-f0-9]{40}$/.test(entry) || blob(readers[index](file, entry)) !== entry.split(':')[1]) fail(`reviewed input bytes unavailable or drifted: ${file}`)
  }
  const proof = withMigrationSourceTrees(baseline, candidate, readers, (previousRoot, candidateRoot) => {
    const result = spawnSync(process.execPath, ['--no-warnings', '--experimental-loader', fileURLToPath(new URL('./reviewed-migration-loader.mjs', import.meta.url)), fileURLToPath(new URL('./verify-forward-compatible-schema.mjs', import.meta.url)), previousRoot, candidateRoot], {
      encoding: 'utf8', maxBuffer: 32 * 1024 * 1024,
      timeout: 30_000,
      env: { ...process.env, TRADA_SCHEMA_TYPESCRIPT_ROOT: typescriptRoot || '' },
    })
    if (result.error || result.status !== 0) fail(String(result.error?.message || result.stderr || `analysis exited ${result.status}`).trim())
    return JSON.parse(result.stdout)
  })
  return { schemaVersion: 3, purpose: 'forward-migration', runtimeCommit, candidateCommit: candidate.commit, effectiveSourceSha256: inventoryDigest(baseline), candidateSourceSha256: inventoryDigest(candidate), inputs: paths.map(file => ({ path: file, before: baseline.files[file] ?? null, after: candidate.files[file] ?? null })), proof }
}

export function validateMigrationReviewedReceipt(receipt, runtimeCommit, baseline, candidate, manifest, readers, typescriptRoot) {
  if (receipt?.schemaVersion !== 3 || receipt?.purpose !== 'forward-migration' || !Array.isArray(receipt.inputs)) fail('invalid receipt purpose')
  const expected = createMigrationReviewedReceipt(runtimeCommit, baseline, candidate, manifest, receipt.inputs.map(input => input?.path), readers, typescriptRoot)
  if (JSON.stringify(receipt) !== JSON.stringify(expected)) fail('receipt does not match current production, candidate and migration proof')
  return expected.inputs.map(input => input.path)
}

