/// <reference types="vite/client" />

import type { FolioRecord } from './api'

export type EmbedCreateHandoff = {
  notifyCreated: (record: FolioRecord) => void
  notifyClosed: () => void
  notifyResize: (height: number) => void
}

export function createEmbedCreateHandoff(params: URLSearchParams): EmbedCreateHandoff | null {
  const parent: Window | null = window.parent
  const origin = params.get('hostOrigin')
  const ticket = params.get('hostTicket')
  const local = import.meta.env.DEV && /^http:\/\/(?:127\.0\.0\.1|localhost):\d+$/.test(origin ?? '')
  if (!parent || parent === window || !origin || !ticket || (!local && origin !== window.location.origin)) return null
  return {
    notifyCreated(record: FolioRecord) {
      parent.postMessage({
        type: 'folio:embed-created',
        ticket,
        record: {
          id: record.id,
          kind: record.kind,
          version: record.version,
          code: record.code ?? null,
        },
      }, origin)
    },
    notifyClosed() {
      parent.postMessage({ type: 'folio:embed-close', ticket }, origin)
    },
    notifyResize(height: number) {
      if (!Number.isFinite(height) || height <= 0) return
      parent.postMessage({ type: 'folio:embed-resize', ticket, height: Math.ceil(height) }, origin)
    },
  }
}
