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
  label: 'backend/apps/label',
  buttercheck: 'backend/apps/buttercheck',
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

function functionLike(ts, node) {
  return ts.isFunctionDeclaration(node) || ts.isFunctionExpression(node) || ts.isArrowFunction(node) || ts.isMethodDeclaration(node) || ts.isGetAccessorDeclaration(node) || ts.isSetAccessorDeclaration(node)
}

function unwrappedFunction(ts, node) {
  let current = node
  while (ts.isParenthesizedExpression(current) || ts.isAsExpression(current) || ts.isTypeAssertionExpression(current) || ts.isNonNullExpression(current)) current = current.expression
  return functionLike(ts, current) ? current : null
}

function hasDecorators(ts, node) {
  if (typeof ts.canHaveDecorators === 'function' && ts.canHaveDecorators(node)) return (ts.getDecorators(node)?.length ?? 0) > 0
  return Boolean(node.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.Decorator))
}

function requiresCompleteClassProtection(ts, node) {
  if (node.heritageClauses?.length || hasDecorators(ts, node)) return true
  return node.members.some((member) =>
    ts.isClassStaticBlockDeclaration(member) ||
    hasDecorators(ts, member) ||
    Boolean(member.name && ts.isComputedPropertyName(member.name)),
  )
}

function returnedMethods(ts, node) {
  const body = functionLike(ts, node) ? node.body : null
  if (!body) return []
  const methods = []
  const visit = (child) => {
    if (functionLike(ts, child) && child !== node) return
    if (ts.isReturnStatement(child) && child.expression && ts.isObjectLiteralExpression(child.expression)) {
      for (const property of child.expression.properties) {
        const name = methodName(ts, property)
        if (!name) continue
        if (ts.isMethodDeclaration(property)) methods.push([name, property])
        else if (ts.isPropertyAssignment(property) && functionLike(ts, property.initializer)) methods.push([name, property.initializer])
      }
    }
    ts.forEachChild(child, visit)
  }
  visit(body)
  return methods
}

function deferredCallback(ts, call, argument) {
  const name = calleeName(ts, call.expression)
  if (!['setTimeout', 'setInterval', 'setImmediate', 'requestAnimationFrame'].includes(name)) return false
  return call.arguments[0] === argument
}

function printed(ts, sourceFile, node) {
  return ts.createPrinter({ removeComments: true, newLine: ts.NewLineKind.LineFeed }).printNode(ts.EmitHint.Unspecified, node, sourceFile)
}

