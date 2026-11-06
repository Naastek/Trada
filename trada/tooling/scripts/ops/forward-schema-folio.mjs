import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { normalizeSql } from './forward-schema-sql.mjs'

const sourcePath = 'backend/apps/folio/server/consumerReadiness.ts'

// This deliberately examines only the initializer's immediate execution, not
// arbitrary JavaScript or the consumer methods returned for later requests.
function initialization(root) {
  const file = path.join(root, sourcePath)
  if (!existsSync(file)) return []
  const parsed = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const declarations = parsed.statements.filter(s => ts.isFunctionDeclaration(s) && s.name?.text === 'createConsumerReadiness')
  const fail = () => { throw new Error('Forward-only Folio consumer readiness initializer has unsupported or dynamic startup code') }
  if (parsed.parseDiagnostics.length || declarations.length !== 1 || parsed.statements.some(s => s !== declarations[0] && !(ts.isImportDeclaration(s) && s.importClause?.isTypeOnly))) fail()
  const fn = declarations[0]
  if (!fn.body || fn.parameters.length !== 1 || !ts.isIdentifier(fn.parameters[0].name) || fn.parameters[0].initializer || fn.parameters[0].dotDotDotToken) fail()
  const [exec, returned, ...extra] = fn.body.statements
  if (extra.length || !exec || !ts.isExpressionStatement(exec) || !returned || !ts.isReturnStatement(returned) || !returned.expression || !ts.isObjectLiteralExpression(returned.expression)) fail()
  if (!returned.expression.properties.every(p => ts.isMethodDeclaration(p) && !p.asteriskToken && !p.modifiers?.length && !ts.isComputedPropertyName(p.name))) fail()
  const call = exec.expression
  if (!ts.isCallExpression(call) || !ts.isPropertyAccessExpression(call.expression) || !ts.isIdentifier(call.expression.expression) || call.expression.expression.text !== fn.parameters[0].name.text || call.expression.name.text !== 'exec' || call.arguments.length !== 1) fail()
  const sql = call.arguments[0]
  if (!ts.isStringLiteral(sql) && !ts.isNoSubstitutionTemplateLiteral(sql)) fail()
  const statements = sql.text.split(';').map(normalizeSql).filter(Boolean)
  if (!statements.length || statements.some(s => !/^create\s+table\s+if\s+not\s+exists\s+[a-z_][a-z0-9_]*\s*\([\s\S]*\)$/.test(s) || /\b(?:delete|update|insert|replace|drop|alter|pragma|attach)\b/.test(s))) fail()
  return statements
}

export function verifyFolioConsumerReadiness(previousRoot, releaseRoot) {
  const previous = initialization(previousRoot), release = initialization(releaseRoot)
  if (previous.length || release.length) {
    const before = repositoryStartup(previousRoot, previous.length > 0)
    const after = repositoryStartup(releaseRoot, release.length > 0)
    if (before === null || after === null || before !== after) throw new Error('Forward-only Folio repository changed existing initialization')
  }
  for (const statement of previous) if (!release.includes(statement)) throw new Error(`Forward-only Folio schema removed or rewrote existing DDL: ${statement}`)
  return release.filter(statement => !previous.includes(statement)).map(statement => ({ database: 'folio', relativePath: sourcePath, statement }))
}

