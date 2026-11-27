import '@testing-library/jest-dom/vitest'
import { afterEach } from 'vitest'
import { clearExpensesSessionCache } from '../sessionDataCache'
import { clearShellSessionSnapshot } from '../shellSessionSnapshot'

afterEach(() => {
  clearExpensesSessionCache()
  clearShellSessionSnapshot()
})
