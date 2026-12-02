/// <reference types="vite/client" />

import type { FolioRecord } from './api'
import { readEntityRoles, readEntitySupplierSubtypes } from '../../../integrations/folioCatalog/entityRoleRules'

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
      const roles = readEntityRoles(record.fields)
      const subtypes = readEntitySupplierSubtypes(record.fields)
      const rawUsage = params.get('usage')
      const rawRole = params.get('role')
      const rawSubRole = params.get('subRole')
      const expectedRole =
        rawRole === '我方主体'
          ? '我方'
          : rawRole === '物流商'
            ? '供应商'
            : rawRole || (rawUsage === '我方主体' || rawUsage === '我方' ? '我方' : null)
      const expectedSubRole = rawSubRole || (rawRole === '物流商' ? '物流' : null)
      const active =
        record.kind === 'entities' &&
        Boolean(record.code?.trim()) &&
        record.availability === 'available' &&
        record.fields['资料状态'] !== '归档'
      if (!active) return false
      if (expectedRole && !roles.includes(expectedRole)) return false
      if (expectedSubRole && !subtypes.includes(expectedSubRole)) return false
      return true
    },
    complete(id: string) {
      dispose()
      opener.postMessage({ type: 'folio:entity-saved', ticket, id }, origin)
      window.close()
    },
  }
}
