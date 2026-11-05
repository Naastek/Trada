import {existsSync} from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { evaluateString, definitionExpressions, resolveCallableFunctions } from './forward-schema-typescript-analysis.mjs'

export function compactSource(source) {
  return source.replace(/\s+/g, ' ').trim()
}

export function parseTypeScriptSource(source, relativePath) {
  const sourceFile = ts.createSourceFile(relativePath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  if (sourceFile.parseDiagnostics.length > 0) {
    const detail = sourceFile.parseDiagnostics
      .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, ' '))
      .join('; ')
    throw new Error(`Forward-compatible schema gate cannot parse ${relativePath}: ${detail}`)
  }
  return sourceFile
}

export const LOCAL_MODULE_EXTENSIONS = Object.freeze(['.ts', '.tsx', '.mts', '.cts', '.js', '.mjs', '.cjs'])

export function localModuleCandidates(relativePath, moduleSpecifier) {
  const unresolved = path.posix.normalize(path.posix.join(path.posix.dirname(relativePath), moduleSpecifier))
  const extension = path.posix.extname(unresolved)
  const candidates = [unresolved]
  if (extension === '.js') candidates.push(`${unresolved.slice(0, -3)}.ts`, `${unresolved.slice(0, -3)}.tsx`)
  if (extension === '.mjs') candidates.push(`${unresolved.slice(0, -4)}.mts`)
  if (extension === '.cjs') candidates.push(`${unresolved.slice(0, -4)}.cts`)
  if (!extension) {
    candidates.push(...LOCAL_MODULE_EXTENSIONS.map((suffix) => `${unresolved}${suffix}`))
    candidates.push(...LOCAL_MODULE_EXTENSIONS.map((suffix) => path.posix.join(unresolved, `index${suffix}`)))
  }
  return [...new Set(candidates)]
}

export function resolveLocalModule(root, relativePath, moduleSpecifier) {
  if (!moduleSpecifier.startsWith('.')) return null
  for (const candidate of localModuleCandidates(relativePath, moduleSpecifier)) {
    if (candidate.startsWith('../') || path.posix.isAbsolute(candidate)) continue
    if (existsSync(path.join(root, candidate))) return candidate
  }
  return null
}

export function moduleSpecifiers(sourceFile) {
  const entries = []
  for (const statement of sourceFile.statements) {
    if (
      ts.isImportDeclaration(statement) &&
      importDeclarationRunsModule(statement) &&
      ts.isStringLiteral(statement.moduleSpecifier)
    ) {
      entries.push(statement.moduleSpecifier.text)
    } else if (
      ts.isExportDeclaration(statement) &&
      statement.isTypeOnly !== true &&
      statement.moduleSpecifier &&
      ts.isStringLiteral(statement.moduleSpecifier)
    ) {
      entries.push(statement.moduleSpecifier.text)
    }
  }
  return entries
}

export function importDeclarationRunsModule(statement) {
  const clause = statement.importClause
  if (!clause) return true
  if (clause.isTypeOnly) return false
  if (clause.name) return true
  if (!clause.namedBindings || ts.isNamespaceImport(clause.namedBindings)) return true
  return clause.namedBindings.elements.some((element) => !element.isTypeOnly)
}

export function unwrapExpression(node) {
  let current = node
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isTypeAssertionExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isSatisfiesExpression(current)
  ) {
    current = current.expression
  }
  return current
}

export function directStringValue(node) {
  const expression = unwrapExpression(node)
  return ts.isStringLiteral(expression) || ts.isNoSubstitutionTemplateLiteral(expression)
    ? expression.text
    : null
}

export function callMethodName(node) {
  if (!ts.isCallExpression(node)) return null
  const expression = unwrapExpression(node.expression)
  return memberName(expression)
}

export function memberName(node) {
  const expression = unwrapExpression(node)
  if (ts.isPropertyAccessExpression(expression)) return expression.name.text
  if (!ts.isElementAccessExpression(expression) || !expression.argumentExpression) return null
  return directStringValue(expression.argumentExpression)
}

