import {existsSync, readFileSync} from 'node:fs'
import path from 'node:path'
import ts from 'typescript'
import { statementCounts, normalizeSql, SQLITE_DATA_MUTATION_ALLOWLIST, FORMDESK_IMAGE_IMMUTABILITY_TRIGGER, SQLITE_EXISTING_TABLE_UNIQUE_INDEX_ALLOWLIST, SQLITE_SCHEMA_SOURCES } from './forward-schema-sql.mjs'
import { unwrapExpression, directStringValue, callMethodName, compactSource } from './forward-schema-typescript-bindings.mjs'
import { buildDatabaseAnalyses } from './forward-schema-typescript-analysis.mjs'

export function assertNoNewDynamicSql(database, relativePath, previousCalls, releaseCalls) {
  const previousCounts = statementCounts(previousCalls.map((entry) => entry.fingerprint))
  const releaseCounts = statementCounts(releaseCalls.map((entry) => entry.fingerprint))
  for (const [fingerprint, releaseOccurrences] of releaseCounts) {
    if (releaseOccurrences <= (previousCounts.get(fingerprint) ?? 0)) continue
    const detail = releaseCalls.find((entry) => entry.fingerprint === fingerprint)?.description ?? fingerprint
    throw new Error(
      `Forward-only ${database} schema startup source contains new dynamic SQL in ${relativePath}: ${detail}`,
    )
  }
}

export function matchesMissingColumnGuard(expression, context) {
  const guard = unwrapExpression(expression)
  if (!ts.isPrefixUnaryExpression(guard) || guard.operator !== ts.SyntaxKind.ExclamationToken) return false
  const includesCall = unwrapExpression(guard.operand)
  if (!ts.isCallExpression(includesCall) || includesCall.arguments.length !== 1) return false
  const includesAccess = unwrapExpression(includesCall.expression)
  return ts.isPropertyAccessExpression(includesAccess) &&
    includesAccess.name.text === 'includes' &&
    ts.isIdentifier(unwrapExpression(includesAccess.expression)) &&
    unwrapExpression(includesAccess.expression).text === context.guardCollection &&
    directStringValue(includesCall.arguments[0]) === context.guardValue
}

export function sqlCallStatement(node, method) {
  if (!ts.isCallExpression(node) || callMethodName(node) !== method || node.arguments.length !== 1) return null
  const statement = directStringValue(node.arguments[0])
  return statement === null ? null : normalizeSql(statement)
}

export function matchesStrictStringGuard(expression, identifierName, expectedValue) {
  const guard = unwrapExpression(expression)
  if (
    !ts.isBinaryExpression(guard) ||
    guard.operatorToken.kind !== ts.SyntaxKind.EqualsEqualsEqualsToken
  ) return false

  const left = unwrapExpression(guard.left)
  const right = unwrapExpression(guard.right)
  return (
    ts.isIdentifier(left) &&
    left.text === identifierName &&
    directStringValue(right) === expectedValue
  ) || (
    ts.isIdentifier(right) &&
    right.text === identifierName &&
    directStringValue(left) === expectedValue
  )
}

export function hasEnclosingStrictStringGuard(node, identifierName, expectedValue) {
  let child = node
  let ancestor = node.parent
  while (ancestor) {
    if (
      ts.isIfStatement(ancestor) &&
      ancestor.thenStatement === child &&
      matchesStrictStringGuard(ancestor.expression, identifierName, expectedValue)
    ) return true
    if (
      ts.isFunctionDeclaration(ancestor) ||
      ts.isFunctionExpression(ancestor) ||
      ts.isArrowFunction(ancestor) ||
      ts.isMethodDeclaration(ancestor)
    ) return false
    child = ancestor
    ancestor = ancestor.parent
  }
  return false
}

