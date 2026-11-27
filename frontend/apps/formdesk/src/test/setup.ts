import '@testing-library/jest-dom/vitest'
import { afterEach } from 'vitest'
import { clearCachedBootstrap } from '../api/client'

afterEach(() => {
  clearCachedBootstrap()
})
