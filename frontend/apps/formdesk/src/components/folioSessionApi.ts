import { TRADA_API_BASE_PATHS } from '@trada/shared/runtimeTopology'
import { requestJson } from '../api/client'
import type { FolioCatalogRecord } from './folioCatalog'

const folioApiRoot = TRADA_API_BASE_PATHS.folio.replace(/\/$/, '')

export async function createFolioRecord(kind: string, fields: Record<string, unknown>): Promise<FolioCatalogRecord> {
  const payload = await requestJson<{ record: FolioCatalogRecord }>(`${folioApiRoot}/records/${encodeURIComponent(kind)}`, {
    method: 'POST',
    body: JSON.stringify({ fields }),
  })
  if (!payload?.record?.id) {
    throw new Error('保存到 Folio 失败，请检查输入后重试。')
  }
  return payload.record
}
