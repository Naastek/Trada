import { describe, expect, it, vi } from 'vitest'
import { createDeletionSubscription } from './deletionSubscription.js'

describe('Folio Base deletion subscription', () => {
  it('subscribes only when missing and requires a positive readback', async () => {
    const getDeletionEventSubscriptionStatus = vi.fn().mockResolvedValueOnce({ subscribed: false }).mockResolvedValue({ subscribed: true })
    const subscribeDeletionEvents = vi.fn().mockResolvedValue(undefined)
    const monitor = createDeletionSubscription({ getDeletionEventSubscriptionStatus, subscribeDeletionEvents }, true)
    await monitor.check(); await monitor.check()
    expect(subscribeDeletionEvents).toHaveBeenCalledTimes(1)
    expect(monitor.status()).toMatchObject({ subscribed: true, error: null })
  })
  it('does not represent a rejected or unconfirmed subscription as success', async () => {
    const monitor = createDeletionSubscription({ getDeletionEventSubscriptionStatus: vi.fn().mockRejectedValue(new Error('denied')), subscribeDeletionEvents: vi.fn() }, true)
    await monitor.check()
    expect(monitor.status()).toMatchObject({ subscribed: false, error: expect.any(String) })
  })
})