export function allowlistedMutationCalls(analysis, statement, entry) {
  const matches = []
  analysis.visitStartup((node) => {
    if (ts.isCallExpression(node) && callMethodName(node) === 'run') {
      const runAccess = unwrapExpression(node.expression)
      const prepareCall = ts.isPropertyAccessExpression(runAccess)
        ? unwrapExpression(runAccess.expression)
        : null
      if (
        prepareCall &&
        ts.isCallExpression(prepareCall) &&
        sqlCallStatement(prepareCall, 'prepare') === statement
      ) {
        matches.push(node)
      }
    }
  })

  return matches.filter((runCall) => {
    const runArguments = runCall.arguments.map((argument) => compactSource(argument.getText(analysis.sourceFile)))
    if (
      runArguments.length !== entry.requiredContext.runArguments.length ||
      runArguments.some((argument, index) => argument !== entry.requiredContext.runArguments[index])
    ) {
      return false
    }

    let owningFunctionOrMethod = null
    if (entry.requiredContext.functionName) {
      let ancestor = runCall.parent
      while (
        ancestor &&
        !ts.isFunctionDeclaration(ancestor) &&
        !ts.isMethodDeclaration(ancestor)
      ) ancestor = ancestor.parent
      owningFunctionOrMethod = ancestor
      if (!(
        ancestor &&
        (ts.isFunctionDeclaration(ancestor) || ts.isMethodDeclaration(ancestor)) &&
        ancestor.name?.text === entry.requiredContext.functionName
      )) return false
    }

    if (entry.requiredContext.objectVariableName) {
      if (!owningFunctionOrMethod || !ts.isMethodDeclaration(owningFunctionOrMethod)) return false
      const objectLiteral = owningFunctionOrMethod.parent
      const variableDeclaration = ts.isObjectLiteralExpression(objectLiteral) && ts.isVariableDeclaration(objectLiteral.parent)
        ? objectLiteral.parent
        : null
      if (
        !variableDeclaration ||
        !ts.isIdentifier(variableDeclaration.name) ||
        variableDeclaration.name.text !== entry.requiredContext.objectVariableName
      ) return false
    }

    if (entry.requiredContext.enclosingFunctionName) {
      let ancestor = owningFunctionOrMethod?.parent ?? runCall.parent
      while (ancestor && !ts.isFunctionDeclaration(ancestor)) ancestor = ancestor.parent
      if (
        !ancestor ||
        ancestor.name?.text !== entry.requiredContext.enclosingFunctionName
      ) return false
    }

    if (entry.requiredContext.guardIdentifier) {
      if (!hasEnclosingStrictStringGuard(
        runCall,
        entry.requiredContext.guardIdentifier,
        entry.requiredContext.guardValue,
      )) return false
    }

    if (
      entry.requiredContext.functionName ||
      entry.requiredContext.objectVariableName ||
      entry.requiredContext.enclosingFunctionName ||
      entry.requiredContext.guardIdentifier
    ) {
      return true
    }

    const expressionStatement = runCall.parent
    if (!ts.isExpressionStatement(expressionStatement)) return false
    const block = expressionStatement.parent
    if (!ts.isBlock(block) || !ts.isIfStatement(block.parent) || block.parent.thenStatement !== block) return false
    if (!matchesMissingColumnGuard(block.parent.expression, entry.requiredContext)) return false

    const mutationIndex = block.statements.indexOf(expressionStatement)
    return mutationIndex > 0 && block.statements
      .slice(0, mutationIndex)
      .some((candidate) => (
        ts.isExpressionStatement(candidate) &&
        sqlCallStatement(unwrapExpression(candidate.expression), 'exec') === normalizeSql(entry.requiredContext.setupStatement)
      ))
  })
}

export function allowedSqliteDataMutation(database, relativePath, statement, releaseAnalysis) {
  const entry = SQLITE_DATA_MUTATION_ALLOWLIST.find(
    (entry) => entry.database === database &&
      entry.relativePath === relativePath &&
      entry.statement === statement,
  ) ?? null
  if (!entry) return null
  const matchingCalls = allowlistedMutationCalls(releaseAnalysis, statement, entry)
  return matchingCalls.length === 1 ? entry : null
}

export function readRequired(root, relativePath) {
  const filePath = path.join(root, relativePath)
  if (!existsSync(filePath)) {
    throw new Error(`Forward-compatible schema gate is missing required source: ${relativePath}`)
  }
  return readFileSync(filePath, 'utf8')
}

export function sqliteIdentifier(match) {
  return match?.[1] ?? match?.[2] ?? null
}

export function sqliteCreatedTable(statement) {
  return sqliteIdentifier(
    /^create\s+table\s+if\s+not\s+exists\s+(?:"([^"]+)"|([a-z_][a-z0-9_]*))/.exec(statement),
  )
}

export function sqliteIndexTable(statement) {
  return sqliteIdentifier(
    /\s+on\s+(?:"([^"]+)"|([a-z_][a-z0-9_]*))\s*\(/.exec(statement),
  )
}

export function declaresImageAssetsTable(statement) {
  // This exception must reject every spelling of an existing target table,
  // including declarations without IF NOT EXISTS and qualified/quoted names.
  const namespace = '(?:"[^"]+"|`[^`]+`|\\[[^\\]]+\\]|\'[^\']+\'|[a-z_][a-z0-9_]*)'
  const table = '(?:"document_export_image_assets"|`document_export_image_assets`|\\[document_export_image_assets\\]|\'document_export_image_assets\'|document_export_image_assets)'
  return new RegExp(`^create\\s+(?:temp(?:orary)?\\s+)?table\\s+(?:if\\s+not\\s+exists\\s+)?(?:${namespace}\\s*\\.\\s*)?${table}(?=\\s|\\()`).test(statement)
}

