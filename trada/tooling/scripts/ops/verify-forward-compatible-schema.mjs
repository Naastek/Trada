#!/usr/bin/env node
import { pathToFileURL } from 'node:url'
import { verifyForwardCompatibleSqliteSchema } from './forward-schema-sqlite.mjs'
import { verifyFolioConsumerReadiness } from './forward-schema-folio.mjs'
import { verifyStokaMigrations, verifyPostgresMigrations } from './forward-schema-stoka.mjs'

export function verifyForwardCompatibleSchema(previousRoot, releaseRoot) {
  if (!previousRoot || !releaseRoot) {
    throw new Error('Forward-compatible schema gate requires previous and release roots')
  }
  const additions = [
    ...verifyForwardCompatibleSqliteSchema(previousRoot, releaseRoot).additions,
    ...verifyStokaMigrations(previousRoot, releaseRoot),
    ...verifyPostgresMigrations(previousRoot, releaseRoot, 'richer'),
    ...verifyFolioConsumerReadiness(previousRoot, releaseRoot),
  ]
  return {
    compatibility: 'forward-only-additive',
    additions,
  }
}

function main() {
  const [previousRoot, releaseRoot, ...extra] = process.argv.slice(2)
  if (!previousRoot || !releaseRoot || extra.length > 0) {
    throw new Error('Usage: verify-forward-compatible-schema.mjs <previous-root> <release-root>')
  }
  console.log(JSON.stringify(verifyForwardCompatibleSchema(previousRoot, releaseRoot), null, 2))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    main()
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error))
    process.exitCode = 1
  }
}

export { verifyForwardCompatibleSqliteSchema } from './forward-schema-sqlite.mjs'