function startupPrinted(ts, sourceFile, node) {
  const directlyCalled = new Set()
  const nested = new Map()
  const discover = (child, root = false) => {
    if (!root && functionLike(ts, child)) {
      const name = declarationName(ts, child) ?? (ts.isVariableDeclaration(child.parent) ? declarationName(ts, child.parent) : null)
      if (name) nested.set(name, child)
      return
    }
    if (ts.isCallExpression(child) && ts.isIdentifier(child.expression)) directlyCalled.add(child.expression.text)
    ts.forEachChild(child, (next) => discover(next))
  }
  discover(node, true)
  const transformed = ts.transform([node], [context => (root) => {
    const visit = (child, isRoot = false) => {
      if (!isRoot && functionLike(ts, child)) {
        if (child.parent && ts.isCallExpression(child.parent) && !deferredCallback(ts, child.parent, child)) return ts.visitEachChild(child, (next) => visit(next), context)
        const name = declarationName(ts, child) ?? (ts.isVariableDeclaration(child.parent) ? declarationName(ts, child.parent) : null)
        if (name && directlyCalled.has(name) && nested.get(name) === child) return ts.visitEachChild(child, (next) => visit(next), context)
        return ts.factory.createIdentifier('__deferred_function__')
      }
      return ts.visitEachChild(child, (next) => visit(next), context)
    }
    return visit(root, true)
  }])
  try { return printed(ts, sourceFile, transformed.transformed[0]) }
  finally { transformed.dispose() }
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

function sourceModel(ts, serverRoot) {
  const files = runtimeTypeScriptFiles(serverRoot)
  if (files.length === 0) fail(`no runtime TypeScript files found under ${serverRoot}`)
  const knownFiles = new Set(files)
  const sources = new Map()
  const definitions = new Map()
  const locals = new Map()
  const classMembers = new Map()
  const imports = new Map()
  const factoryMethods = new Map()
  const factoryBindings = new Map()
  const instanceBindings = new Map()
  const ambiguousFactoryMethods = new Set()
  const ambiguousClassMethods = new Set()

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
          // A non-function initializer executes while the module loads. Keep it
          // in the startup fingerprint even when it is a seemingly inert value:
          // it can carry a configuration, alias or object with an initializer.
          if (name) local.set(name, addDefinition(sourceFile, name, declaration, functionLike(ts, declaration.initializer) ? 'variable' : 'initializer'))
        }
      } else if (ts.isClassDeclaration(statement)) {
        const className = declarationName(ts, statement)
        if (!className) continue
        const classMap = new Map()
        members.set(className, classMap)
        if (requiresCompleteClassProtection(ts, statement)) addDefinition(sourceFile, `${className}.complete`, statement, 'class')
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

  // A factory may construct a long-lived service at module startup while only
  // one of its returned methods is invoked there. Keep those methods separate:
  // following the whole returned object would turn request handlers and timers
  // into startup work, while ignoring a direct `service.start()` would hide it.
  for (const definition of [...definitions.values()]) {
    if (!['function', 'variable'].includes(definition.kind) || !functionLike(ts, definition.node.initializer ?? definition.node)) continue
    const owner = definition.node.initializer ?? definition.node
    for (const [name, member] of returnedMethods(ts, owner)) {
      const key = addDefinition(definition.sourceFile, `${definition.displayName}.return.${name}`, member, 'returned-method')
      factoryMethods.set(`${definition.key}:${name}`, key)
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

  const factoryMethodKeys = (factory) => [...factoryMethods.entries()]
    .filter(([key]) => key.startsWith(`${factory}:`))
    .map(([, key]) => key)

  const initializerOrigins = (file, node) => {
    const factories = new Set()
    const classes = new Set()
    const visit = (child) => {
      if (functionLike(ts, child)) return
      if (ts.isCallExpression(child) && ts.isIdentifier(child.expression)) {
        const key = resolveName(file, child.expression.text)
        if (key && factoryMethodKeys(key).length > 0) factories.add(key)
      } else if (ts.isNewExpression(child) && ts.isIdentifier(child.expression) && classMembers.get(file)?.has(child.expression.text)) {
        classes.add(child.expression.text)
      }
      ts.forEachChild(child, visit)
    }
    visit(node)
    return { factories, classes }
  }

  for (const [file, sourceFile] of sources) {
    const bindings = new Map()
    const instances = new Map()
    factoryBindings.set(file, bindings)
    instanceBindings.set(file, instances)
    for (const statement of sourceFile.statements) {
      if (!ts.isVariableStatement(statement)) continue
      for (const declaration of statement.declarationList.declarations) {
        if (!declaration.initializer) continue
        const initializer = declaration.initializer
        const factoryFromCall = (value) => ts.isCallExpression(value) && ts.isIdentifier(value.expression)
          ? resolveName(file, value.expression.text)
          : null
        const factory = factoryFromCall(initializer)
        const name = declarationName(ts, declaration)
        if (name && factory) bindings.set(name, factory)
        else if (name && ts.isIdentifier(initializer) && bindings.has(initializer.text)) bindings.set(name, bindings.get(initializer.text))
        if (name && ts.isNewExpression(initializer) && ts.isIdentifier(initializer.expression) && classMembers.get(file)?.has(initializer.expression.text)) instances.set(name, initializer.expression.text)
        else if (name && ts.isIdentifier(initializer) && instances.has(initializer.text)) instances.set(name, instances.get(initializer.text))

        // Destructuring and extracting a method create a callable alias whose
        // target cannot be proven with this lightweight model. Preserve every
        // returned/member method rather than allowing a partial deployment.
        if (ts.isObjectBindingPattern(declaration.name) && factory) for (const key of factoryMethodKeys(factory)) ambiguousFactoryMethods.add(key)
        if (name && (ts.isPropertyAccessExpression(initializer) || ts.isElementAccessExpression(initializer)) && ts.isIdentifier(initializer.expression)) {
          const sourceFactory = bindings.get(initializer.expression.text)
          if (sourceFactory) for (const key of factoryMethodKeys(sourceFactory)) ambiguousFactoryMethods.add(key)
          const sourceClass = instances.get(initializer.expression.text)
          if (sourceClass) for (const key of classMembers.get(file)?.get(sourceClass)?.values() ?? []) ambiguousClassMethods.add(key)
        }
        if (ts.isObjectBindingPattern(declaration.name) && ts.isNewExpression(initializer) && ts.isIdentifier(initializer.expression)) {
          for (const key of classMembers.get(file)?.get(initializer.expression.text)?.values() ?? []) ambiguousClassMethods.add(key)
        }
        if (ts.isObjectBindingPattern(declaration.name) && ts.isIdentifier(initializer)) {
          const sourceFactory = bindings.get(initializer.text)
          if (sourceFactory) for (const key of factoryMethodKeys(sourceFactory)) ambiguousFactoryMethods.add(key)
          const sourceClass = instances.get(initializer.text)
          if (sourceClass) for (const key of classMembers.get(file)?.get(sourceClass)?.values() ?? []) ambiguousClassMethods.add(key)
        }
        // Conditional, awaited, logical and sequence initializers may produce
        // one of several services. Their runtime target is not provable here,
        // so preserve every known factory/class method they can construct.
        const directClass = ts.isNewExpression(initializer) && ts.isIdentifier(initializer.expression) && classMembers.get(file)?.has(initializer.expression.text)
        if (!factory && !directClass) {
          const origins = initializerOrigins(file, initializer)
          for (const sourceFactory of origins.factories) for (const key of factoryMethodKeys(sourceFactory)) ambiguousFactoryMethods.add(key)
          for (const sourceClass of origins.classes) for (const key of classMembers.get(file)?.get(sourceClass)?.values() ?? []) ambiguousClassMethods.add(key)
        }
      }
    }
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
    const visit = (node, root = false) => {
      // Function bodies are delayed unless this definition is itself called.
      // The exception is an inline callback whose caller may run it now. Timers
      // are the only callbacks treated as reliably delayed; unknown registrars,
      // Promise continuations and collection callbacks remain conservative.
      if (!root && functionLike(ts, node)) return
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
        } else if (ts.isPropertyAccessExpression(expression) && ts.isIdentifier(expression.expression)) {
          const factory = factoryBindings.get(definition.sourceFile.fileName)?.get(expression.expression.text)
          const key = factory ? factoryMethods.get(`${factory}:${expression.name.text}`) : null
          if (key && key !== definition.key) refs.add(key)
          if (factory && !key) for (const method of factoryMethodKeys(factory)) refs.add(method)
          const namespace = imports.get(definition.sourceFile.fileName)?.get(expression.expression.text)
          if (namespace?.name === '*') {
            for (const other of definitions.values()) if (other.sourceFile.fileName === namespace.file) refs.add(other.key)
          }
          const className = instanceBindings.get(definition.sourceFile.fileName)?.get(expression.expression.text)
          const classMethod = className ? classMembers.get(definition.sourceFile.fileName)?.get(className)?.get(expression.name.text) : null
          if (classMethod && classMethod !== definition.key) refs.add(classMethod)
          if (className && !classMethod) for (const method of classMembers.get(definition.sourceFile.fileName)?.get(className)?.values() ?? []) refs.add(method)
        } else if (ts.isElementAccessExpression(expression) && ts.isIdentifier(expression.expression)) {
          const name = staticText(ts, expression.argumentExpression)
          const factory = factoryBindings.get(definition.sourceFile.fileName)?.get(expression.expression.text)
          const className = instanceBindings.get(definition.sourceFile.fileName)?.get(expression.expression.text)
          const factoryMethod = factory && name !== null ? factoryMethods.get(`${factory}:${name}`) : null
          const classMethod = className && name !== null ? classMembers.get(definition.sourceFile.fileName)?.get(className)?.get(name) : null
          if (factoryMethod && factoryMethod !== definition.key) refs.add(factoryMethod)
          else if (factory) for (const method of factoryMethodKeys(factory)) refs.add(method)
          if (classMethod && classMethod !== definition.key) refs.add(classMethod)
          else if (className) for (const method of classMembers.get(definition.sourceFile.fileName)?.get(className)?.values() ?? []) refs.add(method)
        }
        const inlineCallee = unwrappedFunction(ts, expression)
        if (inlineCallee) visit(inlineCallee, true)
        for (const argument of node.arguments) {
          if (functionLike(ts, argument) && deferredCallback(ts, node, argument)) continue
          visit(argument, true)
        }
        // Arguments were handled above so a deferred callback cannot be reached
        // again through the generic child walk.
        return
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
      ts.forEachChild(node, (child) => visit(child))
    }
    const executionRoot = definition.node.initializer && functionLike(ts, definition.node.initializer)
      ? definition.node.initializer
      : definition.node
    visit(executionRoot, true)
    dependencies.set(definition.key, refs)
  }

  const protectedKeys = new Set()
  for (const definition of definitions.values()) {
    if (['class', 'constructor', 'module', 'initializer', 'import', 'export'].includes(definition.kind) || schemaSensitiveNode(ts, definition.node, definition.displayName)) protectedKeys.add(definition.key)
  }
  for (const key of ambiguousFactoryMethods) protectedKeys.add(key)
  for (const key of ambiguousClassMethods) protectedKeys.add(key)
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
    const startup = ['function', 'variable', 'returned-method'].includes(definition.kind)
    return [key, startup ? startupPrinted(ts, definition.sourceFile, definition.node) : printed(ts, definition.sourceFile, definition.node)]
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
