import ts from 'typescript'
import { unwrapExpression, memberName, memberReceiver, resolvedMemberName, enclosingClass, classHierarchyCallableMembers, superCallableMembers, resolveClassDefinitions, resolveInstanceClasses, resolveExportedSymbol, resolveLexicalBinding, resolveNamedFunction, importedDefinitions, compactSource, hasModifier, visitExecutedSubtree, executionRoot, parseTypeScriptSource, moduleSpecifiers, resolveLocalModule, lexicalBindings, assignmentRecords, namedClasses, namedFunctions, collectModuleLinkage } from './forward-schema-typescript-bindings.mjs'
import { normalizeSql, DDL_PATTERN, DATA_MUTATION_PATTERN, FORMDESK_IMAGE_IMMUTABILITY_TRIGGER } from './forward-schema-sql.mjs'
import { readRequired, declaresImageAssetsTable } from './forward-schema-sqlite.mjs'

export function resolveCallableFunctions(node, context, seen = new Set()) {
  const expression = unwrapExpression(node)
  if (
    ts.isFunctionDeclaration(expression) ||
    ts.isFunctionExpression(expression) ||
    ts.isArrowFunction(expression)
  ) return new Set([expression])
  if (
    ts.isCallExpression(expression) &&
    memberName(expression.expression) === 'bind'
  ) {
    const receiver = memberReceiver(expression.expression)
    return receiver ? resolveCallableFunctions(receiver, context, seen) : new Set()
  }
  if (ts.isPropertyAccessExpression(expression) || ts.isElementAccessExpression(expression)) {
    const receiver = memberReceiver(expression)
    const importedMember = resolvedMemberName(expression, context)
    if ((receiver?.kind === ts.SyntaxKind.ThisKeyword || receiver?.kind === ts.SyntaxKind.SuperKeyword) && importedMember) {
      const classNode = enclosingClass(expression)
      if (classNode) {
        const targets = receiver.kind === ts.SyntaxKind.ThisKeyword
          ? classHierarchyCallableMembers(classNode, importedMember, context)
          : superCallableMembers(classNode, importedMember, context)
        return new Set(targets)
      }
    }
    if (receiver && importedMember) {
      const targets = new Set()
      if (ts.isIdentifier(receiver)) {
        for (const classNode of resolveClassDefinitions(receiver, context)) {
          const owner = context.contextsBySourceFile.get(classNode.getSourceFile()) ?? context
          for (const member of classHierarchyCallableMembers(classNode, importedMember, owner, true)) targets.add(member)
        }
      }
      for (const classNode of resolveInstanceClasses(receiver, context)) {
        const owner = context.contextsBySourceFile.get(classNode.getSourceFile()) ?? context
        for (const member of classHierarchyCallableMembers(classNode, importedMember, owner)) targets.add(member)
      }
      if (targets.size > 0) return targets
    }
    if (receiver && ts.isIdentifier(receiver) && importedMember) {
      const namespace = context.importBindings.get(receiver.text)
      if (namespace?.local && namespace.importedName === '*' && namespace.targetRelativePath) {
        const target = context.contextsByRelativePath.get(namespace.targetRelativePath)
        const targets = new Set()
        for (const definition of target ? resolveExportedSymbol(target, importedMember, seen) : []) {
          for (const callable of resolveCallableFunctions(definition.node, definition.owner, seen)) targets.add(callable)
        }
        return targets
      }
    }
    return new Set()
  }
  if (!ts.isIdentifier(expression)) return new Set()

  const key = `${context.relativePath}:callable:${expression.text}:${expression.getStart(context.sourceFile)}`
  if (seen.has(key)) return new Set()
  const nextSeen = new Set(seen).add(key)
  const targets = new Set()
  const lexicalBinding = resolveLexicalBinding(expression, context.bindings, context.sourceFile)
  const named = lexicalBinding
    ? null
    : resolveNamedFunction(expression, context.functions, context.sourceFile)?.node
  if (named) targets.add(named)
  for (const definition of definitionExpressions(expression, context)) {
    const owner = context.contextsBySourceFile.get(definition.sourceFile) ?? context
    for (const target of resolveCallableFunctions(definition.expression, owner, nextSeen)) targets.add(target)
  }
  if (!lexicalBinding && !named) {
    for (const definition of importedDefinitions(expression, context, nextSeen)) {
      for (const target of resolveCallableFunctions(definition.node, definition.owner, nextSeen)) targets.add(target)
    }
  }
  return targets
}