// Compare the immediate repository startup to its deployed baseline. Deferred
// function bodies are outside this narrow schema check; remove this comparison
// when this initializer is replaced by a reviewed migration mechanism.
function repositoryStartup(root, required) {
  const file = path.join(root, 'backend/apps/folio/server/repository.ts')
  if (!existsSync(file)) {
    if (required) throw new Error('Forward-only Folio repository missing')
    return null
  }
  const source = ts.createSourceFile(file, readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  const fail = () => { throw new Error('Forward-only Folio repository has unsupported or changed initialization') }
  if (source.parseDiagnostics.length) fail()
  const functions = source.statements.filter(s => ts.isFunctionDeclaration(s) && s.name?.text === 'createRepository')
  if (functions.length !== 1 || !functions[0].body) fail()
  const fn = functions[0]
  const imports = source.statements.filter(s => ts.isImportDeclaration(s) && s.moduleSpecifier.text === './consumerReadiness.js')
  const calls = []
  const visitCalls = node => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === 'createConsumerReadiness') calls.push(node)
    ts.forEachChild(node, visitCalls)
  }
  visitCalls(source)
  let initializer
  if (required) {
    if (imports.length !== 1 || imports[0].importClause?.isTypeOnly || imports[0].importClause?.name || !ts.isNamedImports(imports[0].importClause?.namedBindings) || imports[0].importClause.namedBindings.elements.length !== 1) fail()
    const specifier = imports[0].importClause.namedBindings.elements[0]
    if (specifier.isTypeOnly || specifier.name.text !== 'createConsumerReadiness' || specifier.propertyName) fail()
    const dbImports = source.statements.filter(s => ts.isImportDeclaration(s) && s.moduleSpecifier.text === 'node:sqlite' && s.importClause?.namedBindings && ts.isNamedImports(s.importClause.namedBindings) && s.importClause.namedBindings.elements.some(e => !e.isTypeOnly && !e.propertyName && e.name.text === 'DatabaseSync'))
    const db = fn.body.statements.filter(s => ts.isVariableStatement(s) && (s.declarationList.flags & ts.NodeFlags.Const) && s.declarationList.declarations.length === 1 && ts.isIdentifier(s.declarationList.declarations[0].name) && s.declarationList.declarations[0].name.text === 'db' && s.declarationList.declarations[0].initializer && ts.isNewExpression(s.declarationList.declarations[0].initializer) && ts.isIdentifier(s.declarationList.declarations[0].initializer.expression) && s.declarationList.declarations[0].initializer.expression.text === 'DatabaseSync')
    if (dbImports.length !== 1 || db.length !== 1 || calls.length !== 1) fail()
    const call = calls[0]
    if (call.arguments.length !== 1 || !ts.isIdentifier(call.arguments[0]) || call.arguments[0].text !== 'db') fail()
    initializer = fn.body.statements.find(s => ts.isVariableStatement(s) && (s.declarationList.flags & ts.NodeFlags.Const) && s.declarationList.declarations.length === 1 && ts.isIdentifier(s.declarationList.declarations[0].name) && s.declarationList.declarations[0].name.text === 'consumerReadiness' && s.declarationList.declarations[0].initializer === call)
    const returns = fn.body.statements.filter(ts.isReturnStatement)
    if (!initializer || returns.length !== 1 || fn.body.statements.indexOf(db[0]) >= fn.body.statements.indexOf(initializer) || fn.body.statements.indexOf(initializer) >= fn.body.statements.indexOf(returns[0])) fail()
  } else if (imports.length || calls.length) fail()
  const immediateNames = new Map()
  const countImmediate = node => {
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node) || ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)) return
    if (ts.isIdentifier(node)) immediateNames.set(node.text, (immediateNames.get(node.text) ?? 0) + 1)
    ts.forEachChild(node, countImmediate)
  }
  for (const statement of fn.body.statements) countImmediate(statement)
  const closures = fn.body.statements.flatMap(statement => ts.isVariableStatement(statement) ? [...statement.declarationList.declarations] : []).filter(declaration => ts.isIdentifier(declaration.name) && declaration.initializer && (ts.isArrowFunction(declaration.initializer) || ts.isFunctionExpression(declaration.initializer)))
  const reached = new Set()
  let changed = true
  while (changed) {
    changed = false
    for (const declaration of closures) {
      const name = declaration.name.text
      if (!reached.has(name) && (immediateNames.get(name) ?? 0) > 1) {
        reached.add(name)
        countImmediate(declaration.initializer.body)
        changed = true
      }
    }
  }
  const transform = context => {
    const visit = node => {
      if (node === initializer || node === imports[0] || ts.isInterfaceDeclaration(node) || ts.isTypeAliasDeclaration(node)) return undefined
      if ((ts.isArrowFunction(node) || ts.isFunctionExpression(node)) && ts.isVariableDeclaration(node.parent) && node.parent.initializer === node && ts.isIdentifier(node.parent.name) && !reached.has(node.parent.name.text)) {
        // An unreferenced local closure cannot be invoked by this startup path.
        return ts.visitEachChild(node, child => child === node.body ? (ts.isBlock(child) ? ts.factory.createBlock([]) : ts.factory.createIdentifier('__deferred')) : ts.visitNode(child, visit), context)
      }
      if (ts.isReturnStatement(node) && node.parent === fn.body && node.expression && ts.isObjectLiteralExpression(node.expression)) {
        const properties = node.expression.properties.filter(p => !(ts.isPropertyAssignment(p) && ts.isIdentifier(p.name) && ts.isPropertyAccessExpression(p.initializer) && ts.isIdentifier(p.initializer.expression) && p.initializer.expression.text === 'consumerReadiness'))
        return ts.factory.updateReturnStatement(node, ts.factory.updateObjectLiteralExpression(node.expression, properties))
      }
      return ts.visitEachChild(node, visit, context)
    }
    return node => ts.visitNode(node, visit)
  }
  const result = ts.transform(source, [transform])
  const text = ts.createPrinter({ removeComments: true }).printFile(result.transformed[0])
  result.dispose()
  return text
}
