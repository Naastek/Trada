import '@testing-library/jest-dom/vitest'
import { afterEach } from 'vitest'
import { clearExpensesSessionCache } from '../sessionDataCache'
import { clearShellSessionSnapshot } from '../../../../integrations/passAuthSession'

afterEach(() => {
  clearExpensesSessionCache()
  clearShellSessionSnapshot()
})
