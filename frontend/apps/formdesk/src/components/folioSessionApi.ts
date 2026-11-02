import { TRADA_API_BASE_PATHS } from '@trada/shared/runtimeTopology'
import { requestJson } from '../api/client'
import type { FolioCatalogRecord } from './folioCatalog'

const folioApiRoot = TRADA_API_BASE_PATHS.folio.replace(/\/$/, '')

export type FolioFieldType = 'text' | 'number' | 'date' | 'select' | 'multiSelect' | 'link' | 'attachment'

export type FolioCatalogField = {
  name: string
  type: FolioFieldType
  required?: boolean
  options?: string[]
  target?: string
  single?: boolean
  derived?: boolean
}

export type FolioCatalog = {
  key: string
  label: string
  nameField: string
  fields: FolioCatalogField[]
}

export type FolioAttachment = {
  fileToken: string
  name: string
  size?: number
  type?: string
}

export type FolioRecord = FolioCatalogRecord & {
  readonlyFields?: string[]
}

export type FolioBootstrap = {
  masterDataMode?: string
  actor: { canEdit: boolean }
  catalogs: FolioCatalog[]
  records: FolioRecord[]
}

export type FolioSource = {
  record: FolioRecord
  managedFields: string[]
}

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

export function readFolioSource(table: string, sourceId: string, kind?: string, signal?: AbortSignal): Promise<FolioSource> {
  const query = new URLSearchParams({ app: 'formdesk', table, id: sourceId })
  if (kind) query.set('kind', kind)
  return requestJson<FolioSource>(`${folioApiRoot}/source?${query}`, { signal })
}

export function loadFolioBootstrap(): Promise<FolioBootstrap> {
  return requestJson<FolioBootstrap>(`${folioApiRoot}/bootstrap`)
}

export async function updateFolioRecord(
  kind: string,
  id: string,
  fields: Record<string, unknown>,
  version: number,
): Promise<{ record: FolioRecord; projection?: { status: string; errors: number; conflicts: number } }> {
  return requestJson(`${folioApiRoot}/records/${encodeURIComponent(kind)}/${encodeURIComponent(id)}`, {
    method: 'PUT',
    body: JSON.stringify({ fields, version }),
  })
}

export async function uploadFolioAttachment(file: File): Promise<FolioAttachment> {
  const payload = await requestJson<{ attachment: FolioAttachment }>(`${folioApiRoot}/attachments`, {
    method: 'POST',
    body: file,
    headers: {
      'content-type': file.type || 'application/octet-stream',
      'x-file-name': encodeURIComponent(file.name),
    },
  })
  if (!payload?.attachment?.fileToken || !payload.attachment.name) {
    throw new Error('附件上传失败，请重试。')
  }
  return payload.attachment
}