export function startupRoots(context, entrypoints) {
  const { functions, sourceFile } = context
  const configured = entrypoints.flatMap((name) => functions.get(name) ?? [])
  const topLevel = configured.filter((entry) => entry.scope === sourceFile)
  const entrypointRoots = (topLevel.length > 0 ? topLevel : configured).map((entry) => entry.node)
  const moduleEvaluationRoots = [...context.contextsBySourceFile.values()].map((candidate) => candidate.sourceFile)
  const roots = [...new Set([
    ...(entrypointRoots.length > 0 ? entrypointRoots : [sourceFile]),
    ...moduleEvaluationRoots,
  ])]

  const reachable = new Set(roots)
  const unresolvedConstructors = []
  const constructedClasses = new Set()
  for (const candidate of context.contextsBySourceFile.values()) candidate.startupFunctionNodes = reachable
  const queue = [...roots]
  function enqueue(node) {
    if (!node || reachable.has(node)) return
    reachable.add(node)
    queue.push(node)
  }
  function enqueueClassConstruction(classNode) {
    if (constructedClasses.has(classNode)) return
    constructedClasses.add(classNode)
    const classOwner = context.contextsBySourceFile.get(classNode.getSourceFile()) ?? context
    for (const heritage of classNode.heritageClauses ?? []) {
      if (heritage.token !== ts.SyntaxKind.ExtendsKeyword) continue
      for (const base of heritage.types) {
        const bases = resolveClassDefinitions(base.expression, classOwner)
        if (bases.size === 0 && isLocalImportedCallable(base.expression, classOwner)) {
          unresolvedConstructors.push({
            description: `unresolved startup base class: ${compactSource(base.getText(classOwner.sourceFile))}`,
            fingerprint: `unresolved-base-class:${expressionFingerprint(base, classOwner)}`,
          })
        }
        for (const resolved of bases) enqueueClassConstruction(resolved)
      }
    }
    for (const member of classNode.members) {
      if (ts.isConstructorDeclaration(member)) enqueue(member)
      else if (ts.isPropertyDeclaration(member) && !hasModifier(member, ts.SyntaxKind.StaticKeyword) && member.initializer) {
        const initializer = unwrapExpression(member.initializer)
        if (!ts.isArrowFunction(initializer) && !ts.isFunctionExpression(initializer)) enqueue(member.initializer)
      }
    }
  }
  while (queue.length > 0) {
    const current = queue.shift()
    const owner = context.contextsBySourceFile.get(current.getSourceFile()) ?? context
    visitExecutedSubtree(current, (node) => {
      if (ts.isPropertyAccessExpression(node) || ts.isElementAccessExpression(node)) {
        const receiver = memberReceiver(node)
        const member = resolvedMemberName(node, owner)
        const classes = receiver?.kind === ts.SyntaxKind.ThisKeyword
          ? [enclosingClass(node)].filter(Boolean)
          : receiver?.kind === ts.SyntaxKind.SuperKeyword
            ? [enclosingClass(node)].filter(Boolean)
            : receiver && ts.isIdentifier(receiver)
              ? [...resolveClassDefinitions(receiver, owner), ...resolveInstanceClasses(receiver, owner)] : []
        for (const classNode of classes) {
          const classOwner = context.contextsBySourceFile.get(classNode.getSourceFile()) ?? owner
          const accessors = receiver?.kind === ts.SyntaxKind.SuperKeyword
            ? superCallableMembers(classNode, member, classOwner)
            : classHierarchyCallableMembers(classNode, member, classOwner)
          for (const callable of member ? accessors : []) {
            if (ts.isGetAccessorDeclaration(callable) || ts.isSetAccessorDeclaration(callable)) enqueue(callable)
          }
        }
      }
      if (ts.isNewExpression(node)) {
        const classes = resolveClassDefinitions(node.expression, owner)
        if (classes.size === 0 && (
          isLocalImportedCallable(node.expression, owner) ||
          node.arguments?.some((argument) => isDatabaseHandleExpression(argument, owner))
        )) {
          unresolvedConstructors.push({
            description: `unresolved startup constructor: ${compactSource(node.getText(owner.sourceFile))}`,
            fingerprint: `unresolved-constructor:${expressionFingerprint(node, owner)}`,
          })
        }
        for (const classNode of classes) enqueueClassConstruction(classNode)
      }
      if (!ts.isCallExpression(node)) return
      const callee = unwrapExpression(node.expression)
      const invocationMethod = memberName(callee)
      const callable = invocationMethod === 'call' || invocationMethod === 'apply'
        ? memberReceiver(callee)
        : callee
      if (!callable) return
      const calledFunctions = new Set(resolveCallableFunctions(callable, owner))
      const instanceReceiver = memberReceiver(callable)
      if (instanceReceiver &&
          resolveInstanceClasses(instanceReceiver, owner).size > 0 && calledFunctions.size === 0) {
        unresolvedConstructors.push({
          description: `unresolved startup instance call: ${compactSource(node.getText(owner.sourceFile))}`,
          fingerprint: `unresolved-instance-call:${expressionFingerprint(node, owner)}`,
        })
      }
      if (memberReceiver(callable)?.kind === ts.SyntaxKind.ThisKeyword && calledFunctions.size === 0 &&
          (resolvedMemberName(callable, owner) === null || suspiciousUnresolvedStartupCall(node, owner))) {
        unresolvedConstructors.push({
          description: `unresolved startup instance call: ${compactSource(node.getText(owner.sourceFile))}`,
          fingerprint: `unresolved-instance-call:${expressionFingerprint(node, owner)}`,
        })
      }
      if (invocationMethod && traversedCollectionCallbackMethods.has(invocationMethod)) {
        for (const argument of node.arguments) {
          for (const callback of resolveCallableFunctions(argument, owner)) calledFunctions.add(callback)
        }
      }
      for (const called of calledFunctions) enqueue(called)
    })
  }
  return { roots: [...reachable], unresolvedConstructors }
}

