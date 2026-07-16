import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  LOGIN_APP_DESTINATIONS,
  loginDestinationLaunchUrl,
  nextPathLabel,
  safeNextPath,
} from './loginNextPath'

afterEach(() => {
  vi.unstubAllEnvs()
})

describe('login destination paths', () => {
  it('accepts every app shown in the login destination selector', () => {
    for (const destination of LOGIN_APP_DESTINATIONS) {
      expect(safeNextPath(destination.path), destination.label).toBe(destination.path)
    }

    expect(nextPathLabel('/trada/fapiaorule/')).toBe('Fapiao')
  })

  it('launches a selected Fapiao destination through its configured dev origin', () => {
    vi.stubEnv('VITE_FAPIAORULE_WEB_ORIGIN', 'http://127.0.0.1:5178/')

    const selectedDestination = safeNextPath('/trada/fapiaorule/?view=rules')

    expect(selectedDestination).toBe('/trada/fapiaorule/?view=rules')
    expect(loginDestinationLaunchUrl(selectedDestination!)).toBe('http://127.0.0.1:5178/?view=rules')
  })
})
