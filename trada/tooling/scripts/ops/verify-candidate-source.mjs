import { createHash } from 'node:crypto'
import { lstatSync, readFileSync, readlinkSync } from 'node:fs'
import path from 'node:path'
import { validateInventory } from './frontend-release-plan.mjs'
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
const excludedFromTransfer = sourcePath => {
  const parts = sourcePath.split('/')
  return parts.slice(0, -1).some(part => part === 'node_modules' || part === 'dist' || part === 'dist-server')
    || parts.some(part => part === '.env' || part.startsWith('.env.') || /\.(?:tsbuildinfo|log|sqlite|sqlite3|db|db-shm|db-wal)$/.test(part))
    || /^(?:\.private|\.codex-local|\.superpowers|coverage|tmp|output|outputs|\.playwright-cli|data|backups|uploads)\//.test(sourcePath)
    || /^apps\/[^/]+\/(?:coverage|data)\//.test(sourcePath)
}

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