export function topLevelInitializers(sourceFile) {
  const initializers = []
  for (const statement of sourceFile.statements) {
    if (!ts.isVariableStatement(statement)) continue
    for (const declaration of statement.declarationList.declarations) {
      if (ts.isIdentifier(declaration.name) && declaration.initializer) {
        initializers.push({
          expression: declaration.initializer,
          name: declaration.name.text,
          operator: ts.SyntaxKind.EqualsToken,
          sourceFile,
        })
      }
    }
  }
  return initializers
}

export function assignmentCanAffectReference(entry, identifier, context) {
  const referenceRoot = executionRoot(identifier, context.sourceFile)
  if (entry.executionRoot === context.sourceFile) {
    return referenceRoot === context.sourceFile
      ? entry.position < identifier.getStart(context.sourceFile)
      : true
  }
  if (entry.executionRoot === referenceRoot) {
    return entry.position < identifier.getStart(context.sourceFile)
  }
  return context.startupFunctionNodes?.has(entry.executionRoot) ?? false
}

export function definitionExpressions(identifier, context) {
  const binding = resolveLexicalBinding(identifier, context.bindings, context.sourceFile)
  if (binding) {
    const assignments = context.assignments
      .filter((entry) => entry.binding === binding && assignmentCanAffectReference(entry, identifier, context))
      .sort((left, right) => left.position - right.position)
    const definitions = []
    if (binding.initializer) definitions.push({ expression: binding.initializer, operator: ts.SyntaxKind.EqualsToken })
    definitions.push(...assignments)
    return definitions
  }
  const imported = importedDefinitions(identifier, context).map((definition) => ({
    expression: definition.node,
    operator: ts.SyntaxKind.EqualsToken,
    sourceFile: definition.owner.sourceFile,
  }))
  if (imported.length > 0) return imported
  return context.globalInitializers.get(identifier.text) ?? []
}

