#!/usr/bin/env node
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import ts from 'typescript'

const SQLITE_SCHEMA_SOURCES = Object.freeze({
  passauth: Object.freeze([
    Object.freeze({ relativePath: 'backend/apps/platform/server/db/schema.ts', entrypoints: Object.freeze([]) }),
    Object.freeze({
      relativePath: 'backend/apps/platform/server/db/migrate.ts',
      entrypoints: Object.freeze(['migratePlatformDatabase']),
    }),
  ]),
  formdesk: Object.freeze([
    Object.freeze({
      relativePath: 'backend/apps/formdesk/server/repository.ts',
      entrypoints: Object.freeze(['createRepository', 'ensureSchema']),
    }),
  ]),
  seal: Object.freeze([
    Object.freeze({
      relativePath: 'backend/apps/seal/server/repository.ts',
      entrypoints: Object.freeze(['createRepository', 'ensureSchema']),
    }),
  ]),
})

const SQLITE_DATA_MUTATION_ALLOWLIST = Object.freeze([
  Object.freeze({
    database: 'seal',
    relativePath: 'backend/apps/seal/server/repository.ts',
    statement: 'update seal_profiles set status = ?, updated_at = ? where auth_user_id = ?',
    reason: 'Update one validated Seal local profile status through the audited administrator runtime method',
    maxReleaseOccurrences: 1,
    requiredContext: Object.freeze({
      functionName: 'setProfileStatus',
      objectVariableName: 'repositoryApi',
      enclosingFunctionName: 'createRepository',
      runArguments: Object.freeze(['input.status', 'timestamp', 'profile.authUserId']),
    }),
  }),
  Object.freeze({
    database: 'formdesk',
    relativePath: 'backend/apps/formdesk/server/repository.ts',
    statement: "update users set role = 'admin' where id = ? or username = ?",
    reason: 'Backfill only the fixed default administrator when the role column is first added',
    maxReleaseOccurrences: 1,
    requiredContext: Object.freeze({
      guardCollection: 'userColumns',
      guardValue: 'role',
      setupStatement: "alter table users add column role text not null default 'user'",
      runArguments: Object.freeze(['DEFAULT_ADMIN_USER_ID', 'DEFAULT_ADMIN_USERNAME']),
    }),
  }),
  Object.freeze({
    database: 'formdesk',
    relativePath: 'backend/apps/formdesk/server/repository.ts',
    statement: 'insert into products(id, official_name, alias_name, specification, unit, requires_contract) values(?, ?, ?, ?, ?, ?)',
    reason: 'Create a FormDesk product with additive contract-requirement metadata',
    maxReleaseOccurrences: 1,
    requiredContext: Object.freeze({
      functionName: 'insertProduct',
      runArguments: Object.freeze([
        'id',
        "validateName(body.officialName, '产品正式名称不能为空')",
        "body.aliasName?.trim() ?? ''",
        "body.specification?.trim() ?? ''",
        "body.unit?.trim() ?? ''",
        'normalizeRequiresContract(body.requiresContract)',
      ]),
    }),
  }),
  Object.freeze({
    database: 'formdesk',
    relativePath: 'backend/apps/formdesk/server/repository.ts',
    statement: 'update products set official_name = ?, alias_name = ?, specification = ?, unit = ?, requires_contract = coalesce(?, requires_contract) where id = ?',
    reason: 'Update a FormDesk product while preserving additive contract-requirement metadata for legacy clients',
    maxReleaseOccurrences: 1,
    requiredContext: Object.freeze({
      functionName: 'updateProduct',
      runArguments: Object.freeze([
        "validateName(body.officialName, '产品正式名称不能为空')",
        "body.aliasName?.trim() ?? ''",
        "body.specification?.trim() ?? ''",
        "body.unit?.trim() ?? ''",
        'normalizeRequiresContract(body.requiresContract, true)',
        'id',
      ]),
    }),
  }),
  Object.freeze({
    database: 'formdesk',
    relativePath: 'backend/apps/formdesk/server/repository.ts',
    statement: 'insert into master_data_visibility_configurations(resource_type, record_id, user_ids) values(?, ?, ?) on conflict(resource_type, record_id) do update set user_ids = excluded.user_ids',
    reason: 'Persist an administrator-selected FormDesk subject or product visibility whitelist at runtime',
    maxReleaseOccurrences: 1,
    requiredContext: Object.freeze({
      functionName: 'setMasterDataVisibleUsers',
      runArguments: Object.freeze([
        'resource',
        'recordId',
        'JSON.stringify([...normalizedUserIds].sort())',
      ]),
    }),
  }),
  Object.freeze({
    database: 'formdesk',
    relativePath: 'backend/apps/formdesk/server/repository.ts',
    statement: 'insert into master_data_visibility_audit_logs( id, actor_auth_user_id, actor_username, actor_display_name, resource_type, record_id, old_user_ids, new_user_ids, created_at ) values(?, ?, ?, ?, ?, ?, ?, ?, ?)',
    reason: 'Audit each FormDesk subject or product visibility whitelist replacement in the same runtime transaction',
    maxReleaseOccurrences: 1,
    requiredContext: Object.freeze({
      functionName: 'setMasterDataVisibleUsers',
      runArguments: Object.freeze([
        "createId('MDVA')",
        'normalizedActor.actorAuthUserId',
        'normalizedActor.actorUsername',
        'normalizedActor.actorDisplayName',
        'resource',
        'recordId',
        'JSON.stringify(oldUserIds)',
        'JSON.stringify([...normalizedUserIds].sort())',
        'nowIso()',
      ]),
    }),
  }),
  Object.freeze({
    database: 'formdesk',
    relativePath: 'backend/apps/formdesk/server/repository.ts',
    statement: 'delete from master_data_visibility_configurations where resource_type = ? and record_id = ?',
    reason: 'Remove only the visibility configuration owned by a deleted FormDesk subject or product',
    maxReleaseOccurrences: 1,
    requiredContext: Object.freeze({
      functionName: 'deleteMasterDataVisibilityConfiguration',
      runArguments: Object.freeze(['resource', 'recordId']),
    }),
  }),
  Object.freeze({
    database: 'formdesk',
    relativePath: 'backend/apps/formdesk/server/repository.ts',
    statement: 'update signing_presets set name = ?, image_data = ?, document_sides = ?, updated_at = ? where id = ?',
    reason: 'Update the single stamp linked to a validated FormDesk subject through its scoped runtime helper',
    maxReleaseOccurrences: 1,
    requiredContext: Object.freeze({
      functionName: 'upsertServiceCompanyStamp',
      runArguments: Object.freeze([
        'name',
        'imageData',
        'JSON.stringify(documentSides)',
        'timestamp',
        'existing.id',
      ]),
    }),
  }),
  Object.freeze({
    database: 'formdesk',
    relativePath: 'backend/apps/formdesk/server/repository.ts',
    statement: "insert into signing_presets( id, kind, name, image_data, user_id, service_company_id, document_sides, default_layers, is_default, created_at, updated_at ) values(?, 'stamp', ?, ?, '', ?, ?, '', 0, ?, ?)",
    reason: 'Create the single stamp linked to a validated FormDesk subject through its scoped runtime helper',
    maxReleaseOccurrences: 1,
    requiredContext: Object.freeze({
      functionName: 'upsertServiceCompanyStamp',
      runArguments: Object.freeze([
        "createId('signing-preset')",
        'name',
        'imageData',
        'serviceCompanyId',
        'JSON.stringify(documentSides)',
        'timestamp',
        'timestamp',
      ]),
    }),
  }),
  Object.freeze({
    database: 'formdesk',
    relativePath: 'backend/apps/formdesk/server/repository.ts',
    statement: 'insert into signing_presets( id, kind, name, image_data, user_id, service_company_id, document_sides, default_layers, is_default, created_at, updated_at ) values(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
    reason: 'Create one validated FormDesk signing preset through the authenticated runtime repository method',
    maxReleaseOccurrences: 1,
    requiredContext: Object.freeze({
      functionName: 'createSigningPreset',
      runArguments: Object.freeze([
        'id',
        'kind',
        'name',
        'imageData',
        'userId',
        'serviceCompanyId',
        'JSON.stringify(documentSides)',
        'defaultLayers',
        'input.isDefault ? 1 : 0',
        'timestamp',
        'timestamp',
      ]),
    }),
  }),
  Object.freeze({
    database: 'formdesk',
    relativePath: 'backend/apps/formdesk/server/repository.ts',
    statement: 'update signing_presets set kind = ?, name = ?, image_data = ?, user_id = ?, service_company_id = ?, document_sides = ?, default_layers = ?, is_default = ?, updated_at = ? where id = ?',
    reason: 'Update one validated FormDesk signing preset through the authenticated runtime repository method',
    maxReleaseOccurrences: 1,
    requiredContext: Object.freeze({
      functionName: 'updateSigningPreset',
      runArguments: Object.freeze([
        'kind',
        'name',
        'imageData',
        'userId',
        'serviceCompanyId',
        'JSON.stringify(documentSides)',
        'defaultLayers',
        'input.isDefault ? 1 : 0',
        'nowIso()',
        'id',
      ]),
    }),
  }),
  Object.freeze({
    database: 'formdesk',
    relativePath: 'backend/apps/formdesk/server/repository.ts',
    statement: "delete from signing_presets where kind = 'stamp' and service_company_id = ?",
    reason: 'Delete only stamps owned by a FormDesk subject during an explicit runtime subject deletion',
    maxReleaseOccurrences: 1,
    requiredContext: Object.freeze({
      functionName: 'deleteRecord',
      runArguments: Object.freeze(['id']),
      guardIdentifier: 'resource',
      guardValue: 'serviceCompanies',
    }),
  }),
  Object.freeze({
    database: 'seal',
    relativePath: 'backend/apps/seal/server/repository.ts',
    statement: 'insert into seal_asset_versions( id, asset_id, kind, name, folder_id, owner_auth_user_id, image_path, image_hash, image_size_bytes, width_px, height_px, default_rotation, enabled, created_at ) values(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?)',
    reason: 'Create immutable Seal asset versions with additive default rotation metadata',
    maxReleaseOccurrences: 1,
    requiredContext: Object.freeze({
      functionName: 'insertAssetVersion',
      runArguments: Object.freeze([
        'input.id',
        'input.assetId',
        'input.kind',
        'input.name',
        'input.folderId',
        'input.ownerAuthUserId',
        'input.imagePath',
        'input.image.imageHash',
        'input.image.imageSizeBytes',
        'input.image.widthPx',
        'input.image.heightPx',
        'input.defaultRotation',
        'input.createdAt',
      ]),
    }),
  }),
  Object.freeze({
    database: 'seal',
    relativePath: 'backend/apps/seal/server/repository.ts',
    statement: normalizeSql(`
      insert or ignore into seal_feishu_batch_items(batch_id, case_id, attachment_index, completion_status, completed_layers_revision, completed_at, archived_at)
      select c.feishu_batch_id, c.id,
             (select count(*) from seal_cases earlier where earlier.feishu_batch_id = c.feishu_batch_id and earlier.rowid < c.rowid) + 1,
             case when c.status = 'archived' then 'archived' else 'pending' end,
             case when c.status = 'archived' then c.layers_revision else 0 end,
             '', c.archived_at
      from seal_cases c
      where c.source = 'feishu' and c.feishu_batch_id <> ''
    `),
    reason: 'Backfill one ordered batch-item row for each existing Feishu attachment without overwriting an existing item',
    maxReleaseOccurrences: 1,
    requiredContext: Object.freeze({
      functionName: 'ensureSchema',
      runArguments: Object.freeze([]),
    }),
  }),
  Object.freeze({
    database: 'seal',
    relativePath: 'backend/apps/seal/server/repository.ts',
    statement: normalizeSql(`
      update seal_feishu_approval_batches
      set archive_status = 'archived', finalization_attempt_id = '',
          finalized_at = case when finalized_at <> '' then finalized_at else coalesce((select max(c.archived_at) from seal_cases c where c.feishu_batch_id = seal_feishu_approval_batches.id), '') end,
          updated_at = ?
      where archive_status <> 'archived'
        and exists(select 1 from seal_cases c where c.feishu_batch_id = seal_feishu_approval_batches.id)
        and not exists(select 1 from seal_cases c where c.feishu_batch_id = seal_feishu_approval_batches.id and c.status <> 'archived')
    `),
    reason: 'Backfill only the derived archived state for legacy Feishu batches whose attachment cases are already all archived',
    maxReleaseOccurrences: 1,
    requiredContext: Object.freeze({
      functionName: 'ensureSchema',
      runArguments: Object.freeze(['nowIso()']),
    }),
  }),
  Object.freeze({
    database: 'seal',
    relativePath: 'backend/apps/seal/server/repository.ts',
    statement: "update seal_feishu_approval_batches set archive_status = 'active', finalization_attempt_id = '', updated_at = ? where id = ? and archive_status = 'finalizing'",
    reason: 'Recover one interrupted Feishu batch finalization at startup after its unpublished files are removed',
    maxReleaseOccurrences: 1,
    requiredContext: Object.freeze({
      functionName: 'recoverInterruptedFeishuBatchFinalizations',
      enclosingFunctionName: 'createRepository',
      runArguments: Object.freeze(['nowIso()', 'item.id']),
    }),
  }),
  Object.freeze({
    database: 'seal',
    relativePath: 'backend/apps/seal/server/repository.ts',
    statement: 'update seal_cases set layers_json = ?, layers_revision = layers_revision + 1, updated_at = ? where id = ?',
    reason: 'Persist validated Seal layers and atomically advance the attachment revision through the scoped runtime repository method',
    maxReleaseOccurrences: 1,
    requiredContext: Object.freeze({
      functionName: 'setLayers',
      objectVariableName: 'repositoryApi',
      enclosingFunctionName: 'createRepository',
      runArguments: Object.freeze(['nextLayersJson', 'timestamp', 'record.id']),
    }),
  }),
  Object.freeze({
    database: 'seal',
    relativePath: 'backend/apps/seal/server/repository.ts',
    statement: "update seal_feishu_batch_items set completion_status = 'pending', completed_layers_revision = 0, completed_at = '' where batch_id = ? and case_id = ?",
    reason: 'Invalidate only the matching Feishu attachment completion marker when its validated layers change',
    maxReleaseOccurrences: 1,
    requiredContext: Object.freeze({
      functionName: 'setLayers',
      objectVariableName: 'repositoryApi',
      enclosingFunctionName: 'createRepository',
      runArguments: Object.freeze(['record.feishuBatchId', 'record.id']),
    }),
  }),
  Object.freeze({
    database: 'seal',
    relativePath: 'backend/apps/seal/server/repository.ts',
    statement: "update seal_feishu_batch_items set completion_status = 'completed', completed_layers_revision = ?, completed_at = ? where batch_id = ? and case_id = ?",
    reason: 'Mark only one validated Feishu attachment complete at its exact persisted layer revision',
    maxReleaseOccurrences: 1,
    requiredContext: Object.freeze({
      functionName: 'completeFeishuBatchItem',
      objectVariableName: 'repositoryApi',
      enclosingFunctionName: 'createRepository',
      runArguments: Object.freeze(['expectedLayersRevision', 'timestamp', 'batchId', 'caseId']),
    }),
  }),
  Object.freeze({
    database: 'seal',
    relativePath: 'backend/apps/seal/server/repository.ts',
    statement: "update seal_feishu_approval_batches set archive_status = 'finalizing', finalization_attempt_id = ?, updated_at = ? where id = ?",
    reason: 'Claim one fully completed Feishu batch for a uniquely identified finalization attempt',
    maxReleaseOccurrences: 1,
    requiredContext: Object.freeze({
      functionName: 'claimFeishuBatchForFinalization',
      objectVariableName: 'repositoryApi',
      enclosingFunctionName: 'createRepository',
      runArguments: Object.freeze(['attemptId', 'nowIso()', 'batchId']),
    }),
  }),
  Object.freeze({
    database: 'seal',
    relativePath: 'backend/apps/seal/server/repository.ts',
    statement: "update seal_cases set archived_pdf_path = ?, status = 'archived', archived_at = ?, updated_at = ? where id = ?",
    reason: 'Add exactly one scoped batch-finalization write beside the grandfathered single-case archive write',
    maxReleaseOccurrences: 2,
    requiredContext: Object.freeze({
      functionName: 'finalizeFeishuBatch',
      objectVariableName: 'repositoryApi',
      enclosingFunctionName: 'createRepository',
      runArguments: Object.freeze(['finalPath', 'timestamp', 'timestamp', 'record.id']),
    }),
  }),
  Object.freeze({
    database: 'seal',
    relativePath: 'backend/apps/seal/server/repository.ts',
    statement: "update seal_feishu_batch_items set completion_status = 'archived', archived_at = ? where batch_id = ? and case_id = ?",
    reason: 'Mark the matching Feishu batch item archived with its finalized attachment case',
    maxReleaseOccurrences: 1,
    requiredContext: Object.freeze({
      functionName: 'finalizeFeishuBatch',
      objectVariableName: 'repositoryApi',
      enclosingFunctionName: 'createRepository',
      runArguments: Object.freeze(['timestamp', 'batchId', 'record.id']),
    }),
  }),
  Object.freeze({
    database: 'seal',
    relativePath: 'backend/apps/seal/server/repository.ts',
    statement: "update seal_feishu_approval_batches set archive_status = 'archived', finalization_attempt_id = '', finalized_at = ?, updated_at = ? where id = ?",
    reason: 'Commit the archived state for one Feishu batch only after every finalized attachment is published',
    maxReleaseOccurrences: 1,
    requiredContext: Object.freeze({
      functionName: 'finalizeFeishuBatch',
      objectVariableName: 'repositoryApi',
      enclosingFunctionName: 'createRepository',
      runArguments: Object.freeze(['timestamp', 'timestamp', 'batchId']),
    }),
  }),
  Object.freeze({
    database: 'seal',
    relativePath: 'backend/apps/seal/server/repository.ts',
    statement: "update seal_feishu_approval_batches set archive_status = 'active', finalization_attempt_id = '', updated_at = ? where id = ? and archive_status = 'finalizing' and finalization_attempt_id = ?",
    reason: 'Release only the matching failed Feishu batch finalization attempt after its temporary files are removed',
    maxReleaseOccurrences: 1,
    requiredContext: Object.freeze({
      functionName: 'releaseFeishuBatchFinalization',
      objectVariableName: 'repositoryApi',
      enclosingFunctionName: 'createRepository',
      runArguments: Object.freeze(['nowIso()', 'batchId', 'attemptId']),
    }),
  }),
  Object.freeze({
    database: 'seal',
    relativePath: 'backend/apps/seal/server/repository.ts',
    statement: 'update seal_cases set operator_auth_user_id = ?, operator_username = ?, operator_display_name = ?, updated_at = ? where id = ?',
    reason: 'Transfer one validated Seal inbox task to an active eligible Seal user through the scoped runtime repository method',
    maxReleaseOccurrences: 1,
    requiredContext: Object.freeze({
      functionName: 'transferInboxCase',
      objectVariableName: 'repositoryApi',
      enclosingFunctionName: 'createRepository',
      runArguments: Object.freeze([
        'target.authUserId',
        'target.username',
        'target.displayName',
        'timestamp',
        'record.id',
      ]),
    }),
  }),
  Object.freeze({
    database: 'seal',
    relativePath: 'backend/apps/seal/server/repository.ts',
    statement: "update seal_cases set status = 'closed', approval_proof_path = '', approval_proof_file_name = '', source_file_path = '', source_file_name = '', normalized_pdf_path = '', preview_pdf_path = '', archived_pdf_path = '', page_count = 0, layers_json = '[]', allowed_stamp_asset_ids_json = '[]', updated_at = ? where id = ?",
    reason: 'Close one owner-authorized Seal inbox task while retaining its text record and removing attachment references',
    maxReleaseOccurrences: 1,
    requiredContext: Object.freeze({
      functionName: 'closeInboxCase',
      objectVariableName: 'repositoryApi',
      enclosingFunctionName: 'createRepository',
      runArguments: Object.freeze([
        'nowIso()',
        'record.id',
      ]),
    }),
  }),
])