export function resolvedMemberName(node, context) {
  const direct = memberName(node)
  if (direct !== null) return direct
  const expression = unwrapExpression(node)
  if (!ts.isElementAccessExpression(expression) || !expression.argumentExpression) return null
  return evaluateString(expression.argumentExpression, context)
}

export function memberReceiver(node) {
  const expression = unwrapExpression(node)
  return ts.isPropertyAccessExpression(expression) || ts.isElementAccessExpression(expression)
    ? unwrapExpression(expression.expression)
    : null
}

export function executionRoot(node, sourceFile) {
  let current = node
  while (current && current !== sourceFile) {
    if (ts.isFunctionLike(current)) return current
    current = current.parent
  }
  return sourceFile
}

export function isLexicalBlock(node) {
  return ts.isBlock(node) ||
    ts.isSourceFile(node) ||
    ts.isModuleBlock(node) ||
    ts.isCaseBlock(node)
}

export function variableBindingScope(declaration) {
  const declarationList = declaration.parent
  if (ts.isCatchClause(declarationList)) return declarationList
  if (!ts.isVariableDeclarationList(declarationList)) return null

  const container = declarationList.parent
  const blockScoped = (declarationList.flags & ts.NodeFlags.BlockScoped) !== 0
  if (
    blockScoped &&
    (ts.isForStatement(container) || ts.isForInStatement(container) || ts.isForOfStatement(container))
  ) {
    return container
  }

  let current = container
  while (current) {
    if (blockScoped ? isLexicalBlock(current) : ts.isFunctionLike(current) || ts.isSourceFile(current)) {
      return current
    }
    current = current.parent
  }
  return null
}

export function lexicalBindings(sourceFile) {
  const bindings = []
  function visit(node) {
    if (ts.isVariableDeclaration(node)) {
      const scope = variableBindingScope(node)
      if (scope && ts.isIdentifier(node.name)) {
        bindings.push({
          kind: 'variable',
          name: node.name.text,
          initializer: node.initializer ?? null,
          position: node.getStart(sourceFile),
          scope,
        })
      } else if (scope && ts.isObjectBindingPattern(node.name) && node.initializer) {
        for (const element of node.name.elements) {
          if (!ts.isIdentifier(element.name) || element.dotDotDotToken) continue
          const property = element.propertyName
            ? (ts.isIdentifier(element.propertyName) ? element.propertyName.text : directStringValue(element.propertyName))
            : element.name.text
          if (!property) continue
          bindings.push({
            destructuredFrom: node.initializer,
            destructuredProperty: property,
            initializer: null,
            kind: 'destructure',
            name: element.name.text,
            position: element.getStart(sourceFile),
            scope,
          })
        }
      }
    } else if (ts.isParameter(node) && ts.isIdentifier(node.name) && ts.isFunctionLike(node.parent)) {
      bindings.push({
        kind: 'parameter',
        name: node.name.text,
        initializer: node.initializer ?? null,
        position: node.getStart(sourceFile),
        scope: node.parent,
      })
    }
    ts.forEachChild(node, visit)
  }
  visit(sourceFile)
  return bindings
}

