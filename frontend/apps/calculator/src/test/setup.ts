import '@testing-library/jest-dom/vitest'
import { afterEach } from 'vitest'
import { clearCalculatorSessionCache } from '../sessionDataCache'
import { clearShellSessionSnapshot } from '../shellSessionSnapshot'

afterEach(() => {
  clearCalculatorSessionCache()
  clearShellSessionSnapshot()
})