const SQLITE_EXISTING_TABLE_UNIQUE_INDEX_ALLOWLIST = new Set([
  [
    'formdesk',
    "create unique index if not exists signing_presets_service_company_stamp_unique on signing_presets(service_company_id) where kind = 'stamp' and service_company_id <> ''",
  ].join('\n'),
])

function normalizeSql(statement) {
  return statement
    .replaceAll('--> statement-breakpoint', ' ')
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/--[^\n]*/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/;$/, '')
    .toLowerCase()
}

// One complete, side-effect-free trigger on a newly introduced FormDesk table.
// Keep the whole body: splitting at its inner semicolon would approve only a
// prefix and lose the evidence that it exclusively rejects UPDATE operations.
const FORMDESK_IMAGE_IMMUTABILITY_TRIGGER = "create trigger if not exists document_export_images_immutable before update on document_export_image_assets begin select raise(abort, 'immutable_document_image'); end"

const DDL_PATTERN = /^(create\s+(?:unique\s+)?index|create\s+table|create\s+trigger|alter\s+table|drop\s+|truncate\s+table|rename\s+table)/
const DATA_MUTATION_PATTERN = /\b(?:delete\s+from|update\s+.+?\s+set|insert\s+(?:or\s+\w+\s+)?into|replace\s+into|truncate(?:\s+table)?|merge\s+into)\b/

