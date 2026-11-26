import { requestMessage } from './errorMessage'
import { ApiError, RICHER_API_ROOT, RICHER_SESSION_EXPIRED_EVENT, fileToBase64, request } from './api'

export const INPUT_DRAFT_FORM_KINDS = [
  'trade_deal', 'legal_contract', 'execution_basis', 'execution', 'freight', 'other_cost', 'settlement', 'attachment_note',
] as const

export type InputDraftFormKind = (typeof INPUT_DRAFT_FORM_KINDS)[number]
export type InputDraftStatus = 'editing' | 'submitting' | 'completed' | 'archived'
export type InputDraftAttachmentRole = 'main_contract' | 'quotation' | 'addendum' | 'order' | 'supporting' | 'reconciliation_statement'
export type InputDraftAttachmentUsage = 'primary_evidence' | 'formal_document'

export type InputDraftAttachment = {
  id: string
  rootAttachmentId: string
  generation: number
  role: InputDraftAttachmentRole
  fileName: string
  mimeType: 'application/pdf' | 'image/png' | 'image/jpeg'
  byteSize: number
  sha256?: string
  isCurrent: boolean
  createdAt: string
}

export type InputDraft = {
  id: string
  formKind: InputDraftFormKind
  dealId: string | null
  targetId: string | null
  schemaVersion: number
  version: number
  baseVersion: string | null
  status: InputDraftStatus
  fields: Record<string, unknown>
  attachments: InputDraftAttachment[]
  completedResourceType: string | null
  completedResourceId: string | null
  createdAt: string
  updatedAt: string
}

type DraftEnvelope = { draft: InputDraft; replayed: boolean }
const freshKey = () => globalThis.crypto?.randomUUID?.() ?? `richer-input-draft-${Date.now()}-${Math.random().toString(36).slice(2)}`

function attachmentMimeType(file: File): InputDraftAttachment['mimeType'] {
  if (file.type === 'application/pdf' || file.type === 'image/png' || file.type === 'image/jpeg') return file.type
  const extension = file.name.split('.').pop()?.toLowerCase()
  if (extension === 'pdf') return 'application/pdf'
  if (extension === 'png') return 'image/png'
  if (extension === 'jpg' || extension === 'jpeg') return 'image/jpeg'
  throw new ApiError('只支持 PDF、PNG 或 JPEG 文件', 400)
}

async function binary(path: string, disposition: 'preview' | 'download', signal?: AbortSignal) {
  const response = await fetch(`${RICHER_API_ROOT}${path}`, { credentials: 'include', signal })
  if (!response.ok) {
    if (response.status === 401) window.dispatchEvent(new Event(RICHER_SESSION_EXPIRED_EVENT))
    const body = await response.json().catch(() => null) as { message?: unknown } | null
    throw new ApiError(requestMessage(body?.message, disposition === 'preview' ? '附件预览失败' : '附件下载失败'), response.status)
  }
  const source = await response.blob()
  return { source, disposition, contentType: response.headers.get('content-type') ?? source.type }
}

export const inputDraftApi = {
  list: (filters: { formKind?: InputDraftFormKind; dealId?: string; includeCompleted?: boolean } = {}, signal?: AbortSignal) => {
    const query = new URLSearchParams()
    if (filters.formKind) query.set('formKind', filters.formKind)
    if (filters.dealId) query.set('dealId', filters.dealId)
    if (filters.includeCompleted) query.set('includeCompleted', 'true')
    return request<{ drafts: InputDraft[] }>(`/input-drafts${query.size ? `?${query}` : ''}`, { signal }).then((value) => value.drafts)
  },
  get: (id: string, signal?: AbortSignal) => request<{ draft: InputDraft }>(`/input-drafts/${encodeURIComponent(id)}`, { signal }).then((value) => value.draft),
  create: (payload: { formKind: InputDraftFormKind; dealId?: string | null; targetId?: string | null; schemaVersion?: number; baseVersion?: string | null; fields: Record<string, unknown>; idempotencyKey?: string }, signal?: AbortSignal) =>
    request<DraftEnvelope>('/input-drafts', { method: 'POST', signal, body: JSON.stringify({ ...payload, idempotencyKey: payload.idempotencyKey ?? freshKey() }) }),
  update: (id: string, payload: { dealId?: string | null; targetId?: string | null; baseVersion?: string | null; fields: Record<string, unknown>; expectedVersion: number; idempotencyKey?: string }, signal?: AbortSignal) =>
    request<DraftEnvelope>(`/input-drafts/${encodeURIComponent(id)}`, { method: 'PATCH', signal, body: JSON.stringify({ ...payload, idempotencyKey: payload.idempotencyKey ?? freshKey() }) }),
  archive: (id: string, payload: { expectedVersion: number; idempotencyKey?: string }, signal?: AbortSignal) =>
    request<DraftEnvelope>(`/input-drafts/${encodeURIComponent(id)}/archive`, { method: 'POST', signal, body: JSON.stringify({ ...payload, idempotencyKey: payload.idempotencyKey ?? freshKey() }) }),
  async uploadAttachment(id: string, payload: { expectedVersion: number; file: File; role: InputDraftAttachmentRole; replacesAttachmentId?: string; idempotencyKey?: string }, signal?: AbortSignal) {
    const mimeType = attachmentMimeType(payload.file)
    return request<{ draft: InputDraft; attachment: InputDraftAttachment; replayed: boolean }>(`/input-drafts/${encodeURIComponent(id)}/attachments`, {
      method: 'POST', signal,
      body: JSON.stringify({ expectedVersion: payload.expectedVersion, idempotencyKey: payload.idempotencyKey ?? freshKey(), fileName: payload.file.name, mimeType, base64: await fileToBase64(payload.file), role: payload.role, replacesAttachmentId: payload.replacesAttachmentId }),
    })
  },
  removeAttachment: (draftId: string, attachmentId: string, payload: { expectedVersion: number; idempotencyKey?: string }, signal?: AbortSignal) =>
    request<DraftEnvelope>(`/input-drafts/${encodeURIComponent(draftId)}/attachments/${encodeURIComponent(attachmentId)}/remove`, { method: 'POST', signal, body: JSON.stringify({ ...payload, idempotencyKey: payload.idempotencyKey ?? freshKey() }) }),
  previewAttachment: (draftId: string, attachmentId: string, signal?: AbortSignal) => binary(`/input-drafts/${encodeURIComponent(draftId)}/attachments/${encodeURIComponent(attachmentId)}/preview`, 'preview', signal),
  downloadAttachment: (draftId: string, attachmentId: string, signal?: AbortSignal) => binary(`/input-drafts/${encodeURIComponent(draftId)}/attachments/${encodeURIComponent(attachmentId)}/download`, 'download', signal),
  submit: (id: string, payload: { expectedVersion: number; action: string; attachmentBindings?: Array<{ attachmentId: string; usage: InputDraftAttachmentUsage }>; idempotencyKey?: string }, signal?: AbortSignal) =>
    request<{ draft: InputDraft; replayed: boolean; result: { resourceType: string; resourceId: string } }>(`/input-drafts/${encodeURIComponent(id)}/submit`, { method: 'POST', signal, body: JSON.stringify({ ...payload, idempotencyKey: payload.idempotencyKey ?? freshKey() }) }),
}

export { freshKey as createInputDraftIdempotencyKey }
