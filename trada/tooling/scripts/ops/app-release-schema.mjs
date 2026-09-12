#!/usr/bin/env node

import { createHash } from 'node:crypto'
import { createRequire } from 'node:module'
import { existsSync, lstatSync, readdirSync, readFileSync, realpathSync } from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const APP_WORKSPACES = Object.freeze({
  formdesk: 'backend/apps/formdesk',
  stoka: 'backend/apps/stoka',
  seal: 'backend/apps/seal',
  expenses: 'backend/apps/expenses',
  richer: 'backend/apps/richer',
  calculator: 'backend/apps/calculator',
  folio: 'backend/apps/folio',
})

const SCHEMA_NAME = /(?:migrat|seed|schema|ddl|ensure(?:column|table|index)|applyschema|(?:init|initialize|bootstrap).*(?:db|database))/i
const DDL = /\b(?:create\s+(?:table|index|view|trigger)|alter\s+table|drop\s+(?:table|index|view|trigger)|truncate\s+table|reindex\b|vacuum\b|pragma\s+(?:user_version|journal_mode|foreign_keys))\b/i
const SQL_METHODS = new Set(['exec', 'execute', 'query', 'prepare', 'run'])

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

function staticText(ts, node) {
  if (!node) return null
  if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node)) return node.text
  if (ts.isTemplateExpression(node) && node.templateSpans.length === 0) return node.head.text
  return null
}

function calleeName(ts, expression) {
  if (ts.isIdentifier(expression)) return expression.text
  if (ts.isPropertyAccessExpression(expression)) return expression.name.text
  if (ts.isElementAccessExpression(expression)) return staticText(ts, expression.argumentExpression) ?? '<dynamic>'
  return ''
}

function schemaSensitiveNode(ts, node, displayName) {
  if (SCHEMA_NAME.test(displayName)) return true
  let sensitive = false
  const visit = (child) => {
    if (sensitive) return
    if ((ts.isStringLiteral(child) || ts.isNoSubstitutionTemplateLiteral(child) || ts.isTemplateExpression(child)) && DDL.test(child.getText())) {
      sensitive = true
      return
    }
    if (ts.isCallExpression(child)) {
      const name = calleeName(ts, child.expression)
      if (name === '<dynamic>' || SCHEMA_NAME.test(name)) {
        sensitive = true
        return
      }
      if (SQL_METHODS.has(name)) {
        const argument = child.arguments[0]
        const literal = staticText(ts, argument)
        if ((literal !== null && DDL.test(literal)) || (['exec', 'query', 'execute', 'prepare'].includes(name) && literal === null)) {
          sensitive = true
          return
        }
        if (literal === null && argument && SCHEMA_NAME.test(argument.getText())) {
          sensitive = true
          return
        }
      }
    }
    ts.forEachChild(child, visit)
  }
  visit(node)
  return sensitive
}

