import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { normalizeSql } from './forward-schema-sql.mjs'

export function migrationFiles(root, database = 'stoka') {
  const directory = path.join(root, `backend/apps/${database}/drizzle`)
  if (!existsSync(directory)) {
    throw new Error(`Forward-compatible schema gate is missing ${database === 'stoka' ? 'Stoka' : 'Richer'} migrations`)
  }
  return new Map(
    readdirSync(directory)
      .filter((filename) => /^\d+_.+\.sql$/.test(filename))
      .sort()
      .map((filename) => [filename, readFileSync(path.join(directory, filename), 'utf8')]),
  )
}

export function stokaStatements(source) {
  return source
    .replaceAll('--> statement-breakpoint', '')
    .split(';')
    .map(normalizeSql)
    .filter(Boolean)
}

export function sqlIdentifierAfter(statement, prefix) {
  const match = new RegExp(`^${prefix}\\s+(?:public\\.)?(?:"([^"]+)"|([a-z_][a-z0-9_]*))(?=\\s|\\(|$)`).exec(statement)
  return match?.[1] ?? match?.[2] ?? null
}

export function hasTopLevelSqlComma(statement) {
  let quote = null
  let depth = 0
  for (let index = 0; index < statement.length; index += 1) {
    const character = statement[index]
    if (quote) {
      if (character === quote) {
        if (statement[index + 1] === quote) index += 1
        else quote = null
      }
    } else if (character === '"' || character === "'") quote = character
    else if (character === '(') depth += 1
    else if (character === ')') depth -= 1
    else if (character === ',' && depth === 0) return true
    if (depth < 0) return true
  }
  return quote !== null || depth !== 0
}

export function allowedAdditiveStoka(statement, newlyCreatedTables) {
  if (/^create\s+table\s+/.test(statement)) return true

  if (/^create\s+unique\s+index\s+/.test(statement)) {
    const table = sqlIdentifierAfter(statement.replace(/^create\s+unique\s+index\s+\S+\s+on\s+/, 'on '), 'on')
    return Boolean(table && newlyCreatedTables.has(table))
  }
  if (/^create\s+index\s+/.test(statement)) return true

  if (/^alter\s+table\s+/.test(statement)) {
    if (hasTopLevelSqlComma(statement)) return false
    const table = sqlIdentifierAfter(statement, 'alter\\s+table')
    const action = statement.replace(/^alter\s+table\s+(?:public\.)?(?:"[^"]+"|[a-z_][a-z0-9_]*)\s+/, '')
    if (/^add\s+constraint\s+/.test(action)) {
      return Boolean(table && newlyCreatedTables.has(table))
    }
    if (/^add\s+column\s+/.test(action)) {
      return !/\snot\s+null(?:\s|$)/.test(statement) || /\sdefault\s+/.test(statement)
    }
  }
  return false
}

export function verifyPostgresMigrations(previousRoot, releaseRoot, database) {
  const label = database === 'stoka' ? 'Stoka' : 'Richer'
  const previous = migrationFiles(previousRoot, database)
  const release = migrationFiles(releaseRoot, database)
  const added = []

  for (const [filename, contents] of previous) {
    if (!release.has(filename)) {
      throw new Error(`Forward-only ${label} schema removed an applied migration: ${filename}`)
    }
    if (release.get(filename) !== contents) {
      throw new Error(`Forward-only ${label} schema rewrote an applied migration: ${filename}`)
    }
  }

  const previousTables = new Set([...previous.values()].flatMap((contents) => stokaStatements(contents)
    .filter((statement) => /^create\s+table\s+/.test(statement))
    .map((statement) => sqlIdentifierAfter(statement, 'create\\s+table(?:\\s+if\\s+not\\s+exists)?'))
    .filter(Boolean)))
  const newlyCreatedTables = new Set()
  const newlyAddedConstraints = new Set()

  for (const [filename, contents] of release) {
    if (previous.has(filename)) continue
    const statements = stokaStatements(contents)
    if (statements.length === 0) {
      throw new Error(`Forward-only ${label} migration is empty: ${filename}`)
    }
    for (const statement of statements) {
      if (/^create\s+table\s+/.test(statement)) {
        const table = sqlIdentifierAfter(statement, 'create\\s+table(?:\\s+if\\s+not\\s+exists)?')
        if (table && !previousTables.has(table)) newlyCreatedTables.add(table)
      }
      const table = sqlIdentifierAfter(statement, 'alter\\s+table')
      const addedConstraint = /\sadd\s+constraint\s+(?:"([^"]+)"|([a-z_][a-z0-9_]*))\s/.exec(statement)
      const droppedConstraint = /^alter\s+table\s+(?:public\.)?(?:"[^"]+"|[a-z_][a-z0-9_]*)\s+drop\s+constraint\s+(?:"([^"]+)"|([a-z_][a-z0-9_]*))$/.exec(statement)
      const droppedKey = droppedConstraint && JSON.stringify([table, droppedConstraint[1] ?? droppedConstraint[2]])
      // Stoka migration admission: a later pending migration may refine a table
      // created earlier in this same release. Only a constraint explicitly added
      // to that new table in this batch can be removed; no CASCADE or old-table
      // changes. This eligibility ends once the migration enters previousRoot.
      const removesUnreleasedConstraint = Boolean(table && newlyCreatedTables.has(table)
        && droppedKey && newlyAddedConstraints.has(droppedKey))
      if (!allowedAdditiveStoka(statement, newlyCreatedTables) && !removesUnreleasedConstraint) {
        throw new Error(`Forward-only ${label} migration contains destructive or unsafe SQL in ${filename}: ${statement}`)
      }
      if (table && newlyCreatedTables.has(table) && addedConstraint) {
        newlyAddedConstraints.add(JSON.stringify([table, addedConstraint[1] ?? addedConstraint[2]]))
      }
      if (removesUnreleasedConstraint) newlyAddedConstraints.delete(droppedKey)
      added.push({ database, filename, statement })
    }
  }
  return added
}

export function verifyStokaMigrations(previousRoot, releaseRoot) {
  return verifyPostgresMigrations(previousRoot, releaseRoot, 'stoka')
}