function statementCounts(statements) {
  const counts = new Map()
  for (const statement of statements) {
    counts.set(statement, (counts.get(statement) ?? 0) + 1)
  }
  return counts
}

function compactSource(source) {
  return source.replace(/\s+/g, ' ').trim()
}

function parseTypeScriptSource(source, relativePath) {
  const sourceFile = ts.createSourceFile(relativePath, source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS)
  if (sourceFile.parseDiagnostics.length > 0) {
    const detail = sourceFile.parseDiagnostics
      .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, ' '))
      .join('; ')
    throw new Error(`Forward-compatible schema gate cannot parse ${relativePath}: ${detail}`)
  }
  return sourceFile
}

const LOCAL_MODULE_EXTENSIONS = Object.freeze(['.ts', '.tsx', '.mts', '.cts', '.js', '.mjs', '.cjs'])

function localModuleCandidates(relativePath, moduleSpecifier) {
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

function resolveLocalModule(root, relativePath, moduleSpecifier) {
  if (!moduleSpecifier.startsWith('.')) return null
  for (const candidate of localModuleCandidates(relativePath, moduleSpecifier)) {
    if (candidate.startsWith('../') || path.posix.isAbsolute(candidate)) continue
    if (existsSync(path.join(root, candidate))) return candidate
  }
  return null
}

function moduleSpecifiers(sourceFile) {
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

function importDeclarationRunsModule(statement) {
  const clause = statement.importClause
  if (!clause) return true
  if (clause.isTypeOnly) return false
  if (clause.name) return true
  if (!clause.namedBindings || ts.isNamespaceImport(clause.namedBindings)) return true
  return clause.namedBindings.elements.some((element) => !element.isTypeOnly)
}

function unwrapExpression(node) {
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

function directStringValue(node) {
  const expression = unwrapExpression(node)
  return ts.isStringLiteral(expression) || ts.isNoSubstitutionTemplateLiteral(expression)
    ? expression.text
    : null
}

function callMethodName(node) {
  if (!ts.isCallExpression(node)) return null
  const expression = unwrapExpression(node.expression)
  return memberName(expression)
}

function memberName(node) {
  const expression = unwrapExpression(node)
  if (ts.isPropertyAccessExpression(expression)) return expression.name.text
  if (!ts.isElementAccessExpression(expression) || !expression.argumentExpression) return null
  return directStringValue(expression.argumentExpression)
}

function resolvedMemberName(node, context) {
  const direct = memberName(node)
  if (direct !== null) return direct
  const expression = unwrapExpression(node)
  if (!ts.isElementAccessExpression(expression) || !expression.argumentExpression) return null
  return evaluateString(expression.argumentExpression, context)
}

function memberReceiver(node) {
  const expression = unwrapExpression(node)
  return ts.isPropertyAccessExpression(expression) || ts.isElementAccessExpression(expression)
    ? unwrapExpression(expression.expression)
    : null
}

function executionRoot(node, sourceFile) {
  let current = node
  while (current && current !== sourceFile) {
    if (ts.isFunctionLike(current)) return current
    current = current.parent
  }
  return sourceFile
}

function isLexicalBlock(node) {
  return ts.isBlock(node) ||
    ts.isSourceFile(node) ||
    ts.isModuleBlock(node) ||
    ts.isCaseBlock(node)
}

function variableBindingScope(declaration) {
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

function lexicalBindings(sourceFile) {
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

function assignmentRecords(sourceFile, bindings) {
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

function ancestorDistance(node, ancestor) {
  let distance = 0
  let current = node
  while (current) {
    if (current === ancestor) return distance
    current = current.parent
    distance += 1
  }
  return null
}

function resolveLexicalBinding(identifier, bindings, sourceFile) {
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

function namedFunctions(sourceFile) {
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

function namedClasses(sourceFile) {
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

function hasModifier(node, kind) {
  return node.modifiers?.some((modifier) => modifier.kind === kind) ?? false
}

function addExport(exportsByName, exportedName, descriptor) {
  const entries = exportsByName.get(exportedName) ?? []
  entries.push(descriptor)
  exportsByName.set(exportedName, entries)
}

function collectModuleLinkage(context, root) {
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

function topLevelLocalDefinitions(context, localName, seen) {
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

function resolveExportedSymbol(context, exportedName, seen = new Set()) {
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

function resolveImportedBinding(binding, context, seen = new Set()) {
  if (!binding.local || !binding.targetRelativePath || binding.importedName === '*') return []
  const target = context.contextsByRelativePath.get(binding.targetRelativePath)
  return target ? resolveExportedSymbol(target, binding.importedName, seen) : []
}

function importedDefinitions(identifier, context, seen = new Set()) {
  const binding = context.importBindings.get(identifier.text)
  return binding ? resolveImportedBinding(binding, context, seen) : []
}

function resolveNamedFunction(identifier, functions, sourceFile) {
  const referencePosition = identifier.getStart(sourceFile)
  return (functions.get(identifier.text) ?? [])
    .map((entry) => ({ ...entry, distance: ancestorDistance(identifier, entry.scope) }))
    .filter((entry) => entry.distance !== null && (entry.hoisted || entry.position <= referencePosition))
    .sort((left, right) => {
      if (left.distance !== right.distance) return left.distance - right.distance
      return right.position - left.position
    })[0] ?? null
}

function isNamedFunctionDefinition(node) {
  if (ts.isFunctionDeclaration(node)) return true
  return (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) &&
    ts.isVariableDeclaration(node.parent) &&
    ts.isIdentifier(node.parent.name)
}

function visitExecutedSubtree(root, visitor) {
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

function resolveClassDefinitions(node, context, seen = new Set()) {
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

function resolveInstanceClasses(node, context, seen = new Set()) {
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

function enclosingClass(node) {
  for (let current = node.parent; current; current = current.parent) {
    if (ts.isClassDeclaration(current) || ts.isClassExpression(current)) return current
  }
  return null
}

function classCallableMembers(classNode, name, context, staticOnly = false) {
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

function classHierarchyCallableMembers(classNode, name, context, staticOnly = false, seen = new Set()) {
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

function superCallableMembers(classNode, name, context) {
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

function resolveCallableFunctions(node, context, seen = new Set()) {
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

function startupRoots(context, entrypoints) {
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

function topLevelInitializers(sourceFile) {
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

function assignmentCanAffectReference(entry, identifier, context) {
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

function definitionExpressions(identifier, context) {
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

function evaluateString(node, context, seen = new Set()) {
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

function expressionFingerprint(node, context, seen = new Set()) {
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

function isDatabaseHandleExpression(node, context, seen = new Set()) {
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

function isSqlLikeExpression(node, context) {
  const value = evaluateString(node, context)
  if (value === null) return false
  const statement = normalizeSql(value)
  return DDL_PATTERN.test(statement) || DATA_MUTATION_PATTERN.test(statement) ||
    /^(?:pragma|vacuum|reindex|attach|detach|begin|commit|rollback)\b/.test(statement)
}

function isCallbackExpression(node, context) {
  const expression = unwrapExpression(node)
  return ts.isFunctionExpression(expression) || ts.isArrowFunction(expression) ||
    resolveCallableFunctions(expression, context).size > 0
}

function isInlineCallbackExpression(node) {
  const expression = unwrapExpression(node)
  return ts.isFunctionExpression(expression) || ts.isArrowFunction(expression)
}

const traversedCollectionCallbackMethods = new Set([
  'every', 'filter', 'find', 'findIndex', 'flatMap', 'forEach', 'map', 'reduce', 'reduceRight', 'some',
])

function isLocalImportedCallable(node, context) {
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

function relativeDynamicImportSpecifier(node, context) {
  const expression = unwrapExpression(node.expression)
  if (expression.kind !== ts.SyntaxKind.ImportKeyword || node.arguments.length !== 1) return null
  const specifier = evaluateString(node.arguments[0], context)
  return specifier?.startsWith('.') ? specifier : null
}

function suspiciousUnresolvedStartupCall(node, context) {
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

function resolveSqlSinkKinds(node, context, seen = new Set()) {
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

function resolveSqlInvocation(node, context) {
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

function loadModuleGraph(root, sourceSpecs) {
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

function buildDatabaseAnalyses(root, sourceSpecs) {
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

function assertNoNewDynamicSql(database, relativePath, previousCalls, releaseCalls) {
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

function matchesMissingColumnGuard(expression, context) {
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

function sqlCallStatement(node, method) {
  if (!ts.isCallExpression(node) || callMethodName(node) !== method || node.arguments.length !== 1) return null
  const statement = directStringValue(node.arguments[0])
  return statement === null ? null : normalizeSql(statement)
}

function matchesStrictStringGuard(expression, identifierName, expectedValue) {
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

function hasEnclosingStrictStringGuard(node, identifierName, expectedValue) {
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

function allowlistedMutationCalls(analysis, statement, entry) {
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

function allowedSqliteDataMutation(database, relativePath, statement, releaseAnalysis) {
  const entry = SQLITE_DATA_MUTATION_ALLOWLIST.find(
    (entry) => entry.database === database &&
      entry.relativePath === relativePath &&
      entry.statement === statement,
  ) ?? null
  if (!entry) return null
  const matchingCalls = allowlistedMutationCalls(releaseAnalysis, statement, entry)
  return matchingCalls.length === 1 ? entry : null
}

function readRequired(root, relativePath) {
  const filePath = path.join(root, relativePath)
  if (!existsSync(filePath)) {
    throw new Error(`Forward-compatible schema gate is missing required source: ${relativePath}`)
  }
  return readFileSync(filePath, 'utf8')
}

function sqliteIdentifier(match) {
  return match?.[1] ?? match?.[2] ?? null
}

function sqliteCreatedTable(statement) {
  return sqliteIdentifier(
    /^create\s+table\s+if\s+not\s+exists\s+(?:"([^"]+)"|([a-z_][a-z0-9_]*))/.exec(statement),
  )
}

function sqliteIndexTable(statement) {
  return sqliteIdentifier(
    /\s+on\s+(?:"([^"]+)"|([a-z_][a-z0-9_]*))\s*\(/.exec(statement),
  )
}

function declaresImageAssetsTable(statement) {
  // This exception must reject every spelling of an existing target table,
  // including declarations without IF NOT EXISTS and qualified/quoted names.
  const namespace = '(?:"[^"]+"|`[^`]+`|\\[[^\\]]+\\]|\'[^\']+\'|[a-z_][a-z0-9_]*)'
  const table = '(?:"document_export_image_assets"|`document_export_image_assets`|\\[document_export_image_assets\\]|\'document_export_image_assets\'|document_export_image_assets)'
  return new RegExp(`^create\\s+(?:temp(?:orary)?\\s+)?table\\s+(?:if\\s+not\\s+exists\\s+)?(?:${namespace}\\s*\\.\\s*)?${table}(?=\\s|\\()`).test(statement)
}

function allowedAdditiveSqlite(database, statement, newlyCreatedTables, previousHasImageAssets) {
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

function verifySqliteSources(previousRoot, releaseRoot) {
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

function migrationFiles(root) {
  const directory = path.join(root, 'backend/apps/stoka/drizzle')
  if (!existsSync(directory)) {
    throw new Error('Forward-compatible schema gate is missing Stoka migrations')
  }
  return new Map(
    readdirSync(directory)
      .filter((filename) => /^\d+_.+\.sql$/.test(filename))
      .sort()
      .map((filename) => [filename, readFileSync(path.join(directory, filename), 'utf8')]),
  )
}

function stokaStatements(source) {
  return source
    .replaceAll('--> statement-breakpoint', '')
    .split(';')
    .map(normalizeSql)
    .filter(Boolean)
}

function sqlIdentifierAfter(statement, prefix) {
  const match = new RegExp(`^${prefix}\\s+(?:public\\.)?(?:"([^"]+)"|([a-z_][a-z0-9_]*))(?=\\s|\\(|$)`).exec(statement)
  return match?.[1] ?? match?.[2] ?? null
}

function hasTopLevelSqlComma(statement) {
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

function allowedAdditiveStoka(statement, newlyCreatedTables) {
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

function verifyStokaMigrations(previousRoot, releaseRoot) {
  const previous = migrationFiles(previousRoot)
  const release = migrationFiles(releaseRoot)
  const added = []

  for (const [filename, contents] of previous) {
    if (!release.has(filename)) {
      throw new Error(`Forward-only Stoka schema removed an applied migration: ${filename}`)
    }
    if (release.get(filename) !== contents) {
      throw new Error(`Forward-only Stoka schema rewrote an applied migration: ${filename}`)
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
      throw new Error(`Forward-only Stoka migration is empty: ${filename}`)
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
        throw new Error(`Forward-only Stoka migration contains destructive or unsafe SQL in ${filename}: ${statement}`)
      }
      if (table && newlyCreatedTables.has(table) && addedConstraint) {
        newlyAddedConstraints.add(JSON.stringify([table, addedConstraint[1] ?? addedConstraint[2]]))
      }
      if (removesUnreleasedConstraint) newlyAddedConstraints.delete(droppedKey)
      added.push({ database: 'stoka', filename, statement })
    }
  }
  return added
}

export function verifyForwardCompatibleSchema(previousRoot, releaseRoot) {
  if (!previousRoot || !releaseRoot) {
    throw new Error('Forward-compatible schema gate requires previous and release roots')
  }
  const additions = [
    ...verifyForwardCompatibleSqliteSchema(previousRoot, releaseRoot).additions,
    ...verifyStokaMigrations(previousRoot, releaseRoot),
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
