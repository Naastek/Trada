#!/usr/bin/env node

import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { sharedBackendSchemaRootsForApp } from '../path-ownership.mjs'

const APP_WORKSPACES = Object.freeze({
  formdesk: 'backend/apps/formdesk',
  stoka: 'backend/apps/stoka',
  seal: 'backend/apps/seal',
  expenses: 'backend/apps/expenses',
  richer: 'backend/apps/richer',
  calculator: 'backend/apps/calculator',
  folio: 'backend/apps/folio',
  label: 'backend/apps/label',
  buttercheck: 'backend/apps/buttercheck',
  pacta: 'backend/apps/pacta',
})

const SCHEMA_NAME = /(?:migrat|seed|schema|ddl|ensure(?:column|table|index)|applyschema|(?:init|initialize|bootstrap).*(?:db|database))/i
const DDL = /\b(?:create\s+(?:table|index|view|trigger)|alter\s+table|drop\s+(?:table|index|view|trigger)|truncate\s+table|reindex\b|vacuum\b|pragma\s+(?:user_version|journal_mode|foreign_keys))\b/i

function fail(message) {
  throw new Error(`App release schema guard: ${message}`)
}

function verifiedRoot(root, label) {
  if (typeof root !== 'string' || !path.isAbsolute(root)) fail(`${label} must be an absolute path`)
  let stat
  try { stat = lstatSync(root) } catch { fail(`${label} is unavailable: ${root}`) }
  if (!stat.isDirectory() || stat.isSymbolicLink() || realpathSync(root) !== path.resolve(root)) {
    fail(`${label} must be a real non-symlink directory`)
  }
  return path.resolve(root)
}

function loadTypeScript(previousRoot) {
  const attempts = [
    createRequire(path.join(previousRoot, 'package.json')),
    createRequire(import.meta.url),
  ]
  for (const require of attempts) {
    try { return require('typescript') } catch (error) {
      if (error?.code !== 'MODULE_NOT_FOUND') throw error
    }
  }
  fail('typescript is unavailable from the previous release or controller installation')
}

