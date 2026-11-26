import type { Pool, QueryResultRow } from 'pg'

export function extractFcNumber(code: string | null | undefined): number | null {
  if (!code) return null
  const match = /^FC-(\d+)$/.exec(code.trim())
  if (!match) return null
  const parsed = Number.parseInt(match[1]!, 10)
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : null
}

export function formatFcCode(seqValue: number): string {
  return `FC-${String(Math.max(1, Math.floor(seqValue))).padStart(6, '0')}`
}

/**
 * Read-only preview of the next Folio contract code (FC-XXXXXX).
 * Never calls nextval(), so drafts and form previews never consume sequence numbers.
 */
export async function previewNextFolioContractCode(
  pool?: Pick<Pool, 'query'>,
  fallbackCodes: Array<string | null | undefined> = [],
): Promise<{ nextCode: string; nextSequence: number }> {
  let maxExisting = 0
  for (const code of fallbackCodes) {
    const n = extractFcNumber(code)
    if (n !== null && n > maxExisting) maxExisting = n
  }

  let seqNext: number | null = null

  if (pool) {
    const seqRow = await pool
      .query<QueryResultRow & { last_value: string | number; is_called: boolean }>(
        `SELECT last_value, is_called FROM public.folio_seq_fc`,
      )
      .then((res) => res.rows[0] ?? null)
      .catch(() => null)
    if (seqRow) {
      const lastVal = Number(seqRow.last_value)
      if (Number.isSafeInteger(lastVal) && lastVal >= 1) {
        seqNext = seqRow.is_called ? lastVal + 1 : lastVal
      }
    }

    const folioContractRows = await pool
      .query<QueryResultRow & { code: string | null }>(`SELECT code FROM folio.contracts WHERE code IS NOT NULL`)
      .then((res) => res.rows)
      .catch(() => [])
    for (const row of folioContractRows) {
      const n = extractFcNumber(row.code)
      if (n !== null && n > maxExisting) maxExisting = n
    }

    const folioRecordRows = await pool
      .query<QueryResultRow & { code: string | null }>(
        `SELECT code FROM folio.records WHERE kind = 'contracts' AND code IS NOT NULL`,
      )
      .then((res) => res.rows)
      .catch(() => [])
    for (const row of folioRecordRows) {
      const n = extractFcNumber(row.code)
      if (n !== null && n > maxExisting) maxExisting = n
    }

    const legalContractRows = await pool
      .query<QueryResultRow & { folio_code: string | null }>(
        `SELECT folio_code FROM legal_contracts WHERE folio_code IS NOT NULL`,
      )
      .then((res) => res.rows)
      .catch(() => [])
    for (const row of legalContractRows) {
      const n = extractFcNumber(row.folio_code)
      if (n !== null && n > maxExisting) maxExisting = n
    }
  }

  const nextSequence = Math.max(seqNext ?? 1, maxExisting + 1)
  return {
    nextCode: formatFcCode(nextSequence),
    nextSequence,
  }
}