export function evaluateString(node, context, seen = new Set()) {
  const expression = unwrapExpression(node)
  if (ts.isStringLiteral(expression) || ts.isNoSubstitutionTemplateLiteral(expression)) return expression.text
  if (ts.isTemplateExpression(expression)) {
    let value = expression.head.text
    for (const span of expression.templateSpans) {
      const substitution = evaluateString(span.expression, context, seen)
      if (substitution === null) return null
      value += substitution + span.literal.text
    }
    return value
  }
  if (ts.isBinaryExpression(expression) && expression.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = evaluateString(expression.left, context, seen)
    const right = evaluateString(expression.right, context, seen)
    return left === null || right === null ? null : left + right
  }
  if (ts.isCallExpression(expression)) {
    const callee = unwrapExpression(expression.expression)
    if (ts.isPropertyAccessExpression(callee) && callee.name.text === 'join') {
      const array = unwrapExpression(callee.expression)
      if (!ts.isArrayLiteralExpression(array)) return null
      const separator = expression.arguments.length === 0 ? ',' : evaluateString(expression.arguments[0], context, seen)
      if (separator === null) return null
      const values = array.elements.map((element) => evaluateString(element, context, seen))
      return values.some((value) => value === null) ? null : values.join(separator)
    }
    return null
  }
  if (!ts.isIdentifier(expression)) return null

  const key = `${context.relativePath}:${expression.text}`
  if (seen.has(key)) return null
  const definitions = definitionExpressions(expression, context)
  if (definitions.length === 0 || definitions.some((entry) => entry.operator !== ts.SyntaxKind.EqualsToken)) return null
  const nextSeen = new Set(seen).add(key)
  const values = definitions.map((entry) => {
    const owner = context.contextsBySourceFile.get(entry.sourceFile) ?? context
    return evaluateString(entry.expression, owner, nextSeen)
  })
  return values.every((value) => value !== null && value === values[0]) ? values[0] : null
}

export function expressionFingerprint(node, context, seen = new Set()) {
  const expression = unwrapExpression(node)
  const constant = evaluateString(expression, context)
  if (constant !== null) return `constant:${JSON.stringify(constant)}`
  if (ts.isCallExpression(expression)) {
    const callee = unwrapExpression(expression.expression)
    const dependency = ts.isIdentifier(callee)
      ? compactSource(resolveNamedFunction(callee, context.functions, context.sourceFile)?.node?.getText(context.sourceFile) ?? '')
      : ''
    return `call:${expressionFingerprint(callee, context, seen)}(${expression.arguments
      .map((argument) => expressionFingerprint(argument, context, seen))
      .join(',')})${dependency ? `=>${dependency}` : ''}`
  }
  if (ts.isPropertyAccessExpression(expression)) {
    return `${expressionFingerprint(expression.expression, context, seen)}.${expression.name.text}`
  }
  if (ts.isElementAccessExpression(expression)) {
    return `${expressionFingerprint(expression.expression, context, seen)}[${expression.argumentExpression
      ? expressionFingerprint(expression.argumentExpression, context, seen)
      : ''}]`
  }
  if (ts.isBinaryExpression(expression)) {
    return `${expressionFingerprint(expression.left, context, seen)}${ts.tokenToString(expression.operatorToken.kind) ?? '?'}${expressionFingerprint(expression.right, context, seen)}`
  }
  if (ts.isArrayLiteralExpression(expression)) {
    return `[${expression.elements.map((element) => expressionFingerprint(element, context, seen)).join(',')}]`
  }
  if (ts.isTemplateExpression(expression)) {
    return `template:${compactSource(expression.getText(context.sourceFile))}:${expression.templateSpans
      .map((span) => expressionFingerprint(span.expression, context, seen))
      .join('|')}`
  }
  if (!ts.isIdentifier(expression)) return compactSource(expression.getText(context.sourceFile))
  const key = `${context.relativePath}:${expression.text}`
  if (seen.has(key)) return `${expression.text}:cycle`
  const nextSeen = new Set(seen).add(key)
  const definitions = definitionExpressions(expression, context)
  if (definitions.length === 0) return `${expression.text}:unresolved`
  return `${expression.text}=>${definitions.map((entry) => {
    const owner = context.contextsBySourceFile.get(entry.sourceFile) ?? context
    return `${ts.tokenToString(entry.operator) ?? entry.operator}:${expressionFingerprint(entry.expression, owner, nextSeen)}`
  }).join('|')}`
}

export function isDatabaseHandleExpression(node, context, seen = new Set()) {
  const expression = unwrapExpression(node)
  if (!ts.isIdentifier(expression)) return false
  if (/(?:^|_)(?:db|database|sqlite|connection)$/i.test(expression.text) || /Db$/.test(expression.text)) {
    return true
  }
  const key = `${context.relativePath}:database-handle:${expression.text}`
  if (seen.has(key)) return false
  const nextSeen = new Set(seen).add(key)
  return definitionExpressions(expression, context).some((definition) => {
    const owner = context.contextsBySourceFile.get(definition.sourceFile) ?? context
    return isDatabaseHandleExpression(definition.expression, owner, nextSeen)
  })
}