export function allowedAdditiveSqlite(database, statement, newlyCreatedTables, previousHasImageAssets) {
  if (statement === FORMDESK_IMAGE_IMMUTABILITY_TRIGGER) {
    return database === 'formdesk' && newlyCreatedTables.has('document_export_image_assets')
      && !previousHasImageAssets
  }
  if (/^create\s+table\s+if\s+not\s+exists\s+/.test(statement)) return true
  if (/^create\s+unique\s+index\s+if\s+not\s+exists\s+/.test(statement)) {
    const table = sqliteIndexTable(statement)
    return Boolean(
      table && (
        newlyCreatedTables.has(table) ||
        SQLITE_EXISTING_TABLE_UNIQUE_INDEX_ALLOWLIST.has([database, statement].join('\n'))
      )
    )
  }
  if (/^create\s+index\s+if\s+not\s+exists\s+/.test(statement)) return true
  if (/^alter\s+table\s+\S+\s+add\s+column\s+/.test(statement)) {
    return !/\snot\s+null(?:\s|$)/.test(statement) || /\sdefault\s+/.test(statement)
  }
  return false
}

export function verifySqliteSources(previousRoot, releaseRoot) {
  const added = []
  for (const [database, sourceSpecs] of Object.entries(SQLITE_SCHEMA_SOURCES)) {
    const previous = new Set()
    const release = new Set()
    const previousAnalyses = buildDatabaseAnalyses(previousRoot, sourceSpecs)
    const releaseAnalyses = buildDatabaseAnalyses(releaseRoot, sourceSpecs)
    const previousByPath = new Map(previousAnalyses.map((analysis) => [analysis.relativePath, analysis]))

    for (const releaseAnalysis of releaseAnalyses) {
      const relativePath = releaseAnalysis.relativePath
      const previousAnalysis = previousByPath.get(relativePath)
      assertNoNewDynamicSql(
        database,
        relativePath,
        previousAnalysis.dynamicCalls,
        releaseAnalysis.dynamicCalls,
      )
      for (const statement of previousAnalysis.ddl) previous.add(statement)
      for (const statement of releaseAnalysis.ddl) release.add(statement)
      const previousDataMutations = statementCounts(previousAnalysis.dataMutations)
      const releaseDataMutations = statementCounts(releaseAnalysis.dataMutations)
      for (const [statement, releaseOccurrences] of releaseDataMutations) {
        const previousOccurrences = previousDataMutations.get(statement) ?? 0
        if (releaseOccurrences <= previousOccurrences) continue
        const allowlisted = allowedSqliteDataMutation(database, relativePath, statement, releaseAnalysis)
        if (!allowlisted || releaseOccurrences > allowlisted.maxReleaseOccurrences) {
          throw new Error(
            `Forward-only ${database} schema startup source contains a new unsafe data mutation occurrence in ${relativePath}: ${statement}`,
          )
        }
        added.push({
          database,
          relativePath,
          statement,
          occurrencesAdded: releaseOccurrences - previousOccurrences,
          exception: allowlisted.reason,
        })
      }
    }

    for (const statement of previous) {
      if (!release.has(statement)) {
        throw new Error(`Forward-only ${database} schema removed or rewrote existing DDL: ${statement}`)
      }
    }
    const previousHasImageAssets = previousAnalyses.some(analysis => analysis.declaresImageAssetsTable)
    const newlyCreatedTables = new Set(
      [...release]
        .filter((statement) => !previous.has(statement))
        .map(sqliteCreatedTable)
        .filter(Boolean),
    )
    for (const statement of release) {
      if (previous.has(statement)) continue
      if (!allowedAdditiveSqlite(database, statement, newlyCreatedTables, previousHasImageAssets)) {
        throw new Error(`Forward-only ${database} schema contains unsafe non-additive DDL: ${statement}`)
      }
      added.push({ database, statement })
    }
  }
  return added
}

export function verifyForwardCompatibleSqliteSchema(previousRoot, releaseRoot) {
  if (!previousRoot || !releaseRoot) {
    throw new Error('Forward-compatible SQLite schema gate requires previous and release roots')
  }
  return {
    compatibility: 'forward-only-additive-sqlite',
    additions: verifySqliteSources(previousRoot, releaseRoot),
  }
}