function executesInitializer(ts, node) {
  if (!node || ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return false
  if (ts.isCallExpression(node) || ts.isNewExpression(node) || ts.isAwaitExpression(node) || ts.isTaggedTemplateExpression(node)) return true
  let found = false
  ts.forEachChild(node, (child) => { if (executesInitializer(ts, child)) found = true })
  return found
}

function sourceModel(ts, serverRoot) {
  const files = runtimeTypeScriptFiles(serverRoot)
  if (files.length === 0) fail(`no runtime TypeScript files found under ${serverRoot}`)
  const knownFiles = new Set(files)
  const sources = new Map()
  const definitions = new Map()
  const locals = new Map()
  const classMembers = new Map()
  const imports = new Map()

  const addDefinition = (sourceFile, name, node, kind, className = null) => {
    const relative = path.relative(serverRoot, sourceFile.fileName).split(path.sep).join('/')
    const key = `${relative}::${className ? `${className}.` : ''}${name}`
    definitions.set(key, { key, sourceFile, node, kind, className, displayName: `${className ? `${className}.` : ''}${name}` })
    return key
  }

  for (const file of files) {
    const sourceFile = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, file.endsWith('.tsx') ? ts.ScriptKind.TSX : ts.ScriptKind.TS)
    if (sourceFile.parseDiagnostics.length) fail(`cannot parse ${path.relative(serverRoot, file)}`)
    sources.set(file, sourceFile)
    locals.set(file, new Map())
    classMembers.set(file, new Map())
    imports.set(file, new Map())
  }

  for (const [file, sourceFile] of sources) {
    const local = locals.get(file)
    const members = classMembers.get(file)
    for (const [statementIndex, statement] of sourceFile.statements.entries()) {
      if (ts.isFunctionDeclaration(statement)) {
        const name = declarationName(ts, statement) ?? 'default'
        if (name) local.set(name, addDefinition(sourceFile, name, statement, 'function'))
      } else if (ts.isVariableStatement(statement)) {
        for (const declaration of statement.declarationList.declarations) {
          const name = declarationName(ts, declaration)
          if (name) local.set(name, addDefinition(sourceFile, name, declaration, executesInitializer(ts, declaration.initializer) ? 'initializer' : 'variable'))
        }
      } else if (ts.isClassDeclaration(statement)) {
        const className = declarationName(ts, statement)
        if (!className) continue
        const classMap = new Map()
        members.set(className, classMap)
        for (const member of statement.members) {
          if (ts.isConstructorDeclaration(member)) {
            const key = addDefinition(sourceFile, 'constructor', member, 'constructor', className)
            classMap.set('constructor', key)
            local.set(className, key)
          } else if (ts.isMethodDeclaration(member) || ts.isGetAccessorDeclaration(member) || ts.isSetAccessorDeclaration(member)) {
            const name = methodName(ts, member)
            if (name) classMap.set(name, addDefinition(sourceFile, name, member, 'method', className))
          } else if (ts.isPropertyDeclaration(member) && member.initializer) {
            const name = methodName(ts, member)
            if (name) classMap.set(name, addDefinition(sourceFile, name, member, 'property', className))
          }
        }
        if (!classMap.has('constructor')) {
          const key = addDefinition(sourceFile, '<implicit-constructor>', statement, 'constructor', className)
          local.set(className, key)
        }
      } else if (ts.isImportDeclaration(statement)) {
        if (!statement.importClause?.isTypeOnly) addDefinition(sourceFile, `<import-${statementIndex}>`, statement, 'import')
      } else if (ts.isExportDeclaration(statement)) {
        if (statement.moduleSpecifier && !statement.isTypeOnly) addDefinition(sourceFile, `<export-${statementIndex}>`, statement, 'export')
      } else if (!ts.isInterfaceDeclaration(statement) && !ts.isTypeAliasDeclaration(statement)) {
        addDefinition(sourceFile, `<module-${statementIndex}>`, statement, 'module')
      }
    }
  }

  for (const [file, sourceFile] of sources) {
    const imported = imports.get(file)
    for (const statement of sourceFile.statements) {
      if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue
      const target = resolveRelativeModule(file, statement.moduleSpecifier.text, knownFiles)
      if (!target || !statement.importClause) continue
      if (statement.importClause.name) imported.set(statement.importClause.name.text, { file: target, name: 'default' })
      const bindings = statement.importClause.namedBindings
      if (bindings && ts.isNamespaceImport(bindings)) imported.set(bindings.name.text, { file: target, name: '*' })
      if (bindings && ts.isNamedImports(bindings)) {
        for (const element of bindings.elements) imported.set(element.name.text, { file: target, name: element.propertyName?.text ?? element.name.text })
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

  const dependencies = new Map()
  for (const definition of definitions.values()) {
    const refs = new Set()
    if (definition.kind === 'import') { dependencies.set(definition.key, refs); continue }
    if (definition.kind === 'export') {
      const target = resolveRelativeModule(definition.sourceFile.fileName, definition.node.moduleSpecifier.text, knownFiles)
      for (const other of definitions.values()) if (other.sourceFile.fileName === target) refs.add(other.key)
    }
    if (definition.kind === 'constructor') {
      const sameClass = classMembers.get(definition.sourceFile.fileName)?.get(definition.className)
      for (const [name, key] of sameClass ?? []) if (name !== 'constructor' && definitions.get(key)?.kind === 'property') refs.add(key)
    }
    const visit = (node) => {
      if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
        const expression = node.expression
        if (ts.isIdentifier(expression)) {
          const key = resolveName(definition.sourceFile.fileName, expression.text)
          if (key && key !== definition.key) refs.add(key)
        } else if (ts.isElementAccessExpression(expression) && expression.expression.kind === ts.SyntaxKind.ThisKeyword && definition.className) {
          for (const key of classMembers.get(definition.sourceFile.fileName)?.get(definition.className)?.values() ?? []) if (key !== definition.key) refs.add(key)
        } else if (ts.isPropertyAccessExpression(expression) && expression.expression.kind === ts.SyntaxKind.ThisKeyword && definition.className) {
          const key = classMembers.get(definition.sourceFile.fileName)?.get(definition.className)?.get(expression.name.text)
          if (key && key !== definition.key) refs.add(key)
        }
      }
      if (ts.isIdentifier(node)) {
        const parent = node.parent
        const isPropertyName = (ts.isPropertyAccessExpression(parent) && parent.name === node) ||
          ((ts.isPropertyAssignment(parent) || ts.isMethodDeclaration(parent) || ts.isPropertyDeclaration(parent)) && parent.name === node)
        if (!isPropertyName) {
          const namespace = imports.get(definition.sourceFile.fileName)?.get(node.text)
          if (namespace?.name === '*') for (const other of definitions.values()) if (other.sourceFile.fileName === namespace.file) refs.add(other.key)
          const key = resolveName(definition.sourceFile.fileName, node.text)
          if (key && key !== definition.key) refs.add(key)
        }
      }
      ts.forEachChild(node, visit)
    }
    visit(definition.node)
    dependencies.set(definition.key, refs)
  }

  const protectedKeys = new Set()
  for (const definition of definitions.values()) {
    if (['constructor', 'module', 'initializer', 'import', 'export'].includes(definition.kind) || schemaSensitiveNode(ts, definition.node, definition.displayName)) protectedKeys.add(definition.key)
  }
  const queue = [...protectedKeys]
  while (queue.length) {
    const key = queue.pop()
    for (const dependency of dependencies.get(key) ?? []) {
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
  const names = (root) => runtimeTypeScriptFiles(root).map((file) => path.relative(root, file)).sort()
  if (JSON.stringify(names(previousServer)) !== JSON.stringify(names(candidateServer))) fail('runtime modules added or removed; startup effects require a full release')
  const before = sourceModel(ts, previousServer)
  const after = sourceModel(ts, candidateServer)
  if (before.fingerprint !== after.fingerprint) {
    const beforeMap = new Map(before.entries)
    const afterMap = new Map(after.entries)
    const changed = [...new Set([...beforeMap.keys(), ...afterMap.keys()])]
      .filter((key) => beforeMap.get(key) !== afterMap.get(key))
      .sort()
    fail(`${app} schema/startup fingerprint changed (${changed.slice(0, 8).join(', ')}${changed.length > 8 ? ', ...' : ''}); use a full release`)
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