export function isSqlLikeExpression(node, context) {
  const value = evaluateString(node, context)
  if (value === null) return false
  const statement = normalizeSql(value)
  return DDL_PATTERN.test(statement) || DATA_MUTATION_PATTERN.test(statement) ||
    /^(?:pragma|vacuum|reindex|attach|detach|begin|commit|rollback)\b/.test(statement)
}

export function isCallbackExpression(node, context) {
  const expression = unwrapExpression(node)
  return ts.isFunctionExpression(expression) || ts.isArrowFunction(expression) ||
    resolveCallableFunctions(expression, context).size > 0
}

export function isInlineCallbackExpression(node) {
  const expression = unwrapExpression(node)
  return ts.isFunctionExpression(expression) || ts.isArrowFunction(expression)
}

export const traversedCollectionCallbackMethods = new Set([
  'every', 'filter', 'find', 'findIndex', 'flatMap', 'forEach', 'map', 'reduce', 'reduceRight', 'some',
])

export function isLocalImportedCallable(node, context) {
  const expression = unwrapExpression(node)
  if (ts.isIdentifier(expression)) {
    if (
      resolveLexicalBinding(expression, context.bindings, context.sourceFile) ||
      resolveNamedFunction(expression, context.functions, context.sourceFile)
    ) return false
    return context.importBindings.get(expression.text)?.local === true
  }
  if (ts.isPropertyAccessExpression(expression) || ts.isElementAccessExpression(expression)) {
    const receiver = memberReceiver(expression)
    return Boolean(
      receiver && ts.isIdentifier(receiver) &&
      !resolveLexicalBinding(receiver, context.bindings, context.sourceFile) &&
      !resolveNamedFunction(receiver, context.functions, context.sourceFile) &&
      context.importBindings.get(receiver.text)?.local === true,
    )
  }
  return false
}

export function relativeDynamicImportSpecifier(node, context) {
  const expression = unwrapExpression(node.expression)
  if (expression.kind !== ts.SyntaxKind.ImportKeyword || node.arguments.length !== 1) return null
  const specifier = evaluateString(node.arguments[0], context)
  return specifier?.startsWith('.') ? specifier : null
}

export function suspiciousUnresolvedStartupCall(node, context) {
  const callee = unwrapExpression(node.expression)
  const invocationMethod = resolvedMemberName(callee, context)
  const callable = invocationMethod === 'call' || invocationMethod === 'apply'
    ? memberReceiver(callee)
    : callee
  if (!callable || resolveCallableFunctions(callable, context).size > 0) return false

  const receiver = memberReceiver(callable)
  const receiverIsDatabase = Boolean(receiver && isDatabaseHandleExpression(receiver, context))
  const carriesDatabase = node.arguments.some((argument) => isDatabaseHandleExpression(argument, context))
  const carriesSql = node.arguments.some((argument) => isSqlLikeExpression(argument, context))
  const carriesCallback = node.arguments.some((argument) => isCallbackExpression(argument, context))
  const callbacksAreTraversed = Boolean(
    invocationMethod && traversedCollectionCallbackMethods.has(invocationMethod) && receiver &&
    !receiverIsDatabase && !carriesDatabase && !carriesSql &&
    node.arguments.some((argument) => isCallbackExpression(argument, context)) &&
    node.arguments
      .filter((argument) => isCallbackExpression(argument, context))
      .every((argument) => isInlineCallbackExpression(argument) || resolveCallableFunctions(argument, context).size > 0),
  )
  return isLocalImportedCallable(callable, context) || receiverIsDatabase || carriesSql ||
    (carriesCallback && !callbacksAreTraversed) ||
    (carriesDatabase && ts.isIdentifier(unwrapExpression(callable)))
}

