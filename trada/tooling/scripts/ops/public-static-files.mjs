import { accessSync, closeSync, constants, fchmodSync, fstatSync, lstatSync, openSync, readdirSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'

function entries(root) {
  if (!path.isAbsolute(root) || root === '/' || realpathSync(root) !== root || !lstatSync(root).isDirectory()) throw new Error('Public static root must be a real dedicated directory')
  const result = []
  function visit(file) {
    const stat = lstatSync(file)
    if (stat.isSymbolicLink() || (!stat.isDirectory() && (!stat.isFile() || stat.nlink !== 1))) throw new Error('Public static artifacts cannot contain links or special files')
    const name = path.basename(file)
    if (/^\.env(?:\.|$)|\.(?:sqlite|pem|key)$|\.test\.[cm]?[jt]sx?$/.test(name)) throw new Error('Non-public source or private file in static artifacts')
    result.push({ file, stat })
    if (stat.isDirectory()) for (const name of readdirSync(file).sort()) visit(path.join(file, name))
  }
  visit(root)
  return result
}
export function verifyPublicStatic(root) {
  const files = entries(root)
  for (const { file, stat } of files) {
    const required = stat.isDirectory() ? 0o005 : 0o004
    if ((stat.mode & required) !== required || (stat.mode & 0o002)) throw new Error('Public static artifact is unreadable or world-writable')
    accessSync(file, constants.R_OK | (stat.isDirectory() ? constants.X_OK : 0))
  }
  return { verified: true, entries: files.length }
}
export function preparePublicStatic(root) {
  // Preflight the entire owned stage before any chmod; never traverse a symlink
  // into a source checkout, private configuration, backend or data directory.
  const files = entries(root)
  for (const { file, stat } of files) {
    const fd = openSync(file, constants.O_RDONLY | constants.O_NOFOLLOW | (stat.isDirectory() ? constants.O_DIRECTORY : 0))
    try {
      const current = fstatSync(fd)
      if (current.ino !== stat.ino || current.dev !== stat.dev || current.nlink !== stat.nlink) throw new Error('Static artifact changed during preparation')
      fchmodSync(fd, stat.isDirectory() ? 0o755 : 0o644)
    } finally { closeSync(fd) }
  }
  return verifyPublicStatic(root)
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [mode, root, ...extra] = process.argv.slice(2)
    if (extra.length || !root || !['prepare', 'verify'].includes(mode)) throw new Error('Usage: public-static-files.mjs prepare|verify <owned-static-root>')
    console.log(JSON.stringify(mode === 'prepare' ? preparePublicStatic(root) : verifyPublicStatic(root)))
  } catch (error) { console.error(error.message); process.exitCode = 1 }
}
