import { createHash } from 'node:crypto'
import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const DEFAULT_REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..')

const FORBIDDEN_TRACKED_FILE_PATTERNS = [
  { rule: 'repo-no-env-production', test: (file) => /(?:^|\/)\.env\.production(?:\.|$)/i.test(file) },
  { rule: 'repo-no-private-key', test: (file) => /(?:^|\/)(?:id_rsa|id_ed25519)(?:\.|$)|\.(?:pem|key|p12|pfx)$/i.test(file) },
  { rule: 'repo-no-sqlite-binary', test: (file) => /\.(?:sqlite|sqlite3|db)$/i.test(file) },
]

const DOCS_NO_PLAN_REPORT_PATTERN = /^docs\/(?:architecture|domain|ui)\/.*-(?:plan|diagnosis|report)\.md$/i

const TEXT_SCAN_EXTENSIONS = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.json', '.md', '.mdx',
  '.yml', '.yaml', '.sh', '.conf', '.env', '.example', '.sql', '.html', '.css', '.txt',
])

const PUBLIC_IPV4_SKIP_FILES = new Set([
  'package-lock.json',
  'trada/design-system/catalog.json',
])

// Matches dotted-quad IPv4 candidates bounded by non-digit/non-dot characters.
const IPV4_CANDIDATE_PATTERN = /(?<![\d.])(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?![\d.])/g
// Skip clear version/UA/OID prefixes immediately before the dotted quad.
const VERSION_OR_OID_CONTEXT = /(?:v|version[\s:=["']*|chrome\/|safari\/|firefox\/|edge\/|mozilla\/|webkit\/|applewebkit\/|oid[\s:=["']*|urn:oid:|schema[\s:=["']*)$/i

export function isNonPublicOrReservedIpv4(octets) {
  const [a, b, c] = octets
  if (octets.some((n) => n < 0 || n > 255)) return true
  if (a === 0 || a === 10 || a === 127) return true
  if (a === 100 && b >= 64 && b <= 127) return true // CGNAT RFC6598
  if (a === 169 && b === 254) return true // link-local
  if (a === 172 && b >= 16 && b <= 31) return true // RFC1918
  if (a === 192 && b === 168) return true // RFC1918
  if (a === 192 && b === 0 && c === 2) return true // RFC5737 TEST-NET-1
  if (a === 198 && b === 51 && c === 100) return true // RFC5737 TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return true // RFC5737 TEST-NET-3
  if (a === 198 && (b === 18 || b === 19)) return true // RFC2544 benchmark
  if (a >= 224) return true // multicast / reserved / broadcast (255.255.255.x)
  // Standard protocol/DNS well-known constants (e.g., 1.1.1.1 / 8.8.8.8) are not server IPs
  if ((a === 1 && b === 1 && c === 1) || (a === 8 && b === 8 && (c === 8 || c === 4))) return true
  return false
}

export function findHardcodedPublicIpv4(source) {
  const findings = []
  const lines = String(source || '').split(/\r?\n/)
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i]
    for (const match of line.matchAll(IPV4_CANDIDATE_PATTERN)) {
      const octets = [match[1], match[2], match[3], match[4]].map((part) => Number.parseInt(part, 10))
      if (isNonPublicOrReservedIpv4(octets)) continue
      const prefix = line.slice(Math.max(0, match.index - 24), match.index)
      if (VERSION_OR_OID_CONTEXT.test(prefix)) continue
      findings.push({ line: i + 1, ip: match[0] })
    }
  }
  return findings
}

export function findNonViteFrontendEnvVars(source) {
  const invalid = []
  for (const [idx, rawLine] of String(source || '').split(/\r?\n/).entries()) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#')) continue
    const match = /^(?:export\s+)?([A-Z][A-Z0-9_]*)=/.exec(line)
    if (!match) continue
    const key = match[1]
    if (!key.startsWith('VITE_')) {
      invalid.push({ line: idx + 1, key })
    }
  }
  return invalid
}