export function resolveSqlSinkKinds(node, context, seen = new Set()) {
  const expression = unwrapExpression(node)
  const method = resolvedMemberName(expression, context)
  if (
    (ts.isPropertyAccessExpression(expression) || ts.isElementAccessExpression(expression)) &&
    ['exec', 'prepare'].includes(method)
  ) {
    return new Set([method])
  }
  if (
    ts.isCallExpression(expression) &&
    memberName(expression.expression) === 'bind'
  ) {
    const receiver = memberReceiver(expression.expression)
    return receiver ? resolveSqlSinkKinds(receiver, context, seen) : new Set()
  }
  if (!ts.isIdentifier(expression)) return new Set()
  const lexicalBinding = resolveLexicalBinding(expression, context.bindings, context.sourceFile)
  if (
    lexicalBinding?.kind === 'destructure' &&
    ['exec', 'prepare'].includes(lexicalBinding.destructuredProperty) &&
    isDatabaseHandleExpression(lexicalBinding.destructuredFrom, context)
  ) {
    return new Set([lexicalBinding.destructuredProperty])
  }
  const key = `${context.relativePath}:${expression.text}`
  if (seen.has(key)) return new Set()
  const nextSeen = new Set(seen).add(key)
  const result = new Set()
  for (const definition of definitionExpressions(expression, context)) {
    const owner = context.contextsBySourceFile.get(definition.sourceFile) ?? context
    for (const kind of resolveSqlSinkKinds(definition.expression, owner, nextSeen)) result.add(kind)
  }
  return result
}

export function resolveSqlInvocation(node, context) {
  const callee = unwrapExpression(node.expression)
  const invocationMethod = resolvedMemberName(callee, context)
  if (invocationMethod === 'call' || invocationMethod === 'apply') {
    const receiver = memberReceiver(callee)
    const sinkKinds = receiver ? resolveSqlSinkKinds(receiver, context) : new Set()
    if (sinkKinds.size === 0) return null
    if (invocationMethod === 'call') {
      return { sinkKinds, sqlArgument: node.arguments[1] ?? null }
    }
    const appliedArguments = node.arguments[1] ? unwrapExpression(node.arguments[1]) : null
    return {
      sinkKinds,
      sqlArgument: appliedArguments && ts.isArrayLiteralExpression(appliedArguments)
        ? appliedArguments.elements[0] ?? null
        : null,
    }
  }

  const sinkKinds = resolveSqlSinkKinds(callee, context)
  return sinkKinds.size === 0 ? null : { sinkKinds, sqlArgument: node.arguments[0] ?? null }
}

export function loadModuleGraph(root, sourceSpecs) {
  const records = new Map()
  const queue = sourceSpecs.map((spec) => spec.relativePath)
  while (queue.length > 0) {
    const relativePath = queue.shift()
    if (records.has(relativePath)) continue
    const source = readRequired(root, relativePath)
    const sourceFile = parseTypeScriptSource(source, relativePath)
    records.set(relativePath, { relativePath, sourceFile })
    for (const moduleSpecifier of moduleSpecifiers(sourceFile)) {
      if (!moduleSpecifier.startsWith('.')) continue
      const importedPath = resolveLocalModule(root, relativePath, moduleSpecifier)
      if (importedPath && !records.has(importedPath)) queue.push(importedPath)
    }
  }
  return records
}