function runtimeTypeScriptFiles(directory) {
  const files = []
  function visit(current) {
    for (const entry of readdirSync(current, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const absolute = path.join(current, entry.name)
      if (entry.isSymbolicLink()) fail(`runtime source contains a symbolic link: ${absolute}`)
      if (entry.isDirectory()) {
        if (!['test', 'tests', '__tests__', '__mocks__', '__snapshots__'].includes(entry.name)) visit(absolute)
      } else if (entry.isFile() && /\.[cm]?[jt]sx?$/.test(entry.name) && !/\.(?:test|spec)\.[cm]?[jt]sx?$/.test(entry.name)) {
        files.push(absolute)
      }
    }
  }
  visit(directory)
  return files
}

function resolveRelativeModule(fromFile, specifier, knownFiles) {
  if (!specifier.startsWith('.')) return null
  const base = path.resolve(path.dirname(fromFile), specifier)
  const candidates = [
    base,
    base.replace(/\.(?:m?js|cjs)$/, '.ts'),
    base.replace(/\.(?:m?js|cjs)$/, '.tsx'),
    `${base}.ts`,
    `${base}.tsx`,
    path.join(base, 'index.ts'),
    path.join(base, 'index.tsx'),
  ]
  return candidates.find((candidate) => knownFiles.has(candidate)) ?? null
}

function declarationName(ts, node) {
  return node?.name && ts.isIdentifier(node.name) ? node.name.text : null
}

function methodName(ts, node) {
  if (!node?.name) return null
  if (ts.isIdentifier(node.name) || ts.isStringLiteral(node.name) || ts.isNumericLiteral(node.name)) return node.name.text
  return null
}

function printed(ts, sourceFile, node) {
  return ts.createPrinter({ removeComments: true, newLine: ts.NewLineKind.LineFeed }).printNode(ts.EmitHint.Unspecified, node, sourceFile)
}

function calleeName(ts, expression) {
  if (ts.isIdentifier(expression)) return expression.text
  if (ts.isPropertyAccessExpression(expression)) return expression.name.text
  return ''
}

function containsDdl(ts, node) {
  let found = false
  const visit = (child) => {
    if (found) return
    if ((ts.isStringLiteral(child) || ts.isNoSubstitutionTemplateLiteral(child) || ts.isTemplateExpression(child)) && DDL.test(child.getText())) {
      found = true
      return
    }
    ts.forEachChild(child, visit)
  }
  visit(node)
  return found
}

function callsSchemaName(ts, node) {
  let found = false
  const visit = (child) => {
    if (found) return
    if (ts.isCallExpression(child)) {
      const name = calleeName(ts, child.expression)
      if (name && SCHEMA_NAME.test(name)) {
        found = true
        return
      }
    }
    ts.forEachChild(child, visit)
  }
  visit(node)
  return found
}

/**
 * Fingerprint only real schema/DDL/migration/seed definitions and startup
 * hooks that directly invoke them. Ordinary business modules, Express routes,
 * and non-DDL SQL queries are intentionally excluded.
 */
function sourceModel(ts, serverRoot, extraRoots = []) {
  const files = [serverRoot, ...extraRoots].flatMap((root) => (existsSync(root) ? runtimeTypeScriptFiles(root) : []))
  if (files.length === 0) fail(`no runtime TypeScript files found under ${serverRoot}`)
  const knownFiles = new Set(files)
  const sources = new Map()
  const definitions = new Map()
  const locals = new Map()
  const imports = new Map()

  const addDefinition = (sourceFile, name, node, kind, className = null) => {
    const relative = path.relative(serverRoot, sourceFile.fileName).split(path.sep).join('/')
    const displayName = `${className ? `${className}.` : ''}${name}`
    const key = `${relative}::${displayName}`
    definitions.set(key, { key, sourceFile, node, kind, className, displayName })
    return key
  }

  for (const file of files) {
    const sourceFile = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
    if (sourceFile.parseDiagnostics.length) fail(`cannot parse ${path.relative(serverRoot, file)}`)
    sources.set(file, sourceFile)
    locals.set(file, new Map())
    imports.set(file, new Map())
  }

  for (const [file, sourceFile] of sources) {
    const local = locals.get(file)
    let moduleIndex = 0
    for (const statement of sourceFile.statements) {
      if (ts.isEmptyStatement(statement) || ts.isInterfaceDeclaration(statement) || ts.isTypeAliasDeclaration(statement)) continue
      if (ts.isImportDeclaration(statement) || ts.isExportDeclaration(statement)) continue
      if (ts.isFunctionDeclaration(statement)) {
        const name = declarationName(ts, statement) ?? 'default'
        local.set(name, addDefinition(sourceFile, name, statement, 'function'))
      } else if (ts.isVariableStatement(statement)) {
        for (const declaration of statement.declarationList.declarations) {
          const name = declarationName(ts, declaration)
          if (name) local.set(name, addDefinition(sourceFile, name, declaration, 'variable'))
        }
      } else if (ts.isClassDeclaration(statement)) {
        const className = declarationName(ts, statement)
        if (!className) continue
        let staticBlockIndex = 0
        for (const member of statement.members) {
          if (ts.isConstructorDeclaration(member)) {
            const key = addDefinition(sourceFile, 'constructor', member, 'constructor', className)
            local.set(className, key)
          } else if (ts.isClassStaticBlockDeclaration(member)) {
            addDefinition(sourceFile, `<static-${staticBlockIndex++}>`, member, 'static-block', className)
          } else if (ts.isMethodDeclaration(member) || ts.isGetAccessorDeclaration(member) || ts.isSetAccessorDeclaration(member)) {
            const name = methodName(ts, member)
            if (name) addDefinition(sourceFile, name, member, 'method', className)
          } else if (ts.isPropertyDeclaration(member) && member.initializer) {
            const name = methodName(ts, member)
            if (name) addDefinition(sourceFile, name, member, 'property', className)
          }
        }
      } else {
        addDefinition(sourceFile, `<module-${moduleIndex++}>`, statement, 'module')
      }
    }
  }

  for (const [file, sourceFile] of sources) {
    const imported = imports.get(file)
    for (const statement of sourceFile.statements) {
      if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue
      const target = resolveRelativeModule(file, statement.moduleSpecifier.text, knownFiles)
      if (!target || !statement.importClause || statement.importClause.isTypeOnly) continue
      if (statement.importClause.name) imported.set(statement.importClause.name.text, { file: target, name: 'default' })
      const bindings = statement.importClause.namedBindings
      if (bindings && ts.isNamedImports(bindings)) {
        for (const element of bindings.elements) {
          if (!element.isTypeOnly) imported.set(element.name.text, { file: target, name: element.propertyName?.text ?? element.name.text })
        }
      }
    }
  }

  const resolveName = (file, name) => {
    const direct = locals.get(file)?.get(name)
    if (direct) return direct
    const imported = imports.get(file)?.get(name)
    if (!imported) return null
    return locals.get(imported.file)?.get(imported.name) ?? null
  }

  // Collect identifier references for each definition so constants/helpers used
  // by schema/DDL definitions (e.g. table name constants) are also tracked.
  const references = new Map()
  for (const definition of definitions.values()) {
    const refs = new Set()
    const visit = (node) => {
      if (ts.isIdentifier(node)) {
        const parent = node.parent
        const isPropertyName = (ts.isPropertyAccessExpression(parent) && parent.name === node)
          || ((ts.isPropertyAssignment(parent) || ts.isMethodDeclaration(parent) || ts.isPropertyDeclaration(parent)) && parent.name === node)
        if (!isPropertyName) {
          const key = resolveName(definition.sourceFile.fileName, node.text)
          if (key && key !== definition.key) refs.add(key)
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(definition.node)
    references.set(definition.key, refs)
  }

  const directSchemaKeys = new Set()
  for (const definition of definitions.values()) {
    if (SCHEMA_NAME.test(definition.displayName) || containsDdl(ts, definition.node)) {
      directSchemaKeys.add(definition.key)
    }
  }

  // Also protect constructors, static blocks, and top-level statements that
  // directly invoke a schema/DDL definition (or a helper that invokes one).
  const protectedKeys = new Set(directSchemaKeys)
  for (const definition of definitions.values()) {
    if (!['constructor', 'static-block', 'module'].includes(definition.kind)) continue
    const refs = references.get(definition.key) ?? new Set()
    const invokesSchema = callsSchemaName(ts, definition.node)
      || [...refs].some((ref) => directSchemaKeys.has(ref) || [...(references.get(ref) ?? [])].some((nested) => directSchemaKeys.has(nested)))
    if (invokesSchema) protectedKeys.add(definition.key)
  }

  // Follow direct dependencies of protected definitions (e.g. table name consts,
  // SQL builder helpers called by a schema/migration function).
  const queue = [...protectedKeys]
  while (queue.length) {
    const key = queue.pop()
    for (const dependency of references.get(key) ?? []) {
      if (!protectedKeys.has(dependency)) {
        protectedKeys.add(dependency)
        queue.push(dependency)
      }
    }
  }

  const entries = [...protectedKeys].sort().map((key) => {
    const definition = definitions.get(key)
    return [key, printed(ts, definition.sourceFile, definition.node)]
  })
  return {
    entries,
    fingerprint: createHash('sha256').update(JSON.stringify(entries)).digest('hex'),
  }
}

export function verifyAppSchemaUnchanged(previousRoot, candidateRoot, app) {
  const workspace = APP_WORKSPACES[app]
  if (!workspace) fail(`unsupported app ${app}; PassAuth and unknown Apps require a full release`)
  const previous = verifiedRoot(previousRoot, 'previous release root')
  const candidate = verifiedRoot(candidateRoot, 'candidate release root')
  const ts = loadTypeScript(previous)
  const previousServer = path.join(previous, workspace, 'server')
  const candidateServer = path.join(candidate, workspace, 'server')
  if (!existsSync(previousServer) || !existsSync(candidateServer)) fail(`backend source is missing for ${app}`)
  const packages = sharedBackendSchemaRootsForApp(app)
  const previousExtras = packages.map((relative) => path.join(previous, relative))
  const candidateExtras = packages.map((relative) => path.join(candidate, relative))
  const before = sourceModel(ts, previousServer, previousExtras)
  const after = sourceModel(ts, candidateServer, candidateExtras)
  if (before.fingerprint !== after.fingerprint) {
    const beforeMap = new Map(before.entries)
    const afterMap = new Map(after.entries)
    const changed = [...new Set([...beforeMap.keys(), ...afterMap.keys()])]
      .filter((key) => beforeMap.get(key) !== afterMap.get(key))
      .sort()
    fail(`${app} schema/DDL fingerprint changed (${changed.slice(0, 8).join(', ')}${changed.length > 8 ? ', ...' : ''}); target App schema review required`)
  }
  return { app, fingerprint: after.fingerprint, protectedDefinitions: after.entries.length }
}

function main(argv) {
  if (argv.length !== 3) fail('usage: app-release-schema.mjs <previousRoot> <candidateRoot> <app>')
  const result = verifyAppSchemaUnchanged(argv[0], argv[1], argv[2])
  process.stdout.write(`${JSON.stringify(result)}\n`)
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { main(process.argv.slice(2)) } catch (error) {
    process.stderr.write(`${error instanceof Error ? error.message : String(error)}\n`)
    process.exitCode = 1
  }
}