function listTrackedFiles(repoRoot, explicitTrackedFiles) {
  if (Array.isArray(explicitTrackedFiles)) return explicitTrackedFiles
  const out = execFileSync('git', ['ls-files', '-z'], { cwd: repoRoot, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024 })
  return out.split('\0').filter(Boolean)
}

export function evaluateArchitectureGuards({
  repoRoot = DEFAULT_REPO_ROOT,
  trackedFiles,
  drizzleBaselinePath = 'trada/tooling/scripts/drizzle-baseline-hashes.json',
} = {}) {
  const files = listTrackedFiles(repoRoot, trackedFiles)
  const violations = []

  for (const file of files) {
    // 1. Forbidden tracked sensitive files (.env.production, private keys, sqlite)
    for (const check of FORBIDDEN_TRACKED_FILE_PATTERNS) {
      if (check.test(file)) {
        violations.push({ file, rule: check.rule, detail: 'forbidden sensitive/runtime file tracked in git' })
      }
    }

    // 2. docs/{architecture,domain,ui}/ must not contain -(plan|diagnosis|report).md
    if (DOCS_NO_PLAN_REPORT_PATTERN.test(file)) {
      violations.push({
        file,
        rule: 'docs-no-plan-or-report',
        detail: 'historical plans/diagnoses/reports must not be committed under docs/{architecture,domain,ui}/',
      })
    }

    const fullPath = path.join(repoRoot, file)
    if (!existsSync(fullPath)) continue

    // 3. frontend/**/.env* may only declare VITE_* variables
    if (/^frontend\/.+\/\.env(?:\.|$)/i.test(file) || /^frontend\/\.env(?:\.|$)/i.test(file)) {
      const content = readFileSync(fullPath, 'utf8')
      for (const bad of findNonViteFrontendEnvVars(content)) {
        violations.push({
          file,
          rule: 'frontend-env-vite-prefix-only',
          detail: `line ${bad.line}: non-VITE_ variable "${bad.key}"`,
        })
      }
    }

    // 4. Hardcoded public IPv4 literals in tracked text files (skip tests, lockfiles, binaries)
    if (
      !PUBLIC_IPV4_SKIP_FILES.has(file) &&
      !/(?:\.(?:test|spec)\.[cm]?[jt]sx?$)|\/(?:test|tests|__tests__|fixtures)\//i.test(file)
    ) {
      const ext = path.extname(file).toLowerCase()
      const base = path.basename(file)
      if (TEXT_SCAN_EXTENSIONS.has(ext) || base.startsWith('.env')) {
        const content = readFileSync(fullPath, 'utf8')
        for (const hit of findHardcodedPublicIpv4(content)) {
          violations.push({
            file,
            rule: 'repo-no-hardcoded-public-ip',
            detail: `line ${hit.line}: hardcoded public IPv4 literal ${hit.ip}`,
          })
        }
      }
    }
  }

  // 5. Historical Drizzle migration immutability guard (M6)
  const baselineFullPath = path.join(repoRoot, drizzleBaselinePath)
  if (existsSync(baselineFullPath)) {
    const baseline = JSON.parse(readFileSync(baselineFullPath, 'utf8'))
    const baselineFiles = baseline?.files ?? {}
    for (const [sqlPath, expectedHash] of Object.entries(baselineFiles)) {
      const fullPath = path.join(repoRoot, sqlPath)
      if (!existsSync(fullPath)) {
        violations.push({
          file: sqlPath,
          rule: 'drizzle-migration-immutable',
          detail: 'historical baseline drizzle SQL migration was deleted',
        })
        continue
      }
      const actualHash = createHash('sha256').update(readFileSync(fullPath)).digest('hex')
      if (actualHash !== expectedHash) {
        violations.push({
          file: sqlPath,
          rule: 'drizzle-migration-immutable',
          detail: 'historical baseline drizzle SQL migration was modified; add a new numbered migration instead',
        })
      }
    }
  }

  return {
    ok: violations.length === 0,
    checkedFiles: files.length,
    violations,
  }
}
