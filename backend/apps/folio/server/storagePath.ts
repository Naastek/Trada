import { existsSync } from 'node:fs'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

export function resolveFolioPackageRoot(moduleUrl: string = import.meta.url): string {
  let dir = dirname(fileURLToPath(moduleUrl))
  for (let depth = 0; depth < 4; depth += 1) {
    if (existsSync(join(dir, 'package.json'))) return dir
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return process.cwd()
}

export function resolveFolioStorageDir(
  env: NodeJS.ProcessEnv = process.env,
  moduleUrl: string = import.meta.url,
): string {
  const rawStorageDir = env.FOLIO_STORAGE_DIR?.trim() || env.STORAGE_DIR?.trim() || 'data/files'
  if (isAbsolute(rawStorageDir)) return rawStorageDir
  return resolve(resolveFolioPackageRoot(moduleUrl), rawStorageDir)
}
