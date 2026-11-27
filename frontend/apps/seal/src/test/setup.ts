import '@testing-library/jest-dom/vitest'
import { afterEach } from 'vitest'
import { clearSealSessionCache } from '../sessionDataCache'
import { clearShellSessionSnapshot } from '../shellSessionSnapshot'

afterEach(() => {
  clearSealSessionCache()
  clearShellSessionSnapshot()
})
