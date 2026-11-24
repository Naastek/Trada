import { afterEach, describe, expect, it, vi } from 'vitest'
import { createEmbedCreateHandoff } from './embedCreateHandoff'
import type { FolioRecord } from './api'

describe('createEmbedCreateHandoff', () => {
  const originalParent = window.parent

  afterEach(() => {
    Object.defineProperty(window, 'parent', { value: originalParent, configurable: true })
  })

  it('posts created and close messages to the validated parent origin', () => {
    const postMessage = vi.fn()
    Object.defineProperty(window, 'parent', { value: { postMessage }, configurable: true })
    const params = new URLSearchParams({
      embed: '1',
      action: 'create',
      hostOrigin: window.location.origin,
      hostTicket: 'ticket-123',
    })
    const handoff = createEmbedCreateHandoff(params)
    expect(handoff).not.toBeNull()
    handoff!.notifyCreated({
      id: 'rec-1',
      kind: 'products',
      version: 2,
      code: 'PRD-001',
      fields: {},
      readonlyFields: [],
      availability: 'available',
      syncStatus: 'synced',
    } as unknown as FolioRecord)
    expect(postMessage).toHaveBeenCalledWith(
      {
        type: 'folio:embed-created',
        ticket: 'ticket-123',
        record: { id: 'rec-1', kind: 'products', version: 2, code: 'PRD-001' },
      },
      window.location.origin,
    )
    handoff!.notifyClosed()
    expect(postMessage).toHaveBeenCalledWith(
      { type: 'folio:embed-close', ticket: 'ticket-123' },
      window.location.origin,
    )
    handoff!.notifyResize(412.4)
    expect(postMessage).toHaveBeenCalledWith(
      { type: 'folio:embed-resize', ticket: 'ticket-123', height: 413 },
      window.location.origin,
    )
    handoff!.notifyResize(0)
    expect(postMessage).toHaveBeenCalledTimes(3)
  })

  it('rejects untrusted host origins', () => {
    const postMessage = vi.fn()
    Object.defineProperty(window, 'parent', { value: { postMessage }, configurable: true })
    const params = new URLSearchParams({
      embed: '1',
      action: 'create',
      hostOrigin: 'https://evil.example',
      hostTicket: 'ticket-123',
    })
    expect(createEmbedCreateHandoff(params)).toBeNull()
  })
})
