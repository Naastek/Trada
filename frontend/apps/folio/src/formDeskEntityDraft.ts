/// <reference types="vite/client" />

import type { FolioRecord } from './api'

export function receiveFormDeskEntityDraft(params: URLSearchParams, onDraft: (name: string, shortName: string) => void) {
  const opener: Window | null = window.opener
  const origin = params.get('formdeskOrigin')
  const ticket = params.get('formdeskTicket')
  const local = import.meta.env.DEV && /^http:\/\/(?:127\.0\.0\.1|localhost):\d+$/.test(origin ?? '')
  if (!opener || !origin || !ticket || (!local && origin !== window.location.origin)) return null
  const dispose = () => window.removeEventListener('message', receive)
  function receive(event: MessageEvent) {
    const data = event.data
    if (event.source !== opener || event.origin !== origin || data?.ticket !== ticket || data.type !== 'formdesk:entity-draft') return
    if (typeof data.name !== 'string' || typeof data.shortName !== 'string') return
    dispose()
    onDraft(data.name, data.shortName)
  }
  window.addEventListener('message', receive)
  opener.postMessage({ type: 'folio:entity-draft', ticket }, origin)
  return {
    dispose,
    canReturn(record: FolioRecord) {
      const usage = record.fields['主体用途']
      const roles = record.fields['往来角色']
      const expectedRole = params.get('role')
      return record.kind === 'entities' && Boolean(record.code?.trim()) && record.availability === 'available' && record.fields['资料状态'] !== '停用' &&
        Array.isArray(usage) && usage.includes(params.get('usage')) && (!expectedRole || Array.isArray(roles) && roles.includes(expectedRole))
    },
    complete(id: string) {
      dispose()
      opener.postMessage({ type: 'folio:entity-saved', ticket, id }, origin)
      window.close()
    },
  }
}
