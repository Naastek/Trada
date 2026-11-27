import '@testing-library/jest-dom/vitest'
import { afterEach } from 'vitest'
import { clearLabelSessionCache } from '../sessionDataCache'
import { clearShellSessionSnapshot } from '../shellSessionSnapshot'

afterEach(() => {
  clearLabelSessionCache()
  clearShellSessionSnapshot()
})
