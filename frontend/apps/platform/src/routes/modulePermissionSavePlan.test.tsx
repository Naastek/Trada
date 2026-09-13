import { describe, expect, it, vi } from 'vitest'

import { saveDirtyModulePermissions } from './modulePermissionSavePlan'

describe('saveDirtyModulePermissions', () => {
  it('skips clean App drafts and stops after the first failed owner save', async () => {
    const clean = vi.fn(async () => true)
    const failed = vi.fn(async () => false)
    const later = vi.fn(async () => true)

    await expect(saveDirtyModulePermissions([
      { dirty: false, save: clean },
      { dirty: true, save: failed },
      { dirty: true, save: later },
    ])).resolves.toBe(false)

    expect(clean).not.toHaveBeenCalled()
    expect(failed).toHaveBeenCalledTimes(1)
    expect(later).not.toHaveBeenCalled()
  })
})
