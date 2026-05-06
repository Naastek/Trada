import { describe, expect, it } from 'vitest'
import { coverageStatus } from './utils/coverageStatus'

describe('coverageStatus', () => {
  it.each([
    [100, 'covered'],
    [80, 'warning'],
    [50, 'risk'],
    [0.1, 'critical'],
    [0, 'missing'],
  ] as const)('maps %s to %s', (percent, status) => {
    expect(coverageStatus(percent)).toBe(status)
  })
})
