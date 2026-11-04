import { execFileSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { lstat, readFile } from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

export const FILE_SIZE_LIMIT = 1000
export const BASELINE_PATH = 'trada/tooling/file-size-baseline.json'
const sourceExtensions = new Set(['.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.css', '.scss', '.sql'])

export function isSizeCheckedFile(file) {
  return /^(?:(frontend|backend)\/|trada\/tooling\/scripts\/|trada\/design-system\/)/.test(file) && sourceExtensions.has(path.posix.extname(file))
}

// Count a final unterminated line, but not a phantom line after the last newline.
export function countPhysicalLines(source) {
  if (!source) return 0
  const lines = source.split(/\r\n|\n|\r/)
  return lines.length - (lines.at(-1) === '' ? 1 : 0)
}

export function validateBaseline(baseline) {
  if (baseline?.version !== 1 || baseline.limit !== FILE_SIZE_LIMIT ||
      !baseline.files || typeof baseline.files !== 'object' || Array.isArray(baseline.files)) {
    throw new Error('Invalid file-size baseline: expected version 1, limit 1000 and files object')
  }
  for (const [file, lines] of Object.entries(baseline.files)) {
    if (!isSizeCheckedFile(file) || file.includes('\\') || file.split('/').some(part => !part || part === '.' || part === '..') ||
        !Number.isSafeInteger(lines) || lines <= FILE_SIZE_LIMIT) {
      throw new Error(`Invalid file-size baseline entry: ${file}`)
    }
  }
  return baseline
}

export function evaluateFileSizes(counts, baseline, previousCeilings) {
  validateBaseline(baseline)
  const violations = []
  for (const [file, ceiling] of Object.entries(baseline.files)) {
    if (!Object.hasOwn(previousCeilings, file) || ceiling > previousCeilings[file]) {
      violations.push(`${file}: baseline cannot add an oversized file or increase its allowance`)
    }
    const actual = counts[file]
    if (actual === undefined || actual <= FILE_SIZE_LIMIT) {
      violations.push(`${file}: remove the retired baseline entry`)
    } else if (actual < ceiling) {
      violations.push(`${file}: lower the baseline from ${ceiling} to ${actual}`)
    }
  }
  for (const [file, lines] of Object.entries(counts)) {
    const ceiling = baseline.files[file] ?? FILE_SIZE_LIMIT
    if (lines > ceiling) violations.push(`${file}: ${lines} lines exceeds ${ceiling} by ${lines - ceiling}`)
  }
  return { ok: violations.length === 0, scannedFiles: Object.keys(counts).length, oversizedFiles: Object.keys(baseline.files).length, violations }
}

function git(root, args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, stdio: ['ignore', 'pipe', 'pipe'] })
}

async function previousCeilings(root, base, baseline) {
  if (typeof base !== 'string' || !base.trim() || /^0+$/.test(base)) throw new Error('A nonempty existing file-size base commit is required')
  const commit = git(root, ['rev-parse', '--verify', '--end-of-options', `${base}^{commit}`]).trim()
  const hasBaseline = git(root, ['ls-tree', '--name-only', commit, '--', BASELINE_PATH]).trim()
  const ceilings = hasBaseline ? validateBaseline(JSON.parse(git(root, ['show', `${commit}:${BASELINE_PATH}`]))).files : {}
  // First adoption of each entry requires an already oversized base source.
  const tracked = new Set(git(root, ['ls-tree', '-r', '--name-only', '-z', commit, '--', 'frontend', 'backend', 'trada/tooling/scripts', 'trada/design-system']).split('\0').filter(Boolean))
  for (const file of Object.keys(baseline.files)) {
    if (!Object.hasOwn(ceilings, file) && tracked.has(file)) {
      const lines = countPhysicalLines(git(root, ['show', `${commit}:${file}`]))
      if (lines > FILE_SIZE_LIMIT) ceilings[file] = lines
    }
  }
  return ceilings
}

async function auditedHistoryCeilings(root) {
  if (git(root, ['rev-parse', '--is-shallow-repository']).trim() === 'true') throw new Error('Full history is required to audit file-size allowances')
  const commits = git(root, ['rev-list', '--full-history', 'HEAD', '--', BASELINE_PATH]).trim().split('\n').filter(Boolean)
  for (const commit of commits) {
    const baseline = validateBaseline(JSON.parse(git(root, ['show', `${commit}:${BASELINE_PATH}`])))
    const parents = git(root, ['show', '-s', '--format=%P', commit]).trim().split(' ').filter(Boolean)
    if (!parents.length && Object.keys(baseline.files).length) throw new Error('Initial oversized allowances require a prior source baseline')
    // A merge can adopt the already audited policy from its other parent. A
    // parent on which the gate did not exist is not a second policy baseline.
    const policyParents = parents.filter(parent => git(root, ['ls-tree', '--name-only', parent, '--', BASELINE_PATH]).trim())
    for (const parent of policyParents.length ? policyParents : parents) {
      const previous = await previousCeilings(root, parent, baseline)
      for (const [file, ceiling] of Object.entries(baseline.files)) {
        if (!Object.hasOwn(previous, file) || ceiling > previous[file]) throw new Error(`Historical file-size allowance was added or increased: ${file}`)
      }
    }
  }
  return validateBaseline(JSON.parse(git(root, ['show', `HEAD:${BASELINE_PATH}`]))).files
}

export async function checkFileSizes({ root = fileURLToPath(new URL('../../../', import.meta.url)), base = process.env.TRADA_FILE_SIZE_BASE ?? 'HEAD', auditHistory = false } = {}) {
  const baseline = validateBaseline(JSON.parse(await readFile(path.join(root, BASELINE_PATH), 'utf8')))
  const files = [...new Set(git(root, ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', 'frontend', 'backend', 'trada/tooling/scripts', 'trada/design-system']).split('\0').filter(isSizeCheckedFile))].sort()
  const counts = {}
  for (const file of files) {
    let stat
    try { stat = await lstat(path.join(root, file)) } catch (error) {
      if (error.code === 'ENOENT') continue // Uncommitted deletion; its baseline must also be removed.
      throw error
    }
    if (!stat.isFile()) throw new Error(`Expected a regular source file: ${file}`)
    counts[file] = countPhysicalLines(await readFile(path.join(root, file), 'utf8'))
  }
  return evaluateFileSizes(counts, baseline, await (auditHistory ? auditedHistoryCeilings(root) : previousCeilings(root, base, baseline)))
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const args = process.argv.slice(2)
    if (args.length !== 0 && !(args.length === 1 && args[0] === '--history') && (args.length !== 2 || args[0] !== '--base')) throw new Error('Usage: check-file-size.mjs [--base <commit> | --history]')
    const report = await checkFileSizes(args[0] === '--history' ? { auditHistory: true } : args.length ? { base: args[1] } : {})
    console.log(`File-size check: ${report.ok ? 'ok' : 'violations found'}; ${report.scannedFiles} files, ${report.oversizedFiles} existing exceptions, new-file limit ${FILE_SIZE_LIMIT}`)
    for (const violation of report.violations) console.error(`- ${violation}`)
    if (!report.ok) process.exitCode = 1
  } catch (error) {
    console.error(`File-size check failed: ${error.message}`)
    process.exitCode = 1
  }
}
