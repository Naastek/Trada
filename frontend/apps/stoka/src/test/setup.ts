import '@testing-library/jest-dom/vitest'
import { afterEach, vi } from 'vitest'
import { clearStokaSessionCache } from '../sessionDataCache'
import { clearShellSessionSnapshot } from '../shellSessionSnapshot'

vi.stubEnv('VITE_API_BASE_PATH', '/api')

afterEach(() => {
  clearStokaSessionCache()
  clearShellSessionSnapshot()
})
