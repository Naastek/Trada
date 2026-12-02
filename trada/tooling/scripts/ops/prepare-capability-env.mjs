import { lstatSync, readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { parseEnvFile } from './deploy-plan.mjs'
import { writePrivateFileAtomic } from '../../account-erasure/backup-integrity.mjs'
export function prepareCapabilityEnv(source, destination) {
  const stat = lstatSync(source)
  if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || (stat.mode & 0o077)) throw new Error('PassAuth environment must be a private regular file')
  const token = parseEnvFile(readFileSync(source, 'utf8')).TRADA_INTERNAL_TOKEN
  if (!token || token.length < 32 || !/^[A-Za-z0-9_+=/.-]+$/.test(token) || /change|example|placeholder|default/i.test(token)) throw new Error('A strong environment-safe internal token is required')
  const contents = `TRADA_INTERNAL_TOKEN=${token}\n`
  try {
    const existing = lstatSync(destination)
    if (!existing.isFile() || existing.isSymbolicLink() || existing.nlink !== 1 || (existing.mode & 0o077) || readFileSync(destination, 'utf8') !== contents) throw new Error('Capability environment differs; explicit credential reconciliation is required')
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    writePrivateFileAtomic(destination, contents)
  }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try { if (process.argv.length !== 4) throw new Error('usage: prepare-capability-env.mjs <passauth-env> <capability-env>'); prepareCapabilityEnv(process.argv[2], process.argv[3]) }
  catch (error) { process.stderr.write(`${error.message}\n`); process.exitCode = 1 }
}
