type PostgresFunctionError = {
  code?: unknown
  data?: {
    error?: unknown
    hint?: unknown
  }
}

/**
 * Advisory locks are correctness barriers. Only an explicit undefined-function
 * signal may select the in-process test fallback; operational failures must
 * continue to fail closed.
 */
export function isExplicitUnsupportedAdvisoryLockError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false

  const postgresError = error as PostgresFunctionError
  if (postgresError.code === '42883') return true

  const adapterError = postgresError.data?.error
  const adapterHint = postgresError.data?.hint
  return typeof adapterError === 'string' &&
    /function (?:pg_(?:try_)?advisory_(?:xact_)?lock(?:_shared)?|hashtext)\([^)]*\) does not exist/i.test(adapterError) &&
    typeof adapterHint === 'string' &&
    adapterHint.includes('pg-mem implements very few native functions')
}