export function assignmentRecords(sourceFile, bindings) {
  const records = []
  function visit(node) {
    if (ts.isBinaryExpression(node) && ts.isIdentifier(unwrapExpression(node.left))) {
      const operator = node.operatorToken.kind
      if (operator >= ts.SyntaxKind.FirstAssignment && operator <= ts.SyntaxKind.LastAssignment) {
        const identifier = unwrapExpression(node.left)
        const binding = resolveLexicalBinding(identifier, bindings, sourceFile)
        if (binding) {
          records.push({
            binding,
            executionRoot: executionRoot(node, sourceFile),
            expression: node.right,
            operator,
            position: node.getStart(sourceFile),
          })
        }
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(sourceFile)
  return records
}

export function ancestorDistance(node, ancestor) {
  let distance = 0
  let current = node
  while (current) {
    if (current === ancestor) return distance
    current = current.parent
    distance += 1
  }
  return null
}

export function resolveLexicalBinding(identifier, bindings, sourceFile) {
  const referencePosition = identifier.getStart(sourceFile)
  return bindings
    .filter((binding) => binding.name === identifier.text)
    .map((binding) => ({
      binding,
      distance: ancestorDistance(identifier, binding.scope),
    }))
    .filter((candidate) => candidate.distance !== null && candidate.binding.position <= referencePosition)
    .sort((left, right) => {
      if (left.distance !== right.distance) return left.distance - right.distance
      return right.binding.position - left.binding.position
    })[0]?.binding ?? null
}

export function namedFunctions(sourceFile) {
  const byName = new Map()
  function add(name, node, scope, hoisted) {
    const entries = byName.get(name) ?? []
    entries.push({
      hoisted,
      name,
      node,
      position: node.getStart(sourceFile),
      scope,
    })
    byName.set(name, entries)
  }
  function visit(node) {
    if (ts.isFunctionDeclaration(node) && node.name) {
      add(node.name.text, node, node.parent, true)
    } else if (
      ts.isVariableDeclaration(node) &&
      ts.isIdentifier(node.name) &&
      node.initializer &&
      (ts.isArrowFunction(unwrapExpression(node.initializer)) || ts.isFunctionExpression(unwrapExpression(node.initializer)))
    ) {
      const scope = variableBindingScope(node)
      if (scope) add(node.name.text, unwrapExpression(node.initializer), scope, false)
    }
    ts.forEachChild(node, visit)
  }
  visit(sourceFile)
  return byName
}

export function namedClasses(sourceFile) {
  const byName = new Map()
  function visit(node) {
    if ((ts.isClassDeclaration(node) || ts.isClassExpression(node)) && node.name) {
      const entries = byName.get(node.name.text) ?? []
      entries.push({ node, position: node.getStart(sourceFile), scope: node.parent })
      byName.set(node.name.text, entries)
    }
    ts.forEachChild(node, visit)
  }
  visit(sourceFile)
  return byName
}

export function hasModifier(node, kind) {
  return node.modifiers?.some((modifier) => modifier.kind === kind) ?? false
}

export function addExport(exportsByName, exportedName, descriptor) {
  const entries = exportsByName.get(exportedName) ?? []
  entries.push(descriptor)
  exportsByName.set(exportedName, entries)
}

export function collectModuleLinkage(context, root) {
  const importBindings = new Map()
  const exportsByName = new Map()
  const exportStars = []

  for (const statement of context.sourceFile.statements) {
    if (ts.isImportDeclaration(statement) && ts.isStringLiteral(statement.moduleSpecifier)) {
      const moduleSpecifier = statement.moduleSpecifier.text
      const targetRelativePath = resolveLocalModule(root, context.relativePath, moduleSpecifier)
      const local = moduleSpecifier.startsWith('.')
      const clause = statement.importClause
      if (!clause || clause.isTypeOnly) continue
      if (clause.name) {
        importBindings.set(clause.name.text, { importedName: 'default', local, moduleSpecifier, targetRelativePath })
      }
      const namedBindings = clause.namedBindings
      if (namedBindings && ts.isNamespaceImport(namedBindings)) {
        importBindings.set(namedBindings.name.text, { importedName: '*', local, moduleSpecifier, targetRelativePath })
      } else if (namedBindings && ts.isNamedImports(namedBindings)) {
        for (const element of namedBindings.elements) {
          if (element.isTypeOnly) continue
          importBindings.set(element.name.text, {
            importedName: element.propertyName?.text ?? element.name.text,
            local,
            moduleSpecifier,
            targetRelativePath,
          })
        }
      }
      continue
    }

    if ((ts.isFunctionDeclaration(statement) || ts.isClassDeclaration(statement)) && statement.name && hasModifier(statement, ts.SyntaxKind.ExportKeyword)) {
      addExport(exportsByName, hasModifier(statement, ts.SyntaxKind.DefaultKeyword) ? 'default' : statement.name.text, {
        kind: 'local',
        localName: statement.name.text,
      })
      continue
    }

    if (ts.isVariableStatement(statement) && hasModifier(statement, ts.SyntaxKind.ExportKeyword)) {
      for (const declaration of statement.declarationList.declarations) {
        if (ts.isIdentifier(declaration.name)) {
          addExport(exportsByName, declaration.name.text, { kind: 'local', localName: declaration.name.text })
        }
      }
      continue
    }

    if (ts.isExportAssignment(statement) && !statement.isExportEquals) {
      addExport(exportsByName, 'default', { expression: statement.expression, kind: 'expression' })
      continue
    }

    if (!ts.isExportDeclaration(statement) || statement.isTypeOnly) continue
    const moduleSpecifier = statement.moduleSpecifier && ts.isStringLiteral(statement.moduleSpecifier)
      ? statement.moduleSpecifier.text
      : null
    const targetRelativePath = moduleSpecifier
      ? resolveLocalModule(root, context.relativePath, moduleSpecifier)
      : null
    if (!statement.exportClause) {
      if (moduleSpecifier?.startsWith('.')) exportStars.push({ moduleSpecifier, targetRelativePath })
      continue
    }
    if (!ts.isNamedExports(statement.exportClause)) continue
    for (const element of statement.exportClause.elements) {
      if (element.isTypeOnly) continue
      const exportedName = element.name.text
      const importedName = element.propertyName?.text ?? element.name.text
      if (moduleSpecifier) {
        addExport(exportsByName, exportedName, {
          importedName,
          kind: 'reexport',
          local: moduleSpecifier.startsWith('.'),
          moduleSpecifier,
          targetRelativePath,
        })
      } else {
        addExport(exportsByName, exportedName, { kind: 'local', localName: importedName })
      }
    }
  }

  context.importBindings = importBindings
  context.exportsByName = exportsByName
  context.exportStars = exportStars
}

export function topLevelLocalDefinitions(context, localName, seen) {
  const definitions = []
  for (const entry of context.functions.get(localName) ?? []) {
    if (entry.scope === context.sourceFile) definitions.push({ node: entry.node, owner: context })
  }
  for (const entry of context.classes.get(localName) ?? []) {
    if (entry.scope === context.sourceFile) definitions.push({ node: entry.node, owner: context })
  }
  for (const binding of context.bindings) {
    if (binding.name === localName && binding.scope === context.sourceFile && binding.initializer) {
      definitions.push({ node: binding.initializer, owner: context })
    }
  }
  if (definitions.length > 0) return definitions
  const imported = context.importBindings.get(localName)
  return imported ? resolveImportedBinding(imported, context, seen) : []
}

export function resolveExportedSymbol(context, exportedName, seen = new Set()) {
  const key = `${context.relativePath}:export:${exportedName}`
  if (seen.has(key)) return []
  const nextSeen = new Set(seen).add(key)
  const definitions = []

  for (const descriptor of context.exportsByName.get(exportedName) ?? []) {
    if (descriptor.kind === 'local') {
      definitions.push(...topLevelLocalDefinitions(context, descriptor.localName, nextSeen))
    } else if (descriptor.kind === 'expression') {
      definitions.push({ node: descriptor.expression, owner: context })
    } else if (descriptor.kind === 'reexport' && descriptor.local && descriptor.targetRelativePath) {
      const target = context.contextsByRelativePath.get(descriptor.targetRelativePath)
      if (target) definitions.push(...resolveExportedSymbol(target, descriptor.importedName, nextSeen))
    }
  }

  for (const descriptor of context.exportStars) {
    if (!descriptor.targetRelativePath) continue
    const target = context.contextsByRelativePath.get(descriptor.targetRelativePath)
    if (target) definitions.push(...resolveExportedSymbol(target, exportedName, nextSeen))
  }
  return definitions
}

export function resolveImportedBinding(binding, context, seen = new Set()) {
  if (!binding.local || !binding.targetRelativePath || binding.importedName === '*') return []
  const target = context.contextsByRelativePath.get(binding.targetRelativePath)
  return target ? resolveExportedSymbol(target, binding.importedName, seen) : []
}

export function importedDefinitions(identifier, context, seen = new Set()) {
  const binding = context.importBindings.get(identifier.text)
  return binding ? resolveImportedBinding(binding, context, seen) : []
}

export function resolveNamedFunction(identifier, functions, sourceFile) {
  const referencePosition = identifier.getStart(sourceFile)
  return (functions.get(identifier.text) ?? [])
    .map((entry) => ({ ...entry, distance: ancestorDistance(identifier, entry.scope) }))
    .filter((entry) => entry.distance !== null && (entry.hoisted || entry.position <= referencePosition))
    .sort((left, right) => {
      if (left.distance !== right.distance) return left.distance - right.distance
      return right.position - left.position
    })[0] ?? null
}

export function isNamedFunctionDefinition(node) {
  if (ts.isFunctionDeclaration(node)) return true
  return (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) &&
    ts.isVariableDeclaration(node.parent) &&
    ts.isIdentifier(node.parent.name)
}

export function visitExecutedSubtree(root, visitor) {
  function visit(node, isRoot = false) {
    if (!isRoot && isNamedFunctionDefinition(node)) return
    visitor(node)
    if (ts.isClassDeclaration(node) || ts.isClassExpression(node)) {
      // Defining a class evaluates heritage, computed names, decorators, static
      // fields, and static blocks. Instance fields and the constructor run on
      // `new`; methods run only when invoked.
      for (const modifier of node.modifiers ?? []) if (ts.isDecorator(modifier)) visit(modifier)
      for (const heritage of node.heritageClauses ?? []) visit(heritage)
      for (const member of node.members) {
        for (const modifier of member.modifiers ?? []) if (ts.isDecorator(modifier)) visit(modifier)
        if (member.name && ts.isComputedPropertyName(member.name)) visit(member.name.expression)
        if (ts.isClassStaticBlockDeclaration(member)) visit(member.body)
        else if (ts.isPropertyDeclaration(member) && hasModifier(member, ts.SyntaxKind.StaticKeyword) && member.initializer) {
          const initializer = unwrapExpression(member.initializer)
          if (!ts.isArrowFunction(initializer) && !ts.isFunctionExpression(initializer)) visit(member.initializer)
        }
      }
      return
    }
    ts.forEachChild(node, (child) => visit(child, false))
  }
  visit(root, true)
}

export function resolveClassDefinitions(node, context, seen = new Set()) {
  const expression = unwrapExpression(node)
  if (ts.isClassDeclaration(expression) || ts.isClassExpression(expression)) return new Set([expression])
  if (ts.isPropertyAccessExpression(expression) || ts.isElementAccessExpression(expression)) {
    const receiver = memberReceiver(expression)
    const exportedName = resolvedMemberName(expression, context)
    if (!receiver || !ts.isIdentifier(receiver) || !exportedName) return new Set()
    const namespace = context.importBindings.get(receiver.text)
    if (!namespace?.local || namespace.importedName !== '*' || !namespace.targetRelativePath) return new Set()
    const target = context.contextsByRelativePath.get(namespace.targetRelativePath)
    const classes = new Set()
    for (const definition of target ? resolveExportedSymbol(target, exportedName, seen) : []) {
      for (const resolved of resolveClassDefinitions(definition.node, definition.owner, seen)) classes.add(resolved)
    }
    return classes
  }
  if (!ts.isIdentifier(expression)) return new Set()
  const key = `${context.relativePath}:class:${expression.text}:${expression.getStart(context.sourceFile)}`
  if (seen.has(key)) return new Set()
  const nextSeen = new Set(seen).add(key)
  const classes = new Set()
  for (const entry of context.classes.get(expression.text) ?? []) {
    if (ancestorDistance(expression, entry.scope) !== null && entry.position <= expression.getStart(context.sourceFile)) classes.add(entry.node)
  }
  for (const definition of definitionExpressions(expression, context)) {
    const owner = context.contextsBySourceFile.get(definition.sourceFile) ?? context
    for (const resolved of resolveClassDefinitions(definition.expression, owner, nextSeen)) classes.add(resolved)
  }
  for (const definition of importedDefinitions(expression, context, nextSeen)) {
    for (const resolved of resolveClassDefinitions(definition.node, definition.owner, nextSeen)) classes.add(resolved)
  }
  return classes
}

export function resolveInstanceClasses(node, context, seen = new Set()) {
  const expression = unwrapExpression(node)
  if (ts.isNewExpression(expression)) return resolveClassDefinitions(expression.expression, context, seen)
  if (ts.isCallExpression(expression)) {
    const key = `${context.relativePath}:instance-call:${expression.getStart(context.sourceFile)}`
    if (seen.has(key)) return new Set()
    const nextSeen = new Set(seen).add(key)
    const classes = new Set()
    for (const callable of resolveCallableFunctions(expression.expression, context, nextSeen)) {
      const owner = context.contextsBySourceFile.get(callable.getSourceFile()) ?? context
      visitExecutedSubtree(callable, (part) => {
        if (!ts.isReturnStatement(part) || !part.expression) return
        for (const resolved of resolveInstanceClasses(part.expression, owner, nextSeen)) classes.add(resolved)
      })
    }
    return classes
  }
  if (!ts.isIdentifier(expression)) return new Set()
  const key = `${context.relativePath}:instance:${expression.text}:${expression.getStart(context.sourceFile)}`
  if (seen.has(key)) return new Set()
  const nextSeen = new Set(seen).add(key)
  const classes = new Set()
  for (const definition of definitionExpressions(expression, context)) {
    const owner = context.contextsBySourceFile.get(definition.sourceFile) ?? context
    for (const resolved of resolveInstanceClasses(definition.expression, owner, nextSeen)) classes.add(resolved)
  }
  return classes
}

export function enclosingClass(node) {
  for (let current = node.parent; current; current = current.parent) {
    if (ts.isClassDeclaration(current) || ts.isClassExpression(current)) return current
  }
  return null
}

export function classCallableMembers(classNode, name, context, staticOnly = false) {
  const members = []
  for (const member of classNode.members) {
    if (!member.name || (staticOnly && !hasModifier(member, ts.SyntaxKind.StaticKeyword))) continue
    const memberKey = ts.isIdentifier(member.name) || ts.isStringLiteral(member.name)
      ? member.name.text
      : ts.isComputedPropertyName(member.name) ? evaluateString(member.name.expression, context) : null
    if (memberKey !== name) continue
    if (ts.isMethodDeclaration(member) || ts.isGetAccessorDeclaration(member) || ts.isSetAccessorDeclaration(member)) members.push(member)
    else if (ts.isPropertyDeclaration(member) && member.initializer) {
      const initializer = unwrapExpression(member.initializer)
      if (ts.isArrowFunction(initializer) || ts.isFunctionExpression(initializer)) members.push(initializer)
    }
  }
  return members
}

export function classHierarchyCallableMembers(classNode, name, context, staticOnly = false, seen = new Set()) {
  if (seen.has(classNode)) return []
  const nextSeen = new Set(seen).add(classNode)
  const members = classCallableMembers(classNode, name, context, staticOnly)
  if (members.length > 0) return members
  for (const heritage of classNode.heritageClauses ?? []) {
    if (heritage.token !== ts.SyntaxKind.ExtendsKeyword) continue
    for (const base of heritage.types) {
      for (const baseClass of resolveClassDefinitions(base.expression, context)) {
        const owner = context.contextsBySourceFile.get(baseClass.getSourceFile()) ?? context
        members.push(...classHierarchyCallableMembers(baseClass, name, owner, staticOnly, nextSeen))
      }
    }
  }
  return members
}

export function superCallableMembers(classNode, name, context) {
  const members = []
  for (const heritage of classNode.heritageClauses ?? []) {
    if (heritage.token !== ts.SyntaxKind.ExtendsKeyword) continue
    for (const base of heritage.types) {
      for (const baseClass of resolveClassDefinitions(base.expression, context)) {
        const owner = context.contextsBySourceFile.get(baseClass.getSourceFile()) ?? context
        members.push(...classHierarchyCallableMembers(baseClass, name, owner))
      }
    }
  }
  return members
}