export function buildDatabaseAnalyses(root, sourceSpecs) {
  const moduleRecords = loadModuleGraph(root, sourceSpecs)
  const entries = sourceSpecs.map((spec) => ({ ...spec, sourceFile: moduleRecords.get(spec.relativePath).sourceFile }))
  const globalInitializers = new Map()
  for (const entry of entries) {
    for (const initializer of topLevelInitializers(entry.sourceFile)) {
      const values = globalInitializers.get(initializer.name) ?? []
      values.push(initializer)
      globalInitializers.set(initializer.name, values)
    }
  }
  const contextsBySourceFile = new Map()
  const contextsByRelativePath = new Map()
  for (const record of moduleRecords.values()) {
    const bindings = lexicalBindings(record.sourceFile)
    const context = {
      assignments: assignmentRecords(record.sourceFile, bindings),
      bindings,
      contextsBySourceFile,
      contextsByRelativePath,
      classes: namedClasses(record.sourceFile),
      functions: namedFunctions(record.sourceFile),
      globalInitializers,
      relativePath: record.relativePath,
      sourceFile: record.sourceFile,
    }
    contextsBySourceFile.set(record.sourceFile, context)
    contextsByRelativePath.set(record.relativePath, context)
  }
  for (const context of contextsBySourceFile.values()) collectModuleLinkage(context, root)

  return entries.map((entry) => {
    const context = contextsBySourceFile.get(entry.sourceFile)
    const { roots, unresolvedConstructors } = startupRoots(context, entry.entrypoints)
    const statements = []
    let hasImageAssetsDeclaration = false
    const dynamicCalls = [...unresolvedConstructors]
    const visitStartup = (visitor) => roots.forEach((rootNode) => {
      const owner = contextsBySourceFile.get(rootNode.getSourceFile()) ?? context
      visitExecutedSubtree(rootNode, (node) => visitor(node, owner))
    })
    visitStartup((node, nodeContext) => {
      if (!ts.isCallExpression(node)) return
      const dynamicImportSpecifier = relativeDynamicImportSpecifier(node, nodeContext)
      if (dynamicImportSpecifier) {
        dynamicCalls.push({
          description: `startup-reachable relative dynamic import(${JSON.stringify(dynamicImportSpecifier)})`,
          fingerprint: `relative-dynamic-import:${dynamicImportSpecifier}`,
        })
        return
      }
      const callee = unwrapExpression(node.expression)
      const ensureColumn = ts.isIdentifier(callee) && callee.text === 'ensureColumn'
      if (ensureColumn) {
        const values = node.arguments.slice(1, 4).map((argument) => evaluateString(argument, nodeContext))
        if (values.length === 3 && values.every((value) => value !== null)) {
          const [table, , definition] = values
          const normalizedDefinition = normalizeSql(definition)
          statements.push(normalizedDefinition.startsWith('alter table ')
            ? normalizedDefinition
            : normalizeSql(`alter table ${table} add column ${definition}`))
        } else {
          const argumentText = node.arguments.slice(1).map((argument) => compactSource(argument.getText(nodeContext.sourceFile))).join(', ')
          dynamicCalls.push({
            description: `indirect or computed SQL in ensureColumn(${argumentText})`,
            fingerprint: `ensureColumn:${node.arguments.slice(1).map((argument) => expressionFingerprint(argument, nodeContext)).join('|')}`,
          })
        }
      }

      const invocation = resolveSqlInvocation(node, nodeContext)
      if (!invocation) {
        if (!ensureColumn && suspiciousUnresolvedStartupCall(node, nodeContext)) {
          const callText = compactSource(node.getText(nodeContext.sourceFile))
          dynamicCalls.push({
            description: `unresolved startup call carrying a database handle, SQL, or callback: ${callText}`,
            fingerprint: `unresolved-call:${expressionFingerprint(node, nodeContext)}`,
          })
        }
        return
      }
      const { sinkKinds, sqlArgument } = invocation
      const kinds = [...sinkKinds].sort().join('/')
      if (!sqlArgument) {
        dynamicCalls.push({
          description: `indirect or computed SQL arguments in ${kinds} invocation`,
          fingerprint: `${kinds}:${expressionFingerprint(node.expression, nodeContext)}:${compactSource(node.getText(nodeContext.sourceFile))}`,
        })
        return
      }
      const statement = evaluateString(sqlArgument, nodeContext)
      if (statement !== null) {
        const normalized = normalizeSql(statement)
        // Detect prior target tables before raw statement splitting: a semicolon
        // inside a leading SQL comment must not hide an existing declaration.
        // This is an extra rejection check, not broader DDL admission.
        hasImageAssetsDeclaration ||= normalized.split(';').some(part => declaresImageAssetsTable(part.trim()))
        statements.push(...(normalized === FORMDESK_IMAGE_IMMUTABILITY_TRIGGER
          ? [normalized]
          : statement.split(';').map(normalizeSql).filter(Boolean)))
        return
      }
      const argumentText = compactSource(sqlArgument.getText(nodeContext.sourceFile))
      dynamicCalls.push({
        description: `indirect or computed SQL in ${kinds}(${argumentText})`,
        fingerprint: `${kinds}:${expressionFingerprint(node.expression, nodeContext)}:${expressionFingerprint(sqlArgument, nodeContext)}`,
      })
    })
    return {
      context,
      declaresImageAssetsTable: hasImageAssetsDeclaration || statements.some(declaresImageAssetsTable),
      dataMutations: statements.filter((statement) => DATA_MUTATION_PATTERN.test(statement)),
      ddl: new Set(statements.filter((statement) => DDL_PATTERN.test(statement))),
      dynamicCalls,
      relativePath: entry.relativePath,
      sourceFile: entry.sourceFile,
      visitStartup,
    }
  })
}
