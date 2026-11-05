
export const SQLITE_SCHEMA_SOURCES = Object.freeze({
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

export const SQLITE_DATA_MUTATION_ALLOWLIST = Object.freeze([
  // An entry is needed only while its statement is newer than the deployed
  // baseline. verifySqliteSources compares occurrence counts against that
  // baseline, so a shipped entry never fires again: delete it in the next
  // release instead of growing this list.
])

export const SQLITE_EXISTING_TABLE_UNIQUE_INDEX_ALLOWLIST = new Set([
  [
    'formdesk',
    "create unique index if not exists signing_presets_service_company_stamp_unique on signing_presets(service_company_id) where kind = 'stamp' and service_company_id <> ''",
  ].join('\n'),
])

export function normalizeSql(statement) {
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
export const FORMDESK_IMAGE_IMMUTABILITY_TRIGGER = "create trigger if not exists document_export_images_immutable before update on document_export_image_assets begin select raise(abort, 'immutable_document_image'); end"

export const DDL_PATTERN = /^(create\s+(?:unique\s+)?index|create\s+table|create\s+trigger|alter\s+table|drop\s+|truncate\s+table|rename\s+table)/

export const DATA_MUTATION_PATTERN = /\b(?:delete\s+from|update\s+.+?\s+set|insert\s+(?:or\s+\w+\s+)?into|replace\s+into|truncate(?:\s+table)?|merge\s+into)\b/

export function statementCounts(statements) {
  const counts = new Map()
  for (const statement of statements) {
    counts.set(statement, (counts.get(statement) ?? 0) + 1)
  }
  return counts
}
