#!/usr/bin/env node

import { spawnSync } from 'node:child_process'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'

const testDirectory = new URL('./', import.meta.url)
const testPaths = readdirSync(testDirectory)
  .filter((name) => /^delete-auth-user.*\.test\.mjs$/.test(name))
  .sort()
  .map((name) => fileURLToPath(new URL(name, testDirectory)))
if (testPaths.length === 0) throw new Error('No delete-auth test files found.')
const expensesCrashPhases = [
  'before-journal-publish',
  'journal-prepared',
  'file-linked',
  'files-quarantined',
  'db-committed',
  'quarantine-file-cleaned',
  'after-journal-slot-write',
  'after-terminal-capture',
  'after-control-capture',
  'before-terminal-operation-capture',
  'after-terminal-operation-capture',
]

const groups = [
  {
    name: 'core erasure',
    pattern: /^(?:purges |freezes |apply freezes |accepts |treats |non-Expenses |delete-auth |account deletion |account erasure |refuses |aborts |keeps |Calculator |Label |retries |handles |every |cross-App |checkpoint |Stoka |backs up |account-erasure |terminal marker |SQLite |shared Stoka |private |stable )/,
  },
  {
    name: 'Expenses base recovery',
    isolateTests: true,
    pattern: /^Expenses (?!persistent quarantine journal|restore duplicate capture|restores a partial legacy|control capture|journal exchange|operation-directory capture|never deletes FOREIGN installed|rejects a declared terminal basename)/,
  },
  {
    name: 'Expenses crash recovery',
    pattern: /^Expenses persistent quarantine journal/,
    variants: expensesCrashPhases.map((phase) => ({
      label: phase,
      env: { TRADA_EXPENSES_CRASH_PHASE: phase },
    })),
  },
  {
    name: 'Expenses terminal recovery',
    pattern: /^Expenses (?:restore duplicate capture|restores a partial legacy|control capture|journal exchange|operation-directory capture|never deletes FOREIGN installed|rejects a declared terminal basename)/,
  },
  {
    name: 'embedded deployment and cutover',
    pattern: /^(?:deploy |Nginx |required cutover |cutover |PassAuth required cutover |PassAuth cutover )/,
  },
]

const testFiles = testPaths.map((path) => {
  const source = readFileSync(path, 'utf8')
  return {
    path,
    declarations: [...source.matchAll(/^test\(/gm)].length,
    names: [...source.matchAll(/^test\('([^']+)'/gm)].map((match) => match[1]),
  }
})
const declarations = testFiles.reduce((total, file) => total + file.declarations, 0)
const names = testFiles.flatMap((file) => file.names)

if (names.length !== declarations) {
  throw new Error(
    `Delete-auth test partitioning only supports top-level test('name') declarations; found ${declarations} declarations but parsed ${names.length} names.`,
  )
}

const duplicatedNames = [...new Set(names.filter((name, index) => names.indexOf(name) !== index))]
if (duplicatedNames.length) {
  throw new Error(`Delete-auth test names must be unique across files; duplicated: ${duplicatedNames.join(', ')}.`)
}

for (const name of names) {
  const matchedGroups = groups.filter((group) => group.pattern.test(name))
  if (matchedGroups.length !== 1) {
    throw new Error(
      `Delete-auth test ${JSON.stringify(name)} must match exactly one process group; matched ${matchedGroups.map((group) => group.name).join(', ') || 'none'}.`,
    )
  }
}

const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')

for (const group of groups) {
  const variants = group.isolateTests
    ? names
      .filter((name) => group.pattern.test(name))
      .map((name) => ({ label: name, env: {}, pattern: `^${escapeRegex(name)}$` }))
    : group.variants ?? [{ label: group.name, env: {} }]
  for (const variant of variants) {
    const pattern = new RegExp(variant.pattern ?? group.pattern.source)
    const matchingPaths = testFiles.filter((file) => file.names.some((name) => pattern.test(name))).map((file) => file.path)
    // node --test with no path arguments discovers the whole repository; never run an empty group.
    if (matchingPaths.length === 0) {
      throw new Error(`Delete-auth process group ${group.name} (${variant.label}) matched no test files.`)
    }
    const result = spawnSync(process.execPath, [
      '--test',
      '--test-concurrency=1',
      `--test-name-pattern=${variant.pattern ?? group.pattern.source}`,
      ...matchingPaths,
    ], {
      cwd: process.cwd(),
      env: { ...process.env, ...variant.env },
      stdio: 'inherit',
    })

    if (result.error) throw result.error
    if (result.status !== 0) {
      console.error(`Delete-auth process group ${group.name} (${variant.label}) failed.`)
      process.exit(result.status ?? 1)
    }
  }
}
